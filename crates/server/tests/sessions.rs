//! Signed-in devices: `GET /me/sessions`, `DELETE /me/sessions/{id}` and
//! `POST /me/sessions/revoke-others`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::{StatusCode, header};
use common::accounts::{Call, TestApp};
use common::body_json;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

async fn sessions(app: &TestApp, call: Call) -> Vec<Value> {
    let response = app.send(call).await;
    assert_eq!(response.status(), StatusCode::OK);
    body_json(response).await["items"]
        .as_array()
        .unwrap()
        .clone()
}

/// The ID of the session a bearer token belongs to.
async fn session_id(app: &TestApp, token: &str) -> String {
    let body = body_json(
        app.send(Call::get("/api/v1/auth/session").bearer(token))
            .await,
    )
    .await;
    body["session"]["id"].as_str().unwrap().to_owned()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_see_their_own_active_sessions_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let first = app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;
    let ended = app.sign_in("owner@example.com").await;
    app.send(Call::post("/api/v1/auth/logout").bearer(&ended.token))
        .await;
    app.create_user("ada@example.com", "Ada", "member").await;
    app.sign_in("ada@example.com").await;
    sqlx::query(
        "update sessions set last_seen_at = now() - interval '1 hour' where client = 'mobile'",
    )
    .execute(&app.db)
    .await
    .unwrap();

    let items = sessions(&app, Call::get("/api/v1/me/sessions").cookie(&cookie)).await;

    let summary: Vec<(&str, bool)> = items
        .iter()
        .map(|item| {
            (
                item["client"].as_str().unwrap(),
                item["current"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(summary, [("web", true), ("mobile", false)]);
    assert_eq!(
        items[1]["id"],
        session_id(&app, &first.token).await.as_str()
    );
    for key in ["userAgent", "ip", "createdAt", "lastSeenAt", "expiresAt"] {
        assert!(items[0].get(key).is_some(), "{key}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn signing_out_another_device_ends_its_session(db: PgPool) {
    let app = TestApp::new(db);
    let phone = app.set_up().await;
    let laptop = app.sign_in_web("owner@example.com").await;
    let phone_session = session_id(&app, &phone.token).await;

    let response = app
        .send(Call::delete(&format!("/api/v1/me/sessions/{phone_session}")).cookie(&laptop))
        .await;

    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(response.headers().get(header::SET_COOKIE), None);
    let phone_now = app
        .send(Call::get("/api/v1/auth/session").bearer(&phone.token))
        .await;
    assert_eq!(phone_now.status(), StatusCode::UNAUTHORIZED);
    let laptop_now = app
        .send(Call::get("/api/v1/auth/session").cookie(&laptop))
        .await;
    assert_eq!(laptop_now.status(), StatusCode::OK);

    let entries = app.audit("session.revoked").await;
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].actor_user_id, Some(phone.id()));
    assert_eq!(entries[0].target_type, "session");
    assert_eq!(entries[0].target_id.unwrap().to_string(), phone_session);
    assert_eq!(
        entries[0].details,
        json!({"client": "mobile", "via": "revoke_one"})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn ending_the_current_web_session_clears_its_cookie(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;
    let items = sessions(&app, Call::get("/api/v1/me/sessions").cookie(&cookie)).await;
    let current = items.iter().find(|item| item["current"] == true).unwrap();

    let response = app
        .send(
            Call::delete(&format!(
                "/api/v1/me/sessions/{}",
                current["id"].as_str().unwrap()
            ))
            .cookie(&cookie),
        )
        .await;

    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let cleared = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(cleared.contains("Max-Age=0"), "{cleared}");
    let after = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    assert_eq!(after.status(), StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn other_peoples_and_unknown_sessions_are_not_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("ada@example.com", "Ada", "member").await;
    let ada = app.sign_in("ada@example.com").await;
    let adas_session = session_id(&app, &ada.token).await;
    let unknown = Uuid::now_v7().to_string();

    for id in [adas_session.as_str(), unknown.as_str(), "not-an-id"] {
        let response = app
            .send(Call::delete(&format!("/api/v1/me/sessions/{id}")).bearer(&owner.token))
            .await;

        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{id}");
        assert_eq!(body_json(response).await["code"], "not_found", "{id}");
    }
    let still_signed_in = app
        .send(Call::get("/api/v1/auth/session").bearer(&ada.token))
        .await;
    assert_eq!(still_signed_in.status(), StatusCode::OK);
    assert!(app.audit("session.revoked").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn signing_out_other_devices_keeps_the_current_one(db: PgPool) {
    let app = TestApp::new(db);
    let phone = app.set_up().await;
    let tablet = app.sign_in("owner@example.com").await;
    let laptop = app.sign_in_web("owner@example.com").await;
    app.create_user("ada@example.com", "Ada", "member").await;
    let ada = app.sign_in("ada@example.com").await;

    let response = app
        .send(Call::post("/api/v1/me/sessions/revoke-others").cookie(&laptop))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body_json(response).await, json!({"revoked": 2}));
    for token in [&phone.token, &tablet.token] {
        let response = app
            .send(Call::get("/api/v1/auth/session").bearer(token))
            .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    let laptop_now = app
        .send(Call::get("/api/v1/auth/session").cookie(&laptop))
        .await;
    assert_eq!(laptop_now.status(), StatusCode::OK);
    let ada_now = app
        .send(Call::get("/api/v1/auth/session").bearer(&ada.token))
        .await;
    assert_eq!(
        ada_now.status(),
        StatusCode::OK,
        "other people are unaffected"
    );
    let entries = app.audit("session.revoked").await;
    assert_eq!(entries.len(), 2);
    assert!(
        entries
            .iter()
            .all(|entry| entry.details["via"] == "revoke_others")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn session_changes_by_cookie_need_the_web_client_header(db: PgPool) {
    let app = TestApp::new(db);
    let phone = app.set_up().await;
    let laptop = app.sign_in_web("owner@example.com").await;
    let phone_session = session_id(&app, &phone.token).await;

    let revoke_one = app
        .send(Call::delete(&format!("/api/v1/me/sessions/{phone_session}")).raw_cookie(&laptop))
        .await;
    let revoke_others = app
        .send(Call::post("/api/v1/me/sessions/revoke-others").raw_cookie(&laptop))
        .await;

    assert_eq!(revoke_one.status(), StatusCode::FORBIDDEN);
    assert_eq!(revoke_others.status(), StatusCode::FORBIDDEN);
    let phone_now = app
        .send(Call::get("/api/v1/auth/session").bearer(&phone.token))
        .await;
    assert_eq!(phone_now.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sessions_ended_over_a_week_ago_are_pruned(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let session = |label: &'static str, expires: &'static str, revoked: Option<&'static str>| {
        let db = app.db.clone();
        let user = owner.id();
        async move {
            sqlx::query(
                "insert into sessions (user_id, token_hash, client, user_agent, expires_at, revoked_at) \
                 values ($1, sha256($2::bytea), 'web', $2, now() + $3::interval, now() + $4::interval)",
            )
            .bind(user)
            .bind(label)
            .bind(expires)
            .bind(revoked)
            .execute(&db)
            .await
            .unwrap();
        }
    };
    session("expired long ago", "-8 days", None).await;
    session("expired yesterday", "-1 day", None).await;
    session("revoked long ago", "20 days", Some("-8 days")).await;
    session("revoked just now", "20 days", Some("-1 hour")).await;

    let pruned = beacon_server::auth::session::prune(&app.db).await.unwrap();

    assert_eq!(pruned, 2);
    let kept: Vec<Option<String>> =
        sqlx::query_scalar("select user_agent from sessions order by user_agent nulls first")
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(
        kept,
        [
            None,
            Some("expired yesterday".into()),
            Some("revoked just now".into())
        ],
        "the owner's setup session and the recent ones stay"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sessions_past_their_cap_and_ended_reset_links_are_pruned_a_week_later(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    // Rows whose expiry says nothing: only their age (and the cap) ends them.
    for (label, client, age) in [
        ("web past its cap long ago", "web", "98 days"),
        ("web past its cap lately", "web", "92 days"),
        ("mobile past its cap long ago", "mobile", "188 days"),
        ("mobile within its cap", "mobile", "100 days"),
    ] {
        sqlx::query(
            "insert into sessions (user_id, token_hash, client, user_agent, created_at, expires_at) \
             values ($1, sha256($2::bytea), $3, $2, now() - $4::interval, now() + interval '1 day')",
        )
        .bind(owner.id())
        .bind(label)
        .bind(client)
        .bind(age)
        .execute(&app.db)
        .await
        .unwrap();
    }
    let ada = app.create_user("ada@example.com", "Ada", "member").await;
    let grace = app
        .create_user("grace@example.com", "Grace", "member")
        .await;
    // A person has one open (unused, unrevoked) link at most, expired or not: Grace's is the
    // expired one.
    for (label, person, expires, used, revoked) in [
        ("expired long ago", grace, "-8 days", None, None),
        ("used long ago", ada, "1 hour", Some("-8 days"), None),
        ("revoked long ago", ada, "1 hour", None, Some("-8 days")),
        ("used lately", ada, "1 hour", Some("-1 day"), None),
        ("open", ada, "1 hour", None, None),
    ] {
        sqlx::query(
            "insert into password_resets (user_id, issued_by, token_hash, expires_at, used_at, \
                 revoked_at) \
             values ($1, $2, sha256($3::bytea), now() + $4::interval, now() + $5::interval, \
                 now() + $6::interval)",
        )
        .bind(person)
        .bind(owner.id())
        .bind(label)
        .bind(expires)
        .bind(used)
        .bind(revoked)
        .execute(&app.db)
        .await
        .unwrap();
    }

    let pruned = beacon_server::auth::session::prune(&app.db).await.unwrap();

    assert_eq!(pruned, 5);
    let kept: Vec<Option<String>> = sqlx::query_scalar(
        "select user_agent from sessions where user_id = $1 order by user_agent nulls first",
    )
    .bind(owner.id())
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(
        kept,
        [
            None,
            Some("mobile within its cap".into()),
            Some("web past its cap lately".into())
        ]
    );
    let links: i64 = sqlx::query_scalar("select count(*) from password_resets")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(links, 2, "the used-lately and open links stay");
}
