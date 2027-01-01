//! The ICC colour profile, the one piece of metadata that survives, rebuilt with only what defines
//! colour. Dropping it would shift the colours of phone photos (Display P3); keeping it whole
//! would keep what a display's profile says about the display: its maker and model, often its
//! serial number, when it was made, and vendors' private data.

/// Largest profile kept. Display profiles are a few kilobytes; a bigger one is dropped.
pub(crate) const MAX_BYTES: usize = 1 << 20;

/// Most tags a kept profile may list.
const MAX_TAGS: usize = 100;

/// The description every kept profile gets instead of its own.
const DESCRIPTION: &str = "Beacon colour profile";

/// The copyright every kept profile gets instead of its own. Validators require one.
const COPYRIGHT: &str = "No copyright, use freely";

/// The tags that define colour, with the types each may have: primaries and tone curves, white
/// and black points, chromatic adaptation, lookup tables, the gamut tag and coding-independent
/// code points. Everything else goes, such as the description and copyright, the device's maker
/// and model, Apple's model tag, video card calibration, metadata and private tags.
const COLOUR_TAGS: &[(&[u8; 4], &[&[u8; 4]])] = &[
    (b"rXYZ", &[b"XYZ "]),
    (b"gXYZ", &[b"XYZ "]),
    (b"bXYZ", &[b"XYZ "]),
    (b"wtpt", &[b"XYZ "]),
    (b"bkpt", &[b"XYZ "]),
    (b"rTRC", &[b"curv", b"para"]),
    (b"gTRC", &[b"curv", b"para"]),
    (b"bTRC", &[b"curv", b"para"]),
    (b"kTRC", &[b"curv", b"para"]),
    (b"chad", &[b"sf32"]),
    (b"A2B0", &[b"mft1", b"mft2", b"mAB "]),
    (b"A2B1", &[b"mft1", b"mft2", b"mAB "]),
    (b"A2B2", &[b"mft1", b"mft2", b"mAB "]),
    (b"B2A0", &[b"mft1", b"mft2", b"mBA "]),
    (b"B2A1", &[b"mft1", b"mft2", b"mBA "]),
    (b"B2A2", &[b"mft1", b"mft2", b"mBA "]),
    (b"gamt", &[b"mft1", b"mft2", b"mBA "]),
    (b"D2B0", &[b"mpet"]),
    (b"D2B1", &[b"mpet"]),
    (b"D2B2", &[b"mpet"]),
    (b"D2B3", &[b"mpet"]),
    (b"B2D0", &[b"mpet"]),
    (b"B2D1", &[b"mpet"]),
    (b"B2D2", &[b"mpet"]),
    (b"B2D3", &[b"mpet"]),
    (b"cicp", &[b"cicp"]),
];

fn be32(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// The profile rebuilt for the pixels it will be embedded with, or `None` if it can't describe
/// them or can't be read safely.
///
/// It must have a well-formed header of version 2 to 4; be an input, display, output or
/// colour-space profile (not a device link, abstract or named-colour one); be in the colour space
/// of the pixels (`GRAY` for one or two `channels`, `RGB ` otherwise: a CMYK JPEG's profile is
/// dropped, for instance, because its pixels are converted to RGB); list each tag once, within
/// the profile; and hold what turns its colours into the connection space, primaries and curves
/// or a lookup table.
///
/// The rebuilt profile keeps the colour tags byte for byte and gets a generic description and
/// copyright. The header keeps its colour fields and zeroes those that identify where the profile
/// came from: the preferred CMM, creation date, platform, vendor flags, device maker, model and
/// attributes, creator and profile ID (zero meaning not computed).
pub(crate) fn sanitise(profile: &[u8], channels: usize) -> Option<Vec<u8>> {
    if profile.len() < 132 || profile.len() > MAX_BYTES {
        return None;
    }
    let major_version = profile[8];
    let class = &profile[12..16];
    let expected_space: &[u8] = if channels <= 2 { b"GRAY" } else { b"RGB " };
    let fits = be32(profile, 0)? == profile.len()
        && (2..=4).contains(&major_version)
        && matches!(class, b"scnr" | b"mntr" | b"prtr" | b"spac")
        && &profile[16..20] == expected_space
        && &profile[36..40] == b"acsp";
    let count = be32(profile, 128)?;
    if !fits || count > MAX_TAGS {
        return None;
    }
    let data_start = 132 + 12 * count;
    let table = profile.get(132..data_start)?;

    // The colour tags, as (signature, offset, size), in the profile's order.
    let mut kept: Vec<(&[u8; 4], usize, usize)> = Vec::new();
    let mut seen: Vec<&[u8; 4]> = Vec::with_capacity(count);
    for entry in table.as_chunks::<12>().0 {
        let signature: &[u8; 4] = entry[..4].try_into().ok()?;
        let (offset, size) = (be32(entry, 4)?, be32(entry, 8)?);
        let data = profile.get(offset..offset.checked_add(size)?)?;
        if offset < data_start || seen.contains(&signature) {
            return None;
        }
        seen.push(signature);
        if let Some((_, types)) = COLOUR_TAGS.iter().find(|(tag, _)| *tag == signature) {
            if !types.iter().any(|kind| data.starts_with(&kind[..])) {
                return None;
            }
            kept.push((signature, offset, size));
        }
    }
    let has = |tag: &[u8; 4]| kept.iter().any(|(signature, ..)| *signature == tag);
    let matrix: &[&[u8; 4]] = if channels <= 2 {
        &[b"kTRC"]
    } else {
        &[b"rXYZ", b"gXYZ", b"bXYZ", b"rTRC", b"gTRC", b"bTRC"]
    };
    if !(has(b"A2B0") || has(b"D2B0") || matrix.iter().all(|tag| has(tag))) {
        return None;
    }

    let mut out = profile[..128].to_vec();
    for range in [4..8, 24..36, 40..44, 48..64, 80..128] {
        out[range].fill(0);
    }
    // Only the ICC's own flags: embedded, and not to be used independently of the image.
    let flags = u32::from_be_bytes(out[44..48].try_into().ok()?) & 0b11;
    out[44..48].copy_from_slice(&flags.to_be_bytes());
    let count = kept.len() + 2;
    out.extend_from_slice(&(count as u32).to_be_bytes());
    let table_at = out.len();
    out.resize(table_at + 12 * count, 0);

    // Each tag's data starts on a four-byte boundary; tags that shared data still do.
    let append = |out: &mut Vec<u8>, data: &[u8]| {
        let at = out.len();
        out.extend_from_slice(data);
        out.resize(out.len().next_multiple_of(4), 0);
        at
    };
    let (description, copyright) = if major_version >= 4 {
        (multi_localised(DESCRIPTION), multi_localised(COPYRIGHT))
    } else {
        (text_description(DESCRIPTION), text(COPYRIGHT))
    };
    let mut entries = vec![
        (b"desc", append(&mut out, &description), description.len()),
        (b"cprt", append(&mut out, &copyright), copyright.len()),
    ];
    let mut copied: Vec<((usize, usize), usize)> = Vec::new();
    for &(signature, offset, size) in &kept {
        let at = match copied.iter().find(|(range, _)| *range == (offset, size)) {
            Some(&(_, at)) => at,
            None => {
                let at = append(&mut out, &profile[offset..offset + size]);
                copied.push(((offset, size), at));
                at
            }
        };
        entries.push((signature, at, size));
    }
    for (i, (signature, at, size)) in entries.into_iter().enumerate() {
        let entry = table_at + 12 * i;
        out[entry..entry + 4].copy_from_slice(signature);
        out[entry + 4..entry + 8].copy_from_slice(&(at as u32).to_be_bytes());
        out[entry + 8..entry + 12].copy_from_slice(&(size as u32).to_be_bytes());
    }
    let len = out.len() as u32;
    out[0..4].copy_from_slice(&len.to_be_bytes());
    Some(out)
}

/// A version 2 description (`textDescriptionType`): ASCII, without the Unicode and ScriptCode
/// versions.
fn text_description(text: &str) -> Vec<u8> {
    let mut out = b"desc\0\0\0\0".to_vec();
    out.extend_from_slice(&(text.len() as u32 + 1).to_be_bytes());
    out.extend_from_slice(text.as_bytes());
    out.push(0);
    // Unicode language and count, ScriptCode code and count, and its 67 bytes, all zero.
    out.extend_from_slice(&[0; 4 + 4 + 2 + 1 + 67]);
    out
}

/// A version 2 copyright (`textType`): ASCII, ending in NUL.
fn text(text: &str) -> Vec<u8> {
    let mut out = b"text\0\0\0\0".to_vec();
    out.extend_from_slice(text.as_bytes());
    out.push(0);
    out
}

/// A version 4 description or copyright (`multiLocalizedUnicodeType`): one record, in US English.
fn multi_localised(text: &str) -> Vec<u8> {
    let utf16: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
    let mut out = b"mluc\0\0\0\0".to_vec();
    // One record of 12 bytes: language, country, the string's length and its offset in the tag.
    out.extend_from_slice(&1_u32.to_be_bytes());
    out.extend_from_slice(&12_u32.to_be_bytes());
    out.extend_from_slice(b"enUS");
    out.extend_from_slice(&(utf16.len() as u32).to_be_bytes());
    out.extend_from_slice(&28_u32.to_be_bytes());
    out.extend_from_slice(&utf16);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn xyz(x: i32, y: i32, z: i32) -> Vec<u8> {
        let mut out = b"XYZ \0\0\0\0".to_vec();
        for value in [x, y, z] {
            out.extend_from_slice(&value.to_be_bytes());
        }
        out
    }

    fn typed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        [&kind[..], &[0; 4], body].concat()
    }

    /// A gamma curve of 2.2, in u8Fixed8.
    fn curve() -> Vec<u8> {
        typed(b"curv", &[0, 0, 0, 1, 0x02, 0x33])
    }

    /// A header like a Mac display profile's, naming its maker, model and creator, with a
    /// creation date, vendor flags and a profile ID, then `tags`. Tags with identical data share
    /// it, as profiles' tone curves do.
    fn profile(
        version: u8,
        class: &[u8; 4],
        space: &[u8; 4],
        tags: &[(&[u8; 4], Vec<u8>)],
    ) -> Vec<u8> {
        let mut out = vec![0; 128];
        out[4..8].copy_from_slice(b"appl");
        out[8] = version;
        out[12..16].copy_from_slice(class);
        out[16..20].copy_from_slice(space);
        out[20..24].copy_from_slice(b"XYZ ");
        out[24..36].copy_from_slice(&[0x07, 0xE8, 0, 5, 0, 6, 0, 7, 0, 8, 0, 9]);
        out[36..40].copy_from_slice(b"acsp");
        out[40..44].copy_from_slice(b"APPL");
        out[44..48].copy_from_slice(&[0, 0x12, 0, 1]);
        out[48..52].copy_from_slice(b"APPL");
        out[52..56].copy_from_slice(b"BCN1");
        out[56..64].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        out[68..80].copy_from_slice(&[0, 0, 0xF6, 0xD6, 0, 1, 0, 0, 0, 0, 0xD3, 0x2D]);
        out[80..84].copy_from_slice(b"appl");
        out[84..100].copy_from_slice(&[0xAB; 16]);
        out.extend_from_slice(&(tags.len() as u32).to_be_bytes());
        let table = out.len();
        out.resize(table + 12 * tags.len(), 0);
        let mut stored: Vec<(&[u8], usize)> = Vec::new();
        for (i, (signature, data)) in tags.iter().enumerate() {
            let at = if let Some(&(_, at)) = stored.iter().find(|(d, _)| *d == &data[..]) {
                at
            } else {
                let at = out.len();
                out.extend_from_slice(data);
                out.resize(out.len().next_multiple_of(4), 0);
                stored.push((data, at));
                at
            };
            let entry = table + 12 * i;
            out[entry..entry + 4].copy_from_slice(*signature);
            out[entry + 4..entry + 8].copy_from_slice(&(at as u32).to_be_bytes());
            out[entry + 8..entry + 12].copy_from_slice(&(data.len() as u32).to_be_bytes());
        }
        let len = out.len() as u32;
        out[0..4].copy_from_slice(&len.to_be_bytes());
        out
    }

    /// The tags of a profile: signature, offset and data.
    fn tags(profile: &[u8]) -> Vec<([u8; 4], usize, Vec<u8>)> {
        let count = u32::from_be_bytes(profile[128..132].try_into().unwrap()) as usize;
        (0..count)
            .map(|i| {
                let entry = &profile[132 + 12 * i..144 + 12 * i];
                let offset = u32::from_be_bytes(entry[4..8].try_into().unwrap()) as usize;
                let size = u32::from_be_bytes(entry[8..12].try_into().unwrap()) as usize;
                let signature = entry[..4].try_into().unwrap();
                (signature, offset, profile[offset..offset + size].to_vec())
            })
            .collect()
    }

    fn rgb_colour() -> Vec<(&'static [u8; 4], Vec<u8>)> {
        vec![
            (b"rXYZ", xyz(0x6FA2, 0x38F5, 0x0390)),
            (b"gXYZ", xyz(0x6299, 0xB785, 0x18DA)),
            (b"bXYZ", xyz(0x24A0, 0x0F84, 0xB6CF)),
            (b"rTRC", curve()),
            (b"gTRC", curve()),
            (b"bTRC", curve()),
            (b"wtpt", xyz(0xF6D6, 0x10000, 0xD32D)),
        ]
    }

    /// What identifies a display, as its profile carries it.
    fn identifying() -> Vec<(&'static [u8; 4], Vec<u8>)> {
        vec![
            (b"desc", text_description("BEACON DISPLAY 27")),
            (b"cprt", typed(b"text", b"Copyright BEACON\0")),
            (b"dmnd", text_description("BEACON MAKER")),
            (b"dmdd", text_description("BEACON MODEL")),
            (b"mmod", typed(b"mmod", b"BEACON SERIAL 0123456789")),
            (b"vcgt", typed(b"vcgt", &[0, 0, 0, 1, 0, 3, 0, 1, 0, 8])),
            (b"meta", typed(b"dict", b"BEACON METADATA")),
            (b"ZZZZ", b"BEACON PRIVATE".to_vec()),
        ]
    }

    fn contains(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|w| w == needle)
    }

    #[test]
    fn a_profile_keeps_its_colour_tags_and_loses_what_identifies_it() {
        let colour = [
            rgb_colour(),
            vec![
                (b"chad", typed(b"sf32", &[0x55; 36])),
                (b"bkpt", xyz(0, 0, 0)),
            ],
        ]
        .concat();
        let mut all = identifying();
        all.splice(3..3, colour.clone());
        let original = profile(2, b"mntr", b"RGB ", &all);
        let kept = sanitise(&original, 3).unwrap();

        let kept_tags = tags(&kept);
        assert_eq!(&kept_tags[0].0, b"desc");
        assert_eq!(kept_tags[0].2, text_description(DESCRIPTION));
        assert_eq!(&kept_tags[1].0, b"cprt");
        assert_eq!(kept_tags[1].2, b"text\0\0\0\0No copyright, use freely\0");
        let kept_colour: Vec<_> = kept_tags[2..]
            .iter()
            .map(|(signature, _, data)| (signature, data.clone()))
            .collect();
        let expected: Vec<_> = colour.iter().map(|(s, d)| (*s, d.clone())).collect();
        assert_eq!(kept_colour, expected);
        // The three channels' curves are still stored once.
        assert_eq!(kept_tags[5].1, kept_tags[6].1);
        assert_eq!(kept_tags[6].1, kept_tags[7].1);
        assert!(!contains(&kept, b"BEACON"));

        // The header: its colour fields as they were, the rest zero, the size the new one's.
        assert_eq!(
            u32::from_be_bytes(kept[0..4].try_into().unwrap()) as usize,
            kept.len()
        );
        assert_eq!(kept.len() % 4, 0);
        for range in [8..24, 36..40, 64..80] {
            assert_eq!(kept[range.clone()], original[range]);
        }
        assert_eq!(kept[44..48], [0, 0, 0, 1], "only the embedded flag is left");
        for range in [4..8, 24..36, 40..44, 48..64, 80..128] {
            assert!(kept[range.clone()].iter().all(|&b| b == 0), "{range:?}");
        }
        // Rebuilding a rebuilt profile changes nothing.
        assert_eq!(sanitise(&kept, 3), Some(kept));
    }

    #[test]
    fn version_4_grey_and_lookup_table_profiles_are_rebuilt_too() {
        // A version 4 profile's description and copyright are multilingual Unicode.
        let original = profile(4, b"mntr", b"RGB ", &[identifying(), rgb_colour()].concat());
        let kept = sanitise(&original, 3).unwrap();
        let kept_tags = tags(&kept);
        assert_eq!(kept_tags[0].2, multi_localised(DESCRIPTION));
        assert_eq!(&kept_tags[1].0, b"cprt");
        assert_eq!(kept_tags[1].2, multi_localised("No copyright, use freely"));
        assert!(!contains(&kept, b"BEACON"));

        let grey = profile(
            2,
            b"mntr",
            b"GRAY",
            &[(b"desc", text_description("BEACON")), (b"kTRC", curve())],
        );
        let kept = sanitise(&grey, 1).unwrap();
        let kept_tags = tags(&kept);
        assert_eq!(kept_tags.len(), 3);
        assert_eq!((&kept_tags[2].0, &kept_tags[2].2), (b"kTRC", &curve()));

        let lut = profile(
            4,
            b"prtr",
            b"RGB ",
            &[
                (b"A2B0", typed(b"mAB ", &[3, 3, 0, 0, 0, 0, 0, 32])),
                (b"B2A0", typed(b"mBA ", &[3, 3, 0, 0, 0, 0, 0, 32])),
                (b"gamt", typed(b"mft2", &[3, 1, 2, 0])),
                (b"wtpt", xyz(0xF6D6, 0x10000, 0xD32D)),
            ],
        );
        let kept = sanitise(&lut, 3).unwrap();
        let signatures: Vec<_> = tags(&kept).into_iter().map(|(s, ..)| s).collect();
        assert_eq!(
            signatures,
            [*b"desc", *b"cprt", *b"A2B0", *b"B2A0", *b"gamt", *b"wtpt"]
        );
    }

    #[test]
    fn profiles_are_kept_only_when_they_fit_the_pixels() {
        let rgb = profile(2, b"mntr", b"RGB ", &rgb_colour());
        assert!(sanitise(&rgb, 3).is_some());
        assert!(sanitise(&rgb, 4).is_some());
        assert_eq!(sanitise(&rgb, 1), None);
        let grey = profile(2, b"mntr", b"GRAY", &[(b"kTRC", curve())]);
        assert!(sanitise(&grey, 1).is_some());
        assert!(sanitise(&grey, 2).is_some());
        assert_eq!(sanitise(&grey, 3), None);
        for class in [b"scnr", b"prtr", b"spac"] {
            assert!(sanitise(&profile(2, class, b"RGB ", &rgb_colour()), 3).is_some());
        }
    }

    #[test]
    fn profiles_that_cant_be_read_safely_or_describe_no_colour_are_dropped() {
        let good = profile(2, b"mntr", b"RGB ", &rgb_colour());
        let with = |change: &dyn Fn(&mut Vec<u8>)| {
            let mut bad = good.clone();
            change(&mut bad);
            bad
        };
        // The first tag entry is at 132: signature, offset, size.
        let out_of_bounds = with(&|p| p[140..144].copy_from_slice(&u32::MAX.to_be_bytes()));
        let over_the_table = with(&|p| p[136..140].copy_from_slice(&132_u32.to_be_bytes()));
        let duplicate = with(&|p| p[144..148].copy_from_slice(b"rXYZ"));
        let wrong_type = with(&|p| {
            let offset = u32::from_be_bytes(p[136..140].try_into().unwrap()) as usize;
            p[offset..offset + 4].copy_from_slice(b"curv");
        });
        let too_many = with(&|p| p[128..132].copy_from_slice(&(MAX_TAGS as u32 + 1).to_be_bytes()));
        let table_past_the_end = with(&|p| p[128..132].copy_from_slice(&1000_u32.to_be_bytes()));
        let mut incomplete = rgb_colour();
        incomplete.retain(|(s, _)| *s != b"bTRC");
        let mut no_signature = good.clone();
        no_signature[36] = b'x';
        let mut wrong_size = good.clone();
        wrong_size[3] ^= 4;
        for (name, bad) in [
            ("a tag past the end", out_of_bounds),
            ("a tag over the table", over_the_table),
            ("a tag twice", duplicate),
            ("a colour tag of the wrong type", wrong_type),
            ("too many tags", too_many),
            ("a table past the end", table_past_the_end),
            (
                "no colour tags",
                profile(2, b"mntr", b"RGB ", &identifying()),
            ),
            (
                "primaries without a curve",
                profile(2, b"mntr", b"RGB ", &incomplete),
            ),
            ("version 5", profile(5, b"mntr", b"RGB ", &rgb_colour())),
            ("a device link", profile(2, b"link", b"RGB ", &rgb_colour())),
            (
                "an abstract profile",
                profile(2, b"abst", b"RGB ", &rgb_colour()),
            ),
            ("named colours", profile(2, b"nmcl", b"RGB ", &rgb_colour())),
            ("CMYK", profile(2, b"mntr", b"CMYK", &rgb_colour())),
            ("no signature", no_signature),
            ("the wrong size", wrong_size),
            ("a header alone", good[..128].to_vec()),
            (
                "too large",
                profile(
                    2,
                    b"mntr",
                    b"RGB ",
                    &[rgb_colour(), vec![(b"ZZZZ", vec![0; MAX_BYTES])]].concat(),
                ),
            ),
        ] {
            assert_eq!(sanitise(&bad, 3), None, "{name}");
        }
    }
}
