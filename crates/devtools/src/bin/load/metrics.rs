//! What a run measures about requests: every latency per endpoint (kept whole, for exact
//! percentiles), statuses and transport errors.

use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{Value, json};

/// Which target an endpoint is held to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Read,
    Write,
    SignIn,
}

impl Kind {
    /// The kind of a request labelled `label` (`"GET /feed"`).
    pub fn of(label: &str) -> Self {
        if label == "POST /auth/login" {
            Self::SignIn
        } else if label.starts_with("GET ") {
            Self::Read
        } else {
            Self::Write
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::SignIn => "sign-in",
        }
    }

    /// The p95 and p99 this kind must stay under.
    pub fn targets(self) -> (Duration, Duration) {
        match self {
            Self::Read => (Duration::from_millis(300), Duration::from_secs(1)),
            Self::Write => (Duration::from_millis(500), Duration::from_millis(1500)),
            Self::SignIn => (Duration::from_secs(1), Duration::from_secs(3)),
        }
    }
}

#[derive(Debug, Default)]
struct Endpoint {
    /// Microseconds, in the order they came.
    latencies: Vec<u32>,
    statuses: BTreeMap<u16, u64>,
    errors: BTreeMap<String, u64>,
}

/// Every request of a run.
#[derive(Debug, Default)]
pub struct Metrics {
    endpoints: Mutex<HashMap<&'static str, Endpoint>>,
}

impl Metrics {
    /// A request labelled `label` took `elapsed` and was answered with `status`.
    pub fn answered(&self, label: &'static str, elapsed: Duration, status: u16) {
        let mut endpoints = self.endpoints.lock().expect("metrics lock");
        let endpoint = endpoints.entry(label).or_default();
        endpoint.latencies.push(micros(elapsed));
        *endpoint.statuses.entry(status).or_default() += 1;
    }

    /// A request labelled `label` failed without an answer: `error` says how.
    pub fn failed(&self, label: &'static str, error: &str) {
        let mut endpoints = self.endpoints.lock().expect("metrics lock");
        *endpoints
            .entry(label)
            .or_default()
            .errors
            .entry(error.to_owned())
            .or_default() += 1;
    }

    /// Each endpoint's numbers, busiest first.
    pub fn summary(&self) -> Vec<EndpointSummary> {
        let endpoints = self.endpoints.lock().expect("metrics lock");
        let mut summary: Vec<EndpointSummary> = endpoints
            .iter()
            .map(|(label, endpoint)| EndpointSummary::new(label, endpoint))
            .collect();
        summary.sort_by(|a, b| b.count.cmp(&a.count).then(a.label.cmp(b.label)));
        summary
    }
}

/// One endpoint's numbers.
#[derive(Debug, Clone)]
pub struct EndpointSummary {
    pub label: &'static str,
    pub kind: Kind,
    /// Answered requests.
    pub count: usize,
    pub latency: Percentiles,
    pub statuses: BTreeMap<u16, u64>,
    pub errors: BTreeMap<String, u64>,
}

impl EndpointSummary {
    fn new(label: &'static str, endpoint: &Endpoint) -> Self {
        Self {
            label,
            kind: Kind::of(label),
            count: endpoint.latencies.len(),
            latency: Percentiles::of(&endpoint.latencies),
            statuses: endpoint.statuses.clone(),
            errors: endpoint.errors.clone(),
        }
    }

    pub fn count_where(&self, pick: impl Fn(u16) -> bool) -> u64 {
        self.statuses
            .iter()
            .filter(|(status, _)| pick(**status))
            .map(|(_, n)| n)
            .sum()
    }

    pub fn server_errors(&self) -> u64 {
        self.count_where(|status| status >= 500)
    }

    pub fn transport_errors(&self) -> u64 {
        self.errors.values().sum()
    }

    /// Whether its p95 and p99 are inside its kind's targets.
    pub fn within_targets(&self) -> bool {
        let (p95, p99) = self.kind.targets();
        self.latency.p95 <= micros(p95) && self.latency.p99 <= micros(p99)
    }

    pub fn to_json(&self) -> Value {
        json!({
            "endpoint": self.label,
            "kind": self.kind.as_str(),
            "count": self.count,
            "latencyMs": self.latency.to_json(),
            "statuses": self.statuses.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>(),
            "transportErrors": self.errors,
            "withinTargets": self.within_targets(),
        })
    }
}

/// Percentiles of a set of microsecond values, nearest rank.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Percentiles {
    pub count: usize,
    pub p50: u32,
    pub p95: u32,
    pub p99: u32,
    pub max: u32,
}

impl Percentiles {
    pub fn of(values: &[u32]) -> Self {
        if values.is_empty() {
            return Self::default();
        }
        let mut sorted = values.to_vec();
        sorted.sort_unstable();
        Self {
            count: sorted.len(),
            p50: rank(&sorted, 50.0),
            p95: rank(&sorted, 95.0),
            p99: rank(&sorted, 99.0),
            max: *sorted.last().expect("not empty"),
        }
    }

    pub fn to_json(self) -> Value {
        json!({
            "p50": ms(self.p50),
            "p95": ms(self.p95),
            "p99": ms(self.p99),
            "max": ms(self.max),
        })
    }
}

/// The nearest-rank percentile `p` of `sorted`, which isn't empty.
fn rank(sorted: &[u32], p: f64) -> u32 {
    let n = sorted.len();
    let index = ((p / 100.0) * n as f64).ceil() as usize;
    sorted[index.clamp(1, n) - 1]
}

pub fn micros(duration: Duration) -> u32 {
    u32::try_from(duration.as_micros()).unwrap_or(u32::MAX)
}

/// Microseconds as milliseconds, to a tenth.
pub fn ms(micros: u32) -> f64 {
    (f64::from(micros) / 100.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_are_nearest_rank() {
        let values: Vec<u32> = (1..=100).rev().collect();
        let p = Percentiles::of(&values);
        assert_eq!(
            (p.count, p.p50, p.p95, p.p99, p.max),
            (100, 50, 95, 99, 100)
        );
        let one = Percentiles::of(&[7]);
        assert_eq!((one.p50, one.p95, one.p99, one.max), (7, 7, 7, 7));
        assert_eq!(Percentiles::of(&[]), Percentiles::default());
    }

    #[test]
    fn kinds_follow_the_method_and_sign_in_is_its_own() {
        assert_eq!(Kind::of("GET /feed"), Kind::Read);
        assert_eq!(Kind::of("POST /post-views"), Kind::Write);
        assert_eq!(Kind::of("PUT /posts/{id}/reaction"), Kind::Write);
        assert_eq!(Kind::of("POST /auth/login"), Kind::SignIn);
    }

    #[test]
    fn endpoints_count_statuses_errors_and_targets() {
        let metrics = Metrics::default();
        for _ in 0..99 {
            metrics.answered("GET /feed", Duration::from_millis(10), 200);
        }
        metrics.answered("GET /feed", Duration::from_millis(2_000), 503);
        metrics.failed("GET /feed", "timeout");
        let summary = metrics.summary();
        let feed = &summary[0];
        assert_eq!(feed.count, 100);
        assert_eq!(feed.server_errors(), 1);
        assert_eq!(feed.transport_errors(), 1);
        // p99 is the 99th of 100: still 10 ms.
        assert!(feed.within_targets());
        metrics.answered("GET /feed", Duration::from_millis(2_000), 200);
        assert!(!metrics.summary()[0].within_targets());
    }

    #[test]
    fn milliseconds_keep_a_tenth() {
        assert!((ms(12_345) - 12.3).abs() < f64::EPSILON);
        assert!((ms(999) - 1.0).abs() < f64::EPSILON);
    }
}
