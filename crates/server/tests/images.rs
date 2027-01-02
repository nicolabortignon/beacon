//! Images through `POST /uploads` and `GET /media/{id}/{variant}`: cleaned of their location in
//! every variant and turned upright, animated GIFs, inline or downloaded, and images refused from
//! their header or because they can't be read. The pipeline itself is tested in `crates/media`.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::path::Path;
use std::time::Duration;

use axum::http::{StatusCode, header};
use beacon_media::{ImageFormat, ImageLimits, probe};
use beacon_server::AppState;
use beacon_server::media::store::LocalStore;
use beacon_server::media::{Media, PROCESSING_BUDGET};
use common::accounts::{TestApp, test_media, test_worker};
use common::body_bytes;
use common::groups::{answer, group_uri, send_in_background};
use common::media::{
    GPS_SECRET, animation, claims_to_be, contains, inline, media_uri, phone_photo,
    transparent_logo, transparent_webp_header,
};
use serde_json::{Value, json};
use sqlx::PgPool;

const VARIANTS: [&str; 3] = ["full", "large", "thumb"];

/// What's in the media directory's objects, every variant of every item.
fn stored_files(app: &TestApp) -> usize {
    files_in(app.media_root())
}

fn files_in(media_root: &Path) -> usize {
    let Ok(shards) = std::fs::read_dir(media_root.join("objects")) else {
        return 0;
    };
    shards
        .flatten()
        .flat_map(|shard| std::fs::read_dir(shard.path()).unwrap().flatten())
        .map(|item| std::fs::read_dir(item.path()).unwrap().count())
        .sum()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn photos_are_served_upright_without_their_location_in_every_variant(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    // Orientation 6: stored on its side, shown turned 90° clockwise, so 64 × 48 is shown 48 × 64.
    let photo = phone_photo(64, 48, 6);
    assert!(contains(&photo, GPS_SECRET), "the fixture has a location");

    let upload = app.upload(&ada, "IMG_0001.jpg", &photo).await;

    assert_eq!(
        (&upload["kind"], &upload["contentType"], &upload["name"]),
        (
            &json!("image"),
            &json!("image/jpeg"),
            &json!("IMG_0001.jpg")
        )
    );
    assert_eq!(
        (&upload["width"], &upload["height"]),
        (&json!(48), &json!(64))
    );
    assert_eq!(upload["animated"], false);
    assert!(upload["placeholder"].is_string(), "{upload}");
    for variant in VARIANTS {
        assert_eq!(upload["urls"][variant], media_uri(&upload, variant));
        let response = app.send(ada.get(&media_uri(&upload, variant))).await;
        assert_eq!(response.status(), StatusCode::OK, "{variant}");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "image/jpeg");
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            inline("IMG_0001.jpg").as_str()
        );
        let bytes = body_bytes(response).await;

        for planted in [GPS_SECRET, b"Exif\0\0", b"http://ns.adobe.com/xap/1.0/"] {
            assert!(
                !contains(&bytes, planted),
                "{variant} still has {:?}",
                String::from_utf8_lossy(planted)
            );
        }
        let served = probe(&bytes, ImageFormat::Jpeg).expect("a JPEG");
        assert_eq!(
            (served.width, served.height),
            (48, 64),
            "{variant} is upright"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_downloads_with_its_name_when_asked(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = app
        .upload(&ada, "Team day.jpg", &phone_photo(32, 32, 1))
        .await;

    let response = app
        .send(ada.get(&format!("{}?download=1", media_uri(&upload, "large"))))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=\"Team day.jpg\"; filename*=UTF-8''Team%20day.jpg"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_animated_gif_animates_in_full_and_is_still_in_the_smaller_sizes(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let upload = app.upload(&ada, "wave.gif", &animation()).await;

    assert_eq!(
        (&upload["contentType"], &upload["animated"]),
        (&json!("image/gif"), &json!(true))
    );
    assert_eq!(
        (&upload["width"], &upload["height"]),
        (&json!(8), &json!(8))
    );
    let full = app.send(ada.get(&media_uri(&upload, "full"))).await;
    assert_eq!(full.headers()[header::CONTENT_TYPE], "image/gif");
    assert_eq!(
        full.headers()[header::CONTENT_DISPOSITION],
        inline("wave.gif").as_str()
    );
    let frames = probe(&body_bytes(full).await, ImageFormat::Gif)
        .unwrap()
        .frames;
    assert_eq!(frames, 2, "full keeps the animation");
    for variant in ["large", "thumb"] {
        let response = app.send(ada.get(&media_uri(&upload, variant))).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "image/jpeg",
            "{variant}"
        );
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            inline("wave.jpg").as_str(),
            "{variant} is named for what it is"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_with_transparency_is_kept_as_webp_in_every_size(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let upload = app.upload(&ada, "logo.png", &transparent_logo(32)).await;

    assert_eq!(
        (&upload["contentType"], &upload["name"]),
        (&json!("image/webp"), &json!("logo.webp"))
    );
    for variant in VARIANTS {
        let response = app.send(ada.get(&media_uri(&upload, variant))).await;
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "image/webp",
            "{variant}"
        );
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            inline("logo.webp").as_str()
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn images_too_large_or_unreadable_are_refused_and_nothing_is_kept(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let mut cut_off = phone_photo(64, 64, 1);
    cut_off.truncate(cut_off.len() / 2);

    for (name, bytes, message) in [
        (
            "huge.jpg",
            claims_to_be(10_000, 10_000),
            "This image is too large. Resize it to under 64 megapixels and try again.",
        ),
        (
            "cut-off.jpg",
            cut_off,
            "This image couldn't be read. Try another file.",
        ),
    ] {
        let (status, problem) = answer(app.send(ada.upload(name, &bytes)).await).await;

        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{name}: {problem}"
        );
        assert_eq!(
            problem["errors"],
            json!([{"field": "file", "message": message}]),
            "{name}"
        );
    }
    let rows: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!((rows, stored_files(&app)), (0, 0));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_that_needs_more_memory_than_the_budget_is_refused_from_its_header(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    // 64 megapixels with transparency: within the limits, but estimated to need more memory than
    // the whole budget. It's only a header, so had it been decoded it would be unreadable.
    let webp = transparent_webp_header(8000, 8000);
    let dimensions = probe(&webp, ImageFormat::WebP).unwrap();
    assert_eq!(ImageLimits::default().check(&dimensions), Ok(()));
    let weight = dimensions.memory_estimate + webp.len() as u64;
    assert!(weight > PROCESSING_BUDGET, "{weight}");

    let (status, problem) = answer(app.send(ada.upload("huge.webp", &webp)).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(
        problem["errors"],
        json!([{
            "field": "file",
            "message": "This image is too large to process. Resize it and try again.",
        }])
    );
    assert_eq!((media_rows(&app).await, stored_files(&app)), (0, 0));
}

/// A server whose media, in `root`, is set up by `configure`.
fn app_with_media(db: PgPool, root: &Path, configure: impl FnOnce(Media) -> Media) -> TestApp {
    let media = configure(test_media(root));
    TestApp::with_state(AppState::for_tests().with_media(media), db)
}

/// Waits, a little at a time, until `done` holds.
async fn until(mut done: impl FnMut() -> bool) {
    for _ in 0..3000 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it never happened");
}

async fn media_rows(app: &TestApp) -> i64 {
    sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_processing_budget_outlasts_an_upload_whose_client_went_away(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = Media::new(LocalStore::open(root.path()).unwrap(), 16 * 1024 * 1024)
        .with_worker(test_worker());
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = ada.upload("big.jpg", &phone_photo(2000, 2000, 1));

    let request = tokio::spawn({
        let app = app.clone();
        async move { app.send(upload).await }
    });
    until(|| media.budget_free() < PROCESSING_BUDGET).await;
    // The client goes away mid-decode, and the request's future is dropped.
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());

    assert!(
        media.budget_free() < PROCESSING_BUDGET,
        "the decode still running still holds its budget"
    );
    assert_eq!(
        media.images_queued(),
        1,
        "and still counts against its uploader"
    );
    until(|| media.budget_free() == PROCESSING_BUDGET).await;
    until(|| media.images_queued() == 0).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_persons_images_wait_their_turn_two_at_a_time(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path());
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let photo = phone_photo(32, 32, 1);
    // Other images take both slots, so everyone's wait.
    let slots = media.hold_image_slots().await;
    // A post's worth of photos, sent at once.
    let adas: Vec<_> = (0..10)
        .map(|n| send_in_background(&app, ada.upload(&format!("{n}.jpg"), &photo)))
        .collect();
    until(|| media.images_queued() == 10).await;
    assert_eq!(
        media.images_with_a_turn(),
        2,
        "two of Ada's at a time; the rest wait behind them"
    );
    let graces = send_in_background(&app, grace.upload("g.jpg", &photo));
    until(|| media.images_with_a_turn() == 3).await;

    drop(slots);
    let (status, body) = graces.await.unwrap();
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let before_grace = adas.iter().filter(|upload| upload.is_finished()).count();
    assert!(
        before_grace <= 6,
        "Grace waited only for the slots, not Ada's queue: {before_grace} of Ada's went first"
    );
    for upload in adas {
        let (status, body) = upload.await.unwrap();
        assert_eq!(status, StatusCode::CREATED, "{body}");
    }
    assert_eq!((media.images_queued(), media.images_with_a_turn()), (0, 0));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_whose_client_goes_away_while_it_waits_stops_counting(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path());
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let _slots = media.hold_image_slots().await;
    let waiting = send_in_background(&app, ada.upload("photo.jpg", &phone_photo(32, 32, 1)));
    until(|| media.images_queued() == 1).await;

    waiting.abort();
    assert!(waiting.await.unwrap_err().is_cancelled());

    assert_eq!(media.images_queued(), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_that_waits_too_long_for_its_turn_is_refused_as_busy(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path()).with_image_wait(Duration::from_millis(300));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let _slots = media.hold_image_slots().await;
    let photo = phone_photo(32, 32, 1);

    // Two wait for a slot, and the third for a turn of Ada's: all three give up.
    let waiting: Vec<_> = (0..3)
        .map(|n| {
            let (app, upload) = (app.clone(), ada.upload(&format!("{n}.jpg"), &photo));
            tokio::spawn(async move {
                let response = app.send(upload).await;
                let retry_after = response.headers()[header::RETRY_AFTER].clone();
                (retry_after, answer(response).await)
            })
        })
        .collect();

    for upload in waiting {
        let (retry_after, (status, problem)) =
            tokio::time::timeout(Duration::from_secs(10), upload)
                .await
                .expect("refused once its wait is over")
                .unwrap();
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{problem}");
        assert_eq!(retry_after, "30");
        assert_eq!(problem["code"], "busy");
        assert_eq!(
            problem["detail"],
            "The server is busy processing other images. Try again in 30 seconds."
        );
    }
    assert_eq!(media.images_queued(), 0);
    assert_eq!((media_rows(&app).await, files_in(root.path())), (0, 0));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_that_takes_too_long_to_process_is_refused(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let app = app_with_media(db, root.path(), |media| {
        media.with_image_deadline(Duration::ZERO)
    });
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let (status, problem) = answer(
        app.send(ada.upload("slow.jpg", &phone_photo(64, 64, 1)))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(
        problem["errors"],
        json!([{
            "field": "file",
            "message": "This image takes too long to process. Try a smaller one.",
        }])
    );
    assert_eq!((media_rows(&app).await, files_in(root.path())), (0, 0));
}

/// The deadline is processing time: it starts once the image holds its slot and budget, inside
/// the blocking task, so waiting its turn doesn't use it up.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn waiting_for_a_turn_takes_nothing_from_an_images_deadline(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let deadline = Duration::from_secs(2);
    let media = test_media(root.path()).with_image_deadline(deadline);
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let slots = media.hold_image_slots().await;
    let waiting = send_in_background(&app, ada.upload("photo.jpg", &phone_photo(32, 32, 1)));
    until(|| media.images_queued() == 1).await;

    // It waits its turn for longer than it may take to process.
    tokio::time::sleep(deadline + Duration::from_millis(500)).await;
    drop(slots);

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_file_too_large_to_process_is_refused_not_kept_as_a_file(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let app = app_with_media(db, root.path(), |media| media.with_max_image_file(1024));
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let photo = phone_photo(64, 64, 1);
    assert!(photo.len() > 1024);

    let (status, problem) = answer(app.send(ada.upload("big.jpg", &photo)).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(
        problem["errors"],
        json!([{
            "field": "file",
            "message": "This image file is too large to process. Save a smaller copy and try again.",
        }])
    );
    assert_eq!((media_rows(&app).await, files_in(root.path())), (0, 0));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_attached_photo_is_served_clean_to_readers_of_its_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let upload = app
        .upload(&ada, "IMG_0002.jpg", &phone_photo(48, 48, 1))
        .await;

    let (status, post) = answer(
        app.send(ada.post(&group_uri(&group, "/posts")).json(
            json!({"body": "", "attachments": [{"id": upload["id"], "altText": "A bench"}]}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{post}");
    let attachment: &Value = &post["attachments"][0];
    assert_eq!(attachment["altText"], "A bench");
    for variant in VARIANTS {
        let response = app.send(grace.get(&media_uri(attachment, variant))).await;
        assert_eq!(response.status(), StatusCode::OK, "{variant}");
        assert!(
            !contains(&body_bytes(response).await, GPS_SECRET),
            "{variant}"
        );
    }
}
