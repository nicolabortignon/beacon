//! People: accounts, profiles and the directory.

use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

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
}

impl TryFrom<String> for OrgRole {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "owner" => Ok(Self::Owner),
            "admin" => Ok(Self::Admin),
            "member" => Ok(Self::Member),
            _ => Err(format!("unknown org role {value:?}")),
        }
    }
}

/// Whether an account can be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum UserStatus {
    Active,
    /// Can't sign in; their content stays.
    Deactivated,
}

impl TryFrom<String> for UserStatus {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "active" => Ok(Self::Active),
            "deactivated" => Ok(Self::Deactivated),
            _ => Err(format!("unknown user status {value:?}")),
        }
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
}

/// The columns of [`User`] for a query on `users u`, as a literal for `concat!`, so queries
/// stay static strings.
macro_rules! user_columns {
    () => {
        "u.id, u.email::text as email, u.display_name, u.job_title, u.department, u.location, \
         u.pronouns, u.bio, u.time_zone, u.org_role, u.status, u.created_at"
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
    sqlx::query(
        "insert into identities (id, user_id, provider, tenant, subject) \
         values ($1, $2, 'local', '', $3)",
    )
    .bind(Uuid::now_v7())
    .bind(user.id)
    .bind(user.id.to_string())
    .execute(&mut *conn)
    .await?;
    sqlx::query("insert into password_credentials (user_id, password_hash) values ($1, $2)")
        .bind(user.id)
        .bind(new.password_hash)
        .execute(&mut *conn)
        .await?;
    Ok(user)
}
