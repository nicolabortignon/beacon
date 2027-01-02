//! What the realtime stream says: the messages clients receive ([`RealtimeMessage`]), and the
//! changes writers record in the outbox ([`Change`]), which the dispatcher turns into messages.

use std::collections::HashSet;

use axum::extract::ws::Utf8Bytes;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::chat::receipts::MessageReceipt;
use crate::chat::{ChatRole, ConversationMessage};
use crate::engagement::{ReactionCounts, ReactionType};
use crate::groups::GroupRole;
use crate::notifications::NotificationKind;
use crate::users::UserSummary;

/// One message on the realtime stream, a JSON text frame: `{id, type, data, at}`.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct RealtimeMessage {
    /// The cursor after this message: send the last one received as `cursor` to resume. It's
    /// opaque (sealed by the server): don't parse or compare it.
    #[schema(example = "q1L2iqcC8mVfH0u1mxM1tQ1cFk0Lw3dOYqjSxZ1rBv2Xkz0Pp4fJ0k0f3sA")]
    pub id: String,
    #[serde(flatten)]
    pub event: RealtimeEvent,
    /// When the change happened; for `ready`, `heartbeat` and `resync`, when it was sent.
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
}

/// What a message says, by `type`, with its `data`. Events about a group's content reach
/// whoever can read that group's posts when the event is delivered; `message.created`,
/// `message.updated`, `message.deleted`, `message.reactions.changed` and `conversation.updated`
/// reach whoever is in the conversation then (the message events only those whose history
/// includes the message); `membership.changed`, `announcement.acknowledged`,
/// `notification.created`, `conversation.membership.changed`, `message.own_reaction.changed`,
/// `conversation.read` and `receipt.changed` reach only the person they're about (the chat ones
/// only while they're in the conversation, and only if it happened since they joined); `resync`,
/// `ready` and `heartbeat` belong to the socket.
///
/// `typing.started`, `typing.stopped`, `presence` and `presence.changed` are ephemeral: never
/// stored or replayed, dropped rather than queued when a socket is behind, and their `id` repeats
/// the socket's current cursor, so they never move it.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
#[serde(tag = "type", content = "data")]
pub enum RealtimeEvent {
    /// A post was written.
    #[serde(rename = "post.created")]
    PostCreated(PostCreatedData),
    /// A post was edited (body, attachments or link preview setting), pinned or unpinned.
    #[serde(rename = "post.updated")]
    PostUpdated(PostChangedData),
    /// A post was deleted.
    #[serde(rename = "post.deleted")]
    PostDeleted(PostChangedData),
    /// A comment or reply was written.
    #[serde(rename = "comment.created")]
    CommentCreated(CommentCreatedData),
    /// A comment's body changed.
    #[serde(rename = "comment.updated")]
    CommentUpdated(CommentChangedData),
    /// A comment was deleted; deleting a top-level comment hides its replies too.
    #[serde(rename = "comment.deleted")]
    CommentDeleted(CommentDeletedData),
    /// The reactions to a post or comment changed.
    #[serde(rename = "reactions.changed")]
    ReactionsChanged(ReactionsChangedData),
    /// Someone voted, changed or withdrew votes, or the poll was closed by hand.
    #[serde(rename = "poll.changed")]
    PollChanged(PollChangedData),
    /// Someone saw a post for the first time.
    #[serde(rename = "seen.changed")]
    SeenChanged(SeenChangedData),
    /// The person's membership of a group, or their request to join it, changed; or the group
    /// was deleted (`role: null`: it's gone for everyone) or restored (their role again).
    #[serde(rename = "membership.changed")]
    MembershipChanged(MembershipChangedData),
    /// A post was published as a company announcement: refetch the pending announcements.
    #[serde(rename = "announcement.published")]
    AnnouncementPublished(AnnouncementPublishedData),
    /// An announcement stopped being pinned: drop it.
    #[serde(rename = "announcement.ended")]
    AnnouncementEnded(AnnouncementEndedData),
    /// The person acknowledged (or dismissed) an announcement on one device: drop it on the
    /// others.
    #[serde(rename = "announcement.acknowledged")]
    AnnouncementAcknowledged(AnnouncementAcknowledgedData),
    /// The person has a new notification: refetch the first page of notifications and the
    /// unread counts. Sent only while the notification shows (see `GET /me/notifications`).
    #[serde(rename = "notification.created")]
    NotificationCreated(NotificationCreatedData),
    /// A chat message was sent: here it is, as `GET /conversations/{id}/messages` lists it.
    #[serde(rename = "message.created")]
    MessageCreated(MessageCreatedData),
    /// A chat message's body was edited: update it, quotes of it and the list's preview. The same
    /// for every reader.
    #[serde(rename = "message.updated")]
    MessageUpdated(MessageUpdatedData),
    /// A chat message was deleted for everyone: show a tombstone in its place ("Removed by a
    /// moderator" when `removedByModerator`), and quotes of it as deleted. The same for every
    /// reader.
    #[serde(rename = "message.deleted")]
    MessageDeleted(MessageDeletedData),
    /// The reactions to a chat message changed: the counts now, without anyone's own (keep your
    /// `viewerReaction`).
    #[serde(rename = "message.reactions.changed")]
    MessageReactionsChanged(MessageReactionsChangedData),
    /// The person set, changed or took back their reaction to a chat message on one device: show
    /// it on the others.
    #[serde(rename = "message.own_reaction.changed")]
    MessageOwnReactionChanged(MessageOwnReactionChangedData),
    /// A group conversation was renamed, or its people or their roles changed: refetch it.
    #[serde(rename = "conversation.updated")]
    ConversationUpdated(ConversationUpdatedData),
    /// The person started or was added to a conversation, was made admin or member, or left or
    /// was removed: add, refetch or drop it.
    #[serde(rename = "conversation.membership.changed")]
    ConversationMembershipChanged(ConversationMembershipChangedData),
    /// The person's "last read" marker moved on one device (they marked the conversation read):
    /// show the same row on the others, and fetch the unread counts again (gathered, after up to
    /// a second). Sending moves it too, but says nothing: `message.created` does.
    #[serde(rename = "conversation.read")]
    ConversationRead(ConversationReadData),
    /// Someone read past the person's newest message, or it changed (they deleted it): the
    /// conversation's `receipt` now. Only while the person shares read receipts.
    #[serde(rename = "receipt.changed")]
    ReceiptChanged(ReceiptChangedData),
    /// Someone started or kept typing in a conversation (at most once every 2 seconds each): show
    /// them as typing for 6 seconds, until `typing.stopped`, or until a `message.created` from
    /// them. Reaches the conversation's other members, never the typist's own devices. Ephemeral.
    #[serde(rename = "typing.started")]
    TypingStarted(TypingData),
    /// They emptied the composer, sent, or closed the conversation. Ephemeral.
    #[serde(rename = "typing.stopped")]
    TypingStopped(TypingData),
    /// The answer to `presence.watch`: whether each person watched is active now. Also sent
    /// unasked to a socket that was too far behind to take a `presence.changed` or an answer: a
    /// fresh answer for everyone it watches, replacing what it shows. Ephemeral.
    #[serde(rename = "presence")]
    Presence(PresenceData),
    /// A person this socket watches became active, or stopped being active (30 seconds after
    /// their last app went idle or closed). Ephemeral.
    #[serde(rename = "presence.changed")]
    PresenceChanged(PersonPresence),
    /// What was missed can't be replayed: refetch whatever is on screen.
    #[serde(rename = "resync")]
    Resync(EmptyData),
    /// Replay is done: live from here.
    #[serde(rename = "ready")]
    Ready(ReadyData),
    /// Sent every `heartbeatSeconds`; its `id` moves the cursor on.
    #[serde(rename = "heartbeat")]
    Heartbeat(EmptyData),
}

/// `post.created`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostCreatedData {
    pub post_id: Uuid,
    pub group_id: Uuid,
    pub author_id: Uuid,
}

/// `post.updated` and `post.deleted`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostChangedData {
    pub post_id: Uuid,
    pub group_id: Uuid,
}

/// `comment.created`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommentCreatedData {
    pub comment_id: Uuid,
    pub post_id: Uuid,
    pub group_id: Uuid,
    /// The thread's top-level comment for a reply, or `null`.
    #[schema(required = true)]
    pub parent_id: Option<Uuid>,
    pub author_id: Uuid,
    /// The post's `commentCount` now.
    pub comment_count: i64,
}

/// `comment.updated`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommentChangedData {
    pub comment_id: Uuid,
    pub post_id: Uuid,
    pub group_id: Uuid,
}

/// `comment.deleted`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommentDeletedData {
    pub comment_id: Uuid,
    pub post_id: Uuid,
    pub group_id: Uuid,
    /// The post's `commentCount` now.
    pub comment_count: i64,
    /// A moderator removed it (Eltanin): it stays in its place as a tombstone ("Removed by a
    /// moderator", as the comment lists now show it) and its replies stay under it. Otherwise it
    /// was deleted: it goes, and a top-level comment takes its replies with it.
    pub removed_by_moderator: bool,
}

/// `reactions.changed`: the reactions now, without anyone's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReactionsChangedData {
    pub post_id: Uuid,
    /// The comment whose reactions changed, or `null` for the post's.
    #[schema(required = true)]
    pub comment_id: Option<Uuid>,
    pub group_id: Uuid,
    pub counts: ReactionCounts,
    pub total: i64,
    /// A post's last people to react, as `Post.reactions.recent` (at most 3, newest first);
    /// `null` for a comment's reactions.
    #[schema(required = true, max_items = 3)]
    // `engagement::RECENT_PEOPLE`: openapi_drift checks.
    pub recent: Option<Vec<UserSummary>>,
}

/// `poll.changed`: the results now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PollChangedData {
    pub post_id: Uuid,
    pub group_id: Uuid,
    /// Every option, in display order.
    pub options: Vec<PollOptionCount>,
    pub voter_count: i64,
    /// When it closed, or `null` while it's open.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub closed_at: Option<OffsetDateTime>,
}

/// One poll option's votes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PollOptionCount {
    pub id: Uuid,
    pub vote_count: i64,
}

/// `seen.changed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SeenChangedData {
    pub post_id: Uuid,
    pub group_id: Uuid,
    /// The post's `seenCount` now.
    pub seen_count: i64,
}

/// `membership.changed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MembershipChangedData {
    pub group_id: Uuid,
    /// The person's role in the group now, or `null` when they aren't a member, or the group has
    /// been deleted.
    #[schema(required = true)]
    pub role: Option<GroupRole>,
}

/// `announcement.published`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnouncementPublishedData {
    pub announcement_id: Uuid,
    pub post_id: Uuid,
    pub group_id: Uuid,
}

/// `announcement.ended`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnouncementEndedData {
    pub announcement_id: Uuid,
    pub post_id: Uuid,
    pub group_id: Uuid,
    pub reason: AnnouncementEndReason,
}

/// Why an announcement stopped being pinned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AnnouncementEndReason {
    /// An owner or admin ended it.
    Ended,
    /// An owner or admin un-published it.
    Unpublished,
    /// Its post was deleted.
    PostDeleted,
}

/// `announcement.acknowledged`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnouncementAcknowledgedData {
    pub announcement_id: Uuid,
}

/// `notification.created`: which notification, and its kind, but nothing of its content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NotificationCreatedData {
    pub notification_id: Uuid,
    pub kind: NotificationKind,
}

/// `message.created`: the message, read when it's delivered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MessageCreatedData {
    pub conversation_id: Uuid,
    pub message: Box<ConversationMessage>,
}

/// `message.updated`: what an edit changes, read when it's delivered (several edits in a batch
/// send the last): the body, its excerpt and when it was edited. Nothing in it differs by reader.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MessageUpdatedData {
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    /// Beacon Markdown source, as it is now; never render it as HTML.
    pub body: String,
    /// Its plain text, at most 140 characters, as quotes of it and the list's preview show it;
    /// `null` when it has no text.
    #[schema(required = true)]
    pub excerpt: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub edited_at: OffsetDateTime,
}

/// `message.reactions.changed`: the reactions now, without anyone's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MessageReactionsChangedData {
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    pub counts: ReactionCounts,
    pub total: i64,
}

/// `message.own_reaction.changed`: the person's reaction to the message now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MessageOwnReactionChangedData {
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    /// `null` once they've taken it back.
    #[schema(required = true)]
    pub reaction: Option<ReactionType>,
}

/// `message.deleted`: which message, when, and whether a moderator removed it. It stays in its
/// place as a tombstone, as `GET /conversations/{id}/messages` now shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MessageDeletedData {
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub deleted_at: OffsetDateTime,
    pub removed_by_moderator: bool,
}

/// `conversation.updated`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationUpdatedData {
    pub conversation_id: Uuid,
}

/// `conversation.membership.changed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMembershipChangedData {
    pub conversation_id: Uuid,
    /// The person's role in the conversation now, or `null` when they're no longer in it.
    #[schema(required = true)]
    pub role: Option<ChatRole>,
}

/// `conversation.read`: where the person now stands in the conversation, read when it's
/// delivered, as `Conversation` says it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationReadData {
    pub conversation_id: Uuid,
    /// The newest message they've read, or `null` when none (in their history).
    #[schema(required = true)]
    pub last_read_message_id: Option<Uuid>,
    /// Messages from others after it, up to 100: 100 stands for "99+".
    #[schema(maximum = 100)]
    pub unread_count: i64,
    /// An unread message mentions them, or replies to one of their messages.
    pub mentioned: bool,
}

/// `receipt.changed`: the conversation's `receipt` for the person now, read when it's delivered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptChangedData {
    pub conversation_id: Uuid,
    pub receipt: MessageReceipt,
}

/// `typing.started` and `typing.stopped`: who, in which conversation. Nothing of what they type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TypingData {
    pub conversation_id: Uuid,
    pub user_id: Uuid,
}

/// `presence`: each person watched, in the order asked (duplicates left out, at most 50). It
/// replaces what the socket showed for them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceData {
    pub people: Vec<PersonPresence>,
}

/// Whether a person is active in Beacon right now. Unknown IDs, deactivated and sample people,
/// and people who don't share their presence, all read `active: false`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PersonPresence {
    pub user_id: Uuid,
    pub active: bool,
}

/// What a client may send on the stream: JSON text frames of `{type, data}`, each at most
/// 4 KiB. The server ignores types it doesn't know and frames it can't read, takes 60 a minute
/// per socket in bursts of up to 20 (dropping the rest), and closes a socket that sends more
/// than 120 in a minute with `1008`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(tag = "type", content = "data")]
pub enum RealtimeClientMessage {
    /// The person is typing in the conversation: send it at most every 3 seconds while the
    /// composer's text changes. Its other members get `typing.started`, if the person may send
    /// there and it has a message.
    #[serde(rename = "typing.start")]
    TypingStart(TypingSignalData),
    /// The person emptied the composer, sent the message, or closed the conversation. Its other
    /// members get `typing.stopped` if they were told the person was typing.
    #[serde(rename = "typing.stop")]
    TypingStop(TypingSignalData),
    /// This socket is in use (`true`: the page or app is in front and being used) or not
    /// (`false`: hidden, in the background, or 5 minutes without input). A person is active
    /// while any of their sockets is; each starts as not in use.
    #[serde(rename = "presence.set")]
    PresenceSet(PresenceSetData),
    /// Replaces the people this socket watches (those on screen): the server answers
    /// `presence`, then sends `presence.changed` as they change. Send it again after every
    /// reconnect.
    #[serde(rename = "presence.watch")]
    PresenceWatch(PresenceWatchData),
}

/// `typing.start` and `typing.stop`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TypingSignalData {
    pub conversation_id: Uuid,
}

/// `presence.set`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceSetData {
    pub active: bool,
}

/// `presence.watch`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceWatchData {
    /// The people to watch, at most 50 (more are cut to the first 50); `[]` watches nobody.
    #[schema(max_items = 50)]
    pub user_ids: Vec<Uuid>,
}

/// `ready`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadyData {
    /// How often the server sends `heartbeat`: a client that hears nothing for twice this long
    /// should reconnect.
    pub heartbeat_seconds: u64,
}

/// `resync` and `heartbeat` carry no data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct EmptyData {}

/// An ephemeral message as it waits in socket queues: `{"type", "data", "at"}` without its `id`,
/// the same text for everyone who gets it. Each socket puts its current cursor in front with
/// [`with_cursor`] as it sends it.
pub(crate) fn ephemeral(event: RealtimeEvent, at: OffsetDateTime) -> Utf8Bytes {
    #[derive(Serialize)]
    struct Ephemeral {
        #[serde(flatten)]
        event: RealtimeEvent,
        #[serde(with = "time::serde::rfc3339")]
        at: OffsetDateTime,
    }
    Utf8Bytes::from(serde_json::to_string(&Ephemeral { event, at }).expect("messages serialize"))
}

/// The ephemeral message `text` ([`ephemeral`]) as the socket whose cursor is `cursor` sends it:
/// a whole [`RealtimeMessage`], whose `id` repeats the cursor.
pub(crate) fn with_cursor(cursor: &str, text: &str) -> Utf8Bytes {
    let id = serde_json::to_string(cursor).expect("strings serialize");
    let rest = text.strip_prefix('{').unwrap_or(text);
    Utf8Bytes::from(format!("{{\"id\":{id},{rest}"))
}

/// Who an outbox row is for: everyone who can read a group's posts, one person, or whoever is
/// in a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Scope {
    Group(Uuid),
    Person(Uuid),
    Conversation(Uuid),
}

/// A change, as the outbox and the stream keep it: references only, in `data`. The group (or
/// person) it's about is kept beside it ([`Scope`]); counts are read when it's delivered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all_fields = "camelCase")]
pub(crate) enum Change {
    #[serde(rename = "post.created")]
    PostCreated { post_id: Uuid, author_id: Uuid },
    #[serde(rename = "post.updated")]
    PostUpdated { post_id: Uuid },
    #[serde(rename = "post.deleted")]
    PostDeleted { post_id: Uuid },
    #[serde(rename = "comment.created")]
    CommentCreated {
        comment_id: Uuid,
        post_id: Uuid,
        parent_id: Option<Uuid>,
        author_id: Uuid,
    },
    #[serde(rename = "comment.updated")]
    CommentUpdated { comment_id: Uuid, post_id: Uuid },
    /// `removed_by_moderator` defaults to false, so rows written before it existed still read.
    #[serde(rename = "comment.deleted")]
    CommentDeleted {
        comment_id: Uuid,
        post_id: Uuid,
        #[serde(default)]
        removed_by_moderator: bool,
    },
    #[serde(rename = "reactions.changed")]
    ReactionsChanged {
        post_id: Uuid,
        comment_id: Option<Uuid>,
    },
    #[serde(rename = "poll.changed")]
    PollChanged { post_id: Uuid },
    #[serde(rename = "seen.changed")]
    SeenChanged { post_id: Uuid },
    #[serde(rename = "membership.changed")]
    MembershipChanged {
        group_id: Uuid,
        role: Option<GroupRole>,
    },
    #[serde(rename = "announcement.published")]
    AnnouncementPublished {
        announcement_id: Uuid,
        post_id: Uuid,
    },
    #[serde(rename = "announcement.ended")]
    AnnouncementEnded {
        announcement_id: Uuid,
        post_id: Uuid,
        reason: AnnouncementEndReason,
    },
    #[serde(rename = "announcement.acknowledged")]
    AnnouncementAcknowledged { announcement_id: Uuid },
    #[serde(rename = "notification.created")]
    NotificationCreated {
        notification_id: Uuid,
        kind: NotificationKind,
    },
    #[serde(rename = "message.created")]
    MessageCreated { message_id: Uuid },
    /// Carries what it says: every reader hears the same, and the audience (those whose history
    /// includes message number `seq`) is worked out without reading the message.
    #[serde(rename = "message.deleted")]
    MessageDeleted {
        message_id: Uuid,
        seq: i64,
        #[serde(with = "time::serde::rfc3339")]
        deleted_at: OffsetDateTime,
        removed_by_moderator: bool,
    },
    /// Its body was edited: the body and its edit time are read at delivery.
    #[serde(rename = "message.updated")]
    MessageUpdated { message_id: Uuid },
    /// Its reactions changed: the counts are read at delivery.
    #[serde(rename = "message.reactions.changed")]
    MessageReactionsChanged { message_id: Uuid },
    /// Under the reactor's person scope: their reaction is read at delivery.
    #[serde(rename = "message.own_reaction.changed")]
    MessageOwnReactionChanged {
        conversation_id: Uuid,
        message_id: Uuid,
    },
    #[serde(rename = "conversation.updated")]
    ConversationUpdated {},
    #[serde(rename = "conversation.membership.changed")]
    ConversationMembershipChanged {
        conversation_id: Uuid,
        role: Option<ChatRole>,
    },
    /// Under the reader's person scope: their marker, counts and mention marker are read at
    /// delivery.
    #[serde(rename = "conversation.read")]
    ConversationRead { conversation_id: Uuid },
    /// Under the author's person scope: their receipt is read at delivery.
    #[serde(rename = "receipt.changed")]
    ReceiptChanged { conversation_id: Uuid },
}

/// What two changes that may be merged have in common: only the last of them in a batch is
/// delivered, with the counts as they are by then.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum MergeKey {
    Reactions(Uuid, Option<Uuid>),
    Poll(Uuid),
    Seen(Uuid),
    /// A chat message's edits.
    MessageUpdated(Uuid),
    /// A chat message's reaction counts.
    MessageReactions(Uuid),
    /// One person's own reaction to a chat message: the person, then the message.
    OwnReaction(Uuid, Uuid),
    /// One person's marker in a conversation: the person, then the conversation.
    ConversationRead(Uuid, Uuid),
    /// One person's receipt in a conversation: the person, then the conversation.
    Receipt(Uuid, Uuid),
}

impl Change {
    /// The `kind` column and the `data` column of the outbox.
    pub(crate) fn into_columns(self) -> (String, serde_json::Value) {
        match serde_json::to_value(self).expect("changes serialize") {
            serde_json::Value::Object(mut object) => {
                let kind = match object.remove("kind") {
                    Some(serde_json::Value::String(kind)) => kind,
                    _ => unreachable!("changes are tagged with their kind"),
                };
                let data = object.remove("data").unwrap_or_default();
                (kind, data)
            }
            _ => unreachable!("changes serialize as objects"),
        }
    }

    /// The change stored as `kind` and `data`, or `None` for a kind this server doesn't know.
    pub(crate) fn from_columns(kind: &str, data: serde_json::Value) -> Option<Self> {
        serde_json::from_value(serde_json::json!({"kind": kind, "data": data})).ok()
    }

    /// What this change, kept under `scope`, may be merged on with later ones, if anything.
    pub(crate) fn merge_key(&self, scope: Scope) -> Option<MergeKey> {
        match *self {
            Self::ReactionsChanged {
                post_id,
                comment_id,
            } => Some(MergeKey::Reactions(post_id, comment_id)),
            Self::PollChanged { post_id } => Some(MergeKey::Poll(post_id)),
            Self::SeenChanged { post_id } => Some(MergeKey::Seen(post_id)),
            Self::MessageUpdated { message_id } => Some(MergeKey::MessageUpdated(message_id)),
            Self::MessageReactionsChanged { message_id } => {
                Some(MergeKey::MessageReactions(message_id))
            }
            Self::MessageOwnReactionChanged { message_id, .. } => match scope {
                Scope::Person(person) => Some(MergeKey::OwnReaction(person, message_id)),
                Scope::Group(_) | Scope::Conversation(_) => None,
            },
            Self::ConversationRead { conversation_id } => match scope {
                Scope::Person(person) => Some(MergeKey::ConversationRead(person, conversation_id)),
                Scope::Group(_) | Scope::Conversation(_) => None,
            },
            Self::ReceiptChanged { conversation_id } => match scope {
                Scope::Person(person) => Some(MergeKey::Receipt(person, conversation_id)),
                Scope::Group(_) | Scope::Conversation(_) => None,
            },
            _ => None,
        }
    }
}

/// Keeps, of the changes that may be merged (`reactions.changed`, `poll.changed`,
/// `seen.changed`, `message.updated`, `message.reactions.changed`,
/// `message.own_reaction.changed`, `conversation.read` and `receipt.changed` about the same thing),
/// only the last; everything else stays, in order. `key` gives each item's [`MergeKey`].
pub(crate) fn merge<T>(items: Vec<T>, key: impl Fn(&T) -> Option<MergeKey>) -> Vec<T> {
    let mut seen = HashSet::new();
    let keep: Vec<bool> = items
        .iter()
        .rev()
        .map(|item| match key(item) {
            Some(key) => seen.insert(key),
            None => true,
        })
        .collect();
    items
        .into_iter()
        .zip(keep.into_iter().rev())
        .filter_map(|(item, keep)| keep.then_some(item))
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    #[test]
    fn messages_are_id_type_data_and_at() {
        let message = RealtimeMessage {
            id: "cursor".into(),
            event: RealtimeEvent::PostCreated(PostCreatedData {
                post_id: id(1),
                group_id: id(2),
                author_id: id(3),
            }),
            at: OffsetDateTime::from_unix_timestamp(1_798_761_600).unwrap(),
        };

        let json = serde_json::to_value(&message).unwrap();

        assert_eq!(
            json,
            json!({
                "id": "cursor",
                "type": "post.created",
                "data": {
                    "postId": id(1), "groupId": id(2), "authorId": id(3),
                },
                "at": "2027-01-01T00:00:00Z",
            })
        );
        let keys: Vec<&String> = json.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 4);
    }

    #[test]
    fn socket_messages_carry_empty_or_small_data() {
        let at = OffsetDateTime::from_unix_timestamp(0).unwrap();
        let message = |event| {
            serde_json::to_value(RealtimeMessage {
                id: "c".into(),
                event,
                at,
            })
        };

        assert_eq!(
            message(RealtimeEvent::Resync(EmptyData {})).unwrap()["data"],
            json!({})
        );
        assert_eq!(
            message(RealtimeEvent::Ready(ReadyData {
                heartbeat_seconds: 25
            }))
            .unwrap()["data"],
            json!({"heartbeatSeconds": 25})
        );
        assert_eq!(
            message(RealtimeEvent::Heartbeat(EmptyData {})).unwrap()["type"],
            "heartbeat"
        );
    }

    #[test]
    fn ephemeral_messages_are_one_text_that_each_socket_gives_its_cursor() {
        let at = OffsetDateTime::from_unix_timestamp(1_798_761_600).unwrap();
        let event = RealtimeEvent::TypingStarted(TypingData {
            conversation_id: id(1),
            user_id: id(2),
        });
        let text = ephemeral(event.clone(), at);

        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&text).unwrap(),
            json!({
                "type": "typing.started",
                "data": {"conversationId": id(1), "userId": id(2)},
                "at": "2027-01-01T00:00:00Z",
            })
        );
        let sent = with_cursor("cursor-7", &text);
        let whole = serde_json::to_value(RealtimeMessage {
            id: "cursor-7".into(),
            event,
            at,
        })
        .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&sent).unwrap(),
            whole
        );
        assert!(sent.as_str().starts_with(r#"{"id":"cursor-7","#));
    }

    #[test]
    fn presence_messages_say_who_and_whether_active() {
        let at = OffsetDateTime::from_unix_timestamp(0).unwrap();
        let person = |n, active| PersonPresence {
            user_id: id(n),
            active,
        };
        let answer = ephemeral(
            RealtimeEvent::Presence(PresenceData {
                people: vec![person(1, true), person(2, false)],
            }),
            at,
        );
        let changed = ephemeral(RealtimeEvent::PresenceChanged(person(3, false)), at);

        let answer: serde_json::Value = serde_json::from_str(&answer).unwrap();
        assert_eq!(answer["type"], "presence");
        assert_eq!(
            answer["data"],
            json!({"people": [
                {"userId": id(1), "active": true},
                {"userId": id(2), "active": false},
            ]})
        );
        let changed: serde_json::Value = serde_json::from_str(&changed).unwrap();
        assert_eq!(changed["type"], "presence.changed");
        assert_eq!(changed["data"], json!({"userId": id(3), "active": false}));
    }

    #[test]
    fn client_messages_are_type_and_data() {
        let read =
            |value: serde_json::Value| serde_json::from_value::<RealtimeClientMessage>(value);

        assert_eq!(
            read(json!({"type": "typing.start", "data": {"conversationId": id(1)}})).unwrap(),
            RealtimeClientMessage::TypingStart(TypingSignalData {
                conversation_id: id(1)
            })
        );
        assert_eq!(
            read(json!({"type": "typing.stop", "data": {"conversationId": id(1)}})).unwrap(),
            RealtimeClientMessage::TypingStop(TypingSignalData {
                conversation_id: id(1)
            })
        );
        assert_eq!(
            read(json!({"type": "presence.set", "data": {"active": true}})).unwrap(),
            RealtimeClientMessage::PresenceSet(PresenceSetData { active: true })
        );
        assert_eq!(
            read(json!({"type": "presence.watch", "data": {"userIds": [id(2), id(3)]}})).unwrap(),
            RealtimeClientMessage::PresenceWatch(PresenceWatchData {
                user_ids: vec![id(2), id(3)]
            })
        );
        // Extra fields are ignored, so newer clients can add some.
        assert!(
            read(json!({"type": "presence.set", "data": {"active": false, "why": "hidden"}}))
                .is_ok()
        );
        for bad in [
            json!({"type": "typing.begin", "data": {"conversationId": id(1)}}),
            json!({"type": "typing.start", "data": {"conversationId": "nope"}}),
            json!({"type": "typing.start"}),
            json!({"type": "presence.set", "data": {"active": "yes"}}),
            json!({"type": "presence.watch", "data": {"userIds": [id(2), 7]}}),
            json!({"data": {"active": true}}),
            json!([]),
        ] {
            assert!(read(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn changes_round_trip_through_their_columns() {
        let changes = [
            Change::PostCreated {
                post_id: id(1),
                author_id: id(2),
            },
            Change::CommentCreated {
                comment_id: id(3),
                post_id: id(1),
                parent_id: None,
                author_id: id(2),
            },
            Change::ReactionsChanged {
                post_id: id(1),
                comment_id: Some(id(3)),
            },
            Change::MembershipChanged {
                group_id: id(4),
                role: Some(GroupRole::Moderator),
            },
            Change::NotificationCreated {
                notification_id: id(5),
                kind: NotificationKind::CommentReply,
            },
            Change::MessageCreated { message_id: id(6) },
            Change::MessageDeleted {
                message_id: id(6),
                seq: 12,
                deleted_at: OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap(),
                removed_by_moderator: true,
            },
            Change::MessageUpdated { message_id: id(6) },
            Change::MessageReactionsChanged { message_id: id(6) },
            Change::MessageOwnReactionChanged {
                conversation_id: id(7),
                message_id: id(6),
            },
            Change::ConversationUpdated {},
            Change::ConversationMembershipChanged {
                conversation_id: id(7),
                role: Some(ChatRole::Admin),
            },
            Change::ConversationMembershipChanged {
                conversation_id: id(7),
                role: None,
            },
        ];

        for change in changes {
            let (kind, data) = change.clone().into_columns();
            assert_eq!(Change::from_columns(&kind, data), Some(change));
        }
        let (kind, data) = Change::PostCreated {
            post_id: id(1),
            author_id: id(2),
        }
        .into_columns();
        assert_eq!(kind, "post.created");
        assert_eq!(data, json!({"postId": id(1), "authorId": id(2)}));
    }

    #[test]
    fn unknown_kinds_are_not_changes() {
        assert_eq!(Change::from_columns("post.exploded", json!({})), None);
        assert_eq!(Change::from_columns("post.created", json!({})), None);
    }

    #[test]
    fn only_the_last_of_each_count_change_is_kept() {
        let seen = |post| Change::SeenChanged { post_id: id(post) };
        let reactions = |post, comment: Option<u128>| Change::ReactionsChanged {
            post_id: id(post),
            comment_id: comment.map(id),
        };
        let created = |post| Change::PostCreated {
            post_id: id(post),
            author_id: id(9),
        };
        let items = vec![
            (1, seen(1)),
            (2, created(2)),
            (3, reactions(1, None)),
            (4, seen(1)),
            (5, reactions(1, Some(7))),
            (6, created(2)),
            (7, reactions(1, None)),
            (8, seen(2)),
            (9, Change::PollChanged { post_id: id(1) }),
            (10, Change::PollChanged { post_id: id(1) }),
        ];

        let kept: Vec<i32> = merge(items, |(_, change)| change.merge_key(Scope::Group(id(8))))
            .into_iter()
            .map(|(n, _)| n)
            .collect();

        assert_eq!(kept, [2, 4, 5, 6, 7, 8, 10]);
    }

    #[test]
    fn chat_edits_and_reactions_merge_per_message_and_own_reactions_per_person() {
        let conversation = Scope::Conversation(id(50));
        let updated = |message| Change::MessageUpdated {
            message_id: id(message),
        };
        let counts = |message| Change::MessageReactionsChanged {
            message_id: id(message),
        };
        let own = |message| Change::MessageOwnReactionChanged {
            conversation_id: id(50),
            message_id: id(message),
        };
        let items = vec![
            (1, conversation, updated(1)),
            (2, conversation, counts(1)),
            (3, Scope::Person(id(7)), own(1)),
            (4, Scope::Person(id(8)), own(1)),
            (5, conversation, updated(2)),
            (
                6,
                conversation,
                Change::MessageCreated { message_id: id(3) },
            ),
            (7, conversation, updated(1)),
            (8, conversation, counts(1)),
            (9, Scope::Person(id(7)), own(1)),
            (10, Scope::Person(id(7)), own(2)),
            (
                11,
                conversation,
                Change::MessageDeleted {
                    message_id: id(1),
                    seq: 1,
                    deleted_at: OffsetDateTime::from_unix_timestamp(0).unwrap(),
                    removed_by_moderator: false,
                },
            ),
            (
                12,
                conversation,
                Change::MessageCreated { message_id: id(3) },
            ),
        ];

        let kept: Vec<i32> = merge(items, |(_, scope, change)| change.merge_key(*scope))
            .into_iter()
            .map(|(n, _, _)| n)
            .collect();

        assert_eq!(kept, [4, 5, 6, 7, 8, 9, 10, 11, 12]);
    }
}
