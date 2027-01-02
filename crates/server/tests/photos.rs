//! Profile photos (Canopus slice 3) over HTTP: people set, replace and remove their own photo,
//! remade by the media worker as two JPEG squares cropped from the centre; owners and admins
//! remove anyone's, on the record; every person in the API carries it; only current photos are
//! served, to anyone signed in.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use axum::http::{HeaderMap, StatusCode, header};
use beacon_media::{ImageFormat, probe};
use beacon_server::AppState;
use beacon_server::auth::rate_limit::{Limit, user_key};
use beacon_server::cleanup;
use beacon_server::jobs;
use beacon_server::media::sandbox::{WORKER_NAME, Worker};
use common::accounts::{Call, TestApp, test_media};
use common::body_bytes;
use common::chat::conversation_uri;
use common::groups::{
    Person, answer, group_uri, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use common::media::{GPS_SECRET, PDF, SVG, contains, media_uri, phone_photo, transparent_logo};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const MY_PHOTO: &str = "/api/v1/users/me/photo";

fn photo_of(person: Uuid) -> String {
    format!("/api/v1/users/{person}/photo")
}

fn set_photo(by: &Person, upload: &Value) -> Call {
    by.put(MY_PHOTO, json!({"uploadId": upload["id"]}))
}

/// A `width` × `height` JPEG, as a phone takes it: EXIF with GPS, and an XMP position.
fn jpeg(width: u16, height: u16) -> Vec<u8> {
    phone_photo(width, height, 1)
}

/// A PNG of one opaque colour.
fn solid_png(width: u32, height: u32) -> Vec<u8> {
    let pixels = [40, 90, 200].repeat((width * height) as usize);
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    out
}

/// A `side` × `side` GIF of two frames, red then blue, that loops forever.
fn animated_gif(side: u16) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder =
            gif::Encoder::new(&mut out, side, side, &[0xFF, 0, 0, 0, 0, 0xFF]).unwrap();
        encoder.set_repeat(gif::Repeat::Infinite).unwrap();
        for colour in [0, 1] {
            let frame = gif::Frame {
                width: side,
                height: side,
                delay: 10,
                buffer: vec![colour; usize::from(side) * usize::from(side)].into(),
                ..gif::Frame::default()
            };
            encoder.write_frame(&frame).unwrap();
        }
    }
    out
}

/// Sets a photo from `bytes` as `by`, which must succeed, returning the caller's `User`.
async fn photo_from(app: &TestApp, by: &Person, file_name: &str, bytes: &[u8]) -> Value {
    let upload = app.upload(by, file_name, bytes).await;
    let (status, user) = answer(app.send(set_photo(by, &upload)).await).await;
    assert_eq!(status, StatusCode::OK, "{user}");
    user
}

/// `GET` of a path as `viewer` (or nobody): its status, headers and body.
async fn fetch(
    app: &TestApp,
    viewer: Option<&Person>,
    path: &str,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    let call = match viewer {
        Some(viewer) => viewer.get(path),
        None => Call::get(path),
    };
    let response = app.send(call).await;
    let status = response.status();
    let headers = response.headers().clone();
    (status, headers, body_bytes(response).await.to_vec())
}

async fn status_of(app: &TestApp, viewer: &Person, path: &str) -> StatusCode {
    fetch(app, Some(viewer), path).await.0
}

/// The media ID in a photo's paths.
fn media_id(photo: &Value) -> Uuid {
    let thumb = photo["thumb"].as_str().expect("a thumb path");
    let id = thumb
        .strip_prefix("/api/v1/media/")
        .and_then(|rest| rest.strip_suffix("/thumb"))
        .expect("a media path");
    id.parse().unwrap()
}

/// A person's photo columns: the media ID, its source and when an admin last removed one.
async fn photo_columns(app: &TestApp, person: Uuid) -> (Option<Uuid>, Option<String>, bool) {
    sqlx::query_as(
        "select photo_media_id, photo_source, photo_removed_by_admin_at is not null \
         from users where id = $1",
    )
    .bind(person)
    .fetch_one(&app.db)
    .await
    .unwrap()
}

/// How many files the media store holds.
fn stored_files(app: &TestApp) -> usize {
    fn count(dir: &Path) -> usize {
        std::fs::read_dir(dir).map_or(0, |entries| {
            entries
                .map(|entry| entry.unwrap().path())
                .map(|path| if path.is_dir() { count(&path) } else { 1 })
                .sum()
        })
    }
    count(&app.media_root().join("objects"))
}

/// Whether media `id` is detached, or `None` when it's gone.
async fn detached(app: &TestApp, id: Uuid) -> Option<bool> {
    sqlx::query_scalar("select detached_at is not null from media where id = $1")
        .bind(id)
        .fetch_optional(&app.db)
        .await
        .unwrap()
}

/// Moves every media row 40 days into the past, as if it were made then and detached (if it is)
/// 31 days ago, then runs the clean-up.
async fn clean_up_a_month_later(app: &TestApp) {
    sqlx::query(
        "update media set created_at = now() - interval '40 days', \
                          detached_at = detached_at - interval '31 days'",
    )
    .execute(&app.db)
    .await
    .unwrap();
    cleanup::run(&app.db, app.state.media().unwrap())
        .await
        .unwrap();
}

async fn media_ids(app: &TestApp) -> Vec<Uuid> {
    sqlx::query_scalar("select id from media order by id")
        .fetch_all(&app.db)
        .await
        .unwrap()
}

// Setting, replacing and removing one's own photo.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_photo_is_two_jpeg_squares_served_to_anyone_signed_in(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let upload = app.upload(&ada, "me.jpg", &jpeg(900, 600)).await;

    let (status, user) = answer(app.send(set_photo(&ada, &upload)).await).await;

    assert_eq!(status, StatusCode::OK, "{user}");
    assert_eq!(user["id"], json!(ada.id));
    let photo = user["photo"].clone();
    let id = media_id(&photo);
    assert_eq!(
        photo,
        json!({
            "thumb": format!("/api/v1/media/{id}/thumb"),
            "large": format!("/api/v1/media/{id}/large"),
        })
    );
    for (key, side) in [("thumb", 128), ("large", 512)] {
        let (status, headers, bytes) = fetch(&app, Some(&bo), photo[key].as_str().unwrap()).await;
        assert_eq!(status, StatusCode::OK, "{key}");
        let served = probe(&bytes, ImageFormat::Jpeg).expect("a JPEG");
        assert_eq!((served.width, served.height), (side, side), "{key}");
        assert!(!contains(&bytes, GPS_SECRET), "no GPS in the {key}");
        assert_eq!(headers[header::CONTENT_TYPE], "image/jpeg");
        assert_eq!(
            headers[header::CACHE_CONTROL],
            "private, max-age=31536000, immutable"
        );
        assert_eq!(headers[header::ETAG], format!("\"{id}.{key}\"").as_str());
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(
            headers[header::CONTENT_SECURITY_POLICY],
            "default-src 'none'; sandbox"
        );
        assert_eq!(headers["cross-origin-resource-policy"], "same-origin");
    }
    // Only its two squares, and only to people signed in.
    let full = format!("/api/v1/media/{id}/full");
    assert_eq!(status_of(&app, &bo, &full).await, StatusCode::NOT_FOUND);
    let (status, _, _) = fetch(&app, None, photo["thumb"].as_str().unwrap()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // The photo is its own media, attached. The upload it came from is detached: it answers 404
    // at once, and the clean-up takes its row and files together, 30 days later.
    let upload_id: Uuid = upload["id"].as_str().unwrap().parse().unwrap();
    assert_ne!(upload_id, id);
    assert_eq!(detached(&app, id).await, Some(false), "the photo");
    assert_eq!(detached(&app, upload_id).await, Some(true), "the upload");
    assert_eq!(
        status_of(&app, &ada, &media_uri(&upload, "large")).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        stored_files(&app),
        2 + 3,
        "the photo's two squares, the upload's three"
    );
    assert_eq!(
        photo_columns(&app, ada.id).await,
        (Some(id), Some("upload".to_owned()), false)
    );
    assert_eq!(
        app.audited("user.updated", ada.id).await,
        [json!({"fields": ["photo"]})]
    );
    let actors: Vec<Option<Uuid>> = app
        .audit("user.updated")
        .await
        .iter()
        .map(|row| row.actor_user_id)
        .collect();
    assert_eq!(actors, [Some(ada.id)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn small_photos_are_never_scaled_up_and_any_image_kind_works(db: PgPool) {
    let app = TestApp::new(db);
    let ada = app.organisation().await;

    for (file_name, bytes, large) in [
        ("wide.png", solid_png(300, 200), 200),
        ("square.png", solid_png(128, 128), 128),
        ("moving.gif", animated_gif(160), 160),
        ("clear.png", transparent_logo(256), 256),
    ] {
        let user = photo_from(&app, &ada, file_name, &bytes).await;
        for (key, side) in [("thumb", 128), ("large", large)] {
            let (status, headers, bytes) =
                fetch(&app, Some(&ada), user["photo"][key].as_str().unwrap()).await;
            assert_eq!(status, StatusCode::OK, "{file_name} {key}");
            assert_eq!(
                headers[header::CONTENT_TYPE],
                "image/jpeg",
                "{file_name}: opaque, still"
            );
            let served = probe(&bytes, ImageFormat::Jpeg).expect("a JPEG");
            assert_eq!(
                (served.width, served.height, served.frames),
                (side, side, 1),
                "{file_name} {key}"
            );
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replacing_a_photo_stops_serving_the_old_one_at_once(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let first = photo_from(&app, &ada, "one.jpg", &jpeg(400, 400)).await["photo"].clone();

    let second = photo_from(&app, &ada, "two.jpg", &jpeg(500, 300)).await["photo"].clone();

    for key in ["thumb", "large"] {
        let old = status_of(&app, &ada, first[key].as_str().unwrap()).await;
        assert_eq!(
            old,
            StatusCode::NOT_FOUND,
            "the old {key}, even to its owner"
        );
        let new = status_of(&app, &ada, second[key].as_str().unwrap()).await;
        assert_eq!(new, StatusCode::OK, "the new {key}");
    }
    let detached: bool =
        sqlx::query_scalar("select detached_at is not null from media where id = $1")
            .bind(media_id(&first))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(detached, "the clean-up takes it in 30 days");
    assert_eq!(
        app.audited("user.updated", ada.id).await,
        [json!({"fields": ["photo"]}), json!({"fields": ["photo"]})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_my_photo_leaves_my_initials(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let photo = photo_from(&app, &ada, "me.jpg", &jpeg(400, 400)).await["photo"].clone();

    let (status, user) = answer(app.send(ada.delete(MY_PHOTO)).await).await;

    assert_eq!(status, StatusCode::OK, "{user}");
    assert_eq!(
        (user["id"].clone(), user["photo"].clone()),
        (json!(ada.id), Value::Null)
    );
    assert_eq!(
        status_of(&app, &ada, photo["large"].as_str().unwrap()).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        detached(&app, media_id(&photo)).await,
        Some(true),
        "for the clean-up"
    );
    assert_eq!(photo_columns(&app, ada.id).await, (None, None, false));

    // Again, with no photo: the same answer, nothing changed and nothing written.
    let (status, again) = answer(app.send(ada.delete(MY_PHOTO)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["photo"], Value::Null);
    assert_eq!(
        app.audited("user.updated", ada.id).await.len(),
        2,
        "set, removed"
    );

    for call in [
        Call::delete(MY_PHOTO),
        Call::put(MY_PHOTO).json(json!({"uploadId": Uuid::now_v7()})),
    ] {
        assert_eq!(app.send(call).await.status(), StatusCode::UNAUTHORIZED);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_the_callers_own_unused_images_of_128_pixels_or_more_become_photos(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let svg = app.upload(&ada, "me.svg", SVG).await;
    let pdf = app.upload(&ada, "me.pdf", PDF).await;
    let narrow = app.upload(&ada, "narrow.png", &solid_png(127, 400)).await;
    let short = app.upload(&ada, "short.png", &solid_png(400, 127)).await;
    let theirs = app.upload(&owner, "theirs.png", &solid_png(200, 200)).await;
    let posted = app.upload(&ada, "posted.png", &solid_png(200, 200)).await;
    let group = app.group(&ada, "Engines", "open").await;
    let (status, post) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "Hello", "attachments": [{"id": posted["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    let detached = app.upload(&ada, "detached.png", &solid_png(200, 200)).await;
    sqlx::query("update media set detached_at = now() where id = $1")
        .bind(Uuid::parse_str(detached["id"].as_str().unwrap()).unwrap())
        .execute(&app.db)
        .await
        .unwrap();
    let choose = "Choose a JPEG, PNG, GIF or WebP image.";
    let again = "This upload isn't available. Upload the photo again.";
    let small = "Choose a photo at least 128 pixels wide and tall.";

    for (what, upload_id, message) in [
        ("an SVG", svg["id"].clone(), choose),
        ("a PDF", pdf["id"].clone(), choose),
        ("a narrow image", narrow["id"].clone(), small),
        ("a short image", short["id"].clone(), small),
        ("someone else's", theirs["id"].clone(), again),
        ("one on a post", posted["id"].clone(), again),
        ("a detached one", detached["id"].clone(), again),
        ("an unknown one", json!(Uuid::now_v7()), again),
    ] {
        let (status, body) = answer(
            app.send(ada.put(MY_PHOTO, json!({"uploadId": upload_id})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{what}: {body}");
        assert_eq!(
            body["errors"],
            json!([{"field": "uploadId", "message": message}]),
            "{what}"
        );
    }
    for request in [
        json!({"uploadId": "me"}),
        json!({}),
        json!({"uploadId": theirs["id"], "userId": ada.id}),
    ] {
        let (status, _) = answer(app.send(ada.put(MY_PHOTO, request.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
    }
    // Nobody sets someone else's photo: there's no such endpoint.
    let (status, _) = answer(
        app.send(owner.put(&photo_of(ada.id), json!({"uploadId": theirs["id"]})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(photo_columns(&app, ada.id).await, (None, None, false));
    assert!(app.audit("user.updated").await.is_empty());
    // The upload on the post is still there, on its post.
    assert_eq!(
        status_of(&app, &ada, &post_uri(&post, "")).await,
        StatusCode::OK
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn new_photos_are_limited_to_10_an_hour_and_removing_never_is(db: PgPool) {
    let app = TestApp::new(db);
    let ada = app.organisation().await;
    let upload = app.upload(&ada, "me.png", &solid_png(200, 200)).await;
    // Nine photos already set this hour.
    for _ in 0..9 {
        app.state
            .rate_limiter()
            .check(&[(Limit::ProfilePhoto, user_key(ada.id))])
            .unwrap();
    }
    let (status, tenth) = answer(app.send(set_photo(&ada, &upload)).await).await;
    assert_eq!(status, StatusCode::OK, "the tenth: {tenth}");

    let next = app.upload(&ada, "next.png", &solid_png(200, 200)).await;
    let (status, body) = answer(app.send(set_photo(&ada, &next)).await).await;

    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{body}");
    assert_eq!(body["code"], "rate_limited");
    assert_eq!(
        photo_columns(&app, ada.id).await.0,
        Some(media_id(&tenth["photo"])),
        "the tenth stays"
    );
    let waiting: bool = sqlx::query_scalar(
        "select attached_at is null and detached_at is null from media where id = $1",
    )
    .bind(Uuid::parse_str(next["id"].as_str().unwrap()).unwrap())
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(waiting, "the refused upload is kept, to try again later");
    // Removing isn't limited.
    for _ in 0..3 {
        let (status, _) = answer(app.send(ada.delete(MY_PHOTO)).await).await;
        assert_eq!(status, StatusCode::OK);
    }
}

// Owners and admins remove someone's photo.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_remove_someones_photo_on_the_record(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let mos = photo_from(&app, &mo, "mo.jpg", &jpeg(300, 300)).await["photo"].clone();
    let owners = photo_from(&app, &owner, "owner.jpg", &jpeg(300, 300)).await["photo"].clone();

    // Members remove nobody else's, not even one without a photo (their own is theirs to remove,
    // below); nobody signed out does.
    for target in [mo.id, owner.id, app.person("Cy Member", "member").await.id] {
        let (status, body) = answer(app.send(bo.delete(&photo_of(target))).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    }
    assert_eq!(
        app.send(Call::delete(&photo_of(mo.id))).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        status_of(&app, &bo, mos["thumb"].as_str().unwrap()).await,
        StatusCode::OK
    );

    let (status, body) = answer(app.send(admin.delete(&photo_of(mo.id))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    // An admin removes an owner's too.
    let (status, _) = answer(app.send(admin.delete(&photo_of(owner.id))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    for photo in [&mos, &owners] {
        for key in ["thumb", "large"] {
            let served = status_of(&app, &bo, photo[key].as_str().unwrap()).await;
            assert_eq!(served, StatusCode::NOT_FOUND, "{key}");
        }
    }
    for photo in [&mos, &owners] {
        assert_eq!(
            detached(&app, media_id(photo)).await,
            Some(true),
            "for the clean-up"
        );
    }
    let (_, profile) = answer(app.send(bo.get(&format!("/api/v1/users/{}", mo.id))).await).await;
    assert_eq!(profile["photo"], Value::Null);
    assert_eq!(photo_columns(&app, mo.id).await, (None, None, true));
    let entries = app.audit("user.photo_removed").await;
    let entries: Vec<(Option<Uuid>, String, Option<Uuid>, Value)> = entries
        .into_iter()
        .map(|row| {
            (
                row.actor_user_id,
                row.target_type,
                row.target_id,
                row.details,
            )
        })
        .collect();
    assert_eq!(
        entries,
        [
            (
                Some(admin.id),
                "user".to_owned(),
                Some(mo.id),
                json!({"source": "upload"})
            ),
            (
                Some(admin.id),
                "user".to_owned(),
                Some(owner.id),
                json!({"source": "upload"})
            ),
        ]
    );
    // Now there's nothing to remove, nobody by that ID, and IDs that can't be anyone's.
    for path in [
        photo_of(mo.id),
        photo_of(bo.id),
        photo_of(Uuid::now_v7()),
        "/api/v1/users/someone/photo".to_owned(),
    ] {
        let (status, body) = answer(app.send(owner.delete(&path)).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}: {body}");
    }
    assert_eq!(app.audit("user.photo_removed").await.len(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admins_removal_blocks_entras_photo_until_the_person_uploads_one(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    // A photo Dubhe brought from Entra (Canopus only ever writes `upload`).
    let photo = photo_from(&app, &mo, "entra.jpg", &jpeg(300, 300)).await["photo"].clone();
    sqlx::query("update users set photo_source = 'entra' where id = $1")
        .bind(mo.id)
        .execute(&app.db)
        .await
        .unwrap();

    let (status, _) = answer(app.send(owner.delete(&photo_of(mo.id))).await).await;

    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        app.audited("user.photo_removed", mo.id).await,
        [json!({"source": "entra"})]
    );
    // Blocked: no photo, no source, and the admin's removal on record for Dubhe.
    assert_eq!(photo_columns(&app, mo.id).await, (None, None, true));
    assert_eq!(
        status_of(&app, &mo, photo["large"].as_str().unwrap()).await,
        StatusCode::NOT_FOUND
    );
    // Removing their own (nothing) doesn't lift the block...
    let (status, _) = answer(app.send(mo.delete(MY_PHOTO)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(photo_columns(&app, mo.id).await, (None, None, true));
    // ...their own upload does, and wins.
    let user = photo_from(&app, &mo, "mine.jpg", &jpeg(300, 300)).await;
    assert_eq!(
        photo_columns(&app, mo.id).await,
        (
            Some(media_id(&user["photo"])),
            Some("upload".to_owned()),
            false
        )
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deactivated_persons_photo_is_still_served_and_admins_can_remove_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let photo = photo_from(&app, &mo, "mo.jpg", &jpeg(300, 300)).await["photo"].clone();

    app.deactivate(&mo).await;

    assert_eq!(
        status_of(&app, &owner, photo["thumb"].as_str().unwrap()).await,
        StatusCode::OK
    );
    let (status, _) = answer(app.send(owner.delete(&photo_of(mo.id))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        status_of(&app, &owner, photo["thumb"].as_str().unwrap()).await,
        StatusCode::NOT_FOUND
    );
}

// Every person in the API carries the photo, with the queries that already list them.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_answer_that_names_a_person_carries_their_photo(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    sqlx::query("update users set manager_id = $1 where id = $2")
        .bind(owner.id)
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    let user = photo_from(&app, &ada, "ada.jpg", &jpeg(300, 300)).await;
    let photo = user["photo"].clone();
    assert!(photo.is_object());
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &owner, "member").await;
    let post = app.write(&ada, &group, "Hello from Ada").await;
    let owners_post = app.write(&owner, &group, "Ask me anything").await;
    let (status, _) = answer(
        app.send(ada.put(&post_uri(&post, "/reaction"), json!({"type": "like"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, comment) = answer(
        app.send(
            ada.post(&post_uri(&post, "/comments"))
                .json(json!({"body": "First!"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{comment}");
    let (status, _) = answer(
        app.send(
            ada.post("/api/v1/post-views")
                .json(json!({"postIds": [owners_post["id"]]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = answer(
        app.send(
            ada.post(&post_uri(&owners_post, "/comments"))
                .json(json!({"body": "A question"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    while jobs::run_next_job(&app.state, &app.db).await.unwrap() {}
    let (status, chat) = answer(
        app.send(
            owner
                .post("/api/v1/conversations/direct")
                .json(json!({"userId": ada.id})),
        )
        .await,
    )
    .await;
    assert!(status.is_success(), "{chat}");
    let chat_uri = format!("/api/v1/conversations/{}", chat["id"].as_str().unwrap());
    let (status, _) = answer(
        app.send(
            ada.post(&format!("{chat_uri}/messages"))
                .json(json!({"body": "Hi"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let read = |uri: String| {
        let app = app.clone();
        let owner = owner.clone();
        async move {
            let (status, body) = answer(app.send(owner.get(&uri)).await).await;
            assert_eq!(status, StatusCode::OK, "{uri}: {body}");
            body
        }
    };
    let find = |list: &Value, id: Uuid, at: &str| -> Value {
        list.as_array()
            .unwrap_or_else(|| panic!("{at}: a list"))
            .iter()
            .find_map(|item| {
                let person = if item.get("displayName").is_some() {
                    item
                } else {
                    ["user", "person", "author", "actor"]
                        .iter()
                        .find_map(|key| item.get(*key).filter(|person| person.is_object()))?
                };
                (person["id"] == json!(id)).then(|| person.clone())
            })
            .unwrap_or_else(|| panic!("{at}: no {id} in {list}"))
    };
    let ada_id = ada.id;
    let mut seen = Vec::new();
    let directory = read("/api/v1/users?limit=100".to_owned()).await;
    seen.push(("directory", find(&directory["items"], ada_id, "directory")));
    let profile = read(format!("/api/v1/users/{ada_id}")).await;
    seen.push(("profile", profile.clone()));
    let managers = read(format!("/api/v1/users/{}", owner.id)).await;
    seen.push((
        "a manager's reports",
        find(&managers["reports"], ada_id, "reports"),
    ));
    let session = answer(app.send(ada.get("/api/v1/auth/session")).await)
        .await
        .1;
    seen.push(("the session", session["user"].clone()));
    let edited = answer(
        app.send(ada.patch("/api/v1/users/me", json!({"pronouns": "she/her"})))
            .await,
    )
    .await
    .1;
    seen.push(("a profile edit", edited));
    let read_post = read(post_uri(&post, "")).await;
    seen.push(("a post's author", read_post["author"].clone()));
    let feed = read("/api/v1/feed".to_owned()).await;
    seen.push(("the feed", find(&feed["items"], ada_id, "feed")));
    let comments = read(post_uri(&post, "/comments")).await;
    seen.push((
        "a comment's author",
        find(&comments["items"], ada_id, "comments"),
    ));
    let reactors = read(post_uri(&post, "/reactions")).await;
    seen.push(("reactors", find(&reactors["items"], ada_id, "reactors")));
    let seen_by = read(post_uri(&owners_post, "/seen-by")).await;
    seen.push(("seen by", find(&seen_by["items"], ada_id, "seen by")));
    let members = read(group_uri(&group, "/members?limit=50")).await;
    seen.push(("group members", find(&members["items"], ada_id, "members")));
    let notifications = read("/api/v1/me/notifications?limit=50".to_owned()).await;
    seen.push((
        "a notification's actor",
        find(&notifications["items"], ada_id, "notifications"),
    ));
    let chart = read(format!("/api/v1/org-chart/{}/reports", owner.id)).await;
    seen.push(("the org chart", find(&chart["items"], ada_id, "org chart")));
    let chain = read(format!("/api/v1/org-chart/{ada_id}/chain")).await;
    seen.push(("a reporting line", find(&chain["people"], ada_id, "chain")));
    let search = read("/api/v1/search?type=people&q=Lovelace".to_owned()).await;
    seen.push(("search", find(&search["items"], ada_id, "search")));
    let typeahead = read("/api/v1/search/typeahead?q=Lovel".to_owned()).await;
    seen.push(("typeahead", find(&typeahead["people"], ada_id, "typeahead")));
    let messages = read(format!("{chat_uri}/messages")).await;
    seen.push((
        "a message's author",
        find(&messages["items"], ada_id, "messages"),
    ));
    let conversation = read(chat_uri.clone()).await;
    seen.push((
        "a conversation's people",
        find(&conversation["members"], ada_id, "members"),
    ));
    let admin_people = read("/api/v1/admin/people?limit=100".to_owned()).await;
    seen.push((
        "Admin › People",
        find(&admin_people["items"], ada_id, "admin people"),
    ));
    let audit = read("/api/v1/admin/audit?limit=100".to_owned()).await;
    seen.push((
        "the audit log's actor",
        find(&audit["items"], ada_id, "audit log"),
    ));

    for (what, person) in seen {
        assert_eq!(person["photo"], photo, "{what}: {person}");
    }
    // People without one say so, as `null` rather than leaving it out.
    let owner_in_directory = find(&directory["items"], owner.id, "directory");
    assert_eq!(owner_in_directory.get("photo"), Some(&Value::Null));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn three_thousand_people_list_with_their_photos_and_serving_finds_one_by_index(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // 3,000 people, each with a photo row, as if they'd all set one.
    sqlx::query(
        "with people as ( \
             insert into users (email, display_name, org_role) \
             select 'person' || n || '@example.com', 'Person ' || n, 'member' \
             from generate_series(1, 3000) n \
             returning id \
         ) \
         insert into media (id, owner_id, kind, name, content_type, variant_types, size, \
                            width, height, storage_key, attached_at) \
         select gen_random_uuid(), id, 'image', 'photo.jpg', 'image/jpeg', \
                '{\"large\": \"image/jpeg\", \"thumb\": \"image/jpeg\"}', 1, 512, 512, \
                'photos/' || id, now() \
         from people",
    )
    .execute(&app.db)
    .await
    .unwrap();
    // A statement doesn't see the rows its own CTEs insert, so the photos are set after.
    sqlx::query(
        "update users u set photo_media_id = m.id, photo_source = 'upload' \
         from media m where m.owner_id = u.id and m.storage_key like 'photos/%'",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query("analyze users").execute(&app.db).await.unwrap();
    sqlx::query("analyze media").execute(&app.db).await.unwrap();

    let (status, page) = answer(app.send(owner.get("/api/v1/users?limit=100")).await).await;

    assert_eq!(status, StatusCode::OK);
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 100);
    let with_photos = items
        .iter()
        .filter(|person| person["photo"].is_object())
        .count();
    assert!(with_photos >= 99, "everyone but the owner: {with_photos}");
    // Serving asks whose photo a media row is through the unique index, never a scan of people.
    let someone: Uuid = sqlx::query_scalar(
        "select photo_media_id from users where photo_media_id is not null limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let plan: Vec<String> = sqlx::query_scalar(
        "explain select exists (select 1 from users u where u.photo_media_id = $1)",
    )
    .bind(someone)
    .fetch_all(&app.db)
    .await
    .unwrap();
    let plan = plan.join("\n");
    assert!(plan.contains("users_photo_idx"), "{plan}");
}

// Through the media worker, and what happens when things go wrong.

/// A worker that notes each job's operation in `log`, then runs the real worker, unless
/// `photo_behaviour` says otherwise for a photo.
fn wrapped_worker(dir: &Path, log: &Path, photo_behaviour: &str) -> Worker {
    let path = dir.join(WORKER_NAME);
    let real = env!("CARGO_BIN_EXE_beacon-media-worker");
    std::fs::write(
        &path,
        format!(
            "#!/bin/sh\necho \"$1\" >> '{}'\n[ \"$1\" = photo ] && {{ {photo_behaviour}; }}\nexec '{real}' \"$@\"\n",
            log.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    Worker::new(path).unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_photo_is_made_by_the_media_worker_never_in_the_server(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let workers = tempfile::tempdir().unwrap();
    let log = workers.path().join("jobs.log");
    let worker = wrapped_worker(workers.path(), &log, ":");
    let media = test_media(root.path()).with_worker(worker);
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let ada = app.organisation().await;
    let upload = app.upload(&ada, "me.jpg", &jpeg(400, 300)).await;
    std::fs::write(&log, "").unwrap();

    let (status, body) = answer(app.send(set_photo(&ada, &upload)).await).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    let jobs = std::fs::read_to_string(&log).unwrap();
    assert_eq!(jobs.lines().collect::<Vec<_>>(), ["probe", "photo"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_photo_whose_worker_crashes_is_refused_and_nothing_changes(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let workers = tempfile::tempdir().unwrap();
    let log = workers.path().join("jobs.log");
    let crash = workers.path().join("crash");
    let worker = wrapped_worker(
        workers.path(),
        &log,
        &format!("[ -f '{}' ] && kill -SEGV $$", crash.display()),
    );
    let media = test_media(root.path()).with_worker(worker);
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let ada = app.organisation().await;
    let before = photo_from(&app, &ada, "before.png", &solid_png(200, 200)).await["photo"].clone();
    let upload = app.upload(&ada, "after.png", &solid_png(300, 300)).await;
    // From here on, a photo job's worker crashes, as one a hostile image took over might.
    std::fs::write(&crash, "").unwrap();
    let files_before = stored_files(&app);

    let (status, body) = answer(app.send(set_photo(&ada, &upload)).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(
        body["errors"],
        json!([{"field": "uploadId", "message": "This image couldn't be processed. Try another file."}])
    );
    assert_eq!(
        photo_columns(&app, ada.id).await.0,
        Some(media_id(&before)),
        "the old photo stays"
    );
    assert_eq!(
        status_of(&app, &ada, before["large"].as_str().unwrap()).await,
        StatusCode::OK
    );
    assert_eq!(
        app.audited("user.updated", ada.id).await.len(),
        1,
        "only the first"
    );
    let upload_id = Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap();
    let mut expected = vec![media_id(&before), upload_id];
    expected.sort();
    let in_use: Vec<Uuid> =
        sqlx::query_scalar("select id from media where detached_at is null order by id")
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(
        in_use, expected,
        "the upload stays, to try again (the first photo's is detached)"
    );
    assert_eq!(stored_files(&app), files_before);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_photos_set_at_once_leave_one_photo_and_both_on_the_record(db: PgPool) {
    let app = TestApp::new(db);
    let ada = app.organisation().await;
    let one = app.upload(&ada, "one.png", &solid_png(200, 200)).await;
    let two = app.upload(&ada, "two.png", &solid_png(300, 300)).await;

    let (a, b) = tokio::join!(
        app.send(set_photo(&ada, &one)),
        app.send(set_photo(&ada, &two))
    );

    assert_eq!((a.status(), b.status()), (StatusCode::OK, StatusCode::OK));
    let (current, _, _) = photo_columns(&app, ada.id).await;
    let current = current.expect("a photo");
    let rows: Vec<(Uuid, bool, bool)> = sqlx::query_as(
        "select id, attached_at is not null, detached_at is not null from media order by id",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(rows.len(), 4, "both photos and both uploads: {rows:?}");
    let photos: Vec<_> = rows.iter().filter(|(_, attached, _)| *attached).collect();
    assert_eq!(photos.len(), 2, "{rows:?}");
    for (id, _, detached) in photos {
        assert_eq!(
            *detached,
            *id != current,
            "of the photos, only the one that lost is detached"
        );
    }
    assert!(
        rows.iter()
            .all(|(_, attached, detached)| *attached || *detached),
        "both uploads detached: {rows:?}"
    );
    assert_eq!(app.audited("user.updated", ada.id).await.len(), 2);
    let (_, me) = answer(app.send(ada.get("/api/v1/auth/session")).await).await;
    assert_eq!(media_id(&me["user"]["photo"]), current);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_deactivated_while_their_photo_is_made_changes_nothing_and_leaves_nothing(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let upload = app.upload(&mo, "mo.png", &solid_png(200, 200)).await;
    let files_before = stored_files(&app);
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(mo.id)
        .execute(&mut *held)
        .await
        .unwrap();
    // Made and stored by now, waiting only to become the photo.
    let waiting = send_in_background(&app, set_photo(&mo, &upload));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(mo.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(photo_columns(&app, mo.id).await, (None, None, false));
    assert!(app.audit("user.updated").await.is_empty());
    assert_eq!(
        media_ids(&app).await,
        [Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap()],
        "only the upload: the photo made from it is taken back"
    );
    assert_eq!(stored_files(&app), files_before, "the photo's files too");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_posted_while_its_photo_is_made_stays_on_its_post(db: PgPool) {
    let app = TestApp::new(db);
    let ada = app.organisation().await;
    let upload = app.upload(&ada, "me.png", &solid_png(200, 200)).await;
    let upload_id = Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap();
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(ada.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let waiting = send_in_background(&app, set_photo(&ada, &upload));
    until_waiting_for_locks(&app, 1).await;
    // Past the checks, so only the upload's deletion can still notice.
    let group = app.group(&ada, "Engines", "open").await;
    let (status, post) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "My new photo", "attachments": [{"id": upload["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["photo"].is_object());
    let on_post: bool = sqlx::query_scalar(
        "select attached_at is not null and detached_at is null from media where id = $1",
    )
    .bind(upload_id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(on_post, "the upload is still there, on its post");
    assert_eq!(
        status_of(&app, &ada, &media_uri(&upload, "large")).await,
        StatusCode::OK
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_clean_up_keeps_current_photos_and_takes_every_other_one_with_its_upload(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let mo = app.person("Mo Member", "member").await;
    // Replaced, removed by its owner, removed by an admin, and current.
    photo_from(&app, &ada, "replaced.png", &solid_png(200, 200)).await;
    let current =
        photo_from(&app, &ada, "current.png", &solid_png(300, 300)).await["photo"].clone();
    photo_from(&app, &mo, "mine.png", &solid_png(200, 200)).await;
    let (status, _) = answer(app.send(mo.delete(MY_PHOTO)).await).await;
    assert_eq!(status, StatusCode::OK);
    photo_from(&app, &owner, "theirs.png", &solid_png(200, 200)).await;
    let (status, _) = answer(app.send(ada.delete(&photo_of(owner.id))).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "a member");
    let admin = app.person("Ada Admin", "admin").await;
    let (status, _) = answer(app.send(admin.delete(&photo_of(owner.id))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        media_ids(&app).await.len(),
        4 + 4,
        "four photos and the uploads they came from"
    );

    clean_up_a_month_later(&app).await;

    assert_eq!(media_ids(&app).await, [media_id(&current)]);
    assert_eq!(
        stored_files(&app),
        2,
        "the current photo's files, and no others"
    );
    assert_eq!(
        status_of(&app, &ada, current["large"].as_str().unwrap()).await,
        StatusCode::OK
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_a_removal_waits_removes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let photo = photo_from(&app, &mo, "mo.jpg", &jpeg(300, 300)).await["photo"].clone();
    // Hold the people console's lock, which every owner's and admin's change to people takes.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(1346719568, 1)")
        .execute(&mut *held)
        .await
        .unwrap();
    let waiting = send_in_background(&app, admin.delete(&photo_of(mo.id)));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(admin.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();

    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(
        photo_columns(&app, mo.id).await,
        (Some(media_id(&photo)), Some("upload".to_owned()), false)
    );
    assert_eq!(detached(&app, media_id(&photo)).await, Some(false));
    assert!(app.audit("user.photo_removed").await.is_empty());
    assert_eq!(
        status_of(&app, &mo, photo["thumb"].as_str().unwrap()).await,
        StatusCode::OK
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_your_own_photo_by_your_id_is_removing_your_own(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;

    for person in [&admin, &mo] {
        let photo = photo_from(&app, person, "me.jpg", &jpeg(300, 300)).await["photo"].clone();

        let (status, body) = answer(app.send(person.delete(&photo_of(person.id))).await).await;

        assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
        // As `DELETE /users/me/photo`: no block on Entra's photo, no moderation entry.
        assert_eq!(photo_columns(&app, person.id).await, (None, None, false));
        assert_eq!(detached(&app, media_id(&photo)).await, Some(true));
        assert_eq!(
            status_of(&app, person, photo["large"].as_str().unwrap()).await,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            app.audited("user.updated", person.id).await,
            [json!({"fields": ["photo"]}), json!({"fields": ["photo"]})],
            "set, then removed"
        );
        // Again, with nothing left: nothing changes and nothing is written.
        let (status, _) = answer(app.send(person.delete(&photo_of(person.id))).await).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(app.audited("user.updated", person.id).await.len(), 2);
    }
    assert!(app.audit("user.photo_removed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_deactivated_while_removing_their_photo_keeps_it(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let photo = photo_from(&app, &mo, "mo.jpg", &jpeg(300, 300)).await["photo"].clone();
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(mo.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let waiting = send_in_background(&app, mo.delete(MY_PHOTO));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(mo.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();

    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(photo_columns(&app, mo.id).await.0, Some(media_id(&photo)));
    assert_eq!(detached(&app, media_id(&photo)).await, Some(false));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_image_too_long_and_thin_for_its_large_variant_is_refused_before_the_worker(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let workers = tempfile::tempdir().unwrap();
    let log = workers.path().join("jobs.log");
    let worker = wrapped_worker(workers.path(), &log, ":");
    let media = test_media(root.path()).with_worker(worker);
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let ada = app.organisation().await;
    // 260 px tall, but its `large` is scaled to 1,600 px wide, so 126 px tall: too small.
    let thin = app.upload(&ada, "banner.png", &solid_png(3300, 260)).await;
    // 2,000 × 160: its `large` is 1,600 × 128, just enough.
    let enough = app.upload(&ada, "wide.png", &solid_png(2000, 160)).await;
    std::fs::write(&log, "").unwrap();

    let (status, body) = answer(app.send(set_photo(&ada, &thin)).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(
        body["errors"],
        json!([{
            "field": "uploadId",
            "message": "This photo is too long and thin. Choose one whose long side is at most 12 times its short side."
        }])
    );
    assert_eq!(
        std::fs::read_to_string(&log).unwrap(),
        "",
        "no worker was asked"
    );
    let (status, user) = answer(app.send(set_photo(&ada, &enough)).await).await;
    assert_eq!(status, StatusCode::OK, "{user}");
    let (_, _, bytes) = fetch(&app, Some(&ada), user["photo"]["large"].as_str().unwrap()).await;
    let served = probe(&bytes, ImageFormat::Jpeg).unwrap();
    assert_eq!((served.width, served.height), (128, 128));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_photo_row_on_a_post_is_served_only_to_those_who_can_read_the_post(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let photo = photo_from(&app, &ada, "ada.jpg", &jpeg(300, 300)).await["photo"].clone();
    // A photo is never on a post. Were one put on a post in a secret group (by a bug, say), the
    // post's rules decide, not the photo's.
    let secret = app.group(&owner, "Board", "secret").await;
    let post = app.write(&owner, &secret, "Minutes").await;
    sqlx::query("insert into post_attachments (post_id, media_id, position) values ($1, $2, 0)")
        .bind(id_of(&post))
        .bind(media_id(&photo))
        .execute(&app.db)
        .await
        .unwrap();

    assert_eq!(
        status_of(&app, &bo, photo["thumb"].as_str().unwrap()).await,
        StatusCode::NOT_FOUND,
        "not in the group"
    );
    assert_eq!(
        status_of(&app, &owner, photo["thumb"].as_str().unwrap()).await,
        StatusCode::OK,
        "in the group"
    );
}

// Waiting for the media worker, and racing an owner's or admin's removal.

/// Waits, a little at a time, until `done` holds.
async fn until(mut done: impl FnMut() -> bool) {
    for _ in 0..3000 {
        if done() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("it never happened");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_photo_is_refused_while_ten_of_the_persons_images_wait(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path());
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let upload = app.upload(&mo, "mo.png", &solid_png(200, 200)).await;
    let files_before = stored_files(&app);
    // Other images take both slots, and a post's worth of Mo's wait behind them.
    let slots = media.hold_image_slots().await;
    let waiting: Vec<_> = (0..10)
        .map(|n| send_in_background(&app, mo.upload(&format!("{n}.jpg"), &jpeg(32, 32))))
        .collect();
    until(|| media.images_queued() == 10).await;

    let response = app.send(set_photo(&mo, &upload)).await;
    let retry_after = response.headers()[header::RETRY_AFTER].clone();
    let (status, body) = answer(response).await;

    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{body}");
    assert_eq!(body["code"], "rate_limited");
    assert_eq!(
        body["detail"],
        "You're sending a lot of photos at once. Wait for some to finish, then try again."
    );
    assert_eq!(retry_after, "15");
    assert_eq!(photo_columns(&app, mo.id).await, (None, None, false));
    assert_eq!(
        media_ids(&app).await,
        [Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap()],
        "nothing was made; the upload stays, to try again"
    );
    assert_eq!(detached(&app, media_ids(&app).await[0]).await, Some(false));
    assert_eq!(stored_files(&app), files_before);
    assert!(app.audit("user.updated").await.is_empty());

    drop(slots);
    for upload in waiting {
        assert_eq!(upload.await.unwrap().0, StatusCode::CREATED);
    }
    let (status, body) = answer(app.send(set_photo(&mo, &upload)).await).await;
    assert_eq!(status, StatusCode::OK, "once they're done: {body}");
    assert_eq!(media.images_queued(), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_photo_that_waits_too_long_for_its_turn_is_refused_as_busy(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let media = test_media(root.path()).with_image_wait(std::time::Duration::from_millis(300));
    let app = TestApp::with_state(AppState::for_tests().with_media(media.clone()), db);
    let _owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let before = photo_from(&app, &mo, "before.png", &solid_png(200, 200)).await["photo"].clone();
    let upload = app.upload(&mo, "after.png", &solid_png(300, 300)).await;
    let rows_before = media_ids(&app).await;
    let files_before = stored_files(&app);
    // Other images hold both slots for longer than a photo waits.
    let _slots = media.hold_image_slots().await;

    let response = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        app.send(set_photo(&mo, &upload)),
    )
    .await
    .expect("refused once its wait is over");
    let retry_after = response.headers()[header::RETRY_AFTER].clone();
    let (status, body) = answer(response).await;

    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(body["code"], "busy");
    assert_eq!(
        body["detail"],
        "The server is busy processing other images. Try again in 30 seconds."
    );
    assert_eq!(retry_after, "30");
    assert_eq!(
        photo_columns(&app, mo.id).await.0,
        Some(media_id(&before)),
        "the old photo stays"
    );
    assert_eq!(
        status_of(&app, &mo, before["large"].as_str().unwrap()).await,
        StatusCode::OK
    );
    assert_eq!(media_ids(&app).await, rows_before, "nothing was made");
    let upload_id = Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap();
    assert_eq!(detached(&app, upload_id).await, Some(false), "to try again");
    assert_eq!(stored_files(&app), files_before);
    assert_eq!(
        app.audited("user.updated", mo.id).await.len(),
        1,
        "only the first"
    );
    assert_eq!(media.images_queued(), 0);
}

/// Holds `person`'s row as a photo change does, until the transaction ends.
async fn hold_person(app: &TestApp, person: Uuid) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(person)
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removal_that_waits_for_a_new_photo_removes_the_new_one(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let first = photo_from(&app, &mo, "first.png", &solid_png(200, 200)).await["photo"].clone();
    let upload = app.upload(&mo, "second.png", &solid_png(300, 300)).await;
    let held = hold_person(&app, mo.id).await;
    // Made and stored, the new photo waits for Mo's row; then the removal queues behind it.
    let setting = send_in_background(&app, set_photo(&mo, &upload));
    until_waiting_for_locks(&app, 1).await;
    let removing = send_in_background(&app, admin.delete(&photo_of(mo.id)));
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    let (status, set) = setting.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{set}");
    let (status, body) = removing.await.unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    // One at a time, in that order: the removal took the new photo, and blocks Entra's.
    let second = media_id(&set["photo"]);
    assert_eq!(photo_columns(&app, mo.id).await, (None, None, true));
    for photo in [media_id(&first), second] {
        assert_eq!(detached(&app, photo).await, Some(true), "{photo}");
    }
    assert_eq!(
        status_of(&app, &admin, set["photo"]["large"].as_str().unwrap()).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(app.audited("user.updated", mo.id).await.len(), 2);
    assert_eq!(
        app.audited("user.photo_removed", mo.id).await,
        [json!({"source": "upload"})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_new_photo_that_waits_for_a_removal_is_kept(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let first = photo_from(&app, &mo, "first.png", &solid_png(200, 200)).await["photo"].clone();
    let upload = app.upload(&mo, "second.png", &solid_png(300, 300)).await;
    let held = hold_person(&app, mo.id).await;
    // The removal waits for Mo's row; then the new photo, once made, queues behind it.
    let removing = send_in_background(&app, admin.delete(&photo_of(mo.id)));
    until_waiting_for_locks(&app, 1).await;
    let setting = send_in_background(&app, set_photo(&mo, &upload));
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    let (status, body) = removing.await.unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let (status, set) = setting.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{set}");

    // The removal took the first photo; Mo's own upload then lifted its block on Entra's.
    let second = media_id(&set["photo"]);
    assert_eq!(
        photo_columns(&app, mo.id).await,
        (Some(second), Some("upload".to_owned()), false)
    );
    assert_eq!(detached(&app, media_id(&first)).await, Some(true));
    assert_eq!(detached(&app, second).await, Some(false));
    assert_eq!(
        status_of(&app, &admin, set["photo"]["large"].as_str().unwrap()).await,
        StatusCode::OK
    );
    assert_eq!(
        status_of(&app, &admin, first["large"].as_str().unwrap()).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(app.audited("user.photo_removed", mo.id).await.len(), 1);
    assert_eq!(app.audited("user.updated", mo.id).await.len(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_photo_row_on_a_chat_message_is_served_only_to_those_who_see_the_message(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let photo = photo_from(&app, &ada, "ada.jpg", &jpeg(300, 300)).await["photo"].clone();
    // A photo is never on a chat message. Were one put on a message of a conversation between
    // Bo and Cy (by a bug, say), only the conversation decides: not the photo's "anyone signed
    // in", and not even for Ada, whose photo it is.
    let chat = app.direct(&bo, &cy).await;
    let message = app.say(&bo, &chat, "Look").await;
    sqlx::query(
        "insert into chat_message_attachments (message_id, media_id, position) values ($1, $2, 0)",
    )
    .bind(id_of(&message))
    .bind(media_id(&photo))
    .execute(&app.db)
    .await
    .unwrap();

    for variant in ["thumb", "large"] {
        let path = photo[variant].as_str().unwrap();
        for outsider in [&owner, &ada] {
            assert_eq!(
                status_of(&app, outsider, path).await,
                StatusCode::NOT_FOUND,
                "{variant}, outside the conversation"
            );
        }
        for member in [&bo, &cy] {
            let (status, headers, _) = fetch(&app, Some(member), path).await;
            assert_eq!(status, StatusCode::OK, "{variant}, in the conversation");
            assert_eq!(
                headers[header::CACHE_CONTROL],
                "private, no-cache",
                "revalidated as chat attachments are"
            );
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_sent_in_a_chat_message_never_becomes_a_photo(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let sent = app.upload(&ada, "sent.png", &solid_png(200, 200)).await;
    let (status, message) = answer(
        app.send(
            ada.post(&conversation_uri(&chat, "/messages"))
                .json(json!({"body": "For you", "attachments": [{"id": sent["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{message}");
    let posted = app.upload(&ada, "posted.png", &solid_png(200, 200)).await;
    let group = app.group(&ada, "Engines", "open").await;
    let (status, post) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "Hello", "attachments": [{"id": posted["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    let again = json!([{
        "field": "uploadId",
        "message": "This upload isn't available. Upload the photo again.",
    }]);

    // Taken, as every attachment is.
    let (status, body) = answer(app.send(set_photo(&ada, &sent)).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["errors"], again);
    // And by its attachment row alone, were it ever marked free (by a bug, say): nothing on a
    // chat message or a post becomes something anyone signed in can see.
    sqlx::query("update media set attached_at = null where id = any($1)")
        .bind(vec![id_of(&sent), id_of(&posted)])
        .execute(&app.db)
        .await
        .unwrap();
    for (what, upload) in [("on a chat message", &sent), ("on a post", &posted)] {
        let (status, body) = answer(app.send(set_photo(&ada, upload)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{what}: {body}");
        assert_eq!(body["errors"], again, "{what}");
    }
    assert_eq!(photo_columns(&app, ada.id).await, (None, None, false));
    assert!(app.audit("user.updated").await.is_empty());
    // Still on its message, for the conversation only.
    assert_eq!(
        status_of(&app, &bo, &media_uri(&sent, "thumb")).await,
        StatusCode::OK
    );
    assert_eq!(
        status_of(&app, &cy, &media_uri(&sent, "thumb")).await,
        StatusCode::NOT_FOUND
    );
}
