//! Changing your own password: `POST /me/password` (Hadar, F1 of the security baseline).
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::time::Duration;

use axum::http::{StatusCode, header};
use common::accounts::{Call, PASSWORD, TestApp, session_cookie};
use common::groups::{answer, send_in_background, until_waiting_for_locks};
use common::realtime::{Handshake, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;

const CHANGE: &str = "/api/v1/me/password";
const NEW_PASSWORD: &str = "a lighthouse on the north shore";

fn change(current: &str, new: &str) -> Value {
    json!({"currentPassword": current, "newPassword": new})
}

/// Ada Lovelace, a member with the test password, signed in on a phone.
async fn ada(app: &TestApp) -> common::accounts::SignedIn {
    app.set_up().await;
    app.create_user("ada.lovelace@example.com", "Ada Lovelace", "member")
        .await;
    app.sign_in("ada.lovelace@example.com").await
}

/// Whether `password` signs Ada in.
async fn signs_in(app: &TestApp, password: &str) -> bool {
    let response = app
        .send(Call::post("/api/v1/auth/login").json(json!({
            "email": "ada.lovelace@example.com", "password": password, "client": "mobile",
        })))
        .await;
    response.status() == StatusCode::OK
}

/// The field errors of a problem, as (field, message).
fn field_errors(problem: &Value) -> Vec<(String, String)> {
    problem["errors"]
        .as_array()
        .map(|errors| {
            errors
                .iter()
                .map(|error| {
                    (
                        error["field"].as_str().unwrap().to_owned(),
                        error["message"].as_str().unwrap().to_owned(),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

fn fields(problem: &Value) -> Vec<String> {
    field_errors(problem)
        .into_iter()
        .map(|(field, _)| field)
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_change_their_password_with_the_current_one(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;

    let (status, body) = answer(
        app.send(
            Call::post(CHANGE)
                .bearer(&ada.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["sessionsEnded"], 0);
    assert!(signs_in(&app, NEW_PASSWORD).await, "the new password works");
    assert!(!signs_in(&app, PASSWORD).await, "the old one doesn't");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_wrong_current_password_is_refused_on_its_field(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;

    let (status, body) = answer(
        app.send(
            Call::post(CHANGE)
                .bearer(&ada.token)
                .json(change("not my password at all", NEW_PASSWORD)),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "validation_failed");
    assert_eq!(
        field_errors(&body),
        [(
            "currentPassword".to_owned(),
            "Your current password is incorrect.".to_owned()
        )]
    );

    // With a weak new password too, both fields are named in one answer.
    let (status, body) = answer(
        app.send(
            Call::post(CHANGE)
                .bearer(&ada.token)
                .json(change("not my password at all", "short")),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "validation_failed");
    assert_eq!(fields(&body), ["currentPassword", "newPassword"]);

    assert!(signs_in(&app, PASSWORD).await, "the password didn't change");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_new_password_follows_the_rules_with_names(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;

    for (weak, why) in [
        ("too short", "Use at least 12 characters."),
        (
            "AdaLovelace2027!",
            "Choose a password that isn't based on your name, your email address or your \
             organisation's name.",
        ),
        (
            "ada.lovelace!!",
            "Choose a password that isn't based on your name, your email address or your \
             organisation's name.",
        ),
        (
            "Example Ltd 2027",
            "Choose a password that isn't based on your name, your email address or your \
             organisation's name.",
        ),
        (
            "Password2027!",
            "This password is too common. Choose one that's harder to guess.",
        ),
        (PASSWORD, "Choose a new password, not your current one."),
    ] {
        let (status, body) = answer(
            app.send(
                Call::post(CHANGE)
                    .bearer(&ada.token)
                    .json(change(PASSWORD, weak)),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{weak}");
        assert_eq!(body["code"], "weak_password", "{weak}");
        assert_eq!(
            field_errors(&body),
            [("newPassword".to_owned(), why.to_owned())],
            "{weak}"
        );
    }
    assert!(signs_in(&app, PASSWORD).await, "the password didn't change");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changing_signs_out_every_other_device_and_keeps_this_one_with_a_new_cookie(db: PgPool) {
    let app = TestApp::new(db);
    let phone = ada(&app).await;
    let tablet = app.sign_in("ada.lovelace@example.com").await;
    let laptop = app.sign_in_web("ada.lovelace@example.com").await;
    let owner_phone = app.sign_in("owner@example.com").await;
    let laptop_session = body_of(&app, Call::get("/api/v1/auth/session").cookie(&laptop)).await;

    let response = app
        .send(
            Call::post(CHANGE)
                .cookie(&laptop)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    let cookie = session_cookie(&response).expect("a new session cookie");
    assert_ne!(cookie, laptop, "the session has a new token");
    let body = common::body_json(response).await;
    assert_eq!(body["sessionsEnded"], 2);
    assert!(body.get("token").is_none(), "web clients get the cookie");
    // The same session goes on under its new token: its ID and its beginning stay.
    let after = body_of(&app, Call::get("/api/v1/auth/session").cookie(&cookie)).await;
    assert_eq!(after["session"]["id"], laptop_session["session"]["id"]);
    assert_eq!(
        after["session"]["createdAt"],
        laptop_session["session"]["createdAt"]
    );
    // The old cookie is simply unknown now; the other devices are signed out, and told why.
    let (status, problem) = answer(
        app.send(Call::get("/api/v1/auth/session").cookie(&laptop))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(problem["code"], "unauthorized");
    for token in [&phone.token, &tablet.token] {
        let (status, problem) = answer(
            app.send(Call::get("/api/v1/auth/session").bearer(token))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(problem["code"], "password_changed");
        assert_eq!(
            problem["detail"],
            "Your password was changed. Sign in again."
        );
    }
    // Nobody else's sessions are touched.
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").bearer(&owner_phone.token))
            .await
            .status(),
        StatusCode::OK
    );
    let devices = body_of(&app, Call::get("/api/v1/me/sessions").cookie(&cookie)).await;
    assert_eq!(devices["items"].as_array().unwrap().len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_signed_out_browser_is_told_its_password_changed_and_its_cookie_cleared(db: PgPool) {
    let app = TestApp::new(db);
    let phone = ada(&app).await;
    let laptop = app.sign_in_web("ada.lovelace@example.com").await;

    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&phone.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);

    let response = app
        .send(Call::get("/api/v1/auth/session").cookie(&laptop))
        .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let cleared: Vec<&str> = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| value.to_str().unwrap())
        .collect();
    assert!(
        cleared
            .iter()
            .any(|cookie| cookie.starts_with("beacon_session=;")),
        "{cleared:?}"
    );
    assert_eq!(
        common::body_json(response).await["code"],
        "password_changed"
    );
}

/// The `Set-Cookie` headers of a response.
fn set_cookies(response: &axum::http::Response<axum::body::Body>) -> Vec<String> {
    response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| value.to_str().unwrap().to_owned())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_request_sent_with_the_replaced_cookie_leaves_the_new_one_alone(db: PgPool) {
    let app = TestApp::new(db);
    ada(&app).await;
    let laptop = app.sign_in_web("ada.lovelace@example.com").await;
    let response = app
        .send(
            Call::post(CHANGE)
                .cookie(&laptop)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = session_cookie(&response).unwrap();

    // A request the browser sent with the old cookie just before the new one arrived: refused,
    // but its answer mustn't clear the cookie the browser now holds.
    let in_flight = app
        .send(Call::get("/api/v1/auth/session").cookie(&laptop))
        .await;
    assert_eq!(in_flight.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(set_cookies(&in_flight), Vec::<String>::new());
    assert_eq!(common::body_json(in_flight).await["code"], "unauthorized");
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").cookie(&cookie))
            .await
            .status(),
        StatusCode::OK
    );

    // A minute on, the old cookie is simply stale, and cleared.
    sqlx::query(
        "update sessions set token_replaced_at = token_replaced_at - interval '61 seconds'",
    )
    .execute(&app.db)
    .await
    .unwrap();
    let stale = app
        .send(Call::get("/api/v1/auth/session").cookie(&laptop))
        .await;
    assert_eq!(stale.status(), StatusCode::UNAUTHORIZED);
    assert!(
        set_cookies(&stale)
            .iter()
            .any(|cookie| cookie.starts_with("beacon_session=;")),
        "cleared"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_phone_that_changes_its_password_gets_a_new_token(db: PgPool) {
    let app = TestApp::new(db);
    let phone = ada(&app).await;

    let (status, body) = answer(
        app.send(
            Call::post(CHANGE)
                .bearer(&phone.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let token = body["token"].as_str().expect("a new token");
    assert_ne!(token, phone.token);
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").bearer(token))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").bearer(&phone.token))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changing_is_audited_without_any_password(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    app.sign_in_web("ada.lovelace@example.com").await;

    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&ada.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);

    let entries = app.audit("user.password_changed").await;
    assert_eq!(entries.len(), 1);
    let entry = &entries[0];
    assert_eq!(entry.actor_user_id, Some(ada.id()));
    assert_eq!(entry.target_type, "user");
    assert_eq!(entry.target_id, Some(ada.id()));
    assert_eq!(entry.details, json!({"sessionsEnded": 1}));
    assert_eq!(entry.ip.as_deref(), Some(common::accounts::CLIENT_IP));
    let everything: String =
        sqlx::query_scalar("select coalesce(string_agg(details::text, ' '), '') from audit_log")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(!everything.contains(NEW_PASSWORD) && !everything.contains(PASSWORD));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_refused_change_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    let laptop = app.sign_in_web("ada.lovelace@example.com").await;

    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&ada.token)
                .json(change("a wrong current one", NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);

    for call in [
        Call::get("/api/v1/auth/session").bearer(&ada.token),
        Call::get("/api/v1/auth/session").cookie(&laptop),
    ] {
        assert_eq!(app.send(call).await.status(), StatusCode::OK);
    }
    assert!(app.audit("user.password_changed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn cookie_changes_need_the_web_client_header(db: PgPool) {
    let app = TestApp::new(db);
    ada(&app).await;
    let laptop = app.sign_in_web("ada.lovelace@example.com").await;

    let response = app
        .send(
            Call::post(CHANGE)
                .raw_cookie(&laptop)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;

    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert!(signs_in(&app, PASSWORD).await);
}

/// A failed change (a wrong current password) from `token`, from `ip`.
async fn fail_a_change(app: &TestApp, token: &str, ip: &str) -> StatusCode {
    app.send(
        Call::post(CHANGE)
            .bearer(token)
            .with_ip(ip)
            .json(change("a wrong guess here", NEW_PASSWORD)),
    )
    .await
    .status()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn failed_changes_are_limited_per_session(db: PgPool) {
    let app = TestApp::new(db);
    let stolen = ada(&app).await;

    // A successful change doesn't count.
    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&stolen.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let stolen_token = common::body_json(response).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    // The owner's own device, signed in with the new password.
    let response = app
        .send(Call::post("/api/v1/auth/login").json(json!({
            "email": "ada.lovelace@example.com", "password": NEW_PASSWORD, "client": "mobile",
        })))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let own_token = common::body_json(response).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    // Each failure comes from another address, so only the session's limit can stop them.
    for attempt in 0..10 {
        let status = fail_a_change(&app, &stolen_token, &format!("198.51.100.{attempt}")).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "attempt {attempt}"
        );
    }

    // Even the right password is held back on that session now...
    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&stolen_token)
                .with_ip("198.51.100.99")
                .json(change(NEW_PASSWORD, "another long passphrase here")),
        )
        .await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(response.headers().contains_key(header::RETRY_AFTER));
    assert_eq!(common::body_json(response).await["code"], "rate_limited");
    // ...but guessing there doesn't stop the owner changing it from their own device.
    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&own_token)
                .json(change(NEW_PASSWORD, "another long passphrase here")),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_persons_cap_holds_back_only_sessions_that_failed(db: PgPool) {
    let app = TestApp::new(db);
    let own = ada(&app).await;
    let mut stolen = Vec::new();
    for _ in 0..6 {
        stolen.push(app.sign_in("ada.lovelace@example.com").await);
    }
    // Fifty failures from five sessions, each from addresses of its own.
    for (n, session) in stolen[..5].iter().enumerate() {
        for attempt in 0..10 {
            let ip = format!("198.51.{n}.{attempt}");
            let status = fail_a_change(&app, &session.token, &ip).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{n}: {attempt}");
        }
    }

    // A sixth session gets one guess, then the person's cap holds it back.
    let sixth = &stolen[5].token;
    assert_eq!(
        fail_a_change(&app, sixth, "203.0.113.50").await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        fail_a_change(&app, sixth, "203.0.113.51").await,
        StatusCode::TOO_MANY_REQUESTS
    );
    // A session that never failed isn't.
    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&own.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_weak_new_password_with_the_right_current_one_is_not_a_guess(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    for attempt in 0..12 {
        let (status, body) = answer(
            app.send(
                Call::post(CHANGE)
                    .bearer(&ada.token)
                    .json(change(PASSWORD, "too short")),
            )
            .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "attempt {attempt}"
        );
        assert_eq!(body["code"], "weak_password", "attempt {attempt}");
    }

    let response = app
        .send(
            Call::post(CHANGE)
                .bearer(&ada.token)
                .json(change(PASSWORD, NEW_PASSWORD)),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn failed_changes_are_limited_per_address(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let mut people = Vec::new();
    for n in 0..11 {
        let email = format!("person{n}@example.com");
        app.create_user(&email, &format!("Person {n}"), "member")
            .await;
        people.push(app.sign_in(&email).await);
    }

    // Ten people fail once each from one address.
    for person in &people[..10] {
        let response = app
            .send(
                Call::post(CHANGE)
                    .bearer(&person.token)
                    .json(change("a wrong guess here", NEW_PASSWORD)),
            )
            .await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    let eleventh = Call::post(CHANGE)
        .bearer(&people[10].token)
        .json(change(PASSWORD, NEW_PASSWORD));
    assert_eq!(
        app.send(eleventh).await.status(),
        StatusCode::TOO_MANY_REQUESTS,
        "the address is held back"
    );
    let elsewhere = Call::post(CHANGE)
        .bearer(&people[10].token)
        .with_ip("198.51.100.7")
        .json(change(PASSWORD, NEW_PASSWORD));
    assert_eq!(
        app.send(elsewhere).await.status(),
        StatusCode::OK,
        "another address isn't"
    );
}

#[sqlx::test]
async fn changing_closes_the_other_devices_sockets(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let laptop = app.web_session(&owner).await;
    let origin = server.origin();
    let mut on_laptop = server
        .open(Handshake::cookie(&laptop).origin(&origin))
        .await
        .unwrap();
    let mut here = server.ready(&owner).await;
    on_laptop.expect("ready").await;

    let (status, _) = answer(
        app.send(owner.post(CHANGE).json(change(PASSWORD, NEW_PASSWORD)))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_laptop.close_code().await, Some(4001));
    here.assert_quiet(Duration::from_millis(200)).await;
}

async fn body_of(app: &TestApp, call: Call) -> Value {
    let (status, body) = answer(app.send(call).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

/// Sends a sign-in as Ada with `password` in the background.
fn sign_in_in_background(
    app: &TestApp,
    password: &str,
) -> tokio::task::JoinHandle<(StatusCode, Value)> {
    send_in_background(
        app,
        Call::post("/api/v1/auth/login").json(json!({
            "email": "ada.lovelace@example.com", "password": password, "client": "mobile",
        })),
    )
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sign_in_with_a_password_changed_meanwhile_makes_no_session(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    let sessions_before: i64 =
        sqlx::query_scalar("select count(*) from sessions where user_id = $1")
            .bind(ada.id())
            .fetch_one(&app.db)
            .await
            .unwrap();
    // A change that has written the new password but not committed yet.
    let mut change = app.db.begin().await.unwrap();
    sqlx::query(
        "update password_credentials set password_hash = $2, updated_at = now() \
         where user_id = $1",
    )
    .bind(ada.id())
    .bind(beacon_server::auth::password::hash_blocking(NEW_PASSWORD).unwrap())
    .execute(&mut *change)
    .await
    .unwrap();

    // The sign-in verifies the old password, then waits for the change.
    let signing_in = sign_in_in_background(&app, PASSWORD);
    until_waiting_for_locks(&app, 1).await;
    change.commit().await.unwrap();

    let (status, body) = signing_in.await.unwrap();
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(body["code"], "invalid_credentials");
    let sessions_after: i64 =
        sqlx::query_scalar("select count(*) from sessions where user_id = $1")
            .bind(ada.id())
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(sessions_after, sessions_before, "no session was made");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sign_in_that_commits_while_a_change_waits_is_signed_out_by_it(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    // A sign-in that has checked the password (holding it `for share`, as sign-in does) and made
    // its session, but not committed yet.
    let mut signing_in = app.db.begin().await.unwrap();
    sqlx::query("select password_hash from password_credentials where user_id = $1 for share")
        .bind(ada.id())
        .execute(&mut *signing_in)
        .await
        .unwrap();
    let token = beacon_server::auth::token::Token::generate();
    sqlx::query(
        "insert into sessions (user_id, token_hash, client, expires_at) \
         values ($1, $2, 'mobile', now() + interval '1 day')",
    )
    .bind(ada.id())
    .bind(&token.hash()[..])
    .execute(&mut *signing_in)
    .await
    .unwrap();

    // The change waits for it to the password, then ends the session it made.
    let changing = send_in_background(
        &app,
        Call::post(CHANGE)
            .bearer(&ada.token)
            .json(change(PASSWORD, NEW_PASSWORD)),
    );
    until_waiting_for_locks(&app, 1).await;
    signing_in.commit().await.unwrap();

    let (status, body) = changing.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["sessionsEnded"], 1);
    let (status, problem) = answer(
        app.send(Call::get("/api/v1/auth/session").bearer(token.as_str()))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(problem["code"], "password_changed");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sign_in_waiting_for_an_unrelated_lock_on_the_password_still_works(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from password_credentials where user_id = $1 for update")
        .bind(ada.id())
        .execute(&mut *held)
        .await
        .unwrap();

    let signing_in = sign_in_in_background(&app, PASSWORD);
    until_waiting_for_locks(&app, 1).await;
    held.rollback().await.unwrap();

    let (status, body) = signing_in.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
}

/// The ID of the only session of `user`'s.
async fn only_session(app: &TestApp, user: uuid::Uuid) -> uuid::Uuid {
    sqlx::query_scalar("select id from sessions where user_id = $1")
        .bind(user)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

async fn password_hash(app: &TestApp, user: uuid::Uuid) -> String {
    sqlx::query_scalar("select password_hash from password_credentials where user_id = $1")
        .bind(user)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_change_waiting_while_the_person_is_deactivated_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    let before = password_hash(&app, ada.id()).await;
    // A deactivation that has run (0032's trigger ending the sessions) but not committed yet:
    // the change, past its session check, waits for it.
    let mut deactivation = app.db.begin().await.unwrap();
    sqlx::query(
        "update users set status = 'deactivated', deactivated_at = now(), updated_at = now() \
         where id = $1",
    )
    .bind(ada.id())
    .execute(&mut *deactivation)
    .await
    .unwrap();

    let changing = send_in_background(
        &app,
        Call::post(CHANGE)
            .bearer(&ada.token)
            .json(change(PASSWORD, NEW_PASSWORD)),
    );
    until_waiting_for_locks(&app, 1).await;
    deactivation.commit().await.unwrap();

    let (status, body) = changing.await.unwrap();
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(password_hash(&app, ada.id()).await, before, "unchanged");
    assert!(app.audit("user.password_changed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_change_waiting_while_its_session_is_signed_out_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let ada = ada(&app).await;
    let before = password_hash(&app, ada.id()).await;
    // Signed out from another device, not committed yet.
    let mut sign_out = app.db.begin().await.unwrap();
    sqlx::query("update sessions set revoked_at = now() where id = $1")
        .bind(only_session(&app, ada.id()).await)
        .execute(&mut *sign_out)
        .await
        .unwrap();

    let changing = send_in_background(
        &app,
        Call::post(CHANGE)
            .bearer(&ada.token)
            .json(change(PASSWORD, NEW_PASSWORD)),
    );
    until_waiting_for_locks(&app, 1).await;
    sign_out.commit().await.unwrap();

    let (status, body) = changing.await.unwrap();
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(password_hash(&app, ada.id()).await, before, "unchanged");
    assert!(app.audit("user.password_changed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn signing_out_other_devices_and_changing_queue_on_the_person(db: PgPool) {
    let app = TestApp::new(db);
    let phone = ada(&app).await;
    let tablet = app.sign_in("ada.lovelace@example.com").await;
    app.sign_in_web("ada.lovelace@example.com").await;
    // Both lock the person first (as deactivation does), so they can't take each other's
    // sessions in opposite orders: held here, both queue.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(phone.id())
        .execute(&mut *held)
        .await
        .unwrap();

    let changing = send_in_background(
        &app,
        Call::post(CHANGE)
            .bearer(&phone.token)
            .json(change(PASSWORD, NEW_PASSWORD)),
    );
    until_waiting_for_locks(&app, 1).await;
    let signing_out = send_in_background(
        &app,
        Call::post("/api/v1/me/sessions/revoke-others").bearer(&tablet.token),
    );
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    // The change went first and ended the tablet's session: its sign-out of the others, queued
    // behind, finds its own session gone.
    let (status, changed) = changing.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["sessionsEnded"], 2);
    let (status, body) = signing_out.await.unwrap();
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    let new_token = changed["token"].as_str().unwrap();
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").bearer(new_token))
            .await
            .status(),
        StatusCode::OK,
        "the phone's new token still works"
    );
}
