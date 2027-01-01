//! Engagement on posts (v0.0.4): reactions and polls as the API shows them, mirroring
//! `packages/core/src/engagement.ts`. Track A4a brings comments, reactions, seen-by and polls;
//! until then every post carries the placeholders of [`crate::posts::placeholder_extras`].

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

/// Beacon's reaction set, in display order. Each person has at most one reaction on a post or
/// comment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ReactionType {
    Like,
    Love,
    Celebrate,
    Thanks,
    Insightful,
    Funny,
    Sad,
}

/// How many people reacted with each type: all seven, zeros included.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct ReactionCounts {
    pub like: i64,
    pub love: i64,
    pub celebrate: i64,
    pub thanks: i64,
    pub insightful: i64,
    pub funny: i64,
    pub sad: i64,
}

/// Reactions on a post or comment.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReactionSummary {
    pub counts: ReactionCounts,
    /// Everyone who reacted, whatever the type.
    pub total: i64,
    /// The caller's reaction, or `null`.
    #[schema(required = true)]
    pub viewer_reaction: Option<ReactionType>,
}

/// One of a poll's options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PollOption {
    pub id: Uuid,
    pub text: String,
    pub vote_count: i64,
}

/// What the caller may do with a poll.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PollViewer {
    pub can_vote: bool,
    pub can_close: bool,
}

/// A post's poll; the post's body is the question. Results and voters are visible to everyone
/// who can read the post.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Poll {
    pub options: Vec<PollOption>,
    pub multiple_choice: bool,
    /// When the poll closes by itself, or `null` if it stays open until someone closes it.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub closes_at: Option<OffsetDateTime>,
    /// When it closed (by hand, or `closesAt` once passed); `null` while open.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub closed_at: Option<OffsetDateTime>,
    /// People who voted.
    pub voter_count: i64,
    /// Option IDs the caller voted for.
    pub viewer_votes: Vec<Uuid>,
    pub viewer: PollViewer,
}

/// A poll to create with its post. It can't be added, changed or removed later.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PollInput {
    /// 2 to 10 options, each 1 to 100 characters after trimming, on one line, and distinct
    /// (compared after NFC and lowercasing).
    #[schema(example = json!(["Yes", "No"]))]
    pub options: Vec<String>,
    /// Defaults to false.
    #[serde(default, deserialize_with = "crate::groups::not_null")]
    #[schema(nullable = false)]
    pub multiple_choice: Option<bool>,
    /// `null`, the default, keeps the poll open until someone closes it; otherwise a time 5
    /// minutes to 90 days ahead.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub closes_at: Option<OffsetDateTime>,
}
