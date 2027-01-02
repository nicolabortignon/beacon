//! Images placed in a post's text (Mirfak): `![alt](attachment:<id>)` alone on a line places one
//! of the post's own images there. Which images a post may place, on create and edit; their
//! descriptions; comments and chat messages, which place none; search over what the images say.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::chat::conversation_uri;
use common::groups::{Person, answer, group_uri, post_uri};
use common::media::PDF;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const NOT_ATTACHED: &str =
    "An image in the text isn't attached to this post. Attach it, or take it out of the text.";
const A_FILE: &str = "Only images can go in the text. Files stay in the list below the post.";
const TWICE: &str = "Each image can be in the text only once.";
const STILL_PLACED: &str =
    "An image you removed is still in the text. Take it out of the text too.";
const UNAVAILABLE: &str =
    "This upload isn't available: it may be on another post or deleted. Upload the file again.";

fn only_in_posts() -> Value {
    json!([{"field": "body", "message": "Images can only be placed in posts."}])
}

fn posting(by: &Person, group: &Value, request: Value) -> Call {
    by.post(&group_uri(group, "/posts")).json(request)
}

/// `![alt](attachment:<id>)`, the image block that places `upload`.
fn placed(alt: &str, upload: &Value) -> String {
    format!("![{alt}](attachment:{})", upload["id"].as_str().unwrap())
}

fn errors(fields: &[(&str, &str)]) -> Value {
    fields
        .iter()
        .map(|(field, message)| json!({"field": field, "message": message}))
        .collect()
}

/// An image upload of `by`'s, recorded straight in the database: attaching one needs no bytes.
async fn image_upload(app: &TestApp, by: &Person) -> Value {
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into media (id, owner_id, kind, name, content_type, size, width, height, \
                            placeholder, storage_key) \
         values ($1, $2, 'image', 'photo.jpg', 'image/jpeg', 1234, 800, 600, 'aGFzaA==', $3)",
    )
    .bind(id)
    .bind(by.id)
    .bind(format!("00/{id}"))
    .execute(&app.db)
    .await
    .unwrap();
    json!({"id": id})
}

async fn post_count(app: &TestApp) -> i64 {
    sqlx::query_scalar("select count(*) from posts")
        .fetch_one(&app.db)
        .await
        .unwrap()
}

fn ids_of(attachments: &Value) -> Vec<Value> {
    attachments
        .as_array()
        .expect("a list of attachments")
        .iter()
        .map(|attachment| attachment["id"].clone())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_places_its_own_images_in_its_text(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let lobby = image_upload(&app, &ada).await;
    let desk = image_upload(&app, &ada).await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let body = format!(
        "The new office is open.\n{}\nMore soon.\n\n{}",
        placed("The lobby", &lobby),
        placed("", &desk)
    );

    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": format!("  {body}\r\n"), "attachments": [
                {"id": report["id"]},
                {"id": desk["id"], "altText": "A standing desk"},
                {"id": lobby["id"]},
            ]}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{post}");
    assert_eq!(post["body"], body, "stored as written");
    assert_eq!(
        ids_of(&post["attachments"]),
        [
            report["id"].clone(),
            desk["id"].clone(),
            lobby["id"].clone()
        ],
        "the list is as sent: clients find the placed ones in the body"
    );
    let (_, seen) = answer(app.send(grace.get(&post_uri(&post, ""))).await).await;
    assert_eq!(seen["body"], body);
    // Images beside text, or any in a post without attachments, are only alt text: nothing to
    // check.
    let aside = app
        .write(
            &ada,
            &group,
            &format!("See {} here", placed("x", &json!({"id": Uuid::now_v7()}))),
        )
        .await;
    assert_eq!(aside["attachments"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_places_only_its_own_images_each_once(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let photo = image_upload(&app, &ada).await;
    let elsewhere = image_upload(&app, &ada).await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let graces = image_upload(&app, &grace).await;
    let before = post_count(&app).await;

    for (body, attachments, expected) in [
        (
            placed("Not in the list", &elsewhere),
            json!([{"id": photo["id"]}]),
            errors(&[("body", NOT_ATTACHED)]),
        ),
        (
            format!("Notes\n{}", placed("The report", &report)),
            json!([{"id": report["id"]}, {"id": photo["id"]}]),
            errors(&[("body", A_FILE)]),
        ),
        (
            format!(
                "{}\n\nAgain:\n{}",
                placed("One", &photo),
                placed("Two", &photo)
            ),
            json!([{"id": photo["id"]}]),
            errors(&[("body", TWICE)]),
        ),
        (
            // Someone else's upload is refused as any unavailable one, telling nothing about it.
            placed("Theirs", &graces),
            json!([{"id": graces["id"]}]),
            errors(&[("attachments[0].id", UNAVAILABLE)]),
        ),
        (
            placed("Theirs", &graces),
            json!([{"id": photo["id"]}]),
            errors(&[("body", NOT_ATTACHED)]),
        ),
        (
            // With what else is wrong with the request, in one answer.
            placed("Nowhere", &json!({"id": Uuid::now_v7()})),
            json!([{"id": photo["id"]}, {"id": photo["id"]}]),
            errors(&[
                ("body", NOT_ATTACHED),
                ("attachments[1].id", "This upload is already in the list."),
            ]),
        ),
    ] {
        let request = json!({"body": body, "attachments": attachments});

        let (status, problem) =
            answer(app.send(posting(&ada, &group, request.clone())).await).await;

        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(problem["errors"], expected, "{request}");
    }
    assert_eq!(post_count(&app).await, before, "nothing was posted");
    let attached: i64 = sqlx::query_scalar("select count(*) from post_attachments")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(attached, 0, "nothing was attached");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn placed_images_are_described_on_one_line_in_at_most_300_characters(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let photo = image_upload(&app, &ada).await;

    for (alt, message) in [
        (
            "é".repeat(301),
            "Describe each image in the text in at most 300 characters.",
        ),
        (
            "A \u{202E}god".to_owned(),
            "Keep each image's description on one line, without invisible formatting characters.",
        ),
    ] {
        let (status, problem) = answer(
            app.send(posting(
                &ada,
                &group,
                json!({"body": placed(&alt, &photo), "attachments": [{"id": photo["id"]}]}),
            ))
            .await,
        )
        .await;

        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{alt:.20}");
        assert_eq!(problem["errors"], errors(&[("body", message)]), "{alt:.20}");
    }
    let longest = "é".repeat(300);
    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": placed(&longest, &photo), "attachments": [{"id": photo["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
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

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_edit_of_the_list_keeps_the_images_the_text_places(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let lobby = image_upload(&app, &ada).await;
    let desk = image_upload(&app, &ada).await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let body = format!("The office:\n{}", placed("The lobby", &lobby));
    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": body, "attachments": [
                {"id": lobby["id"]}, {"id": desk["id"]}, {"id": report["id"]},
            ]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    let uri = post_uri(&post, "");

    let (status, problem) = answer(
        app.send(ada.patch(
            &uri,
            json!({"attachments": [{"id": desk["id"]}, {"id": report["id"]}]}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"], errors(&[("attachments", STILL_PLACED)]));
    let (_, unchanged) = answer(app.send(ada.get(&uri)).await).await;
    assert_eq!(
        ids_of(&unchanged["attachments"]),
        [
            lobby["id"].clone(),
            desk["id"].clone(),
            report["id"].clone()
        ]
    );
    // Images the text doesn't place come and go as before.
    let (status, edited) = answer(
        app.send(ada.patch(
            &uri,
            json!({"attachments": [{"id": report["id"]}, {"id": lobby["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    // Taking the image out of the text and the list together is fine.
    let (status, edited) = answer(
        app.send(ada.patch(
            &uri,
            json!({"body": "The office is open.", "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["body"], "The office is open.");
    assert_eq!(ids_of(&edited["attachments"]), [report["id"].clone()]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_edit_of_the_text_places_only_the_posts_own_images(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let lobby = image_upload(&app, &ada).await;
    let desk = image_upload(&app, &ada).await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let unattached = image_upload(&app, &ada).await;
    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "The office", "attachments": [
                {"id": lobby["id"]}, {"id": desk["id"]}, {"id": report["id"]},
            ]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    let uri = post_uri(&post, "");

    // Checked against the attachments the post has when the edit doesn't send them, and against
    // the new list when it does.
    for (request, expected) in [
        (
            json!({"body": placed("Not attached", &unattached)}),
            errors(&[("body", NOT_ATTACHED)]),
        ),
        (
            json!({"body": placed("The report", &report)}),
            errors(&[("body", A_FILE)]),
        ),
        (
            json!({"body": format!("{}\n{}", placed("A", &desk), placed("B", &desk))}),
            errors(&[("body", TWICE)]),
        ),
        (
            json!({"body": placed("The lobby", &lobby), "attachments": [{"id": desk["id"]}]}),
            errors(&[("body", NOT_ATTACHED)]),
        ),
    ] {
        let (status, problem) = answer(app.send(ada.patch(&uri, request.clone())).await).await;

        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["errors"], expected, "{request}");
    }
    let (_, unchanged) = answer(app.send(ada.get(&uri)).await).await;
    assert_eq!(unchanged["body"], "The office");

    // A grid image is placed by editing the body alone.
    let body = format!("The office\n{}", placed("The desk", &desk));
    let (status, edited) = answer(app.send(ada.patch(&uri, json!({"body": body}))).await).await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["body"], body);
    assert_eq!(
        ids_of(&edited["attachments"]),
        [
            lobby["id"].clone(),
            desk["id"].clone(),
            report["id"].clone()
        ]
    );
    // An upload the same edit attaches can be placed too.
    let body = format!("{body}\n{}", placed("New", &unattached));
    let (status, edited) = answer(
        app.send(ada.patch(
            &uri,
            json!({"body": body, "attachments": [{"id": desk["id"]}, {"id": unattached["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(
        ids_of(&edited["attachments"]),
        [desk["id"].clone(), unattached["id"].clone()]
    );
}
