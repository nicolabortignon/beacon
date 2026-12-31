//! Middleware on every response: request IDs and compression.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use beacon_server::{AppState, app, openapi};
use common::{body_bytes, get, record_log_levels, send};
use tracing::Level;
use uuid::Uuid;

const REQUEST_ID: &str = "x-request-id";

fn request_id(response: &Response) -> &str {
    response
        .headers()
        .get(REQUEST_ID)
        .expect("the response has an x-request-id")
        .to_str()
        .unwrap()
}

fn get_with_header(uri: &str, name: &str, value: &str) -> Request<Body> {
    Request::get(uri)
        .header(name, value)
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn every_response_carries_a_uuid_v7_request_id() {
    for uri in ["/api/health", "/api/nope", "/"] {
        let response = get(app(AppState::for_tests()), uri).await;

        let id = Uuid::parse_str(request_id(&response)).unwrap();
        assert_eq!(id.get_version_num(), 7, "{uri}");
    }
}

#[tokio::test]
async fn a_request_id_from_a_proxy_is_kept() {
    let request = get_with_header("/api/health", REQUEST_ID, "edge-7f3a91");

    let response = send(app(AppState::for_tests()), request).await;

    assert_eq!(request_id(&response), "edge-7f3a91");
}

#[tokio::test]
async fn an_unusable_request_id_is_replaced() {
    for unusable in ["x".repeat(200), "two words".to_owned()] {
        let request = get_with_header("/api/health", REQUEST_ID, &unusable);

        let response = send(app(AppState::for_tests()), request).await;

        let id = request_id(&response);
        assert_ne!(id, unusable);
        assert_eq!(Uuid::parse_str(id).unwrap().get_version_num(), 7);
    }
}

#[tokio::test]
async fn responses_are_compressed_for_clients_that_accept_it() {
    for encoding in ["gzip", "br"] {
        let request = get_with_header("/api/v1/openapi.json", "accept-encoding", encoding);

        let response = send(app(AppState::for_tests()), request).await;

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_ENCODING], encoding);
        assert!(body_bytes(response).await.len() < openapi::to_json().len());
    }
}

#[tokio::test]
async fn fonts_are_not_compressed_again() {
    let web_app = tempfile::tempdir().unwrap();
    std::fs::write(web_app.path().join("index.html"), "<!doctype html>").unwrap();
    std::fs::create_dir(web_app.path().join("fonts")).unwrap();
    std::fs::write(web_app.path().join("fonts/Font.woff2"), [b'w'; 4096]).unwrap();
    let request = get_with_header("/fonts/Font.woff2", "accept-encoding", "gzip, br");

    let response = send(app(AppState::new("test", web_app.path())), request).await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers().get(header::CONTENT_ENCODING), None);
}

#[tokio::test]
async fn a_failing_readiness_probe_logs_no_warnings_or_errors() {
    let logs = record_log_levels();

    let response = get(app(AppState::for_tests()), "/api/ready").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(logs.count(Level::ERROR), 0);
    assert_eq!(logs.count(Level::WARN), 0);
}

#[tokio::test]
async fn other_server_errors_are_logged_once_as_warnings() {
    let logs = record_log_levels();

    // No web app is built for AppState::for_tests().
    let response = get(app(AppState::for_tests()), "/").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(logs.count(Level::ERROR), 0);
    assert_eq!(logs.count(Level::WARN), 1);
}

const SECURITY_HEADERS: [(&str, &str); 4] = [
    ("x-content-type-options", "nosniff"),
    ("referrer-policy", "strict-origin-when-cross-origin"),
    ("x-frame-options", "DENY"),
    (
        "content-security-policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; \
         base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    ),
];

#[tokio::test]
async fn every_response_carries_the_security_headers() {
    let web_app = tempfile::tempdir().unwrap();
    std::fs::write(web_app.path().join("index.html"), "<!doctype html>").unwrap();
    let with_web_app = || app(AppState::new("test", web_app.path()));
    let cases = [
        (with_web_app(), "/api/health"),
        (with_web_app(), "/api/nope"),
        (with_web_app(), "/"),
        (with_web_app(), "/groups/123"),
        (with_web_app(), "/assets/gone.js"),
        (app(AppState::for_tests()), "/"), // 503: no web app
    ];

    for (app, uri) in cases {
        let response = get(app, uri).await;

        for (name, value) in SECURITY_HEADERS {
            let actual = response
                .headers()
                .get(name)
                .map(|value| value.to_str().unwrap());
            assert_eq!(actual, Some(value), "{uri} ({}): {name}", response.status());
        }
    }
}
