//! Reading the one EXIF field the pipeline uses: the orientation. Nothing else in EXIF survives.

use crate::pixels::Orientation;

/// The orientation recorded in an EXIF block (a TIFF structure, with or without the `Exif\0\0`
/// prefix JPEG uses). Anything missing or malformed means upright.
pub(crate) fn orientation(exif: &[u8]) -> Orientation {
    read_orientation(exif)
        .and_then(Orientation::from_exif)
        .unwrap_or(Orientation::Normal)
}

fn read_orientation(exif: &[u8]) -> Option<u16> {
    let tiff = exif.strip_prefix(b"Exif\0\0").unwrap_or(exif);
    let little_endian = match tiff.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let u16_at = |at: usize| {
        let bytes: [u8; 2] = tiff.get(at..at + 2)?.try_into().ok()?;
        Some(if little_endian {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let u32_at = |at: usize| {
        let bytes: [u8; 4] = tiff.get(at..at + 4)?.try_into().ok()?;
        Some(if little_endian {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    };
    let ifd0 = usize::try_from(u32_at(4)?).ok()?;
    let entries = usize::from(u16_at(ifd0)?);
    (0..entries).find_map(|i| {
        let entry = ifd0 + 2 + i * 12;
        let tag = u16_at(entry)?;
        let kind = u16_at(entry + 2)?;
        // Orientation: tag 0x0112, one SHORT (type 3), stored in the entry itself.
        (tag == 0x0112 && kind == 3 && u32_at(entry + 4)? >= 1).then(|| u16_at(entry + 8))?
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiff(little_endian: bool, entries: &[(u16, u16, u32, u16)]) -> Vec<u8> {
        let mut out = if little_endian {
            b"II*\0\x08\0\0\0".to_vec()
        } else {
            b"MM\0*\0\0\0\x08".to_vec()
        };
        let push16 = |out: &mut Vec<u8>, v: u16| {
            out.extend_from_slice(&if little_endian {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            })
        };
        let push32 = |out: &mut Vec<u8>, v: u32| {
            out.extend_from_slice(&if little_endian {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            })
        };
        push16(&mut out, entries.len() as u16);
        for &(tag, kind, count, value) in entries {
            push16(&mut out, tag);
            push16(&mut out, kind);
            push32(&mut out, count);
            push16(&mut out, value);
            push16(&mut out, 0);
        }
        push32(&mut out, 0);
        out
    }

    #[test]
    fn orientation_is_read_in_either_byte_order_and_after_other_tags() {
        for little_endian in [true, false] {
            let exif = tiff(little_endian, &[(0x010F, 2, 4, 0), (0x0112, 3, 1, 6)]);
            assert_eq!(orientation(&exif), Orientation::Rotate90);
            let mut prefixed = b"Exif\0\0".to_vec();
            prefixed.extend_from_slice(&exif);
            assert_eq!(orientation(&prefixed), Orientation::Rotate90);
        }
    }

    #[test]
    fn anything_malformed_means_upright() {
        let cases: Vec<Vec<u8>> = vec![
            vec![],
            b"II*\0".to_vec(),
            b"XX*\0\x08\0\0\0\x01\0".to_vec(),
            // An IFD offset past the end.
            b"II*\0\xff\xff\xff\x7f".to_vec(),
            // The wrong type, no count, or a value outside 1–8.
            tiff(true, &[(0x0112, 4, 1, 6)]),
            tiff(true, &[(0x0112, 3, 0, 6)]),
            tiff(true, &[(0x0112, 3, 1, 9)]),
            // More entries announced than there are.
            {
                let mut short = tiff(true, &[(0x0112, 3, 1, 6)]);
                short[8] = 200;
                short.truncate(14);
                short
            },
        ];
        for exif in cases {
            assert_eq!(orientation(&exif), Orientation::Normal, "{exif:?}");
        }
    }
}
