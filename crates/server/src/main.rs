//! `beacon-server`: Beacon's server binary.

use std::io::IsTerminal;
use std::process::ExitCode;

use anyhow::Context;
use beacon_server::config::{Config, LogFormat};
use beacon_server::{db, healthcheck, openapi, setup};
use clap::{Parser, Subcommand};
use mimalloc::MiMalloc;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, fmt};

// Release builds are static musl binaries, and musl's allocator is slow under concurrency.
#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

/// Beacon's server: the HTTP API and the web app. Configured with BEACON_* environment
/// variables.
#[derive(Parser)]
#[command(name = "beacon-server", version)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the server (the default)
    Serve,
    /// Apply pending database migrations, then exit
    Migrate,
    /// Print the OpenAPI document
    Openapi,
    /// Exit 0 if the local server answers /api/health with 200, otherwise 1
    Healthcheck,
    /// Print a new one-time setup token for first-run setup, replacing any earlier one
    SetupToken,
}

fn main() -> ExitCode {
    // First of all, for every command: out of reach of other processes of this user (a media
    // worker a decoder bug has taken over), which otherwise could read this process's `/proc`
    // files, its environment and the database URL in it among them. Health checks too: they
    // run with the container's environment.
    if let Err(error) = beacon_media::worker::shield_server() {
        eprintln!("beacon-server: can't keep this process out of other processes' reach: {error}");
        return ExitCode::FAILURE;
    }
    let command = Cli::parse().command.unwrap_or(Command::Serve);
    match run(command) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("beacon-server: {error:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(command: Command) -> anyhow::Result<ExitCode> {
    match command {
        Command::Serve => {
            let config = Config::from_env()?;
            init_tracing(&config)?;
            runtime()?.block_on(beacon_server::run(config))?;
        }
        Command::Migrate => {
            let config = Config::from_env()?;
            init_tracing(&config)?;
            let url = config
                .database_url
                .context("BEACON_DATABASE_URL must be set to migrate")?;
            runtime()?.block_on(async {
                db::connect_and_migrate(&url).await?.close().await;
                anyhow::Ok(())
            })?;
            tracing::info!("database migrated");
        }
        Command::Openapi => print!("{}", openapi::to_json()),
        Command::SetupToken => {
            // No logging: stdout carries the token alone, so scripts can capture it.
            let config = Config::from_env()?;
            let url = config
                .database_url
                .context("BEACON_DATABASE_URL must be set to make a setup token")?;
            let token = runtime()?.block_on(async {
                let pool = db::connect_and_migrate(&url).await?;
                let token = setup::issue_setup_token(&pool).await;
                pool.close().await;
                anyhow::Ok(token?)
            })?;
            let Some(token) = token else {
                eprintln!("beacon-server: this Beacon is already set up; no setup token is needed");
                return Ok(ExitCode::FAILURE);
            };
            eprintln!(
                "Enter this setup token on Beacon's setup page. It replaces any earlier setup token."
            );
            println!("{}", token.as_str());
        }
        Command::Healthcheck => {
            let config = Config::from_env()?;
            if let Err(error) = healthcheck::check(healthcheck::probe_address(config.bind)) {
                eprintln!("unhealthy: {error}");
                return Ok(ExitCode::FAILURE);
            }
            // Docker keeps this in the container's health log, where it shows the check ran out
            // of media workers' reach.
            println!(
                "{}",
                healthcheck::healthy_line(beacon_media::worker::shielded())
            );
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn runtime() -> anyhow::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .context("can't start the async runtime")
}

fn init_tracing(config: &Config) -> anyhow::Result<()> {
    let filter = EnvFilter::try_new(&config.log_filter)
        .with_context(|| format!("BEACON_LOG isn't a valid filter: {:?}", config.log_filter))?;
    let registry = tracing_subscriber::registry().with(filter);
    match config.log_format {
        LogFormat::Json => registry
            .with(
                fmt::layer()
                    .json()
                    .flatten_event(true)
                    .with_current_span(true)
                    .with_span_list(false),
            )
            .try_init()?,
        LogFormat::Pretty => registry
            .with(fmt::layer().with_ansi(std::io::stdout().is_terminal()))
            .try_init()?,
    }
    Ok(())
}
