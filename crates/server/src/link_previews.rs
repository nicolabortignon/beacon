//! Link previews: the server fetches what a linked page says, with `beacon-linkpreview`, and
//! keeps it in a cache keyed by canonical URL. Clients never contact the linked site; the
//! preview image goes through the media pipeline and is served by Beacon.
//!
//! - `POST /link-previews` answers from the cache, or fetches there and then within 6 seconds.
//! - Posts keep the canonical URL of their first link ([`preview_url`]); when the cache has
//!   nothing fresh for it, a `link_preview.fetch` job fetches it. Posts read the cache when
//!   they're loaded ([`for_posts`]).
//! - Successful results are fresh for 7 days and failures for an hour. An expired result is
//!   fetched again the next time it's asked for or posted; until then posts keep showing it, and
//!   a success isn't replaced by a failure, only kept for another hour.
//! - `BEACON_LINK_PREVIEWS=off` stops all of it: nothing is fetched and no preview is shown.

use std::collections::HashMap;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use beacon_linkpreview::{FetchConfig, FetchedImage, Fetcher, PagePreview};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgExecutor, PgPool};
use utoipa::ToSchema;
use uuid::Uuid;

pub use beacon_linkpreview::canonicalise;

use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::config::IpNet;
use crate::http::{ApiError, ApiJson, Problem};
use crate::jobs::{self, LINK_PREVIEW_FETCH};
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

/// Whether link previews are on, and the fetcher when they are. Clones share the fetcher.
#[derive(Debug, Clone, Default)]
pub struct LinkPreviews {
    fetcher: Option<Fetcher>,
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

/// A link's preview, or `null`: previews are off, the address isn't allowed, or the site gave
/// nothing usable.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreviewResponse {
    #[schema(required = true)]
    pub preview: Option<LinkPreview>,
}

/// Preview a link
///
/// What a link's page says: its title, description, site name and image, from the cache or
/// fetched there and then (within 6 seconds). Composers call it, debounced, to show the preview
/// before posting, which also warms the cache for the post. `preview` is `null` when previews
/// are off, the address isn't allowed (private networks, other ports) or the site gave nothing
/// usable. 30 a minute per person.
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
    let none = || Json(LinkPreviewResponse { preview: None });
    if !state.link_previews().enabled() {
        return Ok(none());
    }
    state
        .rate_limiter()
        .check(&[(Limit::LinkPreview, rate_limit::user_key(auth.user.id))])?;
    let Some(url) = canonicalise(&request.url) else {
        return Ok(none());
    };
    let url = url.to_string();
    let cached = cached(&auth.db, std::slice::from_ref(&url)).await?;
    if let Some(entry) = cached.get(&url).filter(|entry| entry.fresh) {
        return Ok(Json(LinkPreviewResponse {
            preview: entry.preview(),
        }));
    }
    // Fetched by a task of its own, so a fetch that runs past the budget still fills the cache.
    let fetching = tokio::spawn(fetch_and_store(state.clone(), auth.db.clone(), url));
    let preview = match tokio::time::timeout(FETCH_BUDGET, fetching).await {
        Ok(Ok(Ok(preview))) => preview,
        Ok(Ok(Err(error))) => {
            tracing::warn!(error = format!("{error:#}"), "can't store a link preview");
            None
        }
        Ok(Err(error)) => {
            tracing::warn!(%error, "a link preview fetch stopped");
            None
        }
        Err(_) => None,
    };
    Ok(Json(LinkPreviewResponse { preview }))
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

/// Makes sure the cache will have `url`: when nothing fresh is there and previews are on, adds a
/// fetch job, in the caller's transaction. Returns whether it did; wake the worker once it's
/// committed.
pub(crate) async fn request_fetch(
    conn: &mut PgConnection,
    state: &AppState,
    url: &str,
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
    jobs::enqueue(
        &mut *conn,
        LINK_PREVIEW_FETCH,
        &json!({"url": url}),
        Some(url),
    )
    .await
}

/// Runs a `link_preview.fetch` job. A site that fails is a result like any other (cached for an
/// hour), so only the server's own failures make the job fail and retry.
pub(crate) async fn run_fetch_job(state: &AppState, payload: &Value) -> Result<(), String> {
    let Some(url) = payload["url"].as_str().and_then(canonicalise) else {
        return Err(format!("not a link that can have a preview: {payload}"));
    };
    if !state.link_previews().enabled() {
        return Ok(());
    }
    let db = state
        .db()
        .cloned()
        .ok_or_else(|| "no database".to_owned())?;
    let url = url.to_string();
    let cached = cached(&db, std::slice::from_ref(&url))
        .await
        .map_err(|error| error.to_string())?;
    if cached.get(&url).is_some_and(|entry| entry.fresh) {
        return Ok(());
    }
    fetch_and_store(state.clone(), db, url)
        .await
        .map(drop)
        .map_err(|error| format!("{error:#}"))
}

/// Fetches `url` (canonical) and stores the result in the cache, returning the preview the cache
/// now holds for it.
async fn fetch_and_store(
    state: AppState,
    db: PgPool,
    url: String,
) -> anyhow::Result<Option<LinkPreview>> {
    let Some(fetcher) = state.link_previews().fetcher.clone() else {
        return Ok(None);
    };
    let parsed = url::Url::parse(&url)?;
    match fetcher.preview(&parsed).await {
        Ok(page) => store_success(&state, &db, &url, page).await?,
        Err(error) => {
            tracing::info!(%error, "no link preview");
            store_failure(&db, &url).await?;
        }
    }
    Ok(cached(&db, std::slice::from_ref(&url))
        .await?
        .get(&url)
        .and_then(CachedPreview::preview))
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
    fn file_names_in_image_urls_are_decoded() {
        assert_eq!(percent_decode("team%20photo.jpg"), "team photo.jpg");
        assert_eq!(percent_decode("caf%C3%A9.png"), "café.png");
        assert_eq!(percent_decode("100%.png"), "100%.png");
        assert_eq!(percent_decode("bad%FF.png"), "bad%FF.png");
    }
}
