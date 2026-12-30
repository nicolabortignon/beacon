//! Signing in and out, the current session, and the signed-in devices list.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;
use uuid::Uuid;

use super::Secret;
use super::rate_limit::{self, Limit};
use super::session::{self, AuthResponse, AuthSession, ClientKind, Credential, Session};
use crate::AppState;
use crate::audit::{self, Action};
use crate::http::{ApiError, ApiJson, Db, Problem, RequestMeta};
use crate::users::{User, user_columns};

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
/// Signs in with an email address and password. Web clients get the `beacon_session` cookie,
/// mobile clients a bearer token. A wrong email and a wrong password get the same answer.
/// Failed attempts are limited: 10 a minute per IP address, 10 a minute per email from one IP
/// address, and 50 every 15 minutes per email.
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
    let attempts = login_attempts(email, &meta);
    state.rate_limiter().check(&attempts)?;
    let found = if email.len() <= MAX_EMAIL_LEN {
        sqlx::query_as::<_, LoginLookup>(concat!(
            "select ",
            user_columns!(),
            ", p.password_hash from users u join password_credentials p on p.user_id = u.id \
             where u.email = $1::citext and u.status = 'active'"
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
    state.rate_limiter().forgive(&attempts);

    let mut conn = db.acquire().await?;
    let token = session::create(&mut conn, found.user.id, request.client, &meta).await?;
    Ok(session::signed_in(
        StatusCode::OK,
        found.user,
        request.client,
        token,
        &meta,
    ))
}

/// What a sign-in attempt counts against: the email from this IP address (strict), the IP
/// address, and the email from anywhere (loose, so others can't lock someone out easily).
fn login_attempts(email: &str, meta: &RequestMeta) -> Vec<(Limit, String)> {
    let email = format!("email:{}", email.to_lowercase());
    let mut attempts = Vec::with_capacity(3);
    if let Some(ip) = meta.ip.map(rate_limit::ip_key) {
        attempts.push((Limit::LoginPerAccountIp, format!("{email}|{ip}")));
        attempts.push((Limit::LoginPerIp, ip));
    }
    attempts.push((Limit::LoginPerAccount, email));
    attempts
}

/// Sign out
///
/// Ends the session making the request and removes the session cookie.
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
pub(crate) async fn logout(auth: AuthSession) -> Result<Response, ApiError> {
    sqlx::query("update sessions set revoked_at = now() where id = $1 and revoked_at is null")
        .bind(auth.session.id)
        .execute(&auth.db)
        .await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, session::clear_cookie_header())],
    )
        .into_response())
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
        " from sessions s where s.user_id = $2 and s.revoked_at is null and s.expires_at > now() \
         order by s.last_seen_at desc, s.id desc"
    ))
    .bind(auth.session.id)
    .bind(auth.user.id)
    .fetch_all(&auth.db)
    .await?;
    Ok(Json(SessionList { items }))
}

/// Sign out a device
///
/// Ends one of the caller's sessions. Ending the current one signs the caller out.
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
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let mut tx = auth.db.begin().await?;
    let revoked: Option<String> = sqlx::query_scalar(
        "update sessions set revoked_at = now() \
         where id = $1 and user_id = $2 and revoked_at is null and expires_at > now() \
         returning client",
    )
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
            target_type: "session",
            target_id: Some(id),
            details: json!({"client": client, "via": "revoke_one"}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;

    if id == auth.session.id && auth.credential == Credential::Cookie {
        let clear = [(header::SET_COOKIE, session::clear_cookie_header())];
        return Ok((StatusCode::NO_CONTENT, clear).into_response());
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Sign out other devices
///
/// Ends every session of the caller's except the one making the request.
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
    auth: AuthSession,
) -> Result<Json<RevokeOthersResponse>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let revoked: Vec<(Uuid, String)> = sqlx::query_as(
        "update sessions set revoked_at = now() \
         where user_id = $1 and id <> $2 and revoked_at is null and expires_at > now() \
         returning id, client",
    )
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
                target_type: "session",
                target_id: Some(*id),
                details: json!({"client": client, "via": "revoke_others"}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    tx.commit().await?;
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
