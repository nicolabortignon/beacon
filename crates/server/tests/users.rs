//! Profiles and the people directory: `PATCH /users/me`, `GET /users` (with its department and
//! location filters), `GET /users/facets`, `GET /users/{id}`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use std::time::{Duration, Instant};

use beacon_server::{AppState, users};
use common::accounts::{Call, SignedIn, TestApp};
use common::body_json;
use common::groups::{Person, answer};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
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

/// Under four characters, a search matches names as typeahead does: a word of the name starting
/// with the letters, those whose names start with them first, then by name, paged without
/// repeats. Titles, departments and addresses wait for a fourth letter.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn short_searches_match_the_start_of_a_word_in_names(db: PgPool) {
    let app = TestApp::new(db);
    let owner = organisation(&app).await;
    app.create_user("zoe@example.com", "Zoe Adams", "member")
        .await;
    let search = async |q: &str| {
        names(&app, &owner.token, &format!("/api/v1/users?q={q}"))
            .await
            .0
    };

    assert_eq!(search("ad").await, ["Ada Lovelace", "Zoe Adams"]);
    assert_eq!(
        search("A").await,
        ["Ada Lovelace", "Alan Turing", "Zoe Adams"]
    );
    assert_eq!(search("hop").await, ["grace Hopper"]);
    assert_eq!(search("ow").await, ["Olive Owner"]);
    assert_eq!(search("ch").await, Vec::<String>::new(), "deactivated");
    assert_eq!(search("eng").await, Vec::<String>::new(), "a department");
    assert_eq!(search("_").await, Vec::<String>::new(), "_ is literal");
    assert_eq!(search("%25").await, Vec::<String>::new(), "% is literal");
    let mut paged = Vec::new();
    let mut uri = "/api/v1/users?q=a&limit=1".to_owned();
    loop {
        let (page, cursor) = names(&app, &owner.token, &uri).await;
        paged.extend(page);
        match cursor {
            Some(cursor) => uri = format!("/api/v1/users?q=a&limit=1&cursor={cursor}"),
            None => break,
        }
    }
    assert_eq!(paged, ["Ada Lovelace", "Alan Turing", "Zoe Adams"]);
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
        "/api/v1/users?department=Engines&location=London",
        "/api/v1/users/facets",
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

// Directory filters (Canopus slice 2): `GET /users?department=&location=` and `GET /users/facets`.

/// Sets where `id` works, as the profile fields hold it (`None` for no value).
async fn place(app: &TestApp, id: Uuid, department: Option<&str>, location: Option<&str>) {
    sqlx::query("update users set department = $2, location = $3 where id = $1")
        .bind(id)
        .bind(department)
        .bind(location)
        .execute(&app.db)
        .await
        .unwrap();
}

/// The owner (no department or location) plus five colleagues across departments and locations,
/// spelt in different cases, one of them deactivated.
async fn placed_organisation(app: &TestApp) -> SignedIn {
    let owner = app.set_up().await;
    let ada = app
        .create_user("ada@example.com", "Ada Lovelace", "member")
        .await;
    let alan = app
        .create_user("alan@example.com", "Alan Turing", "member")
        .await;
    let grace = app
        .create_user("grace@example.com", "grace Hopper", "admin")
        .await;
    let mary = app
        .create_user("mary@example.com", "Mary Somerville", "member")
        .await;
    let gone = app
        .create_user("charles@example.com", "Charles Babbage", "member")
        .await;
    place(app, ada, Some("Engines"), Some("London")).await;
    place(app, alan, Some("engines"), Some("Manchester")).await;
    place(app, grace, Some("Compilers"), Some("London")).await;
    place(app, mary, Some("Engines"), Some("london")).await;
    place(app, gone, Some("Engines"), Some("London")).await;
    sqlx::query("update users set status = 'deactivated' where id = $1")
        .bind(gone)
        .execute(&app.db)
        .await
        .unwrap();
    owner
}

/// Every name on every page of `uri` (which has no cursor), following the cursors.
async fn all_pages(app: &TestApp, token: &str, uri: &str) -> Vec<String> {
    let mut all = Vec::new();
    let mut next = uri.to_owned();
    loop {
        let (page, cursor) = names(app, token, &next).await;
        all.extend(page);
        match cursor {
            Some(cursor) => next = format!("{uri}&cursor={cursor}"),
            None => return all,
        }
    }
}

async fn facets(app: &TestApp, token: &str, uri: &str) -> Value {
    let response = app.send(Call::get(uri).bearer(token)).await;
    assert_eq!(response.status(), StatusCode::OK, "{uri}");
    body_json(response).await
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_directory_filters_by_department_and_location(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;
    let listed = async |query: &str| {
        names(&app, &owner.token, &format!("/api/v1/users?{query}"))
            .await
            .0
    };

    assert_eq!(
        listed("department=Engines").await,
        ["Ada Lovelace", "Alan Turing", "Mary Somerville"],
        "a department, whatever its case, never a deactivated person"
    );
    assert_eq!(
        listed("department=ENGINES").await,
        listed("department=Engines").await
    );
    assert_eq!(
        listed("location=London").await,
        ["Ada Lovelace", "grace Hopper", "Mary Somerville"]
    );
    assert_eq!(
        listed("department=engines&location=LONDON").await,
        ["Ada Lovelace", "Mary Somerville"],
        "both"
    );
    assert_eq!(
        listed("department=%20Engines%20&location=%20london").await,
        ["Ada Lovelace", "Mary Somerville"],
        "trimmed"
    );
    assert_eq!(
        listed("department=&location=%20%20").await,
        [
            "Ada Lovelace",
            "Alan Turing",
            "grace Hopper",
            "Mary Somerville",
            "Olive Owner"
        ],
        "empty means no filter"
    );
    assert_eq!(listed("department=Engine").await, Vec::<String>::new());
    assert_eq!(
        listed("department=Compilers&location=Manchester").await,
        Vec::<String>::new()
    );
}

/// Letters beyond ASCII ("ZÜRICH" and "Zürich"): the filters and facets match them whatever
/// their case only as far as Postgres's `lower()` does, and that follows the database's
/// `LC_CTYPE`. The official Postgres image's `en_US.utf8`, which Beacon's deployments and these
/// tests run under, folds "Ü" to "ü"; a database made with `LC_CTYPE=C` folds only ASCII
/// letters, and there the two spellings are different values. So the test asks the database
/// which it does, and checks the directory agrees: one place under `en_US.utf8`, two under `C`.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn non_ascii_filters_match_whatever_their_case_as_the_database_folds_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    for (email, name, location) in [
        ("ada@example.com", "Ada Lovelace", "Zürich"),
        ("alan@example.com", "Alan Turing", "Zürich"),
        ("grace@example.com", "Grace Hopper", "ZÜRICH"),
    ] {
        let id = app.create_user(email, name, "member").await;
        place(&app, id, Some("Engines"), Some(location)).await;
    }
    let (ctype, folds): (String, bool) = sqlx::query_as(
        "select datctype::text, lower('ZÜRICH') = lower('Zürich') \
         from pg_database where datname = current_database()",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let listed = async |query: &str| {
        names(&app, &owner.token, &format!("/api/v1/users?{query}"))
            .await
            .0
    };
    let locations =
        async || facets(&app, &owner.token, "/api/v1/users/facets").await["locations"].clone();

    if folds {
        let everyone = ["Ada Lovelace", "Alan Turing", "Grace Hopper"];
        assert_eq!(listed("location=Z%C3%9CRICH").await, everyone, "{ctype}");
        assert_eq!(listed("location=z%C3%BCrich").await, everyone, "{ctype}");
        assert_eq!(
            listed("q=grace&location=Z%C3%BCRICH").await,
            ["Grace Hopper"],
            "{ctype}: with a search"
        );
        assert_eq!(
            locations().await,
            json!([{"value": "Zürich", "count": 3}]),
            "{ctype}: one value, in its most common spelling"
        );
    } else {
        assert_eq!(
            listed("location=Z%C3%9CRICH").await,
            ["Grace Hopper"],
            "{ctype}"
        );
        assert_eq!(
            listed("location=z%C3%BCrich").await,
            ["Ada Lovelace", "Alan Turing"],
            "{ctype}"
        );
        assert_eq!(
            locations().await,
            json!([{"value": "ZÜRICH", "count": 1}, {"value": "Zürich", "count": 2}]),
            "{ctype}: only ASCII letters fold"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filters_combine_with_a_search(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;
    let listed = async |query: &str| {
        let mut names = names(&app, &owner.token, &format!("/api/v1/users?{query}"))
            .await
            .0;
        names.sort();
        names
    };

    assert_eq!(
        listed("q=somerville&location=London").await,
        ["Mary Somerville"]
    );
    assert_eq!(
        listed("q=somerville&location=Manchester").await,
        Vec::<String>::new()
    );
    assert_eq!(
        listed("q=example.com&department=engines").await,
        ["Ada Lovelace", "Alan Turing", "Mary Somerville"]
    );
    assert_eq!(
        listed("q=example.com&department=engines&location=london").await,
        ["Ada Lovelace", "Mary Somerville"]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filtered_lists_page_without_repeats_or_gaps(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;

    for filters in [
        "department=engines",
        "location=london",
        "location=London&q=example.com",
    ] {
        let (whole, end) = names(
            &app,
            &owner.token,
            &format!("/api/v1/users?{filters}&limit=100"),
        )
        .await;
        assert_eq!(end, None);
        assert_eq!(whole.len(), 3, "{filters}: {whole:?}");

        let paged = all_pages(
            &app,
            &owner.token,
            &format!("/api/v1/users?{filters}&limit=1"),
        )
        .await;

        assert_eq!(paged, whole, "{filters}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_cursor_from_another_filter_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;
    let cursor_of = async |query: &str| {
        names(
            &app,
            &owner.token,
            &format!("/api/v1/users?{query}&limit=1"),
        )
        .await
        .1
        .expect("more people")
    };
    let engines = cursor_of("department=Engines").await;
    let everyone = cursor_of("department=").await;
    let searched = cursor_of("q=example.com&department=Engines").await;

    for query in [
        format!("department=Compilers&cursor={engines}"),
        format!("location=Engines&cursor={engines}"),
        format!("department=Engines&location=London&cursor={engines}"),
        format!("cursor={engines}"),
        format!("department=Engines&cursor={everyone}"),
        format!("q=example.com&department=Compilers&cursor={searched}"),
        format!("q=example.com&cursor={searched}"),
    ] {
        let response = app
            .send(Call::get(&format!("/api/v1/users?{query}")).bearer(&owner.token))
            .await;

        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "{query}"
        );
        let problem = body_json(response).await;
        assert_eq!(problem["code"], "validation_failed", "{query}");
        assert_eq!(problem["errors"][0]["field"], "cursor", "{query}");
    }
    // The same filters in another case, or with spaces around them, are the same list.
    let (rest, _) = names(
        &app,
        &owner.token,
        &format!("/api/v1/users?department=%20ENGINES&cursor={engines}"),
    )
    .await;
    assert_eq!(rest, ["Alan Turing", "Mary Somerville"]);
    names(
        &app,
        &owner.token,
        &format!("/api/v1/users?cursor={everyone}"),
    )
    .await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn filters_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;
    let long = "a".repeat(101);

    for path in ["/api/v1/users", "/api/v1/users/facets"] {
        for (query, field) in [
            (format!("department={long}"), "department"),
            (format!("location={long}"), "location"),
            ("department=Eng%07ines".to_owned(), "department"),
            ("location=Lon%0Adon".to_owned(), "location"),
            ("location=a%00b".to_owned(), "location"),
            ("department=a&department=b".to_owned(), "department"),
        ] {
            let uri = format!("{path}?{query}");
            let response = app.send(Call::get(&uri).bearer(&owner.token)).await;

            assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY, "{uri}");
            let problem = body_json(response).await;
            assert_eq!(problem["code"], "validation_failed", "{uri}");
            assert_eq!(problem["errors"][0]["field"], field, "{uri}");
        }
        // 100 characters, the profile fields' own limit, are fine.
        let hundred = "%C3%A9".repeat(100);
        let response = app
            .send(
                Call::get(&format!("{path}?department={hundred}&location={hundred}"))
                    .bearer(&owner.token),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK, "{path}");
    }
    // Both fields wrong: both reported.
    let response = app
        .send(
            Call::get(&format!("/api/v1/users?department={long}&location=a%07"))
                .bearer(&owner.token),
        )
        .await;
    let problem = body_json(response).await;
    let fields: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    assert_eq!(fields, ["department", "location"]);
    assert_eq!(
        problem["errors"][0]["message"],
        "Use at most 100 characters."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn facets_count_active_people_by_department_and_location(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;

    let all = facets(&app, &owner.token, "/api/v1/users/facets").await;

    // Case variants are one value, in its most common spelling; the owner has neither field,
    // and Charles is deactivated.
    assert_eq!(
        all,
        json!({
            "departments": [
                {"value": "Compilers", "count": 1},
                {"value": "Engines", "count": 3},
            ],
            "locations": [
                {"value": "London", "count": 3},
                {"value": "Manchester", "count": 1},
            ],
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn facets_are_cross_filtered(db: PgPool) {
    let app = TestApp::new(db);
    let owner = placed_organisation(&app).await;
    let departments = json!([
        {"value": "Compilers", "count": 1},
        {"value": "Engines", "count": 3},
    ]);
    let locations = json!([
        {"value": "London", "count": 3},
        {"value": "Manchester", "count": 1},
    ]);

    // A location narrows the departments on offer, never the locations.
    assert_eq!(
        facets(&app, &owner.token, "/api/v1/users/facets?location=LONDON").await,
        json!({
            "departments": [
                {"value": "Compilers", "count": 1},
                {"value": "Engines", "count": 2},
            ],
            "locations": locations,
        })
    );
    // And a department the locations. London is spelt "London" once and "london" once among
    // them: a tie goes to the first in code-point order, capitals first.
    assert_eq!(
        facets(
            &app,
            &owner.token,
            "/api/v1/users/facets?department=%20engines"
        )
        .await,
        json!({
            "departments": departments,
            "locations": [
                {"value": "London", "count": 2},
                {"value": "Manchester", "count": 1},
            ],
        })
    );
    // Both: each list under the other's filter, spelt as the people it counts spell it.
    assert_eq!(
        facets(
            &app,
            &owner.token,
            "/api/v1/users/facets?department=Engines&location=Manchester"
        )
        .await,
        json!({
            "departments": [{"value": "engines", "count": 1}],
            "locations": [
                {"value": "London", "count": 2},
                {"value": "Manchester", "count": 1},
            ],
        })
    );
    assert_eq!(
        facets(&app, &owner.token, "/api/v1/users/facets?location=Leeds").await,
        json!({"departments": [], "locations": locations})
    );
    assert_eq!(
        facets(
            &app,
            &owner.token,
            "/api/v1/users/facets?department=&location="
        )
        .await,
        json!({"departments": departments, "locations": locations}),
        "empty means no filter"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn facets_leave_out_empty_values_and_list_in_name_order(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    for (email, department) in [
        ("b1@example.com", Some("beta")),
        ("b2@example.com", Some("Beta")),
        ("b3@example.com", Some("Beta")),
        ("a1@example.com", Some("Alpha")),
        ("z1@example.com", Some("zeta")),
        ("e1@example.com", Some("")),
        ("n1@example.com", None),
    ] {
        let id = app.create_user(email, email, "member").await;
        place(&app, id, department, None).await;
    }
    place(&app, owner.id(), None, Some("")).await;

    let all = facets(&app, &owner.token, "/api/v1/users/facets").await;

    assert_eq!(
        all,
        json!({
            "departments": [
                {"value": "Alpha", "count": 1},
                {"value": "Beta", "count": 3},
                {"value": "zeta", "count": 1},
            ],
            "locations": [],
        })
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn facets_hold_the_500_largest_values(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    // 500 departments of one person each (d000 to d499), and "Zz" of two: the largest 500 are
    // "Zz" and the first 499 of the rest in name order.
    sqlx::query(
        "insert into users (email, display_name, department, location, org_role) \
         select 'p' || i || '@example.com', 'Person ' || i, 'd' || lpad(i::text, 3, '0'), \
                'L' || lpad(i::text, 3, '0'), 'member' \
         from generate_series(0, 499) as i \
         union all \
         select 'zz' || i || '@example.com', 'Zz ' || i, 'Zz', 'Lzz', 'member' \
         from generate_series(1, 2) as i",
    )
    .execute(&app.db)
    .await
    .unwrap();

    let all = facets(&app, &owner.token, "/api/v1/users/facets").await;

    for (list, biggest, dropped) in [("departments", "Zz", "d499"), ("locations", "Lzz", "L499")] {
        let values: Vec<&str> = all[list]
            .as_array()
            .unwrap()
            .iter()
            .map(|facet| facet["value"].as_str().unwrap())
            .collect();
        assert_eq!(values.len(), 500, "{list}");
        assert_eq!(
            values.last(),
            Some(&biggest),
            "{list}: the largest, in name order"
        );
        assert!(!values.contains(&dropped), "{list}");
        assert!(
            values.is_sorted_by_key(|value| value.to_lowercase()),
            "{list}"
        );
    }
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
        let (status, body) = answer(app.send(owner.get(URI)).await).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        match body["state"].as_str() {
            Some("ready") => return,
            Some("adding") => {}
            _ => panic!("sample data didn't add: {body}"),
        }
        assert!(started.elapsed() < Duration::from_secs(300), "still adding");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The plain directory runs statements of its own, without the filters' `$2::text is null or …`,
/// so the generic plan Postgres may switch a pooled connection's prepared statement to (after
/// five runs, when it looks no dearer than the custom ones) still walks `users_directory_idx`.
/// Sharing the filtered statement, its generic plan was a sequential scan of everyone and a sort:
/// about 3 ms rather than 0.1 ms at 3,000 people, and growing with them. `force_generic_plan`
/// shows that plan for the statements as the server prepares them (`int8` limit, `text` name,
/// `uuid` id).
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_plain_directory_walks_its_index_even_as_a_generic_plan(db: PgPool) {
    // 3,000 people over 11 departments and 7 locations: enough that a scan and a sort could look
    // cheaper than the index if the planner thought few people matched.
    sqlx::query(
        "insert into users (email, display_name, department, location, org_role) \
         select 'person' || n || '@example.com', 'Person ' || md5(n::text), \
                'Department ' || n % 11, 'Location ' || n % 7, 'member' \
         from generate_series(1, 3000) n",
    )
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("analyze users").execute(&db).await.unwrap();
    let mut conn = db.acquire().await.unwrap();
    sqlx::raw_sql(AssertSqlSafe(format!(
        "set plan_cache_mode = force_generic_plan; \
         prepare plain(int8) as {}; \
         prepare after(int8, text, uuid) as {}",
        users::DIRECTORY_SQL,
        users::DIRECTORY_AFTER_SQL
    )))
    .execute(&mut *conn)
    .await
    .unwrap();

    for (label, explain) in [
        ("the first page", "explain execute plain(26)"),
        (
            "after a cursor",
            "explain execute after(26, 'person 8', '01a2d571-f4a8-758d-a193-90f4d243b766')",
        ),
    ] {
        let plan: Vec<String> = sqlx::query_scalar(explain)
            .fetch_all(&mut *conn)
            .await
            .unwrap();
        let plan = plan.join("\n");
        assert!(
            plan.contains("Index Scan using users_directory_idx") && !plan.contains("Seq Scan"),
            "{label}, as a generic plan:\n{plan}"
        );
    }
}

/// A search under four characters (B7 of the load test: three letters matched a third of 3,000
/// people by trigram, each scored, 29.7 ms) never touches the trigram index or computes a
/// similarity, as the server runs it (sequential scans off, as for every people search).
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn short_searches_never_score_trigrams(db: PgPool) {
    sqlx::query(
        "insert into users (email, display_name, job_title, org_role) \
         select 'person' || n || '@example.com', 'Person ' || md5(n::text), \
                'Marine ' || n % 13, 'member' \
         from generate_series(1, 3000) n",
    )
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("analyze users").execute(&db).await.unwrap();
    let mut tx = db.begin().await.unwrap();
    sqlx::query(
        "select set_config('pg_trgm.word_similarity_threshold', '0.4', true), \
                set_config('enable_seqscan', 'off', true)",
    )
    .execute(&mut *tx)
    .await
    .unwrap();

    let plan: Vec<String> = sqlx::query_scalar(AssertSqlSafe(format!(
        "explain (verbose, costs off) {}",
        users::SHORT_SEARCH_SQL
    )))
    .bind("mar%")
    .bind("% mar%")
    .bind(26_i64)
    .bind(None::<f32>)
    .bind(None::<String>)
    .bind(None::<Uuid>)
    .bind(None::<String>)
    .bind(None::<String>)
    .fetch_all(&mut *tx)
    .await
    .unwrap();

    let plan = plan.join("\n");
    for trigram in ["users_search_idx", "word_similarity", "<%", "search_text"] {
        assert!(!plan.contains(trigram), "{trigram}:\n{plan}");
    }
}

/// Times the filtered directory and the facets and prints their query plans at 3,000 sample
/// people, for the plan.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "slow: run with --ignored --nocapture to see the query plans"]
async fn directory_filter_query_plans(db: PgPool) {
    let app = TestApp::with_state(AppState::for_tests().with_sample_data(true), db);
    let owner = app.organisation().await;
    add_sample_data(&app, &owner, 3000).await;
    sqlx::query("analyze users").execute(&app.db).await.unwrap();
    // The most common department and location, and the rarest location.
    let common: (String, String) = sqlx::query_as(
        "select (select department from users where status = 'active' and department is not null \
                 group by department order by count(*) desc limit 1), \
                (select location from users where status = 'active' and location is not null \
                 group by location order by count(*) desc limit 1)",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let rare: String = sqlx::query_scalar(
        "select location from users where status = 'active' and location is not null \
         group by location order by count(*), location limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let encode = |value: &str| -> String {
        value
            .bytes()
            .map(|byte| match byte {
                b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => char::from(byte).to_string(),
                _ => format!("%{byte:02X}"),
            })
            .collect()
    };
    let (department, location) = (encode(&common.0), encode(&common.1));

    for (label, uri) in [
        ("directory, unfiltered", "/api/v1/users?limit=25".to_owned()),
        (
            "directory, the largest department",
            format!("/api/v1/users?limit=25&department={department}"),
        ),
        (
            "directory, the rarest location",
            format!("/api/v1/users?limit=25&location={}", encode(&rare)),
        ),
        (
            "directory, department and location",
            format!("/api/v1/users?limit=25&department={department}&location={location}"),
        ),
        (
            "directory, a search in a department",
            format!("/api/v1/users?limit=25&q=an&department={department}"),
        ),
        ("facets, unfiltered", "/api/v1/users/facets".to_owned()),
        (
            "facets, department and location",
            format!("/api/v1/users/facets?department={department}&location={location}"),
        ),
    ] {
        let (status, body) = answer(app.send(owner.get(&uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {body}");
        let started = Instant::now();
        for _ in 0..20 {
            app.send(owner.get(&uri)).await;
        }
        println!("{label}: {:?} a request", started.elapsed() / 20);
    }

    let explain = |sql: &str| AssertSqlSafe(format!("explain (analyze, buffers) {sql}"));
    let rarest: Vec<String> = sqlx::query_scalar(explain(users::FILTERED_DIRECTORY_SQL))
        .bind(26_i64)
        .bind(None::<String>)
        .bind(Some(&rare))
        .fetch_all(&app.db)
        .await
        .unwrap();
    let departments: Vec<String> = sqlx::query_scalar(explain(users::DEPARTMENT_FACETS_SQL))
        .bind(Some(&common.1))
        .fetch_all(&app.db)
        .await
        .unwrap();
    let locations: Vec<String> = sqlx::query_scalar(explain(users::LOCATION_FACETS_SQL))
        .bind(None::<String>)
        .fetch_all(&app.db)
        .await
        .unwrap();
    for (label, plan) in [
        ("directory, the rarest location", rarest),
        ("department facets, in the largest location", departments),
        ("location facets, unfiltered", locations),
    ] {
        println!("\n{label}:\n{}", plan.join("\n"));
    }
}
