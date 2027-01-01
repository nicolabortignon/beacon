//! Background jobs: a queue in Postgres, worked in-process by every replica.
//!
//! - [`enqueue`] adds a job, unless one that hasn't failed already has the same kind and
//!   de-duplication key; [`enqueue_at`] does the same for a job due later. [`enqueue_replacing`]
//!   replaces that one instead: at most one job per key is ever waiting, and it's the newest.
//! - The worker ([`work`]) looks for due jobs every second, and at once when its own process adds
//!   one ([`JobSignal`]). It claims one job at a time with `FOR UPDATE SKIP LOCKED`, locking it
//!   for 5 minutes and counting the attempt.
//! - Success deletes the job. Failure records the error and retries it 30 s × 2^attempts later
//!   (at most an hour); after `max_attempts` the job is marked failed, and the clean-up job
//!   deletes it a week later.
//! - A job that can't run yet is put off ([`Ran::Deferred`]) for as long as it says, with the
//!   reason as its last error. The attempt isn't counted, so being put off never makes it fail
//!   for good.
//! - Each job runs in a task of its own: one that panics or runs past [`RUN_LIMIT`] is stopped and
//!   counted as a failed attempt, and the worker goes on.
//! - A job whose worker stopped mid-run is claimed again once its lock expires.

use std::any::Any;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use sqlx::{PgExecutor, PgPool};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::{AppState, link_previews, notifications};

/// Fetches a link preview into the cache for a post: `{url, account, post}`, charged to the
/// fetching ration of `account`, the post's author. One per post, replaced when the post's link
/// changes.
pub const LINK_PREVIEW_FETCH: &str = "link_preview.fetch";
/// How often the worker looks for due jobs when nothing wakes it.
pub const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// The longest a job may run: less than its 5-minute lock, so no other worker claims it while
/// it's still running.
pub const RUN_LIMIT: Duration = Duration::from_secs(4 * 60);

/// Wakes the worker of this process when it adds a job. Clones share the signal.
#[derive(Debug, Clone, Default)]
pub struct JobSignal(Arc<Notify>);

impl JobSignal {
    /// Tells the worker there's work, after the transaction that added it commits.
    pub fn wake(&self) {
        self.0.notify_one();
    }

    async fn woken(&self) {
        self.0.notified().await;
    }
}

/// Adds a job, due now, unless one that hasn't failed already has the same `kind` and
/// `dedupe_key`. Returns whether it was added. Call [`JobSignal::wake`] once it's committed.
pub async fn enqueue<'e>(
    db: impl PgExecutor<'e>,
    kind: &str,
    payload: &Value,
    dedupe_key: Option<&str>,
) -> Result<bool, sqlx::Error> {
    let added = sqlx::query(
        "insert into jobs (id, kind, payload, dedupe_key) values ($1, $2, $3, $4) \
         on conflict (kind, dedupe_key) where failed_at is null do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(kind)
    .bind(payload)
    .bind(dedupe_key)
    .execute(db)
    .await?
    .rows_affected();
    Ok(added == 1)
}

/// Adds a job, due at `run_at`, unless one that hasn't failed already has the same `kind` and
/// `dedupe_key`. Returns whether it was added. The worker finds it when it's due: no need to wake
/// it.
pub async fn enqueue_at<'e>(
    db: impl PgExecutor<'e>,
    kind: &str,
    payload: &Value,
    dedupe_key: Option<&str>,
    run_at: time::OffsetDateTime,
) -> Result<bool, sqlx::Error> {
    let added = sqlx::query(
        "insert into jobs (id, kind, payload, dedupe_key, run_at) values ($1, $2, $3, $4, $5) \
         on conflict (kind, dedupe_key) where failed_at is null do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(kind)
    .bind(payload)
    .bind(dedupe_key)
    .bind(run_at)
    .execute(db)
    .await?
    .rows_affected();
    Ok(added == 1)
}

/// Adds a job, due now, or replaces the one with the same `kind` and `key` that hasn't failed
/// when its payload differs: it gets `payload`, and starts over as a new job with no attempts,
/// though no sooner than the one it replaces was due. A run of the old payload still going on
/// can't delete or reschedule the new one. The same payload again leaves the job as it is,
/// running or not. Call [`JobSignal::wake`] once it's committed.
pub async fn enqueue_replacing<'e>(
    db: impl PgExecutor<'e>,
    kind: &str,
    payload: &Value,
    key: &str,
) -> Result<(), sqlx::Error> {
    // A new ID, because a run in progress finishes its job by ID.
    sqlx::query(
        "insert into jobs (id, kind, payload, dedupe_key) values ($1, $2, $3, $4) \
         on conflict (kind, dedupe_key) where failed_at is null do update set \
             id = excluded.id, payload = excluded.payload, attempts = 0, last_error = null, \
             locked_until = null \
         where jobs.payload is distinct from excluded.payload",
    )
    .bind(Uuid::now_v7())
    .bind(kind)
    .bind(payload)
    .bind(key)
    .execute(db)
    .await
    .map(drop)
}

/// How a job's run went, short of failing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ran {
    /// It's done: the job is deleted.
    Done,
    /// It can't run yet, for `reason`: it's tried again `wait` from now, and this attempt isn't
    /// counted.
    Deferred { reason: String, wait: Duration },
}

/// A job claimed by this worker.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Job {
    pub id: Uuid,
    pub kind: String,
    pub payload: Value,
    /// Attempts so far, this one included.
    pub attempts: i32,
    pub max_attempts: i32,
}

/// Claims the next due job that no other worker holds, locking it for 5 minutes and counting
/// the attempt.
pub async fn claim(db: &PgPool) -> Result<Option<Job>, sqlx::Error> {
    sqlx::query_as(
        "update jobs set attempts = attempts + 1, locked_until = now() + interval '5 minutes' \
         where id = ( \
             select id from jobs \
             where failed_at is null and run_at <= now() \
               and (locked_until is null or locked_until <= now()) \
             order by run_at, id limit 1 \
             for update skip locked) \
         returning id, kind, payload, attempts, max_attempts",
    )
    .fetch_optional(db)
    .await
}

/// A job that ran: deleted.
async fn succeed(db: &PgPool, job: &Job) -> Result<(), sqlx::Error> {
    sqlx::query("delete from jobs where id = $1")
        .bind(job.id)
        .execute(db)
        .await
        .map(drop)
}

/// A job that failed: retried 30 s × 2^attempts from now (at most an hour), or marked failed
/// after its last attempt.
async fn fail(db: &PgPool, job: &Job, error: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update jobs set locked_until = null, last_error = $2, \
                run_at = now() + least(interval '1 hour', \
                                       interval '30 seconds' * power(2, attempts)), \
                failed_at = case when attempts >= max_attempts then now() end \
         where id = $1",
    )
    .bind(job.id)
    .bind(error)
    .execute(db)
    .await
    .map(drop)
}

/// A job put off: tried again `wait` from now, without counting the attempt it was claimed for.
async fn defer(db: &PgPool, job: &Job, reason: &str, wait: Duration) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update jobs set attempts = attempts - 1, locked_until = null, last_error = $2, \
                run_at = now() + make_interval(secs => $3) \
         where id = $1",
    )
    .bind(job.id)
    .bind(reason)
    .bind(wait.as_secs_f64())
    .execute(db)
    .await
    .map(drop)
}

/// A job running in its own task, stopped when whoever waits for it goes away or gives up.
struct Running(tokio::task::JoinHandle<Result<Ran, String>>);

impl Drop for Running {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// What a panic said.
fn panic_message(payload: &(dyn Any + Send)) -> &str {
    payload
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("no message")
}

/// Runs the next due job, if there is one, with `run`, in a task of its own. Returns whether a
/// job was claimed.
pub async fn run_next<F, Fut>(db: &PgPool, run: F) -> Result<bool, sqlx::Error>
where
    F: FnOnce(Job) -> Fut,
    Fut: Future<Output = Result<Ran, String>> + Send + 'static,
{
    let Some(job) = claim(db).await? else {
        return Ok(false);
    };
    if job.attempts > job.max_attempts {
        // Its last attempt's worker stopped before it could say how it went.
        fail(db, &job, "the worker stopped during the last attempt").await?;
        return Ok(true);
    }
    let mut running = Running(tokio::spawn(run(job.clone())));
    let outcome = match tokio::time::timeout(RUN_LIMIT, &mut running.0).await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(stopped)) if stopped.is_panic() => Err(format!(
            "panicked: {}",
            panic_message(stopped.into_panic().as_ref())
        )),
        Ok(Err(stopped)) => Err(format!("stopped: {stopped}")),
        Err(_) => Err(format!("took longer than {} s", RUN_LIMIT.as_secs())),
    };
    drop(running);
    match outcome {
        Ok(Ran::Done) => succeed(db, &job).await?,
        Ok(Ran::Deferred { reason, wait }) => {
            tracing::info!(
                kind = job.kind,
                reason,
                wait_s = wait.as_secs(),
                "job put off"
            );
            defer(db, &job, &reason, wait).await?;
        }
        Err(error) => {
            tracing::warn!(kind = job.kind, attempts = job.attempts, %error, "job failed");
            fail(db, &job, &error).await?;
        }
    }
    Ok(true)
}

/// Works jobs with `run` until dropped: every `interval`, and whenever `signal` wakes it. After
/// a job it looks for the next one straight away.
pub async fn work_with<F, Fut>(db: PgPool, signal: JobSignal, interval: Duration, run: F)
where
    F: Fn(Job) -> Fut,
    Fut: Future<Output = Result<Ran, String>> + Send + 'static,
{
    loop {
        match run_next(&db, &run).await {
            Ok(true) => continue,
            Ok(false) => {}
            Err(error) => tracing::warn!(%error, "can't look for jobs"),
        }
        tokio::select! {
            () = signal.woken() => {}
            () = tokio::time::sleep(interval) => {}
        }
    }
}

/// Runs the next due job of any kind, as the worker does. Returns whether one was claimed.
pub async fn run_next_job(state: &AppState, db: &PgPool) -> Result<bool, sqlx::Error> {
    run_next(db, |job| run(state.clone(), job)).await
}

/// The server's worker: runs each kind of job until dropped.
pub async fn work(state: AppState, db: PgPool) {
    let signal = state.jobs().clone();
    work_with(db, signal, POLL_INTERVAL, |job| run(state.clone(), job)).await;
}

/// Runs one job of any kind.
async fn run(state: AppState, job: Job) -> Result<Ran, String> {
    match job.kind.as_str() {
        LINK_PREVIEW_FETCH => link_previews::run_fetch_job(&state, &job.payload).await,
        notifications::POLL_NOTIFY_CLOSED => {
            notifications::run_poll_closed_job(&state, &job.payload).await
        }
        other => Err(format!("no worker knows the job kind {other:?}")),
    }
}
