//! Required groups (Gacrux): owners and admins make a group required, from the admin console,
//! for everyone or for chosen people; the people it covers are members and stay members until
//! it's no longer required. See `docs/plans/2027-01-02-gacrux-required-groups.md`.
//!
//! - **Who.** Organisation owners and admins (`policy::require_group`, `policy::stop_requiring`),
//!   on any group, secret ones included: they see every group (Peacock, the plan's open question
//!   7). A deleted group answers `404`, refused before its lock.
//! - **Who it covers** is `policy::required_for`, with its SQL twin `sql_required_for!`: everyone
//!   active, or the people on the list; never across the sample line (a real group's covers
//!   only real people, a sample group's only sample people).
//! - **Membership.** Making a group required adds everyone it covers who isn't a member, as a
//!   member, in one transaction ([`add_covered`]), audited as one entry with a count. People who
//!   become active later are added by [`join_required`], in the transaction that makes them
//!   active: accepting an invite (which is also how imported people join) and reactivation.
//!   First-run setup needs nothing (no requirement can exist before the first person: the only
//!   group then is the company group, which can't be required), nor does sample data (real groups
//!   never gain sample members, and sample groups are created with their sample people).
//! - **Staying in.** `groups::members` refuses leaving and removing someone a requirement covers,
//!   and `groups` refuses archiving a required group (`required_group`).
//! - **Telling them.** Everyone a requirement adds is told (`required_group_added`, one statement
//!   for all of them: `notifications::required_group_added`), naming whoever set it; not sample
//!   people, nor whoever set it, about adding themselves.
//! - **Owners and admins it adds to a secret group** joined it as they might have with their admin
//!   rights, so it's audited and told to its members as such a join is (Peacock:
//!   [`record_org_admin_joins`]): a requirement is never a quiet way into a secret group.
//! - **Deleted groups** can't be made required, and keep their requirement, inert: nobody joins a
//!   deleted group. Restoring one adds whoever became active meanwhile ([`restored`]).
//!
//! **Locks.** Setting a requirement takes the group's row lock (as every change to a group does),
//! reads the caller's role again holding their row, then takes the required-groups lock
//! exclusively ([`lock`]). Every path that makes someone active takes that lock shared, right
//! after it has made them active, and never a group's row lock (the memberships it writes take
//! only `for key share` on a group's row, which a group's lock doesn't block). Without it,
//! someone accepting an invite while "everyone" is being set could miss both: the setting reads
//! the active people before the acceptance commits, and the acceptance reads the requirements
//! before the setting commits. With it, whichever goes second sees the other. People's rows aren't
//! locked: someone deactivated meanwhile is added before or left out after, as if one came first.
//! Restoring a required group takes the same locks as setting a requirement, in the same order.
//! Making someone active only ever makes real people active (sample people can't be changed), and
//! a real person is never covered by a sample group's requirement, so it never writes to a sample
//! group, which removing sample data may be deleting at that moment.

use std::collections::{BTreeSet, HashMap};
use std::net::IpAddr;

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::session::AuthSession;
use crate::groups::{self, GroupPosting, GroupPrivacy, GroupRole};
use crate::groups_admin::{self, AdminGroup};
use crate::http::{ApiError, ApiJson, FieldError, Problem};
use crate::notifications;
use crate::policy::{self, GroupFacts, sql_group_live, sql_required_for};
use crate::realtime::{self, Change, Scope};
use crate::users::{OrgRole, UserSummary};

/// Most people a group can be required for by name. For more, it's required for everyone
/// (departments and locations as scopes are a later option).
pub const MAX_PEOPLE: usize = 500;

/// The required-groups lock, in the two-key form (`classid`, `objid` in `pg_locks`), a class of
/// its own: `pg_advisory_xact_lock(LOCK_CLASS, LOCK_KEY)` and its shared twin.
pub const LOCK_CLASS: i32 = 0x5251_4752; // "RQGR"
pub const LOCK_KEY: i32 = 1;

/// Who a group is required for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum RequiredScope {
    /// Every active person, and everyone who becomes active later, of the group's kind: real
    /// people for a real group, sample people for a sample group.
    Everyone,
    /// The people on the group's list.
    People,
}

impl RequiredScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Everyone => "everyone",
            Self::People => "people",
        }
    }
}

impl TryFrom<String> for RequiredScope {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "everyone" => Ok(Self::Everyone),
            "people" => Ok(Self::People),
            _ => Err(format!("unknown requirement scope {value:?}")),
        }
    }
}

/// Who a group should be required for.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetGroupRequirementRequest {
    pub scope: RequiredScope,
    /// With `people`: 1 to 500 people (repeats count once), each active or on the list already,
    /// and of the group's kind: no sample people in a real group, only sample people in a sample
    /// group. Left out with `everyone`.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false, min_items = 1)]
    pub user_ids: Option<Vec<Uuid>>,
}

/// The group as the console shows it now, and how many members the requirement added.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetGroupRequirementResponse {
    pub group: AdminGroup,
    /// People it added as members (those it covers who weren't in the group).
    pub added: i64,
}

/// What a requirement would do, before it's set.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupRequirementPreview {
    /// People it would cover now: active, and of the group's kind (sample people for a sample
    /// group, real people otherwise).
    pub in_scope: i64,
    /// Of them, people who aren't members yet: the ones it would add.
    pub to_add: i64,
}

/// Who a group is required for, with its list's people.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupRequirement {
    /// `null` when the group isn't required.
    #[schema(required = true)]
    pub scope: Option<RequiredScope>,
    /// The list, by name, deactivated people on it included; empty for everyone.
    pub people: Vec<UserSummary>,
}

/// A requirement: its scope and, for a list, its people.
type Requirement = (RequiredScope, BTreeSet<Uuid>);

/// Takes the required-groups lock until the transaction ends: `exclusive` to set a requirement,
/// shared to make someone active (see the module's comment).
async fn lock(conn: &mut PgConnection, exclusive: bool) -> Result<(), sqlx::Error> {
    let sql = if exclusive {
        "select pg_advisory_xact_lock($1, $2)"
    } else {
        "select pg_advisory_xact_lock_shared($1, $2)"
    };
    sqlx::query(sql)
        .bind(LOCK_CLASS)
        .bind(LOCK_KEY)
        .execute(conn)
        .await?;
    Ok(())
}

/// The requirement asked for, checked for shape (a `422` names what's wrong).
fn wanted(request: &SetGroupRequirementRequest) -> Result<Requirement, ApiError> {
    match (request.scope, &request.user_ids) {
        (RequiredScope::Everyone, None) => Ok((RequiredScope::Everyone, BTreeSet::new())),
        (RequiredScope::Everyone, Some(_)) => Err(ApiError::invalid(
            "userIds",
            "Leave the people out when the group is required for everyone.",
        )),
        (RequiredScope::People, None) => Err(ApiError::invalid(
            "userIds",
            "Choose the people it's required for.",
        )),
        (RequiredScope::People, Some(ids)) if ids.is_empty() => {
            Err(ApiError::invalid("userIds", "Choose at least one person."))
        }
        (RequiredScope::People, Some(ids)) => {
            // Repeats count once.
            let people: BTreeSet<Uuid> = ids.iter().copied().collect();
            if people.len() > MAX_PEOPLE {
                return Err(ApiError::invalid(
                    "userIds",
                    "Choose at most 500 people. To require it of more, require it for everyone.",
                ));
            }
            Ok((RequiredScope::People, people))
        }
    }
}

/// Refuses people who can't be on `group`'s list, each by their place in `ids`: someone who
/// isn't active (unless they're on the list already: someone deactivated stays on it), someone
/// invited or unknown, or someone across the sample line (a sample person in a real group, a
/// real person in a sample group: [`policy::required_for`]).
async fn check_people(conn: &mut PgConnection, group: Uuid, ids: &[Uuid]) -> Result<(), ApiError> {
    if ids.is_empty() {
        return Ok(());
    }
    let found: HashMap<Uuid, (String, Option<&str>, bool)> =
        sqlx::query_as::<_, (Uuid, String, bool, bool, bool)>(
            "select u.id, u.status, u.is_sample, g.is_sample, \
                exists (select 1 from group_required_people rp \
                        where rp.group_id = g.id and rp.user_id = u.id) \
             from users u, groups g where g.id = $1 and u.id = any($2)",
        )
        .bind(group)
        .bind(ids)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|(id, status, person_is_sample, group_is_sample, listed)| {
            let across = match (group_is_sample, person_is_sample) {
                (false, true) => Some("Sample people can't be required in a real group."),
                (true, false) => Some("Real people can't be required in a sample group."),
                _ => None,
            };
            (id, (status, across, listed))
        })
        .collect();
    let errors: Vec<FieldError> = ids
        .iter()
        .enumerate()
        .filter_map(|(i, id)| {
            let message = match found.get(id) {
                Some((_, Some(across), _)) => across,
                Some((status, _, _)) if status == "active" => return None,
                Some((status, _, true)) if status == "deactivated" => return None,
                Some((status, _, _)) if status == "deactivated" => {
                    "This person is deactivated. Reactivate them first."
                }
                _ => "No active person has this ID.",
            };
            Some(FieldError::new(format!("userIds[{i}]"), message))
        })
        .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::Validation(errors))
    }
}

/// `group`'s requirement, if it has one.
async fn current(conn: &mut PgConnection, group: Uuid) -> Result<Option<Requirement>, ApiError> {
    let scope: Option<String> =
        sqlx::query_scalar("select scope from group_requirements where group_id = $1")
            .bind(group)
            .fetch_optional(&mut *conn)
            .await?;
    let Some(scope) = scope else {
        return Ok(None);
    };
    let scope = RequiredScope::try_from(scope).map_err(anyhow::Error::msg)?;
    let people: Vec<Uuid> =
        sqlx::query_scalar("select user_id from group_required_people where group_id = $1")
            .bind(group)
            .fetch_all(&mut *conn)
            .await?;
    Ok(Some((scope, people.into_iter().collect())))
}

/// Stores `requirement` as `group`'s, set by `by`, replacing the one it had: a list keeps exactly
/// its people, and a requirement for everyone has none.
async fn write(
    conn: &mut PgConnection,
    group: Uuid,
    requirement: &Requirement,
    by: Uuid,
) -> Result<(), sqlx::Error> {
    let (scope, people) = requirement;
    let people: Vec<Uuid> = people.iter().copied().collect();
    sqlx::query(
        "insert into group_requirements (group_id, scope, set_by) values ($1, $2, $3) \
         on conflict (group_id) do update \
         set scope = excluded.scope, set_by = excluded.set_by, updated_at = now()",
    )
    .bind(group)
    .bind(scope.as_str())
    .bind(by)
    .execute(&mut *conn)
    .await?;
    sqlx::query("delete from group_required_people where group_id = $1 and user_id <> all($2)")
        .bind(group)
        .bind(&people)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "insert into group_required_people (group_id, user_id) select $1, unnest($2::uuid[]) \
         on conflict do nothing",
    )
    .bind(group)
    .bind(&people)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Closes the pending requests to join `group` of `people`, who have just been added: cancelled
/// when `by` is the person (they became active themselves), approved otherwise.
async fn close_requests(
    conn: &mut PgConnection,
    groups: &[Uuid],
    people: &[Uuid],
    by: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update group_join_requests \
         set status = case when user_id = $3 then 'cancelled' else 'approved' end, \
             decided_at = now(), decided_by = $3 \
         where group_id = any($1) and user_id = any($2) and status = 'pending'",
    )
    .bind(groups)
    .bind(people)
    .bind(by)
    .execute(conn)
    .await?;
    Ok(())
}

/// Adds every active person `group`'s requirement covers who isn't a member yet, as a member, in
/// one statement (never while it's deleted); closes their pending requests to join as approved by
/// `by`, tells each of them (`membership.changed`, and the `required_group_added` notification),
/// and records the organisation owners and admins among them ([`record_org_admin_joins`]; `ip`
/// is `by`'s). Call it holding the group's lock and the required-groups lock, and wake the
/// realtime stream once committed. Returns who was added.
async fn add_covered(
    conn: &mut PgConnection,
    group: Uuid,
    by: Uuid,
    ip: Option<IpAddr>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let added: Vec<Uuid> = sqlx::query_scalar(concat!(
        "insert into group_members (group_id, user_id, role) \
         select g.id, u.id, 'member' from groups g join users u on u.status = 'active' \
         where g.id = $1 and ",
        sql_group_live!(),
        " and ",
        sql_required_for!("u.id", "u.is_sample"),
        " on conflict do nothing returning user_id"
    ))
    .bind(group)
    .fetch_all(&mut *conn)
    .await?;
    if added.is_empty() {
        return Ok(added);
    }
    close_requests(conn, &[group], &added, by).await?;
    let changes = added.iter().map(|user| {
        let changed = Change::MembershipChanged {
            group_id: group,
            role: Some(GroupRole::Member),
        };
        (Scope::Person(*user), changed)
    });
    realtime::emit(conn, changes).await?;
    let told: Vec<(Uuid, Uuid)> = added.iter().map(|user| (group, *user)).collect();
    notifications::required_group_added(conn, &told, by).await?;
    record_org_admin_joins(conn, &told, by, ip).await?;
    Ok(added)
}

/// A group someone was just added to, as [`record_org_admin_joins`] needs it.
#[derive(sqlx::FromRow)]
struct JoinedGroup {
    id: Uuid,
    #[sqlx(try_from = "String")]
    privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    posting: GroupPosting,
    is_company: bool,
    archived: bool,
    deleted: bool,
}

/// Someone just added to a group, with their organisation role now.
#[derive(sqlx::FromRow)]
struct Joiner {
    id: Uuid,
    #[sqlx(try_from = "String")]
    org_role: OrgRole,
}

/// Peacock: the organisation owners and admins among `added` (groups, each with someone a
/// requirement just added to it) joined a group they could read without being in it, as they
/// might have with their admin rights. Where such a join is told
/// ([`policy::org_admin_join_is_told`]: a secret group), each is audited as
/// `group.joined_as_org_admin` with `via: "requirement"` and told to the group's members
/// (`org_admin_joined`), as joining by themselves is; so a requirement, set by themselves or by
/// another admin, is never a quiet way into a secret group. The entry's actor is who joined, as
/// when they join by themselves (whoever set the requirement, or made them active, has an entry
/// of their own); it carries `ip` only when that's `by`, whose request it is. Call it in the
/// transaction that added them, once they're members, and wake the realtime stream once committed.
async fn record_org_admin_joins(
    conn: &mut PgConnection,
    added: &[(Uuid, Uuid)],
    by: Uuid,
    ip: Option<IpAddr>,
) -> Result<(), sqlx::Error> {
    if added.is_empty() {
        return Ok(());
    }
    let group_ids: Vec<Uuid> = added.iter().map(|&(group, _)| group).collect();
    let people: Vec<Uuid> = added.iter().map(|&(_, person)| person).collect();
    let groups: HashMap<Uuid, GroupFacts> = sqlx::query_as::<_, JoinedGroup>(
        "select id, privacy, posting, is_company, archived_at is not null as archived, \
         deleted_at is not null as deleted from groups where id = any($1)",
    )
    .bind(&group_ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|group| {
        let facts = GroupFacts {
            privacy: group.privacy,
            posting: group.posting,
            is_company: group.is_company,
            archived: group.archived,
            deleted: group.deleted,
        };
        (group.id, facts)
    })
    .collect();
    let roles: HashMap<Uuid, OrgRole> =
        sqlx::query_as::<_, Joiner>("select id, org_role from users where id = any($1)")
            .bind(&people)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .map(|joiner| (joiner.id, joiner.org_role))
            .collect();
    let mut joins = Vec::new();
    let mut entries = Vec::new();
    for &(group, person) in added {
        let (Some(facts), Some(&org_role)) = (groups.get(&group), roles.get(&person)) else {
            continue;
        };
        if !(policy::reads_every_group(org_role) && policy::org_admin_join_is_told(facts)) {
            continue;
        }
        joins.push((group, person));
        entries.push(audit::Entry {
            actor: Some(person),
            action: Action::GroupJoinedAsOrgAdmin,
            target_id: Some(group),
            details: json!({
                "orgRole": org_role.as_str(),
                "role": GroupRole::Member.as_str(),
                "requestId": null,
                "privacy": facts.privacy.as_str(),
                "via": "requirement",
            }),
            ip: if person == by { ip } else { None },
        });
    }
    audit::record_all(conn, &entries).await?;
    for (group, person) in joins {
        notifications::org_admin_joined(conn, group, person).await?;
    }
    Ok(())
}

/// How many active people `group`'s requirement covers.
async fn covered(conn: &mut PgConnection, group: Uuid) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(concat!(
        "select count(*) from groups g join users u on u.status = 'active' where g.id = $1 and ",
        sql_required_for!("u.id", "u.is_sample")
    ))
    .bind(group)
    .fetch_one(conn)
    .await
}

/// Adds `person`, who has just become active, to every group required of them (for everyone,
/// or with them on its list; only groups of their kind: [`policy::required_for`]; never a
/// deleted group, which [`restored`] catches up with), as a member; closes their pending requests
/// to those groups; tells them (`membership.changed`, and the `required_group_added`
/// notification, naming whoever set each requirement); and audits each addition as
/// `group.member_added` with `via: "requirement"`, all in one statement each. If they're an
/// organisation owner or admin, joining a secret group this way is also recorded and told as
/// joining it by themselves would be ([`record_org_admin_joins`]). `actor` is whoever
/// made them active: they themselves when they accept an invite, the admin reactivating them.
///
/// Call it in the transaction that made them active, right after, and wake the realtime stream
/// once committed. It takes the required-groups lock, shared, and no group's row lock (see the
/// module's comment). Every path that makes someone active calls it: accepting an invite (both
/// kinds) and reactivation. Those only ever make real people active (sample people can't be
/// changed), so it never touches a sample group, which removing sample data may be deleting at
/// that moment. Returns the groups they were added to.
pub(crate) async fn join_required(
    conn: &mut PgConnection,
    person: Uuid,
    actor: Uuid,
    ip: Option<IpAddr>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    lock(conn, false).await?;
    let joined: Vec<Uuid> = sqlx::query_scalar(concat!(
        "insert into group_members (group_id, user_id, role) \
         select g.id, u.id, 'member' from group_requirements r \
         join groups g on g.id = r.group_id join users u on u.id = $1 \
         where u.status = 'active' and ",
        sql_group_live!(),
        " and ",
        sql_required_for!("u.id", "u.is_sample"),
        " on conflict do nothing returning group_id"
    ))
    .bind(person)
    .fetch_all(&mut *conn)
    .await?;
    if joined.is_empty() {
        return Ok(joined);
    }
    close_requests(conn, &joined, &[person], actor).await?;
    let changes = joined.iter().map(|group| {
        let changed = Change::MembershipChanged {
            group_id: *group,
            role: Some(GroupRole::Member),
        };
        (Scope::Person(person), changed)
    });
    realtime::emit(conn, changes).await?;
    let told: Vec<(Uuid, Uuid)> = joined.iter().map(|group| (*group, person)).collect();
    notifications::required_group_added(conn, &told, actor).await?;
    let entries: Vec<(Uuid, Uuid)> = joined.iter().map(|group| (*group, person)).collect();
    record_additions(conn, &entries, actor, ip).await?;
    record_org_admin_joins(conn, &entries, actor, ip).await?;
    Ok(joined)
}

/// Audits each of `added`, a group and someone a requirement just added to it, as
/// `group.member_added` with `via: "requirement"`, by `actor`, in one statement.
async fn record_additions(
    conn: &mut PgConnection,
    added: &[(Uuid, Uuid)],
    actor: Uuid,
    ip: Option<IpAddr>,
) -> Result<(), sqlx::Error> {
    let entries: Vec<audit::Entry> = added
        .iter()
        .map(|(group, person)| audit::Entry {
            actor: Some(actor),
            action: Action::GroupMemberAdded,
            target_id: Some(*group),
            details: json!({"userId": person, "role": "member", "via": "requirement"}),
            ip,
        })
        .collect();
    audit::record_all(conn, &entries).await
}

/// Catches `group`, just restored by `actor`, up with its requirement, if it has one: adds whoever
/// it covers who isn't a member (people who became active while it was deleted, whom
/// [`join_required`] left out), tells them, and audits each addition as [`join_required`] does.
/// Call it in the restore's transaction, holding the group's lock (and the restorer's row), and
/// wake the realtime stream once committed. It takes the required-groups lock exclusively, as
/// setting a requirement does, and only for a required group.
pub(crate) async fn restored(
    conn: &mut PgConnection,
    group: Uuid,
    actor: Uuid,
    ip: Option<IpAddr>,
) -> Result<(), sqlx::Error> {
    let required: bool =
        sqlx::query_scalar("select exists (select 1 from group_requirements where group_id = $1)")
            .bind(group)
            .fetch_one(&mut *conn)
            .await?;
    if !required {
        return Ok(());
    }
    lock(conn, true).await?;
    let added = add_covered(conn, group, actor, ip).await?;
    let entries: Vec<(Uuid, Uuid)> = added.iter().map(|person| (group, *person)).collect();
    record_additions(conn, &entries, actor, ip).await
}

/// The audit entry for `group`'s requirement going from `before` to `after`, which added `added`
/// members; `in_scope` is how many people a requirement for everyone covers.
fn entry(
    before: Option<&Requirement>,
    after: &Requirement,
    in_scope: i64,
    added: i64,
) -> (Action, Value) {
    let (scope, people) = after;
    let ids = |people: &BTreeSet<Uuid>| people.iter().copied().collect::<Vec<Uuid>>();
    let mut details = json!({"scope": scope.as_str(), "added": added});
    if *scope == RequiredScope::Everyone {
        details["inScope"] = json!(in_scope);
    }
    let Some((from, listed)) = before else {
        if *scope == RequiredScope::People {
            details["userIds"] = json!(ids(people));
        }
        return (Action::GroupRequiredSet, details);
    };
    details["from"] = json!(from.as_str());
    if *scope == RequiredScope::People {
        if *from == RequiredScope::People {
            details["listAdded"] = json!(ids(&people.difference(listed).copied().collect()));
            details["listRemoved"] = json!(ids(&listed.difference(people).copied().collect()));
        } else {
            details["userIds"] = json!(ids(people));
        }
    }
    (Action::GroupRequiredChanged, details)
}

/// Who a group is required for
///
/// Whether a group is required, for everyone or for a list of people, with the list's people by
/// name (deactivated people on it included). For owners and admins, on any group but a deleted
/// one.
#[utoipa::path(
    get,
    path = "/v1/admin/groups/{id}/requirement",
    tag = "admin",
    operation_id = "getGroupRequirement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "The requirement.", body = GroupRequirement),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a deleted group.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<GroupRequirement>, ApiError> {
    groups_admin::may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let mut conn = auth.db.acquire().await?;
    let (_, hidden) = groups_admin::peek(&mut conn, &auth, id).await?;
    if hidden {
        // A deleted group.
        return Err(ApiError::NotFound);
    }
    let scope = current(&mut conn, id).await?.map(|(scope, _)| scope);
    let people = sqlx::query_as::<_, UserSummary>(
        "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id \
         from group_required_people rp join users u on u.id = rp.user_id \
         where rp.group_id = $1 order by lower(u.display_name), u.id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(GroupRequirement { scope, people }))
}

/// Preview a requirement
///
/// How many people a requirement would cover, and how many of them it would add as members,
/// with the same checks as setting it. Changes nothing.
#[utoipa::path(
    post,
    path = "/v1/admin/groups/{id}/requirement/preview",
    tag = "admin",
    operation_id = "previewGroupRequirement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = SetGroupRequirementRequest,
    responses(
        (status = 200, description = "What it would do.", body = GroupRequirementPreview),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a deleted group.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`company_group` or `group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `userIds` missing, given for everyone, empty, over 500, or naming someone who can't be on the list, each named.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn preview(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<SetGroupRequirementRequest>,
) -> Result<Json<GroupRequirementPreview>, ApiError> {
    groups_admin::may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let mut conn = auth.db.acquire().await?;
    let (group, _) = groups_admin::peek(&mut conn, &auth, id).await?;
    policy::require_group(&group.facts(), &group.actor(auth.user.org_role)?)?;
    let (scope, people) = wanted(&request)?;
    check_people(
        &mut conn,
        id,
        request.user_ids.as_deref().unwrap_or_default(),
    )
    .await?;
    // As `policy::required_for`, for a requirement that isn't stored yet.
    let people: Vec<Uuid> = people.into_iter().collect();
    let (in_scope, to_add): (i64, i64) = sqlx::query_as(
        "select count(*), count(*) filter (where m.user_id is null) \
         from groups g join users u on u.status = 'active' \
             and u.is_sample = g.is_sample and ($2 or u.id = any($3)) \
         left join group_members m on m.group_id = g.id and m.user_id = u.id \
         where g.id = $1",
    )
    .bind(id)
    .bind(scope == RequiredScope::Everyone)
    .bind(&people)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Json(GroupRequirementPreview { in_scope, to_add }))
}

/// Require a group
///
/// Makes a group required, for everyone (every active person, and whoever becomes active later;
/// never across the sample line: real people for a real group, sample people for a sample group)
/// or for a list of people, replacing the requirement it
/// had. Everyone it covers who isn't a member is added as a member, now; they can't leave, and
/// the group's admins can't remove them, until it's no longer required. Memberships are never
/// taken away: people taken off a list stay in the group. Everyone added is told
/// (`required_group_added`). Not the company group, an archived group, or a deleted group.
/// Setting the requirement a group has, with nobody to add, changes nothing.
#[utoipa::path(
    put,
    path = "/v1/admin/groups/{id}/requirement",
    tag = "admin",
    operation_id = "setGroupRequirement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    request_body = SetGroupRequirementRequest,
    responses(
        (status = 200, description = "The group, and how many members the requirement added.", body = SetGroupRequirementResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a deleted group.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`company_group` or `group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `userIds` missing, given for everyone, empty, over 500, or naming someone who can't be on the list, each named.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<SetGroupRequirementRequest>,
) -> Result<Json<SetGroupRequirementResponse>, ApiError> {
    groups_admin::may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let (_, hidden) = groups_admin::peek(&mut tx, &auth, id).await?;
    if hidden {
        // A group they can't see (for owners and admins, a deleted one), refused before the
        // lock, as everywhere.
        return Err(ApiError::NotFound);
    }
    let (org_role, group) = groups_admin::lock_group(&mut tx, &auth, id).await?;
    policy::require_group(&group.facts(), &group.actor(org_role)?)?;
    let after = wanted(&request)?;
    check_people(
        &mut tx,
        group.id,
        request.user_ids.as_deref().unwrap_or_default(),
    )
    .await?;
    // From here on, anyone becoming active waits, and anyone who did is seen.
    lock(&mut tx, true).await?;
    let before = current(&mut tx, group.id).await?;
    let changes = before.as_ref() != Some(&after);
    if changes {
        groups_admin::rate_limit(&state, &auth)?;
        write(&mut tx, group.id, &after, auth.user.id).await?;
    }
    let added = add_covered(&mut tx, group.id, auth.user.id, auth.meta.ip).await?;
    let added = i64::try_from(added.len()).unwrap_or(i64::MAX);
    if changes || added > 0 {
        if !changes {
            groups_admin::rate_limit(&state, &auth)?;
        }
        let in_scope = if after.0 == RequiredScope::Everyone {
            covered(&mut tx, group.id).await?
        } else {
            0
        };
        let (action, details) = entry(before.as_ref(), &after, in_scope, added);
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action,
                target_id: Some(group.id),
                details,
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let shown = groups_admin::load(&mut tx, group.id, auth.user.id, org_role).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(SetGroupRequirementResponse {
        group: shown,
        added,
    }))
}

/// Stop requiring a group
///
/// The group is no longer required. Everyone stays in it, and can leave if they want. Not for a
/// deleted group, whose requirement waits for it to be restored. Stopping the requirement of a group that isn't
/// required changes nothing.
#[utoipa::path(
    delete,
    path = "/v1/admin/groups/{id}/requirement",
    tag = "admin",
    operation_id = "stopRequiringGroup",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "The group, as the caller sees it.", body = AdminGroup),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or a deleted group.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn stop(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<AdminGroup>, ApiError> {
    groups_admin::may_oversee(&auth)?;
    let id = groups::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let (seen, _) = groups_admin::peek(&mut tx, &auth, id).await?;
    // A deleted group, refused before the lock.
    policy::stop_requiring(&seen.facts(), &seen.actor(auth.user.org_role)?)?;
    let (org_role, group) = groups_admin::lock_group(&mut tx, &auth, id).await?;
    policy::stop_requiring(&group.facts(), &group.actor(org_role)?)?;
    if let Some((from, _)) = current(&mut tx, group.id).await? {
        groups_admin::rate_limit(&state, &auth)?;
        sqlx::query("delete from group_requirements where group_id = $1")
            .bind(group.id)
            .execute(&mut *tx)
            .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::GroupRequiredCleared,
                target_id: Some(group.id),
                details: json!({"from": from.as_str()}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let shown = groups_admin::load(&mut tx, group.id, auth.user.id, org_role).await?;
    tx.commit().await?;
    Ok(Json(shown))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(value: Value) -> SetGroupRequirementRequest {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn everyone_takes_no_people_and_a_list_takes_one_to_500() {
        let a = Uuid::now_v7();
        let b = Uuid::now_v7();
        let unique = |n: usize| -> Vec<Uuid> { (0..n).map(|_| Uuid::now_v7()).collect() };
        assert_eq!(
            wanted(&request(json!({"scope": "everyone"}))).unwrap(),
            (RequiredScope::Everyone, BTreeSet::new())
        );
        assert_eq!(
            wanted(&request(json!({"scope": "people", "userIds": [a, b, a]}))).unwrap(),
            (RequiredScope::People, BTreeSet::from([a, b]))
        );
        for bad in [
            json!({"scope": "everyone", "userIds": [a]}),
            json!({"scope": "people"}),
            json!({"scope": "people", "userIds": []}),
            json!({"scope": "people", "userIds": unique(MAX_PEOPLE + 1)}),
        ] {
            assert!(wanted(&request(bad.clone())).is_err(), "{bad}");
        }
        // Repeats count once: 500 people, some of them named twice, are fine.
        let mut ids = unique(MAX_PEOPLE);
        ids.extend_from_within(..20);
        let (_, people) = wanted(&request(json!({"scope": "people", "userIds": ids}))).unwrap();
        assert_eq!(people.len(), MAX_PEOPLE);
        assert!(
            wanted(&request(
                json!({"scope": "people", "userIds": vec![a; 501]})
            ))
            .is_ok()
        );
        // `null` isn't a way of leaving the people out, and unknown fields are refused.
        for bad in [
            json!({"scope": "everyone", "userIds": null}),
            json!({"scope": "people", "userIds": [a], "extra": true}),
            json!({"scope": "somebody"}),
        ] {
            assert!(
                serde_json::from_value::<SetGroupRequirementRequest>(bad.clone()).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn entries_name_the_list_and_what_changed_on_it() {
        let [a, b, c] = [Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7()];
        let everyone = (RequiredScope::Everyone, BTreeSet::new());
        let ab = (RequiredScope::People, BTreeSet::from([a, b]));
        let bc = (RequiredScope::People, BTreeSet::from([b, c]));

        let (action, details) = entry(None, &everyone, 40, 3);
        assert_eq!(action, Action::GroupRequiredSet);
        assert_eq!(
            details,
            json!({"scope": "everyone", "inScope": 40, "added": 3})
        );

        let (action, details) = entry(None, &ab, 0, 2);
        assert_eq!(action, Action::GroupRequiredSet);
        let mut listed = vec![a, b];
        listed.sort();
        assert_eq!(
            details,
            json!({"scope": "people", "userIds": listed, "added": 2})
        );

        let (action, details) = entry(Some(&ab), &bc, 0, 1);
        assert_eq!(action, Action::GroupRequiredChanged);
        assert_eq!(
            details,
            json!({
                "from": "people", "scope": "people", "added": 1,
                "listAdded": [c], "listRemoved": [a],
            })
        );

        let (action, details) = entry(Some(&everyone), &bc, 0, 0);
        assert_eq!(action, Action::GroupRequiredChanged);
        let mut listed = vec![b, c];
        listed.sort();
        assert_eq!(
            details,
            json!({"from": "everyone", "scope": "people", "userIds": listed, "added": 0})
        );

        let (_, details) = entry(Some(&bc), &everyone, 40, 38);
        assert_eq!(
            details,
            json!({"from": "people", "scope": "everyone", "inScope": 40, "added": 38})
        );
    }
}
