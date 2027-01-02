//! Deciding a case: dismissing its reports (no action), or removing the content for everyone.
//! Both record who decided, when, and an optional note, resolve every report in the case, and
//! are audited (`moderation.dismissed`, `moderation.removed`). A case already decided answers
//! `409 case_resolved`, so two moderators can't decide one twice. At most [`Limit::Moderate`]'s
//! 60 decisions a minute per moderator.
//!
//! Removing is a soft delete, the same as deleting (posts and comments leave every list; a chat
//! message stays in its place as a tombstone), marked as a moderator's. It locks the item as
//! deleting it does, then the case: the order reporting takes them in. Dismissing locks only the
//! case.
//!
//! Either decision tells the case's reporters, and a removal that removed something tells the
//! content's author ([`notifications::case_resolved`], Eltanin part 3), in its transaction.

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use super::queue::{self, CaseRow, ModerationCase};
use super::{CaseOutcome, CaseStatus, ContentKind};
use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::chat;
use crate::comments;
use crate::http::{ApiError, ApiJson, Problem};
use crate::notifications::{self, Decided};
use crate::policy::sql_comment_listed;
use crate::posts;
use crate::users::User;

/// A moderator's decision.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolveCaseRequest {
    /// Why, for the record: at most 500 characters after trimming, plain text (line breaks
    /// allowed; no control characters, nor bidirectional embeddings, overrides or isolates).
    /// Left out, `null` or blank: no note. Moderators see it on the case, and so does whoever
    /// reads the decision's audit entry: owners and admins, the content's author included when
    /// they are one. Reporters never see it.
    #[serde(default)]
    #[schema(example = "Advertising, not a post for the group.")]
    pub note: Option<String>,
}

impl ResolveCaseRequest {
    fn note(&self) -> Result<Option<String>, ApiError> {
        super::note(self.note.as_deref())
    }
}

/// What the audit entry records about a case: what its item was, where, who wrote it, how many
/// reports, whether it was already gone (removals only) and the note. IDs only, never content
/// or a group's name.
fn audit_details(row: &CaseRow, already_gone: Option<bool>, note: &Option<String>) -> Value {
    let mut details = Map::new();
    details.insert("contentKind".into(), json!(row.content_kind.as_str()));
    match row.content_kind {
        ContentKind::Post => {
            details.insert("postId".into(), json!(row.content_id));
            details.insert("groupId".into(), json!(row.group_id));
        }
        ContentKind::Comment => {
            details.insert("postId".into(), json!(row.post_id));
            details.insert("commentId".into(), json!(row.content_id));
            details.insert("groupId".into(), json!(row.group_id));
        }
        ContentKind::Message => {
            details.insert("messageId".into(), json!(row.content_id));
        }
    }
    details.insert("authorId".into(), json!(row.author_id));
    details.insert("reportCount".into(), json!(row.report_count));
    if let Some(gone) = already_gone {
        details.insert("alreadyGone".into(), json!(gone));
    }
    details.insert("note".into(), json!(note));
    Value::Object(details)
}

/// Marks case `case` decided.
async fn resolve(
    conn: &mut PgConnection,
    case: Uuid,
    by: Uuid,
    outcome: CaseOutcome,
    note: &Option<String>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update moderation_cases \
         set status = 'resolved', resolved_at = now(), resolved_by = $2, outcome = $3, note = $4 \
         where id = $1",
    )
    .bind(case)
    .bind(by)
    .bind(outcome.as_str())
    .bind(note)
    .execute(conn)
    .await
    .map(drop)
}

/// The case at path `id` for `auth`'s user to decide: locked, and still open.
async fn open_case(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: &str,
) -> Result<CaseRow, ApiError> {
    let row = queue::load_case(conn, id, &auth.user, true).await?;
    if row.status == CaseStatus::Resolved {
        return Err(ApiError::CaseResolved);
    }
    Ok(row)
}

/// `auth`'s user as they may decide `row` now: their organisation role read once the item and
/// the case are locked, and held until the decision commits, so that demoting or deactivating
/// them either waits for it or, if it came first, refuses it (`not_found`, as for anyone who
/// doesn't moderate the case). Their session's role is as it was when the request arrived.
async fn decider(
    conn: &mut PgConnection,
    row: &CaseRow,
    auth: &AuthSession,
) -> Result<User, ApiError> {
    let viewer = queue::viewer_now(conn, &auth.user, true).await?;
    row.moderated_by(&viewer)?;
    Ok(viewer)
}

/// What removing a case's item has to do.
enum Item {
    /// Already deleted (by its author, or with its post or thread) or gone: nothing to change.
    Gone,
    Post,
    Comment,
    Message {
        conversation: Uuid,
    },
}

/// Locks `row`'s item as deleting it does, saying what removing it has to do.
async fn lock_item(conn: &mut PgConnection, row: &CaseRow) -> Result<Item, ApiError> {
    match row.content_kind {
        ContentKind::Post => {
            let deleted: Option<bool> = sqlx::query_scalar(
                "select deleted_at is not null from posts where id = $1 for no key update",
            )
            .bind(row.content_id)
            .fetch_optional(&mut *conn)
            .await?;
            Ok(match deleted {
                Some(false) => Item::Post,
                _ => Item::Gone,
            })
        }
        ContentKind::Comment => {
            let (Some(group), Some(post)) = (row.group_id, row.post_id) else {
                return Ok(Item::Gone);
            };
            // As everything that changes a comment: its group and post shared, then the comment.
            sqlx::query("select 1 from groups where id = $1 for share")
                .bind(group)
                .execute(&mut *conn)
                .await?;
            sqlx::query("select 1 from posts where id = $1 for share")
                .bind(post)
                .execute(&mut *conn)
                .await?;
            sqlx::query("select 1 from comments where id = $1 for no key update")
                .bind(row.content_id)
                .execute(&mut *conn)
                .await?;
            // A reply under a tombstone is as live as any.
            let hidden: Option<bool> = sqlx::query_scalar(concat!(
                "select c.deleted_at is not null or not ",
                sql_comment_listed!("pc"),
                " or p.deleted_at is not null \
                 from comments c left join comments pc on pc.id = c.parent_id \
                 join posts p on p.id = c.post_id where c.id = $1"
            ))
            .bind(row.content_id)
            .fetch_optional(&mut *conn)
            .await?;
            Ok(match hidden {
                Some(false) => Item::Comment,
                _ => Item::Gone,
            })
        }
        ContentKind::Message => {
            let Some(message) = row.message_id else {
                return Ok(Item::Gone);
            };
            let found: Option<(Uuid, bool)> = sqlx::query_as(
                "select conversation_id, deleted_at is not null from chat_messages \
                 where id = $1 for no key update",
            )
            .bind(message)
            .fetch_optional(&mut *conn)
            .await?;
            Ok(match found {
                Some((conversation, false)) => Item::Message { conversation },
                _ => Item::Gone,
            })
        }
    }
}

/// Dismiss a case
///
/// Decides that a case's reports need no action: the content stays, and the case is resolved
/// with who decided, when and the note. Each reporter is told their report was reviewed
/// (`report_resolved`), naming nobody. For the case's moderators; audited (for a chat message,
/// the answer shows it, so it's audited as a look too). A case decided already is
/// `case_resolved`. Deciding shares one limit: 60 decisions a minute per moderator.
#[utoipa::path(
    post,
    path = "/v1/moderation/cases/{id}/dismiss",
    tag = "moderation",
    operation_id = "dismissModerationCase",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The case's ID.")),
    request_body = ResolveCaseRequest,
    responses(
        (status = 200, description = "Dismissed: the case as it is now.", body = ModerationCase),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such case the caller moderates.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`case_resolved`: already decided.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `note`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn dismiss(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<ResolveCaseRequest>,
) -> Result<Json<ModerationCase>, ApiError> {
    let note = request.note()?;
    state
        .rate_limiter()
        .check(&[(Limit::Moderate, rate_limit::user_key(auth.user.id))])?;
    let mut tx = auth.db.begin().await?;
    let row = open_case(&mut tx, &auth, &id).await?;
    let viewer = decider(&mut tx, &row, &auth).await?;
    resolve(&mut tx, row.id, auth.user.id, CaseOutcome::Dismissed, &note).await?;
    notifications::case_resolved(&mut tx, row.id, auth.user.id, Decided::Dismissed).await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::ModerationDismissed,
            target_id: Some(row.id),
            details: audit_details(&row, None, &note),
            ip: auth.meta.ip,
        },
    )
    .await?;
    let row = queue::load_case(&mut tx, &id, &viewer, false).await?;
    let case = queue::show(&mut tx, row, &auth, &viewer).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(case))
}

/// Remove reported content
///
/// Removes a case's post, comment or chat message for everyone and resolves the case. It's a
/// soft delete marked as a moderator's: a post leaves every feed, list, count and search (its
/// address answers `410 content_removed`) and a live announcement of it ends; a comment stays in
/// its thread as a tombstone ("Removed by a moderator", `removedByModerator`) with its replies,
/// and leaves counts and search; a chat message stays in its place as a tombstone. Realtime:
/// `post.deleted`, `comment.deleted` or `message.deleted`. Each reporter is told their report was
/// reviewed (`report_resolved`) and the author that a moderator removed it (`content_removed`),
/// naming nobody and without the note. Content already deleted or gone is left as it is, the case
/// still resolves as removed, and only the reporters are told, that it's no longer there
/// (`moderation.contentGone`). For the case's moderators; audited (for a chat message, the answer
/// shows it, so it's audited as a look too). A case decided already is `case_resolved`.
#[utoipa::path(
    post,
    path = "/v1/moderation/cases/{id}/remove",
    tag = "moderation",
    operation_id = "removeModerationCaseContent",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The case's ID.")),
    request_body = ResolveCaseRequest,
    responses(
        (status = 200, description = "Removed: the case as it is now.", body = ModerationCase),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such case the caller moderates.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`case_resolved`: already decided.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `note`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<ResolveCaseRequest>,
) -> Result<Json<ModerationCase>, ApiError> {
    let note = request.note()?;
    state
        .rate_limiter()
        .check(&[(Limit::Moderate, rate_limit::user_key(auth.user.id))])?;
    let mut tx = auth.db.begin().await?;
    // The item first, as reporting and deleting take it, then the case.
    let found = queue::load_case(&mut tx, &id, &auth.user, false).await?;
    if found.status == CaseStatus::Resolved {
        return Err(ApiError::CaseResolved);
    }
    let item = lock_item(&mut tx, &found).await?;
    let row = open_case(&mut tx, &auth, &id).await?;
    let viewer = decider(&mut tx, &row, &auth).await?;
    let by = auth.user.id;
    match item {
        Item::Gone => {}
        Item::Post => {
            let group = row
                .group_id
                .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("a post without a group")))?;
            let deletion = posts::Deletion {
                post: row.content_id,
                group,
                by,
                ip: auth.meta.ip,
                removed_by_moderator: true,
            };
            posts::delete_for_everyone(&mut tx, deletion).await?;
        }
        Item::Comment => {
            let (Some(post), Some(group)) = (row.post_id, row.group_id) else {
                return Err(ApiError::Internal(anyhow::anyhow!(
                    "a comment without a post"
                )));
            };
            let deletion = comments::Deletion {
                comment: row.content_id,
                post,
                group,
                by,
                removed_by_moderator: true,
            };
            comments::delete_for_everyone(&mut tx, deletion).await?;
        }
        Item::Message { conversation } => {
            chat::messages::remove_by_moderator(&mut tx, row.content_id, conversation, by).await?;
        }
    }
    let already_gone = matches!(item, Item::Gone);
    resolve(&mut tx, row.id, by, CaseOutcome::Removed, &note).await?;
    let decided = if already_gone {
        Decided::AlreadyGone
    } else {
        Decided::Removed
    };
    notifications::case_resolved(&mut tx, row.id, by, decided).await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(by),
            action: Action::ModerationRemoved,
            target_id: Some(row.id),
            details: audit_details(&row, Some(already_gone), &note),
            ip: auth.meta.ip,
        },
    )
    .await?;
    let row = queue::load_case(&mut tx, &id, &viewer, false).await?;
    let case = queue::show(&mut tx, row, &auth, &viewer).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(case))
}
