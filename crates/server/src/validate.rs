//! Input checks shared by the API handlers. Messages are written for the person filling in the
//! form.

/// Longest name (people, organisation) and single-line profile field, in characters.
pub const MAX_LINE: usize = 100;
/// Longest bio, in characters.
pub const MAX_BIO: usize = 1000;
/// Longest pronouns field, in characters.
pub const MAX_PRONOUNS: usize = 40;

const INVALID_EMAIL: &str = "Enter a valid email address, such as name@example.com.";

/// A required name (a person's or the organisation's): trimmed, 1 to `max` characters, without
/// control characters or line and paragraph separators, and without invisible or text-direction
/// formatting characters, which could make one name look like another's.
pub fn required_line(value: &str, max: usize) -> Result<String, String> {
    if value.chars().any(is_invisible_formatting) {
        return Err("Remove invisible formatting characters.".to_owned());
    }
    match optional_line(value, max)? {
        // Joiners alone draw nothing: such a name is as good as empty.
        Some(line) if !line.chars().all(|c| is_joiner(c) || c.is_whitespace()) => Ok(line),
        _ => Err("This can't be empty.".to_owned()),
    }
}

/// The zero-width space (U+200B), left-to-right, right-to-left and Arabic letter marks (U+200E,
/// U+200F, U+061C), bidirectional embeddings and overrides (U+202A–U+202E), bidirectional isolates
/// (U+2066–U+2069) and the byte order mark (U+FEFF). The zero-width non-joiner and joiner
/// (U+200C, U+200D) aren't among them: Persian and Indic names and emoji sequences need them.
fn is_invisible_formatting(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'
            | '\u{200E}'
            | '\u{200F}'
            | '\u{061C}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Control characters, and the line and paragraph separators (U+2028, U+2029), which aren't
/// control characters but break a line all the same.
fn breaks_a_line(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')
}

/// The zero-width non-joiner (U+200C) and joiner (U+200D).
fn is_joiner(c: char) -> bool {
    matches!(c, '\u{200C}' | '\u{200D}')
}

/// An optional single line of text: trimmed, without control characters or line and paragraph
/// separators; empty means none.
pub fn optional_line(value: &str, max: usize) -> Result<Option<String>, String> {
    let line = value.trim();
    if line.chars().any(breaks_a_line) {
        return Err("Remove line breaks and other control characters.".to_owned());
    }
    check_length(line, max)?;
    Ok((!line.is_empty()).then(|| line.to_owned()))
}

/// What [`image_description`] says about a description that breaks a line or holds invisible
/// formatting.
pub const ONE_LINE_DESCRIPTION: &str =
    "Keep the description on one line, without invisible formatting characters.";

/// An image's description (its alt text): trimmed, at most `max` characters, on one line (no
/// control characters, tab included, or line and paragraph separators) and without invisible or
/// text-direction formatting characters, which could hide or reorder what screen readers read
/// out. Empty is fine: not every image needs one.
pub fn image_description(value: &str, max: usize) -> Result<String, String> {
    let description = value.trim();
    if description
        .chars()
        .any(|c| breaks_a_line(c) || is_invisible_formatting(c))
    {
        return Err(ONE_LINE_DESCRIPTION.to_owned());
    }
    check_length(description, max)?;
    Ok(description.to_owned())
}

/// Optional text that may span lines: trimmed, with Windows line endings normalised; empty means
/// none.
pub fn optional_text(value: &str, max: usize) -> Result<Option<String>, String> {
    let text = value.trim().replace("\r\n", "\n");
    if text
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err("Remove control characters.".to_owned());
    }
    check_length(&text, max)?;
    Ok((!text.is_empty()).then_some(text))
}

/// Whether `name` looks like an IANA time zone name (`Europe/London`, `UTC`). Whether it exists
/// is for the database to say.
pub fn time_zone_shape(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'+' | b'-'))
}

fn check_length(value: &str, max: usize) -> Result<(), String> {
    if value.chars().count() > max {
        Err(format!("Use at most {max} characters."))
    } else {
        Ok(())
    }
}

/// An email address, trimmed. Case is kept for display; comparisons ignore it (the database
/// stores emails as `citext`).
pub fn email(value: &str) -> Result<String, &'static str> {
    let email = value.trim();
    if email.len() > 254 || email.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(INVALID_EMAIL);
    }
    let Some((local, domain)) = email.split_once('@') else {
        return Err(INVALID_EMAIL);
    };
    let local_ok = !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && !local.contains(['"', '(', ')', ',', ':', ';', '<', '>', '[', '\\', ']']);
    let labels: Vec<&str> = domain.split('.').collect();
    let domain_ok = labels.len() >= 2
        && labels.iter().all(|label| {
            !label.is_empty()
                && label.chars().count() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_alphanumeric() || c == '-')
        });
    if local_ok && domain_ok {
        Ok(email.to_owned())
    } else {
        Err(INVALID_EMAIL)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_trimmed_and_limited() {
        assert_eq!(
            required_line("  Ada Lovelace ", MAX_LINE),
            Ok("Ada Lovelace".to_owned())
        );
        assert!(required_line("   ", MAX_LINE).is_err());
        assert!(required_line("Ada\nLovelace", MAX_LINE).is_err());
        assert_eq!(
            required_line(&"é".repeat(101), MAX_LINE),
            Err("Use at most 100 characters.".to_owned())
        );
        assert!(required_line(&"é".repeat(100), MAX_LINE).is_ok());
    }

    #[test]
    fn lines_refuse_the_line_and_paragraph_separators() {
        // U+2028 and U+2029 aren't control characters, but they break a line all the same.
        for line in ["Example\u{2028}Ltd", "Exam\u{2029}ple"] {
            let refused = "Remove line breaks and other control characters.".to_owned();
            assert_eq!(
                required_line(line, MAX_LINE),
                Err(refused.clone()),
                "{line:?}"
            );
            assert_eq!(optional_line(line, MAX_LINE), Err(refused), "{line:?}");
        }
        // At either end they're white space, trimmed like any other.
        assert_eq!(
            required_line("\u{2028}Example Ltd\u{2029}", MAX_LINE),
            Ok("Example Ltd".to_owned())
        );
    }

    #[test]
    fn names_reject_invisible_and_direction_formatting() {
        for c in [
            '\u{200B}', '\u{200E}', '\u{200F}', '\u{061C}', '\u{202A}', '\u{202E}', '\u{2066}',
            '\u{2069}', '\u{FEFF}',
        ] {
            let name = format!("Ada{c}Lovelace");
            assert_eq!(
                required_line(&name, MAX_LINE),
                Err("Remove invisible formatting characters.".to_owned()),
                "U+{:04X}",
                u32::from(c)
            );
        }
        for name in ["Zoë Ångström", "李小龍", "محمد", "Ada Lovelace-King"] {
            assert!(required_line(name, MAX_LINE).is_ok(), "{name}");
        }
    }

    #[test]
    fn names_keep_the_joiners_real_names_need() {
        // Persian writes compound names with a zero-width non-joiner (U+200C); emoji sequences
        // such as a family are joined with zero-width joiners (U+200D).
        let persian = "علی\u{200C}رضا محمدی";
        let family = "Ada \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";

        assert_eq!(required_line(persian, MAX_LINE), Ok(persian.to_owned()));
        assert_eq!(required_line(family, MAX_LINE), Ok(family.to_owned()));
    }

    #[test]
    fn names_made_only_of_joiners_are_empty() {
        for name in ["\u{200C}", "\u{200D}\u{200C}", " \u{200D} \u{200D} "] {
            assert_eq!(
                required_line(name, MAX_LINE),
                Err("This can't be empty.".to_owned()),
                "{name:?}"
            );
        }
    }

    #[test]
    fn image_descriptions_are_trimmed_and_may_be_empty() {
        assert_eq!(
            image_description("  The new office  ", 300),
            Ok("The new office".to_owned())
        );
        assert_eq!(image_description(" \u{2028} ", 300), Ok(String::new()));
        assert_eq!(image_description("", 300), Ok(String::new()));
        // Persian and emoji sequences need the joiners.
        let persian = "علی\u{200C}رضا";
        assert_eq!(image_description(persian, 300), Ok(persian.to_owned()));
    }

    #[test]
    fn image_descriptions_hold_at_most_max_characters() {
        assert!(image_description(&"é".repeat(300), 300).is_ok());
        assert_eq!(
            image_description(&"é".repeat(301), 300),
            Err("Use at most 300 characters.".to_owned())
        );
        // Counted after trimming.
        assert!(image_description(&format!("  {}  ", "é".repeat(300)), 300).is_ok());
    }

    #[test]
    fn image_descriptions_stay_on_one_line_without_invisible_formatting() {
        for c in [
            '\n', '\t', '\r', '\0', '\u{7f}', '\u{85}', '\u{2028}', '\u{2029}', '\u{200B}',
            '\u{200E}', '\u{200F}', '\u{061C}', '\u{202A}', '\u{202E}', '\u{2066}', '\u{2069}',
            '\u{FEFF}',
        ] {
            assert_eq!(
                image_description(&format!("A{c}dog"), 300),
                Err(ONE_LINE_DESCRIPTION.to_owned()),
                "U+{:04X}",
                u32::from(c)
            );
        }
        // Refused before the length is counted.
        assert_eq!(
            image_description(&format!("{}\u{202E}", "x".repeat(400)), 300),
            Err(ONE_LINE_DESCRIPTION.to_owned())
        );
    }

    #[test]
    fn empty_optional_lines_are_none() {
        assert_eq!(optional_line("  ", MAX_LINE), Ok(None));
        assert_eq!(
            optional_line(" Engines ", MAX_LINE),
            Ok(Some("Engines".to_owned()))
        );
    }

    #[test]
    fn text_keeps_line_breaks() {
        assert_eq!(
            optional_text("First line\r\nSecond line\n", MAX_BIO),
            Ok(Some("First line\nSecond line".to_owned()))
        );
        assert!(optional_text("bell \u{7}", MAX_BIO).is_err());
    }

    #[test]
    fn time_zones_look_like_iana_names() {
        for name in [
            "Europe/London",
            "UTC",
            "America/Argentina/Buenos_Aires",
            "Etc/GMT+1",
        ] {
            assert!(time_zone_shape(name), "{name}");
        }
        for name in [
            "",
            "Europe/London; drop table users",
            "Mars Time",
            &"A".repeat(65),
        ] {
            assert!(!time_zone_shape(name), "{name}");
        }
    }

    #[test]
    fn plausible_emails_pass() {
        for email in [
            "ada@example.com",
            "Ada.Lovelace+beacon@mail.example.co.uk",
            "名前@例え.jp",
            "x@a-b.io",
        ] {
            assert_eq!(super::email(email).as_deref(), Ok(email), "{email}");
        }
        assert_eq!(
            super::email("  ada@example.com ").as_deref(),
            Ok("ada@example.com")
        );
    }

    #[test]
    fn malformed_emails_fail() {
        for email in [
            "",
            "ada",
            "ada@",
            "@example.com",
            "ada@example",
            "ada@@example.com",
            "ada@exa mple.com",
            "ada@-example.com",
            "ada@example..com",
            ".ada@example.com",
            "a\"da@example.com",
            "ada@exam\nple.com",
        ] {
            assert!(super::email(email).is_err(), "{email:?}");
        }
        let long_local = format!("{}@example.com", "a".repeat(65));
        assert!(super::email(&long_local).is_err());
    }
}
