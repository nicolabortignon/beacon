//! Betelgeuse over the realtime stream, on real sockets: typing (who gets it, when it's dropped,
//! the throttle), presence (active at once, inactive after the grace, watching, who reads as
//! inactive), and what the socket does with client messages (ephemeral messages repeat the
//! cursor, limits, unknown and malformed messages ignored). See
//! `docs/plans/2027-01-01-betelgeuse-chat-presence.md`.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::{Duration, Instant};

use axum::http::StatusCode;
use beacon_server::realtime::Limits;
use common::chat::conversation_uri;
use common::groups::{Person, answer};
use common::realtime::{Read, Socket, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Long enough for anything that was going to arrive to have arrived.
const QUIET: Duration = Duration::from_millis(500);

async fn send(socket: &mut Socket, message: Value) {
    socket.send_text(message.to_string()).await;
}

async fn typing_start(socket: &mut Socket, conversation: &Value) {
    send(
        socket,
        json!({"type": "typing.start", "data": {"conversationId": conversation["id"]}}),
    )
    .await;
}

async fn typing_stop(socket: &mut Socket, conversation: &Value) {
    send(
        socket,
        json!({"type": "typing.stop", "data": {"conversationId": conversation["id"]}}),
    )
    .await;
}

async fn in_use(socket: &mut Socket, active: bool) {
    send(
        socket,
        json!({"type": "presence.set", "data": {"active": active}}),
    )
    .await;
}

/// Watches `people` from `socket` and returns the `presence` answer's people.
async fn watch(socket: &mut Socket, people: &[Uuid]) -> Value {
    send(
        socket,
        json!({"type": "presence.watch", "data": {"userIds": people}}),
    )
    .await;
    socket.event("presence").await["people"].clone()
}

fn typing_data(conversation: &Value, person: &Person) -> Value {
    json!({"conversationId": conversation["id"], "userId": person.id})
}

fn presence(person: &Person, active: bool) -> Value {
    json!({"userId": person.id, "active": active})
}

fn leave(person: &Person, conversation: &Value) -> common::accounts::Call {
    person.delete(&conversation_uri(
        conversation,
        &format!("/members/{}", person.id),
    ))
}

/// Turns `person`'s `sharePresence` on or off, as the apps' switch does.
async fn share_presence(app: &common::accounts::TestApp, person: &Person, shares: bool) {
    let (status, body) = answer(
        app.send(person.patch("/api/v1/me/preferences", json!({"sharePresence": shares})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["sharePresence"], shares);
}

/// Limits with a presence grace short enough to wait for: 300 ms, checked every 100 ms.
fn quick_presence() -> Limits {
    Limits {
        presence_grace: Duration::from_millis(300),
        presence_check: Duration::from_millis(100),
        ..test_limits()
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn typing_reaches_the_other_members_sockets_and_nobody_else(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let crew = app.group_chat(&ada, &[&bo, &cy], Some("Crew")).await;
    app.say(&bo, &crew, "Morning").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut adas_phone = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut bos_phone = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;
    let mut owners = server.ready(&owner).await;

    typing_start(&mut adas, &crew).await;

    let started = typing_data(&crew, &ada);
    assert_eq!(bos.event("typing.started").await, started);
    assert_eq!(bos_phone.event("typing.started").await, started);
    assert_eq!(cys.event("typing.started").await, started);

    typing_stop(&mut adas, &crew).await;

    assert_eq!(bos.event("typing.stopped").await, started);
    assert_eq!(cys.event("typing.stopped").await, started);
    // Never the typist's own devices, and nobody outside the conversation, an owner included.
    adas.assert_quiet(QUIET).await;
    adas_phone.assert_quiet(QUIET).await;
    owners.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn typing_in_an_empty_conversation_tells_nobody(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;

    // Typing in an empty one-to-one would tell Bo that Ada opened it.
    typing_start(&mut adas, &direct).await;
    typing_start(&mut adas, &group).await;
    bos.assert_quiet(QUIET).await;

    app.say(&ada, &direct, "Hi").await;
    bos.event("message.created").await;
    adas.event("message.created").await;
    typing_start(&mut adas, &direct).await;
    assert_eq!(
        bos.event("typing.started").await,
        typing_data(&direct, &ada)
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn typing_stops_reaching_and_coming_from_people_who_left_or_were_removed(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let crew = app.group_chat(&ada, &[&bo, &cy], Some("Crew")).await;
    app.say(&ada, &crew, "Morning").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;

    let (status, _) = answer(app.send(leave(&bo, &crew)).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    bos.event("conversation.membership.changed").await;
    adas.event("conversation.updated").await;
    cys.event("conversation.updated").await;
    typing_start(&mut adas, &crew).await;
    assert_eq!(cys.event("typing.started").await, typing_data(&crew, &ada));
    bos.assert_quiet(QUIET).await;

    // Someone who left can't send typing there either.
    typing_start(&mut bos, &crew).await;
    cys.assert_quiet(QUIET).await;
    adas.assert_quiet(QUIET).await;

    let (status, _) = answer(
        app.send(ada.delete(&conversation_uri(&crew, &format!("/members/{}", cy.id))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    cys.event("conversation.membership.changed").await;
    adas.event("conversation.updated").await;
    typing_start(&mut cys, &crew).await;
    adas.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn typing_in_a_one_to_one_with_someone_deactivated_tells_nobody(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&ada, &direct, "Hi").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    // Bo's socket stays open: the session check is an hour away.
    let mut bos = server.ready(&bo).await;

    app.deactivate(&bo).await;
    typing_start(&mut adas, &direct).await;

    bos.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivated_and_sample_members_neither_hear_nor_send_typing(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let crew = app.group_chat(&ada, &[&bo, &cy, &dee], Some("Crew")).await;
    app.say(&ada, &crew, "Morning").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    // Their sockets stay open: the session check is an hour away.
    let mut cys = server.ready(&cy).await;
    let mut dees = server.ready(&dee).await;
    app.deactivate(&cy).await;
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(dee.id)
        .execute(&app.db)
        .await
        .unwrap();

    typing_start(&mut adas, &crew).await;
    assert_eq!(bos.event("typing.started").await, typing_data(&crew, &ada));
    cys.assert_quiet(QUIET).await;
    dees.assert_quiet(QUIET).await;

    typing_start(&mut cys, &crew).await;
    typing_start(&mut dees, &crew).await;
    adas.assert_quiet(QUIET).await;
    bos.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn typing_goes_out_at_most_once_per_interval_and_a_stop_only_after_a_start(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            typing_interval: Duration::from_millis(600),
            typing_per_person: Duration::from_millis(300),
            ..test_limits()
        },
    );
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&ada, &direct, "Hi").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;

    // A stop with no start: closing a conversation you never typed in tells nobody.
    typing_stop(&mut adas, &direct).await;
    bos.assert_quiet(QUIET).await;

    for _ in 0..3 {
        typing_start(&mut adas, &direct).await;
    }
    bos.event("typing.started").await;
    bos.assert_quiet(Duration::from_millis(300)).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    typing_start(&mut adas, &direct).await;
    bos.event("typing.started").await;

    // A stop ends the typing, once, but doesn't reset the interval since the last start.
    typing_stop(&mut adas, &direct).await;
    bos.event("typing.stopped").await;
    typing_start(&mut adas, &direct).await;
    typing_stop(&mut adas, &direct).await;
    bos.assert_quiet(Duration::from_millis(300)).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    typing_start(&mut adas, &direct).await;
    bos.event("typing.started").await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn alternating_or_spreading_typing_signals_cannot_flood_anyone(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let mut chats = Vec::new();
    for name in ["One", "Two", "Three"] {
        let chat = app.group_chat(&ada, &[&bo, &cy], Some(name)).await;
        app.say(&ada, &chat, "Morning").await;
        chats.push(chat);
    }
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;

    // Start, stop, start, stop... as fast as the socket takes them: one of each goes out.
    for _ in 0..10 {
        typing_start(&mut adas, &chats[0]).await;
        typing_stop(&mut adas, &chats[0]).await;
    }
    assert_eq!(
        bos.event("typing.started").await,
        typing_data(&chats[0], &ada)
    );
    assert_eq!(
        bos.event("typing.stopped").await,
        typing_data(&chats[0], &ada)
    );
    bos.assert_quiet(QUIET).await;

    // Starts spread across conversations: one a second per person, wherever.
    for _ in 0..2 {
        for chat in &chats {
            typing_start(&mut cys, chat).await;
        }
    }
    assert_eq!(
        adas.event("typing.started").await,
        typing_data(&chats[0], &cy)
    );
    adas.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn ephemeral_messages_repeat_the_cursor_and_are_never_replayed(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;

    app.say(&ada, &direct, "one").await;
    let created = bos.expect("message.created").await;
    typing_start(&mut adas, &direct).await;
    let typing = bos.expect("typing.started").await;
    assert_eq!(typing["data"], typing_data(&direct, &ada));
    bos.close().await;
    app.say(&ada, &direct, "two").await;
    server.caught_up().await;

    // Resuming from the typing message replays exactly what resuming from the message before
    // it does: the message sent since, and no typing.
    for cursor in [&typing["id"], &created["id"]] {
        let mut again = server.connect_after(&bo, cursor.as_str()).await;
        let replayed = again.expect("message.created").await;
        assert_eq!(replayed["data"]["message"]["body"], "two");
        again.expect("ready").await;
        again.assert_quiet(QUIET).await;
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn presence_shows_active_at_once_and_inactive_after_the_grace(db: PgPool) {
    let app = app_with(db, quick_presence());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut adas_phone = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;

    // Sockets start as not in use: an app that never says reads as inactive.
    assert_eq!(
        watch(&mut bos, &[ada.id]).await,
        json!([presence(&ada, false)])
    );
    in_use(&mut adas, true).await;
    assert_eq!(bos.event("presence.changed").await, presence(&ada, true));
    in_use(&mut adas_phone, true).await;
    in_use(&mut adas, false).await;
    bos.assert_quiet(QUIET).await;

    in_use(&mut adas_phone, false).await;
    let idle = Instant::now();
    assert_eq!(bos.event("presence.changed").await, presence(&ada, false));
    let waited = idle.elapsed();
    assert!(
        // Not before the grace; the upper bound only shows it isn't the default 30 s.
        waited >= Duration::from_millis(300) && waited < Duration::from_secs(5),
        "{waited:?}"
    );
    // Only watchers hear about it.
    cys.assert_quiet(Duration::from_millis(100)).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn closing_the_last_socket_shows_inactive_after_the_grace_and_a_reload_doesnt_flicker(
    db: PgPool,
) {
    let app = app_with(db, quick_presence());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    watch(&mut bos, &[ada.id]).await;
    in_use(&mut adas, true).await;
    bos.event("presence.changed").await;

    // A reload: the page's socket closes and a new one says it's in use within the grace.
    adas.close().await;
    let mut reloaded = server.ready(&ada).await;
    in_use(&mut reloaded, true).await;
    bos.assert_quiet(QUIET).await;

    reloaded.close().await;
    let closed = Instant::now();
    assert_eq!(bos.event("presence.changed").await, presence(&ada, false));
    assert!(closed.elapsed() >= Duration::from_millis(300));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_and_hidden_people_read_inactive_and_deactivation_tells_watchers_at_once(
    db: PgPool,
) {
    // The default 30-second grace: everything below happens well before it.
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;
    // Ada's socket and Bo's run separately: Cy sees Ada become active first.
    watch(&mut cys, &[ada.id]).await;
    in_use(&mut adas, true).await;
    assert_eq!(cys.event("presence.changed").await, presence(&ada, true));
    let nobody = Uuid::now_v7();

    let people = watch(&mut bos, &[nobody, ada.id]).await;

    assert_eq!(
        people,
        json!([{"userId": nobody, "active": false}, presence(&ada, true)])
    );
    // Not sharing presence reads as inactive at once.
    share_presence(&app, &ada, false).await;
    assert_eq!(bos.event("presence.changed").await, presence(&ada, false));
    assert_eq!(
        watch(&mut bos, &[ada.id]).await,
        json!([presence(&ada, false)])
    );
    share_presence(&app, &ada, true).await;
    assert_eq!(bos.event("presence.changed").await, presence(&ada, true));

    // Deactivating someone closes their sockets and reads them as inactive at once.
    let (status, _) = answer(
        app.send(owner.post(&format!("/api/v1/admin/people/{}/deactivate", ada.id)))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bos.event("presence.changed").await, presence(&ada, false));
    assert_eq!(adas.close_code().await, Some(4001));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_deactivated_or_made_sample_elsewhere_read_inactive_at_the_next_session_check(
    db: PgPool,
) {
    // The default 30-second grace, and a session check every 100 ms: the check, not the grace,
    // must hide them. (This is how a socket that registered just as its person was deactivated
    // is caught.)
    let app = app_with(
        db,
        Limits {
            session_check: Duration::from_millis(100),
            ..test_limits()
        },
    );
    let _owner = app.organisation().await;
    let gone = app.person("Gone Person", "member").await;
    let sample = app.person("Sample Person", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let server = TestServer::start(&app).await;
    let mut gones = server.ready(&gone).await;
    let mut samples = server.ready(&sample).await;
    let mut bos = server.ready(&bo).await;
    watch(&mut bos, &[gone.id, sample.id]).await;
    in_use(&mut gones, true).await;
    assert_eq!(bos.event("presence.changed").await, presence(&gone, true));
    in_use(&mut samples, true).await;
    assert_eq!(bos.event("presence.changed").await, presence(&sample, true));

    // Straight in the database: nothing tells the stream.
    app.deactivate(&gone).await;
    assert_eq!(bos.event("presence.changed").await, presence(&gone, false));
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(sample.id)
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(
        bos.event("presence.changed").await,
        presence(&sample, false)
    );
    assert_eq!(
        watch(&mut bos, &[gone.id, sample.id]).await,
        json!([presence(&gone, false), presence(&sample, false)])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn watching_more_than_fifty_people_watches_the_first_fifty(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;
    let many: Vec<Uuid> = (0..60).map(|_| Uuid::now_v7()).collect();

    let people = watch(&mut socket, &many).await;

    let watched: Vec<Uuid> = people
        .as_array()
        .unwrap()
        .iter()
        .map(|person| person["userId"].as_str().unwrap().parse().unwrap())
        .collect();
    assert_eq!(watched, many[..50]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_and_malformed_client_messages_are_ignored(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;

    for text in [
        "not json".to_owned(),
        json!({"type": "typing.begin", "data": {}}).to_string(),
        json!({"type": "presence.watch", "data": {"userIds": ["someone"]}}).to_string(),
        json!({"type": "typing.start", "data": {"conversationId": Uuid::now_v7()}}).to_string(),
        json!({"type": "presence.set"}).to_string(),
        json!([1, 2, 3]).to_string(),
    ] {
        socket.send_text(text).await;
    }
    socket.assert_quiet(QUIET).await;

    // Still open, and still listening.
    assert_eq!(
        watch(&mut socket, &[owner.id]).await,
        json!([presence(&owner, false)])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn client_messages_over_the_rate_are_dropped_and_a_flood_closes_with_1008(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;

    // A burst of 30: the first 20 go through, and the rest are dropped (but for one or two
    // earned back, at one a second, if sending them is slow).
    for _ in 0..30 {
        send(
            &mut socket,
            json!({"type": "presence.watch", "data": {"userIds": []}}),
        )
        .await;
    }
    let mut answered = 0;
    while let Some(Read::Message(message)) = socket.read_within(QUIET).await {
        assert_eq!(message["type"], "presence", "{message}");
        answered += 1;
    }
    assert!((20..=22).contains(&answered), "{answered} answered");

    // Up to 120 in a minute only drop; the 121st closes the socket.
    for _ in 30..120 {
        socket.send_text("{}".to_owned()).await;
    }
    socket.assert_quiet(Duration::from_millis(200)).await;
    socket.send_text("{}".to_owned()).await;

    assert_eq!(socket.close_code().await, Some(1008));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn released_apps_that_send_nothing_hear_nothing_new(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&ada, &direct, "Hi").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;

    // Bo's app watches nobody: Ada becoming active tells it nothing.
    in_use(&mut adas, true).await;
    bos.assert_quiet(QUIET).await;
    // It does hear typing in its conversations, a type it doesn't know and skips.
    typing_start(&mut adas, &direct).await;
    match bos.read().await {
        Read::Message(message) => assert_eq!(message["type"], "typing.started"),
        other => panic!("expected typing.started, got {other:?}"),
    }
}
