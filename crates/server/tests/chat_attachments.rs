//! Chat attachments (Bellatrix part 1): images and files on a message, through the uploads posts
//! use. Sending them, in order and with descriptions; every refusal; who may fetch them (members
//! whose history includes the message, while it isn't deleted, revalidated on every display);
//! moderators' removals hiding them; leaving and removal taking them away at once; clean-up of
//! those whose message went; idempotent sends; reports; the list's count; and the realtime stream,
//! live and replayed.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{HeaderName, Response, StatusCode, header};
use beacon_server::cleanup;
use common::accounts::{Call, TestApp, UPLOAD_MAX_BYTES};
use common::body_bytes;
use common::chat::conversation_uri;
use common::groups::{
    Person, answer, code, group_uri, id_of, send_in_background, until_waiting_for_locks,
};
use common::media::{GPS_SECRET, PDF, SVG, contains, media_uri, phone_photo};
use common::realtime::{Read, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Long enough for the dispatcher to have delivered anything it was going to.
const QUIET: Duration = Duration::from_millis(500);

fn send_message(by: &Person, conversation: &Value, request: Value) -> Call {
    by.post(&conversation_uri(conversation, "/messages"))
        .json(request)
}

fn with_key(call: Call, key: &str) -> Call {
    call.header(HeaderName::from_static("idempotency-key"), key)
}

/// `attachments` naming `uploads`, without descriptions.
fn listing(uploads: &[&Value]) -> Value {
    Value::Array(
        uploads
            .iter()
            .map(|upload| json!({"id": upload["id"]}))
            .collect(),
    )
}

/// Sends a message with `attachments` as `by`, which must answer 201, returning the message.
async fn sent(
    app: &TestApp,
    by: &Person,
    conversation: &Value,
    body: &str,
    attachments: Value,
) -> Value {
    let (status, message) = answer(
        app.send(send_message(
            by,
            conversation,
            json!({"body": body, "attachments": attachments}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{message}");
    message
}

/// The rejected fields and their messages of a `validation_failed` answer.
fn rejected(body: &Value) -> Vec<(String, String)> {
    body["errors"]
        .as_array()
        .unwrap_or_else(|| panic!("errors: {body}"))
        .iter()
        .map(|error| {
            (
                error["field"].as_str().unwrap().to_owned(),
                error["message"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn header_of(response: &Response<Body>, name: HeaderName) -> String {
    response
        .headers()
        .get(&name)
        .unwrap_or_else(|| panic!("no {name} header"))
        .to_str()
        .unwrap()
        .to_owned()
}

/// What `viewer` gets fetching `variant` of `upload`.
async fn fetch(app: &TestApp, viewer: &Person, upload: &Value, variant: &str) -> StatusCode {
    app.send(viewer.get(&media_uri(upload, variant)))
        .await
        .status()
}

/// The item's `attached_at`, `detached_at` and `purge_at` are set.
async fn media_state(app: &TestApp, upload: &Value) -> (bool, bool, bool) {
    sqlx::query_as(
        "select attached_at is not null, detached_at is not null, purge_at is not null \
         from media where id = $1",
    )
    .bind(id_of(upload))
    .fetch_one(&app.db)
    .await
    .unwrap()
}

/// Whether the item still has its row, and its files.
async fn exists(app: &TestApp, upload: &Value) -> (bool, bool) {
    let id = id_of(upload);
    let row: bool = sqlx::query_scalar("select exists (select 1 from media where id = $1)")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    let id = id.to_string();
    let files = app
        .media_root()
        .join("objects")
        .join(&id[id.len() - 2..])
        .join(&id)
        .exists();
    (row, files)
}

fn leave(person: &Person, conversation: &Value) -> Call {
    remove_member(person, conversation, person)
}

fn remove_member(by: &Person, conversation: &Value, whom: &Person) -> Call {
    by.delete(&conversation_uri(
        conversation,
        &format!("/members/{}", whom.id),
    ))
}

async fn add_members(app: &TestApp, by: &Person, conversation: &Value, people: &[&Person]) {
    let ids: Vec<Uuid> = people.iter().map(|person| person.id).collect();
    let response = app
        .send(
            by.post(&conversation_uri(conversation, "/members"))
                .json(json!({"userIds": ids})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

/// Reports `message` as `by` and has `moderator` remove it.
async fn removed_by_a_moderator(
    app: &TestApp,
    by: &Person,
    moderator: &Person,
    conversation: &Value,
    message: &Value,
) {
    let (status, report) = answer(
        app.send(
            by.post(&conversation_uri(
                conversation,
                &format!("/messages/{}/report", id_of(message)),
            ))
            .json(json!({"reason": "harassment"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{report}");
    let case: Uuid = sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(message))
        .fetch_one(&app.db)
        .await
        .unwrap();
    let (status, case) = answer(
        app.send(
            moderator
                .post(&format!("/api/v1/moderation/cases/{case}/remove"))
                .json(json!({})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{case}");
}

// Sending.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn messages_carry_their_attachments_in_order_with_descriptions(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let photo = app
        .upload(&ada, "whiteboard.jpg", &phone_photo(64, 48, 1))
        .await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;

    let message = sent(
        &app,
        &ada,
        &chat,
        "From the meeting",
        json!([{"id": notes["id"]}, {"id": photo["id"], "altText": "  The whiteboard  "}]),
    )
    .await;

    let mut attached_notes = notes.clone();
    attached_notes["altText"] = json!("");
    let mut attached_photo = photo.clone();
    attached_photo["altText"] = json!("The whiteboard");
    assert_eq!(
        message["attachments"],
        json!([attached_notes, attached_photo])
    );
    assert_eq!(message["body"], "From the meeting");
    assert_eq!(media_state(&app, &photo).await, (true, false, false));
    let page = app.messages(&bo, &chat).await;
    assert_eq!(page["items"][0], message, "as sent");
    let listed = app.conversation(&bo, &chat).await;
    assert_eq!(listed["lastMessage"]["attachmentCount"], 2);
    assert_eq!(listed["lastMessage"]["excerpt"], "From the meeting");
    // Nothing of a message without any changes.
    let plain = app.say(&bo, &chat, "Thanks").await;
    assert_eq!(plain["attachments"], json!([]));
    assert_eq!(
        app.conversation(&ada, &chat).await["lastMessage"]["attachmentCount"],
        0
    );
}

/// Images are read and cleaned by the media worker when they're uploaded, as for posts: a chat
/// message takes the cleaned variants, never the file sent.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn images_come_through_the_media_worker_in_every_size(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let original = phone_photo(64, 48, 6);
    let photo = app.upload(&ada, "IMG_0001.JPG", &original).await;
    assert!(
        app.state.media().unwrap().worker().is_some(),
        "test servers decode images in the media worker"
    );

    let message = sent(&app, &ada, &chat, "", listing(&[&photo])).await;

    let attachment = &message["attachments"][0];
    assert_eq!(attachment["kind"], "image");
    // Turned upright by the worker: orientation 6 is a quarter turn.
    assert_eq!(
        (attachment["width"].clone(), attachment["height"].clone()),
        (json!(48), json!(64))
    );
    assert!(attachment["placeholder"].is_string());
    for variant in ["full", "large", "thumb"] {
        let response = app.send(bo.get(&media_uri(&photo, variant))).await;
        assert_eq!(response.status(), StatusCode::OK, "{variant}");
        assert_eq!(header_of(&response, header::CONTENT_TYPE), "image/jpeg");
        let bytes = body_bytes(response).await;
        assert_ne!(
            &bytes[..],
            &original[..],
            "{variant} is never the file sent"
        );
        assert!(!contains(&bytes, GPS_SECRET), "{variant} keeps no location");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_message_can_be_only_attachments_but_never_empty_without(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;

    let message = sent(&app, &ada, &chat, "  \n ", listing(&[&notes])).await;
    assert_eq!(message["body"], "");
    let listed = app.conversation(&bo, &chat).await;
    assert_eq!(listed["lastMessage"]["excerpt"], Value::Null);
    assert_eq!(listed["lastMessage"]["attachmentCount"], 1);

    for attachments in [json!([]), Value::Null] {
        let mut request = json!({"body": " "});
        if !attachments.is_null() {
            request["attachments"] = attachments;
        }
        let (status, problem) = answer(app.send(send_message(&ada, &chat, request)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(
            rejected(&problem),
            [("body".to_owned(), "Write something first.".to_owned())]
        );
    }
    // A body that isn't empty still follows the rules.
    let (status, problem) = answer(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "x".repeat(4_001), "attachments": listing(&[&app.upload(&ada, "b.pdf", PDF).await])}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        rejected(&problem),
        [(
            "body".to_owned(),
            "Use at most 4,000 characters.".to_owned()
        )]
    );
    // `null` is not a list.
    let (status, _) = code(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "Hi", "attachments": null}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

const UNAVAILABLE: &str =
    "This upload isn't available: it may be attached elsewhere or deleted. Upload the file again.";

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_the_senders_own_free_uploads_can_be_attached(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let other = app.direct(&ada, &app.person("Cy", "member").await).await;
    let bos = app.upload(&bo, "bos.pdf", PDF).await;
    let on_a_post = app.upload(&ada, "post.pdf", PDF).await;
    let group = app.group(&ada, "Engines", "open").await;
    let (status, _) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "A file", "attachments": listing(&[&on_a_post])})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let on_a_message = app.upload(&ada, "sent.pdf", PDF).await;
    sent(&app, &ada, &other, "Here", listing(&[&on_a_message])).await;
    let deleted = app.upload(&ada, "gone.pdf", PDF).await;
    let response = app
        .send(ada.delete(&format!("/api/v1/uploads/{}", id_of(&deleted))))
        .await;
    assert!(response.status().is_success(), "{}", response.status());
    let free = app.upload(&ada, "free.pdf", PDF).await;
    let nobodys = json!({"id": Uuid::now_v7()});

    for taken in [&bos, &on_a_post, &on_a_message, &deleted, &nobodys] {
        let (status, problem) = answer(
            app.send(send_message(
                &ada,
                &chat,
                json!({"body": "Look", "attachments": [{"id": free["id"]}, {"id": taken["id"]}]}),
            ))
            .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{taken}: {problem}"
        );
        assert_eq!(
            rejected(&problem),
            [("attachments[1].id".to_owned(), UNAVAILABLE.to_owned())],
            "{taken}"
        );
    }
    assert_eq!(
        media_state(&app, &free).await,
        (false, false, false),
        "nothing was attached"
    );
    assert_eq!(app.messages(&ada, &chat).await["items"], json!([]));
    sent(&app, &ada, &chat, "Look", listing(&[&free])).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn at_most_ten_each_once_and_descriptions_for_images_only(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let mut uploads = Vec::new();
    for n in 0..11 {
        uploads.push(app.upload(&ada, &format!("{n}.pdf"), PDF).await);
    }
    let all: Vec<&Value> = uploads.iter().collect();
    let photo = app.upload(&ada, "photo.jpg", &phone_photo(16, 16, 1)).await;

    let (status, problem) = answer(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "Files", "attachments": listing(&all)}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        rejected(&problem),
        [(
            "attachments".to_owned(),
            "Attach at most 10 images and files.".to_owned()
        )]
    );

    let (status, problem) = answer(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "Files", "attachments": [
                {"id": uploads[0]["id"]},
                {"id": uploads[0]["id"]},
                {"id": uploads[1]["id"], "altText": "A file"},
                {"id": photo["id"], "altText": "two\nlines"},
                {"id": uploads[2]["id"], "altText": "é".repeat(1_001)},
            ]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        rejected(&problem),
        [
            (
                "attachments[1].id".to_owned(),
                "This upload is already in the list.".to_owned()
            ),
            (
                "attachments[3].altText".to_owned(),
                "Keep the description on one line.".to_owned()
            ),
            (
                "attachments[4].altText".to_owned(),
                "Use at most 1,000 characters.".to_owned()
            ),
        ]
    );
    // A description on a file is checked against the upload itself, once the list is sound.
    let (status, problem) = answer(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "Files", "attachments": [
                {"id": photo["id"], "altText": "é".repeat(1_000)},
                {"id": uploads[1]["id"], "altText": "A file"},
            ]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        rejected(&problem),
        [(
            "attachments[1].altText".to_owned(),
            "Only images can have a description.".to_owned()
        )]
    );

    let ten = sent(&app, &ada, &chat, "", listing(&all[..10])).await;
    let ids: Vec<&Value> = ten["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|attachment| &attachment["id"])
        .collect();
    let expected: Vec<&Value> = all[..10].iter().map(|upload| &upload["id"]).collect();
    assert_eq!(ids, expected, "in the order sent");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_too_large_never_become_uploads_to_attach(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let too_big = vec![b'a'; usize::try_from(UPLOAD_MAX_BYTES).unwrap() + 1];
    let (status, _) = code(app.send(ada.upload("big.txt", &too_big)).await).await;

    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    let uploads: i64 = sqlx::query_scalar("select count(*) from media")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(uploads, 0);
}

/// Who may send is decided before what's wrong with the request: outsiders get their 404 and a
/// one-to-one with someone deactivated its 403, whatever the attachments.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn refusals_come_in_the_usual_order(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    app.say(&ada, &chat, "Hi").await;
    let bad = json!({"body": "", "attachments": [{"id": Uuid::now_v7(), "altText": "x\ny"}]});

    let (status, problem) = code(app.send(send_message(&owner, &chat, bad.clone())).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    app.deactivate(&bo).await;
    let (status, problem) = code(app.send(send_message(&ada, &chat, bad)).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_messages_racing_for_one_upload_attach_it_once(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let with_bo = app.direct(&ada, &bo).await;
    let with_cy = app.direct(&ada, &cy).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    // Held, so both sends reach the upload's lock before either has it.
    let mut hold = app.db.begin().await.unwrap();
    sqlx::query("select 1 from media where id = $1 for update")
        .bind(id_of(&notes))
        .execute(&mut *hold)
        .await
        .unwrap();
    let first = send_in_background(
        &app,
        send_message(
            &ada,
            &with_bo,
            json!({"body": "1", "attachments": listing(&[&notes])}),
        ),
    );
    let second = send_in_background(
        &app,
        send_message(
            &ada,
            &with_cy,
            json!({"body": "2", "attachments": listing(&[&notes])}),
        ),
    );
    until_waiting_for_locks(&app, 2).await;
    hold.rollback().await.unwrap();

    let mut statuses = vec![first.await.unwrap().0, second.await.unwrap().0];
    statuses.sort();
    assert_eq!(
        statuses,
        [StatusCode::CREATED, StatusCode::UNPROCESSABLE_ENTITY]
    );
    let rows: i64 =
        sqlx::query_scalar("select count(*) from chat_message_attachments where media_id = $1")
            .bind(id_of(&notes))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(rows, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_retried_send_answers_with_its_message_and_its_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let slides = app.upload(&ada, "slides.pdf", PDF).await;
    let request = json!({"body": "Files", "attachments": listing(&[&notes, &slides])});
    let (status, message) = answer(
        app.send(with_key(send_message(&ada, &chat, request.clone()), "k-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, again) = answer(
        app.send(with_key(send_message(&ada, &chat, request.clone()), "k-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again, message);

    for different in [
        json!({"body": "Files", "attachments": listing(&[&slides, &notes])}),
        json!({"body": "Files", "attachments": listing(&[&notes])}),
        json!({"body": "Files"}),
    ] {
        let (status, problem) = answer(
            app.send(with_key(send_message(&ada, &chat, different), "k-1"))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(rejected(&problem)[0].0, "Idempotency-Key");
    }

    // Removed since: the retry stops at the tombstone, which carries nothing.
    removed_by_a_moderator(&app, &bo, &owner, &chat, &message).await;
    let (status, tombstone) = answer(
        app.send(with_key(send_message(&ada, &chat, request), "k-1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tombstone["attachments"], json!([]));
    assert!(tombstone["deletedAt"].is_string());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_retry_with_another_description_is_another_message(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let photo = app.upload(&ada, "cat.jpg", &phone_photo(32, 32, 1)).await;
    let described = |alt_text: Value| json!({"body": "", "attachments": [{"id": photo["id"], "altText": alt_text}]});
    let (status, message) = answer(
        app.send(with_key(
            send_message(&ada, &chat, described(json!("A cat"))),
            "k-1",
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{message}");

    // The same description, spaced differently, is the same message.
    let (status, again) = answer(
        app.send(with_key(
            send_message(&ada, &chat, described(json!("  A cat "))),
            "k-1",
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again, message);
    // Another one, or none, is another message: the key was reused by mistake.
    for different in [
        described(json!("A dog")),
        json!({"body": "", "attachments": listing(&[&photo])}),
    ] {
        let (status, problem) = answer(
            app.send(with_key(send_message(&ada, &chat, different), "k-1"))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(rejected(&problem)[0].0, "Idempotency-Key");
    }
    let page = app.messages(&bo, &chat).await;
    assert_eq!(page["items"][0]["attachments"][0]["altText"], "A cat");
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
}

// Reading.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_fetch_them_revalidating_each_time_and_nobody_else_does(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let photo = app.upload(&ada, "photo.jpg", &phone_photo(32, 32, 1)).await;
    let script = app.upload(&ada, "drawing.svg", SVG).await;
    sent(&app, &ada, &chat, "", listing(&[&photo, &script])).await;

    for member in [&ada, &bo] {
        let response = app.send(member.get(&media_uri(&photo, "large"))).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            header_of(&response, header::CACHE_CONTROL),
            "private, no-cache"
        );
        assert_eq!(
            header_of(&response, header::X_CONTENT_TYPE_OPTIONS),
            "nosniff"
        );
        assert_eq!(
            header_of(&response, header::CONTENT_SECURITY_POLICY),
            "default-src 'none'; sandbox"
        );
        let etag = header_of(&response, header::ETAG);
        let revalidated = app
            .send(
                member
                    .get(&media_uri(&photo, "large"))
                    .header(header::IF_NONE_MATCH, &etag),
            )
            .await;
        assert_eq!(revalidated.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            header_of(&revalidated, header::CACHE_CONTROL),
            "private, no-cache"
        );
    }
    // A file (an SVG is one) is only ever a sandboxed download.
    let response = app.send(bo.get(&media_uri(&script, "full"))).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(header_of(&response, header::CONTENT_DISPOSITION).starts_with("attachment;"));
    // Organisation owners and admins are no exception, nor is anyone else signed in.
    for outsider in [&owner, &admin, &cy] {
        for (upload, variant) in [(&photo, "thumb"), (&photo, "full"), (&script, "full")] {
            assert_eq!(
                fetch(&app, outsider, upload, variant).await,
                StatusCode::NOT_FOUND
            );
        }
        let response = app
            .send(
                outsider
                    .get(&media_uri(&photo, "large"))
                    .header(header::IF_NONE_MATCH, "*"),
            )
            .await;
        assert_eq!(
            response.status(),
            StatusCode::NOT_FOUND,
            "not even a 304 for outsiders"
        );
    }
    assert_eq!(
        app.send(Call::get(&media_uri(&photo, "full")))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    // Posts' attachments keep their immutable caching.
    let group = app.group(&ada, "Engines", "open").await;
    let on_a_post = app.upload(&ada, "post.pdf", PDF).await;
    app.send(
        ada.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "A file", "attachments": listing(&[&on_a_post])})),
    )
    .await;
    let response = app.send(bo.get(&media_uri(&on_a_post, "full"))).await;
    assert_eq!(
        header_of(&response, header::CACHE_CONTROL),
        "private, max-age=31536000, immutable"
    );
}

/// An upload keeps its URL once sent, so it's revalidated from the start: nothing of a chat
/// message's stays in the sender's browser cache once they may no longer read it.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploads_are_revalidated_too_so_the_senders_cache_keeps_nothing(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let photo = app.upload(&ada, "photo.jpg", &phone_photo(32, 32, 1)).await;
    let thumb = media_uri(&photo, "thumb");

    let response = app.send(ada.get(&thumb)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        header_of(&response, header::CACHE_CONTROL),
        "private, no-cache",
        "unattached"
    );
    let etag = header_of(&response, header::ETAG);
    let revalidate = || ada.get(&thumb).header(header::IF_NONE_MATCH, &etag);
    let response = app.send(revalidate()).await;
    assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(
        header_of(&response, header::CACHE_CONTROL),
        "private, no-cache"
    );
    sent(&app, &ada, &chat, "", listing(&[&photo])).await;
    assert_eq!(
        app.send(revalidate()).await.status(),
        StatusCode::NOT_MODIFIED,
        "sent, at the same URL"
    );
    app.send(leave(&ada, &chat)).await;
    assert_eq!(
        app.send(revalidate()).await.status(),
        StatusCode::NOT_FOUND,
        "the browser asks again, and hears it's gone"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_added_later_fetch_only_what_was_sent_since(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let before = app.upload(&ada, "before.pdf", PDF).await;
    sent(&app, &ada, &chat, "Before Cy", listing(&[&before])).await;

    add_members(&app, &ada, &chat, &[&cy]).await;
    let after = app.upload(&ada, "after.pdf", PDF).await;
    sent(&app, &ada, &chat, "After Cy", listing(&[&after])).await;

    assert_eq!(
        fetch(&app, &cy, &before, "full").await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(fetch(&app, &cy, &after, "full").await, StatusCode::OK);
    assert_eq!(fetch(&app, &bo, &before, "full").await, StatusCode::OK);
    let page = app.messages(&cy, &chat).await;
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["attachments"][0]["id"], after["id"]);

    // Access follows where someone's history starts, and nothing else: given the history (as
    // sharing it does), Cy fetches the earlier one too.
    sqlx::query(
        "update conversation_members set history_from = 0, history = 'shared' \
         where conversation_id = $1 and user_id = $2",
    )
    .bind(id_of(&chat))
    .bind(cy.id)
    .execute(&app.db)
    .await
    .unwrap();
    assert_eq!(fetch(&app, &cy, &before, "full").await, StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn leaving_or_being_removed_takes_them_away_at_once_the_uploaders_too(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let chat = app.group_chat(&ada, &[&bo, &cy], None).await;
    let bos = app.upload(&bo, "bos.pdf", PDF).await;
    sent(&app, &bo, &chat, "Mine", listing(&[&bos])).await;
    let response = app.send(cy.get(&media_uri(&bos, "full"))).await;
    let etag = header_of(&response, header::ETAG);

    let response = app.send(leave(&bo, &chat)).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        fetch(&app, &bo, &bos, "full").await,
        StatusCode::NOT_FOUND,
        "not even its uploader, once they've left"
    );
    let response = app.send(remove_member(&ada, &chat, &cy)).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let revalidated = app
        .send(
            cy.get(&media_uri(&bos, "full"))
                .header(header::IF_NONE_MATCH, &etag),
        )
        .await;
    assert_eq!(
        revalidated.status(),
        StatusCode::NOT_FOUND,
        "a cached copy stops loading"
    );
    assert_eq!(fetch(&app, &ada, &bos, "full").await, StatusCode::OK);

    // Added back, they see only what's said from then on.
    add_members(&app, &ada, &chat, &[&bo]).await;
    assert_eq!(fetch(&app, &bo, &bos, "full").await, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_moderators_removal_hides_them_from_everyone_at_once(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let photo = app.upload(&ada, "photo.jpg", &phone_photo(32, 32, 1)).await;
    let message = sent(&app, &ada, &chat, "Look", listing(&[&photo])).await;
    let response = app.send(bo.get(&media_uri(&photo, "thumb"))).await;
    let etag = header_of(&response, header::ETAG);
    assert_eq!(
        fetch(&app, &owner, &photo, "thumb").await,
        StatusCode::NOT_FOUND,
        "the moderator isn't in the conversation"
    );

    removed_by_a_moderator(&app, &bo, &owner, &chat, &message).await;

    for member in [&ada, &bo] {
        for variant in ["full", "large", "thumb"] {
            assert_eq!(
                fetch(&app, member, &photo, variant).await,
                StatusCode::NOT_FOUND
            );
        }
        let page = app.messages(member, &chat).await;
        assert_eq!(page["items"][0]["attachments"], json!([]));
        assert_eq!(page["items"][0]["removedByModerator"], true);
        let listed = app.conversation(member, &chat).await;
        assert_eq!(listed["lastMessage"]["attachmentCount"], 0);
    }
    let revalidated = app
        .send(
            bo.get(&media_uri(&photo, "thumb"))
                .header(header::IF_NONE_MATCH, &etag),
        )
        .await;
    assert_eq!(revalidated.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        fetch(&app, &owner, &photo, "thumb").await,
        StatusCode::NOT_FOUND
    );
    // Nobody can fetch it any more, so it's due for purging, as after its author's deletion, and
    // nobody can take it for another message.
    assert_eq!(media_state(&app, &photo).await, (true, true, true));
    let (status, problem) = answer(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "Again", "attachments": listing(&[&photo])}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_keep_what_the_attachments_were_never_the_files(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let photo = app.upload(&ada, "photo.jpg", &phone_photo(64, 48, 1)).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let message = sent(
        &app,
        &ada,
        &chat,
        "Rude",
        json!([{"id": photo["id"], "altText": "A rude drawing"}, {"id": notes["id"]}]),
    )
    .await;
    let (status, _) = answer(
        app.send(
            bo.post(&conversation_uri(
                &chat,
                &format!("/messages/{}/report", id_of(&message)),
            ))
            .json(json!({"reason": "harassment"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let case: Uuid = sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(&message))
        .fetch_one(&app.db)
        .await
        .unwrap();

    let (status, case) = answer(
        app.send(owner.get(&format!("/api/v1/moderation/cases/{case}")))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{case}");
    assert_eq!(
        case["snapshots"][0]["attachments"],
        json!([
            {"kind": "image", "name": "photo.jpg", "contentType": "image/jpeg",
             "size": photo["size"], "width": 64, "height": 48, "altText": "A rude drawing"},
            {"kind": "file", "name": "notes.pdf", "contentType": "application/pdf",
             "size": notes["size"], "width": null, "height": null, "altText": ""},
        ])
    );
    assert_eq!(
        fetch(&app, &owner, &photo, "full").await,
        StatusCode::NOT_FOUND,
        "the moderator sees what they were, not the files"
    );
}

// Clean-up.

/// A moderator's removal deletes the message's attachment rows, as its author's deletion does, so
/// the clean-up purges the files nobody could fetch any more; the report's snapshot keeps what
/// they were.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_moderators_removal_purges_the_files_and_the_report_keeps_what_they_were(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let photo = app.upload(&ada, "photo.jpg", &phone_photo(64, 48, 1)).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let kept = app.upload(&ada, "kept.pdf", PDF).await;
    let message = sent(
        &app,
        &ada,
        &chat,
        "Rude",
        json!([{"id": photo["id"], "altText": "A rude drawing"}, {"id": notes["id"]}]),
    )
    .await;
    sent(&app, &ada, &chat, "Fine", listing(&[&kept])).await;

    removed_by_a_moderator(&app, &bo, &owner, &chat, &message).await;

    let rows: i64 =
        sqlx::query_scalar("select count(*) from chat_message_attachments where message_id = $1")
            .bind(id_of(&message))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(rows, 0);
    for gone in [&photo, &notes] {
        assert_eq!(media_state(&app, gone).await, (true, true, true));
    }
    let media = app.state.media().unwrap().clone();
    let report = cleanup::run(&app.db, &media).await.unwrap().unwrap();
    assert_eq!(report.purged_chat_attachments, 2);
    for gone in [&photo, &notes] {
        assert_eq!(exists(&app, gone).await, (false, false));
    }
    assert_eq!(exists(&app, &kept).await, (true, true));
    assert_eq!(fetch(&app, &bo, &kept, "full").await, StatusCode::OK);
    let case: Uuid = sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(&message))
        .fetch_one(&app.db)
        .await
        .unwrap();
    let (status, case) = answer(
        app.send(owner.get(&format!("/api/v1/moderation/cases/{case}")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{case}");
    assert_eq!(
        case["snapshots"][0]["attachments"],
        json!([
            {"kind": "image", "name": "photo.jpg", "contentType": "image/jpeg",
             "size": photo["size"], "width": 64, "height": 48, "altText": "A rude drawing"},
            {"kind": "file", "name": "notes.pdf", "contentType": "application/pdf",
             "size": notes["size"], "width": null, "height": null, "altText": ""},
        ])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn attachments_whose_message_went_are_purged_within_the_hour(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let first = app.upload(&ada, "first.pdf", PDF).await;
    let second = app
        .upload(&ada, "second.jpg", &phone_photo(16, 16, 1))
        .await;
    let kept = app.upload(&ada, "kept.pdf", PDF).await;
    sent(&app, &ada, &chat, "", listing(&[&first, &second])).await;
    let other = app.direct(&ada, &bo).await;
    sent(&app, &ada, &other, "", listing(&[&kept])).await;

    // The last people leave: the conversation goes, and its messages with it.
    app.send(leave(&bo, &chat)).await;
    let response = app.send(leave(&ada, &chat)).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);

    for gone in [&first, &second] {
        assert_eq!(media_state(&app, gone).await, (true, true, true));
        assert_eq!(fetch(&app, &ada, gone, "full").await, StatusCode::NOT_FOUND);
        assert_eq!(exists(&app, gone).await, (true, true), "until the clean-up");
    }
    let media = app.state.media().unwrap().clone();
    let report = cleanup::run(&app.db, &media).await.unwrap().unwrap();

    assert_eq!(report.purged_chat_attachments, 2);
    for gone in [&first, &second] {
        assert_eq!(exists(&app, gone).await, (false, false));
    }
    assert_eq!(exists(&app, &kept).await, (true, true));
    assert_eq!(fetch(&app, &bo, &kept, "full").await, StatusCode::OK);
}

/// However a message's attachment rows go, the media they held is purged: the trigger catches a
/// message deleted outright too (as removing sample data and, later, deleting a message do).
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_way_attachment_rows_go_marks_their_media_for_purging(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let one = app.upload(&ada, "one.pdf", PDF).await;
    let two = app.upload(&ada, "two.pdf", PDF).await;
    let three = app.upload(&ada, "three.pdf", PDF).await;
    let first = sent(&app, &ada, &chat, "", listing(&[&one, &two])).await;
    sent(&app, &ada, &chat, "", listing(&[&three])).await;

    sqlx::query("delete from chat_messages where id = $1")
        .bind(id_of(&first))
        .execute(&app.db)
        .await
        .unwrap();

    assert_eq!(media_state(&app, &one).await, (true, true, true));
    assert_eq!(media_state(&app, &two).await, (true, true, true));
    assert_eq!(media_state(&app, &three).await, (true, false, false));
    let (status, _) = code(
        app.send(send_message(
            &ada,
            &chat,
            json!({"body": "Again", "attachments": listing(&[&one])}),
        ))
        .await,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "a purged upload can't be used again"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_clean_up_that_fails_later_still_deletes_the_files_it_purged(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let chat = app.direct(&ada, &bo).await;
    let gone = app.upload(&ada, "gone.pdf", PDF).await;
    let message = sent(&app, &ada, &chat, "", listing(&[&gone])).await;
    sqlx::query("delete from chat_messages where id = $1")
        .bind(id_of(&message))
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(exists(&app, &gone).await, (true, true));
    // A later step of the clean-up fails: the table it deletes from is out of reach.
    sqlx::query("alter table jobs rename to jobs_out_of_reach")
        .execute(&app.db)
        .await
        .unwrap();

    let media = app.state.media().unwrap().clone();
    assert!(cleanup::run(&app.db, &media).await.is_err());
    assert_eq!(
        exists(&app, &gone).await,
        (false, false),
        "no file outlives its row"
    );
}

// Realtime.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn message_created_carries_the_attachments_to_members_only(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    let server = TestServer::start(&app).await;
    let mut bos = server.ready(&bo).await;
    let mut adas = server.ready(&ada).await;
    let mut owners = server.ready(&owner).await;

    let message = sent(&app, &ada, &chat, "Notes", listing(&[&notes])).await;

    let expected = json!({"conversationId": chat["id"], "message": message});
    assert_eq!(bos.event("message.created").await, expected);
    assert_eq!(adas.event("message.created").await, expected);
    assert_eq!(expected["message"]["attachments"][0]["id"], notes["id"]);
    owners.assert_quiet(QUIET).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replay_carries_attachments_as_they_are_and_never_before_joining(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Diddley", "member").await;
    let cy = app.person("Cy Twombly", "member").await;
    let chat = app.group_chat(&ada, &[&bo], None).await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&cy).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;
    let mut socket = server.connect(&bo).await;
    let bos_cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    let before = app.upload(&ada, "before.pdf", PDF).await;
    sent(&app, &ada, &chat, "Before Cy", listing(&[&before])).await;
    add_members(&app, &ada, &chat, &[&cy]).await;
    let after = app.upload(&ada, "after.pdf", PDF).await;
    let welcome = sent(&app, &ada, &chat, "Welcome, Cy", listing(&[&after])).await;
    let rude = app.upload(&ada, "rude.pdf", PDF).await;
    let removed = sent(&app, &ada, &chat, "Rude", listing(&[&rude])).await;
    removed_by_a_moderator(&app, &bo, &owner, &chat, &removed).await;
    server.caught_up().await;

    // Cy: what was sent since he joined, as it is now.
    let mut socket = server.connect_after(&cy, Some(&cursor)).await;
    let mut created = Vec::new();
    loop {
        let message = match socket.read().await {
            Read::Message(message) => message,
            other => panic!("expected messages, got {other:?}"),
        };
        if message["type"] == "ready" {
            break;
        }
        if message["type"] == "message.created" {
            created.push(message["data"]["message"].clone());
        }
    }
    assert_eq!(created.len(), 2, "{created:?}");
    assert_eq!(created[0], welcome);
    assert_eq!(created[1]["id"], removed["id"]);
    assert_eq!(
        created[1]["attachments"],
        json!([]),
        "removed before it was replayed: its tombstone, with nothing"
    );
    // Bo, there all along, gets the first one with its attachment too.
    let mut socket = server.connect_after(&bo, Some(&bos_cursor)).await;
    let first = loop {
        match socket.read().await {
            Read::Message(message) if message["type"] == "message.created" => {
                break message["data"]["message"].clone();
            }
            Read::Message(message) if message["type"] == "ready" => panic!("nothing replayed"),
            Read::Message(_) => continue,
            other => panic!("expected messages, got {other:?}"),
        }
    };
    assert_eq!(first["attachments"][0]["id"], before["id"]);
}

// Performance.

/// The costs the plan gives at a real organisation's size: 3,000 sample people, and a 250-person
/// group with 20,000 messages, a fifth with attachments. Times a page of 50 messages, the list,
/// and fetching an attachment (200 and 304), and prints the plans of the attachment queries.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "measures chat attachments at 3,000 sample people; run by hand"]
async fn chat_attachments_at_3000_people(db: PgPool) {
    use beacon_server::AppState;
    use sqlx::AssertSqlSafe;

    let app = TestApp::with_state(AppState::for_tests().with_sample_data(true), db);
    let owner = app.organisation().await;
    let (status, body) = answer(
        app.send(
            owner
                .post("/api/v1/admin/sample-data")
                .json(json!({"people": 3000})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let started = Instant::now();
    loop {
        let (_, body) = answer(app.send(owner.get("/api/v1/admin/sample-data")).await).await;
        if body["state"] == "ready" {
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(600), "{body}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let ada = app.person("Ada", "member").await;
    let others: Vec<Uuid> = sqlx::query_scalar(
        "select id from users where is_sample and status = 'active' order by id limit 249",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    let (status, chat) = answer(
        app.send(
            ada.post("/api/v1/conversations")
                .json(json!({"memberIds": others})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let conversation = id_of(&chat);
    // 20,000 messages by the group's people; every fifth with two files (rows only, no bytes).
    sqlx::query(
        "with people as (select user_id, row_number() over (order by user_id) - 1 as n \
                         from conversation_members where conversation_id = $1), \
              inserted as ( \
                 insert into chat_messages (id, conversation_id, seq, author_id, body, created_at) \
                 select uuidv7(), $1, s, (select user_id from people where n = s % 250), \
                        'Message ' || s, now() - (20000 - s) * interval '1 minute' \
                 from generate_series(1, 20000) s returning id, seq, author_id) \
         insert into media (id, owner_id, kind, name, content_type, size, storage_key, attached_at) \
         select uuidv7(), author_id, 'file', 'f' || seq || '-' || k || '.pdf', 'application/pdf', \
                100, 'sample/' || seq || '-' || k, now() \
         from inserted cross join generate_series(0, 1) k where seq % 5 = 0",
    )
    .bind(conversation)
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into chat_message_attachments (message_id, media_id, position) \
         select msg.id, m.id, substring(m.name from '-(\\d)\\.pdf$')::int2 \
         from chat_messages msg \
         join media m on m.name like 'f' || msg.seq || '-_.pdf' \
         where msg.conversation_id = $1 and msg.seq % 5 = 0",
    )
    .bind(conversation)
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query("update conversations set last_seq = 20000 where id = $1")
        .bind(conversation)
        .execute(&app.db)
        .await
        .unwrap();
    // About a year of everyone's other uploads, as the plan reckons them (1.1 million files a
    // year; half of that here): rows only.
    sqlx::query(
        "insert into media (id, owner_id, kind, name, content_type, size, storage_key, attached_at) \
         select uuidv7(), (select id from users where is_sample limit 1), 'file', 'other.pdf', \
                'application/pdf', 100, 'other/' || n, now() \
         from generate_series(1, 500000) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    // Ada's own real file on the newest message, to fetch.
    let notes = app.upload(&ada, "notes.pdf", PDF).await;
    sent(&app, &ada, &chat, "Notes", listing(&[&notes])).await;
    sqlx::query("analyze").execute(&app.db).await.unwrap();

    // Over HTTP in tests, where each request also builds the whole router: an upper bound.
    let time = |label: &'static str, took: Duration, count: u32| {
        println!("{label} (HTTP in tests): {:?} a request", took / count);
    };
    let page_uri = conversation_uri(&chat, "/messages?limit=50");
    let started = Instant::now();
    for _ in 0..20 {
        let response = app.send(ada.get(&page_uri)).await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    time("a page of 50 messages", started.elapsed(), 20);
    let started = Instant::now();
    for _ in 0..20 {
        let response = app.send(ada.get("/api/v1/conversations?limit=50")).await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    time("the conversation list", started.elapsed(), 20);
    let response = app.send(ada.get(&media_uri(&notes, "full"))).await;
    let etag = header_of(&response, header::ETAG);
    let started = Instant::now();
    for _ in 0..50 {
        let response = app.send(ada.get(&media_uri(&notes, "full"))).await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    time("fetching an attachment", started.elapsed(), 50);
    let started = Instant::now();
    for _ in 0..50 {
        let response = app
            .send(
                ada.get(&media_uri(&notes, "full"))
                    .header(header::IF_NONE_MATCH, &etag),
            )
            .await;
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
    }
    time("revalidating an attachment (304)", started.elapsed(), 50);

    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select id from chat_messages where conversation_id = $1 order by seq desc limit 50",
    )
    .bind(conversation)
    .fetch_all(&app.db)
    .await
    .unwrap();
    for (label, sql) in [
        (
            "a page's attachments",
            beacon_server::media::CHAT_ATTACHMENTS_SQL,
        ),
        ("may read", beacon_server::media::CHAT_READABLE_SQL),
    ] {
        let explain = AssertSqlSafe(format!("explain (analyze, buffers) {sql}"));
        let query = sqlx::query_scalar::<_, String>(explain);
        let query = match label {
            "may read" => query.bind(id_of(&notes)).bind(ada.id),
            _ => query.bind(&ids),
        };
        let plan = query.fetch_all(&app.db).await.unwrap();
        println!("--- {label}\n{}", plan.join("\n"));
        assert!(
            !plan
                .iter()
                .any(|line| line.contains("Seq Scan on chat_message_attachments")
                    || line.contains("Seq Scan on media")),
            "{label} reads by index"
        );
        // The query alone, as the server runs it.
        let started = Instant::now();
        for _ in 0..200 {
            let query = sqlx::query(AssertSqlSafe(sql.to_owned()));
            let query = match label {
                "may read" => query.bind(id_of(&notes)).bind(ada.id),
                _ => query.bind(&ids),
            };
            query.fetch_all(&app.db).await.unwrap();
        }
        println!("{label} (the query): {:?} a run", started.elapsed() / 200);
    }
}
