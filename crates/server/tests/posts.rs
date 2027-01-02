//! Posts: `POST /groups/{id}/posts`, `GET`/`PATCH`/`DELETE /posts/{id}`, pinning, idempotent
//! creates, mentions, hashtags and revisions, the creation rate limit, and what waits for a
//! group's lock.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::{HeaderName, StatusCode, header};
use common::accounts::{Call, TestApp};
use common::groups::{
    Person, answer, assert_placeholders, code, group_uri, id_of, post_uri, send_in_background,
};
use serde_json::{Value, json};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{Connection, PgConnection, PgPool};
use uuid::Uuid;

fn posting(by: &Person, group: &Value, body: &str) -> Call {
    by.post(&group_uri(group, "/posts"))
        .json(json!({"body": body}))
}

fn with_key(call: Call, key: &str) -> Call {
    call.header(HeaderName::from_static("idempotency-key"), key)
}

/// Locks the group's row on a connection of the test's own, as a transaction busy with the group
/// would, until the returned transaction commits or is dropped.
async fn lock_group<'c>(
    connection: &'c mut PgConnection,
    group: &Value,
) -> sqlx::Transaction<'c, sqlx::Postgres> {
    let mut held = connection.begin().await.unwrap();
    sqlx::query("select 1 from groups where id = $1 for update")
        .bind(id_of(group))
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

/// Waits until `count` sessions of the test's database wait for a lock, asking on `observer`.
async fn until_waiting(observer: &mut PgConnection, count: i64) {
    for _ in 0..1000 {
        let waiting: i64 = sqlx::query_scalar(
            "select count(*) from pg_stat_activity \
             where datname = current_database() and wait_event_type = 'Lock'",
        )
        .fetch_one(&mut *observer)
        .await
        .unwrap();
        if waiting >= count {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("{count} requests never queued for the lock");
}

async fn stored_mentions(app: &TestApp, post: &Value) -> Vec<Uuid> {
    sqlx::query_scalar("select user_id from post_mentions where post_id = $1 order by user_id")
        .bind(id_of(post))
        .fetch_all(&app.db)
        .await
        .unwrap()
}

async fn stored_hashtags(app: &TestApp, post: &Value) -> Vec<String> {
    sqlx::query_scalar("select tag from post_hashtags where post_id = $1 order by tag")
        .bind(id_of(post))
        .fetch_all(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_post_and_anyone_who_can_read_sees_the_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            "  Hello, **engines**!\r\nSecond line \n",
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(post["body"], "Hello, **engines**!\nSecond line");
    assert_eq!(
        post["group"],
        json!({"id": group["id"], "name": "Engines", "privacy": "open"})
    );
    assert_eq!(post["author"]["id"], json!(ada.id));
    assert_eq!(post["author"]["displayName"], "Ada");
    assert_eq!(post["editedAt"], Value::Null);
    assert_eq!(post["pinned"], false);
    assert_eq!(
        post["viewer"],
        json!({
            "canEdit": true, "canDelete": true, "canPin": true,
            "canComment": true, "canReact": true, "canSeeSeenBy": true,
            "saved": false, "following": true, "muted": false,
        }),
        "its author follows it"
    );
    let (status, seen) = answer(app.send(grace.get(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen["body"], post["body"]);
    assert_eq!(
        seen["viewer"],
        json!({
            "canEdit": false, "canDelete": false, "canPin": false,
            "canComment": false, "canReact": false, "canSeeSeenBy": false,
            "saved": false, "following": false, "muted": false,
        })
    );
    let (_, group_now) = answer(app.send(ada.get(&group_uri(&group, ""))).await).await;
    assert_eq!(group_now["lastPostAt"], post["createdAt"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let mentions: String = (0..51)
        .map(|_| format!("@[A](user:{}) ", Uuid::now_v7()))
        .collect();
    let hashtags: String = (0..31).map(|n| format!("#tag{n} ")).collect();

    for body in [
        " \n ".to_owned(),
        "\u{3164}\u{2800}".to_owned(),
        "\u{0301}\u{0302}".to_owned(),
        "x".repeat(20_001),
        "nul\0byte".to_owned(),
        mentions,
        hashtags,
    ] {
        let (status, problem) = answer(app.send(posting(&ada, &group, &body)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body:.40}");
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(problem["errors"][0]["field"], "body", "{body:.40}");
    }
    let misspelt = ada
        .post(&group_uri(&group, "/posts"))
        .json(json!({"body": "Hi", "title": "Hello"}));
    let (status, problem) = answer(app.send(misspelt).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "title");
    let longest = app.send(posting(&ada, &group, &"é".repeat(20_000))).await;
    assert_eq!(longest.status(), StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn bodies_the_apps_could_show_differently_are_refused_with_the_line(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Written first").await;
    // The apps' markdown-it would show line 2 as code and lose the link definition after it.
    let ambiguous = ">> Hello\n    - there\n[r]: https://a.test \"x\"";
    let because = "Line 2 has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them.";

    for call in [
        posting(&ada, &group, ambiguous),
        ada.patch(&post_uri(&post, ""), json!({"body": ambiguous})),
    ] {
        let (status, problem) = answer(app.send(call).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(
            problem["errors"],
            json!([{"field": "body", "message": because}])
        );
    }
    // Nesting too deep is reported first.
    let both = format!("{}deep\n\n>> Hello\n    - there", "> ".repeat(20));
    let (status, problem) = answer(app.send(posting(&ada, &group, &both)).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"],
        json!([{"field": "body", "message": "Lists and quotes can nest at most 19 levels deep."}])
    );
    // A list nested four columns in is fine.
    let nested = app.send(posting(&ada, &group, "- a\n    - b")).await;
    assert_eq!(nested.status(), StatusCode::CREATED);
    let (_, unchanged) = answer(app.send(ada.get(&post_uri(&post, ""))).await).await;
    assert_eq!(unchanged["body"], "Written first");
    assert_eq!(unchanged["editedAt"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_invalid_body_is_reported_only_to_those_who_may_write_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let open = app.group(&ada, "Open", "open").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    let archived = app.group(&ada, "Archived", "open").await;
    let post = app.write(&ada, &archived, "Written before").await;
    app.send(ada.post(&group_uri(&archived, "/archive"))).await;
    let empty = "  ";

    let answers = [
        (posting(&bo, &secret, empty), StatusCode::NOT_FOUND),
        // The organisation's owner reads it, and isn't a member.
        (posting(&owner, &secret, empty), StatusCode::FORBIDDEN),
        (posting(&owner, &open, empty), StatusCode::FORBIDDEN),
        (posting(&ada, &archived, empty), StatusCode::CONFLICT),
        (
            owner.patch(&post_uri(&post, ""), json!({"body": empty})),
            StatusCode::FORBIDDEN,
        ),
        (
            ada.patch(&post_uri(&post, ""), json!({"body": empty})),
            StatusCode::CONFLICT,
        ),
        (
            posting(&ada, &open, empty),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
    ];
    for (call, expected) in answers {
        assert_eq!(app.send(call).await.status(), expected);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posting_needs_membership_and_follows_the_posting_mode(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let member = app.person("Meg", "member").await;
    let open = app.group(&ada, "Open", "open").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    for group in [&open, &closed] {
        app.make_member(group, &moderator, "moderator").await;
        app.make_member(group, &member, "member").await;
    }

    let forbidden = (StatusCode::FORBIDDEN, json!("forbidden"));
    for group in [&open, &closed] {
        assert_eq!(
            code(app.send(posting(&owner, group, "Hi")).await).await,
            forbidden
        );
        assert_eq!(
            code(app.send(posting(&member, group, "Hi")).await).await.0,
            StatusCode::CREATED
        );
    }
    app.send(ada.patch(&group_uri(&open, ""), json!({"posting": "admins"})))
        .await;
    assert_eq!(
        code(app.send(posting(&member, &open, "Hi")).await).await,
        forbidden
    );
    assert_eq!(
        code(app.send(posting(&moderator, &open, "Hi")).await)
            .await
            .0,
        StatusCode::CREATED
    );
    let (_, group) = answer(app.send(member.get(&group_uri(&open, ""))).await).await;
    assert_eq!(group["viewer"]["canPost"], false);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn repeating_an_idempotency_key_returns_the_original_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let other = app.group(&ada, "Other", "open").await;
    app.make_member(&group, &grace, "member").await;

    let (status, first) = answer(
        app.send(with_key(posting(&ada, &group, "Once"), "compose-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, repeat) = answer(
        app.send(with_key(posting(&ada, &group, "Once"), "compose-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(repeat, first);
    let (status, same_text) = answer(
        app.send(with_key(posting(&ada, &group, " Once\r\n"), "compose-1"))
            .await,
    )
    .await;
    assert_eq!((status, &same_text["id"]), (StatusCode::OK, &first["id"]));
    for (target, body) in [(&other, "Once"), (&group, "Twice")] {
        let (status, problem) = answer(
            app.send(with_key(posting(&ada, target, body), "compose-1"))
                .await,
        )
        .await;
        assert_eq!(
            (status, &problem["errors"][0]["field"]),
            (StatusCode::UNPROCESSABLE_ENTITY, &json!("Idempotency-Key")),
            "a different post with a used key: {body}"
        );
    }

    let (status, graces) = answer(
        app.send(with_key(posting(&grace, &group, "Mine"), "compose-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "keys belong to their author");
    assert_ne!(graces["id"], first["id"]);
    let (status, fresh) = answer(
        app.send(with_key(posting(&ada, &group, "Again"), "compose-2"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_ne!(fresh["id"], first["id"]);
    let count: i64 = sqlx::query_scalar("select count(*) from posts")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 3);

    for bad in ["", "has space", &"k".repeat(65)] {
        let (status, problem) =
            answer(app.send(with_key(posting(&ada, &group, "Hi"), bad)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad:?}");
        assert_eq!(problem["errors"][0]["field"], "Idempotency-Key");
    }
    // Who may post is answered before what's wrong with the key.
    let secret = app.group(&ada, "Secret", "secret").await;
    let to_secret = with_key(posting(&grace, &secret, "Hi"), "has space");
    assert_eq!(
        code(app.send(to_secret).await).await.0,
        StatusCode::NOT_FOUND
    );
    let not_a_member = with_key(posting(&grace, &other, "Hi"), "has space");
    assert_eq!(
        code(app.send(not_a_member).await).await.0,
        StatusCode::FORBIDDEN
    );
    let reused_elsewhere = with_key(posting(&grace, &other, "Mine"), "compose-1");
    assert_eq!(
        code(app.send(reused_elsewhere).await).await.0,
        StatusCode::FORBIDDEN
    );
    app.send(ada.delete(&post_uri(&first, ""))).await;
    assert_eq!(
        code(
            app.send(with_key(posting(&ada, &group, "Once"), "compose-1"))
                .await
        )
        .await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "the post it created is gone"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_replay_matches_the_body_its_post_was_first_written_with(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let replay = |body: &str| with_key(posting(&ada, &group, body), "compose-1");

    let (status, created) = answer(app.send(replay("Original")).await).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, before_edits) = answer(app.send(replay("Original")).await).await;
    assert_eq!(
        (status, &before_edits["id"]),
        (StatusCode::OK, &created["id"])
    );
    for edit in ["Edited", "Edited again"] {
        let call = ada.patch(&post_uri(&created, ""), json!({"body": edit}));
        assert_eq!(app.send(call).await.status(), StatusCode::OK);

        let (status, replayed) = answer(app.send(replay(" Original\r\n")).await).await;
        assert_eq!(status, StatusCode::OK, "after editing to {edit:?}");
        assert_eq!(replayed["id"], created["id"]);
        assert_eq!(replayed["body"], edit, "the post as it is now");
        let (status, problem) = answer(app.send(replay(edit)).await).await;
        assert_eq!(
            (status, &problem["errors"][0]["field"]),
            (StatusCode::UNPROCESSABLE_ENTITY, &json!("Idempotency-Key")),
            "the key wrote {:?}, not {edit:?}",
            "Original"
        );
    }
    let count: i64 = sqlx::query_scalar("select count(*) from posts")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn mentions_and_hashtags_are_stored_and_follow_edits(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let stranger = Uuid::now_v7();

    let post = app
        .write(
            &ada,
            &group,
            &format!(
                "Thanks @[Grace](user:{}) and @[Nobody](user:{stranger})! #Launch #launch #Café `#code`",
                grace.id.to_string().to_uppercase()
            ),
        )
        .await;

    assert_eq!(stored_mentions(&app, &post).await, [grace.id]);
    assert_eq!(stored_hashtags(&app, &post).await, ["café", "launch"]);

    let (status, edited) = answer(
        app.send(ada.patch(
            &post_uri(&post, ""),
            json!({"body": format!("Thanks @[Alan](user:{}) #shipped", alan.id)}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(edited["editedAt"].is_string());
    assert_eq!(stored_mentions(&app, &post).await, [alan.id]);
    assert_eq!(stored_hashtags(&app, &post).await, ["shipped"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hashtags_of_50_characters_are_kept_whatever_normalising_does_to_them(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    // 50 characters as written; lowercasing İ adds a combining dot, so each grows past 50.
    for written in [format!("İstanbul{}", "a".repeat(42)), "İ".repeat(26)] {
        let (status, post) = answer(
            app.send(posting(&ada, &group, &format!("Off to #{written}")))
                .await,
        )
        .await;

        assert_eq!(status, StatusCode::CREATED, "#{written}: {post}");
        let tag = beacon_server::content::normalise_hashtag(&written).unwrap();
        assert!(tag.chars().count() > 50, "{tag}");
        assert_eq!(stored_hashtags(&app, &post).await, [tag]);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn authors_edit_their_posts_and_earlier_versions_are_kept(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &moderator, "moderator").await;
    let post = app.write(&ada, &group, "First draft").await;
    let edit = |by: &Person, body: &str| by.patch(&post_uri(&post, ""), json!({"body": body}));

    let (status, edited) = answer(app.send(edit(&ada, "Second draft")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(edited["body"], "Second draft");
    let (_, unchanged) = answer(app.send(edit(&ada, " Second draft\n")).await).await;
    assert_eq!(
        unchanged["editedAt"], edited["editedAt"],
        "the same body isn't an edit"
    );
    app.send(edit(&ada, "Final")).await;

    let revisions: Vec<(String, Uuid)> =
        sqlx::query_as("select body, edited_by from post_revisions where post_id = $1 order by id")
            .bind(id_of(&post))
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(
        revisions,
        [
            ("First draft".to_owned(), ada.id),
            ("Second draft".to_owned(), ada.id)
        ]
    );
    assert_eq!(
        code(app.send(edit(&moderator, "Moderated")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, problem) = answer(app.send(edit(&ada, "")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "body");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn authors_admins_and_moderators_delete_posts_for_everyone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let member = app.person("Meg", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.make_member(&group, &member, "member").await;
    let own = app.write(&member, &group, "Mine").await;
    let moderated = app.write(&member, &group, "Off topic").await;

    assert_eq!(
        code(app.send(owner.delete(&post_uri(&own, ""))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        app.send(member.delete(&post_uri(&own, ""))).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(moderator.delete(&post_uri(&moderated, "")))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );

    for post in [&own, &moderated] {
        for viewer in [&member, &moderator, &owner] {
            assert_eq!(
                code(app.send(viewer.get(&post_uri(post, ""))).await).await,
                (StatusCode::NOT_FOUND, json!("not_found"))
            );
        }
    }
    assert_eq!(
        code(app.send(member.delete(&post_uri(&own, ""))).await)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert!(app.audited("post.removed", id_of(&own)).await.is_empty());
    assert_eq!(
        app.audited("post.removed", id_of(&moderated)).await,
        [json!({"groupId": group["id"], "authorId": member.id})]
    );
    let (deleted_by, body): (Uuid, String) =
        sqlx::query_as("select deleted_by, body from posts where id = $1")
            .bind(id_of(&moderated))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(
        (deleted_by, body.as_str()),
        (moderator.id, "Off topic"),
        "kept for compliance"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn authors_delete_their_posts_even_after_leaving_a_closed_group(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    let mut posts = Vec::new();
    for group in [&closed, &secret] {
        app.make_member(group, &grace, "member").await;
        posts.push(app.write(&grace, group, "Before I left").await);
        let leave = grace.delete(&group_uri(group, &format!("/members/{}", grace.id)));
        assert_eq!(app.send(leave).await.status(), StatusCode::NO_CONTENT);
    }

    assert_eq!(
        code(app.send(grace.get(&post_uri(&posts[0], ""))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden")),
        "no longer readable"
    );
    let edit = grace.patch(&post_uri(&posts[0], ""), json!({"body": "Edited"}));
    assert_eq!(code(app.send(edit).await).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        app.send(grace.delete(&post_uri(&posts[0], "")))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        code(app.send(grace.delete(&post_uri(&posts[1], ""))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "a secret group they left"
    );
    assert!(
        app.audited("post.removed", id_of(&posts[0]))
            .await
            .is_empty()
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_and_moderators_pin_up_to_three_posts(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let member = app.person("Meg", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.make_member(&group, &member, "member").await;
    let mut posts = Vec::new();
    for n in 0..5 {
        posts.push(app.write(&member, &group, &format!("Post {n}")).await);
    }

    assert_eq!(
        code(app.send(member.post(&post_uri(&posts[0], "/pin"))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    for post in &posts[..3] {
        let (status, pinned) =
            answer(app.send(moderator.post(&post_uri(post, "/pin"))).await).await;
        assert_eq!((status, &pinned["pinned"]), (StatusCode::OK, &json!(true)));
    }
    let (status, again) = answer(app.send(ada.post(&post_uri(&posts[0], "/pin"))).await).await;
    assert_eq!(
        (status, &again["pinned"]),
        (StatusCode::OK, &json!(true)),
        "pinning is idempotent"
    );
    assert_eq!(
        code(app.send(ada.post(&post_uri(&posts[3], "/pin"))).await).await,
        (StatusCode::CONFLICT, json!("pin_limit"))
    );

    let (status, unpinned) = answer(app.send(ada.delete(&post_uri(&posts[0], "/pin"))).await).await;
    assert_eq!(
        (status, &unpinned["pinned"]),
        (StatusCode::OK, &json!(false))
    );
    assert_eq!(
        app.send(ada.post(&post_uri(&posts[3], "/pin")))
            .await
            .status(),
        StatusCode::OK
    );
    // A deleted pinned post no longer takes a place.
    app.send(member.delete(&post_uri(&posts[1], ""))).await;
    assert_eq!(
        app.send(ada.post(&post_uri(&posts[4], "/pin")))
            .await
            .status(),
        StatusCode::OK
    );

    assert_eq!(
        app.audited("post.pinned", id_of(&posts[0])).await,
        [json!({"groupId": group["id"]})]
    );
    assert_eq!(
        app.audited("post.unpinned", id_of(&posts[0])).await.len(),
        1
    );
    let entries = app.audit("post.pinned").await;
    let actors: Vec<_> = entries.iter().map(|entry| entry.actor_user_id).collect();
    assert_eq!(
        actors,
        [Some(moderator.id); 3]
            .into_iter()
            .chain([Some(ada.id); 2])
            .collect::<Vec<_>>()
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn creating_posts_and_groups_shares_a_limit_of_20_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    for n in 0..4 {
        app.group(&ada, &format!("Group {n}"), "open").await;
    }
    for n in 0..15 {
        app.write(&ada, &group, &format!("Post {n}")).await;
    }

    let (status, problem) = answer(app.send(posting(&ada, &group, "One too many")).await).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(problem["code"], "rate_limited");
    let response = app
        .send(
            ada.post("/api/v1/groups")
                .json(json!({"name": "More", "privacy": "open"})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");

    assert_eq!(
        app.send(posting(&grace, &group, "Someone else"))
            .await
            .status(),
        StatusCode::CREATED
    );
    let (status, _) = answer(app.send(posting(&ada, &group, "  ")).await).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid posts are refused first"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn editing_posts_is_limited_to_30_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&ada, &group, "Draft").await;
    let hers = app.write(&grace, &group, "Mine").await;
    let (uri, her_uri) = (post_uri(&post, ""), post_uri(&hers, ""));
    for n in 0..30 {
        let edit = ada.patch(&uri, json!({"body": format!("Draft {n}")}));
        assert_eq!(app.send(edit).await.status(), StatusCode::OK, "edit {n}");
    }

    let response = app
        .send(ada.patch(&uri, json!({"body": "One too many"})))
        .await;
    let retry_after = response.headers().get(header::RETRY_AFTER).cloned();
    let (status, problem) = answer(response).await;
    let invalid = app
        .send(ada.patch(&uri, json!({"body": "A bell \u{0007}"})))
        .await
        .status();
    let not_hers = app
        .send(ada.patch(&her_uri, json!({"body": "Not mine"})))
        .await
        .status();
    let graces = app
        .send(grace.patch(&her_uri, json!({"body": "Still mine"})))
        .await
        .status();

    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
    );
    assert!(retry_after.is_some());
    assert_eq!(
        invalid,
        StatusCode::UNPROCESSABLE_ENTITY,
        "what's wrong is said first"
    );
    assert_eq!(not_hers, StatusCode::FORBIDDEN, "and who may edit");
    assert_eq!(graces, StatusCode::OK, "everyone has a limit of their own");
}

/// The probe from the review: every connection of a small pool is a keyed post queued for one
/// group's lock. Each post, once the lock is its own, finishes on its own connection.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn keyed_posts_queued_for_a_group_need_no_second_connection(
    _options: PgPoolOptions,
    connect: PgConnectOptions,
) {
    const POOL: u32 = 4;
    let db = PgPoolOptions::new()
        .max_connections(POOL)
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(connect.clone())
        .await
        .unwrap();
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let mut holder = PgConnection::connect_with(&connect).await.unwrap();
    let mut observer = PgConnection::connect_with(&connect).await.unwrap();
    let held = lock_group(&mut holder, &group).await;
    let queued: Vec<_> = (0..POOL)
        .map(|n| {
            let post = posting(&ada, &group, &format!("Post {n}"));
            send_in_background(&app, with_key(post, &format!("key-{n}")))
        })
        .collect();
    until_waiting(&mut observer, i64::from(POOL)).await;

    held.commit().await.unwrap();

    for post in queued {
        let (status, body) = post.await.unwrap();
        assert_eq!(status, StatusCode::CREATED, "{body}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_that_will_be_refused_never_wait_for_the_groups_lock(
    _options: PgPoolOptions,
    connect: PgConnectOptions,
) {
    let db = PgPoolOptions::new()
        .connect_with(connect.clone())
        .await
        .unwrap();
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let announcements = app.group(&ada, "News", "open").await;
    app.make_member(&announcements, &grace, "member").await;
    sqlx::query("update groups set posting = 'admins' where id = $1")
        .bind(id_of(&announcements))
        .execute(&app.db)
        .await
        .unwrap();
    for n in 0..18 {
        app.write(&ada, &group, &format!("Post {n}")).await;
    }
    let mut holder = PgConnection::connect_with(&connect).await.unwrap();
    let mut holder_too = PgConnection::connect_with(&connect).await.unwrap();
    let _held = lock_group(&mut holder, &group).await;
    let _held_too = lock_group(&mut holder_too, &announcements).await;
    let quickly = |call: Call| {
        let app = app.clone();
        async move {
            let answered = async move { answer(app.send(call).await).await };
            tokio::time::timeout(Duration::from_secs(2), answered)
                .await
                .expect("answered without waiting for the lock")
        }
    };

    let (invalid, _) = quickly(posting(&ada, &group, "  ")).await;
    let (forbidden, _) = quickly(posting(&grace, &announcements, "Hi")).await;
    let (limited, problem) = quickly(posting(&ada, &group, "One too many")).await;

    assert_eq!(invalid, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(forbidden, StatusCode::FORBIDDEN);
    assert_eq!(
        (limited, &problem["code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited")),
        "the 20th create of the minute was the last"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_post_answer_carries_engagement_and_media_placeholders(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let (status, created) = answer(
        app.send(with_key(posting(&ada, &group, "Hello"), "compose-1"))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED);
    assert_placeholders(&created);
    let uri = post_uri(&created, "");
    for (what, call) in [
        (
            "replay",
            with_key(posting(&ada, &group, "Hello"), "compose-1"),
        ),
        ("get", ada.get(&uri)),
        ("edit", ada.patch(&uri, json!({"body": "Edited"}))),
        ("pin", ada.post(&post_uri(&created, "/pin"))),
        ("unpin", ada.delete(&post_uri(&created, "/pin"))),
    ] {
        let (status, post) = answer(app.send(call).await).await;
        assert_eq!(status, StatusCode::OK, "{what}: {post}");
        assert_eq!(post["id"], created["id"], "{what}");
        assert_placeholders(&post);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn new_posts_take_attachments_a_poll_and_link_preview(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let create = |request: Value| ada.post(&group_uri(&group, "/posts")).json(request);
    let upload = Uuid::now_v7();

    for request in [
        json!({"body": "Empty lists and null are nothing", "attachments": [], "poll": null}),
        json!({"body": "The preview can be turned off", "linkPreview": false}),
        json!({"body": "Both ways", "linkPreview": true}),
    ] {
        let (status, post) = answer(app.send(create(request.clone())).await).await;
        assert_eq!(status, StatusCode::CREATED, "{request}: {post}");
        assert_eq!(post["body"], request["body"]);
        assert_placeholders(&post);
    }

    // Attachments work (see attachments.rs); an upload that isn't there is refused.
    let (status, problem) = answer(
        app.send(create(
            json!({"body": "Files", "attachments": [{"id": upload}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "attachments[0].id");

    // Polls work too (see polls.rs).
    let (status, post) = answer(
        app.send(create(
            json!({"body": "Lunch?", "poll": {"options": ["Yes", "No"]}}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    assert_eq!(post["poll"]["options"].as_array().map(Vec::len), Some(2));
    assert_eq!(post["attachments"], json!([]));
    assert_eq!(post["linkPreview"], Value::Null);

    // What's wrong with the body, the attachments and the poll comes in one answer, in that
    // order.
    let (status, problem) = answer(
        app.send(create(json!({
            "body": "\u{200B}",
            "attachments": [{"id": upload}],
            "poll": {"options": ["Only"]},
        })))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"],
        json!([
            {"field": "body", "message": "Write something first."},
            {"field": "attachments", "message": "A post with a poll can't have attachments."},
            {"field": "poll.options", "message": "Give 2 to 10 options."},
        ]),
    );

    let malformed = [
        (json!({"body": "Hi", "attachments": null}), "attachments"),
        (
            json!({"body": "Hi", "attachments": [{"altText": "x"}]}),
            "attachments[0].id",
        ),
        (
            json!({"body": "Hi", "attachments": [{"id": "nope"}]}),
            "attachments[0].id",
        ),
        (
            json!({"body": "Hi", "attachments": [{"id": upload, "alt": "x"}]}),
            "attachments[0].alt",
        ),
        (json!({"body": "Hi", "linkPreview": "off"}), "linkPreview"),
        (json!({"body": "Hi", "linkPreview": null}), "linkPreview"),
        (
            json!({"body": "Hi", "poll": {"multipleChoice": true}}),
            "poll.options",
        ),
        (
            json!({"body": "Hi", "poll": {"options": ["A", "B"], "closesAt": "soon"}}),
            "poll.closesAt",
        ),
        (json!({"attachments": []}), "body"),
    ];
    for (request, field) in malformed {
        let (status, problem) = answer(app.send(create(request.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(problem["errors"][0]["field"], field, "{request}: {problem}");
    }
    let count: i64 = sqlx::query_scalar("select count(*) from posts")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 4);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_link_preview_turned_off_stays_off_through_edits_until_turned_on(db: PgPool) {
    // Test servers have previews off: `linkPreviewOff` is the author's choice either way.
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let create = |request: Value| ada.post(&group_uri(&group, "/posts")).json(request);
    let body = "See https://example.com/news";

    let (_, default) = answer(app.send(create(json!({"body": body}))).await).await;
    let (status, off) = answer(
        app.send(create(json!({"body": body, "linkPreview": false})))
            .await,
    )
    .await;

    assert_eq!(default["linkPreviewOff"], false);
    assert_eq!(
        (status, &off["linkPreviewOff"]),
        (StatusCode::CREATED, &json!(true))
    );
    let uri = post_uri(&off, "");
    let (_, edited) = answer(
        app.send(ada.patch(&uri, json!({"body": "See https://example.org/"})))
            .await,
    )
    .await;
    assert_eq!(
        edited["linkPreviewOff"], true,
        "an edit without linkPreview"
    );
    let (_, read) = answer(app.send(ada.get(&uri)).await).await;
    assert_eq!(read["linkPreviewOff"], true);
    let (_, on) = answer(
        app.send(ada.patch(&uri, json!({"linkPreview": true})))
            .await,
    )
    .await;
    assert_eq!(on["linkPreviewOff"], false);
    let (_, feed) = answer(app.send(ada.get(&group_uri(&group, "/posts"))).await).await;
    let in_feed: Vec<&Value> = feed["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|post| &post["linkPreviewOff"])
        .collect();
    assert_eq!(in_feed, [&json!(false), &json!(false)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_replay_ignores_the_link_preview_setting(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let create = |request: Value| {
        with_key(
            ada.post(&group_uri(&group, "/posts")).json(request),
            "compose-1",
        )
    };

    let (status, first) = answer(
        app.send(create(json!({"body": "Once", "linkPreview": false})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, replayed) = answer(app.send(create(json!({"body": "Once"}))).await).await;
    assert_eq!((status, &replayed), (StatusCode::OK, &first));
    let (status, problem) = answer(
        app.send(create(
            json!({"body": "Once", "poll": {"options": ["A", "B"]}}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"][0]["field"], "Idempotency-Key",
        "the post it created has no poll"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edits_change_at_least_one_field_and_refuse_polls(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Written first").await;
    let edit = |request: Value| ada.patch(&post_uri(&post, ""), request);

    for request in [
        json!({"linkPreview": false}),
        json!({"attachments": []}),
        json!({"body": " Written first\n", "attachments": [], "linkPreview": true}),
    ] {
        let (status, unchanged) = answer(app.send(edit(request.clone())).await).await;
        assert_eq!(status, StatusCode::OK, "{request}: {unchanged}");
        assert_eq!(unchanged["body"], "Written first", "{request}");
        assert_eq!(unchanged["editedAt"], Value::Null, "{request}");
        assert_placeholders(&unchanged);
    }

    let refused = [
        (
            json!({}),
            "body",
            "Change the body, the attachments or the link preview.",
        ),
        (
            json!({"attachments": [{"id": Uuid::now_v7(), "altText": "A photo"}]}),
            "attachments[0].id",
            "This upload isn't available: it may be attached elsewhere or deleted. Upload the \
             file again.",
        ),
        (
            json!({"body": "With a poll", "poll": {"options": ["Yes", "No"]}}),
            "poll",
            "This field isn't allowed here.",
        ),
    ];
    for (request, field, message) in refused {
        let (status, problem) = answer(app.send(edit(request.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(
            problem["errors"],
            json!([{"field": field, "message": message}]),
            "{request}"
        );
    }
    for (request, field) in [
        (json!({"body": null}), "body"),
        (json!({"attachments": null}), "attachments"),
        (json!({"linkPreview": 1}), "linkPreview"),
    ] {
        let (status, problem) = answer(app.send(edit(request.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["errors"][0]["field"], field, "{request}: {problem}");
    }
    // Who may edit is still answered first.
    assert_eq!(
        code(
            app.send(grace.patch(&post_uri(&post, ""), json!({"linkPreview": false})))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (_, now) = answer(app.send(ada.get(&post_uri(&post, ""))).await).await;
    assert_eq!(now["body"], "Written first");
    assert_eq!(now["editedAt"], Value::Null);
}
