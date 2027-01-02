//! Logos: an organisation's logo as two transparent squares. The image is scaled so its longest
//! side fills each square and centred in it, and the rest of the square is transparent, so a wide
//! or tall logo is padded, never squeezed or cropped. Both squares are lossless WebPs: logos are
//! flat colours and sharp edges, which a lossy encoding smears, and WebP keeps the transparency.

use crate::deadline::Deadline;
use crate::pixels::Pixels;
use crate::process::check_plausible;
use crate::resize::{premultiply, resize, unpremultiply};
use crate::{
    Dimensions, ImageFormat, ImageLimits, MediaError, ProcessedImage, Variant, VariantName, decode,
    encode, placeholder, probe,
};

/// A logo's squares, largest first, with their sides in pixels: `large` for larger places (such
/// as a sign-in screen), `thumb` for a header's small mark at up to 3×.
pub const LOGO_SIDES: [(VariantName, u32); 2] =
    [(VariantName::Large, 192), (VariantName::Thumb, 96)];

/// Memory the squares take while they're made: each scaled copy, its canvas, its encoding and
/// the placeholder's copy, at four bytes a pixel.
const SQUARES_MEMORY: u64 = (192 * 192 + 96 * 96) * 4 * 4;

/// The memory [`process_logo`] needs for an image whose header gave `dimensions`: its decode, an
/// RGBA copy of it, and the squares.
pub fn logo_memory_estimate(dimensions: &Dimensions) -> u64 {
    dimensions
        .memory_estimate
        .saturating_add(dimensions.pixels().saturating_mul(4))
        .saturating_add(SQUARES_MEMORY)
}

/// Decodes a still image (JPEG, PNG or WebP) and encodes it again as a logo: `large`, 192 × 192,
/// and `thumb`, 96 × 96, lossless WebPs, the image scaled (down, or up) so its longest side fills
/// each square, centred, on transparent pixels.
///
/// - The header is checked against `limits` before anything is decoded, as [`process_image`]
///   does, and the EXIF orientation is applied.
/// - All metadata goes except an RGB colour profile. A grey image's profile goes too: it
///   describes grey pixels, not the colour ones a logo is made of.
/// - GIFs are refused: a logo is made from a still (the server sends an upload's `large`
///   variant, an animation's first frame).
/// - Past `limits.deadline`, it stops with [`MediaError::TooSlow`].
///
/// CPU-bound and single-threaded, weighted by [`logo_memory_estimate`].
///
/// [`process_image`]: crate::process_image
pub fn process_logo(
    bytes: &[u8],
    format: ImageFormat,
    limits: &ImageLimits,
) -> Result<ProcessedImage, MediaError> {
    let deadline = Deadline::new(limits.deadline);
    if format == ImageFormat::Gif {
        return Err(MediaError::unreadable(
            "a logo is made from a still image, not a GIF",
        ));
    }
    let dimensions = probe(bytes, format)?;
    limits.check(&dimensions)?;
    check_plausible(&dimensions)?;
    let decoded = decode::decode(bytes, format, &dimensions, &deadline)?;
    deadline.check()?;
    let icc = decoded.icc.filter(|_| decoded.pixels.channels >= 3);
    let mut source = rgba(decoded.pixels.orient(decoded.orientation));
    source.clear_transparent();
    // Scaled premultiplied, so transparent pixels don't darken their neighbours.
    premultiply(&mut source)?;

    let mut variants = Vec::with_capacity(LOGO_SIDES.len());
    let mut smallest = None;
    for (name, side) in LOGO_SIDES {
        deadline.check()?;
        let (width, height) = fill(source.width, source.height, side);
        let mut scaled = if (width, height) == (source.width, source.height) {
            source.clone()
        } else {
            resize(&source, width, height)?
        };
        unpremultiply(&mut scaled)?;
        let mut square = centred(&scaled, side);
        square.clear_transparent();
        deadline.check()?;
        let bytes = encode::webp(&square, icc.as_deref())?;
        variants.push(Variant {
            name,
            content_type: ImageFormat::WebP.content_type(),
            width: side,
            height: side,
            bytes,
        });
        smallest = Some(square);
    }
    let smallest = smallest.ok_or_else(|| MediaError::Internal {
        reason: "a logo without squares".to_owned(),
    })?;
    let placeholder = placeholder::thumbhash(&smallest)?;
    Ok(ProcessedImage {
        width: LOGO_SIDES[0].1,
        height: LOGO_SIDES[0].1,
        animated: false,
        placeholder,
        variants,
    })
}

/// `pixels` as RGBA, whatever channels it has.
fn rgba(pixels: Pixels) -> Pixels {
    if pixels.channels == 4 {
        return pixels;
    }
    let data = pixels
        .data
        .chunks_exact(pixels.channels)
        .flat_map(|pixel| match *pixel {
            [grey] => [grey, grey, grey, 255],
            [grey, alpha] => [grey, grey, grey, alpha],
            [r, g, b] => [r, g, b, 255],
            _ => [0, 0, 0, 0],
        })
        .collect();
    Pixels::new(pixels.width, pixels.height, 4, data)
}

/// The size of a `width` × `height` image scaled, down or up, so its longest side is `side`. No
/// side rounds down to zero.
fn fill(width: u32, height: u32, side: u32) -> (u32, u32) {
    let long = u64::from(width.max(height).max(1));
    let scale = |short: u32| {
        let scaled = (u64::from(short) * u64::from(side) + long / 2) / long;
        u32::try_from(scaled).unwrap_or(side).clamp(1, side)
    };
    if width >= height {
        (side, scale(height))
    } else {
        (scale(width), side)
    }
}

/// `pixels` (RGBA, at most `side` on each side) centred on a transparent `side` × `side` square.
fn centred(pixels: &Pixels, side: u32) -> Pixels {
    let row = side as usize * 4;
    let mut data = vec![0; row * side as usize];
    let (left, top) = (
        (side - pixels.width) as usize / 2,
        (side - pixels.height) as usize / 2,
    );
    let width = pixels.width as usize * 4;
    for (y, source) in pixels.data.chunks_exact(width).enumerate() {
        let at = (top + y) * row + left * 4;
        data[at..at + width].copy_from_slice(source);
    }
    Pixels::new(side, side, 4, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fill_scales_the_long_side_to_the_square_down_or_up() {
        for ((width, height, side), expected) in [
            ((800, 200, 192), (192, 48)),
            ((200, 800, 192), (48, 192)),
            ((96, 48, 192), (192, 96)),
            ((300, 300, 96), (96, 96)),
            ((16_384, 1, 96), (96, 1)),
            ((1, 1, 192), (192, 192)),
            ((0, 0, 96), (96, 1)),
        ] {
            assert_eq!(fill(width, height, side), expected, "{width}×{height}");
        }
    }

    #[test]
    fn centred_pads_evenly_with_transparent_pixels() {
        let red = Pixels::new(2, 1, 4, [255, 0, 0, 255].repeat(2));
        let square = centred(&red, 4);
        let alphas: Vec<u8> = square
            .data
            .as_chunks::<4>()
            .0
            .iter()
            .map(|pixel| pixel[3])
            .collect();
        #[rustfmt::skip]
        assert_eq!(alphas, [
            0, 0, 0, 0,
            0, 255, 255, 0,
            0, 0, 0, 0,
            0, 0, 0, 0,
        ]);
    }

    #[test]
    fn every_channel_count_becomes_rgba() {
        let cases = [
            (1, vec![7], [7, 7, 7, 255]),
            (2, vec![7, 9], [7, 7, 7, 9]),
            (3, vec![1, 2, 3], [1, 2, 3, 255]),
            (4, vec![1, 2, 3, 4], [1, 2, 3, 4]),
        ];
        for (channels, data, expected) in cases {
            let converted = rgba(Pixels::new(1, 1, channels, data));
            assert_eq!((converted.channels, converted.data), (4, expected.to_vec()));
        }
    }
}
