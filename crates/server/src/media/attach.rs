//! Attachments: the uploads a post or chat message shows, in display order, with descriptions
//! for images. Creating and editing a post check the list with [`check_list`] and
//! [`check_uploads`], then make it the post's with [`replace`]; loading posts reads it with
//! [`of_posts`]. Sending a chat message checks it the same way and attaches it with
//! [`attach_to_message`], for good: loading messages reads it with [`of_messages`].

use std::collections::{HashMap, HashSet};

use sqlx::{PgConnection, PgExecutor};
use uuid::Uuid;

use super::{Attachment, AttachmentInput, AttachmentKind, MediaRow, media_columns};
use crate::http::{ApiError, FieldError};

/// Most attachments on one post or chat message.
pub const MAX_ATTACHMENTS: usize = 10;
/// Longest image description, in characters after trimming.
pub const MAX_ALT_TEXT: usize = 1_000;

/// Why an upload can't be attached: it's someone else's, on another post or message, deleted or
/// unknown. One message for all of them, so nobody learns about other people's uploads.
const UNAVAILABLE: &str = "This upload isn't available: it may be attached elsewhere or deleted. \
     Upload the file again.";

/// An attachment as asked for: an upload and its description, trimmed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Wanted {
    pub id: Uuid,
    pub alt_text: String,
}

/// Checks what can be checked without the database: at most 10, each upload once, descriptions
/// on one line of at most 1,000 characters, and none at all on a post with a poll.
pub(crate) fn check_list(
    inputs: &[AttachmentInput],
    has_poll: bool,
) -> Result<Vec<Wanted>, ApiError> {
    if has_poll && !inputs.is_empty() {
        return Err(ApiError::invalid(
            "attachments",
            "A post with a poll can't have attachments.",
        ));
    }
    if inputs.len() > MAX_ATTACHMENTS {
        return Err(ApiError::invalid(
            "attachments",
            "Attach at most 10 images and files.",
        ));
    }
    let mut errors = Vec::new();
    let mut seen = HashSet::new();
    let wanted = inputs
        .iter()
        .enumerate()
        .map(|(n, input)| {
            if !seen.insert(input.id) {
                errors.push(FieldError::new(
                    format!("attachments[{n}].id"),
                    "This upload is already in the list.",
                ));
            }
            let alt_text = input.alt_text.as_deref().unwrap_or_default().trim();
            if alt_text.chars().any(char::is_control) {
                errors.push(FieldError::new(
                    format!("attachments[{n}].altText"),
                    "Keep the description on one line.",
                ));
            } else if alt_text.chars().count() > MAX_ALT_TEXT {
                errors.push(FieldError::new(
                    format!("attachments[{n}].altText"),
                    "Use at most 1,000 characters.",
                ));
            }
            Wanted {
                id: input.id,
                alt_text: alt_text.to_owned(),
            }
        })
        .collect();
    if errors.is_empty() {
        Ok(wanted)
    } else {
        Err(ApiError::Validation(errors))
    }
}

/// An item with the post it's on, if any.
#[derive(Debug, sqlx::FromRow)]
struct Candidate {
    #[sqlx(flatten)]
    media: MediaRow,
    post_id: Option<Uuid>,
}

/// Locks the items `wanted` names until the transaction ends, and checks that each can be on
/// `post` (`None` while it's being created, and for a chat message): an upload of `owner`'s that
/// nothing has taken (`attached_at`, set by posts and messages alike), or one of `post`'s own
/// attachments. Only images take a description. Returns `wanted` with each one's kind, for the
/// checks of the images a post's body places.
pub(crate) async fn check_uploads(
    conn: &mut PgConnection,
    owner: Uuid,
    post: Option<Uuid>,
    wanted: &[Wanted],
) -> Result<Vec<Listed>, ApiError> {
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = wanted.iter().map(|wanted| wanted.id).collect();
    // In ID order, so two posts taking overlapping uploads can't wait for each other.
    let candidates: HashMap<Uuid, Candidate> = sqlx::query_as::<_, Candidate>(concat!(
        "select ",
        media_columns!(),
        ", pa.post_id from media m left join post_attachments pa on pa.media_id = m.id \
         where m.id = any($1) order by m.id for update of m"
    ))
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|candidate| (candidate.media.id, candidate))
    .collect();
    let mut errors = Vec::new();
    let mut listed = Vec::with_capacity(wanted.len());
    for (n, wanted) in wanted.iter().enumerate() {
        let usable = candidates.get(&wanted.id).filter(|candidate| {
            let media = &candidate.media;
            let free = match candidate.post_id {
                Some(on) => Some(on) == post,
                None => media.attached_at.is_none(),
            };
            media.owner_id == Some(owner) && media.detached_at.is_none() && free
        });
        match usable {
            None => errors.push(FieldError::new(format!("attachments[{n}].id"), UNAVAILABLE)),
            Some(candidate)
                if candidate.media.kind == AttachmentKind::File && !wanted.alt_text.is_empty() =>
            {
                errors.push(FieldError::new(
                    format!("attachments[{n}].altText"),
                    "Only images can have a description.",
                ));
            }
            Some(candidate) => listed.push(Listed {
                id: wanted.id,
                kind: candidate.media.kind,
                alt_text: wanted.alt_text.clone(),
            }),
        }
    }
    if errors.is_empty() {
        Ok(listed)
    } else {
        Err(ApiError::Validation(errors))
    }
}

/// Makes `wanted` the attachments of `post`, in order: attaches new uploads, reorders and
/// describes kept ones, and detaches the rest, whose files the clean-up job deletes 30 days
/// later. Returns whether anything changed. Call after [`check_uploads`], in its transaction.
pub(crate) async fn replace(
    conn: &mut PgConnection,
    post: Uuid,
    wanted: &[Wanted],
) -> Result<bool, sqlx::Error> {
    let current: Vec<(Uuid, String)> = sqlx::query_as(
        "select media_id, alt_text from post_attachments where post_id = $1 order by position",
    )
    .bind(post)
    .fetch_all(&mut *conn)
    .await?;
    let unchanged = current.len() == wanted.len()
        && current
            .iter()
            .zip(wanted)
            .all(|((id, alt_text), wanted)| *id == wanted.id && *alt_text == wanted.alt_text);
    if unchanged {
        return Ok(false);
    }
    let ids: Vec<Uuid> = wanted.iter().map(|wanted| wanted.id).collect();
    let positions: Vec<i16> = (0..).take(wanted.len()).collect();
    let alt_texts: Vec<&str> = wanted
        .iter()
        .map(|wanted| wanted.alt_text.as_str())
        .collect();
    sqlx::query(
        "update media set detached_at = now() where id in ( \
             select media_id from post_attachments where post_id = $1 and media_id <> all($2))",
    )
    .bind(post)
    .bind(&ids)
    .execute(&mut *conn)
    .await?;
    sqlx::query("delete from post_attachments where post_id = $1 and media_id <> all($2)")
        .bind(post)
        .bind(&ids)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "insert into post_attachments (post_id, media_id, position, alt_text) \
         select $1, t.id, t.position, t.alt_text \
         from unnest($2::uuid[], $3::int2[], $4::text[]) as t (id, position, alt_text) \
         on conflict (post_id, media_id) \
         do update set position = excluded.position, alt_text = excluded.alt_text",
    )
    .bind(post)
    .bind(&ids)
    .bind(&positions)
    .bind(&alt_texts)
    .execute(&mut *conn)
    .await?;
    sqlx::query("update media set attached_at = now() where id = any($1) and attached_at is null")
        .bind(&ids)
        .execute(&mut *conn)
        .await?;
    Ok(true)
}

/// Makes `wanted` the attachments of chat message `message`, in order, for good: a message's
/// attachments never change. Call after [`check_uploads`] (with no post), in its transaction.
pub(crate) async fn attach_to_message(
    conn: &mut PgConnection,
    message: Uuid,
    wanted: &[Wanted],
) -> Result<(), sqlx::Error> {
    if wanted.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = wanted.iter().map(|wanted| wanted.id).collect();
    let positions: Vec<i16> = (0..).take(wanted.len()).collect();
    let alt_texts: Vec<&str> = wanted
        .iter()
        .map(|wanted| wanted.alt_text.as_str())
        .collect();
    sqlx::query(
        "insert into chat_message_attachments (message_id, media_id, position, alt_text) \
         select $1, t.id, t.position, t.alt_text \
         from unnest($2::uuid[], $3::int2[], $4::text[]) as t (id, position, alt_text)",
    )
    .bind(message)
    .bind(&ids)
    .bind(&positions)
    .bind(&alt_texts)
    .execute(&mut *conn)
    .await?;
    sqlx::query("update media set attached_at = now() where id = any($1)")
        .bind(&ids)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Loads the attachments of the chat messages `$1` (a `uuid[]`), in display order: one query for
/// a page, by the attachments' primary key. Rows of [`AttachedToMessage`].
pub const CHAT_ATTACHMENTS_SQL: &str = concat!(
    "select cma.message_id, cma.alt_text, ",
    media_columns!(),
    " from chat_message_attachments cma join media m on m.id = cma.media_id \
     where cma.message_id = any($1) order by cma.message_id, cma.position"
);

/// A chat message's attachment, with its message.
#[derive(Debug, sqlx::FromRow)]
struct AttachedToMessage {
    message_id: Uuid,
    alt_text: String,
    #[sqlx(flatten)]
    media: MediaRow,
}

/// The attachments of each of `messages`, in display order. Pass only messages that aren't
/// deleted: a tombstone shows none.
pub(crate) async fn of_messages<'e>(
    db: impl PgExecutor<'e>,
    messages: &[Uuid],
) -> Result<HashMap<Uuid, Vec<Attachment>>, sqlx::Error> {
    if messages.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<AttachedToMessage> = sqlx::query_as(CHAT_ATTACHMENTS_SQL)
        .bind(messages)
        .fetch_all(db)
        .await?;
    let mut attachments: HashMap<Uuid, Vec<Attachment>> = HashMap::new();
    for row in rows {
        attachments
            .entry(row.message_id)
            .or_default()
            .push(row.media.into_attachment(row.alt_text));
    }
    Ok(attachments)
}

/// Chat message `message`'s attachments as they were sent: their IDs and descriptions, in
/// display order.
pub(crate) async fn listed_on_message<'e>(
    db: impl PgExecutor<'e>,
    message: Uuid,
) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    sqlx::query_as(
        "select media_id, alt_text from chat_message_attachments where message_id = $1 \
         order by position",
    )
    .bind(message)
    .fetch_all(db)
    .await
}

/// A post's attachment, with its post.
#[derive(Debug, sqlx::FromRow)]
struct Attached {
    post_id: Uuid,
    alt_text: String,
    #[sqlx(flatten)]
    media: MediaRow,
}

/// The attachments of each of `posts`, in display order: one query for a whole page.
pub(crate) async fn of_posts<'e>(
    db: impl PgExecutor<'e>,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, Vec<Attachment>>, sqlx::Error> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<Attached> = sqlx::query_as(concat!(
        "select pa.post_id, pa.alt_text, ",
        media_columns!(),
        " from post_attachments pa join media m on m.id = pa.media_id \
         where pa.post_id = any($1) order by pa.post_id, pa.position"
    ))
    .bind(posts)
    .fetch_all(db)
    .await?;
    let mut attachments: HashMap<Uuid, Vec<Attachment>> = HashMap::new();
    for row in rows {
        attachments
            .entry(row.post_id)
            .or_default()
            .push(row.media.into_attachment(row.alt_text));
    }
    Ok(attachments)
}

/// One of a post's attachments, as the checks of the images its body places and its search text
/// need it.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct Listed {
    #[sqlx(rename = "media_id")]
    pub id: Uuid,
    #[sqlx(try_from = "String")]
    pub kind: AttachmentKind,
    pub alt_text: String,
}

/// `post`'s attachments, in display order.
pub(crate) async fn listed<'e>(
    db: impl PgExecutor<'e>,
    post: Uuid,
) -> Result<Vec<Listed>, sqlx::Error> {
    sqlx::query_as(
        "select pa.media_id, m.kind, pa.alt_text \
         from post_attachments pa join media m on m.id = pa.media_id \
         where pa.post_id = $1 order by pa.position",
    )
    .bind(post)
    .fetch_all(db)
    .await
}

/// The IDs of `post`'s attachments, in display order.
pub(crate) async fn ids_of<'e>(
    db: impl PgExecutor<'e>,
    post: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar("select media_id from post_attachments where post_id = $1 order by position")
        .bind(post)
        .fetch_all(db)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(id: Uuid, alt_text: Option<&str>) -> AttachmentInput {
        AttachmentInput {
            id,
            alt_text: alt_text.map(str::to_owned),
        }
    }

    fn fields(result: Result<Vec<Wanted>, ApiError>) -> Vec<(String, String)> {
        match result {
            Err(ApiError::Validation(errors)) => errors
                .into_iter()
                .map(|error| (error.field, error.message))
                .collect(),
            other => panic!("expected validation_failed, got {other:?}"),
        }
    }

    #[test]
    fn descriptions_are_trimmed_and_the_order_kept() {
        let (a, b) = (Uuid::now_v7(), Uuid::now_v7());

        let wanted = check_list(&[input(b, Some("  A dog  ")), input(a, None)], false).unwrap();

        assert_eq!(
            wanted,
            [
                Wanted {
                    id: b,
                    alt_text: "A dog".to_owned()
                },
                Wanted {
                    id: a,
                    alt_text: String::new()
                },
            ]
        );
    }

    #[test]
    fn at_most_ten_and_none_with_a_poll() {
        let ten: Vec<AttachmentInput> = (0..10).map(|_| input(Uuid::now_v7(), None)).collect();
        let eleven: Vec<AttachmentInput> = (0..11).map(|_| input(Uuid::now_v7(), None)).collect();

        assert!(check_list(&ten, false).is_ok());
        assert_eq!(
            fields(check_list(&eleven, false)),
            [(
                "attachments".to_owned(),
                "Attach at most 10 images and files.".to_owned()
            )]
        );
        assert_eq!(
            fields(check_list(&ten[..1], true)),
            [(
                "attachments".to_owned(),
                "A post with a poll can't have attachments.".to_owned()
            )]
        );
        assert!(check_list(&[], true).is_ok(), "a poll with no attachments");
    }

    #[test]
    fn each_upload_once_and_descriptions_on_one_short_line() {
        let a = Uuid::now_v7();
        let long = "é".repeat(MAX_ALT_TEXT + 1);

        assert_eq!(
            fields(check_list(
                &[
                    input(a, None),
                    input(a, None),
                    input(Uuid::now_v7(), Some("two\nlines")),
                    input(Uuid::now_v7(), Some(&long)),
                ],
                false
            )),
            [
                (
                    "attachments[1].id".to_owned(),
                    "This upload is already in the list.".to_owned()
                ),
                (
                    "attachments[2].altText".to_owned(),
                    "Keep the description on one line.".to_owned()
                ),
                (
                    "attachments[3].altText".to_owned(),
                    "Use at most 1,000 characters.".to_owned()
                ),
            ]
        );
        let longest = format!("  {}  ", "é".repeat(MAX_ALT_TEXT));
        assert!(check_list(&[input(a, Some(&longest))], false).is_ok());
    }
}
