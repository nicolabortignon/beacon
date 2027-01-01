//! Uploads: `POST /uploads` streams one file to disk, types it by its bytes, cleans images and
//! stores the result as an unattached upload; `DELETE /uploads/{id}` lets the uploader take an
//! unattached one back.

use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use serde::Deserialize;
use sqlx::PgPool;
use tempfile::NamedTempFile;
use tokio::io::{AsyncWriteExt, BufWriter};
use utoipa::ToSchema;
use uuid::Uuid;

use super::multipart::{self, FRAMING_LIMIT, FileUpload, Refusal};
use super::pipeline::{self, ProcessedImage, Sniffed, VariantName};
use super::processing;
use super::store::storage_key;
use super::{Attachment, Media, MediaRow};
use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, Problem};

/// Room for the multipart framing around the file: boundaries, part headers and the file name.
const MULTIPART_OVERHEAD: u64 = FRAMING_LIMIT as u64;
/// How long a client may pause in the middle of an upload.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// The longest an upload may take, processing included. The clean-up job removes spooled files
/// an hour old, so it never takes one from an upload still in progress.
pub const UPLOAD_DEADLINE: Duration = Duration::from_secs(30 * 60);
/// The first bytes of a file that sniffing looks at.
const SNIFF_BYTES: usize = 4096;
/// The spooled file is written through a buffer this size, so a body that arrives in tiny pieces
/// is still written in large ones.
const SPOOL_BUFFER: usize = 64 * 1024;

/// `POST /uploads`: one part named `file`, with a file name.
#[derive(Debug, Deserialize, ToSchema)]
#[allow(dead_code)] // Only documents the request: the handler streams it.
pub struct UploadRequest {
    /// The file. Its bytes decide what it is, never the type the client sends: JPEG, PNG, GIF
    /// and WebP become images; everything else is a file, served only as a download.
    #[schema(value_type = String, format = Binary)]
    pub file: Vec<u8>,
}

/// Upload a file
///
/// Stores one image or file as an unattached upload, for the caller's next post or edit. Send
/// `multipart/form-data` with one part, named `file`, with a file name. Images are cleaned (no
/// metadata but the colour profile, orientation applied) and stored in three sizes; other files
/// are kept as they are. Unattached uploads are deleted after 24 hours. Up to
/// `BEACON_UPLOAD_MAX_MB` (100 MB unless configured); 30 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/uploads",
    tag = "media",
    operation_id = "createUpload",
    security(("session" = []), ("bearer" = [])),
    request_body(content = UploadRequest, content_type = "multipart/form-data"),
    responses(
        (status = 201, description = "Uploaded: an attachment that no post has yet, with an empty `altText`.", body = Attachment),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 400, description = "The body didn't arrive in full: the connection broke off.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a cookie without `X-Beacon-Client: web`.", body = Problem, content_type = "application/problem+json"),
        (status = 408, description = "The upload stalled: nothing arrived for 60 seconds.", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "`upload_too_large`: over `BEACON_UPLOAD_MAX_MB`.", body = Problem, content_type = "application/problem+json"),
        (status = 415, description = "Not `multipart/form-data`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `file`: not one part named `file` with a file name, more than 64 KiB of form data around the file (the preamble, the part's headers, the boundaries and the epilogue together), an empty file, or an image that's too large, can't be read, takes over 15 seconds to process, or whose file is over 128 MiB.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
        (status = 507, description = "`storage_full`: the server would have less than 2 GiB free, counting the uploads in progress.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    media: Media,
    request: Request,
) -> Result<(StatusCode, Json<Attachment>), ApiError> {
    state
        .rate_limiter()
        .check(&[(Limit::Upload, rate_limit::user_key(auth.user.id))])?;
    let max = media.upload_max_bytes();
    let length = content_length(request.headers());
    if length.is_some_and(|length| length > max + MULTIPART_OVERHEAD) {
        return Err(ApiError::UploadTooLarge);
    }
    let boundary = boundary(request.headers())?;
    // Room for the whole body (the largest one allowed when its length isn't declared), held
    // until the upload is stored or given up.
    let reservation = media.reserve_upload(length.unwrap_or(max + MULTIPART_OVERHEAD))?;
    let received = receive(&media, request, boundary, max).await?;
    let attachment = store(&auth, &media, received).await?;
    // Stored: the volume's free space counts it now.
    drop(reservation);
    Ok((StatusCode::CREATED, Json(attachment)))
}

/// The declared size of the request body.
fn content_length(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(header::CONTENT_LENGTH)?
        .to_str()
        .ok()?
        .parse()
        .ok()
}

/// The multipart boundary: anything but `multipart/form-data` with one is `415`.
fn boundary(headers: &HeaderMap) -> Result<String, ApiError> {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(multipart::boundary)
        .ok_or_else(|| ApiError::Rejected {
            status: StatusCode::UNSUPPORTED_MEDIA_TYPE,
            detail: "Send the file as multipart/form-data, in one part named file.".to_owned(),
        })
}

fn invalid_file(message: &str) -> ApiError {
    ApiError::invalid("file", message)
}

fn one_file() -> ApiError {
    invalid_file("Send one file, in a part named file, with its file name.")
}

/// A spooled upload, not yet looked at.
struct Received {
    file: NamedTempFile,
    size: u64,
    /// The first bytes, for sniffing.
    head: Vec<u8>,
    /// The file name the client sent.
    name: String,
}

/// Streams the one `file` part of the body to a spooled file, refusing anything else.
async fn receive(
    media: &Media,
    request: Request,
    boundary: String,
    max: u64,
) -> Result<Received, ApiError> {
    let body = request.into_body().into_data_stream();
    let mut upload = FileUpload::new(body, &boundary, IDLE_TIMEOUT);
    let name = upload.open().await.map_err(upload_error)?;
    let file = media.store().spool().map_err(anyhow::Error::new)?;
    let mut out = BufWriter::with_capacity(
        SPOOL_BUFFER,
        tokio::fs::File::from_std(file.as_file().try_clone().map_err(anyhow::Error::new)?),
    );
    let mut size = 0_u64;
    let mut head = Vec::with_capacity(SNIFF_BYTES);
    while let Some(chunk) = upload.chunk().await.map_err(upload_error)? {
        size += chunk.len() as u64;
        if size > max {
            return Err(ApiError::UploadTooLarge);
        }
        let wanted = SNIFF_BYTES.saturating_sub(head.len()).min(chunk.len());
        head.extend_from_slice(&chunk[..wanted]);
        out.write_all(&chunk).await.map_err(anyhow::Error::new)?;
    }
    // Everything buffered is in the file before anything reads it.
    out.flush().await.map_err(anyhow::Error::new)?;
    drop(out);
    upload.close().await.map_err(upload_error)?;
    if size == 0 {
        return Err(invalid_file("This file is empty."));
    }
    Ok(Received {
        file,
        size,
        head,
        name,
    })
}

/// What a body that isn't one readable `file` part answers.
fn upload_error(error: multipart::Error<axum::Error>) -> ApiError {
    match error {
        multipart::Error::Refused(Refusal::NoFile) => invalid_file("Choose a file to upload."),
        multipart::Error::Refused(Refusal::NotOneFile) => one_file(),
        multipart::Error::Refused(Refusal::TooMuchFraming) => invalid_file(
            "The form data around the file is too large. Send the file alone, with a shorter name.",
        ),
        multipart::Error::Refused(Refusal::Malformed) => {
            invalid_file("The upload was cut off or malformed. Try again.")
        }
        multipart::Error::Stalled => ApiError::Rejected {
            status: StatusCode::REQUEST_TIMEOUT,
            detail: "The upload stalled. Try again.".to_owned(),
        },
        multipart::Error::Read(_) => ApiError::Rejected {
            status: StatusCode::BAD_REQUEST,
            detail: "The upload didn't arrive in full. Try again.".to_owned(),
        },
    }
}

/// What's kept of an upload besides its row.
enum Content {
    File(NamedTempFile),
    Image(ProcessedImage),
}

/// Sniffs a received upload, cleans it if it's an image, records it and stores it.
async fn store(
    auth: &AuthSession,
    media: &Media,
    received: Received,
) -> Result<Attachment, ApiError> {
    let id = Uuid::now_v7();
    let key = storage_key(id);
    let name = pipeline::sanitise_file_name(&received.name);
    let (row, content) = match pipeline::sniff(&received.head, &name) {
        Sniffed::File { content_type } => (
            MediaRow::file(
                id,
                Some(auth.user.id),
                name,
                content_type,
                received.size,
                key,
            ),
            Content::File(received.file),
        ),
        Sniffed::Image(format) => {
            let processed =
                processing::clean_file(media, received.file, received.size, format).await?;
            let row = MediaRow::image(
                id,
                Some(auth.user.id),
                &name,
                &processed,
                VariantName::Full,
                &VariantName::ALL,
                key,
            );
            (row, Content::Image(processed))
        }
    };
    // On record before any file is written: an upload cut off from here on is an unattached one,
    // which the clean-up removes, files and all.
    row.insert(&auth.db).await?;
    let written = match content {
        Content::File(file) => media
            .store()
            .put_file(&format!("{}/full", row.storage_key), file)
            .await
            .map_err(|error| ApiError::from(anyhow::Error::new(error))),
        Content::Image(processed) => {
            store_variants(media, &row.storage_key, processed, &VariantName::ALL).await
        }
    };
    if let Err(error) = written {
        take_back(&auth.db, media, &row).await;
        return Err(error);
    }
    Ok(row.into_attachment(String::new()))
}

/// Takes back an item whose files couldn't all be written: its files, then its row, now rather
/// than at the next clean-up. The row stays when its files can't be removed, so the clean-up
/// still finds them.
pub(crate) async fn take_back(db: &PgPool, media: &Media, row: &MediaRow) {
    if let Err(error) = media.store().delete_prefix(&row.storage_key).await {
        tracing::warn!(%error, "can't remove the files of an item that wasn't stored; the clean-up will");
        return;
    }
    if let Err(error) = sqlx::query("delete from media where id = $1")
        .bind(row.id)
        .execute(db)
        .await
    {
        tracing::warn!(%error, "can't remove the row of an item that wasn't stored; the clean-up will");
    }
}

/// Stores `variants` of a processed image under `key`, handing their bytes over as they are.
pub(crate) async fn store_variants(
    media: &Media,
    key: &str,
    processed: ProcessedImage,
    variants: &[VariantName],
) -> Result<(), ApiError> {
    for variant in processed.variants {
        if variants.contains(&variant.name) {
            media
                .store()
                .put_bytes(&format!("{key}/{}", variant.name.as_str()), variant.bytes)
                .await
                .map_err(anyhow::Error::new)?;
        }
    }
    Ok(())
}

/// Delete an upload
///
/// Deletes one of the caller's uploads that no post has, files included. Anything else (someone
/// else's upload, an attachment, an unknown ID) is `not_found`.
#[utoipa::path(
    delete,
    path = "/v1/uploads/{id}",
    tag = "media",
    operation_id = "deleteUpload",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The upload's ID.")),
    responses(
        (status = 204, description = "Deleted."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a cookie without `X-Beacon-Client: web`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete(
    auth: AuthSession,
    media: Media,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let key: Option<String> = sqlx::query_scalar(
        "delete from media \
         where id = $1 and owner_id = $2 and attached_at is null and detached_at is null \
         returning storage_key",
    )
    .bind(id)
    .bind(auth.user.id)
    .fetch_optional(&auth.db)
    .await?;
    let key = key.ok_or(ApiError::NotFound)?;
    if let Err(error) = media.store().delete_prefix(&key).await {
        tracing::warn!(%error, "can't remove a deleted upload's files");
    }
    Ok(StatusCode::NO_CONTENT)
}
