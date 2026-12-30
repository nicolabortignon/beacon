//! Liveness (`/api/health`).

use axum::Json;
use axum::extract::State;
use serde::Serialize;

use crate::{AppState, VERSION};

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
