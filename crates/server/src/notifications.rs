//! Notifications (Alnilam): people are told when someone mentions them in a post or a comment,
//! comments on their post or on a post they follow, replies to their comment, or closes a poll they
//! voted in. See `docs/plans/2027-01-01-alnilam-notifications.md`, and for following and muting,
//! `docs/plans/2027-01-01-alpheratz-save-follow.md`. Moderation decisions tell the reporters and
//! the author (Eltanin part 3, [`case_resolved`]): those two kinds name nobody and always show.
//!
//! - **Writing.** The writers call in here inside their own transactions: posts when they save
//!   mentions ([`post_mentioned`]), comments when they're written or edited ([`comment_written`],
//!   [`comment_mentioned`]), polls when they're closed by hand ([`poll_closed`]) or by the
//!   [`POLL_NOTIFY_CLOSED`] job when they close by themselves. Everything goes through [`write`],
//!   which tells only the people [`crate::policy::notify`] allows (never about a post they've
//!   muted), and for comments only those following the post, dedupes, and calls the realtime hook,
//!   [`announce_created`].
//! - **Reading.** Only who, what and where are stored. The excerpt and the names are read when
//!   the list is, and notifications about deleted content, or in groups their recipient can no
//!   longer read, are hidden then ([`crate::policy::show_notification`]).
//! - **Retention.** The hourly clean-up deletes notifications older than [`RETENTION_DAYS`]
//!   ([`delete_old`]).

use std::collections::HashSet;

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgExecutor, PgPool};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content;
use crate::groups::{self, GroupPrivacy, GroupRef};
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::jobs::{self, Ran};
use crate::moderation::{CaseOutcome, ContentKind};
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy::{
    sql_can_see_group, sql_content_readable, sql_notification_visible, sql_notify,
    sql_reads_every_group,
};
use crate::realtime::{self, Change, Scope};
use crate::users::UserSummary;

/// Tells the voters of a poll that closed by itself: `{post}`, due at the poll's `closesAt`, one
/// per poll.
pub const POLL_NOTIFY_CLOSED: &str = "poll.notify_closed";
/// Longest excerpt, in characters (code points), "…" included.
pub const MAX_EXCERPT: usize = 140;
/// Most characters of a body read for its excerpt, so a page costs the same whatever the bodies.
const EXCERPT_SOURCE: usize = 2_000;
/// Unread counts stop here: 100 stands for "99+", so counting costs the same for someone who
/// never reads their notifications.
pub const MAX_UNREAD: i64 = 100;
/// Notifications older than this many days are deleted.
pub const RETENTION_DAYS: i32 = 90;
/// Old notifications deleted per statement, so the clean-up never holds many rows at once.
const DELETE_BATCH: i64 = 10_000;

/// What a notification is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NotificationKind {
    /// Someone mentioned the recipient in a post.
    PostMention,
    /// Someone mentioned the recipient in a comment or reply.
    CommentMention,
    /// Someone commented on (or replied under) the recipient's post.
    PostComment,
    /// Someone replied to the recipient's comment, in its thread.
    CommentReply,
    /// A poll the recipient voted in closed: by hand, or by itself at its closing time.
    PollClosed,
    /// Someone commented on (or replied under) a post the recipient follows. At most one unread
    /// per post: it leads to the comments since.
    FollowedPostComment,
    /// An owner or admin made the recipient an admin of a group, from the admin console. About
    /// the group itself: no post.
    GroupAdminAppointed,
    /// The recipient was added to a group the organisation requires of them (Gacrux): when an
    /// owner or admin made it required, or when they joined it later (accepting their invite,
    /// being reactivated, the group being restored). The actor is whoever last set the
    /// requirement. About the group itself: no post.
    RequiredGroupAdded,
    /// A moderator decided a case the recipient reported (Eltanin): dismissed or removed. It
    /// names nobody, and links to the content only while a dismissed report's content is still
    /// theirs to read.
    ReportResolved,
    /// A moderator removed the recipient's post, comment or chat message after reports (Eltanin).
    /// It names nobody and links to nothing.
    ContentRemoved,
    /// An organisation owner or admin joined a secret group the recipient is a member of, using
    /// their admin rights (Peacock): the actor is who joined. About the group itself: no post.
    OrgAdminJoined,
}

impl NotificationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PostMention => "post_mention",
            Self::CommentMention => "comment_mention",
            Self::PostComment => "post_comment",
            Self::CommentReply => "comment_reply",
            Self::PollClosed => "poll_closed",
            Self::FollowedPostComment => "followed_post_comment",
            Self::GroupAdminAppointed => "group_admin_appointed",
            Self::RequiredGroupAdded => "required_group_added",
            Self::ReportResolved => "report_resolved",
            Self::ContentRemoved => "content_removed",
            Self::OrgAdminJoined => "org_admin_joined",
        }
    }
}

impl TryFrom<String> for NotificationKind {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "post_mention" => Ok(Self::PostMention),
            "comment_mention" => Ok(Self::CommentMention),
            "post_comment" => Ok(Self::PostComment),
            "comment_reply" => Ok(Self::CommentReply),
            "poll_closed" => Ok(Self::PollClosed),
            "followed_post_comment" => Ok(Self::FollowedPostComment),
            "group_admin_appointed" => Ok(Self::GroupAdminAppointed),
            "required_group_added" => Ok(Self::RequiredGroupAdded),
            "report_resolved" => Ok(Self::ReportResolved),
            "content_removed" => Ok(Self::ContentRemoved),
            "org_admin_joined" => Ok(Self::OrgAdminJoined),
            _ => Err(format!("unknown notification kind {value:?}")),
        }
    }
}

/// What a moderation notification (`report_resolved`, `content_removed`) is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NotificationModeration {
    /// What was reported: a post, a comment or a chat message.
    pub content_kind: ContentKind,
    /// What the moderator decided; always `removed` for `content_removed`.
    pub outcome: CaseOutcome,
    /// The content was gone already when the moderator decided (its author had deleted it, or it
    /// went with its post, thread or conversation), so the removal removed nothing. Only ever
    /// `true` on a `report_resolved` whose outcome is `removed`.
    pub content_gone: bool,
}

/// Something someone did that the caller is told about, or a moderation decision about their
/// report or their content.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub id: Uuid,
    pub kind: NotificationKind,
    /// Who did it: the author of the post or comment, whoever closed the poll (its author when it
    /// closed by itself), whoever appointed the recipient, whoever required the group, or the
    /// owner or admin who joined it (`org_admin_joined`). `null` for the moderation kinds
    /// (`report_resolved`, `content_removed`), which name nobody.
    #[schema(required = true)]
    pub actor: Option<UserSummary>,
    /// The group of the post it's about, or the group it's about (`group_admin_appointed`,
    /// `required_group_added`, `org_admin_joined`). For the moderation kinds, the reported content's group while the
    /// caller can see it: `null` for a chat message, and for a group they can't see now (a
    /// secret group they left, a deleted group).
    #[schema(required = true)]
    pub group: Option<GroupRef>,
    /// The post it's about; `null` for a notification about the group itself
    /// (`group_admin_appointed`, `required_group_added`, `org_admin_joined`), which leads to the
    /// group. For
    /// `report_resolved`, set only when the report was dismissed and the caller can still read
    /// what they reported; `null` for `content_removed`, which leads nowhere.
    #[schema(required = true)]
    pub post_id: Option<Uuid>,
    /// The comment it's about (`comment_mention`, `post_comment`, `comment_reply`,
    /// `followed_post_comment`, and a dismissed report of a comment the caller can still read);
    /// `null` for the others.
    #[schema(required = true)]
    pub comment_id: Option<Uuid>,
    /// For a reply, the top-level comment whose thread it's in, so clients can open it; `null`
    /// otherwise.
    #[schema(required = true)]
    pub comment_parent_id: Option<Uuid>,
    /// Plain text from the comment (comment kinds) or the post (a poll's is its question), as it
    /// is now: at most 140 characters, never Markdown or HTML. `null` when there's no text, for
    /// a notification about the group itself, and for the moderation kinds unless it links to
    /// the content.
    #[schema(required = true, example = "Thanks @Ada Lovelace for the notes!")]
    pub excerpt: Option<String>,
    /// For `report_resolved` and `content_removed`, what was reported and what was decided;
    /// `null` for the other kinds.
    #[schema(required = true)]
    pub moderation: Option<NotificationModeration>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When the caller first marked it read; `null` while it's unread.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub read_at: Option<OffsetDateTime>,
}

/// A page of the caller's notifications.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NotificationsPage {
    /// Newest first.
    pub items: Vec<Notification>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// How many notifications and chats the caller hasn't read yet, for badges.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UnreadCounts {
    /// Unread notifications the caller can see, up to 100: 100 stands for "99+", or more.
    #[schema(maximum = 100)]
    pub notifications: i64,
    /// Conversations with messages the caller hasn't read, up to 100: 100 stands for "99+", or
    /// more.
    #[schema(maximum = 100)]
    pub chat: i64,
}

/// Mark the caller's notifications read.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkNotificationsReadRequest {
    /// Only notifications up to and including this one (IDs are in time order): pass the newest
    /// notification shown, so any that arrived since stay unread. Left out: all of them.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false)]
    pub up_to: Option<Uuid>,
}

/// Notification list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct NotificationsQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of notifications ends: its last notification's ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct NotificationCursor {
    #[serde(rename = "n")]
    notification: Uuid,
}

impl Cursor for NotificationCursor {}

/// Where notifications are read from, as a literal for `concat!`, ending before `where`: `n` is
/// the notification, `nr` its recipient (whose organisation role says whether they read every
/// group: [`crate::policy::reads_every_group`], as it is now), `mc` the moderation case it's about
/// (left-joined: the moderation kinds only),
/// `p` its post or the case's (left-joined: none for a notification about a group itself, nor for
/// a chat message's case), `g` that post's group, the group it's about or the case's (left-joined:
/// none for a chat message's case), `vm` the recipient's membership of it, `s` their subscription
/// to the post, `c` the comment it's about or the case's and `pc` the comment's top-level comment
/// (the last four left-joined).
macro_rules! notification_sources {
    () => {
        "from notifications n \
         join users nr on nr.id = n.recipient_id \
         left join moderation_cases mc on mc.id = n.case_id \
         left join posts p on p.id = coalesce(n.post_id, mc.post_id) \
         left join groups g on g.id = coalesce(p.group_id, n.group_id, mc.group_id) \
         left join group_members vm on vm.group_id = g.id and vm.user_id = n.recipient_id \
         left join post_subscriptions s on s.post_id = p.id and s.user_id = n.recipient_id \
         left join comments c on c.id = coalesce(n.comment_id, mc.comment_id) \
         left join comments pc on pc.id = c.parent_id "
    };
}

/// Whether a notification from [`notification_sources!`] shows to its recipient, as a literal for
/// `concat!`: a moderation notification always does, being about their own report or content
/// (what it shows is decided field by field, see [`NotificationRow`]); the others as
/// [`crate::policy::show_notification`] and [`crate::policy::show_group_notification`] say.
macro_rules! notification_shows {
    () => {
        concat!(
            "(n.case_id is not null or ",
            sql_notification_visible!(sql_reads_every_group!("nr")),
            ")"
        )
    };
}

// Writing.

/// A notification just written, as the realtime hook gets it.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct Created {
    pub id: Uuid,
    pub recipient_id: Uuid,
    #[sqlx(try_from = "String")]
    pub kind: NotificationKind,
}

/// Who among the recipients a [`write`] may tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reach {
    /// Each of them: it's addressed to them (a mention, a reply, a poll they voted in).
    Addressed,
    /// Only those following the post: it's about the post (a comment on it).
    Following,
}

/// Writes `kind` notifications from `actor` about `post` (and `comment`) for those of
/// `recipients` that [`crate::policy::notify`] lets be told (never about a post they've muted)
/// and `reach` reaches, skipping anyone who already has one it dedupes with: one per person per
/// comment, whatever the kind, and one per person per post for each post kind. So writing the
/// most specific kind first decides which one a person gets. A `followed_post_comment` replaces
/// the unread ones its recipient had about the post ([`replace_unread_followed`]). People are locked
/// (`for key share`) in ID order, as every writer takes them, so anyone deleted meanwhile
/// (removing sample data deletes people) is left out rather than failing the write. Returns what
/// it wrote, after handing it to the realtime hook.
async fn write(
    conn: &mut PgConnection,
    kind: NotificationKind,
    actor: Uuid,
    post: Uuid,
    comment: Option<Uuid>,
    recipients: &[Uuid],
    reach: Reach,
) -> Result<Vec<Created>, sqlx::Error> {
    if recipients.is_empty() {
        return Ok(Vec::new());
    }
    let created: Vec<Created> = sqlx::query_as(concat!(
        "insert into notifications (recipient_id, kind, actor_id, post_id, comment_id) \
         select u.id, $1, $2, p.id, $4 \
         from users u cross join posts p join groups g on g.id = p.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = u.id \
         left join post_subscriptions s on s.post_id = p.id and s.user_id = u.id \
         where p.id = $3 and u.id = any($5) and ",
        sql_notify!("$2"),
        " and (not $6 or s.state = 'following') \
         order by u.id for key share of u \
         on conflict do nothing \
         returning id, recipient_id, kind"
    ))
    .bind(kind.as_str())
    .bind(actor)
    .bind(post)
    .bind(comment)
    .bind(recipients)
    .bind(reach == Reach::Following)
    .fetch_all(&mut *conn)
    .await?;
    if kind == NotificationKind::FollowedPostComment {
        replace_unread_followed(conn, post, &created).await?;
    }
    announce_created(conn, &created).await?;
    Ok(created)
}

/// Tells `appointee` that `actor` made them an admin of `group`, from the admin console. Nobody
/// is told about their own appointment. Call it in the appointment's transaction, holding the
/// group's lock and the appointee's row, and wake the realtime stream once it has committed.
pub(crate) async fn group_admin_appointed(
    conn: &mut PgConnection,
    group: Uuid,
    appointee: Uuid,
    actor: Uuid,
) -> Result<(), sqlx::Error> {
    if appointee == actor {
        return Ok(());
    }
    let created: Created = sqlx::query_as(
        "insert into notifications (recipient_id, kind, actor_id, group_id) \
         values ($1, $2, $3, $4) returning id, recipient_id, kind",
    )
    .bind(appointee)
    .bind(NotificationKind::GroupAdminAppointed.as_str())
    .bind(actor)
    .bind(group)
    .fetch_one(&mut *conn)
    .await?;
    announce_created(conn, &[created]).await
}

/// Tells each person in `added`, a group and someone just added to it as a member because it's
/// required of them, that they were (`required_group_added`), all in one statement: whoever last
/// set the group's requirement did it (`by` when they're gone). Sample people aren't told, nor is
/// whoever set it, about adding themselves. Call it in the transaction that added them, and wake
/// the realtime stream once it has committed.
pub(crate) async fn required_group_added(
    conn: &mut PgConnection,
    added: &[(Uuid, Uuid)],
    by: Uuid,
) -> Result<(), sqlx::Error> {
    if added.is_empty() {
        return Ok(());
    }
    let (groups, people): (Vec<Uuid>, Vec<Uuid>) = added.iter().copied().unzip();
    let created: Vec<Created> = sqlx::query_as(
        "insert into notifications (recipient_id, kind, actor_id, group_id) \
         select a.person, $3, coalesce(r.set_by, $4), a.group_id \
         from unnest($1::uuid[], $2::uuid[]) as a (group_id, person) \
         join group_requirements r on r.group_id = a.group_id \
         join users u on u.id = a.person \
         where not u.is_sample and a.person <> coalesce(r.set_by, $4) \
         returning id, recipient_id, kind",
    )
    .bind(&groups)
    .bind(&people)
    .bind(NotificationKind::RequiredGroupAdded.as_str())
    .bind(by)
    .fetch_all(&mut *conn)
    .await?;
    announce_created(conn, &created).await
}

/// Tells the members of `group` that the organisation owner or admin `joiner` just joined it
/// using their admin rights (`org_admin_joined`, Peacock), all in one statement: every active
/// member but the joiner, never sample people. Only for groups where such a join is told
/// ([`crate::policy::org_admin_join_is_told`]: secret ones). People are locked (`for key share`)
/// in ID order, as every writer takes them. Call it in the join's transaction, once they're a
/// member, and wake the realtime stream once it has committed.
pub(crate) async fn org_admin_joined(
    conn: &mut PgConnection,
    group: Uuid,
    joiner: Uuid,
) -> Result<(), sqlx::Error> {
    let created: Vec<Created> = sqlx::query_as(
        "insert into notifications (recipient_id, kind, actor_id, group_id) \
         select u.id, $3, $2, m.group_id \
         from group_members m join users u on u.id = m.user_id \
         where m.group_id = $1 and u.id <> $2 and u.status = 'active' and not u.is_sample \
         order by u.id for key share of u \
         returning id, recipient_id, kind",
    )
    .bind(group)
    .bind(joiner)
    .bind(NotificationKind::OrgAdminJoined.as_str())
    .fetch_all(&mut *conn)
    .await?;
    announce_created(conn, &created).await
}

/// What a moderator's decision did, for [`case_resolved`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decided {
    /// The reports were dismissed: nothing was removed.
    Dismissed,
    /// The content was removed for everyone.
    Removed,
    /// The case resolved as removed, but the content was gone already (its author had deleted
    /// it, or it went with its post, thread or conversation): nothing was removed.
    AlreadyGone,
}

/// Tells the people a just-decided moderation case is about (Eltanin): each of its reporters that
/// it was reviewed (`report_resolved`, saying whether the content was gone already), and its
/// author that a moderator removed their content (`content_removed`), but only when this decision
/// removed it (not when it was deleted or gone already, nor on a dismissal). Neither names
/// anyone. Nobody is told about their own decision (the `moderator`), and only active real people
/// are told (never sample people). One per person per case. People are locked (`for key share`)
/// in ID order, as every writer takes them. Call it in the decision's transaction, once the case
/// is resolved, and wake the realtime stream once it has committed.
pub(crate) async fn case_resolved(
    conn: &mut PgConnection,
    case: Uuid,
    moderator: Uuid,
    decided: Decided,
) -> Result<(), sqlx::Error> {
    let created: Vec<Created> = sqlx::query_as(
        "insert into notifications (recipient_id, kind, case_id, content_gone) \
         select u.id, told.kind, $1, told.kind = 'report_resolved' and $4 \
         from (select r.reporter_id as person, 'report_resolved' as kind \
               from content_reports r where r.case_id = $1 \
               union all \
               select mc.author_id, 'content_removed' \
               from moderation_cases mc where mc.id = $1 and $3) told \
         join users u on u.id = told.person \
         where u.id <> $2 and u.status = 'active' and not u.is_sample \
         order by u.id for key share of u \
         on conflict do nothing \
         returning id, recipient_id, kind",
    )
    .bind(case)
    .bind(moderator)
    .bind(decided == Decided::Removed)
    .bind(decided == Decided::AlreadyGone)
    .fetch_all(&mut *conn)
    .await?;
    announce_created(conn, &created).await
}

/// Keeps one unread `followed_post_comment` per person per post: each one just written in
/// `created` replaces the unread ones its recipient had about `post`, so it's about the newest
/// comment, and, being newer than any notification already shown, marking all read "up to" one of
/// those leaves it unread.
async fn replace_unread_followed(
    conn: &mut PgConnection,
    post: Uuid,
    created: &[Created],
) -> Result<(), sqlx::Error> {
    if created.is_empty() {
        return Ok(());
    }
    let (ids, recipients): (Vec<Uuid>, Vec<Uuid>) = created
        .iter()
        .map(|created| (created.id, created.recipient_id))
        .unzip();
    sqlx::query(
        "delete from notifications where post_id = $1 and recipient_id = any($2) \
         and kind = 'followed_post_comment' and read_at is null and id <> all($3)",
    )
    .bind(post)
    .bind(&recipients)
    .bind(&ids)
    .execute(conn)
    .await
    .map(drop)
}

/// The realtime hook (Aldebaran): called once per batch, in the transaction that wrote
/// `created`. Each notification becomes a `notification.created` event for its recipient (a
/// person event, one `realtime_outbox` row with `user_id` the recipient), with `data`
/// `{notificationId, kind}` and nothing of its content: clients refetch the first page and
/// `GET /me/unread-counts`, which apply the visibility rules at that moment. The stream sends it
/// only while the notification still shows ([`showing`]). The writers wake the stream once they
/// commit ([`crate::realtime::Realtime::wake`]).
async fn announce_created(conn: &mut PgConnection, created: &[Created]) -> Result<(), sqlx::Error> {
    realtime::emit(
        conn,
        created.iter().map(|created| {
            let change = Change::NotificationCreated {
                notification_id: created.id,
                kind: created.kind,
            };
            (Scope::Person(created.recipient_id), change)
        }),
    )
    .await
}

/// Which of `notifications` still show to their recipients, as the list and the unread counts
/// decide ([`crate::policy::show_notification`]): the realtime stream sends `notification.created`
/// only for those.
pub(crate) async fn showing<'e>(
    db: impl PgExecutor<'e>,
    notifications: &[Uuid],
) -> Result<HashSet<Uuid>, sqlx::Error> {
    if notifications.is_empty() {
        return Ok(HashSet::new());
    }
    let showing: Vec<Uuid> = sqlx::query_scalar(concat!(
        "select n.id ",
        notification_sources!(),
        "where n.id = any($1) and ",
        notification_shows!()
    ))
    .bind(notifications)
    .fetch_all(db)
    .await?;
    Ok(showing.into_iter().collect())
}

/// Tells the people `mentions` names that `author` mentioned them in `post`: everyone mentioned
/// when it's written, and after an edit only those the edit added (anyone already told about the
/// post isn't told again). Call it after saving the post's mentions, which takes the people
/// mentioned in ID order first.
pub(crate) async fn post_mentioned(
    conn: &mut PgConnection,
    post: Uuid,
    author: Uuid,
    mentions: &[Uuid],
) -> Result<(), sqlx::Error> {
    write(
        conn,
        NotificationKind::PostMention,
        author,
        post,
        None,
        mentions,
        Reach::Addressed,
    )
    .await
    .map(drop)
}

/// The authors of `comments` on `post`: for a reply, the comments it answers (the top-level
/// comment of its thread, and the reply its `parentId` named).
pub(crate) async fn authors_of(
    conn: &mut PgConnection,
    post: Uuid,
    comments: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    if comments.is_empty() {
        return Ok(Vec::new());
    }
    sqlx::query_scalar(
        "select distinct author_id from comments where id = any($1) and post_id = $2",
    )
    .bind(comments)
    .bind(post)
    .fetch_all(conn)
    .await
}

/// Locks `people` (`for key share`) until the transaction ends, in one run in ID order, as
/// removing sample data locks the people it deletes, so a writer about to tell them and the
/// removal never wait for each other. Those deleted meanwhile are skipped.
pub(crate) async fn lock_people(
    conn: &mut PgConnection,
    people: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query("select 1 from users where id = any($1) order by id for key share")
        .bind(people)
        .execute(conn)
        .await
        .map(drop)
}

/// A comment just written, as notifying needs it.
pub(crate) struct NewComment<'a> {
    pub id: Uuid,
    pub post: Uuid,
    pub post_author: Uuid,
    pub author: Uuid,
    /// For a reply, the authors of the comments it answers (see [`authors_of`]); empty for a
    /// top-level comment.
    pub replied_to: &'a [Uuid],
    /// The people it mentions.
    pub mentions: &'a [Uuid],
    /// Everyone following the post (see [`crate::post_settings::followers`]).
    pub followers: &'a [Uuid],
}

/// Tells everyone about a new comment, each once, in its most specific way: the authors of the
/// comments it answers that they were replied to, then the people mentioned, then the post's
/// author that their post has a comment (while they follow it), then everyone else following the
/// post. Call it after saving the comment's mentions.
pub(crate) async fn comment_written(
    conn: &mut PgConnection,
    comment: &NewComment<'_>,
) -> Result<(), sqlx::Error> {
    write(
        conn,
        NotificationKind::CommentReply,
        comment.author,
        comment.post,
        Some(comment.id),
        comment.replied_to,
        Reach::Addressed,
    )
    .await?;
    write(
        conn,
        NotificationKind::CommentMention,
        comment.author,
        comment.post,
        Some(comment.id),
        comment.mentions,
        Reach::Addressed,
    )
    .await?;
    write(
        conn,
        NotificationKind::PostComment,
        comment.author,
        comment.post,
        Some(comment.id),
        &[comment.post_author],
        Reach::Following,
    )
    .await?;
    write(
        conn,
        NotificationKind::FollowedPostComment,
        comment.author,
        comment.post,
        Some(comment.id),
        comment.followers,
        Reach::Following,
    )
    .await
    .map(drop)
}

/// Tells the people `mentions` names, those an edit added, that `author` mentioned them in the
/// comment `comment` on `post`, unless they've heard of the comment already, in any way. Call it
/// after saving the comment's mentions.
pub(crate) async fn comment_mentioned(
    conn: &mut PgConnection,
    comment: Uuid,
    post: Uuid,
    author: Uuid,
    mentions: &[Uuid],
) -> Result<(), sqlx::Error> {
    write(
        conn,
        NotificationKind::CommentMention,
        author,
        post,
        Some(comment),
        mentions,
        Reach::Addressed,
    )
    .await
    .map(drop)
}

/// Tells everyone who voted in `post`'s poll that `closer` closed it: whoever closed it by hand,
/// or the post's author when it closed by itself. Call it holding the poll's row.
pub(crate) async fn poll_closed(
    conn: &mut PgConnection,
    post: Uuid,
    closer: Uuid,
) -> Result<(), sqlx::Error> {
    let voters: Vec<Uuid> =
        sqlx::query_scalar("select distinct user_id from poll_votes where post_id = $1")
            .bind(post)
            .fetch_all(&mut *conn)
            .await?;
    write(
        conn,
        NotificationKind::PollClosed,
        closer,
        post,
        None,
        &voters,
        Reach::Addressed,
    )
    .await
    .map(drop)
}

/// Schedules the [`POLL_NOTIFY_CLOSED`] job for `post`'s poll, which closes by itself at
/// `closes_at`.
pub(crate) async fn schedule_poll_closed<'e>(
    db: impl PgExecutor<'e>,
    post: Uuid,
    closes_at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    jobs::enqueue_at(
        db,
        POLL_NOTIFY_CLOSED,
        &json!({"post": post}),
        Some(&post.to_string()),
        closes_at,
    )
    .await
    .map(drop)
}

/// A poll as the [`POLL_NOTIFY_CLOSED`] job finds it.
#[derive(sqlx::FromRow)]
struct ClosingPoll {
    closed_by_hand: bool,
    /// Seconds until it closes by itself: 0 or less once it has; `None` when it never does.
    closes_in: Option<f64>,
    author_id: Uuid,
    group_id: Uuid,
    post_deleted: bool,
}

/// Runs a [`POLL_NOTIFY_CLOSED`] job: tells the voters of a poll that closed by itself, as its
/// author, and the realtime stream that its results are final (`poll.changed`), unless it was
/// closed by hand first (that told them) or its post is gone. Early, it's put off until the
/// closing time.
pub(crate) async fn run_poll_closed_job(state: &AppState, payload: &Value) -> Result<Ran, String> {
    let Some(post) = payload["post"]
        .as_str()
        .and_then(|id| id.parse::<Uuid>().ok())
    else {
        return Err(format!("no poll to tell about: {payload}"));
    };
    let db = state.db().ok_or_else(|| "no database".to_owned())?;
    let ran = notify_poll_closed(db, post)
        .await
        .map_err(|error| error.to_string())?;
    state.realtime().wake();
    Ok(ran)
}

async fn notify_poll_closed(db: &PgPool, post: Uuid) -> Result<Ran, sqlx::Error> {
    let mut tx = db.begin().await?;
    // The poll's row, shared, so a close by hand in progress finishes first and is seen.
    let poll: Option<ClosingPoll> = sqlx::query_as(
        "select p.closed_at is not null as closed_by_hand, \
                extract(epoch from p.closes_at - statement_timestamp())::float8 as closes_in, \
                x.author_id, x.group_id, x.deleted_at is not null as post_deleted \
         from polls p join posts x on x.id = p.post_id where p.post_id = $1 for share of p",
    )
    .bind(post)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(poll) = poll else {
        return Ok(Ran::Done);
    };
    if poll.closed_by_hand || poll.post_deleted {
        return Ok(Ran::Done);
    }
    match poll.closes_in {
        None => Ok(Ran::Done),
        Some(seconds) if seconds > 0.0 => Ok(Ran::Deferred {
            reason: "the poll closes later".to_owned(),
            wait: std::time::Duration::from_secs_f64(seconds.max(1.0)),
        }),
        Some(_) => {
            poll_closed(&mut tx, post, poll.author_id).await?;
            let changed = Change::PollChanged { post_id: post };
            realtime::emit(&mut tx, [(Scope::Group(poll.group_id), changed)]).await?;
            tx.commit().await?;
            Ok(Ran::Done)
        }
    }
}

// Reading.

/// A notification as stored, with what the list shows of it, read now. For the moderation kinds
/// the query has already left out what the recipient may not see: the group unless they can see
/// it ([`crate::policy::see_group`]), and the link and excerpt unless it's a dismissed report
/// whose content they can still read ([`crate::policy::link_moderated_content`]).
#[derive(sqlx::FromRow)]
struct NotificationRow {
    id: Uuid,
    #[sqlx(try_from = "String")]
    kind: NotificationKind,
    created_at: OffsetDateTime,
    read_at: Option<OffsetDateTime>,
    post_id: Option<Uuid>,
    comment_id: Option<Uuid>,
    comment_parent_id: Option<Uuid>,
    /// `None` for the moderation kinds, which name nobody.
    actor_id: Option<Uuid>,
    actor_display_name: Option<String>,
    actor_job_title: Option<String>,
    actor_department: Option<String>,
    actor_photo: Option<PersonPhoto>,
    /// `None` for a moderation notification whose group the recipient can't see, or a chat
    /// message's.
    group_id: Option<Uuid>,
    group_name: Option<String>,
    group_privacy: Option<String>,
    /// The start of the comment's body, or the post's: one character more than an excerpt
    /// reads, so a cut body can be told from a whole one. `None` for the group kinds, and for the
    /// moderation kinds unless they link to the content.
    body_start: Option<String>,
    /// The moderation kinds' case: what it was about, what was decided, and whether the content
    /// was gone already.
    content_kind: Option<String>,
    outcome: Option<String>,
    content_gone: bool,
}

impl NotificationRow {
    fn into_notification(self) -> Result<Notification, ApiError> {
        let actor = match (self.actor_id, self.actor_display_name) {
            (Some(id), Some(display_name)) => Some(UserSummary {
                id,
                display_name,
                job_title: self.actor_job_title,
                department: self.actor_department,
                photo: self.actor_photo,
            }),
            _ => None,
        };
        let group = match (self.group_id, self.group_name, self.group_privacy) {
            (Some(id), Some(name), Some(privacy)) => Some(GroupRef {
                id,
                name,
                privacy: GroupPrivacy::try_from(privacy).map_err(anyhow::Error::msg)?,
            }),
            _ => None,
        };
        let moderation = match (self.content_kind, self.outcome) {
            (Some(kind), Some(outcome)) => Some(NotificationModeration {
                content_kind: ContentKind::try_from(kind).map_err(anyhow::Error::msg)?,
                outcome: CaseOutcome::try_from(outcome).map_err(anyhow::Error::msg)?,
                content_gone: self.content_gone,
            }),
            _ => None,
        };
        Ok(Notification {
            id: self.id,
            kind: self.kind,
            actor,
            group,
            post_id: self.post_id,
            comment_id: self.comment_id,
            comment_parent_id: self.comment_parent_id,
            excerpt: self.body_start.as_deref().and_then(excerpt),
            moderation,
            created_at: self.created_at,
            read_at: self.read_at,
        })
    }
}

/// The notifications of the recipient `$1` that show to them, with `joins` (a literal) joined
/// after [`notification_sources!`]'s, followed by more conditions, as a literal for `concat!`.
macro_rules! visible_notifications {
    ($($joins:tt)*) => {
        concat!(
            notification_sources!(),
            $($joins)*,
            " where n.recipient_id = $1 and ",
            notification_shows!(),
            " "
        )
    };
}

/// What each listed notification may show, as a lateral join for [`visible_notifications!`]: `f`,
/// with `plain` (not a moderation kind: it shows everything, as before), `opens` (a dismissed
/// report whose content the recipient can still read: it links to it and quotes it) and
/// `group_seen` (they can see the case's group, so it's named).
macro_rules! notification_fields {
    () => {
        concat!(
            "cross join lateral (select n.case_id is null as plain, \
                 coalesce(n.kind = 'report_resolved' and mc.outcome = 'dismissed' and ",
            sql_content_readable!(sql_reads_every_group!("nr")),
            ", false) as opens, \
                 coalesce(",
            sql_can_see_group!(sql_reads_every_group!("nr")),
            ", false) as group_seen) f "
        )
    };
}

/// How many of `recipient`'s notifications are unread, counting only those that show to them,
/// and how many of their conversations have unread messages, each up to [`MAX_UNREAD`].
pub(crate) async fn unread_counts(
    db: &PgPool,
    recipient: Uuid,
) -> Result<UnreadCounts, sqlx::Error> {
    let notifications: i64 = sqlx::query_scalar(concat!(
        "select count(*) from (select 1 ",
        visible_notifications!(""),
        "and n.read_at is null limit $2) as unread"
    ))
    .bind(recipient)
    .bind(MAX_UNREAD)
    .fetch_one(db)
    .await?;
    Ok(UnreadCounts {
        notifications,
        chat: crate::chat::unread_conversations(db, recipient).await?,
    })
}

/// Notifications
///
/// The caller's notifications, newest first, paginated with `cursor` and `limit`: mentions in
/// posts and comments, comments on their posts and on posts they follow, replies to their
/// comments, polls they voted in closing, being made a group's admin, being added to a required
/// group, and an organisation owner or admin joining a secret group they're in. Only those they
/// can still read show: one about a deleted post or comment, in a group they can no longer read
/// (or that's been deleted), or about a post they've muted, is left out (and not counted as
/// unread).
#[utoipa::path(
    get,
    path = "/v1/me/notifications",
    tag = "notifications",
    operation_id = "listNotifications",
    security(("session" = []), ("bearer" = [])),
    params(NotificationsQuery),
    responses(
        (status = 200, description = "A page of notifications.", body = NotificationsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<NotificationsQuery>,
) -> Result<Json<NotificationsPage>, ApiError> {
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = NotificationCursor::decode(query.cursor.as_deref())?;
    let rows: Vec<NotificationRow> = sqlx::query_as(concat!(
        "select n.id, n.kind, n.created_at, n.read_at, \
                case when f.plain then n.post_id when f.opens then p.id end as post_id, \
                case when f.plain then n.comment_id when f.opens then c.id end as comment_id, \
                case when f.plain or f.opens then c.parent_id end as comment_parent_id, \
                a.id as actor_id, a.display_name as actor_display_name, \
                a.job_title as actor_job_title, a.department as actor_department, \
                a.photo_media_id as actor_photo, \
                case when f.plain or f.group_seen then g.id end as group_id, \
                case when f.plain or f.group_seen then g.name end as group_name, \
                case when f.plain or f.group_seen then g.privacy end as group_privacy, \
                case when f.plain or f.opens then left(coalesce(c.body, p.body), $4) end \
                    as body_start, \
                mc.content_kind, mc.outcome, n.content_gone ",
        visible_notifications!(
            "left join users a on a.id = n.actor_id ",
            notification_fields!()
        ),
        "and n.id < coalesce($2::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
         order by n.id desc limit $3"
    ))
    .bind(auth.user.id)
    .bind(cursor.map(|cursor| cursor.notification))
    .bind(limit + 1)
    .bind(i32::try_from(EXCERPT_SOURCE + 1).expect("a small number"))
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) =
        page::split(rows, limit, |last: &NotificationRow| NotificationCursor {
            notification: last.id,
        });
    Ok(Json(NotificationsPage {
        items: rows
            .into_iter()
            .map(NotificationRow::into_notification)
            .collect::<Result<_, _>>()?,
        next_cursor,
    }))
}

/// Unread counts
///
/// How many notifications the caller hasn't read, and how many of their conversations have
/// unread messages, for the badges in the navigation. Notifications that don't show (see
/// `GET /me/notifications`) aren't counted. Each count stops at 100, which stands for "99+".
#[utoipa::path(
    get,
    path = "/v1/me/unread-counts",
    tag = "notifications",
    operation_id = "getUnreadCounts",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The caller's unread counts.", body = UnreadCounts),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn counts(auth: AuthSession) -> Result<Json<UnreadCounts>, ApiError> {
    Ok(Json(unread_counts(&auth.db, auth.user.id).await?))
}

/// Mark a notification read
///
/// Marks one of the caller's notifications read, keeping the time it was first read, and answers
/// with the caller's unread counts. Someone else's notification, or one that doesn't exist, is
/// `not_found`. Marking read, one or all, shares one limit: 120 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/me/notifications/{id}/read",
    tag = "notifications",
    operation_id = "markNotificationRead",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The notification's ID.")),
    responses(
        (status = 200, description = "Marked read: the caller's unread counts now.", body = UnreadCounts),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such notification of the caller's.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn mark_read(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<UnreadCounts>, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    state
        .rate_limiter()
        .check(&[(Limit::MarkRead, rate_limit::user_key(auth.user.id))])?;
    let marked = sqlx::query(
        "update notifications set read_at = now() \
         where id = $1 and recipient_id = $2 and read_at is null",
    )
    .bind(id)
    .bind(auth.user.id)
    .execute(&auth.db)
    .await?
    .rows_affected();
    if marked == 0 {
        let exists: bool = sqlx::query_scalar(
            "select exists (select 1 from notifications where id = $1 and recipient_id = $2)",
        )
        .bind(id)
        .bind(auth.user.id)
        .fetch_one(&auth.db)
        .await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    Ok(Json(unread_counts(&auth.db, auth.user.id).await?))
}

/// Mark notifications read
///
/// Marks the caller's unread notifications read: all of them, or with `upTo` only those up to
/// and including that one, so notifications that arrived after the list was loaded stay unread.
/// Answers with the caller's unread counts. Marking read, one or all, shares one limit: 120 a
/// minute per person.
#[utoipa::path(
    post,
    path = "/v1/me/notifications/read",
    tag = "notifications",
    operation_id = "markNotificationsRead",
    security(("session" = []), ("bearer" = [])),
    request_body = MarkNotificationsReadRequest,
    responses(
        (status = 200, description = "Marked read: the caller's unread counts now.", body = UnreadCounts),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `upTo` isn't an ID.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn mark_all_read(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<MarkNotificationsReadRequest>,
) -> Result<Json<UnreadCounts>, ApiError> {
    state
        .rate_limiter()
        .check(&[(Limit::MarkRead, rate_limit::user_key(auth.user.id))])?;
    sqlx::query(
        "update notifications set read_at = now() \
         where recipient_id = $1 and read_at is null \
           and id <= coalesce($2::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')",
    )
    .bind(auth.user.id)
    .bind(request.up_to)
    .execute(&auth.db)
    .await?;
    Ok(Json(unread_counts(&auth.db, auth.user.id).await?))
}

// Excerpts.

/// The excerpt of a body: its Beacon Markdown plain text (mentions as `@Name`, links as their
/// text, no markup), from at most its first 2,000 characters (cut at a line break when there's
/// one), with control characters and bidi embeddings, overrides and isolates removed, on one line
/// as [`content::excerpt_lines`] puts it (whitespace collapsed, and its headings, paragraphs,
/// list items and line breaks joined with " · ", or with a space after sentence punctuation or a
/// comma), and at most [`MAX_EXCERPT`] characters, the last being "…" when cut. `None` when
/// nothing is left.
pub fn excerpt(body: &str) -> Option<String> {
    let source = match body.char_indices().nth(EXCERPT_SOURCE) {
        None => body,
        Some((end, _)) => {
            let head = &body[..end];
            match head.rfind('\n') {
                Some(line_end) if line_end > 0 => &head[..line_end],
                _ => head,
            }
        }
    };
    let extracted = content::extract(source);
    // Hidden characters go first, so a line holding nothing else is skipped, and punctuation
    // before one still ends its line.
    let blocks: Vec<String> = extracted
        .blocks
        .iter()
        .map(|block| block.text.chars().filter(|&c| !is_hidden(c)).collect())
        .collect();
    shorten(
        content::excerpt_lines(blocks.iter().map(String::as_str), MAX_EXCERPT),
        MAX_EXCERPT,
    )
}

/// Whether an excerpt leaves `c` out: control characters other than whitespace, which collapses
/// instead, and bidi embeddings, overrides and isolates. Bidi marks stay: right-to-left text
/// needs them.
fn is_hidden(c: char) -> bool {
    !c.is_whitespace()
        && (c.is_control() || matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
}

/// `text`, cut to `max` characters, the last being "…". `None` when it's empty.
fn shorten(text: String, max: usize) -> Option<String> {
    // A space or zero-width joiner would be left dangling before the ellipsis, as would a
    // separator.
    const DANGLING: [char; 2] = [' ', '\u{200D}'];
    if text.is_empty() {
        return None;
    }
    if text.chars().nth(max).is_none() {
        return Some(text);
    }
    let cut: String = text.chars().take(max - 1).collect();
    let kept = content::trim_dangling_separator(cut.trim_end_matches(DANGLING));
    Some(format!("{}…", kept.trim_end_matches(DANGLING)))
}

// Retention.

/// Deletes notifications created more than [`RETENTION_DAYS`] ago, read or not, in batches.
/// Returns how many it deleted.
pub async fn delete_old(db: &PgPool) -> Result<u64, sqlx::Error> {
    let mut deleted = 0;
    loop {
        let batch = sqlx::query(
            "delete from notifications where id in ( \
                 select id from notifications \
                 where created_at < now() - make_interval(days => $1) limit $2)",
        )
        .bind(RETENTION_DAYS)
        .bind(DELETE_BATCH)
        .execute(db)
        .await?
        .rows_affected();
        deleted += batch;
        if batch < u64::try_from(DELETE_BATCH).expect("a positive batch") {
            return Ok(deleted);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_round_trip_through_their_names() {
        for kind in [
            NotificationKind::PostMention,
            NotificationKind::CommentMention,
            NotificationKind::PostComment,
            NotificationKind::CommentReply,
            NotificationKind::PollClosed,
            NotificationKind::FollowedPostComment,
            NotificationKind::GroupAdminAppointed,
            NotificationKind::RequiredGroupAdded,
            NotificationKind::ReportResolved,
            NotificationKind::ContentRemoved,
            NotificationKind::OrgAdminJoined,
        ] {
            assert_eq!(
                NotificationKind::try_from(kind.as_str().to_owned()),
                Ok(kind)
            );
            assert_eq!(
                serde_json::to_value(kind).unwrap(),
                serde_json::json!(kind.as_str())
            );
        }
        assert!(NotificationKind::try_from("reaction".to_owned()).is_err());
    }

    /// A case of `contracts/beacon-markdown/excerpts.json`: a body and its excerpt. `chatExcerpt`
    /// in `@beacon/core` runs the same cases, because the apps make the preview of a message that
    /// arrives live themselves.
    #[derive(Deserialize)]
    struct Fixture {
        name: String,
        input: String,
        excerpt: Option<String>,
    }

    #[test]
    fn excerpts_match_the_shared_fixtures() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../contracts/beacon-markdown/excerpts.json");
        let json = std::fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("can't read {}: {error}", path.display()));
        let fixtures: Vec<Fixture> =
            serde_json::from_str(&json).expect("excerpts.json is an array of fixtures");
        assert!(!fixtures.is_empty());
        let failures: Vec<String> = fixtures
            .iter()
            .filter_map(|fixture| {
                let actual = excerpt(&fixture.input);
                (actual != fixture.excerpt).then(|| {
                    format!(
                        "{}: {actual:?}, expected {:?}",
                        fixture.name, fixture.excerpt
                    )
                })
            })
            .collect();
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn long_excerpts_are_cut_with_an_ellipsis() {
        let exact = "x".repeat(MAX_EXCERPT);
        assert_eq!(excerpt(&exact), Some(exact.clone()));
        let longer = format!("{exact}y");
        let cut = excerpt(&longer).unwrap();
        assert_eq!(cut.chars().count(), MAX_EXCERPT);
        assert!(cut.ends_with("x…"), "{cut}");
        // Characters, not bytes.
        let wide = "é".repeat(200);
        assert_eq!(excerpt(&wide).unwrap().chars().count(), MAX_EXCERPT);
    }

    #[test]
    fn a_cut_never_ends_in_a_separator() {
        // 137 characters, then " · tail": the cut falls right after the "·".
        let first = "x".repeat(MAX_EXCERPT - 3);
        assert_eq!(
            excerpt(&format!("{first}\n\ntail")),
            Some(format!("{first}…"))
        );
        // 136 characters, then " · tail": the cut falls right after the space that follows it.
        let first = "x".repeat(MAX_EXCERPT - 4);
        assert_eq!(
            excerpt(&format!("{first}\n\ntail")),
            Some(format!("{first}…"))
        );
    }

    #[test]
    fn excerpts_read_only_the_start_of_long_bodies() {
        let first_line = "start ".repeat(100);
        let body = format!(
            "{first_line}\n{}",
            "[x]: https://example.com\n".repeat(2_000)
        );
        let cut = excerpt(&body).unwrap();
        assert!(cut.starts_with("start start"), "{cut}");
        // A body that's one long line is cut where the characters run out.
        let one_line = "word ".repeat(1_000);
        assert!(excerpt(&one_line).unwrap().starts_with("word word"));
    }
}
