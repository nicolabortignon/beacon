//! Groups: finding, creating, viewing, changing and archiving them, and the company group that
//! everyone belongs to. Membership is in [`members`], join requests in [`requests`].
//!
//! Who may do what is decided in [`crate::policy`]. A group the caller can't see answers
//! `404 not_found` on every endpoint, so secret groups never show that they exist to anyone
//! outside them but the organisation's owners and admins, who see and read every group
//! (`policy::reads_every_group`, Peacock) and take part only once they join.

pub(crate) mod members;
pub(crate) mod requests;

use std::collections::{HashMap, HashSet};
use std::net::IpAddr;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, ApiQuery, FieldError, Problem};
use crate::page::{self, Cursor};
use crate::policy::{self, Actor, GroupFacts, sql_can_see_group, sql_group_live, sql_required_for};
use crate::realtime::{self, Change, Scope};
use crate::users::{self, OrgRole, User};
use crate::{AppState, validate};

/// Longest group name, in characters.
pub const MAX_NAME: usize = 80;
/// Longest group description, in characters.
pub const MAX_DESCRIPTION: usize = 1000;
/// Most groups `GET /groups?scope=mine` lists.
const MAX_MINE: i64 = 500;
/// Longest search query, in characters.
const MAX_QUERY: usize = 100;
/// How close a fuzzy name match must be (pg_trgm word similarity, 0 to 1).
const FUZZY_THRESHOLD: &str = "0.4";
/// The company group's name when it's created.
const COMPANY_NAME: &str = "Everyone";

/// Who can find a group and read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum GroupPrivacy {
    /// Anyone can find it, read it and join it.
    Open,
    /// Anyone can find it; only members read it, and admins approve who joins.
    Closed,
    /// Only members know it exists.
    Secret,
}

impl GroupPrivacy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Closed => "closed",
            Self::Secret => "secret",
        }
    }

    /// How many people can see the group: more for open groups, fewest for secret ones.
    pub fn audience(self) -> u8 {
        match self {
            Self::Secret => 0,
            Self::Closed => 1,
            Self::Open => 2,
        }
    }
}

impl TryFrom<String> for GroupPrivacy {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "open" => Ok(Self::Open),
            "closed" => Ok(Self::Closed),
            "secret" => Ok(Self::Secret),
            _ => Err(format!("unknown group privacy {value:?}")),
        }
    }
}

/// Who may post in a group.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum GroupPosting {
    /// Every member.
    Members,
    /// Only the group's admins and moderators.
    Admins,
}

impl GroupPosting {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Members => "members",
            Self::Admins => "admins",
        }
    }
}

impl TryFrom<String> for GroupPosting {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "members" => Ok(Self::Members),
            "admins" => Ok(Self::Admins),
            _ => Err(format!("unknown group posting {value:?}")),
        }
    }
}

/// A member's role in a group.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum GroupRole {
    /// Runs the group: settings, members and roles.
    Admin,
    /// Manages members, join requests and posts.
    Moderator,
    Member,
}

impl GroupRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Moderator => "moderator",
            Self::Member => "member",
        }
    }

    /// Reads an optional role from the database.
    pub(crate) fn parse(value: Option<String>) -> Result<Option<Self>, ApiError> {
        value
            .map(Self::try_from)
            .transpose()
            .map_err(|error| ApiError::Internal(anyhow::Error::msg(error)))
    }
}

impl TryFrom<String> for GroupRole {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "admin" => Ok(Self::Admin),
            "moderator" => Ok(Self::Moderator),
            "member" => Ok(Self::Member),
            _ => Err(format!("unknown group role {value:?}")),
        }
    }
}

/// A group as listed.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupSummary {
    pub id: Uuid,
    #[schema(example = "Engineering")]
    pub name: String,
    pub privacy: GroupPrivacy,
    pub posting: GroupPosting,
    /// The company-wide group everyone belongs to.
    pub is_company: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub archived_at: Option<OffsetDateTime>,
    /// Active members.
    pub member_count: i64,
    /// When the latest post was written.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub last_post_at: Option<OffsetDateTime>,
    /// The caller's role, or `null` when they aren't a member.
    #[schema(required = true)]
    pub viewer_role: Option<GroupRole>,
    /// Whether the caller may post in the group now (as `Group.viewer.canPost`).
    pub viewer_can_post: bool,
}

/// What the caller may do in a group. The server decides; clients use it to offer actions, and
/// the server still has the final say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupViewer {
    /// They've asked to join and are waiting for an answer.
    pub pending_request: bool,
    pub can_post: bool,
    /// Change the name, description, privacy and posting.
    pub can_edit: bool,
    /// Archive the group, or unarchive it.
    pub can_archive: bool,
    /// Add members and answer join requests.
    pub can_manage_members: bool,
    pub can_change_roles: bool,
    /// Join straight away: open groups, and closed and secret ones for organisation owners and
    /// admins, even with a pending request (joining closes it). Their joining a closed or secret
    /// group is audited, and a secret group's members are told (`org_admin_joined`).
    pub can_join: bool,
    /// Ask to join: closed groups, for everyone but organisation owners and admins.
    pub can_request: bool,
    /// Leaving can still fail with `last_admin` when they're the group's only admin. `false`
    /// while the group is required for them (`isRequired`).
    pub can_leave: bool,
    /// The organisation requires the caller to be in this group (Gacrux), so they can't leave it
    /// until an owner or admin stops requiring it.
    pub is_required: bool,
}

/// A group, with what the caller may do in it.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    #[serde(flatten)]
    pub summary: GroupSummary,
    /// Plain text.
    pub description: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    pub viewer: GroupViewer,
}

/// The group a post belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct GroupRef {
    pub id: Uuid,
    #[schema(example = "Engineering")]
    pub name: String,
    pub privacy: GroupPrivacy,
}

/// A group as stored, with the caller's role in it.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct GroupRow {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    #[sqlx(try_from = "String")]
    pub privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    pub posting: GroupPosting,
    pub is_company: bool,
    pub archived_at: Option<OffsetDateTime>,
    /// Deleted from the console: nobody sees it ([`policy::see_group`]).
    pub deleted: bool,
    pub last_post_at: Option<OffsetDateTime>,
    pub created_at: OffsetDateTime,
    /// Filled in by [`count_members`].
    #[sqlx(default)]
    pub member_count: i64,
    pub viewer_role: Option<String>,
    /// Single groups only: whether the caller has a pending join request.
    #[sqlx(default)]
    pub pending_request: bool,
    /// Single groups only: whether the group is required, for anyone.
    #[sqlx(default)]
    pub required: bool,
    /// Single groups only: whether its requirement covers the caller
    /// ([`policy::required_for`]).
    #[sqlx(default)]
    pub viewer_required: bool,
    /// The discover list only: the name as sorted (by Postgres's `lower`).
    #[sqlx(default)]
    pub sort_name: String,
}

/// The columns of [`GroupRow`] (but `member_count`, `pending_request` and `sort_name`) for a
/// query on `groups g` joined to the caller's membership `vm`, as a literal for `concat!`.
macro_rules! group_columns {
    () => {
        "g.id, g.name, g.description, g.privacy, g.posting, g.is_company, g.archived_at, \
         g.deleted_at is not null as deleted, g.last_post_at, g.created_at, \
         vm.role as viewer_role"
    };
}

/// Fills in the groups' counts of active members, with one grouped query for all of them.
async fn count_members<'e>(
    db: impl PgExecutor<'e>,
    groups: &mut [GroupRow],
) -> Result<(), sqlx::Error> {
    if groups.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = groups.iter().map(|group| group.id).collect();
    let counts: HashMap<Uuid, i64> = sqlx::query_as::<_, (Uuid, i64)>(
        "select gm.group_id, count(*) from group_members gm join users u on u.id = gm.user_id \
         where gm.group_id = any($1) and u.status = 'active' group by gm.group_id",
    )
    .bind(&ids)
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();
    for group in groups {
        group.member_count = counts.get(&group.id).copied().unwrap_or(0);
    }
    Ok(())
}

/// Selects a single [`GroupRow`] for the caller `$1` and the group `$2`, as a literal for
/// `concat!`.
macro_rules! select_group {
    () => {
        concat!(
            "select ",
            group_columns!(),
            ", exists (select 1 from group_join_requests r where r.group_id = g.id \
               and r.user_id = $1 and r.status = 'pending') as pending_request, \
             exists (select 1 from group_requirements rq where rq.group_id = g.id) as required, ",
            sql_required_for!(
                "$1",
                "coalesce((select vu.is_sample from users vu where vu.id = $1), false)"
            ),
            " as viewer_required \
             from groups g left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
             where g.id = $2"
        )
    };
}

impl GroupRow {
    pub fn facts(&self) -> GroupFacts {
        GroupFacts {
            privacy: self.privacy,
            posting: self.posting,
            is_company: self.is_company,
            archived: self.archived_at.is_some(),
            deleted: self.deleted,
        }
    }

    pub fn actor(&self, org_role: OrgRole) -> Result<Actor, ApiError> {
        Ok(Actor {
            org_role,
            group_role: GroupRole::parse(self.viewer_role.clone())?,
        })
    }

    fn summary(self, org_role: OrgRole) -> Result<GroupSummary, ApiError> {
        let viewer_can_post = policy::post(&self.facts(), &self.actor(org_role)?).is_ok();
        Ok(GroupSummary {
            viewer_role: GroupRole::parse(self.viewer_role)?,
            viewer_can_post,
            id: self.id,
            name: self.name,
            privacy: self.privacy,
            posting: self.posting,
            is_company: self.is_company,
            archived_at: self.archived_at,
            member_count: self.member_count,
            last_post_at: self.last_post_at,
        })
    }

    /// The group as `org_role`'s holder sees it, with what they may do in it.
    pub fn into_group(self, org_role: OrgRole) -> Result<Group, ApiError> {
        let facts = self.facts();
        let actor = self.actor(org_role)?;
        let viewer = GroupViewer {
            pending_request: self.pending_request,
            can_post: policy::post(&facts, &actor).is_ok(),
            can_edit: policy::edit_group(&facts, &actor).is_ok(),
            can_archive: if facts.archived {
                policy::unarchive(&facts, &actor)
            } else {
                policy::archive(&facts, &actor)
                    .and_then(|()| policy::archive_required_group(self.required))
            }
            .is_ok(),
            can_manage_members: policy::manage_members(&facts, &actor).is_ok(),
            can_change_roles: policy::change_roles(&facts, &actor).is_ok(),
            can_join: policy::join(&facts, &actor).is_ok(),
            can_request: policy::request_to_join(&facts, &actor).is_ok(),
            can_leave: policy::leave(&facts, &actor)
                .and_then(|()| policy::stay_in_required_group(self.viewer_required, true))
                .is_ok(),
            is_required: self.viewer_required,
        };
        let description = self.description.clone();
        let created_at = self.created_at;
        Ok(Group {
            summary: self.summary(org_role)?,
            description,
            created_at,
            viewer,
        })
    }
}

/// A group ID from a path: `not_found` if it isn't one.
pub(crate) fn parse_id(id: &str) -> Result<Uuid, ApiError> {
    id.parse().map_err(|_| ApiError::NotFound)
}

/// The group `id` with `viewer`'s role in it, if it exists.
pub(crate) async fn load(
    conn: &mut PgConnection,
    id: Uuid,
    viewer: Uuid,
) -> Result<Option<GroupRow>, sqlx::Error> {
    let group: Option<GroupRow> = sqlx::query_as(select_group!())
        .bind(viewer)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(mut group) = group else {
        return Ok(None);
    };
    count_members(conn, std::slice::from_mut(&mut group)).await?;
    Ok(Some(group))
}

/// The groups `ids` that `viewer` can see (every live group, when they read every group), as
/// listed, in no particular order. Search loads its results with it.
pub(crate) async fn visible_summaries(
    conn: &mut PgConnection,
    viewer: &User,
    ids: &[Uuid],
) -> Result<Vec<GroupSummary>, ApiError> {
    let mut rows: Vec<GroupRow> = sqlx::query_as(concat!(
        "select ",
        group_columns!(),
        " from groups g left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where g.id = any($2) and ",
        sql_can_see_group!("$3")
    ))
    .bind(viewer.id)
    .bind(ids)
    .bind(policy::reads_every_group(viewer.org_role))
    .fetch_all(&mut *conn)
    .await?;
    count_members(&mut *conn, &mut rows).await?;
    rows.into_iter()
        .map(|row| row.summary(viewer.org_role))
        .collect()
}

/// Waits for the group's row lock and holds it until the transaction ends, so changes to one
/// group's members, settings, pins and posts happen one at a time. `for no key update` leaves
/// rows that only refer to the group, such as new members, free to be written meanwhile.
pub(crate) async fn lock_row(conn: &mut PgConnection, id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("select 1 from groups where id = $1 for no key update")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}

/// The group at path `id` if the caller can see it; otherwise `not_found`.
pub(crate) async fn visible(auth: &AuthSession, id: &str) -> Result<GroupRow, ApiError> {
    let mut conn = auth.db.acquire().await?;
    let group = load(&mut conn, parse_id(id)?, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    policy::see_group(&group.facts(), &group.actor(auth.user.org_role)?)?;
    Ok(group)
}

/// Records that the caller opened `group` (its page, its feed, or a post or comment thread in
/// it) when the rules say so ([`policy::audit_reading`]: an owner or admin outside a secret
/// group), as `group.read_as_org_admin`, at most once per person and group within
/// [`audit::READ_AUDIT_WINDOW_SECONDS`]. Call it once the read has succeeded, outside any
/// transaction of the read's: it writes in one of its own, and a failure is logged, never the
/// read's failure.
pub(crate) async fn audit_reading(
    auth: &AuthSession,
    group: Uuid,
    facts: &GroupFacts,
    actor: &Actor,
) {
    if !policy::audit_reading(facts, actor) {
        return;
    }
    let entry = audit::Entry {
        actor: Some(auth.user.id),
        action: Action::GroupReadAsOrgAdmin,
        target_id: Some(group),
        details: json!({
            "orgRole": actor.org_role.as_str(),
            "privacy": facts.privacy.as_str(),
        }),
        ip: auth.meta.ip,
    };
    if let Err(error) =
        audit::record_unless_recent(&auth.db, entry, audit::READ_AUDIT_WINDOW_SECONDS).await
    {
        tracing::warn!(%error, %group, "couldn't audit an owner or admin reading a secret group");
    }
}

/// [`audit_reading`] for each group of a page of posts `viewer` has just been answered (a
/// hashtag's feed, Saved): each group once, whatever its posts on the page. Only the secret
/// groups an owner or admin reads without being in them are recorded, at most once an hour each.
pub(crate) async fn audit_page_reading(auth: &AuthSession, groups: &[(Uuid, GroupFacts, Actor)]) {
    let mut seen = HashSet::new();
    for (group, facts, actor) in groups {
        if seen.insert(*group) {
            audit_reading(auth, *group, facts, actor).await;
        }
    }
}

/// Like [`visible`], then locks the group's row (see [`lock_row`]) and loads it again, so what
/// the caller may do is decided on the group as it is once the lock is theirs. Only people who
/// can see the group ever wait for its lock.
pub(crate) async fn lock_visible(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: &str,
) -> Result<(GroupRow, GroupFacts, Actor), ApiError> {
    let id = parse_id(id)?;
    let group = load(&mut *conn, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    policy::see_group(&group.facts(), &group.actor(auth.user.org_role)?)?;
    lock_row(&mut *conn, id).await?;
    // A statement of its own, so it sees whatever changed while waiting for the lock.
    let group = load(&mut *conn, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let facts = group.facts();
    let actor = group.actor(auth.user.org_role)?;
    policy::see_group(&facts, &actor)?;
    Ok((group, facts, actor))
}

/// Adds `user` to `group` as `role` unless they're already a member, and closes their pending
/// join request: approved by `by` when someone let them in, cancelled when they joined by
/// themselves. Returns whether they were added.
pub(crate) async fn add_member(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
    role: GroupRole,
    by: Uuid,
) -> Result<bool, sqlx::Error> {
    let added = sqlx::query(
        "insert into group_members (group_id, user_id, role) values ($1, $2, $3) \
         on conflict do nothing",
    )
    .bind(group)
    .bind(user)
    .bind(role.as_str())
    .execute(&mut *conn)
    .await?
    .rows_affected()
        == 1;
    sqlx::query(
        "update group_join_requests \
         set status = case when $3 = $2 then 'cancelled' else 'approved' end, \
             decided_at = now(), decided_by = $3 \
         where group_id = $1 and user_id = $2 and status = 'pending'",
    )
    .bind(group)
    .bind(user)
    .bind(by)
    .execute(&mut *conn)
    .await?;
    if added {
        membership_changed(conn, group, user, Some(role)).await?;
    }
    Ok(added)
}

/// Tells `user` that their membership of `group`, or their request to join it, changed: they
/// now have `role` (`None`: not a member). Call [`crate::realtime::Realtime::wake`] once
/// committed.
pub(crate) async fn membership_changed(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
    role: Option<GroupRole>,
) -> Result<(), sqlx::Error> {
    let changed = Change::MembershipChanged {
        group_id: group,
        role,
    };
    realtime::emit(conn, [(Scope::Person(user), changed)]).await
}

/// Creates the company group, "Everyone", with `owner` as its admin. First-run setup calls this.
pub(crate) async fn create_company_group(
    conn: &mut PgConnection,
    owner: Uuid,
    ip: Option<IpAddr>,
) -> Result<(), sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into groups (id, name, privacy, posting, is_company, created_by) \
         values ($1, $2, 'open', 'admins', true, $3)",
    )
    .bind(id)
    .bind(COMPANY_NAME)
    .bind(owner)
    .execute(&mut *conn)
    .await?;
    let role = policy::company_group_role(OrgRole::Owner);
    add_member(conn, id, owner, role, owner).await?;
    audit::record(
        conn,
        audit::Entry {
            actor: Some(owner),
            action: Action::GroupCreated,
            target_id: Some(id),
            details: json!({
                "name": COMPANY_NAME, "privacy": "open", "posting": "admins", "isCompany": true,
            }),
            ip,
        },
    )
    .await
}

/// Puts a newcomer in the company group, with the group role matching `org_role`. Accepting an
/// invite calls this.
pub(crate) async fn join_company_group(
    conn: &mut PgConnection,
    user: Uuid,
    org_role: OrgRole,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into group_members (group_id, user_id, role) \
         select id, $1, $2 from groups where is_company on conflict do nothing",
    )
    .bind(user)
    .bind(policy::company_group_role(org_role).as_str())
    .execute(conn)
    .await?;
    Ok(())
}

/// Which groups to list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum GroupScope {
    /// Every group the caller is in.
    Mine,
    /// Open and closed groups the caller isn't in; secret ones too for the organisation's owners
    /// and admins.
    Discover,
}

/// Group list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct GroupListQuery {
    /// `mine` (the default) or `discover`.
    #[param(inline)]
    pub scope: Option<GroupScope>,
    /// Discover only: matches group names, forgiving typos.
    #[param(example = "eng")]
    pub q: Option<String>,
    /// Discover only: the `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Discover only: page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// A list of groups.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupPage {
    pub items: Vec<GroupSummary>,
    /// Pass as `cursor` for the next page; `null` on the last page (always, for `mine`).
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Where a page of the discover list ends: the last group's sort name and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct NameCursor {
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "g")]
    id: Uuid,
}

impl Cursor for NameCursor {}

/// Groups
///
/// `scope=mine` (the default): every group the caller is in, up to 500, archived ones included:
/// the company group first, then by latest post (newest first, groups without posts last), then
/// by name. `scope=discover`: open and closed groups the caller isn't in and that aren't
/// archived (secret ones too, for the organisation's owners and admins), by name, paginated with
/// `cursor` and `limit`; `q` matches names, forgiving typos. Deleted groups are never listed.
#[utoipa::path(
    get,
    path = "/v1/groups",
    tag = "groups",
    operation_id = "listGroups",
    security(("session" = []), ("bearer" = [])),
    params(GroupListQuery),
    responses(
        (status = 200, description = "Groups.", body = GroupPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `scope`, `limit`, `cursor` or `q`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<GroupListQuery>,
) -> Result<Json<GroupPage>, ApiError> {
    if query.scope.unwrap_or(GroupScope::Mine) == GroupScope::Discover {
        return discover(&auth, &query).await.map(Json);
    }
    let mut rows = sqlx::query_as::<_, GroupRow>(concat!(
        "select ",
        group_columns!(),
        " from groups g join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where ",
        sql_group_live!(),
        " order by g.is_company desc, g.last_post_at desc nulls last, lower(g.name), g.id \
         limit $2"
    ))
    .bind(auth.user.id)
    .bind(MAX_MINE)
    .fetch_all(&auth.db)
    .await?;
    count_members(&auth.db, &mut rows).await?;
    Ok(Json(GroupPage {
        items: rows
            .into_iter()
            .map(|row| row.summary(auth.user.org_role))
            .collect::<Result<_, _>>()?,
        next_cursor: None,
    }))
}

/// Open and closed groups the caller isn't in and that aren't archived, by name; secret ones too
/// for whoever reads every group ([`policy::reads_every_group`]).
async fn discover(auth: &AuthSession, query: &GroupListQuery) -> Result<GroupPage, ApiError> {
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    // Control characters are spaces, as in search (a NUL can't even reach Postgres).
    let search = Some(crate::search::clean(query.q.as_deref()))
        .filter(|q| !q.is_empty())
        .map(|q| q.to_lowercase());
    if search
        .as_ref()
        .is_some_and(|q| q.chars().count() > MAX_QUERY)
    {
        return Err(ApiError::invalid("q", "Use at most 100 characters."));
    }
    let cursor = NameCursor::decode_named(query.cursor.as_deref(), |cursor| &cursor.name)?;
    let pattern = search.as_deref().map(like_pattern);

    let mut tx = auth.db.begin().await?;
    sqlx::query("select set_config('pg_trgm.word_similarity_threshold', $1, true)")
        .bind(FUZZY_THRESHOLD)
        .execute(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, GroupRow>(concat!(
        "select ",
        group_columns!(),
        ", lower(g.name) as sort_name \
         from groups g left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where vm.user_id is null and g.archived_at is null and g.deleted_at is null \
           and (g.privacy in ('open', 'closed') or $7) \
           and ($2::text is null or lower(g.name) like $3 or $2 <% lower(g.name)) \
           and (lower(g.name), g.id) > (coalesce($4::text, ''), coalesce($5::uuid, '00000000-0000-0000-0000-000000000000')) \
         order by lower(g.name), g.id limit $6"
    ))
    .bind(auth.user.id)
    .bind(search.as_deref())
    .bind(pattern.as_deref())
    .bind(cursor.as_ref().map(|cursor| cursor.name.as_str()))
    .bind(cursor.as_ref().map(|cursor| cursor.id))
    .bind(limit + 1)
    .bind(policy::reads_every_group(auth.user.org_role))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let (mut rows, next_cursor) = page::split(rows, limit, |last: &GroupRow| NameCursor {
        name: last.sort_name.clone(),
        id: last.id,
    });
    count_members(&auth.db, &mut rows).await?;
    Ok(GroupPage {
        items: rows
            .into_iter()
            .map(|row| row.summary(auth.user.org_role))
            .collect::<Result<_, _>>()?,
        next_cursor,
    })
}

/// A LIKE pattern matching `text` anywhere.
pub(crate) fn like_pattern(text: &str) -> String {
    format!("%{}%", escape_like(text))
}

/// `text` with LIKE's wildcards and escape character escaped.
pub(crate) fn escape_like(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Create a group.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateGroupRequest {
    /// 1 to 80 characters.
    #[schema(example = "Engineering")]
    pub name: String,
    /// Plain text, up to 1,000 characters.
    #[serde(default)]
    #[schema(nullable = false)]
    pub description: Option<String>,
    pub privacy: GroupPrivacy,
    /// Defaults to `members`.
    #[serde(default)]
    #[schema(nullable = false)]
    pub posting: Option<GroupPosting>,
}

fn check_name(errors: &mut Vec<FieldError>, name: &str) -> Option<String> {
    validate::required_line(name, MAX_NAME)
        .map_err(|message| errors.push(FieldError::new("name", message)))
        .ok()
}

fn check_description(errors: &mut Vec<FieldError>, description: &str) -> Option<String> {
    validate::optional_text(description, MAX_DESCRIPTION)
        .map(Option::unwrap_or_default)
        .map_err(|message| errors.push(FieldError::new("description", message)))
        .ok()
}

/// Create a group
///
/// Creates a group with the caller as its admin. Creating groups, posts and comments shares one
/// limit: 20 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/groups",
    tag = "groups",
    operation_id = "createGroup",
    security(("session" = []), ("bearer" = [])),
    request_body = CreateGroupRequest,
    responses(
        (status = 201, description = "Created.", body = Group),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<CreateGroupRequest>,
) -> Result<Response, ApiError> {
    policy::create_group(auth.user.org_role)?;
    let mut errors = Vec::new();
    let name = check_name(&mut errors, &request.name);
    let description = check_description(
        &mut errors,
        request.description.as_deref().unwrap_or_default(),
    );
    let (Some(name), Some(description)) = (name, description) else {
        return Err(ApiError::Validation(errors));
    };
    let posting = request.posting.unwrap_or(GroupPosting::Members);
    state
        .rate_limiter()
        .check(&[(Limit::Create, rate_limit::user_key(auth.user.id))])?;

    let id = Uuid::now_v7();
    let mut tx = auth.db.begin().await?;
    sqlx::query(
        "insert into groups (id, name, description, privacy, posting, created_by) \
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(&name)
    .bind(&description)
    .bind(request.privacy.as_str())
    .bind(posting.as_str())
    .bind(auth.user.id)
    .execute(&mut *tx)
    .await?;
    add_member(&mut tx, id, auth.user.id, GroupRole::Admin, auth.user.id).await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::GroupCreated,
            target_id: Some(id),
            details: json!({
                "name": name, "privacy": request.privacy.as_str(), "posting": posting.as_str(),
            }),
            ip: auth.meta.ip,
        },
    )
    .await?;
    let group = load(&mut tx, id, auth.user.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a new group vanished"))?
        .into_group(auth.user.org_role)?;
    tx.commit().await?;
    state.realtime().wake();
    Ok((StatusCode::CREATED, Json(group)).into_response())
}

/// A group
///
/// A group the caller can see, with what they may do in it. The organisation's owners and
/// admins see every group, secret ones included; an owner or admin opening a secret group they
/// aren't in is audited (`group.read_as_org_admin`, at most once an hour per group).
#[utoipa::path(
    get,
    path = "/v1/groups/{id}",
    tag = "groups",
    operation_id = "getGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "The group.", body = Group),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a secret group the caller isn't in (and isn't an owner or admin of the organisation).", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Group>, ApiError> {
    let group = visible(&auth, &id).await?;
    let (id, facts, actor) = (group.id, group.facts(), group.actor(auth.user.org_role)?);
    let shown = group.into_group(auth.user.org_role)?;
    audit_reading(&auth, id, &facts, &actor).await;
    Ok(Json(shown))
}

/// Changes to a group's settings. Fields left out stay as they are.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupUpdate {
    /// 1 to 80 characters.
    #[serde(default, deserialize_with = "not_null")]
    #[schema(value_type = String, example = "Engineering")]
    pub name: Option<String>,
    /// Plain text, up to 1,000 characters; empty or `null` clears it.
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>)]
    pub description: Option<Option<String>>,
    /// A group can always become more private (open, closed, secret). It can become less
    /// private only while it has no posts.
    #[serde(default, deserialize_with = "not_null")]
    #[schema(value_type = GroupPrivacy)]
    pub privacy: Option<GroupPrivacy>,
    #[serde(default, deserialize_with = "not_null")]
    #[schema(value_type = GroupPosting)]
    pub posting: Option<GroupPosting>,
}

/// A field that may be left out but not sent as `null`.
pub(crate) fn not_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

/// Tells a field sent as `null` (`Some(None)`) from one left out (`None`, via `default`).
fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Change a group
///
/// Changes a group's name, description, privacy or posting. For the group's admins. A group can
/// always become more private; it can become less private only while it has no posts
/// (`privacy_widening`). Making it secret cancels its pending join requests. The company group
/// stays open (`company_group`). Changes are audited by field name.
#[utoipa::path(
    patch,
    path = "/v1/groups/{id}",
    tag = "groups",
    operation_id = "updateGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = GroupUpdate,
    responses(
        (status = 200, description = "The changed group.", body = Group),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a group admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`privacy_widening` or `company_group`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(update): ApiJson<GroupUpdate>,
) -> Result<Json<Group>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (current, facts, actor) = lock_visible(&mut tx, &auth, &id).await?;
    policy::edit_group(&facts, &actor)?;

    let privacy = update.privacy.unwrap_or(current.privacy);
    let posting = update.posting.unwrap_or(current.posting);
    if privacy.audience() > current.privacy.audience() {
        let has_posts = has_posts(&mut tx, current.id).await?;
        policy::change_privacy(&facts, &actor, privacy, has_posts)?;
    } else {
        policy::change_privacy(&facts, &actor, privacy, false)?;
    }
    // Validation comes after the conflicts, like every other answer.
    let mut errors = Vec::new();
    let name = update.name.map(|name| check_name(&mut errors, &name));
    let description = update.description.map(|description| {
        check_description(&mut errors, description.as_deref().unwrap_or_default())
    });
    if !errors.is_empty() {
        return Err(ApiError::Validation(errors));
    }
    let name = name.flatten().unwrap_or_else(|| current.name.clone());
    let description = description
        .flatten()
        .unwrap_or_else(|| current.description.clone());

    let changed: Vec<&str> = [
        ("name", name != current.name),
        ("description", description != current.description),
        ("privacy", privacy != current.privacy),
        ("posting", posting != current.posting),
    ]
    .into_iter()
    .filter_map(|(field, changed)| changed.then_some(field))
    .collect();
    if !changed.is_empty() {
        state
            .rate_limiter()
            .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
        sqlx::query(
            "update groups set name = $2, description = $3, privacy = $4, posting = $5, \
                    updated_at = now() \
             where id = $1",
        )
        .bind(current.id)
        .bind(&name)
        .bind(&description)
        .bind(privacy.as_str())
        .bind(posting.as_str())
        .execute(&mut *tx)
        .await?;
        if privacy == GroupPrivacy::Secret && current.privacy != GroupPrivacy::Secret {
            cancel_join_requests(&mut tx, current.id, auth.user.id).await?;
        }
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupUpdated,
                target_id: Some(current.id),
                details: json!({"fields": changed}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let group = load(&mut tx, current.id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .into_group(auth.user.org_role)?;
    tx.commit().await?;
    Ok(Json(group))
}

/// Archive a group
///
/// Archives a group: everyone who could read it still can, but nobody can post in it, edit its
/// posts, join it or ask to join until it's unarchived. For the group's admins, and the
/// organisation's owners and admins as oversight. The company group can't be archived, nor a
/// required group until an owner or admin stops requiring it (`required_group`). Archiving an
/// archived group changes nothing.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/archive",
    tag = "groups",
    operation_id = "archiveGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "The archived group.", body = Group),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`company_group`, or `required_group`: the group is required.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn archive(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Group>, ApiError> {
    set_archived(&state, auth, &id, true).await
}

/// Unarchive a group
///
/// Brings an archived group back. For whoever may archive it. Unarchiving a group that isn't
/// archived changes nothing.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/unarchive",
    tag = "groups",
    operation_id = "unarchiveGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "The group.", body = Group),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unarchive(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Group>, ApiError> {
    set_archived(&state, auth, &id, false).await
}

/// Counts a change to a group's members (joining, asking and cancelling, leaving, deciding
/// requests, adding and removing people, changing roles) against the caller's
/// [`Limit::Membership`]. Called once the change is allowed and the request is sound.
pub(crate) fn limit_membership(state: &AppState, auth: &AuthSession) -> Result<(), ApiError> {
    state
        .rate_limiter()
        .check(&[(Limit::Membership, rate_limit::user_key(auth.user.id))])
}

async fn set_archived(
    state: &AppState,
    auth: AuthSession,
    id: &str,
    archive: bool,
) -> Result<Json<Group>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (current, facts, _) = lock_visible(&mut tx, &auth, id).await?;
    // Organisation owners and admins archive as oversight, so their role counts as it is now,
    // once the group's lock is theirs, not as their session saw it: demoting or deactivating
    // them waits until this commits, and a demotion that came first is seen.
    let org_role = users::current_role_held(&mut tx, auth.user.id)
        .await?
        .ok_or(ApiError::Forbidden(
            "Only active people can archive or unarchive groups.",
        ))?;
    let actor = current.actor(org_role)?;
    if archive {
        policy::archive(&facts, &actor)?;
        // Read under the lock, which every change to a requirement holds.
        policy::archive_required_group(current.required)?;
    } else {
        policy::unarchive(&facts, &actor)?;
    }
    if facts.archived != archive {
        state
            .rate_limiter()
            .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
        sqlx::query(
            "update groups set archived_at = case when $2 then now() end, updated_at = now() \
             where id = $1",
        )
        .bind(current.id)
        .bind(archive)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: if archive {
                    Action::GroupArchived
                } else {
                    Action::GroupUnarchived
                },
                target_id: Some(current.id),
                details: json!({}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let group = load(&mut tx, current.id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .into_group(org_role)?;
    tx.commit().await?;
    Ok(Json(group))
}

/// Whether `group` has posts that aren't deleted: a group with posts can't become less private.
pub(crate) async fn has_posts(conn: &mut PgConnection, group: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "select exists (select 1 from posts where group_id = $1 and deleted_at is null)",
    )
    .bind(group)
    .fetch_one(conn)
    .await
}

/// Cancels `group`'s pending requests to join, as decided `by` whoever made it secret: the
/// people who asked can no longer see it.
pub(crate) async fn cancel_join_requests(
    conn: &mut PgConnection,
    group: Uuid,
    by: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update group_join_requests \
         set status = 'cancelled', decided_at = now(), decided_by = $2 \
         where group_id = $1 and status = 'pending'",
    )
    .bind(group)
    .bind(by)
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_settings_reject_null_but_description_null_clears() {
        let update: GroupUpdate =
            serde_json::from_value(json!({"description": null, "posting": "admins"})).unwrap();
        assert_eq!(update.description, Some(None));
        assert_eq!(update.posting, Some(GroupPosting::Admins));
        assert_eq!(update.name, None);

        for field in ["name", "privacy", "posting"] {
            let body = json!({ field: null });
            assert!(
                serde_json::from_value::<GroupUpdate>(body).is_err(),
                "{field}: null"
            );
        }
        assert!(serde_json::from_value::<GroupUpdate>(json!({"isCompany": true})).is_err());
    }

    #[test]
    fn like_patterns_match_wildcards_literally() {
        assert_eq!(like_pattern("50%_off\\"), "%50\\%\\_off\\\\%");
    }
}
