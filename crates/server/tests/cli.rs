//! The command line: `beacon-server setup-token` prints a new one-time setup token while setup is
//! incomplete, and `serve` refuses to start without a media directory it can write to or a media
//! worker it can run.
//!
//! The setup-token tests need Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

use std::process::Output;

use beacon_server::auth::token::hash_setup_token;
use sqlx::PgPool;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

/// The URL of the test's own database: `DATABASE_URL` with the database name swapped.
fn database_url(options: &PgConnectOptions) -> String {
    let base = std::env::var("DATABASE_URL").expect("DATABASE_URL is set for database tests");
    let base = base.split('?').next().unwrap_or_default();
    let (server, _) = base
        .rsplit_once('/')
        .expect("DATABASE_URL names a database");
    format!(
        "{server}/{}",
        options
            .get_database()
            .expect("sqlx::test names the database")
    )
}

async fn setup_token_command(url: &str) -> Output {
    let url = url.to_owned();
    tokio::task::spawn_blocking(move || {
        std::process::Command::new(env!("CARGO_BIN_EXE_beacon-server"))
            .arg("setup-token")
            .env("BEACON_DATABASE_URL", url)
            .output()
            .expect("the binary runs")
    })
    .await
    .unwrap()
}

async fn stored_hash(db: &PgPool) -> Option<Vec<u8>> {
    sqlx::query_scalar("select setup_token_hash from instance")
        .fetch_one(db)
        .await
        .unwrap()
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_command_prints_a_token_that_replaces_the_last(
    _: PgPoolOptions,
    options: PgConnectOptions,
) {
    let url = database_url(&options);

    let first = setup_token_command(&url).await;
    let second = setup_token_command(&url).await;

    assert!(first.status.success(), "{first:?}");
    let first = String::from_utf8(first.stdout).unwrap();
    let second = String::from_utf8(second.stdout).unwrap();
    assert_eq!(
        first.lines().count(),
        1,
        "stdout is the token alone: {first:?}"
    );
    let (first, second) = (first.trim(), second.trim());
    assert_eq!(first.split('-').count(), 6, "{first}");
    assert_ne!(first, second);
    let db = PgPoolOptions::new().connect_with(options).await.unwrap();
    let stored = stored_hash(&db).await;
    assert_eq!(
        stored,
        hash_setup_token(second).map(Vec::from),
        "the latest token counts"
    );
    assert_ne!(stored, hash_setup_token(first).map(Vec::from));
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_command_refuses_once_set_up(_: PgPoolOptions, options: PgConnectOptions) {
    let url = database_url(&options);
    setup_token_command(&url).await;
    let db = PgPoolOptions::new().connect_with(options).await.unwrap();
    sqlx::query("update instance set setup_completed_at = now(), setup_token_hash = null")
        .execute(&db)
        .await
        .unwrap();

    let output = setup_token_command(&url).await;

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("already set up"));
    assert_eq!(stored_hash(&db).await, None);
}

/// Runs `beacon-server serve` with `media_dir` as `BEACON_MEDIA_DIR` (unset for `None`), and
/// returns how it ended, or `None` if it was still running after 10 seconds.
async fn serve_with_media_dir(media_dir: Option<std::path::PathBuf>) -> Option<Output> {
    serve_with(media_dir, None).await
}

/// [`serve_with_media_dir`], with `worker` as `BEACON_MEDIA_WORKER` (unset for `None`). Stops
/// early, killing it, once it logs that it's listening.
async fn serve_with(
    media_dir: Option<std::path::PathBuf>,
    worker: Option<&'static str>,
) -> Option<Output> {
    tokio::task::spawn_blocking(move || {
        let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_beacon-server"));
        command
            .arg("serve")
            .env("BEACON_BIND", "127.0.0.1:0")
            .env_remove("BEACON_DATABASE_URL")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        match media_dir {
            Some(dir) => command.env("BEACON_MEDIA_DIR", dir),
            None => command.env_remove("BEACON_MEDIA_DIR"),
        };
        match worker {
            Some(path) => command.env("BEACON_MEDIA_WORKER", path),
            None => command.env_remove("BEACON_MEDIA_WORKER"),
        };
        let mut child = command.spawn().expect("the binary runs");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return Some(child.wait_with_output().unwrap());
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        child.kill().unwrap();
        child.wait().unwrap();
        None
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn serving_refuses_to_start_without_a_media_directory() {
    let output = serve_with_media_dir(None)
        .await
        .expect("the server refused to start");

    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("BEACON_MEDIA_DIR"), "{stderr}");
}

#[tokio::test]
async fn serving_refuses_to_start_when_the_media_directory_cannot_be_written() {
    let root = tempfile::tempdir().unwrap();
    let not_a_directory = root.path().join("media");
    std::fs::write(&not_a_directory, b"a file").unwrap();

    let output = serve_with_media_dir(Some(not_a_directory))
        .await
        .expect("the server refused to start");

    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("BEACON_MEDIA_DIR"), "{stderr}");
}

#[tokio::test]
async fn serving_refuses_to_start_without_its_media_worker() {
    let root = tempfile::tempdir().unwrap();
    let output = serve_with(
        Some(root.path().to_owned()),
        Some("/nonexistent/beacon-media-worker"),
    )
    .await
    .expect("the server refused to start");

    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("media worker"), "{stderr}");
    assert!(stderr.contains("BEACON_MEDIA_WORKER"), "{stderr}");
}

#[tokio::test]
async fn serving_checks_the_media_worker_next_to_it_before_listening() {
    let root = tempfile::tempdir().unwrap();
    let media_dir = root.path().to_owned();
    let output = tokio::task::spawn_blocking(move || {
        let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_beacon-server"))
            .arg("serve")
            .env("BEACON_BIND", "127.0.0.1:0")
            .env("BEACON_MEDIA_DIR", media_dir)
            .env("BEACON_LOG_FORMAT", "json")
            .env_remove("BEACON_DATABASE_URL")
            .env_remove("BEACON_MEDIA_WORKER")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("the binary runs");
        let stdout = std::io::BufReader::new(child.stdout.take().unwrap());
        let mut lines = Vec::new();
        for line in std::io::BufRead::lines(stdout) {
            let line = line.unwrap();
            let listening = line.contains("Beacon is listening");
            lines.push(line);
            if listening {
                break;
            }
        }
        child.kill().unwrap();
        child.wait().unwrap();
        lines
    })
    .await
    .unwrap();

    let ready = output
        .iter()
        .position(|line| line.contains("media worker ready"))
        .unwrap_or_else(|| panic!("no media worker ready line: {output:#?}"));
    let listening = output
        .iter()
        .position(|line| line.contains("Beacon is listening"))
        .expect("it listens");
    assert!(ready < listening, "the worker is checked first");
    assert!(
        output[ready].contains("beacon-media-worker"),
        "{}",
        output[ready]
    );
    assert!(
        output[ready].contains(r#""parent_environment_readable":false"#),
        "the worker can't read the server's environment: {}",
        output[ready]
    );
    if cfg!(target_os = "linux") {
        assert!(
            output[ready].contains(r#""address_space_enforced":true"#),
            "{}",
            output[ready]
        );
    }
}
