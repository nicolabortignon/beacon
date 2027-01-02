//! Invites: owners and admins invite people by link; the link lets them create their account.
//!
//! Inviting someone creates their person, with the status `invited`, and the invite points at it
//! (Enif): accepting turns that person into an active account, keeping what was set for them.
//! Revoking the invite removes the invited person, since they never joined.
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
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::{self, AuthResponse, AuthSession, ClientKind};
use crate::auth::token::{self, Token, TokenHash};
use crate::auth::{Secret, password};
use crate::http::{ApiError, ApiJson, Db, FieldError, Problem, RequestMeta};
use crate::photos::PersonPhoto;
use crate::users::{self, CreateUserError, NewLocalUser, OrgRole, User, UserSummary, user_columns};
use crate::{AppState, groups, people_admin, policy, required_groups, validate};

/// How long an invite link works.
pub(crate) const VALID_DAYS: i32 = 7;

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

    pub(crate) fn org_role(self) -> OrgRole {
        match self {
            Self::Admin => OrgRole::Admin,
            Self::Member => OrgRole::Member,
        }
    }

    /// The invite role for someone with organisation role `role`: none for owners, since an
    /// invite link never carries the owner role.
    pub(crate) fn for_org_role(role: OrgRole) -> Option<Self> {
        match role {
            OrgRole::Owner => None,
            OrgRole::Admin => Some(Self::Admin),
            OrgRole::Member => Some(Self::Member),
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
    inviter_photo: Option<PersonPhoto>,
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
                photo: row.inviter_photo,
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
                b.job_title as inviter_job_title, b.department as inviter_department, b.photo_media_id as inviter_photo \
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
    /// The name to suggest when they accept, where they can change it. Up to 100 characters.
    #[serde(default)]
    #[schema(nullable = false, example = "Grace Hopper")]
    pub display_name: Option<String>,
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
    /// The name given when they were invited, to suggest; `null` if none was.
    #[schema(required = true, example = "Grace Hopper")]
    pub display_name: Option<String>,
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
/// Creates the invited person and an invite, and returns its link, valid for 7 days. Owners and
/// admins can invite; only owners can invite admins. Inviting someone already invited whose link
/// no longer works (expired, or its sender was deactivated) gives them a new one. Limited to 60
/// changes to people a minute per person.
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
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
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
    let mut errors = Vec::new();
    let email = validate::email(&request.email)
        .map_err(|message| errors.push(FieldError::new("email", message)))
        .ok();
    let display_name = validate::optional_line(
        request.display_name.as_deref().unwrap_or_default(),
        validate::MAX_LINE,
    )
    .map_err(|message| errors.push(FieldError::new("displayName", message)))
    .ok()
    .flatten();
    let (Some(email), true) = (email, errors.is_empty()) else {
        return Err(ApiError::Validation(errors));
    };
    state
        .rate_limiter()
        .check(&[(Limit::ManagePeople, rate_limit::user_key(auth.user.id))])?;

    let mut tx = auth.db.begin().await?;
    // Changes to people one at a time: an import holds many invited people's invites and rows,
    // and waiting for it here keeps the two from deadlocking.
    people_admin::take_console_lock(&mut tx).await?;
    // One invite at a time per address, so two can't race past the checks below.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended(lower($1), 0))")
        .bind(&email)
        .execute(&mut *tx)
        .await?;
    let actor = current_role(&mut tx, &auth, "Only owners and admins can invite people.").await?;
    if !policy::can_invite_as(actor, role) {
        return Err(ApiError::Forbidden("Only owners can invite admins."));
    }
    let account: Option<(Uuid, String)> =
        sqlx::query_as("select id, status from users where email = $1::citext")
            .bind(&email)
            .fetch_optional(&mut *tx)
            .await?;
    let (person, replaces) = match account {
        Some((_, status)) if status == "active" => {
            return Err(ApiError::EmailTaken(
                "Someone already has an account with this email address.",
            ));
        }
        Some((id, status)) if status == "invited" => {
            // Their invites first, then their person: the order accepting locks them in.
            let open = lock_open_invites(&mut tx, id).await?;
            let now: Option<String> =
                sqlx::query_scalar("select status from users where id = $1 for no key update")
                    .bind(id)
                    .fetch_optional(&mut *tx)
                    .await?;
            match now.as_deref() {
                Some("invited") => {
                    if has_usable_invite(&mut tx, id).await? {
                        return Err(ApiError::EmailTaken(
                            "This email address already has a pending invite. Revoke it to send \
                             a new one.",
                        ));
                    }
                    // Their link no longer works: this invite takes over, with what it says, and
                    // the links that stopped working are revoked.
                    sqlx::query(
                        "update users set org_role = $2, \
                             display_name = coalesce($3, display_name), updated_at = now() \
                         where id = $1",
                    )
                    .bind(id)
                    .bind(role.as_str())
                    .bind(&display_name)
                    .execute(&mut *tx)
                    .await?;
                    revoke_all(&mut tx, &auth, &open, json!({"via": "new_link"})).await?;
                    (id, open)
                }
                // Removed from the console while this waited: the address is free again.
                None => (
                    create_invited_person(&mut tx, &email, display_name.as_deref(), role).await?,
                    Vec::new(),
                ),
                // They accepted while this waited.
                Some(_) => {
                    return Err(ApiError::EmailTaken(
                        "Someone already has an account with this email address.",
                    ));
                }
            }
        }
        Some(_) => {
            return Err(ApiError::EmailTaken(
                "A deactivated account uses this email address. Reactivate it from Admin › People \
                 instead.",
            ));
        }
        None => (
            create_invited_person(&mut tx, &email, display_name.as_deref(), role).await?,
            Vec::new(),
        ),
    };
    let issued = issue(&mut tx, &auth, person, role, &replaces).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(CreateInviteResponse {
            invite_url: invite_url(&auth.meta, &issued.token),
            invite: issued.invite,
        }),
    )
        .into_response())
}

/// The caller's organisation role now, not as their session saw it when the request began: they
/// may have been demoted or deactivated while it waited for a lock. Their row stays locked `for
/// share` until the transaction ends, so a demotion can't come between this check and the commit.
/// `Forbidden(message)` if they can no longer manage invites.
async fn current_role(
    conn: &mut PgConnection,
    auth: &AuthSession,
    message: &'static str,
) -> Result<OrgRole, ApiError> {
    users::current_role_held(conn, auth.user.id)
        .await?
        .filter(|role| policy::can_manage_invites(*role))
        .ok_or(ApiError::Forbidden(message))
}

/// Creates an invited person with `email`, the name to suggest, if any, and `role`.
async fn create_invited_person(
    conn: &mut PgConnection,
    email: &str,
    display_name: Option<&str>,
    role: InviteRole,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into users (id, email, display_name, org_role, status) \
         values ($1, $2::citext, $3, $4, 'invited')",
    )
    .bind(id)
    .bind(email)
    .bind(display_name.unwrap_or_default())
    .bind(role.as_str())
    .execute(conn)
    .await?;
    Ok(id)
}

/// A new invite and its token, which is in no other place.
pub(crate) struct Issued {
    pub invite: Invite,
    pub token: Token,
}

/// Creates an invite for the invited person `person` as `role`, from the caller, valid for 7
/// days, and audits it (`replaces`: the invites it takes over from, if any).
pub(crate) async fn issue(
    conn: &mut PgConnection,
    auth: &AuthSession,
    person: Uuid,
    role: InviteRole,
    replaces: &[Uuid],
) -> Result<Issued, ApiError> {
    let token = Token::generate();
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into invites (id, email, org_role, invited_by, token_hash, expires_at, user_id) \
         select $1, u.email, $2, $3, $4, now() + make_interval(days => $5), u.id \
         from users u where u.id = $6",
    )
    .bind(id)
    .bind(role.as_str())
    .bind(auth.user.id)
    .bind(&token.hash()[..])
    .bind(VALID_DAYS)
    .bind(person)
    .execute(&mut *conn)
    .await?;
    let invite: Invite =
        sqlx::query_as::<_, InviteRow>(concat!(select_invites!(), "where i.id = $1"))
            .bind(id)
            .fetch_one(&mut *conn)
            .await?
            .into();
    let mut details = json!({"email": invite.email, "orgRole": role.as_str()});
    if !replaces.is_empty() {
        details["replaces"] = json!(replaces);
    }
    audit::record(
        conn,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InviteCreated,
            target_id: Some(id),
            details,
            ip: auth.meta.ip,
        },
    )
    .await?;
    Ok(Issued { invite, token })
}

/// The link for an invite's token: on `BEACON_PUBLIC_URL`, or the request's own origin.
pub(crate) fn invite_url(meta: &RequestMeta, token: &Token) -> String {
    let path = format!("/invite/{}", token.as_str());
    match &meta.origin {
        Some(origin) => format!("{origin}{path}"),
        None => path,
    }
}

/// Locks the invites of `person` nobody has used or revoked, oldest first, returning them. Take
/// them before the person's row, as accepting an invite does.
pub(crate) async fn lock_open_invites(
    conn: &mut PgConnection,
    person: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select id from invites where user_id = $1 and accepted_at is null and revoked_at is null \
         order by created_at, id for update",
    )
    .bind(person)
    .fetch_all(conn)
    .await
}

/// Whether `person` has an invite whose link still works: not used, revoked or expired, from
/// someone still active who could still send it ([`carries_authority`]).
async fn has_usable_invite(conn: &mut PgConnection, person: Uuid) -> Result<bool, ApiError> {
    let open: Vec<(String, String)> = sqlx::query_as(
        "select b.org_role, i.org_role from invites i join users b on b.id = i.invited_by \
         where i.user_id = $1 and i.accepted_at is null and i.revoked_at is null \
           and i.expires_at > now() and b.status = 'active'",
    )
    .bind(person)
    .fetch_all(conn)
    .await?;
    for (sender, role) in open {
        if carries_authority(&sender, &role)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether an invite for `role` (as stored) still carries its sender's authority: whether someone
/// with the sender's current organisation role (as stored) may send it. An invite carries its
/// sender's authority, so it stops working when they're demoted below it (and when they're
/// deactivated, which callers check).
pub(crate) fn carries_authority(sender: &str, role: &str) -> Result<bool, ApiError> {
    let sender = OrgRole::try_from(sender.to_owned()).map_err(anyhow::Error::msg)?;
    let role = InviteRole::try_from(role.to_owned()).map_err(anyhow::Error::msg)?;
    Ok(policy::can_invite_as(sender, role))
}

/// Revokes `invites` (locked by [`lock_open_invites`]), auditing each with `details` added to its
/// email address and role.
pub(crate) async fn revoke_all(
    conn: &mut PgConnection,
    auth: &AuthSession,
    invites: &[Uuid],
    details: serde_json::Value,
) -> Result<(), ApiError> {
    let revoked: Vec<(Uuid, String, String)> = sqlx::query_as(
        "update invites set revoked_at = now() where id = any($1) and revoked_at is null \
         returning id, email::text, org_role",
    )
    .bind(invites)
    .fetch_all(&mut *conn)
    .await?;
    for (id, email, role) in revoked {
        let mut entry = json!({"email": email, "orgRole": role});
        if let (Some(entry), Some(extra)) = (entry.as_object_mut(), details.as_object()) {
            entry.extend(extra.clone());
        }
        audit::record(
            conn,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::InviteRevoked,
                target_id: Some(id),
                details: entry,
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    Ok(())
}

/// Removes the invited person `person` (locked, with their invites), who never joined. Their
/// invites stay as history, no longer pointing at anyone.
pub(crate) async fn remove_invited_person(
    conn: &mut PgConnection,
    person: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("delete from users where id = $1 and status = 'invited'")
        .bind(person)
        .execute(conn)
        .await?;
    Ok(())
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
/// Stops a pending invite's link from working, and removes the invited person, who never joined.
/// Owners revoke any invite, admins invites for members.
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
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn revoke(
    State(state): State<AppState>,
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
    people_admin::take_console_lock(&mut tx).await?;
    // The caller before the invite, as role changes lock the person before their invites.
    let actor = current_role(&mut tx, &auth, "Only owners and admins can revoke invites.").await?;
    let pending: Option<(String, Option<Uuid>)> = sqlx::query_as(
        "select org_role, user_id from invites \
         where id = $1 and accepted_at is null and revoked_at is null and expires_at > now() \
         for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((role, person)) = pending else {
        return Err(ApiError::NotFound);
    };
    let invite_role = InviteRole::try_from(role).map_err(anyhow::Error::msg)?;
    if !policy::can_revoke_invite(actor, invite_role) {
        return Err(ApiError::Forbidden(
            "Only owners can revoke invites for admins.",
        ));
    }
    state
        .rate_limiter()
        .check(&[(Limit::ManagePeople, rate_limit::user_key(auth.user.id))])?;
    let mut invites = vec![id];
    if let Some(person) = person {
        let others = lock_open_invites(&mut tx, person).await?;
        invites.extend(others.into_iter().filter(|other| *other != id));
    }
    revoke_all(
        &mut tx,
        &auth,
        &invites,
        json!({"personRemoved": person.is_some()}),
    )
    .await?;
    if let Some(person) = person {
        remove_invited_person(&mut tx, person).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct OpenInvite {
    id: Uuid,
    email: String,
    #[sqlx(try_from = "String")]
    org_role: InviteRole,
    /// The name given when inviting them, if any.
    display_name: Option<String>,
    accepted: bool,
    revoked: bool,
    expired: bool,
    inviter_active: bool,
    inviter_role: String,
}

/// The invite a link's token belongs to, if it can still be used. An invite carries its
/// inviter's authority, so it dies with their account.
async fn usable_invite(db: &PgPool, hash: Option<TokenHash>) -> Result<OpenInvite, ApiError> {
    let Some(hash) = hash else {
        return Err(ApiError::InviteInvalid);
    };
    let invite = sqlx::query_as::<_, OpenInvite>(
        "select i.id, i.email::text as email, i.org_role, \
                nullif(p.display_name, '') as display_name, \
                i.accepted_at is not null as accepted, \
                i.revoked_at is not null as revoked, i.expires_at <= now() as expired, \
                b.status = 'active' as inviter_active, b.org_role as inviter_role \
         from invites i join users b on b.id = i.invited_by \
         left join users p on p.id = i.user_id and p.status = 'invited' \
         where i.token_hash = $1",
    )
    .bind(&hash[..])
    .fetch_optional(db)
    .await?;
    match invite {
        None => Err(ApiError::InviteInvalid),
        Some(invite)
            if invite.accepted
                || invite.revoked
                || !invite.inviter_active
                || !carries_authority(&invite.inviter_role, invite.org_role.as_str())? =>
        {
            Err(ApiError::InviteInvalid)
        }
        Some(invite) if invite.expired => Err(ApiError::InviteExpired),
        Some(invite) => Ok(invite),
    }
}

/// Preview an invite
///
/// The organisation and email address an invite link is for, so the invitee can check before
/// creating their account, and the name they were invited with, if any.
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
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn preview(
    State(state): State<AppState>,
    Db(db): Db,
    meta: RequestMeta,
    Path(token): Path<String>,
) -> Result<Json<InvitePreview>, ApiError> {
    if let Some(ip) = meta.ip {
        state
            .rate_limiter()
            .check(&[(Limit::InvitePreview, rate_limit::ip_key(ip))])?;
    }
    let invite = usable_invite(&db, token::hash_token(&token)).await?;
    let org_name: Option<String> = sqlx::query_scalar("select name from instance")
        .fetch_one(&db)
        .await?;
    Ok(Json(InvitePreview {
        org_name: org_name.unwrap_or_default(),
        email: invite.email,
        display_name: invite.display_name,
    }))
}

/// Accept an invite
///
/// Makes the invited person an active account with the invite's role and the name they enter,
/// keeping what was set for them, puts them in the company group and the groups required of them,
/// and signs them in: web clients get the session cookie, mobile clients a token.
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
    let org_name: Option<String> = sqlx::query_scalar("select name from instance")
        .fetch_one(&db)
        .await?;
    let weak = password::check_rules(
        request.password.expose(),
        &invite.email,
        &[
            &request.display_name,
            org_name.as_deref().unwrap_or_default(),
        ],
    )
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
    let (open, sender, person): (bool, String, Option<Uuid>) = sqlx::query_as(
        "select i.accepted_at is null and i.revoked_at is null and i.expires_at > now() \
                and b.status = 'active', b.org_role, i.user_id \
         from invites i join users b on b.id = i.invited_by where i.id = $1 for update of i",
    )
    .bind(invite.id)
    .fetch_one(&mut *tx)
    .await?;
    if !open || !carries_authority(&sender, invite.org_role.as_str())? {
        return Err(ApiError::InviteInvalid);
    }
    let new = NewLocalUser {
        email: &invite.email,
        display_name: &display_name,
        org_role: invite.org_role.org_role(),
        password_hash: &password_hash,
    };
    let created = match person {
        Some(person) => activate_invited_person(&mut tx, person, new).await,
        // Invites from before invited people existed, if any are left.
        None => users::create_local_user(&mut tx, new).await,
    };
    let user = created.map_err(|error| match error {
        CreateUserError::EmailTaken => {
            ApiError::EmailTaken("Someone already has an account with this email address.")
        }
        CreateUserError::Database(error) => error.into(),
    })?;
    groups::join_company_group(&mut tx, user.id, user.org_role).await?;
    // Now that they're active, the groups required of them (Gacrux).
    required_groups::join_required(&mut tx, user.id, user.id, meta.ip).await?;
    sqlx::query("update invites set accepted_at = now() where id = $1")
        .bind(invite.id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(user.id),
            action: Action::InviteAccepted,
            target_id: Some(invite.id),
            details: json!({"orgRole": invite.org_role.as_str()}),
            ip: meta.ip,
        },
    )
    .await?;
    let session_token = session::create(&mut tx, user.id, request.client, &meta).await?;
    tx.commit().await?;
    state.realtime().wake();

    Ok(session::signed_in(
        StatusCode::CREATED,
        user,
        request.client,
        session_token,
        &meta,
    ))
}

/// Makes the invited person `person` an active account, as `new` says, with a local identity
/// and its password. `EmailTaken` if they're no longer an invited person.
async fn activate_invited_person(
    conn: &mut PgConnection,
    person: Uuid,
    new: NewLocalUser<'_>,
) -> Result<User, CreateUserError> {
    let activated = sqlx::query_as::<_, User>(concat!(
        "update users as u set display_name = $2, org_role = $3, status = 'active', \
             created_at = now(), updated_at = now() \
         where u.id = $1 and u.status = 'invited' returning ",
        user_columns!()
    ))
    .bind(person)
    .bind(new.display_name)
    .bind(new.org_role.as_str())
    .fetch_optional(&mut *conn)
    .await?;
    let Some(user) = activated else {
        return Err(CreateUserError::EmailTaken);
    };
    users::add_local_sign_in(conn, user.id, new.password_hash).await?;
    Ok(user)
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
