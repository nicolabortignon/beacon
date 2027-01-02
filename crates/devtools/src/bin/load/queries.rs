//! Queries per request, from the server's JSON log with `sqlx::query` at debug
//! (`BEACON_LOG_FORMAT=json BEACON_LOG=info,sqlx::query=debug`): each statement's event carries
//! the request span it ran in (method, route, request ID) and its time, so grouping by request
//! shows what each endpoint costs and whether any asks once per row.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;

use serde_json::Value;

#[derive(Debug, Default)]
struct Route {
    /// Per request: statements, seconds, rows returned.
    requests: HashMap<String, (u32, f64, u64)>,
}

/// One route's numbers.
#[derive(Debug, Clone, PartialEq)]
pub struct RouteQueries {
    pub route: String,
    pub requests: usize,
    pub mean_queries: f64,
    pub max_queries: u32,
    pub mean_ms: f64,
    pub mean_rows: f64,
}

/// Reads a JSON log: routes by statements per request (most first), the statements that ran
/// outside any request, and the slowest statements with their routes.
pub fn analyse(log: &str) -> (Vec<RouteQueries>, u64, Vec<(f64, String, String)>) {
    let mut routes: BTreeMap<String, Route> = BTreeMap::new();
    let mut background = 0;
    let mut slowest: Vec<(f64, String, String)> = Vec::new();
    for line in log.lines() {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if event["target"] != "sqlx::query" {
            continue;
        }
        let span = &event["span"];
        let (Some(route), Some(id)) = (
            span["route"].as_str().or_else(|| span["path"].as_str()),
            span["request_id"].as_str(),
        ) else {
            background += 1;
            continue;
        };
        let label = format!("{} {route}", span["method"].as_str().unwrap_or("?"));
        let seconds = event["elapsed_secs"].as_f64().unwrap_or(0.0);
        let rows = event["rows_returned"].as_u64().unwrap_or(0);
        let entry = routes
            .entry(label.clone())
            .or_default()
            .requests
            .entry(id.to_owned())
            .or_default();
        entry.0 += 1;
        entry.1 += seconds;
        entry.2 += rows;
        slowest.push((
            seconds,
            label,
            event["summary"].as_str().unwrap_or("").to_owned(),
        ));
    }
    slowest.sort_by(|a, b| b.0.total_cmp(&a.0));
    slowest.truncate(15);
    let mut summary: Vec<RouteQueries> = routes
        .into_iter()
        .map(|(route, r)| {
            let n = r.requests.len().max(1) as f64;
            RouteQueries {
                route,
                requests: r.requests.len(),
                mean_queries: r.requests.values().map(|v| f64::from(v.0)).sum::<f64>() / n,
                max_queries: r.requests.values().map(|v| v.0).max().unwrap_or(0),
                mean_ms: r.requests.values().map(|v| v.1).sum::<f64>() * 1000.0 / n,
                mean_rows: r.requests.values().map(|v| v.2 as f64).sum::<f64>() / n,
            }
        })
        .collect();
    summary.sort_by(|a, b| b.mean_queries.total_cmp(&a.mean_queries));
    (summary, background, slowest)
}

pub fn table(log: &str) -> String {
    let (routes, background, slowest) = analyse(log);
    let mut out = String::new();
    let _ = writeln!(
        out,
        "{:<48} {:>8} {:>9} {:>6} {:>9} {:>9}",
        "route", "requests", "queries", "max", "db ms", "rows"
    );
    for r in &routes {
        let _ = writeln!(
            out,
            "{:<48} {:>8} {:>9.1} {:>6} {:>9.2} {:>9.1}",
            r.route, r.requests, r.mean_queries, r.max_queries, r.mean_ms, r.mean_rows
        );
    }
    let _ = writeln!(out, "\nstatements outside requests: {background}");
    let _ = writeln!(out, "\nslowest statements:");
    for (seconds, route, summary) in slowest {
        let _ = writeln!(out, "  {:>8.2} ms  {route}: {summary}", seconds * 1000.0);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statements_are_counted_per_request_and_route() {
        let log = [
            r#"{"target":"sqlx::query","summary":"select a","elapsed_secs":0.002,"rows_returned":3,"span":{"method":"GET","route":"/api/v1/feed","request_id":"r1","name":"request"}}"#,
            r#"{"target":"sqlx::query","summary":"select b","elapsed_secs":0.004,"rows_returned":1,"span":{"method":"GET","route":"/api/v1/feed","request_id":"r1","name":"request"}}"#,
            r#"{"target":"sqlx::query","summary":"select a","elapsed_secs":0.001,"rows_returned":0,"span":{"method":"GET","route":"/api/v1/feed","request_id":"r2","name":"request"}}"#,
            r#"{"target":"sqlx::query","summary":"delete from realtime_events","elapsed_secs":0.010}"#,
            r#"{"target":"beacon_server::http","message":"request finished"}"#,
            "not json",
        ]
        .join("\n");
        let (routes, background, slowest) = analyse(&log);
        assert_eq!(background, 1);
        assert_eq!(routes.len(), 1);
        let feed = &routes[0];
        assert_eq!(feed.route, "GET /api/v1/feed");
        assert_eq!((feed.requests, feed.max_queries), (2, 2));
        assert!((feed.mean_queries - 1.5).abs() < 1e-9);
        assert!((feed.mean_ms - 3.5).abs() < 1e-9);
        assert_eq!(slowest[0].2, "select b");
    }
}
