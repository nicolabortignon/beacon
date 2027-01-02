//! The audit log: an append-only record of who did what. Entries are written in the same
//! transaction as the change they describe, so no audited change happens without its entry.
//! There is deliberately no way to update or delete entries.

use std::borrow::Cow;
use std::net::IpAddr;

use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use utoipa::openapi::RefOr;
use utoipa::openapi::schema::{ObjectBuilder, Schema, Type};
use utoipa::{PartialSchema, ToSchema};
use uuid::Uuid;

/// What happened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// First-run setup created the organisation and its owner.
    SetupCompleted,
    InviteCreated,
    InviteRevoked,
    InviteAccepted,
    /// A person signed out one of their other devices.
    SessionRevoked,
    /// A person changed their profile (the details list the changed fields, not their values).
    UserUpdated,
    /// An owner or admin changed someone's organisation role (from, to).
    UserRoleChanged,
    /// An owner or admin deactivated someone (with how many sessions, invites and reset links
    /// ended).
    UserDeactivated,
    /// An owner or admin reactivated someone.
    UserReactivated,
    /// An owner or admin removed someone's profile photo, for moderation (with where it came
    /// from, `upload` or `entra`): until the person uploads one of their own, Entra's photo isn't
    /// brought back.
    UserPhotoRemoved,
    /// A person changed their own password (with how many of their other sessions ended).
    UserPasswordChanged,
    /// An owner or admin created a password reset link for someone. Names the person only: the
    /// link is never recorded.
    UserPasswordResetLinkCreated,
    /// An owner or admin revoked the pending password reset link for someone, before it was used.
    UserPasswordResetLinkRevoked,
    /// A person set a new password with a reset link (with who issued it and how many sessions
    /// ended).
    UserPasswordReset,
    GroupCreated,
    /// A group's settings changed (the details list the changed fields).
    GroupUpdated,
    GroupArchived,
    GroupUnarchived,
    /// An admin or moderator added someone (joining by oneself isn't logged), or Beacon added
    /// someone who became active to a group required for them (`via: "requirement"`).
    GroupMemberAdded,
    /// An organisation owner or admin joined a closed or secret group without asking, the one
    /// way of joining by oneself that is logged (with their organisation role, the group's
    /// privacy, and the pending request it closed, if any: secret groups take none); or a
    /// requirement added them to a secret group (`via: "requirement"`, Peacock), which is logged
    /// the same way, with them as the actor.
    GroupJoinedAsOrgAdmin,
    /// An organisation owner or admin who isn't a member opened a secret group: its page, its
    /// feed, or a post or comment thread in it (Peacock: the owner's "Seen by and audit log"),
    /// with their organisation role and the group's privacy. At most one an hour per person and
    /// group ([`READ_AUDIT_WINDOW_SECONDS`]). Closed groups' reads, and members', aren't logged.
    GroupReadAsOrgAdmin,
    /// An admin or moderator removed someone (leaving isn't logged).
    GroupMemberRemoved,
    GroupRoleChanged,
    GroupRequestApproved,
    GroupRequestDeclined,
    /// An organisation owner or admin appointed a group admin from the admin console: a member
    /// they named, or the member there longest (`automatic`), in a group nobody ran.
    GroupAdminAppointed,
    /// An organisation owner or admin deleted a group from the admin console (with its name): it's
    /// hidden from everyone until it's restored.
    GroupDeleted,
    /// An organisation owner or admin restored a deleted group (with its name).
    GroupRestored,
    /// An organisation owner or admin made a group required (Gacrux): for everyone, or for a list
    /// of people, with how many members that added.
    GroupRequiredSet,
    /// An organisation owner or admin changed who a group is required for, with who was put on
    /// or taken off its list and how many members that added.
    GroupRequiredChanged,
    /// An organisation owner or admin stopped requiring a group.
    GroupRequiredCleared,
    /// Someone other than its author deleted a post.
    PostRemoved,
    PostPinned,
    PostUnpinned,
    /// Someone other than its author deleted a comment.
    CommentRemoved,
    /// Someone other than the post's author closed its poll.
    PollClosed,
    /// An owner added sample data (written when it's all there, with what was added).
    SampleDataAdded,
    /// An owner removed sample data (with what was removed).
    SampleDataRemoved,
    /// An organisation owner or admin published one of their posts as an announcement.
    AnnouncementPublished,
    /// An announcement was ended, unpinning it for everyone (with its report as it ended).
    AnnouncementEnded,
    /// An announcement was un-published, taken back (with its report at that moment).
    AnnouncementUnpublished,
    /// A moderator removed reported content, resolving its case (with what it was, where, who
    /// wrote it, how many reports and the moderator's note).
    ModerationRemoved,
    /// A moderator dismissed a case's reports: no action (with the same facts).
    ModerationDismissed,
    /// An organisation owner or admin opened a reported chat message's case, the one message of
    /// the conversation they see (with the message and its author). Every opening is logged.
    ModerationMessageViewed,
    /// An owner or admin imported people from a file (with how many were created, updated and
    /// left unchanged, and how many invite links were sent).
    PeopleImported,
    /// An owner or admin changed how the organisation appears: its name or its logo (the
    /// details name the field, with what it was and what it became; a logo by its media ID).
    InstanceUpdated,
}

impl Action {
    /// Every action, in the order above. [`record`] checks, in debug builds, that an action it
    /// writes is listed here, so the audit log's filters and clients know all of them.
    pub const ALL: [Self; 46] = [
        Self::SetupCompleted,
        Self::InviteCreated,
        Self::InviteRevoked,
        Self::InviteAccepted,
        Self::SessionRevoked,
        Self::UserUpdated,
        Self::UserRoleChanged,
        Self::UserDeactivated,
        Self::UserReactivated,
        Self::UserPhotoRemoved,
        Self::UserPasswordChanged,
        Self::UserPasswordResetLinkCreated,
        Self::UserPasswordResetLinkRevoked,
        Self::UserPasswordReset,
        Self::GroupCreated,
        Self::GroupUpdated,
        Self::GroupArchived,
        Self::GroupUnarchived,
        Self::GroupMemberAdded,
        Self::GroupJoinedAsOrgAdmin,
        Self::GroupReadAsOrgAdmin,
        Self::GroupMemberRemoved,
        Self::GroupRoleChanged,
        Self::GroupRequestApproved,
        Self::GroupRequestDeclined,
        Self::GroupAdminAppointed,
        Self::GroupDeleted,
        Self::GroupRestored,
        Self::GroupRequiredSet,
        Self::GroupRequiredChanged,
        Self::GroupRequiredCleared,
        Self::PostRemoved,
        Self::PostPinned,
        Self::PostUnpinned,
        Self::CommentRemoved,
        Self::PollClosed,
        Self::SampleDataAdded,
        Self::SampleDataRemoved,
        Self::AnnouncementPublished,
        Self::AnnouncementEnded,
        Self::AnnouncementUnpublished,
        Self::ModerationRemoved,
        Self::ModerationDismissed,
        Self::ModerationMessageViewed,
        Self::PeopleImported,
        Self::InstanceUpdated,
    ];

    /// The action named `name` (`group.member_added`), if there is one.
    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|action| action.as_str() == name)
    }

    /// What the action's entries are about, their `target_type`: `instance` (the organisation
    /// itself, for setup, sample data, imports and its name and logo), `invite`, `session`, `user`, `group`, `post`,
    /// `comment`, `announcement` or `moderation_case`.
    pub fn target_type(self) -> &'static str {
        match self {
            Self::SetupCompleted
            | Self::SampleDataAdded
            | Self::SampleDataRemoved
            | Self::PeopleImported
            | Self::InstanceUpdated => "instance",
            Self::InviteCreated | Self::InviteRevoked | Self::InviteAccepted => "invite",
            Self::SessionRevoked => "session",
            Self::UserUpdated
            | Self::UserRoleChanged
            | Self::UserDeactivated
            | Self::UserReactivated
            | Self::UserPhotoRemoved
            | Self::UserPasswordChanged
            | Self::UserPasswordResetLinkCreated
            | Self::UserPasswordResetLinkRevoked
            | Self::UserPasswordReset => "user",
            Self::GroupCreated
            | Self::GroupUpdated
            | Self::GroupArchived
            | Self::GroupUnarchived
            | Self::GroupMemberAdded
            | Self::GroupJoinedAsOrgAdmin
            | Self::GroupReadAsOrgAdmin
            | Self::GroupMemberRemoved
            | Self::GroupRoleChanged
            | Self::GroupRequestApproved
            | Self::GroupRequestDeclined
            | Self::GroupAdminAppointed
            | Self::GroupDeleted
            | Self::GroupRestored
            | Self::GroupRequiredSet
            | Self::GroupRequiredChanged
            | Self::GroupRequiredCleared => "group",
            Self::PostRemoved | Self::PostPinned | Self::PostUnpinned | Self::PollClosed => "post",
            Self::CommentRemoved => "comment",
            Self::AnnouncementPublished
            | Self::AnnouncementEnded
            | Self::AnnouncementUnpublished => "announcement",
            Self::ModerationRemoved | Self::ModerationDismissed | Self::ModerationMessageViewed => {
                "moderation_case"
            }
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::SetupCompleted => "setup.completed",
            Self::InviteCreated => "invite.created",
            Self::InviteRevoked => "invite.revoked",
            Self::InviteAccepted => "invite.accepted",
            Self::SessionRevoked => "session.revoked",
            Self::UserUpdated => "user.updated",
            Self::UserRoleChanged => "user.role_changed",
            Self::UserDeactivated => "user.deactivated",
            Self::UserReactivated => "user.reactivated",
            Self::UserPhotoRemoved => "user.photo_removed",
            Self::UserPasswordChanged => "user.password_changed",
            Self::UserPasswordResetLinkCreated => "user.password_reset_link_created",
            Self::UserPasswordResetLinkRevoked => "user.password_reset_link_revoked",
            Self::UserPasswordReset => "user.password_reset",
            Self::GroupCreated => "group.created",
            Self::GroupUpdated => "group.updated",
            Self::GroupArchived => "group.archived",
            Self::GroupUnarchived => "group.unarchived",
            Self::GroupMemberAdded => "group.member_added",
            Self::GroupJoinedAsOrgAdmin => "group.joined_as_org_admin",
            Self::GroupReadAsOrgAdmin => "group.read_as_org_admin",
            Self::GroupMemberRemoved => "group.member_removed",
            Self::GroupRoleChanged => "group.role_changed",
            Self::GroupRequestApproved => "group.request_approved",
            Self::GroupRequestDeclined => "group.request_declined",
            Self::GroupAdminAppointed => "group.admin_appointed",
            Self::GroupDeleted => "group.deleted",
            Self::GroupRestored => "group.restored",
            Self::GroupRequiredSet => "group.required_set",
            Self::GroupRequiredChanged => "group.required_changed",
            Self::GroupRequiredCleared => "group.required_cleared",
            Self::PostRemoved => "post.removed",
            Self::PostPinned => "post.pinned",
            Self::PostUnpinned => "post.unpinned",
            Self::CommentRemoved => "comment.removed",
            Self::PollClosed => "poll.closed",
            Self::SampleDataAdded => "sample_data.added",
            Self::SampleDataRemoved => "sample_data.removed",
            Self::AnnouncementPublished => "announcement.published",
            Self::AnnouncementEnded => "announcement.ended",
            Self::AnnouncementUnpublished => "announcement.unpublished",
            Self::ModerationRemoved => "moderation.removed",
            Self::ModerationDismissed => "moderation.dismissed",
            Self::ModerationMessageViewed => "moderation.message_viewed",
            Self::PeopleImported => "people.imported",
            Self::InstanceUpdated => "instance.updated",
        }
    }
}

/// Every kind of thing entries are about, in the order their actions are listed.
pub fn target_types() -> Vec<&'static str> {
    let mut types = Vec::new();
    for action in Action::ALL {
        if !types.contains(&action.target_type()) {
            types.push(action.target_type());
        }
    }
    types
}

/// `AuditAction` in the API contract: every action's name.
impl PartialSchema for Action {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .enum_values(Some(Action::ALL.map(Action::as_str)))
            .description(Some(
                "What happened. The first part names the kind of thing acted on (`group.`, \
                 `post.` and so on), which filters can ask for as a prefix.",
            ))
            .into()
    }
}

impl ToSchema for Action {
    fn name() -> Cow<'static, str> {
        Cow::Borrowed("AuditAction")
    }
}

/// `AuditTargetType` in the API contract: every kind of thing entries are about.
pub struct TargetType;

impl PartialSchema for TargetType {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .enum_values(Some(target_types()))
            .description(Some(
                "The kind of thing an entry is about. `instance` is the organisation itself \
                 (setup and sample data); `moderation_case` is the reports about one post, \
                 comment or chat message.",
            ))
            .into()
    }
}

impl ToSchema for TargetType {
    fn name() -> Cow<'static, str> {
        Cow::Borrowed("AuditTargetType")
    }
}

/// One audit entry.
#[derive(Debug, Clone)]
pub struct Entry {
    pub actor: Option<Uuid>,
    pub action: Action,
    pub target_id: Option<Uuid>,
    /// Facts about the change. Never secrets, and for profile edits only field names.
    pub details: Value,
    pub ip: Option<IpAddr>,
}

/// Appends `entries`, in order, in one statement (imports write thousands).
pub async fn record_all(conn: &mut PgConnection, entries: &[Entry]) -> Result<(), sqlx::Error> {
    if entries.is_empty() {
        return Ok(());
    }
    let mut ids = Vec::with_capacity(entries.len());
    let mut actors = Vec::with_capacity(entries.len());
    let mut actions = Vec::with_capacity(entries.len());
    let mut types = Vec::with_capacity(entries.len());
    let mut targets = Vec::with_capacity(entries.len());
    let mut details = Vec::with_capacity(entries.len());
    let mut ips = Vec::with_capacity(entries.len());
    for entry in entries {
        debug_assert!(
            Action::ALL.contains(&entry.action),
            "add {:?} to audit::Action::ALL",
            entry.action
        );
        ids.push(Uuid::now_v7());
        actors.push(entry.actor);
        actions.push(entry.action.as_str());
        types.push(entry.action.target_type());
        targets.push(entry.target_id);
        details.push(entry.details.to_string());
        ips.push(entry.ip.map(|ip| ip.to_string()));
    }
    sqlx::query(
        "insert into audit_log (id, actor_user_id, action, target_type, target_id, details, ip) \
         select e.id, e.actor, e.action, e.target_type, e.target, e.details::jsonb, e.ip::inet \
         from unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::uuid[], $6::text[], \
                     $7::text[]) with ordinality as e(id, actor, action, target_type, target, \
                     details, ip, n) \
         order by e.n",
    )
    .bind(ids)
    .bind(actors)
    .bind(actions)
    .bind(types)
    .bind(targets)
    .bind(details)
    .bind(ips)
    .execute(conn)
    .await?;
    Ok(())
}

/// How long one `group.read_as_org_admin` entry stands for the same reader and group, in
/// seconds: reading again within it (refetches, pages, live updates, another tab) adds nothing,
/// so the log says who looked and when without flooding. The one place to change it.
pub const READ_AUDIT_WINDOW_SECONDS: i32 = 60 * 60;

/// The lock that makes [`record_unless_recent`] write one entry when two requests ask at once, in
/// the two-key form (a class of its own), keyed by a hash of the actor, action and target.
const RECENT_LOCK_CLASS: i32 = 0x4155_5245; // "AURE"

/// Appends `entry` unless its actor already has an entry of the same action about the same
/// target written in the last `window_seconds`; returns whether it wrote one. In a transaction of
/// its own (so a reader's request stays read-only and a failure here fails nothing else), holding
/// a lock for that actor, action and target, so two requests at once write one entry: the check
/// runs after the lock, in a statement of its own, and sees whatever the other wrote.
pub async fn record_unless_recent(
    db: &PgPool,
    entry: Entry,
    window_seconds: i32,
) -> Result<bool, sqlx::Error> {
    debug_assert!(
        Action::ALL.contains(&entry.action),
        "add {:?} to audit::Action::ALL",
        entry.action
    );
    let mut tx = db.begin().await?;
    sqlx::query(
        "select pg_advisory_xact_lock($1, hashtext(concat_ws(':', $2::text, $3, $4::text)))",
    )
    .bind(RECENT_LOCK_CLASS)
    .bind(entry.actor)
    .bind(entry.action.as_str())
    .bind(entry.target_id)
    .execute(&mut *tx)
    .await?;
    let written = sqlx::query(
        "insert into audit_log (id, actor_user_id, action, target_type, target_id, details, ip) \
         select $1, $2, $3, $4, $5, $6, $7::inet \
         where not exists (select 1 from audit_log a \
             where a.target_type = $4 and a.target_id = $5 and a.action = $3 \
               and a.actor_user_id = $2 \
               and a.created_at > statement_timestamp() - make_interval(secs => $8))",
    )
    .bind(Uuid::now_v7())
    .bind(entry.actor)
    .bind(entry.action.as_str())
    .bind(entry.action.target_type())
    .bind(entry.target_id)
    .bind(entry.details)
    .bind(entry.ip.map(|ip| ip.to_string()))
    .bind(f64::from(window_seconds))
    .execute(&mut *tx)
    .await?
    .rows_affected()
        == 1;
    tx.commit().await?;
    Ok(written)
}

/// Appends an entry.
pub async fn record(conn: &mut PgConnection, entry: Entry) -> Result<(), sqlx::Error> {
    debug_assert!(
        Action::ALL.contains(&entry.action),
        "add {:?} to audit::Action::ALL",
        entry.action
    );
    sqlx::query(
        "insert into audit_log (id, actor_user_id, action, target_type, target_id, details, ip) \
         values ($1, $2, $3, $4, $5, $6, $7::inet)",
    )
    .bind(Uuid::now_v7())
    .bind(entry.actor)
    .bind(entry.action.as_str())
    .bind(entry.action.target_type())
    .bind(entry.target_id)
    .bind(entry.details)
    .bind(entry.ip.map(|ip| ip.to_string()))
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actions_are_listed_once_and_parse_back() {
        for action in Action::ALL {
            assert_eq!(Action::parse(action.as_str()), Some(action));
        }
        let mut names = Action::ALL.map(Action::as_str).to_vec();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), Action::ALL.len());
        assert_eq!(Action::parse("post.deleted"), None);
        assert_eq!(Action::parse("post."), None);
    }

    #[test]
    fn actions_are_named_after_what_they_are_about() {
        for action in Action::ALL {
            let (kind, _) = action.as_str().split_once('.').unwrap();
            let expected = match kind {
                // About the organisation as a whole.
                "setup" | "sample_data" | "people" => "instance",
                "poll" => "post",
                "moderation" => "moderation_case",
                other => other,
            };
            assert_eq!(action.target_type(), expected, "{action:?}");
        }
        assert_eq!(
            target_types(),
            [
                "instance",
                "invite",
                "session",
                "user",
                "group",
                "post",
                "comment",
                "announcement",
                "moderation_case"
            ]
        );
    }
}
