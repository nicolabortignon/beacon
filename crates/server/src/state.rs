//! State shared by every request handler.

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
    db: OnceLock<PgPool>,
}

impl AppState {
    /// Creates the state for a server built from `commit`, without a database yet.
    pub fn new(commit: impl Into<String>) -> Self {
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
                db: OnceLock::new(),
            }),
        }
    }

    /// State for tests: commit `test` and no database.
    pub fn for_tests() -> Self {
        Self::new("test")
    }

    /// Git commit the server was built from.
    pub fn commit(&self) -> &str {
        &self.inner.commit
    }

    /// When the server started, as an RFC 3339 timestamp in UTC.
    pub fn started_at(&self) -> &str {
        &self.inner.started_at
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
