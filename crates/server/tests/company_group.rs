//! The company group, "Everyone": setup creates it, accepting an invite joins it, and nobody
//! leaves it, removes anyone from it, closes, archives it or changes its roles.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, PASSWORD, TestApp};
use common::body_json;
use common::groups::{Person, answer, code, group_uri, id_of};
use serde_json::{Value, json};
use sqlx::PgPool;

/// Invites `email` with `role` as `by` and accepts, returning the new person.
async fn invite_and_accept(app: &TestApp, by: &Person, email: &str, role: &str) -> Person {
    let response = app
        .send(
            by.post("/api/v1/invites")
                .json(json!({"email": email, "orgRole": role})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::CREATED);
    let link = body_json(response).await["inviteUrl"]
        .as_str()
        .unwrap()
        .to_owned();
    let token = link.rsplit('/').next().unwrap();
    let response = app
        .send(
            Call::post(&format!("/api/v1/invites/{token}/accept"))
                .json(json!({"displayName": email, "password": PASSWORD, "client": "mobile"})),
        )
        .await;
    assert_eq!(response.status(), StatusCode::CREATED);
    let body = body_json(response).await;
    Person {
        id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        token: body["token"].as_str().unwrap().to_owned(),
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn setup_creates_the_company_group_with_the_owner_as_its_admin(db: PgPool) {
    let app = TestApp::new(db);

    let owner = app.organisation().await;

    let (status, mine) = answer(app.send(owner.get("/api/v1/groups")).await).await;
    assert_eq!(status, StatusCode::OK);
    let company = &mine["items"][0];
    assert_eq!(company["name"], "Everyone");
    assert_eq!(company["isCompany"], true);
    assert_eq!(company["privacy"], "open");
    assert_eq!(company["posting"], "admins");
    assert_eq!(company["viewerRole"], "admin");
    assert_eq!(company["memberCount"], 1);
    let audit = app.audit("group.created").await;
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].actor_user_id, Some(owner.id));
    assert_eq!(audit[0].target_id, Some(id_of(company)));
    assert_eq!(audit[0].details["isCompany"], true);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_an_invite_joins_the_company_group_with_the_matching_role(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;

    let admin = invite_and_accept(&app, &owner, "ann@example.com", "admin").await;
    let member = invite_and_accept(&app, &admin, "meg@example.com", "member").await;

    for (person, role) in [(&admin, "admin"), (&member, "member")] {
        let company = app.company_group(person).await;
        assert_eq!(company["viewerRole"], role);
        assert_eq!(company["memberCount"], 3);
    }
    let company = app.company_group(&member).await;
    assert_eq!(company["viewer"]["canPost"], false, "posting is for admins");
    assert_eq!(company["viewer"]["canLeave"], false);
    assert_eq!(company["viewer"]["canJoin"], false);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn nobody_leaves_the_company_group_or_is_removed_from_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let member = app.person("Meg", "member").await;
    let company = app.company_group(&owner).await;

    let company_group = (StatusCode::CONFLICT, json!("company_group"));
    let leave = member.delete(&group_uri(&company, &format!("/members/{}", member.id)));
    assert_eq!(code(app.send(leave).await).await, company_group);
    let remove = owner.delete(&group_uri(&company, &format!("/members/{}", member.id)));
    assert_eq!(code(app.send(remove).await).await, company_group);
    let owner_leaves = owner.delete(&group_uri(&company, &format!("/members/{}", owner.id)));
    assert_eq!(code(app.send(owner_leaves).await).await, company_group);
    assert_eq!(app.company_group(&owner).await["memberCount"], 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_company_group_stays_open_and_unarchived_with_roles_that_follow_org_roles(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let member = app.person("Meg", "member").await;
    let company = app.company_group(&owner).await;

    let company_group = (StatusCode::CONFLICT, json!("company_group"));
    for privacy in ["closed", "secret"] {
        let close = owner.patch(&group_uri(&company, ""), json!({"privacy": privacy}));
        assert_eq!(
            code(app.send(close).await).await,
            company_group,
            "{privacy}"
        );
    }
    let close_and_garble = owner.patch(
        &group_uri(&company, ""),
        json!({"privacy": "closed", "description": "\u{7}"}),
    );
    assert_eq!(
        code(app.send(close_and_garble).await).await,
        company_group,
        "conflicts come before validation errors"
    );
    for archiver in [&owner, &admin] {
        let archive = archiver.post(&group_uri(&company, "/archive"));
        assert_eq!(code(app.send(archive).await).await, company_group);
    }
    let promote = owner.patch(
        &group_uri(&company, &format!("/members/{}", member.id)),
        json!({"role": "admin"}),
    );
    assert_eq!(code(app.send(promote).await).await, company_group);
    let (_, unchanged) = answer(app.send(owner.get(&group_uri(&company, ""))).await).await;
    assert_eq!(unchanged["privacy"], "open");
    assert_eq!(unchanged["archivedAt"], Value::Null);
    assert_eq!(unchanged["viewer"]["canArchive"], false);
    assert_eq!(unchanged["viewer"]["canChangeRoles"], false);
    let still_member = app.company_group(&member).await;
    assert_eq!(still_member["viewerRole"], "member");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn company_group_admins_change_its_name_description_and_posting(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Ann Admin", "admin").await;
    let member = app.person("Meg", "member").await;
    let company = app.company_group(&owner).await;
    let posting = |to: &str| {
        member
            .post(&group_uri(&company, "/posts"))
            .json(json!({"body": format!("Posting is {to}")}))
    };

    assert_eq!(
        code(app.send(posting("admins")).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, changed) = answer(
        app.send(admin.patch(
            &group_uri(&company, ""),
            json!({
                "name": "Example Ltd", "description": "Everyone at Example.", "posting": "members",
                "privacy": "open",
            }),
        ))
        .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(changed["name"], "Example Ltd");
    assert_eq!(changed["posting"], "members");
    assert_eq!(
        app.send(posting("members")).await.status(),
        StatusCode::CREATED
    );
    assert_eq!(
        code(
            app.send(member.patch(&group_uri(&company, ""), json!({"name": "Mine"})))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}
