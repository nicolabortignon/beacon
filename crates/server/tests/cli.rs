//! `beacon-server setup-token`: prints a new one-time setup token while setup is incomplete.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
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
