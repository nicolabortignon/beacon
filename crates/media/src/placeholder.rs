//! ThumbHash placeholders: a few dozen bytes that clients blur into a preview while the image
//! loads.

use base64::Engine as _;

use crate::MediaError;
use crate::pixels::Pixels;
use crate::resize::{fit, resize, unpremultiply};

/// ThumbHash encodes images of at most 100 × 100 pixels.
const MAX_SIDE: u32 = 100;

/// The ThumbHash of `pixels` (normally the `thumb` variant), in standard base64 with padding.
pub(crate) fn thumbhash(pixels: &Pixels) -> Result<String, MediaError> {
    let (width, height) = fit(pixels.width, pixels.height, MAX_SIDE);
    let mut small = if (width, height) == (pixels.width, pixels.height) {
        pixels.clone()
    } else {
        resize(pixels, width, height)?
    };
    unpremultiply(&mut small)?;
    let rgba: Vec<u8> = small
        .data
        .chunks_exact(small.channels)
        .flat_map(|p| match *p {
            [grey] => [grey, grey, grey, 255],
            [grey, alpha] => [grey, grey, grey, alpha],
            [r, g, b] => [r, g, b, 255],
            [r, g, b, a] => [r, g, b, a],
            _ => [0, 0, 0, 0],
        })
        .collect();
    let hash = thumbhash::rgba_to_thumb_hash(width as usize, height as usize, &rgba);
    Ok(base64::engine::general_purpose::STANDARD.encode(hash))
}
