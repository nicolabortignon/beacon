//! Who has seen each post. Clients report the posts people have seen; everyone who can read a
//! post sees how many others have seen it (`Post.seenCount`), and its author and the group's
//! admins and moderators see who. A view counts once per person, never for the post's own
//! author, and only for a post the person can read: anything else in a report is ignored
//! without a word, so reports reveal nothing.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use sqlx::PgExecutor;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::engagement;
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::page::{self, Cursor};
use crate::policy;
use crate::realtime::{self, Change, Scope};
use crate::users::UserSummary;

/// Most posts one report may name.
pub const MAX_POST_IDS: usize = 50;

/// Posts the caller has seen.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SeenPostsRequest {
    /// 1 to 50 post IDs. Posts the caller can't read, and their own, are ignored.
    pub post_ids: Vec<Uuid>,
}

/// Someone who has seen a post.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SeenByEntry {
    pub user: UserSummary,
    /// When they first saw it.
    #[serde(with = "time::serde::rfc3339")]
    pub seen_at: OffsetDateTime,
}

/// A page of who has seen a post.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SeenByPage {
    /// Newest first.
    pub items: Vec<SeenByEntry>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// Everyone who has seen the post.
    pub total: i64,
}

/// "Seen by" query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SeenByQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of viewers ends: the last one's time and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SeenCursor {
    #[serde(rename = "s", with = "page::moment")]
    seen_at: OffsetDateTime,
    #[serde(rename = "u")]
    user: Uuid,
}

impl Cursor for SeenCursor {}

#[derive(sqlx::FromRow)]
struct SeenRow {
    #[sqlx(flatten)]
    user: UserSummary,
    seen_at: OffsetDateTime,
}

/// How many people have seen each of `posts`, in one query. Posts nobody has seen are left
/// out.
pub(crate) async fn counts<'e>(
    db: impl PgExecutor<'e>,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, i64>, sqlx::Error> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, i64)> = sqlx::query_as(
        "select post_id, count(*) from post_views where post_id = any($1) group by post_id",
    )
    .bind(posts)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

/// The last people to see each of the posts `$1`, at most `$2` a post, newest first, as "Seen
/// by" lists them; public for the query plans test. Each post's walk of
/// `post_views_recent_idx` stops after `$2` entries, however many have seen it.
pub const RECENT_SQL: &str = "\
    select v.post_id, u.id, u.display_name, u.job_title, u.department, u.photo_media_id \
    from unnest($1::uuid[]) as p (id) \
    cross join lateral ( \
        select post_id, user_id, seen_at from post_views where post_id = p.id \
        order by seen_at desc, user_id desc limit $2 \
    ) v \
    join users u on u.id = v.user_id \
    order by v.post_id, v.seen_at desc, v.user_id desc";

/// The last people to see each of `posts` (see [`RECENT_SQL`]), in one query however many
/// there are. Posts nobody has seen are left out. Only for posts whose viewers the caller may
/// see ([`policy::see_seen_by`]).
pub(crate) async fn recent_for_posts<'e>(
    db: impl PgExecutor<'e>,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, Vec<UserSummary>>, sqlx::Error> {
    engagement::faces(db, RECENT_SQL, posts).await
}

/// Report posts as seen
///
/// Records that the caller has seen each post they can read and didn't write, once; everything
/// else is ignored without a word. Clients report a post when at least half of it has been on
/// screen for a second, or when its page opens, in batches. Limited to 60 reports a minute per
/// person.
#[utoipa::path(
    post,
    path = "/v1/post-views",
    tag = "views",
    operation_id = "reportPostViews",
    security(("session" = []), ("bearer" = [])),
    request_body = SeenPostsRequest,
    responses(
        (status = 204, description = "Recorded, or ignored."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: not 1 to 50 post IDs.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn report(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<SeenPostsRequest>,
) -> Result<StatusCode, ApiError> {
    if !(1..=MAX_POST_IDS).contains(&request.post_ids.len()) {
        return Err(ApiError::invalid("postIds", "Send 1 to 50 post IDs."));
    }
    state
        .rate_limiter()
        .check(&[(Limit::ViewReport, rate_limit::user_key(auth.user.id))])?;
    let mut ids = request.post_ids;
    ids.sort_unstable();
    ids.dedup();
    let posts = engagement::load_posts(&auth.db, &ids, &auth.user).await?;
    let counted: Vec<Uuid> = posts
        .iter()
        .filter(|post| policy::view_counts(&post.facts, &post.actor, post.by(&auth.user)))
        .map(|post| post.id)
        .collect();
    let group_of: HashMap<Uuid, Uuid> = posts.iter().map(|post| (post.id, post.group_id)).collect();
    if !counted.is_empty() {
        let mut tx = auth.db.begin().await?;
        // A post can be deleted outright meanwhile (removing sample data does that), so keep
        // the ones still there from going until this commits, and skip the rest, as posts that
        // never were are skipped. In ID order, like every report, so two reports can't wait for
        // each other.
        let present: Vec<Uuid> =
            sqlx::query_scalar("select id from posts where id = any($1) order by id for key share")
                .bind(&counted)
                .fetch_all(&mut *tx)
                .await?;
        if !present.is_empty() {
            let first_seen: Vec<Uuid> = sqlx::query_scalar(
                "insert into post_views (post_id, user_id) \
                 select id, $2 from unnest($1::uuid[]) as seen (id) order by id \
                 on conflict do nothing returning post_id",
            )
            .bind(&present)
            .bind(auth.user.id)
            .fetch_all(&mut *tx)
            .await?;
            // Each post's group hears that it was seen by one more (`seen.changed`).
            let changes = first_seen.into_iter().filter_map(|post_id| {
                let group = group_of.get(&post_id)?;
                Some((Scope::Group(*group), Change::SeenChanged { post_id }))
            });
            realtime::emit(&mut tx, changes).await?;
        }
        tx.commit().await?;
        state.realtime().wake();
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Who has seen a post
///
/// Everyone who has seen a post, newest first, with when they first saw it. For the post's
/// author and the group's admins and moderators; everyone else who can read the post sees only
/// `seenCount`. People deactivated since are still listed.
#[utoipa::path(
    get,
    path = "/v1/posts/{id}/seen-by",
    tag = "views",
    operation_id = "listPostViewers",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID."), SeenByQuery),
    responses(
        (status = 200, description = "A page of who has seen the post.", body = SeenByPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not the author, or an admin or moderator of the group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn seen_by(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<SeenByQuery>,
) -> Result<Json<SeenByPage>, ApiError> {
    let post = engagement::readable_post(&auth.db, &id, &auth.user).await?;
    policy::see_seen_by(&post.facts, &post.actor, post.by(&auth.user))?;
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = SeenCursor::decode(query.cursor.as_deref())?;
    let rows: Vec<SeenRow> = sqlx::query_as(
        "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, v.seen_at \
         from post_views v join users u on u.id = v.user_id \
         where v.post_id = $1 \
           and (v.seen_at, v.user_id) < (coalesce($2::timestamptz, 'infinity'), \
                coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')) \
         order by v.seen_at desc, v.user_id desc limit $4",
    )
    .bind(post.id)
    .bind(cursor.as_ref().map(|cursor| cursor.seen_at))
    .bind(cursor.as_ref().map(|cursor| cursor.user))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let total: i64 = sqlx::query_scalar("select count(*) from post_views where post_id = $1")
        .bind(post.id)
        .fetch_one(&auth.db)
        .await?;
    let (rows, next_cursor) = page::split(rows, limit, |last: &SeenRow| SeenCursor {
        seen_at: last.seen_at,
        user: last.user.id,
    });
    Ok(Json(SeenByPage {
        items: rows
            .into_iter()
            .map(|row| SeenByEntry {
                user: row.user,
                seen_at: row.seen_at,
            })
            .collect(),
        next_cursor,
        total,
    }))
}
