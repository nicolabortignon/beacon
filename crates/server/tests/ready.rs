//! `GET /api/ready`: the database is reachable and migrated.
//!
//! The `#[sqlx::test]` tests need Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`. Each test gets a fresh database;
//! without the variable they're reported as ignored.

mod common;

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::http::{StatusCode, header};
use beacon_server::media::Media;
use beacon_server::media::store::LocalStore;
use beacon_server::{AppState, app, db};
use common::{body_json, get};
use serde_json::json;
use sqlx::PgPool;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use tokio::net::TcpListener;

/// A port on which nothing listens, so connections are refused.
const UNREACHABLE_DATABASE_URL: &str = "postgres://beacon:beacon@127.0.0.1:1/beacon";

async fn assert_not_ready(state: AppState) {
    assert_not_ready_because(state, "database").await;
}

async fn assert_not_ready_because(state: AppState, reason: &str) {
    let response = get(app(state), "/api/ready").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    assert_eq!(
        body_json(response).await,
        json!({"status": "unavailable", "reason": reason})
    );
}

/// Media stored in `root`.
fn media_in(root: &Path) -> Media {
    Media::new(LocalStore::open(root).unwrap(), 1024 * 1024)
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
async fn a_refused_connection_fails_at_once_naming_the_server() {
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    }; // closed again, so connections are refused
    let url = format!("postgres://beacon:s3cret@127.0.0.1:{port}/beacon_db");

    let attempt = tokio::time::timeout(Duration::from_secs(2), db::connect_and_migrate(&url))
        .await
        .expect("a refused connection is reported at once");

    let message = attempt.unwrap_err().to_string();
    assert!(message.contains(&format!("127.0.0.1:{port}")), "{message}");
    assert!(message.contains("beacon_db"), "{message}");
    assert!(!message.contains("s3cret"), "{message}");
}

#[tokio::test]
async fn connect_loop_retries_promptly_after_immediate_failures() {
    // A "server" that accepts connections and drops them at once: every attempt fails
    // immediately, so only the loop's backoff (0.5 s, 1 s, …) spaces them out.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "postgres://beacon:beacon@{}/beacon",
        listener.local_addr().unwrap()
    );
    let accepted = Arc::new(AtomicUsize::new(0));
    let counter = accepted.clone();
    tokio::spawn(async move {
        while let Ok((connection, _)) = listener.accept().await {
            counter.fetch_add(1, Ordering::SeqCst);
            drop(connection);
        }
    });
    let state = AppState::for_tests();

    let task = db::spawn_connect_loop(state.clone(), db::connect_options(&url).unwrap());
    tokio::time::sleep(Duration::from_secs(2)).await;

    // Attempts at 0, 0.5 and 1.5 s: at least two show the loop retries promptly, at most four
    // that it still backs off rather than spinning.
    let attempts = accepted.load(Ordering::SeqCst);
    assert!(
        (2..=4).contains(&attempts),
        "{attempts} connection attempt(s) in 2 seconds"
    );
    assert_not_ready(state).await;
    task.abort();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn ready_once_connected_and_migrated(pool: PgPool) {
    let media = tempfile::tempdir().unwrap();
    let state = AppState::for_tests().with_media(media_in(media.path()));
    state.set_db(pool).unwrap();

    let response = get(app(state), "/api/ready").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body_json(response).await, json!({"status": "ready"}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn not_ready_without_media_storage(pool: PgPool) {
    let state = AppState::for_tests();
    state.set_db(pool).unwrap();

    assert_not_ready_because(state, "media").await;
}

#[cfg(unix)]
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn not_ready_while_the_media_directory_cannot_be_written(pool: PgPool) {
    use std::os::unix::fs::PermissionsExt;

    let media = tempfile::tempdir().unwrap();
    let state = AppState::for_tests().with_media(media_in(media.path()));
    state.set_db(pool).unwrap();
    let dirs = [media.path().join("objects"), media.path().join("tmp")];
    let set_mode = |mode| {
        for dir in &dirs {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap();
        }
    };

    set_mode(0o555);
    let response = get(app(state.clone()), "/api/ready").await;
    set_mode(0o755);

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        body_json(response).await,
        json!({"status": "unavailable", "reason": "media"})
    );
    let response = get(app(state), "/api/ready").await;
    assert_eq!(response.status(), StatusCode::OK, "writable again");
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn connect_loop_migrates_and_makes_the_server_ready(
    _: PgPoolOptions,
    options: PgConnectOptions,
) {
    let media = tempfile::tempdir().unwrap();
    let state = AppState::for_tests().with_media(media_in(media.path()));

    let task = db::spawn_connect_loop(state.clone(), options);

    let deadline = Instant::now() + Duration::from_secs(10);
    while get(app(state.clone()), "/api/ready").await.status() != StatusCode::OK {
        assert!(Instant::now() < deadline, "not ready after 10 seconds");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::timeout(Duration::from_secs(1), task)
        .await
        .expect("the loop ends once connected")
        .unwrap();
    let pool = state.db().unwrap();
    let instances: i64 = sqlx::query_scalar("select count(*) from instance")
        .fetch_one(pool)
        .await
        .expect("the loop applied the migrations");
    assert_eq!(instances, 1);
    pool.close().await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn migrations_set_up_extensions_and_the_instance_row(pool: PgPool) {
    db::MIGRATOR
        .run(&pool)
        .await
        .expect("migrating again is a no-op");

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
