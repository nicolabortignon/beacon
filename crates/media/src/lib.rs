//! Beacon's media pipeline, shared by uploads and link previews.
//!
//! - [`sniff`] tells images from files by their bytes. The client's content type is never asked
//!   for: only JPEG, PNG, GIF and WebP are images, and everything else (SVG and HTML included) is
//!   a file that is only ever served as a download.
//! - [`sanitise_file_name`] cleans the name a file is downloaded under.
//! - [`probe`] reads an image's dimensions from its header without decoding it, so the server can
//!   refuse oversized images with [`ImageLimits::check`] and budget memory with
//!   [`Dimensions::memory_estimate`] before any pixel is decoded.
//! - [`process_image`] decodes an image and encodes it again as three [`Variant`]s, upright, with
//!   no metadata left except the ICC colour profile, plus a ThumbHash placeholder.
//! - [`process_logo`] makes an organisation's logo: two transparent squares, the image fitted
//!   and centred in each.
//! - [`process_photo`] makes a profile photo: two opaque squares cropped from the image's centre.
//! - [`worker`] runs [`probe`], [`process_image`], [`process_logo`] and [`process_photo`] in a
//!   process of their own, under limits: the server never parses an image's structure itself.
//!
//! Everything is pure Rust, and this crate has no `unsafe` code. [`process_image`] is CPU-bound
//! and single-threaded: call it from a blocking thread.

use std::time::Instant;

mod animation;
mod deadline;
mod decode;
mod encode;
mod error;
mod exif;
mod file_name;
mod icc;
mod logo;
mod photo;
mod pixels;
mod placeholder;
mod probe;
mod process;
mod resize;
mod sniff;
pub mod worker;

pub use error::MediaError;
pub use file_name::sanitise_file_name;
pub use logo::{LOGO_SIDES, logo_memory_estimate, process_logo};
pub use photo::{MIN_PHOTO_SIDE, PHOTO_SIDES, photo_memory_estimate, process_photo};
pub use probe::{Dimensions, probe};
pub use process::process_image;
pub use sniff::{Sniffed, sniff};

/// The image formats Beacon decodes and cleans. Every other upload is a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ImageFormat {
    Jpeg,
    Png,
    Gif,
    WebP,
}

impl ImageFormat {
    /// The format's media type, such as `image/jpeg`.
    pub const fn content_type(self) -> &'static str {
        match self {
            Self::Jpeg => "image/jpeg",
            Self::Png => "image/png",
            Self::Gif => "image/gif",
            Self::WebP => "image/webp",
        }
    }
}

/// How large an image may be, and how long processing it may take. Every size limit is checked
/// from the header, before anything is decoded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImageLimits {
    /// Most pixels in an image, or in one frame of an animation.
    pub max_pixels: u64,
    /// Longest side, in pixels.
    pub max_side: u32,
    /// Most frames in an animated GIF.
    pub max_frames: u32,
    /// Most pixels across all frames of an animated GIF, counting each frame at the size of the
    /// whole animation: frames × width × height.
    pub max_animation_pixels: u64,
    /// When to give up with [`MediaError::TooSlow`], checked between a GIF's frames, around each
    /// resize and encode, and while an image decodes. `None` waits however long it takes.
    pub deadline: Option<Instant>,
}

impl Default for ImageLimits {
    /// Beacon's limits: 64 megapixels, 16,384 px on a side, and for GIFs 1,000 frames and 250
    /// megapixels across all frames (1,000 frames of 500 × 500, say), with no deadline.
    fn default() -> Self {
        Self {
            max_pixels: 64_000_000,
            max_side: 16_384,
            max_frames: 1_000,
            max_animation_pixels: 250_000_000,
            deadline: None,
        }
    }
}

impl ImageLimits {
    /// Refuses an image whose header says it's over the limits. [`process_image`] checks this
    /// itself; the server calls it first too, before it reserves memory for the image.
    pub fn check(&self, dimensions: &Dimensions) -> Result<(), MediaError> {
        if dimensions.width > self.max_side
            || dimensions.height > self.max_side
            || dimensions.pixels() > self.max_pixels
        {
            return Err(MediaError::TooLarge {
                width: dimensions.width,
                height: dimensions.height,
                max_megapixels: self.max_pixels / 1_000_000,
            });
        }
        if dimensions.frames > self.max_frames {
            return Err(MediaError::TooManyFrames {
                frames: dimensions.frames,
                max_frames: self.max_frames,
            });
        }
        let animation_pixels = dimensions
            .pixels()
            .saturating_mul(u64::from(dimensions.frames));
        if animation_pixels > self.max_animation_pixels {
            return Err(MediaError::AnimationTooLarge {
                megapixels: animation_pixels / 1_000_000,
                max_megapixels: self.max_animation_pixels / 1_000_000,
            });
        }
        Ok(())
    }
}

/// The sizes every image is stored in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum VariantName {
    /// Long side up to 4,096 px. An animated GIF's `full` is the animation itself.
    Full,
    /// Long side up to 1,600 px.
    Large,
    /// Long side up to 400 px.
    Thumb,
}

impl VariantName {
    /// Every variant, largest first.
    pub const ALL: [Self; 3] = [Self::Full, Self::Large, Self::Thumb];

    /// The variant's name in media URLs: `full`, `large` or `thumb`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Large => "large",
            Self::Thumb => "thumb",
        }
    }

    /// The variant named `name` in a media URL.
    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|variant| variant.as_str() == name)
    }

    /// The longest side the variant can have. Images are never scaled up, so it's often shorter.
    pub const fn max_side(self) -> u32 {
        match self {
            Self::Full => 4_096,
            Self::Large => 1_600,
            Self::Thumb => 400,
        }
    }

    /// The size [`process_image`] gives this variant of an upright `width` × `height` still:
    /// scaled down so its longest side is at most [`VariantName::max_side`], never up, with no side
    /// rounded down to zero.
    pub fn size_for(self, width: u32, height: u32) -> (u32, u32) {
        resize::fit(width, height, self.max_side())
    }
}

/// One stored size of an image.
#[derive(Clone, PartialEq, Eq)]
pub struct Variant {
    pub name: VariantName,
    /// `image/jpeg` for an opaque image, `image/webp` (lossless) for one with transparency, or
    /// `image/gif` for an animation. The variants of one image can differ: an animated GIF's
    /// `large` and `thumb` are stills of its first frame.
    pub content_type: &'static str,
    pub width: u32,
    pub height: u32,
    pub bytes: Vec<u8>,
}

impl std::fmt::Debug for Variant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Variant")
            .field("name", &self.name)
            .field("content_type", &self.content_type)
            .field("width", &self.width)
            .field("height", &self.height)
            .field("bytes", &self.bytes.len())
            .finish()
    }
}

/// A cleaned image, ready to store. The uploaded bytes themselves are never kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessedImage {
    /// Width of the first variant (`full`, or a logo's or photo's `large`), after the EXIF
    /// orientation was applied.
    pub width: u32,
    /// Height of the first variant, after the EXIF orientation was applied.
    pub height: u32,
    /// Whether `full` is an animated GIF.
    pub animated: bool,
    /// A ThumbHash of the image, in standard base64 with padding, for a blurred placeholder while
    /// the image loads.
    pub placeholder: String,
    /// `full`, `large` and `thumb`, in that order; a logo or a photo has only `large` and `thumb`.
    pub variants: Vec<Variant>,
}

impl ProcessedImage {
    /// The variant called `name`.
    pub fn variant(&self, name: VariantName) -> &Variant {
        self.variants
            .iter()
            .find(|variant| variant.name == name)
            .expect("the image was processed with this variant")
    }
}
