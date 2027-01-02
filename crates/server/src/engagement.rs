//! Engagement on posts (v0.0.4): reactions and polls as the API shows them, mirroring
//! `packages/core/src/engagement.ts`, and what comments, reactions, polls and views share:
//! finding the post (or comment) a request is about, as the caller may see it, and holding it
//! steady while a request changes what's attached to it.
//!
//! Everything attached to a post follows the post: when the caller can't read it, whatever they
//! ask about it answers `404 not_found` (see [`crate::policy::read_engagement`]).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sqlx::{Connection, PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::groups::{GroupPosting, GroupPrivacy, GroupRole};
use crate::http::ApiError;
use crate::policy::{self, Actor, GroupFacts, sql_comment_listed};
use crate::users::{User, UserSummary};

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

/// Reactions on a post, a comment or a chat message.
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

/// The most people a post's faces list, in `reactions.recent` and `recentlySeenBy`. The contract
/// states it as their `maxItems` (a literal there, checked against this by the openapi_drift
/// test), and core's `RECENT_PEOPLE`, which clients cut to, is checked against the contract.
pub const RECENT_PEOPLE: i64 = 3;

/// A post's reactions: the counts, and the last people to react.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostReactionSummary {
    #[serde(flatten)]
    pub summary: ReactionSummary,
    /// The last people to react: at most 3, newest first, whatever their reaction, as "Who
    /// reacted" lists them (changing one's reaction counts as reacting again).
    #[schema(max_items = 3)] // `RECENT_PEOPLE`: the openapi_drift test checks.
    pub recent: Vec<UserSummary>,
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

// Finding what a request is about.

/// An undeleted post, as the rules about what's attached to it need it.
#[derive(Debug, Clone)]
pub(crate) struct PostTarget {
    pub id: Uuid,
    pub group_id: Uuid,
    pub author_id: Uuid,
    pub facts: GroupFacts,
    /// The caller, in the post's group.
    pub actor: Actor,
}

impl PostTarget {
    /// Whether the caller wrote the post.
    pub fn by(&self, user: &User) -> bool {
        self.author_id == user.id
    }

    /// Refuses unless the caller may read what's attached to the post.
    pub fn readable(&self) -> Result<(), ApiError> {
        Ok(policy::read_engagement(&self.facts, &self.actor)?)
    }
}

/// A visible comment: undeleted, on an undeleted post, and not a reply to a deleted comment.
#[derive(Debug, Clone)]
pub(crate) struct CommentTarget {
    pub id: Uuid,
    pub author_id: Uuid,
    pub body: String,
    pub post: PostTarget,
}

impl CommentTarget {
    /// Whether the caller wrote the comment.
    pub fn by(&self, user: &User) -> bool {
        self.author_id == user.id
    }
}

#[derive(sqlx::FromRow)]
struct PostTargetRow {
    post_id: Uuid,
    group_id: Uuid,
    post_author_id: Uuid,
    #[sqlx(try_from = "String")]
    privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    posting: GroupPosting,
    is_company: bool,
    archived: bool,
    deleted: bool,
    viewer_role: Option<String>,
}

impl PostTargetRow {
    fn into_target(self, viewer: &User) -> Result<PostTarget, ApiError> {
        Ok(PostTarget {
            id: self.post_id,
            group_id: self.group_id,
            author_id: self.post_author_id,
            facts: GroupFacts {
                privacy: self.privacy,
                posting: self.posting,
                is_company: self.is_company,
                archived: self.archived,
                deleted: self.deleted,
            },
            actor: Actor {
                org_role: viewer.org_role,
                group_role: GroupRole::parse(self.viewer_role)?,
            },
        })
    }
}

#[derive(sqlx::FromRow)]
struct CommentTargetRow {
    id: Uuid,
    author_id: Uuid,
    body: String,
    #[sqlx(flatten)]
    post: PostTargetRow,
}

/// The columns of [`PostTargetRow`] for a query on posts `p` in groups `g`, with the caller's
/// membership `vm` left-joined, as a literal for `concat!`.
macro_rules! post_target_columns {
    () => {
        "p.id as post_id, p.group_id, p.author_id as post_author_id, g.privacy, g.posting, \
         g.is_company, g.archived_at is not null as archived, \
         g.deleted_at is not null as deleted, vm.role as viewer_role"
    };
}

/// The joins [`post_target_columns!`] needs, for the caller `$1`, as a literal for `concat!`.
macro_rules! post_target_joins {
    () => {
        "join groups g on g.id = p.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 "
    };
}

/// The undeleted post `id`, with what the rules need to know about `viewer` in its group.
pub(crate) async fn load_post<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: &User,
) -> Result<Option<PostTarget>, ApiError> {
    let row: Option<PostTargetRow> = sqlx::query_as(concat!(
        "select ",
        post_target_columns!(),
        " from posts p ",
        post_target_joins!(),
        "where p.id = $2 and p.deleted_at is null"
    ))
    .bind(viewer.id)
    .bind(id)
    .fetch_optional(db)
    .await?;
    row.map(|row| row.into_target(viewer)).transpose()
}

/// The undeleted posts among `ids`, with what the rules need to know about `viewer` in their
/// groups. IDs of posts that don't exist, or were deleted, are left out.
pub(crate) async fn load_posts<'e>(
    db: impl PgExecutor<'e>,
    ids: &[Uuid],
    viewer: &User,
) -> Result<Vec<PostTarget>, ApiError> {
    let rows: Vec<PostTargetRow> = sqlx::query_as(concat!(
        "select ",
        post_target_columns!(),
        " from posts p ",
        post_target_joins!(),
        "where p.id = any($2) and p.deleted_at is null"
    ))
    .bind(viewer.id)
    .bind(ids)
    .fetch_all(db)
    .await?;
    rows.into_iter()
        .map(|row| row.into_target(viewer))
        .collect()
}

/// The visible comment `id`, with its post and what the rules need to know about `viewer`: an
/// undeleted comment whose thread shows (a reply under a tombstone is as visible as any), on an
/// undeleted post.
pub(crate) async fn load_comment<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: &User,
) -> Result<Option<CommentTarget>, ApiError> {
    load_listed(db, id, viewer, false).await
}

/// The comment `id` as [`load_comment`] finds it, or with `tombstones` also a tombstone (a
/// comment a moderator removed, which keeps its place and its replies).
async fn load_listed<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: &User,
    tombstones: bool,
) -> Result<Option<CommentTarget>, ApiError> {
    let row: Option<CommentTargetRow> = sqlx::query_as(concat!(
        "select c.id, c.author_id, c.body, ",
        post_target_columns!(),
        " from comments c left join comments pc on pc.id = c.parent_id \
         join posts p on p.id = c.post_id ",
        post_target_joins!(),
        "where c.id = $2 and (c.deleted_at is null or ($3 and c.removed_by_moderator)) and ",
        sql_comment_listed!("pc"),
        " and p.deleted_at is null"
    ))
    .bind(viewer.id)
    .bind(id)
    .bind(tombstones)
    .fetch_optional(db)
    .await?;
    row.map(|row| {
        Ok(CommentTarget {
            id: row.id,
            author_id: row.author_id,
            body: row.body,
            post: row.post.into_target(viewer)?,
        })
    })
    .transpose()
}

/// An ID from a path: `not_found` if it isn't one.
pub(crate) fn parse_id(id: &str) -> Result<Uuid, ApiError> {
    id.parse().map_err(|_| ApiError::NotFound)
}

/// The post at path `id` if the caller may read what's attached to it; otherwise `not_found`.
pub(crate) async fn readable_post<'e>(
    db: impl PgExecutor<'e>,
    id: &str,
    viewer: &User,
) -> Result<PostTarget, ApiError> {
    let post = load_post(db, parse_id(id)?, viewer)
        .await?
        .ok_or(ApiError::NotFound)?;
    post.readable()?;
    Ok(post)
}

/// The comment at path `id` whose replies the caller may read, a tombstone included (its
/// replies stay listed under it); otherwise `not_found`. Only for listing replies: nothing else
/// may be done with a tombstone.
pub(crate) async fn readable_thread<'e>(
    db: impl PgExecutor<'e>,
    id: &str,
    viewer: &User,
) -> Result<CommentTarget, ApiError> {
    let comment = load_listed(db, parse_id(id)?, viewer, true)
        .await?
        .ok_or(ApiError::NotFound)?;
    comment.post.readable()?;
    Ok(comment)
}

/// The comment at path `id` if the caller may read it; otherwise `not_found`.
pub(crate) async fn readable_comment<'e>(
    db: impl PgExecutor<'e>,
    id: &str,
    viewer: &User,
) -> Result<CommentTarget, ApiError> {
    let comment = load_comment(db, parse_id(id)?, viewer)
        .await?
        .ok_or(ApiError::NotFound)?;
    comment.post.readable()?;
    Ok(comment)
}

/// Holds share locks on a post's group and on the post itself until the transaction ends, so
/// no change to the group (archiving, members, roles) or the post (deleting it) commits while a
/// request adds to it. Writers take the group's row before its posts', so the order is always
/// the same. Shared, so requests that only add to a post don't wait for each other.
async fn share_lock(conn: &mut PgConnection, post: &PostTarget) -> Result<(), sqlx::Error> {
    sqlx::query("select 1 from groups where id = $1 for share")
        .bind(post.group_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("select 1 from posts where id = $1 for share")
        .bind(post.id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The post `id` if `allowed` lets the caller act on it, with its group and the post held
/// (see [`share_lock`]) until the transaction ends. `allowed` is asked before locking, so only
/// people who may act ever wait, and again once the locks are held, on the post and group as
/// they are then.
pub(crate) async fn lock_post(
    conn: &mut PgConnection,
    id: Uuid,
    viewer: &User,
    allowed: impl Fn(&PostTarget) -> Result<(), ApiError>,
) -> Result<PostTarget, ApiError> {
    let post = load_post(&mut *conn, id, viewer)
        .await?
        .ok_or(ApiError::NotFound)?;
    allowed(&post)?;
    share_lock(conn, &post).await?;
    // A statement of its own, so it sees whatever changed while waiting for the locks.
    let post = load_post(&mut *conn, id, viewer)
        .await?
        .ok_or(ApiError::NotFound)?;
    allowed(&post)?;
    Ok(post)
}

/// How a request holds a comment's row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CommentLock {
    /// It adds to the comment (a reaction, a reply): others may too, but it can't be edited or
    /// deleted meanwhile.
    Share,
    /// It changes or deletes the comment.
    Update,
}

/// Like [`lock_post`], for the comment at path `id`: its group and post are held shared, then
/// the comment's row as `lock` says.
pub(crate) async fn lock_comment(
    conn: &mut PgConnection,
    id: &str,
    viewer: &User,
    lock: CommentLock,
    allowed: impl Fn(&CommentTarget) -> Result<(), ApiError>,
) -> Result<CommentTarget, ApiError> {
    let id = parse_id(id)?;
    let comment = load_comment(&mut *conn, id, viewer)
        .await?
        .ok_or(ApiError::NotFound)?;
    allowed(&comment)?;
    share_lock(conn, &comment.post).await?;
    let sql = match lock {
        CommentLock::Share => "select 1 from comments where id = $1 for share",
        CommentLock::Update => "select 1 from comments where id = $1 for no key update",
    };
    sqlx::query(sql).bind(id).execute(&mut *conn).await?;
    let comment = load_comment(&mut *conn, id, viewer)
        .await?
        .ok_or(ApiError::NotFound)?;
    allowed(&comment)?;
    Ok(comment)
}

// What engagement adds to posts.

/// What a post's engagement adds to it, as the caller sees it.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct PostEngagement {
    pub poll: Option<Poll>,
    pub reactions: PostReactionSummary,
    pub comment_count: i64,
    pub seen_count: i64,
    /// The last people to see it, for those who may see who; otherwise nobody.
    pub recently_seen_by: Vec<UserSummary>,
    pub can_comment: bool,
    pub can_react: bool,
    pub can_see_seen_by: bool,
}

/// The engagement of each of `posts` (all readable by `viewer`), as `viewer` sees it, in a
/// fixed number of queries however many posts there are: one each for reactions, comments and
/// views, two for polls, one for the last people to react (when anyone has), and one for the
/// last people to see the posts whose viewers `viewer` may see (when anyone has).
///
/// The counts and the faces must agree (`recent` holds `min(total, 3)` people), so they're read
/// at one moment: in the caller's transaction if `conn` is in one (which the caller makes
/// consistent, or not), otherwise in a read-only snapshot of their own ([`READ_SNAPSHOT`]),
/// whose `BEGIN` and `COMMIT` are the only statements it adds.
///
/// [`READ_SNAPSHOT`]: crate::db::READ_SNAPSHOT
pub(crate) async fn for_posts(
    conn: &mut PgConnection,
    posts: &[PostTarget],
    viewer: &User,
) -> Result<HashMap<Uuid, PostEngagement>, ApiError> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    if conn.is_in_transaction() {
        return read_for_posts(conn, posts, viewer).await;
    }
    let mut snapshot = conn.begin_with(crate::db::READ_SNAPSHOT).await?;
    let engagement = read_for_posts(&mut snapshot, posts, viewer).await?;
    snapshot.commit().await?;
    Ok(engagement)
}

/// [`for_posts`]'s reads, on `conn` as it is.
async fn read_for_posts(
    conn: &mut PgConnection,
    posts: &[PostTarget],
    viewer: &User,
) -> Result<HashMap<Uuid, PostEngagement>, ApiError> {
    let ids: Vec<Uuid> = posts.iter().map(|post| post.id).collect();
    let mut reactions = crate::reactions::for_posts(&mut *conn, &ids, viewer.id).await?;
    let comments = crate::comments::counts(&mut *conn, &ids).await?;
    let views = crate::views::counts(&mut *conn, &ids).await?;
    let mut polls = crate::polls::for_posts(&mut *conn, posts, viewer).await?;
    let may_see_who =
        |post: &PostTarget| policy::see_seen_by(&post.facts, &post.actor, post.by(viewer)).is_ok();
    // Only posts someone reacted to, or has seen, have faces to look for.
    let reacted: Vec<Uuid> = reactions.keys().copied().collect();
    let mut reactors = crate::reactions::recent_for_posts(&mut *conn, &reacted).await?;
    let seen: Vec<Uuid> = posts
        .iter()
        .filter(|post| views.contains_key(&post.id) && may_see_who(post))
        .map(|post| post.id)
        .collect();
    let mut viewers = crate::views::recent_for_posts(&mut *conn, &seen).await?;
    Ok(posts
        .iter()
        .map(|post| {
            let engagement = PostEngagement {
                poll: polls.remove(&post.id),
                reactions: PostReactionSummary {
                    summary: reactions.remove(&post.id).unwrap_or_default(),
                    recent: reactors.remove(&post.id).unwrap_or_default(),
                },
                comment_count: comments.get(&post.id).copied().unwrap_or(0),
                seen_count: views.get(&post.id).copied().unwrap_or(0),
                recently_seen_by: viewers.remove(&post.id).unwrap_or_default(),
                can_comment: policy::comment(&post.facts, &post.actor).is_ok(),
                can_react: policy::react(&post.facts, &post.actor).is_ok(),
                can_see_seen_by: may_see_who(post),
            };
            (post.id, engagement)
        })
        .collect())
}

/// The people on each of `posts`' faces, in one query however many posts there are: `sql`
/// selects a post's ID and a person (a [`UserSummary`]) for the posts `$1`, at most `$2` a
/// post, in order. Posts with nobody are left out; no posts, no query.
pub(crate) async fn faces<'e>(
    db: impl PgExecutor<'e>,
    sql: &'static str,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, Vec<UserSummary>>, sqlx::Error> {
    #[derive(sqlx::FromRow)]
    struct Face {
        post_id: Uuid,
        #[sqlx(flatten)]
        person: UserSummary,
    }

    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<Face> = sqlx::query_as(sql)
        .bind(posts)
        .bind(RECENT_PEOPLE)
        .fetch_all(db)
        .await?;
    let mut faces: HashMap<Uuid, Vec<UserSummary>> = HashMap::new();
    for row in rows {
        faces.entry(row.post_id).or_default().push(row.person);
    }
    Ok(faces)
}
