//! Images through `POST /uploads` and `GET /media/{id}/{variant}`: cleaned of their location in
//! every variant and turned upright, animated GIFs, inline or downloaded, and images refused from
//! their header or because they can't be read. The pipeline itself is tested in `crates/media`.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{StatusCode, header};
use beacon_media::{ImageFormat, probe};
use common::accounts::TestApp;
use common::body_bytes;
use common::groups::{answer, group_uri};
use common::media::{
    GPS_SECRET, animation, claims_to_be, contains, inline, media_uri, phone_photo, transparent_logo,
};
use serde_json::{Value, json};
use sqlx::PgPool;

const VARIANTS: [&str; 3] = ["full", "large", "thumb"];

/// What's in the media directory's objects, every variant of every item.
fn stored_files(app: &TestApp) -> usize {
    let objects = app.media_root().join("objects");
    let Ok(shards) = std::fs::read_dir(objects) else {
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
