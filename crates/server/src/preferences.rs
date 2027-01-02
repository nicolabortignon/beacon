//! The caller's own preferences: the colour theme, and whether others see when they're active
//! and when they've read their messages (Betelgeuse). They belong to the person alone: nobody can
//! read or change anyone else's, and they aren't part of the profile (`User`), so they never show
//! up in the directory, on a profile or in an invite.

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, Problem};
use crate::users::present;
use uuid::Uuid;

/// The colour theme the apps use for this person: `system` (the default) follows the device's
/// light or dark setting; `light` and `dark` override it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    /// Follows the device's light or dark setting. Everyone starts here.
    #[default]
    System,
    Light,
    Dark,
}

impl Theme {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

impl TryFrom<String> for Theme {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "system" => Ok(Self::System),
            "light" => Ok(Self::Light),
            "dark" => Ok(Self::Dark),
            _ => Err(format!("unknown theme {value:?}")),
        }
    }
}

/// The caller's preferences.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[sqlx(try_from = "String")]
    pub theme: Theme,
    /// Whether others see when the caller is active in Beacon ("Show when I'm active"). Off, they
    /// read as not active to everyone, at once; they still see others. On to begin with.
    pub share_presence: bool,
    /// Whether the caller sends read receipts ("Send read receipts"). Off, nobody sees when
    /// they've read their messages, and they don't see when others have read theirs. On to begin
    /// with.
    pub share_read_receipts: bool,
}

/// Changes to the caller's preferences. Fields left out stay as they are.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreferencesUpdate {
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Theme)]
    pub theme: Option<Option<Theme>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = bool)]
    pub share_presence: Option<Option<bool>>,
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = bool)]
    pub share_read_receipts: Option<Option<bool>>,
}

const CHOOSE_A_THEME: &str = "Choose system, light or dark.";
const ON_OR_OFF: &str = "Choose true or false.";

/// Selects the caller's [`Preferences`] from `users`.
const SELECT_PREFERENCES: &str =
    "select theme, share_presence, share_read_receipts from users where id = $1";

/// A switch from a request: left out (`None`), or on or off; `null` is `validation_failed` on
/// `field`, since a switch is always one or the other.
fn switch(value: Option<Option<bool>>, field: &str) -> Result<Option<bool>, ApiError> {
    match value {
        None => Ok(None),
        Some(Some(on)) => Ok(Some(on)),
        Some(None) => Err(ApiError::invalid(field, ON_OR_OFF)),
    }
}

/// My preferences
///
/// The caller's own preferences. A theme that was never chosen is `system`; both switches start
/// on.
#[utoipa::path(
    get,
    path = "/v1/me/preferences",
    tag = "preferences",
    operation_id = "getMyPreferences",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The caller's preferences.", body = Preferences),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(auth: AuthSession) -> Result<Json<Preferences>, ApiError> {
    let preferences = sqlx::query_as::<_, Preferences>(SELECT_PREFERENCES)
        .bind(auth.user.id)
        .fetch_one(&auth.db)
        .await?;
    Ok(Json(preferences))
}

/// Update my preferences
///
/// Changes the caller's own preferences and returns them all. Turning `sharePresence` off or on
/// takes effect on every socket as the request commits (watchers are told at once); turning
/// `shareReadReceipts` off or on, in the next count (receipts are read when asked for or
/// delivered). Others aren't told. Not audited: they're the caller's own.
#[utoipa::path(
    patch,
    path = "/v1/me/preferences",
    tag = "preferences",
    operation_id = "updateMyPreferences",
    security(("session" = []), ("bearer" = [])),
    request_body = PreferencesUpdate,
    responses(
        (status = 200, description = "The caller's preferences, updated.", body = Preferences),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(update): ApiJson<PreferencesUpdate>,
) -> Result<Json<Preferences>, ApiError> {
    let theme = match update.theme {
        None => None,
        Some(Some(theme)) => Some(theme),
        // There's always a theme; `system` is the way back to the default.
        Some(None) => return Err(ApiError::invalid("theme", CHOOSE_A_THEME)),
    };
    let share_presence = switch(update.share_presence, "sharePresence")?;
    let share_read_receipts = switch(update.share_read_receipts, "shareReadReceipts")?;
    let current = sqlx::query_as::<_, Preferences>(SELECT_PREFERENCES)
        .bind(auth.user.id)
        .fetch_one(&auth.db)
        .await?;
    let theme = theme.filter(|theme| *theme != current.theme);
    let share_presence = share_presence.filter(|on| *on != current.share_presence);
    let share_read_receipts = share_read_receipts.filter(|on| *on != current.share_read_receipts);
    if theme.is_none() && share_presence.is_none() && share_read_receipts.is_none() {
        // Nothing changes, so nothing counts against the limit.
        return Ok(Json(current));
    }
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    // Each write of `share_presence` takes the next version under the row's lock, so versions
    // follow commit order, and the hub applies the changes in that order whatever order the
    // calls below reach it in.
    let (preferences, version): (Preferences, i64) = {
        #[derive(sqlx::FromRow)]
        struct Written {
            #[sqlx(flatten)]
            preferences: Preferences,
            presence_version: i64,
        }
        let written = sqlx::query_as::<_, Written>(
            "update users set theme = coalesce($2, theme), \
                 share_presence = coalesce($3, share_presence), \
                 share_read_receipts = coalesce($4, share_read_receipts), \
                 presence_version = presence_version + case when $3 is null then 0 else 1 end \
             where id = $1 \
             returning theme, share_presence, share_read_receipts, presence_version",
        )
        .bind(auth.user.id)
        .bind(theme.map(Theme::as_str))
        .bind(share_presence)
        .bind(share_read_receipts)
        .fetch_one(&auth.db)
        .await?;
        (written.preferences, written.presence_version)
    };
    if share_presence.is_some() {
        state
            .realtime()
            .set_presence_shared(auth.user.id, preferences.share_presence, version);
    }
    Ok(Json(preferences))
}

/// The people who don't share their presence, with the version of their last change: the hidden
/// set the realtime hub loads at start-up, before it takes any socket.
pub(crate) async fn hidden_presence(db: &sqlx::PgPool) -> Result<Vec<(Uuid, i64)>, sqlx::Error> {
    sqlx::query_as("select id, presence_version from users where not share_presence")
        .fetch_all(db)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn themes_round_trip_through_their_names() {
        for theme in [Theme::System, Theme::Light, Theme::Dark] {
            assert_eq!(Theme::try_from(theme.as_str().to_owned()), Ok(theme));
            assert_eq!(
                serde_json::to_value(theme).unwrap(),
                serde_json::Value::from(theme.as_str())
            );
        }
        assert!(Theme::try_from("Dark".to_owned()).is_err());
        assert_eq!(Theme::default(), Theme::System);
    }
}
