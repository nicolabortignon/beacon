//! Chat message actions (Bellatrix part 4): reactions and who reacted, replies and their quotes
//! as each reader may see them, editing your own messages for 24 hours, and deleting them at any
//! time (erased to a tombstone, with their reactions and attachments). Who may do each (members
//! whose history includes the message; only its author edits and deletes, nobody else, whatever
//! their role), idempotent sends after an edit or a deletion, the list and unread counts, reports
//! of edited and deleted messages, rate limits, and the queries a page takes.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{HeaderName, StatusCode};
use beacon_server::auth::rate_limit::{self, Limit};
use beacon_server::cleanup;
use common::accounts::{Call, TestApp};
use common::chat::conversation_uri;
use common::groups::{
    Person, answer, code, hold_row, id_of, send_in_background, until_waiting_for_locks,
};
use common::media::{PDF, media_uri, phone_photo};
use common::record_log_levels_with;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// `/api/v1/conversations/{conversation}/messages/{message}` followed by `rest`.
fn message_uri(conversation: &Value, message: &Value, rest: &str) -> String {
    conversation_uri(
        conversation,
        &format!("/messages/{}{rest}", message["id"].as_str().expect("an id")),
    )
}

fn send(by: &Person, conversation: &Value, request: Value) -> Call {
    by.post(&conversation_uri(conversation, "/messages"))
        .json(request)
}

fn with_key(call: Call, key: &str) -> Call {
    call.header(HeaderName::from_static("idempotency-key"), key)
}

/// Sends `request` as `by`, which must answer 201, returning the message.
async fn sent(app: &TestApp, by: &Person, conversation: &Value, request: Value) -> Value {
    let (status, message) = answer(app.send(send(by, conversation, request)).await).await;
    assert_eq!(status, StatusCode::CREATED, "{message}");
    message
}

/// A reply to `quoted` as `by`, which must answer 201.
async fn reply(
    app: &TestApp,
    by: &Person,
    conversation: &Value,
    quoted: &Value,
    body: &str,
) -> Value {
    sent(
        app,
        by,
        conversation,
        json!({"body": body, "replyToId": quoted["id"]}),
    )
    .await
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

fn reactors(by: &Person, conversation: &Value, message: &Value, query: &str) -> Call {
    by.get(&message_uri(
        conversation,
        message,
        &format!("/reactions{query}"),
    ))
}

/// Message `message` as `viewer` finds it on the first page of its conversation.
async fn as_seen_by(
    app: &TestApp,
    viewer: &Person,
    conversation: &Value,
    message: &Value,
) -> Value {
    let page = app.messages(viewer, conversation).await;
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == message["id"])
        .unwrap_or_else(|| panic!("{message} isn't on {page}"))
        .clone()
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

/// Reports `message` as `by`, returning the case.
async fn report(app: &TestApp, by: &Person, conversation: &Value, message: &Value) -> Uuid {
    let (status, report) = answer(
        app.send(
            by.post(&message_uri(conversation, message, "/report"))
                .json(json!({"reason": "harassment"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{report}");
    sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(message))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

/// Reports `message` as `by` and has `moderator` remove it.
async fn removed_by_a_moderator(
    app: &TestApp,
    by: &Person,
    moderator: &Person,
    conversation: &Value,
    message: &Value,
) {
    let case = report(app, by, conversation, message).await;
    let (status, case) = answer(
        app.send(
            moderator
                .post(&format!("/api/v1/moderation/cases/{case}/remove"))
                .json(json!({})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{case}");
}

/// Makes `message` look sent `seconds` ago.
async fn sent_ago(app: &TestApp, message: &Value, seconds: i64) {
    sqlx::query(
        "update chat_messages set created_at = now() - make_interval(secs => $2) where id = $1",
    )
    .bind(id_of(message))
    .bind(seconds as f64)
    .execute(&app.db)
    .await
    .unwrap();
}

fn counts(pairs: &[(&str, i64)]) -> Value {
    let mut counts = json!({"like": 0, "love": 0, "celebrate": 0, "thanks": 0, "insightful": 0,
                            "funny": 0, "sad": 0});
    for (reaction, count) in pairs {
        counts[*reaction] = json!(count);
    }
    counts
}

fn summary(pairs: &[(&str, i64)], mine: Option<&str>) -> Value {
    json!({
        "counts": counts(pairs),
        "total": pairs.iter().map(|(_, count)| count).sum::<i64>(),
        "viewerReaction": mine,
    })
}

/// The rejected fields of a `validation_failed` answer.
fn rejected_fields(body: &Value) -> Vec<String> {
    body["errors"]
        .as_array()
        .unwrap_or_else(|| panic!("errors: {body}"))
        .iter()
        .map(|error| error["field"].as_str().unwrap().to_owned())
        .collect()
}

const HOUR: i64 = 60 * 60;

// Reactions.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_react_one_reaction_each_and_see_the_counts(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let message = app.say(&ada, &chat, "Launch at noon").await;
    assert_eq!(message["reactions"], summary(&[], None));

    let (status, answer_) = answer(app.send(react(&bo, &chat, &message, "like")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer_, summary(&[("like", 1)], Some("like")));
    let (_, answer_) = answer(app.send(react(&cy, &chat, &message, "celebrate")).await).await;
    assert_eq!(
        answer_,
        summary(&[("like", 1), ("celebrate", 1)], Some("celebrate"))
    );
    // Another replaces it; the same again changes nothing.
    let (_, answer_) = answer(app.send(react(&bo, &chat, &message, "love")).await).await;
    assert_eq!(
        answer_,
        summary(&[("love", 1), ("celebrate", 1)], Some("love"))
    );
    let (_, answer_) = answer(app.send(react(&bo, &chat, &message, "love")).await).await;
    assert_eq!(
        answer_,
        summary(&[("love", 1), ("celebrate", 1)], Some("love"))
    );
    // Authors react to their own too.
    let (_, answer_) = answer(app.send(react(&ada, &chat, &message, "love")).await).await;
    assert_eq!(
        answer_,
        summary(&[("love", 2), ("celebrate", 1)], Some("love"))
    );

    // Each reader's page carries their own reaction.
    let seen = as_seen_by(&app, &cy, &chat, &message).await;
    assert_eq!(
        seen["reactions"],
        summary(&[("love", 2), ("celebrate", 1)], Some("celebrate"))
    );
    let seen = as_seen_by(&app, &bo, &chat, &message).await;
    assert_eq!(seen["reactions"]["viewerReaction"], "love");

    let (status, answer_) = answer(app.send(unreact(&bo, &chat, &message)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer_, summary(&[("love", 1), ("celebrate", 1)], None));
    // Taking back none changes nothing.
    let (status, answer_) = answer(app.send(unreact(&bo, &chat, &message)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer_, summary(&[("love", 1), ("celebrate", 1)], None));
    // Not one of the seven.
    let (status, body) = answer(app.send(react(&bo, &chat, &message, "angry")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_reacted_is_listed_newest_first_and_by_type(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let di = app.person("Di Fosse", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy, &di], None).await;
    let message = app.say(&ada, &chat, "Pizza?").await;
    for (person, reaction) in [(&bo, "like"), (&cy, "love"), (&di, "like")] {
        assert_eq!(
            app.send(react(person, &chat, &message, reaction))
                .await
                .status(),
            StatusCode::OK
        );
    }
    // Distinct times, so the order is certain.
    for (n, person) in [&bo, &cy, &di].into_iter().enumerate() {
        sqlx::query(
            "update chat_reactions set created_at = now() - make_interval(mins => $3) \
             where message_id = $1 and user_id = $2",
        )
        .bind(id_of(&message))
        .bind(person.id)
        .bind(10 - n as i32)
        .execute(&app.db)
        .await
        .unwrap();
    }
    let names = |page: &Value| -> Vec<(String, String)> {
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| {
                (
                    item["user"]["displayName"].as_str().unwrap().to_owned(),
                    item["type"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    };

    let (status, page) = answer(app.send(reactors(&ada, &chat, &message, "")).await).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(
        names(&page),
        [
            ("Di Fosse".into(), "like".into()),
            ("Cy Twombly".into(), "love".into()),
            ("Bo Diddley".into(), "like".into()),
        ]
    );
    let (_, page) = answer(
        app.send(reactors(&ada, &chat, &message, "?type=like"))
            .await,
    )
    .await;
    assert_eq!(
        names(&page),
        [
            ("Di Fosse".into(), "like".into()),
            ("Bo Diddley".into(), "like".into()),
        ]
    );
    let (_, first) = answer(app.send(reactors(&ada, &chat, &message, "?limit=2")).await).await;
    assert_eq!(first["items"].as_array().unwrap().len(), 2);
    let cursor = first["nextCursor"].as_str().unwrap();
    let (_, rest) = answer(
        app.send(reactors(
            &ada,
            &chat,
            &message,
            &format!("?cursor={cursor}"),
        ))
        .await,
    )
    .await;
    assert_eq!(names(&rest), [("Bo Diddley".into(), "like".into())]);
    assert_eq!(rest["nextCursor"], Value::Null);
    let (status, body) = answer(
        app.send(reactors(&ada, &chat, &message, "?type=angry"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    // People who leave stay listed, under their names.
    assert_eq!(
        app.send(leave(&cy, &chat)).await.status(),
        StatusCode::NO_CONTENT
    );
    let (_, page) = answer(app.send(reactors(&ada, &chat, &message, "")).await).await;
    assert_eq!(page["items"].as_array().unwrap().len(), 3);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reacting_needs_sending_and_a_message_that_stays(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    let message = app.say(&bo, &direct, "Bye for now").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let rude = app.say(&bo, &group, "Rude").await;
    let gone = app.say(&bo, &group, "Oops").await;
    assert_eq!(
        app.send(react(&ada, &group, &gone, "like")).await.status(),
        StatusCode::OK
    );
    // Deleted by its author, or removed by a moderator.
    assert_eq!(
        app.send(delete(&bo, &group, &gone)).await.status(),
        StatusCode::NO_CONTENT
    );
    removed_by_a_moderator(&app, &ada, &owner, &group, &rude).await;

    // A one-to-one with someone deactivated: no reactions, no taking one back.
    app.deactivate(&bo).await;
    for call in [
        react(&ada, &direct, &message, "like"),
        unreact(&ada, &direct, &message),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
    for message in [&gone, &rude] {
        let (status, body) = answer(app.send(react(&ada, &group, message, "like")).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        assert_eq!(body["detail"], "This message was deleted.");
        // Who reacted: nobody shows on a tombstone.
        let (status, page) = answer(app.send(reactors(&ada, &group, message, "")).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(page, json!({"items": [], "nextCursor": null}));
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reactions_are_limited_with_posts_reactions(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let message = app.say(&ada, &chat, "Hi").await;
    let attempt = [(Limit::React, rate_limit::user_key(bo.id))];
    while app.state.rate_limiter().check(&attempt).is_ok() {}

    for call in [
        react(&bo, &chat, &message, "like"),
        unreact(&bo, &chat, &message),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
        );
    }
    let seen = as_seen_by(&app, &ada, &chat, &message).await;
    assert_eq!(seen["reactions"], summary(&[], None), "nothing changed");
}

// Replies.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reply_quotes_its_message_as_each_reader_may_see_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let quoted = sent(
        &app,
        &ada,
        &chat,
        json!({"body": "**Lunch** at 12:30, @[Bo Diddley](user:00000000-0000-0000-0000-000000000000)?",
               "attachments": [{"id": notes["id"]}]}),
    )
    .await;
    add_members(&app, &ada, &chat, &[&cy]).await;

    let answered = reply(&app, &bo, &chat, &quoted, "Sounds good").await;
    let visible = json!({
        "state": "visible",
        "id": quoted["id"],
        "author": quoted["author"],
        "excerpt": "Lunch at 12:30, @Bo Diddley?",
        "attachmentCount": 1,
    });
    assert_eq!(answered["replyTo"], visible);
    assert_eq!(answered["body"], "Sounds good");
    assert_eq!(
        as_seen_by(&app, &ada, &chat, &answered).await["replyTo"],
        visible
    );
    // Cy joined after the quoted message: nothing about it, not even its ID. The reply shows.
    let for_cy = as_seen_by(&app, &cy, &chat, &answered).await;
    assert_eq!(
        for_cy["replyTo"],
        json!({"state": "unavailable", "id": null, "author": null, "excerpt": null,
               "attachmentCount": 0})
    );
    assert_eq!(for_cy["body"], "Sounds good");

    // It follows edits...
    let (status, _) = answer(app.send(edit(&ada, &chat, &quoted, "Lunch at 13:00")).await).await;
    assert_eq!(status, StatusCode::OK);
    let seen = as_seen_by(&app, &bo, &chat, &answered).await;
    assert_eq!(seen["replyTo"]["excerpt"], "Lunch at 13:00");
    // ...and deletions: its ID and author, nothing of what it said.
    assert_eq!(
        app.send(delete(&ada, &chat, &quoted)).await.status(),
        StatusCode::NO_CONTENT
    );
    let deleted = json!({
        "state": "deleted",
        "id": quoted["id"],
        "author": quoted["author"],
        "excerpt": null,
        "attachmentCount": 0,
    });
    assert_eq!(
        as_seen_by(&app, &bo, &chat, &answered).await["replyTo"],
        deleted
    );
    assert_eq!(
        as_seen_by(&app, &cy, &chat, &answered).await["replyTo"]["state"],
        "unavailable"
    );

    // A moderator's removal shows the same.
    let other = app.say(&ada, &chat, "Something rude").await;
    let answered = reply(&app, &cy, &chat, &other, "Steady on").await;
    removed_by_a_moderator(&app, &bo, &owner, &chat, &other).await;
    let seen = as_seen_by(&app, &cy, &chat, &answered).await;
    assert_eq!(seen["replyTo"]["state"], "deleted");
    assert_eq!(seen["replyTo"]["excerpt"], Value::Null);

    // A reply to a reply quotes only the message it answers.
    let first = app.say(&ada, &chat, "One").await;
    let second = reply(&app, &bo, &chat, &first, "Two").await;
    let third = reply(&app, &cy, &chat, &second, "Three").await;
    assert_eq!(third["replyTo"]["id"], second["id"]);
    assert_eq!(third["replyTo"]["excerpt"], "Two");
    // A deleted reply shows no quote: it's a tombstone.
    assert_eq!(
        app.send(delete(&cy, &chat, &third)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        as_seen_by(&app, &ada, &chat, &third).await["replyTo"],
        Value::Null
    );
    // A quote of a message with no text.
    let photo = app.upload(&ada, "p.jpg", &phone_photo(32, 24, 1)).await;
    let bare = sent(
        &app,
        &ada,
        &chat,
        json!({"body": "", "attachments": [{"id": photo["id"]}]}),
    )
    .await;
    let answered = reply(&app, &bo, &chat, &bare, "Nice photo").await;
    assert_eq!(answered["replyTo"]["excerpt"], Value::Null);
    assert_eq!(answered["replyTo"]["attachmentCount"], 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reply_quotes_only_a_visible_message_of_its_conversation_that_stays(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let elsewhere = app.group_chat(&ada, &[&bo, &cy], None).await;
    let before_cy = app.say(&ada, &chat, "Before Cy").await;
    let deleted_before_cy = app.say(&ada, &chat, "Deleted before Cy").await;
    assert_eq!(
        app.send(delete(&ada, &chat, &deleted_before_cy))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    add_members(&app, &ada, &chat, &[&cy]).await;
    let other_conversation = app.say(&ada, &elsewhere, "Over here").await;
    let gone = app.say(&ada, &chat, "Soon gone").await;
    assert_eq!(
        app.send(delete(&ada, &chat, &gone)).await.status(),
        StatusCode::NO_CONTENT
    );

    let refused = [
        (
            &cy,
            json!(before_cy["id"]),
            "Choose a message of this conversation.",
        ),
        (
            &bo,
            json!(other_conversation["id"]),
            "Choose a message of this conversation.",
        ),
        (
            &bo,
            json!(Uuid::now_v7()),
            "Choose a message of this conversation.",
        ),
        (&bo, json!(gone["id"]), "This message was deleted."),
        // Nothing about a deleted message outside the sender's history either.
        (
            &cy,
            json!(deleted_before_cy["id"]),
            "Choose a message of this conversation.",
        ),
    ];
    for (by, quoted, why) in refused {
        let (status, body) = answer(
            app.send(send(by, &chat, json!({"body": "Re", "replyToId": quoted})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["errors"][0]["field"], "replyToId", "{body}");
        assert_eq!(body["errors"][0]["message"], why, "{body}");
    }
    // Not a UUID, or null: the body's shape is wrong.
    for quoted in [json!("nope"), Value::Null] {
        let (status, body) = answer(
            app.send(send(&bo, &chat, json!({"body": "Re", "replyToId": quoted})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }
    // With other faults, in one answer.
    let (status, body) = answer(
        app.send(send(
            &bo,
            &chat,
            json!({"body": "", "replyToId": gone["id"]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(rejected_fields(&body), ["body", "replyToId"]);
    let count: i64 =
        sqlx::query_scalar("select count(*) from chat_messages where reply_to_id is not null")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(count, 0, "nothing was sent");
}

// Editing.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn authors_edit_their_messages_for_24_hours(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let message = app.say(&ada, &chat, "Lunch at 12:30").await;
    let later = app.say(&bo, &chat, "OK").await;
    let before = app.conversation(&bo, &chat).await;

    let (status, edited) = answer(
        app.send(edit(&ada, &chat, &message, "  Lunch at **13:00**\r\n"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["body"], "Lunch at **13:00**");
    assert!(edited["editedAt"].is_string());
    assert_eq!(edited["createdAt"], message["createdAt"]);
    assert_eq!(as_seen_by(&app, &bo, &chat, &message).await, edited);
    // The same body again changes nothing.
    let (status, again) = answer(
        app.send(edit(&ada, &chat, &message, "Lunch at **13:00**"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["editedAt"], edited["editedAt"]);
    // The old text isn't kept anywhere.
    let kept: i64 = sqlx::query_scalar(
        "select (select count(*) from chat_messages where body like '%12:30%') \
              + (select count(*) from realtime_outbox where data::text like '%12:30%') \
              + (select count(*) from realtime_events where data::text like '%12:30%')",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(kept, 0);
    // An edit doesn't move the conversation, count as unread or change the last message's time.
    let after = app.conversation(&bo, &chat).await;
    assert_eq!(after["lastActivityAt"], before["lastActivityAt"]);
    assert_eq!(after["unreadCount"], before["unreadCount"]);
    assert_eq!(after["lastMessage"]["id"], later["id"]);

    // Just inside the window, and just past it.
    sent_ago(&app, &message, 24 * HOUR - 60).await;
    let (status, _) = answer(
        app.send(edit(&ada, &chat, &message, "Lunch at 14:00"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    sent_ago(&app, &message, 24 * HOUR + 60).await;
    let (status, body) = answer(
        app.send(edit(&ada, &chat, &message, "Lunch at 15:00"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        body["detail"],
        "Messages can be edited for 24 hours after they're sent."
    );
    assert_eq!(
        as_seen_by(&app, &bo, &chat, &message).await["body"],
        "Lunch at 14:00"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_else_edits_and_nothing_deleted_is_edited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &owner], None).await;
    let bos = app.say(&bo, &chat, "Mine").await;
    let gone = app.say(&ada, &chat, "Gone").await;
    let rude = app.say(&ada, &chat, "Rude").await;
    assert_eq!(
        app.send(delete(&ada, &chat, &gone)).await.status(),
        StatusCode::NO_CONTENT
    );
    removed_by_a_moderator(&app, &bo, &owner, &chat, &rude).await;

    // Ada is the group's admin, and the owner is the organisation's: neither edits Bo's.
    for person in [&ada, &owner] {
        let (status, body) = answer(app.send(edit(person, &chat, &bos, "Hijacked")).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["detail"], "Only its author can edit a message.");
    }
    for message in [&gone, &rude] {
        let (status, body) = answer(app.send(edit(&ada, &chat, message, "Back")).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["detail"], "This message was deleted.");
    }
    // A one-to-one with someone deactivated.
    let direct = app.direct(&ada, &bo).await;
    let said = app.say(&ada, &direct, "Still there?").await;
    app.deactivate(&bo).await;
    let (status, body) = answer(app.send(edit(&ada, &direct, &said, "Hello?")).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        body["detail"],
        "This person's account is deactivated, so they can't receive messages."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_edit_follows_the_rules_of_sending(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let text = app.say(&ada, &chat, "Words").await;
    let photo = app.upload(&ada, "p.jpg", &phone_photo(32, 24, 1)).await;
    let with_photo = sent(
        &app,
        &ada,
        &chat,
        json!({"body": "A caption", "attachments": [{"id": photo["id"]}]}),
    )
    .await;

    for body in ["", "   ", &"x".repeat(4_001)] {
        let (status, answer_) = answer(app.send(edit(&ada, &chat, &text, body)).await).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body:?}: {answer_}"
        );
        assert_eq!(rejected_fields(&answer_), ["body"]);
    }
    // With attachments the caption can go; the attachments stay.
    let (status, edited) = answer(app.send(edit(&ada, &chat, &with_photo, "  ")).await).await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["body"], "");
    assert_eq!(edited["attachments"], with_photo["attachments"]);
    // Permissions first: a non-author hears 403, not what's wrong with the body.
    let (status, _) = answer(app.send(edit(&bo, &chat, &text, "")).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Unknown fields are refused.
    let (status, _) = answer(
        app.send(bo.patch(
            &message_uri(&chat, &text, ""),
            json!({"body": "x", "attachments": []}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

// Deleting.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_erases_a_message_to_a_tombstone_for_everyone(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let first = app.say(&bo, &chat, "First").await;
    let photo = app.upload(&ada, "p.jpg", &phone_photo(32, 24, 1)).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let message = sent(
        &app,
        &ada,
        &chat,
        json!({"body": "Secret plans", "replyToId": first["id"],
               "attachments": [{"id": photo["id"]}, {"id": notes["id"]}]}),
    )
    .await;
    let (status, _) = answer(
        app.send(edit(&ada, &chat, &message, "Secret plans v2"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        app.send(react(&bo, &chat, &message, "like")).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        app.send(bo.get(&media_uri(&photo, "thumb"))).await.status(),
        StatusCode::OK
    );
    // Sent a year ago: deleting has no window.
    sent_ago(&app, &message, 365 * 24 * HOUR).await;
    let before = app.conversation(&bo, &chat).await;
    assert_eq!(before["unreadCount"], 1);

    assert_eq!(
        app.send(delete(&ada, &chat, &message)).await.status(),
        StatusCode::NO_CONTENT
    );

    let tombstone = as_seen_by(&app, &bo, &chat, &message).await;
    assert_eq!(tombstone["id"], message["id"]);
    assert_eq!(tombstone["author"], message["author"]);
    assert_eq!(tombstone["body"], "");
    assert_eq!(tombstone["attachments"], json!([]));
    assert_eq!(tombstone["replyTo"], Value::Null);
    assert_eq!(tombstone["reactions"], summary(&[], None));
    assert_eq!(tombstone["editedAt"], Value::Null);
    assert!(tombstone["deletedAt"].is_string());
    assert_eq!(tombstone["removedByModerator"], false);
    // Nothing of it is kept: not the text, the quote, the edit, the reactions or the attachments.
    let (body, reply_to, edited, deleted_by): (String, Option<Uuid>, bool, Option<Uuid>) =
        sqlx::query_as(
            "select body, reply_to_id, edited_at is not null, deleted_by from chat_messages \
             where id = $1",
        )
        .bind(id_of(&message))
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!((body.as_str(), reply_to, edited), ("", None, false));
    assert_eq!(deleted_by, Some(ada.id));
    let left: i64 = sqlx::query_scalar(
        "select (select count(*) from chat_reactions where message_id = $1) \
              + (select count(*) from chat_message_attachments where message_id = $1)",
    )
    .bind(id_of(&message))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(left, 0);
    // Its attachments stop loading at once, for everyone, and the clean-up purges them.
    for (person, upload) in [(&bo, &photo), (&ada, &photo), (&ada, &notes)] {
        assert_eq!(
            app.send(person.get(&media_uri(upload, "full")))
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    let media = app.state.media().unwrap().clone();
    let purged = cleanup::run(&app.db, &media).await.unwrap().unwrap();
    assert_eq!(purged.purged_chat_attachments, 2);
    for upload in [&photo, &notes] {
        let id = upload["id"].as_str().unwrap();
        let row: bool = sqlx::query_scalar("select exists (select 1 from media where id = $1)")
            .bind(id_of(upload))
            .fetch_one(&app.db)
            .await
            .unwrap();
        let file = app
            .media_root()
            .join("objects")
            .join(&id[id.len() - 2..])
            .join(id);
        assert_eq!((row, file.exists()), (false, false), "{id} purged");
    }
    // It no longer counts as unread, the conversation keeps its place, and the list shows it
    // deleted.
    let after = app.conversation(&bo, &chat).await;
    assert_eq!(after["unreadCount"], 0);
    assert_eq!(after["lastActivityAt"], before["lastActivityAt"]);
    assert_eq!(after["lastMessage"]["id"], message["id"]);
    assert_eq!(after["lastMessage"]["excerpt"], Value::Null);
    assert!(after["lastMessage"]["deletedAt"].is_string());
    assert_eq!(after["lastMessage"]["attachmentCount"], 0);
    assert_eq!(app.unread_counts(&bo).await["chat"], 0);
    // Again: nothing changes.
    assert_eq!(
        app.send(delete(&ada, &chat, &message)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(as_seen_by(&app, &bo, &chat, &message).await, tombstone);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_authors_delete_and_only_while_they_see_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy, &owner], None).await;
    let bos = app.say(&bo, &chat, "Mine").await;
    let cys = app.say(&cy, &chat, "Cy's").await;
    let rude = app.say(&bo, &chat, "Rude").await;

    // Not the group's admin (Ada), nor the organisation's owner.
    for person in [&ada, &owner] {
        let (status, body) = answer(app.send(delete(person, &chat, &bos)).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["detail"], "Only its author can delete a message.");
    }
    // A moderator's removal stays a moderator's, even once its author deletes it too (which
    // erases what's left of it: see `deleting_a_removed_message_erases_it_and_it_stays_removed`).
    removed_by_a_moderator(&app, &ada, &owner, &chat, &rude).await;
    assert_eq!(
        app.send(delete(&bo, &chat, &rude)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        as_seen_by(&app, &ada, &chat, &rude).await["removedByModerator"],
        true
    );
    // Someone who left can't touch their messages any more, nor can they after coming back.
    assert_eq!(
        app.send(leave(&cy, &chat)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        code(app.send(delete(&cy, &chat, &cys)).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    add_members(&app, &ada, &chat, &[&cy]).await;
    for call in [
        delete(&cy, &chat, &cys),
        edit(&cy, &chat, &cys, "Edited"),
        react(&cy, &chat, &cys, "like"),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
    assert_eq!(as_seen_by(&app, &bo, &chat, &cys).await["body"], "Cy's");
    // In a one-to-one with someone deactivated, deleting your own still works.
    let direct = app.direct(&ada, &bo).await;
    let said = app.say(&ada, &direct, "Regrets").await;
    app.deactivate(&bo).await;
    assert_eq!(
        app.send(delete(&ada, &direct, &said)).await.status(),
        StatusCode::NO_CONTENT
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_a_removed_message_erases_it_and_it_stays_removed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let earlier = app.say(&bo, &chat, "Earlier").await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let message = sent(
        &app,
        &ada,
        &chat,
        json!({"body": "Rude", "replyToId": earlier["id"], "attachments": [{"id": notes["id"]}]}),
    )
    .await;
    let (status, _) = answer(app.send(edit(&ada, &chat, &message, "Ruder")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        app.send(react(&bo, &chat, &message, "sad")).await.status(),
        StatusCode::OK
    );
    removed_by_a_moderator(&app, &bo, &owner, &chat, &message).await;
    let case: Uuid = sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(&message))
        .fetch_one(&app.db)
        .await
        .unwrap();
    let outbox_before: i64 = sqlx::query_scalar("select coalesce(max(id), 0) from realtime_outbox")
        .fetch_one(&app.db)
        .await
        .unwrap();

    assert_eq!(
        app.send(delete(&ada, &chat, &message)).await.status(),
        StatusCode::NO_CONTENT
    );

    // Its content is erased; it stays the moderator's removal.
    let (body, reply_to, edited, removed, deleted_by): (
        String,
        Option<Uuid>,
        bool,
        bool,
        Option<Uuid>,
    ) = sqlx::query_as(
        "select body, reply_to_id, edited_at is not null, removed_by_moderator, deleted_by \
         from chat_messages where id = $1",
    )
    .bind(id_of(&message))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(
        (body.as_str(), reply_to, edited, removed),
        ("", None, false, true)
    );
    assert_eq!(deleted_by, Some(owner.id));
    let left: i64 = sqlx::query_scalar(
        "select (select count(*) from chat_reactions where message_id = $1) \
              + (select count(*) from chat_message_attachments where message_id = $1)",
    )
    .bind(id_of(&message))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(left, 0);
    assert_eq!(
        as_seen_by(&app, &bo, &chat, &message).await["removedByModerator"],
        true
    );
    // Readers had a tombstone already: nobody is told anything.
    let told: i64 = sqlx::query_scalar("select count(*) from realtime_outbox where id > $1")
        .bind(outbox_before)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(told, 0);
    // Its file goes with the clean-up.
    let media = app.state.media().unwrap().clone();
    let purged = cleanup::run(&app.db, &media).await.unwrap().unwrap();
    assert_eq!(purged.purged_chat_attachments, 1);
    let id = notes["id"].as_str().unwrap();
    let file = app
        .media_root()
        .join("objects")
        .join(&id[id.len() - 2..])
        .join(id);
    assert!(!file.exists(), "the file is purged");
    // Moderators keep what the report took.
    let (status, opened) = answer(
        app.send(owner.get(&format!("/api/v1/moderation/cases/{case}")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{opened}");
    assert_eq!(opened["snapshots"][0]["body"], "Ruder");
    assert_eq!(
        opened["snapshots"][0]["attachments"][0]["name"],
        "notes.pdf"
    );
    assert_eq!(opened["live"]["state"], "removed");
    // Again: nothing changes.
    assert_eq!(
        app.send(delete(&ada, &chat, &message)).await.status(),
        StatusCode::NO_CONTENT
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edits_and_deletions_are_limited(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let message = app.say(&ada, &chat, "Hi").await;
    let attempt = [(Limit::Edit, rate_limit::user_key(ada.id))];
    while app.state.rate_limiter().check(&attempt).is_ok() {}

    for call in [
        edit(&ada, &chat, &message, "Hello"),
        delete(&ada, &chat, &message),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
        );
    }
    let seen = as_seen_by(&app, &bo, &chat, &message).await;
    assert_eq!(
        (seen["body"].clone(), seen["deletedAt"].clone()),
        (json!("Hi"), Value::Null)
    );
}

// Racing.

/// Holds message `message`'s row as `how` (`for update` or `for share`) in a transaction of the
/// test's own, until it commits or is dropped.
async fn hold_message(
    app: &TestApp,
    message: &Value,
    how: &str,
) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let sql = match how {
        "for update" => "select 1 from chat_messages where id = $1 for update",
        "for share" => "select 1 from chat_messages where id = $1 for share",
        _ => panic!("no lock {how}"),
    };
    let mut held = app.db.begin().await.unwrap();
    sqlx::query(sql)
        .bind(id_of(message))
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

/// The author's deletion, as `erase` writes it, inside `held`.
async fn erase_in(held: &mut sqlx::Transaction<'static, sqlx::Postgres>, message: &Value) {
    sqlx::query(
        "update chat_messages set body = '', deleted_at = now(), deleted_by = author_id \
         where id = $1",
    )
    .bind(id_of(message))
    .execute(&mut **held)
    .await
    .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_action_waiting_on_a_deletion_finds_the_message_deleted(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let first = app.say(&ada, &chat, "First").await;
    let second = app.say(&ada, &chat, "Second").await;

    // A reaction waits for the message a deletion holds, then reads it deleted.
    let mut held = hold_message(&app, &first, "for update").await;
    let reacting = send_in_background(&app, react(&bo, &chat, &first, "like"));
    until_waiting_for_locks(&app, 1).await;
    erase_in(&mut held, &first).await;
    held.commit().await.unwrap();
    let (status, body) = reacting.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["detail"], "This message was deleted.");

    // An edit queues behind the conversation's lock, as a deletion takes it, then reads it
    // deleted.
    let mut held = hold_row(&app, "conversations", id_of(&chat)).await;
    let editing = send_in_background(&app, edit(&ada, &chat, &second, "Second, edited"));
    until_waiting_for_locks(&app, 1).await;
    erase_in(&mut held, &second).await;
    held.commit().await.unwrap();
    let (status, body) = editing.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["detail"], "This message was deleted.");
    let reactions: i64 = sqlx::query_scalar("select count(*) from chat_reactions")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(reactions, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deletion_waits_for_a_reaction_in_flight_then_clears_it(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let message = app.say(&ada, &chat, "Hello").await;

    // A reaction holds the message shared while it writes.
    let mut held = hold_message(&app, &message, "for share").await;
    let deleting = send_in_background(&app, delete(&ada, &chat, &message));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query(
        "insert into chat_reactions (message_id, user_id, reaction) values ($1, $2, 'like')",
    )
    .bind(id_of(&message))
    .bind(bo.id)
    .execute(&mut *held)
    .await
    .unwrap();
    held.commit().await.unwrap();
    let (status, body) = deleting.await.unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    let reactions: i64 =
        sqlx::query_scalar("select count(*) from chat_reactions where message_id = $1")
            .bind(id_of(&message))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(reactions, 0, "the deletion cleared it");
}

// Idempotent sends.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_retried_send_gets_the_message_as_it_is_now(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let quoted = app.say(&bo, &chat, "Lunch?").await;
    let request = json!({"body": "Yes", "replyToId": quoted["id"]});
    let (status, original) = answer(
        app.send(with_key(send(&ada, &chat, request.clone()), "k-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{original}");

    // Edited since: the same request (its body no longer compared) gets it as it is now.
    let (status, edited) = answer(app.send(edit(&ada, &chat, &original, "Yes, at 1")).await).await;
    assert_eq!(status, StatusCode::OK);
    let (status, retried) = answer(
        app.send(with_key(send(&ada, &chat, request.clone()), "k-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{retried}");
    assert_eq!(retried, edited);
    // Another quote, or none, is another message.
    for other in [
        json!({"body": "Yes"}),
        json!({"body": "Yes", "replyToId": original["id"]}),
    ] {
        let (status, body) =
            answer(app.send(with_key(send(&ada, &chat, other), "k-1")).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["errors"][0]["field"], "Idempotency-Key");
    }
    // Deleted since: whatever is sent, the tombstone.
    assert_eq!(
        app.send(delete(&ada, &chat, &original)).await.status(),
        StatusCode::NO_CONTENT
    );
    let (status, tombstone) = answer(
        app.send(with_key(
            send(&ada, &chat, json!({"body": "Anything"})),
            "k-1",
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{tombstone}");
    assert_eq!(tombstone["id"], original["id"]);
    assert!(tombstone["deletedAt"].is_string());
    assert_eq!(tombstone["body"], "");
    let count: i64 = sqlx::query_scalar("select count(*) from chat_messages where author_id = $1")
        .bind(ada.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 1, "sent once");
}

// Privacy.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_action_is_not_found_outside_the_conversation_and_its_history(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let other = app.group_chat(&cy, &[&ada], None).await;
    let before_cy = app.say(&ada, &chat, "Before Cy").await;
    add_members(&app, &ada, &chat, &[&cy]).await;
    let elsewhere = app.say(&cy, &other, "Elsewhere").await;
    let calls = |by: &Person, conversation: &Value, message: &Value| {
        vec![
            edit(by, conversation, message, "x"),
            delete(by, conversation, message),
            react(by, conversation, message, "like"),
            unreact(by, conversation, message),
            reactors(by, conversation, message, ""),
        ]
    };

    // Outsiders, whatever their organisation role.
    for outsider in [&owner, &admin] {
        for call in calls(outsider, &chat, &before_cy) {
            assert_eq!(
                code(app.send(call).await).await,
                (StatusCode::NOT_FOUND, json!("not_found"))
            );
        }
    }
    // A member, about a message before their history, or of another conversation (even one
    // they're in), or not a message at all.
    let not_a_message = json!({"id": "not-a-uuid"});
    for (conversation, message) in [
        (&chat, &before_cy),
        (&chat, &elsewhere),
        (&chat, &not_a_message),
    ] {
        for call in calls(&cy, conversation, message) {
            assert_eq!(
                code(app.send(call).await).await,
                (StatusCode::NOT_FOUND, json!("not_found")),
                "{message}"
            );
        }
    }
    // Nothing changed.
    let seen = as_seen_by(&app, &ada, &chat, &before_cy).await;
    assert_eq!(seen["body"], "Before Cy");
    assert_eq!(seen["reactions"]["total"], 0);
}

// Shared history (part 7).

async fn add_sharing(
    app: &TestApp,
    by: &Person,
    conversation: &Value,
    person: &Person,
    share: bool,
) {
    let response = app
        .send(
            by.post(&conversation_uri(conversation, "/members"))
                .json(json!({"userIds": [person.id], "shareHistory": share})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn shared_history_brings_quotes_reactions_and_an_authors_rights_with_it(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let di = app.person("Di Fosse", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let cys = app.say(&cy, &chat, "Cy's earlier words").await;
    let before = app.say(&ada, &chat, "Before").await;
    assert_eq!(
        app.send(react(&bo, &chat, &before, "like")).await.status(),
        StatusCode::OK
    );
    let answered = reply(&app, &bo, &chat, &cys, "Re Cy").await;
    assert_eq!(
        app.send(leave(&cy, &chat)).await.status(),
        StatusCode::NO_CONTENT
    );
    // Cy comes back with the chat's history; Di arrives with only new messages.
    add_sharing(&app, &ada, &chat, &cy, true).await;
    add_sharing(&app, &ada, &chat, &di, false).await;

    // Cy sees the shared messages as any member does: quotes, reactions, who reacted.
    let seen = as_seen_by(&app, &cy, &chat, &before).await;
    assert_eq!(seen["reactions"], summary(&[("like", 1)], None));
    let (status, page) = answer(app.send(reactors(&cy, &chat, &before, "")).await).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["items"][0]["user"]["id"], json!(bo.id));
    assert_eq!(
        as_seen_by(&app, &cy, &chat, &answered).await["replyTo"]["state"],
        "visible"
    );
    let (status, _) = answer(app.send(react(&cy, &chat, &before, "love")).await).await;
    assert_eq!(status, StatusCode::OK);
    let quoting = reply(&app, &cy, &chat, &before, "I remember").await;
    assert_eq!(quoting["replyTo"]["id"], before["id"]);
    // And has an author's rights over their own earlier message again.
    assert_eq!(
        app.send(delete(&cy, &chat, &cys)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        as_seen_by(&app, &bo, &chat, &answered).await["replyTo"]["state"],
        "deleted"
    );

    // Di's history starts on arrival: none of it, not even in quotes.
    for call in [
        react(&di, &chat, &before, "like"),
        reactors(&di, &chat, &before, ""),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
    let (status, body) = answer(
        app.send(send(
            &di,
            &chat,
            json!({"body": "Re", "replyToId": before["id"]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(
        as_seen_by(&app, &di, &chat, &quoting).await["replyTo"]["state"],
        "unavailable"
    );
}

// Moderation.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_keep_what_was_reported_through_edits_and_deletions(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let message = app.say(&ada, &chat, "Something unkind").await;
    let opened = |case: Uuid| {
        let app = app.clone();
        let owner = owner.clone();
        async move {
            let (status, opened) = answer(
                app.send(owner.get(&format!("/api/v1/moderation/cases/{case}")))
                    .await,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{opened}");
            opened
        }
    };

    // Reported, then edited: the case shows it edited since the report.
    let case = report(&app, &bo, &chat, &message).await;
    assert_eq!(opened(case).await["live"]["state"], "visible");
    let (status, edited) = answer(
        app.send(edit(&ada, &chat, &message, "Something kind"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let live = opened(case).await["live"].clone();
    assert_eq!(live["state"], "edited");
    assert_eq!(live["editedAt"], edited["editedAt"]);
    // A report after the edit takes a snapshot of its own, marked edited: it shows as reported.
    assert_eq!(report(&app, &cy, &chat, &message).await, case);
    let case_now = opened(case).await;
    assert_eq!(case_now["live"]["state"], "visible");
    let snapshots = case_now["snapshots"].as_array().unwrap();
    let bodies: Vec<&str> = snapshots
        .iter()
        .map(|snapshot| snapshot["body"].as_str().unwrap())
        .collect();
    assert_eq!(bodies, ["Something unkind", "Something kind"]);
    assert_eq!(snapshots[0]["editedAt"], Value::Null);
    assert_eq!(snapshots[1]["editedAt"], edited["editedAt"]);

    // Edited, then reported: it shows as reported, not as edited since.
    let other = app.say(&ada, &chat, "Draft").await;
    let (status, other_edited) = answer(app.send(edit(&ada, &chat, &other, "Rude")).await).await;
    assert_eq!(status, StatusCode::OK);
    let other_case = report(&app, &bo, &chat, &other).await;
    let live = opened(other_case).await["live"].clone();
    assert_eq!(live["state"], "visible");
    assert_eq!(live["editedAt"], other_edited["editedAt"]);

    // Deleted by its author: the snapshots stay for the moderators, and nobody can report it.
    assert_eq!(
        app.send(delete(&ada, &chat, &message)).await.status(),
        StatusCode::NO_CONTENT
    );
    let case_now = opened(case).await;
    assert_eq!(case_now["snapshots"].as_array().unwrap().len(), 2);
    assert_eq!(case_now["live"]["state"], "deleted");
    assert_eq!(case_now["live"]["editedAt"], Value::Null);
    let another = app.person("Di Fosse", "member").await;
    add_members(&app, &ada, &chat, &[&another]).await;
    let (status, _) = answer(
        app.send(
            bo.post(&message_uri(&chat, &message, "/report"))
                .json(json!({"reason": "spam"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// Performance.

/// `GET uri` as `viewer`: the page, and how many statements answering it took.
async fn page_and_statements(app: &TestApp, viewer: &Person, uri: &str) -> (Value, usize) {
    let logs = record_log_levels_with("sqlx::query=debug");
    let (status, page) = answer(app.send(viewer.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {page}");
    (page, logs.count(tracing::Level::DEBUG))
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_page_of_50_messages_takes_as_many_queries_as_5(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let mut previous: Option<Value> = None;
    for n in 0..50 {
        let mut request = json!({"body": format!("Message {n}")});
        if n % 3 == 0 {
            let upload = app.upload(&ada, "n.pdf", PDF).await;
            request["attachments"] = json!([{"id": upload["id"]}]);
        }
        if let Some(previous) = &previous
            && n % 2 == 0
        {
            request["replyToId"] = previous["id"].clone();
        }
        let message = sent(&app, &ada, &chat, request).await;
        if n % 4 == 0 {
            let response = app.send(react(&bo, &chat, &message, "like")).await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        if n % 10 == 5 {
            assert_eq!(
                app.send(delete(&ada, &chat, &message)).await.status(),
                StatusCode::NO_CONTENT
            );
        } else {
            previous = Some(message);
        }
    }
    let uri = conversation_uri(&chat, "/messages");

    let (small, small_statements) = page_and_statements(&app, &bo, &format!("{uri}?limit=5")).await;
    let (full, full_statements) = page_and_statements(&app, &bo, &format!("{uri}?limit=50")).await;
    println!("statements for a page of messages: {small_statements} (5), {full_statements} (50)");

    assert_eq!(small["items"].as_array().unwrap().len(), 5);
    let items = full["items"].as_array().unwrap();
    assert_eq!(items.len(), 50);
    assert!(items.iter().any(|item| !item["replyTo"].is_null()));
    assert!(items.iter().any(|item| item["reactions"]["total"] == 1));
    assert!(
        items
            .iter()
            .any(|item| !item["attachments"].as_array().unwrap().is_empty())
    );
    assert!(small_statements > 0, "the recorder hears sqlx");
    assert_eq!(
        full_statements, small_statements,
        "no query per message: 50 took {full_statements} statements, 5 took {small_statements}"
    );
}
