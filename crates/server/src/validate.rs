//! Input checks shared by the API handlers. Messages are written for the person filling in the
//! form.

/// Longest name (people, organisation) and single-line profile field, in characters.
pub const MAX_LINE: usize = 100;
/// Longest bio, in characters.
pub const MAX_BIO: usize = 1000;
/// Longest pronouns field, in characters.
pub const MAX_PRONOUNS: usize = 40;

const INVALID_EMAIL: &str = "Enter a valid email address, such as name@example.com.";

/// A required single line of text, such as a name: trimmed, 1 to `max` characters, without
/// control characters.
pub fn required_line(value: &str, max: usize) -> Result<String, String> {
    match optional_line(value, max)? {
        Some(line) => Ok(line),
        None => Err("This can't be empty.".to_owned()),
    }
}

/// An optional single line of text: trimmed; empty means none.
pub fn optional_line(value: &str, max: usize) -> Result<Option<String>, String> {
    let line = value.trim();
    if line.chars().any(char::is_control) {
        return Err("Remove line breaks and other control characters.".to_owned());
    }
    check_length(line, max)?;
    Ok((!line.is_empty()).then(|| line.to_owned()))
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
