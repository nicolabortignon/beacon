//! Link previews: `POST /link-previews` with its cache, the preview URL posts keep, the fetch
//! job, previews loaded with posts, and `BEACON_LINK_PREVIEWS=off`. Pages come from a server on
//! 127.0.0.1, reached through beacon-linkpreview's test seam; production's fetcher is used to
//! show that private addresses get no preview. Nothing here reaches the internet.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::Router;
use axum::http::{StatusCode, header};
use axum::response::Html;
use axum::routing::get;
use beacon_linkpreview::Fetcher;
use beacon_linkpreview::test_util::{Limits, TestSeam};
use beacon_server::AppState;
use beacon_server::config::{Config, IpNet};
use beacon_server::jobs;
use beacon_server::link_previews::{
    FETCH_BUDGET, FETCH_TIME_PER_ACCOUNT, FETCH_TIME_WINDOW, LinkPreviews, fetch_config,
};
use common::accounts::TestApp;
use common::body_bytes;
use common::groups::{Person, answer, group_uri, post_uri};
use common::media::{GPS_SECRET, PDF, contains, inline, phone_photo};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::net::TcpListener;

const ARTICLE: &str = r#"<!doctype html><html><head>
<title>Fallback title</title>
<meta property="og:title" content="Launch day &amp; more">
<meta property="og:description" content="Everything we shipped.">
<meta property="og:site_name" content="Example News">
</head><body><p>Hello</p></body></html>"#;

/// A page whose image is a phone photo, with its location, on the same site.
const WITH_PHOTO: &str = r#"<!doctype html><html><head>
<meta property="og:title" content="Team day">
<meta property="og:image" content="/IMG_0001.jpg">
</head></html>"#;

/// A web server on 127.0.0.1 that counts the requests it gets.
struct Site {
    addr: SocketAddr,
    hits: Arc<AtomicUsize>,
}

impl Site {
    async fn start() -> Self {
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = |body: &'static str| {
            let hits = hits.clone();
            get(move || {
                hits.fetch_add(1, Ordering::SeqCst);
                async move { Html(body) }
            })
        };
        let broken = {
            let hits = hits.clone();
            get(move || {
                hits.fetch_add(1, Ordering::SeqCst);
                async { StatusCode::INTERNAL_SERVER_ERROR }
            })
        };
        let photo = {
            let hits = hits.clone();
            // Orientation 6: shown 48 × 64.
            let bytes = phone_photo(64, 48, 6);
            get(move || {
                hits.fetch_add(1, Ordering::SeqCst);
                let bytes = bytes.clone();
                async move { ([(header::CONTENT_TYPE, "image/jpeg")], bytes) }
            })
        };
        // Pages that take their time: a slow one, and one that never comes.
        let slow = {
            let hits = hits.clone();
            get(move || {
                hits.fetch_add(1, Ordering::SeqCst);
                async {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    Html("<html><head><title>Slow news</title></head></html>")
                }
            })
        };
        let hang = {
            let hits = hits.clone();
            get(move || {
                hits.fetch_add(1, Ordering::SeqCst);
                async {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    Html("<html><head><title>Too late</title></head></html>")
                }
            })
        };
        let router = Router::new()
            .route("/article", counted(ARTICLE))
            .route("/slow", slow)
            .route("/hang", hang)
            .route("/team-day", counted(WITH_PHOTO))
            .route("/IMG_0001.jpg", photo)
            .route(
                "/plain",
                counted("<html><head><title>Just a title</title></head></html>"),
            )
            .route(
                "/empty",
                counted("<html><head></head><body>Nothing to say</body></html>"),
            )
            .route("/broken", broken);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self { addr, hits }
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.addr.port())
    }

    fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    /// Link previews that may fetch from this site, and from nowhere else private.
    fn previews(&self) -> LinkPreviews {
        self.previews_denying(&[])
    }

    /// Link previews as production sets them up with `deny`, except that they may also fetch
    /// from this site.
    fn previews_denying(&self, deny: &[IpNet]) -> LinkPreviews {
        let seam = TestSeam::allowing(self.addr);
        LinkPreviews::on(Fetcher::with_test_seam(fetch_config(deny), seam).unwrap())
    }

    /// Link previews that may fetch from this site, within `limits`.
    fn previews_within(&self, limits: Limits) -> LinkPreviews {
        let seam = TestSeam::allowing(self.addr).limits(limits);
        LinkPreviews::on(Fetcher::with_test_seam(fetch_config(&[]), seam).unwrap())
    }
}

/// The networks `BEACON_LINK_PREVIEW_DENY=value` lists, read as the server reads it.
fn denied(value: &str) -> Vec<IpNet> {
    let value = value.to_owned();
    Config::from_lookup(|name| (name == "BEACON_LINK_PREVIEW_DENY").then(|| value.clone()))
        .unwrap()
        .link_preview_deny
}

fn app_with(db: PgPool, previews: LinkPreviews) -> TestApp {
    TestApp::with_state(AppState::for_tests().with_link_previews(previews), db)
}

async fn ask(app: &TestApp, by: &Person, url: &str) -> (StatusCode, Value) {
    answer(
        app.send(by.post("/api/v1/link-previews").json(json!({"url": url})))
            .await,
    )
    .await
}

#[derive(Debug, sqlx::FromRow)]
struct Cached {
    status: String,
    title: Option<String>,
    /// Hours until it expires, by the database's clock.
    expires_in: f64,
}

async fn cached(app: &TestApp, url: &str) -> Option<Cached> {
    sqlx::query_as(
        "select status, title, extract(epoch from expires_at - now())::float8 / 3600 as expires_in \
         from link_previews where url = $1",
    )
    .bind(url)
    .fetch_optional(&app.db)
    .await
    .unwrap()
}

async fn fetch_jobs(app: &TestApp) -> Vec<Value> {
    sqlx::query_scalar("select payload from jobs where kind = 'link_preview.fetch' order by id")
        .fetch_all(&app.db)
        .await
        .unwrap()
}

async fn write(app: &TestApp, by: &Person, group: &Value, request: Value) -> Value {
    let (status, post) = answer(
        app.send(by.post(&group_uri(group, "/posts")).json(request))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{post}");
    post
}

/// Waits, for at most 10 seconds, until `done`.
async fn until(done: impl Fn() -> bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(tokio::time::Instant::now() < deadline, "never happened");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn preview_url_of(app: &TestApp, post: &Value) -> Option<String> {
    sqlx::query_scalar("select link_preview_url from posts where id = $1")
        .bind(common::groups::id_of(post))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_page_is_previewed_once_and_then_served_from_the_cache(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let url = site.url("/article");

    let (status, body) = ask(&app, &ada, &format!("{url}#section")).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({"preview": {
            "url": url,
            "title": "Launch day & more",
            "description": "Everything we shipped.",
            "siteName": "Example News",
            "image": null,
        }})
    );
    let entry = cached(&app, &url).await.expect("cached by canonical URL");
    assert_eq!(entry.status, "ok");
    assert!(
        (167.9..=168.0).contains(&entry.expires_in),
        "7 days: {entry:?}"
    );

    let (_, again) = ask(&app, &ada, &url).await;
    assert_eq!(again, body);
    assert_eq!(site.hits(), 1, "the second answer came from the cache");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_pages_image_is_cleaned_and_served_by_beacon_in_one_size(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;

    let (_, body) = ask(&app, &ada, &site.url("/team-day")).await;

    let image = &body["preview"]["image"];
    assert_eq!(
        (&image["width"], &image["height"]),
        (&json!(48), &json!(64))
    );
    assert!(image["placeholder"].is_string(), "{body}");
    let large = image["url"].as_str().expect("an image URL");
    assert!(
        large.starts_with("/api/v1/media/") && large.ends_with("/large"),
        "{large}"
    );
    // Anyone signed in may see it, as they may see the preview.
    let response = app.send(grace.get(large)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/jpeg");
    assert_eq!(
        response.headers()[header::CONTENT_DISPOSITION],
        inline("image.jpg").as_str(),
        "a preview image has no name of its own"
    );
    assert!(!contains(&body_bytes(response).await, GPS_SECRET));
    for other in ["full", "thumb"] {
        let uri = large.replace("/large", &format!("/{other}"));
        let response = app.send(grace.get(&uri)).await;
        assert_eq!(
            response.status(),
            StatusCode::NOT_FOUND,
            "{other} isn't kept"
        );
    }
    assert_eq!(site.hits(), 2, "the page and its image");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn private_addresses_get_no_preview(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, LinkPreviews::from_config(true, &[]).unwrap());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    for url in [
        site.url("/article"),
        "http://127.0.0.1/".to_owned(),
        "http://10.0.0.1/".to_owned(),
        "http://[::1]/".to_owned(),
    ] {
        let (status, body) = ask(&app, &ada, &url).await;

        assert_eq!(
            (status, &body),
            (StatusCode::OK, &json!({"preview": null})),
            "{url}"
        );
    }
    assert_eq!(
        site.hits(),
        0,
        "production's fetcher never reached the local site"
    );
    let refused = cached(&app, &site.url("/article")).await.unwrap();
    assert_eq!(refused.status, "failed");
    assert!(
        (0.9..=1.0).contains(&refused.expires_in),
        "an hour: {refused:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn networks_in_beacon_link_preview_deny_are_never_fetched(db: PgPool) {
    let site = Site::start().await;
    let refusing = app_with(
        db.clone(),
        site.previews_denying(&denied("203.0.113.7, 127.0.0.0/8")),
    );
    let elsewhere = app_with(db, site.previews_denying(&denied("10.0.0.0/8")));
    let _owner = refusing.organisation().await;
    let ada = refusing.person("Ada", "member").await;

    let (_, refused) = ask(&refusing, &ada, &site.url("/article")).await;
    let (_, allowed) = ask(&elsewhere, &ada, &site.url("/plain")).await;

    assert_eq!(refused, json!({"preview": null}));
    assert_eq!(
        allowed["preview"]["title"], "Just a title",
        "other networks are fetched"
    );
    assert_eq!(site.hits(), 1, "the denied network was never contacted");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn links_that_cant_have_a_preview_get_none(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;

    for url in [
        "ftp://example.com/".to_owned(),
        "not a link".to_owned(),
        format!("http://user:secret@127.0.0.1:{}/article", site.addr.port()),
        format!("https://example.com/{}", "a".repeat(2_100)),
    ] {
        let (status, body) = ask(&app, &ada, &url).await;
        assert_eq!(
            (status, &body),
            (StatusCode::OK, &json!({"preview": null})),
            "{url:.60}"
        );
    }
    let (status, _) = answer(
        app.send(ada.post("/api/v1/link-previews").json(json!({})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(site.hits(), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_site_with_nothing_to_show_is_remembered_for_an_hour(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let url = site.url("/empty");

    let (_, first) = ask(&app, &ada, &url).await;
    let (_, second) = ask(&app, &ada, &url).await;

    assert_eq!(first, json!({"preview": null}));
    assert_eq!(second, first);
    assert_eq!(site.hits(), 1, "not fetched again within the hour");
    let entry = cached(&app, &url).await.unwrap();
    assert_eq!(entry.status, "failed");
    assert!((0.9..=1.0).contains(&entry.expires_in), "{entry:?}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_expired_preview_is_fetched_again_and_kept_when_the_site_fails(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let broken = site.url("/broken");
    sqlx::query(
        "insert into link_previews (url, status, title, fetched_at, expires_at) \
         values ($1, 'ok', 'From last week', now() - interval '8 days', now() - interval '1 day')",
    )
    .bind(&broken)
    .execute(&app.db)
    .await
    .unwrap();

    let (_, body) = ask(&app, &ada, &broken).await;

    assert_eq!(site.hits(), 1, "an expired result is fetched again");
    assert_eq!(
        body["preview"]["title"], "From last week",
        "the old one is kept"
    );
    let entry = cached(&app, &broken).await.unwrap();
    assert_eq!(
        (entry.status.as_str(), entry.title.as_deref()),
        ("ok", Some("From last week"))
    );
    assert!(
        (0.9..=1.0).contains(&entry.expires_in),
        "tried again in an hour: {entry:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_get_their_first_links_preview_from_a_background_fetch(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let url = site.url("/article");
    let body = format!("Read [this]({url}) and https://other.test/ too");

    let post = write(&app, &ada, &group, json!({"body": body})).await;
    let again = write(&app, &ada, &group, json!({"body": format!("Also {url}")})).await;

    assert_eq!(post["linkPreview"], Value::Null, "not fetched yet");
    assert_eq!(
        preview_url_of(&app, &post).await.as_deref(),
        Some(url.as_str())
    );
    assert_eq!(
        fetch_jobs(&app).await,
        [post["id"].clone(), again["id"].clone()].map(|id| json!({
            "url": url, "account": ada.id, "post": id,
        })),
        "one job per post, charged to its author"
    );
    while jobs::run_next_job(&app.state, &app.db).await.unwrap() {}
    assert!(fetch_jobs(&app).await.is_empty());
    for post in [&post, &again] {
        let (_, loaded) = answer(app.send(ada.get(&post_uri(post, ""))).await).await;
        assert_eq!(loaded["linkPreview"]["title"], "Launch day & more");
        assert_eq!(loaded["linkPreview"]["url"], url);
    }
    let (_, feed) = answer(app.send(ada.get(&group_uri(&group, "/posts"))).await).await;
    assert_eq!(feed["items"][0]["linkPreview"]["siteName"], "Example News");
    assert_eq!(site.hits(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_warm_cache_gives_a_new_post_its_preview_at_once(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let url = site.url("/plain");
    ask(&app, &ada, &url).await;

    let post = write(&app, &ada, &group, json!({"body": format!("Look: {url}")})).await;

    assert_eq!(post["linkPreview"]["title"], "Just a title");
    assert!(fetch_jobs(&app).await.is_empty(), "nothing to fetch");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn attachments_and_turning_it_off_take_the_preview_away_until_undone(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let url = site.url("/plain");
    ask(&app, &ada, &url).await;
    let body = format!("Look: {url}");
    let upload = app.upload(&ada, "a.pdf", PDF).await;

    let with_file = write(
        &app,
        &ada,
        &group,
        json!({"body": body, "attachments": [{"id": upload["id"]}]}),
    )
    .await;
    let off = write(
        &app,
        &ada,
        &group,
        json!({"body": body, "linkPreview": false}),
    )
    .await;

    for post in [&with_file, &off] {
        assert_eq!(post["linkPreview"], Value::Null);
        assert_eq!(preview_url_of(&app, post).await, None);
    }

    // Turned off, it stays off through edits until it's turned on again.
    let uri = post_uri(&off, "");
    let (_, edited) = answer(
        app.send(ada.patch(&uri, json!({"body": format!("{body}!")})))
            .await,
    )
    .await;
    assert_eq!(edited["linkPreview"], Value::Null);
    let (_, on) = answer(
        app.send(ada.patch(&uri, json!({"linkPreview": true})))
            .await,
    )
    .await;
    assert_eq!(on["linkPreview"]["title"], "Just a title");
    assert_eq!(
        on["editedAt"], edited["editedAt"],
        "turning it on isn't an edit"
    );

    // Removing the file gives the post its preview; adding one takes it away.
    let file_uri = post_uri(&with_file, "");
    let (_, without) = answer(
        app.send(ada.patch(&file_uri, json!({"attachments": []})))
            .await,
    )
    .await;
    assert_eq!(without["linkPreview"]["title"], "Just a title");
    let another = app.upload(&ada, "b.pdf", PDF).await;
    let (_, with) = answer(
        app.send(ada.patch(&file_uri, json!({"attachments": [{"id": another["id"]}]})))
            .await,
    )
    .await;
    assert_eq!(with["linkPreview"], Value::Null);
}

/// A poll's post has no preview: not when it's written with a link, and not when an edit gives
/// it one, even with the page in the cache.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_poll_post_never_gets_a_preview(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let url = site.url("/plain");
    ask(&app, &ada, &url).await;
    let poll = json!({"options": ["Yes", "No"]});

    let with_link = write(
        &app,
        &ada,
        &group,
        json!({"body": format!("Lunch at {url}?"), "poll": poll}),
    )
    .await;
    assert_eq!(with_link["linkPreview"], Value::Null);
    assert_eq!(preview_url_of(&app, &with_link).await, None);

    let without = write(&app, &ada, &group, json!({"body": "Lunch?", "poll": poll})).await;
    let (status, edited) = answer(
        app.send(ada.patch(
            &post_uri(&without, ""),
            json!({"body": format!("Lunch at {url}?")}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["linkPreview"], Value::Null);
    assert_eq!(preview_url_of(&app, &without).await, None);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn turned_off_nothing_is_fetched_or_shown(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, LinkPreviews::off());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let url = site.url("/article");
    sqlx::query(
        "insert into link_previews (url, status, title, expires_at) \
         values ($1, 'ok', 'Cached before', now() + interval '1 day')",
    )
    .bind(&url)
    .execute(&app.db)
    .await
    .unwrap();

    let (status, body) = ask(&app, &ada, &url).await;
    let post = write(&app, &ada, &group, json!({"body": format!("See {url}")})).await;

    assert_eq!((status, body), (StatusCode::OK, json!({"preview": null})));
    assert_eq!(
        post["linkPreview"],
        Value::Null,
        "the cache isn't shown either"
    );
    assert!(fetch_jobs(&app).await.is_empty());
    assert_eq!(site.hits(), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_busy_fetcher_is_never_cached_and_posts_try_again_later(db: PgPool) {
    let site = Site::start().await;
    // No turns at all: every preview waits for one until it gives up as busy.
    let busy = Limits {
        max_concurrent: 0,
        total_timeout: Duration::from_millis(600),
        headers_timeout: Duration::from_millis(500),
        ..Limits::DEFAULT
    };
    let app = app_with(db, site.previews_within(busy));
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let url = site.url("/article");

    let (_, body) = ask(&app, &ada, &url).await;
    write(&app, &ada, &group, json!({"body": format!("See {url}")})).await;
    assert!(jobs::run_next_job(&app.state, &app.db).await.unwrap());

    assert_eq!(body, json!({"preview": null}));
    assert!(
        cached(&app, &url).await.is_none(),
        "busy says nothing about the link"
    );
    let (attempts, last_error, failed): (i32, Option<String>, bool) = sqlx::query_as(
        "select attempts, last_error, failed_at is not null from jobs \
             where kind = 'link_preview.fetch'",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!((attempts, failed), (1, false), "tried again later");
    assert!(
        last_error
            .as_deref()
            .is_some_and(|error| error.contains("too many previews")),
        "{last_error:?}"
    );
    assert_eq!(site.hits(), 0);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn asks_for_a_link_being_fetched_share_the_fetch(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let url = site.url("/slow");

    let ((_, by_ada), (_, by_grace)) = tokio::join!(ask(&app, &ada, &url), ask(&app, &grace, &url));

    assert_eq!(by_ada["preview"]["title"], "Slow news");
    assert_eq!(by_grace, by_ada);
    assert_eq!(site.hits(), 1, "one fetch for both");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_account_fetches_one_link_at_a_time(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let plain = site.url("/plain");
    let slow = tokio::spawn({
        let (app, ada, url) = (app.clone(), ada.clone(), site.url("/slow"));
        async move { ask(&app, &ada, &url).await }
    });
    until(|| site.hits() == 1).await;

    let (_, refused) = ask(&app, &ada, &plain).await;
    let refused_cached = cached(&app, &plain).await;
    let (_, for_grace) = ask(&app, &grace, &site.url("/article")).await;
    let (_, slow) = slow.await.unwrap();
    let (_, later) = ask(&app, &ada, &plain).await;

    assert_eq!(
        refused,
        json!({"preview": null}),
        "Ada's first fetch is still running"
    );
    assert!(refused_cached.is_none(), "{refused_cached:?}");
    assert_eq!(
        for_grace["preview"]["title"], "Launch day & more",
        "nobody else waits"
    );
    assert_eq!(slow["preview"]["title"], "Slow news");
    assert_eq!(later["preview"]["title"], "Just a title");
    assert_eq!(site.hits(), 3, "the refused ask fetched nothing");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_account_gets_a_ration_of_fetching_time(db: PgPool) {
    assert_eq!(
        (FETCH_TIME_PER_ACCOUNT, FETCH_TIME_WINDOW),
        (Duration::from_secs(30), Duration::from_secs(600))
    );
    let site = Site::start().await;
    let previews =
        site.previews()
            .with_rations(FETCH_BUDGET, Duration::from_millis(200), FETCH_TIME_WINDOW);
    let app = app_with(db, previews);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;

    let (_, first) = ask(&app, &ada, &site.url("/slow")).await;
    let (_, rationed) = ask(&app, &ada, &site.url("/plain")).await;
    let (_, from_cache) = ask(&app, &ada, &site.url("/slow")).await;
    let (_, for_grace) = ask(&app, &grace, &site.url("/plain")).await;

    assert_eq!(first["preview"]["title"], "Slow news");
    assert_eq!(
        rationed,
        json!({"preview": null}),
        "Ada used up her fetching time"
    );
    assert_eq!(from_cache, first, "the cache still answers her");
    assert_eq!(for_grace["preview"]["title"], "Just a title");
    assert_eq!(site.hits(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn repeated_edits_with_new_links_stay_within_the_authors_ration(db: PgPool) {
    let site = Site::start().await;
    let previews =
        site.previews()
            .with_rations(FETCH_BUDGET, Duration::from_millis(200), FETCH_TIME_WINDOW);
    let app = app_with(db, previews);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let grace = app.person("Grace", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    app.make_member(&group, &grace, "member").await;
    let slow = site.url("/slow");
    let post = write(&app, &ada, &group, json!({"body": format!("See {slow}")})).await;
    // Fetching that link uses up Ada's fetching time.
    while jobs::run_next_job(&app.state, &app.db).await.unwrap() {}

    for n in 0..25 {
        let edit = json!({"body": format!("See {}?v={n}", site.url("/plain"))});
        let (status, _) = answer(app.send(ada.patch(&post_uri(&post, ""), edit)).await).await;
        assert_eq!(status, StatusCode::OK, "edit {n}");
    }
    let last = format!("{}?v=24", site.url("/plain"));
    write(
        &app,
        &grace,
        &group,
        json!({"body": format!("Also {}", site.url("/broken"))}),
    )
    .await;
    while jobs::run_next_job(&app.state, &app.db).await.unwrap() {}

    assert_eq!(site.hits(), 2, "Ada's first link, then Grace's at once");
    let waiting: Vec<(Value, i32, f64, Option<String>)> = sqlx::query_as(
        "select payload, attempts, extract(epoch from run_at - now())::float8, last_error \
         from jobs where failed_at is null",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(waiting.len(), 1, "one job for Ada's post: {waiting:?}");
    let (payload, attempts, due_in, last_error) = &waiting[0];
    assert_eq!(
        payload,
        &json!({"url": last, "account": ada.id, "post": post["id"]}),
        "the post's latest link"
    );
    assert_eq!(*attempts, 0, "put off, not failed");
    assert!(
        (560.0..=661.0).contains(due_in),
        "due once her fetching leaves the 10-minute window: {due_in}"
    );
    assert!(
        last_error
            .as_deref()
            .is_some_and(|error| error.contains("share of fetching")),
        "{last_error:?}"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_fetch_job_whose_post_no_longer_has_the_link_fetches_nothing(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let group = app.group(&ada, "Engines", "open").await;
    let edited = write(
        &app,
        &ada,
        &group,
        json!({"body": format!("See {}", site.url("/plain"))}),
    )
    .await;
    let deleted = write(
        &app,
        &ada,
        &group,
        json!({"body": format!("See {}", site.url("/article"))}),
    )
    .await;
    let turned_off = write(
        &app,
        &ada,
        &group,
        json!({"body": format!("See {}", site.url("/empty"))}),
    )
    .await;

    let (status, _) = answer(
        app.send(ada.patch(&post_uri(&edited, ""), json!({"body": "No link after all"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let removed = app.send(ada.delete(&post_uri(&deleted, ""))).await;
    assert_eq!(removed.status(), StatusCode::NO_CONTENT);
    let (status, _) = answer(
        app.send(ada.patch(&post_uri(&turned_off, ""), json!({"linkPreview": false})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    while jobs::run_next_job(&app.state, &app.db).await.unwrap() {}

    assert_eq!(site.hits(), 0);
    assert!(fetch_jobs(&app).await.is_empty(), "each job is done");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_refetch_that_takes_too_long_answers_the_old_preview(db: PgPool) {
    let site = Site::start().await;
    let previews = site.previews().with_rations(
        Duration::from_millis(200),
        FETCH_TIME_PER_ACCOUNT,
        FETCH_TIME_WINDOW,
    );
    let app = app_with(db, previews);
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let url = site.url("/hang");
    sqlx::query(
        "insert into link_previews (url, status, title, fetched_at, expires_at) \
         values ($1, 'ok', 'From last week', now() - interval '8 days', now() - interval '1 day')",
    )
    .bind(&url)
    .execute(&app.db)
    .await
    .unwrap();

    let (_, body) = ask(&app, &ada, &url).await;

    assert_eq!(body["preview"]["title"], "From last week");
    until(|| site.hits() == 1).await; // fetched again, in the background
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn each_person_asks_for_at_most_30_previews_a_minute(db: PgPool) {
    let site = Site::start().await;
    let app = app_with(db, site.previews());
    let _owner = app.organisation().await;
    let ada = app.person("Ada", "member").await;
    let url = site.url("/plain");

    for n in 0..30 {
        let (status, _) = ask(&app, &ada, &url).await;
        assert_eq!(status, StatusCode::OK, "request {n}");
    }
    let (status, problem) = ask(&app, &ada, &url).await;

    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(problem["code"], "rate_limited");
}
