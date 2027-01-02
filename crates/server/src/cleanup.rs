//! The hourly clean-up. One replica runs it at a time, holding a Postgres advisory lock. It
//! deletes:
//!
//! - chat attachments whose message went (`purge_at`, set when their rows go), files and rows,
//!   within the hour: nobody could read them from the moment their message went; and sample
//!   people's photos whose removal couldn't delete them after its commit (`purge_at` too);
//! - unattached uploads older than 24 hours, files and rows;
//! - attachments detached more than 30 days ago, files and rows (nothing refers to them any
//!   more: an edit removed them from their post);
//! - link-preview rows that expired over 30 days ago, and preview images no preview uses any
//!   more (older than an hour, so an image being stored isn't taken before its preview);
//! - failed jobs older than 7 days;
//! - notifications older than 90 days, read or not;
//! - spooled upload files older than an hour, left by uploads cut off by a crash (uploads give up
//!   after 30 minutes).
//!
//! Rows go first, then their files, so no row ever points at deleted files; each deletion's
//! files go straight after it, so a later step that fails leaves no file without its row. A file
//! whose deletion fails is only wasted space, and the failure is logged.
//!
//! Then it indexes, for search, posts and comments that have no reader's text yet
//! ([`search::backfill`]): those written before search, after a start whose indexing was cut
//! off, or by anything that left it out. With none, that's one lookup on a partial index per
//! table. The first clean-up runs at start.

use std::time::Duration;

use sqlx::PgPool;

use crate::media::Media;
use crate::notifications;
use crate::search;

/// How often the clean-up runs.
pub const INTERVAL: Duration = Duration::from_secs(60 * 60);
/// Spooled upload files older than this are left over from a crash.
const STALE_SPOOL: Duration = Duration::from_secs(60 * 60);
/// The advisory lock that lets one replica at a time clean up: the bytes of "beacon.c".
const LOCK: i64 = 0x6265_6163_6f6e_2e63;

/// What one clean-up deleted.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Report {
    /// Media due for purging: chat attachments whose message went, and sample people's photos
    /// a removal of sample data let go of but couldn't delete.
    pub purged_chat_attachments: u64,
    pub unattached_uploads: u64,
    pub detached_attachments: u64,
    pub expired_previews: u64,
    pub unused_preview_images: u64,
    pub failed_jobs: u64,
    pub stale_spools: u64,
    pub old_notifications: u64,
    /// Posts and comments indexed for search.
    pub search_indexed: u64,
}

/// Cleans up, unless another replica is already doing it: then returns `None`.
pub async fn run(db: &PgPool, media: &Media) -> anyhow::Result<Option<Report>> {
    let mut lock = db.acquire().await?;
    // Closed, not returned to the pool, if this is cancelled while holding the lock, so the lock
    // can't outlive the clean-up.
    lock.close_on_drop();
    let locked: bool = sqlx::query_scalar("select pg_try_advisory_lock($1)")
        .bind(LOCK)
        .fetch_one(&mut *lock)
        .await?;
    if !locked {
        return Ok(None);
    }
    let report = clean_up(db, media).await;
    sqlx::query("select pg_advisory_unlock($1)")
        .bind(LOCK)
        .execute(&mut *lock)
        .await?;
    report.map(Some)
}

/// Runs the clean-up at start-up, then every hour, until dropped.
pub async fn run_hourly(db: PgPool, media: Media) {
    let mut ticks = tokio::time::interval(INTERVAL);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        // A task of its own, so a run that panics doesn't stop the next ones.
        let (db, media) = (db.clone(), media.clone());
        match tokio::spawn(async move { run(&db, &media).await }).await {
            Ok(Ok(Some(report))) if report != Report::default() => {
                tracing::info!(?report, "cleaned up");
            }
            Ok(Ok(_)) => {}
            Ok(Err(error)) => tracing::warn!(error = format!("{error:#}"), "the clean-up failed"),
            Err(error) => tracing::error!(%error, "the clean-up stopped"),
        }
    }
}

async fn clean_up(db: &PgPool, media: &Media) -> anyhow::Result<Report> {
    let purged: Vec<String> =
        sqlx::query_scalar("delete from media where purge_at <= now() returning storage_key")
            .fetch_all(db)
            .await?;
    delete_files(media, &purged).await;
    let unattached: Vec<String> = sqlx::query_scalar(
        "delete from media \
         where owner_id is not null and attached_at is null and detached_at is null \
           and created_at < now() - interval '24 hours' \
         returning storage_key",
    )
    .fetch_all(db)
    .await?;
    delete_files(media, &unattached).await;
    let detached: Vec<String> = sqlx::query_scalar(
        "delete from media where detached_at < now() - interval '30 days' returning storage_key",
    )
    .fetch_all(db)
    .await?;
    delete_files(media, &detached).await;
    let expired_previews =
        sqlx::query("delete from link_previews where expires_at < now() - interval '30 days'")
            .execute(db)
            .await?
            .rows_affected();
    // Preview images are never attached: `attached_at is null` changes nothing but lets
    // `media_unattached_idx` find them.
    let unused_images: Vec<String> = sqlx::query_scalar(
        "delete from media m \
         where m.owner_id is null and m.attached_at is null \
           and m.created_at < now() - interval '1 hour' \
           and not exists (select 1 from link_previews lp where lp.image_media_id = m.id) \
         returning m.storage_key",
    )
    .fetch_all(db)
    .await?;
    delete_files(media, &unused_images).await;
    let failed_jobs = sqlx::query("delete from jobs where failed_at < now() - interval '7 days'")
        .execute(db)
        .await?
        .rows_affected();
    let old_notifications = notifications::delete_old(db).await?;
    let stale_spools = media.store().remove_stale_spools(STALE_SPOOL).await?;
    let search_indexed = search::backfill(db.clone()).await?;

    Ok(Report {
        purged_chat_attachments: purged.len() as u64,
        unattached_uploads: unattached.len() as u64,
        detached_attachments: detached.len() as u64,
        expired_previews,
        unused_preview_images: unused_images.len() as u64,
        failed_jobs,
        stale_spools: stale_spools as u64,
        old_notifications,
        search_indexed,
    })
}

/// Deletes the files of media whose rows have just gone, logging any it can't.
async fn delete_files(media: &Media, keys: &[String]) {
    for key in keys {
        if let Err(error) = media.store().delete_prefix(key).await {
            tracing::warn!(%error, key, "can't delete the files of deleted media");
        }
    }
}
