//! Moments past what the server's date type holds are refused wherever a list's cursor carries a
//! time: `9999-12-31T23:59:59-23:59` is valid RFC 3339, but in the year 10000 in UTC, and sending
//! it to Postgres would panic (a 500). The same cursor with an ordinary time is accepted, so each
//! test is about the time alone.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::accounts::TestApp;
use common::groups::{Person, answer, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const IN_RANGE: &str = "2027-01-01T00:00:00Z";
const OUT_OF_RANGE: &str = "9999-12-31T23:59:59-23:59";

/// `viewer` reads `uri` with a cursor whose `time` field is in range (200), then out of range
/// (422, naming the cursor).
async fn refuses_only_the_out_of_range_time(
    app: &TestApp,
    viewer: &Person,
    uri: &str,
    (time, id): (&str, &str),
) {
    for (at, expected) in [
        (IN_RANGE, StatusCode::OK),
        (OUT_OF_RANGE, StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let cursor = URL_SAFE_NO_PAD.encode(format!(
            r#"{{"{time}":"{at}","{id}":"{}"}}"#,
            Uuid::now_v7()
        ));
        let separator = if uri.contains('?') { '&' } else { '?' };
        let (status, body) = answer(
            app.send(viewer.get(&format!("{uri}{separator}cursor={cursor}")))
                .await,
        )
        .await;
        assert_eq!(status, expected, "{uri} after {at}: {body}");
        if expected == StatusCode::UNPROCESSABLE_ENTITY {
            assert_eq!(body["errors"][0]["field"], "cursor", "{body}");
        }
    }
}

/// A post in the company group, by `by`, with a poll when `poll` is given.
async fn company_post(app: &TestApp, by: &Person, poll: Option<Value>) -> Value {
    let company = app.company_group(by).await;
    let mut body = json!({"body": "Lunch on Friday?"});
    if let Some(poll) = poll {
        body["poll"] = poll;
    }
    let (status, post) = answer(
        app.send(
            by.post(&format!("/api/v1/groups/{}/posts", id_of(&company)))
                .json(body),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    post
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_reacted(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let post = company_post(&app, &owner, None).await;

    refuses_only_the_out_of_range_time(&app, &owner, &post_uri(&post, "/reactions"), ("r", "u"))
        .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_has_seen_a_post(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let post = company_post(&app, &owner, None).await;

    refuses_only_the_out_of_range_time(&app, &owner, &post_uri(&post, "/seen-by"), ("s", "u"))
        .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_voted(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let post = company_post(&app, &owner, Some(json!({"options": ["Yes", "No"]}))).await;
    let option = post["poll"]["options"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let uri = post_uri(&post, &format!("/poll/options/{option}/voters"));

    refuses_only_the_out_of_range_time(&app, &owner, &uri, ("v", "u")).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn announcements_and_who_acknowledged_them(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let post = company_post(&app, &owner, None).await;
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

    refuses_only_the_out_of_range_time(&app, &owner, "/api/v1/announcements", ("p", "a")).await;
    let acknowledged = format!(
        "/api/v1/announcements/{}/acknowledgements?status=acknowledged",
        id_of(&announcement)
    );
    refuses_only_the_out_of_range_time(&app, &owner, &acknowledged, ("k", "u")).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_audit_log(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    refuses_only_the_out_of_range_time(&app, &owner, "/api/v1/admin/audit", ("t", "a")).await;
}
