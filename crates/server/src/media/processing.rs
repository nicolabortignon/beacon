//! Cleaning images within the server's limits: at most [`IMAGES_AT_ONCE`](super::IMAGES_AT_ONCE)
//! at a time, within
//! [`PROCESSING_BUDGET`] bytes of memory as `beacon-media` estimates it, each stopped after
//! [`IMAGE_DEADLINE`](super::IMAGE_DEADLINE), and none over
//! [`MAX_IMAGE_FILE`](super::MAX_IMAGE_FILE) bytes of file or needing more than the whole budget.
//! Uploaded images also wait at most [`UPLOAD_IMAGE_WAIT`](super::UPLOAD_IMAGE_WAIT) for their
//! turn, and each person has at most [`IMAGES_PER_PERSON`](super::IMAGES_PER_PERSON) queued or
//! processing.
//!
//! The permits move into the blocking thread that does the work, along with reading the file, so
//! they're held exactly as long as the work. A caller that stops waiting (a client gone, the
//! upload deadline, a job's time limit) can't cancel a decode already running, and doesn't free
//! memory that decode still uses. An uploaded image's place in its uploader's count goes with
//! them.

use std::time::{Duration, Instant};

use tempfile::NamedTempFile;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use super::pipeline::{self, Dimensions, ImageFormat, ImageLimits, MediaError, ProcessedImage};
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
    /// The server failed.
    Failed(anyhow::Error),
}

impl NotCleaned {
    fn failed(error: impl std::error::Error + Send + Sync + 'static) -> Self {
        Self::Failed(anyhow::Error::new(error))
    }
}

impl From<NotCleaned> for ApiError {
    fn from(not_cleaned: NotCleaned) -> Self {
        match not_cleaned {
            NotCleaned::Refused(error) => refused(error),
            NotCleaned::OverBudget => ApiError::invalid("file", OVER_BUDGET),
            NotCleaned::NoRoom => ApiError::Busy {
                detail: "The server is busy processing other images. Try again in 30 seconds.",
                retry_after_secs: BUSY_RETRY.as_secs(),
            },
            NotCleaned::Failed(error) => ApiError::Internal(error),
        }
    }
}

/// The answer to an image `beacon-media` refused: `validation_failed` on `file` with the plan's
/// words, or a 500 for [`MediaError::Internal`], which is a bug rather than the file's fault.
pub(crate) fn refused(error: MediaError) -> ApiError {
    let message = match &error {
        MediaError::TooSlow => {
            "This image takes too long to process. Try a smaller one.".to_owned()
        }
        // The library's messages are the plan's: "This image is too large. Resize it to under 64
        // megapixels and try again.", "This image couldn't be read. Try another file." and the
        // two for GIFs.
        MediaError::TooLarge { .. }
        | MediaError::TooManyFrames { .. }
        | MediaError::AnimationTooLarge { .. }
        | MediaError::Unreadable { .. } => error.to_string(),
        MediaError::Internal { .. } => {
            return ApiError::Internal(
                anyhow::Error::new(error).context("the image pipeline failed"),
            );
        }
    };
    ApiError::invalid("file", &message)
}

/// Cleans a spooled image that `uploader` sent: refuses it from its size or header, then reads it
/// whole, decodes it and encodes it again on a blocking thread, within the limits. It counts
/// against the uploader's [`IMAGES_PER_PERSON`](super::IMAGES_PER_PERSON) from here until its
/// processing ends, and gives up as busy when it's waited
/// [`UPLOAD_IMAGE_WAIT`](super::UPLOAD_IMAGE_WAIT) for its turn.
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
    // One limit for every wait: the image's turn among its uploader's, then a GIF's header, then
    // the image.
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
    let cleaned = run_budgeted(media, weight, Some(wait_until), move || {
        // Dropped when the work ends, whether or not its client is still there.
        let _queued = queued;
        let bytes = std::fs::read(file.path()).map_err(NotCleaned::failed)?;
        drop(file);
        clean(&bytes, format, limits, deadline)
    })
    .await?;
    Ok(cleaned?)
}

/// Cleans an image already in memory, such as a link preview's. With `wait`, gives up with
/// [`NotCleaned::NoRoom`] when the budget has no room by then.
pub(crate) async fn clean_bytes(
    media: &Media,
    bytes: Vec<u8>,
    format: ImageFormat,
    wait: Option<Duration>,
) -> Result<ProcessedImage, NotCleaned> {
    let limits = ImageLimits::default();
    let dimensions = pipeline::probe(&bytes, format).map_err(NotCleaned::Refused)?;
    limits.check(&dimensions).map_err(NotCleaned::Refused)?;
    let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let weight = weight(dimensions.memory_estimate, size)?;
    let deadline = media.image_deadline();
    let wait_until = wait.map(|wait| tokio::time::Instant::now() + wait);
    run_budgeted(media, weight, wait_until, move || {
        clean(&bytes, format, limits, deadline)
    })
    .await?
}

/// Decodes and encodes an image again, stopping after `deadline` from now.
fn clean(
    bytes: &[u8],
    format: ImageFormat,
    limits: ImageLimits,
    deadline: Duration,
) -> Result<ProcessedImage, NotCleaned> {
    let limits = ImageLimits {
        deadline: Some(Instant::now() + deadline),
        ..limits
    };
    pipeline::process_image(bytes, format, &limits).map_err(NotCleaned::Refused)
}

/// What an image takes from the budget: its decoded size, as estimated from its header, and its
/// file, which is read into memory too. One that would take more than the whole budget is refused
/// with [`NotCleaned::OverBudget`]: processing it would use more memory than the budget allows.
fn weight(memory_estimate: u64, size: u64) -> Result<u64, NotCleaned> {
    let weight = memory_estimate.saturating_add(size);
    if weight > PROCESSING_BUDGET {
        return Err(NotCleaned::OverBudget);
    }
    Ok(weight)
}

/// Runs `work` on a blocking thread once one of the [`IMAGES_AT_ONCE`](super::IMAGES_AT_ONCE)
/// slots is free and the budget has room for `weight` bytes, waiting for both until `wait_until`
/// at the latest. The permits, and whatever `work` holds, are held by the blocking thread until
/// `work` returns, whether or not anyone still waits for it.
pub(crate) async fn run_budgeted<T: Send + 'static>(
    media: &Media,
    weight: u64,
    wait_until: Option<tokio::time::Instant>,
    work: impl FnOnce() -> T + Send + 'static,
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
    tokio::task::spawn_blocking(move || {
        let _held = permits;
        work()
    })
    .await
    .map_err(NotCleaned::failed)
}

/// The image's dimensions from its header. JPEG, PNG and WebP headers come first in the file;
/// GIFs, and the odd file whose header is further in, are read whole on a blocking thread,
/// within the limits, waiting for their turn until `wait_until`. The file and its place in its
/// uploader's count come back for processing; that thread holds the place while it runs.
async fn dimensions(
    media: &Media,
    (file, queued): (NamedTempFile, QueuedImage),
    size: u64,
    format: ImageFormat,
    wait_until: tokio::time::Instant,
) -> Result<(NamedTempFile, QueuedImage, Dimensions), NotCleaned> {
    if format != ImageFormat::Gif {
        let head = read_head(&file, PROBE_BYTES.min(size)).await?;
        match pipeline::probe(&head, format) {
            Ok(dimensions) => return Ok((file, queued, dimensions)),
            Err(error) if size <= PROBE_BYTES => return Err(NotCleaned::Refused(error)),
            Err(_) => {}
        }
    }
    let (file, queued, probed) = run_budgeted(media, size, Some(wait_until), move || {
        let probed = std::fs::read(file.path())
            .map_err(NotCleaned::failed)
            .and_then(|bytes| pipeline::probe(&bytes, format).map_err(NotCleaned::Refused));
        (file, queued, probed)
    })
    .await?;
    Ok((file, queued, probed?))
}

async fn read_head(file: &NamedTempFile, length: u64) -> Result<Vec<u8>, NotCleaned> {
    let mut head = Vec::with_capacity(usize::try_from(length).unwrap_or(0));
    tokio::fs::File::open(file.path())
        .await
        .map_err(NotCleaned::failed)?
        .take(length)
        .read_to_end(&mut head)
        .await
        .map_err(NotCleaned::failed)?;
    Ok(head)
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;
    use crate::media::IMAGES_AT_ONCE;
    use crate::media::store::LocalStore;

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

    #[tokio::test]
    async fn the_budget_is_held_until_the_work_ends_even_when_nobody_waits_any_more() {
        let root = tempfile::tempdir().unwrap();
        let media = media(&root);
        let (started, has_started) = mpsc::channel();
        let (finish, may_finish) = mpsc::channel::<()>();
        let waiting = tokio::spawn({
            let media = media.clone();
            async move {
                run_budgeted(&media, 100 * MIB, None, move || {
                    started.send(()).unwrap();
                    may_finish.recv().unwrap();
                })
                .await
            }
        });
        tokio::task::spawn_blocking(move || has_started.recv().unwrap())
            .await
            .unwrap();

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
        let (started, starts) = mpsc::channel();
        let mut finishes = Vec::new();
        let mut tasks = Vec::new();
        for n in 0..3_usize {
            let (finish, may_finish) = mpsc::channel::<()>();
            finishes.push(finish);
            let (started, media) = (started.clone(), media.clone());
            tasks.push(tokio::spawn(async move {
                run_budgeted(&media, MIB, None, move || {
                    started.send(n).unwrap();
                    may_finish.recv().unwrap();
                })
                .await
                .unwrap();
            }));
        }

        let (first_two, starts) = tokio::task::spawn_blocking(move || {
            let first_two: Vec<usize> = (0..2).map(|_| starts.recv().unwrap()).collect();
            (first_two, starts)
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(starts.try_recv().is_err(), "the third waits for a slot");
        assert_eq!(media.image_slots().available_permits(), 0);

        finishes[first_two[0]].send(()).unwrap();
        let third = tokio::task::spawn_blocking(move || starts.recv().unwrap())
            .await
            .unwrap();
        assert!(!first_two.contains(&third), "the one that waited");
        for (n, finish) in finishes.iter().enumerate() {
            if n != first_two[0] {
                finish.send(()).unwrap();
            }
        }
        for task in tasks {
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn waiting_for_room_can_give_up() {
        let root = tempfile::tempdir().unwrap();
        let media = media(&root);
        let (finish, may_finish) = mpsc::channel::<()>();
        let whole = tokio::spawn({
            let media = media.clone();
            async move {
                run_budgeted(&media, PROCESSING_BUDGET, None, move || {
                    may_finish.recv().unwrap();
                })
                .await
                .unwrap();
            }
        });
        until(|| free_budget(&media) == 0).await;

        let soon = tokio::time::Instant::now() + Duration::from_millis(20);
        let gave_up = run_budgeted(&media, MIB, Some(soon), || ()).await;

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
    async fn a_link_preview_image_that_needs_more_than_the_budget_is_refused_undecoded() {
        let root = tempfile::tempdir().unwrap();
        let media = media(&root);
        // A WebP that's only its header: 8000 × 8000 with transparency. Decoded, it would be
        // unreadable.
        let mut webp = b"RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0\x10\0\0\0".to_vec();
        webp.extend_from_slice(&[0x3F, 0x1F, 0, 0x3F, 0x1F, 0]);
        let wait = Some(Duration::from_secs(10));

        let refused = clean_bytes(&media, webp, ImageFormat::WebP, wait).await;

        assert!(
            matches!(refused, Err(NotCleaned::OverBudget)),
            "{refused:?}"
        );
        assert_eq!(free_budget(&media), PROCESSING_BUDGET);
    }

    #[test]
    fn refusals_say_why_in_the_plans_words_and_bugs_are_500s() {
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
        assert!(matches!(
            refused(MediaError::Internal {
                reason: "an encoder said no".to_owned()
            }),
            ApiError::Internal(_)
        ));
    }
}
