//! Runs every case in `contracts/beacon-markdown/fixtures.json`, the contract shared with the
//! TypeScript parser in `@beacon/core`.
//!
//! Mentions, hashtags, links and image blocks must match exactly: this crate writes each link's
//! `href` as the TypeScript tree has it. Plain text is compared after collapsing every run of whitespace to one
//! space, so the two CommonMark engines may differ on where newlines fall. `too_deep` and `ambiguous_indent_line` must match too. For a
//! post with an ambiguous indent only that line is compared, and for one that's too deep only the
//! flag: the server rejects both, and markdown-it shows content there differently, which this
//! crate doesn't try to copy.

use std::path::Path;

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    name: String,
    input: String,
    mentions: Vec<String>,
    hashtags: Vec<String>,
    links: Vec<String>,
    plain_text: String,
    #[serde(default)]
    images: Vec<FixtureImage>,
    #[serde(default)]
    too_deep: bool,
    #[serde(default)]
    ambiguous_indent_line: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureImage {
    attachment_id: String,
    alt: String,
}

fn fixtures() -> Vec<Fixture> {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../contracts/beacon-markdown/fixtures.json");
    let json = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("can't read {}: {error}", path.display()));
    serde_json::from_str(&json).expect("fixtures.json is an array of fixtures")
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[test]
fn fixtures_have_at_least_60_uniquely_named_cases() {
    let fixtures = fixtures();
    assert!(fixtures.len() >= 60, "only {} fixtures", fixtures.len());
    let mut names: Vec<&str> = fixtures
        .iter()
        .map(|fixture| fixture.name.as_str())
        .collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), fixtures.len(), "fixture names must be unique");
}

#[test]
fn extract_matches_every_fixture() {
    let mut failures = Vec::new();
    for fixture in fixtures() {
        let extracted = beacon_content::extract(&fixture.input);
        if extracted.ambiguous_indent_line != fixture.ambiguous_indent_line {
            failures.push(format!(
                "{}: ambiguous_indent_line {:?}, expected {:?}",
                fixture.name, extracted.ambiguous_indent_line, fixture.ambiguous_indent_line
            ));
        }
        if fixture.ambiguous_indent_line.is_some() {
            continue;
        }
        if extracted.too_deep != fixture.too_deep {
            failures.push(format!(
                "{}: too_deep {}, expected {}",
                fixture.name, extracted.too_deep, fixture.too_deep
            ));
        }
        if fixture.too_deep {
            continue;
        }
        let mentions: Vec<String> = extracted.mentions.iter().map(ToString::to_string).collect();
        if mentions != fixture.mentions {
            failures.push(format!(
                "{}: mentions {mentions:?}, expected {:?}",
                fixture.name, fixture.mentions
            ));
        }
        if extracted.hashtags != fixture.hashtags {
            failures.push(format!(
                "{}: hashtags {:?}, expected {:?}",
                fixture.name, extracted.hashtags, fixture.hashtags
            ));
        }
        // Rust writes each href as the TypeScript tree has it, so links compare exactly.
        if extracted.links != fixture.links {
            failures.push(format!(
                "{}: links {:?}, expected {:?}",
                fixture.name, extracted.links, fixture.links
            ));
        }
        let images: Vec<(String, &str)> = extracted
            .images
            .iter()
            .map(|image| (image.attachment.to_string(), image.alt.as_str()))
            .collect();
        let expected_images: Vec<(String, &str)> = fixture
            .images
            .iter()
            .map(|image| (image.attachment_id.clone(), image.alt.as_str()))
            .collect();
        if images != expected_images {
            failures.push(format!(
                "{}: images {images:?}, expected {expected_images:?}",
                fixture.name
            ));
        }
        let (actual, expected) = (
            collapse_whitespace(&extracted.plain_text),
            collapse_whitespace(&fixture.plain_text),
        );
        if actual != expected {
            failures.push(format!(
                "{}: plain text {actual:?}, expected {expected:?}",
                fixture.name
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} mismatches:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
