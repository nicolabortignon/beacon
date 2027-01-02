//! Groups: `GET`/`POST /groups`, `GET`/`PATCH /groups/{id}`, archiving and unarchiving.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::TestApp;
use common::groups::{Person, answer, code, group_uri, id_of};
use serde_json::{Value, json};
use sqlx::PgPool;

async fn names(app: &TestApp, viewer: &Person, uri: &str) -> (Vec<String>, Option<String>) {
    let (status, body) = answer(app.send(viewer.get(uri)).await).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    let names = body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap().to_owned())
        .collect();
    (names, body["nextCursor"].as_str().map(str::to_owned))
}

fn create(by: &Person, body: Value) -> common::accounts::Call {
    by.post("/api/v1/groups").json(body)
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn creating_a_group_makes_the_creator_its_admin(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    let (status, group) = answer(
        app.send(create(
            &ada,
            json!({"name": "  Engines ", "description": "Difference and analytical.", "privacy": "closed"}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(group["name"], "Engines");
    assert_eq!(group["description"], "Difference and analytical.");
    assert_eq!(group["privacy"], "closed");
    assert_eq!(group["posting"], "members");
    assert_eq!(group["isCompany"], false);
    assert_eq!(group["archivedAt"], Value::Null);
    assert_eq!(group["lastPostAt"], Value::Null);
    assert_eq!(group["memberCount"], 1);
    assert_eq!(group["viewerRole"], "admin");
    assert_eq!(group["viewerCanPost"], true);
    assert_eq!(
        group["viewer"],
        json!({
            "pendingRequest": false, "canPost": true, "canEdit": true, "canArchive": true,
            "canManageMembers": true, "canChangeRoles": true, "canJoin": false,
            "canRequest": false, "canLeave": true, "isRequired": false,
        })
    );
    let (status, seen_by_owner) = answer(app.send(owner.get(&group_uri(&group, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen_by_owner["viewerRole"], Value::Null);
    assert_eq!(
        (
            &seen_by_owner["viewer"]["canJoin"],
            &seen_by_owner["viewer"]["canRequest"]
        ),
        (&json!(true), &json!(false)),
        "org owners join closed groups without asking"
    );
    assert_eq!(seen_by_owner["viewer"]["canEdit"], false);
    assert_eq!(
        seen_by_owner["viewer"]["canArchive"], true,
        "org owners oversee"
    );
    let audit = app.audited("group.created", id_of(&group)).await;
    assert_eq!(
        audit,
        [json!({"name": "Engines", "privacy": "closed", "posting": "members"})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn groups_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    let (status, problem) = answer(
        app.send(create(
            &owner,
            json!({"name": " ", "description": "x".repeat(1001), "privacy": "open"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["code"], "validation_failed");
    let fields: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    assert_eq!(fields, ["name", "description"]);

    for body in [
        json!({"name": "x".repeat(81), "privacy": "open"}),
        json!({"name": "Spoof\u{202E}", "privacy": "open"}),
        json!({"name": "Engines", "privacy": "hidden"}),
        json!({"name": "Engines"}),
        json!({"name": "Engines", "privacy": "open", "isCompany": true}),
    ] {
        let (status, code) = code(app.send(create(&owner, body.clone())).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed")),
            "{body}"
        );
    }
    let (status, _) = code(
        app.send(create(
            &owner,
            json!({"name": "x".repeat(80), "privacy": "secret", "posting": "admins"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn my_groups_list_the_company_group_first_then_by_latest_post(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let quiet = app.group(&ada, "B quiet", "open").await;
    let busy = app.group(&ada, "Z busy", "secret").await;
    let earlier = app.group(&ada, "Y earlier", "closed").await;
    let _also_quiet = app.group(&ada, "A also quiet", "open").await;
    let _not_mine = app.group(&owner, "Not mine", "open").await;
    app.write(&ada, &earlier, "First").await;
    app.write(&ada, &busy, "Second").await;
    app.send(ada.post(&group_uri(&quiet, "/archive"))).await;

    let (mine, next) = names(&app, &ada, "/api/v1/groups?scope=mine").await;

    assert_eq!(
        mine,
        ["Everyone", "Z busy", "Y earlier", "A also quiet", "B quiet"]
    );
    assert_eq!(next, None);
    let (default_scope, _) = names(&app, &ada, "/api/v1/groups").await;
    assert_eq!(default_scope, mine);
    let (status, list) = answer(app.send(ada.get("/api/v1/groups")).await).await;
    assert_eq!(status, StatusCode::OK);
    let busy_summary = &list["items"][1];
    assert_eq!(busy_summary["viewerRole"], "admin");
    assert_eq!(busy_summary["viewerCanPost"], true);
    assert_eq!(
        list["items"][0]["viewerCanPost"], false,
        "the company group's posting is for admins"
    );
    assert_eq!(list["items"][4]["viewerCanPost"], false, "archived");
    assert_eq!(busy_summary["memberCount"], 1);
    assert!(busy_summary["lastPostAt"].is_string());
    assert!(
        busy_summary.get("viewer").is_none(),
        "summaries leave out the viewer"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn discover_lists_open_and_closed_groups_i_am_not_in_by_name(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    app.group(&owner, "engines", "open").await;
    app.group(&owner, "Compilers", "closed").await;
    app.group(&owner, "Secret plans", "secret").await;
    let archived = app.group(&owner, "Archive", "open").await;
    app.send(owner.post(&group_uri(&archived, "/archive")))
        .await;
    app.group(&ada, "Ada's own", "open").await;

    let (names, next) = names(&app, &ada, "/api/v1/groups?scope=discover").await;

    assert_eq!(names, ["Compilers", "engines"]);
    assert_eq!(next, None);
    let (_, discover) = answer(app.send(ada.get("/api/v1/groups?scope=discover")).await).await;
    assert_eq!(discover["items"][0]["viewerCanPost"], false, "not a member");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn discover_searches_names_forgiving_typos(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    for name in ["Engineering", "Marketing", "Sales engineering", "100% fun"] {
        app.group(&owner, name, "open").await;
    }

    let search = |q: &str| format!("/api/v1/groups?scope=discover&q={q}");

    assert_eq!(
        names(&app, &ada, &search("engin")).await.0,
        ["Engineering", "Sales engineering"]
    );
    assert_eq!(
        names(&app, &ada, &search("Enginering")).await.0[0],
        "Engineering"
    );
    assert_eq!(names(&app, &ada, &search("100%25")).await.0, ["100% fun"]);
    assert!(names(&app, &ada, &search("xyzzy")).await.0.is_empty());
    let (status, code) = code(app.send(ada.get(&search(&"x".repeat(101)))).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn discover_pages_with_a_cursor(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    for name in ["d", "B", "a", "C", "e"] {
        app.group(&owner, name, "open").await;
    }

    let (first, cursor) = names(&app, &ada, "/api/v1/groups?scope=discover&limit=2").await;
    let cursor = cursor.expect("more pages");
    let (second, cursor) = names(
        &app,
        &ada,
        &format!("/api/v1/groups?scope=discover&limit=2&cursor={cursor}"),
    )
    .await;
    let (third, last) = names(
        &app,
        &ada,
        &format!(
            "/api/v1/groups?scope=discover&limit=2&cursor={}",
            cursor.unwrap()
        ),
    )
    .await;

    assert_eq!([first, second, third].concat(), ["a", "B", "C", "d", "e"]);
    assert_eq!(last, None);
    for query in ["limit=0", "limit=51", "cursor=nonsense", "scope=everything"] {
        let (status, problem) = answer(
            app.send(ada.get(&format!("/api/v1/groups?scope=discover&{query}")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{query}");
        let field = query.split('=').next().unwrap();
        assert_eq!(problem["errors"][0]["field"], field, "{query}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_admins_change_settings_and_changes_are_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let moderator = app.person("Mo", "member").await;
    app.make_member(&group, &moderator, "moderator").await;

    let (status, changed) = answer(
        app.send(ada.patch(
            &group_uri(&group, ""),
            json!({"name": "Analytical engines", "description": "Gears.", "posting": "admins"}),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(changed["name"], "Analytical engines");
    assert_eq!(changed["description"], "Gears.");
    assert_eq!(changed["posting"], "admins");
    assert_eq!(changed["privacy"], "open");
    let (status, cleared) = answer(
        app.send(ada.patch(
            &group_uri(&group, ""),
            json!({"description": null, "name": "Analytical engines"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cleared["description"], "");
    app.send(ada.patch(&group_uri(&group, ""), json!({"posting": "admins"})))
        .await;
    assert_eq!(
        app.audited("group.updated", id_of(&group)).await,
        [
            json!({"fields": ["name", "description", "posting"]}),
            json!({"fields": ["description"]}),
        ]
    );
    for not_admin in [&moderator, &owner] {
        let (status, code) = code(
            app.send(not_admin.patch(&group_uri(&group, ""), json!({"name": "Mine"})))
                .await,
        )
        .await;
        assert_eq!((status, code), (StatusCode::FORBIDDEN, json!("forbidden")));
    }
    let (status, problem) = answer(
        app.send(ada.patch(&group_uri(&group, ""), json!({"name": "", "privacy": null})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "privacy");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn groups_become_less_private_only_while_they_have_no_posts(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "secret").await;
    let privacy = |to: &str| ada.patch(&group_uri(&group, ""), json!({"privacy": to}));

    let (status, widened) = answer(app.send(privacy("closed")).await).await;
    assert_eq!(
        (status, widened["privacy"].clone()),
        (StatusCode::OK, json!("closed"))
    );
    let post = app.write(&ada, &group, "For members only").await;

    assert_eq!(
        code(app.send(privacy("open")).await).await,
        (StatusCode::CONFLICT, json!("privacy_widening"))
    );
    let (status, narrowed) = answer(app.send(privacy("secret")).await).await;
    assert_eq!(
        (status, narrowed["privacy"].clone()),
        (StatusCode::OK, json!("secret"))
    );
    assert_eq!(
        code(app.send(privacy("closed")).await).await,
        (StatusCode::CONFLICT, json!("privacy_widening"))
    );
    // Conflicts come before validation errors.
    let both = ada.patch(
        &group_uri(&group, ""),
        json!({"privacy": "closed", "name": ""}),
    );
    assert_eq!(
        code(app.send(both).await).await,
        (StatusCode::CONFLICT, json!("privacy_widening"))
    );
    // Deleted posts are gone for everyone, so they don't hold the group back.
    app.send(ada.delete(&format!("/api/v1/posts/{}", id_of(&post))))
        .await;
    assert_eq!(
        code(app.send(privacy("open")).await).await.0,
        StatusCode::OK
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn archiving_freezes_posting_and_joining_until_unarchived(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let post = app.write(&grace, &group, "Before the archive").await;

    assert_eq!(
        code(app.send(grace.post(&group_uri(&group, "/archive"))).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, archived) = answer(app.send(ada.post(&group_uri(&group, "/archive"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert!(archived["archivedAt"].is_string());
    assert_eq!(archived["viewer"]["canPost"], false);
    assert_eq!(archived["viewer"]["canArchive"], true, "they can unarchive");
    let (status, again) = answer(app.send(ada.post(&group_uri(&group, "/archive"))).await).await;
    assert_eq!(
        (status, &again["archivedAt"]),
        (StatusCode::OK, &archived["archivedAt"])
    );

    let archived_conflict = (StatusCode::CONFLICT, json!("group_archived"));
    let posting = grace
        .post(&group_uri(&group, "/posts"))
        .json(json!({"body": "Hello?"}));
    assert_eq!(code(app.send(posting).await).await, archived_conflict);
    let editing = grace.patch(
        &format!("/api/v1/posts/{}", id_of(&post)),
        json!({"body": "Edited"}),
    );
    assert_eq!(code(app.send(editing).await).await, archived_conflict);
    assert_eq!(
        code(app.send(alan.post(&group_uri(&group, "/join"))).await).await,
        archived_conflict
    );
    let (status, read) = answer(
        app.send(alan.get(&format!("/api/v1/posts/{}", id_of(&post))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "archived groups can still be read");
    assert_eq!(read["body"], "Before the archive");

    let (status, unarchived) =
        answer(app.send(ada.post(&group_uri(&group, "/unarchive"))).await).await;
    assert_eq!(
        (status, &unarchived["archivedAt"]),
        (StatusCode::OK, &Value::Null)
    );
    assert_eq!(
        app.send(alan.post(&group_uri(&group, "/join")))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(app.audited("group.archived", id_of(&group)).await.len(), 1);
    assert_eq!(
        app.audited("group.unarchived", id_of(&group)).await.len(),
        1
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_owners_and_admins_archive_any_group_secret_ones_included(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let closed = app.group(&ada, "Closed", "closed").await;
    let secret = app.group(&ada, "Secret", "secret").await;

    for (overseer, uri) in [
        (&admin, "/archive"),
        (&owner, "/unarchive"),
        (&owner, "/archive"),
    ] {
        let response = app.send(overseer.post(&group_uri(&closed, uri))).await;
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
    }
    assert_eq!(
        code(app.send(bo.post(&group_uri(&secret, "/archive"))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "secret groups stay hidden from plain members outside"
    );
    for (overseer, uri) in [(&admin, "/archive"), (&owner, "/unarchive")] {
        let response = app.send(overseer.post(&group_uri(&secret, uri))).await;
        assert_eq!(response.status(), StatusCode::OK, "secret {uri}");
    }
    let entries = app.audit("group.archived").await;
    let actors: Vec<_> = entries.iter().map(|entry| entry.actor_user_id).collect();
    assert_eq!(actors, [Some(admin.id), Some(owner.id), Some(admin.id)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_groups_are_not_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    for uri in [
        "/api/v1/groups/not-a-uuid",
        "/api/v1/groups/0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b",
    ] {
        assert_eq!(
            code(app.send(owner.get(uri)).await).await,
            (StatusCode::NOT_FOUND, json!("not_found")),
            "{uri}"
        );
    }
    let (status, _) = code(
        app.send(common::accounts::Call::get("/api/v1/groups"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}
