//! State shared by every request handler.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use sqlx::PgPool;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::auth::password::Passwords;
use crate::auth::rate_limit::RateLimiter;
use crate::config::{PublicUrl, TrustedProxies};
use crate::deployment::{Deployment, Probe};
use crate::http::health::Readiness;
use crate::jobs::JobSignal;
use crate::link_previews::LinkPreviews;
use crate::media::Media;
use crate::realtime::{Limits, Realtime};

/// Shared application state. Clones are cheap and share the same data.
#[derive(Clone, Debug)]
pub struct AppState {
    inner: Arc<Inner>,
}

#[derive(Debug)]
struct Inner {
    commit: String,
    started_at: String,
    web_dir: PathBuf,
    db: OnceLock<PgPool>,
    public_url: Option<PublicUrl>,
    trusted_proxies: TrustedProxies,
    passwords: Passwords,
    rate_limiter: RateLimiter,
    media: Option<Media>,
    link_previews: LinkPreviews,
    jobs: JobSignal,
    readiness: Readiness,
    sample_data: bool,
    hsts_max_age: Option<u32>,
    realtime: Realtime,
    deployment: Deployment,
}

impl AppState {
    /// Creates the state for a server built from `commit` that serves the web app in `web_dir`.
    /// The database is added later, once connected.
    pub fn new(commit: impl Into<String>, web_dir: impl Into<PathBuf>) -> Self {
        let now = OffsetDateTime::now_utc();
        let started_at = now
            .replace_nanosecond(0)
            .unwrap_or(now)
            .format(&Rfc3339)
            .expect("the current UTC time formats as RFC 3339");
        Self {
            inner: Arc::new(Inner {
                commit: commit.into(),
                started_at,
                web_dir: web_dir.into(),
                db: OnceLock::new(),
                public_url: None,
                trusted_proxies: TrustedProxies::default(),
                passwords: Passwords::default(),
                rate_limiter: RateLimiter::default(),
                media: None,
                link_previews: LinkPreviews::off(),
                jobs: JobSignal::default(),
                readiness: Readiness::default(),
                sample_data: false,
                hsts_max_age: None,
                realtime: Realtime::default(),
                deployment: Deployment::default(),
            }),
        }
    }

    /// Sets where people reach Beacon (`BEACON_PUBLIC_URL`). Call before sharing the state.
    pub fn with_public_url(mut self, public_url: Option<PublicUrl>) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("the public URL is set before the state is shared")
            .public_url = public_url;
        self
    }

    /// Sets where media is stored and how uploads are limited. Call before sharing the state.
    pub fn with_media(mut self, media: Media) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("media is set before the state is shared")
            .media = Some(media);
        self
    }

    /// Sets how link previews are fetched, or that they're off (the default). Call before sharing
    /// the state.
    pub fn with_link_previews(mut self, link_previews: LinkPreviews) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("link previews are set before the state is shared")
            .link_previews = link_previews;
        self
    }

    /// State for tests: commit `test`, no database, no media store, link previews off and no web
    /// app.
    pub fn for_tests() -> Self {
        Self::new("test", "/nonexistent/beacon/web")
    }

    /// Git commit the server was built from.
    pub fn commit(&self) -> &str {
        &self.inner.commit
    }

    /// When the server started, as an RFC 3339 timestamp in UTC.
    pub fn started_at(&self) -> &str {
        &self.inner.started_at
    }

    /// Directory of the built web app.
    pub fn web_dir(&self) -> &Path {
        &self.inner.web_dir
    }

    /// The database pool, once connected and migrated.
    pub fn db(&self) -> Option<&PgPool> {
        self.inner.db.get()
    }

    /// Sets the reverse proxies whose forwarding headers are believed
    /// (`BEACON_TRUSTED_PROXIES`). Call before sharing the state.
    pub fn with_trusted_proxies(mut self, trusted_proxies: TrustedProxies) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("trusted proxies are set before the state is shared")
            .trusted_proxies = trusted_proxies;
        self
    }

    /// The reverse proxies whose forwarding headers are believed.
    pub fn trusted_proxies(&self) -> &TrustedProxies {
        &self.inner.trusted_proxies
    }

    /// Where people reach Beacon, if configured.
    pub fn public_url(&self) -> Option<&PublicUrl> {
        self.inner.public_url.as_ref()
    }

    /// Password hashing, a few at a time.
    pub fn passwords(&self) -> &Passwords {
        &self.inner.passwords
    }

    /// Where media is stored. Always set when serving; tests may leave it out.
    pub fn media(&self) -> Option<&Media> {
        self.inner.media.as_ref()
    }

    /// Whether link previews are on, and how they're fetched.
    pub fn link_previews(&self) -> &LinkPreviews {
        &self.inner.link_previews
    }

    /// Wakes this process's job worker.
    pub fn jobs(&self) -> &JobSignal {
        &self.inner.jobs
    }

    /// The last readiness answer, reused for a few seconds.
    pub(crate) fn readiness(&self) -> &Readiness {
        &self.inner.readiness
    }

    /// Attempt counters for sign-in, setup and invite acceptance.
    pub fn rate_limiter(&self) -> &RateLimiter {
        &self.inner.rate_limiter
    }

    /// Turns the sample-data endpoints on (`BEACON_SAMPLE_DATA=on`). Call before sharing the
    /// state.
    pub fn with_sample_data(mut self, on: bool) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("sample data is set before the state is shared")
            .sample_data = on;
        self
    }

    /// Sets the realtime stream's limits, for tests; servers use [`Limits::default`]. Call before
    /// sharing the state.
    pub fn with_realtime_limits(mut self, limits: Limits) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("realtime limits are set before the state is shared")
            .realtime = Realtime::new(limits);
        self
    }

    /// The realtime stream: its sockets, and the dispatcher's wake-up.
    pub fn realtime(&self) -> &Realtime {
        &self.inner.realtime
    }

    /// Reads the host from `probe` for the Current deployment page, for tests; servers read this
    /// machine. Call before sharing the state.
    pub fn with_deployment_probe(mut self, probe: Probe) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("the deployment probe is set before the state is shared")
            .deployment = Deployment::new(probe);
        self
    }

    /// The Current deployment page's per-process state: the host's readers, its CPU gauge and
    /// cached numbers.
    pub fn deployment(&self) -> &Deployment {
        &self.inner.deployment
    }

    /// Whether owners may add and remove sample data.
    pub fn sample_data(&self) -> bool {
        self.inner.sample_data
    }

    /// Sets HSTS's max-age in seconds (`BEACON_HSTS_MAX_AGE`), or leaves HSTS off (`None`, the
    /// default). Call before sharing the state.
    pub fn with_hsts_max_age(mut self, max_age: Option<u32>) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("HSTS is set before the state is shared")
            .hsts_max_age = max_age;
        self
    }

    /// HSTS's max-age in seconds, if it's on.
    pub fn hsts_max_age(&self) -> Option<u32> {
        self.inner.hsts_max_age
    }

    /// Makes a connected, migrated pool available to handlers. A pool can be set only once;
    /// later calls hand theirs back.
    pub fn set_db(&self, pool: PgPool) -> Result<(), PgPool> {
        self.inner.db.set(pool)
    }
}
