//! Beacon Markdown on the server: the mentions, hashtags, links, image blocks and plain text of a
//! post body.
//!
//! The rules are in `contracts/beacon-markdown/README.md`, and `contracts/beacon-markdown/fixtures.json`
//! is shared with the TypeScript parser in `@beacon/core`, which renders posts in the apps. Both must
//! agree on mentions and hashtags exactly, and on plain text up to whitespace.
//!
//! The TypeScript side builds on markdown-it; this crate builds on pulldown-cmark and rewrites the
//! input first so the two engines see the same document (see `prepare`): raw HTML becomes text,
//! and bare `http(s)` URLs are matched with a port of markdown-it's linkify rules. The README lists
//! the constructs where the two can still differ.
//!
//! The input is a post body as the server stores it. The v0.0.3 plan's post limits make the server
//! reject bodies holding C0 control characters other than tab and newline before it calls
//! [`extract`]. `extract` still takes any string and never panics, but form feed and vertical tab,
//! which the two engines read differently in block syntax, can then give results the clients
//! don't show.

mod chars;
mod extract;
mod hashtag;
mod href;
mod indent;
mod linkify;
mod prepare;

pub use extract::{Block, BlockKind, Extracted, PlacedImage, extract};
pub use hashtag::{MAX_HASHTAG_LENGTH, hashtag_spans, normalise_hashtag};
pub use prepare::normalise_block_tabs;
