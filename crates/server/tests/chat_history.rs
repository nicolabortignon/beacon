//! Sharing a group chat's history (Bellatrix part 7) over HTTP: whoever adds people chooses
//! "Share the chat's history" or "Only new messages" (the default); sharing reaches back only as
//! far as the adder can read; shared messages arrive read, removed ones as tombstones, their
//! attachments with them; the choice is made once per addition, again for someone added back,
//! and everyone sees it in `history` and `addedBy`; the list puts the conversation first for
//! them; who may add; the storage's backfill and checks; and the statements pages take.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::chat::{bodies, conversation_uri};
use common::groups::{Person, answer, code, id_of};
use common::media::{PDF, media_uri};
use common::record_log_levels_with;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

const MIGRATION: &str = include_str!("../migrations/0035_chat_history.sql");

/// What the recorder listens to: each SQL statement sqlx runs.
const STATEMENTS: &str = "sqlx::query=debug";

/// A time from an answer.
fn at(value: &Value) -> time::OffsetDateTime {
    time::OffsetDateTime::parse(
        value.as_str().expect("a time"),
        &time::format_description::well_known::Rfc3339,
    )
    .expect("an RFC 3339 time")
}

async fn org(db: PgPool) -> (TestApp, Person) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    (app, owner)
}

/// Adding `people` to `conversation` as `by`, with `shareHistory` as given (left out for `None`).
fn add_call(by: &Person, conversation: &Value, people: &[&Person], share: Option<Value>) -> Call {
    let ids: Vec<Uuid> = people.iter().map(|person| person.id).collect();
    let mut body = json!({"userIds": ids});
    if let Some(share) = share {
        body["shareHistory"] = share;
    }
    by.post(&conversation_uri(conversation, "/members"))
        .json(body)
}

/// Adds `people` to `conversation` as `by`, sharing the history or not, which must answer 200:
/// everyone in it now.
async fn add(
    app: &TestApp,
    by: &Person,
    conversation: &Value,
    people: &[&Person],
    share: bool,
) -> Value {
    let (status, members) = answer(
        app.send(add_call(by, conversation, people, Some(json!(share))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{members}");
    members
}

fn leave(person: &Person, conversation: &Value) -> Call {
    person.delete(&conversation_uri(
        conversation,
        &format!("/members/{}", person.id),
    ))
}

fn make_admin(by: &Person, conversation: &Value, person: &Person) -> Call {
    by.patch(
        &conversation_uri(conversation, &format!("/members/{}", person.id)),
        json!({"role": "admin"}),
    )
}

/// `conversation`'s members as `viewer` lists them.
async fn members(app: &TestApp, viewer: &Person, conversation: &Value) -> Vec<Value> {
    let (status, members) = answer(
        app.send(viewer.get(&conversation_uri(conversation, "/members")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{members}");
    members["items"].as_array().unwrap().clone()
}

/// `person`'s entry in a list of members.
fn entry<'a>(members: &'a [Value], person: &Person) -> &'a Value {
    members
        .iter()
        .find(|member| member["user"]["id"] == json!(person.id))
        .unwrap_or_else(|| panic!("{} isn't among {members:?}", person.id))
}

/// `person`'s `history` and `addedBy` (its ID, or `None`) in a list of members.
fn choice(members: &[Value], person: &Person) -> (String, Option<Uuid>) {
    let member = entry(members, person);
    let added_by = match &member["addedBy"] {
        Value::Null => None,
        by => Some(id_of(by)),
    };
    (member["history"].as_str().unwrap().to_owned(), added_by)
}

fn since_joining(by: &Person) -> (String, Option<Uuid>) {
    ("since_joining".to_owned(), Some(by.id))
}

fn shared(by: &Person) -> (String, Option<Uuid>) {
    ("shared".to_owned(), Some(by.id))
}

fn from_start() -> (String, Option<Uuid>) {
    ("from_start".to_owned(), None)
}

/// A `before` cursor naming the message with `newer` messages after it, as `viewer` (who sees it
/// and an older one) pages to it: the `olderCursor` of the page it's the oldest of.
async fn cursor_at(app: &TestApp, viewer: &Person, conversation: &Value, newer: usize) -> String {
    let (status, page) = answer(
        app.send(viewer.get(&conversation_uri(
            conversation,
            &format!("/messages?limit={}", newer + 1),
        )))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    page["olderCursor"].as_str().expect("a cursor").to_owned()
}

/// What `viewer` gets paging `conversation` from `cursor`, and marking read up to `message`: the
/// status and the rejected field of each.
async fn reach(
    app: &TestApp,
    viewer: &Person,
    conversation: &Value,
    cursor: &str,
    message: &Value,
) -> [(StatusCode, Value); 2] {
    let (paged, page) = answer(
        app.send(viewer.get(&conversation_uri(
            conversation,
            &format!("/messages?before={cursor}"),
        )))
        .await,
    )
    .await;
    let (read, marked) = answer(
        app.send(
            viewer
                .post(&conversation_uri(conversation, "/read"))
                .json(json!({"upTo": message["id"]})),
        )
        .await,
    )
    .await;
    [
        (paged, page["errors"][0]["field"].clone()),
        (read, marked["errors"][0]["field"].clone()),
    ]
}

fn refused_as_unseen() -> [(StatusCode, Value); 2] {
    [
        (StatusCode::UNPROCESSABLE_ENTITY, json!("before")),
        (StatusCode::UNPROCESSABLE_ENTITY, json!("upTo")),
    ]
}

/// Reports `message` as `by` (a reason of spam): the status.
async fn report(app: &TestApp, by: &Person, conversation: &Value, message: &Value) -> StatusCode {
    app.send(
        by.post(&conversation_uri(
            conversation,
            &format!("/messages/{}/report", id_of(message)),
        ))
        .json(json!({"reason": "spam"})),
    )
    .await
    .status()
}

/// Has `moderator` remove `message`, which `reporter` reports first.
async fn remove_by_moderator(
    app: &TestApp,
    moderator: &Person,
    reporter: &Person,
    conversation: &Value,
    message: &Value,
) {
    assert_eq!(
        report(app, reporter, conversation, message).await,
        StatusCode::CREATED
    );
    let case: Uuid = sqlx::query_scalar(
        "select id from moderation_cases where content_id = $1 order by id desc limit 1",
    )
    .bind(id_of(message))
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (status, body) = answer(
        app.send(
            moderator
                .post(&format!("/api/v1/moderation/cases/{case}/remove"))
                .json(json!({})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

/// Sends `body` with the file `name` attached, as `by`: the message and the upload.
async fn say_with_file(
    app: &TestApp,
    by: &Person,
    conversation: &Value,
    body: &str,
    name: &str,
) -> (Value, Value) {
    let upload = app.upload(by, name, PDF).await;
    let (status, message) = answer(
        app.send(
            by.post(&conversation_uri(conversation, "/messages"))
                .json(json!({"body": body, "attachments": [{"id": upload["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{message}");
    (message, upload)
}

async fn fetch(app: &TestApp, viewer: &Person, upload: &Value) -> StatusCode {
    app.send(viewer.get(&media_uri(upload, "full")))
        .await
        .status()
}

// The default.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_new_messages_is_the_default_and_gives_nothing_from_before(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let first = app.say(&ada, &group, "First").await;
    app.say(&bo, &group, "Second").await;
    let cursor = cursor_at(&app, &bo, &group, 0).await;

    // Left out, and `false`: the same, Arcturus's addition.
    let (status, _) = answer(app.send(add_call(&ada, &group, &[&cy], None)).await).await;
    assert_eq!(status, StatusCode::OK);
    add(&app, &ada, &group, &[&dee], false).await;

    let people = members(&app, &bo, &group).await;
    for newcomer in [&cy, &dee] {
        assert_eq!(choice(&people, newcomer), since_joining(&ada));
        assert!(bodies(&app.messages(newcomer, &group).await).is_empty());
        assert_eq!(
            reach(&app, newcomer, &group, &cursor, &first).await,
            refused_as_unseen()
        );
        let theirs = app.conversation(newcomer, &group).await;
        assert_eq!(theirs["viewer"]["history"], "since_joining");
        assert_eq!(theirs["lastMessage"], Value::Null);
        assert_eq!(theirs["lastReadMessageId"], Value::Null);
        assert_eq!(theirs["unreadCount"], 0);
    }
    app.say(&bo, &group, "Welcome").await;
    assert_eq!(bodies(&app.messages(&cy, &group).await), ["Welcome"]);
}

// Sharing.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn shared_history_reaches_the_first_message_already_read_with_tombstones(db: PgPool) {
    let (app, owner) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], Some("Launch crew")).await;
    app.say(&ada, &group, "First").await;
    let rude = app.say(&bo, &group, "Something rude").await;
    let last = app.say(&ada, &group, "Last before Cy").await;
    remove_by_moderator(&app, &owner, &ada, &group, &rude).await;
    // Cy's one-to-one with Bo has a message newer than the group's last.
    let direct = app.direct(&bo, &cy).await;
    app.say(&bo, &direct, "Newer, elsewhere").await;
    let chat_before = app.unread_counts(&cy).await["chat"].clone();

    let answered = add(&app, &ada, &group, &[&cy], true).await;

    assert_eq!(
        choice(answered["items"].as_array().unwrap(), &cy),
        shared(&ada)
    );
    let page = app.messages(&cy, &group).await;
    assert_eq!(
        bodies(&page),
        ["First", "", "Last before Cy"],
        "the removed one as a tombstone"
    );
    assert_eq!(
        page["olderCursor"],
        Value::Null,
        "the first message is in reach"
    );
    let tombstone = &page["items"][1];
    assert_eq!(tombstone["id"], rude["id"]);
    assert_eq!(tombstone["removedByModerator"], true);
    assert!(tombstone["deletedAt"].is_string());
    assert_eq!(tombstone["author"]["displayName"], "Bo Diddley");

    // Already read: nothing moves the badge, and "New messages" come after the last one.
    let theirs = app.conversation(&cy, &group).await;
    assert_eq!(theirs["unreadCount"], 0);
    assert_eq!(theirs["lastReadMessageId"], last["id"]);
    assert_eq!(theirs["lastMessage"]["id"], last["id"]);
    assert_eq!(theirs["viewer"]["history"], "shared");
    assert_eq!(app.unread_counts(&cy).await["chat"], chat_before);

    // First in their list, as of their joining, while its last message is older than the other's.
    let joined = entry(&members(&app, &cy, &group).await, &cy)["joinedAt"].clone();
    let list = app.conversations(&cy).await;
    assert_eq!(list[0]["id"], group["id"], "{list:?}");
    assert_eq!(list[0]["lastActivityAt"], joined);
    assert_eq!(list[0]["lastMessage"]["id"], last["id"]);
    assert_eq!(list[1]["id"], direct["id"]);
    assert!(at(&list[0]["lastMessage"]["createdAt"]) < at(&list[1]["lastActivityAt"]));
    // Paging the list goes by the same moment.
    let (_, first_page) = answer(app.send(cy.get("/api/v1/conversations?limit=1")).await).await;
    assert_eq!(first_page["items"][0]["id"], group["id"]);
    let next = first_page["nextCursor"].as_str().unwrap();
    let (_, second_page) = answer(
        app.send(cy.get(&format!("/api/v1/conversations?limit=1&cursor={next}")))
            .await,
    )
    .await;
    assert_eq!(second_page["items"][0]["id"], direct["id"]);
    assert_eq!(second_page["nextCursor"], Value::Null);
    // Nothing changes for the others: their last message is their activity.
    let adas = app.conversation(&ada, &group).await;
    assert_eq!(adas["lastActivityAt"], adas["lastMessage"]["createdAt"]);

    // The next message from someone else is unread.
    app.say(&bo, &group, "Welcome, Cy").await;
    assert_eq!(app.conversation(&cy, &group).await["unreadCount"], 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sharing_reaches_back_only_as_far_as_the_adder_can_read(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&bo, &group, "The very first").await;
    let early = app.say(&ada, &group, "Before Dee").await;
    add(&app, &ada, &group, &[&dee], false).await;
    assert_eq!(
        code(app.send(make_admin(&ada, &group, &dee)).await).await.0,
        StatusCode::OK
    );
    app.say(&ada, &group, "After Dee").await;
    let cursor = cursor_at(&app, &bo, &group, 1).await;

    // Dee, added with only new messages, shares what Dee can read: from Dee's joining.
    add(&app, &dee, &group, &[&cy], true).await;

    assert_eq!(
        choice(&members(&app, &ada, &group).await, &cy),
        shared(&dee)
    );
    assert_eq!(bodies(&app.messages(&cy, &group).await), ["After Dee"]);
    assert_eq!(bodies(&app.messages(&dee, &group).await), ["After Dee"]);
    assert_eq!(
        reach(&app, &cy, &group, &cursor, &early).await,
        refused_as_unseen(),
        "earlier messages stay out of reach"
    );
    // Someone there from the start shares it all.
    let eve = app.person("Eve Arden", "member").await;
    add(&app, &ada, &group, &[&eve], true).await;
    assert_eq!(
        bodies(&app.messages(&eve, &group).await),
        ["The very first", "Before Dee", "After Dee"]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sharing_a_history_with_nothing_in_it_is_only_new_messages(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let eve = app.person("Eve Arden", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;

    // Nothing has been said yet: there's no history to share.
    add(&app, &ada, &group, &[&cy], true).await;
    assert_eq!(
        choice(&members(&app, &bo, &group).await, &cy),
        since_joining(&ada)
    );
    // An admin added with only new messages, when nothing has been said since, can't share
    // what came before either.
    app.say(&bo, &group, "Before Dee").await;
    add(&app, &ada, &group, &[&dee], false).await;
    assert_eq!(
        code(app.send(make_admin(&ada, &group, &dee)).await).await.0,
        StatusCode::OK
    );
    add(&app, &dee, &group, &[&eve], true).await;
    assert_eq!(
        choice(&members(&app, &bo, &group).await, &eve),
        since_joining(&dee)
    );
    assert!(
        app.messages(&eve, &group).await["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    // Once there is something, sharing is sharing.
    app.say(&bo, &group, "After Dee").await;
    let fay = app.person("Fay Wray", "member").await;
    add(&app, &dee, &group, &[&fay], true).await;
    assert_eq!(
        choice(&members(&app, &bo, &group).await, &fay),
        shared(&dee)
    );
    assert_eq!(bodies(&app.messages(&fay, &group).await), ["After Dee"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_choice_is_one_per_addition_and_people_already_in_keep_theirs(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let eve = app.person("Eve Arden", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&ada, &group, "Before").await;

    add(&app, &ada, &group, &[&cy, &dee], true).await;
    assert_eq!(
        code(app.send(make_admin(&ada, &group, &bo)).await).await.0,
        StatusCode::OK
    );
    // Bo names Cy again, with only new messages, and someone new.
    let answered = add(&app, &bo, &group, &[&ada, &cy, &eve], false).await;

    let people = answered["items"].as_array().unwrap();
    assert_eq!(choice(people, &ada), from_start());
    assert_eq!(choice(people, &bo), from_start());
    assert_eq!(choice(people, &cy), shared(&ada), "kept");
    assert_eq!(choice(people, &dee), shared(&ada));
    assert_eq!(choice(people, &eve), since_joining(&bo));
    assert_eq!(bodies(&app.messages(&cy, &group).await), ["Before"]);
    assert_eq!(bodies(&app.messages(&dee, &group).await), ["Before"]);
    assert!(bodies(&app.messages(&eve, &group).await).is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_added_back_gets_the_choice_again(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&ada, &group, "Before Cy").await;
    add(&app, &ada, &group, &[&cy], false).await;
    let mine = app.say(&cy, &group, "Cy was here").await;
    assert_eq!(
        app.send(leave(&cy, &group)).await.status(),
        StatusCode::NO_CONTENT
    );
    app.say(&ada, &group, "While Cy was away").await;

    // Back, with the history: what was said while away, and their own earlier message.
    assert_eq!(
        code(app.send(make_admin(&ada, &group, &bo)).await).await.0,
        StatusCode::OK
    );
    add(&app, &bo, &group, &[&cy], true).await;
    assert_eq!(choice(&members(&app, &ada, &group).await, &cy), shared(&bo));
    let page = app.messages(&cy, &group).await;
    assert_eq!(
        bodies(&page),
        ["Before Cy", "Cy was here", "While Cy was away"]
    );
    assert_eq!(page["items"][1]["id"], mine["id"]);
    assert_eq!(app.conversation(&cy, &group).await["unreadCount"], 0);

    // And back again with only new messages: neither.
    assert_eq!(
        app.send(leave(&cy, &group)).await.status(),
        StatusCode::NO_CONTENT
    );
    app.say(&ada, &group, "Away again").await;
    add(&app, &ada, &group, &[&cy], false).await;
    assert_eq!(
        choice(&members(&app, &bo, &group).await, &cy),
        since_joining(&ada)
    );
    assert!(bodies(&app.messages(&cy, &group).await).is_empty());
    assert_eq!(
        report(&app, &cy, &group, &mine).await,
        StatusCode::NOT_FOUND,
        "their earlier message is out of their reach"
    );
}

// Who.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_a_groups_admins_add_people_whatever_they_choose(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let outsider = app.person("Oz Outsider", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&ada, &direct, "Hi").await;
    app.say(&ada, &group, "Hi all").await;
    let before = members(&app, &ada, &group).await;

    let shares = [None, Some(json!(false)), Some(json!(true))];
    // A group's member, either person in a one-to-one, and anyone not in it, whatever their
    // organisation role.
    let refusals: [(&Person, &Value, StatusCode); 6] = [
        (&bo, &group, StatusCode::FORBIDDEN),
        (&ada, &direct, StatusCode::FORBIDDEN),
        (&bo, &direct, StatusCode::FORBIDDEN),
        (&owner, &group, StatusCode::NOT_FOUND),
        (&admin, &group, StatusCode::NOT_FOUND),
        (&outsider, &group, StatusCode::NOT_FOUND),
    ];
    for (by, conversation, expected) in refusals {
        for share in &shares {
            let (status, _) = code(
                app.send(add_call(by, conversation, &[&cy], share.clone()))
                    .await,
            )
            .await;
            assert_eq!(status, expected, "{:?} sharing {share:?}", by.id);
        }
    }
    assert_eq!(members(&app, &ada, &group).await, before, "nothing changed");
    assert_eq!(members(&app, &ada, &direct).await.len(), 2);

    // Only a boolean, or nothing.
    for bad in [Value::Null, json!("yes"), json!(1)] {
        let (status, problem) = answer(
            app.send(add_call(&ada, &group, &[&cy], Some(bad.clone())))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(problem["errors"][0]["field"], "shareHistory", "{bad}");
    }
    assert_eq!(members(&app, &ada, &group).await, before);
    // The choice can't be changed afterwards: nothing takes it.
    add(&app, &ada, &group, &[&cy], false).await;
    let (status, problem) = answer(
        app.send(ada.patch(
            &conversation_uri(&group, &format!("/members/{}", cy.id)),
            json!({"role": "member", "history": "shared"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(
        choice(&members(&app, &ada, &group).await, &cy),
        since_joining(&ada)
    );

    // The group's admin, either way.
    let dee = app.person("Dee Dee", "member").await;
    add(&app, &ada, &group, &[&dee], true).await;
    assert_eq!(
        choice(&members(&app, &bo, &group).await, &dee),
        shared(&ada)
    );
}

// Shapes.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn everyone_sees_each_persons_history_and_who_added_them(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&bo, &direct, "Hi").await;

    // The first members, and a one-to-one's two people.
    let people = members(&app, &bo, &group).await;
    assert_eq!(choice(&people, &ada), from_start());
    assert_eq!(choice(&people, &bo), from_start());
    let keys: Vec<&String> = people[0].as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        ["active", "addedBy", "history", "joinedAt", "role", "user"]
    );
    let pair = members(&app, &ada, &direct).await;
    assert_eq!(choice(&pair, &ada), from_start());
    assert_eq!(choice(&pair, &bo), from_start());
    let adas_direct = app.conversation(&ada, &direct).await;
    assert_eq!(adas_direct["viewer"]["history"], "from_start");
    assert_eq!(adas_direct["members"][0]["history"], "from_start");
    assert_eq!(adas_direct["members"][0]["addedBy"], Value::Null);

    app.say(&ada, &group, "Hello").await;
    add(&app, &ada, &group, &[&cy], true).await;
    let answered = add(&app, &ada, &group, &[&dee], false).await;

    // In the add answer, the people list, and the conversation's members alike, with the adder
    // as a person.
    let adas_summary = entry(&members(&app, &ada, &group).await, &ada)["user"].clone();
    let listed = members(&app, &bo, &group).await;
    let adas_view = app.conversation(&ada, &group).await;
    let previews = adas_view["members"].as_array().unwrap().clone();
    let from_the_list = app
        .conversations(&bo)
        .await
        .into_iter()
        .find(|conversation| conversation["id"] == group["id"])
        .unwrap();
    let list_previews = from_the_list["members"].as_array().unwrap().clone();
    for view in [
        answered["items"].as_array().unwrap(),
        &listed,
        &previews,
        &list_previews,
    ] {
        assert_eq!(choice(view, &cy), shared(&ada));
        assert_eq!(choice(view, &dee), since_joining(&ada));
        assert_eq!(entry(view, &cy)["addedBy"], adas_summary);
    }
    assert_eq!(choice(&previews, &bo), from_start());
    // Each viewer's own.
    assert_eq!(adas_view["viewer"]["history"], "from_start");
    assert_eq!(
        app.conversation(&cy, &group).await["viewer"]["history"],
        "shared"
    );
    assert_eq!(
        app.conversation(&dee, &group).await["viewer"]["history"],
        "since_joining"
    );
}

// Attachments, moderation.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn attachments_of_shared_messages_open_and_the_rest_stay_shut(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let eve = app.person("Eve Arden", "member").await;
    let fay = app.person("Fay Wray", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let (_, early) = say_with_file(&app, &ada, &group, "Early", "early.pdf").await;
    add(&app, &ada, &group, &[&dee], false).await;
    assert_eq!(
        code(app.send(make_admin(&ada, &group, &dee)).await).await.0,
        StatusCode::OK
    );
    let (_, later) = say_with_file(&app, &bo, &group, "Later", "later.pdf").await;

    add(&app, &ada, &group, &[&eve], true).await;
    add(&app, &dee, &group, &[&cy], true).await;
    add(&app, &ada, &group, &[&fay], false).await;

    // Given the history by someone there from the start, by someone who joined in between, and
    // only new messages: access follows `history_from`, as part 1 built it.
    for (viewer, expected) in [
        (&eve, [StatusCode::OK, StatusCode::OK]),
        (&cy, [StatusCode::NOT_FOUND, StatusCode::OK]),
        (&dee, [StatusCode::NOT_FOUND, StatusCode::OK]),
        (&fay, [StatusCode::NOT_FOUND, StatusCode::NOT_FOUND]),
    ] {
        assert_eq!(
            [
                fetch(&app, viewer, &early).await,
                fetch(&app, viewer, &later).await
            ],
            expected,
            "{}",
            viewer.id
        );
    }
    let page = app.messages(&eve, &group).await;
    assert_eq!(page["items"][0]["attachments"][0]["id"], early["id"]);
    assert_eq!(page["items"][1]["attachments"][0]["id"], later["id"]);
    // Leaving takes shared history away at once, attachments included.
    assert_eq!(
        app.send(leave(&eve, &group)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(fetch(&app, &eve, &early).await, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn newcomers_report_shared_messages_and_nothing_before_their_history(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let rude = app.say(&bo, &group, "Something rude").await;

    add(&app, &ada, &group, &[&cy], true).await;
    add(&app, &ada, &group, &[&dee], false).await;

    assert_eq!(report(&app, &cy, &group, &rude).await, StatusCode::CREATED);
    assert_eq!(
        report(&app, &dee, &group, &rude).await,
        StatusCode::NOT_FOUND
    );
}

// Storage.

/// The part of the migration between `-- <name>:start` and `-- <name>:end`.
fn section(name: &str) -> &'static str {
    let start = format!("-- {name}:start\n");
    let end = format!("-- {name}:end");
    let from = MIGRATION.find(&start).expect("the section starts") + start.len();
    let to = MIGRATION.find(&end).expect("the section ends");
    &MIGRATION[from..to]
}

const CHECKS: [&str; 4] = [
    "conversation_members_history_joined_check",
    "conversation_members_joined_read_check",
    "conversation_members_shared_check",
    "conversation_members_from_start_check",
];

/// The constraint a failed statement broke.
fn broken(result: Result<sqlx::postgres::PgQueryResult, sqlx::Error>) -> String {
    let error = result.expect_err("refused");
    error
        .as_database_error()
        .and_then(|error| error.constraint())
        .unwrap_or_else(|| panic!("not a constraint: {error}"))
        .to_owned()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_backfill_tells_later_additions_from_first_members(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let empty = app.group_chat(&ada, &[&bo], None).await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&bo, &direct, "Hi").await;
    app.say(&ada, &group, "Hello").await;
    add(&app, &ada, &group, &[&cy], false).await;
    add(&app, &ada, &group, &[&dee], true).await;
    add(&app, &ada, &empty, &[&cy], false).await;

    // As the rows were before sharing: each history starting where they joined, and nothing
    // recorded about it.
    for check in CHECKS {
        sqlx::query(AssertSqlSafe(format!(
            "alter table conversation_members drop constraint {check}"
        )))
        .execute(&db)
        .await
        .unwrap();
    }
    sqlx::query(
        "update conversation_members \
         set history_from = joined_seq, history = 'from_start', joined_seq = 0, added_by = null",
    )
    .execute(&db)
    .await
    .unwrap();

    sqlx::raw_sql(section("backfill"))
        .execute(&db)
        .await
        .unwrap();
    sqlx::raw_sql(section("checks")).execute(&db).await.unwrap();

    let rows: Vec<(Uuid, Uuid, String, i64, i64)> = sqlx::query_as(
        "select conversation_id, user_id, history, history_from, joined_seq \
         from conversation_members order by conversation_id, user_id",
    )
    .fetch_all(&db)
    .await
    .unwrap();
    let row = |conversation: &Value, person: &Person| {
        rows.iter()
            .find(|row| row.0 == id_of(conversation) && row.1 == person.id)
            .map(|row| (row.2.as_str(), row.3, row.4))
            .unwrap()
    };
    assert_eq!(row(&group, &ada), ("from_start", 0, 0));
    assert_eq!(row(&group, &bo), ("from_start", 0, 0));
    assert_eq!(row(&group, &cy), ("since_joining", 1, 1));
    assert_eq!(row(&group, &dee), ("since_joining", 1, 1));
    assert_eq!(row(&empty, &ada), ("from_start", 0, 0));
    assert_eq!(
        row(&empty, &cy),
        ("since_joining", 0, 0),
        "added before anything was said"
    );
    assert_eq!(row(&direct, &ada), ("from_start", 0, 0));
    assert_eq!(row(&direct, &bo), ("from_start", 0, 0));
    // With nobody known to have added them, People shows the choice alone.
    assert_eq!(
        choice(&members(&app, &ada, &group).await, &cy),
        ("since_joining".to_owned(), None)
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_check_refuses_a_membership_that_breaks_it(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&ada, &group, "One").await;
    app.say(&ada, &group, "Two").await;
    // Cy joins at 2, with only new messages.
    add(&app, &ada, &group, &[&cy], false).await;
    let change = |set: &'static str| {
        let db = db.clone();
        let conversation = id_of(&group);
        let cy = cy.id;
        async move {
            sqlx::query(AssertSqlSafe(format!(
                "update conversation_members set {set} \
                 where conversation_id = $1 and user_id = $2"
            )))
            .bind(conversation)
            .bind(cy)
            .execute(&db)
            .await
        }
    };

    for (set, check) in [
        // Reaching forward, not back.
        (
            "history_from = 3, joined_seq = 2, last_read_seq = 3, history = 'shared'",
            "conversation_members_history_joined_check",
        ),
        // The marker behind where they joined.
        (
            "joined_seq = 3, history = 'shared'",
            "conversation_members_joined_read_check",
        ),
        // Reaching back without sharing.
        ("history_from = 0", "conversation_members_shared_check"),
        // A first member who joined after something was said.
        (
            "history = 'from_start'",
            "conversation_members_from_start_check",
        ),
        (
            "history = 'everything'",
            "conversation_members_history_check",
        ),
    ] {
        assert_eq!(broken(change(set).await), check, "{set}");
    }
    // Sharing reaches back.
    change("history_from = 0, history = 'shared'")
        .await
        .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_whoever_added_someone_leaves_them_added_by_nobody(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    // Someone who left, and whose account is then deleted (as removing sample data does).
    let zed: Uuid = sqlx::query_scalar(
        "insert into users (id, email, display_name, org_role) \
         values (uuidv7(), 'zed@example.com', 'Zed', 'member') returning id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    let cy = app.person("Cy Twombly", "member").await;
    app.say(&ada, &group, "Something to share").await;
    add(&app, &ada, &group, &[&cy], true).await;
    sqlx::query(
        "update conversation_members set added_by = $3 where conversation_id = $1 and user_id = $2",
    )
    .bind(id_of(&group))
    .bind(cy.id)
    .bind(zed)
    .execute(&db)
    .await
    .unwrap();
    assert_eq!(
        choice(&members(&app, &bo, &group).await, &cy),
        ("shared".to_owned(), Some(zed))
    );

    sqlx::query("delete from users where id = $1")
        .bind(zed)
        .execute(&db)
        .await
        .unwrap();

    assert_eq!(
        choice(&members(&app, &bo, &group).await, &cy),
        ("shared".to_owned(), None)
    );
}

// Statements.

/// `GET uri` as `viewer`: the answer, and how many statements answering it took.
async fn statements(app: &TestApp, viewer: &Person, uri: &str) -> (Value, usize) {
    let logs = record_log_levels_with(STATEMENTS);
    let (status, body) = answer(app.send(viewer.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    (body, logs.count(tracing::Level::DEBUG))
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn pages_take_the_same_statements_whatever_anyone_can_read(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let mut groups = Vec::new();
    for n in 0..12 {
        let group = app.group_chat(&ada, &[&bo], None).await;
        app.say(&ada, &group, &format!("Before {n}")).await;
        add(&app, &ada, &group, &[&cy], true).await;
        add(&app, &ada, &group, &[&dee], false).await;
        app.say(&bo, &group, &format!("After {n}")).await;
        groups.push(group);
    }
    let group = &groups[0];

    // A page of messages: someone there from the start, given the history, or only new messages.
    let uri = conversation_uri(group, "/messages");
    let (_, from_start) = statements(&app, &bo, &uri).await;
    let (shared_page, shared) = statements(&app, &cy, &uri).await;
    let (joined_page, since_joining) = statements(&app, &dee, &uri).await;
    assert_eq!(bodies(&shared_page), ["Before 0", "After 0"]);
    assert_eq!(bodies(&joined_page), ["After 0"]);
    assert!(from_start > 0, "the recorder hears sqlx");
    assert_eq!((shared, since_joining), (from_start, from_start));

    // The list, with who added whom: as many statements for 12 conversations as for 2.
    let (two, for_two) = statements(&app, &cy, "/api/v1/conversations?limit=2").await;
    let (twelve, for_twelve) = statements(&app, &cy, "/api/v1/conversations?limit=12").await;
    assert_eq!(two["items"].as_array().unwrap().len(), 2);
    assert_eq!(twelve["items"].as_array().unwrap().len(), 12);
    assert_eq!(for_twelve, for_two, "no statement per conversation");
    let (_, bos_twelve) = statements(&app, &bo, "/api/v1/conversations?limit=12").await;
    assert_eq!(bos_twelve, for_twelve);

    // The people, with who added them: the same for everyone.
    let uri = conversation_uri(group, "/members");
    let (_, for_bo) = statements(&app, &bo, &uri).await;
    let (_, for_cy) = statements(&app, &cy, &uri).await;
    assert_eq!(for_cy, for_bo);
}
