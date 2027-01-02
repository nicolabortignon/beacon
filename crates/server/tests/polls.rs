//! Polls: created with their post, `PUT`/`DELETE /posts/{id}/poll/votes`,
//! `POST /posts/{id}/poll/close` and `GET /posts/{id}/poll/options/{optionId}/voters`; single and
//! multiple choice, closing by hand and by time, replays, audit and the shared limit.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{HeaderName, StatusCode};
use common::accounts::{Call, TestApp};
use common::engagement::from_now;
use common::groups::{Person, answer, code, group_uri, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::Duration;
use uuid::Uuid;

fn voting(by: &Person, post: &Value, options: &[&Value]) -> Call {
    by.put(
        &post_uri(post, "/poll/votes"),
        json!({"optionIds": options}),
    )
}

/// The ID of `post`'s poll option number `n`.
fn option(post: &Value, n: usize) -> &Value {
    &post["poll"]["options"][n]["id"]
}

fn vote_counts(poll: &Value) -> Vec<i64> {
    poll["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|option| option["voteCount"].as_i64().unwrap())
        .collect()
}

fn voter_names(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|voter| voter["user"]["displayName"].as_str().unwrap().to_owned())
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn polls_are_created_with_their_post(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let outsider = app.person("Otto", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let closes_at = from_now(Duration::days(2));

    let post = app
        .write_poll(
            &ada,
            &group,
            "Lunch?",
            json!({"options": [" Pizza ", "Salad", "Soup"], "closesAt": closes_at}),
        )
        .await;

    let poll = &post["poll"];
    assert_eq!(post["body"], "Lunch?");
    let texts: Vec<&str> = poll["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|option| option["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["Pizza", "Salad", "Soup"]);
    assert_eq!(vote_counts(poll), [0, 0, 0]);
    assert_eq!(poll["multipleChoice"], false);
    assert_eq!(
        time::OffsetDateTime::parse(
            poll["closesAt"].as_str().unwrap(),
            &time::format_description::well_known::Rfc3339
        )
        .unwrap(),
        time::OffsetDateTime::parse(&closes_at, &time::format_description::well_known::Rfc3339)
            .unwrap()
    );
    assert_eq!(poll["closedAt"], Value::Null);
    assert_eq!(poll["voterCount"], 0);
    assert_eq!(poll["viewerVotes"], json!([]));
    assert_eq!(poll["viewer"], json!({"canVote": true, "canClose": true}));
    let seen = app.read(&outsider, &post_uri(&post, "")).await;
    assert_eq!(seen["poll"]["options"], poll["options"]);
    assert_eq!(
        seen["poll"]["viewer"],
        json!({"canVote": false, "canClose": false}),
        "a non-member of an open group sees the poll but can't vote"
    );
    let multiple = app
        .write_poll(
            &ada,
            &group,
            "Which days?",
            json!({"options": ["Mon", "Tue"], "multipleChoice": true, "closesAt": null}),
        )
        .await;
    assert_eq!(multiple["poll"]["multipleChoice"], true);
    assert_eq!(multiple["poll"]["closesAt"], Value::Null);
    let plain = app.write(&ada, &group, "No poll").await;
    assert_eq!(plain["poll"], Value::Null);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invalid_polls_are_refused_field_by_field(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bo = app.person("Bo", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let secret = app.group(&ada, "Secret", "secret").await;
    let create = |by: &Person, group: &Value, poll: Value| {
        by.post(&group_uri(group, "/posts"))
            .json(json!({"body": "Lunch?", "poll": poll}))
    };

    for (poll, field) in [
        (json!({"options": ["Only"]}), "poll.options"),
        (
            json!({"options": (0..11).map(|n| n.to_string()).collect::<Vec<_>>()}),
            "poll.options",
        ),
        (json!({"options": ["Yes", " "]}), "poll.options[1]"),
        (json!({"options": ["Yes", "Two\nlines"]}), "poll.options[1]"),
        (
            json!({"options": ["Yes", "x".repeat(101)]}),
            "poll.options[1]",
        ),
        (json!({"options": ["Yes", "YES"]}), "poll.options[1]"),
        (
            json!({"options": ["Yes", "No"], "closesAt": from_now(Duration::minutes(2))}),
            "poll.closesAt",
        ),
        (
            json!({"options": ["Yes", "No"], "closesAt": from_now(Duration::days(91))}),
            "poll.closesAt",
        ),
        (
            json!({"options": ["Yes", "No"], "closesAt": from_now(-Duration::hours(1))}),
            "poll.closesAt",
        ),
        (
            json!({"options": ["Yes", "No"], "multipleChoice": null}),
            "poll.multipleChoice",
        ),
        (
            json!({"options": ["Yes", "No"], "anonymous": true}),
            "poll.anonymous",
        ),
    ] {
        let (status, problem) = answer(app.send(create(&ada, &group, poll.clone())).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{poll}");
        assert_eq!(problem["errors"][0]["field"], field, "{poll}: {problem}");
    }
    let (status, _) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": " ", "poll": {"options": ["Yes", "No"]}})),
        )
        .await,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "the question is the body"
    );
    let (status, problem) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": " ", "poll": {"options": ["Only"]}})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let fields: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| error["field"].as_str().unwrap())
        .collect();
    assert_eq!(
        fields,
        ["body", "poll.options"],
        "every problem in one answer"
    );
    // Who may post is answered before what's wrong with the poll.
    let bad = json!({"options": ["Only"]});
    assert_eq!(
        app.send(create(&bo, &secret, bad.clone())).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        app.send(create(&owner, &secret, bad.clone()))
            .await
            .status(),
        StatusCode::FORBIDDEN,
        "the organisation's owner reads it, and isn't a member"
    );
    assert_eq!(
        app.send(create(&owner, &group, bad)).await.status(),
        StatusCode::FORBIDDEN
    );
    let count: i64 = sqlx::query_scalar("select count(*) from polls")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn single_choice_polls_take_one_vote_which_can_change_or_be_withdrawn(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write_poll(
            &owner,
            &company,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    let other = app
        .write_poll(
            &owner,
            &company,
            "Dinner?",
            json!({"options": ["Soup", "Stew"]}),
        )
        .await;

    let (status, poll) = answer(app.send(voting(&ada, &post, &[option(&post, 0)])).await).await;
    assert_eq!(status, StatusCode::OK, "{poll}");
    assert_eq!(vote_counts(&poll), [1, 0]);
    assert_eq!(poll["voterCount"], 1);
    assert_eq!(poll["viewerVotes"], json!([option(&post, 0)]));
    let (_, poll) = answer(app.send(voting(&bea, &post, &[option(&post, 0)])).await).await;
    assert_eq!(
        (vote_counts(&poll), &poll["voterCount"]),
        (vec![2, 0], &json!(2))
    );
    let (_, changed) = answer(app.send(voting(&ada, &post, &[option(&post, 1)])).await).await;
    assert_eq!(vote_counts(&changed), [1, 1], "votes are replaced");
    assert_eq!(changed["viewerVotes"], json!([option(&post, 1)]));

    for (options, why) in [
        (vec![], "no option"),
        (vec![option(&post, 0), option(&post, 1)], "two options"),
        (vec![option(&other, 0)], "another poll's option"),
    ] {
        let (status, problem) = answer(app.send(voting(&ada, &post, &options)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{why}");
        assert_eq!(problem["errors"][0]["field"], "optionIds", "{why}");
    }
    let unknown = json!(Uuid::now_v7());
    let (status, problem) = answer(app.send(voting(&ada, &post, &[&unknown])).await).await;
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("optionIds"))
    );

    let (status, withdrawn) =
        answer(app.send(ada.delete(&post_uri(&post, "/poll/votes"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(vote_counts(&withdrawn), [1, 0]);
    assert_eq!(withdrawn["viewerVotes"], json!([]));
    assert_eq!(withdrawn["voterCount"], 1);
    let as_seen = app.read(&bea, &post_uri(&post, "")).await;
    assert_eq!(as_seen["poll"]["viewerVotes"], json!([option(&post, 0)]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn multiple_choice_polls_take_distinct_options(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write_poll(
            &owner,
            &company,
            "Which days?",
            json!({"options": ["Mon", "Tue", "Wed"], "multipleChoice": true}),
        )
        .await;

    let (status, poll) = answer(
        app.send(voting(&ada, &post, &[option(&post, 0), option(&post, 2)]))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{poll}");
    assert_eq!(vote_counts(&poll), [1, 0, 1]);
    let (_, poll) = answer(app.send(voting(&bea, &post, &[option(&post, 2)])).await).await;
    assert_eq!(vote_counts(&poll), [1, 0, 2]);
    assert_eq!(poll["voterCount"], 2, "people, not votes");
    let (_, poll) = answer(
        app.send(voting(&ada, &post, &[option(&post, 1), option(&post, 2)]))
            .await,
    )
    .await;
    assert_eq!(vote_counts(&poll), [0, 1, 2]);
    let mut mine: Vec<&str> = poll["viewerVotes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| id.as_str().unwrap())
        .collect();
    mine.sort_unstable();
    let mut expected = [
        option(&post, 1).as_str().unwrap(),
        option(&post, 2).as_str().unwrap(),
    ];
    expected.sort_unstable();
    assert_eq!(mine, expected);
    let (status, problem) = answer(
        app.send(voting(&ada, &post, &[option(&post, 0), option(&post, 0)]))
            .await,
    )
    .await;
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("optionIds"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn closing_by_hand_stops_votes_and_closing_again_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let author = app.person("Avery", "member").await;
    let moderator = app.person("Mo", "member").await;
    let member = app.person("Meg", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &author, "member").await;
    app.make_member(&group, &moderator, "moderator").await;
    app.make_member(&group, &member, "member").await;
    let by_author = app
        .write_poll(
            &author,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    let by_moderator = app
        .write_poll(
            &author,
            &group,
            "Dinner?",
            json!({"options": ["Soup", "Stew"]}),
        )
        .await;
    let by_admin = app
        .write_poll(&author, &group, "Tea?", json!({"options": ["Yes", "No"]}))
        .await;
    app.send(voting(&member, &by_author, &[option(&by_author, 0)]))
        .await;

    assert_eq!(
        code(
            app.send(member.post(&post_uri(&by_author, "/poll/close")))
                .await
        )
        .await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    let (status, closed) = answer(
        app.send(author.post(&post_uri(&by_author, "/poll/close")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{closed}");
    assert!(closed["closedAt"].is_string());
    assert_eq!(vote_counts(&closed), [1, 0], "results stay");
    assert_eq!(
        closed["viewer"],
        json!({"canVote": false, "canClose": false})
    );
    for call in [
        voting(&member, &by_author, &[option(&by_author, 1)]),
        member.delete(&post_uri(&by_author, "/poll/votes")),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::CONFLICT, json!("poll_closed"))
        );
    }
    let (status, again) = answer(
        app.send(moderator.post(&post_uri(&by_author, "/poll/close")))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["closedAt"], closed["closedAt"], "unchanged");
    assert!(
        app.audited("poll.closed", id_of(&by_author))
            .await
            .is_empty(),
        "closed by its author, then unchanged"
    );
    for (by, post) in [(&moderator, &by_moderator), (&ada, &by_admin)] {
        let (status, _) = answer(app.send(by.post(&post_uri(post, "/poll/close"))).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            app.audited("poll.closed", id_of(post)).await,
            [json!({"groupId": group["id"], "authorId": author.id})]
        );
    }
    let entries = app.audit("poll.closed").await;
    assert_eq!(entries[0].actor_user_id, Some(moderator.id));
    assert_eq!(entries[0].target_type, "post");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn polls_close_by_themselves_at_their_closing_time(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write_poll(
            &owner,
            &company,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"], "closesAt": from_now(Duration::hours(1))}),
        )
        .await;
    let (status, _) = answer(app.send(voting(&ada, &post, &[option(&post, 0)])).await).await;
    assert_eq!(status, StatusCode::OK);

    sqlx::query("update polls set closes_at = now() - interval '1 minute' where post_id = $1")
        .bind(id_of(&post))
        .execute(&app.db)
        .await
        .unwrap();

    let seen = app.read(&ada, &post_uri(&post, "")).await;
    assert_eq!(seen["poll"]["closedAt"], seen["poll"]["closesAt"]);
    assert_eq!(seen["poll"]["viewer"]["canVote"], false);
    assert_eq!(
        code(app.send(voting(&ada, &post, &[option(&post, 1)])).await).await,
        (StatusCode::CONFLICT, json!("poll_closed"))
    );
    let (status, closed) =
        answer(app.send(owner.post(&post_uri(&post, "/poll/close"))).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        closed["closedAt"], seen["poll"]["closesAt"],
        "already closed by itself: unchanged"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn voter_lists_are_newest_first_and_paged(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let cy = app.person("Cy", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write_poll(
            &owner,
            &company,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    let other = app
        .write_poll(
            &owner,
            &company,
            "Dinner?",
            json!({"options": ["Soup", "Stew"]}),
        )
        .await;
    for person in [&ada, &bea, &cy] {
        app.send(voting(person, &post, &[option(&post, 0)])).await;
    }
    app.send(voting(&bea, &post, &[option(&post, 1)])).await;
    let voters_of = |n: usize, query: &str| {
        post_uri(
            &post,
            &format!(
                "/poll/options/{}/voters{query}",
                option(&post, n).as_str().unwrap()
            ),
        )
    };

    let pizza = app.read(&owner, &voters_of(0, "")).await;
    assert_eq!(voter_names(&pizza), ["Cy", "Ada"]);
    assert!(pizza["items"][0]["votedAt"].is_string());
    assert_eq!(pizza["items"][0]["user"]["id"], json!(cy.id));
    assert_eq!(
        voter_names(&app.read(&owner, &voters_of(1, "")).await),
        ["Bea"]
    );
    let first = app.read(&owner, &voters_of(0, "?limit=1")).await;
    assert_eq!(voter_names(&first), ["Cy"]);
    let cursor = first["nextCursor"].as_str().unwrap();
    let rest = app
        .read(&owner, &voters_of(0, &format!("?limit=1&cursor={cursor}")))
        .await;
    assert_eq!(voter_names(&rest), ["Ada"]);
    assert_eq!(rest["nextCursor"], Value::Null);

    let elsewhere = post_uri(
        &post,
        &format!(
            "/poll/options/{}/voters",
            option(&other, 0).as_str().unwrap()
        ),
    );
    for uri in [
        elsewhere,
        post_uri(&post, &format!("/poll/options/{}/voters", Uuid::now_v7())),
        post_uri(&post, "/poll/options/nope/voters"),
    ] {
        assert_eq!(
            code(app.send(owner.get(&uri)).await).await,
            (StatusCode::NOT_FOUND, json!("not_found")),
            "{uri}"
        );
    }
    let (status, problem) = answer(app.send(owner.get(&voters_of(0, "?cursor=nope"))).await).await;
    assert_eq!(
        (status, &problem["errors"][0]["field"]),
        (StatusCode::UNPROCESSABLE_ENTITY, &json!("cursor"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_without_a_poll_have_nothing_to_vote_on(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "No poll").await;

    for call in [
        owner.put(
            &post_uri(&post, "/poll/votes"),
            json!({"optionIds": [Uuid::now_v7()]}),
        ),
        owner.delete(&post_uri(&post, "/poll/votes")),
        owner.post(&post_uri(&post, "/poll/close")),
        owner.get(&post_uri(
            &post,
            &format!("/poll/options/{}/voters", Uuid::now_v7()),
        )),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn non_members_read_polls_but_may_not_vote_and_archived_groups_refuse(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let outsider = app.person("Otto", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app
        .write_poll(
            &ada,
            &group,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    app.send(voting(&ada, &post, &[option(&post, 0)])).await;
    let voters = post_uri(
        &post,
        &format!(
            "/poll/options/{}/voters",
            option(&post, 0).as_str().unwrap()
        ),
    );

    for call in [
        voting(&outsider, &post, &[option(&post, 0)]),
        outsider.delete(&post_uri(&post, "/poll/votes")),
        outsider.post(&post_uri(&post, "/poll/close")),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden"))
        );
    }
    assert_eq!(voter_names(&app.read(&outsider, &voters).await), ["Ada"]);
    app.send(ada.post(&group_uri(&group, "/archive"))).await;
    for call in [
        voting(&ada, &post, &[option(&post, 1)]),
        ada.delete(&post_uri(&post, "/poll/votes")),
        ada.post(&post_uri(&post, "/poll/close")),
    ] {
        assert_eq!(
            code(app.send(call).await).await,
            (StatusCode::CONFLICT, json!("group_archived"))
        );
    }
    assert_eq!(voter_names(&app.read(&ada, &voters).await), ["Ada"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_replay_matches_the_poll_until_the_post_is_edited(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let closes_at = from_now(Duration::days(1));
    let poll =
        json!({"options": ["Pizza", "Salad"], "multipleChoice": true, "closesAt": closes_at});
    let create = |poll: Value| {
        ada.post(&group_uri(&group, "/posts"))
            .json(json!({"body": "Lunch?", "poll": poll}))
            .header(HeaderName::from_static("idempotency-key"), "compose-1")
    };

    let (status, first) = answer(app.send(create(poll.clone())).await).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    let (status, replayed) = answer(
        app.send(create(
            json!({"options": [" Pizza", "Salad "], "multipleChoice": true, "closesAt": closes_at}),
        ))
        .await,
    )
    .await;
    assert_eq!((status, &replayed), (StatusCode::OK, &first));
    for different in [
        json!({"options": ["Salad", "Pizza"], "multipleChoice": true, "closesAt": closes_at}),
        json!({"options": ["Pizza", "Salad"], "closesAt": closes_at}),
        json!({"options": ["Pizza", "Salad"], "multipleChoice": true}),
        Value::Null,
    ] {
        let (status, problem) = answer(app.send(create(different.clone())).await).await;
        assert_eq!(
            (status, &problem["errors"][0]["field"]),
            (StatusCode::UNPROCESSABLE_ENTITY, &json!("Idempotency-Key")),
            "{different}"
        );
    }
    let edit = ada.patch(&post_uri(&first, ""), json!({"body": "Lunch today?"}));
    assert_eq!(app.send(edit).await.status(), StatusCode::OK);
    let (status, after_edit) = answer(app.send(create(Value::Null)).await).await;
    assert_eq!(
        (status, &after_edit["id"]),
        (StatusCode::OK, &first["id"]),
        "once edited, only the body is compared"
    );
    let count: i64 = sqlx::query_scalar("select count(*) from polls")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reactions_and_votes_share_a_limit_of_120_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app
        .write_poll(
            &owner,
            &company,
            "Lunch?",
            json!({"options": ["Pizza", "Salad"]}),
        )
        .await;
    for n in 0..60 {
        let reaction = ada.put(&post_uri(&post, "/reaction"), json!({"type": "like"}));
        assert_eq!(
            app.send(reaction).await.status(),
            StatusCode::OK,
            "reaction {n}"
        );
        let vote = voting(&ada, &post, &[option(&post, n % 2)]);
        assert_eq!(app.send(vote).await.status(), StatusCode::OK, "vote {n}");
    }

    let (status, problem) = answer(app.send(voting(&ada, &post, &[option(&post, 0)])).await).await;
    assert_eq!(
        (status, &problem["code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
    );
    assert_eq!(
        code(app.send(ada.delete(&post_uri(&post, "/poll/votes"))).await)
            .await
            .0,
        StatusCode::TOO_MANY_REQUESTS
    );
    let (status, _) = answer(app.send(voting(&ada, &post, &[])).await).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid votes are refused first"
    );
}
