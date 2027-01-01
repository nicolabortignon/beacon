//! Engagement requests that meet: each test holds a row lock in a transaction of its own,
//! queues requests behind it, changes things, and lets go.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::{HeaderName, StatusCode};
use common::accounts::TestApp;
use common::engagement::comment_uri;
use common::groups::{hold_row, id_of, post_uri, send_in_background, until_waiting_for_locks};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Generous: answers that don't wait for a lock come back in milliseconds.
const NO_WAIT: Duration = Duration::from_secs(5);

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_same_comment_sent_twice_at_once_is_commented_once(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let send = || {
        ada.post(&post_uri(&post, "/comments"))
            .json(json!({"body": "Once"}))
            .header(HeaderName::from_static("idempotency-key"), "comment-1")
    };

    let held = hold_row(&app, "groups", id_of(&group)).await;
    let first = send_in_background(&app, send());
    let second = send_in_background(&app, send());
    until_waiting_for_locks(&app, 2).await;
    drop(held);
    let mut answers = vec![first.await.unwrap(), second.await.unwrap()];
    answers.sort_by_key(|(status, _)| status.as_u16());

    assert_eq!(
        (answers[0].0, answers[1].0),
        (StatusCode::OK, StatusCode::CREATED)
    );
    assert_eq!(answers[0].1, answers[1].1);
    let count: i64 = sqlx::query_scalar("select count(*) from comments where author_id = $1")
        .bind(ada.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_votes_at_once_in_a_single_choice_poll_leave_one(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write_poll(
            &owner,
            &company,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    let vote = |n: usize| {
        ada.put(
            &post_uri(&post, "/poll/votes"),
            json!({"optionIds": [post["poll"]["options"][n]["id"]]}),
        )
    };

    let held = hold_row(&app, "groups", id_of(&company)).await;
    let first = send_in_background(&app, vote(0));
    let second = send_in_background(&app, vote(1));
    until_waiting_for_locks(&app, 2).await;
    drop(held);
    let answers = [first.await.unwrap(), second.await.unwrap()];

    for (status, poll) in &answers {
        assert_eq!(*status, StatusCode::OK, "{poll}");
    }
    let votes: Vec<Uuid> =
        sqlx::query_scalar("select option_id from poll_votes where post_id = $1 and user_id = $2")
            .bind(id_of(&post))
            .bind(ada.id)
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(
        votes.len(),
        1,
        "one vote in a single-choice poll: {votes:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_comment_queued_behind_archiving_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;

    let mut held = hold_row(&app, "groups", id_of(&group)).await;
    let comment = send_in_background(
        &app,
        ada.post(&post_uri(&post, "/comments"))
            .json(json!({"body": "Just in time?"})),
    );
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update groups set archived_at = now() where id = $1")
        .bind(id_of(&group))
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, problem) = comment.await.unwrap();
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("group_archived"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reply_queued_behind_its_parents_deletion_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let parent = app.comment(&ada, &post, "Parent").await;

    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from comments where id = $1 for update")
        .bind(id_of(&parent))
        .execute(&mut *held)
        .await
        .unwrap();
    let reply = send_in_background(
        &app,
        ada.post(&post_uri(&post, "/comments"))
            .json(json!({"body": "Reply", "parentId": parent["id"]})),
    );
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update comments set deleted_at = now(), deleted_by = $2 where id = $1")
        .bind(id_of(&parent))
        .bind(ada.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, problem) = reply.await.unwrap();
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("parentId"))
    );
    let replies: i64 = sqlx::query_scalar("select count(*) from comments where parent_id = $1")
        .bind(id_of(&parent))
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(replies, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn outsiders_get_their_answer_without_waiting_for_a_groups_locks(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let secret = app.group(&ada, "Skunkworks", "secret").await;
    let open = app.group(&ada, "Engines", "open").await;
    let mut targets: Vec<(Value, Value, Value)> = Vec::new();
    for group in [&secret, &open] {
        let post = app
            .write_poll(
                &ada,
                group,
                "Lunch?",
                json!({"options": ["Pizza", "Salad"]}),
            )
            .await;
        let comment = app.comment(&ada, &post, "Pizza").await;
        targets.push((group.clone(), post, comment));
    }

    for ((group, post, comment), expected) in targets
        .iter()
        .zip([StatusCode::NOT_FOUND, StatusCode::FORBIDDEN])
    {
        let held_group = hold_row(&app, "groups", id_of(group)).await;
        let held_post = hold_row(&app, "posts", id_of(post)).await;
        for call in [
            owner
                .post(&post_uri(post, "/comments"))
                .json(json!({"body": "Hi"})),
            owner.patch(&comment_uri(comment, ""), json!({"body": "Mine"})),
            owner.delete(&comment_uri(comment, "")),
            owner.put(&post_uri(post, "/reaction"), json!({"type": "like"})),
            owner.put(&comment_uri(comment, "/reaction"), json!({"type": "like"})),
            owner.put(
                &post_uri(post, "/poll/votes"),
                json!({"optionIds": [post["poll"]["options"][0]["id"]]}),
            ),
            owner.post(&post_uri(post, "/poll/close")),
        ] {
            let (status, _) = tokio::time::timeout(NO_WAIT, send_in_background(&app, call))
                .await
                .expect("answered without waiting for the locks")
                .unwrap();
            assert_eq!(status, expected, "{}", group["name"]);
        }
        drop((held_group, held_post));
    }
    let count: i64 = sqlx::query_scalar("select count(*) from comments where author_id = $1")
        .bind(owner.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
