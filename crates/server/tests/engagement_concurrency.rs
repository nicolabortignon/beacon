//! Engagement requests that meet: each test holds a row lock in a transaction of its own,
//! queues requests behind it, changes things, and lets go.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::{HeaderName, StatusCode};
use common::accounts::{Call, TestApp};
use common::engagement::comment_uri;
use common::groups::{
    Person, hold_row, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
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
    let mut answers = [first.await.unwrap(), second.await.unwrap()];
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

/// A poll by the organisation's owner in the company group, which everyone belongs to: the
/// owner, Ada, and the post.
async fn lunch_poll(app: &TestApp) -> (Person, Person, Value) {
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
    (owner, ada, post)
}

/// `by`'s vote for the first option of `post`'s poll.
fn first_option(by: &Person, post: &Value) -> Call {
    by.put(
        &post_uri(post, "/poll/votes"),
        json!({"optionIds": [post["poll"]["options"][0]["id"]]}),
    )
}

async fn vote_count(app: &TestApp, post: &Value) -> i64 {
    sqlx::query_scalar("select count(*) from poll_votes where post_id = $1")
        .bind(id_of(post))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_vote_queued_behind_closing_the_poll_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada, post) = lunch_poll(&app).await;

    let mut held = hold_row(&app, "polls", id_of(&post)).await;
    let vote = send_in_background(&app, first_option(&ada, &post));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update polls set closed_at = now(), closed_by = $2 where post_id = $1")
        .bind(id_of(&post))
        .bind(owner.id)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, problem) = vote.await.unwrap();
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("poll_closed"))
    );
    assert_eq!(vote_count(&app, &post).await, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requests_queued_while_a_polls_closing_time_passes_find_it_closed(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada, post) = lunch_poll(&app).await;

    let mut held = hold_row(&app, "polls", id_of(&post)).await;
    let vote = send_in_background(&app, first_option(&ada, &post));
    until_waiting_for_locks(&app, 1).await;
    let close = send_in_background(&app, owner.post(&post_uri(&post, "/poll/close")));
    until_waiting_for_locks(&app, 2).await;
    // Its closing time comes while they wait.
    sqlx::query("update polls set closes_at = clock_timestamp() where post_id = $1")
        .bind(id_of(&post))
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, problem) = vote.await.unwrap();
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("poll_closed"))
    );
    assert_eq!(vote_count(&app, &post).await, 0);
    let (status, closed) = close.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{closed}");
    assert_eq!(
        closed["closedAt"], closed["closesAt"],
        "closed by itself: {closed}"
    );
    let closed_by: Option<Uuid> =
        sqlx::query_scalar("select closed_by from polls where post_id = $1")
            .bind(id_of(&post))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(closed_by, None, "not closed by hand");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_poll_closed_behind_a_vote_closes_after_it(db: PgPool) {
    let app = TestApp::new(db);
    let (owner, ada, post) = lunch_poll(&app).await;

    let mut held = hold_row(&app, "polls", id_of(&post)).await;
    let close = send_in_background(&app, owner.post(&post_uri(&post, "/poll/close")));
    until_waiting_for_locks(&app, 1).await;
    // A vote that had the poll first.
    sqlx::query(
        "insert into poll_votes (option_id, post_id, user_id, created_at) \
         values ($1, $2, $3, clock_timestamp())",
    )
    .bind(id_of(&post["poll"]["options"][0]))
    .bind(id_of(&post))
    .bind(ada.id)
    .execute(&mut *held)
    .await
    .unwrap();
    held.commit().await.unwrap();

    let (status, closed) = close.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{closed}");
    assert_eq!(closed["voterCount"], 1);
    let (closed_at, voted_at): (OffsetDateTime, OffsetDateTime) = sqlx::query_as(
        "select p.closed_at, v.created_at from polls p join poll_votes v using (post_id) \
         where p.post_id = $1",
    )
    .bind(id_of(&post))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(
        closed_at >= voted_at,
        "closed at {closed_at}, before the vote at {voted_at}"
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
    let bo = app.person("Bo", "member").await;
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

    // A plain member gets 404 in the secret group and 403 in the open one; the organisation's
    // owner, who reads both, 403 in both.
    for ((group, post, comment), (person, expected)) in targets
        .iter()
        .zip([(&bo, StatusCode::NOT_FOUND), (&bo, StatusCode::FORBIDDEN)])
        .chain(targets.iter().zip([
            (&owner, StatusCode::FORBIDDEN),
            (&owner, StatusCode::FORBIDDEN),
        ]))
    {
        let held_group = hold_row(&app, "groups", id_of(group)).await;
        let held_post = hold_row(&app, "posts", id_of(post)).await;
        for call in [
            person
                .post(&post_uri(post, "/comments"))
                .json(json!({"body": "Hi"})),
            person.patch(&comment_uri(comment, ""), json!({"body": "Mine"})),
            person.delete(&comment_uri(comment, "")),
            person.put(&post_uri(post, "/reaction"), json!({"type": "like"})),
            person.put(&comment_uri(comment, "/reaction"), json!({"type": "like"})),
            person.put(
                &post_uri(post, "/poll/votes"),
                json!({"optionIds": [post["poll"]["options"][0]["id"]]}),
            ),
            person.post(&post_uri(post, "/poll/close")),
        ] {
            let (status, _) = tokio::time::timeout(NO_WAIT, send_in_background(&app, call))
                .await
                .expect("answered without waiting for the locks")
                .unwrap();
            assert_eq!(status, expected, "{}", group["name"]);
        }
        drop((held_group, held_post));
    }
    let count: i64 =
        sqlx::query_scalar("select count(*) from comments where author_id in ($1, $2)")
            .bind(owner.id)
            .bind(bo.id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(count, 0);
}
