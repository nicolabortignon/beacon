//! The accounts schema (migration 0002): constraints the server relies on.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

use sqlx::PgPool;
use uuid::Uuid;

async fn insert_user(pool: &PgPool, email: &str, name: &str) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        "insert into users (email, display_name, org_role) values ($1, $2, 'member') returning id",
    )
    .bind(email)
    .bind(name)
    .fetch_one(pool)
    .await
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn emails_are_unique_ignoring_case(pool: PgPool) {
    insert_user(&pool, "Ada@Example.com", "Ada").await.unwrap();

    let duplicate = insert_user(&pool, "ada@example.COM", "Ada again").await;

    assert!(duplicate.is_err(), "a second account with the same email");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn identities_are_keyed_on_provider_tenant_and_subject(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com", "Ada").await.unwrap();
    let grace = insert_user(&pool, "grace@example.com", "Grace")
        .await
        .unwrap();
    let link = |user: Uuid, provider: &'static str, tenant: &'static str, subject: &'static str| {
        sqlx::query(
            "insert into identities (user_id, provider, tenant, subject) values ($1, $2, $3, $4)",
        )
        .bind(user)
        .bind(provider)
        .bind(tenant)
        .bind(subject)
        .execute(&pool)
    };

    link(ada, "entra", "tenant-a", "object-1").await.unwrap();
    // The same subject in another tenant is another person.
    link(grace, "entra", "tenant-b", "object-1").await.unwrap();

    assert!(link(grace, "entra", "tenant-a", "object-1").await.is_err());
    assert!(
        link(grace, "saml", "", "x").await.is_err(),
        "unknown provider"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_directory_searches_name_email_title_and_department(pool: PgPool) {
    let id = insert_user(&pool, "Ada@Example.com", "Ada Lovelace")
        .await
        .unwrap();
    sqlx::query("update users set job_title = 'Analyst', department = 'Engines' where id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();

    let search_text: String = sqlx::query_scalar("select search_text from users where id = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();

    assert_eq!(search_text, "ada lovelace ada@example.com analyst engines");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn roles_statuses_and_clients_are_checked(pool: PgPool) {
    let bad_role = sqlx::query(
        "insert into users (email, display_name, org_role) values ('x@example.com', 'X', 'root')",
    )
    .execute(&pool)
    .await;
    assert!(bad_role.is_err(), "org_role must be owner, admin or member");

    let ada = insert_user(&pool, "ada@example.com", "Ada").await.unwrap();
    let bad_client = sqlx::query(
        "insert into sessions (user_id, token_hash, client, expires_at) \
         values ($1, sha256('t'), 'desktop', now())",
    )
    .bind(ada)
    .execute(&pool)
    .await;
    assert!(bad_client.is_err(), "client must be web or mobile");

    let owner_invite = sqlx::query(
        "insert into invites (email, org_role, invited_by, token_hash, expires_at) \
         values ('new@example.com', 'owner', $1, sha256('t'), now())",
    )
    .bind(ada)
    .execute(&pool)
    .await;
    assert!(owner_invite.is_err(), "invites grant admin or member only");

    let own_manager = sqlx::query("update users set manager_id = id where id = $1")
        .bind(ada)
        .execute(&pool)
        .await;
    assert!(own_manager.is_err(), "nobody manages themselves");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_instance_starts_without_a_setup_token(pool: PgPool) {
    let (name, completed, token): (
        Option<String>,
        Option<time::OffsetDateTime>,
        Option<Vec<u8>>,
    ) = sqlx::query_as("select name, setup_completed_at, setup_token_hash from instance")
        .fetch_one(&pool)
        .await
        .unwrap();

    assert_eq!((name, completed, token), (None, None, None));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivating_someone_revokes_all_their_sessions(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com", "Ada").await.unwrap();
    let grace = insert_user(&pool, "grace@example.com", "Grace")
        .await
        .unwrap();
    for (user, token) in [(ada, "a1"), (ada, "a2"), (grace, "g1")] {
        sqlx::query(
            "insert into sessions (user_id, token_hash, client, expires_at) \
             values ($1, sha256($2::bytea), 'web', now() + interval '1 day')",
        )
        .bind(user)
        .bind(token)
        .execute(&pool)
        .await
        .unwrap();
    }

    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(ada)
        .execute(&pool)
        .await
        .unwrap();

    let open: Vec<Uuid> =
        sqlx::query_scalar("select user_id from sessions where revoked_at is null")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(open, [grace]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivating_someone_revokes_their_pending_invites(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com", "Ada").await.unwrap();
    let grace = insert_user(&pool, "grace@example.com", "Grace")
        .await
        .unwrap();
    let invite = |by: Uuid, email: &'static str, accepted: bool| {
        sqlx::query(
            "insert into invites (email, org_role, invited_by, token_hash, expires_at, accepted_at) \
             values ($1, 'member', $2, sha256($1::bytea), now() + interval '7 days', \
                     case when $3 then now() end)",
        )
        .bind(email)
        .bind(by)
        .bind(accepted)
        .execute(&pool)
    };
    invite(ada, "pending@example.com", false).await.unwrap();
    invite(ada, "accepted@example.com", true).await.unwrap();
    invite(grace, "graces@example.com", false).await.unwrap();

    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(ada)
        .execute(&pool)
        .await
        .unwrap();

    let revoked: Vec<String> = sqlx::query_scalar(
        "select email::text from invites where revoked_at is not null order by email",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(revoked, ["pending@example.com"]);
}
