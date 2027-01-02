//! Changing your own password (Hadar, F1 of the security baseline): `POST /me/password`.
//!
//! The current password is verified on every attempt, whatever else is wrong with the request, so
//! each attempt is a guess at it: failures are limited per session, per person and per address,
//! as sign-ins are per address and per account. A change ends every other session of the person's (closing their sockets), ends any reset
//! link issued by or for them, and gives the session making it a new token: the same session row, so its
//! lifetime cap still counts from the original sign-in.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use super::Secret;
use super::password;
use super::session::{self, AuthSession, ClientKind};
use super::token::Token;
use crate::audit::{self, Action};
use crate::http::{ApiError, ApiJson, FieldError, Problem};
use crate::{AppState, password_resets};

const WRONG_CURRENT: &str = "Your current password is incorrect.";
const SAME_AS_CURRENT: &str = "Choose a new password, not your current one.";

/// Change your password.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangePasswordRequest {
    #[schema(value_type = String, format = Password)]
    pub current_password: Secret,
    /// At least 12 characters; not your name, your email address or your organisation's name;
    /// not a common password; not your current password.
    #[schema(value_type = String, format = Password)]
    pub new_password: Secret,
}

/// The password was changed.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChangePasswordResponse {
    /// How many other sessions (devices) were signed out.
    pub sessions_ended: u64,
    /// The session's new bearer token, for mobile clients only: the old one no longer works. Web
    /// clients get a new session cookie instead.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub token: Option<String>,
}

/// Change your password
///
/// Sets a new password, given the current one. Every other session of yours ends (their realtime
/// sockets close with `4001`, and they're answered `401 password_changed`), and so does any
/// password reset link issued by or for you. This session goes on with a new token: web clients get a
/// new session cookie, mobile clients the new token in the answer.
///
/// The current password is checked on every attempt: a wrong one is `422 validation_failed` on
/// `currentPassword`, listed with anything wrong with the new one. Failed attempts (a wrong
/// current password) are limited to 10 in 15 minutes per session, 50 per person for sessions that
/// have failed, and 10 a minute per address.
#[utoipa::path(
    post,
    path = "/v1/me/password",
    tag = "auth",
    operation_id = "changeMyPassword",
    security(("session" = []), ("bearer" = [])),
    request_body = ChangePasswordRequest,
    responses(
        (status = 200, description = "Changed.", body = ChangePasswordResponse),
        (status = 401, description = "`unauthorized` or `password_changed`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a cookie request without `X-Beacon-Client: web`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` (the current password is wrong, or the request is malformed) or `weak_password` (only the new password is refused).", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn change(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<ChangePasswordRequest>,
) -> Result<Response, ApiError> {
    // Recorded now, so parallel guesses can't slip past together; forgiven if the change succeeds,
    // or if the current password was right and only the new one is refused.
    let attempt =
        state
            .rate_limiter()
            .check_password_change(auth.session.id, auth.user.id, auth.meta.ip)?;

    let current_hash: Option<String> =
        sqlx::query_scalar("select password_hash from password_credentials where user_id = $1")
            .bind(auth.user.id)
            .fetch_optional(&auth.db)
            .await?;
    let org_name: Option<String> = sqlx::query_scalar("select name from instance")
        .fetch_one(&auth.db)
        .await?;
    // Always verified, even when the new password is refused: every attempt costs the same, and
    // every attempt counts as a guess.
    let current_ok = state
        .passwords()
        .verify(
            request.current_password.expose().to_owned(),
            current_hash.clone(),
        )
        .await?;
    let new_error = password::check_rules(
        request.new_password.expose(),
        &auth.user.email,
        &[
            &auth.user.display_name,
            org_name.as_deref().unwrap_or_default(),
        ],
    )
    .err()
    .or(
        (current_ok && request.new_password.expose() == request.current_password.expose())
            .then_some(SAME_AS_CURRENT),
    )
    .map(|message| FieldError::new("newPassword", message));
    let (true, Some(current_hash)) = (current_ok, current_hash) else {
        let mut errors = vec![FieldError::new("currentPassword", WRONG_CURRENT)];
        errors.extend(new_error);
        return Err(ApiError::Validation(errors));
    };
    if let Some(problem) = ApiError::form(Vec::new(), new_error) {
        // The current password was right: not a guess.
        state.rate_limiter().forgive(&attempt);
        return Err(problem);
    }
    let new_hash = state
        .passwords()
        .hash(request.new_password.into_inner())
        .await?;

    let mut tx = auth.db.begin().await?;
    // The person first, as deactivating them, signing out their other devices and using a reset
    // link do: whichever of those commits first, the others see, so a change that waited for a
    // deactivation (or for this session to be signed out) is refused rather than committed
    // after it. Then the reset links issued by or for them (links they issued carry their
    // authority, and end when they take their account back), the password and their sessions.
    auth.lock_person(&mut tx).await?;
    password_resets::revoke_links_by_or_for(&mut tx, auth.user.id).await?;
    // Only over the password that was verified: a change or reset that committed meanwhile means
    // the current password given is no longer the current one.
    let replaced = sqlx::query(
        "update password_credentials set password_hash = $3, updated_at = now() \
         where user_id = $1 and password_hash = $2",
    )
    .bind(auth.user.id)
    .bind(&current_hash)
    .bind(&new_hash)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if replaced == 0 {
        return Err(ApiError::invalid("currentPassword", WRONG_CURRENT));
    }
    let ended = end_sessions(
        &mut tx,
        auth.user.id,
        Some(auth.session.id),
        "password_changed",
    )
    .await?;
    let token = Token::generate();
    // Signing out this one session doesn't lock the person: if it got here first, the change is
    // refused.
    // The old token is kept a minute, so a request already on its way with it isn't answered
    // with an order to clear the new cookie (see `session::replaced_token_grace`).
    let rotated: Option<Uuid> = sqlx::query_scalar(
        "update sessions set previous_token_hash = token_hash, token_replaced_at = now(), \
                token_hash = $2 \
         where id = $1 and revoked_at is null returning id",
    )
    .bind(auth.session.id)
    .bind(&token.hash()[..])
    .fetch_optional(&mut *tx)
    .await?;
    if rotated.is_none() {
        return Err(ApiError::Unauthorized {
            clear_cookie: auth.credential == session::Credential::Cookie,
        });
    }
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserPasswordChanged,
            target_id: Some(auth.user.id),
            details: json!({"sessionsEnded": ended.len()}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    state.rate_limiter().forgive(&attempt);
    state.realtime().close_sessions(&ended);

    let sessions_ended = ended.len() as u64;
    let no_store = (header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(match auth.session.client {
        ClientKind::Web => {
            let cookie = session::session_cookie(
                token.as_str(),
                session::time_left(auth.session.expires_at),
                auth.meta.https,
            );
            let body = ChangePasswordResponse {
                sessions_ended,
                token: None,
            };
            (
                StatusCode::OK,
                [no_store, (header::SET_COOKIE, cookie)],
                Json(body),
            )
                .into_response()
        }
        ClientKind::Mobile => {
            let body = ChangePasswordResponse {
                sessions_ended,
                token: Some(token.into_string()),
            };
            (StatusCode::OK, [no_store], Json(body)).into_response()
        }
    })
}

/// Ends every live session of `user`'s but `keep`, as `reason` says (`password_changed` or
/// `password_reset`), returning the IDs of those that ended so their sockets can be closed.
pub(crate) async fn end_sessions(
    conn: &mut PgConnection,
    user: Uuid,
    keep: Option<Uuid>,
    reason: &'static str,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(concat!(
        "update sessions s set revoked_at = now(), revoked_reason = $3 \
         where s.user_id = $1 and ($2::uuid is null or s.id <> $2) and ",
        session::sql_session_live!("s"),
        " returning s.id"
    ))
    .bind(user)
    .bind(keep)
    .bind(reason)
    .fetch_all(conn)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_hides_both_passwords() {
        let request: ChangePasswordRequest = serde_json::from_value(json!({
            "currentPassword": "correct horse battery", "newPassword": "a lighthouse far north",
        }))
        .unwrap();

        let debug = format!("{request:?}");

        assert!(!debug.contains("correct horse"), "{debug}");
        assert!(!debug.contains("lighthouse"), "{debug}");
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let typo = serde_json::from_value::<ChangePasswordRequest>(json!({
            "currentPassword": "x", "newPassword": "y", "confirmPassword": "y",
        }));

        assert!(typo.is_err());
    }
}
