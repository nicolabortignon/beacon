//! The HTTP/1.1 client: one request per connection, only to addresses the policy allowed, reading
//! no more from the network than the preview's [`Meter`] allows.
//!
//! The meter sits right on the TCP stream, below TLS, so it counts everything the preview takes
//! off its sockets: TLS handshakes and records, status lines, headers, interim responses, chunk
//! framing and bodies. On `https` connections it also counts TLS records, from their headers as
//! they go past, since rustls decrypts every record a read brings. A read is never offered more
//! than the bytes left, and once the bytes, the reads or the records run out, the next read
//! fails. hyper's own limits cap each response head.
//!
//! Each connection is driven inside the preview's future, never on a task of its own, so the
//! preview's time limits, or its being dropped, stop all of its work.

use std::error::Error;
use std::future::poll_fn;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::pin::{Pin, pin};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::task::{Context, Poll, ready};

use bytes::Bytes;
use http_body_util::Empty;
use hyper::body::{Body, Incoming};
use hyper::client::conn::http1;
use hyper::header::{ACCEPT, HOST, HeaderMap, HeaderValue, USER_AGENT};
use hyper::{Method, Request, StatusCode, Uri};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::time::{Instant, timeout_at};
use tokio_rustls::TlsConnector;
use url::{Host, Position, Url};

use crate::fetch::{Limits, PreviewError};
use crate::guard::{GuardedResolver, Policy, ResolveError};

/// What a preview may still read from the network, across all of its connections.
pub(crate) struct Meter {
    bytes: AtomicUsize,
    reads: AtomicUsize,
    /// TLS records, which only `https` connections count.
    records: AtomicUsize,
}

impl Meter {
    pub(crate) fn new(limits: &Limits) -> Arc<Meter> {
        Arc::new(Meter {
            bytes: AtomicUsize::new(limits.max_bytes),
            reads: AtomicUsize::new(limits.max_reads),
            records: AtomicUsize::new(limits.max_tls_records),
        })
    }

    pub(crate) fn bytes_left(&self) -> usize {
        self.bytes.load(Ordering::Relaxed)
    }

    fn reads_left(&self) -> usize {
        self.reads.load(Ordering::Relaxed)
    }

    fn records_left(&self) -> usize {
        self.records.load(Ordering::Relaxed)
    }

    pub(crate) fn is_spent(&self) -> bool {
        self.bytes_left() == 0 || self.reads_left() == 0 || self.records_left() == 0
    }

    /// Takes one read of `bytes`, in which `records` TLS records started, off what's left.
    fn spend(&self, bytes: usize, records: usize) {
        let (relaxed, take) = (Ordering::Relaxed, |by: usize| {
            move |left: usize| left.saturating_sub(by)
        });
        self.bytes.update(relaxed, relaxed, take(bytes));
        self.reads.update(relaxed, relaxed, take(1));
        self.records.update(relaxed, relaxed, take(records));
    }
}

/// Counts the TLS records in a connection's bytes as they go past, from each record's 5-byte
/// header: a content type, a version, and the length of the record's body, big-endian. Nothing
/// is decrypted or checked; rustls does that, and refuses what isn't TLS.
#[derive(Default)]
struct TlsRecords {
    /// Bytes of the current record's header seen so far, up to 5.
    header: u8,
    /// The current record's length, as far as its header has given it.
    length: u16,
    /// Bytes of the current record's body still to come.
    body_left: usize,
}

impl TlsRecords {
    /// The records that start in `bytes`, the next bytes read.
    fn count(&mut self, mut bytes: &[u8]) -> usize {
        let mut started = 0;
        loop {
            let skipped = self.body_left.min(bytes.len());
            self.body_left -= skipped;
            bytes = &bytes[skipped..];
            let Some((&byte, rest)) = bytes.split_first() else {
                return started;
            };
            bytes = rest;
            match self.header {
                0 => started += 1,
                3 => self.length = u16::from(byte) << 8,
                4 => self.length |= u16::from(byte),
                _ => {}
            }
            self.header += 1;
            if self.header == 5 {
                self.header = 0;
                self.body_left = usize::from(self.length);
            }
        }
    }
}

/// Why a connection stopped reading before the server was done.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
enum Refusal {
    /// The preview's bytes ran out.
    Bytes = 1,
    /// The preview's reads ran out.
    Reads = 2,
    /// The request had more interim responses than it may.
    Interim = 3,
    /// The preview's TLS records ran out.
    Records = 4,
}

impl Refusal {
    fn from_u8(value: u8) -> Option<Refusal> {
        match value {
            1 => Some(Refusal::Bytes),
            2 => Some(Refusal::Reads),
            3 => Some(Refusal::Interim),
            4 => Some(Refusal::Records),
            _ => None,
        }
    }

    fn error(self) -> PreviewError {
        match self {
            Refusal::Bytes => PreviewError::TooMuchData,
            Refusal::Reads | Refusal::Records => PreviewError::Fragmented,
            Refusal::Interim => PreviewError::TooManyInterimResponses,
        }
    }
}

/// One connection's share of the meter, and why it stopped reading, if it did.
struct Tap {
    meter: Arc<Meter>,
    refused: AtomicU8,
    interim: AtomicUsize,
    max_interim: usize,
}

impl Tap {
    fn refusal(&self) -> Option<Refusal> {
        Refusal::from_u8(self.refused.load(Ordering::Relaxed))
    }

    fn refuse(&self, refusal: Refusal) -> io::Error {
        // The first reason sticks.
        let _ =
            self.refused
                .compare_exchange(0, refusal as u8, Ordering::Relaxed, Ordering::Relaxed);
        io::Error::other(format!("{refusal:?}: the link preview stopped reading"))
    }

    /// Counts an interim response; past the limit, the connection reads nothing more.
    fn interim(&self) {
        if self.interim.fetch_add(1, Ordering::Relaxed) >= self.max_interim {
            let _ = self.refuse(Refusal::Interim);
        }
    }

    /// The error to report for `error`: the reason the connection stopped reading, if it did,
    /// since hyper reports that only as a failed read.
    fn failure(&self, error: impl Error + Send + Sync + 'static) -> PreviewError {
        match self.refusal() {
            Some(refusal) => refusal.error(),
            None => PreviewError::Request(Box::new(error)),
        }
    }

    fn hyper_failure(&self, error: hyper::Error) -> PreviewError {
        match self.refusal() {
            Some(refusal) => refusal.error(),
            None if error.is_parse_too_large() => PreviewError::HeadersTooLarge,
            None => PreviewError::Request(Box::new(error)),
        }
    }
}

/// The most of a read's buffer zeroed for it, when fewer bytes are left than the buffer has room
/// for. `TokioIo` hands over a fresh, uninitialised buffer on every read, as large as hyper's (up
/// to about 400 KB), and the part offered to the socket has to be zeroed first.
const SHORT_READ: usize = 16 * 1024;

/// A TCP stream that counts what's read from it against its [`Tap`], and on `https` connections
/// the TLS records in it too.
struct Metered<S = TcpStream> {
    stream: S,
    tap: Arc<Tap>,
    records: Option<TlsRecords>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Metered<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let tap = &this.tap;
        if let Some(refusal) = tap.refusal() {
            return Poll::Ready(Err(tap.refuse(refusal)));
        }
        let left = tap.meter.bytes_left();
        if left == 0 {
            return Poll::Ready(Err(tap.refuse(Refusal::Bytes)));
        }
        if tap.meter.reads_left() == 0 {
            return Poll::Ready(Err(tap.refuse(Refusal::Reads)));
        }
        if this.records.is_some() && tap.meter.records_left() == 0 {
            return Poll::Ready(Err(tap.refuse(Refusal::Records)));
        }
        let before = buf.filled().len();
        let stream = Pin::new(&mut this.stream);
        if left >= buf.remaining() {
            ready!(stream.poll_read(cx, buf))?;
        } else {
            // Offer the socket no more than what's left, in a part of the buffer small enough to
            // zero on every read.
            let read = {
                let mut limited = ReadBuf::new(buf.initialize_unfilled_to(left.min(SHORT_READ)));
                ready!(stream.poll_read(cx, &mut limited))?;
                limited.filled().len()
            };
            buf.advance(read);
        }
        let read = &buf.filled()[before..];
        if !read.is_empty() {
            let records = this
                .records
                .as_mut()
                .map_or(0, |records| records.count(read));
            tap.meter.spend(read.len(), records);
        }
        Poll::Ready(Ok(()))
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Metered<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().stream).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_shutdown(cx)
    }
}

/// A connection's byte stream: metered TCP, under TLS for `https`.
trait Io: AsyncRead + AsyncWrite + Send + Unpin {}

impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

type Connection = http1::Connection<TokioIo<Box<dyn Io>>, Empty<Bytes>>;

/// Sends one `GET` per connection.
pub(crate) struct Client {
    pub(crate) tls: TlsConnector,
    pub(crate) user_agent: HeaderValue,
    pub(crate) policy: Arc<Policy>,
    pub(crate) resolver: GuardedResolver,
    pub(crate) limits: Limits,
}

impl Client {
    /// Connects to `url`'s host, sends `GET url` with `accept`, and waits for the final response's
    /// head. Its body is read through [`Response::chunk`].
    pub(crate) async fn get(
        &self,
        url: &Url,
        accept: &'static str,
        meter: &Arc<Meter>,
    ) -> Result<Response, PreviewError> {
        // The fetcher checked already; checked again here so that nothing else can reach a
        // socket.
        self.policy.check(url)?;
        let request = self.request(url, accept)?;
        let tap = Arc::new(Tap {
            meter: meter.clone(),
            refused: AtomicU8::new(0),
            interim: AtomicUsize::new(0),
            max_interim: self.limits.max_interim_responses,
        });
        // Resolving, TCP and the TLS handshake, together.
        let connected_by = Instant::now() + self.limits.connect_timeout;
        let io = timeout_at(connected_by, self.connect(url, &tap, connected_by))
            .await
            .map_err(|_| PreviewError::Timeout)??;
        let (mut sender, connection) = http1::Builder::new()
            .max_headers(self.limits.max_headers)
            .max_header_size(self.limits.max_header_bytes)
            .handshake(TokioIo::new(io))
            .await
            .map_err(|error| tap.hyper_failure(error))?;
        let mut request = request;
        let counter = tap.clone();
        hyper::ext::on_informational(&mut request, move |_| counter.interim());
        let mut connection = Driver {
            connection: Some(connection),
            failed: None,
        };
        let mut responding = pin!(sender.send_request(request));
        // Without a sender, the connection closes once this response is done.
        drop(sender);
        let response = poll_fn(|cx| {
            connection.poll(cx);
            responding.as_mut().poll(cx)
        })
        .await
        .map_err(|error| tap.hyper_failure(connection.failed.take().unwrap_or(error)))?;
        // A final response may already have been read along with the interim responses that
        // broke the limit.
        if let Some(refusal) = tap.refusal() {
            return Err(refusal.error());
        }
        let (head, body) = response.into_parts();
        Ok(Response {
            status: head.status,
            headers: head.headers,
            body,
            connection,
            tap,
        })
    }

    /// `GET` in origin form, with `Host`, `User-Agent` and `Accept`, and nothing else.
    fn request(
        &self,
        url: &Url,
        accept: &'static str,
    ) -> Result<Request<Empty<Bytes>>, PreviewError> {
        let target: Uri = url[Position::BeforePath..Position::AfterQuery]
            .parse()
            .map_err(|_| PreviewError::InvalidUrl)?;
        let host = url.host_str().ok_or(PreviewError::InvalidUrl)?;
        // Canonical URLs leave out the default port.
        let host = match url.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        };
        Request::builder()
            .method(Method::GET)
            .uri(target)
            .header(HOST, host)
            .header(USER_AGENT, self.user_agent.clone())
            .header(ACCEPT, accept)
            .body(Empty::new())
            .map_err(|_| PreviewError::InvalidUrl)
    }

    /// Resolves the host, connects to the first allowed address that answers, and for `https`
    /// completes the TLS handshake, with the meter counting from the first byte.
    async fn connect(
        &self,
        url: &Url,
        tap: &Arc<Tap>,
        connected_by: Instant,
    ) -> Result<Box<dyn Io>, PreviewError> {
        let port = url
            .port_or_known_default()
            .ok_or(PreviewError::InvalidUrl)?;
        let (addresses, server_name) = match url.host() {
            Some(Host::Domain(name)) => {
                let addresses = self
                    .resolver
                    .resolve(name)
                    .await
                    .map_err(|error| match error {
                        ResolveError::Blocked => PreviewError::AddressNotAllowed,
                        ResolveError::Unresolved(_) => PreviewError::Unresolved,
                    })?;
                let server_name = ServerName::try_from(name.to_owned())
                    .map_err(|error| PreviewError::Request(Box::new(error)));
                (addresses, server_name)
            }
            Some(Host::Ipv4(ip)) => (vec![IpAddr::V4(ip)], Ok(ServerName::from(IpAddr::V4(ip)))),
            Some(Host::Ipv6(ip)) => (vec![IpAddr::V6(ip)], Ok(ServerName::from(IpAddr::V6(ip)))),
            None => return Err(PreviewError::InvalidUrl),
        };
        // The resolver, or the check of the URL, allowed these already.
        if !addresses.iter().all(|&ip| self.policy.allows_ip(ip)) {
            return Err(PreviewError::AddressNotAllowed);
        }
        let stream = open(&addresses, port, connected_by).await?;
        let metered = Metered {
            stream,
            tap: tap.clone(),
            records: (url.scheme() == "https").then(TlsRecords::default),
        };
        if url.scheme() != "https" {
            return Ok(Box::new(metered));
        }
        let tls = self
            .tls
            .connect(server_name?, metered)
            .await
            .map_err(|error| tap.failure(error))?;
        Ok(Box::new(tls))
    }
}

/// Connects to each address in turn, giving each an equal share of the time left, so one that
/// never answers can't take all of it.
async fn open(
    addresses: &[IpAddr],
    port: u16,
    deadline: Instant,
) -> Result<TcpStream, PreviewError> {
    let mut failure = PreviewError::Timeout;
    for (tried, &ip) in addresses.iter().enumerate() {
        let untried = u32::try_from(addresses.len() - tried).unwrap_or(u32::MAX);
        let share = deadline.saturating_duration_since(Instant::now()) / untried;
        match timeout_at(
            Instant::now() + share,
            TcpStream::connect(SocketAddr::new(ip, port)),
        )
        .await
        {
            Ok(Ok(stream)) => {
                // The request goes out in one write; don't let Nagle hold it back.
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Ok(Err(error)) => failure = PreviewError::Request(Box::new(error)),
            Err(_) => failure = PreviewError::Timeout,
        }
    }
    Err(failure)
}

/// The connection, which reads and writes for the request, and how it failed, if it did.
struct Driver {
    connection: Option<Connection>,
    failed: Option<hyper::Error>,
}

impl Driver {
    /// Lets the connection read and write what it can, until it's done.
    fn poll(&mut self, cx: &mut Context<'_>) {
        if let Some(connection) = &mut self.connection
            && let Poll::Ready(result) = Pin::new(connection).poll(cx)
        {
            self.connection = None;
            self.failed = result.err();
        }
    }
}

/// A final response, whose body is still to be read.
pub(crate) struct Response {
    pub(crate) status: StatusCode,
    pub(crate) headers: HeaderMap,
    body: Incoming,
    connection: Driver,
    tap: Arc<Tap>,
}

impl Response {
    /// The body's length, if the response declared it.
    pub(crate) fn declared_length(&self) -> Option<u64> {
        self.body.size_hint().exact()
    }

    /// The next piece of the body as the connection delivers it, or `None` at its end.
    pub(crate) async fn chunk(&mut self) -> Result<Option<Bytes>, PreviewError> {
        poll_fn(|cx| self.poll_chunk(cx)).await
    }

    fn poll_chunk(&mut self, cx: &mut Context<'_>) -> Poll<Result<Option<Bytes>, PreviewError>> {
        // What the connection has already delivered comes first; it reads only when the body
        // has nothing, so a piece costs one pass through hyper's dispatcher, not two.
        let mut driven = false;
        loop {
            match Pin::new(&mut self.body).poll_frame(cx) {
                Poll::Ready(Some(Ok(frame))) => match frame.into_data() {
                    Ok(data) => return Poll::Ready(Ok(Some(data))),
                    // Trailers, which hyper has held to the limits on heads: nothing to read.
                    Err(_) => continue,
                },
                Poll::Ready(Some(Err(error))) => {
                    // The connection says why it failed; the body only that it was cut short.
                    let error = self.connection.failed.take().unwrap_or(error);
                    return Poll::Ready(Err(self.tap.hyper_failure(error)));
                }
                Poll::Ready(None) => return Poll::Ready(Ok(None)),
                Poll::Pending if driven => return Poll::Pending,
                Poll::Pending => {
                    self.connection.poll(cx);
                    driven = true;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::mem::MaybeUninit;
    use std::task::Waker;

    use super::*;

    /// A TLS record as it goes over the wire: its 5-byte header, then `length` bytes.
    fn record(length: usize) -> Vec<u8> {
        let mut record = vec![23, 3, 3];
        record.extend(u16::try_from(length).unwrap().to_be_bytes());
        record.resize(5 + length, 0xaa);
        record
    }

    #[test]
    fn counts_tls_records_split_across_reads_at_every_offset() {
        // Empty records, lengths with either byte of the length field zero, and the largest a
        // record may be once encrypted.
        let lengths = [0, 1, 0, 17, 255, 256, 300, 5, 16_640, 0, 2];
        let mut wire = Vec::new();
        let mut starts = Vec::new();
        for length in lengths {
            starts.push(wire.len());
            wire.extend(record(length));
        }
        let started_before = |offset| starts.iter().filter(|&&start| start < offset).count();

        for split in 0..=wire.len() {
            let mut records = TlsRecords::default();
            let (first, second) = wire.split_at(split);
            assert_eq!(records.count(first), started_before(split), "at {split}");
            assert_eq!(
                records.count(second),
                lengths.len() - started_before(split),
                "after {split}"
            );
        }
        // In pieces of every size from a byte to a little over a header.
        for piece in 1..=7 {
            let mut records = TlsRecords::default();
            let counted: usize = wire.chunks(piece).map(|bytes| records.count(bytes)).sum();
            assert_eq!(counted, lengths.len(), "in pieces of {piece}");
        }
    }

    /// Bytes 0, 1, … 250, 0, 1, … as a stream, which notes the most room a read offered it.
    #[derive(Default)]
    struct Pattern {
        sent: usize,
        most_offered: usize,
    }

    fn pattern(at: usize) -> u8 {
        (at % 251) as u8
    }

    impl AsyncRead for Pattern {
        fn poll_read(
            self: Pin<&mut Self>,
            _: &mut Context<'_>,
            buf: &mut ReadBuf<'_>,
        ) -> Poll<io::Result<()>> {
            let this = self.get_mut();
            let room = buf.remaining();
            this.most_offered = this.most_offered.max(room);
            let bytes: Vec<u8> = (this.sent..this.sent + room).map(pattern).collect();
            buf.put_slice(&bytes);
            this.sent += room;
            Poll::Ready(Ok(()))
        }
    }

    fn metering<S>(stream: S, limits: &Limits) -> Metered<S> {
        Metered {
            stream,
            tap: Arc::new(Tap {
                meter: Meter::new(limits),
                refused: AtomicU8::new(0),
                interim: AtomicUsize::new(0),
                max_interim: limits.max_interim_responses,
            }),
            records: None,
        }
    }

    #[test]
    fn reads_near_the_end_of_the_budget_take_exactly_what_is_left() {
        let budget = 100 * 1024;
        let limits = Limits {
            max_bytes: budget,
            ..Limits::DEFAULT
        };
        let mut metered = metering(Pattern::default(), &limits);
        let mut cx = Context::from_waker(Waker::noop());
        // More room than the budget, uninitialised, as hyper offers it through `TokioIo`.
        let mut room = vec![MaybeUninit::uninit(); 400 * 1024];
        let mut received = Vec::new();
        let refused = loop {
            let mut buf = ReadBuf::uninit(&mut room);
            match Pin::new(&mut metered).poll_read(&mut cx, &mut buf) {
                Poll::Ready(Ok(())) => {
                    assert!(!buf.filled().is_empty());
                    // What had to be zeroed for the read.
                    let zeroed = buf.initialized().len();
                    assert!(zeroed <= 16 * 1024, "zeroed {zeroed} bytes");
                    received.extend_from_slice(buf.filled());
                }
                Poll::Ready(Err(error)) => break error,
                Poll::Pending => unreachable!(),
            }
        };

        assert!(refused.to_string().contains("Bytes"), "{refused}");
        assert_eq!(metered.tap.refusal(), Some(Refusal::Bytes));
        // The socket was never offered more than the budget, and every byte arrived in order.
        assert_eq!(metered.stream.sent, budget);
        assert!(metered.stream.most_offered <= 16 * 1024);
        assert_eq!(received, (0..budget).map(pattern).collect::<Vec<_>>());
        // Reads with room to spare in the budget hand the buffer straight to the socket.
        let mut metered = metering(Pattern::default(), &Limits::DEFAULT);
        let mut room = vec![MaybeUninit::uninit(); 400 * 1024];
        let mut buf = ReadBuf::uninit(&mut room);
        let _ = Pin::new(&mut metered).poll_read(&mut cx, &mut buf);
        assert_eq!(metered.stream.most_offered, 400 * 1024);
        assert_eq!(buf.filled().len(), 400 * 1024);
    }
}
