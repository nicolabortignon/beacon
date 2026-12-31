//! Beacon Markdown on the server: the mentions, hashtags and plain text of a post body.
//!
//! The rules are in `contracts/beacon-markdown/README.md`, and `contracts/beacon-markdown/fixtures.json`
//! is shared with the TypeScript parser in `@beacon/core`, which renders posts in the apps. Both must
//! agree on mentions and hashtags exactly, and on plain text up to whitespace.
//!
//! The TypeScript side builds on markdown-it; this crate builds on pulldown-cmark and rewrites the
//! input first so the two engines see the same document (see `prepare`): raw HTML becomes text,
//! and bare `http(s)` URLs are matched with a port of markdown-it's linkify rules.

mod chars;
mod extract;
mod hashtag;
mod linkify;
mod prepare;

pub use extract::{Extracted, extract};
pub use hashtag::{MAX_HASHTAG_LENGTH, normalise_hashtag};
