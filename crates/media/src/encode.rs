//! Encoding variants. Encoders write only what they're given: the pixels, and the ICC profile
//! when there is one. No other metadata can reach the output.

use jpeg_encoder::{ColorType, Encoder, SamplingFactor};

use crate::pixels::Pixels;
use crate::{MediaError, VariantName};

fn internal(error: impl std::fmt::Display) -> MediaError {
    MediaError::Internal {
        reason: format!("encoding: {error}"),
    }
}

/// JPEG quality and chroma sampling for each variant. `full` must look lossless: quality 90
/// without chroma subsampling, so coloured text and edges stay sharp. The smaller variants are
/// shown scaled down, where 4:2:0 and lower qualities don't show.
fn jpeg_settings(name: VariantName) -> (u8, SamplingFactor) {
    match name {
        VariantName::Full => (90, SamplingFactor::F_1_1),
        VariantName::Large => (85, SamplingFactor::F_2_2),
        VariantName::Thumb => (80, SamplingFactor::F_2_2),
    }
}

/// An opaque image as a baseline JPEG. `large` and `thumb` get optimised Huffman tables, which
/// save about a tenth of their size; `full` keeps the standard tables, because optimising them
/// means holding every DCT coefficient of the image, twice the memory of its pixels.
pub(crate) fn jpeg(
    pixels: &Pixels,
    name: VariantName,
    icc: Option<&[u8]>,
) -> Result<Vec<u8>, MediaError> {
    let color = match pixels.channels {
        1 => ColorType::Luma,
        3 => ColorType::Rgb,
        channels => return Err(internal(format!("no JPEG for {channels} channels"))),
    };
    let (width, height) = (
        u16::try_from(pixels.width).map_err(internal)?,
        u16::try_from(pixels.height).map_err(internal)?,
    );
    let (quality, sampling) = jpeg_settings(name);
    let mut out = Vec::with_capacity(pixels.data.len() / 8);
    let mut encoder = Encoder::new(&mut out, quality);
    encoder.set_sampling_factor(sampling);
    encoder.set_optimized_huffman_tables(name != VariantName::Full);
    if let Some(icc) = icc {
        encoder.add_icc_profile(icc).map_err(internal)?;
    }
    encoder
        .encode(&pixels.data, width, height, color)
        .map_err(internal)?;
    Ok(out)
}

/// An image with transparency as a lossless WebP. For a 12-megapixel RGBA image it's as small as
/// a PNG at zlib's default level (within a tenth) and about thirty times faster to encode, and
/// three times faster than zlib's level 2, which makes bigger files.
pub(crate) fn webp(pixels: &Pixels, icc: Option<&[u8]>) -> Result<Vec<u8>, MediaError> {
    let color = match pixels.channels {
        1 => image_webp::ColorType::L8,
        2 => image_webp::ColorType::La8,
        3 => image_webp::ColorType::Rgb8,
        _ => image_webp::ColorType::Rgba8,
    };
    let mut out = Vec::with_capacity(pixels.data.len() / 2);
    let mut encoder = image_webp::WebPEncoder::new(&mut out);
    if let Some(icc) = icc {
        encoder.set_icc_profile(icc.to_vec());
    }
    encoder
        .encode(&pixels.data, pixels.width, pixels.height, color)
        .map_err(internal)?;
    Ok(out)
}
