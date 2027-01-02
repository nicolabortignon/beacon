//! Sharing a group chat's history (Bellatrix part 7) over the realtime stream, on real sockets:
//! nothing from before someone was added reaches them live or replayed, shared or not, not even a
//! message numbered before they joined but delivered after; what happens to shared messages after
//! they've joined does; and adding people tells the newcomers and the members as before.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::chat::{bodies, conversation_uri};
use common::groups::{Person, answer, id_of};
use common::realtime::{Read, Socket, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Long enough for the dispatcher to have delivered anything it was going to.
const QUIET: Duration = Duration::from_millis(500);

/// Adds `person` to `conversation` as `by`, sharing the history or not.
async fn add(
    app: &common::accounts::TestApp,
    by: &Person,
    conversation: &Value,
    person: &Person,
    share: bool,
) {
    let (status, body) = answer(
        app.send(
            by.post(&conversation_uri(conversation, "/members"))
                .json(json!({"userIds": [person.id], "shareHistory": share})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

/// A resume position for `person` from now: connects, reads `ready`, and closes.
async fn position(server: &TestServer, person: &Person) -> String {
    let mut socket = server.connect(person).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;
    cursor
}

/// Everything replayed to `socket` before `ready`.
async fn replayed(socket: &mut Socket) -> Vec<Value> {
    let mut replayed = Vec::new();
    loop {
        let message = match socket.read().await {
            Read::Message(message) => message,
            other => panic!("expected messages, got {other:?}"),
        };
        if message["type"] == "ready" {
            return replayed;
        }
        replayed.push(message);
    }
}

fn kinds(messages: &[Value]) -> Vec<&str> {
    messages
        .iter()
        .map(|message| message["type"].as_str().unwrap())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn shared_history_is_never_sent_live_nor_replayed(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let cursor = position(&server, &cy).await;
    let mut cys = server.ready(&cy).await;
    let mut bos = server.ready(&bo).await;
    app.say(&ada, &group, "Before Cy").await;
    app.say(&bo, &group, "Still before Cy").await;
    bos.event("message.created").await;
    bos.event("message.created").await;

    add(&app, &ada, &group, &cy, true).await;

    // Told they were added, and that the conversation changed; then only what's said after.
    let updated = json!({"conversationId": group["id"]});
    assert_eq!(
        cys.event("conversation.membership.changed").await,
        json!({"conversationId": group["id"], "role": "member"})
    );
    assert_eq!(cys.event("conversation.updated").await, updated);
    assert_eq!(bos.event("conversation.updated").await, updated);
    cys.assert_quiet(QUIET).await;
    app.say(&bo, &group, "Welcome, Cy").await;
    assert_eq!(
        cys.event("message.created").await["message"]["body"],
        "Welcome, Cy"
    );
    cys.assert_quiet(QUIET).await;
    // The history is theirs to page through.
    assert_eq!(
        bodies(&app.messages(&cy, &group).await),
        ["Before Cy", "Still before Cy", "Welcome, Cy"]
    );

    // Replayed from before they were added: the same.
    server.caught_up().await;
    let mut socket = server.connect_after(&cy, Some(&cursor)).await;
    let replayed = replayed(&mut socket).await;
    assert_eq!(
        kinds(&replayed),
        [
            "conversation.membership.changed",
            "conversation.updated",
            "message.created"
        ]
    );
    assert_eq!(replayed[2]["data"]["message"]["body"], "Welcome, Cy");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_message_numbered_before_someone_joined_is_never_delivered_to_them(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let cursor = position(&server, &cy).await;
    let bos_cursor = position(&server, &bo).await;

    let raced = app.say(&ada, &group, "In the instant").await;
    add(&app, &ada, &group, &cy, true).await;
    // The race: Cy's addition began before the message was sent, and took the conversation's
    // lock after it was numbered. Cy joined at its number, yet their joining is older than it, and
    // their history (shared) includes it.
    let joined_seq: i64 = sqlx::query_scalar(
        "update conversation_members \
         set joined_at = (select created_at - interval '1 second' from chat_messages \
                          where id = $3) \
         where conversation_id = $1 and user_id = $2 returning joined_seq",
    )
    .bind(id_of(&group))
    .bind(cy.id)
    .bind(id_of(&raced))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(joined_seq, 1);
    assert_eq!(
        bodies(&app.messages(&cy, &group).await),
        ["In the instant"],
        "theirs to page through"
    );
    server.caught_up().await;

    // Not delivered to them, though everything else about it would let it through.
    let mut socket = server.connect_after(&cy, Some(&cursor)).await;
    assert_eq!(
        kinds(&replayed(&mut socket).await),
        ["conversation.membership.changed", "conversation.updated"]
    );
    let mut bos = server.connect_after(&bo, Some(&bos_cursor)).await;
    assert_eq!(
        kinds(&replayed(&mut bos).await),
        ["message.created", "conversation.updated"]
    );
    app.say(&bo, &group, "After").await;
    assert_eq!(
        socket.event("message.created").await["message"]["body"],
        "After"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_message_numbered_after_someone_joined_reaches_them_whenever_its_send_began(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&ada, &group, "Before Cy").await;
    let server = TestServer::start(&app).await;
    let cursor = position(&server, &cy).await;

    add(&app, &ada, &group, &cy, false).await;
    let raced = app.say(&bo, &group, "In the instant").await;
    // The race the other way: the send began before Cy's addition, but took the conversation's
    // lock after it, so it's numbered after Cy joined, and its event is older than their joining.
    sqlx::query(
        "update conversation_members \
         set joined_at = (select created_at + interval '1 second' from chat_messages \
                          where id = $3) \
         where conversation_id = $1 and user_id = $2",
    )
    .bind(id_of(&group))
    .bind(cy.id)
    .bind(id_of(&raced))
    .execute(&app.db)
    .await
    .unwrap();
    assert_eq!(
        bodies(&app.messages(&cy, &group).await),
        ["In the instant"],
        "theirs to read, and unread"
    );
    server.caught_up().await;

    // Its number decides: it's delivered, replayed as live.
    let mut socket = server.connect_after(&cy, Some(&cursor)).await;
    let replayed = replayed(&mut socket).await;
    let created: Vec<&Value> = replayed
        .iter()
        .filter(|message| message["type"] == "message.created")
        .collect();
    assert_eq!(created.len(), 1, "{replayed:?}");
    assert_eq!(created[0]["data"]["message"]["id"], raced["id"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_shared_message_removed_after_they_joined_reaches_them_as_deleted(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let rude = app.say(&bo, &group, "Something rude").await;
    add(&app, &ada, &group, &cy, true).await;
    add(&app, &ada, &group, &dee, false).await;
    let (status, body) = answer(
        app.send(
            cy.post(&conversation_uri(
                &group,
                &format!("/messages/{}/report", id_of(&rude)),
            ))
            .json(json!({"reason": "spam"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let case: Uuid = sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(&rude))
        .fetch_one(&app.db)
        .await
        .unwrap();
    let server = TestServer::start(&app).await;
    let mut cys = server.ready(&cy).await;
    let mut dees = server.ready(&dee).await;

    let (status, body) = answer(
        app.send(
            owner
                .post(&format!("/api/v1/moderation/cases/{case}/remove"))
                .json(json!({})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // Cy may have it loaded; Dee never saw it.
    let deleted = cys.event("message.deleted").await;
    assert_eq!(deleted["messageId"], rude["id"]);
    assert_eq!(deleted["removedByModerator"], true);
    dees.assert_quiet(QUIET).await;
}
