//! Uploads: `POST /uploads` streams one file to disk, types it by its bytes, cleans images and
//! stores the result as an unattached upload; `DELETE /uploads/{id}` lets the uploader take an
//! unattached one back.

use std::future::Future;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use multer::{Constraints, Multipart, SizeLimit};
use serde::Deserialize;
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;
use utoipa::ToSchema;
use uuid::Uuid;

use super::pipeline::{self, ImageFormat, ImageLimits, ProcessedImage, Sniffed, VariantName};
use super::store::storage_key;
use super::{Attachment, MIN_FREE_SPACE, Media, MediaRow, PROCESSING_BUDGET};
use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, Problem};

/// Room for the multipart framing around the file: boundaries, part headers and the file name.
const MULTIPART_OVERHEAD: u64 = 64 * 1024;
/// How long a client may pause in the middle of an upload.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// The longest an upload may take, processing included. The clean-up job removes spooled files
/// an hour old, so it never takes one from an upload still in progress.
pub const UPLOAD_DEADLINE: Duration = Duration::from_secs(30 * 60);
/// The first bytes of a file that sniffing looks at.
const SNIFF_BYTES: usize = 4096;
/// How much of a JPEG, PNG or WebP is read to find its dimensions. GIFs are read whole: their
/// frames have to be counted.
const PROBE_BYTES: u64 = 1024 * 1024;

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
        (status = 403, description = "`forbidden`: a cookie without `X-Beacon-Client: web`.", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "`upload_too_large`: over `BEACON_UPLOAD_MAX_MB`.", body = Problem, content_type = "application/problem+json"),
        (status = 415, description = "Not `multipart/form-data`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `file`: not one part named `file` with a file name, an empty file, or an image that's too large or can't be read.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
        (status = 507, description = "`storage_full`: the server has less than 2 GiB free.", body = Problem, content_type = "application/problem+json"),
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
    if content_length(request.headers()).is_some_and(|length| length > max + MULTIPART_OVERHEAD) {
        return Err(ApiError::UploadTooLarge);
    }
    let boundary = boundary(request.headers())?;
    let free = media
        .free_space()
        .map_err(|error| anyhow::Error::new(error).context("can't measure the media volume"))?;
    if free < MIN_FREE_SPACE {
        tracing::warn!(free, "uploads refused: the media volume is nearly full");
        return Err(ApiError::StorageFull);
    }
    let received = receive(&media, request, boundary, max).await?;
    let attachment = store(&auth, &media, received).await?;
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
        .and_then(|value| multer::parse_boundary(value).ok())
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
    let constraints = Constraints::new().size_limit(
        SizeLimit::new()
            .whole_stream(max + MULTIPART_OVERHEAD)
            .per_field(max),
    );
    let stream = request.into_body().into_data_stream();
    let mut multipart = Multipart::with_constraints(stream, boundary, constraints);
    let mut field = stalling(multipart.next_field())
        .await?
        .map_err(multipart_error)?
        .ok_or_else(|| invalid_file("Choose a file to upload."))?;
    let name = match (field.name(), field.file_name()) {
        (Some("file"), Some(name)) => name.to_owned(),
        _ => return Err(one_file()),
    };
    let file = media.store().spool().map_err(anyhow::Error::new)?;
    let mut out =
        tokio::fs::File::from_std(file.as_file().try_clone().map_err(anyhow::Error::new)?);
    let mut size = 0_u64;
    let mut head = Vec::with_capacity(SNIFF_BYTES);
    while let Some(chunk) = stalling(field.chunk()).await?.map_err(multipart_error)? {
        size += chunk.len() as u64;
        if size > max {
            return Err(ApiError::UploadTooLarge);
        }
        let wanted = SNIFF_BYTES.saturating_sub(head.len()).min(chunk.len());
        head.extend_from_slice(&chunk[..wanted]);
        out.write_all(&chunk).await.map_err(anyhow::Error::new)?;
    }
    out.flush().await.map_err(anyhow::Error::new)?;
    drop(out);
    drop(field);
    if stalling(multipart.next_field())
        .await?
        .map_err(multipart_error)?
        .is_some()
    {
        return Err(one_file());
    }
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

/// Waits for the next piece of an upload, for at most [`IDLE_TIMEOUT`].
async fn stalling<T>(next: impl Future<Output = T>) -> Result<T, ApiError> {
    tokio::time::timeout(IDLE_TIMEOUT, next)
        .await
        .map_err(|_| ApiError::Rejected {
            status: StatusCode::REQUEST_TIMEOUT,
            detail: "The upload stalled. Try again.".to_owned(),
        })
}

/// What a broken multipart body answers.
fn multipart_error(error: multer::Error) -> ApiError {
    match error {
        multer::Error::FieldSizeExceeded { .. } | multer::Error::StreamSizeExceeded { .. } => {
            ApiError::UploadTooLarge
        }
        multer::Error::StreamReadFailed(_) => ApiError::Rejected {
            status: StatusCode::BAD_REQUEST,
            detail: "The upload didn't arrive in full. Try again.".to_owned(),
        },
        _ => invalid_file("The upload was cut off or malformed. Try again."),
    }
}

/// Sniffs a received upload, cleans it if it's an image, stores it and records it.
async fn store(
    auth: &AuthSession,
    media: &Media,
    received: Received,
) -> Result<Attachment, ApiError> {
    let id = Uuid::now_v7();
    let key = storage_key(id);
    let name = pipeline::sanitise_file_name(&received.name);
    let row = match pipeline::sniff(&received.head, &name) {
        Sniffed::File { content_type } => {
            let size = received.size;
            media
                .store()
                .put_file(&format!("{key}/full"), received.file)
                .await
                .map_err(anyhow::Error::new)?;
            MediaRow::file(id, Some(auth.user.id), name, content_type, size, key)
        }
        Sniffed::Image(format) => {
            let processed = process(media, received.file, received.size, format).await?;
            store_variants(media, &key, &processed, &VariantName::ALL).await?;
            MediaRow::image(
                id,
                Some(auth.user.id),
                &name,
                &processed,
                VariantName::Full,
                &VariantName::ALL,
                key,
            )
        }
    };
    if let Err(error) = row.insert(&auth.db).await {
        // Nothing refers to the stored bytes: take them back.
        if let Err(error) = media.store().delete_prefix(&row.storage_key).await {
            tracing::warn!(%error, "can't remove the files of an upload that wasn't recorded");
        }
        return Err(error.into());
    }
    Ok(row.into_attachment(String::new()))
}

/// Stores `variants` of a processed image under `key`.
pub(crate) async fn store_variants(
    media: &Media,
    key: &str,
    processed: &ProcessedImage,
    variants: &[VariantName],
) -> Result<(), ApiError> {
    for variant in &processed.variants {
        if variants.contains(&variant.name) {
            media
                .store()
                .put_bytes(
                    &format!("{key}/{}", variant.name.as_str()),
                    variant.bytes.clone(),
                )
                .await
                .map_err(anyhow::Error::new)?;
        }
    }
    Ok(())
}

/// Cleans a spooled image: reads its header to refuse it early or budget its memory, then reads
/// it whole, decodes it and encodes it again on a blocking thread, within [`PROCESSING_BUDGET`].
async fn process(
    media: &Media,
    file: NamedTempFile,
    size: u64,
    format: ImageFormat,
) -> Result<ProcessedImage, ApiError> {
    let limits = ImageLimits::default();
    let dimensions = dimensions(media, &file, size, format).await?;
    limits.check(&dimensions).map_err(image_error)?;
    let _permit = reserve(media, &dimensions, size).await?;
    let bytes = tokio::fs::read(file.path())
        .await
        .map_err(anyhow::Error::new)?;
    drop(file);
    clean(bytes, format, limits).await
}

/// Cleans an image already in memory, such as a link preview's, within [`PROCESSING_BUDGET`].
pub(crate) async fn process_bytes(
    media: &Media,
    bytes: Vec<u8>,
    format: ImageFormat,
) -> Result<ProcessedImage, ApiError> {
    let limits = ImageLimits::default();
    let dimensions = pipeline::probe(&bytes, format).map_err(image_error)?;
    limits.check(&dimensions).map_err(image_error)?;
    let _permit = reserve(media, &dimensions, bytes.len() as u64).await?;
    clean(bytes, format, limits).await
}

/// Waits until the budget has room for an image of `dimensions` whose file is `size` bytes.
async fn reserve<'a>(
    media: &'a Media,
    dimensions: &pipeline::Dimensions,
    size: u64,
) -> Result<tokio::sync::SemaphorePermit<'a>, ApiError> {
    let weight = dimensions
        .memory_estimate
        .saturating_add(size)
        .min(PROCESSING_BUDGET as u64);
    Ok(media
        .processing()
        .acquire_many(u32::try_from(weight).unwrap_or(u32::MAX))
        .await
        .map_err(anyhow::Error::new)?)
}

/// Decodes and encodes an image again, on a blocking thread.
async fn clean(
    bytes: Vec<u8>,
    format: ImageFormat,
    limits: ImageLimits,
) -> Result<ProcessedImage, ApiError> {
    tokio::task::spawn_blocking(move || pipeline::process_image(&bytes, format, &limits))
        .await
        .map_err(anyhow::Error::new)?
        .map_err(image_error)
}

/// The image's dimensions from its header. JPEG, PNG and WebP headers come first in the file;
/// GIFs, and the odd file whose header is further in, are read whole, within the budget.
async fn dimensions(
    media: &Media,
    file: &NamedTempFile,
    size: u64,
    format: ImageFormat,
) -> Result<pipeline::Dimensions, ApiError> {
    if format != ImageFormat::Gif {
        let head = read_head(file, PROBE_BYTES.min(size)).await?;
        if let Ok(dimensions) = pipeline::probe(&head, format) {
            return Ok(dimensions);
        }
        if size <= PROBE_BYTES {
            return pipeline::probe(&head, format).map_err(image_error);
        }
    }
    let _permit = media
        .processing()
        .acquire_many(u32::try_from(size.min(PROCESSING_BUDGET as u64)).unwrap_or(u32::MAX))
        .await
        .map_err(anyhow::Error::new)?;
    let bytes = tokio::fs::read(file.path())
        .await
        .map_err(anyhow::Error::new)?;
    pipeline::probe(&bytes, format).map_err(image_error)
}

async fn read_head(file: &NamedTempFile, length: u64) -> Result<Vec<u8>, ApiError> {
    use tokio::io::AsyncReadExt;

    let mut head = Vec::with_capacity(usize::try_from(length).unwrap_or(0));
    tokio::fs::File::open(file.path())
        .await
        .map_err(anyhow::Error::new)?
        .take(length)
        .read_to_end(&mut head)
        .await
        .map_err(anyhow::Error::new)?;
    Ok(head)
}

/// An image the pipeline refused: the uploader's mistake (`validation_failed` on `file`, with
/// the library's message), or a bug.
fn image_error(error: pipeline::MediaError) -> ApiError {
    if error.is_user_error() {
        invalid_file(&error.to_string())
    } else {
        ApiError::Internal(anyhow::Error::new(error).context("the image pipeline failed"))
    }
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
