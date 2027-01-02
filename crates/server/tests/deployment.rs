//! The Current deployment page (Nunki) over HTTP, and its sampler run directly: who may see it,
//! where its numbers come from (made-up host files), ranges and their resolution, the cache, the
//! rate limit, and the sampler's rows, roll-ups, retention, lock and release history.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::time::Duration;

use axum::http::StatusCode;
use beacon_server::AppState;
use beacon_server::deployment::sampler::{self, LOCK, Sampled};
use beacon_server::deployment::{CpuGauge, Probe};
use common::accounts::{TestApp, test_media};
use common::groups::{Person, answer, code};
use common::media::PDF;
use serde_json::{Value, json};
use sqlx::PgPool;
use tempfile::TempDir;

const URI: &str = "/api/v1/admin/deployment";

const STATUS: &str = "Name:\tbeacon-server\nVmRSS:\t   81920 kB\nThreads:\t17\n";

fn write(dir: &Path, name: &str, text: &str) {
    let path = dir.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// A container's made-up cgroup and `/proc`: 200 MB used of a 1 GiB limit, 2 cores, 17 threads.
fn container_files() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "cgroup/memory.current", "300000000\n");
    write(
        dir.path(),
        "cgroup/memory.stat",
        "anon 5\ninactive_file 100000000\n",
    );
    write(dir.path(), "cgroup/memory.max", "1073741824\n");
    write(
        dir.path(),
        "cgroup/cpu.stat",
        "usage_usec 5000000\nuser_usec 1\n",
    );
    write(dir.path(), "cgroup/cpu.max", "200000 100000\n");
    write(dir.path(), "proc/self/status", STATUS);
    write(
        dir.path(),
        "proc/meminfo",
        "MemTotal:  8000000 kB\nMemFree:  7 kB\n",
    );
    dir
}

/// A server reading the host from `files`.
fn app_reading(db: PgPool, files: &Path) -> TestApp {
    TestApp::with_state(
        AppState::for_tests().with_deployment_probe(Probe::at(files)),
        db,
    )
}

async fn stats(app: &TestApp, by: &Person, range: &str) -> Value {
    let uri = if range.is_empty() {
        URI.to_owned()
    } else {
        format!("{URI}?range={range}")
    };
    let (status, body) = answer(app.send(by.get(&uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

fn keys(value: &Value) -> BTreeSet<&str> {
    value
        .as_object()
        .expect("an object")
        .keys()
        .map(String::as_str)
        .collect()
}

async fn scalar(db: &PgPool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(db).await.unwrap()
}

async fn sample(app: &TestApp) -> Sampled {
    sampler::sample_once(&app.state, &app.db, &mut CpuGauge::default())
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_see_it_and_members_are_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Bo Member", "member").await;

    stats(&app, &owner, "").await;
    stats(&app, &admin, "").await;
    let (status, problem) = code(app.send(member.get(URI)).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, _) = code(app.send(common::accounts::Call::get(URI)).await).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_numbers_come_from_the_host_the_volume_and_the_database(db: PgPool) {
    let files = container_files();
    let app = app_reading(db, files.path());
    let owner = app.organisation().await;
    let _admin = app.person("Ada Admin", "admin").await;
    let gone = app.person("Dee Parted", "member").await;
    app.deactivate(&gone).await;
    sqlx::query(
        "insert into users (email, display_name, org_role, status) \
         values ('new@example.com', 'New Person', 'member', 'invited')",
    )
    .execute(&app.db)
    .await
    .unwrap();
    app.upload(&owner, "notes.pdf", PDF).await;

    let body = stats(&app, &owner, "").await;

    assert_eq!(
        keys(&body),
        BTreeSet::from([
            "measuredAt",
            "release",
            "server",
            "disk",
            "activity",
            "series"
        ])
    );
    let release = &body["release"];
    assert_eq!(
        keys(release),
        BTreeSet::from([
            "version",
            "commit",
            "startedAt",
            "uptimeSeconds",
            "deployedAt"
        ])
    );
    assert_eq!(release["version"], beacon_server::VERSION);
    assert_eq!(release["commit"], "test");
    assert_eq!(release["startedAt"], app.state.started_at());
    assert!(release["uptimeSeconds"].as_i64().unwrap() >= 0);
    assert_eq!(release["deployedAt"], Value::Null, "nothing sampled yet");

    let server = &body["server"];
    assert_eq!(
        *server,
        json!({
            "scope": "container",
            "memoryUsedBytes": 200_000_000,
            "memoryLimitBytes": 1_073_741_824,
            "machineMemoryBytes": 8_000_000_i64 * 1024,
            "processMemoryBytes": 81_920 * 1024,
            // The first reading: nothing to measure from yet.
            "cpuPercent": null,
            "cpuCores": 2.0,
            "threads": 17,
            "realtimeConnections": 0,
            "databaseConnections": server["databaseConnections"],
        })
    );
    assert!(server["databaseConnections"].as_i64().unwrap() >= 1);

    let disk = &body["disk"];
    assert_eq!(
        keys(disk),
        BTreeSet::from([
            "databaseBytes",
            "mediaBytes",
            "mediaFiles",
            "volumeFreeBytes",
            "volumeTotalBytes"
        ])
    );
    assert!(disk["databaseBytes"].as_i64().unwrap() > 0);
    assert_eq!(disk["mediaBytes"], PDF.len());
    assert_eq!(disk["mediaFiles"], 1);
    let free = disk["volumeFreeBytes"].as_i64().unwrap();
    let total = disk["volumeTotalBytes"].as_i64().unwrap();
    assert!(0 < free && free <= total, "{disk}");

    let activity = &body["activity"];
    assert_eq!(
        keys(activity),
        BTreeSet::from(["peopleActive", "peopleTotal", "groups", "posts", "messages"])
    );
    // The owner and the admin are active; the deactivated person counts in the total, the
    // invited one nowhere.
    assert_eq!(activity["peopleActive"], 2);
    assert_eq!(activity["peopleTotal"], 3);
    assert_eq!(activity["groups"], 1, "the company group");
    assert!(activity["posts"].as_i64().unwrap() >= 0);
    assert!(activity["messages"].as_i64().unwrap() >= 0);

    let series = &body["series"];
    assert_eq!(series["range"], "24h");
    assert_eq!(series["stepSeconds"], 600);
    assert_eq!(series["points"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn figures_that_cannot_be_read_are_null(db: PgPool) {
    let nothing = tempfile::tempdir().unwrap();
    let media_root = tempfile::tempdir().unwrap();
    let media = test_media(media_root.path())
        .with_free_space(|| Err(std::io::ErrorKind::Unsupported.into()));
    let app = TestApp::with_state(
        AppState::for_tests()
            .with_deployment_probe(Probe::at(nothing.path()))
            .with_media(media),
        db,
    );
    let owner = app.organisation().await;

    let body = stats(&app, &owner, "").await;

    let server = &body["server"];
    assert_eq!(server["scope"], "process");
    for field in [
        "memoryUsedBytes",
        "memoryLimitBytes",
        "machineMemoryBytes",
        "processMemoryBytes",
        "cpuPercent",
        "cpuCores",
        "threads",
    ] {
        assert_eq!(server[field], Value::Null, "{field}");
    }
    assert_eq!(body["disk"]["volumeFreeBytes"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_answer_holds_no_secrets_paths_or_host_names(db: PgPool) {
    let files = container_files();
    let app = app_reading(db, files.path());
    let owner = app.organisation().await;
    sample(&app).await;
    let database: String = sqlx::query_scalar("select current_database()::text")
        .fetch_one(&app.db)
        .await
        .unwrap();
    let host = std::process::Command::new("hostname")
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .unwrap_or_default();

    let (status, body) = answer(app.send(owner.get(&format!("{URI}?range=1h"))).await).await;
    assert_eq!(status, StatusCode::OK);
    let text = body.to_string();

    let mut secrets = vec![
        database,
        app.media_root().display().to_string(),
        files.path().display().to_string(),
        "postgres://".to_owned(),
        "/var/lib".to_owned(),
        "/proc".to_owned(),
        "/sys".to_owned(),
    ];
    if let Ok(url) = std::env::var("DATABASE_URL") {
        secrets.push(url);
    }
    if host.len() > 3 {
        secrets.push(host);
    }
    for secret in secrets {
        assert!(!text.contains(&secret), "{secret:?} in {text}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_unknown_range_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    let (status, body) = answer(app.send(owner.get(&format!("{URI}?range=2w"))).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["code"], "validation_failed");
    assert_eq!(body["errors"][0]["field"], "range", "{body}");
}

/// Adds a minute (or hourly) sample at `at` (SQL, relative to now) with these figures.
async fn add_sample(
    db: &PgPool,
    resolution: &str,
    at: &str,
    memory: Option<i64>,
    database_bytes: Option<i64>,
) {
    sqlx::query(
        "insert into deployment_samples (resolution, at, memory_used_bytes, database_bytes, \
                                         cpu_percent) \
         values ($1, now() - ($2::text)::interval, $3, $4, 1.5)",
    )
    .bind(resolution)
    .bind(at)
    .bind(memory)
    .bind(database_bytes)
    .execute(db)
    .await
    .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_range_has_its_resolution_averaging_what_swings_and_keeping_the_last_size(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // Three minutes in one 10-minute bucket, about an hour ago, then one minute just now.
    sqlx::query(
        "insert into deployment_samples (resolution, at, memory_used_bytes, database_bytes) \
         select 'minute', b + make_interval(mins => n), 100 * (n + 1), \
                case when n = 2 then null else 10 * (n + 1) end \
         from (select date_bin('10 minutes', now() - interval '1 hour', \
                               timestamptz '2001-01-01 00:00:00+00') as b) base, \
              generate_series(0, 2) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    add_sample(&app.db, "minute", "30 seconds", Some(900), Some(90)).await;
    // Hourly rows: two in one 6-hour bucket 3 days ago, one 60 days ago, one 100 days ago
    // (past every range).
    sqlx::query(
        "insert into deployment_samples (resolution, at, memory_used_bytes, database_bytes) \
         select 'hour', b + make_interval(hours => n), 1000 * (n + 1), 7 * (n + 1) \
         from (select date_bin('6 hours', now() - interval '3 days', \
                               timestamptz '2001-01-01 00:00:00+00') as b) base, \
              generate_series(0, 1) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    add_sample(&app.db, "hour", "60 days", Some(5000), Some(50)).await;
    add_sample(&app.db, "hour", "100 days", Some(6000), Some(60)).await;

    let hour = stats(&app, &owner, "1h").await["series"].clone();
    assert_eq!(hour["range"], "1h");
    assert_eq!(hour["stepSeconds"], 60);
    let points = hour["points"].as_array().unwrap();
    // The hour-ago bucket may or may not fall inside the last hour; the latest minute does.
    assert_eq!(points.last().unwrap()["memoryUsedBytes"], 900);

    let day = stats(&app, &owner, "24h").await["series"].clone();
    assert_eq!(day["stepSeconds"], 600);
    let points = day["points"].as_array().unwrap();
    assert_eq!(points.len(), 2, "{day}");
    assert_eq!(points[0]["memoryUsedBytes"], 200, "the minutes' average");
    assert_eq!(points[0]["databaseBytes"], 20, "the last size measured");
    assert_eq!(points[1]["memoryUsedBytes"], 900);

    let week = stats(&app, &owner, "7d").await["series"].clone();
    assert_eq!(week["stepSeconds"], 3600);
    let points = week["points"].as_array().unwrap();
    assert_eq!(points.len(), 2, "hourly rows only: {week}");
    assert_eq!(points[0]["memoryUsedBytes"], 1000);
    assert_eq!(points[1]["memoryUsedBytes"], 2000);

    let month = stats(&app, &owner, "30d").await["series"].clone();
    assert_eq!(month["stepSeconds"], 21_600);
    let points = month["points"].as_array().unwrap();
    assert_eq!(points.len(), 1, "{month}");
    assert_eq!(points[0]["memoryUsedBytes"], 1500);
    assert_eq!(points[0]["databaseBytes"], 14);

    let quarter = stats(&app, &owner, "90d").await["series"].clone();
    assert_eq!(quarter["stepSeconds"], 86_400);
    let memory: Vec<&Value> = quarter["points"]
        .as_array()
        .unwrap()
        .iter()
        .map(|point| &point["memoryUsedBytes"])
        .collect();
    assert!(memory.contains(&&json!(5000)), "{quarter}");
    assert!(!memory.contains(&&json!(6000)), "past 90 days: {quarter}");

    // Every point has every figure.
    let point = &quarter["points"][0];
    assert_eq!(
        keys(point),
        BTreeSet::from([
            "at",
            "memoryUsedBytes",
            "processMemoryBytes",
            "cpuPercent",
            "threads",
            "realtimeConnections",
            "databaseConnections",
            "databaseBytes",
            "mediaBytes",
            "mediaFiles",
            "volumeFreeBytes",
            "volumeTotalBytes",
            "peopleActive",
            "peopleTotal",
            "groups",
            "posts",
            "messages"
        ])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_current_numbers_are_shared_for_a_few_seconds(db: PgPool) {
    let files = container_files();
    let app = app_reading(db, files.path());
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;

    let first = stats(&app, &owner, "").await;
    write(files.path(), "cgroup/memory.current", "900000000\n");
    let second = stats(&app, &admin, "7d").await;

    assert_eq!(second["measuredAt"], first["measuredAt"]);
    assert_eq!(second["server"]["memoryUsedBytes"], 200_000_000);
    assert_eq!(second["series"]["range"], "7d", "the series is always read");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reads_are_limited_to_30_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;

    for _ in 0..30 {
        stats(&app, &owner, "1h").await;
    }
    let (status, problem) = code(app.send(owner.get(URI)).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    stats(&app, &admin, "").await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_sampler_writes_one_row_a_minute_from_the_same_readers(db: PgPool) {
    let files = container_files();
    let app = app_reading(db, files.path());
    let owner = app.organisation().await;
    app.upload(&owner, "notes.pdf", PDF).await;

    assert_eq!(sample(&app).await, Sampled::Recorded);
    assert_eq!(sample(&app).await, Sampled::Recorded);

    #[derive(sqlx::FromRow, Debug)]
    struct Row {
        memory_used_bytes: Option<i64>,
        process_memory_bytes: Option<i64>,
        threads: Option<i32>,
        realtime_connections: Option<i32>,
        database_bytes: Option<i64>,
        media_bytes: Option<i64>,
        media_files: Option<i64>,
        volume_free_bytes: Option<i64>,
        volume_total_bytes: Option<i64>,
        people_active: Option<i32>,
        people_total: Option<i32>,
        groups_total: Option<i32>,
        on_the_minute: bool,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "select memory_used_bytes, process_memory_bytes, threads, realtime_connections, \
                database_bytes, media_bytes, media_files, volume_free_bytes, volume_total_bytes, \
                people_active, people_total, groups_total, \
                at = date_trunc('minute', at, 'UTC') as on_the_minute \
         from deployment_samples where resolution = 'minute'",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    // Two runs in the same minute write one row (unless the minute turned between them).
    assert!(matches!(rows.len(), 1 | 2), "{rows:?}");
    let row = &rows[0];
    assert!(row.on_the_minute);
    assert_eq!(row.memory_used_bytes, Some(200_000_000));
    assert_eq!(row.process_memory_bytes, Some(81_920 * 1024));
    assert_eq!(row.threads, Some(17));
    assert_eq!(row.realtime_connections, Some(0));
    assert!(row.database_bytes.is_some_and(|bytes| bytes > 0));
    assert_eq!(row.media_bytes, Some(PDF.len() as i64));
    assert_eq!(row.media_files, Some(1));
    assert!(row.volume_free_bytes.is_some() && row.volume_total_bytes.is_some());
    assert_eq!((row.people_active, row.people_total), (Some(1), Some(1)));
    assert_eq!(row.groups_total, Some(1));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn complete_hours_are_rolled_up_once(db: PgPool) {
    let app = TestApp::new(db);
    // Three hours ago: 60 minutes of memory 0..59 and database sizes 100..159, the last null.
    sqlx::query(
        "insert into deployment_samples (resolution, at, memory_used_bytes, cpu_percent, \
                                         threads, database_bytes, posts_total) \
         select 'minute', h + make_interval(mins => n), n, n / 2.0, n, \
                case when n = 59 then null else 100 + n end, 1000 + n \
         from (select date_trunc('hour', now() - interval '3 hours', 'UTC') as h) base, \
              generate_series(0, 59) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    // And this hour, not complete yet.
    add_sample(&app.db, "minute", "0 seconds", Some(5), Some(5)).await;

    sample(&app).await;
    sample(&app).await;

    #[derive(sqlx::FromRow, Debug, PartialEq)]
    struct Hour {
        memory_used_bytes: Option<i64>,
        cpu_percent: Option<f64>,
        threads: Option<i32>,
        database_bytes: Option<i64>,
        posts_total: Option<i64>,
        three_hours_ago: bool,
    }
    let hours: Vec<Hour> = sqlx::query_as(
        "select memory_used_bytes, cpu_percent, threads, database_bytes, posts_total, \
                at = date_trunc('hour', now() - interval '3 hours', 'UTC') as three_hours_ago \
         from deployment_samples where resolution = 'hour' order by at",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(
        hours,
        [Hour {
            // The average of 0..59 is 29.5, rounded.
            memory_used_bytes: Some(30),
            cpu_percent: Some(14.75),
            threads: Some(30),
            database_bytes: Some(158),
            posts_total: Some(1059),
            three_hours_ago: true,
        }]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn old_samples_go_and_the_table_stays_bounded(db: PgPool) {
    let app = TestApp::new(db);
    // Three days of minutes and 100 days of hours, up to two hours ago.
    sqlx::query(
        "insert into deployment_samples (resolution, at, memory_used_bytes) \
         select 'minute', date_trunc('minute', now(), 'UTC') - make_interval(mins => n), n \
         from generate_series(1, 3 * 24 * 60) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into deployment_samples (resolution, at, memory_used_bytes) \
         select 'hour', date_trunc('hour', now(), 'UTC') - make_interval(hours => n), n \
         from generate_series(2, 100 * 24) n",
    )
    .execute(&app.db)
    .await
    .unwrap();

    sample(&app).await;

    let minutes = scalar(
        &app.db,
        "select count(*) from deployment_samples where resolution = 'minute'",
    )
    .await;
    let hours = scalar(
        &app.db,
        "select count(*) from deployment_samples where resolution = 'hour'",
    )
    .await;
    assert!(minutes <= 48 * 60 + 1, "{minutes} minute rows");
    assert!(minutes >= 48 * 60 - 1, "{minutes} minute rows");
    assert!(hours <= 90 * 24 + 1, "{hours} hourly rows");
    let too_old = scalar(
        &app.db,
        "select count(*) from deployment_samples \
         where (resolution = 'minute' and at < now() - interval '48 hours') \
            or (resolution = 'hour' and at < now() - interval '90 days')",
    )
    .await;
    assert_eq!(too_old, 0);
    // The hour after the newest hourly row was rolled up from its minutes.
    let rolled = scalar(
        &app.db,
        "select count(*) from deployment_samples \
         where resolution = 'hour' and at = date_trunc('hour', now(), 'UTC') - interval '1 hour'",
    )
    .await;
    assert_eq!(rolled, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn one_process_samples_at_a_time(db: PgPool) {
    let app = TestApp::new(db);
    let mut other_process = app.db.acquire().await.unwrap();
    let held: bool = sqlx::query_scalar("select pg_try_advisory_lock($1)")
        .bind(LOCK)
        .fetch_one(&mut *other_process)
        .await
        .unwrap();
    assert!(held);

    assert_eq!(sample(&app).await, Sampled::Skipped);
    assert_eq!(
        scalar(&app.db, "select count(*) from deployment_samples").await,
        0
    );
    assert_eq!(scalar(&app.db, "select count(*) from deployments").await, 0);

    sqlx::query("select pg_advisory_unlock($1)")
        .bind(LOCK)
        .execute(&mut *other_process)
        .await
        .unwrap();
    drop(other_process);

    // Two processes at once: one row between them.
    let second = TestApp::with_state(AppState::for_tests(), app.db.clone());
    let (a, b) = tokio::join!(sample(&app), sample(&second));
    assert!(
        a == Sampled::Recorded || b == Sampled::Recorded,
        "{a:?} {b:?}"
    );
    let rows = scalar(
        &app.db,
        "select count(*) from deployment_samples where resolution = 'minute'",
    )
    .await;
    assert!(matches!(rows, 1 | 2), "one a minute: {rows}");
    let this_minute = scalar(
        &app.db,
        "select count(*) from deployment_samples \
         where resolution = 'minute' and at = date_trunc('minute', now(), 'UTC')",
    )
    .await;
    assert!(this_minute <= 1);
}

async fn releases(db: &PgPool) -> Vec<(String, String)> {
    sqlx::query_as("select version, commit from deployments order by started_at, id")
        .fetch_all(db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_release_is_recorded_once_and_tells_when_it_was_deployed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let version = beacon_server::VERSION.to_owned();

    sample(&app).await;
    sample(&app).await;
    assert_eq!(
        releases(&app.db).await,
        [(version.clone(), "test".to_owned())]
    );

    // The same release restarting isn't a new deployment.
    let restarted = TestApp::with_state(AppState::for_tests(), app.db.clone());
    sample(&restarted).await;
    assert_eq!(releases(&app.db).await.len(), 1);

    // The page says when it was deployed: when the first of its servers started. (A new state
    // has no cached numbers.)
    tokio::time::sleep(Duration::from_millis(5)).await;
    let reader = TestApp::with_state(AppState::for_tests(), app.db.clone());
    let body = stats(&reader, &owner, "").await;
    assert_eq!(body["release"]["deployedAt"], app.state.started_at());

    // Another commit, then back again (a rollback): each a deployment.
    let other = TestApp::with_state(AppState::new("other", "/nonexistent"), app.db.clone());
    sample(&other).await;
    let back = TestApp::with_state(AppState::for_tests(), app.db.clone());
    sample(&back).await;
    assert_eq!(
        releases(&app.db).await,
        [
            (version.clone(), "test".to_owned()),
            (version.clone(), "other".to_owned()),
            (version.clone(), "test".to_owned()),
        ]
    );
    let reader = TestApp::with_state(AppState::for_tests(), app.db.clone());
    let body = stats(&reader, &owner, "").await;
    assert_eq!(body["release"]["deployedAt"], back.state.started_at());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_release_history_keeps_its_newest_50(db: PgPool) {
    let app = TestApp::new(db);
    sqlx::query(
        "insert into deployments (version, commit, started_at) \
         select '0.0.' || n, 'c' || n, now() - make_interval(days => 100 - n) \
         from generate_series(1, 60) n",
    )
    .execute(&app.db)
    .await
    .unwrap();

    sample(&app).await;

    let kept = releases(&app.db).await;
    assert_eq!(kept.len(), 50);
    assert_eq!(kept[0], ("0.0.12".to_owned(), "c12".to_owned()));
    assert_eq!(kept[49].1, "test");
}

async fn totals(db: &PgPool) -> (i64, i64) {
    sqlx::query_as("select files, bytes from media_totals")
        .fetch_one(db)
        .await
        .unwrap()
}

async fn add_media(db: &PgPool, sizes: &[i64]) {
    sqlx::query(
        "insert into media (kind, name, content_type, size, storage_key) \
         select 'file', 'f', 'application/pdf', s, gen_random_uuid()::text from unnest($1) s",
    )
    .bind(sizes)
    .execute(db)
    .await
    .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn media_totals_follow_the_media_table(db: PgPool) {
    assert_eq!(totals(&db).await, (0, 0));

    add_media(&db, &[100, 200, 300]).await;
    add_media(&db, &[5]).await;
    assert_eq!(totals(&db).await, (4, 605));

    sqlx::query("delete from media where size >= 200")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(totals(&db).await, (2, 105));

    // Attaching and detaching don't touch the totals; a size change does.
    sqlx::query("update media set detached_at = now()")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(totals(&db).await, (2, 105));
    sqlx::query("update media set size = size * 2 where size = 100")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(totals(&db).await, (2, 205));

    // A rolled-back insert leaves them as they were.
    let mut tx = db.begin().await.unwrap();
    sqlx::query(
        "insert into media (kind, name, content_type, size, storage_key) \
         values ('file', 'f', 'application/pdf', 1000, 'k')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(totals(&db).await, (2, 205));

    sqlx::query("truncate media cascade")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(totals(&db).await, (0, 0));
}
