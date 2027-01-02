//! Security headers: the ones every response carries, the content security policy for the web
//! app and for the API, and HSTS when Beacon is reached over HTTPS.

mod common;

use std::net::SocketAddr;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, Response};
use beacon_server::{AppState, app};
use common::send;
use tempfile::TempDir;

/// What the web app's pages may load: only Beacon's own files (inline styles for React Spectrum).
const WEB_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
     img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; \
     base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
/// API responses are data: opened as a page, they may load nothing at all.
const API_CSP: &str = "default-src 'none'; frame-ancestors 'none'";

const EVERYWHERE: [(&str, &str); 3] = [
    (
        "permissions-policy",
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), \
         midi=(), bluetooth=(), display-capture=()",
    ),
    ("cross-origin-opener-policy", "same-origin"),
    ("cross-origin-resource-policy", "same-origin"),
];

const HSTS: &str = "strict-transport-security";

fn built_web_app() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<!doctype html>").unwrap();
    dir
}

fn header<'a>(response: &'a Response<Body>, name: &str) -> Option<&'a str> {
    response
        .headers()
        .get(name)
        .map(|value| value.to_str().unwrap())
}

/// A GET from `peer`, optionally saying (as a reverse proxy would) that the client used HTTPS.
fn get_from(uri: &str, peer: &str, forwarded_https: bool) -> Request<Body> {
    let mut request = Request::get(uri);
    if forwarded_https {
        request = request.header("x-forwarded-proto", "https");
    }
    request
        .extension(ConnectInfo(SocketAddr::new(peer.parse().unwrap(), 40_000)))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn every_response_carries_the_cross_origin_and_permissions_headers() {
    let web_app = built_web_app();
    let with_web_app = || app(AppState::new("test", web_app.path()));
    let cases = [
        (with_web_app(), "/api/health"),
        (with_web_app(), "/api/v1/auth/session"), // 401 without a session
        (with_web_app(), "/api/nope"),
        (with_web_app(), "/api/"),
        (with_web_app(), "/"),
        (with_web_app(), "/groups/123"),
        (with_web_app(), "/assets/gone.js"),
        (app(AppState::for_tests()), "/"), // 503: no web app
    ];

    for (app, uri) in cases {
        let response = send(app, get_from(uri, "192.0.2.7", false)).await;

        for (name, value) in EVERYWHERE {
            assert_eq!(
                header(&response, name),
                Some(value),
                "{uri} ({}): {name}",
                response.status()
            );
        }
    }
}

#[tokio::test]
async fn the_web_app_and_the_api_have_their_own_content_security_policies() {
    let web_app = built_web_app();
    let with_web_app = || app(AppState::new("test", web_app.path()));

    for uri in ["/", "/groups/123", "/assets/gone.js"] {
        let response = send(with_web_app(), get_from(uri, "192.0.2.7", false)).await;
        assert_eq!(
            header(&response, "content-security-policy"),
            Some(WEB_CSP),
            "{uri}"
        );
    }
    for uri in [
        "/api/health",
        "/api/v1/auth/session",
        "/api/v1/openapi.json",
        "/api/nope",
        "/api/",
        "/api",
    ] {
        let response = send(with_web_app(), get_from(uri, "192.0.2.7", false)).await;
        assert_eq!(
            header(&response, "content-security-policy"),
            Some(API_CSP),
            "{uri} ({})",
            response.status()
        );
    }
}

/// Invite and password reset links carry their token in the path. Under the global policy every
/// request their page makes (its scripts and fonts, `/api/v1/auth/session`, the preview) would
/// send that address as `Referer`, which reverse proxies' usual log formats record, so those
/// pages send no referrer at all. Everything else keeps the global policy.
#[tokio::test]
async fn invite_and_reset_pages_send_no_referrer() {
    let web_app = built_web_app();
    let with_web_app = || app(AppState::new("test", web_app.path()));

    for uri in [
        "/invite/9f8e7d6c",
        "/reset/4b3a2918",
        // The web app's routes ignore case.
        "/Reset/4b3a2918",
        "/INVITE/9f8e7d6c?from=email",
    ] {
        let response = send(with_web_app(), get_from(uri, "192.0.2.7", false)).await;
        assert_eq!(response.status(), 200, "{uri}");
        assert_eq!(
            header(&response, "referrer-policy"),
            Some("no-referrer"),
            "{uri}"
        );
    }
    for uri in [
        "/",
        "/groups/123",
        "/invite",
        "/invites/9f8e7d6c",
        "/resets/4b3a2918",
        "/admin/reset/4b3a2918",
        "/assets/gone.js",
        "/api/v1/invites/9f8e7d6c/preview",
        "/api/v1/password-resets/4b3a2918/preview",
    ] {
        let response = send(with_web_app(), get_from(uri, "192.0.2.7", false)).await;
        assert_eq!(
            header(&response, "referrer-policy"),
            Some("strict-origin-when-cross-origin"),
            "{uri}"
        );
    }
    let no_web_app = send(
        app(AppState::for_tests()),
        get_from("/reset/4b3a2918", "192.0.2.7", false),
    )
    .await;
    assert_eq!(no_web_app.status(), 503);
    assert_eq!(header(&no_web_app, "referrer-policy"), Some("no-referrer"));
}

/// HSTS binds every port of the host name for as long as it says, so Beacon sends it only when
/// it's been asked to (`BEACON_HSTS_MAX_AGE`), and only on requests it takes to be HTTPS.
#[tokio::test]
async fn hsts_is_sent_only_when_asked_for_and_reached_over_https() {
    let with = |max_age: Option<u32>, state: AppState| app(state.with_hsts_max_age(max_age));
    let public_https = || {
        AppState::for_tests().with_public_url(Some("https://beacon.example.com".parse().unwrap()))
    };
    let public_http =
        || AppState::for_tests().with_public_url(Some("http://nas.local:8100".parse().unwrap()));
    let behind_proxy =
        || AppState::for_tests().with_trusted_proxies("172.18.0.0/16".parse().unwrap());

    let configured = send(
        with(Some(300), public_https()),
        get_from("/api/health", "192.0.2.7", false),
    )
    .await;
    let proxied = send(
        with(Some(31_536_000), behind_proxy()),
        get_from("/", "172.18.0.2", true),
    )
    .await;
    let forgetting = send(
        with(Some(0), public_https()),
        get_from("/", "192.0.2.7", false),
    )
    .await;
    assert_eq!(header(&configured, HSTS), Some("max-age=300"));
    assert_eq!(header(&proxied, HSTS), Some("max-age=31536000"));
    assert_eq!(
        header(&forgetting, HSTS),
        Some("max-age=0"),
        "0 tells browsers to forget it"
    );

    let refused = [
        (
            "HTTPS, but not asked for",
            send(
                with(None, public_https()),
                get_from("/", "192.0.2.7", false),
            )
            .await,
        ),
        (
            "a proxy's HTTPS, but not asked for",
            send(
                with(None, behind_proxy()),
                get_from("/", "172.18.0.2", true),
            )
            .await,
        ),
        (
            "plain HTTP",
            send(
                with(Some(300), AppState::for_tests()),
                get_from("/api/health", "192.0.2.7", false),
            )
            .await,
        ),
        (
            "an http public URL",
            send(
                with(Some(300), public_http()),
                get_from("/", "192.0.2.7", false),
            )
            .await,
        ),
        (
            "an untrusted peer's claim",
            send(
                with(Some(300), AppState::for_tests()),
                get_from("/api/health", "192.0.2.7", true),
            )
            .await,
        ),
        (
            "a proxy that says plain HTTP",
            send(
                with(Some(300), behind_proxy()),
                get_from("/", "172.18.0.2", false),
            )
            .await,
        ),
    ];
    for (case, response) in refused {
        assert_eq!(header(&response, HSTS), None, "{case}");
    }
}
