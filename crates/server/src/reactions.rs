//! Reactions to posts, comments and chat messages: Beacon's seven, at most one per person on each,
//! and who reacted. Reacting follows the post: members who can read it react, everyone who can
//! read it sees the reactions (see [`crate::policy::react`]). Chat messages' endpoints are in
//! [`crate::chat::actions`], which uses the storage here.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use sqlx::PgExecutor;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::engagement::{
    self, CommentLock, PostReactionSummary, PostTarget, ReactionCounts, ReactionSummary,
    ReactionType,
};
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::page::{self, Cursor};
use crate::policy;
use crate::realtime::{self, Change, Scope};
use crate::users::UserSummary;

impl ReactionType {
    /// Every reaction, in display order. Clients show each with its emoji and label: like 👍,
    /// love ❤️, celebrate 🎉, thanks 🙏, insightful 💡, funny 😄, sad 😢.
    pub const ALL: [Self; 7] = [
        Self::Like,
        Self::Love,
        Self::Celebrate,
        Self::Thanks,
        Self::Insightful,
        Self::Funny,
        Self::Sad,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Like => "like",
            Self::Love => "love",
            Self::Celebrate => "celebrate",
            Self::Thanks => "thanks",
            Self::Insightful => "insightful",
            Self::Funny => "funny",
            Self::Sad => "sad",
        }
    }
}

impl TryFrom<String> for ReactionType {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        Self::ALL
            .into_iter()
            .find(|reaction| reaction.as_str() == value)
            .ok_or_else(|| format!("unknown reaction {value:?}"))
    }
}

impl ReactionCounts {
    fn add(&mut self, reaction: ReactionType, count: i64) {
        let slot = match reaction {
            ReactionType::Like => &mut self.like,
            ReactionType::Love => &mut self.love,
            ReactionType::Celebrate => &mut self.celebrate,
            ReactionType::Thanks => &mut self.thanks,
            ReactionType::Insightful => &mut self.insightful,
            ReactionType::Funny => &mut self.funny,
            ReactionType::Sad => &mut self.sad,
        };
        *slot += count;
    }
}

/// React to a post or comment. A different reaction replaces the caller's earlier one.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetReactionRequest {
    #[serde(rename = "type")]
    pub kind: ReactionType,
}

/// Someone who reacted.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Reactor {
    pub user: UserSummary,
    #[serde(rename = "type")]
    pub kind: ReactionType,
    /// When they reacted as they do now: changing the reaction counts as reacting again.
    #[serde(with = "time::serde::rfc3339")]
    pub reacted_at: OffsetDateTime,
}

/// A page of who reacted.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReactorsPage {
    /// Newest first.
    pub items: Vec<Reactor>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// "Who reacted" query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ReactorsQuery {
    /// Only people who reacted with this.
    #[serde(rename = "type")]
    #[param(value_type = Option<ReactionType>, inline)]
    pub kind: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

impl ReactorsQuery {
    /// The reaction asked for, if any; an empty `type` asks for none. Read as text, and checked
    /// only once the caller may read the target, so only readers hear what's wrong with it.
    fn kind(&self) -> Result<Option<ReactionType>, ApiError> {
        match self.kind.as_deref() {
            None | Some("") => Ok(None),
            Some(name) => ReactionType::try_from(name.to_owned())
                .map(Some)
                .map_err(|_| {
                    let names: Vec<&str> = ReactionType::ALL
                        .into_iter()
                        .map(ReactionType::as_str)
                        .collect();
                    ApiError::invalid("type", format!("Choose one of {}.", names.join(", ")))
                }),
        }
    }
}

/// Where a page of reactors ends: the last one's reaction time and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReactorCursor {
    #[serde(rename = "r", with = "page::moment")]
    reacted_at: OffsetDateTime,
    #[serde(rename = "u")]
    user: Uuid,
}

impl Cursor for ReactorCursor {}

#[derive(sqlx::FromRow)]
struct ReactorRow {
    #[sqlx(flatten)]
    user: UserSummary,
    #[sqlx(try_from = "String")]
    reaction: ReactionType,
    created_at: OffsetDateTime,
}

/// What reactions are on: each has its own table, and so its own static SQL.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum On {
    Post,
    Comment,
    /// A chat message (Bellatrix).
    Message,
}

impl On {
    /// Sets reaction `$3` for person `$2` on `$1`. Setting the reaction they have changes nothing.
    fn upsert(self) -> &'static str {
        match self {
            Self::Post => {
                "insert into post_reactions (post_id, user_id, reaction) values ($1, $2, $3) \
                 on conflict (post_id, user_id) do update \
                 set reaction = excluded.reaction, created_at = excluded.created_at \
                 where post_reactions.reaction <> excluded.reaction"
            }
            Self::Comment => {
                "insert into comment_reactions (comment_id, user_id, reaction) values ($1, $2, $3) \
                 on conflict (comment_id, user_id) do update \
                 set reaction = excluded.reaction, created_at = excluded.created_at \
                 where comment_reactions.reaction <> excluded.reaction"
            }
            Self::Message => {
                "insert into chat_reactions (message_id, user_id, reaction) values ($1, $2, $3) \
                 on conflict (message_id, user_id) do update \
                 set reaction = excluded.reaction, created_at = excluded.created_at \
                 where chat_reactions.reaction <> excluded.reaction"
            }
        }
    }

    /// Takes back person `$2`'s reaction on `$1`.
    fn delete(self) -> &'static str {
        match self {
            Self::Post => "delete from post_reactions where post_id = $1 and user_id = $2",
            Self::Comment => "delete from comment_reactions where comment_id = $1 and user_id = $2",
            Self::Message => "delete from chat_reactions where message_id = $1 and user_id = $2",
        }
    }

    /// How many of each reaction the targets `$1` have, and whether `$2` is among them.
    fn counts(self) -> &'static str {
        match self {
            Self::Post => {
                "select post_id, reaction, count(*), bool_or(user_id = $2) \
                 from post_reactions where post_id = any($1) group by post_id, reaction"
            }
            Self::Comment => {
                "select comment_id, reaction, count(*), bool_or(user_id = $2) \
                 from comment_reactions where comment_id = any($1) group by comment_id, reaction"
            }
            Self::Message => {
                "select message_id, reaction, count(*), bool_or(user_id = $2) \
                 from chat_reactions where message_id = any($1) group by message_id, reaction"
            }
        }
    }

    /// Who reacted to `$1`, newest first, after the cursor (`$2`, `$3`), `$4` of them; only
    /// those who reacted with `$5` when `typed`. Typed lists have statements of their own, so
    /// even a prepared statement's generic plan reads them from the `(target, reaction,
    /// created_at desc, user_id desc)` index. (A chat message's, at most 250 people, come from
    /// its primary key.)
    fn reactors(self, typed: bool) -> &'static str {
        macro_rules! reactors {
            ($table:literal, $target:literal, $only:literal) => {
                concat!(
                    "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, r.reaction, \
                            r.created_at \
                     from ",
                    $table,
                    " r join users u on u.id = r.user_id where r.",
                    $target,
                    " = $1 ",
                    $only,
                    " and (r.created_at, r.user_id) < (coalesce($2::timestamptz, 'infinity'), \
                           coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')) \
                     order by r.created_at desc, r.user_id desc limit $4"
                )
            };
        }
        match (self, typed) {
            (Self::Post, false) => reactors!("post_reactions", "post_id", ""),
            (Self::Post, true) => reactors!("post_reactions", "post_id", "and r.reaction = $5"),
            (Self::Comment, false) => reactors!("comment_reactions", "comment_id", ""),
            (Self::Comment, true) => {
                reactors!("comment_reactions", "comment_id", "and r.reaction = $5")
            }
            (Self::Message, false) => reactors!("chat_reactions", "message_id", ""),
            (Self::Message, true) => {
                reactors!("chat_reactions", "message_id", "and r.reaction = $5")
            }
        }
    }
}

/// The reactions to each of `targets`, as `viewer` sees them, in one query however many there
/// are. Targets nobody reacted to are left out: their summary is the default.
async fn summaries<'e>(
    db: impl PgExecutor<'e>,
    on: On,
    targets: &[Uuid],
    viewer: Uuid,
) -> Result<HashMap<Uuid, ReactionSummary>, ApiError> {
    if targets.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, String, i64, bool)> = sqlx::query_as(on.counts())
        .bind(targets)
        .bind(viewer)
        .fetch_all(db)
        .await?;
    let mut summaries: HashMap<Uuid, ReactionSummary> = HashMap::new();
    for (target, reaction, count, mine) in rows {
        let reaction = ReactionType::try_from(reaction).map_err(anyhow::Error::msg)?;
        let summary = summaries.entry(target).or_default();
        summary.counts.add(reaction, count);
        summary.total += count;
        if mine {
            summary.viewer_reaction = Some(reaction);
        }
    }
    Ok(summaries)
}

/// The reactions to each of `posts`, as `viewer` sees them, in one query.
pub(crate) async fn for_posts<'e>(
    db: impl PgExecutor<'e>,
    posts: &[Uuid],
    viewer: Uuid,
) -> Result<HashMap<Uuid, ReactionSummary>, ApiError> {
    summaries(db, On::Post, posts, viewer).await
}

/// The last people to react to each of the posts `$1`, at most `$2` a post, newest first, as
/// "Who reacted" lists them; public for the query plans test. Each post's walk of
/// `post_reactions_recent_idx` stops after `$2` entries, however many reacted.
pub const RECENT_SQL: &str = "\
    select r.post_id, u.id, u.display_name, u.job_title, u.department, u.photo_media_id \
    from unnest($1::uuid[]) as p (id) \
    cross join lateral ( \
        select post_id, user_id, created_at from post_reactions where post_id = p.id \
        order by created_at desc, user_id desc limit $2 \
    ) r \
    join users u on u.id = r.user_id \
    order by r.post_id, r.created_at desc, r.user_id desc";

/// The last people to react to each of `posts` (see [`RECENT_SQL`]), in one query however many
/// there are. Posts nobody reacted to are left out.
pub(crate) async fn recent_for_posts<'e>(
    db: impl PgExecutor<'e>,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, Vec<UserSummary>>, sqlx::Error> {
    engagement::faces(db, RECENT_SQL, posts).await
}

/// The reactions to each of `comments`, as `viewer` sees them, in one query.
pub(crate) async fn for_comments<'e>(
    db: impl PgExecutor<'e>,
    comments: &[Uuid],
    viewer: Uuid,
) -> Result<HashMap<Uuid, ReactionSummary>, ApiError> {
    summaries(db, On::Comment, comments, viewer).await
}

/// The reactions to each of `messages`, as `viewer` sees them, in one query (by the primary key).
/// Pass the nil ID for nobody's own, as realtime events carry them.
pub(crate) async fn for_messages<'e>(
    db: impl PgExecutor<'e>,
    messages: &[Uuid],
    viewer: Uuid,
) -> Result<HashMap<Uuid, ReactionSummary>, ApiError> {
    summaries(db, On::Message, messages, viewer).await
}

/// The reactions people have on messages, for each `(message, person)` pair asked about that
/// has one, in one query by the primary key: what `message.own_reaction.changed` carries.
pub(crate) async fn own_on_messages<'e>(
    db: impl PgExecutor<'e>,
    pairs: &[(Uuid, Uuid)],
) -> Result<HashMap<(Uuid, Uuid), ReactionType>, ApiError> {
    if pairs.is_empty() {
        return Ok(HashMap::new());
    }
    let (messages, people): (Vec<Uuid>, Vec<Uuid>) = pairs.iter().copied().unzip();
    let rows: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "select r.message_id, r.user_id, r.reaction \
         from unnest($1::uuid[], $2::uuid[]) as p (message_id, user_id) \
         join chat_reactions r on r.message_id = p.message_id and r.user_id = p.user_id",
    )
    .bind(&messages)
    .bind(&people)
    .fetch_all(db)
    .await?;
    let mut own = HashMap::with_capacity(rows.len());
    for (message, person, reaction) in rows {
        let reaction = ReactionType::try_from(reaction).map_err(anyhow::Error::msg)?;
        own.insert((message, person), reaction);
    }
    Ok(own)
}

/// Sets (`Some`) or takes back (`None`) `user`'s reaction on `target`: whether anything changed
/// (setting the reaction they have, or taking back none, changes nothing).
pub(crate) async fn write(
    conn: &mut sqlx::PgConnection,
    on: On,
    target: Uuid,
    user: Uuid,
    reaction: Option<ReactionType>,
) -> Result<bool, sqlx::Error> {
    let result = match reaction {
        Some(reaction) => {
            sqlx::query(on.upsert())
                .bind(target)
                .bind(user)
                .bind(reaction.as_str())
                .execute(&mut *conn)
                .await?
        }
        None => {
            sqlx::query(on.delete())
                .bind(target)
                .bind(user)
                .execute(&mut *conn)
                .await?
        }
    };
    Ok(result.rows_affected() > 0)
}

/// Sets (`Some`) or takes back (`None`) the caller's reaction on `target`, in the caller's
/// transaction, returning the target's reactions afterwards. Counts against the caller's limit
/// of 120 reactions and votes a minute. When a reaction changed, the post's group hears of it
/// (`reactions.changed`).
async fn change(
    state: &AppState,
    auth: &AuthSession,
    conn: &mut sqlx::PgConnection,
    on: On,
    post: &PostTarget,
    target: Uuid,
    reaction: Option<ReactionType>,
) -> Result<ReactionSummary, ApiError> {
    state
        .rate_limiter()
        .check(&[(Limit::React, rate_limit::user_key(auth.user.id))])?;
    let changed = write(&mut *conn, on, target, auth.user.id, reaction).await?;
    if changed {
        let changed = Change::ReactionsChanged {
            post_id: post.id,
            comment_id: (on == On::Comment).then_some(target),
        };
        realtime::emit(&mut *conn, [(Scope::Group(post.group_id), changed)]).await?;
    }
    Ok(summaries(&mut *conn, on, &[target], auth.user.id)
        .await?
        .remove(&target)
        .unwrap_or_default())
}

/// Who reacted to `target`, which the caller may read, a page as `query` asks.
pub(crate) async fn reactors<'e>(
    db: impl PgExecutor<'e>,
    on: On,
    target: Uuid,
    query: &ReactorsQuery,
) -> Result<ReactorsPage, ApiError> {
    let kind = query.kind()?;
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = ReactorCursor::decode(query.cursor.as_deref())?;
    let mut select = sqlx::query_as(on.reactors(kind.is_some()))
        .bind(target)
        .bind(cursor.as_ref().map(|cursor| cursor.reacted_at))
        .bind(cursor.as_ref().map(|cursor| cursor.user))
        .bind(limit + 1);
    if let Some(kind) = kind {
        select = select.bind(kind.as_str());
    }
    let rows: Vec<ReactorRow> = select.fetch_all(db).await?;
    let (rows, next_cursor) = page::split(rows, limit, |last: &ReactorRow| ReactorCursor {
        reacted_at: last.created_at,
        user: last.user.id,
    });
    Ok(ReactorsPage {
        items: rows
            .into_iter()
            .map(|row| Reactor {
                user: row.user,
                kind: row.reaction,
                reacted_at: row.created_at,
            })
            .collect(),
        next_cursor,
    })
}

/// No page of who reacted, for a target that shows no reactions (a deleted chat message), once
/// `query` is checked as [`reactors`] checks it.
pub(crate) fn nobody(query: &ReactorsQuery) -> Result<ReactorsPage, ApiError> {
    query.kind()?;
    page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    ReactorCursor::decode(query.cursor.as_deref())?;
    Ok(ReactorsPage {
        items: Vec::new(),
        next_cursor: None,
    })
}

/// React to a post
///
/// Sets the caller's reaction, replacing any other they had on the post. For members of the
/// post's group who can read it, unless the group is archived (`group_archived`). Reactions and
/// votes share one limit: 120 a minute per person.
#[utoipa::path(
    put,
    path = "/v1/posts/{id}/reaction",
    tag = "reactions",
    operation_id = "setPostReaction",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    request_body = SetReactionRequest,
    responses(
        (status = 200, description = "The post's reactions now, with the last people to react.", body = PostReactionSummary),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set_on_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<SetReactionRequest>,
) -> Result<Json<PostReactionSummary>, ApiError> {
    on_post(&state, &auth, &id, Some(request.kind)).await
}

/// Take back a reaction to a post
///
/// Removes the caller's reaction, if they have one. For whoever may react to the post.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/reaction",
    tag = "reactions",
    operation_id = "deletePostReaction",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The post's reactions now, with the last people to react.", body = PostReactionSummary),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove_from_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PostReactionSummary>, ApiError> {
    on_post(&state, &auth, &id, None).await
}

/// Sets or takes back the caller's reaction on the post at path `id`, answering with its
/// reactions and its last reactors as they are after the change, read in the same transaction,
/// so they agree with the `reactions.changed` it emits.
async fn on_post(
    state: &AppState,
    auth: &AuthSession,
    id: &str,
    reaction: Option<ReactionType>,
) -> Result<Json<PostReactionSummary>, ApiError> {
    let id = engagement::parse_id(id)?;
    let mut tx = auth.db.begin().await?;
    let post = engagement::lock_post(&mut tx, id, &auth.user, |post| {
        Ok(policy::react(&post.facts, &post.actor)?)
    })
    .await?;
    let summary = change(state, auth, &mut tx, On::Post, &post, post.id, reaction).await?;
    let recent = if summary.total > 0 {
        recent_for_posts(&mut *tx, &[post.id])
            .await?
            .remove(&post.id)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(PostReactionSummary { summary, recent }))
}

/// Who reacted to a post
///
/// Everyone who reacted to a post the caller can read, newest first, optionally only those who
/// reacted with `type`. People deactivated since are still listed.
#[utoipa::path(
    get,
    path = "/v1/posts/{id}/reactions",
    tag = "reactions",
    operation_id = "listPostReactions",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID."), ReactorsQuery),
    responses(
        (status = 200, description = "A page of who reacted.", body = ReactorsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `type`, `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list_for_post(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<ReactorsQuery>,
) -> Result<Json<ReactorsPage>, ApiError> {
    let post = engagement::readable_post(&auth.db, &id, &auth.user).await?;
    Ok(Json(reactors(&auth.db, On::Post, post.id, &query).await?))
}

/// React to a comment
///
/// Sets the caller's reaction, replacing any other they had on the comment. For members of the
/// post's group who can read it, unless the group is archived (`group_archived`). Reactions and
/// votes share one limit: 120 a minute per person.
#[utoipa::path(
    put,
    path = "/v1/comments/{id}/reaction",
    tag = "reactions",
    operation_id = "setCommentReaction",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID.")),
    request_body = SetReactionRequest,
    responses(
        (status = 200, description = "The comment's reactions now.", body = ReactionSummary),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such comment the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set_on_comment(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<SetReactionRequest>,
) -> Result<Json<ReactionSummary>, ApiError> {
    on_comment(&state, &auth, &id, Some(request.kind)).await
}

/// Take back a reaction to a comment
///
/// Removes the caller's reaction, if they have one. For whoever may react to the comment.
#[utoipa::path(
    delete,
    path = "/v1/comments/{id}/reaction",
    tag = "reactions",
    operation_id = "deleteCommentReaction",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID.")),
    responses(
        (status = 200, description = "The comment's reactions now.", body = ReactionSummary),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such comment the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove_from_comment(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<ReactionSummary>, ApiError> {
    on_comment(&state, &auth, &id, None).await
}

async fn on_comment(
    state: &AppState,
    auth: &AuthSession,
    id: &str,
    reaction: Option<ReactionType>,
) -> Result<Json<ReactionSummary>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let comment =
        engagement::lock_comment(&mut tx, id, &auth.user, CommentLock::Share, |comment| {
            Ok(policy::react(&comment.post.facts, &comment.post.actor)?)
        })
        .await?;
    let summary = change(
        state,
        auth,
        &mut tx,
        On::Comment,
        &comment.post,
        comment.id,
        reaction,
    )
    .await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(summary))
}

/// Who reacted to a comment
///
/// Everyone who reacted to a comment the caller can read, newest first, optionally only those
/// who reacted with `type`. People deactivated since are still listed.
#[utoipa::path(
    get,
    path = "/v1/comments/{id}/reactions",
    tag = "reactions",
    operation_id = "listCommentReactions",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID."), ReactorsQuery),
    responses(
        (status = 200, description = "A page of who reacted.", body = ReactorsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such comment the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `type`, `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list_for_comment(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<ReactorsQuery>,
) -> Result<Json<ReactorsPage>, ApiError> {
    let comment = engagement::readable_comment(&auth.db, &id, &auth.user).await?;
    Ok(Json(
        reactors(&auth.db, On::Comment, comment.id, &query).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reactions_are_named_in_display_order() {
        let names: Vec<&str> = ReactionType::ALL
            .into_iter()
            .map(ReactionType::as_str)
            .collect();

        assert_eq!(
            names,
            [
                "like",
                "love",
                "celebrate",
                "thanks",
                "insightful",
                "funny",
                "sad"
            ]
        );
        for reaction in ReactionType::ALL {
            let json = serde_json::to_value(reaction).unwrap();
            assert_eq!(json, reaction.as_str());
            assert_eq!(
                ReactionType::try_from(reaction.as_str().to_owned()),
                Ok(reaction)
            );
        }
        assert!(ReactionType::try_from("angry".to_owned()).is_err());
    }

    #[test]
    fn summaries_always_list_all_seven_counts() {
        let mut summary = ReactionSummary::default();
        summary.counts.add(ReactionType::Sad, 2);

        let json = serde_json::to_value(summary).unwrap();

        assert_eq!(
            json,
            serde_json::json!({
                "counts": {"like": 0, "love": 0, "celebrate": 0, "thanks": 0, "insightful": 0,
                           "funny": 0, "sad": 2},
                "total": 0,
                "viewerReaction": null,
            })
        );
    }

    #[test]
    fn a_posts_summary_is_the_counts_and_its_faces_side_by_side() {
        let mut summary = ReactionSummary::default();
        summary.counts.add(ReactionType::Like, 1);
        summary.total = 1;
        summary.viewer_reaction = Some(ReactionType::Like);
        let ada = UserSummary {
            id: Uuid::nil(),
            display_name: "Ada".to_owned(),
            job_title: None,
            department: None,
            photo: None,
        };

        let json = serde_json::to_value(PostReactionSummary {
            summary,
            recent: vec![ada],
        })
        .unwrap();

        assert_eq!(
            json,
            serde_json::json!({
                "counts": {"like": 1, "love": 0, "celebrate": 0, "thanks": 0, "insightful": 0,
                           "funny": 0, "sad": 0},
                "total": 1,
                "viewerReaction": "like",
                "recent": [{"id": Uuid::nil(), "displayName": "Ada", "jobTitle": null,
                            "department": null, "photo": null}],
            })
        );
    }
}
