//! Sample data: `GET`, `POST` and `DELETE /api/v1/admin/sample-data`, behind
//! `BEACON_SAMPLE_DATA`, for owners, one run at a time; what adding writes, and removal that
//! takes away everything sample and leaves every real row as it was.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use beacon_server::AppState;
use beacon_server::sample_data::{LOCK_CLASS, LOCK_KEY};
use common::accounts::{Call, PASSWORD, TestApp};
use common::body_bytes;
use common::engagement::comment_uri;
use common::groups::{
    Person, answer, code, group_uri, id_of, post_uri, send_in_background, until_waiting_for_locks,
};
use common::media::{PDF, phone_photo};
use serde_json::{Value, json};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::task::JoinHandle;
use uuid::Uuid;

const URI: &str = "/api/v1/admin/sample-data";

/// A server with sample data turned on.
fn app(db: PgPool) -> TestApp {
    TestApp::with_state(AppState::for_tests().with_sample_data(true), db)
}

/// Waits until nothing is being added or removed and the run has let go of its lock, returning
/// the status.
async fn settled(app: &TestApp, owner: &Person) -> Value {
    let started = Instant::now();
    loop {
        let (status, body) = answer(app.send(owner.get(URI)).await).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let busy = matches!(body["state"].as_str(), Some("adding" | "removing"));
        if !busy && !lock_held(&app.db).await {
            return body;
        }
        assert!(
            started.elapsed() < Duration::from_secs(300),
            "still busy: {body}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn lock_held(db: &PgPool) -> bool {
    sqlx::query_scalar(
        "select exists (select 1 from pg_locks where locktype = 'advisory' and granted \
                 and database = (select oid from pg_database where datname = current_database()) \
                 and classid::int8 = $1 and objid::int8 = $2 and objsubid = 2)",
    )
    .bind(i64::from(LOCK_CLASS))
    .bind(i64::from(LOCK_KEY))
    .fetch_one(db)
    .await
    .unwrap()
}

/// Adds `people` sample people as `owner` and waits until they're there.
async fn add(app: &TestApp, owner: &Person, people: u32) -> Value {
    let (status, body) = answer(
        app.send(owner.post(URI).json(json!({"people": people})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(body["state"], "adding", "{body}");
    assert_eq!(body["people"], people, "{body}");
    assert_eq!(body["progress"], 0, "{body}");
    assert_eq!(body["step"], "people", "{body}");
    assert_eq!(body["message"], Value::Null, "{body}");
    assert_eq!(
        (&body["canAdd"], &body["canRemove"]),
        (&json!(false), &json!(false))
    );
    let status = settled(app, owner).await;
    assert_eq!(status["state"], "ready", "{status}");
    status
}

/// Removes sample data as `owner` and waits until it's gone.
async fn remove(app: &TestApp, owner: &Person) -> Value {
    let (status, body) = answer(app.send(owner.delete(URI)).await).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(body["state"], "removing", "{body}");
    assert_eq!(body["progress"], 0, "{body}");
    assert_eq!(
        (&body["canAdd"], &body["canRemove"]),
        (&json!(false), &json!(false))
    );
    let status = settled(app, owner).await;
    assert_eq!(status["state"], "none", "{status}");
    status
}

/// Runs a query the test wrote (some with table names filled in, never input), returning one
/// number.
async fn scalar(db: &PgPool, sql: &str) -> i64 {
    sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
        .fetch_one(db)
        .await
        .unwrap()
}

async fn ids(db: &PgPool, sql: &'static str) -> Vec<Uuid> {
    sqlx::query_scalar(sql).fetch_all(db).await.unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn turned_off_every_endpoint_answers_404_to_everyone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;

    for who in [Some(&owner), Some(&member), None] {
        let calls = [
            Call::get(URI),
            Call::post(URI).json(json!({"people": 50})),
            Call::delete(URI),
        ];
        for call in calls {
            let call = match who {
                Some(person) => call.bearer(&person.token),
                None => call,
            };
            let (status, code) = code(app.send(call).await).await;
            assert_eq!((status, code), (StatusCode::NOT_FOUND, json!("not_found")));
        }
    }
    assert_eq!(
        scalar(&app.db, "select count(*) from users where is_sample").await,
        0
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_owners_may_see_add_or_remove_sample_data(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;

    for person in [&admin, &member] {
        for call in [
            person.get(URI),
            person.post(URI).json(json!({"people": 50})),
            person.delete(URI),
        ] {
            let (status, code) = code(app.send(call).await).await;
            assert_eq!((status, code), (StatusCode::FORBIDDEN, json!("forbidden")));
        }
    }
    for call in [
        Call::get(URI),
        Call::post(URI).json(json!({"people": 50})),
        Call::delete(URI),
    ] {
        let (status, code) = code(app.send(call).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::UNAUTHORIZED, json!("unauthorized"))
        );
    }

    let (status, body) = answer(app.send(owner.get(URI)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({
            "state": "none", "people": null, "progress": null, "step": null, "counts": null,
            "message": null, "startedAt": null, "finishedAt": null,
            "canAdd": true, "canRemove": false,
        })
    );
    assert!(app.audit("sample_data.added").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_the_sizes_on_offer_are_accepted(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;

    for body in [
        json!({"people": 100}),
        json!({"people": 0}),
        json!({"people": -50}),
        json!({"people": "300"}),
        json!({}),
        json!({"people": 300, "extra": true}),
    ] {
        let (status, problem) = answer(app.send(owner.post(URI).json(body.clone())).await).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {problem}"
        );
        assert_eq!(problem["code"], "validation_failed");
        let fields: Vec<&str> = problem["errors"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|error| error["field"].as_str())
            .collect();
        assert!(
            fields == ["people"] || fields == ["extra"],
            "{body}: {problem}"
        );
    }
    assert!(!lock_held(&app.db).await);
    assert_eq!(scalar(&app.db, "select count(*) from sample_data").await, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn adding_builds_a_sample_organisation_nobody_can_sign_in_to(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;

    let status = add(&app, &owner, 50).await;

    // The status says what was added, and that it can now only be removed.
    let counts = &status["counts"];
    assert_eq!(counts["people"], 50);
    assert_eq!(counts["posts"], 25);
    assert_eq!(counts["groups"], 14);
    assert_eq!(status["people"], 50);
    assert_eq!(status["canAdd"], false);
    assert_eq!(status["canRemove"], true);
    let started = OffsetDateTime::parse(status["startedAt"].as_str().unwrap(), &Rfc3339).unwrap();
    let finished = OffsetDateTime::parse(status["finishedAt"].as_str().unwrap(), &Rfc3339).unwrap();
    let audited: OffsetDateTime =
        sqlx::query_scalar("select created_at from audit_log where action = 'sample_data.added'")
            .fetch_one(&app.db)
            .await
            .unwrap();
    // The audit row is stamped when the run's transaction began; finishedAt is when it ended.
    assert!(
        started <= audited && audited < finished,
        "finishedAt is when the run finished: {started} {audited} {finished}"
    );
    let db = &app.db;
    for (kind, sql) in [
        ("people", "select count(*) from users where is_sample"),
        ("groups", "select count(*) from groups where is_sample"),
        (
            "posts",
            "select count(*) from posts where author_id in (select id from users where is_sample)",
        ),
        (
            "comments",
            "select count(*) from comments where author_id in (select id from users where is_sample)",
        ),
        (
            "views",
            "select count(*) from post_views where user_id in (select id from users where is_sample)",
        ),
        (
            "votes",
            "select count(*) from poll_votes where user_id in (select id from users where is_sample)",
        ),
        (
            "reactions",
            "select (select count(*) from post_reactions where user_id in (select id from users where is_sample)) \
                  + (select count(*) from comment_reactions where user_id in (select id from users where is_sample))",
        ),
        (
            "polls",
            "select count(*) from polls where post_id in (select id from posts \
                 where author_id in (select id from users where is_sample))",
        ),
        (
            "conversations",
            "select count(*) from conversations where is_sample",
        ),
        (
            "messages",
            "select count(*) from chat_messages where author_id in (select id from users where is_sample)",
        ),
    ] {
        assert_eq!(counts[kind], scalar(db, sql).await, "{kind}");
    }
    // Chats between sample people, and three one-to-ones and a group with the owner who added
    // it, whose messages (all by sample people) they haven't read.
    assert!(counts["conversations"].as_i64().unwrap() > 4, "{counts}");
    let (status, theirs) =
        answer(app.send(owner.get("/api/v1/conversations?limit=50")).await).await;
    assert_eq!(status, StatusCode::OK);
    let theirs = theirs["items"].as_array().unwrap();
    let kinds: Vec<&str> = theirs.iter().map(|c| c["kind"].as_str().unwrap()).collect();
    assert_eq!(
        kinds.iter().filter(|kind| **kind == "direct").count(),
        3,
        "{kinds:?}"
    );
    assert_eq!(
        kinds.iter().filter(|kind| **kind == "group").count(),
        1,
        "{kinds:?}"
    );
    assert!(
        theirs
            .iter()
            .all(|c| c["unreadCount"].as_i64().unwrap() > 0)
    );
    let (_, unread) = answer(app.send(owner.get("/api/v1/me/unread-counts")).await).await;
    assert_eq!(unread["chat"], 4);
    assert_eq!(
        scalar(
            db,
            &format!(
                "select count(*) from chat_messages where author_id = '{}'",
                owner.id
            )
        )
        .await,
        0,
        "nothing is written in the owner's name"
    );
    let (_, members) = answer(app.send(member.get("/api/v1/conversations")).await).await;
    assert_eq!(members["items"], json!([]), "nobody else is in them");

    // People: sample addresses, members of the company group as invited members are, and no way
    // to sign in.
    assert_eq!(
        scalar(
            db,
            "select count(*) from users where is_sample \
             and (email not like '%@sample.invalid' or org_role <> 'member' or status <> 'active')"
        )
        .await,
        0
    );
    for table in ["identities", "password_credentials", "sessions"] {
        let sql = format!(
            "select count(*) from {table} where user_id in (select id from users where is_sample)"
        );
        assert_eq!(scalar(db, &sql).await, 0, "{table}");
    }
    assert_eq!(
        scalar(
            db,
            "select count(*) from group_members m join groups g on g.id = m.group_id \
             join users u on u.id = m.user_id where g.is_company and u.is_sample and m.role = 'member'"
        )
        .await,
        50
    );
    // Each group says when its latest post was written, as posting keeps it: the company group
    // too, whose card said "No posts yet" over a dozen sample posts.
    assert_eq!(
        scalar(
            db,
            "select count(*) from groups g where (g.is_sample or g.is_company) \
             and g.last_post_at is distinct from \
                 (select max(p.created_at) from posts p where p.group_id = g.id)"
        )
        .await,
        0,
        "every group's last_post_at is its latest post's"
    );
    assert_eq!(
        scalar(
            db,
            "select count(*) from groups where is_company and last_post_at is not null"
        )
        .await,
        1,
        "the company group has sample posts, so a last one"
    );
    let someone: String =
        sqlx::query_scalar("select email::text from users where is_sample order by id limit 1")
            .fetch_one(db)
            .await
            .unwrap();
    for password in [PASSWORD, "", "password"] {
        let (status, code) = code(
            app.send(Call::post("/api/v1/auth/login").json(json!({
                "email": someone, "password": password, "client": "mobile",
            })))
            .await,
        )
        .await;
        assert_eq!(
            (status, code),
            (StatusCode::UNAUTHORIZED, json!("invalid_credentials")),
            "{password:?}"
        );
    }

    // One reporting tree of sample people, with nobody real in it.
    assert_eq!(
        scalar(
            db,
            "select count(*) from users where is_sample and manager_id is null"
        )
        .await,
        1
    );
    assert_eq!(
        scalar(
            db,
            "select count(*) from users u join users m on m.id = u.manager_id \
             where u.is_sample <> m.is_sample"
        )
        .await,
        0
    );
    assert_eq!(
        scalar(
            db,
            "select count(*) from users where not is_sample and manager_id is not null"
        )
        .await,
        0
    );
    let reachable = scalar(
        db,
        "with recursive tree as ( \
             select id, 0 as depth from users where is_sample and manager_id is null \
             union all \
             select u.id, t.depth + 1 from users u join tree t on u.manager_id = t.id \
             where t.depth < 50) \
         select count(distinct id) from tree",
    )
    .await;
    assert_eq!(
        reachable, 50,
        "everyone is below the chief executive, without cycles"
    );

    // Sample groups hold only sample people, and were created by them.
    assert_eq!(
        scalar(
            db,
            "select count(*) from group_members m join groups g on g.id = m.group_id \
             join users u on u.id = m.user_id where g.is_sample and not u.is_sample"
        )
        .await,
        0
    );
    assert_eq!(
        scalar(
            db,
            "select count(*) from groups g join users u on u.id = g.created_by \
             where g.is_sample and not u.is_sample"
        )
        .await,
        0
    );
    // Sample people write only in sample groups and the company group.
    assert_eq!(
        scalar(
            db,
            "select count(*) from posts p join groups g on g.id = p.group_id \
             join users u on u.id = p.author_id \
             where u.is_sample and not g.is_sample and not g.is_company"
        )
        .await,
        0
    );
    // And engage only with sample posts.
    for table in ["post_reactions", "post_views", "poll_votes", "comments"] {
        let user = if table == "comments" {
            "author_id"
        } else {
            "user_id"
        };
        let sql = format!(
            "select count(*) from {table} x join posts p on p.id = x.post_id \
             where x.{user} in (select id from users where is_sample) \
             and p.author_id not in (select id from users where is_sample)"
        );
        assert_eq!(scalar(db, &sql).await, 0, "{table}");
    }
    assert_hashtag_counts_match_posts(db).await;
    // Their link previews are off, so the server never fetches their (`.invalid`) links.
    assert_eq!(
        scalar(
            db,
            "select count(*) from posts where author_id in (select id from users where is_sample) \
             and (not link_preview_off or link_preview_url is not null)"
        )
        .await,
        0
    );
    assert_eq!(scalar(db, "select count(*) from jobs").await, 0);
    assert_eq!(scalar(db, "select count(*) from link_previews").await, 0);

    // Audited, as the owner.
    let added = app.audit("sample_data.added").await;
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].actor_user_id, Some(owner.id));
    assert_eq!(added[0].target_type, "instance");
    assert_eq!(added[0].details["people"], 50);
    assert_eq!(&added[0].details["counts"], counts);

    // Sample people show in the directory and the company group's feed.
    let (status, page) = answer(
        app.send(member.get("/api/v1/users?q=sample.invalid&limit=100"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let (_, feed) = answer(app.send(member.get("/api/v1/feed")).await).await;
    assert!(
        feed["items"]
            .as_array()
            .is_some_and(|items| !items.is_empty()),
        "{feed}"
    );

    // Adding again waits for a removal.
    let (status, code) = code(app.send(owner.post(URI).json(json!({"people": 50}))).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::CONFLICT, json!("sample_data_exists"))
    );
}

/// Every group's hashtag counts are the undeleted posts using each tag, as posting keeps them.
async fn assert_hashtag_counts_match_posts(db: &PgPool) {
    let mismatches = scalar(
        db,
        "with actual as ( \
             select p.group_id, h.tag, count(*)::int as n from post_hashtags h \
             join posts p on p.id = h.post_id where p.deleted_at is null \
             group by p.group_id, h.tag) \
         select count(*) from actual a \
         full join group_hashtag_counts c on c.group_id = a.group_id and c.tag = a.tag \
         where a.n is distinct from c.post_count",
    )
    .await;
    assert_eq!(mismatches, 0, "hashtag counts match the posts");
}

/// Every row of every table, as JSON, by table.
type Snapshot = BTreeMap<String, BTreeSet<String>>;

/// Columns that change with ordinary use, left out of comparisons.
fn volatile(table: &str) -> &'static [&'static str] {
    match table {
        "sessions" => &["last_seen_at", "expires_at"],
        "groups" => &["last_post_at"],
        // Running totals of every media row (Nunki): sample photos come and go with the rest.
        "media_totals" => &["files", "bytes"],
        _ => &[],
    }
}

async fn snapshot(db: &PgPool) -> Snapshot {
    // The realtime stream holds only IDs, for 15 minutes, and outlives what it names by design
    // (an event about something gone reaches nobody), so removal leaves it alone.
    let tables: Vec<String> = sqlx::query_scalar(
        "select table_name::text from information_schema.tables \
         where table_schema = 'public' and table_type = 'BASE TABLE' \
           and table_name not in ('_sqlx_migrations', 'sample_data') \
           and table_name not like 'realtime\\_%' order by 1",
    )
    .fetch_all(db)
    .await
    .unwrap();
    let mut snapshot = Snapshot::new();
    for table in tables {
        // Table names come from the catalogue, not from input.
        let sql = AssertSqlSafe(format!("select to_jsonb(t) from {table} t"));
        let rows: Vec<Value> = sqlx::query_scalar(sql).fetch_all(db).await.unwrap();
        let rows = rows
            .into_iter()
            .map(|mut row| {
                if let Some(object) = row.as_object_mut() {
                    for column in volatile(&table) {
                        object.remove(*column);
                    }
                }
                row.to_string()
            })
            .collect();
        snapshot.insert(table, rows);
    }
    snapshot
}

/// Rows of `before` missing from `after`, by table.
fn missing(before: &Snapshot, after: &Snapshot) -> BTreeMap<String, Vec<String>> {
    before
        .iter()
        .filter_map(|(table, rows)| {
            let gone: Vec<String> = rows
                .iter()
                .filter(|row| !after.get(table).is_some_and(|rows| rows.contains(*row)))
                .cloned()
                .collect();
            (!gone.is_empty()).then(|| (table.clone(), gone))
        })
        .collect()
}

/// Rows of `snapshot` (audit log aside) with a column holding any of `ids`. Text that mentions
/// someone (a body) doesn't count: real posts keep their words.
fn mentioning(snapshot: &Snapshot, ids: &HashSet<Uuid>) -> Vec<String> {
    snapshot
        .iter()
        .filter(|(table, _)| table.as_str() != "audit_log")
        .flat_map(|(table, rows)| {
            rows.iter()
                .filter(|row| refers_to(row, ids))
                .map(move |row| format!("{table}: {row}"))
        })
        .collect()
}

/// Whether a column of `row` (JSON) is one of `ids`.
fn refers_to(row: &str, ids: &HashSet<Uuid>) -> bool {
    let value: Value = serde_json::from_str(row).unwrap();
    value
        .as_object()
        .unwrap()
        .values()
        .filter_map(Value::as_str)
        .filter_map(|text| text.parse::<Uuid>().ok())
        .any(|id| ids.contains(&id))
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removal_takes_everything_sample_and_leaves_every_real_row(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let bo = app.person("Bo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let gone_person = app.person("Dee Parted", "member").await;

    // A real organisation, with a bit of everything.
    let company = app.company_group(&owner).await;
    let open = app.group(&ada, "Real open", "open").await;
    let closed = app.group(&ada, "Real closed", "closed").await;
    let secret = app.group(&ada, "Real secret", "secret").await;
    for group in [&open, &closed, &secret] {
        app.make_member(group, &bo, "member").await;
    }
    app.make_member(&open, &cy, "member").await;
    app.make_member(&closed, &cy, "moderator").await;
    let hello = app
        .write(
            &bo,
            &open,
            &format!("Hello @[Cy Member](user:{}) #real #hello", cy.id),
        )
        .await;
    let announcement = app
        .write(&owner, &company, "**Welcome** everyone #welcome")
        .await;
    let closed_post = app.write(&cy, &closed, "- one\n- two #lists").await;
    let secret_post = app.write(&ada, &secret, "Quiet #plans").await;
    let deleted = app.write(&bo, &open, "Soon gone #gone").await;
    assert_eq!(
        app.send(bo.delete(&post_uri(&deleted, ""))).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(bo.patch(&post_uri(&hello, ""), json!({"body": "Hello again #real"})))
            .await
            .status(),
        StatusCode::OK
    );
    let first = app.comment(&cy, &hello, "Nice #real").await;
    app.reply(&bo, &hello, &first, "Thanks").await;
    let edited = app.comment(&ada, &announcement, "Agreed").await;
    assert_eq!(
        app.send(ada.patch(&comment_uri(&edited, ""), json!({"body": "Agreed!"})))
            .await
            .status(),
        StatusCode::OK
    );
    let binned = app.comment(&bo, &announcement, "Oops").await;
    assert_eq!(
        app.send(bo.delete(&comment_uri(&binned, "")))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    for (person, post, reaction) in [
        (&cy, &hello, "love"),
        (&ada, &announcement, "celebrate"),
        (&bo, &closed_post, "like"),
    ] {
        let response = app
            .send(person.put(&post_uri(post, "/reaction"), json!({"type": reaction})))
            .await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    let response = app
        .send(bo.put(&comment_uri(&first, "/reaction"), json!({"type": "funny"})))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let poll = app
        .write_poll(
            &ada,
            &open,
            "Lunch? #food",
            json!({"options": ["Pizza", "Salad"], "multipleChoice": true}),
        )
        .await;
    let option = poll["poll"]["options"][0]["id"].clone();
    let response = app
        .send(bo.put(
            &post_uri(&poll, "/poll/votes"),
            json!({"optionIds": [option]}),
        ))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    for (person, post) in [
        (&bo, &announcement),
        (&cy, &hello),
        (&ada, &closed_post),
        (&bo, &secret_post),
    ] {
        let response = app
            .send(
                person
                    .post("/api/v1/post-views")
                    .json(json!({"postIds": [post["id"]]})),
            )
            .await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }
    for (person, post) in [(&owner, &announcement), (&cy, &closed_post)] {
        let response = app.send(person.post(&post_uri(post, "/pin"))).await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    // Real chats: a one-to-one and a group, with messages and read markers.
    let real_direct = app.direct(&bo, &cy).await;
    app.say(&bo, &real_direct, "Real hello").await;
    app.say(&cy, &real_direct, "Real reply").await;
    let real_chat_group = app.group_chat(&ada, &[&bo, &cy], Some("Real crew")).await;
    app.say(&ada, &real_chat_group, "Real group hello").await;
    app.deactivate(&gone_person).await;
    // A real reporting line (nothing writes them yet, but a directory sync might one day).
    sqlx::query("update users set manager_id = $1 where id = $2")
        .bind(ada.id)
        .bind(bo.id)
        .execute(&app.db)
        .await
        .unwrap();

    let before = snapshot(&app.db).await;

    // Sample data arrives.
    let added = add(&app, &owner, 50).await;
    let sample_people: HashSet<Uuid> = ids(&app.db, "select id from users where is_sample")
        .await
        .into_iter()
        .collect();
    let sample_groups: HashSet<Uuid> = ids(&app.db, "select id from groups where is_sample")
        .await
        .into_iter()
        .collect();
    let sample_posts: HashSet<Uuid> = ids(
        &app.db,
        "select id from posts where author_id in (select id from users where is_sample)",
    )
    .await
    .into_iter()
    .collect();

    // Real people use it: what they add to sample posts and groups must go with them...
    let sample_in_company: Uuid = sqlx::query_scalar(
        "select p.id from posts p join groups g on g.id = p.group_id \
         where g.is_company and p.author_id in (select id from users where is_sample) \
         and not exists (select 1 from polls where post_id = p.id) order by p.id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let sample_post = json!({"id": sample_in_company});
    let on_sample = app
        .comment(&bo, &sample_post, "Real comment on a sample post")
        .await;
    let real_reply = app.reply(&cy, &sample_post, &on_sample, "Real reply").await;
    let sample_comment: Uuid = sqlx::query_scalar(
        "select id from comments where post_id = $1 and parent_id is null \
         and author_id in (select id from users where is_sample) order by id limit 1",
    )
    .bind(sample_in_company)
    .fetch_optional(&app.db)
    .await
    .unwrap()
    .unwrap_or(id_of(&on_sample));
    let reply_to_sample = app
        .reply(
            &ada,
            &sample_post,
            &json!({"id": sample_comment}),
            "Real reply to a sample comment",
        )
        .await;
    let response = app
        .send(cy.put(
            &format!("/api/v1/comments/{sample_comment}/reaction"),
            json!({"type": "thanks"}),
        ))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let response = app
        .send(ada.put(
            &post_uri(&sample_post, "/reaction"),
            json!({"type": "insightful"}),
        ))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let response = app
        .send(
            bo.post("/api/v1/post-views")
                .json(json!({"postIds": [sample_in_company]})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let sample_poll: Uuid = sqlx::query_scalar(
        "select p.post_id from polls p join posts x on x.id = p.post_id \
         join groups g on g.id = x.group_id where g.is_company and p.closed_at is null \
         and (p.closes_at is null or p.closes_at > now()) order by 1 limit 1",
    )
    .fetch_optional(&app.db)
    .await
    .unwrap()
    .expect("an open sample poll in the company group");
    let option: Uuid = sqlx::query_scalar(
        "select id from poll_options where post_id = $1 order by position limit 1",
    )
    .bind(sample_poll)
    .fetch_one(&app.db)
    .await
    .unwrap();
    let response = app
        .send(cy.put(
            &format!("/api/v1/posts/{sample_poll}/poll/votes"),
            json!({"optionIds": [option]}),
        ))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let running_club: Uuid = sqlx::query_scalar(
        "select id from groups where is_sample and privacy = 'open' order by name limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let club = json!({"id": running_club});
    for person in [&bo, &cy] {
        let (status, joined) =
            answer(app.send(person.post(&group_uri(&club, "/join"))).await).await;
        assert_eq!(status, StatusCode::OK, "joining a sample group: {joined}");
    }
    let notes = app
        .upload(&bo, "notes.txt", b"Real notes, attached in a sample group")
        .await;
    let (status, in_club) = answer(
        app.send(bo.post(&group_uri(&club, "/posts")).json(json!({
            "body": "A real post in a sample group #clubnews",
            "attachments": [{"id": notes["id"]}],
        })))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{in_club}");
    let there = app.comment(&cy, &in_club, "Real comment there").await;
    let closed_sample: Uuid = sqlx::query_scalar(
        "select id from groups where is_sample and privacy = 'closed' order by name limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (status, asked) = answer(
        app.send(cy.post(&group_uri(&json!({"id": closed_sample}), "/join")))
            .await,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "asking to join a sample group: {asked}"
    );
    assert!(asked["request"].is_object(), "{asked}");

    // A real admin makes a sample person an admin of a real group, beside themselves.
    let sample_admin: Uuid =
        sqlx::query_scalar("select id from users where is_sample order by id desc limit 1")
            .fetch_one(&app.db)
            .await
            .unwrap();
    let (status, body) = answer(
        app.send(
            ada.post(&group_uri(&open, "/members"))
                .json(json!({"userIds": [sample_admin]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = answer(
        app.send(ada.patch(
            &group_uri(&open, &format!("/members/{sample_admin}")),
            json!({"role": "admin"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, code) = code(
        app.send(ada.delete(&group_uri(&open, &format!("/members/{}", ada.id))))
            .await,
    )
    .await;
    assert_eq!((status, code), (StatusCode::CONFLICT, json!("last_admin")));

    // ...while what they write elsewhere stays, even when it mentions a sample person.
    let (mentioned_id, mentioned_name): (Uuid, String) =
        sqlx::query_as("select id, display_name from users where is_sample order by id limit 1")
            .fetch_one(&app.db)
            .await
            .unwrap();
    let mention = format!("@[{mentioned_name}](user:{mentioned_id})");
    let kept_post = app
        .write(&owner, &company, &format!("Thanks {mention} for the demo"))
        .await;
    let kept_comment = app
        .comment(&cy, &hello, &format!("Ask {mention} about it"))
        .await;
    let kept_plain = app.write(&bo, &open, "Just a real post").await;
    let kept: Vec<Uuid> = [&kept_post, &kept_comment, &kept_plain]
        .into_iter()
        .map(id_of)
        .collect();
    assert_eq!(
        scalar(
            &app.db,
            &format!(
                "select count(*) from post_mentions where post_id = '{}' and user_id = '{mentioned_id}'",
                kept[0]
            )
        )
        .await,
        1
    );

    // Real people chat with sample people: a one-to-one (which goes whole); a reply in a sample
    // chat (which goes with it); a group left with only a sample person in it (which goes); and a
    // group whose only admin is a sample person (which stays, handing the role on).
    let sample_people_ids: Vec<Uuid> = ids(
        &app.db,
        "select id from users where is_sample order by id limit 3",
    )
    .await;
    let (sample_a, sample_b, sample_c) = (
        sample_people_ids[0],
        sample_people_ids[1],
        sample_people_ids[2],
    );
    let (status, with_sample) = answer(
        app.send(
            bo.post("/api/v1/conversations/direct")
                .json(json!({"userId": sample_a})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{with_sample}");
    app.say(&bo, &with_sample, "Real words to a sample person")
        .await;
    let owners_chat: Uuid = sqlx::query_scalar(
        "select c.id from conversations c join conversation_members m on m.conversation_id = c.id \
         where c.is_sample and m.user_id = $1 order by c.id limit 1",
    )
    .bind(owner.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    app.say(
        &owner,
        &json!({"id": owners_chat}),
        "Thanks, glad to be here",
    )
    .await;
    let (status, abandoned) = answer(
        app.send(
            bo.post("/api/v1/conversations")
                .json(json!({"memberIds": [sample_b]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{abandoned}");
    app.say(&bo, &abandoned, "Anyone there?").await;
    let (status, _) = answer(
        app.send(bo.delete(&format!(
            "/api/v1/conversations/{}/members/{}",
            id_of(&abandoned),
            bo.id
        )))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, mixed) = answer(
        app.send(
            ada.post("/api/v1/conversations")
                .json(json!({"memberIds": [bo.id, sample_c]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{mixed}");
    app.say(&ada, &mixed, "Handing over to our sample colleague")
        .await;
    let mixed_uri = format!("/api/v1/conversations/{}", id_of(&mixed));
    let (status, _) = answer(
        app.send(ada.patch(
            &format!("{mixed_uri}/members/{sample_c}"),
            json!({"role": "admin"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = answer(
        app.send(ada.delete(&format!("{mixed_uri}/members/{}", ada.id)))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let conversations_before: HashSet<Uuid> = ids(&app.db, "select id from conversations")
        .await
        .into_iter()
        .collect();

    let administered = "select g.id from groups g where not g.is_sample and exists ( \
             select 1 from group_members m join users u on u.id = m.user_id \
             where m.group_id = g.id and m.role = 'admin' and u.status = 'active') order by g.id";
    let administered_before = ids(&app.db, administered).await;
    let just_before = snapshot(&app.db).await;
    let owners_chats: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from conversations c join conversation_members m on m.conversation_id = c.id \
         where c.is_sample and m.user_id = $1 order by c.id",
    )
    .bind(owner.id)
    .fetch_all(&app.db)
    .await
    .unwrap();
    let outbox_before = scalar(&app.db, "select coalesce(max(id), 0) from realtime_outbox").await;
    let status = remove(&app, &owner).await;
    assert_eq!(status["canAdd"], true);
    assert_eq!(status["canRemove"], false);
    let after = snapshot(&app.db).await;
    // The real chats stay, and so does the group the sample admin was in, with its real person now
    // its admin; every other conversation went.
    let conversations_after: HashSet<Uuid> = ids(&app.db, "select id from conversations")
        .await
        .into_iter()
        .collect();
    let staying: HashSet<Uuid> = [&real_direct, &real_chat_group, &mixed]
        .into_iter()
        .map(id_of)
        .collect();
    assert_eq!(conversations_after, staying);
    let mixed_people: Vec<(Uuid, String)> =
        sqlx::query_as("select user_id, role from conversation_members where conversation_id = $1")
            .bind(id_of(&mixed))
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(mixed_people, [(bo.id, "admin".to_owned())]);
    // Real people are told about their chats: those that went are dropped, the new admin hears
    // of the role, and the group that stayed changed.
    let events: Vec<(String, Option<Uuid>, Option<Uuid>, Value)> = sqlx::query_as(
        "select kind, user_id, conversation_id, data from realtime_outbox where id > $1 order by id",
    )
    .bind(outbox_before)
    .fetch_all(&app.db)
    .await
    .unwrap();
    let mut told: Vec<(Uuid, Value, Value)> = events
        .iter()
        .filter(|(kind, ..)| kind == "conversation.membership.changed")
        .map(|(_, user, _, data)| {
            (
                user.unwrap(),
                data["conversationId"].clone(),
                data["role"].clone(),
            )
        })
        .collect();
    told.sort_by_key(|(user, conversation, _)| (*user, conversation.to_string()));
    let mut expected: Vec<(Uuid, Value, Value)> = owners_chats
        .iter()
        .map(|chat| (owner.id, json!(chat), Value::Null))
        .chain([
            (bo.id, with_sample["id"].clone(), Value::Null),
            (bo.id, mixed["id"].clone(), json!("admin")),
        ])
        .collect();
    expected.sort_by_key(|(user, conversation, _)| (*user, conversation.to_string()));
    assert_eq!(told, expected);
    let updated: Vec<Option<Uuid>> = events
        .iter()
        .filter(|(kind, ..)| kind == "conversation.updated")
        .map(|(_, _, conversation, _)| *conversation)
        .collect();
    assert_eq!(updated, [Some(id_of(&mixed))]);

    // Every real row from before sample data arrived is still there, unchanged.
    assert_eq!(missing(&before, &after), BTreeMap::new());
    // Nothing sample is left anywhere, nor anything attached to it.
    let mut gone: HashSet<Uuid> = sample_people.clone();
    gone.extend(conversations_before.difference(&conversations_after));
    gone.extend(&sample_groups);
    gone.extend(&sample_posts);
    gone.insert(running_club);
    gone.insert(closed_sample);
    gone.insert(id_of(&in_club));
    gone.insert(id_of(&on_sample));
    assert_eq!(mentioning(&after, &gone), Vec::<String>::new());
    // Every real group that had an active admin still has one, and only real people are left.
    assert_eq!(ids(&app.db, administered).await, administered_before);
    // Real reporting lines stay: nobody real reported to a sample person, or nothing would
    // have been removed.
    let bos_manager: Option<Uuid> =
        sqlx::query_scalar("select manager_id from users where id = $1")
            .bind(bo.id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(bos_manager, Some(ada.id));
    for sql in [
        "select count(*) from users where is_sample",
        "select count(*) from groups where is_sample",
        "select count(*) from sample_data",
    ] {
        assert_eq!(scalar(&app.db, sql).await, 0, "{sql}");
    }
    // Real posts and comments written meanwhile stay as written; only the link rows to the
    // sample person they mention go.
    let kept_posts: Vec<(Uuid, String)> =
        sqlx::query_as("select id, body from posts where id = any($1) order by id")
            .bind(&kept)
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(kept_posts.len(), 2);
    assert!(kept_posts.iter().any(|(_, body)| body.contains(&mention)));
    let kept_comments: Vec<String> =
        sqlx::query_scalar("select body from comments where id = $1 and deleted_at is null")
            .bind(kept[1])
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(kept_comments, [format!("Ask {mention} about it")]);
    // Everything else that changed between the two snapshots is exactly what the rules say goes.
    let removed = missing(&just_before, &after);
    for (table, rows) in &removed {
        for row in rows {
            let value: Value = serde_json::from_str(row).unwrap();
            let refers_to_gone = value
                .as_object()
                .unwrap()
                .values()
                .filter_map(Value::as_str)
                .filter_map(|text| text.parse::<Uuid>().ok())
                .any(|id| {
                    gone.contains(&id) || sample_comment_ids_contain(&just_before, id, &gone)
                });
            // Counts go down, attachments of posts that go are detached (checked below), and the
            // real person left in a chat whose admin went becomes its admin (checked above).
            let handed_on = table == "conversation_members"
                && value["conversation_id"] == json!(id_of(&mixed))
                && value["user_id"] == json!(bo.id);
            let expected = matches!(table.as_str(), "group_hashtag_counts" | "media") || handed_on;
            assert!(
                refers_to_gone || expected,
                "{table}: removed a row that has nothing to do with sample data: {row}"
            );
        }
    }
    assert_hashtag_counts_match_posts(&app.db).await;
    // The real attachment of the real post inside a sample group is detached, as editing a post
    // detaches one, not deleted: the hourly clean-up deletes its file after 30 days.
    let (owner_of_notes, detached): (Option<Uuid>, bool) =
        sqlx::query_as("select owner_id, detached_at is not null from media where id = $1")
            .bind(id_of(&notes))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!((owner_of_notes, detached), (Some(bo.id), true));
    // Of the rest of media, only sample people's photos went (each its person's own).
    let (photos, real_media): (Vec<Value>, Vec<Value>) = removed
        .get("media")
        .into_iter()
        .flatten()
        .map(|row| serde_json::from_str::<Value>(row).unwrap())
        .partition(|row| {
            row["owner_id"]
                .as_str()
                .and_then(|id| id.parse::<Uuid>().ok())
                .is_some_and(|id| sample_people.contains(&id))
        });
    assert_eq!(
        real_media.len(),
        1,
        "only that attachment changed: {real_media:?}"
    );
    assert_eq!(photos.len(), 33, "two thirds of 50 sample people's photos");
    assert_eq!(
        scalar(&app.db, "select count(*) from media").await,
        1,
        "the real attachment, detached"
    );
    assert_eq!(
        scalar(&app.db, "select count(*) from post_attachments").await,
        0
    );
    // Sample posts had their link previews turned off, so nothing was ever fetched for them.
    assert_eq!(scalar(&app.db, "select count(*) from jobs").await, 0);
    // The removal is audited, as the owner, with what went.
    let removed_entries = app.audit("sample_data.removed").await;
    assert_eq!(removed_entries.len(), 1);
    assert_eq!(removed_entries[0].actor_user_id, Some(owner.id));
    // It counts what was sample and what was real apart, and names the real posts and comments
    // that went, with their authors.
    let details = &removed_entries[0].details;
    assert_eq!(details["photos"], 33);
    assert_eq!(details["sample"], added["counts"], "{details}");
    assert_eq!(
        details["real"],
        json!({
            "people": 0, "groups": 0, "posts": 1, "polls": 0, "comments": 4,
            "reactions": 2, "votes": 1, "views": 1, "conversations": 2, "messages": 3,
        })
    );
    assert_eq!(
        details["realPosts"],
        json!({"items": [{"id": in_club["id"], "authorId": bo.id}], "more": 0})
    );
    let mut real_comments = [
        (id_of(&on_sample), bo.id),
        (id_of(&real_reply), cy.id),
        (id_of(&reply_to_sample), ada.id),
        (id_of(&there), cy.id),
    ];
    real_comments.sort();
    let items: Vec<Value> = real_comments
        .iter()
        .map(|(id, author)| json!({"id": id, "authorId": author}))
        .collect();
    assert_eq!(details["realComments"], json!({"items": items, "more": 0}));
    // Adding works again afterwards.
    add(&app, &owner, 50).await;
}

/// A real person's files in a one-to-one with a sample person go with the conversation: nobody
/// could read them from the moment it went, and the clean-up purges them (Bellatrix).
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removal_purges_real_peoples_attachments_in_chats_that_go(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let bo = app.person("Bo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    add(&app, &owner, 50).await;
    let sample: Uuid = sqlx::query_scalar(
        "select id from users where is_sample and status = 'active' order by id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (status, with_sample) = answer(
        app.send(
            bo.post("/api/v1/conversations/direct")
                .json(json!({"userId": sample})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{with_sample}");
    let gone = app.upload(&bo, "gone.pdf", PDF).await;
    let kept = app.upload(&bo, "kept.pdf", PDF).await;
    let real = app.direct(&bo, &cy).await;
    for (conversation, upload) in [(&with_sample, &gone), (&real, &kept)] {
        let (status, message) = answer(
            app.send(
                bo.post(&format!(
                    "/api/v1/conversations/{}/messages",
                    conversation["id"].as_str().unwrap()
                ))
                .json(json!({"body": "A file", "attachments": [{"id": upload["id"]}]})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{message}");
    }

    remove(&app, &owner).await;

    let state = |upload: &Value| {
        sqlx::query_as::<_, (bool, bool)>(
            "select detached_at is not null, purge_at is not null from media where id = $1",
        )
        .bind(upload["id"].as_str().unwrap().parse::<Uuid>().unwrap())
        .fetch_one(&app.db)
    };
    assert_eq!(state(&gone).await.unwrap(), (true, true));
    assert_eq!(state(&kept).await.unwrap(), (false, false));
    let fetched = app
        .send(bo.get(&format!(
            "/api/v1/media/{}/full",
            gone["id"].as_str().unwrap()
        )))
        .await;
    assert_eq!(fetched.status(), StatusCode::NOT_FOUND);
    let fetched = app
        .send(cy.get(&format!(
            "/api/v1/media/{}/full",
            kept["id"].as_str().unwrap()
        )))
        .await;
    assert_eq!(fetched.status(), StatusCode::OK);
}

/// Sample chats show every state of a message (Bellatrix part 4): in the owner's group, an edited
/// message, a tombstone and a reply, and reactions from sample people.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sample_chats_have_reactions_replies_an_edit_and_a_deletion(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    add(&app, &owner, 50).await;
    let group: Uuid = sqlx::query_scalar(
        "select c.id from conversations c join conversation_members m on m.conversation_id = c.id \
         where c.is_sample and c.kind = 'group' and m.user_id = $1",
    )
    .bind(owner.id)
    .fetch_one(&app.db)
    .await
    .unwrap();

    let (status, page) = answer(
        app.send(owner.get(&format!("/api/v1/conversations/{group}/messages?limit=50")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let messages = page["items"].as_array().unwrap();
    let edited: Vec<&Value> = messages
        .iter()
        .filter(|m| !m["editedAt"].is_null())
        .collect();
    let deleted: Vec<&Value> = messages
        .iter()
        .filter(|m| !m["deletedAt"].is_null())
        .collect();
    let replies: Vec<&Value> = messages
        .iter()
        .filter(|m| !m["replyTo"].is_null())
        .collect();
    assert_eq!((edited.len(), deleted.len(), replies.len()), (1, 1, 1));
    assert_eq!(deleted[0]["body"], "");
    assert_eq!(deleted[0]["removedByModerator"], false);
    assert_eq!(replies[0]["replyTo"]["state"], "visible");
    assert_eq!(replies[0]["replyTo"]["id"], edited[0]["id"]);
    assert!(replies[0]["replyTo"]["excerpt"].is_string());
    // Sample people react, and sample data never reacts in the owner's name.
    let (reactions, owners): (i64, i64) =
        sqlx::query_as("select count(*), count(*) filter (where user_id = $1) from chat_reactions")
            .bind(owner.id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(reactions > 0);
    assert_eq!(owners, 0);
    let deleted_by: Option<Uuid> =
        sqlx::query_scalar("select deleted_by from chat_messages where id = $1")
            .bind(id_of(deleted[0]))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(
        deleted_by,
        Some(id_of(&deleted[0]["author"])),
        "its author's deletion"
    );

    remove(&app, &owner).await;
    assert_eq!(
        scalar(&app.db, "select count(*) from chat_reactions").await,
        0
    );
}

/// Removing sample data takes sample people's reactions wherever they are, and their messages
/// from chats that stay (telling the members with `message.deleted`); a real reply to one keeps
/// its text and loses the quote, and real reactions on real messages stay.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removal_takes_sample_reactions_and_messages_and_real_replies_lose_the_quote(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    add(&app, &owner, 50).await;
    let sample: Uuid = sqlx::query_scalar(
        "select id from users where is_sample and status = 'active' order by id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (status, group) = answer(
        app.send(
            ada.post("/api/v1/conversations")
                .json(json!({"memberIds": [bo.id, sample]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{group}");
    let group_id = id_of(&group);
    let messages_uri = format!("/api/v1/conversations/{group_id}/messages");
    let (status, first) = answer(
        app.send(ada.post(&messages_uri).json(json!({"body": "Who's in?"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    // Sample people can't sign in: their words and reactions are written as sample data would.
    let sample_message = Uuid::now_v7();
    sqlx::query(
        "with next as (update conversations set last_seq = last_seq + 1 where id = $2 \
                       returning last_seq) \
         insert into chat_messages (id, conversation_id, seq, author_id, body) \
         select $1, $2, last_seq, $3, 'Me!' from next",
    )
    .bind(sample_message)
    .bind(group_id)
    .bind(sample)
    .execute(&app.db)
    .await
    .unwrap();
    let sample_seq: i64 = sqlx::query_scalar("select seq from chat_messages where id = $1")
        .bind(sample_message)
        .fetch_one(&app.db)
        .await
        .unwrap();
    sqlx::query(
        "insert into chat_reactions (message_id, user_id, reaction) values ($1, $2, 'love')",
    )
    .bind(id_of(&first))
    .bind(sample)
    .execute(&app.db)
    .await
    .unwrap();
    let (status, reply) = answer(
        app.send(
            bo.post(&messages_uri)
                .json(json!({"body": "Great", "replyToId": sample_message})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{reply}");
    assert_eq!(reply["replyTo"]["state"], "visible");
    for (person, message) in [(&bo, id_of(&first)), (&ada, sample_message)] {
        let response = app
            .send(person.put(
                &format!("{messages_uri}/{message}/reaction"),
                json!({"type": "like"}),
            ))
            .await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    let outbox_before = scalar(&app.db, "select coalesce(max(id), 0) from realtime_outbox").await;

    remove(&app, &owner).await;

    let (status, page) = answer(app.send(ada.get(&messages_uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "the sample message went: {page}");
    assert_eq!(items[0]["id"], first["id"]);
    assert_eq!(
        items[0]["reactions"]["counts"]["love"], 0,
        "the sample reaction went"
    );
    assert_eq!(
        items[0]["reactions"]["counts"]["like"], 1,
        "the real one stayed"
    );
    assert_eq!(items[1]["id"], reply["id"]);
    assert_eq!(items[1]["body"], "Great");
    assert_eq!(items[1]["replyTo"], Value::Null, "the quote went with it");
    let deleted: Vec<(Option<Uuid>, Value)> = sqlx::query_as(
        "select conversation_id, data from realtime_outbox \
         where id > $1 and kind = 'message.deleted' order by id",
    )
    .bind(outbox_before)
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(deleted.len(), 1, "{deleted:?}");
    assert_eq!(deleted[0].0, Some(group_id));
    assert_eq!(deleted[0].1["messageId"], json!(sample_message));
    assert_eq!(deleted[0].1["seq"], json!(sample_seq));
    assert_eq!(deleted[0].1["removedByModerator"], false);
    // Ada's message lost the sample reaction: its readers get the counts again, once.
    let recounted: Vec<(Option<Uuid>, Value)> = sqlx::query_as(
        "select conversation_id, data from realtime_outbox \
         where id > $1 and kind = 'message.reactions.changed' order by id",
    )
    .bind(outbox_before)
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(
        recounted,
        [(Some(group_id), json!({"messageId": first["id"]}))]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sample_admin_doesnt_count_as_a_real_groups_admin(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let team = app.group(&ada, "Real team", "closed").await;
    add(&app, &owner, 50).await;
    let sample: Uuid =
        sqlx::query_scalar("select id from users where is_sample order by id limit 1")
            .fetch_one(&app.db)
            .await
            .unwrap();

    // A real admin brings a sample person in and makes them an admin too...
    let (status, body) = answer(
        app.send(
            ada.post(&group_uri(&team, "/members"))
                .json(json!({"userIds": [sample]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let sample_member = group_uri(&team, &format!("/members/{sample}"));
    let (status, body) = answer(
        app.send(ada.patch(&sample_member, json!({"role": "admin"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // ...but a sample admin goes when sample data does, so the real admin stays the last one.
    let own = group_uri(&team, &format!("/members/{}", ada.id));
    for call in [ada.delete(&own), ada.patch(&own, json!({"role": "member"}))] {
        let (status, code) = code(app.send(call).await).await;
        assert_eq!((status, code), (StatusCode::CONFLICT, json!("last_admin")));
    }
    // The sample admin can still be demoted or removed: the real admin is there.
    let (status, body) = answer(
        app.send(ada.patch(&sample_member, json!({"role": "member"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        app.send(ada.delete(&sample_member)).await.status(),
        StatusCode::NO_CONTENT
    );
}

/// Marks `user` as a sample person, as only a mistake could: sample people are created without
/// a password, an identity or a session.
async fn mark_as_sample(db: &PgPool, user: Uuid) {
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(user)
        .execute(db)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sample_person_with_a_password_still_cant_sign_in(db: PgPool) {
    let app = app(db);
    app.organisation().await;
    let mo = app
        .create_user("mo@example.com", "Mo Member", "member")
        .await;
    app.sign_in("mo@example.com").await;

    mark_as_sample(&app.db, mo).await;
    let (status, code) = code(
        app.send(Call::post("/api/v1/auth/login").json(json!({
            "email": "mo@example.com", "password": PASSWORD, "client": "mobile",
        })))
        .await,
    )
    .await;
    assert_eq!(
        (status, code),
        (StatusCode::UNAUTHORIZED, json!("invalid_credentials"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sample_persons_session_doesnt_work(db: PgPool) {
    let app = app(db);
    app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    assert_eq!(
        app.send(mo.get("/api/v1/auth/session")).await.status(),
        StatusCode::OK
    );

    mark_as_sample(&app.db, mo.id).await;
    let (status, code) = code(app.send(mo.get("/api/v1/auth/session")).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::UNAUTHORIZED, json!("unauthorized"))
    );
}

/// Whether `id` is a comment in `snapshot` on something in `gone` (a post), or by someone in it.
fn sample_comment_ids_contain(snapshot: &Snapshot, id: Uuid, gone: &HashSet<Uuid>) -> bool {
    let id = id.to_string();
    snapshot.get("comments").is_some_and(|rows| {
        rows.iter().any(|row| {
            let value: Value = serde_json::from_str(row).unwrap();
            value["id"].as_str() == Some(id.as_str())
                && ["post_id", "author_id", "parent_id"].iter().any(|column| {
                    value[*column]
                        .as_str()
                        .and_then(|text| text.parse::<Uuid>().ok())
                        .is_some_and(|other| {
                            gone.contains(&other) || {
                                // A reply to a comment that goes, goes too.
                                *column == "parent_id"
                                    && sample_comment_ids_contain(snapshot, other, gone)
                            }
                        })
                })
        })
    })
}

/// Holds the run lock from a connection of the test's own, as a running run would.
async fn hold_the_lock(db: &PgPool) -> PgConnection {
    let mut conn = db.acquire().await.unwrap().detach();
    let claimed: bool = sqlx::query_scalar("select pg_try_advisory_lock($1, $2)")
        .bind(LOCK_CLASS)
        .bind(LOCK_KEY)
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert!(claimed);
    conn
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn one_run_at_a_time(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;

    // A run that's working: its status row and its lock.
    sqlx::query(
        "insert into sample_data (state, people, progress, step) values ('adding', 300, 40, 'posts')",
    )
    .execute(&app.db)
    .await
    .unwrap();
    let lock = hold_the_lock(&app.db).await;
    let (status, body) = answer(app.send(owner.get(URI)).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["state"], "adding");
    assert_eq!(body["progress"], 40);
    assert_eq!(body["step"], "posts");
    assert_eq!(body["people"], 300);
    assert_eq!(body["canAdd"], false);
    assert_eq!(body["canRemove"], false);
    for call in [
        owner.post(URI).json(json!({"people": 50})),
        owner.delete(URI),
    ] {
        let (status, code) = code(app.send(call).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::CONFLICT, json!("sample_data_busy"))
        );
    }
    lock.close().await.unwrap();
    sqlx::query("delete from sample_data")
        .execute(&app.db)
        .await
        .unwrap();

    // Two real requests back to back: the second finds the first at work.
    let (first, _) = answer(app.send(owner.post(URI).json(json!({"people": 300}))).await).await;
    assert_eq!(first, StatusCode::ACCEPTED);
    let (status, second) = code(app.send(owner.post(URI).json(json!({"people": 50}))).await).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        second == json!("sample_data_busy") || second == json!("sample_data_exists"),
        "{second}"
    );
    let (status, removing) = code(app.send(owner.delete(URI)).await).await;
    assert!(
        status == StatusCode::CONFLICT && removing == json!("sample_data_busy")
            || status == StatusCode::ACCEPTED,
        "{status} {removing}"
    );
    settled(&app, &owner).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_run_cut_off_by_a_restart_shows_as_failed_and_can_be_cleared(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;

    // Adding was cut off: the status says adding, but nobody holds the lock.
    sqlx::query(
        "insert into sample_data (state, people, progress, step) values ('adding', 3000, 55, 'views')",
    )
    .execute(&app.db)
    .await
    .unwrap();
    let (_, status) = answer(app.send(owner.get(URI)).await).await;
    assert_eq!(status["state"], "failed", "{status}");
    assert!(
        status["message"]
            .as_str()
            .is_some_and(|message| message.contains("The server stopped")),
        "{status}"
    );
    assert_eq!(status["people"], 3000);
    assert_eq!(status["progress"], Value::Null);
    assert_eq!(status["canAdd"], true, "nothing was kept");
    assert_eq!(status["canRemove"], true);

    // Leftovers (as a run that wrote outside one transaction would leave) block adding until
    // they're removed.
    let leftover = Uuid::now_v7();
    sqlx::query(
        "insert into users (id, email, display_name, org_role, is_sample) \
         values ($1, 'left.over@sample.invalid', 'Left Over', 'member', true)",
    )
    .bind(leftover)
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into groups (name, privacy, created_by, is_sample) values ('Leftover', 'open', $1, true)",
    )
    .bind(leftover)
    .execute(&app.db)
    .await
    .unwrap();
    let (_, status) = answer(app.send(owner.get(URI)).await).await;
    assert_eq!(status["state"], "failed");
    assert_eq!(status["canAdd"], false);
    assert_eq!(status["canRemove"], true);
    let (status, code) = code(app.send(owner.post(URI).json(json!({"people": 50}))).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::CONFLICT, json!("sample_data_exists"))
    );
    remove(&app, &owner).await;
    assert_eq!(
        scalar(&app.db, "select count(*) from users where is_sample").await,
        0
    );
    add(&app, &owner, 50).await;

    // Removing was cut off too: it says so, and removing again finishes the job.
    sqlx::query("update sample_data set state = 'removing', progress = 35")
        .execute(&app.db)
        .await
        .unwrap();
    let (_, status) = answer(app.send(owner.get(URI)).await).await;
    assert_eq!(status["state"], "failed");
    assert!(
        status["message"]
            .as_str()
            .is_some_and(|message| message.contains("before sample data was removed")),
        "{status}"
    );
    assert_eq!(status["canRemove"], true);
    remove(&app, &owner).await;
    assert_eq!(
        scalar(&app.db, "select count(*) from users where is_sample").await,
        0
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removing_with_nothing_there_clears_a_failed_status(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    sqlx::query(
        "insert into sample_data (state, people, message, finished_at) \
         values ('failed', 300, 'Something broke.', now())",
    )
    .execute(&app.db)
    .await
    .unwrap();
    let (_, status) = answer(app.send(owner.get(URI)).await).await;
    assert_eq!(status["state"], "failed");
    assert_eq!(status["message"], "Something broke.");
    remove(&app, &owner).await;
    let removed = app.audit("sample_data.removed").await;
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].details["sample"]["people"], 0);
    assert_eq!(removed[0].details["real"]["posts"], 0);
    assert_eq!(
        removed[0].details["realPosts"],
        json!({"items": [], "more": 0})
    );
}

/// Deleting a row makes Postgres look, for every foreign key to its table, for rows still pointing
/// at it: removing 3,000 sample people and some 8,000 of their comments looks that many times a
/// key. Without an index that starts with the key's column (a partial one only if it keeps every
/// row with a value), each look reads the whole table, dead rows included, since removal deletes
/// sample posts and comments earlier in the same transaction. Only tables that stay small may go
/// without one.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleting_people_finds_what_points_at_them_through_indexes(db: PgPool) {
    let unindexed: Vec<String> = sqlx::query_scalar(
        "select c.conrelid::regclass::text || '.' || a.attname from pg_constraint c \
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] \
         where c.contype = 'f' and c.confrelid in ('users'::regclass, 'comments'::regclass) \
           and not exists ( \
               select 1 from pg_index i \
               where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1] \
                 and (i.indpred is null \
                      or pg_get_expr(i.indpred, i.indrelid) \
                         = '(' || quote_ident(a.attname) || ' IS NOT NULL)')) \
         order by 1",
    )
    .fetch_all(&db)
    .await
    .unwrap();

    // A row per announcement, invite, group, join request, requirement, poll or edit; votes
    // are found through `poll_votes_voter_idx` (post, person), which Postgres can skip through.
    // Password reset links are indexed only while open, and go a week after they're used,
    // revoked or expired (`auth::session::prune`), so at most a few per person stay.
    let small = [
        "announcements.ended_by",
        "announcements.unpublished_by",
        "comment_revisions.edited_by",
        "group_join_requests.decided_by",
        "group_join_requests.user_id",
        "group_requirements.set_by",
        "groups.created_by",
        "groups.deleted_by",
        "invites.invited_by",
        "password_resets.issued_by",
        "password_resets.user_id",
        "poll_votes.user_id",
        "polls.closed_by",
        "post_revisions.edited_by",
    ];
    assert_eq!(
        unindexed, small,
        "keys to people and comments without an index"
    );
}

/// Adding analyses every table it filled before it lets go of the run, so a removal (or anything
/// else) right after it isn't planned on statistics from before, which may say the tables are
/// empty. `last_analyze` is set only by an `ANALYZE` someone runs, never by autovacuum's.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn adding_analyses_every_table_it_filled(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let before = snapshot(&app.db).await;

    add(&app, &owner, 50).await;

    let after = snapshot(&app.db).await;
    // Bar the one audit entry.
    let filled: Vec<&str> = after
        .iter()
        .filter(|&(table, rows)| rows.len() > before.get(table).map_or(0, BTreeSet::len))
        .map(|(table, _)| table.as_str())
        .filter(|table| *table != "audit_log")
        .collect();
    assert!(filled.contains(&"post_views"), "{filled:?}");
    let unanalysed: Vec<String> = sqlx::query_scalar(
        "select relname::text from pg_stat_user_tables \
         where relname = any($1) and last_analyze is null order by 1",
    )
    .bind(&filled)
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(unanalysed, Vec::<String>::new(), "filled: {filled:?}");
}

/// Times adding and removing each size against the real database, for the report.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "slow: run with --ignored --nocapture to time each size"]
async fn timings(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    for size in [50, 300, 3000] {
        let started = Instant::now();
        let status = add(&app, &owner, size).await;
        let added = started.elapsed();
        let started = Instant::now();
        remove(&app, &owner).await;
        println!(
            "{size} people: added in {added:?}, removed in {:?}: {}",
            started.elapsed(),
            status["counts"]
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_failed_run_keeps_nothing_and_says_so(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    // Someone real already has an address the generator will use (it's deterministic), so
    // writing the sample people fails part-way through.
    let taken = beacon_server::sample_data::generate(
        50,
        beacon_server::sample_data::SEED,
        time::OffsetDateTime::now_utc(),
    )
    .unwrap()
    .people[7]
        .email
        .clone();
    let real = app.create_user(&taken, "Real Person", "member").await;
    let before = snapshot(&app.db).await;

    let (status, _) = answer(app.send(owner.post(URI).json(json!({"people": 50}))).await).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let status = settled(&app, &owner).await;

    assert_eq!(status["state"], "failed", "{status}");
    assert!(
        status["message"]
            .as_str()
            .is_some_and(|message| message.contains("nothing was kept")),
        "{status}"
    );
    assert_eq!(status["people"], 50);
    assert_eq!(status["canAdd"], true);
    assert_eq!(status["canRemove"], true);
    assert_eq!(snapshot(&app.db).await, before, "nothing changed");
    assert_eq!(
        stored_files(&app),
        (0, 0),
        "the photos made for it are taken back, files and all"
    );
    assert_eq!(app.state.media().unwrap().images_queued(), 0);
    assert!(app.audit("sample_data.added").await.is_empty());
    let email: String = sqlx::query_scalar("select email::text from users where id = $1")
        .bind(real)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(email, taken);
}

// Photos.

/// The files in the media store, and how many different files (inodes) they are.
fn stored_files(app: &TestApp) -> (usize, usize) {
    use std::os::unix::fs::MetadataExt;

    fn walk(dir: &std::path::Path, found: &mut Vec<(u64, u64)>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries {
            let path = entry.unwrap().path();
            let metadata = std::fs::metadata(&path).unwrap();
            if metadata.is_dir() {
                walk(&path, found);
            } else {
                found.push((metadata.dev(), metadata.ino()));
            }
        }
    }
    let mut found = Vec::new();
    walk(&app.media_root().join("objects"), &mut found);
    let distinct: HashSet<(u64, u64)> = found.iter().copied().collect();
    (found.len(), distinct.len())
}

/// `GET` of a path as `viewer`: its status, content type and body.
async fn fetch(app: &TestApp, viewer: &Person, path: &str) -> (StatusCode, String, Vec<u8>) {
    let response = app.send(viewer.get(path)).await;
    let status = response.status();
    let content_type = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .map(|value| value.to_str().unwrap().to_owned())
        .unwrap_or_default();
    (status, content_type, body_bytes(response).await.to_vec())
}

fn side_of(jpeg: &[u8]) -> (u32, u32) {
    let dimensions = beacon_media::probe(jpeg, beacon_media::ImageFormat::Jpeg).unwrap();
    (dimensions.width, dimensions.height)
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_thirds_of_sample_people_have_profile_photos_that_removal_takes_files_and_all(
    db: PgPool,
) {
    let app = app(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;

    add(&app, &owner, 300).await;

    // The people the generator chose, each with their own photo.
    let chosen: BTreeSet<String> = beacon_server::sample_data::generate(
        300,
        beacon_server::sample_data::SEED,
        OffsetDateTime::now_utc(),
    )
    .unwrap()
    .people
    .into_iter()
    .filter(|person| person.photo.is_some())
    .map(|person| person.email)
    .collect();
    let with: Vec<(Uuid, String, Uuid)> = sqlx::query_as(
        "select id, email::text, photo_media_id from users \
         where is_sample and photo_media_id is not null order by id",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(with.len(), 200);
    assert_eq!(
        with.iter()
            .map(|row| row.1.clone())
            .collect::<BTreeSet<_>>(),
        chosen
    );
    // Stored as if each had set it: their own media row, attached, two JPEG squares, from an
    // upload.
    let rows: Vec<Value> = sqlx::query_scalar(
        "select jsonb_build_object('theirs', m.owner_id = u.id, 'kind', m.kind, 'name', m.name, \
                    'variants', m.variant_types, 'width', m.width, 'height', m.height, \
                    'attached', m.attached_at is not null, 'current', m.detached_at is null, \
                    'source', u.photo_source) \
         from users u join media m on m.id = u.photo_media_id where u.is_sample",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(rows.len(), 200);
    let expected_row = json!({
        "theirs": true,
        "kind": "image",
        "name": "photo.jpg",
        "variants": {"large": "image/jpeg", "thumb": "image/jpeg"},
        "width": 256,
        "height": 256,
        "attached": true,
        "current": true,
        "source": "upload",
    });
    assert!(
        rows.iter().all(|row| *row == expected_row),
        "never scaled up, and each the person's own: {:?}",
        rows.iter().find(|row| **row != expected_row)
    );
    assert_eq!(scalar(&app.db, "select count(*) from media").await, 200);
    assert_eq!(
        stored_files(&app),
        (400, 80),
        "each person's two files are their own names for the two files of one of 40 photos"
    );
    assert_eq!(app.state.media().unwrap().images_queued(), 0);

    // Every answer that names a sample person carries their photo, served to anyone signed in.
    let (person, _, photo) = with[0];
    let (status, profile) = answer(
        app.send(member.get(&format!("/api/v1/users/{person}")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{profile}");
    let expected = json!({
        "thumb": format!("/api/v1/media/{photo}/thumb"),
        "large": format!("/api/v1/media/{photo}/large"),
    });
    assert_eq!(profile["photo"], expected);
    let (_, directory) = answer(
        app.send(member.get("/api/v1/users?q=sample.invalid&limit=100"))
            .await,
    )
    .await;
    let listed = directory["items"].as_array().unwrap();
    assert!(listed.iter().any(|item| item["photo"] == expected));
    assert!(
        listed.iter().any(|item| item["photo"].is_null()),
        "initials"
    );
    for (variant, side) in [("thumb", 128), ("large", 256)] {
        let (status, content_type, bytes) =
            fetch(&app, &member, expected[variant].as_str().unwrap()).await;
        assert_eq!(status, StatusCode::OK, "{variant}");
        assert_eq!(content_type, "image/jpeg");
        assert_eq!(side_of(&bytes), (side, side), "{variant}");
    }

    remove(&app, &owner).await;

    assert_eq!(scalar(&app.db, "select count(*) from media").await, 0);
    assert_eq!(stored_files(&app), (0, 0), "no file is left behind");
    let (status, _, _) = fetch(&app, &member, expected["large"].as_str().unwrap()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        app.audit("sample_data.added").await[0].details["photos"],
        200
    );
    assert_eq!(
        app.audit("sample_data.removed").await[0].details["photos"],
        200
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn real_peoples_photos_stay_when_sample_data_goes(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Member", "member").await;
    let upload = app.upload(&ada, "ada.jpg", &phone_photo(300, 300, 1)).await;
    let (status, me) = answer(
        app.send(ada.put("/api/v1/users/me/photo", json!({"uploadId": upload["id"]})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{me}");
    let media_before: Vec<Value> =
        sqlx::query_scalar("select to_jsonb(m) from media m order by id")
            .fetch_all(&app.db)
            .await
            .unwrap();
    let files_before = stored_files(&app);
    add(&app, &owner, 50).await;
    // A sample person's photo removed by an admin: detached, no longer anyone's, but still theirs.
    let removed: Uuid = sqlx::query_scalar(
        "select id from users where is_sample and photo_media_id is not null order by id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (status, _) = answer(
        app.send(owner.delete(&format!("/api/v1/users/{removed}/photo")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    remove(&app, &owner).await;

    let media_after: Vec<Value> = sqlx::query_scalar("select to_jsonb(m) from media m order by id")
        .fetch_all(&app.db)
        .await
        .unwrap();
    assert_eq!(media_after, media_before, "only Ada's photo and its upload");
    assert_eq!(stored_files(&app), files_before);
    let (status, content_type, _) =
        fetch(&app, &owner, me["photo"]["large"].as_str().unwrap()).await;
    assert_eq!(
        (status, content_type.as_str()),
        (StatusCode::OK, "image/jpeg")
    );
    let (_, again) = answer(app.send(ada.get("/api/v1/auth/session")).await).await;
    assert_eq!(again["user"]["photo"], me["photo"]);
}

/// Waits until a connection is waiting for a lock on `table`.
async fn until_waiting_on_table(db: &PgPool, table: &str) {
    let started = Instant::now();
    loop {
        let waiting: bool = sqlx::query_scalar(
            "select exists (select 1 from pg_locks \
                            where relation = $1::regclass and not granted)",
        )
        .bind(table)
        .fetch_one(db)
        .await
        .unwrap();
        if waiting {
            return;
        }
        assert!(
            started.elapsed() < Duration::from_secs(120),
            "nothing waits for {table}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Whether `media_totals` says what the media table holds.
async fn media_totals_agree(db: &PgPool) -> bool {
    sqlx::query_scalar(
        "select t.files = (select count(*) from media) \
            and t.bytes = (select coalesce(sum(size), 0) from media) \
         from media_totals t",
    )
    .fetch_one(db)
    .await
    .unwrap()
}

/// Removal holds what it deletes until it commits, seconds at 3,000 people, but never
/// `media_totals`' one row, which every media row added or deleted anywhere on the instance
/// updates: sample people's photos are only let go of in its transaction (no longer theirs, and
/// due for purging: a change of no size, which leaves the totals alone), and deleted after it.
/// Here removal is held just before its commit, with everything deleted (its audit entry waits
/// for the audit log, which the test locks), while a media row is added and deleted from another
/// connection that gives up on any lock after a second, and a file is uploaded.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn uploads_dont_wait_for_a_removal_in_progress(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    add(&app, &owner, 50).await;
    let photos = scalar(&app.db, "select count(*) from media").await;
    assert!(photos > 0);
    let options = app.db.connect_options();
    let connect = || PgConnection::connect_with(&options);
    let mut holder = connect().await.unwrap();
    sqlx::raw_sql("begin; lock table audit_log in share mode")
        .execute(&mut holder)
        .await
        .unwrap();

    let (status, body) = answer(app.send(owner.delete(URI)).await).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    until_waiting_on_table(&app.db, "audit_log").await;
    assert_eq!(
        scalar(&app.db, "select count(*) from users where is_sample").await,
        50,
        "the removal hasn't committed"
    );

    let mut uploader = connect().await.unwrap();
    sqlx::query("set lock_timeout = '1s'")
        .execute(&mut uploader)
        .await
        .unwrap();
    let added: Result<Uuid, sqlx::Error> = sqlx::query_scalar(
        "insert into media (owner_id, kind, name, content_type, size, storage_key) \
         values ($1, 'file', 'notes.pdf', 'application/pdf', 1234, 'test/notes') returning id",
    )
    .bind(member.id)
    .fetch_one(&mut uploader)
    .await;
    let added = added.expect("adding media doesn't wait for the removal");
    sqlx::query("delete from media where id = $1")
        .bind(added)
        .execute(&mut uploader)
        .await
        .expect("nor does deleting it, as the clean-up does");
    let upload = tokio::time::timeout(
        Duration::from_secs(10),
        app.upload(&member, "notes.pdf", PDF),
    )
    .await
    .expect("an upload doesn't wait for the removal");

    sqlx::query("rollback").execute(&mut holder).await.unwrap();
    assert_eq!(settled(&app, &owner).await["state"], "none");
    let left: Vec<Uuid> = ids(&app.db, "select id from media").await;
    assert_eq!(
        left,
        [upload["id"].as_str().unwrap().parse::<Uuid>().unwrap()],
        "the photos went after the commit"
    );
    assert!(media_totals_agree(&app.db).await);
    assert_eq!(
        app.audit("sample_data.removed").await[0].details["photos"],
        photos
    );
}

/// Removal deletes the photos' rows and files after it commits. If that fails, or the server
/// stops first, the rows it let go of are due for purging, so the next hourly clean-up takes them,
/// files and all, and nothing serves them meanwhile. Here every delete of a media row fails after
/// the removal commits (it only updates media before).
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn photos_a_removal_couldnt_delete_after_its_commit_go_with_the_next_clean_up(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let member = app.person("Mo Member", "member").await;
    add(&app, &owner, 50).await;
    let photos = scalar(&app.db, "select count(*) from media").await;
    assert_eq!(photos, 33);
    let photo: Uuid = sqlx::query_scalar(
        "select photo_media_id from users where photo_media_id is not null order by id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let large = format!("/api/v1/media/{photo}/large");
    assert_eq!(fetch(&app, &member, &large).await.0, StatusCode::OK);
    sqlx::raw_sql(
        "create function refuse_media_deletes() returns trigger language plpgsql as $$ \
         begin raise exception 'media deletes are refused'; end $$; \
         create trigger refuse_media_deletes before delete on media \
         for each row execute function refuse_media_deletes()",
    )
    .execute(&app.db)
    .await
    .unwrap();

    remove(&app, &owner).await;

    assert_eq!(
        scalar(&app.db, "select count(*) from users where is_sample").await,
        0
    );
    assert_eq!(
        scalar(
            &app.db,
            "select count(*) from media where owner_id is null and detached_at is not null \
             and purge_at <= now()"
        )
        .await,
        photos,
        "let go of, and due for purging"
    );
    assert_eq!(
        stored_files(&app).0,
        66,
        "their files (two each) are still there"
    );
    assert_eq!(
        fetch(&app, &member, &large).await.0,
        StatusCode::NOT_FOUND,
        "and never served"
    );
    assert!(media_totals_agree(&app.db).await);

    sqlx::raw_sql("drop trigger refuse_media_deletes on media")
        .execute(&app.db)
        .await
        .unwrap();
    let report = beacon_server::cleanup::run(&app.db, app.state.media().unwrap())
        .await
        .unwrap()
        .expect("nobody else is cleaning up");
    assert_eq!(report.purged_chat_attachments, 33, "{report:?}");
    assert_eq!(scalar(&app.db, "select count(*) from media").await, 0);
    assert_eq!(stored_files(&app), (0, 0), "no file is left behind");
    assert!(media_totals_agree(&app.db).await);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removal_refuses_while_real_people_report_to_sample_people(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let bo = app.person("Bo Member", "member").await;
    add(&app, &owner, 50).await;
    // Nothing writes reporting lines yet, but a directory sync might one day.
    let sample_manager: Uuid =
        sqlx::query_scalar("select id from users where is_sample order by id limit 1")
            .fetch_one(&app.db)
            .await
            .unwrap();
    sqlx::query("update users set manager_id = $1 where id = $2")
        .bind(sample_manager)
        .bind(bo.id)
        .execute(&app.db)
        .await
        .unwrap();
    let before = snapshot(&app.db).await;

    let (status, body) = answer(app.send(owner.delete(URI)).await).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let status = settled(&app, &owner).await;

    // Nothing is deleted, rather than leaving a real person without their manager.
    assert_eq!(status["state"], "failed", "{status}");
    assert_eq!(
        status["message"],
        "Nothing was removed: 1 real person reports to a sample person. Give them another \
         manager, then remove sample data again."
    );
    assert_eq!(status["canRemove"], true);
    assert_eq!(snapshot(&app.db).await, before, "nothing changed");
    assert!(app.audit("sample_data.removed").await.is_empty());

    // Once nobody real reports to a sample person, it goes.
    sqlx::query("update users set manager_id = null where id = $1")
        .bind(bo.id)
        .execute(&app.db)
        .await
        .unwrap();
    remove(&app, &owner).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_removal_audit_names_up_to_500_real_posts_and_comments(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let bo = app.person("Bo Member", "member").await;
    add(&app, &owner, 50).await;
    // Lots of real comments on a sample post, and real posts in a sample group, written
    // straight into the database (the API would take a while).
    let (sample_post, sample_group): (Uuid, Uuid) = sqlx::query_as(
        "select p.id, p.group_id from posts p join groups g on g.id = p.group_id \
         where g.is_sample order by p.id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into comments (post_id, author_id, body) \
         select $1, $2, 'Real comment ' || n from generate_series(1, 502) as n",
    )
    .bind(sample_post)
    .bind(bo.id)
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into posts (group_id, author_id, body) \
         select $1, $2, 'Real post ' || n from generate_series(1, 503) as n",
    )
    .bind(sample_group)
    .bind(bo.id)
    .execute(&app.db)
    .await
    .unwrap();

    remove(&app, &owner).await;

    let removed = app.audit("sample_data.removed").await;
    let details = &removed[0].details;
    assert_eq!(details["real"]["comments"], 502);
    assert_eq!(details["real"]["posts"], 503);
    for (list, more) in [("realComments", 2), ("realPosts", 3)] {
        let items = details[list]["items"].as_array().unwrap();
        assert_eq!(items.len(), 500, "{list}");
        assert_eq!(details[list]["more"], more, "{list}");
        assert!(
            items
                .iter()
                .all(|item| item["authorId"] == json!(bo.id) && item["id"].is_string()),
            "{list}"
        );
    }
}

/// Every foreign key in the schema, with what it does on delete, and what removal does about it.
/// A new key, or a key whose delete action changes (to cascade or set null, say), fails
/// `removal_knows_every_foreign_key_and_what_it_does_on_delete` until it's here.
const KNOWN_KEYS: &[(&str, &str)] = &[
    // Into people. Removal deletes what sample people did, and refuses while real people report
    // to them; the rest, sample people never do (they can't sign in) or never have.
    (
        "announcement_acknowledgements (user_id) -> users, on delete no action",
        "sample people never acknowledge",
    ),
    (
        "announcements (ended_by) -> users, on delete no action",
        "sample people never end announcements",
    ),
    (
        "announcements (unpublished_by) -> users, on delete no action",
        "sample people never un-publish announcements",
    ),
    (
        "audit_log (actor_user_id) -> users, on delete no action",
        "sample people never act",
    ),
    (
        "chat_messages (author_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "chat_messages (deleted_by) -> users, on delete no action",
        "sample people never moderate; their own deletions go with their messages",
    ),
    (
        "chat_reactions (user_id) -> users, on delete no action",
        "deleted, anywhere",
    ),
    (
        "comment_mentions (user_id) -> users, on delete no action",
        "deleted; the text stays",
    ),
    (
        "comment_reactions (user_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "comment_revisions (edited_by) -> users, on delete no action",
        "sample people never edit",
    ),
    (
        "comments (author_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "comments (deleted_by) -> users, on delete no action",
        "sample people never delete",
    ),
    (
        "content_reports (reporter_id) -> users, on delete cascade",
        "sample people never report",
    ),
    (
        "conversation_members (added_by) -> users, on delete set null",
        "sample people never add anyone (they can't sign in); anyone shown as added by one stays",
    ),
    (
        "conversation_members (user_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "conversations (direct_high) -> users, on delete no action",
        "one-to-ones with a sample person go whole",
    ),
    (
        "conversations (direct_low) -> users, on delete no action",
        "one-to-ones with a sample person go whole",
    ),
    (
        "feed_markers (user_id) -> users, on delete no action",
        "sample people never read",
    ),
    (
        "group_join_requests (decided_by) -> users, on delete no action",
        "sample people never decide",
    ),
    (
        "group_join_requests (user_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "group_members (user_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "group_required_people (user_id) -> users, on delete cascade",
        "only on sample groups' lists (a requirement never crosses the sample line), deleted \
         with the people",
    ),
    (
        "group_requirements (set_by) -> users, on delete set null",
        "never (sample people can't sign in to require a group)",
    ),
    (
        "groups (created_by) -> users, on delete no action",
        "only sample groups, deleted first",
    ),
    (
        "groups (deleted_by) -> users, on delete set null",
        "sample people never delete groups (they can't sign in)",
    ),
    (
        "identities (user_id) -> users, on delete cascade",
        "sample people have none",
    ),
    (
        "invites (invited_by) -> users, on delete no action",
        "sample people never invite",
    ),
    (
        "invites (user_id) -> users, on delete set null",
        "sample people are never invited",
    ),
    (
        "media (owner_id) -> users, on delete no action",
        "sample people's photos (they upload nothing else): rows deleted, then files after the commit",
    ),
    (
        "moderation_cases (author_id) -> users, on delete cascade",
        "cases about what sample people wrote go with them",
    ),
    (
        "moderation_cases (resolved_by) -> users, on delete no action",
        "sample people never moderate",
    ),
    (
        "notifications (actor_id) -> users, on delete cascade",
        "deleted with the people",
    ),
    (
        "notifications (recipient_id) -> users, on delete cascade",
        "deleted with the people",
    ),
    (
        "password_credentials (user_id) -> users, on delete cascade",
        "sample people have none",
    ),
    (
        "password_resets (issued_by) -> users, on delete no action",
        "sample people never create reset links",
    ),
    (
        "password_resets (user_id) -> users, on delete cascade",
        "sample people never get reset links",
    ),
    (
        "poll_votes (user_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "polls (closed_by) -> users, on delete no action",
        "only sample polls, deleted first",
    ),
    (
        "post_mentions (user_id) -> users, on delete no action",
        "deleted; the text stays",
    ),
    (
        "post_reactions (user_id) -> users, on delete no action",
        "deleted",
    ),
    (
        "post_revisions (edited_by) -> users, on delete no action",
        "sample people never edit",
    ),
    (
        "post_subscriptions (user_id) -> users, on delete cascade",
        "deleted with the people",
    ),
    (
        "post_views (user_id) -> users, on delete no action",
        "deleted",
    ),
    ("posts (author_id) -> users, on delete no action", "deleted"),
    (
        "saved_posts (user_id) -> users, on delete cascade",
        "sample people never save; deleted with the people",
    ),
    (
        "posts (deleted_by) -> users, on delete no action",
        "sample people never delete",
    ),
    (
        "posts (pinned_by) -> users, on delete no action",
        "sample people never pin",
    ),
    (
        "sessions (user_id) -> users, on delete cascade",
        "sample people have none",
    ),
    (
        "users (manager_id) -> users, on delete set null",
        "refused while real people report to sample people",
    ),
    // Into sample groups.
    (
        "group_hashtag_counts (group_id) -> groups, on delete no action",
        "deleted",
    ),
    (
        "group_join_requests (group_id) -> groups, on delete cascade",
        "deleted with the group",
    ),
    (
        "group_members (group_id) -> groups, on delete cascade",
        "deleted with the group",
    ),
    (
        "group_requirements (group_id) -> groups, on delete cascade",
        "deleted with the group",
    ),
    (
        "group_required_people (group_id) -> group_requirements, on delete cascade",
        "deleted with the requirement, which goes with the group",
    ),
    ("posts (group_id) -> groups, on delete no action", "deleted"),
    (
        "notifications (group_id) -> groups, on delete cascade",
        "deleted with the group",
    ),
    (
        "moderation_cases (group_id) -> groups, on delete cascade",
        "cases about what was in sample groups go with them",
    ),
    // Into the posts that go.
    (
        "notifications (post_id) -> posts, on delete cascade",
        "deleted with the posts",
    ),
    (
        "moderation_cases (post_id) -> posts, on delete cascade",
        "cases about the posts, and their comments, go with them",
    ),
    (
        "announcements (post_id) -> posts, on delete no action",
        "only their authors publish posts, so announcements are real people's posts in the \
         company group, which stay",
    ),
    (
        "comments (post_id) -> posts, on delete no action",
        "deleted",
    ),
    ("polls (post_id) -> posts, on delete no action", "deleted"),
    (
        "post_attachments (post_id) -> posts, on delete no action",
        "deleted; the media is detached",
    ),
    (
        "post_hashtags (post_id) -> posts, on delete cascade",
        "deleted; counts in groups that stay go down",
    ),
    (
        "post_mentions (post_id) -> posts, on delete cascade",
        "deleted",
    ),
    (
        "post_reactions (post_id) -> posts, on delete no action",
        "deleted",
    ),
    (
        "post_revisions (post_id) -> posts, on delete no action",
        "deleted",
    ),
    (
        "post_subscriptions (post_id) -> posts, on delete cascade",
        "deleted with the posts, real people's too",
    ),
    (
        "saved_posts (post_id) -> posts, on delete cascade",
        "deleted with the posts: real people's saves of sample posts go",
    ),
    (
        "post_views (post_id) -> posts, on delete no action",
        "deleted",
    ),
    // Into announcements, which stay.
    (
        "announcement_acknowledgements (announcement_id) -> announcements, on delete cascade",
        "announcements stay",
    ),
    // Into the comments that go.
    (
        "comment_mentions (comment_id) -> comments, on delete cascade",
        "deleted",
    ),
    (
        "comment_reactions (comment_id) -> comments, on delete no action",
        "deleted",
    ),
    (
        "comment_revisions (comment_id) -> comments, on delete no action",
        "deleted",
    ),
    (
        "comments (parent_id, post_id) -> comments, on delete no action",
        "replies go with their parents",
    ),
    (
        "notifications (comment_id, post_id) -> comments, on delete cascade",
        "deleted with the comments",
    ),
    (
        "moderation_cases (comment_id) -> comments, on delete cascade",
        "cases about the comments go with them",
    ),
    // Into the polls that go.
    (
        "poll_options (post_id) -> polls, on delete no action",
        "deleted",
    ),
    (
        "poll_votes (option_id, post_id) -> poll_options, on delete no action",
        "deleted",
    ),
    (
        "poll_votes (post_id) -> polls, on delete no action",
        "deleted",
    ),
    // Into the conversations that go.
    (
        "chat_messages (conversation_id) -> conversations, on delete cascade",
        "deleted first",
    ),
    (
        "conversation_members (conversation_id) -> conversations, on delete cascade",
        "deleted first",
    ),
    // Into the messages that go.
    (
        "chat_message_attachments (message_id) -> chat_messages, on delete cascade",
        "deleted with their messages; a trigger marks the media for the clean-up to purge",
    ),
    (
        "chat_messages (reply_to_id) -> chat_messages, on delete set null",
        "real replies to sample messages keep their text and lose the quote",
    ),
    (
        "chat_reactions (message_id) -> chat_messages, on delete cascade",
        "deleted with their messages",
    ),
    (
        "moderation_cases (message_id) -> chat_messages, on delete set null",
        "a real person's message in a sample conversation keeps its case, the message gone; \
         sample people's go with them",
    ),
    // Into cases, which go with what they're about.
    (
        "content_reports (case_id) -> moderation_cases, on delete cascade",
        "deleted with their cases",
    ),
    (
        "content_reports (snapshot_id) -> content_snapshots, on delete cascade",
        "deleted with their cases",
    ),
    (
        "content_snapshots (case_id) -> moderation_cases, on delete cascade",
        "deleted with their cases",
    ),
    (
        "notifications (case_id) -> moderation_cases, on delete cascade",
        "what reporters and authors were told about a case goes with it",
    ),
    // Into media, which removal only detaches, but for sample people's photos.
    (
        "instance (logo_media_id) -> media, on delete no action",
        "the organisation's logo is never sample media",
    ),
    (
        "chat_message_attachments (media_id) -> media, on delete no action",
        "deleted with their messages first; sample people never upload",
    ),
    (
        "link_previews (image_media_id) -> media, on delete no action",
        "media rows stay",
    ),
    (
        "post_attachments (media_id) -> media, on delete no action",
        "deleted with their posts",
    ),
    (
        "users (photo_media_id) -> media, on delete set null",
        "cleared on sample people as their photos go, just before they do; real people's photos stay",
    ),
];

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn removal_knows_every_foreign_key_and_what_it_does_on_delete(db: PgPool) {
    let keys: Vec<String> = sqlx::query_scalar(
        "select format('%s (%s) -> %s, on delete %s', c.conrelid::regclass, \
                    (select string_agg(a.attname, ', ' order by k.n) \
                     from unnest(c.conkey) with ordinality as k (attnum, n) \
                     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum), \
                    c.confrelid::regclass, \
                    case c.confdeltype when 'a' then 'no action' when 'r' then 'restrict' \
                        when 'c' then 'cascade' when 'n' then 'set null' \
                        when 'd' then 'set default' end) \
         from pg_constraint c join pg_namespace n on n.oid = c.connamespace \
         where c.contype = 'f' and n.nspname = 'public' \
         order by 1",
    )
    .fetch_all(&db)
    .await
    .unwrap();
    let known: BTreeSet<&str> = KNOWN_KEYS.iter().map(|(key, _)| *key).collect();
    let unknown: Vec<&String> = keys
        .iter()
        .filter(|key| !known.contains(key.as_str()))
        .collect();
    assert!(
        unknown.is_empty(),
        "removing sample data doesn't know about {unknown:?}: decide what it does with each \
         (see crates/server/src/sample_data/remove.rs), then add it to KNOWN_KEYS"
    );
    let stale: Vec<&&str> = known
        .iter()
        .filter(|key| !keys.iter().any(|k| k == *key))
        .collect();
    assert!(
        stale.is_empty(),
        "KNOWN_KEYS lists keys that are gone: {stale:?}"
    );
}

/// A server with sample data turned on, on a pool of 5 connections that waits up to 5 s for
/// one, as the server's own pool (of 20) does.
async fn app_on_a_small_pool(pool_opts: PgPoolOptions, connect_opts: &PgConnectOptions) -> TestApp {
    let db = pool_opts
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(connect_opts.clone())
        .await
        .unwrap();
    app(db)
}

/// Waits until `count` sessions of the test's database wait for a lock, asking on `monitor`, a
/// connection of the test's own: the pool may be all used up.
async fn until_waiting(monitor: &mut PgConnection, count: usize) {
    for _ in 0..1000 {
        let waiting: i64 = sqlx::query_scalar(
            "select count(*) from pg_stat_activity \
             where datname = current_database() and wait_event_type = 'Lock'",
        )
        .fetch_one(&mut *monitor)
        .await
        .unwrap();
        if waiting >= i64::try_from(count).unwrap() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("{count} sessions never waited for a lock");
}

/// A removal that every connection of the pool is waiting for: it starts while the test holds a
/// sample post, so the run stops once it has locked the sample groups; then each of `joiners`
/// asks to join a sample group and waits for the run, on a connection of the pool. Returns the
/// join requests and when the test let go of the post.
async fn removal_the_whole_pool_waits_for(
    app: &TestApp,
    owner: &Person,
    joiners: &[Person],
    connect_opts: &PgConnectOptions,
) -> (Vec<JoinHandle<(StatusCode, Value)>>, Instant) {
    let club: Uuid = sqlx::query_scalar(
        "select id from groups where is_sample and privacy = 'open' order by name limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let post: Uuid = sqlx::query_scalar(
        "select p.id from posts p join users u on u.id = p.author_id \
         where u.is_sample order by p.id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let mut monitor = PgConnection::connect_with(connect_opts).await.unwrap();
    let mut holder = PgConnection::connect_with(connect_opts).await.unwrap();
    sqlx::query("begin").execute(&mut holder).await.unwrap();
    sqlx::query("select 1 from posts where id = $1 for update")
        .bind(post)
        .execute(&mut holder)
        .await
        .unwrap();

    let (status, body) = answer(app.send(owner.delete(URI)).await).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    until_waiting(&mut monitor, 1).await;
    let joins: Vec<_> = joiners
        .iter()
        .map(|person| {
            send_in_background(app, person.post(&group_uri(&json!({"id": club}), "/join")))
        })
        .collect();
    until_waiting(&mut monitor, 1 + joiners.len()).await;

    sqlx::query("rollback").execute(&mut holder).await.unwrap();
    (joins, Instant::now())
}

async fn five_people(app: &TestApp) -> Vec<Person> {
    let mut people = Vec::new();
    for name in ["Ann One", "Ben Two", "Cat Three", "Dan Four", "Eve Five"] {
        people.push(app.person(name, "member").await);
    }
    people
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_removal_the_whole_pool_waits_for_still_finishes_at_once(
    pool_opts: PgPoolOptions,
    connect_opts: PgConnectOptions,
) {
    let app = app_on_a_small_pool(pool_opts, &connect_opts).await;
    let owner = app.organisation().await;
    let joiners = five_people(&app).await;
    add(&app, &owner, 50).await;

    let (joins, let_go) =
        removal_the_whole_pool_waits_for(&app, &owner, &joiners, &connect_opts).await;
    // Progress is only for show: with no connection to spare, the run skips it rather than wait
    // for one, which would only come once the run itself had finished.
    for join in joins {
        let (status, body) = join.await.unwrap();
        assert_eq!(status, StatusCode::NOT_FOUND, "the group went: {body}");
    }
    let elapsed = let_go.elapsed();
    assert!(
        elapsed < Duration::from_secs(3),
        "the removal took {elapsed:?}"
    );
    let status = settled(&app, &owner).await;
    assert_eq!(status["state"], "none", "{status}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_refused_removal_lets_go_of_its_rows_before_it_waits_for_anything(
    pool_opts: PgPoolOptions,
    connect_opts: PgConnectOptions,
) {
    let app = app_on_a_small_pool(pool_opts, &connect_opts).await;
    let owner = app.organisation().await;
    let joiners = five_people(&app).await;
    add(&app, &owner, 50).await;
    sqlx::query(
        "update users set manager_id = (select id from users where is_sample order by id limit 1) \
         where id = $1",
    )
    .bind(joiners[0].id)
    .execute(&app.db)
    .await
    .unwrap();

    let (joins, let_go) =
        removal_the_whole_pool_waits_for(&app, &owner, &joiners, &connect_opts).await;
    // The refusal rolls back, so the requests waiting for its rows go ahead, and it says why on
    // its own connection, not one it would have to wait for.
    for join in joins {
        let (status, body) = join.await.unwrap();
        assert_eq!(status, StatusCode::OK, "joined: {body}");
    }
    let elapsed = let_go.elapsed();
    assert!(
        elapsed < Duration::from_secs(3),
        "the refusal took {elapsed:?}"
    );
    let status = settled(&app, &owner).await;
    assert_eq!(status["state"], "failed", "{status}");
    assert!(
        status["message"]
            .as_str()
            .is_some_and(|message| message.starts_with("Nothing was removed: 1 real person")),
        "{status}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_mention_of_someone_deleted_meanwhile_is_dropped_not_refused(db: PgPool) {
    let app = app(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let kay = app.person("Kay Kept", "member").await;
    let post = app.write(&owner, &company, "Hello").await;

    for (kind, table, column) in [
        ("post", "post_mentions", "post_id"),
        ("comment", "comment_mentions", "comment_id"),
    ] {
        // Someone deleted outright, as removing sample data deletes sample people, just as a
        // post or comment mentioning them arrives.
        let gone = Uuid::now_v7();
        sqlx::query(
            "insert into users (id, email, display_name, org_role) \
             values ($1, $2, 'Gone Person', 'member')",
        )
        .bind(gone)
        .bind(format!("gone.{kind}@sample.invalid"))
        .execute(&app.db)
        .await
        .unwrap();
        let body = format!(
            "Thanks @[Kay Kept](user:{}) and @[Gone Person](user:{gone})",
            kay.id
        );
        let mut removal = app.db.begin().await.unwrap();
        sqlx::query("delete from users where id = $1")
            .bind(gone)
            .execute(&mut *removal)
            .await
            .unwrap();
        let call = if kind == "post" {
            owner
                .post(&group_uri(&company, "/posts"))
                .json(json!({"body": body}))
        } else {
            owner
                .post(&post_uri(&post, "/comments"))
                .json(json!({"body": body}))
        };
        let sent = send_in_background(&app, call);
        until_waiting_for_locks(&app, 1).await;
        removal.commit().await.unwrap();

        // It's written, mentioning whoever is still there, as a mention of no one is dropped.
        let (status, written) = sent.await.unwrap();
        assert_eq!(status, StatusCode::CREATED, "{kind}: {written}");
        let mentioned: Vec<Uuid> = sqlx::query_scalar(AssertSqlSafe(format!(
            "select user_id from {table} where {column} = $1"
        )))
        .bind(id_of(&written))
        .fetch_all(&app.db)
        .await
        .unwrap();
        assert_eq!(mentioned, [kay.id], "{kind}");
    }
}
