//! Company announcements (Altair): owners and admins publish their own posts in the company
//! group as announcements, which stay pinned for everyone else until they acknowledge them (or
//! dismiss them); the author, owners and admins see who has and who hasn't; announcements end or
//! are un-published, and the post stays.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{StatusCode, header};
use common::accounts::{Call, TestApp};
use common::groups::{
    Person, answer, code, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const ANNOUNCEMENTS: &str = "/api/v1/announcements";
const PENDING: &str = "/api/v1/announcements/pending";

fn announcement_uri(announcement: &Value, rest: &str) -> String {
    format!("{ANNOUNCEMENTS}/{}{rest}", id_of(announcement))
}

fn publishing(by: &Person, post: &Value, title: &str) -> Call {
    by.post(ANNOUNCEMENTS)
        .json(json!({"postId": post["id"], "title": title}))
}

/// Publishes `post` as `by`, titled `title`, returning the announcement.
async fn publish(app: &TestApp, by: &Person, post: &Value, title: &str) -> Value {
    let (status, announcement) = answer(app.send(publishing(by, post, title)).await).await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "publishing {title:?}: {announcement}"
    );
    announcement
}

/// Writes `body` to the company group as `by` and publishes it, titled `title`.
async fn announce(app: &TestApp, by: &Person, title: &str) -> Value {
    let company = app.company_group(by).await;
    let post = app
        .write(by, &company, &format!("About {title}: details."))
        .await;
    publish(app, by, &post, title).await
}

/// The titles of `person`'s pending announcements, in order.
async fn pending(app: &TestApp, person: &Person) -> Vec<String> {
    let (status, list) = answer(app.send(person.get(PENDING)).await).await;
    assert_eq!(status, StatusCode::OK, "{list}");
    titles(&list["items"])
}

fn titles(items: &Value) -> Vec<String> {
    items
        .as_array()
        .expect("a list")
        .iter()
        .map(|item| item["title"].as_str().expect("a title").to_owned())
        .collect()
}

async fn acknowledge(app: &TestApp, by: &Person, announcement: &Value) -> (StatusCode, Value) {
    answer(
        app.send(by.post(&announcement_uri(announcement, "/acknowledge")))
            .await,
    )
    .await
}

async fn read(app: &TestApp, by: &Person, announcement: &Value) -> (StatusCode, Value) {
    answer(app.send(by.get(&announcement_uri(announcement, ""))).await).await
}

async fn end(app: &TestApp, by: &Person, announcement: &Value) -> (StatusCode, Value) {
    answer(
        app.send(by.post(&announcement_uri(announcement, "/end")))
            .await,
    )
    .await
}

async fn unpublish(app: &TestApp, by: &Person, announcement: &Value) -> (StatusCode, Value) {
    answer(
        app.send(by.delete(&announcement_uri(announcement, "")))
            .await,
    )
    .await
}

/// A page of who has acknowledged `announcement` (`status` `acknowledged`) or hasn't (`pending`).
async fn acknowledgements(
    app: &TestApp,
    by: &Person,
    announcement: &Value,
    query: &str,
) -> (StatusCode, Value) {
    answer(
        app.send(by.get(&announcement_uri(
            announcement,
            &format!("/acknowledgements?{query}"),
        )))
        .await,
    )
    .await
}

fn names(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("a list")
        .iter()
        .map(|entry| entry["user"]["displayName"].as_str().unwrap().to_owned())
        .collect()
}

/// The field a `validation_failed` answer names first.
fn field(problem: &Value) -> &str {
    problem["errors"][0]["field"].as_str().unwrap_or("none")
}

// Publishing.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_publish_their_own_company_group_posts(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    app.person("Mo Member", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write(
            &owner,
            &company,
            "Hello **everyone**,\n\nThe office is closed on Friday. See [the page](https://example.com).",
        )
        .await;

    let announcement = publish(&app, &owner, &post, "  Office closed on Friday  ").await;

    assert!(announcement["id"].is_string(), "{announcement}");
    assert!(announcement["publishedAt"].is_string(), "{announcement}");
    let mut fields = announcement.clone();
    for generated in ["id", "publishedAt"] {
        fields.as_object_mut().unwrap().remove(generated);
    }
    assert_eq!(
        fields,
        json!({
            "postId": post["id"],
            "group": {"id": company["id"], "name": "Everyone", "privacy": "open"},
            "author": {
                "id": owner.id, "displayName": "Olive Owner", "jobTitle": null, "department": null,
                "photo": null,
            },
            "title": "Office closed on Friday",
            "excerpt": "Hello everyone, The office is closed on Friday. See the page.",
            "requiresAcknowledgement": true,
            "endedAt": null,
            // Ada and Mo: the author isn't in the audience.
            "report": {"audience": 2, "acknowledged": 0},
            "viewer": {
                "acknowledgedAt": null,
                "canAcknowledge": false,
                "canEnd": true,
                "canUnpublish": true,
                "canSeeReport": true,
            },
        })
    );
    // Admins publish too, and can ask for no acknowledgement.
    let theirs = app.write(&admin, &company, "Cake in the kitchen.").await;
    let (status, dismissable) = answer(
        app.send(admin.post(ANNOUNCEMENTS).json(json!({
            "postId": theirs["id"], "title": "Cake", "requiresAcknowledgement": false,
        })))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{dismissable}");
    assert_eq!(dismissable["requiresAcknowledgement"], false);
    // The post itself is unchanged.
    let (status, same) = answer(app.send(owner.get(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(same["body"], post["body"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_do_not_publish_and_nobody_publishes_someone_elses_post(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let company = app.company_group(&owner).await;
    // Posting in the company group is for its admins, so the member's post is put there directly.
    let members_post = app.seed_posts(&member, &company, 1).await[0];
    let owners_post = app.write(&owner, &company, "The owner's words").await;
    let open = app.group(&owner, "Open", "open").await;
    let elsewhere = app.write(&owner, &open, "Not in the company group").await;
    let secret = app.group(&admin, "Secret", "secret").await;
    let hidden = app.write(&admin, &secret, "Hidden").await;
    let deleted = app.write(&owner, &company, "Deleted").await;
    app.send(owner.delete(&post_uri(&deleted, ""))).await;

    for (by, post, expected) in [
        (&member, json!({"id": members_post}), StatusCode::FORBIDDEN),
        (&admin, owners_post.clone(), StatusCode::FORBIDDEN),
        (&owner, elsewhere, StatusCode::FORBIDDEN),
        // The owner reads the secret group's post, but it isn't in the company group; a plain
        // member outside can't read it at all.
        (&owner, hidden.clone(), StatusCode::FORBIDDEN),
        (&member, hidden, StatusCode::NOT_FOUND),
        (&owner, deleted, StatusCode::NOT_FOUND),
        (&owner, json!({"id": Uuid::now_v7()}), StatusCode::NOT_FOUND),
    ] {
        let (status, problem) = code(app.send(publishing(by, &post, "Title")).await).await;
        assert_eq!(status, expected, "{post}: {problem}");
    }
    // Refusals come before what's wrong with the request.
    let (status, problem) = code(
        app.send(publishing(&member, &json!({"id": members_post}), ""))
            .await,
    )
    .await;
    assert_eq!(
        (status, problem),
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, problem) = code(app.send(publishing(&admin, &owners_post, "")).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert!(app.audit("announcement.published").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn publishing_checks_the_title_and_the_request(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Body").await;

    for (request, expected_field) in [
        (json!({"postId": post["id"], "title": ""}), "title"),
        (json!({"postId": post["id"], "title": " \t "}), "title"),
        (
            json!({"postId": post["id"], "title": "x".repeat(121)}),
            "title",
        ),
        (
            json!({"postId": post["id"], "title": "Two\nlines"}),
            "title",
        ),
        (
            json!({"postId": post["id"], "title": "Hidden\u{200B}space"}),
            "title",
        ),
        (json!({"postId": post["id"]}), "title"),
        (json!({"postId": "not-a-uuid", "title": "Title"}), "postId"),
        (json!({"title": "Title"}), "postId"),
        (
            json!({"postId": post["id"], "title": "Title", "requiresAcknowledgement": null}),
            "requiresAcknowledgement",
        ),
        (
            json!({"postId": post["id"], "title": "Title", "pinned": true}),
            "pinned",
        ),
    ] {
        let (status, problem) = answer(
            app.send(owner.post(ANNOUNCEMENTS).json(request.clone()))
                .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{request}: {problem}"
        );
        assert_eq!(problem["code"], "validation_failed", "{request}");
        assert_eq!(field(&problem), expected_field, "{request}: {problem}");
    }

    let longest = "é".repeat(120);
    let announcement = publish(&app, &owner, &post, &longest).await;
    assert_eq!(announcement["title"], longest);
    // Nobody but its author in the organisation: an empty audience.
    assert_eq!(
        announcement["report"],
        json!({"audience": 0, "acknowledged": 0})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_is_one_announcement_at_a_time_and_three_are_live_at_most(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let mut posts = Vec::new();
    for n in 1..=5 {
        posts.push(app.write(&owner, &company, &format!("Post {n}")).await);
    }

    let first = publish(&app, &owner, &posts[0], "First").await;
    let (status, problem) = code(app.send(publishing(&owner, &posts[0], "Again")).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::CONFLICT, json!("announcement_exists"))
    );
    let second = publish(&app, &owner, &posts[1], "Second").await;
    let third = publish(&app, &owner, &posts[2], "Third").await;
    let (status, problem) = code(app.send(publishing(&owner, &posts[3], "Fourth")).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::CONFLICT, json!("announcement_limit"))
    );

    // Ending one makes room, but its post stays an announcement.
    assert_eq!(end(&app, &owner, &first).await.0, StatusCode::OK);
    publish(&app, &owner, &posts[3], "Fourth").await;
    let (status, problem) = code(app.send(publishing(&owner, &posts[0], "Again")).await).await;
    assert_eq!(
        (status, problem),
        (StatusCode::CONFLICT, json!("announcement_exists"))
    );
    // So does deleting an announcement's post.
    app.send(owner.delete(&post_uri(&posts[1], ""))).await;
    assert_eq!(read(&app, &owner, &second).await.0, StatusCode::NOT_FOUND);
    publish(&app, &owner, &posts[4], "Fifth").await;
    // Un-publishing frees the post to be published again, as a new announcement.
    let member = app.person("Mo Member", "member").await;
    assert_eq!(acknowledge(&app, &member, &third).await.0, StatusCode::OK);
    assert_eq!(
        unpublish(&app, &owner, &third).await.0,
        StatusCode::NO_CONTENT
    );
    let again = publish(&app, &owner, &posts[2], "Third, again").await;
    assert_ne!(again["id"], third["id"]);
    assert_eq!(again["report"], json!({"audience": 1, "acknowledged": 0}));
    assert_eq!(
        pending(&app, &member).await,
        ["Third, again", "Fifth", "Fourth"]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn publishing_is_limited_to_10_an_hour(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let company = app.company_group(&owner).await;
    let posts = app.seed_posts(&owner, &company, 11).await;
    for (n, post) in posts[..10].iter().enumerate() {
        let announcement =
            publish(&app, &owner, &json!({"id": post}), &format!("Number {n}")).await;
        assert_eq!(
            unpublish(&app, &owner, &announcement).await.0,
            StatusCode::NO_CONTENT
        );
    }

    let response = app
        .send(publishing(
            &owner,
            &json!({"id": posts[10]}),
            "One too many",
        ))
        .await;

    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=3600).contains(&retry_after), "{retry_after}");
    // It's per person.
    announce(&app, &admin, "From Ada").await;
}

// Audit.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn publishing_ending_and_unpublishing_are_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let announcement = announce(&app, &owner, "Audited").await;
    let id = id_of(&announcement);
    acknowledge(&app, &member, &announcement).await;

    assert_eq!(end(&app, &admin, &announcement).await.0, StatusCode::OK);
    // Ending again changes nothing, and isn't logged.
    assert_eq!(end(&app, &admin, &announcement).await.0, StatusCode::OK);
    assert_eq!(
        unpublish(&app, &owner, &announcement).await.0,
        StatusCode::NO_CONTENT
    );

    let published = app.audit("announcement.published").await;
    assert_eq!(published.len(), 1);
    assert_eq!(published[0].actor_user_id, Some(owner.id));
    assert_eq!(published[0].target_type, "announcement");
    assert_eq!(published[0].target_id, Some(id));
    assert_eq!(
        published[0].details,
        json!({"postId": announcement["postId"], "title": "Audited", "requiresAcknowledgement": true})
    );
    let ended = app.audit("announcement.ended").await;
    assert_eq!(ended.len(), 1);
    assert_eq!(ended[0].actor_user_id, Some(admin.id));
    assert_eq!(
        (ended[0].target_type.as_str(), ended[0].target_id),
        ("announcement", Some(id))
    );
    assert_eq!(
        ended[0].details,
        json!({
            "postId": announcement["postId"], "reason": "ended", "audience": 2, "acknowledged": 1,
        })
    );
    let unpublished = app.audit("announcement.unpublished").await;
    assert_eq!(unpublished.len(), 1);
    assert_eq!(unpublished[0].actor_user_id, Some(owner.id));
    assert_eq!(
        (
            unpublished[0].target_type.as_str(),
            unpublished[0].target_id
        ),
        ("announcement", Some(id))
    );
    assert_eq!(
        unpublished[0].details,
        json!({
            "postId": announcement["postId"], "title": "Audited",
            "audience": 2, "acknowledged": 1, "wasLive": false,
        })
    );
    assert_eq!(
        unpublished[0].ip.as_deref(),
        Some(common::accounts::CLIENT_IP)
    );
}

// Pinned until acknowledged.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_has_their_own_pending_announcements_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let company = app.company_group(&owner).await;
    let policy = announce(&app, &owner, "New policy").await;
    let cake = app.write(&admin, &company, "Cake in the kitchen.").await;
    let (_, cake) = answer(
        app.send(admin.post(ANNOUNCEMENTS).json(json!({
            "postId": cake["id"], "title": "Cake", "requiresAcknowledgement": false,
        })))
        .await,
    )
    .await;

    assert_eq!(pending(&app, &member).await, ["Cake", "New policy"]);
    // Nobody has their own announcements pinned.
    assert_eq!(pending(&app, &owner).await, ["Cake"]);
    assert_eq!(pending(&app, &admin).await, ["New policy"]);
    let (_, list) = answer(app.send(member.get(PENDING)).await).await;
    assert_eq!(list["viewerCanPublish"], false);
    let item = &list["items"][1];
    assert_eq!(item["id"], policy["id"]);
    assert_eq!(item["report"], Value::Null);
    assert_eq!(
        item["viewer"],
        json!({
            "acknowledgedAt": null, "canAcknowledge": true, "canEnd": false,
            "canUnpublish": false, "canSeeReport": false,
        })
    );
    // The banners don't show reports, so the pending list (polled every minute) leaves them out;
    // the announcement itself has it.
    let (_, list) = answer(app.send(admin.get(PENDING)).await).await;
    assert_eq!(list["viewerCanPublish"], true);
    assert_eq!(list["items"][0]["report"], Value::Null);
    assert_eq!(list["items"][0]["viewer"]["canSeeReport"], true);
    let (_, seen) = read(&app, &admin, &policy).await;
    assert_eq!(seen["report"], json!({"audience": 2, "acknowledged": 0}));

    // Acknowledging unpins it for that person only; dismissing does the same.
    assert_eq!(acknowledge(&app, &member, &policy).await.0, StatusCode::OK);
    assert_eq!(pending(&app, &member).await, ["Cake"]);
    assert_eq!(pending(&app, &admin).await, ["New policy"]);
    assert_eq!(acknowledge(&app, &member, &cake).await.0, StatusCode::OK);
    assert!(pending(&app, &member).await.is_empty());
    // Someone who joins later has the live announcements pinned too.
    let newcomer = app.person("Nia Newcomer", "member").await;
    assert_eq!(pending(&app, &newcomer).await, ["Cake", "New policy"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn ended_unpublished_and_deleted_announcements_are_pinned_for_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    let ended = announce(&app, &owner, "Ended").await;
    let unpublished = announce(&app, &owner, "Un-published").await;
    let deleted = announce(&app, &owner, "Deleted").await;
    assert_eq!(pending(&app, &member).await.len(), 3);

    let (status, after) = end(&app, &owner, &ended).await;
    assert_eq!(status, StatusCode::OK, "{after}");
    unpublish(&app, &owner, &unpublished).await;
    let deleted_post = json!({"id": deleted["postId"]});
    app.send(owner.delete(&post_uri(&deleted_post, ""))).await;

    assert!(pending(&app, &member).await.is_empty());
    assert!(after["endedAt"].is_string(), "{after}");
    let (status, seen) = read(&app, &member, &ended).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen["endedAt"], after["endedAt"]);
    assert_eq!(seen["viewer"]["canAcknowledge"], false);
    let (status, seen) = read(&app, &owner, &ended).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen["viewer"]["canEnd"], false);
    assert_eq!(seen["viewer"]["canUnpublish"], true);
    for gone in [&unpublished, &deleted] {
        assert_eq!(
            read(&app, &member, gone).await.0,
            StatusCode::NOT_FOUND,
            "{gone}"
        );
        assert_eq!(
            acknowledge(&app, &member, gone).await.0,
            StatusCode::NOT_FOUND,
            "{gone}"
        );
        assert_eq!(
            end(&app, &owner, gone).await.0,
            StatusCode::NOT_FOUND,
            "{gone}"
        );
        assert_eq!(
            unpublish(&app, &owner, gone).await.0,
            StatusCode::NOT_FOUND,
            "{gone}"
        );
        assert_eq!(
            acknowledgements(&app, &owner, gone, "status=pending")
                .await
                .0,
            StatusCode::NOT_FOUND,
            "{gone}"
        );
    }
    // The posts of ended and un-published announcements stay.
    for announcement in [&ended, &unpublished] {
        let post = json!({"id": announcement["postId"]});
        assert_eq!(
            app.send(member.get(&post_uri(&post, ""))).await.status(),
            StatusCode::OK
        );
    }
}

// Acknowledging.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn acknowledging_is_idempotent_and_records_who_and_when(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    app.person("Bo Member", "member").await;
    let announcement = announce(&app, &owner, "Read me").await;

    let (status, first) = acknowledge(&app, &member, &announcement).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let acknowledged_at = first["viewer"]["acknowledgedAt"].clone();
    assert!(acknowledged_at.is_string(), "{first}");
    assert_eq!(first["id"], announcement["id"]);
    let (status, again) = acknowledge(&app, &member, &announcement).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["viewer"]["acknowledgedAt"], acknowledged_at);

    let rows: Vec<(Uuid, time::OffsetDateTime)> = sqlx::query_as(
        "select user_id, acknowledged_at from announcement_acknowledgements \
         where announcement_id = $1",
    )
    .bind(id_of(&announcement))
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, member.id);
    assert_eq!(
        json!(
            rows[0]
                .1
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap()
        ),
        acknowledged_at
    );
    let (_, seen) = read(&app, &owner, &announcement).await;
    assert_eq!(seen["report"], json!({"audience": 2, "acknowledged": 1}));
    let (_, seen) = read(&app, &member, &announcement).await;
    assert_eq!(seen["viewer"]["acknowledgedAt"], acknowledged_at);

    // Not the author's own; not unknown ones.
    let (status, problem) = acknowledge(&app, &owner, &announcement).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden"))
    );
    let unknown = json!({"id": Uuid::now_v7()});
    assert_eq!(
        acknowledge(&app, &member, &unknown).await.0,
        StatusCode::NOT_FOUND
    );
    let (status, _) = answer(
        app.send(member.post(&format!("{ANNOUNCEMENTS}/not-an-id/acknowledge")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // An ended announcement takes no more acknowledgements, not even repeats.
    end(&app, &owner, &announcement).await;
    let (status, problem) = acknowledge(&app, &member, &announcement).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("announcement_ended"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn acknowledging_shares_the_limit_of_reactions_and_votes(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    let other = app.person("Bo Member", "member").await;
    let announcement = announce(&app, &owner, "Read me").await;
    for n in 0..120 {
        assert_eq!(
            acknowledge(&app, &member, &announcement).await.0,
            StatusCode::OK,
            "{n}"
        );
    }

    let response = app
        .send(member.post(&announcement_uri(&announcement, "/acknowledge")))
        .await;

    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(response.headers().contains_key(header::RETRY_AFTER));
    assert_eq!(
        acknowledge(&app, &other, &announcement).await.0,
        StatusCode::OK
    );
}

// Tracking.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_are_for_the_author_owners_and_admins(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let announcement = announce(&app, &admin, "Ada's news").await;

    let (_, seen) = read(&app, &member, &announcement).await;
    assert_eq!(seen["report"], Value::Null);
    assert_eq!(seen["viewer"]["canSeeReport"], false);
    let (status, problem) =
        acknowledgements(&app, &member, &announcement, "status=acknowledged").await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden"))
    );
    for by in [&owner, &admin] {
        let (_, seen) = read(&app, by, &announcement).await;
        assert!(seen["report"].is_object(), "{seen}");
        for status in ["acknowledged", "pending"] {
            let query = format!("status={status}");
            assert_eq!(
                acknowledgements(&app, by, &announcement, &query).await.0,
                StatusCode::OK
            );
        }
    }

    // An author who is no longer an admin still sees the report, but can't end or un-publish.
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(admin.id)
        .execute(&app.db)
        .await
        .unwrap();
    let (_, seen) = read(&app, &admin, &announcement).await;
    assert_eq!(seen["report"], json!({"audience": 2, "acknowledged": 0}));
    assert_eq!(
        seen["viewer"],
        json!({
            "acknowledgedAt": null, "canAcknowledge": false, "canEnd": false,
            "canUnpublish": false, "canSeeReport": true,
        })
    );
    assert_eq!(
        acknowledgements(&app, &admin, &announcement, "status=pending")
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        end(&app, &admin, &announcement).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        unpublish(&app, &admin, &announcement).await.0,
        StatusCode::FORBIDDEN
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_count_the_audience_without_the_author_or_deactivated_people(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    app.person("Ada Admin", "admin").await;
    let cy = app.person("Cy Member", "member").await;
    let di = app.person("Di Member", "member").await;
    app.person("Bo Member", "member").await;
    let announcement = announce(&app, &owner, "Counted").await;
    acknowledge(&app, &cy, &announcement).await;
    acknowledge(&app, &di, &announcement).await;
    let (_, seen) = read(&app, &owner, &announcement).await;
    assert_eq!(seen["report"], json!({"audience": 4, "acknowledged": 2}));

    app.deactivate(&di).await;

    let (_, seen) = read(&app, &owner, &announcement).await;
    assert_eq!(seen["report"], json!({"audience": 3, "acknowledged": 1}));
    let (_, done) = acknowledgements(&app, &owner, &announcement, "status=acknowledged").await;
    assert_eq!(names(&done), ["Cy Member"]);
    assert_eq!(done["total"], 1);
    assert!(done["items"][0]["acknowledgedAt"].is_string(), "{done}");
    let (_, waiting) = acknowledgements(&app, &owner, &announcement, "status=pending").await;
    assert_eq!(names(&waiting), ["Ada Admin", "Bo Member"]);
    assert_eq!(waiting["total"], 2);
    assert_eq!(waiting["items"][0]["acknowledgedAt"], Value::Null);
    // Di's acknowledgement is kept.
    let kept: i64 =
        sqlx::query_scalar("select count(*) from announcement_acknowledgements where user_id = $1")
            .bind(di.id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(kept, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn acknowledgement_lists_paginate_with_totals(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mut people = Vec::new();
    for name in ["P1", "P2", "P3", "P4", "P5"] {
        people.push(app.person(&format!("{name} Person"), "member").await);
    }
    let announcement = announce(&app, &owner, "Paged").await;
    for n in [4, 0, 2] {
        acknowledge(&app, &people[n], &announcement).await;
    }

    let (status, first) =
        acknowledgements(&app, &owner, &announcement, "status=acknowledged&limit=2").await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(names(&first), ["P3 Person", "P1 Person"]);
    assert_eq!(first["total"], 3);
    let cursor = first["nextCursor"].as_str().expect("a cursor").to_owned();
    let (_, second) = acknowledgements(
        &app,
        &owner,
        &announcement,
        &format!("status=acknowledged&limit=2&cursor={cursor}"),
    )
    .await;
    assert_eq!(names(&second), ["P5 Person"]);
    assert_eq!(second["nextCursor"], Value::Null);
    assert_eq!(second["total"], 3);

    let (_, first) = acknowledgements(&app, &owner, &announcement, "status=pending&limit=1").await;
    assert_eq!(names(&first), ["P2 Person"]);
    assert_eq!(first["total"], 2);
    let pending_cursor = first["nextCursor"].as_str().expect("a cursor").to_owned();
    let (_, second) = acknowledgements(
        &app,
        &owner,
        &announcement,
        &format!("status=pending&limit=1&cursor={pending_cursor}"),
    )
    .await;
    assert_eq!(names(&second), ["P4 Person"]);
    assert_eq!(second["nextCursor"], Value::Null);

    for (query, expected_field) in [
        (String::new(), "status"),
        ("status=maybe".to_owned(), "status"),
        ("status=pending&limit=0".to_owned(), "limit"),
        ("status=pending&limit=51".to_owned(), "limit"),
        ("status=pending&cursor=nonsense".to_owned(), "cursor"),
        // Each list's cursors fit only that list.
        (format!("status=pending&cursor={cursor}"), "cursor"),
        (
            format!("status=acknowledged&cursor={pending_cursor}"),
            "cursor",
        ),
    ] {
        let (status, problem) = acknowledgements(&app, &owner, &announcement, &query).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{query}: {problem}"
        );
        assert_eq!(field(&problem), expected_field, "{query}: {problem}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_audience_is_whoever_it_is_pinned_for_and_stops_growing_when_it_ends(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    app.person("Bo Member", "member").await;
    let ending = announce(&app, &owner, "Ending").await;
    let live = announce(&app, &owner, "Live").await;
    acknowledge(&app, &member, &ending).await;
    end(&app, &owner, &ending).await;

    app.person("Nia Newcomer", "member").await;

    let (_, seen) = read(&app, &owner, &ending).await;
    assert_eq!(seen["report"], json!({"audience": 2, "acknowledged": 1}));
    let (_, waiting) = acknowledgements(&app, &owner, &ending, "status=pending").await;
    assert_eq!(names(&waiting), ["Bo Member"]);
    // While live, newcomers join the audience.
    let (_, seen) = read(&app, &owner, &live).await;
    assert_eq!(seen["report"], json!({"audience": 3, "acknowledged": 0}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sample_people_are_not_in_the_audience(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    app.person("Mo Member", "member").await;
    // Sample data's made-up people are members of the company group, but can't sign in.
    let sample = app.person("Sam Sample", "member").await;
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(sample.id)
        .execute(&app.db)
        .await
        .unwrap();
    let announcement = announce(&app, &owner, "Real people only").await;

    let (_, seen) = read(&app, &owner, &announcement).await;
    assert_eq!(seen["report"], json!({"audience": 1, "acknowledged": 0}));
    let (_, waiting) = acknowledgements(&app, &owner, &announcement, "status=pending").await;
    assert_eq!(names(&waiting), ["Mo Member"]);
    assert_eq!(waiting["total"], 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_a_live_announcements_post_ends_it_on_the_record(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let announcement = announce(&app, &admin, "Vanishing").await;
    acknowledge(&app, &member, &announcement).await;
    // An author who is no longer an admin can't end it, but can still delete their own post.
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(admin.id)
        .execute(&app.db)
        .await
        .unwrap();
    let post = json!({"id": announcement["postId"]});

    let response = app.send(admin.delete(&post_uri(&post, ""))).await;

    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let ended = app.audit("announcement.ended").await;
    assert_eq!(ended.len(), 1);
    assert_eq!(ended[0].actor_user_id, Some(admin.id));
    assert_eq!(
        (ended[0].target_type.as_str(), ended[0].target_id),
        ("announcement", Some(id_of(&announcement)))
    );
    assert_eq!(
        ended[0].details,
        json!({
            "postId": announcement["postId"], "reason": "post_deleted",
            "audience": 2, "acknowledged": 1,
        })
    );
    let (ended_at, ended_by): (Option<time::OffsetDateTime>, Option<Uuid>) =
        sqlx::query_as("select ended_at, ended_by from announcements where id = $1")
            .bind(id_of(&announcement))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(ended_at.is_some());
    assert_eq!(ended_by, Some(admin.id));
    assert!(pending(&app, &owner).await.is_empty());
    assert_eq!(
        read(&app, &owner, &announcement).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_the_post_of_an_ended_or_unpublished_announcement_logs_no_second_end(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let ended = announce(&app, &owner, "Ended").await;
    let unpublished = announce(&app, &owner, "Un-published").await;
    end(&app, &owner, &ended).await;
    unpublish(&app, &owner, &unpublished).await;

    // The company group's admins delete others' posts too (audited as `post.removed`).
    for announcement in [&ended, &unpublished] {
        let post = json!({"id": announcement["postId"]});
        let response = app.send(admin.delete(&post_uri(&post, ""))).await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT, "{announcement}");
    }

    assert_eq!(app.audit("announcement.ended").await.len(), 1);
    assert_eq!(app.audit("post.removed").await.len(), 2);
}

// Visibility.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn announcements_follow_the_visibility_of_their_posts(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let insider = app.person("Ina Insider", "member").await;
    let outsider = app.person("Otto Outsider", "member").await;
    let admin = app.person("Ada Admin", "admin").await;
    // Only the company group's posts can be published, so an announcement elsewhere (which the
    // rules still cover) is made directly.
    let secret = app.group(&insider, "Secret", "secret").await;
    let post = app.write(&insider, &secret, "Between us").await;
    let id = Uuid::now_v7();
    sqlx::query("insert into announcements (id, post_id, title) values ($1, $2, 'Hidden')")
        .bind(id)
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();
    let hidden = json!({"id": id});
    app.make_member(&secret, &owner, "member").await;

    assert_eq!(pending(&app, &owner).await, ["Hidden"]);
    let (status, seen) = read(&app, &owner, &hidden).await;
    assert_eq!(status, StatusCode::OK, "{seen}");
    // The organisation's admins read every group's posts, so its announcements too.
    assert_eq!(pending(&app, &admin).await, ["Hidden"]);
    assert_eq!(read(&app, &admin, &hidden).await.0, StatusCode::OK);
    assert_eq!(
        acknowledgements(&app, &admin, &hidden, "status=pending")
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(acknowledge(&app, &admin, &hidden).await.0, StatusCode::OK);
    {
        let (by, expected) = (&outsider, StatusCode::NOT_FOUND);
        assert!(pending(&app, by).await.is_empty());
        assert_eq!(read(&app, by, &hidden).await.0, expected);
        assert_eq!(acknowledge(&app, by, &hidden).await.0, expected);
        assert_eq!(end(&app, by, &hidden).await.0, expected);
        assert_eq!(unpublish(&app, by, &hidden).await.0, expected);
        assert_eq!(
            acknowledgements(&app, by, &hidden, "status=pending")
                .await
                .0,
            expected
        );
        let (_, list) = answer(app.send(by.get(ANNOUNCEMENTS)).await).await;
        assert!(titles(&list["items"]).is_empty(), "{list}");
    }
    assert_eq!(acknowledge(&app, &owner, &hidden).await.0, StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_announcement_endpoint_needs_a_session(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let announcement = announce(&app, &owner, "Signed in only").await;

    for call in [
        Call::get(ANNOUNCEMENTS),
        Call::post(ANNOUNCEMENTS).json(json!({"postId": announcement["postId"], "title": "T"})),
        Call::get(PENDING),
        Call::get(&announcement_uri(&announcement, "")),
        Call::post(&announcement_uri(&announcement, "/acknowledge")),
        Call::post(&announcement_uri(&announcement, "/end")),
        Call::delete(&announcement_uri(&announcement, "")),
        Call::get(&announcement_uri(
            &announcement,
            "/acknowledgements?status=pending",
        )),
    ] {
        let (status, problem) = code(app.send(call).await).await;
        assert_eq!(
            (status, problem),
            (StatusCode::UNAUTHORIZED, json!("unauthorized"))
        );
    }
}

// Ending and un-publishing.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_end_and_unpublish_any_announcement(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let owners = announce(&app, &owner, "Owner's").await;
    let admins = announce(&app, &admin, "Admin's").await;
    acknowledge(&app, &member, &owners).await;

    let (status, problem) = end(&app, &member, &owners).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden"))
    );
    let (status, problem) = unpublish(&app, &member, &owners).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::FORBIDDEN, &json!("forbidden"))
    );

    let (status, ended) = end(&app, &admin, &owners).await;
    assert_eq!(status, StatusCode::OK, "{ended}");
    assert!(ended["endedAt"].is_string());
    assert_eq!(ended["report"], json!({"audience": 2, "acknowledged": 1}));
    let (status, again) = end(&app, &owner, &owners).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["endedAt"], ended["endedAt"]);
    let (status, _) = unpublish(&app, &owner, &admins).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        unpublish(&app, &owner, &admins).await.0,
        StatusCode::NOT_FOUND
    );

    // Ended announcements stay listed with their report; un-published ones don't.
    let (_, list) = answer(app.send(owner.get(ANNOUNCEMENTS)).await).await;
    assert_eq!(titles(&list["items"]), ["Owner's"]);
    assert_eq!(
        list["items"][0]["report"],
        json!({"audience": 2, "acknowledged": 1})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_list_holds_live_and_ended_announcements_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    announce(&app, &owner, "A").await;
    let b = announce(&app, &owner, "B").await;
    let c = announce(&app, &owner, "C").await;
    end(&app, &owner, &b).await;
    unpublish(&app, &owner, &c).await;
    announce(&app, &owner, "D").await;

    let (status, first) = answer(
        app.send(member.get(&format!("{ANNOUNCEMENTS}?limit=2")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(titles(&first["items"]), ["D", "B"]);
    assert_eq!(first["viewerCanPublish"], false);
    let cursor = first["nextCursor"].as_str().expect("a cursor");
    let (_, second) = answer(
        app.send(member.get(&format!("{ANNOUNCEMENTS}?limit=2&cursor={cursor}")))
            .await,
    )
    .await;
    assert_eq!(titles(&second["items"]), ["A"]);
    assert_eq!(second["nextCursor"], Value::Null);
    let (_, list) = answer(app.send(owner.get(ANNOUNCEMENTS)).await).await;
    assert_eq!(list["viewerCanPublish"], true);
    for bad in ["limit=0", "cursor=nonsense"] {
        let (status, _) = answer(
            app.send(member.get(&format!("{ANNOUNCEMENTS}?{bad}")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
}

// Concurrency.

/// Holds the announcement's row in a transaction of the test's own: `for share`, as an
/// acknowledgement on its way does, or ended, as an end on its way does.
async fn hold_announcement(
    app: &TestApp,
    announcement: &Value,
    sql: &'static str,
) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut held = app.db.begin().await.unwrap();
    sqlx::query(sql)
        .bind(id_of(announcement))
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_end_waits_for_acknowledgements_on_their_way(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    let announcement = announce(&app, &owner, "Racing").await;
    let mut held = hold_announcement(
        &app,
        &announcement,
        "select 1 from announcements where id = $1 for share",
    )
    .await;

    let ending = send_in_background(&app, owner.post(&announcement_uri(&announcement, "/end")));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query(
        "insert into announcement_acknowledgements (announcement_id, user_id) values ($1, $2)",
    )
    .bind(id_of(&announcement))
    .bind(member.id)
    .execute(&mut *held)
    .await
    .unwrap();
    held.commit().await.unwrap();

    let (status, ended) = ending.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{ended}");
    assert_eq!(ended["report"], json!({"audience": 1, "acknowledged": 1}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_acknowledgement_after_an_end_on_its_way_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    let announcement = announce(&app, &owner, "Racing").await;
    let held = hold_announcement(
        &app,
        &announcement,
        "update announcements set ended_at = now(), \
                ended_by = (select author_id from posts where id = announcements.post_id) \
         where id = $1",
    )
    .await;

    let acknowledging = send_in_background(
        &app,
        member.post(&announcement_uri(&announcement, "/acknowledge")),
    );
    until_waiting_for_locks(&app, 1).await;
    held.commit().await.unwrap();

    let (status, problem) = acknowledging.await.unwrap();
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("announcement_ended"))
    );
    let rows: i64 = sqlx::query_scalar("select count(*) from announcement_acknowledgements")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(rows, 0);
}
