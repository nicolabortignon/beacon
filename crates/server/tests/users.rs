//! Profiles and the people directory: `PATCH /users/me`, `GET /users`, `GET /users/{id}`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::accounts::{Call, SignedIn, TestApp};
use common::body_json;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

async fn set_profile(app: &TestApp, id: Uuid, title: &str, department: &str) {
    sqlx::query("update users set job_title = $2, department = $3 where id = $1")
        .bind(id)
        .bind(title)
        .bind(department)
        .execute(&app.db)
        .await
        .unwrap();
}

/// The owner plus four colleagues (one deactivated), with titles and departments.
async fn organisation(app: &TestApp) -> SignedIn {
    let owner = app.set_up().await;
    let ada = app
        .create_user("ada@example.com", "Ada Lovelace", "member")
        .await;
    let grace = app
        .create_user("grace@example.com", "grace Hopper", "admin")
        .await;
    let alan = app
        .create_user("alan@example.com", "Alan Turing", "member")
        .await;
    let gone = app
        .create_user("charles@example.com", "Charles Babbage", "member")
        .await;
    set_profile(app, ada, "Analyst", "Engines").await;
    set_profile(app, grace, "Rear Admiral", "Compilers").await;
    set_profile(app, alan, "Engineer", "Codebreaking").await;
    sqlx::query("update users set status = 'deactivated' where id = $1")
        .bind(gone)
        .execute(&app.db)
        .await
        .unwrap();
    owner
}

async fn names(app: &TestApp, token: &str, uri: &str) -> (Vec<String>, Option<String>) {
    let response = app.send(Call::get(uri).bearer(token)).await;
    assert_eq!(response.status(), StatusCode::OK, "{uri}");
    let body = body_json(response).await;
    let names = body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["displayName"].as_str().unwrap().to_owned())
        .collect();
    (names, body["nextCursor"].as_str().map(str::to_owned))
}

fn patch(token: &str, body: Value) -> Call {
    Call::patch("/api/v1/users/me").bearer(token).json(body)
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_edit_their_own_profile(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    let response = app
        .send(patch(
            &owner.token,
            json!({
                "displayName": "  Olive O. Owner ",
                "jobTitle": "Founder",
                "department": "Leadership",
                "location": "London",
                "pronouns": "she/her",
                "bio": "Runs the place.\r\nLikes tea.",
                "timeZone": "Europe/London",
            }),
        ))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    let user = body_json(response).await;
    assert_eq!(user["displayName"], "Olive O. Owner");
    assert_eq!(user["jobTitle"], "Founder");
    assert_eq!(user["department"], "Leadership");
    assert_eq!(user["location"], "London");
    assert_eq!(user["pronouns"], "she/her");
    assert_eq!(user["bio"], "Runs the place.\nLikes tea.");
    assert_eq!(user["timeZone"], "Europe/London");
    let session = body_json(
        app.send(Call::get("/api/v1/auth/session").bearer(&owner.token))
            .await,
    )
    .await;
    assert_eq!(session["user"], user);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn profile_changes_are_audited_by_field_name_only(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    app.send(patch(
        &owner.token,
        json!({"jobTitle": "Founder", "bio": "Private thoughts"}),
    ))
    .await;
    app.send(patch(&owner.token, json!({"jobTitle": "Founder"})))
        .await;

    let entries = app.audit("user.updated").await;
    assert_eq!(entries.len(), 1, "an unchanged value isn't a change");
    assert_eq!(entries[0].actor_user_id, Some(owner.id()));
    assert_eq!(entries[0].target_type, "user");
    assert_eq!(entries[0].target_id, Some(owner.id()));
    assert_eq!(entries[0].details, json!({"fields": ["jobTitle", "bio"]}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn null_or_empty_clears_a_field_and_missing_fields_stay(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.send(patch(
        &owner.token,
        json!({"jobTitle": "Founder", "department": "Leadership", "location": "Leeds"}),
    ))
    .await;

    let response = app
        .send(patch(
            &owner.token,
            json!({"jobTitle": null, "department": "  "}),
        ))
        .await;

    let user = body_json(response).await;
    assert_eq!(user["jobTitle"], Value::Null);
    assert_eq!(user["department"], Value::Null);
    assert_eq!(user["location"], "Leeds");
    assert_eq!(user["displayName"], "Olive Owner");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn profile_updates_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let cases = [
        (json!({"displayName": ""}), "displayName"),
        (json!({"displayName": null}), "displayName"),
        (json!({"displayName": "Olive\u{202E}renwO"}), "displayName"),
        (json!({"jobTitle": "x".repeat(101)}), "jobTitle"),
        (json!({"location": "two\nlines"}), "location"),
        (json!({"pronouns": "x".repeat(41)}), "pronouns"),
        (json!({"bio": "x".repeat(1001)}), "bio"),
        (json!({"timeZone": "Mars/Olympus_Mons"}), "timeZone"),
        (json!({"timeZone": "Europe/London; select"}), "timeZone"),
        (json!({"orgRole": "owner"}), "orgRole"),
        (json!({"email": "new@example.com"}), "email"),
    ];

    for (body, field) in cases {
        let response = app.send(patch(&owner.token, body.clone())).await;

        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}"
        );
        let problem = body_json(response).await;
        assert_eq!(problem["code"], "validation_failed", "{body}");
        assert_eq!(problem["errors"][0]["field"], field, "{body}");
    }
    let unchanged = body_json(
        app.send(Call::get("/api/v1/auth/session").bearer(&owner.token))
            .await,
    )
    .await;
    assert_eq!(unchanged["user"], owner.user);
    assert!(app.audit("user.updated").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn profile_updates_by_cookie_need_the_web_client_header(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let cookie = app.sign_in_web("owner@example.com").await;
    let body = json!({"jobTitle": "Founder"});

    let forged = app
        .send(
            Call::patch("/api/v1/users/me")
                .raw_cookie(&cookie)
                .json(body.clone()),
        )
        .await;
    let from_app = app
        .send(Call::patch("/api/v1/users/me").cookie(&cookie).json(body))
        .await;

    assert_eq!(forged.status(), StatusCode::FORBIDDEN);
    assert_eq!(from_app.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_directory_lists_active_people_by_name(db: PgPool) {
    let app = TestApp::new(db);
    let owner = organisation(&app).await;

    let response = app
        .send(Call::get("/api/v1/users").bearer(&owner.token))
        .await;

    let body = body_json(response).await;
    assert_eq!(body["nextCursor"], Value::Null);
    let items = body["items"].as_array().unwrap();
    let names: Vec<&str> = items
        .iter()
        .map(|item| item["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        ["Ada Lovelace", "Alan Turing", "grace Hopper", "Olive Owner"]
    );
    assert_eq!(
        items[0],
        json!({
            "id": items[0]["id"], "displayName": "Ada Lovelace", "jobTitle": "Analyst",
            "department": "Engines", "photo": null,
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_directory_pages_with_a_cursor(db: PgPool) {
    let app = TestApp::new(db);
    let owner = organisation(&app).await;

    let (first, cursor) = names(&app, &owner.token, "/api/v1/users?limit=3").await;
    let cursor = cursor.expect("more people");
    let (second, end) = names(
        &app,
        &owner.token,
        &format!("/api/v1/users?limit=3&cursor={cursor}"),
    )
    .await;

    assert_eq!(first, ["Ada Lovelace", "Alan Turing", "grace Hopper"]);
    assert_eq!(second, ["Olive Owner"]);
    assert_eq!(end, None);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn searching_matches_names_emails_titles_and_departments(db: PgPool) {
    let app = TestApp::new(db);
    let owner = organisation(&app).await;
    let search = async |q: &str| {
        names(&app, &owner.token, &format!("/api/v1/users?q={q}"))
            .await
            .0
    };
    let best = async |q: &str| search(q).await.first().cloned();

    // Fuzzy matching may add near misses ("engines" for "engineer"), after the best match.
    assert_eq!(best("love").await.as_deref(), Some("Ada Lovelace"), "name");
    assert_eq!(
        best("engineer").await.as_deref(),
        Some("Alan Turing"),
        "job title"
    );
    assert_eq!(
        best("compilers").await.as_deref(),
        Some("grace Hopper"),
        "department"
    );
    assert_eq!(
        best("lovelase").await.as_deref(),
        Some("Ada Lovelace"),
        "a typo"
    );
    // Everyone shares the domain, so email addresses match exactly.
    assert_eq!(search("GRACE%40example").await, ["grace Hopper"], "email");
    assert_eq!(search("babbage").await, Vec::<String>::new(), "deactivated");
    assert_eq!(search("%25").await, Vec::<String>::new(), "% is literal");
    assert_eq!(search("zzzzqqq").await, Vec::<String>::new(), "no match");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn search_results_page_without_repeats(db: PgPool) {
    let app = TestApp::new(db);
    let owner = organisation(&app).await;
    let (all, _) = names(&app, &owner.token, "/api/v1/users?q=example.com&limit=100").await;
    assert_eq!(all.len(), 4, "{all:?}");

    let mut paged = Vec::new();
    let mut uri = "/api/v1/users?q=example.com&limit=1".to_owned();
    loop {
        let (page, cursor) = names(&app, &owner.token, &uri).await;
        paged.extend(page);
        match cursor {
            Some(cursor) => uri = format!("/api/v1/users?q=example.com&limit=1&cursor={cursor}"),
            None => break,
        }
    }

    assert_eq!(paged, all);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn directory_parameters_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = organisation(&app).await;
    let (_, list_cursor) = names(&app, &owner.token, "/api/v1/users?limit=1").await;
    let list_cursor = list_cursor.unwrap();
    let long_query = "a".repeat(101);
    // Made by hand: the fields of a directory cursor (a search's has a score), base64url JSON.
    // Names can't hold control characters, and a NUL can't even reach Postgres.
    let cursor = |name: &str, score: Option<f32>| {
        URL_SAFE_NO_PAD.encode(json!({"v": 1, "s": score, "n": name, "i": Uuid::nil()}).to_string())
    };

    let cases = [
        ("/api/v1/users?limit=0".to_owned(), "limit"),
        ("/api/v1/users?limit=101".to_owned(), "limit"),
        ("/api/v1/users?limit=ten".to_owned(), "limit"),
        ("/api/v1/users?cursor=bm90IGEgY3Vyc29y".to_owned(), "cursor"),
        (
            format!("/api/v1/users?q=ada&cursor={list_cursor}"),
            "cursor",
        ),
        (
            format!("/api/v1/users?cursor={}", cursor("nul\u{0}byte", None)),
            "cursor",
        ),
        (
            format!(
                "/api/v1/users?q=ada&cursor={}",
                cursor("nul\u{0}byte", Some(0.5))
            ),
            "cursor",
        ),
        (
            format!("/api/v1/users?cursor={}", cursor("bell\u{7}", None)),
            "cursor",
        ),
        (
            format!("/api/v1/users?cursor={}", cursor(&"a".repeat(201), None)),
            "cursor",
        ),
        (format!("/api/v1/users?q={long_query}"), "q"),
        ("/api/v1/users?q=ada&q=alan".to_owned(), "q"),
    ];
    // Well-formed, the same cursors work.
    names(
        &app,
        &owner.token,
        &format!("/api/v1/users?cursor={}", cursor("ada lovelace", None)),
    )
    .await;
    names(
        &app,
        &owner.token,
        &format!(
            "/api/v1/users?q=ada&cursor={}",
            cursor(&"a".repeat(200), Some(0.5))
        ),
    )
    .await;
    names(&app, &owner.token, "/api/v1/users?q=a%00b").await;
    for (uri, field) in cases {
        let response = app.send(Call::get(&uri).bearer(&owner.token)).await;

        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY, "{uri}");
        let problem = body_json(response).await;
        assert_eq!(problem["code"], "validation_failed", "{uri}");
        assert_eq!(problem["errors"][0]["field"], field, "{uri}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_directory_needs_a_session(db: PgPool) {
    let app = TestApp::new(db);
    organisation(&app).await;

    for uri in [
        "/api/v1/users",
        "/api/v1/users/00000000-0000-7000-8000-000000000000",
    ] {
        let response = app.send(Call::get(uri)).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{uri}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn profiles_show_the_reporting_line(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let ada = app
        .create_user("ada@example.com", "Ada Lovelace", "member")
        .await;
    let zed = app
        .create_user("zed@example.com", "Zed Report", "member")
        .await;
    let bea = app
        .create_user("bea@example.com", "bea Report", "member")
        .await;
    let gone = app
        .create_user("gone@example.com", "Gone Report", "member")
        .await;
    sqlx::query("update users set manager_id = $1 where id = any($2)")
        .bind(ada)
        .bind(vec![zed, bea, gone])
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update users set manager_id = $1 where id = $2")
        .bind(owner.id())
        .bind(ada)
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update users set status = 'deactivated' where id = $1")
        .bind(gone)
        .execute(&app.db)
        .await
        .unwrap();

    let response = app
        .send(Call::get(&format!("/api/v1/users/{ada}")).bearer(&owner.token))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    let profile = body_json(response).await;
    assert_eq!(profile["displayName"], "Ada Lovelace");
    assert_eq!(profile["email"], "ada@example.com");
    assert_eq!(profile["manager"]["id"], owner.id().to_string());
    assert_eq!(profile["manager"]["displayName"], "Olive Owner");
    let reports: Vec<&str> = profile["reports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|report| report["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(reports, ["bea Report", "Zed Report"]);

    let owners = body_json(
        app.send(Call::get(&format!("/api/v1/users/{}", owner.id())).bearer(&owner.token))
            .await,
    )
    .await;
    assert_eq!(owners["manager"], Value::Null);
    assert_eq!(owners["reports"].as_array().unwrap().len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_profiles_are_not_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let unknown = Uuid::now_v7();

    for id in [unknown.to_string(), "not-an-id".to_owned()] {
        let response = app
            .send(Call::get(&format!("/api/v1/users/{id}")).bearer(&owner.token))
            .await;

        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{id}");
        assert_eq!(body_json(response).await["code"], "not_found", "{id}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn personal_data_is_never_cached(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    let directory = app
        .send(Call::get("/api/v1/users").bearer(&owner.token))
        .await;
    let health = app.send(Call::get("/api/health")).await;

    assert_eq!(
        directory.headers()[axum::http::header::CACHE_CONTROL],
        "no-store"
    );
    assert_eq!(
        health.headers().get(axum::http::header::CACHE_CONTROL),
        None,
        "probes are unchanged"
    );
}
