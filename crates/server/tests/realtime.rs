//! The realtime stream over real sockets: the handshake's checks, the opening, limits and
//! closing. Events, visibility and resume are in `realtime_events.rs`.

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use beacon_server::realtime::Limits;
use common::accounts::Call;
use common::groups::answer;
use common::realtime::{Handshake, Read, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;

fn refused(status: StatusCode, code: Value) -> (StatusCode, Value) {
    (status, code)
}

#[sqlx::test]
async fn a_bearer_token_opens_the_stream(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;

    let mut socket = server.connect(&owner).await;
    let ready = socket.expect("ready").await;

    assert_eq!(ready["data"], json!({"heartbeatSeconds": 3600}));
    let cursor = ready["id"].as_str().unwrap();
    assert_eq!(cursor.len(), 59, "{cursor}");
    assert!(ready["at"].as_str().unwrap().ends_with('Z'), "{ready}");
    assert_eq!(app.state.realtime().connections(), 1);
}

#[sqlx::test]
async fn handshakes_without_a_working_session_are_unauthorised(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let ended = app.person("Eve", "member").await;
    let server = TestServer::start(&app).await;
    sqlx::query("update sessions set revoked_at = now() where user_id = $1")
        .bind(ended.id)
        .execute(&app.db)
        .await
        .unwrap();
    app.deactivate(&ada).await;
    let sample = app.person("Sam", "member").await;
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(sample.id)
        .execute(&app.db)
        .await
        .unwrap();
    let origin = server.origin();

    let answers = [
        server.open(Handshake::anonymous()).await.err(),
        server
            .open(Handshake::anonymous().origin(&origin))
            .await
            .err(),
        server.open(Handshake::bearer("not-a-token")).await.err(),
        server.open(Handshake::bearer(&ended.token)).await.err(),
        server.open(Handshake::bearer(&ada.token)).await.err(),
        server.open(Handshake::bearer(&sample.token)).await.err(),
        // A mobile session's token doesn't work as the web cookie.
        server
            .open(Handshake::cookie(&owner.token).origin(&origin))
            .await
            .err(),
    ];

    for answer in answers {
        let answer = answer.expect("refused");
        assert_eq!(
            (answer.status, answer.code),
            refused(StatusCode::UNAUTHORIZED, json!("unauthorized"))
        );
    }
    assert_eq!(app.state.realtime().connections(), 0);
}

#[sqlx::test]
async fn the_cookie_opens_the_stream_only_from_beacons_own_pages(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let cookie = app.web_session(&owner).await;

    let mut own = server
        .open(Handshake::cookie(&cookie).origin(&server.origin()))
        .await
        .expect("Beacon's own page connects");
    own.expect("ready").await;
    let elsewhere = server
        .open(Handshake::cookie(&cookie).origin("https://evil.example"))
        .await
        .err()
        .unwrap();
    let no_origin = server.open(Handshake::cookie(&cookie)).await.err().unwrap();
    let lookalike = server
        .open(Handshake::cookie(&cookie).origin(&format!("{}.evil.example", server.origin())))
        .await
        .err()
        .unwrap();

    for refusal in [elsewhere, no_origin, lookalike] {
        assert_eq!(
            (refusal.status, refusal.code),
            refused(StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
}

#[sqlx::test]
async fn bearer_handshakes_need_no_origin(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;

    let mut socket = server
        .open(Handshake::bearer(&owner.token).origin("https://elsewhere.example"))
        .await
        .expect("apps aren't pages: no origin check");

    socket.expect("ready").await;
}

#[sqlx::test]
async fn plain_requests_are_told_to_upgrade_once_past_the_origin_check(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;

    let response = app.send(owner.get("/api/v1/realtime")).await;

    assert_eq!(response.status(), StatusCode::UPGRADE_REQUIRED);
    assert_eq!(response.headers()["upgrade"], "websocket");
    assert_eq!(
        response.headers()["content-type"],
        "application/problem+json"
    );
    // Cookie requests from elsewhere are refused before anything else is said.
    let cookie = app.web_session(&owner).await;
    let (status, body) = answer(
        app.send(
            Call::get("/api/v1/realtime")
                .raw_cookie(&cookie)
                .header(axum::http::header::ORIGIN, "https://evil.example"),
        )
        .await,
    )
    .await;
    assert_eq!(
        (status, &body["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden"))
    );
}

#[sqlx::test]
async fn cursors_are_limited_in_length(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let long = "a".repeat(129);

    let refusal = server
        .open(Handshake::bearer(&owner.token).cursor(Some(&long)))
        .await
        .err()
        .unwrap();

    assert_eq!(
        (refusal.status, refusal.code),
        refused(StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed"))
    );
}

#[sqlx::test]
async fn nobody_opens_more_sockets_than_allowed(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            per_person: 2,
            per_ip: 3,
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bob = app.person("Bob", "member").await;
    let server = TestServer::start(&app).await;

    let first = server.ready(&owner).await;
    let _second = server.ready(&owner).await;
    let third = server
        .open(Handshake::bearer(&owner.token))
        .await
        .err()
        .unwrap();
    let _adas = server.ready(&ada).await;
    let over_the_address = server
        .open(Handshake::bearer(&bob.token))
        .await
        .err()
        .unwrap();

    for refusal in [&third, &over_the_address] {
        assert_eq!(
            (refusal.status, &refusal.code),
            (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
        );
        assert_eq!(refusal.retry_after.as_deref(), Some("30"));
    }
    // Closing one makes room again.
    first.close().await;
    for _ in 0..100 {
        if app.state.realtime().connections() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    server.ready(&bob).await;
}

#[sqlx::test]
async fn nobody_opens_sockets_too_often(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            per_person: 100,
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let server = TestServer::start(&app).await;

    let mut open = Vec::new();
    for _ in 0..30 {
        open.push(server.ready(&owner).await);
    }
    let refused = server
        .open(Handshake::bearer(&owner.token))
        .await
        .err()
        .unwrap();

    assert_eq!(
        (refused.status, &refused.code),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
    );
    let retry_after: u64 = refused.retry_after.unwrap().parse().unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    // Someone else isn't held back.
    server.ready(&ada).await;
}

#[sqlx::test]
async fn heartbeats_come_with_pings_and_a_cursor(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            heartbeat: Duration::from_millis(200),
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&owner).await;
    let ready = socket.expect("ready").await;

    let heartbeat = socket.expect("heartbeat").await;

    assert_eq!(heartbeat["data"], json!({}));
    assert_eq!(heartbeat["id"].as_str().unwrap().len(), 59);
    assert_ne!(heartbeat["id"], ready["id"]);
    // The client answers pings (tungstenite does), so it isn't idle.
    socket.expect("heartbeat").await;
}

#[sqlx::test]
async fn clients_that_stop_answering_are_closed_as_idle(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            heartbeat: Duration::from_millis(100),
            idle_timeout: Duration::from_millis(500),
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&owner).await;

    // Not reading means not answering pings.
    tokio::time::sleep(Duration::from_millis(900)).await;

    assert_eq!(socket.close_code().await, Some(4010));
}

#[sqlx::test]
async fn idle_clients_are_closed_on_time_not_at_the_next_heartbeat(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            idle_timeout: Duration::from_millis(300),
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;

    // The heartbeat is an hour away; the client says nothing.
    let closed = tokio::time::timeout(Duration::from_secs(3), socket.close_code()).await;

    assert_eq!(closed.ok().flatten(), Some(4010));
}

#[sqlx::test]
async fn messages_over_four_kibibytes_close_the_socket(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;

    socket.send_text("x".repeat(4096)).await;
    socket.assert_quiet(Duration::from_millis(200)).await;
    socket.send_text("x".repeat(4097)).await;

    assert_eq!(socket.close_code().await, Some(1009));
}

#[sqlx::test]
async fn signing_out_closes_that_sessions_sockets(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;
    let other = app.person("Ada", "member").await;
    let mut others = server.ready(&other).await;

    let (status, _) = answer(app.send(owner.post("/api/v1/auth/logout")).await).await;

    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(socket.close_code().await, Some(4001));
    others.assert_quiet(Duration::from_millis(200)).await;
}

#[sqlx::test]
async fn revoking_sessions_closes_their_sockets(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let phone = app.web_session(&owner).await;
    let laptop = app.web_session(&owner).await;
    let origin = server.origin();
    let mut on_phone = server
        .open(Handshake::cookie(&phone).origin(&origin))
        .await
        .unwrap();
    let mut on_laptop = server
        .open(Handshake::cookie(&laptop).origin(&origin))
        .await
        .unwrap();
    let mut here = server.ready(&owner).await;
    on_phone.expect("ready").await;
    on_laptop.expect("ready").await;
    let phone_session = app.session_id(&phone).await;

    let (status, _) = answer(
        app.send(owner.delete(&format!("/api/v1/me/sessions/{phone_session}")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(on_phone.close_code().await, Some(4001));
    on_laptop.assert_quiet(Duration::from_millis(200)).await;

    let (status, _) = answer(
        app.send(owner.post("/api/v1/me/sessions/revoke-others"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_laptop.close_code().await, Some(4001));
    here.assert_quiet(Duration::from_millis(200)).await;
}

#[sqlx::test]
async fn deactivation_closes_sockets_within_the_session_check(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            session_check: Duration::from_millis(200),
            ..test_limits()
        },
    );
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&ada).await;

    app.deactivate(&ada).await;

    assert_eq!(socket.close_code().await, Some(4001));
}

#[sqlx::test]
async fn shutting_down_closes_sockets_as_going_away(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;

    let stopping = tokio::spawn(server.shut_down());

    assert_eq!(socket.close_code().await, Some(1001));
    tokio::time::timeout(Duration::from_secs(5), stopping)
        .await
        .expect("shutting down finishes")
        .unwrap();
    assert_eq!(app.state.realtime().connections(), 0);
    assert!(!app.state.realtime().is_running());
}

#[sqlx::test]
async fn the_client_may_close_the_socket(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let socket = server.ready(&owner).await;

    socket.close().await;

    for _ in 0..200 {
        if app.state.realtime().connections() == 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the socket stayed registered");
}

#[sqlx::test]
async fn opening_reads_nothing_else_first(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&owner).await;

    assert!(matches!(socket.read().await, Read::Message(m) if m["type"] == "ready"));
    socket.assert_quiet(Duration::from_millis(200)).await;
}
