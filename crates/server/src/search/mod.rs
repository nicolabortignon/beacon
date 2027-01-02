//! Search (Capella): people, groups, posts and comments, with typeahead for people and groups.
//!
//! Strictly permission-aware: every query filters by what the caller may see with the same SQL
//! predicates as the feeds (`policy::sql_can_read_posts!`, `policy::sql_can_see_group!`), and the
//! results are loaded again with the same checks. Deleted posts and comments, replies under a
//! deleted comment, comments on a deleted post and deactivated people are never found.
//!
//! - **People:** the directory's search (`users::search_people`): substring and trigram matches
//!   on name, email, job title and department.
//! - **Groups:** names by substring and trigram, names and descriptions by full text.
//! - **Posts and comments:** full text over their reader's text (`plain_text`, which the server
//!   writes with every body), with `websearch_to_tsquery('english', …)`: stemmed words,
//!   `"phrases"`, `or` and `-word`. `#hashtags` in the query filter posts by their hashtags.
//!
//! Results carry plain text with highlight ranges ([`HighlightedText`]), never HTML.

mod backfill;
mod highlight;

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

pub use backfill::{BATCH as BACKFILL_BATCH, backfill};
pub(crate) use highlight::stored_text;
pub use highlight::{HighlightedText, TextRange};

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content;
use crate::groups::{self, GroupPrivacy, GroupRef, GroupSummary};
use crate::http::{ApiError, ApiQuery, Problem};
use crate::page::{self, Cursor};
use crate::photos::PersonPhoto;
use crate::policy::{self, sql_can_read_posts, sql_can_see_group, sql_comment_listed};
use crate::users::{self, DirectoryFilters, OrgRole, PersonAfter, UserSummary};

/// Longest query, in characters.
pub const MAX_QUERY: usize = 200;
/// Most hashtags in one query.
pub const MAX_HASHTAGS: usize = 5;
/// How many people and groups `type=all` shows above the posts and comments.
pub const TOP_RESULTS: usize = 3;
/// Default and largest number of typeahead suggestions of each kind.
const TYPEAHEAD_DEFAULT: i64 = 5;
const TYPEAHEAD_MAX: i64 = 10;
/// How long one search may run, in milliseconds, before Postgres stops it.
const STATEMENT_TIMEOUT_MS: &str = "5000";

/// What to search.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SearchType {
    /// Posts and comments, with the best few people and groups on the first page.
    #[default]
    All,
    People,
    Groups,
    Posts,
    Comments,
}

/// Search query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SearchQuery {
    /// What to look for, 1 to 200 characters: words (matched in any form, so `launches` finds
    /// `launch`), `"quoted phrases"`, `or`, `-word` to leave a word out, and `#hashtags`, which
    /// find posts with every one of them (at most 5).
    #[param(example = "launch plan")]
    pub q: Option<String>,
    /// `all` (the default), `people`, `groups`, `posts` or `comments`.
    #[serde(rename = "type")]
    pub kind: Option<SearchType>,
    /// The `nextCursor` of the previous page, with the same `q` and `type`.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Typeahead query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct TypeaheadQuery {
    /// What's typed so far, up to 200 characters. Empty, or starting with `#`, suggests nothing.
    #[param(example = "ad")]
    pub q: Option<String>,
    /// Most suggestions of each kind, 1 to 10 (default 5).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 10)]
    pub limit: Option<String>,
}

/// One value, naming a result's kind, so clients can tell results apart by `type`.
macro_rules! result_tag {
    ($name:ident, $variant:ident) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
        #[serde(rename_all = "lowercase")]
        pub enum $name {
            $variant,
        }
    };
}
result_tag!(PersonTag, Person);
result_tag!(GroupTag, Group);
result_tag!(PostTag, Post);
result_tag!(CommentTag, Comment);

/// A person search found.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PersonResult {
    #[serde(rename = "type")]
    #[schema(inline)]
    pub kind: PersonTag,
    pub person: UserSummary,
    /// Their name, with the query's words highlighted.
    pub name: HighlightedText,
}

/// A group search found.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct GroupResult {
    #[serde(rename = "type")]
    #[schema(inline)]
    pub kind: GroupTag,
    pub group: GroupSummary,
    /// Its name, with the query's words highlighted.
    pub name: HighlightedText,
    /// A snippet of its description, with matches highlighted; `null` when it has none.
    #[schema(required = true)]
    pub description: Option<HighlightedText>,
}

/// A post, as search results show it.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchPost {
    pub id: Uuid,
    pub group: GroupRef,
    pub author: UserSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
}

/// A post search found.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PostResult {
    #[serde(rename = "type")]
    #[schema(inline)]
    pub kind: PostTag,
    pub post: SearchPost,
    /// A snippet of what it says, as plain text, with matches highlighted.
    pub snippet: HighlightedText,
}

/// A comment or reply, as search results show it.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchComment {
    pub id: Uuid,
    /// The post it's on: results link there.
    pub post_id: Uuid,
    /// The comment it replies to, or `null` for a top-level comment.
    #[schema(required = true)]
    pub parent_id: Option<Uuid>,
    /// The group of its post.
    pub group: GroupRef,
    pub author: UserSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
}

/// A comment search found.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CommentResult {
    #[serde(rename = "type")]
    #[schema(inline)]
    pub kind: CommentTag,
    pub comment: SearchComment,
    /// A snippet of what it says, as plain text, with matches highlighted.
    pub snippet: HighlightedText,
}

/// Something search found: tell them apart by `type`.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(untagged)]
pub enum SearchResult {
    Person(PersonResult),
    Group(GroupResult),
    Post(PostResult),
    Comment(CommentResult),
}

/// A page of search results.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    /// This page of results of the chosen `type`, best first. For `all`: posts and comments,
    /// together.
    pub items: Vec<SearchResult>,
    /// Pass as `cursor`, with the same `q` and `type`, for the next page; `null` on the last.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// `all`, first page only: the best 3 people. Otherwise empty.
    pub top_people: Vec<PersonResult>,
    /// `all`, first page only: the best 3 groups. Otherwise empty.
    pub top_groups: Vec<GroupResult>,
    /// `all`, first page only: whether `type=people` finds more people than `topPeople`.
    pub more_people: bool,
    /// `all`, first page only: whether `type=groups` finds more groups than `topGroups`.
    pub more_groups: bool,
    /// The hashtags the query filtered posts by, normalised (NFC, lowercase, without `#`).
    #[schema(example = json!(["launch"]))]
    pub hashtags: Vec<String>,
}

/// Suggestions for what's typed so far.
#[derive(Debug, Serialize, ToSchema)]
pub struct TypeaheadResults {
    /// The best matching people, by name.
    pub people: Vec<PersonResult>,
    /// The best matching groups the caller can see, by name.
    pub groups: Vec<GroupResult>,
}

/// A query, taken apart.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Query {
    /// The query without its hashtags, for full text (`websearch_to_tsquery`); may be empty.
    text: String,
    /// What people and groups are found by name with (substring and trigram): the words asked
    /// for, so a `-word` left out or an `or` never matches a name. Empty when nothing is asked
    /// for, and then no people or groups are found. For typeahead, what's typed.
    names: String,
    /// The words of `text` asked for, to highlight in names: see [`wanted_words`].
    words: Vec<String>,
    /// The hashtags to filter posts by, normalised, each once, in order.
    hashtags: Vec<String>,
}

/// `q` without control characters (as spaces) and surrounding whitespace.
pub(crate) fn clean(q: Option<&str>) -> String {
    q.unwrap_or_default()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_owned()
}

/// Takes a cleaned query apart; `validation_failed` on `q` when it's too long or has too many
/// hashtags. (Emptiness is for the caller to judge.)
fn parse(q: &str) -> Result<Query, ApiError> {
    if q.chars().count() > MAX_QUERY {
        return Err(ApiError::invalid("q", "Use at most 200 characters."));
    }
    let mut hashtags: Vec<String> = Vec::new();
    let mut text: Vec<&str> = Vec::new();
    for word in q.split_whitespace() {
        match word.strip_prefix('#').and_then(content::normalise_hashtag) {
            Some(tag) => {
                if !hashtags.contains(&tag) {
                    hashtags.push(tag);
                }
            }
            None => text.push(word),
        }
    }
    if hashtags.len() > MAX_HASHTAGS {
        return Err(ApiError::invalid(
            "q",
            "Search for at most 5 hashtags at once.",
        ));
    }
    let text = text.join(" ");
    let words = wanted_words(&text.to_lowercase());
    Ok(Query {
        names: words.join(" "),
        text,
        words,
        hashtags,
    })
}

/// The words `lower` (a lowercase query) asks for: without surrounding punctuation or quotes,
/// leaving out `or` and what `-` leaves out, a word or a `"quoted phrase"`, as
/// `websearch_to_tsquery` reads them.
fn wanted_words(lower: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut phrase_left_out = false;
    // Outside quotes, then inside, in turn.
    for (index, part) in lower.split('"').enumerate() {
        let quoted = index % 2 == 1;
        if quoted && phrase_left_out {
            continue;
        }
        for token in part.split_whitespace() {
            if token == "or" || (!quoted && token.starts_with('-')) {
                continue;
            }
            let word = token.trim_matches(|c: char| !c.is_alphanumeric());
            if !word.is_empty() {
                words.push(word.to_owned());
            }
        }
        // A `-` on its own right before a quote leaves out the phrase that follows.
        phrase_left_out =
            !quoted && part.ends_with('-') && part.split_whitespace().last() == Some("-");
    }
    words
}

/// What kind of cursor a page ends with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum CursorKind {
    #[serde(rename = "people")]
    People,
    #[serde(rename = "groups")]
    Groups,
    #[serde(rename = "posts")]
    Posts,
    #[serde(rename = "comments")]
    Comments,
    #[serde(rename = "all")]
    All,
    /// Posts with hashtags, newest first.
    #[serde(rename = "tagged")]
    Tagged,
}

/// Where a page of results ends. Opaque to clients.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchCursor {
    #[serde(rename = "k")]
    kind: CursorKind,
    /// The last result's score, as the bits of an `f64`: a JSON number might not read back as
    /// exactly the same float, and the next page starts strictly after it.
    #[serde(rename = "s", default, skip_serializing_if = "Option::is_none")]
    score_bits: Option<u64>,
    /// The last result's sort name (people and groups).
    #[serde(rename = "n", default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    /// The last result's ID.
    #[serde(rename = "i")]
    id: Uuid,
    /// Posts and comments: the time ages are measured from, in Unix microseconds, fixed by the
    /// first page so later pages rank exactly as it did.
    #[serde(rename = "r", default, skip_serializing_if = "Option::is_none")]
    reference: Option<i64>,
}

impl Cursor for SearchCursor {}

impl SearchCursor {
    fn score(&self) -> Option<f64> {
        self.score_bits.map(f64::from_bits)
    }
}

/// The cursor's fields for a page of `kind`; `validation_failed` when it's another list's, or
/// carries a name no result could have.
fn cursor_for(
    cursor: Option<SearchCursor>,
    kind: CursorKind,
) -> Result<Option<SearchCursor>, ApiError> {
    let Some(cursor) = cursor else {
        return Ok(None);
    };
    let fits = cursor.kind == kind
        && match kind {
            CursorKind::People | CursorKind::Groups => {
                cursor.score_bits.is_some()
                    && cursor.name.as_deref().is_some_and(page::fits_cursor)
                    && cursor.reference.is_none()
            }
            CursorKind::Posts | CursorKind::Comments | CursorKind::All => {
                cursor.score_bits.is_some() && cursor.name.is_none() && cursor.reference.is_some()
            }
            CursorKind::Tagged => {
                cursor.score_bits.is_none() && cursor.name.is_none() && cursor.reference.is_none()
            }
        };
    if fits {
        Ok(Some(cursor))
    } else {
        Err(ApiError::invalid(
            "cursor",
            "This cursor isn't valid for this list.",
        ))
    }
}

/// Starts the read-only transaction a search runs in, with its time limit, notices (such as
/// "only stop words") kept out of the logs, and the directory's search settings
/// ([`users::prepare_people_search`]).
async fn begin(db: &PgPool) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = db.begin().await?;
    sqlx::query(
        "select set_config('transaction_read_only', 'on', true), \
                set_config('statement_timeout', $1, true), \
                set_config('client_min_messages', 'warning', true)",
    )
    .bind(STATEMENT_TIMEOUT_MS)
    .execute(&mut *tx)
    .await?;
    users::prepare_people_search(&mut tx).await?;
    Ok(tx)
}

/// A search that ran past its time limit is `503 busy`; anything else fails as usual.
fn failed(error: sqlx::Error) -> ApiError {
    let timed_out = error
        .as_database_error()
        .and_then(|error| error.code())
        .is_some_and(|code| code == "57014");
    if timed_out {
        ApiError::Busy {
            detail: "The search took too long. Try more specific words.",
            retry_after_secs: 5,
        }
    } else {
        error.into()
    }
}

/// Whether `text` has words full-text search can use (not only common words like "the").
async fn has_words(conn: &mut PgConnection, text: &str) -> Result<bool, sqlx::Error> {
    if text.is_empty() {
        return Ok(false);
    }
    sqlx::query_scalar("select numnode(websearch_to_tsquery('english', $1)) > 0")
        .bind(text)
        .fetch_one(conn)
        .await
}

/// Search
///
/// Searches people, groups, posts and comments for `q`, finding only what the caller may see:
/// active people; open and closed groups, and secret groups they're in (every group, for the
/// organisation's owners and admins); posts and comments they may read now, never deleted ones. Results carry plain-text snippets with highlight ranges in
/// UTF-16 code units, never HTML. `#hashtags` in `q` find posts with every one of them, newest
/// first. 60 searches a minute per person.
#[utoipa::path(
    get,
    path = "/v1/search",
    tag = "search",
    operation_id = "search",
    security(("session" = []), ("bearer" = [])),
    params(SearchQuery),
    responses(
        (status = 200, description = "A page of results.", body = SearchResults),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `q`, `type`, `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "`busy`: the search took too long.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn search(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiQuery(request): ApiQuery<SearchQuery>,
) -> Result<Json<SearchResults>, ApiError> {
    let q = clean(request.q.as_deref());
    if q.is_empty() {
        return Err(ApiError::invalid("q", "Type something to search for."));
    }
    let query = parse(&q)?;
    let kind = request.kind.unwrap_or_default();
    let limit = page::limit(
        request.limit.as_deref(),
        page::DEFAULT_LIMIT,
        page::MAX_LIMIT,
    )?;
    let cursor_kind = if query.hashtags.is_empty() {
        match kind {
            SearchType::All => CursorKind::All,
            SearchType::People => CursorKind::People,
            SearchType::Groups => CursorKind::Groups,
            SearchType::Posts => CursorKind::Posts,
            SearchType::Comments => CursorKind::Comments,
        }
    } else {
        CursorKind::Tagged
    };
    let cursor = cursor_for(
        SearchCursor::decode(request.cursor.as_deref())?,
        cursor_kind,
    )?;
    state
        .rate_limiter()
        .check(&[(Limit::Search, rate_limit::user_key(auth.user.id))])?;

    let mut tx = begin(&auth.db).await?;
    let results = run(&mut tx, &auth, &query, kind, cursor, limit)
        .await
        .map_err(|error| match error {
            Failure::Database(error) => failed(error),
            Failure::Api(error) => error,
        })?;
    tx.commit().await?;
    Ok(Json(results))
}

/// Why a search failed.
enum Failure {
    Database(sqlx::Error),
    Api(ApiError),
}

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        Self::Api(error)
    }
}

async fn run(
    conn: &mut PgConnection,
    auth: &AuthSession,
    query: &Query,
    kind: SearchType,
    cursor: Option<SearchCursor>,
    limit: i64,
) -> Result<SearchResults, Failure> {
    let mut results = SearchResults {
        items: Vec::new(),
        next_cursor: None,
        top_people: Vec::new(),
        top_groups: Vec::new(),
        more_people: false,
        more_groups: false,
        hashtags: query.hashtags.clone(),
    };
    let words = has_words(conn, &query.text).await?;
    if !query.hashtags.is_empty() {
        // Hashtags search posts only.
        if matches!(kind, SearchType::All | SearchType::Posts) {
            let hits = tagged_posts(conn, auth, query, words, cursor.as_ref(), limit + 1).await?;
            let (hits, next) = page::split(hits, limit, |hit: &Hit| SearchCursor {
                kind: CursorKind::Tagged,
                score_bits: None,
                name: None,
                id: hit.id,
                reference: None,
            });
            results.items = load_content(conn, auth, query, words, &hits).await?;
            results.next_cursor = next;
        }
        return Ok(results);
    }
    match kind {
        SearchType::People => {
            let after = cursor.as_ref().map(|cursor| PersonAfter {
                score: cursor.score().unwrap_or_default() as f32,
                name: cursor.name.as_deref().unwrap_or_default(),
                id: cursor.id,
            });
            let found = find_people(conn, query, after, limit + 1).await?;
            let (found, next) =
                page::split(found, limit, |last: &users::PersonMatch| SearchCursor {
                    kind: CursorKind::People,
                    score_bits: Some(f64::from(last.score).to_bits()),
                    name: Some(last.sort_name.clone()),
                    id: last.summary.id,
                    reference: None,
                });
            results.items = found
                .into_iter()
                .map(|found| SearchResult::Person(person_result(found.summary, query)))
                .collect();
            results.next_cursor = next;
        }
        SearchType::Groups => {
            let found = find_groups(conn, auth, query, words, cursor.as_ref(), limit + 1).await?;
            let (found, next) = page::split(found, limit, |last: &GroupHit| SearchCursor {
                kind: CursorKind::Groups,
                score_bits: Some(last.score.to_bits()),
                name: Some(last.sort_name.clone()),
                id: last.id,
                reference: None,
            });
            results.items = load_groups(conn, auth, query, words, &found)
                .await?
                .into_iter()
                .map(SearchResult::Group)
                .collect();
            results.next_cursor = next;
        }
        SearchType::Posts | SearchType::Comments | SearchType::All => {
            let reference = match &cursor {
                Some(cursor) => OffsetDateTime::from_unix_timestamp_nanos(
                    i128::from(cursor.reference.unwrap_or_default()) * 1000,
                )
                .map_err(|_| {
                    ApiError::invalid("cursor", "This cursor isn't valid for this list.")
                })?,
                None => {
                    let now = OffsetDateTime::now_utc();
                    now.replace_nanosecond(now.microsecond() * 1000)
                        .unwrap_or(now)
                }
            };
            let cursor_kind = match kind {
                SearchType::Posts => CursorKind::Posts,
                SearchType::Comments => CursorKind::Comments,
                _ => CursorKind::All,
            };
            if words {
                let hits = ranked_content(
                    conn,
                    auth,
                    query,
                    kind,
                    reference,
                    cursor.as_ref(),
                    limit + 1,
                )
                .await?;
                let micros = (reference.unix_timestamp_nanos() / 1000) as i64;
                let (hits, next) = page::split(hits, limit, |hit: &Hit| SearchCursor {
                    kind: cursor_kind,
                    score_bits: Some(hit.score.to_bits()),
                    name: None,
                    id: hit.id,
                    reference: Some(micros),
                });
                results.items = load_content(conn, auth, query, words, &hits).await?;
                results.next_cursor = next;
            }
            if kind == SearchType::All && cursor.is_none() {
                let top = TOP_RESULTS as i64;
                let mut people = find_people(conn, query, None, top + 1).await?;
                results.more_people = people.len() > TOP_RESULTS;
                people.truncate(TOP_RESULTS);
                results.top_people = people
                    .into_iter()
                    .map(|found| person_result(found.summary, query))
                    .collect();
                let mut groups = find_groups(conn, auth, query, words, None, top + 1).await?;
                results.more_groups = groups.len() > TOP_RESULTS;
                groups.truncate(TOP_RESULTS);
                results.top_groups = load_groups(conn, auth, query, words, &groups).await?;
            }
        }
    }
    Ok(results)
}

/// Typeahead
///
/// The people and groups whose names best match what's typed so far: active people, and groups
/// the caller can see. For search fields, as the person types; 300 requests a minute per person.
#[utoipa::path(
    get,
    path = "/v1/search/typeahead",
    tag = "search",
    operation_id = "searchTypeahead",
    security(("session" = []), ("bearer" = [])),
    params(TypeaheadQuery),
    responses(
        (status = 200, description = "Suggestions.", body = TypeaheadResults),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `q` or `limit`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "`busy`: the search took too long.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn typeahead(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiQuery(request): ApiQuery<TypeaheadQuery>,
) -> Result<Json<TypeaheadResults>, ApiError> {
    let q = clean(request.q.as_deref());
    if q.chars().count() > MAX_QUERY {
        return Err(ApiError::invalid("q", "Use at most 200 characters."));
    }
    let limit = page::limit(request.limit.as_deref(), TYPEAHEAD_DEFAULT, TYPEAHEAD_MAX)?;
    let mut results = TypeaheadResults {
        people: Vec::new(),
        groups: Vec::new(),
    };
    if q.is_empty() || q.starts_with('#') {
        return Ok(Json(results));
    }
    state
        .rate_limiter()
        .check(&[(Limit::Typeahead, rate_limit::user_key(auth.user.id))])?;
    let query = Query {
        names: q.to_lowercase(),
        words: parse(&q).map(|query| query.words).unwrap_or_default(),
        text: q,
        hashtags: Vec::new(),
    };
    let mut tx = begin(&auth.db).await?;
    let found: Result<(), Failure> = async {
        results.people = users::suggest_people(&mut tx, &query.names, limit)
            .await?
            .into_iter()
            .map(|found| person_result(found.summary, &query))
            .collect();
        // Names only: descriptions would suggest groups whose names don't show why.
        let groups = find_groups(&mut tx, &auth, &query, false, None, limit).await?;
        results.groups = load_groups(&mut tx, &auth, &query, false, &groups).await?;
        Ok(())
    }
    .await;
    found.map_err(|error| match error {
        Failure::Database(error) => failed(error),
        Failure::Api(error) => error,
    })?;
    tx.commit().await?;
    Ok(Json(results))
}

/// The directory's search for the people the query names ([`users::search_people`]); nobody
/// when it asks for no words.
async fn find_people(
    conn: &mut PgConnection,
    query: &Query,
    after: Option<PersonAfter<'_>>,
    limit: i64,
) -> Result<Vec<users::PersonMatch>, sqlx::Error> {
    if query.names.is_empty() {
        return Ok(Vec::new());
    }
    users::search_people(
        conn,
        &query.names,
        &DirectoryFilters::default(),
        after,
        limit,
    )
    .await
}

fn person_result(person: UserSummary, query: &Query) -> PersonResult {
    PersonResult {
        kind: PersonTag::Person,
        name: highlight::highlight_words(&person.display_name, &query.words),
        person,
    }
}

/// A post or comment search found, before it's loaded.
#[derive(Debug, sqlx::FromRow)]
struct Hit {
    id: Uuid,
    /// `post` or `comment`.
    kind: String,
    score: f64,
}

/// The posts the caller may read now, not deleted, matching `$2` as full text. `$1` is the
/// caller, who reads every group when `$7`; `$3` the time ages count from. The score is the full-text rank, weighted by age: a
/// match 60 days (5,184,000 seconds) old counts half as much as a new one.
macro_rules! post_hits {
    () => {
        concat!(
            "select p.id, 'post' as kind, \
                 ts_rank(p.search_vector, websearch_to_tsquery('english', $2))::float8 \
                 / (1 + greatest(0, extract(epoch from $3::timestamptz - p.created_at))::float8 \
                    / 5184000) as score \
             from posts p \
             join groups g on g.id = p.group_id \
             left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
             where p.deleted_at is null \
               and p.search_vector @@ websearch_to_tsquery('english', $2) and ",
            sql_can_read_posts!("$7")
        )
    };
}

/// The comments the caller may read now matching `$2`, like [`post_hits`]: not deleted, nor their
/// post, nor (for a reply) their top-level comment, unless a moderator removed it (its replies
/// stay, under its tombstone).
macro_rules! comment_hits {
    () => {
        concat!(
            "select c.id, 'comment' as kind, \
                 ts_rank(c.search_vector, websearch_to_tsquery('english', $2))::float8 \
                 / (1 + greatest(0, extract(epoch from $3::timestamptz - c.created_at))::float8 \
                    / 5184000) as score \
             from comments c \
             join posts p on p.id = c.post_id \
             join groups g on g.id = p.group_id \
             left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
             left join comments parent on parent.id = c.parent_id \
             where c.deleted_at is null and p.deleted_at is null and ",
            sql_comment_listed!("parent"),
            " and c.search_vector @@ websearch_to_tsquery('english', $2) and ",
            sql_can_read_posts!("$7")
        )
    };
}

/// A page of `hits`, best first, after the cursor `($4, $5)`, at most `$6`.
macro_rules! ranked_page {
    ($($hits:tt)*) => {
        concat!(
            "select id, kind, score from (",
            $($hits)*,
            ") hits where $4::float8 is null or (score, id) < ($4, $5) \
             order by score desc, id desc limit $6"
        )
    };
}

const POSTS_PAGE: &str = ranked_page!(post_hits!());
const COMMENTS_PAGE: &str = ranked_page!(comment_hits!());
const CONTENT_PAGE: &str = ranked_page!(post_hits!(), " union all ", comment_hits!());

/// Posts, comments or both matching the query's full text, best first.
async fn ranked_content(
    conn: &mut PgConnection,
    auth: &AuthSession,
    query: &Query,
    kind: SearchType,
    reference: OffsetDateTime,
    cursor: Option<&SearchCursor>,
    limit: i64,
) -> Result<Vec<Hit>, sqlx::Error> {
    let sql = match kind {
        SearchType::Posts => POSTS_PAGE,
        SearchType::Comments => COMMENTS_PAGE,
        _ => CONTENT_PAGE,
    };
    sqlx::query_as(sql)
        .bind(auth.user.id)
        .bind(&query.text)
        .bind(reference)
        .bind(cursor.and_then(SearchCursor::score))
        .bind(cursor.map(|cursor| cursor.id))
        .bind(limit)
        .bind(policy::reads_every_group(auth.user.org_role))
        .fetch_all(conn)
        .await
}

/// Posts the caller (who reads every group when `$7`) may read with every hashtag in `$2` (the
/// first is `$2[1]`) and, when `$3` is true, matching `$4` as full text; newest first, before the
/// post `$5`, at most `$6`. The walk follows the first hashtag's index from the cursor, as the
/// hashtag feed does.
const TAGGED_POSTS: &str = concat!(
    "select p.id, 'post' as kind, 0::float8 as score \
     from post_hashtags h \
     join posts p on p.id = h.post_id \
     join groups g on g.id = p.group_id \
     left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
     where h.tag = ($2::text[])[1] and p.deleted_at is null and ",
    sql_can_read_posts!("$7"),
    " and (cardinality($2::text[]) = 1 \
          or (select count(*) from post_hashtags o where o.post_id = p.id and o.tag = any($2)) \
             = cardinality($2::text[])) \
       and (not $3 or p.search_vector @@ websearch_to_tsquery('english', $4)) \
       and h.post_id < coalesce($5::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff') \
     order by h.post_id desc limit $6"
);

async fn tagged_posts(
    conn: &mut PgConnection,
    auth: &AuthSession,
    query: &Query,
    words: bool,
    cursor: Option<&SearchCursor>,
    limit: i64,
) -> Result<Vec<Hit>, sqlx::Error> {
    sqlx::query_as(TAGGED_POSTS)
        .bind(auth.user.id)
        .bind(&query.hashtags)
        .bind(words)
        .bind(&query.text)
        .bind(cursor.map(|cursor| cursor.id))
        .bind(limit)
        .bind(policy::reads_every_group(auth.user.org_role))
        .fetch_all(conn)
        .await
}

/// A post or comment as results show it, with its reader's text marked by `ts_headline`.
#[derive(Debug, sqlx::FromRow)]
struct ContentRow {
    id: Uuid,
    post_id: Uuid,
    parent_id: Option<Uuid>,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    group_id: Uuid,
    group_name: String,
    #[sqlx(try_from = "String")]
    group_privacy: GroupPrivacy,
    author_id: Uuid,
    author_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    author_photo: Option<PersonPhoto>,
    marked: String,
}

/// The reader's text `$3`-marked (when `$3` isn't empty) with the headline options `$4`.
macro_rules! marked_text {
    ($table:literal) => {
        concat!(
            "case when $3 = '' then coalesce(",
            $table,
            ".plain_text, '') else ts_headline('english', coalesce(",
            $table,
            ".plain_text, ''), websearch_to_tsquery('english', $3), $4) end as marked"
        )
    };
}

/// The posts `$2` the caller (`$1`, who reads every group when `$5`) may still read, as results
/// show them.
const LOAD_POSTS: &str = concat!(
    "select p.id, p.id as post_id, null::uuid as parent_id, p.created_at, p.edited_at, \
        g.id as group_id, g.name as group_name, g.privacy as group_privacy, \
        u.id as author_id, u.display_name as author_name, u.job_title as author_job_title, \
        u.department as author_department, u.photo_media_id as author_photo, ",
    marked_text!("p"),
    " from posts p \
     join groups g on g.id = p.group_id \
     join users u on u.id = p.author_id \
     left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
     where p.id = any($2) and p.deleted_at is null and ",
    sql_can_read_posts!("$5")
);

/// The comments `$2` the caller (`$1`, who reads every group when `$5`) may still read, as
/// results show them.
const LOAD_COMMENTS: &str = concat!(
    "select c.id, c.post_id, c.parent_id, c.created_at, c.edited_at, \
        g.id as group_id, g.name as group_name, g.privacy as group_privacy, \
        u.id as author_id, u.display_name as author_name, u.job_title as author_job_title, \
        u.department as author_department, u.photo_media_id as author_photo, ",
    marked_text!("c"),
    " from comments c \
     join posts p on p.id = c.post_id \
     join groups g on g.id = p.group_id \
     join users u on u.id = c.author_id \
     left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
     left join comments parent on parent.id = c.parent_id \
     where c.id = any($2) and c.deleted_at is null and p.deleted_at is null and ",
    sql_comment_listed!("parent"),
    " and ",
    sql_can_read_posts!("$5")
);

/// Loads the posts and comments of `hits`, in their order, with snippets. Any the caller can no
/// longer read (deleted meanwhile) are left out.
async fn load_content(
    conn: &mut PgConnection,
    auth: &AuthSession,
    query: &Query,
    words: bool,
    hits: &[Hit],
) -> Result<Vec<SearchResult>, sqlx::Error> {
    let (posts, comments): (Vec<&Hit>, Vec<&Hit>) = hits.iter().partition(|hit| hit.kind == "post");
    let text = if words { query.text.as_str() } else { "" };
    let mut rows: HashMap<Uuid, ContentRow> = HashMap::with_capacity(hits.len());
    for (sql, ids) in [(LOAD_POSTS, posts), (LOAD_COMMENTS, comments)] {
        if ids.is_empty() {
            continue;
        }
        let ids: Vec<Uuid> = ids.iter().map(|hit| hit.id).collect();
        let loaded: Vec<ContentRow> = sqlx::query_as(sql)
            .bind(auth.user.id)
            .bind(&ids)
            .bind(text)
            .bind(highlight::HEADLINE_OPTIONS)
            .bind(policy::reads_every_group(auth.user.org_role))
            .fetch_all(&mut *conn)
            .await?;
        rows.extend(loaded.into_iter().map(|row| (row.id, row)));
    }
    Ok(hits
        .iter()
        .filter_map(|hit| {
            let row = rows.remove(&hit.id)?;
            let snippet = snippet_of(&row.marked, &query.hashtags);
            let group = GroupRef {
                id: row.group_id,
                name: row.group_name,
                privacy: row.group_privacy,
            };
            let author = UserSummary {
                id: row.author_id,
                display_name: row.author_name,
                job_title: row.author_job_title,
                department: row.author_department,
                photo: row.author_photo,
            };
            Some(if hit.kind == "post" {
                SearchResult::Post(PostResult {
                    kind: PostTag::Post,
                    post: SearchPost {
                        id: row.id,
                        group,
                        author,
                        created_at: row.created_at,
                        edited_at: row.edited_at,
                    },
                    snippet,
                })
            } else {
                SearchResult::Comment(CommentResult {
                    kind: CommentTag::Comment,
                    comment: SearchComment {
                        id: row.id,
                        post_id: row.post_id,
                        parent_id: row.parent_id,
                        group,
                        author,
                        created_at: row.created_at,
                        edited_at: row.edited_at,
                    },
                    snippet,
                })
            })
        })
        .collect())
}

/// A snippet of `marked` text (marked by `ts_headline`, or not at all), with the `hashtags` in
/// it highlighted too.
fn snippet_of(marked: &str, hashtags: &[String]) -> HighlightedText {
    let (text, mut ranges) = highlight::unmark(marked);
    if !hashtags.is_empty() {
        ranges.extend(
            content::hashtag_spans(&text)
                .into_iter()
                .filter(|(_, tag)| hashtags.contains(tag))
                .map(|(span, _)| span),
        );
    }
    highlight::snippet(&text, &highlight::merge(ranges))
}

/// A group search found, before it's loaded.
#[derive(Debug, sqlx::FromRow)]
struct GroupHit {
    id: Uuid,
    sort_name: String,
    score: f64,
}

/// Groups the caller (`$1`, who reads every group when `$10`) can see whose names match `$2` (the
/// query's names, with `$3` their LIKE pattern) by substring or trigram, or, when `$4` is true,
/// whose names or descriptions match `$5` as full text; best first, after the cursor
/// `($6, $7, $8)`, at most `$9`.
const FIND_GROUPS: &str = concat!(
    "select id, sort_name, score from ( \
         select g.id, lower(g.name) as sort_name, \
             2 * word_similarity($2, lower(g.name))::float8 \
             + case when $4 \
                 then ts_rank(g.search_vector, websearch_to_tsquery('english', $5))::float8 \
                 else 0 end as score \
         from groups g \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where ",
    sql_can_see_group!("$10"),
    " and (lower(g.name) like $3 or $2 <% lower(g.name) \
              or ($4 and g.search_vector @@ websearch_to_tsquery('english', $5))) \
     ) matches \
     where $6::float8 is null or score < $6 or (score = $6 and (sort_name, id) > ($7, $8)) \
     order by score desc, sort_name, id limit $9"
);

async fn find_groups(
    conn: &mut PgConnection,
    auth: &AuthSession,
    query: &Query,
    words: bool,
    cursor: Option<&SearchCursor>,
    limit: i64,
) -> Result<Vec<GroupHit>, sqlx::Error> {
    if query.names.is_empty() {
        return Ok(Vec::new());
    }
    sqlx::query_as(FIND_GROUPS)
        .bind(auth.user.id)
        .bind(&query.names)
        .bind(format!("%{}%", users::like_escape(&query.names)))
        .bind(words)
        .bind(&query.text)
        .bind(cursor.and_then(SearchCursor::score))
        .bind(cursor.and_then(|cursor| cursor.name.as_deref()))
        .bind(cursor.map(|cursor| cursor.id))
        .bind(limit)
        .bind(policy::reads_every_group(auth.user.org_role))
        .fetch_all(conn)
        .await
}

/// The descriptions of the groups `$2` the caller (`$1`, who reads every group when `$5`) can
/// see, marked where they match `$3` as full text (when `$3` isn't empty).
const MARK_DESCRIPTIONS: &str = concat!(
    "select g.id, case when $3 = '' then g.description \
         else ts_headline('english', g.description, websearch_to_tsquery('english', $3), $4) \
         end as marked \
     from groups g \
     left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
     where g.id = any($2) and ",
    sql_can_see_group!("$5")
);

/// Loads the groups of `hits`, in their order, as results show them. Any the caller can no longer
/// see are left out.
async fn load_groups(
    conn: &mut PgConnection,
    auth: &AuthSession,
    query: &Query,
    words: bool,
    hits: &[GroupHit],
) -> Result<Vec<GroupResult>, Failure> {
    if hits.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = hits.iter().map(|hit| hit.id).collect();
    let mut summaries: HashMap<Uuid, GroupSummary> =
        groups::visible_summaries(conn, &auth.user, &ids)
            .await?
            .into_iter()
            .map(|summary| (summary.id, summary))
            .collect();
    let mut descriptions: HashMap<Uuid, String> =
        sqlx::query_as::<_, (Uuid, String)>(MARK_DESCRIPTIONS)
            .bind(auth.user.id)
            .bind(&ids)
            .bind(if words { query.text.as_str() } else { "" })
            .bind(highlight::HEADLINE_OPTIONS)
            .bind(policy::reads_every_group(auth.user.org_role))
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    Ok(hits
        .iter()
        .filter_map(|hit| {
            let group = summaries.remove(&hit.id)?;
            let description = descriptions
                .remove(&hit.id)
                .filter(|marked| !marked.trim().is_empty())
                .map(|marked| snippet_of(&marked, &[]));
            Some(GroupResult {
                kind: GroupTag::Group,
                name: highlight::highlight_words(&group.name, &query.words),
                group,
                description,
            })
        })
        .collect())
}

/// The plan Postgres runs for a first page of posts and comments (`kind` `all`, `posts` or
/// `comments`) searching `q` as `viewer` (with their organisation role, so an owner's or admin's
/// plan reads every group), with `EXPLAIN (ANALYZE, BUFFERS)`: for the timing test and for
/// checking plans by hand. Not part of the API.
#[doc(hidden)]
pub async fn explain(
    db: &PgPool,
    viewer: Uuid,
    q: &str,
    kind: SearchType,
) -> Result<String, sqlx::Error> {
    let sql = match kind {
        SearchType::Posts => concat!("explain (analyze, buffers) ", ranked_page!(post_hits!())),
        SearchType::Comments => {
            concat!("explain (analyze, buffers) ", ranked_page!(comment_hits!()))
        }
        _ => concat!(
            "explain (analyze, buffers) ",
            ranked_page!(post_hits!(), " union all ", comment_hits!())
        ),
    };
    let mut tx = begin(db).await?;
    let org_role: String = sqlx::query_scalar("select org_role from users where id = $1")
        .bind(viewer)
        .fetch_one(&mut *tx)
        .await?;
    let reads_all = OrgRole::try_from(org_role).is_ok_and(policy::reads_every_group);
    let lines: Vec<String> = sqlx::query_scalar(sql)
        .bind(viewer)
        .bind(q)
        .bind(OffsetDateTime::now_utc())
        .bind(None::<f64>)
        .bind(None::<Uuid>)
        .bind(page::DEFAULT_LIMIT + 1)
        .bind(reads_all)
        .fetch_all(&mut *tx)
        .await?;
    Ok(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queries_are_cleaned_of_controls_and_trimmed() {
        assert_eq!(clean(Some("  launch\u{0}\tplan\u{7f} ")), "launch  plan");
        assert_eq!(clean(None), "");
    }

    #[test]
    fn queries_separate_hashtags_from_words() {
        let query = parse("#Launch \"big plan\" -draft or #launch #Café? Ada").unwrap();
        assert_eq!(query.hashtags, ["launch"]);
        assert_eq!(query.text, "\"big plan\" -draft or #Café? Ada");
        assert_eq!(query.words, ["big", "plan", "café", "ada"]);
        assert_eq!(query.names, "big plan café ada");

        let query = parse("#a #b #c #d #e #a").unwrap();
        assert_eq!(query.hashtags, ["a", "b", "c", "d", "e"]);
        assert_eq!(query.text, "");
    }

    #[test]
    fn names_are_matched_on_the_words_asked_for() {
        let words = |q: &str| parse(q).unwrap().words;
        assert_eq!(words("launch -marketing"), ["launch"]);
        assert_eq!(words("launch OR Marketing"), ["launch", "marketing"]);
        assert_eq!(words("launch -\"marketing team\" crew"), ["launch", "crew"]);
        assert_eq!(
            words("\"black or white\" - \"cats\""),
            ["black", "white", "cats"]
        );
        assert_eq!(words("-\"launch crew"), Vec::<String>::new());
        assert_eq!(
            words("e-mail (draft), ada@example.com"),
            ["e-mail", "draft", "ada@example.com"]
        );
        let nothing = parse("-marketing or -\"launch crew\"").unwrap();
        assert!(nothing.words.is_empty());
        assert_eq!(nothing.names, "");
    }

    #[test]
    fn queries_have_limits() {
        assert!(parse(&"a".repeat(MAX_QUERY)).is_ok());
        assert!(
            parse(&"\u{1f680}".repeat(MAX_QUERY)).is_ok(),
            "characters, not bytes"
        );
        assert!(parse(&"a".repeat(MAX_QUERY + 1)).is_err());
        assert!(parse("#a #b #c #d #e #f").is_err());
    }

    #[test]
    fn cursors_fit_only_their_own_list() {
        let content = SearchCursor {
            kind: CursorKind::Posts,
            score_bits: Some(0.5f64.to_bits()),
            name: None,
            id: Uuid::now_v7(),
            reference: Some(1),
        };
        let decoded = SearchCursor::decode(Some(&content.encode())).unwrap();
        assert!(
            cursor_for(decoded.clone(), CursorKind::Posts)
                .unwrap()
                .is_some()
        );
        assert!(cursor_for(decoded.clone(), CursorKind::Comments).is_err());
        assert!(cursor_for(decoded, CursorKind::Tagged).is_err());
        let broken = SearchCursor {
            reference: None,
            ..content
        };
        assert!(cursor_for(Some(broken), CursorKind::Posts).is_err());
        assert!(cursor_for(None, CursorKind::People).unwrap().is_none());
    }

    #[test]
    fn cursors_keep_scores_exactly() {
        // Scores like these (ranks divided by recency weights) don't all survive a trip through
        // a JSON number; the next page must start strictly after exactly this one.
        let mut score = 0.060_792_710_632_085_8_f64;
        for n in 0..10_000 {
            score = score / (1.0 + f64::from(n) / 5_184_000.0) + 1e-9;
            let cursor = SearchCursor {
                kind: CursorKind::All,
                score_bits: Some(score.to_bits()),
                name: None,
                id: Uuid::nil(),
                reference: Some(0),
            };
            let decoded = SearchCursor::decode(Some(&cursor.encode()))
                .unwrap()
                .unwrap();
            assert_eq!(decoded.score(), Some(score));
        }
    }

    #[test]
    fn snippets_highlight_the_hashtags_searched_for() {
        let snippet = snippet_of(
            "Ready for #Launch and #launches? #LAUNCH!",
            &["launch".into()],
        );
        let units: Vec<u16> = snippet.text.encode_utf16().collect();
        let parts: Vec<String> = snippet
            .highlights
            .iter()
            .map(|range| String::from_utf16_lossy(&units[range.start as usize..range.end as usize]))
            .collect();
        assert_eq!(parts, ["#Launch", "#LAUNCH"]);
    }
}
