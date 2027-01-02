//! Image blocks: `attachment:` images alone on a line of a paragraph (`Extracted::images`).

use beacon_content::{PlacedImage, extract};
use uuid::Uuid;

const A: &str = "01940000-0000-7000-8000-00000000000a";
const B: &str = "01940000-0000-7000-8000-00000000000b";

fn placed(id: &str, alt: &str) -> PlacedImage {
    PlacedImage {
        attachment: Uuid::parse_str(id).unwrap(),
        alt: alt.to_owned(),
    }
}

#[test]
fn every_image_block_is_listed_in_order_with_repeats() {
    let source = format!(
        "![one](attachment:{A})\n\n> ![two](attachment:{B})\n\n- x\n- ![one again](ATTACHMENT:{})",
        A.to_uppercase()
    );

    assert_eq!(
        extract(&source).images,
        [placed(A, "one"), placed(B, "two"), placed(A, "one again")]
    );
}

#[test]
fn an_image_block_adds_nothing_to_plain_text_mentions_hashtags_or_links() {
    let source = format!(
        "Before #a\n![#tag @[V](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b) https://x.test/](attachment:{A})\nAfter"
    );
    let extracted = extract(&source);

    assert_eq!(extracted.plain_text, "Before #a\nAfter");
    assert!(extracted.mentions.is_empty());
    assert_eq!(extracted.hashtags, ["a"]);
    assert!(extracted.links.is_empty());
    assert_eq!(extracted.images, [placed(A, "#tag @V https://x.test/")]);
}

#[test]
fn an_attachment_image_before_a_mention_is_alt_text_whose_at_sign_the_mention_takes() {
    // As with any text: one unescaped `@` right before the mention belongs to it.
    let source =
        format!("![a@](attachment:{A})[Vera](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b) #tag");
    let extracted = extract(&source);

    assert!(extracted.images.is_empty());
    assert_eq!(extracted.plain_text, "a@Vera #tag");
    assert_eq!(extracted.mentions.len(), 1);
    assert_eq!(extracted.hashtags, ["tag"]);
}

#[test]
fn alt_text_beside_other_text_merges_with_it_and_can_hold_a_hashtag() {
    let extracted = extract(&format!("x ![#launch](attachment:{A})day"));

    assert!(extracted.images.is_empty());
    assert_eq!(extracted.plain_text, "x #launchday");
    assert_eq!(extracted.hashtags, ["launchday"]);
}

#[test]
fn an_attachment_image_inside_formatting_that_spans_lines_is_its_alt_text() {
    let extracted = extract(&format!("*a\n![shot](attachment:{A})\nb*"));

    assert!(extracted.images.is_empty());
    assert_eq!(extracted.plain_text, "a\nshot\nb");
}

#[test]
fn a_link_to_an_attachment_is_its_text() {
    let extracted = extract(&format!("[see it](attachment:{A})"));

    assert!(extracted.images.is_empty());
    assert!(extracted.links.is_empty());
    assert_eq!(extracted.plain_text, "see it");
}

#[test]
fn many_image_blocks_never_panic_and_are_all_found() {
    let mut source = String::new();
    for n in 0..2_000 {
        source.push_str(&format!("line {n}\n![{n}](attachment:{A})\n"));
    }
    let extracted = extract(&source);

    assert_eq!(extracted.images.len(), 2_000);
    assert_eq!(extracted.blocks.len(), 2_000);
}

#[test]
fn a_link_image_or_mention_that_shows_nothing_but_whitespace_still_shares_the_line() {
    // markdown-it reads each as tokens of their own, so the attachment image isn't alone on its
    // line: it's alt text. So is one on a line that starts inside a link or ends inside one.
    let mention = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    for (source, plain_text) in [
        (format!("![a](attachment:{A})[](/rel)"), "a"),
        (format!("![a](attachment:{A})![](/rel)"), "a"),
        (format!("![a](attachment:{A})![ ](/rel)"), "a"),
        (format!("[](user:{mention})![a](attachment:{A})"), "a"),
        (format!("[ ](user:{mention}) ![a](attachment:{A})"), "a"),
        (format!("![a](attachment:{A}) [ ](/rel)"), "a"),
        (format!("[](attachment:{B})![a](attachment:{A})"), "a"),
        (format!("![a](attachment:{A})[\nx](/rel)"), "a\nx"),
        (format!("[x\n](/rel)![a](attachment:{A})"), "x\na"),
        (format!("[x\n](/rel) ![a](attachment:{A})[](/rel)"), "x\n a"),
        (
            format!("![a](attachment:{A})![b](attachment:{B})[](/rel)"),
            "ab",
        ),
        (
            format!("![a](attachment:{A})![](attachment:{B})[](/rel)"),
            "a",
        ),
    ] {
        let extracted = extract(&source);

        assert!(extracted.images.is_empty(), "{source:?}");
        assert_eq!(extracted.plain_text, plain_text, "{source:?}");
    }
}

#[test]
fn an_attachment_image_after_an_invisible_link_on_an_earlier_line_is_an_image_block() {
    let extracted = extract(&format!("[x\n](/rel)\n![a](attachment:{A})\n[](/rel)b"));

    assert_eq!(extracted.images, [placed(A, "a")]);
    assert_eq!(extracted.plain_text, "x\n\nb");
}

#[test]
fn alt_text_that_an_invisible_link_reveals_keeps_its_hashtags_and_the_mentions_at_sign() {
    let mention = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    let extracted = extract(&format!(
        "x #a![bc](attachment:{A})d[](/rel)[ ](/rel)\n![f@](attachment:{A})[](/rel)[Vera](user:{mention})"
    ));

    assert!(extracted.images.is_empty());
    assert_eq!(extracted.plain_text, "x #abcd \nf@Vera");
    assert_eq!(extracted.hashtags, ["abcd"]);
    assert_eq!(extracted.mentions.len(), 1);
}
