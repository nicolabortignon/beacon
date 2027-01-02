//! Notifications (Alnilam): mentions in posts and comments, comments on your posts, replies to
//! your comments and closed polls; who is told and who isn't; dedupe; what's hidden once content
//! is deleted or out of reach; `GET /me/notifications`, `GET /me/unread-counts`, marking read,
//! and the 90-day retention.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use beacon_server::{cleanup, jobs};
use common::accounts::{Call, TestApp};
use common::engagement::{comment_uri, from_now};
use common::groups::{
    Person, answer, code, group_uri, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::Duration;
use uuid::Uuid;

const NOTIFICATIONS: &str = "/api/v1/me/notifications";
const UNREAD: &str = "/api/v1/me/unread-counts";

/// Everyone's notifications, newest first (one page of up to 50).
async fn notifications_of(app: &TestApp, person: &Person) -> Vec<Value> {
    let page = app.read(person, &format!("{NOTIFICATIONS}?limit=50")).await;
    page["items"].as_array().expect("items").clone()
}

/// `(kind, actor's name)` of each of `person`'s notifications, newest first.
async fn kinds_of(app: &TestApp, person: &Person) -> Vec<(String, String)> {
    notifications_of(app, person)
        .await
        .iter()
        .map(|n| {
            (
                n["kind"].as_str().unwrap().to_owned(),
                n["actor"]["displayName"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn told(kinds: &[(&str, &str)]) -> Vec<(String, String)> {
    kinds
        .iter()
        .map(|(kind, actor)| ((*kind).to_owned(), (*actor).to_owned()))
        .collect()
}

/// `person`'s unread notifications, as `GET /me/unread-counts` counts them.
async fn unread(app: &TestApp, person: &Person) -> i64 {
    let counts = app.read(person, UNREAD).await;
    assert_eq!(counts["chat"], 0, "{counts}");
    counts["notifications"].as_i64().unwrap()
}

/// How many notifications are stored for `person`, shown or not.
async fn stored_for(app: &TestApp, person: &Person) -> i64 {
    sqlx::query_scalar("select count(*) from notifications where recipient_id = $1")
        .bind(person.id)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

fn mention(person: &Person, name: &str) -> String {
    format!("@[{name}](user:{})", person.id)
}

fn vote(by: &Person, post: &Value, option: usize) -> Call {
    by.put(
        &post_uri(post, "/poll/votes"),
        json!({"optionIds": [post["poll"]["options"][option]["id"]]}),
    )
}

async fn send_ok(app: &TestApp, call: Call) -> Value {
    let (status, body) = answer(app.send(call).await).await;
    assert!(status.is_success(), "{status}: {body}");
    body
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_mention_in_a_post_tells_whoever_is_mentioned(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let post = app
        .write(
            &ada,
            &group,
            &format!("Thanks {} for the **notes**!", mention(&bo, "Bo Member")),
        )
        .await;

    let list = notifications_of(&app, &bo).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let notification = &list[0];
    assert!(notification["id"].as_str().unwrap().parse::<Uuid>().is_ok());
    assert!(notification["createdAt"].is_string());
    let mut fields = notification.clone();
    for field in ["id", "createdAt"] {
        fields.as_object_mut().unwrap().remove(field);
    }
    assert_eq!(
        fields,
        json!({
            "kind": "post_mention",
            "actor": {
                "id": ada.id, "displayName": "Ada Lovelace", "jobTitle": null, "department": null,
                "photo": null,
            },
            "group": {"id": group["id"], "name": "Engines", "privacy": "open"},
            "postId": post["id"],
            "commentId": null,
            "commentParentId": null,
            "excerpt": "Thanks @Bo Member for the notes!",
            "moderation": null,
            "readAt": null,
        })
    );
    assert_eq!(unread(&app, &bo).await, 1);
    assert!(notifications_of(&app, &ada).await.is_empty());
    assert_eq!(unread(&app, &ada).await, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_tell_the_posts_author_and_whoever_they_mention(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy] {
        app.make_member(&group, person, "member").await;
    }
    let post = app.write(&ada, &group, "Plans for the week").await;

    let comment = app
        .comment(
            &cy,
            &post,
            &format!("Ask {} about _Tuesday_", mention(&bo, "Bo")),
        )
        .await;

    let for_ada = notifications_of(&app, &ada).await;
    assert_eq!(for_ada.len(), 1, "{for_ada:?}");
    assert_eq!(for_ada[0]["kind"], "post_comment");
    assert_eq!(for_ada[0]["actor"]["id"], json!(cy.id));
    assert_eq!(for_ada[0]["postId"], post["id"]);
    assert_eq!(for_ada[0]["commentId"], comment["id"]);
    assert_eq!(for_ada[0]["commentParentId"], Value::Null);
    assert_eq!(for_ada[0]["excerpt"], "Ask @Bo about Tuesday");
    let for_bo = notifications_of(&app, &bo).await;
    assert_eq!(for_bo.len(), 1, "{for_bo:?}");
    assert_eq!(for_bo[0]["kind"], "comment_mention");
    assert_eq!(for_bo[0]["commentId"], comment["id"]);
    assert_eq!(for_bo[0]["excerpt"], "Ask @Bo about Tuesday");
    assert!(notifications_of(&app, &cy).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replies_tell_the_threads_author_and_whoever_was_answered(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy, &dee] {
        app.make_member(&group, person, "member").await;
    }
    let post = app.write(&ada, &group, "Plans").await;
    let top = app.comment(&bo, &post, "First").await;

    let reply = app.reply(&cy, &post, &top, "Second").await;

    let for_bo = notifications_of(&app, &bo).await;
    assert_eq!(for_bo.len(), 1, "{for_bo:?}");
    assert_eq!(for_bo[0]["kind"], "comment_reply");
    assert_eq!(for_bo[0]["actor"]["id"], json!(cy.id));
    assert_eq!(for_bo[0]["commentId"], reply["id"]);
    assert_eq!(for_bo[0]["commentParentId"], top["id"]);
    assert_eq!(for_bo[0]["excerpt"], "Second");

    // A reply to a reply joins the top-level comment's thread: both its author and the author
    // of the reply answered are told.
    let answer_to_reply = app.reply(&dee, &post, &reply, "Third").await;
    assert_eq!(answer_to_reply["parentId"], top["id"]);
    for person in [&bo, &cy] {
        let list = notifications_of(&app, person).await;
        assert_eq!(list[0]["kind"], "comment_reply", "{list:?}");
        assert_eq!(list[0]["actor"]["id"], json!(dee.id));
        assert_eq!(list[0]["commentId"], answer_to_reply["id"]);
        assert_eq!(list[0]["commentParentId"], top["id"]);
    }
    // The post's author hears of every comment, replies included.
    assert_eq!(
        kinds_of(&app, &ada).await,
        told(&[
            ("post_comment", "Dee"),
            ("post_comment", "Cy"),
            ("post_comment", "Bo"),
        ])
    );
    assert!(notifications_of(&app, &dee).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn closing_a_poll_tells_everyone_who_voted_but_whoever_closed_it(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let mo = app.person("Mo", "member").await;
    let quiet = app.person("Quiet", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy, &quiet] {
        app.make_member(&group, person, "member").await;
    }
    app.make_member(&group, &mo, "moderator").await;
    let post = app
        .write_poll(
            &ada,
            &group,
            "Lunch on *Friday*?",
            json!({"options": ["Pizza", "Salad"], "closesAt": from_now(Duration::hours(1))}),
        )
        .await;
    for person in [&ada, &bo, &cy, &mo] {
        send_ok(&app, vote(person, &post, 0)).await;
    }

    send_ok(&app, mo.post(&post_uri(&post, "/poll/close"))).await;

    for person in [&ada, &bo, &cy] {
        let list = notifications_of(&app, person).await;
        assert_eq!(list.len(), 1, "{list:?}");
        assert_eq!(list[0]["kind"], "poll_closed");
        assert_eq!(list[0]["actor"]["id"], json!(mo.id));
        assert_eq!(list[0]["postId"], post["id"]);
        assert_eq!(list[0]["commentId"], Value::Null);
        assert_eq!(list[0]["excerpt"], "Lunch on Friday?");
    }
    assert!(notifications_of(&app, &mo).await.is_empty(), "closed it");
    assert!(
        notifications_of(&app, &quiet).await.is_empty(),
        "didn't vote"
    );
    // Its job, once its closing time has passed, finds it closed by hand and tells nobody.
    sqlx::query("update polls set closes_at = now() - interval '1 minute' where post_id = $1")
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update jobs set run_at = now() where kind = 'poll.notify_closed'")
        .execute(&app.db)
        .await
        .unwrap();
    assert!(jobs::run_next_job(&app.state, &app.db).await.unwrap());
    let left: i64 = sqlx::query_scalar("select count(*) from jobs")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(left, 0, "done");
    assert_eq!(notifications_of(&app, &bo).await.len(), 1);
    assert!(notifications_of(&app, &mo).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_poll_closing_by_itself_tells_its_voters_as_its_author(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy] {
        app.make_member(&group, person, "member").await;
    }
    let post = app
        .write_poll(
            &ada,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"], "closesAt": from_now(Duration::hours(1))}),
        )
        .await;
    for person in [&ada, &bo, &cy] {
        send_ok(&app, vote(person, &post, 1)).await;
    }
    // The job waits for the closing time.
    let due: bool = sqlx::query_scalar(
        "select run_at = p.closes_at from jobs j join polls p on p.post_id = (j.payload->>'post')::uuid \
         where j.kind = 'poll.notify_closed' and j.dedupe_key = $1",
    )
    .bind(id_of(&post).to_string())
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(due, "due when the poll closes");
    assert!(!jobs::run_next_job(&app.state, &app.db).await.unwrap());
    assert!(notifications_of(&app, &bo).await.is_empty());

    // Early, it's put off until the closing time.
    sqlx::query("update jobs set run_at = now() where kind = 'poll.notify_closed'")
        .execute(&app.db)
        .await
        .unwrap();
    assert!(jobs::run_next_job(&app.state, &app.db).await.unwrap());
    assert!(notifications_of(&app, &bo).await.is_empty());
    let (run_at_is_closing, attempts): (bool, i32) = sqlx::query_as(
        "select j.run_at >= p.closes_at, j.attempts from jobs j \
         join polls p on p.post_id = (j.payload->>'post')::uuid where j.kind = 'poll.notify_closed'",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(run_at_is_closing);
    assert_eq!(attempts, 0, "being put off isn't an attempt");

    sqlx::query("update polls set closes_at = now() - interval '1 minute' where post_id = $1")
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update jobs set run_at = now() where kind = 'poll.notify_closed'")
        .execute(&app.db)
        .await
        .unwrap();
    while jobs::run_next_job(&app.state, &app.db).await.unwrap() {}

    for person in [&bo, &cy] {
        let list = notifications_of(&app, person).await;
        assert_eq!(list.len(), 1, "{list:?}");
        assert_eq!(list[0]["kind"], "poll_closed");
        assert_eq!(list[0]["actor"]["id"], json!(ada.id), "as its author");
    }
    assert!(
        notifications_of(&app, &ada).await.is_empty(),
        "its author set the time"
    );
    let left: i64 = sqlx::query_scalar("select count(*) from jobs")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(left, 0, "done");
    // Closing it by hand now changes nothing.
    send_ok(&app, ada.post(&post_uri(&post, "/poll/close"))).await;
    assert_eq!(notifications_of(&app, &bo).await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_is_told_about_their_own_actions(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let post = app
        .write(
            &ada,
            &group,
            &format!("Note to self, {}", mention(&ada, "Ada")),
        )
        .await;
    let comment = app
        .comment(&ada, &post, &format!("And {}", mention(&ada, "Ada")))
        .await;
    app.reply(&ada, &post, &comment, "Still me").await;
    let poll = app
        .write_poll(&ada, &group, "Me?", json!({"options": ["Yes", "No"]}))
        .await;
    send_ok(&app, vote(&ada, &poll, 0)).await;
    send_ok(&app, ada.post(&post_uri(&poll, "/poll/close"))).await;

    assert!(notifications_of(&app, &ada).await.is_empty());
    let stored: i64 = sqlx::query_scalar("select count(*) from notifications")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_active_people_who_can_read_the_post_are_told(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let member = app.person("Mem", "member").await;
    let outsider = app.person("Otto", "member").await;
    let gone = app.person("Gone", "member").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    let open = app.group(&ada, "Open", "open").await;
    for group in [&closed, &secret, &open] {
        app.make_member(group, &member, "member").await;
        app.make_member(group, &gone, "member").await;
    }
    app.deactivate(&gone).await;
    let everyone = format!(
        "{} {} {}",
        mention(&member, "Mem"),
        mention(&outsider, "Otto"),
        mention(&gone, "Gone")
    );

    app.write(&ada, &closed, &format!("Closed: {everyone}"))
        .await;
    app.write(&ada, &secret, &format!("Secret: {everyone}"))
        .await;
    app.write(&ada, &open, &format!("Open: {everyone}")).await;

    assert_eq!(notifications_of(&app, &member).await.len(), 3);
    let for_outsider = notifications_of(&app, &outsider).await;
    assert_eq!(
        for_outsider.len(),
        1,
        "only the open group's: {for_outsider:?}"
    );
    assert_eq!(for_outsider[0]["group"]["name"], "Open");
    assert_eq!(
        stored_for(&app, &gone).await,
        0,
        "deactivated people aren't told"
    );

    // Joining later doesn't bring back what they were never told.
    app.make_member(&closed, &outsider, "member").await;
    assert_eq!(notifications_of(&app, &outsider).await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_owners_and_admins_outside_a_secret_group_are_told_as_its_readers(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let cal = app.person("Cal", "admin").await;
    let otto = app.person("Otto", "member").await;
    let secret = app.group(&ada, "Secret", "secret").await;

    let post = app
        .write(
            &ada,
            &secret,
            &format!(
                "Psst {} {} {}",
                mention(&owner, "Owner"),
                mention(&cal, "Cal"),
                mention(&otto, "Otto")
            ),
        )
        .await;
    app.comment(&ada, &post, &format!("And {}", mention(&cal, "Cal")))
        .await;

    assert_eq!(
        kinds_of(&app, &cal).await,
        told(&[("comment_mention", "Ada"), ("post_mention", "Ada")])
    );
    let for_owner = notifications_of(&app, &owner).await;
    assert_eq!(for_owner.len(), 1, "{for_owner:?}");
    assert_eq!(for_owner[0]["group"]["name"], "Secret");
    assert_eq!(for_owner[0]["postId"], post["id"]);
    assert_eq!(
        stored_for(&app, &otto).await,
        0,
        "a plain member outside is never told"
    );

    // Cal stops being an admin: what he was told hides, as when a member leaves.
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(cal.id)
        .execute(&app.db)
        .await
        .unwrap();
    assert!(notifications_of(&app, &cal).await.is_empty());
    assert_eq!(unread(&app, &cal).await, 0);
    // Otto becoming one doesn't bring back what he was never told.
    sqlx::query("update users set org_role = 'admin' where id = $1")
        .bind(otto.id)
        .execute(&app.db)
        .await
        .unwrap();
    assert!(notifications_of(&app, &otto).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_hears_of_a_comment_once_in_its_most_specific_way(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy] {
        app.make_member(&group, person, "member").await;
    }
    let post = app.write(&ada, &group, "Plans").await;

    // A mention beats a comment on your post.
    app.comment(&bo, &post, &format!("{} look", mention(&ada, "Ada")))
        .await;
    assert_eq!(
        kinds_of(&app, &ada).await,
        told(&[("comment_mention", "Bo")])
    );

    // A reply beats a mention and a comment on your post: Ada's comment on her own post is
    // answered with the prefilled mention of her.
    let hers = app.comment(&ada, &post, "Mine").await;
    app.reply(&cy, &post, &hers, &format!("{} yes", mention(&ada, "Ada")))
        .await;
    assert_eq!(
        kinds_of(&app, &ada).await,
        told(&[("comment_reply", "Cy"), ("comment_mention", "Bo")])
    );

    // Someone answered and mentioned in the same reply hears once. (Bo follows the post since
    // his first comment, so Ada's comment told him too, and then Cy's reply to her replaced
    // that, as it was still unread.)
    let bos = app.comment(&bo, &post, "Bo's").await;
    app.reply(&cy, &post, &bos, &format!("{} right", mention(&bo, "Bo")))
        .await;
    let for_bo = kinds_of(&app, &bo).await;
    assert_eq!(
        for_bo,
        told(&[("comment_reply", "Cy"), ("followed_post_comment", "Cy")])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edits_tell_only_people_newly_mentioned(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy, &dee] {
        app.make_member(&group, person, "member").await;
    }
    let bo_named = mention(&bo, "Bo");
    let cy_named = mention(&cy, "Cy");
    let post = app.write(&ada, &group, &format!("Hi {bo_named}")).await;
    let edit = |body: String| ada.patch(&post_uri(&post, ""), json!({"body": body}));

    send_ok(&app, edit(format!("Hi {bo_named} and {cy_named}"))).await;
    send_ok(&app, edit(format!("Hi {cy_named}"))).await;
    send_ok(&app, edit(format!("Hi again {bo_named} and {cy_named}"))).await;

    assert_eq!(kinds_of(&app, &bo).await, told(&[("post_mention", "Ada")]));
    assert_eq!(kinds_of(&app, &cy).await, told(&[("post_mention", "Ada")]));
    // What it shows is what the post says now.
    assert_eq!(
        notifications_of(&app, &bo).await[0]["excerpt"],
        "Hi again @Bo and @Cy"
    );

    // A comment edited to mention Dee tells Dee; mentioning the post's author, who already heard
    // of the comment, tells her nothing new.
    let comment = app.comment(&bo, &post, "Nice").await;
    let comment_edit = |body: String| bo.patch(&comment_uri(&comment, ""), json!({"body": body}));
    send_ok(
        &app,
        comment_edit(format!("Nice, {}", mention(&dee, "Dee"))),
    )
    .await;
    send_ok(
        &app,
        comment_edit(format!(
            "Nice, {} {}",
            mention(&dee, "Dee"),
            mention(&ada, "Ada")
        )),
    )
    .await;
    assert_eq!(
        kinds_of(&app, &dee).await,
        told(&[("comment_mention", "Bo")])
    );
    assert_eq!(kinds_of(&app, &ada).await, told(&[("post_comment", "Bo")]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reactions_and_votes_tell_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bo, "member").await;
    let post = app.write(&ada, &group, "Plans").await;
    let comment = app.comment(&ada, &post, "Mine").await;
    let poll = app
        .write_poll(&ada, &group, "Lunch?", json!({"options": ["A", "B"]}))
        .await;

    send_ok(
        &app,
        bo.put(&post_uri(&post, "/reaction"), json!({"type": "love"})),
    )
    .await;
    send_ok(
        &app,
        bo.put(&comment_uri(&comment, "/reaction"), json!({"type": "like"})),
    )
    .await;
    send_ok(&app, vote(&bo, &poll, 0)).await;

    assert!(notifications_of(&app, &ada).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn notifications_about_deleted_posts_and_comments_are_hidden(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy] {
        app.make_member(&group, person, "member").await;
    }
    let doomed_post = app
        .write(&ada, &group, &format!("Soon gone, {}", mention(&bo, "Bo")))
        .await;
    let post = app.write(&ada, &group, "Stays").await;
    let doomed_comment = app
        .comment(&cy, &post, &format!("Oops {}", mention(&bo, "Bo")))
        .await;
    let bos = app.comment(&bo, &post, "Thread").await;
    app.reply(&cy, &post, &bos, "Reply in the thread").await;
    let kept = app
        .comment(&cy, &post, &format!("Kept {}", mention(&bo, "Bo")))
        .await;
    assert_eq!(unread(&app, &bo).await, 4);

    send_ok(&app, ada.delete(&post_uri(&doomed_post, ""))).await;
    send_ok(&app, cy.delete(&comment_uri(&doomed_comment, ""))).await;
    // Deleting a top-level comment hides its replies, and the notifications about them.
    send_ok(&app, bo.delete(&comment_uri(&bos, ""))).await;

    let list = notifications_of(&app, &bo).await;
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(list[0]["commentId"], kept["id"]);
    assert_eq!(unread(&app, &bo).await, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn notifications_in_groups_the_recipient_can_no_longer_read_are_hidden(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    let open = app.group(&ada, "Open", "open").await;
    app.make_member(&closed, &bo, "member").await;
    app.write(&ada, &closed, &format!("Psst {}", mention(&bo, "Bo")))
        .await;
    app.write(&ada, &open, &format!("Hey {}", mention(&cy, "Cy")))
        .await;
    assert_eq!(unread(&app, &bo).await, 1);
    assert_eq!(unread(&app, &cy).await, 1);

    // Bo leaves the closed group: hidden, and counted no more.
    send_ok(
        &app,
        bo.delete(&group_uri(&closed, &format!("/members/{}", bo.id))),
    )
    .await;
    assert!(notifications_of(&app, &bo).await.is_empty());
    assert_eq!(unread(&app, &bo).await, 0);
    // Back when he's a member again.
    app.make_member(&closed, &bo, "member").await;
    assert_eq!(notifications_of(&app, &bo).await.len(), 1);
    assert_eq!(unread(&app, &bo).await, 1);

    // The open group closes: Cy, who isn't a member, can't read it any more.
    send_ok(
        &app,
        ada.patch(&group_uri(&open, ""), json!({"privacy": "closed"})),
    )
    .await;
    assert!(notifications_of(&app, &cy).await.is_empty());
    assert_eq!(unread(&app, &cy).await, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn excerpts_are_short_plain_text_of_what_the_content_says_now(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let bo_named = mention(&bo, "Bo");

    let markup = app
        .write(
            &ada,
            &group,
            &format!(
                "# Notes\n\n{bo_named}, see [the *plan*](https://example.com) and <b>this</b>\n\n\
                 - one\n- two \u{202E}drawkcab\u{202C}"
            ),
        )
        .await;
    let long = app
        .write(&ada, &group, &format!("{bo_named} {}", "word ".repeat(60)))
        .await;

    let list = notifications_of(&app, &bo).await;
    let excerpt_of = |post: &Value| {
        list.iter()
            .find(|n| n["postId"] == post["id"])
            .map(|n| n["excerpt"].clone())
            .unwrap()
    };
    assert_eq!(
        excerpt_of(&markup),
        "Notes · @Bo, see the plan and <b>this</b> · one · two drawkcab"
    );
    // Cut to at most 140 characters, the last being "…"; a space the cut leaves before it goes.
    assert_eq!(
        excerpt_of(&long),
        format!("@Bo {}…", ["word"; 27].join(" "))
    );

    // A post whose text is edited away, leaving its attachment, has no excerpt.
    let notes = app.upload(&ada, "notes.txt", b"Notes").await;
    let (status, with_file) = answer(
        app.send(ada.post(&group_uri(&group, "/posts")).json(json!({
            "body": format!("File for {bo_named}"),
            "attachments": [{"id": notes["id"]}],
        })))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{with_file}");
    send_ok(
        &app,
        ada.patch(&post_uri(&with_file, ""), json!({"body": ""})),
    )
    .await;
    let list = notifications_of(&app, &bo).await;
    let for_file = list
        .iter()
        .find(|n| n["postId"] == with_file["id"])
        .unwrap();
    assert_eq!(for_file["excerpt"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn lists_are_newest_first_in_full_pages(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let mut posts = Vec::new();
    for n in 0..5 {
        posts.push(
            app.write(
                &ada,
                &group,
                &format!("Post {n} for {}", mention(&bo, "Bo")),
            )
            .await,
        );
    }
    // The middle one is deleted, so its notification is hidden.
    send_ok(&app, ada.delete(&post_uri(&posts[2], ""))).await;

    let mut seen = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let uri = match &cursor {
            Some(cursor) => format!("{NOTIFICATIONS}?limit=2&cursor={cursor}"),
            None => format!("{NOTIFICATIONS}?limit=2"),
        };
        let page = app.read(&bo, &uri).await;
        pages += 1;
        let items = page["items"].as_array().unwrap();
        assert!(items.len() == 2 || page["nextCursor"].is_null(), "{page}");
        seen.extend(items.iter().map(|n| n["postId"].clone()));
        match page["nextCursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => break,
        }
    }
    let expected: Vec<Value> = [4, 3, 1, 0]
        .iter()
        .map(|&n| posts[n]["id"].clone())
        .collect();
    assert_eq!(seen, expected);
    assert_eq!(pages, 2);

    for bad in ["limit=0", "limit=51", "limit=ten", "cursor=nope"] {
        let (status, code) = code(app.send(bo.get(&format!("{NOTIFICATIONS}?{bad}"))).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed")),
            "{bad}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edits_tell_nobody_of_mentions_they_already_had(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let otto = app.person("Otto", "member").await;
    let gone = app.person("Gone", "member").await;
    let cy = app.person("Cy", "member").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    for person in [&gone, &cy] {
        app.make_member(&closed, person, "member").await;
    }
    app.deactivate(&gone).await;
    let named = format!("{} {}", mention(&otto, "Otto"), mention(&gone, "Gone"));
    // Otto can't read the group and Gone is deactivated: neither is told.
    let post = app.write(&ada, &closed, &format!("Hi {named}")).await;
    let comment = app.comment(&ada, &post, &format!("Also {named}")).await;
    assert_eq!(stored_for(&app, &otto).await, 0);
    assert_eq!(stored_for(&app, &gone).await, 0);

    // Otto joins and Gone is back.
    app.make_member(&closed, &otto, "member").await;
    sqlx::query("update users set status = 'active', deactivated_at = null where id = $1")
        .bind(gone.id)
        .execute(&app.db)
        .await
        .unwrap();
    // Typo fixes that leave their mentions as they were tell them nothing.
    send_ok(
        &app,
        ada.patch(
            &post_uri(&post, ""),
            json!({"body": format!("Hi {named}!")}),
        ),
    )
    .await;
    send_ok(
        &app,
        ada.patch(
            &comment_uri(&comment, ""),
            json!({"body": format!("Also {named}!")}),
        ),
    )
    .await;
    assert_eq!(stored_for(&app, &otto).await, 0);
    assert_eq!(stored_for(&app, &gone).await, 0);

    // A mention an edit adds is news to whoever it names.
    send_ok(
        &app,
        ada.patch(
            &post_uri(&post, ""),
            json!({"body": format!("Hi {named} and {}!", mention(&cy, "Cy"))}),
        ),
    )
    .await;
    assert_eq!(kinds_of(&app, &cy).await, told(&[("post_mention", "Ada")]));
    assert_eq!(stored_for(&app, &otto).await, 0);
    assert_eq!(stored_for(&app, &gone).await, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_deleted_while_being_told_are_left_out(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy] {
        app.make_member(&group, person, "member").await;
    }
    let poll = app
        .write_poll(&ada, &group, "Lunch?", json!({"options": ["A", "B"]}))
        .await;
    for person in [&bo, &cy] {
        send_ok(&app, vote(person, &poll, 0)).await;
    }
    // Bo is being deleted (as removing sample data deletes people) as the poll closes.
    let mut deleting = app.db.begin().await.unwrap();
    for sql in [
        "delete from poll_votes where user_id = $1",
        "delete from group_members where user_id = $1",
        "delete from users where id = $1",
    ] {
        sqlx::query(sql)
            .bind(bo.id)
            .execute(&mut *deleting)
            .await
            .unwrap();
    }

    let closing = send_in_background(&app, ada.post(&post_uri(&poll, "/poll/close")));
    until_waiting_for_locks(&app, 1).await;
    deleting.commit().await.unwrap();

    let (status, closed) = closing.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{closed}");
    assert_eq!(kinds_of(&app, &cy).await, told(&[("poll_closed", "Ada")]));
    assert_eq!(stored_for(&app, &bo).await, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unread_counts_stop_at_100(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let posts = app.seed_posts(&ada, &group, 101).await;
    sqlx::query(
        "insert into notifications (recipient_id, kind, actor_id, post_id) \
         select $1, 'post_mention', $2, unnest($3::uuid[])",
    )
    .bind(bo.id)
    .bind(ada.id)
    .bind(&posts[..100])
    .execute(&app.db)
    .await
    .unwrap();
    assert_eq!(unread(&app, &bo).await, 100);

    sqlx::query(
        "insert into notifications (recipient_id, kind, actor_id, post_id) \
         values ($1, 'post_mention', $2, $3)",
    )
    .bind(bo.id)
    .bind(ada.id)
    .bind(posts[100])
    .execute(&app.db)
    .await
    .unwrap();

    // 100 stands for "99+": the count stops there, the list doesn't.
    assert_eq!(unread(&app, &bo).await, 100);
    let first = app.read(&bo, &format!("{NOTIFICATIONS}?limit=50")).await;
    assert!(first["nextCursor"].is_string());
    let counts = send_ok(
        &app,
        bo.post(&format!("{NOTIFICATIONS}/read"))
            .json(json!({"upTo": first["items"][49]["id"]})),
    )
    .await;
    // Up to the 50th newest: the 49 newer ones stay unread.
    assert_eq!(counts, json!({"notifications": 49, "chat": 0}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn marking_one_read_keeps_when_it_was_first_read(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.write(&ada, &group, &format!("One {}", mention(&bo, "Bo")))
        .await;
    app.write(&ada, &group, &format!("Two {}", mention(&bo, "Bo")))
        .await;
    let list = notifications_of(&app, &bo).await;
    let uri = format!("{NOTIFICATIONS}/{}/read", list[1]["id"].as_str().unwrap());

    let counts = send_ok(&app, bo.post(&uri)).await;

    assert_eq!(counts, json!({"notifications": 1, "chat": 0}));
    let list = notifications_of(&app, &bo).await;
    assert_eq!(list[0]["readAt"], Value::Null);
    let read_at = list[1]["readAt"].clone();
    assert!(read_at.is_string(), "{list:?}");
    let again = send_ok(&app, bo.post(&uri)).await;
    assert_eq!(again, json!({"notifications": 1, "chat": 0}));
    assert_eq!(notifications_of(&app, &bo).await[1]["readAt"], read_at);

    // Only one's own: someone else's, or no such notification, is "not found".
    for (who, uri) in [
        (&ada, uri.clone()),
        (&bo, format!("{NOTIFICATIONS}/{}/read", Uuid::now_v7())),
        (&bo, format!("{NOTIFICATIONS}/not-an-id/read")),
    ] {
        assert_eq!(
            code(app.send(who.post(&uri)).await).await,
            (StatusCode::NOT_FOUND, json!("not_found")),
            "{uri}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn marking_all_read_or_up_to_one(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for n in 0..3 {
        app.write(
            &ada,
            &group,
            &format!("Post {n} {} {}", mention(&bo, "Bo"), mention(&cy, "Cy")),
        )
        .await;
    }
    let list = notifications_of(&app, &bo).await;
    let uri = format!("{NOTIFICATIONS}/read");

    // Up to the second newest: the newest, which arrived after, stays unread.
    let counts = send_ok(&app, bo.post(&uri).json(json!({"upTo": list[1]["id"]}))).await;
    assert_eq!(counts, json!({"notifications": 1, "chat": 0}));
    let list = notifications_of(&app, &bo).await;
    let unread_ones: Vec<bool> = list.iter().map(|n| n["readAt"].is_null()).collect();
    assert_eq!(unread_ones, [true, false, false]);
    assert_eq!(unread(&app, &cy).await, 3, "only the caller's");

    let counts = send_ok(&app, bo.post(&uri).json(json!({}))).await;
    assert_eq!(counts, json!({"notifications": 0, "chat": 0}));
    assert_eq!(unread(&app, &bo).await, 0);

    for bad in [
        json!({"upTo": "nope"}),
        json!({"upTo": null}),
        json!({"other": 1}),
    ] {
        let (status, _) = code(app.send(bo.post(&uri).json(bad.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn marking_read_is_limited_to_120_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let bo = app.person("Bo", "member").await;
    let uri = format!("{NOTIFICATIONS}/read");
    for n in 0..120 {
        let (status, _) = answer(app.send(bo.post(&uri).json(json!({}))).await).await;
        assert_eq!(status, StatusCode::OK, "request {n}");
    }

    let response = app.send(bo.post(&uri).json(json!({}))).await;
    assert!(response.headers().contains_key("retry-after"));
    assert_eq!(
        code(response).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    let one = format!("{NOTIFICATIONS}/{}/read", Uuid::now_v7());
    assert_eq!(
        code(app.send(bo.post(&one)).await).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited")),
        "one limit for both"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn notifications_need_a_session(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    for call in [
        Call::get(NOTIFICATIONS),
        Call::get(UNREAD),
        Call::post(&format!("{NOTIFICATIONS}/read")).json(json!({})),
        Call::post(&format!("{NOTIFICATIONS}/{}/read", Uuid::now_v7())),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::UNAUTHORIZED, json!("unauthorized"))
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_clean_up_deletes_notifications_older_than_90_days(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for n in 0..3 {
        app.write(&ada, &group, &format!("Post {n} {}", mention(&bo, "Bo")))
            .await;
    }
    let list = notifications_of(&app, &bo).await;
    let ids: Vec<Uuid> = list.iter().map(id_of).collect();
    // The oldest was read, the middle one wasn't; both are past 90 days. The newest is 89 days old.
    sqlx::query("update notifications set read_at = now() where id = $1")
        .bind(ids[2])
        .execute(&app.db)
        .await
        .unwrap();
    for (id, days) in [(ids[2], 120), (ids[1], 91), (ids[0], 89)] {
        sqlx::query(
            "update notifications set created_at = now() - make_interval(days => $2) where id = $1",
        )
        .bind(id)
        .bind(days)
        .execute(&app.db)
        .await
        .unwrap();
    }
    let media = app.state.media().unwrap().clone();

    let report = cleanup::run(&app.db, &media).await.unwrap().unwrap();

    assert_eq!(report.old_notifications, 2);
    let left: Vec<Uuid> = sqlx::query_scalar("select id from notifications")
        .fetch_all(&app.db)
        .await
        .unwrap();
    assert_eq!(left, [ids[0]]);
}
