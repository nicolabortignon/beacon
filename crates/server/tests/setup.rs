//! First-run setup: `GET` and `POST /api/v1/setup`, the one-time setup token.
//!
//! Most tests need Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::{StatusCode, header};
use beacon_server::{AppState, app, setup};
use common::accounts::{Call, PASSWORD, TestApp, session_cookie};
use common::{body_json, get, record_logs};
use serde_json::{Value, json};
use sqlx::PgPool;

fn setup_body(token: &str) -> Value {
    json!({
        "setupToken": token,
        "orgName": "Example Ltd",
        "owner": {"email": "Ada@Example.com", "displayName": "Ada Lovelace", "password": PASSWORD},
        "client": "web",
    })
}

async fn issue_token(app: &TestApp) -> String {
    setup::issue_setup_token(&app.db)
        .await
        .unwrap()
        .expect("setup is incomplete")
        .as_str()
        .to_owned()
}

#[tokio::test]
async fn without_a_database_setup_is_unavailable() {
    let response = get(app(AppState::for_tests()), "/api/v1/setup").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/problem+json"
    );
    assert_eq!(body_json(response).await["status"], 503);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_fresh_instance_needs_setup(db: PgPool) {
    let app = TestApp::new(db);

    let response = app.send(Call::get("/api/v1/setup")).await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        body_json(response).await,
        json!({"needsSetup": true, "orgName": null, "orgLogo": null})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_creates_the_owner_and_signs_them_in_with_a_cookie(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;

    let response = app
        .send(Call::post("/api/v1/setup").json(setup_body(&token)))
        .await;

    assert_eq!(response.status(), StatusCode::CREATED);
    let set_cookie = response.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(set_cookie.contains("HttpOnly"), "{set_cookie}");
    assert!(set_cookie.contains("SameSite=Lax"), "{set_cookie}");
    assert!(set_cookie.contains("Max-Age=2592000"), "{set_cookie}");
    assert!(!set_cookie.contains("Secure"), "plain HTTP: {set_cookie}");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert!(session_cookie(&response).is_some());
    let body = body_json(response).await;
    assert_eq!(body.get("token"), None, "web clients get no token");
    let user = &body["user"];
    assert_eq!(user["email"], "Ada@Example.com");
    assert_eq!(user["displayName"], "Ada Lovelace");
    assert_eq!(user["orgRole"], "owner");
    assert_eq!(user["status"], "active");
    assert_eq!(user["jobTitle"], Value::Null);

    let status = body_json(app.send(Call::get("/api/v1/setup")).await).await;
    assert_eq!(
        status,
        json!({"needsSetup": false, "orgName": "Example Ltd", "orgLogo": null})
    );
    let identity: (String, String, String) =
        sqlx::query_as("select provider, tenant, subject from identities")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(
        identity,
        (
            "local".into(),
            String::new(),
            user["id"].as_str().unwrap().into()
        )
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn mobile_setup_returns_a_bearer_token(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;
    let mut body = setup_body(&token);
    body["client"] = json!("mobile");

    let response = app.send(Call::post("/api/v1/setup").json(body)).await;

    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(response.headers().get(header::SET_COOKIE), None);
    let body = body_json(response).await;
    assert_eq!(body["token"].as_str().map(str::len), Some(43));
    let client: String = sqlx::query_scalar("select client from sessions")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(client, "mobile");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_setup_token_is_forgiving_to_type(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;
    let typed = token.to_lowercase().replace('-', " ");

    let response = app
        .send(Call::post("/api/v1/setup").json(setup_body(&typed)))
        .await;

    assert_eq!(response.status(), StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_needs_the_latest_setup_token(db: PgPool) {
    let app = TestApp::new(db);
    let attempt = |token: String| {
        let app = app.clone();
        async move {
            let response = app
                .send(Call::post("/api/v1/setup").json(setup_body(&token)))
                .await;
            (response.status(), body_json(response).await["code"].clone())
        }
    };
    let invalid = (StatusCode::FORBIDDEN, json!("invalid_setup_token"));

    assert_eq!(
        attempt("0000-0000-0000-0000-0000-0000".into()).await,
        invalid,
        "none issued"
    );
    let replaced = issue_token(&app).await;
    let latest = issue_token(&app).await;
    assert_eq!(attempt(replaced).await, invalid, "replaced");
    assert_eq!(attempt("not a token".into()).await, invalid, "malformed");
    assert_eq!(attempt(latest).await.0, StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_runs_only_once(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;
    let first = app
        .send(Call::post("/api/v1/setup").json(setup_body(&token)))
        .await;
    assert_eq!(first.status(), StatusCode::CREATED);

    let again = app
        .send(Call::post("/api/v1/setup").json(setup_body(&token)))
        .await;

    assert_eq!(again.status(), StatusCode::CONFLICT);
    assert_eq!(body_json(again).await["code"], "setup_completed");
    assert!(setup::issue_setup_token(&app.db).await.unwrap().is_none());
    let stored: Option<Vec<u8>> = sqlx::query_scalar("select setup_token_hash from instance")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(stored, None, "the token is consumed");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_validates_every_field(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;
    let body = json!({
        "setupToken": token,
        "orgName": "  ",
        "owner": {"email": "not-an-email", "displayName": "", "password": PASSWORD},
        "client": "web",
    });

    let response = app.send(Call::post("/api/v1/setup").json(body)).await;

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = body_json(response).await;
    assert_eq!(body["code"], "validation_failed");
    let fields: Vec<&str> = body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    assert_eq!(fields, ["orgName", "owner.displayName", "owner.email"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_rejects_malformed_requests_as_validation_failures(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;
    let mut unknown_client = setup_body(&token);
    unknown_client["client"] = json!("desktop");

    let response = app
        .send(Call::post("/api/v1/setup").json(unknown_client))
        .await;

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = body_json(response).await;
    assert_eq!(body["code"], "validation_failed");
    assert_eq!(body["errors"][0]["field"], "client");

    let as_form = app
        .send(
            Call::post("/api/v1/setup")
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded"),
        )
        .await;
    assert_eq!(as_form.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_rejects_weak_passwords(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;

    for password in ["short", "password1234", "ada@example.com"] {
        let mut body = setup_body(&token);
        body["owner"]["password"] = json!(password);

        let response = app.send(Call::post("/api/v1/setup").json(body)).await;

        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "{password}"
        );
        let body = body_json(response).await;
        assert_eq!(body["code"], "weak_password", "{password}");
        assert_eq!(body["errors"][0]["field"], "owner.password", "{password}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_rejects_passwords_built_from_the_owner_or_a_common_word(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;

    for (password, detail) in [
        ("Lovelace2027!", "isn't based on your name"),
        ("ExampleLtd2027", "isn't based on your name"),
        ("Password2027!", "too common"),
    ] {
        let mut body = setup_body(&token);
        body["owner"]["password"] = json!(password);

        let response = app.send(Call::post("/api/v1/setup").json(body)).await;

        let body = body_json(response).await;
        assert_eq!(body["code"], "weak_password", "{password}: {body}");
        let message = body["errors"][0]["message"].as_str().unwrap();
        assert!(message.contains(detail), "{password}: {message}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_reports_every_problem_at_once(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;
    let mut body = setup_body(&token);
    body["orgName"] = json!("");
    body["owner"]["password"] = json!("short");

    let response = app.send(Call::post("/api/v1/setup").json(body)).await;

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = body_json(response).await;
    assert_eq!(body["code"], "validation_failed");
    let fields: Vec<&str> = body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    assert_eq!(fields, ["orgName", "owner.password"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_attempts_are_rate_limited(db: PgPool) {
    let app = TestApp::new(db);
    let wrong = setup_body("0000-0000-0000-0000-0000-0000");
    for _ in 0..5 {
        let response = app
            .send(Call::post("/api/v1/setup").json(wrong.clone()))
            .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    let limited = app
        .send(Call::post("/api/v1/setup").json(wrong.clone()))
        .await;

    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = limited.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    assert_eq!(body_json(limited).await["code"], "rate_limited");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn completing_setup_is_audited(db: PgPool) {
    let app = TestApp::new(db);
    let token = issue_token(&app).await;

    let response = app
        .send(Call::post("/api/v1/setup").json(setup_body(&token)))
        .await;

    let owner = body_json(response).await["user"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let entries = app.audit("setup.completed").await;
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].actor_user_id.unwrap().to_string(), owner);
    assert_eq!(entries[0].target_type, "instance");
    assert_eq!(entries[0].details, json!({"orgName": "Example Ltd"}));
    assert_eq!(entries[0].ip.as_deref(), Some(common::accounts::CLIENT_IP));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_setup_token_is_logged_once_at_startup_and_never_again(db: PgPool) {
    let logs = record_logs();
    let app = TestApp::new(db);

    setup::announce_setup_token(&app.db).await;
    let logged = logs
        .lines()
        .iter()
        .flat_map(|line| line.split_whitespace())
        .find_map(|field| field.strip_prefix("setup_token="))
        .expect("the startup line has the token")
        .to_owned();
    let response = app
        .send(Call::post("/api/v1/setup").json(setup_body(&logged)))
        .await;

    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(logs.count(&logged), 1, "{:?}", logs.lines());
    assert!(!logs.contains(PASSWORD), "{:?}", logs.lines());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn no_setup_token_is_announced_once_set_up(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let logs = record_logs();

    setup::announce_setup_token(&app.db).await;

    assert!(logs.lines().is_empty(), "{:?}", logs.lines());
}
