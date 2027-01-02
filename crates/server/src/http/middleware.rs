//! Middleware applied to every request, outermost first: HSTS over HTTPS, request IDs, tracing,
//! security headers, panic recovery, compression and a timeout.

use std::any::Any;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::{MatchedPath, State};
use axum::http::{HeaderName, HeaderValue, Request, Response, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::IntoResponse;
use tower::ServiceBuilder;
use tower_http::catch_panic::CatchPanicLayer;
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::compression::{CompressionLayer, CompressionLevel};
use tower_http::request_id::{
    MakeRequestId, PropagateRequestIdLayer, RequestId, SetRequestIdLayer,
};
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::{OnResponse, TraceLayer};
use tracing::Span;
use uuid::Uuid;

use super::RequestMeta;
use super::problem::Problem;
use crate::AppState;

/// How long a handler may take to start its response. WebSocket upgrades answer at once, so
/// long-lived sockets aren't affected. Uploads have longer: see [`upload_timeout`].
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Where files are uploaded.
const UPLOAD_PATH: &str = "/api/v1/uploads";
/// Cheap enough for on-the-fly compression; brotli's default level (11) is far too slow.
const COMPRESSION_LEVEL: CompressionLevel = CompressionLevel::Precise(4);
/// Longest request ID accepted from a client or reverse proxy.
const MAX_REQUEST_ID_LEN: usize = 128;
/// Same-origin everything: the web app loads no third-party code, fonts or styles, and this
/// policy is the backstop if a dependency tries (S2's Adobe font loader is stubbed out at build
/// time; see docs/research/spectrum-implementation.md). Inline styles stay allowed for React
/// Spectrum.
const WEB_CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self'; \
    style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; \
    connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; \
    frame-ancestors 'none'";
/// API responses are data, never pages: opened in a tab, they may load and run nothing. Media
/// sets a stricter policy of its own (a sandbox).
const API_CONTENT_SECURITY_POLICY: &str = "default-src 'none'; frame-ancestors 'none'";
/// What other sites learn of the page a link or request came from: its origin only, and nothing
/// from an HTTPS page to an HTTP address. Same-origin requests send the whole address.
const REFERRER_POLICY: &str = "strict-origin-when-cross-origin";
/// Pages whose address holds a secret: invite and password reset links. The web app's routes
/// ignore case, so these are matched without it.
const SECRET_PAGES: [&str; 2] = ["/invite/", "/reset/"];
/// Browser features Beacon never uses, turned off for its pages and anything they embed.
const PERMISSIONS_POLICY: &str = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), \
    serial=(), hid=(), midi=(), bluetooth=(), display-capture=()";
/// Probes log at debug level, so container health checks don't flood the logs.
const PROBE_ROUTES: [&str; 2] = ["/api/health", "/api/ready"];

/// Wraps every route of `router`, fallbacks included, in the middleware stack.
pub(super) fn wrap<S: Clone + Send + Sync + 'static>(router: Router<S>) -> Router<S> {
    router.layer(
        ServiceBuilder::new()
            .map_request(drop_unusable_request_id)
            .layer(SetRequestIdLayer::x_request_id(MakeRequestUuidV7))
            .layer(
                TraceLayer::new_for_http()
                    .make_span_with(request_span)
                    .on_response(LogResponse)
                    // LogResponse covers server errors; the default would add an ERROR for every
                    // 5xx, failing probes included.
                    .on_failure(()),
            )
            .layer(PropagateRequestIdLayer::x_request_id())
            .layer(security_header(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
            .layer(middleware::from_fn(referrer_policy))
            .layer(security_header(header::X_FRAME_OPTIONS, "DENY"))
            .layer(middleware::from_fn(content_security_policy))
            .layer(security_header(
                HeaderName::from_static("permissions-policy"),
                PERMISSIONS_POLICY,
            ))
            // No window Beacon opens, or that opens Beacon, gets a handle on the other.
            .layer(security_header(
                HeaderName::from_static("cross-origin-opener-policy"),
                "same-origin",
            ))
            // Other sites can't embed Beacon's responses (images, scripts, JSON).
            .layer(security_header(
                HeaderName::from_static("cross-origin-resource-policy"),
                "same-origin",
            ))
            .layer(CatchPanicLayer::custom(panic_response))
            .layer(
                CompressionLayer::new()
                    .quality(COMPRESSION_LEVEL)
                    // Fonts (woff2) are compressed already. Media is served as stored, so its
                    // ranges and ETags describe the bytes sent.
                    .compress_when(
                        DefaultPredicate::new()
                            .and(NotForContentType::const_new("font/"))
                            .and(not_served_by_range),
                    ),
            )
            .layer(middleware::from_fn(time_out_slow_requests)),
    )
}

/// Whether a response isn't one that can be fetched by range (media): those are never compressed.
fn not_served_by_range(
    _: StatusCode,
    _: axum::http::Version,
    headers: &axum::http::HeaderMap,
    _: &axum::http::Extensions,
) -> bool {
    !headers.contains_key(header::ACCEPT_RANGES)
}

/// Adds a security header to every response that doesn't set its own.
fn security_header(name: HeaderName, value: &'static str) -> SetResponseHeaderLayer<HeaderValue> {
    SetResponseHeaderLayer::if_not_present(name, HeaderValue::from_static(value))
}

/// Whether `path` is under the JSON API.
fn is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

/// The web app's content security policy on its pages and files, the API's on API responses,
/// unless the response has one of its own.
async fn content_security_policy(request: Request<Body>, next: Next) -> Response<Body> {
    let policy = if is_api(request.uri().path()) {
        API_CONTENT_SECURITY_POLICY
    } else {
        WEB_CONTENT_SECURITY_POLICY
    };
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static(policy));
    response
}

/// `Referrer-Policy` on every response that doesn't set its own: [`REFERRER_POLICY`], or
/// `no-referrer` for the pages of invite and reset links. Their token is in the path, and under
/// the usual policy every request the page makes (its scripts and fonts, the session check, the
/// link's preview) would carry that address in `Referer`, which reverse proxies' usual log
/// formats record. Set by path, since one `index.html` serves every page. `no-referrer` keeps the
/// `Origin` the origin check needs: browsers null it only for requests that aren't in CORS mode
/// (form posts), and the web app's are `fetch` calls, which are.
async fn referrer_policy(request: Request<Body>, next: Next) -> Response<Body> {
    let policy = if is_secret_page(request.uri().path()) {
        "no-referrer"
    } else {
        REFERRER_POLICY
    };
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .entry(header::REFERRER_POLICY)
        .or_insert(HeaderValue::from_static(policy));
    response
}

/// Whether `path` is the page of an invite or reset link ([`SECRET_PAGES`]).
fn is_secret_page(path: &str) -> bool {
    SECRET_PAGES.iter().any(|prefix| {
        path.get(..prefix.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
    })
}

/// Adds `Strict-Transport-Security: max-age=<BEACON_HSTS_MAX_AGE>` when that's set and Beacon
/// takes the request to have come over HTTPS: a trusted reverse proxy says so, or
/// `BEACON_PUBLIC_URL` is https. An https public URL is trusted without looking at the
/// connection, so a request straight to the plain-HTTP port (`http://<ip>:8100`) gets the header
/// too; browsers ignore it over plain HTTP (RFC 6797 §8.1), so that's harmless, and signing in
/// there fails anyway because the cookie is `Secure`. Opt-in, because browsers upgrade every port
/// of the host name for that long, other services on the same machine included (RFC 6797 §8.3).
/// Never `includeSubDomains` or `preload`, which would bind the organisation's other hosts too.
/// Outermost, so every response gets it, timeouts and panics included.
pub(super) async fn strict_transport_security(
    State(state): State<AppState>,
    request: Request<Body>,
    next: Next,
) -> Response<Body> {
    let Some(max_age) = state.hsts_max_age() else {
        return next.run(request).await;
    };
    let (parts, body) = request.into_parts();
    let https = RequestMeta::reached_over_https(&parts, &state);
    let mut response = next.run(Request::from_parts(parts, body)).await;
    if https {
        response
            .headers_mut()
            .entry(header::STRICT_TRANSPORT_SECURITY)
            .or_insert(
                HeaderValue::from_str(&format!("max-age={max_age}")).expect("digits are a value"),
            );
    }
    response
}

/// Answers 503 when a handler takes longer than [`REQUEST_TIMEOUT`] to start its response: a
/// problem under `/api`, plain text elsewhere.
async fn time_out_slow_requests(request: Request<Body>, next: Next) -> Response<Body> {
    let api = is_api(request.uri().path());
    let limit = upload_timeout(&request).unwrap_or(REQUEST_TIMEOUT);
    match tokio::time::timeout(limit, next.run(request)).await {
        Ok(response) => response,
        Err(_) if api => Problem::from_status(StatusCode::SERVICE_UNAVAILABLE)
            .with_title("Request timed out")
            .with_detail(format!(
                "The server didn't respond within {} seconds. Try again.",
                limit.as_secs()
            ))
            .into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            "The request timed out. Try again.\n",
        )
            .into_response(),
    }
}

/// An upload's body arrives while its handler runs, so it gets the upload deadline rather than
/// [`REQUEST_TIMEOUT`]; the handler also gives up on a client that stalls.
fn upload_timeout(request: &Request<Body>) -> Option<Duration> {
    (request.method() == axum::http::Method::POST && request.uri().path() == UPLOAD_PATH)
        .then_some(crate::media::upload::UPLOAD_DEADLINE)
}

/// Drops an `x-request-id` that is too long or contains spaces or control characters, so a
/// fresh one is generated. Well-formed IDs from a reverse proxy are kept for log correlation.
fn drop_unusable_request_id(mut request: Request<Body>) -> Request<Body> {
    let usable = |id: &HeaderValue| {
        (1..=MAX_REQUEST_ID_LEN).contains(&id.len())
            && id.as_bytes().iter().all(u8::is_ascii_graphic)
    };
    if request
        .headers()
        .get("x-request-id")
        .is_some_and(|id| !usable(id))
    {
        request.headers_mut().remove("x-request-id");
    }
    request
}

/// Request IDs are UUIDv7, like every other ID in Beacon: time-ordered and safe to expose.
#[derive(Clone, Copy)]
struct MakeRequestUuidV7;

impl MakeRequestId for MakeRequestUuidV7 {
    fn make_request_id<B>(&mut self, _request: &Request<B>) -> Option<RequestId> {
        let id = Uuid::now_v7().hyphenated().to_string();
        HeaderValue::from_str(&id).ok().map(RequestId::new)
    }
}

/// The span for one request. It records the matched route template rather than the URI, whose
/// IDs and query string may carry personal data or tokens. Requests without a route (the web
/// app, unknown paths) record the path, still without the query string and with anything that
/// looks like a token (such as the web app's `/invite/<token>` page) redacted.
fn request_span(request: &Request<Body>) -> Span {
    let method = request.method();
    let request_id = request
        .headers()
        .get("x-request-id")
        .and_then(|id| id.to_str().ok())
        .unwrap_or_default();
    match request
        .extensions()
        .get::<MatchedPath>()
        .map(MatchedPath::as_str)
    {
        Some(route) if PROBE_ROUTES.contains(&route) => {
            tracing::debug_span!("request", %method, route, request_id)
        }
        Some(route) => tracing::info_span!("request", %method, route, request_id),
        None => {
            let path = redact_tokens(request.uri().path());
            tracing::info_span!("request", %method, path, request_id)
        }
    }
}

/// Path segments this long are taken to be secrets: session, invite and setup tokens are 43
/// characters, while UUIDs (36) and ordinary words stay readable.
const MIN_TOKEN_SEGMENT: usize = 40;

/// `/invite/q3kX…` → `/invite/{redacted}`.
fn redact_tokens(path: &str) -> String {
    path.split('/')
        .map(|segment| {
            if segment.len() >= MIN_TOKEN_SEGMENT {
                "{redacted}"
            } else {
                segment
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Logs each response with its status and latency: server errors as warnings, the rest at info.
/// Probes (debug spans) always log at debug, whatever their status, so `/api/ready` answering
/// 503 while the database is down never warns, even with debug logging on. Requests whose span
/// is disabled stay silent. Panics are also logged where they're caught, with their message.
#[derive(Clone, Copy)]
struct LogResponse;

impl<B> OnResponse<B> for LogResponse {
    fn on_response(self, response: &Response<B>, latency: Duration, span: &Span) {
        if span.is_disabled() {
            return;
        }
        let status = response.status().as_u16();
        let latency_ms = (latency.as_secs_f64() * 100_000.0).round() / 100.0;
        let probe = span
            .metadata()
            .is_some_and(|metadata| *metadata.level() == tracing::Level::DEBUG);
        if probe {
            tracing::debug!(status, latency_ms, "probe answered");
        } else if response.status().is_server_error() {
            tracing::warn!(status, latency_ms, "request failed");
        } else {
            tracing::info!(status, latency_ms, "request finished");
        }
    }
}

/// A handler panicked: log it and answer 500 rather than dropping the connection.
fn panic_response(panic: Box<dyn Any + Send + 'static>) -> Response<Body> {
    let message = panic
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| panic.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("(no message)");
    tracing::error!(panic = message, "request handler panicked");
    Problem::from_status(StatusCode::INTERNAL_SERVER_ERROR).into_response()
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::sync::Once;

    use axum::http::header;
    use axum::routing::get;
    use tower::ServiceExt;
    use tracing::{Event, Level, Subscriber};
    use tracing_subscriber::layer::{Context, Layer, SubscriberExt};
    use tracing_subscriber::util::SubscriberInitExt;

    use super::*;

    thread_local! {
        static ERRORS: Cell<usize> = const { Cell::new(0) };
    }

    /// Counts the ERROR events logged on this thread, with the default `info` filter, through one
    /// global subscriber (per-thread subscribers miss events when tests run in parallel).
    struct CountErrors;

    impl<S: Subscriber> Layer<S> for CountErrors {
        fn on_event(&self, event: &Event<'_>, _: Context<'_, S>) {
            if *event.metadata().level() == Level::ERROR {
                ERRORS.set(ERRORS.get() + 1);
            }
        }
    }

    fn count_errors_from_now() {
        static INSTALL: Once = Once::new();
        INSTALL.call_once(|| {
            tracing_subscriber::registry()
                .with(tracing_subscriber::EnvFilter::new("info"))
                .with(CountErrors)
                .init();
        });
        ERRORS.set(0);
    }

    async fn get_from(router: Router, uri: &str) -> axum::response::Response {
        router
            .oneshot(Request::get(uri).body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    #[test]
    fn token_like_path_segments_are_redacted() {
        let token = "q3kXyV8t0aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1w";

        assert_eq!(
            redact_tokens(&format!("/invite/{token}")),
            "/invite/{redacted}"
        );
        assert_eq!(
            redact_tokens("/people/0194e0c2-8a4b-7c3d-9e5f-0a1b2c3d4e5f"),
            "/people/0194e0c2-8a4b-7c3d-9e5f-0a1b2c3d4e5f"
        );
        assert_eq!(redact_tokens("/"), "/");
    }

    #[tokio::test(start_paused = true)]
    async fn slow_requests_time_out_with_503() {
        let slow = get(|| async { tokio::time::sleep(Duration::from_secs(3600)).await });
        let router = wrap(
            Router::new()
                .route("/api/slow", slow.clone())
                .route("/slow", slow),
        );

        let api = get_from(router.clone(), "/api/slow").await;
        let page = get_from(router, "/slow").await;

        assert_eq!(api.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            api.headers()[header::CONTENT_TYPE],
            "application/problem+json"
        );
        let problem: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(api.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(problem["status"], 503);
        assert_eq!(problem["title"], "Request timed out");
        assert_eq!(page.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(
            page.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/plain")
        );
    }

    #[tokio::test]
    async fn panics_become_500_problems() {
        let router = wrap(Router::new().route("/panic", get(|| async { panic!("a handler bug") })));

        let response = get_from(router, "/panic").await;

        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "application/problem+json"
        );
        assert!(response.headers().contains_key("x-request-id"));
    }

    #[tokio::test]
    async fn a_panic_is_logged_as_one_error() {
        count_errors_from_now();
        let router = wrap(Router::new().route("/panic", get(|| async { panic!("a handler bug") })));

        let response = get_from(router, "/panic").await;

        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(ERRORS.get(), 1);
    }
}
