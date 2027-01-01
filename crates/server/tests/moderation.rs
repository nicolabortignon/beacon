//! Reporting content and the moderation queue (Eltanin) over HTTP: reporting posts, comments and
//! chat messages people can see, the snapshot each report keeps, cases gathering an item's
//! reports, who sees which cases, and dismissing or removing.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::chat::conversation_uri;
use common::engagement::comment_uri;
use common::groups::{Person, answer, code, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

async fn org(db: PgPool) -> (TestApp, Person) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    (app, owner)
}

fn report_post(by: &Person, post: &Value, body: Value) -> Call {
    by.post(&post_uri(post, "/report")).json(body)
}

fn report_comment(by: &Person, comment: &Value, body: Value) -> Call {
    by.post(&comment_uri(comment, "/report")).json(body)
}

fn message_report_uri(conversation: &Value, message: &Value) -> String {
    conversation_uri(
        conversation,
        &format!("/messages/{}/report", id_of(message)),
    )
}

fn report_message(by: &Person, conversation: &Value, message: &Value, body: Value) -> Call {
    by.post(&message_report_uri(conversation, message))
        .json(body)
}

fn spam() -> Value {
    json!({"reason": "spam"})
}

/// The fields of a report that don't change from one test to the next.
fn report_fields(report: &Value) -> Value {
    json!({
        "contentKind": report["contentKind"],
        "reason": report["reason"],
        "note": report["note"],
        "status": report["status"],
    })
}

/// The rejected fields of a `validation_failed` answer.
fn rejected(body: &Value) -> Vec<String> {
    body["errors"]
        .as_array()
        .expect("errors")
        .iter()
        .map(|error| error["field"].as_str().expect("a field").to_owned())
        .collect()
}

/// How many cases there are about `content`, and how many reports each has, oldest first.
async fn cases_about(app: &TestApp, content: Uuid) -> Vec<(String, i64)> {
    sqlx::query_as(
        "select c.status, (select count(*) from content_reports r where r.case_id = c.id) \
         from moderation_cases c where c.content_id = $1 order by c.id",
    )
    .bind(content)
    .fetch_all(&app.db)
    .await
    .unwrap()
}

// Reporting.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_report_a_post_they_can_read(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;

    let (status, report) = answer(app.send(report_post(&ana, &post, spam())).await).await;

    assert_eq!(status, StatusCode::CREATED, "{report}");
    assert_eq!(
        report_fields(&report),
        json!({"contentKind": "post", "reason": "spam", "note": null, "status": "open"})
    );
    assert!(report["id"].is_string() && report["createdAt"].is_string());
    assert_eq!(cases_about(&app, id_of(&post)).await, [("open".into(), 1)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reporting_again_while_the_report_is_open_answers_with_the_same_report(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;
    let (_, first) = answer(
        app.send(report_post(
            &ana,
            &post,
            json!({"reason": "spam", "note": "Third time today"}),
        ))
        .await,
    )
    .await;

    let (status, again) = answer(
        app.send(report_post(&ana, &post, json!({"reason": "hate"})))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again, first, "the report as first made, reason and note");
    assert_eq!(cases_about(&app, id_of(&post)).await, [("open".into(), 1)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_about_one_item_gather_in_one_case(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;
    let other = app.write(&owner, &company, "Lunch is at noon").await;

    for (by, reason) in [(&ana, "spam"), (&ben, "misinformation")] {
        let (status, _) = code(
            app.send(report_post(by, &post, json!({"reason": reason})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
    }
    app.send(report_post(&ana, &other, spam())).await;

    assert_eq!(cases_about(&app, id_of(&post)).await, [("open".into(), 2)]);
    assert_eq!(cases_about(&app, id_of(&other)).await, [("open".into(), 1)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn notes_are_trimmed_and_a_blank_note_is_none(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;

    let (_, noted) = answer(
        app.send(report_post(
            &ana,
            &post,
            json!({"reason": "other", "note": "  It links to a scam.\r\nTwice.  "}),
        ))
        .await,
    )
    .await;
    let (_, blank) = answer(
        app.send(report_post(
            &ben,
            &post,
            json!({"reason": "other", "note": "   "}),
        ))
        .await,
    )
    .await;

    assert_eq!(noted["note"], "It links to a scam.\nTwice.");
    assert_eq!(blank["note"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_need_a_known_reason_and_a_short_plain_note(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;

    for (body, field) in [
        (json!({}), "reason"),
        (json!({"reason": "rude"}), "reason"),
        (json!({"reason": null}), "reason"),
        (json!({"reason": "spam", "note": "x".repeat(501)}), "note"),
        (json!({"reason": "spam", "note": "a\u{0007}b"}), "note"),
        (json!({"reason": "spam", "extra": true}), "extra"),
    ] {
        let (status, problem) =
            answer(app.send(report_post(&ana, &post, body.clone())).await).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {problem}"
        );
        assert_eq!(problem["code"], "validation_failed");
        assert_eq!(rejected(&problem), [field], "{body}");
    }
    let (status, _) = code(
        app.send(report_post(
            &ana,
            &post,
            json!({"reason": "spam", "note": "é".repeat(500)}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "500 characters, not bytes");
    assert_eq!(cases_about(&app, id_of(&post)).await, [("open".into(), 1)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_reports_their_own_content(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let group = app.group(&ana, "Ana's", "open").await;
    let post = app.write(&ana, &group, "My post").await;
    let comment = app.comment(&ana, &post, "My comment").await;
    let chat = app.direct(&ana, &owner).await;
    let message = app.say(&ana, &chat, "My message").await;

    for call in [
        report_post(&ana, &post, spam()),
        report_comment(&ana, &comment, spam()),
        report_message(&ana, &chat, &message, spam()),
    ] {
        let (status, code) = code(app.send(call).await).await;
        assert_eq!((status, code), (StatusCode::FORBIDDEN, json!("forbidden")));
    }
    assert!(cases_about(&app, id_of(&post)).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_report_only_posts_they_can_read(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let open = app.group(&owner, "Open", "open").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let secret = app.group(&owner, "Secret", "secret").await;
    let in_open = app.write(&owner, &open, "In an open group").await;
    let in_closed = app.write(&owner, &closed, "In a closed group").await;
    let in_secret = app.write(&owner, &secret, "In a secret group").await;
    let deleted = app.write(&owner, &open, "Deleted").await;
    app.send(owner.delete(&post_uri(&deleted, ""))).await;

    for post in [&in_closed, &in_secret, &deleted] {
        let (status, code) = code(app.send(report_post(&ana, post, spam())).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::NOT_FOUND, json!("not_found")),
            "{}",
            post["body"]
        );
    }
    for uri in [
        "/api/v1/posts/nope/report".to_owned(),
        format!("/api/v1/posts/{}/report", Uuid::now_v7()),
    ] {
        let (status, _) = code(app.send(ana.post(&uri).json(spam())).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
    let (status, _) = code(app.send(report_post(&ana, &in_open, spam())).await).await;
    assert_eq!(status, StatusCode::CREATED, "non-members read open groups");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_are_reported_while_they_and_their_thread_show(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let post = app.write(&owner, &company, "A post").await;
    let comment = app.comment(&owner, &post, "Rude comment").await;
    let thread = app.comment(&owner, &post, "A thread").await;
    let reply = app.reply(&owner, &post, &thread, "A reply in it").await;
    let deleted = app.comment(&owner, &post, "Deleted").await;
    let hidden_post = app.write(&owner, &closed, "Closed post").await;
    let hidden = app.comment(&owner, &hidden_post, "In a closed group").await;
    app.send(owner.delete(&comment_uri(&deleted, ""))).await;
    app.send(owner.delete(&comment_uri(&thread, ""))).await;

    let (status, report) = answer(
        app.send(report_comment(
            &ana,
            &comment,
            json!({"reason": "harassment"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{report}");
    assert_eq!(report["contentKind"], "comment");

    for gone in [&deleted, &reply, &hidden] {
        let (status, _) = code(app.send(report_comment(&ana, gone, spam())).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{}", gone["body"]);
    }
    let gone_post = app.write(&owner, &company, "Going").await;
    let on_gone_post = app.comment(&owner, &gone_post, "On it").await;
    app.send(owner.delete(&post_uri(&gone_post, ""))).await;
    let (status, _) = code(app.send(report_comment(&ana, &on_gone_post, spam())).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "a comment on a deleted post");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_report_messages_in_their_history(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let group = app.group_chat(&ben, &[&ana], Some("Team")).await;
    let before_cy = app.say(&ben, &group, "Before Cy joined").await;
    let (status, _) = code(
        app.send(
            ben.post(&conversation_uri(&group, "/members"))
                .json(json!({"userIds": [cy.id]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let rude = app.say(&ben, &group, "Something rude").await;
    let elsewhere = app.direct(&ben, &owner).await;
    let private = app.say(&ben, &elsewhere, "Private").await;

    let (status, report) = answer(
        app.send(report_message(
            &ana,
            &group,
            &rude,
            json!({"reason": "harassment"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{report}");
    assert_eq!(report["contentKind"], "message");
    let (status, _) = code(app.send(report_message(&cy, &group, &rude, spam())).await).await;
    assert_eq!(status, StatusCode::CREATED, "in Cy's history");

    for (by, conversation, message, why) in [
        (&cy, &group, &before_cy, "from before Cy joined"),
        (&ana, &elsewhere, &private, "a conversation Ana isn't in"),
        (&ana, &group, &private, "another conversation's message"),
        (&owner, &group, &rude, "the owner isn't in it"),
    ] {
        let (status, code) = code(
            app.send(report_message(by, conversation, message, spam()))
                .await,
        )
        .await;
        assert_eq!(
            (status, code),
            (StatusCode::NOT_FOUND, json!("not_found")),
            "{why}"
        );
    }
    let bad = conversation_uri(&group, "/messages/nope/report");
    let (status, _) = code(app.send(ana.post(&bad).json(spam())).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_make_at_most_20_new_reports_an_hour(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let posts = app.seed_posts(&owner, &company, 21).await;
    let uri = |post: &Uuid| format!("/api/v1/posts/{post}/report");

    for post in &posts[..20] {
        let (status, _) = code(app.send(ana.post(&uri(post)).json(spam())).await).await;
        assert_eq!(status, StatusCode::CREATED);
    }
    let (status, code_21) = code(app.send(ana.post(&uri(&posts[20])).json(spam())).await).await;
    let (again, _) = code(app.send(ana.post(&uri(&posts[0])).json(spam())).await).await;

    assert_eq!(
        (status, code_21),
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    assert_eq!(
        again,
        StatusCode::OK,
        "a repeat returns the report, limit or not"
    );
}
