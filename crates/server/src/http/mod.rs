//! HTTP routing: the JSON API lives under `/api`.

mod health;

use axum::Router;
use axum::routing::get;

use crate::AppState;

/// Builds the complete HTTP application.
pub fn app(state: AppState) -> Router {
    Router::new().nest("/api", api_routes()).with_state(state)
}

fn api_routes() -> Router<AppState> {
    Router::new()
        .route("/health", get(health::health))
        .route("/ready", get(health::ready))
}
