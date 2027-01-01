//! Cleaning the text a page gives for its title, description and site name.

/// The longest title, in code points.
pub const MAX_TITLE_CHARS: usize = 200;
/// The longest description, in code points.
pub const MAX_DESCRIPTION_CHARS: usize = 300;
/// The longest site name, in code points.
pub const MAX_SITE_NAME_CHARS: usize = 80;

/// Text fit to show as a preview field, or `None` when nothing visible is left.
///
/// Character references are already decoded by the HTML tokenizer. Here:
/// - control characters go, as do invisible format characters (Unicode's category Cf): among
///   them the bidi embeddings, overrides and isolates (U+202A–U+202E, U+2066–U+2069) that could
///   reorder the text around the preview, zero-width spaces, stray byte order marks and tag
///   characters. The zero-width non-joiner and joiner and the left-to-right, right-to-left and
///   Arabic letter marks stay, because scripts, emoji and right-to-left text need them;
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
    if c.is_ascii() {
        return c.is_ascii_control();
    }
    c.is_control()
        || (FORMAT_CHARACTERS.iter().any(|range| range.contains(&c)) && !KEPT.contains(&c))
}

/// Unicode 16.0's format characters (general category Cf), and the unassigned rest of the tag
/// block.
const FORMAT_CHARACTERS: &[std::ops::RangeInclusive<char>] = &[
    '\u{ad}'..='\u{ad}',
    '\u{600}'..='\u{605}',
    '\u{61c}'..='\u{61c}',
    '\u{6dd}'..='\u{6dd}',
    '\u{70f}'..='\u{70f}',
    '\u{890}'..='\u{891}',
    '\u{8e2}'..='\u{8e2}',
    '\u{180e}'..='\u{180e}',
    '\u{200b}'..='\u{200f}',
    '\u{202a}'..='\u{202e}',
    '\u{2060}'..='\u{2064}',
    '\u{2066}'..='\u{206f}',
    '\u{feff}'..='\u{feff}',
    '\u{fff9}'..='\u{fffb}',
    '\u{110bd}'..='\u{110bd}',
    '\u{110cd}'..='\u{110cd}',
    '\u{13430}'..='\u{1343f}',
    '\u{1bca0}'..='\u{1bca3}',
    '\u{1d173}'..='\u{1d17a}',
    '\u{e0000}'..='\u{e007f}',
];

/// The format characters text needs: the zero-width non-joiner and joiner, and the left-to-right,
/// right-to-left and Arabic letter marks.
const KEPT: [char; 5] = ['\u{200c}', '\u{200d}', '\u{200e}', '\u{200f}', '\u{61c}'];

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
    fn keeps_the_format_characters_text_needs() {
        for c in ['\u{200c}', '\u{200d}', '\u{200e}', '\u{200f}', '\u{61c}'] {
            let text = format!("a{c}b");
            assert_eq!(clean(&text, 200), Some(text.clone()), "U+{:04X}", c as u32);
        }
    }

    /// Unicode 16.0's format characters (general category Cf), and the rest of the tag block.
    const FORMAT_CHARACTERS: &[(u32, u32)] = &[
        (0xad, 0xad),
        (0x600, 0x605),
        (0x6dd, 0x6dd),
        (0x70f, 0x70f),
        (0x890, 0x891),
        (0x8e2, 0x8e2),
        (0x180e, 0x180e),
        (0x200b, 0x200b),
        (0x202a, 0x202e),
        (0x2060, 0x2064),
        (0x2066, 0x206f),
        (0xfeff, 0xfeff),
        (0xfff9, 0xfffb),
        (0x110bd, 0x110bd),
        (0x110cd, 0x110cd),
        (0x13430, 0x1343f),
        (0x1bca0, 0x1bca3),
        (0x1d173, 0x1d17a),
        (0xe0000, 0xe007f),
    ];

    #[test]
    fn removes_other_format_characters() {
        for &(first, last) in FORMAT_CHARACTERS {
            for code in first..=last {
                let c = char::from_u32(code).unwrap();
                assert_eq!(
                    clean(&format!("a{c}b"), 200).as_deref(),
                    Some("ab"),
                    "U+{code:04X}"
                );
            }
        }
        // A subdivision flag loses its tags and stays a flag.
        let england = "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";
        assert_eq!(clean(england, 200).as_deref(), Some("\u{1f3f4}"));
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
