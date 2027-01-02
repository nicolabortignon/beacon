//! Passwords: the rules a new password must meet, and argon2id hashing.
//!
//! The rules follow NIST SP 800-63B: at least 12 characters and no composition rules, but no
//! password an attacker would try early. Without any third-party call, that means a bundled list
//! of common passwords, common words dressed up with digits, symbols and look-alike characters
//! (`P@ssw0rd2027!`), the person's own name, email and organisation, keyboard walks, runs and
//! repeated blocks.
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

/// Words people build weak passwords from, in lower case: they're refused when a password is
/// nothing more than one of them (or one repeated) with digits, symbols and look-alikes around
/// it, such as `Welcome2027!` or `P@ssw0rd!!!!`. Words inside a longer phrase are fine.
const COMMON_WORDS: &[&str] = &[
    "abc",
    "abcd",
    "abcde",
    "abcdef",
    "abcdefg",
    "admin",
    "administrator",
    "april",
    "august",
    "autumn",
    "azerty",
    "baseball",
    "batman",
    "beacon",
    "changeme",
    "charlie",
    "company",
    "computer",
    "december",
    "default",
    "dragon",
    "fall",
    "february",
    "football",
    "freedom",
    "friday",
    "google",
    "guest",
    "hello",
    "iloveyou",
    "internet",
    "january",
    "july",
    "june",
    "letmein",
    "login",
    "love",
    "march",
    "master",
    "may",
    "monday",
    "monkey",
    "november",
    "october",
    "office",
    "pass",
    "passw",
    "passwd",
    "password",
    "passwort",
    "pokemon",
    "princess",
    "qwerty",
    "qwertz",
    "root",
    "saturday",
    "secret",
    "september",
    "shadow",
    "soccer",
    "spring",
    "starwars",
    "summer",
    "sunday",
    "sunshine",
    "superman",
    "test",
    "thursday",
    "trustno",
    "tuesday",
    "user",
    "wednesday",
    "welcome",
    "whatever",
    "winter",
    "work",
];

/// The letter rows of a QWERTY keyboard: a password whose letters walk along them, either way,
/// is refused.
const KEYBOARD: &str = "qwertyuiopasdfghjklzxcvbnm";

const TOO_COMMON: &str = "This password is too common. Choose one that's harder to guess.";

/// Checks a new password against the rules, returning what's wrong in words for the person
/// choosing it. `email` is theirs; `names` are other words about them that mustn't be the
/// password: their name and their organisation's.
pub fn check_rules(password: &str, email: &str, names: &[&str]) -> Result<(), &'static str> {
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
    let core = core_word(password);
    if is_personal(&core, email, names) {
        return Err(
            "Choose a password that isn't based on your name, your email address or your \
             organisation's name.",
        );
    }
    if COMMON.iter().any(|c| c.eq_ignore_ascii_case(password))
        || is_repeated_block(&password.to_lowercase())
        || is_run(&password.to_lowercase())
        || is_common_word(&core)
        || is_keyboard_walk(&core)
    {
        return Err(TOO_COMMON);
    }
    Ok(())
}

/// What's left of a password once the digits and symbols around it are gone and look-alikes
/// are read as letters: `P@ssw0rd_2027!` → `password`. Lower case, letters only.
fn core_word(password: &str) -> String {
    let lower = password.to_lowercase();
    let trimmed = lower.trim_matches(|c: char| !c.is_alphabetic());
    trimmed
        .chars()
        .filter_map(|c| match c {
            '0' => Some('o'),
            '1' | '!' => Some('i'),
            '3' => Some('e'),
            '4' | '@' => Some('a'),
            '5' | '$' => Some('s'),
            '7' => Some('t'),
            c if c.is_alphabetic() => Some(c),
            _ => None,
        })
        .collect()
}

/// Letters only, lower case: `Ada Lovelace` → `adalovelace`.
fn letters(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphabetic())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Whether the core word is the person's name, a word of it (four letters or more), their
/// email address's name, or their organisation's name.
fn is_personal(core: &str, email: &str, names: &[&str]) -> bool {
    if core.is_empty() {
        return false;
    }
    let local = email.trim().split('@').next().unwrap_or_default();
    let mut words = vec![letters(local)];
    for name in names {
        words.push(letters(name));
        words.extend(name.split_whitespace().map(letters));
    }
    words
        .iter()
        .any(|word| word.chars().count() >= 4 && word == core)
}

/// Whether the core word is a common word, or one repeated (`passwordpassword`).
fn is_common_word(core: &str) -> bool {
    !core.is_empty()
        && COMMON_WORDS.iter().any(|word| {
            core.len().is_multiple_of(word.len())
                && core
                    .as_bytes()
                    .chunks(word.len())
                    .all(|chunk| chunk == word.as_bytes())
        })
}

/// Whether the core word (four letters or more) walks along the keyboard's letter rows, either
/// way: `qwertyuiop`, `asdfghjkl`, `lkjhgfdsa`.
fn is_keyboard_walk(core: &str) -> bool {
    let reversed: String = KEYBOARD.chars().rev().collect();
    core.len() >= 4 && (KEYBOARD.contains(core) || reversed.contains(core))
}

/// Whether the whole password is one block of up to four characters, repeated: `aaaaaaaaaaaa`,
/// `abcabcabcabc`, `202720272027`.
fn is_repeated_block(password: &str) -> bool {
    let chars: Vec<char> = password.chars().collect();
    (1..=4).any(|block| {
        chars.len() > block
            && chars.len().is_multiple_of(block)
            && chars.chunks(block).all(|chunk| chunk == &chars[..block])
    })
}

/// Whether the whole password is a run of consecutive letters or digits, up or down:
/// `abcdefghijkl`, `234567890123` (digits go round from 9 to 0), `zyxwvutsrqpo`.
fn is_run(password: &str) -> bool {
    let chars: Vec<char> = password.chars().collect();
    let step = |from: char, to: char| -> Option<i8> {
        let next = |c: char| match c {
            '9' => Some('0'),
            'z' => None,
            c if c.is_ascii_alphanumeric() => char::from_u32(c as u32 + 1),
            _ => None,
        };
        if next(from) == Some(to) {
            Some(1)
        } else if next(to) == Some(from) {
            Some(-1)
        } else {
            None
        }
    };
    let Some(first) = chars
        .windows(2)
        .next()
        .and_then(|pair| step(pair[0], pair[1]))
    else {
        return false;
    };
    chars
        .windows(2)
        .all(|pair| step(pair[0], pair[1]) == Some(first))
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
        Self::with_limit((cores / 2).clamp(1, 4))
    }
}

impl Passwords {
    /// Runs at most `limit` hashes at once.
    pub fn with_limit(limit: usize) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(limit)),
        }
    }

    /// Hashes a new password.
    pub async fn hash(&self, password: String) -> anyhow::Result<String> {
        self.run(move || hash_blocking(&password)).await?
    }

    /// Whether `password` matches `hash`. Without a hash (no such account) it still spends the
    /// same time on a dummy hash and answers `false`, so response times don't reveal which
    /// emails have accounts.
    pub async fn verify(&self, password: String, hash: Option<String>) -> anyhow::Result<bool> {
        self.run(move || match hash {
            Some(hash) => verify_blocking(&password, &hash),
            None => {
                verify_blocking(&password, dummy_hash());
                false
            }
        })
        .await
    }

    /// Runs `work` on the blocking pool once a permit is free. The permit goes with the work and
    /// is released only when the work ends, even if the request was abandoned meanwhile (the
    /// client went away or timed out): abandoned requests can't push hashing past the limit.
    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> anyhow::Result<T> {
        let permit = self
            .permits
            .clone()
            .acquire_owned()
            .await
            .context("password hashing stopped")?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            work()
        })
        .await
        .context("password hashing panicked")
    }
}

/// A hash of a random password that nobody knows.
static DUMMY_HASH: OnceLock<String> = OnceLock::new();

/// The dummy hash, computed on first use.
fn dummy_hash() -> &'static str {
    DUMMY_HASH.get_or_init(|| {
        let random = super::token::Token::generate();
        hash_blocking(random.as_str()).expect("hashing a random password works")
    })
}

/// Computes the dummy hash now (blocking), so the first sign-in with an unknown email takes as
/// long as any other. Called at startup.
pub fn warm_up() {
    dummy_hash();
}

#[cfg(test)]
mod tests {
    use super::*;

    const EMAIL: &str = "ada@example.com";
    /// Nobody's name: for tests about other rules.
    const NO_NAMES: &[&str] = &[];

    fn check(password: &str) -> Result<(), &'static str> {
        check_rules(password, EMAIL, NO_NAMES)
    }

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
            // Common words and names are fine inside a longer phrase.
            "my password is long enough",
            "summer in the alps 2027",
            "Ada's correct horse battery",
            // Random digits are long enough to pass, if not ideal.
            "839201746352",
        ] {
            assert_eq!(
                check_rules(password, EMAIL, &["Ada Lovelace", "Northwind Traders"]),
                Ok(()),
                "{password}"
            );
        }
    }

    #[test]
    fn length_is_counted_in_characters() {
        assert_eq!(
            check("short-pass1"),
            Err("Use at least 12 characters."),
            "11 characters"
        );
        assert_eq!(check("ééééééééééé1"), Ok(()), "12 characters, 23 bytes");
        assert_eq!(
            check(&"ab".repeat(129)),
            Err("Use at most 256 characters."),
            "258 characters"
        );
    }

    #[test]
    fn the_email_is_not_a_password() {
        assert!(check("Ada@Example.com").is_err());
    }

    #[test]
    fn common_and_repetitive_passwords_are_rejected() {
        for password in [
            "password1234",
            "PASSWORD1234",
            "qwerty123456",
            "aaaaaaaaaaaaaaaa",
        ] {
            assert_eq!(check(password), Err(TOO_COMMON), "{password}");
        }
    }

    #[test]
    fn common_words_dressed_up_with_digits_and_symbols_are_rejected() {
        for password in [
            "Password2027!",
            "Welcome12345",
            "P@ssw0rd2027",
            "Summer2027!!",
            "Beacon123456",
            "!!Qwerty2027!!",
            "passwordpassword1",
            "Pass_word2027",
            "L3tm31n12345",
            "2027-January-01",
        ] {
            assert_eq!(check(password), Err(TOO_COMMON), "{password}");
        }
    }

    #[test]
    fn runs_walks_and_repeated_blocks_are_rejected() {
        for password in [
            "abcdefghijkl",
            "234567890123",
            "zyxwvutsrqpo",
            "9876543210987",
            "abcabcabcabc",
            "202720272027",
            "qwertyuiopas",
            "asdfghjkl;'#",
            "1lkjhgfdsa1!",
        ] {
            assert_eq!(check(password), Err(TOO_COMMON), "{password}");
        }
    }

    #[test]
    fn the_persons_name_email_and_organisation_are_not_a_password() {
        let email = "ada.lovelace@example.com";
        let names = ["Ada Lovelace", "Northwind Traders"];
        for password in [
            "AdaLovelace1815",
            "lovelace2027!",
            "ada.lovelace99",
            "Northwind2027!",
            "northwind traders",
            "1815 Ada Lovelace!",
        ] {
            assert_eq!(
                check_rules(password, email, &names),
                Err(
                    "Choose a password that isn't based on your name, your email address or \
                     your organisation's name."
                ),
                "{password}"
            );
        }
        // Words of three letters or fewer are too short to be telling.
        assert_eq!(check_rules("ada839201746", email, &names), Ok(()));
    }

    /// Holds blocking work until opened.
    #[derive(Clone, Default)]
    struct Gate(Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>);

    impl Gate {
        fn wait(&self) {
            let (open, opened) = &*self.0;
            let mut open = open.lock().unwrap();
            while !*open {
                open = opened.wait(open).unwrap();
            }
        }

        fn open(&self) {
            let (open, opened) = &*self.0;
            *open.lock().unwrap() = true;
            opened.notify_all();
        }
    }

    /// Opens the gate when dropped, so a failing test still lets its blocked work finish
    /// instead of hanging the runtime's shutdown.
    struct OpenOnDrop(Gate);

    impl Drop for OpenOnDrop {
        fn drop(&mut self) {
            self.0.open();
        }
    }

    async fn eventually(condition: impl Fn() -> bool) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !condition() {
            assert!(std::time::Instant::now() < deadline, "timed out");
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
    }

    #[tokio::test]
    async fn abandoned_requests_never_push_hashing_past_the_limit() {
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

        let passwords = Passwords::with_limit(2);
        let gate = Gate::default();
        let _unblock = OpenOnDrop(gate.clone());
        let running = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let request = || {
            let (passwords, gate) = (passwords.clone(), gate.clone());
            let (running, peak) = (running.clone(), peak.clone());
            tokio::spawn(async move {
                passwords
                    .run(move || {
                        peak.fetch_max(running.fetch_add(1, SeqCst) + 1, SeqCst);
                        gate.wait();
                        running.fetch_sub(1, SeqCst);
                    })
                    .await
            })
        };

        // Eight requests: two start hashing, six queue; then every one is abandoned.
        let abandoned: Vec<_> = (0..8).map(|_| request()).collect();
        eventually(|| running.load(SeqCst) == 2).await;
        for task in &abandoned {
            task.abort();
        }
        for task in abandoned {
            assert!(task.await.unwrap_err().is_cancelled());
        }
        assert_eq!(
            passwords.permits.available_permits(),
            0,
            "the hashes still run"
        );

        // Fresh requests wait for the abandoned hashes instead of running alongside them.
        let fresh: Vec<_> = (0..2).map(|_| request()).collect();
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_eq!(running.load(SeqCst), 2);
        gate.open();
        for task in fresh {
            task.await.unwrap().unwrap();
        }

        assert_eq!(peak.load(SeqCst), 2);
        eventually(|| passwords.permits.available_permits() == 2).await;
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
