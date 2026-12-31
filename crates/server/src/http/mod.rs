//! HTTP routing: the JSON API under `/api`, the web app for every other path.

mod health;
mod middleware;
mod problem;
mod static_files;

use std::sync::LazyLock;

use axum::Router;
use axum::http::header;
use axum::response::IntoResponse;
use axum::routing::{any, get};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use crate::{AppState, openapi};

/// Where the JSON API is mounted.
pub(crate) const API_PREFIX: &str = "/api";

/// Builds the complete HTTP application.
pub fn app(state: AppState) -> Router {
    let api = Router::from(documented_api_routes())
        .route("/v1/openapi.json", get(openapi_json))
        // Errors under /api are problem+json; the 405 fallback must follow the routes.
        .fallback(problem::not_found)
        .method_not_allowed_fallback(problem::method_not_allowed);

    let router = Router::new()
        .nest(API_PREFIX, api)
        // The nested fallback covers `/api` and `/api/<anything>` but not `/api/` itself.
        .route("/api/", any(problem::not_found))
        .merge(static_files::routes(state.web_dir()));
    middleware::wrap(router).with_state(state)
}

/// The API endpoints described in the OpenAPI document, relative to [`API_PREFIX`]. Routes and
/// documentation come from the same handlers, so they can't drift apart.
pub(crate) fn documented_api_routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(health::health))
        .routes(routes!(health::ready))
}

async fn openapi_json() -> impl IntoResponse {
    static JSON: LazyLock<String> = LazyLock::new(openapi::to_json);
    ([(header::CONTENT_TYPE, "application/json")], JSON.as_str())
}
