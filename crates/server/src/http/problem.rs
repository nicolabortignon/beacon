//! Errors as RFC 9457 problem details (`application/problem+json`).

use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Serialize, Serializer};

/// An RFC 9457 problem details response.
#[derive(Debug, Clone, Serialize)]
pub struct Problem {
    /// URI identifying the kind of problem; `about:blank` when the status code says it all.
    #[serde(rename = "type")]
    kind: &'static str,
    /// Short summary of the kind of problem.
    title: &'static str,
    #[serde(serialize_with = "status_as_number")]
    status: StatusCode,
    /// What went wrong in this case.
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

impl Problem {
    /// A problem that the status code fully describes (`type` is `about:blank`).
    pub fn from_status(status: StatusCode) -> Self {
        Self {
            kind: "about:blank",
            title: status.canonical_reason().unwrap_or("Error"),
            status,
            detail: None,
        }
    }

    /// Replaces the status phrase with a clearer summary of the kind of problem.
    pub fn with_title(mut self, title: &'static str) -> Self {
        self.title = title;
        self
    }

    /// Adds a human-readable explanation of this occurrence.
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let mut response = (self.status, Json(self)).into_response();
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        response
    }
}

fn status_as_number<S: Serializer>(status: &StatusCode, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_u16(status.as_u16())
}

/// For `/api` paths that match no endpoint.
pub(crate) async fn not_found() -> Problem {
    Problem::from_status(StatusCode::NOT_FOUND).with_detail("No API endpoint matches this path.")
}

/// For endpoints called with a method they don't support.
pub(crate) async fn method_not_allowed() -> Problem {
    Problem::from_status(StatusCode::METHOD_NOT_ALLOWED)
        .with_detail("This endpoint doesn't support the request method.")
}
