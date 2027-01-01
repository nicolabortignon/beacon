//! Telling images from files by their bytes.

use crate::ImageFormat;

/// What an upload is, judged by its bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Sniffed {
    /// One of the formats [`process_image`](crate::process_image) cleans.
    Image(ImageFormat),
    /// Anything else, stored as uploaded and only ever served as a download.
    File { content_type: String },
}

impl Sniffed {
    /// The media type to serve it with.
    pub fn content_type(&self) -> &str {
        match self {
            Self::Image(format) => format.content_type(),
            Self::File { content_type } => content_type,
        }
    }
}

/// The type of anything we can't tell.
const UNKNOWN: &str = "application/octet-stream";

/// Sniffs an upload from its first bytes (`head`: the first 4 KiB or fewer) and its name.
///
/// - Magic bytes alone make an image: a JPEG called `notes.txt` is still a JPEG.
/// - Anything else is a file. Its type comes from its magic bytes, then from its extension, then
///   it's `application/octet-stream`. When the magic bytes name only a container (ZIP, an OLE
///   compound file, XML), an extension naming a format of that container wins: `deck.key` is a
///   Keynote file, not any ZIP.
/// - Text has no magic bytes, so a text extension (`.txt`, `.csv`, `.tsv`, `.md`, `.log`) beats
///   any guess from the first characters (HTML, XML, SVG, a `#!` script): `notes.txt` starting
///   with `<html>` is `text/plain`.
/// - A file is never given an image type its bytes contradict: `cat.jpg` holding text is
///   `application/octet-stream`.
pub fn sniff(head: &[u8], file_name: &str) -> Sniffed {
    if let Some(format) = image_format(head) {
        return Sniffed::Image(format);
    }
    let by_magic = magic_type(head);
    let by_extension = extension(file_name).and_then(extension_type);
    let content_type = match (by_magic, by_extension) {
        (Some(magic), Some(known)) if known.family.contains(magic) => known.content_type,
        (Some(magic), _) => magic,
        (None, Some(known)) => known.content_type,
        (None, None) => UNKNOWN,
    };
    let content_type = if is_processed_image_type(content_type) {
        UNKNOWN
    } else {
        content_type
    };
    Sniffed::File {
        content_type: content_type.to_owned(),
    }
}

fn image_format(head: &[u8]) -> Option<ImageFormat> {
    if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(ImageFormat::Jpeg)
    } else if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(ImageFormat::Png)
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        Some(ImageFormat::Gif)
    } else if head.len() >= 12 && head.starts_with(b"RIFF") && &head[8..12] == b"WEBP" {
        Some(ImageFormat::WebP)
    } else {
        None
    }
}

fn is_processed_image_type(content_type: &str) -> bool {
    [
        ImageFormat::Jpeg,
        ImageFormat::Png,
        ImageFormat::Gif,
        ImageFormat::WebP,
    ]
    .iter()
    .any(|format| format.content_type() == content_type)
}

/// The type the magic bytes give. `infer` knows about a hundred formats; SVG, which it doesn't,
/// is recognised by its root element.
fn magic_type(head: &[u8]) -> Option<&'static str> {
    let inferred = infer::get(head).map(|kind| kind.mime_type());
    match inferred {
        None | Some("text/xml") if looks_like_svg(head) => Some("image/svg+xml"),
        other => other,
    }
}

/// Markup, not HTML, with an `<svg` element in the head.
fn looks_like_svg(head: &[u8]) -> bool {
    let text = head.strip_prefix(b"\xef\xbb\xbf").unwrap_or(head);
    let text = text.trim_ascii_start();
    text.starts_with(b"<")
        && text
            .windows(4)
            .any(|window| window.eq_ignore_ascii_case(b"<svg"))
}

/// The lowercased extension of the last path component: `pdf` for `dir/Report.PDF`. Hidden files
/// such as `.txt` have none.
fn extension(file_name: &str) -> Option<String> {
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, extension) = base.rsplit_once('.')?;
    let usable = !stem.is_empty()
        && (1..=10).contains(&extension.len())
        && extension.bytes().all(|b| b.is_ascii_alphanumeric());
    usable.then(|| extension.to_ascii_lowercase())
}

/// Formats whose magic bytes don't settle the type: containers, whose magic bytes don't say which
/// format they hold, and text, which has none.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Family {
    /// Not a container: the magic bytes, when there are any, win.
    Alone,
    /// ZIP archives: Office Open XML, OpenDocument, iWork, EPUB, Java and Android packages.
    Zip,
    /// OLE compound files: Office 97–2003 and Outlook messages. Without its `cfb` feature,
    /// `infer` calls every one of them `application/msword`.
    Ole,
    /// XML documents.
    Xml,
    /// Plain text, whose first characters can look like HTML, XML, SVG or a `#!` script.
    Text,
}

impl Family {
    /// Whether `magic`, a type from magic bytes, is this family's container, or for text a guess
    /// from the first characters.
    fn contains(self, magic: &str) -> bool {
        match self {
            Self::Alone => false,
            Self::Zip => magic == "application/zip",
            Self::Ole => matches!(magic, "application/msword" | "application/x-ole-storage"),
            Self::Xml => magic == "text/xml",
            Self::Text => matches!(
                magic,
                "text/html" | "text/xml" | "text/x-shellscript" | "image/svg+xml"
            ),
        }
    }
}

struct Known {
    content_type: &'static str,
    family: Family,
}

/// Types by extension, for formats without magic bytes (text) and for the formats inside
/// containers. The four image formats aren't here: only their bytes can make an image.
fn extension_type(extension: String) -> Option<Known> {
    use Family::{Alone, Ole, Text, Xml, Zip};
    let (content_type, family) = match extension.as_str() {
        // Documents
        "pdf" => ("application/pdf", Alone),
        "doc" | "dot" => ("application/msword", Ole),
        "xls" | "xlt" => ("application/vnd.ms-excel", Ole),
        "ppt" | "pot" | "pps" => ("application/vnd.ms-powerpoint", Ole),
        "msg" => ("application/vnd.ms-outlook", Ole),
        "docx" => (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            Zip,
        ),
        "xlsx" => (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            Zip,
        ),
        "pptx" => (
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            Zip,
        ),
        "odt" => ("application/vnd.oasis.opendocument.text", Zip),
        "ods" => ("application/vnd.oasis.opendocument.spreadsheet", Zip),
        "odp" => ("application/vnd.oasis.opendocument.presentation", Zip),
        "key" => ("application/vnd.apple.keynote", Zip),
        "numbers" => ("application/vnd.apple.numbers", Zip),
        "pages" => ("application/vnd.apple.pages", Zip),
        "epub" => ("application/epub+zip", Zip),
        "rtf" => ("application/rtf", Alone),
        "eml" => ("message/rfc822", Alone),
        "ics" => ("text/calendar", Alone),
        "vcf" => ("text/vcard", Alone),
        // Text and data
        "txt" | "text" | "log" => ("text/plain", Text),
        "csv" => ("text/csv", Text),
        "tsv" => ("text/tab-separated-values", Text),
        "md" | "markdown" => ("text/markdown", Text),
        "json" => ("application/json", Alone),
        "yaml" | "yml" => ("application/yaml", Alone),
        "toml" => ("application/toml", Alone),
        "xml" => ("application/xml", Xml),
        "gpx" => ("application/gpx+xml", Xml),
        "kml" => ("application/vnd.google-earth.kml+xml", Xml),
        "svg" => ("image/svg+xml", Xml),
        "html" | "htm" => ("text/html", Alone),
        "css" => ("text/css", Alone),
        "js" | "mjs" => ("text/javascript", Alone),
        "sql" | "sh" | "py" | "rb" | "rs" | "go" | "java" | "kt" | "swift" | "c" | "h" | "cpp"
        | "hpp" | "cs" | "ts" | "tsx" | "jsx" | "php" => ("text/plain", Alone),
        // Images Beacon doesn't decode
        "heic" => ("image/heic", Alone),
        "heif" => ("image/heif", Alone),
        "avif" => ("image/avif", Alone),
        "tif" | "tiff" => ("image/tiff", Alone),
        "bmp" => ("image/bmp", Alone),
        "psd" => ("image/vnd.adobe.photoshop", Alone),
        // Audio and video
        "mp3" => ("audio/mpeg", Alone),
        "m4a" => ("audio/mp4", Alone),
        "wav" => ("audio/wav", Alone),
        "flac" => ("audio/flac", Alone),
        "ogg" => ("audio/ogg", Alone),
        "mp4" | "m4v" => ("video/mp4", Alone),
        "mov" => ("video/quicktime", Alone),
        "webm" => ("video/webm", Alone),
        "mkv" => ("video/x-matroska", Alone),
        // Archives and packages
        "zip" => ("application/zip", Zip),
        "jar" => ("application/java-archive", Zip),
        "apk" => ("application/vnd.android.package-archive", Zip),
        "7z" => ("application/x-7z-compressed", Alone),
        "rar" => ("application/vnd.rar", Alone),
        "tar" => ("application/x-tar", Alone),
        "gz" | "tgz" => ("application/gzip", Alone),
        "exe" => ("application/vnd.microsoft.portable-executable", Alone),
        "dmg" => ("application/x-apple-diskimage", Alone),
        _ => return None,
    };
    Some(Known {
        content_type,
        family,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(content_type: &str) -> Sniffed {
        Sniffed::File {
            content_type: content_type.to_owned(),
        }
    }

    const JPEG: &[u8] = &[
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0,
    ];
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const WEBP: &[u8] = b"RIFF\x24\0\0\0WEBPVP8 ";
    const PDF: &[u8] = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
    const ZIP: &[u8] = b"PK\x03\x04\x14\0\0\0\x08\0";
    const OLE: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0];

    #[test]
    fn images_are_known_by_their_magic_bytes_alone() {
        let cases: &[(&[u8], &str, Sniffed)] = &[
            (JPEG, "photo.jpg", Sniffed::Image(ImageFormat::Jpeg)),
            (PNG, "screen.png", Sniffed::Image(ImageFormat::Png)),
            (
                b"GIF89a\x01\0\x01\0",
                "a.gif",
                Sniffed::Image(ImageFormat::Gif),
            ),
            (
                b"GIF87a\x01\0\x01\0",
                "a.gif",
                Sniffed::Image(ImageFormat::Gif),
            ),
            (WEBP, "a.webp", Sniffed::Image(ImageFormat::WebP)),
            // The name doesn't matter: the bytes decide.
            (JPEG, "notes.txt", Sniffed::Image(ImageFormat::Jpeg)),
            (PNG, "data.csv", Sniffed::Image(ImageFormat::Png)),
            (WEBP, "README.md", Sniffed::Image(ImageFormat::WebP)),
            (PNG, "page.html", Sniffed::Image(ImageFormat::Png)),
            (PNG, "drawing.svg", Sniffed::Image(ImageFormat::Png)),
            (JPEG, "", Sniffed::Image(ImageFormat::Jpeg)),
        ];
        for (head, name, expected) in cases {
            assert_eq!(&sniff(head, name), expected, "{name}");
        }
    }

    #[test]
    fn everything_else_is_a_file() {
        let cases: &[(&[u8], &str, &str)] = &[
            // Formats that can run code are files, whatever they're called.
            (
                b"<svg xmlns=\"http://www.w3.org/2000/svg\">",
                "logo.svg",
                "image/svg+xml",
            ),
            (
                b"<svg xmlns=\"http://www.w3.org/2000/svg\">",
                "logo.png",
                "image/svg+xml",
            ),
            (
                b"\xef\xbb\xbf<?xml version=\"1.0\"?>\n<svg width=\"1\">",
                "logo.svg",
                "image/svg+xml",
            ),
            (
                b"<?xml version=\"1.0\"?>\n<svg width=\"1\">",
                "",
                "image/svg+xml",
            ),
            (b"<!DOCTYPE html><html><body>", "page.html", "text/html"),
            (b"<!DOCTYPE html><html><body>", "cat.jpg", "text/html"),
            (b"<html><script>alert(1)</script>", "", "text/html"),
            // Magic bytes.
            (PDF, "report.pdf", "application/pdf"),
            (PDF, "report.txt", "application/pdf"),
            (ZIP, "archive.zip", "application/zip"),
            (ZIP, "", "application/zip"),
            (b"\x1f\x8b\x08\0", "logs.gz", "application/gzip"),
            (b"\0\0\0\x10ftypheic\0\0\0\0", "IMG_0001.HEIC", "image/heif"),
            (b"BM\x3a\0\0\0\0\0\0\0\x36\0\0\0", "a.bmp", "image/bmp"),
            // A container names only its family; the extension names the document inside.
            (ZIP, "deck.key", "application/vnd.apple.keynote"),
            (
                ZIP,
                "Budget.XLSX",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            (OLE, "old.xls", "application/vnd.ms-excel"),
            (OLE, "old.doc", "application/msword"),
            (
                b"<?xml version=\"1.0\"?><kml>",
                "track.gpx",
                "application/gpx+xml",
            ),
            // But an extension can't turn a container into an unrelated type.
            (ZIP, "notes.txt", "application/zip"),
            // Text formats have no magic bytes: the extension decides.
            (b"hello, world\n", "notes.txt", "text/plain"),
            (b"a,b,c\n1,2,3\n", "data.CSV", "text/csv"),
            (b"# Title\n", "README.md", "text/markdown"),
            (b"{\"a\": 1}", "data.json", "application/json"),
            (b"fn main() {}", "main.ts", "text/plain"),
            // Bytes that contradict an image extension are nobody's image.
            (b"hello, world\n", "cat.jpg", "application/octet-stream"),
            (b"\x89PNG", "cut.png", "application/octet-stream"),
            (b"GIF88a", "odd.gif", "application/octet-stream"),
            (&JPEG[..2], "tiny.jpg", "application/octet-stream"),
            // Nothing to go on.
            (b"\x00\x01\x02\x03", "blob", "application/octet-stream"),
            (
                b"\x00\x01\x02\x03",
                "blob.unknownext",
                "application/octet-stream",
            ),
            (b"", "", "application/octet-stream"),
            (b"", "empty.txt", "text/plain"),
            // Only the last path component and its last extension count.
            (b"text", "dir.pdf/notes.txt", "text/plain"),
            (b"text", "C:\\Users\\me\\notes.txt", "text/plain"),
            (
                b"text",
                "archive.txt.exe",
                "application/vnd.microsoft.portable-executable",
            ),
            (b"text", ".txt", "application/octet-stream"),
            (b"text", "notes.", "application/octet-stream"),
        ];
        for (head, name, content_type) in cases {
            assert_eq!(sniff(head, name), file(content_type), "{name:?}: {head:?}");
        }
    }

    #[test]
    fn text_named_as_text_stays_text() {
        let cases: &[(&[u8], &str, &str)] = &[
            // infer guesses HTML, XML or a shell script from the first characters, and SVG is
            // guessed from them too; a text extension beats every such guess.
            (b"<html><body>", "notes.txt", "text/plain"),
            (b"<!DOCTYPE html><html>", "Notes.TXT", "text/plain"),
            (b"<html><body>", "notes.text", "text/plain"),
            (b"<script>alert(1)</script>", "server.log", "text/plain"),
            (b"#!/bin/sh\nrm -rf ~\n", "data.csv", "text/csv"),
            (
                b"<?xml version=\"1.0\"?>\n<rows/>",
                "data.tsv",
                "text/tab-separated-values",
            ),
            (b"<p>Hello</p>\n", "README.md", "text/markdown"),
            (b"<p>Hello</p>\n", "README.markdown", "text/markdown"),
            (
                b"<svg xmlns=\"http://www.w3.org/2000/svg\">",
                "notes.txt",
                "text/plain",
            ),
            (
                b"<?xml version=\"1.0\"?>\n<svg width=\"1\">",
                "notes.md",
                "text/markdown",
            ),
            // Magic bytes of other formats still win.
            (PDF, "notes.txt", "application/pdf"),
            (ZIP, "data.csv", "application/zip"),
            // Without a text extension, the guess stands.
            (b"<html><body>", "page.html", "text/html"),
            (b"<html><body>", "data.json", "text/html"),
            (b"<html><body>", "", "text/html"),
            (b"#!/bin/sh\n", "install.sh", "text/x-shellscript"),
            (
                b"<svg xmlns=\"http://www.w3.org/2000/svg\">",
                "logo.svg",
                "image/svg+xml",
            ),
        ];
        for (head, name, content_type) in cases {
            assert_eq!(sniff(head, name), file(content_type), "{name:?}: {head:?}");
        }
    }

    #[test]
    fn only_the_first_four_kib_are_needed() {
        let mut head = vec![b' '; 4096];
        head.extend_from_slice(b"<svg>");
        // The marker is beyond the head the caller passes.
        assert_eq!(sniff(&head[..4096], "x"), file("application/octet-stream"));
    }

    #[test]
    fn content_type_is_reported_for_both_kinds() {
        assert_eq!(Sniffed::Image(ImageFormat::Png).content_type(), "image/png");
        assert_eq!(file("text/plain").content_type(), "text/plain");
    }
}
