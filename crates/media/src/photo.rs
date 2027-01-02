//! Profile photos (Canopus): a person's photo as two opaque squares cropped from its centre,
//! `large` up to 512 px and `thumb` 128 px, both JPEGs. Nothing is scaled up: a photo must be at
//! least 128 px on its shorter side, and a smaller square than 512 stays as it is.

use crate::deadline::Deadline;
use crate::process::check_plausible;
use crate::resize::resize;
use crate::{
    Dimensions, ImageFormat, ImageLimits, MediaError, ProcessedImage, Variant, VariantName, decode,
    encode, placeholder, probe,
};

/// A photo's squares, largest first, with their largest sides in pixels: `large` for the
/// profile, `thumb` for lists and small avatars.
pub const PHOTO_SIDES: [(VariantName, u32); 2] =
    [(VariantName::Large, 512), (VariantName::Thumb, 128)];

/// The shortest a photo's shorter side may be: its `thumb`, never scaled up.
pub const MIN_PHOTO_SIDE: u32 = PHOTO_SIDES[1].1;

/// Memory the squares take while they're made: each scaled copy, its upright copy, its encoding
/// and the placeholder's copy, at up to four bytes a pixel.
const SQUARES_MEMORY: u64 = (512 * 512 + 128 * 128) * 4 * 4;

/// The memory [`process_photo`] needs for an image whose header gave `dimensions`: its decode,
/// cropped and flattened in place, and the squares.
pub fn photo_memory_estimate(dimensions: &Dimensions) -> u64 {
    dimensions.memory_estimate.saturating_add(SQUARES_MEMORY)
}

/// Decodes a still image (JPEG, PNG or WebP) and encodes it again as a profile photo: its centre
/// square, upright, laid over white, as `large` (at most 512 × 512) and `thumb` (128 × 128)
/// JPEGs, at the qualities of [`process_image`]'s `large` and `thumb` (85 and 80, 4:2:0,
/// optimised Huffman tables).
///
/// - The header is checked against `limits` before anything is decoded, as [`process_image`]
///   does. An image under [`MIN_PHOTO_SIDE`] on its shorter side is refused then too
///   ([`MediaError::TooSmall`]): a photo is never scaled up.
/// - The EXIF orientation is applied. The square is cropped first, from the stored pixels, in
///   place: turning an image keeps its centre square where it is.
/// - Transparency is laid over white, so no initials show through a photo.
/// - All metadata goes except the ICC colour profile (cleaned of all but its colour tags).
/// - GIFs are refused: a photo is made from a still (the server sends an upload's `large`
///   variant, an animation's first frame).
/// - Past `limits.deadline`, it stops with [`MediaError::TooSlow`].
///
/// CPU-bound and single-threaded, weighted by [`photo_memory_estimate`].
///
/// [`process_image`]: crate::process_image
pub fn process_photo(
    bytes: &[u8],
    format: ImageFormat,
    limits: &ImageLimits,
) -> Result<ProcessedImage, MediaError> {
    let deadline = Deadline::new(limits.deadline);
    if format == ImageFormat::Gif {
        return Err(MediaError::unreadable(
            "a photo is made from a still image, not a GIF",
        ));
    }
    let dimensions = probe(bytes, format)?;
    limits.check(&dimensions)?;
    if dimensions.width.min(dimensions.height) < MIN_PHOTO_SIDE {
        return Err(MediaError::TooSmall {
            width: dimensions.width,
            height: dimensions.height,
            min_side: MIN_PHOTO_SIDE,
        });
    }
    check_plausible(&dimensions)?;
    let decoded = decode::decode(bytes, format, &dimensions, &deadline)?;
    deadline.check()?;
    let icc = decoded.icc.as_deref();
    let mut pixels = decoded.pixels;
    pixels.crop_centre_square();
    pixels.flatten_onto_white();

    let [(large_name, large_max), (thumb_name, thumb_max)] = PHOTO_SIDES;
    let large_side = pixels.width.min(large_max);
    if large_side != pixels.width {
        pixels = resize(&pixels, large_side, large_side)?;
    }
    // Turned upright once it's small: a square keeps its sides.
    let large = pixels.orient(decoded.orientation);
    deadline.check()?;
    let large_bytes = encode::jpeg(&large, large_name, icc)?;
    deadline.check()?;
    let thumb_side = large_side.min(thumb_max);
    let thumb = if thumb_side == large_side {
        large
    } else {
        resize(&large, thumb_side, thumb_side)?
    };
    let thumb_bytes = encode::jpeg(&thumb, thumb_name, icc)?;
    let placeholder = placeholder::thumbhash(&thumb)?;
    let variant = |name, side, bytes| Variant {
        name,
        content_type: ImageFormat::Jpeg.content_type(),
        width: side,
        height: side,
        bytes,
    };
    Ok(ProcessedImage {
        width: large_side,
        height: large_side,
        animated: false,
        placeholder,
        variants: vec![
            variant(large_name, large_side, large_bytes),
            variant(thumb_name, thumb_side, thumb_bytes),
        ],
    })
}
