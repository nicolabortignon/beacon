//! Comments on posts, in Beacon Markdown, with one level of replies: writing them (safe to retry
//! with an `Idempotency-Key`), reading them in pages, editing (keeping each earlier version) and
//! deleting. Mentions are extracted on every write and kept in step with the body. Writing a
//! comment tells the people it replies to or mentions, the post's author and everyone following
//! the post, and follows the post for its author; an edit tells anyone newly mentioned (see
//! [`crate::notifications`] and [`crate::post_settings`]). Hashtags render as links but aren't
//! stored: comments stay out of hashtag feeds and counts.
//!
//! Comments follow their post: whoever can read the post reads its comments, and who may write
//! them is decided in [`crate::policy`].
//!
//! A comment a moderator removed (Eltanin) keeps its place as a tombstone: listed with its author
//! and time, an empty body, no reactions and nothing anyone may do with it. Its replies stay as
//! they were, but its thread takes no new ones. A comment its author (or a group's moderator)
//! deleted leaves, and a top-level one takes its replies with it. Which comments keep their
//! place is [`crate::policy::sql_comment_listed!`].

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content::Extracted;
use crate::engagement::{self, CommentLock, PostTarget, ReactionSummary};
use crate::groups;
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::notifications::{self, NewComment};
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy::{self, sql_comment_listed};
use crate::post_settings;
use crate::posts;
use crate::reactions;
use crate::realtime::{self, Change, Scope};
use crate::search;
use crate::users::{User, UserSummary};

/// Longest comment body, in characters (code points) after trimming.
pub const MAX_BODY: usize = 8_000;

/// What the caller may do with a comment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommentViewer {
    pub can_edit: bool,
    pub can_delete: bool,
    /// Reply to it. Replying to a reply adds to the same thread, under the top-level comment.
    pub can_reply: bool,
    pub can_react: bool,
}

/// A comment on a post.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: Uuid,
    pub post_id: Uuid,
    /// The top-level comment this replies to; `null` for top-level comments. Replies are one
    /// level deep.
    #[schema(required = true)]
    pub parent_id: Option<Uuid>,
    pub author: UserSummary,
    /// Beacon Markdown source. Parse it with `parseBeaconMarkdown`; never render it as HTML.
    #[schema(example = "Thanks, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)!")]
    pub body: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When it was last edited.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
    /// Replies listed under it, tombstones included; 0 for replies.
    pub reply_count: i64,
    pub reactions: ReactionSummary,
    pub viewer: CommentViewer,
    /// A moderator removed it after reports: it's a tombstone, listed in its place with its
    /// author and time ("Removed by a moderator"), with `body` empty, `editedAt` null, no
    /// reactions and every `viewer` action false. Its replies stay listed under it.
    pub removed_by_moderator: bool,
}

/// A page of a post's top-level comments.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommentsPage {
    /// Oldest first within the page; the first page holds the newest comments.
    pub items: Vec<Comment>,
    /// Pass as `before` for the page of older comments; `null` on the oldest page.
    #[schema(required = true)]
    pub older_cursor: Option<String>,
    /// Top-level comments listed on the post, tombstones included.
    pub total: i64,
}

/// A page of a comment's replies.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepliesPage {
    /// Oldest first.
    pub items: Vec<Comment>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Write a comment.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateCommentRequest {
    /// Beacon Markdown: 1 to 8,000 characters after trimming, at least one of them visible,
    /// mentioning at most 50 people and using at most 30 hashtags, under the same rules as post
    /// bodies, except that only posts place images in their text: an image block
    /// (`![alt text](attachment:<id>)` on a line of its own) is `validation_failed` on `body`.
    #[schema(example = "Thanks, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)!")]
    pub body: String,
    /// The comment this replies to, on the same post. Naming a reply adds to that reply's
    /// thread, under its top-level comment.
    #[serde(default)]
    pub parent_id: Option<Uuid>,
}

/// Change a comment's body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateCommentRequest {
    /// Beacon Markdown, under the same rules as when it was written.
    pub body: String,
}

/// Comment list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct CommentsQuery {
    /// The `olderCursor` of the page after this one: loads the comments before it.
    pub before: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Reply list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RepliesQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of top-level comments starts: its oldest comment's ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CommentCursor {
    #[serde(rename = "c")]
    comment: Uuid,
}

impl Cursor for CommentCursor {}

/// Where a page of replies ends: its last reply's ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplyCursor {
    #[serde(rename = "r")]
    reply: Uuid,
}

impl Cursor for ReplyCursor {}

/// A comment as stored, with its author and how many replies are listed under it.
#[derive(Debug, sqlx::FromRow)]
struct CommentRow {
    id: Uuid,
    post_id: Uuid,
    parent_id: Option<Uuid>,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    author_id: Uuid,
    author_display_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    author_photo: Option<PersonPhoto>,
    reply_count: i64,
    /// A tombstone: a moderator removed it.
    removed_by_moderator: bool,
    /// A reply whose thread takes no new replies: its top-level comment is a tombstone.
    thread_closed: bool,
}

/// Selects [`CommentRow`]s, followed by a `where` clause, as a literal for `concat!`. `c` is
/// the comment, `a` its author and `pc` its top-level comment (left-joined).
macro_rules! select_comments {
    () => {
        concat!(
            "select c.id, c.post_id, c.parent_id, c.body, c.created_at, c.edited_at, \
                    c.author_id, a.display_name as author_display_name, \
                    a.job_title as author_job_title, a.department as author_department, \
                    a.photo_media_id as author_photo, \
                    (select count(*) from comments r where r.parent_id = c.id and ",
            sql_comment_listed!("r"),
            ") as reply_count, \
                    c.removed_by_moderator, coalesce(pc.deleted_at is not null, false) \
                        as thread_closed \
             from comments c join users a on a.id = c.author_id \
             left join comments pc on pc.id = c.parent_id "
        )
    };
}

/// A page of `$1`'s top-level comments, tombstones included, newest first: before comment `$2`
/// (none: from the newest), `$3` of them. Public for the query plans test: it reads only the
/// post's comments (`comments_listed_post_idx`), and each reply count only that comment's replies
/// (`comments_parent_id_idx`).
pub const LIST_SQL: &str = concat!(
    select_comments!(),
    "where c.post_id = $1 and c.parent_id is null and ",
    sql_comment_listed!("c"),
    " and c.id < coalesce($2::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
     order by c.id desc limit $3"
);

/// How many top-level comments post `$1` lists, tombstones included. Public for the query plans
/// test.
pub const TOTAL_SQL: &str = concat!(
    "select count(*) from comments c where c.post_id = $1 and c.parent_id is null and ",
    sql_comment_listed!("c")
);

/// How many comments people can read on each of the posts `$1` (see [`counts`]). Public for the
/// query plans test.
pub const COUNTS_SQL: &str = concat!(
    "select t.post_id, \
            (count(*) filter (where t.deleted_at is null) + sum(r.replies))::int8 \
     from comments t \
     cross join lateral (select count(*) as replies from comments r \
                         where r.parent_id = t.id and r.deleted_at is null) r \
     where t.post_id = any($1) and t.parent_id is null and ",
    sql_comment_listed!("t"),
    " group by t.post_id"
);

/// The comments in `rows`, all on `post`, as `viewer` sees them, with their reactions (loaded
/// in one query). A tombstone shows nothing of itself but its author and time, and allows
/// nothing; a reply in a tombstone's thread can't be replied to.
async fn present<'e>(
    db: impl PgExecutor<'e>,
    rows: Vec<CommentRow>,
    post: &PostTarget,
    viewer: &User,
) -> Result<Vec<Comment>, ApiError> {
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let mut reactions = reactions::for_comments(db, &ids, viewer.id).await?;
    let can_reply = policy::comment(&post.facts, &post.actor).is_ok();
    let can_react = policy::react(&post.facts, &post.actor).is_ok();
    Ok(rows
        .into_iter()
        .map(|row| {
            let is_author = row.author_id == viewer.id;
            let reactions = reactions.remove(&row.id).unwrap_or_default();
            let (body, edited_at, reactions, viewer) = if row.removed_by_moderator {
                let nothing = CommentViewer {
                    can_edit: false,
                    can_delete: false,
                    can_reply: false,
                    can_react: false,
                };
                (String::new(), None, ReactionSummary::default(), nothing)
            } else {
                let viewer = CommentViewer {
                    can_edit: policy::edit_comment(&post.facts, &post.actor, is_author).is_ok(),
                    can_delete: policy::delete_comment(&post.facts, &post.actor, is_author).is_ok(),
                    can_reply: can_reply && !row.thread_closed,
                    can_react,
                };
                (row.body, row.edited_at, reactions, viewer)
            };
            Comment {
                viewer,
                reactions,
                id: row.id,
                post_id: row.post_id,
                parent_id: row.parent_id,
                author: UserSummary {
                    id: row.author_id,
                    display_name: row.author_display_name,
                    job_title: row.author_job_title,
                    department: row.author_department,
                    photo: row.author_photo,
                },
                body,
                created_at: row.created_at,
                edited_at,
                reply_count: row.reply_count,
                removed_by_moderator: row.removed_by_moderator,
            }
        })
        .collect())
}

/// The comment `id` on `post` as `viewer` sees it, whatever its state.
async fn load(
    conn: &mut PgConnection,
    id: Uuid,
    post: &PostTarget,
    viewer: &User,
) -> Result<Comment, ApiError> {
    let row: CommentRow = sqlx::query_as(concat!(select_comments!(), "where c.id = $1"))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a comment vanished"))?;
    let mut comments = present(&mut *conn, vec![row], post, viewer).await?;
    Ok(comments.remove(0))
}

/// How many comments people can read on each of `posts`, replies included, in one query. A
/// reply counts while it's undeleted and its thread shows (its top-level comment undeleted, or a
/// tombstone). Tombstones don't count: nobody can read them. Posts without comments are left
/// out.
pub(crate) async fn counts<'e>(
    db: impl PgExecutor<'e>,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, i64>, sqlx::Error> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, i64)> = sqlx::query_as(COUNTS_SQL).bind(posts).fetch_all(db).await?;
    Ok(rows.into_iter().collect())
}

/// [`posts::check_markdown`] for a comment, on a blocking thread, since parsing up to 8,000
/// characters of Markdown is CPU work. Handlers call it before taking any locks and report its
/// verdict after the permission checks, so outsiders still get their 404 or 403 first.
async fn check_body_in_background(
    raw: String,
) -> Result<Result<(String, Extracted), ApiError>, ApiError> {
    tokio::task::spawn_blocking(move || posts::check_markdown(&raw, MAX_BODY, "comment"))
        .await
        .map_err(|error| ApiError::Internal(anyhow::Error::new(error)))
}

/// Replaces the mentions of `comment` with `mentions`, returning the people it newly mentions:
/// everyone for a new comment, and for an edit only those its earlier version didn't mention.
/// Mentions of IDs that aren't people are dropped, and so are mentions of people deleted
/// meanwhile, as for posts.
async fn save_mentions(
    conn: &mut PgConnection,
    comment: Uuid,
    mentions: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    let before: Vec<Uuid> =
        sqlx::query_scalar("delete from comment_mentions where comment_id = $1 returning user_id")
            .bind(comment)
            .fetch_all(&mut *conn)
            .await?;
    let now: Vec<Uuid> = sqlx::query_scalar(
        "insert into comment_mentions (comment_id, user_id) \
         select $1, id from users where id = any($2) and status <> 'invited' \
         order by id for key share \
         returning user_id",
    )
    .bind(comment)
    .bind(mentions)
    .fetch_all(&mut *conn)
    .await?;
    Ok(now.into_iter().filter(|id| !before.contains(id)).collect())
}

/// The top-level comment that a new comment on `post` naming `parent` joins: `parent` itself,
/// or its parent when `parent` is a reply. It's held shared until the transaction ends, so it
/// can't be deleted while the reply is written. `validation_failed` on `parentId` unless
/// `parent` is a visible comment on the post.
async fn thread_of(conn: &mut PgConnection, post: Uuid, parent: Uuid) -> Result<Uuid, ApiError> {
    let invalid = || ApiError::invalid("parentId", "Reply to a comment on this post.");
    let named: Option<Option<Uuid>> = sqlx::query_scalar(
        "select c.parent_id from comments c left join comments pc on pc.id = c.parent_id \
         where c.id = $1 and c.post_id = $2 and c.deleted_at is null and pc.deleted_at is null",
    )
    .bind(parent)
    .bind(post)
    .fetch_optional(&mut *conn)
    .await?;
    let top = named.ok_or_else(invalid)?.unwrap_or(parent);
    let visible: Option<bool> =
        sqlx::query_scalar("select deleted_at is null from comments where id = $1 for share")
            .bind(top)
            .fetch_optional(&mut *conn)
            .await?;
    if visible == Some(true) {
        Ok(top)
    } else {
        Err(invalid())
    }
}

/// What a person already commented with an `Idempotency-Key`.
enum Earlier {
    Nothing,
    /// The same comment: on the same post, in the same thread, with the body it was first
    /// written with (once line endings and the surrounding whitespace are normalised), however
    /// it has been edited since. As it is now.
    Same(Box<Comment>),
    /// A different comment: the key was reused by mistake.
    Different,
}

/// What `auth`'s user commented with `key`, compared with commenting `body` on `post` in reply
/// to `parent`.
async fn commented_with(
    auth: &AuthSession,
    key: &str,
    post: &PostTarget,
    parent: Option<Uuid>,
    body: &str,
) -> Result<Earlier, ApiError> {
    let earlier: Option<(Uuid, Uuid, Option<Uuid>, String)> = sqlx::query_as(
        "select id, post_id, parent_id, body from comments \
         where author_id = $1 and idempotency_key = $2",
    )
    .bind(auth.user.id)
    .bind(key)
    .fetch_optional(&auth.db)
    .await?;
    let Some((id, post_id, thread, current_body)) = earlier else {
        return Ok(Earlier::Nothing);
    };
    // What it said before its first edit, if it has been edited.
    let first_body: Option<String> = sqlx::query_scalar(
        "select body from comment_revisions where comment_id = $1 order by id limit 1",
    )
    .bind(id)
    .fetch_optional(&auth.db)
    .await?;
    let first_body = first_body.as_deref().unwrap_or(&current_body);
    // The thread the request names: a reply stands for its top-level comment, as on creation.
    let asked_thread = match parent {
        None => None,
        Some(parent) => {
            let top: Option<Option<Uuid>> =
                sqlx::query_scalar("select parent_id from comments where id = $1")
                    .bind(parent)
                    .fetch_optional(&auth.db)
                    .await?;
            Some(top.flatten().unwrap_or(parent))
        }
    };
    if post_id != post.id || thread != asked_thread || first_body != posts::normalise_body(body) {
        return Ok(Earlier::Different);
    }
    // The comment it wrote, if the caller can still see it.
    let mut conn = auth.db.acquire().await?;
    engagement::load_comment(&mut *conn, id, &auth.user)
        .await?
        .ok_or(ApiError::NotFound)?;
    Ok(Earlier::Same(Box::new(
        load(&mut conn, id, post, &auth.user).await?,
    )))
}

fn reused_key() -> ApiError {
    ApiError::invalid(
        "Idempotency-Key",
        "This key was already used for a different comment. Use a new key for each comment.",
    )
}

/// A post's comments
///
/// The top-level comments of a post the caller can read: the newest page first, oldest first
/// within each page. `olderCursor` loads the page before. Replies are loaded per comment with
/// `GET /comments/{id}/replies`. A comment a moderator removed is listed in its place as a
/// tombstone (`removedByModerator`), with its replies still under it. An owner or admin reading
/// a secret group they aren't in is audited (`group.read_as_org_admin`, at most once an hour per
/// group).
#[utoipa::path(
    get,
    path = "/v1/posts/{id}/comments",
    tag = "comments",
    operation_id = "listComments",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID."), CommentsQuery),
    responses(
        (status = 200, description = "A page of comments.", body = CommentsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `before`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<CommentsQuery>,
) -> Result<Json<CommentsPage>, ApiError> {
    let post = engagement::readable_post(&auth.db, &id, &auth.user).await?;
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let before = CommentCursor::decode(query.before.as_deref())
        .map_err(|_| ApiError::invalid("before", "This cursor isn't valid for this list."))?;
    let rows: Vec<CommentRow> = sqlx::query_as(LIST_SQL)
        .bind(post.id)
        .bind(before.map(|cursor| cursor.comment))
        .bind(limit + 1)
        .fetch_all(&auth.db)
        .await?;
    let total: i64 = sqlx::query_scalar(TOTAL_SQL)
        .bind(post.id)
        .fetch_one(&auth.db)
        .await?;
    let (mut rows, older_cursor) = page::split(rows, limit, |oldest: &CommentRow| CommentCursor {
        comment: oldest.id,
    });
    rows.reverse();
    let page = CommentsPage {
        items: present(&auth.db, rows, &post, &auth.user).await?,
        older_cursor,
        total,
    };
    groups::audit_reading(&auth, post.group_id, &post.facts, &post.actor).await;
    Ok(Json(page))
}

/// Write a comment
///
/// Comments on a post, or replies to a comment with `parentId`. For members of the post's
/// group who can read it, never in an archived group (`group_archived`). Replies are one level
/// deep: replying to a reply adds to its thread. With an `Idempotency-Key`, repeating the
/// request (same post, same thread, and the body the comment was first written with, even after
/// edits) returns that comment with `200` instead of commenting again, or `not_found` once it's
/// deleted; reusing the key for a different comment is `validation_failed` on
/// `Idempotency-Key`. Creating posts, comments and groups shares one limit: 20 a minute per
/// person.
#[utoipa::path(
    post,
    path = "/v1/posts/{id}/comments",
    tag = "comments",
    operation_id = "createComment",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The post's ID."),
        ("Idempotency-Key" = Option<String>, Header, description = "1 to 64 visible ASCII characters, unique per comment: repeating it returns the comment it created."),
    ),
    request_body = CreateCommentRequest,
    responses(
        (status = 201, description = "Commented.", body = Comment),
        (status = 200, description = "Already commented with this `Idempotency-Key` (same post and thread, same first body): that comment as it is now.", body = Comment),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read, or the comment this `Idempotency-Key` created has since been deleted.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the body, `parentId`, or an `Idempotency-Key` that's malformed or was used for a different comment.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    headers: HeaderMap,
    ApiJson(request): ApiJson<CreateCommentRequest>,
) -> Result<Response, ApiError> {
    let checked = check_body_in_background(request.body.clone()).await?;
    let key = posts::idempotency_key(&headers);
    // A post the caller can't read is a 404 before anything is said about the request.
    let post = engagement::readable_post(&auth.db, &id, &auth.user).await?;
    let earlier = match &key {
        Ok(Some(key)) => {
            commented_with(&auth, key, &post, request.parent_id, &request.body).await?
        }
        _ => Earlier::Nothing,
    };
    if let Earlier::Same(comment) = earlier {
        return Ok((StatusCode::OK, Json(comment)).into_response());
    }

    let mut tx = auth.db.begin().await?;
    let post = engagement::lock_post(&mut tx, post.id, &auth.user, |post| {
        Ok(policy::comment(&post.facts, &post.actor)?)
    })
    .await?;
    let key = key?;
    if matches!(earlier, Earlier::Different) {
        return Err(reused_key());
    }
    let (body, extracted) = checked?;
    let thread = match request.parent_id {
        Some(parent) => Some(thread_of(&mut tx, post.id, parent).await?),
        None => None,
    };
    state
        .rate_limiter()
        .check(&[(Limit::Create, rate_limit::user_key(auth.user.id))])?;
    let inserted: Option<Uuid> = sqlx::query_scalar(
        "insert into comments (id, post_id, parent_id, author_id, body, plain_text, \
             idempotency_key) \
         values ($1, $2, $3, $4, $5, $6, $7) on conflict (author_id, idempotency_key) do nothing \
         returning id",
    )
    .bind(Uuid::now_v7())
    .bind(post.id)
    .bind(thread)
    .bind(auth.user.id)
    .bind(&body)
    .bind(search::stored_text(&extracted.plain_text))
    .bind(key.as_deref())
    .fetch_optional(&mut *tx)
    .await?;
    let Some(comment_id) = inserted else {
        // A request with the same key got there first.
        drop(tx);
        let key = key.as_deref().unwrap_or_default();
        return match commented_with(&auth, key, &post, request.parent_id, &body).await? {
            Earlier::Same(comment) => Ok((StatusCode::OK, Json(comment)).into_response()),
            Earlier::Different => Err(reused_key()),
            Earlier::Nothing => Err(anyhow::anyhow!("the comment with this key vanished").into()),
        };
    };
    // Everyone the comment may tell is locked first, in one run in ID order, as removing sample
    // data locks people: the two can't wait for each other, and nobody is deleted meanwhile.
    let answered: Vec<Uuid> = thread.into_iter().chain(request.parent_id).collect();
    let replied_to = notifications::authors_of(&mut tx, post.id, &answered).await?;
    let followers = post_settings::followers(&mut tx, post.id).await?;
    let mut told = extracted.mentions.clone();
    told.extend(&replied_to);
    told.extend(&followers);
    told.push(post.author_id);
    notifications::lock_people(&mut tx, &told).await?;
    let mentioned = save_mentions(&mut tx, comment_id, &extracted.mentions).await?;
    notifications::comment_written(
        &mut tx,
        &NewComment {
            id: comment_id,
            post: post.id,
            post_author: post.author_id,
            author: auth.user.id,
            replied_to: &replied_to,
            mentions: &mentioned,
            followers: &followers,
        },
    )
    .await?;
    // Its author follows the post now, unless they've unfollowed or muted it.
    post_settings::follow_automatically(&mut tx, post.id, auth.user.id).await?;
    let created = Change::CommentCreated {
        comment_id,
        post_id: post.id,
        parent_id: thread,
        author_id: auth.user.id,
    };
    realtime::emit(&mut tx, [(Scope::Group(post.group_id), created)]).await?;
    let comment = load(&mut tx, comment_id, &post, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok((StatusCode::CREATED, Json(comment)).into_response())
}

/// A comment's replies
///
/// The replies to a comment the caller can read, oldest first, tombstones included in their
/// place. A comment a moderator removed still lists its replies. Replies have no replies of
/// their own, so for a reply the list is empty. An owner or admin reading a secret group they
/// aren't in is audited (`group.read_as_org_admin`, at most once an hour per group).
#[utoipa::path(
    get,
    path = "/v1/comments/{id}/replies",
    tag = "comments",
    operation_id = "listReplies",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID."), RepliesQuery),
    responses(
        (status = 200, description = "A page of replies.", body = RepliesPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such comment the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn replies(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<RepliesQuery>,
) -> Result<Json<RepliesPage>, ApiError> {
    let comment = engagement::readable_thread(&auth.db, &id, &auth.user).await?;
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = ReplyCursor::decode(query.cursor.as_deref())?;
    let rows: Vec<CommentRow> = sqlx::query_as(concat!(
        select_comments!(),
        "where c.parent_id = $1 and ",
        sql_comment_listed!("c"),
        " and c.id > coalesce($2::uuid, '00000000-0000-0000-0000-000000000000') \
         order by c.id limit $3"
    ))
    .bind(comment.id)
    .bind(cursor.map(|cursor| cursor.reply))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) = page::split(rows, limit, |last: &CommentRow| ReplyCursor {
        reply: last.id,
    });
    let page = RepliesPage {
        items: present(&auth.db, rows, &comment.post, &auth.user).await?,
        next_cursor,
    };
    let post = &comment.post;
    groups::audit_reading(&auth, post.group_id, &post.facts, &post.actor).await;
    Ok(Json(page))
}

/// Edit a comment
///
/// Replaces a comment's body; the earlier version is kept. For its author while they can read
/// the post, unless the group is archived (`group_archived`).
#[utoipa::path(
    patch,
    path = "/v1/comments/{id}",
    tag = "comments",
    operation_id = "updateComment",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID.")),
    request_body = UpdateCommentRequest,
    responses(
        (status = 200, description = "The edited comment.", body = Comment),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not the author.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<UpdateCommentRequest>,
) -> Result<Json<Comment>, ApiError> {
    let checked = check_body_in_background(request.body).await?;
    let mut tx = auth.db.begin().await?;
    let current =
        engagement::lock_comment(&mut tx, &id, &auth.user, CommentLock::Update, |comment| {
            let is_author = comment.by(&auth.user);
            Ok(policy::edit_comment(
                &comment.post.facts,
                &comment.post.actor,
                is_author,
            )?)
        })
        .await?;
    let (body, extracted) = checked?;
    if body != current.body {
        state
            .rate_limiter()
            .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
        sqlx::query(
            "insert into comment_revisions (id, comment_id, body, edited_by) \
             values ($1, $2, $3, $4)",
        )
        .bind(Uuid::now_v7())
        .bind(current.id)
        .bind(&current.body)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "update comments set body = $2, plain_text = $3, edited_at = now() where id = $1",
        )
        .bind(current.id)
        .bind(&body)
        .bind(search::stored_text(&extracted.plain_text))
        .execute(&mut *tx)
        .await?;
        let mentioned = save_mentions(&mut tx, current.id, &extracted.mentions).await?;
        notifications::comment_mentioned(
            &mut tx,
            current.id,
            current.post.id,
            auth.user.id,
            &mentioned,
        )
        .await?;
        let updated = Change::CommentUpdated {
            comment_id: current.id,
            post_id: current.post.id,
        };
        realtime::emit(&mut tx, [(Scope::Group(current.post.group_id), updated)]).await?;
    }
    let comment = load(&mut tx, current.id, &current.post, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(comment))
}

/// Delete a comment
///
/// Deletes a comment for everyone; deleting a top-level comment hides its replies too. For its
/// author, and the group's admins and moderators, even in an archived group. Deleting someone
/// else's comment is audited.
#[utoipa::path(
    delete,
    path = "/v1/comments/{id}",
    tag = "comments",
    operation_id = "deleteComment",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID.")),
    responses(
        (status = 204, description = "Deleted."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let comment =
        engagement::lock_comment(&mut tx, &id, &auth.user, CommentLock::Update, |comment| {
            let is_author = comment.by(&auth.user);
            Ok(policy::delete_comment(
                &comment.post.facts,
                &comment.post.actor,
                is_author,
            )?)
        })
        .await?;
    // Taking down someone else's comment is moderation, and counts as moderation does.
    let limit = if comment.by(&auth.user) {
        Limit::Edit
    } else {
        Limit::Moderate
    };
    state
        .rate_limiter()
        .check(&[(limit, rate_limit::user_key(auth.user.id))])?;
    delete_for_everyone(
        &mut tx,
        Deletion {
            comment: comment.id,
            post: comment.post.id,
            group: comment.post.group_id,
            by: auth.user.id,
            removed_by_moderator: false,
        },
    )
    .await?;
    if !comment.by(&auth.user) {
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::CommentRemoved,
                target_id: Some(comment.id),
                details: json!({
                    "postId": comment.post.id,
                    "groupId": comment.post.group_id,
                    "authorId": comment.author_id,
                }),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}

/// A comment being deleted for everyone.
pub(crate) struct Deletion {
    pub comment: Uuid,
    pub post: Uuid,
    pub group: Uuid,
    /// Who deletes it: its author, a group's admin or moderator, or a moderator deciding reports.
    pub by: Uuid,
    /// A moderator removed it after reports (Eltanin).
    pub removed_by_moderator: bool,
}

/// Deletes a comment for everyone, the one way comments are deleted: whoever can read its group
/// hears `comment.deleted`. A top-level comment's replies go with it, unless a moderator removed
/// it (`removed_by_moderator`): then it stays as a tombstone with its replies, and the event says
/// so. Call it holding the comment's row. Auditing someone else's deletion is the caller's.
pub(crate) async fn delete_for_everyone(
    conn: &mut PgConnection,
    deletion: Deletion,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update comments set deleted_at = now(), deleted_by = $2, removed_by_moderator = $3 \
         where id = $1",
    )
    .bind(deletion.comment)
    .bind(deletion.by)
    .bind(deletion.removed_by_moderator)
    .execute(&mut *conn)
    .await?;
    let deleted = Change::CommentDeleted {
        comment_id: deletion.comment,
        post_id: deletion.post,
        removed_by_moderator: deletion.removed_by_moderator,
    };
    realtime::emit(conn, [(Scope::Group(deletion.group), deleted)]).await
}
