//! Reading the audit log: who may, what each entry says, the filters, their validation and
//! paging.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{CLIENT_IP, Call, TestApp};
use common::groups::{Person, answer, code, id_of};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const AUDIT: &str = "/api/v1/admin/audit";

/// A page of the log as `viewer` reads it with `query` (`?…` or empty).
async fn read(app: &TestApp, viewer: &Person, query: &str) -> Value {
    let (status, page) = answer(app.send(viewer.get(&format!("{AUDIT}{query}"))).await).await;
    assert_eq!(status, StatusCode::OK, "{query}: {page}");
    page
}

/// The problem `viewer` gets for `query`: its status, and the fields it names.
async fn refused(app: &TestApp, viewer: &Person, query: &str) -> (StatusCode, Vec<String>) {
    let (status, problem) = answer(app.send(viewer.get(&format!("{AUDIT}{query}"))).await).await;
    let fields = problem["errors"]
        .as_array()
        .map(|errors| {
            errors
                .iter()
                .map(|error| error["field"].as_str().unwrap().to_owned())
                .collect()
        })
        .unwrap_or_default();
    (status, fields)
}

fn actions(page: &Value) -> Vec<&str> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|entry| entry["action"].as_str().unwrap())
        .collect()
}

fn ids(page: &Value) -> Vec<Uuid> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(id_of)
        .collect()
}

/// Writes an entry straight into the log, as the server (or a migration) would.
async fn seed(
    app: &TestApp,
    actor: Option<Uuid>,
    action: &str,
    target: (&str, Option<Uuid>),
    at: &str,
) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into audit_log (id, actor_user_id, action, target_type, target_id, details, \
         created_at) values ($1, $2, $3, $4, $5, $6, $7::timestamptz)",
    )
    .bind(id)
    .bind(actor)
    .bind(action)
    .bind(target.0)
    .bind(target.1)
    .bind(json!({"seeded": true}))
    .bind(at)
    .execute(&app.db)
    .await
    .unwrap();
    id
}

async fn entry_count(app: &TestApp) -> i64 {
    sqlx::query_scalar("select count(*) from audit_log")
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_read_the_log_and_nobody_else(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;

    for viewer in [&owner, &admin] {
        let page = read(&app, viewer, "").await;
        assert_eq!(actions(&page), ["setup.completed", "group.created"]);
    }
    assert_eq!(
        code(app.send(member.get(AUDIT)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(Call::get(AUDIT)).await).await,
        (StatusCode::UNAUTHORIZED, json!("unauthorized"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn entries_say_who_did_what_to_what_from_where(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let grace = app.person("Grace Hopper", "member").await;
    let group = app.group(&owner, "Engines", "open").await;
    let (status, _) = answer(
        app.send(
            owner
                .post(&format!("/api/v1/groups/{}/members", id_of(&group)))
                .json(json!({"userIds": [grace.id]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let page = read(&app, &owner, "").await;

    assert_eq!(
        actions(&page),
        [
            "group.member_added",
            "group.created",
            "setup.completed",
            "group.created"
        ]
    );
    let added = &page["items"][0];
    let mut keys: Vec<&str> = added
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "action",
            "actor",
            "createdAt",
            "details",
            "id",
            "ip",
            "targetDeleted",
            "targetId",
            "targetLabel",
            "targetType"
        ]
    );
    assert_eq!(added["targetDeleted"], false);
    assert_eq!(
        added["actor"],
        json!({
            "id": owner.id, "displayName": "Olive Owner", "jobTitle": null, "department": null,
            "photo": null,
        })
    );
    assert_eq!(added["targetType"], "group");
    assert_eq!(added["targetId"], json!(id_of(&group)));
    assert_eq!(added["targetLabel"], "Engines");
    assert_eq!(added["ip"], CLIENT_IP);
    assert_eq!(
        added["details"],
        json!({"userId": grace.id, "role": "member"})
    );
    let created_at = added["createdAt"].as_str().unwrap();
    assert!(
        time::OffsetDateTime::parse(created_at, &time::format_description::well_known::Rfc3339)
            .is_ok(),
        "{created_at}"
    );
    let setup = &page["items"][2];
    assert_eq!(
        (
            &setup["targetType"],
            &setup["targetId"],
            &setup["targetLabel"]
        ),
        (&json!("instance"), &Value::Null, &Value::Null)
    );
    assert_eq!(setup["details"], json!({"orgName": "Example Ltd"}));
    assert_eq!(page["items"][3]["targetLabel"], "Everyone");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_and_invites_are_labelled_by_name_and_email(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (status, _) = answer(
        app.send(owner.patch("/api/v1/users/me", json!({"jobTitle": "Founder"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = answer(
        app.send(
            owner
                .post("/api/v1/invites")
                .json(json!({"email": "new@example.com"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let page = read(&app, &owner, "?action=user.updated,invite.created").await;

    let labels: Vec<(&str, &str)> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            (
                entry["targetType"].as_str().unwrap(),
                entry["targetLabel"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        labels,
        [("invite", "new@example.com"), ("user", "Olive Owner")]
    );
    assert_eq!(page["items"][1]["actor"]["jobTitle"], "Founder");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_system_acts_as_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company: Uuid = sqlx::query_scalar("select id from groups where is_company")
        .fetch_one(&app.db)
        .await
        .unwrap();
    // As migration 0004 did for organisations set up before groups existed.
    let system = seed(
        &app,
        None,
        "group.created",
        ("group", Some(company)),
        "2026-12-31T10:00:00Z",
    )
    .await;

    let page = read(&app, &owner, "?actor=system").await;

    assert_eq!(ids(&page), [system]);
    assert_eq!(page["items"][0]["actor"], Value::Null);
    assert_eq!(page["items"][0]["ip"], Value::Null);
    assert_eq!(page["items"][0]["targetLabel"], "Everyone");
    let everyone = read(&app, &owner, "").await;
    assert_eq!(everyone["items"][2]["actor"], Value::Null, "{everyone}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filters_by_actions_and_prefixes(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = Some(Uuid::now_v7());
    seed(
        &app,
        Some(owner.id),
        "group.archived",
        ("group", group),
        "2026-12-01T00:00:00Z",
    )
    .await;
    seed(
        &app,
        Some(owner.id),
        "post.removed",
        ("post", group),
        "2026-12-02T00:00:00Z",
    )
    .await;
    seed(
        &app,
        Some(owner.id),
        "post.pinned",
        ("post", group),
        "2026-12-03T00:00:00Z",
    )
    .await;

    let one = read(&app, &owner, "?action=post.removed").await;
    assert_eq!(actions(&one), ["post.removed"]);
    let several = read(&app, &owner, "?action=post.removed,setup.completed").await;
    assert_eq!(actions(&several), ["setup.completed", "post.removed"]);
    let prefix = read(&app, &owner, "?action=group.").await;
    assert_eq!(actions(&prefix), ["group.created", "group.archived"]);
    let mixed = read(&app, &owner, "?action=post.,%20setup.completed").await;
    assert_eq!(
        actions(&mixed),
        ["setup.completed", "post.pinned", "post.removed"]
    );
    let blank = read(&app, &owner, "?action=").await;
    assert_eq!(blank["items"].as_array().unwrap().len(), 5);

    for bad in [
        "?action=post.deleted",
        "?action=posts.",
        "?action=post",
        "?action=post.removed,,group.",
        "?action=.",
        "?action=%25",
    ] {
        assert_eq!(
            refused(&app, &owner, bad).await,
            (StatusCode::UNPROCESSABLE_ENTITY, vec!["action".to_owned()]),
            "{bad}"
        );
    }
    let too_many = format!("?action={}", vec!["post.removed"; 51].join(","));
    assert_eq!(
        refused(&app, &owner, &too_many).await,
        (StatusCode::UNPROCESSABLE_ENTITY, vec!["action".to_owned()])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filters_by_actor(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let by_admin = seed(
        &app,
        Some(admin.id),
        "post.removed",
        ("post", Some(Uuid::now_v7())),
        "2026-12-02T00:00:00Z",
    )
    .await;

    assert_eq!(
        ids(&read(&app, &owner, &format!("?actor={}", admin.id)).await),
        [by_admin]
    );
    assert_eq!(
        actions(&read(&app, &owner, &format!("?actor={}", owner.id)).await),
        ["setup.completed", "group.created"]
    );
    let nobody = read(&app, &owner, &format!("?actor={}", Uuid::now_v7())).await;
    assert_eq!(nobody["items"], json!([]));
    for bad in ["?actor=ada", "?actor=SYSTEM", "?actor=1234"] {
        assert_eq!(
            refused(&app, &owner, bad).await,
            (StatusCode::UNPROCESSABLE_ENTITY, vec!["actor".to_owned()]),
            "{bad}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filters_by_target(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (one, other) = (Uuid::now_v7(), Uuid::now_v7());
    let pinned = seed(
        &app,
        Some(owner.id),
        "post.pinned",
        ("post", Some(one)),
        "2026-12-01T00:00:00Z",
    )
    .await;
    let removed = seed(
        &app,
        Some(owner.id),
        "post.removed",
        ("post", Some(one)),
        "2026-12-02T00:00:00Z",
    )
    .await;
    seed(
        &app,
        Some(owner.id),
        "post.pinned",
        ("post", Some(other)),
        "2026-12-03T00:00:00Z",
    )
    .await;

    assert_eq!(
        ids(&read(&app, &owner, &format!("?targetType=post&targetId={one}")).await),
        [removed, pinned]
    );
    assert_eq!(
        actions(&read(&app, &owner, "?targetType=instance").await),
        ["setup.completed"]
    );
    assert_eq!(
        read(&app, &owner, "?targetType=post").await["items"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    let cases = [
        (format!("?targetId={one}"), "targetId"),
        ("?targetType=post&targetId=nope".to_owned(), "targetId"),
        ("?targetType=posts".to_owned(), "targetType"),
        ("?targetType=Post".to_owned(), "targetType"),
    ];
    for (bad, field) in cases {
        assert_eq!(
            refused(&app, &owner, &bad).await,
            (StatusCode::UNPROCESSABLE_ENTITY, vec![field.to_owned()]),
            "{bad}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filters_by_time_from_inclusive_to_exclusive(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let target = ("post", Some(Uuid::now_v7()));
    let first = seed(
        &app,
        Some(owner.id),
        "post.pinned",
        target,
        "2026-12-01T00:00:00Z",
    )
    .await;
    let second = seed(
        &app,
        Some(owner.id),
        "post.unpinned",
        target,
        "2026-12-02T00:00:00Z",
    )
    .await;
    let third = seed(
        &app,
        Some(owner.id),
        "post.pinned",
        target,
        "2026-12-03T00:00:00Z",
    )
    .await;

    let range = read(
        &app,
        &owner,
        "?from=2026-12-01T00:00:00Z&to=2026-12-03T00:00:00Z",
    )
    .await;
    assert_eq!(ids(&range), [second, first]);
    let since = read(&app, &owner, "?from=2026-12-02T00:00:00Z&targetType=post").await;
    assert_eq!(ids(&since), [third, second]);
    let until = read(&app, &owner, "?to=2026-12-02T00:00:00%2B01:00").await;
    assert_eq!(ids(&until), [first]);

    let cases = [
        ("?from=yesterday", vec!["from"]),
        // Valid RFC 3339, but the year 10000 in UTC: past what the server can ask Postgres about.
        ("?to=9999-12-31T23:59:59-23:59", vec!["to"]),
        ("?from=9999-12-31T23:59:59-23:59", vec!["from"]),
        ("?to=2026-12-01", vec!["to"]),
        (
            "?from=2026-12-02T00:00:00Z&to=2026-12-02T00:00:00Z",
            vec!["to"],
        ),
        (
            "?from=2026-12-03T00:00:00Z&to=2026-12-02T00:00:00Z",
            vec!["to"],
        ),
    ];
    for (bad, fields) in cases {
        assert_eq!(
            refused(&app, &owner, bad).await,
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                fields.into_iter().map(str::to_owned).collect()
            ),
            "{bad}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_problem_with_the_filters_is_named_at_once(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    let (status, mut fields) = refused(
        &app,
        &owner,
        "?action=nope&actor=nope&targetType=nope&from=nope&to=nope&limit=0&cursor=nope",
    )
    .await;

    fields.sort_unstable();
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        fields,
        [
            "action",
            "actor",
            "cursor",
            "from",
            "limit",
            "targetType",
            "to"
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn pages_newest_first_with_a_cursor(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let target = ("post", Some(Uuid::now_v7()));
    let mut seeded = Vec::new();
    // Two entries share each moment, as entries written in one transaction do: the later one
    // comes first.
    for at in ["2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"] {
        for _ in 0..2 {
            seeded.push(seed(&app, Some(owner.id), "post.pinned", target, at).await);
        }
    }
    seeded.push(
        seed(
            &app,
            Some(owner.id),
            "post.pinned",
            target,
            "2026-12-03T00:00:00Z",
        )
        .await,
    );
    seeded.reverse();

    let mut pages = Vec::new();
    let mut cursor = String::new();
    loop {
        let page = read(&app, &owner, &format!("?targetType=post&limit=2{cursor}")).await;
        pages.push(ids(&page));
        match page["nextCursor"].as_str() {
            Some(next) => cursor = format!("&cursor={next}"),
            None => break,
        }
    }

    assert_eq!(pages, [&seeded[0..2], &seeded[2..4], &seeded[4..5]]);
    let all = read(&app, &owner, "?targetType=post&limit=5").await;
    assert_eq!(ids(&all), seeded);
    assert_eq!(all["nextCursor"], Value::Null);
    for bad in ["?limit=0", "?limit=101", "?limit=ten"] {
        assert_eq!(
            refused(&app, &owner, bad).await,
            (StatusCode::UNPROCESSABLE_ENTITY, vec!["limit".to_owned()]),
            "{bad}"
        );
    }
    // Another list's cursor doesn't fit.
    let feed = "eyJwIjoiMDE5MGE1ZDItMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxIn0";
    assert_eq!(
        refused(&app, &owner, &format!("?cursor={feed}")).await,
        (StatusCode::UNPROCESSABLE_ENTITY, vec!["cursor".to_owned()])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reading_the_log_is_not_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let before = entry_count(&app).await;

    read(&app, &owner, "").await;
    read(&app, &owner, "?action=group.").await;

    assert_eq!(entry_count(&app).await, before);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn secret_groups_entries_name_them_to_owners_and_admins(db: PgPool) {
    // Peacock: the log's readers see every group, so a secret group they aren't in is labelled
    // and keeps its details, as any group's entries do.
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo", "member").await;
    let secret = app.group(&mo, "Skunkworks", "secret").await;
    let query = format!("?targetType=group&targetId={}", id_of(&secret));

    for reader in [&owner, &admin] {
        let page = read(&app, reader, &query).await;
        let created = &page["items"][0];
        assert_eq!(created["action"], "group.created");
        assert_eq!(created["targetLabel"], "Skunkworks");
        assert_eq!(created["details"]["name"], "Skunkworks");
        assert_eq!(created["details"]["privacy"], "secret");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_group_that_is_gone_stays_nameless(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ada Admin", "admin").await;
    let secret = app.group(&owner, "Skunkworks", "secret").await;
    // As removing sample data deletes sample groups.
    sqlx::query("delete from groups where id = $1")
        .bind(id_of(&secret))
        .execute(&app.db)
        .await
        .unwrap();
    let query = format!("?targetType=group&targetId={}", id_of(&secret));

    // Nobody can tell any more whether it was secret, or who was in it.
    for viewer in [&admin, &owner] {
        let page = read(&app, viewer, &query).await;
        let created = &page["items"][0];
        assert_eq!(created["action"], "group.created");
        assert_eq!(created["targetLabel"], Value::Null);
        assert_eq!(
            created["details"],
            json!({"privacy": "secret", "posting": "members"})
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn gone_groups_entries_stay_stripped(db: PgPool) {
    // A group that's gone (removed with sample data) can't say any more whether it was secret, so
    // its entries keep only the allowlisted facts, for every reader.
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let outsider = app.person("Ada Admin", "admin").await;
    let joiner = app.person("Priya Admin", "admin").await;
    let (theo, mia, sam) = (
        app.person("Theo", "member").await,
        app.person("Mia", "member").await,
        app.person("Sam", "member").await,
    );
    // Requests happen in closed groups, which may become secret later.
    let group = app.group(&owner, "Skunkworks", "closed").await;
    let uri = |rest: &str| format!("/api/v1/groups/{}{rest}", id_of(&group));
    let mut requests = Vec::new();
    for person in [&theo, &mia] {
        let (status, joined) = answer(app.send(person.post(&uri("/join"))).await).await;
        assert_eq!(status, StatusCode::OK, "{joined}");
        requests.push(joined["request"]["id"].as_str().unwrap().to_owned());
    }
    let calls = [
        owner.post(&uri(&format!("/join-requests/{}/approve", requests[0]))),
        owner.post(&uri(&format!("/join-requests/{}/decline", requests[1]))),
        owner
            .post(&uri("/members"))
            .json(json!({"userIds": [sam.id]})),
        owner.patch(
            &uri(&format!("/members/{}", sam.id)),
            json!({"role": "moderator"}),
        ),
        owner.delete(&uri(&format!("/members/{}", sam.id))),
        // From the admin console: an admin appointed, and the group made secret.
        joiner
            .post(&format!("/api/v1/admin/groups/{}/admins", id_of(&group)))
            .json(json!({"userId": theo.id})),
        owner.put(
            &format!("/api/v1/admin/groups/{}/privacy", id_of(&group)),
            json!({"privacy": "secret"}),
        ),
        // An admin outside reads it (audited), and another joins it (audited).
        outsider.get(&uri("")),
        joiner.post(&uri("/join")),
        owner.patch(&uri(""), json!({"description": "Top secret."})),
        owner.post(&uri("/archive")),
        owner.post(&uri("/unarchive")),
    ];
    for call in calls {
        let (status, body) = answer(app.send(call).await).await;
        assert!(status.is_success(), "{status}: {body}");
    }
    let query = format!("?targetType=group&targetId={}", id_of(&group));
    // While it's there, its entries are whole for owners and admins, member or not.
    let whole = read(&app, &outsider, &query).await;
    assert!(
        whole["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["targetLabel"] == "Skunkworks"),
        "{whole}"
    );
    let created = whole["items"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(created["details"]["name"], "Skunkworks");
    // As removing sample data deletes sample groups.
    sqlx::query("delete from groups where id = $1")
        .bind(id_of(&group))
        .execute(&app.db)
        .await
        .unwrap();

    for reader in [&outsider, &owner] {
        let page = read(&app, reader, &query).await;
        let seen: Vec<(&str, Vec<&str>)> = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                assert_eq!(entry["targetLabel"], Value::Null, "{entry}");
                let mut keys: Vec<&str> = entry["details"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .map(String::as_str)
                    .collect();
                keys.sort_unstable();
                (entry["action"].as_str().unwrap(), keys)
            })
            .collect();
        assert_eq!(
            seen,
            [
                ("group.unarchived", vec![]),
                ("group.archived", vec![]),
                ("group.updated", vec!["fields"]),
                (
                    "group.joined_as_org_admin",
                    vec!["orgRole", "privacy", "requestId", "role"]
                ),
                ("group.read_as_org_admin", vec!["orgRole", "privacy"]),
                ("group.updated", vec!["fields"]),
                ("group.admin_appointed", vec!["automatic", "from", "userId"]),
                ("group.member_removed", vec!["role", "userId"]),
                ("group.role_changed", vec!["from", "to", "userId"]),
                ("group.member_added", vec!["role", "userId"]),
                ("group.request_declined", vec!["requestId", "userId"]),
                ("group.request_approved", vec!["requestId", "userId"]),
                ("group.created", vec!["posting", "privacy"]),
            ]
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_groups_entries_keep_its_name_and_say_it_is_deleted(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let outsider = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo", "member").await;
    let design = app.group(&owner, "Design", "open").await;
    let secret = app.group(&mo, "Skunkworks", "secret").await;
    app.make_member(&secret, &owner, "member").await;
    for group in [&design, &secret] {
        let (status, body) = answer(
            app.send(
                owner
                    .post(&format!("/api/v1/admin/groups/{}/delete", id_of(group)))
                    .json(json!({"confirmName": group["name"]})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    let about = |group: &Value| format!("?targetType=group&targetId={}", id_of(group));

    // Owners and admins keep its name, and learn it's deleted.
    for reader in [&owner, &outsider] {
        let page = read(&app, reader, &about(&design)).await;
        let labels: Vec<(&str, &Value, &Value)> = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                (
                    entry["action"].as_str().unwrap(),
                    &entry["targetLabel"],
                    &entry["targetDeleted"],
                )
            })
            .collect();
        let (name, deleted) = (json!("Design"), json!(true));
        assert_eq!(
            labels,
            [
                ("group.deleted", &name, &deleted),
                ("group.created", &name, &deleted)
            ]
        );
        assert_eq!(page["items"][0]["details"], json!({"name": "Design"}));
    }
    // A secret group the reader isn't in too: owners and admins see every group.
    for reader in [&outsider, &owner] {
        let page = read(&app, reader, &about(&secret)).await;
        let deleted = &page["items"][0];
        assert_eq!(deleted["action"], "group.deleted");
        assert_eq!(
            (
                &deleted["targetLabel"],
                &deleted["targetDeleted"],
                &deleted["details"]
            ),
            (
                &json!("Skunkworks"),
                &json!(true),
                &json!({"name": "Skunkworks"})
            )
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn announcements_are_labelled_by_their_title(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "We move on Monday.").await;
    let (status, announcement) = answer(
        app.send(
            owner
                .post("/api/v1/announcements")
                .json(json!({"postId": post["id"], "title": "Office move"})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{announcement}");

    let page = read(&app, &owner, "?action=announcement.").await;

    assert_eq!(actions(&page), ["announcement.published"]);
    assert_eq!(page["items"][0]["targetType"], "announcement");
    assert_eq!(page["items"][0]["targetId"], announcement["id"]);
    assert_eq!(page["items"][0]["targetLabel"], "Office move");
}
