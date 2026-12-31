//! Groups: the kinds of group and member the rules tell apart.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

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
