//! Password reset links (Hadar, F1 of the security baseline): owners and admins create them from
//! the people console (`POST /admin/people/{id}/password-reset`); whoever has one sees whose
//! account it is (`GET /password-resets/{token}/preview`) and sets a new password with it
//! (`POST /password-resets/{token}/complete`).
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::time::Duration;

use axum::http::{StatusCode, header};
use beacon_server::AppState;
use common::accounts::{Call, PASSWORD, SignedIn, TestApp, session_cookie};
use common::groups::{Person, answer, send_in_background, until_waiting_for_locks};
use common::realtime::{TestServer, app_with, test_limits};
use common::record_logs;
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

const NEW_PASSWORD: &str = "a lighthouse on the north shore";
const BAD_LINK: &str = "This link has expired or was already used. Ask an admin for a new one.";

fn create_uri(person: Uuid) -> String {
    format!("/api/v1/admin/people/{person}/password-reset")
}

fn preview_uri(token: &str) -> String {
    format!("/api/v1/password-resets/{token}/preview")
}

fn complete_uri(token: &str) -> String {
    format!("/api/v1/password-resets/{token}/complete")
}

fn complete(token: &str, password: &str, client: &str) -> Call {
    Call::post(&complete_uri(token)).json(json!({"newPassword": password, "client": client}))
}

/// The token at the end of a reset link.
fn token_of(link: &Value) -> String {
    let url = link["resetUrl"].as_str().expect("a reset link");
    let (_, token) = url.rsplit_once("/reset/").expect("a /reset/ link");
    token.to_owned()
}

/// Creates a reset link for `person` as `by`, expecting it to work.
async fn link_for(app: &TestApp, by: &Person, person: Uuid) -> String {
    let (status, body) = answer(app.send(by.post(&create_uri(person))).await).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    token_of(&body)
}

/// The organisation's owner, and Ada Lovelace, a member with the test password signed in on a
/// phone.
async fn owner_and_ada(app: &TestApp) -> (Person, SignedIn) {
    let owner = app.organisation().await;
    app.create_user("ada.lovelace@example.com", "Ada Lovelace", "member")
        .await;
    let ada = app.sign_in("ada.lovelace@example.com").await;
    (owner, ada)
}

async fn signs_in(app: &TestApp, email: &str, password: &str) -> bool {
    let response = app
        .send(Call::post("/api/v1/auth/login").json(json!({
            "email": email, "password": password, "client": "mobile",
        })))
        .await;
    response.status() == StatusCode::OK
}

/// Whether the link with `token` still works, by its preview.
async fn works(app: &TestApp, token: &str) -> bool {
    let (status, body) = answer(app.send(Call::get(&preview_uri(token))).await).await;
    match status {
        StatusCode::OK => true,
        StatusCode::NOT_FOUND => {
            assert_eq!(body["code"], "reset_link_invalid");
            assert_eq!(body["detail"], BAD_LINK);
            false
        }
        other => panic!("the preview answered {other}: {body}"),
    }
}

async fn set_role(app: &TestApp, by: &Person, person: &Person, role: &str) {
    let (status, body) = answer(
        app.send(by.put(
            &format!("/api/v1/admin/people/{}/role", person.id),
            json!({"orgRole": role}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

async fn admin_action(app: &TestApp, by: &Person, person: &Person, action: &str) {
    let (status, body) = answer(
        app.send(by.post(&format!("/api/v1/admin/people/{}/{action}", person.id)))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{action}: {body}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_create_links_for_anyone_and_admins_for_members(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    let adam = app.person("Adam Admin", "admin").await;
    let alma = app.person("Alma Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    let max = app.person("Max Member", "member").await;

    let pairs = [
        (&olive, &otto, StatusCode::CREATED),
        (&olive, &adam, StatusCode::CREATED),
        (&olive, &mia, StatusCode::CREATED),
        (&adam, &olive, StatusCode::FORBIDDEN),
        (&adam, &alma, StatusCode::FORBIDDEN),
        (&adam, &mia, StatusCode::CREATED),
        (&mia, &max, StatusCode::FORBIDDEN),
        (&mia, &adam, StatusCode::FORBIDDEN),
        (&mia, &olive, StatusCode::FORBIDDEN),
    ];
    for (by, person, expected) in pairs {
        let (status, body) = answer(app.send(by.post(&create_uri(person.id))).await).await;
        assert_eq!(status, expected, "{} for {}: {body}", by.id, person.id);
        if status == StatusCode::CREATED {
            assert!(
                body["resetUrl"]
                    .as_str()
                    .unwrap()
                    .starts_with("http://beacon.test/reset/"),
                "{body}"
            );
            let expires = OffsetDateTime::parse(
                body["expiresAt"].as_str().unwrap(),
                &time::format_description::well_known::Rfc3339,
            )
            .unwrap()
                - OffsetDateTime::now_utc();
            assert!(
                (23 * 60..=24 * 60).contains(&expires.whole_minutes()),
                "a day: {expires}"
            );
        } else {
            assert_eq!(body["code"], "forbidden");
        }
    }
    assert_eq!(
        answer(app.send(adam.post(&create_uri(alma.id))).await)
            .await
            .1["detail"],
        "Only owners can create reset links for admins and owners."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_gets_a_link_for_themselves_or_for_someone_who_cant_sign_in(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let gone = app.person("Gone Person", "member").await;
    admin_action(&app, &owner, &gone, "deactivate").await;
    let sample = app.person("Sample Person", "member").await;
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(sample.id)
        .execute(&app.db)
        .await
        .unwrap();
    let (status, _) = answer(
        app.send(
            owner
                .post("/api/v1/invites")
                .json(json!({"email": "new@example.com"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let invited: Uuid = sqlx::query_scalar("select id from users where email = 'new@example.com'")
        .fetch_one(&app.db)
        .await
        .unwrap();

    for (person, why) in [
        (
            owner.id,
            "You can't create a reset link for yourself. Change your password in Settings › \
             Security instead.",
        ),
        (
            gone.id,
            "This person is deactivated. Reactivate them first.",
        ),
        (
            invited,
            "This person hasn't joined yet, so they have no password to reset. Get them a new \
             invite link instead.",
        ),
        (
            sample.id,
            "Sample people can't be changed. They go when the sample data is removed.",
        ),
    ] {
        let (status, body) = answer(app.send(owner.post(&create_uri(person))).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{person}");
        assert_eq!(body["detail"], why);
    }
    for uri in [
        create_uri(Uuid::now_v7()),
        "/api/v1/admin/people/not-an-id/password-reset".to_owned(),
    ] {
        let (status, _) = answer(app.send(owner.post(&uri)).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
    let count: i64 = sqlx::query_scalar("select count(*) from password_resets")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_link_shows_whose_account_it_is(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;

    let (status, body) = answer(app.send(Call::get(&preview_uri(&token))).await).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({
            "orgName": "Example Ltd",
            "email": "ada.lovelace@example.com",
            "displayName": "Ada Lovelace",
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_link_sets_a_new_password_once_and_signs_in_on_this_device(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let laptop = app.sign_in_web("ada.lovelace@example.com").await;
    let token = link_for(&app, &owner, ada.id()).await;

    let response = app.send(complete(&token, NEW_PASSWORD, "web")).await;

    assert_eq!(response.status(), StatusCode::OK);
    let cookie = session_cookie(&response).expect("signed in here");
    let body = common::body_json(response).await;
    assert_eq!(body["user"]["id"], ada.id().to_string());
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").cookie(&cookie))
            .await
            .status(),
        StatusCode::OK
    );
    // Every session from before ended, and says why.
    for call in [
        Call::get("/api/v1/auth/session").bearer(&ada.token),
        Call::get("/api/v1/auth/session").cookie(&laptop),
    ] {
        let (status, problem) = answer(app.send(call).await).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(problem["code"], "password_changed");
    }
    assert!(signs_in(&app, "ada.lovelace@example.com", NEW_PASSWORD).await);
    assert!(!signs_in(&app, "ada.lovelace@example.com", PASSWORD).await);
    // Once.
    let (status, problem) = answer(
        app.send(complete(&token, "yet another passphrase", "web"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(problem["code"], "reset_link_invalid");
    assert_eq!(problem["detail"], BAD_LINK);
    assert!(!works(&app, &token).await);
    assert!(signs_in(&app, "ada.lovelace@example.com", NEW_PASSWORD).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_mobile_app_gets_a_token(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;

    let (status, body) = answer(app.send(complete(&token, NEW_PASSWORD, "mobile")).await).await;

    assert_eq!(status, StatusCode::OK);
    let session = body["token"].as_str().expect("a bearer token");
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").bearer(session))
            .await
            .status(),
        StatusCode::OK
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_new_password_follows_the_rules_and_a_refusal_keeps_the_link(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;

    for (weak, why) in [
        ("too short", "Use at least 12 characters."),
        (
            "AdaLovelace2027!",
            "Choose a password that isn't based on your name, your email address or your \
             organisation's name.",
        ),
        (
            "Example Ltd 2027",
            "Choose a password that isn't based on your name, your email address or your \
             organisation's name.",
        ),
        (
            "Welcome12345",
            "This password is too common. Choose one that's harder to guess.",
        ),
    ] {
        let (status, body) = answer(app.send(complete(&token, weak, "web")).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{weak}");
        assert_eq!(body["code"], "weak_password");
        assert_eq!(
            body["errors"],
            json!([{"field": "newPassword", "message": why}])
        );
    }

    assert!(works(&app, &token).await);
    assert!(signs_in(&app, "ada.lovelace@example.com", PASSWORD).await);
    assert_eq!(
        app.send(Call::get("/api/v1/auth/session").bearer(&ada.token))
            .await
            .status(),
        StatusCode::OK,
        "nobody was signed out"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_bad_link_gets_the_same_answer(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let expired = link_for(&app, &owner, ada.id()).await;
    sqlx::query("update password_resets set expires_at = now() - interval '1 second'")
        .execute(&app.db)
        .await
        .unwrap();

    for token in [
        expired.as_str(),
        "q3kXyV8t0aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1w",
        "short",
    ] {
        assert!(!works(&app, token).await, "{token}");
        let (status, body) = answer(app.send(complete(token, NEW_PASSWORD, "web")).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{token}");
        assert_eq!(body["code"], "reset_link_invalid");
        assert_eq!(body["detail"], BAD_LINK);
    }
    assert!(signs_in(&app, "ada.lovelace@example.com", PASSWORD).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_new_link_replaces_the_earlier_one(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let first = link_for(&app, &owner, ada.id()).await;

    let second = link_for(&app, &owner, ada.id()).await;

    assert!(!works(&app, &first).await);
    assert!(works(&app, &second).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_person_never_has_two_open_links(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    link_for(&app, &owner, ada.id()).await;
    link_for(&app, &owner, ada.id()).await;

    let second = sqlx::query(
        "insert into password_resets (user_id, issued_by, token_hash, expires_at) \
         values ($1, $2, $3, now() + interval '1 day')",
    )
    .bind(ada.id())
    .bind(owner.id)
    .bind(&beacon_server::auth::token::Token::generate().hash()[..])
    .execute(&app.db)
    .await;

    let error = second.expect_err("a second open link for one person");
    assert_eq!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("23505"),
        "{error}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_link_stops_working_once_its_issuer_could_no_longer_create_it(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    let adam = app.person("Adam Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    let max = app.person("Max Member", "member").await;

    // An owner's link for an admin, then the owner is made an admin.
    let for_adam = link_for(&app, &olive, adam.id).await;
    set_role(&app, &otto, &olive, "admin").await;
    assert!(!works(&app, &for_adam).await, "demoted below it");
    set_role(&app, &otto, &olive, "owner").await;
    assert!(
        !works(&app, &for_adam).await,
        "promoting back doesn't revive it"
    );

    // An admin's link for a member, then the member is made an admin.
    let for_max = link_for(&app, &adam, max.id).await;
    set_role(&app, &olive, &max, "admin").await;
    assert!(
        !works(&app, &for_max).await,
        "the person promoted beyond it"
    );

    // An admin's link for a member, then the admin is made a member.
    let for_mia = link_for(&app, &adam, mia.id).await;
    set_role(&app, &olive, &adam, "member").await;
    assert!(!works(&app, &for_mia).await, "the issuer demoted");
    set_role(&app, &olive, &adam, "admin").await;

    // However the roles changed, the link checks them again when it's used.
    let for_mia = link_for(&app, &adam, mia.id).await;
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(adam.id)
        .execute(&app.db)
        .await
        .unwrap();
    assert!(!works(&app, &for_mia).await, "checked at use");
    let (status, _) = answer(app.send(complete(&for_mia, NEW_PASSWORD, "web")).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    sqlx::query("update users set org_role = 'admin' where id = $1")
        .bind(adam.id)
        .execute(&app.db)
        .await
        .unwrap();

    // An admin's link, then the admin is deactivated (and reactivated).
    let for_mia = link_for(&app, &adam, mia.id).await;
    admin_action(&app, &olive, &adam, "deactivate").await;
    assert!(!works(&app, &for_mia).await, "the issuer deactivated");
    admin_action(&app, &olive, &adam, "reactivate").await;
    assert!(
        !works(&app, &for_mia).await,
        "reactivating doesn't revive it"
    );

    // An owner's link, then the person is deactivated (and reactivated).
    let for_mia = link_for(&app, &olive, mia.id).await;
    admin_action(&app, &olive, &mia, "deactivate").await;
    assert!(!works(&app, &for_mia).await, "the person deactivated");
    admin_action(&app, &olive, &mia, "reactivate").await;
    assert!(
        !works(&app, &for_mia).await,
        "reactivating doesn't revive it"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn role_changes_say_how_many_links_they_revoked(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let adam = app.person("Adam Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    link_for(&app, &adam, mia.id).await;

    set_role(&app, &olive, &adam, "member").await;

    let entries = app.audit("user.role_changed").await;
    assert_eq!(
        entries.last().unwrap().details,
        json!({"from": "admin", "to": "member", "invitesRevoked": 0, "resetLinksRevoked": 1})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivations_say_how_many_links_they_revoked(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let adam = app.person("Adam Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    let max = app.person("Max Member", "member").await;
    link_for(&app, &adam, mia.id).await;
    link_for(&app, &olive, adam.id).await;
    link_for(&app, &olive, max.id).await;

    admin_action(&app, &olive, &adam, "deactivate").await;

    let entries = app.audit("user.deactivated").await;
    assert_eq!(
        entries.last().unwrap().details,
        json!({
            "sessionsEnded": 1,
            "invitesRevoked": 0,
            "resetLinksRevoked": 2,
            "chatAdminsHandedOn": 0,
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changing_your_own_password_ends_links_issued_for_you(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;

    let response = app
        .send(
            Call::post("/api/v1/me/password")
                .bearer(&ada.token)
                .json(json!({"currentPassword": PASSWORD, "newPassword": NEW_PASSWORD})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);

    assert!(!works(&app, &token).await);
}

/// The person `id` as the people console lists them.
async fn listed(app: &TestApp, by: &Person, id: Uuid) -> Value {
    let (status, page) = answer(app.send(by.get("/api/v1/admin/people?limit=100")).await).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|person| person["id"] == id.to_string())
        .cloned()
        .expect("listed")
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_console_shows_when_a_link_is_pending(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    assert_eq!(
        listed(&app, &owner, ada.id()).await["passwordResetExpiresAt"],
        Value::Null
    );

    let (_, link) = answer(app.send(owner.post(&create_uri(ada.id()))).await).await;

    assert_eq!(
        listed(&app, &owner, ada.id()).await["passwordResetExpiresAt"],
        link["expiresAt"]
    );
    // Used: nothing pending.
    let (status, _) = answer(
        app.send(complete(&token_of(&link), NEW_PASSWORD, "web"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        listed(&app, &owner, ada.id()).await["passwordResetExpiresAt"],
        Value::Null
    );
    // Expired: nothing pending either.
    link_for(&app, &owner, ada.id()).await;
    sqlx::query("update password_resets set expires_at = now() - interval '1 minute'")
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(
        listed(&app, &owner, ada.id()).await["passwordResetExpiresAt"],
        Value::Null
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_pending_link_can_be_revoked_once_and_it_is_audited(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;

    let (status, body) = answer(app.send(owner.delete(&create_uri(ada.id()))).await).await;

    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert!(!works(&app, &token).await);
    assert_eq!(
        listed(&app, &owner, ada.id()).await["passwordResetExpiresAt"],
        Value::Null
    );
    let revoked = app.audit("user.password_reset_link_revoked").await;
    assert_eq!(revoked.len(), 1);
    assert_eq!(revoked[0].actor_user_id, Some(owner.id));
    assert_eq!(revoked[0].target_type, "user");
    assert_eq!(revoked[0].target_id, Some(ada.id()));
    assert_eq!(revoked[0].details, json!({}));
    // Again: nothing to revoke, and nothing recorded.
    let (status, _) = answer(app.send(owner.delete(&create_uri(ada.id()))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(app.audit("user.password_reset_link_revoked").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn revoking_a_link_takes_the_power_to_create_it(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let adam = app.person("Adam Admin", "admin").await;
    let alma = app.person("Alma Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    let max = app.person("Max Member", "member").await;
    let for_alma = link_for(&app, &olive, alma.id).await;
    let for_max = link_for(&app, &olive, max.id).await;

    for (by, person, expected) in [
        (&adam, &alma, StatusCode::FORBIDDEN),
        (&mia, &max, StatusCode::FORBIDDEN),
        (&adam, &adam, StatusCode::FORBIDDEN),
        (&adam, &max, StatusCode::NO_CONTENT),
    ] {
        let (status, body) = answer(app.send(by.delete(&create_uri(person.id))).await).await;
        assert_eq!(status, expected, "{} for {}: {body}", by.id, person.id);
    }
    assert!(
        works(&app, &for_alma).await,
        "an admin can't revoke an admin's"
    );
    assert!(!works(&app, &for_max).await, "but can a member's");
    let (status, _) = answer(app.send(olive.delete(&create_uri(Uuid::now_v7()))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// A stolen session could create links for others, then outlive its own end: the links someone
// issued carry their authority, so they end whenever that person takes their account back.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changing_your_own_password_ends_links_you_issued(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let mia = app.person("Mia Member", "member").await;
    let for_ada = link_for(&app, &owner, ada.id()).await;
    let for_mia = link_for(&app, &owner, mia.id).await;

    let response = app
        .send(
            owner
                .post("/api/v1/me/password")
                .json(json!({"currentPassword": PASSWORD, "newPassword": NEW_PASSWORD})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);

    assert!(!works(&app, &for_ada).await);
    assert!(!works(&app, &for_mia).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reset_ends_the_links_the_person_issued(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let adam = app.person("Adam Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    let for_mia = link_for(&app, &adam, mia.id).await;
    let for_adam = link_for(&app, &olive, adam.id).await;

    let (status, body) = answer(app.send(complete(&for_adam, NEW_PASSWORD, "web")).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    assert!(!works(&app, &for_mia).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn signing_out_other_devices_ends_links_issued_by_or_for_you(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let adam = app.person("Adam Admin", "admin").await;
    let mia = app.person("Mia Member", "member").await;
    let max = app.person("Max Member", "member").await;
    let for_mia = link_for(&app, &adam, mia.id).await;
    let for_adam = link_for(&app, &olive, adam.id).await;
    let not_adams = link_for(&app, &olive, max.id).await;

    let (status, body) = answer(
        app.send(adam.post("/api/v1/me/sessions/revoke-others"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    assert!(!works(&app, &for_mia).await, "issued by them");
    assert!(!works(&app, &for_adam).await, "issued for them");
    assert!(works(&app, &not_adams).await, "nobody else's");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn creating_and_using_links_are_audited_without_them(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    app.sign_in_web("ada.lovelace@example.com").await;
    let token = link_for(&app, &owner, ada.id()).await;

    let response = app
        .send(complete(&token, NEW_PASSWORD, "web").with_ip("198.51.100.20"))
        .await;
    assert_eq!(response.status(), StatusCode::OK);

    let created = app.audit("user.password_reset_link_created").await;
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].actor_user_id, Some(owner.id));
    assert_eq!(created[0].target_type, "user");
    assert_eq!(created[0].target_id, Some(ada.id()));
    assert_eq!(created[0].details, json!({}));
    let used = app.audit("user.password_reset").await;
    assert_eq!(used.len(), 1);
    assert_eq!(used[0].actor_user_id, Some(ada.id()));
    assert_eq!(used[0].target_id, Some(ada.id()));
    assert_eq!(
        used[0].details,
        json!({"issuedBy": owner.id, "sessionsEnded": 2})
    );
    assert_eq!(used[0].ip.as_deref(), Some("198.51.100.20"));
    let everything: String =
        sqlx::query_scalar("select coalesce(string_agg(details::text, ' '), '') from audit_log")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(!everything.contains(&token));
    assert!(!everything.contains(NEW_PASSWORD));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn links_never_reach_the_logs(db: PgPool) {
    let web_app = tempfile::tempdir().unwrap();
    std::fs::write(web_app.path().join("index.html"), "<!doctype html>").unwrap();
    let app = TestApp::with_state(AppState::new("test", web_app.path()), db);
    let (owner, ada) = owner_and_ada(&app).await;
    let logs = record_logs();

    let token = link_for(&app, &owner, ada.id()).await;
    let page = app.send(Call::get(&format!("/reset/{token}"))).await;
    app.send(Call::get(&preview_uri(&token))).await;
    app.send(complete(&token, NEW_PASSWORD, "web")).await;

    assert_eq!(page.status(), StatusCode::OK, "the web app serves the page");
    for route in [
        "route=/api/v1/admin/people/{id}/password-reset",
        "route=/api/v1/password-resets/{token}/preview",
        "route=/api/v1/password-resets/{token}/complete",
        "path=/reset/{redacted}",
    ] {
        assert!(logs.contains(route), "{route}: {:?}", logs.lines());
    }
    assert!(!logs.contains(&token), "{:?}", logs.lines());
    assert!(!logs.contains(NEW_PASSWORD), "{:?}", logs.lines());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn previews_are_limited_per_address(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;
    for _ in 0..30 {
        assert!(works(&app, &token).await);
    }

    let response = app.send(Call::get(&preview_uri(&token))).await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(response.headers().contains_key(header::RETRY_AFTER));
    let elsewhere = app
        .send(Call::get(&preview_uri(&token)).with_ip("198.51.100.30"))
        .await;
    assert_eq!(elsewhere.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn using_links_is_limited_per_address_and_per_link(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;

    // Ten tries from one address (weak passwords, then unknown links)...
    for attempt in 0..10 {
        let call = if attempt < 5 {
            complete(&token, "short", "web")
        } else {
            complete(&format!("unknown-link-{attempt}"), NEW_PASSWORD, "web")
        };
        let status = app.send(call).await.status();
        assert!(
            status == StatusCode::UNPROCESSABLE_ENTITY || status == StatusCode::NOT_FOUND,
            "{attempt}: {status}"
        );
    }
    // ...hold that address back, even with a good password.
    assert_eq!(
        app.send(complete(&token, NEW_PASSWORD, "web"))
            .await
            .status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    // Five more on the link from other addresses reach its own limit of ten.
    for attempt in 0..5 {
        let status = app
            .send(complete(&token, "short", "web").with_ip(&format!("198.51.100.{attempt}")))
            .await
            .status();
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{attempt}");
    }
    assert_eq!(
        app.send(complete(&token, NEW_PASSWORD, "web").with_ip("198.51.100.99"))
            .await
            .status(),
        StatusCode::TOO_MANY_REQUESTS,
        "the link is held back"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn creating_links_counts_as_changing_people(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mia = app.person("Mia Member", "member").await;
    for _ in 0..60 {
        link_for(&app, &owner, mia.id).await;
    }

    let (status, body) = answer(app.send(owner.post(&create_uri(mia.id))).await).await;

    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["code"], "rate_limited");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_uses_of_one_link_at_once_and_exactly_one_wins(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada) = owner_and_ada(&app).await;
    let token = link_for(&app, &owner, ada.id()).await;
    // The console's lock, which using a link takes first: both uses queue behind it.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock($1, $2)")
        .bind(beacon_server::people_admin::LOCK_CLASS)
        .bind(beacon_server::people_admin::LOCK_KEY)
        .execute(&mut *held)
        .await
        .unwrap();

    let first = send_in_background(&app, complete(&token, NEW_PASSWORD, "web"));
    let second = send_in_background(
        &app,
        complete(&token, "a second long passphrase", "web").with_ip("198.51.100.40"),
    );
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    let mut statuses = vec![first.await.unwrap().0, second.await.unwrap().0];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::NOT_FOUND]);
    assert_eq!(app.audit("user.password_reset").await.len(), 1);
    let sessions: i64 = sqlx::query_scalar(
        "select count(*) from sessions where user_id = $1 and revoked_at is null",
    )
    .bind(ada.id())
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(sessions, 1, "only the winner signed in");
}

#[sqlx::test]
async fn using_a_link_closes_every_socket_of_theirs(db: PgPool) {
    let app = app_with(db, test_limits());
    let olive = app.organisation().await;
    app.create_user("ada.lovelace@example.com", "Ada Lovelace", "member")
        .await;
    let ada_signed_in = app.sign_in("ada.lovelace@example.com").await;
    let ada = Person {
        id: ada_signed_in.id(),
        token: ada_signed_in.token.clone(),
    };
    let server = TestServer::start(&app).await;
    let mut on_phone = server.ready(&ada).await;
    let mut owners = server.ready(&olive).await;
    let token = link_for(&app, &olive, ada.id).await;

    let (status, _) = answer(app.send(complete(&token, NEW_PASSWORD, "web")).await).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_phone.close_code().await, Some(4001));
    owners.assert_quiet(Duration::from_millis(200)).await;
}
