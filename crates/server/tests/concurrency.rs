//! Requests that meet at the same group or post: each holds a row lock in a transaction of the
//! test's own, queues requests behind it, changes things, and lets go.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::{HeaderName, StatusCode};
use common::accounts::{Call, TestApp};
use common::groups::{
    group_uri, hold_row, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::PgPool;

/// Generous: answers that don't wait for a lock come back in milliseconds.
const NO_WAIT: Duration = Duration::from_secs(5);

/// Sends `calls` while the group's row is held, so each gets past every check made before
/// locking it, then lets go: they reach the locked part one after another, in no fixed order.
/// The answers, sorted by status.
async fn queued_behind_the_group(
    app: &TestApp,
    group: &Value,
    calls: [Call; 2],
) -> Vec<(StatusCode, Value)> {
    let held = hold_row(app, "groups", id_of(group)).await;
    let handles = calls.map(|call| send_in_background(app, call));
    until_waiting_for_locks(app, 2).await;
    drop(held);
    let mut answers = Vec::new();
    for handle in handles {
        answers.push(handle.await.unwrap());
    }
    answers.sort_by_key(|(status, _)| status.as_u16());
    answers
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn of_two_admins_leaving_at_once_one_stays(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bea, "admin").await;

    let leave = |who: &common::groups::Person| {
        who.delete(&group_uri(&group, &format!("/members/{}", who.id)))
    };
    let answers = queued_behind_the_group(&app, &group, [leave(&ada), leave(&bea)]).await;
    assert_eq!(answers[0].0, StatusCode::NO_CONTENT);
    assert_eq!(
        (answers[1].0, &answers[1].1["code"]),
        (StatusCode::CONFLICT, &json!("last_admin"))
    );
    let admins: i64 = sqlx::query_scalar(
        "select count(*) from group_members where group_id = $1 and role = 'admin'",
    )
    .bind(id_of(&group))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(admins, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn of_two_pins_at_once_past_the_limit_one_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bea, "moderator").await;
    let mut posts = Vec::new();
    for n in 0..4 {
        posts.push(app.write(&ada, &group, &format!("Post {n}")).await);
    }
    for post in &posts[..2] {
        let (status, _) =
            common::groups::answer(app.send(ada.post(&post_uri(post, "/pin"))).await).await;
        assert_eq!(status, StatusCode::OK);
    }

    let answers = queued_behind_the_group(
        &app,
        &group,
        [
            ada.post(&post_uri(&posts[2], "/pin")),
            bea.post(&post_uri(&posts[3], "/pin")),
        ],
    )
    .await;
    assert_eq!(answers[0].0, StatusCode::OK);
    assert_eq!(
        (answers[1].0, &answers[1].1["code"]),
        (StatusCode::CONFLICT, &json!("pin_limit"))
    );
    let pinned: i64 = sqlx::query_scalar(
        "select count(*) from posts where group_id = $1 and pinned_at is not null",
    )
    .bind(id_of(&group))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(pinned, 3);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn asking_twice_at_once_to_join_makes_one_request(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;

    let join = || cy.post(&group_uri(&group, "/join"));
    let answers = queued_behind_the_group(&app, &group, [join(), join()]).await;
    assert_eq!(
        (answers[0].0, answers[1].0),
        (StatusCode::OK, StatusCode::OK)
    );
    assert_eq!(answers[0].1["request"]["user"]["id"], json!(cy.id));
    assert_eq!(answers[0].1["request"]["id"], answers[1].1["request"]["id"]);
    let pending: i64 = sqlx::query_scalar(
        "select count(*) from group_join_requests where group_id = $1 and user_id = $2",
    )
    .bind(id_of(&group))
    .bind(cy.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(pending, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_same_post_sent_twice_at_once_is_posted_once(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let send = || {
        ada.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Once #launch"}))
            .header(HeaderName::from_static("idempotency-key"), "compose-1")
    };
    let answers = queued_behind_the_group(&app, &group, [send(), send()]).await;
    assert_eq!(
        (answers[0].0, answers[1].0),
        (StatusCode::OK, StatusCode::CREATED)
    );
    assert_eq!(answers[0].1, answers[1].1);
    let (posts, counted): (i64, Option<i32>) = sqlx::query_as(
        "select (select count(*) from posts where author_id = $1), \
                (select post_count from group_hashtag_counts where group_id = $2 and tag = 'launch')",
    )
    .bind(ada.id)
    .bind(id_of(&group))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!((posts, counted), (1, Some(1)));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_request_queued_behind_a_demotion_sees_the_new_role(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bea, "admin").await;

    let mut held = hold_row(&app, "groups", id_of(&group)).await;
    let rename = send_in_background(
        &app,
        bea.patch(&group_uri(&group, ""), json!({"name": "Bea's engines"})),
    );
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update group_members set role = 'member' where group_id = $1 and user_id = $2")
        .bind(id_of(&group))
        .bind(bea.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, problem) = rename.await.unwrap();
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn outsiders_get_their_404_without_waiting_for_a_secret_groups_locks(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Skunkworks", "secret").await;
    let post = app.write(&ada, &group, "Plans").await;

    let held_group = hold_row(&app, "groups", id_of(&group)).await;
    let held_post = hold_row(&app, "posts", id_of(&post)).await;
    for call in [
        owner.patch(&group_uri(&group, ""), json!({"name": "Mine"})),
        owner.post(&group_uri(&group, "/join")),
        owner
            .post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Hi"})),
        owner.patch(&post_uri(&post, ""), json!({"body": "Edited"})),
        owner.delete(&post_uri(&post, "")),
        owner.post(&post_uri(&post, "/pin")),
    ] {
        let answer = tokio::time::timeout(NO_WAIT, send_in_background(&app, call))
            .await
            .expect("answered without waiting for the lock")
            .unwrap();
        assert_eq!(answer.0, StatusCode::NOT_FOUND);
    }
    drop((held_group, held_post));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_replay_that_waited_for_its_original_matches_it_even_once_edited(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    // The original, already edited, not yet committed: the replay finds nothing at first and
    // then waits at its insert for this transaction's key.
    let mut original = app.db.begin().await.unwrap();
    let post: uuid::Uuid = sqlx::query_scalar(
        "insert into posts (group_id, author_id, body, idempotency_key, edited_at) \
         values ($1, $2, 'Edited', 'compose-1', now()) returning id",
    )
    .bind(id_of(&group))
    .bind(ada.id)
    .fetch_one(&mut *original)
    .await
    .unwrap();
    sqlx::query(
        "insert into post_revisions (post_id, body, edited_by) values ($1, 'Original', $2)",
    )
    .bind(post)
    .bind(ada.id)
    .execute(&mut *original)
    .await
    .unwrap();
    let replay = send_in_background(
        &app,
        ada.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Original"}))
            .header(HeaderName::from_static("idempotency-key"), "compose-1"),
    );
    until_waiting_for_locks(&app, 1).await;
    original.commit().await.unwrap();

    let (status, replayed) = replay.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{replayed}");
    assert_eq!(replayed["id"], json!(post));
    assert_eq!(replayed["body"], "Edited");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn readers_get_their_403_on_pins_without_waiting_for_the_groups_lock(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let meg = app.person("Meg", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &meg, "member").await;
    let unpinned = app.write(&ada, &group, "Plans").await;
    let pinned = app.write(&ada, &group, "Rules").await;
    let pin = app.send(ada.post(&post_uri(&pinned, "/pin"))).await;
    assert_eq!(pin.status(), StatusCode::OK);

    let held = hold_row(&app, "groups", id_of(&group)).await;
    for (who, call) in [
        ("an outsider", owner.post(&post_uri(&unpinned, "/pin"))),
        ("a member", meg.post(&post_uri(&unpinned, "/pin"))),
        ("a member", meg.delete(&post_uri(&pinned, "/pin"))),
    ] {
        let answer = tokio::time::timeout(NO_WAIT, send_in_background(&app, call))
            .await
            .unwrap_or_else(|_| panic!("{who} waited for the group's lock"))
            .unwrap();
        assert_eq!(answer.0, StatusCode::FORBIDDEN, "{who}");
    }
    drop(held);
}

/// A post being written holds its group's row only `for share` until its last moment (B4 of the
/// load test), so comments in the group go ahead meanwhile; changes to the group still wait for
/// it. The post is held mid-way, at its hashtag's count, by a transaction of the test's own.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_comment_in_the_group_goes_ahead_while_a_post_is_written(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bea, "member").await;
    let earlier = app.write(&ada, &group, "First #launch").await;
    let mut held = app.db.begin().await.unwrap();
    sqlx::query(
        "select 1 from group_hashtag_counts where group_id = $1 and tag = 'launch' for update",
    )
    .bind(id_of(&group))
    .execute(&mut *held)
    .await
    .unwrap();
    let post = send_in_background(
        &app,
        ada.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Second #launch"})),
    );
    until_waiting_for_locks(&app, 1).await;

    let comment = bea
        .post(&post_uri(&earlier, "/comments"))
        .json(json!({"body": "Meanwhile"}));
    let (status, _) = tokio::time::timeout(NO_WAIT, send_in_background(&app, comment))
        .await
        .expect("the comment waited for the post")
        .unwrap();
    assert_eq!(status, StatusCode::CREATED);
    // Archiving the group waits for the post, which then finishes first.
    let archive = send_in_background(&app, ada.post(&group_uri(&group, "/archive")));
    until_waiting_for_locks(&app, 2).await;
    held.commit().await.unwrap();

    let (status, posted) = post.await.unwrap();
    assert_eq!(status, StatusCode::CREATED, "{posted}");
    let (status, archived) = archive.await.unwrap();
    assert!(status.is_success(), "{status}: {archived}");
    let (last_post_at, archived): (time::OffsetDateTime, bool) =
        sqlx::query_as("select last_post_at, archived_at is not null from groups where id = $1")
            .bind(id_of(&group))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(archived);
    let created = time::OffsetDateTime::parse(
        posted["createdAt"].as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap();
    assert!(last_post_at >= created, "{last_post_at} < {created}");
}

/// Posts in one group are still written one at a time, so two at once both go through: neither
/// waits at its last moment for the other's hold on the group's row.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_posts_at_once_in_one_group_both_go_through(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bea, "member").await;

    let post = |who: &common::groups::Person, body: &str| {
        who.post(&group_uri(&group, "/posts"))
            .json(json!({"body": body}))
    };
    let answers = queued_behind_the_group(
        &app,
        &group,
        [post(&ada, "Mine #launch"), post(&bea, "Also mine #launch")],
    )
    .await;

    assert_eq!(
        (answers[0].0, answers[1].0),
        (StatusCode::CREATED, StatusCode::CREATED),
        "{answers:?}"
    );
}
