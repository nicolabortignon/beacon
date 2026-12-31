//! Running the server: startup, serving and graceful shutdown.

use std::future::Future;
use std::io;

use anyhow::Context;
use tokio::net::TcpListener;

use crate::config::Config;
use crate::{AppState, VERSION, app, db};

/// Runs the server until SIGINT or SIGTERM: connects to the database in the background, serves
/// HTTP, then lets in-flight requests finish before returning.
pub async fn run(config: Config) -> anyhow::Result<()> {
    let state = AppState::new(config.git_sha.clone(), config.web_dir.clone());
    let index = state.web_dir().join("index.html");
    if !index.is_file() {
        tracing::warn!(
            path = %index.display(),
            "web app not found; set BEACON_WEB_DIR to a built web app"
        );
    }

    let connect = match &config.database_url {
        Some(url) => Some(db::spawn_connect_loop(
            state.clone(),
            db::connect_options(url)?,
        )),
        None => {
            tracing::warn!(
                "BEACON_DATABASE_URL isn't set; without a database /api/ready answers 503"
            );
            None
        }
    };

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
    }
    if let Some(pool) = state.db() {
        pool.close().await;
    }
    tracing::info!("Beacon stopped");
    Ok(())
}

/// Serves the application on `listener` until `shutdown` completes, then waits for in-flight
/// requests to finish.
pub async fn serve(
    listener: TcpListener,
    state: AppState,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    axum::serve(listener, app(state))
        .with_graceful_shutdown(shutdown)
        .await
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
