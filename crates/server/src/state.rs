//! State shared by every request handler.

use std::sync::Arc;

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
}

impl AppState {
    /// Creates the state for a server built from `commit`.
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
}
