//! Scaling images down.

/// The size of a `width` × `height` image scaled down so its long side is at most `max_side`.
/// Images are never scaled up, and no side rounds down to zero.
pub(crate) fn fit(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let long = width.max(height);
    if long <= max_side {
        return (width, height);
    }
    let scale = |side: u32| {
        let scaled =
            (u64::from(side) * u64::from(max_side) + u64::from(long) / 2) / u64::from(long);
        u32::try_from(scaled.max(1)).unwrap_or(max_side)
    };
    if width >= height {
        (max_side, scale(height))
    } else {
        (scale(width), max_side)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_scales_the_long_side_down_and_never_up() {
        let cases = [
            ((8000, 6000, 4096), (4096, 3072)),
            ((6000, 8000, 4096), (3072, 4096)),
            ((4096, 10, 4096), (4096, 10)),
            ((300, 200, 400), (300, 200)),
            ((401, 401, 400), (400, 400)),
            ((16_384, 1, 400), (400, 1)),
            ((1, 16_384, 1600), (1, 1600)),
            ((2000, 100, 1600), (1600, 80)),
            ((3, 2, 1), (1, 1)),
        ];
        for ((width, height, max), expected) in cases {
            assert_eq!(
                fit(width, height, max),
                expected,
                "{width}×{height} in {max}"
            );
        }
    }
}
