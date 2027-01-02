//! Chat message actions over the realtime stream, on real sockets (Bellatrix part 4):
//! `message.updated`, `message.deleted` and `message.reactions.changed` reach the members whose
//! history includes the message and nobody else, live and replayed; `message.own_reaction.changed`
//! reaches only the reactor's devices, while they're a member; a reply's quote comes as
//! `unavailable` to those who joined after the quoted message; events about a message deleted
//! before delivery aren't sent; and changes merge when replayed.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::chat::conversation_uri;
use common::groups::{Person, answer};
use common::realtime::{Read, Socket, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Long enough for the dispatcher to have delivered anything it was going to.
const QUIET: Duration = Duration::from_millis(500);

fn message_uri(conversation: &Value, message: &Value, rest: &str) -> String {
    conversation_uri(
        conversation,
        &format!("/messages/{}{rest}", message["id"].as_str().expect("an id")),
    )
}

async fn ok(app: &TestApp, call: Call) -> Value {
    let (status, body) = answer(app.send(call).await).await;
    assert!(status.is_success(), "{status}: {body}");
    body
}

fn edit(by: &Person, conversation: &Value, message: &Value, body: &str) -> Call {
    by.patch(
        &message_uri(conversation, message, ""),
        json!({"body": body}),
    )
}

fn delete(by: &Person, conversation: &Value, message: &Value) -> Call {
    by.delete(&message_uri(conversation, message, ""))
}

fn react(by: &Person, conversation: &Value, message: &Value, reaction: &str) -> Call {
    by.put(
        &message_uri(conversation, message, "/reaction"),
        json!({"type": reaction}),
    )
}

fn unreact(by: &Person, conversation: &Value, message: &Value) -> Call {
    by.delete(&message_uri(conversation, message, "/reaction"))
}

async fn add_members(app: &TestApp, by: &Person, conversation: &Value, people: &[&Person]) {
    let ids: Vec<Uuid> = people.iter().map(|person| person.id).collect();
    let response = app
        .send(
            by.post(&conversation_uri(conversation, "/members"))
                .json(json!({"userIds": ids})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

fn leave(person: &Person, conversation: &Value) -> Call {
    person.delete(&conversation_uri(
        conversation,
        &format!("/members/{}", person.id),
    ))
}

/// A cursor for `person` at the stream's head, taken from a socket that's then closed.
async fn cursor_now(server: &TestServer, person: &Person) -> String {
    let mut socket = server.connect(person).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;
    cursor
}

/// What `person` is replayed after `cursor`, up to `ready`: each message's type and data.
async fn replayed(server: &TestServer, person: &Person, cursor: &str) -> Vec<(String, Value)> {
    let mut socket = server.connect_after(person, Some(cursor)).await;
    let mut messages = Vec::new();
    loop {
        match socket.read().await {
            Read::Message(message) if message["type"] == "ready" => return messages,
            Read::Message(message) => messages.push((
                message["type"].as_str().unwrap().to_owned(),
                message["data"].clone(),
            )),
            other => panic!("expected messages, got {other:?}"),
        }
    }
}

fn of_type<'a>(messages: &'a [(String, Value)], kind: &str) -> Vec<&'a Value> {
    messages
        .iter()
        .filter(|(type_, _)| type_ == kind)
        .map(|(_, data)| data)
        .collect()
}

fn counts(pairs: &[(&str, i64)]) -> Value {
    let mut counts = json!({"like": 0, "love": 0, "celebrate": 0, "thanks": 0, "insightful": 0,
                            "funny": 0, "sad": 0});
    for (reaction, count) in pairs {
        counts[*reaction] = json!(count);
    }
    counts
}

async fn all_quiet(sockets: &mut [&mut Socket]) {
    for socket in sockets {
        socket.assert_quiet(QUIET).await;
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changes_reach_the_members_whose_history_includes_the_message(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let early = app.say(&ada, &chat, "Before Cy").await;
    add_members(&app, &ada, &chat, &[&cy]).await;
    let late = app.say(&ada, &chat, "After Cy").await;
    let server = TestServer::start(&app).await;
    server.caught_up().await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut bos_phone = server.ready(&bo).await;
    let mut cys = server.ready(&cy).await;
    let mut owners = server.ready(&owner).await;

    // An edit: the body, its excerpt and when, the same for everyone.
    let edited = ok(&app, edit(&ada, &chat, &early, "Before **Cy** arrived")).await;
    let expected = json!({
        "conversationId": chat["id"], "messageId": early["id"], "body": "Before **Cy** arrived",
        "excerpt": "Before Cy arrived", "editedAt": edited["editedAt"],
    });
    for socket in [&mut adas, &mut bos, &mut bos_phone] {
        assert_eq!(socket.event("message.updated").await, expected);
    }
    // Reactions: the counts to the conversation, and Bo's own to Bo's devices.
    ok(&app, react(&bo, &chat, &early, "like")).await;
    let expected = json!({
        "conversationId": chat["id"], "messageId": early["id"], "counts": counts(&[("like", 1)]),
        "total": 1,
    });
    assert_eq!(adas.event("message.reactions.changed").await, expected);
    let own = json!({"conversationId": chat["id"], "messageId": early["id"], "reaction": "like"});
    for socket in [&mut bos, &mut bos_phone] {
        assert_eq!(socket.event("message.reactions.changed").await, expected);
        assert_eq!(socket.event("message.own_reaction.changed").await, own);
    }
    // A deletion.
    ok(&app, delete(&ada, &chat, &early)).await;
    for socket in [&mut adas, &mut bos, &mut bos_phone] {
        let deleted = socket.event("message.deleted").await;
        assert_eq!(deleted["messageId"], early["id"]);
        assert_eq!(deleted["removedByModerator"], false);
    }
    // Cy joined after that message, and the owner isn't in the conversation: nothing.
    all_quiet(&mut [&mut cys, &mut owners]).await;

    // A message Cy can see: Cy hears everything about it too, and only Cy their own reaction.
    ok(&app, edit(&ada, &chat, &late, "After Cy, edited")).await;
    for socket in [&mut adas, &mut bos, &mut bos_phone, &mut cys] {
        assert_eq!(
            socket.event("message.updated").await["messageId"],
            late["id"]
        );
    }
    ok(&app, react(&cy, &chat, &late, "love")).await;
    for socket in [&mut adas, &mut bos, &mut bos_phone, &mut cys] {
        let changed = socket.event("message.reactions.changed").await;
        assert_eq!(changed["counts"], counts(&[("love", 1)]));
    }
    assert_eq!(
        cys.event("message.own_reaction.changed").await["reaction"],
        "love"
    );
    ok(&app, unreact(&cy, &chat, &late)).await;
    for socket in [&mut adas, &mut bos, &mut bos_phone, &mut cys] {
        assert_eq!(socket.event("message.reactions.changed").await["total"], 0);
    }
    assert_eq!(
        cys.event("message.own_reaction.changed").await["reaction"],
        Value::Null
    );
    all_quiet(&mut [&mut owners, &mut adas, &mut bos, &mut bos_phone, &mut cys]).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reply_comes_without_its_quote_to_those_who_joined_after_it(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let quoted = app.say(&ada, &chat, "Before Cy").await;
    add_members(&app, &ada, &chat, &[&cy]).await;
    let recent = app.say(&ada, &chat, "After Cy").await;
    let server = TestServer::start(&app).await;
    server.caught_up().await;
    let cys_cursor = cursor_now(&server, &cy).await;
    let mut adas = server.ready(&ada).await;
    let mut cys = server.ready(&cy).await;

    let answered = ok(
        &app,
        bo.post(&conversation_uri(&chat, "/messages"))
            .json(json!({"body": "Agreed", "replyToId": quoted["id"]})),
    )
    .await;

    // Ada sees the quote, as Bo's answer did; nobody's own reaction rides along.
    let for_ada = adas.event("message.created").await;
    assert_eq!(for_ada["message"], answered);
    assert_eq!(for_ada["message"]["replyTo"]["id"], quoted["id"]);
    assert_eq!(
        for_ada["message"]["reactions"]["viewerReaction"],
        Value::Null
    );
    // Cy, in the same batch, gets the reply with nothing about the message it quotes.
    let for_cy = cys.event("message.created").await;
    assert_eq!(for_cy["message"]["id"], answered["id"]);
    assert_eq!(for_cy["message"]["body"], "Agreed");
    assert_eq!(
        for_cy["message"]["replyTo"],
        json!({"state": "unavailable", "id": null, "author": null, "excerpt": null,
               "attachmentCount": 0})
    );
    assert!(!for_cy.to_string().contains(quoted["id"].as_str().unwrap()));
    // Replayed, the same.
    let replay = replayed(&server, &cy, &cys_cursor).await;
    let created = of_type(&replay, "message.created");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0]["message"]["replyTo"]["state"], "unavailable");
    // A reply to a message everyone sees: the quote for everyone.
    let answered = ok(
        &app,
        bo.post(&conversation_uri(&chat, "/messages"))
            .json(json!({"body": "Welcome", "replyToId": recent["id"]})),
    )
    .await;
    assert_eq!(adas.event("message.created").await["message"], answered);
    assert_eq!(cys.event("message.created").await["message"], answered);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nothing_about_a_message_deleted_before_delivery_is_sent_but_its_deletion(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    server.caught_up().await;
    let bos_cursor = cursor_now(&server, &bo).await;

    let message = app.say(&ada, &chat, "Secret").await;
    ok(&app, edit(&ada, &chat, &message, "Secret, edited")).await;
    ok(&app, react(&bo, &chat, &message, "like")).await;
    ok(&app, delete(&ada, &chat, &message)).await;
    server.caught_up().await;

    let replay = replayed(&server, &bo, &bos_cursor).await;
    let types: Vec<&str> = replay.iter().map(|(kind, _)| kind.as_str()).collect();
    assert_eq!(types, ["message.created", "message.deleted"], "{replay:?}");
    // The message comes as its tombstone, and nothing of what it said anywhere.
    assert_eq!(replay[0].1["message"]["body"], "");
    assert!(replay[0].1["message"]["deletedAt"].is_string());
    assert!(!format!("{replay:?}").contains("Secret"));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replayed_changes_merge_to_the_state_at_delivery(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let message = app.say(&ada, &chat, "Draft").await;
    let other = app.say(&ada, &chat, "Other").await;
    let server = TestServer::start(&app).await;
    server.caught_up().await;
    let bos_cursor = cursor_now(&server, &bo).await;

    for body in ["Draft 2", "Draft 3", "Final"] {
        ok(&app, edit(&ada, &chat, &message, body)).await;
    }
    ok(&app, react(&bo, &chat, &message, "like")).await;
    ok(&app, react(&cy, &chat, &message, "sad")).await;
    ok(&app, react(&bo, &chat, &message, "love")).await;
    ok(&app, react(&bo, &chat, &other, "funny")).await;
    server.caught_up().await;

    let replay = replayed(&server, &bo, &bos_cursor).await;
    let updated = of_type(&replay, "message.updated");
    assert_eq!(updated.len(), 1, "{replay:?}");
    assert_eq!(updated[0]["body"], "Final");
    let reactions = of_type(&replay, "message.reactions.changed");
    assert_eq!(reactions.len(), 2, "one per message: {replay:?}");
    assert_eq!(reactions[0]["messageId"], message["id"]);
    assert_eq!(reactions[0]["counts"], counts(&[("love", 1), ("sad", 1)]));
    let own = of_type(&replay, "message.own_reaction.changed");
    assert_eq!(own.len(), 2, "one per message: {replay:?}");
    assert_eq!(
        (own[0]["messageId"].clone(), own[0]["reaction"].clone()),
        (message["id"].clone(), json!("love"))
    );
    assert_eq!(own[1]["reaction"], "funny");
    // Cy's own reaction isn't Bo's business.
    assert!(own.iter().all(|data| data["reaction"] != "sad"));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn own_reactions_stop_when_the_reactor_leaves_and_never_cross_a_return(db: PgPool) {
    let app = app_with(db, test_limits());
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let message = app.say(&ada, &chat, "Hello").await;
    let server = TestServer::start(&app).await;
    server.caught_up().await;
    let cys_cursor = cursor_now(&server, &cy).await;

    // Cy reacts, then leaves before it's delivered, then comes back.
    ok(&app, react(&cy, &chat, &message, "like")).await;
    ok(&app, leave(&cy, &chat)).await;
    add_members(&app, &ada, &chat, &[&cy]).await;
    server.caught_up().await;

    let replay = replayed(&server, &cy, &cys_cursor).await;
    assert!(
        of_type(&replay, "message.own_reaction.changed").is_empty(),
        "{replay:?}"
    );
    assert!(
        of_type(&replay, "message.reactions.changed").is_empty(),
        "{replay:?}"
    );
    // Live, after leaving: nothing.
    let mut cys = server.ready(&cy).await;
    ok(&app, leave(&cy, &chat)).await;
    cys.event("conversation.membership.changed").await;
    ok(&app, react(&bo, &chat, &message, "love")).await;
    cys.assert_quiet(QUIET).await;
}
