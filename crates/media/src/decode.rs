//! Decoding JPEG, PNG and WebP into 8-bit pixels, keeping only the ICC profile and the EXIF
//! orientation. GIFs are handled by `animation`.

use zune_jpeg::JpegDecoder;
use zune_jpeg::errors::DecodeErrors;
use zune_jpeg::zune_core::bytestream::ZCursor;
use zune_jpeg::zune_core::colorspace::ColorSpace;

use crate::deadline::Deadline;
use crate::pixels::{Orientation, Pixels};
use crate::{Dimensions, ImageFormat, MediaError, exif, icc, probe};

/// What decoding keeps.
pub(crate) struct Decoded {
    pub pixels: Pixels,
    pub icc: Option<Vec<u8>>,
    pub orientation: Orientation,
}

/// Memory the PNG decoder may use for itself (chunks such as iCCP, and its row buffers); the
/// image buffer is sized from the checked header.
const PNG_DECODER_LIMIT: usize = 8 << 20;

/// Largest compressed ICC profile read from a PNG. The png crate inflates a profile in one go,
/// which no deadline can interrupt, and empty deflate blocks that each bring their own Huffman
/// codes are slow to inflate: this much of them takes about 20 ms in a release build. Display
/// profiles are a few kilobytes; a PNG with a larger one keeps its pixels and loses the profile.
const PNG_ICC_LIMIT: usize = 128 << 10;

/// Largest metadata chunk the WebP decoder may read (the ICC profile and EXIF).
const WEBP_CHUNK_LIMIT: usize = icc::MAX_BYTES;

fn unreadable(format: &str, error: impl std::fmt::Display) -> MediaError {
    MediaError::unreadable(format!("{format}: {error}"))
}

/// Decodes a JPEG, PNG or WebP whose header gave `dimensions`, already checked against the
/// limits. Each decoder stops at the deadline: zune-jpeg polls it, and the others read the file
/// through it.
pub(crate) fn decode(
    bytes: &[u8],
    format: ImageFormat,
    dimensions: &Dimensions,
    deadline: &Deadline,
) -> Result<Decoded, MediaError> {
    let decoded = match format {
        ImageFormat::Jpeg => jpeg(bytes, dimensions, deadline)?,
        ImageFormat::Png => png(bytes, deadline)?,
        ImageFormat::WebP => webp(bytes, deadline)?,
        ImageFormat::Gif => {
            return Err(MediaError::Internal {
                reason: "GIFs aren't decoded as stills here".to_owned(),
            });
        }
    };
    let size = (decoded.pixels.width, decoded.pixels.height);
    if size != (dimensions.width, dimensions.height) {
        return Err(MediaError::unreadable(format!(
            "the decoder found {size:?}, the header {}×{}",
            dimensions.width, dimensions.height
        )));
    }
    Ok(Decoded {
        icc: decoded
            .icc
            .and_then(|profile| icc::sanitise(&profile, decoded.pixels.channels)),
        ..decoded
    })
}

/// Why zune-jpeg stopped: the deadline, or the file.
fn jpeg_error(error: DecodeErrors) -> MediaError {
    match error {
        DecodeErrors::Cancelled => MediaError::TooSlow,
        error => unreadable("JPEG", error),
    }
}

fn jpeg(bytes: &[u8], dimensions: &Dimensions, deadline: &Deadline) -> Result<Decoded, MediaError> {
    // The probe read the headers with this decoder too, and no larger frame gets through.
    let options = probe::jpeg_options(dimensions.width, dimensions.height);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    if let Some(cancel) = deadline.cancel_check() {
        decoder.set_cancel(cancel);
    }
    decoder.decode_headers().map_err(jpeg_error)?;
    let (width, height) = decoder
        .dimensions()
        .ok_or_else(|| MediaError::unreadable("JPEG without dimensions"))?;
    if (width, height) != (dimensions.width as usize, dimensions.height as usize) {
        return Err(MediaError::unreadable(
            "JPEG headers read differently twice",
        ));
    }
    let scan_start = decoder
        .inner_reader()
        .position()
        .ok()
        .and_then(|at| usize::try_from(at).ok())
        .ok_or_else(|| MediaError::unreadable("JPEG without a scan"))?;
    let grey = matches!(
        decoder.input_colorspace(),
        Some(ColorSpace::Luma | ColorSpace::LumaA)
    );
    let (colorspace, channels) = if grey {
        (ColorSpace::Luma, 1)
    } else {
        (ColorSpace::RGB, 3)
    };
    decoder.set_options(options.jpeg_set_out_colorspace(colorspace));
    let len = width * height * channels;
    if decoder.output_buffer_size() != Some(len) {
        return Err(MediaError::unreadable(
            "JPEG output size disagrees with its header",
        ));
    }
    let mut data = vec![0; len];
    // Left to itself, the decoder fills whatever a truncated file lacks with grey and calls it a
    // success, so the file's structure is checked first. (Its incremental mode would report the
    // truncation instead, but keeps a second copy of a progressive JPEG's coefficients.)
    //
    // A scan cut short and then closed with an end marker still decodes, grey where data is
    // missing, as browsers show it. A truncated upload can't end that way, since entropy-coded
    // data never holds a marker, so only a crafted file does; catching it takes strict decoding,
    // which also refuses photos with minor damage that browsers display.
    if probe::jpeg_scan_end(bytes, scan_start).is_some() {
        decoder.decode_into(&mut data).map_err(jpeg_error)?;
    } else if decoder.decoded_scans().is_none() {
        // A baseline JPEG that stops before its end-of-image marker: some encoders leave the
        // marker out after a complete scan. Decoded strictly with the marker added, such a file
        // reads, while a scan that was really cut short fails.
        let mut completed = Vec::with_capacity(bytes.len() + 2);
        completed.extend_from_slice(bytes);
        completed.extend_from_slice(&[0xFF, 0xD9]);
        let strict = options
            .set_strict_mode(true)
            .jpeg_set_out_colorspace(colorspace);
        let mut retry = JpegDecoder::new_with_options(ZCursor::new(&completed[..]), strict);
        if let Some(cancel) = deadline.cancel_check() {
            retry.set_cancel(cancel);
        }
        retry.decode_into(&mut data).map_err(jpeg_error)?;
    } else {
        // A progressive JPEG cut short, even between two scans, would pass for a whole one with
        // less detail, so it needs its marker.
        return Err(MediaError::unreadable("progressive JPEG cut short"));
    }
    let orientation = decoder
        .exif()
        .map_or(Orientation::Normal, |e| exif::orientation(e));
    Ok(Decoded {
        pixels: Pixels::new(width as u32, height as u32, channels, data),
        icc: decoder.icc_profile(),
        orientation,
    })
}

fn png(bytes: &[u8], deadline: &Deadline) -> Result<Decoded, MediaError> {
    let failed = |e: png::DecodingError| deadline.too_slow_or(unreadable("PNG", e));
    let limits = png::Limits {
        bytes: PNG_DECODER_LIMIT,
    };
    let mut decoder = png::Decoder::new_with_limits(deadline.reader(bytes), limits);
    // 8 bits per channel, palettes expanded to RGB, and tRNS chunks turned into alpha.
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    decoder.set_ignore_text_chunk(true);
    // The decoder inflates the first profile before the image data, but skips one with a bad CRC
    // and takes the next, so every one is measured.
    let large_profile = probe::png_chunks(bytes)
        .take_while(|chunk| chunk.kind != b"IDAT")
        .any(|chunk| chunk.kind == b"iCCP" && chunk.data.len() > PNG_ICC_LIMIT);
    decoder.set_ignore_iccp_chunk(large_profile);
    let mut reader = decoder.read_info().map_err(failed)?;
    let (color, depth) = reader.output_color_type();
    if depth != png::BitDepth::Eight {
        return Err(MediaError::unreadable("PNG not decoded to 8 bits"));
    }
    let channels = color.samples();
    let len = reader
        .output_buffer_size()
        .ok_or_else(|| MediaError::unreadable("PNG too large"))?;
    let mut data = vec![0; len];
    let frame = reader.next_frame(&mut data).map_err(failed)?;
    if frame.line_size != frame.width as usize * channels {
        return Err(MediaError::unreadable("PNG rows of an unexpected size"));
    }
    data.truncate(frame.buffer_size());
    // Chunks after the image data, such as a late eXIf, are read too; damage there doesn't matter
    // once the pixels are in.
    let _ = reader.finish();
    let info = reader.info();
    let orientation = info
        .exif_metadata
        .as_deref()
        .map_or(Orientation::Normal, exif::orientation);
    Ok(Decoded {
        pixels: Pixels::new(frame.width, frame.height, channels, data),
        icc: info.icc_profile.as_deref().map(<[u8]>::to_vec),
        orientation,
    })
}

fn webp(bytes: &[u8], deadline: &Deadline) -> Result<Decoded, MediaError> {
    let failed = |e: image_webp::DecodingError| deadline.too_slow_or(unreadable("WebP", e));
    let mut decoder = image_webp::WebPDecoder::new(deadline.reader(bytes)).map_err(failed)?;
    decoder.set_memory_limit(WEBP_CHUNK_LIMIT);
    // Lossy data is read before its macroblocks are decoded, so the decoder asks as it goes.
    if let Some(cancel) = deadline.cancel_check() {
        decoder.set_cancel(cancel);
    }
    let (width, height) = decoder.dimensions();
    let channels = if decoder.has_alpha() { 4 } else { 3 };
    let len = decoder
        .output_buffer_size()
        .filter(|&len| len == width as usize * height as usize * channels)
        .ok_or_else(|| MediaError::unreadable("WebP output size disagrees with its header"))?;
    let mut data = vec![0; len];
    // For an animated WebP this is the first frame: only GIFs stay animated.
    decoder.read_image(&mut data).map_err(failed)?;
    // A damaged or oversized metadata chunk costs the metadata, not the image.
    let icc = decoder.icc_profile().ok().flatten();
    let orientation = decoder
        .exif_metadata()
        .ok()
        .flatten()
        .map_or(Orientation::Normal, |e| exif::orientation(&e));
    Ok(Decoded {
        pixels: Pixels::new(width, height, channels, data),
        icc,
        orientation,
    })
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    /// A lossy WebP of a flat `width` × `height` key frame: zeroed partitions, large enough for
    /// every macroblock.
    fn flat_lossy(width: u16, height: u16) -> Vec<u8> {
        let partition = 16 + usize::from(width) * usize::from(height) / 256;
        let tag = (1_u32 << 4) | ((partition as u32) << 5);
        let len = 10 + 2 * partition;
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&((12 + len + len % 2) as u32).to_le_bytes());
        out.extend_from_slice(b"WEBPVP8 ");
        out.extend_from_slice(&(len as u32).to_le_bytes());
        out.extend_from_slice(&tag.to_le_bytes()[..3]);
        out.extend_from_slice(&[0x9D, 0x01, 0x2A]);
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        out.resize(20 + len + len % 2, 0);
        out
    }

    #[test]
    fn lossy_webp_decoding_asks_whether_to_stop_once_a_macroblock_row() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicU32, Ordering};

        // 64 × 48: three rows of macroblocks, decoded and then filtered.
        let bytes = flat_lossy(64, 48);
        let decode = |cancel: fn(u32) -> bool| {
            let calls = Arc::new(AtomicU32::new(0));
            let counted = Arc::clone(&calls);
            let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&bytes)).unwrap();
            decoder.set_cancel(move || cancel(counted.fetch_add(1, Ordering::Relaxed) + 1));
            let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
            let result = decoder.read_image(&mut pixels);
            (result.is_ok(), calls.load(Ordering::Relaxed))
        };
        assert_eq!(decode(|_| false), (true, 6));
        // Told to stop at the second row, it stops there.
        assert_eq!(decode(|call| call == 2), (false, 2));
    }

    #[test]
    fn lossy_webp_decoding_stops_at_the_deadline() {
        // A lossy image's data is read before its macroblocks are decoded, so the reader can't
        // stop it; the decoder itself asks at each row. Timed against a whole decode, whatever the
        // build's speed: a deadline a quarter of the way in stops it well before the end.
        let bytes = flat_lossy(2048, 2048);
        let dimensions = probe::probe(&bytes, ImageFormat::WebP).unwrap();
        let start = Instant::now();
        decode(&bytes, ImageFormat::WebP, &dimensions, &Deadline::new(None)).unwrap();
        let whole = start.elapsed();
        let start = Instant::now();
        let deadline = Deadline::new(Some(start + whole / 4));
        let result = decode(&bytes, ImageFormat::WebP, &dimensions, &deadline);
        let elapsed = start.elapsed();
        assert!(
            matches!(result, Err(MediaError::TooSlow)),
            "{:?}",
            result.as_ref().err()
        );
        assert!(elapsed < whole * 3 / 4, "{elapsed:?} of {whole:?}");
    }

    #[test]
    fn every_still_stops_decoding_at_its_deadline() {
        let pixels = vec![128; 64 * 48 * 3];
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 90)
            .encode(&pixels, 64, 48, jpeg_encoder::ColorType::Rgb)
            .unwrap();
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, 64, 48);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        let mut webp = Vec::new();
        image_webp::WebPEncoder::new(&mut webp)
            .encode(&pixels, 64, 48, image_webp::ColorType::Rgb8)
            .unwrap();
        for (format, bytes) in [
            (ImageFormat::Jpeg, jpeg),
            (ImageFormat::Png, png),
            (ImageFormat::WebP, webp),
        ] {
            let dimensions = probe::probe(&bytes, format).unwrap();
            let passed = Deadline::new(Some(Instant::now()));
            assert!(
                matches!(
                    decode(&bytes, format, &dimensions, &passed),
                    Err(MediaError::TooSlow)
                ),
                "{format:?}"
            );
            let open = Deadline::new(None);
            assert!(
                decode(&bytes, format, &dimensions, &open).is_ok(),
                "{format:?}"
            );
        }
    }
}
