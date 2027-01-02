//! `process_photo` end to end: a person's profile photo as two opaque squares cropped from the
//! centre (Canopus), with nothing of the file kept but its pixels and colour profile.

mod common;

use std::time::{Duration, Instant};

use beacon_media::{
    Dimensions, ImageFormat, ImageLimits, MIN_PHOTO_SIDE, MediaError, PHOTO_SIDES, ProcessedImage,
    VariantName, photo_memory_estimate, probe, process_image, process_photo,
};
use common::*;

fn photo(bytes: &[u8], format: ImageFormat) -> ProcessedImage {
    process_photo(bytes, format, &ImageLimits::default()).expect("the photo is processed")
}

/// Checks a photo's variants: `large` then `thumb`, square JPEGs of the given sides, each
/// decoding to the size it reports, with no transparency.
fn assert_square(image: &ProcessedImage, large: u32, thumb: u32) {
    let names: Vec<_> = image.variants.iter().map(|v| v.name).collect();
    assert_eq!(names, [VariantName::Large, VariantName::Thumb]);
    for (variant, side) in image.variants.iter().zip([large, thumb]) {
        assert_eq!(
            (variant.width, variant.height),
            (side, side),
            "{:?}",
            variant.name
        );
        assert_eq!(variant.content_type, "image/jpeg", "{:?}", variant.name);
        let decoded = decode(&variant.bytes);
        assert_eq!(
            (decoded.width, decoded.height),
            (side, side),
            "{:?}",
            variant.name
        );
    }
    assert_eq!((image.width, image.height), (large, large));
    assert!(!image.animated);
    assert!(!image.placeholder.is_empty());
}

/// An RGB image in three bands across its long side: red, green, blue.
fn bands(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(width as usize * height as usize * 3);
    for y in 0..height {
        for x in 0..width {
            let along = if width >= height {
                x * 3 / width
            } else {
                y * 3 / height
            };
            out.extend_from_slice(match along {
                0 => &[230, 20, 20],
                1 => &[20, 200, 20],
                _ => &[20, 20, 230],
            });
        }
    }
    out
}

fn is_green([r, g, b, _]: [u8; 4]) -> bool {
    g > 150 && r < 90 && b < 90
}

#[test]
fn a_photo_is_a_512_and_a_128_pixel_square() {
    assert_eq!(
        PHOTO_SIDES,
        [(VariantName::Large, 512), (VariantName::Thumb, 128)]
    );
    assert_eq!(MIN_PHOTO_SIDE, 128);
}

#[test]
fn a_landscape_photo_keeps_its_centre_square() {
    let png = png(600, 200, 3, &bands(600, 200), &PngExtras::default());

    let image = photo(&png, ImageFormat::Png);

    assert_square(&image, 200, 128);
    for variant in &image.variants {
        let decoded = decode(&variant.bytes);
        let last = decoded.width - 1;
        for (x, y) in [
            (0, 0),
            (last, 0),
            (0, last),
            (last, last),
            (last / 2, last / 2),
        ] {
            assert!(
                is_green(decoded.rgba(x, y)),
                "{:?} at {x},{y}: {:?}",
                variant.name,
                decoded.rgba(x, y)
            );
        }
    }
}

#[test]
fn a_portrait_photo_keeps_its_centre_square() {
    let png = png(200, 600, 3, &bands(200, 600), &PngExtras::default());

    let image = photo(&png, ImageFormat::Png);

    assert_square(&image, 200, 128);
    let decoded = decode(&image.variants[0].bytes);
    for (x, y) in [(0, 0), (199, 0), (0, 199), (199, 199)] {
        assert!(is_green(decoded.rgba(x, y)), "at {x},{y}");
    }
}

#[test]
fn large_photos_are_scaled_to_512_and_128_within_their_byte_bounds() {
    // A phone photo, as the server sends it: an upload's `large` variant, up to 1,600 px.
    let image = photo(&jpeg(1600, 1200, &JpegExtras::default()), ImageFormat::Jpeg);

    assert_square(&image, 512, 128);
    let (large, thumb) = (image.variants[0].bytes.len(), image.variants[1].bytes.len());
    assert!(large < 96 * 1024, "large: {large}");
    assert!(thumb < 16 * 1024, "thumb: {thumb}");
}

#[test]
fn small_photos_are_never_scaled_up() {
    let image = photo(&jpeg(300, 140, &JpegExtras::default()), ImageFormat::Jpeg);
    assert_square(&image, 140, 128);

    let exact = photo(&jpeg(128, 400, &JpegExtras::default()), ImageFormat::Jpeg);
    assert_square(&exact, 128, 128);
}

#[test]
fn photos_under_128_pixels_on_a_side_are_refused_before_they_are_decoded() {
    for (width, height) in [(127, 400), (400, 127), (90, 100)] {
        let refused = process_photo(
            &jpeg(width, height, &JpegExtras::default()),
            ImageFormat::Jpeg,
            &ImageLimits::default(),
        );
        assert_eq!(
            refused,
            Err(MediaError::TooSmall {
                width: u32::from(width),
                height: u32::from(height),
                min_side: 128
            }),
            "{width}×{height}"
        );
    }
    assert_eq!(
        MediaError::TooSmall {
            width: 90,
            height: 100,
            min_side: 128
        }
        .to_string(),
        "Choose a photo at least 128 pixels wide and tall."
    );
}

#[test]
fn photos_are_turned_upright_before_they_are_cropped() {
    // Square, so the crop keeps everything: the photo must match the upright `full` variant.
    for orientation in 1..=8 {
        let jpeg = jpeg(400, 400, &JpegExtras::everything(orientation));
        let upright = decode(
            &process_image(&jpeg, ImageFormat::Jpeg, &ImageLimits::default())
                .unwrap()
                .variants[0]
                .bytes,
        );

        let image = photo(&jpeg, ImageFormat::Jpeg);

        let large = decode(&image.variants[0].bytes);
        for (x, y) in [(40, 40), (360, 40), (40, 360), (360, 360)] {
            let (a, b) = (large.rgba(x, y), upright.rgba(x, y));
            let close = a.iter().zip(b).all(|(a, b)| a.abs_diff(b) < 48);
            assert!(
                close,
                "orientation {orientation} at {x},{y}: {a:?} against {b:?}"
            );
        }
    }
}

#[test]
fn a_sideways_photo_keeps_the_centre_of_its_upright_image() {
    // 600 × 200 as stored, with orientation 6: upright it's 200 × 600, tall, banded top to
    // bottom (red, green, blue), and its centre square is all green.
    let stored = bands(600, 200);
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, 95);
    encoder.add_exif_metadata(&exif_tiff(6)).unwrap();
    encoder
        .encode(&stored, 600, 200, jpeg_encoder::ColorType::Rgb)
        .unwrap();

    let image = photo(&out, ImageFormat::Jpeg);

    assert_square(&image, 200, 128);
    let decoded = decode(&image.variants[0].bytes);
    for (x, y) in [(5, 5), (194, 5), (5, 194), (194, 194), (100, 100)] {
        assert!(is_green(decoded.rgba(x, y)), "at {x},{y}");
    }
}

#[test]
fn nothing_of_the_file_survives_but_the_colour_profile() {
    let original = JpegExtras::everything(6);
    let jpeg = jpeg(800, 600, &original);

    let image = photo(&jpeg, ImageFormat::Jpeg);

    for variant in &image.variants {
        assert_no_secrets(&variant.bytes, &format!("{:?}", variant.name));
        let markers = jpeg_markers(&variant.bytes);
        assert!(
            !markers.contains(&0xE1),
            "no EXIF or XMP in {:?}",
            variant.name
        );
        assert!(!markers.contains(&0xED), "no IPTC in {:?}", variant.name);
        assert!(!markers.contains(&0xFE), "no comment in {:?}", variant.name);
        assert!(after_jpeg_end(&variant.bytes).is_empty());
        let kept = decode(&variant.bytes)
            .icc
            .expect("the colour profile is kept");
        assert_sanitised(&kept, &icc_profile(b"RGB "));
    }
}

#[test]
fn transparency_is_flattened_onto_white() {
    // Opaque on the left, fading to transparent on the right (see `pattern`).
    let png = png(300, 300, 4, &pattern(300, 300, 4), &PngExtras::default());

    let image = photo(&png, ImageFormat::Png);

    assert_square(&image, 300, 128);
    let decoded = decode(&image.variants[0].bytes);
    assert_eq!(decoded.channels, 3, "opaque");
    let [r, g, b, _] = decoded.rgba(298, 10);
    assert!(
        r > 225 && g > 225 && b > 225,
        "nearly transparent is white: {r},{g},{b}"
    );
    let [r, g, b, _] = decoded.rgba(10, 10);
    assert!(r > 150 && g < 100 && b < 100, "opaque is kept: {r},{g},{b}");
}

#[test]
fn webps_and_grey_images_make_photos_too() {
    let webp = webp(300, 200, 4, &pattern(300, 200, 4), None, None);
    assert_square(&photo(&webp, ImageFormat::WebP), 200, 128);

    let grey = jpeg(
        300,
        300,
        &JpegExtras {
            grayscale: true,
            ..JpegExtras::default()
        },
    );
    let image = photo(&grey, ImageFormat::Jpeg);
    assert_square(&image, 300, 128);
}

#[test]
fn gifs_and_images_over_the_limits_are_refused() {
    // The server sends a still: an upload's `large` variant, an animation's first frame.
    let gif = gif(200, 200, &[GifFrame::stripes(200, 200, 0, 10)], None, false);
    assert!(matches!(
        process_photo(&gif, ImageFormat::Gif, &ImageLimits::default()),
        Err(MediaError::Unreadable { .. })
    ));

    let limits = ImageLimits {
        max_pixels: 100_000,
        ..ImageLimits::default()
    };
    assert!(matches!(
        process_photo(
            &jpeg(800, 600, &JpegExtras::default()),
            ImageFormat::Jpeg,
            &limits
        ),
        Err(MediaError::TooLarge { .. })
    ));
    assert!(matches!(
        process_photo(
            b"\xFF\xD8\xFF\xE0 not really",
            ImageFormat::Jpeg,
            &ImageLimits::default()
        ),
        Err(MediaError::Unreadable { .. })
    ));
}

#[test]
fn a_photo_past_its_deadline_is_too_slow() {
    let limits = ImageLimits {
        deadline: Some(Instant::now() - Duration::from_millis(1)),
        ..ImageLimits::default()
    };
    assert_eq!(
        process_photo(
            &jpeg(300, 300, &JpegExtras::default()),
            ImageFormat::Jpeg,
            &limits
        ),
        Err(MediaError::TooSlow)
    );
}

#[test]
fn a_photo_is_budgeted_for_its_decode_and_its_squares() {
    let bytes = jpeg(1600, 1200, &JpegExtras::default());
    let dimensions: Dimensions = probe(&bytes, ImageFormat::Jpeg).unwrap();

    let estimate = photo_memory_estimate(&dimensions);

    let squares = (512 * 512 + 128 * 128) * 3 * 2;
    assert!(
        estimate >= dimensions.memory_estimate + squares,
        "{estimate}"
    );
    assert!(
        estimate <= dimensions.memory_estimate + (8 << 20),
        "{estimate}"
    );
}

#[test]
fn variant_sizes_are_known_before_processing() {
    // The server checks a photo's source, an upload's `large`, by its size before any worker
    // runs: the sizes it predicts are the ones `process_image` makes.
    for (width, height) in [
        (3300, 260),
        (2000, 160),
        (300, 200),
        (1601, 128),
        (200, 5000),
    ] {
        let image = process_image(
            &jpeg(width, height, &JpegExtras::default()),
            ImageFormat::Jpeg,
            &ImageLimits::default(),
        )
        .unwrap();
        for variant in &image.variants {
            assert_eq!(
                variant.name.size_for(u32::from(width), u32::from(height)),
                (variant.width, variant.height),
                "{width}×{height} {:?}",
                variant.name
            );
        }
    }
    assert_eq!(VariantName::Large.size_for(3300, 260), (1600, 126));
}
