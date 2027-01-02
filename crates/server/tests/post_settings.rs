//! Saving, following and muting posts (Alpheratz): the six settings requests and their answers,
//! the viewer fields on posts, the Saved list, automatic following, who is told about comments
//! once following is stored, what muting silences, and the clean-up when a post is deleted.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::engagement::comment_uri;
use common::groups::{Person, answer, code, group_uri, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const SAVED: &str = "/api/v1/me/saved-posts";
const NOTIFICATIONS: &str = "/api/v1/me/notifications";

/// One of the six settings requests: `PUT` or `DELETE` on `/posts/{id}/{setting}`.
fn setting(by: &Person, post: &Value, setting: &str, on: bool) -> Call {
    let uri = post_uri(post, &format!("/{setting}"));
    if on {
        Call::put(&uri).bearer(&by.token)
    } else {
        by.delete(&uri)
    }
}

/// Sends a settings request, which must answer 200, returning the settings it answers with.
async fn set(app: &TestApp, by: &Person, post: &Value, what: &str, on: bool) -> Value {
    let (status, body) = answer(app.send(setting(by, post, what, on)).await).await;
    assert_eq!(status, StatusCode::OK, "{what} {on}: {body}");
    body
}

fn settings(saved: bool, following: bool, muted: bool) -> Value {
    json!({"saved": saved, "following": following, "muted": muted})
}

/// The settings part of `viewer`'s `post.viewer`, as `GET /posts/{id}` answers it.
async fn viewer_settings(app: &TestApp, viewer: &Person, post: &Value) -> Value {
    let post = app.read(viewer, &post_uri(post, "")).await;
    let viewer = &post["viewer"];
    json!({"saved": viewer["saved"], "following": viewer["following"], "muted": viewer["muted"]})
}

/// The IDs in `person`'s Saved list (one page of up to 50).
async fn saved_ids(app: &TestApp, person: &Person) -> Vec<Value> {
    let page = app.read(person, &format!("{SAVED}?limit=50")).await;
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|post| post["id"].clone())
        .collect()
}

/// `(kind, actor's name)` of each of `person`'s notifications, newest first.
async fn told(app: &TestApp, person: &Person) -> Vec<(String, String)> {
    let page = app.read(person, &format!("{NOTIFICATIONS}?limit=50")).await;
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| {
            (
                n["kind"].as_str().unwrap().to_owned(),
                n["actor"]["displayName"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn kinds(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(kind, actor)| ((*kind).to_owned(), (*actor).to_owned()))
        .collect()
}

async fn unread(app: &TestApp, person: &Person) -> i64 {
    app.read(person, "/api/v1/me/unread-counts").await["notifications"]
        .as_i64()
        .unwrap()
}

async fn send_ok(app: &TestApp, call: Call) -> Value {
    let (status, body) = answer(app.send(call).await).await;
    assert!(status.is_success(), "{status}: {body}");
    body
}

fn mention(person: &Person, name: &str) -> String {
    format!("@[{name}](user:{})", person.id)
}

/// An organisation with Ada, who writes in the open group Engines, and Bo, Cy and Dee, members
/// of it.
struct Engines {
    app: TestApp,
    ada: Person,
    bo: Person,
    cy: Person,
    dee: Person,
    group: Value,
}

async fn engines(db: PgPool) -> Engines {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bo, &cy, &dee] {
        app.make_member(&group, person, "member").await;
    }
    Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    }
}

// Saving.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn saving_a_post_shows_in_its_viewer_fields_and_the_saved_list(db: PgPool) {
    let Engines {
        app, ada, bo, cy, ..
    } = engines(db).await;
    let open = app.group(&ada, "Open", "open").await;
    let post = app.write(&ada, &open, "Keep this").await;

    // Cy isn't a member of the open group, and may still save what he can read.
    assert_eq!(
        set(&app, &cy, &post, "save", true).await,
        settings(true, false, false)
    );
    assert_eq!(
        set(&app, &cy, &post, "save", true).await,
        settings(true, false, false),
        "saving again changes nothing"
    );
    assert_eq!(
        viewer_settings(&app, &cy, &post).await,
        settings(true, false, false)
    );
    assert_eq!(saved_ids(&app, &cy).await, [post["id"].clone()]);
    // Only Cy's: nobody else sees it.
    assert_eq!(
        viewer_settings(&app, &ada, &post).await,
        settings(false, true, false)
    );
    assert!(saved_ids(&app, &bo).await.is_empty());
    assert!(saved_ids(&app, &ada).await.is_empty());

    // Feeds carry the fields too.
    let feed = app
        .read(&cy, &format!("/api/v1/groups/{}/posts", id_of(&open)))
        .await;
    assert_eq!(feed["items"][0]["viewer"]["saved"], true);

    assert_eq!(
        set(&app, &cy, &post, "save", false).await,
        settings(false, false, false)
    );
    assert_eq!(
        set(&app, &cy, &post, "save", false).await,
        settings(false, false, false),
        "removing again changes nothing"
    );
    assert!(saved_ids(&app, &cy).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_saved_list_is_most_recently_saved_first_in_full_pages(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        group,
        ..
    } = engines(db).await;
    let first = app.write(&ada, &group, "First").await;
    let second = app.write(&ada, &group, "Second").await;
    let third = app.write(&ada, &group, "Third").await;

    for post in [&second, &first, &third] {
        set(&app, &bo, post, "save", true).await;
    }
    // Saving one again keeps its place.
    set(&app, &bo, &second, "save", true).await;

    let order = [
        third["id"].clone(),
        first["id"].clone(),
        second["id"].clone(),
    ];
    assert_eq!(saved_ids(&app, &bo).await, order);
    let page = app.read(&bo, &format!("{SAVED}?limit=2")).await;
    let items: Vec<Value> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|post| post["id"].clone())
        .collect();
    assert_eq!(items, order[..2]);
    assert_eq!(page["items"][0]["body"], "Third");
    assert_eq!(page["items"][0]["viewer"]["saved"], true);
    let cursor = page["nextCursor"].as_str().unwrap();
    let next = app
        .read(&bo, &format!("{SAVED}?limit=2&cursor={cursor}"))
        .await;
    assert_eq!(next["items"].as_array().unwrap().len(), 1);
    assert_eq!(next["items"][0]["id"], order[2]);
    assert_eq!(next["nextCursor"], Value::Null);

    // A post removed from Saved and saved again goes back to the top.
    set(&app, &bo, &second, "save", false).await;
    set(&app, &bo, &second, "save", true).await;
    assert_eq!(saved_ids(&app, &bo).await[0], second["id"]);

    for bad in ["limit=0", "limit=51", "limit=x", "cursor=nope"] {
        let (status, _) = code(app.send(bo.get(&format!("{SAVED}?{bad}"))).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn saved_posts_out_of_reach_drop_out_and_come_back(db: PgPool) {
    let Engines {
        app, ada, bo, cy, ..
    } = engines(db).await;
    let closed = app.group(&ada, "Board", "closed").await;
    app.make_member(&closed, &bo, "member").await;
    let hidden = app.write(&ada, &closed, "Board only").await;
    let open = app.group(&ada, "Open", "open").await;
    let public = app.write(&ada, &open, "For everyone").await;
    set(&app, &bo, &hidden, "save", true).await;
    set(&app, &bo, &public, "save", true).await;

    // Bo leaves the board: its post drops out, and he can't save it again.
    send_ok(
        &app,
        bo.delete(&group_uri(&closed, &format!("/members/{}", bo.id))),
    )
    .await;
    assert_eq!(saved_ids(&app, &bo).await, [public["id"].clone()]);
    assert_eq!(
        code(app.send(setting(&bo, &hidden, "save", true)).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );

    // Back when he's a member again.
    app.make_member(&closed, &bo, "member").await;
    assert_eq!(
        saved_ids(&app, &bo).await,
        [public["id"].clone(), hidden["id"].clone()]
    );

    // The open group closes: Cy's saved post from it drops out.
    set(&app, &cy, &public, "save", true).await;
    send_ok(
        &app,
        ada.patch(&group_uri(&open, ""), json!({"privacy": "closed"})),
    )
    .await;
    assert!(saved_ids(&app, &cy).await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_a_post_deletes_its_saves_and_subscriptions(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "Soon gone").await;
    let kept = app.write(&ada, &group, "Stays").await;
    app.comment(&bo, &post, "Noted").await;
    for person in [&bo, &cy] {
        set(&app, person, &post, "save", true).await;
        set(&app, person, &kept, "save", true).await;
    }
    set(&app, &cy, &post, "mute", true).await;
    let rows = |table: &'static str| {
        let db = app.db.clone();
        let post = id_of(&post);
        let sql = match table {
            "saved_posts" => "select count(*) from saved_posts where post_id = $1",
            _ => "select count(*) from post_subscriptions where post_id = $1",
        };
        async move {
            sqlx::query_scalar::<_, i64>(sql)
                .bind(post)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    assert_eq!(rows("saved_posts").await, 2);
    assert_eq!(rows("post_subscriptions").await, 3, "Ada, Bo and Cy");

    send_ok(&app, ada.delete(&post_uri(&post, ""))).await;

    assert_eq!(rows("saved_posts").await, 0);
    assert_eq!(rows("post_subscriptions").await, 0);
    assert_eq!(saved_ids(&app, &bo).await, [kept["id"].clone()]);
    for what in ["save", "follow", "mute"] {
        assert_eq!(
            code(app.send(setting(&bo, &post, what, true)).await).await,
            (StatusCode::NOT_FOUND, json!("not_found")),
            "{what}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_out_of_reach_are_not_found(db: PgPool) {
    let Engines { app, ada, bo, .. } = engines(db).await;
    let closed = app.group(&ada, "Board", "closed").await;
    let secret = app.group(&ada, "Skunkworks", "secret").await;
    let in_closed = app.write(&ada, &closed, "Board only").await;
    let in_secret = app.write(&ada, &secret, "Secret").await;
    let posts = [
        post_uri(&in_closed, ""),
        post_uri(&in_secret, ""),
        format!("/api/v1/posts/{}", Uuid::now_v7()),
        "/api/v1/posts/nope".to_owned(),
    ];

    for post in posts {
        for what in ["save", "follow", "mute"] {
            let uri = format!("{post}/{what}");
            for call in [Call::put(&uri).bearer(&bo.token), bo.delete(&uri)] {
                assert_eq!(
                    code(app.send(call).await).await,
                    (StatusCode::NOT_FOUND, json!("not_found")),
                    "{uri}"
                );
            }
        }
    }
    // Without a session.
    for what in ["save", "follow", "mute"] {
        let uri = post_uri(&in_closed, &format!("/{what}"));
        for call in [Call::put(&uri), Call::delete(&uri)] {
            assert_eq!(
                code(app.send(call).await).await,
                (StatusCode::UNAUTHORIZED, json!("unauthorized"))
            );
        }
    }
    assert_eq!(
        code(app.send(Call::get(SAVED)).await).await,
        (StatusCode::UNAUTHORIZED, json!("unauthorized"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn saving_stops_at_5000_posts(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "One too many").await;
    let already = app.write(&ada, &group, "Saved already").await;
    set(&app, &bo, &already, "save", true).await;
    // 4,999 more, straight in the database.
    sqlx::query(
        "with seeded as ( \
             insert into posts (id, group_id, author_id, body) \
             select uuidv7(), $1, $2, 'Seeded' from generate_series(1, 4999) returning id) \
         insert into saved_posts (id, user_id, post_id) select uuidv7(), $3, id from seeded",
    )
    .bind(id_of(&group))
    .bind(ada.id)
    .bind(bo.id)
    .execute(&app.db)
    .await
    .unwrap();

    let (status, problem) = answer(app.send(setting(&bo, &post, "save", true)).await).await;
    assert_eq!(status, StatusCode::CONFLICT, "{problem}");
    assert_eq!(problem["code"], "saved_limit");
    assert_eq!(
        problem["detail"],
        "You've saved 5,000 posts, the most Beacon keeps. Remove some from Saved first."
    );
    // Saving a saved post isn't one more.
    set(&app, &bo, &already, "save", true).await;
    // Removing one makes room.
    set(&app, &bo, &already, "save", false).await;
    assert_eq!(
        set(&app, &bo, &post, "save", true).await,
        settings(true, false, false)
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn settings_share_the_120_a_minute_limit_of_reactions(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "Busy").await;
    for n in 0..60 {
        let (status, _) = answer(app.send(setting(&bo, &post, "save", n % 2 == 0)).await).await;
        assert_eq!(status, StatusCode::OK, "request {n}");
    }
    for n in 0..60 {
        let reaction = if n % 2 == 0 {
            bo.put(&post_uri(&post, "/reaction"), json!({"type": "like"}))
        } else {
            bo.delete(&post_uri(&post, "/reaction"))
        };
        let (status, _) = answer(app.send(reaction).await).await;
        assert!(status.is_success(), "reaction {n}: {status}");
    }

    for what in ["save", "follow", "mute"] {
        let response = app.send(setting(&bo, &post, what, true)).await;
        assert!(response.headers().contains_key("retry-after"));
        assert_eq!(
            code(response).await,
            (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited")),
            "{what}"
        );
    }
    // Reading the list isn't limited.
    app.read(&bo, SAVED).await;
}

// Following.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn authors_and_commenters_follow_automatically(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    assert_eq!(
        viewer_settings(&app, &ada, &post).await,
        settings(false, true, false)
    );
    assert_eq!(
        viewer_settings(&app, &bo, &post).await,
        settings(false, false, false)
    );

    let top = app.comment(&bo, &post, "First").await;
    app.reply(&cy, &post, &top, "Second").await;

    for person in [&ada, &bo, &cy] {
        assert_eq!(
            viewer_settings(&app, person, &post).await,
            settings(false, true, false)
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_explicit_choice_sticks_when_commenting_again(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    app.comment(&bo, &post, "First").await;
    set(&app, &bo, &post, "follow", false).await;
    set(&app, &cy, &post, "mute", true).await;

    app.comment(&bo, &post, "Again").await;
    app.comment(&cy, &post, "Me too").await;

    assert_eq!(
        viewer_settings(&app, &bo, &post).await,
        settings(false, false, false)
    );
    assert_eq!(
        viewer_settings(&app, &cy, &post).await,
        settings(false, false, true)
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn following_muting_and_unmuting_answer_the_settings(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;

    assert_eq!(
        set(&app, &bo, &post, "follow", true).await,
        settings(false, true, false)
    );
    assert_eq!(
        set(&app, &bo, &post, "follow", true).await,
        settings(false, true, false),
        "following again changes nothing"
    );
    // Muting unfollows; unfollowing a muted post leaves it muted.
    assert_eq!(
        set(&app, &bo, &post, "mute", true).await,
        settings(false, false, true)
    );
    assert_eq!(
        set(&app, &bo, &post, "follow", false).await,
        settings(false, false, true)
    );
    // Following a muted post unmutes it.
    assert_eq!(
        set(&app, &bo, &post, "follow", true).await,
        settings(false, true, false)
    );
    assert_eq!(
        set(&app, &bo, &post, "follow", false).await,
        settings(false, false, false)
    );

    // Unmuting goes back to what Beacon does on its own: Bo never commented, so he isn't
    // following; Ada wrote the post, and Cy commented on it, so they are.
    set(&app, &bo, &post, "follow", true).await;
    set(&app, &bo, &post, "mute", true).await;
    assert_eq!(
        set(&app, &bo, &post, "mute", false).await,
        settings(false, false, false)
    );
    assert_eq!(
        set(&app, &bo, &post, "mute", false).await,
        settings(false, false, false),
        "unmuting again changes nothing"
    );
    app.comment(&cy, &post, "Hello").await;
    set(&app, &cy, &post, "follow", false).await;
    for person in [&ada, &cy] {
        set(&app, person, &post, "mute", true).await;
        assert_eq!(
            set(&app, person, &post, "mute", false).await,
            settings(false, true, false)
        );
    }
    // Saving is apart from the rest.
    set(&app, &bo, &post, "save", true).await;
    assert_eq!(
        set(&app, &bo, &post, "mute", true).await,
        settings(true, false, true)
    );
    assert_eq!(
        viewer_settings(&app, &bo, &post).await,
        settings(true, false, true)
    );
}

// Who is told.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn followers_are_told_about_new_comments(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    } = engines(db).await;
    let eve = app.person("Eve", "member").await;
    let post = app.write(&ada, &group, "Plans").await;
    app.comment(&bo, &post, "First").await;
    // Cy follows without commenting; Eve isn't a member of the open group, and follows too.
    set(&app, &cy, &post, "follow", true).await;
    set(&app, &eve, &post, "follow", true).await;

    let second = app.comment(&dee, &post, "Second").await;

    assert_eq!(
        told(&app, &ada).await,
        kinds(&[("post_comment", "Dee"), ("post_comment", "Bo")])
    );
    for person in [&bo, &cy, &eve] {
        let page = app.read(person, NOTIFICATIONS).await;
        let list = page["items"].as_array().unwrap();
        assert_eq!(list.len(), 1, "{list:?}");
        assert_eq!(list[0]["kind"], "followed_post_comment");
        assert_eq!(list[0]["actor"]["id"], json!(dee.id));
        assert_eq!(list[0]["postId"], post["id"]);
        assert_eq!(list[0]["commentId"], second["id"]);
        assert_eq!(list[0]["commentParentId"], Value::Null);
        assert_eq!(list[0]["excerpt"], "Second");
    }
    assert!(told(&app, &dee).await.is_empty(), "never about their own");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_active_followers_who_can_read_the_post_are_told(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        ..
    } = engines(db).await;
    let closed = app.group(&ada, "Board", "closed").await;
    for person in [&bo, &cy, &dee] {
        app.make_member(&closed, person, "member").await;
    }
    let post = app.write(&ada, &closed, "Board plans").await;
    app.comment(&bo, &post, "First").await;
    app.comment(&cy, &post, "Second").await;
    // Bo leaves the board; Cy is deactivated.
    send_ok(
        &app,
        bo.delete(&group_uri(&closed, &format!("/members/{}", bo.id))),
    )
    .await;
    app.deactivate(&cy).await;

    app.comment(&dee, &post, "Third").await;

    let stored: i64 = sqlx::query_scalar(
        "select count(*) from notifications where kind = 'followed_post_comment' \
         and recipient_id = any($1)",
    )
    .bind(vec![bo.id, cy.id])
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(
        stored, 1,
        "only Bo, about Cy's comment, while he was a member"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unfollowing_stops_comments_but_not_replies_or_mentions(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    let hers = app.comment(&ada, &post, "Mine").await;
    for person in [&ada, &bo] {
        set(&app, person, &post, "follow", false).await;
    }
    // Bo's unfollow sticks when he comments.
    let bos = app.comment(&bo, &post, "Bo's").await;

    app.comment(&cy, &post, "Plain").await;
    assert!(told(&app, &ada).await.is_empty(), "the author unfollowed");
    assert!(told(&app, &bo).await.is_empty());

    app.reply(&cy, &post, &bos, "Answer").await;
    app.reply(&dee, &post, &hers, "Also").await;
    app.comment(&dee, &post, &format!("Hey {}", mention(&bo, "Bo")))
        .await;
    assert_eq!(told(&app, &ada).await, kinds(&[("comment_reply", "Dee")]));
    assert_eq!(
        told(&app, &bo).await,
        kinds(&[("comment_mention", "Dee"), ("comment_reply", "Cy")])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_follower_has_one_unread_comment_notification_per_post(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    } = engines(db).await;
    let eve = app.person("Eve", "member").await;
    app.make_member(&group, &eve, "member").await;
    let post = app.write(&ada, &group, "Plans").await;
    let other = app.write(&ada, &group, "Other plans").await;
    app.comment(&bo, &post, "First").await;
    app.comment(&bo, &other, "First here too").await;

    app.comment(&cy, &post, "Second").await;
    app.comment(&dee, &post, "Third").await;
    app.comment(&dee, &other, "Elsewhere").await;
    // One for each post, about its newest comment: each new one replaces the one before.
    let page = app.read(&bo, NOTIFICATIONS).await;
    let excerpts: Vec<&Value> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| &n["excerpt"])
        .collect();
    assert_eq!(excerpts, [&json!("Elsewhere"), &json!("Third")]);
    assert_eq!(
        told(&app, &bo).await,
        kinds(&[
            ("followed_post_comment", "Dee"),
            ("followed_post_comment", "Dee")
        ])
    );
    // The author still hears of each.
    assert_eq!(told(&app, &ada).await.len(), 5);

    // Once read, the next comment tells him again.
    send_ok(
        &app,
        bo.post(&format!("{NOTIFICATIONS}/read")).json(json!({})),
    )
    .await;
    let fourth = app.comment(&eve, &post, "Fourth").await;
    assert_eq!(unread(&app, &bo).await, 1);
    // An unread one about a comment since deleted doesn't count: the next comment tells him.
    send_ok(&app, eve.delete(&comment_uri(&fourth, ""))).await;
    assert_eq!(unread(&app, &bo).await, 0);
    app.comment(&cy, &post, "Fifth").await;
    assert_eq!(unread(&app, &bo).await, 1);
    let page = app.read(&bo, NOTIFICATIONS).await;
    assert_eq!(page["items"][0]["excerpt"], "Fifth");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn marking_all_read_up_to_an_older_one_leaves_a_newer_comment_unread(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    app.comment(&bo, &post, "First").await;
    app.comment(&cy, &post, "Second").await;
    // Bo's list shows the notification about Cy's comment...
    let shown = app.read(&bo, NOTIFICATIONS).await["items"][0]["id"].clone();
    let events = |person: Uuid| {
        sqlx::query_scalar::<_, i64>(
            "select count(*) from realtime_outbox \
             where user_id = $1 and kind = 'notification.created'",
        )
        .bind(person)
        .fetch_one(&app.db)
    };
    let before = events(bo.id).await.unwrap();

    // ...when Dee comments, and Bo marks all read up to the one he was shown.
    let third = app.comment(&dee, &post, "Third").await;
    assert_eq!(events(bo.id).await.unwrap(), before + 1, "one event for it");
    send_ok(
        &app,
        bo.post(&format!("{NOTIFICATIONS}/read"))
            .json(json!({"upTo": shown})),
    )
    .await;

    // Dee's comment is still unread, in a notification newer than the one he was shown.
    assert_eq!(unread(&app, &bo).await, 1);
    let page = app.read(&bo, NOTIFICATIONS).await;
    let list = page["items"].as_array().unwrap();
    assert_eq!(list.len(), 1, "it replaced the one about Cy's: {list:?}");
    assert_ne!(list[0]["id"], shown);
    assert_eq!(list[0]["kind"], "followed_post_comment");
    assert_eq!(list[0]["actor"]["id"], json!(dee.id));
    assert_eq!(list[0]["commentId"], third["id"]);
    assert_eq!(list[0]["excerpt"], "Third");
    assert_eq!(list[0]["readAt"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replies_and_mentions_beat_following(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    let bos = app.comment(&bo, &post, "Bo's").await;
    app.comment(&cy, &post, "Cy's").await;

    app.reply(&dee, &post, &bos, &format!("{} yes", mention(&cy, "Cy")))
        .await;

    assert_eq!(
        told(&app, &bo).await,
        kinds(&[("comment_reply", "Dee"), ("followed_post_comment", "Cy")])
    );
    assert_eq!(told(&app, &cy).await, kinds(&[("comment_mention", "Dee")]));
    assert_eq!(
        told(&app, &ada).await[0],
        ("post_comment".into(), "Dee".into())
    );
}

// Muting.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_muted_post_tells_nothing_even_mentions(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        dee,
        group,
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    let bos = app.comment(&bo, &post, "Bo's").await;
    let poll = app
        .write_poll(
            &ada,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    send_ok(
        &app,
        bo.put(
            &post_uri(&poll, "/poll/votes"),
            json!({"optionIds": [poll["poll"]["options"][0]["id"]]}),
        ),
    )
    .await;
    set(&app, &bo, &post, "mute", true).await;
    set(&app, &bo, &poll, "mute", true).await;
    set(&app, &ada, &post, "mute", true).await;
    let stored = || async {
        sqlx::query_scalar::<_, i64>(
            "select count(*) from notifications where recipient_id = any($1)",
        )
        .bind(vec![bo.id, ada.id])
        .fetch_one(&app.db)
        .await
        .unwrap()
    };
    let before = stored().await;

    app.comment(&cy, &post, "Plain").await;
    app.reply(&cy, &post, &bos, "Answer").await;
    app.comment(&dee, &post, &format!("Hey {}", mention(&bo, "Bo")))
        .await;
    let edited = format!("Plans for {}", mention(&bo, "Bo"));
    send_ok(
        &app,
        ada.patch(&post_uri(&post, ""), json!({"body": edited})),
    )
    .await;
    send_ok(&app, ada.post(&post_uri(&poll, "/poll/close"))).await;

    assert_eq!(
        stored().await,
        before,
        "nothing for Bo or for Ada, the post's muted author"
    );
    // Cy, who follows, still hears.
    assert_eq!(told(&app, &cy).await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn muting_hides_what_a_post_already_told_until_unmuted(db: PgPool) {
    let Engines {
        app,
        ada,
        bo,
        cy,
        group,
        ..
    } = engines(db).await;
    let post = app.write(&ada, &group, "Plans").await;
    let other = app.write(&ada, &group, "Other").await;
    app.comment(&cy, &post, &format!("Hey {}", mention(&bo, "Bo")))
        .await;
    app.comment(&cy, &other, &format!("And {}", mention(&bo, "Bo")))
        .await;
    assert_eq!(unread(&app, &bo).await, 2);

    set(&app, &bo, &post, "mute", true).await;
    assert_eq!(told(&app, &bo).await, kinds(&[("comment_mention", "Cy")]));
    assert_eq!(unread(&app, &bo).await, 1);

    set(&app, &bo, &post, "mute", false).await;
    assert_eq!(told(&app, &bo).await.len(), 2);
    assert_eq!(unread(&app, &bo).await, 2);
}
