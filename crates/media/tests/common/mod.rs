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
    // What a display's ICC profile says about the display.
    b"BEACON-TEST-ICC-PROFILE",
    b"BEACON-ICC-COPYRIGHT",
    b"BEACON-ICC-MAKER",
    b"BEACON-ICC-MODEL",
    b"BEACON-ICC-SERIAL",
    b"BEACON-ICC-PRIVATE",
    // Text hidden in an ICC colour tag, after its value.
    b"BEACON-ICC-PADDING",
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

/// The text after the white point's value in every test ICC profile, within the tag's size.
pub const ICC_PADDING: &[u8] = b"BEACON-ICC-PADDING";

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

/// The colour tags of the test ICC profiles.
pub const ICC_COLOUR_TAGS: &[&[u8; 4]] = &[
    b"rXYZ", b"gXYZ", b"bXYZ", b"rTRC", b"gTRC", b"bTRC", b"kTRC", b"wtpt", b"chad",
];

/// A display profile like a Mac's. Its colour tags (primaries, a tone curve shared by the three
/// channels, the white point and chromatic adaptation; for grey, one curve and the white point)
/// sit among tags that identify the display: a description and copyright, its maker's and
/// model's names, Apple's model tag with a serial number, video card calibration and a private
/// tag. The white point's tag also takes in text after its value, as a crafted profile's might.
/// The header names the maker, model and creator, with a creation date and a profile ID.
/// `colour_space` is `RGB ` or `GRAY`.
pub fn icc_profile(colour_space: &[u8; 4]) -> Vec<u8> {
    let typed = |kind: &[u8; 4], body: &[u8]| [&kind[..], &[0; 4], body].concat();
    let text = |value: &[u8]| {
        let mut body = (value.len() as u32 + 1).to_be_bytes().to_vec();
        body.extend_from_slice(value);
        body.push(0);
        body.resize(body.len() + 78, 0);
        typed(b"desc", &body)
    };
    let xyz = |values: [i32; 3]| {
        let body: Vec<u8> = values.iter().flat_map(|v| v.to_be_bytes()).collect();
        typed(b"XYZ ", &body)
    };
    let curve = typed(b"curv", &[0, 0, 0, 1, 0x02, 0x33]);
    let white = [xyz([0xF6D6, 0x1_0000, 0xD32D]), ICC_PADDING.to_vec()].concat();
    let colour: Vec<(&[u8; 4], Vec<u8>)> = if colour_space == b"GRAY" {
        vec![(b"kTRC", curve), (b"wtpt", white)]
    } else {
        let adaptation: Vec<u8> = [
            0x1_0C44, 0x5E2, -0x2D3, 0x7C6, 0xF88F, -0x1F6, -0x30C, 0x9E3, 0xC06D,
        ]
        .iter()
        .flat_map(|v: &i32| v.to_be_bytes())
        .collect();
        vec![
            (b"rXYZ", xyz([0x6FA2, 0x38F5, 0x0390])),
            (b"gXYZ", xyz([0x6299, 0xB785, 0x18DA])),
            (b"bXYZ", xyz([0x24A0, 0x0F84, 0xB6CF])),
            (b"rTRC", curve.clone()),
            (b"gTRC", curve.clone()),
            (b"bTRC", curve),
            (b"wtpt", white),
            (b"chad", typed(b"sf32", &adaptation)),
        ]
    };
    let mut tags: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"desc", text(ICC_MARKER)),
        (b"cprt", typed(b"text", b"BEACON-ICC-COPYRIGHT\0")),
        (b"dmnd", text(b"BEACON-ICC-MAKER")),
        (b"dmdd", text(b"BEACON-ICC-MODEL")),
        (b"mmod", typed(b"mmod", b"BEACON-ICC-SERIAL 0123456789")),
        (b"vcgt", typed(b"vcgt", &[0, 0, 0, 1, 0, 3, 0, 1, 0, 8])),
        (b"ZZZZ", b"BEACON-ICC-PRIVATE".to_vec()),
    ];
    tags.splice(2..2, colour);

    let mut out = vec![0; 128];
    out[4..8].copy_from_slice(b"appl");
    out[8..12].copy_from_slice(&[0x02, 0x10, 0, 0]);
    out[12..16].copy_from_slice(b"mntr");
    out[16..20].copy_from_slice(colour_space);
    out[20..24].copy_from_slice(b"XYZ ");
    out[24..36].copy_from_slice(&[0x07, 0xE8, 0, 5, 0, 6, 0, 7, 0, 8, 0, 9]);
    out[36..40].copy_from_slice(b"acsp");
    out[40..44].copy_from_slice(b"APPL");
    out[48..52].copy_from_slice(b"APPL");
    out[52..56].copy_from_slice(b"BCN1");
    out[56..64].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
    out[68..80].copy_from_slice(&[0, 0, 0xF6, 0xD6, 0, 1, 0, 0, 0, 0, 0xD3, 0x2D]);
    out[80..84].copy_from_slice(b"appl");
    out[84..100].copy_from_slice(&[0xAB; 16]);
    out.extend_from_slice(&(tags.len() as u32).to_be_bytes());
    let table = out.len();
    out.resize(table + 12 * tags.len(), 0);
    let mut stored: Vec<(Vec<u8>, usize)> = Vec::new();
    for (i, (signature, data)) in tags.iter().enumerate() {
        let at = match stored.iter().find(|(d, _)| d == data) {
            Some(&(_, at)) => at,
            None => {
                let at = out.len();
                out.extend_from_slice(data);
                out.resize(out.len().next_multiple_of(4), 0);
                stored.push((data.clone(), at));
                at
            }
        };
        let entry = table + 12 * i;
        out[entry..entry + 4].copy_from_slice(*signature);
        out[entry + 4..entry + 8].copy_from_slice(&(at as u32).to_be_bytes());
        out[entry + 8..entry + 12].copy_from_slice(&(data.len() as u32).to_be_bytes());
    }
    let len = out.len() as u32;
    out[0..4].copy_from_slice(&len.to_be_bytes());
    out
}

/// An ICC profile's tags, in order: signature and data.
pub fn icc_tags(profile: &[u8]) -> Vec<([u8; 4], Vec<u8>)> {
    let be32 = |at: usize| u32::from_be_bytes(profile[at..at + 4].try_into().unwrap()) as usize;
    (0..be32(128))
        .map(|i| {
            let entry = 132 + 12 * i;
            let (offset, size) = (be32(entry + 4), be32(entry + 8));
            let signature = profile[entry..entry + 4].try_into().unwrap();
            (signature, profile[offset..offset + size].to_vec())
        })
        .collect()
}

/// Panics unless `kept` is `original` rebuilt: the same colour tags, byte for byte but for the
/// text after the white point's value, a generic description and copyright, no other tag, and
/// nothing left in the header about where it came from.
pub fn assert_sanitised(kept: &[u8], original: &[u8]) {
    let colour = |profile: &[u8]| {
        icc_tags(profile)
            .into_iter()
            .filter(|(signature, _)| ICC_COLOUR_TAGS.contains(&signature))
            .collect::<Vec<_>>()
    };
    let mut expected = colour(original);
    for (_, data) in &mut expected {
        if let Some(value) = data.strip_suffix(ICC_PADDING) {
            *data = value.to_vec();
        }
    }
    assert_eq!(colour(kept), expected);
    let tags = icc_tags(kept);
    assert_eq!(&tags[0].0, b"desc");
    assert!(contains(&tags[0].1, b"Beacon colour profile"));
    assert_eq!(&tags[1].0, b"cprt");
    assert!(contains(&tags[1].1, b"No copyright, use freely"));
    assert_eq!(
        tags.len(),
        colour(kept).len() + 2,
        "only colour tags, the description and the copyright"
    );
    for range in [4..8, 24..36, 40..44, 48..64, 80..128] {
        assert!(
            kept[range.clone()].iter().all(|&b| b == 0),
            "header bytes {range:?}"
        );
    }
    assert_no_secrets(kept, "the ICC profile");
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

/// Bits as deflate packs them, from the lowest bit of each byte: fields lowest bit first, and
/// Huffman codes highest bit first.
#[derive(Default)]
struct DeflateBits {
    out: Vec<u8>,
    byte: u8,
    len: u32,
}

impl DeflateBits {
    fn field(&mut self, value: u32, len: u32) {
        for i in 0..len {
            self.bit(value >> i & 1);
        }
    }

    fn code(&mut self, code: u32, len: u32) {
        for i in (0..len).rev() {
            self.bit(code >> i & 1);
        }
    }

    fn bit(&mut self, bit: u32) {
        self.byte |= (bit as u8) << self.len;
        self.len += 1;
        if self.len == 8 {
            self.out.push(self.byte);
            (self.byte, self.len) = (0, 0);
        }
    }
}

/// Eight empty deflate blocks with Huffman codes of their own, the slowest data to inflate: each
/// defines codes for one literal and the end of the block, then ends. Eight fill 94 whole bytes,
/// so any number of copies can open a zlib stream (see [`zlib`]).
pub fn empty_deflate_blocks() -> Vec<u8> {
    let mut bits = DeflateBits::default();
    for _ in 0..8 {
        // Not the last block, dynamic codes: 257 literal and length codes, 1 distance code, and
        // code lengths for 18 of the code length symbols.
        bits.field(0, 1);
        bits.field(2, 2);
        bits.field(0, 5);
        bits.field(0, 5);
        bits.field(14, 4);
        // In the order deflate lists them: 1 bit for 18 (a run of zeros), 2 for 0 and 1.
        for symbol in [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1] {
            let len = match symbol {
                18 => 1,
                0 | 1 => 2,
                _ => 0,
            };
            bits.field(len, 3);
        }
        // With codes 0 for 18, 10 for 0 and 11 for 1: literal 0 gets a 1-bit code, the 255
        // literals after it none, the end of the block 1 bit, and there are no distances.
        bits.code(0b11, 2);
        bits.code(0, 1);
        bits.field(138 - 11, 7);
        bits.code(0, 1);
        bits.field(117 - 11, 7);
        bits.code(0b11, 2);
        bits.code(0b10, 2);
        // The block itself: the end of the block, coded 1.
        bits.code(1, 1);
    }
    assert_eq!(bits.len, 0, "whole bytes");
    bits.out
}

/// A zlib stream that opens with `blocks` (whole bytes of deflate blocks, none the last), then
/// holds `data` in stored blocks.
pub fn zlib(blocks: &[u8], data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    out.extend_from_slice(blocks);
    let pieces: Vec<&[u8]> = data.chunks(0xFFFF).collect();
    for (i, piece) in pieces.iter().enumerate() {
        out.push(u8::from(i + 1 == pieces.len()));
        let len = piece.len() as u16;
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(piece);
    }
    let (mut a, mut b) = (1_u32, 0_u32);
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    out.extend_from_slice(&(b << 16 | a).to_be_bytes());
    out
}

/// A greyscale PNG of [`pattern`] whose image data opens with `blocks` (see [`zlib`]), with an
/// iCCP chunk holding `iccp` when given.
pub fn png_opening_with(width: u32, height: u32, blocks: &[u8], iccp: Option<&[u8]>) -> Vec<u8> {
    let rows: Vec<u8> = pattern(width, height, 1)
        .chunks(width as usize)
        .flat_map(|row| [&[0][..], row].concat())
        .collect();
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Grayscale;
    info.bit_depth = png::BitDepth::Eight;
    let mut out = Vec::new();
    let mut writer = png::Encoder::with_info(&mut out, info)
        .unwrap()
        .write_header()
        .unwrap();
    if let Some(iccp) = iccp {
        writer.write_chunk(png::chunk::iCCP, iccp).unwrap();
    }
    writer
        .write_chunk(png::chunk::IDAT, &zlib(blocks, &rows))
        .unwrap();
    writer.finish().unwrap();
    out
}

/// A GIF of one pixel whose image data opens with `clears` clear codes (a multiple of 8), which
/// the decoder reads one by one and which draw nothing.
pub fn gif_of_clear_codes(clears: usize) -> Vec<u8> {
    // With a minimum code size of 2, codes take 3 bits and the clear code is 4, so eight fill
    // three bytes; then colour 0 and the end code, 5.
    let mut data = [0x24, 0x49, 0x92].repeat(clears / 8);
    data.push(0x28);
    let mut out = b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xFF\xFF\xFF".to_vec();
    out.extend_from_slice(&[0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2]);
    for block in data.chunks(255) {
        out.push(block.len() as u8);
        out.extend_from_slice(block);
    }
    out.extend_from_slice(&[0, 0x3B]);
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

/// Bits for WebP's lossless format, which packs them least significant first.
#[derive(Default)]
pub struct Bits {
    bytes: Vec<u8>,
    pending: u64,
    count: u32,
}

impl Bits {
    pub fn put(&mut self, value: u32, count: u32) {
        self.pending |= u64::from(value) << self.count;
        self.count += count;
        while self.count >= 8 {
            self.bytes.push(self.pending as u8);
            self.pending >>= 8;
            self.count -= 8;
        }
    }

    /// Writes `symbol`'s codeword from `codes`, most significant bit first.
    pub fn code(&mut self, codes: &[(u32, u32)], symbol: usize) {
        let (codeword, length) = codes[symbol];
        assert!(length > 0, "symbol {symbol} has no code");
        for bit in (0..length).rev() {
            self.put((codeword >> bit) & 1, 1);
        }
    }

    /// Appends everything written to `other`.
    pub fn append(&mut self, other: &Bits) {
        for &byte in &other.bytes {
            self.put(u32::from(byte), 8);
        }
        if other.count > 0 {
            self.put(other.pending as u32, other.count);
        }
    }

    pub fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.bytes.push(self.pending as u8);
        }
        self.bytes
    }
}

/// Canonical prefix codes for `lengths`: each symbol's codeword and length.
pub fn canonical_codes(lengths: &[u8]) -> Vec<(u32, u32)> {
    let mut count = [0_u32; 16];
    for &length in lengths.iter().filter(|&&l| l > 0) {
        count[usize::from(length)] += 1;
    }
    let mut next = [0_u32; 16];
    let mut code = 0;
    for length in 1..16 {
        code = (code + count[length - 1]) << 1;
        next[length] = code;
    }
    lengths
        .iter()
        .map(|&length| {
            if length == 0 {
                return (0, 0);
            }
            let codeword = next[usize::from(length)];
            next[usize::from(length)] += 1;
            (codeword, u32::from(length))
        })
        .collect()
}

/// Writes a prefix code of one symbol, which takes no bits to read.
pub fn simple_code(bits: &mut Bits, symbol: u16) {
    bits.put(1, 1);
    bits.put(0, 1);
    if symbol < 2 {
        bits.put(0, 1);
        bits.put(u32::from(symbol), 1);
    } else {
        bits.put(1, 1);
        bits.put(u32::from(symbol), 8);
    }
}

/// Writes a prefix code of `lengths`, runs written as repeats, and returns its codewords.
pub fn normal_code(bits: &mut Bits, lengths: &[u8]) -> Vec<(u32, u32)> {
    // The code for the lengths: all 19 symbols (lengths 0 to 15, and the repeats 16 to 18), 13
    // with codes of 4 bits and 6 with codes of 5.
    let length_code_lengths: [u8; 19] = std::array::from_fn(|s| if s < 13 { 4 } else { 5 });
    let length_codes = canonical_codes(&length_code_lengths);
    bits.put(0, 1);
    bits.put(19 - 4, 4);
    for symbol in [
        17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ] {
        bits.put(u32::from(length_code_lengths[symbol]), 3);
    }
    // Every symbol's length follows.
    bits.put(0, 1);
    let mut previous = 8;
    let mut i = 0;
    while i < lengths.len() {
        let value = lengths[i];
        let run = lengths[i..]
            .iter()
            .take(138)
            .take_while(|&&l| l == value)
            .count();
        if value == 0 && run >= 11 {
            let n = run.min(138);
            bits.code(&length_codes, 18);
            bits.put((n - 11) as u32, 7);
            i += n;
        } else if value == 0 && run >= 3 {
            let n = run.min(10);
            bits.code(&length_codes, 17);
            bits.put((n - 3) as u32, 3);
            i += n;
        } else if value != 0 && value == previous && run >= 3 {
            let n = run.min(6);
            bits.code(&length_codes, 16);
            bits.put((n - 3) as u32, 2);
            i += n;
        } else {
            bits.code(&length_codes, usize::from(value));
            if value != 0 {
                previous = value;
            }
            i += 1;
        }
    }
    canonical_codes(lengths)
}

/// Code lengths for an alphabet of `size` that make image-webp build its largest decoding
/// tables: codes up to 15 bits, so the primary table has 2^10 entries, and as many 15-bit codes
/// as fit, which fill secondary tables. Each of `j` 10-bit prefixes holds 32 codes of 15 bits;
/// the rest of the code space takes one shorter code per set bit of 1024 − `j`.
pub fn largest_tables(size: usize) -> Vec<u8> {
    let j = (0..1024)
        .rev()
        .find(|&j: &usize| 32 * j + (1024 - j).count_ones() as usize <= size)
        .unwrap();
    let mut lengths: Vec<u8> = if j == 0 {
        // No room for long codes: still a 10-bit code, for the full primary table.
        (1..=10).chain([10]).collect()
    } else {
        (0..10)
            .rev()
            .filter(|bit| (1024 - j) & (1 << bit) != 0)
            .map(|bit| 10 - bit as u8)
            .collect()
    };
    lengths.extend(std::iter::repeat_n(15, 32 * j));
    lengths.resize(size, 0);
    lengths
}

/// A lossless bitstream without its 5-byte header (as an ALPH chunk holds it) for a `width` ×
/// `height` image whose one block of prefix codes uses group `group`, so a decoder reads
/// `group + 1` groups: with the largest tables (and a colour cache of 2^11 entries, whose symbols
/// lengthen the green alphabet), or of one-symbol codes.
pub fn lossless_groups(width: u16, height: u16, group: u16, largest: bool) -> Vec<u8> {
    let mut bits = Bits::default();
    // No transforms; the colour cache.
    bits.put(0, 1);
    if largest {
        bits.put(1, 1);
        bits.put(11, 4);
    } else {
        bits.put(0, 1);
    }
    // Prefix codes by blocks of 4 × 4, in an entropy image of one pixel per block: no colour
    // cache and one-symbol codes, giving every pixel `group` in its red and green.
    assert!(width <= 4 && height <= 4, "one block");
    bits.put(1, 1);
    bits.put(0, 3);
    bits.put(0, 1);
    for symbol in [group & 0xFF, group >> 8, 0, 0, 0] {
        simple_code(&mut bits, symbol);
    }
    // The groups, all alike: green with lengths and cache symbols, red, blue, alpha and distance.
    let green = if largest { 256 + 24 + 2048 } else { 280 };
    let mut one_group = Bits::default();
    let mut codes = Vec::new();
    for size in [green, 256, 256, 256, 40] {
        if largest {
            codes.push(normal_code(&mut one_group, &largest_tables(size)));
        } else {
            simple_code(&mut one_group, 0);
        }
    }
    for _ in 0..=group {
        bits.append(&one_group);
    }
    // The pixels: symbol 0 of green, red, blue and alpha.
    if largest {
        for _ in 0..usize::from(width) * usize::from(height) {
            for codes in &codes[..4] {
                bits.code(codes, 0);
            }
        }
    }
    bits.finish()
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
