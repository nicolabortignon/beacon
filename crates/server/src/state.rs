//! State shared by every request handler.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use sqlx::PgPool;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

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
            }),
        }
    }

    /// State for tests: commit `test`, no database and no web app.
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

    /// Makes a connected, migrated pool available to handlers. A pool can be set only once;
    /// later calls hand theirs back.
    pub fn set_db(&self, pool: PgPool) -> Result<(), PgPool> {
        self.inner.db.set(pool)
    }
}
