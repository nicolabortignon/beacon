//! Errors as RFC 9457 problem details (`application/problem+json`), with Beacon's `code`
//! extension: a stable, machine-readable snake_case string that clients switch on.

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};

use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Serialize, Serializer};
use time::OffsetDateTime;
use utoipa::ToSchema;

/// An RFC 9457 problem details response.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[schema(as = ApiProblem)]
pub struct Problem {
    /// URI identifying the kind of problem: `about:blank`, since `code` names the kind.
    #[serde(rename = "type")]
    #[schema(value_type = String, example = "about:blank")]
    kind: &'static str,
    /// Short summary of the kind of problem.
    #[schema(value_type = String, example = "Unauthorized")]
    title: &'static str,
    /// The HTTP status code.
    #[serde(serialize_with = "status_as_number")]
    #[schema(value_type = u16, example = 401)]
    status: StatusCode,
    /// What went wrong in this case, for people.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    detail: Option<String>,
    /// What went wrong, for programs.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    code: Option<ErrorCode>,
    /// Which fields were rejected and why (with `validation_failed` and `weak_password`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    errors: Option<Vec<FieldError>>,
}

/// The kinds of problems clients handle, as the `code` member of a problem.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = ApiErrorCode)]
pub enum ErrorCode {
    /// Not signed in, or the session has ended.
    Unauthorized,
    /// The session ended because the password was changed (on another device, or with a reset
    /// link): sign in again with the new password. Handle it as `unauthorized`.
    PasswordChanged,
    /// The email or password is wrong (one message for both, by design).
    InvalidCredentials,
    /// The organisation hasn't been set up yet.
    SetupRequired,
    /// Setup has already been completed.
    SetupCompleted,
    /// The setup token is wrong or has been replaced.
    InvalidSetupToken,
    /// The invite doesn't exist, was revoked or has been used.
    InviteInvalid,
    /// The invite has expired.
    InviteExpired,
    /// The password reset link doesn't exist, has expired, was used or revoked, or its issuer may
    /// no longer create it: one answer for all of them.
    ResetLinkInvalid,
    /// The password doesn't meet the password rules.
    WeakPassword,
    /// An account or a pending invite already uses this email.
    EmailTaken,
    /// Signed in, but not allowed to do this.
    Forbidden,
    /// No such resource.
    NotFound,
    /// Too many attempts; retry after the `Retry-After` header's seconds.
    RateLimited,
    /// The request is malformed or has invalid fields; see `errors`.
    ValidationFailed,
    /// The group is archived: it can be read, but nobody can post in it, edit its posts or
    /// join it until it's unarchived.
    GroupArchived,
    /// The group would be left without an admin.
    LastAdmin,
    /// The company group doesn't allow this: everyone stays in it, it stays open and
    /// unarchived, and its roles follow organisation roles.
    CompanyGroup,
    /// The group has posts, so it can't become less private.
    PrivacyWidening,
    /// The group already has the most pinned posts it can have.
    PinLimit,
    /// The poll is closed: it takes no more votes.
    PollClosed,
    /// The upload is larger than the server allows (`BEACON_UPLOAD_MAX_MB`).
    UploadTooLarge,
    /// The server's media storage is nearly full, so it takes no uploads.
    StorageFull,
    /// The server is too busy to do this now; retry after the `Retry-After` header's seconds.
    Busy,
    /// Sample data is being added or removed: wait for that to finish.
    SampleDataBusy,
    /// Sample data is already there: remove it before adding more.
    SampleDataExists,
    /// The post is already an announcement (live or ended).
    AnnouncementExists,
    /// The organisation has the most live announcements it can have: end one first.
    AnnouncementLimit,
    /// The announcement has ended: it's no longer pinned and takes no more acknowledgements.
    AnnouncementEnded,
    /// The organisation would be left without an active owner: make someone else an owner
    /// first.
    LastOwner,
    /// The person has saved the most posts Beacon keeps: remove some from Saved first.
    SavedLimit,
    /// A moderator removed this content: show that it was removed, not what it said.
    ContentRemoved,
    /// The reports were already decided (dismissed, or the content removed).
    CaseResolved,
    /// The organisation requires this group: the people it's required for can't leave it or be
    /// removed, and it can't be archived, until an owner or admin stops requiring it.
    RequiredGroup,
}

/// One rejected field of a request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct FieldError {
    /// The field, as a dotted path in the request (`owner.email`), or the query parameter.
    #[schema(example = "displayName")]
    pub field: String,
    /// Why it was rejected.
    #[schema(example = "Enter a name of up to 100 characters.")]
    pub message: String,
}

impl FieldError {
    pub fn new(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            field: field.into(),
            message: message.into(),
        }
    }
}

impl Problem {
    /// A problem that the status code fully describes (`type` is `about:blank`).
    pub fn from_status(status: StatusCode) -> Self {
        Self {
            kind: "about:blank",
            title: status.canonical_reason().unwrap_or("Error"),
            status,
            detail: None,
            code: None,
            errors: None,
        }
    }

    /// Replaces the status phrase with a clearer summary of the kind of problem.
    pub fn with_title(mut self, title: &'static str) -> Self {
        self.title = title;
        self
    }

    /// Adds a human-readable explanation of this occurrence.
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// Adds the machine-readable kind of problem.
    pub fn with_code(mut self, code: ErrorCode) -> Self {
        self.code = Some(code);
        self
    }

    /// Adds the fields that were rejected.
    pub fn with_errors(mut self, errors: Vec<FieldError>) -> Self {
        self.errors = Some(errors);
        self
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let mut response = (self.status, Json(self)).into_response();
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        response
    }
}

fn status_as_number<S: Serializer>(status: &StatusCode, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_u16(status.as_u16())
}

/// For `/api` paths that match no endpoint.
pub(crate) async fn not_found() -> Problem {
    Problem::from_status(StatusCode::NOT_FOUND).with_detail("No API endpoint matches this path.")
}

/// For endpoints called with a method they don't support.
pub(crate) async fn method_not_allowed() -> Problem {
    Problem::from_status(StatusCode::METHOD_NOT_ALLOWED)
        .with_detail("This endpoint doesn't support the request method.")
}

/// Why an API request failed. Each variant answers with a problem; server-side failures are
/// logged without request data.
#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    /// Not signed in. `clear_cookie` removes a session cookie that no longer works.
    #[error("not signed in")]
    Unauthorized { clear_cookie: bool },
    /// Not signed in any more: a password change or reset ended the session. As `Unauthorized`.
    #[error("signed out by a password change")]
    PasswordChanged { clear_cookie: bool },
    #[error("invalid credentials")]
    InvalidCredentials,
    #[error("setup required")]
    SetupRequired,
    #[error("setup completed")]
    SetupCompleted,
    #[error("invalid setup token")]
    InvalidSetupToken,
    #[error("invite invalid")]
    InviteInvalid,
    #[error("invite expired")]
    InviteExpired,
    #[error("reset link invalid")]
    ResetLinkInvalid,
    #[error("weak password")]
    WeakPassword(FieldError),
    #[error("email taken")]
    EmailTaken(&'static str),
    #[error("forbidden")]
    Forbidden(&'static str),
    #[error("not found")]
    NotFound,
    #[error("rate limited")]
    RateLimited { retry_after_secs: u64 },
    /// Too much at once from one person: 429 `rate_limited` with its own detail, and a
    /// `Retry-After` of `retry_after_secs`.
    #[error("throttled: {detail}")]
    Throttled {
        detail: &'static str,
        retry_after_secs: u64,
    },
    #[error("validation failed")]
    Validation(Vec<FieldError>),
    #[error("group archived")]
    GroupArchived,
    #[error("last admin")]
    LastAdmin,
    #[error("company group")]
    CompanyGroup(&'static str),
    #[error("privacy widening")]
    PrivacyWidening,
    #[error("pin limit")]
    PinLimit,
    #[error("poll closed")]
    PollClosed,
    #[error("upload too large")]
    UploadTooLarge,
    #[error("storage full")]
    StorageFull,
    #[error("sample data busy")]
    SampleDataBusy,
    #[error("sample data exists")]
    SampleDataExists,
    #[error("announcement exists")]
    AnnouncementExists,
    #[error("announcement limit")]
    AnnouncementLimit,
    #[error("announcement ended")]
    AnnouncementEnded,
    #[error("last owner")]
    LastOwner,
    #[error("saved limit")]
    SavedLimit,
    /// A moderator removed it: 410 `content_removed`, saying what it was (`post`).
    #[error("content removed")]
    ContentRemoved(&'static str),
    #[error("case resolved")]
    CaseResolved,
    #[error("required group")]
    RequiredGroup(&'static str),
    #[error("unsupported media type")]
    UnsupportedMediaType,
    /// The request couldn't be read, such as a body over the size limit.
    #[error("rejected: {detail}")]
    Rejected { status: StatusCode, detail: String },
    /// The server is too busy to do this now: 503, with a `Retry-After` of `retry_after_secs`.
    #[error("busy: {detail}")]
    Busy {
        detail: &'static str,
        retry_after_secs: u64,
    },
    /// The database isn't connected yet.
    #[error("database unavailable")]
    Unavailable,
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl ApiError {
    /// A single invalid field.
    pub fn invalid(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Validation(vec![FieldError::new(field, message)])
    }

    /// Everything wrong with a form that sets a password, in one answer: `weak_password` when
    /// the password is the only problem, otherwise `validation_failed` listing every field,
    /// the password included. `None` when nothing is wrong.
    pub fn form(mut errors: Vec<FieldError>, password: Option<FieldError>) -> Option<Self> {
        match password {
            Some(password) if errors.is_empty() => Some(Self::WeakPassword(password)),
            password => {
                errors.extend(password);
                (!errors.is_empty()).then_some(Self::Validation(errors))
            }
        }
    }

    /// The problem this error answers with.
    pub fn problem(&self) -> Problem {
        use ErrorCode as C;
        let problem = |status, code| Problem::from_status(status).with_code(code);
        match self {
            Self::Unauthorized { .. } => problem(StatusCode::UNAUTHORIZED, C::Unauthorized)
                .with_detail("Sign in to continue."),
            Self::PasswordChanged { .. } => problem(StatusCode::UNAUTHORIZED, C::PasswordChanged)
                .with_detail("Your password was changed. Sign in again."),
            Self::InvalidCredentials => problem(StatusCode::UNAUTHORIZED, C::InvalidCredentials)
                .with_detail("The email or password is incorrect."),
            Self::SetupRequired => problem(StatusCode::CONFLICT, C::SetupRequired)
                .with_detail("This Beacon hasn't been set up yet."),
            Self::SetupCompleted => problem(StatusCode::CONFLICT, C::SetupCompleted)
                .with_detail("This Beacon has already been set up."),
            Self::InvalidSetupToken => problem(StatusCode::FORBIDDEN, C::InvalidSetupToken)
                .with_detail(
                    "The setup token is incorrect or has been replaced. Use the latest token \
                     from the server log, or run `beacon-server setup-token` for a new one.",
                ),
            Self::InviteInvalid => problem(StatusCode::NOT_FOUND, C::InviteInvalid)
                .with_detail("This invite link isn't valid. It may have been used or revoked."),
            Self::InviteExpired => problem(StatusCode::GONE, C::InviteExpired)
                .with_detail("This invite link has expired. Ask for a new one."),
            Self::ResetLinkInvalid => problem(StatusCode::NOT_FOUND, C::ResetLinkInvalid)
                .with_detail(
                    "This link has expired or was already used. Ask an admin for a new one.",
                ),
            Self::WeakPassword(error) => problem(StatusCode::UNPROCESSABLE_ENTITY, C::WeakPassword)
                .with_detail(error.message.clone())
                .with_errors(vec![error.clone()]),
            Self::EmailTaken(detail) => {
                problem(StatusCode::CONFLICT, C::EmailTaken).with_detail(*detail)
            }
            Self::Forbidden(detail) => {
                problem(StatusCode::FORBIDDEN, C::Forbidden).with_detail(*detail)
            }
            Self::NotFound => problem(StatusCode::NOT_FOUND, C::NotFound)
                .with_detail("There's nothing here, or you can't see it."),
            Self::RateLimited { retry_after_secs } => {
                problem(StatusCode::TOO_MANY_REQUESTS, C::RateLimited).with_detail(format!(
                    "Too many attempts. Try again in {retry_after_secs} seconds."
                ))
            }
            Self::Throttled { detail, .. } => {
                problem(StatusCode::TOO_MANY_REQUESTS, C::RateLimited).with_detail(*detail)
            }
            Self::Validation(errors) => {
                problem(StatusCode::UNPROCESSABLE_ENTITY, C::ValidationFailed)
                    .with_detail("Some fields need attention.")
                    .with_errors(errors.clone())
            }
            Self::GroupArchived => problem(StatusCode::CONFLICT, C::GroupArchived).with_detail(
                "This group is archived. Nobody can post in it, edit its posts or join it until \
                 it's unarchived.",
            ),
            Self::LastAdmin => problem(StatusCode::CONFLICT, C::LastAdmin)
                .with_detail("A group needs at least one admin. Make someone else an admin first."),
            Self::CompanyGroup(detail) => {
                problem(StatusCode::CONFLICT, C::CompanyGroup).with_detail(*detail)
            }
            Self::PrivacyWidening => problem(StatusCode::CONFLICT, C::PrivacyWidening).with_detail(
                "This group has posts, so it can't become less private: they were written for \
                 a smaller audience.",
            ),
            Self::PinLimit => problem(StatusCode::CONFLICT, C::PinLimit)
                .with_detail("A group can have at most 3 pinned posts. Unpin one first."),
            Self::PollClosed => problem(StatusCode::CONFLICT, C::PollClosed)
                .with_detail("This poll is closed, so it takes no more votes."),
            Self::UploadTooLarge => problem(StatusCode::PAYLOAD_TOO_LARGE, C::UploadTooLarge)
                .with_detail("This file is larger than this server accepts."),
            Self::StorageFull => problem(StatusCode::INSUFFICIENT_STORAGE, C::StorageFull)
                .with_detail(
                    "The server is running out of space, so it can't take uploads right now. \
                     Try again later, or tell an administrator.",
                ),
            Self::SampleDataBusy => problem(StatusCode::CONFLICT, C::SampleDataBusy).with_detail(
                "Sample data is being added or removed. Wait for that to finish, then try again.",
            ),
            Self::SampleDataExists => problem(StatusCode::CONFLICT, C::SampleDataExists)
                .with_detail("Sample data is already there. Remove it before adding more."),
            Self::AnnouncementExists => problem(StatusCode::CONFLICT, C::AnnouncementExists)
                .with_detail(
                    "This post is already an announcement. Un-publish it first to publish it \
                     again.",
                ),
            Self::AnnouncementLimit => problem(StatusCode::CONFLICT, C::AnnouncementLimit)
                .with_detail("There can be at most 3 live announcements at once. End one first."),
            Self::AnnouncementEnded => problem(StatusCode::CONFLICT, C::AnnouncementEnded)
                .with_detail(
                    "This announcement has ended, so it's no longer pinned and needs no \
                     acknowledgement.",
                ),
            Self::LastOwner => problem(StatusCode::CONFLICT, C::LastOwner).with_detail(
                "The organisation needs at least one owner. Make someone else an owner first.",
            ),
            Self::RequiredGroup(detail) => {
                problem(StatusCode::CONFLICT, C::RequiredGroup).with_detail(*detail)
            }
            Self::SavedLimit => problem(StatusCode::CONFLICT, C::SavedLimit).with_detail(
                "You've saved 5,000 posts, the most Beacon keeps. Remove some from Saved first.",
            ),
            Self::ContentRemoved(what) => problem(StatusCode::GONE, C::ContentRemoved)
                .with_detail(format!("A moderator removed this {what}.")),
            Self::CaseResolved => problem(StatusCode::CONFLICT, C::CaseResolved).with_detail(
                "These reports have already been decided. Refresh to see what was decided.",
            ),
            Self::UnsupportedMediaType => Problem::from_status(StatusCode::UNSUPPORTED_MEDIA_TYPE)
                .with_detail(
                    "Send the request body as JSON, with `Content-Type: application/json`.",
                ),
            Self::Rejected { status, detail } => {
                Problem::from_status(*status).with_detail(detail.clone())
            }
            Self::Busy { detail, .. } => {
                problem(StatusCode::SERVICE_UNAVAILABLE, C::Busy).with_detail(*detail)
            }
            Self::Unavailable => Problem::from_status(StatusCode::SERVICE_UNAVAILABLE)
                .with_detail("The database isn't available yet. Try again shortly."),
            Self::Internal(_) => Problem::from_status(StatusCode::INTERNAL_SERVER_ERROR)
                .with_detail("Something went wrong on the server. Try again."),
        }
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        match error {
            sqlx::Error::PoolTimedOut => Self::pool_ran_dry(),
            error => Self::Internal(anyhow::Error::new(error)),
        }
    }
}

/// Seconds between warnings about a database pool that ran dry.
const DRY_POOL_LOG_EVERY: i64 = 10;

/// Counts the requests refused because the database pool ran dry, so an episode is logged once,
/// then at most every [`DRY_POOL_LOG_EVERY`] seconds with how many were refused, rather than once
/// per request while it lasts.
struct DryPool {
    /// When it was last logged, in Unix seconds.
    logged_at: AtomicI64,
    /// Refused since then.
    refused: AtomicU64,
}

impl DryPool {
    const fn new() -> Self {
        Self {
            logged_at: AtomicI64::new(0),
            refused: AtomicU64::new(0),
        }
    }

    /// Counts a refusal at `now` (Unix seconds). Returns how many to report when it's time to
    /// log, this one included.
    fn refused(&self, now: i64) -> Option<u64> {
        self.refused.fetch_add(1, Ordering::Relaxed);
        let logged_at = self.logged_at.load(Ordering::Relaxed);
        if now.saturating_sub(logged_at) < DRY_POOL_LOG_EVERY {
            return None;
        }
        self.logged_at
            .compare_exchange(logged_at, now, Ordering::Relaxed, Ordering::Relaxed)
            .ok()?;
        Some(self.refused.swap(0, Ordering::Relaxed))
    }
}

impl Default for DryPool {
    fn default() -> Self {
        Self::new()
    }
}

static DRY_POOL: DryPool = DryPool::new();

impl ApiError {
    /// `503 busy`: every database connection stayed busy for as long as the pool waits for one
    /// (B4 of the load test). Clients come back after `Retry-After`; the episode is logged once.
    fn pool_ran_dry() -> Self {
        if let Some(refused) = DRY_POOL.refused(OffsetDateTime::now_utc().unix_timestamp()) {
            tracing::warn!(
                refused,
                "the database pool ran dry: requests answer 503 busy until connections free up"
            );
        }
        Self::Busy {
            detail: "The server is busy. Try again in a few seconds.",
            retry_after_secs: 5,
        }
    }
}

/// Whether `error` comes from the database pool running dry (`PoolTimedOut`) anywhere in its
/// chain.
fn ran_dry(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        matches!(
            cause.downcast_ref::<sqlx::Error>(),
            Some(sqlx::Error::PoolTimedOut)
        )
    })
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let this = match self {
            Self::Internal(error) if ran_dry(&error) => Self::pool_ran_dry(),
            other => other,
        };
        if let Self::Internal(error) = &this {
            tracing::error!(error = format!("{error:#}"), "request failed");
        }
        let mut response = this.problem().into_response();
        let headers = response.headers_mut();
        match this {
            Self::RateLimited { retry_after_secs }
            | Self::Throttled {
                retry_after_secs, ..
            }
            | Self::Busy {
                retry_after_secs, ..
            } => {
                headers.insert(header::RETRY_AFTER, HeaderValue::from(retry_after_secs));
            }
            Self::Unauthorized { clear_cookie: true }
            | Self::PasswordChanged { clear_cookie: true } => {
                for cookie in crate::auth::session::clear_cookie_headers() {
                    headers.append(header::SET_COOKIE, cookie);
                }
            }
            _ => {}
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn json(response: Response) -> serde_json::Value {
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn problems_carry_a_snake_case_code() {
        let response = ApiError::InvalidCredentials.into_response();

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "application/problem+json"
        );
        assert_eq!(
            json(response).await,
            serde_json::json!({
                "type": "about:blank",
                "title": "Unauthorized",
                "status": 401,
                "detail": "The email or password is incorrect.",
                "code": "invalid_credentials",
            })
        );
    }

    #[tokio::test]
    async fn validation_failures_list_the_fields() {
        let response =
            ApiError::invalid("owner.email", "Enter a valid email address.").into_response();

        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body = json(response).await;
        assert_eq!(body["code"], "validation_failed");
        assert_eq!(
            body["errors"],
            serde_json::json!([{"field": "owner.email", "message": "Enter a valid email address."}])
        );
    }

    #[test]
    fn a_weak_password_alone_is_weak_password_otherwise_everything_is_listed() {
        let password = || Some(FieldError::new("password", "Use at least 12 characters."));
        let name = || vec![FieldError::new("displayName", "This can't be empty.")];

        assert!(ApiError::form(Vec::new(), None).is_none());
        assert!(matches!(
            ApiError::form(Vec::new(), password()),
            Some(ApiError::WeakPassword(_))
        ));
        match ApiError::form(name(), password()) {
            Some(ApiError::Validation(errors)) => {
                let fields: Vec<&str> = errors.iter().map(|error| error.field.as_str()).collect();
                assert_eq!(fields, ["displayName", "password"]);
            }
            other => panic!("expected validation_failed, got {other:?}"),
        }
        assert!(matches!(
            ApiError::form(name(), None),
            Some(ApiError::Validation(_))
        ));
    }

    #[test]
    fn closed_polls_and_refused_uploads_have_their_own_status_and_code() {
        for (error, status, code) in [
            (ApiError::PollClosed, StatusCode::CONFLICT, "poll_closed"),
            (
                ApiError::UploadTooLarge,
                StatusCode::PAYLOAD_TOO_LARGE,
                "upload_too_large",
            ),
            (
                ApiError::StorageFull,
                StatusCode::INSUFFICIENT_STORAGE,
                "storage_full",
            ),
        ] {
            let problem = serde_json::to_value(error.problem()).unwrap();

            assert_eq!(problem["status"], status.as_u16(), "{code}");
            assert_eq!(problem["code"], code);
            assert!(problem["detail"].is_string(), "{code}");
        }
    }

    #[tokio::test]
    async fn rate_limits_say_when_to_retry() {
        let response = ApiError::RateLimited {
            retry_after_secs: 42,
        }
        .into_response();

        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(response.headers()[header::RETRY_AFTER], "42");
        assert_eq!(json(response).await["code"], "rate_limited");
    }

    #[tokio::test]
    async fn a_busy_server_says_when_to_retry() {
        let response = ApiError::Busy {
            detail: "Too busy.",
            retry_after_secs: 30,
        }
        .into_response();

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()[header::RETRY_AFTER], "30");
        let body = json(response).await;
        assert_eq!(body["detail"], "Too busy.");
        assert_eq!(body["code"], "busy");
    }

    /// A database pool that ran dry (B4 of the load test) is `503 busy` with `Retry-After`,
    /// whether it arrives as the `sqlx::Error` itself or inside another error's chain.
    #[tokio::test]
    async fn a_pool_that_ran_dry_is_busy_not_a_failure() {
        let direct = ApiError::from(sqlx::Error::PoolTimedOut).into_response();
        let wrapped = ApiError::Internal(
            anyhow::Error::new(sqlx::Error::PoolTimedOut).context("loading the feed"),
        )
        .into_response();

        for response in [direct, wrapped] {
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(response.headers()[header::RETRY_AFTER], "5");
            let body = json(response).await;
            assert_eq!(body["code"], "busy");
            assert!(!body["detail"].as_str().unwrap().is_empty(), "{body}");
        }
    }

    /// Only the first refusal of an episode is logged, then at most one every 10 seconds,
    /// saying how many there were.
    #[test]
    fn a_dry_pool_is_logged_once_per_episode() {
        let dry = DryPool::default();

        assert_eq!(dry.refused(1_000), Some(1));
        assert_eq!(dry.refused(1_001), None);
        assert_eq!(dry.refused(1_009), None);
        assert_eq!(dry.refused(1_010), Some(3));
        assert_eq!(dry.refused(1_011), None);
    }

    #[tokio::test]
    async fn internal_errors_reveal_nothing() {
        let response = ApiError::Internal(anyhow::anyhow!("relation \"secrets\" does not exist"))
            .into_response();

        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let body = json(response).await;
        assert!(!body.to_string().contains("secrets"), "{body}");
        assert_eq!(body.get("code"), None);
    }

    #[tokio::test]
    async fn an_unusable_session_cookie_is_cleared() {
        let stale = ApiError::Unauthorized { clear_cookie: true }.into_response();
        let missing = ApiError::Unauthorized {
            clear_cookie: false,
        }
        .into_response();

        let cleared: Vec<&str> = stale
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|cookie| cookie.to_str().unwrap())
            .collect();
        assert_eq!(cleared.len(), 2, "{cleared:?}");
        assert!(cleared[0].starts_with("beacon_session=;"), "{cleared:?}");
        assert!(
            cleared[1].starts_with("__Host-beacon_session=;") && cleared[1].ends_with("; Secure"),
            "{cleared:?}"
        );
        assert!(
            cleared.iter().all(|cookie| cookie.contains("Max-Age=0")),
            "{cleared:?}"
        );
        assert_eq!(missing.headers().get(header::SET_COOKIE), None);
    }
}
