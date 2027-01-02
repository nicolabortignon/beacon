//! The dispatcher: numbers what writers put in the outbox, and delivers it.
//!
//! One task per server ([`run`]), woken by writers after they commit and every second:
//! 1. **Sequence.** Move committed outbox rows into `realtime_events`, numbered from
//!    `realtime_state.last_id`, which stays locked until the move commits. Numbers therefore
//!    become visible strictly in order, however the writers' commits interleaved.
//! 2. **Deliver.** Read the events after the last one delivered and [`prepare`] them: merge
//!    count changes, read the counts (and chat messages) as they are now, drop events about what
//!    has since been deleted, and work out who may receive each one with the policy REST uses.
//!    Then route them into the queues of the connected sockets.
//!
//! A post's or comment's count changes wait in the outbox while its counts were numbered within
//! [`super::Limits::count_window`], then go as one (see [`sequence`]).
//!
//! Every few seconds it also checks the sessions of the connected sockets, and every minute it
//! deletes events older than [`RETENTION`].

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use axum::extract::ws::Utf8Bytes;
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use super::cursor::{CursorKey, Position};
use super::events::{
    AnnouncementAcknowledgedData, AnnouncementEndedData, AnnouncementPublishedData, Change,
    CommentChangedData, CommentCreatedData, CommentDeletedData, ConversationMembershipChangedData,
    ConversationUpdatedData, MembershipChangedData, MergeKey, MessageCreatedData,
    MessageDeletedData, MessageOwnReactionChangedData, MessageReactionsChangedData,
    MessageUpdatedData, NotificationCreatedData, PollChangedData, PollOptionCount, PostChangedData,
    PostCreatedData, ReactionsChangedData, RealtimeEvent, RealtimeMessage, Scope, SeenChangedData,
    merge,
};
use super::hub::{Audience, Outgoing, Prepared, Realtime};
use crate::chat::messages::Delivered;
use crate::chat::{self, ChatRole};
use crate::engagement::ReactionType;
use crate::groups::{GroupPosting, GroupPrivacy, GroupRole};
use crate::policy::{self, Actor, GroupFacts, sql_comment_listed};
use crate::users::{OrgRole, UserSummary};
use crate::{AppState, comments, notifications, polls, reactions, views};

/// How often the dispatcher looks for events when nothing wakes it.
pub const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// Events sequenced, read or replayed at a time.
pub(crate) const BATCH: i64 = 500;
const BATCH_SIZE: usize = BATCH as usize;
/// How long events are kept for replay.
pub const RETENTION: Duration = Duration::from_secs(15 * 60);
/// How often old events are deleted.
const PRUNE_EVERY: Duration = Duration::from_secs(60);
/// Longest wait between attempts while the database fails.
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);

/// Adds `changes` to the outbox, in the caller's transaction, in order. Call
/// [`Realtime::wake`] once it has committed.
pub(crate) async fn emit(
    conn: &mut PgConnection,
    changes: impl IntoIterator<Item = (Scope, Change)>,
) -> Result<(), sqlx::Error> {
    let (mut groups, mut users, mut conversations, mut kinds, mut data) =
        (vec![], vec![], vec![], vec![], vec![]);
    for (scope, change) in changes {
        let (group, user, conversation) = columns(scope);
        let (kind, payload) = change.into_columns();
        groups.push(group);
        users.push(user);
        conversations.push(conversation);
        kinds.push(kind);
        data.push(payload);
    }
    if kinds.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "insert into realtime_outbox (group_id, user_id, conversation_id, kind, data) \
         select group_id, user_id, conversation_id, kind, data \
         from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::jsonb[]) \
             with ordinality as change (group_id, user_id, conversation_id, kind, data, n) \
         order by n",
    )
    .bind(groups)
    .bind(users)
    .bind(conversations)
    .bind(kinds)
    .bind(data)
    .execute(conn)
    .await
    .map(drop)
}

/// A scope as the outbox's and the stream's columns: `group_id`, `user_id`, `conversation_id`.
fn columns(scope: Scope) -> (Option<Uuid>, Option<Uuid>, Option<Uuid>) {
    match scope {
        Scope::Group(group) => (Some(group), None, None),
        Scope::Person(user) => (None, Some(user), None),
        Scope::Conversation(conversation) => (None, None, Some(conversation)),
    }
}

/// An event as the stream keeps it.
#[derive(Debug, Clone)]
pub(crate) struct StoredEvent {
    pub id: i64,
    pub scope: Scope,
    pub change: Change,
    /// When the change was made.
    pub occurred_at: OffsetDateTime,
    /// When it was numbered.
    pub created_at: OffsetDateTime,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    id: i64,
    group_id: Option<Uuid>,
    user_id: Option<Uuid>,
    conversation_id: Option<Uuid>,
    kind: String,
    data: serde_json::Value,
    occurred_at: OffsetDateTime,
    created_at: OffsetDateTime,
}

impl StoredEvent {
    /// What it may be merged on with later events, if anything.
    pub(crate) fn merge_key(&self) -> Option<MergeKey> {
        self.change.merge_key(self.scope)
    }
}

impl EventRow {
    fn into_event(self) -> Option<StoredEvent> {
        let scope = match (self.group_id, self.user_id, self.conversation_id) {
            (Some(group), None, None) => Scope::Group(group),
            (None, Some(user), None) => Scope::Person(user),
            (None, None, Some(conversation)) => Scope::Conversation(conversation),
            _ => return None,
        };
        let Some(change) = Change::from_columns(&self.kind, self.data) else {
            tracing::warn!(
                id = self.id,
                kind = self.kind,
                "skipping an unknown realtime event"
            );
            return None;
        };
        Some(StoredEvent {
            id: self.id,
            scope,
            change,
            occurred_at: self.occurred_at,
            created_at: self.created_at,
        })
    }
}

#[derive(sqlx::FromRow)]
struct OutboxRow {
    group_id: Option<Uuid>,
    user_id: Option<Uuid>,
    conversation_id: Option<Uuid>,
    kind: String,
    data: serde_json::Value,
    created_at: OffsetDateTime,
}

impl OutboxRow {
    /// What it's merged on when it's a count change that [`Change::coalesces`].
    fn coalesce_key(&self) -> Option<MergeKey> {
        if !super::events::COALESCED_KINDS.contains(&self.kind.as_str()) {
            return None;
        }
        let scope = match (self.group_id, self.user_id, self.conversation_id) {
            (Some(group), None, None) => Scope::Group(group),
            (None, Some(user), None) => Scope::Person(user),
            (None, None, Some(conversation)) => Scope::Conversation(conversation),
            _ => return None,
        };
        let change = Change::from_columns(&self.kind, self.data.clone())?;
        change
            .coalesces()
            .then(|| change.merge_key(scope))
            .flatten()
    }
}

/// Moves up to [`BATCH`] committed outbox rows into the stream, numbered in order. Returns how
/// many left the outbox.
///
/// Count changes that [`Change::coalesces`] are held back by `window` (B1 of the load test:
/// they were nearly every message sent). One about a post or comment whose counts were numbered
/// less than `window` ago stays in the outbox, where nothing has a position yet, so no cursor can
/// pass it (holding a numbered event back while later ones went out would let a client resume
/// after it and never hear it). Other rows go past it. Once `window` has passed, the next pass
/// numbers one event for everything held about that post or comment, the last change's, and
/// deletes the rest: its counts are read on delivery, after all of them committed, so the latest
/// counts win. Changes about the same thing in one pass are numbered once in the same way. The
/// window is judged by the database's clock against `realtime_events.created_at`, so replicas
/// share it. A zero `window` numbers everything as it comes.
pub(crate) async fn sequence(db: &PgPool, window: Duration) -> Result<usize, sqlx::Error> {
    let mut tx = db.begin().await?;
    let moved: Vec<OutboxRow> = sqlx::query_as(
        "with moved as ( \
             delete from realtime_outbox where id in ( \
                 select o.id from realtime_outbox o \
                 where not exists ( \
                     select from realtime_events e \
                     where $2 > 0 and e.created_at > now() - make_interval(secs => $2) \
                       and e.kind = any($3) and e.kind = o.kind and e.data = o.data \
                       and e.group_id is not distinct from o.group_id \
                       and e.conversation_id is not distinct from o.conversation_id) \
                 order by o.id limit $1 for update of o skip locked) \
             returning id, group_id, user_id, conversation_id, kind, data, created_at) \
         select group_id, user_id, conversation_id, kind, data, created_at from moved order by id",
    )
    .bind(BATCH)
    .bind(window.as_secs_f64())
    .bind(super::events::COALESCED_KINDS)
    .fetch_all(&mut *tx)
    .await?;
    if moved.is_empty() {
        tx.rollback().await?;
        return Ok(0);
    }
    let moved_len = moved.len();
    let moved = if window.is_zero() {
        moved
    } else {
        merge(moved, OutboxRow::coalesce_key)
    };
    let count = i64::try_from(moved.len()).expect("a batch fits");
    // Held until this commits, so numbers are committed in the order they're given.
    let last: i64 =
        sqlx::query_scalar("update realtime_state set last_id = last_id + $1 returning last_id")
            .bind(count)
            .fetch_one(&mut *tx)
            .await?;
    let ids: Vec<i64> = (last - count + 1..=last).collect();
    let (mut groups, mut users, mut conversations, mut kinds, mut data, mut occurred) =
        (vec![], vec![], vec![], vec![], vec![], vec![]);
    for row in moved {
        groups.push(row.group_id);
        users.push(row.user_id);
        conversations.push(row.conversation_id);
        kinds.push(row.kind);
        data.push(row.data);
        occurred.push(row.created_at);
    }
    sqlx::query(
        "insert into realtime_events \
             (id, group_id, user_id, conversation_id, kind, data, occurred_at) \
         select * from unnest($1::int8[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[], \
                              $6::jsonb[], $7::timestamptz[])",
    )
    .bind(ids)
    .bind(groups)
    .bind(users)
    .bind(conversations)
    .bind(kinds)
    .bind(data)
    .bind(occurred)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(moved_len)
}

/// Up to [`BATCH`] events after `after` (and up to `upto`, if given), in order. Rows this server
/// can't read are skipped.
pub(crate) async fn read(
    db: &PgPool,
    after: i64,
    upto: Option<i64>,
) -> Result<(Vec<StoredEvent>, Option<i64>), sqlx::Error> {
    let rows: Vec<EventRow> = sqlx::query_as(
        "select id, group_id, user_id, conversation_id, kind, data, occurred_at, created_at \
         from realtime_events \
         where id > $1 and ($2::int8 is null or id <= $2) order by id limit $3",
    )
    .bind(after)
    .bind(upto)
    .bind(BATCH)
    .fetch_all(db)
    .await?;
    let last = rows.last().map(|row| row.id);
    Ok((
        rows.into_iter().filter_map(EventRow::into_event).collect(),
        last,
    ))
}

#[derive(sqlx::FromRow)]
struct GroupRow {
    id: Uuid,
    #[sqlx(try_from = "String")]
    privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    posting: GroupPosting,
    is_company: bool,
    archived: bool,
    deleted: bool,
}

/// A recipient's membership of a conversation, as delivery needs it.
#[derive(Debug, Clone, Copy)]
struct ChatMembership {
    role: ChatRole,
    /// They see messages numbered above this.
    history_from: i64,
    /// The conversation's last message when they joined: `message.created` reaches them only for
    /// messages after it, even when their history reaches further back (it was shared with them).
    joined_seq: i64,
    /// Nothing about the conversation from before this reaches them.
    joined_at: OffsetDateTime,
}

/// What delivering a batch needs to know, read in a fixed number of queries.
#[derive(Default)]
struct Facts {
    groups: HashMap<Uuid, GroupFacts>,
    /// The recipients who are still active, with their organisation role.
    people: HashMap<Uuid, OrgRole>,
    roles: HashMap<(Uuid, Uuid), GroupRole>,
    live_posts: HashSet<Uuid>,
    live_comments: HashSet<Uuid>,
    post_reactions: HashMap<Uuid, crate::engagement::ReactionSummary>,
    /// The last people to react to the reacted posts that anyone still reacts to.
    post_faces: HashMap<Uuid, Vec<UserSummary>>,
    comment_reactions: HashMap<Uuid, crate::engagement::ReactionSummary>,
    comment_counts: HashMap<Uuid, i64>,
    seen_counts: HashMap<Uuid, i64>,
    polls: HashMap<Uuid, polls::PollResults>,
    /// The notifications that still show to their recipients.
    showing_notifications: HashSet<Uuid>,
    /// The recipients' memberships of the batch's conversations (those of conversation events,
    /// and those person events are about).
    chat_members: HashMap<(Uuid, Uuid), ChatMembership>,
    /// The chat messages events are about, as they are now, with their numbers.
    messages: HashMap<Uuid, Delivered>,
    /// People's own reactions to messages, by message and person, for
    /// `message.own_reaction.changed`.
    own_reactions: HashMap<(Uuid, Uuid), ReactionType>,
}

impl Facts {
    async fn read(
        db: &PgPool,
        events: &[StoredEvent],
        recipients: &[Uuid],
    ) -> anyhow::Result<Self> {
        let mut groups = HashSet::new();
        let mut posts = HashSet::new();
        let mut comments = HashSet::new();
        let mut reacted_posts = HashSet::new();
        let mut reacted_comments = HashSet::new();
        let mut counted_posts = HashSet::new();
        let mut seen_posts = HashSet::new();
        let mut poll_posts = HashSet::new();
        let mut notified = Vec::new();
        let mut conversations = HashSet::new();
        let mut messages = HashSet::new();
        let mut own_reactions = Vec::new();
        for event in events {
            match event.scope {
                Scope::Group(group) => {
                    groups.insert(group);
                }
                Scope::Conversation(conversation) => {
                    conversations.insert(conversation);
                }
                Scope::Person(_) => {}
            }
            match event.change {
                Change::PostCreated { post_id, .. } | Change::PostUpdated { post_id } => {
                    posts.insert(post_id);
                }
                Change::PostDeleted { .. }
                | Change::MembershipChanged { .. }
                | Change::AnnouncementPublished { .. }
                | Change::AnnouncementEnded { .. }
                | Change::AnnouncementAcknowledged { .. } => {}
                Change::CommentCreated {
                    comment_id,
                    post_id,
                    ..
                } => {
                    posts.insert(post_id);
                    comments.insert(comment_id);
                    counted_posts.insert(post_id);
                }
                Change::CommentUpdated {
                    comment_id,
                    post_id,
                } => {
                    posts.insert(post_id);
                    comments.insert(comment_id);
                }
                Change::CommentDeleted { post_id, .. } => {
                    posts.insert(post_id);
                    counted_posts.insert(post_id);
                }
                Change::ReactionsChanged {
                    post_id,
                    comment_id,
                } => {
                    posts.insert(post_id);
                    match comment_id {
                        Some(comment) => {
                            comments.insert(comment);
                            reacted_comments.insert(comment);
                        }
                        None => {
                            reacted_posts.insert(post_id);
                        }
                    }
                }
                Change::PollChanged { post_id } => {
                    posts.insert(post_id);
                    poll_posts.insert(post_id);
                }
                Change::SeenChanged { post_id } => {
                    posts.insert(post_id);
                    seen_posts.insert(post_id);
                }
                Change::NotificationCreated {
                    notification_id, ..
                } => notified.push(notification_id),
                Change::MessageCreated { message_id }
                | Change::MessageUpdated { message_id }
                | Change::MessageReactionsChanged { message_id } => {
                    messages.insert(message_id);
                }
                Change::MessageOwnReactionChanged {
                    conversation_id,
                    message_id,
                } => {
                    messages.insert(message_id);
                    // About a conversation: its membership is read with the others'.
                    conversations.insert(conversation_id);
                    if let Scope::Person(person) = event.scope {
                        own_reactions.push((message_id, person));
                    }
                }
                Change::MessageDeleted { .. }
                | Change::ConversationUpdated {}
                | Change::ConversationMembershipChanged { .. } => {}
            }
        }
        let list = |set: HashSet<Uuid>| set.into_iter().collect::<Vec<_>>();
        let (groups, posts, comments) = (list(groups), list(posts), list(comments));

        let mut facts = Self::default();
        // One moment for the whole batch, so counts and faces (and everything else) agree.
        let mut snapshot = db.begin_with(crate::db::READ_SNAPSHOT).await?;
        let conn = &mut *snapshot;
        let people: Vec<(Uuid, String)> = sqlx::query_as(
            "select id, org_role from users \
             where id = any($1) and status = 'active' and not is_sample",
        )
        .bind(recipients)
        .fetch_all(&mut *conn)
        .await?;
        for (id, role) in people {
            facts
                .people
                .insert(id, OrgRole::try_from(role).map_err(anyhow::Error::msg)?);
        }
        if !groups.is_empty() {
            let rows: Vec<GroupRow> = sqlx::query_as(
                "select id, privacy, posting, is_company, archived_at is not null as archived, \
                        deleted_at is not null as deleted \
                 from groups where id = any($1)",
            )
            .bind(&groups)
            .fetch_all(&mut *conn)
            .await?;
            for row in rows {
                facts.groups.insert(
                    row.id,
                    GroupFacts {
                        privacy: row.privacy,
                        posting: row.posting,
                        is_company: row.is_company,
                        archived: row.archived,
                        deleted: row.deleted,
                    },
                );
            }
            let roles: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
                "select group_id, user_id, role from group_members \
                 where group_id = any($1) and user_id = any($2)",
            )
            .bind(&groups)
            .bind(recipients)
            .fetch_all(&mut *conn)
            .await?;
            for (group, user, role) in roles {
                let role = GroupRole::try_from(role).map_err(anyhow::Error::msg)?;
                facts.roles.insert((group, user), role);
            }
        }
        if !posts.is_empty() {
            facts.live_posts = sqlx::query_scalar(
                "select id from posts where id = any($1) and deleted_at is null",
            )
            .bind(&posts)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
        }
        if !comments.is_empty() {
            // A reply is gone once its thread's top-level comment is, unless a moderator removed
            // that: its replies stay, under its tombstone.
            facts.live_comments = sqlx::query_scalar(concat!(
                "select c.id from comments c left join comments t on t.id = c.parent_id \
                 where c.id = any($1) and c.deleted_at is null and ",
                sql_comment_listed!("t")
            ))
            .bind(&comments)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
        }
        // Nobody's own reaction: the nil ID never reacted.
        facts.post_reactions =
            reactions::for_posts(&mut *conn, &list(reacted_posts), Uuid::nil()).await?;
        let still_reacted: Vec<Uuid> = facts.post_reactions.keys().copied().collect();
        facts.post_faces = reactions::recent_for_posts(&mut *conn, &still_reacted).await?;
        facts.comment_reactions =
            reactions::for_comments(&mut *conn, &list(reacted_comments), Uuid::nil()).await?;
        facts.comment_counts = comments::counts(&mut *conn, &list(counted_posts)).await?;
        facts.seen_counts = views::counts(&mut *conn, &list(seen_posts)).await?;
        facts.polls = polls::results(&mut *conn, &list(poll_posts)).await?;
        facts.showing_notifications = notifications::showing(&mut *conn, &notified).await?;
        if !conversations.is_empty() {
            let rows: Vec<(Uuid, Uuid, String, i64, i64, OffsetDateTime)> = sqlx::query_as(
                "select conversation_id, user_id, role, history_from, joined_seq, joined_at \
                 from conversation_members \
                 where conversation_id = any($1) and user_id = any($2)",
            )
            .bind(list(conversations))
            .bind(recipients)
            .fetch_all(&mut *conn)
            .await?;
            for (conversation, user, role, history_from, joined_seq, joined_at) in rows {
                let role = ChatRole::try_from(role).map_err(anyhow::Error::msg)?;
                facts.chat_members.insert(
                    (conversation, user),
                    ChatMembership {
                        role,
                        history_from,
                        joined_seq,
                        joined_at,
                    },
                );
            }
        }
        facts.messages = chat::messages::for_delivery(&mut *conn, &list(messages)).await?;
        facts.own_reactions = reactions::own_on_messages(&mut *conn, &own_reactions).await?;
        snapshot.commit().await?;
        Ok(facts)
    }
}

/// Turns stored events into messages for `recipients` (the people who may get them: those
/// connected, or the one replaying): merges count changes, reads counts as they are now, drops
/// events about what has since been deleted, and works out who among the recipients may
/// receive each one now. Events nobody may receive are left out.
pub(crate) async fn prepare(
    db: &PgPool,
    key: &CursorKey,
    events: Vec<StoredEvent>,
    recipients: &[Uuid],
) -> anyhow::Result<Vec<Prepared>> {
    if events.is_empty() || recipients.is_empty() {
        return Ok(Vec::new());
    }
    let events = merge(events, StoredEvent::merge_key);
    let facts = Facts::read(db, &events, recipients).await?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let mut prepared = Vec::with_capacity(events.len());
    for event in events {
        // The database's clock and this server's may differ: an event is never sealed as
        // newer than now here, so cursors are judged by one clock, and a fast database clock
        // can't make them look ahead of the stream.
        let position = Position {
            id: event.id,
            at: event.created_at.unix_timestamp().min(now),
        };
        // Usually one text for everyone; a reply whose quote some recipients can't see has two,
        // at the same position, for audiences that don't overlap.
        for (audience, message) in deliveries(&facts, &event) {
            let text = serde_json::to_string(&RealtimeMessage {
                id: key.seal(position),
                event: message,
                at: event.occurred_at,
            })
            .expect("messages serialize");
            prepared.push(Prepared {
                outgoing: Outgoing {
                    position,
                    text: Utf8Bytes::from(text),
                },
                audience,
                merge: event.merge_key(),
            });
        }
    }
    Ok(prepared)
}

/// What `event` says and to whom among the recipients: nothing when nobody may receive it or
/// what it's about is gone; one message for everyone who may receive it; or, for a reply whose
/// quoted message is outside some recipients' history, two: the quote for those who see it, and
/// `unavailable` for the rest ([`policy::quote_state`]), decided from facts already loaded.
fn deliveries(facts: &Facts, event: &StoredEvent) -> Vec<(Audience, RealtimeEvent)> {
    if let (Scope::Conversation(conversation_id), Change::MessageCreated { message_id }) =
        (event.scope, &event.change)
    {
        return message_created(facts, conversation_id, *message_id);
    }
    let Some(audience) = audience(facts, event) else {
        return Vec::new();
    };
    let Some(message) = message(facts, event) else {
        return Vec::new();
    };
    vec![(audience, message)]
}

/// The members among the recipients who may receive an event about `conversation` that happened
/// at `occurred_at`, with their memberships. An event about message number `seq` reaches those
/// whose history includes it ([`policy::see_message`]), whenever they joined: it carries only the
/// message as it is now, which they can read anyway, so a removal or deletion begun before
/// someone was added with the history shared still takes it off their screen. Any other event
/// (a rename, say) reaches only those who had joined when it happened, even replayed.
fn conversation_recipients<'f>(
    facts: &'f Facts,
    conversation: Uuid,
    occurred_at: OffsetDateTime,
    seq: Option<i64>,
) -> impl Iterator<Item = (Uuid, &'f ChatMembership)> + 'f {
    facts.people.keys().filter_map(move |user| {
        let member = facts.chat_members.get(&(conversation, *user));
        policy::receive_conversation_events(member.map(|member| member.role)).then_some(())?;
        let member = member?;
        match seq {
            Some(seq) => policy::see_message(member.history_from, seq),
            None => occurred_at >= member.joined_at,
        }
        .then_some((*user, member))
    })
}

/// `message.created`: the message as it is now (a tombstone if it was deleted meanwhile), to the
/// members who joined before it was numbered and whose history includes it
/// ([`policy::deliver_new_message`]), in at most two versions (see [`deliveries`]).
fn message_created(
    facts: &Facts,
    conversation_id: Uuid,
    message_id: Uuid,
) -> Vec<(Audience, RealtimeEvent)> {
    let Some(delivered) = facts.messages.get(&message_id) else {
        return Vec::new();
    };
    if delivered.message.conversation_id != conversation_id {
        return Vec::new();
    }
    let (mut quoted, mut unquoted) = (HashSet::new(), HashSet::new());
    for &user in facts.people.keys() {
        let member = facts.chat_members.get(&(conversation_id, user));
        if !policy::receive_conversation_events(member.map(|member| member.role)) {
            continue;
        }
        let Some(member) = member else {
            continue;
        };
        // Its number alone decides, not when it was sent: a message numbered after someone
        // joined reaches them even if its send began before they were added, and one numbered
        // before never does, shared history included (they read that in pages).
        if !policy::deliver_new_message(member.history_from, member.joined_seq, delivered.seq) {
            continue;
        }
        let sees_quote = delivered
            .quote_seq
            .is_none_or(|seq| policy::see_message(member.history_from, seq));
        if sees_quote {
            quoted.insert(user);
        } else {
            unquoted.insert(user);
        }
    }
    let version = |history_from: i64| {
        RealtimeEvent::MessageCreated(MessageCreatedData {
            conversation_id,
            message: Box::new(delivered.for_recipient(history_from).into_owned()),
        })
    };
    let mut deliveries = Vec::with_capacity(2);
    if !quoted.is_empty() {
        deliveries.push((Audience::People(quoted), version(0)));
    }
    if !unquoted.is_empty() {
        // Their history starts after the quoted message: any such number gives the same version.
        let after_quote = delivered.quote_seq.unwrap_or(0);
        deliveries.push((Audience::People(unquoted), version(after_quote)));
    }
    deliveries
}

/// Who among the recipients may receive `event` now: the person it's about; whoever may receive
/// the group's events (the rule for reading its posts); or whoever is in the conversation, and
/// for a message, whose history includes it. `None` when nobody.
fn audience(facts: &Facts, event: &StoredEvent) -> Option<Audience> {
    match event.scope {
        Scope::Person(user) => {
            facts.people.contains_key(&user).then_some(())?;
            if let Change::MessageOwnReactionChanged {
                conversation_id,
                message_id,
            } = event.change
            {
                // About a conversation: only while they're a member whose history includes the
                // message, and only if it happened since they joined.
                let member = facts.chat_members.get(&(conversation_id, user));
                let seq = facts.messages.get(&message_id)?.seq;
                let receives = policy::receive_own_conversation_event(
                    member.map(|member| member.role),
                    member.map_or(OffsetDateTime::UNIX_EPOCH, |member| member.joined_at),
                    event.occurred_at,
                ) && member
                    .is_some_and(|member| policy::see_message(member.history_from, seq));
                receives.then_some(())?;
            }
            Some(Audience::Person(user))
        }
        Scope::Group(group) => {
            let group_facts = facts.groups.get(&group)?;
            let people: HashSet<Uuid> = facts
                .people
                .iter()
                .filter(|(user, org_role)| {
                    let actor = Actor {
                        org_role: **org_role,
                        group_role: facts.roles.get(&(group, **user)).copied(),
                    };
                    policy::receive_group_events(group_facts, &actor)
                })
                .map(|(user, _)| *user)
                .collect();
            (!people.is_empty()).then_some(Audience::People(people))
        }
        Scope::Conversation(conversation) => {
            // An event about a message goes to those whose history includes it, whenever they
            // joined; nothing else from before someone joined (a rename, say) reaches them, even
            // replayed (see `conversation_recipients`).
            let seq = match event.change {
                // Decided by its number alone, in `message_created`.
                Change::MessageCreated { .. } => return None,
                Change::MessageUpdated { message_id }
                | Change::MessageReactionsChanged { message_id } => {
                    Some(facts.messages.get(&message_id)?.seq)
                }
                Change::MessageDeleted { seq, .. } => Some(seq),
                _ => None,
            };
            let people: HashSet<Uuid> =
                conversation_recipients(facts, conversation, event.occurred_at, seq)
                    .map(|(user, _)| user)
                    .collect();
            (!people.is_empty()).then_some(Audience::People(people))
        }
    }
}

/// What a stored event says to clients, with the counts as they are now; `None` when what it's
/// about has since been deleted (deletions themselves always go).
fn message(facts: &Facts, event: &StoredEvent) -> Option<RealtimeEvent> {
    let group_id = match event.scope {
        Scope::Group(group) => Some(group),
        Scope::Person(_) => None,
        Scope::Conversation(conversation_id) => {
            return conversation_message(facts, conversation_id, &event.change);
        }
    };
    let live_post = |post: &Uuid| facts.live_posts.contains(post);
    let live_comment = |comment: &Uuid| facts.live_comments.contains(comment);
    Some(match (event.change.clone(), group_id) {
        (Change::MembershipChanged { group_id, role }, None) => {
            RealtimeEvent::MembershipChanged(MembershipChangedData { group_id, role })
        }
        (Change::AnnouncementAcknowledged { announcement_id }, None) => {
            RealtimeEvent::AnnouncementAcknowledged(AnnouncementAcknowledgedData {
                announcement_id,
            })
        }
        (
            Change::NotificationCreated {
                notification_id,
                kind,
            },
            None,
        ) => {
            facts
                .showing_notifications
                .contains(&notification_id)
                .then_some(())?;
            RealtimeEvent::NotificationCreated(NotificationCreatedData {
                notification_id,
                kind,
            })
        }
        (
            Change::ConversationMembershipChanged {
                conversation_id,
                role,
            },
            None,
        ) => RealtimeEvent::ConversationMembershipChanged(ConversationMembershipChangedData {
            conversation_id,
            role,
        }),
        (
            Change::MessageOwnReactionChanged {
                conversation_id,
                message_id,
            },
            None,
        ) => {
            let Scope::Person(person) = event.scope else {
                return None;
            };
            let delivered = live_message(facts, conversation_id, message_id)?;
            RealtimeEvent::MessageOwnReactionChanged(MessageOwnReactionChangedData {
                conversation_id,
                message_id: delivered.message.id,
                reaction: facts.own_reactions.get(&(message_id, person)).copied(),
            })
        }
        (_, None)
        | (
            Change::MembershipChanged { .. }
            | Change::AnnouncementAcknowledged { .. }
            | Change::NotificationCreated { .. }
            | Change::ConversationMembershipChanged { .. }
            | Change::MessageCreated { .. }
            | Change::MessageUpdated { .. }
            | Change::MessageDeleted { .. }
            | Change::MessageReactionsChanged { .. }
            | Change::MessageOwnReactionChanged { .. }
            | Change::ConversationUpdated {},
            Some(_),
        ) => {
            return None;
        }
        (
            Change::AnnouncementPublished {
                announcement_id,
                post_id,
            },
            Some(group_id),
        ) => RealtimeEvent::AnnouncementPublished(AnnouncementPublishedData {
            announcement_id,
            post_id,
            group_id,
        }),
        (
            Change::AnnouncementEnded {
                announcement_id,
                post_id,
                reason,
            },
            Some(group_id),
        ) => RealtimeEvent::AnnouncementEnded(AnnouncementEndedData {
            announcement_id,
            post_id,
            group_id,
            reason,
        }),
        (Change::PostCreated { post_id, author_id }, Some(group_id)) => {
            live_post(&post_id).then_some(())?;
            RealtimeEvent::PostCreated(PostCreatedData {
                post_id,
                group_id,
                author_id,
            })
        }
        (Change::PostUpdated { post_id }, Some(group_id)) => {
            live_post(&post_id).then_some(())?;
            RealtimeEvent::PostUpdated(PostChangedData { post_id, group_id })
        }
        (Change::PostDeleted { post_id }, Some(group_id)) => {
            RealtimeEvent::PostDeleted(PostChangedData { post_id, group_id })
        }
        (
            Change::CommentCreated {
                comment_id,
                post_id,
                parent_id,
                author_id,
            },
            Some(group_id),
        ) => {
            (live_post(&post_id) && live_comment(&comment_id)).then_some(())?;
            RealtimeEvent::CommentCreated(CommentCreatedData {
                comment_id,
                post_id,
                group_id,
                parent_id,
                author_id,
                comment_count: facts.comment_counts.get(&post_id).copied().unwrap_or(0),
            })
        }
        (
            Change::CommentUpdated {
                comment_id,
                post_id,
            },
            Some(group_id),
        ) => {
            (live_post(&post_id) && live_comment(&comment_id)).then_some(())?;
            RealtimeEvent::CommentUpdated(CommentChangedData {
                comment_id,
                post_id,
                group_id,
            })
        }
        (
            Change::CommentDeleted {
                comment_id,
                post_id,
                removed_by_moderator,
            },
            Some(group_id),
        ) => RealtimeEvent::CommentDeleted(CommentDeletedData {
            comment_id,
            post_id,
            group_id,
            comment_count: facts.comment_counts.get(&post_id).copied().unwrap_or(0),
            removed_by_moderator,
        }),
        (
            Change::ReactionsChanged {
                post_id,
                comment_id,
            },
            Some(group_id),
        ) => {
            live_post(&post_id).then_some(())?;
            let (summary, recent) = match comment_id {
                Some(comment) => {
                    live_comment(&comment).then_some(())?;
                    (facts.comment_reactions.get(&comment), None)
                }
                None => (
                    facts.post_reactions.get(&post_id),
                    Some(facts.post_faces.get(&post_id).cloned().unwrap_or_default()),
                ),
            };
            let summary = summary.copied().unwrap_or_default();
            RealtimeEvent::ReactionsChanged(ReactionsChangedData {
                post_id,
                comment_id,
                group_id,
                counts: summary.counts,
                total: summary.total,
                recent,
            })
        }
        (Change::PollChanged { post_id }, Some(group_id)) => {
            live_post(&post_id).then_some(())?;
            let poll = facts.polls.get(&post_id)?;
            RealtimeEvent::PollChanged(PollChangedData {
                post_id,
                group_id,
                options: poll
                    .options
                    .iter()
                    .map(|&(id, vote_count)| PollOptionCount { id, vote_count })
                    .collect(),
                voter_count: poll.voter_count,
                closed_at: poll.closed_at,
            })
        }
        (Change::SeenChanged { post_id }, Some(group_id)) => {
            live_post(&post_id).then_some(())?;
            RealtimeEvent::SeenChanged(SeenChangedData {
                post_id,
                group_id,
                seen_count: facts.seen_counts.get(&post_id).copied().unwrap_or(0),
            })
        }
    })
}

/// Message `message_id` of `conversation_id` as it is now, unless it's gone or deleted.
fn live_message(facts: &Facts, conversation_id: Uuid, message_id: Uuid) -> Option<&Delivered> {
    facts.messages.get(&message_id).filter(|delivered| {
        delivered.message.conversation_id == conversation_id
            && delivered.message.deleted_at.is_none()
    })
}

/// What an event about a conversation says, as it is now: an edit or reactions (`None` once the
/// message is deleted, or if it isn't this conversation's), a deletion, or that the conversation
/// changed. (`message.created` has its own versions: see [`message_created`].)
fn conversation_message(
    facts: &Facts,
    conversation_id: Uuid,
    change: &Change,
) -> Option<RealtimeEvent> {
    match *change {
        Change::MessageUpdated { message_id } => {
            let delivered = live_message(facts, conversation_id, message_id)?;
            Some(RealtimeEvent::MessageUpdated(MessageUpdatedData {
                conversation_id,
                message_id,
                body: delivered.message.body.clone(),
                excerpt: delivered.excerpt.clone(),
                edited_at: delivered.message.edited_at?,
            }))
        }
        Change::MessageReactionsChanged { message_id } => {
            let delivered = live_message(facts, conversation_id, message_id)?;
            Some(RealtimeEvent::MessageReactionsChanged(
                MessageReactionsChangedData {
                    conversation_id,
                    message_id,
                    counts: delivered.message.reactions.counts,
                    total: delivered.message.reactions.total,
                },
            ))
        }
        Change::MessageDeleted {
            message_id,
            deleted_at,
            removed_by_moderator,
            ..
        } => Some(RealtimeEvent::MessageDeleted(MessageDeletedData {
            conversation_id,
            message_id,
            deleted_at,
            removed_by_moderator,
        })),
        Change::ConversationUpdated {} => Some(RealtimeEvent::ConversationUpdated(
            ConversationUpdatedData { conversation_id },
        )),
        _ => None,
    }
}

/// Sequences whatever the outbox holds, then delivers every event after `delivered`, advancing
/// it. A failure leaves `delivered` where it got to, so the next attempt picks up from there.
async fn pump(realtime: &Realtime, db: &PgPool, delivered: &mut i64) -> anyhow::Result<()> {
    let window = realtime.limits().count_window;
    while sequence(db, window).await? == BATCH_SIZE {}
    let key = realtime
        .key()
        .expect("the dispatcher starts the stream first");
    loop {
        let (events, last) = read(db, *delivered, None).await?;
        let Some(last) = last else {
            return Ok(());
        };
        let recipients = realtime.begin_batch(last);
        let prepared = prepare(db, key, events, &recipients).await?;
        realtime.route(&prepared, last);
        *delivered = last;
    }
}

/// Closes the sockets whose sessions have ended since they connected: revoked (a deactivated
/// person's sessions are revoked by a trigger), expired or past their cap, or their person no
/// longer active. The conditions are the session extractor's.
pub(crate) async fn check_sessions(realtime: &Realtime, db: &PgPool) -> Result<(), sqlx::Error> {
    let sessions = realtime.sessions();
    if sessions.is_empty() {
        return Ok(());
    }
    let valid: HashSet<Uuid> = sqlx::query_scalar(concat!(
        "select s.id from sessions s join users u on u.id = s.user_id where s.id = any($1) and ",
        crate::auth::session::sql_session_live!("s"),
        " and u.status = 'active' and not u.is_sample"
    ))
    .bind(&sessions)
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();
    realtime.close_ended(&sessions, &valid);
    // Presence too: someone deactivated (or made a sample person) reads as inactive at once,
    // even through a socket that registered just as `close_user` ran.
    let gone: Vec<Uuid> = sqlx::query_scalar(
        "select id from users where id = any($1) and (status <> 'active' or is_sample)",
    )
    .bind(realtime.people())
    .fetch_all(db)
    .await?;
    if !gone.is_empty() {
        realtime.end_presence(&gone);
    }
    Ok(())
}

/// Deletes events older than [`RETENTION`], of those up to `delivered` (the last event this
/// server has routed), so events the dispatcher hasn't reached, while the database was failing,
/// say, are kept until it has. Returns how many went.
pub async fn prune(db: &PgPool, delivered: i64) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query(
        "delete from realtime_events \
         where created_at < now() - make_interval(secs => $1) and id <= $2",
    )
    .bind(RETENTION.as_secs_f64())
    .bind(delivered)
    .execute(db)
    .await?
    .rows_affected())
}

/// The stream's head and the key that seal cursors.
async fn load_state(db: &PgPool) -> Result<(CursorKey, i64), sqlx::Error> {
    let (last_id, key): (i64, Vec<u8>) =
        sqlx::query_as("select last_id, cursor_key from realtime_state")
            .fetch_one(db)
            .await?;
    let key = CursorKey::new(&key)
        .ok_or_else(|| sqlx::Error::Protocol("realtime_state has a bad cursor key".into()))?;
    Ok((key, last_id))
}

/// The server's dispatcher: starts the stream, then sequences and delivers events until the
/// stream is shut down. Every replica runs one.
pub async fn run(state: AppState, db: PgPool) {
    let realtime = state.realtime().clone();
    let mut delay = POLL_INTERVAL;
    let mut delivered = loop {
        match load_state(&db).await {
            Ok((key, head)) => {
                realtime.start(key, head);
                break head;
            }
            Err(error) => {
                tracing::warn!(%error, retry_in = ?delay, "can't start the realtime stream");
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(MAX_RETRY_DELAY);
            }
        }
    };
    let every = |period: Duration| {
        let mut ticks = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        ticks
    };
    let mut sessions = every(realtime.limits().session_check);
    let mut pruning = every(PRUNE_EVERY);
    let mut failures = 0u32;
    loop {
        match pump(&realtime, &db, &mut delivered).await {
            Ok(()) => failures = 0,
            Err(error) => {
                failures += 1;
                tracing::warn!(
                    error = format!("{error:#}"),
                    "can't deliver realtime events"
                );
            }
        }
        let wait = match failures {
            0 => POLL_INTERVAL,
            n => (POLL_INTERVAL * 2u32.saturating_pow(n.min(5))).min(MAX_RETRY_DELAY),
        };
        tokio::select! {
            () = realtime.stopped() => return,
            () = realtime.woken(), if failures == 0 => {}
            () = tokio::time::sleep(wait) => {}
            _ = sessions.tick() => {
                if let Err(error) = check_sessions(&realtime, &db).await {
                    tracing::warn!(%error, "can't check the sessions of realtime sockets");
                }
            }
            _ = pruning.tick() => {
                if let Err(error) = prune(&db, delivered).await {
                    tracing::warn!(%error, "can't delete old realtime events");
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn person(db: &PgPool, name: &str) -> Uuid {
        sqlx::query_scalar(
            "insert into users (id, email, display_name, org_role) \
             values (uuidv7(), uuidv7() || '@example.com', $1, 'member') returning id",
        )
        .bind(name)
        .fetch_one(db)
        .await
        .unwrap()
    }

    fn stored(id: i64, conversation: Uuid, change: Change) -> StoredEvent {
        let now = OffsetDateTime::now_utc();
        StoredEvent {
            id,
            scope: Scope::Conversation(conversation),
            change,
            occurred_at: now,
            created_at: now,
        }
    }

    /// Each Bellatrix event is prepared once for everyone, but a reply whose quoted message is
    /// outside some recipients' history: that one is prepared twice, at the same position, for
    /// audiences that don't overlap, from the facts already loaded.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn only_a_reply_some_cant_see_the_quote_of_is_prepared_twice(db: PgPool) {
        let (ada, bo, cy) = (
            person(&db, "Ada").await,
            person(&db, "Bo").await,
            person(&db, "Cy").await,
        );
        let conversation = Uuid::now_v7();
        sqlx::query("insert into conversations (id, kind, last_seq) values ($1, 'group', 3)")
            .bind(conversation)
            .execute(&db)
            .await
            .unwrap();
        // Cy joined after the first message, with only new messages.
        for (user, history_from, history) in [
            (ada, 0_i64, "from_start"),
            (bo, 0, "from_start"),
            (cy, 1, "since_joining"),
        ] {
            sqlx::query(
                "insert into conversation_members \
                     (conversation_id, user_id, role, history_from, joined_seq, history, \
                      last_read_seq, joined_at) \
                 values ($1, $2, 'member', $3, $3, $4, $3, now() - interval '1 hour')",
            )
            .bind(conversation)
            .bind(user)
            .bind(history_from)
            .bind(history)
            .execute(&db)
            .await
            .unwrap();
        }
        let (first, second, third) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        for (id, seq, reply_to) in [
            (first, 1_i64, None),
            (second, 2, Some(first)),
            (third, 3, Some(second)),
        ] {
            sqlx::query(
                "insert into chat_messages (id, conversation_id, seq, author_id, body, reply_to_id) \
                 values ($1, $2, $3, $4, 'Hi', $5)",
            )
            .bind(id)
            .bind(conversation)
            .bind(seq)
            .bind(ada)
            .bind(reply_to)
            .execute(&db)
            .await
            .unwrap();
        }
        sqlx::query("update chat_messages set edited_at = now() where id = $1")
            .bind(second)
            .execute(&db)
            .await
            .unwrap();
        let events = vec![
            stored(
                1,
                conversation,
                Change::MessageCreated { message_id: second },
            ),
            stored(
                2,
                conversation,
                Change::MessageCreated { message_id: third },
            ),
            stored(
                3,
                conversation,
                Change::MessageUpdated { message_id: second },
            ),
            stored(
                4,
                conversation,
                Change::MessageReactionsChanged { message_id: second },
            ),
        ];
        let key = CursorKey::new(&[7; 32]).unwrap();

        let prepared = prepare(&db, &key, events, &[ada, bo, cy]).await.unwrap();

        let at = |id: i64| -> Vec<&Prepared> {
            prepared
                .iter()
                .filter(|prepared| prepared.outgoing.position.id == id)
                .collect()
        };
        let people = |prepared: &Prepared| match &prepared.audience {
            Audience::People(people) => {
                let mut people: Vec<Uuid> = people.iter().copied().collect();
                people.sort();
                people
            }
            Audience::Person(person) => vec![*person],
        };
        let sorted = |mut ids: Vec<Uuid>| {
            ids.sort();
            ids
        };
        // The reply to the first message: the quote for Ada and Bo, `unavailable` for Cy.
        let split = at(1);
        assert_eq!(split.len(), 2);
        assert_eq!(people(split[0]), sorted(vec![ada, bo]));
        assert_eq!(people(split[1]), vec![cy]);
        let text = |prepared: &Prepared| -> serde_json::Value {
            serde_json::from_str(prepared.outgoing.text.as_str()).unwrap()
        };
        assert_eq!(
            text(split[0])["data"]["message"]["replyTo"]["id"],
            json(first)
        );
        assert_eq!(
            text(split[1])["data"]["message"]["replyTo"],
            serde_json::json!({"state": "unavailable", "id": null, "author": null,
                               "excerpt": null, "attachmentCount": 0})
        );
        // Everything else once, for everyone.
        for id in 2..=4 {
            let once = at(id);
            assert_eq!(once.len(), 1, "event {id}");
            assert_eq!(people(once[0]), sorted(vec![ada, bo, cy]), "event {id}");
        }
    }

    /// Who among `recipients` each event reaches, by its position, sorted.
    async fn reached(
        db: &PgPool,
        events: Vec<StoredEvent>,
        recipients: &[Uuid],
    ) -> HashMap<i64, Vec<Uuid>> {
        let key = CursorKey::new(&[7; 32]).unwrap();
        let mut reached: HashMap<i64, Vec<Uuid>> = HashMap::new();
        for prepared in prepare(db, &key, events, recipients).await.unwrap() {
            let people = reached.entry(prepared.outgoing.position.id).or_default();
            match prepared.audience {
                Audience::People(found) => people.extend(found),
                Audience::Person(person) => people.push(person),
            }
            people.sort();
        }
        reached
    }

    /// An event about a message reaches every member whose history includes it, even one added
    /// (with the history shared) after it happened: it carries only the message as it is now,
    /// which they can read, so a removal or deletion begun before they were added still takes the
    /// message off their screen. Events about the conversation itself reach only those who were
    /// in it then.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn message_events_reach_newcomers_whose_history_includes_the_message(db: PgPool) {
        let (ada, nia, cy) = (
            person(&db, "Ada").await,
            person(&db, "Nia").await,
            person(&db, "Cy").await,
        );
        let conversation = Uuid::now_v7();
        sqlx::query("insert into conversations (id, kind, last_seq) values ($1, 'group', 3)")
            .bind(conversation)
            .execute(&db)
            .await
            .unwrap();
        // Ada from the start; Nia added just now with the history shared; Cy just now, with only
        // what comes after message 2.
        for (user, history_from, joined_seq, history, joined) in [
            (ada, 0_i64, 0_i64, "from_start", "1 hour"),
            (nia, 0, 3, "shared", "0 seconds"),
            (cy, 2, 2, "since_joining", "0 seconds"),
        ] {
            sqlx::query(
                "insert into conversation_members \
                     (conversation_id, user_id, role, history_from, joined_seq, history, \
                      last_read_seq, joined_at) \
                 values ($1, $2, 'member', $3, $4, $5, 3, now() - $6::interval)",
            )
            .bind(conversation)
            .bind(user)
            .bind(history_from)
            .bind(joined_seq)
            .bind(history)
            .bind(joined)
            .execute(&db)
            .await
            .unwrap();
        }
        let messages = [Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7()];
        for (seq, id) in (1_i64..).zip(messages) {
            sqlx::query(
                "insert into chat_messages (id, conversation_id, seq, author_id, body, edited_at) \
                 values ($1, $2, $3, $4, 'Hi', now())",
            )
            .bind(id)
            .bind(conversation)
            .bind(seq)
            .bind(ada)
            .execute(&db)
            .await
            .unwrap();
        }
        // All of it happened ten minutes ago, before Nia and Cy were added.
        let earlier = |id, change| StoredEvent {
            occurred_at: OffsetDateTime::now_utc() - time::Duration::minutes(10),
            ..stored(id, conversation, change)
        };
        let events = vec![
            earlier(
                1,
                Change::MessageDeleted {
                    message_id: messages[0],
                    seq: 1,
                    deleted_at: OffsetDateTime::now_utc(),
                    removed_by_moderator: true,
                },
            ),
            earlier(
                2,
                Change::MessageUpdated {
                    message_id: messages[1],
                },
            ),
            earlier(
                3,
                Change::MessageReactionsChanged {
                    message_id: messages[2],
                },
            ),
            earlier(4, Change::ConversationUpdated {}),
        ];

        let reached = reached(&db, events, &[ada, nia, cy]).await;

        let sorted = |mut ids: Vec<Uuid>| {
            ids.sort();
            ids
        };
        assert_eq!(reached[&1], sorted(vec![ada, nia]), "the removal");
        assert_eq!(reached[&2], sorted(vec![ada, nia]), "the edit");
        assert_eq!(reached[&3], sorted(vec![ada, nia, cy]), "the reactions");
        assert_eq!(reached[&4], vec![ada], "the conversation's change");
    }

    fn json(id: Uuid) -> serde_json::Value {
        serde_json::json!(id)
    }

    /// The changes numbered so far, in order.
    async fn numbered(db: &PgPool) -> Vec<Change> {
        let rows: Vec<(String, serde_json::Value)> =
            sqlx::query_as("select kind, data from realtime_events order by id")
                .fetch_all(db)
                .await
                .unwrap();
        rows.into_iter()
            .map(|(kind, data)| Change::from_columns(&kind, data).unwrap())
            .collect()
    }

    async fn waiting(db: &PgPool) -> i64 {
        sqlx::query_scalar("select count(*) from realtime_outbox")
            .fetch_one(db)
            .await
            .unwrap()
    }

    /// A post's or comment's count changes wait in the outbox while a count event about it was
    /// numbered within the window, holding up nothing else; once it has passed, the next pass
    /// numbers one event for them all, the last one's. Changes about the same thing in one pass
    /// are numbered once too. With no window, each is numbered as it comes.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn count_changes_wait_out_their_window_before_they_are_numbered(db: PgPool) {
        let (group, post, other, comment, author) = (
            Uuid::now_v7(),
            Uuid::now_v7(),
            Uuid::now_v7(),
            Uuid::now_v7(),
            Uuid::now_v7(),
        );
        let window = Duration::from_secs(60);
        let seen = |post_id| Change::SeenChanged { post_id };
        let reactions = |post_id, comment_id| Change::ReactionsChanged {
            post_id,
            comment_id,
        };
        let created = Change::PostCreated {
            post_id: other,
            author_id: author,
        };
        let updated = Change::PostUpdated { post_id: other };
        let emitted = async |changes: Vec<Change>| {
            let mut conn = db.acquire().await.unwrap();
            emit(
                &mut conn,
                changes
                    .into_iter()
                    .map(|change| (Scope::Group(group), change)),
            )
            .await
            .unwrap();
        };

        emitted(vec![
            seen(post),
            seen(post),
            reactions(post, None),
            created.clone(),
            seen(post),
            reactions(post, Some(comment)),
        ])
        .await;
        assert_eq!(sequence(&db, window).await.unwrap(), 6);
        assert_eq!(
            numbered(&db).await,
            [
                reactions(post, None),
                created,
                seen(post),
                reactions(post, Some(comment)),
            ]
        );
        assert_eq!(waiting(&db).await, 0);

        // Within the window: held, while everything else goes through.
        emitted(vec![
            seen(post),
            reactions(post, Some(comment)),
            updated.clone(),
            seen(other),
            seen(post),
        ])
        .await;
        assert_eq!(sequence(&db, window).await.unwrap(), 2);
        assert_eq!(numbered(&db).await[4..], [updated, seen(other)]);
        assert_eq!(waiting(&db).await, 3);
        assert_eq!(sequence(&db, window).await.unwrap(), 0);

        // Once it has passed: one event for each, where the last change was.
        sqlx::query("update realtime_events set created_at = created_at - interval '2 minutes'")
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(sequence(&db, window).await.unwrap(), 3);
        assert_eq!(
            numbered(&db).await[6..],
            [reactions(post, Some(comment)), seen(post)]
        );
        assert_eq!(waiting(&db).await, 0);

        // No window: each as it comes.
        emitted(vec![seen(post), seen(post)]).await;
        assert_eq!(sequence(&db, Duration::ZERO).await.unwrap(), 2);
        assert_eq!(numbered(&db).await[8..], [seen(post), seen(post)]);
    }
}
