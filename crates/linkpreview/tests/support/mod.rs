//! A raw HTTP/1.1 server on 127.0.0.1 for the fetcher tests, over plain TCP or TLS. Responses are
//! written by hand, so a test can send anything, including bodies that never end, heads that never
//! end and servers that never answer.

#![allow(dead_code, reason = "each test file uses some of the replies")]

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls;
use url::Url;

/// A request the server received.
#[derive(Clone, Debug)]
pub struct Request {
    pub path: String,
    /// Header names lowercased, in the order received.
    pub headers: Vec<(String, String)>,
    /// The server's own address, for absolute redirects back to it.
    pub local: SocketAddr,
    /// The server name the client asked for in its TLS handshake (SNI), if it sent one.
    pub sni: Option<String>,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

pub enum Reply {
    /// A whole response, with `Content-Length`.
    Full {
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    },
    /// `prefix`, then chunks of filler until the client goes away.
    Endless {
        content_type: String,
        prefix: Vec<u8>,
    },
    /// `prefix`, then chunks of one byte, each written on its own, until the client goes away:
    /// the most pieces for the fewest bytes.
    Drip {
        content_type: String,
        prefix: Vec<u8>,
    },
    /// `103 Early Hints` responses, one after another, until the client goes away.
    EarlyHints,
    /// `hints` `103 Early Hints` responses, each after `pause`, then `then`.
    Interim {
        hints: usize,
        pause: Duration,
        then: Box<Reply>,
    },
    /// Exactly these bytes, then the connection closes.
    Raw(Vec<u8>),
    /// A status line, then header fields until the client goes away.
    EndlessHeaders,
    /// A status line, then header bytes written one at a time, each on its own, until the client
    /// goes away.
    HeaderDrip,
    /// A status line, then a header byte every `every`, for a minute.
    SlowHeaders { every: Duration },
    /// Over TLS 1.3 only: a head without a length and `prefix`, then body bytes one at a time, each
    /// after `key_updates` KeyUpdate messages, in bulk, until the client goes away. Each update is
    /// a TLS record of 27 bytes that makes the client derive a key.
    KeyUpdates {
        content_type: String,
        prefix: Vec<u8>,
        key_updates: usize,
    },
    /// A chunked body: `prefix`, then `chunks` chunks of one byte, written in bulk.
    TinyChunks {
        content_type: String,
        prefix: Vec<u8>,
        chunks: usize,
    },
    /// Another reply, after a pause.
    After(Duration, Box<Reply>),
    /// The headers and `prefix`, then nothing more for a minute.
    Stall {
        content_type: String,
        prefix: Vec<u8>,
    },
    /// No answer at all for a minute.
    Hang,
}

impl Reply {
    pub fn ok(content_type: &str, body: impl Into<Vec<u8>>) -> Reply {
        Reply::Full {
            status: 200,
            headers: vec![("Content-Type".into(), content_type.into())],
            body: body.into(),
        }
    }

    pub fn html(body: &str) -> Reply {
        Reply::ok("text/html; charset=utf-8", body)
    }

    pub fn redirect(location: &str) -> Reply {
        Reply::Full {
            status: 302,
            headers: vec![("Location".into(), location.into())],
            body: Vec::new(),
        }
    }

    pub fn status(status: u16) -> Reply {
        Reply::Full {
            status,
            headers: vec![("Content-Type".into(), "text/html".into())],
            body: b"<title>Error page</title>".to_vec(),
        }
    }

    /// A body without a `Content-Type` header.
    pub fn untyped(body: impl Into<Vec<u8>>) -> Reply {
        Reply::Full {
            status: 200,
            headers: Vec::new(),
            body: body.into(),
        }
    }

    /// A 200 response with extra header fields.
    pub fn with_headers(
        content_type: &str,
        headers: &[(&str, &str)],
        body: impl Into<Vec<u8>>,
    ) -> Reply {
        let mut all = vec![("Content-Type".to_owned(), content_type.to_owned())];
        all.extend(
            headers
                .iter()
                .map(|&(name, value)| (name.to_owned(), value.to_owned())),
        );
        Reply::Full {
            status: 200,
            headers: all,
            body: body.into(),
        }
    }
}

pub struct Server {
    pub addr: SocketAddr,
    requests: Arc<Mutex<Vec<Request>>>,
    /// Body bytes sent by `Reply::Endless` and `Reply::Drip` replies after their prefix, and
    /// every byte sent by `Reply::EarlyHints` replies.
    pub endless_bytes: Arc<AtomicUsize>,
    /// Dropped with the server, which stops it accepting connections.
    _stop: oneshot::Sender<()>,
}

type Handler = Arc<dyn Fn(&Request) -> Reply + Send + Sync>;

impl Server {
    /// A server on the test's own runtime.
    pub async fn start(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (server, accepting) = Server::new(listener, Arc::new(handler), None);
        tokio::spawn(accepting);
        server
    }

    /// A server that speaks TLS, with the certificate in `tls/` (for `site.test` and 127.0.0.1,
    /// signed by the test CA, [`test_ca`]).
    pub async fn start_tls(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (server, accepting) = Server::new(listener, Arc::new(handler), Some(tls_acceptor()));
        tokio::spawn(accepting);
        server
    }

    /// A server on a thread and runtime of its own, so it sends as fast as it can while the test
    /// measures the CPU time of its own thread. Dropping the server ends its runtime, and every
    /// connection with it.
    pub fn start_on_own_thread(
        handler: impl Fn(&Request) -> Reply + Send + Sync + 'static,
    ) -> Server {
        Server::on_own_thread(Arc::new(handler), None)
    }

    /// A TLS server, as [`Server::start_tls`], on a thread and runtime of its own, as
    /// [`Server::start_on_own_thread`].
    pub fn start_tls_on_own_thread(
        handler: impl Fn(&Request) -> Reply + Send + Sync + 'static,
    ) -> Server {
        Server::on_own_thread(Arc::new(handler), Some(tls_acceptor()))
    }

    fn on_own_thread(handler: Handler, tls: Option<TlsAcceptor>) -> Server {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let (ready, started) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let listener = runtime.block_on(async { TcpListener::from_std(listener).unwrap() });
            let (server, accepting) = Server::new(listener, handler, tls);
            ready.send(server).unwrap();
            runtime.block_on(accepting);
        });
        started.recv().unwrap()
    }

    /// The server, and the future that accepts its connections until the server is dropped.
    fn new(
        listener: TcpListener,
        handler: Handler,
        tls: Option<TlsAcceptor>,
    ) -> (Server, impl Future<Output = ()>) {
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let endless_bytes = Arc::new(AtomicUsize::new(0));
        let (stop, stopped) = oneshot::channel();
        let accepting = {
            let requests = requests.clone();
            let endless_bytes = endless_bytes.clone();
            async move {
                let accept = async {
                    while let Ok((stream, _)) = listener.accept().await {
                        // Each write leaves as a packet of its own, for the drips.
                        let _ = stream.set_nodelay(true);
                        let (handler, requests, endless_bytes) =
                            (handler.clone(), requests.clone(), endless_bytes.clone());
                        let tls = tls.clone();
                        tokio::spawn(async move {
                            match tls {
                                None => {
                                    serve(stream, addr, None, handler, requests, endless_bytes)
                                        .await
                                }
                                Some(tls) => {
                                    let Ok(stream) = tls.accept(stream).await else {
                                        return;
                                    };
                                    let sni = stream.get_ref().1.server_name().map(str::to_owned);
                                    serve(stream, addr, sni, handler, requests, endless_bytes)
                                        .await;
                                }
                            }
                        });
                    }
                };
                tokio::select! {
                    () = accept => {}
                    _ = stopped => {}
                }
            }
        };
        let server = Server {
            addr,
            requests,
            endless_bytes,
            _stop: stop,
        };
        (server, accepting)
    }

    pub fn url(&self, path: &str) -> Url {
        Url::parse(&format!("http://{}{path}", self.addr)).unwrap()
    }

    /// `https://<host>:<port><path>`, for a TLS server.
    pub fn https(&self, host: &str, path: &str) -> Url {
        Url::parse(&format!("https://{host}:{}{path}", self.addr.port())).unwrap()
    }

    pub fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    pub fn paths(&self) -> Vec<String> {
        self.requests()
            .into_iter()
            .map(|request| request.path)
            .collect()
    }
}

/// The server's side of a test connection: plain TCP or TLS.
trait Stream: AsyncRead + AsyncWrite + Send + Unpin {
    /// The TLS connection under the stream, to drive by hand; `None` over plain TCP.
    fn tls(&mut self) -> Option<&mut rustls::ServerConnection> {
        None
    }
}

impl Stream for TcpStream {}

impl Stream for tokio_rustls::server::TlsStream<TcpStream> {
    fn tls(&mut self) -> Option<&mut rustls::ServerConnection> {
        Some(self.get_mut().1)
    }
}

async fn serve(
    mut stream: impl Stream,
    local: SocketAddr,
    sni: Option<String>,
    handler: Handler,
    requests: Arc<Mutex<Vec<Request>>>,
    endless_bytes: Arc<AtomicUsize>,
) {
    let Some(request) = read_request(&mut stream, local, sni).await else {
        return;
    };
    requests.lock().unwrap().push(request.clone());
    respond(&mut stream, handler(&request), &endless_bytes).await;
}

async fn respond(stream: &mut impl Stream, reply: Reply, endless_bytes: &AtomicUsize) {
    match reply {
        Reply::Full {
            status,
            headers,
            body,
        } => {
            let mut head = format!(
                "HTTP/1.1 {status} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                reason(status),
                body.len()
            );
            for (name, value) in headers {
                head.push_str(&format!("{name}: {value}\r\n"));
            }
            head.push_str("\r\n");
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(&body).await;
            let _ = stream.shutdown().await;
        }
        Reply::Endless {
            content_type,
            prefix,
        } => {
            if write_chunked_head(stream, &content_type, &prefix)
                .await
                .is_err()
            {
                return;
            }
            let filler = vec![b'x'; 16 * 1024];
            while write_chunk(stream, &filler).await.is_ok() {
                endless_bytes.fetch_add(filler.len(), Ordering::Relaxed);
            }
        }
        Reply::Drip {
            content_type,
            prefix,
        } => {
            if write_chunked_head(stream, &content_type, &prefix)
                .await
                .is_err()
            {
                return;
            }
            while stream.write_all(b"1\r\n \r\n").await.is_ok() {
                endless_bytes.fetch_add(1, Ordering::Relaxed);
            }
        }
        Reply::EarlyHints => {
            let hints = b"HTTP/1.1 103 Early Hints\r\n\r\n".repeat(1024);
            while stream.write_all(&hints).await.is_ok() {
                endless_bytes.fetch_add(hints.len(), Ordering::Relaxed);
            }
        }
        Reply::Interim { hints, pause, then } => {
            for _ in 0..hints {
                tokio::time::sleep(pause).await;
                if stream
                    .write_all(
                        b"HTTP/1.1 103 Early Hints\r\nLink: </style.css>; rel=preload\r\n\r\n",
                    )
                    .await
                    .is_err()
                {
                    return;
                }
            }
            Box::pin(respond(stream, *then, endless_bytes)).await;
        }
        Reply::Raw(bytes) => {
            let _ = stream.write_all(&bytes).await;
            let _ = stream.shutdown().await;
        }
        Reply::EndlessHeaders => {
            if stream.write_all(b"HTTP/1.1 200 OK\r\n").await.is_err() {
                return;
            }
            let fields: Vec<u8> = (0..256)
                .flat_map(|n| format!("X-Filler-{n}: {}\r\n", "x".repeat(40)).into_bytes())
                .collect();
            while stream.write_all(&fields).await.is_ok() {
                endless_bytes.fetch_add(fields.len(), Ordering::Relaxed);
            }
        }
        Reply::HeaderDrip => {
            if stream
                .write_all(b"HTTP/1.1 200 OK\r\nX-Drip: ")
                .await
                .is_err()
            {
                return;
            }
            while stream.write_all(b"x").await.is_ok() && stream.flush().await.is_ok() {
                endless_bytes.fetch_add(1, Ordering::Relaxed);
            }
        }
        Reply::SlowHeaders { every } => {
            if stream
                .write_all(b"HTTP/1.1 200 OK\r\nX-Slow: ")
                .await
                .is_err()
            {
                return;
            }
            let started = tokio::time::Instant::now();
            while started.elapsed() < Duration::from_secs(60) {
                tokio::time::sleep(every).await;
                if stream.write_all(b"x").await.is_err() || stream.flush().await.is_err() {
                    return;
                }
                endless_bytes.fetch_add(1, Ordering::Relaxed);
            }
        }
        Reply::KeyUpdates {
            content_type,
            prefix,
            key_updates,
        } => {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nConnection: close\r\n\r\n"
            );
            if stream.write_all(head.as_bytes()).await.is_err()
                || stream.write_all(&prefix).await.is_err()
            {
                return;
            }
            // Updates and bytes are queued in the TLS connection and go out in bulk, so the client
            // finds many records in each read.
            loop {
                let Some(tls) = stream.tls() else {
                    return;
                };
                for _ in 0..32 {
                    for _ in 0..key_updates {
                        if tls.refresh_traffic_keys().is_err() {
                            return;
                        }
                    }
                    if std::io::Write::write_all(&mut tls.writer(), b" ").is_err() {
                        return;
                    }
                }
                if stream.flush().await.is_err() {
                    return;
                }
                endless_bytes.fetch_add(32, Ordering::Relaxed);
            }
        }
        Reply::TinyChunks {
            content_type,
            prefix,
            chunks,
        } => {
            if write_chunked_head(stream, &content_type, &prefix)
                .await
                .is_err()
            {
                return;
            }
            let bulk = b"1\r\n \r\n".repeat(10_000);
            let mut left = chunks;
            while left > 0 {
                let now = left.min(10_000);
                if stream.write_all(&bulk[..now * 6]).await.is_err() {
                    return;
                }
                endless_bytes.fetch_add(now, Ordering::Relaxed);
                left -= now;
            }
            let _ = stream.write_all(b"0\r\n\r\n").await;
            let _ = stream.shutdown().await;
        }
        Reply::After(pause, reply) => {
            tokio::time::sleep(pause).await;
            Box::pin(respond(stream, *reply, endless_bytes)).await;
        }
        Reply::Stall {
            content_type,
            prefix,
        } => {
            let _ = write_chunked_head(stream, &content_type, &prefix).await;
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
        Reply::Hang => tokio::time::sleep(Duration::from_secs(60)).await,
    }
}

async fn read_request(
    stream: &mut impl Stream,
    local: SocketAddr,
    sni: Option<String>,
) -> Option<Request> {
    let mut buffer = Vec::new();
    let mut chunk = [0; 4096];
    while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 || buffer.len() > 64 * 1024 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    let text = String::from_utf8_lossy(&buffer);
    let mut lines = text.split("\r\n");
    let path = lines.next()?.split(' ').nth(1)?.to_owned();
    let headers = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned()))
        .collect();
    Some(Request {
        path,
        headers,
        local,
        sni,
    })
}

async fn write_chunked_head(
    stream: &mut impl Stream,
    content_type: &str,
    prefix: &[u8],
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await?;
    write_chunk(stream, prefix).await
}

async fn write_chunk(stream: &mut impl Stream, data: &[u8]) -> std::io::Result<()> {
    stream
        .write_all(format!("{:x}\r\n", data.len()).as_bytes())
        .await?;
    stream.write_all(data).await?;
    stream.write_all(b"\r\n").await?;
    stream.flush().await
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        301 => "Moved Permanently",
        302 => "Found",
        404 => "Not Found",
        500 => "Internal Server Error",
        _ => "Whatever",
    }
}

/// The first bytes of each accepted image format, padded to `size` bytes.
pub fn png(size: usize) -> Vec<u8> {
    padded(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR", size)
}

pub fn jpeg(size: usize) -> Vec<u8> {
    padded(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01", size)
}

pub fn gif(size: usize) -> Vec<u8> {
    padded(b"GIF89a\x01\x00\x01\x00\x80\x00\x00", size)
}

pub fn webp(size: usize) -> Vec<u8> {
    padded(b"RIFF\x24\x00\x00\x00WEBPVP8 ", size)
}

/// The test CA's certificate, which signed the TLS server's.
pub fn test_ca() -> Vec<u8> {
    include_bytes!("tls/ca.der").to_vec()
}

fn tls_acceptor() -> TlsAcceptor {
    let certificates = vec![
        rustls::pki_types::CertificateDer::from(include_bytes!("tls/server.der").to_vec()),
        rustls::pki_types::CertificateDer::from(test_ca()),
    ];
    let key = rustls::pki_types::PrivateKeyDer::Pkcs8(
        include_bytes!("tls/server.key.der").to_vec().into(),
    );
    #[expect(deprecated, reason = "the workspace keeps ring, as the fetcher does")]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(certificates, key)
        .unwrap();
    TlsAcceptor::from(Arc::new(config))
}

fn padded(magic: &[u8], size: usize) -> Vec<u8> {
    let mut bytes = magic.to_vec();
    bytes.resize(size.max(magic.len()), 0);
    bytes
}
