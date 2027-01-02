//! Faces on posts (Canopus slice 5): each post carries the last people to react
//! (`reactions.recent`) and, for those who may see who has seen it, the last people to see it
//! (`recentlySeenBy`): at most three of each, newest first, always the first page of the list
//! the button opens.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::Instant;

use axum::http::StatusCode;
use beacon_server::{reactions, views};
use common::accounts::{Call, TestApp};
use common::engagement::comment_uri;
use common::groups::{
    Person, answer, group_uri, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

/// `PUT /posts/{id}/reaction` (or a comment's) with `reaction`, as `by`: the answer, which must
/// be 200.
async fn react(app: &TestApp, by: &Person, uri: &str, reaction: &str) -> Value {
    let (status, summary) = answer(
        app.send(by.put(&format!("{uri}/reaction"), json!({"type": reaction})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{uri}: {summary}");
    summary
}

/// `DELETE /posts/{id}/reaction` (or a comment's), as `by`: the answer, which must be 200.
async fn take_back(app: &TestApp, by: &Person, uri: &str) -> Value {
    let (status, summary) = answer(app.send(by.delete(&format!("{uri}/reaction"))).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {summary}");
    summary
}

/// Records that `by` saw `post` at `seconds` past a fixed moment, straight in the database, so
/// the order is certain.
async fn saw(app: &TestApp, by: &Person, post: &Value, seconds: i32) {
    sqlx::query(
        "insert into post_views (post_id, user_id, seen_at) \
         values ($1, $2, timestamptz '2027-01-02 09:00:00+00' + make_interval(secs => $3))",
    )
    .bind(id_of(post))
    .bind(by.id)
    .bind(seconds)
    .execute(&app.db)
    .await
    .unwrap();
}

/// The IDs of a list of people.
fn face_ids(people: &Value) -> Vec<Uuid> {
    people
        .as_array()
        .unwrap_or_else(|| panic!("a list of people: {people}"))
        .iter()
        .map(id_of)
        .collect()
}

fn ids_of(people: &[&Person]) -> Vec<Uuid> {
    people.iter().map(|person| person.id).collect()
}

/// The people on the first page of "Who reacted" with `?limit=3`, as `viewer` reads it.
async fn first_reactors(app: &TestApp, viewer: &Person, post: &Value) -> Value {
    let page = app
        .read(viewer, &post_uri(post, "/reactions?limit=3"))
        .await;
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|reactor| reactor["user"].clone())
        .collect()
}

/// The people on the first page of "Seen by" with `?limit=3`, as `viewer` reads it.
async fn first_viewers(app: &TestApp, viewer: &Person, post: &Value) -> Value {
    let page = app.read(viewer, &post_uri(post, "/seen-by?limit=3")).await;
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["user"].clone())
        .collect()
}

/// Gives `person` a profile photo, straight in the database, returning its media ID.
async fn give_photo(app: &TestApp, person: &Person) -> Uuid {
    let media = Uuid::now_v7();
    sqlx::query(
        "insert into media (id, owner_id, kind, name, content_type, variant_types, size, \
                            width, height, storage_key, attached_at) \
         values ($1, $2, 'image', 'photo.jpg', 'image/jpeg', \
                 '{\"large\": \"image/jpeg\", \"thumb\": \"image/jpeg\"}', 1, 512, 512, \
                 'photos/' || $1, now())",
    )
    .bind(media)
    .bind(person.id)
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query("update users set photo_media_id = $1, photo_source = 'upload' where id = $2")
        .bind(media)
        .bind(person.id)
        .execute(&app.db)
        .await
        .unwrap();
    media
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_posts_faces_are_the_last_three_people_to_react_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let uri = post_uri(&post, "");
    // The post as everyone reads it has the same faces as the first page of "Who reacted", and
    // as the last answer.
    let check = async |what: &str, answered: &Value, expected: &[&Person]| {
        assert_eq!(face_ids(&answered["recent"]), ids_of(expected), "{what}");
        let read = app.read(&ada, &uri).await;
        assert_eq!(read["reactions"]["recent"], answered["recent"], "{what}");
        assert_eq!(
            read["reactions"]["recent"],
            first_reactors(&app, &owner, &post).await,
            "{what}: the first page of Who reacted"
        );
    };
    assert_eq!(post["reactions"]["recent"], json!([]), "a new post");
    assert_eq!(app.read(&ada, &uri).await["reactions"]["recent"], json!([]));

    check("Ada", &react(&app, &ada, &uri, "like").await, &[&ada]).await;
    check("Bea", &react(&app, &bea, &uri, "love").await, &[&bea, &ada]).await;
    let by_cy = react(&app, &cy, &uri, "like").await;
    check("Cy", &by_cy, &[&cy, &bea, &ada]).await;
    assert_eq!(
        by_cy["recent"][0],
        json!({
            "id": cy.id, "displayName": "Cy", "jobTitle": null, "department": null,
            "photo": null,
        }),
        "each face is a person as lists show them"
    );
    let changed = react(&app, &ada, &uri, "thanks").await;
    check("Ada changes hers", &changed, &[&ada, &cy, &bea]).await;
    let same = react(&app, &ada, &uri, "thanks").await;
    check("the same again", &same, &[&ada, &cy, &bea]).await;
    let pushed = react(&app, &dee, &uri, "celebrate").await;
    check(
        "a fourth pushes the oldest out",
        &pushed,
        &[&dee, &ada, &cy],
    )
    .await;
    assert_eq!(pushed["total"], 4, "the count still counts everyone");
    let gone = take_back(&app, &cy, &uri).await;
    check("Cy takes hers back", &gone, &[&dee, &ada, &bea]).await;
    assert_eq!(gone["viewerReaction"], Value::Null);
    let again = take_back(&app, &cy, &uri).await;
    check("taking back nothing", &again, &[&dee, &ada, &bea]).await;

    app.deactivate(&bea).await;
    let media = give_photo(&app, &dee).await;

    let read = app.read(&owner, &uri).await;
    assert_eq!(
        face_ids(&read["reactions"]["recent"]),
        ids_of(&[&dee, &ada, &bea]),
        "people deactivated since stay, as in the list"
    );
    assert_eq!(
        read["reactions"]["recent"][0]["photo"],
        json!({
            "thumb": format!("/api/v1/media/{media}/thumb"),
            "large": format!("/api/v1/media/{media}/large"),
        }),
        "photos come with the faces"
    );
    assert_eq!(
        read["reactions"]["recent"],
        first_reactors(&app, &owner, &post).await
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_last_three_to_see_a_post_show_only_to_those_who_may_see_who(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let gwen = app.person("Gwen", "member").await;
    let ada = app.person("Ada", "member").await;
    let mo = app.person("Mo", "member").await;
    let member = app.person("Mem", "member").await;
    let outsider = app.person("Otto", "member").await;
    let org_admin = app.person("Oda", "admin").await;
    let vi = app.person("Vi", "member").await;
    let val = app.person("Val", "member").await;
    let vic = app.person("Vic", "member").await;
    let vera = app.person("Vera", "member").await;
    // Gwen runs Engines; Ada writes in it; Mo moderates it.
    let group = app.group(&gwen, "Engines", "open").await;
    app.make_member(&group, &ada, "member").await;
    app.make_member(&group, &mo, "moderator").await;
    app.make_member(&group, &member, "member").await;
    let post = app.write(&ada, &group, "Hello").await;
    let uri = post_uri(&post, "");
    assert_eq!(post["recentlySeenBy"], json!([]), "a new post");

    let may_see_who = [
        (&ada, "the author"),
        (&gwen, "a group admin"),
        (&mo, "a group moderator"),
    ];
    let may_not = [
        (&member, "a member"),
        (&outsider, "a reader of an open group who isn't a member"),
        (&org_admin, "an organisation admin who isn't the group's"),
    ];
    for (viewer, who) in may_see_who {
        let read = app.read(viewer, &uri).await;
        assert_eq!(read["viewer"]["canSeeSeenBy"], true, "{who}");
        assert_eq!(
            read["recentlySeenBy"],
            json!([]),
            "{who}: nobody has seen it"
        );
    }

    saw(&app, &vi, &post, 1).await;
    saw(&app, &val, &post, 2).await;
    saw(&app, &vic, &post, 3).await;
    saw(&app, &vera, &post, 4).await;
    // The author seeing their own post never counts.
    let (status, _) = answer(
        app.send(
            ada.post("/api/v1/post-views")
                .json(json!({"postIds": [post["id"]]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    for (viewer, who) in may_see_who {
        let read = app.read(viewer, &uri).await;
        assert_eq!(read["seenCount"], 4, "{who}");
        assert_eq!(
            face_ids(&read["recentlySeenBy"]),
            ids_of(&[&vera, &vic, &val]),
            "{who}: the last three, newest first, never the author"
        );
        assert_eq!(
            read["recentlySeenBy"],
            first_viewers(&app, viewer, &post).await,
            "{who}: the first page of Seen by"
        );
    }
    for (viewer, who) in may_not {
        let read = app.read(viewer, &uri).await;
        assert_eq!(read["viewer"]["canSeeSeenBy"], false, "{who}");
        assert_eq!(read["seenCount"], 4, "{who}");
        assert_eq!(
            read["recentlySeenBy"],
            json!([]),
            "{who}: they may not know who"
        );
        assert_eq!(
            face_ids(&read["reactions"]["recent"]),
            Vec::<Uuid>::new(),
            "{who}"
        );
    }
    let feed = app.read(&member, &group_uri(&group, "/posts")).await;
    assert_eq!(
        feed["items"][0]["recentlySeenBy"],
        json!([]),
        "a member's feed"
    );
    let feed = app.read(&mo, &group_uri(&group, "/posts")).await;
    assert_eq!(
        face_ids(&feed["items"][0]["recentlySeenBy"]),
        ids_of(&[&vera, &vic, &val]),
        "a moderator's feed"
    );

    app.deactivate(&vic).await;
    let read = app.read(&ada, &uri).await;
    assert_eq!(read["seenCount"], 4);
    assert_eq!(
        face_ids(&read["recentlySeenBy"]),
        ids_of(&[&vera, &vic, &val]),
        "people deactivated since stay, as in the list"
    );
    assert_eq!(
        read["recentlySeenBy"],
        first_viewers(&app, &ada, &post).await
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_post_answer_carries_its_faces(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let cy = app.person("Cy", "member").await;
    let member = app.person("Mem", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    for person in [&bea, &cy, &member] {
        app.make_member(&group, person, "member").await;
    }
    let created = app.write(&ada, &group, "Hello #engines").await;
    assert_eq!(created["reactions"]["recent"], json!([]), "a created post");
    assert_eq!(created["recentlySeenBy"], json!([]), "a created post");
    let uri = post_uri(&created, "");
    react(&app, &bea, &uri, "like").await;
    react(&app, &cy, &uri, "love").await;
    saw(&app, &bea, &created, 1).await;
    saw(&app, &cy, &created, 2).await;
    let pin = app.send(ada.post(&post_uri(&created, "/pin"))).await;
    assert_eq!(pin.status(), StatusCode::OK);
    let save = app
        .send(Call::put(&post_uri(&created, "/save")).bearer(&ada.token))
        .await;
    assert_eq!(save.status(), StatusCode::OK);
    let faces = ids_of(&[&cy, &bea]);
    let check = |what: &str, item: &Value| {
        assert_eq!(item["id"], created["id"], "{what}");
        assert_eq!(face_ids(&item["reactions"]["recent"]), faces, "{what}");
        assert_eq!(face_ids(&item["recentlySeenBy"]), faces, "{what}");
    };

    check("GET /posts/{id}", &app.read(&ada, &uri).await);
    let (_, edited) = answer(
        app.send(ada.patch(&uri, json!({"body": "Edited #engines"})))
            .await,
    )
    .await;
    check("PATCH /posts/{id}", &edited);
    check(
        "home feed",
        &app.read(&ada, "/api/v1/feed").await["items"][0],
    );
    let group_feed = app.read(&ada, &group_uri(&group, "/posts")).await;
    check("group feed, pinned", &group_feed["pinned"][0]);
    let hashtag = app.read(&ada, "/api/v1/hashtags/engines/posts").await;
    check("hashtag feed", &hashtag["items"][0]);
    let saved = app.read(&ada, "/api/v1/me/saved-posts").await;
    check("saved", &saved["items"][0]);
    let (_, unpinned) = answer(app.send(ada.delete(&post_uri(&created, "/pin"))).await).await;
    check("DELETE /posts/{id}/pin", &unpinned);
    let group_feed = app.read(&ada, &group_uri(&group, "/posts")).await;
    check("group feed", &group_feed["items"][0]);

    let as_member = app.read(&member, &uri).await;
    assert_eq!(face_ids(&as_member["reactions"]["recent"]), faces);
    assert_eq!(as_member["recentlySeenBy"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_posts_counts_and_faces_come_from_one_moment(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let company = app.company_group(&owner).await;
    // The owner wrote it, so they see who has seen it.
    let post = app.write(&owner, &company, "Hello").await;
    let uri = post_uri(&post, "");
    react(&app, &ada, &uri, "like").await;
    saw(&app, &ada, &post, 1).await;

    // Polls are read after the counts and before the faces: holding their table stops the
    // answer between the two while Bea reacts and sees the post.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("lock table polls in access exclusive mode")
        .execute(&mut *held)
        .await
        .unwrap();
    let reading = send_in_background(&app, owner.get(&uri));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("insert into post_reactions (post_id, user_id, reaction) values ($1, $2, 'love')")
        .bind(id_of(&post))
        .bind(bea.id)
        .execute(&app.db)
        .await
        .unwrap();
    saw(&app, &bea, &post, 2).await;
    held.rollback().await.unwrap();
    let (status, read) = reading.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{read}");

    assert_eq!(read["reactions"]["total"], 1, "{read}");
    assert_eq!(
        face_ids(&read["reactions"]["recent"]),
        ids_of(&[&ada]),
        "the faces agree with the count: Bea came after both were read"
    );
    assert_eq!(read["seenCount"], 1, "{read}");
    assert_eq!(face_ids(&read["recentlySeenBy"]), ids_of(&[&ada]));
    let after = app.read(&owner, &uri).await;
    assert_eq!(after["reactions"]["total"], 2);
    assert_eq!(
        face_ids(&after["reactions"]["recent"]),
        ids_of(&[&bea, &ada])
    );
    assert_eq!(after["seenCount"], 2);
    assert_eq!(face_ids(&after["recentlySeenBy"]), ids_of(&[&bea, &ada]));
}

/// Sends `call` while `comments` is held, so that an answer reading engagement stops after the
/// reaction counts and before the faces; meanwhile `by` reacts to `post` and sees it, `seconds`
/// after the others. The answer, which must be 200.
async fn answered_while_someone_reacts(
    app: &TestApp,
    call: Call,
    post: &Value,
    by: &Person,
    seconds: i32,
) -> Value {
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("lock table comments in access exclusive mode")
        .execute(&mut *held)
        .await
        .unwrap();
    let answering = send_in_background(app, call);
    until_waiting_for_locks(app, 1).await;
    sqlx::query("insert into post_reactions (post_id, user_id, reaction) values ($1, $2, 'love')")
        .bind(id_of(post))
        .bind(by.id)
        .execute(&app.db)
        .await
        .unwrap();
    saw(app, by, post, seconds).await;
    held.rollback().await.unwrap();
    let (status, answer) = answering.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{answer}");
    answer
}

/// Editing, pinning and unpinning answer with the post read once the write has committed, in one
/// snapshot: read inside the write's own transaction (read committed), each statement saw
/// whatever had committed by then, so a reaction landing between the counts and the faces showed
/// up in the faces only.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edit_and_pin_answers_read_counts_and_faces_at_one_moment(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let cy = app.person("Cy", "member").await;
    let dee = app.person("Dee", "member").await;
    let company = app.company_group(&owner).await;
    // The owner wrote it, so they see who has seen it, and may pin it.
    let post = app.write(&owner, &company, "Hello").await;
    let uri = post_uri(&post, "");
    react(&app, &ada, &uri, "like").await;
    saw(&app, &ada, &post, 1).await;

    let edit = owner.patch(&uri, json!({"body": "Hello, edited"}));
    let edited = answered_while_someone_reacts(&app, edit, &post, &bea, 2).await;
    assert_eq!(edited["body"], "Hello, edited", "{edited}");
    let pinned =
        answered_while_someone_reacts(&app, owner.post(&post_uri(&post, "/pin")), &post, &cy, 3)
            .await;
    assert_eq!(pinned["pinned"], true, "{pinned}");
    let unpinned =
        answered_while_someone_reacts(&app, owner.delete(&post_uri(&post, "/pin")), &post, &dee, 4)
            .await;
    assert_eq!(unpinned["pinned"], false, "{unpinned}");

    // Each answer's faces agree with its counts: whoever reacted meanwhile came after both.
    let engagement = |answer: &Value| {
        json!({
            "total": answer["reactions"]["total"],
            "recent": face_ids(&answer["reactions"]["recent"]),
            "seenCount": answer["seenCount"],
            "recentlySeenBy": face_ids(&answer["recentlySeenBy"]),
        })
    };
    let before = |people: &[&Person]| {
        json!({
            "total": people.len(),
            "recent": ids_of(people),
            "seenCount": people.len(),
            "recentlySeenBy": ids_of(people),
        })
    };
    assert_eq!(
        [
            engagement(&edited),
            engagement(&pinned),
            engagement(&unpinned)
        ],
        [
            before(&[&ada]),
            before(&[&bea, &ada]),
            before(&[&cy, &bea, &ada])
        ],
        "edited, pinned, unpinned"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_and_their_reaction_answers_have_no_faces(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let comment = app.comment(&owner, &post, "First").await;
    assert_eq!(comment["reactions"].get("recent"), None, "{comment}");
    let uri = comment_uri(&comment, "");

    let set = react(&app, &ada, &uri, "love").await;
    assert_eq!(set.get("recent"), None, "{set}");
    assert_eq!(set["total"], 1);
    let taken_back = take_back(&app, &ada, &uri).await;
    assert_eq!(taken_back.get("recent"), None, "{taken_back}");
    react(&app, &ada, &uri, "like").await;
    let page = app.read(&ada, &post_uri(&post, "/comments")).await;
    assert_eq!(page["items"][0]["reactions"].get("recent"), None);
    assert_eq!(page["items"][0]["reactions"]["total"], 1);
    let post = app.read(&ada, &post_uri(&post, "")).await;
    assert_eq!(
        post["reactions"]["recent"],
        json!([]),
        "a comment's reactions aren't the post's"
    );
}

/// Adds `people` sample people as `owner` and waits until they're there.
async fn add_sample_data(app: &TestApp, owner: &Person, people: u32) {
    const URI: &str = "/api/v1/admin/sample-data";
    let (status, body) = answer(
        app.send(owner.post(URI).json(json!({"people": people})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let started = Instant::now();
    loop {
        let body = app.read(owner, URI).await;
        match body["state"].as_str() {
            Some("ready") => return,
            Some("adding") => {}
            _ => panic!("sample data didn't add: {body}"),
        }
        assert!(started.elapsed().as_secs() < 300, "still adding");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// Times a feed page and the faces' two queries, and prints their plans, on the sample
/// organisation (3,000 people), for the plan's Performance section.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "slow: run with --ignored --nocapture to see the query plans"]
async fn post_faces_query_plans(db: PgPool) {
    let app = TestApp::with_state(
        beacon_server::AppState::for_tests().with_sample_data(true),
        db,
    );
    let owner = app.organisation().await;
    add_sample_data(&app, &owner, 3000).await;
    for table in ["users", "posts", "post_reactions", "post_views"] {
        sqlx::query(AssertSqlSafe(format!("analyze {table}")))
            .execute(&app.db)
            .await
            .unwrap();
    }
    let (reactions_total, views_total): (i64, i64) = sqlx::query_as(
        "select (select count(*) from post_reactions), (select count(*) from post_views)",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    println!("sample organisation: {reactions_total} post reactions, {views_total} post views");

    // A page of 20: the 19 newest posts and the most seen one (the company group's, with a
    // thousand views or so).
    let most_seen: (Uuid, i64) = sqlx::query_as(
        "select post_id, count(*) from post_views group by post_id order by 2 desc limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    println!("most seen post: {} views", most_seen.1);
    let mut page: Vec<Uuid> =
        sqlx::query_scalar("select id from posts order by created_at desc limit 19")
            .fetch_all(&app.db)
            .await
            .unwrap();
    page.push(most_seen.0);

    let uri = "/api/v1/feed?limit=20";
    app.read(&owner, uri).await;
    let started = Instant::now();
    for _ in 0..20 {
        app.read(&owner, uri).await;
    }
    println!(
        "home feed of 20, as the owner: {:?} a request",
        started.elapsed() / 20
    );
    // What the faces add to a page's JSON, for the owner (who sees the company group's viewers).
    let feed = app.read(&owner, uri).await;
    let items = feed["items"].as_array().unwrap();
    let bytes = |value: &Value| serde_json::to_string(value).unwrap().len();
    let faces: usize = items
        .iter()
        .map(|post| bytes(&post["reactions"]["recent"]) + bytes(&post["recentlySeenBy"]))
        .sum();
    let people: usize = items
        .iter()
        .map(|post| {
            post["reactions"]["recent"].as_array().unwrap().len()
                + post["recentlySeenBy"].as_array().unwrap().len()
        })
        .sum();
    println!(
        "a page of {} posts: {} bytes, {faces} of them faces ({people} people, {} bytes a post)",
        items.len(),
        bytes(&feed),
        faces / items.len().max(1)
    );

    for (label, sql) in [
        ("reactions.recent", reactions::RECENT_SQL),
        ("recentlySeenBy", views::RECENT_SQL),
    ] {
        let plan: Vec<String> =
            sqlx::query_scalar(AssertSqlSafe(format!("explain (analyze, buffers) {sql}")))
                .bind(&page)
                .bind(3_i64)
                .fetch_all(&app.db)
                .await
                .unwrap();
        println!("\n{label}, a page of 20:\n{}", plan.join("\n"));
    }
}
