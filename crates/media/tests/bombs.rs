//! Image bombs: tiny files whose headers claim enormous images or endless animations. Each must
//! be refused from its header, quickly, while the allocator is capped a few megabytes above what
//! the test already uses: any large allocation would abort the test binary.

mod common;

use std::alloc::System;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use beacon_media::{ImageFormat, ImageLimits, MediaError, process_image};
use cap::Cap;
use common::*;

#[global_allocator]
static ALLOCATOR: Cap<System> = Cap::new(System, usize::MAX);

/// The cap is process-wide, so the tests take turns.
static TURN: Mutex<()> = Mutex::new(());

/// Headroom above the memory in use before the call.
const HEADROOM: usize = 4 << 20;

/// Processes `bytes` under the cap and returns why it was refused.
fn refuse(bytes: &[u8], format: ImageFormat) -> MediaError {
    let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    ALLOCATOR
        .set_limit(ALLOCATOR.allocated() + HEADROOM)
        .unwrap();
    let start = Instant::now();
    let result = process_image(bytes, format, &ImageLimits::default());
    let elapsed = start.elapsed();
    ALLOCATOR.set_limit(usize::MAX).unwrap();
    // Generous for an unoptimised build; refusing takes microseconds in release.
    assert!(
        elapsed < Duration::from_millis(250),
        "{format:?} took {elapsed:?}"
    );
    result.expect_err("the bomb is refused")
}

#[test]
fn the_cap_is_enforced() {
    // Without this, a bomb test could pass only because the cap did nothing.
    let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    ALLOCATOR
        .set_limit(ALLOCATOR.allocated() + HEADROOM)
        .unwrap();
    let mut big = Vec::<u8>::new();
    let refused = big.try_reserve_exact(HEADROOM * 2).is_err();
    ALLOCATOR.set_limit(usize::MAX).unwrap();
    assert!(refused);
}

fn png_header(width: u32, height: u32) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    // A few bytes of image data, then the end.
    out.extend_from_slice(b"\0\0\0\x08IDAT\x78\x9c\x63\x60\0\0\0\x02\0\0\0\0");
    out.extend_from_slice(b"\0\0\0\0IEND\xaeB`\x82");
    out
}

fn jpeg_header(width: u16, height: u16) -> Vec<u8> {
    let mut out = vec![0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 8];
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&[3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    out.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x0C, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);
    out.extend_from_slice(&[0x12; 64]);
    out.extend_from_slice(&[0xFF, 0xD9]);
    out
}

/// `jpeg_header` with a decoy: a tiny frame and scan header first, wrapped after `marker` as if
/// the marker had a segment. A reader that takes RST, SOI or TEM to stand alone finds the decoy;
/// zune-jpeg reads a length after them, skips it, and finds the real frame.
fn jpeg_with_decoy(marker: u8, width: u16, height: u16) -> Vec<u8> {
    let decoy_frame = [0xFF, 0xC0, 0x00, 0x0B, 8, 0, 8, 0, 8, 1, 1, 0x11, 0];
    let decoy_scan = [0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 63, 0];
    let mut out = vec![0xFF, 0xD8, 0xFF, marker];
    out.extend_from_slice(&(2 + decoy_frame.len() as u16 + decoy_scan.len() as u16).to_be_bytes());
    out.extend_from_slice(&decoy_frame);
    out.extend_from_slice(&decoy_scan);
    out.extend_from_slice(&jpeg_header(width, height)[2..]);
    out
}

fn riff_chunk(fourcc: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = fourcc.to_vec();
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
    out
}

fn webp_file(chunks: &[Vec<u8>]) -> Vec<u8> {
    let body = chunks.concat();
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&(4 + body.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&body);
    out
}

/// A VP8X chunk: `flags`, then the canvas size.
fn vp8x(flags: u8, width: u32, height: u32) -> Vec<u8> {
    let mut data = vec![flags, 0, 0, 0];
    data.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
    data.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    riff_chunk(b"VP8X", &data)
}

/// A VP8 chunk whose key frame header claims `width` × `height`, with a few bytes of data.
fn vp8(width: u16, height: u16) -> Vec<u8> {
    let mut data = vec![0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A];
    data.extend_from_slice(&width.to_le_bytes());
    data.extend_from_slice(&height.to_le_bytes());
    data.extend_from_slice(&[0; 16]);
    riff_chunk(b"VP8 ", &data)
}

/// An animation frame of `width` × `height` at the origin, holding `chunks`.
fn anmf(width: u32, height: u32, chunks: &[Vec<u8>]) -> Vec<u8> {
    let mut data = vec![0; 6];
    data.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
    data.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    data.extend_from_slice(&[100, 0, 0, 0]);
    data.extend_from_slice(&chunks.concat());
    riff_chunk(b"ANMF", &data)
}

/// A VP8 chunk holding a flat key frame: zeroed partitions, large enough for every macroblock.
fn vp8_flat(width: u16, height: u16) -> Vec<u8> {
    vp8_padded(width, height, 0)
}

/// `vp8_flat` with `padding` more zeros in its last partition, which the decoder reads whole.
fn vp8_padded(width: u16, height: u16, padding: usize) -> Vec<u8> {
    let partition = 16 + usize::from(width) * usize::from(height) / 256;
    let tag = (1_u32 << 4) | ((partition as u32) << 5);
    let len = 10 + 2 * partition + padding;
    let mut out = b"VP8 ".to_vec();
    out.extend_from_slice(&(len as u32).to_le_bytes());
    out.extend_from_slice(&tag.to_le_bytes()[..3]);
    out.extend_from_slice(&[0x9D, 0x01, 0x2A]);
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.resize(8 + len + len % 2, 0);
    out
}

/// A lossless WebP of `stream`, a bitstream for `width` × `height` without its header.
fn webp_lossless(width: u16, height: u16, stream: &[u8]) -> Vec<u8> {
    let header = u32::from(width - 1) | u32::from(height - 1) << 14;
    let data = [&[0x2F][..], &header.to_le_bytes(), stream].concat();
    webp_file(&[riff_chunk(b"VP8L", &data)])
}

/// A lossy WebP whose alpha is `stream`, losslessly compressed.
fn webp_alpha(width: u16, height: u16, stream: &[u8]) -> Vec<u8> {
    let alpha = [&[0x01][..], stream].concat();
    webp_file(&[
        vp8x(0x10, width.into(), height.into()),
        riff_chunk(b"ALPH", &alpha),
        vp8_flat(width, height),
    ])
}

fn webp_lossless_header(width: u32, height: u32) -> Vec<u8> {
    let bits = (width - 1) | (height - 1) << 14;
    let mut data = vec![0x2F];
    data.extend_from_slice(&bits.to_le_bytes());
    data.extend_from_slice(&[0; 16]);
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&(4 + 8 + data.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WEBPVP8L");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&data);
    out
}

fn webp_extended_header(width: u32, height: u32) -> Vec<u8> {
    let mut out = b"RIFF\x1e\0\0\0WEBPVP8X\x0a\0\0\0\x10\0\0\0".to_vec();
    out.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
    out.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    out
}

/// A GIF of `frames` descriptors, each with a stub of image data that is never decoded.
fn gif_frames(screen: (u16, u16), frame: (u16, u16), frames: usize) -> Vec<u8> {
    let mut out = b"GIF89a".to_vec();
    out.extend_from_slice(&screen.0.to_le_bytes());
    out.extend_from_slice(&screen.1.to_le_bytes());
    out.extend_from_slice(&[0x80, 0, 0, 0, 0, 0, 255, 255, 255]);
    for _ in 0..frames {
        out.extend_from_slice(&[0x2C, 0, 0, 0, 0]);
        out.extend_from_slice(&frame.0.to_le_bytes());
        out.extend_from_slice(&frame.1.to_le_bytes());
        out.extend_from_slice(&[0, 2, 1, 0x44, 0]);
    }
    out.push(0x3B);
    out
}

#[test]
fn huge_dimensions_in_tiny_files_are_refused() {
    let cases = [
        (ImageFormat::Png, png_header(100_000, 100_000)),
        (ImageFormat::Png, png_header(1 << 30, 1)),
        // The largest size PNG allows, at 8 and 16 bits: the estimate mustn't overflow.
        (
            ImageFormat::Png,
            png_header(i32::MAX as u32, i32::MAX as u32),
        ),
        (ImageFormat::Png, {
            let mut deep = png_header(i32::MAX as u32, i32::MAX as u32);
            deep[24] = 16;
            deep
        }),
        (ImageFormat::Jpeg, jpeg_header(65_535, 65_535)),
        (ImageFormat::Jpeg, jpeg_header(16_385, 8)),
        (ImageFormat::WebP, webp_lossless_header(16_384, 16_384)),
        (ImageFormat::WebP, webp_extended_header(1 << 24, 1 << 24)),
        (ImageFormat::Gif, gif_frames((65_535, 65_535), (1, 1), 1)),
        // A small screen with a frame far larger than it: the canvas grows to hold the frame.
        (ImageFormat::Gif, gif_frames((1, 1), (65_535, 65_535), 1)),
    ];
    for (format, bytes) in cases {
        assert!(bytes.len() < 200, "a tiny file");
        let error = refuse(&bytes, format);
        assert!(
            matches!(error, MediaError::TooLarge { .. }),
            "{format:?}: {error:?}"
        );
    }
}

#[test]
fn claims_within_the_limits_that_the_file_is_too_small_for_are_refused() {
    // 8,000 × 8,000 is exactly 64 megapixels: allowed, but a few dozen bytes can't hold it, and
    // decoding would allocate hundreds of megabytes first.
    for (format, bytes) in [
        (ImageFormat::Png, png_header(8000, 8000)),
        (ImageFormat::Jpeg, jpeg_header(8000, 8000)),
        // Padding after the end marker isn't image data, however much of it there is.
        (
            ImageFormat::Jpeg,
            [jpeg_header(8000, 8000), vec![0; 400_000]].concat(),
        ),
    ] {
        let error = refuse(&bytes, format);
        assert!(
            matches!(error, MediaError::Unreadable { .. }),
            "{format:?}: {error:?}"
        );
    }
}

#[test]
fn headers_the_decoder_reads_another_way_are_checked_its_way() {
    // The frame checked against the limits must be the one the decoder allocates for.
    for marker in [0xD0, 0xD7, 0xD8, 0x01] {
        let bytes = jpeg_with_decoy(marker, 16_384, 16_384);
        let error = refuse(&bytes, ImageFormat::Jpeg);
        assert!(
            matches!(
                error,
                MediaError::TooLarge {
                    width: 16_384,
                    height: 16_384,
                    ..
                }
            ),
            "marker {marker:#04X}: {error:?}"
        );
    }

    // A WebP canvas of one pixel around a lossy bitstream that claims 16,383²: image-webp
    // allocates for the bitstream's size before comparing it with the canvas.
    let huge = || vp8(16_383, 16_383);
    let alpha = || riff_chunk(b"ALPH", &[0, 0]);
    let anim = || riff_chunk(b"ANIM", &[0; 6]);
    for bytes in [
        webp_file(&[vp8x(0, 1, 1), huge()]),
        webp_file(&[vp8x(0x10, 1, 1), alpha(), huge()]),
        webp_file(&[vp8x(0x02, 1, 1), anim(), anmf(1, 1, &[huge()])]),
        webp_file(&[vp8x(0x12, 1, 1), anim(), anmf(1, 1, &[alpha(), huge()])]),
    ] {
        assert!(bytes.len() < 200, "a tiny file");
        let error = refuse(&bytes, ImageFormat::WebP);
        assert!(matches!(error, MediaError::Unreadable { .. }), "{error:?}");
    }
}

#[test]
fn lossless_webps_with_too_many_prefix_code_groups_are_refused() {
    // image-webp builds every group a stream asks for, up to 65,536 of them, before decoding a
    // pixel; encoders write at most 2,600.
    for groups in [65_536, 4097] {
        let stream = lossless_groups(4, 4, (groups - 1) as u16, false);
        for (what, bytes) in [
            ("image", webp_lossless(4, 4, &stream)),
            ("alpha", webp_alpha(4, 4, &stream)),
        ] {
            let error = refuse(&bytes, ImageFormat::WebP);
            assert!(
                matches!(error, MediaError::Unreadable { .. }),
                "{groups} groups in the {what}: {error:?}"
            );
        }
    }
}

#[test]
fn lossless_webps_at_the_group_limit_stay_under_their_estimate() {
    // 4,096 groups, each with the largest tables the decoder builds.
    let stream = lossless_groups(4, 4, 4095, true);
    for (what, bytes) in [
        ("image", webp_lossless(4, 4, &stream)),
        ("alpha", webp_alpha(4, 4, &stream)),
    ] {
        let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let estimate = beacon_media::probe(&bytes, ImageFormat::WebP)
            .unwrap()
            .memory_estimate as usize;
        let before = ALLOCATOR.allocated();
        ALLOCATOR.set_limit(before + estimate).unwrap();
        let result = process_image(&bytes, ImageFormat::WebP, &ImageLimits::default());
        ALLOCATOR.set_limit(usize::MAX).unwrap();
        println!(
            "{what}: peak {} KiB over {} KiB before, estimate {} KiB",
            (ALLOCATOR.max_allocated() - before) / 1024,
            before / 1024,
            estimate / 1024
        );
        assert!(result.is_ok(), "the {what}: {result:?}");
    }
}

#[test]
fn png_image_data_far_beyond_what_its_pixels_need_is_refused() {
    // Empty deflate blocks that each bring their own Huffman codes take the decoder time and draw
    // nothing: 93 MiB of them kept a 100 × 100 PNG decoding for 14 seconds. More image data than
    // twice the pixels' rows and a megabyte is refused from the chunk headers.
    let blocks = empty_deflate_blocks();
    let bytes = png_opening_with(100, 100, &blocks.repeat((5 << 18) / blocks.len()), None);
    let error = refuse(&bytes, ImageFormat::Png);
    assert!(matches!(error, MediaError::Unreadable { .. }), "{error:?}");
}

#[test]
fn lossy_webp_data_is_held_once() {
    // A lossy frame's last partition is the rest of its chunk. image-webp read it into a buffer
    // that grew as it went and then copied it, holding it up to three times over; the patched
    // decoder reads it once, into a buffer of its size (vendor/image-webp/BEACON-PATCH.md).
    let padding = 32 << 20;
    // Under the turn: a large allocation would fail while another test caps the allocator.
    let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let bytes = webp_file(&[vp8_padded(64, 64, padding)]);
    let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&bytes)).unwrap();
    let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
    ALLOCATOR
        .set_limit(ALLOCATOR.allocated() + padding + HEADROOM)
        .unwrap();
    let result = decoder.read_image(&mut pixels);
    ALLOCATOR.set_limit(usize::MAX).unwrap();
    result.expect("decoded with one copy of its data");
}

#[test]
fn lossy_webp_data_far_beyond_its_pixels_is_refused() {
    // 95 MiB of padding made a 16 × 16 image take 223 MiB. More lossy data than 4 bytes a pixel and
    // a megabyte is refused from the chunk headers, in a still or an animation's first frame.
    let padding = 2 << 20;
    // Made under the turn: a large allocation would fail while another test caps the allocator.
    let files = {
        let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        [
            webp_file(&[vp8_padded(16, 16, 95 << 20)]),
            webp_file(&[vp8x(0, 16, 16), vp8_padded(16, 16, padding)]),
            webp_file(&[
                vp8x(0x02, 16, 16),
                riff_chunk(b"ANIM", &[0; 6]),
                anmf(16, 16, &[vp8_padded(16, 16, padding)]),
            ]),
        ]
    };
    for bytes in files {
        let error = refuse(&bytes, ImageFormat::WebP);
        assert!(matches!(error, MediaError::Unreadable { .. }), "{error:?}");
    }
}

#[test]
fn lossy_webp_data_up_to_its_limit_stays_under_its_estimate() {
    // A chunk of exactly 4 bytes a pixel and a megabyte, nearly all of it last partition.
    let (width, height) = (1024_u16, 1024_u16);
    let pixels = usize::from(width) * usize::from(height);
    let partition = 16 + pixels / 256;
    let padding = 4 * pixels + (1 << 20) - 10 - 2 * partition;
    let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let bytes = webp_file(&[vp8_padded(width, height, padding)]);
    let estimate = beacon_media::probe(&bytes, ImageFormat::WebP)
        .unwrap()
        .memory_estimate as usize;
    ALLOCATOR
        .set_limit(ALLOCATOR.allocated() + estimate)
        .unwrap();
    let result = process_image(&bytes, ImageFormat::WebP, &ImageLimits::default());
    ALLOCATOR.set_limit(usize::MAX).unwrap();
    assert!(result.is_ok(), "{result:?}");
}

#[test]
fn endless_animations_are_refused() {
    // A hundred thousand frames: counting stops one past the limit.
    let bytes = gif_frames((1, 1), (1, 1), 100_000);
    let error = refuse(&bytes, ImageFormat::Gif);
    assert_eq!(
        error,
        MediaError::TooManyFrames {
            frames: 1001,
            max_frames: 1000
        }
    );

    // Fewer frames, but more pixels across them than the 250 megapixels allowed: 300 × 1
    // megapixel.
    let bytes = gif_frames((1000, 1000), (1000, 1000), 300);
    let error = refuse(&bytes, ImageFormat::Gif);
    assert_eq!(
        error,
        MediaError::AnimationTooLarge {
            megapixels: 300,
            max_megapixels: 250
        }
    );
}

#[test]
fn a_real_image_passes_under_its_own_estimate() {
    // Not a bomb: the estimate the server budgets with covers what processing really takes.
    let extras = JpegExtras {
        progressive: true,
        ..JpegExtras::everything(6)
    };
    for (format, bytes) in [
        (ImageFormat::Jpeg, jpeg(800, 600, &extras)),
        (
            ImageFormat::Png,
            png(500, 400, 4, &pattern(500, 400, 4), &PngExtras::default()),
        ),
    ] {
        let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let estimate = beacon_media::probe(&bytes, format).unwrap().memory_estimate as usize;
        ALLOCATOR
            .set_limit(ALLOCATOR.allocated() + estimate)
            .unwrap();
        let result = process_image(&bytes, format, &ImageLimits::default());
        ALLOCATOR.set_limit(usize::MAX).unwrap();
        assert!(result.is_ok(), "{format:?}: {result:?}");
    }
}
