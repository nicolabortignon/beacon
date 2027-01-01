//! Posts: writing them in Beacon Markdown, reading, editing (keeping each earlier version),
//! deleting and pinning. Mentions and hashtags are extracted on every write and kept in step
//! with the body.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use unicode_normalization::char::is_combining_mark;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content::{self, Extracted};
use crate::groups::{self, GroupPosting, GroupPrivacy, GroupRef, GroupRole};
use crate::http::{ApiError, ApiJson, Problem};
use crate::policy::{self, Actor, GroupFacts};
use crate::users::{User, UserSummary};

/// Longest post body, in characters (code points) after trimming.
pub const MAX_BODY: usize = 20_000;
/// Most distinct people one post may mention.
pub const MAX_MENTIONS: usize = 50;
/// Most distinct hashtags one post may use.
pub const MAX_HASHTAGS: usize = 30;
/// The header that makes creating a post safe to retry.
pub const IDEMPOTENCY_KEY: &str = "idempotency-key";

/// What the caller may do with a post.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostViewer {
    pub can_edit: bool,
    pub can_delete: bool,
    pub can_pin: bool,
}

/// A post.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: Uuid,
    pub group: GroupRef,
    pub author: UserSummary,
    /// Beacon Markdown source. Parse it with `parseBeaconMarkdown`; never render it as HTML.
    #[schema(
        example = "Welcome, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)! #hello"
    )]
    pub body: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When it was last edited.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
    pub pinned: bool,
    pub viewer: PostViewer,
}

/// A post as stored, with its group and the caller's role in that group.
#[derive(Debug, sqlx::FromRow)]
pub(crate) struct PostRow {
    id: Uuid,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    pinned_at: Option<OffsetDateTime>,
    deleted: bool,
    author_id: Uuid,
    author_display_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    group_id: Uuid,
    group_name: String,
    #[sqlx(try_from = "String")]
    group_privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    group_posting: GroupPosting,
    group_is_company: bool,
    group_archived: bool,
    viewer_role: Option<String>,
}

/// Selects [`PostRow`]s for the caller `$1`, followed by more joins or a `where` clause, as a
/// literal for `concat!`. `p` is the post, `g` its group, `a` its author and `vm` the caller's
/// membership of the group (null when they aren't a member).
macro_rules! select_posts {
    () => {
        "select p.id, p.body, p.created_at, p.edited_at, p.pinned_at, \
                p.deleted_at is not null as deleted, p.author_id, \
                a.display_name as author_display_name, a.job_title as author_job_title, \
                a.department as author_department, g.id as group_id, g.name as group_name, \
                g.privacy as group_privacy, g.posting as group_posting, \
                g.is_company as group_is_company, g.archived_at is not null as group_archived, \
                vm.role as viewer_role \
         from posts p join groups g on g.id = p.group_id join users a on a.id = p.author_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 "
    };
}
pub(crate) use select_posts;

impl PostRow {
    fn facts(&self) -> GroupFacts {
        GroupFacts {
            privacy: self.group_privacy,
            posting: self.group_posting,
            is_company: self.group_is_company,
            archived: self.group_archived,
        }
    }

    fn actor(&self, viewer: &User) -> Result<Actor, ApiError> {
        Ok(Actor {
            org_role: viewer.org_role,
            group_role: GroupRole::parse(self.viewer_role.clone())?,
        })
    }

    pub fn id(&self) -> Uuid {
        self.id
    }

    /// Refuses unless `viewer` may read the post: `not_found` for deleted posts and secret
    /// groups, `forbidden` for closed groups they aren't in.
    pub fn readable_by(&self, viewer: &User) -> Result<(), ApiError> {
        if self.deleted {
            return Err(ApiError::NotFound);
        }
        Ok(policy::read_posts(&self.facts(), &self.actor(viewer)?)?)
    }

    /// The post as `viewer` sees it, with what they may do with it.
    pub fn into_post(self, viewer: &User) -> Result<Post, ApiError> {
        let facts = self.facts();
        let actor = self.actor(viewer)?;
        let is_author = self.author_id == viewer.id;
        Ok(Post {
            viewer: PostViewer {
                can_edit: policy::edit_post(&facts, &actor, is_author).is_ok(),
                can_delete: policy::delete_post(&facts, &actor, is_author).is_ok(),
                can_pin: policy::pin_post(&facts, &actor).is_ok(),
            },
            id: self.id,
            group: GroupRef {
                id: self.group_id,
                name: self.group_name,
                privacy: self.group_privacy,
            },
            author: UserSummary {
                id: self.author_id,
                display_name: self.author_display_name,
                job_title: self.author_job_title,
                department: self.author_department,
            },
            body: self.body,
            created_at: self.created_at,
            edited_at: self.edited_at,
            pinned: self.pinned_at.is_some(),
        })
    }
}

/// Turns rows into posts as `viewer` sees them.
pub(crate) fn into_posts(rows: Vec<PostRow>, viewer: &User) -> Result<Vec<Post>, ApiError> {
    rows.into_iter().map(|row| row.into_post(viewer)).collect()
}

/// The post `id`, deleted or not, with `viewer`'s role in its group.
pub(crate) async fn load<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: Uuid,
) -> Result<Option<PostRow>, sqlx::Error> {
    sqlx::query_as(concat!(select_posts!(), "where p.id = $2"))
        .bind(viewer)
        .bind(id)
        .fetch_optional(db)
        .await
}

/// The post at path `id` if `allowed` lets `auth`'s user act on it, locked until the
/// transaction ends (with `lock_group`, its group too, taken first). `allowed` is asked before
/// locking, so only people who may act ever wait, and again on the post as it is once locked.
async fn lock_post(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: &str,
    lock_group: bool,
    allowed: impl Fn(&PostRow) -> Result<(), ApiError>,
) -> Result<PostRow, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let post = load(&mut *conn, id, auth.user.id)
        .await?
        .filter(|post| !post.deleted)
        .ok_or(ApiError::NotFound)?;
    allowed(&post)?;
    if lock_group {
        groups::lock_row(&mut *conn, post.group_id).await?;
    }
    sqlx::query("select 1 from posts where id = $1 for no key update")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    // A statement of its own, so it sees whatever changed while waiting for the locks.
    let post = load(&mut *conn, id, auth.user.id)
        .await?
        .filter(|post| !post.deleted)
        .ok_or(ApiError::NotFound)?;
    allowed(&post)?;
    Ok(post)
}

/// A post's body, from the request.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PostBodyRequest {
    /// Beacon Markdown: 1 to 20,000 characters after trimming, at least one of them visible,
    /// mentioning at most 50 people and using at most 30 hashtags. No control characters but tab
    /// and newline. Lists and quotes nest at most 19 levels deep, and no line may be indented so
    /// that the apps could show it as code where CommonMark continues a paragraph.
    #[schema(
        example = "Welcome, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)! #hello"
    )]
    pub body: String,
}

/// Checks a post body, returning it as stored (trimmed, with Windows line endings normalised)
/// and what it contains.
pub(crate) fn check_body(raw: &str) -> Result<(String, Extracted), ApiError> {
    check_markdown(raw, MAX_BODY, "post")
}

/// Checks a Beacon Markdown body of at most `max` characters, the body of one `noun` (a post or
/// a comment), returning it as stored (trimmed, with Windows line endings normalised) and what
/// it contains. Posts and comments follow the same rules but for their length.
pub(crate) fn check_markdown(
    raw: &str,
    max: usize,
    noun: &str,
) -> Result<(String, Extracted), ApiError> {
    let invalid = |message: &str| ApiError::invalid("body", message);
    let body = normalise_body(raw);
    let body = body.as_str();
    if body
        .chars()
        .any(|c| c.is_control() && c != '\t' && c != '\n')
    {
        return Err(invalid("Remove control characters."));
    }
    if !body.chars().any(is_visible_base) {
        return Err(invalid("Write something first."));
    }
    if body.chars().count() > max {
        return Err(invalid(&format!(
            "Use at most {} characters.",
            thousands(max)
        )));
    }
    let extracted = content::extract(body);
    if extracted.too_deep {
        return Err(invalid("Lists and quotes can nest at most 19 levels deep."));
    }
    if let Some(line) = extracted.ambiguous_indent_line {
        return Err(invalid(&format!(
            "Line {line} has extra spaces before a list or quote marker, so it can't be shown \
             reliably. Remove them."
        )));
    }
    if extracted.mentions.len() > MAX_MENTIONS {
        return Err(invalid(&format!(
            "Mention at most {MAX_MENTIONS} people in one {noun}."
        )));
    }
    if extracted.hashtags.len() > MAX_HASHTAGS {
        return Err(invalid(&format!(
            "Use at most {MAX_HASHTAGS} hashtags in one {noun}."
        )));
    }
    Ok((body.to_owned(), extracted))
}

/// `n` with commas between thousands: 20,000.
fn thousands(n: usize) -> String {
    let digits = n.to_string();
    let mut text = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

/// Unicode's Default_Ignorable_Code_Point set (16.0): characters that show nothing by
/// themselves, such as the soft hyphen, zero-width spaces and joiners, bidi controls, Hangul
/// fillers, variation selectors and tag characters.
const DEFAULT_IGNORABLE: [(char, char); 17] = [
    ('\u{00AD}', '\u{00AD}'),
    ('\u{034F}', '\u{034F}'),
    ('\u{061C}', '\u{061C}'),
    ('\u{115F}', '\u{1160}'),
    ('\u{17B4}', '\u{17B5}'),
    ('\u{180B}', '\u{180F}'),
    ('\u{200B}', '\u{200F}'),
    ('\u{202A}', '\u{202E}'),
    ('\u{2060}', '\u{206F}'),
    ('\u{3164}', '\u{3164}'),
    ('\u{FE00}', '\u{FE0F}'),
    ('\u{FEFF}', '\u{FEFF}'),
    ('\u{FFA0}', '\u{FFA0}'),
    ('\u{FFF0}', '\u{FFF8}'),
    ('\u{1BCA0}', '\u{1BCA3}'),
    ('\u{1D173}', '\u{1D17A}'),
    ('\u{E0000}', '\u{E0FFF}'),
];

/// Whether `c` is drawn as a character of its own: not whitespace, a default ignorable code
/// point or the blank Braille pattern, which show nothing, nor a combining mark, which only
/// changes the character before it. A body without one is empty.
pub(crate) fn is_visible_base(c: char) -> bool {
    !(c.is_whitespace()
        || c == '\u{2800}'
        || DEFAULT_IGNORABLE
            .iter()
            .any(|&(first, last)| (first..=last).contains(&c))
        || is_combining_mark(c))
}

/// A body as stored: Windows line endings normalised, surrounding whitespace trimmed.
pub(crate) fn normalise_body(raw: &str) -> String {
    raw.replace("\r\n", "\n").trim().to_owned()
}

/// [`check_body`] on a blocking thread, since parsing up to 20,000 characters of Markdown is CPU
/// work. Handlers call it before taking any locks and report its verdict after the permission
/// checks, so outsiders still get their 404 or 403 first.
async fn check_body_in_background(
    raw: String,
) -> Result<Result<(String, Extracted), ApiError>, ApiError> {
    tokio::task::spawn_blocking(move || check_body(&raw))
        .await
        .map_err(|error| ApiError::Internal(anyhow::Error::new(error)))
}

/// The `Idempotency-Key` header, if sent: 1 to 64 visible ASCII characters.
pub(crate) fn idempotency_key(headers: &HeaderMap) -> Result<Option<String>, ApiError> {
    let mut values = headers.get_all(IDEMPOTENCY_KEY).iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(ApiError::invalid("Idempotency-Key", "Send this only once."));
    }
    value
        .to_str()
        .ok()
        .filter(|key| (1..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic()))
        .map(|key| Some(key.to_owned()))
        .ok_or_else(|| {
            ApiError::invalid("Idempotency-Key", "Use 1 to 64 visible ASCII characters.")
        })
}

/// Replaces the mentions and hashtags of `post`, an undeleted post in `group`, with
/// `extracted`'s, and keeps the group's hashtag counts in step. Mentions of IDs that aren't
/// people are dropped.
async fn save_extracted(
    conn: &mut PgConnection,
    post: Uuid,
    group: Uuid,
    extracted: &Extracted,
) -> Result<(), sqlx::Error> {
    sqlx::query("delete from post_mentions where post_id = $1")
        .bind(post)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "insert into post_mentions (post_id, user_id) \
         select $1, id from users where id = any($2)",
    )
    .bind(post)
    .bind(&extracted.mentions)
    .execute(&mut *conn)
    .await?;
    let removed: Vec<String> = sqlx::query_scalar(
        "delete from post_hashtags where post_id = $1 and tag <> all($2) returning tag",
    )
    .bind(post)
    .bind(&extracted.hashtags)
    .fetch_all(&mut *conn)
    .await?;
    let added: Vec<String> = sqlx::query_scalar(
        "insert into post_hashtags (post_id, tag) select $1, unnest($2::text[]) \
         on conflict do nothing returning tag",
    )
    .bind(post)
    .bind(&extracted.hashtags)
    .fetch_all(&mut *conn)
    .await?;
    count_hashtags(conn, group, &added, &removed).await
}

/// Counts one more post in `group` for each `added` tag and one fewer for each `removed` one
/// (never both for a tag), deleting counts that reach zero. One upsert makes every change, rows
/// in tag order: separate statements for the two kinds could deadlock with another writer.
async fn count_hashtags(
    conn: &mut PgConnection,
    group: Uuid,
    added: &[String],
    removed: &[String],
) -> Result<(), sqlx::Error> {
    let mut changes: Vec<(&str, i32)> = added
        .iter()
        .map(|tag| (tag.as_str(), 1))
        .chain(removed.iter().map(|tag| (tag.as_str(), -1)))
        .collect();
    if changes.is_empty() {
        return Ok(());
    }
    // Every writer takes the rows in the same order, so two can't wait for each other.
    changes.sort_unstable();
    let (tags, changes): (Vec<&str>, Vec<i32>) = changes.into_iter().unzip();
    sqlx::query(
        "insert into group_hashtag_counts (group_id, tag, post_count) \
         select $1, c.tag, c.change \
         from unnest($2::text[], $3::int4[]) with ordinality as c (tag, change, n) order by c.n \
         on conflict (group_id, tag) \
         do update set post_count = group_hashtag_counts.post_count + excluded.post_count",
    )
    .bind(group)
    .bind(&tags)
    .bind(&changes)
    .execute(&mut *conn)
    .await?;
    if !removed.is_empty() {
        sqlx::query(
            "delete from group_hashtag_counts \
             where group_id = $1 and tag = any($2) and post_count <= 0",
        )
        .bind(group)
        .bind(removed)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// What a person already posted with an `Idempotency-Key`.
enum Earlier {
    Nothing,
    /// The same post: to the same group, with the body it was first written with (once line
    /// endings and the surrounding whitespace are normalised), however it has been edited since.
    /// As `GET /posts/{id}` answers it now.
    Same(Box<Post>),
    /// A different post: the key was reused by mistake.
    Different,
}

/// What `auth`'s user posted with `key`, compared with posting `body` to `group`.
async fn posted_with(
    auth: &AuthSession,
    key: &str,
    group: Uuid,
    body: &str,
) -> Result<Earlier, ApiError> {
    let row = sqlx::query_as::<_, PostRow>(concat!(
        select_posts!(),
        "where p.author_id = $1 and p.idempotency_key = $2"
    ))
    .bind(auth.user.id)
    .bind(key)
    .fetch_optional(&auth.db)
    .await?;
    let Some(row) = row else {
        return Ok(Earlier::Nothing);
    };
    // What it said before its first edit, if it has been edited.
    let first_body: Option<String> = sqlx::query_scalar(
        "select body from post_revisions where post_id = $1 order by id limit 1",
    )
    .bind(row.id)
    .fetch_optional(&auth.db)
    .await?;
    let first_body = first_body.as_deref().unwrap_or(&row.body);
    if row.group_id != group || first_body != normalise_body(body) {
        return Ok(Earlier::Different);
    }
    row.readable_by(&auth.user)?;
    Ok(Earlier::Same(Box::new(row.into_post(&auth.user)?)))
}

fn reused_key() -> ApiError {
    ApiError::invalid(
        "Idempotency-Key",
        "This key was already used for a different post. Use a new key for each post.",
    )
}

/// Write a post
///
/// Posts to a group, for members (or only admins and moderators, when posting is limited to
/// them). Never in an archived group (`group_archived`). With an `Idempotency-Key`, repeating
/// the request (same group, and the body the post was first written with, even after edits)
/// returns that post with `200` instead of posting again; reusing the key for a different post
/// is `validation_failed` on `Idempotency-Key`.
/// Creating posts and groups shares one limit: 20 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/posts",
    tag = "posts",
    operation_id = "createPost",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The group's ID."),
        ("Idempotency-Key" = Option<String>, Header, description = "1 to 64 visible ASCII characters, unique per post: repeating it returns the post it created."),
    ),
    request_body = PostBodyRequest,
    responses(
        (status = 201, description = "Posted.", body = Post),
        (status = 200, description = "Already posted with this `Idempotency-Key` (same group, same first body): that post as it is now.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: may not post in this group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the body, or an `Idempotency-Key` that's malformed or was used for a different post.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    headers: HeaderMap,
    ApiJson(request): ApiJson<PostBodyRequest>,
) -> Result<Response, ApiError> {
    let checked = check_body_in_background(request.body.clone()).await?;
    let key = idempotency_key(&headers);
    // A group the caller can't see is a 404 before anything is said about the request.
    let group = groups::visible(&auth, &id).await?;
    let earlier = match &key {
        Ok(Some(key)) => posted_with(&auth, key, group.id, &request.body).await?,
        _ => Earlier::Nothing,
    };
    if let Earlier::Same(post) = earlier {
        return Ok((StatusCode::OK, Json(post)).into_response());
    }

    let mut tx = auth.db.begin().await?;
    let (group, facts, actor) = groups::lock_visible(&mut tx, &auth, &id).await?;
    policy::post(&facts, &actor)?;
    let key = key?;
    if matches!(earlier, Earlier::Different) {
        return Err(reused_key());
    }
    let (body, extracted) = checked?;
    state
        .rate_limiter()
        .check(&[(Limit::Create, rate_limit::user_key(auth.user.id))])?;
    let inserted: Option<Uuid> = sqlx::query_scalar(
        "insert into posts (id, group_id, author_id, body, idempotency_key) \
         values ($1, $2, $3, $4, $5) on conflict (author_id, idempotency_key) do nothing \
         returning id",
    )
    .bind(Uuid::now_v7())
    .bind(group.id)
    .bind(auth.user.id)
    .bind(&body)
    .bind(key.as_deref())
    .fetch_optional(&mut *tx)
    .await?;
    let Some(post_id) = inserted else {
        // A request with the same key got there first.
        drop(tx);
        let key = key.as_deref().unwrap_or_default();
        return match posted_with(&auth, key, group.id, &body).await? {
            Earlier::Same(post) => Ok((StatusCode::OK, Json(post)).into_response()),
            Earlier::Different => Err(reused_key()),
            Earlier::Nothing => Err(anyhow::anyhow!("the post with this key vanished").into()),
        };
    };
    save_extracted(&mut tx, post_id, group.id, &extracted).await?;
    sqlx::query("update groups set last_post_at = now() where id = $1")
        .bind(group.id)
        .execute(&mut *tx)
        .await?;
    let post = load(&mut *tx, post_id, auth.user.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a new post vanished"))?
        .into_post(&auth.user)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(post)).into_response())
}

/// A post
///
/// A post the caller may read: any in open groups, and in closed and secret groups they're a
/// member of.
#[utoipa::path(
    get,
    path = "/v1/posts/{id}",
    tag = "posts",
    operation_id = "getPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a closed group the caller isn't in.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post, deleted, or in a secret group the caller isn't in.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(auth: AuthSession, Path(id): Path<String>) -> Result<Json<Post>, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let post = load(&auth.db, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    post.readable_by(&auth.user)?;
    Ok(Json(post.into_post(&auth.user)?))
}

/// Edit a post
///
/// Replaces a post's body; the earlier version is kept. For its author, unless the group is
/// archived (`group_archived`).
#[utoipa::path(
    patch,
    path = "/v1/posts/{id}",
    tag = "posts",
    operation_id = "updatePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    request_body = PostBodyRequest,
    responses(
        (status = 200, description = "The edited post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not the author.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<PostBodyRequest>,
) -> Result<Json<Post>, ApiError> {
    let checked = check_body_in_background(request.body).await?;
    let mut tx = auth.db.begin().await?;
    let current = lock_post(&mut tx, &auth, &id, false, |post| {
        let is_author = post.author_id == auth.user.id;
        Ok(policy::edit_post(
            &post.facts(),
            &post.actor(&auth.user)?,
            is_author,
        )?)
    })
    .await?;
    let (body, extracted) = checked?;
    if body != current.body {
        sqlx::query(
            "insert into post_revisions (id, post_id, body, edited_by) values ($1, $2, $3, $4)",
        )
        .bind(Uuid::now_v7())
        .bind(current.id)
        .bind(&current.body)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("update posts set body = $2, edited_at = now() where id = $1")
            .bind(current.id)
            .bind(&body)
            .execute(&mut *tx)
            .await?;
        save_extracted(&mut tx, current.id, current.group_id, &extracted).await?;
    }
    let post = load(&mut *tx, current.id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .into_post(&auth.user)?;
    tx.commit().await?;
    Ok(Json(post))
}

/// Delete a post
///
/// Deletes a post for everyone. For its author while they can see the group (even after
/// leaving a closed group), and the group's admins and moderators; deleting someone else's post
/// is audited.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}",
    tag = "posts",
    operation_id = "deletePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 204, description = "Deleted."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let post = lock_post(&mut tx, &auth, &id, false, |post| {
        let is_author = post.author_id == auth.user.id;
        Ok(policy::delete_post(
            &post.facts(),
            &post.actor(&auth.user)?,
            is_author,
        )?)
    })
    .await?;
    let is_author = post.author_id == auth.user.id;
    sqlx::query("update posts set deleted_at = now(), deleted_by = $2 where id = $1")
        .bind(post.id)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
    // Its hashtags stay with it, for moderation, but no longer count.
    let tags: Vec<String> = sqlx::query_scalar("select tag from post_hashtags where post_id = $1")
        .bind(post.id)
        .fetch_all(&mut *tx)
        .await?;
    count_hashtags(&mut tx, post.group_id, &[], &tags).await?;
    if !is_author {
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::PostRemoved,
                target_type: "post",
                target_id: Some(post.id),
                details: json!({"groupId": post.group_id, "authorId": post.author_id}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Pin a post
///
/// Pins a post to the top of its group. For the group's admins and moderators; a group can
/// have at most 3 pinned posts (`pin_limit`). Pinning a pinned post changes nothing.
#[utoipa::path(
    post,
    path = "/v1/posts/{id}/pin",
    tag = "posts",
    operation_id = "pinPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The pinned post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`pin_limit`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn pin(auth: AuthSession, Path(id): Path<String>) -> Result<Json<Post>, ApiError> {
    set_pinned(auth, &id, true).await
}

/// Unpin a post
///
/// For the group's admins and moderators. Unpinning a post that isn't pinned changes nothing.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/pin",
    tag = "posts",
    operation_id = "unpinPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The unpinned post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unpin(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Post>, ApiError> {
    set_pinned(auth, &id, false).await
}

async fn set_pinned(auth: AuthSession, id: &str, pin: bool) -> Result<Json<Post>, ApiError> {
    let mut tx = auth.db.begin().await?;
    // Locking the group too makes pins in one group happen one at a time, for the limit. Only
    // those who may pin get that far: everyone else is answered before the lock.
    let post = lock_post(&mut tx, &auth, id, true, |post| {
        post.readable_by(&auth.user)?;
        Ok(policy::pin_post(&post.facts(), &post.actor(&auth.user)?)?)
    })
    .await?;
    if post.pinned_at.is_some() != pin {
        if pin {
            let pinned: i64 = sqlx::query_scalar(
                "select count(*) from posts \
                 where group_id = $1 and pinned_at is not null and deleted_at is null",
            )
            .bind(post.group_id)
            .fetch_one(&mut *tx)
            .await?;
            policy::pin_limit(pinned)?;
        }
        sqlx::query(
            "update posts set pinned_at = case when $2 then now() end, \
                    pinned_by = case when $2 then $3 end \
             where id = $1",
        )
        .bind(post.id)
        .bind(pin)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: if pin {
                    Action::PostPinned
                } else {
                    Action::PostUnpinned
                },
                target_type: "post",
                target_id: Some(post.id),
                details: json!({"groupId": post.group_id}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    let post = load(&mut *tx, post.id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .into_post(&auth.user)?;
    tx.commit().await?;
    Ok(Json(post))
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    fn message(result: Result<(String, Extracted), ApiError>) -> String {
        match result {
            Err(ApiError::Validation(errors)) => {
                assert_eq!(errors[0].field, "body");
                errors[0].message.clone()
            }
            other => panic!("expected validation_failed, got {other:?}"),
        }
    }

    #[test]
    fn bodies_are_trimmed_with_unix_line_endings() {
        let (body, _) = check_body("  Hello\r\nworld\t!\n\n").unwrap();

        assert_eq!(body, "Hello\nworld\t!");
    }

    #[test]
    fn bodies_hold_1_to_20000_characters() {
        assert_eq!(message(check_body(" \n\t ")), "Write something first.");
        assert!(check_body(&"é".repeat(MAX_BODY)).is_ok());
        assert_eq!(
            message(check_body(&"é".repeat(MAX_BODY + 1))),
            "Use at most 20,000 characters."
        );
    }

    #[test]
    fn bodies_with_nothing_visible_are_empty() {
        for body in [
            "\u{200B}\u{200C}\u{200D}",
            "\u{200E} \u{200F}\n\u{2066}\u{2069}",
            "\u{FEFF}\u{2060}\t\u{00AD}",
            // Hangul fillers.
            "\u{3164}",
            "\u{FFA0}",
            "\u{115F}\u{1160}",
            // The blank Braille pattern.
            "\u{2800}",
            // Tag characters.
            "\u{E0020}",
            "\u{E0062}\u{E0065}\u{E0061}\u{E0063}\u{E006F}\u{E006E}\u{E007F}",
            // The rest of Unicode's default ignorable code points.
            "\u{034F}\u{061C}",
            "\u{17B4}\u{17B5}",
            "\u{180B}\u{180E}\u{180F}",
            "\u{2065}\u{206A}\u{206F}",
            "\u{FFF0}\u{FFF8}",
            "\u{1BCA0}\u{1BCA3}",
            "\u{1D173}\u{1D17A}",
            "\u{E0000}\u{E0001}\u{E0100}\u{E01EF}\u{E0FFF}",
            // Combining marks with nothing to combine with.
            "\u{0301}",
            "\u{0301}\u{0302}\u{0303}",
            " \u{20DD}\n\u{093E}\u{0E31}",
        ] {
            assert_eq!(
                message(check_body(body)),
                "Write something first.",
                "{body:?}"
            );
        }
        for body in [
            "\u{200F}שלום",
            "e\u{0301}",
            "\u{0915}\u{093F}",
            "\u{2801}",
            "\u{2764}\u{FE0F}",
            "한",
            "\u{3164}a",
            "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
        ] {
            assert!(check_body(body).is_ok(), "{body:?}");
        }
    }

    #[test]
    fn bodies_allow_no_control_characters_but_tab_and_newline() {
        for c in [
            '\0', '\u{7}', '\r', '\u{1b}', '\u{1f}', '\u{7f}', '\u{85}', '\u{9f}',
        ] {
            let body = format!("a{c}b");
            assert_eq!(
                message(check_body(&body)),
                "Remove control characters.",
                "U+{:04X}",
                u32::from(c)
            );
        }
        // Right-to-left writers need bidi marks.
        assert!(check_body("שלום \u{200F}world\u{2067}x\u{2069}").is_ok());
    }

    #[test]
    fn bodies_mention_at_most_50_people_and_use_at_most_30_hashtags() {
        let mentions = |n: usize| -> String {
            (0..n)
                .map(|_| format!("@[A](user:{}) ", Uuid::now_v7()))
                .collect()
        };
        let hashtags = |n: usize| -> String { (0..n).map(|i| format!("#tag{i} ")).collect() };

        assert!(check_body(&mentions(50)).is_ok());
        assert_eq!(
            message(check_body(&mentions(51))),
            "Mention at most 50 people in one post."
        );
        assert!(check_body(&hashtags(30)).is_ok());
        assert_eq!(
            message(check_body(&hashtags(31))),
            "Use at most 30 hashtags in one post."
        );
        // Repeats count once.
        assert!(check_body(&"#same ".repeat(40)).is_ok());
    }

    #[test]
    fn lists_and_quotes_nest_at_most_19_levels_deep() {
        let quotes = |depth: usize| format!("{} deep", "> ".repeat(depth));

        assert!(check_body(&quotes(19)).is_ok());
        assert_eq!(
            message(check_body(&quotes(20))),
            "Lists and quotes can nest at most 19 levels deep."
        );
    }

    #[test]
    fn lines_indented_so_the_apps_could_show_them_as_code_are_refused() {
        // markdown-it would show line 2 as code and lose the link definition after it, while
        // CommonMark continues the paragraph.
        assert_eq!(
            message(check_body(
                ">> Hello\n    - there\n[r]: https://a.test \"x\""
            )),
            "Line 2 has extra spaces before a list or quote marker, so it can't be shown \
             reliably. Remove them."
        );
        assert_eq!(
            message(check_body("Intro\n\n> Quote\n>\n> > Hello\n      > x")),
            "Line 6 has extra spaces before a list or quote marker, so it can't be shown \
             reliably. Remove them."
        );
        // A list nested four columns in starts a list item: it isn't ambiguous.
        assert!(check_body("- a\n    - b").is_ok());
        assert!(check_body("> Quote\n\n    code").is_ok());
    }

    #[test]
    fn nesting_too_deep_is_reported_before_an_ambiguous_indent() {
        let body = format!("{}deep\n\n>> Hello\n    - there", "> ".repeat(20));
        let extracted = content::extract(&body);
        assert!(extracted.too_deep);
        assert!(extracted.ambiguous_indent_line.is_some());

        assert_eq!(
            message(check_body(&body)),
            "Lists and quotes can nest at most 19 levels deep."
        );
    }

    #[test]
    fn idempotency_keys_are_short_visible_ascii() {
        let with = |values: &[&str]| {
            let mut headers = HeaderMap::new();
            for value in values {
                headers.append(IDEMPOTENCY_KEY, HeaderValue::from_str(value).unwrap());
            }
            idempotency_key(&headers)
        };

        assert_eq!(with(&[]).unwrap(), None);
        assert_eq!(with(&["k-1!~"]).unwrap().as_deref(), Some("k-1!~"));
        assert!(with(&[&"k".repeat(64)]).is_ok());
        for bad in ["", "has space", &"k".repeat(65)] {
            assert!(with(&[bad]).is_err(), "{bad:?}");
        }
        assert!(with(&["a", "b"]).is_err(), "sent twice");
    }
}
