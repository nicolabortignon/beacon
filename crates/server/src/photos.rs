//! Profile photos (Canopus slice 3).
//!
//! People set, replace and remove their own photo; owners and admins remove anyone's, for
//! moderation, and that's audited (`user.photo_removed`). A photo comes from one of the person's
//! uploads and is remade by the media worker, never in the server, as two opaque squares cropped
//! from the centre (`beacon_media::process_photo`): `large`, up to 512 px, and `thumb`, 128 px.
//! It's media of its own, attached from the moment it becomes the photo, and served by
//! `GET /media/{id}/{variant}` to anyone signed in, but only while it's someone's photo.
//!
//! **Where a photo came from** (for Dubhe, the Entra sync, decided by the owner): `photo_source`
//! says `upload` or `entra` while there's a photo. Canopus only writes `upload`. A person's own
//! upload clears `photo_removed_by_admin_at`; an owner's or admin's removal sets it, and while
//! it's set Dubhe brings no Entra photo back.
//!
//! Every change locks the person's row (after the admin console's lock, for removals by owners
//! and admins), so changes to one person's photo happen one at a time, and each is audited in
//! its transaction.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::postgres::{PgTypeInfo, PgValueRef};
use sqlx::{PgConnection, Postgres};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, Problem};
use crate::media::pipeline::{MIN_PHOTO_SIDE, VariantName};
use crate::media::store::storage_key;
use crate::media::{
    AttachmentKind, MEDIA_PATH, Media, MediaRow, media_columns, processing, upload as uploads,
};
use crate::users::{self, User, UserStatus, user_columns};
use crate::{AppState, people_admin, policy};

/// The variants a photo is stored as.
pub(crate) const PHOTO_VARIANTS: [VariantName; 2] = [VariantName::Large, VariantName::Thumb];

const CHOOSE_AN_IMAGE: &str = "Choose a JPEG, PNG, GIF or WebP image.";
const UPLOAD_AGAIN: &str = "This upload isn't available. Upload the photo again.";
/// `beacon_media::MediaError::TooSmall`'s words, said before the worker is asked.
const TOO_SMALL: &str = "Choose a photo at least 128 pixels wide and tall.";
/// An image whose short side is 128 px or more, but whose `large` variant (the photo's source,
/// at most 1,600 px long) is under 128 px on its short side: a long side more than 12.5 times
/// the short one. Any image up to 12 times is taken.
const TOO_THIN: &str = "This photo is too long and thin. Choose one whose long side is at most 12 times its short side.";
const MODERATORS: &str = "Only the organisation's owners and admins can remove someone's photo.";
const NOT_ACTIVE: &str = "Only active people can change their photo.";

/// A person's profile photo, square, cropped from the centre: paths under the server's origin.
/// A new photo has new paths, so clients may keep each as long as they like.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PersonPhoto {
    /// 128 × 128 px, for lists and small avatars.
    #[schema(example = "/api/v1/media/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/thumb")]
    pub thumb: String,
    /// Up to 512 × 512 px (smaller when the photo was), for the profile.
    #[schema(example = "/api/v1/media/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/large")]
    pub large: String,
}

impl PersonPhoto {
    /// The photo whose media is `id`.
    pub fn of(id: Uuid) -> Self {
        Self {
            thumb: format!("{MEDIA_PATH}/{id}/thumb"),
            large: format!("{MEDIA_PATH}/{id}/large"),
        }
    }
}

// Read straight from `users.photo_media_id`, a column every query that lists people already
// reads, so `Option<PersonPhoto>` needs no join: `null` is no photo.
impl sqlx::Type<Postgres> for PersonPhoto {
    fn type_info() -> PgTypeInfo {
        <Uuid as sqlx::Type<Postgres>>::type_info()
    }

    fn compatible(ty: &PgTypeInfo) -> bool {
        <Uuid as sqlx::Type<Postgres>>::compatible(ty)
    }
}

impl<'r> sqlx::Decode<'r, Postgres> for PersonPhoto {
    fn decode(value: PgValueRef<'r>) -> Result<Self, sqlx::error::BoxDynError> {
        <Uuid as sqlx::Decode<Postgres>>::decode(value).map(Self::of)
    }
}

/// `PUT /users/me/photo`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetPhotoRequest {
    /// One of the caller's uploads (`POST /uploads`) that no post has: a JPEG, PNG, GIF or WebP
    /// at least 128 px on each side.
    pub upload_id: Uuid,
}

/// Set my profile photo
///
/// Makes one of the caller's uploads their profile photo. Upload it first (`POST /uploads`:
/// JPEG, PNG, GIF or WebP, as for any image; SVG isn't an image there). It must be at least 128
/// px on each side, both as uploaded and in its `large` variant (at most 1,600 px long), which
/// the media worker remakes (an animation's first frame) as two JPEG squares cropped from the
/// centre, laid over white, with no metadata but the colour profile: `large`, up to 512 px, and
/// `thumb`, 128 px. Nothing is scaled up. The photo is media of its own; the upload stops being
/// served, and is deleted with its files 30 days later. A photo it replaces stops being served
/// at once. Audited (`user.updated` with `photo`). At most 10 new photos an hour, counted before
/// the image is processed.
#[utoipa::path(
    put,
    path = "/v1/users/me/photo",
    tag = "people",
    operation_id = "setMyPhoto",
    security(("session" = []), ("bearer" = [])),
    request_body = SetPhotoRequest,
    responses(
        (status = 200, description = "The caller's account, with the new photo.", body = User),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller was deactivated while the request waited.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `uploadId`: not one of the caller's uploads that no post or chat message has, not an image (an SVG, say), smaller than 128 px on a side, so long and thin that its `large` variant (at most 1,600 px long, which the photo is made from) is under 128 px on its short side (a long side more than 12.5 times the short one), or an image the worker refused or couldn't process.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`: 10 new photos an hour, or 10 images of the caller's waiting to be processed.", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "`busy`: the server is busy with other images, and this one waited 2 minutes for its turn. Try again after the `Retry-After` header's seconds (30).", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set_mine(
    State(state): State<AppState>,
    auth: AuthSession,
    media: Media,
    ApiJson(request): ApiJson<SetPhotoRequest>,
) -> Result<Json<User>, ApiError> {
    if !policy::can_change_own_photo(auth.user.org_role) {
        return Err(ApiError::Forbidden(NOT_ACTIVE));
    }
    let source = usable_upload(&auth, request.upload_id).await?;
    state
        .rate_limiter()
        .check(&[(Limit::ProfilePhoto, rate_limit::user_key(auth.user.id))])?;
    let (bytes, format) = uploads::large_still(&media, &source)
        .await?
        .ok_or_else(|| ApiError::invalid("uploadId", UPLOAD_AGAIN))?;
    let processed = processing::clean_photo(&media, auth.user.id, bytes, format).await?;
    let id = Uuid::now_v7();
    let row = MediaRow::image(
        id,
        Some(auth.user.id),
        "photo",
        &processed,
        VariantName::Large,
        &PHOTO_VARIANTS,
        storage_key(id),
    );
    // On record before any file is written: cut off from here on, it's an unattached upload,
    // which the clean-up removes, files and all.
    row.insert(&auth.db).await?;
    if let Err(error) =
        uploads::store_variants(&media, &row.storage_key, processed, &PHOTO_VARIANTS).await
    {
        take_back(&auth.db, &media, &row).await;
        return Err(error);
    }
    match make_current(&auth, row.id, source.id).await {
        Ok(user) => Ok(Json(user)),
        Err(error) => {
            take_back(&auth.db, &media, &row).await;
            Err(error)
        }
    }
}

/// Takes back a photo that didn't become the person's, as far as anyone here can tell: its row
/// first, and only while nobody's photo is it (a commit can go through and its answer still be
/// lost), then its files, only once the row has gone. Whatever is left behind is an unattached
/// upload, which the clean-up removes.
async fn take_back(db: &sqlx::PgPool, media: &Media, row: &MediaRow) {
    let deleted = sqlx::query(
        "delete from media where id = $1 \
         and not exists (select 1 from users where photo_media_id = $1)",
    )
    .bind(row.id)
    .execute(db)
    .await;
    match deleted {
        Ok(done) if done.rows_affected() == 1 => {
            if let Err(error) = media.store().delete_prefix(&row.storage_key).await {
                tracing::warn!(%error, "can't remove the files of a photo that wasn't made; the clean-up will");
            }
        }
        Ok(_) => tracing::warn!("a photo whose change failed is someone's photo after all; kept"),
        Err(error) => {
            tracing::warn!(%error, "can't remove a photo that wasn't made; the clean-up will");
        }
    }
}

/// The upload `id` if the caller may make it their photo: theirs, on no post or chat message (by
/// its attachment rows as well as `attached_at`, so no attachment ever becomes something anyone
/// signed in can see), an image, and at least 128 px on each side, as uploaded and in its `large`
/// variant. `validation_failed` on `uploadId` otherwise.
async fn usable_upload(auth: &AuthSession, id: Uuid) -> Result<MediaRow, ApiError> {
    let row = sqlx::query_as::<_, MediaRow>(concat!(
        "select ",
        media_columns!(),
        " from media m where m.id = $1 \
         and not exists (select 1 from post_attachments pa where pa.media_id = m.id) \
         and not exists (select 1 from chat_message_attachments cma where cma.media_id = m.id)"
    ))
    .bind(id)
    .fetch_optional(&auth.db)
    .await?
    .filter(|row| {
        row.owner_id == Some(auth.user.id) && row.attached_at.is_none() && row.detached_at.is_none()
    })
    .ok_or_else(|| ApiError::invalid("uploadId", UPLOAD_AGAIN))?;
    if row.kind != AttachmentKind::Image {
        return Err(ApiError::invalid("uploadId", CHOOSE_AN_IMAGE));
    }
    let side = |pixels: Option<i32>| u32::try_from(pixels.unwrap_or(0)).unwrap_or(0);
    let (width, height) = (side(row.width), side(row.height));
    if width.min(height) < MIN_PHOTO_SIDE {
        return Err(ApiError::invalid("uploadId", TOO_SMALL));
    }
    // The photo is made from the upload's `large` variant, scaled down to 1,600 px long: a long,
    // thin image can be tall enough as uploaded and too thin there.
    let (large_width, large_height) = VariantName::Large.size_for(width, height);
    if large_width.min(large_height) < MIN_PHOTO_SIDE {
        return Err(ApiError::invalid("uploadId", TOO_THIN));
    }
    Ok(row)
}

/// The person's photo columns, held `for no key update` until the transaction ends (which leaves
/// chat's `for key share` reads of people alone), so changes to one person's photo happen one at
/// a time.
#[derive(sqlx::FromRow)]
struct Held {
    #[sqlx(try_from = "String")]
    status: UserStatus,
    photo_media_id: Option<Uuid>,
    photo_source: Option<String>,
}

async fn hold(conn: &mut PgConnection, person: Uuid) -> Result<Option<Held>, sqlx::Error> {
    sqlx::query_as::<_, Held>(
        "select status, photo_media_id, photo_source from users where id = $1 \
         for no key update",
    )
    .bind(person)
    .fetch_optional(conn)
    .await
}

/// Holds the caller's own row, refusing if they aren't active any more (deactivated while the
/// request waited).
async fn hold_own(conn: &mut PgConnection, auth: &AuthSession) -> Result<Held, ApiError> {
    hold(conn, auth.user.id)
        .await?
        .filter(|held| held.status == UserStatus::Active)
        .ok_or(ApiError::Forbidden(NOT_ACTIVE))
}

/// Makes the stored photo `photo` the caller's, holding their row: the old one detached, the new
/// one attached, `photo_source` `upload` and any admin's block on Entra's photo lifted, the change
/// audited, and the upload it came from detached if no post took it meanwhile. Returns the
/// caller as they are now.
async fn make_current(auth: &AuthSession, photo: Uuid, source: Uuid) -> Result<User, ApiError> {
    let mut tx = auth.db.begin().await?;
    let held = hold_own(&mut tx, auth).await?;
    if let Some(old) = held.photo_media_id {
        detach(&mut tx, old).await?;
    }
    sqlx::query("update media set attached_at = now() where id = $1")
        .bind(photo)
        .execute(&mut *tx)
        .await?;
    let user = sqlx::query_as::<_, User>(concat!(
        "update users as u set photo_media_id = $2, photo_source = 'upload', \
         photo_removed_by_admin_at = null, updated_at = now() where u.id = $1 returning ",
        user_columns!()
    ))
    .bind(auth.user.id)
    .bind(photo)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserUpdated,
            target_id: Some(auth.user.id),
            details: json!({"fields": ["photo"]}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    // Detached, not deleted, unless a post took it meanwhile: row and files go together in the
    // clean-up, so no file outlives its row.
    sqlx::query(
        "update media set detached_at = now() \
         where id = $1 and owner_id = $2 and attached_at is null and detached_at is null",
    )
    .bind(source)
    .bind(auth.user.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(user)
}

/// Detaches a photo that's no longer anyone's: it stops being served at once, and the clean-up
/// deletes it, files and all, 30 days later.
async fn detach(conn: &mut PgConnection, photo: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("update media set detached_at = now() where id = $1 and detached_at is null")
        .bind(photo)
        .execute(conn)
        .await
        .map(drop)
}

/// Remove my profile photo
///
/// Leaves the caller without a photo, so clients show their initials. The photo stops being
/// served at once. Without a photo, it changes nothing and writes no entry. Audited
/// (`user.updated` with `photo`). Not rate-limited.
#[utoipa::path(
    delete,
    path = "/v1/users/me/photo",
    tag = "people",
    operation_id = "removeMyPhoto",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The caller's account, without a photo.", body = User),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller was deactivated while the request waited.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove_mine(auth: AuthSession) -> Result<Json<User>, ApiError> {
    remove_own(&auth).await.map(Json)
}

/// Removes the caller's own photo, holding their row: detached, `photo_source` cleared, the change
/// audited as theirs (`user.updated`). Without a photo, changes nothing and writes no entry.
/// Returns the caller as they are now.
async fn remove_own(auth: &AuthSession) -> Result<User, ApiError> {
    if !policy::can_change_own_photo(auth.user.org_role) {
        return Err(ApiError::Forbidden(NOT_ACTIVE));
    }
    let mut tx = auth.db.begin().await?;
    let held = hold_own(&mut tx, auth).await?;
    let Some(old) = held.photo_media_id else {
        let user = sqlx::query_as::<_, User>(concat!(
            "select ",
            user_columns!(),
            " from users u where u.id = $1"
        ))
        .bind(auth.user.id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(user);
    };
    detach(&mut tx, old).await?;
    let user = sqlx::query_as::<_, User>(concat!(
        "update users as u set photo_media_id = null, photo_source = null, updated_at = now() \
         where u.id = $1 returning ",
        user_columns!()
    ))
    .bind(auth.user.id)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserUpdated,
            target_id: Some(auth.user.id),
            details: json!({"fields": ["photo"]}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(user)
}

/// Remove someone's profile photo
///
/// For moderation: an owner or admin removes anyone's photo (an offensive photo shouldn't wait
/// for its owner), deactivated people's included. It stops being served at once, and Entra's
/// photo (when Beacon syncs them) isn't brought back until the person uploads one of their own.
/// Nobody sets someone else's photo. Audited (`user.photo_removed`, with where the photo came
/// from: `upload` or `entra`). With the caller's own ID, anyone active removes their own photo,
/// exactly as `DELETE /users/me/photo` does (audited as `user.updated`, no block on Entra's
/// photo, and 204 even without a photo); that route also returns the account.
#[utoipa::path(
    delete,
    path = "/v1/users/{id}/photo",
    tag = "people",
    operation_id = "removePhoto",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 204, description = "Removed."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin (or no longer one when the removal's turn came), or, with the caller's own ID, deactivated while the request waited.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such person, or they have no photo.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove_theirs(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let person: Option<Uuid> = id.parse().ok();
    if person == Some(auth.user.id) {
        remove_own(&auth).await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    if !policy::can_remove_photo_of(auth.user.org_role) {
        return Err(ApiError::Forbidden(MODERATORS));
    }
    let person = person.ok_or(ApiError::NotFound)?;
    let mut tx = auth.db.begin().await?;
    // The console's lock first, as every owner's and admin's change to people takes it, then who
    // the caller is now: demoted or deactivated while this waited, they change nothing.
    people_admin::take_console_lock(&mut tx).await?;
    users::current_role(&mut tx, auth.user.id)
        .await?
        .filter(|role| policy::can_remove_photo_of(*role))
        .ok_or(ApiError::Forbidden(MODERATORS))?;
    let held = hold(&mut tx, person).await?.ok_or(ApiError::NotFound)?;
    let old = held.photo_media_id.ok_or(ApiError::NotFound)?;
    detach(&mut tx, old).await?;
    sqlx::query(
        "update users set photo_media_id = null, photo_source = null, \
         photo_removed_by_admin_at = now(), updated_at = now() where id = $1",
    )
    .bind(person)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserPhotoRemoved,
            target_id: Some(person),
            details: json!({"source": held.photo_source}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stored photo, as `set_mine` leaves one before making it current: a row owned by a new
    /// person, and its two files. Returns the person too.
    async fn stored_photo(db: &sqlx::PgPool, media: &Media) -> (Uuid, MediaRow) {
        let owner: Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role) \
             values ('ada@example.com', 'Ada', 'member') returning id",
        )
        .fetch_one(db)
        .await
        .unwrap();
        let id = Uuid::now_v7();
        let row = MediaRow {
            width: Some(512),
            height: Some(512),
            ..MediaRow::file(
                id,
                Some(owner),
                "photo.jpg".to_owned(),
                "image/jpeg".to_owned(),
                4,
                storage_key(id),
            )
        };
        row.insert(db).await.unwrap();
        for variant in PHOTO_VARIANTS {
            let key = format!("{}/{}", row.storage_key, variant.as_str());
            media
                .store()
                .put_bytes(&key, b"\xFF\xD8\xFF".to_vec())
                .await
                .unwrap();
        }
        (owner, row)
    }

    async fn kept(db: &sqlx::PgPool, media: &Media, row: &MediaRow) -> (bool, bool) {
        let has_row: bool = sqlx::query_scalar("select exists (select 1 from media where id = $1)")
            .bind(row.id)
            .fetch_one(db)
            .await
            .unwrap();
        let key = format!("{}/{}", row.storage_key, VariantName::Large.as_str());
        let has_files = media.store().size(&key).await.unwrap().is_some();
        (has_row, has_files)
    }

    fn media_in(root: &tempfile::TempDir) -> Media {
        Media::new(
            crate::media::store::LocalStore::open(root.path()).unwrap(),
            1,
        )
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn a_photo_that_became_current_after_all_is_never_taken_back(db: sqlx::PgPool) {
        let root = tempfile::tempdir().unwrap();
        let media = media_in(&root);
        let (owner, current) = stored_photo(&db, &media).await;
        // The commit went through, but its answer was lost: it's the person's photo.
        sqlx::query("update users set photo_media_id = $1 where id = $2")
            .bind(current.id)
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();

        take_back(&db, &media, &current).await;

        assert_eq!(kept(&db, &media, &current).await, (true, true));
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn a_photo_that_never_became_current_is_taken_back_row_and_files(db: sqlx::PgPool) {
        let root = tempfile::tempdir().unwrap();
        let media = media_in(&root);
        let (_, abandoned) = stored_photo(&db, &media).await;

        take_back(&db, &media, &abandoned).await;

        assert_eq!(kept(&db, &media, &abandoned).await, (false, false));
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn one_photo_is_one_persons(db: sqlx::PgPool) {
        let root = tempfile::tempdir().unwrap();
        let media = media_in(&root);
        let (owner, photo) = stored_photo(&db, &media).await;
        let other: Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role) \
             values ('bo@example.com', 'Bo', 'member') returning id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let set = |person: Uuid| {
            sqlx::query("update users set photo_media_id = $1 where id = $2")
                .bind(photo.id)
                .bind(person)
                .execute(&db)
        };
        set(owner).await.unwrap();

        assert!(set(other).await.is_err(), "users_photo_idx");
    }

    #[test]
    fn a_photo_names_both_squares_under_the_media_path() {
        let id = Uuid::nil();
        assert_eq!(
            PersonPhoto::of(id),
            PersonPhoto {
                thumb: format!("/api/v1/media/{id}/thumb"),
                large: format!("/api/v1/media/{id}/large"),
            }
        );
    }

    #[test]
    fn requests_take_only_their_fields() {
        let id = Uuid::nil();
        assert!(serde_json::from_value::<SetPhotoRequest>(json!({"uploadId": id})).is_ok());
        assert!(
            serde_json::from_value::<SetPhotoRequest>(json!({"uploadId": id, "userId": id}))
                .is_err()
        );
        assert!(serde_json::from_value::<SetPhotoRequest>(json!({"uploadId": "me"})).is_err());
    }
}
