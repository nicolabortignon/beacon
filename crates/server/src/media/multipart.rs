//! Reading an upload's `multipart/form-data` body: exactly one part, named `file`, with a file
//! name, whose content is handed over piece by piece as it arrives.
//!
//! Everything that isn't the file's content (the preamble, the part's headers, the boundaries
//! and the epilogue) may take [`FRAMING_LIMIT`] bytes in all, and nothing past that is ever held
//! in memory: a body with more, or with a second part, is refused as soon as that's clear,
//! without reading further. General multipart parsers buffer a part's headers, however long,
//! before looking at them, which let one request pin hundreds of megabytes.

use std::future::poll_fn;
use std::pin::Pin;
use std::time::Duration;

use bytes::{Buf, Bytes, BytesMut};
use futures_core::Stream;
use memchr::memmem::Finder;

/// Bytes of everything around the file's content together.
pub(crate) const FRAMING_LIMIT: usize = 64 * 1024;

/// Why a body isn't one `file` part.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// There's more than [`FRAMING_LIMIT`] bytes around the file.
    TooMuchFraming,
    /// There's no part at all.
    NoFile,
    /// The part isn't named `file` or has no file name, or a second part follows.
    NotOneFile,
    /// The body ends early, or isn't `multipart/form-data` as its headers say.
    Malformed,
}

/// Why reading stopped.
#[derive(Debug)]
pub(crate) enum Error<E> {
    Refused(Refusal),
    /// Nothing arrived for the idle timeout.
    Stalled,
    /// The body couldn't be read: the client went away, say.
    Read(E),
}

impl<E> From<Refusal> for Error<E> {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

/// The boundary of a `multipart/form-data` content type, or `None` for any other type or a
/// boundary RFC 2046 doesn't allow (1–70 characters, not ending in a space).
pub(crate) fn boundary(content_type: &str) -> Option<String> {
    let mut parts = content_type.split(';');
    if !parts
        .next()?
        .trim()
        .eq_ignore_ascii_case("multipart/form-data")
    {
        return None;
    }
    let value = parts.find_map(|part| {
        let (key, value) = part.split_once('=')?;
        key.trim()
            .eq_ignore_ascii_case("boundary")
            .then(|| value.trim())
    })?;
    let value = value
        .strip_prefix('"')
        .and_then(|quoted| quoted.strip_suffix('"'))
        .unwrap_or(value);
    let allowed = |byte: u8| byte.is_ascii_alphanumeric() || b"'()+_,-./:=? ".contains(&byte);
    ((1..=70).contains(&value.len()) && value.bytes().all(allowed) && !value.ends_with(' '))
        .then(|| value.to_owned())
}

/// An upload's body, read as one `file` part: [`open`](Self::open), then
/// [`chunk`](Self::chunk) until it returns `None`, then [`close`](Self::close).
pub(crate) struct FileUpload<S> {
    body: S,
    idle: Duration,
    /// What has arrived and not been used yet. It starts with a line break, so the first
    /// boundary, which may come first in the body, is found like any other.
    buf: BytesMut,
    /// `\r\n--` and the boundary: what ends the file's content.
    delimiter: Finder<'static>,
    /// Bytes of framing used so far.
    framing: usize,
    /// The body has ended.
    ended: bool,
}

impl<S, E> FileUpload<S>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
{
    pub(crate) fn new(body: S, boundary: &str, idle: Duration) -> Self {
        let delimiter = format!("\r\n--{boundary}");
        Self {
            body,
            idle,
            buf: BytesMut::from(&b"\r\n"[..]),
            delimiter: Finder::new(delimiter.as_bytes()).into_owned(),
            framing: 0,
            ended: false,
        }
    }

    /// Reads up to the file's content: the preamble, the first boundary and the part's headers.
    /// Returns the file name.
    pub(crate) async fn open(&mut self) -> Result<String, Error<E>> {
        let delimiter = self.delimiter.clone();
        let at = self.find_framing(delimiter.as_ref()).await?;
        self.use_framing(at + delimiter.needle().len())?;
        self.want(2).await?;
        if self.buf.starts_with(b"--") {
            return Err(Refusal::NoFile.into());
        }
        self.skip_padding().await?;
        // From the line break that ends the boundary's line to the empty line after the headers.
        self.want(2).await?;
        if !self.buf.starts_with(b"\r\n") {
            return Err(Refusal::Malformed.into());
        }
        let end = self.find_framing(Finder::new(b"\r\n\r\n")).await?;
        let headers = self.buf.get(2..end).unwrap_or_default();
        let name = file_name(headers).ok_or(Refusal::NotOneFile)?;
        self.use_framing(end + 4)?;
        Ok(name)
    }

    /// The next piece of the file's content, or `None` at its end.
    pub(crate) async fn chunk(&mut self) -> Result<Option<Bytes>, Error<E>> {
        let delimiter = self.delimiter.needle().len();
        loop {
            match self.delimiter.find(&self.buf) {
                Some(0) => {
                    self.use_framing(delimiter)?;
                    return Ok(None);
                }
                Some(at) => return Ok(Some(self.buf.split_to(at).freeze())),
                // Keep what might be the start of the delimiter.
                None if self.buf.len() >= delimiter => {
                    let content = self.buf.len() - (delimiter - 1);
                    return Ok(Some(self.buf.split_to(content).freeze()));
                }
                None => {
                    if !self.fill().await? {
                        return Err(Refusal::Malformed.into());
                    }
                }
            }
        }
    }

    /// Reads what follows the file: the closing boundary, then the epilogue to the end of the
    /// body. Another part is refused without reading its headers.
    pub(crate) async fn close(&mut self) -> Result<(), Error<E>> {
        self.want(2).await?;
        if !self.buf.starts_with(b"--") {
            self.skip_padding().await?;
            self.want(2).await?;
            return Err(if self.buf.starts_with(b"\r\n") {
                Refusal::NotOneFile
            } else {
                Refusal::Malformed
            }
            .into());
        }
        loop {
            self.use_framing(self.buf.len())?;
            if !self.fill().await? {
                return Ok(());
            }
        }
    }

    /// Where `terminator` starts, reading on as needed. Everything up to it is framing, so the
    /// search gives up once that's more than the limit allows.
    async fn find_framing(&mut self, terminator: Finder<'_>) -> Result<usize, Error<E>> {
        let mut searched = 0;
        loop {
            if let Some(at) = terminator.find(&self.buf[searched..]) {
                let at = searched + at;
                if self.framing + at > FRAMING_LIMIT {
                    return Err(Refusal::TooMuchFraming.into());
                }
                return Ok(at);
            }
            if self.framing + self.buf.len() > FRAMING_LIMIT {
                return Err(Refusal::TooMuchFraming.into());
            }
            // Search only the new bytes next time, and the few before that might start a match.
            searched = self.buf.len().saturating_sub(terminator.needle().len() - 1);
            if !self.fill().await? {
                return Err(Refusal::Malformed.into());
            }
        }
    }

    /// Skips the spaces and tabs RFC 2046 allows after a boundary.
    async fn skip_padding(&mut self) -> Result<(), Error<E>> {
        loop {
            let padding = self
                .buf
                .iter()
                .take_while(|byte| matches!(byte, b' ' | b'\t'))
                .count();
            self.use_framing(padding)?;
            if !self.buf.is_empty() || !self.fill().await? {
                return Ok(());
            }
        }
    }

    /// Drops `n` bytes of framing.
    fn use_framing(&mut self, n: usize) -> Result<(), Refusal> {
        self.framing += n;
        if self.framing > FRAMING_LIMIT {
            return Err(Refusal::TooMuchFraming);
        }
        self.buf.advance(n);
        Ok(())
    }

    /// Reads on until at least `n` bytes are waiting.
    async fn want(&mut self, n: usize) -> Result<(), Error<E>> {
        while self.buf.len() < n {
            if !self.fill().await? {
                return Err(Refusal::Malformed.into());
            }
        }
        Ok(())
    }

    /// Adds the next piece of the body. Returns whether there was one.
    async fn fill(&mut self) -> Result<bool, Error<E>> {
        if self.ended {
            return Ok(false);
        }
        let body = &mut self.body;
        let next =
            tokio::time::timeout(self.idle, poll_fn(|cx| Pin::new(&mut *body).poll_next(cx)))
                .await
                .map_err(|_| Error::Stalled)?;
        match next {
            Some(Ok(piece)) => {
                self.buf.extend_from_slice(&piece);
                Ok(true)
            }
            Some(Err(error)) => Err(Error::Read(error)),
            None => {
                self.ended = true;
                Ok(false)
            }
        }
    }
}

/// The file name of a part whose headers are `headers` (the lines between the boundary's line
/// and the empty line), when it's `form-data` named `file` with a file name.
fn file_name(headers: &[u8]) -> Option<String> {
    let headers = std::str::from_utf8(headers).ok()?;
    let disposition = headers.split("\r\n").find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("content-disposition")
            .then_some(value)
    })?;
    let (kind, parameters) = disposition.split_once(';')?;
    if !kind.trim().eq_ignore_ascii_case("form-data") {
        return None;
    }
    let parameters = parameters_of(parameters);
    let value = |key: &str| {
        parameters
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value.clone())
    };
    (value("name")? == "file").then_some(())?;
    value("filename")
}

/// `name="file"; filename="a.pdf"` as pairs. Quoted values end at the first unescaped quote,
/// and `\"` stands for a quote; unquoted ones end at a semicolon.
fn parameters_of(mut rest: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    loop {
        rest = rest.trim_start_matches([' ', '\t', ';']);
        if rest.is_empty() {
            return pairs;
        }
        let key_end = rest.find(['=', ';']).unwrap_or(rest.len());
        let key = rest[..key_end].trim().to_owned();
        rest = &rest[key_end..];
        let Some(value) = rest.strip_prefix('=') else {
            pairs.push((key, String::new()));
            continue;
        };
        let value = value.trim_start_matches([' ', '\t']);
        if let Some(quoted) = value.strip_prefix('"') {
            let mut end = None;
            let mut escaped = false;
            for (at, c) in quoted.char_indices() {
                match c {
                    '"' if !escaped => {
                        end = Some(at);
                        break;
                    }
                    '\\' => escaped = !escaped,
                    _ => escaped = false,
                }
            }
            let end = end.unwrap_or(quoted.len());
            pairs.push((key, quoted[..end].replace("\\\"", "\"")));
            rest = quoted.get(end + 1..).unwrap_or_default();
        } else {
            let end = value.find(';').unwrap_or(value.len());
            pairs.push((key, value[..end].trim().to_owned()));
            rest = &value[end..];
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::task::{Context, Poll};

    use super::*;

    /// A body that arrives in the given pieces.
    struct Pieces(VecDeque<Result<Bytes, &'static str>>);

    impl Stream for Pieces {
        type Item = Result<Bytes, &'static str>;

        fn poll_next(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            Poll::Ready(self.0.pop_front())
        }
    }

    fn split(body: &[u8], size: usize) -> Pieces {
        Pieces(
            body.chunks(size.max(1))
                .map(|piece| Ok(Bytes::copy_from_slice(piece)))
                .collect(),
        )
    }

    const BOUNDARY: &str = "XyZ-boundary";

    fn body(parts: &str) -> Vec<u8> {
        parts
            .replace("{b}", BOUNDARY)
            .replace('\n', "\r\n")
            .into_bytes()
    }

    #[derive(Debug, PartialEq)]
    struct Read {
        name: String,
        content: Vec<u8>,
    }

    async fn read(pieces: Pieces) -> Result<Read, Error<&'static str>> {
        let mut upload = FileUpload::new(pieces, BOUNDARY, Duration::from_secs(5));
        let name = upload.open().await?;
        let mut content = Vec::new();
        while let Some(piece) = upload.chunk().await? {
            content.extend_from_slice(&piece);
        }
        upload.close().await?;
        Ok(Read { name, content })
    }

    fn refusal(result: Result<Read, Error<&'static str>>) -> Refusal {
        match result {
            Err(Error::Refused(refusal)) => refusal,
            other => panic!("not refused: {other:?}"),
        }
    }

    const SIMPLE: &str = "--{b}\nContent-Disposition: form-data; name=\"file\"; \
                          filename=\"notes.txt\"\nContent-Type: text/plain\n\nHello\r\n--world\n\
                          --{b}--\n";

    #[tokio::test]
    async fn reads_the_file_whatever_the_size_of_the_pieces() {
        let body = body(SIMPLE);

        for size in 1..=body.len() {
            let read = read(split(&body, size)).await.unwrap();

            assert_eq!(
                read,
                Read {
                    name: "notes.txt".to_owned(),
                    content: b"Hello\r\r\n--world".to_vec(),
                },
                "in pieces of {size}"
            );
        }
    }

    #[tokio::test]
    async fn allows_a_preamble_an_epilogue_padding_and_no_final_line_break() {
        let body = body(
            "Ignore me\n--{b}  \t\nContent-Disposition: form-data; name=file; filename=a.pdf\n\n\
             %PDF\n--{b}--  epilogue, ignored too",
        );

        let read = read(split(&body, 7)).await.unwrap();

        assert_eq!(
            (read.name.as_str(), read.content.as_slice()),
            ("a.pdf", &b"%PDF"[..])
        );
    }

    #[tokio::test]
    async fn an_empty_file_is_read_as_empty() {
        let body = body(
            "--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"e.txt\"\n\n\n--{b}--\n",
        );

        assert_eq!(read(split(&body, 3)).await.unwrap().content, b"");
    }

    #[tokio::test]
    async fn the_part_must_be_a_file_named_file() {
        for headers in [
            "Content-Disposition: form-data; name=\"other\"; filename=\"a.txt\"",
            "Content-Disposition: form-data; name=\"file\"",
            "Content-Disposition: attachment; name=\"file\"; filename=\"a.txt\"",
            "Content-Type: text/plain",
            "",
        ] {
            let body = body(&format!("--{{b}}\n{headers}\n\nx\n--{{b}}--\n"));

            assert_eq!(
                refusal(read(split(&body, 5)).await),
                Refusal::NotOneFile,
                "{headers}"
            );
        }
    }

    #[tokio::test]
    async fn a_body_without_parts_has_no_file() {
        let body = body("--{b}--\n");

        assert_eq!(refusal(read(split(&body, 4)).await), Refusal::NoFile);
    }

    #[tokio::test]
    async fn a_second_part_is_refused_without_reading_its_headers() {
        let mut body = body(
            "--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"a\"\n\nx\n--{b}\n\
             Content-Disposition: form-data; name=\"more\"; filename=\"",
        );
        // A header that never ends, far past the limit: it's never read.
        let mut pieces = split(&body, 64);
        body.clear();
        for _ in 0..100_000 {
            pieces.0.push_back(Ok(Bytes::from_static(&[b'a'; 1024])));
        }
        let remaining = pieces.0.len();
        let mut upload = FileUpload::new(pieces, BOUNDARY, Duration::from_secs(5));

        upload.open().await.unwrap();
        while upload.chunk().await.unwrap().is_some() {}
        let refused = upload.close().await;

        assert!(matches!(refused, Err(Error::Refused(Refusal::NotOneFile))));
        assert!(
            upload.body.0.len() > remaining - 10,
            "the rest is left unread"
        );
        assert!(upload.buf.len() < 1024);
    }

    #[tokio::test]
    async fn a_header_over_the_limit_is_refused_before_all_of_it_arrives() {
        let head = body("--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"");
        let mut pieces = split(&head, 1024);
        for _ in 0..1_000 {
            pieces.0.push_back(Ok(Bytes::from_static(&[b'a'; 1024])));
        }
        let mut upload = FileUpload::new(pieces, BOUNDARY, Duration::from_secs(5));

        let refused = upload.open().await;

        assert!(matches!(
            refused,
            Err(Error::Refused(Refusal::TooMuchFraming))
        ));
        assert!(
            upload.buf.len() <= FRAMING_LIMIT + 1024,
            "held at most a piece past it"
        );
        assert!(upload.body.0.len() > 900, "the rest is left unread");
    }

    #[tokio::test]
    async fn framing_counts_in_total_up_to_the_limit() {
        let name = "n".repeat(FRAMING_LIMIT - 200);
        let allowed = body(&format!(
            "--{{b}}\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\n\nx\n\
             --{{b}}--\n"
        ));
        assert_eq!(read(split(&allowed, 4096)).await.unwrap().name, name);

        let preamble = "p".repeat(300);
        let over = body(&format!(
            "{preamble}\n--{{b}}\nContent-Disposition: form-data; name=\"file\"; \
             filename=\"{name}\"\n\nx\n--{{b}}--\n"
        ));
        assert_eq!(
            refusal(read(split(&over, 4096)).await),
            Refusal::TooMuchFraming
        );
    }

    #[tokio::test]
    async fn an_epilogue_over_the_limit_is_refused() {
        let mut pieces = split(&body(SIMPLE), 64);
        for _ in 0..100 {
            pieces.0.push_back(Ok(Bytes::from_static(&[b'e'; 1024])));
        }

        assert_eq!(refusal(read(pieces).await), Refusal::TooMuchFraming);
    }

    #[tokio::test]
    async fn a_body_cut_off_anywhere_is_malformed() {
        let body = body(SIMPLE);
        let close = body.len() - "--\r\n".len();

        for end in 0..close {
            let refused = read(split(&body[..end], 9)).await;

            assert_eq!(refusal(refused), Refusal::Malformed, "cut at {end}");
        }
    }

    #[tokio::test]
    async fn read_errors_and_stalls_say_so() {
        let mut pieces = split(&body(SIMPLE)[..20], 10);
        pieces.0.push_back(Err("connection reset"));
        assert!(matches!(
            read(pieces).await,
            Err(Error::Read("connection reset"))
        ));

        struct Never;
        impl Stream for Never {
            type Item = Result<Bytes, &'static str>;
            fn poll_next(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
                Poll::Pending
            }
        }
        let mut upload = FileUpload::new(Never, BOUNDARY, Duration::from_millis(10));
        assert!(matches!(upload.open().await, Err(Error::Stalled)));
    }

    #[test]
    fn file_names_are_read_as_browsers_and_curl_send_them() {
        let name =
            |disposition: &str| file_name(format!("Content-Disposition: {disposition}").as_bytes());

        assert_eq!(
            name("form-data; name=\"file\"; filename=\"Résumé – 100% ready.pdf\""),
            Some("Résumé – 100% ready.pdf".to_owned())
        );
        assert_eq!(
            name("form-data; name=\"file\"; filename=\"say \\\"hi\\\".txt\""),
            Some("say \"hi\".txt".to_owned())
        );
        assert_eq!(
            name("FORM-DATA; FILENAME=\"a;b.txt\"; NAME=file"),
            Some("a;b.txt".to_owned())
        );
        assert_eq!(
            name("form-data; name=\"file\"; filename=\"\""),
            Some(String::new())
        );
        assert_eq!(
            name("form-data; name=\"file\"; filename*=UTF-8''a.txt"),
            None
        );
        assert_eq!(
            file_name(b"content-disposition:form-data;name=file;filename=x"),
            Some("x".to_owned())
        );
        assert_eq!(
            file_name(b"Content-Disposition: form-data; name=\"file\"; filename=\"\xff\""),
            None
        );
    }

    #[test]
    fn boundaries_come_from_multipart_form_data_only() {
        assert_eq!(
            boundary("multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxk").as_deref(),
            Some("----WebKitFormBoundary7MA4YWxk")
        );
        assert_eq!(
            boundary("Multipart/Form-Data;charset=utf-8; BOUNDARY=\"a b:c\"").as_deref(),
            Some("a b:c")
        );
        for refused in [
            "multipart/mixed; boundary=abc",
            "multipart/form-data",
            "multipart/form-data; boundary=",
            "multipart/form-data; boundary=\"ends in space \"",
            "multipart/form-data; boundary=bad\r\nheader",
            &format!("multipart/form-data; boundary={}", "b".repeat(71)),
            "application/octet-stream",
        ] {
            assert_eq!(boundary(refused), None, "{refused}");
        }
    }
}
