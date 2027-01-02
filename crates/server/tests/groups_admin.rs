//! The admin console for groups (Fomalhaut): `GET /admin/groups`, appointing admins (and telling
//! them), changing privacy from the console, archiving with the caller's role read under the
//! group's lock, and (part 2) deleting and restoring groups. What a deleted group hides
//! everywhere else is in `group_delete.rs`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::time::{Duration, Instant};

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use beacon_server::{AppState, groups_admin};
use common::accounts::{Call, TestApp};
use common::groups::{
    Person, answer, code, group_uri, hold_row, id_of, send_in_background, until_waiting_for_locks,
};
use common::realtime::{TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
use tokio::task::JoinHandle;
use uuid::Uuid;

const GROUPS: &str = "/api/v1/admin/groups";

fn admin_uri(group: &Value, rest: &str) -> String {
    format!("{GROUPS}/{}{rest}", id_of(group))
}

/// A page of the list as `viewer` sees it with `query` (`?privacy=secret`, say).
async fn list(app: &TestApp, viewer: &Person, query: &str) -> Value {
    let (status, page) = answer(app.send(viewer.get(&format!("{GROUPS}{query}"))).await).await;
    assert_eq!(status, StatusCode::OK, "listing {query}: {page}");
    page
}

/// The list's entries, whole, as `viewer` sees them.
async fn everything(app: &TestApp, viewer: &Person) -> Vec<Value> {
    let page = list(app, viewer, "?limit=100").await;
    assert_eq!(page["nextCursor"], Value::Null, "one page holds them all");
    page["items"].as_array().unwrap().clone()
}

/// The list's entry for `group`, as `viewer` sees it.
async fn row(app: &TestApp, viewer: &Person, group: &Value) -> Value {
    everything(app, viewer)
        .await
        .into_iter()
        .find(|row| row["id"] == group["id"])
        .unwrap_or_else(|| panic!("{} isn't listed", group["id"]))
}

/// What the list calls each group on a page, hidden groups as `"(hidden)"`.
fn names(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|row| row["name"].as_str().unwrap_or("(hidden)").to_owned())
        .collect()
}

fn appoint(by: &Person, group: &Value, body: Value) -> Call {
    by.post(&admin_uri(group, "/admins")).json(body)
}

fn set_privacy(by: &Person, group: &Value, privacy: &str) -> Call {
    by.put(&admin_uri(group, "/privacy"), json!({"privacy": privacy}))
}

fn delete_group(by: &Person, group: &Value, confirm_name: &str) -> Call {
    by.post(&admin_uri(group, "/delete"))
        .json(json!({"confirmName": confirm_name}))
}

fn restore_group(by: &Person, group: &Value) -> Call {
    by.post(&admin_uri(group, "/restore"))
}

const NOTIFICATIONS: &str = "/api/v1/me/notifications";

/// `person`'s role in `group`, if they're in it.
async fn role_in(app: &TestApp, group: &Value, person: &Person) -> Option<String> {
    sqlx::query_scalar("select role from group_members where group_id = $1 and user_id = $2")
        .bind(id_of(group))
        .bind(person.id)
        .fetch_optional(&app.db)
        .await
        .unwrap()
}

async fn privacy_of(app: &TestApp, group: &Value) -> String {
    sqlx::query_scalar("select privacy from groups where id = $1")
        .bind(id_of(group))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

async fn make_sample(app: &TestApp, person: &Person) {
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(person.id)
        .execute(&app.db)
        .await
        .unwrap();
}

async fn set_role(app: &TestApp, person: &Person, role: &str) {
    sqlx::query("update users set org_role = $2 where id = $1")
        .bind(person.id)
        .bind(role)
        .execute(&app.db)
        .await
        .unwrap();
}

/// Puts `person` in `group` as `role`, joined `minutes` minutes ago.
async fn joined(app: &TestApp, group: &Value, person: &Person, role: &str, minutes: i32) {
    sqlx::query(
        "insert into group_members (group_id, user_id, role, joined_at) \
         values ($1, $2, $3, now() - make_interval(mins => $4)) \
         on conflict (group_id, user_id) do update \
         set role = excluded.role, joined_at = excluded.joined_at",
    )
    .bind(id_of(group))
    .bind(person.id)
    .bind(role)
    .bind(minutes)
    .execute(&app.db)
    .await
    .unwrap();
}

/// A group `creator` made and then left Beacon: its only admin is deactivated.
async fn orphan(app: &TestApp, name: &str, privacy: &str) -> Value {
    let creator = app.person(&format!("{name} Founder"), "member").await;
    let group = app.group(&creator, name, privacy).await;
    app.deactivate(&creator).await;
    group
}

// The list.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_list_every_group_and_members_may_not(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    app.group(&mo, "Design", "open").await;
    app.group(&mo, "Book club", "closed").await;

    for viewer in [&owner, &ada] {
        let page = list(&app, viewer, "").await;
        assert_eq!(names(&page), ["Book club", "Design", "Everyone"]);
    }
    assert_eq!(
        code(app.send(mo.get(GROUPS)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        app.send(Call::get(GROUPS)).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn groups_come_with_their_counts_and_what_the_reader_may_do(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let (mod_, mel, gone, gone_admin) = (
        app.person("Moe Moderator", "member").await,
        app.person("Mel Member", "member").await,
        app.person("Gil Gone", "member").await,
        app.person("Gus Gone", "member").await,
    );
    let design = app.group(&owner, "Design", "open").await;
    app.make_member(&design, &mod_, "moderator").await;
    app.make_member(&design, &mel, "member").await;
    app.make_member(&design, &gone, "member").await;
    app.make_member(&design, &gone_admin, "admin").await;
    app.deactivate(&gone).await;
    app.deactivate(&gone_admin).await;
    let post = app.write(&owner, &design, "Hello").await;

    let seen = row(&app, &ada, &design).await;
    assert_eq!(
        seen,
        json!({
            "id": design["id"],
            "name": "Design",
            "privacy": "open",
            "isCompany": false,
            "isSample": false,
            "isHidden": false,
            "archivedAt": null,
            "deletedAt": null,
            "deletedBy": null,
            "createdAt": design["createdAt"],
            // Active people only: the owner, the moderator and Mel.
            "memberCount": 3,
            "adminCount": 1,
            "lastPostAt": post["createdAt"],
            "viewerRole": null,
            "isRequired": false,
            "requirement": null,
            "viewer": {
                "canAppointAdmin": true,
                "canArchive": true,
                // With posts, only more private.
                "privacyOptions": ["closed", "secret"],
                "canRequire": true,
                "canStopRequiring": false,
                "canDelete": true,
                "canRestore": false,
            },
        })
    );
    assert_eq!(row(&app, &owner, &design).await["viewerRole"], "admin");

    let company = app.company_group(&owner).await;
    let everyone = row(&app, &ada, &company).await;
    assert_eq!(everyone["isCompany"], true);
    assert_eq!(everyone["viewerRole"], "admin");
    assert_eq!(
        everyone["viewer"],
        json!({
            "canAppointAdmin": false, "canArchive": false, "privacyOptions": [],
            "canRequire": false, "canStopRequiring": false,
            "canDelete": false, "canRestore": false,
        })
    );

    // Without posts, a group may become more open too.
    let empty = app.group(&mel, "Empty", "secret").await;
    app.make_member(&empty, &ada, "member").await;
    assert_eq!(
        row(&app, &ada, &empty).await["viewer"]["privacyOptions"],
        json!(["open", "closed"])
    );
    // Archived: it may be unarchived.
    let (status, _) = answer(app.send(owner.post(&group_uri(&design, "/archive"))).await).await;
    assert_eq!(status, StatusCode::OK);
    let archived = row(&app, &ada, &design).await;
    assert!(archived["archivedAt"].is_string(), "{archived}");
    assert_eq!(archived["viewer"]["canArchive"], true);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn groups_without_an_active_admin_are_flagged_counted_and_filtered(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let sam = app.person("Sam Sample", "member").await;
    let run = app.group(&mo, "Running", "open").await;
    let left = orphan(&app, "Left behind", "closed").await;
    // In a real group a sample person doesn't count as an admin: removing sample data takes
    // them away.
    let fake = app.group(&sam, "Made up admin", "open").await;
    app.make_member(&fake, &mo, "member").await;
    make_sample(&app, &sam).await;

    let page = list(&app, &owner, "").await;
    assert_eq!(page["withoutAdmin"], 2, "{page}");
    assert_eq!(row(&app, &owner, &run).await["adminCount"], 1);
    assert_eq!(row(&app, &owner, &left).await["adminCount"], 0);
    assert_eq!(row(&app, &owner, &fake).await["adminCount"], 0);

    let needing = list(&app, &owner, "?needsAdmin=true").await;
    assert_eq!(names(&needing), ["Left behind", "Made up admin"]);
    let running = list(&app, &owner, "?needsAdmin=false").await;
    assert_eq!(names(&running), ["Everyone", "Running"]);
    // The count is the organisation's, whatever the filters.
    assert_eq!(running["withoutAdmin"], 2);
    assert_eq!(list(&app, &owner, "?q=zzz").await["withoutAdmin"], 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn secret_groups_outside_the_reader_are_listed_without_their_name(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let secret = app.group(&owner, "Skunkworks", "secret").await;
    app.make_member(&secret, &mo, "member").await;
    app.write(&owner, &secret, "The plan").await;
    app.group(&owner, "Zebra", "open").await;

    let page = list(&app, &ada, "").await;
    // Hidden groups come after every named one, so their place says nothing of their name.
    assert_eq!(names(&page), ["Everyone", "Zebra", "(hidden)"]);
    let hidden = &page["items"][2];
    assert_eq!(
        hidden,
        &json!({
            "id": secret["id"],
            "name": null,
            "privacy": "secret",
            "isCompany": false,
            "isSample": false,
            "isHidden": true,
            "archivedAt": null,
            "deletedAt": null,
            "deletedBy": null,
            "createdAt": secret["createdAt"],
            // How many are in it isn't shown: joining an open group and leaving aren't audited,
            // so the count would say more than the audit log does.
            "memberCount": null,
            "adminCount": 1,
            "lastPostAt": null,
            "viewerRole": null,
            "isRequired": false,
            "requirement": null,
            "viewer": {
                "canAppointAdmin": false, "canArchive": false, "privacyOptions": [],
                "canRequire": false, "canStopRequiring": false,
                "canDelete": false, "canRestore": false,
            },
        })
    );
    let text = page.to_string();
    assert!(
        !text.contains("Skunkworks") && !text.contains("The plan"),
        "{text}"
    );

    // Search never matches it, even by its real name.
    for q in ["skunk", "works", "s"] {
        let found = list(&app, &ada, &format!("?q={q}")).await;
        assert!(
            found["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["id"] != secret["id"]),
            "{q}: {found}"
        );
    }
    // Filters by privacy, state and admins still count it.
    assert_eq!(
        names(&list(&app, &ada, "?privacy=secret").await),
        ["(hidden)"]
    );
    assert_eq!(
        names(&list(&app, &ada, "?state=active&needsAdmin=false").await),
        ["Everyone", "Zebra", "(hidden)"]
    );

    // Its members see it whole.
    let inside = row(&app, &owner, &secret).await;
    assert_eq!(inside["name"], "Skunkworks");
    assert_eq!(inside["isHidden"], false);
    assert!(inside["lastPostAt"].is_string());
    assert_eq!(names(&list(&app, &owner, "?q=skunk").await), ["Skunkworks"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_list_filters_by_privacy_state_and_search(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    app.group(&owner, "Design", "open").await;
    app.group(&owner, "Design ops", "closed").await;
    app.group(&owner, "50% club", "open").await;
    app.group(&owner, "500 club", "open").await;
    app.group(&owner, "snake_case", "secret").await;
    app.group(&owner, "snakeXcase", "secret").await;
    let old = app.group(&owner, "Old design", "closed").await;
    answer(app.send(owner.post(&group_uri(&old, "/archive"))).await).await;
    // A secret group the owner isn't in, to show filters keep hidden rows apart from names.
    app.group(&mo, "Mo's secret", "secret").await;

    let cases = [
        (
            "?privacy=open",
            vec!["50% club", "500 club", "Everyone", "Design"],
        ),
        ("?privacy=closed", vec!["Design ops", "Old design"]),
        (
            "?privacy=secret",
            vec!["snake_case", "snakeXcase", "(hidden)"],
        ),
        ("?state=archived", vec!["Old design"]),
        ("?q=DESIGN", vec!["Design", "Design ops", "Old design"]),
        ("?q=design&state=active", vec!["Design", "Design ops"]),
        ("?q=design&privacy=closed&state=active", vec!["Design ops"]),
        ("?q=50%25", vec!["50% club"]),
        ("?q=snake_", vec!["snake_case"]),
        (
            "?q=%20%20&privacy=",
            vec![
                "50% club",
                "500 club",
                "Design",
                "Design ops",
                "Everyone",
                "Old design",
                "snake_case",
                "snakeXcase",
                "(hidden)",
            ],
        ),
    ];
    for (query, expected) in cases {
        let mut got = names(&list(&app, &owner, query).await);
        let mut expected: Vec<String> = expected.into_iter().map(str::to_owned).collect();
        // Order is checked elsewhere; here, which groups.
        got.sort();
        expected.sort();
        assert_eq!(got, expected, "{query}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn pages_have_no_repeats_or_gaps(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    for name in ["alpha", "Beta", "gamma", "Delta", "epsilon"] {
        app.group(&mo, name, "open").await;
    }
    for name in ["Secret one", "Secret two", "Secret three"] {
        app.group(&mo, name, "secret").await;
    }
    let all: Vec<Value> = everything(&app, &ada).await;
    let all_ids: Vec<&Value> = all.iter().map(|row| &row["id"]).collect();
    assert_eq!(all.len(), 9);
    assert_eq!(
        all.iter()
            .map(|row| row["name"].as_str().unwrap_or("(hidden)"))
            .collect::<Vec<_>>(),
        [
            "alpha", "Beta", "Delta", "epsilon", "Everyone", "gamma", "(hidden)", "(hidden)",
            "(hidden)"
        ]
    );

    for limit in [1, 2, 4] {
        let mut seen = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let query = match &cursor {
                Some(cursor) => format!("?limit={limit}&cursor={cursor}"),
                None => format!("?limit={limit}"),
            };
            let page = list(&app, &ada, &query).await;
            seen.extend(page["items"].as_array().unwrap().iter().cloned());
            match page["nextCursor"].as_str() {
                Some(next) => {
                    // A cursor after a hidden group carries no name.
                    let decoded: Value =
                        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(next).unwrap()).unwrap();
                    let last = page["items"].as_array().unwrap().last().unwrap().clone();
                    if last["isHidden"] == true {
                        assert_eq!(decoded["gn"], "", "{decoded}");
                    }
                    cursor = Some(next.to_owned());
                }
                None => break,
            }
        }
        let seen_ids: Vec<&Value> = seen.iter().map(|row| &row["id"]).collect();
        assert_eq!(seen_ids, all_ids, "limit {limit}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn bad_parameters_are_named_together(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let long = "x".repeat(101);
    let (status, problem) = answer(
        app.send(owner.get(&format!(
            "{GROUPS}?limit=0&privacy=public&state=gone&needsAdmin=maybe&q={long}"
        )))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["code"], "validation_failed");
    let mut fields: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    fields.sort_unstable();
    assert_eq!(fields, ["limit", "needsAdmin", "privacy", "q", "state"]);
    // 100 characters are fine.
    list(&app, &owner, &format!("?q={}", "x".repeat(100))).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn foreign_and_out_of_range_cursors_are_refused_not_failed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for n in 0..3 {
        app.group(&owner, &format!("Group {n}"), "open").await;
    }
    let people = answer(app.send(owner.get("/api/v1/admin/people?limit=1")).await)
        .await
        .1;
    let foreign = people["nextCursor"].as_str().map(str::to_owned);
    let encode = |value: Value| URL_SAFE_NO_PAD.encode(value.to_string());
    let id = Uuid::now_v7();
    let mut cursors = vec![
        "not-a-cursor".to_owned(),
        "bm90IGpzb24".to_owned(),
        encode(json!({"gh": false, "gn": "a\u{0}b", "gi": id})),
        encode(json!({"gh": false, "gn": "x".repeat(201), "gi": id})),
        encode(json!({"gh": "no", "gn": "a", "gi": id})),
        encode(json!({"gh": false, "gn": "a", "gi": "not a uuid"})),
        encode(json!({"gh": false, "gn": "a", "gi": id, "extra": 1})),
        // A hidden group's cursor never carries a name.
        encode(json!({"gh": true, "gn": "a", "gi": id})),
    ];
    cursors.extend(foreign);
    for cursor in cursors {
        let (status, problem) = answer(
            app.send(owner.get(&format!("{GROUPS}?cursor={cursor}")))
                .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{cursor}: {problem}"
        );
        assert_eq!(problem["errors"][0]["field"], "cursor", "{problem}");
    }
}

// Appointing admins.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_appoint_a_member_as_admin(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = orphan(&app, "Left behind", "closed").await;
    app.make_member(&group, &mo, "member").await;

    let (status, appointed) = answer(
        app.send(appoint(&ada, &group, json!({"userId": mo.id})))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{appointed}");
    assert_eq!(appointed["id"], group["id"]);
    assert_eq!(appointed["adminCount"], 1);
    assert_eq!(appointed["name"], "Left behind");
    assert_eq!(role_in(&app, &group, &mo).await.as_deref(), Some("admin"));
    assert_eq!(
        app.audited("group.admin_appointed", id_of(&group)).await,
        [json!({"userId": mo.id, "from": "member", "automatic": false})]
    );
    // Appointing an admin again changes nothing and writes nothing.
    let (status, again) = answer(
        app.send(appoint(&ada, &group, json!({"userId": mo.id})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(app.audit("group.admin_appointed").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn groups_that_have_admins_and_archived_groups_can_get_another(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let mod_ = app.person("Moe Moderator", "member").await;
    let group = app.group(&mo, "Design", "open").await;
    app.make_member(&group, &mod_, "moderator").await;
    answer(app.send(mo.post(&group_uri(&group, "/archive"))).await).await;

    let (status, appointed) = answer(
        app.send(appoint(&owner, &group, json!({"userId": mod_.id})))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{appointed}");
    assert_eq!(appointed["adminCount"], 2);
    assert_eq!(
        app.audited("group.admin_appointed", id_of(&group)).await,
        [json!({"userId": mod_.id, "from": "moderator", "automatic": false})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_active_members_are_appointed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (outsider, gone, sam) = (
        app.person("Olly Outsider", "member").await,
        app.person("Gil Gone", "member").await,
        app.person("Sam Sample", "member").await,
    );
    let group = orphan(&app, "Left behind", "open").await;
    app.make_member(&group, &gone, "member").await;
    app.make_member(&group, &sam, "member").await;
    app.deactivate(&gone).await;
    make_sample(&app, &sam).await;

    for someone in [outsider.id, gone.id, sam.id, Uuid::now_v7()] {
        let (status, problem) = answer(
            app.send(appoint(&owner, &group, json!({"userId": someone})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
        assert_eq!(problem["errors"][0]["field"], "userId", "{problem}");
    }
    // Not a member's ID, and not `null` either: leaving the member out is how to ask Beacon.
    for body in [json!({"userId": "nope"}), json!({"userId": null})] {
        let (status, problem) = answer(app.send(appoint(&owner, &group, body)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    }
    assert!(app.audit("group.admin_appointed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn beacon_appoints_the_member_there_longest_a_moderator_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (first, second, moderator, gone) = (
        app.person("First In", "member").await,
        app.person("Second In", "member").await,
        app.person("Moe Moderator", "member").await,
        app.person("Gil Gone", "member").await,
    );
    let with_mod = orphan(&app, "With a moderator", "open").await;
    joined(&app, &with_mod, &gone, "moderator", 90).await;
    joined(&app, &with_mod, &first, "member", 60).await;
    joined(&app, &with_mod, &moderator, "moderator", 30).await;
    app.deactivate(&gone).await;
    let without = orphan(&app, "Members only", "open").await;
    joined(&app, &without, &second, "member", 50).await;
    joined(&app, &without, &first, "member", 40).await;

    let (status, appointed) = answer(app.send(appoint(&owner, &with_mod, json!({}))).await).await;
    assert_eq!(status, StatusCode::OK, "{appointed}");
    assert_eq!(
        role_in(&app, &with_mod, &moderator).await.as_deref(),
        Some("admin")
    );
    assert_eq!(
        app.audited("group.admin_appointed", id_of(&with_mod)).await,
        [json!({"userId": moderator.id, "from": "moderator", "automatic": true})]
    );

    let (status, _) = answer(app.send(appoint(&owner, &without, json!({}))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        role_in(&app, &without, &second).await.as_deref(),
        Some("admin")
    );
    assert_eq!(
        role_in(&app, &without, &first).await.as_deref(),
        Some("member")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn leaving_the_member_out_needs_a_group_without_an_admin(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let visible = app.group(&mo, "Design", "open").await;
    let hidden = app.group(&mo, "Skunkworks", "secret").await;
    app.make_member(&hidden, &owner, "member").await;

    let (status, problem) = answer(app.send(appoint(&ada, &visible, json!({}))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(problem["errors"][0]["field"], "userId");
    assert_eq!(
        code(app.send(appoint(&ada, &hidden, json!({}))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert!(app.audit("group.admin_appointed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn secret_groups_outside_the_reader_get_an_admin_only_by_beacons_choice(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let (mo, mel) = (
        app.person("Mo Member", "member").await,
        app.person("Mel Member", "member").await,
    );
    let hidden = orphan(&app, "Skunkworks", "secret").await;
    joined(&app, &hidden, &mo, "member", 20).await;
    joined(&app, &hidden, &mel, "member", 10).await;
    assert_eq!(
        row(&app, &ada, &hidden).await["viewer"]["canAppointAdmin"],
        true
    );

    // Naming someone would confirm who's in it.
    assert_eq!(
        code(
            app.send(appoint(&ada, &hidden, json!({"userId": mo.id})))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, appointed) = answer(app.send(appoint(&ada, &hidden, json!({}))).await).await;
    assert_eq!(status, StatusCode::OK, "{appointed}");
    assert_eq!(appointed["name"], Value::Null);
    assert_eq!(appointed["isHidden"], true);
    assert_eq!(appointed["adminCount"], 1);
    assert_eq!(appointed["viewer"]["canAppointAdmin"], false);
    assert_eq!(role_in(&app, &hidden, &mo).await.as_deref(), Some("admin"));
    // Its admin runs it now.
    assert_eq!(
        code(app.send(appoint(&ada, &hidden, json!({}))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );

    // Nobody active left: nobody to appoint.
    let empty = orphan(&app, "Empty secret", "secret").await;
    joined(&app, &empty, &mel, "member", 5).await;
    app.deactivate(&mel).await;
    let listed = row(&app, &ada, &empty).await;
    assert_eq!(listed["memberCount"], Value::Null);
    assert_eq!(listed["viewer"]["canAppointAdmin"], false);
    let (status, problem) = answer(app.send(appoint(&ada, &empty, json!({}))).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_company_group_keeps_its_admins_and_members_appoint_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let company = app.company_group(&owner).await;
    assert_eq!(
        code(
            app.send(appoint(&owner, &company, json!({"userId": mo.id})))
                .await
        )
        .await,
        (StatusCode::CONFLICT, json!("company_group"))
    );

    let group = orphan(&app, "Left behind", "open").await;
    app.make_member(&group, &mo, "member").await;
    assert_eq!(
        code(
            app.send(appoint(&mo, &group, json!({"userId": mo.id})))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    // Members hear nothing about groups, even ones that don't exist.
    let nowhere = json!({"id": Uuid::now_v7()});
    assert_eq!(
        code(app.send(appoint(&mo, &nowhere, json!({}))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(appoint(&owner, &nowhere, json!({}))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        app.send(
            owner
                .post(&format!("{GROUPS}/not-a-uuid/admins"))
                .json(json!({}))
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test]
async fn the_new_admin_is_told(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let group = orphan(&app, "Left behind", "open").await;
    app.make_member(&group, &mo, "member").await;
    let server = TestServer::start(&app).await;
    let mut mos = server.ready(&mo).await;

    let (status, _) = answer(
        app.send(appoint(&owner, &group, json!({"userId": mo.id})))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        mos.event("membership.changed").await,
        json!({"groupId": group["id"], "role": "admin"})
    );
    assert_eq!(
        mos.event("notification.created").await["kind"],
        "group_admin_appointed"
    );
    let (_, page) = answer(app.send(mo.get(NOTIFICATIONS)).await).await;
    let told = &page["items"][0];
    assert_eq!(told["kind"], "group_admin_appointed");
    assert_eq!(told["actor"]["id"], json!(owner.id));
    assert_eq!(
        told["group"],
        json!({"id": group["id"], "name": "Left behind", "privacy": "open"})
    );
    assert_eq!(
        (&told["postId"], &told["commentId"], &told["excerpt"]),
        (&Value::Null, &Value::Null, &Value::Null)
    );
    let (_, counts) = answer(app.send(mo.get("/api/v1/me/unread-counts")).await).await;
    assert_eq!(counts["notifications"], 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_appointment_tells_only_the_appointee_and_only_while_they_see_the_group(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    // In a hidden group: Beacon picks Mo, the only one left, and tells him; Ada learns nothing
    // more than the console shows.
    let secret = orphan(&app, "Skunkworks", "secret").await;
    app.make_member(&secret, &mo, "member").await;
    let (status, _) = answer(app.send(appoint(&ada, &secret, json!({}))).await).await;
    assert_eq!(status, StatusCode::OK);
    let (_, page) = answer(app.send(mo.get(NOTIFICATIONS)).await).await;
    assert_eq!(page["items"][0]["group"]["name"], "Skunkworks");
    assert_eq!(page["items"][0]["actor"]["id"], json!(ada.id));
    let (_, adas) = answer(app.send(ada.get(NOTIFICATIONS)).await).await;
    assert_eq!(adas["items"], json!([]));

    // Once Mo can't see the group, it's hidden; once it's deleted, too.
    sqlx::query("delete from group_members where group_id = $1 and user_id = $2")
        .bind(id_of(&secret))
        .bind(mo.id)
        .execute(&app.db)
        .await
        .unwrap();
    let (_, page) = answer(app.send(mo.get(NOTIFICATIONS)).await).await;
    assert_eq!(page["items"], json!([]));
    app.make_member(&secret, &mo, "admin").await;
    let (_, page) = answer(app.send(mo.get(NOTIFICATIONS)).await).await;
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    app.make_member(&secret, &owner, "member").await;
    let (status, _) = answer(app.send(delete_group(&owner, &secret, "Skunkworks")).await).await;
    assert_eq!(status, StatusCode::OK);
    let (_, page) = answer(app.send(mo.get(NOTIFICATIONS)).await).await;
    assert_eq!(page["items"], json!([]));

    // Nobody is told about appointing themselves.
    let design = orphan(&app, "Design", "open").await;
    app.make_member(&design, &ada, "member").await;
    let (status, _) = answer(
        app.send(appoint(&ada, &design, json!({"userId": ada.id})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, adas) = answer(app.send(ada.get(NOTIFICATIONS)).await).await;
    assert_eq!(adas["items"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_outsider_is_refused_before_waiting_for_a_secret_groups_lock(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let secret = app.group(&mo, "Skunkworks", "secret").await;
    // Its members are busy: the group's row is held, as posting, joining or leaving holds it.
    let held = hold_row(&app, "groups", id_of(&secret)).await;

    // Whatever an outside admin may never do there is refused at once, so the time an answer
    // takes says nothing about what's happening inside.
    let refusals = [
        (set_privacy(&ada, &secret, "closed"), StatusCode::NOT_FOUND),
        (
            appoint(&ada, &secret, json!({"userId": mo.id})),
            StatusCode::FORBIDDEN,
        ),
        // It has an admin, so Beacon won't pick another.
        (appoint(&ada, &secret, json!({})), StatusCode::FORBIDDEN),
    ];
    for (call, expected) in refusals {
        let answered = tokio::time::timeout(Duration::from_secs(5), app.send(call))
            .await
            .expect("answered without waiting for the group's lock");
        assert_eq!(answered.status(), expected);
    }
    held.rollback().await.unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_that_comes_first_stops_the_group_becoming_more_open(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = app.group(&mo, "Quiet", "closed").await;
    let held = hold_row(&app, "groups", id_of(&group)).await;
    let post = send_in_background(
        &app,
        mo.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "For members only"})),
    );
    until_waiting_for_locks(&app, 1).await;
    let widening = send_in_background(&app, set_privacy(&ada, &group, "open"));
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    assert_eq!(post.await.unwrap().0, StatusCode::CREATED);
    let (status, problem) = widening.await.unwrap();
    assert_eq!(status, StatusCode::CONFLICT, "{problem}");
    assert_eq!(problem["code"], "privacy_widening");
    assert_eq!(privacy_of(&app, &group).await, "closed");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn beacon_passes_over_a_member_deactivated_while_it_chooses(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (first, second) = (
        app.person("First In", "member").await,
        app.person("Second In", "member").await,
    );
    let group = orphan(&app, "Left behind", "open").await;
    joined(&app, &group, &first, "member", 60).await;
    joined(&app, &group, &second, "member", 30).await;
    // The member there longest is being deactivated: Beacon waits for their row, held here.
    let mut deactivating = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for update")
        .bind(first.id)
        .execute(&mut *deactivating)
        .await
        .unwrap();
    let appointing = send_in_background(&app, appoint(&owner, &group, json!({})));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(first.id)
        .execute(&mut *deactivating)
        .await
        .unwrap();
    deactivating.commit().await.unwrap();

    let (status, appointed) = appointing.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{appointed}");
    assert_eq!(
        role_in(&app, &group, &first).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &group, &second).await.as_deref(),
        Some("admin")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_automatic_appointment_in_a_hidden_group_shows_owners_who_was_appointed(db: PgPool) {
    // A disclosure made on purpose (plan, decision 4): owners and admins must know who holds
    // admin power in a secret group, as `group.role_changed` already shows them, so the audit
    // entry names the new admin, though never the group.
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let hidden = orphan(&app, "Skunkworks", "secret").await;
    joined(&app, &hidden, &mo, "member", 10).await;
    let (status, _) = answer(app.send(appoint(&ada, &hidden, json!({}))).await).await;
    assert_eq!(status, StatusCode::OK);

    for reader in [&owner, &ada] {
        let (status, page) = answer(
            app.send(reader.get(&format!(
                "/api/v1/admin/audit?action=group.admin_appointed&targetId={}&targetType=group",
                id_of(&hidden)
            )))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        let entry = &page["items"][0];
        assert_eq!(entry["targetLabel"], Value::Null, "{entry}");
        assert_eq!(
            entry["details"],
            json!({"userId": mo.id, "from": "member", "automatic": true})
        );
    }
}

// Privacy from the console.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_make_groups_more_private_and_less_only_without_posts(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let busy = app.group(&mo, "Busy", "open").await;
    app.write(&mo, &busy, "A post for everyone").await;
    let quiet = app.group(&mo, "Quiet", "closed").await;

    let (status, closed) = answer(app.send(set_privacy(&ada, &busy, "closed")).await).await;
    assert_eq!(status, StatusCode::OK, "{closed}");
    assert_eq!(closed["privacy"], "closed");
    assert_eq!(closed["viewer"]["privacyOptions"], json!(["secret"]));
    assert_eq!(
        code(app.send(set_privacy(&ada, &busy, "open")).await).await,
        (StatusCode::CONFLICT, json!("privacy_widening"))
    );
    assert_eq!(privacy_of(&app, &busy).await, "closed");

    let (status, opened) = answer(app.send(set_privacy(&ada, &quiet, "open")).await).await;
    assert_eq!(status, StatusCode::OK, "{opened}");
    assert_eq!(opened["privacy"], "open");

    assert_eq!(
        app.audited("group.updated", id_of(&busy)).await,
        [json!({"fields": ["privacy"], "from": "open", "to": "closed"})]
    );
    // The privacy it has already: nothing changes, nothing is written.
    let (status, _) = answer(app.send(set_privacy(&ada, &busy, "closed")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(app.audited("group.updated", id_of(&busy)).await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn going_secret_cancels_requests_and_hides_the_group_from_an_outsider(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let asker = app.person("Ann Asker", "member").await;
    let group = app.group(&mo, "Book club", "closed").await;
    let (status, _) = answer(app.send(asker.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK);

    let (status, secret) = answer(app.send(set_privacy(&ada, &group, "secret")).await).await;

    assert_eq!(status, StatusCode::OK, "{secret}");
    assert_eq!(secret["isHidden"], true);
    assert_eq!(secret["name"], Value::Null);
    let (request_status, decided_by): (String, Option<Uuid>) =
        sqlx::query_as("select status, decided_by from group_join_requests where group_id = $1")
            .bind(id_of(&group))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(
        (request_status.as_str(), decided_by),
        ("cancelled", Some(ada.id))
    );
    // Now it's out of sight, as everywhere.
    assert_eq!(
        code(app.send(set_privacy(&ada, &group, "closed")).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        app.send(ada.get(&group_uri(&group, ""))).await.status(),
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn privacy_is_for_groups_the_admin_can_see_and_never_the_company_group(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let company = app.company_group(&owner).await;
    assert_eq!(
        code(app.send(set_privacy(&owner, &company, "closed")).await).await,
        (StatusCode::CONFLICT, json!("company_group"))
    );
    let open = app.group(&mo, "Design", "open").await;
    assert_eq!(
        code(app.send(set_privacy(&mo, &open, "closed")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, problem) = answer(
        app.send(owner.put(&admin_uri(&open, "/privacy"), json!({"privacy": "public"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    let nowhere = json!({"id": Uuid::now_v7()});
    assert_eq!(
        code(app.send(set_privacy(&owner, &nowhere, "closed")).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changes_to_groups_are_rate_limited(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = app.group(&mo, "Quiet", "open").await;
    let left = orphan(&app, "Left behind", "open").await;
    app.make_member(&left, &mo, "member").await;

    for n in 0..60 {
        let to = if n % 2 == 0 { "closed" } else { "open" };
        let (status, body) = answer(app.send(set_privacy(&ada, &group, to)).await).await;
        assert_eq!(status, StatusCode::OK, "change {n}: {body}");
    }
    // Appointing, deleting and restoring share the limit.
    assert_eq!(
        code(
            app.send(appoint(&ada, &left, json!({"userId": mo.id})))
                .await
        )
        .await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    assert_eq!(
        code(app.send(delete_group(&ada, &group, "Quiet")).await).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    // Reading isn't limited.
    list(&app, &ada, "").await;
}

// Deleting and restoring.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_delete_a_group_once_they_type_its_name(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Café Design", "open").await;
    app.write(&mo, &design, "Hello").await;

    // Members may not; a name that isn't the group's is refused, and nothing changes.
    assert_eq!(
        code(app.send(delete_group(&mo, &design, "Café Design")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    for wrong in ["Cafe Design", "Café", "Café Design team", ""] {
        let (status, problem) = answer(app.send(delete_group(&ada, &design, wrong)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{wrong:?}");
        assert_eq!(problem["errors"][0]["field"], "confirmName", "{wrong:?}");
    }
    let too_long = "Café Design ".repeat(20);
    let (status, _) = answer(app.send(delete_group(&ada, &design, &too_long)).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    for body in [
        json!({}),
        json!({"confirmName": "Café Design", "force": true}),
    ] {
        let (status, _) = answer(
            app.send(ada.post(&admin_uri(&design, "/delete")).json(body))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    assert!(app.audit("group.deleted").await.is_empty());

    // Trimmed, whatever the case, and in NFC: "é" typed as "e" and a combining accent.
    let (status, deleted) = answer(
        app.send(delete_group(&ada, &design, "  cafe\u{301} DESIGN "))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{deleted}");
    assert!(deleted["deletedAt"].is_string(), "{deleted}");
    assert_eq!(
        deleted["deletedBy"],
        json!({"id": ada.id, "displayName": "Ada Admin", "jobTitle": null, "department": null, "photo": null})
    );
    assert_eq!(
        deleted["viewer"],
        json!({"canAppointAdmin": false, "canArchive": false, "privacyOptions": [],
               "canRequire": false, "canStopRequiring": false,
               "canDelete": false, "canRestore": true})
    );
    assert_eq!(
        app.audited("group.deleted", id_of(&design)).await,
        [json!({"name": "Café Design"})]
    );

    // Listed only as deleted.
    assert_eq!(names(&list(&app, &ada, "").await), ["Everyone"]);
    assert_eq!(
        names(&list(&app, &ada, "?state=active").await),
        ["Everyone"]
    );
    let gone = list(&app, &ada, "?state=deleted").await;
    assert_eq!(names(&gone), ["Café Design"]);
    assert_eq!(gone["items"][0], deleted);

    // Deleting it again changes nothing, and writes nothing.
    let (status, again) =
        answer(app.send(delete_group(&owner, &design, "Café Design")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["deletedAt"], deleted["deletedAt"]);
    assert_eq!(app.audit("group.deleted").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn restoring_brings_a_group_back_archived_if_it_was(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let (status, _) = answer(app.send(mo.post(&group_uri(&design, "/archive"))).await).await;
    assert_eq!(status, StatusCode::OK);
    let before = row(&app, &ada, &design).await;
    let (status, _) = answer(app.send(delete_group(&ada, &design, "Design")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        code(app.send(restore_group(&mo, &design)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );

    let (status, restored) = answer(app.send(restore_group(&owner, &design)).await).await;
    assert_eq!(status, StatusCode::OK, "{restored}");
    assert_eq!(restored, before, "as it was, archived");
    assert_eq!(
        app.audited("group.restored", id_of(&design)).await,
        [json!({"name": "Design"})]
    );
    assert!(
        list(&app, &ada, "?state=deleted").await["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        names(&list(&app, &ada, "?state=archived").await),
        ["Design"]
    );
    // Restoring a group that isn't deleted changes nothing, and writes nothing.
    let (status, again) = answer(app.send(restore_group(&owner, &design)).await).await;
    assert_eq!((status, again), (StatusCode::OK, before));
    assert_eq!(app.audit("group.restored").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hidden_rows_and_the_company_group_are_never_deleted(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let secret = app.group(&mo, "Skunkworks", "secret").await;
    let company = app.company_group(&owner).await;
    let nothing = code(
        app.send(
            ada.post(&format!("{GROUPS}/{}/delete", Uuid::now_v7()))
                .json(json!({"confirmName": "x"})),
        )
        .await,
    )
    .await;
    assert_eq!(nothing, (StatusCode::NOT_FOUND, json!("not_found")));
    let not_an_id = code(
        app.send(
            ada.post(&format!("{GROUPS}/not-a-group/delete"))
                .json(json!({"confirmName": "x"})),
        )
        .await,
    )
    .await;
    assert_eq!(not_an_id, nothing);

    // Its members are busy: the group's row is held. An outside admin is answered at once, with
    // the right name or any other, as for a group that doesn't exist; restoring a live secret
    // group too, so restore can't probe its lock either.
    let held = hold_row(&app, "groups", id_of(&secret)).await;
    for call in [
        delete_group(&ada, &secret, "Skunkworks"),
        delete_group(&ada, &secret, "Guess"),
        restore_group(&ada, &secret),
    ] {
        let answered = tokio::time::timeout(Duration::from_secs(5), app.send(call))
            .await
            .expect("answered without waiting for the group's lock");
        assert_eq!(code(answered).await, nothing);
    }
    held.rollback().await.unwrap();

    // The company group, whatever name is typed.
    for name in ["Everyone", "nope"] {
        assert_eq!(
            code(app.send(delete_group(&owner, &company, name)).await).await,
            (StatusCode::CONFLICT, json!("company_group"))
        );
    }
    assert!(app.audit("group.deleted").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_group_is_only_restored_and_counts_for_no_alert(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let left = orphan(&app, "Left behind", "open").await;
    app.make_member(&left, &mo, "member").await;
    assert_eq!(list(&app, &ada, "").await["withoutAdmin"], 1);
    let (status, _) = answer(app.send(delete_group(&owner, &left, "Left behind")).await).await;
    assert_eq!(status, StatusCode::OK);

    let page = list(&app, &ada, "?state=deleted&needsAdmin=true").await;
    assert_eq!(names(&page), ["Left behind"], "still filtered as it is");
    assert_eq!(page["withoutAdmin"], 0, "but no alert for it");
    for call in [
        appoint(&ada, &left, json!({"userId": mo.id})),
        appoint(&ada, &left, json!({})),
        set_privacy(&ada, &left, "closed"),
        ada.post(&group_uri(&left, "/archive")),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
    assert_eq!(role_in(&app, &left, &mo).await.as_deref(), Some("member"));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_secret_group_is_restored_from_its_hidden_row_after_its_deleter_is_demoted(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let bob = app.person("Bob Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let board = app.group(&bob, "Board", "secret").await;
    app.make_member(&board, &mo, "member").await;
    app.write(&bob, &board, "Minutes").await;
    let (status, _) = answer(app.send(delete_group(&bob, &board, "Board")).await).await;
    assert_eq!(status, StatusCode::OK);
    // Bob is demoted: nobody left who can restore it sees it.
    set_role(&app, &bob, "member").await;

    // The owner sees a hidden row, with when it was deleted but not by whom (the audit log says
    // who), and may restore it, without a name to type.
    let gone = list(&app, &owner, "?state=deleted").await;
    let row = &gone["items"][0];
    assert_eq!(
        (&row["isHidden"], &row["name"]),
        (&json!(true), &Value::Null)
    );
    assert!(row["deletedAt"].is_string(), "{row}");
    assert_eq!(row["deletedBy"], Value::Null);
    assert_eq!(
        row["viewer"],
        json!({"canAppointAdmin": false, "canArchive": false, "privacyOptions": [],
               "canRequire": false, "canStopRequiring": false,
               "canDelete": false, "canRestore": true})
    );
    let (status, restored) = answer(app.send(restore_group(&owner, &board)).await).await;
    assert_eq!(status, StatusCode::OK, "{restored}");
    assert_eq!(
        (
            &restored["isHidden"],
            &restored["name"],
            &restored["deletedAt"]
        ),
        (&json!(true), &Value::Null, &Value::Null),
        "still a hidden row to her"
    );
    assert!(!restored.to_string().contains("Board") && !restored.to_string().contains("Bob"));

    // It's back as it was: Bob's an admin of it again, and Mo reads its post.
    let (status, group) = answer(app.send(bob.get(&group_uri(&board, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(group["viewerRole"], "admin");
    let (status, posts) = answer(app.send(mo.get(&group_uri(&board, "/posts"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(posts["items"][0]["body"], "Minutes");
    // The audit log keeps its name from her.
    let (_, log) = answer(
        app.send(owner.get(&format!(
            "/api/v1/admin/audit?action=group.restored&targetType=group&targetId={}",
            id_of(&board)
        )))
        .await,
    )
    .await;
    let entry = &log["items"][0];
    assert_eq!(entry["actor"]["id"], json!(owner.id));
    assert_eq!(
        (&entry["targetLabel"], &entry["details"]),
        (&Value::Null, &json!({}))
    );
    assert_eq!(
        app.audited("group.restored", id_of(&board)).await,
        [json!({"name": "Board"})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_post_and_a_join_queued_behind_a_delete_find_no_group(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let otto = app.person("Otto Outsider", "member").await;
    let group = app.group(&mo, "Design", "open").await;
    let held = hold_row(&app, "groups", id_of(&group)).await;
    let deleting = send_in_background(&app, delete_group(&owner, &group, "Design"));
    until_waiting_for_locks(&app, 1).await;
    let posting = send_in_background(
        &app,
        mo.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Just in time?"})),
    );
    let joining = send_in_background(&app, otto.post(&group_uri(&group, "/join")));
    until_waiting_for_locks(&app, 3).await;
    held.rollback().await.unwrap();

    let (status, body) = deleting.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    for (label, request) in [("post", posting), ("join", joining)] {
        let (status, problem) = request.await.unwrap();
        assert_eq!(
            (status, &problem["code"]),
            (StatusCode::NOT_FOUND, &json!("not_found")),
            "{label}"
        );
    }
    let posts: i64 = sqlx::query_scalar("select count(*) from posts where group_id = $1")
        .bind(id_of(&group))
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(posts, 0, "nothing was posted");
    assert_eq!(role_in(&app, &group, &otto).await, None, "nobody joined");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_restore_racing_a_second_delete_ends_as_the_last_one_left_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = app.group(&mo, "Design", "open").await;
    let (status, _) = answer(app.send(delete_group(&owner, &group, "Design")).await).await;
    assert_eq!(status, StatusCode::OK);
    // Ada restores it while the owner deletes it again; the restore queues first.
    let held = hold_row(&app, "groups", id_of(&group)).await;
    let restoring = send_in_background(&app, restore_group(&ada, &group));
    until_waiting_for_locks(&app, 1).await;
    let deleting = send_in_background(&app, delete_group(&owner, &group, "Design"));
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    let (status, restored) = restoring.await.unwrap();
    assert_eq!(
        (status, &restored["deletedAt"]),
        (StatusCode::OK, &Value::Null)
    );
    let (status, deleted) = deleting.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{deleted}");
    assert!(
        deleted["deletedAt"].is_string(),
        "the second delete saw it restored"
    );
    // Each change is audited, in order, and the group is as the last one left it.
    let actions: Vec<String> = sqlx::query_scalar(
        "select action from audit_log where target_id = $1 \
         and action in ('group.deleted', 'group.restored') order by id",
    )
    .bind(id_of(&group))
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(
        actions,
        ["group.deleted", "group.restored", "group.deleted"]
    );
    let (deleted_at, deleted_by): (bool, Option<Uuid>) =
        sqlx::query_as("select deleted_at is not null, deleted_by from groups where id = $1")
            .bind(id_of(&group))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!((deleted_at, deleted_by), (true, Some(owner.id)));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_group_renamed_while_its_deletion_waits_is_kept(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = app.group(&mo, "Design", "open").await;
    // Its admin renames it while the deletion waits for the group's row.
    let mut held = hold_row(&app, "groups", id_of(&group)).await;
    let request = send_in_background(&app, delete_group(&ada, &group, "Design"));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update groups set name = 'Design archive' where id = $1")
        .bind(id_of(&group))
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, problem) = request.await.unwrap();
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert!(app.audit("group.deleted").await.is_empty());
}

// The caller's role, read once the group's lock is theirs.

/// Sets `person`'s role from a task of its own, so the test can see it wait.
fn set_role_in_background(app: &TestApp, person: &Person, role: &'static str) -> JoinHandle<()> {
    let app = app.clone();
    let id = person.id;
    tokio::spawn(async move {
        sqlx::query("update users set org_role = $2 where id = $1")
            .bind(id)
            .bind(role)
            .execute(&app.db)
            .await
            .unwrap();
    })
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_waiting_changes_no_group(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = orphan(&app, "Left behind", "open").await;
    app.make_member(&group, &mo, "member").await;
    // Two at a time, as the test database's pool is small.
    let rounds = vec![
        vec![
            appoint(&ada, &group, json!({"userId": mo.id})),
            set_privacy(&ada, &group, "closed"),
        ],
        vec![
            ada.post(&group_uri(&group, "/archive")),
            delete_group(&ada, &group, "Left behind"),
        ],
    ];
    for calls in rounds {
        set_role(&app, &ada, "admin").await;
        let held = hold_row(&app, "groups", id_of(&group)).await;
        let count = calls.len() as i64;
        let waiting: Vec<_> = calls
            .into_iter()
            .map(|call| send_in_background(&app, call))
            .collect();
        until_waiting_for_locks(&app, count).await;
        set_role(&app, &ada, "member").await;
        held.rollback().await.unwrap();
        for request in waiting {
            let (status, problem) = request.await.unwrap();
            assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
        }
    }
    assert_eq!(role_in(&app, &group, &mo).await.as_deref(), Some("member"));
    assert_eq!(privacy_of(&app, &group).await, "open");
    let (archived, deleted): (bool, bool) = sqlx::query_as(
        "select archived_at is not null, deleted_at is not null from groups where id = $1",
    )
    .bind(id_of(&group))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(!archived && !deleted);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_deactivated_while_waiting_archives_nothing(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    // Ada as oversight, Mo as the group's own admin.
    let group = app.group(&mo, "Design", "open").await;
    for archiver in [&ada, &mo] {
        let held = hold_row(&app, "groups", id_of(&group)).await;
        let request = send_in_background(&app, archiver.post(&group_uri(&group, "/archive")));
        until_waiting_for_locks(&app, 1).await;
        app.deactivate(archiver).await;
        held.rollback().await.unwrap();
        let (status, problem) = request.await.unwrap();
        assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
    }
    assert!(app.audit("group.archived").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn demoting_an_admin_waits_for_the_group_change_they_are_making(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let group = orphan(&app, "Left behind", "open").await;
    app.make_member(&group, &mo, "member").await;
    // The request reads Ada's role, then waits for Mo's row, held here.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from users where id = $1 for update")
        .bind(mo.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let request = send_in_background(&app, appoint(&ada, &group, json!({"userId": mo.id})));
    until_waiting_for_locks(&app, 1).await;
    // Demoting her now waits until the appointment, allowed when it read her role, is done.
    let demoting = set_role_in_background(&app, &ada, "member");
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    let (status, problem) = request.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{problem}");
    demoting.await.unwrap();
    assert_eq!(role_in(&app, &group, &mo).await.as_deref(), Some("admin"));
}

// Performance.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "measures query plans on 3,000 sample people and 2,000 groups; run by hand"]
async fn groups_admin_query_plans(db: PgPool) {
    let app = TestApp::with_state(AppState::for_tests().with_sample_data(true), db);
    let owner = app.organisation().await;
    let (status, body) = answer(
        app.send(
            owner
                .post("/api/v1/admin/sample-data")
                .json(json!({"people": 3000})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let started = Instant::now();
    loop {
        let (_, body) = answer(app.send(owner.get("/api/v1/admin/sample-data")).await).await;
        if body["state"] == "ready" {
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(600), "{body}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    // 2,000 more sample groups of 30 sample people each (sample admins count in sample groups), a
    // tenth secret, some with posts; then 100 of their admins deactivated, leaving those groups
    // without one.
    sqlx::query(
        "insert into groups (id, name, privacy, created_by, last_post_at, is_sample) \
         select gen_random_uuid(), 'Extra group ' || n, \
                case when n % 10 = 0 then 'secret' when n % 3 = 0 then 'closed' else 'open' end, \
                (select id from users where org_role = 'owner' limit 1), \
                case when n % 4 = 0 then now() end, true \
         from generate_series(1, 2000) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into group_members (group_id, user_id, role) \
         select g.id, u.id, case when u.rn = 1 then 'admin' else 'member' end \
         from (select id, row_number() over (order by id) as gn \
               from groups where name like 'Extra group %') g \
         cross join lateral ( \
             select id, row_number() over () as rn from ( \
                 select id from users where is_sample and status = 'active' \
                 order by md5(id::text || g.gn) limit 30) picked) u",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "update users set status = 'deactivated', deactivated_at = now() \
         where id in (select m.user_id from group_members m join groups g on g.id = m.group_id \
                      where g.name like 'Extra group %' and m.role = 'admin' \
                      order by m.user_id limit 100)",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query("analyze").execute(&app.db).await.unwrap();

    for query in [
        "?limit=100",
        "?privacy=secret",
        "?needsAdmin=true",
        "?q=group 1",
        "?q=zz",
    ] {
        let uri = format!("{GROUPS}{}", query.replace(' ', "%20"));
        let (status, page) = answer(app.send(owner.get(&uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        let started = Instant::now();
        for _ in 0..20 {
            assert_eq!(app.send(owner.get(&uri)).await.status(), StatusCode::OK);
        }
        println!(
            "{query}: {:?} a request, {} items, {} without an admin",
            started.elapsed() / 20,
            page["items"].as_array().unwrap().len(),
            page["withoutAdmin"]
        );
    }
    for (label, sql) in [
        ("list", groups_admin::LIST_SQL),
        ("counts", groups_admin::COUNTS_SQL),
        ("without an admin", groups_admin::WITHOUT_ADMIN_SQL),
    ] {
        let explain = AssertSqlSafe(format!("explain (analyze, buffers) {sql}"));
        let mut query = sqlx::query_scalar::<_, String>(explain);
        query = match label {
            "list" => query
                .bind(owner.id)
                .bind(None::<String>)
                .bind(None::<bool>)
                .bind(None::<String>)
                .bind(None::<bool>)
                .bind(None::<bool>)
                .bind(None::<String>)
                .bind(None::<Uuid>)
                .bind(101_i64)
                .bind(None::<bool>),
            "counts" => {
                let ids: Vec<Uuid> =
                    sqlx::query_scalar("select id from groups order by lower(name) limit 100")
                        .fetch_all(&app.db)
                        .await
                        .unwrap();
                query.bind(ids)
            }
            _ => query,
        };
        let plan = query.fetch_all(&app.db).await.unwrap();
        println!("--- {label}\n{}", plan.join("\n"));
    }
}
