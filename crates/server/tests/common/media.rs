//! Uploading and fetching media in tests: multipart bodies, and small files of each kind.

use axum::http::StatusCode;
use serde_json::Value;

use super::accounts::{Call, TestApp};
use super::groups::{Person, answer};

/// The boundary of test multipart bodies.
pub const BOUNDARY: &str = "beacon-test-7MA4YWxkTrZu0gW";

/// A small PDF.
pub const PDF: &[u8] =
    b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
/// An SVG with a script in it.
pub const SVG: &[u8] =
    b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(document.cookie)</script></svg>";
/// An HTML page with a script in it.
pub const HTML: &[u8] =
    b"<!doctype html><html><body><script>alert(document.cookie)</script></body></html>";

/// Planted in a photo's location, in its EXIF and its XMP: nothing served may contain it.
pub const GPS_SECRET: &[u8] = b"BEACON-GPS-SECRET";

/// A phone photo in miniature: a `width` × `height` JPEG whose EXIF has `orientation` and a GPS
/// block, and whose XMP has a position. Both locations hold [`GPS_SECRET`].
pub fn phone_photo(width: u16, height: u16, orientation: u16) -> Vec<u8> {
    let (w, h) = (u32::from(width), u32::from(height));
    let pixels: Vec<u8> = (0..w * h)
        .flat_map(|i| {
            let (x, y) = (i % w, i / w);
            let shade = |n: u32, of: u32| u8::try_from(n * 255 / of).unwrap();
            [shade(x, w), shade(y, h), 128]
        })
        .collect();
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, 90);
    encoder.add_exif_metadata(&exif(orientation)).unwrap();
    let mut xmp = b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\
        <rdf:Description exif:GPSLatitude=\"51,30.44N\" exif:GPSProcessingMethod=\""
        .to_vec();
    xmp.extend_from_slice(GPS_SECRET);
    xmp.extend_from_slice(b"\"/></x:xmpmeta>");
    encoder.add_app_segment(1, xmp).unwrap();
    encoder
        .encode(&pixels, width, height, jpeg_encoder::ColorType::Rgb)
        .unwrap();
    out
}

/// EXIF as TIFF (little endian, without the `Exif\0\0` prefix): IFD0 with the orientation and a
/// pointer to a GPS IFD, whose processing method holds [`GPS_SECRET`].
fn exif(orientation: u16) -> Vec<u8> {
    let entry = |out: &mut Vec<u8>, tag: u16, kind: u16, count: u32, value: u32| {
        out.extend_from_slice(&tag.to_le_bytes());
        out.extend_from_slice(&kind.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&value.to_le_bytes());
    };
    let method = [b"ASCII\0\0\0".as_slice(), GPS_SECRET].concat();
    // The header (8 bytes), IFD0 with two entries (2 + 24 + 4), the GPS IFD with one (2 + 12 + 4).
    let gps_ifd: u32 = 8 + 30;
    let method_at = gps_ifd + 18;
    let mut tiff = b"II*\0".to_vec();
    tiff.extend_from_slice(&8_u32.to_le_bytes());
    tiff.extend_from_slice(&2_u16.to_le_bytes());
    entry(&mut tiff, 0x0112, 3, 1, u32::from(orientation));
    entry(&mut tiff, 0x8825, 4, 1, gps_ifd);
    tiff.extend_from_slice(&0_u32.to_le_bytes());
    tiff.extend_from_slice(&1_u16.to_le_bytes());
    entry(
        &mut tiff,
        0x001B,
        7,
        u32::try_from(method.len()).unwrap(),
        method_at,
    );
    tiff.extend_from_slice(&0_u32.to_le_bytes());
    assert_eq!(tiff.len(), method_at as usize);
    tiff.extend_from_slice(&method);
    tiff
}

/// A JPEG whose header says it's `width` × `height`: tiny to send, refused from its header.
pub fn claims_to_be(width: u16, height: u16) -> Vec<u8> {
    let mut jpeg = phone_photo(16, 16, 1);
    // Walk the segments to the frame header, whose height and width follow its length and
    // precision.
    let mut at = 2;
    loop {
        assert_eq!(jpeg[at], 0xFF, "a JPEG marker at {at}");
        if matches!(jpeg[at + 1], 0xC0 | 0xC2) {
            break;
        }
        at += 2 + usize::from(u16::from_be_bytes([jpeg[at + 2], jpeg[at + 3]]));
    }
    jpeg[at + 5..at + 7].copy_from_slice(&height.to_be_bytes());
    jpeg[at + 7..at + 9].copy_from_slice(&width.to_be_bytes());
    jpeg
}

/// A WebP that's only its extended header: a `width` × `height` canvas with transparency, and no
/// image data. Tiny to send, it's judged from its header; decoding it would find nothing to read.
pub fn transparent_webp_header(width: u32, height: u32) -> Vec<u8> {
    let mut vp8x = vec![0x10, 0, 0, 0]; // The flags: transparency.
    vp8x.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
    vp8x.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    let mut webp = b"RIFF".to_vec();
    webp.extend_from_slice(&u32::try_from(12 + vp8x.len()).unwrap().to_le_bytes());
    webp.extend_from_slice(b"WEBPVP8X");
    webp.extend_from_slice(&u32::try_from(vp8x.len()).unwrap().to_le_bytes());
    webp.extend_from_slice(&vp8x);
    webp
}

/// A GIF of two 8 × 8 frames, red then blue, that loops forever.
pub fn animation() -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = gif::Encoder::new(&mut out, 8, 8, &[0xFF, 0, 0, 0, 0, 0xFF]).unwrap();
        encoder.set_repeat(gif::Repeat::Infinite).unwrap();
        for colour in [0, 1] {
            let frame = gif::Frame {
                width: 8,
                height: 8,
                delay: 10,
                buffer: vec![colour; 64].into(),
                ..gif::Frame::default()
            };
            encoder.write_frame(&frame).unwrap();
        }
    }
    out
}

/// A `size` × `size` PNG whose right half is transparent: images with transparency are stored as
/// lossless WebP.
pub fn transparent_logo(size: u32) -> Vec<u8> {
    let pixels: Vec<u8> = (0..size * size)
        .flat_map(|i| [200, 30, 30, if i % size < size / 2 { 255 } else { 0 }])
        .collect();
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, size, size);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    out
}

/// `inline` with a file name, as images are served.
pub fn inline(name: &str) -> String {
    format!("inline; filename=\"{name}\"; filename*=UTF-8''{name}")
}

/// Whether `needle` appears anywhere in `haystack`.
pub fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

/// One part of a multipart body.
#[derive(Debug, Clone, Copy)]
pub struct Part<'a> {
    pub name: &'a str,
    pub file_name: Option<&'a str>,
    pub content_type: Option<&'a str>,
    pub bytes: &'a [u8],
}

impl<'a> Part<'a> {
    /// The `file` part of an upload, sent as a browser sends a file it can't type.
    pub fn file(file_name: &'a str, bytes: &'a [u8]) -> Self {
        Self {
            name: "file",
            file_name: Some(file_name),
            content_type: Some("application/octet-stream"),
            bytes,
        }
    }
}

/// `multipart/form-data` with [`BOUNDARY`].
pub fn multipart_content_type() -> String {
    format!("multipart/form-data; boundary={BOUNDARY}")
}

/// A multipart body holding `parts`.
pub fn multipart_body(parts: &[Part]) -> Vec<u8> {
    let mut body = Vec::new();
    for part in parts {
        body.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
        let mut disposition = format!("Content-Disposition: form-data; name=\"{}\"", part.name);
        if let Some(file_name) = part.file_name {
            disposition.push_str(&format!("; filename=\"{file_name}\""));
        }
        body.extend_from_slice(disposition.as_bytes());
        body.extend_from_slice(b"\r\n");
        if let Some(content_type) = part.content_type {
            body.extend_from_slice(format!("Content-Type: {content_type}\r\n").as_bytes());
        }
        body.extend_from_slice(b"\r\n");
        body.extend_from_slice(part.bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

impl Call {
    /// Sends `parts` as `multipart/form-data`.
    pub fn multipart(self, parts: &[Part]) -> Self {
        self.bytes(&multipart_content_type(), multipart_body(parts))
    }
}

impl Person {
    /// `POST /uploads` with one file.
    pub fn upload(&self, file_name: &str, bytes: &[u8]) -> Call {
        self.post("/api/v1/uploads")
            .multipart(&[Part::file(file_name, bytes)])
    }
}

impl TestApp {
    /// Uploads a file as `by`, returning the upload.
    pub async fn upload(&self, by: &Person, file_name: &str, bytes: &[u8]) -> Value {
        let (status, upload) = answer(self.send(by.upload(file_name, bytes)).await).await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "uploading {file_name}: {upload}"
        );
        upload
    }
}

/// `/api/v1/media/{id}/{variant}` for an upload or attachment.
pub fn media_uri(upload: &Value, variant: &str) -> String {
    format!("/api/v1/media/{}/{variant}", upload["id"].as_str().unwrap())
}
