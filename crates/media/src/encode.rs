//! Encoding variants. Encoders write only what they're given: the pixels, and the ICC profile
//! when there is one. No other metadata can reach the output.

use std::borrow::Cow;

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

/// An opaque image as a baseline JPEG with optimised Huffman tables.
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
    encoder.set_optimized_huffman_tables(true);
    if let Some(icc) = icc {
        encoder.add_icc_profile(icc).map_err(internal)?;
    }
    encoder
        .encode(&pixels.data, width, height, color)
        .map_err(internal)?;
    Ok(out)
}

/// An image with transparency as a PNG.
pub(crate) fn png(pixels: &Pixels, icc: Option<&[u8]>) -> Result<Vec<u8>, MediaError> {
    let mut info = png::Info::with_size(pixels.width, pixels.height);
    info.color_type = match pixels.channels {
        1 => png::ColorType::Grayscale,
        2 => png::ColorType::GrayscaleAlpha,
        3 => png::ColorType::Rgb,
        _ => png::ColorType::Rgba,
    };
    info.bit_depth = png::BitDepth::Eight;
    info.icc_profile = icc.map(Cow::Borrowed);
    let mut out = Vec::with_capacity(pixels.data.len() / 2);
    let mut encoder = png::Encoder::with_info(&mut out, info).map_err(internal)?;
    encoder.set_compression(png::Compression::Balanced);
    encoder.set_filter(png::Filter::Adaptive);
    let mut writer = encoder.write_header().map_err(internal)?;
    writer.write_image_data(&pixels.data).map_err(internal)?;
    writer.finish().map_err(internal)?;
    Ok(out)
}
