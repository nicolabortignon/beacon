//! Chat (Arcturus): one-to-one and group conversations, messages in Beacon Markdown over the
//! realtime stream, and each member's "last read" marker. See
//! `docs/plans/2027-01-01-arcturus-chat-server.md`.
//!
//! - **Members only.** Every endpoint answers `not_found` to anyone who isn't a member, whatever
//!   their organisation role, so nobody learns that a conversation exists
//!   ([`crate::policy::read_conversation`]). Members see the messages numbered above their
//!   `history_from`: those sent since they joined, or further back when whoever added them shared
//!   the chat's history (as far back as that person could read).
//! - **Order.** Every write locks its conversation's row first ([`lock`]), so messages are
//!   numbered in commit order with no gaps, and membership changes queue with sends.
//! - **Events.** Writes add their realtime events in their own transactions: `message.created`
//!   and `conversation.updated` are about the conversation, delivered to whoever is a member when
//!   they're delivered; `conversation.membership.changed` goes to the person it's about.
//! - **Not audited, and nobody is notified:** the plan says why.

pub mod actions;
pub mod members;
pub mod messages;
pub mod receipts;

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::engagement::ReactionSummary;
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::media::Attachment;
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy;
use crate::realtime::{self, Change, Scope};
use crate::users::UserSummary;
use crate::validate;
use receipts::MessageReceipt;

/// Most people in a group conversation, its creator included.
pub const MAX_MEMBERS: usize = 250;
/// Longest group conversation name, in characters, as for group names.
pub const MAX_NAME: usize = 80;
/// Members shown on a conversation, besides the caller.
pub const PREVIEW_MEMBERS: i64 = 5;
/// Unread counts stop here: 100 stands for "99+".
pub const MAX_UNREAD: i64 = crate::notifications::MAX_UNREAD;
/// Most characters of a message read for a conversation's preview: one more than an excerpt
/// can use (see [`crate::notifications::excerpt`]).
const PREVIEW_SOURCE: i32 = 2_001;

/// A one-to-one conversation, or a group one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ConversationKind {
    /// Between exactly two people, one per pair; it has no name, and nobody joins or leaves.
    Direct,
    /// Between 2 and 250 people, with admins who name it and add and remove people.
    Group,
}

impl ConversationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Group => "group",
        }
    }
}

impl TryFrom<String> for ConversationKind {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "direct" => Ok(Self::Direct),
            "group" => Ok(Self::Group),
            _ => Err(format!("unknown conversation kind {value:?}")),
        }
    }
}

/// Someone's role in a conversation. Both people in a one-to-one are members.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChatRole {
    /// Renames the group, adds and removes people and changes their roles.
    Admin,
    Member,
}

impl ChatRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }
}

impl TryFrom<String> for ChatRole {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "admin" => Ok(Self::Admin),
            "member" => Ok(Self::Member),
            _ => Err(format!("unknown chat role {value:?}")),
        }
    }
}

/// What someone in a conversation can read, chosen once, when they're added.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChatHistory {
    /// There since it began: a one-to-one's two people, a group's first members.
    FromStart,
    /// Added later, with the chat's history: as far back as whoever added them could read.
    Shared,
    /// Added later, with the messages sent from then on.
    SinceJoining,
}

impl ChatHistory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FromStart => "from_start",
            Self::Shared => "shared",
            Self::SinceJoining => "since_joining",
        }
    }
}

impl TryFrom<String> for ChatHistory {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "from_start" => Ok(Self::FromStart),
            "shared" => Ok(Self::Shared),
            "since_joining" => Ok(Self::SinceJoining),
            _ => Err(format!("unknown chat history {value:?}")),
        }
    }
}

/// Someone in a conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMember {
    pub user: UserSummary,
    pub role: ChatRole,
    /// When they joined (for a one-to-one, when it was started).
    #[serde(with = "time::serde::rfc3339")]
    pub joined_at: OffsetDateTime,
    /// `false` once their account is deactivated: they receive nothing until it's reactivated.
    pub active: bool,
    /// What they can read: everything (`from_start`), the history shared with them when they
    /// were added (`shared`), or only what was sent after (`since_joining`). Everyone in the
    /// conversation sees it; it never changes.
    pub history: ChatHistory,
    /// Who added them, or `null`: for the first members, for people added before this was
    /// recorded, and once that person's account is deleted.
    #[schema(required = true)]
    pub added_by: Option<UserSummary>,
}

/// How a reply's quote shows to whoever reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum QuoteState {
    /// The quoted message, with its author, an excerpt and how many attachments it has.
    Visible,
    /// The quoted message was deleted (or removed by a moderator): its ID and author, nothing of
    /// what it said.
    Deleted,
    /// The quoted message is from before the reader's history began: nothing about it, not even
    /// its ID.
    Unavailable,
}

/// The message a reply quotes, as the reader may see it, read when the reply is loaded (so it
/// follows edits and deletions). Plain text only: never render Markdown or HTML from it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessageQuote {
    pub state: QuoteState,
    /// The quoted message's ID; `null` when `unavailable`.
    #[schema(required = true)]
    pub id: Option<Uuid>,
    /// Who wrote it; `null` when `unavailable`.
    #[schema(required = true)]
    pub author: Option<UserSummary>,
    /// Its plain text, at most 140 characters (the rules of notification excerpts); `null` unless
    /// `visible` and it has text.
    #[schema(required = true, example = "See you at 3?")]
    pub excerpt: Option<String>,
    /// How many images and files it has; 0 unless `visible`.
    #[schema(minimum = 0, maximum = 10)]
    pub attachment_count: i64,
}

impl ConversationMessageQuote {
    /// A quote of a message from before the reader's history began: nothing about it.
    pub fn unavailable() -> Self {
        Self {
            state: QuoteState::Unavailable,
            id: None,
            author: None,
            excerpt: None,
            attachment_count: 0,
        }
    }
}

/// A message in a conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessage {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub author: UserSummary,
    /// Beacon Markdown source. Parse it with `parseBeaconMarkdown`; never render it as HTML.
    /// Empty once the message is deleted, and may be empty when it has attachments.
    #[schema(
        example = "Lunch at 12:30, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)?"
    )]
    pub body: String,
    /// Its images and files, in display order: `[]` when it has none, and once it's deleted.
    /// Only members whose history includes the message can fetch them, while it isn't deleted.
    pub attachments: Vec<Attachment>,
    /// The message it answers, as the caller may see it, or `null`: not a reply, the quoted
    /// message no longer exists, or this one is deleted.
    #[schema(required = true)]
    pub reply_to: Option<ConversationMessageQuote>,
    /// Its reactions: zeros once it's deleted. `viewerReaction` is the caller's in answers, and
    /// always `null` in realtime events (your own comes in `message.own_reaction.changed`).
    pub reactions: ReactionSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When its author last edited it, or `null`: show "Edited". The earlier text isn't kept.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
    /// When it was deleted, or `null`. A deleted message stays in its place as a tombstone: its
    /// author and time, with `body` empty, no attachments, quote or reactions.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub deleted_at: Option<OffsetDateTime>,
    /// A moderator removed it (after someone reported it): show "Removed by a moderator".
    pub removed_by_moderator: bool,
}

/// The last message of a conversation, for the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessagePreview {
    pub id: Uuid,
    pub author: UserSummary,
    /// Its plain text, at most 140 characters, never Markdown or HTML (the rules of notification
    /// excerpts); `null` when there's no text, or it was deleted.
    #[schema(required = true, example = "Lunch at 12:30, @Ada Lovelace?")]
    pub excerpt: Option<String>,
    /// How many images and files it has (so a message with only a photo can say so); 0 once it's
    /// deleted.
    #[schema(minimum = 0, maximum = 10)]
    pub attachment_count: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When it was deleted, or `null`: as on [`ConversationMessage`], it's still the last message,
    /// shown as removed.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub deleted_at: Option<OffsetDateTime>,
    /// A moderator removed it: "Removed by a moderator".
    pub removed_by_moderator: bool,
}

/// What the caller may do in a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationViewer {
    /// `false` in a one-to-one with someone whose account is deactivated.
    pub can_send: bool,
    pub can_rename: bool,
    /// Add people, remove others and change roles.
    pub can_manage_members: bool,
    pub can_leave: bool,
    /// What the caller can read, as on their `ConversationMember`: with `since_joining`, the
    /// thread can say it starts where they joined.
    pub history: ChatHistory,
}

/// A conversation the caller is in.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: Uuid,
    pub kind: ConversationKind,
    /// A group's name, or `null` when it has none (clients name it after its members); always
    /// `null` for a one-to-one.
    #[schema(required = true, example = "Launch crew")]
    pub name: Option<String>,
    /// Up to 5 of the other people (never the caller), those there longest first: for a
    /// one-to-one, the other person.
    pub members: Vec<ConversationMember>,
    /// Everyone in it, the caller included.
    pub member_count: i64,
    /// The newest message the caller can see, or `null` when there's none.
    #[schema(required = true)]
    pub last_message: Option<ConversationMessagePreview>,
    /// Messages from others after the caller's last read one, up to 100: 100 stands for "99+".
    /// Deleted messages don't count.
    #[schema(maximum = 100)]
    pub unread_count: i64,
    /// The newest message the caller has read, or `null` when none: "New messages" come after it.
    #[schema(required = true)]
    pub last_read_message_id: Option<Uuid>,
    /// How many have seen the caller's newest message they can see that isn't deleted; `null`
    /// when they have none, or don't share read receipts themselves. Only the caller sees this.
    #[schema(required = true)]
    pub receipt: Option<MessageReceipt>,
    /// An unread message (after `lastReadMessageId`, from someone else) mentions the caller, or
    /// replies to one of their messages: show "@".
    pub mentioned: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// The later of when the last message the caller can see was sent and when they joined: the
    /// list's order. (Nothing from before their history shows, not even when it was said; and a
    /// conversation whose history was shared with them comes to the top when they're added.)
    #[serde(with = "time::serde::rfc3339")]
    pub last_activity_at: OffsetDateTime,
    pub viewer: ConversationViewer,
}

/// A page of the caller's conversations.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationsPage {
    /// Latest activity first.
    pub items: Vec<Conversation>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Start a group conversation.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateConversationRequest {
    /// The people to talk with, besides the caller (who is added as its admin, and may be left
    /// out here): 1 to 249 active people.
    pub member_ids: Vec<Uuid>,
    /// One line of up to 80 characters; left out, `null` or blank for none.
    #[serde(default)]
    #[schema(example = "Launch crew")]
    pub name: Option<String>,
}

/// Start, or open, a one-to-one conversation.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartDirectConversationRequest {
    /// The other person: anyone but the caller, active to start a new conversation.
    pub user_id: Uuid,
}

/// Rename a group conversation.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateConversationRequest {
    /// One line of up to 80 characters; `null` or blank takes the name away.
    #[schema(required = true, example = "Launch crew")]
    pub name: Option<String>,
}

/// Conversation list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ConversationsQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of conversations ends: its last one's activity (as the caller sees it) and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ConversationCursor {
    #[serde(rename = "t", with = "page::moment")]
    activity_at: OffsetDateTime,
    #[serde(rename = "c")]
    conversation: Uuid,
}

impl Cursor for ConversationCursor {}

/// The caller's membership of a conversation, with what the rules need.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Membership {
    pub conversation: Uuid,
    pub kind: ConversationKind,
    pub role: ChatRole,
    /// They see messages numbered above this.
    pub history_from: i64,
    /// The conversation's last message number.
    pub last_seq: i64,
    /// For a one-to-one, whether the other person is active; `true` for groups.
    pub others_active: bool,
}

#[derive(sqlx::FromRow)]
struct MembershipRow {
    id: Uuid,
    #[sqlx(try_from = "String")]
    kind: ConversationKind,
    #[sqlx(try_from = "String")]
    role: ChatRole,
    history_from: i64,
    last_seq: i64,
    others_active: bool,
}

/// Selects a [`MembershipRow`] for conversation `$1` and person `$2`, as a literal for
/// `concat!`: a row only when they're a member. Writers lock both rows ([`lock`]), so a
/// membership removed or changed while they waited is read as it is now.
macro_rules! select_membership {
    () => {
        "select c.id, c.kind, m.role, m.history_from, c.last_seq, \
                case when c.kind = 'direct' then coalesce( \
                    (select bool_and(u.status = 'active') from conversation_members o \
                     join users u on u.id = o.user_id \
                     where o.conversation_id = c.id and o.user_id <> $2), false) \
                else true end as others_active \
         from conversations c \
         join conversation_members m on m.conversation_id = c.id and m.user_id = $2 \
         where c.id = $1 "
    };
}

impl From<MembershipRow> for Membership {
    fn from(row: MembershipRow) -> Self {
        Self {
            conversation: row.id,
            kind: row.kind,
            role: row.role,
            history_from: row.history_from,
            last_seq: row.last_seq,
            others_active: row.others_active,
        }
    }
}

/// A conversation ID from a path: anything that isn't one is a conversation nobody is in.
pub(crate) fn parse_id(id: &str) -> Result<Uuid, ApiError> {
    id.parse().map_err(|_| ApiError::NotFound)
}

/// `user`'s membership of conversation `id`, or `not_found` when they aren't a member (or there's
/// no such conversation): the rule every chat endpoint starts with.
pub(crate) async fn membership<'e>(
    db: impl PgExecutor<'e>,
    id: &str,
    user: Uuid,
) -> Result<Membership, ApiError> {
    let id = parse_id(id)?;
    let row: Option<MembershipRow> = sqlx::query_as(select_membership!())
        .bind(id)
        .bind(user)
        .fetch_optional(db)
        .await?;
    match row {
        Some(row) => Ok(row.into()),
        None => Err(policy::read_conversation(None)
            .expect_err("nobody reads it")
            .into()),
    }
}

/// Like [`membership`], locking the conversation's row and the caller's membership until the
/// transaction ends: every chat write takes them first, so sends are numbered in commit order and
/// membership changes queue with them. Someone removed, or given another role, while they waited
/// is answered as they are now (`not_found` once removed). Non-members lock nothing.
pub(crate) async fn lock(
    conn: &mut PgConnection,
    id: &str,
    user: Uuid,
) -> Result<Membership, ApiError> {
    let id = parse_id(id)?;
    let row: Option<MembershipRow> =
        sqlx::query_as(concat!(select_membership!(), "for update of c, m"))
            .bind(id)
            .bind(user)
            .fetch_optional(&mut *conn)
            .await?;
    match row {
        Some(row) => Ok(row.into()),
        None => Err(policy::read_conversation(None)
            .expect_err("nobody reads it")
            .into()),
    }
}

/// Like [`membership`], holding the caller's membership `for share` until the transaction ends,
/// and no conversation row: what reacting takes, so reactions don't queue behind sends or each
/// other, while removing the caller (or their leaving) waits for them. Non-members lock nothing.
pub(crate) async fn share_lock(
    conn: &mut PgConnection,
    id: &str,
    user: Uuid,
) -> Result<Membership, ApiError> {
    let id = parse_id(id)?;
    let row: Option<MembershipRow> =
        sqlx::query_as(concat!(select_membership!(), "for share of m"))
            .bind(id)
            .bind(user)
            .fetch_optional(&mut *conn)
            .await?;
    match row {
        Some(row) => Ok(row.into()),
        None => Err(policy::read_conversation(None)
            .expect_err("nobody reads it")
            .into()),
    }
}

/// Whether conversation `c` is a one-to-one nobody has said anything in yet, as a literal for
/// `concat!`. Its times are read as now, whoever opened it and whenever: nothing tells either
/// person that the other opened it first, or when. Its first message sets them.
macro_rules! sql_unsaid_direct {
    () => {
        "(c.kind = 'direct' and c.last_seq = 0)"
    };
}
pub(crate) use sql_unsaid_direct;

/// When a conversation was last active for the caller, as a literal for `concat!`: the later of
/// the last message they can see (`lm`) and when they joined (`m`). A conversation whose history
/// is shared with someone comes to the top of their list when they're added, not where its last
/// message was; for everyone else, their last message is never older than their joining.
macro_rules! sql_activity_at {
    () => {
        "greatest(lm.created_at, m.joined_at)"
    };
}

/// The caller's unread count, up to `$limit` (an SQL expression: 100 stands for "99+"): messages
/// from others after their marker, deleted ones left out, where `m` is their membership row. As
/// `unread_count`, a literal for `concat!`.
macro_rules! sql_unread_count {
    ($limit:literal) => {
        concat!(
            "(select count(*) from (select 1 from chat_messages u \
              where u.conversation_id = m.conversation_id and u.seq > m.last_read_seq \
                and u.author_id <> m.user_id and u.deleted_at is null \
              limit ",
            $limit,
            ") as unread) as unread_count"
        )
    };
}
pub(crate) use sql_unread_count;

/// The newest message the caller has read, if it's in their history, where `m` is their
/// membership row. As `last_read_message_id`, a literal for `concat!`.
macro_rules! sql_last_read_message_id {
    () => {
        concat!(
            "(select msg.id from chat_messages msg \
              where msg.conversation_id = m.conversation_id and msg.seq = m.last_read_seq and ",
            $crate::policy::sql_sees_message!(),
            ") as last_read_message_id"
        )
    };
}
pub(crate) use sql_last_read_message_id;

/// A conversation as the list reads it, from the caller's side.
#[derive(sqlx::FromRow)]
struct ConversationRow {
    id: Uuid,
    #[sqlx(try_from = "String")]
    kind: ConversationKind,
    name: Option<String>,
    created_at: OffsetDateTime,
    activity_at: OffsetDateTime,
    #[sqlx(try_from = "String")]
    role: ChatRole,
    #[sqlx(try_from = "String")]
    history: ChatHistory,
    member_count: i64,
    unread_count: i64,
    last_read_message_id: Option<Uuid>,
    receipt_message_id: Option<Uuid>,
    receipt_seen: Option<i64>,
    receipt_audience: Option<i64>,
    mentioned: bool,
    others_active: bool,
    last_id: Option<Uuid>,
    last_body_start: Option<String>,
    last_created_at: Option<OffsetDateTime>,
    last_author_id: Option<Uuid>,
    last_author_display_name: Option<String>,
    last_author_job_title: Option<String>,
    last_author_department: Option<String>,
    last_author_photo: Option<PersonPhoto>,
    last_deleted_at: Option<OffsetDateTime>,
    last_removed_by_moderator: Option<bool>,
    last_attachment_count: Option<i64>,
}

/// Selects [`ConversationRow`]s for the caller `$1`, with unread counts up to `$2` and previews
/// from the first `$3` characters of the last message, followed by more of the `where` clause,
/// as a literal for `concat!`. `c` is the conversation and `m` the caller's membership.
macro_rules! select_conversations {
    () => {
        concat!(
            "select c.id, c.kind, c.name, \
                    case when ",
            sql_unsaid_direct!(),
            " then now() else c.created_at end as created_at, \
                    case when ",
            sql_unsaid_direct!(),
            " then now() else ",
            sql_activity_at!(),
            " end as activity_at, \
                    m.role, m.history, \
                    (select count(*) from conversation_members x \
                     where x.conversation_id = c.id) as member_count, \
                    ",
            sql_unread_count!("$2"),
            ", ",
            sql_last_read_message_id!(),
            ", rc.receipt_message_id, rc.receipt_seen, rc.receipt_audience, ",
            $crate::policy::sql_mentioned!(),
            " as mentioned, \
                    case when c.kind = 'direct' then coalesce( \
                        (select bool_and(o_u.status = 'active') from conversation_members o \
                         join users o_u on o_u.id = o.user_id \
                         where o.conversation_id = c.id and o.user_id <> m.user_id), false) \
                    else true end as others_active, \
                    lm.id as last_id, lm.body_start as last_body_start, \
                    lm.created_at as last_created_at, lm.author_id as last_author_id, \
                    lm.display_name as last_author_display_name, \
                    lm.job_title as last_author_job_title, \
                    lm.department as last_author_department, \
                    lm.photo_media_id as last_author_photo, \
                    lm.deleted_at as last_deleted_at, \
                    lm.removed_by_moderator as last_removed_by_moderator, \
                    lm.attachment_count as last_attachment_count \
             from conversation_members m \
             join conversations c on c.id = m.conversation_id \
             join users me on me.id = m.user_id ",
            $crate::chat::receipts::sql_receipt!(),
            "left join lateral ( \
                 select msg.id, \
                        left(case when msg.deleted_at is null then msg.body else '' end, $3) \
                            as body_start, \
                        msg.created_at, msg.author_id, msg.deleted_at, \
                        msg.removed_by_moderator, a.display_name, a.job_title, a.department, \
                        a.photo_media_id, \
                        case when msg.deleted_at is null then ( \
                            select count(*) from chat_message_attachments x \
                            where x.message_id = msg.id) else 0 end as attachment_count \
                 from chat_messages msg join users a on a.id = msg.author_id \
                 where msg.conversation_id = c.id and ",
            $crate::policy::sql_sees_message!(),
            " order by msg.seq desc limit 1) lm on true \
             where m.user_id = $1 "
        )
    };
}

impl ConversationRow {
    fn into_conversation(self, members: Vec<ConversationMember>) -> Conversation {
        let member = Some(self.role);
        let last_message = match (
            self.last_id,
            self.last_created_at,
            self.last_author_id,
            self.last_author_display_name,
        ) {
            (Some(id), Some(created_at), Some(author_id), Some(display_name)) => {
                Some(ConversationMessagePreview {
                    id,
                    author: UserSummary {
                        id: author_id,
                        display_name,
                        job_title: self.last_author_job_title,
                        department: self.last_author_department,
                        photo: self.last_author_photo,
                    },
                    excerpt: self
                        .last_body_start
                        .as_deref()
                        .and_then(crate::notifications::excerpt),
                    attachment_count: self.last_attachment_count.unwrap_or(0),
                    created_at,
                    deleted_at: self.last_deleted_at,
                    removed_by_moderator: self.last_removed_by_moderator.unwrap_or(false),
                })
            }
            _ => None,
        };
        Conversation {
            id: self.id,
            kind: self.kind,
            name: self.name,
            members,
            member_count: self.member_count,
            last_message,
            unread_count: self.unread_count,
            last_read_message_id: self.last_read_message_id,
            receipt: receipts::receipt_of(
                self.receipt_message_id,
                self.receipt_seen,
                self.receipt_audience,
            ),
            mentioned: self.mentioned,
            created_at: self.created_at,
            last_activity_at: self.activity_at,
            viewer: ConversationViewer {
                can_send: policy::send_message(self.kind, member, self.others_active).is_ok(),
                can_rename: policy::rename_conversation(self.kind, member).is_ok(),
                can_manage_members: policy::manage_conversation_members(self.kind, member).is_ok(),
                can_leave: policy::leave_conversation(self.kind, member).is_ok(),
                history: self.history,
            },
        }
    }
}

#[derive(sqlx::FromRow)]
struct MemberRow {
    conversation_id: Uuid,
    id: Uuid,
    display_name: String,
    job_title: Option<String>,
    department: Option<String>,
    #[sqlx(rename = "photo_media_id")]
    photo: Option<PersonPhoto>,
    #[sqlx(try_from = "String")]
    role: ChatRole,
    joined_at: OffsetDateTime,
    active: bool,
    #[sqlx(try_from = "String")]
    history: ChatHistory,
    added_by_id: Option<Uuid>,
    added_by_display_name: Option<String>,
    added_by_job_title: Option<String>,
    added_by_department: Option<String>,
    added_by_photo: Option<PersonPhoto>,
}

/// The columns of a [`MemberRow`] after its user's, for the membership `$m` and who added them,
/// `$by` (left-joined `users`), as a literal for `concat!`.
macro_rules! sql_member_history {
    ($m:literal, $by:literal) => {
        concat!(
            $m,
            ".history, ",
            $by,
            ".id as added_by_id, ",
            $by,
            ".display_name as added_by_display_name, ",
            $by,
            ".job_title as added_by_job_title, ",
            $by,
            ".department as added_by_department, ",
            $by,
            ".photo_media_id as added_by_photo"
        )
    };
}
pub(crate) use sql_member_history;

impl MemberRow {
    fn into_member(self) -> ConversationMember {
        let added_by = match (self.added_by_id, self.added_by_display_name) {
            (Some(id), Some(display_name)) => Some(UserSummary {
                id,
                display_name,
                job_title: self.added_by_job_title,
                department: self.added_by_department,
                photo: self.added_by_photo,
            }),
            _ => None,
        };
        ConversationMember {
            user: UserSummary {
                id: self.id,
                display_name: self.display_name,
                job_title: self.job_title,
                department: self.department,
                photo: self.photo,
            },
            role: self.role,
            joined_at: self.joined_at,
            active: self.active,
            history: self.history,
            added_by,
        }
    }
}

/// The conversations in `rows`, as `viewer` sees them, with up to [`PREVIEW_MEMBERS`] of the
/// other people in each (loaded in one query).
async fn present<'e>(
    db: impl PgExecutor<'e>,
    rows: Vec<ConversationRow>,
    viewer: Uuid,
) -> Result<Vec<Conversation>, ApiError> {
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let members: Vec<MemberRow> = sqlx::query_as(concat!(
        "select p.conversation_id, u.id, u.display_name, u.job_title, u.department, \
                u.photo_media_id, p.role, \
                case when ",
        sql_unsaid_direct!(),
        " then now() else p.joined_at end as joined_at, u.status = 'active' as active, ",
        sql_member_history!("p", "ab"),
        " from unnest($1::uuid[]) as w (id) \
         join conversations c on c.id = w.id \
         cross join lateral ( \
             select x.conversation_id, x.user_id, x.role, x.joined_at, x.history, x.added_by \
             from conversation_members x \
             where x.conversation_id = c.id and x.user_id <> $2 \
             order by x.joined_at, x.user_id limit $3) p \
         join users u on u.id = p.user_id \
         left join users ab on ab.id = p.added_by \
         order by p.conversation_id, p.joined_at, p.user_id"
    ))
    .bind(&ids)
    .bind(viewer)
    .bind(PREVIEW_MEMBERS)
    .fetch_all(db)
    .await?;
    let mut by_conversation: HashMap<Uuid, Vec<ConversationMember>> = HashMap::new();
    for row in members {
        by_conversation
            .entry(row.conversation_id)
            .or_default()
            .push(row.into_member());
    }
    Ok(rows
        .into_iter()
        .map(|row| {
            let members = by_conversation.remove(&row.id).unwrap_or_default();
            row.into_conversation(members)
        })
        .collect())
}

/// Conversation `id` as `viewer`, a member, sees it now.
pub(crate) async fn load(
    conn: &mut PgConnection,
    id: Uuid,
    viewer: Uuid,
) -> Result<Conversation, ApiError> {
    let row: ConversationRow = sqlx::query_as(concat!(select_conversations!(), "and c.id = $4"))
        .bind(viewer)
        .bind(MAX_UNREAD)
        .bind(PREVIEW_SOURCE)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(ApiError::NotFound)?;
    let mut conversations = present(&mut *conn, vec![row], viewer).await?;
    Ok(conversations.remove(0))
}

/// How many of `user`'s conversations have messages from others after their last read one, up
/// to [`MAX_UNREAD`]: the `chat` unread count. Deleted messages don't count.
pub(crate) async fn unread_conversations<'e>(
    db: impl PgExecutor<'e>,
    user: Uuid,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "select count(*) from (select 1 from conversation_members m \
             join conversations c on c.id = m.conversation_id \
             where m.user_id = $1 and c.last_seq > m.last_read_seq \
               and exists (select 1 from chat_messages msg \
                           where msg.conversation_id = c.id and msg.seq > m.last_read_seq \
                             and msg.author_id <> $1 and msg.deleted_at is null) \
             limit $2) as unread",
    )
    .bind(user)
    .bind(MAX_UNREAD)
    .fetch_one(db)
    .await
}

/// A group conversation's name from a request: `None` for none (left out, `null` or blank), or
/// one line under the rules of group names.
fn conversation_name(value: Option<&str>) -> Result<Option<String>, ApiError> {
    match value {
        None => Ok(None),
        Some(name) if name.trim().is_empty() => Ok(None),
        Some(name) => validate::required_line(name, MAX_NAME)
            .map(Some)
            .map_err(|message| ApiError::invalid("name", message)),
    }
}

/// `ids`, each once, in ID order, leaving `caller` out.
fn others(ids: &[Uuid], caller: Uuid) -> Vec<Uuid> {
    let mut ids: Vec<Uuid> = ids.iter().copied().filter(|id| *id != caller).collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

/// Which of `ids` are active people, locked (`for key share`) in ID order until the transaction
/// ends, so none of them is deleted (removing sample data) before they're added.
async fn active_people(conn: &mut PgConnection, ids: &[Uuid]) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select id from users where id = any($1) and status = 'active' order by id for key share",
    )
    .bind(ids)
    .fetch_all(conn)
    .await
}

/// Tells each of `people` that their role in `conversation` is now `role` (`None`: they're no
/// longer in it).
async fn membership_changed(
    conn: &mut PgConnection,
    conversation: Uuid,
    people: &[Uuid],
    role: Option<ChatRole>,
) -> Result<(), sqlx::Error> {
    realtime::emit(
        conn,
        people.iter().map(|person| {
            (
                Scope::Person(*person),
                Change::ConversationMembershipChanged {
                    conversation_id: conversation,
                    role,
                },
            )
        }),
    )
    .await
}

/// Tells `conversation`'s members that its name or people changed.
async fn conversation_updated(
    conn: &mut PgConnection,
    conversation: Uuid,
) -> Result<(), sqlx::Error> {
    realtime::emit(
        conn,
        [(
            Scope::Conversation(conversation),
            Change::ConversationUpdated {},
        )],
    )
    .await
}

/// Conversations
///
/// The caller's conversations, latest activity first (the last message they can see, or when
/// they joined), paginated with `cursor` and `limit`. A one-to-one shows from its first message on;
/// a group from the moment it's started. A conversation that gets a message while pages are read
/// moves to the top, so refresh the first page on `message.created`.
#[utoipa::path(
    get,
    path = "/v1/conversations",
    tag = "chat",
    operation_id = "listConversations",
    security(("session" = []), ("bearer" = [])),
    params(ConversationsQuery),
    responses(
        (status = 200, description = "A page of conversations.", body = ConversationsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<ConversationsQuery>,
) -> Result<Json<ConversationsPage>, ApiError> {
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = ConversationCursor::decode(query.cursor.as_deref())?;
    let rows: Vec<ConversationRow> = sqlx::query_as(concat!(
        select_conversations!(),
        "and (c.kind = 'group' or c.last_seq > 0) \
           and ($4::timestamptz is null or (",
        sql_activity_at!(),
        ", c.id) < ($4, $5)) \
         order by ",
        sql_activity_at!(),
        " desc, c.id desc limit $6"
    ))
    .bind(auth.user.id)
    .bind(MAX_UNREAD)
    .bind(PREVIEW_SOURCE)
    .bind(cursor.as_ref().map(|cursor| cursor.activity_at))
    .bind(cursor.as_ref().map(|cursor| cursor.conversation))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) =
        page::split(rows, limit, |last: &ConversationRow| ConversationCursor {
            activity_at: last.activity_at,
            conversation: last.id,
        });
    Ok(Json(ConversationsPage {
        items: present(&auth.db, rows, auth.user.id).await?,
        next_cursor,
    }))
}

/// Start a group conversation
///
/// A new group conversation with the people named, the caller as its admin. It's always new,
/// even with the same people as another. Everyone in it gets `conversation.membership.changed`.
/// Starting conversations shares the limit on creating posts, comments and groups: 20 a minute
/// per person.
#[utoipa::path(
    post,
    path = "/v1/conversations",
    tag = "chat",
    operation_id = "createConversation",
    security(("session" = []), ("bearer" = [])),
    request_body = CreateConversationRequest,
    responses(
        (status = 201, description = "Started.", body = Conversation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `memberIds` empty, naming someone who isn't an active person, or more than 250 people in all; or a bad `name`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<CreateConversationRequest>,
) -> Result<Response, ApiError> {
    let name = conversation_name(request.name.as_deref())?;
    let others = others(&request.member_ids, auth.user.id);
    if others.is_empty() {
        return Err(ApiError::invalid("memberIds", "Add at least one person."));
    }
    if others.len() + 1 > MAX_MEMBERS {
        return Err(too_many("memberIds"));
    }
    state
        .rate_limiter()
        .check(&[(Limit::Create, rate_limit::user_key(auth.user.id))])?;
    let mut tx = auth.db.begin().await?;
    if active_people(&mut tx, &others).await?.len() != others.len() {
        return Err(not_all_active("memberIds"));
    }
    let id = Uuid::now_v7();
    sqlx::query("insert into conversations (id, kind, name) values ($1, 'group', $2)")
        .bind(id)
        .bind(&name)
        .execute(&mut *tx)
        .await?;
    let mut everyone = others.clone();
    everyone.push(auth.user.id);
    everyone.sort_unstable();
    sqlx::query(
        "insert into conversation_members \
             (conversation_id, user_id, role, history_from, last_read_seq) \
         select $1, person, case when person = $2 then 'admin' else 'member' end, 0, 0 \
         from unnest($3::uuid[]) as person order by person",
    )
    .bind(id)
    .bind(auth.user.id)
    .bind(&everyone)
    .execute(&mut *tx)
    .await?;
    membership_changed(&mut tx, id, &[auth.user.id], Some(ChatRole::Admin)).await?;
    membership_changed(&mut tx, id, &others, Some(ChatRole::Member)).await?;
    let conversation = load(&mut tx, id, auth.user.id).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok((StatusCode::CREATED, Json(conversation)).into_response())
}

/// `validation_failed` on `field`: past [`MAX_MEMBERS`].
fn too_many(field: &str) -> ApiError {
    ApiError::invalid(
        field,
        format!("A conversation can have at most {MAX_MEMBERS} people."),
    )
}

/// `validation_failed` on `field`: someone named isn't an active person.
fn not_all_active(field: &str) -> ApiError {
    ApiError::invalid(
        field,
        "Some of these people don't exist or their accounts are deactivated.",
    )
}

/// Start a one-to-one conversation
///
/// The caller's one-to-one conversation with someone: the one they already have (`200`), or a
/// new one (`201`). There is only ever one per pair, whoever starts it. It shows in their lists
/// from its first message, and nobody is told until then: one opened before and left empty is
/// answered as new (`201`), and its times read as now until its first message, so neither person
/// learns that the other opened it first, or when. A new one (or an empty one) needs the other
/// person to be active; one with messages is returned whatever their state. Starting one shares the limit on creating
/// posts, comments and groups: 20 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/conversations/direct",
    tag = "chat",
    operation_id = "startDirectConversation",
    security(("session" = []), ("bearer" = [])),
    request_body = StartDirectConversationRequest,
    responses(
        (status = 201, description = "Started.", body = Conversation),
        (status = 200, description = "The one the two of them already have, with messages in it.", body = Conversation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `userId` is the caller, nobody, or (for a new conversation) someone deactivated.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn start_direct(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<StartDirectConversationRequest>,
) -> Result<Response, ApiError> {
    let other = request.user_id;
    let is_self = other == auth.user.id;
    if is_self {
        policy::start_direct(true, true).map_err(|why| ApiError::invalid("userId", why))?;
    }
    let (low, high) = if auth.user.id < other {
        (auth.user.id, other)
    } else {
        (other, auth.user.id)
    };
    let mut tx = auth.db.begin().await?;
    // The conversation first, then the person: the order removing sample data locks them in.
    let existing: Option<(Uuid, i64)> = sqlx::query_as(
        "select id, last_seq from conversations where direct_low = $1 and direct_high = $2 \
         for update",
    )
    .bind(low)
    .bind(high)
    .fetch_optional(&mut *tx)
    .await?;
    let status: Option<String> =
        sqlx::query_scalar("select status from users where id = $1 for key share")
            .bind(other)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(status) = status else {
        return Err(ApiError::invalid("userId", "There's no such person."));
    };
    if let Some((id, last_seq)) = existing
        && last_seq > 0
    {
        let conversation = load(&mut tx, id, auth.user.id).await?;
        return Ok((StatusCode::OK, Json(conversation)).into_response());
    }
    // A new one, or one opened before and left empty, which is as good as new: either way, only
    // with someone active.
    policy::start_direct(false, status == "active")
        .map_err(|why| ApiError::invalid("userId", why))?;
    state
        .rate_limiter()
        .check(&[(Limit::Create, rate_limit::user_key(auth.user.id))])?;
    if let Some((id, _)) = existing {
        let conversation = load(&mut tx, id, auth.user.id).await?;
        return Ok((StatusCode::CREATED, Json(conversation)).into_response());
    }
    let inserted: Option<Uuid> = sqlx::query_scalar(
        "insert into conversations (id, kind, direct_low, direct_high) \
         values ($1, 'direct', $2, $3) on conflict (direct_low, direct_high) do nothing \
         returning id",
    )
    .bind(Uuid::now_v7())
    .bind(low)
    .bind(high)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(id) = inserted else {
        // Someone started it at the same moment, and got there first: it's just as new.
        let (id, last_seq): (Uuid, i64) = sqlx::query_as(
            "select id, last_seq from conversations where direct_low = $1 and direct_high = $2",
        )
        .bind(low)
        .bind(high)
        .fetch_one(&mut *tx)
        .await?;
        let conversation = load(&mut tx, id, auth.user.id).await?;
        let status = if last_seq > 0 {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        };
        return Ok((status, Json(conversation)).into_response());
    };
    sqlx::query(
        "insert into conversation_members \
             (conversation_id, user_id, role, history_from, last_read_seq) \
         values ($1, $2, 'member', 0, 0), ($1, $3, 'member', 0, 0)",
    )
    .bind(id)
    .bind(low)
    .bind(high)
    .execute(&mut *tx)
    .await?;
    let conversation = load(&mut tx, id, auth.user.id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(conversation)).into_response())
}

/// A conversation
///
/// One of the caller's conversations. Anyone who isn't in it gets `not_found`, whatever their
/// role in the organisation.
#[utoipa::path(
    get,
    path = "/v1/conversations/{id}",
    tag = "chat",
    operation_id = "getConversation",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The conversation's ID.")),
    responses(
        (status = 200, description = "The conversation.", body = Conversation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Conversation>, ApiError> {
    // One transaction, so the times of an empty one-to-one (read as now) agree.
    let mut tx = auth.db.begin().await?;
    let member = membership(&mut *tx, &id, auth.user.id).await?;
    let conversation = load(&mut tx, member.conversation, auth.user.id).await?;
    tx.commit().await?;
    Ok(Json(conversation))
}

/// Rename a group conversation
///
/// Gives a group conversation a name, or takes it away (`null` or blank). For its admins.
/// Its members get `conversation.updated`. Renaming shares the limit on editing: 30 a minute per
/// person.
#[utoipa::path(
    patch,
    path = "/v1/conversations/{id}",
    tag = "chat",
    operation_id = "updateConversation",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The conversation's ID.")),
    request_body = UpdateConversationRequest,
    responses(
        (status = 200, description = "The conversation.", body = Conversation),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an admin, or a one-to-one.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `name`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<UpdateConversationRequest>,
) -> Result<Json<Conversation>, ApiError> {
    let name = conversation_name(request.name.as_deref());
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    policy::rename_conversation(member.kind, Some(member.role))?;
    let name = name?;
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    let changed = sqlx::query(
        "update conversations set name = $2 where id = $1 and name is distinct from $2",
    )
    .bind(member.conversation)
    .bind(&name)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed > 0 {
        conversation_updated(&mut tx, member.conversation).await?;
    }
    let conversation = load(&mut tx, member.conversation, auth.user.id).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(conversation))
}
