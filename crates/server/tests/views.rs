//! Who has seen a post: `POST /post-views` and `GET /posts/{id}/seen-by`. Reports count only
//! posts the reporter can read and didn't write, each person once, and reveal nothing; the list
//! is for the post's author and the group's admins and moderators.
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

fn report(by: &Person, posts: &[&Value]) -> Call {
    let ids: Vec<&Value> = posts.iter().map(|post| &post["id"]).collect();
    by.post("/api/v1/post-views").json(json!({"postIds": ids}))
}

/// Who has seen `post`, according to the database, in name order.
async fn viewers(app: &TestApp, post: &Value) -> Vec<Uuid> {
    sqlx::query_scalar(
        "select v.user_id from post_views v join users u on u.id = v.user_id \
         where v.post_id = $1 order by u.display_name",
    )
    .bind(id_of(post))
    .fetch_all(&app.db)
    .await
    .unwrap()
}

fn names(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["user"]["displayName"].as_str().unwrap().to_owned())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn views_count_once_per_reader_and_never_for_the_author(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let other = app.write(&owner, &company, "Another").await;

    for (by, posts) in [
        (&ada, vec![&post, &other]),
        (&ada, vec![&post]),
        (&bea, vec![&post, &post]),
        (&owner, vec![&post]),
    ] {
        assert_eq!(
            app.send(report(by, &posts)).await.status(),
            StatusCode::NO_CONTENT
        );
    }

    assert_eq!(viewers(&app, &post).await, [ada.id, bea.id]);
    assert_eq!(viewers(&app, &other).await, [ada.id]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_of_posts_the_reporter_cannot_read_are_ignored_without_a_word(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let outsider = app.person("Otto", "member").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    let open = app.group(&ada, "Open", "open").await;
    let hidden = app.write(&ada, &secret, "Hidden").await;
    let members_only = app.write(&ada, &closed, "Members only").await;
    let public = app.write(&ada, &open, "Public").await;
    let deleted = app.write(&ada, &open, "Deleted").await;
    app.send(ada.delete(&post_uri(&deleted, ""))).await;
    let missing = json!({"id": Uuid::now_v7()});

    let response = app
        .send(report(
            &outsider,
            &[&hidden, &members_only, &public, &deleted, &missing],
        ))
        .await;

    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    for post in [&hidden, &members_only, &deleted] {
        assert!(viewers(&app, post).await.is_empty(), "{}", post["body"]);
    }
    assert_eq!(viewers(&app, &public).await, [outsider.id]);
    // The organisation's owners and admins read every group, so their views count.
    app.send(report(&owner, &[&hidden, &members_only])).await;
    assert_eq!(viewers(&app, &hidden).await, [owner.id]);
    assert_eq!(viewers(&app, &members_only).await, [owner.id]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_carry_1_to_50_post_ids(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let ids = |n: usize| -> Vec<Value> { (0..n).map(|_| json!(Uuid::now_v7())).collect() };
    let mut fifty = ids(49);
    fifty.push(post["id"].clone());

    for (request, field) in [
        (json!({"postIds": []}), "postIds"),
        (json!({"postIds": ids(51)}), "postIds"),
        (json!({"postIds": ["not-a-uuid"]}), "postIds[0]"),
        (json!({}), "postIds"),
    ] {
        let (status, problem) = answer(
            app.send(ada.post("/api/v1/post-views").json(request.clone()))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{request}");
        assert_eq!(problem["errors"][0]["field"], field, "{request}");
    }
    let response = app
        .send(
            ada.post("/api/v1/post-views")
                .json(json!({"postIds": fifty})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(viewers(&app, &post).await, [ada.id]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_author_admins_and_moderators_see_who_has_seen_a_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let author = app.person("Avery", "member").await;
    let moderator = app.person("Mo", "member").await;
    let member = app.person("Meg", "member").await;
    let outsider = app.person("Otto", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &author, "member").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.make_member(&group, &member, "member").await;
    let post = app.write(&author, &group, "Hello").await;
    for viewer in [&member, &outsider, &ada] {
        app.send(report(viewer, &[&post])).await;
    }

    for (who, person) in [
        ("author", &author),
        ("admin", &ada),
        ("moderator", &moderator),
    ] {
        let page = app.read(person, &post_uri(&post, "/seen-by")).await;
        assert_eq!(names(&page), ["Ada", "Otto", "Meg"], "{who}: newest first");
        assert_eq!(page["total"], 3, "{who}");
        assert_eq!(page["nextCursor"], Value::Null, "{who}");
        assert!(page["items"][0]["seenAt"].is_string());
        assert_eq!(page["items"][0]["user"]["id"], json!(ada.id));
    }
    for (who, person) in [("a member", &member), ("an outsider", &outsider)] {
        assert_eq!(
            code(app.send(person.get(&post_uri(&post, "/seen-by"))).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden")),
            "{who}"
        );
    }

    let first = app
        .read(&author, &post_uri(&post, "/seen-by?limit=2"))
        .await;
    assert_eq!(names(&first), ["Ada", "Otto"]);
    assert_eq!(first["total"], 3);
    let cursor = first["nextCursor"].as_str().unwrap();
    let rest = app
        .read(
            &author,
            &post_uri(&post, &format!("/seen-by?limit=2&cursor={cursor}")),
        )
        .await;
    assert_eq!(names(&rest), ["Meg"]);
    assert_eq!(rest["nextCursor"], Value::Null);
    // People deactivated since still count and are listed.
    app.deactivate(&outsider).await;
    let after = app.read(&author, &post_uri(&post, "/seen-by")).await;
    assert_eq!(after["total"], 3);
    for bad in ["limit=51", "cursor=nonsense"] {
        let (status, problem) = answer(
            app.send(author.get(&post_uri(&post, &format!("/seen-by?{bad}"))))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        assert_eq!(
            problem["errors"][0]["field"],
            bad.split('=').next().unwrap()
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn view_reports_are_limited_to_60_requests_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    for n in 0..60 {
        assert_eq!(
            app.send(report(&ada, &[&post])).await.status(),
            StatusCode::NO_CONTENT,
            "report {n}"
        );
    }

    let response = app.send(report(&ada, &[&post])).await;

    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    let reaction = ada.put(&post_uri(&post, "/reaction"), json!({"type": "like"}));
    assert_eq!(
        app.send(reaction).await.status(),
        StatusCode::OK,
        "reactions have their own limit"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_deleted_while_a_batch_is_recorded_is_skipped_like_an_unknown_one(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let kept = app.write(&owner, &company, "Stays").await;
    let going = app.write(&owner, &company, "Goes").await;

    // A post deleted outright, as removing sample data deletes posts, just as a batch arrives.
    let mut removal = app.db.begin().await.unwrap();
    sqlx::query("delete from posts where id = $1")
        .bind(id_of(&going))
        .execute(&mut *removal)
        .await
        .unwrap();
    let reported = send_in_background(&app, report(&ada, &[&kept, &going]));
    until_waiting_for_locks(&app, 1).await;
    removal.commit().await.unwrap();

    // The rest of the batch is recorded, and the answer is the one for a post that never was.
    let (status, body) = reported.await.unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(viewers(&app, &kept).await, [ada.id]);
    let (status, body) = answer(
        app.send(report(&ada, &[&json!({"id": Uuid::now_v7()})]))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
}
