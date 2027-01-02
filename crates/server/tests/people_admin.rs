//! The admin console for people (Enif, part 1): `GET /admin/people`, changing roles,
//! deactivating and reactivating people, and invited people with their invites.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::time::Duration;

use std::time::Instant;

use axum::http::StatusCode;
use beacon_server::realtime::Limits;
use beacon_server::{AppState, people_admin};
use common::accounts::{Call, PASSWORD, TestApp};
use common::chat::conversation_uri;
use common::groups::{Person, answer, code, id_of, send_in_background, until_waiting_for_locks};
use common::realtime::{TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

const PEOPLE: &str = "/api/v1/admin/people";

fn person_uri(id: Uuid, rest: &str) -> String {
    format!("{PEOPLE}/{id}{rest}")
}

/// A page of the list as `viewer` sees it with `query` (`?status=invited`, say).
async fn list(app: &TestApp, viewer: &Person, query: &str) -> Value {
    let (status, page) = answer(app.send(viewer.get(&format!("{PEOPLE}{query}"))).await).await;
    assert_eq!(status, StatusCode::OK, "listing {query}: {page}");
    page
}

/// What the list calls each person on a page: their name, or their email address without one.
fn names(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|person| {
            person["displayName"]
                .as_str()
                .or(person["email"].as_str())
                .unwrap()
                .to_owned()
        })
        .collect()
}

/// The list's entry for `id`, from the whole list.
async fn entry(app: &TestApp, viewer: &Person, id: Uuid) -> Value {
    let page = list(app, viewer, "?limit=100").await;
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|person| id_of(person) == id)
        .cloned()
        .unwrap_or_else(|| panic!("{id} isn't listed: {page}"))
}

/// Invites `email` as `by`, with `body`'s other fields, returning the answer.
async fn invite(app: &TestApp, by: &Person, email: &str, extra: Value) -> Value {
    let mut body = json!({"email": email});
    if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        body.extend(extra.clone());
    }
    let (status, answer) = answer(app.send(by.post("/api/v1/invites").json(body)).await).await;
    assert_eq!(status, StatusCode::CREATED, "inviting {email}: {answer}");
    answer
}

/// The token at the end of an invite link.
fn token_of(created: &Value) -> String {
    created["inviteUrl"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap()
        .to_owned()
}

/// The invited person with `email`.
async fn invited_id(app: &TestApp, email: &str) -> Uuid {
    sqlx::query_scalar("select id from users where email = $1 and status = 'invited'")
        .bind(email)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

fn change_role(by: &Person, id: Uuid, role: &str) -> Call {
    by.put(&person_uri(id, "/role"), json!({"orgRole": role}))
}

async fn status_of(app: &TestApp, id: Uuid) -> (String, String) {
    sqlx::query_as("select status, org_role from users where id = $1")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

async fn company_role(app: &TestApp, id: Uuid) -> String {
    sqlx::query_scalar(
        "select m.role from group_members m join groups g on g.id = m.group_id \
         where g.is_company and m.user_id = $1",
    )
    .bind(id)
    .fetch_one(&app.db)
    .await
    .unwrap()
}

async fn make_sample(app: &TestApp, id: Uuid) {
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(id)
        .execute(&app.db)
        .await
        .unwrap();
}

async fn expire_invites_of(app: &TestApp, id: Uuid) {
    sqlx::query("update invites set expires_at = now() - interval '1 minute' where user_id = $1")
        .bind(id)
        .execute(&app.db)
        .await
        .unwrap();
}

// The list.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_list_everyone_and_members_may_not(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let gone = app.person("Gil Gone", "member").await;
    app.deactivate(&gone).await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;

    for viewer in [&owner, &admin] {
        let page = list(&app, viewer, "").await;
        assert_eq!(
            names(&page),
            [
                "Ann Admin",
                "Gil Gone",
                "ivy@example.com",
                "Mo Member",
                "Olive Owner"
            ]
        );
    }
    assert_eq!(
        code(app.send(member.get(PEOPLE)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(Call::get(PEOPLE)).await).await,
        (StatusCode::UNAUTHORIZED, json!("unauthorized"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_come_as_the_console_needs_them(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    sqlx::query("update users set job_title = 'Analyst', department = 'Engines' where id = $1")
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    invite(
        &app,
        &owner,
        "grace@example.com",
        json!({"displayName": "Grace Hopper"}),
    )
    .await;
    let grace = invited_id(&app, "grace@example.com").await;

    let listed = entry(&app, &owner, ada.id).await;
    assert_eq!(listed["email"], "ada.lovelace@example.com");
    assert_eq!(listed["displayName"], "Ada Lovelace");
    assert_eq!(listed["jobTitle"], "Analyst");
    assert_eq!(listed["department"], "Engines");
    assert_eq!(listed["orgRole"], "member");
    assert_eq!(listed["status"], "active");
    assert_eq!(listed["deactivatedAt"], Value::Null);
    assert!(listed["lastActiveAt"].is_string(), "{listed}");
    assert_eq!(listed["isSample"], false);
    assert_eq!(listed["invite"], Value::Null);

    let invited = entry(&app, &owner, grace).await;
    assert_eq!(invited["displayName"], "Grace Hopper");
    assert_eq!(invited["status"], "invited");
    assert_eq!(invited["lastActiveAt"], Value::Null);
    assert_eq!(invited["invite"]["usable"], true);
    assert_eq!(invited["invite"]["invitedBy"]["id"], owner.id.to_string());
    assert!(invited["invite"]["expiresAt"].is_string());

    expire_invites_of(&app, grace).await;
    assert_eq!(entry(&app, &owner, grace).await["invite"]["usable"], false);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_invite_from_someone_deactivated_no_longer_works(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    invite(&app, &admin, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;

    let (status, _) = answer(
        app.send(owner.post(&person_uri(admin.id, "/deactivate")))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let listed = entry(&app, &owner, ivy).await;
    assert_eq!(listed["status"], "invited");
    assert_eq!(listed["invite"]["usable"], false);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn active_owners_leave_out_deactivated_and_sample_owners(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let gone = app.person("Gil Gone", "owner").await;
    app.deactivate(&gone).await;
    let sample = app.person("Sam Sample", "owner").await;
    make_sample(&app, sample.id).await;

    let page = list(&app, &owner, "").await;

    assert_eq!(page["activeOwners"], 1);
    assert_eq!(entry(&app, &owner, sample.id).await["isSample"], true);
    let gone = entry(&app, &owner, gone.id).await;
    assert_eq!(gone["status"], "deactivated");
    assert!(gone["deactivatedAt"].is_string());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_list_filters_by_status_role_and_search(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    app.person("Ann Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    sqlx::query("update users set job_title = 'Engineer 100%', department = 'Ops' where id = $1")
        .bind(mo.id)
        .execute(&app.db)
        .await
        .unwrap();
    let gone = app.person("Gil Gone", "admin").await;
    app.deactivate(&gone).await;
    invite(&app, &owner, "ivy@example.com", json!({"orgRole": "admin"})).await;

    let cases = [
        (
            "?status=active",
            vec!["Ann Admin", "Mo Member", "Olive Owner"],
        ),
        ("?status=invited", vec!["ivy@example.com"]),
        ("?status=deactivated", vec!["Gil Gone"]),
        (
            "?role=admin",
            vec!["Ann Admin", "Gil Gone", "ivy@example.com"],
        ),
        ("?role=owner", vec!["Olive Owner"]),
        ("?status=active&role=admin", vec!["Ann Admin"]),
        ("?q=GIL", vec!["Gil Gone"]),
        ("?q=ivy%40", vec!["ivy@example.com"]),
        ("?q=engineer", vec!["Mo Member"]),
        ("?q=ops", vec!["Mo Member"]),
        ("?q=100%25", vec!["Mo Member"]),
        ("?q=_", vec![]),
        (
            "?q=%20%20&status=%20",
            vec![
                "Ann Admin",
                "Gil Gone",
                "ivy@example.com",
                "Mo Member",
                "Olive Owner",
            ],
        ),
        ("?q=a&role=member", vec!["Mo Member"]),
    ];
    for (query, expected) in cases {
        assert_eq!(names(&list(&app, &owner, query).await), expected, "{query}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn pages_have_no_repeats_or_gaps(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for name in ["Bea", "Cy", "bob", "Dot", "Eve", "Fay"] {
        app.person(name, "member").await;
    }
    invite(&app, &owner, "aa@example.com", json!({})).await;
    invite(
        &app,
        &owner,
        "zz@example.com",
        json!({"displayName": "Abe"}),
    )
    .await;
    let everyone = names(&list(&app, &owner, "").await);
    assert_eq!(everyone.len(), 9);

    for size in [1, 2, 3, 100] {
        let mut seen = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let query = match &cursor {
                Some(cursor) => format!("?limit={size}&cursor={cursor}"),
                None => format!("?limit={size}"),
            };
            let page = list(&app, &owner, &query).await;
            seen.extend(names(&page));
            match page["nextCursor"].as_str() {
                Some(next) => cursor = Some(next.to_owned()),
                None => break,
            }
        }
        assert_eq!(seen, everyone, "{size} at a time");
    }
    assert_eq!(&everyone[..4], ["aa@example.com", "Abe", "Bea", "bob"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn bad_parameters_are_named_together(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let long = "a".repeat(101);

    let (status, problem) = answer(
        app.send(owner.get(&format!(
            "{PEOPLE}?limit=0&status=gone&role=king&q={long}&cursor=nope"
        )))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    let mut fields: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    fields.sort_unstable();
    assert_eq!(fields, ["cursor", "limit", "q", "role", "status"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn foreign_and_out_of_range_cursors_are_refused_not_failed(db: PgPool) {
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let encode = |value: Value| URL_SAFE_NO_PAD.encode(value.to_string());
    let directory = list_cursor_of_directory(&app, &owner).await;

    for cursor in [
        directory,
        encode(json!({"pn": "x".repeat(201), "pi": Uuid::now_v7()})),
        encode(json!({"pn": "a\u{0}b", "pi": Uuid::now_v7()})),
        encode(json!({"pn": "a", "pi": "not an id"})),
        encode(json!({"pn": "a", "pi": Uuid::now_v7(), "extra": 1})),
        encode(json!([1, 2])),
        "%%%".to_owned(),
    ] {
        let (status, problem) = answer(
            app.send(owner.get(&format!("{PEOPLE}?cursor={cursor}")))
                .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{cursor}: {problem}"
        );
        assert_eq!(problem["errors"][0]["field"], "cursor");
    }
}

/// A cursor from the directory (`GET /users`), which this list must refuse.
async fn list_cursor_of_directory(app: &TestApp, owner: &Person) -> String {
    app.person("Bea", "member").await;
    let (_, page) = answer(app.send(owner.get("/api/v1/users?limit=1")).await).await;
    page["nextCursor"].as_str().expect("a cursor").to_owned()
}

// Roles.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_move_people_between_member_and_admin(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;

    let (status, promoted) = answer(app.send(change_role(&admin, mo.id, "admin")).await).await;
    assert_eq!(status, StatusCode::OK, "{promoted}");
    assert_eq!(promoted["orgRole"], "admin");
    assert_eq!(company_role(&app, mo.id).await, "admin");

    let (status, demoted) = answer(app.send(change_role(&admin, mo.id, "member")).await).await;
    assert_eq!(status, StatusCode::OK, "{demoted}");
    assert_eq!(demoted["orgRole"], "member");
    assert_eq!(company_role(&app, mo.id).await, "member");

    // Their own role too.
    let (status, _) = answer(app.send(change_role(&admin, admin.id, "member")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(status_of(&app, admin.id).await.1, "member");

    assert_eq!(
        app.audited("user.role_changed", mo.id).await,
        [
            json!({"from": "member", "to": "admin", "invitesRevoked": 0, "resetLinksRevoked": 0}),
            json!({"from": "admin", "to": "member", "invitesRevoked": 0, "resetLinksRevoked": 0})
        ]
    );
    let entries = app.audit("user.role_changed").await;
    assert_eq!(entries[0].actor_user_id, Some(admin.id));
    assert_eq!(entries[0].target_type, "user");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_owners_grant_or_remove_the_owner_role(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let member = app.person("Max Member", "member").await;

    for call in [
        change_role(&admin, mo.id, "owner"),
        change_role(&admin, owner.id, "admin"),
        change_role(&admin, owner.id, "owner"),
        change_role(&member, mo.id, "admin"),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }

    let (status, made) = answer(app.send(change_role(&owner, mo.id, "owner")).await).await;
    assert_eq!(status, StatusCode::OK, "{made}");
    assert_eq!(made["orgRole"], "owner");
    assert_eq!(company_role(&app, mo.id).await, "admin");
    let (status, _) = answer(app.send(change_role(&owner, mo.id, "admin")).await).await;
    assert_eq!(status, StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_last_owner_cant_step_down(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let gone = app.person("Gil Gone", "owner").await;
    app.deactivate(&gone).await;
    let sample = app.person("Sam Sample", "owner").await;
    make_sample(&app, sample.id).await;
    let mo = app.person("Mo Member", "member").await;

    let (status, problem) = answer(app.send(change_role(&owner, owner.id, "admin")).await).await;
    assert_eq!(status, StatusCode::CONFLICT, "{problem}");
    assert_eq!(problem["code"], "last_owner");
    assert_eq!(
        problem["detail"],
        "The organisation needs at least one owner. Make someone else an owner first."
    );

    // Handing on: someone else first, then stepping down.
    let (status, _) = answer(app.send(change_role(&owner, mo.id, "owner")).await).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = answer(app.send(change_role(&owner, owner.id, "member")).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(status_of(&app, owner.id).await.1, "member");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_owners_stepping_down_at_once_leave_one(db: PgPool) {
    let app = TestApp::new(db);
    let olive = app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    // Hold the console's lock, so both changes queue behind it, then let them through together.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(1346719568, 1)")
        .execute(&mut *held)
        .await
        .unwrap();
    let first = send_in_background(&app, change_role(&olive, olive.id, "admin"));
    let second = send_in_background(&app, change_role(&otto, otto.id, "admin"));
    until_waiting_for_locks(&app, 2).await;
    held.rollback().await.unwrap();

    let mut statuses = [first.await.unwrap().0, second.await.unwrap().0];
    statuses.sort();

    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);
    let owners: i64 = sqlx::query_scalar("select count(*) from users where org_role = 'owner'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(owners, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_unchanged_role_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;

    let (status, person) = answer(app.send(change_role(&owner, mo.id, "member")).await).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(person["orgRole"], "member");
    assert!(app.audit("user.role_changed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn roles_are_for_active_people_who_exist(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let gone = app.person("Gil Gone", "member").await;
    app.deactivate(&gone).await;
    let sample = app.person("Sam Sample", "member").await;
    make_sample(&app, sample.id).await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;

    for id in [gone.id, sample.id, ivy] {
        assert_eq!(
            code(app.send(change_role(&owner, id, "admin")).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden")),
            "{id}"
        );
    }
    assert_eq!(
        code(app.send(change_role(&owner, Uuid::now_v7(), "admin")).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        code(
            app.send(owner.put(&format!("{PEOPLE}/nope/role"), json!({"orgRole": "admin"})))
                .await
        )
        .await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        code(
            app.send(owner.put(&person_uri(gone.id, "/role"), json!({"orgRole": "king"})))
                .await
        )
        .await,
        (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed"))
    );
}

// Deactivating.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivating_signs_someone_out_everywhere_and_stops_them_signing_in(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ann = app
        .create_user("ann@example.com", "Ann Admin", "admin")
        .await;
    let phone = app.sign_in("ann@example.com").await;
    let laptop = app.sign_in_web("ann@example.com").await;
    let ann_person = Person {
        id: ann,
        token: phone.token.clone(),
    };
    let sent = invite(&app, &ann_person, "ivy@example.com", json!({})).await;

    let (status, person) =
        answer(app.send(owner.post(&person_uri(ann, "/deactivate"))).await).await;

    assert_eq!(status, StatusCode::OK, "{person}");
    assert_eq!(person["status"], "deactivated");
    assert!(person["deactivatedAt"].is_string());
    for call in [
        Call::get("/api/v1/auth/session").bearer(&phone.token),
        Call::get("/api/v1/auth/session").cookie(&laptop),
    ] {
        assert_eq!(app.send(call).await.status(), StatusCode::UNAUTHORIZED);
    }
    let login = app
        .send(Call::post("/api/v1/auth/login").json(json!({
            "email": "ann@example.com", "password": PASSWORD, "client": "mobile",
        })))
        .await;
    assert_eq!(
        code(login).await,
        (StatusCode::UNAUTHORIZED, json!("invalid_credentials"))
    );
    let preview = app
        .send(Call::get(&format!(
            "/api/v1/invites/{}/preview",
            token_of(&sent)
        )))
        .await;
    assert_eq!(
        code(preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    assert_eq!(
        app.audited("user.deactivated", ann).await,
        [json!({
            "sessionsEnded": 2,
            "invitesRevoked": 1,
            "resetLinksRevoked": 0,
            "chatAdminsHandedOn": 0,
        })]
    );
    assert_eq!(
        app.audit("user.deactivated").await[0].actor_user_id,
        Some(owner.id)
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivated_people_leave_the_lists_and_keep_their_content(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let bo = app.person("Bo Report", "member").await;
    sqlx::query("update users set manager_id = $1 where id = $2")
        .bind(ada.id)
        .bind(bo.id)
        .execute(&app.db)
        .await
        .unwrap();
    let engines = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &engines, "Engines ready").await;

    let (status, _) = answer(
        app.send(owner.post(&person_uri(ada.id, "/deactivate")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, directory) = answer(app.send(owner.get("/api/v1/users?q=ada")).await).await;
    assert_eq!(directory["items"], json!([]));
    let (_, typeahead) = answer(app.send(owner.get("/api/v1/search/typeahead?q=ada")).await).await;
    assert_eq!(typeahead["people"], json!([]));
    let (_, top) = answer(app.send(owner.get("/api/v1/org-chart?limit=200")).await).await;
    let top: Vec<Uuid> = top["items"].as_array().unwrap().iter().map(id_of).collect();
    assert!(top.contains(&bo.id) && !top.contains(&ada.id), "{top:?}");
    let manager: Option<Uuid> = sqlx::query_scalar("select manager_id from users where id = $1")
        .bind(bo.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(manager, Some(ada.id));
    let (status, kept) = answer(
        app.send(owner.get(&format!("/api/v1/posts/{}", id_of(&post))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(kept["author"]["displayName"], "Ada Lovelace");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_chats_whose_last_active_admin_leaves_get_a_new_one(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let cy = app.person("Cy", "member").await;
    let alone = app.group_chat(&ada, &[&bo, &cy], Some("Engines")).await;
    let shared = app.group_chat(&ada, &[&bo], Some("Shared")).await;
    // In "Shared", Bo is an admin already, so nothing changes there.
    let (status, _) = answer(
        app.send(ada.patch(
            &conversation_uri(&shared, &format!("/members/{}", bo.id)),
            json!({"role": "admin"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = answer(
        app.send(owner.post(&person_uri(ada.id, "/deactivate")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let admins = |conversation: Value| {
        let db = app.db.clone();
        async move {
            let ids: Vec<Uuid> = sqlx::query_scalar(
                "select m.user_id from conversation_members m join users u on u.id = m.user_id \
                 where m.conversation_id = $1 and m.role = 'admin' and u.status = 'active' \
                 order by m.user_id",
            )
            .bind(id_of(&conversation))
            .fetch_all(&db)
            .await
            .unwrap();
            ids
        }
    };
    // Bo and Cy joined together, so the tie goes by ID: Bo, whose account is older.
    assert_eq!(admins(alone).await, [bo.id]);
    assert_eq!(admins(shared).await, [bo.id]);
    assert_eq!(
        app.audited("user.deactivated", ada.id).await[0]["chatAdminsHandedOn"],
        1
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_deactivates_themselves_and_admins_leave_owners_alone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let other_owner = app.person("Otto Owner", "owner").await;
    let admin = app.person("Ann Admin", "admin").await;
    let other_admin = app.person("Abe Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;

    for (by, id, why) in [
        (
            &owner,
            owner.id,
            "You can't deactivate yourself. Ask another owner or admin.",
        ),
        (
            &admin,
            admin.id,
            "You can't deactivate yourself. Ask another owner or admin.",
        ),
        (
            &admin,
            owner.id,
            "Only owners can deactivate or reactivate an owner.",
        ),
        (
            &member,
            admin.id,
            "Only owners and admins can manage people.",
        ),
    ] {
        let (status, problem) =
            answer(app.send(by.post(&person_uri(id, "/deactivate"))).await).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
        assert_eq!(problem["detail"], why);
    }
    let (status, _) = answer(
        app.send(admin.post(&person_uri(other_admin.id, "/deactivate")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = answer(
        app.send(owner.post(&person_uri(other_owner.id, "/deactivate")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivating_twice_changes_nothing_and_invited_people_arent_deactivated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;

    for _ in 0..2 {
        let (status, person) = answer(
            app.send(owner.post(&person_uri(mo.id, "/deactivate")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{person}");
        assert_eq!(person["status"], "deactivated");
    }
    assert_eq!(app.audit("user.deactivated").await.len(), 1);
    let (status, problem) =
        answer(app.send(owner.post(&person_uri(ivy, "/deactivate"))).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        problem["detail"],
        "This person hasn't joined yet. Revoke their invite, or invite them again with another \
         role."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivating_closes_their_sockets_at_once(db: PgPool) {
    // The regular session check would take an hour, so only the deactivation can close it.
    let app = app_with(
        db,
        Limits {
            session_check: Duration::from_secs(3600),
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&ada).await;

    let (status, _) = answer(
        app.send(owner.post(&person_uri(ada.id, "/deactivate")))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let closed = tokio::time::timeout(Duration::from_secs(3), socket.close_code()).await;
    assert_eq!(closed.expect("closed at once"), Some(4001));
}

// Reactivating.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reactivated_people_sign_in_with_their_password(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ann = app.create_user("ann@example.com", "Ann", "member").await;
    let before = app.sign_in("ann@example.com").await;
    app.send(owner.post(&person_uri(ann, "/deactivate"))).await;

    let (status, person) =
        answer(app.send(owner.post(&person_uri(ann, "/reactivate"))).await).await;

    assert_eq!(status, StatusCode::OK, "{person}");
    assert_eq!(person["status"], "active");
    assert_eq!(person["deactivatedAt"], Value::Null);
    let old = app
        .send(Call::get("/api/v1/auth/session").bearer(&before.token))
        .await;
    assert_eq!(old.status(), StatusCode::UNAUTHORIZED);
    app.sign_in("ann@example.com").await;
    let (_, directory) = answer(app.send(owner.get("/api/v1/users?q=ann")).await).await;
    assert_eq!(directory["items"][0]["id"], ann.to_string());
    assert_eq!(app.audited("user.reactivated", ann).await, [json!({})]);
    // Again: nothing more happens.
    let (status, _) = answer(app.send(owner.post(&person_uri(ann, "/reactivate"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(app.audit("user.reactivated").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_owners_reactivate_owners(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    let admin = app.person("Ann Admin", "admin").await;
    app.send(owner.post(&person_uri(otto.id, "/deactivate")))
        .await;

    assert_eq!(
        code(
            app.send(admin.post(&person_uri(otto.id, "/reactivate")))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, _) = answer(
        app.send(owner.post(&person_uri(otto.id, "/reactivate")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

// Invited people.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invited_people_are_hidden_outside_the_console(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let created = invite(
        &app,
        &owner,
        "grace@example.com",
        json!({"displayName": "Grace Hopper"}),
    )
    .await;
    let grace = invited_id(&app, "grace@example.com").await;

    let (_, directory) = answer(app.send(owner.get("/api/v1/users?q=grace")).await).await;
    assert_eq!(directory["items"], json!([]));
    let (_, typeahead) = answer(
        app.send(owner.get("/api/v1/search/typeahead?q=grace"))
            .await,
    )
    .await;
    assert_eq!(typeahead["people"], json!([]));
    assert_eq!(
        code(app.send(owner.get(&format!("/api/v1/users/{grace}"))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    let (_, preview) = answer(
        app.send(Call::get(&format!(
            "/api/v1/invites/{}/preview",
            token_of(&created)
        )))
        .await,
    )
    .await;
    assert_eq!(
        preview,
        json!({"orgName": "Example Ltd", "email": "grace@example.com", "displayName": "Grace Hopper"})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_makes_the_invited_person_active(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let created = invite(
        &app,
        &owner,
        "grace@example.com",
        json!({"displayName": "Grace H", "orgRole": "admin"}),
    )
    .await;
    let grace = invited_id(&app, "grace@example.com").await;
    sqlx::query("update users set job_title = 'Rear admiral' where id = $1")
        .bind(grace)
        .execute(&app.db)
        .await
        .unwrap();

    let (status, accepted) = answer(
        app.send(
            Call::post(&format!("/api/v1/invites/{}/accept", token_of(&created))).json(json!({
                "displayName": "Grace Hopper", "password": PASSWORD, "client": "mobile",
            })),
        )
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED, "{accepted}");
    assert_eq!(accepted["user"]["id"], grace.to_string());
    assert_eq!(accepted["user"]["displayName"], "Grace Hopper");
    assert_eq!(accepted["user"]["jobTitle"], "Rear admiral");
    assert_eq!(accepted["user"]["orgRole"], "admin");
    assert_eq!(accepted["user"]["status"], "active");
    let listed = entry(&app, &owner, grace).await;
    assert_eq!(listed["status"], "active");
    assert_eq!(listed["invite"], Value::Null);
    assert_eq!(company_role(&app, grace).await, "admin");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn inviting_again_once_a_link_stops_working_gives_a_new_one(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;

    // While the link works, the address is taken.
    let (status, problem) = answer(
        app.send(
            owner
                .post("/api/v1/invites")
                .json(json!({"email": "ivy@example.com"})),
        )
        .await,
    )
    .await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("email_taken"))
    );

    expire_invites_of(&app, ivy).await;
    let again = invite(
        &app,
        &owner,
        "IVY@example.com",
        json!({"orgRole": "admin", "displayName": "Ivy"}),
    )
    .await;

    assert_eq!(invited_id(&app, "ivy@example.com").await, ivy);
    let listed = entry(&app, &owner, ivy).await;
    assert_eq!(listed["orgRole"], "admin");
    assert_eq!(listed["displayName"], "Ivy");
    assert_eq!(listed["invite"]["id"], again["invite"]["id"]);
    assert_eq!(listed["invite"]["usable"], true);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivated_addresses_are_reactivated_not_invited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let gone = app.person("Gil Gone", "member").await;
    app.deactivate(&gone).await;

    let (status, problem) = answer(
        app.send(
            owner
                .post("/api/v1/invites")
                .json(json!({"email": "gil.gone@example.com"})),
        )
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        problem["detail"],
        "A deactivated account uses this email address. Reactivate it from Admin › People \
         instead."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_new_link_ends_the_old_one(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let first = invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;

    let (status, renewed) = answer(app.send(owner.post(&person_uri(ivy, "/invite"))).await).await;

    assert_eq!(status, StatusCode::CREATED, "{renewed}");
    assert_ne!(token_of(&renewed), token_of(&first));
    let preview =
        |created: &Value| Call::get(&format!("/api/v1/invites/{}/preview", token_of(created)));
    assert_eq!(
        code(app.send(preview(&first)).await).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    assert_eq!(app.send(preview(&renewed)).await.status(), StatusCode::OK);
    let old_id: Uuid = first["invite"]["id"].as_str().unwrap().parse().unwrap();
    let new_id: Uuid = renewed["invite"]["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        app.audited("invite.revoked", old_id).await,
        [json!({"email": "ivy@example.com", "orgRole": "member", "via": "new_link"})]
    );
    assert_eq!(
        app.audited("invite.created", new_id).await,
        [json!({"email": "ivy@example.com", "orgRole": "member", "replaces": [old_id]})]
    );
    // A link that had already expired is replaced too.
    expire_invites_of(&app, ivy).await;
    let (status, _) = answer(app.send(owner.post(&person_uri(ivy, "/invite"))).await).await;
    assert_eq!(status, StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn revoking_an_invite_removes_the_invited_person(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let by_console = invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;
    let by_id = invite(&app, &owner, "jo@example.com", json!({})).await;
    let jo = invited_id(&app, "jo@example.com").await;
    invite(&app, &owner, "kit@example.com", json!({})).await;
    let kit = invited_id(&app, "kit@example.com").await;
    expire_invites_of(&app, kit).await;

    let (status, _) = answer(app.send(owner.delete(&person_uri(ivy, "/invite"))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = answer(
        app.send(owner.delete(&format!(
            "/api/v1/invites/{}",
            by_id["invite"]["id"].as_str().unwrap()
        )))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // A link that no longer works can still be taken back, removing them.
    let (status, _) = answer(app.send(owner.delete(&person_uri(kit, "/invite"))).await).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let page = list(&app, &owner, "?status=invited").await;
    assert_eq!(page["items"], json!([]));
    for id in [ivy, jo, kit] {
        let left: i64 = sqlx::query_scalar("select count(*) from users where id = $1")
            .bind(id)
            .fetch_one(&app.db)
            .await
            .unwrap();
        assert_eq!(left, 0);
    }
    let preview = app
        .send(Call::get(&format!(
            "/api/v1/invites/{}/preview",
            token_of(&by_console)
        )))
        .await;
    assert_eq!(
        code(preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    let revoked = app.audit("invite.revoked").await;
    assert_eq!(revoked.len(), 3);
    for entry in revoked {
        assert_eq!(entry.details["personRemoved"], true, "{:?}", entry.details);
    }
    // They can be invited again.
    invite(&app, &owner, "ivy@example.com", json!({})).await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_leave_admins_invites_to_owners(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    invite(&app, &owner, "ivy@example.com", json!({"orgRole": "admin"})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;
    invite(&app, &owner, "jo@example.com", json!({})).await;
    let jo = invited_id(&app, "jo@example.com").await;

    for call in [
        admin.post(&person_uri(ivy, "/invite")),
        admin.delete(&person_uri(ivy, "/invite")),
        member.post(&person_uri(jo, "/invite")),
        admin.post(&person_uri(member.id, "/invite")),
        admin.delete(&person_uri(member.id, "/invite")),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
    assert_eq!(
        code(
            app.send(admin.post(&person_uri(Uuid::now_v7(), "/invite")))
                .await
        )
        .await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    let (status, _) = answer(app.send(admin.post(&person_uri(jo, "/invite"))).await).await;
    assert_eq!(status, StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn changes_to_people_are_rate_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;

    let mut last = StatusCode::OK;
    for n in 0..61 {
        let role = if n % 2 == 0 { "admin" } else { "member" };
        last = app.send(change_role(&owner, mo.id, role)).await.status();
        if last != StatusCode::OK {
            assert_eq!(n, 60, "limited after {n}");
        }
    }

    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
}

// Changes decided by who the actor is once the console's lock is theirs, not as their session saw
// them when the request arrived.

/// Holds the console's lock in a transaction of the test's own, until it's rolled back.
async fn hold_console_lock(app: &TestApp) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(1346719568, 1)")
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

async fn set_role(app: &TestApp, id: Uuid, role: &str) {
    sqlx::query("update users set org_role = $2 where id = $1")
        .bind(id)
        .bind(role)
        .execute(&app.db)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_owner_demoted_while_waiting_cant_make_anyone_owner(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    let mo = app.person("Mo Member", "member").await;
    let held = hold_console_lock(&app).await;
    let himself = send_in_background(&app, change_role(&otto, otto.id, "owner"));
    let someone = send_in_background(&app, change_role(&otto, mo.id, "owner"));
    until_waiting_for_locks(&app, 2).await;
    set_role(&app, otto.id, "admin").await;
    held.rollback().await.unwrap();

    assert_eq!(himself.await.unwrap().0, StatusCode::FORBIDDEN);
    assert_eq!(someone.await.unwrap().0, StatusCode::FORBIDDEN);
    assert_eq!(status_of(&app, otto.id).await.1, "admin");
    assert_eq!(status_of(&app, mo.id).await.1, "member");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_waiting_changes_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let gone = app.person("Gil Gone", "member").await;
    app.deactivate(&gone).await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;
    // Two at a time, as the test database's pool is small.
    let rounds = vec![
        vec![
            ada.post(&person_uri(mo.id, "/deactivate")),
            ada.post(&person_uri(gone.id, "/reactivate")),
        ],
        vec![
            change_role(&ada, mo.id, "admin"),
            ada.post(&person_uri(ivy, "/invite")),
        ],
        vec![ada.delete(&person_uri(ivy, "/invite"))],
    ];
    for calls in rounds {
        set_role(&app, ada.id, "admin").await;
        let held = hold_console_lock(&app).await;
        let count = calls.len() as i64;
        let waiting: Vec<_> = calls
            .into_iter()
            .map(|call| send_in_background(&app, call))
            .collect();
        until_waiting_for_locks(&app, count).await;
        set_role(&app, ada.id, "member").await;
        held.rollback().await.unwrap();
        for request in waiting {
            let (status, problem) = request.await.unwrap();
            assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
        }
    }
    assert_eq!(
        status_of(&app, mo.id).await,
        ("active".into(), "member".into())
    );
    assert_eq!(status_of(&app, gone.id).await.0, "deactivated");
    assert_eq!(status_of(&app, ivy).await.0, "invited");
    assert_eq!(app.audit("invite.created").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_deactivated_while_waiting_changes_nobody(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let held = hold_console_lock(&app).await;
    let request = send_in_background(&app, ada.post(&person_uri(mo.id, "/deactivate")));
    until_waiting_for_locks(&app, 1).await;
    app.deactivate(&ada).await;
    held.rollback().await.unwrap();

    assert_eq!(request.await.unwrap().0, StatusCode::FORBIDDEN);
    assert_eq!(status_of(&app, mo.id).await.0, "active");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_change_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Max Member", "member").await;
    let mo = app.person("Mo Member", "member").await;
    let gone = app.person("Gil Gone", "member").await;
    app.deactivate(&gone).await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;

    for call in [
        member.post(&person_uri(mo.id, "/deactivate")),
        member.post(&person_uri(gone.id, "/reactivate")),
        change_role(&member, mo.id, "admin"),
        member.post(&person_uri(ivy, "/invite")),
        member.delete(&person_uri(ivy, "/invite")),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn inviting_asks_the_role_after_waiting_for_the_address(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(hashtextextended(lower($1), 0))")
        .bind("new@example.com")
        .execute(&mut *held)
        .await
        .unwrap();
    let inviting = send_in_background(
        &app,
        ada.post("/api/v1/invites")
            .json(json!({"email": "new@example.com"})),
    );
    until_waiting_for_locks(&app, 1).await;
    set_role(&app, ada.id, "member").await;
    held.rollback().await.unwrap();

    let (status, problem) = inviting.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
    assert!(app.audit("invite.created").await.is_empty());
}

/// Changes `id`'s organisation role to `role` from a connection of its own, in the background.
fn set_role_in_background(
    app: &TestApp,
    id: Uuid,
    role: &'static str,
) -> tokio::task::JoinHandle<()> {
    let db = app.db.clone();
    tokio::spawn(async move {
        sqlx::query("update users set org_role = $2 where id = $1")
            .bind(id)
            .bind(role)
            .execute(&db)
            .await
            .unwrap();
    })
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn demoting_someone_waits_for_the_invites_they_are_sending_or_revoking(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    // Ivy's link expired, so inviting her again goes ahead; Mo's is open, to revoke.
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;
    expire_invites_of(&app, ivy).await;
    let ivys: Uuid = sqlx::query_scalar("select id from invites where user_id = $1")
        .bind(ivy)
        .fetch_one(&app.db)
        .await
        .unwrap();
    let created = invite(&app, &owner, "mo@example.com", json!({})).await;
    let mos: Uuid = created["invite"]["id"].as_str().unwrap().parse().unwrap();

    let calls = [
        (
            ivys,
            ada.post("/api/v1/invites")
                .json(json!({"email": "ivy@example.com"})),
            StatusCode::CREATED,
        ),
        (
            mos,
            ada.delete(&format!("/api/v1/invites/{mos}")),
            StatusCode::NO_CONTENT,
        ),
    ];
    for (invite_id, call, answer) in calls {
        set_role(&app, ada.id, "admin").await;
        // Each request reads Ada's role, then waits for an invite held here.
        let mut held = app.db.begin().await.unwrap();
        sqlx::query("select 1 from invites where id = $1 for update")
            .bind(invite_id)
            .execute(&mut *held)
            .await
            .unwrap();
        let request = send_in_background(&app, call);
        until_waiting_for_locks(&app, 1).await;
        // Demoting her now waits until the request, allowed when it read her role, is done.
        let demoting = set_role_in_background(&app, ada.id, "member");
        until_waiting_for_locks(&app, 2).await;
        held.rollback().await.unwrap();

        let (status, problem) = request.await.unwrap();
        assert_eq!(status, answer, "{problem}");
        demoting.await.unwrap();
        assert_eq!(status_of(&app, ada.id).await.1, "member");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn inviting_someone_removed_meanwhile_invites_them_afresh(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let created = invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;
    let invite_id: Uuid = created["invite"]["id"].as_str().unwrap().parse().unwrap();

    // Inviting Ivy again waits for her invite while someone removes her.
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select 1 from invites where id = $1 for update")
        .bind(invite_id)
        .execute(&mut *held)
        .await
        .unwrap();
    let inviting = send_in_background(
        &app,
        owner
            .post("/api/v1/invites")
            .json(json!({"email": "ivy@example.com", "displayName": "Ivy"})),
    );
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update invites set revoked_at = now() where id = $1")
        .bind(invite_id)
        .execute(&mut *held)
        .await
        .unwrap();
    sqlx::query("delete from users where id = $1")
        .bind(ivy)
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();

    let (status, answer) = inviting.await.unwrap();
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    let again = invited_id(&app, "ivy@example.com").await;
    assert_ne!(again, ivy);
    assert_eq!(entry(&app, &owner, again).await["displayName"], "Ivy");
}

// Invites carry their sender's authority.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn demoting_someone_ends_the_invites_they_could_no_longer_send(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    let for_admin = invite(&app, &otto, "ada@example.com", json!({"orgRole": "admin"})).await;
    let for_member = invite(&app, &otto, "mo@example.com", json!({})).await;
    let ada = invited_id(&app, "ada@example.com").await;

    let (status, _) = answer(app.send(change_role(&owner, otto.id, "admin")).await).await;
    assert_eq!(status, StatusCode::OK);

    let preview =
        |created: &Value| Call::get(&format!("/api/v1/invites/{}/preview", token_of(created)));
    assert_eq!(
        code(app.send(preview(&for_admin)).await).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    assert_eq!(
        app.send(preview(&for_member)).await.status(),
        StatusCode::OK
    );
    assert_eq!(entry(&app, &owner, ada).await["invite"]["usable"], false);
    assert_eq!(
        app.audited("user.role_changed", otto.id).await,
        [json!({"from": "owner", "to": "admin", "invitesRevoked": 1, "resetLinksRevoked": 0})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_link_from_someone_no_longer_an_owner_makes_nobody_an_admin(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let otto = app.person("Otto Owner", "owner").await;
    let created = invite(&app, &otto, "ada@example.com", json!({"orgRole": "admin"})).await;
    let ada = invited_id(&app, "ada@example.com").await;
    // Demoted some other way than the console, so the invite is still open.
    set_role(&app, otto.id, "member").await;

    let accept = app
        .send(
            Call::post(&format!("/api/v1/invites/{}/accept", token_of(&created))).json(json!({
                "displayName": "Ada", "password": PASSWORD, "client": "mobile",
            })),
        )
        .await;

    assert_eq!(
        code(accept).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    assert_eq!(status_of(&app, ada).await.0, "invited");
    assert_eq!(entry(&app, &owner, ada).await["invite"]["usable"], false);
    // Inviting them again takes over from the link that no longer works.
    let again = invite(&app, &owner, "ada@example.com", json!({"orgRole": "admin"})).await;
    let old: Uuid = created["invite"]["id"].as_str().unwrap().parse().unwrap();
    let new: Uuid = again["invite"]["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        app.audited("invite.created", new).await,
        [json!({"email": "ada@example.com", "orgRole": "admin", "replaces": [old]})]
    );
    assert_eq!(
        app.audited("invite.revoked", old).await[0]["via"],
        "new_link"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invited_people_who_were_mentioned_can_still_be_removed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    invite(&app, &owner, "ivy@example.com", json!({})).await;
    let ivy = invited_id(&app, "ivy@example.com").await;
    let engines = app.group(&owner, "Engines", "open").await;
    let mention = format!("Welcome @[Ivy](user:{ivy})");
    let post = app.write(&owner, &engines, &mention).await;
    let (status, _) = answer(
        app.send(
            owner
                .post(&format!("/api/v1/posts/{}/comments", id_of(&post)))
                .json(json!({"body": mention})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, problem) = answer(app.send(owner.delete(&person_uri(ivy, "/invite"))).await).await;

    assert_eq!(status, StatusCode::NO_CONTENT, "{problem}");
    let left: i64 = sqlx::query_scalar("select count(*) from users where id = $1")
        .bind(ivy)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

// The migration.

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_migration_gives_open_invites_their_invited_people(db: PgPool) {
    let migrator = &beacon_server::db::MIGRATOR;
    let version = migrator
        .iter()
        .find(|migration| migration.description == "people admin")
        .expect("the people admin migration")
        .version;
    migrator.run_to(version - 1, &db).await.unwrap();
    let owner = Uuid::now_v7();
    sqlx::query(
        "insert into users (id, email, display_name, org_role) \
         values ($1, 'owner@example.com', 'Olive', 'owner')",
    )
    .bind(owner)
    .execute(&db)
    .await
    .unwrap();
    for (email, state) in [
        ("open@example.com", "open"),
        ("older@example.com", "older"),
        ("older@example.com", "open"),
        ("expired@example.com", "expired"),
        ("revoked@example.com", "revoked"),
        ("accepted@example.com", "accepted"),
        ("owner@example.com", "open"),
    ] {
        sqlx::query(
            "insert into invites (email, org_role, invited_by, token_hash, created_at, \
                 expires_at, revoked_at, accepted_at) \
             values ($1, 'admin', $2, sha256(gen_random_uuid()::text::bytea), \
                 now() - case when $3 = 'older' then interval '2 days' else interval '1 day' end, \
                 now() + case when $3 = 'expired' then interval '-1 day' else interval '6 days' end, \
                 case when $3 = 'revoked' then now() end, \
                 case when $3 = 'accepted' then now() end)",
        )
        .bind(email)
        .bind(owner)
        .bind(state)
        .execute(&db)
        .await
        .unwrap();
    }

    migrator.run(&db).await.unwrap();

    let invited: Vec<(String, String, String)> = sqlx::query_as(
        "select email::text, org_role, display_name from users where status = 'invited' \
         order by email",
    )
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(
        invited,
        [
            ("older@example.com".into(), "admin".into(), String::new()),
            ("open@example.com".into(), "admin".into(), String::new()),
        ]
    );
    let linked: Vec<(String, bool)> = sqlx::query_as(
        "select i.email::text, i.created_at > now() - interval '36 hours' from invites i \
         join users u on u.id = i.user_id where u.status = 'invited' \
         order by i.email, i.created_at",
    )
    .fetch_all(&db)
    .await
    .unwrap();
    // Every open invite points at its person: both of the older address's.
    assert_eq!(
        linked,
        [
            ("older@example.com".into(), false),
            ("older@example.com".into(), true),
            ("open@example.com".into(), true)
        ]
    );
}

// Performance, by hand: `cargo test -p beacon-server --test people_admin -- --ignored --nocapture`.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "measures query plans on 3,000 sample people; run by hand"]
async fn people_admin_query_plans(db: PgPool) {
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
    // Some history: a few sessions each for 500 people, a tenth of them deactivated.
    sqlx::query(
        "insert into sessions (user_id, token_hash, client, expires_at, last_seen_at) \
         select u.id, sha256((u.id::text || n)::bytea), 'web', now() + interval '1 day', \
                now() - make_interval(mins => n * 7) \
         from (select id from users where is_sample order by id limit 500) u, \
              generate_series(1, 3) n",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query(
        "update users set status = 'deactivated', deactivated_at = now() \
         where id in (select id from users where is_sample order by id desc limit 300)",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query("analyze").execute(&app.db).await.unwrap();

    for query in [
        "?limit=100",
        "?status=deactivated",
        "?role=member&q=an",
        "?q=zz",
    ] {
        let uri = format!("{PEOPLE}{query}");
        app.send(owner.get(&uri)).await;
        let started = Instant::now();
        for _ in 0..20 {
            assert_eq!(app.send(owner.get(&uri)).await.status(), StatusCode::OK);
        }
        println!("{query}: {:?} a request", started.elapsed() / 20);
    }
    let explain = || {
        AssertSqlSafe(format!(
            "explain (analyze, buffers) {}",
            people_admin::LIST_SQL
        ))
    };
    for (label, status, pattern) in [
        ("everyone, 100", None, None),
        ("deactivated", Some("deactivated"), None),
        ("search %an%", None, Some("%an%")),
    ] {
        let plan: Vec<String> = sqlx::query_scalar(explain())
            .bind(status)
            .bind(None::<String>)
            .bind(pattern)
            .bind(None::<String>)
            .bind(None::<Uuid>)
            .bind(101_i64)
            .fetch_all(&app.db)
            .await
            .unwrap();
        println!("\n{label}:\n{}", plan.join("\n"));
    }
}
