//! Helpers shared by the integration tests.
#![allow(dead_code)] // Each test binary uses a different subset.

pub mod accounts;
pub mod chat;
pub mod engagement;
pub mod groups;
pub mod media;
pub mod realtime;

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

/// Installs, on first use, one global subscriber that records what is logged on each thread.
/// Subscribers set per thread can miss events when tests run in parallel, because tracing caches
/// callsite interest globally. The first call in a test binary picks the filter, so every test in
/// one binary must use the same one.
fn install_recorder(filter: &'static str) {
    static INSTALL: std::sync::Once = std::sync::Once::new();
    INSTALL.call_once(|| {
        use tracing_subscriber::layer::SubscriberExt;
        use tracing_subscriber::util::SubscriberInitExt;

        tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new(filter))
            .with(ThreadRecorder)
            .init();
    });
}

/// Counts, per level, the events logged on the current thread from now on, with the default
/// `info` filter.
pub fn record_log_levels() -> LogLevels {
    record_log_levels_with("info")
}

/// Like [`record_log_levels`], with another filter. The first call in a test binary installs the
/// subscriber, so every test in one binary must use the same filter.
pub fn record_log_levels_with(filter: &'static str) -> LogLevels {
    install_recorder(filter);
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

/// Records the text of everything logged on the current thread from now on: each event's and
/// each new span's fields, one line per event or span.
pub fn record_logs() -> LogText {
    record_logs_with("info")
}

/// Like [`record_logs`], with another filter: as with [`record_log_levels_with`], every test in
/// one binary must use the same one.
pub fn record_logs_with(filter: &'static str) -> LogText {
    install_recorder(filter);
    LINES.with_borrow_mut(Vec::clear);
    LogText
}

pub struct LogText;

impl LogText {
    pub fn lines(&self) -> Vec<String> {
        LINES.with_borrow(Clone::clone)
    }

    pub fn contains(&self, needle: &str) -> bool {
        LINES.with_borrow(|lines| lines.iter().any(|line| line.contains(needle)))
    }

    pub fn count(&self, needle: &str) -> usize {
        LINES.with_borrow(|lines| lines.iter().filter(|line| line.contains(needle)).count())
    }
}

thread_local! {
    static LEVELS: std::cell::RefCell<Vec<tracing::Level>> = const { std::cell::RefCell::new(Vec::new()) };
    static LINES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

struct ThreadRecorder;

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for ThreadRecorder {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        LEVELS.with_borrow_mut(|levels| levels.push(*event.metadata().level()));
        let mut line = FieldText::default();
        event.record(&mut line);
        LINES.with_borrow_mut(|lines| lines.push(line.0));
    }

    fn on_new_span(
        &self,
        attributes: &tracing::span::Attributes<'_>,
        _: &tracing::span::Id,
        _: tracing_subscriber::layer::Context<'_, S>,
    ) {
        let mut line = FieldText::default();
        attributes.record(&mut line);
        LINES.with_borrow_mut(|lines| lines.push(line.0));
    }
}

#[derive(Default)]
struct FieldText(String);

impl tracing::field::Visit for FieldText {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        use std::fmt::Write;
        let _ = write!(self.0, "{}={:?} ", field.name(), value);
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        use std::fmt::Write;
        let _ = write!(self.0, "{}={} ", field.name(), value);
    }
}
