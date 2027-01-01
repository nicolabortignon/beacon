//! Media: uploads, the images and files attached to posts, link previews, and serving them.
//!
//! The bytes live in a [`MediaStore`](store::MediaStore) (a directory, `BEACON_MEDIA_DIR`); the
//! `media` table describes each item and who may read it. The API types mirror
//! `packages/core/src/media.ts`.

pub mod store;

use std::fmt;
use std::io;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::StatusCode;
use axum::http::request::Parts;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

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

/// JPEG, PNG, GIF and WebP uploads become images; everything else is a file, served only as a
/// download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum AttachmentKind {
    Image,
    File,
}

/// Paths under the server's origin, such as `/api/v1/media/{id}/large`. Add `?download=1` to
/// download. `full`: long side up to 4,096 px; `large`: up to 1,600 px; `thumb`: up to 400 px.
/// Files have `full` only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct MediaUrls {
    pub full: String,
    #[schema(required = true)]
    pub large: Option<String>,
    #[schema(required = true)]
    pub thumb: Option<String>,
}

/// A photo or file on a post, or an upload not attached yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: Uuid,
    pub kind: AttachmentKind,
    /// The cleaned file name.
    pub name: String,
    /// The type the server sniffed; never the one the client sent.
    pub content_type: String,
    /// Bytes of the `full` variant.
    pub size: i64,
    #[schema(required = true)]
    pub width: Option<i32>,
    #[schema(required = true)]
    pub height: Option<i32>,
    /// Animated GIF: `full` animates, `large` and `thumb` are stills.
    pub animated: bool,
    /// ThumbHash, base64, for a blurred placeholder while the image loads.
    #[schema(required = true)]
    pub placeholder: Option<String>,
    /// The image's description; empty when there is none. Always empty for files.
    pub alt_text: String,
    pub urls: MediaUrls,
}

/// One entry of a post's attachments: display order is array order.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentInput {
    /// An upload of the caller's that isn't attached yet, or one of the post's attachments.
    pub id: Uuid,
    /// Images only: 0 to 1,000 characters after trimming, on one line. Files leave it empty.
    #[serde(default, deserialize_with = "crate::groups::not_null")]
    #[schema(nullable = false)]
    pub alt_text: Option<String>,
}

/// A link preview's image, stored and served by Beacon: its `large` variant.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreviewImage {
    /// A path under the server's origin.
    pub url: String,
    pub width: i32,
    pub height: i32,
    /// ThumbHash, base64.
    #[schema(required = true)]
    pub placeholder: Option<String>,
}

/// A preview of a post's first link, fetched and stored by the server: clients never contact
/// the linked site. Render every field as plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    /// The canonical URL of the link; the whole card links here.
    pub url: String,
    #[schema(required = true)]
    pub title: Option<String>,
    #[schema(required = true)]
    pub description: Option<String>,
    #[schema(required = true)]
    pub site_name: Option<String>,
    #[schema(required = true)]
    pub image: Option<LinkPreviewImage>,
}
