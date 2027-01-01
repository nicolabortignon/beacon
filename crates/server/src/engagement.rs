//! What comments, reactions, polls and views share: finding the post (or comment) a request is
//! about, as the caller may see it, and holding it steady while a request changes what's
//! attached to it.
//!
//! Everything attached to a post follows the post: when the caller can't read it, whatever they
//! ask about it answers `404 not_found` (see [`crate::policy::read_engagement`]).

use sqlx::{PgConnection, PgExecutor};
use uuid::Uuid;

use crate::groups::{GroupPosting, GroupPrivacy, GroupRole};
use crate::http::ApiError;
use crate::policy::{self, Actor, GroupFacts};
use crate::users::User;

/// An undeleted post, as the rules about what's attached to it need it.
#[derive(Debug, Clone)]
pub(crate) struct PostTarget {
    pub id: Uuid,
    pub group_id: Uuid,
    pub facts: GroupFacts,
    /// The caller, in the post's group.
    pub actor: Actor,
}

impl PostTarget {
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
    #[sqlx(try_from = "String")]
    privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    posting: GroupPosting,
    is_company: bool,
    archived: bool,
    viewer_role: Option<String>,
}

impl PostTargetRow {
    fn into_target(self, viewer: &User) -> Result<PostTarget, ApiError> {
        Ok(PostTarget {
            id: self.post_id,
            group_id: self.group_id,
            facts: GroupFacts {
                privacy: self.privacy,
                posting: self.posting,
                is_company: self.is_company,
                archived: self.archived,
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
        "p.id as post_id, p.group_id, g.privacy, g.posting, \
         g.is_company, g.archived_at is not null as archived, vm.role as viewer_role"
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

/// The visible comment `id`, with its post and what the rules need to know about `viewer`.
pub(crate) async fn load_comment<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: &User,
) -> Result<Option<CommentTarget>, ApiError> {
    let row: Option<CommentTargetRow> = sqlx::query_as(concat!(
        "select c.id, c.author_id, c.body, ",
        post_target_columns!(),
        " from comments c left join comments pc on pc.id = c.parent_id \
         join posts p on p.id = c.post_id ",
        post_target_joins!(),
        "where c.id = $2 and c.deleted_at is null and pc.deleted_at is null \
           and p.deleted_at is null"
    ))
    .bind(viewer.id)
    .bind(id)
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
