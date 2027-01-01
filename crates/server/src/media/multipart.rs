//! Reading an upload's `multipart/form-data` body: exactly one part, named `file`, with a file
//! name, whose content is handed over piece by piece as it arrives.
//!
//! Everything that isn't the file's content (the preamble, the part's headers, the boundaries
//! and the epilogue) may take [`FRAMING_LIMIT`] bytes in all, and nothing past that is ever held
//! in memory: a body with more, or with a second part, is refused as soon as that's clear,
//! without waiting for more of it. General multipart parsers buffer a part's headers, however
//! long, before looking at them, which let one request pin hundreds of megabytes.

use std::future::poll_fn;
use std::pin::Pin;
use std::task::Poll;
use std::time::Duration;

use bytes::{Buf, Bytes, BytesMut};
use futures_core::Stream;
use memchr::memmem::Finder;

/// Bytes of everything around the file's content together.
pub(crate) const FRAMING_LIMIT: usize = 64 * 1024;

/// How much of the body is gathered from pieces that have already arrived before it's looked
/// at, so a body sent in tiny pieces is handled in large ones. With the framing limit, this
/// keeps what's held to about 64 KiB and a piece.
const READ_AHEAD: usize = 64 * 1024;

/// Pieces a body may arrive in whatever their size, on top of one for every
/// [`BYTES_PER_PIECE`] it has brought. Each piece costs a trip through the server however few
/// its bytes, so a body sent a byte at a time costs about as much CPU time per byte as others
/// do per piece. Clients write large buffers, and TCP segments carry at least 536 bytes, so
/// only a body meant to waste time comes near.
const PIECES_ALLOWED: usize = 16_384;
/// Bytes that earn a body one more piece past [`PIECES_ALLOWED`].
const BYTES_PER_PIECE: usize = 256;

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
    /// The body came in more pieces than its size allows (see [`PIECES_ALLOWED`]).
    TooManyPieces,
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
pub(crate) struct FileUpload<S, E> {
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
    /// A read error that arrived right after pieces already taken in: it's reported once
    /// they're used, as it would be had they come one at a time.
    failed: Option<E>,
    /// Pieces of the body taken in so far, and their bytes.
    pieces: usize,
    taken: usize,
}

impl<S, E> FileUpload<S, E>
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
            failed: None,
            pieces: 0,
            taken: 0,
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
            // The last few bytes might start the terminator, so they don't count yet: where the
            // body's pieces end doesn't change when it's refused.
            let before = self.buf.len().saturating_sub(terminator.needle().len() - 1);
            if self.framing + before > FRAMING_LIMIT {
                return Err(Refusal::TooMuchFraming.into());
            }
            // Search only the new bytes next time, and the few before that might start a match.
            searched = before;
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

    /// Adds the next piece of the body, then the pieces that have already arrived after it, up
    /// to [`READ_AHEAD`] bytes held. Returns whether there was a piece.
    async fn fill(&mut self) -> Result<bool, Error<E>> {
        if let Some(error) = self.failed.take() {
            return Err(Error::Read(error));
        }
        if self.ended {
            return Ok(false);
        }
        let body = &mut self.body;
        let next =
            tokio::time::timeout(self.idle, poll_fn(|cx| Pin::new(&mut *body).poll_next(cx)))
                .await
                .map_err(|_| Error::Stalled)?;
        match next {
            Some(Ok(piece)) => self.take_in(&piece)?,
            Some(Err(error)) => return Err(Error::Read(error)),
            None => {
                self.ended = true;
                return Ok(false);
            }
        }
        // Then the pieces that have already arrived, without waiting, so a body sent in tiny
        // pieces costs a timer and a search per batch rather than per piece. An error or the
        // end is kept for the next call, once what came before it is used.
        poll_fn(|cx| {
            while self.buf.len() < READ_AHEAD {
                match Pin::new(&mut self.body).poll_next(cx) {
                    Poll::Ready(Some(Ok(piece))) => {
                        if let Err(refusal) = self.take_in(&piece) {
                            return Poll::Ready(Err(refusal));
                        }
                    }
                    Poll::Ready(Some(Err(error))) => {
                        self.failed = Some(error);
                        break;
                    }
                    Poll::Ready(None) => {
                        self.ended = true;
                        break;
                    }
                    Poll::Pending => break,
                }
            }
            Poll::Ready(Ok(()))
        })
        .await?;
        Ok(true)
    }

    /// Adds a piece of the body, counting it: refused once the body has come in more pieces
    /// than its size allows.
    fn take_in(&mut self, piece: &Bytes) -> Result<(), Refusal> {
        self.pieces += 1;
        self.taken = self.taken.saturating_add(piece.len());
        if self.pieces > PIECES_ALLOWED + self.taken / BYTES_PER_PIECE {
            return Err(Refusal::TooManyPieces);
        }
        self.buf.extend_from_slice(piece);
        Ok(())
    }
}

/// The file name of a part whose headers are `headers` (the lines between the boundary's line
/// and the empty line), when it's `form-data` named `file` with a file name: `filename*` when
/// it can be decoded, as RFC 6266 prefers, otherwise `filename`. Bytes that aren't UTF-8, as in
/// a name some clients send in Latin-1, are replaced rather than refused; the name is cleaned
/// before it's kept anyway.
fn file_name(headers: &[u8]) -> Option<String> {
    let headers = String::from_utf8_lossy(headers);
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
    value("filename*")
        .and_then(|encoded| extended_value(&encoded))
        .or_else(|| value("filename"))
}

/// An RFC 8187 extended value in UTF-8, such as `UTF-8'fr'caf%C3%A9.pdf`, decoded: `None` for
/// any other character set, characters that aren't ASCII, a `%` without two hex digits after
/// it, or bytes that don't make UTF-8.
fn extended_value(value: &str) -> Option<String> {
    let mut parts = value.splitn(3, '\'');
    let (charset, _language, encoded) = (parts.next()?, parts.next()?, parts.next()?);
    if !charset.eq_ignore_ascii_case("utf-8") || !encoded.is_ascii() {
        return None;
    }
    let hex = |digit: Option<u8>| Some(char::from(digit?).to_digit(16)? as u8);
    let mut bytes = encoded.bytes();
    let mut decoded = Vec::with_capacity(encoded.len());
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let (high, low) = (hex(bytes.next())?, hex(bytes.next())?);
            decoded.push(high * 16 + low);
        } else {
            decoded.push(byte);
        }
    }
    String::from_utf8(decoded).ok()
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

    /// A body that arrives in the given pieces, all of them at once, so the parser takes in as
    /// many as it likes at a time. Reading it after its end panics, as it may for any stream.
    #[derive(Clone)]
    struct Pieces {
        left: VecDeque<Result<Bytes, &'static str>>,
        ended: bool,
    }

    impl Stream for Pieces {
        type Item = Result<Bytes, &'static str>;

        fn poll_next(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            assert!(!self.ended, "read after its end");
            let next = self.left.pop_front();
            self.ended = next.is_none();
            Poll::Ready(next)
        }
    }

    fn split(body: &[u8], size: usize) -> Pieces {
        Pieces {
            left: body
                .chunks(size.max(1))
                .map(|piece| Ok(Bytes::copy_from_slice(piece)))
                .collect(),
            ended: false,
        }
    }

    /// The same pieces, each arriving only once the parser waits for it, so it takes them in one
    /// at a time, as from a body that comes in slowly.
    struct OneByOne {
        pieces: Pieces,
        /// The next piece has arrived.
        arrived: bool,
    }

    impl OneByOne {
        fn new(pieces: Pieces) -> Self {
            Self {
                pieces,
                arrived: false,
            }
        }
    }

    impl Stream for OneByOne {
        type Item = Result<Bytes, &'static str>;

        fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            if !self.arrived {
                // Not yet: it arrives as soon as the parser waits.
                self.arrived = true;
                cx.waker().wake_by_ref();
                return Poll::Pending;
            }
            self.arrived = false;
            Pin::new(&mut self.pieces).poll_next(cx)
        }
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

    /// Reads `body` as the server does.
    async fn parse<S>(body: S) -> Result<Read, Error<&'static str>>
    where
        S: Stream<Item = Result<Bytes, &'static str>> + Unpin,
    {
        let mut upload = FileUpload::new(body, BOUNDARY, Duration::from_secs(5));
        let name = upload.open().await?;
        let mut content = Vec::new();
        while let Some(piece) = upload.chunk().await? {
            content.extend_from_slice(&piece);
        }
        upload.close().await?;
        Ok(Read { name, content })
    }

    /// Reads `pieces` taking in as many as have arrived at a time, and again one at a time, and
    /// checks that both come to the same.
    async fn read(pieces: Pieces) -> Result<Read, Error<&'static str>> {
        let together = parse(pieces.clone()).await;
        let one_by_one = parse(OneByOne::new(pieces)).await;
        let (a, b) = (format!("{together:?}"), format!("{one_by_one:?}"));
        assert!(a == b, "together: {a:.300}\none by one: {b:.300}");
        together
    }

    /// A body with one byte of content whose framing, with the line break the parser starts
    /// with, comes to `framing` bytes.
    fn framed(framing: usize) -> Vec<u8> {
        let named = |name: &str| {
            body(&format!(
                "--{{b}}\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\n\n\
                 x\n--{{b}}--\n"
            ))
        };
        let bare = 2 + named("").len() - 1;
        named(&"n".repeat(framing - bare))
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
        async fn refuse<S>(body: S) -> (S, usize)
        where
            S: Stream<Item = Result<Bytes, &'static str>> + Unpin,
        {
            let mut upload = FileUpload::new(body, BOUNDARY, Duration::from_secs(5));
            upload.open().await.unwrap();
            while upload.chunk().await.unwrap().is_some() {}
            let refused = upload.close().await;
            assert!(matches!(refused, Err(Error::Refused(Refusal::NotOneFile))));
            (upload.body, upload.buf.len())
        }
        let head = body(
            "--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"a\"\n\nx\n--{b}\n\
             Content-Disposition: form-data; name=\"more\"; filename=\"",
        );
        // A header that never ends, far past the limit.
        let mut pieces = split(&head, 64);
        let endless = std::iter::repeat_n(Ok(Bytes::from_static(&[b'a'; 1024])), 100_000);
        pieces.left.extend(endless);

        // Taken in as it arrives, at most 64 KiB and a piece of it is read, and none searched.
        let (body, held) = refuse(pieces.clone()).await;
        let read = 100_000_usize.saturating_sub(body.left.len()) * 1024;
        assert!(read <= FRAMING_LIMIT + 1024, "read {read} bytes of it");
        assert!(held <= FRAMING_LIMIT + 1024, "held {held} bytes");
        // Nothing more is waited for.
        let (body, held) = refuse(OneByOne::new(pieces)).await;
        assert!(body.pieces.left.len() >= 100_000, "none of it is read");
        assert!(held < 1024, "held {held} bytes");
    }

    #[tokio::test]
    async fn a_header_over_the_limit_is_refused_before_all_of_it_arrives() {
        let head = body("--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"");
        let mut pieces = split(&head, 1024);
        for _ in 0..1_000 {
            pieces.left.push_back(Ok(Bytes::from_static(&[b'a'; 1024])));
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
        assert!(upload.body.left.len() > 900, "the rest is left unread");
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
    async fn framing_at_the_limit_is_read_the_same_wherever_a_piece_ends() {
        // A part that isn't the file, whose headers take the framing exactly to the limit before
        // the empty line that ends them: 16 bytes of boundary with the parser's line break, and
        // the line break that ends the boundary's line.
        let header = |name: &str| {
            format!("Content-Disposition: form-data; name=\"other\"; filename=\"{name}\"")
        };
        let room = FRAMING_LIMIT - 18 - header("").len();
        let not_the_file = body(&format!(
            "--{{b}}\n{}\n\nx\n--{{b}}--\n",
            header(&"n".repeat(room))
        ));

        for sent in [
            framed(FRAMING_LIMIT),
            framed(FRAMING_LIMIT + 1),
            not_the_file,
        ] {
            let whole = format!("{:?}", parse(split(&sent, sent.len())).await);
            // Two pieces, the first ending in or around a boundary or the headers' empty line.
            let mut cuts = Vec::new();
            for needle in [BOUNDARY.as_bytes(), &b"\r\n\r\n"[..]] {
                for at in memchr::memmem::find_iter(&sent, needle) {
                    cuts.extend(at.saturating_sub(6)..=(at + needle.len() + 2).min(sent.len()));
                }
            }
            for cut in cuts {
                let pieces = Pieces {
                    left: [&sent[..cut], &sent[cut..]]
                        .map(|piece| Ok(Bytes::copy_from_slice(piece)))
                        .into(),
                    ended: false,
                };

                let cut_read = format!("{:?}", parse(OneByOne::new(pieces)).await);

                assert!(
                    cut_read == whole,
                    "cut at {cut}: {cut_read:.50}, not {whole:.50}"
                );
            }
        }
    }

    #[tokio::test]
    async fn an_epilogue_over_the_limit_is_refused() {
        let mut pieces = split(&body(SIMPLE), 64);
        for _ in 0..100 {
            pieces.left.push_back(Ok(Bytes::from_static(&[b'e'; 1024])));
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
        pieces.left.push_back(Err("connection reset"));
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

    #[tokio::test]
    async fn what_arrived_before_a_read_error_is_used_first() {
        // A second part is refused before the error after it is reached, as it is when the
        // pieces come one at a time.
        let mut two_parts = split(
            &body(
                "--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"a\"\n\nx\n\
                 --{b}\nContent-Disposition: form-data; name=\"more\"\n\ny\n--{b}--\n",
            ),
            7,
        );
        two_parts.left.push_back(Err("connection reset"));
        assert_eq!(refusal(read(two_parts).await), Refusal::NotOneFile);

        // A whole body followed by an error, not its end, isn't read as whole.
        let mut whole = split(&body(SIMPLE), 7);
        whole.left.push_back(Err("connection reset"));
        assert!(matches!(
            read(whole).await,
            Err(Error::Read("connection reset"))
        ));
    }

    #[tokio::test]
    async fn a_body_in_small_pieces_is_handed_over_in_large_ones() {
        let content: Vec<u8> = (0..256 * 1024).map(|at| (at % 251) as u8).collect();
        let sent = [
            body("--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"big.bin\"\n\n"),
            content.clone(),
            body("\n--{b}--\n"),
        ]
        .concat();
        let mut upload = FileUpload::new(split(&sent, 64), BOUNDARY, Duration::from_secs(5));

        upload.open().await.unwrap();
        let mut pieces = Vec::new();
        while let Some(piece) = upload.chunk().await.unwrap() {
            pieces.push(piece);
        }
        upload.close().await.unwrap();

        assert!(pieces.len() <= 8, "handed over in {} pieces", pieces.len());
        assert_eq!(pieces.concat(), content);
    }

    #[tokio::test]
    async fn the_framing_limit_holds_when_pieces_are_taken_in_together() {
        // All in 8-byte pieces that have all arrived: exactly the limit, and a byte over it.
        let at_the_limit = parse(split(&framed(FRAMING_LIMIT), 8)).await;
        assert_eq!(at_the_limit.unwrap().content, b"x");
        let over = parse(split(&framed(FRAMING_LIMIT + 1), 8)).await;
        assert_eq!(refusal(over), Refusal::TooMuchFraming);

        // A header that never ends is refused with no more than the limit held.
        let head = body("--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"");
        let mut pieces = split(&head, 8);
        let endless = std::iter::repeat_n(Ok(Bytes::from_static(b"aaaaaaaa")), 200_000);
        pieces.left.extend(endless);
        let mut upload = FileUpload::new(pieces, BOUNDARY, Duration::from_secs(5));

        let refused = upload.open().await;

        assert!(matches!(
            refused,
            Err(Error::Refused(Refusal::TooMuchFraming))
        ));
        let held = upload.buf.len();
        assert!(
            held <= FRAMING_LIMIT + 8,
            "held {held} bytes: the limit and a piece"
        );
        assert!(upload.body.left.len() > 100_000, "the rest is left unread");
    }

    /// `content` as the file of a body whose every byte arrives as a piece of its own, made as
    /// they're read, so a large body costs nothing until it's read.
    struct Bytewise {
        sent: Vec<u8>,
        at: usize,
    }

    impl Bytewise {
        fn new(content: &[u8]) -> Self {
            let sent = [
                body(
                    "--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\n\n",
                ),
                content.to_vec(),
                body("\n--{b}--\n"),
            ]
            .concat();
            Self { sent, at: 0 }
        }

        fn unread(&self) -> usize {
            self.sent.len() - self.at
        }
    }

    impl Stream for Bytewise {
        type Item = Result<Bytes, &'static str>;

        fn poll_next(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            let at = self.at;
            let byte = self.sent.get(at).copied();
            self.at += usize::from(byte.is_some());
            Poll::Ready(byte.map(|byte| Ok(Bytes::copy_from_slice(&[byte]))))
        }
    }

    async fn read_all<S>(
        upload: &mut FileUpload<S, &'static str>,
    ) -> Result<Vec<u8>, Error<&'static str>>
    where
        S: Stream<Item = Result<Bytes, &'static str>> + Unpin,
    {
        upload.open().await?;
        let mut content = Vec::new();
        while let Some(piece) = upload.chunk().await? {
            content.extend_from_slice(&piece);
        }
        upload.close().await?;
        Ok(content)
    }

    #[tokio::test]
    async fn a_body_in_tiny_pieces_is_refused_with_most_of_it_unread() {
        let content = vec![b'a'; 1024 * 1024];
        let mut upload = FileUpload::new(Bytewise::new(&content), BOUNDARY, Duration::from_secs(5));

        let refused = read_all(&mut upload).await;

        assert!(
            matches!(refused, Err(Error::Refused(Refusal::TooManyPieces))),
            "{refused:?}"
        );
        let unread = upload.body.unread();
        assert!(unread > 1000 * 1024, "{unread} bytes left unread");
    }

    #[tokio::test]
    async fn a_body_in_pieces_of_256_bytes_is_read() {
        let content: Vec<u8> = (0..1024 * 1024).map(|at| (at % 251) as u8).collect();
        let sent = [
            body("--{b}\nContent-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\n\n"),
            content.clone(),
            body("\n--{b}--\n"),
        ]
        .concat();

        let pieces = OneByOne::new(split(&sent, 256));
        let mut upload = FileUpload::new(pieces, BOUNDARY, Duration::from_secs(5));

        assert_eq!(read_all(&mut upload).await.unwrap(), content);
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
            file_name(b"content-disposition:form-data;name=file;filename=x"),
            Some("x".to_owned())
        );
    }

    #[test]
    fn an_encoded_file_name_wins_when_it_can_be_decoded() {
        let name = |parameters: &str| {
            let headers = format!("Content-Disposition: form-data; name=\"file\"; {parameters}");
            file_name(headers.as_bytes())
        };
        let cafe = Some("café.pdf".to_owned());

        // With both, filename* wins, whichever comes first.
        assert_eq!(
            name("filename=\"cafe.pdf\"; filename*=UTF-8''caf%C3%A9.pdf"),
            cafe
        );
        assert_eq!(
            name("FILENAME*=utf-8'fr'caf%c3%a9.pdf; filename=\"cafe.pdf\""),
            cafe
        );
        // Alone.
        assert_eq!(name("filename*=UTF-8''caf%C3%A9.pdf"), cafe);
        assert_eq!(name("filename*=UTF-8''a.txt"), Some("a.txt".to_owned()));
        assert_eq!(
            name("filename*=UTF-8''%E2%82%AC%201%2C000.pdf"),
            Some("€ 1,000.pdf".to_owned())
        );

        // One that can't be decoded gives way to filename, when there is one.
        for undecodable in [
            "ISO-8859-1''caf%E9.pdf",
            "UTF-8''caf%E9.pdf",
            "UTF-8''caf%C3%A.pdf",
            "UTF-8''caf%+9.pdf",
            "UTF-8''cafe.pdf%",
            "UTF-8''café.pdf",
            "UTF-8'caf%C3%A9.pdf",
            "caf%C3%A9.pdf",
        ] {
            assert_eq!(
                name(&format!(
                    "filename=\"say \\\"hi\\\".pdf\"; filename*={undecodable}"
                )),
                Some("say \"hi\".pdf".to_owned()),
                "{undecodable}"
            );
            assert_eq!(
                name(&format!("filename*={undecodable}")),
                None,
                "{undecodable}"
            );
        }
    }

    #[tokio::test]
    async fn a_latin_1_file_name_is_read_lossily_rather_than_refused() {
        let sent = [
            body("--{b}\n"),
            b"Content-Disposition: form-data; name=\"file\"; filename=\"caf\xe9.pdf\"\r\n\
              Content-Type: text/plain; charset=\xff\r\n\r\n"
                .to_vec(),
            body("x\n--{b}--\n"),
        ]
        .concat();

        let read = read(split(&sent, 5)).await.unwrap();

        assert_eq!(read.name, "caf\u{FFFD}.pdf");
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
