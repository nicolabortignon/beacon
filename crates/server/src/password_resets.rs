//! Password reset links (Hadar, F1 of the security baseline): owners and admins create one for
//! someone who forgot their password, from the people console, and share it by hand until Beacon
//! sends email (Deneb). See `docs/plans/2027-01-02-hadar-passwords.md`.
//!
//! Built like invite links: 256-bit tokens from the OS, stored as SHA-256, single use, valid for a
//! day, travelling only in the link's path (the server logs route templates, never paths). A link
//! carries its issuer's authority: it works only while the issuer is active and could still create
//! it for the person as they are now (`policy::password_reset_usable`). Deactivating
//! either revokes it (0032's trigger), a role change revokes the links it puts beyond their
//! issuer ([`revoke_links_beyond`]), and using one checks again.
//!
//! Using a link sets the password, ends every session of the person's (closing their sockets),
//! and signs them in on the device that used it. It takes the console's lock, so it's serialised
//! with role changes, deactivations and new links: of two uses at once, exactly one wins.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::password_change::end_sessions;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::{self, AuthResponse, AuthSession, ClientKind};
use crate::auth::token::{self, Token, TokenHash};
use crate::auth::{Secret, password};
use crate::http::{ApiError, ApiJson, Db, FieldError, Problem, RequestMeta};
use crate::users::{OrgRole, User, UserStatus, user_columns};
use crate::{AppState, people_admin, policy};

/// How long a reset link works.
const VALID_HOURS: i32 = 24;

/// A new password reset link, shown once.
// Its `Debug` (below) leaves the link out: it holds the token.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PasswordResetLink {
    /// The link to share with the person. It's shown only now; Beacon keeps no copy it can show
    /// again.
    #[schema(example = "https://beacon.example.com/reset/q3kX…")]
    pub reset_url: String,
    /// The link stops working after this (a day from now), or once it's used.
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
}

impl std::fmt::Debug for PasswordResetLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PasswordResetLink")
            .field("reset_url", &"<redacted>")
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

/// Whose account a reset link is for, shown before setting the new password.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PasswordResetPreview {
    #[schema(example = "Example Ltd")]
    pub org_name: String,
    #[schema(example = "ada@example.com")]
    pub email: String,
    #[schema(example = "Ada Lovelace")]
    pub display_name: String,
}

/// Set a new password with a reset link.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompletePasswordResetRequest {
    /// At least 12 characters; not your name, your email address or your organisation's name;
    /// not a common password.
    #[schema(value_type = String, format = Password)]
    pub new_password: Secret,
    pub client: ClientKind,
}

/// Create a password reset link
///
/// A link for someone to set a new password with, valid for a day and for one use, for the caller
/// to share (Beacon doesn't send email yet). Their current password keeps working until they use
/// it; using it signs them out everywhere. Any earlier unused link for them stops working.
/// Owners create links for anyone, admins for members; nobody for themselves (they change their
/// password instead), and only for active people. The link stops working if its creator could no
/// longer create it (demoted or deactivated). Limited to 60 changes to people a minute per person.
#[utoipa::path(
    post,
    path = "/v1/admin/people/{id}/password-reset",
    tag = "admin",
    operation_id = "createPasswordResetLink",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 201, description = "The link, shown once.", body = PasswordResetLink),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, yourself, someone who isn't active, or a sample person.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    people_admin::may_manage_people(&auth)?;
    let id = people_admin::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let actor = people_admin::lock_console(&mut tx, &auth).await?;
    let target = people_admin::lock_target(&mut tx, id).await?;
    policy::create_password_reset(
        actor,
        target.org_role,
        target.status,
        target.id == auth.user.id,
    )?;
    state
        .rate_limiter()
        .check(&[(Limit::ManagePeople, rate_limit::user_key(auth.user.id))])?;
    revoke_links_for(&mut tx, target.id).await?;
    let token = Token::generate();
    let expires_at: OffsetDateTime = sqlx::query_scalar(
        "insert into password_resets (user_id, issued_by, token_hash, expires_at) \
         values ($1, $2, $3, now() + make_interval(hours => $4)) returning expires_at",
    )
    .bind(target.id)
    .bind(auth.user.id)
    .bind(&token.hash()[..])
    .bind(VALID_HOURS)
    .fetch_one(&mut *tx)
    .await?;
    // The person, and nothing about the link.
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserPasswordResetLinkCreated,
            target_id: Some(target.id),
            details: json!({}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(PasswordResetLink {
            reset_url: reset_url(&auth.meta, &token),
            expires_at,
        }),
    )
        .into_response())
}

/// Revoke a password reset link
///
/// Stops the pending reset link for someone working, before it's used: for a link shared with
/// the wrong person, or no longer needed. Who may revoke one is who may create one. Revoking when
/// there's no pending link changes nothing. Limited, when it revokes one, to 60 changes to people
/// a minute per person.
#[utoipa::path(
    delete,
    path = "/v1/admin/people/{id}/password-reset",
    tag = "admin",
    operation_id = "revokePasswordResetLink",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 204, description = "No pending link any more."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not allowed, yourself, someone who isn't active, or a sample person.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn revoke(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    people_admin::may_manage_people(&auth)?;
    let id = people_admin::parse_id(&id)?;
    let mut tx = auth.db.begin().await?;
    let actor = people_admin::lock_console(&mut tx, &auth).await?;
    let target = people_admin::lock_target(&mut tx, id).await?;
    policy::create_password_reset(
        actor,
        target.org_role,
        target.status,
        target.id == auth.user.id,
    )?;
    let pending: bool = sqlx::query_scalar(
        "select exists (select 1 from password_resets \
                        where user_id = $1 and used_at is null and revoked_at is null)",
    )
    .bind(target.id)
    .fetch_one(&mut *tx)
    .await?;
    if !pending {
        return Ok(StatusCode::NO_CONTENT);
    }
    state
        .rate_limiter()
        .check(&[(Limit::ManagePeople, rate_limit::user_key(auth.user.id))])?;
    revoke_links_for(&mut tx, target.id).await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserPasswordResetLinkRevoked,
            target_id: Some(target.id),
            details: json!({}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The link for a reset token: on `BEACON_PUBLIC_URL`, or the request's own origin.
fn reset_url(meta: &RequestMeta, token: &Token) -> String {
    let path = format!("/reset/{}", token.as_str());
    match &meta.origin {
        Some(origin) => format!("{origin}{path}"),
        None => path,
    }
}

#[derive(sqlx::FromRow)]
struct LinkRow {
    id: Uuid,
    user_id: Uuid,
    issued_by: Uuid,
    email: String,
    display_name: String,
    #[sqlx(try_from = "String")]
    person_role: OrgRole,
    #[sqlx(try_from = "String")]
    person_status: UserStatus,
    person_is_sample: bool,
    #[sqlx(try_from = "String")]
    issuer_role: OrgRole,
    #[sqlx(try_from = "String")]
    issuer_status: UserStatus,
    open: bool,
}

impl LinkRow {
    /// Whether the link can still be used: unused, unrevoked and unexpired, for a real person (not
    /// sample data), while its issuer could still create it for them
    /// (`policy::password_reset_usable`).
    fn usable(&self) -> bool {
        self.open
            && !self.person_is_sample
            && policy::password_reset_usable(
                self.issuer_role,
                self.issuer_status,
                self.person_role,
                self.person_status,
                self.issued_by == self.user_id,
            )
    }
}

/// Selects a [`LinkRow`] from `password_resets r`, followed by a `where` clause, as a literal for
/// `concat!`.
macro_rules! select_link {
    () => {
        "select r.id, r.user_id, r.issued_by, u.email::text as email, u.display_name, \
                u.org_role as person_role, u.status as person_status, \
                u.is_sample as person_is_sample, \
                b.org_role as issuer_role, b.status as issuer_status, \
                (r.used_at is null and r.revoked_at is null and r.expires_at > now()) as open \
         from password_resets r join users u on u.id = r.user_id \
         join users b on b.id = r.issued_by "
    };
}

/// The link a token belongs to, if it can still be used; one answer for every other case.
async fn usable_link(db: &PgPool, hash: Option<TokenHash>) -> Result<LinkRow, ApiError> {
    let Some(hash) = hash else {
        return Err(ApiError::ResetLinkInvalid);
    };
    let link = sqlx::query_as::<_, LinkRow>(concat!(select_link!(), "where r.token_hash = $1"))
        .bind(&hash[..])
        .fetch_optional(db)
        .await?;
    link.filter(LinkRow::usable)
        .ok_or(ApiError::ResetLinkInvalid)
}

async fn org_name(db: &PgPool) -> Result<String, ApiError> {
    let name: Option<String> = sqlx::query_scalar("select name from instance")
        .fetch_one(db)
        .await?;
    Ok(name.unwrap_or_default())
}

/// Preview a password reset link
///
/// Whose account a reset link is for (their name and email address, and the organisation), so
/// they can check before setting a new password. Limited to 30 a minute per address.
#[utoipa::path(
    get,
    path = "/v1/password-resets/{token}/preview",
    tag = "auth",
    operation_id = "previewPasswordReset",
    params(("token" = String, Path, description = "The token from the reset link.")),
    responses(
        (status = 200, description = "The link can be used.", body = PasswordResetPreview),
        (status = 404, description = "`reset_link_invalid`: unknown, expired, used, revoked, or its creator could no longer create it.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn preview(
    State(state): State<AppState>,
    Db(db): Db,
    meta: RequestMeta,
    Path(token): Path<String>,
) -> Result<Json<PasswordResetPreview>, ApiError> {
    if let Some(ip) = meta.ip {
        state
            .rate_limiter()
            .check(&[(Limit::PasswordResetPreview, rate_limit::ip_key(ip))])?;
    }
    let link = usable_link(&db, token::hash_token(&token)).await?;
    Ok(Json(PasswordResetPreview {
        org_name: org_name(&db).await?,
        email: link.email,
        display_name: link.display_name,
    }))
}

/// Set a new password with a reset link
///
/// Sets the person's password, signs them out everywhere (their realtime sockets close with
/// `4001`, and their devices are answered `401 password_changed`), and signs them in here: web
/// clients get the session cookie, mobile clients a token. The link works once. Limited to 10
/// attempts a minute per address and per link.
#[utoipa::path(
    post,
    path = "/v1/password-resets/{token}/complete",
    tag = "auth",
    operation_id = "completePasswordReset",
    params(("token" = String, Path, description = "The token from the reset link.")),
    request_body = CompletePasswordResetRequest,
    responses(
        (status = 200, description = "The password was set, and the person is signed in.", body = AuthResponse),
        (status = 404, description = "`reset_link_invalid`: unknown, expired, used, revoked, or its creator could no longer create it.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`weak_password` or `validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn complete(
    State(state): State<AppState>,
    Db(db): Db,
    meta: RequestMeta,
    Path(token): Path<String>,
    ApiJson(request): ApiJson<CompletePasswordResetRequest>,
) -> Result<Response, ApiError> {
    let hash = token::hash_token(&token);
    let mut attempts: Vec<(Limit, String)> = meta
        .ip
        .map(|ip| (Limit::PasswordReset, rate_limit::ip_key(ip)))
        .into_iter()
        .collect();
    if let Some(hash) = hash {
        attempts.push((Limit::PasswordReset, format!("reset:{}", hex(&hash[..8]))));
    }
    state.rate_limiter().check(&attempts)?;

    let link = usable_link(&db, hash).await?;
    let org_name = org_name(&db).await?;
    let weak = password::check_rules(
        request.new_password.expose(),
        &link.email,
        &[&link.display_name, &org_name],
    )
    .err()
    .map(|message| FieldError::new("newPassword", message));
    if let Some(problem) = ApiError::form(Vec::new(), weak) {
        return Err(problem);
    }
    let password_hash = state
        .passwords()
        .hash(request.new_password.into_inner())
        .await?;

    let mut tx = db.begin().await?;
    // Changes to people one at a time: no role change, deactivation or other use of this link can
    // come between the checks below and the commit.
    people_admin::take_console_lock(&mut tx).await?;
    // Then the person, as a password change and signing out their other devices lock them, and
    // every open link issued by or for them, in the order everything locks links: this one among
    // them, if it's still open.
    sqlx::query("select 1 from users where id = $1 for no key update")
        .bind(link.user_id)
        .execute(&mut *tx)
        .await?;
    let open = lock_links_by_or_for(&mut tx, link.user_id).await?;
    let now =
        sqlx::query_as::<_, LinkRow>(concat!(select_link!(), "where r.id = $1 for update of r"))
            .bind(link.id)
            .fetch_one(&mut *tx)
            .await?;
    if !now.usable() {
        return Err(ApiError::ResetLinkInvalid);
    }
    // This one is used, and the others issued by or for the person end (those they issued carry
    // their authority).
    sqlx::query("update password_resets set used_at = now() where id = $1")
        .bind(now.id)
        .execute(&mut *tx)
        .await?;
    let others: Vec<Uuid> = open.into_iter().filter(|id| *id != now.id).collect();
    revoke_links(&mut tx, &others).await?;
    // Then the password: a sign-in holding the old one (`for share`) finishes before this, and
    // its session is ended with the others below.
    sqlx::query(
        "insert into password_credentials (user_id, password_hash) values ($1, $2) \
         on conflict (user_id) do update set password_hash = excluded.password_hash, \
             updated_at = now()",
    )
    .bind(now.user_id)
    .bind(&password_hash)
    .execute(&mut *tx)
    .await?;
    let ended = end_sessions(&mut tx, now.user_id, None, "password_reset").await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(now.user_id),
            action: Action::UserPasswordReset,
            target_id: Some(now.user_id),
            details: json!({"issuedBy": now.issued_by, "sessionsEnded": ended.len()}),
            ip: meta.ip,
        },
    )
    .await?;
    let user = sqlx::query_as::<_, User>(concat!(
        "select ",
        user_columns!(),
        " from users u where u.id = $1"
    ))
    .bind(now.user_id)
    .fetch_one(&mut *tx)
    .await?;
    let session_token = session::create(&mut tx, user.id, request.client, &meta).await?;
    tx.commit().await?;
    state.realtime().close_sessions(&ended);

    Ok(session::signed_in(
        StatusCode::OK,
        user,
        request.client,
        session_token,
        &meta,
    ))
}

/// Revokes every unused reset link for `person`: a new link replaces the earlier one. Returns how
/// many were revoked.
pub(crate) async fn revoke_links_for(
    conn: &mut PgConnection,
    person: Uuid,
) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query(
        "update password_resets set revoked_at = now() \
         where user_id = $1 and used_at is null and revoked_at is null",
    )
    .bind(person)
    .execute(conn)
    .await?
    .rows_affected())
}

/// Revokes every unused reset link issued by or for `person`, as deactivating them does (0032's
/// trigger, with the same predicate): when they change their password, use a reset link or sign
/// out their other devices, they're back in control, and links they issued from a session that
/// may have been stolen end with it. Returns how many were revoked.
pub(crate) async fn revoke_links_by_or_for(
    conn: &mut PgConnection,
    person: Uuid,
) -> Result<u64, sqlx::Error> {
    let open = lock_links_by_or_for(conn, person).await?;
    revoke_links(conn, &open).await
}

/// Locks every unused reset link issued by or for `person` until the transaction ends, in ID
/// order, returning their IDs. A link concerns two people (who issued it, who it's for), and each
/// of them locks it with their own, so everything takes links in that one order (as 0032's
/// trigger does) and two people's changes can't wait on each other's links.
async fn lock_links_by_or_for(
    conn: &mut PgConnection,
    person: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select id from password_resets \
         where (issued_by = $1 or user_id = $1) and used_at is null and revoked_at is null \
         order by id for update",
    )
    .bind(person)
    .fetch_all(conn)
    .await
}

/// Revokes the links `ids`, already locked. Returns how many were revoked.
async fn revoke_links(conn: &mut PgConnection, ids: &[Uuid]) -> Result<u64, sqlx::Error> {
    if ids.is_empty() {
        return Ok(0);
    }
    Ok(
        sqlx::query("update password_resets set revoked_at = now() where id = any($1)")
            .bind(ids)
            .execute(conn)
            .await?
            .rows_affected(),
    )
}

/// Revokes the open reset links a role change leaves without their issuer's authority: those
/// `person` issued that their role now can't create, and those issued for them by people who
/// can't create one for their role now. Call it after the change, under the console's lock.
/// Returns how many were revoked, for the audit entry.
pub(crate) async fn revoke_links_beyond(
    conn: &mut PgConnection,
    person: Uuid,
) -> Result<u64, ApiError> {
    let locked = lock_links_by_or_for(conn, person).await?;
    let open: Vec<(Uuid, String, String)> = sqlx::query_as(
        "select r.id, b.org_role, u.org_role from password_resets r \
         join users b on b.id = r.issued_by join users u on u.id = r.user_id \
         where r.id = any($1) and r.expires_at > now()",
    )
    .bind(&locked)
    .fetch_all(&mut *conn)
    .await?;
    let mut lost = Vec::new();
    for (id, issuer, target) in open {
        let issuer = OrgRole::try_from(issuer).map_err(anyhow::Error::msg)?;
        let target = OrgRole::try_from(target).map_err(anyhow::Error::msg)?;
        if !policy::password_reset_carries_authority(issuer, target) {
            lost.push(id);
        }
    }
    Ok(revoke_links(conn, &lost).await?)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_hides_the_password() {
        let request: CompletePasswordResetRequest = serde_json::from_value(json!({
            "newPassword": "correct horse battery", "client": "web",
        }))
        .unwrap();

        let debug = format!("{request:?}");

        assert!(!debug.contains("correct horse"), "{debug}");
    }

    #[test]
    fn debug_output_hides_the_link() {
        let token = Token::generate();
        let link = PasswordResetLink {
            reset_url: format!("https://beacon.example.com/reset/{}", token.as_str()),
            expires_at: OffsetDateTime::UNIX_EPOCH,
        };

        let debug = format!("{link:?}");

        assert!(!debug.contains(token.as_str()), "{debug}");
        assert!(debug.contains("expires_at"), "{debug}");
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let typo = serde_json::from_value::<CompletePasswordResetRequest>(json!({
            "newPassword": "x", "client": "web", "confirmPassword": "x",
        }));

        assert!(typo.is_err());
    }
}
