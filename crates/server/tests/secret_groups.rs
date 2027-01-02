//! Secret groups (Peacock, 2027-01-02): private to their members and to the organisation's
//! owners and admins.
//!
//! - **Plain members outside** a secret group meet exactly the answer of a group that doesn't
//!   exist on every endpoint that touches it, and lists, feeds and hashtag counts leave it out.
//! - **Owners and admins outside** see and read it as its members do, without joining: its page,
//!   members, posts, comments, polls and attachments, in discover, hashtags and saved posts, but
//!   not in their home feed or their groups. Opening it is audited, once an hour. Taking part
//!   answers `403` with the rule's reason until they join; joining is audited and its members
//!   are told who joined.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::StatusCode;
use common::accounts::{Call, TestApp};
use common::engagement::comment_uri;
use common::groups::{
    Person, answer, group_uri, hold_row, id_of, post_uri, send_in_background,
    until_waiting_for_locks,
};
use common::media::{PDF, media_uri};
use common::realtime::{TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// A secret group with a post (pinned, with a hashtag) and a pending join request from
/// `asker`. Going secret cancels pending requests and nobody can ask to join a secret group,
/// so the request is put in directly: probes of it then meet a request that could be decided,
/// and only the group being secret can turn them away.
async fn secret_group(app: &TestApp, admin: &Person, asker: &Person) -> (Value, Value, String) {
    let group = app.group(admin, "Skunkworks", "closed").await;
    let post = app.write(admin, &group, "Plans for #skunkworks").await;
    let (status, secret) = answer(
        app.send(admin.patch(&group_uri(&group, ""), json!({"privacy": "secret"})))
            .await,
    )
    .await;
    assert_eq!(
        (status, &secret["privacy"]),
        (StatusCode::OK, &json!("secret"))
    );
    app.send(admin.post(&post_uri(&post, "/pin"))).await;
    let request: Uuid = sqlx::query_scalar(
        "insert into group_join_requests (group_id, user_id) values ($1::uuid, $2) returning id",
    )
    .bind(secret["id"].as_str().unwrap())
    .bind(asker.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    (secret, post, request.to_string())
}

/// Every request that names the group, one of its posts or its join request, labelled.
fn calls_touching(
    outsider: &Person,
    group: &Value,
    post: &Value,
    request: &str,
    member: Uuid,
) -> Vec<(String, Call)> {
    let approve = format!("/join-requests/{request}/approve");
    let decline = format!("/join-requests/{request}/decline");
    let member_uri = format!("/members/{member}");
    let own_uri = format!("/members/{}", outsider.id);
    let group_calls = [
        ("GET", "", outsider.get(&group_uri(group, ""))),
        (
            "PATCH",
            "",
            outsider.patch(&group_uri(group, ""), json!({"name": "Mine now"})),
        ),
        (
            "POST",
            "/archive",
            outsider.post(&group_uri(group, "/archive")),
        ),
        (
            "POST",
            "/unarchive",
            outsider.post(&group_uri(group, "/unarchive")),
        ),
        ("POST", "/join", outsider.post(&group_uri(group, "/join"))),
        (
            "DELETE",
            "/join-request",
            outsider.delete(&group_uri(group, "/join-request")),
        ),
        (
            "GET",
            "/join-requests",
            outsider.get(&group_uri(group, "/join-requests")),
        ),
        ("POST", &approve, outsider.post(&group_uri(group, &approve))),
        ("POST", &decline, outsider.post(&group_uri(group, &decline))),
        (
            "GET",
            "/members",
            outsider.get(&group_uri(group, "/members")),
        ),
        (
            "POST",
            "/members",
            outsider
                .post(&group_uri(group, "/members"))
                .json(json!({"userIds": [outsider.id]})),
        ),
        (
            "PATCH",
            &member_uri,
            outsider.patch(&group_uri(group, &member_uri), json!({"role": "member"})),
        ),
        (
            "DELETE",
            &member_uri,
            outsider.delete(&group_uri(group, &member_uri)),
        ),
        (
            "DELETE",
            &own_uri,
            outsider.delete(&group_uri(group, &own_uri)),
        ),
        ("GET", "/posts", outsider.get(&group_uri(group, "/posts"))),
        (
            "POST",
            "/posts",
            outsider
                .post(&group_uri(group, "/posts"))
                .json(json!({"body": "Let me in"})),
        ),
    ]
    .into_iter()
    .map(|(method, rest, call)| (format!("{method} /groups/{{id}}{rest}"), call));
    let post_calls = [
        ("GET", "", outsider.get(&post_uri(post, ""))),
        (
            "PATCH",
            "",
            outsider.patch(&post_uri(post, ""), json!({"body": "Edited"})),
        ),
        ("DELETE", "", outsider.delete(&post_uri(post, ""))),
        ("POST", "/pin", outsider.post(&post_uri(post, "/pin"))),
        ("DELETE", "/pin", outsider.delete(&post_uri(post, "/pin"))),
    ]
    .into_iter()
    .map(|(method, rest, call)| (format!("{method} /posts/{{id}}{rest}"), call));
    let seen = (
        "POST /feed/seen".to_owned(),
        outsider
            .post("/api/v1/feed/seen")
            .json(json!({"postId": post["id"]})),
    );
    group_calls.chain(post_calls).chain([seen]).collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_endpoint_answers_404_to_members_outside(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let asker = app.person("Asa", "member").await;
    let otto = app.person("Otto", "member").await;
    let colleague = app.person("Grace", "member").await;
    let (group, post, request) = secret_group(&app, &ada, &asker).await;
    app.make_member(&group, &colleague, "member").await;
    let not_found = answer(
        app.send(owner.get(&format!("/api/v1/groups/{}", Uuid::now_v7())))
            .await,
    )
    .await;
    assert_eq!(not_found.0, StatusCode::NOT_FOUND);

    for outsider in [&asker, &otto] {
        for (label, call) in calls_touching(outsider, &group, &post, &request, colleague.id) {
            let (status, problem) = answer(app.send(call).await).await;
            assert_eq!((status, &problem), (not_found.0, &not_found.1), "{label}");
        }
    }
    // Nothing changed behind the 404s.
    let (status, seen_by_member) = answer(app.send(ada.get(&group_uri(&group, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen_by_member["name"], "Skunkworks");
    assert_eq!(seen_by_member["memberCount"], 2);
    assert_eq!(seen_by_member["archivedAt"], Value::Null);
    let (_, posts) = answer(app.send(colleague.get(&group_uri(&group, "/posts"))).await).await;
    assert_eq!(posts["pinned"][0]["body"], "Plans for #skunkworks");
    let status: String =
        sqlx::query_scalar("select status from group_join_requests where id = $1::uuid")
            .bind(&request)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(status, "pending", "no outsider approved or declined it");
}

/// A group of `privacy` run by `ada`, with `grace` a member, a poll (voted in, reacted to and
/// pinned), a comment on it, and a post with a file attached.
struct Inside {
    group: Value,
    poll: Value,
    comment: Value,
    report: Value,
}

async fn inside(app: &TestApp, ada: &Person, grace: &Person, privacy: &str) -> Inside {
    let group = app.group(ada, &format!("A {privacy} group"), privacy).await;
    app.make_member(&group, grace, "member").await;
    let poll = app
        .write_poll(
            ada,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    let option = &poll["poll"]["options"][0]["id"];
    for call in [
        grace.put(
            &post_uri(&poll, "/poll/votes"),
            json!({"optionIds": [option]}),
        ),
        grace.put(&post_uri(&poll, "/reaction"), json!({"type": "like"})),
        ada.post(&post_uri(&poll, "/pin")),
    ] {
        let response = app.send(call).await;
        assert!(response.status().is_success(), "{}", response.status());
    }
    let comment = app.comment(grace, &poll, "Pizza, surely").await;
    let report = app.upload(ada, "report.pdf", PDF).await;
    let (status, post) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "The report", "attachments": [{"id": report["id"]}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    Inside {
        group,
        poll,
        comment,
        report,
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_read_a_secret_group_as_its_members_do(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;

    for privacy in ["secret", "closed"] {
        let it = inside(&app, &ada, &grace, privacy).await;
        let option = it.poll["poll"]["options"][0]["id"].as_str().unwrap();
        for reader in [&owner, &admin] {
            let (status, group) =
                answer(app.send(reader.get(&group_uri(&it.group, ""))).await).await;
            assert_eq!(status, StatusCode::OK, "{privacy}: {group}");
            assert_eq!(group["name"], format!("A {privacy} group"));
            assert_eq!(group["memberCount"], 2);
            assert_eq!(group["viewerRole"], Value::Null, "{privacy}: not a member");
            assert_eq!(
                group["viewer"],
                json!({
                    "pendingRequest": false, "canPost": false, "canEdit": false,
                    "canArchive": true, "canManageMembers": false, "canChangeRoles": false,
                    "canJoin": true, "canRequest": false, "canLeave": false,
                    "isRequired": false,
                }),
                "{privacy}: reads, joins, archives as oversight; takes no part"
            );
            let (status, members) = answer(
                app.send(reader.get(&group_uri(&it.group, "/members")))
                    .await,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            let names: Vec<&str> = members["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|member| member["user"]["displayName"].as_str().unwrap())
                .collect();
            assert_eq!(names, ["Ada", "Grace"], "{privacy}");
            let (status, feed) =
                answer(app.send(reader.get(&group_uri(&it.group, "/posts"))).await).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(
                feed["pinned"][0]["id"], it.poll["id"],
                "{privacy}: the pinned poll"
            );
            assert_eq!(feed["items"][0]["body"], "The report", "{privacy}");
            let (status, post) = answer(app.send(reader.get(&post_uri(&it.poll, ""))).await).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(
                post["poll"]["options"][0]["voteCount"], 1,
                "{privacy}: the results: {post}"
            );
            assert_eq!(post["reactions"]["total"], 1);
            for (label, uri, count) in [
                ("comments", post_uri(&it.poll, "/comments"), 1),
                ("reactions", post_uri(&it.poll, "/reactions"), 1),
                (
                    "comment reactions",
                    comment_uri(&it.comment, "/reactions"),
                    0,
                ),
                ("replies", comment_uri(&it.comment, "/replies"), 0),
                (
                    "voters",
                    post_uri(&it.poll, &format!("/poll/options/{option}/voters")),
                    1,
                ),
            ] {
                let (status, page) = answer(app.send(reader.get(&uri)).await).await;
                assert_eq!(status, StatusCode::OK, "{privacy} {label}: {page}");
                assert_eq!(
                    page["items"].as_array().map(Vec::len),
                    Some(count),
                    "{privacy} {label}: {page}"
                );
            }
            let served = app.send(reader.get(&media_uri(&it.report, "full"))).await;
            assert_eq!(served.status(), StatusCode::OK, "{privacy}: the attachment");
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_outside_take_part_only_after_joining(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;

    for privacy in ["secret", "closed"] {
        let it = inside(&app, &ada, &grace, privacy).await;
        let option = it.poll["poll"]["options"][0]["id"].clone();
        for person in [&owner, &admin] {
            let refused = [
                (
                    "post",
                    person
                        .post(&group_uri(&it.group, "/posts"))
                        .json(json!({"body": "Hello"})),
                    "Join the group to post in it.",
                ),
                (
                    "comment",
                    person
                        .post(&post_uri(&it.poll, "/comments"))
                        .json(json!({"body": "Hello"})),
                    "Only the group's members can comment.",
                ),
                (
                    "react",
                    person.put(&post_uri(&it.poll, "/reaction"), json!({"type": "like"})),
                    "Only the group's members can react.",
                ),
                (
                    "vote",
                    person.put(
                        &post_uri(&it.poll, "/poll/votes"),
                        json!({"optionIds": [option]}),
                    ),
                    "Only the group's members can vote.",
                ),
                (
                    "pin",
                    person.delete(&post_uri(&it.poll, "/pin")),
                    "Only the group's admins and moderators can pin posts.",
                ),
                (
                    "seen by",
                    person.get(&post_uri(&it.poll, "/seen-by")),
                    "Only the post's author and the group's admins and moderators can see who \
                     has seen it.",
                ),
                (
                    "settings",
                    person.patch(&group_uri(&it.group, ""), json!({"name": "Mine"})),
                    "Only the group's admins can change its settings.",
                ),
                (
                    "add members",
                    person
                        .post(&group_uri(&it.group, "/members"))
                        .json(json!({"userIds": [person.id]})),
                    "Only the group's admins and moderators can manage its members.",
                ),
                (
                    "join requests",
                    person.get(&group_uri(&it.group, "/join-requests")),
                    "Only the group's admins and moderators can manage its members.",
                ),
                (
                    "change a role",
                    person.patch(
                        &group_uri(&it.group, &format!("/members/{}", grace.id)),
                        json!({"role": "moderator"}),
                    ),
                    "Only the group's admins can change roles.",
                ),
                (
                    "remove a member",
                    person.delete(&group_uri(&it.group, &format!("/members/{}", grace.id))),
                    "Group admins can remove anyone; moderators can remove members only.",
                ),
                (
                    "close the poll",
                    person.post(&post_uri(&it.poll, "/poll/close")),
                    "Only the post's author and the group's admins and moderators can close its \
                     poll.",
                ),
                (
                    "delete someone else's post",
                    person.delete(&post_uri(&it.poll, "")),
                    "Only its author and the group's admins and moderators can delete a post.",
                ),
                (
                    "delete someone else's comment",
                    person.delete(&comment_uri(&it.comment, "")),
                    "Only its author and the group's admins and moderators can delete a comment.",
                ),
            ];
            for (label, call, why) in refused {
                let (status, problem) = answer(app.send(call).await).await;
                assert_eq!(
                    (status, &problem["code"], &problem["detail"]),
                    (StatusCode::FORBIDDEN, &json!("forbidden"), &json!(why)),
                    "{privacy}, {label}: {problem}"
                );
            }
        }
        let (status, _) = answer(app.send(admin.post(&group_uri(&it.group, "/join"))).await).await;
        assert_eq!(status, StatusCode::OK);
        let (status, post) = answer(
            app.send(
                admin
                    .post(&group_uri(&it.group, "/posts"))
                    .json(json!({"body": "Hello, I'm in"})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{privacy}: {post}");
        let (status, comment) = answer(
            app.send(
                admin
                    .post(&post_uri(&it.poll, "/comments"))
                    .json(json!({"body": "Pizza"})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{privacy}: {comment}");
    }
}

/// The notifications `person` has of `kind`, newest first.
async fn notified(app: &TestApp, person: &Person, kind: &str) -> Vec<Value> {
    let (status, page) = answer(app.send(person.get("/api/v1/me/notifications")).await).await;
    assert_eq!(status, StatusCode::OK);
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] == kind)
        .cloned()
        .collect()
}

#[sqlx::test]
async fn an_org_admin_joining_a_secret_group_is_audited_and_its_members_are_told(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let gone = app.person("Gus", "member").await;
    let otto = app.person("Otto", "member").await;
    let group = app.group(&ada, "Board", "secret").await;
    app.make_member(&group, &grace, "member").await;
    app.make_member(&group, &gone, "member").await;
    app.deactivate(&gone).await;
    let sample: Uuid = sqlx::query_scalar(
        "insert into users (email, display_name, org_role, is_sample) \
         values ('sample@example.com', 'Sam Sample', 'member', true) returning id",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    sqlx::query("insert into group_members (group_id, user_id, role) values ($1, $2, 'member')")
        .bind(id_of(&group))
        .bind(sample)
        .execute(&app.db)
        .await
        .unwrap();
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut graces = server.ready(&grace).await;

    let (status, joined) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;

    assert_eq!(status, StatusCode::OK, "{joined}");
    assert_eq!(joined["request"], Value::Null);
    assert_eq!(joined["group"]["viewerRole"], "member");
    assert_eq!(joined["group"]["viewer"]["canJoin"], false);
    assert_eq!(joined["group"]["viewer"]["canPost"], true);
    assert_eq!(
        app.audited("group.joined_as_org_admin", id_of(&group))
            .await,
        [json!({"orgRole": "admin", "role": "member", "requestId": null, "privacy": "secret"})]
    );
    for socket in [&mut adas, &mut graces] {
        assert_eq!(
            socket.event("notification.created").await["kind"],
            "org_admin_joined"
        );
    }
    for member in [&ada, &grace] {
        let told = notified(&app, member, "org_admin_joined").await;
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(told[0]["actor"]["id"], json!(admin.id));
        assert_eq!(
            told[0]["group"],
            json!({"id": group["id"], "name": "Board", "privacy": "secret"})
        );
        assert_eq!(
            (
                &told[0]["postId"],
                &told[0]["commentId"],
                &told[0]["excerpt"]
            ),
            (&Value::Null, &Value::Null, &Value::Null)
        );
    }
    let (_, counts) = answer(app.send(grace.get("/api/v1/me/unread-counts")).await).await;
    assert_eq!(counts["notifications"], 1);
    for nobody in [&admin, &owner, &otto] {
        assert!(notified(&app, nobody, "org_admin_joined").await.is_empty());
    }
    for (person, why) in [
        (gone.id, "deactivated people aren't told"),
        (sample, "sample people are never told"),
    ] {
        let told: i64 =
            sqlx::query_scalar("select count(*) from notifications where recipient_id = $1")
                .bind(person)
                .fetch_one(&app.db)
                .await
                .unwrap();
        assert_eq!(told, 0, "{why}");
    }
    // The member list shows them as any member.
    let (_, members) = answer(app.send(ada.get(&group_uri(&group, "/members"))).await).await;
    assert!(
        members["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|member| member["user"]["id"] == json!(admin.id) && member["role"] == "member"),
        "{members}"
    );

    // Joining again as a member changes nothing.
    let (status, _) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(app.audit("group.joined_as_org_admin").await.len(), 1);
    assert_eq!(notified(&app, &ada, "org_admin_joined").await.len(), 1);

    // Leaving, then joining again, is a new entry and a new notification.
    let left = app
        .send(admin.delete(&group_uri(&group, &format!("/members/{}", admin.id))))
        .await;
    assert_eq!(left.status(), StatusCode::NO_CONTENT);
    let (status, _) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(app.audit("group.joined_as_org_admin").await.len(), 2);
    assert_eq!(notified(&app, &ada, "org_admin_joined").await.len(), 2);
    server.shut_down().await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn joining_a_closed_group_as_org_admin_tells_nobody(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "closed").await;

    let (status, joined) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;

    assert_eq!(status, StatusCode::OK, "{joined}");
    assert_eq!(joined["group"]["viewerRole"], "member");
    assert_eq!(
        app.audited("group.joined_as_org_admin", id_of(&group))
            .await,
        [json!({"orgRole": "admin", "role": "member", "requestId": null, "privacy": "closed"})]
    );
    assert!(notified(&app, &ada, "org_admin_joined").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_admin_demoted_while_joining_a_secret_group_gets_404(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Board", "secret").await;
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

    let (status, problem) = joining.await.unwrap();
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::NOT_FOUND, &json!("not_found"))
    );
    assert!(app.audit("group.joined_as_org_admin").await.is_empty());
    let (_, seen) = answer(app.send(ada.get(&group_uri(&group, ""))).await).await;
    assert_eq!(seen["memberCount"], 1, "nothing written");
    assert!(notified(&app, &ada, "org_admin_joined").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_still_cant_join_archived_secret_groups(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Old board", "secret").await;
    let response = app.send(ada.post(&group_uri(&group, "/archive"))).await;
    assert_eq!(response.status(), StatusCode::OK);

    let (status, problem) = answer(app.send(owner.post(&group_uri(&group, "/join"))).await).await;

    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::CONFLICT, &json!("group_archived"))
    );
    assert!(app.audit("group.joined_as_org_admin").await.is_empty());
}

/// The names of a list's `items`.
fn names(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["name"].as_str().unwrap())
        .collect()
}

/// The bodies of a list's `items`.
fn bodies(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|post| post["body"].as_str().unwrap())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn lists_feeds_and_hashtags_leave_secret_groups_out_for_members_outside(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let asker = app.person("Asa", "member").await;
    let (group, post, _request) = secret_group(&app, &ada, &asker).await;
    let open = app.group(&ada, "Open", "open").await;
    app.write(&ada, &open, "Open #skunkworks").await;
    // Saved while it could be read, say.
    sqlx::query("insert into saved_posts (user_id, post_id) values ($1, $2)")
        .bind(asker.id)
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();

    let (_, discover) = answer(app.send(asker.get("/api/v1/groups?scope=discover")).await).await;
    assert_eq!(names(&discover), ["Open"]);
    let (_, searched) = answer(
        app.send(asker.get("/api/v1/groups?scope=discover&q=skunk"))
            .await,
    )
    .await;
    assert_eq!(searched["items"], json!([]));
    let (_, feed) = answer(app.send(asker.get("/api/v1/feed")).await).await;
    assert!(
        feed["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|post| post["group"]["id"] != group["id"]),
        "{feed}"
    );
    let (_, tagged) = answer(
        app.send(asker.get("/api/v1/hashtags/skunkworks/posts"))
            .await,
    )
    .await;
    assert_eq!(bodies(&tagged), ["Open #skunkworks"]);
    let (_, counts) = answer(app.send(asker.get("/api/v1/hashtags?q=skunk")).await).await;
    assert_eq!(
        counts["items"],
        json!([{"tag": "skunkworks", "postCount": 1}])
    );
    let (_, saved) = answer(app.send(asker.get("/api/v1/me/saved-posts")).await).await;
    assert_eq!(saved["items"], json!([]));

    let (_, counts) = answer(app.send(ada.get("/api/v1/hashtags?q=skunk")).await).await;
    assert_eq!(
        counts["items"],
        json!([{"tag": "skunkworks", "postCount": 2}])
    );
    let (_, mine) = answer(app.send(ada.get("/api/v1/groups?scope=mine")).await).await;
    assert!(
        mine["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == group["id"])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_find_secret_groups_in_discover_hashtags_and_saved_but_not_their_feed(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let asker = app.person("Asa", "member").await;
    let (group, post, _request) = secret_group(&app, &ada, &asker).await;
    let closed = app.group(&ada, "Closed", "closed").await;
    app.write(&ada, &closed, "Closed #skunkworks").await;
    let open = app.group(&ada, "Open", "open").await;
    app.write(&ada, &open, "Open #skunkworks").await;

    for reader in [&owner, &admin] {
        let (_, discover) =
            answer(app.send(reader.get("/api/v1/groups?scope=discover")).await).await;
        assert_eq!(names(&discover), ["Closed", "Open", "Skunkworks"]);
        let shown = discover["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|shown| shown["id"] == group["id"])
            .unwrap();
        assert_eq!(
            (&shown["privacy"], &shown["memberCount"]),
            (&json!("secret"), &json!(1)),
            "marked secret"
        );
        let (_, searched) = answer(
            app.send(reader.get("/api/v1/groups?scope=discover&q=skunk"))
                .await,
        )
        .await;
        assert_eq!(names(&searched), ["Skunkworks"]);
        let (_, tagged) = answer(
            app.send(reader.get("/api/v1/hashtags/skunkworks/posts"))
                .await,
        )
        .await;
        assert_eq!(
            bodies(&tagged),
            [
                "Open #skunkworks",
                "Closed #skunkworks",
                "Plans for #skunkworks"
            ]
        );
        let (_, counts) = answer(app.send(reader.get("/api/v1/hashtags?q=skunk")).await).await;
        assert_eq!(
            counts["items"],
            json!([{"tag": "skunkworks", "postCount": 3}])
        );
        let saving = app
            .send(reader.put(&post_uri(&post, "/save"), json!({})))
            .await;
        assert!(saving.status().is_success(), "{}", saving.status());
        let (_, saved) = answer(app.send(reader.get("/api/v1/me/saved-posts")).await).await;
        assert_eq!(bodies(&saved), ["Plans for #skunkworks"]);
        // Not their home feed, nor their groups: they aren't in them.
        let (_, feed) = answer(app.send(reader.get("/api/v1/feed")).await).await;
        assert!(
            feed["items"].as_array().unwrap().iter().all(|post| {
                post["group"]["id"] != group["id"] && post["group"]["id"] != closed["id"]
            }),
            "{feed}"
        );
        let (_, mine) = answer(app.send(reader.get("/api/v1/groups?scope=mine")).await).await;
        assert!(
            mine["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|g| g["id"] != group["id"]),
            "{mine}"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn org_admins_keep_reading_after_leaving(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Board", "secret").await;
    app.write(&ada, &group, "Minutes").await;
    let (status, _) = answer(app.send(admin.post(&group_uri(&group, "/join"))).await).await;
    assert_eq!(status, StatusCode::OK);

    let left = app
        .send(admin.delete(&group_uri(&group, &format!("/members/{}", admin.id))))
        .await;
    assert_eq!(left.status(), StatusCode::NO_CONTENT);

    let (status, seen) = answer(app.send(admin.get(&group_uri(&group, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&seen["viewerRole"], &seen["viewer"]["canJoin"]),
        (&Value::Null, &json!(true))
    );
    let (status, posts) = answer(app.send(admin.get(&group_uri(&group, "/posts"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bodies(&posts), ["Minutes"]);
    assert!(
        app.audit("group.member_removed").await.is_empty(),
        "leaving isn't audited, as for anyone"
    );
}

// Reading a secret group is audited (the owner's answer to the plan's open question 5).

/// The `group.read_as_org_admin` entries about `group`, oldest first: who read it, and details.
async fn reads_of(app: &TestApp, group: &Value) -> Vec<(Option<Uuid>, Value)> {
    app.audit("group.read_as_org_admin")
        .await
        .into_iter()
        .filter(|entry| entry.target_type == "group" && entry.target_id == Some(id_of(group)))
        .map(|entry| (entry.actor_user_id, entry.details))
        .collect()
}

/// Moves every audit entry an hour and a minute into the past, as if that long had gone by.
async fn an_hour_goes_by(app: &TestApp) {
    sqlx::query("update audit_log set created_at = created_at - interval '61 minutes'")
        .execute(&app.db)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reading_a_secret_group_as_org_admin_is_audited_once_an_hour(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let it = inside(&app, &ada, &grace, "secret").await;
    let opening = [
        ("the group page", group_uri(&it.group, "")),
        ("its feed", group_uri(&it.group, "/posts")),
        ("a post, by link", post_uri(&it.poll, "")),
        ("a post's comments", post_uri(&it.poll, "/comments")),
        ("a comment's thread", comment_uri(&it.comment, "/replies")),
        ("its members", group_uri(&it.group, "/members")),
    ];
    let read = json!({"orgRole": "admin", "privacy": "secret"});

    // Each way of opening the group counts, and the first read of an hour is recorded.
    for (label, uri) in &opening {
        let (status, _) = answer(app.send(admin.get(uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{label}");
        assert_eq!(
            reads_of(&app, &it.group).await,
            [(Some(admin.id), read.clone())],
            "{label}"
        );
        an_hour_goes_by(&app).await;
        sqlx::query("delete from audit_log where action = 'group.read_as_org_admin'")
            .execute(&app.db)
            .await
            .unwrap();
    }

    // Within the hour, reading again, any way, writes nothing.
    for (label, uri) in &opening {
        let (status, _) = answer(app.send(admin.get(uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{label}");
    }
    assert_eq!(reads_of(&app, &it.group).await.len(), 1);
    // Someone else's read is their own entry.
    let (status, _) = answer(app.send(owner.get(&group_uri(&it.group, ""))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        reads_of(&app, &it.group).await,
        [
            (Some(admin.id), read.clone()),
            (
                Some(owner.id),
                json!({"orgRole": "owner", "privacy": "secret"})
            ),
        ]
    );

    // An hour later, a new one.
    an_hour_goes_by(&app).await;
    let (status, _) = answer(app.send(admin.get(&group_uri(&it.group, "/posts"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reads_of(&app, &it.group).await.len(), 3);

    // Two reads at once write one entry.
    an_hour_goes_by(&app).await;
    let (first, second) = tokio::join!(
        app.send(admin.get(&group_uri(&it.group, ""))),
        app.send(admin.get(&post_uri(&it.poll, ""))),
    );
    assert_eq!(
        (first.status(), second.status()),
        (StatusCode::OK, StatusCode::OK)
    );
    assert_eq!(reads_of(&app, &it.group).await.len(), 4);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_and_closed_groups_reads_are_not_audited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Priya", "admin").await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let secret = inside(&app, &ada, &grace, "secret").await;
    let closed = inside(&app, &ada, &grace, "closed").await;
    // An admin who is a member of the secret group reads it as a member.
    app.make_member(&secret.group, &admin, "member").await;

    for (reader, it) in [
        (&ada, &secret),
        (&grace, &secret),
        (&admin, &secret),
        (&owner, &closed),
        (&admin, &closed),
    ] {
        for uri in [
            group_uri(&it.group, ""),
            group_uri(&it.group, "/posts"),
            group_uri(&it.group, "/members"),
            post_uri(&it.poll, ""),
            post_uri(&it.poll, "/comments"),
        ] {
            let (status, _) = answer(app.send(reader.get(&uri)).await).await;
            assert_eq!(status, StatusCode::OK, "{uri}");
        }
    }
    assert!(app.audit("group.read_as_org_admin").await.is_empty());
    // Refused reads aren't either: an outsider gets 404 and nothing is written.
    let otto = app.person("Otto", "member").await;
    let (status, _) = answer(app.send(otto.get(&group_uri(&secret.group, ""))).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(app.audit("group.read_as_org_admin").await.is_empty());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn search_results_arent_audited_but_hashtag_feeds_saved_and_member_lists_are(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let asker = app.person("Asa", "member").await;
    let (group, post, _request) = secret_group(&app, &ada, &asker).await;
    let other = app.group(&ada, "Lighthouse", "secret").await;
    app.write(&ada, &other, "More #skunkworks").await;
    let closed = app.group(&ada, "Open books", "closed").await;
    app.write(&ada, &closed, "Closed #skunkworks").await;

    // Search shows snippets, not the posts: it isn't reading the group.
    let (status, found) = answer(app.send(owner.get("/api/v1/search?q=plans")).await).await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert!(
        found["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|result| result["post"]["group"]["id"] == group["id"]),
        "the secret group's post is found: {found}"
    );
    for uri in [
        "/api/v1/search?q=skunkworks",
        "/api/v1/search/typeahead?q=skunk",
        "/api/v1/groups?scope=discover",
        "/api/v1/admin/groups",
    ] {
        let (status, _) = answer(app.send(owner.get(uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
    }
    assert!(app.audit("group.read_as_org_admin").await.is_empty());

    // A hashtag's feed shows whole posts: each secret group on the page is read, once, and the
    // closed group isn't recorded.
    let read = json!({"orgRole": "owner", "privacy": "secret"});
    let (status, page) = answer(
        app.send(owner.get("/api/v1/hashtags/skunkworks/posts"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page["items"].as_array().unwrap().len(), 3, "{page}");
    assert_eq!(
        reads_of(&app, &group).await,
        [(Some(owner.id), read.clone())]
    );
    assert_eq!(
        reads_of(&app, &other).await,
        [(Some(owner.id), read.clone())]
    );
    assert_eq!(app.audit("group.read_as_org_admin").await.len(), 2);
    // Every page counts, within the hour's one entry.
    let (status, _) = answer(
        app.send(owner.get("/api/v1/hashtags/skunkworks/posts?limit=1"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(app.audit("group.read_as_org_admin").await.len(), 2);

    // So does Saved, and the member list.
    for (label, uri) in [
        ("Saved", "/api/v1/me/saved-posts".to_owned()),
        ("the members", group_uri(&group, "/members")),
    ] {
        an_hour_goes_by(&app).await;
        sqlx::query("delete from audit_log where action = 'group.read_as_org_admin'")
            .execute(&app.db)
            .await
            .unwrap();
        if label == "Saved" {
            let response = app
                .send(owner.put(&post_uri(&post, "/save"), json!({})))
                .await;
            assert_eq!(response.status(), StatusCode::OK);
            assert!(
                app.audit("group.read_as_org_admin").await.is_empty(),
                "saving needs the post's ID from a read that was"
            );
        }
        let (status, _) = answer(app.send(owner.get(&uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{label}");
        assert_eq!(
            reads_of(&app, &group).await,
            [(Some(owner.id), read.clone())],
            "{label}"
        );
    }
}
