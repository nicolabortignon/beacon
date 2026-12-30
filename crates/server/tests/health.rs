//! `GET /api/health`: liveness and build identity, no database needed.

mod common;

use axum::http::{StatusCode, header};
use beacon_server::{AppState, app};
use common::{body_json, get};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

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
