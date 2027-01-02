//! Media: uploads, the images and files attached to posts, link previews, and serving them.
//!
//! The bytes live in a [`MediaStore`](store::MediaStore) (a directory, `BEACON_MEDIA_DIR`); the
//! `media` table describes each item and who may read it. The API types mirror
//! `packages/core/src/media.ts`.

pub(crate) mod attach;
pub(crate) mod multipart;
pub mod pipeline;
pub(crate) mod processing;
pub mod sandbox;
pub(crate) mod serve;
pub mod store;
pub(crate) mod upload;

pub use attach::CHAT_ATTACHMENTS_SQL;
pub use serve::CHAT_READABLE_SQL;

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::extract::FromRequestParts;
use axum::http::StatusCode;
use axum::http::request::Parts;
use serde::{Deserialize, Serialize};
use sqlx::PgExecutor;
use time::OffsetDateTime;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::AppState;
use crate::http::ApiError;
use pipeline::{ProcessedImage, VariantName};
use sandbox::Worker;
use store::MediaStore;

/// Uploads are refused (`storage_full`) when the media volume would have less than this free,
/// counting the room the uploads in progress hold (see [`UPLOAD_STEP`]).
pub const MIN_FREE_SPACE: u64 = 2 * 1024 * 1024 * 1024;
/// Room on the media volume an upload holds ahead of the file it spools: a step this size, or
/// what's left of its declared length when that's less, reserved before it's written into. Once
/// the step is written the volume's free space counts its bytes, so it's given back and the next
/// one reserved. An upload that has sent none of its file holds nothing.
pub const UPLOAD_STEP: u64 = 8 * 1024 * 1024;
/// Bytes that images being processed may take in memory at once: each one's decoded size as
/// `beacon-media` estimates it from the header, plus its file. An image that would need more than
/// all of it is refused as too large to process, never let past it. Most images within the limits
/// fit (a 250-megapixel GIF peaks at about 670 MiB, a 64-megapixel progressive JPEG at about
/// 584 MiB), but the largest WebPs with transparency or animation don't.
pub const PROCESSING_BUDGET: u64 = 768 * 1024 * 1024;
/// Images processed at once, whatever their size: media workers decoding, or reading a whole
/// file's header.
pub const IMAGES_AT_ONCE: usize = 2;
/// Media workers reading an image's header from its first MiB at once. With
/// [`IMAGES_AT_ONCE`], at most four workers run at a time.
pub const PROBES_AT_ONCE: usize = 2;
/// Uploaded images of one person processed at once. Their others wait their turn, behind their
/// own, so a post's worth of photos sent together doesn't hold everyone else up.
pub const IMAGES_PER_PERSON: usize = 2;
/// Uploaded images one person may have waiting or processing. Another is refused
/// (`rate_limited`); files don't count.
pub const IMAGES_QUEUED_PER_PERSON: usize = 10;
/// The `Retry-After` of an image refused because its uploader has [`IMAGES_QUEUED_PER_PERSON`]
/// waiting or processing: [`IMAGE_DEADLINE`], the longest processing one takes once it starts. A
/// retry sends the whole file again, so it's better late than refused again.
pub const IMAGES_QUEUED_RETRY: Duration = IMAGE_DEADLINE;
/// What that refusal says.
const TOO_MANY_IMAGES: &str =
    "You're sending a lot of photos at once. Wait for some to finish, then try again.";
/// Uploads each person may have in progress at once: as many as a post takes. Another is refused
/// (`rate_limited`) before its body is read.
pub const UPLOADS_PER_PERSON: usize = 10;
/// The `Retry-After` of an upload refused because its uploader has [`UPLOADS_PER_PERSON`] in
/// progress.
pub const UPLOADS_PER_PERSON_RETRY: Duration = Duration::from_secs(10);
/// What that refusal says.
const TOO_MANY_UPLOADS: &str =
    "You're uploading a lot of files at once. Wait for some to finish, then try again.";
/// How long an uploaded image may wait, in all, for its turn among its uploader's images, one of
/// the [`IMAGES_AT_ONCE`] slots and room in the budget before it's refused as busy (503).
pub const UPLOAD_IMAGE_WAIT: Duration = Duration::from_secs(120);
/// The `Retry-After` of an image refused as busy after waiting [`UPLOAD_IMAGE_WAIT`]: the queue
/// was full for that long, so it won't empty at once.
pub const BUSY_RETRY: Duration = Duration::from_secs(30);
/// How long processing one image may take before it's refused as too slow.
pub const IMAGE_DEADLINE: Duration = Duration::from_secs(15);
/// The largest image file processed: a bigger one is refused before it's read into memory. It
/// matters only when `BEACON_UPLOAD_MAX_MB` is raised above it.
pub const MAX_IMAGE_FILE: u64 = 128 * 1024 * 1024;
/// Where media is served: `{MEDIA_PATH}/{id}/{variant}`.
pub const MEDIA_PATH: &str = "/api/v1/media";

/// How the server stores and processes media. Clones share the same store and budget.
#[derive(Clone)]
pub struct Media {
    inner: Arc<Inner>,
}

struct Inner {
    store: Arc<dyn MediaStore>,
    upload_max_bytes: u64,
    free_space: Box<dyn Fn() -> io::Result<u64> + Send + Sync>,
    /// Bytes of the media volume held for uploads in progress.
    uploads_in_flight: AtomicU64,
    /// [`PROCESSING_BUDGET`], one permit a byte.
    budget: Arc<Semaphore>,
    /// [`IMAGES_AT_ONCE`].
    image_slots: Arc<Semaphore>,
    /// [`PROBES_AT_ONCE`].
    probe_slots: Arc<Semaphore>,
    /// The media worker, which reads and decodes every image: none when the server's own path,
    /// next to which it's looked for, can't be found and none was given.
    worker: Option<Worker>,
    /// Uploads in progress, by the account sending them.
    uploads_by_person: Mutex<HashMap<Uuid, usize>>,
    /// Images waiting or processing, by the account that uploaded them.
    queued_images: Mutex<HashMap<Uuid, ImageQueue>>,
    image_wait: Duration,
    image_deadline: Duration,
    max_image_file: u64,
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
                uploads_in_flight: AtomicU64::new(0),
                budget: Arc::new(Semaphore::new(
                    usize::try_from(PROCESSING_BUDGET).expect("the budget fits in memory"),
                )),
                image_slots: Arc::new(Semaphore::new(IMAGES_AT_ONCE)),
                probe_slots: Arc::new(Semaphore::new(PROBES_AT_ONCE)),
                worker: Worker::next_to_server().ok(),
                uploads_by_person: Mutex::new(HashMap::new()),
                queued_images: Mutex::new(HashMap::new()),
                image_wait: UPLOAD_IMAGE_WAIT,
                image_deadline: IMAGE_DEADLINE,
                max_image_file: MAX_IMAGE_FILE,
            }),
        }
    }

    /// Replaces how free space is measured, so tests can pretend the volume is full. Call before
    /// sharing.
    pub fn with_free_space(
        mut self,
        free_space: impl Fn() -> io::Result<u64> + Send + Sync + 'static,
    ) -> Self {
        self.inner_mut().free_space = Box::new(free_space);
        self
    }

    /// Replaces [`UPLOAD_IMAGE_WAIT`], so tests can have images refused as busy without waiting
    /// two minutes. Call before sharing.
    pub fn with_image_wait(mut self, wait: Duration) -> Self {
        self.inner_mut().image_wait = wait;
        self
    }

    /// Replaces [`IMAGE_DEADLINE`], so tests can have images refused as too slow. Call before
    /// sharing.
    pub fn with_image_deadline(mut self, deadline: Duration) -> Self {
        self.inner_mut().image_deadline = deadline;
        self
    }

    /// Replaces the media worker, `beacon-media-worker` next to the server's executable with the
    /// default limits: `BEACON_MEDIA_WORKER` and `BEACON_MEDIA_WORKER_MEMORY_MB`, and tests. Call
    /// before sharing.
    pub fn with_worker(mut self, worker: Worker) -> Self {
        self.inner_mut().worker = Some(worker);
        self
    }

    /// Replaces [`MAX_IMAGE_FILE`], so tests can go past it cheaply. Call before sharing.
    pub fn with_max_image_file(mut self, bytes: u64) -> Self {
        self.inner_mut().max_image_file = bytes;
        self
    }

    fn inner_mut(&mut self) -> &mut Inner {
        Arc::get_mut(&mut self.inner).expect("media is configured only before it's shared")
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

    /// Refuses (`storage_full`) an upload whose first `bytes` wouldn't fit (see
    /// [`UploadReservation::step`]), before its body is read. Holds nothing: room is held only
    /// as the file arrives.
    pub(crate) fn check_room(&self, bytes: u64) -> Result<(), ApiError> {
        self.fits(self.uploads_in_flight(), bytes)
    }

    /// Room for an upload, holding nothing until its first step. Whatever it holds is given back
    /// when it's dropped, however the upload ends.
    pub(crate) fn upload_reservation(&self) -> UploadReservation {
        UploadReservation {
            media: self.clone(),
            bytes: 0,
        }
    }

    /// Whether `bytes` more fit on the volume past [`MIN_FREE_SPACE`] and the `held` bytes of
    /// uploads in progress; `storage_full` if not.
    fn fits(&self, held: u64, bytes: u64) -> Result<(), ApiError> {
        let free = self
            .free_space()
            .map_err(|error| anyhow::Error::new(error).context("can't measure the media volume"))?;
        if free < MIN_FREE_SPACE.saturating_add(held).saturating_add(bytes) {
            tracing::warn!(
                free,
                in_flight = held,
                upload = bytes,
                "uploads refused: the media volume is nearly full"
            );
            return Err(ApiError::StorageFull);
        }
        Ok(())
    }

    /// Bytes of the media volume held for uploads in progress right now, for tests and
    /// diagnostics.
    pub fn uploads_in_flight(&self) -> u64 {
        self.inner.uploads_in_flight.load(Ordering::SeqCst)
    }

    /// Bytes of the processing budget not in use right now, for tests and diagnostics.
    pub fn budget_free(&self) -> u64 {
        self.inner.budget.available_permits() as u64
    }

    /// Counts an upload by `account` as in progress until the returned guard is dropped, however
    /// the upload ends. Refused (`rate_limited`) when the account already has
    /// [`UPLOADS_PER_PERSON`] in progress.
    pub(crate) fn start_upload(&self, account: Uuid) -> Result<UploadInProgress, ApiError> {
        let mut uploads = lock(&self.inner.uploads_by_person);
        let count = uploads.entry(account).or_default();
        if *count >= UPLOADS_PER_PERSON {
            return Err(ApiError::Throttled {
                detail: TOO_MANY_UPLOADS,
                retry_after_secs: UPLOADS_PER_PERSON_RETRY.as_secs(),
            });
        }
        *count += 1;
        Ok(UploadInProgress {
            media: self.clone(),
            account,
        })
    }

    /// Uploads in progress right now, whoever sends them, for tests and diagnostics.
    pub fn uploads_in_progress(&self) -> usize {
        lock(&self.inner.uploads_by_person).values().sum()
    }

    /// Counts an image uploaded by `account` as waiting or processing until the returned guard is
    /// dropped; it then waits its turn among theirs with [`QueuedImage::take_turn`]. Refused
    /// (`rate_limited`) when the account already has [`IMAGES_QUEUED_PER_PERSON`].
    pub(crate) fn queue_image(&self, account: Uuid) -> Result<QueuedImage, ApiError> {
        let mut queued = lock(&self.inner.queued_images);
        let queue = queued.entry(account).or_insert_with(|| ImageQueue {
            images: 0,
            turns: Arc::new(Semaphore::new(IMAGES_PER_PERSON)),
        });
        if queue.images >= IMAGES_QUEUED_PER_PERSON {
            return Err(ApiError::Throttled {
                detail: TOO_MANY_IMAGES,
                retry_after_secs: IMAGES_QUEUED_RETRY.as_secs(),
            });
        }
        queue.images += 1;
        Ok(QueuedImage {
            media: self.clone(),
            account,
            turns: queue.turns.clone(),
            turn: None,
        })
    }

    /// Images waiting or processing right now, whoever uploaded them, for tests and diagnostics.
    pub fn images_queued(&self) -> usize {
        lock(&self.inner.queued_images)
            .values()
            .map(|queue| queue.images)
            .sum()
    }

    /// Images holding one of their uploader's [`IMAGES_PER_PERSON`] turns right now, whoever
    /// uploaded them, for tests and diagnostics.
    pub fn images_with_a_turn(&self) -> usize {
        lock(&self.inner.queued_images)
            .values()
            .map(|queue| IMAGES_PER_PERSON - queue.turns.available_permits())
            .sum()
    }

    /// Takes every one of the [`IMAGES_AT_ONCE`] slots until the returned permit is dropped, so
    /// tests can keep images queued.
    pub async fn hold_image_slots(&self) -> OwnedSemaphorePermit {
        let slots = u32::try_from(IMAGES_AT_ONCE).expect("a handful of slots");
        self.inner
            .image_slots
            .clone()
            .acquire_many_owned(slots)
            .await
            .expect("the image slots are never closed")
    }

    /// The memory that images being processed take at once: [`PROCESSING_BUDGET`].
    pub(crate) fn budget(&self) -> &Arc<Semaphore> {
        &self.inner.budget
    }

    /// The images being processed: [`IMAGES_AT_ONCE`].
    pub(crate) fn image_slots(&self) -> &Arc<Semaphore> {
        &self.inner.image_slots
    }

    /// The headers being read: [`PROBES_AT_ONCE`].
    pub(crate) fn probe_slots(&self) -> &Arc<Semaphore> {
        &self.inner.probe_slots
    }

    /// The media worker, which reads and decodes every image.
    pub fn worker(&self) -> Option<&Worker> {
        self.inner.worker.as_ref()
    }

    /// How long an uploaded image may wait for its turn: [`UPLOAD_IMAGE_WAIT`].
    pub(crate) fn image_wait(&self) -> Duration {
        self.inner.image_wait
    }

    pub(crate) fn image_deadline(&self) -> Duration {
        self.inner.image_deadline
    }

    pub(crate) fn max_image_file(&self) -> u64 {
        self.inner.max_image_file
    }
}

/// Room on the media volume held for an upload in progress, a step at a time (see
/// [`UPLOAD_STEP`]). It's given back when dropped: once the upload is stored, refused or failed,
/// or its request is cancelled.
#[must_use = "the room is given back as soon as this is dropped"]
pub(crate) struct UploadReservation {
    media: Media,
    bytes: u64,
}

impl UploadReservation {
    /// Gives back the step held, whose bytes are written by now, then holds the next `bytes`.
    /// Refused (`storage_full`), holding nothing, when the volume's free space doesn't cover
    /// [`MIN_FREE_SPACE`], the room the other uploads hold and `bytes`, so uploads running at
    /// once can't take it under the margin together.
    pub(crate) fn step(&mut self, bytes: u64) -> Result<(), ApiError> {
        // Given back first: the volume's free space counts the written step now, and counting it
        // here too would count it twice.
        self.give_back();
        // Added first, then compared: of uploads reserving at once, each counts every one that
        // added before it, so together they can't go past the margin.
        let others = self
            .media
            .inner
            .uploads_in_flight
            .fetch_add(bytes, Ordering::SeqCst);
        self.bytes = bytes;
        let fits = self.media.fits(others, bytes);
        if fits.is_err() {
            self.give_back();
        }
        fits
    }

    fn give_back(&mut self) {
        self.media
            .inner
            .uploads_in_flight
            .fetch_sub(self.bytes, Ordering::SeqCst);
        self.bytes = 0;
    }
}

impl Drop for UploadReservation {
    fn drop(&mut self) {
        self.give_back();
    }
}

/// An upload counted against its uploader's [`UPLOADS_PER_PERSON`] (see [`Media::start_upload`])
/// until dropped.
#[must_use = "the upload stops counting as soon as this is dropped"]
pub(crate) struct UploadInProgress {
    media: Media,
    account: Uuid,
}

impl Drop for UploadInProgress {
    fn drop(&mut self) {
        let mut uploads = lock(&self.media.inner.uploads_by_person);
        if let Some(count) = uploads.get_mut(&self.account) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                uploads.remove(&self.account);
            }
        }
    }
}

/// A map behind a lock. Every change under it is a single step, so a panic can't leave one half
/// made.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One person's images waiting or processing.
struct ImageQueue {
    images: usize,
    /// [`IMAGES_PER_PERSON`] turns to be processed.
    turns: Arc<Semaphore>,
}

/// An image counted against its uploader's [`IMAGES_QUEUED_PER_PERSON`] (see
/// [`Media::queue_image`]) until dropped, with its turn among theirs once it has one. It goes with
/// the image into the blocking thread that processes it, so an image counts, and keeps its turn,
/// until its processing ends, even when nobody waits for it any more.
#[must_use = "the image stops counting as soon as this is dropped"]
pub(crate) struct QueuedImage {
    media: Media,
    account: Uuid,
    turns: Arc<Semaphore>,
    turn: Option<OwnedSemaphorePermit>,
}

impl QueuedImage {
    /// Waits, until `until` at the latest, for one of the uploader's [`IMAGES_PER_PERSON`]
    /// turns. Returns whether it got one.
    pub(crate) async fn take_turn(&mut self, until: tokio::time::Instant) -> bool {
        let turn = tokio::time::timeout_at(until, self.turns.clone().acquire_owned()).await;
        // The turns are never closed.
        self.turn = turn.ok().and_then(Result::ok);
        self.turn.is_some()
    }
}

impl Drop for QueuedImage {
    fn drop(&mut self) {
        let mut queued = lock(&self.media.inner.queued_images);
        if let Some(queue) = queued.get_mut(&self.account) {
            queue.images = queue.images.saturating_sub(1);
            // Every image holding one of the turns is counted, so none is held now.
            if queue.images == 0 {
                queued.remove(&self.account);
            }
        }
    }
}

impl fmt::Debug for Media {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Media")
            .field("store", &self.inner.store)
            .field("upload_max_bytes", &self.inner.upload_max_bytes)
            .field("worker", &self.inner.worker)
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

/// A row of `media`: an upload, attachment or link-preview image.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct MediaRow {
    pub id: Uuid,
    /// `None` for link-preview images.
    pub owner_id: Option<Uuid>,
    #[sqlx(try_from = "String")]
    pub kind: AttachmentKind,
    pub name: String,
    pub content_type: String,
    /// The type of each stored variant of an image, by variant name; empty for files.
    pub variant_types: sqlx::types::Json<BTreeMap<String, String>>,
    pub size: i64,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub animated: bool,
    pub placeholder: Option<String>,
    pub storage_key: String,
    pub attached_at: Option<OffsetDateTime>,
    pub detached_at: Option<OffsetDateTime>,
}

/// The columns of [`MediaRow`] on `media m`, as a literal for `concat!`.
macro_rules! media_columns {
    () => {
        "m.id, m.owner_id, m.kind, m.name, m.content_type, m.variant_types, m.size, m.width, \
         m.height, m.animated, m.placeholder, m.storage_key, m.attached_at, m.detached_at"
    };
}
pub(crate) use media_columns;

impl MediaRow {
    /// A file, stored as uploaded.
    pub fn file(
        id: Uuid,
        owner_id: Option<Uuid>,
        name: String,
        content_type: String,
        size: u64,
        storage_key: String,
    ) -> Self {
        Self {
            id,
            owner_id,
            kind: AttachmentKind::File,
            name,
            content_type,
            variant_types: sqlx::types::Json(BTreeMap::new()),
            size: i64::try_from(size).unwrap_or(i64::MAX),
            width: None,
            height: None,
            animated: false,
            placeholder: None,
            storage_key,
            attached_at: None,
            detached_at: None,
        }
    }

    /// A processed image whose `stored` variants are kept, described by its `described` one:
    /// `full` for uploads, `large` for link-preview images, which keep only that one.
    pub fn image(
        id: Uuid,
        owner_id: Option<Uuid>,
        name: &str,
        processed: &ProcessedImage,
        described: VariantName,
        stored: &[VariantName],
        storage_key: String,
    ) -> Self {
        let variant = processed.variant(described);
        let dimension = |pixels: u32| Some(i32::try_from(pixels).unwrap_or(i32::MAX));
        let variant_types = processed
            .variants
            .iter()
            .filter(|variant| stored.contains(&variant.name))
            .map(|variant| {
                (
                    variant.name.as_str().to_owned(),
                    variant.content_type.to_owned(),
                )
            })
            .collect();
        Self {
            id,
            owner_id,
            kind: AttachmentKind::Image,
            name: name_for_type(name, variant.content_type),
            content_type: variant.content_type.to_owned(),
            variant_types: sqlx::types::Json(variant_types),
            size: i64::try_from(variant.bytes.len()).unwrap_or(i64::MAX),
            width: dimension(variant.width),
            height: dimension(variant.height),
            animated: processed.animated && described == VariantName::Full,
            placeholder: Some(processed.placeholder.clone()),
            storage_key,
            attached_at: None,
            detached_at: None,
        }
    }

    /// Records the item.
    pub async fn insert<'e>(&self, db: impl PgExecutor<'e>) -> Result<(), sqlx::Error> {
        sqlx::query(
            "insert into media (id, owner_id, kind, name, content_type, variant_types, size, \
                                width, height, animated, placeholder, storage_key) \
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        )
        .bind(self.id)
        .bind(self.owner_id)
        .bind(self.kind.as_str())
        .bind(&self.name)
        .bind(&self.content_type)
        .bind(&self.variant_types)
        .bind(self.size)
        .bind(self.width)
        .bind(self.height)
        .bind(self.animated)
        .bind(&self.placeholder)
        .bind(&self.storage_key)
        .execute(db)
        .await
        .map(drop)
    }

    /// The type `variant` is stored as.
    pub fn content_type_of(&self, variant: VariantName) -> &str {
        self.variant_types
            .get(variant.as_str())
            .unwrap_or(&self.content_type)
    }

    /// The name `variant` is served under: the item's name with the extension of the variant's
    /// type, or `image.<ext>` for a link-preview image, which has no name of its own.
    pub fn served_name(&self, variant: VariantName) -> String {
        let content_type = self.content_type_of(variant);
        match self.owner_id {
            Some(_) => name_for_type(&self.name, content_type),
            None => name_for_type("image", content_type),
        }
    }

    /// The item as an attachment with `alt_text`.
    pub fn into_attachment(self, alt_text: String) -> Attachment {
        Attachment {
            urls: media_urls(self.id, self.kind),
            id: self.id,
            kind: self.kind,
            name: self.name,
            content_type: self.content_type,
            size: self.size,
            width: self.width,
            height: self.height,
            animated: self.animated,
            placeholder: self.placeholder,
            alt_text,
        }
    }
}

/// Where an item's variants are served.
pub fn media_urls(id: Uuid, kind: AttachmentKind) -> MediaUrls {
    let url = |variant: VariantName| format!("{MEDIA_PATH}/{id}/{}", variant.as_str());
    let image = kind == AttachmentKind::Image;
    MediaUrls {
        full: url(VariantName::Full),
        large: image.then(|| url(VariantName::Large)),
        thumb: image.then(|| url(VariantName::Thumb)),
    }
}

/// The file extensions of the image types Beacon stores, as downloads are named.
fn image_extension(content_type: &str) -> Option<&'static str> {
    match content_type {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// `name` with the extension of the image type it's stored as: a WebP stored as a JPEG is
/// downloaded as `photo.jpg`, not `photo.webp`. Names stay within 200 characters.
pub(crate) fn name_for_type(name: &str, content_type: &str) -> String {
    const MAX_CHARS: usize = 200;
    let Some(extension) = image_extension(content_type) else {
        return name.to_owned();
    };
    let stem = match name.rsplit_once('.') {
        Some((stem, current))
            if !stem.is_empty()
                && ["jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp"]
                    .iter()
                    .any(|known| current.eq_ignore_ascii_case(known)) =>
        {
            stem
        }
        _ => name,
    };
    let room = MAX_CHARS - extension.len() - 1;
    let stem: String = stem.chars().take(room).collect();
    format!("{stem}.{extension}")
}

/// JPEG, PNG, GIF and WebP uploads become images; everything else is a file, served only as a
/// download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum AttachmentKind {
    Image,
    File,
}

impl AttachmentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::File => "file",
        }
    }
}

impl TryFrom<String> for AttachmentKind {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "image" => Ok(Self::Image),
            "file" => Ok(Self::File),
            _ => Err(format!("unknown media kind {value:?}")),
        }
    }
}

/// A size an item is stored in: `full` (long side up to 4,096 px), `large` (up to 1,600 px) or
/// `thumb` (up to 400 px).
// Only documents `GET /media/{id}/{variant}`: requests are read as `pipeline::VariantName`, and
// an unknown variant is `not_found`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum MediaVariant {
    Full,
    Large,
    Thumb,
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

/// A photo or file on a post or chat message, or an upload not attached yet.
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

/// One entry of a post's or chat message's attachments: display order is array order.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentInput {
    /// An upload of the caller's that isn't attached yet, or (editing a post) one of the post's
    /// attachments.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_person_may_have_10_images_waiting_or_processing() {
        let root = tempfile::tempdir().unwrap();
        let media = Media::new(store::LocalStore::open(root.path()).unwrap(), 1024);
        let (ada, grace) = (Uuid::now_v7(), Uuid::now_v7());
        let queued: Vec<_> = (0..IMAGES_QUEUED_PER_PERSON)
            .map(|_| media.queue_image(ada).unwrap())
            .collect();

        let refused = media.queue_image(ada);

        assert!(
            matches!(
                refused,
                Err(ApiError::Throttled {
                    detail: TOO_MANY_IMAGES,
                    retry_after_secs: 15
                })
            ),
            "{:?}",
            refused.err()
        );
        assert!(media.queue_image(grace).is_ok(), "others have their own");
        drop(queued);
        assert_eq!(media.images_queued(), 0);
        assert!(media.queue_image(ada).is_ok());
    }

    #[test]
    fn stored_images_are_named_for_their_type() {
        for (name, content_type, named) in [
            ("photo.webp", "image/jpeg", "photo.jpg"),
            ("photo.JPEG", "image/jpeg", "photo.jpg"),
            ("scan.png", "image/png", "scan.png"),
            ("IMG_0001", "image/jpeg", "IMG_0001.jpg"),
            ("notes.txt", "image/png", "notes.txt.png"),
            (".jpg", "image/jpeg", ".jpg.jpg"),
            ("report.pdf", "application/pdf", "report.pdf"),
        ] {
            assert_eq!(name_for_type(name, content_type), named, "{name}");
        }
        let long = format!("{}.webp", "é".repeat(198));
        let renamed = name_for_type(&long, "image/jpeg");
        assert_eq!(renamed.chars().count(), 200);
        assert!(renamed.ends_with("é.jpg"), "{renamed}");
    }

    #[test]
    fn files_have_full_only() {
        let id: Uuid = "0192f3a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b".parse().unwrap();

        assert_eq!(
            media_urls(id, AttachmentKind::File),
            MediaUrls {
                full: format!("/api/v1/media/{id}/full"),
                large: None,
                thumb: None,
            }
        );
        assert_eq!(
            media_urls(id, AttachmentKind::Image).thumb,
            Some(format!("/api/v1/media/{id}/thumb"))
        );
    }
}
