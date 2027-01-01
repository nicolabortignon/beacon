//! State shared by every request handler.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use sqlx::PgPool;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::auth::password::Passwords;
use crate::auth::rate_limit::RateLimiter;
use crate::config::{PublicUrl, TrustedProxies};
use crate::media::Media;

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

    /// State for tests: commit `test`, no database, no media store and no web app.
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

    /// Attempt counters for sign-in, setup and invite acceptance.
    pub fn rate_limiter(&self) -> &RateLimiter {
        &self.inner.rate_limiter
    }

    /// Makes a connected, migrated pool available to handlers. A pool can be set only once;
    /// later calls hand theirs back.
    pub fn set_db(&self, pool: PgPool) -> Result<(), PgPool> {
        self.inner.db.set(pool)
    }
}
