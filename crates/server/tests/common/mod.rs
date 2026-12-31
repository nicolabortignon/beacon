//! Helpers shared by the integration tests.
#![allow(dead_code)] // Each test binary uses a different subset.

use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::http::{Request, Response};
use tower::ServiceExt;

pub async fn send(app: Router, request: Request<Body>) -> Response<Body> {
    app.oneshot(request).await.expect("the router never fails")
}

pub async fn get(app: Router, uri: &str) -> Response<Body> {
    send(app, Request::get(uri).body(Body::empty()).unwrap()).await
}

pub async fn body_bytes(response: Response<Body>) -> Bytes {
    to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("the body can be read")
}

pub async fn body_text(response: Response<Body>) -> String {
    String::from_utf8(body_bytes(response).await.to_vec()).expect("the body is UTF-8")
}

pub async fn body_json(response: Response<Body>) -> serde_json::Value {
    serde_json::from_slice(&body_bytes(response).await).expect("the body is JSON")
}

/// Counts, per level, the events logged on the current thread from now on, with the default
/// `info` filter. One global subscriber is installed on first use: subscribers set per thread
/// can miss events when tests run in parallel, because tracing caches callsite interest globally.
pub fn record_log_levels() -> LogLevels {
    record_log_levels_with("info")
}

/// Like [`record_log_levels`], with another filter. The first call in a test binary installs the
/// subscriber, so every test in one binary must use the same filter.
pub fn record_log_levels_with(filter: &'static str) -> LogLevels {
    static INSTALL: std::sync::Once = std::sync::Once::new();
    INSTALL.call_once(|| {
        use tracing_subscriber::layer::SubscriberExt;
        use tracing_subscriber::util::SubscriberInitExt;

        tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new(filter))
            .with(ThreadLevels)
            .init();
    });
    LEVELS.with_borrow_mut(Vec::clear);
    LogLevels
}

/// Reads the levels recorded on the current thread (`#[tokio::test]` runs everything there).
pub struct LogLevels;

impl LogLevels {
    pub fn count(&self, level: tracing::Level) -> usize {
        LEVELS.with_borrow(|levels| levels.iter().filter(|logged| **logged == level).count())
    }
}

thread_local! {
    static LEVELS: std::cell::RefCell<Vec<tracing::Level>> = const { std::cell::RefCell::new(Vec::new()) };
}

struct ThreadLevels;

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for ThreadLevels {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        LEVELS.with_borrow_mut(|levels| levels.push(*event.metadata().level()));
    }
}
