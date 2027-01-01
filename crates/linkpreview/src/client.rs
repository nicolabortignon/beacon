//! The HTTP/1.1 client: one request per connection, only to addresses the policy allowed, reading
//! no more from the network than the preview's [`Meter`] allows.
//!
//! The meter sits right on the TCP stream, below TLS, so it counts everything the preview takes
//! off its sockets: TLS handshakes and records, status lines, headers, interim responses, chunk
//! framing and bodies. A read is never offered more than the bytes left, and once the bytes or
//! the reads run out, the next read fails. hyper's own limits cap each response head.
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
}

impl Meter {
    pub(crate) fn new(limits: &Limits) -> Arc<Meter> {
        Arc::new(Meter {
            bytes: AtomicUsize::new(limits.max_bytes),
            reads: AtomicUsize::new(limits.max_reads),
        })
    }

    pub(crate) fn bytes_left(&self) -> usize {
        self.bytes.load(Ordering::Relaxed)
    }

    pub(crate) fn is_spent(&self) -> bool {
        self.bytes_left() == 0 || self.reads.load(Ordering::Relaxed) == 0
    }

    /// Takes one read of `bytes` off what's left.
    fn spend(&self, bytes: usize) {
        let (relaxed, take) = (Ordering::Relaxed, |by: usize| {
            move |left: usize| left.saturating_sub(by)
        });
        self.bytes.update(relaxed, relaxed, take(bytes));
        self.reads.update(relaxed, relaxed, take(1));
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
}

impl Refusal {
    fn from_u8(value: u8) -> Option<Refusal> {
        match value {
            1 => Some(Refusal::Bytes),
            2 => Some(Refusal::Reads),
            3 => Some(Refusal::Interim),
            _ => None,
        }
    }

    fn error(self) -> PreviewError {
        match self {
            Refusal::Bytes => PreviewError::TooMuchData,
            Refusal::Reads => PreviewError::Fragmented,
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

/// A TCP stream that counts what's read from it against its [`Tap`].
struct Metered {
    stream: TcpStream,
    tap: Arc<Tap>,
}

impl AsyncRead for Metered {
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
        if tap.meter.reads.load(Ordering::Relaxed) == 0 {
            return Poll::Ready(Err(tap.refuse(Refusal::Reads)));
        }
        let stream = Pin::new(&mut this.stream);
        let read = if left >= buf.remaining() {
            let before = buf.filled().len();
            ready!(stream.poll_read(cx, buf))?;
            buf.filled().len() - before
        } else {
            // Offer the socket no more than what's left.
            let read = {
                let mut limited = ReadBuf::new(buf.initialize_unfilled_to(left));
                ready!(stream.poll_read(cx, &mut limited))?;
                limited.filled().len()
            };
            buf.advance(read);
            read
        };
        if read > 0 {
            tap.meter.spend(read);
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for Metered {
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
