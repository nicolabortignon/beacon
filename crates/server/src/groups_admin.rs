//! The admin console for groups (Fomalhaut, part 1): owners and admins list every group, find the
//! ones nobody runs any more, appoint admins and change privacy. Archiving stays on the group API
//! (`groups::archive`), which has let organisation owners and admins archive as oversight since
//! 0.0.3. See `docs/plans/2027-01-02-fomalhaut-admin-groups.md`.
//!
//! Who may do what is in `policy` (`can_oversee_groups`, `appoint_group_admin`,
//! `oversee_privacy`). A secret group the caller isn't in stays hidden: it's listed with its ID,
//! privacy, when it was created, whether it's archived or sample data, how many active admins it
//! has and whether anyone is left to appoint; never its name, anything written in it, or how many
//! members it has, and searching never matches it. The audit log already shows owners and admins
//! that such a group exists and its membership changes, but not everything: joining an open group
//! and leaving aren't audited, so member counts would say more, and admin counts say a little
//! more (the plan's decision 2).
//!
//! **A disclosure made on purpose:** appointing an admin in a hidden group, where Beacon picks the
//! member there longest, names that member in the audit log (`group.admin_appointed`), since
//! owners must know who holds admin power in a secret group, as `group.role_changed` already shows
//! them. So it reveals one member to owners and admins; deactivating appointees again and again
//! would reveal more, but each round is destructive and audited under the actor's name.
//!
//! What a caller who can't see a group may never do there is refused before waiting for the
//! group's lock, so only people who can see it, or who may act in it, ever wait for it (as
//! `groups::lock_visible`): the time a refusal takes says nothing about the group's activity.
//! Every change then takes the group's row lock and reads the caller's role again, holding their
//! row until it commits, so someone demoted or deactivated while their request waited acts with
//! the role they have now; every change is audited in the same transaction.
//!
//! **Deleting groups** (part 2): owners and admins delete a group they can see, never the
//! company group, after typing its name (`confirmName`), and restore it later. Deleting is soft:
//! the group is hidden from everyone everywhere (`policy::see_group`, `sql_group_live!`) until
//! it's restored, and comes back as it was. This console is the one place that lists deleted
//! groups (`state=deleted`), so it goes by privacy alone (`policy::hidden_by_privacy`,
//! `sql_privacy_shows_group!`); every action but restoring answers `404` on a deleted group.

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use std::collections::HashMap;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::groups::{self, GroupPosting, GroupPrivacy, GroupRole, GroupRow};
use crate::http::{ApiError, ApiJson, ApiQuery, FieldError, Problem};
use crate::notifications;
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy::{self, Actor, GroupFacts, sql_group_live, sql_privacy_shows_group};
use crate::realtime::{self, Change, Scope};
use crate::required_groups::{self, RequiredScope};
use crate::users::{self, OrgRole, UserSummary};
use crate::{AppState, search};

/// Default page size of the list.
const DEFAULT_LIMIT: i64 = 50;
/// Largest page of the list.
const MAX_LIMIT: i64 = 100;
/// Longest search, in characters.
const MAX_QUERY: usize = 100;
/// How many members, in order, choosing an admin automatically tries before giving up: each may
/// be deactivated while it waits for their row.
const CANDIDATES: i64 = 20;

const OVERSEERS: &str = "Only the organisation's owners and admins can oversee groups.";

/// Whether a group is archived or deleted, as a filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum GroupState {
    Active,
    Archived,
    /// Deleted, and restorable.
    Deleted,
}

impl GroupState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Archived => "archived",
            Self::Deleted => "deleted",
        }
    }
}

/// Longest `confirmName` compared, in characters: far longer than any group's name (80).
const MAX_CONFIRM_NAME: usize = 200;

/// A group as the admin console lists it.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminGroup {
    pub id: Uuid,
    /// `null` for a secret group the caller isn't in: they see that it exists, not what it's
    /// called.
    #[schema(required = true, example = "Design")]
    pub name: Option<String>,
    pub privacy: GroupPrivacy,
    pub is_company: bool,
    /// Made-up groups from sample data.
    pub is_sample: bool,
    /// A secret group the caller isn't in: no name, member count or last post, and the only thing
    /// to do is have an admin appointed while it has none.
    pub is_hidden: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub archived_at: Option<OffsetDateTime>,
    /// When it was deleted; `null` unless it's deleted. Nobody sees a deleted group anywhere else
    /// until it's restored.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub deleted_at: Option<OffsetDateTime>,
    /// Who deleted it; `null` unless it's deleted, for hidden groups (the audit log says who), and
    /// once their account is gone.
    #[schema(required = true)]
    pub deleted_by: Option<UserSummary>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// Active members; `null` for hidden groups (joining an open group and leaving aren't
    /// audited, so the count would say more than the audit log does).
    #[schema(required = true)]
    pub member_count: Option<i64>,
    /// Active admins (in a real group, sample people don't count). 0: nobody runs the group.
    pub admin_count: i64,
    /// When the latest post was written; `null` without posts, and for hidden groups.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub last_post_at: Option<OffsetDateTime>,
    /// The caller's role in the group, or `null` when they aren't a member.
    #[schema(required = true)]
    pub viewer_role: Option<GroupRole>,
    /// The group is required (Gacrux), hidden groups included.
    pub is_required: bool,
    /// Who it's required for; `null` when it isn't required, and for hidden groups (who it's
    /// required for is the group's own business, and a count would bound its member count).
    #[schema(required = true)]
    pub requirement: Option<AdminGroupRequirement>,
    pub viewer: AdminGroupViewer,
}

/// Who a group is required for, as the console lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminGroupRequirement {
    pub scope: RequiredScope,
    /// How many people are on the list (deactivated people on it included); `null` for
    /// everyone.
    #[schema(required = true)]
    pub people_count: Option<i64>,
}

/// What the caller may do to a group from the console. The server decides; the console offers
/// only these, and the server still has the final say.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminGroupViewer {
    pub can_appoint_admin: bool,
    /// Archive it, or unarchive it when it's archived (`POST /groups/{id}/archive`, `/unarchive`).
    pub can_archive: bool,
    /// The privacies it may move to, most open first; empty when none.
    pub privacy_options: Vec<GroupPrivacy>,
    /// Make it required, or change who it's required for
    /// (`PUT /admin/groups/{id}/requirement`).
    pub can_require: bool,
    /// Stop requiring it (`DELETE /admin/groups/{id}/requirement`): while it's required, hidden
    /// groups included.
    pub can_stop_requiring: bool,
    /// Delete it (`POST /admin/groups/{id}/delete`): a group the caller can see, not deleted,
    /// never the company group.
    pub can_delete: bool,
    /// Restore it (`POST /admin/groups/{id}/restore`): any deleted group, hidden ones included.
    pub can_restore: bool,
}

/// A page of the admin console's groups.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminGroupsPage {
    /// By name; secret groups the caller isn't in come last, by creation.
    pub items: Vec<AdminGroup>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// How many groups have no active admin, across the organisation, whatever the filters.
    pub without_admin: i64,
}

/// The list's filters.
#[derive(Debug, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query, rename_all = "camelCase")]
pub struct AdminGroupsQuery {
    /// Matches group names anywhere, ignoring case. Secret groups the caller isn't in never
    /// match.
    #[param(example = "design")]
    pub q: Option<String>,
    /// Only groups with this privacy.
    #[param(value_type = Option<GroupPrivacy>)]
    pub privacy: Option<String>,
    /// Only active groups, only archived ones, or only deleted ones. Left out: active and
    /// archived groups, never deleted ones.
    #[param(value_type = Option<GroupState>)]
    pub state: Option<String>,
    /// `true`: only groups without an active admin; `false`: only groups with one.
    #[param(value_type = Option<bool>)]
    pub needs_admin: Option<String>,
    /// `true`: only required groups; `false`: only groups that aren't.
    #[param(value_type = Option<bool>)]
    pub required: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 100 (default 50).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 100)]
    pub limit: Option<String>,
}

/// Appoint a group admin.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppointGroupAdminRequest {
    /// An active member of the group. Leave it out, in a group without an active admin, to
    /// appoint the member there longest (a moderator first); in a secret group you aren't in,
    /// that's the only way.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false)]
    pub user_id: Option<Uuid>,
}

/// Delete a group.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteGroupRequest {
    /// The group's name, typed to confirm: compared trimmed, in Unicode NFC and ignoring case.
    #[schema(example = "Design")]
    pub confirm_name: String,
}

/// A group's new privacy.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeGroupPrivacyRequest {
    /// A group can always become more private; it becomes less private only while it has no
    /// posts.
    pub privacy: GroupPrivacy,
}

/// Where a page of the list ends: whether its last group is hidden, its sort name (empty for a
/// hidden group, so a cursor never carries a name the caller can't see) and its ID. The field
/// names are this list's own, so no other list's cursor fits.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupsCursor {
    #[serde(rename = "gh")]
    hidden: bool,
    #[serde(rename = "gn")]
    name: String,
    #[serde(rename = "gi")]
    id: Uuid,
}

impl Cursor for GroupsCursor {}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    name: String,
    #[sqlx(try_from = "String")]
    privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    posting: GroupPosting,
    is_company: bool,
    is_sample: bool,
    archived_at: Option<OffsetDateTime>,
    deleted_at: Option<OffsetDateTime>,
    deleted_by_id: Option<Uuid>,
    deleted_by_display_name: Option<String>,
    deleted_by_job_title: Option<String>,
    deleted_by_department: Option<String>,
    deleted_by_photo: Option<PersonPhoto>,
    created_at: OffsetDateTime,
    last_post_at: Option<OffsetDateTime>,
    viewer_role: Option<String>,
    /// A secret group the caller isn't in, deleted or not.
    hidden: bool,
    has_posts: bool,
    sort_name: String,
    /// `everyone` or `people` when the group is required.
    required_scope: Option<String>,
}

/// Whether the group `g` has an active admin: one who is active and, in a real group, not a
/// sample person (who goes with the sample data), as `groups::members::keep_an_admin` counts.
macro_rules! sql_has_active_admin {
    () => {
        "exists (select 1 from group_members a join users au on au.id = a.user_id \
                 where a.group_id = g.id and a.role = 'admin' and au.status = 'active' \
                   and (g.is_sample or not au.is_sample))"
    };
}

/// The list's order within its two parts: the name in lower case for groups the caller can see
/// (by their privacy: deleted ones too), and nothing for the others, which follow by ID, so their
/// place says nothing of their names.
macro_rules! sort_name {
    () => {
        concat!(
            "case when ",
            sql_privacy_shows_group!(),
            " then lower(g.name) else '' end"
        )
    };
}

/// Selects [`Row`]s from `groups g` for the caller `$1`, followed by a `where` clause, as a
/// literal for `concat!`.
macro_rules! select_groups {
    () => {
        concat!(
            "select g.id, g.name, g.privacy, g.posting, g.is_company, g.is_sample, \
                    g.archived_at, g.deleted_at, d.id as deleted_by_id, \
                    d.display_name as deleted_by_display_name, \
                    d.job_title as deleted_by_job_title, d.department as deleted_by_department, d.photo_media_id as deleted_by_photo, \
                    g.created_at, g.last_post_at, vm.role as viewer_role, \
                    (select rq.scope from group_requirements rq where rq.group_id = g.id) \
                        as required_scope, \
                    not ",
            sql_privacy_shows_group!(),
            " as hidden, \
                    exists (select 1 from posts p \
                            where p.group_id = g.id and p.deleted_at is null) as has_posts, ",
            sort_name!(),
            " as sort_name \
             from groups g \
             left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
             left join users d on d.id = g.deleted_by "
        )
    };
}

/// The list for the caller `$1`: privacy `$2`, state `$3` (`null`: active and archived, never
/// deleted), names like `$4` (groups they can see only), without an active admin `$5`, required
/// or not `$10` (each `null` for any), after the cursor `($6, $7, $8)`, at most `$9`. Public for
/// the query plan test.
pub const LIST_SQL: &str = concat!(
    select_groups!(),
    "where ($2::text is null or g.privacy = $2) \
       and case $3::text \
             when 'deleted' then g.deleted_at is not null \
             when 'archived' then g.deleted_at is null and g.archived_at is not null \
             when 'active' then g.deleted_at is null and g.archived_at is null \
             else g.deleted_at is null end \
       and ($10::bool is null \
            or exists (select 1 from group_requirements rq where rq.group_id = g.id) = $10) \
       and ($4::text is null or (",
    sql_privacy_shows_group!(),
    " and lower(g.name) like $4)) \
       and ($5::bool is null or ",
    sql_has_active_admin!(),
    " <> $5) \
       and ($6::bool is null or (not ",
    sql_privacy_shows_group!(),
    ", ",
    sort_name!(),
    ", g.id) > ($6, $7, $8)) \
     order by hidden, sort_name, g.id limit $9"
);

/// Active members and active admins of the groups `$1`. Public for the query plan test.
pub const COUNTS_SQL: &str = "select m.group_id, \
        count(*) filter (where u.status = 'active') as members, \
        count(*) filter (where m.role = 'admin' and u.status = 'active' \
                           and (g.is_sample or not u.is_sample)) as admins \
     from group_members m join users u on u.id = m.user_id join groups g on g.id = m.group_id \
     where m.group_id = any($1) group by m.group_id";

/// How many people are on the lists of the groups `$1` required for chosen people.
const LIST_COUNTS_SQL: &str = "select group_id, count(*) from group_required_people \
     where group_id = any($1) group by group_id";

/// How many groups have no active admin, leaving out deleted ones. Public for the query plan
/// test.
pub const WITHOUT_ADMIN_SQL: &str = concat!(
    "select count(*) from groups g where ",
    sql_group_live!(),
    " and not ",
    sql_has_active_admin!()
);

/// A parameter's value, trimmed: `None` when it's absent or blank.
fn given(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

/// Adds a rejected parameter's errors to `errors`.
fn collect<T>(
    errors: &mut Vec<FieldError>,
    result: Result<T, ApiError>,
) -> Result<Option<T>, ApiError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(ApiError::Validation(rejected)) => {
            errors.extend(rejected);
            Ok(None)
        }
        Err(other) => Err(other),
    }
}

/// The list's checked filters.
struct Filters {
    privacy: Option<GroupPrivacy>,
    state: Option<GroupState>,
    /// A LIKE pattern for the lower-case name.
    pattern: Option<String>,
    needs_admin: Option<bool>,
    required: Option<bool>,
    limit: i64,
    cursor: Option<GroupsCursor>,
}

impl AdminGroupsQuery {
    /// The filters, page size and cursor, or every problem with them at once.
    fn check(&self) -> Result<Filters, ApiError> {
        let mut errors = Vec::new();
        let privacy = given(self.privacy.as_deref()).and_then(|text| {
            GroupPrivacy::try_from(text.to_owned())
                .map_err(|_| {
                    errors.push(FieldError::new("privacy", "Choose open, closed or secret."));
                })
                .ok()
        });
        let state = given(self.state.as_deref()).and_then(|text| match text {
            "active" => Some(GroupState::Active),
            "archived" => Some(GroupState::Archived),
            "deleted" => Some(GroupState::Deleted),
            _ => {
                errors.push(FieldError::new(
                    "state",
                    "Choose active, archived or deleted.",
                ));
                None
            }
        });
        let needs_admin = given(self.needs_admin.as_deref()).and_then(|text| match text {
            "true" => Some(true),
            "false" => Some(false),
            _ => {
                errors.push(FieldError::new("needsAdmin", "Use true or false."));
                None
            }
        });
        let required = given(self.required.as_deref()).and_then(|text| match text {
            "true" => Some(true),
            "false" => Some(false),
            _ => {
                errors.push(FieldError::new("required", "Use true or false."));
                None
            }
        });
        // Control characters are spaces, as in search (a NUL can't even reach Postgres).
        let q = search::clean(self.q.as_deref());
        // Counted as given: lower-casing can change how many characters there are.
        if q.chars().count() > MAX_QUERY {
            errors.push(FieldError::new("q", "Use at most 100 characters."));
        }
        let q = q.to_lowercase();
        let pattern = (!q.is_empty()).then(|| groups::like_pattern(&q));
        let limit = collect(
            &mut errors,
            page::limit(self.limit.as_deref(), DEFAULT_LIMIT, MAX_LIMIT),
        )?;
        let cursor = collect(
            &mut errors,
            GroupsCursor::decode_named(self.cursor.as_deref(), |cursor| &cursor.name).and_then(
                |cursor| match cursor {
                    // A hidden group's cursor never carries a name: one that does was made up.
                    Some(cursor) if cursor.hidden && !cursor.name.is_empty() => Err(
                        ApiError::invalid("cursor", "This cursor isn't valid for this list."),
                    ),
                    cursor => Ok(cursor),
                },
            ),
        )?;
        match (limit, cursor) {
            (Some(limit), Some(cursor)) if errors.is_empty() => Ok(Filters {
                privacy,
                state,
                pattern,
                needs_admin,
                required,
                limit,
                cursor,
            }),
            _ => Err(ApiError::Validation(errors)),
        }
    }
}

/// Refuses anyone who may not use the console, before anything about a group is looked at.
pub(crate) fn may_oversee(auth: &AuthSession) -> Result<(), ApiError> {
    if policy::can_oversee_groups(auth.user.org_role) {
        Ok(())
    } else {
        Err(ApiError::Forbidden(OVERSEERS))
    }
}

/// The rows as the list shows them to someone with organisation role `org_role`, with their
/// counts, read for all of them at once.
async fn present(
    conn: &mut PgConnection,
    rows: Vec<Row>,
    org_role: OrgRole,
) -> Result<Vec<AdminGroup>, ApiError> {
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let counts: HashMap<Uuid, (i64, i64)> = if ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, (Uuid, i64, i64)>(COUNTS_SQL)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .map(|(id, members, admins)| (id, (members, admins)))
            .collect()
    };
    // Lists only for the groups required for chosen people that the caller can see.
    let listed: Vec<Uuid> = rows
        .iter()
        .filter(|row| !row.hidden && row.required_scope.as_deref() == Some("people"))
        .map(|row| row.id)
        .collect();
    let lists: HashMap<Uuid, i64> = if listed.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, (Uuid, i64)>(LIST_COUNTS_SQL)
            .bind(&listed)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect()
    };
    rows.into_iter()
        .map(|row| {
            let (members, admins) = counts.get(&row.id).copied().unwrap_or((0, 0));
            let listed = lists.get(&row.id).copied().unwrap_or(0);
            admin_group(row, members, admins, listed, org_role)
        })
        .collect()
}

/// A row as the list shows it, with what the caller may do to it. `listed` is how many people
/// are on its requirement's list.
fn admin_group(
    row: Row,
    members: i64,
    admins: i64,
    listed: i64,
    org_role: OrgRole,
) -> Result<AdminGroup, ApiError> {
    let facts = GroupFacts {
        privacy: row.privacy,
        posting: row.posting,
        is_company: row.is_company,
        archived: row.archived_at.is_some(),
        deleted: row.deleted_at.is_some(),
    };
    let viewer_role = GroupRole::parse(row.viewer_role)?;
    let actor = Actor {
        org_role,
        group_role: viewer_role,
    };
    // In a group they can see, they name the member; in a hidden one Beacon picks, so someone
    // must be there to pick.
    let can_appoint_admin = policy::appoint_group_admin(&facts, &actor, !row.hidden, admins > 0)
        .is_ok()
        && (!row.hidden || members > 0);
    let scope = row
        .required_scope
        .map(RequiredScope::try_from)
        .transpose()
        .map_err(anyhow::Error::msg)?;
    let can_archive = if facts.archived {
        policy::unarchive(&facts, &actor)
    } else {
        policy::archive(&facts, &actor)
            .and_then(|()| policy::archive_required_group(scope.is_some()))
    }
    .is_ok();
    let requirement = scope
        .filter(|_| !row.hidden)
        .map(|scope| AdminGroupRequirement {
            scope,
            people_count: (scope == RequiredScope::People).then_some(listed),
        });
    let privacy_options = [
        GroupPrivacy::Open,
        GroupPrivacy::Closed,
        GroupPrivacy::Secret,
    ]
    .into_iter()
    .filter(|to| {
        *to != row.privacy && policy::oversee_privacy(&facts, &actor, *to, row.has_posts).is_ok()
    })
    .collect();
    let can_delete = !facts.deleted && policy::delete_group(&facts, &actor).is_ok();
    let can_restore = facts.deleted && policy::restore_group(&facts, &actor).is_ok();
    // A hidden row stays as bare as part 1's: who deleted it is in the audit log.
    let deleted_by = row
        .deleted_by_id
        .filter(|_| !row.hidden)
        .map(|id| UserSummary {
            id,
            display_name: row.deleted_by_display_name.unwrap_or_default(),
            job_title: row.deleted_by_job_title,
            department: row.deleted_by_department,
            photo: row.deleted_by_photo,
        });
    Ok(AdminGroup {
        id: row.id,
        name: (!row.hidden).then_some(row.name),
        privacy: row.privacy,
        is_company: row.is_company,
        is_sample: row.is_sample,
        is_hidden: row.hidden,
        archived_at: row.archived_at,
        deleted_at: row.deleted_at,
        deleted_by,
        created_at: row.created_at,
        member_count: (!row.hidden).then_some(members),
        admin_count: admins,
        last_post_at: if row.hidden { None } else { row.last_post_at },
        viewer_role,
        is_required: scope.is_some(),
        requirement,
        viewer: AdminGroupViewer {
            can_appoint_admin,
            can_archive,
            privacy_options,
            can_require: policy::require_group(&facts, &actor).is_ok(),
            can_stop_requiring: scope.is_some() && policy::stop_requiring(&facts, &actor).is_ok(),
            can_delete,
            can_restore,
        },
    })
}

/// Groups
///
/// Every group in the organisation, for owners and admins: by name, a page at a time, filtered
/// by privacy, state, whether it has an active admin, whether it's required and a search of
/// names. Secret groups the caller isn't in are listed without their name or last post, after the
/// others, and never match a search. Deleted groups are listed only with `state=deleted`, and
/// `withoutAdmin` leaves them out.
#[utoipa::path(
    get,
    path = "/v1/admin/groups",
    tag = "admin",
    operation_id = "listAdminGroups",
    security(("session" = []), ("bearer" = [])),
    params(AdminGroupsQuery),
    responses(
        (status = 200, description = "A page of groups.", body = AdminGroupsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `q`, `privacy`, `state`, `needsAdmin`, `required`, `cursor` or `limit`, each named.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<AdminGroupsQuery>,
) -> Result<Json<AdminGroupsPage>, ApiError> {
    may_oversee(&auth)?;
    let filters = query.check()?;
    let mut conn = auth.db.acquire().await?;
    // Planned with the filters given each time, rather than one generic plan for all.
    let rows = sqlx::query_as::<_, Row>(LIST_SQL)
        .persistent(false)
        .bind(auth.user.id)
        .bind(filters.privacy.map(GroupPrivacy::as_str))
        .bind(filters.state.map(GroupState::as_str))
        .bind(&filters.pattern)
        .bind(filters.needs_admin)
        .bind(filters.cursor.as_ref().map(|cursor| cursor.hidden))
        .bind(filters.cursor.as_ref().map(|cursor| cursor.name.as_str()))
        .bind(filters.cursor.as_ref().map(|cursor| cursor.id))
        .bind(filters.limit + 1)
        .bind(filters.required)
        .fetch_all(&mut *conn)
        .await?;
    let (rows, next_cursor) = page::split(rows, filters.limit, |last| GroupsCursor {
        hidden: last.hidden,
        name: last.sort_name.clone(),
        id: last.id,
    });
    let items = present(&mut conn, rows, auth.user.org_role).await?;
    let without_admin: i64 = sqlx::query_scalar(WITHOUT_ADMIN_SQL)
        .fetch_one(&mut *conn)
        .await?;
    Ok(Json(AdminGroupsPage {
        items,
        next_cursor,
        without_admin,
    }))
}

/// The group `id` as the list shows it to `viewer`, whose organisation role is `org_role`.
pub(crate) async fn load(
    conn: &mut PgConnection,
    id: Uuid,
    viewer: Uuid,
    org_role: OrgRole,
) -> Result<AdminGroup, ApiError> {
    let row: Row = sqlx::query_as(concat!(select_groups!(), "where g.id = $2"))
        .bind(viewer)
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    let mut shown = present(conn, vec![row], org_role).await?;
    Ok(shown.remove(0))
}

/// The group `id` as it is before its lock, with the caller's membership, and whether they can't
/// see it (a secret group they aren't in); `404` when there's no such group. Each change refuses
/// here what such a caller may never do, so only people who can see a group, or who may act in
/// it, ever wait for its lock (as `groups::lock_visible`).
pub(crate) async fn peek(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: Uuid,
) -> Result<(GroupRow, bool), ApiError> {
    let group = groups::load(conn, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let hidden = policy::see_group(&group.facts(), &group.actor(auth.user.org_role)?).is_err();
    Ok((group, hidden))
}

/// Takes the group's row lock (as every change to a group does), then reads who the caller is
/// now, holding their row until the change commits: demoting or deactivating them waits, and a
/// demotion that came first is seen. `403` unless they may still oversee groups; `404` when
/// there's no such group. Then the group, with the caller's membership, as it is now: every
/// rule is checked again on that.
pub(crate) async fn lock_group(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: Uuid,
) -> Result<(OrgRole, GroupRow), ApiError> {
    groups::lock_row(conn, id).await?;
    let role = users::current_role_held(conn, auth.user.id)
        .await?
        .filter(|role| policy::can_oversee_groups(*role))
        .ok_or(ApiError::Forbidden(OVERSEERS))?;
    let group = groups::load(conn, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    Ok((role, group))
}

pub(crate) fn rate_limit(state: &AppState, auth: &AuthSession) -> Result<(), ApiError> {
    state
        .rate_limiter()
        .check(&[(Limit::ManageGroups, rate_limit::user_key(auth.user.id))])
}

async fn has_active_admin(conn: &mut PgConnection, group: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(concat!(
        "select ",
        sql_has_active_admin!(),
        " from groups g where g.id = $1"
    ))
    .bind(group)
    .fetch_one(conn)
    .await
}

/// `user`'s role in `group` if they could be its admin (active and, in a real group, not a
/// sample person), holding their row `for share` until the change commits, so a deactivation
/// under way finishes first and they're checked as they are after it. `None` otherwise.
async fn lock_candidate(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
) -> Result<Option<GroupRole>, ApiError> {
    let role: Option<String> = sqlx::query_scalar(
        "select m.role from group_members m \
         join users u on u.id = m.user_id join groups g on g.id = m.group_id \
         where m.group_id = $1 and m.user_id = $2 and u.status = 'active' \
           and (g.is_sample or not u.is_sample) \
         for share of u",
    )
    .bind(group)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    GroupRole::parse(role)
}

/// The member of `group` who has been there longest, a moderator first, who could be its admin,
/// with their role, locked as [`lock_candidate`] does.
async fn longest_member(
    conn: &mut PgConnection,
    group: Uuid,
) -> Result<Option<(Uuid, GroupRole)>, ApiError> {
    let candidates: Vec<Uuid> = sqlx::query_scalar(
        "select m.user_id from group_members m \
         join users u on u.id = m.user_id join groups g on g.id = m.group_id \
         where m.group_id = $1 and u.status = 'active' and (g.is_sample or not u.is_sample) \
         order by m.role = 'moderator' desc, m.joined_at, m.user_id \
         limit $2",
    )
    .bind(group)
    .bind(CANDIDATES)
    .fetch_all(&mut *conn)
    .await?;
    for candidate in candidates {
        if let Some(role) = lock_candidate(conn, group, candidate).await? {
            return Ok(Some((candidate, role)));
        }
    }
    Ok(None)
}

/// Appoint a group admin
///
/// Makes a member of a group its admin. In a group the caller can see, they name an active
/// member (`userId`); in a group without an active admin they may leave it out, and the member
/// there longest (a moderator first) is appointed. In a secret group the caller isn't in, only
/// the latter, and only while it has no active admin. Never the company group, nor a deleted
/// group. Appointing someone already an admin changes nothing. The new admin is told (a
/// `group_admin_appointed` notification), unless they appointed themselves.
#[utoipa::path(
    post,
    path = "/v1/admin/groups/{id}/admins",
    tag = "admin",
    operation_id = "appointGroupAdmin",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = AppointGroupAdminRequest,
    responses(
        (status = 200, description = "The group, with its new admin.", body = AdminGroup),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin; in a secret group the caller isn't in, a member named, or an admin there already; or nobody left who could be appointed.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`company_group`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `userId` isn't an active member, or is needed.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn appoint_admin(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<AppointGroupAdminRequest>,
) -> Result<Json<AdminGroup>, ApiError> {
    may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let named = request.user_id.is_some();
    let mut tx = auth.db.begin().await?;
    let (seen, hidden) = peek(&mut tx, &auth, id).await?;
    if hidden {
        // Naming someone, or asking while it has an admin, is refused before the lock.
        let has_active_admin = has_active_admin(&mut tx, id).await?;
        policy::appoint_group_admin(
            &seen.facts(),
            &seen.actor(auth.user.org_role)?,
            named,
            has_active_admin,
        )?;
    }
    let (org_role, group) = lock_group(&mut tx, &auth, id).await?;
    let has_active_admin = has_active_admin(&mut tx, group.id).await?;
    policy::appoint_group_admin(
        &group.facts(),
        &group.actor(org_role)?,
        named,
        has_active_admin,
    )?;
    let (user, from, automatic) = match request.user_id {
        Some(user) => {
            let from = lock_candidate(&mut tx, group.id, user)
                .await?
                .ok_or_else(|| {
                    ApiError::invalid("userId", "Choose someone active in this group.")
                })?;
            (user, from, false)
        }
        None if has_active_admin => {
            return Err(ApiError::invalid(
                "userId",
                "This group has an admin. Choose the member to make an admin too.",
            ));
        }
        None => {
            let (user, from) =
                longest_member(&mut tx, group.id)
                    .await?
                    .ok_or(ApiError::Forbidden(
                        "Nobody active is left in this group to make an admin.",
                    ))?;
            (user, from, true)
        }
    };
    if from != GroupRole::Admin {
        rate_limit(&state, &auth)?;
        sqlx::query("update group_members set role = 'admin' where group_id = $1 and user_id = $2")
            .bind(group.id)
            .bind(user)
            .execute(&mut *tx)
            .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupAdminAppointed,
                target_id: Some(group.id),
                details: json!({"userId": user, "from": from.as_str(), "automatic": automatic}),
                ip: auth.meta.ip,
            },
        )
        .await?;
        groups::membership_changed(&mut tx, group.id, user, Some(GroupRole::Admin)).await?;
        notifications::group_admin_appointed(&mut tx, group.id, user, auth.user.id).await?;
    }
    let shown = load(&mut tx, group.id, auth.user.id, org_role).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(shown))
}

/// Change a group's privacy
///
/// Moves a group the caller can see to another privacy, by the group admins' own rule: it can
/// always become more private, and less private only while it has no posts
/// (`privacy_widening`). The company group stays open (`company_group`). Making it secret
/// cancels its pending requests to join; a caller who isn't a member then sees it as hidden.
/// Setting the privacy it has changes nothing.
#[utoipa::path(
    put,
    path = "/v1/admin/groups/{id}/privacy",
    tag = "admin",
    operation_id = "changeGroupPrivacy",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = ChangeGroupPrivacyRequest,
    responses(
        (status = 200, description = "The group, as the caller now sees it.", body = AdminGroup),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a secret group the caller isn't in.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`privacy_widening` or `company_group`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn change_privacy(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<ChangeGroupPrivacyRequest>,
) -> Result<Json<AdminGroup>, ApiError> {
    may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let to = request.privacy;
    let mut tx = auth.db.begin().await?;
    let (_, hidden) = peek(&mut tx, &auth, id).await?;
    if hidden {
        // A group they can't see, refused before the lock, as everywhere.
        return Err(ApiError::NotFound);
    }
    let (org_role, group) = lock_group(&mut tx, &auth, id).await?;
    let from = group.privacy;
    let widens = to.audience() > from.audience();
    let has_posts = widens && groups::has_posts(&mut tx, group.id).await?;
    policy::oversee_privacy(&group.facts(), &group.actor(org_role)?, to, has_posts)?;
    if to != from {
        rate_limit(&state, &auth)?;
        sqlx::query("update groups set privacy = $2, updated_at = now() where id = $1")
            .bind(group.id)
            .bind(to.as_str())
            .execute(&mut *tx)
            .await?;
        if to == GroupPrivacy::Secret {
            groups::cancel_join_requests(&mut tx, group.id, auth.user.id).await?;
        }
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupUpdated,
                target_id: Some(group.id),
                details: json!({"fields": ["privacy"], "from": from.as_str(), "to": to.as_str()}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let shown = load(&mut tx, group.id, auth.user.id, org_role).await?;
    tx.commit().await?;
    Ok(Json(shown))
}

/// What `confirmName` and the name are trimmed of: Unicode White_Space (`char::is_whitespace`)
/// and the byte order mark U+FEFF. `packages/core`'s `confirmsGroupName` trims exactly the same
/// set, so the web's Delete button and the server agree (Rust's `trim` keeps U+FEFF, and
/// JavaScript's `trim` keeps U+0085).
fn is_trimmed(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

/// Whether `typed` confirms the group name `name`: the same once each is trimmed
/// ([`is_trimmed`]), in Unicode NFC and in lower case. Anything longer than
/// [`MAX_CONFIRM_NAME`] doesn't.
fn confirms(typed: &str, name: &str) -> bool {
    use unicode_normalization::UnicodeNormalization;
    let folded = |text: &str| -> String {
        let lower = text
            .trim_matches(is_trimmed)
            .nfc()
            .collect::<String>()
            .to_lowercase();
        lower.nfc().collect()
    };
    typed.chars().count() <= MAX_CONFIRM_NAME && folded(typed) == folded(name)
}

/// `422` on `confirmName` unless it confirms `name`.
fn confirm(typed: &str, name: &str) -> Result<(), ApiError> {
    if confirms(typed, name) {
        Ok(())
    } else {
        Err(ApiError::invalid(
            "confirmName",
            "That's not this group's name. Type it as it's shown.",
        ))
    }
}

/// Tells each member of `group` it's gone (`membership.changed` with no role), or, once
/// restored, their role again, so their clients drop it from their groups and feeds, or bring it
/// back. Call [`crate::realtime::Realtime::wake`] once committed.
async fn tell_members(
    conn: &mut PgConnection,
    group: Uuid,
    restored: bool,
) -> Result<(), ApiError> {
    let members: Vec<(Uuid, String)> = sqlx::query_as(
        "select user_id, role from group_members where group_id = $1 order by user_id",
    )
    .bind(group)
    .fetch_all(&mut *conn)
    .await?;
    let mut changes = Vec::with_capacity(members.len());
    for (user, role) in members {
        let role = GroupRole::parse(Some(role))?.filter(|_| restored);
        changes.push((
            Scope::Person(user),
            Change::MembershipChanged {
                group_id: group,
                role,
            },
        ));
    }
    realtime::emit(conn, changes).await?;
    Ok(())
}

/// Delete a group
///
/// Deletes a group the caller can see, after they type its name (`confirmName`: compared
/// trimmed, in Unicode NFC and ignoring case), whatever it holds. Deleting is soft: nobody sees
/// the group anywhere (its page, posts, comments, search, hashtags, notifications, saved posts,
/// events) until it's restored (`POST /admin/groups/{id}/restore`), and nothing in it is removed.
/// Members are told (`membership.changed` with `role: null`). Archived groups can be deleted;
/// the company group can't (`company_group`). A secret group the caller isn't in is `not_found`,
/// before its name is compared. Deleting a deleted group changes nothing. Audited
/// (`group.deleted`).
#[utoipa::path(
    post,
    path = "/v1/admin/groups/{id}/delete",
    tag = "admin",
    operation_id = "deleteGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = DeleteGroupRequest,
    responses(
        (status = 200, description = "The group, deleted, as the list shows it.", body = AdminGroup),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a secret group the caller isn't in.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`company_group`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `confirmName` isn't the group's name.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<DeleteGroupRequest>,
) -> Result<Json<AdminGroup>, ApiError> {
    may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    // Refused before the lock, in this order: a group the caller can't see by its privacy, the
    // company group, then a name that isn't the group's, so the name is never compared with one
    // the caller can't see.
    let seen = groups::load(&mut tx, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    policy::delete_group(&seen.facts(), &seen.actor(auth.user.org_role)?)?;
    confirm(&request.confirm_name, &seen.name)?;
    let (org_role, group) = lock_group(&mut tx, &auth, id).await?;
    policy::delete_group(&group.facts(), &group.actor(org_role)?)?;
    // Renamed while this waited: the caller confirmed a name it no longer has.
    confirm(&request.confirm_name, &group.name)?;
    if !group.deleted {
        rate_limit(&state, &auth)?;
        sqlx::query(
            "update groups set deleted_at = now(), deleted_by = $2, updated_at = now() \
             where id = $1",
        )
        .bind(group.id)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupDeleted,
                target_id: Some(group.id),
                details: json!({"name": group.name}),
                ip: auth.meta.ip,
            },
        )
        .await?;
        tell_members(&mut tx, group.id, false).await?;
    }
    let shown = load(&mut tx, group.id, auth.user.id, org_role).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(shown))
}

/// Restore a group
///
/// Brings a deleted group back exactly as it was: its members and their roles, posts, comments,
/// saves, requests to join and announcements, archived if it was archived. Members are told
/// (`membership.changed` with their role). A required group's requirement applies again, so
/// whoever it covers who became active meanwhile is added, told and audited, as when they join
/// it by becoming active. A deleted secret group the caller isn't in is
/// restored too, so it can't be stranded when whoever deleted it loses their role; the answer is
/// its hidden row. A live secret group the caller isn't in is `not_found`. Restoring a group
/// that isn't deleted changes nothing. Audited (`group.restored`).
#[utoipa::path(
    post,
    path = "/v1/admin/groups/{id}/restore",
    tag = "admin",
    operation_id = "restoreGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "The group, restored, as the list shows it.", body = AdminGroup),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a live secret group the caller isn't in.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn restore(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<AdminGroup>, ApiError> {
    may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    // A live secret group the caller isn't in is refused before the lock, so restoring can't
    // probe its activity. A deleted one has none: it waits for the lock, and is checked again
    // under it (still deleted, the caller still an owner or admin).
    let seen = groups::load(&mut tx, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    policy::restore_group(&seen.facts(), &seen.actor(auth.user.org_role)?)?;
    let (org_role, group) = lock_group(&mut tx, &auth, id).await?;
    policy::restore_group(&group.facts(), &group.actor(org_role)?)?;
    if group.deleted {
        rate_limit(&state, &auth)?;
        sqlx::query(
            "update groups set deleted_at = null, deleted_by = null, updated_at = now() \
             where id = $1",
        )
        .bind(group.id)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupRestored,
                target_id: Some(group.id),
                details: json!({"name": group.name}),
                ip: auth.meta.ip,
            },
        )
        .await?;
        tell_members(&mut tx, group.id, true).await?;
        // A required group's requirement applies again: whoever became active meanwhile joins.
        required_groups::restored(&mut tx, group.id, auth.user.id, auth.meta.ip).await?;
    }
    let shown = load(&mut tx, group.id, auth.user.id, org_role).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(shown))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_group_is_confirmed_by_its_name_trimmed_in_nfc_whatever_the_case() {
        assert!(confirms("Design", "Design"));
        assert!(confirms("  design ", "Design"));
        assert!(confirms("DESIGN", "Design"));
        // "é" typed as e and a combining accent confirms the single code point, and back.
        assert!(confirms("Caf\u{65}\u{301}", "Caf\u{e9}"));
        assert!(confirms("CAF\u{c9}", "Caf\u{65}\u{301}"));
        // The same trimming as packages/core (groups.test.ts): a pasted byte order mark, a next
        // line, a no-break space or an ideographic space around it.
        assert!(confirms("Design\u{feff}", "Design"));
        assert!(confirms("\u{85}Design\u{a0}", "Design"));
        assert!(confirms("\u{3000}Design\u{2028}", "Design"));
        assert!(!confirms("De\u{feff}sign", "Design"));
        assert!(!confirms("Desig", "Design"));
        assert!(!confirms("Design team", "Design"));
        assert!(!confirms("", "Design"));
        let long = "a".repeat(MAX_CONFIRM_NAME + 1);
        assert!(!confirms(&long, &long));
        assert!(confirms(
            &"a".repeat(MAX_CONFIRM_NAME),
            &"a".repeat(MAX_CONFIRM_NAME)
        ));
    }

    #[test]
    fn names_are_trimmed_of_white_space_and_the_byte_order_mark_only() {
        // The set packages/core's confirmsGroupName trims too (TRIMMED there).
        let ranges: [(u32, u32); 11] = [
            (0x09, 0x0d),
            (0x20, 0x20),
            (0x85, 0x85),
            (0xa0, 0xa0),
            (0x1680, 0x1680),
            (0x2000, 0x200a),
            (0x2028, 0x2029),
            (0x202f, 0x202f),
            (0x205f, 0x205f),
            (0x3000, 0x3000),
            (0xfeff, 0xfeff),
        ];
        let listed: Vec<u32> = ranges
            .into_iter()
            .flat_map(|(from, to)| from..=to)
            .collect();
        let trimmed: Vec<u32> = (0..=0x10ffff_u32)
            .filter_map(char::from_u32)
            .filter(|c| is_trimmed(*c))
            .map(u32::from)
            .collect();
        assert_eq!(trimmed, listed);
    }

    #[test]
    fn deleting_takes_the_name_and_nothing_else() {
        let request: DeleteGroupRequest =
            serde_json::from_value(json!({"confirmName": "Design"})).unwrap();
        assert_eq!(request.confirm_name, "Design");
        assert!(serde_json::from_value::<DeleteGroupRequest>(json!({})).is_err());
        assert!(
            serde_json::from_value::<DeleteGroupRequest>(json!({"confirmName": null})).is_err()
        );
        assert!(
            serde_json::from_value::<DeleteGroupRequest>(
                json!({"confirmName": "Design", "force": true})
            )
            .is_err()
        );
    }

    #[test]
    fn a_member_may_be_named_or_left_out() {
        let named: AppointGroupAdminRequest =
            serde_json::from_value(json!({"userId": Uuid::nil()})).unwrap();
        assert_eq!(named.user_id, Some(Uuid::nil()));
        let left_out: AppointGroupAdminRequest = serde_json::from_value(json!({})).unwrap();
        assert_eq!(left_out.user_id, None);
        assert!(serde_json::from_value::<AppointGroupAdminRequest>(json!({"user": 1})).is_err());
        // Leaving it out asks Beacon to choose; `null` isn't another way of saying so.
        assert!(
            serde_json::from_value::<AppointGroupAdminRequest>(json!({"userId": null})).is_err()
        );
    }

    #[test]
    fn cursors_of_other_lists_dont_fit() {
        let cursor = GroupsCursor {
            hidden: true,
            name: String::new(),
            id: Uuid::nil(),
        };
        let decoded = GroupsCursor::decode(Some(&cursor.encode()))
            .unwrap()
            .unwrap();
        assert!(decoded.hidden && decoded.name.is_empty());
        // The discover list's cursor, say.
        let foreign = encoded(&json!({"n": "a", "g": Uuid::nil()}));
        assert!(GroupsCursor::decode(Some(&foreign)).is_err());
    }

    fn encoded(value: &serde_json::Value) -> String {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value.to_string())
    }
}
