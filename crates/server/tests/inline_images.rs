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
use common::media::{PDF, phone_photo};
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
    "This upload isn't available: it may be attached elsewhere or deleted. Upload the file again.";
/// The last migration before posts had `image_text` (0026).
const BEFORE_IMAGE_TEXT: i64 = 25;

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
async fn a_profile_photo_or_a_chat_attachment_is_never_placed(db: PgPool) {
    // Both have `attached_at` set on their media, so no post takes them, listed or not.
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let upload = app.upload(&ada, "me.jpg", &phone_photo(300, 300, 1)).await;
    let (status, user) = answer(
        app.send(ada.put("/api/v1/users/me/photo", json!({"uploadId": upload["id"]})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{user}");
    let thumb = user["photo"]["thumb"].as_str().expect("a photo");
    let photo =
        json!({"id": thumb.trim_start_matches("/api/v1/media/").trim_end_matches("/thumb")});
    let shared = image_upload(&app, &ada).await;
    let chat = app.direct(&ada, &bo).await;
    let (status, message) = answer(
        app.send(
            ada.post(&conversation_uri(&chat, "/messages"))
                .json(json!({"body": "", "attachments": [{"id": shared["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{message}");

    for taken in [&photo, &shared] {
        let body = placed("Me", taken);
        let listed = json!({"body": body, "attachments": [{"id": taken["id"]}]});
        let (status, problem) = answer(app.send(posting(&ada, &group, listed)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(
            problem["errors"],
            errors(&[("attachments[0].id", UNAVAILABLE)])
        );

        let (status, problem) =
            answer(app.send(posting(&ada, &group, json!({"body": body}))).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(problem["errors"], errors(&[("body", NOT_ATTACHED)]));
    }
    assert_eq!(post_count(&app).await, 0);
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

/// The IDs of the posts `viewer` finds searching for `q`.
async fn found(app: &TestApp, viewer: &Person, q: &str) -> Vec<Value> {
    let q: String = form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let page = app
        .read(viewer, &format!("/api/v1/search?type=posts&q={q}"))
        .await;
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|result| result["post"]["id"].clone())
        .collect()
}

async fn image_text_of(app: &TestApp, post: &Value) -> String {
    sqlx::query_scalar("select image_text from posts where id = $1")
        .bind(Uuid::parse_str(post["id"].as_str().unwrap()).unwrap())
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn search_finds_posts_by_what_their_images_say(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let lobby = image_upload(&app, &ada).await;
    let mural = image_upload(&app, &ada).await;
    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": format!("Office news\n{}", placed("The walrus sculpture", &lobby)),
            "attachments": [
                {"id": mural["id"], "altText": "A pelican mural"},
                {"id": lobby["id"], "altText": "The walrus sculpture"},
            ]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");

    assert_eq!(
        image_text_of(&app, &post).await,
        "The walrus sculpture\nA pelican mural",
        "placed images in body order, then the list's descriptions, each once"
    );
    assert_eq!(found(&app, &grace, "walruses").await, [post["id"].clone()]);
    assert_eq!(found(&app, &grace, "pelican").await, [post["id"].clone()]);
    assert_eq!(found(&app, &grace, "office").await, [post["id"].clone()]);
    // The snippet is the post's text, where nothing matched.
    let page = app.read(&grace, "/api/v1/search?type=posts&q=walrus").await;
    assert_eq!(
        page["items"][0]["snippet"],
        json!({"text": "Office news", "highlights": []})
    );

    // Taken out of the text and the list, the image isn't found any more.
    let (status, edited) = answer(
        app.send(ada.patch(
            &post_uri(&post, ""),
            json!({"body": "Office news", "attachments": [{"id": mural["id"], "altText": "A pelican mural"}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert!(found(&app, &grace, "walrus").await.is_empty());
    assert_eq!(found(&app, &grace, "pelican").await, [post["id"].clone()]);
    // Describing an image anew, with nothing else changed, is indexed too.
    let (status, edited) = answer(
        app.send(ada.patch(
            &post_uri(&post, ""),
            json!({"attachments": [{"id": mural["id"], "altText": "A flamingo mural"}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert!(found(&app, &grace, "pelican").await.is_empty());
    assert_eq!(found(&app, &grace, "flamingo").await, [post["id"].clone()]);
    // A placed image's description alone is found too, when the list has none.
    let body = format!("Office news\n{}", placed("A heron statue", &mural));
    let (status, edited) = answer(
        app.send(ada.patch(
            &post_uri(&post, ""),
            json!({"body": body, "attachments": [{"id": mural["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(image_text_of(&app, &post).await, "A heron statue");
    assert_eq!(found(&app, &grace, "herons").await, [post["id"].clone()]);
    assert!(found(&app, &grace, "flamingo").await.is_empty());
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_migration_indexes_the_descriptions_posts_already_have(pool: PgPool) {
    let migrator = &beacon_server::db::MIGRATOR;
    migrator.run_to(BEFORE_IMAGE_TEXT, &pool).await.unwrap();
    let ada: Uuid = sqlx::query_scalar(
        "insert into users (email, display_name, org_role) \
         values ('ada@example.com', 'Ada', 'owner') returning id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let group: Uuid = sqlx::query_scalar(
        "insert into groups (name, privacy, created_by) values ('G', 'open', $1) returning id",
    )
    .bind(ada)
    .fetch_one(&pool)
    .await
    .unwrap();
    let mut posts = Vec::new();
    for body in ["Office photos", "No attachments"] {
        let post: Uuid = sqlx::query_scalar(
            "insert into posts (group_id, author_id, body, plain_text) values ($1, $2, $3, $3) \
             returning id",
        )
        .bind(group)
        .bind(ada)
        .bind(body)
        .fetch_one(&pool)
        .await
        .unwrap();
        posts.push(post);
    }
    for (position, alt_text) in [
        (1, "A standing desk"),
        (3, ""),
        (0, "The lobby"),
        (2, "The lobby"),
    ] {
        sqlx::query(
            "with m as ( \
                 insert into media (owner_id, kind, name, content_type, size, storage_key) \
                 values ($1, 'image', 'p.jpg', 'image/jpeg', 1, 'k') returning id) \
             insert into post_attachments (post_id, media_id, position, alt_text) \
             select $2, m.id, $3, $4 from m",
        )
        .bind(ada)
        .bind(posts[0])
        .bind(position as i16)
        .bind(alt_text)
        .execute(&pool)
        .await
        .unwrap();
    }

    migrator.run(&pool).await.unwrap();

    let texts: Vec<String> =
        sqlx::query_scalar("select image_text from posts where id = any($1) order by body desc")
            .bind(&posts)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(texts, ["The lobby\nA standing desk", ""]);
    for (q, expected) in [
        ("desks", vec![posts[0]]),
        ("photo", vec![posts[0]]),
        ("lobby", vec![posts[0]]),
    ] {
        let matched: Vec<Uuid> = sqlx::query_scalar(
            "select id from posts where search_vector @@ websearch_to_tsquery('english', $1)",
        )
        .bind(q)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(matched, expected, "{q}");
    }
    let indexed: bool = sqlx::query_scalar(
        "select indexdef like '%gin (search_vector)%deleted_at IS NULL%' \
         from pg_indexes where indexname = 'posts_search_idx'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(indexed, "the partial index is back");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn excerpts_leave_placed_images_out(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let bo = app.person("Bo", "member").await;
    let company = app.company_group(&owner).await;
    let lobby = image_upload(&app, &owner).await;
    let body = format!(
        "Hi @[Bo](user:{})\n{}\nThe office is open",
        bo.id,
        placed("The lobby", &lobby)
    );
    let (status, post) = answer(
        app.send(posting(
            &owner,
            &company,
            json!({"body": body, "attachments": [{"id": lobby["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");

    let notifications = app.read(&bo, "/api/v1/me/notifications?limit=50").await;
    let (status, announcement) = answer(
        app.send(
            owner
                .post("/api/v1/announcements")
                .json(json!({"postId": post["id"], "title": "New office"})),
        )
        .await,
    )
    .await;

    let mentioned = notifications["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["kind"] == "post_mention")
        .expect("Bo was told about the mention");
    assert_eq!(mentioned["excerpt"], "Hi @Bo · The office is open");
    assert_eq!(status, StatusCode::CREATED, "{announcement}");
    assert_eq!(announcement["excerpt"], "Hi @Bo · The office is open");
}
