//! The caller's own preferences: `GET /me/preferences` and `PATCH /me/preferences`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::body_json;
use serde_json::{Value, json};
use sqlx::PgPool;

const PREFERENCES: &str = "/api/v1/me/preferences";

fn patch(token: &str, body: Value) -> Call {
    Call::patch(PREFERENCES).bearer(token).json(body)
}

async fn preferences(app: &TestApp, token: &str) -> Value {
    let response = app.send(Call::get(PREFERENCES).bearer(token)).await;
    assert_eq!(response.status(), StatusCode::OK);
    body_json(response).await
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_theme_follows_the_system_until_chosen(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("ada@example.com", "Ada Lovelace", "member")
        .await;
    let ada = app.sign_in("ada@example.com").await;

    assert_eq!(
        preferences(&app, &owner.token).await,
        json!({"theme": "system"})
    );
    assert_eq!(
        preferences(&app, &ada.token).await,
        json!({"theme": "system"})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_choose_their_theme(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    for theme in ["dark", "light", "system", "dark"] {
        let response = app.send(patch(&owner.token, json!({"theme": theme}))).await;

        assert_eq!(response.status(), StatusCode::OK, "{theme}");
        assert_eq!(body_json(response).await, json!({"theme": theme}));
        assert_eq!(
            preferences(&app, &owner.token).await,
            json!({"theme": theme})
        );
    }

    // Leaving the theme out keeps it.
    let response = app.send(patch(&owner.token, json!({}))).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body_json(response).await, json!({"theme": "dark"}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn theme_changes_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.send(patch(&owner.token, json!({"theme": "light"})))
        .await;
    let cases = [
        (json!({"theme": "blue"}), "theme"),
        (json!({"theme": "Dark"}), "theme"),
        (json!({"theme": " dark"}), "theme"),
        (json!({"theme": ""}), "theme"),
        (json!({"theme": null}), "theme"),
        (json!({"theme": 1}), "theme"),
        (json!({"theme": ["dark"]}), "theme"),
        (json!({"colourScheme": "dark"}), "colourScheme"),
    ];

    for (body, field) in cases {
        let response = app.send(patch(&owner.token, body.clone())).await;

        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}"
        );
        let problem = body_json(response).await;
        assert_eq!(problem["code"], "validation_failed", "{body}");
        assert_eq!(problem["errors"][0]["field"], field, "{body}");
    }
    assert_eq!(
        preferences(&app, &owner.token).await,
        json!({"theme": "light"})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_theme_is_yours_alone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("ada@example.com", "Ada Lovelace", "member")
        .await;
    let ada = app.sign_in("ada@example.com").await;

    app.send(patch(&owner.token, json!({"theme": "dark"})))
        .await;
    app.send(patch(&ada.token, json!({"theme": "light"}))).await;

    // Each person's choice is their own.
    assert_eq!(
        preferences(&app, &owner.token).await,
        json!({"theme": "dark"})
    );
    assert_eq!(
        preferences(&app, &ada.token).await,
        json!({"theme": "light"})
    );
    // Nobody else sees it: not on a profile, in the directory or in anyone's session.
    let profile = body_json(
        app.send(Call::get(&format!("/api/v1/users/{}", owner.id())).bearer(&ada.token))
            .await,
    )
    .await;
    assert_eq!(profile["displayName"], "Olive Owner");
    assert!(profile.get("theme").is_none(), "{profile}");
    let directory = body_json(
        app.send(Call::get("/api/v1/users").bearer(&ada.token))
            .await,
    )
    .await;
    assert!(!directory.to_string().contains("theme"), "{directory}");
    for token in [&owner.token, &ada.token] {
        let session = body_json(
            app.send(Call::get("/api/v1/auth/session").bearer(token))
                .await,
        )
        .await;
        assert!(!session.to_string().contains("theme"), "{session}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn choosing_a_theme_is_not_a_profile_change(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    app.send(patch(&owner.token, json!({"theme": "dark"})))
        .await;

    let session = body_json(
        app.send(Call::get("/api/v1/auth/session").bearer(&owner.token))
            .await,
    )
    .await;
    assert_eq!(session["user"], owner.user);
    assert!(app.audit("user.updated").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn preferences_need_a_session(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;

    let read = app.send(Call::get(PREFERENCES)).await;
    let write = app
        .send(Call::patch(PREFERENCES).json(json!({"theme": "dark"})))
        .await;

    assert_eq!(read.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(write.status(), StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn theme_changes_by_cookie_need_the_web_client_header(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;
    let body = json!({"theme": "dark"});

    let forged = app
        .send(
            Call::patch(PREFERENCES)
                .raw_cookie(&cookie)
                .json(body.clone()),
        )
        .await;
    assert_eq!(forged.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        preferences(&app, &owner.token).await,
        json!({"theme": "system"})
    );

    let from_app = app
        .send(Call::patch(PREFERENCES).cookie(&cookie).json(body))
        .await;
    assert_eq!(from_app.status(), StatusCode::OK);
    assert_eq!(
        preferences(&app, &owner.token).await,
        json!({"theme": "dark"})
    );
}
