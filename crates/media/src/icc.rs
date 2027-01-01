//! Keeping the ICC colour profile, the one piece of metadata that survives. It isn't personal
//! data, and dropping it would shift the colours of phone photos (Display P3).

/// Largest profile kept. Display profiles are a few kilobytes; a bigger one is dropped.
pub(crate) const MAX_BYTES: usize = 1 << 20;

/// The profile, if it can describe the pixels it will be embedded with: a well-formed header, an
/// input, display, output or colour-space profile (not a device link, abstract or named-colour
/// one), and the right colour space for `channels` (`GRAY` for grey, `RGB ` for colour). A CMYK
/// JPEG's profile is dropped, for instance, because its pixels are converted to RGB.
pub(crate) fn usable(profile: Vec<u8>, channels: usize) -> Option<Vec<u8>> {
    if profile.len() < 132 || profile.len() > MAX_BYTES {
        return None;
    }
    let declared = u32::from_be_bytes(profile[0..4].try_into().ok()?) as usize;
    let class = &profile[12..16];
    let colour_space = &profile[16..20];
    let expected_space: &[u8] = if channels <= 2 { b"GRAY" } else { b"RGB " };
    let fits = declared == profile.len()
        && &profile[36..40] == b"acsp"
        && matches!(class, b"scnr" | b"mntr" | b"prtr" | b"spac")
        && colour_space == expected_space;
    fits.then_some(profile)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(class: &[u8; 4], space: &[u8; 4], len: usize) -> Vec<u8> {
        let mut out = vec![0; len];
        out[0..4].copy_from_slice(&(len as u32).to_be_bytes());
        out[12..16].copy_from_slice(class);
        out[16..20].copy_from_slice(space);
        out[36..40].copy_from_slice(b"acsp");
        out
    }

    #[test]
    fn profiles_are_kept_only_when_they_fit_the_pixels() {
        let rgb = profile(b"mntr", b"RGB ", 600);
        assert_eq!(usable(rgb.clone(), 3), Some(rgb.clone()));
        assert_eq!(usable(rgb.clone(), 4), Some(rgb.clone()));
        assert_eq!(usable(rgb, 1), None);
        let gray = profile(b"mntr", b"GRAY", 400);
        assert_eq!(usable(gray.clone(), 1), Some(gray.clone()));
        assert_eq!(usable(gray.clone(), 2), Some(gray.clone()));
        assert_eq!(usable(gray, 3), None);
        for class in [b"scnr", b"prtr", b"spac"] {
            assert!(usable(profile(class, b"RGB ", 200), 3).is_some());
        }
    }

    #[test]
    fn malformed_or_unsuitable_profiles_are_dropped() {
        let mut no_signature = profile(b"mntr", b"RGB ", 200);
        no_signature[36] = b'x';
        let mut wrong_size = profile(b"mntr", b"RGB ", 200);
        wrong_size[3] = 0;
        for bad in [
            no_signature,
            wrong_size,
            profile(b"link", b"RGB ", 200),
            profile(b"abst", b"RGB ", 200),
            profile(b"nmcl", b"RGB ", 200),
            profile(b"mntr", b"CMYK", 200),
            profile(b"mntr", b"RGB ", 100),
            profile(b"mntr", b"RGB ", MAX_BYTES + 4),
        ] {
            assert_eq!(usable(bad, 3), None);
        }
    }
}
