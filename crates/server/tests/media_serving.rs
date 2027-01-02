//! Serving media: `GET /media/{id}/{variant}`. Who may read an upload, the headers that keep
//! files from running as pages, caching with an ETag, downloads and Range requests.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use axum::http::{HeaderName, Method, StatusCode, header};
use common::accounts::{Call, TestApp};
use common::body_bytes;
use common::groups::code;
use common::media::{HTML, PDF, SVG, media_uri};
use serde_json::json;
use sqlx::PgPool;

fn header_of(response: &axum::http::Response<axum::body::Body>, name: HeaderName) -> &str {
    response
        .headers()
        .get(&name)
        .unwrap_or_else(|| panic!("no {name} header"))
        .to_str()
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_unattached_upload_is_for_its_uploader_only(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let upload = app.upload(&ada, "a.pdf", PDF).await;
    let uri = media_uri(&upload, "full");

    let by_ada = app.send(ada.get(&uri)).await;
    assert_eq!(by_ada.status(), StatusCode::OK);
    assert_eq!(body_bytes(by_ada).await, PDF);

    for someone_else in [&grace, &owner] {
        let response = app.send(someone_else.get(&uri)).await;
        assert_eq!(
            code(response).await,
            (StatusCode::NOT_FOUND, json!("not_found"))
        );
    }
    let anonymous = app.send(Call::get(&uri)).await;
    assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_are_served_as_sandboxed_downloads_cached_privately(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = app.upload(&ada, "Q3 report.pdf", PDF).await;

    let response = app
        .send(
            ada.get(&media_uri(&upload, "full"))
                .header(header::ACCEPT_ENCODING, "gzip, br"),
        )
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    for (name, value) in [
        (header::CONTENT_TYPE, "application/pdf"),
        (
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"Q3 report.pdf\"; filename*=UTF-8''Q3%20report.pdf",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        ),
        (
            HeaderName::from_static("cross-origin-resource-policy"),
            "same-origin",
        ),
        // Not attached yet: revalidated, as its URL stays the same once sent in a chat.
        (header::CACHE_CONTROL, "private, no-cache"),
        (header::ACCEPT_RANGES, "bytes"),
        (header::CONTENT_LENGTH, &PDF.len().to_string()),
    ] {
        assert_eq!(header_of(&response, name.clone()), value, "{name}");
    }
    assert_eq!(
        response.headers().get(header::CONTENT_ENCODING),
        None,
        "served as stored, never compressed"
    );
    let etag = header_of(&response, header::ETAG);
    assert!(etag.starts_with('"') && etag.ends_with('"'), "{etag}");
    assert_eq!(body_bytes(response).await, PDF);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn svg_and_html_are_only_ever_downloads(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    for (name, bytes) in [("drawing.svg", SVG), ("page.html", HTML)] {
        let upload = app.upload(&ada, name, bytes).await;

        let response = app.send(ada.get(&media_uri(&upload, "full"))).await;

        assert_eq!(response.status(), StatusCode::OK, "{name}");
        let disposition = header_of(&response, header::CONTENT_DISPOSITION);
        assert!(
            disposition.starts_with("attachment;"),
            "{name}: {disposition}"
        );
        assert_eq!(
            header_of(&response, header::CONTENT_SECURITY_POLICY),
            "default-src 'none'; sandbox"
        );
        assert_eq!(
            header_of(&response, header::X_CONTENT_TYPE_OPTIONS),
            "nosniff"
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn names_beyond_ascii_are_given_as_filename_star(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = app.upload(&ada, "Résumé – 100% ready.pdf", PDF).await;

    let response = app.send(ada.get(&media_uri(&upload, "full"))).await;

    assert_eq!(
        header_of(&response, header::CONTENT_DISPOSITION),
        "attachment; filename=\"R_sum_ _ 100_ ready.pdf\"; \
         filename*=UTF-8''R%C3%A9sum%C3%A9%20%E2%80%93%20100%25%20ready.pdf"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_have_only_a_full_variant(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = app.upload(&ada, "a.pdf", PDF).await;
    let id = upload["id"].as_str().unwrap();

    for uri in [
        media_uri(&upload, "large"),
        media_uri(&upload, "thumb"),
        media_uri(&upload, "original"),
        "/api/v1/media/not-an-id/full".to_owned(),
        format!("/api/v1/media/{}/full", uuid::Uuid::now_v7()),
        format!("/api/v1/media/{id}"),
    ] {
        let response = app.send(ada.get(&uri)).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn range_requests_get_the_bytes_they_ask_for(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = app.upload(&ada, "a.pdf", PDF).await;
    let uri = media_uri(&upload, "full");
    let len = PDF.len();
    let range = |value: &str| ada.get(&uri).header(header::RANGE, value);

    for (asked, start, end) in [
        ("bytes=0-3", 0, 3),
        ("bytes=5-", 5, len - 1),
        ("bytes=-6", len - 6, len - 1),
        ("bytes=10-100000", 10, len - 1),
    ] {
        let response = app.send(range(asked)).await;

        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT, "{asked}");
        assert_eq!(
            header_of(&response, header::CONTENT_RANGE),
            format!("bytes {start}-{end}/{len}"),
            "{asked}"
        );
        assert_eq!(
            header_of(&response, header::CONTENT_LENGTH),
            (end - start + 1).to_string()
        );
        assert_eq!(
            header_of(&response, header::CACHE_CONTROL),
            "private, no-cache"
        );
        assert_eq!(body_bytes(response).await, PDF[start..=end], "{asked}");
    }

    let unsatisfiable = app.send(range(&format!("bytes={len}-"))).await;
    assert_eq!(unsatisfiable.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(
        header_of(&unsatisfiable, header::CONTENT_RANGE),
        format!("bytes */{len}")
    );

    for ignored in ["bytes=0-1,4-5", "lines=1-2", "bytes=x-y", "bytes=5-2"] {
        let response = app.send(range(ignored)).await;
        assert_eq!(response.status(), StatusCode::OK, "{ignored}");
        assert_eq!(body_bytes(response).await, PDF, "{ignored}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn etags_revalidate_and_guard_ranges(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let upload = app.upload(&ada, "a.pdf", PDF).await;
    let uri = media_uri(&upload, "full");
    let first = app.send(ada.get(&uri)).await;
    let etag = header_of(&first, header::ETAG).to_owned();

    let revalidated = app
        .send(ada.get(&uri).header(header::IF_NONE_MATCH, &etag))
        .await;
    assert_eq!(revalidated.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(header_of(&revalidated, header::ETAG), etag);
    assert!(body_bytes(revalidated).await.is_empty());

    let other = app
        .send(
            ada.get(&uri)
                .header(header::IF_NONE_MATCH, "\"something-else\""),
        )
        .await;
    assert_eq!(other.status(), StatusCode::OK);

    // Knowing the ETag doesn't let anyone else in.
    let outsider = app
        .send(grace.get(&uri).header(header::IF_NONE_MATCH, &etag))
        .await;
    assert_eq!(outsider.status(), StatusCode::NOT_FOUND);

    let same = app
        .send(
            ada.get(&uri)
                .header(header::RANGE, "bytes=0-3")
                .header(header::IF_RANGE, &etag),
        )
        .await;
    assert_eq!(same.status(), StatusCode::PARTIAL_CONTENT);
    let changed = app
        .send(
            ada.get(&uri)
                .header(header::RANGE, "bytes=0-3")
                .header(header::IF_RANGE, "\"older\""),
        )
        .await;
    assert_eq!(changed.status(), StatusCode::OK);
    assert_eq!(body_bytes(changed).await, PDF);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn head_requests_answer_headers_only(db: PgPool) {
    let app = TestApp::new(db);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let upload = app.upload(&ada, "a.pdf", PDF).await;

    let response = app
        .send(Call::new(Method::HEAD, &media_uri(&upload, "full")).bearer(&ada.token))
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        header_of(&response, header::CONTENT_LENGTH),
        PDF.len().to_string()
    );
    assert!(body_bytes(response).await.is_empty());
}
