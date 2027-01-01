//! Hashtags: `#` followed by a letter, then letters, combining marks, decimal digits, `_` or
//! zero-width (non-)joiners, not ending with a joiner, 1–50 characters long, normalised to NFC and
//! then lowercase.

use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use crate::chars::is_token_boundary;

/// The longest hashtag, in code points after the `#`, as written.
pub const MAX_HASHTAG_LENGTH: usize = 50;

/// Zero-width non-joiner and joiner: Persian and other scripts need them inside words, but a tag
/// never starts or ends with one.
const JOINERS: [char; 2] = ['\u{200c}', '\u{200d}'];

// Maximal runs are matched, trailing joiners left out and the length checked afterwards: a run
// longer than the limit is not a hashtag at all, rather than a truncated one.
static BODY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\p{L}[\p{L}\p{M}\p{Nd}_\x{200C}\x{200D}]*").expect("valid hashtag pattern")
});
static WHOLE_BODY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\p{L}(?:[\p{L}\p{M}\p{Nd}_\x{200C}\x{200D}]*[\p{L}\p{M}\p{Nd}_])?$")
        .expect("valid hashtag pattern")
});

/// NFC, then lowercase (Unicode's default, locale-independent mapping).
fn normalise_tag(body: &str) -> String {
    body.nfc().collect::<String>().to_lowercase()
}

/// Normalises a tag, with or without its leading `#`: NFC, then lowercase.
///
/// Returns `None` when it isn't a valid hashtag: a letter, then letters, combining marks, decimal
/// digits, `_` or zero-width (non-)joiners, not ending with a joiner, at most
/// [`MAX_HASHTAG_LENGTH`] characters (joiners count).
///
/// ```
/// assert_eq!(beacon_content::normalise_hashtag("#Cafe\u{301}"), Some("caf\u{e9}".to_owned()));
/// assert_eq!(beacon_content::normalise_hashtag("2fast"), None);
/// ```
pub fn normalise_hashtag(input: &str) -> Option<String> {
    let body = input.strip_prefix('#').unwrap_or(input);
    if !WHOLE_BODY.is_match(body) || body.chars().count() > MAX_HASHTAG_LENGTH {
        return None;
    }
    Some(normalise_tag(body))
}

/// Calls `found` with the normalised tag of every hashtag in a merged text node. `literal` holds
/// the sorted byte offsets of characters written as backslash escapes or character references: a
/// `#` there never starts a hashtag.
pub(crate) fn scan_hashtags(text: &str, literal: &[usize], mut found: impl FnMut(String)) {
    scan_hashtag_spans(text, literal, |_, tag| found(tag));
}

/// The hashtags in plain text, such as `Extracted::plain_text`: each one's byte range in `text`,
/// `#` included, with its normalised tag, in order. They're found by the same rules as in a post
/// body, but with no Markdown around them, so a `#` the writer escaped counts too. Search uses
/// it to highlight the hashtags it searched for.
///
/// ```
/// let spans = beacon_content::hashtag_spans("Ready for #Launch? Not C#.");
/// assert_eq!(spans, [(10..17, "launch".to_owned())]);
/// ```
pub fn hashtag_spans(text: &str) -> Vec<(Range<usize>, String)> {
    let mut spans = Vec::new();
    scan_hashtag_spans(text, &[], |span, tag| spans.push((span, tag)));
    spans
}

/// Calls `found` with the byte range (from the `#`) and the normalised tag of every hashtag in
/// `text`, skipping a `#` at one of the `literal` offsets.
fn scan_hashtag_spans(text: &str, literal: &[usize], mut found: impl FnMut(Range<usize>, String)) {
    let mut from = 0;
    while let Some(offset) = text.get(from..).and_then(|rest| rest.find('#')) {
        let hash = from + offset;
        from = hash + 1;
        if literal.binary_search(&hash).is_ok() {
            continue;
        }
        if text[..hash]
            .chars()
            .next_back()
            .is_some_and(|c| !is_token_boundary(c))
        {
            continue;
        }
        let Some(run) = BODY.find(&text[hash + 1..]) else {
            continue;
        };
        let body = run.as_str().trim_end_matches(JOINERS);
        from = hash + 1 + body.len();
        if body.chars().count() <= MAX_HASHTAG_LENGTH {
            found(hash..from, normalise_tag(body));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(text: &str, literal: &[usize]) -> Vec<String> {
        let mut found = Vec::new();
        scan_hashtags(text, literal, |tag| found.push(tag));
        found
    }

    #[test]
    fn finds_hashtag_spans_in_plain_text() {
        let text = "#Start, (#caf\u{e9}) C#sharp page#top \u{1f680}#Go\u{301} #2fast #ok";
        let spans = hashtag_spans(text);
        let found: Vec<(&str, &str)> = spans
            .iter()
            .map(|(span, tag)| (&text[span.clone()], tag.as_str()))
            .collect();

        assert_eq!(
            found,
            [
                ("#Start", "start"),
                ("#caf\u{e9}", "caf\u{e9}"),
                ("#ok", "ok")
            ],
            "not after letters, digits or emoji; not starting with a digit"
        );
        assert_eq!(hashtag_spans(""), []);
        assert_eq!(hashtag_spans(&format!("#{}", "a".repeat(51))), []);
    }

    #[test]
    fn normalises_with_or_without_the_hash() {
        assert_eq!(normalise_hashtag("Rust").as_deref(), Some("rust"));
        assert_eq!(normalise_hashtag("#Beacon_2").as_deref(), Some("beacon_2"));
        assert_eq!(
            normalise_hashtag("Cafe\u{301}").as_deref(),
            Some("caf\u{e9}")
        );
        assert_eq!(normalise_hashtag("\u{212b}").as_deref(), Some("\u{e5}"));
        assert_eq!(
            normalise_hashtag("\u{39f}\u{394}\u{39f}\u{3a3}").as_deref(),
            Some("\u{3bf}\u{3b4}\u{3bf}\u{3c2}")
        );
    }

    #[test]
    fn limits_the_length_in_code_points() {
        assert!(normalise_hashtag(&"a".repeat(50)).is_some());
        assert!(normalise_hashtag(&"a".repeat(51)).is_none());
        assert!(normalise_hashtag(&"\u{1d49c}".repeat(50)).is_some());
    }

    #[test]
    fn keeps_joiners_inside_a_tag_and_counts_them() {
        let persian = "\u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645}";
        assert_eq!(
            normalise_hashtag(&format!("#{persian}")).as_deref(),
            Some(persian)
        );
        assert_eq!(
            normalise_hashtag("Ab\u{200d}C\u{200c}\u{200c}D").as_deref(),
            Some("ab\u{200d}c\u{200c}\u{200c}d")
        );
        assert!(normalise_hashtag(&format!("{}ab", "a\u{200c}".repeat(24))).is_some());
        assert!(normalise_hashtag(&format!("{}a", "a\u{200c}".repeat(25))).is_none());
    }

    #[test]
    fn rejects_invalid_tags() {
        for input in [
            "",
            "#",
            "##a",
            "1a",
            "_a",
            "\u{301}a",
            "a b",
            "a-b",
            "a.",
            " a",
            "a\n",
            "\u{200c}a",
            "\u{200d}a",
            "a\u{200c}",
            "a\u{200d}",
            "\u{200f}a",
        ] {
            assert_eq!(normalise_hashtag(input), None, "{input:?}");
        }
    }

    #[test]
    fn finds_hashtags_at_boundaries_only() {
        assert_eq!(tags("#a b#c (#d) x,#e", &[]), ["a", "d"]);
        assert_eq!(tags("#tag-name #tag's #x#y", &[]), ["tag", "tag", "x"]);
        assert_eq!(
            tags(&format!("#{} #{}", "a".repeat(50), "b".repeat(51)), &[]),
            ["a".repeat(50)]
        );
        assert_eq!(
            tags("\u{200f}#rtl \u{200e}#ltr \u{61c}#alm \u{200d}#no", &[]),
            ["rtl", "ltr", "alm"]
        );
    }

    #[test]
    fn leaves_leading_and_trailing_joiners_out() {
        assert_eq!(
            tags("#\u{200c}no #a\u{200c}b\u{200d} #c\u{200d}\u{200c}.", &[]),
            ["a\u{200c}b", "c"]
        );
        // The limit applies once trailing joiners are left out.
        assert_eq!(
            tags(&format!("#{}\u{200c}", "a".repeat(50)), &[]),
            ["a".repeat(50)]
        );
    }

    #[test]
    fn skips_literal_hashes() {
        assert_eq!(tags("#a #b", &[0]), ["b"]);
        assert_eq!(tags("#a #b", &[3]), ["a"]);
    }
}
