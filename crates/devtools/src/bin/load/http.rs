//! A virtual person's HTTP client: HTTP/1.1 keep-alive connections to the server, a few at a
//! time as a browser opens them, with the person's bearer token and address on every request.
//! Each request's latency is from sending it to reading the last byte of its body.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::client::conn::http1::{self, SendRequest};
use hyper::header::{AUTHORIZATION, CONTENT_TYPE, HOST, HeaderValue, USER_AGENT};
use hyper::{Method, Request};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use tokio::net::TcpStream;

use crate::metrics::Metrics;

/// What every request from the tool says it is, so the sessions it makes can be found again.
pub const AGENT: &str = "beacon-load";
/// Longest a request may take before it counts as a transport error.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// Set when the run is interrupted: from then on no virtual person sends anything, so nothing
/// new (a session from a sign-in, say) lands after the tool has put the database back.
static STOPPING: AtomicBool = AtomicBool::new(false);

/// Stops every client from sending requests, and sockets from reopening, for good.
pub fn stop_everyone() {
    STOPPING.store(true, Ordering::SeqCst);
}

/// Whether [`stop_everyone`] has been called.
pub fn stopping() -> bool {
    STOPPING.load(Ordering::SeqCst)
}

/// Where the server is.
#[derive(Debug, Clone)]
pub struct Target {
    pub addr: SocketAddr,
    /// `host:port`, for `Host` headers and WebSocket URLs.
    pub authority: String,
}

impl Target {
    /// Parses `http://host:port` (plain HTTP only; the tool doesn't speak TLS). Only this machine
    /// unless `allow_remote`: the tool drives whatever server the URL names, with sessions it
    /// made in the database it was given.
    pub async fn parse(base: &str, allow_remote: bool) -> anyhow::Result<Self> {
        let url = url::Url::parse(base).with_context(|| format!("{base:?} isn't a URL"))?;
        if url.scheme() != "http" {
            bail!("the load test speaks plain HTTP only: use http://host:port");
        }
        let host = url.host_str().context("the URL has no host")?.to_owned();
        let port = url.port_or_known_default().unwrap_or(80);
        let addr = tokio::net::lookup_host((host.as_str(), port))
            .await?
            .next()
            .with_context(|| format!("{host} doesn't resolve"))?;
        if !allow_remote && !addr.ip().is_loopback() {
            bail!(
                "{base} isn't on this machine ({}): the load test drives local servers unless \
                 --allow-remote says otherwise",
                addr.ip()
            );
        }
        Ok(Self {
            addr,
            authority: format!("{host}:{port}"),
        })
    }
}

/// An answer.
#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub body: Bytes,
}

impl Reply {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// The body as JSON, when it's a success with a JSON body.
    pub fn json(&self) -> Option<Value> {
        if self.ok() {
            serde_json::from_slice(&self.body).ok()
        } else {
            None
        }
    }
}

/// A virtual person's client. Cheap to clone: clones share connections.
#[derive(Clone)]
pub struct Http {
    inner: Arc<Inner>,
}

struct Inner {
    target: Arc<Target>,
    authorization: Mutex<Option<HeaderValue>>,
    forwarded_for: HeaderValue,
    idle: Mutex<Vec<SendRequest<Full<Bytes>>>>,
    metrics: Arc<Metrics>,
}

impl Http {
    /// A client for someone at `address` (sent as `X-Forwarded-For`), with `token` if they have
    /// a session already.
    pub fn new(
        target: Arc<Target>,
        metrics: Arc<Metrics>,
        address: &str,
        token: Option<&str>,
    ) -> Self {
        let http = Self {
            inner: Arc::new(Inner {
                target,
                authorization: Mutex::new(None),
                forwarded_for: HeaderValue::from_str(address).expect("an IP address"),
                idle: Mutex::new(Vec::new()),
                metrics,
            }),
        };
        if let Some(token) = token {
            http.set_token(token);
        }
        http
    }

    pub fn set_token(&self, token: &str) {
        let value = HeaderValue::from_str(&format!("Bearer {token}")).expect("a token is ASCII");
        *self.inner.authorization.lock().expect("token lock") = Some(value);
    }

    pub async fn get(&self, label: &'static str, path: &str) -> Option<Reply> {
        self.send(label, Method::GET, path, None).await
    }

    pub async fn post(&self, label: &'static str, path: &str, body: &Value) -> Option<Reply> {
        self.send(label, Method::POST, path, Some(body)).await
    }

    pub async fn put(&self, label: &'static str, path: &str, body: &Value) -> Option<Reply> {
        self.send(label, Method::PUT, path, Some(body)).await
    }

    /// Sends a request to `/api/v1{path}`, recording it under `label`. `None` when it failed
    /// without an answer (recorded too).
    pub async fn send(
        &self,
        label: &'static str,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Option<Reply> {
        if stopping() {
            return None;
        }
        let metrics = &self.inner.metrics;
        // A kept-alive connection the server has closed fails at once; a browser would retry on a
        // fresh one, and so does this, once.
        for attempt in 0..2 {
            let (mut sender, reused) = match self.connection().await {
                Ok(found) => found,
                Err(error) => {
                    metrics.failed(label, &format!("connect: {error}"));
                    return None;
                }
            };
            let request = self.request(method.clone(), path, body);
            let started = Instant::now();
            let outcome = tokio::time::timeout(REQUEST_TIMEOUT, async {
                let response = sender.send_request(request).await?;
                let status = response.status().as_u16();
                let body = response.into_body().collect().await?.to_bytes();
                Ok::<_, hyper::Error>((status, body))
            })
            .await;
            let elapsed = started.elapsed();
            match outcome {
                Ok(Ok((status, body))) => {
                    metrics.answered(label, elapsed, status);
                    if !sender.is_closed() {
                        self.inner.idle.lock().expect("idle lock").push(sender);
                    }
                    return Some(Reply { status, body });
                }
                Ok(Err(error)) if reused && attempt == 0 && error.is_canceled() => continue,
                Ok(Err(error)) => {
                    metrics.failed(label, &describe(&error));
                    return None;
                }
                Err(_) => {
                    metrics.failed(label, "timeout");
                    return None;
                }
            }
        }
        metrics.failed(label, "connection closed twice");
        None
    }

    fn request(&self, method: Method, path: &str, body: Option<&Value>) -> Request<Full<Bytes>> {
        let mut builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"))
            .header(HOST, self.inner.target.authority.as_str())
            .header(USER_AGENT, AGENT)
            .header("x-forwarded-for", self.inner.forwarded_for.clone());
        if let Some(authorization) = self.inner.authorization.lock().expect("token lock").clone() {
            builder = builder.header(AUTHORIZATION, authorization);
        }
        let body = match body {
            Some(json) => {
                builder = builder.header(CONTENT_TYPE, "application/json");
                Full::new(Bytes::from(json.to_string()))
            }
            None => Full::new(Bytes::new()),
        };
        builder.body(body).expect("a well-formed request")
    }

    /// An idle connection that's still open, or a new one; and whether it was reused.
    async fn connection(&self) -> anyhow::Result<(SendRequest<Full<Bytes>>, bool)> {
        loop {
            let idle = self.inner.idle.lock().expect("idle lock").pop();
            let Some(mut sender) = idle else { break };
            if sender.ready().await.is_ok() {
                return Ok((sender, true));
            }
        }
        let stream = tokio::time::timeout(
            Duration::from_secs(10),
            TcpStream::connect(self.inner.target.addr),
        )
        .await
        .context("timed out")??;
        stream.set_nodelay(true)?;
        let (sender, connection) = http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(async move {
            // Ignored: a connection ending is noticed by the next request on it.
            let _ = connection.await;
        });
        Ok((sender, false))
    }
}

fn describe(error: &hyper::Error) -> String {
    if error.is_incomplete_message() {
        "connection closed mid-response".to_owned()
    } else if error.is_canceled() {
        "connection closed".to_owned()
    } else {
        error.to_string()
    }
}
