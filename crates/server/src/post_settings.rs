//! Saving, following and muting posts (Alpheratz): each person's own settings for a post, never
//! shown to anyone else. See `docs/plans/2027-01-01-alpheratz-save-follow.md`.
//!
//! - **Saved** posts are listed in the person's Saved list, most recently saved first
//!   ([`list_saved`]), at most [`policy::MAX_SAVED`] of them.
//! - **Following** a post tells the person about its new comments; **muting** it tells them
//!   nothing at all (see [`crate::notifications`]). Both are one row of `post_subscriptions`, whose
//!   `state` is [`Subscription`]. Authors and commenters follow automatically
//!   ([`follow_automatically`]), unless they've chosen otherwise.
//! - The posts' viewer fields carry all three ([`for_posts`]), and deleting a post deletes its
//!   settings ([`forget_post`]).

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgExecutor};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::engagement;
use crate::groups;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::page::{self, Cursor};
use crate::policy::{self, sql_can_read_posts};
use crate::posts::{self, Post, PostRow, select_posts};

/// The caller's own settings for a post. Private to them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostSettings {
    /// In the caller's Saved list.
    pub saved: bool,
    /// The caller is told about new comments. Never true while muted.
    pub following: bool,
    /// The post tells the caller nothing, even mentions.
    pub muted: bool,
}

/// A page of the caller's saved posts.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SavedPostsPage {
    /// Most recently saved first.
    pub items: Vec<Post>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Saved list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SavedPostsQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of saved posts ends: its last save's ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedCursor {
    #[serde(rename = "s")]
    saved: Uuid,
}

impl Cursor for SavedCursor {}

/// How much a post tells a person: a `post_subscriptions` row's `state`. No row: not following.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Subscription {
    /// Told about new comments.
    Following,
    /// Told only what's addressed to them: replies to their comments, mentions, polls closing.
    Unfollowed,
    /// Told nothing.
    Muted,
}

impl Subscription {
    fn as_str(self) -> &'static str {
        match self {
            Self::Following => "following",
            Self::Unfollowed => "unfollowed",
            Self::Muted => "muted",
        }
    }
}

// What the rest of the server asks.

/// The caller `viewer`'s settings for each of `posts`, in one query. Every post is answered,
/// with no settings for those that have none.
pub(crate) async fn for_posts<'e>(
    db: impl PgExecutor<'e>,
    viewer: Uuid,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, PostSettings>, sqlx::Error> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, bool, Option<String>)> = sqlx::query_as(
        "select p.id, s.id is not null, sub.state \
         from unnest($2::uuid[]) as p (id) \
         left join saved_posts s on s.user_id = $1 and s.post_id = p.id \
         left join post_subscriptions sub on sub.post_id = p.id and sub.user_id = $1",
    )
    .bind(viewer)
    .bind(posts)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(post, saved, state)| {
            let settings = PostSettings {
                saved,
                following: state.as_deref() == Some(Subscription::Following.as_str()),
                muted: state.as_deref() == Some(Subscription::Muted.as_str()),
            };
            (post, settings)
        })
        .collect())
}

/// `person` follows `post`, which they've just written or commented on, unless they already
/// have a subscription to it: an unfollow or a mute sticks.
pub(crate) async fn follow_automatically(
    conn: &mut PgConnection,
    post: Uuid,
    person: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into post_subscriptions (post_id, user_id, state) values ($1, $2, 'following') \
         on conflict do nothing",
    )
    .bind(post)
    .bind(person)
    .execute(conn)
    .await
    .map(drop)
}

/// Everyone following `post`, who hears about its new comments.
pub(crate) async fn followers(
    conn: &mut PgConnection,
    post: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select user_id from post_subscriptions where post_id = $1 and state = 'following'",
    )
    .bind(post)
    .fetch_all(conn)
    .await
}

/// Deletes everyone's settings for `post`, which is being deleted: its saves and subscriptions.
pub(crate) async fn forget_post(conn: &mut PgConnection, post: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("delete from saved_posts where post_id = $1")
        .bind(post)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from post_subscriptions where post_id = $1")
        .bind(post)
        .execute(&mut *conn)
        .await
        .map(drop)
}

// Changing them.

/// One of the six changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Change {
    Save,
    Unsave,
    Follow,
    Unfollow,
    Mute,
    Unmute,
}

/// Makes `change` to the caller's settings for the post at path `id`, for anyone who can read it,
/// and answers with all three settings as they are then. The post and its group are held shared
/// (as for a reaction), so the change can't commit alongside the post's deletion.
async fn change(
    state: &AppState,
    auth: &AuthSession,
    id: &str,
    change: Change,
) -> Result<Json<PostSettings>, ApiError> {
    let id = engagement::parse_id(id)?;
    let mut tx = auth.db.begin().await?;
    let post = engagement::lock_post(&mut tx, id, &auth.user, |post| {
        Ok(policy::track_post(&post.facts, &post.actor)?)
    })
    .await?;
    state
        .rate_limiter()
        .check(&[(Limit::React, rate_limit::user_key(auth.user.id))])?;
    let me = auth.user.id;
    match change {
        Change::Save => save(&mut tx, post.id, me).await?,
        Change::Unsave => {
            sqlx::query("delete from saved_posts where user_id = $1 and post_id = $2")
                .bind(me)
                .bind(post.id)
                .execute(&mut *tx)
                .await?;
        }
        Change::Follow => subscribe(&mut tx, post.id, me, Subscription::Following).await?,
        Change::Mute => subscribe(&mut tx, post.id, me, Subscription::Muted).await?,
        Change::Unfollow => {
            // A muted post stays muted: muting already means not following.
            sqlx::query(
                "insert into post_subscriptions (post_id, user_id, state) values ($1, $2, $3) \
                 on conflict (post_id, user_id) do update \
                 set state = excluded.state, updated_at = now() \
                 where post_subscriptions.state = 'following'",
            )
            .bind(post.id)
            .bind(me)
            .bind(Subscription::Unfollowed.as_str())
            .execute(&mut *tx)
            .await?;
        }
        Change::Unmute => {
            // Back to what Beacon does on its own: following what you wrote or commented on.
            let unmuted = sqlx::query(
                "delete from post_subscriptions \
                 where post_id = $1 and user_id = $2 and state = 'muted'",
            )
            .bind(post.id)
            .bind(me)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if unmuted > 0 {
                sqlx::query(
                    "insert into post_subscriptions (post_id, user_id, state) \
                     select $1, $2, 'following' \
                     where exists (select 1 from posts where id = $1 and author_id = $2) \
                        or exists (select 1 from comments \
                                   where post_id = $1 and author_id = $2 and deleted_at is null) \
                     on conflict do nothing",
                )
                .bind(post.id)
                .bind(me)
                .execute(&mut *tx)
                .await?;
            }
        }
    }
    let settings = for_posts(&mut *tx, me, &[post.id])
        .await?
        .remove(&post.id)
        .unwrap_or_default();
    tx.commit().await?;
    Ok(Json(settings))
}

/// Saves `post` for `person`, unless they have it saved already (it keeps its place) or have
/// saved the most they can. Their own row is held while the saves are counted, so two saves at
/// once can't both pass the limit.
async fn save(conn: &mut PgConnection, post: Uuid, person: Uuid) -> Result<(), ApiError> {
    let saved: bool = sqlx::query_scalar(
        "select exists (select 1 from saved_posts where user_id = $1 and post_id = $2)",
    )
    .bind(person)
    .bind(post)
    .fetch_one(&mut *conn)
    .await?;
    if saved {
        return Ok(());
    }
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(person)
        .execute(&mut *conn)
        .await?;
    let count: i64 = sqlx::query_scalar("select count(*) from saved_posts where user_id = $1")
        .bind(person)
        .fetch_one(&mut *conn)
        .await?;
    policy::saved_limit(count)?;
    sqlx::query(
        "insert into saved_posts (id, user_id, post_id) values ($1, $2, $3) \
         on conflict (user_id, post_id) do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(person)
    .bind(post)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Sets `person`'s subscription to `post` to `state`.
async fn subscribe(
    conn: &mut PgConnection,
    post: Uuid,
    person: Uuid,
    state: Subscription,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into post_subscriptions (post_id, user_id, state) values ($1, $2, $3) \
         on conflict (post_id, user_id) do update \
         set state = excluded.state, updated_at = now() \
         where post_subscriptions.state <> excluded.state",
    )
    .bind(post)
    .bind(person)
    .bind(state.as_str())
    .execute(conn)
    .await
    .map(drop)
}

/// Save a post
///
/// Adds a post the caller can read to the top of their Saved list. Saving a saved post changes
/// nothing (it keeps its place). At most 5,000 saved posts (`saved_limit`). Private to the
/// caller. Saving, following and muting share the limit of reactions and votes: 120 a minute per
/// person.
#[utoipa::path(
    put,
    path = "/v1/posts/{id}/save",
    tag = "posts",
    operation_id = "savePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "Saved: the caller's settings for the post now.", body = PostSettings),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`saved_limit`: 5,000 posts saved already.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn save_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostSettings>, ApiError> {
    change(&state, &auth, &id, Change::Save).await
}

/// Remove a post from Saved
///
/// Takes a post out of the caller's Saved list; one that isn't saved changes nothing.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/save",
    tag = "posts",
    operation_id = "unsavePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "Not saved: the caller's settings for the post now.", body = PostSettings),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unsave_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostSettings>, ApiError> {
    change(&state, &auth, &id, Change::Unsave).await
}

/// Follow a post
///
/// The caller is told about the post's new comments and replies. Following a muted post unmutes
/// it. Writing a post or commenting on it follows it automatically.
#[utoipa::path(
    put,
    path = "/v1/posts/{id}/follow",
    tag = "posts",
    operation_id = "followPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "Following: the caller's settings for the post now.", body = PostSettings),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn follow_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostSettings>, ApiError> {
    change(&state, &auth, &id, Change::Follow).await
}

/// Unfollow a post
///
/// The caller is no longer told about the post's new comments, but still about replies to their
/// comments, mentions of them and polls they voted in closing. Commenting again doesn't follow it
/// again. A muted post stays muted.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/follow",
    tag = "posts",
    operation_id = "unfollowPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "Not following: the caller's settings for the post now.", body = PostSettings),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unfollow_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostSettings>, ApiError> {
    change(&state, &auth, &id, Change::Unfollow).await
}

/// Mute a post
///
/// The post tells the caller nothing at all, not even mentions, and the notifications it already
/// gave them are hidden until it's unmuted. It stays in their feeds.
#[utoipa::path(
    put,
    path = "/v1/posts/{id}/mute",
    tag = "posts",
    operation_id = "mutePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "Muted: the caller's settings for the post now.", body = PostSettings),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn mute_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostSettings>, ApiError> {
    change(&state, &auth, &id, Change::Mute).await
}

/// Unmute a post
///
/// The post may tell the caller about itself again, and the notifications it gave them show
/// again. They follow it again if they wrote it or have a comment on it; otherwise they don't.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/mute",
    tag = "posts",
    operation_id = "unmutePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "Not muted: the caller's settings for the post now.", body = PostSettings),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unmute_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostSettings>, ApiError> {
    change(&state, &auth, &id, Change::Unmute).await
}

// The Saved list.

/// Saved posts
///
/// The caller's saved posts, most recently saved first, paginated with `cursor` and `limit`.
/// Only those they can still read show: a post in a group they've left, or that became more
/// private, is left out until they can read it again. For the organisation's owners and admins,
/// a page with posts of a secret group they aren't in is audited as reading it
/// (`group.read_as_org_admin`, at most once an hour per group).
#[utoipa::path(
    get,
    path = "/v1/me/saved-posts",
    tag = "feeds",
    operation_id = "listSavedPosts",
    security(("session" = []), ("bearer" = [])),
    params(SavedPostsQuery),
    responses(
        (status = 200, description = "A page of saved posts.", body = SavedPostsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list_saved(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiQuery(query): ApiQuery<SavedPostsQuery>,
) -> Result<Json<SavedPostsPage>, ApiError> {
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = SavedCursor::decode(query.cursor.as_deref())?;
    // The page of saves, then their posts.
    let saves: Vec<(Uuid, Uuid)> = sqlx::query_as(concat!(
        "select s.id, s.post_id from saved_posts s join posts p on p.id = s.post_id \
         join groups g on g.id = p.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where s.user_id = $1 and p.deleted_at is null and ",
        sql_can_read_posts!("$4"),
        " and s.id < coalesce($2::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
         order by s.id desc limit $3"
    ))
    .bind(auth.user.id)
    .bind(cursor.map(|cursor| cursor.saved))
    .bind(limit + 1)
    .bind(policy::reads_every_group(auth.user.org_role))
    .fetch_all(&auth.db)
    .await?;
    let (saves, next_cursor) = page::split(saves, limit, |&(saved, _)| SavedCursor { saved });
    let ids: Vec<Uuid> = saves.iter().map(|&(_, post)| post).collect();
    // Checked again: the post may have been deleted, or the caller lost access, in between.
    let mut rows: Vec<PostRow> = sqlx::query_as(concat!(
        select_posts!(),
        "where p.id = any($2) and p.deleted_at is null and ",
        sql_can_read_posts!("$3")
    ))
    .bind(auth.user.id)
    .bind(&ids)
    .bind(policy::reads_every_group(auth.user.org_role))
    .fetch_all(&auth.db)
    .await?;
    // In the order they were saved, less any left out just now.
    rows.sort_by_key(|row| ids.iter().position(|id| *id == row.id()));
    let read = rows
        .iter()
        .map(|row| row.group(&auth.user))
        .collect::<Result<Vec<_>, _>>()?;
    let mut conn = auth.db.acquire().await?;
    let items = posts::into_posts(&mut conn, &state, rows, &auth.user).await?;
    drop(conn);
    // Whole posts: reading a secret group the caller isn't in, as its feed is.
    groups::audit_page_reading(&auth, &read).await;
    Ok(Json(SavedPostsPage { items, next_cursor }))
}
