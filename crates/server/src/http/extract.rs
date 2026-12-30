//! Extractors shared by the API handlers. Their rejections are problem+json like every other
//! API error.

use std::net::{IpAddr, SocketAddr};

use axum::body::Bytes;
use axum::extract::{ConnectInfo, FromRequest, FromRequestParts, Query, Request};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use serde::de::DeserializeOwned;
use sqlx::PgPool;

use super::problem::{ApiError, FieldError};
use crate::AppState;

/// Longest `User-Agent` kept with a session.
const MAX_USER_AGENT_LEN: usize = 512;

/// The database pool. Answers 503 while the server has no database yet.
pub struct Db(pub PgPool);

impl FromRequestParts<AppState> for Db {
    type Rejection = ApiError;

    async fn from_request_parts(_: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        state.db().cloned().map(Db).ok_or(ApiError::Unavailable)
    }
}

/// A JSON request body. Requires `Content-Type: application/json`; a body that doesn't fit `T`
/// is a `validation_failed` problem naming the field.
pub struct ApiJson<T>(pub T);

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for ApiJson<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self, ApiError> {
        if !is_json(request.headers()) {
            return Err(ApiError::UnsupportedMediaType);
        }
        let bytes = Bytes::from_request(request, state)
            .await
            .map_err(|rejection| ApiError::Rejected {
                status: rejection.status(),
                detail: rejection.body_text(),
            })?;
        let deserializer = &mut serde_json::Deserializer::from_slice(&bytes);
        serde_path_to_error::deserialize(deserializer)
            .map(ApiJson)
            .map_err(|error| ApiError::Validation(vec![describe_json_error(error)]))
    }
}

fn is_json(headers: &HeaderMap) -> bool {
    let Some(content_type) = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence == "application/json"
        || (essence.starts_with("application/") && essence.ends_with("+json"))
}

/// Turns a deserialization error into the field it concerns and a short explanation.
fn describe_json_error(error: serde_path_to_error::Error<serde_json::Error>) -> FieldError {
    let path = error.path().to_string();
    let path = if path == "." { String::new() } else { path };
    let inner = error.into_inner();
    let join = |name: &str| {
        if path.is_empty() {
            name.to_owned()
        } else {
            format!("{path}.{name}")
        }
    };
    if !inner.is_data() {
        return FieldError::new(path, "The request body isn't valid JSON.");
    }
    // serde_json appends " at line N column M"; the field already says where.
    let message = inner.to_string();
    let message = message
        .rsplit_once(" at line ")
        .map_or(message.as_str(), |(message, _)| message);
    if let Some(name) = quoted_name(message, "missing field `") {
        return FieldError::new(join(name), "This field is required.");
    }
    if let Some(name) = quoted_name(message, "unknown field `") {
        // The path already ends at the unknown field.
        let field = if path == name || path.ends_with(&format!(".{name}")) {
            path.clone()
        } else {
            join(name)
        };
        return FieldError::new(field, "This field isn't allowed here.");
    }
    FieldError::new(path, format!("Invalid value: {message}."))
}

/// The name in a serde message such as "missing field `email`".
fn quoted_name<'a>(message: &'a str, prefix: &str) -> Option<&'a str> {
    message.strip_prefix(prefix)?.split('`').next()
}

/// Query parameters. Parameters that don't fit `T` are a `validation_failed` problem.
pub struct ApiQuery<T>(pub T);

impl<T: DeserializeOwned, S: Send + Sync> FromRequestParts<S> for ApiQuery<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, ApiError> {
        Query::<T>::try_from_uri(&parts.uri)
            .map(|Query(value)| ApiQuery(value))
            .map_err(|rejection| ApiError::invalid("", rejection.body_text()))
    }
}

/// Where a request came from: the client's IP address and `User-Agent`, and whether it reached
/// Beacon over HTTPS.
#[derive(Debug, Clone, Default)]
pub struct RequestMeta {
    pub ip: Option<IpAddr>,
    pub user_agent: Option<String>,
    /// Whether the client connected over HTTPS: `BEACON_PUBLIC_URL` is https, or the reverse
    /// proxy said so with `X-Forwarded-Proto`.
    pub https: bool,
    /// The origin people reach Beacon at, for links: `BEACON_PUBLIC_URL`, else the request's
    /// own origin.
    pub origin: Option<String>,
}

impl RequestMeta {
    pub fn from_parts(parts: &Parts, state: &AppState) -> Self {
        let headers = &parts.headers;
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(address)| address.ip());
        let forwarded_https =
            forwarded_proto(headers).is_some_and(|proto| proto.eq_ignore_ascii_case("https"));
        let public_url = state.public_url();
        let origin = public_url
            .map(|url| url.origin().to_owned())
            .or_else(|| crate::auth::csrf::request_origin(parts, forwarded_https));
        Self {
            ip: client_ip(peer, headers),
            user_agent: headers
                .get(header::USER_AGENT)
                .and_then(|value| value.to_str().ok())
                .map(|agent| agent.chars().take(MAX_USER_AGENT_LEN).collect()),
            https: forwarded_https || public_url.is_some_and(|url| url.is_https()),
            origin,
        }
    }

    /// The IP address as text for Postgres `inet` columns.
    pub fn ip_text(&self) -> Option<String> {
        self.ip.map(|ip| ip.to_string())
    }
}

impl FromRequestParts<AppState> for RequestMeta {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        Ok(Self::from_parts(parts, state))
    }
}

/// The first `X-Forwarded-Proto` value.
fn forwarded_proto(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("x-forwarded-proto")?
        .to_str()
        .ok()?
        .split(',')
        .next()
        .map(str::trim)
}

/// The client's address. A peer on a loopback or private network is taken to be a reverse
/// proxy, and the address it appended to `X-Forwarded-For` (the last one) is used instead.
/// Public peers are clients themselves: their `X-Forwarded-For` could be forged and is ignored.
pub(crate) fn client_ip(peer: Option<IpAddr>, headers: &HeaderMap) -> Option<IpAddr> {
    let peer = peer.map(|ip| ip.to_canonical())?;
    if !is_proxy_network(peer) {
        return Some(peer);
    }
    let forwarded = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .last()
        .and_then(|last| last.trim().parse::<IpAddr>().ok());
    Some(forwarded.map_or(peer, |ip| ip.to_canonical()))
}

/// Loopback, private and link-local networks, where a reverse proxy in front of Beacon lives.
fn is_proxy_network(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    fn forwarded_for(values: &[&str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for value in values {
            headers.append("x-forwarded-for", HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    fn ip(text: &str) -> Option<IpAddr> {
        Some(text.parse().unwrap())
    }

    #[test]
    fn public_peers_are_the_client() {
        let headers = forwarded_for(&["203.0.113.9"]);

        assert_eq!(
            client_ip(ip("198.51.100.20"), &headers),
            ip("198.51.100.20")
        );
    }

    #[test]
    fn a_local_proxy_reports_the_client_it_appended() {
        let headers = forwarded_for(&["203.0.113.9, 198.51.100.20"]);

        assert_eq!(client_ip(ip("127.0.0.1"), &headers), ip("198.51.100.20"));
        assert_eq!(client_ip(ip("172.18.0.3"), &headers), ip("198.51.100.20"));
        assert_eq!(client_ip(ip("::1"), &headers), ip("198.51.100.20"));
    }

    #[test]
    fn the_last_of_several_headers_counts() {
        let headers = forwarded_for(&["203.0.113.9", "192.168.1.50"]);

        assert_eq!(client_ip(ip("10.0.0.2"), &headers), ip("192.168.1.50"));
    }

    #[test]
    fn local_peers_without_a_usable_header_are_the_client() {
        assert_eq!(
            client_ip(ip("192.168.1.50"), &HeaderMap::new()),
            ip("192.168.1.50")
        );
        let garbage = forwarded_for(&["not an address"]);
        assert_eq!(client_ip(ip("192.168.1.50"), &garbage), ip("192.168.1.50"));
    }

    #[test]
    fn ipv4_mapped_addresses_are_shown_as_ipv4() {
        assert_eq!(
            client_ip(ip("::ffff:198.51.100.20"), &HeaderMap::new()),
            ip("198.51.100.20")
        );
    }

    #[test]
    fn no_peer_means_no_address() {
        assert_eq!(client_ip(None, &forwarded_for(&["203.0.113.9"])), None);
    }

    #[test]
    fn json_content_types_are_recognised() {
        let with = |value: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_str(value).unwrap());
            headers
        };

        assert!(is_json(&with("application/json")));
        assert!(is_json(&with("application/json; charset=utf-8")));
        assert!(is_json(&with("Application/JSON")));
        assert!(is_json(&with("application/merge-patch+json")));
        assert!(!is_json(&with("text/plain")));
        assert!(!is_json(&with("application/x-www-form-urlencoded")));
        assert!(!is_json(&HeaderMap::new()));
    }

    #[derive(Debug, serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    #[allow(dead_code)] // Only deserialized.
    struct Body {
        name: String,
        owner: Owner,
    }

    #[derive(Debug, serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    #[allow(dead_code)] // Only deserialized.
    struct Owner {
        email: String,
    }

    fn error_for(json: &str) -> FieldError {
        let deserializer = &mut serde_json::Deserializer::from_str(json);
        describe_json_error(serde_path_to_error::deserialize::<_, Body>(deserializer).unwrap_err())
    }

    #[test]
    fn json_errors_name_the_field() {
        assert_eq!(
            error_for(r#"{"name": "x", "owner": {}}"#),
            FieldError::new("owner.email", "This field is required.")
        );
        assert_eq!(
            error_for(r#"{"name": "x", "owner": {"email": "a", "role": "owner"}}"#),
            FieldError::new("owner.role", "This field isn't allowed here.")
        );
        assert_eq!(
            error_for(r#"{"owner": {"email": "a"}}"#),
            FieldError::new("name", "This field is required.")
        );
        let wrong_type = error_for(r#"{"name": 5, "owner": {"email": "a"}}"#);
        assert_eq!(wrong_type.field, "name");
        assert!(
            wrong_type
                .message
                .starts_with("Invalid value: invalid type"),
            "{wrong_type:?}"
        );
    }

    #[test]
    fn malformed_json_is_reported_for_the_whole_body() {
        let error = error_for(r#"{"name": "#);

        assert_eq!(error.message, "The request body isn't valid JSON.");
    }
}
