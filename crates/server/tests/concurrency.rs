//! Requests that meet at the same group or post: each holds a row lock in a transaction of the
//! test's own, queues requests behind it, changes things, and lets go.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::accounts::TestApp;
use common::groups::{
    group_uri, hold_row, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use serde_json::json;
use sqlx::PgPool;

/// Generous: answers that don't wait for a lock come back in milliseconds.
const NO_WAIT: Duration = Duration::from_secs(5);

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
