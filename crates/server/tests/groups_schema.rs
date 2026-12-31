//! The groups and posts schema (migration 0004): constraints the server relies on, and the
//! company group it adds to instances set up before 0.0.3.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

/// The last migration of 0.0.2.
const ACCOUNTS_VERSION: i64 = 3;

async fn insert_user(pool: &PgPool, email: &str, role: &str) -> Uuid {
    sqlx::query_scalar(
        "insert into users (email, display_name, org_role) values ($1, $1, $2) returning id",
    )
    .bind(email)
    .bind(role)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn insert_group(
    pool: &PgPool,
    by: Uuid,
    privacy: &str,
    company: bool,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        "insert into groups (name, privacy, is_company, created_by) values ('G', $1, $2, $3) \
         returning id",
    )
    .bind(privacy)
    .bind(company)
    .bind(by)
    .fetch_one(pool)
    .await
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn there_is_one_company_group_and_it_stays_open(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com", "owner").await;
    let company = insert_group(&pool, ada, "open", true).await.unwrap();

    assert!(
        insert_group(&pool, ada, "open", true).await.is_err(),
        "a second company group"
    );
    assert!(
        insert_group(&pool, ada, "closed", true).await.is_err(),
        "a closed company group"
    );
    let archived = sqlx::query("update groups set archived_at = now() where id = $1")
        .bind(company)
        .execute(&pool)
        .await;
    assert!(archived.is_err(), "an archived company group");
    assert!(insert_group(&pool, ada, "secret", false).await.is_ok());
    assert!(
        insert_group(&pool, ada, "hidden", false).await.is_err(),
        "unknown privacy"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_has_one_pending_request_per_group(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com", "owner").await;
    let grace = insert_user(&pool, "grace@example.com", "member").await;
    let group = insert_group(&pool, ada, "closed", false).await.unwrap();
    let request = |status: &'static str| {
        sqlx::query(
            "insert into group_join_requests (group_id, user_id, status, decided_at) \
             values ($1, $2, $3, case when $3 <> 'pending' then now() end)",
        )
        .bind(group)
        .bind(grace)
        .bind(status)
        .execute(&pool)
    };

    request("declined").await.unwrap();
    request("cancelled").await.unwrap();
    request("pending").await.unwrap();

    assert!(
        request("pending").await.is_err(),
        "a second pending request"
    );
    let undecided = sqlx::query(
        "insert into group_join_requests (group_id, user_id, status) values ($1, $2, 'approved')",
    )
    .bind(group)
    .bind(grace)
    .execute(&pool)
    .await;
    assert!(undecided.is_err(), "a decided request needs decided_at");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn idempotency_keys_are_unique_per_author(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com", "owner").await;
    let grace = insert_user(&pool, "grace@example.com", "member").await;
    let group = insert_group(&pool, ada, "open", false).await.unwrap();
    let post = |author: Uuid, key: Option<&'static str>| {
        sqlx::query(
            "insert into posts (group_id, author_id, body, idempotency_key) values ($1, $2, 'Hi', $3)",
        )
        .bind(group)
        .bind(author)
        .bind(key)
        .execute(&pool)
    };

    post(ada, Some("k-1")).await.unwrap();
    post(grace, Some("k-1")).await.unwrap();
    post(ada, None).await.unwrap();
    post(ada, None).await.unwrap();

    assert!(post(ada, Some("k-1")).await.is_err(), "a repeated key");
    assert!(
        post(ada, Some("has space")).await.is_err(),
        "keys are visible ASCII"
    );
    let empty = sqlx::query("insert into posts (group_id, author_id, body) values ($1, $2, '')")
        .bind(group)
        .bind(ada)
        .execute(&pool)
        .await;
    assert!(empty.is_err(), "an empty body");
}

/// Seeds a database the way 0.0.2 leaves it: set up, with an owner, an admin, two members (one
/// deactivated), a pending invite and a session.
async fn seed_accounts(pool: &PgPool) -> [Uuid; 4] {
    let owner = insert_user(pool, "owner@example.com", "owner").await;
    let admin = insert_user(pool, "admin@example.com", "admin").await;
    let member = insert_user(pool, "member@example.com", "member").await;
    let gone = insert_user(pool, "gone@example.com", "member").await;
    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(gone)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "insert into invites (email, org_role, invited_by, token_hash, expires_at) \
         values ('new@example.com', 'member', $1, sha256('t'), now() + interval '7 days')",
    )
    .bind(owner)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "insert into sessions (user_id, token_hash, client, expires_at) \
         values ($1, sha256('s'), 'web', now() + interval '1 day')",
    )
    .bind(member)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("update instance set name = 'Example Ltd', setup_completed_at = now()")
        .execute(pool)
        .await
        .unwrap();
    [owner, admin, member, gone]
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn instances_set_up_before_groups_get_their_company_group(pool: PgPool) {
    let migrator = &beacon_server::db::MIGRATOR;
    migrator.run_to(ACCOUNTS_VERSION, &pool).await.unwrap();
    let [owner, admin, member, gone] = seed_accounts(&pool).await;

    migrator.run(&pool).await.unwrap();

    let (id, name, privacy, posting, created_by): (Uuid, String, String, String, Uuid) =
        sqlx::query_as(
            "select id, name, privacy, posting, created_by from groups where is_company",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        (
            name.as_str(),
            privacy.as_str(),
            posting.as_str(),
            created_by
        ),
        ("Everyone", "open", "admins", owner)
    );
    let members: Vec<(Uuid, String)> = sqlx::query_as(
        "select user_id, role from group_members where group_id = $1 order by user_id",
    )
    .bind(id)
    .fetch_all(&pool)
    .await
    .unwrap();
    let mut expected = vec![
        (owner, "admin".to_owned()),
        (admin, "admin".to_owned()),
        (member, "member".to_owned()),
    ];
    expected.sort();
    assert_eq!(members, expected);
    assert!(members.iter().all(|(user, _)| *user != gone));
    let audit: Vec<(Option<Uuid>, Option<Uuid>, Value)> = sqlx::query_as(
        "select actor_user_id, target_id, details from audit_log where action = 'group.created'",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(audit.len(), 1);
    assert_eq!((audit[0].0, audit[0].1), (None, Some(id)));
    assert_eq!(audit[0].2["isCompany"], true);
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_backfill_credits_the_earliest_owner(pool: PgPool) {
    let migrator = &beacon_server::db::MIGRATOR;
    migrator.run_to(ACCOUNTS_VERSION, &pool).await.unwrap();
    let later = insert_user(&pool, "later@example.com", "owner").await;
    let earlier = insert_user(&pool, "earlier@example.com", "owner").await;
    sqlx::query("update users set created_at = now() - interval '1 day' where id = $1")
        .bind(earlier)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("update instance set name = 'Example Ltd', setup_completed_at = now()")
        .execute(&pool)
        .await
        .unwrap();

    migrator.run(&pool).await.unwrap();

    let created_by: Uuid = sqlx::query_scalar("select created_by from groups where is_company")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(created_by, earlier);
    assert_ne!(created_by, later);
}

#[sqlx::test(migrations = false)]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn instances_not_yet_set_up_get_their_company_group_from_setup(pool: PgPool) {
    let migrator = &beacon_server::db::MIGRATOR;
    migrator.run_to(ACCOUNTS_VERSION, &pool).await.unwrap();

    migrator.run(&pool).await.unwrap();

    let groups: i64 = sqlx::query_scalar("select count(*) from groups")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(groups, 0);
}
