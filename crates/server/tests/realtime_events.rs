//! The realtime stream's events over real sockets: what each write sends, who receives it, and
//! resuming.

mod common;

use std::collections::HashSet;
use std::time::Duration;

use axum::http::StatusCode;
use beacon_server::jobs;
use beacon_server::realtime::Limits;
use common::engagement::{comment_uri, counts, from_now};
use common::groups::{Person, answer, group_uri, id_of, post_uri};
use common::realtime::{Read, TestServer, app_with, test_limits};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Sends `call` as the test app would, asserting `status`; returns the body.
async fn ok(
    app: &common::accounts::TestApp,
    call: common::accounts::Call,
    status: StatusCode,
) -> Value {
    let (got, body) = answer(app.send(call).await).await;
    assert_eq!(got, status, "{body}");
    body
}

/// Writes a post nobody else needs, as a marker: the next event must be about it.
async fn marker(app: &common::accounts::TestApp, by: &Person, group: &Value) -> Value {
    app.write(by, group, "Marker").await
}

#[sqlx::test]
async fn posts_send_created_updated_and_deleted(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let reader = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&reader).await;

    let post = app.write(&owner, &group, "Hello").await;
    let created = socket.event("post.created").await;
    ok(
        &app,
        owner.patch(&post_uri(&post, ""), json!({"body": "Hello!"})),
        StatusCode::OK,
    )
    .await;
    let edited = socket.event("post.updated").await;
    ok(&app, owner.post(&post_uri(&post, "/pin")), StatusCode::OK).await;
    let pinned = socket.event("post.updated").await;
    ok(&app, owner.delete(&post_uri(&post, "/pin")), StatusCode::OK).await;
    socket.event("post.updated").await;
    ok(
        &app,
        owner.delete(&post_uri(&post, "")),
        StatusCode::NO_CONTENT,
    )
    .await;
    let deleted = socket.event("post.deleted").await;

    let (post_id, group_id) = (id_of(&post), id_of(&group));
    assert_eq!(
        created,
        json!({"postId": post_id, "groupId": group_id, "authorId": owner.id})
    );
    for data in [edited, pinned, deleted] {
        assert_eq!(data, json!({"postId": post_id, "groupId": group_id}));
    }
}

#[sqlx::test]
async fn writes_that_change_nothing_send_nothing(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let reader = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    app.make_member(&group, &reader, "member").await;
    let post = app.write(&owner, &group, "Hello").await;
    let comment = app.comment(&owner, &post, "First").await;
    ok(
        &app,
        reader.put(&post_uri(&post, "/reaction"), json!({"type": "like"})),
        StatusCode::OK,
    )
    .await;
    ok(&app, owner.post(&post_uri(&post, "/pin")), StatusCode::OK).await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&reader).await;

    // The same body, the same pin, the same reaction, an edit with the same comment.
    ok(
        &app,
        owner.patch(&post_uri(&post, ""), json!({"body": "Hello"})),
        StatusCode::OK,
    )
    .await;
    ok(&app, owner.post(&post_uri(&post, "/pin")), StatusCode::OK).await;
    ok(
        &app,
        reader.put(&post_uri(&post, "/reaction"), json!({"type": "like"})),
        StatusCode::OK,
    )
    .await;
    ok(
        &app,
        owner.patch(&comment_uri(&comment, ""), json!({"body": "First"})),
        StatusCode::OK,
    )
    .await;
    ok(
        &app,
        owner.delete(&comment_uri(&comment, "/reaction")),
        StatusCode::OK,
    )
    .await;
    // A change that rolls back never reaches the outbox's readers.
    let mut rolled_back = app.db.begin().await.unwrap();
    sqlx::query(
        "insert into realtime_outbox (group_id, kind, data) \
         values ($1, 'post.deleted', jsonb_build_object('postId', $2::uuid))",
    )
    .bind(id_of(&group))
    .bind(id_of(&post))
    .execute(&mut *rolled_back)
    .await
    .unwrap();
    rolled_back.rollback().await.unwrap();
    app.state.realtime().wake();
    let marker = marker(&app, &owner, &group).await;

    assert_eq!(socket.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn comments_send_their_events_with_the_posts_comment_count(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let reader = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let post = app.write(&owner, &group, "Hello").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&reader).await;

    let comment = app.comment(&owner, &post, "First").await;
    let created = socket.event("comment.created").await;
    let reply = ok(
        &app,
        owner
            .post(&post_uri(&post, "/comments"))
            .json(json!({"body": "Reply", "parentId": comment["id"]})),
        StatusCode::CREATED,
    )
    .await;
    let replied = socket.event("comment.created").await;
    ok(
        &app,
        owner.patch(&comment_uri(&reply, ""), json!({"body": "Edited"})),
        StatusCode::OK,
    )
    .await;
    let edited = socket.event("comment.updated").await;
    ok(
        &app,
        owner.delete(&comment_uri(&comment, "")),
        StatusCode::NO_CONTENT,
    )
    .await;
    let deleted = socket.event("comment.deleted").await;

    let (post_id, group_id) = (id_of(&post), id_of(&group));
    assert_eq!(
        created,
        json!({
            "commentId": comment["id"], "postId": post_id, "groupId": group_id,
            "parentId": null, "authorId": owner.id, "commentCount": 1,
        })
    );
    assert_eq!(
        replied,
        json!({
            "commentId": reply["id"], "postId": post_id, "groupId": group_id,
            "parentId": comment["id"], "authorId": owner.id, "commentCount": 2,
        })
    );
    assert_eq!(
        edited,
        json!({"commentId": reply["id"], "postId": post_id, "groupId": group_id})
    );
    // Deleting the top-level comment hides its reply too.
    assert_eq!(
        deleted,
        json!({
            "commentId": comment["id"], "postId": post_id, "groupId": group_id,
            "commentCount": 0, "removedByModerator": false,
        })
    );
}

#[sqlx::test]
async fn reactions_send_the_counts_without_anyones_own(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let reader = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let post = app.write(&owner, &group, "Hello").await;
    let comment = app.comment(&owner, &post, "First").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&reader).await;

    ok(
        &app,
        owner.put(&post_uri(&post, "/reaction"), json!({"type": "like"})),
        StatusCode::OK,
    )
    .await;
    let liked = socket.event("reactions.changed").await;
    ok(
        &app,
        owner.put(&post_uri(&post, "/reaction"), json!({"type": "love"})),
        StatusCode::OK,
    )
    .await;
    let loved = socket.event("reactions.changed").await;
    ok(
        &app,
        owner.delete(&post_uri(&post, "/reaction")),
        StatusCode::OK,
    )
    .await;
    let removed = socket.event("reactions.changed").await;
    ok(
        &app,
        owner.put(
            &comment_uri(&comment, "/reaction"),
            json!({"type": "funny"}),
        ),
        StatusCode::OK,
    )
    .await;
    let on_comment = socket.event("reactions.changed").await;

    let (post_id, group_id) = (id_of(&post), id_of(&group));
    let expect = |comment: Value, reactions: &[(&str, i64)], total: i64, recent: Value| {
        json!({
            "postId": post_id, "commentId": comment, "groupId": group_id,
            "counts": counts(reactions), "total": total, "recent": recent,
        })
    };
    // A post's carry its last reactors, as `Post.reactions.recent`; a comment's carry none.
    let owner_face = json!([post["author"]]);
    assert_eq!(
        liked,
        expect(Value::Null, &[("like", 1)], 1, owner_face.clone())
    );
    assert_eq!(loved, expect(Value::Null, &[("love", 1)], 1, owner_face));
    assert_eq!(removed, expect(Value::Null, &[], 0, json!([])));
    assert_eq!(
        on_comment,
        expect(comment["id"].clone(), &[("funny", 1)], 1, Value::Null)
    );
}

#[sqlx::test]
async fn merged_reaction_changes_carry_the_faces_as_they_are_at_delivery(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    app.make_member(&group, &ada, "member").await;
    app.make_member(&group, &bea, "member").await;
    let post = app.write(&owner, &group, "Hello").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&owner).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    // Two quick reactions, while the owner is away: replay merges them into one event.
    ok(
        &app,
        ada.put(&post_uri(&post, "/reaction"), json!({"type": "like"})),
        StatusCode::OK,
    )
    .await;
    let newest = ok(
        &app,
        bea.put(&post_uri(&post, "/reaction"), json!({"type": "love"})),
        StatusCode::OK,
    )
    .await;
    server.caught_up().await;
    let mut socket = server.connect_after(&owner, Some(&cursor)).await;

    let changed = socket.expect("reactions.changed").await["data"].clone();
    assert_eq!(changed["total"], 2);
    let faces: Vec<Value> = changed["recent"]
        .as_array()
        .unwrap()
        .iter()
        .map(|person| person["id"].clone())
        .collect();
    assert_eq!(faces, [json!(bea.id), json!(ada.id)], "newest first");
    assert_eq!(
        changed["recent"], newest["recent"],
        "the faces as they are at delivery, as the last answer gave them"
    );
    socket.expect("ready").await;
}

#[sqlx::test]
async fn polls_send_their_results(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let reader = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let post = ok(
        &app,
        owner
            .post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Lunch?", "poll": {"options": ["Pizza", "Salad"]}})),
        StatusCode::CREATED,
    )
    .await;
    let options: Vec<Value> = post["poll"]["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|option| option["id"].clone())
        .collect();
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&reader).await;

    ok(
        &app,
        owner.put(
            &post_uri(&post, "/poll/votes"),
            json!({"optionIds": [options[1]]}),
        ),
        StatusCode::OK,
    )
    .await;
    let voted = socket.event("poll.changed").await;
    ok(
        &app,
        owner.delete(&post_uri(&post, "/poll/votes")),
        StatusCode::OK,
    )
    .await;
    let withdrawn = socket.event("poll.changed").await;
    ok(
        &app,
        owner.post(&post_uri(&post, "/poll/close")),
        StatusCode::OK,
    )
    .await;
    let closed = socket.event("poll.changed").await;
    // Closing a closed poll changes nothing.
    ok(
        &app,
        owner.post(&post_uri(&post, "/poll/close")),
        StatusCode::OK,
    )
    .await;
    let marker = marker(&app, &owner, &group).await;

    let (post_id, group_id) = (id_of(&post), id_of(&group));
    assert_eq!(
        voted,
        json!({
            "postId": post_id, "groupId": group_id,
            "options": [{"id": options[0], "voteCount": 0}, {"id": options[1], "voteCount": 1}],
            "voterCount": 1, "closedAt": null,
        })
    );
    assert_eq!(withdrawn["voterCount"], 0);
    assert_eq!(withdrawn["options"][1]["voteCount"], 0);
    assert!(closed["closedAt"].is_string(), "{closed}");
    assert_eq!(socket.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn first_views_send_the_seen_count(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let reader = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let post = app.write(&owner, &group, "Hello").await;
    let other = app.write(&owner, &group, "Other").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&owner).await;

    let seen = json!({"postIds": [post["id"], other["id"]]});
    ok(
        &app,
        reader.post("/api/v1/post-views").json(seen.clone()),
        StatusCode::NO_CONTENT,
    )
    .await;
    let mut first = vec![
        socket.event("seen.changed").await,
        socket.event("seen.changed").await,
    ];
    // Seeing them again, or the author seeing their own, counts for nothing.
    ok(
        &app,
        reader.post("/api/v1/post-views").json(seen),
        StatusCode::NO_CONTENT,
    )
    .await;
    ok(
        &app,
        owner
            .post("/api/v1/post-views")
            .json(json!({"postIds": [post["id"]]})),
        StatusCode::NO_CONTENT,
    )
    .await;
    let marker = marker(&app, &owner, &group).await;

    first.sort_by_key(|data| data["postId"].as_str().unwrap().to_owned());
    let mut expected = vec![
        json!({"postId": post["id"], "groupId": group["id"], "seenCount": 1}),
        json!({"postId": other["id"], "groupId": group["id"], "seenCount": 1}),
    ];
    expected.sort_by_key(|data| data["postId"].as_str().unwrap().to_owned());
    assert_eq!(first, expected);
    assert_eq!(socket.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn membership_changes_reach_only_the_person(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bob = app.person("Bob", "member").await;
    let open = app.group(&owner, "Open", "open").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bobs = server.ready(&bob).await;
    let changed = |group: &Value, role: Value| json!({"groupId": group["id"], "role": role});

    ok(&app, ada.post(&group_uri(&open, "/join")), StatusCode::OK).await;
    assert_eq!(
        adas.event("membership.changed").await,
        changed(&open, json!("member"))
    );
    let asked = ok(&app, ada.post(&group_uri(&closed, "/join")), StatusCode::OK).await;
    assert_eq!(
        adas.event("membership.changed").await,
        changed(&closed, Value::Null)
    );
    ok(
        &app,
        ada.delete(&group_uri(&closed, "/join-request")),
        StatusCode::NO_CONTENT,
    )
    .await;
    assert_eq!(
        adas.event("membership.changed").await,
        changed(&closed, Value::Null)
    );
    let asked_again = ok(&app, ada.post(&group_uri(&closed, "/join")), StatusCode::OK).await;
    adas.event("membership.changed").await;
    let request = asked_again["request"]["id"].as_str().unwrap();
    assert_ne!(asked["request"]["id"], asked_again["request"]["id"]);
    ok(
        &app,
        owner.post(&group_uri(
            &closed,
            &format!("/join-requests/{request}/approve"),
        )),
        StatusCode::NO_CONTENT,
    )
    .await;
    assert_eq!(
        adas.event("membership.changed").await,
        changed(&closed, json!("member"))
    );
    ok(
        &app,
        owner.patch(
            &group_uri(&closed, &format!("/members/{}", ada.id)),
            json!({"role": "moderator"}),
        ),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        adas.event("membership.changed").await,
        changed(&closed, json!("moderator"))
    );
    ok(
        &app,
        owner.delete(&group_uri(&closed, &format!("/members/{}", ada.id))),
        StatusCode::NO_CONTENT,
    )
    .await;
    assert_eq!(
        adas.event("membership.changed").await,
        changed(&closed, Value::Null)
    );
    ok(
        &app,
        owner
            .post(&group_uri(&open, "/members"))
            .json(json!({"userIds": [bob.id]})),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        bobs.event("membership.changed").await,
        changed(&open, json!("member"))
    );
    let created = ok(
        &app,
        bob.post("/api/v1/groups")
            .json(json!({"name": "Bob's", "privacy": "secret"})),
        StatusCode::CREATED,
    )
    .await;
    assert_eq!(
        bobs.event("membership.changed").await,
        changed(&created, json!("admin"))
    );

    // Ada heard nothing of Bob's.
    adas.assert_quiet(Duration::from_millis(300)).await;
}

#[sqlx::test]
async fn declining_a_request_tells_the_person(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let asked = ok(&app, ada.post(&group_uri(&closed, "/join")), StatusCode::OK).await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&ada).await;
    let request = asked["request"]["id"].as_str().unwrap();

    ok(
        &app,
        owner.post(&group_uri(
            &closed,
            &format!("/join-requests/{request}/decline"),
        )),
        StatusCode::NO_CONTENT,
    )
    .await;

    assert_eq!(
        socket.event("membership.changed").await,
        json!({"groupId": closed["id"], "role": null})
    );
}

#[sqlx::test]
async fn closed_and_secret_groups_are_heard_by_their_members_and_org_owners_and_admins(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let member = app.person("Ada", "member").await;
    let outsider = app.person("Bob", "member").await;
    let admin = app.person("Cal", "admin").await;
    let open = app.group(&owner, "Open", "open").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let secret = app.group(&owner, "Secret", "secret").await;
    app.make_member(&closed, &member, "member").await;
    app.make_member(&secret, &member, "member").await;
    let hidden = app.write(&owner, &closed, "Closed post").await;
    let server = TestServer::start(&app).await;
    let mut members = server.ready(&member).await;
    let mut outsiders = server.ready(&outsider).await;
    let mut admins = server.ready(&admin).await;

    let in_closed = app.write(&owner, &closed, "Members only").await;
    let in_secret = app.write(&owner, &secret, "Secret").await;
    ok(
        &app,
        owner.put(&post_uri(&hidden, "/reaction"), json!({"type": "like"})),
        StatusCode::OK,
    )
    .await;
    app.comment(&owner, &hidden, "Secret comment").await;
    ok(
        &app,
        member
            .post("/api/v1/post-views")
            .json(json!({"postIds": [hidden["id"]]})),
        StatusCode::NO_CONTENT,
    )
    .await;
    let in_open = app.write(&owner, &open, "Everyone").await;

    // The organisation's admins, outside both groups, hear what their members hear.
    for socket in [&mut members, &mut admins] {
        assert_eq!(
            socket.event("post.created").await["postId"],
            in_closed["id"]
        );
        assert_eq!(
            socket.event("post.created").await["postId"],
            in_secret["id"]
        );
        let reacted = socket.event("reactions.changed").await;
        assert_eq!(reacted["postId"], hidden["id"]);
        assert_eq!(reacted["recent"], json!([hidden["author"]]));
        socket.event("comment.created").await;
        socket.event("seen.changed").await;
        assert_eq!(socket.event("post.created").await["postId"], in_open["id"]);
    }
    // Plain members outside hear only the open group.
    assert_eq!(
        outsiders.event("post.created").await["postId"],
        in_open["id"]
    );
    outsiders.assert_quiet(Duration::from_millis(100)).await;
}

/// The company group's ID, as events name it.
async fn company_group_id(app: &common::accounts::TestApp) -> Value {
    let id: Uuid = sqlx::query_scalar("select id from groups where is_company")
        .fetch_one(&app.db)
        .await
        .unwrap();
    json!(id)
}

#[sqlx::test]
async fn a_demoted_admin_stops_hearing_and_reading_a_secret_group_at_once(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let cal = app.person("Cal", "admin").await;
    let mo = app.person("Mo", "member").await;
    let secret = app.group(&mo, "Secret", "secret").await;
    let open = app.group(&owner, "Open", "open").await;
    let before = app.write(&mo, &secret, "Before").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&cal).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let heard = app.write(&mo, &secret, "While an admin").await;
    assert_eq!(socket.event("post.created").await["postId"], heard["id"]);

    ok(
        &app,
        owner.put(
            &format!("/api/v1/admin/people/{}/role", cal.id),
            json!({"orgRole": "member"}),
        ),
        StatusCode::OK,
    )
    .await;
    let after = app.write(&mo, &secret, "After").await;
    let marker = marker(&app, &owner, &open).await;

    // Live: the secret group's next post doesn't reach the socket still open (the company
    // group's role changing with the organisation role comes first).
    assert_eq!(
        socket.event("membership.changed").await["groupId"],
        company_group_id(&app).await
    );
    assert_eq!(socket.event("post.created").await["postId"], marker["id"]);
    socket.close().await;
    // Replayed from before: nothing of the secret group, not even what was heard as an admin.
    let mut replay = server.connect_after(&cal, Some(&cursor)).await;
    assert_eq!(
        replay.expect("membership.changed").await["data"]["groupId"],
        company_group_id(&app).await
    );
    assert_eq!(
        replay.expect("post.created").await["data"]["postId"],
        marker["id"]
    );
    replay.expect("ready").await;
    // Over HTTP: 404, as for any member outside.
    for uri in [
        group_uri(&secret, ""),
        group_uri(&secret, "/posts"),
        post_uri(&before, ""),
        post_uri(&heard, ""),
        post_uri(&after, ""),
    ] {
        let (status, _) = answer(app.send(cal.get(&uri)).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
}

#[sqlx::test]
async fn replay_sends_a_secret_groups_events_to_org_admins_not_to_members_outside(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let bob = app.person("Bob", "member").await;
    let cal = app.person("Cal", "admin").await;
    let secret = app.group(&owner, "Secret", "secret").await;
    let open = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut cursors = Vec::new();
    for person in [&bob, &cal] {
        let mut socket = server.connect(person).await;
        cursors.push(
            socket.expect("ready").await["id"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
        socket.close().await;
    }

    let in_secret = app.write(&owner, &secret, "Missed in secret").await;
    let in_open = app.write(&owner, &open, "Missed in the open").await;
    tokio::time::sleep(Duration::from_millis(200)).await;

    let mut bobs = server.connect_after(&bob, Some(&cursors[0])).await;
    assert_eq!(
        bobs.expect("post.created").await["data"]["postId"],
        in_open["id"]
    );
    bobs.expect("ready").await;
    let mut cals = server.connect_after(&cal, Some(&cursors[1])).await;
    assert_eq!(
        cals.expect("post.created").await["data"]["postId"],
        in_secret["id"]
    );
    assert_eq!(
        cals.expect("post.created").await["data"]["postId"],
        in_open["id"]
    );
    cals.expect("ready").await;
}

#[sqlx::test]
async fn joining_starts_a_groups_events_and_leaving_stops_them(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let open = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&ada).await;

    app.write(&owner, &closed, "Before").await;
    // Delivered before she joins. (In one batch with her joining, she'd get it: who receives an
    // event is decided when it's delivered, and by then she can read the post.)
    server.caught_up().await;
    ok(
        &app,
        owner
            .post(&group_uri(&closed, "/members"))
            .json(json!({"userIds": [ada.id]})),
        StatusCode::OK,
    )
    .await;
    socket.event("membership.changed").await;
    let while_member = app.write(&owner, &closed, "While a member").await;
    assert_eq!(
        socket.event("post.created").await["postId"],
        while_member["id"]
    );
    ok(
        &app,
        ada.delete(&group_uri(&closed, &format!("/members/{}", ada.id))),
        StatusCode::NO_CONTENT,
    )
    .await;
    socket.event("membership.changed").await;
    server.caught_up().await;
    app.write(&owner, &closed, "After").await;
    let marker = marker(&app, &owner, &open).await;

    assert_eq!(socket.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn a_group_becoming_private_stops_its_events_for_outsiders(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let bob = app.person("Bob", "member").await;
    let group = app.group(&owner, "Was open", "open").await;
    let open = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.ready(&bob).await;

    let before = app.write(&owner, &group, "Before").await;
    assert_eq!(socket.event("post.created").await["postId"], before["id"]);
    ok(
        &app,
        owner.patch(&group_uri(&group, ""), json!({"privacy": "closed"})),
        StatusCode::OK,
    )
    .await;
    app.write(&owner, &group, "After").await;
    let marker = marker(&app, &owner, &open).await;

    assert_eq!(socket.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn reconnecting_replays_what_was_missed_in_order(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&ada).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    let mut missed = Vec::new();
    for n in 0..3 {
        missed.push(app.write(&owner, &group, &format!("Missed {n}")).await["id"].clone());
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut socket = server.connect_after(&ada, Some(&cursor)).await;

    let mut replayed = Vec::new();
    for _ in 0..3 {
        replayed.push(socket.expect("post.created").await);
    }
    let ready = socket.expect("ready").await;
    let live = app.write(&owner, &group, "Live").await;

    let ids: Vec<Value> = replayed
        .iter()
        .map(|m| m["data"]["postId"].clone())
        .collect();
    assert_eq!(ids, missed);
    assert_eq!(socket.event("post.created").await["postId"], live["id"]);
    // Resuming from the last replayed event replays nothing twice.
    socket.close().await;
    let mut again = server
        .connect_after(&ada, Some(replayed[2]["id"].as_str().unwrap()))
        .await;
    assert_eq!(
        again.expect("post.created").await["data"]["postId"],
        live["id"]
    );
    again.expect("ready").await;
    // And from `ready`: only what came after it.
    let mut from_ready = server
        .connect_after(&ada, Some(ready["id"].as_str().unwrap()))
        .await;
    assert_eq!(
        from_ready.expect("post.created").await["data"]["postId"],
        live["id"]
    );
    from_ready.expect("ready").await;
}

#[sqlx::test]
async fn replay_decides_visibility_again(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let open = app.group(&owner, "Open", "open").await;
    app.make_member(&closed, &ada, "member").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&ada).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    app.write(&owner, &closed, "Missed while a member").await;
    let visible = app.write(&owner, &open, "Missed in the open").await;
    sqlx::query("delete from group_members where group_id = $1 and user_id = $2")
        .bind(id_of(&closed))
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut socket = server.connect_after(&ada, Some(&cursor)).await;

    assert_eq!(
        socket.expect("post.created").await["data"]["postId"],
        visible["id"]
    );
    socket.expect("ready").await;
}

/// Deletes `group` from the console as `by`, or restores it.
async fn delete_or_restore(
    app: &common::accounts::TestApp,
    by: &Person,
    group: &Value,
    delete: bool,
) {
    let uri = format!(
        "/api/v1/admin/groups/{}/{}",
        id_of(group),
        if delete { "delete" } else { "restore" }
    );
    let call = if delete {
        by.post(&uri).json(json!({"confirmName": group["name"]}))
    } else {
        by.post(&uri)
    };
    ok(app, call, StatusCode::OK).await;
}

#[sqlx::test]
async fn members_hear_a_group_deleted_and_restored(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let otto = app.person("Otto", "member").await;
    let group = app.group(&ada, "Design", "secret").await;
    app.make_member(&group, &bo, "moderator").await;
    app.make_member(&group, &owner, "member").await;
    let open = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bos = server.ready(&bo).await;
    let mut ottos = server.ready(&otto).await;

    delete_or_restore(&app, &owner, &group, true).await;
    for socket in [&mut adas, &mut bos] {
        assert_eq!(
            socket.event("membership.changed").await,
            json!({"groupId": group["id"], "role": null})
        );
    }
    delete_or_restore(&app, &owner, &group, false).await;
    assert_eq!(
        adas.event("membership.changed").await,
        json!({"groupId": group["id"], "role": "admin"})
    );
    assert_eq!(
        bos.event("membership.changed").await,
        json!({"groupId": group["id"], "role": "moderator"})
    );
    // Someone outside it hears of none of it.
    let marker = marker(&app, &owner, &open).await;
    assert_eq!(ottos.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn a_deleted_groups_events_reach_nobody(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Design", "open").await;
    let open = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&ada).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    // Written while the group was there, replayed once it's deleted: decided again, so dropped.
    app.write(&ada, &group, "Missed before it was deleted")
        .await;
    delete_or_restore(&app, &owner, &group, true).await;
    let visible = app.write(&owner, &open, "Missed in the open").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut socket = server.connect_after(&ada, Some(&cursor)).await;

    assert_eq!(
        socket.expect("membership.changed").await["data"],
        json!({"groupId": group["id"], "role": null})
    );
    assert_eq!(
        socket.expect("post.created").await["data"]["postId"],
        visible["id"]
    );
    socket.expect("ready").await;
}

#[sqlx::test]
async fn a_poll_closing_in_a_deleted_group_is_heard_by_nobody(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Design", "open").await;
    let open = app.group(&owner, "Open", "open").await;
    let poll = app
        .write_poll(
            &ada,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"], "closesAt": from_now(time::Duration::hours(1))}),
        )
        .await;
    delete_or_restore(&app, &owner, &group, true).await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;

    // The one thing that still happens in a deleted group: a poll closing by itself.
    sqlx::query("update polls set closes_at = now() - interval '1 minute' where post_id = $1")
        .bind(id_of(&poll))
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update jobs set run_at = now() where kind = 'poll.notify_closed'")
        .execute(&app.db)
        .await
        .unwrap();
    assert!(jobs::run_next_job(&app.state, &app.db).await.unwrap());
    let marker = marker(&app, &owner, &open).await;

    assert_eq!(adas.event("post.created").await["postId"], marker["id"]);
}

#[sqlx::test]
async fn unusable_cursors_get_resync(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let server = TestServer::start(&app).await;
    let mut good = server.connect(&owner).await;
    let good = good.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut tampered = good.clone().into_bytes();
    tampered[20] = if tampered[20] == b'A' { b'B' } else { b'A' };
    let tampered = String::from_utf8(tampered).unwrap();

    for cursor in [
        tampered.as_str(),
        &"A".repeat(59),
        "short",
        "%21not%20base64%21",
    ] {
        let mut socket = server.connect_after(&owner, Some(cursor)).await;
        let resync = socket.expect("resync").await;
        let ready = socket.expect("ready").await;
        assert_eq!(resync["data"], json!({}));
        assert_eq!(resync["id"].as_str().unwrap().len(), 59);
        assert_eq!(ready["data"]["heartbeatSeconds"], 3600);
    }
}

#[sqlx::test]
async fn heartbeats_keep_a_quiet_cursor_fresh_and_old_ones_resync(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            heartbeat: Duration::from_millis(250),
            resume_window: Duration::from_secs(2),
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let bob = app.person("Bob", "member").await;
    let closed = app.group(&owner, "Closed", "closed").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&bob).await;
    let ready = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // Events Bob can't read move the stream on while he hears only heartbeats.
    app.write(&owner, &closed, "Not for Bob").await;
    let mut heartbeat = String::new();
    let until = tokio::time::Instant::now() + Duration::from_millis(3200);
    while tokio::time::Instant::now() < until {
        heartbeat = socket.expect("heartbeat").await["id"]
            .as_str()
            .unwrap()
            .to_owned();
    }
    socket.close().await;

    let mut fresh = server.connect_after(&bob, Some(&heartbeat)).await;
    fresh.expect("ready").await;
    let mut stale = server.connect_after(&bob, Some(&ready)).await;
    stale.expect("resync").await;
    stale.expect("ready").await;
}

#[sqlx::test]
async fn too_much_to_replay_gets_resync_alone(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            max_replay: 3,
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&ada).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;
    for n in 0..3 {
        app.write(&owner, &group, &format!("Missed {n}")).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut within = server.connect_after(&ada, Some(&cursor)).await;
    for _ in 0..3 {
        within.expect("post.created").await;
    }
    within.expect("ready").await;
    within.close().await;

    app.write(&owner, &group, "One too many").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut over = server.connect_after(&ada, Some(&cursor)).await;

    over.expect("resync").await;
    over.expect("ready").await;
}

#[sqlx::test]
async fn cursors_survive_a_restart_but_not_a_restore(db: PgPool) {
    let app = app_with(db.clone(), test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&ada).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    server.shut_down().await;
    assert_eq!(socket.close_code().await, Some(1001));

    // Written while no server runs; the next one numbers and replays it.
    let missed = app.write(&owner, &group, "While restarting").await;
    let restarted = app_with(db.clone(), test_limits());
    let server = TestServer::start(&restarted).await;
    let mut socket = server.connect_after(&ada, Some(&cursor)).await;
    assert_eq!(
        socket.expect("post.created").await["data"]["postId"],
        missed["id"]
    );
    let latest = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    server.shut_down().await;

    // A database restored from before then is behind the cursor: it can't replay.
    sqlx::query("update realtime_state set last_id = 0")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("delete from realtime_events")
        .execute(&db)
        .await
        .unwrap();
    let restored = app_with(db, test_limits());
    let server = TestServer::start(&restored).await;
    let mut socket = server.connect_after(&ada, Some(&latest)).await;
    socket.expect("resync").await;
    socket.expect("ready").await;
}

#[sqlx::test]
async fn a_slow_reader_is_closed_then_resumes_without_losing_anything(db: PgPool) {
    let app = app_with(
        db,
        Limits {
            queue: 8,
            ..test_limits()
        },
    );
    let owner = app.organisation().await;
    let group = app.group(&owner, "Open", "open").await;
    let server = TestServer::start_with(&app, Some(4096)).await;
    let mut socket = server
        .open(common::realtime::Handshake::bearer(&owner.token).receive_buffer(4096))
        .await
        .unwrap();
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // A burst far bigger than the socket buffers and the queue, while the client doesn't read.
    let posts: Vec<Uuid> = (0..400).map(|_| Uuid::now_v7()).collect();
    sqlx::query(
        "insert into realtime_outbox (group_id, kind, data) \
         select $1, 'post.deleted', jsonb_build_object('postId', id) from unnest($2::uuid[]) as id",
    )
    .bind(id_of(&group))
    .bind(&posts)
    .execute(&app.db)
    .await
    .unwrap();
    app.state.realtime().wake();
    for _ in 0..500 {
        if app.state.realtime().connections() == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(app.state.realtime().connections(), 0, "closed as too slow");

    let mut received = Vec::new();
    let mut last = cursor;
    let ended = loop {
        match socket.read().await {
            Read::Message(message) => {
                assert_eq!(message["type"], "post.deleted");
                received.push(
                    message["data"]["postId"]
                        .as_str()
                        .unwrap()
                        .parse::<Uuid>()
                        .unwrap(),
                );
                last = message["id"].as_str().unwrap().to_owned();
            }
            other => break other,
        }
    };
    assert!(
        matches!(ended, Read::Closed(4008) | Read::Ended),
        "{ended:?}"
    );
    assert!(received.len() < posts.len(), "some were still waiting");
    let mut socket = server.connect_after(&owner, Some(&last)).await;
    loop {
        let message = match socket.read().await {
            Read::Message(message) => message,
            other => panic!("the replay ended early: {other:?}"),
        };
        if message["type"] == "ready" {
            break;
        }
        received.push(
            message["data"]["postId"]
                .as_str()
                .unwrap()
                .parse::<Uuid>()
                .unwrap(),
        );
    }

    assert_eq!(received, posts, "every event once, in order");
    let unique: HashSet<&Uuid> = received.iter().collect();
    assert_eq!(unique.len(), posts.len());
}

#[sqlx::test]
async fn announcements_send_published_ended_and_acknowledged(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let first = app
        .write(&owner, &company, "About the move: details.")
        .await;
    let second = app.write(&owner, &company, "About lunch: details.").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut adas_phone = server.ready(&ada).await;
    let mut owners = server.ready(&owner).await;
    let publish = |post: &Value| {
        owner
            .post("/api/v1/announcements")
            .json(json!({"postId": post["id"], "title": "Please read"}))
    };
    let announcements = "/api/v1/announcements";

    let moving = ok(&app, publish(&first), StatusCode::CREATED).await;
    let published = adas.event("announcement.published").await;
    adas_phone.event("announcement.published").await;
    owners.event("announcement.published").await;
    let id = moving["id"].as_str().unwrap();
    ok(
        &app,
        ada.post(&format!("{announcements}/{id}/acknowledge")),
        StatusCode::OK,
    )
    .await;
    let acknowledged = adas.event("announcement.acknowledged").await;
    assert_eq!(
        adas_phone.event("announcement.acknowledged").await,
        acknowledged
    );
    ok(
        &app,
        owner.post(&format!("{announcements}/{id}/end")),
        StatusCode::OK,
    )
    .await;
    let ended = adas.event("announcement.ended").await;
    let lunch = ok(&app, publish(&second), StatusCode::CREATED).await;
    adas.event("announcement.published").await;
    let lunch_id = lunch["id"].as_str().unwrap();
    ok(
        &app,
        owner.delete(&format!("{announcements}/{lunch_id}")),
        StatusCode::NO_CONTENT,
    )
    .await;
    let unpublished = adas.event("announcement.ended").await;
    let again = ok(&app, publish(&second), StatusCode::CREATED).await;
    adas.event("announcement.published").await;
    ok(
        &app,
        owner.delete(&post_uri(&second, "")),
        StatusCode::NO_CONTENT,
    )
    .await;
    let with_post = adas.event("announcement.ended").await;
    adas.event("post.deleted").await;

    let (company_id, first_id) = (id_of(&company), id_of(&first));
    assert_eq!(
        published,
        json!({"announcementId": id, "postId": first_id, "groupId": company_id})
    );
    assert_eq!(acknowledged, json!({"announcementId": id}));
    assert_eq!(
        ended,
        json!({"announcementId": id, "postId": first_id, "groupId": company_id, "reason": "ended"})
    );
    assert_eq!(unpublished["reason"], "unpublished");
    assert_eq!(with_post["reason"], "post_deleted");
    assert_eq!(with_post["announcementId"], again["id"]);
    // The owner's sockets heard the published ones, not Ada's acknowledgement.
    for _ in 0..2 {
        owners.event("announcement.ended").await;
        owners.event("announcement.published").await;
    }
    owners.event("announcement.ended").await;
    owners.event("post.deleted").await;
    owners.assert_quiet(Duration::from_millis(200)).await;
}

#[sqlx::test]
async fn notifications_send_created_to_their_recipient_while_they_show(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bob = app.person("Bob", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    app.make_member(&group, &ada, "member").await;
    let post = app.write(&ada, &group, "Notes from the offsite").await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut adas_phone = server.ready(&ada).await;
    let mut bobs = server.connect(&bob).await;
    let bobs_cursor = bobs.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut owners = server.ready(&owner).await;

    let mention = format!("Thanks! @[Bob](user:{})", bob.id);
    let comment = app.comment(&owner, &post, &mention).await;
    // Ada hears her post has a comment; Bob that he's mentioned; the owner, who wrote it, nothing.
    let told = adas.event("notification.created").await;
    assert_eq!(adas_phone.event("notification.created").await, told);
    adas.event("comment.created").await;
    let listed = ok(&app, ada.get("/api/v1/me/notifications"), StatusCode::OK).await;
    assert_eq!(
        told,
        json!({"notificationId": listed["items"][0]["id"], "kind": "post_comment"})
    );
    assert_eq!(
        bobs.event("notification.created").await["kind"],
        "comment_mention"
    );
    bobs.event("comment.created").await;
    owners.event("comment.created").await;
    owners.assert_quiet(Duration::from_millis(200)).await;

    // Bob was away: the comment is deleted before he's back, so its notification no longer
    // shows, and replaying leaves it out, with the comment.
    bobs.close().await;
    let again = format!("And @[Bob](user:{}) again.", bob.id);
    let second = app.comment(&owner, &post, &again).await;
    ok(
        &app,
        owner.delete(&comment_uri(&second, "")),
        StatusCode::NO_CONTENT,
    )
    .await;
    server.caught_up().await;
    let mut bobs = server.connect_after(&bob, Some(&bobs_cursor)).await;
    let replayed = bobs.event("notification.created").await;
    assert_eq!(replayed["kind"], "comment_mention");
    bobs.event("comment.created").await;
    assert_eq!(
        bobs.event("comment.deleted").await["commentId"],
        second["id"]
    );
    bobs.expect("ready").await;
    assert_ne!(comment["id"], second["id"]);
}

#[sqlx::test]
async fn polls_closing_by_themselves_send_changed_and_tell_the_voters(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bob = app.person("Bob", "member").await;
    let group = app.group(&owner, "Open", "open").await;
    app.make_member(&group, &ada, "member").await;
    let closes_at = (time::OffsetDateTime::now_utc() + time::Duration::hours(1))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    let post = ok(
        &app,
        owner.post(&group_uri(&group, "/posts")).json(json!({
            "body": "Lunch?",
            "poll": {"options": ["Pizza", "Salad"], "closesAt": closes_at},
        })),
        StatusCode::CREATED,
    )
    .await;
    let pizza = post["poll"]["options"][0]["id"].clone();
    ok(
        &app,
        ada.put(
            &post_uri(&post, "/poll/votes"),
            json!({"optionIds": [pizza]}),
        ),
        StatusCode::OK,
    )
    .await;
    let server = TestServer::start(&app).await;
    let mut adas = server.ready(&ada).await;
    let mut bobs = server.ready(&bob).await;

    sqlx::query("update polls set closes_at = now() - interval '1 second' where post_id = $1")
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("update jobs set run_at = now() where kind = 'poll.notify_closed'")
        .execute(&app.db)
        .await
        .unwrap();
    assert!(
        beacon_server::jobs::run_next_job(&app.state, &app.db)
            .await
            .unwrap()
    );

    assert_eq!(
        adas.event("notification.created").await["kind"],
        "poll_closed"
    );
    let closed = adas.event("poll.changed").await;
    assert!(closed["closedAt"].is_string(), "{closed}");
    assert_eq!(closed["voterCount"], 1);
    // Bob didn't vote: he hears the poll closed, and nothing else.
    assert_eq!(bobs.event("poll.changed").await, closed);
    bobs.assert_quiet(Duration::from_millis(200)).await;
}

#[sqlx::test]
async fn pruning_keeps_recent_events_and_those_not_yet_delivered(db: PgPool) {
    // Events 1 to 3 are past their retention, 4 is recent; only 1 and 2 have been delivered.
    sqlx::query(
        "insert into realtime_events (id, user_id, kind, data, occurred_at, created_at) \
         select n, gen_random_uuid(), 'post.deleted', '{}', now(), \
                case when n < 4 then now() - interval '1 hour' else now() end \
         from generate_series(1, 4) as n",
    )
    .execute(&db)
    .await
    .unwrap();

    let pruned = beacon_server::realtime::prune(&db, 2).await.unwrap();

    let left: Vec<i64> = sqlx::query_scalar("select id from realtime_events order by id")
        .fetch_all(&db)
        .await
        .unwrap();
    assert_eq!((pruned, left), (2, vec![3, 4]));
}

#[sqlx::test]
async fn replay_merges_count_changes_across_its_pages(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let group = app.group(&owner, "Open", "open").await;
    let post = app.write(&owner, &group, "Popular").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&owner).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;

    // More reaction changes to one post than a page of events holds.
    sqlx::query(
        "insert into realtime_outbox (group_id, kind, data) \
         select $1, 'reactions.changed', jsonb_build_object('postId', $2::uuid, 'commentId', null) \
         from generate_series(1, 700)",
    )
    .bind(id_of(&group))
    .bind(id_of(&post))
    .execute(&app.db)
    .await
    .unwrap();
    app.state.realtime().wake();
    server.caught_up().await;
    let mut socket = server.connect_after(&owner, Some(&cursor)).await;

    assert_eq!(
        socket.expect("reactions.changed").await["data"]["postId"],
        post["id"]
    );
    socket.expect("ready").await;
}

#[sqlx::test]
async fn cursors_keep_working_when_the_database_clock_runs_ahead(db: PgPool) {
    let app = app_with(db, test_limits());
    let owner = app.organisation().await;
    let group = app.group(&owner, "Open", "open").await;
    let server = TestServer::start(&app).await;
    let mut socket = server.connect(&owner).await;
    let cursor = socket.expect("ready").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    socket.close().await;
    let post = app.write(&owner, &group, "Written by a fast clock").await;
    server.caught_up().await;
    sqlx::query("update realtime_events set created_at = created_at + interval '1 hour'")
        .execute(&app.db)
        .await
        .unwrap();

    let mut socket = server.connect_after(&owner, Some(&cursor)).await;
    let replayed = socket.expect("post.created").await;
    socket.expect("ready").await;
    socket.close().await;
    let mut resumed = server
        .connect_after(&owner, Some(replayed["id"].as_str().unwrap()))
        .await;

    assert_eq!(replayed["data"]["postId"], post["id"]);
    resumed.expect("ready").await;
}
