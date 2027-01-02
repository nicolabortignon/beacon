//! Samples the server process (resident memory, CPU time, with `ps`) and Postgres (the server's
//! connections, lock waits) every couple of seconds while a run goes on.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::watch;

use crate::db::{Activity, Scratch};

const EVERY: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy)]
pub struct Sample {
    pub at_s: f64,
    /// Resident memory in KiB and CPU time in seconds, when the server's PID was given.
    pub process: Option<(u64, f64)>,
    pub activity: Activity,
}

/// Lock waits seen: (lock, waiting statement, blocking statement) → samples it was seen in; and
/// transactions left idle, by their last statement, as (`"idle in transaction"`, statement, "").
pub type LockWaits = HashMap<(String, String, String), u64>;

/// Samples until `stop` turns true, then returns them and the lock waits seen.
pub async fn sample(
    db: Arc<Scratch>,
    server_pid: Option<u32>,
    mut stop: watch::Receiver<bool>,
) -> (Vec<Sample>, LockWaits) {
    let started = Instant::now();
    let mut samples = Vec::new();
    let mut waits = LockWaits::new();
    let mut every = tokio::time::interval(EVERY);
    // A late tick waits its turn rather than bunching up: rates need samples spread out.
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = every.tick() => {}
            _ = stop.changed() => break,
        }
        let at_s = started.elapsed().as_secs_f64();
        let process = match server_pid {
            Some(pid) => process(pid).await,
            None => None,
        };
        let activity = db.activity().await.unwrap_or_default();
        if activity.waiting_on_locks > 0 {
            for wait in db.lock_waits().await.unwrap_or_default() {
                *waits.entry(wait).or_default() += 1;
            }
        }
        if activity.idle_in_transaction > 0 {
            for statement in db.idle_in_transaction().await.unwrap_or_default() {
                let key = ("idle in transaction".to_owned(), statement, String::new());
                *waits.entry(key).or_default() += 1;
            }
        }
        samples.push(Sample {
            at_s,
            process,
            activity,
        });
    }
    (samples, waits)
}

/// The resident memory (KiB) and CPU time (seconds) of process `pid`.
pub async fn process(pid: u32) -> Option<(u64, f64)> {
    let output = tokio::process::Command::new("ps")
        .args(["-o", "rss=,time=", "-p", &pid.to_string()])
        .output()
        .await
        .ok()?;
    parse_ps(std::str::from_utf8(&output.stdout).ok()?)
}

/// Parses `ps -o rss=,time=`: kibibytes, then `[[dd-]hh:]mm:ss[.cc]`.
fn parse_ps(line: &str) -> Option<(u64, f64)> {
    let mut fields = line.split_whitespace();
    let rss = fields.next()?.parse().ok()?;
    let time = fields.next()?;
    let (days, clock) = match time.split_once('-') {
        Some((days, clock)) => (days.parse::<f64>().ok()?, clock),
        None => (0.0, time),
    };
    let mut seconds = 0.0;
    for part in clock.split(':') {
        seconds = seconds * 60.0 + part.parse::<f64>().ok()?;
    }
    Some((rss, days * 86_400.0 + seconds))
}

/// The peaks and the server's CPU over the samples.
#[derive(Debug, Clone, Copy, Default)]
pub struct Peaks {
    pub rss_kib: Option<u64>,
    pub cpu_s: Option<f64>,
    /// The busiest two-second stretch of server CPU, in cores.
    pub cpu_peak_cores: Option<f64>,
    pub connections: i64,
    pub active: i64,
    pub idle_in_transaction: i64,
    pub waiting_on_locks: i64,
    pub longest_query_s: f64,
}

impl Peaks {
    pub fn of(samples: &[Sample], cpu_before: Option<f64>) -> Self {
        let mut peaks = Self::default();
        let mut previous: Option<(f64, f64)> = cpu_before.map(|cpu| (0.0, cpu));
        for sample in samples {
            if let Some((rss, cpu)) = sample.process {
                peaks.rss_kib = Some(peaks.rss_kib.map_or(rss, |peak| peak.max(rss)));
                // Rates over less than a second say more about scheduling than about CPU.
                if let Some((at, before)) = previous
                    && sample.at_s - at >= 1.0
                {
                    let cores = (cpu - before) / (sample.at_s - at);
                    peaks.cpu_peak_cores =
                        Some(peaks.cpu_peak_cores.map_or(cores, |peak| peak.max(cores)));
                }
                previous = Some((sample.at_s, cpu));
                if let Some(before) = cpu_before {
                    peaks.cpu_s = Some(cpu - before);
                }
            }
            let a = sample.activity;
            peaks.connections = peaks.connections.max(a.total);
            peaks.active = peaks.active.max(a.active);
            peaks.idle_in_transaction = peaks.idle_in_transaction.max(a.idle_in_transaction);
            peaks.waiting_on_locks = peaks.waiting_on_locks.max(a.waiting_on_locks);
            peaks.longest_query_s = peaks.longest_query_s.max(a.longest_query_s);
        }
        peaks
    }

    pub fn to_json(self) -> Value {
        json!({
            "serverPeakRssMiB": self.rss_kib.map(|kib| kib / 1024),
            "serverCpuSeconds": self.cpu_s.map(|s| (s * 10.0).round() / 10.0),
            "serverPeakCpuCores": self.cpu_peak_cores.map(|c| (c * 100.0).round() / 100.0),
            "pgServerConnectionsPeak": self.connections,
            "pgServerActivePeak": self.active,
            "pgIdleInTransactionPeak": self.idle_in_transaction,
            "pgWaitingOnLocksPeak": self.waiting_on_locks,
            "pgLongestQuerySeconds": (self.longest_query_s * 1000.0).round() / 1000.0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ps_output_is_memory_and_cpu_seconds() {
        assert_eq!(parse_ps("  51234   0:12.50\n"), Some((51_234, 12.5)));
        assert_eq!(parse_ps("9 1:02:03"), Some((9, 3_723.0)));
        assert_eq!(parse_ps("9 2-00:00:01"), Some((9, 172_801.0)));
        assert_eq!(parse_ps(""), None);
    }

    #[test]
    fn peaks_take_the_highest_of_each() {
        let sample = |at_s, rss, cpu, total| Sample {
            at_s,
            process: Some((rss, cpu)),
            activity: Activity {
                total,
                ..Activity::default()
            },
        };
        let peaks = Peaks::of(
            &[
                sample(2.0, 100, 11.0, 5),
                sample(4.0, 300, 15.0, 9),
                sample(6.0, 200, 16.0, 7),
            ],
            Some(10.0),
        );
        assert_eq!(peaks.rss_kib, Some(300));
        assert_eq!(peaks.connections, 9);
        assert_eq!(peaks.cpu_s, Some(6.0));
        assert_eq!(peaks.cpu_peak_cores, Some(2.0));
    }
}
