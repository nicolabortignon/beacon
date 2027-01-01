//! Cursors: where a client is in the stream, sealed so it can't read or forge them.
//!
//! A position is a global event number, and showing it would tell a client how many events
//! happened between two it received, in groups it can't read too. So the `id` of every message
//! is the position and the time it was current, sealed with ChaCha20-Poly1305 under the key in
//! `realtime_state` (random, made by the migration), with a random nonce: 12 bytes of nonce, 16
//! of sealed position and 16 of tag, in base64url, 59 characters. Opening checks the tag, so a
//! cursor that was tampered with, made up, or sealed by another database's key opens as `None`.

use std::fmt;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};

/// Bytes of a sealed cursor: nonce, position (event number and time) and tag.
const SEALED_BYTES: usize = NONCE_LEN + POSITION_BYTES + TAG_BYTES;
const POSITION_BYTES: usize = 16;
const TAG_BYTES: usize = 16;
/// Characters of a cursor: `SEALED_BYTES` in unpadded base64url.
pub const CURSOR_LEN: usize = (SEALED_BYTES * 4).div_ceil(3);
/// What cursors are sealed for, so a sealed position can't pass for anything else.
const CONTEXT: &[u8] = b"beacon realtime cursor v1";

/// A position in the stream: every event up to `id` has been delivered (or wasn't for this
/// client), and `id` was the stream's head at `at` (Unix seconds) or later. Replaying from it
/// needs the events after `id`, which are kept long after `at`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Position {
    pub id: i64,
    pub at: i64,
}

/// The key that seals cursors. `Debug` never shows it.
pub(crate) struct CursorKey(LessSafeKey);

impl CursorKey {
    /// The key from its 32 bytes, as `realtime_state` keeps it.
    pub(crate) fn new(bytes: &[u8]) -> Option<Self> {
        let key = UnboundKey::new(&CHACHA20_POLY1305, bytes).ok()?;
        Some(Self(LessSafeKey::new(key)))
    }

    /// `position`, sealed: an opaque cursor of [`CURSOR_LEN`] characters.
    pub(crate) fn seal(&self, position: Position) -> String {
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).expect("the operating system provides random bytes");
        let mut sealed = [0u8; SEALED_BYTES];
        sealed[..NONCE_LEN].copy_from_slice(&nonce);
        let (body, tag_slot) = sealed[NONCE_LEN..].split_at_mut(POSITION_BYTES);
        body[..8].copy_from_slice(&position.id.to_be_bytes());
        body[8..].copy_from_slice(&position.at.to_be_bytes());
        let tag = self
            .0
            .seal_in_place_separate_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(CONTEXT),
                body,
            )
            .expect("16 bytes can always be sealed");
        tag_slot.copy_from_slice(tag.as_ref());
        URL_SAFE_NO_PAD.encode(sealed)
    }

    /// The position `cursor` was sealed with, if it's a cursor this key sealed.
    pub(crate) fn open(&self, cursor: &str) -> Option<Position> {
        if cursor.len() != CURSOR_LEN {
            return None;
        }
        let bytes = URL_SAFE_NO_PAD.decode(cursor).ok()?;
        let (nonce, rest) = bytes.split_first_chunk::<NONCE_LEN>()?;
        let mut body: [u8; POSITION_BYTES + TAG_BYTES] = rest.try_into().ok()?;
        let opened = self
            .0
            .open_in_place(
                Nonce::assume_unique_for_key(*nonce),
                Aad::from(CONTEXT),
                &mut body,
            )
            .ok()?;
        let (id, at) = opened.split_first_chunk::<8>()?;
        Some(Position {
            id: i64::from_be_bytes(*id),
            at: i64::from_be_bytes(at.try_into().ok()?),
        })
    }
}

impl fmt::Debug for CursorKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("CursorKey(<redacted>)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(byte: u8) -> CursorKey {
        CursorKey::new(&[byte; 32]).unwrap()
    }

    const POSITION: Position = Position {
        id: 1_234_567,
        at: 1_798_761_600,
    };

    #[test]
    fn a_sealed_position_opens_again() {
        let key = key(7);

        let cursor = key.seal(POSITION);

        assert_eq!(cursor.len(), CURSOR_LEN);
        assert_eq!(CURSOR_LEN, 59);
        assert!(
            cursor
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "{cursor}"
        );
        assert_eq!(key.open(&cursor), Some(POSITION));
    }

    #[test]
    fn the_same_position_never_looks_the_same() {
        let key = key(7);

        assert_ne!(key.seal(POSITION), key.seal(POSITION));
    }

    #[test]
    fn positions_are_hidden() {
        let key = key(7);
        let next = Position {
            id: POSITION.id + 1,
            ..POSITION
        };

        let (a, b) = (key.seal(POSITION), key.seal(next));

        // Nothing in common beyond chance: the number isn't readable from the cursor.
        let shared = a.bytes().zip(b.bytes()).filter(|(x, y)| x == y).count();
        assert!(shared < 10, "{a} {b}");
    }

    #[test]
    fn tampered_made_up_and_foreign_cursors_do_not_open() {
        let key = key(7);
        let cursor = key.seal(POSITION);
        let mut tampered = cursor.clone().into_bytes();
        tampered[30] = if tampered[30] == b'A' { b'B' } else { b'A' };
        let tampered = String::from_utf8(tampered).unwrap();

        assert_eq!(key.open(&tampered), None);
        assert_eq!(key.open(&"A".repeat(CURSOR_LEN)), None);
        assert_eq!(key.open(""), None);
        assert_eq!(key.open("not a cursor"), None);
        assert_eq!(key.open(&format!("{cursor}A")), None);
        assert_eq!(key.open(&cursor[..CURSOR_LEN - 1]), None);
        assert_eq!(key.open(&"é".repeat(30)), None);
        assert_eq!(self::key(8).open(&cursor), None);
    }

    #[test]
    fn keys_are_32_bytes_and_never_shown() {
        assert!(CursorKey::new(&[0; 16]).is_none());
        assert_eq!(format!("{:?}", key(7)), "CursorKey(<redacted>)");
    }
}
