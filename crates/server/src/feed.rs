//! Feeds: the home feed (posts in the caller's groups) with its "seen" marker, a group's posts,
//! and a hashtag's posts. All are newest first, paginated by post ID, so new posts never shift
//! later pages.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content;
use crate::db;
use crate::groups;
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::page::{self, Cursor};
use crate::policy::{self, sql_can_read_posts, sql_group_live};
use crate::posts::{self, Post, PostRow, select_posts};

/// Feed query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct FeedQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

impl FeedQuery {
    fn page(&self) -> Result<(i64, Option<PostCursor>), ApiError> {
        Ok((
            page::limit(self.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?,
            PostCursor::decode(self.cursor.as_deref())?,
        ))
    }
}

/// Where a page of posts ends: the last post's ID.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PostCursor {
    #[serde(rename = "p")]
    post: Uuid,
}

impl Cursor for PostCursor {}

fn post_cursor(row: &PostRow) -> PostCursor {
    PostCursor { post: row.id() }
}

/// A page of the home feed.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct FeedPage {
    /// Newest first.
    pub items: Vec<Post>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// The newest post the caller had seen before this request (see `POST /feed/seen`).
    /// Clients mark "New since you last looked" above the first post at or below it.
    #[schema(required = true)]
    pub seen_post_id: Option<Uuid>,
}

/// Home feed
///
/// Posts in every group the caller is a member of, newest first, paginated with `cursor` and
/// `limit`. `seenPostId` is the caller's marker from before this request.
#[utoipa::path(
    get,
    path = "/v1/feed",
    tag = "feeds",
    operation_id = "getHomeFeed",
    security(("session" = []), ("bearer" = [])),
    params(FeedQuery),
    responses(
        (status = 200, description = "A page of the home feed.", body = FeedPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn home(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiQuery(query): ApiQuery<FeedQuery>,
) -> Result<Json<FeedPage>, ApiError> {
    let (limit, cursor) = query.page()?;
    let seen_post_id: Option<Uuid> =
        sqlx::query_scalar("select seen_post_id from feed_markers where user_id = $1")
            .bind(auth.user.id)
            .fetch_optional(&auth.db)
            .await?;
    let rows = sqlx::query_as::<_, PostRow>(concat!(
        select_posts!(),
        "where vm.user_id is not null and p.deleted_at is null and ",
        sql_group_live!(),
        " and p.id < coalesce($2::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
         order by p.id desc limit $3"
    ))
    .bind(auth.user.id)
    .bind(cursor.map(|cursor| cursor.post))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) = page::split(rows, limit, post_cursor);
    let mut conn = auth.db.acquire().await?;
    Ok(Json(FeedPage {
        items: posts::into_posts(&mut conn, &state, rows, &auth.user).await?,
        next_cursor,
        seen_post_id,
    }))
}

/// How far down the home feed the caller has looked.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeedSeenRequest {
    /// The newest post the caller has been shown.
    pub post_id: Uuid,
}

/// Mark the home feed seen
///
/// Moves the caller's "seen" marker to a post they can read. It only moves forward: an older
/// post leaves it where it is.
#[utoipa::path(
    post,
    path = "/v1/feed/seen",
    tag = "feeds",
    operation_id = "markFeedSeen",
    security(("session" = []), ("bearer" = [])),
    request_body = FeedSeenRequest,
    responses(
        (status = 204, description = "Marked."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a post in a closed group the caller isn't in (unless they're an owner or admin of the organisation).", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can see.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn seen(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<FeedSeenRequest>,
) -> Result<StatusCode, ApiError> {
    posts::load(&auth.db, request.post_id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .readable_by(&auth.user)?;
    let marker: Option<Uuid> =
        sqlx::query_scalar("select seen_post_id from feed_markers where user_id = $1")
            .bind(auth.user.id)
            .fetch_optional(&auth.db)
            .await?;
    if marker.is_some_and(|marker| marker >= request.post_id) {
        // The marker only moves forward: this changes nothing, and costs nothing.
        return Ok(StatusCode::NO_CONTENT);
    }
    state
        .rate_limiter()
        .check(&[(Limit::MarkRead, rate_limit::user_key(auth.user.id))])?;
    sqlx::query(
        "insert into feed_markers (user_id, seen_post_id) values ($1, $2) \
         on conflict (user_id) do update \
         set seen_post_id = excluded.seen_post_id, updated_at = now() \
         where feed_markers.seen_post_id < excluded.seen_post_id",
    )
    .bind(auth.user.id)
    .bind(request.post_id)
    .execute(&auth.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A page of a group's posts.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupPostsPage {
    /// The group's pinned posts, most recently pinned first: on the first page only.
    pub pinned: Vec<Post>,
    /// The other posts, newest first.
    pub items: Vec<Post>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// A group's posts
///
/// Posts in a group the caller may read. The first page (without `cursor`) also carries the
/// pinned posts, which `items` leaves out. An owner or admin reading a secret group they aren't
/// in is audited (`group.read_as_org_admin`, at most once an hour per group).
#[utoipa::path(
    get,
    path = "/v1/groups/{id}/posts",
    tag = "feeds",
    operation_id = "listGroupPosts",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID."), FeedQuery),
    responses(
        (status = 200, description = "A page of the group's posts.", body = GroupPostsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a closed group the caller isn't in, unless they're an owner or admin of the organisation.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn group(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<FeedQuery>,
) -> Result<Json<GroupPostsPage>, ApiError> {
    let group = groups::visible(&auth, &id).await?;
    let (facts, actor) = (group.facts(), group.actor(auth.user.org_role)?);
    policy::read_posts(&facts, &actor)?;
    let (limit, cursor) = query.page()?;
    let pinned = match cursor {
        Some(_) => Vec::new(),
        None => {
            sqlx::query_as::<_, PostRow>(concat!(
                select_posts!(),
                "where p.group_id = $2 and p.deleted_at is null and p.pinned_at is not null \
                 order by p.pinned_at desc, p.id desc"
            ))
            .bind(auth.user.id)
            .bind(group.id)
            .fetch_all(&auth.db)
            .await?
        }
    };
    let rows = sqlx::query_as::<_, PostRow>(concat!(
        select_posts!(),
        "where p.group_id = $2 and p.deleted_at is null and p.pinned_at is null \
           and p.id < coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
         order by p.id desc limit $4"
    ))
    .bind(auth.user.id)
    .bind(group.id)
    .bind(cursor.map(|cursor| cursor.post))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) = page::split(rows, limit, post_cursor);
    // One snapshot for both lists, rather than one each (see `engagement::for_posts`).
    let mut snapshot = auth.db.begin_with(db::READ_SNAPSHOT).await?;
    let page = GroupPostsPage {
        pinned: posts::into_posts(&mut snapshot, &state, pinned, &auth.user).await?,
        items: posts::into_posts(&mut snapshot, &state, rows, &auth.user).await?,
        next_cursor,
    };
    snapshot.commit().await?;
    groups::audit_reading(&auth, group.id, &facts, &actor).await;
    Ok(Json(page))
}

/// A page of a hashtag's posts.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HashtagPostsPage {
    /// The hashtag, normalised: NFC, lowercase, without `#`.
    #[schema(example = "launch")]
    pub tag: String,
    /// Newest first.
    pub items: Vec<Post>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// A hashtag's posts
///
/// Posts with a hashtag that the caller may read, newest first. The tag is normalised, so
/// `Launch` and `launch` are the same; a leading `#` is optional. For the organisation's owners
/// and admins, a page with posts of a secret group they aren't in is audited as reading it
/// (`group.read_as_org_admin`, at most once an hour per group).
#[utoipa::path(
    get,
    path = "/v1/hashtags/{tag}/posts",
    tag = "feeds",
    operation_id = "listHashtagPosts",
    security(("session" = []), ("bearer" = [])),
    params(("tag" = String, Path, description = "The hashtag, with or without `#`."), FeedQuery),
    responses(
        (status = 200, description = "A page of posts.", body = HashtagPostsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: not a hashtag.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn hashtag(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(tag): Path<String>,
    ApiQuery(query): ApiQuery<FeedQuery>,
) -> Result<Json<HashtagPostsPage>, ApiError> {
    let typed = tag.strip_prefix('#').unwrap_or(&tag);
    let tag = content::normalise_hashtag(typed).ok_or(ApiError::NotFound)?;
    let (limit, cursor) = query.page()?;
    // The cursor bounds h.post_id, not p.id, so the (tag, post_id) index starts at it rather
    // than reading every newer post with the tag first.
    let rows = sqlx::query_as::<_, PostRow>(concat!(
        select_posts!(),
        "join post_hashtags h on h.post_id = p.id and h.tag = $2 \
         where p.deleted_at is null and ",
        sql_can_read_posts!("$5"),
        " and h.post_id < coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
         order by p.id desc limit $4"
    ))
    .bind(auth.user.id)
    .bind(&tag)
    .bind(cursor.map(|cursor| cursor.post))
    .bind(limit + 1)
    .bind(policy::reads_every_group(auth.user.org_role))
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) = page::split(rows, limit, post_cursor);
    let read = rows
        .iter()
        .map(|row| row.group(&auth.user))
        .collect::<Result<Vec<_>, _>>()?;
    let mut conn = auth.db.acquire().await?;
    let items = posts::into_posts(&mut conn, &state, rows, &auth.user).await?;
    drop(conn);
    // Whole posts: reading a secret group the caller isn't in, as its feed is.
    groups::audit_page_reading(&auth, &read).await;
    Ok(Json(HashtagPostsPage {
        tag,
        items,
        next_cursor,
    }))
}
