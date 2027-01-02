//! What members do to a message once it's sent (Bellatrix): react to it, see who reacted, and, as
//! its author, edit it (for 24 hours) or delete it (at any time). See
//! `docs/plans/2027-01-01-bellatrix-chat-extras.md`, "Reactions" to "Deleting".
//!
//! - **Who:** the rules are in [`crate::policy`] ([`policy::read_message`] and the rules after
//!   it): a message outside the caller's history doesn't exist for them (`not_found`, as for
//!   non-members), and only its author edits or deletes it.
//! - **Locks:** editing and deleting take the conversation's row and the caller's membership
//!   first ([`lock`]), as sends do, then the message. Reacting holds the caller's membership and
//!   the message `for share`, and no conversation row, so reactions don't queue behind sends or
//!   each other, while deleting the message, or removing the reactor, waits for them.
//! - **Deleting erases:** the body, the quote and the edit time go, with the message's reactions
//!   and attachments (whose files the clean-up purges within the hour), leaving a tombstone in its
//!   place. Nothing is kept: no role reads chats, so nobody could read it.
//! - **Events:** `message.updated` and `message.deleted` to the conversation;
//!   `message.reactions.changed` to the conversation and `message.own_reaction.changed` to the
//!   reactor's own devices. Nobody is notified, and nothing is audited.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::Deserialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use super::messages::{self, Reader, check_body_in_background, load};
use super::{ConversationMessage, Membership, lock, membership, receipts, share_lock};
use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::engagement::{ReactionSummary, ReactionType};
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::policy::{self, MessageFacts};
use crate::posts;
use crate::reactions::{self, On, ReactorsPage, ReactorsQuery, SetReactionRequest};
use crate::realtime::{self, Change, Scope};

/// Edit a message's body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditMessageRequest {
    /// Beacon Markdown, under the rules of sending: 1 to 4,000 characters after trimming, or 0 to
    /// 4,000 when the message has attachments.
    #[schema(example = "Lunch at 13:00 instead?")]
    pub body: String,
}

/// How an action holds the message it's about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Hold {
    /// Editing and deleting: until the transaction ends, after the conversation's lock.
    Update,
    /// Reacting: until the transaction ends, so it can't be deleted meanwhile.
    Share,
    /// Reading: nothing held.
    Read,
}

/// A message an action is about, as it is now.
#[derive(Debug, sqlx::FromRow)]
struct TargetRow {
    id: Uuid,
    seq: i64,
    author_id: Uuid,
    created_at: OffsetDateTime,
    now: OffsetDateTime,
    deleted: bool,
    removed_by_moderator: bool,
    body: String,
    attachment_count: i64,
}

/// A message an action is about, with what the rules need to know about it.
pub(super) struct Target {
    pub id: Uuid,
    /// Its number in the conversation (0 for one the caller doesn't see).
    pub seq: i64,
    pub facts: MessageFacts,
    /// A moderator removed it (Eltanin): deleted, with its content kept until its author
    /// deletes it too.
    removed_by_moderator: bool,
    /// Its body as stored (a moderator's removal keeps it, never served).
    body: String,
    attachment_count: i64,
}

/// Message `message` (from a path) of `member`'s conversation, as `user` sees it, held as `hold`
/// says. A path that isn't a message ID, or names a message of another conversation, comes back
/// as one the caller doesn't see, so the rules answer `not_found` for it as for any outside their
/// history.
pub(super) async fn target(
    conn: &mut PgConnection,
    member: &Membership,
    message: &str,
    user: Uuid,
    hold: Hold,
) -> Result<Target, ApiError> {
    let unseen = || Target {
        id: Uuid::nil(),
        seq: 0,
        facts: MessageFacts {
            sees: false,
            is_author: false,
            deleted: false,
            age: time::Duration::ZERO,
        },
        removed_by_moderator: false,
        body: String::new(),
        attachment_count: 0,
    };
    let Ok(id) = message.parse::<Uuid>() else {
        return Ok(unseen());
    };
    macro_rules! select_target {
        ($hold:literal) => {
            concat!(
                "select m.id, m.seq, m.author_id, m.created_at, now() as now, \
                        m.deleted_at is not null as deleted, m.removed_by_moderator, m.body, \
                        (select count(*) from chat_message_attachments x \
                         where x.message_id = m.id) as attachment_count \
                 from chat_messages m where m.id = $1 and m.conversation_id = $2 ",
                $hold
            )
        };
    }
    let sql = match hold {
        Hold::Update => select_target!("for update"),
        Hold::Share => select_target!("for share"),
        Hold::Read => select_target!(""),
    };
    let row: Option<TargetRow> = sqlx::query_as(sql)
        .bind(id)
        .bind(member.conversation)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(row) = row else {
        return Ok(unseen());
    };
    Ok(Target {
        id: row.id,
        seq: row.seq,
        facts: MessageFacts {
            sees: policy::see_message(member.history_from, row.seq),
            is_author: row.author_id == user,
            deleted: row.deleted,
            age: row.now - row.created_at,
        },
        removed_by_moderator: row.removed_by_moderator,
        body: row.body,
        attachment_count: row.attachment_count,
    })
}

/// Edit a message
///
/// Changes the body of one of the caller's own messages, for 24 hours after it was sent, while
/// they could send to the conversation. The body follows the rules of sending (it may be empty
/// when the message has attachments, which can't be changed). `editedAt` is set and the earlier
/// text isn't kept; the same body again changes nothing. The members whose history includes the
/// message get `message.updated`. An edit doesn't move the conversation in the list, count as
/// unread, or notify anyone mentioned. Edits and deletions share the limit on editing: 30 a minute
/// per person.
#[utoipa::path(
    patch,
    path = "/v1/conversations/{id}/messages/{messageId}",
    tag = "chat",
    operation_id = "editMessage",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
    ),
    request_body = EditMessageRequest,
    responses(
        (status = 200, description = "The message, as it is now.", body = ConversationMessage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: someone else's message, a deleted one, one sent more than 24 hours ago, or a one-to-one with someone whose account is deactivated.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the body (empty without attachments, or the Markdown rules).", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn edit(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
    ApiJson(request): ApiJson<EditMessageRequest>,
) -> Result<Json<ConversationMessage>, ApiError> {
    // Markdown is checked before any lock. An empty body waits for the message: it's fine when
    // the message has attachments.
    let empty = posts::normalise_body(&request.body).is_empty();
    let checked = if empty {
        None
    } else {
        Some(check_body_in_background(request.body, false).await?)
    };
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    let target = target(&mut tx, &member, &message_id, auth.user.id, Hold::Update).await?;
    policy::edit_message(
        member.kind,
        Some(member.role),
        member.others_active,
        target.facts,
    )?;
    let (body, mentioned) = match checked {
        Some(checked) => {
            let (body, extracted) = checked?;
            (body, extracted.mentions)
        }
        None if target.attachment_count > 0 => (String::new(), Vec::new()),
        None => (
            posts::check_markdown("", messages::MAX_BODY, "message")?.0,
            Vec::new(),
        ),
    };
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    let changed = body != target.body;
    if changed {
        sqlx::query("update chat_messages set body = $2, edited_at = now() where id = $1")
            .bind(target.id)
            .bind(&body)
            .execute(&mut *tx)
            .await?;
        receipts::replace_mentions(
            &mut tx,
            member.conversation,
            (target.id, target.seq),
            auth.user.id,
            &mentioned,
        )
        .await?;
        realtime::emit(
            &mut tx,
            [(
                Scope::Conversation(member.conversation),
                Change::MessageUpdated {
                    message_id: target.id,
                },
            )],
        )
        .await?;
    }
    let message = load(&mut tx, target.id, Reader::member(auth.user.id, &member)).await?;
    tx.commit().await?;
    if changed {
        state.realtime().wake();
    }
    Ok(Json(message))
}

/// Delete a message
///
/// Deletes one of the caller's own messages for everyone, at any time while they can see it.
/// Its text, quote, reactions and attachments are erased (the attachments stop loading at once,
/// and their files are purged within the hour), and it stays in its place as a tombstone: its
/// author and time, shown as "This message was deleted". One a moderator removed is erased the
/// same way and stays "Removed by a moderator" (moderators keep the snapshots reports took).
/// Nobody else can delete it: not a group's admins, nor any organisation role. Deleting it again
/// changes nothing. The members whose history includes it get `message.deleted`, unless a
/// moderator removed it: they already see it removed. Edits and deletions share the limit on
/// editing: 30 a minute per person.
#[utoipa::path(
    delete,
    path = "/v1/conversations/{id}/messages/{messageId}",
    tag = "chat",
    operation_id = "deleteMessage",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
    ),
    responses(
        (status = 204, description = "Deleted (or already deleted)."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: someone else's message.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    let target = target(&mut tx, &member, &message_id, auth.user.id, Hold::Update).await?;
    policy::delete_message(Some(member.role), target.facts)?;
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    // Already erased by its author: nothing to do. A moderator's removal kept the content
    // (unseen): the author's deletion erases it now, and it stays "Removed by a moderator".
    if target.facts.deleted && !target.removed_by_moderator {
        return Ok(StatusCode::NO_CONTENT);
    }
    erase(
        &mut tx,
        member.conversation,
        target.id,
        auth.user.id,
        target.removed_by_moderator,
    )
    .await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes message `id` of `conversation` as its author `by`, who holds it: its body, quote and
/// edit time are erased, its reactions and attachment rows deleted (a trigger marks the media for
/// the clean-up to purge), and the members whose history includes it hear `message.deleted`.
/// One a moderator already `removed` is erased the same way but stays the moderator's removal
/// (its time and remover kept), and nobody hears anything: it was a tombstone already.
async fn erase(
    conn: &mut PgConnection,
    conversation: Uuid,
    id: Uuid,
    by: Uuid,
    removed: bool,
) -> Result<(), sqlx::Error> {
    let (seq, deleted_at): (i64, OffsetDateTime) = sqlx::query_as(
        "update chat_messages \
         set body = '', reply_to_id = null, edited_at = null, \
             deleted_at = coalesce(deleted_at, now()), deleted_by = coalesce(deleted_by, $2) \
         where id = $1 \
         returning seq, deleted_at",
    )
    .bind(id)
    .bind(by)
    .fetch_one(&mut *conn)
    .await?;
    sqlx::query("delete from chat_reactions where message_id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from chat_message_attachments where message_id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    if removed {
        // A moderator's removal already forgot what it counted for.
        return Ok(());
    }
    receipts::forget_message(conn, conversation, (id, seq), by).await?;
    realtime::emit(
        conn,
        [(
            Scope::Conversation(conversation),
            Change::MessageDeleted {
                message_id: id,
                seq,
                deleted_at,
                removed_by_moderator: false,
            },
        )],
    )
    .await
}

/// React to a message
///
/// Sets the caller's reaction to a message in their history, replacing any other they had on
/// it. For members who could send to the conversation (not in a one-to-one with someone whose
/// account is deactivated), and not on a deleted message. Its members get
/// `message.reactions.changed`, and the caller's other devices `message.own_reaction.changed`.
/// Nobody is notified. Reactions share one limit with posts' reactions and votes: 120 a minute
/// per person.
#[utoipa::path(
    put,
    path = "/v1/conversations/{id}/messages/{messageId}/reaction",
    tag = "chat",
    operation_id = "setMessageReaction",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
    ),
    request_body = SetReactionRequest,
    responses(
        (status = 200, description = "The message's reactions now.", body = ReactionSummary),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a deleted message, or a one-to-one with someone whose account is deactivated.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `type`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set_reaction(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
    ApiJson(request): ApiJson<SetReactionRequest>,
) -> Result<Json<ReactionSummary>, ApiError> {
    react(&state, &auth, &id, &message_id, Some(request.kind)).await
}

/// Take back a reaction to a message
///
/// Removes the caller's reaction to a message, if they have one. For whoever may react to it.
#[utoipa::path(
    delete,
    path = "/v1/conversations/{id}/messages/{messageId}/reaction",
    tag = "chat",
    operation_id = "deleteMessageReaction",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
    ),
    responses(
        (status = 200, description = "The message's reactions now.", body = ReactionSummary),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a deleted message, or a one-to-one with someone whose account is deactivated.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove_reaction(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
) -> Result<Json<ReactionSummary>, ApiError> {
    react(&state, &auth, &id, &message_id, None).await
}

/// Sets (`Some`) or takes back (`None`) the caller's reaction to a message.
async fn react(
    state: &AppState,
    auth: &AuthSession,
    id: &str,
    message_id: &str,
    reaction: Option<ReactionType>,
) -> Result<Json<ReactionSummary>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let member = share_lock(&mut tx, id, auth.user.id).await?;
    let target = target(&mut tx, &member, message_id, auth.user.id, Hold::Share).await?;
    policy::react_to_message(
        member.kind,
        Some(member.role),
        member.others_active,
        target.facts,
    )?;
    state
        .rate_limiter()
        .check(&[(Limit::React, rate_limit::user_key(auth.user.id))])?;
    let changed = reactions::write(&mut tx, On::Message, target.id, auth.user.id, reaction).await?;
    if changed {
        realtime::emit(
            &mut tx,
            [
                (
                    Scope::Conversation(member.conversation),
                    Change::MessageReactionsChanged {
                        message_id: target.id,
                    },
                ),
                (
                    Scope::Person(auth.user.id),
                    Change::MessageOwnReactionChanged {
                        conversation_id: member.conversation,
                        message_id: target.id,
                    },
                ),
            ],
        )
        .await?;
    }
    let summary = reactions::for_messages(&mut *tx, &[target.id], auth.user.id)
        .await?
        .remove(&target.id)
        .unwrap_or_default();
    tx.commit().await?;
    if changed {
        state.realtime().wake();
    }
    Ok(Json(summary))
}

/// Who reacted to a message
///
/// Everyone who reacted to a message in the caller's history, newest first, optionally only
/// those who reacted with `type`; none once it's deleted. People who have left the conversation,
/// or been deactivated, are still listed.
#[utoipa::path(
    get,
    path = "/v1/conversations/{id}/messages/{messageId}/reactions",
    tag = "chat",
    operation_id = "listMessageReactions",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
        ReactorsQuery,
    ),
    responses(
        (status = 200, description = "A page of who reacted.", body = ReactorsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `type`, `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list_reactions(
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
    ApiQuery(query): ApiQuery<ReactorsQuery>,
) -> Result<Json<ReactorsPage>, ApiError> {
    let mut conn = auth.db.acquire().await?;
    let member = membership(&mut *conn, &id, auth.user.id).await?;
    let target = target(&mut conn, &member, &message_id, auth.user.id, Hold::Read).await?;
    policy::read_message(Some(member.role), target.facts.sees)?;
    // A tombstone shows no reactions: an author's deletion erased them, and a moderator's
    // removal keeps them unseen.
    if target.facts.deleted {
        return Ok(Json(reactions::nobody(&query)?));
    }
    Ok(Json(
        reactions::reactors(&mut *conn, On::Message, target.id, &query).await?,
    ))
}
