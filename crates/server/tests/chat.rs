//! Chat (Arcturus) over HTTP: starting one-to-one and group conversations, who may read them
//! (members only, whatever their organisation role), messages and their pages, history from
//! joining, managing groups, the list, and unread counts.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{StatusCode, header::HeaderName};
use common::accounts::{Call, TestApp};
use common::chat::{CONVERSATIONS, bodies, conversation_uri};
use common::groups::{
    Person, answer, code, hold_row, id_of, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const DIRECT: &str = "/api/v1/conversations/direct";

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

fn start_direct(by: &Person, with: Uuid) -> Call {
    by.post(DIRECT).json(json!({"userId": with}))
}

fn send(by: &Person, conversation: &Value, body: &str) -> Call {
    by.post(&conversation_uri(conversation, "/messages"))
        .json(json!({"body": body}))
}

fn names(members: &Value) -> Vec<String> {
    members
        .as_array()
        .expect("members")
        .iter()
        .map(|member| member["user"]["displayName"].as_str().unwrap().to_owned())
        .collect()
}

/// `conversation`'s members as `viewer` lists them: `(name, role, active)`.
async fn members_of(
    app: &TestApp,
    viewer: &Person,
    conversation: &Value,
) -> Vec<(String, String, bool)> {
    let (status, members) = answer(
        app.send(viewer.get(&conversation_uri(conversation, "/members")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{members}");
    members["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|member| {
            (
                member["user"]["displayName"].as_str().unwrap().to_owned(),
                member["role"].as_str().unwrap().to_owned(),
                member["active"].as_bool().unwrap(),
            )
        })
        .collect()
}

/// `count` active people, straight in the database, in ID order.
async fn seed_people(db: &PgPool, count: i32) -> Vec<Uuid> {
    sqlx::query_scalar(
        "insert into users (id, email, display_name, org_role) \
         select uuidv7(), 'person' || n || '@example.com', 'Person ' || n, 'member' \
         from generate_series(1, $1) n returning id",
    )
    .bind(count)
    .fetch_all(db)
    .await
    .unwrap()
}

fn member(name: &str, role: &str) -> (String, String, bool) {
    (name.to_owned(), role.to_owned(), true)
}

// Starting conversations.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_one_to_one_is_started_once_and_then_returned_to_either_person(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;

    let (status, first) = answer(app.send(start_direct(&ada, bo.id)).await).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["kind"], "direct");
    assert_eq!(first["name"], Value::Null);
    assert_eq!(first["memberCount"], 2);
    assert_eq!(names(&first["members"]), ["Bo Diddley"]);
    assert_eq!(first["lastMessage"], Value::Null);
    assert_eq!(first["unreadCount"], 0);
    assert_eq!(
        first["viewer"],
        json!(
            {"canSend": true, "canRename": false, "canManageMembers": false, "canLeave": false, "history": "from_start"}
        )
    );

    // Still empty, it's as good as new to whoever opens it.
    let (status, again) = answer(app.send(start_direct(&ada, bo.id)).await).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(again["id"], first["id"]);
    // With a message in it, it's the one they have, for either of them.
    app.say(&ada, &first, "Hello").await;
    let (status, again) = answer(app.send(start_direct(&ada, bo.id)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["id"], first["id"]);
    let (status, theirs) = answer(app.send(start_direct(&bo, ada.id)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(theirs["id"], first["id"]);
    assert_eq!(names(&theirs["members"]), ["Ada Lovelace"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_people_starting_their_one_to_one_at_once_get_the_same_one(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;

    let ours = send_in_background(&app, start_direct(&ada, bo.id));
    let theirs = send_in_background(&app, start_direct(&bo, ada.id));
    let (ours, theirs) = (ours.await.unwrap(), theirs.await.unwrap());

    // Both are new to each of them: neither learns that the other got there first.
    assert_eq!(
        [ours.0, theirs.0],
        [StatusCode::CREATED, StatusCode::CREATED]
    );
    assert_eq!(ours.1["id"], theirs.1["id"]);
    let stored: i64 = sqlx::query_scalar("select count(*) from conversations")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(stored, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn one_to_ones_need_someone_else_who_exists_and_is_active(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let gone = app.person("Gone Person", "member").await;
    app.deactivate(&gone).await;

    for (with, why) in [
        (ada.id, "yourself"),
        (Uuid::now_v7(), "nobody"),
        (gone.id, "deactivated"),
    ] {
        let (status, body) = answer(app.send(start_direct(&ada, with)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{why}: {body}");
        assert_eq!(body["errors"][0]["field"], "userId", "{why}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_existing_one_to_one_with_someone_deactivated_is_returned_but_takes_no_messages(
    db: PgPool,
) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;
    app.say(&bo, &chat, "Bye, I'm off on Friday").await;
    app.deactivate(&bo).await;

    let (status, again) = answer(app.send(start_direct(&ada, bo.id)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["viewer"]["canSend"], false);
    assert_eq!(again["members"][0]["active"], false);
    assert_eq!(
        bodies(&app.messages(&ada, &chat).await),
        ["Bye, I'm off on Friday"]
    );
    assert_eq!(
        code(app.send(send(&ada, &chat, "Are you there?")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_group_is_started_with_its_creator_as_admin(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;

    let (status, group) = answer(
        app.send(ada.post(CONVERSATIONS).json(json!({
            "memberIds": [bo.id, cy.id, bo.id, ada.id],
            "name": "  Launch crew  ",
        })))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{group}");
    assert_eq!(group["kind"], "group");
    assert_eq!(group["name"], "Launch crew");
    assert_eq!(group["memberCount"], 3);
    assert_eq!(
        group["viewer"],
        json!(
            {"canSend": true, "canRename": true, "canManageMembers": true, "canLeave": true, "history": "from_start"}
        )
    );
    assert_eq!(
        members_of(&app, &bo, &group).await,
        [
            member("Ada Lovelace", "admin"),
            member("Bo Diddley", "member"),
            member("Cy Twombly", "member")
        ]
    );
    let theirs = app.conversation(&bo, &group).await;
    assert_eq!(
        theirs["viewer"],
        json!(
            {"canSend": true, "canRename": false, "canManageMembers": false, "canLeave": true, "history": "from_start"}
        )
    );
    // A group shows in the list at once, before anyone says anything.
    assert_eq!(app.conversations(&cy).await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn groups_need_active_people_and_a_good_name_and_stop_at_250(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let gone = app.person("Gone Person", "member").await;
    app.deactivate(&gone).await;
    let create = |body: Value| ada.post(CONVERSATIONS).json(body);

    for (body, field) in [
        (json!({"memberIds": []}), "memberIds"),
        (json!({"memberIds": [ada.id]}), "memberIds"),
        (json!({"memberIds": [Uuid::now_v7()]}), "memberIds"),
        (json!({"memberIds": [bo.id, gone.id]}), "memberIds"),
        (
            json!({"memberIds": [bo.id], "name": "x".repeat(81)}),
            "name",
        ),
        (json!({"memberIds": [bo.id], "name": "Two\nlines"}), "name"),
        (
            json!({"memberIds": [bo.id], "name": "Sneaky\u{202E}name"}),
            "name",
        ),
    ] {
        let (status, problem) = answer(app.send(create(body.clone())).await).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {problem}"
        );
        assert_eq!(problem["errors"][0]["field"], field, "{body}");
    }

    let people = seed_people(&db, 250).await;
    let (status, problem) = answer(app.send(create(json!({"memberIds": people}))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    let (status, _) = answer(app.send(create(json!({"memberIds": people[..249]}))).await).await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "249 others and the creator make 250"
    );
}

// Privacy.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_outside_a_conversation_reads_it_or_learns_it_exists_whatever_their_role(
    db: PgPool,
) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ann Admin", "admin").await;
    let outsider = app.person("Otto Outsider", "member").await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let direct = app.direct(&ada, &bo).await;
    app.say(&ada, &direct, "Just between us").await;
    let group = app.group_chat(&ada, &[&bo], Some("Secret plans")).await;
    app.say(&ada, &group, "Shh").await;

    for person in [&owner, &admin, &outsider] {
        assert!(app.conversations(person).await.is_empty());
        for conversation in [&direct, &group] {
            let calls = [
                person.get(&conversation_uri(conversation, "")),
                person.patch(&conversation_uri(conversation, ""), json!({"name": "Mine"})),
                person.get(&conversation_uri(conversation, "/members")),
                person
                    .post(&conversation_uri(conversation, "/members"))
                    .json(json!({"userIds": [person.id]})),
                person.patch(
                    &conversation_uri(conversation, &format!("/members/{}", ada.id)),
                    json!({"role": "member"}),
                ),
                person.delete(&conversation_uri(
                    conversation,
                    &format!("/members/{}", ada.id),
                )),
                person.delete(&conversation_uri(
                    conversation,
                    &format!("/members/{}", person.id),
                )),
                person.get(&conversation_uri(conversation, "/messages")),
                send(person, conversation, "Let me in"),
                person
                    .post(&conversation_uri(conversation, "/read"))
                    .json(json!({})),
            ];
            for call in calls {
                let (status, code) = code(app.send(call).await).await;
                assert_eq!((status, code), (StatusCode::NOT_FOUND, json!("not_found")));
            }
        }
        assert_eq!(app.unread_counts(person).await["chat"], 0);
    }
    let (status, _) = code(
        app.send(ada.get(&format!("{CONVERSATIONS}/not-a-uuid")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_removed_or_gone_reads_nothing_more(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo, &cy], None).await;
    app.say(&ada, &group, "Hello").await;

    let (status, _) = code(
        app.send(ada.delete(&conversation_uri(&group, &format!("/members/{}", bo.id))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = code(
        app.send(cy.delete(&conversation_uri(&group, &format!("/members/{}", cy.id))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    for person in [&bo, &cy] {
        assert_eq!(
            code(
                app.send(person.get(&conversation_uri(&group, "/messages")))
                    .await
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
        assert!(app.conversations(person).await.is_empty());
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_send_queued_behind_a_removal_is_refused(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;

    let mut held = hold_row(&app, "conversations", id_of(&group)).await;
    let sending = send_in_background(&app, send(&bo, &group, "Sneaking in"));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("delete from conversation_members where conversation_id = $1 and user_id = $2")
        .bind(id_of(&group))
        .bind(bo.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, body) = sending.await.unwrap();
    assert_eq!(
        (status, &body["code"]),
        (StatusCode::NOT_FOUND, &json!("not_found")),
        "{body}"
    );
    let stored: i64 = sqlx::query_scalar("select count(*) from chat_messages")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_change_queued_behind_a_demotion_answers_to_the_new_role(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;

    let mut held = hold_row(&app, "conversations", id_of(&group)).await;
    let renaming = send_in_background(
        &app,
        ada.patch(&conversation_uri(&group, ""), json!({"name": "Mine now"})),
    );
    until_waiting_for_locks(&app, 1).await;
    sqlx::query(
        "update conversation_members set role = case when user_id = $2 then 'member' else 'admin' end \
         where conversation_id = $1",
    )
    .bind(id_of(&group))
    .bind(ada.id)
    .execute(&mut *held)
    .await
    .unwrap();
    held.commit().await.unwrap();

    let (status, body) = renaming.await.unwrap();
    assert_eq!(
        (status, &body["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden")),
        "{body}"
    );
    assert_eq!(app.conversation(&bo, &group).await["name"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn opening_a_one_to_one_and_saying_nothing_tells_the_other_person_nothing(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let opened = app.direct(&ada, &bo).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    let (status, theirs) = answer(app.send(start_direct(&bo, ada.id)).await).await;

    // To Bo it's as new as if he had started it: nothing says Ada opened it earlier.
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(theirs["id"], opened["id"]);
    assert!(
        at(&theirs["createdAt"]) > at(&opened["createdAt"]),
        "{theirs}"
    );
    assert_eq!(theirs["lastActivityAt"], theirs["createdAt"]);
    assert_eq!(theirs["members"][0]["joinedAt"], theirs["createdAt"]);
    // Once someone has said something, it's theirs to find.
    app.say(&bo, &theirs, "Hi Ada").await;
    let (status, _) = answer(app.send(start_direct(&ada, bo.id)).await).await;
    assert_eq!(status, StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_empty_one_to_one_never_tells_the_first_person_when_the_other_opened_it(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let opened = app.direct(&ada, &bo).await;
    let times = |conversation: &Value| {
        [
            at(&conversation["createdAt"]),
            at(&conversation["lastActivityAt"]),
            at(&conversation["members"][0]["joinedAt"]),
        ]
    };
    let stored = || async {
        sqlx::query_as::<_, (time::OffsetDateTime, Vec<time::OffsetDateTime>)>(
            "select c.created_at, array_agg(m.joined_at order by m.user_id) \
             from conversations c join conversation_members m on m.conversation_id = c.id \
             where c.id = $1 group by c.created_at",
        )
        .bind(id_of(&opened))
        .fetch_one(&db)
        .await
        .unwrap()
    };

    // Before Bo opens it, Ada's view of it reads as now, every time she looks.
    let asked = time::OffsetDateTime::now_utc();
    let before = app.conversation(&ada, &opened).await;
    assert!(
        times(&before)
            .iter()
            .all(|t| *t >= asked - time::Duration::seconds(1))
    );
    let saved = stored().await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    let (status, _) = answer(app.send(start_direct(&bo, ada.id)).await).await;
    assert_eq!(status, StatusCode::CREATED);
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    // After he has, it still does: nothing was saved when he opened it.
    assert_eq!(stored().await, saved, "reopening writes nothing");
    let asked = time::OffsetDateTime::now_utc();
    let after = app.conversation(&ada, &opened).await;
    assert!(
        times(&after)
            .iter()
            .all(|t| *t >= asked - time::Duration::seconds(1))
    );
    let [created, activity, joined] = times(&after);
    assert!(created == activity && activity == joined, "{after}");

    // The first message starts it: that's when it began, and when both of them joined.
    let first = app.say(&bo, &opened, "Hi Ada").await;
    let sent = at(&first["createdAt"]);
    let started = app.conversation(&ada, &opened).await;
    assert_eq!(times(&started), [sent, sent, sent], "{started}");
    let (_, members) = answer(
        app.send(bo.get(&conversation_uri(&opened, "/members")))
            .await,
    )
    .await;
    assert!(
        members["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| at(&m["joinedAt"]) == sent),
        "{members}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_reopens_an_empty_one_to_one_with_someone_deactivated(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    app.direct(&ada, &bo).await;
    app.deactivate(&bo).await;

    let (status, problem) = answer(app.send(start_direct(&ada, bo.id)).await).await;

    // As if it had never been opened: nothing says that it was.
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"][0]["field"], "userId");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn newcomers_see_activity_from_when_they_joined(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&ada, &group, "Before Cy").await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;

    let seen = app.conversation(&cy, &group).await;
    let (_, members) = answer(
        app.send(ada.get(&conversation_uri(&group, "/members")))
            .await,
    )
    .await;
    let cy_joined = members["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["user"]["id"] == json!(cy.id))
        .expect("Cy is in it")["joinedAt"]
        .clone();
    // To Cy, the conversation's last activity is his joining, not the message before it.
    assert_eq!(seen["lastMessage"], Value::Null);
    assert_eq!(seen["lastActivityAt"], cy_joined, "{seen}");
    let adas = app.conversation(&ada, &group).await;
    assert_eq!(adas["lastActivityAt"], adas["lastMessage"]["createdAt"]);
    assert!(adas["lastActivityAt"].as_str() < cy_joined.as_str());
}

// Messages.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn messages_are_beacon_markdown_under_the_body_rules(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;

    let message = app
        .say(
            &ada,
            &chat,
            "  **Lunch** at 12:30, @[Bo Diddley](user:00000000-0000-0000-0000-000000000000)?\r\n",
        )
        .await;
    assert_eq!(
        message["body"],
        "**Lunch** at 12:30, @[Bo Diddley](user:00000000-0000-0000-0000-000000000000)?"
    );
    assert_eq!(message["author"]["displayName"], "Ada Lovelace");
    assert_eq!(message["conversationId"], chat["id"]);
    let keys: Vec<&String> = message.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        [
            "attachments",
            "author",
            "body",
            "conversationId",
            "createdAt",
            "deletedAt",
            "editedAt",
            "id",
            "reactions",
            "removedByModerator",
            "replyTo"
        ]
    );
    assert_eq!(message["deletedAt"], Value::Null);
    assert_eq!(message["removedByModerator"], false);

    for body in ["", "   ", &"x".repeat(4001), "nul\u{0}"] {
        let (status, problem) = answer(app.send(send(&ada, &chat, body)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(problem["errors"][0]["field"], "body");
    }
    let (status, _) = answer(app.send(send(&ada, &chat, &"x".repeat(4000))).await).await;
    assert_eq!(status, StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn messages_come_newest_page_first_and_oldest_first_within_it(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;
    for n in 1..=5 {
        app.say(
            if n % 2 == 0 { &bo } else { &ada },
            &chat,
            &format!("Message {n}"),
        )
        .await;
    }

    let (_, first) = answer(
        app.send(bo.get(&conversation_uri(&chat, "/messages?limit=2")))
            .await,
    )
    .await;
    assert_eq!(bodies(&first), ["Message 4", "Message 5"]);
    let before = first["olderCursor"].as_str().unwrap();
    let (_, second) = answer(
        app.send(bo.get(&conversation_uri(
            &chat,
            &format!("/messages?limit=2&before={before}"),
        )))
        .await,
    )
    .await;
    assert_eq!(bodies(&second), ["Message 2", "Message 3"]);
    let before = second["olderCursor"].as_str().unwrap();
    let (_, last) = answer(
        app.send(bo.get(&conversation_uri(
            &chat,
            &format!("/messages?limit=2&before={before}"),
        )))
        .await,
    )
    .await;
    assert_eq!(bodies(&last), ["Message 1"]);
    assert_eq!(last["olderCursor"], Value::Null);

    for bad in ["limit=0", "limit=51", "before=nope"] {
        let (status, _) = code(
            app.send(bo.get(&conversation_uri(&chat, &format!("/messages?{bad}"))))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
    // A cursor from another conversation doesn't fit this one.
    let other = app.group_chat(&ada, &[&bo], None).await;
    let (status, _) = code(
        app.send(bo.get(&conversation_uri(
            &other,
            &format!("/messages?before={before}"),
        )))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_added_see_only_what_is_said_after_they_joined(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.say(&ada, &group, "Before Cy").await;
    let add = |person: &Person| {
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [person.id]}))
    };

    assert_eq!(code(app.send(add(&cy)).await).await.0, StatusCode::OK);
    assert!(bodies(&app.messages(&cy, &group).await).is_empty());
    let seen = app.conversation(&cy, &group).await;
    assert_eq!(seen["lastMessage"], Value::Null);
    assert_eq!(seen["unreadCount"], 0);
    assert_eq!(seen["lastReadMessageId"], Value::Null);
    app.say(&bo, &group, "Welcome, Cy").await;
    assert_eq!(bodies(&app.messages(&cy, &group).await), ["Welcome, Cy"]);
    assert_eq!(app.conversation(&cy, &group).await["unreadCount"], 1);

    // Leaving and coming back starts afresh: nothing from before, nor from while away.
    app.send(cy.delete(&conversation_uri(&group, &format!("/members/{}", cy.id))))
        .await;
    app.say(&ada, &group, "While Cy was away").await;
    app.send(add(&cy)).await;
    app.say(&ada, &group, "Back again").await;
    assert_eq!(bodies(&app.messages(&cy, &group).await), ["Back again"]);
    assert_eq!(
        bodies(&app.messages(&bo, &group).await),
        [
            "Before Cy",
            "Welcome, Cy",
            "While Cy was away",
            "Back again"
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_idempotency_key_sends_a_message_once(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let keyed = |body: &str, key: &str| {
        send(&ada, &chat, body).header(HeaderName::from_static("idempotency-key"), key)
    };

    let (status, first) = answer(app.send(keyed("On my way", "k1")).await).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, again) = answer(app.send(keyed("On my way\r\n", "k1")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["id"], first["id"]);
    let (status, problem) = answer(app.send(keyed("Something else", "k1")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "Idempotency-Key");
    assert_eq!(bodies(&app.messages(&bo, &chat).await), ["On my way"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn idempotency_keys_belong_to_their_conversation(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let direct = app.direct(&ada, &bo).await;
    let keyed = |to: &Value, body: &str| {
        send(&bo, to, body).header(HeaderName::from_static("idempotency-key"), "k1")
    };
    assert_eq!(
        answer(app.send(keyed(&group, "In the group")).await)
            .await
            .0,
        StatusCode::CREATED
    );
    app.send(bo.delete(&conversation_uri(&group, &format!("/members/{}", bo.id))))
        .await;

    // The key says nothing about the group Bo left, which is still there...
    let (status, message) = answer(app.send(keyed(&direct, "To Ada")).await).await;
    assert_eq!(status, StatusCode::CREATED, "{message}");
    // ...nor about one that's gone.
    app.send(ada.delete(&conversation_uri(&group, &format!("/members/{}", ada.id))))
        .await;
    let other = app.group_chat(&ada, &[&bo], None).await;
    let (status, _) = answer(app.send(keyed(&other, "Elsewhere")).await).await;
    assert_eq!(status, StatusCode::CREATED);

    // Keys are stored only as the header allows them.
    let stored = sqlx::query(
        "insert into chat_messages (id, conversation_id, seq, author_id, body, idempotency_key) \
         values (uuidv7(), $1, 99, $2, 'x', 'has a space')",
    )
    .bind(id_of(&direct))
    .bind(bo.id)
    .execute(&db)
    .await;
    assert!(
        stored.is_err(),
        "the database refuses a key the header wouldn't take"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sending_is_limited_to_60_messages_a_minute(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;
    for n in 0..60 {
        app.say(&ada, &chat, &format!("Message {n}")).await;
    }
    assert_eq!(
        code(app.send(send(&ada, &chat, "One too many")).await).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
}

// Managing groups.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_rename_groups_and_nobody_renames_a_one_to_one(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let direct = app.direct(&ada, &bo).await;
    let rename = |by: &Person, conversation: &Value, name: Value| {
        by.patch(&conversation_uri(conversation, ""), json!({"name": name}))
    };

    let (status, renamed) = answer(app.send(rename(&ada, &group, json!("Crew"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(renamed["name"], "Crew");
    let (_, cleared) = answer(app.send(rename(&ada, &group, json!("  "))).await).await;
    assert_eq!(cleared["name"], Value::Null);
    let (_, named) = answer(app.send(rename(&ada, &group, json!("Crew"))).await).await;
    assert_eq!(named["name"], "Crew");
    let (_, cleared) = answer(app.send(rename(&ada, &group, Value::Null)).await).await;
    assert_eq!(cleared["name"], Value::Null);

    assert_eq!(
        code(app.send(rename(&bo, &group, json!("Mine"))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(rename(&ada, &direct, json!("Us"))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, problem) =
        answer(app.send(rename(&ada, &group, json!("x".repeat(81)))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_add_and_remove_people_and_members_may_not(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let dee = app.person("Dee Dee", "member").await;
    let gone = app.person("Gone Person", "member").await;
    app.deactivate(&gone).await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    let add = |by: &Person, ids: Value| {
        by.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": ids}))
    };

    assert_eq!(
        code(app.send(add(&bo, json!([cy.id]))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    for ids in [json!([]), json!([gone.id]), json!([Uuid::now_v7()])] {
        let (status, problem) = answer(app.send(add(&ada, ids.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{ids}: {problem}");
        assert_eq!(problem["errors"][0]["field"], "userIds");
    }
    let (status, added) = answer(app.send(add(&ada, json!([cy.id, bo.id, cy.id]))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        names(&added["items"]),
        ["Ada Lovelace", "Bo Diddley", "Cy Twombly"]
    );
    // Adding again changes nothing.
    let (_, again) = answer(app.send(add(&ada, json!([cy.id]))).await).await;
    assert_eq!(again, added);

    let remove =
        |by: &Person, who: Uuid| by.delete(&conversation_uri(&group, &format!("/members/{who}")));
    assert_eq!(
        code(app.send(remove(&bo, cy.id)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(remove(&bo, dee.id)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(remove(&ada, dee.id)).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        code(app.send(remove(&ada, cy.id)).await).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        members_of(&app, &ada, &group).await,
        [
            member("Ada Lovelace", "admin"),
            member("Bo Diddley", "member")
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_group_holds_at_most_250_people(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let people = seed_people(&db, 250).await;
    let (status, group) = answer(
        app.send(
            ada.post(CONVERSATIONS)
                .json(json!({"memberIds": people[..248]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let add = |ids: &[Uuid]| {
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": ids}))
    };

    let (status, problem) = answer(app.send(add(&people[248..250])).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    let (status, _) = answer(app.send(add(&people[248..249])).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(app.conversation(&ada, &group).await["memberCount"], 250);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_change_roles_but_the_last_admin_keeps_theirs(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo, &cy], None).await;
    let role = |by: &Person, who: Uuid, role: &str| {
        by.patch(
            &conversation_uri(&group, &format!("/members/{who}")),
            json!({"role": role}),
        )
    };

    assert_eq!(
        code(app.send(role(&ada, ada.id, "member")).await).await,
        (StatusCode::CONFLICT, json!("last_admin"))
    );
    assert_eq!(
        code(app.send(role(&bo, cy.id, "admin")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, made) = answer(app.send(role(&ada, bo.id, "admin")).await).await;
    assert_eq!(status, StatusCode::OK, "{made}");
    assert_eq!(made["role"], "admin");
    assert_eq!(made["user"]["displayName"], "Bo Diddley");
    let (status, _) = answer(app.send(role(&ada, ada.id, "member")).await).await;
    assert_eq!(status, StatusCode::OK, "another admin is left");
    assert_eq!(
        code(app.send(role(&bo, Uuid::now_v7(), "admin")).await)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (status, _) = answer(app.send(role(&bo, cy.id, "owner")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        members_of(&app, &cy, &group).await,
        [
            member("Bo Diddley", "admin"),
            member("Ada Lovelace", "member"),
            member("Cy Twombly", "member")
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_last_admin_leaving_hands_on_the_role_and_the_last_person_deletes_the_group(
    db: PgPool,
) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;
    app.say(&bo, &group, "Hi all").await;
    let leave = |person: &Person| {
        person.delete(&conversation_uri(
            &group,
            &format!("/members/{}", person.id),
        ))
    };

    assert_eq!(
        code(app.send(leave(&ada)).await).await.0,
        StatusCode::NO_CONTENT
    );
    // Bo has been there since the start, Cy since later: the one there longest takes over.
    let members = members_of(&app, &cy, &group).await;
    assert_eq!(
        members
            .iter()
            .filter(|(_, role, _)| role == "admin")
            .count(),
        1,
        "{members:?}"
    );
    assert_eq!(members[0], member("Bo Diddley", "admin"));

    assert_eq!(
        code(app.send(leave(&bo)).await).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        members_of(&app, &cy, &group).await,
        [member("Cy Twombly", "admin")]
    );
    assert_eq!(
        code(app.send(leave(&cy)).await).await.0,
        StatusCode::NO_CONTENT
    );
    let left: (i64, i64) = sqlx::query_as(
        "select (select count(*) from conversations), (select count(*) from chat_messages)",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(left, (0, 0));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_admin_role_goes_to_active_people(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.send(
        ada.post(&conversation_uri(&group, "/members"))
            .json(json!({"userIds": [cy.id]})),
    )
    .await;
    app.deactivate(&bo).await;

    // Bo has been there longer, but he's deactivated: Cy takes over when Ada leaves.
    app.send(ada.delete(&conversation_uri(&group, &format!("/members/{}", ada.id))))
        .await;
    let members = members_of(&app, &cy, &group).await;
    assert_eq!(
        members,
        [
            member("Cy Twombly", "admin"),
            ("Bo Diddley".to_owned(), "member".to_owned(), false)
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deactivated_admin_doesnt_count_as_another_admin(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let group = app.group_chat(&ada, &[&bo], None).await;
    app.send(ada.patch(
        &conversation_uri(&group, &format!("/members/{}", bo.id)),
        json!({"role": "admin"}),
    ))
    .await;
    app.deactivate(&bo).await;

    let demote = ada.patch(
        &conversation_uri(&group, &format!("/members/{}", ada.id)),
        json!({"role": "member"}),
    );
    assert_eq!(
        code(app.send(demote).await).await,
        (StatusCode::CONFLICT, json!("last_admin"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_leaves_or_changes_a_one_to_one(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.direct(&ada, &bo).await;

    for call in [
        ada.delete(&conversation_uri(&chat, &format!("/members/{}", ada.id))),
        ada.delete(&conversation_uri(&chat, &format!("/members/{}", bo.id))),
        ada.post(&conversation_uri(&chat, "/members"))
            .json(json!({"userIds": [cy.id]})),
        ada.patch(
            &conversation_uri(&chat, &format!("/members/{}", bo.id)),
            json!({"role": "admin"}),
        ),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
}

// The list.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_list_puts_the_latest_activity_first_and_pages(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let with_bo = app.direct(&ada, &bo).await;
    let with_cy = app.direct(&ada, &cy).await;
    let group = app.group_chat(&bo, &[&ada, &cy], Some("Crew")).await;
    // An empty one-to-one shows to nobody, not even whoever opened it.
    assert_eq!(app.conversations(&ada).await.len(), 1);
    assert!(
        app.conversations(&cy)
            .await
            .iter()
            .all(|c| c["kind"] == "group")
    );

    app.say(&cy, &with_cy, "Hey Ada").await;
    app.say(&bo, &with_bo, "Lunch?").await;
    let list = app.conversations(&ada).await;
    let ids: Vec<Value> = list.iter().map(|c| c["id"].clone()).collect();
    assert_eq!(
        ids,
        [
            with_bo["id"].clone(),
            with_cy["id"].clone(),
            group["id"].clone()
        ]
    );
    assert_eq!(list[0]["lastMessage"]["excerpt"], "Lunch?");
    assert_eq!(
        list[0]["lastMessage"]["author"]["displayName"],
        "Bo Diddley"
    );
    assert_eq!(list[0]["unreadCount"], 1);

    let (_, first) = answer(app.send(ada.get(&format!("{CONVERSATIONS}?limit=2"))).await).await;
    assert_eq!(first["items"].as_array().unwrap().len(), 2);
    let cursor = first["nextCursor"].as_str().unwrap();
    let (_, second) = answer(
        app.send(ada.get(&format!("{CONVERSATIONS}?limit=2&cursor={cursor}")))
            .await,
    )
    .await;
    assert_eq!(second["items"][0]["id"], group["id"]);
    assert_eq!(second["nextCursor"], Value::Null);
    for bad in ["limit=0", "cursor=nope"] {
        assert_eq!(
            code(app.send(ada.get(&format!("{CONVERSATIONS}?{bad}"))).await)
                .await
                .0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn conversations_show_five_others_and_a_plain_text_excerpt(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let mut others = Vec::new();
    for name in ["Bo", "Cy", "Dee", "Eve", "Fay", "Gus"] {
        others.push(app.person(name, "member").await);
    }
    let refs: Vec<&Person> = others.iter().collect();
    let group = app.group_chat(&ada, &refs, None).await;
    app.say(
        &ada,
        &group,
        &format!(
            "**Big** news for @[Bo](user:{}):\n\n{}",
            others[0].id,
            "word ".repeat(40)
        ),
    )
    .await;

    let seen = app.conversation(&others[5], &group).await;
    assert_eq!(seen["memberCount"], 7);
    let shown = names(&seen["members"]);
    assert_eq!(shown.len(), 5);
    assert!(
        !shown.contains(&"Gus".to_owned()),
        "never the caller: {shown:?}"
    );
    assert_eq!(shown[0], "Ada Lovelace", "there longest first");
    let excerpt = seen["lastMessage"]["excerpt"].as_str().unwrap();
    assert!(
        excerpt.starts_with("Big news for @Bo: word word"),
        "{excerpt}"
    );
    assert!(excerpt.ends_with('…'));
    assert!(excerpt.chars().count() <= 140);
}

// Unread counts.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unread_counts_follow_the_last_read_marker(db: PgPool) {
    let (app, _) = org(db).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let with_bo = app.direct(&ada, &bo).await;
    let with_cy = app.direct(&ada, &cy).await;
    let first = app.say(&bo, &with_bo, "One").await;
    let second = app.say(&bo, &with_bo, "Two").await;
    app.say(&bo, &with_bo, "Three").await;
    app.say(&cy, &with_cy, "Hi").await;

    assert_eq!(app.conversation(&ada, &with_bo).await["unreadCount"], 3);
    assert_eq!(
        app.conversation(&ada, &with_bo).await["lastReadMessageId"],
        Value::Null
    );
    assert_eq!(
        app.conversation(&bo, &with_bo).await["unreadCount"],
        0,
        "sending marks read"
    );
    assert_eq!(
        app.unread_counts(&ada).await,
        json!({"notifications": 0, "chat": 2})
    );

    let read = |up_to: Value| ada.post(&conversation_uri(&with_bo, "/read")).json(up_to);
    let (status, counts) = answer(app.send(read(json!({"upTo": second["id"]}))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(counts, json!({"notifications": 0, "chat": 2}));
    let seen = app.conversation(&ada, &with_bo).await;
    assert_eq!(
        (
            seen["unreadCount"].clone(),
            seen["lastReadMessageId"].clone()
        ),
        (json!(1), second["id"].clone())
    );
    // The marker never moves back.
    app.send(read(json!({"upTo": first["id"]}))).await;
    assert_eq!(
        app.conversation(&ada, &with_bo).await["lastReadMessageId"],
        second["id"]
    );
    let (_, counts) = answer(app.send(read(json!({}))).await).await;
    assert_eq!(counts, json!({"notifications": 0, "chat": 1}));
    assert_eq!(app.conversation(&ada, &with_bo).await["unreadCount"], 0);

    // Replying reads what came before.
    app.say(&ada, &with_cy, "Hello").await;
    assert_eq!(app.unread_counts(&ada).await["chat"], 0);

    let other = app.say(&cy, &with_cy, "Elsewhere").await;
    let (status, problem) = answer(app.send(read(json!({"upTo": other["id"]}))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"][0]["field"], "upTo");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unread_counts_stop_at_100(db: PgPool) {
    let (app, _) = org(db.clone()).await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.direct(&ada, &bo).await;
    // Past the rate limit, straight in the database.
    sqlx::query(
        "with bumped as (update conversations set last_seq = 120 where id = $1 returning id) \
         insert into chat_messages (id, conversation_id, seq, author_id, body) \
         select uuidv7(), $1, n, $2, 'Message ' || n from generate_series(1, 120) n",
    )
    .bind(id_of(&chat))
    .bind(bo.id)
    .execute(&db)
    .await
    .unwrap();

    assert_eq!(app.conversation(&ada, &chat).await["unreadCount"], 100);
}
