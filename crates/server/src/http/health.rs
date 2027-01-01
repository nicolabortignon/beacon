//! Liveness (`/api/health`) and readiness (`/api/ready`).

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{AppState, VERSION, db};

/// How long the media directory has to take a test file.
const MEDIA_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a readiness answer stands before the checks run again.
const FRESH_FOR: Duration = Duration::from_secs(5);

/// The last readiness answer, reused for [`FRESH_FOR`], with one check at a time: a flood of
/// probes can't storm the database and the disk with checks and fsyncs. A media check stuck on a
/// volume that stopped answering is never joined by a second one, so a hung volume can't use up
/// the blocking threads either.
#[derive(Debug, Default)]
pub(crate) struct Readiness {
    last: Mutex<Option<(Instant, Option<NotReadyReason>)>>,
    checking: tokio::sync::Mutex<()>,
    media_check_running: Arc<AtomicBool>,
}

impl Readiness {
    /// The fresh answer, or `check`'s, run by one caller at a time while the others wait for it.
    async fn answer<F: Future<Output = Option<NotReadyReason>>>(
        &self,
        check: impl FnOnce() -> F,
    ) -> Option<NotReadyReason> {
        if let Some(answer) = self.fresh() {
            return answer;
        }
        let _checking = self.checking.lock().await;
        if let Some(answer) = self.fresh() {
            return answer;
        }
        let answer = check().await;
        *self.last.lock().unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), answer));
        answer
    }

    fn fresh(&self) -> Option<Option<NotReadyReason>> {
        let last = *self.last.lock().unwrap_or_else(PoisonError::into_inner);
        last.filter(|(at, _)| at.elapsed() < FRESH_FOR)
            .map(|(_, answer)| answer)
    }
}

/// Clears a flag when dropped, however the task holding it ends.
struct Clears(Arc<AtomicBool>);

impl Drop for Clears {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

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
/// can be written. An answer stands for 5 seconds.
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
    let Some(reason) = state.readiness().answer(|| check(&state)).await else {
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

/// Why the server isn't ready, or `None` when it is.
async fn check(state: &AppState) -> Option<NotReadyReason> {
    if !db::is_ready(state).await {
        Some(NotReadyReason::Database)
    } else if !media_is_writable(state).await {
        Some(NotReadyReason::Media)
    } else {
        None
    }
}

/// Whether the media directory takes a new file within 2 seconds. While an earlier check still
/// waits for the volume, it hasn't answered, and no second check starts.
async fn media_is_writable(state: &AppState) -> bool {
    let Some(media) = state.media().cloned() else {
        return false;
    };
    let running = state.readiness().media_check_running.clone();
    if running.swap(true, Ordering::AcqRel) {
        tracing::debug!("the media directory hasn't answered the last check yet");
        return false;
    }
    let check = tokio::spawn(async move {
        let _clears = Clears(running);
        media.store().check_writable().await
    });
    match tokio::time::timeout(MEDIA_TIMEOUT, check).await {
        Ok(Ok(Ok(()))) => true,
        Ok(Ok(Err(error))) => {
            tracing::debug!(%error, "the media directory can't be written");
            false
        }
        Ok(Err(error)) => {
            tracing::warn!(%error, "the media directory check stopped");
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
#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NotReadyReason {
    Database,
    Media,
}
