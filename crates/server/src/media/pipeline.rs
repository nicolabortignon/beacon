//! The media pipeline: `beacon-media` (`crates/media`), shared with link previews.
//!
//! `process_image` hasn't landed in the library yet. Until it does, the stand-in here refuses
//! every image as unreadable, so an image is never stored as it came; files work already.

pub use beacon_media::{
    Dimensions, ImageFormat, ImageLimits, MediaError, ProcessedImage, Sniffed, VariantName, probe,
    sanitise_file_name, sniff,
};

/// Stand-in for `beacon_media::process_image`, until the library has it: refuses every image.
pub fn process_image(
    _bytes: &[u8],
    _format: ImageFormat,
    _limits: &ImageLimits,
) -> Result<ProcessedImage, MediaError> {
    Err(MediaError::Unreadable {
        reason: "image processing isn't available yet".to_owned(),
    })
}
