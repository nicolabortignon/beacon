//! Sessions: issuing them at sign-in, recognising them on each request (the session cookie for
//! web, a bearer token for mobile), sliding expiry and the signed-in response.
//!
//! Over HTTPS the cookie is `__Host-beacon_session`: browsers accept a cookie with that prefix
//! only from a secure page of this very host, for the whole site, so no other host of the domain
//! and no plain-HTTP page can plant or overwrite it, and only that name is read. Over plain HTTP
//! (development, a LAN-only staging server) it's `beacon_session`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Json;
use axum::extract::{FromRequestParts, Request};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{AppendHeaders, IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use super::csrf;
use super::token::{self, Token};
use crate::AppState;
use crate::http::{ApiError, RequestMeta};
use crate::users::{User, user_columns};

/// Name of the web session cookie over plain HTTP.
pub const COOKIE_NAME: &str = "beacon_session";
/// Name of the web session cookie over HTTPS.
pub const SECURE_COOKIE_NAME: &str = "__Host-beacon_session";
/// Web sessions end after 30 days without use.
pub const WEB_LIFETIME: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Mobile sessions end after 90 days without use.
pub const MOBILE_LIFETIME: Duration = Duration::from_secs(90 * 24 * 60 * 60);
/// Web sessions end 90 days after they began, however much they're used.
pub const WEB_MAX_AGE: Duration = Duration::from_secs(90 * 24 * 60 * 60);
/// Mobile sessions end 180 days after they began, however much they're used.
pub const MOBILE_MAX_AGE: Duration = Duration::from_secs(180 * 24 * 60 * 60);
/// How long after a password change gives a session a new token a request with the old one is
/// answered without clearing the cookie: it was on its way when the new cookie arrived.
pub const REPLACED_TOKEN_GRACE: Duration = Duration::from_secs(60);
/// `last_seen_at` (and with it the expiry) is refreshed at most this often.
const REFRESH_EVERY: Duration = Duration::from_secs(60);
/// How often ended sessions are pruned.
const PRUNE_EVERY: Duration = Duration::from_secs(60 * 60);

/// The kind of app a session belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ClientKind {
    /// The web app: an HttpOnly session cookie.
    Web,
    /// The iOS and Android apps: a bearer token.
    Mobile,
}

impl ClientKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::Mobile => "mobile",
        }
    }

    /// How long a session lasts without use.
    pub fn lifetime(self) -> Duration {
        match self {
            Self::Web => WEB_LIFETIME,
            Self::Mobile => MOBILE_LIFETIME,
        }
    }

    /// How long a session lasts after it began, however much it's used.
    pub fn max_age(self) -> Duration {
        match self {
            Self::Web => WEB_MAX_AGE,
            Self::Mobile => MOBILE_MAX_AGE,
        }
    }

    fn lifetime_days(self) -> i32 {
        days(self.lifetime())
    }

    fn max_age_days(self) -> i32 {
        days(self.max_age())
    }
}

fn days(duration: Duration) -> i32 {
    i32::try_from(duration.as_secs() / 86_400).expect("lifetimes are a few days")
}

/// SQL: whether the session `$s` (a table alias, as a string literal) can still be used: not
/// revoked, not expired, and younger than its client's [`ClientKind::max_age`] (which
/// `expires_at` never passes, but a row from before the cap might). Every query that treats a
/// session as live uses it, so they agree with the session extractor.
macro_rules! sql_session_live {
    ($s:literal) => {
        concat!(
            $s,
            ".revoked_at is null and ",
            $s,
            ".expires_at > now() and ",
            $s,
            ".created_at > now() - ",
            $crate::auth::session::sql_session_max_age!($s)
        )
    };
}
pub(crate) use sql_session_live;

/// SQL: the [`ClientKind::max_age`] of the session `$s`, as an interval.
macro_rules! sql_session_max_age {
    ($s:literal) => {
        concat!(
            "case ",
            $s,
            ".client when 'web' then interval '90 days' else interval '180 days' end"
        )
    };
}
pub(crate) use sql_session_max_age;

impl TryFrom<String> for ClientKind {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "web" => Ok(Self::Web),
            "mobile" => Ok(Self::Mobile),
            _ => Err(format!("unknown client {value:?}")),
        }
    }
}

/// A signed-in device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: Uuid,
    #[sqlx(try_from = "String")]
    pub client: ClientKind,
    /// The browser or app that signed in.
    #[schema(required = true)]
    pub user_agent: Option<String>,
    /// Where the session was last used from.
    #[schema(required = true, example = "192.0.2.10")]
    pub ip: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub last_seen_at: OffsetDateTime,
    /// When the session ends unless it's used before then.
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
    /// True for the session making the request.
    pub current: bool,
}

/// The columns of [`Session`] for a query on `sessions s` with the caller's session ID as `$1`,
/// as a literal for `concat!`.
macro_rules! session_columns {
    () => {
        "s.id, s.client, s.user_agent, host(s.ip) as ip, s.created_at, s.last_seen_at, \
         s.expires_at, s.id = $1 as current"
    };
}
pub(crate) use session_columns;

/// Signed in: the account and, for mobile clients, the session token. Web clients get the
/// HttpOnly session cookie instead.
#[derive(Debug, Serialize, ToSchema)]
pub struct AuthResponse {
    pub user: User,
    /// The bearer token, for mobile clients only.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub token: Option<String>,
}

/// How a request proved who it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Credential {
    Cookie,
    Bearer,
}

impl Credential {
    /// Cookies belong to web sessions and bearer tokens to mobile ones; a token presented the
    /// other way round isn't accepted.
    fn client(self) -> ClientKind {
        match self {
            Self::Cookie => ClientKind::Web,
            Self::Bearer => ClientKind::Mobile,
        }
    }
}

/// A signed-in request: who is calling, and with which session.
///
/// Extracting it answers `401 unauthorized` without a valid session, and `403 forbidden` when an
/// unsafe request authenticated by the cookie doesn't send `X-Beacon-Client: web`. Each use
/// slides the session's expiry (at most once a minute).
#[derive(Debug, Clone)]
pub struct AuthSession {
    pub user: User,
    pub session: Session,
    pub credential: Credential,
    pub db: PgPool,
    pub meta: RequestMeta,
}

impl AuthSession {
    /// Locks the caller's row (`for no key update`, as the people console's `lock_target` does)
    /// until `conn`'s transaction ends, then checks they're still active and this session still
    /// live: `401` if they were deactivated, or the session ended, while the request waited
    /// (`password_changed` if a password change or reset ended it).
    ///
    /// Everything that ends a person's sessions or reset links locks them first: a password
    /// change, signing out their other devices, using a reset link and deactivation. So those
    /// happen one at a time, and never take the same sessions in different orders.
    pub(crate) async fn lock_person(&self, conn: &mut PgConnection) -> Result<(), ApiError> {
        let clear_cookie = self.credential == Credential::Cookie;
        let active: Option<i32> = sqlx::query_scalar(
            "select 1 from users where id = $1 and status = 'active' for no key update",
        )
        .bind(self.user.id)
        .fetch_optional(&mut *conn)
        .await?;
        if active.is_none() {
            return Err(ApiError::Unauthorized { clear_cookie });
        }
        // A statement of its own, so it sees whatever committed while the lock was awaited.
        let (live, reason): (bool, Option<String>) = sqlx::query_as(concat!(
            "select ",
            sql_session_live!("s"),
            ", s.revoked_reason from sessions s where s.id = $1"
        ))
        .bind(self.session.id)
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or((false, None));
        match (live, reason.as_deref()) {
            (true, _) => Ok(()),
            (false, Some("password_changed" | "password_reset")) => {
                Err(ApiError::PasswordChanged { clear_cookie })
            }
            (false, _) => Err(ApiError::Unauthorized { clear_cookie }),
        }
    }
}

#[derive(sqlx::FromRow)]
struct SessionLookup {
    #[sqlx(flatten)]
    user: User,
    session_id: Uuid,
    session_client: String,
    session_user_agent: Option<String>,
    session_ip: Option<String>,
    session_created_at: OffsetDateTime,
    session_last_seen_at: OffsetDateTime,
    session_expires_at: OffsetDateTime,
}

impl FromRequestParts<AppState> for AuthSession {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let meta = RequestMeta::from_parts(parts, state);
        let (presented, credential) = presented_token(&parts.headers, meta.https)?;
        let rejected = ApiError::Unauthorized {
            clear_cookie: credential == Credential::Cookie,
        };
        if credential == Credential::Cookie {
            csrf::require_web_client(&parts.method, &parts.headers)?;
        }
        let db = state.db().cloned().ok_or(ApiError::Unavailable)?;
        let Some(hash) = token::hash_token(presented) else {
            return Err(rejected);
        };
        // Sample people never have a session, and `not u.is_sample` makes sure one wouldn't work.
        let found = sqlx::query_as::<_, SessionLookup>(concat!(
            "select ",
            user_columns!(),
            ", s.id as session_id, s.client as session_client, \
             s.user_agent as session_user_agent, host(s.ip) as session_ip, \
             s.created_at as session_created_at, s.last_seen_at as session_last_seen_at, \
             s.expires_at as session_expires_at \
             from sessions s join users u on u.id = s.user_id \
             where s.token_hash = $1 and ",
            sql_session_live!("s"),
            " and u.status = 'active' and not u.is_sample"
        ))
        .bind(&hash[..])
        .fetch_optional(&db)
        .await?;
        let Some(found) = found else {
            return Err(why_rejected(&db, &hash[..], rejected).await?);
        };
        let client = ClientKind::try_from(found.session_client).map_err(anyhow::Error::msg)?;
        if client != credential.client() {
            return Err(rejected);
        }

        let mut session = Session {
            id: found.session_id,
            client,
            user_agent: found.session_user_agent,
            ip: found.session_ip,
            created_at: found.session_created_at,
            last_seen_at: found.session_last_seen_at,
            expires_at: found.session_expires_at,
            current: true,
        };
        if OffsetDateTime::now_utc() - session.last_seen_at >= REFRESH_EVERY {
            // The expiry slides, but never past the session's cap. Clients send several requests
            // at once (the web app opens Home with six): only one needs to slide the session, so
            // the others skip the row while it's held rather than queue behind it (the load test
            // found them waiting on each other).
            let refreshed = sqlx::query_as::<_, (OffsetDateTime, OffsetDateTime, Option<String>)>(
                "update sessions set last_seen_at = now(), \
                        expires_at = least(now() + make_interval(days => $2), \
                                           created_at + make_interval(days => $4)), \
                        ip = coalesce($3::inet, ip) \
                 where id = (select id from sessions \
                     where id = $1 and last_seen_at <= now() - interval '1 minute' \
                     for no key update skip locked) \
                 returning last_seen_at, expires_at, host(ip)",
            )
            .bind(session.id)
            .bind(client.lifetime_days())
            .bind(meta.ip_text())
            .bind(client.max_age_days())
            .fetch_optional(&db)
            .await?;
            if let Some((last_seen_at, expires_at, ip)) = refreshed {
                (session.last_seen_at, session.expires_at, session.ip) =
                    (last_seen_at, expires_at, ip);
                if credential == Credential::Cookie {
                    // The cookie's lifetime slides with the session's.
                    if let Some(slot) = parts.extensions.get::<CookieSlot>() {
                        slot.set(session_cookie(
                            presented,
                            time_left(session.expires_at),
                            meta.https,
                        ));
                    }
                }
            }
        }

        Ok(Self {
            user: found.user,
            session,
            credential,
            db,
            meta,
        })
    }
}

/// The answer for a token that opens no live session: `password_changed` if a password change or
/// reset ended its session (kept a week after it ended, as every ended session is), so the
/// device can say why; a `401` that leaves the cookie alone if a password change replaced it
/// within [`REPLACED_TOKEN_GRACE`] (the browser holds the new one now); otherwise `rejected`.
async fn why_rejected(db: &PgPool, hash: &[u8], rejected: ApiError) -> Result<ApiError, ApiError> {
    let (by_password, just_replaced): (bool, bool) = sqlx::query_as(concat!(
        "select exists (select 1 from sessions where token_hash = $1 \
                        and revoked_reason in ('password_changed', 'password_reset')), \
                exists (select 1 from sessions s where s.previous_token_hash = $1 \
                        and s.token_replaced_at > now() - make_interval(secs => $2) and ",
        sql_session_live!("s"),
        ")"
    ))
    .bind(hash)
    .bind(REPLACED_TOKEN_GRACE.as_secs_f64())
    .fetch_one(db)
    .await?;
    Ok(match rejected {
        ApiError::Unauthorized { clear_cookie } if by_password => {
            ApiError::PasswordChanged { clear_cookie }
        }
        ApiError::Unauthorized { .. } if just_replaced => ApiError::Unauthorized {
            clear_cookie: false,
        },
        other => other,
    })
}

/// How long until `expires_at`, for a cookie's `Max-Age` (nothing once it's past).
pub(crate) fn time_left(expires_at: OffsetDateTime) -> Duration {
    Duration::try_from(expires_at - OffsetDateTime::now_utc()).unwrap_or_default()
}

/// The token a request presents: a bearer token if there's an `Authorization` header (a
/// malformed one is rejected, never ignored in favour of the cookie), otherwise the session
/// cookie for the scheme the client used (see [`cookie_name`]).
fn presented_token(headers: &HeaderMap, https: bool) -> Result<(&str, Credential), ApiError> {
    if let Some(authorization) = headers.get(header::AUTHORIZATION) {
        let token = authorization
            .to_str()
            .ok()
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, token)| token.trim())
            .ok_or(ApiError::Unauthorized {
                clear_cookie: false,
            })?;
        return Ok((token, Credential::Bearer));
    }
    if let Some(token) = session_cookie_value(headers, cookie_name(https)) {
        return Ok((token, Credential::Cookie));
    }
    // Over HTTPS, a plain `beacon_session` is left from before, or was planted: it doesn't
    // count, and it's cleared so it doesn't linger.
    let leftover = https && session_cookie_value(headers, COOKIE_NAME).is_some();
    Err(ApiError::Unauthorized {
        clear_cookie: leftover,
    })
}

/// The session cookie's name: `__Host-` prefixed over HTTPS, plain otherwise.
fn cookie_name(https: bool) -> &'static str {
    if https {
        SECURE_COOKIE_NAME
    } else {
        COOKIE_NAME
    }
}

/// The value of the cookie called `name`, if the request has one.
fn session_cookie_value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|cookies| cookies.split(';'))
        .filter_map(|cookie| cookie.trim().split_once('='))
        .find(|(cookie, _)| *cookie == name)
        .map(|(_, value)| value.trim_matches('"'))
}

/// `Set-Cookie` for a session token: `Secure` and `__Host-` prefixed over HTTPS.
pub(crate) fn session_cookie(token: &str, lifetime: Duration, https: bool) -> HeaderValue {
    let secure = if https { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{}={token}; Path=/; Max-Age={}; HttpOnly; SameSite=Lax{secure}",
        cookie_name(https),
        lifetime.as_secs()
    ))
    .expect("tokens are base64url")
}

/// `Set-Cookie` headers that remove the session cookie under both its names: over HTTPS one
/// may be left from before Beacon was reached that way. Browsers ignore the `__Host-` one over
/// plain HTTP.
pub(crate) fn clear_cookie_headers() -> [HeaderValue; 2] {
    [
        HeaderValue::from_static("beacon_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"),
        HeaderValue::from_static(
            "__Host-beacon_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
        ),
    ]
}

/// The headers that remove the session cookie, for a response.
pub(crate) fn clear_cookies() -> AppendHeaders<[(header::HeaderName, HeaderValue); 2]> {
    let [plain, secure] = clear_cookie_headers();
    AppendHeaders([(header::SET_COOKIE, plain), (header::SET_COOKIE, secure)])
}

/// Somewhere for the session extractor to leave a refreshed cookie for the response.
#[derive(Debug, Clone, Default)]
pub(crate) struct CookieSlot(Arc<Mutex<Option<HeaderValue>>>);

impl CookieSlot {
    fn set(&self, cookie: HeaderValue) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(cookie);
    }

    fn take(&self) -> Option<HeaderValue> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }
}

/// Middleware: adds the cookie refreshed by the session extractor to the response, unless the
/// handler set a session cookie itself (signing in or out).
pub(crate) async fn refresh_cookie(mut request: Request, next: Next) -> Response {
    let slot = CookieSlot::default();
    request.extensions_mut().insert(slot.clone());
    let mut response = next.run(request).await;
    if let Some(cookie) = slot.take()
        && !response.headers().contains_key(header::SET_COOKIE)
    {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

/// Starts a session for `user_id`, returning its token. The token is shown once, to the
/// client; only its hash is kept.
pub(crate) async fn create(
    conn: &mut PgConnection,
    user_id: Uuid,
    client: ClientKind,
    meta: &RequestMeta,
) -> Result<Token, sqlx::Error> {
    let token = Token::generate();
    sqlx::query(
        "insert into sessions (id, user_id, token_hash, client, user_agent, ip, expires_at) \
         values ($1, $2, $3, $4, $5, $6::inet, now() + make_interval(days => $7))",
    )
    .bind(Uuid::now_v7())
    .bind(user_id)
    .bind(&token.hash()[..])
    .bind(client.as_str())
    .bind(meta.user_agent.as_deref())
    .bind(meta.ip_text())
    .bind(client.lifetime_days())
    .execute(conn)
    .await?;
    Ok(token)
}

/// Deletes sessions that expired, reached their cap or were revoked more than a week ago (kept
/// that long so a device signed out by a password change can be told so), and password reset
/// links that were used, revoked or expired as long ago. Returns how many rows went.
pub async fn prune(db: &PgPool) -> Result<u64, sqlx::Error> {
    let sessions = sqlx::query(concat!(
        "delete from sessions s \
         where s.expires_at < now() - interval '7 days' \
            or s.revoked_at < now() - interval '7 days' \
            or s.created_at < now() - interval '7 days' - ",
        sql_session_max_age!("s")
    ))
    .execute(db)
    .await?;
    let links = sqlx::query(
        "delete from password_resets \
         where expires_at < now() - interval '7 days' or used_at < now() - interval '7 days' \
            or revoked_at < now() - interval '7 days'",
    )
    .execute(db)
    .await?;
    Ok(sessions.rows_affected() + links.rows_affected())
}

/// Prunes ended sessions now and then every hour, until the task is aborted.
pub async fn prune_periodically(db: PgPool) {
    let mut every_hour = tokio::time::interval(PRUNE_EVERY);
    loop {
        every_hour.tick().await;
        match prune(&db).await {
            Ok(0) => {}
            Ok(pruned) => tracing::info!(pruned, "pruned ended sessions"),
            Err(error) => tracing::warn!(%error, "can't prune ended sessions"),
        }
    }
}

/// The response to signing in (setup, sign-in, accepting an invite): the account, plus the
/// session cookie for web clients or the token for mobile ones. Never cached.
pub(crate) fn signed_in(
    status: StatusCode,
    user: User,
    client: ClientKind,
    token: Token,
    meta: &RequestMeta,
) -> Response {
    let no_store = (header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    match client {
        ClientKind::Web => {
            let cookie = session_cookie(token.as_str(), WEB_LIFETIME, meta.https);
            let body = AuthResponse { user, token: None };
            (status, [no_store, (header::SET_COOKIE, cookie)], Json(body)).into_response()
        }
        ClientKind::Mobile => {
            let body = AuthResponse {
                user,
                token: Some(token.into_string()),
            };
            (status, [no_store], Json(body)).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(header::HeaderName, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.append(name.clone(), HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    #[test]
    fn the_session_cookie_is_found_among_others() {
        let headers = headers(&[
            (header::COOKIE, "theme=dark"),
            (header::COOKIE, "lang=en; beacon_session=abc_123-x; other=1"),
        ]);

        assert_eq!(
            session_cookie_value(&headers, COOKIE_NAME),
            Some("abc_123-x")
        );
        assert_eq!(
            presented_token(&headers, false).unwrap(),
            ("abc_123-x", Credential::Cookie)
        );
    }

    #[test]
    fn similarly_named_cookies_are_not_the_session() {
        let headers = headers(&[(header::COOKIE, "xbeacon_session=a; beacon_session_old=b")]);

        assert_eq!(session_cookie_value(&headers, COOKIE_NAME), None);
    }

    #[test]
    fn over_https_only_the_host_prefixed_cookie_counts() {
        let plain = headers(&[(header::COOKIE, "beacon_session=planted")]);
        let both = headers(&[(
            header::COOKIE,
            "beacon_session=planted; __Host-beacon_session=real",
        )]);

        assert!(matches!(
            presented_token(&plain, true),
            Err(ApiError::Unauthorized { clear_cookie: true })
        ));
        assert!(
            matches!(
                presented_token(&HeaderMap::new(), true),
                Err(ApiError::Unauthorized {
                    clear_cookie: false
                })
            ),
            "nothing to clear"
        );
        assert_eq!(
            presented_token(&both, true).unwrap(),
            ("real", Credential::Cookie)
        );
        assert_eq!(
            presented_token(&both, false).unwrap(),
            ("planted", Credential::Cookie),
            "over plain HTTP there is no prefix"
        );
    }

    #[test]
    fn a_bearer_token_takes_precedence_over_the_cookie() {
        let headers = headers(&[
            (header::AUTHORIZATION, "Bearer tok3n"),
            (header::COOKIE, "beacon_session=cookie"),
        ]);

        assert_eq!(
            presented_token(&headers, false).unwrap(),
            ("tok3n", Credential::Bearer)
        );
    }

    #[test]
    fn a_malformed_authorization_header_is_not_ignored() {
        for value in ["Basic YWRhOnB3", "tok3n", "Bearer"] {
            let headers = headers(&[
                (header::AUTHORIZATION, value),
                (header::COOKIE, "beacon_session=cookie"),
            ]);

            assert!(
                matches!(
                    presented_token(&headers, false),
                    Err(ApiError::Unauthorized {
                        clear_cookie: false
                    })
                ),
                "{value}"
            );
        }
    }

    #[test]
    fn the_sql_cap_is_the_clients_max_age() {
        let sql = sql_session_max_age!("s");
        for client in [ClientKind::Web, ClientKind::Mobile] {
            let interval = format!(
                "when '{}' then interval '{} days'",
                client.as_str(),
                client.max_age_days()
            );
            let otherwise = format!("else interval '{} days'", client.max_age_days());
            assert!(
                sql.contains(&interval)
                    || (client == ClientKind::Mobile && sql.contains(&otherwise)),
                "{client:?}: {sql}"
            );
        }
        assert!(sql_session_live!("s").contains(sql_session_max_age!("s")));
    }

    #[test]
    fn idle_expiry_comes_before_the_cap() {
        for client in [ClientKind::Web, ClientKind::Mobile] {
            assert!(client.lifetime() < client.max_age(), "{client:?}");
        }
    }

    #[test]
    fn session_cookies_are_http_only_and_lax() {
        let cookie = session_cookie("tok3n", WEB_LIFETIME, false);
        let secure = session_cookie("tok3n", WEB_LIFETIME, true);

        assert_eq!(
            cookie,
            "beacon_session=tok3n; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax"
        );
        assert_eq!(
            secure,
            "__Host-beacon_session=tok3n; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure"
        );
    }
}
