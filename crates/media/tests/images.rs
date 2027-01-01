//! `process_image` end to end, on fixtures generated here.

mod common;

use std::time::{Duration, Instant};

use base64::Engine as _;
use beacon_media::{
    ImageFormat, ImageLimits, MediaError, ProcessedImage, VariantName, probe, process_image,
};
use common::*;

fn process(bytes: &[u8], format: ImageFormat) -> ProcessedImage {
    process_image(bytes, format, &ImageLimits::default()).expect("the image is processed")
}

/// The quadrant colour a pixel shows: [`pattern`] paints red, green, blue and yellow quadrants.
fn colour(pixel: [u8; 4]) -> char {
    match pixel {
        [r, g, b, _] if r > 150 && g > 150 && b < 120 => 'Y',
        [r, g, b, _] if r > 150 && g < 110 && b < 110 => 'R',
        [r, g, b, _] if g > 150 && r < 110 && b < 110 => 'G',
        [r, g, b, _] if b > 150 && r < 110 && g < 110 => 'B',
        other => panic!("no quadrant colour in {other:?}"),
    }
}

/// The colours near the top-left, top-right, bottom-left and bottom-right corners.
fn corners(image: &Decoded) -> [char; 4] {
    let (w, h) = (image.width, image.height);
    let (x0, y0, x1, y1) = (w / 8, h / 8, w - 1 - w / 8, h - 1 - h / 8);
    [
        colour(image.rgba(x0, y0)),
        colour(image.rgba(x1, y0)),
        colour(image.rgba(x0, y1)),
        colour(image.rgba(x1, y1)),
    ]
}

/// Checks the variants' names, order, sizes and content types, and that each decodes to the size
/// it reports.
fn assert_variants(image: &ProcessedImage, sizes: [(u32, u32); 3], content_type: &str) {
    let names: Vec<_> = image.variants.iter().map(|v| v.name).collect();
    assert_eq!(names, VariantName::ALL);
    for (variant, (width, height)) in image.variants.iter().zip(sizes) {
        assert_eq!(
            (variant.width, variant.height),
            (width, height),
            "{:?}",
            variant.name
        );
        assert_eq!(variant.content_type, content_type, "{:?}", variant.name);
        if content_type != "image/gif" {
            let decoded = decode(&variant.bytes);
            assert_eq!(
                (decoded.width, decoded.height),
                (width, height),
                "{:?}",
                variant.name
            );
        }
    }
    assert_eq!((image.width, image.height), sizes[0]);
}

#[test]
fn small_images_are_never_scaled_up() {
    let image = process(&jpeg(300, 200, &JpegExtras::default()), ImageFormat::Jpeg);
    assert_variants(&image, [(300, 200); 3], "image/jpeg");
    assert!(!image.animated);
}

#[test]
fn large_images_are_scaled_to_each_variant() {
    let image = process(&jpeg(4500, 60, &JpegExtras::default()), ImageFormat::Jpeg);
    assert_variants(&image, [(4096, 55), (1600, 21), (400, 5)], "image/jpeg");

    let tall = process(&jpeg(40, 2000, &JpegExtras::default()), ImageFormat::Jpeg);
    assert_variants(&tall, [(40, 2000), (32, 1600), (8, 400)], "image/jpeg");
}

/// IJG's standard luminance quantisation table, in zigzag order as JPEG files store it.
const STANDARD_LUMINANCE: [u16; 64] = [
    16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40, 26, 24, 22, 22, 24, 49, 35, 37,
    29, 40, 58, 51, 61, 60, 57, 51, 56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81,
    87, 95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
];

/// The first quantisation table of a JPEG, and the sampling factors of its components.
fn quantisation_and_sampling(bytes: &[u8]) -> (Vec<u16>, Vec<u8>) {
    let (mut table, mut sampling) = (Vec::new(), Vec::new());
    let mut at = 2;
    while at + 4 <= bytes.len() && bytes[at] == 0xFF {
        let marker = bytes[at + 1];
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        let segment = &bytes[at + 4..at + 2 + length];
        if marker == 0xDB && table.is_empty() {
            assert_eq!(segment[0] >> 4, 0, "8-bit tables");
            table = segment[1..65].iter().map(|&q| u16::from(q)).collect();
        }
        if marker == 0xC0 {
            sampling = segment[6..].chunks(3).map(|c| c[1]).collect();
        }
        if marker == 0xDA {
            break;
        }
        at += 2 + length;
    }
    (table, sampling)
}

#[test]
fn full_looks_lossless() {
    let image = process(&jpeg(256, 256, &JpegExtras::default()), ImageFormat::Jpeg);
    let (table, sampling) = quantisation_and_sampling(&image.variant(VariantName::Full).bytes);
    // Quality 88 scales the standard table to 24 %; every step must be at least that fine.
    for (step, standard) in table.iter().zip(STANDARD_LUMINANCE) {
        let at_88 = ((standard * 24 + 50) / 100).max(1);
        assert!(
            *step <= at_88,
            "step {step} is coarser than quality 88's {at_88}"
        );
    }
    // No chroma subsampling.
    assert_eq!(sampling, [0x11, 0x11, 0x11]);

    // And the pixels stay close to the original.
    let original = decode(&jpeg(256, 256, &JpegExtras::default()));
    let full = decode(&image.variant(VariantName::Full).bytes);
    let error: u64 = original
        .pixels
        .iter()
        .zip(&full.pixels)
        .map(|(a, b)| u64::from(a.abs_diff(*b)))
        .sum();
    let mean = error as f64 / original.pixels.len() as f64;
    assert!(mean < 2.5, "mean error {mean}");
}

#[test]
fn jpeg_metadata_is_removed_and_orientation_applied() {
    let original = jpeg(120, 80, &JpegExtras::everything(6));
    for secret in [
        &b"BEACON-GPS-SECRET"[..],
        b"BEACON-XMP-SECRET",
        b"BEACON-IPTC-SECRET",
    ] {
        assert!(
            contains(&original, secret),
            "the fixture carries {secret:?}"
        );
    }
    let image = process(&original, ImageFormat::Jpeg);
    // Rotated a quarter turn: 120 × 80 becomes 80 × 120.
    assert_variants(&image, [(80, 120); 3], "image/jpeg");
    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, variant.name.as_str());
        // JFIF, the ICC profile, tables, the frame and the scan: no APP1 (EXIF, XMP), APP13
        // (IPTC) or comment.
        for marker in jpeg_markers(&variant.bytes) {
            assert!(
                matches!(marker, 0xE0 | 0xE2 | 0xDB | 0xC0 | 0xC4 | 0xDA),
                "{:?} has marker {marker:#04X}",
                variant.name
            );
        }
        assert!(after_jpeg_end(&variant.bytes).is_empty());
        assert_eq!(corners(&decode(&variant.bytes)), ['B', 'R', 'Y', 'G']);
    }
}

#[test]
fn every_exif_orientation_is_applied() {
    // The pattern's corners: red, green, blue, yellow.
    let expected = [
        (1, (64, 32), ['R', 'G', 'B', 'Y']),
        (2, (64, 32), ['G', 'R', 'Y', 'B']),
        (3, (64, 32), ['Y', 'B', 'G', 'R']),
        (4, (64, 32), ['B', 'Y', 'R', 'G']),
        (5, (32, 64), ['R', 'B', 'G', 'Y']),
        (6, (32, 64), ['B', 'R', 'Y', 'G']),
        (7, (32, 64), ['Y', 'G', 'B', 'R']),
        (8, (32, 64), ['G', 'Y', 'R', 'B']),
    ];
    for (orientation, size, colours) in expected {
        let extras = JpegExtras {
            orientation: Some(orientation),
            ..JpegExtras::default()
        };
        let image = process(&jpeg(64, 32, &extras), ImageFormat::Jpeg);
        assert_eq!(
            (image.width, image.height),
            size,
            "orientation {orientation}"
        );
        let full = decode(&image.variant(VariantName::Full).bytes);
        assert_eq!(corners(&full), colours, "orientation {orientation}");
    }
    // Values outside 1–8 are ignored.
    for orientation in [0, 9, 0xFFFF] {
        let extras = JpegExtras {
            orientation: Some(orientation),
            ..JpegExtras::default()
        };
        let image = process(&jpeg(64, 32, &extras), ImageFormat::Jpeg);
        assert_eq!(
            (image.width, image.height),
            (64, 32),
            "orientation {orientation}"
        );
    }
}

#[test]
fn orientation_is_applied_to_images_that_are_scaled_down() {
    let extras = JpegExtras {
        orientation: Some(6),
        ..JpegExtras::default()
    };
    let image = process(&jpeg(4400, 64, &extras), ImageFormat::Jpeg);
    assert_variants(&image, [(60, 4096), (23, 1600), (6, 400)], "image/jpeg");
}

#[test]
fn icc_profiles_keep_their_colour_and_lose_what_identifies_the_device() {
    let rgb = icc_profile(b"RGB ");
    let image = process(&jpeg(64, 48, &JpegExtras::everything(1)), ImageFormat::Jpeg);
    for variant in &image.variants {
        let kept = decode(&variant.bytes).icc;
        assert_sanitised(kept.as_deref().expect("a profile"), &rgb);
        assert_no_secrets(&variant.bytes, variant.name.as_str());
    }

    let gray = icc_profile(b"GRAY");
    let extras = JpegExtras {
        icc: Some(gray.clone()),
        grayscale: true,
        ..JpegExtras::default()
    };
    let image = process(&jpeg(64, 48, &extras), ImageFormat::Jpeg);
    let full = decode(&image.variant(VariantName::Full).bytes);
    assert_eq!(full.channels, 1);
    assert_sanitised(full.icc.as_deref().expect("a profile"), &gray);

    let pixels = pattern(64, 48, 4);
    let extras = PngExtras {
        icc: Some(rgb.clone()),
        ..PngExtras::default()
    };
    let image = process(&png(64, 48, 4, &pixels, &extras), ImageFormat::Png);
    for variant in &image.variants {
        let kept = decode(&variant.bytes).icc;
        assert_sanitised(kept.as_deref().expect("a profile"), &rgb);
        assert_no_secrets(&variant.bytes, variant.name.as_str());
    }
}

#[test]
fn a_sanitised_profile_leaves_the_pixels_as_they_were() {
    // Pixels aren't converted between profiles: the image comes out the same with its original
    // profile as with the rebuilt one, whose colour tags are the original's.
    let with = |icc: Vec<u8>| {
        let extras = JpegExtras {
            icc: Some(icc),
            ..JpegExtras::default()
        };
        let image = process(&jpeg(64, 48, &extras), ImageFormat::Jpeg);
        decode(&image.variant(VariantName::Full).bytes)
    };
    let original = with(icc_profile(b"RGB "));
    let sanitised = original.icc.clone().expect("a profile");
    let again = with(sanitised.clone());
    assert_eq!(again.pixels, original.pixels);
    assert_eq!(again.icc, Some(sanitised));
}

#[test]
fn profiles_that_dont_fit_the_pixels_are_dropped() {
    let mut cmyk = icc_profile(b"RGB ");
    cmyk[16..20].copy_from_slice(b"CMYK");
    let mut device_link = icc_profile(b"RGB ");
    device_link[12..16].copy_from_slice(b"link");
    let mut wrong_size = icc_profile(b"RGB ");
    wrong_size[3] ^= 0x40;
    let mut no_signature = icc_profile(b"RGB ");
    no_signature[36..40].copy_from_slice(b"xxxx");
    for profile in [
        icc_profile(b"GRAY"),
        cmyk,
        device_link,
        wrong_size,
        no_signature,
    ] {
        let extras = JpegExtras {
            icc: Some(profile),
            ..JpegExtras::default()
        };
        let image = process(&jpeg(32, 32, &extras), ImageFormat::Jpeg);
        let full = decode(&image.variant(VariantName::Full).bytes);
        assert_eq!(full.icc, None);
        assert!(!contains(
            &image.variant(VariantName::Full).bytes,
            ICC_MARKER
        ));
    }
}

#[test]
fn png_profiles_too_large_to_inflate_quickly_are_dropped() {
    // The png crate inflates a profile in one go, which no deadline can interrupt, and empty
    // deflate blocks that each bring their own Huffman codes make that slow: 8 MiB of them took
    // over a second. Past 128 KiB, the profile goes and the image stays.
    let gray = icc_profile(b"GRAY");
    let iccp = |blocks: &[u8]| [&b"Beacon\0\0"[..], &zlib(blocks, &gray)].concat();
    let blocks = empty_deflate_blocks();
    let small = png_opening_with(64, 48, &[], Some(&iccp(&[])));
    let padded = iccp(&blocks.repeat((130 << 10) / blocks.len()));
    assert!(padded.len() > 128 << 10);
    let large = png_opening_with(64, 48, &[], Some(&padded));

    let kept = process(&small, ImageFormat::Png);
    let icc = decode(&kept.variant(VariantName::Full).bytes).icc;
    assert_sanitised(icc.as_deref().expect("a profile"), &gray);
    // The decoder skips a profile with a bad CRC and inflates the next, so a small one before
    // the large one changes nothing. (The signature and IHDR take 33 bytes.)
    let decoy = iccp(&[]);
    let mut smuggled = large.clone();
    let chunk = [
        &(decoy.len() as u32).to_be_bytes()[..],
        b"iCCP",
        &decoy,
        &[0; 4],
    ]
    .concat();
    smuggled.splice(33..33, chunk);
    for bytes in [large, smuggled] {
        let dropped = process(&bytes, ImageFormat::Png);
        assert_eq!((dropped.width, dropped.height), (64, 48));
        for variant in &dropped.variants {
            assert_eq!(decode(&variant.bytes).icc, None, "{:?}", variant.name);
        }
    }
}

#[test]
fn png_text_chunks_are_dropped_and_transparency_is_kept() {
    let pixels = pattern(64, 48, 4);
    let extras = PngExtras {
        icc: Some(icc_profile(b"RGB ")),
        exif: Some(exif_tiff(1)),
        text: true,
    };
    let original = png(64, 48, 4, &pixels, &extras);
    assert!(png_chunks(&original).iter().any(|chunk| chunk == "tEXt"));
    let image = process(&original, ImageFormat::Png);
    assert_variants(&image, [(64, 48); 3], "image/webp");
    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, variant.name.as_str());
        // The extended header, the ICC profile and the lossless bitstream: no EXIF or XMP.
        assert_eq!(webp_chunks(&variant.bytes), ["VP8X", "ICCP", "VP8L"]);
        // Nothing was scaled, so nothing was lost: the WebP is lossless.
        let decoded = decode(&variant.bytes);
        assert_eq!(decoded.channels, 4);
        assert_eq!(decoded.pixels, pixels, "{:?}", variant.name);
    }
}

#[test]
fn transparency_survives_scaling() {
    let pixels = pattern(600, 300, 4);
    let image = process(
        &png(600, 300, 4, &pixels, &PngExtras::default()),
        ImageFormat::Png,
    );
    assert_variants(&image, [(600, 300), (600, 300), (400, 200)], "image/webp");
    let thumb = decode(&image.variant(VariantName::Thumb).bytes);
    // Opaque on the left, fading out on the right.
    assert_eq!(thumb.rgba(10, 100)[3], 255);
    assert!(thumb.rgba(398, 100)[3] < 40, "{:?}", thumb.rgba(398, 100));
    let middle = thumb.rgba(300, 100);
    assert!((100..160).contains(&middle[3]), "{middle:?}");
    // Colour isn't darkened by the transparent pixels around it.
    assert_eq!(colour(thumb.rgba(300, 50)), 'G');
}

#[test]
fn colour_under_fully_transparent_pixels_is_cleared() {
    // An erased background or a redacted area keeps its colour under alpha 0, and lossless WebP
    // would keep it too. Every other column is transparent over planted magenta (or grey 200).
    let rgba: Vec<u8> = (0..64 * 64)
        .flat_map(|i| {
            if i % 2 == 0 {
                [255, 0, 255, 0]
            } else {
                [10, 120, 30, 255]
            }
        })
        .collect();
    let grey_alpha: Vec<u8> = (0..64 * 64)
        .flat_map(|i| if i % 2 == 0 { [200, 0] } else { [90, 255] })
        .collect();
    for (channels, pixels) in [(4, rgba), (2, grey_alpha)] {
        let image = process(
            &png(64, 64, channels, &pixels, &PngExtras::default()),
            ImageFormat::Png,
        );
        for variant in &image.variants {
            let decoded = decode(&variant.bytes);
            let mut transparent = 0;
            for y in 0..decoded.height {
                for x in 0..decoded.width {
                    let [r, g, b, a] = decoded.rgba(x, y);
                    if a == 0 {
                        transparent += 1;
                        assert_eq!([r, g, b], [0, 0, 0], "{:?} at ({x}, {y})", variant.name);
                    }
                }
            }
            assert!(transparent > 0, "{:?} keeps its transparency", variant.name);
        }
    }
}

#[test]
fn opaque_images_are_stored_as_jpeg() {
    // RGBA with every pixel opaque, grey, grey with alpha, and palette PNGs.
    let rgba: Vec<u8> = pattern(48, 32, 3)
        .chunks(3)
        .flat_map(|p| [p[0], p[1], p[2], 255])
        .collect();
    let image = process(
        &png(48, 32, 4, &rgba, &PngExtras::default()),
        ImageFormat::Png,
    );
    assert_variants(&image, [(48, 32); 3], "image/jpeg");
    assert_eq!(
        corners(&decode(&image.variant(VariantName::Full).bytes)),
        ['R', 'G', 'B', 'Y']
    );

    let gray: Vec<u8> = (0..48 * 32).map(|i| (i % 256) as u8).collect();
    let image = process(
        &png(48, 32, 1, &gray, &PngExtras::default()),
        ImageFormat::Png,
    );
    assert_variants(&image, [(48, 32); 3], "image/jpeg");
    assert_eq!(decode(&image.variant(VariantName::Full).bytes).channels, 1);

    let gray_alpha: Vec<u8> = gray.iter().flat_map(|&g| [g, 255]).collect();
    let image = process(
        &png(48, 32, 2, &gray_alpha, &PngExtras::default()),
        ImageFormat::Png,
    );
    assert_variants(&image, [(48, 32); 3], "image/jpeg");

    let gray_transparent: Vec<u8> = gray.iter().flat_map(|&g| [g, g]).collect();
    let image = process(
        &png(48, 32, 2, &gray_transparent, &PngExtras::default()),
        ImageFormat::Png,
    );
    assert_variants(&image, [(48, 32); 3], "image/webp");
    let full = decode(&image.variant(VariantName::Full).bytes);
    assert_eq!(full.rgba(5, 0), [5, 5, 5, 5]);

    // Palette PNGs, in stripes of red, green, blue and yellow: opaque, then with yellow made
    // transparent by a tRNS chunk.
    let palette = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0];
    let indices: Vec<u8> = (0..48 * 32).map(|i| (i % 48 / 12) as u8).collect();
    let image = process(
        &png_palette(48, 32, &palette, None, &indices),
        ImageFormat::Png,
    );
    assert_variants(&image, [(48, 32); 3], "image/jpeg");
    let full = decode(&image.variant(VariantName::Full).bytes);
    let stripes = [6, 18, 30, 42].map(|x| colour(full.rgba(x, 16)));
    assert_eq!(stripes, ['R', 'G', 'B', 'Y']);

    let image = process(
        &png_palette(48, 32, &palette, Some(&[255, 255, 255, 0]), &indices),
        ImageFormat::Png,
    );
    assert_variants(&image, [(48, 32); 3], "image/webp");
    let full = decode(&image.variant(VariantName::Full).bytes);
    assert_eq!(full.rgba(6, 16), [255, 0, 0, 255]);
    assert_eq!(full.rgba(42, 16)[3], 0);
}

#[test]
fn webp_exif_is_removed_and_orientation_applied() {
    let pixels = pattern(64, 32, 3);
    let icc = icc_profile(b"RGB ");
    let original = webp(64, 32, 3, &pixels, Some(exif_tiff(6)), Some(icc.clone()));
    assert!(contains(&original, b"BEACON-GPS-SECRET"));
    let image = process(&original, ImageFormat::WebP);
    assert_variants(&image, [(32, 64); 3], "image/jpeg");
    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, variant.name.as_str());
        let decoded = decode(&variant.bytes);
        assert_eq!(corners(&decoded), ['B', 'R', 'Y', 'G']);
        assert_sanitised(decoded.icc.as_deref().expect("a profile"), &icc);
    }

    // EXIF written with the JPEG-style prefix is read too.
    let mut prefixed = b"Exif\0\0".to_vec();
    prefixed.extend_from_slice(&exif_tiff(8));
    let image = process(
        &webp(64, 32, 3, &pixels, Some(prefixed), None),
        ImageFormat::WebP,
    );
    assert_eq!((image.width, image.height), (32, 64));

    let transparent = pattern(64, 32, 4);
    let image = process(
        &webp(64, 32, 4, &transparent, None, None),
        ImageFormat::WebP,
    );
    assert_variants(&image, [(64, 32); 3], "image/webp");
    assert_eq!(
        decode(&image.variant(VariantName::Full).bytes).pixels,
        transparent
    );
}

fn animation() -> Vec<GifFrame> {
    let mut second = GifFrame::stripes(20, 10, 1, 20);
    second.left = 10;
    second.top = 5;
    second.dispose = gif::DisposalMethod::Background;
    second.transparent = Some(3);
    let mut third = GifFrame::stripes(40, 30, 2, 30);
    third.dispose = gif::DisposalMethod::Previous;
    third.palette = Some(vec![0, 0, 0, 90, 90, 90, 180, 180, 180, 250, 250, 250]);
    vec![GifFrame::stripes(40, 30, 0, 10), second, third]
}

#[test]
fn animated_gifs_are_rebuilt_without_metadata() {
    let frames = animation();
    let original = gif(40, 30, &frames, Some(gif::Repeat::Infinite), true);
    assert!(contains(&original, b"XMP DataXMP"));
    let image = process(&original, ImageFormat::Gif);
    assert!(image.animated);
    assert_eq!((image.width, image.height), (40, 30));

    let full = image.variant(VariantName::Full);
    assert_eq!(full.content_type, "image/gif");
    assert_eq!((full.width, full.height), (40, 30));
    assert_no_secrets(&full.bytes, "full");
    let (screen, repeat, decoded) = decode_gif(&full.bytes);
    assert_eq!(screen, (40, 30));
    assert_eq!(repeat, gif::Repeat::Infinite);
    assert_eq!(decoded.len(), frames.len());
    for (out, frame) in decoded.iter().zip(&frames) {
        assert_eq!(
            (out.left, out.top, out.width, out.height),
            (frame.left, frame.top, frame.width, frame.height)
        );
        assert_eq!(out.delay, frame.delay);
        assert_eq!(out.dispose, frame.dispose);
        assert_eq!(out.transparent, frame.transparent);
        assert_eq!(out.indices, frame.indices);
    }
    // Only the looping extension and the frames' timing (graphic control) extensions are left.
    let mut extensions = gif_extensions(&full.bytes);
    assert_eq!(extensions.remove(0), (0xFF, b"NETSCAPE2.0".to_vec()));
    assert_eq!(extensions.len(), frames.len());
    assert!(
        extensions.iter().all(|(label, _)| *label == 0xF9),
        "{extensions:?}"
    );

    // `large` and `thumb` are stills of the first frame: red, green, blue and white stripes.
    for name in [VariantName::Large, VariantName::Thumb] {
        let still = image.variant(name);
        assert_ne!(still.content_type, "image/gif");
        assert_eq!((still.width, still.height), (40, 30));
        assert_no_secrets(&still.bytes, name.as_str());
        let decoded = decode(&still.bytes);
        let red = decoded.rgba(1, 15);
        assert!(red[0] > 200 && red[1] < 60 && red[2] < 60, "{red:?}");
        let green = decoded.rgba(5, 15);
        assert!(green[1] > 200 && green[0] < 60, "{green:?}");
    }
}

#[test]
fn gif_looping_is_kept_exactly() {
    let frames = &animation()[..2];
    for repeat in [
        None,
        Some(gif::Repeat::Finite(3)),
        Some(gif::Repeat::Infinite),
    ] {
        let image = process(&gif(40, 30, frames, repeat, false), ImageFormat::Gif);
        let full = &image.variant(VariantName::Full).bytes;
        let (_, decoded_repeat, _) = decode_gif(full);
        assert_eq!(decoded_repeat, repeat.unwrap_or(gif::Repeat::Finite(0)));
        // Without a looping extension, none is added: the GIF still plays once.
        assert_eq!(contains(full, b"NETSCAPE2.0"), repeat.is_some());
    }
}

#[test]
fn gif_palette_colours_no_pixel_shows_are_zeroed() {
    // A palette of 256 entries can carry 768 bytes of anything in colours no pixel uses. In the
    // rebuilt animation, each frame's own palette keeps only the colours its pixels use, the
    // global one only those of frames without a palette of their own, and the transparent
    // entries stay.
    let planted = |used: [u8; 6]| {
        let mut palette = used.to_vec();
        while palette.len() < 768 {
            palette.extend_from_slice(b"BEACON-PALETTE-SECRET");
        }
        palette.truncate(768);
        palette
    };
    let global = planted([255, 0, 0, 0, 0, 255]);
    let local = planted([0, 255, 0, 255, 255, 0]);
    let checks: Vec<u8> = (0..64).map(|i| (i + i / 8) as u8 % 2).collect();
    let mut bytes = Vec::new();
    {
        let mut encoder = gif::Encoder::new(&mut bytes, 8, 8, &global).unwrap();
        encoder.set_repeat(gif::Repeat::Infinite).unwrap();
        for (palette, transparent) in [(None, Some(5)), (Some(local.clone()), None)] {
            let frame = gif::Frame {
                width: 8,
                height: 8,
                delay: 10,
                transparent,
                palette,
                buffer: checks.as_slice().into(),
                ..gif::Frame::default()
            };
            encoder.write_frame(&frame).unwrap();
        }
    }
    assert!(contains(&bytes, b"BEACON-PALETTE-SECRET"));

    let image = process(&bytes, ImageFormat::Gif);
    let full = &image.variant(VariantName::Full).bytes;
    assert!(!contains(full, b"BEACON-PALETTE-SECRET"));
    let kept = |palette: &[u8], entries: &[usize]| {
        let mut expected = vec![0; 768];
        for &entry in entries {
            expected[3 * entry..3 * entry + 3].copy_from_slice(&palette[3 * entry..3 * entry + 3]);
        }
        expected
    };
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::Indexed);
    let mut decoder = options.read_info(full.as_slice()).unwrap();
    assert_eq!(
        decoder.global_palette(),
        Some(&kept(&global, &[0, 1, 5])[..])
    );
    let first = decoder.read_next_frame().unwrap().unwrap();
    assert_eq!((first.palette.clone(), first.transparent), (None, Some(5)));
    assert_eq!(&first.buffer[..], &checks[..]);
    let second = decoder.read_next_frame().unwrap().unwrap();
    assert_eq!(second.palette.as_deref(), Some(&kept(&local, &[0, 1])[..]));
    assert_eq!(&second.buffer[..], &checks[..]);
}

#[test]
fn gif_looping_is_kept_wherever_its_extension_is() {
    // Some encoders write the looping extension after the first frame, where browsers still
    // honour it.
    let original = gif(40, 30, &animation()[..2], None, false);
    let (after_first, _) = gif_block_ends(&original)
        .into_iter()
        .find(|&(_, frames)| frames == 1)
        .unwrap();
    for (count, expected) in [(0_u16, gif::Repeat::Infinite), (3, gif::Repeat::Finite(3))] {
        let extension = [
            &[0x21, 0xFF, 0x0B][..],
            b"NETSCAPE2.0",
            &[0x03, 0x01],
            &count.to_le_bytes(),
            &[0x00],
        ]
        .concat();
        let mut late = original.clone();
        late.splice(after_first..after_first, extension);
        let image = process(&late, ImageFormat::Gif);
        let (_, repeat, frames) = decode_gif(&image.variant(VariantName::Full).bytes);
        assert_eq!(repeat, expected);
        assert_eq!(frames.len(), 2);
    }
}

#[test]
fn single_frame_gifs_are_stills() {
    let original = gif(40, 30, &animation()[..1], Some(gif::Repeat::Infinite), true);
    let image = process(&original, ImageFormat::Gif);
    assert!(!image.animated);
    assert_variants(&image, [(40, 30); 3], "image/jpeg");
    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, variant.name.as_str());
    }

    // With a transparent pixel, the still keeps it.
    let mut transparent = GifFrame::stripes(40, 30, 0, 0);
    transparent.transparent = Some(0);
    let image = process(&gif(40, 30, &[transparent], None, false), ImageFormat::Gif);
    assert_variants(&image, [(40, 30); 3], "image/webp");
    assert_eq!(
        decode(&image.variant(VariantName::Full).bytes).rgba(1, 1)[3],
        0
    );
}

#[test]
fn a_first_frame_smaller_than_the_canvas_leaves_the_rest_transparent() {
    let mut small = GifFrame::stripes(20, 10, 3, 10);
    small.left = 10;
    small.top = 10;
    let frames = [small, GifFrame::stripes(40, 30, 0, 10)];
    let image = process(&gif(40, 30, &frames, None, false), ImageFormat::Gif);
    let still = decode(&image.variant(VariantName::Large).bytes);
    assert_eq!(still.rgba(1, 1)[3], 0);
    assert_eq!(still.rgba(12, 12), [255, 255, 255, 255]);
}

#[test]
fn gif_frames_outside_the_screen_grow_the_canvas() {
    let mut outside = GifFrame::stripes(10, 10, 1, 10);
    outside.left = 5;
    outside.top = 5;
    let frames = [GifFrame::stripes(10, 10, 0, 10), outside];
    let image = process(&gif(10, 10, &frames, None, false), ImageFormat::Gif);
    assert_eq!((image.width, image.height), (15, 15));
    let (screen, _, decoded) = decode_gif(&image.variant(VariantName::Full).bytes);
    assert_eq!(screen, (15, 15));
    assert_eq!((decoded[1].left, decoded[1].top), (5, 5));
}

#[test]
fn animations_too_large_for_full_are_scaled_down_frame_by_frame() {
    let mut second = GifFrame::stripes(2500, 10, 1, 40);
    second.left = 2500;
    second.top = 10;
    second.transparent = Some(0);
    let mut tiny = GifFrame::stripes(1, 1, 2, 50);
    tiny.left = 4999;
    tiny.top = 19;
    let frames = [GifFrame::stripes(5000, 20, 0, 30), second, tiny];
    let image = process(
        &gif(5000, 20, &frames, Some(gif::Repeat::Infinite), true),
        ImageFormat::Gif,
    );
    assert!(image.animated);
    assert_eq!((image.width, image.height), (4096, 16));
    let full = image.variant(VariantName::Full);
    assert_no_secrets(&full.bytes, "full");
    let (screen, repeat, decoded) = decode_gif(&full.bytes);
    assert_eq!(screen, (4096, 16));
    assert_eq!(repeat, gif::Repeat::Infinite);
    assert_eq!(
        decoded.iter().map(|f| f.delay).collect::<Vec<_>>(),
        [30, 40, 50]
    );
    for frame in &decoded {
        assert!(frame.width >= 1 && frame.height >= 1);
        assert!(u32::from(frame.left) + u32::from(frame.width) <= 4096);
        assert!(u32::from(frame.top) + u32::from(frame.height) <= 16);
        assert_eq!(
            frame.indices.len(),
            usize::from(frame.width) * usize::from(frame.height)
        );
    }
    // The second frame covers the right half, from row 8 down.
    assert_eq!((decoded[1].left, decoded[1].top), (2048, 8));
    assert_eq!((decoded[1].width, decoded[1].height), (2048, 8));
    // Stills stay within their own limits.
    assert_eq!(image.variant(VariantName::Large).width, 1600);
}

#[test]
fn appended_html_is_gone() {
    let mut original = jpeg(64, 48, &JpegExtras::default());
    original.extend_from_slice(b"<html><body><script>BEACON-HTML-SECRET</script></body></html>");
    let image = process(&original, ImageFormat::Jpeg);
    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, variant.name.as_str());
        assert!(after_jpeg_end(&variant.bytes).is_empty());
    }
}

fn fixtures() -> Vec<(ImageFormat, Vec<u8>)> {
    let progressive = JpegExtras {
        progressive: true,
        ..JpegExtras::everything(6)
    };
    vec![
        (ImageFormat::Jpeg, jpeg(48, 40, &JpegExtras::everything(6))),
        (ImageFormat::Jpeg, jpeg(48, 40, &progressive)),
        (
            ImageFormat::Png,
            png(32, 24, 4, &pattern(32, 24, 4), &PngExtras::default()),
        ),
        (
            ImageFormat::Gif,
            gif(40, 30, &animation(), Some(gif::Repeat::Infinite), true),
        ),
        (
            ImageFormat::WebP,
            webp(32, 24, 3, &pattern(32, 24, 3), Some(exif_tiff(3)), None),
        ),
    ]
}

/// Where a fixture's pixel data lies: the JPEG scans, the PNG IDAT chunks, the WebP bitstream,
/// or the GIF's frames.
fn pixel_data(format: ImageFormat, bytes: &[u8]) -> std::ops::Range<usize> {
    let find = |needle: &[u8]| {
        bytes
            .windows(needle.len())
            .position(|w| w == needle)
            .expect("the fixture has the marker")
    };
    match format {
        ImageFormat::Jpeg => find(&[0xFF, 0xDA])..bytes.len() - 2,
        ImageFormat::Png => {
            let first = find(b"IDAT") - 4;
            let end = bytes.len() - 12;
            first..end
        }
        ImageFormat::WebP => {
            let chunk = find(b"VP8L");
            let len = u32::from_le_bytes(bytes[chunk + 4..chunk + 8].try_into().unwrap());
            chunk + 8..chunk + 8 + len as usize
        }
        ImageFormat::Gif => gif_block_ends(bytes)[0].0..bytes.len() - 1,
    }
}

#[test]
fn truncated_images_are_refused() {
    for (format, bytes) in fixtures() {
        // Cut anywhere in the pixel data, the image can't be read. A GIF cut between blocks after
        // a whole frame is a shorter GIF without its trailer, which is still a GIF.
        let whole_frames: Vec<usize> = if format == ImageFormat::Gif {
            gif_block_ends(&bytes)
                .into_iter()
                .filter(|&(_, frames)| frames > 0)
                .map(|(end, _)| end)
                .collect()
        } else {
            Vec::new()
        };
        let data = pixel_data(format, &bytes);
        for cut in data.step_by(5) {
            let result = process_image(&bytes[..cut], format, &ImageLimits::default());
            if whole_frames.contains(&cut) {
                assert!(
                    result.is_ok(),
                    "{format:?} cut between blocks at {cut}: {result:?}"
                );
                continue;
            }
            assert!(
                matches!(result, Err(MediaError::Unreadable { .. })),
                "{format:?} cut at {cut} of {}: {result:?}",
                bytes.len()
            );
        }
        // Cuts in the header are refused too.
        for cut in 0..pixel_data(format, &bytes).start.min(64) {
            assert!(process_image(&bytes[..cut], format, &ImageLimits::default()).is_err());
        }
    }
}

#[test]
fn a_baseline_jpeg_without_its_end_marker_is_still_read() {
    let bytes = jpeg(48, 40, &JpegExtras::everything(6));
    let image = process(&bytes[..bytes.len() - 2], ImageFormat::Jpeg);
    assert_eq!((image.width, image.height), (40, 48));
    // One byte of the scan missing as well is a truncated image.
    assert!(
        process_image(
            &bytes[..bytes.len() - 3],
            ImageFormat::Jpeg,
            &ImageLimits::default()
        )
        .is_err()
    );
    // A progressive JPEG could be cut between scans and still look whole, so it needs its marker.
    let progressive = JpegExtras {
        progressive: true,
        ..JpegExtras::default()
    };
    let bytes = jpeg(48, 40, &progressive);
    assert!(
        process_image(
            &bytes[..bytes.len() - 2],
            ImageFormat::Jpeg,
            &ImageLimits::default()
        )
        .is_err()
    );
}

#[test]
fn a_gif_without_its_trailer_is_still_read() {
    let mut bytes = gif(40, 30, &animation(), None, false);
    assert_eq!(bytes.pop(), Some(0x3B));
    let image = process(&bytes, ImageFormat::Gif);
    assert_eq!(
        decode_gif(&image.variant(VariantName::Full).bytes).2.len(),
        3
    );
}

#[test]
fn gif_extensions_of_unknown_kinds_are_skipped_as_browsers_skip_them() {
    let bytes = gif(40, 30, &animation(), None, false);
    let frames = |bytes: &[u8]| {
        let image = process(bytes, ImageFormat::Gif);
        decode_gif(&image.variant(VariantName::Full).bytes).2.len()
    };
    // An extension with a label no decoder knows, between the first two frames.
    let after_first = gif_block_ends(&bytes)
        .into_iter()
        .find(|&(_, frames)| frames == 1)
        .expect("a first frame")
        .0;
    let mut unknown = bytes.clone();
    unknown.splice(
        after_first..after_first,
        [0x21, 0x99, 3, b'a', b'b', b'c', 0],
    );
    assert_eq!(frames(&unknown), 3);
    // A block of an unknown kind ends the GIF, for browsers and here alike.
    let mut junk = bytes.clone();
    assert_eq!(junk.pop(), Some(0x3B));
    junk.extend_from_slice(&[0x99, 0x21, 0xFE, 1, b'x', 0, 0x3B]);
    assert_eq!(frames(&junk), 3);
}

#[test]
fn corrupt_bytes_never_panic_and_random_bytes_are_refused() {
    let mut state = 0x853C_49E6_748F_EA9B_u64;
    for (format, bytes) in fixtures() {
        for _ in 0..60 {
            let mut corrupt = bytes.clone();
            for _ in 0..1 + next(&mut state) % 4 {
                let at = (next(&mut state) as usize) % corrupt.len();
                corrupt[at] = next(&mut state) as u8;
            }
            // Either outcome is fine, as long as it's an outcome.
            let _ = process_image(&corrupt, format, &ImageLimits::default());
        }
    }
    let magic: [(ImageFormat, &[u8]); 4] = [
        (ImageFormat::Jpeg, &[0xFF, 0xD8, 0xFF]),
        (ImageFormat::Png, b"\x89PNG\r\n\x1a\n"),
        (ImageFormat::Gif, b"GIF89a"),
        (ImageFormat::WebP, b"RIFF\0\0\0\0WEBP"),
    ];
    for round in 0..400 {
        let (format, prefix) = magic[round % 4];
        let mut bytes = prefix.to_vec();
        let len = (next(&mut state) % 2048) as usize;
        bytes.extend((0..len).map(|_| next(&mut state) as u8));
        assert!(process_image(&bytes, format, &ImageLimits::default()).is_err());
    }
}

#[test]
fn an_image_in_another_format_than_claimed_is_unreadable() {
    let bytes = jpeg(32, 32, &JpegExtras::default());
    for format in [ImageFormat::Png, ImageFormat::Gif, ImageFormat::WebP] {
        assert!(matches!(
            process_image(&bytes, format, &ImageLimits::default()),
            Err(MediaError::Unreadable { .. })
        ));
    }
}

#[test]
fn errors_say_why() {
    let limits = ImageLimits::default();
    let too_many_pixels = png_header_only(9000, 9000);
    let error = process_image(&too_many_pixels, ImageFormat::Png, &limits).unwrap_err();
    assert!(matches!(
        error,
        MediaError::TooLarge {
            width: 9000,
            height: 9000,
            ..
        }
    ));
    assert_eq!(
        error.to_string(),
        "This image is too large. Resize it to under 64 megapixels and try again."
    );

    let too_wide = jpeg_header_only(20_000, 10);
    assert!(matches!(
        process_image(&too_wide, ImageFormat::Jpeg, &limits),
        Err(MediaError::TooLarge { .. })
    ));

    let frames = vec![GifFrame::stripes(1, 1, 0, 1); 1001];
    let error =
        process_image(&gif(1, 1, &frames, None, false), ImageFormat::Gif, &limits).unwrap_err();
    assert!(matches!(
        error,
        MediaError::TooManyFrames {
            frames: 1001,
            max_frames: 1000
        }
    ));

    let error = process_image(b"GIF89a", ImageFormat::Gif, &limits).unwrap_err();
    assert_eq!(
        error.to_string(),
        "This image couldn't be read. Try another file."
    );

    // Stricter limits are honoured too.
    let strict = ImageLimits {
        max_pixels: 1_000,
        ..ImageLimits::default()
    };
    let error = process_image(
        &jpeg(40, 30, &JpegExtras::default()),
        ImageFormat::Jpeg,
        &strict,
    )
    .unwrap_err();
    assert!(matches!(error, MediaError::TooLarge { .. }));
    let strict = ImageLimits {
        max_animation_pixels: 2_000,
        ..ImageLimits::default()
    };
    let error = process_image(
        &gif(40, 30, &animation(), None, false),
        ImageFormat::Gif,
        &strict,
    )
    .unwrap_err();
    assert!(matches!(error, MediaError::AnimationTooLarge { .. }));
}

#[test]
fn processing_stops_at_its_deadline() {
    let passed = ImageLimits {
        deadline: Some(Instant::now()),
        ..ImageLimits::default()
    };
    let later = ImageLimits {
        deadline: Some(Instant::now() + Duration::from_secs(600)),
        ..ImageLimits::default()
    };
    let pixels = pattern(64, 48, 3);
    for (format, bytes) in [
        (ImageFormat::Jpeg, jpeg(64, 48, &JpegExtras::default())),
        (
            ImageFormat::Png,
            png(64, 48, 3, &pixels, &PngExtras::default()),
        ),
        (ImageFormat::WebP, webp(64, 48, 3, &pixels, None, None)),
        (ImageFormat::Gif, gif(40, 30, &animation(), None, false)),
        (
            ImageFormat::Gif,
            gif(40, 30, &animation()[..1], None, false),
        ),
    ] {
        assert_eq!(
            process_image(&bytes, format, &passed),
            Err(MediaError::TooSlow),
            "{format:?}"
        );
        assert!(process_image(&bytes, format, &later).is_ok(), "{format:?}");
    }
}

#[test]
fn slow_image_data_stops_decoding_at_the_deadline() {
    // Image data that takes seconds to decode in a debug build and draws next to nothing: empty
    // deflate blocks that each bring their own Huffman codes (as much as the PNG data size check
    // lets through), and an LZW stream of clear codes. Read through the deadline, it stops soon
    // after it.
    let blocks = empty_deflate_blocks();
    let png = png_opening_with(1024, 1024, &blocks.repeat((7 << 18) / blocks.len()), None);
    let gif = gif_of_clear_codes((2 << 20) * 8 / 3 / 8 * 8);
    for (format, bytes) in [(ImageFormat::Png, png), (ImageFormat::Gif, gif)] {
        let start = Instant::now();
        let limits = ImageLimits {
            deadline: Some(start + Duration::from_millis(50)),
            ..ImageLimits::default()
        };
        assert_eq!(
            process_image(&bytes, format, &limits),
            Err(MediaError::TooSlow),
            "{format:?}"
        );
        let elapsed = start.elapsed();
        assert!(
            elapsed < Duration::from_secs(1),
            "{format:?} took {elapsed:?}"
        );
    }
}

/// A PNG whose header claims `width` × `height` RGB pixels, with no pixel data.
fn png_header_only(width: u32, height: u32) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&[8, 2, 0, 0, 0, 0, 0, 0, 0]);
    out.extend_from_slice(b"\0\0\0\0IEND\xaeB`\x82");
    out
}

/// A JPEG whose frame header claims `width` × `height`, with no pixel data.
fn jpeg_header_only(width: u16, height: u16) -> Vec<u8> {
    let mut out = vec![0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 8];
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&[1, 1, 0x11, 0]);
    out.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 63, 0]);
    out
}

#[test]
fn probe_agrees_with_the_processed_image() {
    for (format, bytes) in fixtures() {
        let dimensions = probe(&bytes, format).unwrap();
        assert!(dimensions.memory_estimate > 0);
        ImageLimits::default().check(&dimensions).unwrap();
        let image = process(&bytes, format);
        let (width, height) = (image.width, image.height);
        // Quarter turns swap the sides.
        assert!(
            (width, height) == (dimensions.width, dimensions.height)
                || (height, width) == (dimensions.width, dimensions.height),
            "{format:?}"
        );
    }
}

#[test]
fn the_placeholder_is_a_thumbhash_of_the_image() {
    let decode_hash = |image: &ProcessedImage| {
        base64::engine::general_purpose::STANDARD
            .decode(&image.placeholder)
            .expect("standard base64")
    };

    // A wide image: the hash records its shape and its mostly red colour.
    let red: Vec<u8> = (0..200 * 100).flat_map(|_| [230, 20, 20]).collect();
    let image = process(
        &png(200, 100, 3, &red, &PngExtras::default()),
        ImageFormat::Png,
    );
    let hash = decode_hash(&image);
    let (r, g, b, a) = thumbhash::thumb_hash_to_average_rgba(&hash).unwrap();
    assert!(r > 0.8 && g < 0.2 && b < 0.2 && a > 0.99, "{r} {g} {b} {a}");
    let ratio = thumbhash::thumb_hash_to_approximate_aspect_ratio(&hash).unwrap();
    assert!((ratio - 2.0).abs() < 0.3, "{ratio}");

    // A rotated photo's hash is taller than wide.
    let rotated = process(
        &jpeg(120, 80, &JpegExtras::everything(6)),
        ImageFormat::Jpeg,
    );
    let ratio = thumbhash::thumb_hash_to_approximate_aspect_ratio(&decode_hash(&rotated)).unwrap();
    assert!(ratio < 1.0, "{ratio}");

    // Transparency shows in the hash.
    let clear = vec![0_u8; 50 * 50 * 4];
    let image = process(
        &png(50, 50, 4, &clear, &PngExtras::default()),
        ImageFormat::Png,
    );
    let (_, _, _, alpha) = thumbhash::thumb_hash_to_average_rgba(&decode_hash(&image)).unwrap();
    assert!(alpha < 0.1, "{alpha}");

    // An animation's placeholder is its first frame's.
    let image = process(&gif(40, 30, &animation(), None, false), ImageFormat::Gif);
    assert!(!decode_hash(&image).is_empty());
}
