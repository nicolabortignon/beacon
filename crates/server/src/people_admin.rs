//! The admin console for people (Enif, part 1): owners and admins list everyone, whatever their
//! status, change organisation roles, deactivate and reactivate people, and renew or revoke the
//! invites of people who haven't joined yet. See `docs/plans/2027-01-01-enif-admin-people.md`.
//!
//! Who may do what is in `policy` (`can_manage_people`, `change_org_role`, `deactivate_person`,
//! `reactivate_person`, `keep_an_owner`). Every change takes one advisory lock, then the person's
//! row, so two changes at once can't leave the organisation without an owner; every change is
//! audited in the same transaction.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::{self, AuthSession};
use crate::chat::members as chat_members;
use crate::groups::{self, GroupRole};
use crate::http::{ApiError, ApiJson, ApiQuery, FieldError, Problem};
use crate::invites::{self, CreateInviteResponse, InviteRole};
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::users::{self, OrgRole, UserStatus, UserSummary};
use crate::{AppState, password_resets, policy, required_groups};

/// The advisory lock every change to a person's role or status holds, as the two-key form
/// (`classid`, `objid`), which can't collide with one-key locks: `pg_advisory_xact_lock`.
pub const LOCK_CLASS: i32 = 0x5045_4f50; // "PEOP"
pub const LOCK_KEY: i32 = 1;

/// Default page size of the list.
const DEFAULT_LIMIT: i64 = 50;
/// Largest page of the list.
const MAX_LIMIT: i64 = 100;
/// Longest search, in characters.
const MAX_QUERY: usize = 100;

/// A person as the admin console lists them.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminPerson {
    pub id: Uuid,
    #[schema(example = "ada@example.com")]
    pub email: String,
    /// `null` for an invited person whose name isn't known yet.
    #[schema(required = true, example = "Ada Lovelace")]
    pub display_name: Option<String>,
    #[schema(required = true, example = "Analyst")]
    pub job_title: Option<String>,
    #[schema(required = true, example = "Engines")]
    pub department: Option<String>,
    /// Their profile photo; `null` without one. Owners and admins can remove it
    /// (`DELETE /users/{id}/photo`).
    #[schema(required = true)]
    pub photo: Option<PersonPhoto>,
    pub org_role: OrgRole,
    pub status: UserStatus,
    /// When they joined, or for invited people, when they were first invited.
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub deactivated_at: Option<OffsetDateTime>,
    /// When they last used Beacon, from their signed-in devices; `null` if not known.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub last_active_at: Option<OffsetDateTime>,
    /// Made-up people from sample data: listed, never changed.
    pub is_sample: bool,
    /// An invited person's latest invite; `null` for everyone else.
    #[schema(required = true)]
    pub invite: Option<PersonInvite>,
    /// When their pending password reset link stops working; `null` when there's none (never
    /// created, used, revoked or expired). Owners and admins who may create one may revoke it
    /// (`DELETE /admin/people/{id}/password-reset`).
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub password_reset_expires_at: Option<OffsetDateTime>,
}

/// An invited person's latest invite.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PersonInvite {
    pub id: Uuid,
    pub invited_by: UserSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
    /// Whether the link still works: false once it has expired, its sender was deactivated, or its
    /// sender no longer holds a role that may send it (an admin link from someone no longer an
    /// owner).
    pub usable: bool,
}

/// A page of the admin console's people.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminPeoplePage {
    /// By name (people without a name yet by their email address).
    pub items: Vec<AdminPerson>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// How many active owners the organisation has (sample people never count). It always keeps
    /// at least one.
    pub active_owners: i64,
}

/// A new organisation role for someone.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeOrgRoleRequest {
    pub org_role: OrgRole,
}

/// The list's filters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct AdminPeopleQuery {
    /// Matches names, email addresses, job titles and departments, anywhere, ignoring case.
    #[param(example = "ada")]
    pub q: Option<String>,
    /// Only people with this status.
    #[param(value_type = Option<UserStatus>)]
    pub status: Option<String>,
    /// Only people with this organisation role.
    #[param(value_type = Option<OrgRole>)]
    pub role: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 100 (default 50).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 100)]
    pub limit: Option<String>,
}

/// Where a page of the list ends: its last person's sort name and ID. Its field names are this
/// list's own, so no other list's cursor fits.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeopleCursor {
    #[serde(rename = "pn")]
    name: String,
    #[serde(rename = "pi")]
    id: Uuid,
}

impl Cursor for PeopleCursor {}

#[derive(sqlx::FromRow)]
struct PersonRow {
    id: Uuid,
    email: String,
    display_name: Option<String>,
    job_title: Option<String>,
    department: Option<String>,
    #[sqlx(rename = "photo_media_id")]
    photo: Option<PersonPhoto>,
    #[sqlx(try_from = "String")]
    org_role: OrgRole,
    #[sqlx(try_from = "String")]
    status: UserStatus,
    created_at: OffsetDateTime,
    deactivated_at: Option<OffsetDateTime>,
    last_active_at: Option<OffsetDateTime>,
    is_sample: bool,
    sort_name: String,
    invite_id: Option<Uuid>,
    invite_created_at: Option<OffsetDateTime>,
    invite_expires_at: Option<OffsetDateTime>,
    /// Whether the invite is still open and its sender still active.
    invite_open: Option<bool>,
    invite_role: Option<String>,
    inviter_role: Option<String>,
    inviter_id: Option<Uuid>,
    inviter_display_name: Option<String>,
    inviter_job_title: Option<String>,
    inviter_department: Option<String>,
    inviter_photo: Option<PersonPhoto>,
    password_reset_expires_at: Option<OffsetDateTime>,
}

impl From<PersonRow> for AdminPerson {
    fn from(row: PersonRow) -> Self {
        let invite = match (
            row.invite_id,
            row.invite_created_at,
            row.invite_expires_at,
            row.inviter_id,
        ) {
            (Some(id), Some(created_at), Some(expires_at), Some(inviter)) => Some(PersonInvite {
                // And its sender could still send it: demoting them ends the invites they could
                // no longer send.
                usable: row.invite_open.unwrap_or(false)
                    && match (row.inviter_role.as_deref(), row.invite_role.as_deref()) {
                        (Some(sender), Some(role)) => {
                            invites::carries_authority(sender, role).unwrap_or(false)
                        }
                        _ => false,
                    },
                id,
                invited_by: UserSummary {
                    id: inviter,
                    display_name: row.inviter_display_name.unwrap_or_default(),
                    job_title: row.inviter_job_title,
                    department: row.inviter_department,
                    photo: row.inviter_photo,
                },
                created_at,
                expires_at,
            }),
            _ => None,
        };
        Self {
            id: row.id,
            email: row.email,
            display_name: row.display_name,
            job_title: row.job_title,
            department: row.department,
            photo: row.photo,
            org_role: row.org_role,
            status: row.status,
            created_at: row.created_at,
            deactivated_at: row.deactivated_at,
            last_active_at: row.last_active_at,
            is_sample: row.is_sample,
            invite,
            password_reset_expires_at: row.password_reset_expires_at,
        }
    }
}

/// The list's order, as SQL on `users u`: by name, and people without a name yet by their email
/// address (`users_people_admin_idx`).
macro_rules! sort_name {
    () => {
        "lower(coalesce(nullif(u.display_name, ''), u.email::text))"
    };
}

/// Selects [`PersonRow`]s from `users u`, followed by a `where` clause, as a literal for
/// `concat!`. Last active is the latest use of any of their sessions Beacon still keeps (revoked
/// and expired ones go a week after they end). A pending reset link is one that's open and
/// unexpired (at most one is open: `password_resets_one_open_idx`).
macro_rules! select_people {
    () => {
        concat!(
            "select u.id, u.email::text as email, nullif(u.display_name, '') as display_name, \
                    u.job_title, u.department, u.org_role, u.status, u.created_at, \
                    u.deactivated_at, u.is_sample, u.photo_media_id, \
                    (select max(s.last_seen_at) from sessions s where s.user_id = u.id) \
                        as last_active_at, ",
            sort_name!(),
            " as sort_name, \
                    inv.id as invite_id, inv.created_at as invite_created_at, \
                    inv.expires_at as invite_expires_at, \
                    (inv.revoked_at is null and inv.expires_at > now() and b.status = 'active') \
                        as invite_open, \
                    inv.org_role as invite_role, b.org_role as inviter_role, \
                    b.id as inviter_id, b.display_name as inviter_display_name, \
                    b.job_title as inviter_job_title, b.department as inviter_department, \
                    b.photo_media_id as inviter_photo, \
                    (select max(r.expires_at) from password_resets r \
                     where r.user_id = u.id and r.used_at is null and r.revoked_at is null \
                       and r.expires_at > now()) as password_reset_expires_at \
             from users u \
             left join lateral ( \
                 select i.id, i.created_at, i.expires_at, i.revoked_at, i.invited_by, i.org_role \
                 from invites i \
                 where i.user_id = u.id and u.status = 'invited' and i.accepted_at is null \
                 order by i.created_at desc, i.id desc limit 1 \
             ) inv on true \
             left join users b on b.id = inv.invited_by "
        )
    };
}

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
    status: Option<UserStatus>,
    role: Option<OrgRole>,
    /// A LIKE pattern for `search_text`, lower case.
    pattern: Option<String>,
    limit: i64,
    cursor: Option<PeopleCursor>,
}

impl AdminPeopleQuery {
    /// The filters, page size and cursor, or every problem with them at once.
    fn check(&self) -> Result<Filters, ApiError> {
        let mut errors = Vec::new();
        let status = given(self.status.as_deref()).and_then(|text| {
            UserStatus::parse(text).or_else(|| {
                errors.push(FieldError::new(
                    "status",
                    "Choose active, invited or deactivated.",
                ));
                None
            })
        });
        let role = given(self.role.as_deref()).and_then(|text| {
            OrgRole::parse(text).or_else(|| {
                errors.push(FieldError::new("role", "Choose owner, admin or member."));
                None
            })
        });
        // Control characters are spaces, as in search (a NUL can't even reach Postgres).
        let q = crate::search::clean(self.q.as_deref());
        // Counted as given: lower-casing can change how many characters there are.
        if q.chars().count() > MAX_QUERY {
            errors.push(FieldError::new("q", "Use at most 100 characters."));
        }
        let q = q.to_lowercase();
        let pattern = (!q.is_empty()).then(|| format!("%{}%", crate::users::like_escape(&q)));
        let limit = collect(
            &mut errors,
            page::limit(self.limit.as_deref(), DEFAULT_LIMIT, MAX_LIMIT),
        )?;
        let cursor = collect(
            &mut errors,
            PeopleCursor::decode_named(self.cursor.as_deref(), |cursor| &cursor.name),
        )?;
        match (limit, cursor) {
            (Some(limit), Some(cursor)) if errors.is_empty() => Ok(Filters {
                status,
                role,
                pattern,
                limit,
                cursor,
            }),
            _ => Err(ApiError::Validation(errors)),
        }
    }
}

/// Refuses anyone who may not use the console.
pub(crate) fn may_manage_people(auth: &AuthSession) -> Result<(), ApiError> {
    if policy::can_manage_people(auth.user.org_role) {
        Ok(())
    } else {
        Err(ApiError::Forbidden(
            "Only owners and admins can manage people.",
        ))
    }
}

/// How many active owners the organisation has, leaving out `except` (and sample people, who
/// can't sign in).
async fn active_owners(conn: &mut PgConnection, except: Option<Uuid>) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "select count(*) from users \
         where org_role = 'owner' and status = 'active' and not is_sample \
           and ($1::uuid is null or id <> $1)",
    )
    .bind(except)
    .fetch_one(conn)
    .await
}

/// People
///
/// Everyone in the organisation, whatever their status, for owners and admins: by name (people
/// without a name yet by their email address), filtered by status, role and a search, a page at
/// a time.
#[utoipa::path(
    get,
    path = "/v1/admin/people",
    tag = "admin",
    operation_id = "listAdminPeople",
    security(("session" = []), ("bearer" = [])),
    params(AdminPeopleQuery),
    responses(
        (status = 200, description = "A page of people.", body = AdminPeoplePage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `q`, `status`, `role`, `cursor` or `limit`, each named.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<AdminPeopleQuery>,
) -> Result<Json<AdminPeoplePage>, ApiError> {
    may_manage_people(&auth)?;
    let filters = query.check()?;
    let mut conn = auth.db.acquire().await?;
    // Planned with the filters given each time, rather than one generic plan for all.
    let rows = sqlx::query_as::<_, PersonRow>(LIST_SQL)
        .persistent(false)
        .bind(filters.status.map(UserStatus::as_str))
        .bind(filters.role.map(OrgRole::as_str))
        .bind(&filters.pattern)
        .bind(filters.cursor.as_ref().map(|cursor| cursor.name.as_str()))
        .bind(filters.cursor.as_ref().map(|cursor| cursor.id))
        .bind(filters.limit + 1)
        .fetch_all(&mut *conn)
        .await?;
    let (rows, next_cursor) = page::split(rows, filters.limit, |last| PeopleCursor {
        name: last.sort_name.clone(),
        id: last.id,
    });
    let active_owners = active_owners(&mut conn, None).await?;
    Ok(Json(AdminPeoplePage {
        items: rows.into_iter().map(AdminPerson::from).collect(),
        next_cursor,
        active_owners,
    }))
}

/// The list: people with status `$1` and role `$2` (each `null` for any) whose search text is
/// like `$3` (`null`: everyone), after the cursor `($4, $5)`, at most `$6`. Public for the query
/// plan test.
pub const LIST_SQL: &str = concat!(
    select_people!(),
    "where ($1::text is null or u.status = $1) \
       and ($2::text is null or u.org_role = $2) \
       and ($3::text is null or u.search_text like $3) \
       and ($4::text is null or (",
    sort_name!(),
    ", u.id) > ($4, $5)) \
     order by ",
    sort_name!(),
    ", u.id limit $6"
);

/// The person `id` as the list shows them.
async fn load(conn: &mut PgConnection, id: Uuid) -> Result<AdminPerson, sqlx::Error> {
    sqlx::query_as::<_, PersonRow>(concat!(select_people!(), "where u.id = $1"))
        .bind(id)
        .fetch_one(conn)
        .await
        .map(AdminPerson::from)
}

/// What a change needs to know about the person it's for, locked.
pub(crate) struct Target {
    pub id: Uuid,
    pub org_role: OrgRole,
    pub status: UserStatus,
    pub is_sample: bool,
}

/// `id` as a person's ID: `404` when it can't be one.
pub(crate) fn parse_id(id: &str) -> Result<Uuid, ApiError> {
    id.parse().map_err(|_| ApiError::NotFound)
}

/// Takes the console's lock until the transaction ends. Every change to people takes it first:
/// the console's actions, imports, and sending and revoking invites.
pub(crate) async fn take_console_lock(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("select pg_advisory_xact_lock($1, $2)")
        .bind(LOCK_CLASS)
        .bind(LOCK_KEY)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Takes the console's lock, then reads who the caller is now: their role as it is once every
/// change ahead of theirs has committed, not as their session saw it when the request arrived
/// (they may have been demoted or deactivated while it waited). `403` unless they may still
/// manage people. Every rule is checked against the role this returns.
pub(crate) async fn lock_console(
    conn: &mut PgConnection,
    auth: &AuthSession,
) -> Result<OrgRole, ApiError> {
    take_console_lock(conn).await?;
    let role = users::current_role(conn, auth.user.id)
        .await?
        .filter(|role| policy::can_manage_people(*role));
    role.ok_or(ApiError::Forbidden(
        "Only owners and admins can manage people.",
    ))
}

/// Locks the person `id` (`for no key update`, which leaves chat's `for key share` reads of
/// people alone), after [`lock_console`]. `404` when there's nobody with that ID; `403` for
/// sample people, who are removed with the sample data and never changed.
pub(crate) async fn lock_target(conn: &mut PgConnection, id: Uuid) -> Result<Target, ApiError> {
    let row: Option<(String, String, bool)> = sqlx::query_as(
        "select org_role, status, is_sample from users where id = $1 for no key update",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((org_role, status, is_sample)) = row else {
        return Err(ApiError::NotFound);
    };
    let target = Target {
        id,
        org_role: OrgRole::try_from(org_role).map_err(anyhow::Error::msg)?,
        status: UserStatus::try_from(status).map_err(anyhow::Error::msg)?,
        is_sample,
    };
    if target.is_sample {
        return Err(ApiError::Forbidden(
            "Sample people can't be changed. They go when the sample data is removed.",
        ));
    }
    Ok(target)
}

/// Refuses a change to someone whose status isn't `wanted`, saying what to do instead.
fn expect_status(target: &Target, wanted: UserStatus) -> Result<(), ApiError> {
    if target.status == wanted {
        return Ok(());
    }
    Err(ApiError::Forbidden(match (wanted, target.status) {
        (UserStatus::Invited, _) => "Only invited people have invites to renew or revoke.",
        (_, UserStatus::Invited) => {
            "This person hasn't joined yet. Revoke their invite, or invite them again with \
             another role."
        }
        (UserStatus::Active, _) => "This person is deactivated. Reactivate them first.",
        _ => "This person is already active.",
    }))
}

fn rate_limit(state: &AppState, auth: &AuthSession) -> Result<(), ApiError> {
    state
        .rate_limiter()
        .check(&[(Limit::ManagePeople, rate_limit::user_key(auth.user.id))])
}

/// Change someone's role
///
/// Moves an active person between member, admin and owner. Owners and admins move people
/// between member and admin; only owners make someone an owner or change an owner's role; the
/// organisation always keeps an active owner. Their role in the company group follows, and the
/// invites and password reset links the change puts beyond their sender's authority stop working.
/// Setting the role they have changes nothing.
#[utoipa::path(
    put,
    path = "/v1/admin/people/{id}/role",
    tag = "admin",
    operation_id = "changeOrgRole",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    request_body = ChangeOrgRoleRequest,
    responses(
        (status = 200, description = "The person, with their role.", body = AdminPerson),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, a sample person, or someone who isn't active.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`last_owner`: nobody else is an active owner.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn change_role(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<ChangeOrgRoleRequest>,
) -> Result<Json<AdminPerson>, ApiError> {
    may_manage_people(&auth)?;
    let id = parse_id(&id)?;
    let to = request.org_role;
    let mut tx = auth.db.begin().await?;
    let actor = lock_console(&mut tx, &auth).await?;
    let target = lock_target(&mut tx, id).await?;
    expect_status(&target, UserStatus::Active)?;
    policy::change_org_role(actor, target.org_role, to)?;
    if target.org_role != to {
        rate_limit(&state, &auth)?;
        let others = active_owners(&mut tx, Some(target.id)).await?;
        policy::keep_an_owner(target.org_role, Some(to), others)?;
        sqlx::query("update users set org_role = $2, updated_at = now() where id = $1")
            .bind(target.id)
            .bind(to.as_str())
            .execute(&mut *tx)
            .await?;
        follow_in_company_group(&mut tx, target.id, to).await?;
        let invites_revoked =
            revoke_invites_beyond(&mut tx, target.id, target.org_role, to).await?;
        // Reset links carry their issuer's authority too: those this change puts beyond it.
        let links_revoked = password_resets::revoke_links_beyond(&mut tx, target.id).await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::UserRoleChanged,
                target_id: Some(target.id),
                details: json!({
                    "from": target.org_role.as_str(),
                    "to": to.as_str(),
                    "invitesRevoked": invites_revoked,
                    "resetLinksRevoked": links_revoked,
                }),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let person = load(&mut tx, target.id).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(person))
}

/// Revokes the working invites `user` sent that someone with organisation role `to` couldn't
/// send (an owner's admin links, when they stop being an owner): an invite carries its sender's
/// authority. Accepting checks the sender's role too; this ends the links at once, and counts
/// them for the audit entry.
async fn revoke_invites_beyond(
    conn: &mut PgConnection,
    user: Uuid,
    from: OrgRole,
    to: OrgRole,
) -> Result<u64, sqlx::Error> {
    let lost: Vec<&str> = [InviteRole::Admin, InviteRole::Member]
        .into_iter()
        .filter(|role| policy::can_invite_as(from, *role) && !policy::can_invite_as(to, *role))
        .map(InviteRole::as_str)
        .collect();
    if lost.is_empty() {
        return Ok(0);
    }
    Ok(sqlx::query(
        "update invites set revoked_at = now() \
         where invited_by = $1 and org_role = any($2) \
           and accepted_at is null and revoked_at is null and expires_at > now()",
    )
    .bind(user)
    .bind(&lost)
    .execute(conn)
    .await?
    .rows_affected())
}

/// Moves `user`'s role in the company group to the one that goes with organisation role `role`,
/// telling the group, if they're in it and it changes.
async fn follow_in_company_group(
    conn: &mut PgConnection,
    user: Uuid,
    role: OrgRole,
) -> Result<(), sqlx::Error> {
    let wanted: GroupRole = policy::company_group_role(role);
    let moved: Option<Uuid> = sqlx::query_scalar(
        "update group_members m set role = $2 from groups g \
         where g.id = m.group_id and g.is_company and m.user_id = $1 and m.role <> $2 \
         returning m.group_id",
    )
    .bind(user)
    .bind(wanted.as_str())
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(group) = moved {
        groups::membership_changed(conn, group, user, Some(wanted)).await?;
    }
    Ok(())
}

/// Deactivate someone
///
/// Signs an active person out everywhere and stops them signing in; their content stays, under
/// their name. Invites they sent stop working, and group chats they were the last active admin
/// of get a new one. Nobody deactivates themselves; only owners deactivate owners.
/// Deactivating someone already deactivated changes nothing.
#[utoipa::path(
    post,
    path = "/v1/admin/people/{id}/deactivate",
    tag = "admin",
    operation_id = "deactivatePerson",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 200, description = "The person, deactivated.", body = AdminPerson),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, yourself, a sample person, or someone invited.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`last_owner`: nobody else is an active owner.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn deactivate(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<AdminPerson>, ApiError> {
    may_manage_people(&auth)?;
    let id = parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let actor = lock_console(&mut tx, &auth).await?;
    let target = lock_target(&mut tx, id).await?;
    policy::deactivate_person(actor, target.org_role, target.id == auth.user.id)?;
    if target.status == UserStatus::Deactivated {
        let person = load(&mut tx, target.id).await?;
        return Ok(Json(person));
    }
    expect_status(&target, UserStatus::Active)?;
    rate_limit(&state, &auth)?;
    let others = active_owners(&mut tx, Some(target.id)).await?;
    policy::keep_an_owner(target.org_role, None, others)?;
    let (sessions, invites, links): (i64, i64, i64) = sqlx::query_as(concat!(
        "select (select count(*) from sessions s where s.user_id = $1 and ",
        session::sql_session_live!("s"),
        "), (select count(*) from invites \
             where invited_by = $1 and accepted_at is null and revoked_at is null \
               and expires_at > now()), \
            (select count(*) from password_resets \
             where (issued_by = $1 or user_id = $1) and used_at is null and revoked_at is null \
               and expires_at > now())"
    ))
    .bind(target.id)
    .fetch_one(&mut *tx)
    .await?;
    // 0032's trigger (0003's, extended) revokes their sessions, the invites they sent and the
    // reset links issued by or for them.
    sqlx::query(
        "update users set status = 'deactivated', deactivated_at = now(), updated_at = now() \
         where id = $1",
    )
    .bind(target.id)
    .execute(&mut *tx)
    .await?;
    let chats = chat_members::hand_on_admin_roles_of(&mut tx, target.id).await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserDeactivated,
            target_id: Some(target.id),
            details: json!({
                "sessionsEnded": sessions,
                "invitesRevoked": invites,
                "resetLinksRevoked": links,
                "chatAdminsHandedOn": chats,
            }),
            ip: auth.meta.ip,
        },
    )
    .await?;
    let person = load(&mut tx, target.id).await?;
    tx.commit().await?;
    state.realtime().close_user(target.id);
    state.realtime().wake();
    Ok(Json(person))
}

/// Reactivate someone
///
/// Lets a deactivated person sign in again, with their existing password; their old sessions
/// stay ended. They join the groups required of them they aren't in. Only owners reactivate
/// owners. Reactivating someone active changes nothing.
#[utoipa::path(
    post,
    path = "/v1/admin/people/{id}/reactivate",
    tag = "admin",
    operation_id = "reactivatePerson",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 200, description = "The person, active.", body = AdminPerson),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, a sample person, or someone invited.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn reactivate(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<AdminPerson>, ApiError> {
    may_manage_people(&auth)?;
    let id = parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let actor = lock_console(&mut tx, &auth).await?;
    let target = lock_target(&mut tx, id).await?;
    policy::reactivate_person(actor, target.org_role)?;
    if target.status == UserStatus::Active {
        let person = load(&mut tx, target.id).await?;
        return Ok(Json(person));
    }
    expect_status(&target, UserStatus::Deactivated)?;
    rate_limit(&state, &auth)?;
    sqlx::query(
        "update users set status = 'active', deactivated_at = null, updated_at = now() \
         where id = $1",
    )
    .bind(target.id)
    .execute(&mut *tx)
    .await?;
    // Now that they're active again, the groups required of them (Gacrux): for everyone, or
    // with them still on the list.
    required_groups::join_required(&mut tx, target.id, auth.user.id, auth.meta.ip).await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserReactivated,
            target_id: Some(target.id),
            details: json!({}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    let person = load(&mut tx, target.id).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(person))
}

/// What an invite change needs to know about the invited person it's for, with their invites
/// and their row locked in that order, as accepting an invite locks them.
struct InvitedTarget {
    id: Uuid,
    role: InviteRole,
    open_invites: Vec<Uuid>,
}

async fn lock_invited(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: Uuid,
) -> Result<InvitedTarget, ApiError> {
    let actor = lock_console(conn, auth).await?;
    let open_invites = invites::lock_open_invites(conn, id).await?;
    let target = lock_target(conn, id).await?;
    expect_status(&target, UserStatus::Invited)?;
    let role = InviteRole::for_org_role(target.org_role)
        .ok_or_else(|| anyhow::anyhow!("an invited person is an owner"))?;
    if !policy::can_invite_as(actor, role) {
        return Err(ApiError::Forbidden(
            "Only owners can renew or revoke an admin's invite.",
        ));
    }
    Ok(InvitedTarget {
        id: target.id,
        role,
        open_invites,
    })
}

/// Get a new invite link
///
/// For an invited person: a new invite link, valid for 7 days, from the caller. Their previous
/// link stops working. Owners renew anyone's invite, admins members' invites.
#[utoipa::path(
    post,
    path = "/v1/admin/people/{id}/invite",
    tag = "admin",
    operation_id = "renewInvite",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The invited person's ID.")),
    responses(
        (status = 201, description = "The new invite and its link.", body = CreateInviteResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, or someone who isn't invited.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn renew_invite(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    may_manage_people(&auth)?;
    let id = parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    // The console's lock comes first, inside `lock_invited`.
    let target = lock_invited(&mut tx, &auth, id).await?;
    rate_limit(&state, &auth)?;
    invites::revoke_all(
        &mut tx,
        &auth,
        &target.open_invites,
        json!({"via": "new_link"}),
    )
    .await?;
    let issued =
        invites::issue(&mut tx, &auth, target.id, target.role, &target.open_invites).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(CreateInviteResponse {
            invite_url: invites::invite_url(&auth.meta, &issued.token),
            invite: issued.invite,
        }),
    )
        .into_response())
}

/// Revoke an invite and remove the invited person
///
/// For an invited person: their link stops working, and they're removed, since they never
/// joined. Owners revoke anyone's invite, admins members' invites.
#[utoipa::path(
    delete,
    path = "/v1/admin/people/{id}/invite",
    tag = "admin",
    operation_id = "revokePersonInvite",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The invited person's ID.")),
    responses(
        (status = 204, description = "Revoked, and removed."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, or someone who isn't invited.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn revoke_invite(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    may_manage_people(&auth)?;
    let id = parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let target = lock_invited(&mut tx, &auth, id).await?;
    rate_limit(&state, &auth)?;
    if target.open_invites.is_empty() {
        // Their link already stopped working: the removal is recorded against it.
        let latest: Option<Uuid> = sqlx::query_scalar(
            "select id from invites where user_id = $1 order by created_at desc, id desc limit 1",
        )
        .bind(target.id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(latest) = latest {
            record_removal(&mut tx, &auth, latest).await?;
        }
    } else {
        invites::revoke_all(
            &mut tx,
            &auth,
            &target.open_invites,
            json!({"personRemoved": true}),
        )
        .await?;
    }
    invites::remove_invited_person(&mut tx, target.id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Audits removing an invited person whose latest invite, `invite`, no longer works.
async fn record_removal(
    conn: &mut PgConnection,
    auth: &AuthSession,
    invite: Uuid,
) -> Result<(), ApiError> {
    let (email, role): (String, String) =
        sqlx::query_as("select email::text, org_role from invites where id = $1")
            .bind(invite)
            .fetch_one(&mut *conn)
            .await?;
    audit::record(
        conn,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InviteRevoked,
            target_id: Some(invite),
            details: json!({"email": email, "orgRole": role, "personRemoved": true}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    Ok(())
}
