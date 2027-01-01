//! Names in cursors, and control characters in `q`, wherever a list takes them. A cursor's name
//! goes to Postgres, which can't take a NUL (a 500), so a tampered cursor whose name nothing
//! listed could have (a control character, or over 200 characters) is refused as
//! `validation_failed` on `cursor`. The same hand-made cursor with an ordinary name is accepted,
//! so each test is about the name alone. In `q`, control characters are spaces, as in search.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::accounts::TestApp;
use common::groups::{Person, answer, group_uri, id_of};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// `viewer` reads `uri` with cursors made by `cursor` (a list's fields around a name): with names
/// something listed could have (200), then with names nothing could have (422, naming the
/// cursor).
async fn refuses_only_unfit_names(
    app: &TestApp,
    viewer: &Person,
    uri: &str,
    cursor: impl Fn(&str) -> Value,
) {
    let fit = ["ada lovelace".to_owned(), "a".repeat(200)];
    let unfit = [
        "nul\u{0}byte".to_owned(),
        "bell\u{7}".to_owned(),
        "a".repeat(201),
    ];
    let cases = fit.iter().map(|name| (name, StatusCode::OK)).chain(
        unfit
            .iter()
            .map(|name| (name, StatusCode::UNPROCESSABLE_ENTITY)),
    );
    for (name, expected) in cases {
        let encoded = URL_SAFE_NO_PAD.encode(cursor(name).to_string());
        let separator = if uri.contains('?') { '&' } else { '?' };
        let (status, body) = answer(
            app.send(viewer.get(&format!("{uri}{separator}cursor={encoded}")))
                .await,
        )
        .await;
        assert_eq!(status, expected, "{uri} after {name:?}: {body}");
        if expected == StatusCode::UNPROCESSABLE_ENTITY {
            assert_eq!(body["code"], "validation_failed", "{body}");
            assert_eq!(body["errors"][0]["field"], "cursor", "{body}");
        }
    }
}

/// `viewer`'s page of `uri`, which must answer 200.
async fn ok(app: &TestApp, viewer: &Person, uri: &str) -> Value {
    let (status, body) = answer(app.send(viewer.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    body
}

/// The `name` (groups) or `user.displayName` (members) of each item on a page.
fn names(page: &Value, field: &str) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item.pointer(field).unwrap().as_str().unwrap().to_owned())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn discovering_groups(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    refuses_only_unfit_names(
        &app,
        &owner,
        "/api/v1/groups?scope=discover",
        |name| json!({"n": name, "g": Uuid::now_v7()}),
    )
    .await;
    refuses_only_unfit_names(
        &app,
        &owner,
        "/api/v1/groups?scope=discover&q=eng",
        |name| json!({"n": name, "g": Uuid::now_v7()}),
    )
    .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn discovering_groups_with_control_characters_in_q(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let lena = app.person("Lena Park", "member").await;
    app.group(&lena, "Engineering", "open").await;

    let found = ok(&app, &owner, "/api/v1/groups?scope=discover&q=%00eng%07").await;

    assert_eq!(names(&found, "/name"), ["Engineering"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_groups_members(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let members = group_uri(&app.company_group(&owner).await, "/members");

    refuses_only_unfit_names(
        &app,
        &owner,
        &members,
        |name| json!({"r": 2, "n": name, "u": Uuid::now_v7()}),
    )
    .await;
    refuses_only_unfit_names(
        &app,
        &owner,
        &format!("{members}?q=ada"),
        |name| json!({"r": 2, "n": name, "u": Uuid::now_v7()}),
    )
    .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_groups_members_with_control_characters_in_q(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    app.person("Ada Lovelace", "member").await;
    let members = group_uri(&app.company_group(&owner).await, "/members");

    let found = ok(&app, &owner, &format!("{members}?q=%00ada%07")).await;

    assert_eq!(names(&found, "/user/displayName"), ["Ada Lovelace"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_hasnt_acknowledged_an_announcement(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Lunch on Friday?").await;
    let (status, announcement) = answer(
        app.send(
            owner
                .post("/api/v1/announcements")
                .json(json!({"postId": post["id"], "title": "Lunch"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{announcement}");
    let pending = format!(
        "/api/v1/announcements/{}/acknowledgements?status=pending",
        id_of(&announcement)
    );

    refuses_only_unfit_names(
        &app,
        &owner,
        &pending,
        |name| json!({"n": name, "i": Uuid::now_v7()}),
    )
    .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_org_chart(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let reports = format!("/api/v1/org-chart/{}/reports", owner.id);

    refuses_only_unfit_names(
        &app,
        &owner,
        "/api/v1/org-chart",
        |name| json!({"v": 1, "l": "top", "z": false, "n": name, "i": Uuid::now_v7()}),
    )
    .await;
    refuses_only_unfit_names(
        &app,
        &owner,
        &reports,
        |name| json!({"v": 1, "l": owner.id.to_string(), "n": name, "i": Uuid::now_v7()}),
    )
    .await;
}
