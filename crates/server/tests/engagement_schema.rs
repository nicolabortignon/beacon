//! The engagement schema (migration 0005): the constraints the server relies on for comments,
//! reactions, views and polls.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

use sqlx::PgPool;
use uuid::Uuid;

const REACTIONS: [&str; 7] = [
    "like",
    "love",
    "celebrate",
    "thanks",
    "insightful",
    "funny",
    "sad",
];

async fn insert_user(pool: &PgPool, email: &str) -> Uuid {
    sqlx::query_scalar(
        "insert into users (email, display_name, org_role) values ($1, $1, 'member') returning id",
    )
    .bind(email)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// A post in a new open group, written by `author`.
async fn insert_post(pool: &PgPool, author: Uuid) -> Uuid {
    let group: Uuid = sqlx::query_scalar(
        "insert into groups (name, privacy, created_by) values ('G', 'open', $1) returning id",
    )
    .bind(author)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "insert into posts (group_id, author_id, body) values ($1, $2, 'Hello') returning id",
    )
    .bind(group)
    .bind(author)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn insert_comment(
    pool: &PgPool,
    post: Uuid,
    author: Uuid,
    body: &str,
    key: Option<&str>,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        "insert into comments (post_id, author_id, body, idempotency_key) \
         values ($1, $2, $3, $4) returning id",
    )
    .bind(post)
    .bind(author)
    .bind(body)
    .bind(key)
    .fetch_one(pool)
    .await
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn comments_hold_1_to_8000_characters_and_keys_are_unique_per_author(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;
    let grace = insert_user(&pool, "grace@example.com").await;
    let post = insert_post(&pool, ada).await;

    assert!(insert_comment(&pool, post, ada, "", None).await.is_err());
    assert!(
        insert_comment(&pool, post, ada, &"é".repeat(8000), None)
            .await
            .is_ok()
    );
    assert!(
        insert_comment(&pool, post, ada, &"é".repeat(8001), None)
            .await
            .is_err()
    );
    assert!(
        insert_comment(&pool, post, ada, "Hi", Some("has space"))
            .await
            .is_err(),
        "keys are visible ASCII"
    );
    assert!(
        insert_comment(&pool, post, ada, "Hi", Some("k-1"))
            .await
            .is_ok()
    );
    assert!(
        insert_comment(&pool, post, ada, "Hi", Some("k-1"))
            .await
            .is_err(),
        "a key names one comment per author"
    );
    assert!(
        insert_comment(&pool, post, grace, "Hi", Some("k-1"))
            .await
            .is_ok()
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reply_is_on_the_same_post_as_its_parent(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;
    let post = insert_post(&pool, ada).await;
    let other = insert_post(&pool, ada).await;
    let parent = insert_comment(&pool, post, ada, "Parent", None)
        .await
        .unwrap();
    let reply = |on: Uuid| {
        sqlx::query(
            "insert into comments (post_id, parent_id, author_id, body) \
             values ($1, $2, $3, 'Reply')",
        )
        .bind(on)
        .bind(parent)
        .bind(ada)
        .execute(&pool)
    };

    assert!(reply(other).await.is_err(), "a parent on another post");
    assert!(reply(post).await.is_ok());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_has_one_reaction_of_the_seven_types_per_target(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;
    let post = insert_post(&pool, ada).await;
    let comment = insert_comment(&pool, post, ada, "Hi", None).await.unwrap();

    for (table, target) in [("post", post), ("comment", comment)] {
        let sql = match table {
            "post" => "insert into post_reactions (post_id, user_id, reaction) values ($1, $2, $3)",
            _ => {
                "insert into comment_reactions (comment_id, user_id, reaction) values ($1, $2, $3)"
            }
        };
        for reaction in REACTIONS {
            let person = insert_user(&pool, &format!("{table}-{reaction}@example.com")).await;
            let first = sqlx::query(sql)
                .bind(target)
                .bind(person)
                .bind(reaction)
                .execute(&pool)
                .await;
            assert!(first.is_ok(), "{table} {reaction}");
            let second = sqlx::query(sql)
                .bind(target)
                .bind(person)
                .bind("like")
                .execute(&pool)
                .await;
            assert!(second.is_err(), "a second {table} reaction");
        }
        let unknown = sqlx::query(sql)
            .bind(target)
            .bind(ada)
            .bind("angry")
            .execute(&pool)
            .await;
        assert!(unknown.is_err(), "an unknown {table} reaction");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_counts_once_as_a_viewer(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;
    let grace = insert_user(&pool, "grace@example.com").await;
    let post = insert_post(&pool, ada).await;
    let view = || {
        sqlx::query("insert into post_views (post_id, user_id) values ($1, $2)")
            .bind(post)
            .bind(grace)
            .execute(&pool)
    };

    assert!(view().await.is_ok());
    assert!(view().await.is_err());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn votes_name_an_option_of_their_own_poll_once_per_person(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;
    let grace = insert_user(&pool, "grace@example.com").await;
    let first = insert_post(&pool, ada).await;
    let second = insert_post(&pool, ada).await;
    let mut options = Vec::new();
    for post in [first, second] {
        sqlx::query("insert into polls (post_id, multiple_choice) values ($1, false)")
            .bind(post)
            .execute(&pool)
            .await
            .unwrap();
        let option: Uuid = sqlx::query_scalar(
            "insert into poll_options (post_id, position, text) values ($1, 0, 'Yes') returning id",
        )
        .bind(post)
        .fetch_one(&pool)
        .await
        .unwrap();
        options.push(option);
    }
    let duplicate_position =
        sqlx::query("insert into poll_options (post_id, position, text) values ($1, 0, 'No')")
            .bind(first)
            .execute(&pool)
            .await;
    assert!(duplicate_position.is_err());
    let empty =
        sqlx::query("insert into poll_options (post_id, position, text) values ($1, 1, '')")
            .bind(first)
            .execute(&pool)
            .await;
    assert!(empty.is_err());
    let vote = |option: Uuid, post: Uuid| {
        sqlx::query("insert into poll_votes (option_id, post_id, user_id) values ($1, $2, $3)")
            .bind(option)
            .bind(post)
            .bind(grace)
            .execute(&pool)
    };

    assert!(
        vote(options[0], second).await.is_err(),
        "an option of another poll"
    );
    assert!(vote(options[0], first).await.is_ok());
    assert!(
        vote(options[0], first).await.is_err(),
        "the same vote twice"
    );
    let hand_closed_without_closer =
        sqlx::query("update polls set closed_at = now() where post_id = $1")
            .bind(first)
            .execute(&pool)
            .await;
    assert!(hand_closed_without_closer.is_err());
}
