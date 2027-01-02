//! Required groups (Gacrux): `GET`, `PUT` and `DELETE /admin/groups/{id}/requirement` and its
//! preview; people it covers staying in the group; every path that makes someone active adding
//! them to the groups required of them; telling the people added; deleted groups; and the races
//! between them.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::time::{Duration, Instant};

use axum::http::StatusCode;
use beacon_server::{AppState, required_groups};
use common::accounts::{Call, PASSWORD, TestApp};
use common::groups::{
    Person, answer, code, group_uri, hold_row, id_of, send_in_background, until_waiting_for_locks,
};
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

const GROUPS: &str = "/api/v1/admin/groups";

/// Nobody, as a list of people told.
const NOBODY: [Uuid; 0] = [];

fn requirement_uri(group: &Value) -> String {
    format!("{GROUPS}/{}/requirement", id_of(group))
}

fn require(by: &Person, group: &Value, body: Value) -> Call {
    by.put(&requirement_uri(group), body)
}

fn require_everyone(by: &Person, group: &Value) -> Call {
    require(by, group, json!({"scope": "everyone"}))
}

fn require_people(by: &Person, group: &Value, people: &[&Person]) -> Call {
    let ids: Vec<Uuid> = people.iter().map(|person| person.id).collect();
    require(by, group, json!({"scope": "people", "userIds": ids}))
}

fn preview(by: &Person, group: &Value, body: Value) -> Call {
    by.post(&format!("{}/preview", requirement_uri(group)))
        .json(body)
}

fn stop(by: &Person, group: &Value) -> Call {
    by.delete(&requirement_uri(group))
}

fn leave(person: &Person, group: &Value) -> Call {
    person.delete(&group_uri(group, &format!("/members/{}", person.id)))
}

fn remove(by: &Person, group: &Value, person: &Person) -> Call {
    by.delete(&group_uri(group, &format!("/members/{}", person.id)))
}

/// Sends `call`, expecting `200`, and returns the answer.
async fn ok(app: &TestApp, call: Call) -> Value {
    let (status, body) = answer(app.send(call).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

/// `person`'s role in `group`, if they're in it.
async fn role_in(app: &TestApp, group: &Value, person: Uuid) -> Option<String> {
    sqlx::query_scalar("select role from group_members where group_id = $1 and user_id = $2")
        .bind(id_of(group))
        .bind(person)
        .fetch_optional(&app.db)
        .await
        .unwrap()
}

/// The group's requirement as stored: its scope and its list, in ID order.
async fn stored(app: &TestApp, group: &Value) -> Option<(String, Vec<Uuid>)> {
    let scope: Option<String> =
        sqlx::query_scalar("select scope from group_requirements where group_id = $1")
            .bind(id_of(group))
            .fetch_optional(&app.db)
            .await
            .unwrap();
    let people: Vec<Uuid> = sqlx::query_scalar(
        "select user_id from group_required_people where group_id = $1 order by user_id",
    )
    .bind(id_of(group))
    .fetch_all(&app.db)
    .await
    .unwrap();
    scope.map(|scope| (scope, people))
}

/// How many `membership.changed` events about `group` wait for `person`.
async fn membership_events(app: &TestApp, person: Uuid, group: &Value) -> i64 {
    sqlx::query_scalar(
        "select count(*) from realtime_outbox where user_id = $1 \
         and kind = 'membership.changed' and data->>'groupId' = $2",
    )
    .bind(person)
    .bind(id_of(group).to_string())
    .fetch_one(&app.db)
    .await
    .unwrap()
}

async fn make_sample(app: &TestApp, person: Uuid) {
    sqlx::query("update users set is_sample = true where id = $1")
        .bind(person)
        .execute(&app.db)
        .await
        .unwrap();
}

async fn make_sample_group(app: &TestApp, group: &Value) {
    sqlx::query("update groups set is_sample = true where id = $1")
        .bind(id_of(group))
        .execute(&app.db)
        .await
        .unwrap();
}

/// Invites `email` as `by`, returning the invite's token.
async fn invite(app: &TestApp, by: &Person, email: &str) -> String {
    let (status, created) = answer(
        app.send(by.post("/api/v1/invites").json(json!({"email": email})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    created["inviteUrl"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap()
        .to_owned()
}

fn accept(token: &str, name: &str) -> Call {
    Call::post(&format!("/api/v1/invites/{token}/accept")).json(json!({
        "displayName": name, "password": PASSWORD, "client": "mobile",
    }))
}

/// Accepts the invite `token` as `name`, returning their ID.
async fn accepted(app: &TestApp, token: &str, name: &str) -> Uuid {
    let (status, body) = answer(app.send(accept(token, name)).await).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    body["user"]["id"].as_str().unwrap().parse().unwrap()
}

async fn reactivate(app: &TestApp, by: &Person, person: Uuid) {
    ok(
        app,
        by.post(&format!("/api/v1/admin/people/{person}/reactivate")),
    )
    .await;
}

/// The details of the `group.member_added` entries about `group` with `via: "requirement"`, each
/// with who acted.
async fn automatic_additions(app: &TestApp, group: &Value) -> Vec<(Option<Uuid>, Value)> {
    app.audit("group.member_added")
        .await
        .into_iter()
        .filter(|entry| {
            entry.target_id == Some(id_of(group)) && entry.details["via"] == "requirement"
        })
        .map(|entry| (entry.actor_user_id, entry.details))
        .collect()
}

/// Who told `person` they'd been added to `group`, a required group: each notification's actor,
/// oldest first.
async fn told(app: &TestApp, person: Uuid, group: &Value) -> Vec<Uuid> {
    sqlx::query_scalar(
        "select actor_id from notifications where recipient_id = $1 and group_id = $2 \
         and kind = 'required_group_added' order by created_at",
    )
    .bind(person)
    .bind(id_of(group))
    .fetch_all(&app.db)
    .await
    .unwrap()
}

fn delete_group(by: &Person, group: &Value) -> Call {
    by.post(&format!("{GROUPS}/{}/delete", id_of(group)))
        .json(json!({"confirmName": group["name"]}))
}

fn restore_group(by: &Person, group: &Value) -> Call {
    by.post(&format!("{GROUPS}/{}/restore", id_of(group)))
}

/// Begins a transaction of the test's own holding an advisory lock (`class`, `key`) exclusively.
async fn hold_advisory(app: &TestApp, class: i32, key: i32) -> Transaction<'static, Postgres> {
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock($1, $2)")
        .bind(class)
        .bind(key)
        .execute(&mut *held)
        .await
        .unwrap();
    held
}

/// The people admin console's lock, which deactivation takes first.
const CONSOLE_LOCK: (i32, i32) = (0x5045_4f50, 1);

// Setting a requirement.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requiring_everyone_adds_every_active_real_person_as_a_member(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let dee = app.person("Dee Gone", "member").await;
    app.deactivate(&dee).await;
    let sam = app.person("Sam Sample", "member").await;
    make_sample(&app, sam.id).await;
    invite(&app, &owner, "ivy@example.com").await;
    let design = app.group(&mo, "Design", "open").await;
    app.make_member(&design, &bo, "moderator").await;

    let answer = ok(&app, require_everyone(&owner, &design)).await;

    assert_eq!(answer["added"], 2, "the owner and Ada: {answer}");
    assert_eq!(answer["group"]["isRequired"], true);
    assert_eq!(
        answer["group"]["requirement"],
        json!({"scope": "everyone", "peopleCount": null})
    );
    assert_eq!(answer["group"]["memberCount"], 4);
    // Everyone keeps their role; newcomers are members.
    assert_eq!(
        role_in(&app, &design, owner.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &design, ada.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &design, mo.id).await.as_deref(),
        Some("admin")
    );
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("moderator")
    );
    // Deactivated, sample and invited people aren't added.
    assert_eq!(role_in(&app, &design, dee.id).await, None);
    assert_eq!(role_in(&app, &design, sam.id).await, None);
    let ivy: Uuid = sqlx::query_scalar("select id from users where email = 'ivy@example.com'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(role_in(&app, &design, ivy).await, None);
    // Each person added is told; nobody else.
    assert_eq!(membership_events(&app, owner.id, &design).await, 1);
    assert_eq!(membership_events(&app, ada.id, &design).await, 1);
    assert_eq!(membership_events(&app, bo.id, &design).await, 0);
    // One entry, with counts, and no entry per person.
    assert_eq!(
        app.audited("group.required_set", id_of(&design)).await,
        [json!({"scope": "everyone", "inScope": 4, "added": 2})]
    );
    assert!(
        app.audited("group.member_added", id_of(&design))
            .await
            .is_empty()
    );
    assert_eq!(
        stored(&app, &design).await,
        Some(("everyone".into(), vec![]))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_list_adds_only_its_people(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "closed").await;

    let answer = ok(&app, require_people(&owner, &design, &[&bo, &mo, &bo])).await;

    assert_eq!(answer["added"], 1, "Bo; Mo is in already: {answer}");
    assert_eq!(
        answer["group"]["requirement"],
        json!({"scope": "people", "peopleCount": 2})
    );
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(role_in(&app, &design, cy.id).await, None);
    assert_eq!(role_in(&app, &design, owner.id).await, None);
    let mut listed = vec![mo.id, bo.id];
    listed.sort();
    assert_eq!(
        app.audited("group.required_set", id_of(&design)).await,
        [json!({"scope": "people", "userIds": listed, "added": 1})]
    );
    // Reading it back, by name.
    let read = ok(&app, owner.get(&requirement_uri(&design))).await;
    assert_eq!(read["scope"], "people");
    let names: Vec<&str> = read["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|person| person["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Bo Member", "Mo Member"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_preview_counts_what_setting_would_add_and_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    app.person("Cy Member", "member").await;
    let sam = app.person("Sam Sample", "member").await;
    make_sample(&app, sam.id).await;
    let design = app.group(&mo, "Design", "open").await;

    let everyone = ok(&app, preview(&owner, &design, json!({"scope": "everyone"}))).await;
    assert_eq!(everyone, json!({"inScope": 4, "toAdd": 3}));
    let listed = ok(
        &app,
        preview(
            &owner,
            &design,
            json!({"scope": "people", "userIds": [mo.id, bo.id]}),
        ),
    )
    .await;
    assert_eq!(listed, json!({"inScope": 2, "toAdd": 1}));
    assert_eq!(
        stored(&app, &design).await,
        None,
        "a preview changes nothing"
    );
    assert_eq!(role_in(&app, &design, bo.id).await, None);
    assert!(app.audit("group.required_set").await.is_empty());

    // Setting adds what the preview said.
    let answer = ok(&app, require_everyone(&owner, &design)).await;
    assert_eq!(answer["added"], everyone["toAdd"]);
    // A preview refuses what setting would.
    assert_eq!(
        code(
            app.send(preview(&owner, &design, json!({"scope": "people"})))
                .await
        )
        .await,
        (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn replacing_a_requirement_keeps_every_membership(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;
    // Someone who arrived without becoming active through Beacon (made by SQL): not in Design.
    let cy = app.person("Cy Member", "member").await;

    // Everyone, then a list: the people no longer covered stay.
    let answer = ok(&app, require_people(&owner, &design, &[&bo])).await;
    assert_eq!(answer["added"], 0);
    assert_eq!(
        role_in(&app, &design, owner.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        app.audited("group.required_changed", id_of(&design)).await,
        [json!({"from": "everyone", "scope": "people", "userIds": [bo.id], "added": 0})]
    );
    // One list, then another: who was put on and who was taken off.
    let answer = ok(&app, require_people(&owner, &design, &[&cy])).await;
    assert_eq!(answer["added"], 1);
    assert_eq!(
        app.audited("group.required_changed", id_of(&design)).await[1],
        json!({
            "from": "people", "scope": "people", "added": 1,
            "listAdded": [cy.id], "listRemoved": [bo.id],
        })
    );
    assert_eq!(
        stored(&app, &design).await,
        Some(("people".into(), vec![cy.id]))
    );
    // Bo, taken off the list, is still in Design, and may leave now.
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        app.send(leave(&bo, &design)).await.status(),
        StatusCode::NO_CONTENT
    );
    // Back to everyone: the list goes.
    ok(&app, require_everyone(&owner, &design)).await;
    assert_eq!(
        stored(&app, &design).await,
        Some(("everyone".into(), vec![]))
    );
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("member")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn repeating_a_requirement_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;

    let again = ok(&app, require_everyone(&owner, &design)).await;

    assert_eq!(again["added"], 0);
    assert_eq!(app.audit("group.required_set").await.len(), 1);
    assert!(app.audit("group.required_changed").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn pending_requests_of_people_added_are_approved(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let design = app.group(&mo, "Design", "closed").await;
    ok(&app, bo.post(&group_uri(&design, "/join"))).await;

    ok(&app, require_people(&owner, &design, &[&bo])).await;

    let (status, decided_by): (String, Option<Uuid>) = sqlx::query_as(
        "select status, decided_by from group_join_requests where group_id = $1 and user_id = $2",
    )
    .bind(id_of(&design))
    .bind(bo.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!((status.as_str(), decided_by), ("approved", Some(owner.id)));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_secret_group_can_be_required_and_the_people_added_see_it(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let skunkworks = app.group(&ada, "Skunkworks", "secret").await;
    assert_eq!(
        app.send(mo.get(&group_uri(&skunkworks, ""))).await.status(),
        StatusCode::NOT_FOUND
    );

    ok(&app, require_people(&ada, &skunkworks, &[&mo])).await;

    let seen = ok(&app, mo.get(&group_uri(&skunkworks, ""))).await;
    assert_eq!(seen["viewer"]["isRequired"], true);
    assert_eq!(seen["viewer"]["canLeave"], false);
    assert_eq!(seen["viewerRole"], "member");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_sample_group_is_required_only_of_sample_people(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let dee = app.person("Dee Gone", "member").await;
    let sam = app.person("Sam Sample", "member").await;
    make_sample(&app, sam.id).await;
    let club = app.group(&owner, "Sample club", "open").await;
    make_sample_group(&app, &club).await;
    app.deactivate(&dee).await;

    let previewed = ok(&app, preview(&owner, &club, json!({"scope": "everyone"}))).await;
    let set = ok(&app, require_everyone(&owner, &club)).await;

    assert_eq!(previewed, json!({"inScope": 1, "toAdd": 1}));
    assert_eq!(set["added"], 1);
    assert_eq!(
        role_in(&app, &club, sam.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(role_in(&app, &club, mo.id).await, None, "a real person");
    // Its real members aren't required: the owner who made it may leave.
    let (_, seen) = answer(
        app.send(owner.get(&format!("/api/v1/groups/{}", id_of(&club))))
            .await,
    )
    .await;
    assert_eq!(seen["viewer"]["isRequired"], false, "{seen}");
    // Nor do real people join it when they become active, by an invite or by reactivation.
    let token = invite(&app, &owner, "grace@example.com").await;
    let grace = accepted(&app, &token, "Grace Hopper").await;
    reactivate(&app, &owner, dee.id).await;
    assert_eq!(role_in(&app, &club, grace).await, None, "a new person");
    assert_eq!(
        role_in(&app, &club, dee.id).await,
        None,
        "a reactivated person"
    );

    // A sample group's list may name sample people, and never real ones.
    let crew = app.group(&owner, "Sample crew", "open").await;
    make_sample_group(&app, &crew).await;
    ok(&app, require_people(&owner, &crew, &[&sam])).await;
    assert_eq!(
        role_in(&app, &crew, sam.id).await.as_deref(),
        Some("member")
    );
    let (status, problem) = answer(
        app.send(require(
            &owner,
            &crew,
            json!({"scope": "people", "userIds": [sam.id, mo.id]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    assert_eq!(
        problem["errors"],
        json!([{"field": "userIds[1]", "message": "Real people can't be required in a sample group."}])
    );
    assert_eq!(
        stored(&app, &crew).await,
        Some(("people".to_owned(), vec![sam.id]))
    );
    assert_eq!(role_in(&app, &crew, mo.id).await, None);
}

// Refusals.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_may_not_require_groups(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;

    for call in [
        require_everyone(&mo, &design),
        preview(&mo, &design, json!({"scope": "everyone"})),
        mo.get(&requirement_uri(&design)),
        stop(&mo, &design),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
    assert_eq!(
        app.send(Call::get(&requirement_uri(&design)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(stored(&app, &design).await, None);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_groups_are_not_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let unknown = json!({"id": Uuid::now_v7()});

    for group in [&unknown, &json!({"id": "not-a-uuid"})] {
        let uri = format!("{GROUPS}/{}/requirement", group["id"].as_str().unwrap());
        assert_eq!(
            code(
                app.send(owner.put(&uri, json!({"scope": "everyone"})))
                    .await
            )
            .await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
}

/// Who told the members of `group` that an organisation owner or admin joined it
/// (`org_admin_joined`): each notification's (recipient, actor), by recipient then actor.
async fn told_of_org_admin_joins(app: &TestApp, group: &Value) -> Vec<(Uuid, Uuid)> {
    sqlx::query_as(
        "select recipient_id, actor_id from notifications where group_id = $1 \
         and kind = 'org_admin_joined' order by recipient_id, actor_id",
    )
    .bind(id_of(group))
    .fetch_all(&app.db)
    .await
    .unwrap()
}

/// The `group.joined_as_org_admin` entries about `group`, oldest first: who joined, and details.
async fn org_admin_joins(app: &TestApp, group: &Value) -> Vec<(Option<Uuid>, Value)> {
    app.audit("group.joined_as_org_admin")
        .await
        .into_iter()
        .filter(|entry| entry.target_id == Some(id_of(group)))
        .map(|entry| (entry.actor_user_id, entry.details))
        .collect()
}

fn joined_by_requirement(org_role: &str) -> Value {
    json!({
        "orgRole": org_role,
        "role": "member",
        "requestId": null,
        "privacy": "secret",
        "via": "requirement",
    })
}

/// `pairs` sorted, as [`told_of_org_admin_joins`] lists them.
fn sorted(mut pairs: Vec<(Uuid, Uuid)>) -> Vec<(Uuid, Uuid)> {
    pairs.sort();
    pairs
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_owners_and_admins_require_a_secret_group_theyre_not_in_as_any_group(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let secret = app.group(&mo, "Skunkworks", "secret").await;

    let preview = ok(
        &app,
        preview(
            &owner,
            &secret,
            json!({"scope": "people", "userIds": [bo.id]}),
        ),
    )
    .await;
    assert_eq!(
        (preview["inScope"].clone(), preview["toAdd"].clone()),
        (json!(1), json!(1))
    );
    let set = ok(&app, require_people(&owner, &secret, &[&bo])).await;
    assert_eq!(set["group"]["name"], "Skunkworks", "{set}");
    assert_eq!(
        role_in(&app, &secret, bo.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &secret, owner.id).await,
        None,
        "requiring isn't joining"
    );
    // A plain member added tells nobody they joined as an admin.
    assert!(told_of_org_admin_joins(&app, &secret).await.is_empty());
    assert!(org_admin_joins(&app, &secret).await.is_empty());

    // An owner who puts themselves on the list joins as they would with their admin rights:
    // audited, and the members are told.
    ok(&app, require_people(&owner, &secret, &[&bo, &owner])).await;
    assert_eq!(
        role_in(&app, &secret, owner.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        org_admin_joins(&app, &secret).await,
        [(Some(owner.id), joined_by_requirement("owner"))]
    );
    assert_eq!(
        told_of_org_admin_joins(&app, &secret).await,
        sorted(vec![(mo.id, owner.id), (bo.id, owner.id)])
    );

    // Required for everyone: the admin it adds is audited and told of too, to everyone in it.
    let changed = ok(&app, require_everyone(&ada, &secret)).await;
    assert_eq!(
        changed["group"]["requirement"]["scope"], "everyone",
        "{changed}"
    );
    assert_eq!(
        org_admin_joins(&app, &secret).await,
        [
            (Some(owner.id), joined_by_requirement("owner")),
            (Some(ada.id), joined_by_requirement("admin")),
        ]
    );
    assert_eq!(
        told_of_org_admin_joins(&app, &secret).await,
        sorted(vec![
            (mo.id, owner.id),
            (bo.id, owner.id),
            (mo.id, ada.id),
            (bo.id, ada.id),
            (owner.id, ada.id),
        ])
    );
    // Stopping the requirement leaves them members, as anyone it added.
    ok(&app, stop(&owner, &secret)).await;
    assert_eq!(
        role_in(&app, &secret, ada.id).await.as_deref(),
        Some("member")
    );
    // Plain members never reach the console.
    assert_eq!(
        code(app.send(require_everyone(&bo, &secret)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn admins_a_requirement_adds_later_are_audited_and_told_of_in_secret_groups_only(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let cal = app.person("Cal Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let secret = app.group(&mo, "Skunkworks", "secret").await;
    let closed = app.group(&mo, "Engines", "closed").await;
    app.deactivate(&cal).await;
    for group in [&secret, &closed] {
        ok(&app, require_everyone(&owner, group)).await;
    }
    // The owner joined both by the requirement; only the secret group is told.
    assert_eq!(
        told_of_org_admin_joins(&app, &secret).await,
        [(mo.id, owner.id)]
    );
    assert!(told_of_org_admin_joins(&app, &closed).await.is_empty());
    assert!(org_admin_joins(&app, &closed).await.is_empty());

    // Reactivated, Cal joins both groups required of everyone.
    reactivate(&app, &owner, cal.id).await;
    assert_eq!(
        role_in(&app, &secret, cal.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &closed, cal.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        org_admin_joins(&app, &secret).await,
        [
            (Some(owner.id), joined_by_requirement("owner")),
            (Some(cal.id), joined_by_requirement("admin")),
        ]
    );
    assert_eq!(
        told_of_org_admin_joins(&app, &secret).await,
        sorted(vec![(mo.id, owner.id), (mo.id, cal.id), (owner.id, cal.id)])
    );
    assert!(told_of_org_admin_joins(&app, &closed).await.is_empty());
    assert!(org_admin_joins(&app, &closed).await.is_empty());

    // Deleted while Cal is away, restored once he's back: the restore's catch-up tells too.
    let ivy = app.person("Ivy Admin", "admin").await;
    app.deactivate(&ivy).await;
    ok(&app, delete_group(&owner, &secret)).await;
    reactivate(&app, &owner, ivy.id).await;
    assert_eq!(role_in(&app, &secret, ivy.id).await, None);
    ok(&app, restore_group(&owner, &secret)).await;
    assert_eq!(
        role_in(&app, &secret, ivy.id).await.as_deref(),
        Some("member")
    );
    let joins = org_admin_joins(&app, &secret).await;
    assert_eq!(
        joins.last(),
        Some(&(Some(ivy.id), joined_by_requirement("admin")))
    );
    let told = told_of_org_admin_joins(&app, &secret).await;
    for member in [mo.id, owner.id, cal.id] {
        assert!(told.contains(&(member, ivy.id)), "{member}: {told:?}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_company_group_and_archived_groups_cant_be_required(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let company = app.company_group(&owner).await;
    let old = app.group(&mo, "Old", "open").await;
    ok(&app, mo.post(&group_uri(&old, "/archive"))).await;

    for call in [
        require_everyone(&owner, &company),
        preview(&owner, &company, json!({"scope": "everyone"})),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::CONFLICT, json!("company_group"))
        );
    }
    for call in [
        require_everyone(&owner, &old),
        require_people(&owner, &old, &[&mo]),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::CONFLICT, json!("group_archived"))
        );
    }
    // Conflicts come before the list's problems.
    assert_eq!(
        code(
            app.send(require(
                &owner,
                &old,
                json!({"scope": "people", "userIds": []})
            ))
            .await
        )
        .await,
        (StatusCode::CONFLICT, json!("group_archived"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn lists_refuse_people_who_cant_be_on_them(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let dee = app.person("Dee Gone", "member").await;
    app.deactivate(&dee).await;
    let sam = app.person("Sam Sample", "member").await;
    make_sample(&app, sam.id).await;
    invite(&app, &owner, "ivy@example.com").await;
    let ivy: Uuid = sqlx::query_scalar("select id from users where email = 'ivy@example.com'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    let design = app.group(&mo, "Design", "open").await;

    let shape = [
        json!({"scope": "people"}),
        json!({"scope": "people", "userIds": []}),
        json!({"scope": "people", "userIds": (0..501).map(|_| Uuid::now_v7()).collect::<Vec<_>>()}),
        json!({"scope": "everyone", "userIds": [mo.id]}),
    ];
    for body in shape {
        let (status, problem) =
            answer(app.send(require(&owner, &design, body.clone())).await).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {problem}"
        );
        assert_eq!(problem["errors"][0]["field"], "userIds", "{body}");
    }
    let (status, problem) = answer(
        app.send(require(
            &owner,
            &design,
            json!({"scope": "people", "userIds": [mo.id, dee.id, sam.id, ivy, Uuid::now_v7()]}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{problem}");
    let fields: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    assert_eq!(
        fields,
        ["userIds[1]", "userIds[2]", "userIds[3]", "userIds[4]"]
    );
    assert_eq!(stored(&app, &design).await, None);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deactivated_person_stays_on_the_list(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_people(&owner, &design, &[&mo, &cy])).await;
    app.deactivate(&cy).await;

    // Saving the list as it is keeps them on it...
    let answer = ok(&app, require_people(&owner, &design, &[&mo, &cy])).await;
    assert_eq!(answer["group"]["requirement"]["peopleCount"], 2);
    // ...and they're still listed when it's read back.
    let read = ok(&app, owner.get(&requirement_uri(&design))).await;
    assert_eq!(read["people"].as_array().unwrap().len(), 2);
    // Taking them off works as for anyone.
    ok(&app, require_people(&owner, &design, &[&mo])).await;
    assert_eq!(
        stored(&app, &design).await,
        Some(("people".into(), vec![mo.id]))
    );
}

// Staying in.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_it_covers_cant_leave_or_be_removed_but_their_roles_can_change(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let max = app.person("Max Moderator", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    app.make_member(&design, &max, "moderator").await;
    app.make_member(&design, &cy, "member").await;
    ok(&app, require_people(&owner, &design, &[&bo, &max])).await;

    let required = code(app.send(leave(&bo, &design)).await).await;
    assert_eq!(required, (StatusCode::CONFLICT, json!("required_group")));
    let (_, problem) = answer(app.send(leave(&bo, &design)).await).await;
    assert!(
        problem["detail"].as_str().unwrap().contains("requires you"),
        "{problem}"
    );
    // The group's admin and moderators can't remove them either.
    for (by, whom) in [(&mo, &bo), (&mo, &max), (&max, &bo)] {
        assert_eq!(
            code(app.send(remove(by, &design, whom)).await).await,
            (StatusCode::CONFLICT, json!("required_group"))
        );
    }
    // Roles still change.
    let promoted = ok(
        &app,
        mo.patch(
            &group_uri(&design, &format!("/members/{}", bo.id)),
            json!({"role": "moderator"}),
        ),
    )
    .await;
    assert_eq!(promoted["role"], "moderator");
    assert_eq!(promoted["isRequired"], true);
    // What the group page says.
    let page = ok(&app, bo.get(&group_uri(&design, ""))).await;
    assert_eq!(page["viewer"]["isRequired"], true);
    assert_eq!(page["viewer"]["canLeave"], false);
    // Someone it doesn't cover leaves as before.
    let page = ok(&app, cy.get(&group_uri(&design, ""))).await;
    assert_eq!(page["viewer"]["isRequired"], false);
    assert_eq!(page["viewer"]["canLeave"], true);
    assert_eq!(
        app.send(leave(&cy, &design)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("moderator")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_last_admin_who_is_required_hears_that_the_group_is_required(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;

    assert_eq!(
        code(app.send(leave(&mo, &design)).await).await,
        (StatusCode::CONFLICT, json!("required_group"))
    );
    // Once it isn't required, the last-admin rule still holds.
    ok(&app, stop(&owner, &design)).await;
    assert_eq!(
        code(app.send(leave(&mo, &design)).await).await,
        (StatusCode::CONFLICT, json!("last_admin"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn whoever_manages_members_sees_who_is_required_and_nobody_else_does(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    app.make_member(&design, &cy, "member").await;
    ok(&app, require_people(&owner, &design, &[&bo])).await;

    let required = |page: &Value| -> Vec<(String, Value)> {
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|member| {
                (
                    member["user"]["displayName"].as_str().unwrap().to_owned(),
                    member["isRequired"].clone(),
                )
            })
            .collect()
    };
    let by_admin = ok(&app, mo.get(&group_uri(&design, "/members"))).await;
    assert_eq!(
        required(&by_admin),
        [
            ("Mo Member".to_owned(), json!(false)),
            ("Bo Member".to_owned(), json!(true)),
            ("Cy Member".to_owned(), json!(false)),
        ]
    );
    for viewer in [&bo, &cy, &owner] {
        let page = ok(&app, viewer.get(&group_uri(&design, "/members"))).await;
        assert!(
            required(&page).iter().all(|(_, flag)| flag.is_null()),
            "{page}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_required_group_cant_be_archived_until_it_isnt(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;

    for by in [&mo, &owner] {
        assert_eq!(
            code(app.send(by.post(&group_uri(&design, "/archive"))).await).await,
            (StatusCode::CONFLICT, json!("required_group"))
        );
    }
    let page = ok(&app, mo.get(&group_uri(&design, ""))).await;
    assert_eq!(page["viewer"]["canArchive"], false);
    let rows = ok(&app, owner.get(&format!("{GROUPS}?required=true"))).await;
    assert_eq!(rows["items"][0]["viewer"]["canArchive"], false);
    assert_eq!(rows["items"][0]["viewer"]["canStopRequiring"], true);

    ok(&app, stop(&owner, &design)).await;
    ok(&app, mo.post(&group_uri(&design, "/archive"))).await;
}

// The console's list.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_console_lists_requirements_and_filters_by_them_secret_groups_included(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let crew = app.group(&mo, "Crew", "open").await;
    app.group(&mo, "Book club", "open").await;
    let skunkworks = app.group(&ada, "Skunkworks", "secret").await;
    ok(&app, require_everyone(&owner, &design)).await;
    ok(&app, require_people(&owner, &crew, &[&mo])).await;
    ok(&app, require_people(&ada, &skunkworks, &[&mo])).await;

    // The owner isn't in Skunkworks, and sees its requirement as any group's.
    let rows = ok(&app, owner.get(&format!("{GROUPS}?required=true"))).await;
    let shown: Vec<(Value, Value, Value)> = rows["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["name"].clone(),
                row["requirement"].clone(),
                row["viewer"]["canRequire"].clone(),
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            (
                json!("Crew"),
                json!({"scope": "people", "peopleCount": 1}),
                json!(true)
            ),
            (
                json!("Design"),
                json!({"scope": "everyone", "peopleCount": null}),
                json!(true)
            ),
            (
                json!("Skunkworks"),
                json!({"scope": "people", "peopleCount": 1}),
                json!(true)
            ),
        ]
    );
    assert_eq!(rows["items"][2]["isHidden"], false);
    assert_eq!(rows["items"][2]["isRequired"], true);
    assert_eq!(rows["items"][2]["viewer"]["canStopRequiring"], true);
    let who = ok(&app, owner.get(&requirement_uri(&skunkworks))).await;
    assert_eq!(who["scope"], "people");
    assert_eq!(who["people"][0]["id"], json!(mo.id));
    let others = ok(&app, owner.get(&format!("{GROUPS}?required=false"))).await;
    let names: Vec<&str> = others["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Book club", "Everyone"]);
    let everyone = &others["items"][1];
    assert_eq!(everyone["isRequired"], false);
    assert_eq!(everyone["viewer"]["canRequire"], false, "the company group");
    assert_eq!(
        code(
            app.send(owner.get(&format!("{GROUPS}?required=maybe")))
                .await
        )
        .await,
        (StatusCode::UNPROCESSABLE_ENTITY, json!("validation_failed"))
    );
}

// Stopping.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn stopping_keeps_every_member_and_is_audited_once(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;

    let row = ok(&app, stop(&owner, &design)).await;

    assert_eq!(row["isRequired"], false);
    assert_eq!(row["requirement"], Value::Null);
    assert_eq!(row["memberCount"], 3);
    assert_eq!(stored(&app, &design).await, None);
    assert_eq!(
        app.audited("group.required_cleared", id_of(&design)).await,
        [json!({"from": "everyone"})]
    );
    // Again: nothing changes.
    ok(&app, stop(&owner, &design)).await;
    assert_eq!(app.audit("group.required_cleared").await.len(), 1);
    // People may leave now.
    assert_eq!(
        app.send(leave(&bo, &design)).await.status(),
        StatusCode::NO_CONTENT
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_org_owner_outside_a_secret_group_stops_its_requirement_as_any_groups(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let skunkworks = app.group(&ada, "Skunkworks", "secret").await;
    ok(&app, require_people(&ada, &skunkworks, &[&mo])).await;

    let row = ok(&app, stop(&owner, &skunkworks)).await;

    assert_eq!(row["isHidden"], false);
    assert_eq!(row["name"], "Skunkworks");
    assert_eq!(row["isRequired"], false);
    assert_eq!(stored(&app, &skunkworks).await, None);
    assert_eq!(
        app.send(leave(&mo, &skunkworks)).await.status(),
        StatusCode::NO_CONTENT
    );
    // Owners and admins read a secret group's audit log in full, as any group's.
    let log = ok(
        &app,
        owner.get(&format!(
            "/api/v1/admin/audit?targetType=group&targetId={}",
            id_of(&skunkworks)
        )),
    )
    .await;
    let details: Vec<(String, Value)> = log["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| {
            entry["action"]
                .as_str()
                .unwrap()
                .starts_with("group.required")
        })
        .map(|entry| {
            (
                entry["action"].as_str().unwrap().to_owned(),
                entry["details"].clone(),
            )
        })
        .collect();
    assert_eq!(
        details,
        [
            (
                "group.required_cleared".to_owned(),
                json!({"from": "people"})
            ),
            (
                "group.required_set".to_owned(),
                json!({"scope": "people", "added": 1, "userIds": [mo.id]})
            ),
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn requirements_share_the_limit_on_changes_to_groups(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;

    for n in 0..30 {
        ok(&app, require_everyone(&owner, &design)).await;
        let (status, body) = answer(app.send(stop(&owner, &design)).await).await;
        assert_eq!(status, StatusCode::OK, "round {n}: {body}");
    }
    assert_eq!(
        code(app.send(require_everyone(&owner, &design)).await).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    // Reading and previewing aren't limited; neither is a change that changes nothing.
    ok(&app, owner.get(&requirement_uri(&design))).await;
    ok(&app, preview(&owner, &design, json!({"scope": "everyone"}))).await;
    ok(&app, stop(&owner, &design)).await;
}

// Every path that makes someone active.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn accepting_an_invite_joins_groups_required_for_everyone(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let crew = app.group(&mo, "Crew", "secret").await;
    let club = app.group(&owner, "Sample club", "open").await;
    make_sample_group(&app, &club).await;
    let quiet = app.group(&mo, "Quiet", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;
    ok(
        &app,
        require_people(&mo_as_admin(&app, &mo).await, &crew, &[&mo]),
    )
    .await;
    ok(&app, require_everyone(&owner, &club)).await;
    let token = invite(&app, &owner, "grace@example.com").await;

    let grace = accepted(&app, &token, "Grace Hopper").await;

    assert_eq!(
        role_in(&app, &design, grace).await.as_deref(),
        Some("member")
    );
    assert_eq!(role_in(&app, &club, grace).await, None, "a sample group");
    assert_eq!(role_in(&app, &crew, grace).await, None, "not on its list");
    assert_eq!(role_in(&app, &quiet, grace).await, None, "not required");
    assert_eq!(membership_events(&app, grace, &design).await, 1);
    assert_eq!(
        automatic_additions(&app, &design).await,
        [(
            Some(grace),
            json!({"userId": grace, "role": "member", "via": "requirement"})
        )]
    );
    // The group page says so.
    let grace_signed_in = Person {
        id: grace,
        token: app.sign_in("grace@example.com").await.token,
    };
    let page = ok(&app, grace_signed_in.get(&group_uri(&design, ""))).await;
    assert_eq!(page["viewer"]["isRequired"], true);
}

/// Makes `mo` an organisation admin (so they may require the groups they're in), returning them.
async fn mo_as_admin(app: &TestApp, mo: &Person) -> Person {
    sqlx::query("update users set org_role = 'admin' where id = $1")
        .bind(mo.id)
        .execute(&app.db)
        .await
        .unwrap();
    Person {
        id: mo.id,
        token: mo.token.clone(),
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_invite_without_a_person_joins_required_groups_too(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;
    let token = invite(&app, &owner, "old@example.com").await;
    // An invite from before invited people existed: no person behind it, so accepting creates
    // the account.
    sqlx::query(
        "with invited as (update invites set user_id = null where email = 'old@example.com' \
                          returning 1) \
         delete from users where email = 'old@example.com' and status = 'invited'",
    )
    .execute(&app.db)
    .await
    .unwrap();

    let old = accepted(&app, &token, "Old Timer").await;

    assert_eq!(role_in(&app, &design, old).await.as_deref(), Some("member"));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_imported_join_required_groups_when_they_accept(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;

    let result = ok(
        &app,
        owner.post("/api/v1/admin/people/import").json(json!({
            "csv": "email,name\nkat@example.com,Kat Imported\n",
        })),
    )
    .await;
    // Imported people are invited, not active: not in Design yet.
    let kat: Uuid = sqlx::query_scalar("select id from users where email = 'kat@example.com'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(role_in(&app, &design, kat).await, None);
    let link = result["resultCsv"]
        .as_str()
        .unwrap()
        .split(['"', ','])
        .find(|cell| cell.contains("/invite/"))
        .expect("a link in the results")
        .to_owned();
    let token = link.rsplit('/').next().unwrap();

    assert_eq!(accepted(&app, token, "Kat Imported").await, kat);
    assert_eq!(role_in(&app, &design, kat).await.as_deref(), Some("member"));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reactivating_someone_adds_them_to_their_required_groups(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let dee = app.person("Dee Gone", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let crew = app.group(&mo, "Crew", "open").await;
    app.deactivate(&dee).await;
    ok(&app, require_everyone(&owner, &design)).await;
    assert_eq!(
        role_in(&app, &design, dee.id).await,
        None,
        "deactivated: not added"
    );
    // Cy is on Crew's list but not in it, as a deactivation racing the setting leaves someone.
    ok(&app, require_people(&owner, &crew, &[&mo])).await;
    app.deactivate(&cy).await;
    sqlx::query("insert into group_required_people (group_id, user_id) values ($1, $2)")
        .bind(id_of(&crew))
        .bind(cy.id)
        .execute(&app.db)
        .await
        .unwrap();

    reactivate(&app, &owner, dee.id).await;
    reactivate(&app, &owner, cy.id).await;

    assert_eq!(
        role_in(&app, &design, dee.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &design, cy.id).await.as_deref(),
        Some("member"),
        "in already"
    );
    assert_eq!(role_in(&app, &crew, cy.id).await.as_deref(), Some("member"));
    assert_eq!(role_in(&app, &crew, dee.id).await, None, "not on its list");
    // Recorded as additions by the admin who reactivated them.
    assert_eq!(
        automatic_additions(&app, &design).await,
        [(
            Some(owner.id),
            json!({"userId": dee.id, "role": "member", "via": "requirement"})
        )]
    );
    assert_eq!(automatic_additions(&app, &crew).await.len(), 1);
    assert_eq!(membership_events(&app, cy.id, &crew).await, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sample_people_never_join_a_real_group_required_for_everyone(db: PgPool) {
    let app = TestApp::with_state(AppState::for_tests().with_sample_data(true), db);
    let owner = app.organisation().await;
    let design = app.group(&owner, "Design", "open").await;
    ok(&app, require_everyone(&owner, &design)).await;

    let (status, body) = answer(
        app.send(
            owner
                .post("/api/v1/admin/sample-data")
                .json(json!({"people": 50})),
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
        assert!(started.elapsed() < Duration::from_secs(120), "{body}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let sample_members: i64 = sqlx::query_scalar(
        "select count(*) from group_members m join users u on u.id = m.user_id \
         where m.group_id = $1 and u.is_sample",
    )
    .bind(id_of(&design))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(sample_members, 0);
    // And requiring it again adds none either.
    assert_eq!(
        ok(&app, require_people(&owner, &design, &[&owner])).await["added"],
        0
    );
    assert_eq!(
        ok(&app, require_everyone(&owner, &design)).await["added"],
        0
    );
}

// Telling the people added.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_a_requirement_adds_are_told_and_nobody_else(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let sam = app.person("Sam Sample", "member").await;
    make_sample(&app, sam.id).await;
    let design = app.group(&cy, "Design", "open").await;

    ok(&app, require_everyone(&ada, &design)).await;

    // Everyone added, and only them: not Cy, a member already, nor Ada, who added herself.
    assert_eq!(told(&app, mo.id, &design).await, [ada.id]);
    assert_eq!(told(&app, owner.id, &design).await, [ada.id]);
    assert_eq!(told(&app, cy.id, &design).await, NOBODY);
    assert_eq!(told(&app, ada.id, &design).await, NOBODY);
    assert_eq!(
        role_in(&app, &design, ada.id).await.as_deref(),
        Some("member")
    );
    let (_, page) = answer(app.send(mo.get("/api/v1/me/notifications")).await).await;
    let item = &page["items"][0];
    assert_eq!(item["kind"], "required_group_added", "{page}");
    assert_eq!(item["actor"]["id"], json!(ada.id));
    assert_eq!(
        item["group"],
        json!({"id": design["id"], "name": "Design", "privacy": "open"})
    );
    assert_eq!(
        (&item["postId"], &item["commentId"], &item["excerpt"]),
        (&Value::Null, &Value::Null, &Value::Null)
    );
    let (_, counts) = answer(app.send(mo.get("/api/v1/me/unread-counts")).await).await;
    assert_eq!(counts["notifications"], 1);
    let created: i64 = sqlx::query_scalar(
        "select count(*) from realtime_outbox where user_id = $1 \
         and kind = 'notification.created' and data->>'kind' = 'required_group_added'",
    )
    .bind(mo.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(created, 1);

    // A change that adds nobody tells nobody again.
    ok(&app, require_people(&owner, &design, &[&mo, &cy])).await;
    assert_eq!(told(&app, mo.id, &design).await, [ada.id]);

    // Sample people added to a sample group aren't told.
    let club = app.group(&owner, "Sample club", "open").await;
    make_sample_group(&app, &club).await;
    ok(&app, require_everyone(&owner, &club)).await;
    assert_eq!(
        role_in(&app, &club, sam.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(told(&app, sam.id, &club).await, NOBODY);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_who_join_a_required_group_later_are_told_who_required_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let dee = app.person("Dee Gone", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let crew = app.group(&mo, "Crew", "closed").await;
    ok(&app, require_people(&owner, &crew, &[&dee])).await;
    app.deactivate(&dee).await;
    ok(&app, require_everyone(&ada, &design)).await;
    let token = invite(&app, &owner, "grace@example.com").await;

    let grace = accepted(&app, &token, "Grace Hopper").await;
    reactivate(&app, &owner, dee.id).await;

    // Whoever required each group, whoever made them active.
    assert_eq!(told(&app, grace, &design).await, [ada.id]);
    assert_eq!(told(&app, grace, &crew).await, NOBODY);
    assert_eq!(told(&app, dee.id, &design).await, [ada.id]);
    // Dee was told about Crew when it was required, and stayed in it while deactivated.
    assert_eq!(told(&app, dee.id, &crew).await, [owner.id]);
    let created: i64 = sqlx::query_scalar(
        "select count(*) from realtime_outbox where user_id = $1 \
         and kind = 'notification.created' and data->>'kind' = 'required_group_added'",
    )
    .bind(grace)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(created, 1);
}

// Deleted groups.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_deleted_group_cant_be_required_and_its_requirement_waits_for_a_restore(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let dee = app.person("Dee Gone", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let old = app.group(&mo, "Old", "open").await;
    app.deactivate(&dee).await;
    ok(&app, require_everyone(&owner, &design)).await;
    ok(&app, delete_group(&owner, &design)).await;
    ok(&app, delete_group(&owner, &old)).await;

    // Nothing about a requirement answers on a deleted group, as nothing else does.
    for (group, call) in [
        (&old, require_everyone(&owner, &old)),
        (&design, require_everyone(&owner, &design)),
        (
            &design,
            preview(&owner, &design, json!({"scope": "everyone"})),
        ),
        (&design, owner.get(&requirement_uri(&design))),
        (&design, stop(&owner, &design)),
        (&design, leave(&mo, &design)),
    ] {
        assert_eq!(
            app.send(call).await.status(),
            StatusCode::NOT_FOUND,
            "{}",
            group["name"]
        );
    }
    // Its requirement stays, inert: the console says so, and offers only restoring.
    assert_eq!(
        stored(&app, &design).await,
        Some(("everyone".to_owned(), vec![]))
    );
    let (_, page) = answer(
        app.send(owner.get(&format!("{GROUPS}?state=deleted")))
            .await,
    )
    .await;
    let row = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == design["id"])
        .unwrap();
    assert_eq!(row["isRequired"], true, "{row}");
    assert_eq!(row["viewer"]["canRequire"], false, "{row}");
    assert_eq!(row["viewer"]["canStopRequiring"], false, "{row}");
    // Nobody joins it meanwhile.
    let token = invite(&app, &owner, "grace@example.com").await;
    let grace = accepted(&app, &token, "Grace Hopper").await;
    reactivate(&app, &owner, dee.id).await;
    assert_eq!(role_in(&app, &design, grace).await, None);
    assert_eq!(role_in(&app, &design, dee.id).await, None);
    assert_eq!(told(&app, grace, &design).await, NOBODY);

    // Restored, it's required again, of everyone: those who became active meanwhile join it,
    // are told, and are recorded as added by the requirement.
    ok(&app, restore_group(&owner, &design)).await;

    assert_eq!(
        role_in(&app, &design, grace).await.as_deref(),
        Some("member")
    );
    assert_eq!(
        role_in(&app, &design, dee.id).await.as_deref(),
        Some("member")
    );
    assert_eq!(told(&app, grace, &design).await, [owner.id]);
    assert_eq!(membership_events(&app, grace, &design).await, 1);
    let mut added: Vec<Value> = automatic_additions(&app, &design)
        .await
        .into_iter()
        .map(|(actor, details)| {
            assert_eq!(actor, Some(owner.id));
            details["userId"].clone()
        })
        .collect();
    added.sort_by_key(|id| id.to_string());
    let mut expected = vec![json!(grace), json!(dee.id)];
    expected.sort_by_key(|id| id.to_string());
    assert_eq!(added, expected);
    assert_eq!(
        code(app.send(leave(&mo, &design)).await).await,
        (StatusCode::CONFLICT, json!("required_group"))
    );
    // Restoring a group that isn't required adds nobody.
    ok(&app, restore_group(&owner, &old)).await;
    assert_eq!(role_in(&app, &old, grace).await, None);
}

// Races: each queues requests behind a lock the test holds, then lets go.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_leave_queued_before_a_requirement_is_undone_by_it(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    app.make_member(&design, &bo, "member").await;
    let held = hold_row(&app, "groups", id_of(&design)).await;
    let leaving = send_in_background(&app, leave(&bo, &design));
    until_waiting_for_locks(&app, 1).await;
    let requiring = send_in_background(&app, require_everyone(&owner, &design));
    until_waiting_for_locks(&app, 2).await;

    held.rollback().await.unwrap();

    assert_eq!(leaving.await.unwrap().0, StatusCode::NO_CONTENT);
    let (status, answer) = requiring.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["added"], 2, "the owner, and Bo again");
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("member")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_leave_queued_after_a_requirement_is_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    app.make_member(&design, &bo, "member").await;
    let held = hold_row(&app, "groups", id_of(&design)).await;
    let requiring = send_in_background(&app, require_everyone(&owner, &design));
    until_waiting_for_locks(&app, 1).await;
    let leaving = send_in_background(&app, leave(&bo, &design));
    until_waiting_for_locks(&app, 2).await;

    held.rollback().await.unwrap();

    assert_eq!(requiring.await.unwrap().0, StatusCode::OK);
    let (status, problem) = leaving.await.unwrap();
    assert_eq!(
        (status, problem["code"].clone()),
        (StatusCode::CONFLICT, json!("required_group"))
    );
    assert_eq!(
        role_in(&app, &design, bo.id).await.as_deref(),
        Some("member")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_deactivated_while_a_requirement_waits_is_not_added(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let held = hold_row(&app, "groups", id_of(&design)).await;
    let requiring = send_in_background(&app, require_everyone(&owner, &design));
    until_waiting_for_locks(&app, 1).await;

    // The deactivation doesn't wait for the group: it's done before the requirement goes on.
    ok(
        &app,
        owner.post(&format!("/api/v1/admin/people/{}/deactivate", cy.id)),
    )
    .await;
    held.rollback().await.unwrap();

    let (status, answer) = requiring.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["added"], 1, "the owner only");
    assert_eq!(role_in(&app, &design, cy.id).await, None);
    // Reactivating them adds them.
    reactivate(&app, &owner, cy.id).await;
    assert_eq!(
        role_in(&app, &design, cy.id).await.as_deref(),
        Some("member")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn someone_deactivated_after_a_requirement_stays_in_the_group(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let cy = app.person("Cy Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    // The people console is busy, so the deactivation waits.
    let held = hold_advisory(&app, CONSOLE_LOCK.0, CONSOLE_LOCK.1).await;
    let deactivating = send_in_background(
        &app,
        owner.post(&format!("/api/v1/admin/people/{}/deactivate", cy.id)),
    );
    until_waiting_for_locks(&app, 1).await;

    // The requirement doesn't wait for the console: Cy is active, so added.
    assert_eq!(
        ok(&app, require_everyone(&owner, &design)).await["added"],
        2
    );
    held.rollback().await.unwrap();

    assert_eq!(deactivating.await.unwrap().0, StatusCode::OK);
    assert_eq!(
        role_in(&app, &design, cy.id).await.as_deref(),
        Some("member")
    );
}

/// An invite accepted while "everyone" is being set: whichever goes second sees the other, in
/// both orders, so the new person always ends up in the group.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_invite_accepted_while_everyone_is_being_set_joins_the_group(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    for (n, setting_first) in [true, false].into_iter().enumerate() {
        let design = app.group(&mo, &format!("Design {n}"), "open").await;
        let token = invite(&app, &owner, &format!("grace{n}@example.com")).await;
        // Someone else is setting a requirement: the required-groups lock is held.
        let held =
            hold_advisory(&app, required_groups::LOCK_CLASS, required_groups::LOCK_KEY).await;
        let (first, second) = if setting_first {
            let requiring = send_in_background(&app, require_everyone(&owner, &design));
            until_waiting_for_locks(&app, 1).await;
            let accepting = send_in_background(&app, accept(&token, "Grace Hopper"));
            until_waiting_for_locks(&app, 2).await;
            (requiring, accepting)
        } else {
            let accepting = send_in_background(&app, accept(&token, "Grace Hopper"));
            until_waiting_for_locks(&app, 1).await;
            let requiring = send_in_background(&app, require_everyone(&owner, &design));
            until_waiting_for_locks(&app, 2).await;
            (accepting, requiring)
        };

        held.rollback().await.unwrap();

        let (first, second) = (first.await.unwrap(), second.await.unwrap());
        assert!(
            first.0.is_success() && second.0.is_success(),
            "{first:?} {second:?}"
        );
        let grace: Uuid =
            sqlx::query_scalar("select id from users where email = $1 and status = 'active'")
                .bind(format!("grace{n}@example.com"))
                .fetch_one(&app.db)
                .await
                .unwrap();
        assert_eq!(
            role_in(&app, &design, grace).await.as_deref(),
            Some("member"),
            "setting first: {setting_first}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn two_admins_setting_different_scopes_at_once_take_turns(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let bo = app.person("Bo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    let held = hold_row(&app, "groups", id_of(&design)).await;
    let everyone = send_in_background(&app, require_everyone(&owner, &design));
    until_waiting_for_locks(&app, 1).await;
    let list = send_in_background(&app, require_people(&ada, &design, &[&bo]));
    until_waiting_for_locks(&app, 2).await;

    held.rollback().await.unwrap();

    assert_eq!(everyone.await.unwrap().0, StatusCode::OK);
    assert_eq!(list.await.unwrap().0, StatusCode::OK);
    assert_eq!(
        stored(&app, &design).await,
        Some(("people".into(), vec![bo.id]))
    );
    // What the first added stays.
    for person in [owner.id, ada.id, bo.id] {
        assert_eq!(
            role_in(&app, &design, person).await.as_deref(),
            Some("member")
        );
    }
    assert_eq!(
        app.audited("group.required_set", id_of(&design))
            .await
            .len(),
        1
    );
    assert_eq!(
        app.audited("group.required_changed", id_of(&design)).await,
        [json!({"from": "everyone", "scope": "people", "userIds": [bo.id], "added": 0})]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_waiting_requires_nothing(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    ok(&app, require_everyone(&ada, &design)).await;
    let crew = app.group(&mo, "Crew", "open").await;
    let held = hold_row(&app, "groups", id_of(&design)).await;
    let held_crew = hold_row(&app, "groups", id_of(&crew)).await;
    let stopping = send_in_background(&app, stop(&ada, &design));
    let requiring = send_in_background(&app, require_everyone(&ada, &crew));
    until_waiting_for_locks(&app, 2).await;

    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    held.rollback().await.unwrap();
    held_crew.rollback().await.unwrap();

    for waiting in [stopping, requiring] {
        let (status, problem) = waiting.await.unwrap();
        assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
    }
    assert_eq!(
        stored(&app, &design).await,
        Some(("everyone".into(), vec![]))
    );
    assert_eq!(stored(&app, &crew).await, None);
}

// Performance.

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "times requiring everyone of 3,000 people; run by hand"]
async fn requiring_everyone_of_3000_people(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mo = app.person("Mo Member", "member").await;
    let design = app.group(&mo, "Design", "open").await;
    sqlx::query(
        "insert into users (email, display_name, org_role) \
         select 'person' || n || '@example.com', 'Person ' || n, 'member' \
         from generate_series(1, 2998) as n",
    )
    .execute(&app.db)
    .await
    .unwrap();

    let started = Instant::now();
    let previewed = ok(&app, preview(&owner, &design, json!({"scope": "everyone"}))).await;
    let preview_took = started.elapsed();
    let started = Instant::now();
    let answer = ok(&app, require_everyone(&owner, &design)).await;
    let took = started.elapsed();

    assert_eq!(previewed["inScope"], 3000);
    assert_eq!(answer["added"], 2999);
    let events: i64 = sqlx::query_scalar(
        "select count(*) from realtime_outbox where kind = 'membership.changed' \
         and data->>'groupId' = $1 and user_id <> $2",
    )
    .bind(id_of(&design).to_string())
    .bind(mo.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(events, 2999);
    assert_eq!(app.audit("group.required_set").await.len(), 1);
    // Everyone added is told, but the owner, who added themselves.
    let (notified, announced): (i64, i64) = sqlx::query_as(
        "select (select count(*) from notifications \
                 where group_id = $1 and kind = 'required_group_added'), \
                (select count(*) from realtime_outbox \
                 where kind = 'notification.created' and data->>'kind' = 'required_group_added')",
    )
    .bind(id_of(&design))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!((notified, announced), (2998, 2998));
    println!("preview {preview_took:?}, requiring everyone of 3,000 people {took:?}");
}
