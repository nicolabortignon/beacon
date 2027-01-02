//! Feeds and hashtags: `GET /feed` and `POST /feed/seen`, `GET /groups/{id}/posts`,
//! `GET /hashtags` and `GET /hashtags/{tag}/posts`, and their cursors.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::TestApp;
use common::groups::{Person, answer, assert_placeholders, code, group_uri, ids, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

async fn page(app: &TestApp, viewer: &Person, uri: &str) -> Value {
    let (status, page) = answer(app.send(viewer.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {page}");
    page
}

fn bodies(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|post| post["body"].as_str().unwrap().to_owned())
        .collect()
}

/// `GET /hashtags` with `query`: the counts.
async fn counts(app: &TestApp, viewer: &Person, query: &str) -> Value {
    page(app, viewer, &format!("/api/v1/hashtags{query}")).await["items"].clone()
}

fn mark_seen(viewer: &Person, post: impl serde::Serialize) -> common::accounts::Call {
    viewer
        .post("/api/v1/feed/seen")
        .json(json!({"postId": post}))
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_home_feed_has_posts_from_my_groups_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let company = app.company_group(&owner).await;
    let mine = app.group(&ada, "Mine", "secret").await;
    let theirs = app.group(&grace, "Theirs", "open").await;
    app.write(&owner, &company, "Welcome, everyone").await;
    app.write(&ada, &mine, "In my group").await;
    app.write(&grace, &theirs, "Not in Ada's groups").await;
    let gone = app.write(&ada, &mine, "Deleted").await;
    app.send(ada.delete(&post_uri(&gone, ""))).await;

    let feed = page(&app, &ada, "/api/v1/feed").await;

    assert_eq!(bodies(&feed["items"]), ["In my group", "Welcome, everyone"]);
    assert_eq!(feed["nextCursor"], Value::Null);
    assert_eq!(feed["seenPostId"], Value::Null);
    assert_eq!(feed["items"][1]["viewer"]["canDelete"], false);
    assert_eq!(
        bodies(&page(&app, &grace, "/api/v1/feed").await["items"]),
        ["Not in Ada's groups", "Welcome, everyone"]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_seen_marker_only_moves_forward(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let older = app.write(&owner, &company, "Older").await;
    let newer = app.write(&owner, &company, "Newer").await;

    assert_eq!(
        app.send(mark_seen(&ada, &newer["id"])).await.status(),
        StatusCode::NO_CONTENT
    );
    let feed = page(&app, &ada, "/api/v1/feed").await;
    assert_eq!(feed["seenPostId"], newer["id"]);
    assert_eq!(
        app.send(mark_seen(&ada, &older["id"])).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        page(&app, &ada, "/api/v1/feed").await["seenPostId"],
        newer["id"]
    );
    let newest = app.write(&owner, &company, "Newest").await;
    let feed = page(&app, &ada, "/api/v1/feed").await;
    assert_eq!(bodies(&feed["items"])[0], "Newest");
    assert_eq!(
        feed["seenPostId"], newer["id"],
        "reading the feed doesn't move the marker"
    );
    app.send(mark_seen(&ada, &newest["id"])).await;
    assert_eq!(
        page(&app, &ada, "/api/v1/feed").await["seenPostId"],
        newest["id"]
    );

    assert_eq!(
        code(app.send(mark_seen(&ada, Uuid::now_v7())).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    let (status, problem) = answer(app.send(mark_seen(&ada, "not-a-uuid")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "postId");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_feeds_carry_pinned_posts_on_the_first_page(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let mut posts = Vec::new();
    for n in 0..5 {
        posts.push(app.write(&ada, &group, &format!("Post {n}")).await);
    }
    app.send(ada.post(&post_uri(&posts[1], "/pin"))).await;
    app.send(ada.post(&post_uri(&posts[3], "/pin"))).await;

    let first = page(&app, &grace, &group_uri(&group, "/posts?limit=2")).await;

    assert_eq!(
        bodies(&first["pinned"]),
        ["Post 3", "Post 1"],
        "most recently pinned first"
    );
    assert_eq!(bodies(&first["items"]), ["Post 4", "Post 2"]);
    let cursor = first["nextCursor"].as_str().unwrap();
    let second = page(
        &app,
        &grace,
        &group_uri(&group, &format!("/posts?limit=2&cursor={cursor}")),
    )
    .await;
    assert_eq!(second["pinned"], json!([]));
    assert_eq!(bodies(&second["items"]), ["Post 0"]);
    assert_eq!(second["nextCursor"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn closed_group_posts_are_for_members_and_org_owners_and_admins(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    let post = app.write(&ada, &group, "Members only").await;

    let forbidden = (StatusCode::FORBIDDEN, json!("forbidden"));
    assert_eq!(
        code(app.send(bo.get(&group_uri(&group, "/posts"))).await).await,
        forbidden
    );
    assert_eq!(
        code(app.send(bo.get(&post_uri(&post, ""))).await).await,
        forbidden
    );
    assert_eq!(
        code(app.send(mark_seen(&bo, &post["id"])).await).await,
        forbidden
    );
    let (status, _) = answer(app.send(bo.get(&group_uri(&group, "/members"))).await).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "member lists are visible with the group"
    );
    // The organisation's owners and admins read every group's posts, and their views count.
    let feed = page(&app, &owner, &group_uri(&group, "/posts")).await;
    assert_eq!(bodies(&feed["items"]), ["Members only"]);
    let (status, _) = answer(app.send(owner.get(&post_uri(&post, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        app.send(mark_seen(&owner, &post["id"])).await.status(),
        StatusCode::NO_CONTENT
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hashtag_feeds_and_counts_cover_only_posts_the_caller_can_read(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let open = app.group(&ada, "Open", "open").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    app.write(&ada, &open, "Open #Launch").await;
    app.write(&ada, &open, "Open again #launch #lunch").await;
    app.write(&ada, &closed, "Closed #launch #launchpad").await;
    let deleted = app.write(&ada, &open, "Deleted #launch #launchpad").await;
    app.send(ada.delete(&post_uri(&deleted, ""))).await;

    let for_ada = page(&app, &ada, "/api/v1/hashtags/Launch/posts").await;
    assert_eq!(for_ada["tag"], "launch");
    assert_eq!(
        bodies(&for_ada["items"]),
        [
            "Closed #launch #launchpad",
            "Open again #launch #lunch",
            "Open #Launch"
        ]
    );
    let for_bo = page(&app, &bo, "/api/v1/hashtags/%23launch/posts").await;
    assert_eq!(
        bodies(&for_bo["items"]),
        ["Open again #launch #lunch", "Open #Launch"]
    );
    // The organisation's owners and admins read the closed group too.
    let for_owner = page(&app, &owner, "/api/v1/hashtags/launch/posts").await;
    assert_eq!(bodies(&for_owner["items"]), bodies(&for_ada["items"]));
    assert_eq!(
        counts(&app, &owner, "?q=lau").await,
        json!([{"tag": "launch", "postCount": 3}, {"tag": "launchpad", "postCount": 1}])
    );

    assert_eq!(
        counts(&app, &ada, "?q=lau").await,
        json!([{"tag": "launch", "postCount": 3}, {"tag": "launchpad", "postCount": 1}])
    );
    assert_eq!(
        counts(&app, &bo, "?q=%23LAU").await,
        json!([{"tag": "launch", "postCount": 2}])
    );
    assert_eq!(
        counts(&app, &bo, "").await,
        json!([{"tag": "launch", "postCount": 2}, {"tag": "lunch", "postCount": 1}])
    );
    assert_eq!(
        counts(&app, &bo, "?q=l&limit=1").await,
        json!([{"tag": "launch", "postCount": 2}])
    );
    assert_eq!(counts(&app, &bo, "?q=c%2B%2B").await, json!([]));
    assert_eq!(
        counts(&app, &bo, "?q=l_").await,
        json!([]),
        "_ isn't a wildcard"
    );
    let (status, problem) = answer(app.send(bo.get("/api/v1/hashtags?limit=21")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "limit");
    assert_eq!(
        code(app.send(bo.get("/api/v1/hashtags/c%2B%2B/posts")).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "not a hashtag"
    );
    assert_eq!(
        page(&app, &bo, "/api/v1/hashtags/unused/posts").await["items"],
        json!([])
    );
}

/// Checks that the per-group hashtag counts match the undeleted posts' hashtags exactly.
async fn assert_counts_match_posts(app: &TestApp) {
    let (counted, actual): (Value, Value) = sqlx::query_as(
        "select \
           (select coalesce(jsonb_object_agg(group_id::text || ' ' || tag, post_count), '{}') \
            from group_hashtag_counts), \
           (select coalesce(jsonb_object_agg(key, n), '{}') from ( \
              select p.group_id::text || ' ' || h.tag as key, count(*) as n \
              from post_hashtags h join posts p on p.id = h.post_id \
              where p.deleted_at is null group by 1) actual)",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(counted, actual);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hashtag_counts_follow_creates_edits_and_deletes(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let engines = app.group(&ada, "Engines", "open").await;
    let looms = app.group(&ada, "Looms", "open").await;
    let first = app.write(&ada, &engines, "#alpha #beta").await;
    let second = app.write(&ada, &engines, "#alpha").await;
    app.write(&ada, &looms, "#alpha #gamma").await;
    assert_eq!(
        counts(&app, &ada, "").await,
        json!([
            {"tag": "alpha", "postCount": 3},
            {"tag": "beta", "postCount": 1},
            {"tag": "gamma", "postCount": 1},
        ])
    );

    let edit = ada.patch(&post_uri(&first, ""), json!({"body": "#beta #delta"}));
    assert_eq!(app.send(edit).await.status(), StatusCode::OK);
    assert_eq!(
        counts(&app, &ada, "").await,
        json!([
            {"tag": "alpha", "postCount": 2},
            {"tag": "beta", "postCount": 1},
            {"tag": "delta", "postCount": 1},
            {"tag": "gamma", "postCount": 1},
        ])
    );
    app.send(ada.delete(&post_uri(&second, ""))).await;
    app.send(ada.delete(&post_uri(&first, ""))).await;
    assert_eq!(
        counts(&app, &ada, "").await,
        json!([{"tag": "alpha", "postCount": 1}, {"tag": "gamma", "postCount": 1}])
    );
    assert_counts_match_posts(&app).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hashtag_counts_follow_who_may_read_and_show_secret_use_only_to_those_who_read_it(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let open = app.group(&ada, "Open", "open").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    app.write(&ada, &open, "#launch").await;
    for n in 0..5 {
        app.write(&ada, &secret, &format!("#hidden #launch {n}"))
            .await;
    }

    assert_eq!(
        counts(&app, &bo, "").await,
        json!([{"tag": "launch", "postCount": 1}])
    );
    assert_eq!(counts(&app, &bo, "?q=h").await, json!([]));
    assert_eq!(
        counts(&app, &ada, "").await,
        json!([{"tag": "launch", "postCount": 6}, {"tag": "hidden", "postCount": 5}])
    );
    // The organisation's owners and admins read every group, secret ones included.
    assert_eq!(
        counts(&app, &owner, "").await,
        json!([{"tag": "launch", "postCount": 6}, {"tag": "hidden", "postCount": 5}])
    );
    let close = ada.patch(&group_uri(&open, ""), json!({"privacy": "closed"}));
    assert_eq!(app.send(close).await.status(), StatusCode::OK);
    assert_eq!(counts(&app, &bo, "").await, json!([]));
    assert_eq!(counts(&app, &bo, "?q=la").await, json!([]));
    assert_eq!(
        counts(&app, &ada, "?q=la").await,
        json!([{"tag": "launch", "postCount": 6}])
    );
    assert_eq!(
        counts(&app, &owner, "?q=la").await,
        json!([{"tag": "launch", "postCount": 6}])
    );
    assert_counts_match_posts(&app).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn home_feed_cursors_stay_stable_while_new_posts_arrive(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let seeded = app.seed_posts(&owner, &company, 5).await;
    let newest_first: Vec<String> = seeded.iter().rev().map(Uuid::to_string).collect();

    let first = page(&app, &ada, "/api/v1/feed?limit=2").await;
    app.seed_posts(&owner, &company, 3).await;
    let cursor = first["nextCursor"].as_str().unwrap();
    let second = page(&app, &ada, &format!("/api/v1/feed?limit=2&cursor={cursor}")).await;
    app.seed_posts(&owner, &company, 3).await;
    let cursor = second["nextCursor"].as_str().unwrap();
    let third = page(&app, &ada, &format!("/api/v1/feed?limit=2&cursor={cursor}")).await;

    assert_eq!(
        [
            ids(&first["items"]),
            ids(&second["items"]),
            ids(&third["items"])
        ]
        .concat(),
        newest_first
    );
    assert_eq!(third["nextCursor"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hashtag_feed_cursors_stay_stable_while_new_posts_arrive(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let mut tagged = Vec::new();
    for n in 0..5 {
        tagged.push(app.write(&ada, &group, &format!("#launch {n}")).await);
        app.write(&ada, &group, &format!("Untagged {n}")).await;
    }
    let newest_first: Vec<Value> = tagged.iter().rev().map(|post| post["id"].clone()).collect();
    let uri = "/api/v1/hashtags/launch/posts?limit=2";

    let first = page(&app, &ada, uri).await;
    app.write(&ada, &group, "#launch later").await;
    let cursor = first["nextCursor"].as_str().unwrap();
    let second = page(&app, &ada, &format!("{uri}&cursor={cursor}")).await;
    app.write(&ada, &group, "#launch later still").await;
    let cursor = second["nextCursor"].as_str().unwrap();
    let third = page(&app, &ada, &format!("{uri}&cursor={cursor}")).await;

    let paged: Vec<Value> = [&first, &second, &third]
        .iter()
        .flat_map(|page| {
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|post| post["id"].clone())
        })
        .collect();
    assert_eq!(paged, newest_first);
    assert_eq!(third["nextCursor"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_feed_cursors_stay_stable_while_new_posts_arrive(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let seeded = app.seed_posts(&owner, &company, 4).await;
    let newest_first: Vec<String> = seeded.iter().rev().map(Uuid::to_string).collect();

    let first = page(&app, &ada, &group_uri(&company, "/posts?limit=3")).await;
    app.seed_posts(&owner, &company, 2).await;
    let cursor = first["nextCursor"].as_str().unwrap();
    let second = page(
        &app,
        &ada,
        &group_uri(&company, &format!("/posts?limit=3&cursor={cursor}")),
    )
    .await;

    assert_eq!(
        [ids(&first["items"]), ids(&second["items"])].concat(),
        newest_first
    );
    assert_eq!(second["nextCursor"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn feeds_reject_unreadable_cursors_and_limits(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    app.person("Ada", "member").await;
    let members = page(&app, &owner, &group_uri(&company, "/members?limit=1")).await;
    let members_cursor = members["nextCursor"].as_str().unwrap();

    for uri in [
        "/api/v1/feed".to_owned(),
        group_uri(&company, "/posts"),
        "/api/v1/hashtags/launch/posts".to_owned(),
    ] {
        for (query, field) in [
            ("cursor=nonsense", "cursor"),
            (&*format!("cursor={members_cursor}"), "cursor"),
            ("limit=0", "limit"),
            ("limit=51", "limit"),
        ] {
            let (status, problem) =
                answer(app.send(owner.get(&format!("{uri}?{query}"))).await).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}?{query}");
            assert_eq!(problem["errors"][0]["field"], field, "{uri}?{query}");
        }
    }
    let biggest = page(&app, &owner, "/api/v1/feed?limit=50").await;
    assert_eq!(biggest["items"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_feed_post_carries_engagement_and_media_placeholders(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let group = app.group(&ada, "Engines", "open").await;
    app.write(&owner, &company, "Welcome #hello").await;
    let pinned = app.write(&ada, &group, "Pinned #hello").await;
    app.write(&ada, &group, "Latest #hello").await;
    let pin = app.send(ada.post(&post_uri(&pinned, "/pin"))).await;
    assert_eq!(pin.status(), StatusCode::OK);

    let home = page(&app, &ada, "/api/v1/feed").await;
    let group_feed = page(&app, &ada, &group_uri(&group, "/posts")).await;
    let hashtag = page(&app, &ada, "/api/v1/hashtags/hello/posts").await;

    for (feed, posts, expected) in [
        ("home", &home["items"], 3),
        ("group pinned", &group_feed["pinned"], 1),
        ("group", &group_feed["items"], 1),
        ("hashtag", &hashtag["items"], 3),
    ] {
        let posts = posts.as_array().unwrap();
        assert_eq!(posts.len(), expected, "{feed}");
        for post in posts {
            assert_placeholders(post);
        }
    }
}
