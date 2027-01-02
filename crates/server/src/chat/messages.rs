//! Messages in a conversation: reading them in pages, sending them (safe to retry with an
//! `Idempotency-Key`), and the caller's "last read" marker.
//!
//! Each message gets the next number in its conversation (`seq`) under the conversation's row
//! lock, so numbers follow commit order with no gaps. Numbers stay on the server: clients see IDs
//! and times, in the order given. Members see the messages numbered above their `history_from`.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use super::{
    ConversationKind, ConversationMessage, ConversationMessageQuote, Membership, QuoteState, lock,
    membership, receipts,
};
use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content::{self, Extracted};
use crate::engagement::ReactionSummary;
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::media::{Attachment, AttachmentInput, attach};
use crate::notifications::{self, UnreadCounts};
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy;
use crate::posts;
use crate::reactions;
use crate::realtime::{self, Change, Scope};
use crate::users::UserSummary;

/// Longest message body, in characters (code points) after trimming.
pub const MAX_BODY: usize = 4_000;

/// A page of a conversation's messages.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessagesPage {
    /// Oldest first within the page; the first page holds the newest messages.
    pub items: Vec<ConversationMessage>,
    /// Pass as `before` for the page of older messages; `null` on the oldest page the caller
    /// can see.
    #[schema(required = true)]
    pub older_cursor: Option<String>,
}

/// Send a message.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendMessageRequest {
    /// Beacon Markdown: 1 to 4,000 characters after trimming, at least one of them visible,
    /// mentioning at most 50 people and using at most 30 hashtags. With attachments it may be
    /// empty (`''`). Only posts place images in their text: an image block
    /// (`![alt text](attachment:<id>)` on a line of its own) is `validation_failed` on `body`.
    #[schema(
        example = "Lunch at 12:30, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)?"
    )]
    pub body: String,
    /// Up to 10 of the caller's unattached uploads (`POST /uploads`), in display order, with
    /// descriptions for images. They can't be changed once sent.
    #[serde(default, deserialize_with = "crate::groups::not_null")]
    #[schema(nullable = false, max_items = 10)]
    pub attachments: Option<Vec<AttachmentInput>>,
    /// The message this one answers: one of this conversation's, in the caller's history, that
    /// isn't deleted. It's quoted, as each reader may see it.
    #[serde(default, deserialize_with = "crate::groups::not_null")]
    #[schema(nullable = false)]
    pub reply_to_id: Option<Uuid>,
}

/// Mark a conversation read.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkConversationReadRequest {
    /// Read up to and including this message: pass the newest one shown, so any that arrived
    /// since stay unread. Left out: up to the newest message.
    #[serde(default, deserialize_with = "crate::groups::not_null")]
    #[schema(nullable = false)]
    pub up_to: Option<Uuid>,
}

/// Message list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MessagesQuery {
    /// The `olderCursor` of the page after this one: loads the messages before it.
    pub before: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of messages starts: its oldest message's ID (never its number).
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageCursor {
    #[serde(rename = "m")]
    message: Uuid,
}

impl Cursor for MessageCursor {}

/// A message as stored, with its author, and the message it quotes with its author (left-joined:
/// all `None` when it isn't a reply, or once it's deleted).
#[derive(Debug, sqlx::FromRow)]
pub(crate) struct MessageRow {
    id: Uuid,
    conversation_id: Uuid,
    seq: i64,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    author_id: Uuid,
    author_display_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    author_photo: Option<PersonPhoto>,
    deleted_at: Option<OffsetDateTime>,
    removed_by_moderator: bool,
    reply_to_id: Option<Uuid>,
    quote_seq: Option<i64>,
    quote_deleted: Option<bool>,
    quote_author_id: Option<Uuid>,
    quote_author_display_name: Option<String>,
    quote_author_job_title: Option<String>,
    quote_author_department: Option<String>,
    quote_author_photo: Option<PersonPhoto>,
    quote_body_start: Option<String>,
    quote_attachment_count: Option<i64>,
}

impl MessageRow {
    /// The quote as a reader whose history starts after `history_from` sees it
    /// ([`policy::quote_state`]); `None` when it isn't a reply, or the quoted message is gone.
    fn quote(&self, history_from: i64) -> Option<ConversationMessageQuote> {
        let (Some(id), Some(seq), Some(author_id), Some(display_name)) = (
            self.reply_to_id,
            self.quote_seq,
            self.quote_author_id,
            self.quote_author_display_name.clone(),
        ) else {
            return None;
        };
        let state = policy::quote_state(history_from, seq, self.quote_deleted.unwrap_or(true));
        let author = UserSummary {
            id: author_id,
            display_name,
            job_title: self.quote_author_job_title.clone(),
            department: self.quote_author_department.clone(),
            photo: self.quote_author_photo.clone(),
        };
        Some(match state {
            QuoteState::Unavailable => ConversationMessageQuote::unavailable(),
            QuoteState::Deleted => ConversationMessageQuote {
                state,
                id: Some(id),
                author: Some(author),
                excerpt: None,
                attachment_count: 0,
            },
            QuoteState::Visible => ConversationMessageQuote {
                state,
                id: Some(id),
                author: Some(author),
                excerpt: self
                    .quote_body_start
                    .as_deref()
                    .and_then(notifications::excerpt),
                attachment_count: self.quote_attachment_count.unwrap_or(0),
            },
        })
    }

    /// The message, for a reader whose history starts after `history_from`, with `attachments`
    /// and `reactions`; a tombstone shows none of them, nor its quote.
    fn into_message(
        self,
        history_from: i64,
        attachments: Vec<Attachment>,
        reactions: ReactionSummary,
    ) -> ConversationMessage {
        let live = self.deleted_at.is_none();
        let reply_to = if live { self.quote(history_from) } else { None };
        ConversationMessage {
            id: self.id,
            conversation_id: self.conversation_id,
            author: UserSummary {
                id: self.author_id,
                display_name: self.author_display_name,
                job_title: self.author_job_title,
                department: self.author_department,
                photo: self.author_photo,
            },
            body: self.body,
            attachments: if live { attachments } else { Vec::new() },
            reply_to,
            reactions: if live {
                reactions
            } else {
                ReactionSummary::default()
            },
            created_at: self.created_at,
            edited_at: self.edited_at,
            deleted_at: self.deleted_at,
            removed_by_moderator: self.removed_by_moderator,
        }
    }
}

/// Selects [`MessageRow`]s, followed by a `where` clause, as a literal for `concat!`. `msg` is
/// the message and `a` its author; `q` the message it quotes (in the same conversation) and `qa`
/// its author. A deleted message's body, edit time and quote are never read out: it's a
/// tombstone. Nor is a deleted quote's text; a live one's comes as its first 2,001 characters, one
/// more than an excerpt uses (see [`crate::notifications::excerpt`]).
macro_rules! select_messages {
    () => {
        "select msg.id, msg.conversation_id, msg.seq, \
                case when msg.deleted_at is null then msg.body else '' end as body, \
                msg.created_at, case when msg.deleted_at is null then msg.edited_at end as edited_at, \
                msg.author_id, \
                a.display_name as author_display_name, a.job_title as author_job_title, \
                a.department as author_department, a.photo_media_id as author_photo, msg.deleted_at, msg.removed_by_moderator, \
                q.id as reply_to_id, q.seq as quote_seq, q.deleted_at is not null as quote_deleted, \
                q.author_id as quote_author_id, qa.display_name as quote_author_display_name, \
                qa.job_title as quote_author_job_title, qa.department as quote_author_department, \
                qa.photo_media_id as quote_author_photo, \
                case when q.deleted_at is null then left(q.body, 2001) end as quote_body_start, \
                case when q.deleted_at is null then (select count(*) from chat_message_attachments x \
                    where x.message_id = q.id) end as quote_attachment_count \
         from chat_messages msg join users a on a.id = msg.author_id \
         left join chat_messages q on q.id = msg.reply_to_id and msg.deleted_at is null \
             and q.conversation_id = msg.conversation_id \
         left join users qa on qa.id = q.author_id "
    };
}

/// Who messages are read for: their own reaction, and the history quotes are shown against.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Reader {
    pub user: Uuid,
    /// They see messages numbered above this.
    pub history_from: i64,
}

impl Reader {
    /// The caller, a member.
    pub(crate) fn member(user: Uuid, member: &Membership) -> Self {
        Self {
            user,
            history_from: member.history_from,
        }
    }

    /// Nobody in particular, who sees every quote: what realtime events carry, nobody's own
    /// reaction included (the nil ID never reacts). Delivery narrows quotes per recipient.
    fn everyone() -> Self {
        Self {
            user: Uuid::nil(),
            history_from: 0,
        }
    }
}

/// A message read for delivery: as everyone whose history includes its quote sees it, with what
/// delivery needs to decide who gets which version.
#[derive(Debug, Clone)]
pub(crate) struct Delivered {
    pub seq: i64,
    /// The quoted message's number, for a reply whose quote is still there: recipients whose
    /// history doesn't include it get the quote as `unavailable`.
    pub quote_seq: Option<i64>,
    /// Its plain-text excerpt, as quotes and the list's preview show it; `None` when it has no
    /// text or is deleted.
    pub excerpt: Option<String>,
    pub message: ConversationMessage,
}

impl Delivered {
    /// The message as a recipient whose history starts after `history_from` gets it.
    pub(crate) fn for_recipient(
        &self,
        history_from: i64,
    ) -> std::borrow::Cow<'_, ConversationMessage> {
        match self.quote_seq {
            Some(seq) if !policy::see_message(history_from, seq) => {
                let mut message = self.message.clone();
                message.reply_to = Some(ConversationMessageQuote::unavailable());
                std::borrow::Cow::Owned(message)
            }
            _ => std::borrow::Cow::Borrowed(&self.message),
        }
    }
}

/// `rows` as messages for `reader`, with their attachments and reactions, loaded in one query
/// each for all of them (none for tombstones): three queries for a page, however long.
async fn present(
    conn: &mut PgConnection,
    rows: Vec<MessageRow>,
    reader: Reader,
) -> Result<Vec<(i64, Option<i64>, ConversationMessage)>, ApiError> {
    let live: Vec<Uuid> = rows
        .iter()
        .filter(|row| row.deleted_at.is_none())
        .map(|row| row.id)
        .collect();
    let mut attachments = attach::of_messages(&mut *conn, &live).await?;
    let mut reactions = reactions::for_messages(&mut *conn, &live, reader.user).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let attached = attachments.remove(&row.id).unwrap_or_default();
            let reacted = reactions.remove(&row.id).unwrap_or_default();
            let quote_seq = row.quote_seq.filter(|_| row.deleted_at.is_none());
            (
                row.seq,
                quote_seq,
                row.into_message(reader.history_from, attached, reacted),
            )
        })
        .collect())
}

/// The messages `ids`, with their numbers, attachments and reactions (nobody's own), in four
/// queries however many: what the realtime stream delivers with `message.created` and reads for
/// the other message events. Messages since deleted come as their tombstones.
pub(crate) async fn for_delivery(
    conn: &mut PgConnection,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Delivered>, ApiError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<MessageRow> =
        sqlx::query_as(concat!(select_messages!(), "where msg.id = any($1)"))
            .bind(ids)
            .fetch_all(&mut *conn)
            .await?;
    Ok(present(&mut *conn, rows, Reader::everyone())
        .await?
        .into_iter()
        .map(|(seq, quote_seq, message)| {
            let excerpt = if message.deleted_at.is_none() {
                notifications::excerpt(&message.body)
            } else {
                None
            };
            (
                message.id,
                Delivered {
                    seq,
                    quote_seq,
                    excerpt,
                    message,
                },
            )
        })
        .collect())
}

/// The number of message `id` in `member`'s conversation, if it's one they can see.
async fn visible_seq<'e>(
    db: impl PgExecutor<'e>,
    member: &Membership,
    id: Uuid,
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar(
        "select seq from chat_messages where id = $1 and conversation_id = $2 and seq > $3",
    )
    .bind(id)
    .bind(member.conversation)
    .bind(member.history_from)
    .fetch_optional(db)
    .await
}

/// [`posts::check_markdown`] for a message, on a blocking thread, since parsing Markdown is CPU
/// work; with `may_be_empty` (a message with attachments), an empty body is fine too. Handlers
/// call it before taking any locks and report its verdict after the permission checks, so
/// outsiders still get their 404 first.
pub(super) async fn check_body_in_background(
    raw: String,
    may_be_empty: bool,
) -> Result<Result<(String, Extracted), ApiError>, ApiError> {
    tokio::task::spawn_blocking(move || {
        if may_be_empty && posts::normalise_body(&raw).is_empty() {
            return Ok((String::new(), content::extract("")));
        }
        posts::check_markdown(&raw, MAX_BODY, "message")
    })
    .await
    .map_err(|error| ApiError::Internal(anyhow::Error::new(error)))
}

/// What a person already sent to a conversation with an `Idempotency-Key`. Keys are per
/// conversation: one used elsewhere says nothing here, so a key never tells anyone whether a
/// conversation they left still exists.
enum Earlier {
    Nothing,
    /// The same message: the same body (once line endings and the surrounding whitespace are
    /// normalised; not compared once it's been edited, since the original isn't kept), the same
    /// quoted message, and the same attachments, in the same order, with the same descriptions
    /// (once trimmed).
    Same(Box<ConversationMessage>),
    /// A different message: the key was reused by mistake.
    Different,
}

/// What a send with an `Idempotency-Key` asks for, as a retry is compared with what was sent.
struct Sending<'a> {
    body: &'a str,
    /// The uploads and their trimmed descriptions, in order.
    attachments: &'a [(Uuid, String)],
    reply_to: Option<Uuid>,
}

/// What `reader` sent to `member`'s conversation with `key`, compared with `sending`.
async fn sent_with(
    conn: &mut PgConnection,
    reader: Reader,
    member: &Membership,
    key: &str,
    sending: &Sending<'_>,
) -> Result<Earlier, ApiError> {
    let earlier: Option<MessageRow> = sqlx::query_as(concat!(
        select_messages!(),
        "where msg.conversation_id = $3 and msg.author_id = $1 and msg.idempotency_key = $2"
    ))
    .bind(reader.user)
    .bind(key)
    .bind(member.conversation)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = earlier else {
        return Ok(Earlier::Nothing);
    };
    // Deleted since: it can't be compared, and sending again would bring back what its author
    // deleted or a moderator removed, so the retry gets the tombstone.
    if row.deleted_at.is_none()
        && ((row.edited_at.is_none() && row.body != posts::normalise_body(sending.body))
            || row.reply_to_id != sending.reply_to
            || attach::listed_on_message(&mut *conn, row.id).await? != sending.attachments)
    {
        return Ok(Earlier::Different);
    }
    let mut messages = present(&mut *conn, vec![row], reader).await?;
    Ok(Earlier::Same(Box::new(messages.remove(0).2)))
}

fn reused_key() -> ApiError {
    ApiError::invalid(
        "Idempotency-Key",
        "This key was already used for a different message. Use a new key for each message.",
    )
}

/// A conversation's messages
///
/// The messages of one of the caller's conversations that they can see (those sent since they
/// joined, or since where the history shared with them starts): the newest page first, oldest
/// first within each page. `olderCursor` loads the page before.
#[utoipa::path(
    get,
    path = "/v1/conversations/{id}/messages",
    tag = "chat",
    operation_id = "listConversationMessages",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The conversation's ID."), MessagesQuery),
    responses(
        (status = 200, description = "A page of messages.", body = ConversationMessagesPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `before`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<MessagesQuery>,
) -> Result<Json<ConversationMessagesPage>, ApiError> {
    let member = membership(&auth.db, &id, auth.user.id).await?;
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let invalid_cursor = || ApiError::invalid("before", "This cursor isn't valid for this list.");
    let before =
        match MessageCursor::decode(query.before.as_deref()).map_err(|_| invalid_cursor())? {
            None => None,
            Some(cursor) => Some(
                visible_seq(&auth.db, &member, cursor.message)
                    .await?
                    .ok_or_else(invalid_cursor)?,
            ),
        };
    // The membership is checked again in the same statement, so a page read as the caller is
    // removed holds nothing sent after.
    let rows: Vec<MessageRow> = sqlx::query_as(concat!(
        select_messages!(),
        "join conversation_members m on m.conversation_id = msg.conversation_id and m.user_id = $2 \
         where msg.conversation_id = $1 and ",
        crate::policy::sql_sees_message!(),
        " and ($3::int8 is null or msg.seq < $3) \
         order by msg.seq desc limit $4"
    ))
    .bind(member.conversation)
    .bind(auth.user.id)
    .bind(before)
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (mut rows, older_cursor) = page::split(rows, limit, |oldest: &MessageRow| MessageCursor {
        message: oldest.id,
    });
    rows.reverse();
    let mut conn = auth.db.acquire().await?;
    let reader = Reader::member(auth.user.id, &member);
    Ok(Json(ConversationMessagesPage {
        items: present(&mut conn, rows, reader)
            .await?
            .into_iter()
            .map(|(_, _, message)| message)
            .collect(),
        older_cursor,
    }))
}

/// Send a message
///
/// Sends a message to one of the caller's conversations, and marks the conversation read up to
/// it. Its members get `message.created`, with the message. Not to a one-to-one with someone
/// whose account is deactivated (`forbidden`). A message can carry up to 10 images and files:
/// upload each with `POST /uploads`, then list them in `attachments`; with attachments the body
/// may be empty. They're the members' whose history includes the message, and can't be changed
/// afterwards. With `replyToId` it quotes an earlier message of the conversation, as each reader
/// may see it (`replyTo`). With an `Idempotency-Key`, repeating the request (same conversation,
/// same body, same `replyToId`, same attachments in the same order with the same descriptions)
/// returns the message already sent with `200` instead of sending it again (a message deleted
/// since comes back as its tombstone, and one edited since as it is now, its body no longer
/// compared); reusing the key in the same conversation for a different message is
/// `validation_failed` on `Idempotency-Key`. Keys are per conversation. 60 messages a minute per
/// person.
#[utoipa::path(
    post,
    path = "/v1/conversations/{id}/messages",
    tag = "chat",
    operation_id = "sendMessage",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("Idempotency-Key" = Option<String>, Header, description = "1 to 64 visible ASCII characters, unique per message in the conversation: repeating it returns the message it sent."),
    ),
    request_body = SendMessageRequest,
    responses(
        (status = 201, description = "Sent.", body = ConversationMessage),
        (status = 200, description = "Already sent with this `Idempotency-Key`: that message.", body = ConversationMessage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a one-to-one with someone whose account is deactivated.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the body (empty without attachments); `attachments` (more than 10), `attachments[n].id` (listed twice, or not an unattached upload of the caller's), `attachments[n].altText` (on a file, not one line, or over 1,000 characters); `replyToId` (not a message of this conversation in the caller's history, or deleted); or an `Idempotency-Key` that's malformed or was used for a different message.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn send(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    headers: HeaderMap,
    ApiJson(request): ApiJson<SendMessageRequest>,
) -> Result<Response, ApiError> {
    let inputs = request.attachments.unwrap_or_default();
    // What a retry with the same key is compared with: the uploads and their descriptions, as
    // they'd be stored.
    let listed: Vec<(Uuid, String)> = inputs
        .iter()
        .map(|input| {
            let alt_text = input.alt_text.as_deref().unwrap_or_default().trim();
            (input.id, alt_text.to_owned())
        })
        .collect();
    let sending = Sending {
        body: &request.body,
        attachments: &listed,
        reply_to: request.reply_to_id,
    };
    let wanted = attach::check_list(&inputs, false);
    let checked = check_body_in_background(request.body.clone(), !inputs.is_empty()).await?;
    let key = posts::idempotency_key(&headers);
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    let reader = Reader::member(auth.user.id, &member);
    let earlier = match &key {
        Ok(Some(key)) => sent_with(&mut tx, reader, &member, key, &sending).await?,
        _ => Earlier::Nothing,
    };
    if let Earlier::Same(message) = earlier {
        return Ok((StatusCode::OK, Json(message)).into_response());
    }
    policy::send_message(member.kind, Some(member.role), member.others_active)?;
    let key = key?;
    if matches!(earlier, Earlier::Different) {
        return Err(reused_key());
    }
    let reply_to = match request.reply_to_id {
        None => Ok(None),
        Some(quoted) => quotable(&mut tx, &member, quoted).await?.map(Some),
    };
    // What's wrong with the body, the attachments and the quote, in one answer.
    let ((body, extracted), wanted, reply_to) = match (checked, wanted, reply_to) {
        (Ok(checked), Ok(wanted), Ok(reply_to)) => (checked, wanted, reply_to),
        (checked, wanted, reply_to) => {
            return Err(posts::one_answer(
                [checked.err(), wanted.err(), reply_to.err()]
                    .into_iter()
                    .flatten(),
            ));
        }
    };
    state
        .rate_limiter()
        .check(&[(Limit::ChatMessage, rate_limit::user_key(auth.user.id))])?;
    // The uploads, locked in ID order after the conversation (so two sends can't both take one),
    // must be the sender's and free.
    attach::check_uploads(&mut tx, auth.user.id, None, &wanted).await?;
    let seq: i64 = sqlx::query_scalar(
        "update conversations set last_seq = last_seq + 1 where id = $1 returning last_seq",
    )
    .bind(member.conversation)
    .fetch_one(&mut *tx)
    .await?;
    let inserted: Option<Uuid> = sqlx::query_scalar(
        "insert into chat_messages \
             (id, conversation_id, seq, author_id, body, idempotency_key, reply_to_id) \
         values ($1, $2, $3, $4, $5, $6, $7) \
         on conflict (conversation_id, author_id, idempotency_key) do nothing \
         returning id",
    )
    .bind(Uuid::now_v7())
    .bind(member.conversation)
    .bind(seq)
    .bind(auth.user.id)
    .bind(&body)
    .bind(key.as_deref())
    .bind(reply_to)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(message_id) = inserted else {
        // A request with the same key got there first: nothing of this one is kept.
        drop(tx);
        let key = key.as_deref().unwrap_or_default();
        let mut conn = auth.db.acquire().await?;
        let sending = Sending {
            body: &body,
            ..sending
        };
        let earlier = sent_with(&mut conn, reader, &member, key, &sending).await?;
        return match earlier {
            Earlier::Same(message) => Ok((StatusCode::OK, Json(message)).into_response()),
            Earlier::Different => Err(reused_key()),
            Earlier::Nothing => Err(anyhow::anyhow!("the message with this key vanished").into()),
        };
    };
    attach::attach_to_message(&mut tx, message_id, &wanted).await?;
    // A one-to-one starts with its first message: until then its times read as now, so that's
    // when it was started, and when both people joined.
    if seq == 1 && member.kind == ConversationKind::Direct {
        sqlx::query("update conversations set created_at = now() where id = $1")
            .bind(member.conversation)
            .execute(&mut *tx)
            .await?;
        sqlx::query("update conversation_members set joined_at = now() where conversation_id = $1")
            .bind(member.conversation)
            .execute(&mut *tx)
            .await?;
    }
    // Sending a message means having read what came before it, and it's the sender's newest.
    let (read_before, shares): (i64, bool) = sqlx::query_as(
        "update conversation_members m set last_read_seq = $3, last_sent_seq = $3 from users u \
         where m.conversation_id = $1 and m.user_id = $2 and u.id = m.user_id \
         returning old.last_read_seq, u.share_read_receipts",
    )
    .bind(member.conversation)
    .bind(auth.user.id)
    .bind(seq)
    .fetch_one(&mut *tx)
    .await?;
    receipts::record_mentions(
        &mut tx,
        member.conversation,
        (message_id, seq),
        auth.user.id,
        &extracted.mentions,
    )
    .await?;
    receipts::marker_moved(
        &mut tx,
        member.conversation,
        auth.user.id,
        (read_before, seq),
        shares,
        false,
    )
    .await?;
    realtime::emit(
        &mut tx,
        [(
            Scope::Conversation(member.conversation),
            Change::MessageCreated { message_id },
        )],
    )
    .await?;
    let message = load(&mut tx, message_id, reader).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok((StatusCode::CREATED, Json(message)).into_response())
}

/// Message `quoted`, checked as the one a reply of `member`'s quotes: in their conversation and
/// history, and not deleted ([`policy::reply_to`]); otherwise `validation_failed` on `replyToId`.
/// Deleted later, the quote says so.
async fn quotable(
    conn: &mut PgConnection,
    member: &Membership,
    quoted: Uuid,
) -> Result<Result<Uuid, ApiError>, ApiError> {
    let found: Option<(i64, bool)> = sqlx::query_as(
        "select seq, deleted_at is not null from chat_messages \
         where id = $1 and conversation_id = $2",
    )
    .bind(quoted)
    .bind(member.conversation)
    .fetch_optional(&mut *conn)
    .await?;
    let (sees, deleted) = match found {
        Some((seq, deleted)) => (policy::see_message(member.history_from, seq), deleted),
        None => (false, false),
    };
    Ok(policy::reply_to(sees, deleted)
        .map(|()| quoted)
        .map_err(|why| ApiError::invalid("replyToId", why)))
}

/// Removes message `id` of `conversation` for everyone, as the moderator `by` (Eltanin): it stays
/// in its place as a tombstone (its body kept but never served), and the members whose history
/// includes it hear `message.deleted`. A message already deleted stays as it is, and nobody hears
/// anything. Call it holding the message's row.
pub(crate) async fn remove_by_moderator(
    conn: &mut PgConnection,
    id: Uuid,
    conversation: Uuid,
    by: Uuid,
) -> Result<(), sqlx::Error> {
    let removed: Option<(i64, OffsetDateTime, Uuid)> = sqlx::query_as(
        "update chat_messages \
         set deleted_at = now(), deleted_by = $2, removed_by_moderator = true \
         where id = $1 and deleted_at is null \
         returning seq, deleted_at, author_id",
    )
    .bind(id)
    .bind(by)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((seq, deleted_at, author)) = removed else {
        return Ok(());
    };
    receipts::forget_message(conn, conversation, (id, seq), author).await?;
    realtime::emit(
        conn,
        [(
            Scope::Conversation(conversation),
            Change::MessageDeleted {
                message_id: id,
                seq,
                deleted_at,
                removed_by_moderator: true,
            },
        )],
    )
    .await
}

/// Message `id`, as it is now, as `reader` sees it.
pub(super) async fn load(
    conn: &mut PgConnection,
    id: Uuid,
    reader: Reader,
) -> Result<ConversationMessage, ApiError> {
    let row: MessageRow = sqlx::query_as(concat!(select_messages!(), "where msg.id = $1"))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a message vanished"))?;
    let mut messages = present(conn, vec![row], reader).await?;
    Ok(messages.remove(0).2)
}

/// Mark a conversation read
///
/// Moves the caller's "last read" marker in one of their conversations up to the newest message,
/// or up to `upTo`, and answers with their unread counts. The marker never moves back, so marking
/// an older message read changes nothing. When it moves, the caller's devices get
/// `conversation.read`, and, if the caller shares read receipts, the people whose newest message
/// it passed get `receipt.changed`. 300 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/conversations/{id}/read",
    tag = "chat",
    operation_id = "markConversationRead",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The conversation's ID.")),
    request_body = MarkConversationReadRequest,
    responses(
        (status = 200, description = "Marked read: the caller's unread counts now.", body = UnreadCounts),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `upTo` isn't a message of this conversation the caller can see.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn mark_read(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<MarkConversationReadRequest>,
) -> Result<Json<UnreadCounts>, ApiError> {
    let member = membership(&auth.db, &id, auth.user.id).await?;
    let up_to = match request.up_to {
        None => member.last_seq,
        Some(message) => visible_seq(&auth.db, &member, message)
            .await?
            .ok_or_else(|| ApiError::invalid("upTo", "Choose a message of this conversation."))?,
    };
    state
        .rate_limiter()
        .check(&[(Limit::ChatRead, rate_limit::user_key(auth.user.id))])?;
    // Only the reader's membership row is locked: no conversation lock, as before.
    let mut tx = auth.db.begin().await?;
    let moved: Option<(i64, i64, bool)> = sqlx::query_as(
        "update conversation_members m set last_read_seq = greatest(m.last_read_seq, $3) \
         from users u \
         where m.conversation_id = $1 and m.user_id = $2 and u.id = m.user_id \
         returning old.last_read_seq, new.last_read_seq, u.share_read_receipts",
    )
    .bind(member.conversation)
    .bind(auth.user.id)
    .bind(up_to)
    .fetch_optional(&mut *tx)
    .await?;
    let told = match moved {
        Some((old, new, shares)) if new > old => {
            receipts::marker_moved(
                &mut tx,
                member.conversation,
                auth.user.id,
                (old, new),
                shares,
                true,
            )
            .await?;
            true
        }
        _ => false,
    };
    tx.commit().await?;
    if told {
        state.realtime().wake();
    }
    Ok(Json(
        notifications::unread_counts(&auth.db, auth.user.id).await?,
    ))
}
