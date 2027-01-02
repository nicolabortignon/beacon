//! Serving media: `GET /media/{id}/{variant}`, to whoever may read the item, with headers that
//! keep a file from ever running as a page, private caching (immutable, but revalidated every
//! time for chat attachments and uploads) and Range requests.

use std::ops::Range;

use axum::body::Body;
use axum::extract::Path;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use tokio_util::io::ReaderStream;
use utoipa::IntoParams;
use uuid::Uuid;

use super::pipeline::VariantName;
use super::{AttachmentKind, Media, MediaRow, MediaVariant, media_columns};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::{policy, posts};

/// Files never run as pages, even opened directly: no scripts, no plugins, a unique origin.
pub(crate) const SANDBOX: &str = "default-src 'none'; sandbox";
/// Media never changes once stored, so browsers may keep it as long as they like, for the
/// signed-in person only.
const CACHE_CONTROL: &str = "private, max-age=31536000, immutable";
/// Chat attachments are revalidated on every display (a `304` costs one indexed query), so they
/// stop loading the moment their message is deleted or their reader leaves, even from the
/// browser's cache. So are unattached uploads, whose URL an attachment keeps once it's sent.
const REVALIDATED_CACHE_CONTROL: &str = "private, no-cache";

/// Whether the caller `$2` may fetch media item `$1` as an attachment of a chat message
/// ([`policy::read_chat_attachment`]): one probe by the attachment's unique `media_id`, the
/// message's primary key and the membership's.
pub const CHAT_READABLE_SQL: &str = concat!(
    "select exists (select 1 from chat_message_attachments cma \
     join chat_messages msg on msg.id = cma.message_id \
     left join conversation_members m \
         on m.conversation_id = msg.conversation_id and m.user_id = $2 \
     where cma.media_id = $1 and ",
    policy::sql_can_read_chat_attachment!(),
    ")"
);

/// `GET /media/{id}/{variant}` query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MediaQuery {
    /// `1` to download the item instead of showing it.
    pub download: Option<String>,
}

/// An item with the post or chat message it's attached to, if any, and whether it's someone's
/// current profile photo.
#[derive(Debug, sqlx::FromRow)]
struct ServedRow {
    #[sqlx(flatten)]
    media: MediaRow,
    post_id: Option<Uuid>,
    message_id: Option<Uuid>,
    is_photo: bool,
}

/// An image or file
///
/// The bytes of one variant of an upload, attachment, link-preview image or profile photo. Images
/// have `full`, `large` and `thumb` (link-preview images only `large`, profile photos `large` and
/// `thumb`); files have `full` only. A post's attachments are for anyone who can read the post; a
/// chat message's for the members of its conversation whose history includes it, while it isn't
/// deleted; unattached uploads for their uploader; and link-preview images and people's current
/// profile photos for anyone signed in. Everything else (a replaced or removed photo, say) is
/// `not_found`. Chat attachments are served `Cache-Control: private, no-cache`, so every display
/// revalidates (a `304` while the reader still may) and they stop loading the moment their
/// message is deleted or the reader leaves; so are unattached uploads, whose URL stays the same
/// once sent. Everything else is `private, immutable`. Files are always downloads, and
/// `?download=1` downloads an image too. Supports `Range`, `If-Range` and `If-None-Match`.
#[utoipa::path(
    get,
    path = "/v1/media/{id}/{variant}",
    tag = "media",
    operation_id = "getMedia",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The upload's, attachment's or profile photo's ID."),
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
        ", pa.post_id, cma.message_id, \
         exists (select 1 from users u where u.photo_media_id = m.id) as is_photo \
         from media m \
         left join post_attachments pa on pa.media_id = m.id \
         left join chat_message_attachments cma on cma.media_id = m.id \
         where m.id = $1"
    ))
    .bind(id)
    .fetch_optional(&auth.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    readable(&auth, &row).await?;
    // An unattached upload (only its uploader reads it) keeps its URL once sent in a chat, so it's
    // revalidated as chat attachments are: nothing sent stays in the sender's cache after they
    // leave or a moderator removes the message.
    let unattached = row.media.owner_id.is_some() && row.media.attached_at.is_none();
    let cache_control = if row.message_id.is_some() || unattached {
        REVALIDATED_CACHE_CONTROL
    } else {
        CACHE_CONTROL
    };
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
        caching_headers(response.headers_mut(), etag, cache_control);
        return Ok(response);
    }
    let content_type = row.content_type_of(variant).to_owned();
    let download = row.kind == AttachmentKind::File || query.download.as_deref() == Some("1");
    let disposition = content_disposition(
        if download { "attachment" } else { "inline" },
        &row.served_name(variant),
    );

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
    caching_headers(response_headers, etag, cache_control);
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

/// Whether the caller may read the item: anyone who can read its post; for a chat message's,
/// the members whose history includes the message while it isn't deleted; its uploader while
/// it's unattached; anyone signed in for a link-preview image or someone's current profile photo.
/// Everything else is `not_found`, even a post in a closed group the caller can see, and a photo
/// once it's replaced or removed.
async fn readable(auth: &AuthSession, row: &ServedRow) -> Result<(), ApiError> {
    // A photo is never on a post or a chat message, but if one were, the post or the message
    // would decide: an attachment is only ever served by its own rules.
    if row.is_photo
        && row.post_id.is_none()
        && row.message_id.is_none()
        && row.media.detached_at.is_none()
    {
        return Ok(());
    }
    if row.message_id.is_some() {
        // Asked again on every request: chat attachments are revalidated on every display.
        let allowed: bool = sqlx::query_scalar(CHAT_READABLE_SQL)
            .bind(row.media.id)
            .bind(auth.user.id)
            .fetch_one(&auth.db)
            .await?;
        // Never on a post as well; if one were, both would have to allow it.
        if !allowed || row.media.detached_at.is_some() || row.post_id.is_some() {
            return Err(ApiError::NotFound);
        }
        return Ok(());
    }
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

fn caching_headers(headers: &mut HeaderMap, etag: HeaderValue, cache_control: &'static str) {
    headers.insert(header::ETAG, etag);
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
}

/// Whether an `If-None-Match` list names `etag` (or is `*`), comparing weakly.
pub(crate) fn matches_etag(if_none_match: Option<&HeaderValue>, etag: &HeaderValue) -> bool {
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
    /// One range, inside the file: never empty.
    Satisfiable(Range<u64>),
    /// One range with none of the file's bytes in it: it starts past the end or asks for the
    /// last 0 bytes, or the file is empty.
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
    let range = match (first.trim(), last.trim()) {
        ("", suffix) => match number(suffix) {
            Some(suffix) => len.saturating_sub(suffix)..len,
            None => return Ranged::Ignored,
        },
        (first, "") => match number(first) {
            Some(first) => first..len,
            None => return Ranged::Ignored,
        },
        (first, last) => match (number(first), number(last)) {
            (Some(first), Some(last)) if first <= last => first..last.saturating_add(1).min(len),
            _ => return Ranged::Ignored,
        },
    };
    // A range without a byte of the file in it (every range of an empty file) has nothing to
    // send, and `Content-Range` can't describe it: 416, with `bytes */{len}`.
    if range.is_empty() {
        Ranged::Unsatisfiable
    } else {
        Ranged::Satisfiable(range)
    }
}

fn content_range_unsatisfied(len: u64) -> HeaderValue {
    HeaderValue::from_str(&format!("bytes */{len}")).expect("ASCII")
}

/// `inline` or `attachment` with the name twice (RFC 6266): an ASCII stand-in for old clients,
/// and the exact name, percent-encoded as UTF-8 (RFC 8187), which browsers prefer.
pub(crate) fn content_disposition(kind: &str, name: &str) -> HeaderValue {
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
        "{kind}; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"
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
    fn no_range_of_an_empty_file_is_satisfiable() {
        for value in [
            "bytes=-1",
            "bytes=-1000",
            "bytes=-0",
            "bytes=0-",
            "bytes=5-",
            "bytes=0-0",
            "bytes=0-99",
            "bytes=3-7",
        ] {
            assert_eq!(parse_range(value, 0), Ranged::Unsatisfiable, "{value}");
        }
        for value in ["bytes=5-2", "bytes=0-1,5-6", "pages=1-2"] {
            assert_eq!(parse_range(value, 0), Ranged::Ignored, "{value}");
        }
    }

    /// What serving relies on: a satisfiable range has a last byte, inside the file.
    #[test]
    fn satisfiable_ranges_are_never_empty_or_past_the_end() {
        let positions = ["", "0", "1", "2", "99", "100", "101"];
        for len in [0, 1, 2, 100] {
            for first in positions {
                for last in positions {
                    let value = format!("bytes={first}-{last}");
                    if let Ranged::Satisfiable(range) = parse_range(&value, len) {
                        assert!(
                            range.start < range.end && range.end <= len,
                            "{value} of {len} bytes: {range:?}"
                        );
                    }
                }
            }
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
            content_disposition("attachment", "plan.pdf"),
            "attachment; filename=\"plan.pdf\"; filename*=UTF-8''plan.pdf"
        );
        assert_eq!(
            content_disposition("attachment", "日本語 ☃.txt"),
            "attachment; filename=\"___ _.txt\"; \
             filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E%20%E2%98%83.txt"
        );
        assert_eq!(
            content_disposition("attachment", "a\\b;c'd.pdf"),
            "attachment; filename=\"a_b;c'd.pdf\"; filename*=UTF-8''a%5Cb%3Bc%27d.pdf"
        );
    }
}
