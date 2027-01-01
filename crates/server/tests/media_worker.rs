//! The media worker (Gienah): the real `beacon-media-worker` is contained, and uploads whose
//! worker crashes, hangs, writes too much or answers nonsense are refused with a 422 while the
//! server carries on. Uploads and link-preview images that go through the worker as they should
//! are tested in `images.rs`, `uploads.rs` and `link_previews.rs`; the supervisor's handling of
//! each failure in `media/sandbox.rs`.
//!
//! The upload tests need Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use beacon_media::worker::OPEN_FILES;
use beacon_server::AppState;
use beacon_server::media::PROCESSING_BUDGET;
use beacon_server::media::sandbox::{WORKER_NAME, Worker, WorkerError};
use common::accounts::{TestApp, test_media, test_worker};
use common::groups::answer;
use common::media::phone_photo;
use serde_json::json;
use sqlx::PgPool;

const MIB: u64 = 1024 * 1024;

#[tokio::test]
async fn the_worker_sees_no_environment_no_other_descriptors_and_its_limits() {
    // This process has an environment (cargo's variables at least, and the database URL when
    // it's set); the worker must see none of it.
    assert!(std::env::vars_os().count() > 0);
    // As the server does before it runs any: this test's process is then out of reach too.
    beacon_media::worker::shield_server().unwrap();
    let worker = test_worker();

    let check = worker.check().await.expect("the worker is contained");

    let report = check.report;
    assert_eq!(report.environment, 0);
    assert_eq!(report.descriptors, 3, "stdin, stdout and stderr only");
    assert_eq!(report.working_directory, "/");
    assert_eq!(report.core_bytes, 0);
    assert_eq!(report.file_bytes, 0);
    assert_eq!(report.open_files, OPEN_FILES);
    assert_eq!(report.cpu_seconds, 6, "the 5 s of a check, plus one");
    assert!(
        !report.parent_environment_readable,
        "nor can it read this process's environment through /proc"
    );
    if cfg!(target_os = "linux") {
        assert_eq!(report.address_space, 128 * MIB);
        assert_eq!(report.processes, 0);
        assert!(report.address_space_enforced);
    }
    assert!(check.took < Duration::from_secs(5), "{:?}", check.took);
}

#[tokio::test]
async fn a_worker_that_isnt_there_fails_its_check() {
    let worker = Worker::new("/nonexistent/beacon-media-worker");

    let error = worker.check().await.unwrap_err();

    assert!(matches!(error, WorkerError::Spawn { .. }), "{error:?}");
    assert!(error.is_servers_fault());
}

#[tokio::test]
async fn a_worker_that_isnt_contained_fails_its_check() {
    // A worker that reports a leaked descriptor and a directory it could write to.
    let dir = tempfile::tempdir().unwrap();
    let mut report = b"BMW1\x04".to_vec();
    for n in [128 * MIB, 3, 0, 0, OPEN_FILES, 0] {
        report.extend_from_slice(&n.to_le_bytes());
    }
    report.extend_from_slice(&0u32.to_le_bytes());
    report.extend_from_slice(&4u32.to_le_bytes());
    report.extend_from_slice(&4u16.to_le_bytes());
    report.extend_from_slice(b"/tmp");
    report.extend_from_slice(&[1, 0]);
    let worker = script(dir.path(), &printf(&report));

    let error = worker.check().await.unwrap_err();

    assert_eq!(
        error.to_string(),
        "the media worker isn't contained: it has 4 descriptors open, not 3; \
         its working directory is \"/tmp\""
    );
}

/// A worker that's a shell script in `dir`, running `body` with an empty environment.
fn script(dir: &Path, body: &str) -> Worker {
    let path = dir.join(WORKER_NAME);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    // Headers get time to spare on a busy machine; a decode gets its deadline and half a second.
    Worker::new(path).with_times(Duration::from_secs(10), Duration::from_millis(500))
}

/// A `printf` that writes `bytes`, in octal escapes.
fn printf(bytes: &[u8]) -> String {
    let escaped: String = bytes.iter().map(|b| format!("\\{b:03o}")).collect();
    format!("printf '{escaped}'")
}

/// A script that reads headers as the real worker would answer for a `width` × `height` JPEG,
/// then does `decode` when asked to process the image.
fn probes_then(width: u32, height: u32, decode: &str) -> String {
    let mut probed = b"BMW1\x01".to_vec();
    for n in [width, height, 1] {
        probed.extend_from_slice(&n.to_le_bytes());
    }
    for n in [16 * MIB, 0, 1] {
        probed.extend_from_slice(&n.to_le_bytes());
    }
    format!(
        "[ \"$1\" = probe ] && {{ {}; exit 0; }}\n{decode}",
        printf(&probed)
    )
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_whose_worker_fails_is_refused_and_the_server_carries_on(db: PgPool) {
    let not_processed = "This image couldn't be processed. Try another file.";
    let too_slow = "This image takes too long to process. Try a smaller one.";
    // The worker runs whatever `behaviour.sh` says at the time.
    let root = tempfile::tempdir().unwrap();
    let workers = tempfile::tempdir().unwrap();
    let behaviour = workers.path().join("behaviour.sh");
    let worker = script(workers.path(), &format!(". '{}'", behaviour.display()));
    // A decode's answer may be as large as its address space: 32 MiB here.
    let media = test_media(root.path())
        .with_worker(worker.with_memory(32 * MIB))
        .with_image_deadline(Duration::from_millis(500));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let photo = phone_photo(64, 48, 1);
    let cases = [
        (
            "crashes",
            probes_then(64, 48, "kill -SEGV $$"),
            not_processed,
        ),
        (
            "panics",
            probes_then(64, 48, "echo 'thread main panicked' >&2; exit 101"),
            not_processed,
        ),
        (
            "runs out of memory",
            probes_then(64, 48, "echo 'memory allocation failed' >&2; kill -ABRT $$"),
            not_processed,
        ),
        ("hangs", probes_then(64, 48, "exec /bin/sleep 60"), too_slow),
        (
            "runs out of CPU time",
            probes_then(64, 48, "kill -XCPU $$"),
            too_slow,
        ),
        (
            "writes too much",
            probes_then(64, 48, "exec /bin/cat /dev/zero"),
            not_processed,
        ),
        (
            "answers nonsense",
            probes_then(64, 48, "echo '<html>'"),
            not_processed,
        ),
        (
            "crashes while reading the header",
            "kill -SEGV $$".to_owned(),
            not_processed,
        ),
    ];
    for (what, body, message) in cases {
        std::fs::write(&behaviour, body).unwrap();
        let started = Instant::now();

        let (status, problem) = answer(app.send(ada.upload("photo.jpg", &photo)).await).await;

        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{what}: {problem}"
        );
        assert_eq!(
            problem["errors"],
            json!([{"field": "file", "message": message}]),
            "{what}"
        );
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "{what}: {:?}",
            started.elapsed()
        );
        assert_eq!(media.budget_free(), PROCESSING_BUDGET, "{what}");
        assert_eq!(media.images_queued(), 0, "{what}");
        let rows: i64 = sqlx::query_scalar("select count(*) from media")
            .fetch_one(&app.db)
            .await
            .unwrap();
        assert_eq!(rows, 0, "{what}: nothing is kept");
        // The server carries on: the same person's next request is answered.
        let (status, _) = answer(app.send(ada.get("/api/v1/me/sessions")).await).await;
        assert_eq!(status, StatusCode::OK, "{what}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_server_whose_worker_is_missing_answers_500_not_a_refusal(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media =
        test_media(root.path()).with_worker(Worker::new("/nonexistent/beacon-media-worker"));
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let (status, problem) = answer(
        app.send(ada.upload("photo.jpg", &phone_photo(64, 48, 1)))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{problem}");
}

/// A GIF whose canvas is `width` × `height` but whose one frame is a single pixel: tiny to send,
/// and within the limits and the budget, but decoding it needs a canvas of width × height × 4
/// bytes.
#[cfg(target_os = "linux")]
fn gif_canvas(width: u16, height: u16) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder =
            gif::Encoder::new(&mut out, width, height, &[0, 0, 0, 255, 255, 255]).unwrap();
        let frame = gif::Frame {
            width: 1,
            height: 1,
            buffer: vec![1].into(),
            ..gif::Frame::default()
        };
        encoder.write_frame(&frame).unwrap();
    }
    out
}

/// macOS doesn't enforce `RLIMIT_AS`: this runs on Linux (the NAS's platform) only.
#[cfg(target_os = "linux")]
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_decode_over_its_address_space_is_stopped_and_refused(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    // 6000 × 6000 needs a 144 MB canvas; the worker gets 96 MiB in all.
    let media = test_media(root.path()).with_worker(test_worker().with_memory(96 * MIB));
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let (status, problem) = answer(
        app.send(ada.upload("canvas.gif", &gif_canvas(6000, 6000)))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(
        problem["errors"],
        json!([{"field": "file", "message": "This image couldn't be processed. Try another file."}])
    );
}
