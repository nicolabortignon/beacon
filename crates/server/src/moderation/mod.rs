//! Reporting content, and the moderation queue (Eltanin). See
//! `docs/plans/2027-01-01-eltanin-moderation.md`.
//!
//! - **Reporting** ([`reports`]): anyone reports a post, a comment or a chat message they can see
//!   and didn't write, with a reason and an optional note. What they reported is kept as it was
//!   (a snapshot), and reports about the same item gather in one open **case**.
//! - **The queue** ([`queue`]): organisation owners and admins see every case; a group's admins
//!   and moderators see the cases about posts and comments in their group. Chat messages' cases
//!   go to owners and admins only, who see that one message, and every look at one is audited.
//!   Nobody sees a case about their own content. Who may do what is decided in
//!   [`crate::policy`].
//! - **Decisions** ([`actions`]): dismiss, or remove the content for everyone (a soft delete that
//!   leaves "Removed by a moderator" where it was). Both resolve the case and are audited.

pub mod actions;
pub mod queue;
pub mod reports;
mod snapshot;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::http::ApiError;
use crate::validate;

/// Longest note on a report or a decision, in characters (code points) after trimming.
pub const MAX_NOTE: usize = 500;

/// A note on a report or a decision, from a request: plain text of at most [`MAX_NOTE`]
/// characters after trimming (newlines and tabs allowed), without control characters or the
/// bidirectional embeddings, overrides and isolates that can make a note read differently from
/// what it says to whoever reads it (moderators, or an admin reading the audit log). Blank, or
/// left out, is none.
pub(crate) fn note(value: Option<&str>) -> Result<Option<String>, ApiError> {
    let invalid = |message: String| ApiError::invalid("note", message);
    let Some(note) = value
        .map(|value| validate::optional_text(value, MAX_NOTE))
        .transpose()
        .map_err(invalid)?
        .flatten()
    else {
        return Ok(None);
    };
    if note
        .chars()
        .any(|c| matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
    {
        return Err(invalid(
            "Remove characters that change the direction of text.".to_owned(),
        ));
    }
    Ok(Some(note))
}

/// What kind of thing was reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = ReportedContentKind)]
pub enum ContentKind {
    Post,
    Comment,
    /// A chat message.
    Message,
}

impl ContentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Post => "post",
            Self::Comment => "comment",
            Self::Message => "message",
        }
    }
}

impl TryFrom<String> for ContentKind {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "post" => Ok(Self::Post),
            "comment" => Ok(Self::Comment),
            "message" => Ok(Self::Message),
            _ => Err(format!("unknown kind of reported content {value:?}")),
        }
    }
}

/// Why someone reported something.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReportReason {
    Spam,
    /// Harassment or bullying.
    Harassment,
    Hate,
    /// Violence or threats.
    Violence,
    Misinformation,
    /// Something else: the note says what.
    Other,
}

impl ReportReason {
    /// Every reason, in the order clients list them.
    pub const ALL: [Self; 6] = [
        Self::Spam,
        Self::Harassment,
        Self::Hate,
        Self::Violence,
        Self::Misinformation,
        Self::Other,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Spam => "spam",
            Self::Harassment => "harassment",
            Self::Hate => "hate",
            Self::Violence => "violence",
            Self::Misinformation => "misinformation",
            Self::Other => "other",
        }
    }
}

impl TryFrom<String> for ReportReason {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        Self::ALL
            .into_iter()
            .find(|reason| reason.as_str() == value)
            .ok_or_else(|| format!("unknown report reason {value:?}"))
    }
}

/// Which cases someone moderates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ModerationScope {
    /// Every case: organisation owners and admins.
    Organisation,
    /// Cases about posts and comments in the groups they're an admin or moderator of.
    Groups,
    /// None.
    None,
}

/// Whether a case waits for a decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CaseStatus {
    Open,
    Resolved,
}

impl CaseStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Resolved => "resolved",
        }
    }
}

impl TryFrom<String> for CaseStatus {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "open" => Ok(Self::Open),
            "resolved" => Ok(Self::Resolved),
            _ => Err(format!("unknown case status {value:?}")),
        }
    }
}

/// What a moderator decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CaseOutcome {
    /// The content was removed for everyone.
    Removed,
    /// No action.
    Dismissed,
}

impl CaseOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Removed => "removed",
            Self::Dismissed => "dismissed",
        }
    }
}

impl TryFrom<String> for CaseOutcome {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "removed" => Ok(Self::Removed),
            "dismissed" => Ok(Self::Dismissed),
            _ => Err(format!("unknown case outcome {value:?}")),
        }
    }
}
