//! Nunki: the Current deployment page's numbers (`GET /admin/deployment`, for owners and admins),
//! and the sampler that keeps them over time. See docs/plans/2027-01-02-nunki-deployment-stats.md.
//!
//! - **What's measured** ([`Figures`]): the server's memory, CPU, threads and connections
//!   ([`probe`]); the database's size, the media stored and the media volume's space; people,
//!   groups, posts and messages. Each is `None` when it can't be read.
//! - **Cheap.** The media totals come from `media_totals`, kept by triggers (migration 0029);
//!   posts and messages are Postgres's live-row estimates; people and groups are small tables. No
//!   query reads a large table.
//! - **Never exposed:** secrets, environment variables, paths, host names.

mod cpu;
pub mod probe;
pub mod sampler;
pub(crate) mod stats;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

pub use cpu::{CpuGauge, MIN_WINDOW};
pub use probe::{HostReading, Probe, Scope};
use sqlx::{PgExecutor, PgPool};
pub use stats::{
    DeploymentActivity, DeploymentDisk, DeploymentPoint, DeploymentQuery, DeploymentRange,
    DeploymentRelease, DeploymentScope, DeploymentSeries, DeploymentServer, DeploymentStats,
};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::AppState;
use crate::media::Media;

/// The longest a reading of the host and the media volume may take: a volume that stopped
/// answering gives no figures rather than holding up the page or the sampler.
const READ_TIMEOUT: Duration = Duration::from_secs(2);

/// The media volume's space, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Volume {
    pub free: Option<u64>,
    pub total: Option<u64>,
}

/// What the database says: its size, the media stored, and how much is in Beacon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, sqlx::FromRow)]
pub struct DatabaseFigures {
    pub database_bytes: Option<i64>,
    pub media_bytes: Option<i64>,
    pub media_files: Option<i64>,
    pub people_active: Option<i64>,
    pub people_total: Option<i64>,
    pub groups_total: Option<i64>,
    /// Postgres's estimate.
    pub posts_total: Option<i64>,
    /// Postgres's estimate.
    pub messages_total: Option<i64>,
}

/// One measurement: everything a sample holds.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Figures {
    pub host: HostReading,
    pub volume: Volume,
    pub cpu_percent: Option<f64>,
    pub realtime_connections: i64,
    pub database_connections: i64,
    pub database: DatabaseFigures,
}

/// Reads the database's figures. Cheap: see the module's notes.
pub async fn database_figures<'e>(db: impl PgExecutor<'e>) -> Result<DatabaseFigures, sqlx::Error> {
    sqlx::query_as(
        "with people as ( \
             select count(*) filter (where status = 'active') as active, \
                    count(*) filter (where status <> 'invited') as total \
             from users) \
         select pg_database_size(current_database()) as database_bytes, \
                t.bytes as media_bytes, t.files as media_files, \
                people.active as people_active, people.total as people_total, \
                (select count(*) from groups where deleted_at is null) as groups_total, \
                (select n_live_tup from pg_stat_user_tables where relid = 'posts'::regclass) \
                    as posts_total, \
                (select n_live_tup from pg_stat_user_tables \
                 where relid = 'chat_messages'::regclass) as messages_total \
         from people left join media_totals t on true",
    )
    .fetch_one(db)
    .await
}

/// Per-process state: how the host is read, the page's CPU gauge, and the current numbers,
/// reused for a few seconds.
#[derive(Debug)]
pub struct Deployment {
    probe: Probe,
    /// The page's CPU percentage, from readings by requests and by the sampler.
    cpu: Mutex<CpuGauge>,
    /// A reading of the host and the media volume still running (it may be stuck).
    reading: Arc<AtomicBool>,
    /// Whether this process has added its release to `deployments`.
    release_recorded: AtomicBool,
    /// The current numbers, reused for [`stats::FRESH_FOR`].
    current: Mutex<Option<(Instant, stats::Current)>>,
    /// One refresh of the current numbers at a time.
    refreshing: tokio::sync::Mutex<()>,
}

impl Default for Deployment {
    fn default() -> Self {
        Self::new(Probe::host())
    }
}

impl Deployment {
    pub fn new(probe: Probe) -> Self {
        Self {
            probe,
            cpu: Mutex::default(),
            reading: Arc::default(),
            release_recorded: AtomicBool::new(false),
            current: Mutex::default(),
            refreshing: tokio::sync::Mutex::const_new(()),
        }
    }

    /// Reads the host and the media volume off the async threads, within [`READ_TIMEOUT`].
    /// `None` when it took too long, or the last one still hasn't finished: one at a time, so a
    /// stuck volume can't use up the blocking threads.
    pub async fn read_host(&self, media: Option<&Media>) -> Option<(HostReading, Volume)> {
        if self.reading.swap(true, Ordering::AcqRel) {
            return None;
        }
        let probe = self.probe.clone();
        let media = media.cloned();
        let reading = self.reading.clone();
        let task = tokio::task::spawn_blocking(move || {
            let _clears = Clears(reading);
            let host = probe.read();
            let volume = media.map_or_else(Volume::default, |media| Volume {
                free: media.free_space().ok(),
                total: media.store().total_space().ok(),
            });
            (host, volume)
        });
        match tokio::time::timeout(READ_TIMEOUT, task).await {
            Ok(Ok(reading)) => Some(reading),
            Ok(Err(_)) => None,
            Err(_) => {
                tracing::warn!("reading the host and the media volume took over 2 seconds");
                None
            }
        }
    }

    /// Records a reading of CPU time in the page's gauge, answering its percentage.
    pub fn observe_cpu(&self, at: Instant, host: &HostReading) -> Option<f64> {
        let mut gauge = self.cpu.lock().unwrap_or_else(PoisonError::into_inner);
        match host.cpu_time {
            Some(used) => gauge.observe(at, used, host.cpu_cores),
            None => {
                gauge.reset();
                None
            }
        }
    }

    fn release_recorded(&self) -> bool {
        self.release_recorded.load(Ordering::Acquire)
    }

    fn set_release_recorded(&self) {
        self.release_recorded.store(true, Ordering::Release);
    }
}

/// Clears a flag when dropped, however the task holding it ends.
struct Clears(Arc<AtomicBool>);

impl Drop for Clears {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Figures {
    /// A measurement from a reading of the host (or none) and the database's figures, with this
    /// process's sockets and its pool's connections.
    fn new(
        state: &AppState,
        db: &PgPool,
        host: Option<(HostReading, Volume)>,
        cpu_percent: Option<f64>,
        database: DatabaseFigures,
    ) -> Self {
        let (host, volume) = host.unwrap_or_default();
        Self {
            host,
            volume,
            cpu_percent,
            realtime_connections: i64::try_from(state.realtime().connections()).unwrap_or(i64::MAX),
            database_connections: i64::from(db.size()),
            database,
        }
    }
}

/// When this server started, from the state's RFC 3339 text.
fn started_at(state: &AppState) -> OffsetDateTime {
    OffsetDateTime::parse(state.started_at(), &Rfc3339)
        .unwrap_or_else(|_| OffsetDateTime::now_utc())
}

/// A count or size for the database: bytes past `i64::MAX` don't exist.
fn big(value: Option<u64>) -> Option<i64> {
    value.map(|value| i64::try_from(value).unwrap_or(i64::MAX))
}
