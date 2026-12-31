//! With debug logging switched on for Beacon (`BEACON_LOG=info,beacon_server=debug`), probes
//! become visible, but only at debug: an orchestrator polling a failing readiness probe must not
//! fill the logs with warnings. Its own test binary, because the log filter is global.

mod common;

use axum::http::StatusCode;
use beacon_server::{AppState, app};
use common::{get, record_log_levels_with};
use tracing::Level;

const DEBUG_FILTER: &str = "info,beacon_server=debug";

#[tokio::test]
async fn a_failing_readiness_probe_logs_only_at_debug() {
    let logs = record_log_levels_with(DEBUG_FILTER);

    let response = get(app(AppState::for_tests()), "/api/ready").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(logs.count(Level::ERROR), 0);
    assert_eq!(logs.count(Level::WARN), 0);
    assert!(
        logs.count(Level::DEBUG) >= 1,
        "the probe is logged at debug"
    );
}

#[tokio::test]
async fn other_server_errors_still_warn_with_debug_logging() {
    let logs = record_log_levels_with(DEBUG_FILTER);

    // No web app is built for AppState::for_tests().
    let response = get(app(AppState::for_tests()), "/").await;

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(logs.count(Level::WARN), 1);
}
