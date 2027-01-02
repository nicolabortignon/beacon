//! Requests to join closed groups: asking (through `POST /groups/{id}/join`), cancelling, and
//! the admins' and moderators' answers.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::Serialize;
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{GroupRole, parse_id};
use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, Problem};
use crate::policy;
use crate::users::UserSummary;

/// A pending request to join a closed group.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct JoinRequest {
    pub id: Uuid,
    /// Who asked.
    pub user: UserSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(sqlx::FromRow)]
struct RequestRow {
    request_id: Uuid,
    created_at: OffsetDateTime,
    #[sqlx(flatten)]
    user: UserSummary,
}

impl From<RequestRow> for JoinRequest {
    fn from(row: RequestRow) -> Self {
        Self {
            id: row.request_id,
            user: row.user,
            created_at: row.created_at,
        }
    }
}

/// Selects [`RequestRow`]s for pending requests (`r`) by their people (`u`), followed by more of
/// the `where` clause, as a literal for `concat!`.
macro_rules! select_pending {
    () => {
        "select r.id as request_id, r.created_at, u.id, u.display_name, u.job_title, \
                u.department, u.photo_media_id \
         from group_join_requests r join users u on u.id = r.user_id \
         where r.status = 'pending' "
    };
}

async fn pending<'e>(
    db: impl PgExecutor<'e>,
    group: Uuid,
    user: Uuid,
) -> Result<Option<JoinRequest>, sqlx::Error> {
    let row = sqlx::query_as::<_, RequestRow>(concat!(
        select_pending!(),
        "and r.group_id = $1 and r.user_id = $2"
    ))
    .bind(group)
    .bind(user)
    .fetch_optional(db)
    .await?;
    Ok(row.map(JoinRequest::from))
}

/// Asks to join `group` for `user`, or returns their pending request if they've already asked.
pub(super) async fn ask(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
) -> Result<JoinRequest, ApiError> {
    let asked = sqlx::query(
        "insert into group_join_requests (id, group_id, user_id) values ($1, $2, $3) \
         on conflict (group_id, user_id) where status = 'pending' do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(group)
    .bind(user)
    .execute(&mut *conn)
    .await?
    .rows_affected()
        == 1;
    if asked {
        super::membership_changed(&mut *conn, group, user, None).await?;
    }
    Ok(pending(&mut *conn, group, user)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a pending request vanished"))?)
}

/// The ID of `user`'s pending request to join `group`, if any, locked until the transaction
/// ends, so a cancel at the same moment waits and then finds nothing to cancel.
pub(super) async fn lock_pending(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select id from group_join_requests \
         where group_id = $1 and user_id = $2 and status = 'pending' for update",
    )
    .bind(group)
    .bind(user)
    .fetch_optional(conn)
    .await
}

/// Cancel my request to join
///
/// Withdraws the caller's pending request to join a group.
#[utoipa::path(
    delete,
    path = "/v1/groups/{id}/join-request",
    tag = "groups",
    operation_id = "cancelJoinRequest",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 204, description = "Cancelled."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group, or no pending request.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn cancel(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let group = super::visible(&auth, &id).await?;
    policy::cancel_request(&group.facts(), &group.actor(auth.user.org_role)?)?;
    let mut tx = auth.db.begin().await?;
    let cancelled = sqlx::query(
        "update group_join_requests set status = 'cancelled', decided_at = now(), \
                decided_by = $2 \
         where group_id = $1 and user_id = $2 and status = 'pending'",
    )
    .bind(group.id)
    .bind(auth.user.id)
    .execute(&mut *tx)
    .await?;
    if cancelled.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    // Only a request that was pending counts; refused, the cancellation rolls back.
    super::limit_membership(&state, &auth)?;
    super::membership_changed(&mut tx, group.id, auth.user.id, None).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}

/// Pending join requests.
#[derive(Debug, Serialize, ToSchema)]
pub struct JoinRequestList {
    /// Oldest first.
    pub items: Vec<JoinRequest>,
}

/// Join requests
///
/// A group's pending join requests from active people, oldest first. For the group's admins
/// and moderators.
#[utoipa::path(
    get,
    path = "/v1/groups/{id}/join-requests",
    tag = "groups",
    operation_id = "listJoinRequests",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The group's ID.")),
    responses(
        (status = 200, description = "Pending requests.", body = JoinRequestList),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a group admin or moderator.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<JoinRequestList>, ApiError> {
    let group = super::visible(&auth, &id).await?;
    policy::manage_members(&group.facts(), &group.actor(auth.user.org_role)?)?;
    let rows = sqlx::query_as::<_, RequestRow>(concat!(
        select_pending!(),
        "and r.group_id = $1 and u.status = 'active' order by r.created_at, r.id"
    ))
    .bind(group.id)
    .fetch_all(&auth.db)
    .await?;
    Ok(Json(JoinRequestList {
        items: rows.into_iter().map(JoinRequest::from).collect(),
    }))
}

/// Approve a join request
///
/// Lets the person in as a member. For the group's admins and moderators; only requests from
/// active people can be approved. Audited.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/join-requests/{requestId}/approve",
    tag = "groups",
    operation_id = "approveJoinRequest",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The group's ID."),
        ("requestId" = Uuid, Path, description = "The request's ID."),
    ),
    responses(
        (status = 204, description = "Approved: they're a member."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a group admin or moderator.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group or pending request.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the person who asked is no longer active.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn approve(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, request_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    decide(&state, auth, &id, &request_id, true).await
}

/// Decline a join request
///
/// Turns the request down. For the group's admins and moderators. Audited.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/join-requests/{requestId}/decline",
    tag = "groups",
    operation_id = "declineJoinRequest",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The group's ID."),
        ("requestId" = Uuid, Path, description = "The request's ID."),
    ),
    responses(
        (status = 204, description = "Declined."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not a group admin or moderator.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such group or pending request.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn decline(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, request_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    decide(&state, auth, &id, &request_id, false).await
}

async fn decide(
    state: &AppState,
    auth: AuthSession,
    id: &str,
    request_id: &str,
    approve: bool,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let (group, facts, actor) = super::lock_visible(&mut tx, &auth, id).await?;
    policy::manage_members(&facts, &actor)?;
    let request_id = parse_id(request_id)?;
    // Locked, so a cancel at the same moment waits and then finds nothing to cancel.
    let (user, active): (Uuid, bool) = sqlx::query_as(
        "select r.user_id, u.status = 'active' \
         from group_join_requests r join users u on u.id = r.user_id \
         where r.id = $1 and r.group_id = $2 and r.status = 'pending' for update of r",
    )
    .bind(request_id)
    .bind(group.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if approve && !active {
        // As when adding them directly: only active people become members.
        return Err(ApiError::invalid(
            "requestId",
            "The person who asked is no longer active.",
        ));
    }
    super::limit_membership(state, &auth)?;
    if approve {
        // Adding them closes the request as approved.
        super::add_member(&mut tx, group.id, user, GroupRole::Member, auth.user.id).await?;
    } else {
        sqlx::query(
            "update group_join_requests set status = 'declined', decided_at = now(), \
                    decided_by = $2 \
             where id = $1",
        )
        .bind(request_id)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        super::membership_changed(&mut tx, group.id, user, None).await?;
    }
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: if approve {
                Action::GroupRequestApproved
            } else {
                Action::GroupRequestDeclined
            },
            target_id: Some(group.id),
            details: json!({"requestId": request_id, "userId": user}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}
