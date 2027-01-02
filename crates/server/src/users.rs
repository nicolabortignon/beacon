//! People: accounts, profiles and the directory.

use axum::Json;
use axum::extract::{Path, State};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, ApiQuery, FieldError, Problem};
use crate::photos::PersonPhoto;
use crate::{AppState, validate};

/// An organisation-wide role.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum OrgRole {
    /// Runs the organisation; can do everything, including inviting admins.
    Owner,
    /// Manages people and settings.
    Admin,
    /// Everyone else.
    Member,
}

impl OrgRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }

    /// The role named `name`, if there is one.
    pub fn parse(name: &str) -> Option<Self> {
        [Self::Owner, Self::Admin, Self::Member]
            .into_iter()
            .find(|role| role.as_str() == name)
    }
}

impl TryFrom<String> for OrgRole {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        Self::parse(&value).ok_or_else(|| format!("unknown org role {value:?}"))
    }
}

/// Whether an account can be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum UserStatus {
    Active,
    /// Invited, and hasn't accepted yet: listed only in the admin console, and can't sign in.
    Invited,
    /// Can't sign in; their content stays.
    Deactivated,
}

impl UserStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Invited => "invited",
            Self::Deactivated => "deactivated",
        }
    }

    /// The status named `name`, if there is one.
    pub fn parse(name: &str) -> Option<Self> {
        [Self::Active, Self::Invited, Self::Deactivated]
            .into_iter()
            .find(|status| status.as_str() == name)
    }
}

impl TryFrom<String> for UserStatus {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        Self::parse(&value).ok_or_else(|| format!("unknown user status {value:?}"))
    }
}

/// A person in the organisation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: Uuid,
    #[schema(example = "ada@example.com")]
    pub email: String,
    #[schema(example = "Ada Lovelace")]
    pub display_name: String,
    #[schema(required = true, example = "Analyst")]
    pub job_title: Option<String>,
    #[schema(required = true, example = "Engines")]
    pub department: Option<String>,
    #[schema(required = true, example = "London")]
    pub location: Option<String>,
    #[schema(required = true, example = "she/her")]
    pub pronouns: Option<String>,
    #[schema(required = true)]
    pub bio: Option<String>,
    /// IANA time zone name.
    #[schema(required = true, example = "Europe/London")]
    pub time_zone: Option<String>,
    #[sqlx(try_from = "String")]
    pub org_role: OrgRole,
    #[sqlx(try_from = "String")]
    pub status: UserStatus,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// Their profile photo; `null` without one, when clients show their initials.
    #[sqlx(rename = "photo_media_id")]
    #[schema(required = true)]
    pub photo: Option<PersonPhoto>,
}

/// The columns of [`User`] for a query on `users u`, as a literal for `concat!`, so queries
/// stay static strings.
macro_rules! user_columns {
    () => {
        "u.id, u.email::text as email, u.display_name, u.job_title, u.department, u.location, \
         u.pronouns, u.bio, u.time_zone, u.org_role, u.status, u.created_at, u.photo_media_id"
    };
}
pub(crate) use user_columns;

/// A person as listed in the directory, an invite or a reporting line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct UserSummary {
    pub id: Uuid,
    #[schema(example = "Ada Lovelace")]
    pub display_name: String,
    #[schema(required = true, example = "Analyst")]
    pub job_title: Option<String>,
    #[schema(required = true, example = "Engines")]
    pub department: Option<String>,
    /// Their profile photo; `null` without one, when clients show their initials.
    #[sqlx(rename = "photo_media_id")]
    #[schema(required = true)]
    pub photo: Option<PersonPhoto>,
}

/// A new account that signs in with a password.
pub(crate) struct NewLocalUser<'a> {
    pub email: &'a str,
    pub display_name: &'a str,
    pub org_role: OrgRole,
    pub password_hash: &'a str,
}

/// Why an account couldn't be created.
#[derive(Debug, thiserror::Error)]
pub(crate) enum CreateUserError {
    #[error("an account already uses this email")]
    EmailTaken,
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

/// Creates an active account with a local identity (provider `local`, subject = the user's ID)
/// and its password.
pub(crate) async fn create_local_user(
    conn: &mut PgConnection,
    new: NewLocalUser<'_>,
) -> Result<User, CreateUserError> {
    let id = Uuid::now_v7();
    let inserted = sqlx::query_as::<_, User>(concat!(
        "insert into users as u (id, email, display_name, org_role) \
         values ($1, $2::citext, $3, $4) on conflict (email) do nothing returning ",
        user_columns!()
    ))
    .bind(id)
    .bind(new.email)
    .bind(new.display_name)
    .bind(new.org_role.as_str())
    .fetch_optional(&mut *conn)
    .await?;
    let Some(user) = inserted else {
        return Err(CreateUserError::EmailTaken);
    };
    add_local_sign_in(conn, user.id, new.password_hash).await?;
    Ok(user)
}

/// Gives `user` a local identity (provider `local`, subject = the user's ID) and its password.
pub(crate) async fn add_local_sign_in(
    conn: &mut PgConnection,
    user: Uuid,
    password_hash: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into identities (id, user_id, provider, tenant, subject) \
         values ($1, $2, 'local', '', $3)",
    )
    .bind(Uuid::now_v7())
    .bind(user)
    .bind(user.to_string())
    .execute(&mut *conn)
    .await?;
    sqlx::query("insert into password_credentials (user_id, password_hash) values ($1, $2)")
        .bind(user)
        .bind(password_hash)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// `user`'s organisation role as it is now, if they're active and real (not a sample person):
/// for checks made inside a transaction, after the locks that order changes to people, rather
/// than on the role the session was loaded with.
pub(crate) async fn current_role(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<Option<OrgRole>, ApiError> {
    read_role(
        conn,
        user,
        "select org_role from users where id = $1 and status = 'active' and not is_sample",
    )
    .await
}

/// [`current_role`], holding `user`'s row `for share` until the transaction ends, so that changing
/// their role or status (which locks the row `for no key update`) waits until it commits: what
/// they're allowed stays true until then. Take it before any invite rows, as role changes and
/// deactivation lock the person before the invites they sent.
pub(crate) async fn current_role_held(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<Option<OrgRole>, ApiError> {
    read_role(
        conn,
        user,
        "select org_role from users where id = $1 and status = 'active' and not is_sample \
         for share",
    )
    .await
}

async fn read_role(
    conn: &mut PgConnection,
    user: Uuid,
    sql: &'static str,
) -> Result<Option<OrgRole>, ApiError> {
    let role: Option<String> = sqlx::query_scalar(sql)
        .bind(user)
        .fetch_optional(conn)
        .await?;
    role.map(|role| OrgRole::try_from(role).map_err(|error| anyhow::anyhow!(error).into()))
        .transpose()
}

/// A person's profile: their account plus their reporting line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    #[serde(flatten)]
    pub user: User,
    /// Their manager, if they have one who is active.
    #[schema(required = true)]
    pub manager: Option<UserSummary>,
    /// Active people who report to them, by name.
    pub reports: Vec<UserSummary>,
}

/// A page of the people directory.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserPage {
    pub items: Vec<UserSummary>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Changes to the caller's profile. Fields left out stay as they are; `null` (or an empty
/// string) clears an optional field.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileUpdate {
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = String, example = "Ada Lovelace")]
    pub display_name: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>, example = "Analyst")]
    pub job_title: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>, example = "Engines")]
    pub department: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>, example = "London")]
    pub location: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>, example = "she/her")]
    pub pronouns: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>)]
    pub bio: Option<Option<String>>,
    /// IANA time zone name.
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<String>, example = "Europe/London")]
    pub time_zone: Option<Option<String>>,
}

/// Tells a field sent as `null` (`Some(None)`) from one left out (`None`, via `default`).
pub(crate) fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Update my profile
///
/// Changes the caller's own profile fields and returns the updated account. Changes are
/// audited by field name, never by value.
#[utoipa::path(
    patch,
    path = "/v1/users/me",
    tag = "people",
    operation_id = "updateMyProfile",
    security(("session" = []), ("bearer" = [])),
    request_body = ProfileUpdate,
    responses(
        (status = 200, description = "The updated account.", body = User),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update_me(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(update): ApiJson<ProfileUpdate>,
) -> Result<Json<User>, ApiError> {
    const UNKNOWN_ZONE: &str = "Choose a time zone from the list, such as Europe/London.";
    let mut errors = Vec::new();
    let display_name = patch_field(&mut errors, "displayName", update.display_name, |name| {
        validate::required_line(name, validate::MAX_LINE).map(Some)
    });
    let line = |max| move |value: &str| validate::optional_line(value, max);
    let job_title = patch_field(
        &mut errors,
        "jobTitle",
        update.job_title,
        line(validate::MAX_LINE),
    );
    let department = patch_field(
        &mut errors,
        "department",
        update.department,
        line(validate::MAX_LINE),
    );
    let location = patch_field(
        &mut errors,
        "location",
        update.location,
        line(validate::MAX_LINE),
    );
    let pronouns = patch_field(
        &mut errors,
        "pronouns",
        update.pronouns,
        line(validate::MAX_PRONOUNS),
    );
    let bio = patch_field(&mut errors, "bio", update.bio, |bio| {
        validate::optional_text(bio, validate::MAX_BIO)
    });
    let time_zone = patch_field(&mut errors, "timeZone", update.time_zone, |zone| {
        let zone = zone.trim();
        if zone.is_empty() {
            Ok(None)
        } else if validate::time_zone_shape(zone) {
            Ok(Some(zone.to_owned()))
        } else {
            Err(UNKNOWN_ZONE.to_owned())
        }
    });
    if let Some(Some(zone)) = &time_zone
        && !time_zone_exists(&auth.db, zone).await?
    {
        errors.push(FieldError::new("timeZone", UNKNOWN_ZONE));
    }
    if !errors.is_empty() {
        return Err(ApiError::Validation(errors));
    }

    let mut tx = auth.db.begin().await?;
    let current = sqlx::query_as::<_, User>(concat!(
        "select ",
        user_columns!(),
        " from users u where u.id = $1 for update"
    ))
    .bind(auth.user.id)
    .fetch_one(&mut *tx)
    .await?;
    let mut next = current.clone();
    let mut changed = Vec::new();
    let mut apply =
        |field: &'static str, slot: &mut Option<String>, value: Option<Option<String>>| {
            if let Some(value) = value
                && *slot != value
            {
                *slot = value;
                changed.push(field);
            }
        };
    let mut name = Some(next.display_name.clone());
    apply("displayName", &mut name, display_name);
    next.display_name = name.unwrap_or_default();
    apply("jobTitle", &mut next.job_title, job_title);
    apply("department", &mut next.department, department);
    apply("location", &mut next.location, location);
    apply("pronouns", &mut next.pronouns, pronouns);
    apply("bio", &mut next.bio, bio);
    apply("timeZone", &mut next.time_zone, time_zone);
    if changed.is_empty() {
        return Ok(Json(current));
    }
    // Only a change counts against the limit.
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;

    let updated = sqlx::query_as::<_, User>(concat!(
        "update users as u set display_name = $2, job_title = $3, department = $4, location = $5, \
         pronouns = $6, bio = $7, time_zone = $8, updated_at = now() where u.id = $1 returning ",
        user_columns!()
    ))
    .bind(next.id)
    .bind(&next.display_name)
    .bind(&next.job_title)
    .bind(&next.department)
    .bind(&next.location)
    .bind(&next.pronouns)
    .bind(&next.bio)
    .bind(&next.time_zone)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::UserUpdated,
            target_id: Some(auth.user.id),
            details: json!({"fields": changed}),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(Json(updated))
}

/// Checks one field of a profile update: `None` if it was left out (or was invalid, with the
/// error recorded), otherwise the new value, where `None` clears the field. `null` is checked
/// like an empty string.
fn patch_field(
    errors: &mut Vec<FieldError>,
    field: &str,
    value: Option<Option<String>>,
    check: impl Fn(&str) -> Result<Option<String>, String>,
) -> Option<Option<String>> {
    match check(value?.as_deref().unwrap_or_default()) {
        Ok(cleaned) => Some(cleaned),
        Err(message) => {
            errors.push(FieldError::new(field, message));
            None
        }
    }
}

async fn time_zone_exists(db: &PgPool, name: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select exists (select 1 from pg_timezone_names where name = $1)")
        .bind(name)
        .fetch_one(db)
        .await
}

/// Directory query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct DirectoryQuery {
    /// Search: matches names, emails, job titles and departments, forgiving typos.
    #[param(example = "ada")]
    pub q: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 100 (default 25).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 100)]
    pub limit: Option<String>,
}

/// Default directory page size.
const DEFAULT_PAGE: i64 = 25;
/// Largest directory page.
const MAX_PAGE: i64 = 100;
/// Longest search query, in characters.
const MAX_QUERY: usize = 100;
/// How close a fuzzy match must be (pg_trgm word similarity, 0 to 1).
const FUZZY_THRESHOLD: &str = "0.4";

/// Where a directory page ends. Opaque to clients: base64url-encoded JSON.
#[derive(Debug, Serialize, Deserialize)]
struct Cursor {
    #[serde(rename = "v")]
    version: u8,
    /// Search relevance of the last item (searches only).
    #[serde(rename = "s", default, skip_serializing_if = "Option::is_none")]
    score: Option<f32>,
    /// Sort name (lowercase display name) of the last item.
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "i")]
    id: Uuid,
}

impl Cursor {
    const VERSION: u8 = 1;

    fn encode(&self) -> String {
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(self).expect("cursors serialize"))
    }

    fn decode(text: &str) -> Option<Self> {
        let bytes = URL_SAFE_NO_PAD.decode(text).ok()?;
        let cursor: Self = serde_json::from_slice(&bytes).ok()?;
        (cursor.version == Self::VERSION).then_some(cursor)
    }
}

#[derive(sqlx::FromRow)]
struct DirectoryRow {
    #[sqlx(flatten)]
    summary: UserSummary,
    sort_name: String,
    score: Option<f32>,
}

/// People directory
///
/// Active people, by name, or the best matches first when searching with `q`. Paginated with
/// `cursor` and `limit`.
#[utoipa::path(
    get,
    path = "/v1/users",
    tag = "people",
    operation_id = "listUsers",
    security(("session" = []), ("bearer" = [])),
    params(DirectoryQuery),
    responses(
        (status = 200, description = "A page of people.", body = UserPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit`, `cursor` or `q`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiQuery(query): ApiQuery<DirectoryQuery>,
) -> Result<Json<UserPage>, ApiError> {
    let limit = match query.limit.as_deref().map(str::trim) {
        None | Some("") => DEFAULT_PAGE,
        Some(limit) => limit
            .parse::<i64>()
            .ok()
            .filter(|limit| (1..=MAX_PAGE).contains(limit))
            .ok_or_else(|| ApiError::invalid("limit", "Use a number from 1 to 100."))?,
    };
    // Control characters are spaces, as in search (a NUL can't even reach Postgres).
    let search = Some(crate::search::clean(query.q.as_deref()))
        .filter(|q| !q.is_empty())
        .map(|q| q.to_lowercase());
    if search
        .as_ref()
        .is_some_and(|q| q.chars().count() > MAX_QUERY)
    {
        return Err(ApiError::invalid("q", "Use at most 100 characters."));
    }
    let cursor = match query.cursor.as_deref().filter(|cursor| !cursor.is_empty()) {
        None => None,
        Some(text) => Some(
            Cursor::decode(text)
                .filter(|cursor| {
                    cursor.score.is_some() == search.is_some()
                        && crate::page::fits_cursor(&cursor.name)
                })
                .ok_or_else(|| {
                    ApiError::invalid("cursor", "This cursor isn't valid for this list.")
                })?,
        ),
    };

    // A search reads every name, as typeahead does, and is asked for as people type.
    if search.is_some() {
        state
            .rate_limiter()
            .check(&[(Limit::Typeahead, rate_limit::user_key(auth.user.id))])?;
    }
    let rows = match &search {
        None => directory_page(&auth.db, cursor.as_ref(), limit + 1).await?,
        Some(q) => search_page(&auth.db, q, cursor.as_ref(), limit + 1).await?,
    };
    let more = rows.len() as i64 > limit;
    let page: Vec<DirectoryRow> = rows.into_iter().take(limit as usize).collect();
    let next_cursor = more.then(|| page.last()).flatten().map(|last| {
        Cursor {
            version: Cursor::VERSION,
            score: last.score,
            name: last.sort_name.clone(),
            id: last.summary.id,
        }
        .encode()
    });
    Ok(Json(UserPage {
        items: page.into_iter().map(|row| row.summary).collect(),
        next_cursor,
    }))
}

/// Active people in name order, after `cursor`.
async fn directory_page(
    db: &PgPool,
    cursor: Option<&Cursor>,
    limit: i64,
) -> Result<Vec<DirectoryRow>, sqlx::Error> {
    match cursor {
        None => {
            sqlx::query_as(
                "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, \
                    lower(u.display_name) as sort_name, null::real as score \
             from users u where u.status = 'active' \
             order by lower(u.display_name), u.id limit $1",
            )
            .bind(limit)
            .fetch_all(db)
            .await
        }
        Some(cursor) => {
            sqlx::query_as(
                "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, \
                    lower(u.display_name) as sort_name, null::real as score \
             from users u where u.status = 'active' \
               and (lower(u.display_name), u.id) > ($2, $3) \
             order by lower(u.display_name), u.id limit $1",
            )
            .bind(limit)
            .bind(&cursor.name)
            .bind(cursor.id)
            .fetch_all(db)
            .await
        }
    }
}

/// The directory search for active people matching `$1` (the lowercase query) with `$2` (its
/// LIKE pattern), best first, after the cursor `($4, $5, $6)`, at most `$3`.
macro_rules! search_sql {
    ($matches:literal) => {
        concat!(
            "select * from ( \
                 select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, \
                        lower(u.display_name) as sort_name, \
                        word_similarity($1, u.search_text) as score \
                 from users u where u.status = 'active' and (",
            $matches,
            ")) matches \
             where $4::real is null or score < $4 or (score = $4 and (sort_name, id) > ($5, $6)) \
             order by score desc, sort_name, id limit $3"
        )
    };
}

/// Active people matching `q` (lowercase), best first, after `cursor`.
async fn search_page(
    db: &PgPool,
    q: &str,
    cursor: Option<&Cursor>,
    limit: i64,
) -> Result<Vec<DirectoryRow>, sqlx::Error> {
    let mut tx = db.begin().await?;
    prepare_people_search(&mut tx).await?;
    let after = cursor.map(|cursor| PersonAfter {
        score: cursor.score.unwrap_or_default(),
        name: &cursor.name,
        id: cursor.id,
    });
    let rows = search_people(&mut tx, q, after, limit).await?;
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|found| DirectoryRow {
            summary: found.summary,
            sort_name: found.sort_name,
            score: Some(found.score),
        })
        .collect())
}

/// Prepares the rest of the transaction on `conn` for [`search_people`] (and other trigram
/// searches by word similarity): how close a fuzzy match must be, and no sequential scans.
///
/// Postgres costs pg_trgm's word-similarity operator as if it were free, so on a table the size
/// of an organisation it reads every row and computes the similarity of each: about 19 ms for
/// 3,000 people, against about 2 ms through the trigram index. Turning sequential scans off
/// makes it use the index whenever it can. Queries without a usable index still scan.
pub(crate) async fn prepare_people_search(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query(
        "select set_config('pg_trgm.word_similarity_threshold', $1, true), \
                set_config('enable_seqscan', 'off', true)",
    )
    .bind(FUZZY_THRESHOLD)
    .execute(conn)
    .await?;
    Ok(())
}

/// Active people whose names have a word starting with `q` (lowercase), those whose names
/// start with it first, then by name; at most `limit`. For typeahead, as someone types: cheap
/// even when a couple of letters match most people, as they do in emails that share a domain.
pub(crate) async fn suggest_people(
    conn: &mut PgConnection,
    q: &str,
    limit: i64,
) -> Result<Vec<PersonMatch>, sqlx::Error> {
    let escaped = like_escape(q);
    sqlx::query_as(
        "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, \
                lower(u.display_name) as sort_name, \
                case when lower(u.display_name) like $1 then 1 else 0 end::real as score \
         from users u \
         where u.status = 'active' \
           and (lower(u.display_name) like $1 or lower(u.display_name) like $2) \
         order by score desc, sort_name, u.id limit $3",
    )
    .bind(format!("{escaped}%"))
    .bind(format!("% {escaped}%"))
    .bind(limit)
    .fetch_all(conn)
    .await
}

/// Someone a directory search found.
#[derive(Debug, sqlx::FromRow)]
pub(crate) struct PersonMatch {
    #[sqlx(flatten)]
    pub summary: UserSummary,
    /// Their name as sorted (Postgres's `lower`).
    pub sort_name: String,
    /// How well they match, 0 to 1.
    pub score: f32,
}

/// Where a page of [`search_people`] ends: its last person's score, sort name and ID.
#[derive(Debug, Clone, Copy)]
pub(crate) struct PersonAfter<'a> {
    pub score: f32,
    pub name: &'a str,
    pub id: Uuid,
}

/// `q` for a LIKE pattern: with `\`, `%` and `_` escaped, so each matches only itself.
pub(crate) fn like_escape(q: &str) -> String {
    q.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Active people matching `q` (lowercase), best first, after `after`, at most `limit`: substring
/// matches on name, email, job title and department, plus trigram matches that forgive typos
/// (as close as [`prepare_people_search`] asks, in the transaction on `conn`). A query with `@` is
/// an email address and must match exactly: everyone shares the domain, which would make every
/// address a close match. Deactivated people are never found. The directory and search share it.
pub(crate) async fn search_people(
    conn: &mut PgConnection,
    q: &str,
    after: Option<PersonAfter<'_>>,
    limit: i64,
) -> Result<Vec<PersonMatch>, sqlx::Error> {
    let pattern = format!("%{}%", like_escape(q));
    let sql = if q.contains('@') {
        search_sql!("u.search_text like $2")
    } else {
        search_sql!("u.search_text like $2 or $1 <% u.search_text")
    };
    sqlx::query_as(sql)
        .bind(q)
        .bind(pattern)
        .bind(limit)
        .bind(after.map(|after| after.score))
        .bind(after.map(|after| after.name))
        .bind(after.map(|after| after.id))
        .fetch_all(conn)
        .await
}

/// A person's profile
///
/// Anyone's profile by ID, with their manager and the people who report to them. Invited people
/// haven't joined, so they have no profile yet (`404`).
#[utoipa::path(
    get,
    path = "/v1/users/{id}",
    tag = "people",
    operation_id = "getUser",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 200, description = "The profile.", body = UserProfile),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<UserProfile>, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let user = sqlx::query_as::<_, User>(concat!(
        "select ",
        user_columns!(),
        " from users u where u.id = $1 and u.status <> 'invited'"
    ))
    .bind(id)
    .fetch_optional(&auth.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let manager = sqlx::query_as::<_, UserSummary>(
        "select m.id, m.display_name, m.job_title, m.department, m.photo_media_id \
         from users u join users m on m.id = u.manager_id \
         where u.id = $1 and m.status = 'active'",
    )
    .bind(id)
    .fetch_optional(&auth.db)
    .await?;
    let reports = sqlx::query_as::<_, UserSummary>(
        "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id from users u \
         where u.manager_id = $1 and u.status = 'active' order by lower(u.display_name), u.id",
    )
    .bind(id)
    .fetch_all(&auth.db)
    .await?;
    Ok(Json(UserProfile {
        user,
        manager,
        reports,
    }))
}
