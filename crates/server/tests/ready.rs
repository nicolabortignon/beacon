//! `GET /api/ready`: the database is reachable and migrated.
//!
//! Tests marked "needs Postgres" run only when `BEACON_TEST_DATABASE_URL` is set, e.g.
//! `postgres://beacon:beacon@localhost:5432/beacon` with `deploy/compose.dev.yaml` running.

mod common;

use std::time::{Duration, Instant};

use axum::http::{StatusCode, header};
use beacon_server::{AppState, app, db};
use common::{body_json, get};
use serde_json::json;
use sqlx::postgres::PgPoolOptions;

/// A port on which nothing listens, so connections are refused.
const UNREACHABLE_DATABASE_URL: &str = "postgres://beacon:beacon@127.0.0.1:1/beacon";

fn test_database_url() -> Option<String> {
    let url = std::env::var("BEACON_TEST_DATABASE_URL")
        .ok()
        .filter(|url| !url.trim().is_empty());
    if url.is_none() {
        eprintln!("skipped: set BEACON_TEST_DATABASE_URL to run the tests that need Postgres");
    }
    url
}

async fn assert_not_ready(state: AppState) {
    let response = get(app(state), "/api/ready").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    assert_eq!(
        body_json(response).await,
        json!({"status": "unavailable", "reason": "database"})
    );
}

#[tokio::test]
async fn not_ready_without_a_database() {
    assert_not_ready(AppState::for_tests()).await;
}

#[tokio::test]
async fn not_ready_when_the_database_stops_answering() {
    let state = AppState::for_tests();
    let pool = PgPoolOptions::new()
        .acquire_timeout(Duration::from_millis(500))
        .connect_lazy(UNREACHABLE_DATABASE_URL)
        .unwrap();
    state.set_db(pool).unwrap();

    assert_not_ready(state).await;
}

#[tokio::test]
async fn connect_loop_keeps_retrying_an_unreachable_database() {
    let state = AppState::for_tests();
    let options = db::connect_options(UNREACHABLE_DATABASE_URL).unwrap();

    let task = db::spawn_connect_loop(state.clone(), options);
    tokio::time::sleep(Duration::from_millis(300)).await;

    assert!(!task.is_finished(), "the loop gave up");
    assert_not_ready(state).await;
    task.abort();
}

#[tokio::test]
async fn ready_once_connected_and_migrated() {
    // Needs Postgres.
    let Some(url) = test_database_url() else {
        return;
    };
    let state = AppState::for_tests();
    let pool = db::connect_and_migrate(&url).await.unwrap();
    state.set_db(pool).unwrap();

    let response = get(app(state), "/api/ready").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body_json(response).await, json!({"status": "ready"}));
}

#[tokio::test]
async fn connect_loop_makes_the_server_ready() {
    // Needs Postgres.
    let Some(url) = test_database_url() else {
        return;
    };
    let state = AppState::for_tests();

    let task = db::spawn_connect_loop(state.clone(), db::connect_options(&url).unwrap());

    let deadline = Instant::now() + Duration::from_secs(10);
    while get(app(state.clone()), "/api/ready").await.status() != StatusCode::OK {
        assert!(Instant::now() < deadline, "not ready after 10 seconds");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::timeout(Duration::from_secs(1), task)
        .await
        .expect("the loop ends once connected")
        .unwrap();
}

#[tokio::test]
async fn migrations_set_up_extensions_and_the_instance_row() {
    // Needs Postgres.
    let Some(url) = test_database_url() else {
        return;
    };
    let pool = db::connect_and_migrate(&url).await.unwrap();
    db::connect_and_migrate(&url)
        .await
        .expect("migrating twice is a no-op");

    let extensions: Vec<String> = sqlx::query_scalar(
        "select extname::text from pg_extension \
         where extname in ('citext', 'pg_trgm') order by extname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(extensions, ["citext", "pg_trgm"]);

    let instances: i64 = sqlx::query_scalar("select count(*) from instance")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(instances, 1);
    let second_row = sqlx::query("insert into instance (id) values (2)")
        .execute(&pool)
        .await;
    assert!(second_row.is_err(), "instance must stay a single row");
}
