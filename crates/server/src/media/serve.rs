//! Serving media: `GET /media/{id}/{variant}`, to whoever may read the item, with headers that
//! keep a file from ever running as a page, private immutable caching and Range requests.

use std::ops::Range;

use axum::body::Body;
use axum::extract::Path;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;
use utoipa::IntoParams;
use uuid::Uuid;

use super::pipeline::{self, Sniffed, VariantName};
use super::{AttachmentKind, Media, MediaRow, MediaVariant, media_columns, name_for_type};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::posts;

/// Files never run as pages, even opened directly: no scripts, no plugins, a unique origin.
const SANDBOX: &str = "default-src 'none'; sandbox";
/// Media never changes once stored, so browsers may keep it as long as they like, for the
/// signed-in person only.
const CACHE_CONTROL: &str = "private, max-age=31536000, immutable";

/// `GET /media/{id}/{variant}` query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MediaQuery {
    /// `1` to download the item instead of showing it.
    pub download: Option<String>,
}

/// An item with the post it's attached to, if any.
#[derive(Debug, sqlx::FromRow)]
struct ServedRow {
    #[sqlx(flatten)]
    media: MediaRow,
    post_id: Option<Uuid>,
}

/// An image or file
///
/// The bytes of one variant of an upload, attachment or link-preview image. Images have `full`,
/// `large` and `thumb` (link-preview images only `large`); files have `full` only. Attachments
/// are for anyone who can read their post, unattached uploads for their uploader, and link-preview
/// images for anyone signed in; everything else is `not_found`. Files are always downloads, and
/// `?download=1` downloads an image too. Supports `Range`, `If-Range` and `If-None-Match`.
#[utoipa::path(
    get,
    path = "/v1/media/{id}/{variant}",
    tag = "media",
    operation_id = "getMedia",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The upload's or attachment's ID."),
        ("variant" = inline(MediaVariant), Path, description = "Which size: files have `full` only, link-preview images `large` only."),
        MediaQuery,
        ("Range" = Option<String>, Header, description = "One range of bytes, such as `bytes=0-1023`."),
    ),
    responses(
        (status = 200, description = "The bytes, with the sniffed `Content-Type`.", content_type = "application/octet-stream", body = Vec<u8>),
        (status = 206, description = "The range asked for.", content_type = "application/octet-stream", body = Vec<u8>),
        (status = 304, description = "Not modified: the `If-None-Match` ETag still holds."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such item or variant, or the caller can't read it.", body = Problem, content_type = "application/problem+json"),
        (status = 416, description = "The range is past the end.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    media: Media,
    Path((id, variant)): Path<(String, String)>,
    ApiQuery(query): ApiQuery<MediaQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let row = sqlx::query_as::<_, ServedRow>(concat!(
        "select ",
        media_columns!(),
        ", pa.post_id from media m left join post_attachments pa on pa.media_id = m.id \
         where m.id = $1"
    ))
    .bind(id)
    .fetch_optional(&auth.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    readable(&auth, &row).await?;
    let row = row.media;
    let variant = VariantName::parse(&variant)
        .filter(|variant| row.kind == AttachmentKind::Image || *variant == VariantName::Full)
        .ok_or(ApiError::NotFound)?;

    let key = format!("{}/{}", row.storage_key, variant.as_str());
    let store = media.store();
    let Some(len) = store.size(&key).await.map_err(anyhow::Error::new)? else {
        return Err(ApiError::NotFound);
    };
    let etag = HeaderValue::from_str(&format!("\"{}.{}\"", row.id, variant.as_str()))
        .expect("IDs and variant names are visible ASCII");
    if matches_etag(headers.get(header::IF_NONE_MATCH), &etag) {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        caching_headers(response.headers_mut(), etag);
        return Ok(response);
    }
    let content_type = match row.kind {
        AttachmentKind::File => row.content_type.clone(),
        AttachmentKind::Image => stored_image_type(&media, &key)
            .await?
            .unwrap_or_else(|| row.content_type.clone()),
    };
    let download = row.kind == AttachmentKind::File || query.download.as_deref() == Some("1");
    let disposition = if download {
        attachment_disposition(&name_for_type(&row.name, &content_type))
    } else {
        HeaderValue::from_static("inline")
    };

    let asked = headers
        .get(header::RANGE)
        .filter(|_| if_range_holds(headers.get(header::IF_RANGE), &etag))
        .and_then(|value| value.to_str().ok());
    let (status, range) = match asked.map(|asked| parse_range(asked, len)) {
        Some(Ranged::Satisfiable(range)) => (StatusCode::PARTIAL_CONTENT, range),
        Some(Ranged::Unsatisfiable) => {
            let mut response = Problem::from_status(StatusCode::RANGE_NOT_SATISFIABLE)
                .with_detail("The range starts past the end of the file.")
                .into_response();
            response
                .headers_mut()
                .insert(header::CONTENT_RANGE, content_range_unsatisfied(len));
            return Ok(response);
        }
        Some(Ranged::Ignored) | None => (StatusCode::OK, 0..len),
    };
    let reader = store
        .read(&key, range.clone())
        .await
        .map_err(anyhow::Error::new)?
        .ok_or(ApiError::NotFound)?;

    let mut response = Response::new(Body::from_stream(ReaderStream::new(reader)));
    *response.status_mut() = status;
    let response_headers = response.headers_mut();
    caching_headers(response_headers, etag);
    let header_value = |value: String| HeaderValue::from_str(&value).expect("ASCII");
    response_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    response_headers.insert(
        header::CONTENT_LENGTH,
        header_value((range.end - range.start).to_string()),
    );
    if status == StatusCode::PARTIAL_CONTENT {
        response_headers.insert(
            header::CONTENT_RANGE,
            header_value(format!("bytes {}-{}/{len}", range.start, range.end - 1)),
        );
    }
    response_headers.insert(header::CONTENT_DISPOSITION, disposition);
    response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    response_headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response_headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(SANDBOX),
    );
    response_headers.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    Ok(response)
}

/// Whether the caller may read the item: anyone who can read its post, its uploader while it's
/// unattached, anyone signed in for a link-preview image. Everything else is `not_found`, even a
/// post in a closed group the caller can see.
async fn readable(auth: &AuthSession, row: &ServedRow) -> Result<(), ApiError> {
    if let Some(post_id) = row.post_id {
        let post = posts::load(&auth.db, post_id, auth.user.id)
            .await?
            .ok_or(ApiError::NotFound)?;
        return post.readable_by(&auth.user).map_err(|_| ApiError::NotFound);
    }
    let media = &row.media;
    let allowed = match media.owner_id {
        // Link-preview images.
        None => true,
        Some(owner) => {
            owner == auth.user.id && media.attached_at.is_none() && media.detached_at.is_none()
        }
    };
    if allowed && media.detached_at.is_none() {
        Ok(())
    } else {
        Err(ApiError::NotFound)
    }
}

/// The type of a stored image variant, read from its bytes: variants of one image can differ
/// (an animated GIF's stills aren't GIFs).
async fn stored_image_type(media: &Media, key: &str) -> Result<Option<String>, ApiError> {
    let Some(reader) = media
        .store()
        .read(key, 0..16)
        .await
        .map_err(anyhow::Error::new)?
    else {
        return Ok(None);
    };
    let mut head = Vec::with_capacity(16);
    reader
        .take(16)
        .read_to_end(&mut head)
        .await
        .map_err(anyhow::Error::new)?;
    Ok(match pipeline::sniff(&head, "") {
        Sniffed::Image(format) => Some(format.content_type().to_owned()),
        Sniffed::File { .. } => None,
    })
}

fn caching_headers(headers: &mut HeaderMap, etag: HeaderValue) {
    headers.insert(header::ETAG, etag);
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(CACHE_CONTROL),
    );
}

/// Whether an `If-None-Match` list names `etag` (or is `*`), comparing weakly.
fn matches_etag(if_none_match: Option<&HeaderValue>, etag: &HeaderValue) -> bool {
    let Some(value) = if_none_match.and_then(|value| value.to_str().ok()) else {
        return false;
    };
    let etag = etag.to_str().unwrap_or_default();
    value.split(',').map(str::trim).any(|candidate| {
        candidate == "*" || candidate.strip_prefix("W/").unwrap_or(candidate) == etag
    })
}

/// Whether a range request still applies: without `If-Range`, or when it names the current
/// ETag exactly. An `If-Range` date can't be checked (media has no date), so it means the
/// whole file.
fn if_range_holds(if_range: Option<&HeaderValue>, etag: &HeaderValue) -> bool {
    if_range.is_none_or(|value| value == etag)
}

/// What a `Range` header asks of a file of `len` bytes.
#[derive(Debug, PartialEq, Eq)]
enum Ranged {
    /// One range, inside the file.
    Satisfiable(Range<u64>),
    /// One range that starts past the end.
    Unsatisfiable,
    /// Something this server doesn't serve in parts (several ranges, other units, nonsense):
    /// the whole file is the answer.
    Ignored,
}

/// Parses `bytes=first-last`, `bytes=first-` or `bytes=-suffix`.
fn parse_range(value: &str, len: u64) -> Ranged {
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return Ranged::Ignored;
    };
    if spec.contains(',') {
        return Ranged::Ignored;
    }
    let Some((first, last)) = spec.trim().split_once('-') else {
        return Ranged::Ignored;
    };
    let number = |text: &str| -> Option<u64> {
        (!text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()))
            .then(|| text.parse().ok())
            .flatten()
    };
    match (first.trim(), last.trim()) {
        ("", suffix) => match number(suffix) {
            Some(0) => Ranged::Unsatisfiable,
            Some(suffix) => Ranged::Satisfiable(len.saturating_sub(suffix)..len),
            None => Ranged::Ignored,
        },
        (first, "") => match number(first) {
            Some(first) if first < len => Ranged::Satisfiable(first..len),
            Some(_) => Ranged::Unsatisfiable,
            None => Ranged::Ignored,
        },
        (first, last) => match (number(first), number(last)) {
            (Some(first), Some(last)) if first > last => Ranged::Ignored,
            (Some(first), Some(_)) if first >= len => Ranged::Unsatisfiable,
            (Some(first), Some(last)) => Ranged::Satisfiable(first..last.min(len - 1) + 1),
            _ => Ranged::Ignored,
        },
    }
}

fn content_range_unsatisfied(len: u64) -> HeaderValue {
    HeaderValue::from_str(&format!("bytes */{len}")).expect("ASCII")
}

/// `attachment` with the name twice (RFC 6266): an ASCII stand-in for old clients, and the
/// exact name, percent-encoded as UTF-8 (RFC 8187), which browsers prefer.
fn attachment_disposition(name: &str) -> HeaderValue {
    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() && !matches!(c, '"' | '\\' | '%') || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut encoded = String::with_capacity(name.len() * 3);
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || b"!#$&+-.^_`|~".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    HeaderValue::from_str(&format!(
        "attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"
    ))
    .expect("both forms are visible ASCII")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_are_single_byte_ranges_inside_the_file() {
        let len = 100;
        for (value, expected) in [
            ("bytes=0-0", Ranged::Satisfiable(0..1)),
            ("bytes=0-99", Ranged::Satisfiable(0..100)),
            ("bytes=90-200", Ranged::Satisfiable(90..100)),
            ("bytes=50-", Ranged::Satisfiable(50..100)),
            ("bytes=-10", Ranged::Satisfiable(90..100)),
            ("bytes=-1000", Ranged::Satisfiable(0..100)),
            (" bytes=1-2 ", Ranged::Satisfiable(1..3)),
            ("bytes=100-", Ranged::Unsatisfiable),
            ("bytes=100-200", Ranged::Unsatisfiable),
            ("bytes=-0", Ranged::Unsatisfiable),
            ("bytes=5-2", Ranged::Ignored),
            ("bytes=0-1,5-6", Ranged::Ignored),
            ("bytes=a-b", Ranged::Ignored),
            ("bytes=+1-2", Ranged::Ignored),
            ("bytes=-", Ranged::Ignored),
            ("bytes=1", Ranged::Ignored),
            ("pages=1-2", Ranged::Ignored),
            ("bytes=99999999999999999999-", Ranged::Ignored),
        ] {
            assert_eq!(parse_range(value, len), expected, "{value}");
        }
    }

    #[test]
    fn etags_match_weakly_for_revalidation_and_exactly_for_ranges() {
        let etag = HeaderValue::from_static("\"id.full\"");
        let value = |text: &'static str| HeaderValue::from_static(text);

        assert!(matches_etag(Some(&value("\"id.full\"")), &etag));
        assert!(matches_etag(Some(&value("W/\"id.full\"")), &etag));
        assert!(matches_etag(Some(&value("\"a\", \"id.full\"")), &etag));
        assert!(matches_etag(Some(&value("*")), &etag));
        assert!(!matches_etag(Some(&value("\"id.large\"")), &etag));
        assert!(!matches_etag(None, &etag));

        assert!(if_range_holds(None, &etag));
        assert!(if_range_holds(Some(&value("\"id.full\"")), &etag));
        assert!(!if_range_holds(Some(&value("W/\"id.full\"")), &etag));
        assert!(!if_range_holds(
            Some(&value("Wed, 21 Oct 2026 07:28:00 GMT")),
            &etag
        ));
    }

    #[test]
    fn download_names_have_an_ascii_stand_in_and_the_exact_name() {
        assert_eq!(
            attachment_disposition("plan.pdf"),
            "attachment; filename=\"plan.pdf\"; filename*=UTF-8''plan.pdf"
        );
        assert_eq!(
            attachment_disposition("日本語 ☃.txt"),
            "attachment; filename=\"___ _.txt\"; \
             filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E%20%E2%98%83.txt"
        );
        assert_eq!(
            attachment_disposition("a\\b;c'd.pdf"),
            "attachment; filename=\"a_b;c'd.pdf\"; filename*=UTF-8''a%5Cb%3Bc%27d.pdf"
        );
    }
}
