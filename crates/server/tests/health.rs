//! `GET /api/health` (liveness and build identity, no database needed) and the
//! problem+json responses for API requests that match no endpoint.

mod common;

use std::time::Duration;

use axum::body::Body;
use axum::http::{HeaderValue, Request, StatusCode, header};
use beacon_server::{AppState, app, healthcheck, serve};
use common::{body_json, get, send};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

#[tokio::test]
async fn health_reports_the_build_identity() {
    let response = get(app(AppState::for_tests()), "/api/health").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    let body = body_json(response).await;
    assert_eq!(body["status"], "ok");
    assert_eq!(body["name"], "Beacon");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    let commit = body["commit"].as_str().expect("commit is a string");
    assert!(!commit.is_empty());
    let started_at = body["startedAt"].as_str().expect("startedAt is a string");
    OffsetDateTime::parse(started_at, &Rfc3339).expect("startedAt is RFC 3339");
}

#[tokio::test]
async fn unknown_api_paths_get_a_404_problem() {
    for uri in ["/api/nope", "/api/v1/nope", "/api/", "/api"] {
        let response = get(app(AppState::for_tests()), uri).await;

        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE),
            Some(&HeaderValue::from_static("application/problem+json")),
            "{uri}"
        );
        let body = body_json(response).await;
        assert_eq!(body["type"], "about:blank", "{uri}");
        assert_eq!(body["title"], "Not Found", "{uri}");
        assert_eq!(body["status"], 404, "{uri}");
    }
}

#[tokio::test]
async fn unsupported_methods_get_a_405_problem() {
    let request = Request::post("/api/health").body(Body::empty()).unwrap();

    let response = send(app(AppState::for_tests()), request).await;

    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(response.headers()[header::ALLOW], "GET,HEAD");
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/problem+json"
    );
    let body = body_json(response).await;
    assert_eq!(body["title"], "Method Not Allowed");
    assert_eq!(body["status"], 405);
}

#[tokio::test]
async fn health_probe_passes_against_a_running_server_until_shutdown() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel::<()>();
    let server = tokio::spawn(serve(listener, AppState::for_tests(), async {
        stopped.await.ok();
    }));

    let probe = tokio::task::spawn_blocking(move || healthcheck::check(addr))
        .await
        .unwrap();
    assert!(probe.is_ok(), "{probe:?}");

    stop.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("the server stops after the shutdown signal")
        .unwrap()
        .unwrap();
    let after_shutdown = tokio::task::spawn_blocking(move || healthcheck::check(addr))
        .await
        .unwrap();
    assert!(after_shutdown.is_err(), "still serving after shutdown");
}
