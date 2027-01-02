//! Reading the audit log (`GET /admin/audit`), for owners and admins: newest first, a page at a
//! time, filtered by action, by who acted, by what it was about and by time.
//!
//! - **Not audited.** Reading the log changes nothing, so it writes no entry.
//! - **Labels.** Each entry names its target where that's one join away: a group's name, a
//!   person's name, an invite's email address, an announcement's title.
//! - **Secret groups.** The log's readers are owners and admins, who see every group, secret
//!   ones included (`policy::reads_every_group`, Peacock): secret groups' entries are labelled
//!   and keep all their details, as every group's do. An entry about a group that's gone is
//!   hidden (no label, and only [`kept_for_hidden_group`]'s facts), since nobody can tell any more
//!   whether it was secret; so would be a secret group's for a reader who didn't see every group
//!   (`policy::hidden_by_privacy`), should one ever read the log.
//! - **Deleted groups** (Fomalhaut part 2) keep their entries and, for readers their privacy
//!   lets see them, their name: the entry says the group is deleted (`targetDeleted`), so the
//!   name isn't taken for a group anyone can open. Privacy alone decides what's hidden here
//!   (`policy::sql_privacy_shows_group!`), as in the console.
//! - **Planned for the values asked for.** The query holds only the filters asked for, and runs
//!   as an unnamed statement, so Postgres plans each request with its actual values and picks the
//!   index that fits (migration 0014). A cached generic plan can't know that `group.archived` is
//!   rare: on 600,000 entries it read the whole log by time (155 ms) where the action index takes
//!   a fraction of a millisecond.

use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::postgres::PgArguments;
use sqlx::{Arguments, Postgres, QueryBuilder};
use time::OffsetDateTime;
use utoipa::openapi::RefOr;
use utoipa::openapi::schema::{AdditionalProperties, ObjectBuilder, Schema, Type};
use utoipa::{IntoParams, PartialSchema, ToSchema};
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiQuery, FieldError, Problem};
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy::{self, sql_privacy_shows_group};
use crate::users::UserSummary;

/// Default page size.
const DEFAULT_LIMIT: i64 = 50;
/// Largest page.
const MAX_LIMIT: i64 = 100;
/// Most actions and prefixes one `action` filter may name.
const MAX_ACTIONS: usize = 50;
/// Longest `action` filter, in characters.
const MAX_ACTION_TEXT: usize = 2000;
/// `actor` for what Beacon did by itself, with nobody acting.
const SYSTEM: &str = "system";

/// Audit log query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query, rename_all = "camelCase")]
pub struct AuditQuery {
    /// Only these actions: a comma-separated list of up to 50 action names (`post.removed`) and
    /// prefixes (`group.`, every group action).
    #[param(example = "group.,post.removed")]
    pub action: Option<String>,
    /// Only what this person did (their ID), or `system` for what Beacon did by itself.
    #[param(example = "system")]
    pub actor: Option<String>,
    /// Only entries about this kind of thing.
    #[param(value_type = Option<audit::TargetType>)]
    pub target_type: Option<String>,
    /// Only entries about this thing. Give `targetType` with it.
    #[param(value_type = Option<Uuid>)]
    pub target_id: Option<String>,
    /// Only entries from this moment on (RFC 3339, inclusive).
    #[param(value_type = Option<OffsetDateTime>, example = "2027-01-01T00:00:00Z")]
    pub from: Option<String>,
    /// Only entries before this moment (RFC 3339, exclusive), which is after `from`.
    #[param(value_type = Option<OffsetDateTime>, example = "2027-02-01T00:00:00Z")]
    pub to: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 100 (default 50).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 100)]
    pub limit: Option<String>,
}

/// Who acted, as a filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActorFilter {
    Person(Uuid),
    System,
}

/// The filters, checked.
#[derive(Debug, Default)]
struct Filters {
    /// Action names, prefixes spelled out.
    actions: Option<Vec<&'static str>>,
    actor: Option<ActorFilter>,
    target_type: Option<&'static str>,
    target_id: Option<Uuid>,
    from: Option<OffsetDateTime>,
    to: Option<OffsetDateTime>,
}

/// Where a page of the log ends: its last entry's time and ID.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AuditCursor {
    #[serde(rename = "t", with = "page::moment")]
    created_at: OffsetDateTime,
    #[serde(rename = "a")]
    id: Uuid,
}

impl Cursor for AuditCursor {}

/// A parameter's value, trimmed: `None` when it's absent or blank.
fn given(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

/// The `action` filter's names, with prefixes spelled out. Each item is an action's name, or a
/// prefix ending in `.` (`group.`) that starts at least one action's name.
fn parse_actions(text: &str) -> Result<Vec<&'static str>, String> {
    if text.chars().count() > MAX_ACTION_TEXT {
        return Err("Use at most 2,000 characters.".to_owned());
    }
    let items: Vec<&str> = text.split(',').map(str::trim).collect();
    if items.len() > MAX_ACTIONS {
        return Err(format!("Give at most {MAX_ACTIONS} actions."));
    }
    let mut names = Vec::new();
    for item in items {
        let matches: Vec<&'static str> = match item.strip_suffix('.') {
            Some(kind) if !kind.is_empty() && !kind.contains('.') => Action::ALL
                .into_iter()
                .map(Action::as_str)
                .filter(|name| name.starts_with(item))
                .collect(),
            _ => Action::parse(item)
                .map(Action::as_str)
                .into_iter()
                .collect(),
        };
        if matches.is_empty() {
            return Err(if item.is_empty() {
                "Separate actions with single commas.".to_owned()
            } else {
                format!(
                    "{item:?} isn't an action. Give names such as post.removed, or prefixes such \
                     as group."
                )
            });
        }
        for name in matches {
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    Ok(names)
}

fn parse_time(text: &str) -> Result<OffsetDateTime, String> {
    page::parse_moment(text)
        .ok_or_else(|| "Give a date and time such as 2027-01-01T09:00:00Z.".to_owned())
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

impl AuditQuery {
    /// The filters, page size and cursor, or every problem with them at once.
    fn check(&self) -> Result<(Filters, i64, Option<AuditCursor>), ApiError> {
        let mut errors = Vec::new();
        let mut filters = Filters::default();
        let mut field = |name: &str, result: Result<(), String>| {
            if let Err(message) = result {
                errors.push(FieldError::new(name, message));
            }
        };

        if let Some(text) = given(self.action.as_deref()) {
            field(
                "action",
                parse_actions(text).map(|names| filters.actions = Some(names)),
            );
        }
        if let Some(text) = given(self.actor.as_deref()) {
            let actor = if text == SYSTEM {
                Some(ActorFilter::System)
            } else {
                Uuid::try_parse(text).ok().map(ActorFilter::Person)
            };
            field(
                "actor",
                actor
                    .map(|actor| filters.actor = Some(actor))
                    .ok_or_else(|| {
                        "Give a person's ID, or system for what Beacon did by itself.".to_owned()
                    }),
            );
        }
        let target_types = audit::target_types();
        let target_type_given = given(self.target_type.as_deref());
        if let Some(text) = target_type_given {
            field(
                "targetType",
                target_types
                    .iter()
                    .copied()
                    .find(|kind| *kind == text)
                    .map(|kind| filters.target_type = Some(kind))
                    .ok_or_else(|| format!("Choose one of {}.", target_types.join(", "))),
            );
        }
        if let Some(text) = given(self.target_id.as_deref()) {
            field(
                "targetId",
                match Uuid::try_parse(text) {
                    Err(_) => Err("Give the ID of what the entries are about.".to_owned()),
                    Ok(_) if target_type_given.is_none() => {
                        Err("Give targetType with targetId.".to_owned())
                    }
                    Ok(id) => {
                        filters.target_id = Some(id);
                        Ok(())
                    }
                },
            );
        }
        if let Some(text) = given(self.from.as_deref()) {
            field(
                "from",
                parse_time(text).map(|from| filters.from = Some(from)),
            );
        }
        if let Some(text) = given(self.to.as_deref()) {
            field(
                "to",
                parse_time(text).and_then(|to| match filters.from {
                    Some(from) if to <= from => Err("Give a moment after from.".to_owned()),
                    _ => {
                        filters.to = Some(to);
                        Ok(())
                    }
                }),
            );
        }

        let limit = collect(
            &mut errors,
            page::limit(self.limit.as_deref(), DEFAULT_LIMIT, MAX_LIMIT),
        )?;
        let cursor = collect(&mut errors, AuditCursor::decode(self.cursor.as_deref()))?;
        match (limit, cursor) {
            (Some(limit), Some(cursor)) if errors.is_empty() => Ok((filters, limit, cursor)),
            _ => Err(ApiError::Validation(errors)),
        }
    }
}

/// `AuditDetails` in the API contract: an object whose fields differ by action.
pub struct Details;

impl PartialSchema for Details {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Object)
            .additional_properties(Some(AdditionalProperties::FreeForm(true)))
            .description(Some(
                "Facts about a change, as recorded, which differ by action: for example the \
                 person added and their role. Never secrets, and never the values of profile \
                 fields. Show them as text.",
            ))
            .into()
    }
}

impl ToSchema for Details {
    fn name() -> std::borrow::Cow<'static, str> {
        std::borrow::Cow::Borrowed("AuditDetails")
    }
}

/// One entry of the audit log.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// Who did it; `null` for what Beacon did by itself, such as a migration.
    #[schema(required = true)]
    pub actor: Option<UserSummary>,
    #[schema(value_type = audit::Action)]
    pub action: String,
    #[schema(value_type = audit::TargetType)]
    pub target_type: String,
    /// What it was about; `null` for the organisation itself.
    #[schema(required = true)]
    pub target_id: Option<Uuid>,
    /// A name for what it was about, where there's one: a group's (secret ones included), a
    /// person's, an invite's email address or an announcement's title.
    /// `null` for everything else, and once the target is gone.
    #[schema(required = true, example = "Engineering")]
    pub target_label: Option<String>,
    /// The group it was about has been deleted (it can be restored from Admin › Groups): its
    /// label, if any, is a name nobody can open now. `false` for everything else.
    pub target_deleted: bool,
    /// Where the request came from, when known.
    #[schema(required = true, example = "203.0.113.10")]
    pub ip: Option<String>,
    #[schema(value_type = Details)]
    pub details: Value,
}

/// A page of the audit log.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuditPage {
    /// Newest first.
    pub items: Vec<AuditEntry>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct EntryRow {
    id: Uuid,
    created_at: OffsetDateTime,
    action: String,
    target_type: String,
    target_id: Option<Uuid>,
    details: Value,
    ip: Option<String>,
    actor_id: Option<Uuid>,
    actor_display_name: Option<String>,
    actor_job_title: Option<String>,
    actor_department: Option<String>,
    actor_photo: Option<PersonPhoto>,
    target_label: Option<String>,
    /// A group that's gone, or a secret group the caller isn't in (never, for readers who see
    /// every group).
    target_hidden: bool,
    target_deleted: bool,
}

/// The details a hidden group's entry keeps (a group that's gone, or a secret group for a reader
/// who doesn't see every group): who and which roles, what kind of group, which settings
/// changed, but never a name or anything else written in it. An allowlist, so a fact added to an
/// action later stays hidden until it's listed here.
fn kept_for_hidden_group(action: Action) -> &'static [&'static str] {
    match action {
        Action::GroupCreated => &["privacy", "posting", "isCompany", "migration"],
        Action::GroupUpdated => &["fields"],
        Action::GroupArchived | Action::GroupUnarchived => &[],
        // `via: "requirement"`: added by a requirement when they became active.
        Action::GroupMemberAdded => &["userId", "role", "via"],
        Action::GroupMemberRemoved => &["userId", "role"],
        // `via: "requirement"`: a requirement added them (Peacock).
        Action::GroupJoinedAsOrgAdmin => &["orgRole", "role", "requestId", "privacy", "via"],
        Action::GroupRoleChanged => &["userId", "from", "to"],
        Action::GroupReadAsOrgAdmin => &["orgRole", "privacy"],
        Action::GroupRequestApproved | Action::GroupRequestDeclined => &["requestId", "userId"],
        Action::GroupAdminAppointed => &["userId", "from", "automatic"],
        // Their only detail is the name.
        Action::GroupDeleted | Action::GroupRestored => &[],
        // Who it's required for, as membership changes show who; never the counts, which would
        // say roughly how many members the group has.
        Action::GroupRequiredSet => &["scope", "userIds"],
        Action::GroupRequiredChanged => &["from", "scope", "userIds", "listAdded", "listRemoved"],
        Action::GroupRequiredCleared => &["from"],
        // Not about a group, so never hidden.
        Action::SetupCompleted
        | Action::InviteCreated
        | Action::InviteRevoked
        | Action::InviteAccepted
        | Action::SessionRevoked
        | Action::UserUpdated
        | Action::UserRoleChanged
        | Action::UserDeactivated
        | Action::UserReactivated
        | Action::UserPhotoRemoved
        | Action::UserPasswordChanged
        | Action::UserPasswordResetLinkCreated
        | Action::UserPasswordResetLinkRevoked
        | Action::UserPasswordReset
        | Action::PostRemoved
        | Action::PostPinned
        | Action::PostUnpinned
        | Action::CommentRemoved
        | Action::PollClosed
        | Action::SampleDataAdded
        | Action::SampleDataRemoved
        | Action::AnnouncementPublished
        | Action::AnnouncementEnded
        | Action::AnnouncementUnpublished
        | Action::ModerationRemoved
        | Action::ModerationDismissed
        | Action::ModerationMessageViewed
        | Action::PeopleImported
        | Action::InstanceUpdated => &[],
    }
}

impl From<EntryRow> for AuditEntry {
    fn from(row: EntryRow) -> Self {
        let mut details = row.details;
        if row.target_hidden {
            let kept = Action::parse(&row.action).map_or(&[][..], kept_for_hidden_group);
            details = match details {
                Value::Object(mut fields) => {
                    fields.retain(|key, _| kept.contains(&key.as_str()));
                    Value::Object(fields)
                }
                _ => Value::Object(Default::default()),
            };
        }
        Self {
            id: row.id,
            created_at: row.created_at,
            actor: row.actor_id.map(|id| UserSummary {
                id,
                display_name: row.actor_display_name.unwrap_or_default(),
                job_title: row.actor_job_title,
                department: row.actor_department,
                photo: row.actor_photo,
            }),
            action: row.action,
            target_type: row.target_type,
            target_id: row.target_id,
            target_label: row.target_label,
            target_deleted: row.target_deleted,
            ip: row.ip,
            details,
        }
    }
}

/// The columns of an entry, and the joins that label it, for `viewer` (`$1`), who reads every
/// group when `$2` (always, for the log's readers).
const SELECT_ENTRIES: &str = concat!(
    "select a.id, a.created_at, a.action, a.target_type, a.target_id, a.details, \
            host(a.ip) as ip, au.id as actor_id, au.display_name as actor_display_name, \
            au.job_title as actor_job_title, au.department as actor_department, au.photo_media_id as actor_photo, \
            case a.target_type \
                when 'group' then case when ",
    sql_privacy_shows_group!("$2"),
    " then g.name end \
                when 'user' then tu.display_name \
                when 'invite' then ti.email::text \
                when 'announcement' then an.title \
            end as target_label, \
            coalesce(not ",
    sql_privacy_shows_group!("$2"),
    ", a.target_type = 'group') as target_hidden, \
            g.deleted_at is not null as target_deleted \
     from audit_log a \
     left join users au on au.id = a.actor_user_id \
     left join groups g on a.target_type = 'group' and g.id = a.target_id \
     left join group_members vm on vm.group_id = g.id and vm.user_id = $1"
);

const SELECT_LABELS: &str = " left join users tu on a.target_type = 'user' and tu.id = a.target_id \
     left join invites ti on a.target_type = 'invite' and ti.id = a.target_id \
     left join announcements an on a.target_type = 'announcement' and an.id = a.target_id \
     where true";

/// Audit log
///
/// Who changed what the organisation answers for, newest first, paginated with `cursor` and
/// `limit`, and filtered by action, actor, target and time. For owners and admins. Reading the
/// log isn't itself audited.
#[utoipa::path(
    get,
    path = "/v1/admin/audit",
    tag = "admin",
    operation_id = "listAuditLog",
    security(("session" = []), ("bearer" = [])),
    params(AuditQuery),
    responses(
        (status = 200, description = "A page of the audit log.", body = AuditPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad filter, `limit` or `cursor`; every one is named.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<AuditQuery>,
) -> Result<Json<AuditPage>, ApiError> {
    if !policy::can_read_audit_log(auth.user.org_role) {
        return Err(ApiError::Forbidden(
            "Only owners and admins can read the audit log.",
        ));
    }
    let (filters, limit, cursor) = query.check()?;

    // The viewer and whether they read every group are `$1` and `$2`; the filters follow.
    let mut viewer = PgArguments::default();
    viewer
        .add(auth.user.id)
        .map_err(|error| anyhow::anyhow!(error))?;
    viewer
        .add(policy::reads_every_group(auth.user.org_role))
        .map_err(|error| anyhow::anyhow!(error))?;
    let mut sql = QueryBuilder::<Postgres>::with_arguments(SELECT_ENTRIES, viewer);
    sql.push(SELECT_LABELS);
    if let Some(actions) = filters.actions {
        sql.push(" and a.action = any(")
            .push_bind(actions)
            .push(")");
    }
    match filters.actor {
        Some(ActorFilter::Person(id)) => {
            sql.push(" and a.actor_user_id = ").push_bind(id);
        }
        Some(ActorFilter::System) => {
            sql.push(" and a.actor_user_id is null");
        }
        None => {}
    }
    if let Some(kind) = filters.target_type {
        sql.push(" and a.target_type = ").push_bind(kind);
    }
    if let Some(id) = filters.target_id {
        sql.push(" and a.target_id = ").push_bind(id);
    }
    if let Some(from) = filters.from {
        sql.push(" and a.created_at >= ").push_bind(from);
    }
    if let Some(to) = filters.to {
        sql.push(" and a.created_at < ").push_bind(to);
    }
    if let Some(cursor) = cursor {
        sql.push(" and (a.created_at, a.id) < (")
            .push_bind(cursor.created_at)
            .push(", ")
            .push_bind(cursor.id)
            .push(")");
    }
    sql.push(" order by a.created_at desc, a.id desc limit ")
        .push_bind(limit + 1);
    // Not prepared and cached: see the module's notes on planning.
    let rows: Vec<EntryRow> = sql
        .build_query_as()
        .persistent(false)
        .fetch_all(&auth.db)
        .await?;

    let (rows, next_cursor) = page::split(rows, limit, |row| AuditCursor {
        created_at: row.created_at,
        id: row.id,
    });
    Ok(Json(AuditPage {
        items: rows.into_iter().map(AuditEntry::from).collect(),
        next_cursor,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixes_spell_out_every_action_they_start() {
        assert_eq!(
            parse_actions("post.").unwrap(),
            ["post.removed", "post.pinned", "post.unpinned"]
        );
        assert_eq!(
            parse_actions(" sample_data. , post.removed,post.removed ").unwrap(),
            ["sample_data.added", "sample_data.removed", "post.removed"]
        );
        for bad in [
            "",
            "post",
            "posts.",
            ".",
            "post..",
            "group.member",
            "a,,b",
            "post.removed,",
        ] {
            assert!(parse_actions(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn filters_are_checked_together() {
        let query = |action: &str, target_type: &str, target_id: &str| AuditQuery {
            action: Some(action.to_owned()),
            actor: None,
            target_type: Some(target_type.to_owned()),
            target_id: Some(target_id.to_owned()),
            from: None,
            to: None,
            cursor: None,
            limit: None,
        };
        let id = Uuid::now_v7();

        let (filters, limit, cursor) = query("group.archived", "group", &id.to_string())
            .check()
            .unwrap();
        assert_eq!(filters.actions, Some(vec!["group.archived"]));
        assert_eq!(filters.target_type, Some("group"));
        assert_eq!(filters.target_id, Some(id));
        assert_eq!((limit, cursor.is_none()), (DEFAULT_LIMIT, true));

        // A bad target type is reported once: not again as targetId's missing partner.
        let Err(ApiError::Validation(errors)) = query("nope", "nope", &id.to_string()).check()
        else {
            panic!("accepted");
        };
        let fields: Vec<&str> = errors.iter().map(|error| error.field.as_str()).collect();
        assert_eq!(fields, ["action", "targetType"]);
    }
}
