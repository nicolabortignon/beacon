//! The media pipeline: `beacon-media` (`crates/media`), shared with link previews.

pub use beacon_media::{
    Dimensions, ImageFormat, ImageLimits, MIN_PHOTO_SIDE, MediaError, ProcessedImage, Sniffed,
    VariantName, sanitise_file_name, sniff,
};
