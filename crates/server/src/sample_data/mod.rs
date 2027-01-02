//! Sample data: a made-up organisation an owner can add to try Beacon out, and remove again
//! exactly (see `docs/plans/2027-01-01-sample-data.md`).
//!
//! - **Gate.** `BEACON_SAMPLE_DATA=on` turns the endpoints on; off, they answer 404 to everyone.
//! - **Owners only**, and every change is audited in the transaction that makes it.
//! - **One run at a time.** A run (adding or removing) holds a Postgres advisory lock on a
//!   connection of its own for as long as it works. Reading the status looks the lock up in
//!   `pg_locks` without taking it, so a run whose server stopped (taking the connection, and the
//!   lock, with it) shows as failed.
//! - **Atomic.** Adding is one transaction and so is removing, on the run's connection. Progress
//!   is written through other connections, so it can be read while the run works.
//! - **Statistics.** Once adding has committed, and before the run lets go, the tables it filled
//!   are analysed (`write::analyse`), so nothing after it, removing included, is planned for the
//!   empty tables Postgres may still believe in.
//! - **Photos.** Two thirds of sample people have a profile photo, from photos bundled with the
//!   server (see `photos`). Their rows are on record, nobody's yet, before adding's transaction,
//!   which gives them to their people; a failed run takes them back, and the clean-up takes those
//!   of a run cut off. Removing deletes them, rows in its transaction and files after it.

pub mod generate;
mod names;
mod photos;
mod remove;
mod text;
mod write;

use std::borrow::Cow;
use std::net::IpAddr;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgExecutor, PgPool};
use time::OffsetDateTime;
use utoipa::openapi::schema::{ObjectBuilder, Schema, Type};
use utoipa::openapi::{KnownFormat, RefOr, SchemaFormat};
use utoipa::{PartialSchema, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, Problem};
use crate::policy;

pub use generate::{SEED, SampleOrg, generate};

/// The advisory lock a run holds, as the two-key form (`classid`, `objid` in `pg_locks`), which
/// can't collide with the one-key locks used elsewhere: `pg_advisory_lock(LOCK_CLASS, LOCK_KEY)`.
pub const LOCK_CLASS: i32 = 0x5344_4154; // "SDAT"
pub const LOCK_KEY: i32 = 1;

/// What a failed run tells the owner.
const ADD_FAILED: &str = "Sample data couldn't be added, so nothing was kept. Try again; if it \
                          fails again, the server log says why.";
const REMOVE_FAILED: &str = "Sample data couldn't be removed, so nothing was deleted. Try again; \
                             if it fails again, the server log says why.";
const ADD_INTERRUPTED: &str = "The server stopped before sample data was added, so nothing was \
                               kept. Try again.";
const REMOVE_INTERRUPTED: &str = "The server stopped before sample data was removed, so nothing \
                                  was deleted. Remove it again.";

/// How many sample people to add: 50, 300 or 3,000.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SampleDataSize(u32);

impl SampleDataSize {
    /// The sizes on offer.
    pub const ALL: [u32; 3] = [50, 300, 3000];

    /// `people`, if it's one of the sizes on offer.
    pub fn new(people: u32) -> Option<Self> {
        Self::ALL.contains(&people).then_some(Self(people))
    }

    pub fn people(self) -> u32 {
        self.0
    }
}

impl PartialSchema for SampleDataSize {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Integer)
            .format(Some(SchemaFormat::KnownFormat(KnownFormat::Int32)))
            .enum_values(Some(Self::ALL))
            .description(Some("How many sample people: 50, 300 or 3,000."))
            .into()
    }
}

impl ToSchema for SampleDataSize {
    fn name() -> Cow<'static, str> {
        Cow::Borrowed("SampleDataSize")
    }
}

/// Where sample data stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SampleDataState {
    /// There's none.
    None,
    /// It's being added.
    Adding,
    /// It's there.
    Ready,
    /// It's being removed.
    Removing,
    /// The last run failed or was cut off; `message` says what happened.
    Failed,
}

/// What adding sample data is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SampleDataStep {
    /// People and their reporting lines.
    People,
    Groups,
    Posts,
    /// Comments, reactions and polls, and chats.
    Engagement,
    /// Who has seen each post.
    Views,
    Finishing,
}

impl SampleDataStep {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::People => "people",
            Self::Groups => "groups",
            Self::Posts => "posts",
            Self::Engagement => "engagement",
            Self::Views => "views",
            Self::Finishing => "finishing",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        [
            Self::People,
            Self::Groups,
            Self::Posts,
            Self::Engagement,
            Self::Views,
            Self::Finishing,
        ]
        .into_iter()
        .find(|step| step.as_str() == value)
    }
}

/// How much sample data there is, by kind.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SampleDataCounts {
    pub people: i64,
    pub groups: i64,
    pub posts: i64,
    pub polls: i64,
    /// Comments and replies.
    pub comments: i64,
    /// Reactions to posts and comments.
    pub reactions: i64,
    pub votes: i64,
    pub views: i64,
    /// Chat conversations, one-to-one and group. (Counts stored before chat have none.)
    #[serde(default)]
    #[schema(required = true)]
    pub conversations: i64,
    /// Chat messages.
    #[serde(default)]
    #[schema(required = true)]
    pub messages: i64,
}

/// Where sample data stands, and what the owner can do about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SampleDataStatus {
    pub state: SampleDataState,
    /// The size asked for: while adding, once ready, and when adding failed.
    #[schema(required = true)]
    pub people: Option<SampleDataSize>,
    /// How far along, from 0 to 100, while adding or removing.
    #[schema(required = true, minimum = 0, maximum = 100)]
    pub progress: Option<i32>,
    /// What adding is doing.
    #[schema(required = true)]
    pub step: Option<SampleDataStep>,
    /// Once ready: what was added.
    #[schema(required = true)]
    pub counts: Option<SampleDataCounts>,
    /// When the last run failed: what happened, for people.
    #[schema(required = true)]
    pub message: Option<String>,
    /// When the current or last run started.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub started_at: Option<OffsetDateTime>,
    /// When the last run finished (ready or failed).
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub finished_at: Option<OffsetDateTime>,
    /// Adding is possible: nothing is running and there's no sample data.
    pub can_add: bool,
    /// Removing is possible: nothing is running, and there's sample data or a failed run.
    pub can_remove: bool,
}

/// Add sample data.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddSampleDataRequest {
    pub people: SampleDataSize,
}

/// The status table's row, with whether a run holds the lock and whether sample data exists.
#[derive(Debug, sqlx::FromRow)]
struct StatusRow {
    state: Option<String>,
    people: Option<i32>,
    progress: Option<i16>,
    step: Option<String>,
    counts: Option<sqlx::types::Json<SampleDataCounts>>,
    message: Option<String>,
    started_at: Option<OffsetDateTime>,
    finished_at: Option<OffsetDateTime>,
    running: bool,
    present: bool,
}

/// Whether a run holds the lock, as a literal for `concat!`: looked up, never taken.
macro_rules! sql_running {
    () => {
        "exists (select 1 from pg_locks where locktype = 'advisory' and granted \
                 and database = (select oid from pg_database where datname = current_database()) \
                 and classid::int8 = $1 and objid::int8 = $2 and objsubid = 2)"
    };
}

async fn load_row(db: impl PgExecutor<'_>) -> Result<StatusRow, sqlx::Error> {
    sqlx::query_as(concat!(
        "select s.state, s.people, s.progress, s.step, s.counts, s.message, s.started_at, \
                s.finished_at, ",
        sql_running!(),
        " as running, \
         (exists (select 1 from users where is_sample) \
          or exists (select 1 from groups where is_sample)) as present \
         from (select 1) one left join sample_data s on true"
    ))
    .bind(i64::from(LOCK_CLASS))
    .bind(i64::from(LOCK_KEY))
    .fetch_one(db)
    .await
}

impl StatusRow {
    /// The status as the owner sees it: a row left adding or removing with nobody holding the
    /// run lock belongs to a run that never finished.
    fn status(self) -> SampleDataStatus {
        let live = self.running;
        let (state, message) = match self.state.as_deref() {
            None if self.present => (SampleDataState::Ready, None),
            None => (SampleDataState::None, None),
            Some("adding") if live => (SampleDataState::Adding, None),
            Some("adding") => (SampleDataState::Failed, Some(ADD_INTERRUPTED.to_owned())),
            Some("removing") if live => (SampleDataState::Removing, None),
            Some("removing") => (SampleDataState::Failed, Some(REMOVE_INTERRUPTED.to_owned())),
            Some("ready") => (SampleDataState::Ready, None),
            Some(_) => (SampleDataState::Failed, self.message.clone()),
        };
        let busy = matches!(state, SampleDataState::Adding | SampleDataState::Removing);
        let working = busy.then(|| self.progress.map(i32::from)).flatten();
        SampleDataStatus {
            state,
            people: match state {
                SampleDataState::Adding | SampleDataState::Ready | SampleDataState::Failed => self
                    .people
                    .and_then(|people| u32::try_from(people).ok())
                    .and_then(SampleDataSize::new),
                _ => None,
            },
            progress: working,
            step: match state {
                SampleDataState::Adding => self.step.as_deref().and_then(SampleDataStep::parse),
                _ => None,
            },
            counts: match state {
                SampleDataState::Ready => self.counts.map(|counts| counts.0),
                _ => None,
            },
            message,
            started_at: self.started_at,
            finished_at: match state {
                SampleDataState::Ready | SampleDataState::Failed => self.finished_at,
                _ => None,
            },
            can_add: !busy && !self.present,
            can_remove: !busy
                && (self.present
                    || matches!(state, SampleDataState::Ready | SampleDataState::Failed)),
        }
    }
}

/// The current status.
pub async fn status_of(db: &PgPool) -> Result<SampleDataStatus, sqlx::Error> {
    Ok(load_row(db).await?.status())
}

/// Refuses unless sample data is turned on: as if the endpoint didn't exist.
fn gate(state: &AppState) -> Result<(), ApiError> {
    if state.sample_data() {
        Ok(())
    } else {
        Err(ApiError::NotFound)
    }
}

/// The caller, if they're an owner. The gate is checked first, so when sample data is off the
/// endpoints answer 404 to everyone, signed in or not.
fn owner(state: &AppState, auth: Result<AuthSession, ApiError>) -> Result<AuthSession, ApiError> {
    gate(state)?;
    let auth = auth?;
    if policy::can_manage_sample_data(auth.user.org_role) {
        Ok(auth)
    } else {
        Err(ApiError::Forbidden(
            "Only owners can add or remove sample data.",
        ))
    }
}

/// A connection holding the run lock, taken out of the pool: if the server stops, the
/// connection closes and the lock goes with it.
struct RunLock {
    conn: PgConnection,
}

impl RunLock {
    /// The lock, unless another run holds it.
    async fn try_claim(db: &PgPool) -> Result<Option<Self>, sqlx::Error> {
        let mut conn = db.acquire().await?.detach();
        let claimed: bool = sqlx::query_scalar("select pg_try_advisory_lock($1, $2)")
            .bind(LOCK_CLASS)
            .bind(LOCK_KEY)
            .fetch_one(&mut conn)
            .await?;
        if claimed {
            Ok(Some(Self { conn }))
        } else {
            let _ = sqlx::Connection::close(conn).await;
            Ok(None)
        }
    }

    /// Lets go of the lock by closing the connection.
    async fn release(self) {
        let _ = sqlx::Connection::close(self.conn).await;
    }

    /// Records that the run failed, with `message`, then lets go of the lock. It's written on the
    /// run's own connection: that rolls back the transaction the run left first (sqlx sends the
    /// rollback before anything else on the connection), freeing the rows it locked before
    /// anything waits for the pool, whose connections may all be waiting for those rows; and the
    /// lock is still held, so no other run starts in between. If that connection is broken, it
    /// tries through the pool once the lock has gone.
    async fn fail(mut self, db: &PgPool, message: &str) {
        let recorded = record_failure(&mut self.conn, message).await;
        self.release().await;
        if let Err(error) = recorded {
            tracing::warn!(error = %error, "recording the failure on the run's connection");
            if let Err(error) = record_failure(db, message).await {
                tracing::error!(error = %error, "recording that sample data failed");
            }
        }
    }
}

/// Who asked for a run, for the audit log.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Requester {
    pub user: Uuid,
    pub ip: Option<IpAddr>,
}

/// How long a progress write waits for a connection of the pool before it's skipped.
const PROGRESS_WAIT: Duration = Duration::from_millis(100);

/// Writes progress to the status table through the pool, so it can be read while the run's
/// transaction is open. Only writes when something changed.
pub(crate) struct Progress {
    db: PgPool,
    last: Option<(Option<SampleDataStep>, i16)>,
}

impl Progress {
    fn new(db: PgPool) -> Self {
        Self { db, last: None }
    }

    /// Records `step` (adding only) and `percent` done. Progress is only for show: if it can't
    /// be written, the run carries on. Nor does it wait long for a connection: requests waiting
    /// for the rows the run has locked can hold every connection of the pool, and none would come
    /// back before the run finished.
    pub async fn set(&mut self, step: Option<SampleDataStep>, percent: u8) {
        let percent = i16::from(percent.min(100));
        if self.last == Some((step, percent)) {
            return;
        }
        self.last = Some((step, percent));
        let Ok(Ok(mut conn)) = tokio::time::timeout(PROGRESS_WAIT, self.db.acquire()).await else {
            tracing::debug!("no connection to spare for sample data progress, so it's skipped");
            return;
        };
        let result = sqlx::query(
            "update sample_data set progress = $1, step = coalesce($2, step), updated_at = now() \
             where state in ('adding', 'removing')",
        )
        .bind(percent)
        .bind(step.map(SampleDataStep::as_str))
        .execute(&mut *conn)
        .await;
        if let Err(error) = result {
            tracing::warn!(error = %error, "recording sample data progress");
        }
    }
}

/// Sample data
///
/// Where sample data stands: none, being added (with progress), ready (with what was added),
/// being removed, or failed (with what happened), and whether it can be added or removed now.
/// For owners. Answers 404 unless the server runs with `BEACON_SAMPLE_DATA=on`.
#[utoipa::path(
    get,
    path = "/v1/admin/sample-data",
    tag = "admin",
    operation_id = "getSampleData",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "Where sample data stands.", body = SampleDataStatus),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: sample data is turned off on this server.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn status(
    State(state): State<AppState>,
    auth: Result<AuthSession, ApiError>,
) -> Result<Json<SampleDataStatus>, ApiError> {
    let auth = owner(&state, auth)?;
    Ok(Json(status_of(&auth.db).await?))
}

/// Add sample data
///
/// Starts adding a made-up organisation of `people` sample people (50, 300 or 3,000), with a
/// reporting tree, groups, and posts from the last 30 days with comments, reactions, polls and
/// views, and answers straight away; follow it with `GET`. Sample people can't sign in. For
/// owners; one run at a time. Answers 404 unless the server runs with `BEACON_SAMPLE_DATA=on`.
#[utoipa::path(
    post,
    path = "/v1/admin/sample-data",
    tag = "admin",
    operation_id = "addSampleData",
    security(("session" = []), ("bearer" = [])),
    request_body = AddSampleDataRequest,
    responses(
        (status = 202, description = "Adding has started.", body = SampleDataStatus),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: sample data is turned off on this server.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`sample_data_busy`: sample data is being added or removed; `sample_data_exists`: it's already there.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `people` isn't 50, 300 or 3,000.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn add(
    State(state): State<AppState>,
    auth: Result<AuthSession, ApiError>,
    request: Result<ApiJson<AddSampleDataRequest>, ApiError>,
) -> Result<(StatusCode, Json<SampleDataStatus>), ApiError> {
    let auth = owner(&state, auth)?;
    let ApiJson(request) = request?;
    let size = SampleDataSize::new(request.people.people())
        .ok_or_else(|| ApiError::invalid("people", "Choose 50, 300 or 3,000 people."))?;
    let Some(mut lock) = RunLock::try_claim(&auth.db).await? else {
        return Err(ApiError::SampleDataBusy);
    };
    let started = async {
        let row = load_row(&mut lock.conn).await?;
        if row.present {
            return Err(ApiError::SampleDataExists);
        }
        sqlx::query(
            "insert into sample_data (id, state, people, progress, step) \
             values (1, 'adding', $1, 0, 'people') \
             on conflict (id) do update set state = 'adding', people = $1, progress = 0, \
                 step = 'people', counts = null, message = null, started_at = now(), \
                 finished_at = null, updated_at = now()",
        )
        .bind(size.people() as i32)
        .execute(&mut lock.conn)
        .await?;
        // The new run's row, with its lock held: adding, at 0%.
        Ok(load_row(&mut lock.conn).await?.status())
    }
    .await;
    let status = match started {
        Ok(status) => status,
        Err(error) => {
            lock.release().await;
            return Err(error);
        }
    };

    let requester = Requester {
        user: auth.user.id,
        ip: auth.meta.ip,
    };
    let db = auth.db.clone();
    let media = state.media().cloned();
    tokio::spawn(async move {
        let mut progress = Progress::new(db.clone());
        let result = write::add(
            &mut lock.conn,
            &mut progress,
            size,
            requester,
            media.as_ref(),
        )
        .await;
        match result {
            Ok(()) => {
                // Before letting go, so a removal never plans on the statistics from before.
                write::analyse(&mut lock.conn).await;
                lock.release().await;
            }
            Err(error) => {
                tracing::error!(error = format!("{error:#}"), "adding sample data failed");
                lock.fail(&db, ADD_FAILED).await;
            }
        }
    });
    Ok((StatusCode::ACCEPTED, Json(status)))
}

/// Remove sample data
///
/// Starts removing everything sample and answers straight away; follow it with `GET`. It
/// deletes every sample person and sample group, everything sample people wrote or did anywhere,
/// and everything attached to sample posts or inside sample groups, including what real people
/// did there (posts, comments, replies, reactions, votes and views, and memberships of and
/// requests to join sample groups). Real posts and comments that mention a sample person stay
/// as written. While real people report to sample people, nothing
/// is removed and the run fails saying so. With nothing to remove it only clears a failed
/// status. For owners; one run at a time. Answers 404 unless the server runs with
/// `BEACON_SAMPLE_DATA=on`.
#[utoipa::path(
    delete,
    path = "/v1/admin/sample-data",
    tag = "admin",
    operation_id = "removeSampleData",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 202, description = "Removing has started.", body = SampleDataStatus),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: sample data is turned off on this server.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`sample_data_busy`: sample data is being added or removed.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove(
    State(state): State<AppState>,
    auth: Result<AuthSession, ApiError>,
) -> Result<(StatusCode, Json<SampleDataStatus>), ApiError> {
    let auth = owner(&state, auth)?;
    let Some(mut lock) = RunLock::try_claim(&auth.db).await? else {
        return Err(ApiError::SampleDataBusy);
    };
    let started = async {
        sqlx::query(
            "insert into sample_data (id, state, progress) values (1, 'removing', 0) \
             on conflict (id) do update set state = 'removing', people = null, progress = 0, \
                 step = null, counts = null, message = null, started_at = now(), \
                 finished_at = null, updated_at = now()",
        )
        .execute(&mut lock.conn)
        .await?;
        // The new run's row, with its lock held: removing, at 0%.
        load_row(&mut lock.conn).await
    }
    .await;
    let status = match started {
        Ok(row) => row.status(),
        Err(error) => {
            lock.release().await;
            return Err(error.into());
        }
    };

    let requester = Requester {
        user: auth.user.id,
        ip: auth.meta.ip,
    };
    let db = auth.db.clone();
    let media = state.media().cloned();
    tokio::spawn(async move {
        let mut progress = Progress::new(db.clone());
        let result = remove::remove(&mut lock.conn, &mut progress, requester, media.as_ref()).await;
        match result {
            Ok(()) => lock.release().await,
            Err(error) => match error.downcast_ref::<remove::Refusal>() {
                Some(refusal) => {
                    tracing::warn!(reason = %refusal, "sample data wasn't removed");
                    lock.fail(&db, &refusal.to_string()).await;
                }
                None => {
                    tracing::error!(error = format!("{error:#}"), "removing sample data failed");
                    lock.fail(&db, REMOVE_FAILED).await;
                }
            },
        }
    });
    Ok((StatusCode::ACCEPTED, Json(status)))
}

/// Records that the run failed, with `message` for the owner. If even that fails, the status
/// still reads as failed once the run lets go of its lock.
async fn record_failure<'e>(
    db: impl sqlx::PgExecutor<'e>,
    message: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update sample_data set state = 'failed', message = $1, finished_at = now(), \
             updated_at = now() \
         where state in ('adding', 'removing')",
    )
    .bind(message)
    .execute(db)
    .await?;
    Ok(())
}
