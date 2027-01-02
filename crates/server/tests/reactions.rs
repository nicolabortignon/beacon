//! Reactions: `PUT`/`DELETE /posts/{id}/reaction`, `GET /posts/{id}/reactions`, and the same
//! for comments; one reaction per person, all seven counts, who reacted, and the limit.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{StatusCode, header};
use common::accounts::TestApp;
use common::engagement::{REACTIONS, comment_uri, counts, no_reactions};
use common::groups::{Person, answer, code, group_uri, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;

/// `PUT {uri}/reaction` with `reaction`, as `by`: the answer.
async fn react(app: &TestApp, by: &Person, uri: &str, reaction: &str) -> (StatusCode, Value) {
    answer(
        app.send(by.put(&format!("{uri}/reaction"), json!({"type": reaction})))
            .await,
    )
    .await
}

/// A reaction answer without a post's faces (`recent`, which `post_faces.rs` covers), after
/// checking that a post's answer has them and a comment's doesn't.
fn counts_only(uri: &str, mut summary: Value) -> Value {
    let recent = summary.as_object_mut().unwrap().remove("recent");
    assert_eq!(
        recent.is_some(),
        uri.starts_with("/api/v1/posts/"),
        "{uri}: only posts' reactions carry faces: {summary}"
    );
    summary
}

fn names(page: &Value) -> Vec<(String, String)> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|reactor| {
            (
                reactor["user"]["displayName"].as_str().unwrap().to_owned(),
                reactor["type"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn named(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs
        .iter()
        .map(|(name, reaction)| ((*name).to_owned(), (*reaction).to_owned()))
        .collect()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_set_replace_and_take_back_one_reaction_on_posts_and_comments(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let comment = app.comment(&owner, &post, "First").await;

    for uri in [post_uri(&post, ""), comment_uri(&comment, "")] {
        let (status, summary) = react(&app, &ada, &uri, "love").await;
        assert_eq!(status, StatusCode::OK, "{uri}: {summary}");
        assert_eq!(
            counts_only(&uri, summary),
            json!({"counts": counts(&[("love", 1)]), "total": 1, "viewerReaction": "love"})
        );
        let (_, by_owner) = react(&app, &owner, &uri, "celebrate").await;
        assert_eq!(
            counts_only(&uri, by_owner),
            json!({
                "counts": counts(&[("love", 1), ("celebrate", 1)]),
                "total": 2,
                "viewerReaction": "celebrate",
            })
        );
        let (_, replaced) = react(&app, &ada, &uri, "sad").await;
        assert_eq!(
            counts_only(&uri, replaced),
            json!({
                "counts": counts(&[("celebrate", 1), ("sad", 1)]),
                "total": 2,
                "viewerReaction": "sad",
            }),
            "a different reaction replaces the first"
        );
        let (status, taken_back) =
            answer(app.send(ada.delete(&format!("{uri}/reaction"))).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            counts_only(&uri, taken_back),
            json!({"counts": counts(&[("celebrate", 1)]), "total": 1, "viewerReaction": null})
        );
        let (status, again) = answer(app.send(ada.delete(&format!("{uri}/reaction"))).await).await;
        assert_eq!((status, &again["total"]), (StatusCode::OK, &json!(1)));
    }
    let (status, problem) = react(&app, &ada, &post_uri(&post, ""), "angry").await;
    assert_eq!(
        (status, &problem["code"]),
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            &json!("validation_failed")
        )
    );
    assert_eq!(problem["errors"][0]["field"], "type");
    let page = app.read(&ada, &post_uri(&post, "/comments")).await;
    assert_eq!(
        page["items"][0]["reactions"],
        json!({"counts": counts(&[("celebrate", 1)]), "total": 1, "viewerReaction": null}),
        "comments carry their reactions"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_reaction_is_counted_under_its_own_name(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let mut expected = Vec::new();

    for (n, reaction) in REACTIONS.into_iter().enumerate() {
        let person = app.person(&format!("Person {n}"), "member").await;
        let (status, summary) = react(&app, &person, &post_uri(&post, ""), reaction).await;
        assert_eq!(status, StatusCode::OK);
        expected.push((reaction, 1));
        assert_eq!(summary["counts"], counts(&expected), "{reaction}");
        assert_eq!(summary["total"], n + 1);
        assert_eq!(summary["viewerReaction"], reaction);
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn who_reacted_is_newest_first_filtered_by_type_and_paged(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let bea = app.person("Bea", "member").await;
    let cy = app.person("Cy", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let comment = app.comment(&owner, &post, "First").await;

    for uri in [post_uri(&post, ""), comment_uri(&comment, "")] {
        react(&app, &ada, &uri, "like").await;
        react(&app, &bea, &uri, "love").await;
        react(&app, &cy, &uri, "like").await;
        // Setting the same reaction again isn't reacting again.
        react(&app, &ada, &uri, "like").await;

        let all = app.read(&owner, &format!("{uri}/reactions")).await;
        assert_eq!(
            names(&all),
            named(&[("Cy", "like"), ("Bea", "love"), ("Ada", "like")])
        );
        assert_eq!(all["nextCursor"], Value::Null);
        assert!(all["items"][0]["reactedAt"].is_string());
        assert_eq!(all["items"][0]["user"]["id"], json!(cy.id));
        let likes = app
            .read(&owner, &format!("{uri}/reactions?type=like"))
            .await;
        assert_eq!(names(&likes), named(&[("Cy", "like"), ("Ada", "like")]));
        let unfiltered = app.read(&owner, &format!("{uri}/reactions?type=")).await;
        assert_eq!(names(&unfiltered), names(&all), "an empty type is no type");
        let first = app.read(&owner, &format!("{uri}/reactions?limit=2")).await;
        assert_eq!(names(&first), named(&[("Cy", "like"), ("Bea", "love")]));
        let cursor = first["nextCursor"].as_str().unwrap();
        let rest = app
            .read(&owner, &format!("{uri}/reactions?limit=2&cursor={cursor}"))
            .await;
        assert_eq!(names(&rest), named(&[("Ada", "like")]));
        assert_eq!(rest["nextCursor"], Value::Null);
        let first_like = app
            .read(&owner, &format!("{uri}/reactions?type=like&limit=1"))
            .await;
        assert_eq!(names(&first_like), named(&[("Cy", "like")]));
        let cursor = first_like["nextCursor"].as_str().unwrap();
        let next_like = app
            .read(
                &owner,
                &format!("{uri}/reactions?type=like&limit=1&cursor={cursor}"),
            )
            .await;
        assert_eq!(names(&next_like), named(&[("Ada", "like")]));
        assert_eq!(next_like["nextCursor"], Value::Null);
        // Changing a reaction counts as reacting again.
        react(&app, &ada, &uri, "thanks").await;
        let changed = app.read(&owner, &format!("{uri}/reactions")).await;
        assert_eq!(names(&changed)[0], ("Ada".to_owned(), "thanks".to_owned()));

        for bad in ["type=angry", "limit=0", "cursor=nonsense"] {
            let (status, problem) =
                answer(app.send(owner.get(&format!("{uri}/reactions?{bad}"))).await).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
            assert_eq!(
                problem["errors"][0]["field"],
                bad.split('=').next().unwrap(),
                "{bad}"
            );
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_deactivated_since_still_count_and_are_listed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let bea = app.person("Bea", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    react(&app, &bea, &post_uri(&post, ""), "love").await;

    app.deactivate(&bea).await;

    let list = app.read(&owner, &post_uri(&post, "/reactions")).await;
    assert_eq!(names(&list), named(&[("Bea", "love")]));
    let (_, own_reaction) = react(&app, &owner, &post_uri(&post, ""), "like").await;
    assert_eq!(own_reaction["total"], 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn non_members_read_reactions_but_may_not_react_and_archived_groups_refuse(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let outsider = app.person("Otto", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let post = app.write(&ada, &group, "Hello").await;
    let comment = app.comment(&ada, &post, "First").await;
    react(&app, &ada, &post_uri(&post, ""), "like").await;

    for uri in [post_uri(&post, ""), comment_uri(&comment, "")] {
        let set = outsider.put(&format!("{uri}/reaction"), json!({"type": "like"}));
        assert_eq!(
            code(app.send(set).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden")),
            "{uri}"
        );
        assert_eq!(
            code(app.send(outsider.delete(&format!("{uri}/reaction"))).await).await,
            (StatusCode::FORBIDDEN, json!("forbidden")),
            "{uri}"
        );
        app.read(&outsider, &format!("{uri}/reactions")).await;
    }
    app.send(ada.post(&group_uri(&group, "/archive"))).await;
    for uri in [post_uri(&post, ""), comment_uri(&comment, "")] {
        let set = ada.put(&format!("{uri}/reaction"), json!({"type": "love"}));
        assert_eq!(
            code(app.send(set).await).await,
            (StatusCode::CONFLICT, json!("group_archived")),
            "{uri}"
        );
        assert_eq!(
            code(app.send(ada.delete(&format!("{uri}/reaction"))).await).await,
            (StatusCode::CONFLICT, json!("group_archived")),
            "{uri}"
        );
    }
    let list = app.read(&ada, &post_uri(&post, "/reactions")).await;
    assert_eq!(names(&list), named(&[("Ada", "like")]));
    let comments = app.read(&ada, &post_uri(&post, "/comments")).await;
    assert_eq!(comments["items"][0]["reactions"], no_reactions());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reactions_are_limited_to_120_a_minute(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let company = app.company_group(&owner).await;
    let post = app.write(&owner, &company, "Hello").await;
    let uri = post_uri(&post, "");
    for n in 0..120 {
        let call = if n % 2 == 0 {
            let reaction = REACTIONS[n % REACTIONS.len()];
            ada.put(&format!("{uri}/reaction"), json!({"type": reaction}))
        } else {
            ada.delete(&format!("{uri}/reaction"))
        };
        assert_eq!(
            app.send(call).await.status(),
            StatusCode::OK,
            "reaction {n}"
        );
    }

    let response = app
        .send(ada.put(&format!("{uri}/reaction"), json!({"type": "like"})))
        .await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    assert_eq!(
        react(&app, &grace, &uri, "like").await.0,
        StatusCode::OK,
        "someone else"
    );
    let comment = ada
        .post(&post_uri(&post, "/comments"))
        .json(json!({"body": "Still allowed"}));
    assert_eq!(
        app.send(comment).await.status(),
        StatusCode::CREATED,
        "creating has its own limit"
    );
}
