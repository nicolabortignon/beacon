//! GIFs. An animation is rebuilt frame by frame: each frame's palette indices are decoded and
//! encoded again with their timing, disposal and transparency, under a new header with nothing
//! but the looping extension. Comments, plain text and application extensions such as XMP never
//! reach the output, and neither do bytes hidden after the image data or palette colours no pixel
//! shows.

use std::borrow::Cow;
use std::io;
use std::num::NonZeroU64;

use crate::deadline::{self, Deadline};
use crate::pixels::{Orientation, Pixels};
use crate::probe::{GifScan, rebuilt_capacity};
use crate::process::still_variants;
use crate::resize::fit;
use crate::{MediaError, ProcessedImage, Variant, VariantName};

fn unreadable(error: impl std::fmt::Display) -> MediaError {
    MediaError::unreadable(format!("GIF: {error}"))
}

fn internal(error: impl std::fmt::Display) -> MediaError {
    MediaError::Internal {
        reason: format!("GIF encoding: {error}"),
    }
}

/// Why the encoder stopped: the rebuilt file outgrew its capacity, or a bug here.
fn encoding_error(error: gif::EncodingError) -> MediaError {
    match error {
        gif::EncodingError::Io(error) if error.kind() == io::ErrorKind::FileTooLarge => {
            MediaError::unreadable("GIF: rebuilt, it would be over twice the original's size")
        }
        error => internal(error),
    }
}

/// The rebuilt file, which may not grow past the capacity it was given (see
/// [`rebuilt_capacity`]), so its memory is what the estimate counts.
struct Bounded(Vec<u8>);

impl io::Write for Bounded {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.0.capacity() - self.0.len() {
            return Err(io::Error::new(
                io::ErrorKind::FileTooLarge,
                "the rebuilt GIF outgrew its capacity",
            ));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Cleans a GIF whose blocks `scan` walked, already checked against the limits, checking the
/// deadline between frames.
pub(crate) fn process(
    bytes: &[u8],
    scan: &GifScan,
    deadline: &Deadline,
) -> Result<ProcessedImage, MediaError> {
    if scan.truncated {
        return Err(MediaError::unreadable("GIF cut short inside a block"));
    }
    if scan.frames == 1 {
        deadline.check()?;
        let still = first_frame(bytes, scan, deadline)?;
        let (variants, placeholder) = still_variants(
            still,
            None,
            Orientation::Normal,
            &VariantName::ALL,
            deadline,
        )?;
        return Ok(ProcessedImage {
            width: variants[0].width,
            height: variants[0].height,
            animated: false,
            placeholder,
            variants,
        });
    }
    let (width, height) = fit(scan.width, scan.height, VariantName::Full.max_side());
    let capacity = rebuilt_capacity(bytes.len());
    let animation = rebuild(bytes, scan, (width, height), deadline, capacity)?;
    deadline.check()?;
    let still = first_frame(bytes, scan, deadline)?;
    let (stills, placeholder) = still_variants(
        still,
        None,
        Orientation::Normal,
        &[VariantName::Large, VariantName::Thumb],
        deadline,
    )?;
    let mut variants = vec![Variant {
        name: VariantName::Full,
        content_type: "image/gif",
        width,
        height,
        bytes: animation,
    }];
    variants.extend(stills);
    Ok(ProcessedImage {
        width,
        height,
        animated: true,
        placeholder,
        variants,
    })
}

/// Why the decoder stopped: the deadline, or the file.
fn decoding_error(error: gif::DecodingError, deadline: &Deadline) -> MediaError {
    deadline.too_slow_or(unreadable(error))
}

/// A decoder that yields palette indices, with memory for one canvas-sized frame (or an
/// oversized XMP or ICC block, up to 16 MiB), reading the file through the deadline.
fn decoder<'a>(
    bytes: &'a [u8],
    scan: &GifScan,
    deadline: &'a Deadline,
) -> Result<gif::Decoder<deadline::Reader<'a>>, MediaError> {
    let canvas = u64::from(scan.width) * u64::from(scan.height);
    let limit = NonZeroU64::new(canvas.max(16 << 20)).unwrap_or(NonZeroU64::MIN);
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::Indexed);
    options.set_memory_limit(gif::MemoryLimit::Bytes(limit));
    // Extensions with labels it doesn't know are skipped by their sub-blocks, as browsers and the
    // scan skip them. It would read a block of an unknown kind that way too, but never meets one:
    // the scan stops there, and only the frames it counted are read.
    options.allow_unknown_blocks(true);
    options
        .read_info(deadline.reader(bytes))
        .map_err(|e| decoding_error(e, deadline))
}

/// The animation, rebuilt at `target` size: the canvas itself, or smaller when the canvas is
/// longer than `full` allows.
fn rebuild(
    bytes: &[u8],
    scan: &GifScan,
    target: (u32, u32),
    deadline: &Deadline,
    capacity: usize,
) -> Result<Vec<u8>, MediaError> {
    let mut decoder = decoder(bytes, scan, deadline)?;
    let global_palette = decoder.global_palette().map(<[u8]>::to_vec);
    let (width, height) = (
        u16::try_from(target.0).map_err(internal)?,
        u16::try_from(target.1).map_err(internal)?,
    );
    let mut encoder = gif::Encoder::new(
        Bounded(Vec::with_capacity(capacity)),
        width,
        height,
        global_palette.as_deref().unwrap_or_default(),
    )
    .map_err(internal)?;
    // The scan's loop count, since the gif crate only reads one before the first frame. A GIF
    // without a looping extension plays once; `Finite(0)` writes none.
    let repeat = match scan.repeat {
        None => gif::Repeat::Finite(0),
        Some(0) => gif::Repeat::Infinite,
        Some(count) => gif::Repeat::Finite(count),
    };
    encoder.set_repeat(repeat).map_err(internal)?;
    let canvas = (scan.width, scan.height);
    // The global palette's entries that frames without a palette of their own use.
    let mut global_used = [false; 256];
    // Exactly the frames the scan counted: anything after them, including a missing trailer, is
    // of no interest.
    for _ in 0..scan.frames {
        deadline.check()?;
        let frame = decoder
            .read_next_frame()
            .map_err(|e| decoding_error(e, deadline))?
            .ok_or_else(|| MediaError::unreadable("GIF with fewer frames than blocks"))?;
        let rebuilt = if target == canvas {
            copy_frame(frame)
        } else {
            scale_frame(frame, canvas, target)
        };
        if rebuilt.palette.is_none() {
            mark_used(&mut global_used, &rebuilt.buffer, rebuilt.transparent);
        }
        encoder.write_frame(&rebuilt).map_err(encoding_error)?;
    }
    let mut out = encoder.into_inner().map_err(encoding_error)?.0;
    // The global palette went out with the header, before the frames were known, right after
    // the signature and screen descriptor's 13 bytes: its colours no frame shows are zeroed now.
    let len = global_palette.as_ref().map_or(0, Vec::len);
    if let Some(table) = out.get_mut(13..13 + len) {
        zero_unused(table, &global_used);
    }
    Ok(out)
}

/// Marks the palette entries `indices` use, and `transparent`'s, which stays as it is.
fn mark_used(used: &mut [bool; 256], indices: &[u8], transparent: Option<u8>) {
    for &index in indices {
        used[usize::from(index)] = true;
    }
    if let Some(transparent) = transparent {
        used[usize::from(transparent)] = true;
    }
}

/// Zeroes the colours of `palette`'s entries not `used`: colours no pixel shows, which could
/// carry anything.
fn zero_unused(palette: &mut [u8], used: &[bool; 256]) {
    for (colour, &used) in palette.chunks_mut(3).zip(used) {
        if !used {
            colour.fill(0);
        }
    }
}

/// A frame's own palette, if it has one, with only the colours of `indices` and `transparent`.
fn own_palette(palette: Option<&[u8]>, indices: &[u8], transparent: Option<u8>) -> Option<Vec<u8>> {
    let mut palette = palette?.to_vec();
    let mut used = [false; 256];
    mark_used(&mut used, indices, transparent);
    zero_unused(&mut palette, &used);
    Some(palette)
}

/// A frame with what it looks like and when, and nothing else.
fn copy_frame<'a>(frame: &'a gif::Frame<'_>) -> gif::Frame<'a> {
    if frame.width == 0 || frame.height == 0 {
        return empty_frame(frame.delay);
    }
    gif::Frame {
        delay: frame.delay,
        dispose: frame.dispose,
        transparent: frame.transparent,
        needs_user_input: false,
        top: frame.top,
        left: frame.left,
        width: frame.width,
        height: frame.height,
        // The decoder hands over rows in display order.
        interlaced: false,
        palette: own_palette(frame.palette.as_deref(), &frame.buffer, frame.transparent),
        buffer: Cow::Borrowed(&frame.buffer),
    }
}

/// A frame that draws nothing for `delay`: one transparent pixel, with its own palette in case
/// the GIF has no global one.
fn empty_frame(delay: u16) -> gif::Frame<'static> {
    gif::Frame {
        delay,
        dispose: gif::DisposalMethod::Keep,
        transparent: Some(0),
        width: 1,
        height: 1,
        palette: Some(vec![0; 6]),
        buffer: Cow::Owned(vec![0]),
        ..gif::Frame::default()
    }
}

/// The source coordinate a target pixel samples: the one under its centre.
fn source_of(target: u32, source_len: u32, target_len: u32) -> u32 {
    ((2 * u64::from(target) + 1) * u64::from(source_len) / (2 * u64::from(target_len))) as u32
}

/// The first target pixel whose centre falls at or after source coordinate `source`, so frames
/// that tile the source tile the target too.
fn first_target(source: u32, source_len: u32, target_len: u32) -> u32 {
    let numerator = 2 * u64::from(source) * u64::from(target_len);
    let numerator = numerator.saturating_sub(u64::from(source_len));
    numerator.div_ceil(2 * u64::from(source_len)) as u32
}

/// A frame scaled down by picking the nearest pixel. Palette indices can't be blended without
/// quantising every frame again, and animations this large are rare enough not to deserve it.
fn scale_frame(
    frame: &gif::Frame<'_>,
    canvas: (u32, u32),
    target: (u32, u32),
) -> gif::Frame<'static> {
    let (left, top) = (u32::from(frame.left), u32::from(frame.top));
    let (width, height) = (u32::from(frame.width), u32::from(frame.height));
    let x0 = first_target(left, canvas.0, target.0);
    let x1 = first_target(left + width, canvas.0, target.0).min(target.0);
    let y0 = first_target(top, canvas.1, target.1);
    let y1 = first_target(top + height, canvas.1, target.1).min(target.1);
    if x1 <= x0 || y1 <= y0 {
        return empty_frame(frame.delay);
    }
    let mut buffer = Vec::with_capacity(((x1 - x0) * (y1 - y0)) as usize);
    for y in y0..y1 {
        // Never below the frame's corner, by how `first_target` chose the range.
        let row = source_of(y, canvas.1, target.1).saturating_sub(top) as usize
            * usize::from(frame.width);
        for x in x0..x1 {
            let column = source_of(x, canvas.0, target.0).saturating_sub(left) as usize;
            buffer.push(frame.buffer.get(row + column).copied().unwrap_or(0));
        }
    }
    let palette = own_palette(frame.palette.as_deref(), &buffer, frame.transparent);
    gif::Frame {
        delay: frame.delay,
        dispose: frame.dispose,
        transparent: frame.transparent,
        needs_user_input: false,
        // Both fit: the target is at most 4,096 pixels on a side.
        left: x0 as u16,
        top: y0 as u16,
        width: (x1 - x0) as u16,
        height: (y1 - y0) as u16,
        interlaced: false,
        palette,
        buffer: Cow::Owned(buffer),
    }
}

/// The first frame drawn on a transparent canvas, as RGBA.
fn first_frame(bytes: &[u8], scan: &GifScan, deadline: &Deadline) -> Result<Pixels, MediaError> {
    let mut decoder = decoder(bytes, scan, deadline)?;
    let global_palette = decoder.global_palette().map(<[u8]>::to_vec);
    let frame = decoder
        .read_next_frame()
        .map_err(|e| decoding_error(e, deadline))?
        .ok_or_else(|| MediaError::unreadable("GIF without frames"))?;
    let palette = frame
        .palette
        .as_deref()
        .or(global_palette.as_deref())
        .ok_or_else(|| MediaError::unreadable("GIF frame without a palette"))?;
    let (canvas_width, canvas_height) = (scan.width as usize, scan.height as usize);
    let mut data = vec![0; canvas_width * canvas_height * 4];
    let (left, top, width) = (
        usize::from(frame.left),
        usize::from(frame.top),
        usize::from(frame.width),
    );
    for (y, row) in frame.buffer.chunks_exact(width.max(1)).enumerate() {
        let canvas_y = top + y;
        if canvas_y >= canvas_height {
            break;
        }
        for (x, &index) in row.iter().enumerate() {
            let canvas_x = left + x;
            if canvas_x >= canvas_width || Some(index) == frame.transparent {
                continue;
            }
            // Indices past the palette show as black, as browsers draw them.
            let colour = palette
                .get(usize::from(index) * 3..usize::from(index) * 3 + 3)
                .unwrap_or(&[0, 0, 0]);
            let at = (canvas_y * canvas_width + canvas_x) * 4;
            data[at..at + 3].copy_from_slice(colour);
            data[at + 3] = 255;
        }
    }
    Ok(Pixels::new(scan.width, scan.height, 4, data))
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;
    use crate::probe::scan_gif;

    /// An animated GIF of `frames` frames of 64 × 48 stripes.
    fn animation(frames: usize) -> Vec<u8> {
        let mut out = Vec::new();
        let palette = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
        let mut encoder = gif::Encoder::new(&mut out, 64, 48, &palette).unwrap();
        for i in 0..frames {
            let indices: Vec<u8> = (0..64 * 48).map(|p| ((p / 64 + i) % 4) as u8).collect();
            let frame = gif::Frame {
                width: 64,
                height: 48,
                delay: 10,
                buffer: indices.into(),
                ..gif::Frame::default()
            };
            encoder.write_frame(&frame).unwrap();
        }
        drop(encoder);
        out
    }

    #[test]
    fn a_rebuilt_animation_may_not_outgrow_its_budget() {
        let bytes = animation(3);
        let scan = scan_gif(&bytes, u32::MAX).unwrap();
        let open = Deadline::new(None);
        let rebuilt = rebuild(
            &bytes,
            &scan,
            (64, 48),
            &open,
            rebuilt_capacity(bytes.len()),
        );
        assert!(rebuilt.unwrap().len() <= rebuilt_capacity(bytes.len()));
        assert!(matches!(
            rebuild(&bytes, &scan, (64, 48), &open, bytes.len() / 2),
            Err(MediaError::Unreadable { .. })
        ));
    }

    #[test]
    fn the_deadline_is_checked_between_frames() {
        let checks = |frames: usize| {
            let bytes = animation(frames);
            let deadline = Deadline::new(None);
            process(&bytes, &scan_gif(&bytes, u32::MAX).unwrap(), &deadline).unwrap();
            deadline.checks()
        };
        assert!(
            checks(12) >= checks(2) + 10,
            "{} and {}",
            checks(12),
            checks(2)
        );
    }

    #[test]
    fn frames_decode_through_the_deadline() {
        let bytes = animation(2);
        let scan = scan_gif(&bytes, u32::MAX).unwrap();
        let passed = Deadline::new(Some(Instant::now()));
        assert!(matches!(
            first_frame(&bytes, &scan, &passed),
            Err(MediaError::TooSlow)
        ));
        let open = Deadline::new(None);
        assert!(first_frame(&bytes, &scan, &open).is_ok());
    }

    #[test]
    fn scaled_frames_tile_the_target_as_they_tiled_the_source() {
        for (source_len, target_len) in [(5000, 4096), (20, 16), (16_384, 4096), (4097, 4096)] {
            // Every target pixel samples a source pixel inside the canvas.
            assert!(source_of(target_len - 1, source_len, target_len) < source_len);
            // Cutting the source anywhere cuts the target where the samples change sides.
            for cut in [
                0,
                1,
                source_len / 3,
                source_len / 2,
                source_len - 1,
                source_len,
            ] {
                let start = first_target(cut, source_len, target_len);
                if start < target_len {
                    assert!(source_of(start, source_len, target_len) >= cut);
                }
                if start > 0 {
                    assert!(source_of(start - 1, source_len, target_len) < cut);
                }
            }
            assert_eq!(first_target(0, source_len, target_len), 0);
            assert_eq!(first_target(source_len, source_len, target_len), target_len);
        }
    }
}
