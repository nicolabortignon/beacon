//! Invites: owners and admins invite people by link; the link lets them create their account.
//!
//! Email delivery comes later, so creating an invite returns the link for the inviter to share.
//! The token travels only in the link's path; the server stores its hash, and logs the route
//! template (`/api/v1/invites/{token}/...`), never the path itself.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::{self, AuthResponse, AuthSession, ClientKind};
use crate::auth::token::{self, Token, TokenHash};
use crate::auth::{Secret, password};
use crate::http::{ApiError, ApiJson, Db, FieldError, Problem, RequestMeta};
use crate::users::{self, CreateUserError, NewLocalUser, OrgRole, UserSummary};
use crate::{AppState, groups, policy, validate};

/// How long an invite link works.
const VALID_DAYS: i32 = 7;

/// The role an invite grants.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum InviteRole {
    Admin,
    Member,
}

impl InviteRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }

    fn org_role(self) -> OrgRole {
        match self {
            Self::Admin => OrgRole::Admin,
            Self::Member => OrgRole::Member,
        }
    }
}

impl TryFrom<String> for InviteRole {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "admin" => Ok(Self::Admin),
            "member" => Ok(Self::Member),
            _ => Err(format!("unknown invite role {value:?}")),
        }
    }
}

/// A pending invite.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    pub id: Uuid,
    #[schema(example = "grace@example.com")]
    pub email: String,
    pub org_role: InviteRole,
    pub invited_by: UserSummary,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// The link stops working after this.
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
}

#[derive(sqlx::FromRow)]
struct InviteRow {
    id: Uuid,
    email: String,
    #[sqlx(try_from = "String")]
    org_role: InviteRole,
    created_at: OffsetDateTime,
    expires_at: OffsetDateTime,
    inviter_id: Uuid,
    inviter_display_name: String,
    inviter_job_title: Option<String>,
    inviter_department: Option<String>,
}

impl From<InviteRow> for Invite {
    fn from(row: InviteRow) -> Self {
        Self {
            id: row.id,
            email: row.email,
            org_role: row.org_role,
            invited_by: UserSummary {
                id: row.inviter_id,
                display_name: row.inviter_display_name,
                job_title: row.inviter_job_title,
                department: row.inviter_department,
            },
            created_at: row.created_at,
            expires_at: row.expires_at,
        }
    }
}

/// Selects [`InviteRow`]s from `invites i`, followed by a `where` clause, as a literal for
/// `concat!`.
macro_rules! select_invites {
    () => {
        "select i.id, i.email::text as email, i.org_role, i.created_at, i.expires_at, \
                b.id as inviter_id, b.display_name as inviter_display_name, \
                b.job_title as inviter_job_title, b.department as inviter_department \
         from invites i join users b on b.id = i.invited_by "
    };
}

/// Invite someone.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateInviteRequest {
    #[schema(example = "grace@example.com")]
    pub email: String,
    /// Defaults to `member`. Only owners can invite admins.
    #[serde(default)]
    #[schema(nullable = false)]
    pub org_role: Option<InviteRole>,
}

/// The new invite and the link to share with the invitee.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateInviteResponse {
    pub invite: Invite,
    /// The invite link. It's shown only now; Beacon keeps no copy it can show again.
    #[schema(example = "https://beacon.example.com/invite/q3kX…")]
    pub invite_url: String,
}

/// Pending invites.
#[derive(Debug, Serialize, ToSchema)]
pub struct InviteList {
    /// Newest first.
    pub items: Vec<Invite>,
}

/// What an invite link is for, shown before accepting.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InvitePreview {
    #[schema(example = "Example Ltd")]
    pub org_name: String,
    #[schema(example = "grace@example.com")]
    pub email: String,
}

/// Accept an invite by creating the account.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptInviteRequest {
    #[schema(example = "Grace Hopper")]
    pub display_name: String,
    /// At least 12 characters, not the email address, not a common password.
    #[schema(value_type = String, format = Password)]
    pub password: Secret,
    pub client: ClientKind,
}

/// Invite someone
///
/// Creates an invite and returns its link, valid for 7 days. Owners and admins can invite;
/// only owners can invite admins.
#[utoipa::path(
    post,
    path = "/v1/invites",
    tag = "invites",
    operation_id = "createInvite",
    security(("session" = []), ("bearer" = [])),
    request_body = CreateInviteRequest,
    responses(
        (status = 201, description = "Invited.", body = CreateInviteResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin, or an admin inviting an admin.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`email_taken`: an account or a pending invite has this email.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    auth: AuthSession,
    ApiJson(request): ApiJson<CreateInviteRequest>,
) -> Result<Response, ApiError> {
    if !policy::can_manage_invites(auth.user.org_role) {
        return Err(ApiError::Forbidden(
            "Only owners and admins can invite people.",
        ));
    }
    let role = request.org_role.unwrap_or(InviteRole::Member);
    if !policy::can_invite_as(auth.user.org_role, role) {
        return Err(ApiError::Forbidden("Only owners can invite admins."));
    }
    let email =
        validate::email(&request.email).map_err(|message| ApiError::invalid("email", message))?;

    let token = Token::generate();
    let mut tx = auth.db.begin().await?;
    // One invite at a time per address, so two can't race past the checks below.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended(lower($1), 0))")
        .bind(&email)
        .execute(&mut *tx)
        .await?;
    let account: Option<String> =
        sqlx::query_scalar("select status from users where email = $1::citext")
            .bind(&email)
            .fetch_optional(&mut *tx)
            .await?;
    match account.as_deref() {
        Some("active") => {
            return Err(ApiError::EmailTaken(
                "Someone already has an account with this email address.",
            ));
        }
        Some(_) => {
            return Err(ApiError::EmailTaken(
                "A deactivated account uses this email address, so it can't be invited again.",
            ));
        }
        None => {}
    }
    let pending: bool = sqlx::query_scalar(
        "select exists (select 1 from invites where email = $1::citext \
         and accepted_at is null and revoked_at is null and expires_at > now())",
    )
    .bind(&email)
    .fetch_one(&mut *tx)
    .await?;
    if pending {
        return Err(ApiError::EmailTaken(
            "This email address already has a pending invite. Revoke it to send a new one.",
        ));
    }
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into invites (id, email, org_role, invited_by, token_hash, expires_at) \
         values ($1, $2::citext, $3, $4, $5, now() + make_interval(days => $6))",
    )
    .bind(id)
    .bind(&email)
    .bind(role.as_str())
    .bind(auth.user.id)
    .bind(&token.hash()[..])
    .bind(VALID_DAYS)
    .execute(&mut *tx)
    .await?;
    let invite: Invite =
        sqlx::query_as::<_, InviteRow>(concat!(select_invites!(), "where i.id = $1"))
            .bind(id)
            .fetch_one(&mut *tx)
            .await?
            .into();
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InviteCreated,
            target_type: "invite",
            target_id: Some(id),
            details: json!({"email": invite.email, "orgRole": role.as_str()}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;

    let path = format!("/invite/{}", token.as_str());
    let invite_url = match &auth.meta.origin {
        Some(origin) => format!("{origin}{path}"),
        None => path,
    };
    Ok((
        StatusCode::CREATED,
        Json(CreateInviteResponse { invite, invite_url }),
    )
        .into_response())
}

/// Pending invites
///
/// Invites that haven't been accepted, revoked or expired, newest first. For owners and
/// admins.
#[utoipa::path(
    get,
    path = "/v1/invites",
    tag = "invites",
    operation_id = "listInvites",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "Pending invites.", body = InviteList),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(auth: AuthSession) -> Result<Json<InviteList>, ApiError> {
    if !policy::can_manage_invites(auth.user.org_role) {
        return Err(ApiError::Forbidden(
            "Only owners and admins can see invites.",
        ));
    }
    let rows = sqlx::query_as::<_, InviteRow>(concat!(
        select_invites!(),
        "where i.accepted_at is null and i.revoked_at is null and i.expires_at > now() \
         order by i.created_at desc, i.id desc"
    ))
    .fetch_all(&auth.db)
    .await?;
    Ok(Json(InviteList {
        items: rows.into_iter().map(Invite::from).collect(),
    }))
}

/// Revoke an invite
///
/// Stops a pending invite's link from working. Owners revoke any invite, admins invites for
/// members.
#[utoipa::path(
    delete,
    path = "/v1/invites/{id}",
    tag = "invites",
    operation_id = "revokeInvite",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The invite's ID.")),
    responses(
        (status = 204, description = "Revoked."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin, or an admin revoking an admin invite.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such pending invite.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn revoke(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !policy::can_manage_invites(auth.user.org_role) {
        return Err(ApiError::Forbidden(
            "Only owners and admins can revoke invites.",
        ));
    }
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let mut tx = auth.db.begin().await?;
    let pending: Option<(String, String)> = sqlx::query_as(
        "select email::text, org_role from invites \
         where id = $1 and accepted_at is null and revoked_at is null and expires_at > now() \
         for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((email, role)) = pending else {
        return Err(ApiError::NotFound);
    };
    let invite_role = InviteRole::try_from(role.clone()).map_err(anyhow::Error::msg)?;
    if !policy::can_revoke_invite(auth.user.org_role, invite_role) {
        return Err(ApiError::Forbidden(
            "Only owners can revoke invites for admins.",
        ));
    }
    sqlx::query("update invites set revoked_at = now() where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InviteRevoked,
            target_type: "invite",
            target_id: Some(id),
            details: json!({"email": email, "orgRole": role}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct OpenInvite {
    id: Uuid,
    email: String,
    #[sqlx(try_from = "String")]
    org_role: InviteRole,
    accepted: bool,
    revoked: bool,
    expired: bool,
    inviter_active: bool,
}

/// The invite a link's token belongs to, if it can still be used. An invite carries its
/// inviter's authority, so it dies with their account.
async fn usable_invite(db: &PgPool, hash: Option<TokenHash>) -> Result<OpenInvite, ApiError> {
    let Some(hash) = hash else {
        return Err(ApiError::InviteInvalid);
    };
    let invite = sqlx::query_as::<_, OpenInvite>(
        "select i.id, i.email::text as email, i.org_role, i.accepted_at is not null as accepted, \
                i.revoked_at is not null as revoked, i.expires_at <= now() as expired, \
                b.status = 'active' as inviter_active \
         from invites i join users b on b.id = i.invited_by where i.token_hash = $1",
    )
    .bind(&hash[..])
    .fetch_optional(db)
    .await?;
    match invite {
        None => Err(ApiError::InviteInvalid),
        Some(invite) if invite.accepted || invite.revoked || !invite.inviter_active => {
            Err(ApiError::InviteInvalid)
        }
        Some(invite) if invite.expired => Err(ApiError::InviteExpired),
        Some(invite) => Ok(invite),
    }
}

/// Preview an invite
///
/// The organisation and email address an invite link is for, so the invitee can check before
/// creating their account.
#[utoipa::path(
    get,
    path = "/v1/invites/{token}/preview",
    tag = "invites",
    operation_id = "previewInvite",
    params(("token" = String, Path, description = "The token from the invite link.")),
    responses(
        (status = 200, description = "The invite can be accepted.", body = InvitePreview),
        (status = 404, description = "`invite_invalid`: unknown, used or revoked.", body = Problem, content_type = "application/problem+json"),
        (status = 410, description = "`invite_expired`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn preview(
    Db(db): Db,
    Path(token): Path<String>,
) -> Result<Json<InvitePreview>, ApiError> {
    let invite = usable_invite(&db, token::hash_token(&token)).await?;
    let org_name: Option<String> = sqlx::query_scalar("select name from instance")
        .fetch_one(&db)
        .await?;
    Ok(Json(InvitePreview {
        org_name: org_name.unwrap_or_default(),
        email: invite.email,
    }))
}

/// Accept an invite
///
/// Creates the invitee's account with the invite's email and role, puts them in the company
/// group, and signs them in: web clients get the session cookie, mobile clients a token.
/// Limited to 10 attempts a minute per IP address and per invite.
#[utoipa::path(
    post,
    path = "/v1/invites/{token}/accept",
    tag = "invites",
    operation_id = "acceptInvite",
    params(("token" = String, Path, description = "The token from the invite link.")),
    request_body = AcceptInviteRequest,
    responses(
        (status = 201, description = "The account was created and signed in.", body = AuthResponse),
        (status = 404, description = "`invite_invalid`: unknown, used or revoked.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`email_taken`: an account already has this email.", body = Problem, content_type = "application/problem+json"),
        (status = 410, description = "`invite_expired`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` or `weak_password`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn accept(
    State(state): State<AppState>,
    Db(db): Db,
    meta: RequestMeta,
    Path(token): Path<String>,
    ApiJson(request): ApiJson<AcceptInviteRequest>,
) -> Result<Response, ApiError> {
    let hash = token::hash_token(&token);
    let mut attempts: Vec<(Limit, String)> = meta
        .ip
        .map(|ip| (Limit::InviteAccept, rate_limit::ip_key(ip)))
        .into_iter()
        .collect();
    if let Some(hash) = hash {
        attempts.push((Limit::InviteAccept, format!("invite:{}", hex(&hash[..8]))));
    }
    state.rate_limiter().check(&attempts)?;

    let invite = usable_invite(&db, hash).await?;
    let display_name = validate::required_line(&request.display_name, validate::MAX_LINE);
    let weak = password::check_rules(request.password.expose(), &invite.email)
        .err()
        .map(|message| FieldError::new("password", message));
    let name_error = display_name
        .as_ref()
        .err()
        .map(|message| FieldError::new("displayName", message.clone()));
    if let Some(problem) = ApiError::form(name_error.into_iter().collect(), weak) {
        return Err(problem);
    }
    let Ok(display_name) = display_name else {
        return Err(anyhow::anyhow!("the display name was invalid without an error").into());
    };
    let password_hash = state
        .passwords()
        .hash(request.password.into_inner())
        .await?;

    let mut tx = db.begin().await?;
    let still_open: bool = sqlx::query_scalar(
        "select i.accepted_at is null and i.revoked_at is null and i.expires_at > now() \
                and b.status = 'active' \
         from invites i join users b on b.id = i.invited_by where i.id = $1 for update of i",
    )
    .bind(invite.id)
    .fetch_one(&mut *tx)
    .await?;
    if !still_open {
        return Err(ApiError::InviteInvalid);
    }
    let user = users::create_local_user(
        &mut tx,
        NewLocalUser {
            email: &invite.email,
            display_name: &display_name,
            org_role: invite.org_role.org_role(),
            password_hash: &password_hash,
        },
    )
    .await
    .map_err(|error| match error {
        CreateUserError::EmailTaken => {
            ApiError::EmailTaken("Someone already has an account with this email address.")
        }
        CreateUserError::Database(error) => error.into(),
    })?;
    groups::join_company_group(&mut tx, user.id, user.org_role).await?;
    sqlx::query("update invites set accepted_at = now() where id = $1")
        .bind(invite.id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(user.id),
            action: Action::InviteAccepted,
            target_type: "invite",
            target_id: Some(invite.id),
            details: json!({"orgRole": invite.org_role.as_str()}),
            ip: meta.ip,
        },
    )
    .await?;
    let session_token = session::create(&mut tx, user.id, request.client, &meta).await?;
    tx.commit().await?;

    Ok(session::signed_in(
        StatusCode::CREATED,
        user,
        request.client,
        session_token,
        &meta,
    ))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_hides_the_password() {
        let request: AcceptInviteRequest = serde_json::from_value(json!({
            "displayName": "Grace Hopper", "password": "correct horse battery", "client": "mobile",
        }))
        .unwrap();

        let debug = format!("{request:?}");

        assert!(!debug.contains("correct horse"), "{debug}");
        assert!(debug.contains("Grace Hopper"), "{debug}");
    }
}
