//! Everything attached to a post follows the post, on every engagement endpoint:
//! - members outside get exactly the 404 of a post that doesn't exist, for a secret group's posts
//!   and for a closed group's;
//! - the organisation's owners and admins outside read everything attached to them, as in an open
//!   group, but get 403 for writing;
//! - so does everyone, its author included, once the post is deleted;
//! - non-members of an open group read everything but get 403 for writing;
//! - archived groups answer 409, except for deleting comments.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::engagement::comment_uri;
use common::groups::{Person, answer, group_uri, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// A post with a poll, a comment with a reply, a reaction and a view, all by members.
struct Thread {
    post: Value,
    comment: Value,
    reply: Value,
}

impl Thread {
    async fn new(app: &TestApp, author: &Person, member: &Person, group: &Value) -> Self {
        let post = app
            .write_poll(
                author,
                group,
                "Lunch?",
                json!({"options": ["Pizza", "Salad"]}),
            )
            .await;
        let comment = app.comment(member, &post, "Pizza, surely").await;
        let reply = app.reply(author, &post, &comment, "Agreed").await;
        for call in [
            member.put(&post_uri(&post, "/reaction"), json!({"type": "like"})),
            member.put(&comment_uri(&comment, "/reaction"), json!({"type": "love"})),
            member.put(
                &post_uri(&post, "/poll/votes"),
                json!({"optionIds": [post["poll"]["options"][0]["id"]]}),
            ),
            member
                .post("/api/v1/post-views")
                .json(json!({"postIds": [post["id"]]})),
        ] {
            assert!(app.send(call).await.status().is_success());
        }
        Self {
            post,
            comment,
            reply,
        }
    }

    fn option(&self) -> String {
        self.post["poll"]["options"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// Every engagement request that reads what's attached to the post, labelled.
    fn reads(&self, by: &Person) -> Vec<(&'static str, Call)> {
        vec![
            ("GET comments", by.get(&post_uri(&self.post, "/comments"))),
            (
                "GET replies",
                by.get(&comment_uri(&self.comment, "/replies")),
            ),
            (
                "GET post reactions",
                by.get(&post_uri(&self.post, "/reactions")),
            ),
            (
                "GET comment reactions",
                by.get(&comment_uri(&self.comment, "/reactions")),
            ),
            (
                "GET voters",
                by.get(&post_uri(
                    &self.post,
                    &format!("/poll/options/{}/voters", self.option()),
                )),
            ),
        ]
    }

    /// Every engagement request that adds to the post, changes or removes something, labelled.
    fn writes(&self, by: &Person) -> Vec<(&'static str, Call)> {
        vec![
            (
                "POST comment",
                by.post(&post_uri(&self.post, "/comments"))
                    .json(json!({"body": "Me too"})),
            ),
            (
                "POST reply",
                by.post(&post_uri(&self.post, "/comments"))
                    .json(json!({"body": "Me too", "parentId": self.reply["id"]})),
            ),
            (
                "PATCH comment",
                by.patch(&comment_uri(&self.comment, ""), json!({"body": "Edited"})),
            ),
            (
                "PUT post reaction",
                by.put(&post_uri(&self.post, "/reaction"), json!({"type": "sad"})),
            ),
            (
                "DELETE post reaction",
                by.delete(&post_uri(&self.post, "/reaction")),
            ),
            (
                "PUT comment reaction",
                by.put(
                    &comment_uri(&self.comment, "/reaction"),
                    json!({"type": "sad"}),
                ),
            ),
            (
                "DELETE comment reaction",
                by.delete(&comment_uri(&self.comment, "/reaction")),
            ),
            (
                "PUT votes",
                by.put(
                    &post_uri(&self.post, "/poll/votes"),
                    json!({"optionIds": [self.option()]}),
                ),
            ),
            (
                "DELETE votes",
                by.delete(&post_uri(&self.post, "/poll/votes")),
            ),
            ("POST close", by.post(&post_uri(&self.post, "/poll/close"))),
            // Last, since archived groups allow it.
            ("DELETE comment", by.delete(&comment_uri(&self.comment, ""))),
        ]
    }

    /// What's attached to the post now, to check that nothing changed.
    async fn state(&self, app: &TestApp) -> Value {
        let (comments, reactions, votes, views, closed): (i64, i64, i64, i64, bool) =
            sqlx::query_as(
                "select (select count(*) from comments where post_id = $1 and deleted_at is null), \
                        (select count(*) from post_reactions where post_id = $1) \
                          + (select count(*) from comment_reactions r join comments c \
                             on c.id = r.comment_id where c.post_id = $1), \
                        (select count(*) from poll_votes where post_id = $1), \
                        (select count(*) from post_views where post_id = $1), \
                        (select closed_at is not null from polls where post_id = $1)",
            )
            .bind(id_of(&self.post))
            .fetch_one(&app.db)
            .await
            .unwrap();
        json!({"comments": comments, "reactions": reactions, "votes": votes, "views": views,
               "closed": closed})
    }
}

/// The answer about a post that doesn't exist, as `by` gets it.
async fn no_such_post(app: &TestApp, by: &Person) -> (StatusCode, Value) {
    let nothing = answer(
        app.send(by.get(&format!("/api/v1/posts/{}/comments", Uuid::now_v7())))
            .await,
    )
    .await;
    assert_eq!(nothing.0, StatusCode::NOT_FOUND);
    nothing
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_outside_get_404_for_everything_attached_to_secret_and_closed_posts(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let outsider = app.person("Otto", "member").await;
    let nothing = no_such_post(&app, &owner).await;

    for privacy in ["secret", "closed"] {
        let group = app.group(&ada, privacy, privacy).await;
        app.make_member(&group, &grace, "member").await;
        let thread = Thread::new(&app, &ada, &grace, &group).await;
        let before = thread.state(&app).await;

        {
            let person = &outsider;
            let mut calls = thread.reads(person);
            calls.extend(thread.writes(person));
            calls.extend([
                (
                    "GET seen-by",
                    person.get(&post_uri(&thread.post, "/seen-by")),
                ),
                // Whether a parameter is valid is only told to those who may read.
                (
                    "GET post reactions of a type that doesn't exist",
                    person.get(&post_uri(&thread.post, "/reactions?type=angry")),
                ),
                (
                    "GET comment reactions of a type that doesn't exist",
                    person.get(&comment_uri(&thread.comment, "/reactions?type=angry")),
                ),
            ]);
            for (label, call) in calls {
                let (status, problem) = answer(app.send(call).await).await;
                assert_eq!(
                    (status, &problem),
                    (nothing.0, &nothing.1),
                    "{privacy}: {label}"
                );
            }
            let report = person
                .post("/api/v1/post-views")
                .json(json!({"postIds": [thread.post["id"]]}));
            assert_eq!(
                app.send(report).await.status(),
                StatusCode::NO_CONTENT,
                "{privacy}: reports reveal nothing"
            );
        }
        assert_eq!(
            thread.state(&app).await,
            before,
            "{privacy}: nothing changed"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn everything_attached_to_a_deleted_post_is_gone_for_everyone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let thread = Thread::new(&app, &ada, &grace, &group).await;
    let nothing = no_such_post(&app, &owner).await;
    let deleted = app.send(ada.delete(&post_uri(&thread.post, ""))).await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
    let before = thread.state(&app).await;

    // Its author, who is also the group's admin; a member; and the organisation's owner.
    for person in [&ada, &grace, &owner] {
        let mut calls = thread.reads(person);
        calls.extend(thread.writes(person));
        calls.push((
            "GET seen-by",
            person.get(&post_uri(&thread.post, "/seen-by")),
        ));
        for (label, call) in calls {
            let (status, problem) = answer(app.send(call).await).await;
            assert_eq!((status, &problem), (nothing.0, &nothing.1), "{label}");
        }
        let report = person
            .post("/api/v1/post-views")
            .json(json!({"postIds": [thread.post["id"]]}));
        assert_eq!(app.send(report).await.status(), StatusCode::NO_CONTENT);
    }
    assert_eq!(thread.state(&app).await, before, "nothing changed");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_owners_and_admins_outside_read_everything_attached_to_secret_and_closed_posts_but_may_not_take_part(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let org_admin = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;

    for privacy in ["secret", "closed"] {
        let group = app.group(&ada, privacy, privacy).await;
        app.make_member(&group, &grace, "member").await;
        let thread = Thread::new(&app, &ada, &grace, &group).await;
        let before = thread.state(&app).await;

        for person in [&owner, &org_admin] {
            for (label, call) in thread.reads(person) {
                assert_eq!(
                    app.send(call).await.status(),
                    StatusCode::OK,
                    "{privacy}: {label}"
                );
            }
            // Whether a parameter is valid is told to those who may read.
            for (label, call) in [
                (
                    "GET post reactions of a type that doesn't exist",
                    person.get(&post_uri(&thread.post, "/reactions?type=angry")),
                ),
                (
                    "GET comment reactions of a type that doesn't exist",
                    person.get(&comment_uri(&thread.comment, "/reactions?type=angry")),
                ),
            ] {
                assert_eq!(
                    app.send(call).await.status(),
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "{privacy}: {label}"
                );
            }
            let mut refused = thread.writes(person);
            refused.push((
                "GET seen-by",
                person.get(&post_uri(&thread.post, "/seen-by")),
            ));
            for (label, call) in refused {
                let (status, problem) = answer(app.send(call).await).await;
                assert_eq!(
                    (status, &problem["code"]),
                    (StatusCode::FORBIDDEN, &json!("forbidden")),
                    "{privacy}: {label}"
                );
            }
        }
        assert_eq!(
            thread.state(&app).await,
            before,
            "{privacy}: nothing changed"
        );
        for person in [&owner, &org_admin] {
            let report = person
                .post("/api/v1/post-views")
                .json(json!({"postIds": [thread.post["id"]]}));
            assert_eq!(app.send(report).await.status(), StatusCode::NO_CONTENT);
        }
        assert_eq!(
            thread.state(&app).await["views"],
            3,
            "{privacy}: their views count, as any reader's"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn non_members_of_open_groups_read_everything_but_may_not_take_part(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let outsider = app.person("Otto", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let thread = Thread::new(&app, &ada, &grace, &group).await;
    let before = thread.state(&app).await;

    for (label, call) in thread.reads(&outsider) {
        assert_eq!(app.send(call).await.status(), StatusCode::OK, "{label}");
    }
    let mut refused = thread.writes(&outsider);
    refused.push((
        "GET seen-by",
        outsider.get(&post_uri(&thread.post, "/seen-by")),
    ));
    for (label, call) in refused {
        let (status, problem) = answer(app.send(call).await).await;
        assert_eq!(
            (status, &problem["code"]),
            (StatusCode::FORBIDDEN, &json!("forbidden")),
            "{label}"
        );
    }
    assert_eq!(thread.state(&app).await, before, "nothing changed");
    let report = outsider
        .post("/api/v1/post-views")
        .json(json!({"postIds": [thread.post["id"]]}));
    assert_eq!(app.send(report).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        thread.state(&app).await["views"],
        2,
        "readers' views count, members or not"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn archived_groups_refuse_everything_but_deleting_comments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let thread = Thread::new(&app, &ada, &grace, &group).await;
    let spare = app.comment(&grace, &thread.post, "Someone else's").await;
    app.send(ada.post(&group_uri(&group, "/archive"))).await;

    for (label, call) in thread.reads(&grace) {
        assert_eq!(app.send(call).await.status(), StatusCode::OK, "{label}");
    }
    let seen_by = app.send(ada.get(&post_uri(&thread.post, "/seen-by"))).await;
    assert_eq!(
        seen_by.status(),
        StatusCode::OK,
        "the author still sees who"
    );
    for (label, call) in thread.writes(&grace) {
        let (status, problem) = answer(app.send(call).await).await;
        let expected = match label {
            "DELETE comment" => (StatusCode::NO_CONTENT, Value::Null),
            // Only those who may close it hear that the group is archived.
            "POST close" => (StatusCode::FORBIDDEN, json!("forbidden")),
            _ => (StatusCode::CONFLICT, json!("group_archived")),
        };
        let code = problem.get("code").cloned().unwrap_or(Value::Null);
        assert_eq!((status, code), expected, "{label}");
    }
    let (status, _) = answer(app.send(ada.delete(&comment_uri(&spare, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "moderation keeps working");
    let close = app
        .send(ada.post(&post_uri(&thread.post, "/poll/close")))
        .await;
    assert_eq!(close.status(), StatusCode::CONFLICT, "even the author");
}
