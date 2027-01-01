//! The name a file is downloaded under.

/// Longest name, in code points.
const MAX_CHARS: usize = 200;
/// Longest ending after the last dot that still counts as an extension when a name is shortened.
const MAX_EXTENSION_CHARS: usize = 16;
/// What a name with nothing left becomes.
const FALLBACK: &str = "file";

/// Cleans an uploaded file's name:
/// - only the last path component is kept, whether the separators are `/` or `\`;
/// - control characters, line and paragraph separators, the zero-width space and byte order mark,
///   and every bidirectional formatting character (embeddings, overrides and isolates,
///   U+202A–U+202E and U+2066–U+2069, and the marks U+200E, U+200F and U+061C) are removed;
/// - surrounding whitespace is trimmed;
/// - a name longer than 200 code points is shortened, keeping its extension;
/// - a name with nothing visible left, or only dots (`.`, `..`), becomes `file`.
pub fn sanitise_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base.chars().filter(|&c| !is_removed(c)).collect();
    let trimmed = cleaned.trim();
    let shortened = shorten(trimmed);
    let visible = shortened
        .chars()
        .any(|c| !c.is_whitespace() && !matches!(c, '.' | '\u{200C}' | '\u{200D}'));
    if visible {
        shortened
    } else {
        FALLBACK.to_owned()
    }
}

fn is_removed(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{061C}'
                | '\u{200B}'
                | '\u{200E}'
                | '\u{200F}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
                | '\u{FEFF}'
        )
}

/// Shortens `name` to [`MAX_CHARS`] code points, cutting the stem rather than the extension.
fn shorten(name: &str) -> String {
    if name.chars().count() <= MAX_CHARS {
        return name.to_owned();
    }
    let extension = name
        .rsplit_once('.')
        .filter(|(stem, extension)| {
            !stem.is_empty()
                && !extension.is_empty()
                && extension.chars().count() <= MAX_EXTENSION_CHARS
                && !extension.contains(char::is_whitespace)
        })
        .map(|(_, extension)| extension);
    match extension {
        Some(extension) => {
            let keep = MAX_CHARS - 1 - extension.chars().count();
            let stem: String = name.chars().take(keep).collect();
            format!("{}.{extension}", stem.trim_end())
        }
        None => name
            .chars()
            .take(MAX_CHARS)
            .collect::<String>()
            .trim_end()
            .to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned() {
        let cases: &[(&str, &str)] = &[
            ("report.pdf", "report.pdf"),
            (
                "Quarterly report (final).pdf",
                "Quarterly report (final).pdf",
            ),
            ("Café menu.pdf", "Café menu.pdf"),
            ("写真.jpg", "写真.jpg"),
            ("👩‍👩‍👧 family.png", "👩‍👩‍👧 family.png"),
            ("  padded.txt  ", "padded.txt"),
            (".env", ".env"),
            // Paths, from either kind of system, lose everything but the last component.
            ("/etc/passwd", "passwd"),
            ("../../secret.txt", "secret.txt"),
            ("C:\\Users\\me\\Desktop\\notes.txt", "notes.txt"),
            ("folder/", "file"),
            ("..", "file"),
            (".", "file"),
            ("...", "file"),
            ("a/..", "file"),
            ("a\\..\\..", "file"),
            // Control characters and line breaks go.
            ("a\u{0}b.txt", "ab.txt"),
            ("line\nbreak.txt", "linebreak.txt"),
            ("tab\there.txt", "tabhere.txt"),
            ("bell\u{7}\u{7f}\u{9f}.txt", "bell.txt"),
            ("para\u{2029}graph\u{2028}.txt", "paragraph.txt"),
            // Bidirectional overrides, embeddings, isolates and marks go, so no name can pretend
            // to end in something it doesn't.
            ("invoice\u{202E}fdp.exe", "invoicefdp.exe"),
            ("\u{202A}\u{202B}\u{202C}\u{202D}x.txt", "x.txt"),
            ("\u{2066}\u{2067}\u{2068}\u{2069}x.txt", "x.txt"),
            ("\u{200E}\u{200F}\u{61C}x.txt", "x.txt"),
            ("zero\u{200B}width\u{FEFF}.txt", "zerowidth.txt"),
            // Joiners stay, since emoji and some scripts need them, but alone they draw nothing.
            ("a\u{200C}b.txt", "a\u{200C}b.txt"),
            ("\u{200D}\u{200C}", "file"),
            // Nothing left.
            ("", "file"),
            ("   ", "file"),
            ("\u{202E}", "file"),
            ("\n\r\t", "file"),
            ("dir/\u{202E}", "file"),
        ];
        for (name, expected) in cases {
            assert_eq!(&sanitise_file_name(name), expected, "{name:?}");
        }
    }

    #[test]
    fn long_names_are_shortened_to_200_code_points_keeping_the_extension() {
        let long = format!("{}.pdf", "a".repeat(300));
        let cleaned = sanitise_file_name(&long);
        assert_eq!(cleaned.chars().count(), 200);
        assert_eq!(cleaned, format!("{}.pdf", "a".repeat(196)));

        // Counted in code points, not bytes.
        let long = format!("{}.txt", "é".repeat(250));
        let cleaned = sanitise_file_name(&long);
        assert_eq!(cleaned.chars().count(), 200);
        assert!(cleaned.ends_with(".txt"));

        // Exactly 200 is kept as it is.
        let exact = format!("{}.md", "b".repeat(197));
        assert_eq!(sanitise_file_name(&exact), exact);

        // No extension, or one too long to be a real one: cut at 200.
        let bare = "c".repeat(250);
        assert_eq!(sanitise_file_name(&bare), "c".repeat(200));
        let odd = format!("x.{}", "d".repeat(250));
        assert_eq!(sanitise_file_name(&odd).chars().count(), 200);

        // Whitespace exposed by the cut is trimmed.
        let spaced = format!("{}{}.pdf", "e".repeat(195), " ".repeat(50));
        assert_eq!(
            sanitise_file_name(&spaced),
            format!("{}.pdf", "e".repeat(195))
        );

        // Removed characters don't count towards the limit.
        let hidden = format!("{}{}.txt", "\u{202E}".repeat(500), "f".repeat(10));
        assert_eq!(
            sanitise_file_name(&hidden),
            format!("{}.txt", "f".repeat(10))
        );
    }
}
