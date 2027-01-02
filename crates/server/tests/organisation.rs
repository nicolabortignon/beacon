//! Admin › Organisation (Fomalhaut part 3) over HTTP: owners and admins rename the organisation
//! and give it a logo. The logo is remade by the media worker as two transparent squares, and
//! served without a session only while it's the logo.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::io::Cursor;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use axum::http::{StatusCode, header};
use beacon_server::AppState;
use beacon_server::cleanup;
use beacon_server::media::sandbox::{WORKER_NAME, Worker};
use common::accounts::{Call, TestApp, test_media};
use common::body_bytes;
use common::groups::{Person, answer, group_uri, send_in_background, until_waiting_for_locks};
use common::media::{PDF, SVG, claims_to_be, inline, media_uri, phone_photo};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const ORGANISATION: &str = "/api/v1/admin/organisation";
const LOGO: &str = "/api/v1/admin/organisation/logo";

fn rename(by: &Person, name: &str) -> Call {
    by.patch(ORGANISATION, json!({"name": name}))
}

fn set_logo(by: &Person, upload: &Value) -> Call {
    by.put(LOGO, json!({"uploadId": upload["id"]}))
}

async fn setup_status(app: &TestApp) -> Value {
    let (status, body) = answer(app.send(Call::get("/api/v1/setup")).await).await;
    assert_eq!(status, StatusCode::OK);
    body
}

/// The `instance.updated` entries' details, oldest first.
async fn updates(app: &TestApp) -> Vec<Value> {
    app.audit("instance.updated")
        .await
        .into_iter()
        .map(|row| {
            assert_eq!(row.target_type, "instance");
            assert_eq!(row.target_id, None);
            row.details
        })
        .collect()
}

/// A PNG of one opaque colour.
fn solid_png(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
    let pixels = rgb.repeat((width * height) as usize);
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    out
}

/// A decoded WebP: its side and RGBA pixels.
struct Square {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

impl Square {
    fn alpha(&self, x: u32, y: u32) -> u8 {
        self.rgba[((y * self.width + x) * 4 + 3) as usize]
    }
}

fn decode_webp(bytes: &[u8]) -> Square {
    let mut decoder = image_webp::WebPDecoder::new(Cursor::new(bytes)).expect("a WebP");
    let (width, height) = decoder.dimensions();
    let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
    decoder.read_image(&mut pixels).unwrap();
    let rgba = if decoder.has_alpha() {
        pixels
    } else {
        pixels
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|[r, g, b]| [*r, *g, *b, 255])
            .collect()
    };
    Square {
        width,
        height,
        rgba,
    }
}

/// `GET` of a logo path without a session: its status, headers and body.
async fn fetch(
    app: &TestApp,
    path: &str,
    if_none_match: Option<&str>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut call = Call::get(path);
    if let Some(etag) = if_none_match {
        call = call.header(header::IF_NONE_MATCH, etag);
    }
    let response = app.send(call).await;
    let status = response.status();
    let headers = response.headers().clone();
    (status, headers, body_bytes(response).await.to_vec())
}

/// Posts to the company group as `by`, with `upload` attached, which must succeed.
async fn post_with(app: &TestApp, by: &Person, upload: &Value) {
    let group = app.company_group(by).await;
    let (status, post) = answer(
        app.send(
            by.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "Our new look", "attachments": [{"id": upload["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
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

/// Begins a transaction of the test's own that holds the instance row, as every change to the
/// organisation does, until it commits.
async fn hold_instance(app: &TestApp) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from instance for update")
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

async fn demote(held: &mut sqlx::PgConnection, person: &Person) {
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(person.id)
        .execute(held)
        .await
        .unwrap();
}

/// Sets a logo from `bytes` as `by`, which must succeed, returning the organisation.
async fn logo_from(app: &TestApp, by: &Person, file_name: &str, bytes: &[u8]) -> Value {
    let upload = app.upload(by, file_name, bytes).await;
    let (status, body) = answer(app.send(set_logo(by, &upload)).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

// The name.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_rename_the_organisation_on_the_record(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;

    let (status, body) = answer(app.send(rename(&owner, "  Example Group  ")).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, json!({"name": "Example Group", "logo": null}));
    let (status, body) = answer(app.send(rename(&admin, "Example plc")).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    assert_eq!(
        setup_status(&app).await,
        json!({"needsSetup": false, "orgName": "Example plc", "orgLogo": null})
    );
    assert_eq!(
        updates(&app).await,
        [
            json!({"fields": ["name"], "from": "Example Ltd", "to": "Example Group"}),
            json!({"fields": ["name"], "from": "Example Group", "to": "Example plc"}),
        ]
    );
    let actors: Vec<Option<Uuid>> = app
        .audit("instance.updated")
        .await
        .iter()
        .map(|row| row.actor_user_id)
        .collect();
    assert_eq!(actors, [Some(owner.id), Some(admin.id)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_and_strangers_change_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    let upload = app
        .upload(&member, "logo.png", &solid_png(200, 200, [1, 2, 3]))
        .await;

    for call in [
        rename(&member, "Mine now"),
        set_logo(&member, &upload),
        member.delete(LOGO),
    ] {
        let (status, body) = answer(app.send(call).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    }
    for call in [
        Call::patch(ORGANISATION).json(json!({"name": "Anyone's"})),
        Call::delete(LOGO),
    ] {
        assert_eq!(app.send(call).await.status(), StatusCode::UNAUTHORIZED);
    }
    assert_eq!(setup_status(&app).await["orgName"], "Example Ltd");
    assert!(updates(&app).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_name_is_checked_as_setup_checks_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    for (name, message) in [
        ("   ", "This can't be empty."),
        (
            "Example\nLtd",
            "Remove line breaks and other control characters.",
        ),
        ("Exam\u{202E}ple", "Remove invisible formatting characters."),
        (&"x".repeat(101), "Use at most 100 characters."),
    ] {
        let (status, body) = answer(app.send(rename(&owner, name)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{name:?}: {body}");
        assert_eq!(
            body["errors"],
            json!([{"field": "name", "message": message}]),
            "{name:?}"
        );
    }
    let (status, _) = answer(
        app.send(owner.patch(ORGANISATION, json!({"name": "Ok", "logo": null})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "unknown fields");
    // The same name again changes nothing and isn't recorded.
    let (status, body) = answer(app.send(rename(&owner, " Example Ltd ")).await).await;
    assert_eq!(
        (status, body["name"].clone()),
        (StatusCode::OK, json!("Example Ltd"))
    );
    assert!(updates(&app).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn renaming_is_limited_to_20_changes_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for n in 0..20 {
        let (status, body) = answer(app.send(rename(&owner, &format!("Name {n}"))).await).await;
        assert_eq!(status, StatusCode::OK, "{n}: {body}");
    }
    // The same name isn't a change, so it isn't counted or refused.
    let (status, _) = answer(app.send(rename(&owner, "Name 19")).await).await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = answer(app.send(rename(&owner, "One more")).await).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{body}");
    assert_eq!(body["code"], "rate_limited");
    assert_eq!(setup_status(&app).await["orgName"], "Name 19");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_the_change_waits_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mut held = hold_instance(&app).await;
    let waiting = send_in_background(&app, rename(&admin, "Ada's now"));
    until_waiting_for_locks(&app, 1).await;
    demote(&mut held, &admin).await;
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(setup_status(&app).await["orgName"], "Example Ltd");
    assert!(updates(&app).await.is_empty());
}

// The logo.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_logo_is_two_transparent_squares_served_to_anyone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // Wide: 4 to 1, so a band across the middle of each square.
    let upload = app
        .upload(&owner, "logo.png", &solid_png(800, 200, [20, 40, 200]))
        .await;

    let (status, body) = answer(app.send(set_logo(&owner, &upload)).await).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    let logo = &body["logo"];
    let id = logo["id"].as_str().unwrap();
    assert_ne!(
        id,
        upload["id"].as_str().unwrap(),
        "the logo is media of its own"
    );
    assert_eq!(
        body,
        json!({
            "name": "Example Ltd",
            "logo": {
                "id": id,
                "small": format!("/api/v1/organisation/logo/{id}/96"),
                "large": format!("/api/v1/organisation/logo/{id}/192"),
            },
        })
    );
    assert_eq!(setup_status(&app).await["orgLogo"], *logo);

    for (key, side) in [("small", 96), ("large", 192)] {
        let (status, headers, bytes) = fetch(&app, logo[key].as_str().unwrap(), None).await;
        assert_eq!(status, StatusCode::OK, "{key}");
        assert_eq!(headers[header::CONTENT_TYPE], "image/webp");
        assert_eq!(headers[header::CACHE_CONTROL], "no-cache");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(
            headers[header::CONTENT_SECURITY_POLICY],
            "default-src 'none'; sandbox"
        );
        assert_eq!(
            headers[header::CONTENT_DISPOSITION],
            inline("logo.webp").as_str()
        );
        assert_eq!(
            headers[header::CONTENT_LENGTH],
            bytes.len().to_string().as_str()
        );
        let square = decode_webp(&bytes);
        assert_eq!((square.width, square.height), (side, side), "{key}");
        // Padded above and below, the full width across the middle.
        let band = side / 4;
        assert_eq!(square.alpha(side / 2, 0), 0, "{key}: transparent above");
        assert_eq!(
            square.alpha(side / 2, side - 1),
            0,
            "{key}: transparent below"
        );
        assert_eq!(square.alpha(side / 2, (side - band) / 2 - 1), 0, "{key}");
        for x in [0, side / 2, side - 1] {
            assert_eq!(square.alpha(x, side / 2), 255, "{key}: not cropped at {x}");
        }

        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        let (status, _, bytes) = fetch(&app, logo[key].as_str().unwrap(), Some(&etag)).await;
        assert_eq!(status, StatusCode::NOT_MODIFIED);
        assert!(bytes.is_empty());
    }
    assert_eq!(
        updates(&app).await,
        [json!({"fields": ["logo"], "from": null, "to": id})]
    );
    // The upload it came from is detached: no longer served, and left, files and all, for the
    // clean-up to take 30 days later.
    let detached: bool =
        sqlx::query_scalar("select detached_at is not null from media where id = $1")
            .bind(Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap())
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(detached);
    let response = app.send(owner.get(&media_uri(&upload, "large"))).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(stored_files(&app), 2 + 3, "the logo's and the upload's");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn jpegs_and_gifs_make_logos_too(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for (file_name, bytes) in [
        ("photo.jpg", phone_photo(300, 200, 6)),
        ("sparkle.gif", animation_of(120)),
    ] {
        let body = logo_from(&app, &owner, file_name, &bytes).await;
        let (status, _, bytes) = fetch(&app, body["logo"]["large"].as_str().unwrap(), None).await;
        assert_eq!(status, StatusCode::OK, "{file_name}");
        let square = decode_webp(&bytes);
        assert_eq!((square.width, square.height), (192, 192), "{file_name}");
    }
}

/// An animated GIF of two `side` × `side` frames.
fn animation_of(side: u16) -> Vec<u8> {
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

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_the_callers_own_unused_images_of_96_pixels_or_more_become_logos(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let svg = app.upload(&owner, "logo.svg", SVG).await;
    let pdf = app.upload(&owner, "logo.pdf", PDF).await;
    let tiny = app
        .upload(&owner, "tiny.png", &solid_png(95, 40, [9, 9, 9]))
        .await;
    let theirs = app
        .upload(&admin, "logo.png", &solid_png(200, 200, [9, 9, 9]))
        .await;
    let posted = app
        .upload(&owner, "posted.png", &solid_png(200, 200, [9, 9, 9]))
        .await;
    post_with(&app, &owner, &posted).await;
    let mine = app
        .upload(&owner, "logo.png", &solid_png(200, 200, [9, 9, 9]))
        .await;
    sqlx::query("update media set detached_at = now() where id = $1")
        .bind(Uuid::parse_str(mine["id"].as_str().unwrap()).unwrap())
        .execute(&app.db)
        .await
        .unwrap();
    let choose = "Choose a PNG, JPEG, GIF or WebP image.";
    let again = "This upload isn't available. Upload the logo again.";
    let small = "This image is too small for a logo. Use one at least 96 pixels wide or tall.";

    for (what, upload_id, message) in [
        ("an SVG", svg["id"].clone(), choose),
        ("a PDF", pdf["id"].clone(), choose),
        ("a tiny image", tiny["id"].clone(), small),
        ("someone else's", theirs["id"].clone(), again),
        ("one on a post", posted["id"].clone(), again),
        ("a detached one", mine["id"].clone(), again),
        ("an unknown one", json!(Uuid::now_v7()), again),
    ] {
        let (status, body) = answer(
            app.send(owner.put(LOGO, json!({"uploadId": upload_id})))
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
    let (status, _) = answer(app.send(owner.put(LOGO, json!({"uploadId": "logo"}))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "not a UUID");
    assert_eq!(setup_status(&app).await["orgLogo"], Value::Null);
    assert!(updates(&app).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn oversized_images_never_get_as_far_as_a_logo(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // Over 64 megapixels by its header, and over the server's upload limit: uploads refuse both.
    let (status, body) = answer(
        app.send(owner.upload("huge.jpg", &claims_to_be(10_000, 10_000)))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let too_big = vec![0u8; common::accounts::UPLOAD_MAX_BYTES as usize + 1];
    let (status, body) = answer(app.send(owner.upload("huge.png", &too_big)).await).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{body}");
    assert_eq!(body["code"], "upload_too_large");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_logo_is_served_only_while_it_is_the_logo(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let first = logo_from(&app, &owner, "one.png", &solid_png(200, 200, [200, 0, 0])).await;
    let first = first["logo"].clone();
    let first_id = first["id"].as_str().unwrap().to_owned();

    // Not through the media endpoint, not even to whoever set it.
    let (status, _) = answer(app.send(owner.get(&media_uri(&first, "large"))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // No other media by ID, nor sizes it doesn't have.
    let upload = app
        .upload(&owner, "other.png", &solid_png(200, 200, [0, 0, 200]))
        .await;
    for path in [
        format!(
            "/api/v1/organisation/logo/{}/96",
            upload["id"].as_str().unwrap()
        ),
        format!("/api/v1/organisation/logo/{first_id}/full"),
        format!("/api/v1/organisation/logo/{first_id}/400"),
        "/api/v1/organisation/logo/not-an-id/96".to_owned(),
    ] {
        assert_eq!(
            fetch(&app, &path, None).await.0,
            StatusCode::NOT_FOUND,
            "{path}"
        );
    }

    // Replaced: the old one stops at once.
    let (status, body) = answer(app.send(set_logo(&owner, &upload)).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let second = body["logo"].clone();
    for key in ["small", "large"] {
        let old = fetch(&app, first[key].as_str().unwrap(), None).await.0;
        assert_eq!(old, StatusCode::NOT_FOUND, "the old {key}");
        let new = fetch(&app, second[key].as_str().unwrap(), None).await.0;
        assert_eq!(new, StatusCode::OK, "the new {key}");
    }

    // Removed: nothing is served, and the wordmark shows.
    let (status, body) = answer(app.send(owner.delete(LOGO)).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, json!({"name": "Example Ltd", "logo": null}));
    assert_eq!(setup_status(&app).await["orgLogo"], Value::Null);
    for key in ["small", "large"] {
        assert_eq!(
            fetch(&app, second[key].as_str().unwrap(), None).await.0,
            StatusCode::NOT_FOUND
        );
    }
    // Removing it again changes nothing.
    let (status, _) = answer(app.send(owner.delete(LOGO)).await).await;
    assert_eq!(status, StatusCode::OK);

    let second_id = second["id"].as_str().unwrap();
    assert_eq!(
        updates(&app).await,
        [
            json!({"fields": ["logo"], "from": null, "to": first_id}),
            json!({"fields": ["logo"], "from": first_id, "to": second_id}),
            json!({"fields": ["logo"], "from": second_id, "to": null}),
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_clean_up_keeps_the_logo_and_removes_replaced_ones_after_30_days(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    logo_from(&app, &owner, "one.png", &solid_png(200, 200, [200, 0, 0])).await;
    let second = logo_from(&app, &owner, "two.png", &solid_png(200, 200, [0, 200, 0])).await;
    let second = second["logo"].clone();
    let rows: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(rows, 4, "two logos and the two uploads they came from");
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

    let ids: Vec<Uuid> = sqlx::query_scalar("select id from media order by id")
        .fetch_all(&app.db)
        .await
        .unwrap();
    assert_eq!(
        ids,
        [Uuid::parse_str(second["id"].as_str().unwrap()).unwrap()]
    );
    assert_eq!(
        fetch(&app, second["large"].as_str().unwrap(), None).await.0,
        StatusCode::OK,
        "the logo, files and all"
    );
    assert_eq!(
        stored_files(&app),
        2,
        "only the logo's: the replaced one's and both uploads' went with their rows"
    );
}

/// A worker that notes each job's operation in `log`, then runs the real worker, unless
/// `behaviour` says otherwise for a logo.
fn wrapped_worker(dir: &Path, log: &Path, logo_behaviour: &str) -> Worker {
    let path = dir.join(WORKER_NAME);
    let real = env!("CARGO_BIN_EXE_beacon-media-worker");
    std::fs::write(
        &path,
        format!(
            "#!/bin/sh\necho \"$1\" >> '{}'\n[ \"$1\" = logo ] && {{ {logo_behaviour}; }}\nexec '{real}' \"$@\"\n",
            log.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    Worker::new(path).unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_logo_is_made_by_the_media_worker_never_in_the_server(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let workers = tempfile::tempdir().unwrap();
    let log = workers.path().join("jobs.log");
    let worker = wrapped_worker(workers.path(), &log, ":");
    let media = test_media(root.path()).with_worker(worker);
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let owner = app.organisation().await;
    let upload = app
        .upload(&owner, "logo.png", &solid_png(200, 100, [1, 2, 3]))
        .await;
    std::fs::write(&log, "").unwrap();

    let (status, body) = answer(app.send(set_logo(&owner, &upload)).await).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    let jobs = std::fs::read_to_string(&log).unwrap();
    assert_eq!(jobs.lines().collect::<Vec<_>>(), ["probe", "logo"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_logo_whose_worker_crashes_is_refused_and_nothing_changes(db: PgPool) {
    let root = tempfile::tempdir().unwrap();
    let workers = tempfile::tempdir().unwrap();
    let log = workers.path().join("jobs.log");
    let worker = wrapped_worker(workers.path(), &log, "kill -SEGV $$");
    let media = test_media(root.path()).with_worker(worker);
    let app = TestApp::with_state(AppState::for_tests().with_media(media), db);
    let owner = app.organisation().await;
    let upload = app
        .upload(&owner, "logo.png", &solid_png(200, 100, [1, 2, 3]))
        .await;

    let (status, body) = answer(app.send(set_logo(&owner, &upload)).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(
        body["errors"],
        json!([{"field": "uploadId", "message": "This image couldn't be processed. Try another file."}])
    );
    assert_eq!(setup_status(&app).await["orgLogo"], Value::Null);
    assert!(updates(&app).await.is_empty());
    let rows: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(rows, 1, "only the upload, which can be tried again");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_logos_set_at_once_leave_one_logo_and_both_on_the_record(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let one = app
        .upload(&owner, "one.png", &solid_png(200, 200, [200, 0, 0]))
        .await;
    let two = app
        .upload(&admin, "two.png", &solid_png(200, 200, [0, 200, 0]))
        .await;

    let (a, b) = tokio::join!(
        app.send(set_logo(&owner, &one)),
        app.send(set_logo(&admin, &two))
    );
    assert_eq!((a.status(), b.status()), (StatusCode::OK, StatusCode::OK));

    let entries = updates(&app).await;
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["from"], Value::Null);
    assert_eq!(
        entries[1]["from"], entries[0]["to"],
        "the second replaced the first"
    );
    let current = setup_status(&app).await["orgLogo"]["id"].clone();
    assert_eq!(current, entries[1]["to"]);
    let attached: i64 = sqlx::query_scalar(
        "select count(*) from media where attached_at is not null and detached_at is null",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(attached, 1, "one logo");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_their_logo_is_made_changes_nothing_and_leaves_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let upload = app
        .upload(&admin, "logo.png", &solid_png(200, 200, [1, 2, 3]))
        .await;
    let files_before = stored_files(&app);
    let mut held = hold_instance(&app).await;
    // Made and stored by now, waiting only to become the logo.
    let waiting = send_in_background(&app, set_logo(&admin, &upload));
    until_waiting_for_locks(&app, 1).await;
    demote(&mut held, &admin).await;
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(setup_status(&app).await["orgLogo"], Value::Null);
    assert!(updates(&app).await.is_empty());
    let ids: Vec<Uuid> = sqlx::query_scalar("select id from media")
        .fetch_all(&app.db)
        .await
        .unwrap();
    assert_eq!(
        ids,
        [Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap()],
        "only the upload: the logo made from it is taken back"
    );
    assert_eq!(stored_files(&app), files_before, "the logo's files too");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_removing_the_logo_leaves_it(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let body = logo_from(&app, &admin, "logo.png", &solid_png(200, 200, [1, 2, 3])).await;
    let logo = body["logo"].clone();
    let mut held = hold_instance(&app).await;
    let waiting = send_in_background(&app, admin.delete(LOGO));
    until_waiting_for_locks(&app, 1).await;
    demote(&mut held, &admin).await;
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(setup_status(&app).await["orgLogo"], logo);
    assert_eq!(
        fetch(&app, logo["large"].as_str().unwrap(), None).await.0,
        StatusCode::OK
    );
    assert_eq!(updates(&app).await.len(), 1, "only its setting");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_posted_while_its_logo_is_made_stays_on_its_post(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let upload = app
        .upload(&owner, "logo.png", &solid_png(200, 200, [1, 2, 3]))
        .await;
    let upload_id = Uuid::parse_str(upload["id"].as_str().unwrap()).unwrap();
    let held = hold_instance(&app).await;
    let waiting = send_in_background(&app, set_logo(&owner, &upload));
    until_waiting_for_locks(&app, 1).await;
    // Past the checks, so only the upload's deletion can still notice.
    post_with(&app, &owner, &upload).await;
    held.commit().await.unwrap();

    let (status, body) = waiting.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(setup_status(&app).await["orgLogo"], body["logo"]);
    let on_post: bool = sqlx::query_scalar(
        "select attached_at is not null and detached_at is null from media where id = $1",
    )
    .bind(upload_id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(on_post, "the upload is still there, on its post");
    let response = app.send(owner.get(&media_uri(&upload, "large"))).await;
    assert_eq!(response.status(), StatusCode::OK, "and its files with it");
}
