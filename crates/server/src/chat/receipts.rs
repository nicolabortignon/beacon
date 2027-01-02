//! Unread in step, read receipts and the mention marker (Betelgeuse, part 1). See
//! `docs/plans/2027-01-01-betelgeuse-chat-presence.md`, "Unread across devices" to "The mention
//! marker".
//!
//! - **Unread in step.** When a person's "last read" marker moves, their own devices hear
//!   `conversation.read`, with the marker, the unread count and the mention marker read when it's
//!   delivered ([`read_states`]). Sending moves the marker too, but says nothing to the sender's
//!   devices: they already get `message.created`.
//! - **Receipts.** Only a message's author learns who has read it ([`policy::see_receipts`]), and
//!   live only about their newest message: `Conversation.receipt`, and `receipt.changed` when a
//!   reader's marker passes it ([`marker_moved`]). A member counts only for messages sent after
//!   they joined, in their history, while active ([`policy::in_receipt_audience`]), and has seen
//!   one only while they share receipts ([`policy::has_seen`]): nothing says whether someone has
//!   them off. Each member's newest message is kept on their membership (`last_sent_seq`), so a
//!   receipt is two counts over the conversation's 250 or fewer membership rows, and finding the
//!   authors a marker passes reads no messages.
//! - **Mentions.** Sending and editing store who a message mentions ([`record_mentions`]), so the
//!   list says that an unread message mentions you with one index probe
//!   ([`policy::shows_mention`]). Deleting a message forgets them ([`forget_message`]).
//!
//! Nothing here is audited, and nobody is notified: a mention in chat badges the conversation.

use std::collections::HashMap;

use axum::Json;
use axum::extract::Path;
use serde::Serialize;
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use super::actions::{Hold, target};
use super::{MAX_UNREAD, membership};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, Problem};
use crate::photos::PersonPhoto;
use crate::policy::{self, sql_has_seen, sql_in_receipt_audience};
use crate::realtime::{self, Change, Scope};
use crate::users::UserSummary;

/// How far back a deletion looks for its author's newest message left: the conversation's last
/// 1,000 messages. Past that, their receipt is gone until they send again.
pub(crate) const RECENT_MESSAGES: i64 = 1_000;

/// How many of the people who can see the caller's newest message have read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MessageReceipt {
    /// The caller's newest message they can see that isn't deleted.
    pub message_id: Uuid,
    /// Of `audienceCount`, those who have read it and share read receipts.
    #[schema(minimum = 0, maximum = 249)]
    pub seen_count: i64,
    /// The other people in the conversation, with active accounts, who were there when it was
    /// sent: newcomers never count for what came before them.
    #[schema(minimum = 0, maximum = 249)]
    pub audience_count: i64,
}

/// Who has seen one of the caller's messages.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSeenBy {
    /// Those who have read it and share read receipts, by name.
    #[schema(max_items = 249)]
    pub items: Vec<UserSummary>,
    /// Everyone it counts among, as `MessageReceipt.audienceCount`.
    #[schema(minimum = 0, maximum = 249)]
    pub audience_count: i64,
}

/// The receipt of the member `m` (a `conversation_members` row) whose person is `me` (their
/// `users` row), as a lateral join for `concat!`: `receipt_message_id`, `receipt_seen` and
/// `receipt_audience`, all null when they have no message in their history that isn't deleted,
/// or don't share receipts themselves ([`policy::see_receipts`]). Two counts over the
/// conversation's membership rows, read by its primary key.
macro_rules! sql_receipt {
    () => {
        concat!(
            "left join lateral ( \
                 select rmsg.id as receipt_message_id, rn.seen as receipt_seen, \
                        rn.audience as receipt_audience \
                 from chat_messages rmsg \
                 cross join lateral ( \
                     select count(*) filter (where ",
            $crate::policy::sql_in_receipt_audience!("r", "ru", "m.user_id", "rmsg.seq"),
            ") as audience, \
                            count(*) filter (where ",
            $crate::policy::sql_has_seen!("r", "ru", "m.user_id", "rmsg.seq"),
            ") as seen \
                     from conversation_members r join users ru on ru.id = r.user_id \
                     where r.conversation_id = m.conversation_id) rn \
                 where me.share_read_receipts and m.last_sent_seq > m.history_from \
                   and rmsg.conversation_id = m.conversation_id and rmsg.seq = m.last_sent_seq \
                   and rmsg.deleted_at is null) rc on true "
        )
    };
}
pub(crate) use sql_receipt;

/// A receipt as [`sql_receipt!`] reads it.
pub(crate) fn receipt_of(
    message_id: Option<Uuid>,
    seen: Option<i64>,
    audience: Option<i64>,
) -> Option<MessageReceipt> {
    Some(MessageReceipt {
        message_id: message_id?,
        seen_count: seen.unwrap_or(0),
        audience_count: audience.unwrap_or(0),
    })
}

/// Says that `reader`'s marker in `conversation` moved from `old` to `new`: their own devices hear
/// `conversation.read` (with `tell_reader`: marking read, not sending), and, if they share
/// receipts (`shares`), each other member whose newest message the marker passed hears
/// `receipt.changed`. Whoever the marker passes was sent after the reader joined (their marker
/// never starts before that), so the reader counts for it. Call it in the transaction that moved
/// the marker.
pub(crate) async fn marker_moved(
    conn: &mut PgConnection,
    conversation: Uuid,
    reader: Uuid,
    (old, new): (i64, i64),
    shares: bool,
    tell_reader: bool,
) -> Result<(), sqlx::Error> {
    if new <= old {
        return Ok(());
    }
    let authors: Vec<Uuid> = if shares {
        sqlx::query_scalar(
            "select user_id from conversation_members \
             where conversation_id = $1 and user_id <> $2 \
               and last_sent_seq > $3 and last_sent_seq <= $4 \
             order by user_id",
        )
        .bind(conversation)
        .bind(reader)
        .bind(old)
        .bind(new)
        .fetch_all(&mut *conn)
        .await?
    } else {
        Vec::new()
    };
    let read = tell_reader.then_some((
        Scope::Person(reader),
        Change::ConversationRead {
            conversation_id: conversation,
        },
    ));
    let receipts = authors.into_iter().map(|author| {
        (
            Scope::Person(author),
            Change::ReceiptChanged {
                conversation_id: conversation,
            },
        )
    });
    realtime::emit(conn, read.into_iter().chain(receipts)).await
}

/// Writes who message `message` (number `seq`) of `conversation`, sent by `sender`, mentions: the
/// members among `mentioned` (the people its body names) and, for a reply, the quoted message's
/// author if it's in their history ([`policy::record_mention`] and
/// [`policy::record_reply_mention`]). Reads the reply from the message itself.
pub(crate) async fn record_mentions(
    conn: &mut PgConnection,
    conversation: Uuid,
    (message, seq): (Uuid, i64),
    sender: Uuid,
    mentioned: &[Uuid],
) -> Result<(), sqlx::Error> {
    let candidates: Vec<(Uuid, bool, Option<i64>, i64)> = sqlx::query_as(
        "select m.user_id, m.user_id = any($3), q.seq, m.history_from \
         from conversation_members m \
         left join chat_messages reply on reply.id = $2 \
         left join chat_messages q on q.id = reply.reply_to_id \
             and q.conversation_id = m.conversation_id and q.author_id = m.user_id \
         where m.conversation_id = $1 and (m.user_id = any($3) or q.id is not null)",
    )
    .bind(conversation)
    .bind(message)
    .bind(mentioned)
    .fetch_all(&mut *conn)
    .await?;
    let people: Vec<Uuid> = candidates
        .into_iter()
        .filter(|&(user, named, quoted_seq, history_from)| {
            let is_sender = user == sender;
            (named && policy::record_mention(true, is_sender))
                || quoted_seq.is_some_and(|quoted| {
                    policy::record_reply_mention(
                        true,
                        is_sender,
                        policy::see_message(history_from, quoted),
                    )
                })
        })
        .map(|(user, ..)| user)
        .collect();
    if people.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "insert into chat_mentions (message_id, user_id, conversation_id, seq) \
         select $1, person, $2, $3 from unnest($4::uuid[]) as person order by person \
         on conflict do nothing",
    )
    .bind(message)
    .bind(conversation)
    .bind(seq)
    .bind(&people)
    .execute(conn)
    .await
    .map(drop)
}

/// Writes again who an edited message mentions ([`record_mentions`]), as the people in the
/// conversation now.
pub(crate) async fn replace_mentions(
    conn: &mut PgConnection,
    conversation: Uuid,
    message: (Uuid, i64),
    sender: Uuid,
    mentioned: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query("delete from chat_mentions where message_id = $1")
        .bind(message.0)
        .execute(&mut *conn)
        .await?;
    record_mentions(conn, conversation, message, sender, mentioned).await
}

/// Forgets what a deleted message `message` (number `seq`, by `author`) of `conversation` counted
/// for: its mentions go, and if it was its author's newest message, their newest becomes the newest
/// left among the conversation's last [`RECENT_MESSAGES`] (or none), and their devices hear
/// `receipt.changed` about it.
pub(crate) async fn forget_message(
    conn: &mut PgConnection,
    conversation: Uuid,
    (message, seq): (Uuid, i64),
    author: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("delete from chat_mentions where message_id = $1")
        .bind(message)
        .execute(&mut *conn)
        .await?;
    let moved = sqlx::query(
        "update conversation_members m \
         set last_sent_seq = coalesce(( \
             select max(recent.seq) from ( \
                 select seq, author_id, deleted_at from chat_messages \
                 where conversation_id = $1 order by seq desc limit $4) recent \
             where recent.author_id = m.user_id and recent.deleted_at is null), 0) \
         where m.conversation_id = $1 and m.user_id = $2 and m.last_sent_seq = $3",
    )
    .bind(conversation)
    .bind(author)
    .bind(seq)
    .bind(RECENT_MESSAGES)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if moved == 0 {
        return Ok(());
    }
    realtime::emit(
        conn,
        [(
            Scope::Person(author),
            Change::ReceiptChanged {
                conversation_id: conversation,
            },
        )],
    )
    .await
}

/// Where someone stands in a conversation, as `conversation.read` says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ReadState {
    /// The newest message they've read, if it's in their history.
    pub last_read_message_id: Option<Uuid>,
    /// Messages from others after their marker, up to [`MAX_UNREAD`].
    pub unread_count: i64,
    /// An unread message mentions them.
    pub mentioned: bool,
}

/// The read state of each `(person, conversation)` of `pairs` they're a member of, in one query:
/// what `conversation.read` carries, read when it's delivered, as the list reads it.
pub(crate) async fn read_states(
    conn: &mut PgConnection,
    pairs: &[(Uuid, Uuid)],
) -> Result<HashMap<(Uuid, Uuid), ReadState>, sqlx::Error> {
    if pairs.is_empty() {
        return Ok(HashMap::new());
    }
    let (people, conversations): (Vec<Uuid>, Vec<Uuid>) = pairs.iter().copied().unzip();
    let rows: Vec<(Uuid, Uuid, Option<Uuid>, i64, bool)> = sqlx::query_as(concat!(
        "select m.user_id, m.conversation_id, ",
        super::sql_last_read_message_id!(),
        ", ",
        super::sql_unread_count!("$3"),
        ", ",
        policy::sql_mentioned!(),
        " from unnest($1::uuid[], $2::uuid[]) as w (person, conversation) \
         join conversation_members m on m.conversation_id = w.conversation and m.user_id = w.person"
    ))
    .bind(&people)
    .bind(&conversations)
    .bind(MAX_UNREAD)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(person, conversation, last_read, unread_count, mentioned)| {
                (
                    (person, conversation),
                    ReadState {
                        last_read_message_id: last_read,
                        unread_count,
                        mentioned,
                    },
                )
            },
        )
        .collect())
}

/// The receipt of each `(author, conversation)` of `pairs` that has one ([`sql_receipt!`]), in one
/// query: what `receipt.changed` carries, read when it's delivered. Left out: authors who aren't
/// members, don't share receipts, or have no message in their history that isn't deleted.
pub(crate) async fn receipts(
    conn: &mut PgConnection,
    pairs: &[(Uuid, Uuid)],
) -> Result<HashMap<(Uuid, Uuid), MessageReceipt>, sqlx::Error> {
    if pairs.is_empty() {
        return Ok(HashMap::new());
    }
    let (people, conversations): (Vec<Uuid>, Vec<Uuid>) = pairs.iter().copied().unzip();
    let rows: Vec<(Uuid, Uuid, Option<Uuid>, Option<i64>, Option<i64>)> = sqlx::query_as(concat!(
        "select m.user_id, m.conversation_id, rc.receipt_message_id, rc.receipt_seen, \
                    rc.receipt_audience \
             from unnest($1::uuid[], $2::uuid[]) as w (person, conversation) \
             join conversation_members m \
                 on m.conversation_id = w.conversation and m.user_id = w.person \
             join users me on me.id = m.user_id ",
        sql_receipt!(),
        "where rc.receipt_message_id is not null"
    ))
    .bind(&people)
    .bind(&conversations)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(person, conversation, id, seen, audience)| {
            Some(((person, conversation), receipt_of(id, seen, audience)?))
        })
        .collect())
}

/// A member a message counts among, as seen-by lists them.
#[derive(sqlx::FromRow)]
struct ReaderRow {
    id: Uuid,
    display_name: String,
    job_title: Option<String>,
    department: Option<String>,
    #[sqlx(rename = "photo_media_id")]
    photo: Option<PersonPhoto>,
    seen: bool,
}

/// Who has seen a message
///
/// The people who have read one of the caller's own messages, by name, with how many people it
/// counts among (`audienceCount`): the others in the conversation, with active accounts, who were
/// there when it was sent. Only its author sees this, and only while they share read receipts
/// themselves; people who don't share them never show as having seen it, and nothing says who
/// they are. For any of the caller's messages in their history that isn't deleted.
#[utoipa::path(
    get,
    path = "/v1/conversations/{id}/messages/{messageId}/seen-by",
    tag = "chat",
    operation_id = "listMessageSeenBy",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
    ),
    responses(
        (status = 200, description = "Who has seen it.", body = ConversationSeenBy),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: someone else's message, a deleted one, or the caller doesn't share read receipts.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn seen_by(
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
) -> Result<Json<ConversationSeenBy>, ApiError> {
    // One moment, so the people listed and the count agree.
    let mut tx = auth.db.begin_with(crate::db::READ_SNAPSHOT).await?;
    let member = membership(&mut *tx, &id, auth.user.id).await?;
    let target = target(&mut tx, &member, &message_id, auth.user.id, Hold::Read).await?;
    let shares: bool = sqlx::query_scalar("select share_read_receipts from users where id = $1")
        .bind(auth.user.id)
        .fetch_one(&mut *tx)
        .await?;
    policy::see_who_has_seen(Some(member.role), target.facts, shares)?;
    let rows: Vec<ReaderRow> = sqlx::query_as(concat!(
        "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, ",
        sql_has_seen!("r", "u", "$2", "$3"),
        " as seen \
         from conversation_members r join users u on u.id = r.user_id \
         where r.conversation_id = $1 and ",
        sql_in_receipt_audience!("r", "u", "$2", "$3"),
        " order by u.display_name, u.id"
    ))
    .bind(member.conversation)
    .bind(auth.user.id)
    .bind(target.seq)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let audience_count = i64::try_from(rows.len()).unwrap_or(i64::MAX);
    let items = rows
        .into_iter()
        .filter(|row| row.seen)
        .map(|row| UserSummary {
            id: row.id,
            display_name: row.display_name,
            job_title: row.job_title,
            department: row.department,
            photo: row.photo,
        })
        .collect();
    Ok(Json(ConversationSeenBy {
        items,
        audience_count,
    }))
}
