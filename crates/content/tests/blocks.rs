//! `Extracted::blocks`: what a reader sees, block by block, with headings and code told apart.

use beacon_content::{BlockKind, extract};

fn blocks(source: &str) -> Vec<(BlockKind, String)> {
    extract(source)
        .blocks
        .into_iter()
        .map(|block| (block.kind, block.text))
        .collect()
}

fn expected(blocks: &[(BlockKind, &str)]) -> Vec<(BlockKind, String)> {
    blocks
        .iter()
        .map(|(kind, text)| (*kind, (*text).to_owned()))
        .collect()
}

#[test]
fn each_heading_paragraph_list_item_quote_and_code_block_is_a_block() {
    let source = "# Big news\n\nHello **everyone**,\n\n- one\n- two\n\n> Quoted *text*\n\n\
                  ```\nlet a = 1;\nlet b = 2;\n```\n\n\
                  See [this](https://a.test), @[Ada](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b).";

    assert_eq!(
        blocks(source),
        expected(&[
            (BlockKind::Heading, "Big news"),
            (BlockKind::Paragraph, "Hello everyone,"),
            (BlockKind::Paragraph, "one"),
            (BlockKind::Paragraph, "two"),
            (BlockKind::Paragraph, "Quoted text"),
            (BlockKind::Code, "let a = 1;\nlet b = 2;"),
            (BlockKind::Paragraph, "See this, @Ada."),
        ])
    );
}

#[test]
fn blocks_inside_lists_and_quotes_are_listed_in_order() {
    let source = "1. First\n\n   More of the first\n\n2. ## Second\n\n\
                  > - quoted item\n>\n> # Quoted heading";

    assert_eq!(
        blocks(source),
        expected(&[
            (BlockKind::Paragraph, "First"),
            (BlockKind::Paragraph, "More of the first"),
            (BlockKind::Heading, "Second"),
            (BlockKind::Paragraph, "quoted item"),
            (BlockKind::Heading, "Quoted heading"),
        ])
    );
}

#[test]
fn line_breaks_stay_inside_their_block() {
    let source = "Office 3\nMain Street 5\n\nSetext\nheading\n======\n\nAfter";

    assert_eq!(
        blocks(source),
        expected(&[
            (BlockKind::Paragraph, "Office 3\nMain Street 5"),
            (BlockKind::Heading, "Setext\nheading"),
            (BlockKind::Paragraph, "After"),
        ])
    );
}

#[test]
fn empty_blocks_are_left_out() {
    let source = "#\n\n-\n- a\n\n---\n\n```\n```\n\nb";

    assert_eq!(
        blocks(source),
        expected(&[(BlockKind::Paragraph, "a"), (BlockKind::Paragraph, "b")])
    );
    assert!(extract("").blocks.is_empty());
}

#[test]
fn plain_text_is_the_blocks_joined_by_line_breaks() {
    for source in [
        "# Big news\n\nHello\nthere\n\n- one\n-  \n\n    code\n      indented\n\n> quote",
        "  \n\n```\n  \n```\n\ntext  ",
        "",
    ] {
        let extracted = extract(source);
        let joined: Vec<&str> = extracted
            .blocks
            .iter()
            .map(|block| block.text.as_str())
            .collect();
        assert_eq!(joined.join("\n").trim(), extracted.plain_text, "{source:?}");
        assert!(
            extracted.blocks.iter().all(|block| !block.text.is_empty()),
            "{source:?}"
        );
    }
}

#[test]
fn image_blocks_are_no_blocks_and_split_the_paragraph_around_them() {
    let source = "Look at this:\n![The office](attachment:01940000-0000-7000-8000-00000000000a)\n\
                  More text\nand more\n\n![Alone](attachment:01940000-0000-7000-8000-00000000000b)\n\n\
                  # ![In a heading](attachment:01940000-0000-7000-8000-00000000000a)";

    assert_eq!(
        blocks(source),
        expected(&[
            (BlockKind::Paragraph, "Look at this:"),
            (BlockKind::Paragraph, "More text\nand more"),
            (BlockKind::Heading, "In a heading"),
        ])
    );
}
