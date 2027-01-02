//! Uploads: `POST /uploads` and `DELETE /uploads/{id}`. What's stored, sniffing that ignores the
//! client's content type, the size limit (early on `Content-Length`, and while reading), the
//! free-space guard, the multipart shape, the rate limit and deleting an upload.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::io;
use std::ops::Range;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use axum::body::Body;
use axum::http::{StatusCode, header};
use beacon_server::media::store::{BoxFuture, ByteReader, LocalStore, MediaStore};
use beacon_server::media::{MIN_FREE_SPACE, Media, UPLOAD_STEP};
use beacon_server::{AppState, cleanup};
use common::accounts::{Call, TestApp, UPLOAD_MAX_BYTES, test_media, test_worker};
use common::groups::{Person, answer, code, send_in_background};
use common::media::{
    BOUNDARY, HTML, PDF, Part, SVG, multipart_body, multipart_content_type, phone_photo,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tempfile::NamedTempFile;
use tokio::io::{AsyncWriteExt, DuplexStream};
use tokio::sync::Notify;
use uuid::Uuid;

const KIB: u64 = 1024;
const MIB: u64 = 1024 * KIB;

fn upload_id(upload: &Value) -> Uuid {
    upload["id"].as_str().unwrap().parse().unwrap()
}

/// The files stored for an upload, by variant.
fn stored_variants(app: &TestApp, upload: &Value) -> Vec<String> {
    let id = upload["id"].as_str().unwrap();
    let dir = app
        .media_root()
        .join("objects")
        .join(&id[id.len() - 2..])
        .join(id);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// Every stored object under a media directory.
fn objects_under(root: &Path) -> usize {
    fn count(dir: &Path) -> usize {
        std::fs::read_dir(dir).map_or(0, |entries| {
            entries
                .flatten()
                .map(|entry| match entry.file_type().unwrap().is_dir() {
                    true => count(&entry.path()),
                    false => 1,
                })
                .sum()
        })
    }
    count(&root.join("objects"))
}

async fn media_rows(app: &TestApp) -> i64 {
    sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap()
}

/// A local store that writes an image's `full` variant, then trips on its `large` one: it fails,
/// or, with `stall`, never finishes (after saying so), like a hung disk.
#[derive(Debug)]
struct TripsOnLarge {
    store: LocalStore,
    stall: Option<Arc<Notify>>,
}

impl MediaStore for TripsOnLarge {
    fn spool(&self) -> io::Result<NamedTempFile> {
        self.store.spool()
    }

    fn put_file<'a>(&'a self, key: &'a str, file: NamedTempFile) -> BoxFuture<'a, io::Result<()>> {
        self.store.put_file(key, file)
    }

    fn put_bytes<'a>(&'a self, key: &'a str, bytes: Vec<u8>) -> BoxFuture<'a, io::Result<()>> {
        if !key.ends_with("/large") {
            return self.store.put_bytes(key, bytes);
        }
        let stall = self.stall.clone();
        Box::pin(async move {
            match stall {
                Some(reached) => {
                    reached.notify_one();
                    std::future::pending().await
                }
                None => Err(io::Error::other("the disk failed")),
            }
        })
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
        self.store.check_writable()
    }

    fn available_space(&self) -> io::Result<u64> {
        self.store.available_space()
    }

    fn remove_stale_spools(&self, age: Duration) -> BoxFuture<'_, io::Result<usize>> {
        self.store.remove_stale_spools(age)
    }
}

fn tripping_media(root: &Path, stall: Option<Arc<Notify>>) -> Media {
    let store = TripsOnLarge {
        store: LocalStore::open(root).unwrap(),
        stall,
    };
    Media::new(store, UPLOAD_MAX_BYTES).with_worker(test_worker())
}

/// An upload whose body is only what the test writes to the returned writer, declaring `length`
/// bytes if given. It stalls for as long as the writer is kept.
fn stalled_upload(by: &Person, length: Option<u64>) -> (Call, DuplexStream) {
    let (writer, reader) = tokio::io::duplex(64);
    let call = by
        .post("/api/v1/uploads")
        .header(header::CONTENT_TYPE, &multipart_content_type())
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(reader)));
    let call = match length {
        Some(length) => call.header(header::CONTENT_LENGTH, &length.to_string()),
        None => call,
    };
    (call, writer)
}

/// Sends a stalled upload's form data up to its file. The writer holds 64 bytes, so this returns
/// only once the server has read most of it: the upload is past every check made before its body
/// is read.
async fn send_up_to_the_file(writer: &mut DuplexStream) {
    let head = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"big.txt\"\r\n\r\n"
    );
    writer.write_all(head.as_bytes()).await.unwrap();
}

/// Sends the first bytes of a stalled upload's file: more than the multipart reader holds back in
/// case they start the closing boundary.
async fn send_some_of_the_file(writer: &mut DuplexStream) {
    writer.write_all(&[b'a'; 100]).await.unwrap();
}

/// Bytes in the media directory's spooled files: what the volume's free space counts of the
/// uploads in progress.
fn spooled_bytes(root: &Path) -> u64 {
    std::fs::read_dir(root.join("tmp")).map_or(0, |entries| {
        entries
            .flatten()
            .map(|entry| entry.metadata().map_or(0, |metadata| metadata.len()))
            .sum()
    })
}

/// Waits until uploads in progress hold `bytes` of the media volume.
async fn until_in_flight(media: &Media, bytes: u64) {
    for _ in 0..500 {
        if media.uploads_in_flight() == bytes {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!(
        "uploads in progress hold {} bytes, never {bytes}",
        media.uploads_in_flight()
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_failure_after_one_variant_is_written_leaves_nothing_behind(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = tripping_media(root.path(), None);
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let response = app
        .send(ada.upload("photo.jpg", &phone_photo(32, 32, 1)))
        .await;

    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        (media_rows(&app).await, objects_under(root.path())),
        (0, 0),
        "the written variant and the row are taken back"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_cut_off_while_its_files_are_written_is_found_by_the_clean_up(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let stalled = Arc::new(Notify::new());
    let media = tripping_media(root.path(), Some(stalled.clone()));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = ada.upload("photo.jpg", &phone_photo(32, 32, 1));

    let request = tokio::spawn({
        let app = app.clone();
        async move { app.send(upload).await }
    });
    stalled.notified().await;
    // The client goes away while `large` is being written.
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());

    assert_eq!(objects_under(root.path()), 1, "full was written");
    assert_eq!(media_rows(&app).await, 1, "and is on record, unattached");
    sqlx::query("update media set created_at = now() - interval '25 hours'")
        .execute(&app.db)
        .await
        .unwrap();
    cleanup::run(&app.db, &media).await.unwrap();
    assert_eq!((media_rows(&app).await, objects_under(root.path())), (0, 0));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_are_stored_as_uploaded_and_typed_by_their_bytes(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let call = ada.post("/api/v1/uploads").multipart(&[Part {
        name: "file",
        file_name: Some("Q3 report.pdf"),
        content_type: Some("image/png"),
        bytes: PDF,
    }]);

    let (status, upload) = answer(app.send(call).await).await;

    assert_eq!(status, StatusCode::CREATED, "{upload}");
    let id = upload_id(&upload);
    assert_eq!(
        upload,
        json!({
            "id": id,
            "kind": "file",
            "name": "Q3 report.pdf",
            "contentType": "application/pdf",
            "size": PDF.len(),
            "width": null,
            "height": null,
            "animated": false,
            "placeholder": null,
            "altText": "",
            "urls": {"full": format!("/api/v1/media/{id}/full"), "large": null, "thumb": null},
        })
    );
    assert_eq!(stored_variants(&app, &upload), ["full"]);
    let root = app.media_root().join("objects");
    let stored = std::fs::read(
        root.join(&id.to_string()[34..])
            .join(id.to_string())
            .join("full"),
    )
    .unwrap();
    assert_eq!(stored, PDF, "files are stored exactly as uploaded");
    let (owner, attached): (Uuid, Option<time::OffsetDateTime>) =
        sqlx::query_as("select owner_id, attached_at from media where id = $1")
            .bind(id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!((owner, attached), (ada.id, None));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn svg_and_html_are_files_whatever_they_are_called(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    for (name, bytes) in [
        ("drawing.svg", SVG),
        ("page.html", HTML),
        ("disguised.png", HTML),
    ] {
        let upload = app.upload(&ada, name, bytes).await;

        assert_eq!(upload["kind"], "file", "{name}");
        assert_eq!(upload["urls"]["large"], Value::Null, "{name}");
        assert_eq!(upload["width"], Value::Null, "{name}");
        assert_ne!(upload["contentType"], "image/png", "{name}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn file_names_are_cleaned(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    for (sent, kept) in [
        ("C:\\Users\\ada\\notes.pdf", "notes.pdf"),
        ("../../etc/passwd.pdf", "passwd.pdf"),
        ("evil\u{202E}fdp.exe", "evilfdp.exe"),
        ("   ", "file"),
    ] {
        let upload = app.upload(&ada, sent, PDF).await;

        assert_eq!(upload["name"], kept, "{sent:?}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_is_one_non_empty_part_named_file_with_a_file_name(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let file = Part::file("a.pdf", PDF);
    let unnamed = Part {
        file_name: None,
        ..file
    };
    let other = Part {
        name: "attachment",
        ..file
    };

    for parts in [
        vec![],
        vec![Part::file("empty.pdf", b"")],
        vec![unnamed],
        vec![other],
        vec![file, file],
    ] {
        let call = ada.post("/api/v1/uploads").multipart(&parts);

        let (status, problem) = answer(app.send(call).await).await;

        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{parts:?}");
        assert_eq!(problem["code"], "validation_failed", "{parts:?}");
        assert_eq!(
            problem["errors"][0]["field"], "file",
            "{parts:?}: {problem}"
        );
    }
    let truncated = multipart_body(&[file]);
    let truncated = truncated[..truncated.len() - 20].to_vec();
    let (status, problem) = answer(
        app.send(
            ada.post("/api/v1/uploads")
                .bytes(&multipart_content_type(), truncated),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"][0]["field"], "file");
    let stored: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_sent_a_byte_at_a_time_is_refused(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path());
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let body = multipart_body(&[Part::file("notes.txt", &[b'a'; 100 * 1024])]);
    let bytewise = tokio_util::io::ReaderStream::with_capacity(io::Cursor::new(body), 1);
    let call = ada
        .post("/api/v1/uploads")
        .header(header::CONTENT_TYPE, &multipart_content_type())
        .body(Body::from_stream(bytewise));

    let (status, problem) = answer(app.send(call).await).await;

    assert_eq!(status, StatusCode::BAD_REQUEST, "{problem}");
    assert_eq!(
        problem["detail"],
        "The upload arrived in too many small pieces. Try again."
    );
    assert_eq!(objects_under(root.path()), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn everything_around_the_file_takes_at_most_64_kib(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let part = |file_name: &str| {
        format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; \
             filename=\"{file_name}\"\r\n\r\n%PDF-1.7\r\n"
        )
    };
    let too_much =
        "The form data around the file is too large. Send the file alone, with a shorter name.";
    let cases = [
        (
            "a part header over 64 KiB",
            format!("{}--{BOUNDARY}--\r\n", part(&"n".repeat(66_000))),
            too_much,
        ),
        (
            "a second part with a huge header",
            format!(
                "{}--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"more\"; \
                 filename=\"{}\"\r\n\r\nx\r\n--{BOUNDARY}--\r\n",
                part("a.pdf"),
                "m".repeat(900_000)
            ),
            "Send one file, in a part named file, with its file name.",
        ),
        (
            "a huge epilogue",
            format!("{}--{BOUNDARY}--\r\n{}", part("a.pdf"), "e".repeat(900_000)),
            too_much,
        ),
    ];

    for (what, body, message) in cases {
        let call = ada
            .post("/api/v1/uploads")
            .bytes(&multipart_content_type(), body.into_bytes());

        let (status, problem) = answer(app.send(call).await).await;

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
    }
    let stored: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploads_must_be_multipart(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    for call in [
        ada.post("/api/v1/uploads").json(json!({"file": "x"})),
        ada.post("/api/v1/uploads").bytes(
            "multipart/form-data",
            multipart_body(&[Part::file("a.pdf", PDF)]),
        ),
        ada.post("/api/v1/uploads")
            .bytes("application/pdf", PDF.to_vec()),
    ] {
        let response = app.send(call).await;

        assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_over_the_limit_are_refused_while_reading(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let limit = usize::try_from(UPLOAD_MAX_BYTES).unwrap();
    let at_limit = vec![b'a'; limit];
    let over = vec![b'a'; limit + 1];

    let fits = app.send(ada.upload("big.txt", &at_limit)).await;
    assert_eq!(fits.status(), StatusCode::CREATED);

    // Without a Content-Length, as with chunked encoding: only reading finds out.
    let streamed = ada
        .post("/api/v1/uploads")
        .header(header::CONTENT_TYPE, &multipart_content_type())
        .body(Body::from(multipart_body(&[Part::file("big.txt", &over)])));
    let (status, problem) = answer(app.send(streamed).await).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(problem["code"], "upload_too_large");
    let stored: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(stored, 1);
    let spooled = std::fs::read_dir(app.media_root().join("tmp"))
        .unwrap()
        .count();
    assert_eq!(spooled, 0, "the refused upload's spooled file is gone");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_content_length_over_the_limit_is_refused_before_reading(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    // A body that never arrives: reading it would hang.
    let (_writer, reader) = tokio::io::duplex(64);
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(reader));
    let call = ada
        .post("/api/v1/uploads")
        .header(header::CONTENT_TYPE, &multipart_content_type())
        .header(header::CONTENT_LENGTH, &(10 * UPLOAD_MAX_BYTES).to_string())
        .body(body);

    let response = tokio::time::timeout(Duration::from_secs(5), app.send(call))
        .await
        .expect("answered without reading the body");

    assert_eq!(
        code(response).await,
        (StatusCode::PAYLOAD_TOO_LARGE, json!("upload_too_large"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_nearly_full_disk_takes_no_uploads(db: PgPool) {
    let media = tempfile::tempdir().unwrap();
    let nearly_full = test_media(media.path()).with_free_space(|| Ok(2 * 1024 * 1024 * 1024 - 1));
    let app = TestApp::with_state(AppState::for_tests().with_media(nearly_full), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let response = app.send(ada.upload("a.pdf", PDF)).await;

    assert_eq!(
        code(response).await,
        (StatusCode::INSUFFICIENT_STORAGE, json!("storage_full"))
    );
    let stored: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploads_in_progress_count_against_the_free_space_margin(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    // Room for 1 MiB of uploads past the margin.
    let media = test_media(root.path()).with_free_space(|| Ok(MIN_FREE_SPACE + MIB));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let file = vec![b'a'; usize::try_from(512 * KIB).unwrap()];
    let (call, mut writer) = stalled_upload(&ada, Some(768 * KIB));

    // An upload of 768 KiB sends the start of its file, then stalls. It holds room for all it
    // declared, which is less than a step.
    let stalled = send_in_background(&app, call);
    send_up_to_the_file(&mut writer).await;
    send_some_of_the_file(&mut writer).await;
    until_in_flight(&media, 768 * KIB).await;

    let (status, problem) = answer(app.send(ada.upload("big.txt", &file)).await).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::INSUFFICIENT_STORAGE, &json!("storage_full")),
        "512 KiB more would go past the margin"
    );
    assert_eq!(
        media.uploads_in_flight(),
        768 * KIB,
        "the refused upload holds nothing"
    );

    // Its client goes away, and its room is free again.
    stalled.abort();
    assert!(stalled.await.unwrap_err().is_cancelled());
    assert_eq!(media.uploads_in_flight(), 0);
    let fits = app.send(ada.upload("big.txt", &file)).await;
    assert_eq!(fits.status(), StatusCode::CREATED);
    assert_eq!(
        media.uploads_in_flight(),
        0,
        "a stored upload holds nothing"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_of_unknown_length_holds_a_step_of_room_not_the_largest_upload(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    // Uploads of up to ten steps.
    let media = Media::new(LocalStore::open(root.path()).unwrap(), 10 * UPLOAD_STEP)
        .with_worker(test_worker())
        .with_free_space(|| Ok(u64::MAX));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    // Without a Content-Length, as with chunked encoding.
    let (call, mut writer) = stalled_upload(&ada, None);
    let stalled = send_in_background(&app, call);

    send_up_to_the_file(&mut writer).await;
    assert_eq!(
        media.uploads_in_flight(),
        0,
        "nothing of its file has arrived"
    );

    send_some_of_the_file(&mut writer).await;
    until_in_flight(&media, UPLOAD_STEP).await;
    stalled.abort();
    assert!(stalled.await.unwrap_err().is_cancelled());
    assert_eq!(media.uploads_in_flight(), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_has_at_most_10_uploads_in_progress(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path());
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let mut stalled = Vec::new();
    for _ in 0..10 {
        let (call, writer) = stalled_upload(&ada, Some(1024));
        stalled.push((send_in_background(&app, call), writer));
    }
    for _ in 0..500 {
        if media.uploads_in_progress() == 10 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(media.uploads_in_progress(), 10);

    // An 11th is refused before any of its body arrives.
    let (eleventh, _writer) = stalled_upload(&ada, Some(1024));
    let response = tokio::time::timeout(Duration::from_secs(5), app.send(eleventh))
        .await
        .expect("refused without waiting for its body");
    assert_eq!(response.headers()[header::RETRY_AFTER], "10");
    let (status, problem) = answer(response).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
    );
    assert_eq!(
        problem["detail"],
        "You're uploading a lot of files at once. Wait for some to finish, then try again."
    );

    let graces = app.send(grace.upload("hers.pdf", PDF)).await;
    assert_eq!(
        graces.status(),
        StatusCode::CREATED,
        "others aren't held up"
    );
    let (ended, _writer) = stalled.pop().unwrap();
    ended.abort();
    assert!(ended.await.unwrap_err().is_cancelled());
    let again = app.send(ada.upload("now.pdf", PDF)).await;
    assert_eq!(
        again.status(),
        StatusCode::CREATED,
        "one ended, so another may start"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploads_that_have_sent_none_of_their_file_hold_no_room(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    // Room past the margin for three of the largest uploads, and no more.
    let media =
        test_media(root.path()).with_free_space(|| Ok(MIN_FREE_SPACE + 3 * UPLOAD_MAX_BYTES));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    // Three uploads declare the largest size, send their form data up to the file, and stall.
    let mut stalled = Vec::new();
    for _ in 0..3 {
        let (call, mut writer) = stalled_upload(&ada, Some(UPLOAD_MAX_BYTES));
        let upload = send_in_background(&app, call);
        send_up_to_the_file(&mut writer).await;
        stalled.push((upload, writer));
    }
    assert_eq!(media.uploads_in_flight(), 0);

    let small = app.send(ada.upload("small.pdf", PDF)).await;
    assert_eq!(small.status(), StatusCode::CREATED, "nothing pushes it out");
    for (upload, _writer) in stalled {
        upload.abort();
        assert!(upload.await.unwrap_err().is_cancelled(), "still stalled");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_step_that_does_not_fit_mid_upload_is_refused_and_leaves_nothing_behind(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    // 12 MiB past the margin, less what's spooled, as the volume would measure it. The spooled
    // bytes of the latest measurement are kept.
    let measured_spooled = Arc::new(AtomicU64::new(0));
    let free_space = {
        let (spool, measured_spooled) = (root.path().to_owned(), measured_spooled.clone());
        move || {
            let spooled = spooled_bytes(&spool);
            measured_spooled.store(spooled, Ordering::SeqCst);
            Ok(MIN_FREE_SPACE + 12 * MIB - spooled)
        }
    };
    let media = Media::new(LocalStore::open(root.path()).unwrap(), 32 * MIB)
        .with_worker(test_worker())
        .with_free_space(free_space);
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let file: Vec<u8> = (0..10 * MIB).map(|n| (n % 251) as u8).collect();

    // With its length declared, 10 MiB takes a step of 8 MiB, then one of the 2 MiB left, which
    // fits in the 4 MiB free by then.
    let (status, upload) = answer(app.send(ada.upload("big.bin", &file)).await).await;
    assert_eq!(status, StatusCode::CREATED, "{upload}");
    let id = upload["id"].as_str().unwrap();
    let stored = root
        .path()
        .join("objects")
        .join(&id[id.len() - 2..])
        .join(id)
        .join("full");
    assert!(std::fs::read(stored).unwrap() == file, "stored as sent");

    // Of unknown length, it takes a second step of 8 MiB, which doesn't fit.
    let streamed = ada
        .post("/api/v1/uploads")
        .header(header::CONTENT_TYPE, &multipart_content_type())
        .body(Body::from(multipart_body(&[Part::file("big.bin", &file)])));
    let (status, problem) = answer(app.send(streamed).await).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::INSUFFICIENT_STORAGE, &json!("storage_full"))
    );
    assert_eq!(
        measured_spooled.load(Ordering::SeqCst),
        UPLOAD_STEP,
        "refused once its first step was spooled"
    );
    assert_eq!(media.uploads_in_flight(), 0, "it holds nothing");
    assert_eq!(spooled_bytes(root.path()), 0, "its spooled file is gone");
    assert_eq!(
        (media_rows(&app).await, objects_under(root.path())),
        (1, 1),
        "only the first is stored"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploads_need_a_session_and_the_web_apps_header(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    app.create_user("ada@example.com", "Ada", "member").await;
    let cookie = app.sign_in_web("ada@example.com").await;
    let upload = |call: Call| call.multipart(&[Part::file("a.pdf", PDF)]);

    let anonymous = app.send(upload(Call::post("/api/v1/uploads"))).await;
    let forged = app
        .send(upload(Call::post("/api/v1/uploads").raw_cookie(&cookie)))
        .await;
    let web = app
        .send(upload(Call::post("/api/v1/uploads").cookie(&cookie)))
        .await;

    assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(forged.status(), StatusCode::FORBIDDEN);
    assert_eq!(web.status(), StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_uploads_at_most_30_files_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;

    for n in 0..30 {
        let response = app.send(ada.upload(&format!("{n}.pdf"), PDF)).await;
        assert_eq!(response.status(), StatusCode::CREATED, "upload {n}");
    }
    let refused = app.send(ada.upload("31.pdf", PDF)).await;

    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(refused.headers().contains_key(header::RETRY_AFTER));
    let others = app.send(grace.upload("a.pdf", PDF)).await;
    assert_eq!(others.status(), StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploaders_delete_their_unattached_uploads(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let upload = app.upload(&ada, "a.pdf", PDF).await;
    let uri = format!("/api/v1/uploads/{}", upload["id"].as_str().unwrap());

    let by_grace = app.send(grace.delete(&uri)).await;
    assert_eq!(
        code(by_grace).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(stored_variants(&app, &upload), ["full"]);

    let by_ada = app.send(ada.delete(&uri)).await;
    assert_eq!(by_ada.status(), StatusCode::NO_CONTENT);
    assert!(stored_variants(&app, &upload).is_empty());
    let rows: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(rows, 0);

    for uri in [uri.as_str(), "/api/v1/uploads/not-an-id"] {
        let again = app.send(ada.delete(uri)).await;
        assert_eq!(
            code(again).await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
}
