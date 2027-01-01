//! Link previews for Beacon.

mod address;
mod canonical;
// Until the fetcher calls them.
#[cfg_attr(not(test), allow(dead_code))]
mod head;
#[cfg_attr(not(test), allow(dead_code))]
mod sniff;
#[cfg_attr(not(test), allow(dead_code))]
mod text;

pub use address::is_public;
pub use canonical::{MAX_URL_BYTES, canonicalise};
pub use text::{MAX_DESCRIPTION_CHARS, MAX_SITE_NAME_CHARS, MAX_TITLE_CHARS};
