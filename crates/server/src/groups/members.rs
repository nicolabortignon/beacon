//! Group membership: joining, leaving, the member list, adding and removing people, and roles.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use super::requests::{self, JoinRequest};
use super::{Group, GroupPrivacy, GroupRole, parse_id};
use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, ApiQuery, FieldError, Problem};
use crate::notifications;
use crate::page::{self, Cursor};
use crate::policy::{self, sql_required_for};
use crate::users::{self, OrgRole, UserSummary};

/// Most people added in one request.
pub const MAX_ADD: usize = 50;
/// Longest member search, in characters.
const MAX_QUERY: usize = 100;

/// Someone in a group.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupMember {
    pub user: UserSummary,
    pub role: GroupRole,
    #[serde(with = "time::serde::rfc3339")]
    pub joined_at: OffsetDateTime,
    /// The organisation requires them to be in the group (Gacrux), so they can't be removed;
    /// `null` unless the caller may manage the group's members (who else needs to know?).
    #[schema(required = true)]
    pub is_required: Option<bool>,
}

#[derive(sqlx::FromRow)]
struct MemberRow {
    #[sqlx(flatten)]
    user: UserSummary,
    #[sqlx(try_from = "String")]
    role: GroupRole,
    joined_at: OffsetDateTime,
    rank: i32,
    sort_name: String,
    is_required: bool,
}

impl MemberRow {
    /// The member as shown to a caller who may manage the group's members (`manages`), or not.
    fn shown(self, manages: bool) -> GroupMember {
        GroupMember {
            user: self.user,
            role: self.role,
            joined_at: self.joined_at,
            is_required: manages.then_some(self.is_required),
        }
    }
}

/// Selects [`MemberRow`]s from `group_members m` joined to `users u` and the group `g`, followed
/// by a `where` clause, as a literal for `concat!`. Admins rank first, then moderators, then
/// members.
macro_rules! select_members {
    () => {
        concat!(
            "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, m.role, m.joined_at, \
                    case m.role when 'admin' then 0 when 'moderator' then 1 else 2 end as rank, \
                    lower(u.display_name) as sort_name, ",
            sql_required_for!("u.id", "u.is_sample"),
            " as is_required \
             from group_members m join users u on u.id = m.user_id \
             join groups g on g.id = m.group_id "
        )
    };
}

/// Whether `group`'s requirement covers `user` ([`policy::required_for`]), read under the
/// group's lock, which every change to a requirement holds.
async fn required_of(conn: &mut PgConnection, group: Uuid, user: Uuid) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar(concat!(
        "select ",
        sql_required_for!("u.id", "u.is_sample"),
        " from groups g, users u where g.id = $1 and u.id = $2"
    ))
    .bind(group)
    .bind(user)
    .fetch_optional(conn)
    .await?
    .unwrap_or(false))
}

/// The role of `user` in `group`, if they're a member.
async fn role_of(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
) -> Result<Option<GroupRole>, ApiError> {
    let role: Option<String> =
        sqlx::query_scalar("select role from group_members where group_id = $1 and user_id = $2")
            .bind(group)
            .bind(user)
            .fetch_optional(&mut *conn)
            .await?;
    GroupRole::parse(role)
}

/// Refuses to take the admin role from `user` (moving them from `from` to `to`, or out of the
/// group with `None`) when no other active admin would be left. In a real group, sample people
/// don't count, as deactivated people don't: removing sample data takes them away.
async fn keep_an_admin(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
    from: GroupRole,
    to: Option<GroupRole>,
) -> Result<(), ApiError> {
    // More admins can only help: if it's fine with none, there's nothing to count.
    if policy::keep_an_admin(from, to, 0).is_ok() {
        return Ok(());
    }
    let other_admins: i64 = sqlx::query_scalar(
        "select count(*) from group_members m join users u on u.id = m.user_id \
             join groups g on g.id = m.group_id \
         where m.group_id = $1 and m.user_id <> $2 and m.role = 'admin' and u.status = 'active' \
             and (g.is_sample or not u.is_sample)",
    )
    .bind(group)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    Ok(policy::keep_an_admin(from, to, other_admins)?)
}

/// Joined: the group, and the pending request when the caller asked to join instead.
#[derive(Debug, Serialize, ToSchema)]
pub struct JoinGroupResponse {
    pub group: Group,
    /// The pending request when the caller asked to join a closed group; `null` when they're a
    /// member.
    #[schema(required = true)]
    pub request: Option<JoinRequest>,
}

/// Join a group
///
/// Joins an open group straight away (`request` is `null`). For a closed group, asks to join
/// and returns the pending request; asking again returns the same request. Organisation owners
/// and admins join closed and secret groups straight away instead, as members, which closes any
/// request they'd made and is audited (`group.joined_as_org_admin`, with the group's `privacy`);
/// a secret group's other members are told who joined (`org_admin_joined`). Calling it as a
/// member changes nothing. Archived groups can't be joined (`group_archived`).
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/join",
    tag = "groups",
    operation_id = "joinGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "Joined, or asked to join.", body = JoinGroupResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn join(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<JoinGroupResponse>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (group, facts, _) = super::lock_visible(&mut tx, &auth, &id).await?;
    // Organisation owners and admins join closed and secret groups without asking, so their role
    // counts as it is now, once the group's lock is theirs, not as their session saw it: demoting
    // them waits until this commits, and a demotion that came first means they ask like everyone
    // (closed), or can't see the group at all (secret: `404`, nothing written).
    let org_role = users::current_role_held(&mut tx, auth.user.id)
        .await?
        .ok_or(ApiError::Forbidden("Only active people can join groups."))?;
    let actor = group.actor(org_role)?;
    let as_org_admin = policy::joins_as_org_admin(&facts, &actor);
    let request = if actor.group_role.is_some() {
        None
    } else if facts.privacy == GroupPrivacy::Closed && !as_org_admin {
        policy::request_to_join(&facts, &actor)?;
        super::limit_membership(&state, &auth)?;
        Some(requests::ask(&mut tx, group.id, auth.user.id).await?)
    } else {
        policy::join(&facts, &actor)?;
        super::limit_membership(&state, &auth)?;
        let role = if group.is_company {
            policy::company_group_role(org_role)
        } else {
            GroupRole::Member
        };
        let closed_request = if as_org_admin {
            requests::lock_pending(&mut tx, group.id, auth.user.id).await?
        } else {
            None
        };
        // Joining closes any pending request, as cancelled by the person themselves.
        super::add_member(&mut tx, group.id, auth.user.id, role, auth.user.id).await?;
        if as_org_admin {
            audit::record(
                &mut tx,
                audit::Entry {
                    actor: Some(auth.user.id),
                    action: Action::GroupJoinedAsOrgAdmin,
                    target_id: Some(group.id),
                    details: json!({
                        "orgRole": org_role.as_str(),
                        "role": role.as_str(),
                        "requestId": closed_request,
                        "privacy": facts.privacy.as_str(),
                    }),
                    ip: auth.meta.ip,
                },
            )
            .await?;
            if policy::org_admin_join_is_told(&facts) {
                notifications::org_admin_joined(&mut tx, group.id, auth.user.id).await?;
            }
        }
        None
    };
    let group = super::load(&mut tx, group.id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .into_group(org_role)?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(JoinGroupResponse { group, request }))
}

/// Member list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MemberQuery {
    /// Matches names, emails, job titles and departments.
    #[param(example = "ada")]
    pub q: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// A page of a group's members.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberPage {
    pub items: Vec<GroupMember>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Where a page of members ends: the last member's rank, sort name and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MemberCursor {
    #[serde(rename = "r")]
    rank: i32,
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "u")]
    id: Uuid,
}

impl Cursor for MemberCursor {}

/// A group's members
///
/// Active members of a group the caller can see: admins, then moderators, then members, each
/// by name. Paginated with `cursor` and `limit`. Whether each is required (`isRequired`) shows
/// to those who may manage the group's members. For the organisation's owners and admins, the
/// members of a secret group they aren't in are audited as reading it (`group.read_as_org_admin`,
/// at most once an hour per group).
#[utoipa::path(
    get,
    path = "/v1/groups/{id}/members",
    tag = "groups",
    operation_id = "listGroupMembers",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID."), MemberQuery),
    responses(
        (status = 200, description = "A page of members.", body = GroupMemberPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit`, `cursor` or `q`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<MemberQuery>,
) -> Result<Json<GroupMemberPage>, ApiError> {
    let group = super::visible(&auth, &id).await?;
    let (facts, actor) = (group.facts(), group.actor(auth.user.org_role)?);
    let manages = policy::manage_members(&facts, &actor).is_ok();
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
    let cursor = MemberCursor::decode_named(query.cursor.as_deref(), |cursor| &cursor.name)?;
    let rows = sqlx::query_as::<_, MemberRow>(concat!(
        select_members!(),
        "where m.group_id = $1 and u.status = 'active' \
           and ($2::text is null or u.search_text like $2) \
           and (case m.role when 'admin' then 0 when 'moderator' then 1 else 2 end, \
                lower(u.display_name), u.id) \
               > (coalesce($3::int4, -1), coalesce($4::text, ''), coalesce($5::uuid, '00000000-0000-0000-0000-000000000000')) \
         order by rank, sort_name, u.id limit $6"
    ))
    .bind(group.id)
    .bind(search.as_deref().map(super::like_pattern))
    .bind(cursor.as_ref().map(|cursor| cursor.rank))
    .bind(cursor.as_ref().map(|cursor| cursor.name.as_str()))
    .bind(cursor.as_ref().map(|cursor| cursor.id))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) = page::split(rows, limit, |last: &MemberRow| MemberCursor {
        rank: last.rank,
        name: last.sort_name.clone(),
        id: last.user.id,
    });
    // Who's in a secret group is part of reading it.
    super::audit_reading(&auth, group.id, &facts, &actor).await;
    Ok(Json(GroupMemberPage {
        items: rows.into_iter().map(|row| row.shown(manages)).collect(),
        next_cursor,
    }))
}

/// Add people to a group.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddMembersRequest {
    /// 1 to 50 active people.
    #[schema(min_items = 1, max_items = 50)]
    pub user_ids: Vec<Uuid>,
}

/// How many people were added.
#[derive(Debug, Serialize, ToSchema)]
pub struct AddMembersResponse {
    /// People added; those already in the group are skipped.
    pub added: u64,
}

/// Add members
///
/// Adds 1 to 50 active people to a group as members; people already in it are skipped, and
/// adding someone approves their pending request. For the group's admins and moderators. Each
/// addition is audited.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/members",
    tag = "groups",
    operation_id = "addGroupMembers",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = AddMembersRequest,
    responses(
        (status = 200, description = "Added.", body = AddMembersResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a group admin or moderator.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: no one, too many, or someone who isn't an active person.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn add(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<AddMembersRequest>,
) -> Result<Json<AddMembersResponse>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (group, facts, actor) = super::lock_visible(&mut tx, &auth, &id).await?;
    policy::manage_members(&facts, &actor)?;
    if request.user_ids.is_empty() {
        return Err(ApiError::invalid("userIds", "Choose at least one person."));
    }
    if request.user_ids.len() > MAX_ADD {
        return Err(ApiError::invalid(
            "userIds",
            "Add at most 50 people at a time.",
        ));
    }
    let mut ids: Vec<Uuid> = Vec::with_capacity(request.user_ids.len());
    for id in &request.user_ids {
        if !ids.contains(id) {
            ids.push(*id);
        }
    }
    let active: Vec<(Uuid, OrgRole)> = sqlx::query_as::<_, (Uuid, String)>(
        "select id, org_role from users where id = any($1) and status = 'active'",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .map(|(id, role)| OrgRole::try_from(role).map(|role| (id, role)))
    .collect::<Result<_, _>>()
    .map_err(anyhow::Error::msg)?;
    let unknown: Vec<FieldError> = request
        .user_ids
        .iter()
        .enumerate()
        .filter(|(_, id)| !active.iter().any(|(active, _)| active == *id))
        .map(|(i, _)| FieldError::new(format!("userIds[{i}]"), "No active person has this ID."))
        .collect();
    if !unknown.is_empty() {
        return Err(ApiError::Validation(unknown));
    }
    super::limit_membership(&state, &auth)?;

    let mut added = 0;
    for id in ids {
        let (_, org_role) = *active
            .iter()
            .find(|(active, _)| *active == id)
            .expect("checked above");
        let role = if group.is_company {
            policy::company_group_role(org_role)
        } else {
            GroupRole::Member
        };
        if !super::add_member(&mut tx, group.id, id, role, auth.user.id).await? {
            continue;
        }
        added += 1;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupMemberAdded,
                target_id: Some(group.id),
                details: json!({"userId": id, "role": role.as_str()}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(AddMembersResponse { added }))
}

/// Change a member's role.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeRoleRequest {
    pub role: GroupRole,
}

/// Change a member's role
///
/// Makes a member an admin, moderator or member. For the group's admins. The last admin can't
/// be demoted (`last_admin`), and roles in the company group follow organisation roles
/// (`company_group`). Changes are audited.
#[utoipa::path(
    patch,
    path = "/v1/groups/{id}/members/{userId}",
    tag = "groups",
    operation_id = "changeGroupMemberRole",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The group's ID."),
        ("userId" = Uuid, Path, description = "The member's user ID."),
    ),
    request_body = ChangeRoleRequest,
    responses(
        (status = 200, description = "The member, with their new role.", body = GroupMember),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a group admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group or member.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`last_admin` or `company_group`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn change_role(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, user_id)): Path<(String, String)>,
    ApiJson(request): ApiJson<ChangeRoleRequest>,
) -> Result<Json<GroupMember>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (group, facts, actor) = super::lock_visible(&mut tx, &auth, &id).await?;
    policy::change_roles(&facts, &actor)?;
    let user = parse_id(&user_id)?;
    let from = role_of(&mut tx, group.id, user)
        .await?
        .ok_or(ApiError::NotFound)?;
    if from != request.role {
        keep_an_admin(&mut tx, group.id, user, from, Some(request.role)).await?;
        super::limit_membership(&state, &auth)?;
        sqlx::query("update group_members set role = $3 where group_id = $1 and user_id = $2")
            .bind(group.id)
            .bind(user)
            .bind(request.role.as_str())
            .execute(&mut *tx)
            .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupRoleChanged,
                target_id: Some(group.id),
                details: json!({
                    "userId": user, "from": from.as_str(), "to": request.role.as_str(),
                }),
                ip: auth.meta.ip,
            },
        )
        .await?;
        super::membership_changed(&mut tx, group.id, user, Some(request.role)).await?;
    }
    let member = sqlx::query_as::<_, MemberRow>(concat!(
        select_members!(),
        "where m.group_id = $1 and m.user_id = $2"
    ))
    .bind(group.id)
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    state.realtime().wake();
    // Only the group's admins change roles, and they manage its members.
    Ok(Json(member.shown(true)))
}

/// Leave a group, or remove someone
///
/// With the caller's own ID: leaves the group, which any member can do (not audited). With
/// someone else's: removes them; group admins remove anyone, moderators remove members only
/// (audited). The last admin can't leave or be removed (`last_admin`), nobody leaves the
/// company group (`company_group`), and nobody a group is required for leaves it or is removed
/// (`required_group`) until an owner or admin stops requiring it.
#[utoipa::path(
    delete,
    path = "/v1/groups/{id}/members/{userId}",
    tag = "groups",
    operation_id = "removeGroupMember",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The group's ID."),
        ("userId" = Uuid, Path, description = "The member's user ID: the caller's own to leave."),
    ),
    responses(
        (status = 204, description = "Left, or removed."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group or member.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`last_admin`, `company_group` or `required_group`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, user_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (group, facts, actor) = super::lock_visible(&mut tx, &auth, &id).await?;
    let user = parse_id(&user_id)?;
    let leaving = user == auth.user.id;
    let role = role_of(&mut tx, group.id, user).await?;
    let role = if leaving {
        policy::leave(&facts, &actor)?;
        role.ok_or(ApiError::NotFound)?
    } else {
        let Some(role) = role else {
            // Only those who could remove someone learn whether they're a member.
            policy::manage_members(&facts, &actor)?;
            return Err(ApiError::NotFound);
        };
        policy::remove_member(&facts, &actor, role)?;
        role
    };
    let required = required_of(&mut tx, group.id, user).await?;
    policy::stay_in_required_group(required, leaving)?;
    keep_an_admin(&mut tx, group.id, user, role, None).await?;
    super::limit_membership(&state, &auth)?;
    sqlx::query("delete from group_members where group_id = $1 and user_id = $2")
        .bind(group.id)
        .bind(user)
        .execute(&mut *tx)
        .await?;
    if !leaving {
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupMemberRemoved,
                target_id: Some(group.id),
                details: json!({"userId": user, "role": role.as_str()}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    super::membership_changed(&mut tx, group.id, user, None).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}
