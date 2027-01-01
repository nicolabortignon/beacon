//! Snippets and highlights: plain text with the ranges to highlight, never HTML. Clients render
//! the ranges as text spans.
//!
//! Ranges are UTF-16 code units of the text (JavaScript string indices), because both apps are
//! JavaScript: `text.slice(start, end)` is the highlighted part. They're built from whole
//! characters, so they never split a surrogate pair.

use std::ops::Range;

use serde::Serialize;
use unicode_normalization::char::is_combining_mark;
use utoipa::ToSchema;

/// Where Postgres's `ts_headline` starts a match. Stored text can't hold it ([`stored_text`]).
pub(crate) const START: char = '\u{1}';
/// Where Postgres's `ts_headline` ends a match.
pub(crate) const STOP: char = '\u{2}';
/// The `ts_headline` options: every match marked with [`START`] and [`STOP`], in the whole text.
pub(crate) const HEADLINE_OPTIONS: &str = "HighlightAll=true, StartSel=\u{1}, StopSel=\u{2}";
/// Longest snippet, in characters, before the ellipses.
pub(crate) const SNIPPET_LENGTH: usize = 240;
/// How much of a snippet comes before its first match, at most, in characters.
const LEAD: usize = 60;
/// Marks text left out of a snippet.
const ELLIPSIS: char = '\u{2026}';

/// A range of a text, in UTF-16 code units (JavaScript string indices), end exclusive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
pub struct TextRange {
    pub start: u32,
    pub end: u32,
}

/// Plain text and the parts of it to highlight. Never HTML: render the ranges as text spans.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct HighlightedText {
    #[schema(example = "Thanks for the launch plan, @Ada Lovelace!")]
    pub text: String,
    /// Sorted, not overlapping, never inside a surrogate pair.
    pub highlights: Vec<TextRange>,
}

/// A post's or comment's reader's text as stored for search: control characters other than tab
/// and newline become spaces, so the stored text never holds [`START`] or [`STOP`]. (Bodies
/// can't hold them, but a character reference such as `&#1;` can put one in the reader's text.)
pub(crate) fn stored_text(plain_text: &str) -> String {
    plain_text
        .chars()
        .map(|c| {
            if c.is_control() && c != '\n' && c != '\t' {
                ' '
            } else {
                c
            }
        })
        .collect()
}

/// Splits text marked by `ts_headline` into the text and the byte ranges of its matches. A stray
/// marker is dropped.
pub(crate) fn unmark(marked: &str) -> (String, Vec<Range<usize>>) {
    let mut text = String::with_capacity(marked.len());
    let mut ranges = Vec::new();
    let mut open = None;
    for c in marked.chars() {
        match c {
            START => open = Some(text.len()),
            STOP => {
                if let Some(start) = open.take()
                    && start < text.len()
                {
                    ranges.push(start..text.len());
                }
            }
            c => text.push(c),
        }
    }
    (text, ranges)
}

/// Merges byte ranges into sorted ranges that don't overlap or touch.
pub(crate) fn merge(mut ranges: Vec<Range<usize>>) -> Vec<Range<usize>> {
    ranges.retain(|range| range.start < range.end);
    ranges.sort_by_key(|range| (range.start, range.end));
    let mut merged: Vec<Range<usize>> = Vec::with_capacity(ranges.len());
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
            _ => merged.push(range),
        }
    }
    merged
}

/// A snippet of `text` showing its first match: runs of whitespace become one space, and when
/// the text is longer than [`SNIPPET_LENGTH`] characters, a window of it, cut at spaces where
/// possible, with an ellipsis where text was left out. `ranges` are byte ranges of `text` to
/// highlight, sorted and not overlapping.
pub(crate) fn snippet(text: &str, ranges: &[Range<usize>]) -> HighlightedText {
    snippet_of_length(text, ranges, SNIPPET_LENGTH)
}

fn snippet_of_length(text: &str, ranges: &[Range<usize>], max: usize) -> HighlightedText {
    let chars = collapse(text, ranges);
    let (start, end) = window(&chars, max);
    let mut out = HighlightedText {
        text: String::new(),
        highlights: Vec::new(),
    };
    let mut units = 0u32;
    if start > 0 {
        out.text.push(ELLIPSIS);
        units += 1;
    }
    let mut open: Option<u32> = None;
    for &(c, marked) in &chars[start..end] {
        match (marked, open) {
            (true, None) => open = Some(units),
            (false, Some(from)) => {
                out.highlights.push(TextRange {
                    start: from,
                    end: units,
                });
                open = None;
            }
            _ => {}
        }
        out.text.push(c);
        units += c.len_utf16() as u32;
    }
    if let Some(from) = open {
        out.highlights.push(TextRange {
            start: from,
            end: units,
        });
    }
    if end < chars.len() {
        out.text.push(ELLIPSIS);
    }
    out
}

/// The characters of `text`, each with whether it's highlighted, with runs of whitespace
/// collapsed to one space (highlighted only when the whole run is) and the ends trimmed.
fn collapse(text: &str, ranges: &[Range<usize>]) -> Vec<(char, bool)> {
    let mut chars: Vec<(char, bool)> = Vec::with_capacity(text.len());
    let mut next = 0;
    let mut space: Option<bool> = None;
    for (at, c) in text.char_indices() {
        while next < ranges.len() && ranges[next].end <= at {
            next += 1;
        }
        let marked = ranges.get(next).is_some_and(|range| range.contains(&at));
        if c.is_whitespace() {
            space = Some(space.unwrap_or(true) && marked);
            continue;
        }
        if let Some(marked) = space.take()
            && !chars.is_empty()
        {
            chars.push((' ', marked));
        }
        chars.push((c, marked));
    }
    chars
}

/// The characters `start..end` of `chars` to show: everything when it fits in `max`, otherwise
/// at most `max` of them, starting a little before the first highlighted character.
fn window(chars: &[(char, bool)], max: usize) -> (usize, usize) {
    let len = chars.len();
    if len <= max {
        return (0, len);
    }
    let first = chars.iter().position(|&(_, marked)| marked).unwrap_or(0);
    let last_of_first = chars[first..]
        .iter()
        .position(|&(_, marked)| !marked)
        .map_or(len, |n| first + n);
    // Start a little before the first match, at the start of a word.
    let mut start = first.saturating_sub(LEAD.min(max / 4));
    if start > 0 {
        start = word_start_at_or_after(chars, start, first);
    }
    let mut end = (start + max).min(len);
    if end == len {
        // The end is in the window: show as much before the match as fits.
        start = word_start_at_or_after(chars, len - max, first);
    } else {
        end = word_end_at_or_before(chars, end, last_of_first.min(end));
    }
    (start, end)
}

/// The first position from `from` up to `limit` that starts a word (follows a space), or a safe
/// place to cut if none does.
fn word_start_at_or_after(chars: &[(char, bool)], from: usize, limit: usize) -> usize {
    if from == 0 || chars[from - 1].0 == ' ' {
        return from;
    }
    match chars[from..limit].iter().position(|&(c, _)| c == ' ') {
        Some(n) => from + n + 1,
        None => safe_cut(chars, from),
    }
}

/// The last position from `to` down to `limit` that ends a word (precedes a space), or a safe
/// place to cut if none does.
fn word_end_at_or_before(chars: &[(char, bool)], to: usize, limit: usize) -> usize {
    if to == chars.len() || chars[to].0 == ' ' {
        return to;
    }
    match chars[limit..to].iter().rposition(|&(c, _)| c == ' ') {
        Some(n) => limit + n,
        None => safe_cut(chars, to),
    }
}

/// `at`, or the nearest position before it that doesn't cut into a character sequence shown as
/// one (a combining mark, a joiner, a variation selector, an emoji modifier or tag).
fn safe_cut(chars: &[(char, bool)], mut at: usize) -> usize {
    while at > 0 && at < chars.len() && continues(chars[at].0, chars[at - 1].0) {
        at -= 1;
    }
    at
}

fn continues(c: char, before: char) -> bool {
    is_combining_mark(c)
        || before == '\u{200d}'
        || matches!(c, '\u{200d}' | '\u{fe00}'..='\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}' | '\u{e0020}'..='\u{e007f}')
}

/// `text` with every occurrence of each of `words` highlighted, ignoring case: how search shows
/// why a name matched.
pub(crate) fn highlight_words(text: &str, words: &[String]) -> HighlightedText {
    // Lowercase, character by character, remembering each lowercase character's source.
    let mut lower: Vec<char> = Vec::with_capacity(text.len());
    let mut source: Vec<usize> = Vec::with_capacity(text.len());
    let originals: Vec<char> = text.chars().collect();
    for (n, c) in originals.iter().enumerate() {
        for lowered in c.to_lowercase() {
            lower.push(lowered);
            source.push(n);
        }
    }
    let mut marked = vec![false; originals.len()];
    for word in words {
        let word: Vec<char> = word.chars().flat_map(char::to_lowercase).collect();
        if word.is_empty() || word.len() > lower.len() {
            continue;
        }
        for at in 0..=lower.len() - word.len() {
            if lower[at..at + word.len()] == word[..] {
                marked[source[at]..=source[at + word.len() - 1]].fill(true);
            }
        }
    }
    let mut highlights = Vec::new();
    let mut units = 0u32;
    let mut open: Option<u32> = None;
    for (c, marked) in originals.iter().zip(marked) {
        match (marked, open) {
            (true, None) => open = Some(units),
            (false, Some(from)) => {
                highlights.push(TextRange {
                    start: from,
                    end: units,
                });
                open = None;
            }
            _ => {}
        }
        units += c.len_utf16() as u32;
    }
    if let Some(from) = open {
        highlights.push(TextRange {
            start: from,
            end: units,
        });
    }
    HighlightedText {
        text: text.to_owned(),
        highlights,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The highlighted parts of `highlighted`, read the way JavaScript would slice them.
    fn parts(highlighted: &HighlightedText) -> Vec<String> {
        let units: Vec<u16> = highlighted.text.encode_utf16().collect();
        highlighted
            .highlights
            .iter()
            .map(|range| String::from_utf16(&units[range.start as usize..range.end as usize]))
            .collect::<Result<_, _>>()
            .expect("ranges never split a surrogate pair")
    }

    fn marked(text: &str) -> HighlightedText {
        let (text, ranges) = unmark(text);
        snippet(&text, &ranges)
    }

    #[test]
    fn stored_text_has_no_markers_or_other_controls() {
        assert_eq!(
            stored_text("a\u{1}b\u{2}c\u{7f}d\u{85}e\tf\ng\r"),
            "a b c d e\tf\ng "
        );
    }

    #[test]
    fn unmarks_headlines() {
        let (text, ranges) = unmark("The \u{1}launch\u{2} of \u{1}launches\u{2}");
        assert_eq!(text, "The launch of launches");
        assert_eq!(ranges, [4..10, 14..22]);
        assert_eq!(unmark("stray \u{2} and \u{1}open").0, "stray  and open");
        let none: [Range<usize>; 0] = [];
        assert_eq!(unmark("stray \u{2} and \u{1}open").1, none);
        assert_eq!(unmark("empty \u{1}\u{2}").1, none);
    }

    #[test]
    fn merges_ranges() {
        assert_eq!(merge(vec![5..9, 0..2, 1..3, 9..10, 4..4]), [0..3, 5..10]);
    }

    #[test]
    fn short_texts_are_whole_with_whitespace_collapsed() {
        let snippet = marked("  First \u{1}launch\u{2}\n\n\tsecond   line  ");
        assert_eq!(snippet.text, "First launch second line");
        assert_eq!(parts(&snippet), ["launch"]);
        assert_eq!(snippet.highlights, [TextRange { start: 6, end: 12 }]);
    }

    #[test]
    fn adjacent_matches_stay_apart_unless_the_space_between_is_marked() {
        let snippet = marked("\u{1}big\u{2} \u{1}launch\u{2}");
        assert_eq!(parts(&snippet), ["big", "launch"]);
        let (text, _) = unmark("big launch");
        let whole = std::iter::once(0..text.len()).collect::<Vec<_>>();
        let snippet = super::snippet(&text, &whole);
        assert_eq!(parts(&snippet), ["big launch"]);
    }

    #[test]
    fn offsets_are_utf16_code_units() {
        // An emoji family (ZWJ sequence, surrogate pairs), a combining accent, right-to-left
        // Hebrew and Arabic, and a match after all of them.
        let snippet = marked(
            "\u{1f469}\u{200d}\u{1f469}\u{200d}\u{1f467} cafe\u{301} \u{1}\u{5e9}\u{5dc}\u{5d5}\u{5dd}\u{2} \u{645}\u{631} \u{1}\u{1d49c}x\u{2}",
        );
        assert_eq!(
            parts(&snippet),
            ["\u{5e9}\u{5dc}\u{5d5}\u{5dd}", "\u{1d49c}x"]
        );
        assert_eq!(
            snippet.highlights,
            [
                TextRange { start: 15, end: 19 },
                TextRange { start: 23, end: 26 },
            ]
        );
    }

    #[test]
    fn long_texts_show_a_window_around_the_first_match() {
        let before = "word ".repeat(100);
        let after = " more".repeat(100);
        let snippet = marked(&format!("{before}the \u{1}launch\u{2} plan{after}"));

        assert!(
            snippet.text.starts_with("\u{2026}word "),
            "{}",
            snippet.text
        );
        assert!(snippet.text.ends_with(" more\u{2026}"), "{}", snippet.text);
        let shown = snippet.text.chars().count();
        assert!(shown <= SNIPPET_LENGTH + 2, "{shown}");
        assert_eq!(parts(&snippet), ["launch"]);
        let lead = snippet.text.find("launch").unwrap();
        assert!(
            (40..=70).contains(&lead),
            "the match is near the start: {lead}"
        );
    }

    #[test]
    fn a_match_near_the_end_fills_the_window_before_it() {
        let text = format!("{}the end \u{1}launch\u{2}", "word ".repeat(100));
        let snippet = marked(&text);
        assert!(snippet.text.starts_with("\u{2026}word "));
        assert!(snippet.text.ends_with("the end launch"));
        assert!(snippet.text.chars().count() >= SNIPPET_LENGTH - 5);
        assert_eq!(parts(&snippet), ["launch"]);
    }

    #[test]
    fn a_text_without_a_match_starts_at_the_beginning() {
        let snippet = marked(&"word ".repeat(100));
        assert!(snippet.text.starts_with("word word"));
        assert!(snippet.text.ends_with("word\u{2026}"));
        assert!(snippet.highlights.is_empty());
    }

    #[test]
    fn hard_cuts_never_split_what_shows_as_one_character() {
        // No spaces at all: the cut can't fall at a word boundary.
        let family = "\u{1f469}\u{200d}\u{1f469}\u{200d}\u{1f467}";
        let text = format!("{}\u{1}x\u{2}{}", family.repeat(30), "e\u{301}".repeat(200));
        let snippet = marked(&text);
        assert_eq!(parts(&snippet), ["x"]);
        let inner = snippet.text.trim_matches('\u{2026}');
        assert!(!inner.starts_with('\u{200d}'), "{inner:?}");
        assert!(inner.starts_with('\u{1f469}'), "{inner:?}");
        assert!(
            !inner.ends_with('e'),
            "an accent isn't cut off its letter: {inner:?}"
        );
    }

    #[test]
    fn names_highlight_every_query_word_ignoring_case() {
        let name = highlight_words("Ada Lovelace-Adams", &["ada".into(), "LOVE".into()]);
        assert_eq!(parts(&name), ["Ada", "Love", "Ada"]);
        assert_eq!(name.text, "Ada Lovelace-Adams");
    }

    #[test]
    fn names_map_longer_lowercase_back_to_the_original() {
        // 'İ' lowercases to two characters; the highlight still covers exactly the original ones.
        let name = highlight_words(
            "\u{130}stanbul \u{1f680} Office",
            &["i\u{307}st".into(), "office".into()],
        );
        assert_eq!(parts(&name), ["\u{130}st", "Office"]);
        assert_eq!(
            name.highlights,
            [
                TextRange { start: 0, end: 3 },
                TextRange { start: 12, end: 18 }
            ]
        );
        assert!(
            highlight_words("Ada", &["".into(), "adam".into()])
                .highlights
                .is_empty()
        );
    }
}
