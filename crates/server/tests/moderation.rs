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
        (
            json!({"reason": "spam", "note": "see exe.\u{202E}txt"}),
            "note",
        ),
        (
            json!({"reason": "spam", "note": "\u{2066}isolated\u{2069}"}),
            "note",
        ),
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
    let (_, problem) = answer(
        app.send(report_post(
            &ana,
            &post,
            json!({"reason": "spam", "note": "see exe.\u{202E}txt"}),
        ))
        .await,
    )
    .await;
    assert_eq!(
        problem["errors"][0]["message"], "Remove characters that change the direction of text.",
        "as packages/core's checkReportNote says it"
    );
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

/// Reporters of one item queue on its case rather than deadlock: each report joins the case and
/// moves its `lastReportedAt`, so two holding the case shared and both updating it would wait for
/// each other forever (a 500, and a report gone from the hour's 20).
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn many_people_reporting_one_item_at_once_all_get_through(db: PgPool) {
    let (app, owner) = org(db).await;
    let company = app.company_group(&owner).await;
    let mut people = Vec::new();
    for n in 0..12 {
        people.push(app.person(&format!("Reporter {n}"), "member").await);
    }
    for round in 0..5 {
        let post = app.write(&owner, &company, &format!("Round {round}")).await;
        // The first report opens the case; the others all join it at once.
        reported(&app, report_post(&people[0], &post, spam())).await;
        let calls: Vec<_> = people[1..]
            .iter()
            .map(|person| {
                common::groups::send_in_background(&app, report_post(person, &post, spam()))
            })
            .collect();
        for call in calls {
            let (status, body) = call.await.unwrap();
            assert_eq!(status, StatusCode::CREATED, "round {round}: {body}");
        }
        assert_eq!(
            cases_about(&app, id_of(&post)).await,
            [("open".into(), 12)],
            "round {round}"
        );
    }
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

// The queue.

const CASES: &str = "/api/v1/moderation/cases";

/// The case about `content` (its newest), by ID.
async fn case_about(app: &TestApp, content: &Value) -> Uuid {
    sqlx::query_scalar(
        "select id from moderation_cases where content_id = $1 order by id desc limit 1",
    )
    .bind(id_of(content))
    .fetch_one(&app.db)
    .await
    .unwrap()
}

fn case_uri(case: Uuid, rest: &str) -> String {
    format!("{CASES}/{case}{rest}")
}

/// `viewer`'s page of cases for `query` (such as `?status=resolved`), which must answer 200.
async fn queue(app: &TestApp, viewer: &Person, query: &str) -> Value {
    let (status, page) = answer(app.send(viewer.get(&format!("{CASES}{query}"))).await).await;
    assert_eq!(status, StatusCode::OK, "{query}: {page}");
    page
}

/// The content IDs... of a page's cases, as the IDs of the cases about `items`, in order.
fn case_ids(page: &Value) -> Vec<Uuid> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(id_of)
        .collect()
}

async fn overview(app: &TestApp, viewer: &Person) -> Value {
    app.read(viewer, "/api/v1/moderation/overview").await
}

async fn reported(app: &TestApp, call: Call) {
    let (status, body) = answer(app.send(call).await).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

/// A post, a comment and a chat message, each reported by Ana: owners and admins see all three.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_see_every_open_case_oldest_first(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Buy cheap watches").await;
    let comment = app.comment(&ben, &post, "Rude comment").await;
    let chat = app.group_chat(&ben, &[&ana], None).await;
    let message = app.say(&ben, &chat, "Rude message").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    reported(&app, report_comment(&ana, &comment, spam())).await;
    reported(&app, report_message(&ana, &chat, &message, spam())).await;
    let expected = vec![
        case_about(&app, &post).await,
        case_about(&app, &comment).await,
        case_about(&app, &message).await,
    ];

    // The owner wrote the post, so sees only the other two.
    assert_eq!(case_ids(&queue(&app, &owner, "").await), expected[1..]);
    assert_eq!(case_ids(&queue(&app, &admin, "").await), expected);
    assert_eq!(
        overview(&app, &admin).await,
        json!({"scope": "organisation", "openCases": 3})
    );
    assert_eq!(
        overview(&app, &owner).await,
        json!({"scope": "organisation", "openCases": 2})
    );
    let page = queue(&app, &admin, "").await;
    let kinds: Vec<&str> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| case["contentKind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["post", "comment", "message"]);
    assert_eq!(page["nextCursor"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_who_moderate_nothing_have_no_queue(db: PgPool) {
    let (app, _owner) = org(db).await;
    let ana = app.person("Ana", "member").await;

    let (status, code) = code(app.send(ana.get(CASES)).await).await;

    assert_eq!((status, code), (StatusCode::FORBIDDEN, json!("forbidden")));
    assert_eq!(
        overview(&app, &ana).await,
        json!({"scope": "none", "openCases": 0})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_admins_and_moderators_see_their_groups_post_and_comment_cases(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let design = app.group(&ben, "Design", "open").await;
    app.make_member(&design, &cy, "moderator").await;
    app.make_member(&design, &dee, "member").await;
    let other = app.group(&owner, "Other", "open").await;
    let in_design = app.write(&dee, &design, "In Design").await;
    let comment = app.comment(&dee, &in_design, "A comment in Design").await;
    let elsewhere = app.write(&owner, &other, "Elsewhere").await;
    let chat = app.group_chat(&dee, &[&ana, &ben], None).await;
    let message = app.say(&dee, &chat, "A message").await;
    for call in [
        report_post(&ana, &in_design, spam()),
        report_comment(&ana, &comment, spam()),
        report_post(&ana, &elsewhere, spam()),
        report_message(&ana, &chat, &message, spam()),
    ] {
        reported(&app, call).await;
    }
    let theirs = vec![
        case_about(&app, &in_design).await,
        case_about(&app, &comment).await,
    ];

    for moderator in [&ben, &cy] {
        assert_eq!(case_ids(&queue(&app, moderator, "").await), theirs);
        assert_eq!(
            overview(&app, moderator).await,
            json!({"scope": "groups", "openCases": 2})
        );
        for hidden in [&elsewhere, &message] {
            let case = case_about(&app, hidden).await;
            let (status, _) = code(app.send(moderator.get(&case_uri(case, ""))).await).await;
            assert_eq!(status, StatusCode::NOT_FOUND);
        }
        let (status, _) = code(app.send(moderator.get(&case_uri(theirs[0], ""))).await).await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _) = code(app.send(dee.get(CASES)).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "a plain member of Design");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_moderators_lose_its_cases_as_soon_as_they_lose_the_role(db: PgPool) {
    let (app, _owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let design = app.group(&ben, "Design", "open").await;
    app.make_member(&design, &cy, "moderator").await;
    app.make_member(&design, &dee, "admin").await;
    let eve = app.person("Eve", "member").await;
    app.make_member(&design, &eve, "member").await;
    let post = app.write(&eve, &design, "Reported").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;
    for moderator in [&cy, &dee] {
        assert_eq!(case_ids(&queue(&app, moderator, "").await), [case]);
    }
    let member_uri =
        |who: &Person| common::groups::group_uri(&design, &format!("/members/{}", who.id));

    let (status, body) = answer(
        app.send(ben.patch(&member_uri(&cy), json!({"role": "member"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = answer(app.send(ben.delete(&member_uri(&dee))).await).await;
    assert!(status.is_success(), "{status}: {body}");

    for former in [&cy, &dee] {
        let (status, _) = code(app.send(former.get(CASES)).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "they moderate nothing now");
        assert_eq!(
            overview(&app, former).await,
            json!({"scope": "none", "openCases": 0})
        );
        let (status, _) = code(app.send(former.get(&case_uri(case, ""))).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _) = code(app.send(dismiss(former, case, json!({}))).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "nor decide it");
    }
    assert_eq!(
        case_ids(&queue(&app, &ben, "").await),
        [case],
        "still open for Ben"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_sees_cases_about_what_they_wrote(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&admin, &company, "Ada's post").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;

    assert!(case_ids(&queue(&app, &admin, "").await).is_empty());
    assert_eq!(overview(&app, &admin).await["openCases"], 0);
    let (status, _) = code(app.send(admin.get(&case_uri(case, ""))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(case_ids(&queue(&app, &owner, "").await), [case]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_outside_a_secret_group_see_it_named_in_its_cases(db: PgPool) {
    let (app, owner) = org(db).await;
    let olive = app.person("Olive", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let secret = app.group(&ben, "Hush", "secret").await;
    app.make_member(&secret, &ana, "member").await;
    let post = app.write(&ben, &secret, "A secret post").await;
    let comment = app.comment(&ben, &post, "A secret comment").await;
    app.make_member(&secret, &app.person("Cy", "member").await, "admin")
        .await;
    reported(&app, report_comment(&ana, &comment, spam())).await;
    let case = case_about(&app, &comment).await;

    for overseer in [&owner, &olive] {
        let listed = &queue(&app, overseer, "").await["items"][0];
        let opened = app.read(overseer, &case_uri(case, "")).await;

        for case in [listed, &opened] {
            assert_eq!(
                case["place"],
                json!({
                    "kind": "group",
                    "group": {"id": id_of(&secret), "name": "Hush", "privacy": "secret"},
                    "conversationKind": null,
                })
            );
        }
        assert_eq!(
            opened["live"],
            json!({
                "state": "visible",
                "editedAt": null,
                "postId": post["id"],
                "commentId": comment["id"],
                "commentParentId": null,
            })
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_groups_members_who_moderate_see_its_name_and_can_open_the_item(db: PgPool) {
    let (app, _owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let secret = app.group(&ben, "Hush", "secret").await;
    app.make_member(&secret, &ana, "member").await;
    let cy = app.person("Cy", "member").await;
    app.make_member(&secret, &cy, "member").await;
    let post = app.write(&cy, &secret, "A secret post").await;
    let thread = app.comment(&cy, &post, "A thread").await;
    let reply = app.reply(&cy, &post, &thread, "A reply").await;
    reported(&app, report_comment(&ana, &reply, spam())).await;
    let case = case_about(&app, &reply).await;

    let opened = app.read(&ben, &case_uri(case, "")).await;

    assert_eq!(opened["place"]["kind"], "group");
    assert_eq!(opened["place"]["group"]["name"], "Hush");
    assert_eq!(
        opened["live"],
        json!({
            "state": "visible",
            "editedAt": null,
            "postId": post["id"],
            "commentId": reply["id"],
            "commentParentId": thread["id"],
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn chat_message_cases_show_the_message_only_when_opened_and_each_look_is_audited(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let chat = app.group_chat(&ben, &[&ana], Some("Team secrets")).await;
    app.say(&ben, &chat, "Something else entirely").await;
    let message = app.say(&ben, &chat, "Something rude").await;
    reported(
        &app,
        report_message(&ana, &chat, &message, json!({"reason": "harassment"})),
    )
    .await;
    let case = case_about(&app, &message).await;

    let listed = queue(&app, &owner, "").await["items"][0].clone();
    assert_eq!(listed["author"], Value::Null);
    assert_eq!(listed["excerpt"], Value::Null);
    assert_eq!(
        listed["place"],
        json!({"kind": "conversation", "group": null, "conversationKind": "group"})
    );
    assert!(
        app.audited("moderation.message_viewed", case)
            .await
            .is_empty()
    );

    let first = app.read(&owner, &case_uri(case, "")).await;
    app.read(&owner, &case_uri(case, "")).await;

    assert_eq!(first["author"]["displayName"], "Ben");
    assert_eq!(first["snapshots"][0]["body"], "Something rude");
    assert_eq!(first["live"]["state"], "visible");
    assert_eq!(first["live"]["postId"], Value::Null);
    let text = first.to_string();
    for secret in [
        "Team secrets",
        "Something else entirely",
        &id_of(&chat).to_string(),
    ] {
        assert!(!text.contains(secret), "{secret} leaked: {text}");
    }
    assert_eq!(
        app.audited("moderation.message_viewed", case).await,
        vec![
            json!({"messageId": message["id"], "authorId": ben.id}),
            json!({"messageId": message["id"], "authorId": ben.id}),
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_case_shows_its_reports_reasons_and_what_was_reported(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let company = app.company_group(&owner).await;
    let file = app.upload(&owner, "terms.pdf", common::media::PDF).await;
    let (status, post) = answer(
        app.send(
            owner
                .post(&common::groups::group_uri(&company, "/posts"))
                .json(json!({
                    "body": "Vote for **the best** watch",
                    "attachments": [{"id": file["id"]}],
                })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    let poll = app
        .write_poll(
            &owner,
            &company,
            "Which scam?",
            json!({"options": ["This one", "That one"]}),
        )
        .await;
    for (by, reason, note) in [
        (&ana, "spam", Some("Again")),
        (&ben, "misinformation", None),
        (&cy, "spam", None),
    ] {
        reported(
            &app,
            report_post(by, &post, json!({"reason": reason, "note": note})),
        )
        .await;
    }
    reported(&app, report_post(&ana, &poll, spam())).await;
    let case = case_about(&app, &post).await;

    let listed = queue(&app, &admin, "").await["items"][0].clone();
    let opened = app.read(&admin, &case_uri(case, "")).await;

    assert_eq!(listed["excerpt"], "Vote for the best watch");
    assert_eq!(
        listed["author"]["displayName"],
        owner_name(&app, &owner).await
    );
    for case in [&listed, &opened] {
        assert_eq!(case["reportCount"], 3);
        assert_eq!(
            case["reasons"],
            json!([
                {"reason": "spam", "count": 2},
                {"reason": "misinformation", "count": 1},
            ])
        );
        assert_eq!(case["status"], "open");
        assert_eq!(case["resolution"], Value::Null);
        assert_eq!(case["place"]["group"]["id"], company["id"]);
    }
    let reporters: Vec<(&str, &str, Value)> = opened["reports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|report| {
            (
                report["reporter"]["displayName"].as_str().unwrap(),
                report["reason"].as_str().unwrap(),
                report["note"].clone(),
            )
        })
        .collect();
    assert_eq!(
        reporters,
        [
            ("Cy", "spam", Value::Null),
            ("Ben", "misinformation", Value::Null),
            ("Ana", "spam", json!("Again")),
        ],
        "newest first"
    );
    let snapshots = opened["snapshots"].as_array().unwrap();
    assert_eq!(snapshots.len(), 1);
    let snapshot = &snapshots[0];
    assert_eq!(snapshot["body"], "Vote for **the best** watch");
    assert_eq!(snapshot["pollOptions"], Value::Null);
    assert_eq!(snapshot["createdAt"], post["createdAt"]);
    assert_eq!(snapshot["editedAt"], Value::Null);
    assert_eq!(
        snapshot["attachments"],
        json!([{
            "kind": "file",
            "name": "terms.pdf",
            "contentType": "application/pdf",
            "size": common::media::PDF.len(),
            "width": null,
            "height": null,
            "altText": "",
        }])
    );
    for report in opened["reports"].as_array().unwrap() {
        assert_eq!(report["snapshotId"], snapshot["id"]);
    }
    assert_eq!(opened["live"]["postId"], post["id"]);
    let poll_case = app
        .read(&admin, &case_uri(case_about(&app, &poll).await, ""))
        .await;
    assert_eq!(
        poll_case["snapshots"][0]["pollOptions"],
        json!(["This one", "That one"])
    );
}

async fn owner_name(app: &TestApp, owner: &Person) -> String {
    sqlx::query_scalar("select display_name from users where id = $1")
        .bind(owner.id)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_report_after_an_edit_keeps_a_new_snapshot_and_the_old_one_stays(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "First words").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    reported(&app, report_post(&ben, &post, spam())).await;
    let edit = |body: &str| owner.patch(&post_uri(&post, ""), json!({"body": body}));
    let (status, edited) = answer(app.send(edit("Second words")).await).await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    reported(&app, report_post(&cy, &post, spam())).await;
    let case = case_about(&app, &post).await;

    let opened = app.read(&admin, &case_uri(case, "")).await;
    let bodies: Vec<&str> = opened["snapshots"]
        .as_array()
        .unwrap()
        .iter()
        .map(|snapshot| snapshot["body"].as_str().unwrap())
        .collect();
    assert_eq!(bodies, ["First words", "Second words"]);
    assert_eq!(opened["snapshots"][1]["editedAt"], edited["editedAt"]);
    let snapshot_of = |name: &str| {
        opened["reports"]
            .as_array()
            .unwrap()
            .iter()
            .find(|report| report["reporter"]["displayName"] == name)
            .unwrap()["snapshotId"]
            .clone()
    };
    assert_eq!(snapshot_of("Ana"), opened["snapshots"][0]["id"]);
    assert_eq!(snapshot_of("Ben"), opened["snapshots"][0]["id"]);
    assert_eq!(snapshot_of("Cy"), opened["snapshots"][1]["id"]);
    assert_eq!(opened["live"]["state"], "visible", "as the latest snapshot");
    assert_eq!(
        queue(&app, &admin, "").await["items"][0]["excerpt"],
        "Second words"
    );

    let (_, edited) = answer(app.send(edit("Third words")).await).await;
    let opened = app.read(&admin, &case_uri(case, "")).await;
    assert_eq!(
        (&opened["live"]["state"], &opened["live"]["editedAt"]),
        (&json!("edited"), &edited["editedAt"])
    );
    assert_eq!(opened["snapshots"].as_array().unwrap().len(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_case_keeps_at_most_20_snapshots_then_reports_share_the_latest(db: PgPool) {
    let (app, _owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ben = app.person("Ben", "member").await;
    let group = app.group(&ben, "Design", "open").await;
    let post = app.write(&ben, &group, "Version 0").await;
    let edit = |body: String| ben.patch(&post_uri(&post, ""), json!({"body": body}));
    for n in 0..21 {
        if n > 0 {
            let (status, edited) = answer(app.send(edit(format!("Version {n}"))).await).await;
            assert_eq!(status, StatusCode::OK, "{edited}");
        }
        let reporter = app.person(&format!("Reporter {n}"), "member").await;
        reported(&app, report_post(&reporter, &post, spam())).await;
    }
    let case = case_about(&app, &post).await;

    let opened = app.read(&admin, &case_uri(case, "")).await;
    let snapshots = opened["snapshots"].as_array().unwrap();
    assert_eq!(snapshots.len(), 20);
    assert_eq!(snapshots[0]["body"], "Version 0", "the first stays");
    assert_eq!(snapshots[19]["body"], "Version 19");
    let newest = &opened["reports"][0];
    assert_eq!(newest["reporter"]["displayName"], "Reporter 20");
    assert_eq!(
        newest["snapshotId"], snapshots[19]["id"],
        "the 21st version shares the latest snapshot"
    );
    assert_eq!(opened["reportCount"], 21);
    assert_eq!(
        opened["live"]["state"], "edited",
        "moderators still see it changed since"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_case_says_when_its_item_was_deleted(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    let comment = app.comment(&owner, &post, "A comment").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    reported(&app, report_comment(&ana, &comment, spam())).await;

    app.send(owner.delete(&post_uri(&post, ""))).await;

    for item in [&post, &comment] {
        let opened = app
            .read(&admin, &case_uri(case_about(&app, item).await, ""))
            .await;
        assert_eq!(
            opened["live"],
            json!({
                "state": "deleted",
                "editedAt": null,
                "postId": null,
                "commentId": null,
                "commentParentId": null,
            }),
            "{}",
            item["body"]
        );
        assert_eq!(opened["status"], "open", "a deletion decides nothing");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_queue_pages_and_checks_its_query(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let admin = app.person("Ada", "admin").await;
    let posts = app.seed_posts(&owner, &company, 3).await;
    for post in &posts {
        let (status, _) = code(
            app.send(
                ana.post(&format!("/api/v1/posts/{post}/report"))
                    .json(spam()),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
    }
    let all = case_ids(&queue(&app, &admin, "").await);

    let first = queue(&app, &admin, "?limit=2").await;
    let cursor = first["nextCursor"]
        .as_str()
        .expect("a next page")
        .to_owned();
    let second = queue(&app, &admin, &format!("?limit=2&cursor={cursor}")).await;

    assert_eq!(case_ids(&first), all[..2]);
    assert_eq!(case_ids(&second), all[2..]);
    assert_eq!(second["nextCursor"], Value::Null);
    assert!(case_ids(&queue(&app, &admin, "?status=resolved").await).is_empty());
    for (query, field) in [
        ("?status=closed", "status"),
        ("?limit=0", "limit"),
        ("?limit=51", "limit"),
        ("?cursor=nope", "cursor"),
    ] {
        let (status, problem) = answer(app.send(admin.get(&format!("{CASES}{query}"))).await).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{query}: {problem}"
        );
        assert_eq!(rejected(&problem), [field], "{query}");
    }
    for uri in [format!("{CASES}/nope"), case_uri(Uuid::now_v7(), "")] {
        let (status, _) = code(app.send(admin.get(&uri)).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_open_count_stops_at_100(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let company = app.company_group(&owner).await;
    let posts = app.seed_posts(&owner, &company, 101).await;
    sqlx::query(
        "insert into moderation_cases (content_kind, content_id, post_id, group_id, author_id) \
         select 'post', p.id, p.id, p.group_id, p.author_id from posts p where p.id = any($1)",
    )
    .bind(&posts)
    .execute(&app.db)
    .await
    .unwrap();

    assert_eq!(overview(&app, &admin).await["openCases"], 100);
}

// Decisions.

fn dismiss(by: &Person, case: Uuid, body: Value) -> Call {
    by.post(&case_uri(case, "/dismiss")).json(body)
}

fn remove(by: &Person, case: Uuid, body: Value) -> Call {
    by.post(&case_uri(case, "/remove")).json(body)
}

/// Decides `call`, which must answer 200, returning the case.
async fn decided(app: &TestApp, call: Call) -> Value {
    let (status, case) = answer(app.send(call).await).await;
    assert_eq!(status, StatusCode::OK, "{case}");
    case
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn moderators_dismiss_a_case_on_the_record(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Fine, really").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    reported(&app, report_post(&ben, &post, spam())).await;
    let case = case_about(&app, &post).await;

    let dismissed = decided(
        &app,
        dismiss(
            &admin,
            case,
            json!({"note": "  Not spam: it's the canteen menu.  "}),
        ),
    )
    .await;

    assert_eq!(dismissed["status"], "resolved");
    let resolution = &dismissed["resolution"];
    assert_eq!(resolution["outcome"], "dismissed");
    assert_eq!(resolution["resolvedBy"]["id"], json!(admin.id));
    assert_eq!(resolution["note"], "Not spam: it's the canteen menu.");
    assert!(resolution["resolvedAt"].is_string());
    assert_eq!(dismissed["live"]["state"], "visible");
    let (status, _) = code(app.send(ana.get(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::OK, "the post stays");
    assert_eq!(
        app.audited("moderation.dismissed", case).await,
        [json!({
            "contentKind": "post",
            "postId": post["id"],
            "groupId": company["id"],
            "authorId": owner.id,
            "reportCount": 2,
            "note": "Not spam: it's the canteen menu.",
        })]
    );
    for call in [
        dismiss(&admin, case, json!({})),
        remove(&admin, case, json!({})),
    ] {
        let (status, code) = code(app.send(call).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::CONFLICT, json!("case_resolved"))
        );
    }
    assert!(case_ids(&queue(&app, &admin, "").await).is_empty());
    assert_eq!(
        case_ids(&queue(&app, &admin, "?status=resolved").await),
        [case]
    );
    assert_eq!(overview(&app, &admin).await["openCases"], 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn after_a_decision_a_new_report_opens_a_new_case(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Borderline").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let first = case_about(&app, &post).await;
    decided(&app, dismiss(&admin, first, json!({}))).await;

    let (status, report) = answer(
        app.send(report_post(&ana, &post, json!({"reason": "hate"})))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{report}");
    assert_eq!(report["reason"], "hate");
    assert_eq!(
        cases_about(&app, id_of(&post)).await,
        [("resolved".into(), 1), ("open".into(), 1)]
    );
    assert_ne!(case_about(&app, &post).await, first);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_moderator_demoted_while_a_removal_waits_removes_nothing(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let open = app.group(&ben, "Design", "open").await;
    let post = app.write(&ben, &open, "Something hateful").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;
    let held = common::groups::hold_row(&app, "posts", id_of(&post)).await;
    let removing = common::groups::send_in_background(&app, remove(&admin, case, json!({})));
    common::groups::until_waiting_for_locks(&app, 1).await;
    // Demoted while the removal waited for the post: it goes by the role she has now.
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(admin.id)
        .execute(&app.db)
        .await
        .unwrap();
    held.rollback().await.unwrap();

    let (status, problem) = removing.await.unwrap();
    assert_eq!(status, StatusCode::NOT_FOUND, "{problem}");
    let (status, _) = answer(app.send(ana.get(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::OK, "the post is still there");
    assert!(app.audit("moderation.removed").await.is_empty());
    assert_eq!(overview(&app, &owner).await["openCases"], 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_moderator_demoted_while_a_dismissal_waits_decides_nothing(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let open = app.group(&ben, "Design", "open").await;
    let post = app.write(&ben, &open, "Fine, really").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;
    let held = common::groups::hold_row(&app, "moderation_cases", case).await;
    let dismissing = common::groups::send_in_background(&app, dismiss(&admin, case, json!({})));
    common::groups::until_waiting_for_locks(&app, 1).await;
    // Demoted while the dismissal waited for the case: it goes by the role she has now.
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(admin.id)
        .execute(&app.db)
        .await
        .unwrap();
    held.rollback().await.unwrap();

    let (status, problem) = dismissing.await.unwrap();
    assert_eq!(status, StatusCode::NOT_FOUND, "{problem}");
    assert!(app.audit("moderation.dismissed").await.is_empty());
    assert_eq!(overview(&app, &owner).await["openCases"], 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_a_post_removes_it_for_everyone(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let open = app.group(&ben, "Design", "open").await;
    let closed = app.group(&ben, "Inner", "closed").await;
    let post = app.write(&ben, &open, "Something hateful #awful").await;
    let hidden = app.write(&ben, &closed, "Something else").await;
    app.make_member(&closed, &ana, "member").await;
    reported(&app, report_post(&ana, &post, json!({"reason": "hate"}))).await;
    reported(&app, report_post(&ana, &hidden, spam())).await;
    let case = case_about(&app, &post).await;

    let removed = decided(&app, remove(&admin, case, json!({"note": "Hate speech"}))).await;

    assert_eq!(removed["resolution"]["outcome"], "removed");
    assert_eq!(removed["live"]["state"], "removed");
    assert_eq!(removed["live"]["postId"], Value::Null, "nothing to open");
    for reader in [&ana, &owner] {
        let (status, problem) = answer(app.send(reader.get(&post_uri(&post, ""))).await).await;
        assert_eq!(status, StatusCode::GONE, "{problem}");
        assert_eq!(problem["code"], "content_removed");
        assert_eq!(problem["detail"], "A moderator removed this post.");
    }
    let feed = app
        .read(&ana, &common::groups::group_uri(&open, "/posts"))
        .await;
    assert!(common::groups::ids(&feed["items"]).is_empty(), "{feed}");
    let home = app.read(&ana, "/api/v1/feed").await;
    assert!(!home.to_string().contains("Something hateful"));
    assert_eq!(
        app.audited("moderation.removed", case).await,
        [json!({
            "contentKind": "post",
            "postId": post["id"],
            "groupId": open["id"],
            "authorId": ben.id,
            "reportCount": 1,
            "alreadyGone": false,
            "note": "Hate speech",
        })]
    );
    // Who couldn't read it learns nothing: not found, as for any deleted post.
    let cy = app.person("Cy", "member").await;
    let hidden_case = case_about(&app, &hidden).await;
    decided(&app, remove(&admin, hidden_case, json!({}))).await;
    let (status, _) = code(app.send(cy.get(&post_uri(&hidden, ""))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "as for any deleted post");
    let (status, problem) = code(app.send(ana.get(&post_uri(&hidden, ""))).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::GONE, json!("content_removed"))
    );
    let (status, _) = code(app.send(report_post(&cy, &post, spam())).await).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "removed content can't be reported"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_a_post_takes_it_out_of_search_and_ends_its_announcement(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write(&owner, &company, "Quarterly zanzibar results #zanzibar")
        .await;
    let (status, announcement) = answer(
        app.send(
            owner
                .post("/api/v1/announcements")
                .json(json!({"postId": post["id"], "title": "Results"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{announcement}");
    let found = |query: &'static str| {
        let app = &app;
        let ana = &ana;
        async move {
            let page = app
                .read(ana, &format!("/api/v1/search?q={query}&type=posts"))
                .await;
            let items = page["items"].as_array().expect("items").clone();
            items
                .iter()
                .map(|item| item["post"]["id"].clone())
                .collect::<Vec<_>>()
        }
    };
    let pending = || async {
        let page = app.read(&ana, "/api/v1/announcements/pending").await;
        common::groups::ids(&page["items"])
    };
    assert_eq!(found("zanzibar").await, [post["id"].clone()]);
    assert_eq!(found("%23zanzibar").await, [post["id"].clone()]);
    assert_eq!(pending().await.len(), 1);
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;

    decided(&app, remove(&admin, case, json!({}))).await;

    assert!(found("zanzibar").await.is_empty(), "not found by its words");
    assert!(found("%23zanzibar").await.is_empty(), "nor its hashtag");
    assert!(pending().await.is_empty(), "its announcement ended");
    let ended = app.audit("announcement.ended").await;
    assert_eq!(ended.len(), 1);
    assert_eq!(
        ended[0].actor_user_id,
        Some(admin.id),
        "ended by the removal"
    );
    assert_eq!(ended[0].target_id, Some(id_of(&announcement)));
    assert_eq!(ended[0].details["reason"], "post_deleted");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_a_comment_leaves_its_tombstone_and_its_replies(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let design = app.group(&ben, "Design", "open").await;
    app.make_member(&design, &cy, "moderator").await;
    app.make_member(&design, &owner, "member").await;
    let post = app.write(&owner, &design, "A post").await;
    let comment = app.comment(&owner, &post, "A rude comment").await;
    app.reply(&owner, &post, &comment, "And more").await;
    let kept = app.comment(&owner, &post, "A fine comment").await;
    reported(&app, report_comment(&ana, &comment, spam())).await;
    let case = case_about(&app, &comment).await;

    let removed = decided(&app, remove(&cy, case, json!({}))).await;

    assert_eq!(removed["resolution"]["resolvedBy"]["id"], json!(cy.id));
    // In its place as a tombstone (Eltanin part 3; see tests/moderation_outcomes.rs), its words
    // gone; its reply and the fine comment are what people can read.
    let comments = app.read(&ana, &post_uri(&post, "/comments")).await;
    assert_eq!(
        common::groups::ids(&comments["items"]),
        [
            comment["id"].as_str().unwrap(),
            kept["id"].as_str().unwrap()
        ]
    );
    assert_eq!(comments["items"][0]["body"], "");
    assert_eq!(
        app.read(&ana, &post_uri(&post, "")).await["commentCount"],
        2
    );
    let removed_flag: bool =
        sqlx::query_scalar("select removed_by_moderator from comments where id = $1")
            .bind(id_of(&comment))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(removed_flag);
    assert_eq!(
        app.audited("moderation.removed", case).await,
        [json!({
            "contentKind": "comment",
            "postId": post["id"],
            "commentId": comment["id"],
            "groupId": design["id"],
            "authorId": owner.id,
            "reportCount": 1,
            "alreadyGone": false,
            "note": null,
        })]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_a_chat_message_leaves_a_tombstone_in_its_place(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let chat = app.group_chat(&ben, &[&ana], None).await;
    let before = app.say(&ben, &chat, "Hello").await;
    let rude = app.say(&ben, &chat, "Something rude").await;
    let after = app.say(&ana, &chat, "Please stop").await;
    reported(&app, report_message(&ana, &chat, &rude, spam())).await;
    let case = case_about(&app, &rude).await;

    let removed = decided(&app, remove(&owner, case, json!({}))).await;

    assert_eq!(removed["live"]["state"], "removed");
    assert_eq!(
        removed["snapshots"][0]["body"], "Something rude",
        "kept for the case"
    );
    let page = app.read(&ana, &conversation_uri(&chat, "/messages")).await;
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 3, "in its place");
    assert_eq!(items[0], before);
    assert_eq!(items[2], after);
    let tombstone = &items[1];
    assert_eq!(tombstone["id"], rude["id"]);
    assert_eq!(tombstone["author"], rude["author"]);
    assert_eq!(tombstone["createdAt"], rude["createdAt"]);
    assert_eq!(tombstone["body"], "");
    assert_eq!(tombstone["removedByModerator"], true);
    assert!(tombstone["deletedAt"].is_string());
    assert_eq!(before["deletedAt"], Value::Null);
    assert_eq!(before["removedByModerator"], false);
    assert_eq!(
        app.audited("moderation.removed", case).await,
        [json!({
            "contentKind": "message",
            "messageId": rude["id"],
            "authorId": ben.id,
            "reportCount": 1,
            "alreadyGone": false,
            "note": null,
        })]
    );
    assert_eq!(
        app.audited("moderation.message_viewed", case).await,
        [json!({"messageId": rude["id"], "authorId": ben.id})],
        "the answer showed the message, so it's a look too"
    );
    let (status, _) = code(app.send(report_message(&ana, &chat, &rude, spam())).await).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "a tombstone can't be reported"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removed_message_is_not_unread_and_the_list_shows_it_removed(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let chat = app.group_chat(&ben, &[&ana, &cy], None).await;
    app.say(&ben, &chat, "Hello").await;
    let rude = app.say(&ben, &chat, "Something rude").await;
    let direct = app.direct(&ben, &ana).await;
    let only = app.say(&ben, &direct, "Rude too").await;
    assert_eq!(app.conversation(&ana, &chat).await["unreadCount"], 2);
    assert_eq!(app.unread_counts(&ana).await["chat"], 2);
    for (conversation, message) in [(&chat, &rude), (&direct, &only)] {
        reported(&app, report_message(&ana, conversation, message, spam())).await;
        let case = case_about(&app, message).await;
        decided(&app, remove(&owner, case, json!({}))).await;
    }

    let seen = app.conversation(&ana, &chat).await;
    assert_eq!(seen["unreadCount"], 1, "only Hello is left to read");
    let last = &seen["lastMessage"];
    assert_eq!(last["id"], rude["id"], "still the last message");
    assert_eq!(last["author"], rude["author"]);
    assert_eq!(last["excerpt"], Value::Null);
    assert!(last["deletedAt"].is_string());
    assert_eq!(last["removedByModerator"], true);
    assert_eq!(
        app.conversation(&ana, &direct).await["unreadCount"],
        0,
        "nothing left to read"
    );
    assert_eq!(
        app.unread_counts(&ana).await["chat"],
        1,
        "the direct conversation has nothing unread"
    );
    let listed = app.conversations(&ana).await;
    let listed_chat = listed.iter().find(|c| c["id"] == chat["id"]).unwrap();
    assert_eq!(listed_chat["unreadCount"], 1);
    assert_eq!(listed_chat["lastMessage"], *last);
    app.say(&cy, &chat, "Hi all").await;
    let seen = app.conversation(&ana, &chat).await;
    assert_eq!(seen["lastMessage"]["excerpt"], "Hi all");
    assert_eq!(seen["lastMessage"]["deletedAt"], Value::Null);
    assert_eq!(seen["lastMessage"]["removedByModerator"], false);
    assert_eq!(seen["unreadCount"], 2, "Hello and Hi all");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_what_is_already_deleted_changes_nothing_on_it(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Regretted").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;
    app.send(owner.delete(&post_uri(&post, ""))).await;

    let removed = decided(&app, remove(&admin, case, json!({}))).await;

    assert_eq!(removed["resolution"]["outcome"], "removed");
    assert_eq!(removed["live"]["state"], "deleted", "as its author left it");
    let (status, _) = code(app.send(ana.get(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        app.audited("moderation.removed", case).await[0]["alreadyGone"],
        true
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_decide_cases_in_secret_groups_they_arent_in(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let secret = app.group(&ben, "Hush", "secret").await;
    app.make_member(&secret, &ana, "member").await;
    let post = app.write(&ana, &secret, "A post").await;
    let comment = app.comment(&ben, &post, "A threat").await;
    reported(
        &app,
        report_comment(&ana, &comment, json!({"reason": "violence"})),
    )
    .await;
    let case = case_about(&app, &comment).await;

    let removed = decided(&app, remove(&owner, case, json!({}))).await;

    assert_eq!(removed["place"]["kind"], "group");
    assert_eq!(removed["place"]["group"]["name"], "Hush");
    let comments = app.read(&ana, &post_uri(&post, "/comments")).await;
    let items = comments["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "its tombstone (Eltanin part 3)");
    assert_eq!(items[0]["removedByModerator"], true);
    assert_eq!(items[0]["body"], "");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_a_cases_moderators_decide_it(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let design = app.group(&ben, "Design", "open").await;
    let other = app.group(&owner, "Other", "open").await;
    let elsewhere = app.write(&owner, &other, "Elsewhere").await;
    let chat = app.group_chat(&owner, &[&ana, &ben], None).await;
    let message = app.say(&owner, &chat, "A message").await;
    let mine = app.write(&ben, &design, "Ben's own post").await;
    for call in [
        report_post(&ana, &elsewhere, spam()),
        report_message(&ana, &chat, &message, spam()),
        report_post(&ana, &mine, spam()),
    ] {
        reported(&app, call).await;
    }

    for (by, item, why) in [
        (&ben, &elsewhere, "another group's"),
        (&ben, &message, "a chat message"),
        (&ben, &mine, "his own post, in his own group"),
        (&ana, &elsewhere, "a member"),
    ] {
        let case = case_about(&app, item).await;
        for call in [dismiss(by, case, json!({})), remove(by, case, json!({}))] {
            let (status, code) = code(app.send(call).await).await;
            assert_eq!(
                (status, code),
                (StatusCode::NOT_FOUND, json!("not_found")),
                "{why}"
            );
        }
    }
    let _ = &design;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn decisions_take_a_short_plain_note(db: PgPool) {
    let (app, owner) = org(db).await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let admin = app.person("Ada", "admin").await;
    let post = app.write(&owner, &company, "A post").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    let case = case_about(&app, &post).await;

    for (body, field) in [
        (json!({"note": "x".repeat(501)}), "note"),
        (json!({"note": "a\u{0000}b"}), "note"),
        (json!({"note": "a\u{202A}b\u{202C}"}), "note"),
        (json!({"outcome": "removed"}), "outcome"),
    ] {
        for call in [
            dismiss(&admin, case, body.clone()),
            remove(&admin, case, body.clone()),
        ] {
            let (status, problem) = answer(app.send(call).await).await;
            assert_eq!(
                status,
                StatusCode::UNPROCESSABLE_ENTITY,
                "{body}: {problem}"
            );
            assert_eq!(rejected(&problem), [field]);
        }
    }
    let dismissed = decided(&app, dismiss(&admin, case, json!({"note": null}))).await;
    assert_eq!(dismissed["resolution"]["note"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn resolved_cases_list_most_recently_decided_first(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let first = app.write(&owner, &company, "First").await;
    let second = app.write(&owner, &company, "Second").await;
    reported(&app, report_post(&ana, &first, spam())).await;
    reported(&app, report_post(&ana, &second, spam())).await;
    let (a, b) = (
        case_about(&app, &first).await,
        case_about(&app, &second).await,
    );
    decided(&app, remove(&admin, b, json!({}))).await;
    decided(&app, dismiss(&admin, a, json!({}))).await;

    let page = queue(&app, &admin, "?status=resolved&limit=1").await;
    let cursor = page["nextCursor"].as_str().expect("a next page").to_owned();
    let next = queue(
        &app,
        &admin,
        &format!("?status=resolved&limit=1&cursor={cursor}"),
    )
    .await;

    assert_eq!(case_ids(&page), [a]);
    assert_eq!(case_ids(&next), [b]);
    assert_eq!(next["nextCursor"], Value::Null);
    assert_eq!(page["items"][0]["resolution"]["outcome"], "dismissed");
    assert_eq!(next["items"][0]["resolution"]["outcome"], "removed");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn moderators_make_at_most_60_decisions_a_minute(db: PgPool) {
    let (app, owner) = org(db).await;
    let admin = app.person("Ada", "admin").await;
    let company = app.company_group(&owner).await;
    let posts = app.seed_posts(&owner, &company, 61).await;
    let cases: Vec<Uuid> = sqlx::query_scalar(
        "insert into moderation_cases (content_kind, content_id, post_id, group_id, author_id) \
         select 'post', p.id, p.id, p.group_id, p.author_id from posts p where p.id = any($1) \
         returning id",
    )
    .bind(&posts)
    .fetch_all(&app.db)
    .await
    .unwrap();

    for case in &cases[..60] {
        decided(&app, dismiss(&admin, *case, json!({}))).await;
    }
    let (status, code) = code(app.send(dismiss(&admin, cases[60], json!({}))).await).await;

    assert_eq!(
        (status, code),
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
}

// Realtime.

/// Long enough for the dispatcher to have delivered anything it was going to.
const QUIET: std::time::Duration = std::time::Duration::from_millis(500);

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_a_post_or_comment_tells_its_readers_as_a_deletion_does(db: PgPool) {
    use common::realtime::{TestServer, app_with, test_limits};
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let admin = app.person("Ada", "admin").await;
    let ana = app.person("Ana", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "A post").await;
    let other = app.write(&owner, &company, "Another post").await;
    let comment = app.comment(&owner, &other, "A comment").await;
    reported(&app, report_post(&ana, &post, spam())).await;
    reported(&app, report_comment(&ana, &comment, spam())).await;
    let server = TestServer::start(&app).await;
    let mut anas = server.ready(&ana).await;

    decided(
        &app,
        remove(&admin, case_about(&app, &post).await, json!({})),
    )
    .await;
    assert_eq!(
        anas.event("post.deleted").await,
        json!({"postId": post["id"], "groupId": company["id"]})
    );
    // Then what came of her report (Eltanin part 3).
    assert_eq!(
        anas.event("notification.created").await["kind"],
        "report_resolved"
    );
    decided(
        &app,
        remove(&admin, case_about(&app, &comment).await, json!({})),
    )
    .await;
    assert_eq!(
        anas.event("comment.deleted").await,
        json!({
            "commentId": comment["id"],
            "postId": other["id"],
            "groupId": company["id"],
            "commentCount": 0,
            "removedByModerator": true,
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_a_chat_message_tells_the_members_who_saw_it_that_it_was_deleted(db: PgPool) {
    use common::realtime::{TestServer, app_with, test_limits};
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ana = app.person("Ana", "member").await;
    let ben = app.person("Ben", "member").await;
    let cy = app.person("Cy", "member").await;
    let chat = app.group_chat(&ben, &[&ana], None).await;
    let rude = app.say(&ben, &chat, "Something rude").await;
    let (status, _) = code(
        app.send(
            ben.post(&conversation_uri(&chat, "/members"))
                .json(json!({"userIds": [cy.id]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    reported(&app, report_message(&ana, &chat, &rude, spam())).await;
    let server = TestServer::start(&app).await;
    let mut anas = server.ready(&ana).await;
    let mut bens = server.ready(&ben).await;
    let mut cys = server.ready(&cy).await;
    let mut owners = server.ready(&owner).await;
    let mut later = server.connect(&ana).await;
    let cursor = later.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    later.close().await;

    decided(
        &app,
        remove(&owner, case_about(&app, &rude).await, json!({})),
    )
    .await;

    let tombstone = &app.read(&ana, &conversation_uri(&chat, "/messages")).await["items"][0];
    let expected = json!({
        "conversationId": chat["id"],
        "messageId": rude["id"],
        "deletedAt": tombstone["deletedAt"],
        "removedByModerator": true,
    });
    assert!(tombstone["deletedAt"].is_string());
    assert_eq!(anas.event("message.deleted").await, expected);
    assert_eq!(bens.event("message.deleted").await, expected);
    // Cy joined after it was sent, and the owner isn't in the conversation.
    cys.assert_quiet(QUIET).await;
    owners.assert_quiet(QUIET).await;
    // Replayed, the same.
    server.caught_up().await;
    let mut replayed = server.connect_after(&ana, Some(&cursor)).await;
    assert_eq!(replayed.event("message.deleted").await, expected);
}
