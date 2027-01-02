//! Why an image was refused. `Display` gives the message for the person who uploaded it; the
//! fields are for logs.

/// An image that can't be stored.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum MediaError {
    /// Over the pixel limit, or too long on one side.
    #[error(
        "This image is too large. Resize it to under {max_megapixels} megapixels and try again."
    )]
    TooLarge {
        width: u32,
        height: u32,
        max_megapixels: u64,
    },
    /// An animated GIF with more frames than allowed.
    #[error(
        "This GIF has too many frames. Use one with at most {} frames and try again.",
        thousands(u64::from(*max_frames))
    )]
    TooManyFrames { frames: u32, max_frames: u32 },
    /// An animated GIF whose frames add up to more pixels than allowed.
    #[error("This GIF is too large. Use a shorter or smaller GIF and try again.")]
    AnimationTooLarge {
        megapixels: u64,
        max_megapixels: u64,
    },
    /// Shorter than allowed on a side: a profile photo, which is never scaled up.
    #[error("Choose a photo at least {min_side} pixels wide and tall.")]
    TooSmall {
        width: u32,
        height: u32,
        min_side: u32,
    },
    /// Processing went past the caller's deadline.
    #[error("This image takes too long to process. Try a smaller one.")]
    TooSlow,
    /// The bytes say JPEG, PNG, GIF or WebP, but the image can't be decoded.
    #[error("This image couldn't be read. Try another file.")]
    Unreadable { reason: String },
    /// An encoder refused pixels this crate produced: a bug here, not a problem with the upload.
    #[error("This image couldn't be processed. Try again later.")]
    Internal { reason: String },
}

impl MediaError {
    /// Whether the upload itself is at fault (`validation_failed`), rather than this crate
    /// (an internal error).
    pub fn is_user_error(&self) -> bool {
        !matches!(self, Self::Internal { .. })
    }

    pub(crate) fn unreadable(reason: impl Into<String>) -> Self {
        Self::Unreadable {
            reason: reason.into(),
        }
    }
}

/// `1000` as `1,000`.
fn thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_follow_the_limits() {
        let too_large = MediaError::TooLarge {
            width: 9000,
            height: 9000,
            max_megapixels: 64,
        };
        assert_eq!(
            too_large.to_string(),
            "This image is too large. Resize it to under 64 megapixels and try again."
        );
        let frames = MediaError::TooManyFrames {
            frames: 1001,
            max_frames: 1000,
        };
        assert_eq!(
            frames.to_string(),
            "This GIF has too many frames. Use one with at most 1,000 frames and try again."
        );
        assert_eq!(
            MediaError::unreadable("truncated").to_string(),
            "This image couldn't be read. Try another file."
        );
        assert_eq!(
            MediaError::TooSlow.to_string(),
            "This image takes too long to process. Try a smaller one."
        );
        assert!(MediaError::TooSlow.is_user_error());
        assert!(too_large.is_user_error());
        assert!(
            !MediaError::Internal {
                reason: "bug".to_owned()
            }
            .is_user_error()
        );
    }

    #[test]
    fn thousands_groups_digits() {
        for (n, text) in [
            (0, "0"),
            (999, "999"),
            (1000, "1,000"),
            (65_535, "65,535"),
            (1_000_000, "1,000,000"),
        ] {
            assert_eq!(thousands(n), text);
        }
    }
}
