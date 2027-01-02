//! Signing in and out, the current session, and the signed-in devices list.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;
use uuid::Uuid;

use super::Secret;
use super::session::{self, AuthResponse, AuthSession, ClientKind, Credential, Session};
use crate::audit::{self, Action};
use crate::http::{ApiError, ApiJson, Db, Problem, RequestMeta};
use crate::users::{User, user_columns};
use crate::{AppState, password_resets};

/// Longest email accepted at sign-in (longer ones can't exist).
const MAX_EMAIL_LEN: usize = 254;

/// Sign in with an email address and password.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginRequest {
    #[schema(example = "ada@example.com")]
    pub email: String,
    #[schema(value_type = String, format = Password)]
    pub password: Secret,
    pub client: ClientKind,
}

/// The signed-in person and the session making the request.
#[derive(Debug, Serialize, ToSchema)]
pub struct SessionResponse {
    pub user: User,
    pub session: Session,
}

/// The signed-in devices of the caller.
#[derive(Debug, Serialize, ToSchema)]
pub struct SessionList {
    /// Most recently used first.
    pub items: Vec<Session>,
}

/// How many sessions were signed out.
#[derive(Debug, Serialize, ToSchema)]
pub struct RevokeOthersResponse {
    pub revoked: u64,
}

#[derive(sqlx::FromRow)]
struct LoginLookup {
    #[sqlx(flatten)]
    user: User,
    password_hash: String,
}

/// Sign in
///
/// Signs in with an email address and password. Web clients get the session cookie
/// (`__Host-beacon_session` over HTTPS, `beacon_session` otherwise), mobile clients a bearer
/// token. A wrong email and a wrong password get the same answer.
/// Failed attempts are limited: 10 a minute per IP address, and 50 in 15 minutes per email
/// from addresses that have failed on it, so others can't lock someone out.
#[utoipa::path(
    post,
    path = "/v1/auth/login",
    tag = "auth",
    operation_id = "login",
    request_body = LoginRequest,
    responses(
        (status = 200, description = "Signed in.", body = AuthResponse),
        (status = 401, description = "`invalid_credentials`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`setup_required`: nobody can sign in before setup.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn login(
    State(state): State<AppState>,
    Db(db): Db,
    meta: RequestMeta,
    ApiJson(request): ApiJson<LoginRequest>,
) -> Result<Response, ApiError> {
    let email = request.email.trim();
    let set_up: bool = sqlx::query_scalar("select setup_completed_at is not null from instance")
        .fetch_one(&db)
        .await?;
    if !set_up {
        return Err(ApiError::SetupRequired);
    }
    // Recorded now, so parallel guesses can't slip past together; forgiven if the sign-in
    // succeeds, so only failures count.
    let attempt = state.rate_limiter().check_login(email, meta.ip)?;
    // Sample people have no password, and `not u.is_sample` makes sure they never sign in.
    let found = if email.len() <= MAX_EMAIL_LEN {
        sqlx::query_as::<_, LoginLookup>(concat!(
            "select ",
            user_columns!(),
            ", p.password_hash from users u join password_credentials p on p.user_id = u.id \
             where u.email = $1::citext and u.status = 'active' and not u.is_sample"
        ))
        .bind(email)
        .fetch_optional(&db)
        .await?
    } else {
        None
    };
    let hash = found.as_ref().map(|found| found.password_hash.clone());
    let matches = state
        .passwords()
        .verify(request.password.into_inner(), hash)
        .await?;
    let (true, Some(found)) = (matches, found) else {
        return Err(ApiError::InvalidCredentials);
    };

    let mut tx = db.begin().await?;
    // The password may have changed (or been reset) while it was being verified: the session is
    // only made with the password that's current, held so no change can commit before it. A
    // change that was waiting then ends this session with the others.
    let current: Option<String> = sqlx::query_scalar(
        "select password_hash from password_credentials where user_id = $1 for share",
    )
    .bind(found.user.id)
    .fetch_optional(&mut *tx)
    .await?;
    if current.as_deref() != Some(found.password_hash.as_str()) {
        return Err(ApiError::InvalidCredentials);
    }
    state.rate_limiter().forgive(&attempt);
    let token = session::create(&mut tx, found.user.id, request.client, &meta).await?;
    tx.commit().await?;
    Ok(session::signed_in(
        StatusCode::OK,
        found.user,
        request.client,
        token,
        &meta,
    ))
}

/// Sign out
///
/// Ends the session making the request and removes the session cookie. Its realtime sockets
/// close with `4001`.
#[utoipa::path(
    post,
    path = "/v1/auth/logout",
    tag = "auth",
    operation_id = "logout",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 204, description = "Signed out."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a cookie request without `X-Beacon-Client: web`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn logout(
    State(state): State<AppState>,
    auth: AuthSession,
) -> Result<Response, ApiError> {
    sqlx::query("update sessions set revoked_at = now() where id = $1 and revoked_at is null")
        .bind(auth.session.id)
        .execute(&auth.db)
        .await?;
    state.realtime().close_sessions(&[auth.session.id]);
    Ok((StatusCode::NO_CONTENT, session::clear_cookies()).into_response())
}

/// Current session
///
/// Who is signed in, and the session making the request. Answers `401` when signed out.
#[utoipa::path(
    get,
    path = "/v1/auth/session",
    tag = "auth",
    operation_id = "getSession",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "Signed in.", body = SessionResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn current(auth: AuthSession) -> Json<SessionResponse> {
    Json(SessionResponse {
        user: auth.user,
        session: auth.session,
    })
}

/// Signed-in devices
///
/// The caller's active sessions, most recently used first. The session making the request has
/// `current: true`.
#[utoipa::path(
    get,
    path = "/v1/me/sessions",
    tag = "sessions",
    operation_id = "listMySessions",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The caller's sessions.", body = SessionList),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list_sessions(auth: AuthSession) -> Result<Json<SessionList>, ApiError> {
    let items = sqlx::query_as::<_, Session>(concat!(
        "select ",
        session::session_columns!(),
        " from sessions s where s.user_id = $2 and ",
        session::sql_session_live!("s"),
        " order by s.last_seen_at desc, s.id desc"
    ))
    .bind(auth.session.id)
    .bind(auth.user.id)
    .fetch_all(&auth.db)
    .await?;
    Ok(Json(SessionList { items }))
}

/// Sign out a device
///
/// Ends one of the caller's sessions. Ending the current one signs the caller out. Its realtime
/// sockets close with `4001`.
#[utoipa::path(
    delete,
    path = "/v1/me/sessions/{id}",
    tag = "sessions",
    operation_id = "revokeMySession",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The session's ID.")),
    responses(
        (status = 204, description = "Signed out."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such active session of the caller's.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn revoke_session(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let mut tx = auth.db.begin().await?;
    let revoked: Option<String> = sqlx::query_scalar(concat!(
        "update sessions s set revoked_at = now() where s.id = $1 and s.user_id = $2 and ",
        session::sql_session_live!("s"),
        " returning s.client"
    ))
    .bind(id)
    .bind(auth.user.id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(client) = revoked else {
        return Err(ApiError::NotFound);
    };
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::SessionRevoked,
            target_id: Some(id),
            details: json!({"client": client, "via": "revoke_one"}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    state.realtime().close_sessions(&[id]);

    if id == auth.session.id && auth.credential == Credential::Cookie {
        return Ok((StatusCode::NO_CONTENT, session::clear_cookies()).into_response());
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Sign out other devices
///
/// Ends every session of the caller's except the one making the request. Their realtime sockets
/// close with `4001`. Password reset links issued by or for the caller stop working too.
#[utoipa::path(
    post,
    path = "/v1/me/sessions/revoke-others",
    tag = "sessions",
    operation_id = "revokeMyOtherSessions",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The other sessions were ended.", body = RevokeOthersResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn revoke_other_sessions(
    State(state): State<AppState>,
    auth: AuthSession,
) -> Result<Json<RevokeOthersResponse>, ApiError> {
    let mut tx = auth.db.begin().await?;
    // The person first, as a password change and deactivation lock them (refused if one of those
    // ended this session meanwhile). Back in control: reset links issued by or for them end too.
    auth.lock_person(&mut tx).await?;
    password_resets::revoke_links_by_or_for(&mut tx, auth.user.id).await?;
    let revoked: Vec<(Uuid, String)> = sqlx::query_as(concat!(
        "update sessions s set revoked_at = now() where s.user_id = $1 and s.id <> $2 and ",
        session::sql_session_live!("s"),
        " returning s.id, s.client"
    ))
    .bind(auth.user.id)
    .bind(auth.session.id)
    .fetch_all(&mut *tx)
    .await?;
    for (id, client) in &revoked {
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::SessionRevoked,
                target_id: Some(*id),
                details: json!({"client": client, "via": "revoke_others"}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    tx.commit().await?;
    let ids: Vec<Uuid> = revoked.iter().map(|(id, _)| *id).collect();
    state.realtime().close_sessions(&ids);
    Ok(Json(RevokeOthersResponse {
        revoked: revoked.len() as u64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_hides_the_password() {
        let request: LoginRequest = serde_json::from_value(json!({
            "email": "ada@example.com", "password": "correct horse battery", "client": "web",
        }))
        .unwrap();

        let debug = format!("{request:?}");

        assert!(!debug.contains("correct horse"), "{debug}");
        assert!(debug.contains("ada@example.com"), "{debug}");
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let typo = serde_json::from_value::<LoginRequest>(json!({
            "email": "ada@example.com", "password": "x", "client": "web", "remember": true,
        }));

        assert!(typo.is_err());
    }
}
