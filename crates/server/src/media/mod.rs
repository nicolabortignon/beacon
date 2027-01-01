//! Media: uploads, the images and files attached to posts, and serving them.
//!
//! The bytes live in a [`MediaStore`](store::MediaStore) (a directory, `BEACON_MEDIA_DIR`); the
//! `media` table describes each item and who may read it.

pub mod store;

use std::fmt;
use std::io;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::StatusCode;
use axum::http::request::Parts;

use crate::AppState;
use crate::http::ApiError;
use store::MediaStore;

/// Uploads are refused (`storage_full`) when the media volume has less than this free.
pub const MIN_FREE_SPACE: u64 = 2 * 1024 * 1024 * 1024;

/// How the server stores and processes media. Clones share the same store and budget.
#[derive(Clone)]
pub struct Media {
    inner: Arc<Inner>,
}

struct Inner {
    store: Arc<dyn MediaStore>,
    upload_max_bytes: u64,
    free_space: Box<dyn Fn() -> io::Result<u64> + Send + Sync>,
}

impl Media {
    /// Media kept in `store`, taking uploads of up to `upload_max_bytes`.
    pub fn new(store: impl MediaStore, upload_max_bytes: u64) -> Self {
        let store: Arc<dyn MediaStore> = Arc::new(store);
        let measured = store.clone();
        Self {
            inner: Arc::new(Inner {
                store,
                upload_max_bytes,
                free_space: Box::new(move || measured.available_space()),
            }),
        }
    }

    /// Replaces how free space is measured, so tests can pretend the volume is full. Call before
    /// sharing.
    pub fn with_free_space(
        mut self,
        free_space: impl Fn() -> io::Result<u64> + Send + Sync + 'static,
    ) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("free space is measured differently only before sharing")
            .free_space = Box::new(free_space);
        self
    }

    pub fn store(&self) -> &dyn MediaStore {
        self.inner.store.as_ref()
    }

    /// The largest upload, in bytes (`BEACON_UPLOAD_MAX_MB`).
    pub fn upload_max_bytes(&self) -> u64 {
        self.inner.upload_max_bytes
    }

    /// Bytes free on the media volume.
    pub fn free_space(&self) -> io::Result<u64> {
        (self.inner.free_space)()
    }
}

impl fmt::Debug for Media {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Media")
            .field("store", &self.inner.store)
            .field("upload_max_bytes", &self.inner.upload_max_bytes)
            .finish_non_exhaustive()
    }
}

/// The media store, for handlers. Answers 503 on a server without one (only ever in tests:
/// serving refuses to start without `BEACON_MEDIA_DIR`).
impl FromRequestParts<AppState> for Media {
    type Rejection = ApiError;

    async fn from_request_parts(_: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        state.media().cloned().ok_or_else(|| ApiError::Rejected {
            status: StatusCode::SERVICE_UNAVAILABLE,
            detail: "Media storage isn't available.".to_owned(),
        })
    }
}
