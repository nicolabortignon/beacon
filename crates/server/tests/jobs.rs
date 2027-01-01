//! The job queue: de-duplication, jobs replaced by a newer one with the same key, claiming with
//! `SKIP LOCKED`, retries with backoff, failure after the last attempt, jobs put off without
//! using an attempt, and a worker that wakes when its own process adds a job.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use beacon_server::jobs::{self, Job, JobSignal, Ran};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

/// A job as stored, with its times as seconds from now by the database's clock.
#[derive(Debug, sqlx::FromRow)]
struct Stored {
    attempts: i32,
    /// Seconds until it's due.
    run_in: f64,
    /// Seconds its lock has left.
    locked_for: Option<f64>,
    last_error: Option<String>,
    failed_at: Option<OffsetDateTime>,
}

async fn stored(db: &PgPool, kind: &str) -> Vec<Stored> {
    sqlx::query_as(
        "select attempts, extract(epoch from run_at - now())::float8 as run_in, \
                extract(epoch from locked_until - now())::float8 as locked_for, \
                last_error, failed_at \
         from jobs where kind = $1 order by created_at, id",
    )
    .bind(kind)
    .fetch_all(db)
    .await
    .unwrap()
}

/// Makes every job due now, as if its backoff had passed.
async fn make_due(db: &PgPool) {
    sqlx::query("update jobs set run_at = now()")
        .execute(db)
        .await
        .unwrap();
}

async fn succeeding(_: Job) -> Result<Ran, String> {
    Ok(Ran::Done)
}

async fn failing(_: Job) -> Result<Ran, String> {
    Err("the site is down".to_owned())
}

async fn deferring(_: Job) -> Result<Ran, String> {
    Ok(Ran::Deferred {
        reason: "its author has fetched enough".to_owned(),
        wait: Duration::from_secs(90),
    })
}

/// The payloads of the jobs of `kind`, with their attempts and whether they're locked.
async fn payloads(db: &PgPool, kind: &str) -> Vec<(Value, i32, bool)> {
    sqlx::query_as(
        "select payload, attempts, locked_until is not null from jobs \
         where kind = $1 order by created_at, id",
    )
    .bind(kind)
    .fetch_all(db)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_job_runs_with_its_payload_and_is_deleted(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &json!({"url": "https://a.test/"}), None)
        .await
        .unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));

    let ran = jobs::run_next(&db, |job| {
        let seen = seen.clone();
        async move {
            seen.lock()
                .unwrap()
                .push((job.kind, job.payload, job.attempts));
            Ok(Ran::Done)
        }
    })
    .await
    .unwrap();

    assert!(ran);
    assert_eq!(
        *seen.lock().unwrap(),
        [("test.kind".to_owned(), json!({"url": "https://a.test/"}), 1)]
    );
    assert!(stored(&db, "test.kind").await.is_empty());
    assert!(
        !jobs::run_next(&db, succeeding).await.unwrap(),
        "nothing left"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn jobs_with_the_same_key_are_kept_once(db: PgPool) {
    let payload = json!({"url": "https://a.test/"});

    let first = jobs::enqueue(&db, "test.kind", &payload, Some("https://a.test/")).await;
    let again = jobs::enqueue(&db, "test.kind", &payload, Some("https://a.test/")).await;
    let other = jobs::enqueue(&db, "test.kind", &payload, Some("https://b.test/")).await;

    assert_eq!(
        (first.unwrap(), again.unwrap(), other.unwrap()),
        (true, false, true)
    );
    assert_eq!(stored(&db, "test.kind").await.len(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn failures_are_retried_later_and_later(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &Value::Null, None)
        .await
        .unwrap();

    assert!(jobs::run_next(&db, failing).await.unwrap());
    let after_one = &stored(&db, "test.kind").await[0];
    assert_eq!(after_one.attempts, 1);
    assert_eq!(after_one.last_error.as_deref(), Some("the site is down"));
    assert_eq!(after_one.locked_for, None);
    assert_eq!(after_one.failed_at, None);
    let wait = after_one.run_in;
    assert!((55.0..=60.0).contains(&wait), "30 s × 2¹, got {wait}");
    assert!(
        !jobs::run_next(&db, succeeding).await.unwrap(),
        "not due until then"
    );

    make_due(&db).await;
    assert!(jobs::run_next(&db, failing).await.unwrap());
    let wait = stored(&db, "test.kind").await[0].run_in;
    assert!((115.0..=120.0).contains(&wait), "30 s × 2², got {wait}");

    sqlx::query("update jobs set attempts = 8, run_at = now()")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("update jobs set max_attempts = 20")
        .execute(&db)
        .await
        .unwrap();
    assert!(jobs::run_next(&db, failing).await.unwrap());
    let wait = stored(&db, "test.kind").await[0].run_in;
    assert!(
        (3595.0..=3600.0).contains(&wait),
        "at most an hour, got {wait}"
    );

    make_due(&db).await;
    assert!(jobs::run_next(&db, succeeding).await.unwrap());
    assert!(
        stored(&db, "test.kind").await.is_empty(),
        "a retry that works"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_job_put_off_waits_as_long_as_it_asks_without_using_an_attempt(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &Value::Null, Some("key"))
        .await
        .unwrap();

    assert!(jobs::run_next(&db, deferring).await.unwrap());
    let put_off = &stored(&db, "test.kind").await[0];
    assert_eq!(put_off.attempts, 0, "not an attempt");
    assert_eq!(
        put_off.last_error.as_deref(),
        Some("its author has fetched enough")
    );
    assert_eq!((put_off.locked_for, put_off.failed_at), (None, None));
    let wait = put_off.run_in;
    assert!((85.0..=90.0).contains(&wait), "as asked, got {wait}");
    assert!(
        !jobs::run_next(&db, succeeding).await.unwrap(),
        "not due until then"
    );

    // However often it's put off, it never fails for good, and failed attempts still count.
    for _ in 0..10 {
        make_due(&db).await;
        assert!(jobs::run_next(&db, deferring).await.unwrap());
    }
    make_due(&db).await;
    assert!(jobs::run_next(&db, failing).await.unwrap());
    make_due(&db).await;
    assert!(jobs::run_next(&db, deferring).await.unwrap());
    let still = &stored(&db, "test.kind").await[0];
    assert_eq!((still.attempts, still.failed_at), (1, None));

    make_due(&db).await;
    assert!(jobs::run_next(&db, succeeding).await.unwrap());
    assert!(stored(&db, "test.kind").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_newer_job_with_the_same_key_replaces_the_one_waiting(db: PgPool) {
    let first = json!({"url": "https://a.test/"});
    let newer = json!({"url": "https://b.test/"});
    jobs::enqueue_replacing(&db, "test.kind", &first, "post:1")
        .await
        .unwrap();
    jobs::enqueue_replacing(&db, "test.kind", &json!({"other": true}), "post:2")
        .await
        .unwrap();
    make_due(&db).await;
    assert!(jobs::run_next(&db, failing).await.unwrap());
    assert!(jobs::run_next(&db, deferring).await.unwrap());

    jobs::enqueue_replacing(&db, "test.kind", &newer, "post:1")
        .await
        .unwrap();

    let jobs = payloads(&db, "test.kind").await;
    assert_eq!(jobs.len(), 2, "one per key: {jobs:?}");
    assert!(
        jobs.contains(&(newer, 0, false)),
        "replaced, with its attempts started over: {jobs:?}"
    );
    let waits: Vec<f64> = stored(&db, "test.kind")
        .await
        .iter()
        .map(|job| job.run_in)
        .collect();
    assert!(
        waits.iter().all(|wait| *wait > 50.0),
        "a replaced job waits as long as the one it replaced: {waits:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_same_job_again_leaves_the_running_one_alone(db: PgPool) {
    let payload = json!({"url": "https://a.test/"});
    jobs::enqueue_replacing(&db, "test.kind", &payload, "post:1")
        .await
        .unwrap();

    let (replacing, same) = (db.clone(), payload.clone());
    let ran = jobs::run_next(&db, move |_| async move {
        // An edit that keeps the post's link, while its fetch runs.
        jobs::enqueue_replacing(&replacing, "test.kind", &same, "post:1")
            .await
            .unwrap();
        let locked: bool = sqlx::query_scalar("select locked_until is not null from jobs")
            .fetch_one(&replacing)
            .await
            .unwrap();
        assert!(locked, "still this run's, so no one else claims it");
        Ok(Ran::Done)
    })
    .await
    .unwrap();

    assert!(ran);
    assert!(
        payloads(&db, "test.kind").await.is_empty(),
        "the run's success finished it: nothing runs twice"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_job_replaced_while_it_runs_comes_back_with_its_new_payload(db: PgPool) {
    let first = json!({"url": "https://a.test/"});
    let newer = json!({"url": "https://b.test/"});
    jobs::enqueue_replacing(&db, "test.kind", &first, "post:1")
        .await
        .unwrap();

    let (replacing, payload) = (db.clone(), newer.clone());
    let ran = jobs::run_next(&db, move |_| async move {
        jobs::enqueue_replacing(&replacing, "test.kind", &payload, "post:1")
            .await
            .unwrap();
        Ok(Ran::Done)
    })
    .await
    .unwrap();

    assert!(ran);
    assert_eq!(
        payloads(&db, "test.kind").await,
        [(newer.clone(), 0, false)],
        "the old run's success didn't take the new job with it"
    );
    let seen = Arc::new(Mutex::new(None));
    let saw = seen.clone();
    assert!(
        jobs::run_next(&db, move |job| async move {
            *saw.lock().unwrap() = Some(job.payload);
            Ok(Ran::Done)
        })
        .await
        .unwrap()
    );
    assert_eq!(*seen.lock().unwrap(), Some(newer));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_job_fails_for_good_after_its_last_attempt(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &Value::Null, Some("key"))
        .await
        .unwrap();

    for _ in 0..5 {
        make_due(&db).await;
        assert!(jobs::run_next(&db, failing).await.unwrap());
    }

    let job = &stored(&db, "test.kind").await[0];
    assert_eq!(job.attempts, 5);
    assert!(job.failed_at.is_some());
    make_due(&db).await;
    assert!(
        !jobs::run_next(&db, succeeding).await.unwrap(),
        "failed jobs aren't run"
    );
    let again = jobs::enqueue(&db, "test.kind", &Value::Null, Some("key"))
        .await
        .unwrap();
    assert!(again, "a failed job no longer holds its key");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_claimed_job_is_skipped_until_its_lock_expires(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &Value::Null, None)
        .await
        .unwrap();

    let claimed = jobs::claim(&db).await.unwrap().expect("a due job");
    assert_eq!(claimed.attempts, 1);
    let locked = stored(&db, "test.kind").await[0].locked_for.unwrap();
    assert!(
        (295.0..=300.0).contains(&locked),
        "locked for 5 minutes, got {locked}"
    );
    assert!(
        jobs::claim(&db).await.unwrap().is_none(),
        "another worker skips it"
    );

    // Its worker stopped: once the lock expires, another worker takes it.
    sqlx::query("update jobs set locked_until = now() - interval '1 second'")
        .execute(&db)
        .await
        .unwrap();
    let retried = jobs::claim(&db).await.unwrap().expect("claimable again");
    assert_eq!((retried.id, retried.attempts), (claimed.id, 2));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_job_whose_last_attempt_never_finished_is_marked_failed(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &Value::Null, None)
        .await
        .unwrap();
    sqlx::query("update jobs set attempts = max_attempts")
        .execute(&db)
        .await
        .unwrap();

    let ran = jobs::run_next(&db, |_| async { panic!("not run again") })
        .await
        .unwrap();

    assert!(ran);
    let job = &stored(&db, "test.kind").await[0];
    assert!(job.failed_at.is_some());
    assert_eq!(
        job.last_error.as_deref(),
        Some("the worker stopped during the last attempt")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_worker_wakes_as_soon_as_its_process_adds_a_job(db: PgPool) {
    let signal = JobSignal::default();
    let (done, mut finished) = tokio::sync::mpsc::unbounded_channel::<Uuid>();
    // It polls only once an hour here, so only the signal can get the job run in time.
    let worker = tokio::spawn(jobs::work_with(
        db.clone(),
        signal.clone(),
        Duration::from_secs(3600),
        move |job| {
            let done = done.clone();
            async move {
                done.send(job.id).unwrap();
                Ok(Ran::Done)
            }
        },
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;

    jobs::enqueue(&db, "test.kind", &Value::Null, None)
        .await
        .unwrap();
    signal.wake();

    let ran = tokio::time::timeout(Duration::from_secs(10), finished.recv()).await;
    worker.abort();
    assert!(ran.is_ok(), "the job ran once the worker was woken");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_job_that_panics_counts_as_a_failed_attempt(db: PgPool) {
    jobs::enqueue(&db, "test.kind", &Value::Null, None)
        .await
        .unwrap();

    let ran = jobs::run_next(&db, |_| async { panic!("the parser blew up") })
        .await
        .unwrap();

    assert!(ran);
    let stored = stored(&db, "test.kind").await;
    let [job] = &stored[..] else {
        panic!("one job: {stored:?}")
    };
    assert_eq!(job.attempts, 1);
    assert!(
        job.last_error
            .as_deref()
            .is_some_and(|error| error.contains("the parser blew up")),
        "{job:?}"
    );
    assert!(
        job.failed_at.is_none() && job.run_in > 0.0,
        "retried later: {job:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_worker_goes_on_after_a_job_panics(db: PgPool) {
    let signal = JobSignal::default();
    let (done, mut finished) = tokio::sync::mpsc::unbounded_channel::<String>();
    let worker = tokio::spawn(jobs::work_with(
        db.clone(),
        signal.clone(),
        Duration::from_millis(50),
        move |job| {
            let done = done.clone();
            async move {
                assert_ne!(job.kind, "test.boom", "this job panics");
                done.send(job.kind).unwrap();
                Ok(Ran::Done)
            }
        },
    ));

    for kind in ["test.boom", "test.ok"] {
        jobs::enqueue(&db, kind, &Value::Null, None).await.unwrap();
    }
    signal.wake();

    let ran = tokio::time::timeout(Duration::from_secs(10), finished.recv()).await;
    worker.abort();
    assert_eq!(ran.ok().flatten().as_deref(), Some("test.ok"));
    assert_eq!(stored(&db, "test.boom").await[0].attempts, 1);
}
