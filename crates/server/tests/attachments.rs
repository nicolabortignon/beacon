//! Attachments on posts: attaching uploads on create and edit, in order and with descriptions;
//! detaching; the empty-body rule; whose uploads may be attached; who may read an attachment;
//! replays with attachments; and attachments on every post a feed returns.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{HeaderName, StatusCode};
use common::accounts::{Call, TestApp};
use common::groups::{
    Person, answer, code, group_uri, hold_row, id_of, post_uri, send_in_background,
    until_waiting_for_locks,
};
use common::media::{PDF, media_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

fn posting(by: &Person, group: &Value, request: Value) -> Call {
    by.post(&group_uri(group, "/posts")).json(request)
}

fn with_key(call: Call, key: &str) -> Call {
    call.header(HeaderName::from_static("idempotency-key"), key)
}

fn ids_of(attachments: &Value) -> Vec<Value> {
    attachments
        .as_array()
        .expect("a list of attachments")
        .iter()
        .map(|attachment| attachment["id"].clone())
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

async fn media_state(
    app: &TestApp,
    upload: &Value,
) -> (Option<OffsetDateTime>, Option<OffsetDateTime>) {
    sqlx::query_as("select attached_at, detached_at from media where id = $1")
        .bind(id_of(upload))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

async fn post_count(app: &TestApp) -> i64 {
    sqlx::query_scalar("select count(*) from posts")
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_show_their_attachments_in_order_with_descriptions(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let photo = image_upload(&app, &ada).await;

    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "Notes", "attachments": [
                {"id": photo["id"], "altText": "  The whiteboard  "},
                {"id": report["id"]},
            ]}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{post}");
    assert_eq!(
        ids_of(&post["attachments"]),
        [photo["id"].clone(), report["id"].clone()]
    );
    let mut attached_report = report.clone();
    attached_report["altText"] = json!("");
    assert_eq!(post["attachments"][1], attached_report);
    assert_eq!(post["attachments"][0]["altText"], "The whiteboard");
    assert_eq!(post["attachments"][0]["kind"], "image");
    assert_eq!(
        post["attachments"][0]["urls"]["thumb"],
        format!("/api/v1/media/{}/thumb", photo["id"].as_str().unwrap())
    );
    assert!(media_state(&app, &report).await.0.is_some(), "attached");
    let (_, seen) = answer(app.send(grace.get(&post_uri(&post, ""))).await).await;
    assert_eq!(seen["attachments"], post["attachments"]);
    let read = app.send(grace.get(&media_uri(&report, "full"))).await;
    assert_eq!(
        read.status(),
        StatusCode::OK,
        "readers of the post read its attachments"
    );
    let (status, _) = answer(
        app.send(ada.delete(&format!(
            "/api/v1/uploads/{}",
            report["id"].as_str().unwrap()
        )))
        .await,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "an attachment isn't an upload any more"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_may_be_empty_only_when_it_has_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;

    for body in ["", " \n "] {
        let (status, problem) = answer(
            app.send(posting(
                &ada,
                &group,
                json!({"body": body, "attachments": []}),
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body:?}");
        assert_eq!(
            problem["errors"],
            json!([{"field": "body", "message": "Write something first."}])
        );
    }
    let (status, problem) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "\u{200B}", "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "nothing visible isn't empty"
    );
    assert_eq!(problem["errors"][0]["field"], "body");

    let (status, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": " \r\n ", "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    assert_eq!(post["body"], "");
    assert_eq!(ids_of(&post["attachments"]), [report["id"].clone()]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_the_callers_unattached_uploads_can_be_attached(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let graces = app.upload(&grace, "theirs.pdf", PDF).await;
    let used = app.upload(&ada, "used.pdf", PDF).await;
    app.send(posting(
        &ada,
        &group,
        json!({"body": "First", "attachments": [{"id": used["id"]}]}),
    ))
    .await;
    let deleted = app.upload(&ada, "deleted.pdf", PDF).await;
    app.send(ada.delete(&format!(
        "/api/v1/uploads/{}",
        deleted["id"].as_str().unwrap()
    )))
    .await;
    let file = app.upload(&ada, "mine.pdf", PDF).await;
    let photo = image_upload(&app, &ada).await;
    let posts_before = post_count(&app).await;

    for (attachments, field) in [
        (json!([{"id": graces["id"]}]), "attachments[0].id"),
        (
            json!([{"id": file["id"]}, {"id": used["id"]}]),
            "attachments[1].id",
        ),
        (json!([{"id": deleted["id"]}]), "attachments[0].id"),
        (json!([{"id": Uuid::now_v7()}]), "attachments[0].id"),
        (
            json!([{"id": file["id"]}, {"id": file["id"]}]),
            "attachments[1].id",
        ),
        (
            json!([{"id": file["id"], "altText": "A file"}]),
            "attachments[0].altText",
        ),
        (
            json!([{"id": photo["id"], "altText": "one\ntwo"}]),
            "attachments[0].altText",
        ),
        (
            json!([{"id": photo["id"], "altText": "x".repeat(1001)}]),
            "attachments[0].altText",
        ),
        (
            Value::Array((0..11).map(|_| json!({"id": Uuid::now_v7()})).collect()),
            "attachments",
        ),
    ] {
        let request = json!({"body": "Hi", "attachments": attachments});

        let (status, problem) =
            answer(app.send(posting(&ada, &group, request.clone())).await).await;

        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(problem["errors"][0]["field"], field, "{request}: {problem}");
    }
    assert_eq!(post_count(&app).await, posts_before, "nothing was posted");
    assert_eq!(
        media_state(&app, &file).await,
        (None, None),
        "nothing was attached"
    );
    let described = app
        .send(posting(
            &ada,
            &group,
            json!({"body": "Hi", "attachments": [{"id": photo["id"], "altText": "x".repeat(1000)}]}),
        ))
        .await;
    assert_eq!(described.status(), StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn attachments_come_after_who_may_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let secret = app.group(&ada, "Skunkworks", "secret").await;
    let open = app.group(&ada, "Engines", "open").await;
    let graces = app.upload(&grace, "mine.pdf", PDF).await;
    let too_many = Value::Array((0..11).map(|_| json!({"id": Uuid::now_v7()})).collect());

    let hidden = app
        .send(posting(
            &grace,
            &secret,
            json!({"body": "Hi", "attachments": too_many}),
        ))
        .await;
    let outsider = app
        .send(posting(
            &grace,
            &open,
            json!({"body": "Hi", "attachments": [{"id": graces["id"]}]}),
        ))
        .await;

    assert_eq!(
        code(hidden).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        code(outsider).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(media_state(&app, &graces).await, (None, None));
}

/// A poll's post has no attachments: not when it's written, and not from an edit. Nothing is
/// attached either way.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_with_a_poll_takes_no_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let refused =
        json!([{"field": "attachments", "message": "A post with a poll can't have attachments."}]);

    let (status, problem) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "Lunch?", "poll": {"options": ["Yes", "No"]}, "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"], refused);
    assert_eq!(post_count(&app).await, 0);

    let (status, poll_post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "Lunch?", "poll": {"options": ["Yes", "No"]}}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{poll_post}");
    let (status, problem) = answer(
        app.send(ada.patch(
            &post_uri(&poll_post, ""),
            json!({"attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"], refused);
    // Editing it without attachments is fine.
    let (status, edited) = answer(
        app.send(ada.patch(
            &post_uri(&poll_post, ""),
            json!({"body": "Lunch today?", "attachments": []}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["attachments"], json!([]));
    assert_eq!(media_state(&app, &report).await, (None, None));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edits_reorder_describe_add_and_detach_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let first = app.upload(&ada, "first.pdf", PDF).await;
    let photo = image_upload(&app, &ada).await;
    let added = app.upload(&ada, "added.pdf", PDF).await;
    let (_, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "Notes", "attachments": [{"id": first["id"]}, {"id": photo["id"]}]}),
        ))
        .await,
    )
    .await;
    let uri = post_uri(&post, "");

    let (status, edited) = answer(
        app.send(ada.patch(
            &uri,
            json!({"attachments": [{"id": photo["id"], "altText": "Now described"}, {"id": added["id"]}]}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(
        ids_of(&edited["attachments"]),
        [photo["id"].clone(), added["id"].clone()]
    );
    assert_eq!(edited["attachments"][0]["altText"], "Now described");
    assert_eq!(edited["body"], "Notes");
    assert_ne!(
        edited["editedAt"],
        Value::Null,
        "changing attachments is an edit"
    );
    let (attached, detached) = media_state(&app, &first).await;
    assert!(
        attached.is_some() && detached.is_some(),
        "the removed one is detached"
    );
    assert!(media_state(&app, &added).await.0.is_some());
    for (who, expected) in [
        (&ada, StatusCode::NOT_FOUND),
        (&grace, StatusCode::NOT_FOUND),
    ] {
        let response = app.send(who.get(&media_uri(&first, "full"))).await;
        assert_eq!(response.status(), expected, "a detached file is for nobody");
    }
    let revisions: i64 =
        sqlx::query_scalar("select count(*) from post_revisions where post_id = $1")
            .bind(id_of(&post))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(revisions, 0, "the body didn't change");

    // A detached upload can't come back, not even to its own post.
    let (status, problem) = answer(
        app.send(ada.patch(&uri, json!({"attachments": [{"id": first["id"]}]})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "attachments[0].id");

    // Sending the list it already has changes nothing.
    let (status, same) = answer(
        app.send(ada.patch(
            &uri,
            json!({"attachments": [{"id": photo["id"], "altText": "Now described"}, {"id": added["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(same["editedAt"], edited["editedAt"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_edit_leaves_a_body_or_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let (_, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "", "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    let uri = post_uri(&post, "");

    let (status, problem) =
        answer(app.send(ada.patch(&uri, json!({"attachments": []}))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"],
        json!([{"field": "body", "message": "Write something first."}])
    );
    assert_eq!(media_state(&app, &report).await.1, None, "still attached");

    let (status, edited) = answer(
        app.send(ada.patch(&uri, json!({"body": "Now with words", "attachments": []})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["attachments"], json!([]));
    assert!(media_state(&app, &report).await.1.is_some(), "detached");

    let (status, _) = answer(app.send(ada.patch(&uri, json!({"body": " "}))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn attachments_are_as_private_as_their_posts(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let member = app.person("Mo", "member").await;
    let mut attachments = Vec::new();
    for privacy in ["secret", "closed"] {
        let group = app
            .group(&ada, &format!("A {privacy} group"), privacy)
            .await;
        app.make_member(&group, &member, "member").await;
        let report = app.upload(&ada, "report.pdf", PDF).await;
        let (status, _) = answer(
            app.send(posting(
                &ada,
                &group,
                json!({"body": "Inside", "attachments": [{"id": report["id"]}]}),
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        attachments.push(report);
    }

    for report in &attachments {
        let outsider = app.send(grace.get(&media_uri(report, "full"))).await;
        assert_eq!(
            code(outsider).await,
            (StatusCode::NOT_FOUND, json!("not_found")),
            "outsiders can't tell it exists"
        );
        let inside = app.send(member.get(&media_uri(report, "full"))).await;
        assert_eq!(inside.status(), StatusCode::OK);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn leaving_a_group_ends_access_to_its_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let mo = app.person("Mo", "member").await;
    let group = app.group(&ada, "Skunkworks", "closed").await;
    app.make_member(&group, &mo, "member").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let (status, _) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "Inside", "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let uri = media_uri(&report, "full");
    assert_eq!(app.send(mo.get(&uri)).await.status(), StatusCode::OK);

    let left = app
        .send(mo.delete(&group_uri(&group, &format!("/members/{}", mo.id))))
        .await;
    assert_eq!(left.status(), StatusCode::NO_CONTENT);

    let former_member = app.send(mo.get(&uri)).await;
    assert_eq!(
        former_member.status(),
        StatusCode::NOT_FOUND,
        "a former member can't tell it exists"
    );
    assert_eq!(code(former_member).await.1, json!("not_found"));
    let author = app.send(ada.get(&uri)).await;
    assert_eq!(author.status(), StatusCode::OK, "members still read it");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_posts_attachments_are_gone_for_everyone(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let (_, post) = answer(
        app.send(posting(
            &ada,
            &group,
            json!({"body": "Bye", "attachments": [{"id": report["id"]}]}),
        ))
        .await,
    )
    .await;

    app.send(ada.delete(&post_uri(&post, ""))).await;

    let response = app.send(ada.get(&media_uri(&report, "full"))).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replays_match_the_attachments_in_order_until_the_post_is_edited(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let a = app.upload(&ada, "a.pdf", PDF).await;
    let b = app.upload(&ada, "b.pdf", PDF).await;
    let create = |attachments: Value| {
        with_key(
            posting(
                &ada,
                &group,
                json!({"body": "Two files", "attachments": attachments}),
            ),
            "compose-1",
        )
    };
    let both = json!([{"id": a["id"]}, {"id": b["id"]}]);

    let (status, first) = answer(app.send(create(both.clone())).await).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");

    let (status, replayed) = answer(app.send(create(both.clone())).await).await;
    assert_eq!((status, &replayed), (StatusCode::OK, &first));

    for different in [
        json!([{"id": b["id"]}, {"id": a["id"]}]),
        json!([{"id": a["id"]}]),
        json!([]),
    ] {
        let (status, problem) = answer(app.send(create(different.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{different}");
        assert_eq!(
            problem["errors"][0]["field"], "Idempotency-Key",
            "{different}"
        );
    }
    // Descriptions aren't compared.
    let described = json!([{"id": a["id"], "altText": ""}, {"id": b["id"]}]);
    let (status, _) = answer(app.send(create(described)).await).await;
    assert_eq!(status, StatusCode::OK);

    // Once edited, only the body it was first written with counts.
    app.send(ada.patch(
        &post_uri(&first, ""),
        json!({"attachments": [{"id": b["id"]}]}),
    ))
    .await;
    let (status, after_edit) = answer(app.send(create(both)).await).await;
    assert_eq!(status, StatusCode::OK, "{after_edit}");
    assert_eq!(
        ids_of(&after_edit["attachments"]),
        [b["id"].clone()],
        "as it is now"
    );
    let count = post_count(&app).await;
    assert_eq!(count, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_retry_racing_its_original_with_attachments_is_a_replay(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let upload = image_upload(&app, &ada).await;
    let request = json!({"body": "Look", "attachments": [{"id": upload["id"]}]});
    // Both requests look for the key before either has posted, then queue for the group.
    let held = hold_row(&app, "groups", id_of(&group)).await;
    let first = send_in_background(&app, with_key(posting(&ada, &group, request.clone()), "k1"));
    let retry = send_in_background(&app, with_key(posting(&ada, &group, request), "k1"));
    until_waiting_for_locks(&app, 2).await;

    held.commit().await.unwrap();
    let (first, retry) = (first.await.unwrap(), retry.await.unwrap());

    let mut statuses = [first.0, retry.0];
    statuses.sort();
    assert_eq!(
        statuses,
        [StatusCode::OK, StatusCode::CREATED],
        "{first:?} {retry:?}"
    );
    assert_eq!(first.1["id"], retry.1["id"]);
    assert_eq!(ids_of(&first.1["attachments"]), [upload["id"].clone()]);
    assert_eq!(post_count(&app).await, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_post_in_a_feed_carries_its_own_attachments(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let mut expected = Vec::new();
    for n in 0..3 {
        let mut attachments = Vec::new();
        for m in 0..n {
            let upload = app.upload(&ada, &format!("{n}-{m}.pdf"), PDF).await;
            attachments.push(json!({"id": upload["id"]}));
        }
        let (status, post) = answer(
            app.send(posting(
                &ada,
                &group,
                json!({"body": format!("Post {n}"), "attachments": attachments}),
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        expected.push((post["id"].clone(), ids_of(&post["attachments"])));
    }
    let (_, pinned) = answer(
        app.send(ada.post(&post_uri(&json!({"id": expected[1].0}), "/pin")))
            .await,
    )
    .await;
    assert_eq!(ids_of(&pinned["attachments"]), expected[1].1);

    let (_, home) = answer(app.send(ada.get("/api/v1/feed")).await).await;
    let (_, feed) = answer(app.send(ada.get(&group_uri(&group, "/posts"))).await).await;

    let carried = |posts: &Value| -> Vec<(Value, Vec<Value>)> {
        posts
            .as_array()
            .unwrap()
            .iter()
            .map(|post| (post["id"].clone(), ids_of(&post["attachments"])))
            .collect()
    };
    let mut home_posts = carried(&home["items"]);
    home_posts.reverse();
    assert_eq!(home_posts, expected);
    assert_eq!(carried(&feed["pinned"]), [expected[1].clone()]);
    let mut others = carried(&feed["items"]);
    others.reverse();
    assert_eq!(others, [expected[0].clone(), expected[2].clone()]);
}
