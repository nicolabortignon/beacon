//! HTTP routing: the JSON API under `/api`, the web app for every other path.

mod health;
mod problem;
mod static_files;

use axum::Router;
use axum::routing::{any, get};

use crate::AppState;

/// Builds the complete HTTP application.
pub fn app(state: AppState) -> Router {
    Router::new()
        .nest("/api", api_routes())
        // The nested fallback covers `/api` and `/api/<anything>` but not `/api/` itself.
        .route("/api/", any(problem::not_found))
        .merge(static_files::routes(state.web_dir()))
        .with_state(state)
}

fn api_routes() -> Router<AppState> {
    Router::new()
        .route("/health", get(health::health))
        .route("/ready", get(health::ready))
        // Errors under /api are problem+json; the 405 fallback must follow the routes.
        .fallback(problem::not_found)
        .method_not_allowed_fallback(problem::method_not_allowed)
}
