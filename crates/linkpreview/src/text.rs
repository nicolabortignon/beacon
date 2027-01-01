//! Cleaning the text a page gives for its title, description and site name.

// Until the head parser calls `clean`.
#![cfg_attr(not(test), allow(dead_code))]

/// The longest title, in code points.
pub const MAX_TITLE_CHARS: usize = 200;
/// The longest description, in code points.
pub const MAX_DESCRIPTION_CHARS: usize = 300;
/// The longest site name, in code points.
pub const MAX_SITE_NAME_CHARS: usize = 80;

/// Text fit to show as a preview field, or `None` when nothing visible is left.
///
/// Character references are already decoded by the HTML tokenizer. Here:
/// - control characters go, as do bidi embeddings, overrides and isolates (U+202A–U+202E,
///   U+2066–U+2069), which could reorder the text around the preview, and stray byte order marks;
/// - each run of whitespace becomes one space, and the ends are trimmed;
/// - text longer than `max` code points is cut to `max`, the last being "…".
pub(crate) fn clean(raw: &str, max: usize) -> Option<String> {
    debug_assert!(max > 0);
    let mut kept: Vec<char> = Vec::new();
    let mut space = false;
    for c in raw.chars() {
        if c.is_whitespace() {
            space = true;
            continue;
        }
        if is_removed(c) {
            continue;
        }
        if space && !kept.is_empty() {
            kept.push(' ');
        }
        space = false;
        kept.push(c);
        if kept.len() > max {
            break;
        }
    }
    if kept.is_empty() {
        return None;
    }
    if kept.len() > max {
        kept.truncate(max - 1);
        // A space or zero-width joiner would be left dangling before the ellipsis.
        while kept.last().is_some_and(|&c| c == ' ' || c == '\u{200d}') {
            kept.pop();
        }
        kept.push('…');
    }
    Some(kept.into_iter().collect())
}

fn is_removed(c: char) -> bool {
    c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collapses_and_trims_whitespace() {
        assert_eq!(
            clean("  Hello,\n\t  world  \r\n", 200).as_deref(),
            Some("Hello, world")
        );
        // No-break, em and ideographic spaces, and line and paragraph separators, are whitespace.
        assert_eq!(
            clean("a\u{a0}\u{2003}b\u{3000}c\u{2028}d\u{2029}e", 200).as_deref(),
            Some("a b c d e")
        );
    }

    #[test]
    fn removes_control_characters() {
        assert_eq!(
            clean("a\u{0}b\u{7}c\u{1b}[31md\u{7f}e\u{9f}f", 200).as_deref(),
            Some("abc[31mdef")
        );
    }

    #[test]
    fn removes_bidi_embeddings_overrides_and_isolates() {
        for c in [
            '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}', '\u{2067}',
            '\u{2068}', '\u{2069}',
        ] {
            assert_eq!(
                clean(&format!("invoice{c}fdp.exe"), 200).as_deref(),
                Some("invoicefdp.exe"),
                "U+{:04X}",
                c as u32
            );
        }
    }

    #[test]
    fn keeps_direction_marks_and_joiners() {
        assert_eq!(
            clean("\u{5e9}\u{5dc}\u{5d5}\u{5dd}\u{200f} (1)", 200).as_deref(),
            Some("\u{5e9}\u{5dc}\u{5d5}\u{5dd}\u{200f} (1)")
        );
        assert_eq!(clean("👩\u{200d}💻", 200).as_deref(), Some("👩\u{200d}💻"));
    }

    #[test]
    fn removes_byte_order_marks() {
        assert_eq!(
            clean("\u{feff}Title\u{feff}", 200).as_deref(),
            Some("Title")
        );
    }

    #[test]
    fn nothing_visible_is_none() {
        for raw in ["", "   ", "\n\t", "\u{202e}", "\u{7}\u{feff} \u{2066}"] {
            assert_eq!(clean(raw, 200), None, "{raw:?}");
        }
    }

    #[test]
    fn keeps_text_up_to_the_limit() {
        let exact = "a".repeat(200);
        assert_eq!(clean(&exact, 200), Some(exact));
        let multibyte = "é".repeat(300);
        assert_eq!(clean(&multibyte, 300), Some(multibyte));
    }

    #[test]
    fn cuts_longer_text_with_an_ellipsis() {
        let cut = clean(&"a".repeat(201), 200).unwrap();
        assert_eq!(cut.chars().count(), 200);
        assert_eq!(cut, format!("{}…", "a".repeat(199)));

        let cut = clean(&"é".repeat(1000), 80).unwrap();
        assert_eq!(cut, format!("{}…", "é".repeat(79)));
    }

    #[test]
    fn counts_after_collapsing_whitespace() {
        let spaced = format!("{}{}", "a ".repeat(100), "   ".repeat(100));
        assert_eq!(
            clean(&spaced, 200).as_deref(),
            Some("a ".repeat(100).trim_end())
        );
    }

    #[test]
    fn never_leaves_a_space_or_joiner_before_the_ellipsis() {
        let before_space = format!("{} {}", "a".repeat(198), "b".repeat(10));
        assert_eq!(
            clean(&before_space, 200),
            Some(format!("{}…", "a".repeat(198)))
        );

        let before_joiner = format!("{}👨\u{200d}👩xyz", "a".repeat(197));
        assert_eq!(
            clean(&before_joiner, 200),
            Some(format!("{}👨…", "a".repeat(197)))
        );
    }
}
