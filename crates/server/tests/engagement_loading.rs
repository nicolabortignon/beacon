//! Posts carry their engagement (reactions, comment and view counts, polls, the new viewer
//! flags, and the faces of the last people to react and to see them) in every answer, loaded
//! for a whole page at once: a feed page of 50 posts takes as many queries as a page of 5.
//!
//! Queries are counted from the statements sqlx logs, so this binary's tests all record
//! `sqlx::query` at debug level.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use beacon_server::{reactions, views};
use common::accounts::{Call, TestApp};
use common::engagement::{REACTIONS, counts};
use common::groups::{Person, answer, group_uri, post_uri};
use common::{record_log_levels_with, record_logs_with};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// What the recorder listens to: each SQL statement sqlx runs.
const STATEMENTS: &str = "sqlx::query=debug";

/// Seeded engagement of post number `n`.
struct Seeded {
    reactions: Vec<(&'static str, i64)>,
    viewer_reaction: Option<&'static str>,
    comments: i64,
    views: i64,
    poll: bool,
}

fn seeded(n: usize) -> Seeded {
    let reactors = n % 4;
    let mut reactions: Vec<(&'static str, i64)> = Vec::new();
    for person in 0..reactors {
        let reaction = REACTIONS[(n + person) % REACTIONS.len()];
        match reactions.iter_mut().find(|(named, _)| *named == reaction) {
            Some((_, count)) => *count += 1,
            None => reactions.push((reaction, 1)),
        }
    }
    let viewer_reaction = (n % 2 == 0).then_some("love");
    if let Some(reaction) = viewer_reaction {
        match reactions.iter_mut().find(|(named, _)| *named == reaction) {
            Some((_, count)) => *count += 1,
            None => reactions.push((reaction, 1)),
        }
    }
    Seeded {
        reactions,
        viewer_reaction,
        // Each top-level comment has one reply.
        comments: 2 * (n % 3) as i64,
        views: (n % 5) as i64,
        poll: n % 7 == 0,
    }
}

/// `$N` seconds past a fixed moment, in SQL: the times seeded reactions and views carry, so
/// their order is certain.
macro_rules! at {
    ($n:literal) => {
        concat!(
            "timestamptz '2027-01-02 09:00:00+00' + make_interval(secs => $",
            $n,
            ")"
        )
    };
}

/// The people on post number `n`'s faces: its last three reactors, newest first (`people` react
/// in order, then `viewer`), and its last three viewers, newest first.
fn faces(n: usize, people: &[Person], viewer: &Person) -> (Vec<Uuid>, Vec<Uuid>) {
    let expected = seeded(n);
    let mut reactors: Vec<Uuid> = people.iter().take(n % 4).map(|person| person.id).collect();
    if expected.viewer_reaction.is_some() {
        reactors.push(viewer.id);
    }
    let seen: Vec<Uuid> = people.iter().take(n % 5).map(|person| person.id).collect();
    let newest = |ids: Vec<Uuid>| ids.into_iter().rev().take(3).collect();
    (newest(reactors), newest(seen))
}

fn face_ids(people: &Value) -> Vec<Uuid> {
    people
        .as_array()
        .unwrap_or_else(|| panic!("a list of people: {people}"))
        .iter()
        .map(|person| person["id"].as_str().unwrap().parse().unwrap())
        .collect()
}

async fn run(app: &TestApp, sql: &'static str, binds: &[Uuid]) {
    let mut query = sqlx::query(sql);
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(&app.db).await.unwrap();
}

/// Seeds `count` posts by `author` in `group`, each with the engagement [`seeded`] describes:
/// reactions from `people` and from `viewer`, comments with replies (and, to be ignored, a
/// deleted reply and a deleted thread), views from `people`, and on some a poll `people[0]`
/// voted in. Returns the posts' IDs, oldest first.
async fn seed(
    app: &TestApp,
    author: &Person,
    group: &Value,
    people: &[Person],
    viewer: &Person,
    count: usize,
) -> Vec<Uuid> {
    let posts = app.seed_posts(author, group, count).await;
    for (n, post) in posts.iter().enumerate() {
        let expected = seeded(n);
        for (person, reactor) in people.iter().enumerate().take(n % 4) {
            sqlx::query(concat!(
                "insert into post_reactions (post_id, user_id, reaction, created_at) \
                 values ($1, $2, $3, ",
                at!(4),
                ")"
            ))
            .bind(post)
            .bind(reactor.id)
            .bind(REACTIONS[(n + person) % REACTIONS.len()])
            .bind(person as i32)
            .execute(&app.db)
            .await
            .unwrap();
        }
        if let Some(reaction) = expected.viewer_reaction {
            sqlx::query(concat!(
                "insert into post_reactions (post_id, user_id, reaction, created_at) \
                 values ($1, $2, $3, ",
                at!(4),
                ")"
            ))
            .bind(post)
            .bind(viewer.id)
            .bind(reaction)
            .bind(10_i32)
            .execute(&app.db)
            .await
            .unwrap();
        }
        for _ in 0..n % 3 {
            let comment = Uuid::now_v7();
            run(
                app,
                "insert into comments (id, post_id, author_id, body) values ($1, $2, $3, 'Hi')",
                &[comment, *post, author.id],
            )
            .await;
            run(
                app,
                "insert into comments (post_id, parent_id, author_id, body) \
                 values ($1, $2, $3, 'Reply')",
                &[*post, comment, author.id],
            )
            .await;
            run(
                app,
                "insert into comments (post_id, parent_id, author_id, body, deleted_at) \
                 values ($1, $2, $3, 'Deleted reply', now())",
                &[*post, comment, author.id],
            )
            .await;
        }
        // A deleted thread: neither it nor its reply counts.
        let gone = Uuid::now_v7();
        run(
            app,
            "insert into comments (id, post_id, author_id, body, deleted_at) \
             values ($1, $2, $3, 'Gone', now())",
            &[gone, *post, author.id],
        )
        .await;
        run(
            app,
            "insert into comments (post_id, parent_id, author_id, body) \
             values ($1, $2, $3, 'Hidden reply')",
            &[*post, gone, author.id],
        )
        .await;
        for (order, person) in people.iter().enumerate().take(n % 5) {
            sqlx::query(concat!(
                "insert into post_views (post_id, user_id, seen_at) values ($1, $2, ",
                at!(3),
                ")"
            ))
            .bind(post)
            .bind(person.id)
            .bind(order as i32)
            .execute(&app.db)
            .await
            .unwrap();
        }
        if expected.poll {
            run(
                app,
                "insert into polls (post_id, multiple_choice) values ($1, false)",
                &[*post],
            )
            .await;
            let yes = Uuid::now_v7();
            run(
                app,
                "insert into poll_options (id, post_id, position, text) values ($1, $2, 0, 'Yes')",
                &[yes, *post],
            )
            .await;
            run(
                app,
                "insert into poll_options (post_id, position, text) values ($1, 1, 'No')",
                &[*post],
            )
            .await;
            run(
                app,
                "insert into poll_votes (option_id, post_id, user_id) values ($1, $2, $3)",
                &[yes, *post, people[0].id],
            )
            .await;
        }
    }
    posts
}

/// `GET uri` as `viewer`: the page, and how many statements answering it took.
async fn page_and_statements(app: &TestApp, viewer: &Person, uri: &str) -> (Value, usize) {
    let logs = record_log_levels_with(STATEMENTS);
    let (status, page) = answer(app.send(viewer.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {page}");
    (page, logs.count(tracing::Level::DEBUG))
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_feed_page_of_50_posts_loads_its_engagement_in_as_many_queries_as_5(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let mut people = Vec::new();
    for n in 0..4 {
        people.push(app.person(&format!("Person {n}"), "member").await);
    }
    let company = app.company_group(&owner).await;
    let posts = seed(&app, &owner, &company, &people, &ada, 50).await;

    let (small, small_statements) = page_and_statements(&app, &ada, "/api/v1/feed?limit=5").await;
    let (full, full_statements) = page_and_statements(&app, &ada, "/api/v1/feed?limit=50").await;
    // The author sees who has seen each post, so their pages also read the last viewers.
    let (_, small_as_author) = page_and_statements(&app, &owner, "/api/v1/feed?limit=5").await;
    let (by_author, full_as_author) =
        page_and_statements(&app, &owner, "/api/v1/feed?limit=50").await;
    println!(
        "statements for a feed page: a member {small_statements} (5 posts), \
         {full_statements} (50); the author {small_as_author} (5), {full_as_author} (50)"
    );

    assert_eq!(small["items"].as_array().unwrap().len(), 5);
    assert_eq!(full["items"].as_array().unwrap().len(), 50);
    // Pages without polls skip the options query, so the small page has a poll too.
    assert!(
        small["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|post| post["poll"].is_object()),
        "both pages load polls"
    );
    assert!(small_statements > 0, "the recorder hears sqlx");
    assert_eq!(
        full_statements, small_statements,
        "no query per post: 50 posts took {full_statements} statements, 5 took {small_statements}"
    );
    assert_eq!(
        full_as_author, small_as_author,
        "no query per post for the author either: 50 posts took {full_as_author} statements, \
         5 took {small_as_author}"
    );
    assert_eq!(
        full_as_author,
        full_statements + 1,
        "the author's page adds one query, for the last viewers of every post at once"
    );
    // Newest first: the last seeded post comes first.
    for (item, (n, id)) in full["items"]
        .as_array()
        .unwrap()
        .iter()
        .zip(posts.iter().enumerate().rev())
    {
        let expected = seeded(n);
        assert_eq!(item["id"], json!(id), "post {n}");
        let total: i64 = expected.reactions.iter().map(|(_, count)| count).sum();
        let (reactors, _) = faces(n, &people, &ada);
        assert_eq!(face_ids(&item["reactions"]["recent"]), reactors, "post {n}");
        let mut reactions = item["reactions"].clone();
        reactions.as_object_mut().unwrap().remove("recent");
        assert_eq!(
            reactions,
            json!({
                "counts": counts(&expected.reactions),
                "total": total,
                "viewerReaction": expected.viewer_reaction,
            }),
            "post {n}"
        );
        assert_eq!(
            item["recentlySeenBy"],
            json!([]),
            "post {n}: a member may not see who has seen it"
        );
        assert_eq!(item["commentCount"], expected.comments, "post {n}");
        assert_eq!(item["seenCount"], expected.views, "post {n}");
        if expected.poll {
            let poll = &item["poll"];
            assert_eq!(poll["voterCount"], 1, "post {n}");
            let votes: Vec<i64> = poll["options"]
                .as_array()
                .unwrap()
                .iter()
                .map(|option| option["voteCount"].as_i64().unwrap())
                .collect();
            assert_eq!(votes, [1, 0], "post {n}");
            assert_eq!(poll["viewerVotes"], json!([]), "post {n}");
            assert_eq!(poll["viewer"], json!({"canVote": true, "canClose": false}));
        } else {
            assert_eq!(item["poll"], Value::Null, "post {n}");
        }
        assert_eq!(
            item["viewer"],
            json!({
                "canEdit": false, "canDelete": false, "canPin": false,
                "canComment": true, "canReact": true, "canSeeSeenBy": false,
                "saved": false, "following": false, "muted": false,
            }),
            "post {n}: a member of the company group"
        );
    }
    for (item, (n, id)) in by_author["items"]
        .as_array()
        .unwrap()
        .iter()
        .zip(posts.iter().enumerate().rev())
    {
        assert_eq!(item["id"], json!(id), "post {n}");
        assert_eq!(item["viewer"]["canSeeSeenBy"], true, "post {n}");
        let (reactors, seen) = faces(n, &people, &ada);
        assert_eq!(face_ids(&item["reactions"]["recent"]), reactors, "post {n}");
        assert_eq!(face_ids(&item["recentlySeenBy"]), seen, "post {n}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_page_nobody_reacted_to_or_saw_looks_for_no_faces(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let posts = app.seed_posts(&owner, &company, 5).await;
    // The owner wrote the posts, so may see who has seen them: only the missing views spare
    // that query.
    let text = record_logs_with(STATEMENTS);
    let (quiet, quiet_statements) = page_and_statements(&app, &owner, "/api/v1/feed").await;
    assert_eq!(quiet["items"].as_array().unwrap().len(), 5);
    assert_eq!(quiet["items"][0]["viewer"]["canSeeSeenBy"], true);
    assert_eq!(text.count(reactions::RECENT_SQL), 0, "nobody reacted");
    assert_eq!(text.count(views::RECENT_SQL), 0, "nobody has seen them");

    sqlx::query("insert into post_reactions (post_id, user_id, reaction) values ($1, $2, 'like')")
        .bind(posts[0])
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("insert into post_views (post_id, user_id) values ($1, $2)")
        .bind(posts[1])
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    let text = record_logs_with(STATEMENTS);
    let (_, busy_statements) = page_and_statements(&app, &owner, "/api/v1/feed").await;
    assert_eq!(
        text.count(reactions::RECENT_SQL),
        1,
        "one post has a reaction"
    );
    assert_eq!(text.count(views::RECENT_SQL), 1, "one post has been seen");
    assert_eq!(
        busy_statements,
        quiet_statements + 2,
        "the faces' two queries are all a reaction and a view add"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_post_answer_carries_its_engagement(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let people = vec![
        app.person("Person 0", "member").await,
        app.person("Person 1", "member").await,
        app.person("Person 2", "member").await,
        app.person("Person 3", "member").await,
    ];
    let group = app.group(&ada, "Engines", "open").await;
    // Post 14, the newest, has a poll, reactions (Ada's among them), comments and views. It's
    // Ada's, so she may see who has seen it.
    let posts = seed(&app, &ada, &group, &people, &ada, 15).await;
    let post = json!({"id": posts[14]});
    sqlx::query("insert into post_hashtags (post_id, tag) values ($1, 'engines')")
        .bind(posts[14])
        .execute(&app.db)
        .await
        .unwrap();
    let pin = app.send(ada.post(&post_uri(&post, "/pin"))).await;
    assert_eq!(pin.status(), StatusCode::OK);
    // Ada saved it; written straight in the database, it has no subscriptions.
    let save = app
        .send(Call::put(&post_uri(&post, "/save")).bearer(&ada.token))
        .await;
    assert_eq!(save.status(), StatusCode::OK);
    let expected = seeded(14);
    assert!(expected.poll && expected.comments > 0 && expected.views > 0);
    let (reactors, seen) = faces(14, &people, &ada);
    assert!(!reactors.is_empty() && !seen.is_empty());
    let check = |what: &str, item: &Value| {
        assert_eq!(item["id"], post["id"], "{what}");
        assert_eq!(item["commentCount"], expected.comments, "{what}");
        assert_eq!(item["seenCount"], expected.views, "{what}");
        assert_eq!(item["reactions"]["viewerReaction"], "love", "{what}");
        assert_eq!(face_ids(&item["reactions"]["recent"]), reactors, "{what}");
        assert_eq!(face_ids(&item["recentlySeenBy"]), seen, "{what}");
        assert_eq!(item["poll"]["voterCount"], 1, "{what}");
        assert_eq!(
            item["viewer"],
            json!({
                "canEdit": true, "canDelete": true, "canPin": true,
                "canComment": true, "canReact": true, "canSeeSeenBy": true,
                "saved": true, "following": false, "muted": false,
            }),
            "{what}"
        );
    };

    let single = app.read(&ada, &post_uri(&post, "")).await;
    check("GET /posts/{id}", &single);
    let (_, edited) = answer(
        app.send(ada.patch(&post_uri(&post, ""), json!({"body": "Edited #engines"})))
            .await,
    )
    .await;
    check("PATCH /posts/{id}", &edited);
    let home = app.read(&ada, "/api/v1/feed").await;
    check("home feed", &home["items"][0]);
    let group_feed = app.read(&ada, &group_uri(&group, "/posts")).await;
    check("group feed, pinned", &group_feed["pinned"][0]);
    let hashtag = app.read(&ada, "/api/v1/hashtags/engines/posts").await;
    check("hashtag feed", &hashtag["items"][0]);
    let (_, unpinned) = answer(app.send(ada.delete(&post_uri(&post, "/pin"))).await).await;
    check("DELETE /posts/{id}/pin", &unpinned);
    let outsider = app.person("Otto", "member").await;
    let as_outsider = app.read(&outsider, &post_uri(&post, "")).await;
    assert_eq!(as_outsider["commentCount"], expected.comments);
    assert_eq!(as_outsider["seenCount"], expected.views);
    assert_eq!(as_outsider["reactions"]["viewerReaction"], Value::Null);
    assert_eq!(face_ids(&as_outsider["reactions"]["recent"]), reactors);
    assert_eq!(as_outsider["recentlySeenBy"], json!([]));
    assert_eq!(
        as_outsider["viewer"],
        json!({
            "canEdit": false, "canDelete": false, "canPin": false,
            "canComment": false, "canReact": false, "canSeeSeenBy": false,
            "saved": false, "following": false, "muted": false,
        }),
        "a non-member of an open group reads but may not take part"
    );
}
