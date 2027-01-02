//! Reporting a post, a comment or a chat message: anyone who can see it and didn't write it, with
//! a reason and an optional note, at most [`Limit::Report`]'s 20 new reports an hour.
//!
//! Each report joins the item's open case, or opens one, and refers to a snapshot of the item as
//! it was (see [`super::snapshot`]). While someone's report is open, reporting the item again
//! answers with that report. The item is held shared while it's reported, so it can't be edited
//! or deleted mid-report and the snapshot matches what the reporter saw. The case is then joined
//! `for no key update`: reporters of one item queue on it (each moves its `last_reported_at`, so
//! holding it shared and then updating it would deadlock two of them), and a decision can't slip
//! in between finding the case and adding to it. The order is always the item, then the case, as
//! removing and dismissing take them.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use super::snapshot::{self, Content, ReportedAttachment};
use super::{CaseStatus, ContentKind, ReportReason};
use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::chat::{self, ConversationKind};
use crate::groups::{GroupPosting, GroupPrivacy, GroupRole};
use crate::http::{ApiError, ApiJson, Problem};
use crate::media::attach;
use crate::policy::{self, Actor, GroupFacts, sql_comment_listed};
use crate::users::User;

/// Report something to its moderators.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateReportRequest {
    pub reason: ReportReason,
    /// What moderators should know: at most 500 characters after trimming, plain text (line
    /// breaks allowed; no control characters, nor bidirectional embeddings, overrides or
    /// isolates). Left out, `null` or blank: no note. Only moderators see it.
    #[serde(default)]
    #[schema(example = "It links to a site asking for passwords.")]
    pub note: Option<String>,
}

/// One person's report, as they see it: nothing about the case or anyone else's reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub id: Uuid,
    pub content_kind: ContentKind,
    pub reason: ReportReason,
    #[schema(required = true)]
    pub note: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// `open` until a moderator decides.
    pub status: CaseStatus,
}

/// What's being reported, found and held.
struct Item {
    kind: ContentKind,
    content_id: Uuid,
    /// A post: itself; a comment: its post.
    post_id: Option<Uuid>,
    comment_id: Option<Uuid>,
    message_id: Option<Uuid>,
    group_id: Option<Uuid>,
    conversation_kind: Option<ConversationKind>,
    author_id: Uuid,
    content: Content,
}

/// What the rules need to know about a post, or a comment's post, for the caller.
#[derive(sqlx::FromRow)]
struct InGroup {
    group_id: Uuid,
    #[sqlx(try_from = "String")]
    privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    posting: GroupPosting,
    is_company: bool,
    archived: bool,
    /// The group is deleted (named apart from the post's own `deleted`).
    group_deleted: bool,
    viewer_role: Option<String>,
}

impl InGroup {
    fn facts(&self) -> GroupFacts {
        GroupFacts {
            privacy: self.privacy,
            posting: self.posting,
            is_company: self.is_company,
            archived: self.archived,
            deleted: self.group_deleted,
        }
    }

    fn actor(&self, viewer: &User) -> Result<Actor, ApiError> {
        Ok(Actor {
            org_role: viewer.org_role,
            group_role: GroupRole::parse(self.viewer_role.clone())?,
        })
    }
}

/// The group columns of [`InGroup`], for a query where `g` is the group and `vm` the caller's
/// membership of it (left-joined on `$1`). A literal for `concat!`.
macro_rules! in_group_columns {
    () => {
        "g.id as group_id, g.privacy, g.posting, g.is_company, \
         g.archived_at is not null as archived, g.deleted_at is not null as group_deleted, \
         vm.role as viewer_role"
    };
}

#[derive(sqlx::FromRow)]
struct PostRow {
    id: Uuid,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    author_id: Uuid,
    deleted: bool,
    #[sqlx(flatten)]
    group: InGroup,
}

async fn load_post(
    conn: &mut PgConnection,
    id: Uuid,
    viewer: Uuid,
) -> Result<Option<PostRow>, sqlx::Error> {
    sqlx::query_as(concat!(
        "select p.id, p.body, p.created_at, p.edited_at, p.author_id, \
                p.deleted_at is not null as deleted, ",
        in_group_columns!(),
        " from posts p join groups g on g.id = p.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where p.id = $2"
    ))
    .bind(viewer)
    .bind(id)
    .fetch_optional(conn)
    .await
}

#[derive(sqlx::FromRow)]
struct CommentRow {
    id: Uuid,
    post_id: Uuid,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    author_id: Uuid,
    /// The comment or its post is deleted, or its thread (its top-level comment deleted, not
    /// removed by a moderator, which leaves its replies).
    hidden: bool,
    #[sqlx(flatten)]
    group: InGroup,
}

async fn load_comment(
    conn: &mut PgConnection,
    id: Uuid,
    viewer: Uuid,
) -> Result<Option<CommentRow>, sqlx::Error> {
    sqlx::query_as(concat!(
        "select c.id, c.post_id, c.body, c.created_at, c.edited_at, c.author_id, \
                (c.deleted_at is not null or not ",
        sql_comment_listed!("pc"),
        " or p.deleted_at is not null) as hidden, ",
        in_group_columns!(),
        " from comments c left join comments pc on pc.id = c.parent_id \
         join posts p on p.id = c.post_id join groups g on g.id = p.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where c.id = $2"
    ))
    .bind(viewer)
    .bind(id)
    .fetch_optional(conn)
    .await
}

fn parse_id(id: &str) -> Result<Uuid, ApiError> {
    id.parse().map_err(|_| ApiError::NotFound)
}

/// Holds a post's group and the post shared, as everything that adds to a post does.
async fn share_post(conn: &mut PgConnection, group: Uuid, post: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("select 1 from groups where id = $1 for share")
        .bind(group)
        .execute(&mut *conn)
        .await?;
    sqlx::query("select 1 from posts where id = $1 for share")
        .bind(post)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The post at path `id`, if `viewer` may report it, held shared.
async fn post_item(conn: &mut PgConnection, id: &str, viewer: &User) -> Result<Item, ApiError> {
    let id = parse_id(id)?;
    let check = |post: &PostRow| -> Result<(), ApiError> {
        if post.deleted {
            return Err(ApiError::NotFound);
        }
        let facts = post.group.facts();
        let actor = post.group.actor(viewer)?;
        Ok(policy::report_post(
            &facts,
            &actor,
            post.author_id == viewer.id,
        )?)
    };
    let post = load_post(&mut *conn, id, viewer.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    check(&post)?;
    share_post(&mut *conn, post.group.group_id, post.id).await?;
    // A statement of its own, so it sees whatever changed while waiting for the locks.
    let post = load_post(&mut *conn, id, viewer.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    check(&post)?;
    let attachments = attach::of_posts(&mut *conn, &[post.id])
        .await?
        .remove(&post.id)
        .unwrap_or_default()
        .into_iter()
        .map(ReportedAttachment::from)
        .collect();
    let options: Vec<String> =
        sqlx::query_scalar("select text from poll_options where post_id = $1 order by position")
            .bind(post.id)
            .fetch_all(&mut *conn)
            .await?;
    Ok(Item {
        kind: ContentKind::Post,
        content_id: post.id,
        post_id: Some(post.id),
        comment_id: None,
        message_id: None,
        group_id: Some(post.group.group_id),
        conversation_kind: None,
        author_id: post.author_id,
        content: Content {
            body: post.body,
            attachments,
            poll_options: (!options.is_empty()).then_some(options),
            created_at: post.created_at,
            edited_at: post.edited_at,
        },
    })
}

/// The comment at path `id`, if `viewer` may report it, held shared with its post and group.
async fn comment_item(conn: &mut PgConnection, id: &str, viewer: &User) -> Result<Item, ApiError> {
    let id = parse_id(id)?;
    let check = |comment: &CommentRow| -> Result<(), ApiError> {
        if comment.hidden {
            return Err(ApiError::NotFound);
        }
        let facts = comment.group.facts();
        let actor = comment.group.actor(viewer)?;
        Ok(policy::report_comment(
            &facts,
            &actor,
            comment.author_id == viewer.id,
        )?)
    };
    let comment = load_comment(&mut *conn, id, viewer.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    check(&comment)?;
    share_post(&mut *conn, comment.group.group_id, comment.post_id).await?;
    sqlx::query("select 1 from comments where id = $1 for share")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    let comment = load_comment(&mut *conn, id, viewer.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    check(&comment)?;
    Ok(Item {
        kind: ContentKind::Comment,
        content_id: comment.id,
        post_id: Some(comment.post_id),
        comment_id: Some(comment.id),
        message_id: None,
        group_id: Some(comment.group.group_id),
        conversation_kind: None,
        author_id: comment.author_id,
        content: Content {
            body: comment.body,
            attachments: Vec::new(),
            poll_options: None,
            created_at: comment.created_at,
            edited_at: comment.edited_at,
        },
    })
}

#[derive(sqlx::FromRow)]
struct MessageRow {
    id: Uuid,
    seq: i64,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    author_id: Uuid,
    deleted: bool,
}

/// The message at path `message` of conversation `conversation`, if `viewer` may report it (a
/// member whose history includes it), held shared.
async fn message_item(
    conn: &mut PgConnection,
    conversation: &str,
    message: &str,
    viewer: &User,
) -> Result<Item, ApiError> {
    let member = chat::membership(&mut *conn, conversation, viewer.id).await?;
    let id = parse_id(message)?;
    let message = sqlx::query_as::<_, MessageRow>(
        "select id, seq, body, created_at, edited_at, author_id, \
                deleted_at is not null as deleted \
         from chat_messages where id = $1 and conversation_id = $2 for share",
    )
    .bind(id)
    .bind(member.conversation)
    .fetch_optional(&mut *conn)
    .await?
    .filter(|message| !message.deleted)
    .ok_or(ApiError::NotFound)?;
    policy::report_message(
        Some(member.role),
        policy::see_message(member.history_from, message.seq),
        message.author_id == viewer.id,
    )?;
    // What its attachments are, never the files (a message's attachments never change).
    let attachments = attach::of_messages(&mut *conn, &[message.id])
        .await?
        .remove(&message.id)
        .unwrap_or_default()
        .into_iter()
        .map(ReportedAttachment::from)
        .collect();
    Ok(Item {
        kind: ContentKind::Message,
        content_id: message.id,
        post_id: None,
        comment_id: None,
        message_id: Some(message.id),
        group_id: None,
        conversation_kind: Some(member.kind),
        author_id: message.author_id,
        content: Content {
            body: message.body,
            attachments,
            poll_options: None,
            created_at: message.created_at,
            // A report after its author edits it takes a new snapshot.
            edited_at: message.edited_at,
        },
    })
}

#[derive(sqlx::FromRow)]
struct ReportRow {
    id: Uuid,
    #[sqlx(try_from = "String")]
    content_kind: ContentKind,
    #[sqlx(try_from = "String")]
    reason: ReportReason,
    note: Option<String>,
    created_at: OffsetDateTime,
    #[sqlx(try_from = "String")]
    status: CaseStatus,
}

impl From<ReportRow> for Report {
    fn from(row: ReportRow) -> Self {
        Self {
            id: row.id,
            content_kind: row.content_kind,
            reason: row.reason,
            note: row.note,
            created_at: row.created_at,
            status: row.status,
        }
    }
}

/// `reporter`'s report in the open case about `content`, if they have one.
async fn open_report(
    conn: &mut PgConnection,
    content: Uuid,
    reporter: Uuid,
) -> Result<Option<Report>, sqlx::Error> {
    let row: Option<ReportRow> = sqlx::query_as(
        "select r.id, c.content_kind, r.reason, r.note, r.created_at, c.status \
         from content_reports r join moderation_cases c on c.id = r.case_id \
         where c.content_id = $1 and c.status = 'open' and r.reporter_id = $2",
    )
    .bind(content)
    .bind(reporter)
    .fetch_optional(conn)
    .await?;
    Ok(row.map(Report::from))
}

/// The open case about `item`, held `for no key update` until the transaction ends, opening one
/// if there's none. A case being decided, or joined by another reporter, meanwhile is waited for:
/// once it's resolved, the next round opens a new one.
async fn open_case(conn: &mut PgConnection, item: &Item) -> Result<Uuid, ApiError> {
    // Two rounds are enough: a case found resolved (or inserted by someone else) is seen as it is
    // after waiting, and the next round finds or opens the one to use. A third means something
    // keeps changing under us.
    for _ in 0..3 {
        let open: Option<Uuid> = sqlx::query_scalar(
            "select id from moderation_cases where content_id = $1 and status = 'open' \
             for no key update",
        )
        .bind(item.content_id)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(case) = open {
            return Ok(case);
        }
        let opened: Option<Uuid> = sqlx::query_scalar(
            "insert into moderation_cases (content_kind, content_id, post_id, comment_id, \
                 message_id, group_id, conversation_kind, author_id) \
             values ($1, $2, $3, $4, $5, $6, $7, $8) \
             on conflict (content_id) where status = 'open' do nothing returning id",
        )
        .bind(item.kind.as_str())
        .bind(item.content_id)
        .bind(item.post_id)
        .bind(item.comment_id)
        .bind(item.message_id)
        .bind(item.group_id)
        .bind(item.conversation_kind.map(ConversationKind::as_str))
        .bind(item.author_id)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(case) = opened {
            return Ok(case);
        }
    }
    Err(ApiError::Internal(anyhow::anyhow!(
        "no open case for {} after three rounds",
        item.content_id
    )))
}

/// What a report is about, from its path.
enum Target<'a> {
    Post(&'a str),
    Comment(&'a str),
    /// A conversation and one of its messages.
    Message(&'a str, &'a str),
}

impl Target<'_> {
    /// The item, if `viewer` may report it, held shared until the transaction ends.
    async fn find(&self, conn: &mut PgConnection, viewer: &User) -> Result<Item, ApiError> {
        match *self {
            Self::Post(id) => post_item(conn, id, viewer).await,
            Self::Comment(id) => comment_item(conn, id, viewer).await,
            Self::Message(conversation, message) => {
                message_item(conn, conversation, message, viewer).await
            }
        }
    }
}

/// Files `request` about `target`, as `auth`'s user: `201` with the new report, or `200` with
/// their open one.
async fn file(
    state: &AppState,
    auth: &AuthSession,
    target: Target<'_>,
    request: CreateReportRequest,
) -> Result<Response, ApiError> {
    let note = super::note(request.note.as_deref())?;
    let mut tx = auth.db.begin().await?;
    let item = target.find(&mut tx, &auth.user).await?;
    if let Some(report) = open_report(&mut tx, item.content_id, auth.user.id).await? {
        return Ok((StatusCode::OK, Json(report)).into_response());
    }
    let attempt = [(Limit::Report, rate_limit::user_key(auth.user.id))];
    state.rate_limiter().check(&attempt)?;
    let case = open_case(&mut tx, &item).await?;
    let snapshot = snapshot::for_report(&mut tx, case, &item.content).await?;
    let created: Option<ReportRow> = sqlx::query_as(
        "with report as ( \
             insert into content_reports (case_id, reporter_id, reason, note, snapshot_id) \
             values ($1, $2, $3, $4, $5) \
             on conflict (case_id, reporter_id) do nothing \
             returning id, reason, note, created_at) \
         select report.id, $6::text as content_kind, report.reason, report.note, \
                report.created_at, 'open' as status \
         from report",
    )
    .bind(case)
    .bind(auth.user.id)
    .bind(request.reason.as_str())
    .bind(&note)
    .bind(snapshot)
    .bind(item.kind.as_str())
    .fetch_optional(&mut *tx)
    .await?;
    let Some(created) = created else {
        // The same person reported it at the same moment: theirs is the report.
        state.rate_limiter().forgive(&attempt);
        tx.rollback().await?;
        let report = open_report(
            &mut *auth.db.acquire().await?,
            item.content_id,
            auth.user.id,
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        return Ok((StatusCode::OK, Json(report)).into_response());
    };
    sqlx::query("update moderation_cases set last_reported_at = now() where id = $1")
        .bind(case)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Report::from(created))).into_response())
}

/// Report a post
///
/// Reports a post to its moderators: the organisation's owners and admins, and the group's admins
/// and moderators. For anyone who can read it but didn't write it. What it says now is kept
/// with the report, whatever happens to it next. Reporting it again while the report is open
/// answers `200` with that report, unchanged. At most 20 new reports an hour per person.
#[utoipa::path(
    post,
    path = "/v1/posts/{id}/report",
    tag = "posts",
    operation_id = "reportPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    request_body = CreateReportRequest,
    responses(
        (status = 201, description = "Reported.", body = Report),
        (status = 200, description = "Already reported by the caller, and still open: that report.", body = Report),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller wrote it.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `reason` or `note`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn report_post(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<CreateReportRequest>,
) -> Result<Response, ApiError> {
    file(&state, &auth, Target::Post(&id), request).await
}

/// Report a comment
///
/// Reports a comment or reply to its moderators, as posts are reported: for anyone who can read
/// it but didn't write it, while it and its thread show.
#[utoipa::path(
    post,
    path = "/v1/comments/{id}/report",
    tag = "comments",
    operation_id = "reportComment",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The comment's ID.")),
    request_body = CreateReportRequest,
    responses(
        (status = 201, description = "Reported.", body = Report),
        (status = 200, description = "Already reported by the caller, and still open: that report.", body = Report),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller wrote it.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such comment the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `reason` or `note`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn report_comment(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<CreateReportRequest>,
) -> Result<Response, ApiError> {
    file(&state, &auth, Target::Comment(&id), request).await
}

/// Report a chat message
///
/// Reports one message to the organisation's owners and admins, who then see that message (its
/// author, the conversation's kind and when it was sent) and nothing else of the conversation.
/// For members whose history includes it, but not its author.
#[utoipa::path(
    post,
    path = "/v1/conversations/{id}/messages/{messageId}/report",
    tag = "chat",
    operation_id = "reportMessage",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("messageId" = Uuid, Path, description = "The message's ID."),
    ),
    request_body = CreateReportRequest,
    responses(
        (status = 201, description = "Reported.", body = Report),
        (status = 200, description = "Already reported by the caller, and still open: that report.", body = Report),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller wrote it.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or no such message in their history.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `reason` or `note`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn report_message(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, message_id)): Path<(String, String)>,
    ApiJson(request): ApiJson<CreateReportRequest>,
) -> Result<Response, ApiError> {
    file(&state, &auth, Target::Message(&id, &message_id), request).await
}
