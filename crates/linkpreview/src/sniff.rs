//! What a response holds: HTML to read, an image to keep, or nothing previews use.

use encoding_rs::Encoding;
use percent_encoding::percent_decode_str;
use url::Url;

use crate::text::{MAX_TITLE_CHARS, clean};

/// What the `Content-Type` header says a response holds.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    /// `text/html` or `application/xhtml+xml`, with the charset the header names, if any.
    Html(Option<&'static Encoding>),
    /// An `image/*` type, `application/octet-stream` or no type: an image if its bytes say so.
    MaybeImage,
    /// Anything else (the media type, lowercased), which can't have a preview.
    Other(String),
}

/// Reads a `Content-Type` header value.
pub(crate) fn kind(content_type: Option<&[u8]>) -> Kind {
    let value = String::from_utf8_lossy(content_type.unwrap_or_default());
    let mut parts = value.split(';');
    let essence = parts.next().unwrap_or_default().trim().to_ascii_lowercase();
    match essence.as_str() {
        "text/html" | "application/xhtml+xml" => {
            let charset = parts.find_map(|parameter| {
                let (name, value) = parameter.split_once('=')?;
                name.trim()
                    .eq_ignore_ascii_case("charset")
                    .then(|| value.trim().trim_matches('"'))
            });
            Kind::Html(charset.and_then(|label| Encoding::for_label(label.as_bytes())))
        }
        "" | "application/octet-stream" => Kind::MaybeImage,
        _ if essence.starts_with("image/") => Kind::MaybeImage,
        _ => Kind::Other(essence.chars().take(100).collect()),
    }
}

/// Bytes enough to recognise every image format previews accept.
pub(crate) const MAGIC_BYTES: usize = 12;

/// Whether `bytes` start like a JPEG, PNG, GIF or WebP file, the only images previews keep.
pub(crate) fn is_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
}

/// The file name at the end of a URL's path, decoded and cleaned like a title.
pub(crate) fn file_name(url: &Url) -> Option<String> {
    let segment = url.path_segments()?.next_back()?;
    clean(
        &percent_decode_str(segment).decode_utf8_lossy(),
        MAX_TITLE_CHARS,
    )
}

#[cfg(test)]
mod tests {
    use encoding_rs::{SHIFT_JIS, UTF_8, WINDOWS_1252};

    use super::*;

    fn kind_of(content_type: &str) -> Kind {
        kind(Some(content_type.as_bytes()))
    }

    #[test]
    fn html_with_its_charset() {
        assert_eq!(kind_of("text/html"), Kind::Html(None));
        assert_eq!(kind_of("text/html; charset=UTF-8"), Kind::Html(Some(UTF_8)));
        assert_eq!(
            kind_of(r#"Text/HTML;Charset="Shift_JIS""#),
            Kind::Html(Some(SHIFT_JIS))
        );
        assert_eq!(
            kind_of("application/xhtml+xml; q=1; charset = iso-8859-1 "),
            Kind::Html(Some(WINDOWS_1252))
        );
        assert_eq!(kind_of("text/html; charset=klingon"), Kind::Html(None));
        assert_eq!(kind_of("text/html; charset="), Kind::Html(None));
    }

    #[test]
    fn maybe_images() {
        for content_type in [
            "image/png",
            "image/JPEG",
            "image/svg+xml",
            "application/octet-stream",
            "",
            "  ",
        ] {
            assert_eq!(kind_of(content_type), Kind::MaybeImage, "{content_type:?}");
        }
        assert_eq!(kind(None), Kind::MaybeImage);
    }

    #[test]
    fn everything_else() {
        assert_eq!(
            kind_of("application/pdf"),
            Kind::Other("application/pdf".into())
        );
        assert_eq!(
            kind_of("Text/Plain; charset=utf-8"),
            Kind::Other("text/plain".into())
        );
        assert_eq!(
            kind_of("application/json"),
            Kind::Other("application/json".into())
        );
        assert_eq!(kind_of("video/mp4"), Kind::Other("video/mp4".into()));
        let long = format!("application/{}", "x".repeat(500));
        let Kind::Other(shortened) = kind_of(&long) else {
            panic!()
        };
        assert_eq!(shortened.chars().count(), 100);
        assert_eq!(
            kind(Some(b"text/\xffhtml")),
            Kind::Other("text/\u{fffd}html".into())
        );
    }

    #[test]
    fn recognises_accepted_images_by_their_first_bytes() {
        for image in [
            &b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01"[..],
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR",
            b"GIF87a\x01\x00\x01\x00\x80\x00\x00",
            b"GIF89a\x01\x00\x01\x00\x80\x00\x00",
            b"RIFF\x24\x00\x00\x00WEBPVP8 ",
        ] {
            assert!(is_image(&image[..MAGIC_BYTES]), "{image:?}");
        }
    }

    #[test]
    fn refuses_everything_else() {
        for bytes in [
            &b""[..],
            b"\xff\xd8",
            b"\x89PNG",
            b"GIF88a",
            b"RIFF\x24\x00\x00\x00WAVEfmt ",
            b"RIFF\x24\x00\x00\x00WEB",
            b"<!doctype html><html>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\">",
            b"BM\x36\x00\x0c\x00",
            b"\x00\x00\x00\x1cftypavif",
            b"%PDF-1.7",
        ] {
            assert!(!is_image(bytes), "{bytes:?}");
        }
    }

    fn name(url: &str) -> Option<String> {
        file_name(&Url::parse(url).unwrap())
    }

    #[test]
    fn file_names_come_from_the_last_path_segment() {
        assert_eq!(
            name("https://example.com/photos/cat.jpg").as_deref(),
            Some("cat.jpg")
        );
        assert_eq!(
            name("https://example.com/a/cat%20pic.jpg?size=large#top").as_deref(),
            Some("cat pic.jpg")
        );
        assert_eq!(
            name("https://example.com/caf%C3%A9.png").as_deref(),
            Some("café.png")
        );
        assert_eq!(
            name("https://example.com/%FF.png").as_deref(),
            Some("\u{fffd}.png")
        );
    }

    #[test]
    fn no_file_name_is_none() {
        assert_eq!(name("https://example.com/"), None);
        assert_eq!(name("https://example.com/photos/"), None);
        assert_eq!(name("https://example.com/%00%07"), None);
    }

    #[test]
    fn file_names_are_cleaned_like_titles() {
        assert_eq!(
            name("https://example.com/%E2%80%AEgnp.exe").as_deref(),
            Some("gnp.exe")
        );
        assert_eq!(
            name("https://example.com/a%0A%09b.png").as_deref(),
            Some("a b.png")
        );
        let long = name(&format!("https://example.com/{}.png", "a".repeat(300))).unwrap();
        assert_eq!(long, format!("{}…", "a".repeat(199)));
    }
}
