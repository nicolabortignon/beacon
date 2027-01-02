//! Comments: `GET`/`POST /posts/{id}/comments`, `GET /comments/{id}/replies`,
//! `PATCH`/`DELETE /comments/{id}`; one level of replies, mentions, revisions, idempotent creates,
//! audit and the shared creation limit.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{HeaderName, StatusCode, header};
use beacon_server::comments;
use common::accounts::{Call, TestApp};
use common::engagement::{comment_uri, no_reactions};
use common::groups::{Person, answer, code, group_uri, id_of, ids, post_uri};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

fn commenting(by: &Person, post: &Value, body: Value) -> Call {
    by.post(&post_uri(post, "/comments")).json(body)
}

fn with_key(call: Call, key: &str) -> Call {
    call.header(HeaderName::from_static("idempotency-key"), key)
}

fn bodies(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|comment| comment["body"].as_str().unwrap().to_owned())
        .collect()
}

async fn stored_mentions(app: &TestApp, comment: &Value) -> Vec<Uuid> {
    sqlx::query_scalar(
        "select user_id from comment_mentions where comment_id = $1 order by user_id",
    )
    .bind(id_of(comment))
    .fetch_all(&app.db)
    .await
    .unwrap()
}

/// Seeds `count` top-level comments on `post` by `by`, oldest first, past the rate limit.
async fn seed_comments(app: &TestApp, by: &Person, post: &Value, count: usize) -> Vec<Uuid> {
    let mut ids = Vec::with_capacity(count);
    for n in 0..count {
        let id = Uuid::now_v7();
        sqlx::query("insert into comments (id, post_id, author_id, body) values ($1, $2, $3, $4)")
            .bind(id)
            .bind(id_of(post))
            .bind(by.id)
            .bind(format!("Comment {n}"))
            .execute(&app.db)
            .await
            .unwrap();
        ids.push(id);
    }
    ids
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_comment_and_readers_see_the_comments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let outsider = app.person("Otto", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&ada, &group, "Hello").await;

    let (status, comment) = answer(
        app.send(commenting(
            &grace,
            &post,
            json!({"body": "  Nice **work**!\r\nReally \n"}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{comment}");
    assert_eq!(comment["body"], "Nice **work**!\nReally");
    assert_eq!(comment["postId"], post["id"]);
    assert_eq!(comment["parentId"], Value::Null);
    assert_eq!(comment["author"]["id"], json!(grace.id));
    assert_eq!(comment["author"]["displayName"], "Grace");
    assert_eq!(comment["editedAt"], Value::Null);
    assert_eq!(comment["replyCount"], 0);
    assert_eq!(comment["reactions"], no_reactions());
    assert_eq!(
        comment["viewer"],
        json!({"canEdit": true, "canDelete": true, "canReply": true, "canReact": true})
    );
    let page = app.read(&outsider, &post_uri(&post, "/comments")).await;
    assert_eq!(page["total"], 1);
    assert_eq!(page["olderCursor"], Value::Null);
    assert_eq!(page["items"][0]["id"], comment["id"]);
    assert_eq!(
        page["items"][0]["viewer"],
        json!({"canEdit": false, "canDelete": false, "canReply": false, "canReact": false}),
        "a non-member of an open group reads but may not take part"
    );
    let as_author = app.read(&ada, &post_uri(&post, "/comments")).await;
    assert_eq!(
        as_author["items"][0]["viewer"],
        json!({"canEdit": false, "canDelete": true, "canReply": true, "canReact": true}),
        "the group's admin"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_come_newest_page_first_and_oldest_first_within_a_page(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let seeded = seed_comments(&app, &ada, &post, 5).await;
    let as_strings = |ids: &[Uuid]| -> Vec<String> { ids.iter().map(Uuid::to_string).collect() };

    let newest = app.read(&ada, &post_uri(&post, "/comments?limit=2")).await;
    assert_eq!(ids(&newest["items"]), as_strings(&seeded[3..5]));
    assert_eq!(newest["total"], 5);
    let older_cursor = newest["olderCursor"].as_str().unwrap();
    // A new comment doesn't shift the older pages.
    app.comment(&ada, &post, "Newest").await;
    let older = app
        .read(
            &ada,
            &post_uri(&post, &format!("/comments?limit=2&before={older_cursor}")),
        )
        .await;
    assert_eq!(ids(&older["items"]), as_strings(&seeded[1..3]));
    assert_eq!(older["total"], 6);
    let oldest_cursor = older["olderCursor"].as_str().unwrap();
    let oldest = app
        .read(
            &ada,
            &post_uri(&post, &format!("/comments?limit=2&before={oldest_cursor}")),
        )
        .await;
    assert_eq!(ids(&oldest["items"]), as_strings(&seeded[..1]));
    assert_eq!(oldest["olderCursor"], Value::Null);

    for bad in ["limit=0", "limit=51", "before=nonsense"] {
        let (status, problem) = answer(
            app.send(ada.get(&post_uri(&post, &format!("/comments?{bad}"))))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        let field = bad.split('=').next().unwrap();
        assert_eq!(problem["errors"][0]["field"], field, "{bad}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replies_are_one_level_deep_and_a_reply_to_a_reply_lands_on_its_parent(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&ada, &group, "Hello").await;
    let parent = app.comment(&ada, &post, "Parent").await;

    let first = app.reply(&grace, &post, &parent, "First reply").await;
    let to_the_reply = app.reply(&ada, &post, &first, "Reply to the reply").await;

    assert_eq!(first["parentId"], parent["id"]);
    assert_eq!(
        to_the_reply["parentId"], parent["id"],
        "lands on the parent"
    );
    assert_eq!(to_the_reply["replyCount"], 0);
    let replies = app.read(&grace, &comment_uri(&parent, "/replies")).await;
    assert_eq!(
        bodies(&replies["items"]),
        ["First reply", "Reply to the reply"]
    );
    assert_eq!(replies["nextCursor"], Value::Null);
    let page = app.read(&grace, &post_uri(&post, "/comments")).await;
    assert_eq!(
        bodies(&page["items"]),
        ["Parent"],
        "replies aren't top level"
    );
    assert_eq!(page["items"][0]["replyCount"], 2);
    assert_eq!(page["total"], 1);
    let of_a_reply = app.read(&grace, &comment_uri(&first, "/replies")).await;
    assert_eq!(of_a_reply["items"], json!([]), "replies have no replies");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replies_come_oldest_first_in_pages(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let parent = app.comment(&ada, &post, "Parent").await;
    let mut replies = Vec::new();
    for n in 0..3 {
        replies.push(app.reply(&ada, &post, &parent, &format!("Reply {n}")).await);
    }

    let first = app
        .read(&ada, &comment_uri(&parent, "/replies?limit=2"))
        .await;
    assert_eq!(bodies(&first["items"]), ["Reply 0", "Reply 1"]);
    let cursor = first["nextCursor"].as_str().unwrap();
    let rest = app
        .read(
            &ada,
            &comment_uri(&parent, &format!("/replies?limit=2&cursor={cursor}")),
        )
        .await;
    assert_eq!(bodies(&rest["items"]), ["Reply 2"]);
    assert_eq!(rest["nextCursor"], Value::Null);
    let (status, problem) = answer(
        app.send(ada.get(&comment_uri(&parent, "/replies?cursor=nonsense")))
            .await,
    )
    .await;
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("cursor"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reply_names_a_visible_comment_on_the_same_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let other_post = app.write(&ada, &group, "Other").await;
    let elsewhere = app.comment(&ada, &other_post, "Elsewhere").await;
    let deleted = app.comment(&ada, &post, "Deleted").await;
    app.send(ada.delete(&comment_uri(&deleted, ""))).await;

    for parent in [
        json!(Uuid::now_v7()),
        elsewhere["id"].clone(),
        deleted["id"].clone(),
    ] {
        let (status, problem) = answer(
            app.send(commenting(
                &ada,
                &post,
                json!({"body": "Hi", "parentId": parent}),
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{parent}");
        assert_eq!(problem["errors"][0]["field"], "parentId", "{parent}");
    }
    let (status, top_level) = answer(
        app.send(commenting(
            &ada,
            &post,
            json!({"body": "Hi", "parentId": null}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(top_level["parentId"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_are_validated_like_post_bodies_up_to_8000_characters(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let mentions: String = (0..51)
        .map(|_| format!("@[A](user:{}) ", Uuid::now_v7()))
        .collect();
    let hashtags: String = (0..31).map(|n| format!("#tag{n} ")).collect();

    for (body, message) in [
        (" \n ".to_owned(), "Write something first."),
        ("\u{200B}\u{0301}".to_owned(), "Write something first."),
        ("x".repeat(8_001), "Use at most 8,000 characters."),
        ("nul\0byte".to_owned(), "Remove control characters."),
        (mentions, "Mention at most 50 people in one comment."),
        (hashtags, "Use at most 30 hashtags in one comment."),
        (
            format!("{}deep", "> ".repeat(20)),
            "Lists and quotes can nest at most 19 levels deep.",
        ),
        (
            ">> Hello\n    - there".to_owned(),
            "Line 2 has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them.",
        ),
    ] {
        let (status, problem) = answer(
            app.send(commenting(&ada, &post, json!({"body": body})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body:.40}");
        assert_eq!(
            problem["errors"],
            json!([{"field": "body", "message": message}]),
            "{body:.40}"
        );
    }
    let (status, problem) = answer(
        app.send(commenting(&ada, &post, json!({"body": "Hi", "title": "x"})))
            .await,
    )
    .await;
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("title"))
    );
    let longest = app
        .send(commenting(&ada, &post, json!({"body": "é".repeat(8_000)})))
        .await;
    assert_eq!(longest.status(), StatusCode::CREATED);
    let count: i64 = sqlx::query_scalar("select count(*) from comments")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn mentions_are_stored_and_follow_edits_which_keep_revisions(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let moderator = app.person("Mo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &moderator, "moderator").await;
    let post = app.write(&ada, &group, "Hello").await;
    let comment = app
        .comment(
            &ada,
            &post,
            &format!(
                "Thanks @[Grace](user:{}) and @[Nobody](user:{})",
                grace.id,
                Uuid::now_v7()
            ),
        )
        .await;
    assert_eq!(stored_mentions(&app, &comment).await, [grace.id]);
    let edit =
        |by: &Person, body: &str| by.patch(&comment_uri(&comment, ""), json!({"body": body}));

    let (status, edited) = answer(
        app.send(edit(&ada, &format!("Thanks @[Alan](user:{})", alan.id)))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert!(edited["editedAt"].is_string());
    assert_eq!(edited["body"], format!("Thanks @[Alan](user:{})", alan.id));
    assert_eq!(stored_mentions(&app, &comment).await, [alan.id]);
    let (_, unchanged) = answer(
        app.send(edit(&ada, &format!(" Thanks @[Alan](user:{})\n", alan.id)))
            .await,
    )
    .await;
    assert_eq!(
        unchanged["editedAt"], edited["editedAt"],
        "the same body isn't an edit"
    );
    let revisions: Vec<(String, Uuid)> = sqlx::query_as(
        "select body, edited_by from comment_revisions where comment_id = $1 order by id",
    )
    .bind(id_of(&comment))
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(revisions.len(), 1);
    assert!(revisions[0].0.starts_with("Thanks @[Grace]"));
    assert_eq!(revisions[0].1, ada.id);
    assert_eq!(
        code(app.send(edit(&moderator, "Moderated")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, problem) = answer(app.send(edit(&ada, " ")).await).await;
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("body"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_stay_out_of_hashtag_feeds_and_counts(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "No tags here").await;

    let comment = app.comment(&ada, &post, "Off to #launch").await;

    assert_eq!(comment["body"], "Off to #launch", "written as it was");
    let feed = app.read(&ada, "/api/v1/hashtags/launch/posts").await;
    assert_eq!(feed["items"], json!([]));
    let counts = app.read(&ada, "/api/v1/hashtags?q=launch").await;
    assert_eq!(counts["items"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_a_parent_hides_its_replies_and_they_stop_counting(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&ada, &group, "Hello").await;
    let parent = app.comment(&grace, &post, "Parent").await;
    let kept = app.comment(&grace, &post, "Kept").await;
    let reply = app.reply(&ada, &post, &parent, "Reply").await;
    let other_reply = app.reply(&ada, &post, &kept, "Other reply").await;
    let gone_reply = app.reply(&grace, &post, &kept, "Gone reply").await;

    assert_eq!(
        app.send(grace.delete(&comment_uri(&gone_reply, "")))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let page = app.read(&ada, &post_uri(&post, "/comments")).await;
    assert_eq!(
        page["items"][1]["replyCount"], 1,
        "a deleted reply stops counting"
    );
    assert_eq!(
        app.send(grace.delete(&comment_uri(&parent, "")))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );

    let page = app.read(&ada, &post_uri(&post, "/comments")).await;
    assert_eq!(bodies(&page["items"]), ["Kept"]);
    assert_eq!(page["total"], 1);
    let counted = app.read(&ada, &post_uri(&post, "")).await;
    assert_eq!(counted["commentCount"], 2, "Kept and its one visible reply");
    for gone in [&parent, &reply, &gone_reply] {
        for call in [
            ada.get(&comment_uri(gone, "/replies")),
            ada.patch(&comment_uri(gone, ""), json!({"body": "Edited"})),
            ada.delete(&comment_uri(gone, "")),
            ada.get(&comment_uri(gone, "/reactions")),
            ada.put(&comment_uri(gone, "/reaction"), json!({"type": "like"})),
        ] {
            assert_eq!(
                code(app.send(call).await).await,
                (StatusCode::NOT_FOUND, json!("not_found")),
                "{}",
                gone["body"]
            );
        }
    }
    let (status, _) = answer(
        app.send(commenting(
            &ada,
            &post,
            json!({"body": "Late reply", "parentId": reply["id"]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "a hidden reply");
    let replies = app.read(&ada, &comment_uri(&kept, "/replies")).await;
    assert_eq!(
        ids(&replies["items"]),
        [other_reply["id"].as_str().unwrap()]
    );
    let kept_for_compliance: (Uuid, String) =
        sqlx::query_as("select deleted_by, body from comments where id = $1")
            .bind(id_of(&parent))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(kept_for_compliance, (grace.id, "Parent".to_owned()));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn authors_admins_and_moderators_delete_comments_and_removals_are_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let member = app.person("Meg", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.make_member(&group, &member, "member").await;
    let post = app.write(&ada, &group, "Hello").await;
    let own = app.comment(&member, &post, "Mine").await;
    let moderated = app.comment(&member, &post, "Off topic").await;
    let by_admin = app.comment(&member, &post, "Also off topic").await;

    let other_member = app.person("Max", "member").await;
    app.make_member(&group, &other_member, "member").await;
    for (who, person) in [("an outsider", &owner), ("another member", &other_member)] {
        assert_eq!(
            code(app.send(person.delete(&comment_uri(&own, ""))).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden")),
            "{who}"
        );
    }
    for (by, comment) in [(&member, &own), (&moderator, &moderated), (&ada, &by_admin)] {
        assert_eq!(
            app.send(by.delete(&comment_uri(comment, "")))
                .await
                .status(),
            StatusCode::NO_CONTENT
        );
    }

    assert!(app.audited("comment.removed", id_of(&own)).await.is_empty());
    for comment in [&moderated, &by_admin] {
        assert_eq!(
            app.audited("comment.removed", id_of(comment)).await,
            [json!({"postId": post["id"], "groupId": group["id"], "authorId": member.id})]
        );
    }
    let entries = app.audit("comment.removed").await;
    assert_eq!(entries[0].actor_user_id, Some(moderator.id));
    assert_eq!(entries[0].target_type, "comment");
    assert_eq!(
        code(app.send(member.delete(&comment_uri(&own, ""))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "already deleted"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn repeating_an_idempotency_key_returns_the_original_comment(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&ada, &group, "Hello").await;
    let other_post = app.write(&ada, &group, "Other").await;
    let parent = app.comment(&grace, &post, "Parent").await;
    let reply = app.reply(&grace, &post, &parent, "Reply").await;
    let send = |post: &Value, body: Value| with_key(commenting(&ada, post, body), "comment-1");

    let (status, first) = answer(
        app.send(send(
            &post,
            json!({"body": "Once", "parentId": reply["id"]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(first["parentId"], parent["id"]);
    let (status, repeat) = answer(
        app.send(send(
            &post,
            json!({"body": " Once\r\n", "parentId": reply["id"]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(repeat, first);
    // Edited since: a replay still matches the body it was first written with.
    let edit = ada.patch(&comment_uri(&first, ""), json!({"body": "Edited"}));
    assert_eq!(app.send(edit).await.status(), StatusCode::OK);
    let (status, replayed) = answer(
        app.send(send(
            &post,
            json!({"body": "Once", "parentId": reply["id"]}),
        ))
        .await,
    )
    .await;
    assert_eq!(
        (status, &replayed["body"]),
        (StatusCode::OK, &json!("Edited"))
    );

    for (target, body) in [
        (&post, json!({"body": "Twice", "parentId": reply["id"]})),
        (&post, json!({"body": "Once"})),
        (&post, json!({"body": "Edited", "parentId": reply["id"]})),
        (&other_post, json!({"body": "Once"})),
    ] {
        let (status, problem) = answer(app.send(send(target, body.clone())).await).await;
        assert_eq!(
            (status, &problem["errors"][0]["field"]),
            (StatusCode::UNPROCESSABLE_ENTITY, &json!("Idempotency-Key")),
            "a different comment with a used key: {body}"
        );
    }
    let (status, graces) = answer(
        app.send(with_key(
            commenting(&grace, &post, json!({"body": "Mine"})),
            "comment-1",
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "keys belong to their author");
    assert_ne!(graces["id"], first["id"]);
    for bad in ["", "has space", &"k".repeat(65)] {
        let (status, problem) = answer(
            app.send(with_key(
                commenting(&ada, &post, json!({"body": "Hi"})),
                bad,
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad:?}");
        assert_eq!(problem["errors"][0]["field"], "Idempotency-Key");
    }
    let count: i64 = sqlx::query_scalar("select count(*) from comments where author_id = $1")
        .bind(ada.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
    app.send(ada.delete(&comment_uri(&first, ""))).await;
    assert_eq!(
        code(
            app.send(send(
                &post,
                json!({"body": "Once", "parentId": reply["id"]})
            ))
            .await
        )
        .await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "the comment it created is gone"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_may_comment_is_answered_before_what_is_wrong_with_the_comment(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let open = app.group(&ada, "Open", "open").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    let archived = app.group(&ada, "Archived", "open").await;
    let open_post = app.write(&ada, &open, "Open").await;
    let secret_post = app.write(&ada, &secret, "Secret").await;
    let archived_post = app.write(&ada, &archived, "Archived").await;
    let archived_comment = app.comment(&ada, &archived_post, "Before").await;
    app.send(ada.post(&group_uri(&archived, "/archive"))).await;
    let empty = json!({"body": " "});

    let answers = [
        (
            commenting(&bo, &secret_post, empty.clone()),
            StatusCode::NOT_FOUND,
        ),
        // The organisation's owner reads it, and isn't a member.
        (
            commenting(&owner, &secret_post, empty.clone()),
            StatusCode::FORBIDDEN,
        ),
        (
            commenting(&owner, &open_post, empty.clone()),
            StatusCode::FORBIDDEN,
        ),
        (
            commenting(&ada, &archived_post, empty.clone()),
            StatusCode::CONFLICT,
        ),
        (
            ada.patch(&comment_uri(&archived_comment, ""), empty.clone()),
            StatusCode::CONFLICT,
        ),
        (
            with_key(
                commenting(&owner, &open_post, json!({"body": "Hi"})),
                "has space",
            ),
            StatusCode::FORBIDDEN,
        ),
        (
            commenting(&ada, &open_post, empty.clone()),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
    ];
    for (call, expected) in answers {
        assert_eq!(app.send(call).await.status(), expected);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_comments_and_groups_share_a_limit_of_20_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&ada, &group, "Hello").await;
    for n in 0..18 {
        app.comment(&ada, &post, &format!("Comment {n}")).await;
    }

    let response = app
        .send(commenting(&ada, &post, json!({"body": "One too many"})))
        .await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    let (status, _) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "A post"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "posts share it");
    assert_eq!(
        app.send(commenting(&grace, &post, json!({"body": "Someone else"})))
            .await
            .status(),
        StatusCode::CREATED
    );
    let (status, _) = answer(
        app.send(commenting(&ada, &post, json!({"body": " "})))
            .await,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid comments are refused first"
    );
}

/// The plan Postgres picks for `sql` with `binds` (post IDs), with sequential scans priced out so
/// that whichever index can serve the query shows, however small the test's tables are.
async fn plan(app: &TestApp, sql: &str, binds: &[Value]) -> String {
    let mut tx = app.db.begin().await.unwrap();
    sqlx::query("set local enable_seqscan = off")
        .execute(&mut *tx)
        .await
        .unwrap();
    let mut query = sqlx::query_scalar::<_, String>(AssertSqlSafe(format!("explain {sql}")));
    for bind in binds {
        query = match bind {
            Value::Array(ids) => query.bind(
                ids.iter()
                    .map(|id| id.as_str().unwrap().parse().unwrap())
                    .collect::<Vec<Uuid>>(),
            ),
            Value::String(id) => query.bind(id.parse::<Uuid>().unwrap()),
            Value::Null => query.bind(None::<Uuid>),
            Value::Number(n) => query.bind(n.as_i64().unwrap()),
            other => panic!("can't bind {other}"),
        };
    }
    let lines = query.fetch_all(&mut *tx).await.unwrap();
    lines.join("\n")
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn listing_and_counting_comments_reads_only_the_posts_own(db: PgPool) {
    // Lists and counts include tombstones (`sql_comment_listed!`), which 0005's partial indexes
    // don't cover. Without indexes that do (0037's for lists and counts, 0034's on `parent_id`
    // for reply counts), a page of comments walked the whole table for its rows and for each
    // comment's reply count: the load test measured 18 ms for a page of 21 over 11,000
    // comments, growing with every comment anyone writes (docs/ops/load-test.md).
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let busy = app.write(&ada, &group, "Busy").await;
    let quiet = app.write(&ada, &group, "Quiet").await;
    seed_comments(&app, &ada, &busy, 50).await;
    seed_comments(&app, &ada, &quiet, 3).await;
    sqlx::query("analyze comments")
        .execute(&app.db)
        .await
        .unwrap();
    let post = json!(id_of(&quiet).to_string());

    let list = plan(
        &app,
        comments::LIST_SQL,
        &[post.clone(), Value::Null, json!(21)],
    )
    .await;
    assert!(list.contains("comments_listed_post_idx"), "{list}");
    // Each reply count reads only its comment's replies, through whichever index on `parent_id`.
    assert!(
        list.lines()
            .any(|line| line.contains("Index Cond") && line.contains("parent_id = c.id")),
        "{list}"
    );
    let total = plan(&app, comments::TOTAL_SQL, std::slice::from_ref(&post)).await;
    assert!(total.contains("comments_listed_post_idx"), "{total}");
    let counts = plan(&app, comments::COUNTS_SQL, &[json!([post])]).await;
    assert!(counts.contains("comments_listed_post_idx"), "{counts}");
    for plan in [&list, &total, &counts] {
        assert!(!plan.contains("Seq Scan on comments"), "{plan}");
    }
}
