//! Signing in and out: `POST /auth/login`, `POST /auth/logout`, `GET /auth/session`, and the
//! session rules (cookie or bearer, CSRF, sliding expiry, rate limits).
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::{StatusCode, header};
use beacon_server::AppState;
use common::accounts::{Call, PASSWORD, TestApp, session_cookie};
use common::{body_json, record_logs};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

fn login(email: &str, password: &str, client: &str) -> Call {
    Call::post("/api/v1/auth/login")
        .json(json!({"email": email, "password": password, "client": client}))
}

async fn problem_code(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    (status, body_json(response).await["code"].clone())
}

fn timestamp(value: &Value) -> OffsetDateTime {
    OffsetDateTime::parse(value.as_str().expect("a timestamp"), &Rfc3339).unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn web_sign_in_sets_a_session_cookie(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;

    let response = app.send(login("OWNER@example.com", PASSWORD, "web")).await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let cookie = session_cookie(&response).expect("a session cookie");
    let body = body_json(response).await;
    assert_eq!(body.get("token"), None);
    assert_eq!(body["user"]["email"], "owner@example.com");

    let session = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    assert_eq!(session.status(), StatusCode::OK);
    let session = body_json(session).await;
    assert_eq!(session["user"]["displayName"], "Olive Owner");
    assert_eq!(session["session"]["client"], "web");
    assert_eq!(session["session"]["current"], true);
    assert_eq!(session["session"]["ip"], common::accounts::CLIENT_IP);
    let expires = timestamp(&session["session"]["expiresAt"]) - OffsetDateTime::now_utc();
    assert!((29..=30).contains(&expires.whole_days()), "{expires}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn mobile_sign_in_returns_a_bearer_token(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;

    let response = app
        .send(
            login("owner@example.com", PASSWORD, "mobile")
                .header(header::USER_AGENT, "Beacon/0.0.2 iOS"),
        )
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers().get(header::SET_COOKIE), None);
    let token = body_json(response).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let session = body_json(
        app.send(Call::get("/api/v1/auth/session").bearer(&token))
            .await,
    )
    .await;
    assert_eq!(session["session"]["client"], "mobile");
    assert_eq!(session["session"]["userAgent"], "Beacon/0.0.2 iOS");
    let expires = timestamp(&session["session"]["expiresAt"]) - OffsetDateTime::now_utc();
    assert!((89..=90).contains(&expires.whole_days()), "{expires}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn wrong_credentials_get_one_generic_answer(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let gone = app.create_user("gone@example.com", "Gone", "member").await;
    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(gone)
        .execute(&app.db)
        .await
        .unwrap();

    let wrong_password = app
        .send(login("owner@example.com", "not the password", "web"))
        .await;
    let unknown_email = app.send(login("nobody@example.com", PASSWORD, "web")).await;
    let deactivated = app.send(login("gone@example.com", PASSWORD, "web")).await;

    let wrong_password = body_json(wrong_password).await;
    assert_eq!(wrong_password["status"], 401);
    assert_eq!(wrong_password["code"], "invalid_credentials");
    assert_eq!(body_json(unknown_email).await, wrong_password);
    assert_eq!(body_json(deactivated).await, wrong_password);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_signs_in_before_setup(db: PgPool) {
    let app = TestApp::new(db);

    let response = app.send(login("owner@example.com", PASSWORD, "web")).await;

    assert_eq!(
        problem_code(response).await,
        (StatusCode::CONFLICT, json!("setup_required"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requests_without_a_valid_session_are_unauthorized(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let garbage = "A".repeat(43);

    let none = app.send(Call::get("/api/v1/auth/session")).await;
    let bad_bearer = app
        .send(Call::get("/api/v1/auth/session").bearer(&garbage))
        .await;
    let bad_cookie = app
        .send(Call::get("/api/v1/auth/session").cookie(&garbage))
        .await;

    assert_eq!(none.headers().get(header::SET_COOKIE), None);
    assert_eq!(bad_bearer.headers().get(header::SET_COOKIE), None);
    let cleared = bad_cookie.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(
        cleared.starts_with("beacon_session=;") && cleared.contains("Max-Age=0"),
        "{cleared}"
    );
    for response in [none, bad_bearer, bad_cookie] {
        assert_eq!(
            problem_code(response).await,
            (StatusCode::UNAUTHORIZED, json!("unauthorized"))
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn tokens_only_work_the_way_they_were_issued(db: PgPool) {
    let app = TestApp::new(db);
    let mobile = app.set_up().await;
    let web = app.sign_in_web("owner@example.com").await;

    let web_as_bearer = app
        .send(Call::get("/api/v1/auth/session").bearer(&web))
        .await;
    let mobile_as_cookie = app
        .send(Call::get("/api/v1/auth/session").cookie(&mobile.token))
        .await;

    assert_eq!(web_as_bearer.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(mobile_as_cookie.status(), StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn cookie_requests_must_send_the_web_client_header(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;

    let forged = app
        .send(Call::post("/api/v1/auth/logout").raw_cookie(&cookie))
        .await;
    let reading = app
        .send(Call::get("/api/v1/auth/session").raw_cookie(&cookie))
        .await;

    assert_eq!(
        problem_code(forged).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        reading.status(),
        StatusCode::OK,
        "safe methods need no header"
    );
    let still_signed_in = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    assert_eq!(still_signed_in.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unsafe_requests_from_other_sites_are_refused(db: PgPool) {
    let app = TestApp::new(db);
    let mobile = app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;

    let cross_site = app
        .send(
            Call::post("/api/v1/auth/logout")
                .cookie(&cookie)
                .header(header::ORIGIN, "https://evil.example"),
        )
        .await;
    let cross_site_login = app
        .send(
            login("owner@example.com", PASSWORD, "web")
                .header(header::ORIGIN, "https://evil.example"),
        )
        .await;
    let bearer_from_anywhere = app
        .send(
            Call::get("/api/v1/me/sessions")
                .bearer(&mobile.token)
                .header(header::ORIGIN, "https://evil.example"),
        )
        .await;
    let other_credentials_from_elsewhere = app
        .send(
            login("owner@example.com", PASSWORD, "web")
                .header(header::AUTHORIZATION, "Basic b3duZXI6c2VjcmV0")
                .header(header::ORIGIN, "https://evil.example"),
        )
        .await;
    let same_site = app
        .send(
            Call::post("/api/v1/auth/logout")
                .cookie(&cookie)
                .header(header::ORIGIN, "http://beacon.test"),
        )
        .await;

    assert_eq!(
        problem_code(cross_site).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        problem_code(cross_site_login).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        problem_code(other_credentials_from_elsewhere).await,
        (StatusCode::FORBIDDEN, json!("forbidden")),
        "only bearer tokens are exempt"
    );
    assert_eq!(bearer_from_anywhere.status(), StatusCode::OK);
    assert_eq!(same_site.status(), StatusCode::NO_CONTENT);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn signing_out_ends_the_session_and_clears_the_cookie(db: PgPool) {
    let app = TestApp::new(db);
    let mobile = app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;

    let web_logout = app
        .send(Call::post("/api/v1/auth/logout").cookie(&cookie))
        .await;
    let mobile_logout = app
        .send(Call::post("/api/v1/auth/logout").bearer(&mobile.token))
        .await;

    assert_eq!(web_logout.status(), StatusCode::NO_CONTENT);
    let cleared = web_logout.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(
        cleared.starts_with("beacon_session=;") && cleared.contains("Max-Age=0"),
        "{cleared}"
    );
    assert_eq!(mobile_logout.status(), StatusCode::NO_CONTENT);
    let web_after = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    let mobile_after = app
        .send(Call::get("/api/v1/auth/session").bearer(&mobile.token))
        .await;
    assert_eq!(web_after.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(mobile_after.status(), StatusCode::UNAUTHORIZED);
    let revoked: i64 =
        sqlx::query_scalar("select count(*) from sessions where revoked_at is not null")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(revoked, 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn expired_sessions_and_deactivated_people_are_signed_out(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("ada@example.com", "Ada", "member").await;
    let ada = app.sign_in("ada@example.com").await;

    sqlx::query("update sessions set expires_at = now() - interval '1 second' where user_id = $1")
        .bind(owner.id())
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update users set status = 'deactivated' where id = $1")
        .bind(ada.id())
        .execute(&app.db)
        .await
        .unwrap();

    for token in [&owner.token, &ada.token] {
        let response = app
            .send(Call::get("/api/v1/auth/session").bearer(token))
            .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn using_a_session_slides_its_expiry_at_most_once_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;

    let fresh = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    assert_eq!(
        fresh.headers().get(header::SET_COOKIE),
        None,
        "used just now"
    );

    // Times by the database's clock, which also dates the renewal.
    let stale: OffsetDateTime = sqlx::query_scalar(
        "update sessions set last_seen_at = now() - interval '2 minutes', \
         expires_at = now() + interval '1 day', ip = null where client = 'web' \
         returning last_seen_at",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let response = app
        .send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    let answered: OffsetDateTime = sqlx::query_scalar("select now()")
        .fetch_one(&app.db)
        .await
        .unwrap();

    let refreshed = session_cookie(&response).expect("the cookie is renewed");
    assert_eq!(refreshed, cookie, "same token, longer life");
    let body = body_json(response).await;
    let session = &body["session"];
    let expires = timestamp(&session["expiresAt"]) - OffsetDateTime::now_utc();
    assert!((29..=30).contains(&expires.whole_days()), "{expires}");
    // Seen during the request, however long a loaded machine takes over it.
    let seen = timestamp(&session["lastSeenAt"]);
    let requested = stale + time::Duration::minutes(2);
    assert!(
        (requested..=answered).contains(&seen),
        "{seen} is not between {requested} and {answered}"
    );
    assert_eq!(session["ip"], common::accounts::CLIENT_IP);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requests_never_wait_while_another_slides_the_same_session(db: PgPool) {
    // The web app opens Home with six requests at once: with a session last used over a minute
    // ago, each would slide it, and all but one queued behind the first (the load test found
    // them waiting on the session's row). One sliding it is enough.
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    sqlx::query("update sessions set last_seen_at = now() - interval '2 minutes'")
        .execute(&app.db)
        .await
        .unwrap();
    // Another request is sliding it: its update holds the row until it commits.
    let mut sliding = app.db.begin().await.unwrap();
    sqlx::query("select 1 from sessions for update")
        .execute(&mut *sliding)
        .await
        .unwrap();

    let response = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        app.send(Call::get("/api/v1/auth/session").bearer(&owner.token)),
    )
    .await
    .expect("answered without waiting for the other request");

    assert_eq!(response.status(), StatusCode::OK);
    sliding.rollback().await.unwrap();
    let stale: bool =
        sqlx::query_scalar("select last_seen_at < now() - interval '1 minute' from sessions")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(stale, "left to the request holding it");
    // With nobody holding it, the next request slides it.
    let response = app
        .send(Call::get("/api/v1/auth/session").bearer(&owner.token))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let fresh: bool =
        sqlx::query_scalar("select last_seen_at > now() - interval '1 minute' from sessions")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(fresh);
}

fn forwarded(call: Call, header_name: &'static str, value: &str) -> Call {
    call.header(header::HeaderName::from_static(header_name), value)
}

/// A server that believes the forwarding headers of the reverse proxy at 172.18.0.2.
fn behind_proxy(db: PgPool) -> TestApp {
    TestApp::with_state(
        AppState::for_tests().with_trusted_proxies("172.18.0.2".parse().unwrap()),
        db,
    )
}

async fn session_ip(app: &TestApp, token: &str) -> Value {
    let session = app
        .send(Call::get("/api/v1/auth/session").bearer(token))
        .await;
    body_json(session).await["session"]["ip"].clone()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn cookies_are_secure_behind_https(db: PgPool) {
    let proxied = behind_proxy(db.clone());
    proxied.set_up().await;
    let configured = TestApp::with_state(
        AppState::for_tests().with_public_url(Some("https://beacon.example.com".parse().unwrap())),
        db.clone(),
    );
    let unproxied = TestApp::new(db);
    let https = |ip: &str| {
        forwarded(
            login("owner@example.com", PASSWORD, "web"),
            "x-forwarded-proto",
            "https",
        )
        .with_ip(ip)
    };

    let from_proxy = proxied.send(https("172.18.0.2")).await;
    let public = configured
        .send(login("owner@example.com", PASSWORD, "web"))
        .await;
    let claimed = unproxied.send(https("192.168.1.50")).await;

    for response in [from_proxy, public] {
        let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(cookie.ends_with("; Secure"), "{cookie}");
    }
    let cookie = claimed.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(
        !cookie.contains("Secure"),
        "an untrusted peer's claim: {cookie}"
    );
}

/// The `Set-Cookie` headers of a response.
fn set_cookies(response: &axum::response::Response) -> Vec<String> {
    response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| value.to_str().unwrap().to_owned())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn over_https_the_session_cookie_is_host_prefixed(db: PgPool) {
    let app = TestApp::with_state(
        AppState::for_tests().with_public_url(Some("https://beacon.example.com".parse().unwrap())),
        db,
    );
    app.set_up().await;
    let host_cookie = |token: &str| {
        Call::get("/api/v1/auth/session")
            .header(header::COOKIE, &format!("__Host-beacon_session={token}"))
    };

    let signed_in = app.send(login("owner@example.com", PASSWORD, "web")).await;

    let cookies = set_cookies(&signed_in);
    assert_eq!(cookies.len(), 1, "{cookies:?}");
    let cookie = &cookies[0];
    let token = cookie
        .strip_prefix("__Host-beacon_session=")
        .and_then(|rest| rest.split(';').next())
        .unwrap_or_else(|| panic!("{cookie}"));
    for part in ["; Path=/;", "; HttpOnly;", "; SameSite=Lax", "; Secure"] {
        assert!(cookie.contains(part), "{part}: {cookie}");
    }
    assert!(!cookie.contains("Domain"), "{cookie}");
    assert_eq!(app.send(host_cookie(token)).await.status(), StatusCode::OK);
    // A cookie without the prefix could have been planted by another page of the domain, or over
    // plain HTTP: over HTTPS it doesn't count, and it's cleared so it doesn't linger.
    let leftover = app
        .send(Call::get("/api/v1/auth/session").raw_cookie(token))
        .await;
    let cleared = set_cookies(&leftover);
    assert!(
        cleared
            .iter()
            .any(|cookie| cookie.starts_with("beacon_session=;") && cookie.contains("Max-Age=0")),
        "{cleared:?}"
    );
    assert_eq!(
        problem_code(leftover).await,
        (StatusCode::UNAUTHORIZED, json!("unauthorized"))
    );

    let signed_out = app
        .send(
            Call::post("/api/v1/auth/logout")
                .header(header::COOKIE, &format!("__Host-beacon_session={token}"))
                .header(header::HeaderName::from_static("x-beacon-client"), "web"),
        )
        .await;
    assert_eq!(signed_out.status(), StatusCode::NO_CONTENT);
    let cleared = set_cookies(&signed_out);
    assert!(
        cleared
            .iter()
            .any(|cookie| cookie.starts_with("__Host-beacon_session=;")
                && cookie.contains("Max-Age=0")
                && cookie.contains("; Secure")),
        "{cleared:?}"
    );
    assert!(
        cleared
            .iter()
            .any(|cookie| cookie.starts_with("beacon_session=;") && cookie.contains("Max-Age=0")),
        "a cookie left from before HTTPS goes too: {cleared:?}"
    );
    assert_eq!(
        app.send(host_cookie(token)).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_trusted_proxy_reports_the_client_address(db: PgPool) {
    let app = behind_proxy(db);
    app.set_up().await;

    let response = app
        .send(forwarded(
            login("owner@example.com", PASSWORD, "mobile").with_ip("172.18.0.2"),
            "x-forwarded-for",
            "8.8.8.8, 198.51.100.7",
        ))
        .await;

    let token = body_json(response).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        session_ip(&app, &token).await,
        "198.51.100.7",
        "the hop the proxy added"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn forged_forwarding_headers_are_ignored(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let colleague = "192.168.1.50";
    for n in 0..10 {
        let attempt = forwarded(
            login(&format!("person{n}@example.com"), "not the password", "web").with_ip(colleague),
            "x-forwarded-for",
            &format!("8.8.8.{n}"),
        );
        assert_eq!(app.send(attempt).await.status(), StatusCode::UNAUTHORIZED);
    }

    let rotated = forwarded(
        login("person10@example.com", "not the password", "web").with_ip(colleague),
        "x-forwarded-for",
        "8.8.4.4",
    );
    let limited = app.send(rotated).await;

    assert_eq!(
        limited.status(),
        StatusCode::TOO_MANY_REQUESTS,
        "still one client"
    );
    let signed_in = app
        .send(forwarded(
            login("owner@example.com", PASSWORD, "mobile").with_ip("192.168.1.51"),
            "x-forwarded-for",
            "8.8.8.8",
        ))
        .await;
    let token = body_json(signed_in).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        session_ip(&app, &token).await,
        "192.168.1.51",
        "not the forged address"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn guessing_a_colleagues_password_locks_out_only_the_guesser(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let guesser = "198.51.100.66";
    for _ in 0..10 {
        let guess = login("owner@example.com", "not the password", "web").with_ip(guesser);
        assert_eq!(app.send(guess).await.status(), StatusCode::UNAUTHORIZED);
    }

    let guesser_again = app
        .send(login("owner@example.com", PASSWORD, "web").with_ip(guesser))
        .await;
    let owner = app.send(login("owner@example.com", PASSWORD, "web")).await;

    assert_eq!(guesser_again.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(guesser_again.headers().contains_key(header::RETRY_AFTER));
    assert_eq!(body_json(guesser_again).await["code"], "rate_limited");
    assert_eq!(
        owner.status(),
        StatusCode::OK,
        "the owner signs in from their own address"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn capped_guessing_still_lets_the_owner_in_from_elsewhere(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    for n in 0..50 {
        let guess = login("owner@example.com", "not the password", "web")
            .with_ip(&format!("198.51.100.{}", n / 10));
        assert_eq!(
            app.send(guess).await.status(),
            StatusCode::UNAUTHORIZED,
            "guess {n}"
        );
    }

    let owner = app
        .send(login("owner@example.com", PASSWORD, "web").with_ip("203.0.113.6"))
        .await;
    let guesser = app
        .send(login("owner@example.com", PASSWORD, "web").with_ip("198.51.100.0"))
        .await;

    assert_eq!(
        owner.status(),
        StatusCode::OK,
        "an address with no failures on the account"
    );
    assert_eq!(
        guesser.status(),
        StatusCode::TOO_MANY_REQUESTS,
        "even with the right password"
    );
    let retry_after: u64 = guesser.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(
        (61..=900).contains(&retry_after),
        "the 15-minute cap: {retry_after}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn successful_sign_ins_do_not_count(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    for _ in 0..9 {
        let guess = login("owner@example.com", "not the password", "mobile");
        assert_eq!(app.send(guess).await.status(), StatusCode::UNAUTHORIZED);
    }

    for n in 0..15 {
        let response = app
            .send(login("owner@example.com", PASSWORD, "mobile"))
            .await;
        assert_eq!(response.status(), StatusCode::OK, "sign-in {n}");
    }
    let last_guess = app
        .send(login("owner@example.com", "not the password", "mobile"))
        .await;
    let after_ten_failures = app
        .send(login("owner@example.com", PASSWORD, "mobile"))
        .await;

    assert_eq!(
        last_guess.status(),
        StatusCode::UNAUTHORIZED,
        "the tenth failure"
    );
    assert_eq!(after_ten_failures.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sign_in_attempts_are_limited_per_ip(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    for n in 0..10 {
        let attempt = login(&format!("person{n}@example.com"), PASSWORD, "web");
        assert_eq!(app.send(attempt).await.status(), StatusCode::UNAUTHORIZED);
    }

    let same_ip = app.send(login("owner@example.com", PASSWORD, "web")).await;
    let other_ip = app
        .send(login("owner@example.com", PASSWORD, "web").with_ip("198.51.100.9"))
        .await;

    assert_eq!(same_ip.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(other_ip.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn passwords_and_tokens_never_reach_the_logs(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let logs = record_logs();

    let mobile = app.sign_in("owner@example.com").await;
    let cookie = app.sign_in_web("owner@example.com").await;
    app.send(Call::get("/api/v1/auth/session").bearer(&mobile.token))
        .await;
    app.send(Call::get("/api/v1/auth/session").cookie(&cookie))
        .await;
    app.send(login("owner@example.com", "a wrong password", "web"))
        .await;
    app.send(Call::post("/api/v1/auth/logout").cookie(&cookie))
        .await;

    assert!(
        logs.contains("route=/api/v1/auth/login"),
        "{:?}",
        logs.lines()
    );
    for secret in [PASSWORD, "a wrong password", &mobile.token, &cookie] {
        assert!(!logs.contains(secret), "{secret} in {:?}", logs.lines());
    }
}
