//! Scaling images down, with Lanczos3 and alpha handled correctly.

use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType, MulDiv, PixelType, ResizeAlg, ResizeOptions, Resizer};

use crate::MediaError;
use crate::pixels::Pixels;

fn pixel_type(channels: usize) -> PixelType {
    match channels {
        1 => PixelType::U8,
        2 => PixelType::U8x2,
        3 => PixelType::U8x3,
        _ => PixelType::U8x4,
    }
}

fn internal(error: impl std::fmt::Display) -> MediaError {
    MediaError::Internal {
        reason: format!("resizing: {error}"),
    }
}

/// `pixels` scaled to `width` × `height` with a Lanczos3 filter. Colours with alpha are scaled
/// premultiplied, so transparent pixels don't darken their neighbours. The result is
/// premultiplied exactly when the input was.
pub(crate) fn resize(pixels: &Pixels, width: u32, height: u32) -> Result<Pixels, MediaError> {
    let kind = pixel_type(pixels.channels);
    let source =
        ImageRef::new(pixels.width, pixels.height, &pixels.data, kind).map_err(internal)?;
    let mut target = Image::new(width, height, kind);
    let options = ResizeOptions::new()
        .resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3))
        .use_alpha(pixels.has_alpha() && !pixels.premultiplied);
    Resizer::new()
        .resize(&source, &mut target, &options)
        .map_err(internal)?;
    Ok(Pixels {
        width,
        height,
        channels: pixels.channels,
        data: target.into_vec(),
        premultiplied: pixels.premultiplied,
    })
}

/// Multiplies colours by alpha in place, so a large image can be resized without the resizer
/// making a premultiplied copy of it.
pub(crate) fn premultiply(pixels: &mut Pixels) -> Result<(), MediaError> {
    if !pixels.has_alpha() || pixels.premultiplied {
        return Ok(());
    }
    let kind = pixel_type(pixels.channels);
    let mut image = Image::from_slice_u8(pixels.width, pixels.height, &mut pixels.data, kind)
        .map_err(internal)?;
    MulDiv::default()
        .multiply_alpha_inplace(&mut image)
        .map_err(internal)?;
    pixels.premultiplied = true;
    Ok(())
}

/// Undoes [`premultiply`], in place, before encoding.
pub(crate) fn unpremultiply(pixels: &mut Pixels) -> Result<(), MediaError> {
    if !pixels.premultiplied {
        return Ok(());
    }
    let kind = pixel_type(pixels.channels);
    let mut image = Image::from_slice_u8(pixels.width, pixels.height, &mut pixels.data, kind)
        .map_err(internal)?;
    MulDiv::default()
        .divide_alpha_inplace(&mut image)
        .map_err(internal)?;
    pixels.premultiplied = false;
    Ok(())
}

/// The size of a `width` × `height` image scaled down so its long side is at most `max_side`.
/// Images are never scaled up, and no side rounds down to zero.
pub(crate) fn fit(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let long = width.max(height);
    if long <= max_side {
        return (width, height);
    }
    let scale = |side: u32| {
        let scaled =
            (u64::from(side) * u64::from(max_side) + u64::from(long) / 2) / u64::from(long);
        u32::try_from(scaled.max(1)).unwrap_or(max_side)
    };
    if width >= height {
        (max_side, scale(height))
    } else {
        (scale(width), max_side)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_scales_the_long_side_down_and_never_up() {
        let cases = [
            ((8000, 6000, 4096), (4096, 3072)),
            ((6000, 8000, 4096), (3072, 4096)),
            ((4096, 10, 4096), (4096, 10)),
            ((300, 200, 400), (300, 200)),
            ((401, 401, 400), (400, 400)),
            ((16_384, 1, 400), (400, 1)),
            ((1, 16_384, 1600), (1, 1600)),
            ((2000, 100, 1600), (1600, 80)),
            ((3, 2, 1), (1, 1)),
        ];
        for ((width, height, max), expected) in cases {
            assert_eq!(
                fit(width, height, max),
                expected,
                "{width}×{height} in {max}"
            );
        }
    }

    #[test]
    fn resizing_keeps_colour_under_transparency() {
        // Opaque red next to fully transparent black: scaled without premultiplying, the red
        // would turn dark where the two mix.
        let mut data = Vec::new();
        for x in 0..64 {
            data.extend_from_slice(if x < 32 {
                &[255, 0, 0, 255]
            } else {
                &[0, 0, 0, 0]
            });
        }
        let data = data.repeat(4);
        let pixels = Pixels::new(64, 4, 4, data);
        let small = resize(&pixels, 16, 1).unwrap();
        assert!(!small.premultiplied);
        for pixel in small.data.as_chunks::<4>().0.iter().filter(|p| p[3] > 16) {
            assert!(pixel[0] > 240 && pixel[1] < 16, "{pixel:?}");
        }

        let mut premultiplied = pixels.clone();
        premultiply(&mut premultiplied).unwrap();
        let mut small = resize(&premultiplied, 16, 1).unwrap();
        assert!(small.premultiplied);
        unpremultiply(&mut small).unwrap();
        for pixel in small.data.as_chunks::<4>().0.iter().filter(|p| p[3] > 16) {
            assert!(pixel[0] > 240 && pixel[1] < 16, "{pixel:?}");
        }
    }

    #[test]
    fn resizing_keeps_the_channel_count() {
        for channels in 1..=4 {
            let pixels = Pixels::new(40, 20, channels, vec![128; 40 * 20 * channels]);
            let small = resize(&pixels, 10, 5).unwrap();
            assert_eq!(
                (small.width, small.height, small.channels),
                (10, 5, channels)
            );
            assert!(small.data.iter().all(|&v| v.abs_diff(128) <= 1));
        }
    }
}
