//! Polls. A poll is created with its post, whose body is the question, and never changes after
//! that, except for closing. Members who can read the post vote, change and withdraw their votes
//! while it's open; results and voters are visible to everyone who can read the post, at any
//! time. The post's author and the group's admins and moderators can close it early.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::{Duration, OffsetDateTime};
use unicode_normalization::UnicodeNormalization;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::engagement::{self, Poll, PollInput, PollOption, PollViewer, PostTarget};
use crate::http::{ApiError, ApiJson, ApiQuery, FieldError, Problem};
use crate::notifications;
use crate::page::{self, Cursor};
use crate::policy;
use crate::posts;
use crate::realtime::{self, Change, Scope};
use crate::users::{User, UserSummary};

/// Fewest options a poll has.
pub const MIN_OPTIONS: usize = 2;
/// Most options a poll has.
pub const MAX_OPTIONS: usize = 10;
/// Longest option, in characters (code points) after trimming.
pub const MAX_OPTION: usize = 100;
/// The soonest a poll can close by itself, from when it's created.
const MIN_DURATION: Duration = Duration::minutes(5);
/// The latest a poll can close by itself, from when it's created.
const MAX_DURATION: Duration = Duration::days(90);

/// Vote in a poll, replacing the caller's votes.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VoteRequest {
    /// The options to vote for: exactly one in a single-choice poll, one or more distinct
    /// options in a multiple-choice poll.
    pub option_ids: Vec<Uuid>,
}

/// Someone who voted for an option.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Voter {
    pub user: UserSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub voted_at: OffsetDateTime,
}

/// A page of an option's voters.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VotersPage {
    /// Newest first.
    pub items: Vec<Voter>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Voter list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct VotersQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Where a page of voters ends: the last one's vote time and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct VoterCursor {
    #[serde(rename = "v", with = "page::moment")]
    voted_at: OffsetDateTime,
    #[serde(rename = "u")]
    user: Uuid,
}

impl Cursor for VoterCursor {}

/// A poll that passed [`validate`], as it will be stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NewPoll {
    /// Trimmed, in display order.
    pub options: Vec<String>,
    pub multiple_choice: bool,
    /// To the microsecond, as stored.
    pub closes_at: Option<OffsetDateTime>,
}

/// Checks the poll of a new post, if it asks for one: 2 to 10 options, each 1 to 100
/// characters after trimming, on one line (see [`is_out_of_place`]) and with something visible,
/// distinct once normalised (NFC) and lowercased; and a closing time, if any, 5 minutes to 90
/// days ahead. Every problem is `validation_failed` on its field (`poll.options`,
/// `poll.options[n]`, `poll.closesAt`).
pub(crate) fn validate(input: Option<&PollInput>) -> Result<Option<NewPoll>, ApiError> {
    validate_at(input, OffsetDateTime::now_utc())
}

fn validate_at(
    input: Option<&PollInput>,
    now: OffsetDateTime,
) -> Result<Option<NewPoll>, ApiError> {
    let Some(input) = input else {
        return Ok(None);
    };
    let mut errors = Vec::new();
    if !(MIN_OPTIONS..=MAX_OPTIONS).contains(&input.options.len()) {
        errors.push(FieldError::new("poll.options", "Give 2 to 10 options."));
    }
    let mut seen = HashSet::new();
    let mut options = Vec::with_capacity(input.options.len());
    for (n, option) in input.options.iter().enumerate() {
        let text = option.trim();
        let problem = if text.chars().any(is_out_of_place) {
            Some("Keep each option on one line, without control characters.")
        } else if !text.chars().any(posts::is_visible_base) {
            Some("Write something for each option.")
        } else if text.chars().count() > MAX_OPTION {
            Some("Use at most 100 characters.")
        } else if !seen.insert(comparable(text)) {
            Some("Make each option different.")
        } else {
            None
        };
        match problem {
            Some(message) => errors.push(FieldError::new(format!("poll.options[{n}]"), message)),
            None => options.push(text.to_owned()),
        }
    }
    let closes_at = input.closes_at.map(to_the_microsecond);
    if let Some(closes_at) = closes_at {
        let ahead = closes_at - now;
        if !(MIN_DURATION..=MAX_DURATION).contains(&ahead) {
            errors.push(FieldError::new(
                "poll.closesAt",
                "Choose a time 5 minutes to 90 days from now.",
            ));
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::Validation(errors));
    }
    Ok(Some(NewPoll {
        options,
        multiple_choice: input.multiple_choice.unwrap_or(false),
        closes_at,
    }))
}

/// Whether `c` has no place in an option, which is one line of plain text: control characters,
/// line and paragraph separators, and the bidirectional overrides and isolates that can make
/// text read differently from what it says.
fn is_out_of_place(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{2028}' | '\u{2029}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
        )
}

/// How options are compared to tell whether they're distinct: NFC, then lowercase.
fn comparable(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

/// `time` truncated to the microsecond, which is what Postgres keeps.
fn to_the_microsecond(time: OffsetDateTime) -> OffsetDateTime {
    let nanos = time.nanosecond();
    time.replace_nanosecond(nanos - nanos % 1_000)
        .expect("a smaller nanosecond is valid")
}

/// Stores `poll` for the new post `post`, in the caller's transaction. Nothing for `None`.
pub(crate) async fn create(
    conn: &mut PgConnection,
    post: Uuid,
    poll: Option<&NewPoll>,
) -> Result<(), sqlx::Error> {
    let Some(poll) = poll else {
        return Ok(());
    };
    sqlx::query("insert into polls (post_id, multiple_choice, closes_at) values ($1, $2, $3)")
        .bind(post)
        .bind(poll.multiple_choice)
        .bind(poll.closes_at)
        .execute(&mut *conn)
        .await?;
    if let Some(closes_at) = poll.closes_at {
        // Its voters are told when it closes by itself.
        notifications::schedule_poll_closed(&mut *conn, post, closes_at).await?;
    }
    let ids: Vec<Uuid> = poll.options.iter().map(|_| Uuid::now_v7()).collect();
    let positions: Vec<i16> = (0..poll.options.len())
        .map(|n| i16::try_from(n).expect("a poll has at most 10 options"))
        .collect();
    sqlx::query(
        "insert into poll_options (id, post_id, position, text) \
         select o.id, $1, o.position, o.text \
         from unnest($2::uuid[], $3::int2[], $4::text[]) as o (id, position, text)",
    )
    .bind(post)
    .bind(&ids)
    .bind(&positions)
    .bind(&poll.options)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Whether `post` has a poll. A post has one from the start or never: polls can't be added or
/// removed later.
pub(crate) async fn exists<'e>(db: impl PgExecutor<'e>, post: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select exists (select 1 from polls where post_id = $1)")
        .bind(post)
        .fetch_one(db)
        .await
}

/// Whether `input`, the poll of a request repeating an `Idempotency-Key`, is the poll the post
/// `post` was created with: neither has one, or both have the same options in the same order
/// and the same settings.
pub(crate) async fn same_as_created<'e>(
    db: impl PgExecutor<'e>,
    post: Uuid,
    input: Option<&PollInput>,
) -> Result<bool, sqlx::Error> {
    let stored: Option<(bool, Option<OffsetDateTime>, Vec<String>)> = sqlx::query_as(
        "select p.multiple_choice, p.closes_at, \
                array(select o.text from poll_options o where o.post_id = p.post_id \
                      order by o.position) \
         from polls p where p.post_id = $1",
    )
    .bind(post)
    .fetch_optional(db)
    .await?;
    Ok(match (stored, input) {
        (None, None) => true,
        (Some((multiple_choice, closes_at, options)), Some(input)) => {
            multiple_choice == input.multiple_choice.unwrap_or(false)
                && closes_at == input.closes_at.map(to_the_microsecond)
                && options
                    .iter()
                    .eq(input.options.iter().map(|option| option.trim()))
        }
        _ => false,
    })
}

/// When the poll `p` closed, by hand or by itself at `closes_at`, whichever came first; null
/// while it's open. By the clock of the statement, not of the transaction (`now()`), so a
/// statement run after waiting for the poll's lock sees the time after the wait. A literal for
/// `concat!`.
macro_rules! closed_at {
    () => {
        "least(p.closed_at, case when p.closes_at <= statement_timestamp() then p.closes_at end)"
    };
}

#[derive(sqlx::FromRow)]
struct PollRow {
    post_id: Uuid,
    multiple_choice: bool,
    closes_at: Option<OffsetDateTime>,
    /// When it closed, by hand or by itself; null while open.
    closed_at: Option<OffsetDateTime>,
    voter_count: i64,
}

#[derive(sqlx::FromRow)]
struct OptionRow {
    post_id: Uuid,
    id: Uuid,
    text: String,
    vote_count: i64,
    /// Whether the caller voted for it.
    mine: bool,
}

/// The polls of those of `posts` that have one, as `viewer` sees them, in two queries however
/// many posts there are (one when none has a poll).
pub(crate) async fn for_posts(
    conn: &mut PgConnection,
    posts: &[PostTarget],
    viewer: &User,
) -> Result<HashMap<Uuid, Poll>, ApiError> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let ids: Vec<Uuid> = posts.iter().map(|post| post.id).collect();
    let polls: Vec<PollRow> = sqlx::query_as(concat!(
        "select p.post_id, p.multiple_choice, p.closes_at, ",
        closed_at!(),
        " as closed_at, \
         (select count(distinct v.user_id) from poll_votes v where v.post_id = p.post_id) \
             as voter_count \
         from polls p where p.post_id = any($1)"
    ))
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    if polls.is_empty() {
        return Ok(HashMap::new());
    }
    let with_polls: Vec<Uuid> = polls.iter().map(|poll| poll.post_id).collect();
    let options: Vec<OptionRow> = sqlx::query_as(
        "select o.post_id, o.id, o.text, count(v.user_id) as vote_count, \
                coalesce(bool_or(v.user_id = $2), false) as mine \
         from poll_options o left join poll_votes v on v.option_id = o.id \
         where o.post_id = any($1) group by o.id order by o.post_id, o.position",
    )
    .bind(&with_polls)
    .bind(viewer.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut options_of: HashMap<Uuid, Vec<OptionRow>> = HashMap::new();
    for option in options {
        options_of.entry(option.post_id).or_default().push(option);
    }
    let targets: HashMap<Uuid, &PostTarget> = posts.iter().map(|post| (post.id, post)).collect();
    Ok(polls
        .into_iter()
        .map(|poll| {
            let post = targets[&poll.post_id];
            let options = options_of.remove(&poll.post_id).unwrap_or_default();
            (poll.post_id, present(poll, options, post, viewer))
        })
        .collect())
}

/// What everyone sees of a poll: each option's votes in display order, how many people voted,
/// and when it closed. For the realtime stream, which shows no one's own votes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PollResults {
    pub options: Vec<(Uuid, i64)>,
    pub voter_count: i64,
    pub closed_at: Option<OffsetDateTime>,
}

/// The results of those of `posts` that have a poll, in two queries (none when `posts` is
/// empty).
pub(crate) async fn results(
    conn: &mut PgConnection,
    posts: &[Uuid],
) -> Result<HashMap<Uuid, PollResults>, sqlx::Error> {
    if posts.is_empty() {
        return Ok(HashMap::new());
    }
    let polls: Vec<(Uuid, Option<OffsetDateTime>, i64)> = sqlx::query_as(concat!(
        "select p.post_id, ",
        closed_at!(),
        " as closed_at, \
         (select count(distinct v.user_id) from poll_votes v where v.post_id = p.post_id) \
         from polls p where p.post_id = any($1)"
    ))
    .bind(posts)
    .fetch_all(&mut *conn)
    .await?;
    let options: Vec<(Uuid, Uuid, i64)> = sqlx::query_as(
        "select o.post_id, o.id, count(v.user_id) \
         from poll_options o left join poll_votes v on v.option_id = o.id \
         where o.post_id = any($1) group by o.id order by o.post_id, o.position",
    )
    .bind(posts)
    .fetch_all(&mut *conn)
    .await?;
    let mut results: HashMap<Uuid, PollResults> = polls
        .into_iter()
        .map(|(post, closed_at, voter_count)| {
            let poll = PollResults {
                options: Vec::new(),
                voter_count,
                closed_at,
            };
            (post, poll)
        })
        .collect();
    for (post, option, votes) in options {
        if let Some(poll) = results.get_mut(&post) {
            poll.options.push((option, votes));
        }
    }
    Ok(results)
}

/// A poll as `viewer` sees it, with what they may do with it.
fn present(poll: PollRow, options: Vec<OptionRow>, post: &PostTarget, viewer: &User) -> Poll {
    let open = poll.closed_at.is_none();
    Poll {
        viewer: PollViewer {
            can_vote: policy::vote(&post.facts, &post.actor, open).is_ok(),
            can_close: open
                && policy::close_poll(&post.facts, &post.actor, post.by(viewer)).is_ok(),
        },
        viewer_votes: options
            .iter()
            .filter(|option| option.mine)
            .map(|option| option.id)
            .collect(),
        options: options
            .into_iter()
            .map(|option| PollOption {
                id: option.id,
                text: option.text,
                vote_count: option.vote_count,
            })
            .collect(),
        multiple_choice: poll.multiple_choice,
        closes_at: poll.closes_at,
        closed_at: poll.closed_at,
        voter_count: poll.voter_count,
    }
}

/// The poll of `post` as `viewer` sees it now.
async fn load(conn: &mut PgConnection, post: &PostTarget, viewer: &User) -> Result<Poll, ApiError> {
    for_posts(conn, std::slice::from_ref(post), viewer)
        .await?
        .remove(&post.id)
        .ok_or_else(|| anyhow::anyhow!("a poll vanished").into())
}

/// A poll's state, as the rules need it.
#[derive(sqlx::FromRow)]
struct PollState {
    multiple_choice: bool,
    closed: bool,
}

/// The poll of `post`, held until the transaction ends, so votes, withdrawals and closing
/// happen one at a time and each is decided on the poll as it is. `not_found` when the post has
/// no poll.
async fn lock(conn: &mut PgConnection, post: Uuid) -> Result<PollState, ApiError> {
    sqlx::query("select 1 from polls where post_id = $1 for no key update")
        .bind(post)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(ApiError::NotFound)?;
    // A statement of its own, once the lock is held, so whether the poll is open is decided on
    // the poll as it is now, at a time after any wait for the lock.
    Ok(sqlx::query_as(concat!(
        "select p.multiple_choice, ",
        closed_at!(),
        " is not null as closed from polls p where p.post_id = $1"
    ))
    .bind(post)
    .fetch_one(conn)
    .await?)
}

/// The post at path `id` and its poll, both held until the transaction ends, if the caller may
/// vote in it; each refusal is told only to those who could otherwise vote.
async fn lock_for_voting(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: &str,
) -> Result<(PostTarget, PollState), ApiError> {
    let id = engagement::parse_id(id)?;
    // Whether the poll is open is decided on the poll once its lock is held.
    let post = engagement::lock_post(&mut *conn, id, &auth.user, |post| {
        Ok(policy::vote(&post.facts, &post.actor, true)?)
    })
    .await?;
    let poll = lock(&mut *conn, post.id).await?;
    policy::vote(&post.facts, &post.actor, !poll.closed)?;
    Ok((post, poll))
}

/// The options of `post`'s poll that `chosen` names, once checked against `poll`: exactly one
/// in a single-choice poll, one or more distinct options in a multiple-choice poll, all of them
/// this poll's. Sorted, so votes are written in the same order every time.
async fn check_choice(
    conn: &mut PgConnection,
    post: Uuid,
    poll: &PollState,
    chosen: &[Uuid],
) -> Result<Vec<Uuid>, ApiError> {
    let invalid = |message: &str| ApiError::invalid("optionIds", message);
    if chosen.is_empty() {
        return Err(invalid("Choose an option."));
    }
    if !poll.multiple_choice && chosen.len() > 1 {
        return Err(invalid("Choose one option: this poll takes one answer."));
    }
    let mut sorted = chosen.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    if sorted.len() != chosen.len() {
        return Err(invalid("Choose each option once."));
    }
    let known: i64 =
        sqlx::query_scalar("select count(*) from poll_options where post_id = $1 and id = any($2)")
            .bind(post)
            .bind(&sorted)
            .fetch_one(&mut *conn)
            .await?;
    if usize::try_from(known).ok() != Some(sorted.len()) {
        return Err(invalid("Choose options of this poll."));
    }
    Ok(sorted)
}

/// Vote in a poll
///
/// Replaces the caller's votes with `optionIds`: exactly one option in a single-choice poll,
/// one or more distinct options in a multiple-choice poll. For members of the post's group who
/// can read it, while the poll is open (`poll_closed`) and the group isn't archived
/// (`group_archived`). Reactions and votes share one limit: 120 a minute per person.
#[utoipa::path(
    put,
    path = "/v1/posts/{id}/poll/votes",
    tag = "polls",
    operation_id = "votePoll",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    request_body = VoteRequest,
    responses(
        (status = 200, description = "The poll with the caller's votes.", body = Poll),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read, or it has no poll.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived` or `poll_closed`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `optionIds` don't fit the poll.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn vote(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<VoteRequest>,
) -> Result<Json<Poll>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (post, poll) = lock_for_voting(&mut tx, &auth, &id).await?;
    let options = check_choice(&mut tx, post.id, &poll, &request.option_ids).await?;
    state
        .rate_limiter()
        .check(&[(Limit::React, rate_limit::user_key(auth.user.id))])?;
    // Votes the caller keeps keep their time.
    let withdrawn = sqlx::query(
        "delete from poll_votes where post_id = $1 and user_id = $2 and option_id <> all($3)",
    )
    .bind(post.id)
    .bind(auth.user.id)
    .bind(&options)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let added = sqlx::query(
        "insert into poll_votes (option_id, post_id, user_id) \
         select o.id, $1, $2 from unnest($3::uuid[]) as o (id) order by o.id \
         on conflict do nothing",
    )
    .bind(post.id)
    .bind(auth.user.id)
    .bind(&options)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if withdrawn + added > 0 {
        emit_changed(&mut tx, &post).await?;
    }
    let poll = load(&mut tx, &post, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(poll))
}

/// Withdraw votes
///
/// Removes the caller's votes from a poll. For whoever may vote in it: members of the post's
/// group, while the poll is open (`poll_closed`) and the group isn't archived
/// (`group_archived`).
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/poll/votes",
    tag = "polls",
    operation_id = "withdrawPollVotes",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The poll without the caller's votes.", body = Poll),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a member of the post's group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read, or it has no poll.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived` or `poll_closed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn withdraw(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Poll>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (post, _poll) = lock_for_voting(&mut tx, &auth, &id).await?;
    state
        .rate_limiter()
        .check(&[(Limit::React, rate_limit::user_key(auth.user.id))])?;
    let withdrawn = sqlx::query("delete from poll_votes where post_id = $1 and user_id = $2")
        .bind(post.id)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if withdrawn > 0 {
        emit_changed(&mut tx, &post).await?;
    }
    let poll = load(&mut tx, &post, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(poll))
}

/// Close a poll
///
/// Closes a poll early: it takes no more votes, and its results stay. For the post's author and
/// the group's admins and moderators, unless the group is archived (`group_archived`). Closing
/// a closed poll returns it unchanged. Closing someone else's poll is audited.
#[utoipa::path(
    post,
    path = "/v1/posts/{id}/poll/close",
    tag = "polls",
    operation_id = "closePoll",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The closed poll.", body = Poll),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not the post's author, or an admin or moderator of the group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read, or it has no poll.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn close(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Poll>, ApiError> {
    let id = engagement::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let post = engagement::lock_post(&mut tx, id, &auth.user, |post| {
        Ok(policy::close_poll(
            &post.facts,
            &post.actor,
            post.by(&auth.user),
        )?)
    })
    .await?;
    let poll = lock(&mut tx, post.id).await?;
    if !poll.closed {
        state
            .rate_limiter()
            .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
        // Closed when it actually closes, after any votes that held the poll first.
        sqlx::query(
            "update polls set closed_at = statement_timestamp(), closed_by = $2 \
             where post_id = $1",
        )
        .bind(post.id)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        notifications::poll_closed(&mut tx, post.id, auth.user.id).await?;
        if !post.by(&auth.user) {
            audit::record(
                &mut tx,
                audit::Entry {
                    actor: Some(auth.user.id),
                    action: Action::PollClosed,
                    target_id: Some(post.id),
                    details: json!({"groupId": post.group_id, "authorId": post.author_id}),
                    ip: auth.meta.ip,
                },
            )
            .await?;
        }
        emit_changed(&mut tx, &post).await?;
    }
    let poll = load(&mut tx, &post, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(poll))
}

/// Tells the post's group that its poll's results changed (`poll.changed`).
async fn emit_changed(conn: &mut PgConnection, post: &PostTarget) -> Result<(), sqlx::Error> {
    let changed = Change::PollChanged { post_id: post.id };
    realtime::emit(conn, [(Scope::Group(post.group_id), changed)]).await
}

#[derive(sqlx::FromRow)]
struct VoterRow {
    #[sqlx(flatten)]
    user: UserSummary,
    created_at: OffsetDateTime,
}

/// Who voted for an option
///
/// Everyone who voted for an option of a post's poll, newest first. Votes aren't anonymous:
/// anyone who can read the post sees them. People deactivated since are still listed.
#[utoipa::path(
    get,
    path = "/v1/posts/{id}/poll/options/{optionId}/voters",
    tag = "polls",
    operation_id = "listPollVoters",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The post's ID."),
        ("optionId" = Uuid, Path, description = "The option's ID."),
        VotersQuery,
    ),
    responses(
        (status = 200, description = "A page of voters.", body = VotersPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read, or no such option in its poll.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn voters(
    auth: AuthSession,
    Path((id, option)): Path<(String, String)>,
    ApiQuery(query): ApiQuery<VotersQuery>,
) -> Result<Json<VotersPage>, ApiError> {
    let post = engagement::readable_post(&auth.db, &id, &auth.user).await?;
    let option = engagement::parse_id(&option)?;
    let exists: bool = sqlx::query_scalar(
        "select exists (select 1 from poll_options where id = $1 and post_id = $2)",
    )
    .bind(option)
    .bind(post.id)
    .fetch_one(&auth.db)
    .await?;
    if !exists {
        return Err(ApiError::NotFound);
    }
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = VoterCursor::decode(query.cursor.as_deref())?;
    let rows: Vec<VoterRow> = sqlx::query_as(
        "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, v.created_at \
         from poll_votes v join users u on u.id = v.user_id \
         where v.option_id = $1 \
           and (v.created_at, v.user_id) < (coalesce($2::timestamptz, 'infinity'), \
                coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')) \
         order by v.created_at desc, v.user_id desc limit $4",
    )
    .bind(option)
    .bind(cursor.as_ref().map(|cursor| cursor.voted_at))
    .bind(cursor.as_ref().map(|cursor| cursor.user))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) = page::split(rows, limit, |last: &VoterRow| VoterCursor {
        voted_at: last.created_at,
        user: last.user.id,
    });
    Ok(Json(VotersPage {
        items: rows
            .into_iter()
            .map(|row| Voter {
                user: row.user,
                voted_at: row.created_at,
            })
            .collect(),
        next_cursor,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2027-01-01 12:00 UTC.
    fn now() -> OffsetDateTime {
        OffsetDateTime::from_unix_timestamp(1_798_804_800).unwrap()
    }

    fn input(options: &[&str]) -> PollInput {
        PollInput {
            options: options.iter().map(|option| (*option).to_owned()).collect(),
            multiple_choice: None,
            closes_at: None,
        }
    }

    fn errors(result: Result<Option<NewPoll>, ApiError>) -> Vec<(String, String)> {
        match result {
            Err(ApiError::Validation(errors)) => errors
                .into_iter()
                .map(|error| (error.field, error.message))
                .collect(),
            other => panic!("expected validation_failed, got {other:?}"),
        }
    }

    #[test]
    fn no_poll_asked_for_is_no_poll() {
        assert_eq!(validate_at(None, now()).unwrap(), None);
    }

    #[test]
    fn polls_have_2_to_10_trimmed_options_and_default_to_single_choice() {
        let poll = validate_at(Some(&input(&["  Yes ", "No"])), now())
            .unwrap()
            .unwrap();

        assert_eq!(
            poll,
            NewPoll {
                options: vec!["Yes".to_owned(), "No".to_owned()],
                multiple_choice: false,
                closes_at: None,
            }
        );
        let ten: Vec<String> = (0..10).map(|n| format!("Option {n}")).collect();
        let ten: Vec<&str> = ten.iter().map(String::as_str).collect();
        assert!(validate_at(Some(&input(&ten)), now()).is_ok());
        for options in [&["Only"][..], &[][..]] {
            assert_eq!(
                errors(validate_at(Some(&input(options)), now()))[0],
                (
                    "poll.options".to_owned(),
                    "Give 2 to 10 options.".to_owned()
                )
            );
        }
        let eleven: Vec<String> = (0..11).map(|n| format!("Option {n}")).collect();
        let eleven: Vec<&str> = eleven.iter().map(String::as_str).collect();
        assert_eq!(
            errors(validate_at(Some(&input(&eleven)), now())),
            [(
                "poll.options".to_owned(),
                "Give 2 to 10 options.".to_owned()
            )]
        );
    }

    #[test]
    fn each_option_is_one_visible_line_of_at_most_100_characters() {
        let long = "é".repeat(101);
        let result = validate_at(
            Some(&input(&[
                "Fine",
                " ",
                "Two\nlines",
                &long,
                "\u{200B}",
                &"é".repeat(100),
            ])),
            now(),
        );

        assert_eq!(
            errors(result),
            [
                (
                    "poll.options[1]".to_owned(),
                    "Write something for each option.".to_owned()
                ),
                (
                    "poll.options[2]".to_owned(),
                    "Keep each option on one line, without control characters.".to_owned()
                ),
                (
                    "poll.options[3]".to_owned(),
                    "Use at most 100 characters.".to_owned()
                ),
                (
                    "poll.options[4]".to_owned(),
                    "Write something for each option.".to_owned()
                ),
            ]
        );
        // Line and paragraph separators, and bidirectional overrides and isolates, which can
        // make an option read differently from what it says.
        let separators = ['\u{2028}', '\u{2029}'];
        let overrides = '\u{202A}'..='\u{202E}';
        let isolates = '\u{2066}'..='\u{2069}';
        for c in separators.into_iter().chain(overrides).chain(isolates) {
            let result = validate_at(Some(&input(&[&format!("A{c}B"), "Fine"])), now());
            assert_eq!(
                errors(result),
                [(
                    "poll.options[0]".to_owned(),
                    "Keep each option on one line, without control characters.".to_owned()
                )],
                "U+{:04X}",
                u32::from(c)
            );
        }
    }

    #[test]
    fn options_are_distinct_after_nfc_and_lowercasing() {
        // "Café" written with a combining accent, and in capitals.
        let result = validate_at(Some(&input(&["Café", "CAFE\u{301}", "Tea"])), now());

        assert_eq!(
            errors(result),
            [(
                "poll.options[1]".to_owned(),
                "Make each option different.".to_owned()
            )]
        );
    }

    #[test]
    fn polls_close_by_themselves_5_minutes_to_90_days_ahead() {
        let closing = |closes_at: OffsetDateTime| {
            let mut poll = input(&["Yes", "No"]);
            poll.closes_at = Some(closes_at);
            validate_at(Some(&poll), now())
        };
        let refused = [(
            "poll.closesAt".to_owned(),
            "Choose a time 5 minutes to 90 days from now.".to_owned(),
        )];

        for fine in [
            now() + Duration::minutes(5),
            now() + Duration::days(1),
            now() + Duration::days(90),
        ] {
            assert_eq!(closing(fine).unwrap().unwrap().closes_at, Some(fine));
        }
        for wrong in [
            now() - Duration::days(1),
            now() + Duration::minutes(4),
            now() + Duration::days(90) + Duration::seconds(1),
        ] {
            assert_eq!(errors(closing(wrong)), refused, "{wrong}");
        }
        let tomorrow = now() + Duration::days(1);
        let precise = closing(tomorrow + Duration::nanoseconds(123_456_789)).unwrap();
        assert_eq!(
            precise.unwrap().closes_at,
            Some(tomorrow + Duration::microseconds(123_456)),
            "kept to the microsecond, as stored"
        );
    }
}
