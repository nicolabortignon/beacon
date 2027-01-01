//! Liveness (`/api/health`) and readiness (`/api/ready`).

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use utoipa::ToSchema;

use std::time::Duration;

use crate::{AppState, VERSION, db};

/// How long the media directory has to take a test file.
const MEDIA_TIMEOUT: Duration = Duration::from_secs(2);

/// Liveness and build identity
///
/// Answers without touching the database, so it works as a liveness probe. Clients also use it
/// to recognise a Beacon server and show its version.
#[utoipa::path(
    get,
    path = "/health",
    tag = "system",
    operation_id = "getHealth",
    responses((status = 200, description = "The server is running.", body = Health)),
)]
pub(crate) async fn health(State(state): State<AppState>) -> Json<Health> {
    Json(Health {
        status: HealthStatus::Ok,
        name: "Beacon",
        version: VERSION,
        commit: state.commit().to_owned(),
        started_at: state.started_at().to_owned(),
    })
}

/// Readiness
///
/// Ready once the database is connected, migrated and answering queries, and the media directory
/// can be written.
#[utoipa::path(
    get,
    path = "/ready",
    tag = "system",
    operation_id = "getReadiness",
    responses(
        (status = 200, description = "Ready to serve requests.", body = Ready),
        (status = 503, description = "Not ready yet.", body = NotReady),
    ),
)]
pub(crate) async fn ready(State(state): State<AppState>) -> Response {
    let reason = if !db::is_ready(&state).await {
        NotReadyReason::Database
    } else if !media_is_writable(&state).await {
        NotReadyReason::Media
    } else {
        return Json(Ready {
            status: ReadyStatus::Ready,
        })
        .into_response();
    };
    let body = NotReady {
        status: NotReadyStatus::Unavailable,
        reason,
    };
    (StatusCode::SERVICE_UNAVAILABLE, Json(body)).into_response()
}

/// Whether the media directory takes a new file within 2 seconds.
async fn media_is_writable(state: &AppState) -> bool {
    let Some(media) = state.media() else {
        return false;
    };
    match tokio::time::timeout(MEDIA_TIMEOUT, media.store().check_writable()).await {
        Ok(Ok(())) => true,
        Ok(Err(error)) => {
            tracing::debug!(%error, "the media directory can't be written");
            false
        }
        Err(_) => {
            tracing::debug!("the media directory didn't answer in time");
            false
        }
    }
}

/// The server is up.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Health {
    #[schema(inline)]
    status: HealthStatus,
    /// Always `Beacon`.
    #[schema(example = "Beacon")]
    name: &'static str,
    /// Server version (SemVer).
    #[schema(example = "0.0.1")]
    version: &'static str,
    /// Git commit the server was built from, or `dev` for local builds.
    #[schema(example = "548b888")]
    commit: String,
    /// When the server process started.
    #[schema(format = DateTime, example = "2026-12-30T20:15:00Z")]
    started_at: String,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum HealthStatus {
    Ok,
}

/// The server can serve requests.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct Ready {
    #[schema(inline)]
    status: ReadyStatus,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum ReadyStatus {
    Ready,
}

/// The server is running but can't serve requests yet.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct NotReady {
    #[schema(inline)]
    status: NotReadyStatus,
    #[schema(inline)]
    reason: NotReadyReason,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum NotReadyStatus {
    Unavailable,
}

/// What isn't ready: `database` while it's unreachable or being migrated, `media` while the media
/// directory can't be written.
// The description sits on the type: on an inlined field, utoipa would wrap it in an `allOf`.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum NotReadyReason {
    Database,
    Media,
}
