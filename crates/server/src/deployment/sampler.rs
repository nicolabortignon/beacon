//! The sampler: once a minute, what the server uses and stores goes into `deployment_samples`.
//!
//! - **Every process** wakes every minute (at start, then each minute) and reads the host, so its
//!   CPU percentages always have a recent reading to measure from.
//! - **One writes.** In one transaction, it takes an advisory lock ([`LOCK`],
//!   `pg_try_advisory_xact_lock`); a process that doesn't get it skips that minute. The row's time
//!   is Postgres's minute (UTC) and `(resolution, at)` is the key, inserted `on conflict do
//!   nothing`, so processes taking turns within a minute still write one row.
//! - **Rolled up and trimmed** in the same transaction: every complete hour with minute rows and
//!   no hourly row becomes one (averages of what swings, the last value of what accumulates),
//!   then minute rows past [`MINUTES_KEPT`] and hourly rows past [`HOURS_KEPT`] go. The table
//!   holds at most 2,881 minute rows and 2,161 hourly ones.
//! - **The release history:** on a process's first successful run, its version and commit go
//!   into `deployments` unless the newest row already has them; the newest [`RELEASES_KEPT`] stay.
//! - **Failures are logged once** ([`Failures`]), and once more when sampling works again.

use std::time::{Duration, Instant};

use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;

use super::{CpuGauge, DatabaseFigures, Figures, big, database_figures, started_at};
use crate::{AppState, VERSION};

/// How often the sampler runs.
pub const INTERVAL: Duration = Duration::from_secs(60);
/// The advisory lock that lets one process at a time sample: the bytes of "beacon.n".
pub const LOCK: i64 = 0x6265_6163_6f6e_2e6e;
/// How long one-minute samples are kept.
pub const MINUTES_KEPT: Duration = Duration::from_secs(48 * 60 * 60);
/// How long hourly samples are kept.
pub const HOURS_KEPT: Duration = Duration::from_secs(90 * 24 * 60 * 60);
/// How many releases `deployments` keeps.
pub const RELEASES_KEPT: i64 = 50;

/// The figures of a sample, in the order [`COLUMNS`] names them.
macro_rules! columns {
    () => {
        "memory_used_bytes, process_memory_bytes, cpu_percent, threads, realtime_connections, \
         database_connections, database_bytes, media_bytes, media_files, volume_free_bytes, \
         volume_total_bytes, people_active, people_total, groups_total, posts_total, \
         messages_total"
    };
}

/// The figures of many samples as one, in [`columns!`]'s order: averages for what swings (memory,
/// CPU, threads, connections), the last value for what accumulates (sizes, space, counts).
macro_rules! aggregates {
    () => {
        "avg(memory_used_bytes)::bigint as memory_used_bytes, \
         avg(process_memory_bytes)::bigint as process_memory_bytes, \
         avg(cpu_percent) as cpu_percent, \
         avg(threads)::integer as threads, \
         avg(realtime_connections)::integer as realtime_connections, \
         avg(database_connections)::integer as database_connections, \
         (array_agg(database_bytes order by at desc) \
             filter (where database_bytes is not null))[1] as database_bytes, \
         (array_agg(media_bytes order by at desc) \
             filter (where media_bytes is not null))[1] as media_bytes, \
         (array_agg(media_files order by at desc) \
             filter (where media_files is not null))[1] as media_files, \
         (array_agg(volume_free_bytes order by at desc) \
             filter (where volume_free_bytes is not null))[1] as volume_free_bytes, \
         (array_agg(volume_total_bytes order by at desc) \
             filter (where volume_total_bytes is not null))[1] as volume_total_bytes, \
         (array_agg(people_active order by at desc) \
             filter (where people_active is not null))[1] as people_active, \
         (array_agg(people_total order by at desc) \
             filter (where people_total is not null))[1] as people_total, \
         (array_agg(groups_total order by at desc) \
             filter (where groups_total is not null))[1] as groups_total, \
         (array_agg(posts_total order by at desc) \
             filter (where posts_total is not null))[1] as posts_total, \
         (array_agg(messages_total order by at desc) \
             filter (where messages_total is not null))[1] as messages_total"
    };
}
pub(super) use aggregates;

/// What a run did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sampled {
    /// It held the lock and wrote (or found this minute's row already written).
    Recorded,
    /// Another process held the lock: nothing was written.
    Skipped,
}

/// Samples once. `cpu` is this process's sampler gauge: its percentage covers the time since the
/// last run, normally a minute.
pub async fn sample_once(
    state: &AppState,
    db: &PgPool,
    cpu: &mut CpuGauge,
) -> Result<Sampled, sqlx::Error> {
    let deployment = state.deployment();
    let host = deployment.read_host(state.media()).await;
    let at = Instant::now();
    let cpu_percent = match host
        .as_ref()
        .and_then(|(reading, _)| reading.cpu_time.map(|used| (used, reading.cpu_cores)))
    {
        Some((used, cores)) => cpu.observe(at, used, cores),
        None => {
            cpu.reset();
            None
        }
    };
    // Keeps the page's gauge within a minute of a reading, whoever holds the lock.
    if let Some((reading, _)) = &host {
        deployment.observe_cpu(at, reading);
    }

    let mut tx = db.begin().await?;
    let locked: bool = sqlx::query_scalar("select pg_try_advisory_xact_lock($1)")
        .bind(LOCK)
        .fetch_one(&mut *tx)
        .await?;
    if !locked {
        return Ok(Sampled::Skipped);
    }
    let recording_release = !deployment.release_recorded();
    if recording_release {
        record_release(&mut tx, state.commit(), started_at(state)).await?;
    }
    let database = database_figures(&mut *tx).await?;
    let figures = Figures::new(state, db, host, cpu_percent, database);
    insert(&mut tx, &figures).await?;
    roll_up_and_trim(&mut tx).await?;
    tx.commit().await?;
    if recording_release {
        deployment.set_release_recorded();
    }
    Ok(Sampled::Recorded)
}

/// Adds this server's release to `deployments`, unless the newest row is already it, and keeps
/// the newest [`RELEASES_KEPT`].
async fn record_release(
    conn: &mut PgConnection,
    commit: &str,
    started_at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into deployments (version, commit, started_at) \
         select $1, $2, $3 \
         where not exists ( \
             select 1 from (select version, commit from deployments \
                            order by started_at desc, id desc limit 1) newest \
             where newest.version = $1 and newest.commit = $2)",
    )
    .bind(VERSION)
    .bind(commit)
    .bind(started_at)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "delete from deployments where id not in ( \
             select id from deployments order by started_at desc, id desc limit $1)",
    )
    .bind(RELEASES_KEPT)
    .execute(&mut *conn)
    .await
    .map(drop)
}

/// This minute's row, unless another process wrote it already.
async fn insert(conn: &mut PgConnection, figures: &Figures) -> Result<(), sqlx::Error> {
    let host = &figures.host;
    let DatabaseFigures {
        database_bytes,
        media_bytes,
        media_files,
        people_active,
        people_total,
        groups_total,
        posts_total,
        messages_total,
    } = figures.database;
    sqlx::query(concat!(
        "insert into deployment_samples (resolution, at, ",
        columns!(),
        ") values ('minute', date_trunc('minute', now(), 'UTC'), \
                   $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) \
         on conflict do nothing"
    ))
    .bind(big(host.memory_used))
    .bind(big(host.process_memory))
    .bind(figures.cpu_percent)
    .bind(host.threads.map(small))
    .bind(small(figures.realtime_connections))
    .bind(small(figures.database_connections))
    .bind(database_bytes)
    .bind(media_bytes)
    .bind(media_files)
    .bind(big(figures.volume.free))
    .bind(big(figures.volume.total))
    .bind(people_active.map(small))
    .bind(people_total.map(small))
    .bind(groups_total.map(small))
    .bind(posts_total)
    .bind(messages_total)
    .execute(&mut *conn)
    .await
    .map(drop)
}

/// Rolls complete hours into hourly rows, then deletes what's past keeping.
async fn roll_up_and_trim(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    // Only hours after the newest hourly row: the primary key finds both ends.
    sqlx::query(concat!(
        "insert into deployment_samples (resolution, at, ",
        columns!(),
        ") select 'hour', date_trunc('hour', at, 'UTC') as hour, ",
        aggregates!(),
        " from deployment_samples \
          where resolution = 'minute' \
            and at < date_trunc('hour', now(), 'UTC') \
            and at >= coalesce( \
                (select max(at) + interval '1 hour' from deployment_samples \
                 where resolution = 'hour'), \
                '-infinity') \
          group by hour \
          on conflict do nothing"
    ))
    .execute(&mut *conn)
    .await?;
    for (resolution, kept) in [("minute", MINUTES_KEPT), ("hour", HOURS_KEPT)] {
        sqlx::query(
            "delete from deployment_samples \
             where resolution = $1 and at < now() - $2 * interval '1 second'",
        )
        .bind(resolution)
        .bind(i64::try_from(kept.as_secs()).unwrap_or(i64::MAX))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// A count for an `integer` column.
fn small<T: TryInto<i32>>(value: T) -> i32 {
    value.try_into().unwrap_or(i32::MAX)
}

/// What to log after a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Report {
    /// The first failure after working (or at start): log it.
    Failed,
    /// Working again after failing: say so.
    Recovered,
}

/// Remembers whether the sampler is failing, so a failure is logged once, not every minute.
#[derive(Debug, Default)]
pub struct Failures {
    failing: bool,
}

impl Failures {
    /// What to log after a run that `succeeded` or not: `None` when nothing changed.
    pub fn after(&mut self, succeeded: bool) -> Option<Report> {
        let was_failing = std::mem::replace(&mut self.failing, !succeeded);
        match (was_failing, succeeded) {
            (false, false) => Some(Report::Failed),
            (true, true) => Some(Report::Recovered),
            _ => None,
        }
    }
}

/// Samples at start, then every minute, until dropped. Each run is a task of its own, so one
/// that panics doesn't stop the next.
pub async fn run_every_minute(state: AppState, db: PgPool) {
    let mut ticks = tokio::time::interval(INTERVAL);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut cpu = CpuGauge::default();
    let mut failures = Failures::default();
    loop {
        ticks.tick().await;
        let (state, db) = (state.clone(), db.clone());
        let run = tokio::spawn(async move {
            let outcome = sample_once(&state, &db, &mut cpu).await;
            (cpu, outcome)
        });
        let outcome = match run.await {
            Ok((gauge, outcome)) => {
                cpu = gauge;
                outcome.map_err(|error| error.to_string())
            }
            Err(error) => {
                cpu = CpuGauge::default();
                Err(error.to_string())
            }
        };
        match (failures.after(outcome.is_ok()), outcome) {
            (Some(Report::Failed), Err(error)) => {
                tracing::warn!(%error, "can't sample deployment stats; trying every minute");
            }
            (Some(Report::Recovered), _) => {
                tracing::info!("sampling deployment stats again");
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_are_reported_once_and_recovery_once() {
        let mut failures = Failures::default();
        assert_eq!(failures.after(true), None);
        assert_eq!(failures.after(false), Some(Report::Failed));
        assert_eq!(failures.after(false), None);
        assert_eq!(failures.after(false), None);
        assert_eq!(failures.after(true), Some(Report::Recovered));
        assert_eq!(failures.after(true), None);
        assert_eq!(failures.after(false), Some(Report::Failed));
    }
}
