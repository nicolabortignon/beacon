//! Beacon Markdown, as far as the server needs it: who a post mentions, which hashtags it uses,
//! and whether its blocks nest too deep. The parser is `beacon-content` (`crates/content`),
//! tested against the fixtures it shares with the apps' parser.

pub use beacon_content::{Extracted, extract, hashtag_spans, normalise_hashtag};
