//! Chat over the realtime stream, on real sockets: `message.created`, `conversation.updated` and
//! `conversation.membership.changed`, and who receives them (members only, decided when each
//! event is delivered or replayed, and a message only to those who were there when it was sent).
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::chat::conversation_uri;
use common::groups::{Person, code};
use common::realtime::{TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;

/// Long enough for the dispatcher to have delivered anything it was going to.
const QUIET: Duration = Duration::from_millis(500);

fn leave(person: &Person, conversation: &Value) -> common::accounts::Call {
    person.delete(&conversation_uri(
        conversation,
        &format!("/members/{}", person.id),
    ))
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn messages_reach_every_member_with_the_message_and_nobody_else(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut adas_phone = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut owners = server.ready(&owner).await;

    let message = app.say(&ada, &chat, "Coffee?").await;

    let expected = json!({"conversationId": chat["id"], "message": message});
    assert_eq!(bos.event("message.created").await, expected);
    assert_eq!(adas.event("message.created").await, expected);
    assert_eq!(adas_phone.event("message.created").await, expected);
    owners.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn starting_a_group_tells_everyone_in_it(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;

    let group = app.group_chat(&ada, &[&bo], Some("Crew")).await;

    assert_eq!(
        adas.event("conversation.membership.changed").await,
        json!({"conversationId": group["id"], "role": "admin"})
    );
    assert_eq!(
        bos.event("conversation.membership.changed").await,
        json!({"conversationId": group["id"], "role": "member"})
    );
    // A one-to-one tells nobody until its first message.
    let direct = app.direct(&ada, &bo).await;
    bos.assert_quiet(QUIET).await;
    app.say(&ada, &direct, "Hi").await;
    assert_eq!(
        bos.event("message.created").await["conversationId"],
        direct["id"]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn renaming_and_changing_people_tell_the_members_and_the_person(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;
    let updated = json!({"conversationId": group["id"]});

    app.send(ada.patch(&conversation_uri(&group, ""), json!({"name": "Crew"})))
        .await;
    assert_eq!(bos.event("conversation.updated").await, updated);
    cys.assert_quiet(QUIET).await;

    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;
    assert_eq!(
        cys.event("conversation.membership.changed").await,
        json!({"conversationId": group["id"], "role": "member"})
    );
    assert_eq!(cys.event("conversation.updated").await, updated);
    assert_eq!(bos.event("conversation.updated").await, updated);

    app.send(ada.patch(
        &conversation_uri(&group, &format!("/members/{}", cy.id)),
        json!({"role": "admin"}),
    ))
    .await;
    assert_eq!(
        cys.event("conversation.membership.changed").await,
        json!({"conversationId": group["id"], "role": "admin"})
    );
    assert_eq!(cys.event("conversation.updated").await, updated);
    assert_eq!(bos.event("conversation.updated").await, updated);

    let (status, _) = code(
        app.send(ada.delete(&conversation_uri(&group, &format!("/members/{}", cy.id))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        cys.event("conversation.membership.changed").await,
        json!({"conversationId": group["id"], "role": null})
    );
    assert_eq!(bos.event("conversation.updated").await, updated);
    cys.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn joining_starts_delivery_and_leaving_or_removal_stops_it_at_once(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;

    app.say(&ada, &group, "Before Cy").await;
    assert_eq!(
        bos.event("message.created").await["message"]["body"],
        "Before Cy"
    );
    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;
    cys.event("conversation.membership.changed").await;
    cys.event("conversation.updated").await;
    app.say(&ada, &group, "With Cy").await;
    assert_eq!(
        cys.event("message.created").await["message"]["body"],
        "With Cy"
    );
    bos.event("conversation.updated").await;
    assert_eq!(
        bos.event("message.created").await["message"]["body"],
        "With Cy"
    );

    app.send(leave(&cy, &group)).await;
    assert_eq!(
        cys.event("conversation.membership.changed").await["role"],
        Value::Null
    );
    app.send(ada.delete(&conversation_uri(&group, &format!("/members/{}", bo.id))))
        .await;
    app.say(&ada, &group, "After they went").await;
    cys.assert_quiet(QUIET).await;
    // Bo hears Cy leave, then that he was removed, and nothing after.
    assert_eq!(
        bos.event("conversation.updated").await["conversationId"],
        group["id"]
    );
    assert_eq!(
        bos.event("conversation.membership.changed").await["role"],
        Value::Null
    );
    bos.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replay_never_gives_a_newcomer_what_was_said_before_they_joined(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&cy).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    app.say(&ada, &group, "Before Cy").await;
    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;
    app.say(&ada, &group, "Welcome, Cy").await;
    server.caught_up().await;

    let mut socket = server.connect_after(&cy, Some(&cursor)).await;
    let mut replayed = Vec::new();
    loop {
        let message = match socket.read().await {
            common::realtime::Read::Message(message) => message,
            other => panic!("expected messages, got {other:?}"),
        };
        if message["type"] == "ready" {
            break;
        }
        replayed.push(message);
    }
    let kinds: Vec<&str> = replayed
        .iter()
        .map(|m| m["type"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        [
            "conversation.membership.changed",
            "conversation.updated",
            "message.created"
        ]
    );
    assert_eq!(replayed[2]["data"]["message"]["body"], "Welcome, Cy");

    // And someone who has left gets nothing of it replayed.
    let mut socket = server.connect(&bo).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;
    app.say(&ada, &group, "Still there, Bo?").await;
    app.send(leave(&bo, &group)).await;
    app.say(&ada, &group, "Bo's gone").await;
    server.caught_up().await;
    let mut socket = server.connect_after(&bo, Some(&cursor)).await;
    assert_eq!(
        socket.expect("conversation.membership.changed").await["data"]["role"],
        Value::Null
    );
    socket.expect("ready").await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replay_never_gives_a_newcomer_changes_from_before_they_joined(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&cy).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    app.send(ada.patch(&conversation_uri(&group, ""), json!({"name": "Before Cy"})))
        .await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;
    server.caught_up().await;

    // Cy hears that he was added, and the change his adding made; not the rename before it.
    let mut socket = server.connect_after(&cy, Some(&cursor)).await;
    assert_eq!(
        socket.expect("conversation.membership.changed").await["data"]["role"],
        "member"
    );
    socket.expect("conversation.updated").await;
    socket.expect("ready").await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deactivated_member_receives_nothing(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo, &cy], None).await;
    let server = TestServer::start(&app).await;
    let mut bos = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;

    app.deactivate(&bo).await;
    app.say(&ada, &group, "Hello").await;

    assert_eq!(
        cys.event("message.created").await["message"]["body"],
        "Hello"
    );
    bos.assert_quiet(QUIET).await;
}
