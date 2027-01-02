//! Rate limits on the writes and searches that had none before Hadar: group settings and
//! membership, comment edits, deletions, pins, closing polls, ending and unpublishing
//! announcements, profiles and preferences, marking the feed seen, directory searches, filters
//! and facets, and the public invite preview. Each test uses up a limit, then shows the endpoint refusing with
//! `429 rate_limited` and changing nothing.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::StatusCode;
use beacon_server::auth::rate_limit::{self, Limit};
use common::accounts::{CLIENT_IP, Call, TestApp};
use common::engagement::comment_uri;
use common::groups::{Person, answer, code, group_uri, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;

/// Uses up `limit` for `key`, as that many requests would have.
fn use_up(app: &TestApp, limit: Limit, key: String) {
    let attempt = [(limit, key)];
    while app.state.rate_limiter().check(&attempt).is_ok() {}
}

fn use_up_for(app: &TestApp, limit: Limit, person: &Person) {
    use_up(app, limit, rate_limit::user_key(person.id));
}

async fn assert_limited(app: &TestApp, what: &str, call: Call) {
    assert_eq!(
        code(app.send(call).await).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited")),
        "{what}"
    );
}

async fn is_member(app: &TestApp, group: &Value, person: &Person) -> bool {
    sqlx::query_scalar(
        "select exists (select 1 from group_members where group_id = $1 and user_id = $2)",
    )
    .bind(id_of(group))
    .bind(person.id)
    .fetch_one(&app.db)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn joining_and_leaving_groups_are_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let open = app.group(&owner, "Open", "open").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let left = app.group(&owner, "Left", "open").await;
    app.make_member(&left, &mo, "member").await;
    // A request from before the limit ran out, to cancel.
    let asked = app.group(&owner, "Asked", "closed").await;
    let (status, body) = answer(app.send(mo.post(&group_uri(&asked, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    use_up_for(&app, Limit::Membership, &mo);

    assert_limited(&app, "joining", mo.post(&group_uri(&open, "/join"))).await;
    assert_limited(
        &app,
        "asking to join",
        mo.post(&group_uri(&closed, "/join")),
    )
    .await;
    assert_limited(
        &app,
        "cancelling a request",
        mo.delete(&group_uri(&asked, "/join-request")),
    )
    .await;
    assert_limited(
        &app,
        "leaving",
        mo.delete(&group_uri(&left, &format!("/members/{}", mo.id))),
    )
    .await;
    assert!(!is_member(&app, &open, &mo).await);
    assert!(is_member(&app, &left, &mo).await);
    // Cancelling writes before it counts (only a pending request counts): refused, it rolls back.
    let statuses: Vec<String> = sqlx::query_scalar(
        "select status from group_join_requests where group_id = $1 and user_id = $2",
    )
    .bind(id_of(&asked))
    .bind(mo.id)
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(statuses, ["pending"]);
    let asked_closed: i64 = sqlx::query_scalar(
        "select count(*) from group_join_requests where group_id = $1 and user_id = $2",
    )
    .bind(id_of(&closed))
    .bind(mo.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(asked_closed, 0, "asking to join wrote nothing");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn managing_members_is_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let kim = app.person("Kim Member", "member").await;
    let group = app.group(&owner, "Design", "closed").await;
    app.make_member(&group, &mo, "member").await;
    let (status, body) = answer(app.send(kim.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let request = &body["request"]["id"];
    let other = app.group(&owner, "Research", "closed").await;

    use_up_for(&app, Limit::Membership, &owner);

    assert_limited(
        &app,
        "adding people",
        owner
            .post(&group_uri(&other, "/members"))
            .json(json!({"userIds": [mo.id]})),
    )
    .await;
    assert_limited(
        &app,
        "changing a member's role",
        owner.patch(
            &group_uri(&group, &format!("/members/{}", mo.id)),
            json!({"role": "moderator"}),
        ),
    )
    .await;
    assert_limited(
        &app,
        "removing a member",
        owner.delete(&group_uri(&group, &format!("/members/{}", mo.id))),
    )
    .await;
    for decision in ["approve", "decline"] {
        assert_limited(
            &app,
            decision,
            owner.post(&group_uri(
                &group,
                &format!("/join-requests/{}/{decision}", request.as_str().unwrap()),
            )),
        )
        .await;
    }
    assert!(is_member(&app, &group, &mo).await);
    assert!(!is_member(&app, &other, &mo).await);
    assert!(!is_member(&app, &group, &kim).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_settings_are_limited_after_who_may_and_whats_wrong(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let group = app.group(&owner, "Design", "open").await;
    app.make_member(&group, &mo, "member").await;
    let archived = app.group(&owner, "Old", "open").await;
    let (status, body) = answer(
        app.send(owner.post(&group_uri(&archived, "/archive")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    use_up_for(&app, Limit::Edit, &owner);
    use_up_for(&app, Limit::Edit, &mo);

    assert_limited(
        &app,
        "renaming",
        owner.patch(&group_uri(&group, ""), json!({"name": "Design team"})),
    )
    .await;
    assert_limited(
        &app,
        "archiving",
        owner.post(&group_uri(&group, "/archive")),
    )
    .await;
    assert_limited(
        &app,
        "unarchiving",
        owner.post(&group_uri(&archived, "/unarchive")),
    )
    .await;
    // Changing nothing costs nothing.
    let (status, body) = answer(app.send(owner.post(&group_uri(&group, "/unarchive"))).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // Who may comes first, then what's wrong with the request, then the limit.
    assert_eq!(
        code(
            app.send(mo.patch(&group_uri(&group, ""), json!({"name": "Mine"})))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, problem) = answer(
        app.send(owner.patch(&group_uri(&group, ""), json!({"name": ""})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    let (status, current) = answer(app.send(owner.get(&group_uri(&group, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(current["name"], "Design");
    assert_eq!(current["archivedAt"], Value::Null, "{current}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comment_edits_deletions_pins_and_closing_polls_are_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "Design", "open").await;
    let post = app.write(&owner, &group, "A post").await;
    let pinned = app.write(&owner, &group, "Pinned").await;
    let (status, body) = answer(app.send(owner.post(&post_uri(&pinned, "/pin"))).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let comment = app.comment(&owner, &post, "A comment").await;
    let poll = app
        .write_poll(
            &owner,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;

    use_up_for(&app, Limit::Edit, &owner);

    assert_limited(
        &app,
        "editing a comment",
        owner.patch(&comment_uri(&comment, ""), json!({"body": "Edited"})),
    )
    .await;
    assert_limited(
        &app,
        "deleting a comment",
        owner.delete(&comment_uri(&comment, "")),
    )
    .await;
    assert_limited(&app, "deleting a post", owner.delete(&post_uri(&post, ""))).await;
    assert_limited(&app, "pinning", owner.post(&post_uri(&post, "/pin"))).await;
    assert_limited(&app, "unpinning", owner.delete(&post_uri(&pinned, "/pin"))).await;
    assert_limited(
        &app,
        "closing a poll",
        owner.post(&post_uri(&poll, "/poll/close")),
    )
    .await;
    let (_, still) = answer(app.send(owner.get(&post_uri(&post, ""))).await).await;
    assert_eq!(still["body"], "A post");
    assert_eq!(still["pinned"], json!(false), "{still}");
    let (_, still) = answer(app.send(owner.get(&post_uri(&pinned, ""))).await).await;
    assert_eq!(still["pinned"], json!(true), "{still}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn ending_and_unpublishing_announcements_are_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app
        .write(&owner, &company, "About the move: details.")
        .await;
    let (status, announcement) = answer(
        app.send(
            owner
                .post("/api/v1/announcements")
                .json(json!({"postId": post["id"], "title": "The move"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{announcement}");
    let uri = format!("/api/v1/announcements/{}", id_of(&announcement));

    use_up_for(&app, Limit::Edit, &owner);

    assert_limited(&app, "ending", owner.post(&format!("{uri}/end"))).await;
    assert_limited(&app, "unpublishing", owner.delete(&uri)).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn profile_preferences_and_the_feed_marker_are_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;

    use_up_for(&app, Limit::Edit, &owner);
    use_up_for(&app, Limit::MarkRead, &owner);

    assert_limited(
        &app,
        "editing one's profile",
        owner.patch("/api/v1/users/me", json!({"jobTitle": "Pilot"})),
    )
    .await;
    assert_limited(
        &app,
        "changing preferences",
        owner.patch("/api/v1/me/preferences", json!({"theme": "dark"})),
    )
    .await;
    assert_limited(
        &app,
        "marking the feed seen",
        owner
            .post("/api/v1/feed/seen")
            .json(json!({"postId": post["id"]})),
    )
    .await;
    assert!(app.audit("user.updated").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn directory_searches_share_the_typeahead_limit(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    use_up_for(&app, Limit::Typeahead, &owner);

    assert_limited(&app, "searching people", owner.get("/api/v1/users?q=olive")).await;
    // Paging through the directory without a search costs little and stays open.
    let (status, page) = answer(app.send(owner.get("/api/v1/users")).await).await;
    assert_eq!(status, StatusCode::OK, "{page}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn directory_filters_and_facets_share_the_typeahead_limit(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    use_up_for(&app, Limit::Typeahead, &owner);

    assert_limited(
        &app,
        "filtering by department",
        owner.get("/api/v1/users?department=Engines"),
    )
    .await;
    assert_limited(
        &app,
        "filtering by location",
        owner.get("/api/v1/users?location=London"),
    )
    .await;
    assert_limited(&app, "the facets", owner.get("/api/v1/users/facets")).await;
    // Empty filters are no filters: the plain directory stays open.
    let (status, page) = answer(
        app.send(owner.get("/api/v1/users?department=&location="))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    // What's wrong is still answered as such.
    let long = "a".repeat(101);
    assert_eq!(
        code(
            app.send(owner.get(&format!("/api/v1/users/facets?department={long}")))
                .await
        )
        .await,
        (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invite_previews_are_limited_per_address(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (status, created) = answer(
        app.send(
            owner
                .post("/api/v1/invites")
                .json(json!({"email": "grace@example.com"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let link = created["inviteUrl"].as_str().unwrap();
    let token = link.rsplit('/').next().unwrap();
    let preview = format!("/api/v1/invites/{token}/preview");
    let unknown = format!("/api/v1/invites/{}/preview", "x".repeat(43));

    use_up(
        &app,
        Limit::InvitePreview,
        rate_limit::ip_key(CLIENT_IP.parse().unwrap()),
    );

    assert_limited(&app, "a real invite", Call::get(&preview)).await;
    assert_limited(&app, "an unknown one", Call::get(&unknown)).await;
    let (status, body) = answer(app.send(Call::get(&preview).with_ip("198.51.100.20")).await).await;
    assert_eq!(status, StatusCode::OK, "another address: {body}");
    assert_eq!(body["email"], "grace@example.com");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changes_that_change_nothing_cost_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let group = app.group(&owner, "Design", "closed").await;
    app.make_member(&group, &mo, "member").await;
    let company = app.company_group(&owner).await;
    let older = app.write(&owner, &company, "Older").await;
    let newer = app.write(&owner, &company, "Newer").await;
    let comment = app.comment(&owner, &newer, "A comment").await;
    let poll = app
        .write_poll(
            &owner,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    let (status, announcement) = answer(
        app.send(
            owner
                .post("/api/v1/announcements")
                .json(json!({"postId": older["id"], "title": "The move"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{announcement}");
    let announcement = format!("/api/v1/announcements/{}", id_of(&announcement));
    // What each no-op below leaves as it is, set while the limits are still open.
    let setting_up = [
        owner.patch("/api/v1/users/me", json!({"jobTitle": "Pilot"})),
        owner.patch("/api/v1/me/preferences", json!({"theme": "dark"})),
        owner.post(&format!("{announcement}/end")),
        owner.post(&post_uri(&poll, "/poll/close")),
        owner
            .post("/api/v1/feed/seen")
            .json(json!({"postId": newer["id"]})),
    ];
    for call in setting_up {
        let (status, body) = answer(app.send(call).await).await;
        assert!(status.is_success(), "{status}: {body}");
    }

    use_up_for(&app, Limit::Edit, &owner);
    use_up_for(&app, Limit::MarkRead, &owner);
    use_up_for(&app, Limit::Membership, &owner);
    use_up_for(&app, Limit::Membership, &mo);

    let no_ops = [
        (
            "the same profile",
            owner.patch("/api/v1/users/me", json!({"jobTitle": "Pilot"})),
            StatusCode::OK,
        ),
        (
            "the same theme",
            owner.patch("/api/v1/me/preferences", json!({"theme": "dark"})),
            StatusCode::OK,
        ),
        (
            "no preference at all",
            owner.patch("/api/v1/me/preferences", json!({})),
            StatusCode::OK,
        ),
        (
            "ending an ended announcement",
            owner.post(&format!("{announcement}/end")),
            StatusCode::OK,
        ),
        (
            "an older post seen",
            owner
                .post("/api/v1/feed/seen")
                .json(json!({"postId": older["id"]})),
            StatusCode::NO_CONTENT,
        ),
        (
            "the newest post seen again",
            owner
                .post("/api/v1/feed/seen")
                .json(json!({"postId": newer["id"]})),
            StatusCode::NO_CONTENT,
        ),
        (
            "cancelling a request there isn't",
            mo.delete(&group_uri(&group, "/join-request")),
            StatusCode::NOT_FOUND,
        ),
        (
            "joining a group one is in",
            mo.post(&group_uri(&group, "/join")),
            StatusCode::OK,
        ),
        (
            "the same role",
            owner.patch(
                &group_uri(&group, &format!("/members/{}", mo.id)),
                json!({"role": "member"}),
            ),
            StatusCode::OK,
        ),
        (
            "the same group name",
            owner.patch(&group_uri(&group, ""), json!({"name": "Design"})),
            StatusCode::OK,
        ),
        (
            "unarchiving a group that isn't archived",
            owner.post(&group_uri(&group, "/unarchive")),
            StatusCode::OK,
        ),
        (
            "the same comment",
            owner.patch(&comment_uri(&comment, ""), json!({"body": "A comment"})),
            StatusCode::OK,
        ),
        (
            "unpinning a post that isn't pinned",
            owner.delete(&post_uri(&newer, "/pin")),
            StatusCode::OK,
        ),
        (
            "closing a closed poll",
            owner.post(&post_uri(&poll, "/poll/close")),
            StatusCode::OK,
        ),
    ];
    for (what, call, expected) in no_ops {
        let (status, body) = answer(app.send(call).await).await;
        assert_eq!(status, expected, "{what}: {body}");
    }
    // A real change is still refused.
    assert_limited(
        &app,
        "a new theme",
        owner.patch("/api/v1/me/preferences", json!({"theme": "light"})),
    )
    .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_someone_elses_posts_and_comments_counts_as_moderation(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let kim = app.person("Kim Moderator", "member").await;
    let group = app.group(&owner, "Design", "open").await;
    app.make_member(&group, &mo, "member").await;
    app.make_member(&group, &kim, "moderator").await;
    let spam = app.write(&mo, &group, "Spam").await;
    let more_spam = app.write(&mo, &group, "More spam").await;
    let spam_comment = app.comment(&mo, &spam, "Spam comment").await;
    let own = app.write(&owner, &group, "Mine").await;
    let kims = app.write(&kim, &group, "Kim's").await;

    // With Moderate used up, the owner can't take down Mo's things, but can delete their own.
    use_up_for(&app, Limit::Moderate, &owner);
    assert_limited(
        &app,
        "someone else's comment",
        owner.delete(&comment_uri(&spam_comment, "")),
    )
    .await;
    assert_limited(
        &app,
        "someone else's post",
        owner.delete(&post_uri(&spam, "")),
    )
    .await;
    let (status, body) = answer(app.send(owner.delete(&post_uri(&own, ""))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "their own post: {body}");

    // With Edit used up, a moderator still takes down others' posts, but not their own.
    use_up_for(&app, Limit::Edit, &kim);
    let (status, body) = answer(app.send(kim.delete(&post_uri(&more_spam, ""))).await).await;
    assert_eq!(
        status,
        StatusCode::NO_CONTENT,
        "someone else's post: {body}"
    );
    assert_limited(&app, "their own post", kim.delete(&post_uri(&kims, ""))).await;
}
