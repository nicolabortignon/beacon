//! Secrets handed to clients: session and invite tokens, and the one-time setup token.
//!
//! Only SHA-256 hashes of these are stored, so a database leak doesn't hand out sessions or
//! invites. None of them may be logged; `Debug` output is redacted.

use std::fmt;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

/// Random bytes in a session or invite token.
const TOKEN_BYTES: usize = 32;
/// Length of a session or invite token: 32 bytes in base64url without padding.
const TOKEN_LEN: usize = 43;
/// Crockford's base32 alphabet: no I, L, O or U, so the setup token is easy to read and type.
const SETUP_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// Symbols in a setup token: 24 × 5 bits = 120 bits.
const SETUP_SYMBOLS: usize = 24;
/// Setup tokens are shown in groups of four: `7K3M-Q9TX-…`.
const SETUP_GROUP: usize = 4;

/// The SHA-256 hash of a token: what the database stores and looks tokens up by.
pub type TokenHash = [u8; 32];

/// A session or invite token: 32 random bytes from the operating system, base64url-encoded.
#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);

impl Token {
    pub fn generate() -> Self {
        Self(URL_SAFE_NO_PAD.encode(random_bytes::<TOKEN_BYTES>()))
    }

    /// The token as sent to the client (in a cookie, a response body or an invite link).
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_string(self) -> String {
        self.0
    }

    pub fn hash(&self) -> TokenHash {
        hash_token(&self.0).expect("generated tokens are well-formed")
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(<redacted>)")
    }
}

/// Hashes a token presented by a client, or returns `None` if it isn't a well-formed token (so
/// it can't match any stored hash). The hash covers the decoded bytes.
pub fn hash_token(token: &str) -> Option<TokenHash> {
    if token.len() != TOKEN_LEN {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(token).ok()?;
    (bytes.len() == TOKEN_BYTES).then(|| Sha256::digest(&bytes).into())
}

/// The one-time setup token that guards first-run setup: 120 random bits in Crockford base32,
/// grouped for reading, such as `7K3M-Q9TX-B2WD-E4HN-R8CJ-Z5FP`.
#[derive(Clone, PartialEq, Eq)]
pub struct SetupToken(String);

impl SetupToken {
    pub fn generate() -> Self {
        // 256 is a multiple of 32, so masking each byte keeps every symbol equally likely.
        let symbols: Vec<u8> = random_bytes::<SETUP_SYMBOLS>()
            .iter()
            .map(|byte| SETUP_ALPHABET[usize::from(byte & 31)])
            .collect();
        let groups: Vec<&str> = symbols
            .chunks(SETUP_GROUP)
            .map(|group| std::str::from_utf8(group).expect("the alphabet is ASCII"))
            .collect();
        Self(groups.join("-"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn hash(&self) -> TokenHash {
        hash_setup_token(&self.0).expect("generated setup tokens are well-formed")
    }
}

impl fmt::Debug for SetupToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SetupToken(<redacted>)")
    }
}

/// Hashes a setup token as typed by a person, forgiving case, spaces, dashes and the look-alikes
/// O (zero) and I or L (one). Returns `None` if it can't be a setup token.
pub fn hash_setup_token(typed: &str) -> Option<TokenHash> {
    let mut normalized = String::with_capacity(SETUP_SYMBOLS);
    for c in typed.chars() {
        let symbol = match c.to_ascii_uppercase() {
            '-' | ' ' | '\t' => continue,
            'O' => '0',
            'I' | 'L' => '1',
            c if c.is_ascii() && SETUP_ALPHABET.contains(&(c as u8)) => c,
            _ => return None,
        };
        normalized.push(symbol);
    }
    (normalized.len() == SETUP_SYMBOLS).then(|| Sha256::digest(normalized.as_bytes()).into())
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the operating system provides random bytes");
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_43_base64url_characters() {
        let token = Token::generate();

        assert_eq!(token.as_str().len(), 43);
        assert!(
            token
                .as_str()
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "{}",
            token.as_str()
        );
        assert_ne!(token, Token::generate());
    }

    #[test]
    fn a_presented_token_hashes_like_the_issued_one() {
        let token = Token::generate();

        assert_eq!(hash_token(token.as_str()), Some(token.hash()));
    }

    #[test]
    fn malformed_tokens_have_no_hash() {
        let token = Token::generate();
        let truncated = &token.as_str()[..42];
        let padded = format!("{}=", token.as_str());
        let not_base64 = "!".repeat(43);

        for malformed in ["", truncated, &padded, &not_base64] {
            assert_eq!(hash_token(malformed), None, "{malformed:?}");
        }
    }

    #[test]
    fn debug_output_hides_secrets() {
        let token = Token::generate();
        let setup = SetupToken::generate();

        let debug = format!("{token:?} {setup:?}");

        assert!(!debug.contains(token.as_str()), "{debug}");
        assert!(!debug.contains(setup.as_str()), "{debug}");
    }

    #[test]
    fn setup_tokens_are_grouped_crockford_base32() {
        let token = SetupToken::generate();

        let groups: Vec<&str> = token.as_str().split('-').collect();
        assert_eq!(groups.len(), 6, "{}", token.as_str());
        for group in groups {
            assert_eq!(group.len(), 4);
            assert!(
                group.bytes().all(|b| SETUP_ALPHABET.contains(&b)),
                "{group}"
            );
        }
        assert_ne!(token, SetupToken::generate());
    }

    #[test]
    fn setup_tokens_forgive_case_spacing_and_look_alikes() {
        let expected = hash_setup_token("0123-4567-89AB-CDEF-GHJK-1M1N");

        for typed in [
            "0123-4567-89AB-CDEF-GHJK-1M1N",
            "0123 4567 89ab cdef ghjk 1m1n",
            "o123-4567-89ab-cdef-ghjk-imln",
            "  012345 6789ABCDEFGHJK1M1N ",
        ] {
            assert_eq!(hash_setup_token(typed), expected, "{typed:?}");
        }
    }

    #[test]
    fn setup_tokens_of_the_wrong_shape_have_no_hash() {
        for typed in [
            "",
            "0123-4567",
            "0123-4567-89AB-CDEF-GHJK-1M1N-2",
            "U123-4567-89AB-CDEF-GHJK-1M1N",
        ] {
            assert_eq!(hash_setup_token(typed), None, "{typed:?}");
        }
    }
}
