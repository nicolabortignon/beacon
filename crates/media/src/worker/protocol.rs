//! The worker's answer on stdout: `BMW1`, a tag byte, then the body, in little-endian.
//!
//! The server reads it as hostile: a worker that a decoder bug has taken over can write anything.
//! [`decode`] checks every length against what's left, accepts only the answer it asked for (or a
//! refusal), and only the variants it asked for, in order, within their largest and shortest sides
//! (square, and in the one format, where asked), each sniffing as the type it claims, and refuses
//! anything after the end. The server also caps how much it reads before any of this.

use std::io::{self, Write};
use std::ops::Range;

use crate::{
    Dimensions, ImageFormat, MediaError, ProcessedImage, Sniffed, Variant, VariantName, sniff,
};

/// The first bytes of every answer: Beacon media worker, protocol 1.
pub const MAGIC: [u8; 4] = *b"BMW1";
/// The longest string in an answer, in bytes: a refusal's reason, a working directory. Longer
/// reasons are cut short when written.
pub const MAX_TEXT: usize = 1024;
/// The longest placeholder (a ThumbHash in base64 is about 40 bytes).
pub const MAX_PLACEHOLDER: usize = 64;

const PROBED: u8 = 1;
const PROCESSED: u8 = 2;
const REFUSED: u8 = 3;
const CHECKED: u8 = 4;

/// A worker's answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Response {
    Probed(Dimensions),
    Processed(ProcessedImage),
    /// The image was refused, as `beacon-media` refuses it in process.
    Refused(MediaError),
    Checked(CheckReport),
}

/// What a worker sees of itself, for the server's check at startup.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CheckReport {
    /// Soft limits as read back, with `u64::MAX` for none.
    pub address_space: u64,
    pub cpu_seconds: u64,
    pub core_bytes: u64,
    pub file_bytes: u64,
    pub open_files: u64,
    pub processes: u64,
    /// Variables in its environment.
    pub environment: u32,
    /// Descriptors open, or `u32::MAX` when they can't be counted.
    pub descriptors: u32,
    pub working_directory: String,
    /// Whether reserving more address space than its limit failed: the limit is enforced.
    pub address_space_enforced: bool,
    /// Whether it could read PID 1's environment (`/proc/1/environ`, on Linux). In a container
    /// that's the server itself, out of reach (see [`shield_server`](super::shield_server)),
    /// unless an init process started with the server's environment runs in its place.
    pub pid_one_environment_readable: bool,
    /// How many other processes' environments it could read, PID 1's included.
    pub readable_environments: u32,
    /// Those processes, as `pid (name)`, as many as fit in [`MAX_TEXT`].
    pub readable_processes: String,
}

/// A variant the server asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExpectedVariant {
    pub name: VariantName,
    /// Its longest side, in pixels.
    pub max_side: u32,
    /// Its shortest side, in pixels: a logo's squares are exactly `max_side`, and a photo's at
    /// least its smallest size.
    pub min_side: u32,
    /// Whether its width and height must be the same, as a logo's and a photo's squares are.
    pub square: bool,
    /// The only format it may be, if only one will do: a logo's squares are WebPs and a photo's
    /// JPEGs, never a GIF (so never animated) or anything else.
    pub format: Option<ImageFormat>,
}

/// The variants of [`process_image`](crate::process_image).
pub const IMAGE_VARIANTS: [ExpectedVariant; 3] = [
    ExpectedVariant {
        name: VariantName::Full,
        max_side: VariantName::Full.max_side(),
        min_side: 1,
        square: false,
        format: None,
    },
    ExpectedVariant {
        name: VariantName::Large,
        max_side: VariantName::Large.max_side(),
        min_side: 1,
        square: false,
        format: None,
    },
    ExpectedVariant {
        name: VariantName::Thumb,
        max_side: VariantName::Thumb.max_side(),
        min_side: 1,
        square: false,
        format: None,
    },
];

/// The variants of [`process_logo`](crate::process_logo): two squares of exactly these sides.
pub const LOGO_VARIANTS: [ExpectedVariant; 2] = [
    ExpectedVariant {
        name: crate::LOGO_SIDES[0].0,
        max_side: crate::LOGO_SIDES[0].1,
        min_side: crate::LOGO_SIDES[0].1,
        square: true,
        format: Some(ImageFormat::WebP),
    },
    ExpectedVariant {
        name: crate::LOGO_SIDES[1].0,
        max_side: crate::LOGO_SIDES[1].1,
        min_side: crate::LOGO_SIDES[1].1,
        square: true,
        format: Some(ImageFormat::WebP),
    },
];

/// The variants of [`process_photo`](crate::process_photo): two JPEG squares, `large` from
/// [`MIN_PHOTO_SIDE`](crate::MIN_PHOTO_SIDE) to 512 px and `thumb` 128 px (a photo is never scaled
/// up, and never smaller than its `thumb`).
pub const PHOTO_VARIANTS: [ExpectedVariant; 2] = [
    ExpectedVariant {
        name: crate::PHOTO_SIDES[0].0,
        max_side: crate::PHOTO_SIDES[0].1,
        min_side: crate::MIN_PHOTO_SIDE,
        square: true,
        format: Some(ImageFormat::Jpeg),
    },
    ExpectedVariant {
        name: crate::PHOTO_SIDES[1].0,
        max_side: crate::PHOTO_SIDES[1].1,
        min_side: crate::MIN_PHOTO_SIDE,
        square: true,
        format: Some(ImageFormat::Jpeg),
    },
];

/// Bytes per pixel an encoded still may take, for [`answer_limit`]. A lossless WebP of RGBA noise,
/// which nothing compresses, takes 4.0; a JPEG of RGB noise at `full`'s quality 1.9. One more
/// for safety.
pub const STILL_BYTES_PER_PIXEL: u64 = 5;
/// What a variant may take beyond its pixels: its ICC profile (at most 1 MiB is kept) and its
/// headers.
const VARIANT_OVERHEAD: u64 = crate::icc::MAX_BYTES as u64 + (64 << 10);
/// The answer's own fields: sizes, names, the placeholder.
const ANSWER_FIELDS: u64 = 4 << 10;

/// The most a worker can legitimately answer when it processes a `width` × `height` image of
/// `frames` frames and `input_len` bytes into `expected`: each still at most its largest side on
/// each side, at [`STILL_BYTES_PER_PIXEL`], and an animation's first variant at most the rebuilt
/// GIF's capacity (twice the input and a MiB). About 96 MiB for the largest still. The server
/// reads no more than this.
pub fn answer_limit(
    width: u32,
    height: u32,
    frames: u32,
    input_len: u64,
    expected: &[ExpectedVariant],
) -> u64 {
    let mut limit = ANSWER_FIELDS;
    for (i, variant) in expected.iter().enumerate() {
        let bytes = if i == 0 && frames > 1 {
            let input_len = usize::try_from(input_len).unwrap_or(usize::MAX);
            crate::probe::rebuilt_capacity(input_len) as u64
        } else {
            // Whether it's scaled to fit or cropped square, neither side is longer than the
            // image's or the variant's largest; one more each for rounding.
            let side = |side: u32| u64::from(side.min(variant.max_side)) + 1;
            side(width) * side(height) * STILL_BYTES_PER_PIXEL
        };
        limit = limit.saturating_add(bytes).saturating_add(VARIANT_OVERHEAD);
    }
    limit
}

/// The answer the server asked for. A probe or a processed image may be refused instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Expected<'a> {
    Probed,
    Processed(&'a [ExpectedVariant]),
    Checked,
}

/// An answer that can't be read.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct ProtocolError(String);

impl ProtocolError {
    fn new(reason: impl Into<String>) -> Self {
        Self(reason.into())
    }
}

/// Writes `response`, as the worker does.
pub fn write(response: &Response, out: &mut impl Write) -> io::Result<()> {
    out.write_all(&MAGIC)?;
    match response {
        Response::Probed(dimensions) => {
            out.write_all(&[PROBED])?;
            for side in [dimensions.width, dimensions.height, dimensions.frames] {
                out.write_all(&side.to_le_bytes())?;
            }
            for n in [
                dimensions.memory_estimate,
                dimensions.min_len,
                dimensions.data_len,
            ] {
                out.write_all(&n.to_le_bytes())?;
            }
        }
        Response::Processed(image) => {
            out.write_all(&[PROCESSED])?;
            out.write_all(&image.width.to_le_bytes())?;
            out.write_all(&image.height.to_le_bytes())?;
            out.write_all(&[u8::from(image.animated)])?;
            write_text(out, &image.placeholder)?;
            let count = u8::try_from(image.variants.len()).map_err(|_| invalid("variants"))?;
            out.write_all(&[count])?;
            for variant in &image.variants {
                out.write_all(&[name_code(variant.name), type_code(variant.content_type)?])?;
                out.write_all(&variant.width.to_le_bytes())?;
                out.write_all(&variant.height.to_le_bytes())?;
                let len = u32::try_from(variant.bytes.len()).map_err(|_| invalid("a variant"))?;
                out.write_all(&len.to_le_bytes())?;
                out.write_all(&variant.bytes)?;
            }
        }
        Response::Refused(error) => {
            out.write_all(&[REFUSED])?;
            write_refusal(out, error)?;
        }
        Response::Checked(report) => {
            out.write_all(&[CHECKED])?;
            for n in [
                report.address_space,
                report.cpu_seconds,
                report.core_bytes,
                report.file_bytes,
                report.open_files,
                report.processes,
            ] {
                out.write_all(&n.to_le_bytes())?;
            }
            out.write_all(&report.environment.to_le_bytes())?;
            out.write_all(&report.descriptors.to_le_bytes())?;
            write_text(out, &report.working_directory)?;
            out.write_all(&[
                u8::from(report.address_space_enforced),
                u8::from(report.pid_one_environment_readable),
            ])?;
            out.write_all(&report.readable_environments.to_le_bytes())?;
            write_text(out, &report.readable_processes)?;
        }
    }
    Ok(())
}

fn write_refusal(out: &mut impl Write, error: &MediaError) -> io::Result<()> {
    match error {
        MediaError::TooLarge {
            width,
            height,
            max_megapixels,
        } => {
            out.write_all(&[1])?;
            out.write_all(&width.to_le_bytes())?;
            out.write_all(&height.to_le_bytes())?;
            out.write_all(&max_megapixels.to_le_bytes())
        }
        MediaError::TooManyFrames { frames, max_frames } => {
            out.write_all(&[2])?;
            out.write_all(&frames.to_le_bytes())?;
            out.write_all(&max_frames.to_le_bytes())
        }
        MediaError::AnimationTooLarge {
            megapixels,
            max_megapixels,
        } => {
            out.write_all(&[3])?;
            out.write_all(&megapixels.to_le_bytes())?;
            out.write_all(&max_megapixels.to_le_bytes())
        }
        MediaError::TooSlow => out.write_all(&[4]),
        MediaError::Unreadable { reason } => {
            out.write_all(&[5])?;
            write_text(out, reason)
        }
        MediaError::Internal { reason } => {
            out.write_all(&[6])?;
            write_text(out, reason)
        }
        MediaError::TooSmall {
            width,
            height,
            min_side,
        } => {
            out.write_all(&[7])?;
            out.write_all(&width.to_le_bytes())?;
            out.write_all(&height.to_le_bytes())?;
            out.write_all(&min_side.to_le_bytes())
        }
    }
}

/// A string, cut short at a character boundary to [`MAX_TEXT`] bytes.
fn write_text(out: &mut impl Write, text: &str) -> io::Result<()> {
    let mut end = text.len().min(MAX_TEXT);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let len = u16::try_from(end).expect("MAX_TEXT fits in a u16");
    out.write_all(&len.to_le_bytes())?;
    out.write_all(&text.as_bytes()[..end])
}

fn invalid(what: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("{what} doesn't fit the protocol"),
    )
}

/// Reads an answer: `expected`, or a refusal where the server asked for an image or a probe.
///
/// It takes the answer's buffer: a processed image's first variant, usually by far its largest,
/// is moved to the front of that buffer and kept in it, rather than copied. The others (at most
/// 1,600 and 400 px on a side) are copied out.
pub fn decode(answer: Vec<u8>, expected: Expected<'_>) -> Result<Response, ProtocolError> {
    let (response, ranges) = read(&answer, expected)?;
    let Response::Processed(mut image) = response else {
        return Ok(response);
    };
    let mut answer = answer;
    for (variant, range) in image.variants.iter_mut().zip(&ranges).skip(1) {
        variant.bytes = answer[range.clone()].to_vec();
    }
    if let (Some(first), Some(range)) = (image.variants.first_mut(), ranges.first()) {
        answer.truncate(range.end);
        answer.drain(..range.start);
        first.bytes = answer;
    }
    Ok(Response::Processed(image))
}

/// Reads and checks an answer; a processed image's variants come back empty, with where their
/// bytes are in `bytes`.
fn read(
    bytes: &[u8],
    expected: Expected<'_>,
) -> Result<(Response, Vec<Range<usize>>), ProtocolError> {
    let mut reader = Reader {
        bytes,
        total: bytes.len(),
    };
    let mut ranges = Vec::new();
    if reader.take(MAGIC.len())? != MAGIC {
        return Err(ProtocolError::new("it doesn't start with BMW1"));
    }
    let response = match (reader.u8()?, expected) {
        (PROBED, Expected::Probed) => Response::Probed(probed(&mut reader)?),
        (PROCESSED, Expected::Processed(variants)) => {
            Response::Processed(processed(&mut reader, variants, &mut ranges)?)
        }
        (REFUSED, Expected::Probed | Expected::Processed(_)) => {
            Response::Refused(refusal(&mut reader)?)
        }
        (CHECKED, Expected::Checked) => Response::Checked(checked(&mut reader)?),
        (tag, _) => {
            return Err(ProtocolError::new(format!(
                "answer {tag} isn't what was asked for ({expected:?})"
            )));
        }
    };
    if !reader.bytes.is_empty() {
        return Err(ProtocolError::new(format!(
            "{} bytes after the end",
            reader.bytes.len()
        )));
    }
    Ok((response, ranges))
}

fn probed(reader: &mut Reader<'_>) -> Result<Dimensions, ProtocolError> {
    Ok(Dimensions {
        width: reader.u32()?,
        height: reader.u32()?,
        frames: reader.u32()?,
        memory_estimate: reader.u64()?,
        min_len: reader.u64()?,
        data_len: reader.u64()?,
    })
}

fn processed(
    reader: &mut Reader<'_>,
    expected: &[ExpectedVariant],
    ranges: &mut Vec<Range<usize>>,
) -> Result<ProcessedImage, ProtocolError> {
    let width = reader.u32()?;
    let height = reader.u32()?;
    let animated = reader.flag()?;
    let placeholder = reader.text(MAX_PLACEHOLDER)?;
    if !placeholder
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return Err(ProtocolError::new("the placeholder isn't base64"));
    }
    if animated
        && expected
            .first()
            .and_then(|first| first.format)
            .is_some_and(|format| format != ImageFormat::Gif)
    {
        return Err(ProtocolError::new(
            "an animation where a still was asked for",
        ));
    }
    let count = usize::from(reader.u8()?);
    if count != expected.len() {
        return Err(ProtocolError::new(format!(
            "{count} variants, not {}",
            expected.len()
        )));
    }
    let mut variants = Vec::with_capacity(count);
    for (i, want) in expected.iter().enumerate() {
        let name = reader.u8()?;
        if name != name_code(want.name) {
            return Err(ProtocolError::new(format!(
                "variant {name} where {} was asked for",
                want.name.as_str()
            )));
        }
        let content_type = content_type(reader.u8()?)?;
        let (variant_width, variant_height) = (reader.u32()?, reader.u32()?);
        let off_square = want.square && variant_width != variant_height;
        if variant_width.min(variant_height) < want.min_side.max(1)
            || variant_width.max(variant_height) > want.max_side
            || off_square
        {
            return Err(ProtocolError::new(format!(
                "{} is {variant_width}×{variant_height}",
                want.name.as_str()
            )));
        }
        if want
            .format
            .is_some_and(|format| format.content_type() != content_type)
        {
            return Err(ProtocolError::new(format!(
                "{} is {content_type}, not the format asked for",
                want.name.as_str()
            )));
        }
        // Only an animation's first variant is a GIF; stills are JPEGs or WebPs.
        let gif = content_type == ImageFormat::Gif.content_type();
        if gif != (animated && i == 0) {
            return Err(ProtocolError::new(format!(
                "{} is {content_type} in an image that {} animated",
                want.name.as_str(),
                if animated { "is" } else { "isn't" }
            )));
        }
        let len = usize::try_from(reader.u32()?).expect("u32 fits in usize");
        let start = reader.offset();
        let bytes = reader.take(len)?;
        if !matches!(sniff(bytes, ""), Sniffed::Image(format) if format.content_type() == content_type)
        {
            return Err(ProtocolError::new(format!(
                "{}'s bytes aren't {content_type}",
                want.name.as_str()
            )));
        }
        ranges.push(start..start + len);
        variants.push(Variant {
            name: want.name,
            content_type,
            width: variant_width,
            height: variant_height,
            bytes: Vec::new(),
        });
    }
    if let Some(first) = variants.first()
        && (first.width, first.height) != (width, height)
    {
        return Err(ProtocolError::new(
            "the image's size isn't its first variant's",
        ));
    }
    Ok(ProcessedImage {
        width,
        height,
        animated,
        placeholder,
        variants,
    })
}

fn refusal(reader: &mut Reader<'_>) -> Result<MediaError, ProtocolError> {
    Ok(match reader.u8()? {
        1 => MediaError::TooLarge {
            width: reader.u32()?,
            height: reader.u32()?,
            max_megapixels: reader.u64()?,
        },
        2 => MediaError::TooManyFrames {
            frames: reader.u32()?,
            max_frames: reader.u32()?,
        },
        3 => MediaError::AnimationTooLarge {
            megapixels: reader.u64()?,
            max_megapixels: reader.u64()?,
        },
        4 => MediaError::TooSlow,
        5 => MediaError::Unreadable {
            reason: reader.text(MAX_TEXT)?,
        },
        6 => MediaError::Internal {
            reason: reader.text(MAX_TEXT)?,
        },
        7 => MediaError::TooSmall {
            width: reader.u32()?,
            height: reader.u32()?,
            min_side: reader.u32()?,
        },
        kind => return Err(ProtocolError::new(format!("unknown refusal {kind}"))),
    })
}

fn checked(reader: &mut Reader<'_>) -> Result<CheckReport, ProtocolError> {
    Ok(CheckReport {
        address_space: reader.u64()?,
        cpu_seconds: reader.u64()?,
        core_bytes: reader.u64()?,
        file_bytes: reader.u64()?,
        open_files: reader.u64()?,
        processes: reader.u64()?,
        environment: reader.u32()?,
        descriptors: reader.u32()?,
        working_directory: reader.text(MAX_TEXT)?,
        address_space_enforced: reader.flag()?,
        pid_one_environment_readable: reader.flag()?,
        readable_environments: reader.u32()?,
        readable_processes: reader.text(MAX_TEXT)?,
    })
}

const fn name_code(name: VariantName) -> u8 {
    match name {
        VariantName::Full => 1,
        VariantName::Large => 2,
        VariantName::Thumb => 3,
    }
}

const TYPES: [(u8, ImageFormat); 3] = [
    (1, ImageFormat::Jpeg),
    (2, ImageFormat::WebP),
    (3, ImageFormat::Gif),
];

fn type_code(content_type: &str) -> io::Result<u8> {
    TYPES
        .iter()
        .find(|(_, format)| format.content_type() == content_type)
        .map(|(code, _)| *code)
        .ok_or_else(|| invalid(content_type))
}

fn content_type(code: u8) -> Result<&'static str, ProtocolError> {
    TYPES
        .iter()
        .find(|(known, _)| *known == code)
        .map(|(_, format)| format.content_type())
        .ok_or_else(|| ProtocolError::new(format!("unknown content type {code}")))
}

/// The unread rest of an answer of `total` bytes.
struct Reader<'a> {
    bytes: &'a [u8],
    total: usize,
}

impl<'a> Reader<'a> {
    /// Where the unread rest starts in the answer.
    fn offset(&self) -> usize {
        self.total - self.bytes.len()
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8], ProtocolError> {
        if len > self.bytes.len() {
            return Err(ProtocolError::new(format!(
                "it ends {} bytes early",
                len - self.bytes.len()
            )));
        }
        let (taken, rest) = self.bytes.split_at(len);
        self.bytes = rest;
        Ok(taken)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], ProtocolError> {
        Ok(self.take(N)?.try_into().expect("took N bytes"))
    }

    fn u8(&mut self) -> Result<u8, ProtocolError> {
        Ok(self.array::<1>()?[0])
    }

    fn flag(&mut self) -> Result<bool, ProtocolError> {
        match self.u8()? {
            0 => Ok(false),
            1 => Ok(true),
            other => Err(ProtocolError::new(format!("{other} isn't a flag"))),
        }
    }

    fn u32(&mut self) -> Result<u32, ProtocolError> {
        self.array().map(u32::from_le_bytes)
    }

    fn u64(&mut self) -> Result<u64, ProtocolError> {
        self.array().map(u64::from_le_bytes)
    }

    fn text(&mut self, max: usize) -> Result<String, ProtocolError> {
        let len = usize::from(u16::from_le_bytes(self.array()?));
        if len > max {
            return Err(ProtocolError::new(format!(
                "a string of {len} bytes, over {max}"
            )));
        }
        String::from_utf8(self.take(len)?.to_vec())
            .map_err(|_| ProtocolError::new("a string isn't UTF-8"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode(response: &Response) -> Vec<u8> {
        let mut out = Vec::new();
        write(response, &mut out).unwrap();
        out
    }

    fn dimensions() -> Dimensions {
        Dimensions {
            width: 4000,
            height: 3000,
            frames: 1,
            memory_estimate: 123_456_789,
            min_len: 1500,
            data_len: 2_000_000,
        }
    }

    const JPEG: &[u8] = b"\xFF\xD8\xFF\xE0 not really a jpeg";
    const WEBP: &[u8] = b"RIFF\x0c\0\0\0WEBPVP8L stuff";
    const GIF: &[u8] = b"GIF89a and the rest";

    fn variant(name: VariantName, content_type: &'static str, side: u32) -> Variant {
        let bytes = match content_type {
            "image/jpeg" => JPEG,
            "image/webp" => WEBP,
            _ => GIF,
        };
        Variant {
            name,
            content_type,
            width: side,
            height: side / 2,
            bytes: bytes.to_vec(),
        }
    }

    fn still() -> ProcessedImage {
        ProcessedImage {
            width: 4096,
            height: 2048,
            animated: false,
            placeholder: "1QcSHQRnh493V4dIh4eXh1h4kJUI".to_owned(),
            variants: vec![
                variant(VariantName::Full, "image/jpeg", 4096),
                variant(VariantName::Large, "image/jpeg", 1600),
                variant(VariantName::Thumb, "image/jpeg", 400),
            ],
        }
    }

    fn animation() -> ProcessedImage {
        ProcessedImage {
            width: 640,
            height: 320,
            animated: true,
            placeholder: "AAAA".to_owned(),
            variants: vec![
                variant(VariantName::Full, "image/gif", 640),
                variant(VariantName::Large, "image/webp", 640),
                variant(VariantName::Thumb, "image/webp", 400),
            ],
        }
    }

    fn report() -> CheckReport {
        CheckReport {
            address_space: 128 << 20,
            cpu_seconds: 6,
            core_bytes: 0,
            file_bytes: 0,
            open_files: 16,
            processes: 0,
            environment: 0,
            descriptors: 3,
            working_directory: "/".to_owned(),
            address_space_enforced: true,
            pid_one_environment_readable: true,
            readable_environments: 2,
            readable_processes: "1 (docker-init), 77 (beacon-server)".to_owned(),
        }
    }

    const IMAGE: Expected<'static> = Expected::Processed(&IMAGE_VARIANTS);

    fn cases() -> Vec<(Response, Expected<'static>)> {
        vec![
            (Response::Probed(dimensions()), Expected::Probed),
            (Response::Processed(still()), IMAGE),
            (Response::Processed(animation()), IMAGE),
            (Response::Checked(report()), Expected::Checked),
            (
                Response::Refused(MediaError::TooLarge {
                    width: 20_000,
                    height: 10,
                    max_megapixels: 64,
                }),
                Expected::Probed,
            ),
            (
                Response::Refused(MediaError::TooManyFrames {
                    frames: 1001,
                    max_frames: 1000,
                }),
                IMAGE,
            ),
            (
                Response::Refused(MediaError::AnimationTooLarge {
                    megapixels: 300,
                    max_megapixels: 250,
                }),
                IMAGE,
            ),
            (Response::Refused(MediaError::TooSlow), IMAGE),
            (
                Response::Refused(MediaError::Unreadable {
                    reason: "truncated ✂".to_owned(),
                }),
                Expected::Probed,
            ),
            (
                Response::Refused(MediaError::Internal {
                    reason: String::new(),
                }),
                IMAGE,
            ),
            (
                Response::Refused(MediaError::TooSmall {
                    width: 90,
                    height: 400,
                    min_side: 128,
                }),
                Expected::Processed(&PHOTO_VARIANTS),
            ),
        ]
    }

    #[test]
    fn every_answer_survives_the_trip() {
        for (response, expected) in cases() {
            let bytes = encode(&response);
            assert_eq!(decode(bytes.clone(), expected), Ok(response));
        }
    }

    #[test]
    fn an_answer_cut_short_anywhere_or_with_more_after_it_is_refused() {
        for (response, expected) in cases() {
            let bytes = encode(&response);
            for cut in 0..bytes.len() {
                assert!(
                    decode(bytes[..cut].to_vec(), expected).is_err(),
                    "{response:?} cut at {cut}"
                );
            }
            let mut longer = bytes.clone();
            longer.push(0);
            assert_eq!(
                decode(longer.clone(), expected),
                Err(ProtocolError::new("1 bytes after the end"))
            );
        }
    }

    #[test]
    fn only_the_answer_asked_for_or_a_refusal_is_taken() {
        let probed = encode(&Response::Probed(dimensions()));
        let checked = encode(&Response::Checked(report()));
        let refused = encode(&Response::Refused(MediaError::TooSlow));
        assert!(decode(probed.clone(), IMAGE).is_err());
        assert!(decode(probed.clone(), Expected::Checked).is_err());
        assert!(decode(checked.clone(), Expected::Probed).is_err());
        assert!(decode(refused.clone(), Expected::Checked).is_err());
        assert!(decode(b"BMW2\x04".to_vec(), Expected::Checked).is_err());
        assert!(decode(b"".to_vec(), Expected::Probed).is_err());
        assert!(decode(b"BMW1\x09".to_vec(), Expected::Probed).is_err());
        assert!(decode(b"BMW1\x03\x08".to_vec(), Expected::Probed).is_err());
    }

    /// `still()` encoded, then changed by `change`.
    fn still_changed(change: impl FnOnce(&mut ProcessedImage)) -> Result<Response, ProtocolError> {
        let mut image = still();
        change(&mut image);
        decode(encode(&Response::Processed(image)), IMAGE)
    }

    #[test]
    fn variants_must_be_the_ones_asked_for_as_they_claim() {
        assert!(still_changed(|_| {}).is_ok());
        type Change = Box<dyn FnOnce(&mut ProcessedImage)>;
        let refused: Vec<(&str, Change)> = vec![
            ("one missing", Box::new(|i| drop(i.variants.pop()))),
            (
                "one too many",
                Box::new(|i| {
                    i.variants
                        .push(variant(VariantName::Thumb, "image/jpeg", 10))
                }),
            ),
            ("out of order", Box::new(|i| i.variants.swap(1, 2))),
            ("too wide", Box::new(|i| i.variants[1].width = 1601)),
            ("too tall", Box::new(|i| i.variants[2].height = 401)),
            ("no width", Box::new(|i| i.variants[2].width = 0)),
            ("no height", Box::new(|i| i.variants[0].height = 0)),
            ("not its own size", Box::new(|i| i.width = 4095)),
            (
                "bytes of another type",
                Box::new(|i| i.variants[1].bytes = WEBP.to_vec()),
            ),
            (
                "bytes of no image",
                Box::new(|i| i.variants[2].bytes = b"<html>".to_vec()),
            ),
            ("no bytes", Box::new(|i| i.variants[2].bytes.clear())),
            (
                "a GIF in a still",
                Box::new(|i| i.variants[0] = variant(VariantName::Full, "image/gif", 4096)),
            ),
            ("animated without a GIF", Box::new(|i| i.animated = true)),
            (
                "a placeholder that isn't base64",
                Box::new(|i| i.placeholder = "<script>".to_owned()),
            ),
            (
                "a long placeholder",
                Box::new(|i| i.placeholder = "A".repeat(MAX_PLACEHOLDER + 1)),
            ),
        ];
        for (what, change) in refused {
            assert!(still_changed(change).is_err(), "{what}");
        }
        let mut animation = animation();
        animation.variants[1] = variant(VariantName::Large, "image/gif", 640);
        assert!(
            decode(encode(&Response::Processed(animation)), IMAGE).is_err(),
            "only an animation's first variant is a GIF"
        );
    }

    #[test]
    fn a_logo_answers_exact_squares() {
        let square = |name: VariantName, side: u32| Variant {
            height: side,
            ..variant(name, "image/webp", side)
        };
        let logo = ProcessedImage {
            width: 192,
            height: 192,
            animated: false,
            placeholder: "AAAA".to_owned(),
            variants: vec![
                square(VariantName::Large, 192),
                square(VariantName::Thumb, 96),
            ],
        };
        let logos = Expected::Processed(&LOGO_VARIANTS);
        assert_eq!(
            decode(encode(&Response::Processed(logo.clone())), logos),
            Ok(Response::Processed(logo.clone()))
        );
        type Change = fn(&mut ProcessedImage);
        let refused: [(&str, Change); 3] = [
            ("a short large", |l| {
                l.variants[0].height = 191;
                l.height = 191;
            }),
            ("a narrow thumb", |l| l.variants[1].width = 95),
            ("a smaller square", |l| {
                l.variants[1].width = 48;
                l.variants[1].height = 48;
            }),
        ];
        for (what, change) in refused {
            let mut changed = logo.clone();
            change(&mut changed);
            assert!(
                decode(encode(&Response::Processed(changed)), logos).is_err(),
                "{what}"
            );
        }
    }

    #[test]
    fn a_logo_answers_still_webps_only() {
        let square = |name: VariantName, content_type: &'static str, side: u32| Variant {
            height: side,
            ..variant(name, content_type, side)
        };
        let logo = |large: &'static str, thumb: &'static str, animated: bool| ProcessedImage {
            width: 192,
            height: 192,
            animated,
            placeholder: "AAAA".to_owned(),
            variants: vec![
                square(VariantName::Large, large, 192),
                square(VariantName::Thumb, thumb, 96),
            ],
        };
        let logos = Expected::Processed(&LOGO_VARIANTS);
        let answer = |image: ProcessedImage| decode(encode(&Response::Processed(image)), logos);
        assert!(answer(logo("image/webp", "image/webp", false)).is_ok());
        for (what, image) in [
            ("a JPEG large", logo("image/jpeg", "image/webp", false)),
            ("a JPEG thumb", logo("image/webp", "image/jpeg", false)),
            ("an animated GIF", logo("image/gif", "image/webp", true)),
            ("a still GIF", logo("image/gif", "image/webp", false)),
            ("animated WebPs", logo("image/webp", "image/webp", true)),
        ] {
            assert!(answer(image).is_err(), "{what}");
        }
        // A PNG has no code in the protocol at all: the type byte of `large`, after the tag, the
        // sizes, the flag, the placeholder and the count and name, set to the next code.
        let mut png = encode(&Response::Processed(logo(
            "image/webp",
            "image/webp",
            false,
        )));
        let type_at = MAGIC.len() + 1 + 4 + 4 + 1 + 2 + "AAAA".len() + 1 + 1;
        assert_eq!(png[type_at], 2, "WebP's code");
        png[type_at] = 4;
        assert!(decode(png, logos).is_err(), "a PNG");
    }

    /// A photo's answer: `large` and `thumb` squares of these sides and types.
    fn photo(large: (u32, &'static str), thumb: (u32, &'static str)) -> ProcessedImage {
        let square = |name: VariantName, (side, content_type): (u32, &'static str)| Variant {
            height: side,
            ..variant(name, content_type, side)
        };
        ProcessedImage {
            width: large.0,
            height: large.0,
            animated: false,
            placeholder: "AAAA".to_owned(),
            variants: vec![
                square(VariantName::Large, large),
                square(VariantName::Thumb, thumb),
            ],
        }
    }

    #[test]
    fn a_photo_answers_jpeg_squares_from_128_to_512_pixels() {
        let photos = Expected::Processed(&PHOTO_VARIANTS);
        let answer =
            |image: &ProcessedImage| decode(encode(&Response::Processed(image.clone())), photos);
        let jpeg = "image/jpeg";
        for (large, thumb) in [(512, 128), (300, 128), (128, 128)] {
            let image = photo((large, jpeg), (thumb, jpeg));
            assert_eq!(answer(&image), Ok(Response::Processed(image)), "{large}");
        }
        assert!(
            decode(
                encode(&Response::Processed(photo((512, jpeg), (128, jpeg)))),
                IMAGE
            )
            .is_err(),
            "an image's variants aren't a photo's"
        );

        type Change = fn(&mut ProcessedImage);
        let refused: [(&str, Change); 7] = [
            ("a large over 512", |p| {
                p.variants[0].width = 513;
                p.variants[0].height = 513;
                (p.width, p.height) = (513, 513);
            }),
            ("a large under 128", |p| {
                p.variants[0].width = 127;
                p.variants[0].height = 127;
                (p.width, p.height) = (127, 127);
            }),
            ("a thumb under 128", |p| {
                p.variants[1].width = 64;
                p.variants[1].height = 64;
            }),
            ("a wide large", |p| {
                p.variants[0].height = 300;
                p.height = 300;
            }),
            ("a tall thumb", |p| p.variants[1].width = 127),
            ("animated", |p| p.animated = true),
            ("a WebP thumb", |p| {
                p.variants[1] = Variant {
                    height: 128,
                    ..variant(VariantName::Thumb, "image/webp", 128)
                };
            }),
        ];
        for (what, change) in refused {
            let mut changed = photo((512, jpeg), (128, jpeg));
            change(&mut changed);
            assert!(answer(&changed).is_err(), "{what}");
        }
        assert!(
            answer(&photo((512, "image/gif"), (128, jpeg))).is_err(),
            "a GIF"
        );
    }

    #[test]
    fn the_first_variant_stays_in_the_answers_buffer() {
        let answer = encode(&Response::Processed(still()));
        let buffer = answer.as_ptr();

        let Ok(Response::Processed(image)) = decode(answer, IMAGE) else {
            panic!("the answer is read");
        };

        assert_eq!(image, still());
        assert_eq!(
            image.variants[0].bytes.as_ptr(),
            buffer,
            "moved, not copied"
        );
    }

    #[test]
    fn the_answer_limit_follows_the_image_and_its_variants() {
        const MIB: u64 = 1 << 20;
        // A small still: three variants of at most 65 × 49 pixels, and their overheads.
        let small = answer_limit(64, 48, 1, 5000, &IMAGE_VARIANTS);
        assert_eq!(
            small,
            ANSWER_FIELDS + 3 * (65 * 49 * STILL_BYTES_PER_PIXEL + VARIANT_OVERHEAD)
        );
        // The largest still: every variant at its largest side.
        let largest = answer_limit(16_384, 16_384, 1, 128 * MIB, &IMAGE_VARIANTS);
        assert!(
            (90 * MIB..100 * MIB).contains(&largest),
            "{}",
            largest / MIB
        );
        // An animation: the rebuilt GIF's capacity, then stills of the canvas.
        let animation = answer_limit(1000, 1000, 250, 50 * MIB, &IMAGE_VARIANTS);
        assert_eq!(
            animation,
            ANSWER_FIELDS
                + (100 * MIB + MIB)
                + 1001 * 1001 * STILL_BYTES_PER_PIXEL
                + 401 * 401 * STILL_BYTES_PER_PIXEL
                + 3 * VARIANT_OVERHEAD
        );
        // A photo's square crop is never larger than its sides allow.
        assert_eq!(
            answer_limit(4000, 3000, 1, MIB, &PHOTO_VARIANTS),
            ANSWER_FIELDS + (513 * 513 + 129 * 129) * STILL_BYTES_PER_PIXEL + 2 * VARIANT_OVERHEAD
        );
    }

    #[test]
    fn strings_are_capped_and_must_be_utf8() {
        let long = Response::Refused(MediaError::Unreadable {
            reason: "é".repeat(MAX_TEXT),
        });
        let Ok(Response::Refused(MediaError::Unreadable { reason })) =
            decode(encode(&long), Expected::Probed)
        else {
            panic!("a long reason is cut short, not refused");
        };
        assert_eq!(reason.len(), MAX_TEXT);
        assert!(reason.chars().all(|c| c == 'é'));

        let mut over = b"BMW1\x03\x05".to_vec();
        over.extend_from_slice(&u16::try_from(MAX_TEXT + 1).unwrap().to_le_bytes());
        over.extend(std::iter::repeat_n(b'a', MAX_TEXT + 1));
        assert!(decode(over.clone(), Expected::Probed).is_err());

        let not_utf8 = b"BMW1\x03\x05\x02\x00\xC3\x28";
        assert_eq!(
            decode(not_utf8.to_vec(), Expected::Probed),
            Err(ProtocolError::new("a string isn't UTF-8"))
        );
    }

    #[test]
    fn a_length_past_the_end_is_refused_without_allocating_it() {
        // A variant claiming 4 GiB, in an answer of a few dozen bytes.
        let mut bytes = b"BMW1\x02".to_vec();
        bytes.extend_from_slice(&4096u32.to_le_bytes());
        bytes.extend_from_slice(&2048u32.to_le_bytes());
        bytes.extend_from_slice(&[0, 0, 0, 3, 1, 1]);
        bytes.extend_from_slice(&4096u32.to_le_bytes());
        bytes.extend_from_slice(&2048u32.to_le_bytes());
        bytes.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(
            decode(bytes.clone(), IMAGE)
                .unwrap_err()
                .to_string()
                .starts_with("it ends")
        );
    }
}
