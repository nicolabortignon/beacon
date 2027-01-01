//! The name a file is downloaded under.

/// Longest name, in code points.
const MAX_CHARS: usize = 200;
/// Longest ending after the last dot that still counts as an extension.
const MAX_EXTENSION_CHARS: usize = 16;
/// What a name, or the part before its extension, with nothing visible becomes.
const FALLBACK: &str = "file";
/// The zero-width non-joiner and joiner: format characters that emoji and some scripts need.
const JOINERS: [char; 2] = ['\u{200C}', '\u{200D}'];

/// Every format character (general category Cf) in Unicode 17.0, as runs of first and last, in the
/// order of DerivedGeneralCategory.txt: 170 of them, the same since Unicode 15.0.
const FORMAT: &[(char, char)] = &[
    ('\u{00AD}', '\u{00AD}'),
    ('\u{0600}', '\u{0605}'),
    ('\u{061C}', '\u{061C}'),
    ('\u{06DD}', '\u{06DD}'),
    ('\u{070F}', '\u{070F}'),
    ('\u{0890}', '\u{0891}'),
    ('\u{08E2}', '\u{08E2}'),
    ('\u{180E}', '\u{180E}'),
    ('\u{200B}', '\u{200F}'),
    ('\u{202A}', '\u{202E}'),
    ('\u{2060}', '\u{2064}'),
    ('\u{2066}', '\u{206F}'),
    ('\u{FEFF}', '\u{FEFF}'),
    ('\u{FFF9}', '\u{FFFB}'),
    ('\u{110BD}', '\u{110BD}'),
    ('\u{110CD}', '\u{110CD}'),
    ('\u{13430}', '\u{1343F}'),
    ('\u{1BCA0}', '\u{1BCA3}'),
    ('\u{1D173}', '\u{1D17A}'),
    ('\u{E0001}', '\u{E0001}'),
    ('\u{E0020}', '\u{E007F}'),
];

/// Letters and symbols that draw nothing: the Hangul fillers and the blank Braille pattern.
const BLANKS: [char; 5] = ['\u{115F}', '\u{1160}', '\u{2800}', '\u{3164}', '\u{FFA0}'];

/// Cleans an uploaded file's name:
/// - only the last path component is kept, whether the separators are `/` or `\`;
/// - control characters, line and paragraph separators, and every format character (general
///   category Cf: the bidirectional controls, zero-width characters, byte order mark, tags and
///   the rest) but the joiners U+200C and U+200D are removed, and so are the Hangul fillers and
///   the blank Braille pattern;
/// - surrounding whitespace is trimmed;
/// - a name with nothing visible before its extension gets `file` as its stem, and other leading
///   dots are dropped, so no name is hidden: `.env`, `\u{3164}.exe` (a Hangul filler) and
///   `.config.json` become `file.env`, `file.exe` and `config.json`;
/// - a name longer than 200 code points is shortened, keeping its extension;
/// - a name with nothing visible left, or only dots (`.`, `..`), becomes `file`.
pub fn sanitise_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base.chars().filter(|&c| !is_removed(c)).collect();
    let (stem, extension) = split_extension(cleaned.trim());
    let room = extension.map_or(MAX_CHARS, |extension| {
        MAX_CHARS - 1 - extension.chars().count()
    });
    let stem = stem.trim_start_matches(|c: char| c == '.' || c.is_whitespace());
    let stem = truncate(stem, room);
    let stem = if is_visible(stem) { stem } else { FALLBACK };
    match extension {
        Some(extension) => format!("{stem}.{extension}"),
        None => stem.to_owned(),
    }
}

fn is_removed(c: char) -> bool {
    let format = FORMAT
        .iter()
        .any(|&(first, last)| (first..=last).contains(&c));
    c.is_control()
        || matches!(c, '\u{2028}' | '\u{2029}')
        || (format && !JOINERS.contains(&c))
        || BLANKS.contains(&c)
}

/// Splits `name` into its stem and extension: what follows the last dot, when it's visible, has no
/// whitespace and is at most [`MAX_EXTENSION_CHARS`] code points long. The stem may be empty.
fn split_extension(name: &str) -> (&str, Option<&str>) {
    match name.rsplit_once('.') {
        Some((stem, extension))
            if is_visible(extension)
                && !extension.contains(char::is_whitespace)
                && extension.chars().count() <= MAX_EXTENSION_CHARS =>
        {
            (stem, Some(extension))
        }
        _ => (name, None),
    }
}

/// The first `max` code points of `text`, without the whitespace a cut exposes.
fn truncate(text: &str, max: usize) -> &str {
    match text.char_indices().nth(max) {
        Some((end, _)) => text[..end].trim_end(),
        None => text,
    }
}

/// Whether `text` has anything besides whitespace, dots and joiners.
fn is_visible(text: &str) -> bool {
    text.chars()
        .any(|c| !c.is_whitespace() && c != '.' && !JOINERS.contains(&c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned() {
        let cases: &[(&str, &str)] = &[
            ("report.pdf", "report.pdf"),
            ("archive.tar.gz", "archive.tar.gz"),
            (
                "Quarterly report (final).pdf",
                "Quarterly report (final).pdf",
            ),
            ("Café menu.pdf", "Café menu.pdf"),
            ("写真.jpg", "写真.jpg"),
            ("👩‍👩‍👧 family.png", "👩‍👩‍👧 family.png"),
            ("  padded.txt  ", "padded.txt"),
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
            // So does every other format character, whether it draws nothing, like soft hyphens,
            // word joiners and invisible operators, or hides text, like tags.
            ("soft\u{AD}hyphen.txt", "softhyphen.txt"),
            ("word\u{2060}joiner\u{2062}.txt", "wordjoiner.txt"),
            (
                "report\u{E0001}\u{E0073}\u{E0065}\u{E0063}\u{E0072}\u{E0065}\u{E0074}.pdf",
                "report.pdf",
            ),
            // Even where emoji use tags: England's flag becomes a black one.
            (
                "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} team.png",
                "\u{1F3F4} team.png",
            ),
            // The Hangul fillers and the blank Braille pattern draw nothing either.
            ("a\u{115F}\u{1160}\u{3164}\u{FFA0}\u{2800}b.txt", "ab.txt"),
            // Joiners stay, since emoji and some scripts need them, but alone they draw nothing.
            ("a\u{200C}b.txt", "a\u{200C}b.txt"),
            ("\u{200D}\u{200C}", "file"),
            // A name with nothing visible before its extension gets `file` as its stem.
            ("\u{3164}\u{3164}.exe", "file.exe"),
            ("\u{2800}.pdf", "file.pdf"),
            ("\u{200D} .txt", "file.txt"),
            ("dir/\u{202E}.exe", "file.exe"),
            // No name starts with a dot, so none is hidden: leading dots go, and a name that was
            // only an extension gets `file` as its stem too.
            (".env", "file.env"),
            (".gitignore", "file.gitignore"),
            ("/home/me/.bashrc", "file.bashrc"),
            ("..env", "file.env"),
            (". .env", "file.env"),
            (".config.json", "config.json"),
            ("...notes.txt", "notes.txt"),
            (". my notes", "my notes"),
            (".\u{200D}", "file"),
            // Nothing left.
            ("", "file"),
            ("   ", "file"),
            ("\u{202E}", "file"),
            ("\n\r\t", "file"),
            ("dir/\u{202E}", "file"),
            ("\u{3164}\u{2800}", "file"),
        ];
        for (name, expected) in cases {
            assert_eq!(&sanitise_file_name(name), expected, "{name:?}");
        }
    }

    #[test]
    fn every_format_character_goes_but_the_joiners() {
        // The first and last character of each run of format characters (general category Cf) in
        // Unicode 17.0, from DerivedGeneralCategory.txt.
        let runs: &[&str] = &[
            "\u{AD}",
            "\u{600}\u{605}",
            "\u{61C}",
            "\u{6DD}",
            "\u{70F}",
            "\u{890}\u{891}",
            "\u{8E2}",
            "\u{180E}",
            "\u{200B}\u{200F}",
            "\u{202A}\u{202E}",
            "\u{2060}\u{2064}",
            "\u{2066}\u{206F}",
            "\u{FEFF}",
            "\u{FFF9}\u{FFFB}",
            "\u{110BD}",
            "\u{110CD}",
            "\u{13430}\u{1343F}",
            "\u{1BCA0}\u{1BCA3}",
            "\u{1D173}\u{1D17A}",
            "\u{E0001}",
            "\u{E0020}\u{E007F}",
        ];
        for run in runs {
            let name = format!("a{run}b.txt");
            assert_eq!(sanitise_file_name(&name), "ab.txt", "{run:?}");
        }
        // The joiners stay, and so do visible characters next to the runs.
        let kept: &[&str] = &[
            "\u{200C}",
            "\u{200D}",
            "\u{AC}\u{AE}",
            "\u{606}\u{61B}\u{61D}",
            "\u{6DE}\u{710}",
            "\u{2010}\u{2070}",
            "\u{FFFC}",
            "\u{110BE}\u{1342F}\u{1BC9F}",
        ];
        for run in kept {
            let name = format!("a{run}b.txt");
            assert_eq!(sanitise_file_name(&name), name, "{run:?}");
        }
    }

    #[test]
    fn the_format_table_has_as_many_characters_as_unicode() {
        // DerivedGeneralCategory.txt's total for Cf.
        let count: u32 = FORMAT
            .iter()
            .map(|&(first, last)| u32::from(last) - u32::from(first) + 1)
            .sum();
        assert_eq!(count, 170);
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

        // A cut that leaves nothing visible before the extension leaves `file` there.
        let joined = format!("{}g.pdf", "\u{200D}".repeat(300));
        assert_eq!(sanitise_file_name(&joined), "file.pdf");
    }
}
