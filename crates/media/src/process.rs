//! The image pipeline: check the header, decode, turn upright, scale, encode.

use crate::pixels::{Orientation, Pixels};
use crate::probe::scan_gif;
use crate::resize::{fit, premultiply, resize, unpremultiply};
use crate::{
    Dimensions, ImageFormat, ImageLimits, MediaError, ProcessedImage, Variant, VariantName,
    animation, decode, encode, placeholder, probe,
};

/// Decodes an image and encodes it again as `full`, `large` and `thumb`, or refuses it.
///
/// - The header is checked against `limits` before anything is decoded, and the decoders get
///   allocation limits of their own.
/// - The EXIF orientation is applied, so every variant is upright.
/// - All metadata goes (EXIF with GPS, XMP, IPTC, comments, text chunks, anything appended after
///   the image), except the ICC colour profile.
/// - Opaque images become JPEGs: `full` at quality 90 without chroma subsampling, so it looks
///   lossless. Images with transparency become PNGs.
/// - Animated GIFs are rebuilt frame by frame; `large` and `thumb` are stills of the first frame.
/// - Errors say why the image was refused. [`MediaError::Internal`] is a bug here instead.
///
/// The work is CPU-bound and single-threaded: run it on a blocking thread, weighted by
/// [`Dimensions::memory_estimate`].
pub fn process_image(
    bytes: &[u8],
    format: ImageFormat,
    limits: &ImageLimits,
) -> Result<ProcessedImage, MediaError> {
    if format == ImageFormat::Gif {
        // Counting stops one frame past the limit, so a GIF of a million frames is refused
        // without walking all of them.
        let scan = scan_gif(bytes, limits.max_frames)?;
        limits.check(&scan.dimensions(bytes.len()))?;
        return animation::process(bytes, &scan);
    }
    let dimensions = probe(bytes, format)?;
    limits.check(&dimensions)?;
    check_plausible(bytes, &dimensions)?;
    let decoded = decode::decode(bytes, format, &dimensions, limits)?;
    let (variants, placeholder) = still_variants(
        decoded.pixels,
        decoded.icc,
        decoded.orientation,
        &VariantName::ALL,
    )?;
    Ok(ProcessedImage {
        width: variants[0].width,
        height: variants[0].height,
        animated: false,
        placeholder,
        variants,
    })
}

/// Refuses a file too small to hold the image its header claims (see [`Dimensions`]), before a
/// buffer is allocated for it.
fn check_plausible(bytes: &[u8], dimensions: &Dimensions) -> Result<(), MediaError> {
    if (bytes.len() as u64) < dimensions.min_len {
        return Err(MediaError::unreadable(format!(
            "{} bytes can't hold a {}×{} image",
            bytes.len(),
            dimensions.width,
            dimensions.height
        )));
    }
    Ok(())
}

/// Encodes a decoded image as the variants `names` (largest first), upright, with `icc` when it
/// fits, and makes the placeholder from the smallest.
pub(crate) fn still_variants(
    mut pixels: Pixels,
    icc: Option<Vec<u8>>,
    orientation: Orientation,
    names: &[VariantName],
) -> Result<(Vec<Variant>, String), MediaError> {
    pixels.drop_opaque_alpha();
    let transparent = pixels.has_alpha();

    // The first variant, scaled from the decoded image before it's turned upright, so the turn
    // works on fewer pixels.
    let (upright_width, upright_height) = if orientation.swaps_sides() {
        (pixels.height, pixels.width)
    } else {
        (pixels.width, pixels.height)
    };
    let (width, height) = fit(upright_width, upright_height, names[0].max_side());
    let (width, height) = if orientation.swaps_sides() {
        (height, width)
    } else {
        (width, height)
    };
    if (width, height) != (pixels.width, pixels.height) {
        // Premultiplied in place, or the resizer would make a premultiplied copy of it all.
        premultiply(&mut pixels)?;
        pixels = resize(&pixels, width, height)?;
    }
    let mut current = pixels.orient(orientation);

    let mut variants: Vec<Variant> = Vec::with_capacity(names.len());
    for (i, &name) in names.iter().enumerate() {
        // The next variant is scaled from this one before this one is encoded.
        let next = match names.get(i + 1) {
            Some(next) => {
                let (width, height) = fit(current.width, current.height, next.max_side());
                let smaller = (width, height) != (current.width, current.height);
                smaller
                    .then(|| resize(&current, width, height))
                    .transpose()?
            }
            None => None,
        };
        unpremultiply(&mut current)?;
        let same_as_previous = variants.last().filter(|previous| {
            (previous.width, previous.height) == (current.width, current.height)
        });
        let bytes = match (transparent, same_as_previous) {
            // PNG is lossless: the same pixels give the same file.
            (true, Some(previous)) => previous.bytes.clone(),
            (true, None) => encode::png(&current, icc.as_deref())?,
            (false, _) => encode::jpeg(&current, name, icc.as_deref())?,
        };
        variants.push(Variant {
            name,
            content_type: if transparent {
                "image/png"
            } else {
                "image/jpeg"
            },
            width: current.width,
            height: current.height,
            bytes,
        });
        if let Some(next) = next {
            current = next;
        }
    }
    let placeholder = placeholder::thumbhash(&current)?;
    Ok((variants, placeholder))
}
