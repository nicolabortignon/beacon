//! Invites: `POST`/`GET /invites`, `DELETE /invites/{id}`, `GET /invites/{token}/preview` and
//! `POST /invites/{token}/accept`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use axum::http::{StatusCode, header};
use beacon_server::AppState;
use common::accounts::{Call, PASSWORD, SignedIn, TestApp, session_cookie};
use common::{body_json, record_logs};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

fn invite(token: &str, email: &str, role: Option<&str>) -> Call {
    let mut body = json!({"email": email});
    if let Some(role) = role {
        body["orgRole"] = json!(role);
    }
    Call::post("/api/v1/invites").bearer(token).json(body)
}

fn accept_call(token: &str, client: &str) -> Call {
    Call::post(&format!("/api/v1/invites/{token}/accept"))
        .json(json!({"displayName": "Grace Hopper", "password": PASSWORD, "client": client}))
}

/// Invites `email` as a member, returning the invite and the token from its link.
async fn invited(app: &TestApp, by: &SignedIn, email: &str) -> (Value, String) {
    let response = app.send(invite(&by.token, email, None)).await;
    assert_eq!(response.status(), StatusCode::CREATED, "inviting {email}");
    let body = body_json(response).await;
    let token = body["inviteUrl"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap()
        .to_owned();
    (body["invite"].clone(), token)
}

async fn code(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    (status, body_json(response).await["code"].clone())
}

async fn expire(app: &TestApp, invite_id: &Value) {
    sqlx::query("update invites set expires_at = now() - interval '1 minute' where id = $1::uuid")
        .bind(invite_id.as_str().unwrap())
        .execute(&app.db)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_invite_by_link(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    let response = app
        .send(invite(&owner.token, "Grace@Example.com", None))
        .await;

    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let body = body_json(response).await;
    let url = body["inviteUrl"].as_str().unwrap();
    let token = url
        .strip_prefix("http://beacon.test/invite/")
        .expect("a link to this server");
    assert_eq!(token.len(), 43, "{url}");
    let invite = &body["invite"];
    assert_eq!(invite["email"], "Grace@Example.com");
    assert_eq!(invite["orgRole"], "member");
    assert_eq!(invite["invitedBy"]["id"], owner.id().to_string());
    assert_eq!(invite["invitedBy"]["displayName"], "Olive Owner");
    let expires = OffsetDateTime::parse(invite["expiresAt"].as_str().unwrap(), &Rfc3339).unwrap()
        - OffsetDateTime::parse(invite["createdAt"].as_str().unwrap(), &Rfc3339).unwrap();
    assert_eq!(expires.whole_days(), 7);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invite_links_use_the_public_url_or_the_browsers_origin(db: PgPool) {
    let configured = TestApp::with_state(
        AppState::for_tests().with_public_url(Some("https://beacon.example.com".parse().unwrap())),
        db.clone(),
    );
    let owner = configured.set_up().await;
    let plain = TestApp::new(db);
    let cookie = plain.sign_in_web("owner@example.com").await;

    let public = body_json(
        configured
            .send(invite(&owner.token, "a@example.com", None))
            .await,
    )
    .await;
    let from_browser = body_json(
        plain
            .send(
                Call::post("/api/v1/invites")
                    .cookie(&cookie)
                    .header(header::ORIGIN, "https://beacon.test")
                    .json(json!({"email": "b@example.com"})),
            )
            .await,
    )
    .await;

    assert!(
        public["inviteUrl"]
            .as_str()
            .unwrap()
            .starts_with("https://beacon.example.com/invite/"),
        "{public}"
    );
    assert!(
        from_browser["inviteUrl"]
            .as_str()
            .unwrap()
            .starts_with("https://beacon.test/invite/"),
        "{from_browser}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_owners_invite_admins(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("admin@example.com", "Ann Admin", "admin")
        .await;
    app.create_user("member@example.com", "Mo Member", "member")
        .await;
    let admin = app.sign_in("admin@example.com").await;
    let member = app.sign_in("member@example.com").await;

    let owner_invites_admin = app
        .send(invite(&owner.token, "a1@example.com", Some("admin")))
        .await;
    let admin_invites_member = app
        .send(invite(&admin.token, "m1@example.com", Some("member")))
        .await;
    let admin_invites_admin = app
        .send(invite(&admin.token, "a2@example.com", Some("admin")))
        .await;
    let member_invites = app
        .send(invite(&member.token, "m2@example.com", None))
        .await;

    assert_eq!(owner_invites_admin.status(), StatusCode::CREATED);
    assert_eq!(
        body_json(owner_invites_admin).await["invite"]["orgRole"],
        "admin"
    );
    assert_eq!(admin_invites_member.status(), StatusCode::CREATED);
    assert_eq!(
        code(admin_invites_admin).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(member_invites).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let invites: i64 = sqlx::query_scalar("select count(*) from invites")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(invites, 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn emails_with_an_account_or_a_pending_invite_are_taken(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let gone = app.create_user("gone@example.com", "Gone", "member").await;
    sqlx::query("update users set status = 'deactivated' where id = $1")
        .bind(gone)
        .execute(&app.db)
        .await
        .unwrap();
    invited(&app, &owner, "grace@example.com").await;

    for email in ["OWNER@example.com", "grace@EXAMPLE.com", "gone@example.com"] {
        let response = app.send(invite(&owner.token, email, None)).await;
        assert_eq!(
            code(response).await,
            (StatusCode::CONFLICT, json!("email_taken")),
            "{email}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn revoked_and_expired_invites_free_the_email(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (revoked, _) = invited(&app, &owner, "a@example.com").await;
    let (expired, _) = invited(&app, &owner, "b@example.com").await;
    let revoke = Call::delete(&format!(
        "/api/v1/invites/{}",
        revoked["id"].as_str().unwrap()
    ));
    app.send(revoke.bearer(&owner.token)).await;
    expire(&app, &expired["id"]).await;

    for email in ["a@example.com", "b@example.com"] {
        let response = app.send(invite(&owner.token, email, None)).await;
        assert_eq!(response.status(), StatusCode::CREATED, "{email}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invites_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    let bad_email = app.send(invite(&owner.token, "not-an-email", None)).await;
    let owner_role = app
        .send(invite(&owner.token, "x@example.com", Some("owner")))
        .await;

    let bad_email = body_json(bad_email).await;
    assert_eq!(bad_email["code"], "validation_failed");
    assert_eq!(bad_email["errors"][0]["field"], "email");
    let owner_role = body_json(owner_role).await;
    assert_eq!(owner_role["code"], "validation_failed");
    assert_eq!(owner_role["errors"][0]["field"], "orgRole");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_misspelt_field_is_rejected_rather_than_ignored(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;

    let response = app
        .send(
            Call::post("/api/v1/invites")
                .bearer(&owner.token)
                .json(json!({"email": "grace@example.com", "role": "admin"})),
        )
        .await;

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let problem = body_json(response).await;
    assert_eq!(problem["code"], "validation_failed");
    assert_eq!(problem["errors"][0]["field"], "role");
    let invites: i64 = sqlx::query_scalar("select count(*) from invites")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(invites, 0, "no member invite was made by mistake");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn pending_invites_are_listed_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("member@example.com", "Mo Member", "member")
        .await;
    let member = app.sign_in("member@example.com").await;
    invited(&app, &owner, "first@example.com").await;
    let (_, used) = invited(&app, &owner, "used@example.com").await;
    let (revoked, _) = invited(&app, &owner, "revoked@example.com").await;
    let (expired, _) = invited(&app, &owner, "expired@example.com").await;
    invited(&app, &owner, "last@example.com").await;
    app.send(accept_call(&used, "mobile")).await;
    app.send(
        Call::delete(&format!(
            "/api/v1/invites/{}",
            revoked["id"].as_str().unwrap()
        ))
        .bearer(&owner.token),
    )
    .await;
    expire(&app, &expired["id"]).await;

    let response = app
        .send(Call::get("/api/v1/invites").bearer(&owner.token))
        .await;
    let forbidden = app
        .send(Call::get("/api/v1/invites").bearer(&member.token))
        .await;

    let body = body_json(response).await;
    let emails: Vec<&str> = body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["email"].as_str().unwrap())
        .collect();
    assert_eq!(emails, ["last@example.com", "first@example.com"]);
    assert_eq!(
        code(forbidden).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn revoking_an_invite_stops_its_link(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("member@example.com", "Mo Member", "member")
        .await;
    let member = app.sign_in("member@example.com").await;
    let (invite, token) = invited(&app, &owner, "grace@example.com").await;
    let uri = format!("/api/v1/invites/{}", invite["id"].as_str().unwrap());

    let by_member = app.send(Call::delete(&uri).bearer(&member.token)).await;
    let by_owner = app.send(Call::delete(&uri).bearer(&owner.token)).await;
    let again = app.send(Call::delete(&uri).bearer(&owner.token)).await;
    let unknown = app
        .send(Call::delete(&format!("/api/v1/invites/{}", Uuid::now_v7())).bearer(&owner.token))
        .await;

    assert_eq!(
        code(by_member).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(by_owner.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        code(again).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        code(unknown).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    let preview = app
        .send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;
    assert_eq!(
        code(preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    let accept = app.send(accept_call(&token, "web")).await;
    assert_eq!(
        code(accept).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_owners_revoke_admin_invites(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    app.create_user("admin@example.com", "Ann Admin", "admin")
        .await;
    let admin = app.sign_in("admin@example.com").await;
    let invite_as = async |role: &str, email: &str| {
        let response = app.send(invite(&owner.token, email, Some(role))).await;
        let id = body_json(response).await["invite"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        format!("/api/v1/invites/{id}")
    };
    let admin_invite = invite_as("admin", "a@example.com").await;
    let member_invite = invite_as("member", "m@example.com").await;

    let by_admin = app
        .send(Call::delete(&admin_invite).bearer(&admin.token))
        .await;
    let member_by_admin = app
        .send(Call::delete(&member_invite).bearer(&admin.token))
        .await;
    let by_owner = app
        .send(Call::delete(&admin_invite).bearer(&owner.token))
        .await;

    assert_eq!(
        code(by_admin).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(member_by_admin.status(), StatusCode::NO_CONTENT);
    assert_eq!(by_owner.status(), StatusCode::NO_CONTENT);
    assert_eq!(app.audit("invite.revoked").await.len(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invites_stop_working_once_their_inviter_is_deactivated(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    let admin_id = app
        .create_user("admin@example.com", "Ann Admin", "admin")
        .await;
    let admin = app.sign_in("admin@example.com").await;
    let (_, token) = invited(&app, &admin, "grace@example.com").await;
    // Without the trigger that revokes their invites, the check on use still applies.
    sqlx::query("alter table users disable trigger user")
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update users set status = 'deactivated' where id = $1")
        .bind(admin_id)
        .execute(&app.db)
        .await
        .unwrap();

    let preview = app
        .send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;
    let accept = app.send(accept_call(&token, "web")).await;

    assert_eq!(
        code(preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    assert_eq!(
        code(accept).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    // Grace is still only invited: no account was made.
    let accounts: i64 = sqlx::query_scalar(
        "select count(*) from users where email = 'grace@example.com' and status <> 'invited'",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(accounts, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_invite_link_previews_the_organisation_and_email(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (_, token) = invited(&app, &owner, "grace@example.com").await;

    let response = app
        .send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        body_json(response).await,
        json!({"orgName": "Example Ltd", "email": "grace@example.com", "displayName": null})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_and_expired_links_say_so(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (invite, token) = invited(&app, &owner, "grace@example.com").await;
    expire(&app, &invite["id"]).await;
    let unknown = "A".repeat(43);

    let expired_preview = app
        .send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;
    let expired_accept = app.send(accept_call(&token, "web")).await;
    let unknown_preview = app
        .send(Call::get(&format!("/api/v1/invites/{unknown}/preview")))
        .await;
    let malformed_preview = app.send(Call::get("/api/v1/invites/nope/preview")).await;

    assert_eq!(
        code(expired_preview).await,
        (StatusCode::GONE, json!("invite_expired"))
    );
    assert_eq!(
        code(expired_accept).await,
        (StatusCode::GONE, json!("invite_expired"))
    );
    assert_eq!(
        code(unknown_preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    assert_eq!(
        code(malformed_preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_creates_the_account_and_signs_in(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let response = app
        .send(invite(&owner.token, "Grace@Example.com", Some("admin")))
        .await;
    let token = body_json(response).await["inviteUrl"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap()
        .to_owned();

    let response = app.send(accept_call(&token, "web")).await;

    assert_eq!(response.status(), StatusCode::CREATED);
    let cookie = session_cookie(&response).expect("a session cookie");
    let user = body_json(response).await["user"].clone();
    assert_eq!(user["email"], "Grace@Example.com");
    assert_eq!(user["displayName"], "Grace Hopper");
    assert_eq!(user["orgRole"], "admin");
    let session = body_json(
        app.send(Call::get("/api/v1/auth/session").cookie(&cookie))
            .await,
    )
    .await;
    assert_eq!(session["user"]["id"], user["id"]);
    let signed_in = app.sign_in("grace@example.com").await;
    assert_eq!(signed_in.user["id"], user["id"]);

    let used_again = app.send(accept_call(&token, "web")).await;
    assert_eq!(
        code(used_again).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
    let preview = app
        .send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;
    assert_eq!(
        code(preview).await,
        (StatusCode::NOT_FOUND, json!("invite_invalid"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn mobile_clients_accept_with_a_token(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (_, token) = invited(&app, &owner, "grace@example.com").await;

    let response = app.send(accept_call(&token, "mobile")).await;

    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(response.headers().get(header::SET_COOKIE), None);
    let token = body_json(response).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let session = app
        .send(Call::get("/api/v1/auth/session").bearer(&token))
        .await;
    assert_eq!(session.status(), StatusCode::OK);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_checks_the_name_and_password(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (_, token) = invited(&app, &owner, "grace@example.com").await;
    let uri = format!("/api/v1/invites/{token}/accept");
    let attempt = |name: &str, password: &str| {
        Call::post(&uri).json(json!({"displayName": name, "password": password, "client": "web"}))
    };

    let no_name = body_json(app.send(attempt(" ", PASSWORD)).await).await;
    let short = body_json(app.send(attempt("Grace", "too short")).await).await;
    let email = body_json(app.send(attempt("Grace", "GRACE@example.com")).await).await;

    assert_eq!(no_name["code"], "validation_failed");
    assert_eq!(no_name["errors"][0]["field"], "displayName");
    for weak in [short, email] {
        assert_eq!(weak["code"], "weak_password");
        assert_eq!(weak["errors"][0]["field"], "password");
    }
    let both = body_json(app.send(attempt("", "too short")).await).await;
    assert_eq!(both["code"], "validation_failed", "everything in one round");
    assert_eq!(both["errors"][0]["field"], "displayName");
    assert_eq!(both["errors"][1]["field"], "password");
    let preview = app
        .send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;
    assert_eq!(preview.status(), StatusCode::OK, "the invite is still open");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_refuses_passwords_built_from_the_name_or_the_organisation(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (_, token) = invited(&app, &owner, "grace@example.com").await;
    let uri = format!("/api/v1/invites/{token}/accept");
    let attempt = |password: &str| {
        Call::post(&uri)
            .json(json!({"displayName": "Grace Hopper", "password": password, "client": "web"}))
    };

    for password in ["GraceHopper1906", "Example Ltd!!!!", "Welcome2027!"] {
        let weak = body_json(app.send(attempt(password)).await).await;

        assert_eq!(weak["code"], "weak_password", "{password}: {weak}");
        assert_eq!(weak["errors"][0]["field"], "password", "{password}");
    }
    let accepted = app.send(attempt(PASSWORD)).await;
    assert_eq!(accepted.status(), StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_is_rate_limited(db: PgPool) {
    let app = TestApp::new(db);
    app.set_up().await;
    for n in 0..10 {
        let token = format!("{n}").repeat(43);
        assert_eq!(
            app.send(accept_call(&token, "web")).await.status(),
            StatusCode::NOT_FOUND
        );
    }

    let limited = app.send(accept_call(&"x".repeat(43), "web")).await;

    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.headers().contains_key(header::RETRY_AFTER));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invites_are_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.set_up().await;
    let (kept, token) = invited(&app, &owner, "grace@example.com").await;
    let (dropped, _) = invited(&app, &owner, "alan@example.com").await;
    app.send(
        Call::delete(&format!(
            "/api/v1/invites/{}",
            dropped["id"].as_str().unwrap()
        ))
        .bearer(&owner.token),
    )
    .await;
    let grace = body_json(app.send(accept_call(&token, "mobile")).await).await;

    let created = app.audit("invite.created").await;
    let revoked = app.audit("invite.revoked").await;
    let accepted = app.audit("invite.accepted").await;

    assert_eq!(created.len(), 2);
    assert_eq!(created[0].actor_user_id, Some(owner.id()));
    assert_eq!(created[0].target_type, "invite");
    assert_eq!(
        created[0].target_id.unwrap().to_string(),
        kept["id"].as_str().unwrap()
    );
    assert_eq!(
        created[0].details,
        json!({"email": "grace@example.com", "orgRole": "member"})
    );
    assert_eq!(revoked.len(), 1);
    assert_eq!(
        revoked[0].target_id.unwrap().to_string(),
        dropped["id"].as_str().unwrap()
    );
    assert_eq!(accepted.len(), 1);
    assert_eq!(
        accepted[0].actor_user_id.unwrap().to_string(),
        grace["user"]["id"].as_str().unwrap()
    );
    assert_eq!(
        accepted[0].target_id.unwrap().to_string(),
        kept["id"].as_str().unwrap()
    );
    assert_eq!(accepted[0].details, json!({"orgRole": "member"}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invite_tokens_are_logged_only_as_route_templates(db: PgPool) {
    let web_app = tempfile::tempdir().unwrap();
    std::fs::write(web_app.path().join("index.html"), "<!doctype html>").unwrap();
    let app = TestApp::with_state(AppState::new("test", web_app.path()), db);
    let owner = app.set_up().await;
    let (_, token) = invited(&app, &owner, "grace@example.com").await;
    let logs = record_logs();

    let page = app.send(Call::get(&format!("/invite/{token}"))).await;
    app.send(Call::get(&format!("/api/v1/invites/{token}/preview")))
        .await;
    app.send(accept_call(&token, "web")).await;

    assert_eq!(
        page.status(),
        StatusCode::OK,
        "the web app serves the invite page"
    );
    assert!(
        logs.contains("route=/api/v1/invites/{token}/preview"),
        "{:?}",
        logs.lines()
    );
    assert!(
        logs.contains("route=/api/v1/invites/{token}/accept"),
        "{:?}",
        logs.lines()
    );
    assert!(
        logs.contains("path=/invite/{redacted}"),
        "{:?}",
        logs.lines()
    );
    assert!(!logs.contains(&token), "{:?}", logs.lines());
    assert!(!logs.contains(PASSWORD), "{:?}", logs.lines());
}
