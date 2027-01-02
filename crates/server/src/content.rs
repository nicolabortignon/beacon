//! Beacon Markdown, as far as the server needs it: who a post mentions, which hashtags it uses,
//! what it says block by block, and whether its blocks nest too deep. The parser is
//! `beacon-content` (`crates/content`), tested against the fixtures it shares with the apps' parser.
//!
//! Also the rule excerpts share for putting what a reader sees on one line ([`excerpt_lines`]):
//! announcement banners, notifications and conversation previews.

pub use beacon_content::{
    BlockKind, Extracted, PlacedImage, extract, hashtag_spans, normalise_hashtag,
};

/// What joins two lines of an excerpt when the first doesn't end in a [`PAUSES`] character.
const SEPARATOR: &str = " · ";

/// Punctuation that ends a line of an excerpt with a pause already, so a plain space is enough
/// before the next: sentence punctuation, the ellipsis and the comma, in their ASCII,
/// full-width, ideographic, Arabic and Devanagari forms.
const PAUSES: &[char] = &[
    '.', '!', '?', ':', ';', ',', '…', '。', '｡', '．', '！', '？', '：', '；', '，', '、', '؟',
    '،', '؛', '۔', '।', '॥',
];

/// Closing quotes and brackets, which may follow the punctuation that ends a line: `"Yes."`,
/// `(See below.)`.
const CLOSERS: &[char] = &[
    '"', '\'', ')', ']', '}', '”', '’', '»', '›', '）', '］', '｝', '」', '』', '〉', '》', '】',
];

/// The lines a reader sees in `blocks`, the texts of [`Extracted::blocks`] in order, on one line.
///
/// - Each line (a heading, paragraph, list item or code block, or a line of one after a line
///   break, `\n`, which Beacon Markdown shows) has its whitespace collapsed to single spaces.
///   Lines with nothing else are skipped.
/// - Lines are joined with " · " so they don't run together, or with a plain space after a line
///   that ends in [`PAUSES`] punctuation, closing quotes and brackets aside. That includes the
///   comma: "Dear all," reads on into the next line, and ", ·" would look cluttered.
/// - It stops after the line that takes it past `enough` characters: an excerpt of at most that
///   many is cut from it, and the rest of a long body needn't be read.
///
/// Cutting is the caller's; [`trim_dangling_separator`] keeps a cut from ending in " ·".
pub(crate) fn excerpt_lines<'a>(
    blocks: impl IntoIterator<Item = &'a str>,
    enough: usize,
) -> String {
    let mut text = String::new();
    let mut length = 0;
    for line in blocks.into_iter().flat_map(|block| block.split('\n')) {
        let mut words = line.split_whitespace().peekable();
        if words.peek().is_none() {
            continue;
        }
        if !text.is_empty() {
            let join = if text.trim_end_matches(CLOSERS).ends_with(PAUSES) {
                " "
            } else {
                SEPARATOR
            };
            text.push_str(join);
            length += join.chars().count();
        }
        for (index, word) in words.enumerate() {
            if index > 0 {
                text.push(' ');
                length += 1;
            }
            text.push_str(word);
            length += word.chars().count();
        }
        if length > enough {
            break;
        }
    }
    text
}

/// `text`, the start of an [`excerpt_lines`] cut for an ellipsis, without the separator the cut
/// may have left dangling at its end, or the whitespace around it.
pub(crate) fn trim_dangling_separator(text: &str) -> &str {
    let text = text.trim_end();
    text.strip_suffix(SEPARATOR.trim_end())
        .unwrap_or(text)
        .trim_end()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpt_lines_stop_after_the_line_that_is_enough() {
        let blocks = ["one two", "three\nfour", "five"];

        assert_eq!(excerpt_lines(blocks, 100), "one two · three · four · five");
        // "one two · three" is 15 characters: past 10, so "four" is never read.
        assert_eq!(excerpt_lines(blocks, 10), "one two · three");
        assert_eq!(excerpt_lines(blocks, 15), "one two · three · four");
    }

    #[test]
    fn excerpt_lines_skip_lines_with_nothing_to_show() {
        assert_eq!(excerpt_lines([" ", "a\n \n\tb ", "\n"], 100), "a · b");
        assert_eq!(excerpt_lines([], 100), "");
    }

    #[test]
    fn only_a_separator_at_the_end_is_trimmed() {
        assert_eq!(trim_dangling_separator("one ·"), "one");
        assert_eq!(trim_dangling_separator("one · "), "one");
        assert_eq!(trim_dangling_separator("one · two"), "one · two");
        assert_eq!(trim_dangling_separator("one "), "one");
        assert_eq!(trim_dangling_separator("one·"), "one·");
    }
}
