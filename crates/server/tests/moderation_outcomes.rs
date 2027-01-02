//! Moderation outcomes reach people (Eltanin, part 3) over HTTP: each reporter hears their report
//! was reviewed (`report_resolved`), the author hears a moderator removed their content
//! (`content_removed`), and nobody else hears anything; what those notifications show to people
//! who can no longer see the content; and comments a moderator removed staying in their threads
//! as tombstones, with their replies.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::chat::conversation_uri;
use common::engagement::comment_uri;
use common::groups::{Person, answer, code, group_uri, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const NOTIFICATIONS: &str = "/api/v1/me/notifications";
const UNREAD: &str = "/api/v1/me/unread-counts";
const CASES: &str = "/api/v1/moderation/cases";
const QUIET: Duration = Duration::from_millis(300);

async fn org(db: PgPool) -> (TestApp, Person) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    (app, owner)
}

fn spam() -> Value {
    json!({"reason": "spam"})
}

async fn reported(app: &TestApp, call: Call) {
    let (status, body) = answer(app.send(call).await).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

fn report_post(by: &Person, post: &Value) -> Call {
    by.post(&post_uri(post, "/report")).json(spam())
}

fn report_comment(by: &Person, comment: &Value) -> Call {
    by.post(&comment_uri(comment, "/report")).json(spam())
}

fn report_message(by: &Person, conversation: &Value, message: &Value) -> Call {
    by.post(&conversation_uri(
        conversation,
        &format!("/messages/{}/report", id_of(message)),
    ))
    .json(spam())
}

/// The newest case about `content`.
async fn case_about(app: &TestApp, content: &Value) -> Uuid {
    sqlx::query_scalar(
        "select id from moderation_cases where content_id = $1 order by id desc limit 1",
    )
    .bind(id_of(content))
    .fetch_one(&app.db)
    .await
    .unwrap()
}

async fn decide(app: &TestApp, by: &Person, case: Uuid, action: &str) -> Value {
    let (status, body) = answer(
        app.send(
            by.post(&format!("{CASES}/{case}/{action}"))
                .json(json!({"note": "Reviewed against the guidelines."})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn dismiss(app: &TestApp, by: &Person, content: &Value) -> Value {
    decide(app, by, case_about(app, content).await, "dismiss").await
}

async fn remove(app: &TestApp, by: &Person, content: &Value) -> Value {
    decide(app, by, case_about(app, content).await, "remove").await
}

/// `person`'s notifications, newest first (one page of up to 50).
async fn notifications_of(app: &TestApp, person: &Person) -> Vec<Value> {
    let page = app.read(person, &format!("{NOTIFICATIONS}?limit=50")).await;
    page["items"].as_array().expect("items").clone()
}

/// `person`'s moderation notifications, newest first, without their IDs and times.
async fn outcomes_of(app: &TestApp, person: &Person) -> Vec<Value> {
    notifications_of(app, person)
        .await
        .into_iter()
        .filter(|n| n["moderation"].is_object())
        .map(|mut n| {
            let object = n.as_object_mut().unwrap();
            assert!(object.remove("id").unwrap().is_string());
            assert!(object.remove("createdAt").unwrap().is_string());
            n
        })
        .collect()
}

async fn unread(app: &TestApp, person: &Person) -> i64 {
    app.read(person, UNREAD).await["notifications"]
        .as_i64()
        .unwrap()
}

fn group_ref(group: &Value) -> Value {
    json!({"id": group["id"], "name": group["name"], "privacy": group["privacy"]})
}

/// A `report_resolved` notification as listed, without its ID and time.
fn resolved(kind: &str, outcome: &str, group: Value, opens: Opens) -> Value {
    json!({
        "kind": "report_resolved",
        "actor": null,
        "group": group,
        "postId": opens.post,
        "commentId": opens.comment,
        "commentParentId": opens.parent,
        "excerpt": opens.excerpt,
        "moderation": {"contentKind": kind, "outcome": outcome, "contentGone": false},
        "readAt": null,
    })
}

/// A `report_resolved` notification for a removal that found the content gone already (its
/// author deleted it, or it went with its post): "the post is no longer there".
fn resolved_gone(kind: &str, group: Value) -> Value {
    let mut notification = resolved(kind, "removed", group, nothing());
    notification["moderation"]["contentGone"] = json!(true);
    notification
}

/// A `content_removed` notification as listed, without its ID and time.
fn removed(kind: &str, group: Value) -> Value {
    json!({
        "kind": "content_removed",
        "actor": null,
        "group": group,
        "postId": null,
        "commentId": null,
        "commentParentId": null,
        "excerpt": null,
        "moderation": {"contentKind": kind, "outcome": "removed", "contentGone": false},
        "readAt": null,
    })
}

/// What a notification opens, and its excerpt.
#[derive(Default)]
struct Opens {
    post: Value,
    comment: Value,
    parent: Value,
    excerpt: Value,
}

fn nothing() -> Opens {
    Opens {
        post: Value::Null,
        comment: Value::Null,
        parent: Value::Null,
        excerpt: Value::Null,
    }
}

fn the_post(post: &Value, excerpt: &str) -> Opens {
    Opens {
        post: post["id"].clone(),
        excerpt: json!(excerpt),
        ..nothing()
    }
}

async fn leave(app: &TestApp, person: &Person, group: &Value) {
    let (status, body) = code(
        app.send(person.delete(&group_uri(group, &format!("/members/{}", person.id))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
}

// The reporter's notification.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_reporter_hears_a_dismissal_and_can_open_what_they_reported(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let engines = app.group(&cy, "Engines", "open").await;
    app.make_member(&engines, &owner, "member").await;
    app.make_member(&engines, &dee, "member").await;
    let post = app.write(&owner, &engines, "Buy cheap watches").await;
    reported(&app, report_post(&ana, &post)).await;
    reported(&app, report_post(&ben, &post)).await;

    dismiss(&app, &cy, &post).await;

    let expected = resolved(
        "post",
        "dismissed",
        group_ref(&engines),
        the_post(&post, "Buy cheap watches"),
    );
    assert_eq!(
        outcomes_of(&app, &ana).await,
        std::slice::from_ref(&expected)
    );
    assert_eq!(outcomes_of(&app, &ben).await, [expected]);
    assert_eq!(unread(&app, &ana).await, 1);
    // Not the moderator, the author or the group's other members.
    for person in [&cy, &owner, &dee] {
        assert_eq!(outcomes_of(&app, person).await, Vec::<Value>::new());
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removal_tells_reporters_without_opening_anything_and_tells_the_author(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let engines = app.group(&cy, "Engines", "open").await;
    app.make_member(&engines, &dee, "member").await;
    app.make_member(&engines, &ben, "member").await;
    let post = app.write(&dee, &engines, "A post").await;
    let comment = app.comment(&ben, &post, "A rude comment").await;
    reported(&app, report_comment(&ana, &comment)).await;
    reported(&app, report_comment(&owner, &comment)).await;

    remove(&app, &cy, &comment).await;

    let told = resolved("comment", "removed", group_ref(&engines), nothing());
    assert_eq!(outcomes_of(&app, &ana).await, std::slice::from_ref(&told));
    assert_eq!(outcomes_of(&app, &owner).await, [told]);
    assert_eq!(
        outcomes_of(&app, &ben).await,
        [removed("comment", group_ref(&engines))],
        "the author hears it, with no reporter, moderator or note"
    );
    assert_eq!(unread(&app, &ben).await, 1);
    // Not the moderator, nor the post's author, nor the group's other members.
    for person in [&cy, &dee] {
        assert_eq!(outcomes_of(&app, person).await, Vec::<Value>::new());
    }
    let listed = serde_json::to_string(&notifications_of(&app, &ben).await).unwrap();
    for hidden in ["Reviewed against", "Ana", "Cy", &ana.id.to_string()] {
        assert!(!listed.contains(hidden), "{hidden} in {listed}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_moderator_is_never_told_even_about_what_they_reported(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let admin = app.person("Ada", "admin").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;
    reported(&app, report_post(&ana, &post)).await;
    reported(&app, report_post(&admin, &post)).await;

    remove(&app, &admin, &post).await;

    assert_eq!(outcomes_of(&app, &admin).await, Vec::<Value>::new());
    assert_eq!(outcomes_of(&app, &ana).await.len(), 1);
    assert_eq!(outcomes_of(&app, &owner).await.len(), 1, "the author");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reporters_hear_once_per_case(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let admin = app.person("Ada", "admin").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;
    reported(&app, report_post(&ana, &post)).await;
    dismiss(&app, &admin, &post).await;
    assert_eq!(outcomes_of(&app, &ana).await.len(), 1);

    // Reported again after the decision: a new case, and a new notification when it's decided.
    reported(&app, report_post(&ana, &post)).await;
    dismiss(&app, &admin, &post).await;

    assert_eq!(outcomes_of(&app, &ana).await.len(), 2);
    let per_case: Vec<(Uuid, i64)> = sqlx::query_as(
        "select case_id, count(*) from notifications where recipient_id = $1 group by case_id",
    )
    .bind(ana.id)
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert!(
        per_case.iter().all(|(_, count)| *count == 1),
        "{per_case:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_dismissed_reply_opens_in_its_thread(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    let top = app.comment(&owner, &post, "A comment").await;
    let reply = app.reply(&owner, &post, &top, "A **sharp** reply").await;
    reported(&app, report_comment(&ana, &reply)).await;

    dismiss(&app, &app.person("Ada", "admin").await, &reply).await;

    assert_eq!(
        outcomes_of(&app, &ana).await,
        [resolved(
            "comment",
            "dismissed",
            group_ref(&company),
            Opens {
                post: post["id"].clone(),
                comment: reply["id"].clone(),
                parent: top["id"].clone(),
                excerpt: json!("A sharp reply"),
            },
        )]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reporters_who_lost_access_get_no_link_or_excerpt(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let closed = app.group(&cy, "Engines", "closed").await;
    let secret = app.group(&cy, "Skunkworks", "secret").await;
    for group in [&closed, &secret] {
        app.make_member(group, &ana, "member").await;
        app.make_member(group, &ben, "member").await;
    }
    let in_closed = app.write(&cy, &closed, "Closed words").await;
    let in_secret = app.write(&cy, &secret, "Secret words").await;
    let deleted_later = app.write(&cy, &closed, "Soon deleted").await;
    reported(&app, report_post(&ana, &in_closed)).await;
    reported(&app, report_post(&ana, &in_secret)).await;
    reported(&app, report_post(&ben, &deleted_later)).await;
    leave(&app, &ana, &closed).await;
    leave(&app, &ana, &secret).await;
    let (status, _) = code(app.send(cy.delete(&post_uri(&deleted_later, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    for post in [&in_closed, &in_secret, &deleted_later] {
        dismiss(&app, &owner, post).await;
    }

    assert_eq!(
        outcomes_of(&app, &ana).await,
        [
            // A secret group she left: not even its name.
            resolved("post", "dismissed", Value::Null, nothing()),
            // A closed group she left: its name, which anyone sees, but not its posts.
            resolved("post", "dismissed", group_ref(&closed), nothing()),
        ]
    );
    let listed = serde_json::to_string(&notifications_of(&app, &ana).await).unwrap();
    assert!(!listed.contains("Skunkworks"), "{listed}");
    assert!(!listed.contains(&secret["id"].as_str().unwrap().to_owned()));
    assert_eq!(
        outcomes_of(&app, &ben).await,
        [resolved("post", "dismissed", group_ref(&closed), nothing())],
        "the post was deleted since"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_groups_name_is_left_out(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let cy = app.person("Cy", "member").await;
    let design = app.group(&cy, "Design", "open").await;
    let post = app.write(&cy, &design, "A post").await;
    reported(&app, report_post(&ana, &post)).await;
    remove(&app, &owner, &post).await;
    let (status, body) = answer(
        app.send(
            owner
                .post(&format!("/api/v1/admin/groups/{}/delete", id_of(&design)))
                .json(json!({"confirmName": "Design"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    assert_eq!(
        outcomes_of(&app, &ana).await,
        [resolved("post", "removed", Value::Null, nothing())]
    );
    assert_eq!(
        outcomes_of(&app, &cy).await,
        [removed("post", Value::Null)],
        "a moderator removed your post in a group"
    );
}

/// What the notification shows is decided each time it's listed, not when it's written: leaving
/// a secret group after the decision takes the group, the link and the excerpt away from what was
/// already shown, for the reporter and for the author.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn leaving_a_secret_group_after_the_decision_hides_what_it_showed(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let secret = app.group(&cy, "Skunkworks", "secret").await;
    app.make_member(&secret, &ana, "member").await;
    app.make_member(&secret, &ben, "member").await;
    let kept = app.write(&ben, &secret, "Quokkaflux launch plans").await;
    let gone = app.write(&ben, &secret, "Zebrafrost rumours").await;
    reported(&app, report_post(&ana, &kept)).await;
    reported(&app, report_post(&ana, &gone)).await;
    dismiss(&app, &owner, &kept).await;
    remove(&app, &owner, &gone).await;

    // While they're in it: the group, and for the dismissal the post and its words.
    assert_eq!(
        outcomes_of(&app, &ana).await,
        [
            resolved("post", "removed", group_ref(&secret), nothing()),
            resolved(
                "post",
                "dismissed",
                group_ref(&secret),
                the_post(&kept, "Quokkaflux launch plans")
            ),
        ]
    );
    assert_eq!(
        outcomes_of(&app, &ben).await,
        [removed("post", group_ref(&secret))]
    );

    leave(&app, &ana, &secret).await;
    leave(&app, &ben, &secret).await;

    assert_eq!(
        outcomes_of(&app, &ana).await,
        [
            resolved("post", "removed", Value::Null, nothing()),
            resolved("post", "dismissed", Value::Null, nothing()),
        ]
    );
    assert_eq!(
        outcomes_of(&app, &ben).await,
        [removed("post", Value::Null)],
        "a moderator removed your post in a group"
    );
    for person in [&ana, &ben] {
        let listed = app.read(person, &format!("{NOTIFICATIONS}?limit=50")).await;
        let listed = serde_json::to_string(&listed).unwrap();
        for hidden in [
            "Skunkworks",
            secret["id"].as_str().unwrap(),
            kept["id"].as_str().unwrap(),
            "Quokkaflux",
            "Zebrafrost",
        ] {
            assert!(!listed.contains(hidden), "{hidden} in {listed}");
        }
    }
}

// The author's notification.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_secret_group_is_named_to_an_author_still_in_it(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let secret = app.group(&cy, "Skunkworks", "secret").await;
    app.make_member(&secret, &ana, "member").await;
    app.make_member(&secret, &ben, "member").await;
    let stays = app.write(&ana, &secret, "Ana stays").await;
    let leaves = app.write(&ben, &secret, "Ben leaves").await;
    reported(&app, report_post(&cy, &stays)).await;
    reported(&app, report_post(&cy, &leaves)).await;
    leave(&app, &ben, &secret).await;

    remove(&app, &owner, &stays).await;
    remove(&app, &owner, &leaves).await;

    assert_eq!(
        outcomes_of(&app, &ana).await,
        [removed("post", group_ref(&secret))]
    );
    assert_eq!(
        outcomes_of(&app, &ben).await,
        [removed("post", Value::Null)]
    );
    let listed = serde_json::to_string(&notifications_of(&app, &ben).await).unwrap();
    assert!(!listed.contains("Skunkworks"), "{listed}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_author_is_not_told_when_the_content_was_gone_already(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let engines = app.group(&ben, "Engines", "open").await;
    app.make_member(&engines, &owner, "member").await;
    let deleted = app.write(&ben, &engines, "Ben deletes this").await;
    let post = app.write(&owner, &engines, "A post").await;
    let comment = app.comment(&ben, &post, "Gone with its post").await;
    reported(&app, report_post(&ana, &deleted)).await;
    reported(&app, report_comment(&ana, &comment)).await;
    let (status, _) = code(app.send(ben.delete(&post_uri(&deleted, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = code(app.send(owner.delete(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let admin = app.person("Ada", "admin").await;
    remove(&app, &admin, &deleted).await;
    remove(&app, &admin, &comment).await;

    assert_eq!(outcomes_of(&app, &ben).await, Vec::<Value>::new());
    // The reporter still hears what came of it: it's no longer there, rather than removed.
    assert_eq!(
        outcomes_of(&app, &ana).await,
        [
            resolved_gone("comment", group_ref(&engines)),
            resolved_gone("post", group_ref(&engines)),
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn dismissing_tells_the_author_nothing(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let engines = app.group(&ben, "Engines", "open").await;
    let post = app.write(&ben, &engines, "A post").await;
    reported(&app, report_post(&ana, &post)).await;

    dismiss(&app, &owner, &post).await;

    assert_eq!(outcomes_of(&app, &ben).await, Vec::<Value>::new());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn chat_message_outcomes_name_no_group_and_open_nothing(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let chat = app.group_chat(&ben, &[&ana], None).await;
    let kept = app.say(&ben, &chat, "Borderline").await;
    let rude = app.say(&ben, &chat, "Something rude").await;
    reported(&app, report_message(&ana, &chat, &kept)).await;
    reported(&app, report_message(&ana, &chat, &rude)).await;

    dismiss(&app, &owner, &kept).await;
    remove(&app, &owner, &rude).await;

    assert_eq!(
        outcomes_of(&app, &ana).await,
        [
            resolved("message", "removed", Value::Null, nothing()),
            resolved("message", "dismissed", Value::Null, nothing()),
        ]
    );
    assert_eq!(
        outcomes_of(&app, &ben).await,
        [removed("message", Value::Null)]
    );
}

// Both.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn they_always_show_count_as_unread_and_mark_read(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    reported(&app, report_post(&ana, &post)).await;
    dismiss(&app, &app.person("Ada", "admin").await, &post).await;
    // The post goes after the decision: other kinds would hide; this one stays, without a link.
    let (status, _) = code(app.send(owner.delete(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let listed = notifications_of(&app, &ana).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["postId"], Value::Null);
    assert_eq!(unread(&app, &ana).await, 1);
    let id = listed[0]["id"].as_str().unwrap();
    let (status, counts) = answer(
        app.send(ana.post(&format!("{NOTIFICATIONS}/{id}/read")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{counts}");
    assert_eq!(counts["notifications"], 0);
    assert!(notifications_of(&app, &ana).await[0]["readAt"].is_string());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivated_people_are_not_told(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let engines = app.group(&ben, "Engines", "open").await;
    let post = app.write(&ben, &engines, "A post").await;
    reported(&app, report_post(&ana, &post)).await;
    app.deactivate(&ana).await;
    app.deactivate(&ben).await;

    remove(&app, &owner, &post).await;

    let stored: i64 =
        sqlx::query_scalar("select count(*) from notifications where case_id is not null")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(stored, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_schema_ties_the_case_kinds_to_a_case_and_no_actor(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    reported(&app, report_post(&ana, &post)).await;
    let case = case_about(&app, &post).await;
    let insert =
        |kind: &'static str, actor: Option<Uuid>, post: Option<Uuid>, case: Option<Uuid>| {
            let db = app.db.clone();
            let recipient = ana.id;
            async move {
                sqlx::query(
                    "insert into notifications (recipient_id, kind, actor_id, post_id, case_id) \
                 values ($1, $2, $3, $4, $5)",
                )
                .bind(recipient)
                .bind(kind)
                .bind(actor)
                .bind(post)
                .bind(case)
                .execute(&db)
                .await
                .map(drop)
            }
        };
    let post_id = Some(id_of(&post));
    // The case kinds: a case, and nobody named.
    assert!(
        insert("report_resolved", Some(owner.id), None, Some(case))
            .await
            .is_err()
    );
    assert!(
        insert("report_resolved", None, post_id, None)
            .await
            .is_err()
    );
    assert!(
        insert("report_resolved", None, post_id, Some(case))
            .await
            .is_err()
    );
    // The other kinds: never a case, always someone.
    assert!(
        insert("post_mention", Some(owner.id), post_id, Some(case))
            .await
            .is_err()
    );
    assert!(insert("post_mention", None, post_id, None).await.is_err());
    // Only a reporter's notification says the content was gone already.
    let gone = sqlx::query(
        "insert into notifications (recipient_id, kind, case_id, content_gone) \
         values ($1, 'content_removed', $2, true)",
    )
    .bind(ana.id)
    .bind(case)
    .execute(&app.db)
    .await;
    assert!(gone.is_err());
    // One per person per case.
    insert("report_resolved", None, None, Some(case))
        .await
        .unwrap();
    assert!(
        insert("report_resolved", None, None, Some(case))
            .await
            .is_err()
    );
    insert("post_mention", Some(owner.id), post_id, None)
        .await
        .unwrap();
}

// Realtime.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_told_hears_notification_created_and_nobody_else(db: PgPool) {
    use common::realtime::{TestServer, app_with, test_limits};
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let engines = app.group(&ben, "Engines", "open").await;
    let post = app.write(&ben, &engines, "A post").await;
    let chat = app.group_chat(&ben, &[&ana, &cy], None).await;
    let message = app.say(&ben, &chat, "Borderline").await;
    reported(&app, report_post(&ana, &post)).await;
    reported(&app, report_message(&ana, &chat, &message)).await;
    let server = TestServer::start(&app).await;
    let mut anas = server.ready(&ana).await;
    let mut bens = server.ready(&ben).await;
    let mut cys = server.ready(&cy).await;
    let mut owners = server.ready(&owner).await;
    let mut later = server.connect(&ana).await;
    let cursor = later.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    later.close().await;

    remove(&app, &owner, &post).await;

    // Everyone reads the open group, so everyone hears the post go, first.
    for socket in [&mut anas, &mut bens, &mut cys, &mut owners] {
        assert_eq!(socket.event("post.deleted").await["postId"], post["id"]);
    }
    let told = |event: Value, kind: &str| {
        assert_eq!(event["kind"], kind, "{event}");
        assert!(event["notificationId"].is_string(), "{event}");
    };
    told(anas.event("notification.created").await, "report_resolved");
    told(bens.event("notification.created").await, "content_removed");

    // Dismissing a chat message's case: no group, and the stream is woken.
    dismiss(&app, &owner, &message).await;
    told(anas.event("notification.created").await, "report_resolved");

    cys.assert_quiet(QUIET).await;
    owners.assert_quiet(QUIET).await;
    bens.assert_quiet(QUIET).await;

    // Replayed, the same, and nothing else before the replay ends.
    server.caught_up().await;
    let mut anas = server.connect_after(&ana, Some(&cursor)).await;
    assert_eq!(anas.event("post.deleted").await["postId"], post["id"]);
    told(anas.event("notification.created").await, "report_resolved");
    told(anas.event("notification.created").await, "report_resolved");
    let mut bens = server.connect_after(&ben, Some(&cursor)).await;
    assert_eq!(bens.event("post.deleted").await["postId"], post["id"]);
    told(bens.event("notification.created").await, "content_removed");
    let mut cys = server.connect_after(&cy, Some(&cursor)).await;
    assert_eq!(cys.event("post.deleted").await["postId"], post["id"]);
    for socket in [&mut anas, &mut bens, &mut cys] {
        socket.expect("ready").await;
    }
}

// Comment tombstones.

/// A post in an open group with a comment by Ben that has two replies (by Dee, a member, and the
/// owner) and a fine comment after it; Ana reports Ben's comment and Cy, the group's admin,
/// removes it.
struct Thread {
    engines: Value,
    post: Value,
    rude: Value,
    dees: Value,
    owners: Value,
    fine: Value,
}

async fn removed_thread(app: &TestApp, owner: &Person, people: [&Person; 4]) -> Thread {
    let [ana, ben, cy, dee] = people;
    let engines = app.group(cy, "Engines", "open").await;
    for person in [ben, dee, owner] {
        app.make_member(&engines, person, "member").await;
    }
    let post = app.write(cy, &engines, "A post").await;
    let rude = app.comment(ben, &post, "A rude comment").await;
    let dees = app
        .reply(dee, &post, &rude, "Dee disagrees about quokkas")
        .await;
    let owners = app.reply(owner, &post, &rude, "So does the owner").await;
    let fine = app.comment(dee, &post, "A fine comment").await;
    reported(app, report_comment(ana, &rude)).await;
    remove(app, cy, &rude).await;
    Thread {
        engines,
        post,
        rude,
        dees,
        owners,
        fine,
    }
}

fn nobody_may() -> Value {
    json!({"canEdit": false, "canDelete": false, "canReply": false, "canReact": false})
}

async fn replies_to(app: &TestApp, viewer: &Person, comment: &Value) -> Vec<Value> {
    app.read(viewer, &comment_uri(comment, "/replies")).await["items"]
        .as_array()
        .unwrap()
        .clone()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removed_comment_stays_in_its_thread_as_a_tombstone_with_its_replies(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let t = removed_thread(&app, &owner, [&ana, &ben, &cy, &dee]).await;

    let page = app.read(&dee, &post_uri(&t.post, "/comments")).await;
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{page}");
    assert_eq!(
        items[0],
        json!({
            "id": t.rude["id"],
            "postId": t.post["id"],
            "parentId": null,
            "author": t.rude["author"],
            "body": "",
            "createdAt": t.rude["createdAt"],
            "editedAt": null,
            "replyCount": 2,
            "reactions": common::engagement::no_reactions(),
            "viewer": nobody_may(),
            "removedByModerator": true,
        })
    );
    assert_eq!(items[1]["id"], t.fine["id"]);
    assert_eq!(items[1]["removedByModerator"], false);
    assert_eq!(page["total"], 2, "the tombstone has its place in the list");

    // Its replies stay, as they were, but the thread takes no new ones.
    let replies = replies_to(&app, &dee, &t.rude).await;
    assert_eq!(
        common::groups::ids(&json!(replies)),
        [
            t.dees["id"].as_str().unwrap(),
            t.owners["id"].as_str().unwrap()
        ]
    );
    assert_eq!(replies[0]["body"], "Dee disagrees about quokkas");
    assert_eq!(replies[0]["removedByModerator"], false);
    assert_eq!(
        replies[0]["viewer"],
        json!({"canEdit": true, "canDelete": true, "canReply": false, "canReact": true})
    );
    for parent in [&t.rude, &t.dees] {
        let (status, body) = code(
            app.send(
                dee.post(&post_uri(&t.post, "/comments"))
                    .json(json!({"body": "Me too", "parentId": parent["id"]})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }

    // The post counts the comments people can read: the fine one and the two replies.
    assert_eq!(
        app.read(&ana, &post_uri(&t.post, "")).await["commentCount"],
        3
    );
    assert_eq!(t.engines["name"], "Engines");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replies_under_a_tombstone_stay_live(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let t = removed_thread(&app, &owner, [&ana, &ben, &cy, &dee]).await;

    // Reacted to, edited, reported and found, as before.
    let (status, body) = answer(
        app.send(dee.put(
            &comment_uri(&t.owners, "/reaction"),
            json!({"type": "like"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = answer(
        app.send(dee.patch(
            &comment_uri(&t.dees, ""),
            json!({"body": "Dee still disagrees about quokkas"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    reported(&app, report_comment(&ana, &t.owners)).await;
    let case = case_about(&app, &t.owners).await;
    let admin = app.person("Ada", "admin").await;
    let opened = app.read(&admin, &format!("{CASES}/{case}")).await;
    assert_eq!(opened["live"]["state"], "visible", "{opened}");
    assert_eq!(opened["live"]["commentParentId"], t.rude["id"]);
    let found = app
        .read(&ana, "/api/v1/search?type=comments&q=quokkas")
        .await;
    assert_eq!(found["items"][0]["comment"]["id"], t.dees["id"], "{found}");

    // Ben heard of the replies to his comment; those notifications still show.
    let bens: Vec<String> = notifications_of(&app, &ben)
        .await
        .iter()
        .filter(|n| n["kind"] == "comment_reply")
        .map(|n| n["commentId"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(bens.len(), 2, "{bens:?}");

    // Deleted by its author: it goes, and the thread counts one fewer.
    let (status, _) = code(app.send(dee.delete(&comment_uri(&t.dees, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(replies_to(&app, &ana, &t.rude).await.len(), 1);
    let page = app.read(&ana, &post_uri(&t.post, "/comments")).await;
    assert_eq!(page["items"][0]["replyCount"], 1);
    assert_eq!(
        app.read(&ana, &post_uri(&t.post, "")).await["commentCount"],
        2
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removed_reply_is_a_tombstone_in_its_thread(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    let top = app.comment(&owner, &post, "A comment").await;
    let rude = app.reply(&ben, &post, &top, "A rude reply").await;
    let after = app.reply(&owner, &post, &top, "A kind reply").await;
    reported(&app, report_comment(&ana, &rude)).await;

    remove(&app, &owner, &rude).await;

    let replies = replies_to(&app, &ana, &top).await;
    assert_eq!(replies.len(), 2);
    assert_eq!(replies[0]["id"], rude["id"]);
    assert_eq!(replies[0]["body"], "");
    assert_eq!(replies[0]["author"], rude["author"]);
    assert_eq!(replies[0]["removedByModerator"], true);
    assert_eq!(replies[0]["viewer"], nobody_may());
    assert_eq!(replies[1]["id"], after["id"]);
    let page = app.read(&ana, &post_uri(&post, "/comments")).await;
    assert_eq!(page["items"][0]["replyCount"], 2, "what the thread shows");
    assert_eq!(
        app.read(&ana, &post_uri(&post, "")).await["commentCount"],
        2,
        "the comment and the kind reply"
    );
    // A tombstone takes no reactions, and isn't found.
    let (status, _) = code(
        app.send(ana.put(&comment_uri(&rude, "/reaction"), json!({"type": "like"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let found = app.read(&ana, "/api/v1/search?type=comments&q=rude").await;
    assert_eq!(found["items"], json!([]), "{found}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_comment_its_author_deleted_still_goes_with_its_replies(db: PgPool) {
    let (app, owner) = org(db).await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    let top = app.comment(&ben, &post, "Ben's comment").await;
    app.reply(&owner, &post, &top, "A reply").await;
    let kept = app.comment(&owner, &post, "Another comment").await;

    let (status, _) = code(app.send(ben.delete(&comment_uri(&top, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let page = app.read(&owner, &post_uri(&post, "/comments")).await;
    assert_eq!(
        common::groups::ids(&page["items"]),
        [kept["id"].as_str().unwrap()]
    );
    assert_eq!(page["total"], 1);
    let (status, _) = code(app.send(owner.get(&comment_uri(&top, "/replies"))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        app.read(&owner, &post_uri(&post, "")).await["commentCount"],
        1
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comment_deleted_says_whether_a_moderator_removed_it(db: PgPool) {
    use common::realtime::{TestServer, app_with, test_limits};
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    let rude = app.comment(&ben, &post, "A rude comment").await;
    let reply = app.reply(&owner, &post, &rude, "A reply").await;
    let own = app.comment(&ben, &post, "Ben deletes this").await;
    reported(&app, report_comment(&ana, &rude)).await;
    let server = TestServer::start(&app).await;
    let mut owners = server.ready(&owner).await;
    let mut later = server.connect(&owner).await;
    let cursor = later.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    later.close().await;

    let admin = app.person("Ada", "admin").await;
    remove(&app, &admin, &rude).await;
    let removal = json!({
        "commentId": rude["id"],
        "postId": post["id"],
        "groupId": company["id"],
        "commentCount": 2,
        "removedByModerator": true,
    });
    assert_eq!(owners.event("comment.deleted").await, removal);
    // A reply under the tombstone is still live: its reactions are heard.
    let (status, _) = code(
        app.send(ben.put(&comment_uri(&reply, "/reaction"), json!({"type": "like"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        owners.event("reactions.changed").await["commentId"],
        reply["id"]
    );
    let (status, _) = code(app.send(ben.delete(&comment_uri(&own, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let deletion = json!({
        "commentId": own["id"],
        "postId": post["id"],
        "groupId": company["id"],
        "commentCount": 1,
        "removedByModerator": false,
    });
    assert_eq!(owners.event("comment.deleted").await, deletion);

    // Replayed, the same, with the post's count as it is by then.
    server.caught_up().await;
    let mut replayed = server.connect_after(&owner, Some(&cursor)).await;
    let mut now = removal;
    now["commentCount"] = json!(1);
    assert_eq!(replayed.event("comment.deleted").await, now);
}
