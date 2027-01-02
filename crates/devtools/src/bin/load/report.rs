//! The results: a table on standard output with each target passed or failed, and JSON.

use std::fmt::Write as _;

use serde_json::{Value, json};

use crate::db::Counters;
use crate::metrics::{EndpointSummary, Kind, ms};
use crate::monitor::Peaks;
use crate::realtime::RealtimeSummary;

/// Peak resident memory the server may reach.
const MAX_RSS_KIB: u64 = 1024 * 1024;
/// The server's pool (`crates/server/src/db.rs`).
const POOL: i64 = 20;

/// What the server's log said during the run.
#[derive(Debug, Clone, Copy, Default)]
pub struct LogCounts {
    pub errors: u64,
    pub warnings: u64,
    pub pool_timeouts: u64,
}

impl LogCounts {
    pub fn of(text: &str) -> Self {
        let mut counts = Self::default();
        for line in text.lines() {
            if line.contains(" ERROR ") || line.contains("\"level\":\"ERROR\"") {
                counts.errors += 1;
            }
            if line.contains(" WARN ") || line.contains("\"level\":\"WARN\"") {
                counts.warnings += 1;
            }
            if line.contains("PoolTimedOut") || line.contains("pool timed out") {
                counts.pool_timeouts += 1;
            }
        }
        counts
    }
}

pub struct Report {
    pub label: String,
    pub scenario: &'static str,
    pub settings: Value,
    pub notes: Value,
    pub seconds: f64,
    pub endpoints: Vec<EndpointSummary>,
    pub realtime: RealtimeSummary,
    pub peaks: Peaks,
    pub database: Counters,
    pub log: Option<LogCounts>,
}

/// A target and whether the run met it.
pub struct Check {
    pub name: &'static str,
    pub passed: bool,
    pub detail: String,
}

impl Report {
    pub fn requests(&self) -> usize {
        self.endpoints.iter().map(|e| e.count).sum()
    }

    fn total(&self, pick: impl Fn(&EndpointSummary) -> u64) -> u64 {
        self.endpoints.iter().map(pick).sum()
    }

    pub fn checks(&self) -> Vec<Check> {
        let mut checks = Vec::new();
        for (kind, name) in [
            (Kind::Read, "reads: p95 < 300 ms, p99 < 1 s"),
            (Kind::Write, "writes: p95 < 500 ms, p99 < 1.5 s"),
            (Kind::SignIn, "sign-in: p95 < 1 s, p99 < 3 s"),
        ] {
            let of_kind: Vec<&EndpointSummary> = self
                .endpoints
                .iter()
                .filter(|e| e.kind == kind && e.count > 0)
                .collect();
            if of_kind.is_empty() {
                continue;
            }
            let slow: Vec<&str> = of_kind
                .iter()
                .filter(|e| !e.within_targets())
                .map(|e| e.label)
                .collect();
            checks.push(Check {
                name,
                passed: slow.is_empty(),
                detail: if slow.is_empty() {
                    format!("{} endpoints", of_kind.len())
                } else {
                    format!("over: {}", slow.join(", "))
                },
            });
        }
        let server_errors = self.total(EndpointSummary::server_errors);
        checks.push(Check {
            name: "no 5xx",
            passed: server_errors == 0,
            detail: server_errors.to_string(),
        });
        let transport = self.total(EndpointSummary::transport_errors);
        checks.push(Check {
            name: "no transport errors",
            passed: transport == 0,
            detail: transport.to_string(),
        });
        let unauthorised = self.total(|e| e.count_where(|s| s == 401 || s == 403));
        checks.push(Check {
            name: "no 401 or 403 (every session works)",
            passed: unauthorised == 0,
            detail: unauthorised.to_string(),
        });
        let other = self.total(|e| e.count_where(|s| (400..500).contains(&s)))
            - unauthorised
            - self.total(|e| e.count_where(|s| s == 429));
        let requests = self.requests() as u64;
        checks.push(Check {
            name: "other 4xx under 1% of requests",
            passed: other * 100 <= requests,
            detail: format!("{other} of {requests}"),
        });
        let limited = self.total(|e| e.count_where(|s| s == 429));
        checks.push(Check {
            name: "no 429",
            passed: limited == 0,
            detail: limited.to_string(),
        });
        let rt = &self.realtime;
        if rt.lag.count > 0 {
            checks.push(Check {
                name: "realtime: p95 < 2 s, p99 < 5 s",
                passed: rt.lag.p95 <= 2_000_000 && rt.lag.p99 <= 5_000_000,
                detail: format!("p95 {} ms, p99 {} ms", ms(rt.lag.p95), ms(rt.lag.p99)),
            });
        }
        if rt.kinds.values().any(|k| k.expected > 0) {
            checks.push(Check {
                name: "realtime: every expected delivery arrives",
                passed: rt.missing() == 0,
                detail: format!("{} missing", rt.missing()),
            });
        }
        if rt.sockets > 0 {
            let refused: u64 = rt.refused.values().sum();
            checks.push(Check {
                name: "realtime: no socket refused or closed as too slow",
                passed: refused == 0 && rt.closed_too_slow() == 0,
                detail: format!("{refused} refused, {} too slow", rt.closed_too_slow()),
            });
        }
        if let Some(rss) = self.peaks.rss_kib {
            checks.push(Check {
                name: "server memory < 1 GiB",
                passed: rss < MAX_RSS_KIB,
                detail: format!("peak {} MiB", rss / 1024),
            });
        }
        let busy = self.total(|e| e.count_where(|s| s == 503));
        let timeouts = self.log.map_or(0, |log| log.pool_timeouts);
        checks.push(Check {
            name: "Postgres: within the pool, never waiting out",
            passed: self.peaks.connections <= POOL + 1 && busy == 0 && timeouts == 0,
            detail: format!(
                "peak {} connections ({} active), {busy} × 503, {timeouts} pool timeouts",
                self.peaks.connections, self.peaks.active
            ),
        });
        checks
    }

    pub fn to_json(&self) -> Value {
        let requests = self.requests();
        json!({
            "label": self.label,
            "scenario": self.scenario,
            "settings": self.settings,
            "scenarioNotes": self.notes,
            "seconds": (self.seconds * 10.0).round() / 10.0,
            "requests": requests,
            "requestsPerSecond": per_second(requests as f64, self.seconds),
            "endpoints": self.endpoints.iter().map(EndpointSummary::to_json).collect::<Vec<_>>(),
            "realtime": self.realtime.to_json(),
            "resources": self.peaks.to_json(),
            "serverCpuMsPerRequest": self.peaks.cpu_s.map(|s| per_request(s * 1000.0, requests)),
            "database": self.database.to_json(),
            "databaseMsPerRequest": per_request(self.database.active_ms, requests),
            "serverLog": self.log.map(|l| json!({"errors": l.errors, "warnings": l.warnings, "poolTimeouts": l.pool_timeouts})),
            "checks": self.checks().iter().map(|c| json!({"target": c.name, "passed": c.passed, "detail": c.detail})).collect::<Vec<_>>(),
        })
    }

    pub fn table(&self) -> String {
        let mut out = String::new();
        let requests = self.requests();
        let _ = writeln!(
            out,
            "\n{} — {} ({:.0} s, {} requests, {:.1}/s)",
            self.label,
            self.scenario,
            self.seconds,
            requests,
            per_second(requests as f64, self.seconds)
        );
        let _ = writeln!(
            out,
            "\n{:<38} {:>7} {:>8} {:>8} {:>8} {:>8}  {:>6} {:>5} {:>5} {:>4}  ok",
            "endpoint", "n", "p50 ms", "p95 ms", "p99 ms", "max ms", "2xx", "4xx", "5xx", "err"
        );
        for e in &self.endpoints {
            let _ = writeln!(
                out,
                "{:<38} {:>7} {:>8.1} {:>8.1} {:>8.1} {:>8.1}  {:>6} {:>5} {:>5} {:>4}  {}",
                e.label,
                e.count,
                ms(e.latency.p50),
                ms(e.latency.p95),
                ms(e.latency.p99),
                ms(e.latency.max),
                e.count_where(|s| (200..300).contains(&s)),
                e.count_where(|s| (400..500).contains(&s)),
                e.server_errors(),
                e.transport_errors(),
                if e.within_targets() { "yes" } else { "NO" }
            );
        }
        for e in &self.endpoints {
            let odd: Vec<String> = e
                .statuses
                .iter()
                .filter(|(s, _)| **s >= 300)
                .map(|(s, n)| format!("{s}×{n}"))
                .chain(e.errors.iter().map(|(k, n)| format!("{k}×{n}")))
                .collect();
            if !odd.is_empty() {
                let _ = writeln!(out, "  {}: {}", e.label, odd.join(", "));
            }
        }
        let rt = &self.realtime;
        if rt.sockets > 0 || !rt.refused.is_empty() {
            let _ = writeln!(
                out,
                "\nrealtime: {} sockets opened (handshake p50 {} ms, p95 {} ms), {} reconnects, \
                 refused {:?}, closes {:?}",
                rt.sockets,
                ms(rt.handshake.p50),
                ms(rt.handshake.p95),
                rt.reconnects,
                rt.refused,
                rt.closes
            );
            let _ = writeln!(
                out,
                "{:<24} {:>7} {:>9} {:>9} {:>8} {:>8} {:>8} {:>8}",
                "event", "writes", "expected", "arrived", "p50 ms", "p95 ms", "p99 ms", "max ms"
            );
            let all: u64 = rt.messages.values().map(|(n, _)| n).sum();
            let bytes: u64 = rt.messages.values().map(|(_, b)| b).sum();
            let by_type: Vec<String> = rt
                .messages
                .iter()
                .map(|(kind, (n, _))| format!("{kind} {n}"))
                .collect();
            let _ = writeln!(
                out,
                "messages received: {all} ({:.1} MiB): {}",
                bytes as f64 / 1_048_576.0,
                by_type.join(", ")
            );
            for (kind, s) in &rt.kinds {
                let _ = writeln!(
                    out,
                    "{:<24} {:>7} {:>9} {:>9} {:>8.1} {:>8.1} {:>8.1} {:>8.1}",
                    kind.as_str(),
                    s.writes,
                    s.expected,
                    s.delivered,
                    ms(s.lag.p50),
                    ms(s.lag.p95),
                    ms(s.lag.p99),
                    ms(s.lag.max)
                );
            }
        }
        let p = &self.peaks;
        let _ = writeln!(
            out,
            "\nserver: peak RSS {}, CPU {} (peak {} cores), {} per request",
            p.rss_kib
                .map_or("?".to_owned(), |kib| format!("{} MiB", kib / 1024)),
            p.cpu_s.map_or("?".to_owned(), |s| format!("{s:.1} s")),
            p.cpu_peak_cores
                .map_or("?".to_owned(), |c| format!("{c:.2}")),
            p.cpu_s.map_or("?".to_owned(), |s| format!(
                "{:.2} ms",
                per_request(s * 1000.0, requests)
            )),
        );
        let d = &self.database;
        let _ = writeln!(
            out,
            "postgres: peak {} server connections ({} active, {} idle in transaction), {} waiting \
             on locks, longest query {:.3} s; {:.0} ms executing ({:.2} ms per request), {} commits \
             ({:.1}/s), {} rollbacks, {} deadlocks, {} blocks read / {} hit",
            p.connections,
            p.active,
            p.idle_in_transaction,
            p.waiting_on_locks,
            p.longest_query_s,
            d.active_ms,
            per_request(d.active_ms, requests),
            d.commits,
            per_second(d.commits as f64, self.seconds),
            d.rollbacks,
            d.deadlocks,
            d.blocks_read,
            d.blocks_hit
        );
        for wait in self.notes["lockWaits"].as_array().into_iter().flatten() {
            if wait["lock"] == "idle in transaction" {
                let _ = writeln!(
                    out,
                    "  idle in transaction ({} samples) after: {}",
                    wait["samples"], wait["waiting"]
                );
            } else {
                let _ = writeln!(
                    out,
                    "  lock wait ({} samples) on {}: {} — behind: {}",
                    wait["samples"], wait["lock"], wait["waiting"], wait["behind"]
                );
            }
        }
        if let Some(log) = self.log {
            let _ = writeln!(
                out,
                "server log: {} errors, {} warnings, {} pool timeouts",
                log.errors, log.warnings, log.pool_timeouts
            );
        }
        let _ = writeln!(out, "\ntargets:");
        for check in self.checks() {
            let _ = writeln!(
                out,
                "  [{}] {} ({})",
                if check.passed { "pass" } else { "FAIL" },
                check.name,
                check.detail
            );
        }
        out
    }
}

fn per_second(count: f64, seconds: f64) -> f64 {
    if seconds > 0.0 {
        (count / seconds * 10.0).round() / 10.0
    } else {
        0.0
    }
}

fn per_request(total: f64, requests: usize) -> f64 {
    if requests > 0 {
        (total / requests as f64 * 100.0).round() / 100.0
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_log_counts_errors_warnings_and_pool_timeouts() {
        let log = "2027-01-02T12:00:00Z  WARN beacon_server: slow\n\
                   2027-01-02T12:00:01Z ERROR beacon_server: db error=PoolTimedOut\n\
                   {\"level\":\"ERROR\",\"message\":\"pool timed out while waiting\"}\n\
                   2027-01-02T12:00:02Z  INFO beacon_server: fine\n";
        let counts = LogCounts::of(log);
        assert_eq!(
            (counts.errors, counts.warnings, counts.pool_timeouts),
            (2, 1, 2)
        );
    }
}
