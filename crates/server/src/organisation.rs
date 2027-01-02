//! Admin › Organisation (Fomalhaut part 3): the organisation's name and logo.
//!
//! Owners and admins change them. The logo comes from one of their uploads and is remade by the
//! media worker, never in the server, as two transparent squares (`beacon_media::process_logo`).
//! It's media of its own, attached from the moment it becomes the logo, and served to anyone,
//! signed in or not, but only while it's the logo: the sign-in screen shows it. Every change
//! takes the `instance` row's lock and reads the caller's role again under it, and is audited in
//! its transaction (`instance.updated`).

use axum::Json;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, Db, Problem};
use crate::media::pipeline::{ImageFormat, VariantName};
use crate::media::store::storage_key;
use crate::media::{
    AttachmentKind, Media, MediaRow, media_columns, processing, serve, upload as uploads,
};
use crate::users;
use crate::{AppState, policy, validate};

/// Where the logo is served: `{LOGO_PATH}/{id}/{size}`.
pub const LOGO_PATH: &str = "/api/v1/organisation/logo";
/// The shortest an image's longest side may be to become a logo: a smaller one would only be
/// blurred up to the logo's squares.
pub const MIN_LOGO_SIDE: i32 = 96;

const MANAGERS: &str = "Only the organisation's owners and admins can change its name and logo.";
const CHOOSE_AN_IMAGE: &str = "Choose a PNG, JPEG, GIF or WebP image.";
const UPLOAD_AGAIN: &str = "This upload isn't available. Upload the logo again.";
const TOO_SMALL: &str =
    "This image is too small for a logo. Use one at least 96 pixels wide or tall.";

/// The logo's squares, by their size in its address: `96` is `thumb`, `192` is `large`.
const SIZES: [(&str, VariantName); 2] = [("96", VariantName::Thumb), ("192", VariantName::Large)];
/// The variants a logo is stored as.
const LOGO_VARIANTS: [VariantName; 2] = [VariantName::Large, VariantName::Thumb];

/// The organisation's logo: transparent squares, served without a session while it's the logo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct OrgLogo {
    /// The logo's media ID: a new one each time the logo changes.
    pub id: Uuid,
    /// The 96 × 96 square: a header's 32 px mark, up to 3×.
    #[schema(example = "/api/v1/organisation/logo/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/96")]
    pub small: String,
    /// The 192 × 192 square: larger places, such as the sign-in screen.
    #[schema(example = "/api/v1/organisation/logo/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/192")]
    pub large: String,
}

impl OrgLogo {
    /// The logo whose media is `id`.
    pub fn of(id: Uuid) -> Self {
        Self {
            id,
            small: format!("{LOGO_PATH}/{id}/96"),
            large: format!("{LOGO_PATH}/{id}/192"),
        }
    }
}

/// How the organisation appears: its name, and its logo, if it has one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Organisation {
    #[schema(example = "Example Ltd")]
    pub name: String,
    /// `null` without a logo: clients show Beacon's wordmark.
    #[schema(required = true)]
    pub logo: Option<OrgLogo>,
}

/// `PATCH /admin/organisation`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateOrganisationRequest {
    /// The organisation's name, checked as setup checks it: trimmed, required, one line, at
    /// most 100 characters.
    #[schema(example = "Example Ltd")]
    pub name: String,
}

/// `PUT /admin/organisation/logo`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetOrganisationLogoRequest {
    /// One of the caller's uploads (`POST /uploads`) that no post has: a JPEG, PNG, GIF or WebP
    /// whose longest side is at least 96 px.
    pub upload_id: Uuid,
}

/// The `instance` row, as this module reads it.
#[derive(sqlx::FromRow)]
struct InstanceRow {
    name: Option<String>,
    logo_media_id: Option<Uuid>,
}

impl InstanceRow {
    fn organisation(&self) -> Organisation {
        Organisation {
            name: self.name.clone().unwrap_or_default(),
            logo: self.logo_media_id.map(OrgLogo::of),
        }
    }
}

/// The organisation's current logo, for `GET /setup`.
pub(crate) async fn current_logo(conn: &mut PgConnection) -> Result<Option<OrgLogo>, ApiError> {
    let id: Option<Uuid> = sqlx::query_scalar("select logo_media_id from instance")
        .fetch_one(conn)
        .await?;
    Ok(id.map(OrgLogo::of))
}

fn may_manage(auth: &AuthSession) -> Result<(), ApiError> {
    if policy::can_manage_organisation(auth.user.org_role) {
        Ok(())
    } else {
        Err(ApiError::Forbidden(MANAGERS))
    }
}

/// Locks the `instance` row, then reads the caller's role again, holding their row, so a change
/// that waited for the lock goes by what they are now: `forbidden` if they aren't an owner or
/// admin any more.
async fn lock(conn: &mut PgConnection, auth: &AuthSession) -> Result<InstanceRow, ApiError> {
    let row =
        sqlx::query_as::<_, InstanceRow>("select name, logo_media_id from instance for update")
            .fetch_one(&mut *conn)
            .await?;
    users::current_role_held(conn, auth.user.id)
        .await?
        .filter(|role| policy::can_manage_organisation(*role))
        .ok_or(ApiError::Forbidden(MANAGERS))?;
    Ok(row)
}

fn rate_limit(state: &AppState, auth: &AuthSession) -> Result<(), ApiError> {
    state.rate_limiter().check(&[(
        Limit::ManageOrganisation,
        rate_limit::user_key(auth.user.id),
    )])
}

/// Rename the organisation
///
/// Changes the organisation's name, which `GET /setup` gives as `orgName` (the sign-in screens,
/// the composer's audience line, invites). Checked as setup checks it. The same name again
/// changes nothing and writes no entry. For owners and admins; audited (`instance.updated`).
/// Name and logo changes share one limit: 20 a minute.
#[utoipa::path(
    patch,
    path = "/v1/admin/organisation",
    tag = "admin",
    operation_id = "updateOrganisation",
    security(("session" = []), ("bearer" = [])),
    request_body = UpdateOrganisationRequest,
    responses(
        (status = 200, description = "The organisation, as it is now.", body = Organisation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `name`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<UpdateOrganisationRequest>,
) -> Result<Json<Organisation>, ApiError> {
    may_manage(&auth)?;
    let name = validate::required_line(&request.name, validate::MAX_LINE)
        .map_err(|message| ApiError::invalid("name", message))?;
    let mut tx = auth.db.begin().await?;
    let mut current = lock(&mut tx, &auth).await?;
    if current.name.as_deref() != Some(name.as_str()) {
        rate_limit(&state, &auth)?;
        sqlx::query("update instance set name = $1")
            .bind(&name)
            .execute(&mut *tx)
            .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::InstanceUpdated,
                target_id: None,
                details: json!({"fields": ["name"], "from": current.name, "to": name}),
                ip: auth.meta.ip,
            },
        )
        .await?;
        current.name = Some(name);
    }
    tx.commit().await?;
    Ok(Json(current.organisation()))
}

/// Set the organisation's logo
///
/// Makes one of the caller's uploads the organisation's logo. Upload it first (`POST /uploads`:
/// JPEG, PNG, GIF or WebP, as for any image; SVG isn't an image there). Its longest side must be
/// at least 96 px. The media worker remakes it, from the upload's `large` variant, as two
/// lossless WebP squares, 192 and 96 px: the image scaled so its longest side fills each,
/// centred on transparent pixels, so a wide logo is padded rather than squeezed or cropped. The
/// logo is media of its own; the upload is deleted. A logo it replaces stops being served at
/// once. For owners and admins; audited (`instance.updated`); counted against the limit of 20
/// changes a minute before the image is processed.
#[utoipa::path(
    put,
    path = "/v1/admin/organisation/logo",
    tag = "admin",
    operation_id = "setOrganisationLogo",
    security(("session" = []), ("bearer" = [])),
    request_body = SetOrganisationLogoRequest,
    responses(
        (status = 200, description = "The organisation, with its new logo.", body = Organisation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `uploadId`: not one of the caller's uploads that no post has, not an image (an SVG, say), smaller than 96 px on its longest side, or an image the worker refused or couldn't process.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "`busy`: the server is busy with other images, and this one waited 2 minutes for its turn. Try again after the `Retry-After` header's seconds (30).", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set_logo(
    State(state): State<AppState>,
    auth: AuthSession,
    media: Media,
    ApiJson(request): ApiJson<SetOrganisationLogoRequest>,
) -> Result<Json<Organisation>, ApiError> {
    may_manage(&auth)?;
    let source = usable_upload(&auth, request.upload_id).await?;
    rate_limit(&state, &auth)?;
    let (bytes, format) = still_of(&media, &source).await?;
    let processed = processing::clean_logo(&media, bytes, format)
        .await
        .map_err(|not_cleaned| not_cleaned.into_error_on("uploadId"))?;
    let id = Uuid::now_v7();
    let row = MediaRow::image(
        id,
        Some(auth.user.id),
        "logo",
        &processed,
        VariantName::Large,
        &LOGO_VARIANTS,
        storage_key(id),
    );
    // On record before any file is written: cut off from here on, it's an unattached upload,
    // which the clean-up removes, files and all.
    row.insert(&auth.db).await?;
    if let Err(error) =
        uploads::store_variants(&media, &row.storage_key, processed, &LOGO_VARIANTS).await
    {
        take_back(&auth.db, &media, &row).await;
        return Err(error);
    }
    let made_current = make_current(&auth, row.id, source.id).await;
    let (organisation, source_key) = match made_current {
        Ok(done) => done,
        Err(error) => {
            take_back(&auth.db, &media, &row).await;
            return Err(error);
        }
    };
    if let Some(key) = source_key
        && let Err(error) = media.store().delete_prefix(&key).await
    {
        tracing::warn!(%error, "can't remove the files of an upload made into the logo");
    }
    Ok(Json(organisation))
}

/// Takes back a logo that didn't become the organisation's, as far as anyone here can tell: its
/// row first, and only while the instance doesn't point at it (a commit can go through and its
/// answer still be lost), then its files, only once the row has gone. Whatever is left behind is
/// an unattached upload, which the clean-up removes.
async fn take_back(db: &sqlx::PgPool, media: &Media, row: &MediaRow) {
    let deleted = sqlx::query(
        "delete from media where id = $1 \
         and not exists (select 1 from instance where logo_media_id = $1)",
    )
    .bind(row.id)
    .execute(db)
    .await;
    match deleted {
        Ok(done) if done.rows_affected() == 1 => {
            if let Err(error) = media.store().delete_prefix(&row.storage_key).await {
                tracing::warn!(%error, "can't remove the files of a logo that wasn't made; the clean-up will");
            }
        }
        Ok(_) => tracing::warn!("a logo whose change failed is the organisation's after all; kept"),
        Err(error) => {
            tracing::warn!(%error, "can't remove a logo that wasn't made; the clean-up will");
        }
    }
}

/// The upload `id` if the caller may make it the logo: theirs, on no post, an image, and large
/// enough. `validation_failed` on `uploadId` otherwise.
async fn usable_upload(auth: &AuthSession, id: Uuid) -> Result<MediaRow, ApiError> {
    let row = sqlx::query_as::<_, MediaRow>(concat!(
        "select ",
        media_columns!(),
        " from media m where m.id = $1"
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
    let longest = row.width.unwrap_or(0).max(row.height.unwrap_or(0));
    if longest < MIN_LOGO_SIDE {
        return Err(ApiError::invalid("uploadId", TOO_SMALL));
    }
    Ok(row)
}

/// The bytes and format of an upload's `large` variant: at most 1,600 px, and always a still (an
/// animation's first frame).
async fn still_of(media: &Media, upload: &MediaRow) -> Result<(Vec<u8>, ImageFormat), ApiError> {
    let format = match upload.content_type_of(VariantName::Large) {
        "image/jpeg" => ImageFormat::Jpeg,
        "image/webp" => ImageFormat::WebP,
        "image/png" => ImageFormat::Png,
        other => {
            return Err(ApiError::Internal(anyhow::anyhow!(
                "an upload's large variant is {other}"
            )));
        }
    };
    let key = format!("{}/{}", upload.storage_key, VariantName::Large.as_str());
    let store = media.store();
    let Some(len) = store.size(&key).await.map_err(anyhow::Error::new)? else {
        return Err(ApiError::invalid("uploadId", UPLOAD_AGAIN));
    };
    let mut reader = store
        .read(&key, 0..len)
        .await
        .map_err(anyhow::Error::new)?
        .ok_or_else(|| ApiError::invalid("uploadId", UPLOAD_AGAIN))?;
    let mut bytes = Vec::with_capacity(usize::try_from(len).unwrap_or(0));
    reader
        .read_to_end(&mut bytes)
        .await
        .map_err(anyhow::Error::new)?;
    Ok((bytes, format))
}

/// Makes the stored logo `logo` the organisation's, under the instance's lock: the old one
/// detached, the new one attached, the change audited, and the upload it came from deleted if no
/// post took it meanwhile. Returns the organisation and, when the upload was deleted, where its
/// files are.
async fn make_current(
    auth: &AuthSession,
    logo: Uuid,
    source: Uuid,
) -> Result<(Organisation, Option<String>), ApiError> {
    let mut tx = auth.db.begin().await?;
    let mut current = lock(&mut tx, auth).await?;
    let from = current.logo_media_id;
    if let Some(old) = from {
        detach(&mut tx, old).await?;
    }
    sqlx::query("update media set attached_at = now() where id = $1")
        .bind(logo)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update instance set logo_media_id = $1")
        .bind(logo)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InstanceUpdated,
            target_id: None,
            details: json!({"fields": ["logo"], "from": from, "to": logo}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    let source_key: Option<String> = sqlx::query_scalar(
        "delete from media \
         where id = $1 and owner_id = $2 and attached_at is null and detached_at is null \
         returning storage_key",
    )
    .bind(source)
    .bind(auth.user.id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    current.logo_media_id = Some(logo);
    Ok((current.organisation(), source_key))
}

/// Detaches a logo that's no longer the logo: it stops being served at once, and the clean-up
/// deletes it, files and all, 30 days later.
async fn detach(conn: &mut PgConnection, logo: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("update media set detached_at = now() where id = $1 and detached_at is null")
        .bind(logo)
        .execute(conn)
        .await
        .map(drop)
}

/// Remove the organisation's logo
///
/// Leaves the organisation without a logo, so clients show Beacon's wordmark. The logo stops
/// being served at once. Without a logo, it changes nothing and writes no entry. For owners and
/// admins; audited (`instance.updated`).
#[utoipa::path(
    delete,
    path = "/v1/admin/organisation/logo",
    tag = "admin",
    operation_id = "removeOrganisationLogo",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The organisation, without a logo.", body = Organisation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove_logo(
    State(state): State<AppState>,
    auth: AuthSession,
) -> Result<Json<Organisation>, ApiError> {
    may_manage(&auth)?;
    let mut tx = auth.db.begin().await?;
    let mut current = lock(&mut tx, &auth).await?;
    if let Some(old) = current.logo_media_id {
        rate_limit(&state, &auth)?;
        detach(&mut tx, old).await?;
        sqlx::query("update instance set logo_media_id = null")
            .execute(&mut *tx)
            .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::InstanceUpdated,
                target_id: None,
                details: json!({"fields": ["logo"], "from": old, "to": null}),
                ip: auth.meta.ip,
            },
        )
        .await?;
        current.logo_media_id = None;
    }
    tx.commit().await?;
    Ok(Json(current.organisation()))
}

/// The organisation's logo
///
/// One square of the organisation's logo, as a lossless WebP: `96` or `192` px. Needs no session
/// (the sign-in screen shows it), and answers only while `{id}` is the current logo: an old logo,
/// any other media's ID or another size is `not_found`. `Cache-Control: no-cache`, with an ETag,
/// so a replaced or removed logo stops showing at once. Supports `If-None-Match`.
#[utoipa::path(
    get,
    path = "/v1/organisation/logo/{id}/{size}",
    tag = "setup",
    operation_id = "getOrganisationLogo",
    params(
        ("id" = Uuid, Path, description = "The logo's ID, from `orgLogo`."),
        ("size" = String, Path, description = "`96` or `192`."),
    ),
    responses(
        (status = 200, description = "The square, as `image/webp`.", content_type = "image/webp", body = Vec<u8>),
        (status = 304, description = "Not modified: the `If-None-Match` ETag still holds."),
        (status = 404, description = "`not_found`: not the current logo, or no such size.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn logo(
    Db(db): Db,
    media: Media,
    Path((id, size)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let variant = SIZES
        .iter()
        .find(|(name, _)| *name == size)
        .map(|(_, variant)| *variant)
        .ok_or(ApiError::NotFound)?;
    let row = sqlx::query_as::<_, MediaRow>(concat!(
        "select ",
        media_columns!(),
        " from instance i join media m on m.id = i.logo_media_id where m.id = $1"
    ))
    .bind(id)
    .fetch_optional(&db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let etag = HeaderValue::from_str(&format!("\"{id}.{size}\""))
        .expect("IDs and sizes are visible ASCII");
    if serve::matches_etag(headers.get(header::IF_NONE_MATCH), &etag) {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        logo_caching(response.headers_mut(), etag);
        return Ok(response);
    }
    let key = format!("{}/{}", row.storage_key, variant.as_str());
    let store = media.store();
    let Some(len) = store.size(&key).await.map_err(anyhow::Error::new)? else {
        return Err(ApiError::NotFound);
    };
    let reader = store
        .read(&key, 0..len)
        .await
        .map_err(anyhow::Error::new)?
        .ok_or(ApiError::NotFound)?;
    // Streamed from the store, as media is: never read whole for a request anyone can make.
    let mut response = Response::new(Body::from_stream(ReaderStream::new(reader)));
    let response_headers = response.headers_mut();
    logo_caching(response_headers, etag);
    response_headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&len.to_string()).expect("digits"),
    );
    response_headers.insert(
        header::CONTENT_DISPOSITION,
        serve::content_disposition("inline", &row.served_name(variant)),
    );
    response_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(row.content_type_of(variant))
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    response_headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response_headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(serve::SANDBOX),
    );
    response_headers.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    Ok(response)
}

/// Kept, but checked every time, so a replaced or removed logo stops showing at once.
fn logo_caching(headers: &mut HeaderMap, etag: HeaderValue) {
    headers.insert(header::ETAG, etag);
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stored logo, as `set_logo` leaves one before making it current: a row owned by a new
    /// person, and its two files.
    async fn stored_logo(db: &sqlx::PgPool, media: &Media) -> MediaRow {
        let owner: Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role) \
             values ('ada@example.com', 'Ada', 'owner') returning id",
        )
        .fetch_one(db)
        .await
        .unwrap();
        let id = Uuid::now_v7();
        let row = MediaRow {
            width: Some(192),
            height: Some(192),
            ..MediaRow::file(
                id,
                Some(owner),
                "logo.webp".to_owned(),
                "image/webp".to_owned(),
                4,
                storage_key(id),
            )
        };
        row.insert(db).await.unwrap();
        for variant in LOGO_VARIANTS {
            let key = format!("{}/{}", row.storage_key, variant.as_str());
            media
                .store()
                .put_bytes(&key, b"RIFF".to_vec())
                .await
                .unwrap();
        }
        row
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

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn a_logo_that_became_current_after_all_is_never_taken_back(db: sqlx::PgPool) {
        let root = tempfile::tempdir().unwrap();
        let media = Media::new(
            crate::media::store::LocalStore::open(root.path()).unwrap(),
            1,
        );
        let current = stored_logo(&db, &media).await;
        // The commit went through, but its answer was lost: the logo is the organisation's.
        sqlx::query("update instance set logo_media_id = $1")
            .bind(current.id)
            .execute(&db)
            .await
            .unwrap();

        take_back(&db, &media, &current).await;

        assert_eq!(kept(&db, &media, &current).await, (true, true));
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn a_logo_that_never_became_current_is_taken_back_row_and_files(db: sqlx::PgPool) {
        let root = tempfile::tempdir().unwrap();
        let media = Media::new(
            crate::media::store::LocalStore::open(root.path()).unwrap(),
            1,
        );
        let abandoned = stored_logo(&db, &media).await;

        take_back(&db, &media, &abandoned).await;

        assert_eq!(kept(&db, &media, &abandoned).await, (false, false));
    }

    #[test]
    fn a_logo_names_both_squares_by_their_size() {
        let id = Uuid::nil();
        assert_eq!(
            OrgLogo::of(id),
            OrgLogo {
                id,
                small: format!("/api/v1/organisation/logo/{id}/96"),
                large: format!("/api/v1/organisation/logo/{id}/192"),
            }
        );
    }

    #[test]
    fn requests_take_only_their_fields() {
        assert!(serde_json::from_value::<UpdateOrganisationRequest>(json!({"name": "x"})).is_ok());
        assert!(
            serde_json::from_value::<UpdateOrganisationRequest>(json!({"name": "x", "logo": 1}))
                .is_err()
        );
        let id = Uuid::nil();
        assert!(
            serde_json::from_value::<SetOrganisationLogoRequest>(json!({"uploadId": id})).is_ok()
        );
        assert!(
            serde_json::from_value::<SetOrganisationLogoRequest>(json!({"uploadId": "logo"}))
                .is_err()
        );
    }
}
