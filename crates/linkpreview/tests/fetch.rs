//! The fetcher against local servers, through the `test-util` seam, as the server's tests use it.
//! Nothing here touches the internet.

mod support;

use std::net::IpAddr;
use std::time::{Duration, Instant};

use beacon_linkpreview::test_util::{Limits, TestSeam};
use beacon_linkpreview::{ConfigError, FetchConfig, Fetcher, PreviewError};
use cpu_time::ThreadTime;
use support::{Reply, Server, gif, jpeg, png, webp};
use url::Url;

fn config() -> FetchConfig {
    FetchConfig {
        version: "0.0.4".into(),
        ..FetchConfig::default()
    }
}

fn fetcher(seam: TestSeam) -> Fetcher {
    Fetcher::with_test_seam(config(), seam).unwrap()
}

/// Production's rules, plus the test server.
fn fetcher_for(server: &Server) -> Fetcher {
    fetcher(TestSeam::allowing(server.addr))
}

/// Short time limits, so timeouts don't slow the tests down.
fn hasty(server: &Server, total: Duration) -> Fetcher {
    let limits = Limits {
        total_timeout: total,
        ..Limits::default()
    };
    fetcher(TestSeam::allowing(server.addr).limits(limits))
}

fn url(s: &str) -> Url {
    Url::parse(s).unwrap()
}

const MIB: usize = 1024 * 1024;

const PAGE: &str = r#"<!doctype html><html><head>
    <meta charset="utf-8">
    <title>Fallback title</title>
    <meta property="og:title" content="Beacon &amp; friends">
    <meta property="og:description" content="A page with everything.">
    <meta property="og:site_name" content="Example">
    <meta property="og:image" content="/images/card.png">
    </head><body><p>Body</p></body></html>"#;

#[tokio::test]
async fn reads_a_page_and_its_image() {
    let server = Server::start(|request| match request.path.as_str() {
        "/page" => Reply::html(PAGE),
        "/images/card.png" => Reply::ok("image/png", png(2_000)),
        _ => Reply::status(404),
    })
    .await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/page"))
        .await
        .unwrap();

    assert_eq!(preview.final_url, server.url("/page"));
    assert_eq!(preview.title.as_deref(), Some("Beacon & friends"));
    assert_eq!(
        preview.description.as_deref(),
        Some("A page with everything.")
    );
    assert_eq!(preview.site_name.as_deref(), Some("Example"));
    let image = preview.image.unwrap();
    assert_eq!(image.url, server.url("/images/card.png"));
    assert_eq!(image.bytes, png(2_000));
}

#[tokio::test]
async fn sends_nothing_that_identifies_anyone() {
    let server = Server::start(|request| match request.path.as_str() {
        "/page" => Reply::html(PAGE),
        _ => Reply::ok("image/png", png(100)),
    })
    .await;

    fetcher_for(&server)
        .preview(&server.url("/page"))
        .await
        .unwrap();

    let requests = server.requests();
    assert_eq!(requests.len(), 2);
    for request in requests {
        assert_eq!(
            request.header("user-agent"),
            Some("Mozilla/5.0 (compatible; BeaconLinkPreview/0.0.4)")
        );
        assert!(request.header("accept").is_some());
        for header in [
            "cookie",
            "referer",
            "authorization",
            "accept-language",
            "forwarded",
            "x-forwarded-for",
            "via",
            "from",
        ] {
            assert_eq!(
                request.header(header),
                None,
                "{header} sent to {}",
                request.path
            );
        }
    }
}

#[tokio::test]
async fn asks_for_no_compressed_bodies() {
    let server = Server::start(|request| match request.path.as_str() {
        "/page" => Reply::html(PAGE),
        _ => Reply::ok("image/png", png(100)),
    })
    .await;

    fetcher_for(&server)
        .preview(&server.url("/page"))
        .await
        .unwrap();

    let requests = server.requests();
    assert_eq!(requests.len(), 2);
    for request in requests {
        assert_eq!(request.header("accept-encoding"), None, "{}", request.path);
    }
}

#[tokio::test]
async fn versions_that_could_say_more_are_refused() {
    for version in [
        "",
        "0.0.4 (Acme Corp)",
        "0.0.4\r\nX-User: alice",
        &"1".repeat(33),
        "0.0.4;",
    ] {
        let error = Fetcher::new(FetchConfig {
            version: version.into(),
            ..config()
        })
        .unwrap_err();
        assert!(
            matches!(error, ConfigError::InvalidVersion),
            "{version:?}: {error:?}"
        );
    }
    assert!(
        Fetcher::new(FetchConfig {
            version: "0.0.4-rc.1+abc123".into(),
            ..config()
        })
        .is_ok()
    );
}

#[tokio::test]
async fn follows_redirects_and_resolves_images_against_the_final_url() {
    let server = Server::start(|request| match request.path.as_str() {
        "/start" => Reply::redirect("/articles/page"),
        "/articles/page" => Reply::html(r#"<meta property="og:title" content="Moved"><meta property="og:image" content="card.png">"#),
        "/articles/card.png" => Reply::ok("image/png", png(100)),
        _ => Reply::status(404),
    })
    .await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/start"))
        .await
        .unwrap();

    assert_eq!(preview.final_url, server.url("/articles/page"));
    assert_eq!(preview.title.as_deref(), Some("Moved"));
    assert_eq!(preview.image.unwrap().url, server.url("/articles/card.png"));
}

/// `/hop/N` redirects to `/hop/N+1` until `/hop/last`, which is a page.
async fn redirect_chain(last: usize) -> Server {
    Server::start(move |request| {
        let hop: usize = request.path.trim_start_matches("/hop/").parse().unwrap();
        if hop == last {
            Reply::html(r#"<meta property="og:title" content="Arrived">"#)
        } else {
            Reply::redirect(&format!("/hop/{}", hop + 1))
        }
    })
    .await
}

#[tokio::test]
async fn follows_five_redirects() {
    let server = redirect_chain(5).await;
    let preview = fetcher_for(&server)
        .preview(&server.url("/hop/0"))
        .await
        .unwrap();
    assert_eq!(preview.final_url, server.url("/hop/5"));
    assert_eq!(server.requests().len(), 6);
}

#[tokio::test]
async fn refuses_a_sixth_redirect() {
    let server = redirect_chain(6).await;
    let error = fetcher_for(&server)
        .preview(&server.url("/hop/0"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::TooManyRedirects), "{error:?}");
    assert_eq!(
        server.paths(),
        ["/hop/0", "/hop/1", "/hop/2", "/hop/3", "/hop/4", "/hop/5"]
    );
}

#[tokio::test]
async fn refuses_redirect_loops() {
    let server = Server::start(|request| match request.path.as_str() {
        "/a" => Reply::redirect("/b"),
        "/b" => Reply::redirect("/a#again"),
        _ => Reply::redirect("/self"),
    })
    .await;
    let fetcher = fetcher_for(&server);

    let error = fetcher.preview(&server.url("/a")).await.unwrap_err();
    assert!(matches!(error, PreviewError::RedirectLoop), "{error:?}");
    let error = fetcher.preview(&server.url("/self")).await.unwrap_err();
    assert!(matches!(error, PreviewError::RedirectLoop), "{error:?}");
    assert_eq!(server.paths(), ["/a", "/b", "/self"]);
}

#[tokio::test]
async fn refuses_redirects_to_private_addresses() {
    let server = Server::start(|request| {
        let port = request.local.port();
        let location = match request.path.as_str() {
            "/private" => "http://10.0.0.1/".to_owned(),
            "/metadata" => "http://169.254.169.254/latest/meta-data/".to_owned(),
            "/loopback-v6" => format!("http://[::1]:{port}/"),
            "/mapped" => format!("http://[::ffff:127.0.0.2]:{port}/"),
            "/decimal" => format!("http://2130706434:{port}/"),
            "/hex" => format!("http://0x7f.2:{port}/"),
            "/nat64" => "http://[64:ff9b::c0a8:101]/".to_owned(),
            "/named" => format!("http://intranet.test:{port}/"),
            _ => return Reply::html("<title>Not this</title>"),
        };
        Reply::redirect(&location)
    })
    .await;
    let seam =
        TestSeam::allowing(server.addr).host("intranet.test", &["10.1.2.3".parse().unwrap()]);
    let fetcher = fetcher(seam);

    for path in [
        "/private",
        "/metadata",
        "/loopback-v6",
        "/mapped",
        "/decimal",
        "/hex",
        "/nat64",
        "/named",
    ] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::AddressNotAllowed),
            "{path}: {error:?}"
        );
    }
}

#[tokio::test]
async fn refuses_redirects_to_other_ports() {
    let elsewhere = Server::start(|_| Reply::html("<title>Elsewhere</title>")).await;
    let other_port = elsewhere.addr.port();
    let server =
        Server::start(move |_| Reply::redirect(&format!("http://127.0.0.1:{other_port}/"))).await;

    let error = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap_err();

    assert!(
        matches!(error, PreviewError::PortNotAllowed(port) if port == other_port),
        "{error:?}"
    );
    assert!(elsewhere.requests().is_empty());
}

#[tokio::test]
async fn refuses_redirects_to_other_schemes_credentials_and_nonsense() {
    let server = Server::start(|request| {
        let port = request.local.port();
        match request.path.as_str() {
            "/ftp" => Reply::redirect("ftp://example.com/file"),
            "/file" => Reply::redirect("file:///etc/passwd"),
            "/javascript" => Reply::redirect("javascript:alert(1)"),
            "/credentials" => Reply::redirect(&format!("http://user:secret@127.0.0.1:{port}/")),
            "/nonsense" => Reply::redirect("http://[::1"),
            "/nowhere" => Reply::Full {
                status: 302,
                headers: Vec::new(),
                body: Vec::new(),
            },
            _ => Reply::html("<title>Not this</title>"),
        }
    })
    .await;
    let fetcher = fetcher_for(&server);

    for path in ["/ftp", "/file", "/javascript", "/credentials"] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::InvalidUrl),
            "{path}: {error:?}"
        );
    }
    let error = fetcher.preview(&server.url("/nonsense")).await.unwrap_err();
    assert!(matches!(error, PreviewError::BadRedirect), "{error:?}");
    let error = fetcher.preview(&server.url("/nowhere")).await.unwrap_err();
    assert!(matches!(error, PreviewError::Status(302)), "{error:?}");
    assert!(server.paths().iter().all(|path| path != "/"));
}

#[tokio::test]
async fn names_are_resolved_through_the_address_policy() {
    let server = Server::start(|_| Reply::html("<title>Reached</title>")).await;
    let port = server.addr.port();
    let private: IpAddr = "192.168.1.10".parse().unwrap();
    let seam = TestSeam::allowing(server.addr)
        .host("intranet.test", &[private])
        .host(
            "Mixed.TEST",
            &["10.0.0.1".parse().unwrap(), server.addr.ip()],
        );
    let fetcher = fetcher(seam);

    let error = fetcher
        .preview(&url(&format!("http://intranet.test:{port}/")))
        .await
        .unwrap_err();
    assert!(
        matches!(error, PreviewError::AddressNotAllowed),
        "{error:?}"
    );

    // The private address is dropped (the resolver's unit tests check exactly which are kept),
    // and the connection goes to the one that's allowed.
    let preview = fetcher
        .preview(&url(&format!("http://mixed.test:{port}/")))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Reached"));

    let error = fetcher
        .preview(&url(&format!("http://unknown.test:{port}/")))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::Unresolved), "{error:?}");
}

#[tokio::test]
async fn production_refuses_private_ip_literals_however_spelt() {
    let fetcher = Fetcher::new(config()).unwrap();
    for spelling in [
        "http://127.0.0.1/",
        "http://2130706433/",
        "http://0x7f.1/",
        "http://017700000001/",
        "http://127.1/",
        "http://0/",
        "http://192.168.0.1./",
        "https://10.0.0.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/",
        "http://[::]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:7f00:1]/",
        "http://[::127.0.0.1]/",
        "http://[64:ff9b::a00:1]/",
        "http://[64:ff9b:1::a00:1]/",
        "http://[2002:7f00:1::]/",
        "http://[fe80::1]/",
        "http://[fd00::1]/",
    ] {
        let error = fetcher.preview(&url(spelling)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::AddressNotAllowed),
            "{spelling}: {error:?}"
        );
    }
}

#[tokio::test]
async fn the_deny_list_narrows_even_the_test_seam() {
    let server = Server::start(|_| Reply::html("<title>Reached</title>")).await;
    let config = FetchConfig {
        deny: vec![(server.addr.ip(), 32)],
        ..config()
    };
    let fetcher = Fetcher::with_test_seam(config, TestSeam::allowing(server.addr)).unwrap();

    let error = fetcher.preview(&server.url("/")).await.unwrap_err();

    assert!(
        matches!(error, PreviewError::AddressNotAllowed),
        "{error:?}"
    );
    assert!(server.requests().is_empty());
}

#[tokio::test]
async fn deny_lists_hold_only_networks() {
    for (net, len) in [("1.2.3.4", 33), ("2001:db8::", 129)] {
        let config = FetchConfig {
            deny: vec![(net.parse().unwrap(), len)],
            ..config()
        };
        let error = Fetcher::new(config).unwrap_err();
        assert!(
            matches!(error, ConfigError::InvalidDeny(..)),
            "{net}/{len}: {error:?}"
        );
    }
    let config = FetchConfig {
        deny: vec![
            ("1.2.3.4".parse().unwrap(), 32),
            ("2001:db8::".parse().unwrap(), 128),
        ],
        ..config()
    };
    assert!(Fetcher::new(config).is_ok());
}

#[tokio::test]
async fn production_checks_what_names_resolve_to() {
    let fetcher = Fetcher::new(config()).unwrap();
    let error = fetcher
        .preview(&url("http://localhost/"))
        .await
        .unwrap_err();
    assert!(
        matches!(error, PreviewError::AddressNotAllowed),
        "{error:?}"
    );
}

#[tokio::test]
async fn production_uses_ports_80_and_443_only() {
    let fetcher = Fetcher::new(config()).unwrap();
    for (link, port) in [
        ("http://example.com:8080/", 8080),
        ("https://example.com:8443/", 8443),
        ("http://example.com:22/", 22),
    ] {
        let error = fetcher.preview(&url(link)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::PortNotAllowed(refused) if refused == port),
            "{link}: {error:?}"
        );
    }
}

#[tokio::test]
async fn production_refuses_urls_that_cant_have_a_preview() {
    let fetcher = Fetcher::new(config()).unwrap();
    for link in [
        "ftp://example.com/",
        "http://user:secret@example.com/",
        "file:///etc/passwd",
    ] {
        let error = fetcher.preview(&url(link)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::InvalidUrl),
            "{link}: {error:?}"
        );
    }
}

#[tokio::test]
async fn times_out_on_a_silent_server() {
    let server = Server::start(|_| Reply::Hang).await;
    let started = Instant::now();
    let error = hasty(&server, Duration::from_millis(300))
        .preview(&server.url("/"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::Timeout), "{error:?}");
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[tokio::test]
async fn times_out_on_a_trickling_page() {
    let server = Server::start(|_| Reply::Stall {
        content_type: "text/html".into(),
        prefix: b"<html><head><title>Slow".to_vec(),
    })
    .await;
    let error = hasty(&server, Duration::from_millis(300))
        .preview(&server.url("/"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::Timeout), "{error:?}");
}

#[tokio::test]
async fn stops_reading_after_the_head() {
    let head = br#"<html><head><meta property="og:title" content="Quick"></head><body>"#.to_vec();
    let server = Server::start(move |_| Reply::Stall {
        content_type: "text/html".into(),
        prefix: head.clone(),
    })
    .await;

    let started = Instant::now();
    let preview = hasty(&server, Duration::from_secs(10))
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.title.as_deref(), Some("Quick"));
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "waited for the rest of the body"
    );
}

#[tokio::test]
async fn cuts_off_an_endless_page() {
    let server = Server::start(|_| Reply::Endless {
        content_type: "text/html".into(),
        prefix: br#"<html><head><meta property="og:title" content="Forever">"#.to_vec(),
    })
    .await;

    let preview = hasty(&server, Duration::from_secs(20))
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.title.as_deref(), Some("Forever"));
    // Once the server has seen the connection close, it has sent the 1 MiB read plus whatever the
    // sockets buffered: about 2 MiB on macOS.
    tokio::time::sleep(Duration::from_millis(200)).await;
    let sent = server
        .endless_bytes
        .load(std::sync::atomic::Ordering::Relaxed);
    assert!(sent < 8 * MIB, "the server sent {sent} bytes");
}

#[tokio::test]
async fn only_html_and_images_have_previews() {
    let server = Server::start(|request| match request.path.as_str() {
        "/report.pdf" => Reply::ok("application/pdf", b"%PDF-1.7".to_vec()),
        "/notes.txt" => Reply::ok("text/plain; charset=utf-8", "<title>Not HTML</title>"),
        "/data" => Reply::ok("application/json", r#"{"title": "JSON"}"#),
        _ => Reply::ok("video/mp4", Vec::new()),
    })
    .await;
    let fetcher = fetcher_for(&server);

    for (path, media_type) in [
        ("/report.pdf", "application/pdf"),
        ("/notes.txt", "text/plain"),
        ("/data", "application/json"),
        ("/clip.mp4", "video/mp4"),
    ] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(&error, PreviewError::UnsupportedContentType(found) if found == media_type),
            "{path}: {error:?}"
        );
    }
}

#[tokio::test]
async fn reads_xhtml_too() {
    let server = Server::start(|_| Reply::ok("application/xhtml+xml", r#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>XHTML</title></head></html>"#)).await;
    let preview = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("XHTML"));
}

#[tokio::test]
async fn a_link_straight_to_an_image_previews_it() {
    let server = Server::start(|request| match request.path.as_str() {
        "/photos/cat%20photo.png" => Reply::ok("image/png", png(5_000)),
        "/download" => Reply::ok("application/octet-stream", jpeg(5_000)),
        "/untyped.gif" => Reply::untyped(gif(500)),
        "/latest" => Reply::redirect("/2026/12/sunset.webp"),
        "/2026/12/sunset.webp" => Reply::ok("image/webp", webp(500)),
        _ => Reply::status(404),
    })
    .await;
    let fetcher = fetcher_for(&server);

    let preview = fetcher
        .preview(&server.url("/photos/cat%20photo.png"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("cat photo.png"));
    assert_eq!((preview.description, preview.site_name), (None, None));
    let image = preview.image.unwrap();
    assert_eq!(image.url, server.url("/photos/cat%20photo.png"));
    assert_eq!(image.bytes, png(5_000));

    let preview = fetcher.preview(&server.url("/download")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("download"));
    assert_eq!(preview.image.unwrap().bytes, jpeg(5_000));

    let preview = fetcher.preview(&server.url("/untyped.gif")).await.unwrap();
    assert_eq!(preview.image.unwrap().bytes, gif(500));

    // The link's own file name, not the one it redirects to.
    let preview = fetcher.preview(&server.url("/latest")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("latest"));
    assert_eq!(preview.final_url, server.url("/2026/12/sunset.webp"));
    assert_eq!(
        preview.image.unwrap().url,
        server.url("/2026/12/sunset.webp")
    );
}

#[tokio::test]
async fn an_image_link_whose_bytes_arent_an_image_fails() {
    let server = Server::start(|request| match request.path.as_str() {
        "/fake.png" => Reply::ok("image/png", "<html><title>Gotcha</title></html>"),
        "/drawing.svg" => Reply::ok(
            "image/svg+xml",
            r#"<svg xmlns="http://www.w3.org/2000/svg"/>"#,
        ),
        _ => Reply::untyped(b"GIF".to_vec()),
    })
    .await;
    let fetcher = fetcher_for(&server);

    for path in ["/fake.png", "/drawing.svg", "/short"] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::NotAnImage),
            "{path}: {error:?}"
        );
    }
}

#[tokio::test]
async fn images_may_be_5_mib_and_no_more() {
    let server = Server::start(|request| match request.path.as_str() {
        "/exact.png" => Reply::ok("image/png", png(5 * MIB)),
        "/declared.png" => Reply::ok("image/png", png(5 * MIB + 1)),
        _ => Reply::Endless {
            content_type: "image/png".into(),
            prefix: png(16),
        },
    })
    .await;
    let fetcher = fetcher_for(&server);

    let preview = fetcher.preview(&server.url("/exact.png")).await.unwrap();
    assert_eq!(preview.image.unwrap().bytes.len(), 5 * MIB);

    for path in ["/declared.png", "/endless.png"] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::ImageTooLarge),
            "{path}: {error:?}"
        );
    }
}

#[tokio::test]
async fn a_page_keeps_its_text_when_its_image_fails() {
    let server = Server::start(|request| {
        let image = match request.path.as_str() {
            "/missing" => "/404.png",
            "/huge" => "/huge.png",
            "/html" => "/page.png",
            "/private" => "http://10.0.0.1/card.png",
            "/ftp" => "ftp://example.com/card.png",
            "/404.png" => return Reply::status(404),
            "/huge.png" => return Reply::ok("image/png", png(5 * MIB + 1)),
            "/page.png" => return Reply::html("<title>Not an image</title>"),
            _ => return Reply::status(500),
        };
        Reply::html(&format!(r#"<meta property="og:title" content="Still here"><meta property="og:image" content="{image}">"#))
    })
    .await;
    let fetcher = fetcher_for(&server);

    for path in ["/missing", "/huge", "/html", "/private", "/ftp"] {
        let preview = fetcher.preview(&server.url(path)).await.unwrap();
        assert_eq!(preview.title.as_deref(), Some("Still here"), "{path}");
        assert!(preview.image.is_none(), "{path}");
    }
}

#[tokio::test]
async fn an_unusable_image_url_gives_way_to_the_next() {
    let server = Server::start(|request| match request.path.as_str() {
        "/" => Reply::html(
            r#"<meta property="og:image" content="http://10.0.0.1/card.png">
            <meta property="og:image" content="data:image/png;base64,iVBORw0KGgo=">
            <meta name="twitter:image" content="/twitter.png">"#,
        ),
        "/twitter.png" => Reply::ok("image/png", png(100)),
        _ => Reply::status(404),
    })
    .await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.image.unwrap().url, server.url("/twitter.png"));
    assert_eq!(preview.title, None);
}

#[tokio::test]
async fn a_failed_image_gives_way_to_the_next_candidate() {
    let server = Server::start(|request| match request.path.as_str() {
        "/" => Reply::html(
            r#"<meta property="og:title" content="T">
            <meta property="og:image" content="/missing.png">
            <meta property="og:image:secure_url" content="/missing.png">
            <meta name="twitter:image" content="/page.png">
            <meta name="twitter:image:src" content="/card.png">"#,
        ),
        "/page.png" => Reply::html("<title>Not an image</title>"),
        "/card.png" => Reply::ok("image/png", png(100)),
        _ => Reply::status(404),
    })
    .await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.image.unwrap().url, server.url("/card.png"));
    assert_eq!(
        server.paths(),
        ["/", "/missing.png", "/page.png", "/card.png"]
    );
}

#[tokio::test]
async fn at_most_three_images_are_tried() {
    let server = Server::start(|request| match request.path.as_str() {
        "/" => Reply::html(
            r#"<meta property="og:title" content="T">
            <meta property="og:image" content="/1.png"><meta property="og:image" content="/2.png">
            <meta property="og:image" content="/3.png"><meta property="og:image" content="/4.png">"#,
        ),
        "/4.png" => Reply::ok("image/png", png(100)),
        _ => Reply::status(404),
    })
    .await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert!(preview.image.is_none());
    assert_eq!(server.paths(), ["/", "/1.png", "/2.png", "/3.png"]);
}

#[tokio::test]
async fn a_preview_makes_at_most_ten_requests() {
    // The page, then images that each redirect five times and end in a 404.
    let server = Server::start(|request| {
        if request.path == "/" {
            return Reply::html(
                r#"<meta property="og:title" content="T">
                <meta property="og:image" content="/a/0"><meta property="og:image" content="/b/0">
                <meta property="og:image" content="/c/0">"#,
            );
        }
        let (series, hop) = request.path[1..].split_once('/').unwrap();
        let hop: usize = hop.parse().unwrap();
        if hop < 5 {
            Reply::redirect(&format!("/{series}/{}", hop + 1))
        } else {
            Reply::status(404)
        }
    })
    .await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert!(preview.image.is_none());
    let paths = server.paths();
    assert_eq!(paths.len(), 10, "{paths:?}");
    assert_eq!(paths[7..], ["/b/0", "/b/1", "/b/2"]);
}

#[tokio::test]
async fn a_page_built_to_burn_cpu_is_cut_short() {
    // A 1 MiB tag of distinct attribute names, which html5ever reads in quadratic time, with
    // strings that look like the end of the head to make the fetcher parse it again and again.
    let mut page = br#"<html><head><meta property="og:title" content="Before"><meta "#.to_vec();
    let mut n = 0u32;
    while page.len() < MIB {
        page.extend(format!("a{n:x} ").bytes());
        if n % 20_000 == 0 {
            page.extend(b"</head ");
        }
        n += 1;
    }
    let server = Server::start(move |_| Reply::ok("text/html", page.clone())).await;

    let started = Instant::now();
    let preview = hasty(&server, Duration::from_secs(60))
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.title.as_deref(), Some("Before"));
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "took {:?}",
        started.elapsed()
    );
}

/// Awaits `future`, returning its output, the CPU time this thread spent meanwhile, and the wall
/// time it took. Tests run on a runtime of one thread, so with the server on a thread of its own,
/// that CPU time is all the fetcher's work but parsing, its connections' included.
async fn measure<T>(future: impl Future<Output = T>) -> (T, Duration, Duration) {
    let cpu = ThreadTime::now();
    let started = Instant::now();
    let output = future.await;
    let wall = started.elapsed();
    // Work the fetcher left running would be counted meanwhile.
    tokio::time::sleep(Duration::from_millis(200)).await;
    (output, cpu.elapsed(), wall)
}

/// A preview that costs more than this, with a body sent a byte at a time, is bounded only by its
/// time limit. Reading 16,384 pieces takes about 0.15 s in a debug build.
const DRIP_CPU: Duration = Duration::from_secs(2);

#[tokio::test]
async fn a_page_sent_a_byte_at_a_time_is_cut_short() {
    let server = Server::start_on_own_thread(|_| Reply::Drip {
        content_type: "text/html".into(),
        prefix: b"<html><head><title>Drip</title>".to_vec(),
    });

    let fetcher = hasty(&server, Duration::from_secs(30));
    let (preview, cpu, wall) = measure(fetcher.preview(&server.url("/"))).await;

    assert_eq!(preview.unwrap().title.as_deref(), Some("Drip"));
    assert!(cpu < DRIP_CPU, "used {cpu:?} of CPU");
    assert!(wall < Duration::from_secs(10), "took {wall:?}");
}

#[tokio::test]
async fn an_image_sent_a_byte_at_a_time_fails() {
    let server = Server::start_on_own_thread(|_| Reply::Drip {
        content_type: "image/png".into(),
        prefix: png(16),
    });

    let fetcher = hasty(&server, Duration::from_secs(30));
    let (preview, cpu, wall) = measure(fetcher.preview(&server.url("/drip.png"))).await;

    let error = preview.unwrap_err();
    assert!(matches!(error, PreviewError::Fragmented), "{error:?}");
    assert!(cpu < DRIP_CPU, "used {cpu:?} of CPU");
    assert!(wall < Duration::from_secs(10), "took {wall:?}");
}

#[tokio::test]
async fn the_pieces_a_preview_reads_are_counted_across_its_images() {
    let server = Server::start_on_own_thread(|request| match request.path.as_str() {
        "/" => Reply::html(
            r#"<meta property="og:title" content="Dripping images">
            <meta property="og:image" content="/a.png"><meta name="twitter:image" content="/b.png">"#,
        ),
        _ => Reply::Drip {
            content_type: "image/png".into(),
            prefix: png(16),
        },
    });

    let fetcher = hasty(&server, Duration::from_secs(30));
    let (preview, cpu, _) = measure(fetcher.preview(&server.url("/"))).await;

    let preview = preview.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Dripping images"));
    assert!(preview.image.is_none());
    assert_eq!(server.paths(), ["/", "/a.png"]);
    assert!(cpu < DRIP_CPU, "used {cpu:?} of CPU");
}

#[tokio::test]
async fn endless_interim_responses_are_cut_off() {
    // hyper skips 1xx responses, however many come; the fetcher counts them and stops after 8,
    // where reqwest went on for as long as the wait for headers lasted.
    let server = Server::start_on_own_thread(|_| Reply::EarlyHints);
    let limits = Limits {
        headers_timeout: Duration::from_secs(1),
        total_timeout: Duration::from_secs(30),
        ..Limits::default()
    };

    let fetcher = fetcher(TestSeam::allowing(server.addr).limits(limits));
    let (preview, cpu, wall) = measure(fetcher.preview(&server.url("/"))).await;

    let error = preview.unwrap_err();
    assert!(
        matches!(error, PreviewError::TooManyInterimResponses),
        "{error:?}"
    );
    assert!(wall < Duration::from_millis(500), "took {wall:?}");
    assert!(cpu < Duration::from_millis(500), "used {cpu:?} of CPU");
}

#[tokio::test]
async fn the_wait_for_headers_is_limited_across_a_previews_requests() {
    let server = Server::start(|request| {
        let reply = match request.path.as_str() {
            "/" => Reply::redirect("/next"),
            _ => Reply::html(PAGE),
        };
        Reply::After(Duration::from_millis(600), Box::new(reply))
    })
    .await;
    let limits = Limits {
        headers_timeout: Duration::from_secs(1),
        total_timeout: Duration::from_secs(30),
        ..Limits::default()
    };

    let error = fetcher(TestSeam::allowing(server.addr).limits(limits))
        .preview(&server.url("/"))
        .await
        .unwrap_err();

    assert!(matches!(error, PreviewError::Timeout), "{error:?}");
    assert_eq!(server.paths(), ["/", "/next"]);
}

#[tokio::test]
async fn previews_past_the_limit_wait_their_turn_within_their_time() {
    let server = Server::start(|request| match request.path.as_str() {
        "/hang" => Reply::Hang,
        "/page" => Reply::html(PAGE),
        _ => Reply::ok("image/png", png(100)),
    })
    .await;
    let limits = Limits {
        max_concurrent: 1,
        total_timeout: Duration::from_secs(1),
        headers_timeout: Duration::from_millis(400),
        ..Limits::default()
    };
    let fetcher = fetcher(TestSeam::allowing(server.addr).limits(limits));

    // The first preview takes the only turn, and keeps it for as long as it's unfinished.
    let hang = server.url("/hang");
    let mut first = Box::pin(fetcher.preview(&hang));
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut first)
            .await
            .is_err()
    );
    let started = Instant::now();
    let error = fetcher.preview(&server.url("/page")).await.unwrap_err();

    assert!(matches!(error, PreviewError::Busy), "{error:?}");
    // It waited while it still had the 400 ms its responses may take to start.
    let waited = started.elapsed();
    assert!(
        waited >= Duration::from_millis(500) && waited < Duration::from_secs(3),
        "waited {waited:?}"
    );
    assert_eq!(server.paths(), ["/hang"]);

    drop(first);
    let preview = fetcher.preview(&server.url("/page")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Beacon & friends"));
}

#[tokio::test]
async fn a_late_turn_means_busy_not_timeout() {
    let server = Server::start(|request| match request.path.as_str() {
        "/hang" => Reply::Hang,
        _ => Reply::After(
            Duration::from_millis(300),
            Box::new(Reply::html("<title>Legitimate</title>")),
        ),
    })
    .await;
    let limits = Limits {
        max_concurrent: 1,
        total_timeout: Duration::from_secs(1),
        ..Limits::default()
    };
    let fetcher = fetcher(TestSeam::allowing(server.addr).limits(limits));
    let (hang, page) = (server.url("/hang"), server.url("/page"));

    let (first, second) = tokio::join!(fetcher.preview(&hang), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        fetcher.preview(&page).await
    });

    assert!(matches!(first, Err(PreviewError::Timeout)), "{first:?}");
    // A turn after the first's 1 s would leave less than the 3 s responses may take to start.
    assert!(matches!(second, Err(PreviewError::Busy)), "{second:?}");
    assert_eq!(server.paths(), ["/hang"]);
}

#[tokio::test]
async fn ipv4_mapped_deny_entries_deny_the_ipv4_addresses_too() {
    let server = Server::start(|_| Reply::html("<title>Reached</title>")).await;
    let denying = |net: &str, len| {
        let config = FetchConfig {
            deny: vec![(net.parse().unwrap(), len)],
            ..config()
        };
        Fetcher::with_test_seam(config, TestSeam::allowing(server.addr)).unwrap()
    };

    for (net, len) in [("::ffff:127.0.0.1", 128), ("::ffff:127.0.0.0", 104)] {
        let error = denying(net, len)
            .preview(&server.url("/"))
            .await
            .unwrap_err();
        assert!(
            matches!(error, PreviewError::AddressNotAllowed),
            "{net}/{len}: {error:?}"
        );
    }
    let preview = denying("::ffff:127.0.0.2", 128)
        .preview(&server.url("/"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Reached"));
    assert_eq!(server.paths(), ["/"]);
}

#[tokio::test]
async fn a_slow_image_is_dropped_within_the_time_limit() {
    let server = Server::start(|request| match request.path.as_str() {
        "/" => Reply::html(r#"<meta property="og:title" content="Fast page"><meta property="og:image" content="/slow.png">"#),
        _ => Reply::Hang,
    })
    .await;

    let started = Instant::now();
    let preview = hasty(&server, Duration::from_millis(500))
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.title.as_deref(), Some("Fast page"));
    assert!(preview.image.is_none());
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[tokio::test]
async fn a_page_with_nothing_to_show_fails() {
    let server = Server::start(|_| Reply::html(r#"<html><head><meta property="og:site_name" content="Only a site name"></head><body>Text</body></html>"#)).await;
    let error = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::Empty), "{error:?}");
}

#[tokio::test]
async fn error_statuses_fail() {
    let server = Server::start(|request| {
        Reply::status(request.path.trim_start_matches('/').parse().unwrap())
    })
    .await;
    let fetcher = fetcher_for(&server);
    for status in [404, 500] {
        let error = fetcher
            .preview(&server.url(&format!("/{status}")))
            .await
            .unwrap_err();
        assert!(
            matches!(error, PreviewError::Status(found) if found == status),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn decodes_the_charset_the_header_names() {
    let mut body = b"<title>".to_vec();
    body.extend([0x93]);
    body.extend(b"Smart quotes");
    body.extend([0x94]);
    body.extend(b" caf\xe9</title>");
    let server =
        Server::start(move |_| Reply::ok("text/html; charset=windows-1252", body.clone())).await;

    let preview = fetcher_for(&server)
        .preview(&server.url("/"))
        .await
        .unwrap();

    assert_eq!(preview.title.as_deref(), Some("“Smart quotes” café"));
}

#[tokio::test]
async fn the_production_limits_are_the_plans() {
    assert_eq!(
        Limits::default(),
        Limits {
            connect_timeout: Duration::from_secs(3),
            total_timeout: Duration::from_secs(6),
            max_redirects: 5,
            max_requests: 10,
            max_html_bytes: MIB,
            max_image_bytes: 5 * MIB,
            max_body_frames: 16 * 1024,
            headers_timeout: Duration::from_secs(3),
            max_concurrent: 2,
            max_bytes: 8 * MIB,
            max_reads: 8 * 1024,
            max_tls_records: 16 * 1024,
            max_header_bytes: 64 * 1024,
            max_headers: 100,
            max_interim_responses: 8,
        }
    );
}
