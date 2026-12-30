//! The OpenAPI 3.1 description of Beacon's HTTP API, generated from the handlers.

use utoipa::OpenApi;
use utoipa_axum::router::OpenApiRouter;

use crate::AppState;
use crate::http::{API_PREFIX, documented_api_routes};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Beacon API",
        // The API's version, not the server's (which `/api/health` reports), so releases don't
        // change the contract.
        version = "1",
        description = "HTTP API of Beacon, the self-hosted company communications platform.\n\n\
                       Version 1 lives under `/api/v1`; the operational endpoints `/api/health` \
                       and `/api/ready` are unversioned. Errors use RFC 9457 problem details \
                       (`application/problem+json`).",
    ),
    tags((name = "system", description = "Liveness, readiness and build identity.")),
)]
struct ApiDoc;

/// The OpenAPI document.
pub fn document() -> utoipa::openapi::OpenApi {
    let mut document = OpenApiRouter::<AppState>::with_openapi(ApiDoc::openapi())
        .nest(API_PREFIX, documented_api_routes())
        .into_openapi();
    // Cargo always sets CARGO_PKG_LICENSE (empty here), which utoipa turns into an empty license.
    document.info.license = None;
    document
}

/// The OpenAPI document as pretty-printed JSON with a trailing newline: the exact content of
/// `contracts/openapi.json`. Map keys are sorted, so the output is stable.
pub fn to_json() -> String {
    let mut json =
        serde_json::to_string_pretty(&document()).expect("the OpenAPI document serializes");
    json.push('\n');
    json
}
