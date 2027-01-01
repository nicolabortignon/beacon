//! The media schema (migration 0006): uploads, post attachments, the link-preview cache, the job
//! queue and the new post columns, with the constraints the server relies on.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

use sqlx::PgPool;
use uuid::Uuid;

async fn insert_user(pool: &PgPool, email: &str) -> Uuid {
    sqlx::query_scalar(
        "insert into users (email, display_name, org_role) values ($1, $1, 'member') returning id",
    )
    .bind(email)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn insert_post(pool: &PgPool, author: Uuid, body: &str) -> Result<Uuid, sqlx::Error> {
    let group: Uuid = sqlx::query_scalar(
        "insert into groups (name, privacy, created_by) values ('G', 'open', $1) returning id",
    )
    .bind(author)
    .fetch_one(pool)
    .await?;
    sqlx::query_scalar(
        "insert into posts (group_id, author_id, body) values ($1, $2, $3) returning id",
    )
    .bind(group)
    .bind(author)
    .bind(body)
    .fetch_one(pool)
    .await
}

async fn insert_media(pool: &PgPool, owner: Option<Uuid>, kind: &str) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into media (id, owner_id, kind, name, content_type, size, storage_key) \
         values ($1, $2, $3, 'a.bin', 'application/octet-stream', 1, $4)",
    )
    .bind(id)
    .bind(owner)
    .bind(kind)
    .bind(format!("00/{id}"))
    .execute(pool)
    .await?;
    Ok(id)
}

async fn attach(pool: &PgPool, post: Uuid, media: Uuid, position: i16) -> Result<(), sqlx::Error> {
    sqlx::query("insert into post_attachments (post_id, media_id, position) values ($1, $2, $3)")
        .bind(post)
        .bind(media)
        .bind(position)
        .execute(pool)
        .await
        .map(drop)
}

async fn enqueue(pool: &PgPool, kind: &str, key: Option<&str>) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        "insert into jobs (kind, payload, dedupe_key) values ($1, '{}', $2) returning id",
    )
    .bind(kind)
    .bind(key)
    .fetch_one(pool)
    .await
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn media_is_an_image_or_a_file_and_link_preview_images_have_no_owner(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;

    assert!(insert_media(&pool, Some(ada), "image").await.is_ok());
    assert!(insert_media(&pool, Some(ada), "file").await.is_ok());
    assert!(insert_media(&pool, None, "image").await.is_ok());
    assert!(insert_media(&pool, Some(ada), "video").await.is_err());
    let (attached, animated, placeholder): (Option<time::OffsetDateTime>, bool, Option<String>) =
        sqlx::query_as("select attached_at, animated, placeholder from media limit 1")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((attached, animated, placeholder), (None, false, None));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_upload_belongs_to_one_post_at_most(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;
    let first = insert_post(&pool, ada, "First").await.unwrap();
    let second = insert_post(&pool, ada, "Second").await.unwrap();
    let photo = insert_media(&pool, Some(ada), "image").await.unwrap();

    attach(&pool, first, photo, 0).await.unwrap();

    assert!(attach(&pool, second, photo, 0).await.is_err());
    let alt: String = sqlx::query_scalar("select alt_text from post_attachments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(alt, "");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_have_link_preview_columns_and_may_be_empty(pool: PgPool) {
    let ada = insert_user(&pool, "ada@example.com").await;

    let empty = insert_post(&pool, ada, "").await;

    let (url, off): (Option<String>, bool) =
        sqlx::query_as("select link_preview_url, link_preview_off from posts where id = $1")
            .bind(empty.unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((url, off), (None, false));
    assert!(insert_post(&pool, ada, &"x".repeat(20_000)).await.is_ok());
    assert!(insert_post(&pool, ada, &"x".repeat(20_001)).await.is_err());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn link_previews_are_ok_or_failed(pool: PgPool) {
    let insert = |status: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "insert into link_previews (url, status, expires_at) \
                 values ($1, $2, now() + interval '1 hour')",
            )
            .bind(format!("https://example.com/{status}"))
            .bind(status)
            .execute(&pool)
            .await
        }
    };

    assert!(insert("ok").await.is_ok());
    assert!(insert("failed").await.is_ok());
    assert!(insert("pending").await.is_err());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn one_live_job_per_kind_and_dedupe_key(pool: PgPool) {
    let first = enqueue(&pool, "link_preview.fetch", Some("https://a.test/"))
        .await
        .unwrap();

    assert!(
        enqueue(&pool, "link_preview.fetch", Some("https://a.test/"))
            .await
            .is_err()
    );
    assert!(
        enqueue(&pool, "other.kind", Some("https://a.test/"))
            .await
            .is_ok()
    );
    assert!(enqueue(&pool, "link_preview.fetch", None).await.is_ok());
    assert!(enqueue(&pool, "link_preview.fetch", None).await.is_ok());
    sqlx::query("update jobs set failed_at = now() where id = $1")
        .bind(first)
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        enqueue(&pool, "link_preview.fetch", Some("https://a.test/"))
            .await
            .is_ok(),
        "a failed job no longer holds its key"
    );
    let (attempts, max_attempts): (i32, i32) =
        sqlx::query_as("select attempts, max_attempts from jobs where id = $1")
            .bind(first)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((attempts, max_attempts), (0, 5));
}
