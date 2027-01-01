//! Media on posts (v0.0.4): attachments and link previews as the API shows them, mirroring
//! `packages/core/src/media.ts`. Track A4b brings uploads, attachments and link previews; until
//! then every post carries the placeholders of [`crate::posts::placeholder_extras`].

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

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
