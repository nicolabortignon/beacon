//! Cleaning images within the server's limits: at most [`IMAGES_AT_ONCE`](super::IMAGES_AT_ONCE)
//! at a time, within [`PROCESSING_BUDGET`] bytes of memory as `beacon-media` estimates it, each
//! stopped after [`IMAGE_DEADLINE`](super::IMAGE_DEADLINE), and none over
//! [`MAX_IMAGE_FILE`](super::MAX_IMAGE_FILE) bytes of file or needing more than the whole budget.
//! Uploaded images also wait at most [`UPLOAD_IMAGE_WAIT`](super::UPLOAD_IMAGE_WAIT) for their
//! turn, and each person has at most [`IMAGES_PER_PERSON`](super::IMAGES_PER_PERSON) queued or
//! processing.
//!
//! Every header and every decode is read by the media worker, in a process of its own (see
//! [`sandbox`](super::sandbox)): this module only decides when, with how much, and what the answer
//! means. Headers read from the first MiB take one of [`PROBES_AT_ONCE`](super::PROBES_AT_ONCE)
//! slots; decodes, and headers that need the whole file, take a processing slot and their weight
//! in the budget.
//!
//! The permits move into a task of its own that runs the worker, along with the file, so they're
//! held exactly as long as the work. A caller that stops waiting (a client gone, the upload
//! deadline, a job's time limit) doesn't cancel a decode already running, and doesn't free memory
//! that decode still uses. An uploaded image's place in its uploader's count goes with them.

use std::time::Duration;

use beacon_media::{logo_memory_estimate, photo_memory_estimate};
use bytes::Bytes;
use tempfile::NamedTempFile;
use uuid::Uuid;

use super::pipeline::{
    Dimensions, ImageFormat, ImageLimits, MIN_PHOTO_SIDE, MediaError, ProcessedImage,
};
use super::sandbox::{Input, Worker, WorkerError};
use super::{BUSY_RETRY, Media, PROCESSING_BUDGET, QueuedImage};
use crate::http::ApiError;

/// How much of a JPEG, PNG or WebP is read to find its dimensions. GIFs are read whole: their
/// frames have to be counted.
const PROBE_BYTES: u64 = 1024 * 1024;

/// What an image over [`MAX_IMAGE_FILE`](super::MAX_IMAGE_FILE) answers. It isn't kept as a file
/// instead: that would keep its metadata.
pub(crate) const TOO_BIG_TO_PROCESS: &str =
    "This image file is too large to process. Save a smaller copy and try again.";

/// What an image answers when, by its header, it needs more memory than the whole
/// [`PROCESSING_BUDGET`].
pub(crate) const OVER_BUDGET: &str = "This image is too large to process. Resize it and try again.";

/// What an image answers when its worker crashed, went over a limit or answered nonsense: the
/// file's doing, since the same worker cleans other images.
pub(crate) const NOT_PROCESSED: &str = "This image couldn't be processed. Try another file.";

/// Why an image wasn't cleaned.
#[derive(Debug)]
pub(crate) enum NotCleaned {
    /// The image was refused: the file's doing.
    Refused(MediaError),
    /// The image would need more than the whole budget, so it could never be processed within
    /// it.
    OverBudget,
    /// The budget had no room in the time allowed.
    NoRoom,
    /// The worker gave no answer: it crashed, hung, went over a limit or answered nonsense, or
    /// couldn't be started.
    Worker(WorkerError),
    /// The server failed.
    Failed(anyhow::Error),
}

impl NotCleaned {
    fn failed(error: impl std::error::Error + Send + Sync + 'static) -> Self {
        Self::Failed(anyhow::Error::new(error))
    }

    /// The answer, with an image's problems on `field` (the upload's `file`, a logo's
    /// `uploadId`).
    pub(crate) fn into_error_on(self, field: &str) -> ApiError {
        match self {
            Self::Refused(error) => refused_on(field, error),
            Self::OverBudget => ApiError::invalid(field, OVER_BUDGET),
            Self::NoRoom => ApiError::Busy {
                detail: "The server is busy processing other images. Try again in 30 seconds.",
                retry_after_secs: BUSY_RETRY.as_secs(),
            },
            Self::Worker(error) => worker_failed(field, error),
            Self::Failed(error) => ApiError::Internal(error),
        }
    }
}

impl From<NotCleaned> for ApiError {
    fn from(not_cleaned: NotCleaned) -> Self {
        not_cleaned.into_error_on("file")
    }
}

/// The answer to an image the worker refused: `validation_failed` on `file` with the plan's words.
pub(crate) fn refused(error: MediaError) -> ApiError {
    refused_on("file", error)
}

/// [`refused`], on `field`.
/// [`MediaError::Internal`] is a bug in the pipeline rather than the file's fault, so it's logged
/// as an error, but it's still answered as an image that couldn't be processed: it comes from a
/// worker, which a hostile image may have taken over, and mustn't be able to make 500s.
fn refused_on(field: &str, error: MediaError) -> ApiError {
    let message = match &error {
        MediaError::TooSlow => {
            "This image takes too long to process. Try a smaller one.".to_owned()
        }
        // The library's messages are the plan's: "This image is too large. Resize it to under 64
        // megapixels and try again.", "This image couldn't be read. Try another file.", the
        // two for GIFs and a photo's "Choose a photo at least 128 pixels wide and tall."
        MediaError::TooLarge { .. }
        | MediaError::TooManyFrames { .. }
        | MediaError::AnimationTooLarge { .. }
        | MediaError::TooSmall { .. }
        | MediaError::Unreadable { .. } => error.to_string(),
        MediaError::Internal { reason } => {
            tracing::error!(%reason, "the image pipeline failed on an image");
            NOT_PROCESSED.to_owned()
        }
    };
    ApiError::invalid(field, &message)
}

/// The answer to an image whose worker gave none (the worker has logged why): too slow when it ran
/// out of time, [`NOT_PROCESSED`] when it crashed, went over a limit or answered nonsense, and a
/// 500 only when the server couldn't run it at all.
fn worker_failed(field: &str, error: WorkerError) -> ApiError {
    if error.is_servers_fault() {
        return ApiError::Internal(anyhow::Error::new(error));
    }
    if error.is_too_slow() {
        return refused_on(field, MediaError::TooSlow);
    }
    ApiError::invalid(field, NOT_PROCESSED)
}

/// Cleans a spooled image that `uploader` sent: refuses it from its size or header, then has a
/// worker decode it and encode it again from the file, within the limits. It counts against the
/// uploader's [`IMAGES_PER_PERSON`](super::IMAGES_PER_PERSON) from here until its processing ends,
/// and gives up as busy when it's waited [`UPLOAD_IMAGE_WAIT`](super::UPLOAD_IMAGE_WAIT) for its
/// turn.
pub(crate) async fn clean_file(
    media: &Media,
    uploader: Uuid,
    file: NamedTempFile,
    size: u64,
    format: ImageFormat,
) -> Result<ProcessedImage, ApiError> {
    if size > media.max_image_file() {
        return Err(ApiError::invalid("file", TOO_BIG_TO_PROCESS));
    }
    let mut queued = media.queue_image(uploader)?;
    // One limit for every wait: the image's turn among its uploader's, then its header, then the
    // image.
    let wait_until = tokio::time::Instant::now() + media.image_wait();
    if !queued.take_turn(wait_until).await {
        return Err(NotCleaned::NoRoom.into());
    }
    let limits = ImageLimits::default();
    let (file, queued, dimensions) =
        dimensions(media, (file, queued), size, format, wait_until).await?;
    limits.check(&dimensions).map_err(refused)?;
    let weight = weight(dimensions.memory_estimate, size)?;
    let deadline = media.image_deadline();
    let worker = worker(media)?;
    let cleaned = run_budgeted(media, weight, Some(wait_until), async move {
        // Dropped when the work ends, whether or not its client is still there.
        let _queued = queued;
        let input = Input::file(file.path(), size).map_err(NotCleaned::failed)?;
        let cleaned = worker.process(input, format, &dimensions, deadline).await;
        drop(file);
        cleaned
            .map_err(NotCleaned::Worker)?
            .map_err(NotCleaned::Refused)
    })
    .await?;
    Ok(cleaned?)
}

/// Cleans an image already in memory, such as a link preview's. With `wait`, gives up with
/// [`NotCleaned::NoRoom`] when there's no room for its header or its decode by then.
pub(crate) async fn clean_bytes(
    media: &Media,
    bytes: Vec<u8>,
    format: ImageFormat,
    wait: Option<Duration>,
) -> Result<ProcessedImage, NotCleaned> {
    let limits = ImageLimits::default();
    let wait_until = wait.map(|wait| tokio::time::Instant::now() + wait);
    let bytes = Bytes::from(bytes);
    let dimensions = probe(media, Input::Bytes(bytes.clone()), format, wait_until)
        .await?
        .map_err(NotCleaned::Refused)?;
    limits.check(&dimensions).map_err(NotCleaned::Refused)?;
    let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let weight = weight(dimensions.memory_estimate, size)?;
    let deadline = media.image_deadline();
    let worker = worker(media)?;
    run_budgeted(media, weight, wait_until, async move {
        worker
            .process(Input::Bytes(bytes), format, &dimensions, deadline)
            .await
            .map_err(NotCleaned::Worker)?
            .map_err(NotCleaned::Refused)
    })
    .await?
}

/// Makes an organisation's logo from a still already in memory (an upload's `large` variant): a
/// worker reads its header, then another remakes it as two squares, within the limits, each
/// waiting for its turn until [`UPLOAD_IMAGE_WAIT`](super::UPLOAD_IMAGE_WAIT) at the latest.
pub(crate) async fn clean_logo(
    media: &Media,
    bytes: Vec<u8>,
    format: ImageFormat,
) -> Result<ProcessedImage, NotCleaned> {
    let limits = ImageLimits::default();
    let wait_until = tokio::time::Instant::now() + media.image_wait();
    let bytes = Bytes::from(bytes);
    let dimensions = probe(media, Input::Bytes(bytes.clone()), format, Some(wait_until))
        .await?
        .map_err(NotCleaned::Refused)?;
    limits.check(&dimensions).map_err(NotCleaned::Refused)?;
    let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let weight = weight(logo_memory_estimate(&dimensions), size)?;
    let deadline = media.image_deadline();
    let worker = worker(media)?;
    run_budgeted(media, weight, Some(wait_until), async move {
        worker
            .logo(Input::Bytes(bytes), format, &dimensions, deadline)
            .await
            .map_err(NotCleaned::Worker)?
            .map_err(NotCleaned::Refused)
    })
    .await?
}

/// Makes `person`'s profile photo from a still already in memory (an upload's `large` variant),
/// with its problems on `uploadId`. It counts against the person's
/// [`IMAGES_PER_PERSON`](super::IMAGES_PER_PERSON) and
/// [`IMAGES_QUEUED_PER_PERSON`](super::IMAGES_QUEUED_PER_PERSON), as uploads do, from here until
/// its processing ends. A worker reads its header, which must be at least
/// [`MIN_PHOTO_SIDE`](super::pipeline::MIN_PHOTO_SIDE) on each side, then another remakes it as
/// two squares, within the limits, each waiting for its turn until
/// [`UPLOAD_IMAGE_WAIT`](super::UPLOAD_IMAGE_WAIT) at the latest.
pub(crate) async fn clean_photo(
    media: &Media,
    person: Uuid,
    bytes: Vec<u8>,
    format: ImageFormat,
) -> Result<ProcessedImage, ApiError> {
    let mut queued = media.queue_image(person)?;
    let wait_until = tokio::time::Instant::now() + media.image_wait();
    let cleaned = async {
        if !queued.take_turn(wait_until).await {
            return Err(NotCleaned::NoRoom);
        }
        let limits = ImageLimits::default();
        let bytes = Bytes::from(bytes);
        let dimensions = probe(media, Input::Bytes(bytes.clone()), format, Some(wait_until))
            .await?
            .map_err(NotCleaned::Refused)?;
        limits.check(&dimensions).map_err(NotCleaned::Refused)?;
        if dimensions.width.min(dimensions.height) < MIN_PHOTO_SIDE {
            return Err(NotCleaned::Refused(MediaError::TooSmall {
                width: dimensions.width,
                height: dimensions.height,
                min_side: MIN_PHOTO_SIDE,
            }));
        }
        let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
        let weight = weight(photo_memory_estimate(&dimensions), size)?;
        let deadline = media.image_deadline();
        let worker = worker(media)?;
        run_budgeted(media, weight, Some(wait_until), async move {
            // Dropped when the work ends, whether or not its client is still there.
            let _queued = queued;
            worker
                .photo(Input::Bytes(bytes), format, &dimensions, deadline)
                .await
                .map_err(NotCleaned::Worker)?
                .map_err(NotCleaned::Refused)
        })
        .await?
    };
    cleaned
        .await
        .map_err(|not_cleaned| not_cleaned.into_error_on("uploadId"))
}

/// What an image takes from the budget: its decoded size, as estimated from its header, and its
/// file, which the worker reads into memory too. One that would take more than the whole budget
/// is refused with [`NotCleaned::OverBudget`]: processing it would use more memory than the budget
/// allows.
fn weight(memory_estimate: u64, size: u64) -> Result<u64, NotCleaned> {
    let weight = memory_estimate.saturating_add(size);
    if weight > PROCESSING_BUDGET {
        return Err(NotCleaned::OverBudget);
    }
    Ok(weight)
}

/// Runs `work` in a task of its own once one of the [`IMAGES_AT_ONCE`](super::IMAGES_AT_ONCE)
/// slots is free and the budget has room for `weight` bytes, waiting for both until `wait_until`
/// at the latest. The permits, and whatever `work` holds, are held by that task until `work`
/// ends, whether or not anyone still waits for it.
pub(crate) async fn run_budgeted<T: Send + 'static>(
    media: &Media,
    weight: u64,
    wait_until: Option<tokio::time::Instant>,
    work: impl Future<Output = T> + Send + 'static,
) -> Result<T, NotCleaned> {
    let permits = async {
        let slot = media.image_slots().clone().acquire_owned().await?;
        let budget = media
            .budget()
            .clone()
            .acquire_many_owned(u32::try_from(weight.min(PROCESSING_BUDGET)).unwrap_or(u32::MAX))
            .await?;
        Ok((slot, budget))
    };
    let permits = match wait_until {
        Some(until) => tokio::time::timeout_at(until, permits)
            .await
            .map_err(|_| NotCleaned::NoRoom)?,
        None => permits.await,
    }
    .map_err(|error: tokio::sync::AcquireError| NotCleaned::failed(error))?;
    tokio::spawn(async move {
        let _held = permits;
        work.await
    })
    .await
    .map_err(NotCleaned::failed)
}

/// An image's header, read by a worker from `input` once one of the
/// [`PROBES_AT_ONCE`](super::PROBES_AT_ONCE) slots is free, waiting until `wait_until` at the
/// latest. The worker is killed if the caller stops waiting.
async fn probe(
    media: &Media,
    input: Input,
    format: ImageFormat,
    wait_until: Option<tokio::time::Instant>,
) -> Result<Result<Dimensions, MediaError>, NotCleaned> {
    let slot = media.probe_slots().clone().acquire_owned();
    let _slot = match wait_until {
        Some(until) => tokio::time::timeout_at(until, slot)
            .await
            .map_err(|_| NotCleaned::NoRoom)?,
        None => slot.await,
    }
    .map_err(NotCleaned::failed)?;
    worker(media)?
        .probe(input, format)
        .await
        .map_err(NotCleaned::Worker)
}

/// The media worker, or the server's failure if it has none.
fn worker(media: &Media) -> Result<Worker, NotCleaned> {
    media.worker().cloned().ok_or_else(|| {
        NotCleaned::Failed(anyhow::anyhow!(
            "there's no media worker: the server's own path, next to which it's looked for, \
             can't be found"
        ))
    })
}

/// The image's dimensions from its header. JPEG, PNG and WebP headers come first in the file, so
/// a worker reads only its first MiB; GIFs, and the odd file whose header is further in, are read
/// whole, within the limits, waiting for their turn until `wait_until`. The file and its place in
/// its uploader's count come back for processing; the worker's task holds the place while it
/// runs.
async fn dimensions(
    media: &Media,
    (file, queued): (NamedTempFile, QueuedImage),
    size: u64,
    format: ImageFormat,
    wait_until: tokio::time::Instant,
) -> Result<(NamedTempFile, QueuedImage, Dimensions), NotCleaned> {
    if format != ImageFormat::Gif {
        let head = Input::file(file.path(), PROBE_BYTES.min(size)).map_err(NotCleaned::failed)?;
        match probe(media, head, format, Some(wait_until)).await? {
            Ok(dimensions) => return Ok((file, queued, dimensions)),
            Err(error) if size <= PROBE_BYTES => return Err(NotCleaned::Refused(error)),
            Err(_) => {}
        }
    }
    let worker = worker(media)?;
    let (file, queued, probed) = run_budgeted(media, size, Some(wait_until), async move {
        let probed = match Input::file(file.path(), size) {
            Ok(input) => match worker.probe(input, format).await {
                Ok(probed) => probed.map_err(NotCleaned::Refused),
                Err(error) => Err(NotCleaned::Worker(error)),
            },
            Err(error) => Err(NotCleaned::failed(error)),
        };
        (file, queued, probed)
    })
    .await?;
    Ok((file, queued, probed?))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::ExitStatusExt;
    use std::process::ExitStatus;

    use tokio::sync::{mpsc, oneshot};

    use super::*;
    use crate::media::sandbox::{WORKER_NAME, Worker};
    use crate::media::store::LocalStore;
    use crate::media::{IMAGES_AT_ONCE, PROBES_AT_ONCE};

    const MIB: u64 = 1024 * 1024;

    fn media(root: &tempfile::TempDir) -> Media {
        Media::new(LocalStore::open(root.path()).unwrap(), MIB)
    }

    fn free_budget(media: &Media) -> u64 {
        media.budget().available_permits() as u64
    }

    /// Waits, a little at a time, until `done` holds.
    async fn until(mut done: impl FnMut() -> bool) {
        for _ in 0..500 {
            if done() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("it never happened");
    }

    /// A worker that's a shell script in `dir`, running `body`.
    fn script(dir: &tempfile::TempDir, body: &str) -> Worker {
        let path = dir.path().join(WORKER_NAME);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        Worker::new(path).unwrap()
    }

    /// A `printf` that writes `bytes`, in octal escapes.
    fn printf(bytes: &[u8]) -> String {
        let escaped: String = bytes.iter().map(|b| format!("\\{b:03o}")).collect();
        format!("printf '{escaped}'")
    }

    #[tokio::test]
    async fn the_budget_is_held_until_the_work_ends_even_when_nobody_waits_any_more() {
        let root = tempfile::tempdir().unwrap();
        let media = media(&root);
        let (started, has_started) = oneshot::channel();
        let (finish, may_finish) = oneshot::channel::<()>();
        let waiting = tokio::spawn({
            let media = media.clone();
            async move {
                run_budgeted(&media, 100 * MIB, None, async move {
                    started.send(()).unwrap();
                    may_finish.await.unwrap();
                })
                .await
            }
        });
        has_started.await.unwrap();

        // The client goes away, or a timeout fires: the future is dropped mid-work.
        waiting.abort();
        assert!(waiting.await.unwrap_err().is_cancelled());

        assert_eq!(free_budget(&media), PROCESSING_BUDGET - 100 * MIB);
        assert_eq!(media.image_slots().available_permits(), IMAGES_AT_ONCE - 1);
        finish.send(()).unwrap();
        until(|| free_budget(&media) == PROCESSING_BUDGET).await;
        until(|| media.image_slots().available_permits() == IMAGES_AT_ONCE).await;
    }

    #[tokio::test]
    async fn at_most_two_images_are_processed_at_once() {
        let root = tempfile::tempdir().unwrap();
        let media = media(&root);
        let (started, mut starts) = mpsc::unbounded_channel();
        let mut finishes = Vec::new();
        let mut tasks = Vec::new();
        for n in 0..3_usize {
            let (finish, may_finish) = oneshot::channel::<()>();
            finishes.push(Some(finish));
            let (started, media) = (started.clone(), media.clone());
            tasks.push(tokio::spawn(async move {
                run_budgeted(&media, MIB, None, async move {
                    started.send(n).unwrap();
                    may_finish.await.unwrap();
                })
                .await
                .unwrap();
            }));
        }

        let first_two = [starts.recv().await.unwrap(), starts.recv().await.unwrap()];
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(starts.try_recv().is_err(), "the third waits for a slot");
        assert_eq!(media.image_slots().available_permits(), 0);

        finishes[first_two[0]].take().unwrap().send(()).unwrap();
        let third = starts.recv().await.unwrap();
        assert!(!first_two.contains(&third), "the one that waited");
        for finish in finishes.iter_mut().filter_map(Option::take) {
            finish.send(()).unwrap();
        }
        for task in tasks {
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn waiting_for_room_can_give_up() {
        let root = tempfile::tempdir().unwrap();
        let media = media(&root);
        let (finish, may_finish) = oneshot::channel::<()>();
        let whole = tokio::spawn({
            let media = media.clone();
            async move {
                run_budgeted(&media, PROCESSING_BUDGET, None, async move {
                    may_finish.await.unwrap();
                })
                .await
                .unwrap();
            }
        });
        until(|| free_budget(&media) == 0).await;

        let soon = tokio::time::Instant::now() + Duration::from_millis(20);
        let gave_up = run_budgeted(&media, MIB, Some(soon), async {}).await;

        assert!(matches!(gave_up, Err(NotCleaned::NoRoom)), "{gave_up:?}");
        finish.send(()).unwrap();
        whole.await.unwrap();
    }

    #[test]
    fn an_image_weighs_its_estimate_and_its_file_and_none_weighs_more_than_the_budget() {
        assert!(matches!(weight(10 * MIB, 2 * MIB), Ok(weight) if weight == 12 * MIB));
        assert!(matches!(
            weight(PROCESSING_BUDGET - MIB, MIB),
            Ok(PROCESSING_BUDGET)
        ));
        assert!(matches!(
            weight(PROCESSING_BUDGET, 1),
            Err(NotCleaned::OverBudget)
        ));
        assert!(matches!(weight(u64::MAX, MIB), Err(NotCleaned::OverBudget)));
    }

    #[tokio::test]
    async fn an_image_that_needs_more_than_the_budget_is_refused_undecoded() {
        let root = tempfile::tempdir().unwrap();
        let workers = tempfile::tempdir().unwrap();
        // The header of an 8000 × 8000 WebP with transparency, as the worker reads it: 1 frame,
        // and more than the whole budget. A decode would fail: the script answers only probes.
        let mut probed = b"BMW1\x01".to_vec();
        for n in [8000u32, 8000, 1] {
            probed.extend_from_slice(&n.to_le_bytes());
        }
        for n in [PROCESSING_BUDGET + 1, 0, 30] {
            probed.extend_from_slice(&n.to_le_bytes());
        }
        let worker = script(
            &workers,
            &format!(
                r#"[ "$1" = probe ] && {{ {}; exit 0; }}; exit 1"#,
                printf(&probed)
            ),
        );
        let media = media(&root).with_worker(worker);
        let webp = b"RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0\x10\0\0\0\x3F\x1F\0\x3F\x1F\0".to_vec();

        let refused = clean_bytes(
            &media,
            webp,
            ImageFormat::WebP,
            Some(Duration::from_secs(10)),
        )
        .await;

        assert!(
            matches!(refused, Err(NotCleaned::OverBudget)),
            "{refused:?}"
        );
        assert_eq!(free_budget(&media), PROCESSING_BUDGET);
        assert_eq!(media.probe_slots().available_permits(), PROBES_AT_ONCE);
    }

    #[tokio::test]
    async fn at_most_two_headers_are_read_at_once() {
        let root = tempfile::tempdir().unwrap();
        let workers = tempfile::tempdir().unwrap();
        // Each probe hangs until it's killed at its time limit, half a second.
        let worker = script(&workers, "exec /bin/sleep 60")
            .with_times(Duration::from_millis(500), Duration::from_millis(500));
        let media = media(&root).with_worker(worker);
        let probes: Vec<_> = (0..3)
            .map(|_| {
                let media = media.clone();
                tokio::spawn(async move {
                    clean_bytes(&media, b"GIF89a".to_vec(), ImageFormat::Gif, None).await
                })
            })
            .collect();
        until(|| media.probe_slots().available_permits() == 0).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            media.probe_slots().available_permits(),
            0,
            "the third waits"
        );
        for probe in probes {
            let error = probe.await.unwrap().unwrap_err();
            assert!(
                matches!(&error, NotCleaned::Worker(error) if error.is_too_slow()),
                "{error:?}"
            );
        }
        assert_eq!(media.probe_slots().available_permits(), PROBES_AT_ONCE);

        let soon = Some(Duration::from_millis(20));
        let _held = media
            .probe_slots()
            .clone()
            .acquire_many_owned(2)
            .await
            .unwrap();
        let gave_up = clean_bytes(&media, b"GIF89a".to_vec(), ImageFormat::Gif, soon).await;
        assert!(matches!(gave_up, Err(NotCleaned::NoRoom)), "{gave_up:?}");
    }

    #[tokio::test]
    async fn a_header_read_is_killed_when_its_client_goes() {
        let root = tempfile::tempdir().unwrap();
        let workers = tempfile::tempdir().unwrap();
        let pid_file = workers.path().join("pid");
        let worker = script(
            &workers,
            &format!("echo $$ > '{}'\nexec /bin/sleep 60", pid_file.display()),
        );
        let media = media(&root).with_worker(worker);
        let reading = tokio::spawn({
            let media = media.clone();
            async move { clean_bytes(&media, b"GIF89a".to_vec(), ImageFormat::Gif, None).await }
        });
        until(|| std::fs::read_to_string(&pid_file).is_ok_and(|pid| pid.ends_with('\n'))).await;
        let pid = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .to_owned();

        // The client goes away: its request's future, and the header read in it, are dropped.
        reading.abort();
        assert!(reading.await.unwrap_err().is_cancelled());

        // Killed at once: gone, or a zombie until tokio reaps it.
        let state = || {
            let out = std::process::Command::new("/bin/ps")
                .args(["-o", "stat=", "-p", &pid])
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        until(|| state().is_empty() || state().starts_with('Z')).await;
        assert_eq!(media.probe_slots().available_permits(), PROBES_AT_ONCE);
    }

    #[test]
    fn refusals_say_why_in_the_plans_words_even_for_bugs() {
        let message = |error: MediaError| match refused(error) {
            ApiError::Validation(errors) => errors[0].message.clone(),
            other => panic!("not a validation error: {other:?}"),
        };

        assert_eq!(
            message(MediaError::TooSlow),
            "This image takes too long to process. Try a smaller one."
        );
        assert_eq!(
            message(MediaError::TooLarge {
                width: 20_000,
                height: 20_000,
                max_megapixels: 64
            }),
            "This image is too large. Resize it to under 64 megapixels and try again."
        );
        assert_eq!(
            message(MediaError::Unreadable {
                reason: "truncated".to_owned()
            }),
            "This image couldn't be read. Try another file."
        );
        assert_eq!(
            message(MediaError::Internal {
                reason: "an encoder said no".to_owned()
            }),
            NOT_PROCESSED,
            "logged as an error, but a worker mustn't be able to make 500s"
        );
    }

    #[test]
    fn a_worker_that_fails_refuses_the_image_and_only_a_missing_one_is_a_500() {
        let message = |error: WorkerError| match ApiError::from(NotCleaned::Worker(error)) {
            ApiError::Validation(errors) => {
                assert_eq!(errors[0].field, "file");
                errors[0].message.clone()
            }
            other => panic!("not a validation error: {other:?}"),
        };
        let stderr = String::new;
        for crash in [11, 6, 9] {
            assert_eq!(
                message(WorkerError::Failed {
                    status: ExitStatus::from_raw(crash),
                    stderr: stderr()
                }),
                NOT_PROCESSED,
                "signal {crash}"
            );
        }
        assert_eq!(
            message(WorkerError::Failed {
                status: ExitStatus::from_raw(101 << 8),
                stderr: stderr()
            }),
            NOT_PROCESSED,
            "a panic"
        );
        assert_eq!(
            message(WorkerError::TooMuchOutput {
                cap: 1,
                stderr: stderr()
            }),
            NOT_PROCESSED
        );
        let too_slow = "This image takes too long to process. Try a smaller one.";
        assert_eq!(
            message(WorkerError::TimedOut {
                after: Duration::from_secs(20),
                stderr: stderr()
            }),
            too_slow
        );
        assert_eq!(
            message(WorkerError::Failed {
                status: ExitStatus::from_raw(24),
                stderr: stderr()
            }),
            too_slow,
            "SIGXCPU"
        );
        assert!(matches!(
            ApiError::from(NotCleaned::Worker(WorkerError::Spawn {
                path: "/nowhere".into(),
                source: std::io::ErrorKind::NotFound.into(),
            })),
            ApiError::Internal(_)
        ));
    }
}
