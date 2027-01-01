//! Reading a page's preview metadata from the start of its HTML.
//!
//! Pages are tokenized with html5ever, which reads broken HTML the way browsers do, decodes
//! character references, and keeps `<script>`, `<style>` and comments from being mistaken for
//! tags. Only the tokenizer runs: the metadata lives in `<meta>` and `<title>` tags, so no
//! document tree is built.
//!
//! html5ever's tokenizer isn't `Send`, so it never lives across an `.await`: the fetcher buffers
//! the bytes and calls [`parse_head`], which runs start to finish.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use encoding_rs::{Encoding, UTF_8, UTF_16BE, UTF_16LE, WINDOWS_1252, X_USER_DEFINED};
use html5ever::TokenizerResult;
use html5ever::tendril::StrTendril;
use html5ever::tokenizer::states::RawKind;
use html5ever::tokenizer::{
    BufferQueue, Tag, TagKind, Token, TokenSink, TokenSinkResult, Tokenizer, TokenizerOpts,
};

use crate::canonical::MAX_URL_BYTES;
use crate::text::{MAX_DESCRIPTION_CHARS, MAX_SITE_NAME_CHARS, MAX_TITLE_CHARS, clean};

/// What a page's `<head>` says about it, cleaned for display.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Head {
    /// Whether the document reached `</head>` or `<body>`. Nothing after either is read, so the
    /// fetcher can stop downloading.
    pub ended: bool,
    /// `og:title`, else `twitter:title`, else `<title>`.
    pub title: Option<String>,
    /// `og:description`, else `twitter:description`, else `<meta name="description">`.
    pub description: Option<String>,
    /// `og:site_name`.
    pub site_name: Option<String>,
    /// Image URLs as the page gives them, best first: `og:image` (or `og:image:url`), then
    /// `og:image:secure_url`, then `twitter:image` (or `twitter:image:src`).
    pub images: Vec<String>,
}

/// Reads the metadata from the start of an HTML document, which may be cut off anywhere.
///
/// The charset comes from a byte order mark, then from `declared` (the `Content-Type` header's),
/// then from a `<meta charset>` or `<meta http-equiv="Content-Type">` in the head. Failing all
/// three, the bytes are read as UTF-8 when they are valid UTF-8, and as windows-1252 otherwise.
///
/// The head ends at `</head>` or `<body>`. Both tags are optional, so a page that leaves them out
/// is read to the end of `bytes`, taking the first value of each field wherever it appears.
///
/// Reading stops at `deadline`, or once `cancelled` is set, keeping what was found by then:
/// html5ever compares each attribute with every earlier one on its tag, so a crafted tag with a
/// great many attributes would otherwise take seconds or minutes. The first few KiB are always
/// read.
pub(crate) fn parse_head(
    bytes: &[u8],
    declared: Option<&'static Encoding>,
    deadline: Instant,
    cancelled: &AtomicBool,
) -> Head {
    let stop = || Instant::now() >= deadline || cancelled.load(Ordering::Relaxed);
    if let Some((encoding, bom_length)) = Encoding::for_bom(bytes) {
        return scan(&bytes[bom_length..], encoding, &stop).into_head();
    }
    if let Some(encoding) = declared {
        return scan(bytes, encoding, &stop).into_head();
    }
    let guess = if is_utf8(bytes) { UTF_8 } else { WINDOWS_1252 };
    let scanned = scan(bytes, guess, &stop);
    match scanned.charset {
        // Tags are ASCII in every charset a <meta> can name, so the guess found it.
        Some(charset) if charset != guess => scan(bytes, charset, &stop).into_head(),
        _ => scanned.into_head(),
    }
}

/// Whether `bytes` hold something that could be `</head>` or `<body>`, so a parse could show the
/// head has ended.
pub(crate) fn may_end_head(bytes: &[u8]) -> bool {
    [&b"</head"[..], b"<body"].iter().any(|tag| {
        bytes.windows(tag.len()).enumerate().any(|(at, window)| {
            window.eq_ignore_ascii_case(tag)
                && bytes.get(at + tag.len()).is_none_or(|&next| {
                    matches!(next, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ' | b'/' | b'>')
                })
        })
    })
}

/// Valid UTF-8, allowing for a sequence cut off at the end of what was read.
fn is_utf8(bytes: &[u8]) -> bool {
    match std::str::from_utf8(bytes) {
        Ok(_) => true,
        Err(error) => error.error_len().is_none(),
    }
}

/// Text handed to the tokenizer between looks at the clock.
const SLICE_BYTES: usize = 4 * 1024;

/// Tokenizes `bytes` as `encoding` until the head ends, the text runs out, or `stop` says so.
fn scan(bytes: &[u8], encoding: &'static Encoding, stop: &dyn Fn() -> bool) -> Collected {
    let (text, _) = encoding.decode_without_bom_handling(bytes);
    let tokenizer = Tokenizer::new(HeadSink::default(), TokenizerOpts::default());
    let input = BufferQueue::default();
    let mut rest: &str = &text;
    loop {
        let mut end = rest.len().min(SLICE_BYTES);
        while !rest.is_char_boundary(end) {
            end += 1;
        }
        let (slice, remainder) = rest.split_at(end);
        rest = remainder;
        input.push_back(StrTendril::from_slice(slice));
        // The sink pauses the tokenizer, as if for a script, once the head has ended.
        if !matches!(tokenizer.feed(&input), TokenizerResult::Done) {
            break;
        }
        if rest.is_empty() {
            tokenizer.end();
            break;
        }
        if stop() {
            break;
        }
    }
    tokenizer.sink.collected.take()
}

/// Text collected from `<title>` beyond this many bytes can't matter.
const MAX_TITLE_BYTES: usize = 64 * 1024;
/// Image URLs kept per kind of tag.
const MAX_IMAGES_PER_KIND: usize = 4;

#[derive(Default)]
struct HeadSink {
    collected: RefCell<Collected>,
}

/// Each field holds the first value with visible text.
#[derive(Default)]
struct Collected {
    ended: bool,
    /// The text of the `<title>` being read.
    title_text: Option<String>,
    /// How deep inside `<svg>` or `<math>` the tokenizer is: their `<title>`s describe a drawing.
    foreign_depth: usize,
    charset: Option<&'static Encoding>,
    og_title: Option<String>,
    og_description: Option<String>,
    og_site_name: Option<String>,
    og_images: Vec<String>,
    og_secure_images: Vec<String>,
    twitter_title: Option<String>,
    twitter_description: Option<String>,
    twitter_images: Vec<String>,
    title: Option<String>,
    description: Option<String>,
}

impl TokenSink for HeadSink {
    type Handle = ();

    fn process_token(&self, token: Token, _line_number: u64) -> TokenSinkResult<()> {
        let mut collected = self.collected.borrow_mut();
        if collected.ended {
            return TokenSinkResult::Script(());
        }
        match token {
            Token::TagToken(tag) => collected.tag(&tag),
            Token::CharacterTokens(text) => {
                collected.text(&text);
                TokenSinkResult::Continue
            }
            Token::EOFToken => {
                collected.finish_title();
                TokenSinkResult::Continue
            }
            _ => TokenSinkResult::Continue,
        }
    }
}

impl Collected {
    fn tag(&mut self, tag: &Tag) -> TokenSinkResult<()> {
        // What a browser's tree builder would switch the tokenizer to, so that `<script>` and
        // `<style>` contents, and `<title>` text, aren't read as tags.
        match (tag.kind, &*tag.name) {
            (TagKind::StartTag, "meta") => self.meta(tag),
            (TagKind::StartTag, "title") => {
                if self.title.is_none() && self.title_text.is_none() && self.foreign_depth == 0 {
                    self.title_text = Some(String::new());
                }
                return TokenSinkResult::RawData(RawKind::Rcdata);
            }
            (TagKind::StartTag, "textarea") => return TokenSinkResult::RawData(RawKind::Rcdata),
            (TagKind::StartTag, "script") => return TokenSinkResult::RawData(RawKind::ScriptData),
            (TagKind::StartTag, "style" | "xmp" | "iframe" | "noembed" | "noframes") => {
                return TokenSinkResult::RawData(RawKind::Rawtext);
            }
            (TagKind::StartTag, "plaintext") => return TokenSinkResult::Plaintext,
            (TagKind::StartTag, "svg" | "math") if !tag.self_closing => self.foreign_depth += 1,
            (TagKind::EndTag, "svg" | "math") => {
                self.foreign_depth = self.foreign_depth.saturating_sub(1);
            }
            (TagKind::EndTag, "title") => self.finish_title(),
            (TagKind::StartTag, "body") | (TagKind::EndTag, "head") => {
                self.finish_title();
                self.ended = true;
                return TokenSinkResult::Script(());
            }
            _ => {}
        }
        TokenSinkResult::Continue
    }

    fn meta(&mut self, tag: &Tag) {
        let attribute = |name: &str| {
            tag.attrs
                .iter()
                .find(|attribute| &*attribute.name.local == name)
                .map(|attribute| &*attribute.value)
        };
        if self.charset.is_none() {
            self.charset = match (
                attribute("charset"),
                attribute("http-equiv"),
                attribute("content"),
            ) {
                (Some(label), _, _) => meta_charset(label),
                (None, Some(http_equiv), Some(content))
                    if http_equiv.trim().eq_ignore_ascii_case("content-type") =>
                {
                    charset_in_content(content).and_then(meta_charset)
                }
                _ => None,
            };
        }
        let Some(content) = attribute("content") else {
            return;
        };
        let property = attribute("property").map(|key| key.trim().to_ascii_lowercase());
        let name = attribute("name").map(|key| key.trim().to_ascii_lowercase());
        if let Some(property) = &property {
            self.field(property, content);
        }
        if let Some(name) = name.filter(|name| Some(name) != property.as_ref()) {
            self.field(&name, content);
        }
    }

    fn field(&mut self, key: &str, content: &str) {
        match key {
            "og:title" => fill(&mut self.og_title, content, MAX_TITLE_CHARS),
            "og:description" => fill(&mut self.og_description, content, MAX_DESCRIPTION_CHARS),
            "og:site_name" => fill(&mut self.og_site_name, content, MAX_SITE_NAME_CHARS),
            "og:image" | "og:image:url" => add_image(&mut self.og_images, content),
            "og:image:secure_url" => add_image(&mut self.og_secure_images, content),
            "twitter:title" => fill(&mut self.twitter_title, content, MAX_TITLE_CHARS),
            "twitter:description" => {
                fill(
                    &mut self.twitter_description,
                    content,
                    MAX_DESCRIPTION_CHARS,
                );
            }
            "twitter:image" | "twitter:image:src" => add_image(&mut self.twitter_images, content),
            "description" => fill(&mut self.description, content, MAX_DESCRIPTION_CHARS),
            _ => {}
        }
    }

    fn text(&mut self, text: &str) {
        if let Some(title) = &mut self.title_text
            && title.len() < MAX_TITLE_BYTES
        {
            title.push_str(text);
        }
    }

    fn finish_title(&mut self) {
        if let Some(text) = self.title_text.take() {
            fill(&mut self.title, &text, MAX_TITLE_CHARS);
        }
    }

    fn into_head(self) -> Head {
        let mut images = self.og_images;
        images.extend(self.og_secure_images);
        images.extend(self.twitter_images);
        Head {
            ended: self.ended,
            title: self.og_title.or(self.twitter_title).or(self.title),
            description: self
                .og_description
                .or(self.twitter_description)
                .or(self.description),
            site_name: self.og_site_name,
            images,
        }
    }
}

fn fill(field: &mut Option<String>, raw: &str, max: usize) {
    if field.is_none() {
        *field = clean(raw, max);
    }
}

fn add_image(images: &mut Vec<String>, raw: &str) {
    let url = raw.trim();
    if !url.is_empty() && url.len() <= MAX_URL_BYTES && images.len() < MAX_IMAGES_PER_KIND {
        images.push(url.to_owned());
    }
}

/// The charset a `<meta>` names, as the HTML standard reads it: a page that could declare itself
/// in ASCII isn't UTF-16, and x-user-defined means windows-1252.
fn meta_charset(label: &str) -> Option<&'static Encoding> {
    let encoding = Encoding::for_label(label.as_bytes())?;
    Some(match encoding {
        _ if encoding == UTF_16BE || encoding == UTF_16LE => UTF_8,
        _ if encoding == X_USER_DEFINED => WINDOWS_1252,
        _ => encoding,
    })
}

/// The HTML standard's "extracting a character encoding from a meta element", for
/// `<meta http-equiv="Content-Type" content="text/html; charset=…">`.
fn charset_in_content(content: &str) -> Option<&str> {
    let bytes = content.as_bytes();
    let mut at = 0;
    loop {
        at += bytes[at..]
            .windows(7)
            .position(|window| window.eq_ignore_ascii_case(b"charset"))?
            + 7;
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
            at += 1;
        }
        if bytes.get(at) == Some(&b'=') {
            at += 1;
            break;
        }
    }
    while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
        at += 1;
    }
    let rest = &content[at..];
    match rest.as_bytes().first()? {
        &quote @ (b'"' | b'\'') => {
            let value = &rest[1..];
            value.find(char::from(quote)).map(|end| &value[..end])
        }
        _ => Some(
            rest.split(|c: char| c.is_ascii_whitespace() || c == ';')
                .next()
                .unwrap_or(rest),
        ),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;
    use std::time::Duration;

    use encoding_rs::{SHIFT_JIS, UTF_8, WINDOWS_1252};

    use super::*;

    /// Parses without any practical deadline.
    fn parse_head(bytes: &[u8], declared: Option<&'static Encoding>) -> Head {
        super::parse_head(
            bytes,
            declared,
            Instant::now() + Duration::from_secs(60),
            &AtomicBool::new(false),
        )
    }

    fn head(html: &str) -> Head {
        parse_head(html.as_bytes(), None)
    }

    const ALL_SOURCES: &str = r#"<!doctype html>
        <html><head>
        <title>HTML title</title>
        <meta name="description" content="HTML description">
        <meta name="twitter:title" content="Twitter title">
        <meta name="twitter:description" content="Twitter description">
        <meta name="twitter:image" content="/twitter.png">
        <meta property="og:title" content="OG title">
        <meta property="og:description" content="OG description">
        <meta property="og:site_name" content="Example">
        <meta property="og:image" content="https://cdn.example.com/og.png">
        </head><body><p>Hello</p></body></html>"#;

    #[test]
    fn open_graph_wins() {
        assert_eq!(
            head(ALL_SOURCES),
            Head {
                ended: true,
                title: Some("OG title".into()),
                description: Some("OG description".into()),
                site_name: Some("Example".into()),
                images: vec![
                    "https://cdn.example.com/og.png".into(),
                    "/twitter.png".into()
                ],
            }
        );
    }

    #[test]
    fn twitter_cards_come_next() {
        let html = ALL_SOURCES.replace("property=\"og:", "property=\"ignored:");
        let head = head(&html);
        assert_eq!(head.title.as_deref(), Some("Twitter title"));
        assert_eq!(head.description.as_deref(), Some("Twitter description"));
        assert_eq!(head.site_name, None);
        assert_eq!(head.images, ["/twitter.png"]);
    }

    #[test]
    fn then_the_title_and_description() {
        let html = ALL_SOURCES
            .replace("property=\"og:", "property=\"ignored:")
            .replace("name=\"twitter:", "name=\"ignored:");
        let head = head(&html);
        assert_eq!(head.title.as_deref(), Some("HTML title"));
        assert_eq!(head.description.as_deref(), Some("HTML description"));
        assert!(head.images.is_empty());
    }

    #[test]
    fn the_first_visible_value_of_each_wins() {
        let head = head(
            r#"<head>
            <meta property="og:title" content="">
            <meta property="og:title" content="  ">
            <meta property="og:title" content="First">
            <meta property="og:title" content="Second">
            <meta property="og:description">
            <meta name="description" content="Fallback">
            <title></title><title>Second title</title>
            </head>"#,
        );
        assert_eq!(head.title.as_deref(), Some("First"));
        assert_eq!(head.description.as_deref(), Some("Fallback"));
    }

    #[test]
    fn images_come_best_first() {
        let head = head(
            r#"<head>
            <meta name="twitter:image:src" content="/t2.png">
            <meta name="twitter:image" content="/t1.png">
            <meta property="og:image:secure_url" content="https://example.com/secure.png">
            <meta property="og:image" content="/og1.png">
            <meta property="og:image:url" content="/og2.png">
            <meta property="og:image" content="  ">
            </head>"#,
        );
        assert_eq!(
            head.images,
            [
                "/og1.png",
                "/og2.png",
                "https://example.com/secure.png",
                "/t2.png",
                "/t1.png"
            ]
        );
    }

    #[test]
    fn keys_may_be_in_property_or_name_in_any_case() {
        let head = head(
            r#"<meta name="og:title" content="Named"><meta property="Twitter:Description" content="Propertied">
            <meta PROPERTY=" OG:SITE_NAME " CONTENT="Shouting">"#,
        );
        assert_eq!(head.title.as_deref(), Some("Named"));
        assert_eq!(head.description.as_deref(), Some("Propertied"));
        assert_eq!(head.site_name.as_deref(), Some("Shouting"));
    }

    #[test]
    fn missing_fields_are_none() {
        assert_eq!(head(""), Head::default());
        assert_eq!(
            head("<html><head></head><body>No metadata</body></html>"),
            Head {
                ended: true,
                ..Head::default()
            }
        );
        let only_title = head("<title>Only a title</title>");
        assert_eq!(only_title.title.as_deref(), Some("Only a title"));
        assert_eq!((only_title.description, only_title.site_name), (None, None));
    }

    #[test]
    fn survives_broken_html() {
        assert_eq!(
            head("<meta property=og:title content=Unquoted>")
                .title
                .as_deref(),
            Some("Unquoted")
        );
        assert_eq!(
            head("<head><title>Never closed").title.as_deref(),
            Some("Never closed")
        );
        assert_eq!(
            head("<meta content='Reversed' property='og:title'>")
                .title
                .as_deref(),
            Some("Reversed")
        );
        assert_eq!(
            head(r#"<<<>>><meta <meta property="og:title" content="Stray">"#)
                .title
                .as_deref(),
            Some("Stray")
        );
        assert_eq!(
            head(r#"<meta property="og:title" property="og:description" content="Duplicate">"#)
                .title
                .as_deref(),
            Some("Duplicate")
        );
        assert_eq!(
            head(r#"<meta property="og:title" content="Cut off"#).title,
            None
        );
        assert_eq!(
            head("<title>Head never ends</title><p>Body text")
                .title
                .as_deref(),
            Some("Head never ends")
        );
        let garbage: Vec<u8> = (0..=255u8).cycle().take(10_000).collect();
        let _ = parse_head(&garbage, None);
        let _ = parse_head(&garbage, Some(SHIFT_JIS));
    }

    #[test]
    fn copes_with_giant_attributes() {
        let giant = "x".repeat(900 * 1024);
        let html = format!(
            r#"<head><meta name="junk" data-x="{giant}"><meta property="og:title" content="{giant}"><meta property="og:description" content="After"></head>"#
        );
        let head = head(&html);
        assert_eq!(head.title, Some(format!("{}…", "x".repeat(199))));
        assert_eq!(head.description.as_deref(), Some("After"));

        let title = head_title(&format!("<title>{}</title>", "y ".repeat(500_000)));
        assert_eq!(title.chars().count(), 200);
        assert!(title.ends_with("y…"));
    }

    fn head_title(html: &str) -> String {
        head(html).title.unwrap()
    }

    /// A 1 MiB tag of distinct attribute names. html5ever compares each attribute with every
    /// earlier one on its tag, so reading all of it would take seconds, or minutes when slower.
    fn countless_attributes() -> Vec<u8> {
        let mut page = b"<head><title>Before</title><meta ".to_vec();
        let mut n = 0u32;
        while page.len() < 1024 * 1024 {
            page.extend(format!("a{n:x} ").bytes());
            n += 1;
        }
        page
    }

    #[test]
    fn tokenizing_stops_at_the_deadline() {
        let page = countless_attributes();
        let started = Instant::now();
        let head = super::parse_head(
            &page,
            None,
            started + Duration::from_millis(100),
            &AtomicBool::new(false),
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "took {:?}",
            started.elapsed()
        );
        assert_eq!(head.title.as_deref(), Some("Before"));
        assert!(!head.ended);
    }

    #[test]
    fn a_passed_deadline_still_reads_the_first_slice() {
        let page = countless_attributes();
        let head = super::parse_head(
            &page,
            None,
            Instant::now() - Duration::from_secs(1),
            &AtomicBool::new(false),
        );
        assert_eq!(head.title.as_deref(), Some("Before"));
    }

    #[test]
    fn a_cancelled_parse_stops_after_the_first_slice() {
        let page = countless_attributes();
        let started = Instant::now();
        let head = super::parse_head(
            &page,
            None,
            started + Duration::from_secs(30),
            &AtomicBool::new(true),
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "took {:?}",
            started.elapsed()
        );
        assert_eq!(head.title.as_deref(), Some("Before"));
    }

    #[test]
    fn decodes_character_references() {
        assert_eq!(
            head_title("<title>Fish &amp; Chips &#8211; caf&eacute; &lt;3 &#x1F600;</title>"),
            "Fish & Chips – café <3 😀"
        );
        assert_eq!(
            head(r#"<meta property="og:description" content="&quot;Quoted&quot;&nbsp;&amp;&#9;spaced &unknown;">"#).description.as_deref(),
            Some("\"Quoted\" & spaced &unknown;")
        );
    }

    #[test]
    fn removes_bidi_overrides_however_written() {
        assert_eq!(
            head_title(
                "<title>\u{202e}gnp.exe\u{202c} &#x202E;safe&#8238; &#x2066;text&#x2069;</title>"
            ),
            "gnp.exe safe text"
        );
        assert_eq!(
            head(r#"<meta property="og:site_name" content="&#x202d;Site&#x202c;">"#)
                .site_name
                .as_deref(),
            Some("Site")
        );
    }

    #[test]
    fn scripts_styles_and_comments_dont_count() {
        let head = head(
            r#"<head>
            <script>var s = '<meta property="og:title" content="From script"></head><body>';</script>
            <style>/* </head> <body> */ p { color: red }</style>
            <!-- <meta property="og:title" content="From comment"> </head> -->
            <textarea><title>From textarea</title></textarea>
            <meta property="og:title" content="Real">
            </head>
            <body><meta property="og:description" content="From the body"></body>"#,
        );
        assert_eq!(head.title.as_deref(), Some("Real"));
        assert_eq!(head.description, None);
        assert!(head.ended);
    }

    #[test]
    fn the_head_ends_at_the_body_or_head_end_tag() {
        let after_body = head(r#"<title>T</title><body><meta property="og:title" content="Late">"#);
        assert!(after_body.ended);
        assert_eq!(after_body.title.as_deref(), Some("T"));
        let after_head = head(r#"<head></head><meta property="og:title" content="Late">"#);
        assert!(after_head.ended);
        assert_eq!(after_head.title, None);
        assert!(!head("<head><title>Open</title>").ended);
    }

    #[test]
    fn svg_and_mathml_titles_arent_the_page_title() {
        assert_eq!(
            head("<svg><title>Icon</title></svg><title>Page</title>")
                .title
                .as_deref(),
            Some("Page")
        );
        assert_eq!(head("<math><title>Formula</title></math>").title, None);
    }

    fn windows_1252_page() -> Vec<u8> {
        let mut bytes = b"<html><head><title>".to_vec();
        bytes.extend([0x93]);
        bytes.extend(b"Quoted");
        bytes.extend([0x94]);
        bytes.extend(b" caf");
        bytes.extend([0xe9]);
        bytes.extend(b" \x80 5</title></head>");
        bytes
    }

    const WINDOWS_1252_TITLE: &str = "“Quoted” café € 5";

    /// Includes katakana whose second Shift_JIS byte is 0x5C, the backslash.
    const JAPANESE: &str = "日本語のタイトル：ソフト表示";

    fn shift_jis(html: &str) -> Vec<u8> {
        let (bytes, _, unmappable) = SHIFT_JIS.encode(html);
        assert!(!unmappable);
        bytes.into_owned()
    }

    #[test]
    fn decodes_windows_1252_from_the_header() {
        assert_eq!(
            parse_head(&windows_1252_page(), Some(WINDOWS_1252))
                .title
                .as_deref(),
            Some(WINDOWS_1252_TITLE)
        );
        let latin1 = Encoding::for_label(b"iso-8859-1");
        assert_eq!(
            parse_head(&windows_1252_page(), latin1).title.as_deref(),
            Some(WINDOWS_1252_TITLE)
        );
    }

    #[test]
    fn decodes_shift_jis_from_the_header() {
        let page = shift_jis(&format!("<title>{JAPANESE}</title>"));
        assert_eq!(
            parse_head(&page, Some(SHIFT_JIS)).title.as_deref(),
            Some(JAPANESE)
        );
    }

    #[test]
    fn takes_the_charset_from_a_meta_tag() {
        let charset = shift_jis(&format!(
            r#"<head><meta charset="Shift_JIS"><title>{JAPANESE}</title>"#
        ));
        assert_eq!(parse_head(&charset, None).title.as_deref(), Some(JAPANESE));

        let late = shift_jis(&format!(
            r#"<head><title>{JAPANESE}</title><meta charset=sjis></head>"#
        ));
        assert_eq!(parse_head(&late, None).title.as_deref(), Some(JAPANESE));

        let mut http_equiv =
            br#"<meta http-equiv="Content-Type" content="text/html; charset='windows-1252'">"#
                .to_vec();
        http_equiv.extend(windows_1252_page());
        assert_eq!(
            parse_head(&http_equiv, None).title.as_deref(),
            Some(WINDOWS_1252_TITLE)
        );
    }

    #[test]
    fn the_header_beats_a_meta_tag() {
        let page = r#"<meta charset="windows-1252"><title>café</title>"#.as_bytes();
        assert_eq!(parse_head(page, Some(UTF_8)).title.as_deref(), Some("café"));
    }

    #[test]
    fn a_byte_order_mark_beats_the_header() {
        let mut utf8 = b"\xef\xbb\xbf".to_vec();
        utf8.extend("<title>café</title>".as_bytes());
        assert_eq!(
            parse_head(&utf8, Some(WINDOWS_1252)).title.as_deref(),
            Some("café")
        );

        let mut utf16 = vec![0xff, 0xfe];
        utf16.extend(
            "<title>日本</title>"
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        );
        assert_eq!(parse_head(&utf16, None).title.as_deref(), Some("日本"));
    }

    #[test]
    fn undeclared_pages_are_utf8_when_they_can_be() {
        assert_eq!(
            parse_head("<title>café ☕</title>".as_bytes(), None)
                .title
                .as_deref(),
            Some("café ☕")
        );
        // A sequence cut off by the end of what was read still leaves the page UTF-8.
        let mut cut = "<title>café</title><p>".as_bytes().to_vec();
        cut.push(0xc3);
        assert_eq!(parse_head(&cut, None).title.as_deref(), Some("café"));
    }

    #[test]
    fn undeclared_pages_that_arent_utf8_are_windows_1252() {
        assert_eq!(
            parse_head(&windows_1252_page(), None).title.as_deref(),
            Some(WINDOWS_1252_TITLE)
        );
    }

    #[test]
    fn odd_meta_charsets() {
        // A page that can declare itself in ASCII isn't UTF-16, whatever it says.
        assert_eq!(
            parse_head(
                r#"<meta charset="utf-16"><title>café</title>"#.as_bytes(),
                None
            )
            .title
            .as_deref(),
            Some("café")
        );
        // Unknown labels are ignored.
        assert_eq!(
            parse_head(
                r#"<meta charset="klingon"><title>café</title>"#.as_bytes(),
                None
            )
            .title
            .as_deref(),
            Some("café")
        );
        let mut user_defined = br#"<meta charset="x-user-defined">"#.to_vec();
        user_defined.extend(windows_1252_page());
        assert_eq!(
            parse_head(&user_defined, None).title.as_deref(),
            Some(WINDOWS_1252_TITLE)
        );
    }

    #[test]
    fn finds_where_the_head_may_end() {
        assert!(may_end_head(b"...</head>"));
        assert!(may_end_head(b"...</HEAD >"));
        assert!(may_end_head(b"<BoDy class=x>"));
        assert!(!may_end_head(b"<header></headline><bod"));
    }
}
