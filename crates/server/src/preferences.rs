//! The caller's own preferences, such as the colour theme. They belong to the person alone:
//! nobody can read or change anyone else's, and they aren't part of the profile (`User`), so
//! they never show up in the directory, on a profile or in an invite.

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, Problem};
use crate::users::present;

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
}

/// Changes to the caller's preferences. Fields left out stay as they are.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreferencesUpdate {
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Theme)]
    pub theme: Option<Option<Theme>>,
}

const CHOOSE_A_THEME: &str = "Choose system, light or dark.";

/// My preferences
///
/// The caller's own preferences. A theme that was never chosen is `system`.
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
    let preferences = sqlx::query_as::<_, Preferences>("select theme from users where id = $1")
        .bind(auth.user.id)
        .fetch_one(&auth.db)
        .await?;
    Ok(Json(preferences))
}

/// Update my preferences
///
/// Changes the caller's own preferences and returns them all. Not audited: they change only
/// how the apps look to the caller.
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
    let current = sqlx::query_as::<_, Preferences>("select theme from users where id = $1")
        .bind(auth.user.id)
        .fetch_one(&auth.db)
        .await?;
    let Some(theme) = theme.filter(|theme| *theme != current.theme) else {
        // Nothing changes, so nothing counts against the limit.
        return Ok(Json(current));
    };
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    let preferences = sqlx::query_as::<_, Preferences>(
        "update users set theme = $2 where id = $1 returning theme",
    )
    .bind(auth.user.id)
    .bind(theme.as_str())
    .fetch_one(&auth.db)
    .await?;
    Ok(Json(preferences))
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
