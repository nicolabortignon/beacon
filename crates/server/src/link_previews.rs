//! Link previews: the server fetches what a linked page says, with `beacon-linkpreview`, and
//! keeps it in a cache keyed by canonical URL. Clients never contact the linked site; the
//! preview image goes through the media pipeline and is served by Beacon.
//!
//! - `POST /link-previews` answers from the cache, or fetches there and then, waiting at most 6
//!   seconds; an expired success is the answer whenever a new one can't be had in time.
//! - Posts keep the canonical URL of their first link ([`preview_url`]); when the cache has
//!   nothing fresh for it, a `link_preview.fetch` job fetches it. Posts read the cache when
//!   they're loaded ([`for_posts`]).
//! - Successful results are fresh for 7 days and failures for an hour. An expired result is
//!   fetched again the next time it's asked for or posted; until then posts keep showing it, and
//!   a success isn't replaced by a failure, only kept for another hour.
//! - `BEACON_LINK_PREVIEWS=off` stops all of it: nothing is fetched and no preview is shown.
//!
//! Fetching is rationed, so nobody can keep the fetcher to themselves:
//! - The fetcher fetches two previews at once. Another waits up to 3 seconds for a turn, then
//!   gives up as busy, which says nothing about the link and isn't cached: the composer gets no
//!   preview this time, and a post's fetch job tries again later.
//! - A link is fetched once at a time: everyone who asks while it's being fetched shares that
//!   fetch.
//! - Each person may have one fetch running, and [`FETCH_TIME_PER_ACCOUNT`] of fetching in any
//!   [`FETCH_TIME_WINDOW`], counted from a fetch's start to its end, image included (a fetch the
//!   fetcher was too busy for counts nothing, and neither does sharing someone else's). A fetch
//!   is charged to whoever asked for it with `POST /link-previews`, and a post's fetch job to the
//!   post's author. Past either limit, `POST /link-previews` answers from the cache, expired or
//!   not, fetches nothing and caches nothing, and a fetch job is put off, without using one of
//!   its attempts, until the author will be within them again. What's cached is always served,
//!   within the 30 requests a minute everyone gets.
//! - A post has one fetch job at most, for its latest link, and a job whose post no longer
//!   previews that link (edited, deleted, or its preview turned off) is done without fetching.
//!   Edits are limited to 30 a minute.
//!
//! The rations are kept in memory, which is right while Beacon runs as a single instance; each
//! instance would ration separately.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::hash::{BuildHasher, RandomState};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use beacon_linkpreview::{FetchConfig, FetchedImage, Fetcher, PagePreview, PreviewError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgExecutor, PgPool};
use tokio::sync::watch;
use utoipa::ToSchema;
use uuid::Uuid;

pub use beacon_linkpreview::canonicalise;

use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::config::IpNet;
use crate::http::{ApiError, ApiJson, Problem};
use crate::jobs::{self, LINK_PREVIEW_FETCH, Ran};
use crate::media::pipeline::{self, Sniffed, VariantName};
use crate::media::processing::{self, NotCleaned};
use crate::media::store::storage_key;
use crate::media::upload::{store_variants, take_back};
use crate::media::{LinkPreview, LinkPreviewImage, MEDIA_PATH, Media, MediaRow};
use crate::{AppState, VERSION};

/// How long `POST /link-previews` waits for a fetch. A fetch that takes longer still fills the
/// cache, for the post and the composer's next request.
pub const FETCH_BUDGET: Duration = Duration::from_secs(6);
/// How long a preview's image waits for room among the images being processed. Past that, the
/// preview is kept without its image.
pub const IMAGE_WAIT: Duration = Duration::from_secs(10);
/// The fetching time each person gets in any [`FETCH_TIME_WINDOW`].
pub const FETCH_TIME_PER_ACCOUNT: Duration = Duration::from_secs(30);
/// The rolling window [`FETCH_TIME_PER_ACCOUNT`] is counted over.
pub const FETCH_TIME_WINDOW: Duration = Duration::from_secs(10 * 60);
/// How soon a post's fetch job tries again while its author has a fetch running.
pub const RUNNING_FETCH_RETRY: Duration = Duration::from_secs(10);

/// Whether link previews are on, and the fetcher when they are, with the rations it's shared
/// by. Clones share both.
#[derive(Debug, Clone, Default)]
pub struct LinkPreviews {
    fetcher: Option<Fetcher>,
    rations: Arc<Rations>,
}

impl LinkPreviews {
    /// Previews turned off (`BEACON_LINK_PREVIEWS=off`): nothing is fetched or shown.
    pub fn off() -> Self {
        Self::default()
    }

    /// Previews fetched with `fetcher`.
    pub fn on(fetcher: Fetcher) -> Self {
        Self {
            fetcher: Some(fetcher),
            rations: Arc::default(),
        }
    }

    /// The same previews with other rations, for tests: `POST /link-previews` waits `wait` for a
    /// fetch instead of [`FETCH_BUDGET`], and each person gets `per_account` of fetching in any
    /// `window`. Production uses the constants.
    pub fn with_rations(self, wait: Duration, per_account: Duration, window: Duration) -> Self {
        Self {
            rations: Arc::new(Rations {
                wait,
                per_account,
                window,
                ..Rations::default()
            }),
            ..self
        }
    }

    /// Previews as configured: on with production's fetcher, which also refuses the networks in
    /// `deny` (`BEACON_LINK_PREVIEW_DENY`), or off.
    pub fn from_config(enabled: bool, deny: &[IpNet]) -> anyhow::Result<Self> {
        if !enabled {
            return Ok(Self::off());
        }
        Ok(Self::on(Fetcher::new(fetch_config(deny))?))
    }

    pub fn enabled(&self) -> bool {
        self.fetcher.is_some()
    }

    /// The fetch of `url` (canonical) that's running, or a new one, which fills the cache even
    /// if nobody waits for it. A new fetch is charged to `account`, whose rations may stop it;
    /// sharing a running one is free. `None` when the fetch can't start: `account` is past its
    /// rations, or previews are off.
    fn fetch(&self, state: &AppState, db: &PgPool, url: &str, account: Uuid) -> Option<Fetching> {
        let fetcher = self.fetcher.clone()?;
        let mut running = lock(&self.rations.running);
        if let Some(fetching) = running.get(url) {
            return Some(fetching.clone());
        }
        if !self.rations.admit(account, Instant::now()) {
            return None;
        }
        let (done, fetching) = watch::channel(None);
        running.insert(url.to_owned(), fetching.clone());
        let mut ration = Ration {
            rations: self.rations.clone(),
            url: url.to_owned(),
            account,
            started: Instant::now(),
        };
        let (state, db, url) = (state.clone(), db.clone(), url.to_owned());
        tokio::spawn(async move {
            let fetched = fetch_and_store(&fetcher, &state, &db, &url).await;
            if matches!(fetched, Fetched::Busy) {
                // Waiting for a turn that never came isn't fetching.
                ration.started = Instant::now();
            }
            // Given back first, so whoever hears how it went finds the link and the account free.
            drop(ration);
            done.send_replace(Some(fetched));
        });
        Some(fetching)
    }
}

/// How a fetch went, for everyone waiting for it.
#[derive(Debug, Clone)]
enum Fetched {
    /// The result is in the cache, and this is the preview the cache now has for the link.
    Stored(Option<LinkPreview>),
    /// The fetcher was busy with other previews: nothing was fetched or cached.
    Busy,
    /// The server couldn't store the result.
    Failed(String),
}

/// A running fetch, for waiting for how it went: `None` until it's done. Closed without a value
/// if the fetch stopped, by a panic, before then.
type Fetching = watch::Receiver<Option<Fetched>>;

/// How the fetch behind `fetching` went, waiting at most `wait` for it, or until it's done when
/// `wait` is `None`. `None` when the wait runs out or the fetch stopped.
async fn outcome(mut fetching: Fetching, wait: Option<Duration>) -> Option<Fetched> {
    let done = fetching.wait_for(Option::is_some);
    let done = match wait {
        Some(wait) => tokio::time::timeout(wait, done).await.ok()?,
        None => done.await,
    };
    done.ok().and_then(|fetched| fetched.clone())
}

/// What's being fetched, and how much each person has fetched lately. In memory; see the
/// module's documentation.
struct Rations {
    /// How long `POST /link-previews` waits for a fetch.
    wait: Duration,
    /// The fetching time each person gets in any `window`.
    per_account: Duration,
    window: Duration,
    /// The fetches running, by canonical URL.
    running: Mutex<HashMap<String, Fetching>>,
    /// People with a fetch running or fetching time counted in the last `window`.
    accounts: Mutex<HashMap<Uuid, Account>>,
}

impl Default for Rations {
    fn default() -> Self {
        Self {
            wait: FETCH_BUDGET,
            per_account: FETCH_TIME_PER_ACCOUNT,
            window: FETCH_TIME_WINDOW,
            running: Mutex::default(),
            accounts: Mutex::default(),
        }
    }
}

impl fmt::Debug for Rations {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Rations")
            .field("wait", &self.wait)
            .field("per_account", &self.per_account)
            .field("window", &self.window)
            .finish_non_exhaustive()
    }
}

/// A person's fetching.
#[derive(Debug, Default)]
struct Account {
    /// A fetch they started is running.
    fetching: bool,
    /// When each of their fetches in the window ended, and how long it took, oldest first.
    spent: VecDeque<(Instant, Duration)>,
}

impl Rations {
    /// Whether `account` may start a fetch at `now`, which then counts as running. People with
    /// nothing in the window are forgotten on the way.
    fn admit(&self, account: Uuid, now: Instant) -> bool {
        let mut accounts = lock(&self.accounts);
        accounts.retain(|_, person| {
            while person
                .spent
                .front()
                .is_some_and(|(ended, _)| now.saturating_duration_since(*ended) >= self.window)
            {
                person.spent.pop_front();
            }
            person.fetching || !person.spent.is_empty()
        });
        let person = accounts.entry(account).or_default();
        let spent: Duration = person.spent.iter().map(|(_, took)| *took).sum();
        if person.fetching || spent >= self.per_account {
            return false;
        }
        person.fetching = true;
        true
    }

    /// How long from `now` until `account` may start a fetch again, as far as can be told: until
    /// enough of their fetching has left the window, and at least [`RUNNING_FETCH_RETRY`] while
    /// a fetch of theirs is running.
    fn wait_for(&self, account: Uuid, now: Instant) -> Duration {
        let accounts = lock(&self.accounts);
        let Some(person) = accounts.get(&account) else {
            return Duration::ZERO;
        };
        let mut spent: Duration = person.spent.iter().map(|(_, took)| *took).sum();
        let mut wait = Duration::ZERO;
        for (ended, took) in &person.spent {
            if spent < self.per_account {
                break;
            }
            spent = spent.saturating_sub(*took);
            wait = (*ended + self.window).saturating_duration_since(now);
        }
        if person.fetching {
            wait.max(RUNNING_FETCH_RETRY)
        } else {
            wait
        }
    }

    /// Counts a fetch `account` started, which ended at `now` after `took`.
    fn finished(&self, account: Uuid, took: Duration, now: Instant) {
        let mut accounts = lock(&self.accounts);
        let person = accounts.entry(account).or_default();
        person.fetching = false;
        person.spent.push_back((now, took));
    }
}

/// A fetch's place in the rations, given back when the fetch ends, a panic included.
struct Ration {
    rations: Arc<Rations>,
    url: String,
    /// Who the fetch is charged to.
    account: Uuid,
    started: Instant,
}

impl Drop for Ration {
    fn drop(&mut self) {
        lock(&self.rations.running).remove(&self.url);
        self.rations
            .finished(self.account, self.started.elapsed(), Instant::now());
    }
}

/// Up to a tenth of `wait`, or of a second if that's more, at random: jobs put off together
/// don't all come due at once.
fn jitter(wait: Duration) -> Duration {
    let most = (wait / 10).max(Duration::from_secs(1));
    let random = RandomState::new().hash_one(Instant::now()) % 1000;
    most * u32::try_from(random).expect("under 1000") / 1000
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Production's fetch settings: Beacon's version for the User-Agent, and the networks to refuse
/// on top of the built-in rules.
pub fn fetch_config(deny: &[IpNet]) -> FetchConfig {
    FetchConfig {
        version: VERSION.to_owned(),
        deny: deny
            .iter()
            .map(|net| (net.network(), net.prefix()))
            .collect(),
    }
}

/// `POST /link-previews`
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkPreviewRequest {
    /// An `http` or `https` link, such as the first of a draft's `links`.
    #[schema(example = "https://example.com/news/launch")]
    pub url: String,
}

/// A link's preview, or `null`: previews are off, the address isn't allowed, the site gave
/// nothing usable, or it couldn't be fetched just now.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreviewResponse {
    #[schema(required = true)]
    pub preview: Option<LinkPreview>,
}

/// Preview a link
///
/// What a link's page says: its title, description, site name and image, from the cache or
/// fetched there and then (waiting at most 6 seconds). Composers call it, debounced, to show the
/// preview before posting, which also warms the cache for the post. `preview` is `null` when
/// previews are off, the address isn't allowed (private networks, other ports), the site gave
/// nothing usable, or it couldn't be fetched just now: it took longer than 6 seconds (the fetch
/// goes on, for the next request), the server was busy fetching others, or the person has had
/// their share of fetching (one fetch at a time, and 30 seconds of fetching in any 10 minutes).
/// When a preview has expired, that one is the answer until a new one is fetched. 30 a minute
/// per person.
#[utoipa::path(
    post,
    path = "/v1/link-previews",
    tag = "media",
    operation_id = "previewLink",
    security(("session" = []), ("bearer" = [])),
    request_body = LinkPreviewRequest,
    responses(
        (status = 200, description = "The preview, or `null`.", body = LinkPreviewResponse),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: no `url`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn preview(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<LinkPreviewRequest>,
) -> Result<Json<LinkPreviewResponse>, ApiError> {
    let answer = |preview| Json(LinkPreviewResponse { preview });
    let previews = state.link_previews();
    if !previews.enabled() {
        return Ok(answer(None));
    }
    state
        .rate_limiter()
        .check(&[(Limit::LinkPreview, rate_limit::user_key(auth.user.id))])?;
    let Some(url) = canonicalise(&request.url) else {
        return Ok(answer(None));
    };
    let url = url.to_string();
    let cached = cached(&auth.db, std::slice::from_ref(&url)).await?;
    let entry = cached.get(&url);
    if let Some(entry) = entry.filter(|entry| entry.fresh) {
        return Ok(answer(entry.preview()));
    }
    // An expired success is the answer whenever a new one can't be had in time.
    let stale = entry.and_then(CachedPreview::preview);
    let Some(fetching) = previews.fetch(&state, &auth.db, &url, auth.user.id) else {
        return Ok(answer(stale));
    };
    Ok(answer(
        match outcome(fetching, Some(previews.rations.wait)).await {
            Some(Fetched::Stored(preview)) => preview.or(stale),
            Some(Fetched::Busy | Fetched::Failed(_)) | None => stale,
        },
    ))
}

/// The canonical URL a post's preview is for: its first link, unless it has attachments or a
/// poll, or its author turned the preview off.
pub(crate) fn preview_url(
    links: &[String],
    has_attachments: bool,
    has_poll: bool,
    off: bool,
) -> Option<String> {
    if has_attachments || has_poll || off {
        return None;
    }
    canonicalise(links.first()?).map(String::from)
}

/// Makes sure the cache will have `url`, the preview URL of `post` by `author`: when nothing fresh
/// is there and previews are on, gives the post a fetch job, in the caller's transaction,
/// charged to `author`. It replaces the post's earlier job, if one is waiting. Returns whether
/// it did; wake the worker once it's committed.
pub(crate) async fn request_fetch(
    conn: &mut PgConnection,
    state: &AppState,
    url: &str,
    author: Uuid,
    post: Uuid,
) -> Result<bool, sqlx::Error> {
    if !state.link_previews().enabled() {
        return Ok(false);
    }
    let fresh: bool = sqlx::query_scalar(
        "select exists (select 1 from link_previews where url = $1 and expires_at > now())",
    )
    .bind(url)
    .fetch_one(&mut *conn)
    .await?;
    if fresh {
        return Ok(false);
    }
    // One job per post: editing a post again and again leaves one job, for its latest link.
    jobs::enqueue_replacing(
        &mut *conn,
        LINK_PREVIEW_FETCH,
        &json!({"url": url, "account": author, "post": post}),
        &format!("post:{post}"),
    )
    .await?;
    Ok(true)
}

/// Runs a `link_preview.fetch` job. A site that fails is a result like any other (cached for an
/// hour), so only a busy fetcher and the server's own failures make the job fail and retry. A
/// job whose post no longer previews its link is done without fetching it, and one whose author
/// is past their rations is put off until they'd be within them again.
pub(crate) async fn run_fetch_job(state: &AppState, payload: &Value) -> Result<Ran, String> {
    let Some(url) = payload["url"].as_str().and_then(canonicalise) else {
        return Err(format!("not a link that can have a preview: {payload}"));
    };
    let uuid = |field: &str| {
        payload[field]
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok())
    };
    let (Some(author), Some(post)) = (uuid("account"), uuid("post")) else {
        return Err(format!("no post and author to fetch for: {payload}"));
    };
    let previews = state.link_previews();
    if !previews.enabled() {
        return Ok(Ran::Done);
    }
    let db = state
        .db()
        .cloned()
        .ok_or_else(|| "no database".to_owned())?;
    let url = url.to_string();
    let wanted: bool = sqlx::query_scalar(
        "select exists (select 1 from posts \
             where id = $1 and author_id = $2 and link_preview_url = $3 and deleted_at is null)",
    )
    .bind(post)
    .bind(author)
    .bind(&url)
    .fetch_one(&db)
    .await
    .map_err(|error| error.to_string())?;
    if !wanted {
        // Edited, deleted, or its preview turned off since.
        return Ok(Ran::Done);
    }
    let cached = cached(&db, std::slice::from_ref(&url))
        .await
        .map_err(|error| error.to_string())?;
    if cached.get(&url).is_some_and(|entry| entry.fresh) {
        return Ok(Ran::Done);
    }
    let Some(fetching) = previews.fetch(state, &db, &url, author) else {
        let wait = previews.rations.wait_for(author, Instant::now());
        return Ok(Ran::Deferred {
            reason: "its author has had their share of fetching previews: trying again later"
                .into(),
            wait: wait + jitter(wait),
        });
    };
    // The worker's time limit bounds the wait.
    match outcome(fetching, None).await {
        Some(Fetched::Stored(_)) => Ok(Ran::Done),
        Some(Fetched::Busy) => {
            Err("too many previews are being fetched: trying again later".into())
        }
        Some(Fetched::Failed(error)) => Err(error),
        None => Err("the fetch stopped before it was done".into()),
    }
}

/// Fetches `url` (canonical) with `fetcher` and stores the result in the cache.
async fn fetch_and_store(fetcher: &Fetcher, state: &AppState, db: &PgPool, url: &str) -> Fetched {
    let stored = async {
        let parsed = url::Url::parse(url)?;
        match fetcher.preview(&parsed).await {
            Ok(page) => store_success(state, db, url, page).await?,
            Err(PreviewError::Busy) => {
                tracing::info!("too many link previews are being fetched: nothing fetched");
                return Ok(Fetched::Busy);
            }
            Err(error) => {
                tracing::info!(%error, "no link preview");
                store_failure(db, url).await?;
            }
        }
        let cached = cached(db, &[url.to_owned()]).await?;
        anyhow::Ok(Fetched::Stored(
            cached.get(url).and_then(CachedPreview::preview),
        ))
    };
    stored.await.unwrap_or_else(|error| {
        let error = format!("{error:#}");
        tracing::warn!(error, "can't store a link preview");
        Fetched::Failed(error)
    })
}

/// Keeps a page's preview for 7 days, with its image cleaned and stored if it has a usable one.
async fn store_success(
    state: &AppState,
    db: &PgPool,
    url: &str,
    page: PagePreview,
) -> anyhow::Result<()> {
    let image = match (page.image, state.media()) {
        (Some(image), Some(media)) => store_image(media, db, image).await,
        _ => None,
    };
    sqlx::query(
        "insert into link_previews \
             (url, status, title, description, site_name, image_media_id, fetched_at, expires_at) \
         values ($1, 'ok', $2, $3, $4, $5, now(), now() + interval '7 days') \
         on conflict (url) do update set \
             status = 'ok', title = excluded.title, description = excluded.description, \
             site_name = excluded.site_name, image_media_id = excluded.image_media_id, \
             fetched_at = excluded.fetched_at, expires_at = excluded.expires_at",
    )
    .bind(url)
    .bind(page.title)
    .bind(page.description)
    .bind(page.site_name)
    .bind(image)
    .execute(db)
    .await?;
    Ok(())
}

/// Remembers for an hour that `url` has no preview. An earlier success is kept, as it was, for
/// that hour instead: posts go on showing it.
async fn store_failure(db: &PgPool, url: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into link_previews (url, status, expires_at) \
         values ($1, 'failed', now() + interval '1 hour') \
         on conflict (url) do update set expires_at = excluded.expires_at",
    )
    .bind(url)
    .execute(db)
    .await
    .map(drop)
}

/// Cleans a preview image and stores its `large` variant, the one previews show. Returns the new
/// media item, or `None` when the image can't be used: the preview goes without.
async fn store_image(media: &Media, db: &PgPool, image: FetchedImage) -> Option<Uuid> {
    let name = image
        .url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .map(percent_decode)
        .unwrap_or_default();
    let name = pipeline::sanitise_file_name(&name);
    let Sniffed::Image(format) = pipeline::sniff(&image.bytes, &name) else {
        return None;
    };
    let processed =
        match processing::clean_bytes(media, image.bytes, format, Some(IMAGE_WAIT)).await {
            Ok(processed) => processed,
            Err(NotCleaned::NoRoom) => {
                tracing::info!("no room to clean a link preview's image: kept without it");
                return None;
            }
            // The worker's failure is logged where it happened, with what it wrote to stderr.
            Err(NotCleaned::Worker(_)) => return None,
            Err(error) => {
                tracing::info!(?error, "a link preview's image can't be used");
                return None;
            }
        };
    let id = Uuid::now_v7();
    let key = storage_key(id);
    let large = [VariantName::Large];
    let row = MediaRow::image(id, None, &name, &processed, VariantName::Large, &large, key);
    // On record before its file is written: one cut off from here on is an unused preview image,
    // which the clean-up removes.
    if let Err(error) = row.insert(db).await {
        tracing::warn!(%error, "can't record a link preview's image");
        return None;
    }
    match store_variants(media, &row.storage_key, processed, &large).await {
        Ok(()) => Some(id),
        Err(error) => {
            tracing::warn!(?error, "can't store a link preview's image");
            take_back(db, media, &row).await;
            None
        }
    }
}

/// `%20` and friends decoded, for a file name; anything that isn't UTF-8 stays as it was.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| char::from(b).to_digit(16);
        if bytes[i] == b'%'
            && let (Some(high), Some(low)) = (
                bytes.get(i + 1).copied().and_then(hex),
                bytes.get(i + 2).copied().and_then(hex),
            )
        {
            decoded.push(u8::try_from(high * 16 + low).expect("two hex digits"));
            i += 3;
        } else {
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(decoded).unwrap_or_else(|_| text.to_owned())
}

/// A cached result, with its image.
#[derive(Debug, sqlx::FromRow)]
struct CachedPreview {
    url: String,
    status: String,
    title: Option<String>,
    description: Option<String>,
    site_name: Option<String>,
    /// Not expired yet.
    fresh: bool,
    image_id: Option<Uuid>,
    image_width: Option<i32>,
    image_height: Option<i32>,
    image_placeholder: Option<String>,
}

impl CachedPreview {
    /// The preview, for a success, fresh or not.
    fn preview(&self) -> Option<LinkPreview> {
        if self.status != "ok" {
            return None;
        }
        let image = match (self.image_id, self.image_width, self.image_height) {
            (Some(id), Some(width), Some(height)) => Some(LinkPreviewImage {
                url: format!("{MEDIA_PATH}/{id}/{}", VariantName::Large.as_str()),
                width,
                height,
                placeholder: self.image_placeholder.clone(),
            }),
            _ => None,
        };
        Some(LinkPreview {
            url: self.url.clone(),
            title: self.title.clone(),
            description: self.description.clone(),
            site_name: self.site_name.clone(),
            image,
        })
    }
}

/// What the cache holds for `urls`: one query.
async fn cached<'e>(
    db: impl PgExecutor<'e>,
    urls: &[String],
) -> Result<HashMap<String, CachedPreview>, sqlx::Error> {
    if urls.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<CachedPreview> = sqlx::query_as(
        "select lp.url, lp.status, lp.title, lp.description, lp.site_name, \
                lp.expires_at > now() as fresh, m.id as image_id, m.width as image_width, \
                m.height as image_height, m.placeholder as image_placeholder \
         from link_previews lp left join media m on m.id = lp.image_media_id \
         where lp.url = any($1)",
    )
    .bind(urls)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(|row| (row.url.clone(), row)).collect())
}

/// The previews of posts, by post, from their preview URLs: one query for a page. Nothing when
/// previews are off.
pub(crate) async fn for_posts<'e>(
    db: impl PgExecutor<'e>,
    state: &AppState,
    posts: &[(Uuid, &str)],
) -> Result<HashMap<Uuid, LinkPreview>, sqlx::Error> {
    if !state.link_previews().enabled() || posts.is_empty() {
        return Ok(HashMap::new());
    }
    let mut urls: Vec<String> = posts.iter().map(|(_, url)| (*url).to_owned()).collect();
    urls.sort_unstable();
    urls.dedup();
    let cached = cached(db, &urls).await?;
    Ok(posts
        .iter()
        .filter_map(|(post, url)| Some((*post, cached.get(*url)?.preview()?)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn links(urls: &[&str]) -> Vec<String> {
        urls.iter().map(|url| (*url).to_owned()).collect()
    }

    #[test]
    fn a_post_previews_its_first_link_in_canonical_form() {
        let both = links(&["HTTPS://Example.COM:443/a#top", "https://other.test/"]);

        assert_eq!(
            preview_url(&both, false, false, false).as_deref(),
            Some("https://example.com/a")
        );
        assert_eq!(preview_url(&links(&[]), false, false, false), None);
    }

    #[test]
    fn attachments_polls_and_turning_it_off_mean_no_preview() {
        let one = links(&["https://example.com/"]);

        assert_eq!(preview_url(&one, true, false, false), None);
        assert_eq!(preview_url(&one, false, true, false), None);
        assert_eq!(preview_url(&one, false, false, true), None);
    }

    #[test]
    fn only_the_first_link_counts_even_when_it_cant_have_a_preview() {
        let credentials_first = links(&["https://user:secret@example.com/", "https://ok.test/"]);

        assert_eq!(preview_url(&credentials_first, false, false, false), None);
    }

    #[test]
    fn each_person_has_one_fetch_running_at_most() {
        let rations = Rations::default();
        let (ada, grace) = (Uuid::now_v7(), Uuid::now_v7());
        let now = Instant::now();

        assert!(rations.admit(ada, now));
        assert!(!rations.admit(ada, now), "one is running");
        assert!(rations.admit(grace, now), "others aren't held up");
        rations.finished(ada, Duration::from_secs(1), now);
        assert!(rations.admit(ada, now));
    }

    #[test]
    fn fetching_time_is_counted_over_a_rolling_window() {
        let rations = Rations::default();
        let ada = Uuid::now_v7();
        let start = Instant::now();
        let took = FETCH_TIME_PER_ACCOUNT / 2;
        for n in 0..2 {
            let now = start + Duration::from_secs(n);
            assert!(rations.admit(ada, now), "fetch {n}");
            rations.finished(ada, took, now);
        }

        assert!(!rations.admit(ada, start + FETCH_TIME_WINDOW - Duration::from_secs(1)));
        assert!(
            rations.admit(ada, start + FETCH_TIME_WINDOW),
            "the first one is forgotten"
        );
        rations.finished(ada, took, start + FETCH_TIME_WINDOW);
        assert!(
            !rations.admit(ada, start + FETCH_TIME_WINDOW),
            "the second one isn't"
        );
    }

    #[test]
    fn people_with_nothing_in_the_window_are_forgotten() {
        let rations = Rations::default();
        let (ada, grace) = (Uuid::now_v7(), Uuid::now_v7());
        let start = Instant::now();
        assert!(rations.admit(ada, start));
        rations.finished(ada, Duration::from_secs(1), start);
        assert!(rations.admit(grace, start));

        assert!(!rations.admit(grace, start + FETCH_TIME_WINDOW));
        let remembered: Vec<Uuid> = lock(&rations.accounts).keys().copied().collect();
        assert_eq!(remembered, [grace], "Grace's fetch is still running");
    }

    #[tokio::test]
    async fn waiting_for_a_turn_that_never_comes_isnt_fetching() {
        use beacon_linkpreview::test_util::{Limits, TestSeam};
        // No turns: every fetch waits 50 ms for one, then gives up as busy, before it would
        // have touched the network or the database.
        let busy = Limits {
            max_concurrent: 0,
            total_timeout: Duration::from_millis(100),
            headers_timeout: Duration::from_millis(50),
            ..Limits::DEFAULT
        };
        let seam = TestSeam::allowing("127.0.0.1:9".parse().unwrap()).limits(busy);
        let fetcher = Fetcher::with_test_seam(fetch_config(&[]), seam).unwrap();
        let previews = LinkPreviews::on(fetcher).with_rations(
            FETCH_BUDGET,
            Duration::from_millis(10),
            FETCH_TIME_WINDOW,
        );
        let state = AppState::for_tests();
        let db = PgPool::connect_lazy("postgres://beacon@127.0.0.1:9/unused").unwrap();
        let ada = Uuid::now_v7();

        for n in 0..3 {
            let fetching = previews.fetch(&state, &db, "http://127.0.0.1:9/", ada);
            let fetched = outcome(fetching.expect("not rationed"), None).await;
            assert!(matches!(fetched, Some(Fetched::Busy)), "{n}: {fetched:?}");
        }
    }

    #[test]
    fn file_names_in_image_urls_are_decoded() {
        assert_eq!(percent_decode("team%20photo.jpg"), "team photo.jpg");
        assert_eq!(percent_decode("caf%C3%A9.png"), "café.png");
        assert_eq!(percent_decode("100%.png"), "100%.png");
        assert_eq!(percent_decode("bad%FF.png"), "bad%FF.png");
    }
}
