//! Fixtures made in code, so no third-party image is ever committed, and helpers to inspect what
//! the pipeline produced.
#![allow(dead_code)] // Each test binary uses a different subset.

use std::io::Cursor;

/// Strings planted in metadata. None may appear in anything the pipeline produces.
pub const SECRETS: &[&[u8]] = &[
    b"BEACON-EXIF-SECRET",
    b"BEACON-GPS-SECRET",
    b"BEACON-XMP-SECRET",
    b"BEACON-IPTC-SECRET",
    b"BEACON-COMMENT-SECRET",
    b"BEACON-TEXT-SECRET",
    b"BEACON-HTML-SECRET",
    // Signatures of the metadata blocks themselves.
    b"Exif\0\0",
    b"http://ns.adobe.com/xap/1.0/",
    b"Photoshop 3.0",
    b"XMP DataXMP",
    b"<x:xmpmeta",
    b"<html",
];

/// The marker in every test ICC profile's description.
pub const ICC_MARKER: &[u8] = b"BEACON-TEST-ICC-PROFILE";

/// Panics if any secret appears in `bytes`.
pub fn assert_no_secrets(bytes: &[u8], what: &str) {
    for secret in SECRETS {
        assert!(
            !contains(bytes, secret),
            "{what} still contains {:?}",
            String::from_utf8_lossy(secret)
        );
    }
}

pub fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

/// A photo-like pattern: smooth gradients with some texture, so encoders have real work to do
/// and orientation mistakes show. Each quadrant has its own dominant colour.
pub fn pattern(width: u32, height: u32, channels: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(width as usize * height as usize * channels);
    let mut noise = 0x2545_F491_u32;
    for y in 0..height {
        for x in 0..width {
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let grain = (noise % 24) as i32 - 12;
            let right = x >= width / 2;
            let bottom = y >= height / 2;
            let base = match (right, bottom) {
                (false, false) => [220, 40, 40],
                (true, false) => [40, 200, 40],
                (false, true) => [40, 40, 220],
                (true, true) => [230, 230, 60],
            };
            let shade = ((x * 60 / width.max(1)) + (y * 60 / height.max(1))) as i32 - 60;
            for channel in base.iter().take(channels.min(3)) {
                out.push((channel + shade + grain).clamp(0, 255) as u8);
            }
            if channels == 4 {
                // Fully opaque on the left, a soft gradient to transparent on the right.
                let alpha = if right {
                    255 - (x - width / 2) * 255 / (width - width / 2).max(1)
                } else {
                    255
                };
                out.push(alpha as u8);
            }
        }
    }
    out
}

/// EXIF as a TIFF structure (little endian, without the `Exif\0\0` prefix): an orientation, an
/// image description and a GPS block with a latitude and a processing method.
pub fn exif_tiff(orientation: u16) -> Vec<u8> {
    let description = b"BEACON-EXIF-SECRET\0";
    let method = b"ASCII\0\0\0BEACON-GPS-SECRET";
    // Layout: header (8), IFD0 with 3 entries (2 + 36 + 4 = 42), GPS IFD with 4 entries
    // (2 + 48 + 4 = 54), then the data the entries point at.
    let ifd0 = 8_u32;
    let gps = ifd0 + 42;
    let data = gps + 54;
    let description_at = data;
    let latitude_at = description_at + description.len() as u32;
    let method_at = latitude_at + 24;

    let mut out = b"II*\0".to_vec();
    out.extend_from_slice(&ifd0.to_le_bytes());
    let entry = |out: &mut Vec<u8>, tag: u16, kind: u16, count: u32, value: [u8; 4]| {
        out.extend_from_slice(&tag.to_le_bytes());
        out.extend_from_slice(&kind.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&value);
    };
    // IFD0
    out.extend_from_slice(&3_u16.to_le_bytes());
    entry(
        &mut out,
        0x010E,
        2,
        description.len() as u32,
        description_at.to_le_bytes(),
    );
    let [o0, o1] = orientation.to_le_bytes();
    entry(&mut out, 0x0112, 3, 1, [o0, o1, 0, 0]);
    entry(&mut out, 0x8825, 4, 1, gps.to_le_bytes());
    out.extend_from_slice(&0_u32.to_le_bytes());
    // GPS IFD
    out.extend_from_slice(&4_u16.to_le_bytes());
    entry(&mut out, 0x0000, 1, 4, [2, 2, 0, 0]);
    entry(&mut out, 0x0001, 2, 2, [b'N', 0, 0, 0]);
    entry(&mut out, 0x0002, 5, 3, latitude_at.to_le_bytes());
    entry(
        &mut out,
        0x001B,
        7,
        method.len() as u32,
        method_at.to_le_bytes(),
    );
    out.extend_from_slice(&0_u32.to_le_bytes());
    assert_eq!(out.len() as u32, data);
    // Data
    out.extend_from_slice(description);
    for (numerator, denominator) in [(51_u32, 1_u32), (30, 1), (2664, 100)] {
        out.extend_from_slice(&numerator.to_le_bytes());
        out.extend_from_slice(&denominator.to_le_bytes());
    }
    out.extend_from_slice(method);
    out
}

/// An XMP packet.
pub fn xmp_packet() -> Vec<u8> {
    b"<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:Description exif:GPSLatitude=\"51,30.44N\" \
      dc:creator=\"BEACON-XMP-SECRET\"/></x:xmpmeta>"
        .to_vec()
}

/// An ICC profile header and tag table: enough for the pipeline to accept it. `colour_space` is
/// `RGB ` or `GRAY`.
pub fn icc_profile(colour_space: &[u8; 4]) -> Vec<u8> {
    let mut description = b"desc\0\0\0\0".to_vec();
    description.extend_from_slice(&(ICC_MARKER.len() as u32 + 1).to_be_bytes());
    description.extend_from_slice(ICC_MARKER);
    description.push(0);
    description.resize(description.len() + 79, 0);
    let size = 128 + 4 + 12 + description.len() as u32;

    let mut out = Vec::new();
    out.extend_from_slice(&size.to_be_bytes());
    out.extend_from_slice(b"none");
    out.extend_from_slice(&[0x02, 0x10, 0, 0]);
    out.extend_from_slice(b"mntr");
    out.extend_from_slice(colour_space);
    out.extend_from_slice(b"XYZ ");
    out.extend_from_slice(&[0; 12]);
    out.extend_from_slice(b"acsp");
    out.resize(128, 0);
    out.extend_from_slice(&1_u32.to_be_bytes());
    out.extend_from_slice(b"desc");
    out.extend_from_slice(&(128_u32 + 4 + 12).to_be_bytes());
    out.extend_from_slice(&(description.len() as u32).to_be_bytes());
    out.extend_from_slice(&description);
    assert_eq!(out.len() as u32, size);
    out
}

/// What to put in a test JPEG besides its pixels.
#[derive(Clone, Default)]
pub struct JpegExtras {
    pub orientation: Option<u16>,
    pub icc: Option<Vec<u8>>,
    pub xmp: bool,
    pub iptc: bool,
    pub comment: bool,
    pub progressive: bool,
    pub grayscale: bool,
}

impl JpegExtras {
    /// Everything a phone might write: orientation, GPS, XMP, IPTC, a comment and an ICC profile.
    pub fn everything(orientation: u16) -> Self {
        Self {
            orientation: Some(orientation),
            icc: Some(icc_profile(b"RGB ")),
            xmp: true,
            iptc: true,
            comment: true,
            ..Self::default()
        }
    }
}

/// A JPEG of [`pattern`] with the given metadata.
pub fn jpeg(width: u16, height: u16, extras: &JpegExtras) -> Vec<u8> {
    let pixels = pattern(u32::from(width), u32::from(height), 3);
    let pixels = if extras.grayscale {
        pixels.as_chunks::<3>().0.iter().map(|p| p[1]).collect()
    } else {
        pixels
    };
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, 92);
    if extras.progressive {
        encoder.set_progressive(true);
    }
    if let Some(orientation) = extras.orientation {
        encoder.add_exif_metadata(&exif_tiff(orientation)).unwrap();
    }
    if extras.xmp {
        let mut segment = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
        segment.extend_from_slice(&xmp_packet());
        encoder.add_app_segment(1, segment).unwrap();
    }
    if extras.iptc {
        let mut segment = b"Photoshop 3.0\08BIM\x04\x04\0\0\0\0\0\x1c".to_vec();
        segment.extend_from_slice(b"\x1c\x02\x78\0\x12BEACON-IPTC-SECRET");
        encoder.add_app_segment(13, segment).unwrap();
    }
    if let Some(icc) = &extras.icc {
        encoder.add_icc_profile(icc).unwrap();
    }
    let color = if extras.grayscale {
        jpeg_encoder::ColorType::Luma
    } else {
        jpeg_encoder::ColorType::Rgb
    };
    encoder.encode(&pixels, width, height, color).unwrap();
    if extras.comment {
        let text = b"BEACON-COMMENT-SECRET";
        let mut segment = vec![0xFF, 0xFE];
        segment.extend_from_slice(&(text.len() as u16 + 2).to_be_bytes());
        segment.extend_from_slice(text);
        out.splice(2..2, segment);
    }
    out
}

/// What to put in a test PNG besides its pixels.
#[derive(Clone, Default)]
pub struct PngExtras {
    pub icc: Option<Vec<u8>>,
    pub exif: Option<Vec<u8>>,
    pub text: bool,
}

/// A PNG of `pixels` (`channels` 1 to 4, 8 bits each).
pub fn png(width: u32, height: u32, channels: usize, pixels: &[u8], extras: &PngExtras) -> Vec<u8> {
    let mut info = png::Info::with_size(width, height);
    info.color_type = match channels {
        1 => png::ColorType::Grayscale,
        2 => png::ColorType::GrayscaleAlpha,
        3 => png::ColorType::Rgb,
        _ => png::ColorType::Rgba,
    };
    info.bit_depth = png::BitDepth::Eight;
    info.icc_profile = extras.icc.clone().map(Into::into);
    info.exif_metadata = extras.exif.clone().map(Into::into);
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::with_info(&mut out, info).unwrap();
        if extras.text {
            encoder
                .add_text_chunk("Comment".into(), "BEACON-TEXT-SECRET".into())
                .unwrap();
            encoder
                .add_ztxt_chunk("Description".into(), "BEACON-TEXT-SECRET".into())
                .unwrap();
            encoder
                .add_itxt_chunk(
                    "XML:com.adobe.xmp".into(),
                    String::from_utf8(xmp_packet()).unwrap(),
                )
                .unwrap();
        }
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(pixels).unwrap();
        writer.finish().unwrap();
    }
    out
}

/// A palette PNG of `indices` into `palette` (RGB triples), with a tRNS chunk of alpha values for
/// the first entries when given.
pub fn png_palette(
    width: u32,
    height: u32,
    palette: &[u8],
    transparency: Option<&[u8]>,
    indices: &[u8],
) -> Vec<u8> {
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Indexed;
    info.bit_depth = png::BitDepth::Eight;
    info.palette = Some(palette.to_vec().into());
    info.trns = transparency.map(|alpha| alpha.to_vec().into());
    let mut out = Vec::new();
    {
        let encoder = png::Encoder::with_info(&mut out, info).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(indices).unwrap();
        writer.finish().unwrap();
    }
    out
}

/// A lossless WebP of `pixels` (RGB or RGBA), with EXIF, XMP and an ICC profile when asked.
pub fn webp(
    width: u32,
    height: u32,
    channels: usize,
    pixels: &[u8],
    exif: Option<Vec<u8>>,
    icc: Option<Vec<u8>>,
) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = image_webp::WebPEncoder::new(&mut out);
    let metadata = exif.is_some();
    if let Some(exif) = exif {
        encoder.set_exif_metadata(exif);
    }
    if metadata {
        encoder.set_xmp_metadata(xmp_packet());
    }
    if let Some(icc) = icc {
        encoder.set_icc_profile(icc);
    }
    let color = if channels == 4 {
        image_webp::ColorType::Rgba8
    } else {
        image_webp::ColorType::Rgb8
    };
    encoder.encode(pixels, width, height, color).unwrap();
    out
}

/// One frame of a test GIF.
#[derive(Clone)]
pub struct GifFrame {
    pub left: u16,
    pub top: u16,
    pub width: u16,
    pub height: u16,
    pub delay: u16,
    pub dispose: gif::DisposalMethod,
    pub transparent: Option<u8>,
    /// Palette indices, one per pixel.
    pub indices: Vec<u8>,
    pub palette: Option<Vec<u8>>,
}

impl GifFrame {
    /// A whole-canvas frame filled with stripes of indices starting at `first`.
    pub fn stripes(width: u16, height: u16, first: u8, delay: u16) -> Self {
        let indices = (0..u32::from(width) * u32::from(height))
            .map(|i| first.wrapping_add((i % u32::from(width) / 4) as u8) % 4)
            .collect();
        Self {
            left: 0,
            top: 0,
            width,
            height,
            delay,
            dispose: gif::DisposalMethod::Keep,
            transparent: None,
            indices,
            palette: None,
        }
    }
}

/// The global palette of test GIFs: red, green, blue and white.
pub const GIF_PALETTE: [u8; 12] = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];

/// An animated GIF with a comment, a plain text block and an XMP application extension before
/// its frames, and another comment between them.
pub fn gif(
    width: u16,
    height: u16,
    frames: &[GifFrame],
    repeat: Option<gif::Repeat>,
    metadata: bool,
) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = gif::Encoder::new(&mut out, width, height, &GIF_PALETTE).unwrap();
        if let Some(repeat) = repeat {
            encoder.set_repeat(repeat).unwrap();
        }
        if metadata {
            encoder
                .write_raw_extension(gif::Extension::Comment.into(), &[b"BEACON-COMMENT-SECRET"])
                .unwrap();
            let mut xmp = xmp_packet();
            // XMP's "magic trailer", as Adobe writes it.
            xmp.push(1);
            xmp.extend((0..=255_u8).rev());
            xmp.push(0);
            encoder
                .write_raw_extension(gif::Extension::Application.into(), &[b"XMP DataXMP", &xmp])
                .unwrap();
            let mut text = vec![0_u8; 12];
            text.extend_from_slice(b"BEACON-TEXT-SECRET");
            encoder
                .write_raw_extension(gif::Extension::Text.into(), &[&text])
                .unwrap();
        }
        for (i, frame) in frames.iter().enumerate() {
            if metadata && i == 1 {
                encoder
                    .write_raw_extension(
                        gif::Extension::Comment.into(),
                        &[b"BEACON-HTML-SECRET <html>"],
                    )
                    .unwrap();
            }
            let out = gif::Frame {
                left: frame.left,
                top: frame.top,
                width: frame.width,
                height: frame.height,
                delay: frame.delay,
                dispose: frame.dispose,
                transparent: frame.transparent,
                palette: frame.palette.clone(),
                buffer: frame.indices.as_slice().into(),
                ..gif::Frame::default()
            };
            encoder.write_frame(&out).unwrap();
        }
    }
    out
}

/// Where each block of a GIF ends (after the header and global colour table, each extension and
/// each image), with the number of whole frames before that point, so tests know which cuts
/// leave whole blocks.
pub fn gif_block_ends(bytes: &[u8]) -> Vec<(usize, u32)> {
    let table = |flags: u8| {
        if flags & 0x80 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        }
    };
    let sub_blocks = |mut at: usize| {
        while bytes[at] != 0 {
            at += 1 + bytes[at] as usize;
        }
        at + 1
    };
    let mut at = 13 + table(bytes[10]);
    let mut frames = 0;
    let mut ends = vec![(at, frames)];
    while at < bytes.len() && bytes[at] != 0x3B {
        at = match bytes[at] {
            0x21 => sub_blocks(at + 2),
            0x2C => {
                frames += 1;
                sub_blocks(at + 10 + table(bytes[at + 9]) + 1)
            }
            other => panic!("unexpected block {other:#04X}"),
        };
        ends.push((at, frames));
    }
    ends
}

/// The extensions of a well-formed GIF, in order: each one's label and first sub-block (for an
/// application extension, its name).
pub fn gif_extensions(bytes: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let starts = gif_block_ends(bytes);
    starts
        .iter()
        .filter(|&&(at, _)| bytes.get(at) == Some(&0x21))
        .map(|&(at, _)| {
            let len = bytes[at + 2] as usize;
            (bytes[at + 1], bytes[at + 3..at + 3 + len].to_vec())
        })
        .collect()
}

/// A decoded frame of a GIF the pipeline produced.
#[derive(Debug, PartialEq, Eq)]
pub struct DecodedGifFrame {
    pub left: u16,
    pub top: u16,
    pub width: u16,
    pub height: u16,
    pub delay: u16,
    pub dispose: gif::DisposalMethod,
    pub transparent: Option<u8>,
    pub indices: Vec<u8>,
}

/// Decodes a GIF's screen size, repeat count and frames.
pub fn decode_gif(bytes: &[u8]) -> ((u16, u16), gif::Repeat, Vec<DecodedGifFrame>) {
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::Indexed);
    let mut decoder = options.read_info(bytes).unwrap();
    let screen = (decoder.width(), decoder.height());
    let mut frames = Vec::new();
    while let Some(frame) = decoder.read_next_frame().unwrap() {
        frames.push(DecodedGifFrame {
            left: frame.left,
            top: frame.top,
            width: frame.width,
            height: frame.height,
            delay: frame.delay,
            dispose: frame.dispose,
            transparent: frame.transparent,
            indices: frame.buffer.to_vec(),
        });
    }
    (screen, decoder.repeat(), frames)
}

/// A decoded variant: its size, channels, pixels and ICC profile.
pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub channels: usize,
    pub pixels: Vec<u8>,
    pub icc: Option<Vec<u8>>,
}

impl Decoded {
    /// The pixel at (x, y), as RGBA.
    pub fn rgba(&self, x: u32, y: u32) -> [u8; 4] {
        let at = (y as usize * self.width as usize + x as usize) * self.channels;
        let p = &self.pixels[at..at + self.channels];
        match self.channels {
            1 => [p[0], p[0], p[0], 255],
            2 => [p[0], p[0], p[0], p[1]],
            3 => [p[0], p[1], p[2], 255],
            _ => [p[0], p[1], p[2], p[3]],
        }
    }
}

/// Decodes a JPEG, WebP or PNG variant.
pub fn decode(bytes: &[u8]) -> Decoded {
    if bytes.starts_with(b"RIFF") {
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(bytes)).unwrap();
        let (width, height) = decoder.dimensions();
        let channels = if decoder.has_alpha() { 4 } else { 3 };
        let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
        decoder.read_image(&mut pixels).unwrap();
        return Decoded {
            width,
            height,
            channels,
            pixels,
            icc: decoder.icc_profile().unwrap(),
        };
    }
    if bytes.starts_with(&[0xFF, 0xD8]) {
        let mut decoder =
            zune_jpeg::JpegDecoder::new(zune_jpeg::zune_core::bytestream::ZCursor::new(bytes));
        decoder.decode_headers().unwrap();
        let colorspace = decoder.input_colorspace().unwrap();
        let channels = if colorspace == zune_jpeg::zune_core::colorspace::ColorSpace::Luma {
            1
        } else {
            3
        };
        decoder.set_options(decoder.options().jpeg_set_out_colorspace(if channels == 1 {
            zune_jpeg::zune_core::colorspace::ColorSpace::Luma
        } else {
            zune_jpeg::zune_core::colorspace::ColorSpace::RGB
        }));
        let pixels = decoder.decode().unwrap();
        let (width, height) = decoder.dimensions().unwrap();
        Decoded {
            width: width as u32,
            height: height as u32,
            channels,
            pixels,
            icc: decoder.icc_profile(),
        }
    } else {
        let decoder = png::Decoder::new(Cursor::new(bytes));
        let mut reader = decoder.read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut pixels).unwrap();
        pixels.truncate(info.buffer_size());
        Decoded {
            width: info.width,
            height: info.height,
            channels: info.color_type.samples(),
            pixels,
            icc: reader.info().icc_profile.as_ref().map(|p| p.to_vec()),
        }
    }
}

/// The chunk types of a PNG, in order.
pub fn png_chunks(bytes: &[u8]) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut at = 8;
    while at + 8 <= bytes.len() {
        let length = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        chunks.push(String::from_utf8_lossy(&bytes[at + 4..at + 8]).into_owned());
        at += 12 + length;
    }
    chunks
}

/// The chunk types of a WebP, in order.
pub fn webp_chunks(bytes: &[u8]) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let length = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        chunks.push(String::from_utf8_lossy(&bytes[at..at + 4]).into_owned());
        at += 8 + length + length % 2;
    }
    chunks
}

/// The markers of a JPEG's segments before its first scan, such as `0xE0` for APP0.
pub fn jpeg_markers(bytes: &[u8]) -> Vec<u8> {
    let mut markers = Vec::new();
    let mut at = 2;
    while at + 4 <= bytes.len() && bytes[at] == 0xFF {
        let marker = bytes[at + 1];
        markers.push(marker);
        if marker == 0xDA {
            break;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        at += 2 + length;
    }
    markers
}

/// Bytes after a JPEG's end-of-image marker.
pub fn after_jpeg_end(bytes: &[u8]) -> &[u8] {
    let end = bytes
        .windows(2)
        .rposition(|w| w == [0xFF, 0xD9])
        .expect("an end of image marker");
    &bytes[end + 2..]
}

/// xorshift64*: deterministic noise without a dependency.
pub fn next(state: &mut u64) -> u64 {
    *state ^= *state >> 12;
    *state ^= *state << 25;
    *state ^= *state >> 27;
    state.wrapping_mul(0x2545_F491_4F6C_DD1D)
}
