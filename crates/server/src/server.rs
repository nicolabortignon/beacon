//! Running the server: startup, serving and graceful shutdown.

use std::future::Future;
use std::io;
use std::net::SocketAddr;

use anyhow::Context;
use tokio::net::TcpListener;

use crate::auth::{password, session};
use crate::config::Config;
use crate::link_previews::LinkPreviews;
use crate::media::Media;
use crate::media::sandbox::{Worker, WorkerError};
use crate::media::store::LocalStore;
use crate::{AppState, VERSION, app, cleanup, db, deployment, jobs, realtime, setup};

/// Runs the server until SIGINT or SIGTERM: connects to the database in the background, serves
/// HTTP, then lets in-flight requests finish before returning.
pub async fn run(config: Config) -> anyhow::Result<()> {
    // `main` has already put this process out of its workers' reach (`shield_server`).
    let media = open_media(&config)?;
    check_media_worker(&media).await?;
    let link_previews = LinkPreviews::from_config(config.link_previews, &config.link_preview_deny)
        .context("can't set up link previews")?;
    if !link_previews.enabled() {
        tracing::info!("link previews are off (BEACON_LINK_PREVIEWS=off)");
    } else if !config.link_preview_deny.is_empty() {
        tracing::info!(
            networks = ?config.link_preview_deny,
            "link previews also refuse BEACON_LINK_PREVIEW_DENY"
        );
    }
    let state = AppState::new(config.git_sha.clone(), config.web_dir.clone())
        .with_public_url(config.public_url.clone())
        .with_trusted_proxies(config.trusted_proxies.clone())
        .with_media(media.clone())
        .with_link_previews(link_previews)
        .with_sample_data(config.sample_data)
        .with_hsts_max_age(config.hsts_max_age);
    if let Some(max_age) = config.hsts_max_age {
        tracing::info!(
            max_age,
            "HSTS is on over HTTPS (BEACON_HSTS_MAX_AGE); it covers every port of this host name"
        );
    }
    if config.sample_data {
        tracing::info!("owners may add and remove sample data (BEACON_SAMPLE_DATA=on)");
    }
    let index = state.web_dir().join("index.html");
    if !index.is_file() {
        tracing::warn!(
            path = %index.display(),
            "web app not found; set BEACON_WEB_DIR to a built web app"
        );
    }

    let connect = match &config.database_url {
        Some(url) => {
            let options = db::connect_options(url)?;
            let state = state.clone();
            Some(tokio::spawn(async move {
                db::connect_loop(state.clone(), options).await;
                let Some(pool) = state.db().cloned() else {
                    return Vec::new();
                };
                setup::announce_setup_token(&pool).await;
                // Each in a task of its own, so one that fails can't stop the others. They run
                // until shutdown; a job cut off mid-run is claimed again once its lock expires.
                // The clean-up's first run, at once, also indexes posts and comments for search.
                vec![
                    tokio::spawn(session::prune_periodically(pool.clone())),
                    tokio::spawn(jobs::work(state.clone(), pool.clone())),
                    tokio::spawn(realtime::run(state.clone(), pool.clone())),
                    tokio::spawn(deployment::sampler::run_every_minute(
                        state.clone(),
                        pool.clone(),
                    )),
                    tokio::spawn(cleanup::run_hourly(pool, media)),
                ]
            }))
        }
        None => {
            tracing::warn!(
                "BEACON_DATABASE_URL isn't set; without a database /api/ready answers 503"
            );
            None
        }
    };

    // Ready before the first sign-in, so unknown emails take as long as known ones from the start.
    tokio::task::spawn_blocking(password::warm_up)
        .await
        .context("can't prepare password hashing")?;

    let listener = TcpListener::bind(config.bind)
        .await
        .with_context(|| format!("can't listen on {}", config.bind))?;
    tracing::info!(
        address = %listener.local_addr()?,
        version = VERSION,
        commit = state.commit(),
        "Beacon is listening"
    );

    serve(listener, state.clone(), shutdown_signal())
        .await
        .context("the HTTP server failed")?;

    if let Some(connect) = connect {
        connect.abort();
        if let Ok(background) = connect.await {
            for task in background {
                task.abort();
            }
        }
    }
    if let Some(pool) = state.db() {
        pool.close().await;
    }
    tracing::info!("Beacon stopped");
    Ok(())
}

/// The media store in `BEACON_MEDIA_DIR`, which must be set and writable: without it, uploads
/// would quietly stay inside the container and vanish with it.
fn open_media(config: &Config) -> anyhow::Result<Media> {
    let dir = config.media_dir.as_deref().context(
        "BEACON_MEDIA_DIR isn't set: set it to the directory where uploads are kept (a volume, so \
         they outlive the container)",
    )?;
    let store = LocalStore::open(dir).with_context(|| {
        format!(
            "can't write to BEACON_MEDIA_DIR ({}); it must be a directory the server can write to",
            dir.display()
        )
    })?;
    tracing::info!(path = %dir.display(), "media directory ready");
    let worker = match &config.media_worker {
        Some(path) => Worker::new(path).with_context(|| {
            format!(
                "BEACON_MEDIA_WORKER ({}) can't be made absolute",
                path.display()
            )
        })?,
        None => Worker::next_to_server()
            .context("can't find the media worker: the server's own path is unknown")?,
    }
    .with_memory(config.media_worker_memory_bytes());
    Ok(Media::new(store, config.upload_max_bytes()).with_worker(worker))
}

/// Runs the media worker once: it must start and be contained (a file only its owner can
/// change, an empty environment, descriptors 0 to 2 only, `/` as its directory, its limits set,
/// PID 1's environment out of its reach), or no image could be processed safely, so the server
/// refuses to start. Other processes whose environment it can read are logged as an error: on a
/// developer's Linux machine they're the developer's own shell and editor, and a health check
/// caught in the instant before it shields itself is one of them, so refusing for them would
/// stop servers that are fine.
async fn check_media_worker(media: &Media) -> anyhow::Result<()> {
    let worker = media.worker().context("the server has no media worker")?;
    let check = worker.check().await.map_err(|error| {
        let hint = match error {
            WorkerError::Spawn { .. } => {
                "; it should be next to the server's executable, or at BEACON_MEDIA_WORKER"
            }
            _ => "",
        };
        anyhow::anyhow!(
            "the media worker ({}) failed its check: {error}{hint}",
            worker.path().display()
        )
    })?;
    tracing::info!(
        path = %worker.path().display(),
        took_ms = check.took.as_millis(),
        memory_mb = worker.memory() / (1024 * 1024),
        address_space_enforced = check.report.address_space_enforced,
        shielded = beacon_media::worker::shielded(),
        readable_environments = check.report.readable_environments,
        "media worker ready"
    );
    if cfg!(target_os = "linux") && !check.report.address_space_enforced {
        tracing::warn!("the media worker's address-space limit isn't enforced");
    }
    if check.report.readable_environments > 0 {
        tracing::error!(
            count = check.report.readable_environments,
            processes = %check.report.readable_processes,
            "a media worker can read other processes' environments, where secrets may be; \
             is Beacon running as root, or beside processes of its own user?"
        );
    }
    Ok(())
}

/// Serves the application on `listener` until `shutdown` completes, then waits for in-flight
/// requests to finish. Handlers see each client's address (for rate limits and sessions).
/// Realtime sockets are asked to close (`1001`) as shutdown begins, and given a few seconds to.
pub async fn serve(
    listener: TcpListener,
    state: AppState,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let realtime = state.realtime().clone();
    let shutdown = {
        let realtime = realtime.clone();
        async move {
            shutdown.await;
            realtime.shut_down();
        }
    };
    let served = axum::serve(
        listener,
        app(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await;
    realtime.closed(realtime.limits().shutdown_grace).await;
    served
}

/// Completes on Ctrl-C (SIGINT) or SIGTERM, which `docker stop` sends.
async fn shutdown_signal() {
    let interrupt = async {
        tokio::signal::ctrl_c()
            .await
            .expect("can listen for Ctrl-C");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("can listen for SIGTERM")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
    tracing::info!("shutting down; finishing in-flight requests");
}
