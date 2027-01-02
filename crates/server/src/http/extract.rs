//! Extractors shared by the API handlers. Their rejections are problem+json like every other
//! API error.

use std::net::{IpAddr, SocketAddr};

use axum::body::Bytes;
use axum::extract::{ConnectInfo, FromRequest, FromRequestParts, Request};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use serde::de::DeserializeOwned;
use sqlx::PgPool;

use super::problem::{ApiError, FieldError};
use crate::AppState;
use crate::config::TrustedProxies;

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

/// Turns a JSON deserialization error into the field it concerns and a short explanation.
fn describe_json_error(error: serde_path_to_error::Error<serde_json::Error>) -> FieldError {
    let path = path_text(error.path());
    let inner = error.into_inner();
    if !inner.is_data() {
        return FieldError::new(path, "The request body isn't valid JSON.");
    }
    // serde_json appends " at line N column M"; the field already says where.
    let message = inner.to_string();
    let message = message
        .rsplit_once(" at line ")
        .map_or(message.as_str(), |(message, _)| message);
    describe_field_error(path, message)
}

/// `owner.email`, or empty for the request as a whole.
fn path_text(path: &serde_path_to_error::Path) -> String {
    let path = path.to_string();
    if path == "." { String::new() } else { path }
}

/// The field a deserialization error at `path` concerns, and a short explanation. Errors about a
/// struct's fields are reported at the struct, so the field is taken from the message.
fn describe_field_error(path: String, message: &str) -> FieldError {
    let join = |name: &str| {
        if path.is_empty() {
            name.to_owned()
        } else {
            format!("{path}.{name}")
        }
    };
    if let Some(name) = quoted_name(message, "duplicate field `") {
        return FieldError::new(join(name), "Give this only once.");
    }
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
        let query = parts.uri.query().unwrap_or_default();
        let deserializer =
            serde_urlencoded::Deserializer::new(form_urlencoded::parse(query.as_bytes()));
        serde_path_to_error::deserialize(deserializer)
            .map(ApiQuery)
            .map_err(|error| {
                let path = path_text(error.path());
                let message = error.into_inner().to_string();
                ApiError::Validation(vec![describe_field_error(path, &message)])
            })
    }
}

/// Where a request came from: the client's IP address and `User-Agent`, and whether it reached
/// Beacon over HTTPS.
#[derive(Debug, Clone, Default)]
pub struct RequestMeta {
    pub ip: Option<IpAddr>,
    pub user_agent: Option<String>,
    /// Whether the client connected over HTTPS: `BEACON_PUBLIC_URL` is https, or a trusted
    /// reverse proxy said so with `X-Forwarded-Proto`.
    pub https: bool,
    /// The origin people reach Beacon at, for links: `BEACON_PUBLIC_URL`, else the request's
    /// own origin.
    pub origin: Option<String>,
}

impl RequestMeta {
    pub fn from_parts(parts: &Parts, state: &AppState) -> Self {
        let headers = &parts.headers;
        let peer = peer(parts);
        let trusted = state.trusted_proxies();
        let forwarded_https = forwarded_https(peer, headers, trusted);
        let public_url = state.public_url();
        let origin = public_url
            .map(|url| url.origin().to_owned())
            .or_else(|| crate::auth::csrf::request_origin(parts, forwarded_https));
        Self {
            ip: client_ip(peer, headers, trusted),
            user_agent: headers
                .get(header::USER_AGENT)
                .and_then(|value| value.to_str().ok())
                .map(|agent| agent.chars().take(MAX_USER_AGENT_LEN).collect()),
            https: forwarded_https || public_url.is_some_and(|url| url.is_https()),
            origin,
        }
    }

    /// Whether the client reached Beacon over HTTPS, as [`RequestMeta::https`] says, without
    /// working out the rest.
    pub(crate) fn reached_over_https(parts: &Parts, state: &AppState) -> bool {
        state.public_url().is_some_and(|url| url.is_https())
            || forwarded_https(peer(parts), &parts.headers, state.trusted_proxies())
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

/// The address of the connection's other end: the client, or a reverse proxy.
fn peer(parts: &Parts) -> Option<IpAddr> {
    parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(address)| address.ip())
}

/// Whether a trusted proxy says the client used HTTPS. Nobody else may say so.
fn forwarded_https(peer: Option<IpAddr>, headers: &HeaderMap, trusted: &TrustedProxies) -> bool {
    peer.is_some_and(|peer| trusted.contains(peer))
        && forwarded_proto(headers).is_some_and(|proto| proto.eq_ignore_ascii_case("https"))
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

/// The client's address. `X-Forwarded-For` is believed only when the connection comes from a
/// trusted proxy (`BEACON_TRUSTED_PROXIES`): walking it from the nearest hop outward, trusted
/// proxies are skipped and the first other address is the client. Anyone else could forge the
/// header, so otherwise the connecting address is the client.
pub(crate) fn client_ip(
    peer: Option<IpAddr>,
    headers: &HeaderMap,
    trusted: &TrustedProxies,
) -> Option<IpAddr> {
    let peer = peer?.to_canonical();
    if !trusted.contains(peer) {
        return Some(peer);
    }
    let hops: Vec<&str> = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .collect();
    let mut client = peer;
    for hop in hops.iter().rev() {
        // Past an unreadable entry nothing can be trusted: keep the last good hop.
        let Some(ip) = parse_hop(hop) else {
            break;
        };
        client = ip;
        if !trusted.contains(ip) {
            break;
        }
    }
    Some(client)
}

/// An `X-Forwarded-For` entry: an address, possibly with a port (`198.51.100.7:51234`,
/// `[2001:db8::1]:443`).
fn parse_hop(hop: &str) -> Option<IpAddr> {
    hop.parse::<IpAddr>()
        .or_else(|_| hop.parse::<SocketAddr>().map(|address| address.ip()))
        .ok()
        .map(|ip| ip.to_canonical())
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

    fn trusting(proxies: &str) -> TrustedProxies {
        proxies.parse().unwrap()
    }

    #[test]
    fn without_trusted_proxies_the_peer_is_the_client_whatever_it_claims() {
        let forged = forwarded_for(&["8.8.8.8"]);
        let nobody = TrustedProxies::default();

        assert_eq!(
            client_ip(ip("192.168.1.50"), &forged, &nobody),
            ip("192.168.1.50")
        );
        assert_eq!(
            client_ip(ip("127.0.0.1"), &forged, &nobody),
            ip("127.0.0.1")
        );
        assert_eq!(
            client_ip(ip("198.51.100.20"), &forged, &nobody),
            ip("198.51.100.20")
        );
    }

    #[test]
    fn untrusted_peers_are_the_client_even_with_proxies_configured() {
        let forged = forwarded_for(&["8.8.8.8"]);

        assert_eq!(
            client_ip(ip("192.168.1.50"), &forged, &trusting("172.18.0.0/16")),
            ip("192.168.1.50")
        );
    }

    #[test]
    fn a_trusted_proxy_reports_the_client_it_appended() {
        let headers = forwarded_for(&["8.8.8.8, 198.51.100.20"]);
        let proxies = trusting("172.18.0.0/16, ::1");

        assert_eq!(
            client_ip(ip("172.18.0.3"), &headers, &proxies),
            ip("198.51.100.20")
        );
        assert_eq!(
            client_ip(ip("::1"), &headers, &proxies),
            ip("198.51.100.20")
        );
    }

    #[test]
    fn trusted_hops_are_skipped_across_headers() {
        let headers = forwarded_for(&["8.8.8.8, 198.51.100.20, 10.0.0.7", "10.0.0.5"]);

        assert_eq!(
            client_ip(ip("10.0.0.2"), &headers, &trusting("10.0.0.0/8")),
            ip("198.51.100.20")
        );
    }

    #[test]
    fn when_every_hop_is_trusted_the_first_is_the_client() {
        let headers = forwarded_for(&["10.1.2.3, 10.0.0.7"]);

        assert_eq!(
            client_ip(ip("10.0.0.2"), &headers, &trusting("10.0.0.0/8")),
            ip("10.1.2.3")
        );
    }

    #[test]
    fn unreadable_entries_stop_the_walk() {
        let proxies = trusting("10.0.0.0/8");
        let garbage_last = forwarded_for(&["198.51.100.20, not an address"]);
        let garbage_first = forwarded_for(&["not an address, 198.51.100.20"]);

        assert_eq!(
            client_ip(ip("10.0.0.2"), &garbage_last, &proxies),
            ip("10.0.0.2")
        );
        assert_eq!(
            client_ip(ip("10.0.0.2"), &garbage_first, &proxies),
            ip("198.51.100.20")
        );
        assert_eq!(
            client_ip(ip("10.0.0.2"), &HeaderMap::new(), &proxies),
            ip("10.0.0.2")
        );
    }

    #[test]
    fn forwarded_ports_are_dropped() {
        let proxies = trusting("10.0.0.0/8");

        let v4 = forwarded_for(&["198.51.100.20:51234"]);
        let v6 = forwarded_for(&["[2001:db8::1]:443"]);
        assert_eq!(
            client_ip(ip("10.0.0.2"), &v4, &proxies),
            ip("198.51.100.20")
        );
        assert_eq!(client_ip(ip("10.0.0.2"), &v6, &proxies), ip("2001:db8::1"));
    }

    #[test]
    fn ipv4_mapped_addresses_are_shown_as_ipv4() {
        let nobody = TrustedProxies::default();

        assert_eq!(
            client_ip(ip("::ffff:198.51.100.20"), &HeaderMap::new(), &nobody),
            ip("198.51.100.20")
        );
    }

    #[test]
    fn no_peer_means_no_address() {
        let headers = forwarded_for(&["203.0.113.9"]);

        assert_eq!(client_ip(None, &headers, &trusting("0.0.0.0/0")), None);
    }

    fn meta(peer: &str, proto: &str, state: &AppState) -> RequestMeta {
        let mut request = axum::http::Request::get("/api/v1/auth/session")
            .header("host", "beacon.test")
            .header("x-forwarded-proto", proto)
            .body(())
            .unwrap();
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::new(peer.parse().unwrap(), 40_000)));
        RequestMeta::from_parts(&request.into_parts().0, state)
    }

    #[test]
    fn only_trusted_proxies_say_the_client_used_https() {
        let state = AppState::for_tests().with_trusted_proxies(trusting("127.0.0.1"));

        assert!(meta("127.0.0.1", "https", &state).https);
        assert!(!meta("127.0.0.1", "http", &state).https);
        assert!(
            !meta("192.168.1.50", "https", &state).https,
            "untrusted peer"
        );
        let origin = meta("127.0.0.1", "https", &state).origin;
        assert_eq!(origin.as_deref(), Some("https://beacon.test"));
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

    #[derive(Debug, serde::Deserialize)]
    #[allow(dead_code)] // Only deserialized.
    struct Params {
        q: Option<String>,
        limit: Option<u32>,
    }

    async fn query_error(uri: &str) -> FieldError {
        let request = axum::http::Request::get(uri).body(()).unwrap();
        let mut parts = request.into_parts().0;
        match ApiQuery::<Params>::from_request_parts(&mut parts, &()).await {
            Err(ApiError::Validation(errors)) => errors[0].clone(),
            Err(other) => panic!("expected validation_failed, got {other:?}"),
            Ok(_) => panic!("{uri} was accepted"),
        }
    }

    #[tokio::test]
    async fn query_errors_name_the_parameter() {
        assert_eq!(
            query_error("/users?q=a&q=b").await,
            FieldError::new("q", "Give this only once.")
        );
        let bad_number = query_error("/users?limit=ten").await;
        assert_eq!(bad_number.field, "limit");
        assert!(
            bad_number.message.starts_with("Invalid value"),
            "{bad_number:?}"
        );
    }

    #[test]
    fn malformed_json_is_reported_for_the_whole_body() {
        let error = error_for(r#"{"name": "#);

        assert_eq!(error.message, "The request body isn't valid JSON.");
    }
}
