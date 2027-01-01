//! Cross-site request forgery checks.
//!
//! - An unsafe request (POST, PUT, PATCH, DELETE) that carries an `Origin` header must come from
//!   Beacon's own origin, unless it authenticates with a bearer token, which browsers never add
//!   by themselves (other `Authorization` schemes get no exemption). Middleware on every API
//!   route ([`check_origin`]).
//! - An unsafe request authenticated by the session cookie must also send
//!   `X-Beacon-Client: web`. A cross-site form can't set headers, and a cross-site script can't
//!   send one without a CORS preflight, which Beacon never grants ([`require_web_client`], called
//!   by the session extractor).

use axum::extract::{Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, Method, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::AppState;
use crate::config::PublicUrl;
use crate::http::ApiError;

/// The header that cookie-authenticated unsafe requests must send, with the value `web`.
pub const CLIENT_HEADER: &str = "x-beacon-client";

/// Rejects unsafe API requests from other sites' pages.
pub(crate) async fn check_origin(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let headers = request.headers();
    if is_unsafe(request.method())
        && !has_bearer_token(headers)
        && let Some(origin) = headers.get(header::ORIGIN)
    {
        let host = request_host(headers, request.uri());
        let allowed = origin
            .to_str()
            .is_ok_and(|origin| is_own_origin(origin, host, state.public_url()));
        if !allowed {
            return ApiError::Forbidden("This request came from another site, so it was blocked.")
                .into_response();
        }
    }
    next.run(request).await
}

/// Refuses a WebSocket handshake authenticated by the session cookie unless its `Origin` is
/// Beacon's own. A handshake is a GET, which [`check_origin`] lets through, and browsers send
/// the cookie with cross-site handshakes too (they always send `Origin` with them): without
/// this, another site's page could open the realtime stream as its visitor.
pub(crate) fn require_own_origin(
    parts: &Parts,
    public_url: Option<&PublicUrl>,
) -> Result<(), ApiError> {
    let host = request_host(&parts.headers, &parts.uri);
    let own = parts
        .headers
        .get(header::ORIGIN)
        .and_then(|origin| origin.to_str().ok())
        .is_some_and(|origin| is_own_origin(origin, host, public_url));
    if own {
        Ok(())
    } else {
        Err(ApiError::Forbidden(
            "Live updates signed in with the session cookie open only from Beacon's own pages.",
        ))
    }
}

/// Cookie-authenticated unsafe requests must say they come from Beacon's web app.
pub(crate) fn require_web_client(method: &Method, headers: &HeaderMap) -> Result<(), ApiError> {
    if !is_unsafe(method) {
        return Ok(());
    }
    let from_web_app = headers.get(CLIENT_HEADER).is_some_and(|value| {
        let value = value.as_bytes();
        value.eq_ignore_ascii_case(b"web")
            || value
                .get(..4)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"web/"))
    });
    if from_web_app {
        Ok(())
    } else {
        Err(ApiError::Forbidden(
            "Requests signed in with a cookie must send the header `X-Beacon-Client: web`.",
        ))
    }
}

fn is_unsafe(method: &Method) -> bool {
    !method.is_safe()
}

/// Whether the request authenticates with `Authorization: Bearer …`.
fn has_bearer_token(headers: &HeaderMap) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.as_bytes().get(..7))
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case(b"bearer "))
}

/// The host the client asked for: the `Host` header, or the authority of an HTTP/2 request.
fn request_host<'a>(headers: &'a HeaderMap, uri: &'a axum::http::Uri) -> Option<&'a str> {
    headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .or_else(|| uri.authority().map(|authority| authority.as_str()))
}

/// Whether `origin` is Beacon's: the configured public URL, or the host this request was sent
/// to. The scheme isn't compared with the host: behind a TLS-terminating proxy the request
/// itself may be plain HTTP.
pub(crate) fn is_own_origin(
    origin: &str,
    host: Option<&str>,
    public_url: Option<&PublicUrl>,
) -> bool {
    let Some((scheme, authority)) = split_origin(origin) else {
        return false;
    };
    let normalized = normalize_authority(scheme, authority);
    if public_url.is_some_and(|url| url.origin() == format!("{scheme}://{normalized}")) {
        return true;
    }
    host.is_some_and(|host| normalize_authority(scheme, host) == normalized)
}

/// `https://Beacon.example.com` → `("https", "Beacon.example.com")`. Origins have no path.
fn split_origin(origin: &str) -> Option<(&'static str, &str)> {
    let (scheme, authority) = origin.split_once("://")?;
    let scheme = if scheme.eq_ignore_ascii_case("https") {
        "https"
    } else if scheme.eq_ignore_ascii_case("http") {
        "http"
    } else {
        return None;
    };
    let well_formed = !authority.is_empty()
        && authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'));
    well_formed.then_some((scheme, authority))
}

/// Lowercase, without the scheme's default port.
fn normalize_authority(scheme: &str, authority: &str) -> String {
    let authority = authority.to_ascii_lowercase();
    let default_port = if scheme == "https" { ":443" } else { ":80" };
    match authority.strip_suffix(default_port) {
        Some(host) if !host.ends_with(':') => host.to_owned(),
        _ => authority,
    }
}

/// The request's own origin, for links when `BEACON_PUBLIC_URL` isn't set: the `Origin` header
/// if it names this host (browsers send it with unsafe requests), otherwise the scheme the
/// client used and the `Host` header.
pub(crate) fn request_origin(parts: &Parts, https: bool) -> Option<String> {
    let host = request_host(&parts.headers, &parts.uri)?;
    if let Some(origin) = parts
        .headers
        .get(header::ORIGIN)
        .and_then(|origin| origin.to_str().ok())
        && let Some((scheme, authority)) = split_origin(origin)
    {
        let normalized = normalize_authority(scheme, authority);
        if normalize_authority(scheme, host) == normalized {
            return Some(format!("{scheme}://{normalized}"));
        }
    }
    let scheme = if https { "https" } else { "http" };
    split_origin(&format!("{scheme}://{host}"))
        .map(|(scheme, authority)| format!("{scheme}://{}", normalize_authority(scheme, authority)))
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    fn public(url: &str) -> PublicUrl {
        url.parse().unwrap()
    }

    #[test]
    fn the_hosts_own_origin_is_allowed() {
        assert!(is_own_origin(
            "http://localhost:5173",
            Some("localhost:5173"),
            None
        ));
        assert!(is_own_origin(
            "https://beacon.example.com",
            Some("beacon.example.com"),
            None
        ));
        assert!(is_own_origin(
            "https://Beacon.Example.com",
            Some("beacon.example.com:443"),
            None
        ));
        assert!(is_own_origin(
            "http://nas.local",
            Some("nas.local:80"),
            None
        ));
    }

    #[test]
    fn other_origins_are_refused() {
        assert!(!is_own_origin(
            "https://evil.example",
            Some("beacon.example.com"),
            None
        ));
        assert!(!is_own_origin(
            "https://beacon.example.com.evil.example",
            Some("beacon.example.com"),
            None
        ));
        assert!(!is_own_origin(
            "http://localhost:3000",
            Some("localhost:5173"),
            None
        ));
        assert!(!is_own_origin("null", Some("beacon.example.com"), None));
        assert!(!is_own_origin("https://beacon.example.com", None, None));
        assert!(!is_own_origin(
            "https://beacon.example.com/path",
            Some("beacon.example.com"),
            None
        ));
    }

    #[test]
    fn the_public_url_is_allowed_whatever_the_host() {
        let url = public("https://beacon.example.com");

        assert!(is_own_origin(
            "https://beacon.example.com",
            Some("127.0.0.1:8080"),
            Some(&url)
        ));
        assert!(!is_own_origin(
            "http://beacon.example.com",
            Some("127.0.0.1:8080"),
            Some(&url)
        ));
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(*name, HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    #[test]
    fn only_bearer_credentials_are_recognised() {
        assert!(has_bearer_token(&headers(&[(
            "authorization",
            "Bearer abc"
        )])));
        assert!(has_bearer_token(&headers(&[(
            "authorization",
            "bearer abc"
        )])));
        assert!(!has_bearer_token(&headers(&[(
            "authorization",
            "Basic YTpi"
        )])));
        assert!(!has_bearer_token(&headers(&[("authorization", "Bearer")])));
        assert!(!has_bearer_token(&HeaderMap::new()));
    }

    #[test]
    fn cookie_requests_must_come_from_the_web_app() {
        let without = HeaderMap::new();
        let web = headers(&[("x-beacon-client", "web")]);
        let versioned = headers(&[("x-beacon-client", "Web/0.0.2")]);
        let other = headers(&[("x-beacon-client", "webhook")]);

        assert!(require_web_client(&Method::POST, &without).is_err());
        assert!(require_web_client(&Method::DELETE, &other).is_err());
        assert!(require_web_client(&Method::POST, &web).is_ok());
        assert!(require_web_client(&Method::PATCH, &versioned).is_ok());
        assert!(
            require_web_client(&Method::GET, &without).is_ok(),
            "safe methods are exempt"
        );
    }

    fn parts(pairs: &[(&'static str, &str)]) -> Parts {
        let mut request = axum::http::Request::get("/api/v1/invites")
            .body(())
            .unwrap();
        *request.headers_mut() = headers(pairs);
        request.into_parts().0
    }

    #[test]
    fn request_origins_prefer_a_matching_origin_header() {
        let behind_tls_proxy = parts(&[
            ("host", "beacon.example.com"),
            ("origin", "https://beacon.example.com"),
        ]);
        let plain = parts(&[("host", "nas.local:8091")]);
        let forged = parts(&[
            ("host", "beacon.example.com"),
            ("origin", "https://evil.example"),
        ]);
        let bad_host = parts(&[("host", "evil.example/path")]);

        assert_eq!(
            request_origin(&behind_tls_proxy, false).as_deref(),
            Some("https://beacon.example.com")
        );
        assert_eq!(
            request_origin(&plain, false).as_deref(),
            Some("http://nas.local:8091")
        );
        assert_eq!(
            request_origin(&plain, true).as_deref(),
            Some("https://nas.local:8091")
        );
        assert_eq!(
            request_origin(&forged, false).as_deref(),
            Some("http://beacon.example.com")
        );
        assert_eq!(request_origin(&bad_host, false), None);
    }
}
