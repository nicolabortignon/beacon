//! The web app: files from `BEACON_WEB_DIR` with a single-page-app fallback to `index.html`.

mod common;

use std::path::Path;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use beacon_server::{AppState, app};
use common::{body_bytes, body_text, get, send};
use tempfile::TempDir;

const INDEX_HTML: &str = "<!doctype html><title>Beacon</title>";
const APP_JS: &str = "console.log('Beacon');";
const FONT: &[u8] = b"wOF2 font bytes";

/// A built web app: `index.html`, one hashed asset and one font.
fn built_web_app() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), INDEX_HTML).unwrap();
    std::fs::create_dir(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("assets/x.js"), APP_JS).unwrap();
    std::fs::create_dir(dir.path().join("fonts")).unwrap();
    std::fs::write(dir.path().join("fonts/GeistMono-Variable.woff2"), FONT).unwrap();
    dir
}

fn serving(web_dir: &Path) -> Router {
    app(AppState::new("test", web_dir))
}

fn header(response: &axum::response::Response, name: header::HeaderName) -> Option<&str> {
    response
        .headers()
        .get(name)
        .map(|value| value.to_str().unwrap())
}

#[tokio::test]
async fn root_serves_index_html() {
    let web_app = built_web_app();

    let response = get(serving(web_app.path()), "/").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        header(&response, header::CONTENT_TYPE)
            .unwrap()
            .starts_with("text/html")
    );
    assert_eq!(header(&response, header::CACHE_CONTROL), Some("no-cache"));
    assert_eq!(body_text(response).await, INDEX_HTML);
}

#[tokio::test]
async fn app_routes_fall_back_to_index_html() {
    let web_app = built_web_app();

    for uri in ["/groups/123", "/people", "/sign-in?next=%2Fgroups"] {
        let response = get(serving(web_app.path()), uri).await;

        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        assert_eq!(
            header(&response, header::CACHE_CONTROL),
            Some("no-cache"),
            "{uri}"
        );
        assert_eq!(body_text(response).await, INDEX_HTML, "{uri}");
    }
}

#[tokio::test]
async fn assets_are_cached_forever() {
    let web_app = built_web_app();

    let response = get(serving(web_app.path()), "/assets/x.js").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        header(&response, header::CONTENT_TYPE)
            .unwrap()
            .contains("javascript")
    );
    assert_eq!(
        header(&response, header::CACHE_CONTROL),
        Some("public, max-age=31536000, immutable")
    );
    assert_eq!(body_text(response).await, APP_JS);
}

#[tokio::test]
async fn missing_assets_are_not_found_and_not_cached() {
    let web_app = built_web_app();

    let response = get(serving(web_app.path()), "/assets/gone.js").await;

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(header(&response, header::CACHE_CONTROL), None);
}

#[tokio::test]
async fn fonts_are_served_and_missing_fonts_are_not_found() {
    let web_app = built_web_app();

    let font = get(serving(web_app.path()), "/fonts/GeistMono-Variable.woff2").await;
    let missing = get(serving(web_app.path()), "/fonts/Switzer-Variable.woff2").await;

    assert_eq!(font.status(), StatusCode::OK);
    assert_eq!(header(&font, header::CONTENT_TYPE), Some("font/woff2"));
    assert_eq!(
        header(&font, header::CACHE_CONTROL),
        Some("public, max-age=86400")
    );
    assert_eq!(body_bytes(font).await, FONT);
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn api_paths_never_fall_back_to_the_web_app() {
    let web_app = built_web_app();

    let response = get(serving(web_app.path()), "/api/nope").await;

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        header(&response, header::CONTENT_TYPE),
        Some("application/problem+json")
    );
}

#[tokio::test]
async fn only_get_and_head_reach_the_web_app() {
    let web_app = built_web_app();
    let request = Request::post("/groups/123").body(Body::empty()).unwrap();

    let response = send(serving(web_app.path()), request).await;

    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn missing_web_app_is_unavailable_with_an_explanation() {
    let empty = tempfile::tempdir().unwrap();
    let missing = empty.path().join("dist");

    for uri in ["/", "/groups/123", "/assets/x.js"] {
        let response = get(serving(&missing), uri).await;

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE, "{uri}");
        assert!(
            header(&response, header::CONTENT_TYPE)
                .unwrap()
                .starts_with("text/plain"),
            "{uri}"
        );
        let body = body_text(response).await;
        assert!(body.contains("BEACON_WEB_DIR"), "{uri}: {body}");
        assert!(
            body.contains(&missing.display().to_string()),
            "{uri}: {body}"
        );
    }
}

#[tokio::test]
async fn protocol_relative_paths_are_never_redirected() {
    let web_app = built_web_app();
    std::fs::create_dir(web_app.path().join("assets/images")).unwrap();

    // A `Location: //assets/` would send browsers to a host called "assets".
    for uri in ["//assets", "//fonts", "/assets//images", "/assets/images"] {
        let response = get(serving(web_app.path()), uri).await;

        assert!(
            !response.status().is_redirection(),
            "{uri}: {}",
            response.status()
        );
        assert_eq!(header(&response, header::LOCATION), None, "{uri}");
    }
}

#[tokio::test]
async fn paths_cannot_escape_the_web_directory() {
    let root = tempfile::tempdir().unwrap();
    let web_dir = root.path().join("web");
    std::fs::create_dir_all(web_dir.join("assets")).unwrap();
    std::fs::create_dir_all(web_dir.join("fonts")).unwrap();
    std::fs::write(web_dir.join("index.html"), INDEX_HTML).unwrap();
    std::fs::write(root.path().join("secret.txt"), "TOP SECRET").unwrap();

    for uri in [
        "/assets/..%2f..%2fsecret.txt",
        "/assets/../../secret.txt",
        "/fonts/..%2f..%2fsecret.txt",
        "/..%2fsecret.txt",
        "/../secret.txt",
        "/%2e%2e/secret.txt",
    ] {
        let response = get(serving(&web_dir), uri).await;
        let status = response.status();

        assert!(
            !body_text(response).await.contains("TOP SECRET"),
            "{uri} leaked ({status})"
        );
    }
    let escaped = get(serving(&web_dir), "/assets/..%2f..%2fsecret.txt").await;
    assert_eq!(escaped.status(), StatusCode::NOT_FOUND);
}
