//! Deleted groups (Fomalhaut part 2) are hidden from everyone, everywhere: every endpoint that
//! names one, one of its posts or anything attached to them answers exactly as for a group that
//! doesn't exist, to its members and admins and to the organisation's owners and admins alike;
//! lists, feeds, search, hashtags, saved posts and notifications leave it out. Restoring it
//! brings all of it back. One test per surface, as the plan's Surfaces table lists them (the
//! console, the audit log and realtime are tested with their own modules).
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{HeaderName, StatusCode};
use beacon_server::jobs;
use common::accounts::{Call, TestApp};
use common::engagement::{comment_uri, from_now};
use common::groups::{Person, answer, group_uri, id_of, post_uri};
use common::media::{PDF, media_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::Duration;
use uuid::Uuid;

/// Deletes `group` from the console as `by`, typing its name.
async fn delete(app: &TestApp, by: &Person, group: &Value) {
    let (status, body) = answer(
        app.send(
            by.post(&format!("/api/v1/admin/groups/{}/delete", id_of(group)))
                .json(json!({"confirmName": group["name"]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_ne!(body["deletedAt"], Value::Null);
}

/// Restores `group` from the console as `by`.
async fn restore(app: &TestApp, by: &Person, group: &Value) {
    let (status, body) = answer(
        app.send(by.post(&format!("/api/v1/admin/groups/{}/restore", id_of(group))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["deletedAt"], Value::Null);
}

/// The answer to `GET` of a group that doesn't exist, as `by` gets it.
async fn no_such_group(app: &TestApp, by: &Person) -> (StatusCode, Value) {
    let nothing = answer(
        app.send(by.get(&format!("/api/v1/groups/{}", Uuid::now_v7())))
            .await,
    )
    .await;
    assert_eq!(nothing.0, StatusCode::NOT_FOUND);
    nothing
}

/// `GET uri` as `by`, which must answer 200.
async fn read(app: &TestApp, by: &Person, uri: &str) -> Value {
    let (status, body) = answer(app.send(by.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    body
}

/// The `field` of each item in `page["items"]` (or of `key`'s list).
fn each(page: &Value, key: &str, field: &str) -> Vec<String> {
    page[key]
        .as_array()
        .unwrap_or_else(|| panic!("a list in {key}: {page}"))
        .iter()
        .map(|item| {
            field
                .split('.')
                .fold(item, |value, part| &value[part])
                .as_str()
                .unwrap_or_else(|| panic!("{field} in {item}"))
                .to_owned()
        })
        .collect()
}

fn id(value: &Value) -> String {
    value["id"].as_str().expect("an id").to_owned()
}

fn mention(person: &Person, name: &str) -> String {
    format!("@[{name}](user:{})", person.id)
}

/// A group with something of everything in it, and the people around it.
struct World {
    owner: Person,
    org_admin: Person,
    /// The group's admin, who created it.
    ada: Person,
    /// A member.
    grace: Person,
    /// Someone outside the group, who could read it while it's open.
    otto: Person,
    group: Value,
    /// A poll mentioning Grace, pinned, tagged #walrus, with a comment and a reply.
    post: Value,
    comment: Value,
    reply: Value,
    request: Uuid,
}

impl World {
    async fn new(app: &TestApp) -> Self {
        let owner = app.organisation().await;
        let org_admin = app.person("Ann Admin", "admin").await;
        let ada = app.person("Ada", "member").await;
        let grace = app.person("Grace", "member").await;
        let otto = app.person("Otto", "member").await;
        let asker = app.person("Asa", "member").await;
        let group = app.group(&ada, "Walrus club", "open").await;
        app.make_member(&group, &grace, "member").await;
        let post = app
            .write_poll(
                &ada,
                &group,
                &format!("Walrus #walrus lunch? {}", mention(&grace, "Grace")),
                json!({"options": ["Pizza", "Salad"]}),
            )
            .await;
        let comment = app.comment(&grace, &post, "Walrus pizza, surely").await;
        let reply = app.reply(&ada, &post, &comment, "Agreed").await;
        for call in [
            ada.post(&post_uri(&post, "/pin")),
            grace.put(&post_uri(&post, "/reaction"), json!({"type": "like"})),
            grace.put(
                &post_uri(&post, "/poll/votes"),
                json!({"optionIds": [post["poll"]["options"][0]["id"]]}),
            ),
            grace.put(&post_uri(&post, "/save"), json!({})),
            otto.put(&post_uri(&post, "/save"), json!({})),
        ] {
            let (status, body) = answer(app.send(call).await).await;
            assert!(status.is_success(), "{status}: {body}");
        }
        // Closed groups take requests; put one in directly, so probes meet one that could be
        // decided.
        let request: Uuid = sqlx::query_scalar(
            "insert into group_join_requests (group_id, user_id) values ($1, $2) returning id",
        )
        .bind(id_of(&group))
        .bind(asker.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
        Self {
            owner,
            org_admin,
            ada,
            grace,
            otto,
            group,
            post,
            comment,
            reply,
            request,
        }
    }

    fn option(&self) -> String {
        self.post["poll"]["options"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// Every request that names the group, its post, comment or request, labelled.
    fn calls(&self, by: &Person) -> Vec<(String, Call)> {
        let (group, post) = (&self.group, &self.post);
        let approve = format!("/join-requests/{}/approve", self.request);
        let decline = format!("/join-requests/{}/decline", self.request);
        let grace = format!("/members/{}", self.grace.id);
        let own = format!("/members/{}", by.id);
        let voters = format!("/poll/options/{}/voters", self.option());
        let group_calls = vec![
            ("GET", String::new(), by.get(&group_uri(group, ""))),
            (
                "PATCH",
                String::new(),
                by.patch(&group_uri(group, ""), json!({"name": "Mine now"})),
            ),
            (
                "POST",
                "/archive".into(),
                by.post(&group_uri(group, "/archive")),
            ),
            (
                "POST",
                "/unarchive".into(),
                by.post(&group_uri(group, "/unarchive")),
            ),
            ("POST", "/join".into(), by.post(&group_uri(group, "/join"))),
            (
                "DELETE",
                "/join-request".into(),
                by.delete(&group_uri(group, "/join-request")),
            ),
            (
                "GET",
                "/join-requests".into(),
                by.get(&group_uri(group, "/join-requests")),
            ),
            (
                "POST",
                approve.clone(),
                by.post(&group_uri(group, &approve)),
            ),
            (
                "POST",
                decline.clone(),
                by.post(&group_uri(group, &decline)),
            ),
            (
                "GET",
                "/members".into(),
                by.get(&group_uri(group, "/members")),
            ),
            (
                "POST",
                "/members".into(),
                by.post(&group_uri(group, "/members"))
                    .json(json!({"userIds": [self.otto.id]})),
            ),
            (
                "PATCH",
                grace.clone(),
                by.patch(&group_uri(group, &grace), json!({"role": "moderator"})),
            ),
            (
                "DELETE",
                grace.clone(),
                by.delete(&group_uri(group, &grace)),
            ),
            ("DELETE", own.clone(), by.delete(&group_uri(group, &own))),
            ("GET", "/posts".into(), by.get(&group_uri(group, "/posts"))),
            (
                "POST",
                "/posts".into(),
                by.post(&group_uri(group, "/posts"))
                    .json(json!({"body": "Still here?"})),
            ),
        ]
        .into_iter()
        .map(|(method, rest, call)| (format!("{method} /groups/{{id}}{rest}"), call));
        let post_calls = vec![
            ("GET", "", by.get(&post_uri(post, ""))),
            (
                "PATCH",
                "",
                by.patch(&post_uri(post, ""), json!({"body": "Edited"})),
            ),
            ("DELETE", "", by.delete(&post_uri(post, ""))),
            ("POST", "/pin", by.post(&post_uri(post, "/pin"))),
            ("DELETE", "/pin", by.delete(&post_uri(post, "/pin"))),
            ("GET", "/comments", by.get(&post_uri(post, "/comments"))),
            (
                "POST",
                "/comments",
                by.post(&post_uri(post, "/comments"))
                    .json(json!({"body": "Me too"})),
            ),
            ("GET", "/reactions", by.get(&post_uri(post, "/reactions"))),
            (
                "PUT",
                "/reaction",
                by.put(&post_uri(post, "/reaction"), json!({"type": "sad"})),
            ),
            (
                "DELETE",
                "/reaction",
                by.delete(&post_uri(post, "/reaction")),
            ),
            (
                "PUT",
                "/poll/votes",
                by.put(
                    &post_uri(post, "/poll/votes"),
                    json!({"optionIds": [self.option()]}),
                ),
            ),
            (
                "DELETE",
                "/poll/votes",
                by.delete(&post_uri(post, "/poll/votes")),
            ),
            (
                "POST",
                "/poll/close",
                by.post(&post_uri(post, "/poll/close")),
            ),
            ("GET", "/poll/voters", by.get(&post_uri(post, &voters))),
            ("GET", "/seen-by", by.get(&post_uri(post, "/seen-by"))),
            ("PUT", "/save", by.put(&post_uri(post, "/save"), json!({}))),
            ("DELETE", "/save", by.delete(&post_uri(post, "/save"))),
            (
                "PUT",
                "/follow",
                by.put(&post_uri(post, "/follow"), json!({})),
            ),
            ("DELETE", "/follow", by.delete(&post_uri(post, "/follow"))),
            ("PUT", "/mute", by.put(&post_uri(post, "/mute"), json!({}))),
            ("DELETE", "/mute", by.delete(&post_uri(post, "/mute"))),
            (
                "POST",
                "/report",
                by.post(&post_uri(post, "/report"))
                    .json(json!({"reason": "spam"})),
            ),
        ]
        .into_iter()
        .map(|(method, rest, call)| (format!("{method} /posts/{{id}}{rest}"), call));
        let comment_calls = vec![
            (
                "GET",
                "/replies",
                by.get(&comment_uri(&self.comment, "/replies")),
            ),
            (
                "PATCH",
                "",
                by.patch(&comment_uri(&self.comment, ""), json!({"body": "Edited"})),
            ),
            ("DELETE", "", by.delete(&comment_uri(&self.reply, ""))),
            (
                "GET",
                "/reactions",
                by.get(&comment_uri(&self.comment, "/reactions")),
            ),
            (
                "PUT",
                "/reaction",
                by.put(
                    &comment_uri(&self.comment, "/reaction"),
                    json!({"type": "love"}),
                ),
            ),
            (
                "DELETE",
                "/reaction",
                by.delete(&comment_uri(&self.comment, "/reaction")),
            ),
            (
                "POST",
                "/report",
                by.post(&comment_uri(&self.comment, "/report"))
                    .json(json!({"reason": "spam"})),
            ),
        ]
        .into_iter()
        .map(|(method, rest, call)| (format!("{method} /comments/{{id}}{rest}"), call));
        let seen = (
            "POST /feed/seen".to_owned(),
            by.post("/api/v1/feed/seen")
                .json(json!({"postId": post["id"]})),
        );
        group_calls
            .chain(post_calls)
            .chain(comment_calls)
            .chain([seen])
            .collect()
    }

    /// What the group holds now, to check that nothing changed behind the 404s.
    async fn state(&self, app: &TestApp) -> Value {
        let row: (
            String,
            i64,
            Option<String>,
            i64,
            i64,
            i64,
            i64,
            i64,
            String,
            bool,
        ) = sqlx::query_as(
            "select g.name, \
                        (select count(*) from group_members where group_id = g.id), \
                        (select role from group_members where group_id = g.id and user_id = $2), \
                        (select count(*) from posts where group_id = g.id and deleted_at is null), \
                        (select count(*) from comments c join posts p on p.id = c.post_id \
                         where p.group_id = g.id and c.deleted_at is null), \
                        (select count(*) from post_reactions where post_id = $3), \
                        (select count(*) from poll_votes where post_id = $3), \
                        (select count(*) from saved_posts where post_id = $3), \
                        (select status from group_join_requests where id = $4), \
                        (select pinned_at is not null from posts where id = $3) \
                 from groups g where g.id = $1",
        )
        .bind(id_of(&self.group))
        .bind(self.grace.id)
        .bind(id_of(&self.post))
        .bind(self.request)
        .fetch_one(&app.db)
        .await
        .unwrap();
        let reports: i64 = sqlx::query_scalar(
            "select count(*) from content_reports r join moderation_cases mc on mc.id = r.case_id \
             where mc.group_id = $1",
        )
        .bind(id_of(&self.group))
        .fetch_one(&app.db)
        .await
        .unwrap();
        json!({"group": row, "reports": reports})
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_endpoint_answers_404_for_a_deleted_group(db: PgPool) {
    let app = TestApp::new(db);
    let world = World::new(&app).await;
    let before = world.state(&app).await;
    delete(&app, &world.owner, &world.group).await;

    // Its own admin and members too, and the owner who deleted it.
    for person in [
        &world.ada,
        &world.grace,
        &world.otto,
        &world.owner,
        &world.org_admin,
    ] {
        let nothing = no_such_group(&app, person).await;
        for (label, call) in world.calls(person) {
            let (status, problem) = answer(app.send(call).await).await;
            assert_eq!(
                (status, &problem),
                (nothing.0, &nothing.1),
                "{label} as {}",
                person.id
            );
        }
        // Reporting views of its post reveals nothing, and counts nothing.
        let report = person
            .post("/api/v1/post-views")
            .json(json!({"postIds": [world.post["id"]]}));
        assert_eq!(app.send(report).await.status(), StatusCode::NO_CONTENT);
    }
    assert_eq!(world.state(&app).await, before, "nothing changed");
    let views: i64 = sqlx::query_scalar("select count(*) from post_views where post_id = $1")
        .bind(id_of(&world.post))
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(views, 0, "no view was counted");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_replayed_after_deletion_is_not_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Design", "open").await;
    let posting = || {
        ada.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Once"}))
            .header(HeaderName::from_static("idempotency-key"), "compose-1")
    };
    let (status, _) = answer(app.send(posting()).await).await;
    assert_eq!(status, StatusCode::CREATED);
    delete(&app, &owner, &group).await;

    let nothing = no_such_group(&app, &ada).await;
    let (status, problem) = answer(app.send(posting()).await).await;
    assert_eq!(
        (status, problem),
        nothing,
        "the earlier post isn't given back"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_groups_attachments_are_not_served(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Design", "open").await;
    let report = app.upload(&ada, "report.pdf", PDF).await;
    let (status, post) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "Notes", "attachments": [{"id": report["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    for person in [&ada, &owner] {
        let served = app.send(person.get(&media_uri(&report, "full"))).await;
        assert_eq!(served.status(), StatusCode::OK);
    }

    delete(&app, &owner, &group).await;
    for person in [&ada, &owner] {
        let served = app.send(person.get(&media_uri(&report, "full"))).await;
        assert_eq!(served.status(), StatusCode::NOT_FOUND, "its uploader too");
    }
    restore(&app, &owner, &group).await;
    let served = app.send(owner.get(&media_uri(&report, "full"))).await;
    assert_eq!(served.status(), StatusCode::OK);
}

/// What `person` finds of the world in their lists and feeds: (the home feed's post IDs, their
/// groups' names, discover's names, the #walrus feed's post IDs, the #walrus count, their saved
/// post IDs).
async fn lists(app: &TestApp, person: &Person) -> Value {
    let home = read(app, person, "/api/v1/feed").await;
    let mine = read(app, person, "/api/v1/groups?scope=mine").await;
    let discover = read(app, person, "/api/v1/groups?scope=discover").await;
    let tagged = read(app, person, "/api/v1/hashtags/walrus/posts").await;
    let counts = read(app, person, "/api/v1/hashtags?q=walrus").await;
    let saved = read(app, person, "/api/v1/me/saved-posts").await;
    json!({
        "home": each(&home, "items", "id"),
        "mine": each(&mine, "items", "name"),
        "discover": each(&discover, "items", "name"),
        "tagged": each(&tagged, "items", "id"),
        "counts": counts["items"],
        "saved": each(&saved, "items", "id"),
    })
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn lists_and_feeds_leave_a_deleted_group_out(db: PgPool) {
    let app = TestApp::new(db);
    let world = World::new(&app).await;
    let (grace, otto) = (&world.grace, &world.otto);
    let post = id(&world.post);
    assert_eq!(
        lists(&app, grace).await,
        json!({
            "home": [post],
            "mine": ["Everyone", "Walrus club"],
            "discover": [],
            "tagged": [post],
            "counts": [{"tag": "walrus", "postCount": 1}],
            "saved": [post],
        })
    );
    let outside = lists(&app, otto).await;
    assert_eq!(outside["discover"], json!(["Walrus club"]));
    assert_eq!(outside["tagged"], json!([post]));
    assert_eq!(outside["saved"], json!([post]));

    delete(&app, &world.owner, &world.group).await;
    let gone = json!({
        "home": [],
        "mine": ["Everyone"],
        "discover": [],
        "tagged": [],
        "counts": [],
        "saved": [],
    });
    assert_eq!(lists(&app, grace).await, gone, "a member");
    assert_eq!(lists(&app, otto).await, gone, "someone outside");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn search_never_finds_a_deleted_group(db: PgPool) {
    let app = TestApp::new(db);
    let world = World::new(&app).await;
    let search = |person: &Person, params: &str| {
        let uri = format!("/api/v1/search?{params}");
        let call = person.get(&uri);
        let app = &app;
        async move {
            let (status, body) = answer(app.send(call).await).await;
            assert_eq!(status, StatusCode::OK, "{uri}: {body}");
            body
        }
    };
    let found = |page: &Value, key: &str| page[key].as_array().map_or(0, Vec::len);
    for person in [&world.ada, &world.owner] {
        assert_eq!(
            found(&search(person, "type=posts&q=walrus").await, "items"),
            1
        );
        assert_eq!(
            found(&search(person, "type=comments&q=walrus").await, "items"),
            1
        );
        assert_eq!(
            found(&search(person, "type=groups&q=walrus").await, "items"),
            1
        );
        assert_eq!(
            found(&search(person, "type=posts&q=%23walrus").await, "items"),
            1
        );
    }

    delete(&app, &world.owner, &world.group).await;
    for person in [&world.ada, &world.grace, &world.owner, &world.otto] {
        for params in [
            "type=posts&q=walrus",
            "type=comments&q=walrus",
            "type=groups&q=walrus",
            "type=posts&q=%23walrus",
        ] {
            assert_eq!(
                found(&search(person, params).await, "items"),
                0,
                "{params} as {}",
                person.id
            );
        }
        let all = search(person, "q=walrus").await;
        assert_eq!((found(&all, "items"), found(&all, "topGroups")), (0, 0));
        let typeahead = read(&app, person, "/api/v1/search/typeahead?q=walrus").await;
        assert_eq!(typeahead["groups"], json!([]), "{typeahead}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn notifications_about_a_deleted_group_stop_showing(db: PgPool) {
    let app = TestApp::new(db);
    let world = World::new(&app).await;
    // Grace was mentioned in the post; Ada hears of Grace's comment on it.
    let kinds = |person: &Person| {
        let app = &app;
        let uri = "/api/v1/me/notifications".to_owned();
        let call = person.get(&uri);
        async move {
            let (_, page) = answer(app.send(call).await).await;
            each(&page, "items", "kind")
        }
    };
    let unread = |person: &Person| {
        let app = &app;
        let call = person.get("/api/v1/me/unread-counts");
        async move {
            let (_, counts) = answer(app.send(call).await).await;
            counts["notifications"].as_i64().unwrap()
        }
    };
    assert_eq!(kinds(&world.grace).await, ["comment_reply", "post_mention"]);
    assert_eq!(kinds(&world.ada).await, ["post_comment"]);
    assert_eq!(unread(&world.grace).await, 2);

    delete(&app, &world.owner, &world.group).await;
    for person in [&world.grace, &world.ada] {
        assert_eq!(kinds(person).await, Vec::<String>::new());
        assert_eq!(unread(person).await, 0);
    }
    // Kept, though: restoring shows them again.
    restore(&app, &world.owner, &world.group).await;
    assert_eq!(kinds(&world.grace).await, ["comment_reply", "post_mention"]);
    assert_eq!(unread(&world.grace).await, 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_poll_closing_in_a_deleted_group_tells_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &bo, "member").await;
    let post = app
        .write_poll(
            &ada,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"], "closesAt": from_now(Duration::hours(1))}),
        )
        .await;
    let (status, _) = answer(
        app.send(bo.put(
            &post_uri(&post, "/poll/votes"),
            json!({"optionIds": [post["poll"]["options"][0]["id"]]}),
        ))
        .await,
    )
    .await;
    assert!(status.is_success(), "{status}");
    delete(&app, &owner, &group).await;

    sqlx::query("update polls set closes_at = now() - interval '1 minute' where post_id = $1")
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update jobs set run_at = now() where kind = 'poll.notify_closed'")
        .execute(&app.db)
        .await
        .unwrap();
    assert!(jobs::run_next_job(&app.state, &app.db).await.unwrap());

    let stored: i64 = sqlx::query_scalar(
        "select count(*) from notifications where recipient_id = $1 and kind = 'poll_closed'",
    )
    .bind(bo.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(stored, 0, "nobody is told, now or after a restore");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn restoring_brings_everything_back(db: PgPool) {
    let app = TestApp::new(db);
    let world = World::new(&app).await;
    let (ada, grace, owner) = (&world.ada, &world.grace, &world.owner);
    // Archived first: restoring keeps it archived.
    let (status, _) = answer(
        app.send(ada.post(&group_uri(&world.group, "/archive")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let group_before = read(&app, grace, &group_uri(&world.group, "")).await;
    let members_before = read(&app, ada, &group_uri(&world.group, "/members")).await;
    let posts_before = read(&app, grace, &group_uri(&world.group, "/posts")).await;
    let comments_before = read(&app, grace, &post_uri(&world.post, "/comments")).await;
    let lists_before = lists(&app, grace).await;
    let state_before = world.state(&app).await;

    delete(&app, owner, &world.group).await;
    restore(&app, owner, &world.group).await;

    let group_after = read(&app, grace, &group_uri(&world.group, "")).await;
    assert_eq!(group_after, group_before);
    assert_ne!(group_after["archivedAt"], Value::Null, "still archived");
    assert_eq!(
        read(&app, ada, &group_uri(&world.group, "/members")).await,
        members_before
    );
    assert_eq!(
        read(&app, grace, &group_uri(&world.group, "/posts")).await,
        posts_before,
        "posts, pinned and all"
    );
    assert_eq!(
        read(&app, grace, &post_uri(&world.post, "/comments")).await,
        comments_before
    );
    assert_eq!(lists(&app, grace).await, lists_before);
    assert_eq!(world.state(&app).await, state_before);
    let requests = read(&app, ada, &group_uri(&world.group, "/join-requests")).await;
    assert_eq!(each(&requests, "items", "id"), [world.request.to_string()]);
}

// Moderation: owners and admins keep a deleted group's cases, its own moderators lose them until
// it's restored, and what was decided meanwhile stays decided.

const CASES: &str = "/api/v1/moderation/cases";

fn case_uri(case: &str, rest: &str) -> String {
    format!("{CASES}/{case}{rest}")
}

/// Reports `item` (a post's or comment's URI) as `by`, for spam.
async fn report(app: &TestApp, by: &Person, item: &str) {
    let (status, body) = answer(
        app.send(
            by.post(&format!("{item}/report"))
                .json(json!({"reason": "spam"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

/// The case about `content`, by ID.
async fn case_about(app: &TestApp, content: &Value) -> String {
    let id: Uuid = sqlx::query_scalar("select id from moderation_cases where content_id = $1")
        .bind(id_of(content))
        .fetch_one(&app.db)
        .await
        .unwrap();
    id.to_string()
}

/// `viewer`'s open cases, by ID, which must agree with their overview's count; or `None` when
/// they moderate nothing (the queue `403`, the overview `none` and 0).
async fn open_cases(app: &TestApp, viewer: &Person) -> Option<Vec<String>> {
    let overview = read(app, viewer, "/api/v1/moderation/overview").await;
    let (status, page) = answer(app.send(viewer.get(CASES)).await).await;
    if overview["scope"] == "none" {
        assert_eq!(overview["openCases"], 0);
        assert_eq!(status, StatusCode::FORBIDDEN, "{page}");
        return None;
    }
    assert_eq!(status, StatusCode::OK, "{page}");
    let cases = each(&page, "items", "id");
    assert_eq!(
        overview["openCases"],
        cases.len(),
        "the overview counts the list"
    );
    Some(cases)
}

/// The place `viewer` is shown for `case`, listed and opened, which must agree.
async fn place(app: &TestApp, viewer: &Person, case: &str, status: &str) -> Value {
    let page = read(app, viewer, &format!("{CASES}?status={status}")).await;
    let listed = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == case)
        .unwrap_or_else(|| panic!("{case} isn't listed: {page}"))
        .clone();
    let opened = read(app, viewer, &case_uri(case, "")).await;
    assert_eq!(listed["place"], opened["place"]);
    opened["place"].clone()
}

fn deleted_place(group: Option<&Value>) -> Value {
    json!({
        "kind": "deleted_group",
        "group": group.map(|group| json!({
            "id": group["id"],
            "name": group["name"],
            "privacy": group["privacy"],
        })),
        "conversationKind": null,
    })
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_keep_a_deleted_groups_cases_and_its_moderators_lose_them(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ann = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada", "member").await;
    let cy = app.person("Cy", "member").await;
    let grace = app.person("Grace", "member").await;
    let design = app.group(&ada, "Design", "open").await;
    app.make_member(&design, &cy, "moderator").await;
    app.make_member(&design, &grace, "member").await;
    // Ada also runs a group that stays, so she still moderates something.
    let other = app.group(&ada, "Other", "open").await;
    app.make_member(&other, &grace, "member").await;
    let post = app.write(&grace, &design, "Buy cheap watches").await;
    let comment = app.comment(&grace, &post, "Cheaper here").await;
    let elsewhere = app.write(&grace, &other, "Lunch is at noon").await;
    for (by, item) in [
        (&ann, post_uri(&post, "")),
        (&ann, comment_uri(&comment, "")),
        (&cy, post_uri(&elsewhere, "")),
    ] {
        report(&app, by, &item).await;
    }
    let (post_case, comment_case, other_case) = (
        case_about(&app, &post).await,
        case_about(&app, &comment).await,
        case_about(&app, &elsewhere).await,
    );
    let everything = open_cases(&app, &owner).await.unwrap();

    delete(&app, &owner, &design).await;

    // Owners and admins: every case still, Design's shown as a deleted group, by name.
    assert_eq!(open_cases(&app, &owner).await.unwrap(), everything);
    assert_eq!(open_cases(&app, &ann).await.unwrap(), everything);
    for case in [&post_case, &comment_case] {
        let place = place(&app, &owner, case, "open").await;
        assert_eq!(place, deleted_place(Some(&design)));
        let opened = read(&app, &owner, &case_uri(case, "")).await;
        assert_eq!(opened["live"]["postId"], Value::Null, "nobody can open it");
    }
    // Its moderators: nothing of Design's, not even by its address.
    assert_eq!(
        open_cases(&app, &cy).await,
        None,
        "Cy moderated only Design"
    );
    assert_eq!(open_cases(&app, &ada).await.unwrap(), [other_case.as_str()]);
    for moderator in [&ada, &cy] {
        for case in [&post_case, &comment_case] {
            for call in [
                moderator.get(&case_uri(case, "")),
                moderator.post(&case_uri(case, "/dismiss")).json(json!({})),
                moderator.post(&case_uri(case, "/remove")).json(json!({})),
            ] {
                let (status, body) = answer(app.send(call).await).await;
                assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
            }
        }
    }
    // Owners and admins decide them.
    let (status, dismissed) = answer(
        app.send(
            ann.post(&case_uri(&comment_case, "/dismiss"))
                .json(json!({})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{dismissed}");
    assert_eq!(dismissed["place"], deleted_place(Some(&design)));

    restore(&app, &owner, &design).await;

    // Its moderators get back what's still open, and see the decision made meanwhile.
    assert_eq!(open_cases(&app, &cy).await.unwrap(), [post_case.as_str()]);
    let mut ada_cases = open_cases(&app, &ada).await.unwrap();
    ada_cases.sort();
    let mut expected = vec![post_case.clone(), other_case];
    expected.sort();
    assert_eq!(ada_cases, expected);
    let decided = read(&app, &cy, &case_uri(&comment_case, "")).await;
    assert_eq!(decided["resolution"]["outcome"], "dismissed");
    assert_eq!(
        place(&app, &owner, &post_case, "open").await["kind"],
        "group"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_secret_groups_cases_keep_its_name_from_outsiders(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ann = app.person("Ann Admin", "admin").await;
    let grace = app.person("Grace", "member").await;
    let hush = app.group(&ann, "Hush", "secret").await;
    app.make_member(&hush, &grace, "member").await;
    let post = app.write(&grace, &hush, "A secret post").await;
    report(&app, &ann, &post_uri(&post, "")).await;
    let case = case_about(&app, &post).await;

    delete(&app, &ann, &hush).await;

    assert_eq!(
        place(&app, &ann, &case, "open").await,
        deleted_place(Some(&hush)),
        "Ann is in Hush"
    );
    assert_eq!(
        place(&app, &owner, &case, "open").await,
        deleted_place(None),
        "the owner isn't"
    );
    let opened = read(&app, &owner, &case_uri(&case, "")).await.to_string();
    assert!(!opened.contains("Hush"), "{opened}");
    assert!(!opened.contains(&id_of(&hush).to_string()), "{opened}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removal_decided_while_the_group_is_deleted_stays_after_a_restore(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let design = app.group(&ada, "Design", "open").await;
    app.make_member(&design, &grace, "member").await;
    let earlier = app.write(&grace, &design, "Removed before").await;
    let post = app.write(&grace, &design, "Removed meanwhile").await;
    for item in [&earlier, &post] {
        report(&app, &ada, &post_uri(item, "")).await;
    }
    let (earlier_case, case) = (
        case_about(&app, &earlier).await,
        case_about(&app, &post).await,
    );
    let (status, body) = answer(
        app.send(
            owner
                .post(&case_uri(&earlier_case, "/remove"))
                .json(json!({})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, gone) = answer(app.send(grace.get(&post_uri(&earlier, ""))).await).await;
    assert_eq!(status, StatusCode::GONE, "{gone}");

    delete(&app, &owner, &design).await;

    // A removed post in a deleted group is a post that doesn't exist, like any other there.
    let nothing = answer(
        app.send(grace.get(&format!("/api/v1/posts/{}", Uuid::now_v7())))
            .await,
    )
    .await;
    assert_eq!(nothing.0, StatusCode::NOT_FOUND);
    for person in [&grace, &ada, &owner] {
        for item in [&earlier, &post] {
            let found = answer(app.send(person.get(&post_uri(item, ""))).await).await;
            assert_eq!(found, nothing, "not 410: it doesn't say it was removed");
        }
    }
    let (status, removed) = answer(
        app.send(owner.post(&case_uri(&case, "/remove")).json(json!({})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{removed}");
    assert_eq!(removed["resolution"]["outcome"], "removed");
    assert_eq!(removed["live"]["state"], "removed");
    assert_eq!(removed["place"], deleted_place(Some(&design)));

    restore(&app, &owner, &design).await;

    for item in [&earlier, &post] {
        let (status, gone) = answer(app.send(grace.get(&post_uri(item, ""))).await).await;
        assert_eq!(status, StatusCode::GONE, "{gone}");
        assert_eq!(gone["code"], "content_removed");
    }
    let posts = read(&app, &grace, &group_uri(&design, "/posts")).await;
    assert_eq!(each(&posts, "items", "id"), Vec::<String>::new());
    let resolved = read(&app, &ada, &format!("{CASES}?status=resolved")).await;
    assert_eq!(each(&resolved, "items", "id"), [case, earlier_case]);
    assert_eq!(open_cases(&app, &ada).await.unwrap(), Vec::<String>::new());
}
