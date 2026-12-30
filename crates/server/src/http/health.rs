//! Liveness (`/api/health`) and readiness (`/api/ready`).

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::{AppState, VERSION, db};

/// Liveness and build identity. Never touches the database.
pub(crate) async fn health(State(state): State<AppState>) -> Json<Health> {
    Json(Health {
        status: HealthStatus::Ok,
        name: "Beacon",
        version: VERSION,
        commit: state.commit().to_owned(),
        started_at: state.started_at().to_owned(),
    })
}

/// Readiness: the database is connected, migrated and answering.
pub(crate) async fn ready(State(state): State<AppState>) -> Response {
    if db::is_ready(&state).await {
        Json(Ready {
            status: ReadyStatus::Ready,
        })
        .into_response()
    } else {
        let body = NotReady {
            status: NotReadyStatus::Unavailable,
            reason: NotReadyReason::Database,
        };
        (StatusCode::SERVICE_UNAVAILABLE, Json(body)).into_response()
    }
}

/// Body of `GET /api/health`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Health {
    status: HealthStatus,
    name: &'static str,
    version: &'static str,
    commit: String,
    started_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum HealthStatus {
    Ok,
}

/// Body of `GET /api/ready` when ready.
#[derive(Debug, Serialize)]
pub(crate) struct Ready {
    status: ReadyStatus,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum ReadyStatus {
    Ready,
}

/// Body of `GET /api/ready` when not ready.
#[derive(Debug, Serialize)]
pub(crate) struct NotReady {
    status: NotReadyStatus,
    reason: NotReadyReason,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum NotReadyStatus {
    Unavailable,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum NotReadyReason {
    Database,
}
