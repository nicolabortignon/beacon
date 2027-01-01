//! Link previews for Beacon.

mod address;
mod canonical;

pub use address::is_public;
pub use canonical::{MAX_URL_BYTES, canonicalise};
