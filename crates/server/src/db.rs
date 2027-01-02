//! Postgres: connecting, embedded migrations and the readiness check.

use std::time::Duration;

use sqlx::migrate::{MigrateError, Migrator};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{Connection, PgConnection, PgPool};
use tokio::task::JoinHandle;

use crate::AppState;

/// The migrations in `crates/server/migrations`, embedded at compile time.
pub static MIGRATOR: Migrator = sqlx::migrate!();

const MAX_CONNECTIONS: u32 = 20;
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);
const READY_TIMEOUT: Duration = Duration::from_secs(2);
const FIRST_RETRY_DELAY: Duration = Duration::from_millis(500);
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);

/// Begins a transaction that reads the database as it was at one moment, for an answer made of
/// several queries that must agree (a post's reaction count and its faces, say), as
/// `conn.begin_with(READ_SNAPSHOT)`. Repeatable read, so every statement sees the snapshot the
/// first one took; read only, so it takes no locks writers wait for and, in Postgres, can't fail
/// to serialise. It costs its `BEGIN` and `COMMIT`, and the snapshot held no longer than that.
pub const READ_SNAPSHOT: &str = "begin isolation level repeatable read, read only";

/// Why the database couldn't be used. Messages name the server and database, never the password.
#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("BEACON_DATABASE_URL isn't a valid Postgres URL: {0}")]
    InvalidUrl(sqlx::Error),
    #[error("can't connect to {server}: {error}")]
    Connect { server: String, error: sqlx::Error },
    #[error("can't connect to {server}: no answer within {} s", ACQUIRE_TIMEOUT.as_secs())]
    ConnectTimeout { server: String },
    #[error("can't apply the database migrations: {0}")]
    Migrate(MigrateError),
}

/// Parses a Postgres URL such as `postgres://beacon:beacon@localhost:5432/beacon`.
pub fn connect_options(url: &str) -> Result<PgConnectOptions, DbError> {
    let options: PgConnectOptions = url.parse().map_err(DbError::InvalidUrl)?;
    Ok(options.application_name("beacon-server"))
}

/// Connects to Postgres and applies any pending migrations.
pub async fn connect_and_migrate(url: &str) -> Result<PgPool, DbError> {
    connect_and_migrate_with(connect_options(url)?).await
}

async fn connect_and_migrate_with(options: PgConnectOptions) -> Result<PgPool, DbError> {
    let server = describe(&options);
    // Check with one direct connection first: a pool retries refused connections until its
    // acquire timeout, then reports only "pool timed out", hiding the cause and delaying the
    // next attempt.
    let connecting = PgConnection::connect_with(&options);
    match tokio::time::timeout(ACQUIRE_TIMEOUT, connecting).await {
        Ok(Ok(connection)) => {
            // Ignored: the server answered, which is all this connection was for.
            let _ = connection.close().await;
        }
        Ok(Err(error)) => return Err(DbError::Connect { server, error }),
        Err(_) => return Err(DbError::ConnectTimeout { server }),
    }

    let pool = PgPoolOptions::new()
        .max_connections(MAX_CONNECTIONS)
        .acquire_timeout(ACQUIRE_TIMEOUT)
        .connect_lazy_with(options);
    if let Err(error) = MIGRATOR.run(&pool).await {
        pool.close().await;
        return Err(DbError::Migrate(error));
    }
    Ok(pool)
}

/// `database beacon on localhost:5432`: where to look, without credentials.
fn describe(options: &PgConnectOptions) -> String {
    format!(
        "database {} on {}:{}",
        options.get_database().unwrap_or("(default)"),
        options.get_host(),
        options.get_port()
    )
}

/// Connects and migrates in the background, retrying with exponential backoff (at most 30 s
/// apart), then hands the pool to `state`. The task ends once the database is ready.
pub fn spawn_connect_loop(state: AppState, options: PgConnectOptions) -> JoinHandle<()> {
    tokio::spawn(connect_loop(state, options))
}

/// Connects and migrates, retrying with exponential backoff (at most 30 s apart), then hands
/// the pool to `state`. Returns once the database is ready.
pub async fn connect_loop(state: AppState, options: PgConnectOptions) {
    let mut delays = retry_delays();
    loop {
        match connect_and_migrate_with(options.clone()).await {
            Ok(pool) => {
                tracing::info!("database connected and migrated");
                if state.set_db(pool).is_err() {
                    tracing::warn!("a database pool was already set; keeping it");
                }
                return;
            }
            Err(error) => {
                let delay = delays.next().unwrap_or(MAX_RETRY_DELAY);
                if matches!(error, DbError::Migrate(_)) {
                    tracing::error!(%error, retry_in = ?delay, "database not ready");
                } else {
                    tracing::warn!(%error, retry_in = ?delay, "database not ready");
                }
                tokio::time::sleep(delay).await;
            }
        }
    }
}

/// 0.5 s, 1 s, 2 s, … doubling up to 30 s.
fn retry_delays() -> impl Iterator<Item = Duration> {
    std::iter::successors(Some(FIRST_RETRY_DELAY), |delay| {
        Some((*delay * 2).min(MAX_RETRY_DELAY))
    })
}

/// Whether the database is connected, migrated and answers `SELECT 1` within 2 seconds.
pub async fn is_ready(state: &AppState) -> bool {
    let Some(pool) = state.db() else {
        return false;
    };
    match tokio::time::timeout(READY_TIMEOUT, sqlx::query("SELECT 1").execute(pool)).await {
        Ok(Ok(_)) => true,
        Ok(Err(error)) => {
            tracing::debug!(%error, "readiness query failed");
            false
        }
        Err(_) => {
            tracing::debug!("readiness query timed out");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_delays_double_up_to_thirty_seconds() {
        let delays: Vec<Duration> = retry_delays().take(9).collect();

        assert_eq!(
            delays,
            [
                500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000
            ]
            .map(Duration::from_millis)
        );
    }

    #[test]
    fn invalid_urls_are_rejected() {
        assert!(matches!(
            connect_options("not a url"),
            Err(DbError::InvalidUrl(_))
        ));
    }
}
