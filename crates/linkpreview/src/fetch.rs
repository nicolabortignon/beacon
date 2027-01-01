//! The fetcher: one preview per call, within the plan's limits, connecting only where the policy
//! allows.

use std::error::Error;
use std::fmt;
use std::net::IpAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use encoding_rs::Encoding;
use hyper::StatusCode;
use hyper::header::{
    CONTENT_ENCODING, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, LOCATION, TRANSFER_ENCODING,
};
use rustls::pki_types::CertificateDer;
use tokio::sync::Semaphore;
use tokio::time::{Instant, timeout, timeout_at};
use tokio_rustls::TlsConnector;
use url::Url;

use crate::canonical::canonicalise;
use crate::client::{Client, Meter, Response};
use crate::guard::{GuardedResolver, Names, Policy};
use crate::head::{Head, may_end_head, parse_head};
use crate::sniff::{self, Kind, MAGIC_BYTES, file_name, is_image};

const KIB: usize = 1024;
const MIB: usize = 1024 * KIB;

/// For pages: HTML first, and images, since a link may lead straight to one.
const ACCEPT_PAGE: &str = "text/html,application/xhtml+xml;q=0.9,image/webp,image/png,image/jpeg,image/gif;q=0.8,*/*;q=0.1";
/// For preview images: only the formats previews keep.
const ACCEPT_IMAGE: &str = "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1";

/// How many times the HTML read so far is parsed to see whether the head has ended, when
/// something like `</head>` arrives. Scripts can be full of such strings; after this many, the
/// fetcher just reads on to the limit, so a hostile page costs a few parses, not one per chunk.
const MAX_HEAD_END_CHECKS: usize = 4;

/// Bytes before a new chunk searched again, so a `</head` split between chunks is still found.
const HEAD_END_OVERLAP: usize = b"</head>".len();

/// CPU time allowed for parsing one page, across every parse of it. A typical head takes
/// microseconds and 1 MiB of ordinary HTML about 30 ms, but a crafted page can take minutes (see
/// [`parse_head`]), so parsing stops here and keeps what it found.
const PARSE_BUDGET: Duration = Duration::from_millis(250);

/// Image URLs tried, at most, when the first ones fail.
const MAX_IMAGE_ATTEMPTS: usize = 3;

/// Time and size limits. Production always uses [`Limits::DEFAULT`]; only the test seam can pass
/// others.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// How long a connection may take to open.
    pub connect_timeout: Duration,
    /// How long a whole preview may take, image included.
    pub total_timeout: Duration,
    /// Redirects followed, at most.
    pub max_redirects: usize,
    /// Requests a whole preview may make, at most: the page's, its redirects, and its images'.
    pub max_requests: usize,
    /// HTML read, at most.
    pub max_html_bytes: usize,
    /// The largest image kept.
    pub max_image_bytes: usize,
    /// Pieces of response bodies a whole preview reads, at most. A body sent a byte at a time
    /// costs CPU time for every piece, however few its bytes.
    pub max_body_frames: usize,
    /// How long a whole preview may wait for responses to start, across all its requests:
    /// connecting, sending each request and receiving its status line and headers. The HTTP
    /// client skips `1xx` responses however many come, so endless `103 Early Hints` would
    /// otherwise cost CPU time for as long as the preview lasts.
    pub headers_timeout: Duration,
    /// Previews fetched at once by a fetcher and its clones. Others wait for a turn until only
    /// `headers_timeout` of their `total_timeout` is left, then fail as [`PreviewError::Busy`].
    pub max_concurrent: usize,
    /// Bytes a whole preview reads from the network, at most: everything taken off its sockets,
    /// TLS, status lines, headers, interim responses and chunk framing included.
    pub max_bytes: usize,
    /// Reads from the network a whole preview makes, at most, counting those that returned
    /// bytes. Each costs a system call and a wakeup, however few bytes it brings. 8,192 reads
    /// average 1 KiB over the 8 MiB budget, less than a TCP segment, so a site that sends whole
    /// segments runs out of bytes before reads.
    pub max_reads: usize,
    /// TLS records a whole preview reads, at most, on its `https` connections. rustls decrypts
    /// every record a read brings, about 150 of the smallest in 4 KiB, and some records cost
    /// more than a decryption (a TLS 1.3 KeyUpdate derives a key), so the reads don't bound
    /// them. 8 MiB takes about 512 records of 16 KiB, or about 6,000 of a TCP segment each.
    pub max_tls_records: usize,
    /// The largest response head (status line and header fields), for each response, interim
    /// ones included, and for chunked trailers.
    pub max_header_bytes: usize,
    /// Header fields a response head, or chunked trailers, may have.
    pub max_headers: usize,
    /// Interim (`1xx`) responses a request may receive before its final response.
    pub max_interim_responses: usize,
}

impl Limits {
    /// The v0.0.4 plan's limits, and Adhara's byte budget.
    pub const DEFAULT: Limits = Limits {
        connect_timeout: Duration::from_secs(3),
        total_timeout: Duration::from_secs(6),
        max_redirects: 5,
        max_requests: 10,
        max_html_bytes: MIB,
        max_image_bytes: 5 * MIB,
        max_body_frames: 16 * 1024,
        headers_timeout: Duration::from_secs(3),
        max_concurrent: 2,
        max_bytes: 8 * MIB,
        max_reads: 8 * 1024,
        max_tls_records: 16 * 1024,
        max_header_bytes: 64 * KIB,
        max_headers: 100,
        max_interim_responses: 8,
    };
}

impl Default for Limits {
    fn default() -> Limits {
        Limits::DEFAULT
    }
}

/// How to build a [`Fetcher`].
#[derive(Clone, Debug, Default)]
pub struct FetchConfig {
    /// Beacon's version, such as `0.0.4`, for the User-Agent:
    /// `Mozilla/5.0 (compatible; BeaconLinkPreview/<version>)`. It may hold only 1–32 ASCII
    /// letters, digits, dots, hyphens and plus signs, so nothing else can ride along in it.
    pub version: String,
    /// Networks to refuse on top of everything [`crate::is_public`] refuses, as an address and a
    /// prefix length (32 for a single IPv4 address). It can only narrow what's allowed, and it
    /// covers IPv6 addresses that deliver to a denied IPv4 address (IPv4-mapped, IPv4-compatible,
    /// NAT64 and 6to4). An IPv4-mapped network, such as `::ffff:203.0.113.7/128`, counts as the
    /// IPv4 network it stands for.
    ///
    /// A link to the server's own public address can reach its router, whose admin page many
    /// routers serve to their own network; the same goes for machines on a network whose IPv6
    /// addresses are public. The server reads this list from `BEACON_LINK_PREVIEW_DENY`, and its
    /// owner should list the server's public IPv4 address and its network's IPv6 prefix there.
    pub deny: Vec<(IpAddr, u8)>,
}

/// Why a [`Fetcher`] couldn't be built.
#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("the version must be 1–32 letters, digits, dots, hyphens or plus signs")]
    InvalidVersion,
    #[error("{0}/{1} isn't a network: prefix lengths go up to 32 for IPv4 and 128 for IPv6")]
    InvalidDeny(IpAddr, u8),
    #[error("couldn't set up the HTTP client: {0}")]
    Client(String),
}

/// Why a link has no preview. The server caches each failure for an hour, except
/// [`PreviewError::Busy`], which says nothing about the link.
#[derive(Debug, thiserror::Error)]
pub enum PreviewError {
    /// Not `http` or `https`, with credentials, or over 2,048 bytes (see [`crate::canonicalise`]).
    #[error(
        "the URL can't have a preview: it must be http or https, without credentials, of at most 2,048 bytes"
    )]
    InvalidUrl,
    #[error("port {0} isn't allowed: previews use ports 80 and 443 only")]
    PortNotAllowed(u16),
    /// The address, or every address the name resolves to, isn't public.
    #[error("the address isn't public")]
    AddressNotAllowed,
    #[error("the host name doesn't resolve")]
    Unresolved,
    #[error("there are too many redirects")]
    TooManyRedirects,
    /// The preview's 10 requests (page, redirects and images together) ran out.
    #[error("the preview needs more requests than it may make")]
    TooManyRequests,
    #[error("the redirects go round in a loop")]
    RedirectLoop,
    #[error("a redirect's Location isn't a URL")]
    BadRedirect,
    /// The connection didn't open in 3 seconds, responses took over 3 seconds in all to start,
    /// or the preview wasn't done in 6.
    #[error("the site took too long")]
    Timeout,
    /// The final response wasn't a success.
    #[error("the site answered with status {0}")]
    Status(u16),
    /// The media type, lowercased.
    #[error("the link is {0}, not HTML or an image")]
    UnsupportedContentType(String),
    /// A link straight to an image of over 5 MiB.
    #[error("the image is over the size limit")]
    ImageTooLarge,
    /// A link straight to something whose bytes aren't a JPEG, PNG, GIF or WebP image.
    #[error("the file isn't a JPEG, PNG, GIF or WebP image")]
    NotAnImage,
    /// The response came in too many pieces: over 8,192 reads from the network or 16,384 TLS
    /// records for the preview, or, for a link straight to an image, over 16,384 pieces of
    /// bodies. A page keeps the metadata that arrived before.
    #[error("the response came in too many small pieces")]
    Fragmented,
    /// The preview read its 8 MiB from the network, everything included. A page keeps the
    /// metadata that arrived before.
    #[error("the site sent more than a link preview may read")]
    TooMuchData,
    /// A response head was over 64 KiB, or had over 100 header fields.
    #[error("the response's headers are too large")]
    HeadersTooLarge,
    /// Over 8 interim (`1xx`) responses came before the final one.
    #[error("the site sent too many interim responses")]
    TooManyInterimResponses,
    /// The response was compressed anyway, though the fetcher asks for no compression and
    /// decompresses nothing: the compression its `Content-Encoding` or `Transfer-Encoding` names,
    /// lowercased. Its body isn't read.
    #[error("the response is encoded as {0}, which link previews don't read")]
    UnsupportedEncoding(String),
    /// The page gave no title, description or usable image.
    #[error("the page has no title, description or image")]
    Empty,
    /// The HTML parser panicked on the page: a bug, logged as an error.
    #[error("the page couldn't be parsed")]
    Unparsable,
    /// Other previews kept the fetcher busy for 3 seconds, after which this one wouldn't have had
    /// time enough to fetch, so nothing was fetched. Don't cache it: the link may have a preview.
    #[error("too many previews are being fetched")]
    Busy,
    /// Connecting, TLS or HTTP failed. The message includes every cause.
    #[error("the request failed: {}", causes(&**.0))]
    Request(Box<dyn Error + Send + Sync>),
}

/// An error and all its causes, for logs that show only `Display`.
fn causes(error: &dyn Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

/// What a link shows. Text fields are cleaned, and shortened to 200, 300 and 80 code points.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PagePreview {
    /// Where the link led, after redirects.
    pub final_url: Url,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site_name: Option<String>,
    pub image: Option<FetchedImage>,
}

/// A preview image, as downloaded.
#[derive(Clone, PartialEq, Eq)]
pub struct FetchedImage {
    /// Where the image came from, after redirects.
    pub url: Url,
    /// At most 5 MiB, starting like a JPEG, PNG, GIF or WebP file. Still untrusted: the media
    /// pipeline decodes it and stores only what it re-encodes.
    pub bytes: Vec<u8>,
}

impl fmt::Debug for FetchedImage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FetchedImage")
            .field("url", &self.url.as_str())
            .field("bytes", &self.bytes.len())
            .finish()
    }
}

/// Fetches link previews, two at a time. Cheap to clone: clones share their settings and take
/// turns with each other.
#[derive(Clone)]
pub struct Fetcher {
    client: Arc<Client>,
    policy: Arc<Policy>,
    limits: Limits,
    /// Turns to fetch a preview: however many previews are asked for, only this many cost CPU
    /// time and bandwidth at once.
    turns: Arc<Semaphore>,
}

impl fmt::Debug for Fetcher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Fetcher")
            .field("limits", &self.limits)
            .finish_non_exhaustive()
    }
}

impl Fetcher {
    /// A fetcher with production's rules, which reach public addresses only.
    pub fn new(config: FetchConfig) -> Result<Fetcher, ConfigError> {
        Fetcher::build(
            &config,
            Policy::production(),
            Names::System,
            Limits::DEFAULT,
            Vec::new(),
        )
    }

    /// `extra_roots` are certificates to trust besides Mozilla's roots: always none, except for
    /// the test seam's.
    pub(crate) fn build(
        config: &FetchConfig,
        policy: Policy,
        names: Names,
        limits: Limits,
        extra_roots: Vec<CertificateDer<'static>>,
    ) -> Result<Fetcher, ConfigError> {
        let user_agent = user_agent(&config.version)?;
        let mut deny = Vec::with_capacity(config.deny.len());
        for &(net, len) in &config.deny {
            if len > if net.is_ipv4() { 32 } else { 128 } {
                return Err(ConfigError::InvalidDeny(net, len));
            }
            deny.push(unmapped(net, len));
        }
        let policy = Arc::new(policy.denying(deny));
        // HTTP/1.1 only, with no proxy (it would connect where the policy can't see), no cookies,
        // no compression, and redirects followed by hand: the client does none of these.
        let client = Client {
            tls: TlsConnector::from(Arc::new(tls_config(extra_roots)?)),
            user_agent: HeaderValue::try_from(user_agent)
                .map_err(|error| ConfigError::Client(error.to_string()))?,
            policy: policy.clone(),
            resolver: GuardedResolver {
                policy: policy.clone(),
                names,
            },
            limits,
        };
        Ok(Fetcher {
            client: Arc::new(client),
            policy,
            limits,
            turns: Arc::new(Semaphore::new(limits.max_concurrent)),
        })
    }

    /// Fetches the preview of `url`: the page's metadata and image, or the image it leads to.
    ///
    /// Everything happens within 6 seconds. A preview waits at most 3 of them for its turn, so it
    /// keeps at least the 3 its responses may take to start, and fails as [`PreviewError::Busy`]
    /// if no turn comes by then. When the page arrives in time but its image doesn't, or the
    /// image fails, the preview comes without one.
    pub async fn preview(&self, url: &Url) -> Result<PagePreview, PreviewError> {
        let deadline = Instant::now() + self.limits.total_timeout;
        // A link that can't have a preview fails at once, without waiting for a turn.
        let canonical = canonicalise(url.as_str()).ok_or(PreviewError::InvalidUrl)?;
        self.policy.check(&canonical)?;
        // Previews asked for faster than they can be fetched fail rather than pile up. A late
        // turn would leave too little time, and a timeout is cached as if the link were at fault.
        let last_chance = deadline
            .checked_sub(self.limits.headers_timeout)
            .unwrap_or_else(Instant::now);
        let _turn = timeout_at(last_chance, self.turns.acquire())
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or(PreviewError::Busy)?;
        let mut budget = Budget {
            requests: self.limits.max_requests,
            frames: self.limits.max_body_frames,
            headers: self.limits.headers_timeout,
            network: Meter::new(&self.limits),
        };
        let page = timeout_at(deadline, self.page(url, &mut budget))
            .await
            .map_err(|_| PreviewError::Timeout)??;
        let (final_url, head) = match page {
            Page::Image(image) => {
                return Ok(PagePreview {
                    // The link's own file name; the one it redirects to may be a CDN's hash.
                    title: file_name(url).or_else(|| file_name(&image.url)),
                    final_url: image.url.clone(),
                    description: None,
                    site_name: None,
                    image: Some(image),
                });
            }
            Page::Html { final_url, head } => (final_url, head),
        };
        let image = self
            .first_image(&head.images, &final_url, deadline, &mut budget)
            .await;
        if head.title.is_none() && head.description.is_none() && image.is_none() {
            return Err(PreviewError::Empty);
        }
        Ok(PagePreview {
            final_url,
            title: head.title,
            description: head.description,
            site_name: head.site_name,
            image,
        })
    }

    async fn page(&self, url: &Url, budget: &mut Budget) -> Result<Page, PreviewError> {
        let (final_url, response) = self.get(url, ACCEPT_PAGE, budget).await?;
        let kind = sniff::kind(
            response
                .headers
                .get(CONTENT_TYPE)
                .map(HeaderValue::as_bytes),
        );
        match kind {
            Kind::Html(charset) => {
                let head = self.read_head(response, charset, budget).await?;
                Ok(Page::Html { final_url, head })
            }
            Kind::MaybeImage => {
                let bytes = self.read_image(response, budget).await?;
                Ok(Page::Image(FetchedImage {
                    url: final_url,
                    bytes,
                }))
            }
            Kind::Other(media_type) => Err(PreviewError::UnsupportedContentType(media_type)),
        }
    }

    /// The first of the page's images that can be fetched before `deadline`. Candidates that
    /// can't be fetched at all are skipped without a request. At most three URLs are tried, each
    /// once, and only while the preview's budget lasts, since each try may follow redirects.
    async fn first_image(
        &self,
        candidates: &[String],
        base: &Url,
        deadline: Instant,
        budget: &mut Budget,
    ) -> Option<FetchedImage> {
        let mut tried: Vec<Url> = Vec::new();
        for candidate in candidates {
            if tried.len() == MAX_IMAGE_ATTEMPTS || budget.is_spent() || Instant::now() >= deadline
            {
                break;
            }
            let Some(url) = self.image_url(candidate, base) else {
                continue;
            };
            if tried.contains(&url) {
                continue;
            }
            if let Ok(Ok(image)) = timeout_at(deadline, self.image(&url, budget)).await {
                return Some(image);
            }
            tried.push(url);
        }
        None
    }

    /// An image URL from the page, resolved against the final URL into a canonical `http(s)` URL
    /// that passes the checks made before connecting.
    fn image_url(&self, candidate: &str, base: &Url) -> Option<Url> {
        let url = canonicalise(base.join(candidate).ok()?.as_str())?;
        self.policy.check(&url).ok().map(|()| url)
    }

    /// A preview image. Its `Content-Type` is ignored: only its bytes count.
    async fn image(&self, url: &Url, budget: &mut Budget) -> Result<FetchedImage, PreviewError> {
        let (final_url, response) = self.get(url, ACCEPT_IMAGE, budget).await?;
        let bytes = self.read_image(response, budget).await?;
        Ok(FetchedImage {
            url: final_url,
            bytes,
        })
    }

    /// Requests `url` and follows redirects by hand, checking every hop as thoroughly as the
    /// first. Returns the final URL and its successful response.
    async fn get(
        &self,
        url: &Url,
        accept: &'static str,
        budget: &mut Budget,
    ) -> Result<(Url, Response), PreviewError> {
        let mut url = canonicalise(url.as_str()).ok_or(PreviewError::InvalidUrl)?;
        let mut visited = vec![url.clone()];
        loop {
            self.policy.check(&url)?;
            budget.take_request()?;
            let started = Instant::now();
            let sent = timeout(
                budget.headers,
                self.client.get(&url, accept, &budget.network),
            )
            .await;
            budget.headers = budget.headers.saturating_sub(started.elapsed());
            let response = sent.map_err(|_| PreviewError::Timeout)??;
            let status = response.status;
            let is_redirect = matches!(
                status,
                StatusCode::MOVED_PERMANENTLY
                    | StatusCode::FOUND
                    | StatusCode::SEE_OTHER
                    | StatusCode::TEMPORARY_REDIRECT
                    | StatusCode::PERMANENT_REDIRECT
            );
            let location = response.headers.get(LOCATION).filter(|_| is_redirect);
            let Some(location) = location else {
                if !status.is_success() {
                    return Err(PreviewError::Status(status.as_u16()));
                }
                if let Some(compression) = compression(&response.headers) {
                    return Err(PreviewError::UnsupportedEncoding(compression));
                }
                return Ok((url, response));
            };
            if visited.len() > self.limits.max_redirects {
                return Err(PreviewError::TooManyRedirects);
            }
            // Some servers send UTF-8 in Location; joining percent-encodes it.
            let next = url
                .join(&String::from_utf8_lossy(location.as_bytes()))
                .map_err(|_| PreviewError::BadRedirect)?;
            let next = canonicalise(next.as_str()).ok_or(PreviewError::InvalidUrl)?;
            if visited.contains(&next) {
                return Err(PreviewError::RedirectLoop);
            }
            visited.push(next.clone());
            url = next;
        }
    }

    /// Reads HTML up to the limit, stopping as soon as the head has ended, the parse budget is
    /// spent, or the preview's pieces run out. A page sent in tiny pieces keeps what came in them.
    async fn read_head(
        &self,
        mut response: Response,
        charset: Option<&'static Encoding>,
        budget: &mut Budget,
    ) -> Result<Head, PreviewError> {
        let limit = self.limits.max_html_bytes;
        let mut bytes = Vec::new();
        let mut checks = 0;
        let mut parse_budget = PARSE_BUDGET;
        while bytes.len() < limit && budget.frames > 0 {
            let chunk = match response.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                // A page cut short, by the site or the budget, still has the metadata that
                // arrived.
                Err(_) if !bytes.is_empty() => break,
                Err(error) => return Err(error),
            };
            budget.frames -= 1;
            let searched_from = bytes.len().saturating_sub(HEAD_END_OVERLAP);
            bytes.extend_from_slice(&chunk[..chunk.len().min(limit - bytes.len())]);
            if checks < MAX_HEAD_END_CHECKS && may_end_head(&bytes[searched_from..]) {
                checks += 1;
                let (returned, head, spent) = parse(bytes, charset, parse_budget).await?;
                parse_budget = parse_budget.saturating_sub(spent);
                if head.ended || parse_budget.is_zero() {
                    return Ok(head);
                }
                bytes = returned;
            }
        }
        Ok(parse(bytes, charset, parse_budget).await?.1)
    }

    /// Reads an image, refusing it as soon as it's too large, its first bytes aren't an image, or
    /// the preview's pieces or bytes run out.
    async fn read_image(
        &self,
        mut response: Response,
        budget: &mut Budget,
    ) -> Result<Vec<u8>, PreviewError> {
        let limit = self.limits.max_image_bytes;
        let declared = response.declared_length().unwrap_or(0);
        if declared > limit as u64 {
            return Err(PreviewError::ImageTooLarge);
        }
        // Don't start on an image the preview can't afford to finish.
        if declared > budget.network.bytes_left() as u64 {
            return Err(PreviewError::TooMuchData);
        }
        let mut bytes = Vec::with_capacity(declared as usize);
        let mut recognised = false;
        while let Some(chunk) = response.chunk().await? {
            budget.frames = budget
                .frames
                .checked_sub(1)
                .ok_or(PreviewError::Fragmented)?;
            if bytes.len() + chunk.len() > limit {
                return Err(PreviewError::ImageTooLarge);
            }
            bytes.extend_from_slice(&chunk);
            if !recognised && bytes.len() >= MAGIC_BYTES {
                if !is_image(&bytes) {
                    return Err(PreviewError::NotAnImage);
                }
                recognised = true;
            }
        }
        if !is_image(&bytes) {
            return Err(PreviewError::NotAnImage);
        }
        Ok(bytes)
    }
}

enum Page {
    Html { final_url: Url, head: Head },
    Image(FetchedImage),
}

/// What a preview may still spend. Bytes alone don't measure its cost: every request, every read
/// and every piece of a body costs CPU time, however small, and so does waiting for headers.
struct Budget {
    /// Requests, redirects included.
    requests: usize,
    /// Pieces of response bodies, as the connection delivers them.
    frames: usize,
    /// Time to wait for responses to start, connecting included.
    headers: Duration,
    /// Bytes, reads and TLS records from the network, across every connection.
    network: Arc<Meter>,
}

impl Budget {
    fn take_request(&mut self) -> Result<(), PreviewError> {
        self.requests = self
            .requests
            .checked_sub(1)
            .ok_or(PreviewError::TooManyRequests)?;
        Ok(())
    }

    fn is_spent(&self) -> bool {
        self.requests == 0 || self.frames == 0 || self.headers.is_zero() || self.network.is_spent()
    }
}

/// Parses the HTML read so far on tokio's blocking pool, within `budget`, so no page can stall
/// the runtime's workers. Hands the buffer back to be read into further, with the time spent.
async fn parse(
    bytes: Vec<u8>,
    charset: Option<&'static Encoding>,
    budget: Duration,
) -> Result<(Vec<u8>, Head, Duration), PreviewError> {
    parse_with(parse_head, bytes, charset, budget).await
}

/// How a page is parsed: [`parse_head`], except in tests.
type Parser = fn(&[u8], Option<&'static Encoding>, std::time::Instant, &AtomicBool) -> Head;

/// [`parse`], with `parser`. The parser is told to stop if this future is dropped.
async fn parse_with(
    parser: Parser,
    bytes: Vec<u8>,
    charset: Option<&'static Encoding>,
    budget: Duration,
) -> Result<(Vec<u8>, Head, Duration), PreviewError> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let _stop_when_dropped = StopWhenDropped(cancelled.clone());
    let parsed = tokio::task::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let head = parser(&bytes, charset, started + budget, &cancelled);
        (bytes, head, started.elapsed())
    });
    match parsed.await {
        Ok(parsed) => Ok(parsed),
        // A bug, but one page shouldn't take down the job that asked for its preview.
        Err(error) if error.is_panic() => {
            let panic = error.into_panic();
            tracing::error!(panic = panic_message(&*panic), "the HTML parser panicked");
            Err(PreviewError::Unparsable)
        }
        // Only a runtime that's shutting down cancels a blocking task.
        Err(_) => Err(PreviewError::Timeout),
    }
}

fn panic_message(panic: &(dyn std::any::Any + Send)) -> &str {
    panic
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| panic.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("no message")
}

/// Tells a parse to stop once the preview that wanted it is dropped, at its time limit, so its
/// blocking thread doesn't go on for nothing.
struct StopWhenDropped(Arc<AtomicBool>);

impl Drop for StopWhenDropped {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// Codings that compress: registered with IANA as content or transfer codings, or used anyway.
const COMPRESSIONS: &[&str] = &[
    "gzip",
    "x-gzip",
    "deflate",
    "br",
    "zstd",
    "compress",
    "x-compress",
    "dcb",
    "dcz",
];

/// The first compression a response names in `Content-Encoding` or `Transfer-Encoding`,
/// lowercased. Previews decompress nothing, so such a body is never read. Other codings, such as
/// the `none` some servers send, are read as they come, as before.
fn compression(headers: &HeaderMap) -> Option<String> {
    let named_in = |name: HeaderName| {
        headers.get_all(name).iter().find_map(|value| {
            String::from_utf8_lossy(value.as_bytes())
                .split(',')
                .map(|coding| coding.trim().to_ascii_lowercase())
                .find(|coding| COMPRESSIONS.contains(&coding.as_str()))
        })
    };
    named_in(CONTENT_ENCODING).or_else(|| named_in(TRANSFER_ENCODING))
}

/// An IPv4-mapped network, such as `::ffff:203.0.113.7/128`, as the IPv4 network it stands for,
/// `203.0.113.7/32`: the deny list then refuses the IPv4 address however it's written, as it
/// does for networks listed as IPv4.
fn unmapped(net: IpAddr, len: u8) -> (IpAddr, u8) {
    match net {
        IpAddr::V6(v6) if len >= 96 => match v6.to_ipv4_mapped() {
            Some(v4) => (IpAddr::V4(v4), len - 96),
            None => (net, len),
        },
        _ => (net, len),
    }
}

fn user_agent(version: &str) -> Result<String, ConfigError> {
    let allowed = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+');
    if !(1..=32).contains(&version.len()) || !version.bytes().all(allowed) {
        return Err(ConfigError::InvalidVersion);
    }
    Ok(format!(
        "Mozilla/5.0 (compatible; BeaconLinkPreview/{version})"
    ))
}

/// rustls with ring and Mozilla's roots, as sqlx uses, and HTTP/1.1 only.
fn tls_config(
    extra_roots: Vec<CertificateDer<'static>>,
) -> Result<rustls::ClientConfig, ConfigError> {
    #[expect(
        deprecated,
        reason = "rustls 0.23.48 deprecated ring's provider for lacking post-quantum key exchange, \
                  but the workspace keeps ring, as sqlx does, so aws-lc-sys and its CMake build \
                  stay out of the cross-compiled musl image; these fetches are of public pages"
    )]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots =
        rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    for root in extra_roots {
        roots
            .add(root)
            .map_err(|error| ConfigError::Client(error.to_string()))?;
    }
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| ConfigError::Client(error.to_string()))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn parsing_off_the_runtime_hands_back_the_buffer_and_the_time_spent() {
        let mut bytes = br#"<head><meta property="og:title" content="Far away">"#.to_vec();
        bytes.resize(256 * 1024, b' ');
        let expected = parse_head(
            &bytes,
            None,
            std::time::Instant::now() + Duration::from_secs(60),
            &AtomicBool::new(false),
        );

        let (returned, head, spent) = parse(bytes.clone(), None, PARSE_BUDGET).await.unwrap();

        assert_eq!(returned, bytes);
        assert_eq!(head.title.as_deref(), Some("Far away"));
        assert_eq!(head, expected);
        assert!(spent < PARSE_BUDGET);
    }

    static TOLD_TO_STOP: AtomicBool = AtomicBool::new(false);

    /// Parses nothing until told to stop, for 10 seconds at most.
    fn waits_to_be_stopped(
        _: &[u8],
        _: Option<&'static Encoding>,
        _: std::time::Instant,
        cancelled: &AtomicBool,
    ) -> Head {
        let started = std::time::Instant::now();
        while !cancelled.load(Ordering::Relaxed) && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(1));
        }
        TOLD_TO_STOP.store(cancelled.load(Ordering::Relaxed), Ordering::Relaxed);
        Head::default()
    }

    fn panics(
        _: &[u8],
        _: Option<&'static Encoding>,
        _: std::time::Instant,
        _: &AtomicBool,
    ) -> Head {
        panic!("a bug in the parser");
    }

    #[tokio::test]
    async fn a_parser_panic_is_an_error() {
        let parsed = parse_with(panics, b"<title>A bug</title>".to_vec(), None, PARSE_BUDGET).await;
        let error = parsed.err().unwrap();
        assert!(matches!(error, PreviewError::Unparsable), "{error:?}");
    }

    #[tokio::test]
    async fn dropping_a_parse_tells_the_parser_to_stop() {
        let parse = parse_with(waits_to_be_stopped, Vec::new(), None, PARSE_BUDGET);
        assert!(
            tokio::time::timeout(Duration::from_millis(50), parse)
                .await
                .is_err()
        );
        for _ in 0..200 {
            if TOLD_TO_STOP.load(Ordering::Relaxed) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the parser wasn't told to stop");
    }
}
