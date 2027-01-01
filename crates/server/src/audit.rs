//! The audit log: an append-only record of who did what. Entries are written in the same
//! transaction as the change they describe, so no audited change happens without its entry.
//! There is deliberately no way to update or delete entries.

use std::net::IpAddr;

use serde_json::Value;
use sqlx::PgConnection;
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
    GroupCreated,
    /// A group's settings changed (the details list the changed fields).
    GroupUpdated,
    GroupArchived,
    GroupUnarchived,
    /// An admin or moderator added someone (joining by oneself isn't logged).
    GroupMemberAdded,
    /// An organisation owner or admin joined a closed group without asking, the one way of
    /// joining by oneself that is logged (with their organisation role, and the pending request
    /// it closed, if any).
    GroupJoinedAsOrgAdmin,
    /// An admin or moderator removed someone (leaving isn't logged).
    GroupMemberRemoved,
    GroupRoleChanged,
    GroupRequestApproved,
    GroupRequestDeclined,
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
}

impl Action {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SetupCompleted => "setup.completed",
            Self::InviteCreated => "invite.created",
            Self::InviteRevoked => "invite.revoked",
            Self::InviteAccepted => "invite.accepted",
            Self::SessionRevoked => "session.revoked",
            Self::UserUpdated => "user.updated",
            Self::GroupCreated => "group.created",
            Self::GroupUpdated => "group.updated",
            Self::GroupArchived => "group.archived",
            Self::GroupUnarchived => "group.unarchived",
            Self::GroupMemberAdded => "group.member_added",
            Self::GroupJoinedAsOrgAdmin => "group.joined_as_org_admin",
            Self::GroupMemberRemoved => "group.member_removed",
            Self::GroupRoleChanged => "group.role_changed",
            Self::GroupRequestApproved => "group.request_approved",
            Self::GroupRequestDeclined => "group.request_declined",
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
        }
    }
}

/// One audit entry.
#[derive(Debug, Clone)]
pub struct Entry {
    pub actor: Option<Uuid>,
    pub action: Action,
    /// The kind of thing acted on: `instance`, `invite`, `session`, `user`, `group`, `post`,
    /// `comment` or `announcement`. Sample data is about the `instance`.
    pub target_type: &'static str,
    pub target_id: Option<Uuid>,
    /// Facts about the change. Never secrets, and for profile edits only field names.
    pub details: Value,
    pub ip: Option<IpAddr>,
}

/// Appends an entry.
pub async fn record(conn: &mut PgConnection, entry: Entry) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into audit_log (id, actor_user_id, action, target_type, target_id, details, ip) \
         values ($1, $2, $3, $4, $5, $6, $7::inet)",
    )
    .bind(Uuid::now_v7())
    .bind(entry.actor)
    .bind(entry.action.as_str())
    .bind(entry.target_type)
    .bind(entry.target_id)
    .bind(entry.details)
    .bind(entry.ip.map(|ip| ip.to_string()))
    .execute(conn)
    .await?;
    Ok(())
}
