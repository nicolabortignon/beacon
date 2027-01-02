//! `GET /api/ready`: the database is reachable and migrated. And what requests answer when the
//! database's pool has run dry.
//!
//! The `#[sqlx::test]` tests need Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`. Each test gets a fresh database;
//! without the variable they're reported as ignored.

mod common;

use std::io;
use std::ops::Range;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::http::{StatusCode, header};
use beacon_server::media::Media;
use beacon_server::media::store::{BoxFuture, ByteReader, LocalStore, MediaStore};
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

/// A local store that counts its write checks, and with `hung`, never finishes one, like a
/// volume that stopped answering.
#[derive(Debug)]
struct Checked {
    store: LocalStore,
    checks: Arc<AtomicUsize>,
    hung: bool,
}

impl MediaStore for Checked {
    fn spool(&self) -> io::Result<tempfile::NamedTempFile> {
        self.store.spool()
    }

    fn put_file<'a>(
        &'a self,
        key: &'a str,
        file: tempfile::NamedTempFile,
    ) -> BoxFuture<'a, io::Result<()>> {
        self.store.put_file(key, file)
    }

    fn put_bytes<'a>(&'a self, key: &'a str, bytes: Vec<u8>) -> BoxFuture<'a, io::Result<()>> {
        self.store.put_bytes(key, bytes)
    }

    fn size<'a>(&'a self, key: &'a str) -> BoxFuture<'a, io::Result<Option<u64>>> {
        self.store.size(key)
    }

    fn read<'a>(
        &'a self,
        key: &'a str,
        range: Range<u64>,
    ) -> BoxFuture<'a, io::Result<Option<ByteReader>>> {
        self.store.read(key, range)
    }

    fn delete_prefix<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, io::Result<()>> {
        self.store.delete_prefix(prefix)
    }

    fn check_writable(&self) -> BoxFuture<'_, io::Result<()>> {
        self.checks.fetch_add(1, Ordering::SeqCst);
        match self.hung {
            true => Box::pin(std::future::pending()),
            false => self.store.check_writable(),
        }
    }

    fn available_space(&self) -> io::Result<u64> {
        self.store.available_space()
    }

    fn remove_stale_spools(&self, age: Duration) -> BoxFuture<'_, io::Result<usize>> {
        self.store.remove_stale_spools(age)
    }
}

/// A ready server whose media, in `root`, counts its write checks.
fn counting_checks(pool: PgPool, root: &Path, hung: bool) -> (AppState, Arc<AtomicUsize>) {
    let checks = Arc::new(AtomicUsize::new(0));
    let store = Checked {
        store: LocalStore::open(root).unwrap(),
        checks: checks.clone(),
        hung,
    };
    let state = AppState::for_tests().with_media(Media::new(store, 1024 * 1024));
    state.set_db(pool).unwrap();
    (state, checks)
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

/// When every connection of the pool stays busy for longer than the pool waits (B4 of the load
/// test), a request answers `503 busy` with `Retry-After`, in the usual problem shape, rather
/// than failing with `500`.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_pool_that_runs_dry_answers_busy_with_retry_after(
    _options: PgPoolOptions,
    connect: PgConnectOptions,
) {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_millis(200))
        .connect_with(connect)
        .await
        .unwrap();
    let state = AppState::for_tests();
    state.set_db(pool.clone()).unwrap();
    let _busy = pool.acquire().await.unwrap();

    let response = get(app(state), "/api/v1/setup").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(response.headers()[header::RETRY_AFTER], "5");
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/problem+json"
    );
    let problem = body_json(response).await;
    assert_eq!(problem["code"], "busy", "{problem}");
    assert_eq!(problem["status"], 503);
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
    let response = get(app(state.clone()), "/api/ready").await;
    assert_eq!(
        response.status(),
        StatusCode::SERVICE_UNAVAILABLE,
        "the answer stands for 5 seconds"
    );
    tokio::time::sleep(Duration::from_millis(5_100)).await;
    let response = get(app(state), "/api/ready").await;
    assert_eq!(response.status(), StatusCode::OK, "writable again");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_flood_of_probes_is_answered_from_one_check(pool: PgPool) {
    let media = tempfile::tempdir().unwrap();
    let (state, checks) = counting_checks(pool, media.path(), false);

    let probes: Vec<_> = (0..20)
        .map(|_| tokio::spawn(get(app(state.clone()), "/api/ready")))
        .collect();
    for probe in probes {
        assert_eq!(probe.await.unwrap().status(), StatusCode::OK);
    }
    let later = get(app(state), "/api/ready").await;

    assert_eq!(later.status(), StatusCode::OK);
    assert_eq!(
        checks.load(Ordering::SeqCst),
        1,
        "one check for all of them"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_hung_media_volume_gets_one_check_at_a_time(pool: PgPool) {
    let media = tempfile::tempdir().unwrap();
    let (state, checks) = counting_checks(pool, media.path(), true);

    let started = Instant::now();
    assert_not_ready_because(state.clone(), "media").await;
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "gave up after 2 seconds"
    );
    tokio::time::sleep(Duration::from_millis(5_100)).await;
    let started = Instant::now();
    assert_not_ready_because(state, "media").await;

    assert!(
        started.elapsed() < Duration::from_millis(500),
        "no new check while the last one hangs"
    );
    assert_eq!(checks.load(Ordering::SeqCst), 1);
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

    // Each answer stands for 5 seconds, so a probe that came too early waits that long.
    let deadline = Instant::now() + Duration::from_secs(20);
    while get(app(state.clone()), "/api/ready").await.status() != StatusCode::OK {
        assert!(Instant::now() < deadline, "not ready after 20 seconds");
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
