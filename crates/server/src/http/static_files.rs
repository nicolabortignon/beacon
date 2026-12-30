//! The web app: files from `BEACON_WEB_DIR`, falling back to `index.html` for app routes.

use std::path::{Path, PathBuf};

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::{MakeHeaderValue, SetResponseHeader};

use crate::AppState;

/// Hashed build output never changes, so browsers may keep it for a year.
const CACHE_FOREVER: &str = "public, max-age=31536000, immutable";
/// Fonts keep their file names across releases, so they're cached for a day.
const CACHE_ONE_DAY: &str = "public, max-age=86400";
/// `index.html` and other unhashed files are revalidated, so new releases show up at once.
const REVALIDATE: &str = "no-cache";

/// `/assets/*` and `/fonts/*` from the web directory; any other path gets `index.html`, and the
/// web app's router takes it from there.
pub(crate) fn routes(web_dir: &Path) -> Router<AppState> {
    let assets = files_in(web_dir.join("assets"));
    let fonts = files_in(web_dir.join("fonts"));
    let app = files_in(web_dir.to_owned()).fallback(ServeFile::new(web_dir.join("index.html")));

    Router::new()
        .nest_service("/assets", cache_on_success(assets, CACHE_FOREVER))
        .nest_service("/fonts", cache_on_success(fonts, CACHE_ONE_DAY))
        .fallback_service(cache_on_success(app, REVALIDATE))
        .layer(middleware::from_fn_with_state(
            web_dir.to_owned(),
            require_web_app,
        ))
}

/// Files under `dir`, without directory redirects: for a path such as `//assets` the redirect
/// would be `Location: //assets/`, which browsers read as another host (an open redirect).
fn files_in(dir: PathBuf) -> ServeDir {
    ServeDir::new(dir).redirect_to_trailing_slash(false)
}

/// Answers 503 with an explanation while the web app isn't built or `BEACON_WEB_DIR` is wrong.
async fn require_web_app(State(web_dir): State<PathBuf>, request: Request, next: Next) -> Response {
    let index = web_dir.join("index.html");
    if tokio::fs::metadata(&index)
        .await
        .is_ok_and(|metadata| metadata.is_file())
    {
        return next.run(request).await;
    }
    let explanation = format!(
        "Beacon's web app isn't available: {} wasn't found.\n\
         Build it with `npm run build:web`, or set BEACON_WEB_DIR to a built web app.\n",
        index.display()
    );
    (StatusCode::SERVICE_UNAVAILABLE, explanation).into_response()
}

fn cache_on_success<S>(
    service: S,
    cache_control: &'static str,
) -> SetResponseHeader<S, CacheOnSuccess> {
    SetResponseHeader::overriding(
        service,
        header::CACHE_CONTROL,
        CacheOnSuccess(HeaderValue::from_static(cache_control)),
    )
}

/// A `Cache-Control` value for successful and `304 Not Modified` responses only, so errors
/// such as a missing asset are never cached.
#[derive(Clone)]
struct CacheOnSuccess(HeaderValue);

impl<B> MakeHeaderValue<axum::http::Response<B>> for CacheOnSuccess {
    fn make_header_value(&mut self, response: &axum::http::Response<B>) -> Option<HeaderValue> {
        let status = response.status();
        (status.is_success() || status == StatusCode::NOT_MODIFIED).then(|| self.0.clone())
    }
}
