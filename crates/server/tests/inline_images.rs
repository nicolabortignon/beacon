//! Images placed in a post's text (Mirfak): `![alt](attachment:<id>)` alone on a line places one
//! of the post's own images there. Which images a post may place, on create and edit; their
//! descriptions; comments and chat messages, which place none; search over what the images say.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::TestApp;
use common::chat::conversation_uri;
use common::groups::{answer, post_uri};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

fn only_in_posts() -> serde_json::Value {
    json!([{"field": "body", "message": "Images can only be placed in posts."}])
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_place_no_images(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "The new office").await;
    let body = format!("Look:\n![The lobby](attachment:{})", Uuid::now_v7());

    let (status, problem) = answer(
        app.send(
            ada.post(&post_uri(&post, "/comments"))
                .json(json!({"body": body})),
        )
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"], only_in_posts());
    let comment = app.comment(&ada, &post, "Lovely").await;
    let (status, problem) = answer(
        app.send(ada.patch(
            &format!("/api/v1/comments/{}", comment["id"].as_str().unwrap()),
            json!({"body": body}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"], only_in_posts(), "nor by editing");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn chat_messages_place_no_images(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;

    let (status, problem) = answer(
        app.send(
            ada.post(&conversation_uri(&chat, "/messages"))
                .json(json!({"body": format!("![](attachment:{})", Uuid::now_v7())})),
        )
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"], only_in_posts());
}
