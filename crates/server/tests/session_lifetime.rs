//! The session lifetime cap (Hadar, F2 of the security baseline): a web session ends 90 days
//! after it began and a mobile one after 180, however much it's used.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::{StatusCode, header};
use common::accounts::{Call, TestApp, session_cookie};
use common::body_json;
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

/// Dates every session of `client` as begun `age` ago (a Postgres interval), as if it had been
/// used a minute ago and had days left by its idle expiry.
async fn began(app: &TestApp, client: &str, age: &str) {
    sqlx::query(
        "update sessions set created_at = now() - $2::interval, \
             last_seen_at = now() - interval '10 seconds', expires_at = now() + interval '20 days' \
         where client = $1",
    )
    .bind(client)
    .bind(age)
    .execute(&app.db)
    .await
    .unwrap();
}

async fn status(app: &TestApp, call: Call) -> StatusCode {
    app.send(call).await.status()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn web_sessions_end_90_days_after_they_began(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;

    began(&app, "web", "89 days 23 hours").await;
    assert_eq!(
        status(&app, Call::get("/api/v1/auth/session").cookie(&cookie)).await,
        StatusCode::OK,
        "just inside the cap"
    );

    began(&app, "web", "90 days 1 minute").await;
    let response = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "past the cap");
    assert_eq!(body_json(response).await["code"], "unauthorized");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn mobile_sessions_end_180_days_after_they_began(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    began(&app, "mobile", "179 days 23 hours").await;
    assert_eq!(
        status(&app, Call::get("/api/v1/auth/session").bearer(&owner.token)).await,
        StatusCode::OK,
        "just inside the cap"
    );

    began(&app, "mobile", "180 days 1 minute").await;
    assert_eq!(
        status(&app, Call::get("/api/v1/auth/session").bearer(&owner.token)).await,
        StatusCode::UNAUTHORIZED,
        "past the cap"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sliding_never_takes_a_session_past_its_cap(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;
    // Begun 80 days ago, last used two minutes ago: using it slides the expiry, which would be
    // 30 days from now without the cap, but the cap leaves 10.
    sqlx::query(
        "update sessions set created_at = now() - interval '80 days', \
             last_seen_at = now() - interval '2 minutes', expires_at = now() + interval '1 day' \
         where client = 'web'",
    )
    .execute(&app.db)
    .await
    .unwrap();

    let response = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    let set_cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .expect("the cookie slides")
        .to_str()
        .unwrap()
        .to_owned();
    assert_eq!(session_cookie(&response).as_deref(), Some(cookie.as_str()));
    let max_age: i64 = set_cookie
        .split("; ")
        .find_map(|part| part.strip_prefix("Max-Age="))
        .expect("a Max-Age")
        .parse()
        .unwrap();
    let ten_days = 10 * 24 * 60 * 60;
    // The expiry is the database's time and `Max-Age` counts from the server's clock: a minute
    // either way for the two clocks (Postgres may run in a VM) and a slow request.
    assert!(
        (ten_days - 120..=ten_days + 60).contains(&max_age),
        "the cookie lives as long as the session: {max_age}"
    );
    let body = body_json(response).await;
    let expires = OffsetDateTime::parse(
        body["session"]["expiresAt"].as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap()
        - OffsetDateTime::now_utc();
    assert!(
        (9..=10).contains(&expires.whole_days()),
        "the capped expiry: {expires}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sessions_past_their_cap_are_not_listed_or_revocable(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;
    let old: Uuid = sqlx::query_scalar("select id from sessions where client = 'web'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    began(&app, "web", "91 days").await;

    let body = body_json(
        app.send(Call::get("/api/v1/me/sessions").bearer(&owner.token))
            .await,
    )
    .await;
    let clients: Vec<&str> = body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["client"].as_str().unwrap())
        .collect();
    assert_eq!(clients, ["mobile"], "the web session has ended");
    assert_eq!(
        status(
            &app,
            Call::delete(&format!("/api/v1/me/sessions/{old}")).bearer(&owner.token)
        )
        .await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        status(&app, Call::get("/api/v1/auth/session").cookie(&cookie)).await,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn new_sessions_expire_within_their_cap(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    app.sign_in_web("owner@example.com").await;

    let within: Vec<(String, bool)> = sqlx::query_as(
        "select client, expires_at <= created_at + case client when 'web' \
             then interval '90 days' else interval '180 days' end \
         from sessions order by client",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();

    assert_eq!(
        within,
        [("mobile".to_owned(), true), ("web".to_owned(), true)]
    );
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_migration_caps_the_sessions_there_are(db: PgPool) {
    let migrator = &beacon_server::db::MIGRATOR;
    let version = migrator
        .iter()
        .find(|migration| migration.description == "passwords")
        .expect("the passwords migration")
        .version;
    migrator.run_to(version - 1, &db).await.unwrap();
    let user = Uuid::now_v7();
    sqlx::query(
        "insert into users (id, email, display_name, org_role) \
         values ($1, 'owner@example.com', 'Olive', 'owner')",
    )
    .bind(user)
    .execute(&db)
    .await
    .unwrap();
    // (client, age in days, days left by idle expiry)
    let rows = [
        ("web", 100, 20),
        ("web", 80, 20),
        ("web", 10, 20),
        ("mobile", 200, 60),
        ("mobile", 150, 60),
    ];
    for (client, age, left) in rows {
        sqlx::query(
            "insert into sessions (user_id, token_hash, client, created_at, expires_at) \
             values ($1, sha256(gen_random_uuid()::text::bytea), $2, \
                     now() - make_interval(days => $3), now() + make_interval(days => $4))",
        )
        .bind(user)
        .bind(client)
        .bind(age)
        .bind(left)
        .execute(&db)
        .await
        .unwrap();
    }

    migrator.run(&db).await.unwrap();

    let days_left: Vec<(String, i32, i32)> = sqlx::query_as(
        "select client, extract(day from now() - created_at)::int, \
                extract(day from expires_at - now())::int \
         from sessions order by client desc, created_at",
    )
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(
        days_left,
        [
            // Web: 100 days old ended 10 days ago; 80 keeps 9 (and hours); 10 keeps its 20.
            ("web".to_owned(), 100, -10),
            ("web".to_owned(), 80, 9),
            ("web".to_owned(), 10, 19),
            ("mobile".to_owned(), 200, -20),
            ("mobile".to_owned(), 150, 29),
        ]
    );
}
