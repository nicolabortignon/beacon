//! The media pipeline: `beacon-media` (`crates/media`), shared with link previews.

pub use beacon_media::{
    Dimensions, ImageFormat, ImageLimits, MediaError, ProcessedImage, Sniffed, VariantName, probe,
    process_image, sanitise_file_name, sniff,
};
