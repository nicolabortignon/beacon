//! The moderation queue: how many cases wait, the cases someone moderates (open ones oldest
//! first, resolved ones most recently resolved first), and one case in full.
//!
//! Who sees what is [`crate::policy::moderation_scope`] and [`crate::policy::moderate_case`]:
//! owners and admins every case, a group's admins and moderators its posts' and comments' (not
//! while it's deleted), nobody a case about what they wrote. A case about a chat message lists no
//! author or excerpt; opening it shows the one message, and each opening is audited. A case names
//! its group as the caller sees the group (`policy::see_case_group`): owners and admins see every
//! group, secret ones included (Peacock), and a group's moderators are its members, so today every
//! live group is named; a case in a group the caller couldn't see would say so without naming it,
//! and no case gives the IDs to open an item the caller couldn't open anyway.

use std::collections::HashMap;

use axum::Json;
use axum::extract::Path;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use super::snapshot::{self, ContentSnapshot};
use super::{CaseOutcome, CaseStatus, ContentKind, ModerationScope, ReportReason};
use crate::audit::{self, Action};
use crate::auth::session::AuthSession;
use crate::chat::ConversationKind;
use crate::groups::{GroupPosting, GroupPrivacy, GroupRef, GroupRole};
use crate::http::{ApiError, ApiQuery, Problem};
use crate::notifications;
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy::{
    self, Actor, GroupFacts, sql_comment_listed, sql_group_live, sql_moderates_any_case,
    sql_moderates_group_case, sql_moderating_role,
};
use crate::users::{self, User, UserSummary};

/// Open cases are counted up to this: 100 stands for "99+".
pub const MAX_OPEN_COUNT: i64 = 100;
/// Most reports a case shows, newest first (`reportCount` counts them all).
pub const MAX_REPORTS_SHOWN: i64 = 200;
/// Most characters of a snapshot read for an excerpt: one more than an excerpt reads.
const EXCERPT_SOURCE: i32 = 2_001;

/// How much waits for the caller, for a badge and for deciding whether to offer the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ModerationOverview {
    pub scope: ModerationScope,
    /// Open cases the caller moderates, up to 100: 100 stands for "99+".
    #[schema(maximum = 100)]
    pub open_cases: i64,
}

/// What kind of place a case's item is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PlaceKind {
    /// A group the caller can see: `group` names it.
    Group,
    /// A secret group the caller isn't in: which one isn't said. Nobody gets it since Peacock
    /// (owners and admins see every group, and a group's moderators are its members); kept until
    /// the apps stop reading it.
    SecretGroup,
    /// A group that's been deleted (restorable from Admin › Groups): `group` names it when the
    /// caller could see it by its privacy (owners and admins always can), otherwise `null`.
    DeletedGroup,
    /// A chat conversation: only its kind is said.
    Conversation,
}

/// Where a case's item is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ModerationPlace {
    pub kind: PlaceKind,
    /// The group, for `group`, and for `deleted_group` when the caller could see it; otherwise
    /// `null`.
    #[schema(required = true)]
    pub group: Option<GroupRef>,
    /// The conversation's kind, for `conversation`; otherwise `null`.
    #[schema(required = true)]
    pub conversation_kind: Option<ConversationKind>,
}

/// How many of a case's reports give a reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReasonCount {
    pub reason: ReportReason,
    pub count: i64,
}

/// A moderator's decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CaseResolution {
    pub outcome: CaseOutcome,
    #[serde(with = "time::serde::rfc3339")]
    pub resolved_at: OffsetDateTime,
    pub resolved_by: UserSummary,
    /// The moderator's note, or `null`.
    #[schema(required = true)]
    pub note: Option<String>,
}

/// A case as the queue lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ModerationCaseSummary {
    pub id: Uuid,
    pub content_kind: ContentKind,
    pub status: CaseStatus,
    pub place: ModerationPlace,
    /// Who wrote the item; `null` for chat messages, which show it only when opened (audited).
    #[schema(required = true)]
    pub author: Option<UserSummary>,
    /// Plain text from the latest snapshot, at most 140 characters, never Markdown or HTML;
    /// `null` for chat messages, and when there's no text.
    #[schema(required = true)]
    pub excerpt: Option<String>,
    pub report_count: i64,
    /// The reasons given, the most given first.
    pub reasons: Vec<ReasonCount>,
    /// When the first report came.
    #[serde(with = "time::serde::rfc3339")]
    pub opened_at: OffsetDateTime,
    /// When the latest report came.
    #[serde(with = "time::serde::rfc3339")]
    pub last_reported_at: OffsetDateTime,
    /// The decision, once there is one.
    #[schema(required = true)]
    pub resolution: Option<CaseResolution>,
}

/// One report in a case.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CaseReport {
    pub id: Uuid,
    pub reporter: UserSummary,
    pub reason: ReportReason,
    #[schema(required = true)]
    pub note: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// The snapshot of what they reported.
    pub snapshot_id: Uuid,
}

/// What became of a case's item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LiveState {
    /// It shows, as in the latest snapshot.
    Visible,
    /// It shows, edited since the latest snapshot.
    Edited,
    /// Its author (or a group's admin) deleted it, or it went with its post or thread.
    Deleted,
    /// A moderator removed it.
    Removed,
    /// It no longer exists at all: a group conversation whose last member left, or sample data
    /// removed.
    Gone,
}

/// A case's item as it is now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LiveContent {
    pub state: LiveState,
    /// When it was last edited, while it shows; otherwise `null`.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
    /// The post (or the comment's post), only when the caller could open it anyway.
    #[schema(required = true)]
    pub post_id: Option<Uuid>,
    /// The comment, only when the caller could open it anyway.
    #[schema(required = true)]
    pub comment_id: Option<Uuid>,
    /// For a reply the caller could open, its thread's top-level comment.
    #[schema(required = true)]
    pub comment_parent_id: Option<Uuid>,
}

/// A case in full.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ModerationCase {
    pub id: Uuid,
    pub content_kind: ContentKind,
    pub status: CaseStatus,
    pub place: ModerationPlace,
    /// Who wrote the item.
    pub author: UserSummary,
    /// Plain text from the latest snapshot, at most 140 characters; `null` for chat messages
    /// (see `snapshots`), and when there's no text.
    #[schema(required = true)]
    pub excerpt: Option<String>,
    pub report_count: i64,
    /// The reasons given, the most given first.
    pub reasons: Vec<ReasonCount>,
    #[serde(with = "time::serde::rfc3339")]
    pub opened_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub last_reported_at: OffsetDateTime,
    #[schema(required = true)]
    pub resolution: Option<CaseResolution>,
    /// What was reported, as it was, oldest first: a new one each time it was reported after
    /// an edit.
    pub snapshots: Vec<ContentSnapshot>,
    /// The reports, newest first, at most 200.
    pub reports: Vec<CaseReport>,
    pub live: LiveContent,
}

/// A page of cases.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ModerationCasesPage {
    pub items: Vec<ModerationCaseSummary>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Case list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct CasesQuery {
    /// `open` (the default): waiting for a decision, oldest first; or `resolved`, most recently
    /// decided first.
    #[param(value_type = Option<CaseStatus>)]
    pub status: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of open cases ends: its last case.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenCursor {
    #[serde(rename = "o")]
    case: Uuid,
}

impl Cursor for OpenCursor {}

/// Where a page of resolved cases ends: its last case and when that was decided.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ResolvedCursor {
    #[serde(rename = "t", with = "page::moment")]
    resolved_at: OffsetDateTime,
    #[serde(rename = "r")]
    case: Uuid,
}

impl Cursor for ResolvedCursor {}

/// A case as stored, with its author, group, resolver and the caller's role in its group.
#[derive(Debug, sqlx::FromRow)]
pub(super) struct CaseRow {
    pub id: Uuid,
    #[sqlx(try_from = "String")]
    pub content_kind: ContentKind,
    pub content_id: Uuid,
    pub post_id: Option<Uuid>,
    pub message_id: Option<Uuid>,
    #[sqlx(try_from = "String")]
    pub status: CaseStatus,
    opened_at: OffsetDateTime,
    last_reported_at: OffsetDateTime,
    resolved_at: Option<OffsetDateTime>,
    outcome: Option<String>,
    note: Option<String>,
    conversation_kind: Option<String>,
    pub author_id: Uuid,
    author_display_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    author_photo: Option<PersonPhoto>,
    pub group_id: Option<Uuid>,
    group_name: Option<String>,
    group_privacy: Option<String>,
    group_posting: Option<String>,
    group_is_company: Option<bool>,
    group_archived: Option<bool>,
    group_deleted: Option<bool>,
    viewer_role: Option<String>,
    resolver_id: Option<Uuid>,
    resolver_display_name: Option<String>,
    resolver_job_title: Option<String>,
    resolver_department: Option<String>,
    resolver_photo: Option<PersonPhoto>,
    pub report_count: i64,
}

/// Selects [`CaseRow`]s for the caller `$1`, followed by more joins or a `where` clause, as a
/// literal for `concat!`. `mc` is the case, `a` its item's author, `g` the item's group (for
/// posts and comments), `vm` the caller's membership of it and `rb` the resolver.
macro_rules! select_cases {
    () => {
        "select mc.id, mc.content_kind, mc.content_id, mc.post_id, mc.message_id, \
                mc.status, mc.opened_at, mc.last_reported_at, mc.resolved_at, mc.outcome, \
                mc.note, mc.conversation_kind, mc.author_id, \
                a.display_name as author_display_name, a.job_title as author_job_title, \
                a.department as author_department, a.photo_media_id as author_photo, g.id as group_id, g.name as group_name, \
                g.privacy as group_privacy, g.posting as group_posting, \
                g.is_company as group_is_company, g.archived_at is not null as group_archived, \
                g.deleted_at is not null as group_deleted, \
                vm.role as viewer_role, rb.id as resolver_id, \
                rb.display_name as resolver_display_name, rb.job_title as resolver_job_title, \
                rb.department as resolver_department, rb.photo_media_id as resolver_photo, \
                (select count(*) from content_reports r where r.case_id = mc.id) as report_count \
         from moderation_cases mc join users a on a.id = mc.author_id \
         left join groups g on g.id = mc.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         left join users rb on rb.id = mc.resolved_by "
    };
}

/// Joins that keep a group moderator's cases, as a literal for `concat!`: `gm` is the caller's
/// membership of the case's group, and `mg` the group, for [`sql_moderates_group_case!`].
macro_rules! group_moderator_join {
    () => {
        "join group_members gm on gm.group_id = mc.group_id and gm.user_id = $1 \
         join groups mg on mg.id = mc.group_id "
    };
}

/// Open cases after the cursor `$2` (a case ID, or null), `$3` at most.
macro_rules! open_page {
    () => {
        "mc.status = 'open' \
         and mc.id > coalesce($2::uuid, '00000000-0000-0000-0000-000000000000') \
         order by mc.id limit $3"
    };
}

/// Resolved cases after the cursor (`$2` the time, `$3` the case, or nulls), `$4` at most.
macro_rules! resolved_page {
    () => {
        "mc.status = 'resolved' \
         and ($2::timestamptz is null or (mc.resolved_at, mc.id) < ($2, $3::uuid)) \
         order by mc.resolved_at desc, mc.id desc limit $4"
    };
}

impl CaseRow {
    fn group_role(&self) -> Result<Option<GroupRole>, ApiError> {
        GroupRole::parse(self.viewer_role.clone())
    }

    /// The item's group, for posts and comments.
    fn group_facts(&self) -> Result<Option<GroupFacts>, ApiError> {
        let (Some(privacy), Some(posting), Some(is_company), Some(archived), Some(deleted)) = (
            self.group_privacy.clone(),
            self.group_posting.clone(),
            self.group_is_company,
            self.group_archived,
            self.group_deleted,
        ) else {
            return Ok(None);
        };
        Ok(Some(GroupFacts {
            privacy: GroupPrivacy::try_from(privacy).map_err(internal)?,
            posting: GroupPosting::try_from(posting).map_err(internal)?,
            is_company,
            archived,
            deleted,
        }))
    }

    /// Refuses unless `viewer` may moderate the case: `not_found` otherwise.
    pub(super) fn moderated_by(&self, viewer: &User) -> Result<(), ApiError> {
        Ok(policy::moderate_case(
            self.content_kind,
            viewer.org_role,
            self.group_role()?,
            self.author_id == viewer.id,
            self.group_deleted == Some(true),
        )?)
    }

    fn author(&self) -> UserSummary {
        UserSummary {
            id: self.author_id,
            display_name: self.author_display_name.clone(),
            job_title: self.author_job_title.clone(),
            department: self.author_department.clone(),
            photo: self.author_photo.clone(),
        }
    }

    fn place(&self, viewer: &User) -> Result<ModerationPlace, ApiError> {
        if self.content_kind == ContentKind::Message {
            let kind = self
                .conversation_kind
                .clone()
                .map(ConversationKind::try_from)
                .transpose()
                .map_err(internal)?;
            return Ok(ModerationPlace {
                kind: PlaceKind::Conversation,
                group: None,
                conversation_kind: kind,
            });
        }
        let facts = self
            .group_facts()?
            .ok_or_else(|| internal("a post or comment case without a group"))?;
        let actor = Actor {
            org_role: viewer.org_role,
            group_role: self.group_role()?,
        };
        let group = || -> Result<GroupRef, ApiError> {
            Ok(GroupRef {
                id: self.group_id.ok_or_else(|| internal("no group ID"))?,
                name: self.group_name.clone().unwrap_or_default(),
                privacy: facts.privacy,
            })
        };
        let (kind, group) = if facts.deleted {
            // Only organisation owners and admins get here (group moderators lose a deleted
            // group's cases), and see its name only if they could see it before.
            let named = !policy::hidden_by_privacy(&facts, &actor);
            (PlaceKind::DeletedGroup, named.then(group).transpose()?)
        } else if policy::see_case_group(&facts, &actor) {
            (PlaceKind::Group, Some(group()?))
        } else {
            (PlaceKind::SecretGroup, None)
        };
        Ok(ModerationPlace {
            kind,
            group,
            conversation_kind: None,
        })
    }

    fn resolution(&self) -> Result<Option<CaseResolution>, ApiError> {
        let (Some(resolved_at), Some(outcome), Some(id), Some(name)) = (
            self.resolved_at,
            self.outcome.clone(),
            self.resolver_id,
            self.resolver_display_name.clone(),
        ) else {
            return Ok(None);
        };
        Ok(Some(CaseResolution {
            outcome: CaseOutcome::try_from(outcome).map_err(internal)?,
            resolved_at,
            resolved_by: UserSummary {
                id,
                display_name: name,
                job_title: self.resolver_job_title.clone(),
                department: self.resolver_department.clone(),
                photo: self.resolver_photo.clone(),
            },
            note: self.note.clone(),
        }))
    }
}

fn internal(error: impl std::fmt::Display) -> ApiError {
    ApiError::Internal(anyhow::anyhow!("reading a case: {error}"))
}

/// What a page of cases adds to each: the reasons given and an excerpt, in a fixed number of
/// queries.
struct CaseExtras {
    reasons: HashMap<Uuid, Vec<ReasonCount>>,
    excerpts: HashMap<Uuid, String>,
}

impl CaseExtras {
    async fn load(conn: &mut PgConnection, rows: &[CaseRow]) -> Result<Self, sqlx::Error> {
        let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
        let counts: Vec<(Uuid, String, i64)> = sqlx::query_as(
            "select case_id, reason, count(*) from content_reports where case_id = any($1) \
             group by case_id, reason",
        )
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?;
        let mut reasons: HashMap<Uuid, Vec<ReasonCount>> = HashMap::new();
        for (case, reason, count) in counts {
            let Ok(reason) = ReportReason::try_from(reason) else {
                continue;
            };
            reasons
                .entry(case)
                .or_default()
                .push(ReasonCount { reason, count });
        }
        for counts in reasons.values_mut() {
            counts.sort_by_key(|count| {
                let order = ReportReason::ALL.iter().position(|r| *r == count.reason);
                (std::cmp::Reverse(count.count), order)
            });
        }
        let with_text: Vec<Uuid> = rows
            .iter()
            .filter(|row| policy::list_shows_case_content(row.content_kind))
            .map(|row| row.id)
            .collect();
        let bodies: Vec<(Uuid, String)> = sqlx::query_as(
            "select distinct on (case_id) case_id, left(body, $2) from content_snapshots \
             where case_id = any($1) order by case_id, taken_at desc, id desc",
        )
        .bind(&with_text)
        .bind(EXCERPT_SOURCE)
        .fetch_all(&mut *conn)
        .await?;
        let excerpts = bodies
            .into_iter()
            .filter_map(|(case, body)| Some((case, notifications::excerpt(&body)?)))
            .collect();
        Ok(Self { reasons, excerpts })
    }

    fn reasons(&mut self, case: Uuid) -> Vec<ReasonCount> {
        self.reasons.remove(&case).unwrap_or_default()
    }

    fn excerpt(&mut self, case: Uuid) -> Option<String> {
        self.excerpts.remove(&case)
    }
}

fn summarise(
    row: CaseRow,
    extras: &mut CaseExtras,
    viewer: &User,
) -> Result<ModerationCaseSummary, ApiError> {
    Ok(ModerationCaseSummary {
        id: row.id,
        content_kind: row.content_kind,
        status: row.status,
        place: row.place(viewer)?,
        author: policy::list_shows_case_content(row.content_kind).then(|| row.author()),
        excerpt: extras.excerpt(row.id),
        report_count: row.report_count,
        reasons: extras.reasons(row.id),
        opened_at: row.opened_at,
        last_reported_at: row.last_reported_at,
        resolution: row.resolution()?,
    })
}

/// Whether `user` is an admin or moderator of any group that isn't deleted.
async fn moderates_a_group(conn: &mut PgConnection, user: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(concat!(
        "select exists (select 1 from group_members m join groups g on g.id = m.group_id \
                        where m.user_id = $1 and ",
        sql_moderating_role!("m"),
        " and ",
        sql_group_live!(),
        ")"
    ))
    .bind(user)
    .fetch_one(conn)
    .await
}

/// Which cases `viewer` moderates.
async fn scope_of(conn: &mut PgConnection, viewer: &User) -> Result<ModerationScope, ApiError> {
    let organisation = policy::moderation_scope(viewer.org_role, false);
    if organisation == ModerationScope::Organisation {
        return Ok(organisation);
    }
    Ok(policy::moderation_scope(
        viewer.org_role,
        moderates_a_group(conn, viewer.id).await?,
    ))
}

/// The case at path `id` if `viewer` may moderate it; `not_found` otherwise. `lock` holds it
/// `for update` until the transaction ends.
/// `user` with the organisation role they hold now, read inside the transaction rather than taken
/// from their session, which was loaded before the request's transaction began: someone demoted
/// since is refused, as anyone else would be, and someone deactivated since is signed out.
/// `held` keeps their row `for share` until the transaction ends, so a role change waits for a
/// decision to commit. Decisions take it after the item and the case, as joining a group takes
/// the group, then the person.
pub(super) async fn viewer_now(
    conn: &mut PgConnection,
    user: &User,
    held: bool,
) -> Result<User, ApiError> {
    let role = if held {
        users::current_role_held(conn, user.id).await?
    } else {
        users::current_role(conn, user.id).await?
    };
    let mut viewer = user.clone();
    viewer.org_role = role.ok_or(ApiError::Unauthorized {
        clear_cookie: false,
    })?;
    Ok(viewer)
}

pub(super) async fn load_case(
    conn: &mut PgConnection,
    id: &str,
    viewer: &User,
    lock: bool,
) -> Result<CaseRow, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let sql = if lock {
        concat!(select_cases!(), "where mc.id = $2 for update of mc")
    } else {
        concat!(select_cases!(), "where mc.id = $2")
    };
    let row: CaseRow = sqlx::query_as(sql)
        .bind(viewer.id)
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or(ApiError::NotFound)?;
    row.moderated_by(viewer)?;
    Ok(row)
}

#[derive(sqlx::FromRow)]
struct ReportRow {
    id: Uuid,
    #[sqlx(try_from = "String")]
    reason: ReportReason,
    note: Option<String>,
    created_at: OffsetDateTime,
    snapshot_id: Uuid,
    reporter_id: Uuid,
    reporter_display_name: String,
    reporter_job_title: Option<String>,
    reporter_department: Option<String>,
    reporter_photo: Option<PersonPhoto>,
}

/// A post or comment as [`live`] reads it.
#[derive(sqlx::FromRow)]
struct LiveRow {
    /// Deleted, or (a comment) gone with its thread or post.
    deleted: bool,
    removed_by_moderator: bool,
    edited_at: Option<OffsetDateTime>,
    post_id: Uuid,
    /// A reply's top-level comment.
    parent_id: Option<Uuid>,
}

/// What became of the item, and its IDs if `viewer` could open it anyway.
async fn live(
    conn: &mut PgConnection,
    row: &CaseRow,
    viewer: &User,
    latest_edit: Option<OffsetDateTime>,
) -> Result<LiveContent, ApiError> {
    let gone = LiveContent {
        state: LiveState::Gone,
        edited_at: None,
        post_id: None,
        comment_id: None,
        comment_parent_id: None,
    };
    let state = |deleted: bool, removed: bool, edited_at: Option<OffsetDateTime>| {
        if removed {
            LiveState::Removed
        } else if deleted {
            LiveState::Deleted
        } else if edited_at != latest_edit {
            LiveState::Edited
        } else {
            LiveState::Visible
        }
    };
    let shows = |state: LiveState| matches!(state, LiveState::Visible | LiveState::Edited);
    match row.content_kind {
        ContentKind::Post | ContentKind::Comment => {
            let facts = row
                .group_facts()?
                .ok_or_else(|| internal("a post or comment case without a group"))?;
            let actor = Actor {
                org_role: viewer.org_role,
                group_role: row.group_role()?,
            };
            let item: Option<LiveRow> = if row.content_kind == ContentKind::Post {
                sqlx::query_as(
                    "select deleted_at is not null as deleted, removed_by_moderator, \
                                edited_at, id as post_id, null::uuid as parent_id \
                         from posts where id = $1",
                )
                .bind(row.content_id)
                .fetch_optional(&mut *conn)
                .await?
            } else {
                sqlx::query_as(concat!(
                    "select (c.deleted_at is not null or not ",
                    sql_comment_listed!("pc"),
                    " or p.deleted_at is not null) as deleted, \
                            c.removed_by_moderator, c.edited_at, c.post_id, c.parent_id \
                     from comments c left join comments pc on pc.id = c.parent_id \
                     join posts p on p.id = c.post_id where c.id = $1"
                ))
                .bind(row.content_id)
                .fetch_optional(&mut *conn)
                .await?
            };
            let Some(LiveRow {
                deleted,
                removed_by_moderator: removed,
                edited_at,
                post_id: post,
                parent_id: parent,
            }) = item
            else {
                return Ok(gone);
            };
            let state = state(deleted, removed, edited_at);
            let opens = shows(state) && policy::read_posts(&facts, &actor).is_ok();
            let is_comment = row.content_kind == ContentKind::Comment;
            Ok(LiveContent {
                state,
                edited_at: if shows(state) { edited_at } else { None },
                post_id: opens.then_some(post),
                comment_id: (opens && is_comment).then_some(row.content_id),
                comment_parent_id: if opens { parent } else { None },
            })
        }
        ContentKind::Message => {
            let Some(message) = row.message_id else {
                return Ok(gone);
            };
            // Its author may have edited it since the latest snapshot (Bellatrix), as posts.
            let item: Option<(bool, bool, Option<OffsetDateTime>)> = sqlx::query_as(
                "select deleted_at is not null, removed_by_moderator, edited_at \
                 from chat_messages where id = $1",
            )
            .bind(message)
            .fetch_optional(&mut *conn)
            .await?;
            let Some((deleted, removed, edited_at)) = item else {
                return Ok(gone);
            };
            let state = state(deleted, removed, edited_at);
            // Messages have no address to open, and moderators get no conversation ID.
            Ok(LiveContent {
                state,
                edited_at: if shows(state) { edited_at } else { None },
                post_id: None,
                comment_id: None,
                comment_parent_id: None,
            })
        }
    }
}

/// `row` in full for `auth`'s user, who moderates it: what the case endpoints answer. Every
/// answer that shows a chat message is audited as a look at it (`moderation.message_viewed`),
/// the answers to decisions included, so that action alone lists everyone who saw one.
pub(super) async fn show(
    conn: &mut PgConnection,
    row: CaseRow,
    auth: &AuthSession,
    viewer: &User,
) -> Result<ModerationCase, ApiError> {
    if policy::audit_case_view(row.content_kind) {
        audit::record(
            &mut *conn,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::ModerationMessageViewed,
                target_id: Some(row.id),
                details: json!({"messageId": row.content_id, "authorId": row.author_id}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    present(conn, row, viewer).await
}

/// `row` in full, as `viewer` sees it.
async fn present(
    conn: &mut PgConnection,
    row: CaseRow,
    viewer: &User,
) -> Result<ModerationCase, ApiError> {
    let mut extras = CaseExtras::load(&mut *conn, std::slice::from_ref(&row)).await?;
    let snapshots = snapshot::of_cases(&mut *conn, &[row.id])
        .await?
        .remove(&row.id)
        .unwrap_or_default();
    let latest_edit = snapshots.last().and_then(|snapshot| snapshot.edited_at);
    let reports: Vec<ReportRow> = sqlx::query_as(
        "select r.id, r.reason, r.note, r.created_at, r.snapshot_id, u.id as reporter_id, \
                u.display_name as reporter_display_name, u.job_title as reporter_job_title, \
                u.department as reporter_department, u.photo_media_id as reporter_photo \
         from content_reports r join users u on u.id = r.reporter_id \
         where r.case_id = $1 order by r.created_at desc, r.id desc limit $2",
    )
    .bind(row.id)
    .bind(MAX_REPORTS_SHOWN)
    .fetch_all(&mut *conn)
    .await?;
    let live = live(&mut *conn, &row, viewer, latest_edit).await?;
    Ok(ModerationCase {
        id: row.id,
        content_kind: row.content_kind,
        status: row.status,
        place: row.place(viewer)?,
        author: row.author(),
        excerpt: extras.excerpt(row.id),
        report_count: row.report_count,
        reasons: extras.reasons(row.id),
        opened_at: row.opened_at,
        last_reported_at: row.last_reported_at,
        resolution: row.resolution()?,
        snapshots,
        reports: reports
            .into_iter()
            .map(|report| CaseReport {
                id: report.id,
                reporter: UserSummary {
                    id: report.reporter_id,
                    display_name: report.reporter_display_name,
                    job_title: report.reporter_job_title,
                    department: report.reporter_department,
                    photo: report.reporter_photo,
                },
                reason: report.reason,
                note: report.note,
                created_at: report.created_at,
                snapshot_id: report.snapshot_id,
            })
            .collect(),
        live,
    })
}

/// Moderation overview
///
/// Which cases the caller moderates (`organisation`, `groups` or `none`) and how many are open,
/// up to 100 ("99+"): for a badge, and for deciding whether to offer the queue at all.
#[utoipa::path(
    get,
    path = "/v1/moderation/overview",
    tag = "moderation",
    operation_id = "getModerationOverview",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The caller's moderation overview.", body = ModerationOverview),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn overview(auth: AuthSession) -> Result<Json<ModerationOverview>, ApiError> {
    let mut conn = auth.db.acquire().await?;
    let viewer = viewer_now(&mut conn, &auth.user, false).await?;
    let scope = scope_of(&mut conn, &viewer).await?;
    let open_cases: i64 = match scope {
        ModerationScope::None => 0,
        ModerationScope::Organisation => {
            sqlx::query_scalar(concat!(
                "select count(*) from (select 1 from moderation_cases mc \
                 where mc.status = 'open' and ",
                sql_moderates_any_case!("$1"),
                " limit $2) as open"
            ))
            .bind(auth.user.id)
            .bind(MAX_OPEN_COUNT)
            .fetch_one(&mut *conn)
            .await?
        }
        ModerationScope::Groups => {
            sqlx::query_scalar(concat!(
                "select count(*) from (select 1 from moderation_cases mc ",
                group_moderator_join!(),
                "where mc.status = 'open' and ",
                sql_moderates_group_case!(),
                " limit $2) as open"
            ))
            .bind(auth.user.id)
            .bind(MAX_OPEN_COUNT)
            .fetch_one(&mut *conn)
            .await?
        }
    };
    Ok(Json(ModerationOverview { scope, open_cases }))
}

/// Moderation cases
///
/// The cases the caller moderates: reports gathered by the post, comment or chat message they're
/// about. Open cases come oldest first, so nothing waits forever; resolved ones most recently
/// decided first. Owners and admins see every case, a group's admins and moderators its posts'
/// and comments' (not while it's deleted); nobody sees a case about what they wrote. A chat message's case lists no
/// author or excerpt: open it to see the message (which is audited).
#[utoipa::path(
    get,
    path = "/v1/moderation/cases",
    tag = "moderation",
    operation_id = "listModerationCases",
    security(("session" = []), ("bearer" = [])),
    params(CasesQuery),
    responses(
        (status = 200, description = "A page of cases.", body = ModerationCasesPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller moderates nothing.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `status`, `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<CasesQuery>,
) -> Result<Json<ModerationCasesPage>, ApiError> {
    let status = match query.status.as_deref().map(str::trim) {
        None | Some("") => CaseStatus::Open,
        Some(text) => CaseStatus::try_from(text.to_owned())
            .map_err(|_| ApiError::invalid("status", "Choose open or resolved."))?,
    };
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let mut conn = auth.db.acquire().await?;
    let viewer_now = viewer_now(&mut conn, &auth.user, false).await?;
    let scope = scope_of(&mut conn, &viewer_now).await?;
    policy::list_cases(scope)?;
    let groups = scope == ModerationScope::Groups;
    let viewer = auth.user.id;
    let rows: Vec<CaseRow> = match status {
        CaseStatus::Open => {
            let cursor = OpenCursor::decode(query.cursor.as_deref())?;
            let sql = if groups {
                concat!(
                    select_cases!(),
                    group_moderator_join!(),
                    "where ",
                    sql_moderates_group_case!(),
                    " and ",
                    open_page!()
                )
            } else {
                concat!(
                    select_cases!(),
                    "where ",
                    sql_moderates_any_case!("$1"),
                    " and ",
                    open_page!()
                )
            };
            sqlx::query_as(sql)
                .bind(viewer)
                .bind(cursor.map(|cursor| cursor.case))
                .bind(limit + 1)
                .fetch_all(&mut *conn)
                .await?
        }
        CaseStatus::Resolved => {
            let cursor = ResolvedCursor::decode(query.cursor.as_deref())?;
            let sql = if groups {
                concat!(
                    select_cases!(),
                    group_moderator_join!(),
                    "where ",
                    sql_moderates_group_case!(),
                    " and ",
                    resolved_page!()
                )
            } else {
                concat!(
                    select_cases!(),
                    "where ",
                    sql_moderates_any_case!("$1"),
                    " and ",
                    resolved_page!()
                )
            };
            sqlx::query_as(sql)
                .bind(viewer)
                .bind(cursor.as_ref().map(|cursor| cursor.resolved_at))
                .bind(cursor.as_ref().map(|cursor| cursor.case))
                .bind(limit + 1)
                .fetch_all(&mut *conn)
                .await?
        }
    };
    let (rows, next_cursor) = match status {
        CaseStatus::Open => page::split(rows, limit, |last: &CaseRow| OpenCursor { case: last.id }),
        CaseStatus::Resolved => page::split(rows, limit, |last: &CaseRow| ResolvedCursor {
            resolved_at: last.resolved_at.unwrap_or(last.opened_at),
            case: last.id,
        }),
    };
    let mut extras = CaseExtras::load(&mut conn, &rows).await?;
    let items = rows
        .into_iter()
        .map(|row| summarise(row, &mut extras, &viewer_now))
        .collect::<Result<_, _>>()?;
    Ok(Json(ModerationCasesPage { items, next_cursor }))
}

/// A moderation case
///
/// A case in full: what was reported, as it was (a snapshot each time it was reported after an
/// edit), the reports and who made them, and what became of the item. For those who moderate
/// it; `not_found` for everyone else. Opening a chat message's case is audited every time, as
/// is the answer to a decision about one.
#[utoipa::path(
    get,
    path = "/v1/moderation/cases/{id}",
    tag = "moderation",
    operation_id = "getModerationCase",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The case's ID.")),
    responses(
        (status = 200, description = "The case.", body = ModerationCase),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such case the caller moderates.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<ModerationCase>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let viewer = viewer_now(&mut tx, &auth.user, false).await?;
    let row = load_case(&mut tx, &id, &viewer, false).await?;
    let case = show(&mut tx, row, &auth, &viewer).await?;
    tx.commit().await?;
    Ok(Json(case))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_and_resolved_cursors_dont_fit_each_other() {
        let open = OpenCursor {
            case: Uuid::now_v7(),
        }
        .encode();
        let resolved = ResolvedCursor {
            resolved_at: OffsetDateTime::now_utc(),
            case: Uuid::now_v7(),
        }
        .encode();

        assert!(ResolvedCursor::decode(Some(&open)).is_err());
        assert!(OpenCursor::decode(Some(&resolved)).is_err());
    }
}
