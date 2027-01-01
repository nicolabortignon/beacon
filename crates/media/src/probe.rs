//! Image headers: dimensions and frame counts without decoding any pixels.

use zune_jpeg::JpegDecoder;
use zune_jpeg::zune_core::bytestream::ZCursor;
use zune_jpeg::zune_core::options::DecoderOptions;

use crate::resize::fit;
use crate::{ImageFormat, MediaError, VariantName, icc};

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
    /// The fewest bytes of image data a file with this header can have: JPEG spends at least a
    /// bit on every block of every component, and deflate expands PNG data at most 1,032 times.
    /// A file with less is refused before a buffer is allocated for the image it claims.
    pub(crate) min_len: u64,
    /// The file's bytes of image data: a JPEG's scans, up to its end-of-image marker; a PNG's
    /// IDAT chunks; and the whole file for other formats.
    pub(crate) data_len: u64,
}

impl Dimensions {
    /// Pixels in one frame.
    pub fn pixels(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height)
    }
}

/// Reads an image's header: its dimensions and frame count, without decoding any pixels. For a
/// GIF that means walking its blocks, and for a PNG its chunks, which is quick and allocates
/// nothing. A PNG with far more image data than its pixels can need is refused.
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
/// it stay under two and a half times `full`. Sums saturate: a header can claim absurd sizes.
fn pipeline_estimate(width: u32, height: u32, channels: u64, decoding: u64) -> u64 {
    let (full_width, full_height) = fit(width, height, VariantName::Full.max_side());
    let source = (u64::from(width) * u64::from(height)).saturating_mul(channels);
    let full = u64::from(full_width) * u64::from(full_height) * channels;
    let resizing = if (full_width, full_height) == (width, height) {
        0
    } else {
        (u64::from(full_width) * u64::from(height)).max(u64::from(width) * u64::from(full_height))
            * channels
    };
    decoding
        .max(source.saturating_add(resizing).saturating_add(full))
        .max(5 * full / 2)
        .saturating_add(OVERHEAD)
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

/// Options for zune-jpeg, reading headers or decoding: frames of at most `max_width` ×
/// `max_height`, and no metadata larger than the largest ICC profile kept.
pub(crate) fn jpeg_options(max_width: u32, max_height: u32) -> DecoderOptions {
    DecoderOptions::default()
        .set_max_width(max_width as usize)
        .set_max_height(max_height as usize)
        .jpeg_set_max_metadata_size(icc::MAX_BYTES)
}

/// A JPEG's headers up to its first scan, as zune-jpeg reads them.
struct JpegHeader {
    width: u32,
    height: u32,
    progressive: bool,
    /// Whether decoding keeps every DCT coefficient of the image until the last scan, as it does
    /// for a progressive JPEG or one whose first scan lacks a component.
    buffers_coefficients: bool,
    /// Horizontal and vertical sampling factors of each component.
    sampling: Vec<(usize, usize)>,
    /// Bytes of entropy-coded data, from the first scan to the end-of-image marker or the end of
    /// the file.
    data_len: usize,
}

/// Reads a JPEG's headers with the decoder itself. Readers disagree on corner cases, such as
/// whether a restart marker before the first scan has a segment, so a frame found by any other
/// reader might not be the one that gets decoded.
fn read_jpeg_header(bytes: &[u8]) -> Result<JpegHeader, MediaError> {
    let bad = |reason: &str| MediaError::unreadable(format!("JPEG: {reason}"));
    // Any size a JPEG can describe: the limits are checked afterwards, to say why.
    let options = jpeg_options(u32::from(u16::MAX), u32::from(u16::MAX));
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    decoder.decode_headers().map_err(|e| bad(&e.to_string()))?;
    let info = decoder.info().ok_or_else(|| bad("no headers"))?;
    if info.sof.is_lossless() {
        // Nothing shows lossless JPEGs, and decoding them isn't budgeted for.
        return Err(bad("lossless JPEGs aren't supported"));
    }
    if info.width == 0 {
        return Err(bad("zero width"));
    }
    if info.height == 0 {
        // The height would come from a DNL marker after the first scan, too late to check it.
        return Err(bad("height set by a DNL marker"));
    }
    let buffers_coefficients = decoder
        .buffers_all_coefficients()
        .ok_or_else(|| bad("no headers"))?;
    let progressive = decoder.decoded_scans().is_some();
    let scan_start = decoder
        .inner_reader()
        .position()
        .ok()
        .and_then(|at| usize::try_from(at).ok())
        .ok_or_else(|| bad("no scan"))?;
    let layout = decoder
        .raw_output()
        .layout()
        .ok_or_else(|| bad("no component layout"))?;
    let sampling = layout
        .iter()
        .take(usize::from(info.components))
        .map(|plane| {
            (
                plane.horizontal_sampling_factor,
                plane.vertical_sampling_factor,
            )
        })
        .collect::<Vec<_>>();
    if sampling.is_empty()
        || sampling
            .iter()
            .any(|&(h, v)| !(1..=4).contains(&h) || !(1..=4).contains(&v))
    {
        return Err(bad("sampling factors out of range"));
    }
    let data_end = jpeg_scan_end(bytes, scan_start).unwrap_or(bytes.len());
    Ok(JpegHeader {
        width: u32::from(info.width),
        height: u32::from(info.height),
        progressive,
        buffers_coefficients,
        sampling,
        data_len: data_end.saturating_sub(scan_start),
    })
}

fn probe_jpeg(bytes: &[u8]) -> Result<Dimensions, MediaError> {
    let header = read_jpeg_header(bytes)?;
    let (width, height) = (header.width, header.height);
    let channels = if header.sampling.len() == 1 { 1 } else { 3 };
    let source = u64::from(width) * u64::from(height) * channels;
    let h_max = header.sampling.iter().map(|s| s.0).max().unwrap_or(1) as u32;
    let v_max = header.sampling.iter().map(|s| s.1).max().unwrap_or(1) as u32;
    let mcu_columns = u64::from(width.div_ceil(8 * h_max));
    let mcu_rows = u64::from(height.div_ceil(8 * v_max));
    let blocks: u64 = header
        .sampling
        .iter()
        .map(|&(h, v)| mcu_columns * h as u64 * mcu_rows * v as u64)
        .sum();
    // Kept coefficients: 64 of them per block, two bytes each, plus a byte of bookkeeping.
    let coefficients = if header.buffers_coefficients {
        blocks * 129
    } else {
        0
    };
    // A baseline JPEG missing its end marker is decoded again from a copy of the file.
    let retry = if header.progressive {
        0
    } else {
        bytes.len() as u64
    };
    Ok(Dimensions {
        width,
        height,
        frames: 1,
        memory_estimate: pipeline_estimate(width, height, channels, source + coefficients + retry),
        min_len: blocks / 8,
        data_len: header.data_len as u64,
    })
}

/// Where a JPEG's scans end: the offset of its end-of-image marker, found by walking from the
/// first scan's entropy-coded data at `scan_start`, or `None` if the file stops first.
/// Entropy-coded data can't contain a marker (a 0xFF byte there is followed by a stuffed 0x00 or
/// a restart marker), so walking from marker to marker finds where each scan ends; the segments
/// between progressive scans are skipped by their lengths.
pub(crate) fn jpeg_scan_end(bytes: &[u8], scan_start: usize) -> Option<usize> {
    let mut at = scan_start;
    loop {
        at += bytes.get(at..)?.iter().position(|&b| b == 0xFF)? + 1;
        match *bytes.get(at)? {
            // A stuffed zero, a restart marker, or a fill byte: still inside the scan.
            0x00 | 0xD0..=0xD7 => at += 1,
            0xFF => {}
            0xD9 => return Some(at - 1),
            _ => at += 1 + usize::from(be16(bytes, at + 1)?),
        }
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
    let decoding = (u64::from(width) * u64::from(height))
        .saturating_mul(channels)
        .saturating_add(2 << 20);
    let rows = filtered_len(width, height, u64::from(depth) * samples, bytes[28] == 1);
    let data_len = png_chunks(bytes)
        .filter(|chunk| chunk.kind == b"IDAT")
        .map(|chunk| chunk.data.len() as u64)
        .sum();
    // Deflate adds little to the rows (an eighth at most, with fixed codes), so twice them and a
    // megabyte is ample. Far more is a bomb of empty deflate blocks, which cost the decoder time
    // and draw nothing; it's refused here, so the server never reserves memory for it. Too little
    // data is refused later, after the limits: a header claiming a huge image has little, and is
    // refused as too large.
    if data_len > rows.saturating_mul(2).saturating_add(1 << 20) {
        return Err(MediaError::unreadable(format!(
            "{data_len} bytes of image data for a {width}×{height} PNG"
        )));
    }
    Ok(Dimensions {
        width,
        height,
        frames: 1,
        memory_estimate: pipeline_estimate(width, height, channels, decoding),
        min_len: rows / 1032,
        data_len,
    })
}

/// Bytes of filtered rows a PNG's image data inflates to: for each row, a filter byte and the
/// packed samples. An interlaced image has the rows of its seven passes instead, which come to a
/// little more.
fn filtered_len(width: u32, height: u32, bits_per_pixel: u64, interlaced: bool) -> u64 {
    let rows = |width: u64, height: u64| {
        if width == 0 {
            return 0;
        }
        height.saturating_mul((width * bits_per_pixel).div_ceil(8) + 1)
    };
    let (width, height) = (u64::from(width), u64::from(height));
    if !interlaced {
        return rows(width, height);
    }
    // Each Adam7 pass's first column and row, and its steps across and down.
    [
        (0, 0, 8, 8),
        (4, 0, 8, 8),
        (0, 4, 4, 8),
        (2, 0, 4, 4),
        (0, 2, 2, 4),
        (1, 0, 2, 2),
        (0, 1, 1, 2),
    ]
    .into_iter()
    .map(|(x, y, across, down)| {
        rows(
            width.saturating_sub(x).div_ceil(across),
            height.saturating_sub(y).div_ceil(down),
        )
    })
    .fold(0, u64::saturating_add)
}

/// A PNG chunk: its type, and its data as far as the file holds it.
pub(crate) struct PngChunk<'a> {
    pub(crate) kind: &'a [u8],
    pub(crate) data: &'a [u8],
}

/// A PNG's chunks after its signature, up to IEND or the end of the file, found by their headers
/// alone: nothing is checked, not even the CRCs, which the decoder does.
pub(crate) fn png_chunks(bytes: &[u8]) -> impl Iterator<Item = PngChunk<'_>> {
    let mut next = Some(8);
    std::iter::from_fn(move || {
        let at = next.take()?;
        let len = be32(bytes, at)? as usize;
        let kind = bytes.get(at + 4..at + 8)?;
        let start = at + 8;
        let end = start.saturating_add(len);
        if kind != b"IEND" && end < bytes.len() {
            // After the data, a CRC.
            next = Some(end + 4);
        }
        Some(PngChunk {
            kind,
            data: &bytes[start..end.min(bytes.len())],
        })
    })
}

fn probe_webp(bytes: &[u8]) -> Result<Dimensions, MediaError> {
    let bad = |reason: &str| MediaError::unreadable(format!("WebP header: {reason}"));
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WEBP") {
        return Err(bad("no RIFF WebP signature"));
    }
    let data = bytes.get(20..).unwrap_or_default();
    // Whether lossless data may be decoded: a lossless image, or alpha, or frames of either. And
    // the bytes of lossy data decoded, which the decoder holds while it decodes.
    let (width, height, animated, alpha, lossless, lossy_len) = match bytes.get(12..16) {
        Some(b"VP8 ") => {
            let chunk = riff_chunk(bytes, 12).ok_or_else(|| bad("too short"))?;
            let (width, height) = vp8_size(chunk.data)?;
            let len = check_lossy_len(chunk.data, (width, height))?;
            (width, height, false, false, false, len)
        }
        Some(b"VP8L") => {
            let header = data.get(..5).ok_or_else(|| bad("too short"))?;
            let bits = le32(header, 1).unwrap_or_default();
            if header[0] != 0x2F || bits >> 29 != 0 {
                return Err(bad("unknown lossless signature or version"));
            }
            (
                (bits & 0x3FFF) + 1,
                ((bits >> 14) & 0x3FFF) + 1,
                false,
                false,
                true,
                0,
            )
        }
        Some(b"VP8X") => {
            let header = data.get(..10).ok_or_else(|| bad("too short"))?;
            let width = le24(header, 4).unwrap_or_default() + 1;
            let height = le24(header, 7).unwrap_or_default() + 1;
            let animated = header[0] & 0x02 != 0;
            let alpha = header[0] & 0x10 != 0;
            let (lossy, len) = check_lossy_size(bytes, (width, height), animated)?;
            (
                width,
                height,
                animated,
                alpha,
                animated || alpha || !lossy,
                len,
            )
        }
        _ => return Err(bad("unknown first chunk")),
    };
    if width == 0 || height == 0 {
        return Err(bad("zero size"));
    }
    // RGBA output and the decoder's own buffers: a second RGBA image for a lossless image without
    // alpha, YUV planes for a lossy one and its data, and for its alpha a plane and, decoded
    // losslessly, another RGBA image; an animation's first frame also needs its canvas and the
    // frame's own buffers.
    let pixels = u64::from(width) * u64::from(height);
    let per_pixel = if animated {
        13
    } else if alpha {
        11
    } else {
        8
    };
    let decoding = (pixels * per_pixel)
        .saturating_add(if lossless { LOSSLESS_PREFIX_CODES } else { 0 })
        .saturating_add(lossy_len);
    Ok(Dimensions {
        width,
        height,
        frames: 1,
        memory_estimate: pipeline_estimate(width, height, 4, decoding),
        // Lossless WebP can describe a whole image of one colour in a few bytes.
        min_len: 0,
        data_len: bytes.len() as u64,
    })
}

/// Memory for the prefix codes of a lossless WebP stream at their worst: the 4,096 groups the
/// patched image-webp allows (vendor/image-webp/BEACON-PATCH.md), each with the largest tables
/// its decoder builds, measured at about 24 KiB.
const LOSSLESS_PREFIX_CODES: u64 = 4096 * (24 << 10);

/// The size in a VP8 key frame's header.
fn vp8_size(frame: &[u8]) -> Result<(u32, u32), MediaError> {
    let bad = |reason: &str| MediaError::unreadable(format!("WebP header: {reason}"));
    let frame = frame.get(..10).ok_or_else(|| bad("too short"))?;
    if frame[0] & 1 != 0 {
        return Err(bad("the first frame isn't a key frame"));
    }
    if frame[3..6] != [0x9D, 0x01, 0x2A] {
        return Err(bad("no VP8 start code"));
    }
    let width = le16(frame, 6).unwrap_or_default() & 0x3FFF;
    let height = le16(frame, 8).unwrap_or_default() & 0x3FFF;
    Ok((u32::from(width), u32::from(height)))
}

/// A chunk of a RIFF file: its name, its data as far as the file goes, and where the next chunk
/// starts by its declared size.
struct RiffChunk<'a> {
    name: &'a [u8],
    data: &'a [u8],
    next: usize,
}

fn riff_chunk(bytes: &[u8], at: usize) -> Option<RiffChunk<'_>> {
    let name = bytes.get(at..at.checked_add(4)?)?;
    let size = le32(bytes, at + 4)? as usize;
    let start = at + 8;
    let end = start.saturating_add(size);
    Some(RiffChunk {
        name,
        data: &bytes[start..end.min(bytes.len())],
        next: end.saturating_add(size & 1),
    })
}

/// Checks that the lossy bitstream an extended WebP decodes is the size the decoder expects: the
/// canvas, or in an animation the first frame. image-webp's VP8 decoder allocates for the size in
/// its own header and compares only afterwards; its lossless decoder compares first. The
/// bitstream is found as image-webp finds it: the first VP8 chunk among the top-level chunks, or
/// the first frame's first chunk, where whatever follows an ALPH chunk is read as VP8.
///
/// It tells whether a still is lossy (a top-level VP8 chunk, and no frames the decoder could
/// take another bitstream from), and the bytes of the lossy bitstream decoded, if any, which are
/// checked with [`check_lossy_len`].
fn check_lossy_size(
    bytes: &[u8],
    canvas: (u32, u32),
    animated: bool,
) -> Result<(bool, u64), MediaError> {
    let bad = |reason: String| MediaError::unreadable(format!("WebP: {reason}"));
    let check = |data: &[u8], expected: (u32, u32)| {
        let found = vp8_size(data)?;
        if found == expected {
            check_lossy_len(data, expected)
        } else {
            Err(bad(format!(
                "image data of {}×{} for a {}×{} image",
                found.0, found.1, expected.0, expected.1
            )))
        }
    };

    // The top-level chunks after VP8X, as far as the RIFF size says, or the file goes.
    let vp8x_size = le32(bytes, 16).unwrap_or_default() as usize;
    let mut at = 20_usize.saturating_add(vp8x_size.saturating_add(vp8x_size & 1));
    let riff_size = le32(bytes, 4).unwrap_or_default() as usize;
    let end = at.saturating_add(riff_size.saturating_sub(12));
    let (mut lossy, mut frame) = (None, None);
    while at < end {
        let Some(chunk) = riff_chunk(bytes, at) else {
            break;
        };
        match chunk.name {
            b"VP8 " if lossy.is_none() => lossy = Some(chunk.data),
            b"ANMF" if frame.is_none() => frame = Some(at + 8),
            _ => {}
        }
        at = chunk.next;
    }
    if !animated {
        return match lossy {
            Some(data) => Ok((frame.is_none(), check(data, canvas)?)),
            None => Ok((false, 0)),
        };
    }
    // An animation without frames is refused by the decoder.
    let Some(frame) = frame else {
        return Ok((false, 0));
    };
    let (Some(width), Some(height)) = (le24(bytes, frame + 6), le24(bytes, frame + 9)) else {
        return Err(bad("animation frame too short".to_owned()));
    };
    let Some(first) = riff_chunk(bytes, frame + 16) else {
        return Err(bad("animation frame without image data".to_owned()));
    };
    let lossy = match first.name {
        b"VP8L" => return Ok((false, 0)),
        b"ALPH" => riff_chunk(bytes, first.next).map_or(&[][..], |after| after.data),
        _ => first.data,
    };
    Ok((false, check(lossy, (width + 1, height + 1))?))
}

/// The bytes of `data`, a lossy bitstream for an image of `size`, which the decoder holds while it
/// decodes. More than 4 bytes a pixel and a megabyte is far beyond what an encoder writes (noise at
/// the highest quality takes under 3) and refused: the rest could only be padding, costing memory
/// and drawing nothing.
fn check_lossy_len(data: &[u8], (width, height): (u32, u32)) -> Result<u64, MediaError> {
    let len = data.len() as u64;
    let limit = (u64::from(width) * u64::from(height))
        .saturating_mul(4)
        .saturating_add(1 << 20);
    if len > limit {
        return Err(MediaError::unreadable(format!(
            "WebP: {len} bytes of lossy data for a {width}×{height} image"
        )));
    }
    Ok(len)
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
    /// The loop count of the first looping extension, wherever it is (0 loops forever). Without
    /// one, the GIF plays once.
    pub repeat: Option<u16>,
}

/// Most bytes a rebuilt animation may take: twice the original, and a megabyte. Encoding the same
/// frames again comes out within a few per cent of the original's size; only a file made to
/// compress far better than that, such as one whose LZW stream keeps reusing a full dictionary,
/// could grow past this, and it's refused.
pub(crate) fn rebuilt_capacity(input_len: usize) -> usize {
    input_len.saturating_mul(2).saturating_add(1 << 20)
}

impl GifScan {
    pub(crate) fn dimensions(self, input_len: usize) -> Dimensions {
        let canvas = u64::from(self.width) * u64::from(self.height);
        if self.frames == 1 {
            // A still: an RGBA canvas, decoded from a byte of indices a pixel, made into every
            // variant.
            return Dimensions {
                width: self.width,
                height: self.height,
                frames: 1,
                memory_estimate: pipeline_estimate(self.width, self.height, 4, 5 * canvas),
                min_len: 0,
                data_len: input_len as u64,
            };
        }
        // Rebuilding holds one frame's indices and the new file, which may take up to its
        // capacity; the first-frame still is an RGBA canvas, made into `large` and `thumb`.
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
            memory_estimate: 5 * canvas
                + rebuilt_capacity(input_len) as u64
                + resizing
                + 4 * large
                + OVERHEAD,
            min_len: 0,
            data_len: input_len as u64,
        }
    }
}

/// Walks a GIF's blocks, counting frames and growing the canvas to cover them, without decoding
/// anything. Extensions are skipped by their sub-blocks whatever their label, as browsers skip
/// them. It stops once it has counted more than `stop_after` frames, at the trailer, at a block of
/// an unknown kind (which ends the GIF for browsers too), or at the end of the data, noting
/// whether that cut a block short.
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
    let mut repeat = None;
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
            0x21 => {
                repeat = repeat.or_else(|| loop_count(bytes, at));
                match skip_sub_blocks(bytes, at + 1) {
                    Some(next) => at = next,
                    None => {
                        truncated = true;
                        break;
                    }
                }
            }
            // The trailer, or a block of an unknown kind.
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
        repeat,
    })
}

/// The loop count of a looping extension whose label is at `at`: an application extension named
/// NETSCAPE2.0 whose next sub-block is 1 and a 16-bit count, as the gif crate reads it.
fn loop_count(bytes: &[u8], at: usize) -> Option<u16> {
    match bytes.get(at..at.checked_add(17)?)? {
        [0xFF, 11, name @ .., 3, 1, low, high] if name == b"NETSCAPE2.0" => {
            Some(u16::from_le_bytes([*low, *high]))
        }
        _ => None,
    }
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
    fn only_huffman_coded_dct_jpegs_are_read() {
        // Baseline, extended sequential and progressive.
        for sof in [0xC0, 0xC1, 0xC2] {
            assert_eq!(
                size(&jpeg_header(sof, 64, 48, 3), ImageFormat::Jpeg),
                (64, 48, 1)
            );
        }
        // Lossless, hierarchical and arithmetic-coded frames.
        for sof in [0xC3, 0xC5, 0xC9, 0xCA, 0xCB] {
            assert!(
                matches!(
                    probe(&jpeg_header(sof, 64, 48, 3), ImageFormat::Jpeg),
                    Err(MediaError::Unreadable { .. })
                ),
                "{sof:#04X}"
            );
        }
    }

    #[test]
    fn a_jpeg_scan_ends_only_at_the_end_marker() {
        let header = jpeg_header(0xC2, 16, 16, 1);
        let start = header.len();
        let with = |tail: &[u8]| [header.as_slice(), tail].concat();
        // Entropy data with a stuffed 0xFF and a restart marker, then the end.
        let whole = with(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0xFF, 0xD9]);
        assert_eq!(jpeg_scan_end(&whole, start), Some(whole.len() - 2));
        // Anything after the end, such as appended HTML, doesn't matter.
        let html = [whole.as_slice(), b"<html>"].concat();
        assert_eq!(jpeg_scan_end(&html, start), Some(whole.len() - 2));
        // A second scan after a table segment.
        let mut second = vec![0x12, 0xFF, 0xC4, 0x00, 0x04, 0xFF, 0xD9];
        second.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 63, 0, 0x78, 0xFF, 0xD9]);
        let two_scans = with(&second);
        assert_eq!(jpeg_scan_end(&two_scans, start), Some(two_scans.len() - 2));
        // Cut anywhere, or missing its end marker, it doesn't end.
        for end in start..whole.len() {
            assert_eq!(jpeg_scan_end(&whole[..end], start), None, "cut at {end}");
        }
        // An end marker's bytes inside a segment between scans aren't the end.
        let hidden = with(&[0x12, 0xFF, 0xFE, 0x00, 0x06, b'x', 0xFF, 0xD9, b'y', 0x9A]);
        assert_eq!(jpeg_scan_end(&hidden, start), None);
    }

    #[test]
    fn jpeg_image_data_is_counted_in_the_scans() {
        let header = jpeg_header(0xC0, 16, 16, 1);
        let whole = [header.as_slice(), &[0x12, 0x34, 0xFF, 0xD9]].concat();
        let data_len = |bytes: &[u8]| probe(bytes, ImageFormat::Jpeg).unwrap().data_len;
        assert_eq!(data_len(&whole), 2);
        // Not what follows the end marker, nor metadata before the frame.
        assert_eq!(data_len(&[whole.as_slice(), &[0; 1000]].concat()), 2);
        let mut with_comment = whole.clone();
        let comment = [&[0xFF, 0xFE, 0x03, 0xEA][..], &[b'x'; 1000]].concat();
        with_comment.splice(2..2, comment);
        assert_eq!(data_len(&with_comment), 2);
        // A file cut short counts to its end.
        assert_eq!(data_len(&whole[..whole.len() - 2]), 2);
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

    /// A PNG chunk, with a CRC of zeros (it isn't checked when probing).
    fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        [&(data.len() as u32).to_be_bytes()[..], kind, data, &[0; 4]].concat()
    }

    #[test]
    fn png_image_data_is_the_idat_chunks_up_to_iend() {
        let data_len = |bytes: &[u8]| probe(bytes, ImageFormat::Png).unwrap().data_len;
        let bytes = [
            png_header(4, 4, 0),
            png_chunk(b"tEXt", &[b'x'; 1000]),
            png_chunk(b"IDAT", &[0; 10]),
            png_chunk(b"IDAT", &[0; 20]),
            png_chunk(b"IEND", &[]),
            png_chunk(b"IDAT", &[0; 99]),
        ]
        .concat();
        assert_eq!(data_len(&bytes), 30);
        // A file cut short counts what it holds.
        let cut = [png_header(4, 4, 0), png_chunk(b"IDAT", &[0; 100])].concat();
        assert_eq!(data_len(&cut[..cut.len() - 54]), 50);
        assert_eq!(data_len(&png_header(4, 4, 0)), 0);
    }

    #[test]
    fn png_image_data_far_beyond_what_the_rows_need_is_refused() {
        let with_data = |width: u32, interlaced: bool, len: usize| {
            let mut header = png_header(width, 8, 0);
            header[28] = u8::from(interlaced);
            [header, png_chunk(b"IDAT", &vec![0; len])].concat()
        };
        // Eight rows of 8 grey pixels and their filter bytes are 72 bytes; twice that and a
        // megabyte is allowed. Interlaced, the rows of the seven passes are 79 bytes.
        assert!(probe(&with_data(8, false, (1 << 20) + 144), ImageFormat::Png).is_ok());
        assert!(matches!(
            probe(&with_data(8, false, (1 << 20) + 145), ImageFormat::Png),
            Err(MediaError::Unreadable { .. })
        ));
        assert!(probe(&with_data(8, true, (1 << 20) + 158), ImageFormat::Png).is_ok());
        assert!(probe(&with_data(8, true, (1 << 20) + 159), ImageFormat::Png).is_err());
    }

    #[test]
    fn png_rows_are_counted_as_the_decoder_inflates_them() {
        // A filter byte, then the samples packed into whole bytes.
        assert_eq!(filtered_len(8, 8, 8, false), 8 * 9);
        assert_eq!(filtered_len(3, 2, 1, false), 2 * 2);
        assert_eq!(filtered_len(5, 3, 48, false), 3 * 31);
        // Interlaced: the rows of each Adam7 pass, with none for an empty one.
        assert_eq!(filtered_len(8, 8, 8, true), 2 + 2 + 3 + 6 + 10 + 20 + 36);
        assert_eq!(filtered_len(1, 1, 8, true), 2);
        assert_eq!(filtered_len(1, 3, 8, true), 3 * 2);
        // The largest header the probe reads, at 64 bits a pixel, doesn't overflow.
        assert_eq!(
            filtered_len(i32::MAX as u32, i32::MAX as u32, 64, true),
            u64::MAX
        );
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
    fn extended_webp_lossy_data_must_be_the_size_of_its_canvas_or_first_frame() {
        let chunk = |name: &[u8; 4], data: &[u8]| {
            let mut out = name.to_vec();
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(data);
            if data.len() % 2 == 1 {
                out.push(0);
            }
            out
        };
        let file = |chunks: &[Vec<u8>]| {
            let body = chunks.concat();
            let mut out = b"RIFF".to_vec();
            out.extend_from_slice(&(4 + body.len() as u32).to_le_bytes());
            out.extend_from_slice(b"WEBP");
            out.extend_from_slice(&body);
            out
        };
        let size_minus_one = |width: u32, height: u32| {
            [
                &(width - 1).to_le_bytes()[..3],
                &(height - 1).to_le_bytes()[..3],
            ]
            .concat()
        };
        let vp8x = |flags: u8, width: u32, height: u32| {
            chunk(
                b"VP8X",
                &[&[flags, 0, 0, 0][..], &size_minus_one(width, height)].concat(),
            )
        };
        let vp8 = |width: u16, height: u16| {
            let mut data = vec![0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A];
            data.extend_from_slice(&width.to_le_bytes());
            data.extend_from_slice(&height.to_le_bytes());
            chunk(b"VP8 ", &data)
        };
        let frame = |width: u32, height: u32, chunks: &[Vec<u8>]| {
            let mut data = vec![0; 6];
            data.extend_from_slice(&size_minus_one(width, height));
            data.extend_from_slice(&[100, 0, 0, 0]);
            data.extend_from_slice(&chunks.concat());
            chunk(b"ANMF", &data)
        };
        let (icc, alpha, anim) = (
            chunk(b"ICCP", &[0; 5]),
            chunk(b"ALPH", &[0, 0]),
            chunk(b"ANIM", &[0; 6]),
        );

        // Read: the lossy data is the size of the canvas, or of the first frame; later frames
        // aren't decoded.
        for bytes in [
            file(&[vp8x(0x20, 640, 480), icc.clone(), vp8(640, 480)]),
            file(&[vp8x(0x10, 640, 480), alpha.clone(), vp8(640, 480)]),
            file(&[
                vp8x(0x02, 640, 480),
                anim.clone(),
                frame(320, 240, &[vp8(320, 240)]),
                frame(640, 480, &[vp8(1, 1)]),
            ]),
            file(&[
                vp8x(0x12, 640, 480),
                anim.clone(),
                frame(320, 240, &[alpha.clone(), vp8(320, 240)]),
            ]),
        ] {
            assert_eq!(size(&bytes, ImageFormat::WebP), (640, 480, 1), "{bytes:?}");
        }
        // Refused: it's another size, whatever a later chunk says.
        for bytes in [
            file(&[vp8x(0, 640, 480), vp8(641, 480), vp8(640, 480)]),
            file(&[
                vp8x(0x02, 640, 480),
                anim.clone(),
                frame(320, 240, &[vp8(640, 480)]),
            ]),
            file(&[
                vp8x(0x12, 640, 480),
                anim.clone(),
                frame(320, 240, &[alpha.clone(), vp8(320, 241)]),
            ]),
        ] {
            assert!(
                matches!(
                    probe(&bytes, ImageFormat::WebP),
                    Err(MediaError::Unreadable { .. })
                ),
                "{bytes:?}"
            );
        }
    }

    #[test]
    fn lossy_webps_with_alpha_or_frames_are_budgeted_for_every_buffer() {
        // A lossy image with alpha holds its RGBA output, YUV planes, and the alpha decoded as a
        // second RGBA image and as a plane: 11 bytes a pixel at least; an animation, 13.
        let chunk = |name: &[u8; 4], data: &[u8]| {
            [&name[..], &(data.len() as u32).to_le_bytes(), data].concat()
        };
        let side: u32 = 8000;
        let size = [
            &(side - 1).to_le_bytes()[..3],
            &(side - 1).to_le_bytes()[..3],
        ]
        .concat();
        let vp8 = |width: u32| {
            let mut data = vec![0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A];
            data.extend_from_slice(&(width as u16).to_le_bytes());
            data.extend_from_slice(&(width as u16).to_le_bytes());
            chunk(b"VP8 ", &data)
        };
        let riff = |chunks: &[Vec<u8>]| {
            let body = chunks.concat();
            [
                &b"RIFF"[..],
                &(4 + body.len() as u32).to_le_bytes(),
                b"WEBP",
                &body,
            ]
            .concat()
        };
        let alpha = riff(&[
            chunk(b"VP8X", &[&[0x10, 0, 0, 0][..], &size].concat()),
            chunk(b"ALPH", &[0, 0]),
            vp8(side),
        ]);
        let frame = chunk(
            b"ANMF",
            &[&[0; 6][..], &size, &[100, 0, 0, 0], &vp8(side)].concat(),
        );
        let animated = riff(&[
            chunk(b"VP8X", &[&[0x02, 0, 0, 0][..], &size].concat()),
            chunk(b"ANIM", &[0; 6]),
            frame,
        ]);
        let pixels = u64::from(side * side);
        for (bytes, per_pixel) in [(alpha, 11), (animated, 13)] {
            let estimate = probe(&bytes, ImageFormat::WebP).unwrap().memory_estimate;
            assert!(
                estimate >= per_pixel * pixels,
                "{estimate} for {per_pixel} a pixel"
            );
        }
    }

    #[test]
    fn lossy_webp_data_is_budgeted_once_and_bounded_by_its_pixels() {
        let chunk = |name: &[u8; 4], data: &[u8]| {
            let mut out = name.to_vec();
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(data);
            if data.len() % 2 == 1 {
                out.push(0);
            }
            out
        };
        let file = |chunks: &[Vec<u8>]| {
            let body = chunks.concat();
            let mut out = b"RIFF".to_vec();
            out.extend_from_slice(&(4 + body.len() as u32).to_le_bytes());
            out.extend_from_slice(b"WEBP");
            out.extend_from_slice(&body);
            out
        };
        let size_minus_one = |width: u32, height: u32| {
            [
                &(width - 1).to_le_bytes()[..3],
                &(height - 1).to_le_bytes()[..3],
            ]
            .concat()
        };
        // A VP8 chunk of `len` bytes for a `side` × `side` key frame.
        let vp8 = |side: u16, len: usize| {
            let mut data = vec![0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A];
            data.extend_from_slice(&side.to_le_bytes());
            data.extend_from_slice(&side.to_le_bytes());
            data.resize(len, 0);
            chunk(b"VP8 ", &data)
        };
        // Every way a WebP holds the lossy data the decoder reads: a plain or extended still,
        // one with alpha, and an animation's first frame, on a canvas of `canvas` a side.
        let kinds = |canvas: u32, side: u16, len: usize| {
            let frame = [
                &[0; 6][..],
                &size_minus_one(side.into(), side.into()),
                &[100, 0, 0, 0],
                &vp8(side, len),
            ]
            .concat();
            let vp8x = |flags: u8| {
                chunk(
                    b"VP8X",
                    &[&[flags, 0, 0, 0][..], &size_minus_one(canvas, canvas)].concat(),
                )
            };
            [
                file(&[vp8(side, len)]),
                file(&[vp8x(0), vp8(side, len)]),
                file(&[vp8x(0x10), chunk(b"ALPH", &[0, 0]), vp8(side, len)]),
                file(&[vp8x(0x02), chunk(b"ANIM", &[0; 6]), chunk(b"ANMF", &frame)]),
            ]
        };
        // The decoder holds that data once, so the estimate counts it once.
        let estimate = |bytes: &[u8]| probe(bytes, ImageFormat::WebP).unwrap().memory_estimate;
        let more = 8 << 20;
        for (small, large) in kinds(8000, 8000, 100)
            .iter()
            .zip(kinds(8000, 8000, 100 + more))
        {
            assert_eq!(estimate(&large) - estimate(small), more as u64);
        }
        // More than 4 bytes a pixel and a megabyte is far beyond what an encoder writes (noise at
        // the highest quality takes under 3), and refused.
        let limit = 4 * 64 * 64 + (1 << 20);
        for bytes in kinds(64, 64, limit) {
            assert!(probe(&bytes, ImageFormat::WebP).is_ok());
        }
        // An animation's limit is its first frame's, the one decoded, whatever the canvas.
        let mut over = kinds(64, 64, limit + 1).to_vec();
        over.push(kinds(640, 64, limit + 1)[3].clone());
        for bytes in over {
            assert!(
                matches!(
                    probe(&bytes, ImageFormat::WebP),
                    Err(MediaError::Unreadable { .. })
                ),
                "{}",
                bytes.len()
            );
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
    fn a_single_frame_gif_is_budgeted_like_a_still_with_transparency() {
        // One frame becomes a still: an RGBA canvas, through the same pipeline as an RGBA PNG.
        for (width, height) in [(5000, 5000), (8000, 8000), (16_000, 1000)] {
            let single = probe(
                &gif_blocks((width, height), &[(0, 0, width, height)]),
                ImageFormat::Gif,
            )
            .unwrap();
            let still = probe(
                &png_header(width.into(), height.into(), 6),
                ImageFormat::Png,
            )
            .unwrap();
            assert!(
                single.memory_estimate >= still.memory_estimate,
                "{width}×{height}: {} < {}",
                single.memory_estimate,
                still.memory_estimate
            );
        }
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
