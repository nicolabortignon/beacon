//! First-run setup: the first person to open a fresh Beacon names the organisation and becomes
//! its owner, and the company group everyone belongs to is created.
//!
//! A one-time setup token guards this, so nobody else on the network can claim the instance.
//! While setup is incomplete, the server makes a new token at startup and logs it once, and
//! `beacon-server setup-token` makes another (replacing the last). Only its hash is stored;
//! completing setup clears it.

use axum::Json;
use axum::http::StatusCode;
use axum::response::Response;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use time::OffsetDateTime;
use utoipa::ToSchema;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::{self, AuthResponse, ClientKind};
use crate::auth::token::{self, SetupToken};
use crate::auth::{Secret, password};
use crate::http::{ApiError, ApiJson, Db, FieldError, Problem, RequestMeta};
use crate::organisation::{self, OrgLogo};
use crate::users::{self, CreateUserError, NewLocalUser, OrgRole};
use crate::{AppState, groups, validate};

/// Whether this Beacon still needs first-run setup, and what anyone may see of the organisation
/// before signing in.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub needs_setup: bool,
    /// The organisation's name, once set up.
    #[schema(required = true, example = "Example Ltd")]
    pub org_name: Option<String>,
    /// The organisation's logo, once set up and given one; `null` otherwise, when clients show
    /// Beacon's wordmark.
    #[schema(required = true)]
    pub org_logo: Option<OrgLogo>,
}

/// First-run setup: the organisation and its owner.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetupRequest {
    /// The one-time setup token from the server log (or `beacon-server setup-token`).
    #[schema(value_type = String, example = "7K3M-Q9TX-B2WD-E4HN-R8CJ-Z5FP")]
    pub setup_token: Secret,
    #[schema(example = "Example Ltd")]
    pub org_name: String,
    pub owner: SetupOwner,
    pub client: ClientKind,
}

/// The organisation's first owner.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetupOwner {
    #[schema(example = "ada@example.com")]
    pub email: String,
    #[schema(example = "Ada Lovelace")]
    pub display_name: String,
    /// At least 12 characters, not the email address, not a common password.
    #[schema(value_type = String, format = Password)]
    pub password: Secret,
}

#[derive(sqlx::FromRow)]
struct InstanceRow {
    name: Option<String>,
    setup_completed_at: Option<OffsetDateTime>,
    setup_token_hash: Option<Vec<u8>>,
}

/// Setup status
///
/// Whether the organisation still has to be set up, and its name and logo once it has. Needs no
/// session: the sign-in screens show them.
#[utoipa::path(
    get,
    path = "/v1/setup",
    tag = "setup",
    operation_id = "getSetupStatus",
    responses(
        (status = 200, description = "Setup status.", body = SetupStatus),
        (status = 503, description = "No database yet.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn status(Db(db): Db) -> Result<Json<SetupStatus>, ApiError> {
    let instance = sqlx::query_as::<_, InstanceRow>(
        "select name, setup_completed_at, setup_token_hash from instance",
    )
    .fetch_one(&db)
    .await?;
    let set_up = instance.setup_completed_at.is_some();
    let org_logo = match set_up {
        true => organisation::current_logo(&mut *db.acquire().await?).await?,
        false => None,
    };
    Ok(Json(SetupStatus {
        needs_setup: !set_up,
        org_name: instance.name.filter(|_| set_up),
        org_logo,
    }))
}

/// Complete setup
///
/// Names the organisation and creates its owner, who is signed in straight away: web clients
/// get the session cookie, mobile clients a token. Needs the one-time setup token from the
/// server log. Limited to 5 attempts a minute per IP address and per email.
#[utoipa::path(
    post,
    path = "/v1/setup",
    tag = "setup",
    operation_id = "completeSetup",
    request_body = SetupRequest,
    responses(
        (status = 201, description = "Set up; the owner is signed in.", body = AuthResponse),
        (status = 403, description = "`invalid_setup_token`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`setup_completed`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` or `weak_password`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn complete(
    state: axum::extract::State<AppState>,
    Db(db): Db,
    meta: RequestMeta,
    ApiJson(request): ApiJson<SetupRequest>,
) -> Result<Response, ApiError> {
    let mut attempts = vec![(
        Limit::Setup,
        format!("email:{}", request.owner.email.trim().to_lowercase()),
    )];
    attempts.extend(meta.ip.map(|ip| (Limit::Setup, rate_limit::ip_key(ip))));
    state.rate_limiter().check(&attempts)?;

    let instance = sqlx::query_as::<_, InstanceRow>(
        "select name, setup_completed_at, setup_token_hash from instance",
    )
    .fetch_one(&db)
    .await?;
    if instance.setup_completed_at.is_some() {
        return Err(ApiError::SetupCompleted);
    }
    let presented = token::hash_setup_token(request.setup_token.expose());
    if presented.is_none() || presented.map(Vec::from) != instance.setup_token_hash {
        return Err(ApiError::InvalidSetupToken);
    }
    let presented = presented.expect("checked above");

    let mut errors = Vec::new();
    let org_name = validate::required_line(&request.org_name, validate::MAX_LINE)
        .map_err(|message| errors.push(FieldError::new("orgName", message)))
        .ok();
    let display_name = validate::required_line(&request.owner.display_name, validate::MAX_LINE)
        .map_err(|message| errors.push(FieldError::new("owner.displayName", message)))
        .ok();
    let email = validate::email(&request.owner.email)
        .map_err(|message| errors.push(FieldError::new("owner.email", message)))
        .ok();
    let weak = password::check_rules(
        request.owner.password.expose(),
        &request.owner.email,
        &[&request.owner.display_name, &request.org_name],
    )
    .err()
    .map(|message| FieldError::new("owner.password", message));
    if let Some(problem) = ApiError::form(errors, weak) {
        return Err(problem);
    }
    let (Some(org_name), Some(display_name), Some(email)) = (org_name, display_name, email) else {
        return Err(anyhow::anyhow!("a setup field was invalid without an error").into());
    };

    let password_hash = state
        .passwords()
        .hash(request.owner.password.into_inner())
        .await?;

    let mut tx = db.begin().await?;
    // Lock the instance row so two setups can't both succeed.
    let locked = sqlx::query_as::<_, InstanceRow>(
        "select name, setup_completed_at, setup_token_hash from instance for update",
    )
    .fetch_one(&mut *tx)
    .await?;
    if locked.setup_completed_at.is_some() {
        return Err(ApiError::SetupCompleted);
    }
    if locked.setup_token_hash.as_deref() != Some(&presented[..]) {
        return Err(ApiError::InvalidSetupToken);
    }
    let owner = users::create_local_user(
        &mut tx,
        NewLocalUser {
            email: &email,
            display_name: &display_name,
            org_role: OrgRole::Owner,
            password_hash: &password_hash,
        },
    )
    .await
    .map_err(|error| match error {
        CreateUserError::EmailTaken => {
            ApiError::EmailTaken("An account already uses this email address.")
        }
        CreateUserError::Database(error) => error.into(),
    })?;
    groups::create_company_group(&mut tx, owner.id, meta.ip).await?;
    sqlx::query(
        "update instance set name = $1, setup_completed_at = now(), setup_token_hash = null",
    )
    .bind(&org_name)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(owner.id),
            action: Action::SetupCompleted,
            target_id: None,
            details: json!({"orgName": org_name}),
            ip: meta.ip,
        },
    )
    .await?;
    let token = session::create(&mut tx, owner.id, request.client, &meta).await?;
    tx.commit().await?;

    tracing::info!(user_id = %owner.id, "first-run setup completed");
    Ok(session::signed_in(
        StatusCode::CREATED,
        owner,
        request.client,
        token,
        &meta,
    ))
}

/// Makes a new setup token, replacing any earlier one, if setup is still incomplete. Returns
/// `None` once setup is complete.
pub async fn issue_setup_token(db: &PgPool) -> Result<Option<SetupToken>, sqlx::Error> {
    let token = SetupToken::generate();
    let updated =
        sqlx::query("update instance set setup_token_hash = $1 where setup_completed_at is null")
            .bind(&token.hash()[..])
            .execute(db)
            .await?;
    Ok((updated.rows_affected() == 1).then_some(token))
}

/// At startup, while setup is incomplete: makes a setup token and logs it. This is the only
/// place a setup token is logged.
pub async fn announce_setup_token(db: &PgPool) {
    match issue_setup_token(db).await {
        Ok(Some(token)) => tracing::info!(
            setup_token = token.as_str(),
            "Beacon isn't set up yet. Open it in a browser and enter this setup token to create \
             the organisation and its owner. `beacon-server setup-token` makes a new one."
        ),
        Ok(None) => {}
        Err(error) => tracing::error!(%error, "can't create a setup token"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_hides_the_setup_token_and_password() {
        let request: SetupRequest = serde_json::from_value(json!({
            "setupToken": "7K3M-Q9TX-B2WD-E4HN-R8CJ-Z5FP",
            "orgName": "Example Ltd",
            "owner": {"email": "ada@example.com", "displayName": "Ada", "password": "correct horse battery"},
            "client": "web",
        }))
        .unwrap();

        let debug = format!("{request:?}");

        assert!(!debug.contains("7K3M"), "{debug}");
        assert!(!debug.contains("correct horse"), "{debug}");
        assert!(debug.contains("Example Ltd"), "{debug}");
    }

    #[test]
    fn unknown_fields_are_rejected_at_every_level() {
        let body = |extra_top: bool, extra_owner: bool| {
            let mut body = json!({
                "setupToken": "x", "orgName": "x", "client": "web",
                "owner": {"email": "x", "displayName": "x", "password": "x"},
            });
            if extra_top {
                body["orgRole"] = json!("owner");
            }
            if extra_owner {
                body["owner"]["role"] = json!("admin");
            }
            serde_json::from_value::<SetupRequest>(body)
        };

        assert!(body(false, false).is_ok());
        assert!(body(true, false).is_err());
        assert!(body(false, true).is_err());
    }
}
