//! `GET /admin/deployment`: the current numbers, cached for [`FRESH_FOR`], and one series of
//! samples for a range, at the range's resolution.

use std::sync::PoisonError;
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};

use super::sampler::aggregates;
use super::{Figures, Scope, big, database_figures, started_at};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::{AppState, VERSION, policy};

/// How long the current numbers stand before they're read again.
pub(super) const FRESH_FOR: Duration = Duration::from_secs(5);

/// The span of time a series covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub enum DeploymentRange {
    /// The last hour, a point a minute.
    #[serde(rename = "1h")]
    Hour,
    /// The last 24 hours, a point every 10 minutes.
    #[serde(rename = "24h")]
    #[default]
    Day,
    /// The last 7 days, a point an hour.
    #[serde(rename = "7d")]
    Week,
    /// The last 30 days, a point every 6 hours.
    #[serde(rename = "30d")]
    Month,
    /// The last 90 days, a point a day.
    #[serde(rename = "90d")]
    Quarter,
}

const MINUTE: u64 = 60;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;

impl DeploymentRange {
    /// How far back the series goes.
    pub fn span(self) -> Duration {
        Duration::from_secs(match self {
            Self::Hour => HOUR,
            Self::Day => DAY,
            Self::Week => 7 * DAY,
            Self::Month => 30 * DAY,
            Self::Quarter => 90 * DAY,
        })
    }

    /// The time each point covers.
    pub fn step(self) -> Duration {
        Duration::from_secs(match self {
            Self::Hour => MINUTE,
            Self::Day => 10 * MINUTE,
            Self::Week => HOUR,
            Self::Month => 6 * HOUR,
            Self::Quarter => DAY,
        })
    }

    /// The samples the series is made from: minute ones while they're kept, else hourly ones.
    pub fn resolution(self) -> &'static str {
        match self {
            Self::Hour | Self::Day => "minute",
            Self::Week | Self::Month | Self::Quarter => "hour",
        }
    }
}

/// Deployment query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct DeploymentQuery {
    /// The series' span: `1h`, `24h` (the default), `7d`, `30d` or `90d`.
    pub range: Option<DeploymentRange>,
}

/// What the memory and CPU figures cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum DeploymentScope {
    /// The server's container (the server and its media workers), from its cgroup.
    Container,
    /// The server process alone: the container's figures can't be read here.
    Process,
}

impl From<Scope> for DeploymentScope {
    fn from(scope: Scope) -> Self {
        match scope {
            Scope::Container => Self::Container,
            Scope::Process => Self::Process,
        }
    }
}

/// What's running.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentRelease {
    #[schema(example = "0.0.51")]
    pub version: String,
    /// The Git commit the server was built from.
    pub commit: String,
    /// When this server process started.
    #[serde(with = "time::serde::rfc3339")]
    pub started_at: OffsetDateTime,
    /// Seconds since it started.
    pub uptime_seconds: i64,
    /// When a server of this version and commit first started here; `null` until it's recorded
    /// (within a minute of starting).
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub deployed_at: Option<OffsetDateTime>,
}

/// What the server uses. Figures that can't be read here are `null`.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentServer {
    pub scope: DeploymentScope,
    /// Memory in use, without page cache the system can drop.
    #[schema(required = true)]
    pub memory_used_bytes: Option<i64>,
    /// The container's memory limit; `null` without one.
    #[schema(required = true)]
    pub memory_limit_bytes: Option<i64>,
    /// The machine's memory.
    #[schema(required = true)]
    pub machine_memory_bytes: Option<i64>,
    /// The server process's resident memory.
    #[schema(required = true)]
    pub process_memory_bytes: Option<i64>,
    /// CPU in use, as a percentage of `cpuCores`: since the last reading, at least 5 seconds
    /// before.
    #[schema(required = true, example = 3.5)]
    pub cpu_percent: Option<f64>,
    /// The cores available: the container's CPU limit, or the cores the server may use.
    #[schema(required = true, example = 4.0)]
    pub cpu_cores: Option<f64>,
    /// The server process's threads.
    #[schema(required = true)]
    pub threads: Option<i64>,
    /// Realtime sockets open to this server.
    pub realtime_connections: i64,
    /// Database connections this server holds open.
    pub database_connections: i64,
}

/// What's stored. Figures that can't be read here are `null`.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentDisk {
    /// The database's size on disk.
    #[schema(required = true)]
    pub database_bytes: Option<i64>,
    /// The photos and files stored: the sum of their stored sizes (without an image's smaller
    /// copies). Not the disk space they take: a file stored once for several media rows (sample
    /// people's photos) counts once for each.
    #[schema(required = true)]
    pub media_bytes: Option<i64>,
    /// How many photos and files are stored.
    #[schema(required = true)]
    pub media_files: Option<i64>,
    /// Free space on the media volume.
    #[schema(required = true)]
    pub volume_free_bytes: Option<i64>,
    /// The media volume's size.
    #[schema(required = true)]
    pub volume_total_bytes: Option<i64>,
}

/// How much is in Beacon.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentActivity {
    /// People whose accounts are active.
    #[schema(required = true)]
    pub people_active: Option<i64>,
    /// People with accounts, active or deactivated (not those only invited).
    #[schema(required = true)]
    pub people_total: Option<i64>,
    /// Groups, archived ones included, deleted ones not.
    #[schema(required = true)]
    pub groups: Option<i64>,
    /// Posts, approximately (Postgres's estimate, which includes deleted posts awaiting purge).
    #[schema(required = true)]
    pub posts: Option<i64>,
    /// Chat messages, approximately (Postgres's estimate).
    #[schema(required = true)]
    pub messages: Option<i64>,
}

/// One point of a series: the samples of its time averaged (memory, CPU, threads, connections),
/// or their last value (sizes, space, counts). `null` where nothing was measured.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentPoint {
    /// The start of the time the point covers.
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
    #[schema(required = true)]
    pub memory_used_bytes: Option<i64>,
    #[schema(required = true)]
    pub process_memory_bytes: Option<i64>,
    #[schema(required = true)]
    pub cpu_percent: Option<f64>,
    #[schema(required = true)]
    pub threads: Option<i32>,
    #[schema(required = true)]
    pub realtime_connections: Option<i32>,
    #[schema(required = true)]
    pub database_connections: Option<i32>,
    #[schema(required = true)]
    pub database_bytes: Option<i64>,
    #[schema(required = true)]
    pub media_bytes: Option<i64>,
    #[schema(required = true)]
    pub media_files: Option<i64>,
    #[schema(required = true)]
    pub volume_free_bytes: Option<i64>,
    #[schema(required = true)]
    pub volume_total_bytes: Option<i64>,
    #[schema(required = true)]
    pub people_active: Option<i32>,
    #[schema(required = true)]
    pub people_total: Option<i32>,
    #[schema(required = true)]
    #[sqlx(rename = "groups_total")]
    pub groups: Option<i32>,
    #[schema(required = true)]
    #[sqlx(rename = "posts_total")]
    pub posts: Option<i64>,
    #[schema(required = true)]
    #[sqlx(rename = "messages_total")]
    pub messages: Option<i64>,
}

/// The numbers over a range.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentSeries {
    pub range: DeploymentRange,
    /// The time each point covers, in seconds.
    #[schema(example = 600)]
    pub step_seconds: i64,
    /// Where the range starts.
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    /// Where it ends: now.
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    /// Oldest first; times with no samples have no point.
    pub points: Vec<DeploymentPoint>,
}

/// The Current deployment page.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentStats {
    /// When the current numbers were read: up to 5 seconds before the answer.
    #[serde(with = "time::serde::rfc3339")]
    pub measured_at: OffsetDateTime,
    pub release: DeploymentRelease,
    pub server: DeploymentServer,
    pub disk: DeploymentDisk,
    pub activity: DeploymentActivity,
    pub series: DeploymentSeries,
}

/// The current numbers, shared by callers for [`FRESH_FOR`].
#[derive(Debug, Clone, Copy)]
pub(super) struct Current {
    measured_at: OffsetDateTime,
    figures: Figures,
    deployed_at: Option<OffsetDateTime>,
}

impl super::Deployment {
    /// The current numbers: the fresh ones, or new ones read by one caller at a time while the
    /// others wait for them.
    async fn current(&self, state: &AppState, db: &PgPool) -> Result<Current, sqlx::Error> {
        if let Some(current) = self.fresh() {
            return Ok(current);
        }
        let _refreshing = self.refreshing.lock().await;
        if let Some(current) = self.fresh() {
            return Ok(current);
        }
        let host = self.read_host(state.media()).await;
        let at = Instant::now();
        let cpu_percent = host
            .as_ref()
            .and_then(|(reading, _)| self.observe_cpu(at, reading));
        let database = database_figures(db).await?;
        let deployed_at = deployed_at(db, state.commit()).await?;
        let current = Current {
            measured_at: OffsetDateTime::now_utc(),
            figures: Figures::new(state, db, host, cpu_percent, database),
            deployed_at,
        };
        *self.current.lock().unwrap_or_else(PoisonError::into_inner) = Some((at, current));
        Ok(current)
    }

    fn fresh(&self) -> Option<Current> {
        let last = *self.current.lock().unwrap_or_else(PoisonError::into_inner);
        last.filter(|(at, _)| at.elapsed() < FRESH_FOR)
            .map(|(_, current)| current)
    }
}

/// When the running release was deployed: the newest row of `deployments`, if it's this version
/// and commit.
async fn deployed_at(db: &PgPool, commit: &str) -> Result<Option<OffsetDateTime>, sqlx::Error> {
    sqlx::query_scalar(
        "select started_at from ( \
             select version, commit, started_at from deployments \
             order by started_at desc, id desc limit 1) newest \
         where version = $1 and commit = $2",
    )
    .bind(VERSION)
    .bind(commit)
    .fetch_optional(db)
    .await
}

/// The samples of `range`, a point per step.
async fn series(db: &PgPool, range: DeploymentRange) -> Result<DeploymentSeries, sqlx::Error> {
    let to = OffsetDateTime::now_utc();
    let from = to - range.span();
    let step = i64::try_from(range.step().as_secs()).unwrap_or(i64::MAX);
    let points = sqlx::query_as(concat!(
        "select date_bin($2 * interval '1 second', at, timestamptz '2001-01-01 00:00:00+00') \
                as at, ",
        aggregates!(),
        " from deployment_samples \
          where resolution = $1 and at >= $3 \
          group by 1 order by 1"
    ))
    .bind(range.resolution())
    .bind(step)
    .bind(from)
    .fetch_all(db)
    .await?;
    Ok(DeploymentSeries {
        range,
        step_seconds: step,
        from,
        to,
        points,
    })
}

impl DeploymentStats {
    fn new(state: &AppState, current: Current, series: DeploymentSeries) -> Self {
        let Current {
            measured_at,
            figures,
            deployed_at,
        } = current;
        let started_at = started_at(state);
        let host = figures.host;
        let database = figures.database;
        Self {
            measured_at,
            release: DeploymentRelease {
                version: VERSION.to_owned(),
                commit: state.commit().to_owned(),
                started_at,
                uptime_seconds: (measured_at - started_at).whole_seconds().max(0),
                deployed_at,
            },
            server: DeploymentServer {
                scope: host.scope.into(),
                memory_used_bytes: big(host.memory_used),
                memory_limit_bytes: big(host.memory_limit),
                machine_memory_bytes: big(host.machine_memory),
                process_memory_bytes: big(host.process_memory),
                cpu_percent: figures.cpu_percent,
                cpu_cores: host.cpu_cores,
                threads: big(host.threads),
                realtime_connections: figures.realtime_connections,
                database_connections: figures.database_connections,
            },
            disk: DeploymentDisk {
                database_bytes: database.database_bytes,
                media_bytes: database.media_bytes,
                media_files: database.media_files,
                volume_free_bytes: big(figures.volume.free),
                volume_total_bytes: big(figures.volume.total),
            },
            activity: DeploymentActivity {
                people_active: database.people_active,
                people_total: database.people_total,
                groups: database.groups_total,
                posts: database.posts_total,
                messages: database.messages_total,
            },
            series,
        }
    }
}

/// Current deployment
///
/// What's running (version, commit, when it started and was deployed), what the server uses
/// (memory, CPU, threads, connections), what's stored (the database, media, the media volume's
/// space) and how much is in Beacon, with one series for `range`: `1h` and `24h` from one-minute
/// samples (a point a minute, every 10 minutes), `7d`, `30d` and `90d` from hourly ones (a point
/// an hour, every 6 hours, a day). Figures that can't be read here are `null`. The current
/// numbers are shared between callers for 5 seconds. For owners and admins; 30 a minute.
#[utoipa::path(
    get,
    path = "/v1/admin/deployment",
    tag = "admin",
    operation_id = "getDeploymentStats",
    security(("session" = []), ("bearer" = [])),
    params(DeploymentQuery),
    responses(
        (status = 200, description = "The current deployment's numbers.", body = DeploymentStats),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: an unknown `range`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`: over 30 a minute.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiQuery(query): ApiQuery<DeploymentQuery>,
) -> Result<Json<DeploymentStats>, ApiError> {
    if !policy::can_view_deployment(auth.user.org_role) {
        return Err(ApiError::Forbidden(
            "Only owners and admins can see the current deployment.",
        ));
    }
    state
        .rate_limiter()
        .check(&[(Limit::DeploymentStats, rate_limit::user_key(auth.user.id))])?;
    let range = query.range.unwrap_or_default();
    let current = state.deployment().current(&state, &auth.db).await?;
    let series = series(&auth.db, range).await?;
    Ok(Json(DeploymentStats::new(&state, current, series)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RANGES: [DeploymentRange; 5] = [
        DeploymentRange::Hour,
        DeploymentRange::Day,
        DeploymentRange::Week,
        DeploymentRange::Month,
        DeploymentRange::Quarter,
    ];

    #[test]
    fn ranges_pick_their_steps_and_samples() {
        let table: Vec<(String, u64, u64, &str)> = RANGES
            .into_iter()
            .map(|range| {
                (
                    serde_json::to_value(range)
                        .unwrap()
                        .as_str()
                        .unwrap()
                        .to_owned(),
                    range.span().as_secs() / 3600,
                    range.step().as_secs() / 60,
                    range.resolution(),
                )
            })
            .collect();
        assert_eq!(
            table,
            [
                ("1h".to_owned(), 1, 1, "minute"),
                ("24h".to_owned(), 24, 10, "minute"),
                ("7d".to_owned(), 168, 60, "hour"),
                ("30d".to_owned(), 720, 360, "hour"),
                ("90d".to_owned(), 2160, 1440, "hour"),
            ]
        );
        assert_eq!(DeploymentRange::default(), DeploymentRange::Day);
    }

    #[test]
    fn no_series_has_more_than_168_points() {
        for range in RANGES {
            let points = range.span().as_secs() / range.step().as_secs();
            assert!(points <= 168, "{range:?}: {points}");
        }
    }

    #[test]
    fn minute_ranges_fit_in_what_minute_samples_keep() {
        for range in RANGES {
            if range.resolution() == "minute" {
                assert!(
                    range.span() <= super::super::sampler::MINUTES_KEPT,
                    "{range:?}"
                );
            } else {
                assert!(
                    range.span() <= super::super::sampler::HOURS_KEPT,
                    "{range:?}"
                );
            }
        }
    }
}
