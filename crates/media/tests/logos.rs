//! `process_logo` end to end: an organisation's logo as two transparent squares, the image fitted
//! and centred in each, so a wide or tall logo is padded rather than squeezed or cropped.

mod common;

use std::time::{Duration, Instant};

use beacon_media::{
    Dimensions, ImageFormat, ImageLimits, LOGO_SIDES, MediaError, ProcessedImage, VariantName,
    logo_memory_estimate, probe, process_logo,
};
use common::*;

fn logo(bytes: &[u8], format: ImageFormat) -> ProcessedImage {
    process_logo(bytes, format, &ImageLimits::default()).expect("the logo is processed")
}

/// A PNG of one solid, opaque colour.
fn solid(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
    let pixels = rgb.repeat((width * height) as usize);
    png(width, height, 3, &pixels, &PngExtras::default())
}

fn alpha(image: &Decoded, x: u32, y: u32) -> u8 {
    image.rgba(x, y)[3]
}

/// The rows (or, `across`, the columns) through the middle that have any visible pixel.
fn opaque_span(image: &Decoded, across: bool) -> (u32, u32) {
    let side = image.width;
    let visible = |n: u32| {
        (0..side).any(|m| {
            let (x, y) = if across { (n, m) } else { (m, n) };
            alpha(image, x, y) > 0
        })
    };
    let first = (0..side).find(|&n| visible(n)).expect("something shows");
    let last = (0..side)
        .rev()
        .find(|&n| visible(n))
        .expect("something shows");
    (first, last)
}

#[test]
fn a_logo_is_two_lossless_squares_of_192_and_96() {
    let image = logo(&solid(300, 300, [200, 30, 30]), ImageFormat::Png);

    assert_eq!(
        LOGO_SIDES,
        [(VariantName::Large, 192), (VariantName::Thumb, 96)]
    );
    let names: Vec<_> = image.variants.iter().map(|v| v.name).collect();
    assert_eq!(names, [VariantName::Large, VariantName::Thumb]);
    for (variant, (_, side)) in image.variants.iter().zip(LOGO_SIDES) {
        assert_eq!((variant.width, variant.height), (side, side));
        assert_eq!(variant.content_type, "image/webp", "{:?}", variant.name);
        let decoded = decode(&variant.bytes);
        assert_eq!((decoded.width, decoded.height), (side, side));
        // A square image fills its square, to the edges.
        for (x, y) in [(0, 0), (side - 1, side - 1), (side / 2, side / 2)] {
            let pixel = decoded.rgba(x, y);
            assert!(
                pixel[3] == 255 && pixel[0] > 190 && pixel[1] < 40,
                "{:?} at ({x}, {y}): {pixel:?}",
                variant.name
            );
        }
    }
    assert_eq!((image.width, image.height), (192, 192));
    assert!(!image.animated);
    assert!(!image.placeholder.is_empty());
}

#[test]
fn a_wide_logo_is_padded_top_and_bottom_never_squeezed_or_cropped() {
    // 4:1, so 192 × 48 in the large square and 96 × 24 in the small one.
    let image = logo(&solid(800, 200, [20, 40, 200]), ImageFormat::Png);

    for (variant, (_, side)) in image.variants.iter().zip(LOGO_SIDES) {
        let decoded = decode(&variant.bytes);
        assert_eq!((decoded.width, decoded.height), (side, side));
        let (top, bottom) = opaque_span(&decoded, false);
        let band = side / 4;
        assert!(
            top.abs_diff((side - band) / 2) <= 1 && (bottom + 1 - top).abs_diff(band) <= 1,
            "{:?}: rows {top} to {bottom} of {side}",
            variant.name
        );
        // The full width: nothing cropped.
        assert_eq!(
            opaque_span(&decoded, true),
            (0, side - 1),
            "{:?}",
            variant.name
        );
        // Transparent above and below, fully.
        assert_eq!(alpha(&decoded, side / 2, 0), 0);
        assert_eq!(alpha(&decoded, side / 2, side - 1), 0);
        assert_eq!(
            decoded.rgba(0, 0),
            [0, 0, 0, 0],
            "transparent pixels keep no colour"
        );
        let middle = decoded.rgba(side / 2, side / 2);
        assert!(middle[3] == 255 && middle[2] > 180, "{middle:?}");
    }
}

#[test]
fn a_tall_logo_is_padded_left_and_right() {
    let image = logo(&solid(100, 300, [30, 160, 60]), ImageFormat::Png);

    let decoded = decode(&image.variants[0].bytes);
    assert_eq!(opaque_span(&decoded, false), (0, 191), "the full height");
    let (left, right) = opaque_span(&decoded, true);
    assert!(
        left.abs_diff(64) <= 1 && right.abs_diff(127) <= 1,
        "columns {left} to {right}"
    );
}

#[test]
fn a_small_logo_is_scaled_up_to_fill_its_square() {
    let image = logo(&solid(96, 48, [200, 30, 30]), ImageFormat::Png);

    let large = decode(&image.variants[0].bytes);
    assert_eq!(opaque_span(&large, true), (0, 191));
    let (top, bottom) = opaque_span(&large, false);
    assert!(
        top.abs_diff(48) <= 1 && bottom.abs_diff(143) <= 1,
        "{top} to {bottom}"
    );
}

#[test]
fn transparency_is_kept_and_jpegs_and_webps_work_too() {
    let (width, height) = (240, 240);
    let transparent = png(
        width,
        height,
        4,
        &pattern(width, height, 4),
        &PngExtras::default(),
    );
    let image = logo(&transparent, ImageFormat::Png);
    let decoded = decode(&image.variants[0].bytes);
    assert_eq!(alpha(&decoded, 20, 96), 255, "the opaque left half");
    assert!(alpha(&decoded, 190, 96) < 40, "the right fades out");

    let photo = jpeg(320, 200, &JpegExtras::default());
    let image = logo(&photo, ImageFormat::Jpeg);
    let decoded = decode(&image.variants[0].bytes);
    assert_eq!((decoded.width, decoded.height), (192, 192));
    assert_eq!(alpha(&decoded, 96, 0), 0, "padded above");
    assert_eq!(alpha(&decoded, 96, 96), 255);

    let lossless = webp(200, 100, 3, &pattern(200, 100, 3), None, None);
    let image = logo(&lossless, ImageFormat::WebP);
    assert_eq!(decode(&image.variants[1].bytes).width, 96);
}

#[test]
fn the_logo_keeps_no_metadata_but_an_rgb_colour_profile() {
    let photo = jpeg(200, 200, &JpegExtras::everything(6));
    let image = logo(&photo, ImageFormat::Jpeg);
    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, "a logo");
        let decoded = decode(&variant.bytes);
        let kept = decoded.icc.expect("the RGB profile is kept");
        assert_sanitised(&kept, &icc_profile(b"RGB "));
    }
    // A grey image's profile describes grey pixels, not the RGBA the logo becomes.
    let grey = jpeg(
        200,
        200,
        &JpegExtras {
            grayscale: true,
            icc: Some(icc_profile(b"GRAY")),
            ..JpegExtras::default()
        },
    );
    let image = logo(&grey, ImageFormat::Jpeg);
    assert_eq!(decode(&image.variants[0].bytes).icc, None);
}

#[test]
fn gifs_and_images_over_the_limits_are_refused() {
    let gif = gif(8, 8, &[GifFrame::stripes(8, 8, 0, 10)], None, false);
    assert!(matches!(
        process_logo(&gif, ImageFormat::Gif, &ImageLimits::default()),
        Err(MediaError::Unreadable { .. })
    ));

    let limits = ImageLimits {
        max_side: 100,
        ..ImageLimits::default()
    };
    assert!(matches!(
        process_logo(&solid(200, 50, [0, 0, 0]), ImageFormat::Png, &limits),
        Err(MediaError::TooLarge { .. })
    ));
    assert!(matches!(
        process_logo(
            b"\x89PNG\r\n\x1a\nnonsense",
            ImageFormat::Png,
            &ImageLimits::default()
        ),
        Err(MediaError::Unreadable { .. })
    ));
}

#[test]
fn a_logo_past_its_deadline_is_too_slow() {
    let limits = ImageLimits {
        deadline: Some(Instant::now() - Duration::from_millis(1)),
        ..ImageLimits::default()
    };
    assert_eq!(
        process_logo(&solid(300, 300, [0, 0, 0]), ImageFormat::Png, &limits),
        Err(MediaError::TooSlow)
    );
}

#[test]
fn a_logo_is_budgeted_for_its_decode_its_copy_and_its_squares() {
    let bytes = solid(1600, 400, [0, 0, 0]);
    let dimensions: Dimensions = probe(&bytes, ImageFormat::Png).unwrap();

    let estimate = logo_memory_estimate(&dimensions);

    let rgba = 1600 * 400 * 4;
    let squares = (192 * 192 + 96 * 96) * 4 * 2;
    assert!(
        estimate >= dimensions.memory_estimate + rgba + squares,
        "{estimate}"
    );
    assert!(
        estimate <= dimensions.memory_estimate + 2 * rgba + (4 << 20),
        "{estimate}"
    );
}
