//! Secret groups don't leak: to anyone who isn't a member, organisation owners and admins
//! included, every endpoint that touches one answers exactly as for a group that doesn't exist,
//! and lists, feeds and hashtag counts leave it out.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::groups::{Person, answer, group_uri, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// A secret group with a post (pinned, with a hashtag) and a pending join request from
/// `asker`. Going secret cancels pending requests and nobody can ask to join a secret group,
/// so the request is put in directly: probes of it then meet a request that could be decided,
/// and only the group being secret can turn them away.
async fn secret_group(app: &TestApp, admin: &Person, asker: &Person) -> (Value, Value, String) {
    let group = app.group(admin, "Skunkworks", "closed").await;
    let post = app.write(admin, &group, "Plans for #skunkworks").await;
    let (status, secret) = answer(
        app.send(admin.patch(&group_uri(&group, ""), json!({"privacy": "secret"})))
            .await,
    )
    .await;
    assert_eq!(
        (status, &secret["privacy"]),
        (StatusCode::OK, &json!("secret"))
    );
    app.send(admin.post(&post_uri(&post, "/pin"))).await;
    let request: Uuid = sqlx::query_scalar(
        "insert into group_join_requests (group_id, user_id) values ($1::uuid, $2) returning id",
    )
    .bind(secret["id"].as_str().unwrap())
    .bind(asker.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    (secret, post, request.to_string())
}

/// Every request that names the group, one of its posts or its join request, labelled.
fn calls_touching(
    outsider: &Person,
    group: &Value,
    post: &Value,
    request: &str,
    member: Uuid,
) -> Vec<(String, Call)> {
    let approve = format!("/join-requests/{request}/approve");
    let decline = format!("/join-requests/{request}/decline");
    let member_uri = format!("/members/{member}");
    let own_uri = format!("/members/{}", outsider.id);
    let group_calls = [
        ("GET", "", outsider.get(&group_uri(group, ""))),
        (
            "PATCH",
            "",
            outsider.patch(&group_uri(group, ""), json!({"name": "Mine now"})),
        ),
        (
            "POST",
            "/archive",
            outsider.post(&group_uri(group, "/archive")),
        ),
        (
            "POST",
            "/unarchive",
            outsider.post(&group_uri(group, "/unarchive")),
        ),
        ("POST", "/join", outsider.post(&group_uri(group, "/join"))),
        (
            "DELETE",
            "/join-request",
            outsider.delete(&group_uri(group, "/join-request")),
        ),
        (
            "GET",
            "/join-requests",
            outsider.get(&group_uri(group, "/join-requests")),
        ),
        ("POST", &approve, outsider.post(&group_uri(group, &approve))),
        ("POST", &decline, outsider.post(&group_uri(group, &decline))),
        (
            "GET",
            "/members",
            outsider.get(&group_uri(group, "/members")),
        ),
        (
            "POST",
            "/members",
            outsider
                .post(&group_uri(group, "/members"))
                .json(json!({"userIds": [outsider.id]})),
        ),
        (
            "PATCH",
            &member_uri,
            outsider.patch(&group_uri(group, &member_uri), json!({"role": "member"})),
        ),
        (
            "DELETE",
            &member_uri,
            outsider.delete(&group_uri(group, &member_uri)),
        ),
        (
            "DELETE",
            &own_uri,
            outsider.delete(&group_uri(group, &own_uri)),
        ),
        ("GET", "/posts", outsider.get(&group_uri(group, "/posts"))),
        (
            "POST",
            "/posts",
            outsider
                .post(&group_uri(group, "/posts"))
                .json(json!({"body": "Let me in"})),
        ),
    ]
    .into_iter()
    .map(|(method, rest, call)| (format!("{method} /groups/{{id}}{rest}"), call));
    let post_calls = [
        ("GET", "", outsider.get(&post_uri(post, ""))),
        (
            "PATCH",
            "",
            outsider.patch(&post_uri(post, ""), json!({"body": "Edited"})),
        ),
        ("DELETE", "", outsider.delete(&post_uri(post, ""))),
        ("POST", "/pin", outsider.post(&post_uri(post, "/pin"))),
        ("DELETE", "/pin", outsider.delete(&post_uri(post, "/pin"))),
    ]
    .into_iter()
    .map(|(method, rest, call)| (format!("{method} /posts/{{id}}{rest}"), call));
    let seen = (
        "POST /feed/seen".to_owned(),
        outsider
            .post("/api/v1/feed/seen")
            .json(json!({"postId": post["id"]})),
    );
    group_calls.chain(post_calls).chain([seen]).collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_endpoint_answers_404_to_non_members(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let org_admin = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada", "member").await;
    let asker = app.person("Asa", "member").await;
    let colleague = app.person("Grace", "member").await;
    let (group, post, request) = secret_group(&app, &ada, &asker).await;
    app.make_member(&group, &colleague, "member").await;
    let not_found = answer(
        app.send(owner.get(&format!("/api/v1/groups/{}", Uuid::now_v7())))
            .await,
    )
    .await;
    assert_eq!(not_found.0, StatusCode::NOT_FOUND);

    for outsider in [&owner, &org_admin, &asker] {
        for (label, call) in calls_touching(outsider, &group, &post, &request, colleague.id) {
            let (status, problem) = answer(app.send(call).await).await;
            assert_eq!((status, &problem), (not_found.0, &not_found.1), "{label}");
        }
    }
    // Nothing changed behind the 404s.
    let (status, seen_by_member) = answer(app.send(ada.get(&group_uri(&group, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen_by_member["name"], "Skunkworks");
    assert_eq!(seen_by_member["memberCount"], 2);
    assert_eq!(seen_by_member["archivedAt"], Value::Null);
    let (_, posts) = answer(app.send(colleague.get(&group_uri(&group, "/posts"))).await).await;
    assert_eq!(posts["pinned"][0]["body"], "Plans for #skunkworks");
    let status: String =
        sqlx::query_scalar("select status from group_join_requests where id = $1::uuid")
            .bind(&request)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(status, "pending", "no outsider approved or declined it");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn lists_feeds_and_hashtags_leave_secret_groups_out(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let asker = app.person("Asa", "member").await;
    let (group, _post, _request) = secret_group(&app, &ada, &asker).await;
    let open = app.group(&ada, "Open", "open").await;
    app.write(&ada, &open, "Open #skunkworks").await;

    for outsider in [&owner, &asker] {
        let (_, discover) = answer(
            app.send(outsider.get("/api/v1/groups?scope=discover"))
                .await,
        )
        .await;
        let names: Vec<&str> = discover["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|group| group["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Open"]);
        let (_, searched) = answer(
            app.send(outsider.get("/api/v1/groups?scope=discover&q=skunk"))
                .await,
        )
        .await;
        assert_eq!(searched["items"], json!([]));
        let (_, feed) = answer(app.send(outsider.get("/api/v1/feed")).await).await;
        assert!(
            feed["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|post| post["group"]["id"] != group["id"]),
            "{feed}"
        );
        let (_, tagged) = answer(
            app.send(outsider.get("/api/v1/hashtags/skunkworks/posts"))
                .await,
        )
        .await;
        let bodies: Vec<&str> = tagged["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|post| post["body"].as_str().unwrap())
            .collect();
        assert_eq!(bodies, ["Open #skunkworks"]);
        let (_, counts) = answer(app.send(outsider.get("/api/v1/hashtags?q=skunk")).await).await;
        assert_eq!(
            counts["items"],
            json!([{"tag": "skunkworks", "postCount": 1}])
        );
    }
    let (_, counts) = answer(app.send(ada.get("/api/v1/hashtags?q=skunk")).await).await;
    assert_eq!(
        counts["items"],
        json!([{"tag": "skunkworks", "postCount": 2}])
    );
    let (_, mine) = answer(app.send(ada.get("/api/v1/groups?scope=mine")).await).await;
    assert!(
        mine["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == group["id"])
    );
}
