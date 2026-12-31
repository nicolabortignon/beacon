//! Character classes shared by hashtag detection and the bare-URL matcher. They match the
//! TypeScript parser in `@beacon/core` (`packages/core/src/markdown/text.ts`) and linkify-it.

use std::sync::LazyLock;

use regex::Regex;

/// Characters after which a hashtag may start, besides whitespace: opening brackets and quotes, and
/// the invisible direction marks (LRM, RLM and the Arabic letter mark) that right-to-left text
/// often holds.
const HASHTAG_OPENERS: &[char] = &[
    '(', '[', '{', '"', '\'', '\u{201c}', '\u{2018}', '\u{ab}', '\u{200e}', '\u{200f}', '\u{61c}',
];

/// Unicode `White_Space`: Rust's `char::is_whitespace`, and the class the TypeScript parser spells
/// out (JavaScript's `\s` differs).
pub(crate) fn is_white_space(c: char) -> bool {
    c.is_whitespace()
}

pub(crate) fn trim_white_space(text: &str) -> &str {
    text.trim_matches(is_white_space)
}

/// Whether a hashtag may start right after `c`.
pub(crate) fn is_token_boundary(c: char) -> bool {
    is_white_space(c) || HASHTAG_OPENERS.contains(&c)
}

static PUNCTUATION_OR_SYMBOL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\p{P}\p{S}]$").expect("valid character class"));

/// Punctuation for CommonMark's delimiter rules: Unicode punctuation and symbols, as markdown-it's
/// `isPunctChar` counts them.
pub(crate) fn is_markdown_punctuation(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_punctuation();
    }
    matches_class(&PUNCTUATION_OR_SYMBOL, c)
}

static ZPCC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\p{Z}\p{P}\p{Cc}]$").expect("valid character class"));
static ZCC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\p{Z}\p{Cc}]$").expect("valid character class"));

fn matches_class(class: &Regex, c: char) -> bool {
    let mut buffer = [0; 4];
    class.is_match(c.encode_utf8(&mut buffer))
}

/// Unicode separators, punctuation or control characters (linkify-it's `src_ZPCc`).
pub(crate) fn is_zpcc(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_control() || c == ' ' || is_ascii_unicode_punctuation(c);
    }
    matches_class(&ZPCC, c)
}

/// Unicode separators or control characters (linkify-it's `src_ZCc`).
pub(crate) fn is_zcc(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_control() || c == ' ';
    }
    matches_class(&ZCC, c)
}

/// ASCII characters in Unicode's punctuation categories. The others that Rust calls ASCII
/// punctuation (`$+<=>^`|~`) are symbols.
fn is_ascii_unicode_punctuation(c: char) -> bool {
    matches!(
        c,
        '!' | '"'
            | '#'
            | '%'
            | '&'
            | '\''
            | '('
            | ')'
            | '*'
            | ','
            | '-'
            | '.'
            | '/'
            | ':'
            | ';'
            | '?'
            | '@'
            | '['
            | '\\'
            | ']'
            | '_'
            | '{'
            | '}'
    )
}

/// `<`, `>` and the fullwidth vertical line end a URL wherever they appear.
pub(crate) fn is_text_separator(c: char) -> bool {
    matches!(c, '<' | '>' | '\u{ff5c}')
}

/// A character allowed in a host name: anything but separators, punctuation and controls.
pub(crate) fn is_pseudo_letter(c: char) -> bool {
    !is_text_separator(c) && !is_zpcc(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_punctuation_matches_the_unicode_categories() {
        for c in (0u8..128).map(char::from) {
            assert_eq!(is_zpcc(c), matches_class(&ZPCC, c), "{c:?}");
            assert_eq!(is_zcc(c), matches_class(&ZCC, c), "{c:?}");
        }
    }

    #[test]
    fn markdown_punctuation_includes_symbols() {
        for c in [
            '!',
            '~',
            '$',
            '+',
            '\u{ab}',
            '\u{2014}',
            '\u{20ac}',
            '\u{1f600}',
        ] {
            assert!(is_markdown_punctuation(c), "{c:?}");
        }
        for c in ['a', '1', ' ', '\u{e9}', '\u{5d0}', '\u{200f}'] {
            assert!(!is_markdown_punctuation(c), "{c:?}");
        }
    }

    #[test]
    fn direction_marks_are_boundaries_but_joiners_are_not() {
        for c in ['\u{200e}', '\u{200f}', '\u{61c}', ' ', '(', '\u{ab}'] {
            assert!(is_token_boundary(c), "{c:?}");
        }
        for c in ['\u{200c}', '\u{200d}', '\u{202b}', 'a', '#'] {
            assert!(!is_token_boundary(c), "{c:?}");
        }
    }

    #[test]
    fn white_space_is_the_unicode_property() {
        for c in [
            '\t', '\n', '\u{b}', '\u{c}', '\r', ' ', '\u{85}', '\u{a0}', '\u{1680}', '\u{2000}',
            '\u{200a}', '\u{2028}', '\u{2029}', '\u{202f}', '\u{205f}', '\u{3000}',
        ] {
            assert!(is_white_space(c), "{c:?}");
        }
        for c in ['\u{feff}', '\u{200b}', '\u{200f}', 'a', '#'] {
            assert!(!is_white_space(c), "{c:?}");
        }
    }
}
