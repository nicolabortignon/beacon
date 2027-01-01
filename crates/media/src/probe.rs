//! Image headers: dimensions and frame counts without decoding any pixels.

use crate::resize::fit;
use crate::{ImageFormat, MediaError, VariantName};

/// What an image's header says about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Dimensions {
    /// Width in pixels, before the EXIF orientation is applied. For a GIF, the width of the
    /// canvas every frame fits on.
    pub width: u32,
    /// Height in pixels, before the EXIF orientation is applied.
    pub height: u32,
    /// Frames in the image: more than one only for an animated GIF.
    pub frames: u32,
    /// An upper estimate, in bytes, of the memory [`process_image`](crate::process_image) needs at
    /// its peak for this image, not counting the uploaded bytes themselves. It's the image's
    /// weight in the server's memory budget.
    pub memory_estimate: u64,
    /// The fewest bytes a file with this header can have: JPEG spends at least a bit on every
    /// block of every component, and deflate expands PNG data at most 1,032 times. A shorter file
    /// is refused before a buffer is allocated for the image it claims.
    pub(crate) min_len: u64,
}

impl Dimensions {
    /// Pixels in one frame.
    pub fn pixels(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height)
    }
}

/// Reads an image's header: its dimensions and frame count, without decoding any pixels. For a
/// GIF that means walking its blocks, which is quick and allocates nothing.
pub fn probe(bytes: &[u8], format: ImageFormat) -> Result<Dimensions, MediaError> {
    match format {
        ImageFormat::Jpeg => probe_jpeg(bytes),
        ImageFormat::Png => probe_png(bytes),
        ImageFormat::Gif => scan_gif(bytes, u32::MAX).map(|scan| scan.dimensions(bytes.len())),
        ImageFormat::WebP => probe_webp(bytes),
    }
}

/// Memory every image needs beyond its pixel buffers (decoder state, encoders' output, tables),
/// with room to spare: the estimate must not fall short.
const OVERHEAD: u64 = 32 << 20;

/// Peak memory for the common part of the pipeline, given the bytes decoding takes. The decoded
/// image, the resizer's intermediate buffer and `full` coexist while `full` is made; after that
/// the decoded image is gone, and `full`, its upright copy, `large` and the resizer's buffer for
/// it stay under two and a half times `full`.
fn pipeline_estimate(width: u32, height: u32, channels: u64, decoding: u64) -> u64 {
    let (full_width, full_height) = fit(width, height, VariantName::Full.max_side());
    let source = u64::from(width) * u64::from(height) * channels;
    let full = u64::from(full_width) * u64::from(full_height) * channels;
    let resizing = if (full_width, full_height) == (width, height) {
        0
    } else {
        (u64::from(full_width) * u64::from(height)).max(u64::from(width) * u64::from(full_height))
            * channels
    };
    decoding.max(source + resizing + full).max(5 * full / 2) + OVERHEAD
}

fn be16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn be32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn le16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn le24(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at + 3)?;
    Some(u32::from(b[0]) | u32::from(b[1]) << 8 | u32::from(b[2]) << 16)
}

fn le32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// A JPEG frame header (SOF).
struct JpegFrame {
    width: u16,
    height: u16,
    progressive: bool,
    /// Horizontal and vertical sampling factors of each component.
    sampling: Vec<(u8, u8)>,
}

fn probe_jpeg(bytes: &[u8]) -> Result<Dimensions, MediaError> {
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return Err(MediaError::unreadable("no JPEG start of image"));
    }
    let truncated = || MediaError::unreadable("JPEG ends before its first scan");
    let mut at = 2;
    let mut frame: Option<JpegFrame> = None;
    loop {
        // Decoders skip stray bytes before a marker, and any number of fill bytes.
        while bytes.get(at).is_some_and(|&b| b != 0xFF) {
            at += 1;
        }
        while bytes.get(at) == Some(&0xFF) {
            at += 1;
        }
        let marker = *bytes.get(at).ok_or_else(truncated)?;
        at += 1;
        match marker {
            // Not a marker, or one without a segment: TEM, RST0–7 and SOI.
            0x00 | 0x01 | 0xD0..=0xD8 => {}
            0xD9 => return Err(truncated()),
            _ => {
                let length = usize::from(be16(bytes, at).ok_or_else(truncated)?);
                if length < 2 {
                    return Err(MediaError::unreadable(
                        "JPEG segment shorter than its length",
                    ));
                }
                let segment = bytes
                    .get(at + 2..at + length)
                    .ok_or_else(|| MediaError::unreadable("JPEG segment runs past the end"))?;
                if marker == 0xDA {
                    let frame = frame.ok_or_else(|| {
                        MediaError::unreadable("JPEG scan before its frame header")
                    })?;
                    let scan_components = *segment.first().ok_or_else(truncated)?;
                    return Ok(jpeg_dimensions(&frame, scan_components, bytes.len()));
                }
                if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) {
                    if frame.is_some() {
                        return Err(MediaError::unreadable("JPEG with two frame headers"));
                    }
                    frame = Some(parse_jpeg_frame(marker, segment)?);
                }
                at += length;
            }
        }
    }
}

fn parse_jpeg_frame(marker: u8, segment: &[u8]) -> Result<JpegFrame, MediaError> {
    let bad = |reason: &str| MediaError::unreadable(format!("JPEG frame header: {reason}"));
    let (height, width) = (be16(segment, 1), be16(segment, 3));
    let (Some(height), Some(width), Some(&count)) = (height, width, segment.get(5)) else {
        return Err(bad("too short"));
    };
    if width == 0 {
        return Err(bad("zero width"));
    }
    if height == 0 {
        // The height would come from a DNL marker after the first scan, too late to check it.
        return Err(bad("height set by a DNL marker"));
    }
    if !(1..=4).contains(&count) {
        return Err(bad("unsupported number of components"));
    }
    let components = segment
        .get(6..6 + 3 * usize::from(count))
        .ok_or_else(|| bad("too short"))?;
    let sampling = components
        .as_chunks::<3>()
        .0
        .iter()
        .map(|&[_, factors, _]| (factors >> 4, factors & 0x0F))
        .collect::<Vec<_>>();
    if sampling
        .iter()
        .any(|&(h, v)| !(1..=4).contains(&h) || !(1..=4).contains(&v))
    {
        return Err(bad("sampling factor out of range"));
    }
    Ok(JpegFrame {
        width,
        height,
        progressive: matches!(marker, 0xC2 | 0xC6 | 0xCA | 0xCE),
        sampling,
    })
}

fn jpeg_dimensions(frame: &JpegFrame, scan_components: u8, input_len: usize) -> Dimensions {
    let (width, height) = (u32::from(frame.width), u32::from(frame.height));
    let channels = if frame.sampling.len() == 1 { 1 } else { 3 };
    let source = u64::from(width) * u64::from(height) * channels;
    let h_max = u32::from(frame.sampling.iter().map(|s| s.0).max().unwrap_or(1));
    let v_max = u32::from(frame.sampling.iter().map(|s| s.1).max().unwrap_or(1));
    let mcu_columns = u64::from(width.div_ceil(8 * h_max));
    let mcu_rows = u64::from(height.div_ceil(8 * v_max));
    let blocks: u64 = frame
        .sampling
        .iter()
        .map(|&(h, v)| mcu_columns * u64::from(h) * mcu_rows * u64::from(v))
        .sum();
    // A progressive or non-interleaved JPEG keeps every DCT coefficient of every component until
    // its last scan: 64 of them per block, two bytes each, plus a byte of bookkeeping per block.
    let buffers_coefficients =
        frame.progressive || usize::from(scan_components) != frame.sampling.len();
    let coefficients = if buffers_coefficients {
        blocks * 129
    } else {
        0
    };
    // A baseline JPEG missing its end marker is decoded again from a copy of the file.
    let retry = if frame.progressive {
        0
    } else {
        input_len as u64
    };
    Dimensions {
        width,
        height,
        frames: 1,
        memory_estimate: pipeline_estimate(width, height, channels, source + coefficients + retry),
        min_len: blocks / 8,
    }
}

/// Whether a JPEG's scans run all the way to its end-of-image marker, rather than stopping at the
/// end of the file. Entropy-coded data can't contain a marker (a 0xFF byte there is followed by
/// a stuffed 0x00 or a restart marker), so walking from marker to marker finds where each scan
/// ends; the segments between progressive scans are skipped by their lengths.
pub(crate) fn jpeg_reaches_end(bytes: &[u8]) -> bool {
    // Past the segments before the first scan.
    let mut at = 2;
    loop {
        while bytes.get(at).is_some_and(|&b| b != 0xFF) {
            at += 1;
        }
        while bytes.get(at) == Some(&0xFF) {
            at += 1;
        }
        let Some(&marker) = bytes.get(at) else {
            return false;
        };
        at += 1;
        match marker {
            0x00 | 0x01 | 0xD0..=0xD8 => {}
            0xD9 => return false,
            _ => {
                let Some(length) = be16(bytes, at) else {
                    return false;
                };
                at += usize::from(length);
                if marker == 0xDA {
                    break;
                }
            }
        }
    }
    // From the first scan on: entropy-coded data, segments between scans, and finally EOI.
    loop {
        let Some(offset) = bytes
            .get(at..)
            .and_then(|rest| rest.iter().position(|&b| b == 0xFF))
        else {
            return false;
        };
        at += offset + 1;
        let Some(&marker) = bytes.get(at) else {
            return false;
        };
        match marker {
            // A stuffed zero, a restart marker, or a fill byte: still inside the scan.
            0x00 | 0xD0..=0xD7 | 0xFF => {}
            0xD9 => return true,
            _ => {
                let Some(length) = be16(bytes, at + 1) else {
                    return false;
                };
                at += 1 + usize::from(length);
                continue;
            }
        }
        at += usize::from(marker != 0xFF);
    }
}

fn probe_png(bytes: &[u8]) -> Result<Dimensions, MediaError> {
    // The signature, then IHDR's length, type and all 13 bytes of its data.
    let header_ok = bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        && be32(bytes, 8) == Some(13)
        && bytes.get(12..16) == Some(b"IHDR")
        && bytes.len() >= 29;
    let (Some(width), Some(height), Some(&depth), Some(&color_type)) = (
        be32(bytes, 16),
        be32(bytes, 20),
        bytes.get(24),
        bytes.get(25),
    ) else {
        return Err(MediaError::unreadable("no PNG header"));
    };
    if !header_ok {
        return Err(MediaError::unreadable("no PNG header"));
    }
    if width == 0 || height == 0 || width > i32::MAX as u32 || height > i32::MAX as u32 {
        return Err(MediaError::unreadable("PNG size out of range"));
    }
    // Decoded to 8 bits, with palettes expanded and any tRNS chunk turned into alpha.
    let (channels, samples) = match color_type {
        0 => (2, 1),
        2 => (4, 3),
        3 => (4, 1),
        4 => (2, 2),
        6 => (4, 4),
        _ => return Err(MediaError::unreadable("unknown PNG colour type")),
    };
    if !matches!(depth, 1 | 2 | 4 | 8 | 16) {
        return Err(MediaError::unreadable("unknown PNG bit depth"));
    }
    let decoding = u64::from(width) * u64::from(height) * channels + (2 << 20);
    // The filtered rows deflate compresses: a filter byte, then the packed samples.
    let row = (u64::from(width) * u64::from(depth) * samples).div_ceil(8) + 1;
    Ok(Dimensions {
        width,
        height,
        frames: 1,
        memory_estimate: pipeline_estimate(width, height, channels, decoding),
        min_len: row * u64::from(height) / 1032,
    })
}

fn probe_webp(bytes: &[u8]) -> Result<Dimensions, MediaError> {
    let bad = |reason: &str| MediaError::unreadable(format!("WebP header: {reason}"));
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WEBP") {
        return Err(bad("no RIFF WebP signature"));
    }
    let data = bytes.get(20..).unwrap_or_default();
    let (width, height, animated) = match bytes.get(12..16) {
        Some(b"VP8 ") => {
            let frame = data.get(..10).ok_or_else(|| bad("too short"))?;
            if frame[0] & 1 != 0 {
                return Err(bad("the first frame isn't a key frame"));
            }
            if frame[3..6] != [0x9D, 0x01, 0x2A] {
                return Err(bad("no VP8 start code"));
            }
            let width = le16(frame, 6).unwrap_or_default() & 0x3FFF;
            let height = le16(frame, 8).unwrap_or_default() & 0x3FFF;
            (u32::from(width), u32::from(height), false)
        }
        Some(b"VP8L") => {
            let header = data.get(..5).ok_or_else(|| bad("too short"))?;
            let bits = le32(header, 1).unwrap_or_default();
            if header[0] != 0x2F || bits >> 29 != 0 {
                return Err(bad("unknown lossless signature or version"));
            }
            ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1, false)
        }
        Some(b"VP8X") => {
            let header = data.get(..10).ok_or_else(|| bad("too short"))?;
            let width = le24(header, 4).unwrap_or_default() + 1;
            let height = le24(header, 7).unwrap_or_default() + 1;
            (width, height, header[0] & 0x02 != 0)
        }
        _ => return Err(bad("unknown first chunk")),
    };
    if width == 0 || height == 0 {
        return Err(bad("zero size"));
    }
    // RGBA output and the decoder's own buffers (a second RGBA image for lossless images without
    // alpha, YUV planes for lossy ones); an animation's first frame also needs its canvas.
    let pixels = u64::from(width) * u64::from(height);
    let decoding = pixels * if animated { 12 } else { 8 };
    Ok(Dimensions {
        width,
        height,
        frames: 1,
        memory_estimate: pipeline_estimate(width, height, 4, decoding),
        // Lossless WebP can describe a whole image of one colour in a few bytes.
        min_len: 0,
    })
}

/// What walking a GIF's blocks found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct GifScan {
    /// The canvas: the logical screen, grown to cover every frame.
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    /// Whether the file ends inside a block, rather than between blocks or at the trailer.
    pub truncated: bool,
}

impl GifScan {
    pub(crate) fn dimensions(self, input_len: usize) -> Dimensions {
        let canvas = u64::from(self.width) * u64::from(self.height);
        // Rebuilding holds one frame's indices and the new file; the first-frame still is an RGBA
        // canvas, made into `large` and `thumb`.
        let (large_width, large_height) =
            fit(self.width, self.height, VariantName::Large.max_side());
        let large = u64::from(large_width) * u64::from(large_height) * 4;
        let resizing = (u64::from(large_width) * u64::from(self.height))
            .max(u64::from(self.width) * u64::from(large_height))
            * 4;
        Dimensions {
            width: self.width,
            height: self.height,
            frames: self.frames,
            memory_estimate: 5 * canvas + input_len as u64 + resizing + 4 * large + OVERHEAD,
            min_len: 0,
        }
    }
}

/// Walks a GIF's blocks, counting frames and growing the canvas to cover them, without decoding
/// anything. It stops once it has counted more than `stop_after` frames, at the trailer, at a
/// block decoders don't know, or at the end of the data, noting whether that cut a block short.
pub(crate) fn scan_gif(bytes: &[u8], stop_after: u32) -> Result<GifScan, MediaError> {
    if !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Err(MediaError::unreadable("no GIF signature"));
    }
    let (Some(screen_width), Some(screen_height), Some(&flags)) =
        (le16(bytes, 6), le16(bytes, 8), bytes.get(10))
    else {
        return Err(MediaError::unreadable("GIF ends in its header"));
    };
    let mut at = 13 + color_table_len(flags);
    let (mut width, mut height) = (u32::from(screen_width), u32::from(screen_height));
    let mut frames = 0_u32;
    let mut truncated = false;
    while let Some(&block) = bytes.get(at) {
        at += 1;
        match block {
            0x2C => {
                let Some(descriptor) = bytes.get(at..at + 9) else {
                    truncated = true;
                    break;
                };
                let [left, top, frame_width, frame_height] =
                    [0, 2, 4, 6].map(|i| u32::from(le16(descriptor, i).unwrap_or_default()));
                at += 9 + color_table_len(descriptor[8]) + 1;
                frames = frames.saturating_add(1);
                width = width.max(left + frame_width);
                height = height.max(top + frame_height);
                if frames > stop_after {
                    break;
                }
                match skip_sub_blocks(bytes, at) {
                    Some(next) => at = next,
                    None => {
                        truncated = true;
                        break;
                    }
                }
            }
            0x21 => match skip_sub_blocks(bytes, at + 1) {
                Some(next) => at = next,
                None => {
                    truncated = true;
                    break;
                }
            },
            // The trailer, or a block decoders don't know and stop at.
            _ => break,
        }
    }
    if frames == 0 || width == 0 || height == 0 {
        return Err(MediaError::unreadable("GIF without frames"));
    }
    Ok(GifScan {
        width,
        height,
        frames,
        truncated,
    })
}

/// Bytes in a colour table announced by a screen or image descriptor's flags.
fn color_table_len(flags: u8) -> usize {
    if flags & 0x80 == 0 {
        0
    } else {
        3 << ((flags & 0x07) + 1)
    }
}

/// The position after a run of data sub-blocks, or `None` if they run past the end.
fn skip_sub_blocks(bytes: &[u8], mut at: usize) -> Option<usize> {
    loop {
        let len = usize::from(*bytes.get(at)?);
        at += 1;
        if len == 0 {
            return Some(at);
        }
        at += len;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A JPEG header up to its first scan: SOI, an APP0, the frame header and a scan header.
    pub(crate) fn jpeg_header(sof: u8, width: u16, height: u16, components: u8) -> Vec<u8> {
        let mut out = vec![0xFF, 0xD8];
        out.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x10]);
        out.extend_from_slice(b"JFIF\0\x01\x02\0\0\x01\0\x01\0\0");
        out.extend_from_slice(&[0xFF, sof]);
        let length = 8 + 3 * u16::from(components);
        out.extend_from_slice(&length.to_be_bytes());
        out.push(8);
        out.extend_from_slice(&height.to_be_bytes());
        out.extend_from_slice(&width.to_be_bytes());
        out.push(components);
        for id in 1..=components {
            let sampling = if id == 1 && components > 1 {
                0x22
            } else {
                0x11
            };
            out.extend_from_slice(&[id, sampling, 0]);
        }
        out.extend_from_slice(&[0xFF, 0xDA]);
        let length = 6 + 2 * u16::from(components);
        out.extend_from_slice(&length.to_be_bytes());
        out.push(components);
        for id in 1..=components {
            out.extend_from_slice(&[id, 0]);
        }
        out.extend_from_slice(&[0, 63, 0]);
        out
    }

    /// A PNG signature and IHDR chunk (the CRC isn't checked when probing).
    pub(crate) fn png_header(width: u32, height: u32, color_type: u8) -> Vec<u8> {
        let mut out = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        out.extend_from_slice(&width.to_be_bytes());
        out.extend_from_slice(&height.to_be_bytes());
        out.extend_from_slice(&[8, color_type, 0, 0, 0]);
        out.extend_from_slice(&[0; 4]);
        out
    }

    /// A GIF with a logical screen and `frames` image descriptors at `(left, top, width, height)`,
    /// each with a comment before it and a tiny, not necessarily valid, LZW stream.
    pub(crate) fn gif_blocks(screen: (u16, u16), frames: &[(u16, u16, u16, u16)]) -> Vec<u8> {
        let mut out = b"GIF89a".to_vec();
        out.extend_from_slice(&screen.0.to_le_bytes());
        out.extend_from_slice(&screen.1.to_le_bytes());
        // A global colour table of 2 entries.
        out.extend_from_slice(&[0x80, 0, 0, 0, 0, 0, 255, 255, 255]);
        for &(left, top, width, height) in frames {
            out.extend_from_slice(&[0x21, 0xFE, 3, b'h', b'i', b'!', 0]);
            out.push(0x2C);
            for value in [left, top, width, height] {
                out.extend_from_slice(&value.to_le_bytes());
            }
            out.push(0);
            out.extend_from_slice(&[2, 2, 0x4C, 0x01, 0]);
        }
        out.push(0x3B);
        out
    }

    fn webp(chunk: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&(4 + 8 + data.len() as u32).to_le_bytes());
        out.extend_from_slice(b"WEBP");
        out.extend_from_slice(chunk);
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(data);
        out
    }

    fn size(bytes: &[u8], format: ImageFormat) -> (u32, u32, u32) {
        let d = probe(bytes, format).unwrap();
        (d.width, d.height, d.frames)
    }

    #[test]
    fn jpeg_dimensions_come_from_the_frame_header() {
        assert_eq!(
            size(&jpeg_header(0xC0, 640, 480, 3), ImageFormat::Jpeg),
            (640, 480, 1)
        );
        assert_eq!(
            size(&jpeg_header(0xC2, 1, 65535, 1), ImageFormat::Jpeg),
            (1, 65535, 1)
        );
        assert_eq!(
            size(&jpeg_header(0xC1, 65535, 65535, 4), ImageFormat::Jpeg),
            (65535, 65535, 1)
        );
        // Fill bytes before a marker are allowed.
        let mut filled = jpeg_header(0xC0, 10, 20, 3);
        filled.splice(2..2, [0xFF, 0xFF]);
        assert_eq!(size(&filled, ImageFormat::Jpeg), (10, 20, 1));
    }

    #[test]
    fn jpeg_headers_that_make_no_sense_are_unreadable() {
        let cases: Vec<Vec<u8>> = vec![
            vec![],
            vec![0xFF, 0xD8],
            vec![0xFF, 0xD8, 0xFF, 0xD9],
            // A height of zero needs a DNL marker, which Beacon doesn't support.
            jpeg_header(0xC0, 100, 0, 3),
            jpeg_header(0xC0, 0, 100, 3),
            // No frame header before the scan.
            vec![0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 63, 0],
            // A segment running past the end.
            vec![0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF, 0, 0],
            // A segment length below 2.
            vec![0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x01],
            // Two frame headers. After SOI and APP0 (20 bytes), a one-component frame header is
            // 13 bytes, and the scan header after it 10.
            {
                let mut twice = jpeg_header(0xC0, 10, 10, 1);
                let second = jpeg_header(0xC0, 20, 20, 1);
                let scan = twice.len() - 10;
                twice.splice(scan..scan, second[20..33].iter().copied());
                twice
            },
        ];
        for bytes in cases {
            assert!(
                matches!(
                    probe(&bytes, ImageFormat::Jpeg),
                    Err(MediaError::Unreadable { .. })
                ),
                "{bytes:?}"
            );
        }
        // Every truncation of a good header.
        let header = jpeg_header(0xC0, 64, 64, 3);
        for end in 0..header.len() - 1 {
            assert!(probe(&header[..end], ImageFormat::Jpeg).is_err(), "{end}");
        }
    }

    #[test]
    fn a_jpeg_reaches_its_end_only_with_every_scan_whole() {
        let header = jpeg_header(0xC2, 16, 16, 1);
        let with = |tail: &[u8]| [header.as_slice(), tail].concat();
        // Entropy data with a stuffed 0xFF and a restart marker, then the end.
        let whole = with(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0xFF, 0xD9]);
        assert!(jpeg_reaches_end(&whole));
        // Anything after the end, such as appended HTML, doesn't matter.
        assert!(jpeg_reaches_end(&[whole.as_slice(), b"<html>"].concat()));
        // A second scan after a table segment.
        let mut second = vec![0x12, 0xFF, 0xC4, 0x00, 0x04, 0xFF, 0xD9];
        second.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 63, 0, 0x78, 0xFF, 0xD9]);
        assert!(jpeg_reaches_end(&with(&second)));
        // Cut anywhere, or missing its end marker, it doesn't.
        for end in header.len()..whole.len() {
            assert!(!jpeg_reaches_end(&whole[..end]), "cut at {end}");
        }
        // An end marker's bytes inside a segment between scans aren't the end.
        let hidden = with(&[0x12, 0xFF, 0xFE, 0x00, 0x06, b'x', 0xFF, 0xD9, b'y', 0x9A]);
        assert!(!jpeg_reaches_end(&hidden));
        // No scan at all.
        assert!(!jpeg_reaches_end(&[0xFF, 0xD8, 0xFF, 0xD9]));
    }

    #[test]
    fn png_dimensions_come_from_ihdr() {
        assert_eq!(size(&png_header(1, 1, 6), ImageFormat::Png), (1, 1, 1));
        assert_eq!(
            size(&png_header(100_000, 3, 2), ImageFormat::Png),
            (100_000, 3, 1)
        );
        for bytes in [
            png_header(0, 10, 6),
            png_header(10, 0, 6),
            png_header(1 << 31, 10, 6),
            png_header(10, 10, 5),
            b"\x89PNG\r\n\x1a\n\0\0\0\rIHDX\0\0\0\x01\0\0\0\x01\x08\x06\0\0\0".to_vec(),
        ] {
            assert!(probe(&bytes, ImageFormat::Png).is_err(), "{bytes:?}");
        }
        let header = png_header(64, 64, 6);
        for end in 0..header.len() - 4 {
            assert!(probe(&header[..end], ImageFormat::Png).is_err(), "{end}");
        }
    }

    #[test]
    fn webp_dimensions_come_from_each_kind_of_header() {
        // Lossy: a key frame, the start code, then 14-bit width and height.
        let lossy = webp(
            b"VP8 ",
            &[0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A, 0x80, 0x02, 0xE0, 0x01],
        );
        assert_eq!(size(&lossy, ImageFormat::WebP), (640, 480, 1));
        // Lossless: the signature, then width − 1 and height − 1 in 14 bits each.
        let bits: u32 = 639 | (479 << 14);
        let mut data = vec![0x2F];
        data.extend_from_slice(&bits.to_le_bytes());
        assert_eq!(
            size(&webp(b"VP8L", &data), ImageFormat::WebP),
            (640, 480, 1)
        );
        // Extended: a 24-bit canvas size, minus one.
        let extended = webp(b"VP8X", &[0x10, 0, 0, 0, 0xFF, 0xFF, 0xFF, 0x0F, 0, 0]);
        assert_eq!(size(&extended, ImageFormat::WebP), (16_777_216, 16, 1));

        for bytes in [
            webp(
                b"VP8 ",
                &[0x11, 0x02, 0x00, 0x9D, 0x01, 0x2A, 0x80, 0x02, 0xE0, 0x01],
            ),
            webp(
                b"VP8 ",
                &[0x10, 0x02, 0x00, 0x9D, 0x01, 0x2B, 0x80, 0x02, 0xE0, 0x01],
            ),
            webp(
                b"VP8 ",
                &[0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A, 0x00, 0x00, 0xE0, 0x01],
            ),
            webp(b"VP8L", &[0x2E, 0, 0, 0, 0]),
            webp(b"VP8L", &[0x2F, 0, 0, 0, 0xE0]),
            webp(b"ALPH", &[0; 10]),
        ] {
            assert!(probe(&bytes, ImageFormat::WebP).is_err(), "{bytes:?}");
        }
        for end in 0..lossy.len() {
            assert!(probe(&lossy[..end], ImageFormat::WebP).is_err(), "{end}");
        }
    }

    #[test]
    fn gif_canvas_covers_the_screen_and_every_frame() {
        let one = gif_blocks((10, 20), &[(0, 0, 10, 20)]);
        assert_eq!(size(&one, ImageFormat::Gif), (10, 20, 1));
        let three = gif_blocks((10, 10), &[(0, 0, 10, 10), (5, 5, 10, 10), (0, 0, 1, 1)]);
        assert_eq!(size(&three, ImageFormat::Gif), (15, 15, 3));
        // A zero-sized screen takes the frames' size, as browsers do.
        let no_screen = gif_blocks((0, 0), &[(0, 0, 7, 3)]);
        assert_eq!(size(&no_screen, ImageFormat::Gif), (7, 3, 1));
        // A missing trailer, and blocks after an unknown one, are ignored.
        let mut open = gif_blocks((4, 4), &[(0, 0, 4, 4), (0, 0, 4, 4)]);
        open.pop();
        assert_eq!(size(&open, ImageFormat::Gif), (4, 4, 2));
        let mut junk = gif_blocks((4, 4), &[(0, 0, 4, 4)]);
        junk.pop();
        junk.push(0x99);
        junk.extend_from_slice(&gif_blocks((4, 4), &[(0, 0, 99, 99)])[13..]);
        assert_eq!(size(&junk, ImageFormat::Gif), (4, 4, 1));
    }

    #[test]
    fn gifs_without_frames_are_unreadable() {
        for bytes in [
            b"GIF89a".to_vec(),
            gif_blocks((10, 10), &[]),
            gif_blocks((0, 0), &[(0, 0, 0, 0)]),
            b"GIF90a\x01\0\x01\0\0\0\0".to_vec(),
        ] {
            assert!(probe(&bytes, ImageFormat::Gif).is_err(), "{bytes:?}");
        }
    }

    #[test]
    fn gif_scans_tell_a_missing_trailer_from_a_cut_block() {
        let whole = gif_blocks((4, 4), &[(0, 0, 4, 4), (0, 0, 4, 4)]);
        assert!(!scan_gif(&whole, u32::MAX).unwrap().truncated);
        assert!(
            !scan_gif(&whole[..whole.len() - 1], u32::MAX)
                .unwrap()
                .truncated
        );
        for cut in [whole.len() - 2, whole.len() - 4, whole.len() - 12] {
            let scan = scan_gif(&whole[..cut], u32::MAX).unwrap();
            assert!(scan.truncated, "cut at {cut}");
        }
    }

    #[test]
    fn gif_frame_counts_can_stop_early() {
        let many = gif_blocks((1, 1), &[(0, 0, 1, 1); 50]);
        assert_eq!(scan_gif(&many, u32::MAX).unwrap().frames, 50);
        assert_eq!(scan_gif(&many, 10).unwrap().frames, 11);
    }

    #[test]
    fn memory_estimates_grow_with_the_image() {
        let small = probe(&jpeg_header(0xC0, 100, 100, 3), ImageFormat::Jpeg).unwrap();
        let large = probe(&jpeg_header(0xC0, 8000, 6000, 3), ImageFormat::Jpeg).unwrap();
        let progressive = probe(&jpeg_header(0xC2, 8000, 6000, 3), ImageFormat::Jpeg).unwrap();
        assert!(small.memory_estimate < large.memory_estimate);
        assert!(large.memory_estimate < progressive.memory_estimate);
        // The decoded pixels alone: 8000 × 6000 × 3 bytes.
        assert!(large.memory_estimate > 144_000_000);
    }

    #[test]
    fn random_bytes_never_panic() {
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let formats = [
            ImageFormat::Jpeg,
            ImageFormat::Png,
            ImageFormat::Gif,
            ImageFormat::WebP,
        ];
        let prefixes: [&[u8]; 4] = [
            &[0xFF, 0xD8],
            b"\x89PNG\r\n\x1a\n",
            b"GIF89a",
            b"RIFF\0\0\0\0WEBP",
        ];
        for round in 0..4000 {
            let len = (next(&mut state) % 64) as usize;
            let mut bytes = prefixes[round % 4].to_vec();
            bytes.extend((0..len).map(|_| next(&mut state) as u8));
            let _ = probe(&bytes, formats[round % 4]);
        }
    }

    /// xorshift64*: deterministic noise without a dependency.
    pub(crate) fn next(state: &mut u64) -> u64 {
        *state ^= *state >> 12;
        *state ^= *state << 25;
        *state ^= *state >> 27;
        state.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
}
