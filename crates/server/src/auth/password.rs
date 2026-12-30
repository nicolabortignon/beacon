//! Passwords: the rules a new password must meet, and argon2id hashing.
//!
//! Hashes are argon2id PHC strings with OWASP's baseline cost (m=19456 KiB, t=2, p=1), so the
//! parameters can be raised later. Hashing is CPU- and memory-hungry by design: it runs on the
//! blocking thread pool, a few at a time, so a burst of sign-ins can't starve the server.

use std::sync::{Arc, OnceLock};

use anyhow::Context;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::{Algorithm, Argon2, Params, Version};
use tokio::sync::Semaphore;

/// Shortest password accepted, in characters.
pub const MIN_LENGTH: usize = 12;
/// Longest password accepted, in characters.
pub const MAX_LENGTH: usize = 256;

/// argon2id memory cost in KiB (19 MiB).
const M_COST: u32 = 19_456;
const T_COST: u32 = 2;
const P_COST: u32 = 1;

/// Common passwords that satisfy the length rule, compared ignoring case. Shorter ones are
/// rejected by length already.
const COMMON: &[&str] = &[
    "000000000000",
    "111111111111",
    "123123123123",
    "123456123456",
    "123456789012",
    "1234567890123",
    "12345678901234",
    "123456789123",
    "1q2w3e4r5t6y",
    "1qaz2wsx3edc",
    "abc123abc123",
    "abcd1234abcd",
    "abcdefghijkl",
    "administrator",
    "baseball1234",
    "beacon123456",
    "beaconbeacon",
    "changeme1234",
    "computer1234",
    "dragon123456",
    "football1234",
    "iloveyou1234",
    "internet1234",
    "letmein12345",
    "master123456",
    "monkey123456",
    "p@ssw0rd1234",
    "p@ssword1234",
    "passw0rd1234",
    "password1234",
    "password12345",
    "password123456",
    "password!234",
    "passwordpassword",
    "princess1234",
    "qwerty123456",
    "qwertyqwerty",
    "qwertyuiop12",
    "qwertyuiopasdf",
    "starwars1234",
    "sunshine1234",
    "superman1234",
    "trustno1trustno1",
    "welcome12345",
    "welcome123456",
    "zaq12wsxcde3",
];

/// Checks a new password against the rules, returning what's wrong in words for the person
/// choosing it.
pub fn check_rules(password: &str, email: &str) -> Result<(), &'static str> {
    let length = password.chars().count();
    if length < MIN_LENGTH {
        return Err("Use at least 12 characters.");
    }
    if length > MAX_LENGTH {
        return Err("Use at most 256 characters.");
    }
    if password.trim().eq_ignore_ascii_case(email.trim()) {
        return Err("Don't use your email address as your password.");
    }
    let mut chars = password.chars();
    let first = chars.next();
    if chars.all(|c| Some(c) == first) || COMMON.iter().any(|c| c.eq_ignore_ascii_case(password)) {
        return Err("This password is too common. Choose one that's harder to guess.");
    }
    Ok(())
}

fn argon2() -> Argon2<'static> {
    let params =
        Params::new(M_COST, T_COST, P_COST, None).expect("the argon2 parameters are valid");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

/// Hashes `password` as an argon2id PHC string with a fresh random salt. Blocking.
pub fn hash_blocking(password: &str) -> anyhow::Result<String> {
    let hash = argon2()
        .hash_password(password.as_bytes())
        .map_err(|error| anyhow::anyhow!("can't hash the password: {error}"))?;
    Ok(hash.to_string())
}

/// Whether `password` matches the PHC string `hash`. Blocking.
pub fn verify_blocking(password: &str, hash: &str) -> bool {
    argon2().verify_password(password.as_bytes(), hash).is_ok()
}

/// Hashes and verifies passwords off the async runtime, a few at a time.
#[derive(Debug, Clone)]
pub struct Passwords {
    permits: Arc<Semaphore>,
}

impl Default for Passwords {
    fn default() -> Self {
        // Each hash takes 19 MiB and most of a core for tens of milliseconds: half the cores
        // (two on a four-core NAS), at most four.
        let cores = std::thread::available_parallelism().map_or(2, usize::from);
        Self {
            permits: Arc::new(Semaphore::new((cores / 2).clamp(1, 4))),
        }
    }
}

impl Passwords {
    /// Hashes a new password.
    pub async fn hash(&self, password: String) -> anyhow::Result<String> {
        let _permit = self
            .permits
            .acquire()
            .await
            .context("password hashing stopped")?;
        tokio::task::spawn_blocking(move || hash_blocking(&password))
            .await
            .context("password hashing panicked")?
    }

    /// Whether `password` matches `hash`. Without a hash (no such account) it still spends the
    /// same time on a dummy hash and answers `false`, so response times don't reveal which
    /// emails have accounts.
    pub async fn verify(&self, password: String, hash: Option<String>) -> anyhow::Result<bool> {
        let _permit = self
            .permits
            .acquire()
            .await
            .context("password hashing stopped")?;
        tokio::task::spawn_blocking(move || match hash {
            Some(hash) => verify_blocking(&password, &hash),
            None => {
                verify_blocking(&password, dummy_hash());
                false
            }
        })
        .await
        .context("password verification panicked")
    }
}

/// A hash of a random password that nobody knows, computed once.
fn dummy_hash() -> &'static str {
    static DUMMY: OnceLock<String> = OnceLock::new();
    DUMMY.get_or_init(|| {
        let random = super::token::Token::generate();
        hash_blocking(random.as_str()).expect("hashing a random password works")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const EMAIL: &str = "ada@example.com";

    #[test]
    fn hashes_are_argon2id_with_the_baseline_cost() {
        let hash = hash_blocking("correct horse battery").unwrap();

        assert!(
            hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"),
            "{hash}"
        );
        assert!(verify_blocking("correct horse battery", &hash));
        assert!(!verify_blocking("correct horse battery!", &hash));
    }

    #[test]
    fn each_hash_has_its_own_salt() {
        assert_ne!(
            hash_blocking("correct horse battery").unwrap(),
            hash_blocking("correct horse battery").unwrap()
        );
    }

    #[test]
    fn verifying_against_garbage_fails_without_panicking() {
        assert!(!verify_blocking("correct horse battery", "not a hash"));
    }

    #[test]
    fn good_passwords_pass() {
        for password in [
            "correct horse battery",
            "Tr0ub4dor&3xyz",
            "ünïcödé-pässwörd",
        ] {
            assert_eq!(check_rules(password, EMAIL), Ok(()), "{password}");
        }
    }

    #[test]
    fn length_is_counted_in_characters() {
        assert_eq!(
            check_rules("short-pass1", EMAIL),
            Err("Use at least 12 characters."),
            "11 characters"
        );
        assert_eq!(
            check_rules("ééééééééééé1", EMAIL),
            Ok(()),
            "12 characters, 23 bytes"
        );
        assert_eq!(
            check_rules(&"ab".repeat(129), EMAIL),
            Err("Use at most 256 characters."),
            "258 characters"
        );
    }

    #[test]
    fn the_email_is_not_a_password() {
        assert!(check_rules("Ada@Example.com", EMAIL).is_err());
    }

    #[test]
    fn common_and_repetitive_passwords_are_rejected() {
        for password in [
            "password1234",
            "PASSWORD1234",
            "qwerty123456",
            "aaaaaaaaaaaaaaaa",
        ] {
            assert_eq!(
                check_rules(password, EMAIL),
                Err("This password is too common. Choose one that's harder to guess."),
                "{password}"
            );
        }
    }

    #[tokio::test]
    async fn verifying_without_a_hash_is_always_false() {
        let passwords = Passwords::default();

        assert!(
            !passwords
                .verify("anything at all".into(), None)
                .await
                .unwrap()
        );
    }
}
