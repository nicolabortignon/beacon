//! Group membership and join requests: joining, asking to join, answering requests, the member
//! list, adding and removing people, roles, and the last-admin rule.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::TestApp;
use common::groups::{
    Person, answer, code, group_uri, hold_row, id_of, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::PgPool;

async fn members(app: &TestApp, viewer: &Person, group: &Value, query: &str) -> Value {
    let (status, page) = answer(
        app.send(viewer.get(&group_uri(group, &format!("/members{query}"))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    page
}

fn names(page: &Value) -> Vec<(String, String)> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|member| {
            (
                member["user"]["displayName"].as_str().unwrap().to_owned(),
                member["role"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
    expected
        .iter()
        .map(|(name, role)| ((*name).to_owned(), (*role).to_owned()))
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_join_open_groups_straight_away(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let (status, joined) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(joined["request"], Value::Null);
    assert_eq!(joined["group"]["viewerRole"], "member");
    assert_eq!(joined["group"]["memberCount"], 2);
    assert_eq!(joined["group"]["viewer"]["canJoin"], false);
    assert_eq!(joined["group"]["viewer"]["canLeave"], true);
    let (status, again) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(
        (status, &again["group"]["memberCount"]),
        (StatusCode::OK, &json!(2))
    );
    assert!(
        app.audit("group.member_added").await.is_empty(),
        "joining isn't audited"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn closed_groups_take_requests_that_admins_and_moderators_answer(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    app.make_member(&group, &moderator, "moderator").await;

    let (status, asked) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK);
    let request = asked["request"].clone();
    assert_eq!(request["user"]["displayName"], "Grace");
    assert!(request["createdAt"].is_string());
    assert_eq!(asked["group"]["viewerRole"], Value::Null);
    assert_eq!(asked["group"]["viewer"]["pendingRequest"], true);
    let (_, again) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(
        again["request"]["id"], request["id"],
        "asking again returns the same request"
    );
    app.send(alan.post(&group_uri(&group, "/join"))).await;

    let (status, list) = answer(
        app.send(moderator.get(&group_uri(&group, "/join-requests")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|request| request["user"]["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Grace", "Alan"], "oldest first");

    let approve = format!("/join-requests/{}/approve", request["id"].as_str().unwrap());
    let response = app.send(moderator.post(&group_uri(&group, &approve))).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let (_, seen_by_grace) = answer(app.send(grace.get(&group_uri(&group, ""))).await).await;
    assert_eq!(seen_by_grace["viewerRole"], "member");
    assert_eq!(seen_by_grace["viewer"]["pendingRequest"], false);
    assert_eq!(
        code(app.send(moderator.post(&group_uri(&group, &approve))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "an answered request"
    );
    let (_, list) = answer(
        app.send(ada.get(&group_uri(&group, "/join-requests")))
            .await,
    )
    .await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        app.audited("group.request_approved", id_of(&group)).await,
        [json!({"requestId": request["id"], "userId": grace.id})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requests_can_be_declined_or_cancelled(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    let (_, asked) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    app.send(alan.post(&group_uri(&group, "/join"))).await;

    let decline = format!(
        "/join-requests/{}/decline",
        asked["request"]["id"].as_str().unwrap()
    );
    let response = app.send(ada.post(&group_uri(&group, &decline))).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let cancelled = app
        .send(alan.delete(&group_uri(&group, "/join-request")))
        .await;
    assert_eq!(cancelled.status(), StatusCode::NO_CONTENT);

    let (_, list) = answer(
        app.send(ada.get(&group_uri(&group, "/join-requests")))
            .await,
    )
    .await;
    assert_eq!(list["items"], json!([]));
    for person in [&grace, &alan] {
        let (_, seen) = answer(app.send(person.get(&group_uri(&group, ""))).await).await;
        assert_eq!(seen["viewerRole"], Value::Null);
        assert_eq!(seen["viewer"]["pendingRequest"], false);
    }
    assert_eq!(
        code(
            app.send(alan.delete(&group_uri(&group, "/join-request")))
                .await
        )
        .await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "nothing left to cancel"
    );
    let (_, asked_again) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    assert_ne!(
        asked_again["request"]["id"], asked["request"]["id"],
        "a new request"
    );
    assert_eq!(
        app.audited("group.request_declined", id_of(&group)).await,
        [json!({"requestId": asked["request"]["id"], "userId": grace.id})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requests_from_deactivated_people_can_be_declined_but_not_approved(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    let (_, asked) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    let request = asked["request"]["id"].as_str().unwrap().to_owned();
    app.deactivate(&grace).await;

    let approve = ada.post(&group_uri(
        &group,
        &format!("/join-requests/{request}/approve"),
    ));
    let (status, problem) = answer(app.send(approve).await).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "requestId");
    let (_, group_now) = answer(app.send(ada.get(&group_uri(&group, ""))).await).await;
    assert_eq!(group_now["memberCount"], 1);
    let member: bool = sqlx::query_scalar(
        "select exists (select 1 from group_members where group_id = $1 and user_id = $2)",
    )
    .bind(id_of(&group))
    .bind(grace.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!(!member);
    let decline = ada.post(&group_uri(
        &group,
        &format!("/join-requests/{request}/decline"),
    ));
    assert_eq!(app.send(decline).await.status(), StatusCode::NO_CONTENT);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn making_a_group_secret_cancels_its_pending_requests(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    app.send(grace.post(&group_uri(&group, "/join"))).await;

    let secret = ada.patch(&group_uri(&group, ""), json!({"privacy": "secret"}));
    assert_eq!(app.send(secret).await.status(), StatusCode::OK);

    let (_, list) = answer(
        app.send(ada.get(&group_uri(&group, "/join-requests")))
            .await,
    )
    .await;
    assert_eq!(list["items"], json!([]));
    let (status, decided_by): (String, Option<uuid::Uuid>) =
        sqlx::query_as("select status, decided_by from group_join_requests where group_id = $1")
            .bind(id_of(&group))
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!((status.as_str(), decided_by), ("cancelled", Some(ada.id)));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_owners_and_admins_join_closed_groups_without_asking(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    app.write(&ada, &group, "Members only").await;

    let (_, seen) = answer(app.send(admin.get(&group_uri(&group, ""))).await).await;
    assert_eq!(
        (&seen["viewer"]["canJoin"], &seen["viewer"]["canRequest"]),
        (&json!(true), &json!(false)),
        "offered Join, not Ask to join"
    );
    for person in [&owner, &admin] {
        let (status, joined) =
            answer(app.send(person.post(&group_uri(&group, "/join"))).await).await;
        assert_eq!(status, StatusCode::OK, "{joined}");
        assert_eq!(joined["request"], Value::Null);
        assert_eq!(
            joined["group"]["viewerRole"], "member",
            "a plain member, not a group admin"
        );
        assert_eq!(joined["group"]["viewer"]["canJoin"], false);
        assert_eq!(joined["group"]["viewer"]["canEdit"], false);
        assert_eq!(joined["group"]["viewer"]["canLeave"], true);
        let (status, posts) =
            answer(app.send(person.get(&group_uri(&group, "/posts"))).await).await;
        assert_eq!(
            (status, posts["items"].as_array().map(Vec::len)),
            (StatusCode::OK, Some(1)),
            "members read the posts at once"
        );
    }
    let (status, again) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(
        (status, &again["group"]["memberCount"]),
        (StatusCode::OK, &json!(3)),
        "joining again changes nothing"
    );

    // Everyone else still asks.
    let (status, asked) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(asked["request"]["user"]["displayName"], "Grace");
    assert_eq!(asked["group"]["viewerRole"], Value::Null);

    let entries = app.audit("group.joined_as_org_admin").await;
    let actors: Vec<_> = entries.iter().map(|entry| entry.actor_user_id).collect();
    assert_eq!(actors, [Some(owner.id), Some(admin.id)], "once each");
    assert!(
        entries
            .iter()
            .all(|entry| entry.target_type == "group" && entry.target_id == Some(id_of(&group)))
    );
    assert_eq!(
        app.audited("group.joined_as_org_admin", id_of(&group))
            .await,
        [
            json!({"orgRole": "owner", "role": "member", "requestId": null, "privacy": "closed"}),
            json!({"orgRole": "admin", "role": "member", "requestId": null, "privacy": "closed"}),
        ]
    );
    assert!(app.audit("group.member_added").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_waiting_to_join_asks_instead(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    let held = hold_row(&app, "groups", id_of(&group)).await;
    let joining = send_in_background(&app, admin.post(&group_uri(&group, "/join")));
    until_waiting_for_locks(&app, 1).await;
    // Demoted while the request waited for the group: it goes by the role she has now.
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(admin.id)
        .execute(&app.db)
        .await
        .unwrap();
    held.rollback().await.unwrap();

    let (status, joined) = joining.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{joined}");
    assert_eq!(joined["request"]["user"]["displayName"], "Priya");
    assert_eq!(joined["group"]["viewerRole"], Value::Null);
    assert!(app.audit("group.joined_as_org_admin").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_owners_and_admins_join_open_groups_as_everyone_does(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;

    let (status, joined) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(joined["group"]["viewerRole"], "member");
    assert!(
        app.audit("group.joined_as_org_admin").await.is_empty(),
        "anyone may join an open group: nothing was overridden"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_org_owners_pending_request_ends_when_they_join(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    // Asked before owners and admins could join closed groups straight away.
    let request: uuid::Uuid = sqlx::query_scalar(
        "insert into group_join_requests (group_id, user_id) values ($1, $2) returning id",
    )
    .bind(id_of(&group))
    .bind(owner.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (_, seen) = answer(app.send(owner.get(&group_uri(&group, ""))).await).await;
    assert_eq!(seen["viewer"]["pendingRequest"], true);
    assert_eq!(seen["viewer"]["canJoin"], true, "no need to keep waiting");

    let (status, joined) = answer(app.send(owner.post(&group_uri(&group, "/join"))).await).await;

    assert_eq!(status, StatusCode::OK, "{joined}");
    assert_eq!(joined["request"], Value::Null);
    assert_eq!(joined["group"]["viewerRole"], "member");
    assert_eq!(joined["group"]["viewer"]["pendingRequest"], false);
    let (_, list) = answer(
        app.send(ada.get(&group_uri(&group, "/join-requests")))
            .await,
    )
    .await;
    assert_eq!(list["items"], json!([]), "nothing left for Ada to answer");
    let (status, decided_by): (String, Option<uuid::Uuid>) =
        sqlx::query_as("select status, decided_by from group_join_requests where id = $1")
            .bind(request)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(
        (status.as_str(), decided_by),
        ("cancelled", Some(owner.id)),
        "closed as when anyone joins by themselves"
    );
    assert_eq!(
        app.audited("group.joined_as_org_admin", id_of(&group))
            .await,
        [json!({"orgRole": "owner", "role": "member", "requestId": request, "privacy": "closed"})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_cant_find_secret_groups_and_org_owners_and_admins_cant_join_archived_ones(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let secret = app.group(&ada, "Skunkworks", "secret").await;
    let archived = app.group(&ada, "Old engines", "closed").await;
    let response = app.send(ada.post(&group_uri(&archived, "/archive"))).await;
    assert_eq!(response.status(), StatusCode::OK);

    assert_eq!(
        code(app.send(grace.post(&group_uri(&secret, "/join"))).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    for person in [&owner, &admin] {
        assert_eq!(
            code(app.send(person.post(&group_uri(&archived, "/join"))).await).await,
            (StatusCode::CONFLICT, json!("group_archived"))
        );
    }
    for group in [&secret, &archived] {
        let (_, seen) = answer(app.send(ada.get(&group_uri(group, ""))).await).await;
        assert_eq!(seen["memberCount"], 1, "{}", seen["name"]);
    }
    assert!(app.audit("group.joined_as_org_admin").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn only_admins_and_moderators_see_and_answer_requests(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let member = app.person("Meg", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    app.make_member(&group, &member, "member").await;
    let (_, asked) = answer(app.send(grace.post(&group_uri(&group, "/join"))).await).await;
    let request = asked["request"]["id"].as_str().unwrap().to_owned();

    for outsider in [&member, &grace, &owner] {
        for call in [
            outsider.get(&group_uri(&group, "/join-requests")),
            outsider.post(&group_uri(
                &group,
                &format!("/join-requests/{request}/approve"),
            )),
            outsider.post(&group_uri(
                &group,
                &format!("/join-requests/{request}/decline"),
            )),
        ] {
            assert_eq!(
                code(app.send(call).await).await,
                (StatusCode::FORBIDDEN, json!("forbidden"))
            );
        }
    }
    assert_eq!(
        code(app.send(member.post(&group_uri(&group, "/join"))).await)
            .await
            .0,
        StatusCode::OK,
        "members asking to join is a no-op"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_and_moderators_add_members_approving_their_requests(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.send(grace.post(&group_uri(&group, "/join"))).await;

    let add = |ids: Value| {
        moderator
            .post(&group_uri(&group, "/members"))
            .json(json!({"userIds": ids}))
    };
    let (status, added) = answer(
        app.send(add(json!([grace.id, alan.id, ada.id, alan.id])))
            .await,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(added, json!({"added": 2}));
    let (_, list) = answer(
        app.send(ada.get(&group_uri(&group, "/join-requests")))
            .await,
    )
    .await;
    assert_eq!(list["items"], json!([]), "Grace's request was approved");
    let (_, seen) = answer(app.send(grace.get(&group_uri(&group, ""))).await).await;
    assert_eq!(seen["viewerRole"], "member");
    assert_eq!(
        app.audited("group.member_added", id_of(&group)).await,
        [
            json!({"userId": grace.id, "role": "member"}),
            json!({"userId": alan.id, "role": "member"}),
        ]
    );
    let (_, again) = answer(app.send(add(json!([grace.id]))).await).await;
    assert_eq!(again, json!({"added": 0}));
    assert_eq!(
        code(
            app.send(
                grace
                    .post(&group_uri(&group, "/members"))
                    .json(json!({"userIds": [alan.id]}))
            )
            .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn adding_members_takes_1_to_50_active_people(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let gone = app.person("Gone", "member").await;
    app.deactivate(&gone).await;
    let group = app.group(&ada, "Engines", "open").await;
    let add = |ids: Value| {
        ada.post(&group_uri(&group, "/members"))
            .json(json!({"userIds": ids}))
    };
    let stranger = uuid::Uuid::now_v7();

    let (status, problem) = answer(app.send(add(json!([ada.id, gone.id, stranger]))).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"],
        json!([
            {"field": "userIds[1]", "message": "No active person has this ID."},
            {"field": "userIds[2]", "message": "No active person has this ID."},
        ])
    );
    let too_many: Vec<uuid::Uuid> = (0..51).map(|_| uuid::Uuid::now_v7()).collect();
    for ids in [json!([]), json!(too_many), json!(["not-a-uuid"])] {
        let (status, problem) = answer(app.send(add(ids.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{ids}");
        assert!(
            problem["errors"][0]["field"]
                .as_str()
                .unwrap()
                .starts_with("userIds"),
            "{problem}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_are_listed_by_role_then_name_without_deactivated_people(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let zed = app.person("Zed", "member").await;
    let group = app.group(&zed, "Engines", "closed").await;
    for (name, role) in [
        ("bea", "member"),
        ("Cal", "moderator"),
        ("Abe", "member"),
        ("Dee", "admin"),
        ("Gone", "member"),
    ] {
        let person = app.person(name, "member").await;
        app.make_member(&group, &person, role).await;
        if name == "Gone" {
            app.deactivate(&person).await;
        }
    }

    let everyone = members(&app, &owner, &group, "").await;

    assert_eq!(
        names(&everyone),
        pairs(&[
            ("Dee", "admin"),
            ("Zed", "admin"),
            ("Cal", "moderator"),
            ("Abe", "member"),
            ("bea", "member"),
        ])
    );
    assert_eq!(everyone["nextCursor"], Value::Null);
    let (_, group_now) = answer(app.send(owner.get(&group_uri(&group, ""))).await).await;
    assert_eq!(
        group_now["memberCount"], 5,
        "deactivated people aren't counted"
    );

    let first = members(&app, &owner, &group, "?limit=2").await;
    let cursor = first["nextCursor"].as_str().unwrap();
    let second = members(&app, &owner, &group, &format!("?limit=2&cursor={cursor}")).await;
    let cursor = second["nextCursor"].as_str().unwrap();
    let third = members(&app, &owner, &group, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(third["nextCursor"], Value::Null);
    assert_eq!(
        [names(&first), names(&second), names(&third)].concat(),
        names(&everyone)
    );
    assert_eq!(
        names(&members(&app, &owner, &group, "?q=BE").await),
        pairs(&[("Abe", "member"), ("bea", "member")])
    );
    let (status, problem) = answer(
        app.send(owner.get(&group_uri(&group, "/members?cursor=e30")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "cursor");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn group_admins_change_roles_and_changes_are_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let moderator = app.person("Mo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    app.make_member(&group, &moderator, "moderator").await;
    let role = |by: &Person, who: &Person, role: &str| {
        by.patch(
            &group_uri(&group, &format!("/members/{}", who.id)),
            json!({"role": role}),
        )
    };

    let (status, member) = answer(app.send(role(&ada, &grace, "moderator")).await).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(member["user"]["id"], json!(grace.id));
    assert_eq!(member["role"], "moderator");
    assert!(member["joinedAt"].is_string());
    app.send(role(&ada, &grace, "moderator")).await;
    assert_eq!(
        app.audited("group.role_changed", id_of(&group)).await,
        [json!({"userId": grace.id, "from": "member", "to": "moderator"})]
    );
    for not_admin in [&moderator, &owner] {
        assert_eq!(
            code(app.send(role(not_admin, &grace, "admin")).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
    assert_eq!(
        code(app.send(role(&ada, &owner, "admin")).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "not a member"
    );
    let (status, problem) = answer(app.send(role(&ada, &grace, "owner")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(problem["errors"][0]["field"], "role");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn moderators_remove_members_and_admins_remove_anyone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let moderator = app.person("Mo", "member").await;
    let other_moderator = app.person("Max", "member").await;
    let grace = app.person("Grace", "member").await;
    let alan = app.person("Alan", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.make_member(&group, &other_moderator, "moderator").await;
    app.make_member(&group, &grace, "member").await;
    app.make_member(&group, &alan, "member").await;
    let remove =
        |by: &Person, who: &Person| by.delete(&group_uri(&group, &format!("/members/{}", who.id)));

    let forbidden = (StatusCode::FORBIDDEN, json!("forbidden"));
    assert_eq!(
        code(app.send(remove(&moderator, &other_moderator)).await).await,
        forbidden
    );
    assert_eq!(
        code(app.send(remove(&moderator, &ada)).await).await,
        forbidden
    );
    assert_eq!(code(app.send(remove(&grace, &alan)).await).await, forbidden);
    assert_eq!(
        code(app.send(remove(&grace, &owner)).await).await,
        forbidden,
        "only those who could remove someone learn who isn't a member"
    );
    assert_eq!(
        code(app.send(remove(&moderator, &owner)).await).await,
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    assert_eq!(
        app.send(remove(&moderator, &grace)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(remove(&ada, &other_moderator)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(remove(&alan, &alan)).await.status(),
        StatusCode::NO_CONTENT
    );

    assert_eq!(
        names(&members(&app, &ada, &group, "").await),
        pairs(&[("Ada", "admin"), ("Mo", "moderator")])
    );
    assert_eq!(
        app.audited("group.member_removed", id_of(&group)).await,
        [
            json!({"userId": grace.id, "role": "member"}),
            json!({"userId": other_moderator.id, "role": "moderator"}),
        ],
        "leaving isn't audited"
    );
    assert_eq!(
        code(app.send(remove(&alan, &alan)).await).await,
        (StatusCode::NOT_FOUND, json!("not_found")),
        "no longer a member"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_group_always_keeps_an_active_admin(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let gone = app.person("Gone", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    app.make_member(&group, &gone, "admin").await;
    app.deactivate(&gone).await;
    let leave = || ada.delete(&group_uri(&group, &format!("/members/{}", ada.id)));
    let demote = || {
        ada.patch(
            &group_uri(&group, &format!("/members/{}", ada.id)),
            json!({"role": "member"}),
        )
    };

    let last_admin = (StatusCode::CONFLICT, json!("last_admin"));
    assert_eq!(
        code(app.send(leave()).await).await,
        last_admin,
        "a deactivated admin doesn't count"
    );
    assert_eq!(code(app.send(demote()).await).await, last_admin);

    let promote = ada.patch(
        &group_uri(&group, &format!("/members/{}", grace.id)),
        json!({"role": "admin"}),
    );
    assert_eq!(app.send(promote).await.status(), StatusCode::OK);
    assert_eq!(app.send(demote()).await.status(), StatusCode::OK);
    assert_eq!(
        code(
            app.send(grace.delete(&group_uri(&group, &format!("/members/{}", grace.id))))
                .await
        )
        .await,
        last_admin
    );
    assert_eq!(app.send(leave()).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        names(&members(&app, &grace, &group, "").await),
        pairs(&[("Grace", "admin")])
    );
}
