//! Decoded pixels, and turning them upright.

/// An 8-bit image with 1 (grey), 2 (grey and alpha), 3 (RGB) or 4 (RGBA) channels.
#[derive(Clone)]
pub(crate) struct Pixels {
    pub width: u32,
    pub height: u32,
    pub channels: usize,
    pub data: Vec<u8>,
    /// Whether the colour channels are multiplied by alpha, as resizing needs.
    pub premultiplied: bool,
}

impl Pixels {
    pub fn new(width: u32, height: u32, channels: usize, data: Vec<u8>) -> Self {
        debug_assert_eq!(data.len(), width as usize * height as usize * channels);
        Self {
            width,
            height,
            channels,
            data,
            premultiplied: false,
        }
    }

    pub fn has_alpha(&self) -> bool {
        self.channels % 2 == 0
    }

    /// Drops the alpha channel, in place, when every pixel is opaque.
    pub fn drop_opaque_alpha(&mut self) {
        if !self.has_alpha() {
            return;
        }
        let channels = self.channels;
        if self
            .data
            .chunks_exact(channels)
            .any(|pixel| pixel[channels - 1] != 255)
        {
            return;
        }
        let kept = channels - 1;
        let pixels = self.data.len() / channels;
        for i in 0..pixels {
            self.data
                .copy_within(i * channels..i * channels + kept, i * kept);
        }
        self.data.truncate(pixels * kept);
        self.channels = kept;
    }

    /// Zeroes the colour of fully transparent pixels. Nobody sees it, but a lossless encoding
    /// would keep it, and an erased background or a redacted area could be recovered from it.
    pub fn clear_transparent(&mut self) {
        if !self.has_alpha() || self.premultiplied {
            return;
        }
        let channels = self.channels;
        for pixel in self.data.chunks_exact_mut(channels) {
            if pixel[channels - 1] == 0 {
                pixel[..channels - 1].fill(0);
            }
        }
    }

    /// The image turned upright according to its EXIF orientation.
    pub fn orient(self, orientation: Orientation) -> Self {
        if orientation == Orientation::Normal {
            return self;
        }
        let (width, height, channels) = (self.width as usize, self.height as usize, self.channels);
        let (out_width, out_height) = if orientation.swaps_sides() {
            (height, width)
        } else {
            (width, height)
        };
        let mut data = vec![0; self.data.len()];
        for (y, row) in data.chunks_exact_mut(out_width * channels).enumerate() {
            for (x, pixel) in row.chunks_exact_mut(channels).enumerate() {
                // The source pixel that lands at (x, y).
                let (sx, sy) = match orientation {
                    Orientation::Normal => (x, y),
                    Orientation::FlipHorizontal => (width - 1 - x, y),
                    Orientation::Rotate180 => (width - 1 - x, height - 1 - y),
                    Orientation::FlipVertical => (x, height - 1 - y),
                    Orientation::Transpose => (y, x),
                    Orientation::Rotate90 => (y, height - 1 - x),
                    Orientation::Transverse => (width - 1 - y, height - 1 - x),
                    Orientation::Rotate270 => (width - 1 - y, x),
                };
                let at = (sy * width + sx) * channels;
                pixel.copy_from_slice(&self.data[at..at + channels]);
            }
        }
        Self {
            width: out_width as u32,
            height: out_height as u32,
            channels,
            data,
            premultiplied: self.premultiplied,
        }
    }
}

/// The EXIF orientation: how the stored pixels must be turned to be upright.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Orientation {
    /// 1: already upright.
    Normal,
    /// 2: mirrored left to right.
    FlipHorizontal,
    /// 3: upside down.
    Rotate180,
    /// 4: mirrored top to bottom.
    FlipVertical,
    /// 5: mirrored across the top-left to bottom-right diagonal.
    Transpose,
    /// 6: needs a quarter turn clockwise.
    Rotate90,
    /// 7: mirrored across the top-right to bottom-left diagonal.
    Transverse,
    /// 8: needs a quarter turn anticlockwise.
    Rotate270,
}

impl Orientation {
    /// The orientation an EXIF value names; values outside 1–8 mean none.
    pub fn from_exif(value: u16) -> Option<Self> {
        Some(match value {
            1 => Self::Normal,
            2 => Self::FlipHorizontal,
            3 => Self::Rotate180,
            4 => Self::FlipVertical,
            5 => Self::Transpose,
            6 => Self::Rotate90,
            7 => Self::Transverse,
            8 => Self::Rotate270,
            _ => return None,
        })
    }

    /// Whether turning the image upright swaps its width and height.
    pub fn swaps_sides(self) -> bool {
        matches!(
            self,
            Self::Transpose | Self::Rotate90 | Self::Transverse | Self::Rotate270
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 3 × 2 single-channel image numbered 1 to 6 in reading order.
    fn numbered() -> Pixels {
        Pixels::new(3, 2, 1, vec![1, 2, 3, 4, 5, 6])
    }

    #[test]
    fn every_orientation_moves_pixels_where_exif_says() {
        // 1 2 3
        // 4 5 6
        let cases = [
            (Orientation::Normal, (3, 2), vec![1, 2, 3, 4, 5, 6]),
            (Orientation::FlipHorizontal, (3, 2), vec![3, 2, 1, 6, 5, 4]),
            (Orientation::Rotate180, (3, 2), vec![6, 5, 4, 3, 2, 1]),
            (Orientation::FlipVertical, (3, 2), vec![4, 5, 6, 1, 2, 3]),
            (Orientation::Transpose, (2, 3), vec![1, 4, 2, 5, 3, 6]),
            (Orientation::Rotate90, (2, 3), vec![4, 1, 5, 2, 6, 3]),
            (Orientation::Transverse, (2, 3), vec![6, 3, 5, 2, 4, 1]),
            (Orientation::Rotate270, (2, 3), vec![3, 6, 2, 5, 1, 4]),
        ];
        for (orientation, size, data) in cases {
            let turned = numbered().orient(orientation);
            assert_eq!((turned.width, turned.height), size, "{orientation:?}");
            assert_eq!(turned.data, data, "{orientation:?}");
        }
    }

    #[test]
    fn whole_pixels_move_together() {
        let rgb = Pixels::new(2, 1, 3, vec![1, 2, 3, 4, 5, 6]);
        assert_eq!(rgb.orient(Orientation::Rotate90).data, [1, 2, 3, 4, 5, 6]);
        let rgb = Pixels::new(2, 1, 3, vec![1, 2, 3, 4, 5, 6]);
        assert_eq!(
            rgb.orient(Orientation::FlipHorizontal).data,
            [4, 5, 6, 1, 2, 3]
        );
    }

    #[test]
    fn opaque_alpha_is_dropped_and_real_alpha_kept() {
        let mut opaque = Pixels::new(2, 1, 4, vec![1, 2, 3, 255, 4, 5, 6, 255]);
        opaque.drop_opaque_alpha();
        assert_eq!((opaque.channels, opaque.data), (3, vec![1, 2, 3, 4, 5, 6]));

        let mut grey = Pixels::new(2, 1, 2, vec![7, 255, 8, 255]);
        grey.drop_opaque_alpha();
        assert_eq!((grey.channels, grey.data), (1, vec![7, 8]));

        let mut translucent = Pixels::new(2, 1, 4, vec![1, 2, 3, 255, 4, 5, 6, 254]);
        translucent.drop_opaque_alpha();
        assert_eq!(translucent.channels, 4);
    }

    #[test]
    fn exif_values_outside_one_to_eight_mean_nothing() {
        assert_eq!(Orientation::from_exif(6), Some(Orientation::Rotate90));
        for value in [0, 9, 255, u16::MAX] {
            assert_eq!(Orientation::from_exif(value), None);
        }
    }
}
