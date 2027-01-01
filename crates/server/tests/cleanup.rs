//! The hourly clean-up, run directly: what it deletes and what it keeps, and one replica at a
//! time.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::time::{Duration, SystemTime};

use beacon_server::cleanup::{self, Report};
use beacon_server::media::Media;
use common::accounts::TestApp;
use common::groups::{answer, group_uri, id_of, post_uri};
use common::media::PDF;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

fn media_of(app: &TestApp) -> Media {
    app.state.media().expect("test servers have media").clone()
}

async fn clean_up(app: &TestApp) -> Report {
    cleanup::run(&app.db, &media_of(app))
        .await
        .unwrap()
        .expect("nobody else is cleaning up")
}

/// Whether the media item still has its row, and files.
async fn exists(app: &TestApp, id: Uuid) -> (bool, bool) {
    let row: bool = sqlx::query_scalar("select exists (select 1 from media where id = $1)")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    let id = id.to_string();
    let files = app
        .media_root()
        .join("objects")
        .join(&id[id.len() - 2..])
        .join(&id)
        .exists();
    (row, files)
}

async fn backdate(app: &TestApp, sql: &'static str, id: Uuid) {
    sqlx::query(sql).bind(id).execute(&app.db).await.unwrap();
}

/// A link-preview image, stored with its `large` variant, created `hours_ago`.
async fn preview_image(app: &TestApp, hours_ago: i32) -> Uuid {
    let id = Uuid::now_v7();
    let key = beacon_server::media::store::storage_key(id);
    media_of(app)
        .store()
        .put_bytes(&format!("{key}/large"), b"not really a jpeg".to_vec())
        .await
        .unwrap();
    sqlx::query(
        "insert into media (id, kind, name, content_type, size, width, height, storage_key, \
                            created_at) \
         values ($1, 'image', 'og.jpg', 'image/jpeg', 17, 1200, 630, $2, \
                 now() - make_interval(hours => $3))",
    )
    .bind(id)
    .bind(key)
    .bind(hours_ago)
    .execute(&app.db)
    .await
    .unwrap();
    id
}

async fn preview(app: &TestApp, url: &str, image: Option<Uuid>, expired_days_ago: i32) {
    sqlx::query(
        "insert into link_previews (url, status, title, image_media_id, expires_at) \
         values ($1, 'ok', 'A page', $2, now() - make_interval(days => $3))",
    )
    .bind(url)
    .bind(image)
    .bind(expired_days_ago)
    .execute(&app.db)
    .await
    .unwrap();
}

async fn preview_urls(app: &TestApp) -> Vec<String> {
    sqlx::query_scalar("select url from link_previews order by url")
        .fetch_all(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unattached_uploads_go_after_a_day(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let old = id_of(&app.upload(&ada, "old.pdf", PDF).await);
    let recent = id_of(&app.upload(&ada, "recent.pdf", PDF).await);
    let attached = id_of(&app.upload(&ada, "attached.pdf", PDF).await);
    let (status, _) = answer(
        app.send(
            ada.post(&group_uri(&group, "/posts"))
                .json(json!({"body": "With a file", "attachments": [{"id": attached}]})),
        )
        .await,
    )
    .await;
    assert_eq!(status.as_u16(), 201);
    for id in [old, attached] {
        backdate(
            &app,
            "update media set created_at = now() - interval '25 hours' where id = $1",
            id,
        )
        .await;
    }
    backdate(
        &app,
        "update media set created_at = now() - interval '23 hours' where id = $1",
        recent,
    )
    .await;

    let report = clean_up(&app).await;

    assert_eq!(report.unattached_uploads, 1);
    assert_eq!(exists(&app, old).await, (false, false));
    assert_eq!(exists(&app, recent).await, (true, true));
    assert_eq!(exists(&app, attached).await, (true, true));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn detached_attachments_go_30_days_after_an_edit_removed_them(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let long_ago = id_of(&app.upload(&ada, "a.pdf", PDF).await);
    let lately = id_of(&app.upload(&ada, "b.pdf", PDF).await);
    let kept = id_of(&app.upload(&ada, "c.pdf", PDF).await);
    let (_, post) = answer(
        app.send(ada.post(&group_uri(&group, "/posts")).json(json!({
            "body": "Files",
            "attachments": [{"id": long_ago}, {"id": lately}, {"id": kept}],
        })))
        .await,
    )
    .await;
    app.send(ada.patch(&post_uri(&post, ""), json!({"attachments": [{"id": kept}]})))
        .await;
    backdate(
        &app,
        "update media set detached_at = now() - interval '31 days' where id = $1",
        long_ago,
    )
    .await;
    backdate(
        &app,
        "update media set detached_at = now() - interval '29 days' where id = $1",
        lately,
    )
    .await;

    let report = clean_up(&app).await;

    assert_eq!(report.detached_attachments, 1);
    assert_eq!(exists(&app, long_ago).await, (false, false));
    assert_eq!(exists(&app, lately).await, (true, true));
    assert_eq!(exists(&app, kept).await, (true, true));
    let (_, now) = answer(app.send(ada.get(&post_uri(&post, ""))).await).await;
    assert_eq!(now["attachments"][0]["id"], json!(kept));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn expired_previews_go_after_30_days_with_images_nothing_uses(db: PgPool) {
    let app = TestApp::new(db);
    let gone_image = preview_image(&app, 24 * 40).await;
    let kept_image = preview_image(&app, 24 * 40).await;
    let orphan = preview_image(&app, 2).await;
    let being_stored = preview_image(&app, 0).await;
    preview(&app, "https://gone.test/", Some(gone_image), 31).await;
    preview(&app, "https://stale.test/", Some(kept_image), 29).await;
    preview(&app, "https://fresh.test/", None, -7).await;

    let report = clean_up(&app).await;

    assert_eq!(
        (report.expired_previews, report.unused_preview_images),
        (1, 2)
    );
    assert_eq!(
        preview_urls(&app).await,
        ["https://fresh.test/", "https://stale.test/"]
    );
    assert_eq!(exists(&app, gone_image).await, (false, false));
    assert_eq!(exists(&app, orphan).await, (false, false));
    assert_eq!(exists(&app, kept_image).await, (true, true));
    assert_eq!(exists(&app, being_stored).await, (true, true));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn failed_jobs_go_after_a_week(db: PgPool) {
    let app = TestApp::new(db);
    for (key, failed) in [("old", Some(8)), ("recent", Some(6)), ("pending", None)] {
        sqlx::query(
            "insert into jobs (kind, payload, dedupe_key, failed_at) \
             values ('test.kind', '{}', $1, now() - make_interval(days => $2))",
        )
        .bind(key)
        .bind(failed)
        .execute(&app.db)
        .await
        .unwrap();
    }

    let report = clean_up(&app).await;

    assert_eq!(report.failed_jobs, 1);
    let left: Vec<String> = sqlx::query_scalar("select dedupe_key from jobs order by dedupe_key")
        .fetch_all(&app.db)
        .await
        .unwrap();
    assert_eq!(left, ["pending", "recent"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn spooled_files_left_by_a_crash_go_after_an_hour(db: PgPool) {
    let app = TestApp::new(db);
    let tmp = app.media_root().join("tmp");
    let stale = tmp.join("upload-stale.part");
    let current = tmp.join("upload-current.part");
    for path in [&stale, &current] {
        std::fs::write(path, b"partial").unwrap();
    }
    std::fs::File::options()
        .write(true)
        .open(&stale)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(2 * 60 * 60))
        .unwrap();

    let report = clean_up(&app).await;

    assert_eq!(report.stale_spools, 1);
    assert!(!stale.exists());
    assert!(current.exists());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_and_comments_not_yet_indexed_for_search_are_indexed(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "History", "open").await;
    // As a post and comment written before search (or by anything that left it out) would be.
    let post = Uuid::now_v7();
    sqlx::query("insert into posts (id, group_id, author_id, body) values ($1, $2, $3, $4)")
        .bind(post)
        .bind(id_of(&group))
        .bind(owner.id)
        .bind("**Walrus** news")
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("insert into comments (id, post_id, author_id, body) values ($1, $2, $3, $4)")
        .bind(Uuid::now_v7())
        .bind(post)
        .bind(owner.id)
        .bind("_Walrus_ comment")
        .execute(&app.db)
        .await
        .unwrap();

    let report = clean_up(&app).await;

    assert_eq!(report.search_indexed, 2);
    let texts: Vec<Option<String>> = sqlx::query_scalar(
        "select plain_text from posts where id = $1 \
         union all select plain_text from comments where post_id = $1 order by 1",
    )
    .bind(post)
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(
        texts,
        [
            Some("Walrus comment".to_owned()),
            Some("Walrus news".to_owned())
        ]
    );
    assert_eq!(clean_up(&app).await.search_indexed, 0, "nothing left to do");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn one_replica_cleans_up_at_a_time(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let old = id_of(&app.upload(&ada, "old.pdf", PDF).await);
    backdate(
        &app,
        "update media set created_at = now() - interval '25 hours' where id = $1",
        old,
    )
    .await;
    let mut other_replica = app.db.acquire().await.unwrap();
    let held: bool = sqlx::query_scalar("select pg_try_advisory_lock($1)")
        .bind(0x6265_6163_6f6e_2e63_i64)
        .fetch_one(&mut *other_replica)
        .await
        .unwrap();
    assert!(held);

    let skipped = cleanup::run(&app.db, &media_of(&app)).await.unwrap();

    assert_eq!(skipped, None);
    assert_eq!(exists(&app, old).await, (true, true));
    sqlx::query("select pg_advisory_unlock($1)")
        .bind(0x6265_6163_6f6e_2e63_i64)
        .execute(&mut *other_replica)
        .await
        .unwrap();
    drop(other_replica);
    assert_eq!(clean_up(&app).await.unattached_uploads, 1);
}
