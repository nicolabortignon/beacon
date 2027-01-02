//! `load`: Beacon's load test (Hadar). Drives a running server with virtual people from the
//! 3,000-person sample organisation and reports latencies, errors, realtime delivery and what the
//! server and Postgres did. See `docs/ops/load-test.md` and
//! `docs/plans/2027-01-02-hadar-load-test.md`.
//!
//! ```text
//! load setup --base-url http://127.0.0.1:18080 --setup-token XXXX-…      # once per database
//! load run --base-url http://127.0.0.1:18080 --server-pid $PID steady   # a scenario
//! load clean-up                                                        # after an interrupted run
//! load queries server.log                                              # statements per request
//! ```
//!
//! Sample people can't sign in, so the tool makes their sessions (and, for sign-ins, passwords)
//! directly in the database, which must be a scratch one (`beacon_load…`, or the one named with
//! `--allow-database`). Development only: not in the server image.

mod db;
mod http;
mod metrics;
mod monitor;
mod queries;
mod realtime;
mod report;
mod scenarios;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use clap::{Parser, Subcommand};
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::db::Scratch;
use crate::http::{Http, Target};
use crate::metrics::Metrics;
use crate::report::{LogCounts, Report};
use crate::scenarios::{Base, Dice, Run, announce, big_group, morning, steady};

#[derive(Parser)]
#[command(name = "load", about = "Beacon's load test: see docs/ops/load-test.md")]
struct Cli {
    /// The server, plain HTTP.
    #[arg(long, global = true, default_value = "http://127.0.0.1:18080")]
    base_url: String,
    /// The server's database, a scratch one (else `DATABASE_URL`).
    #[arg(long, global = true)]
    database_url: Option<String>,
    /// Lets the tool write to this database although its name doesn't start with `beacon_load`.
    #[arg(long, global = true)]
    allow_database: Option<String>,
    /// Lets `--base-url` name a server on another machine.
    #[arg(long, global = true)]
    allow_remote: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Sets up a fresh server (first-run setup with its token) and adds the sample organisation
    /// through the API, as an owner would on staging.
    Setup {
        /// The setup token from the server's log (only if it isn't set up yet).
        #[arg(long)]
        setup_token: Option<String>,
        /// Sample people: 50, 300 or 3,000.
        #[arg(long, default_value_t = 3000)]
        people: u32,
    },
    /// Runs a scenario.
    Run {
        /// Names the run in the results ("unconstrained", "4 workers").
        #[arg(long, default_value = "local")]
        label: String,
        /// The server's process ID, to sample its memory and CPU.
        #[arg(long)]
        server_pid: Option<u32>,
        /// The server's log file, to count errors and pool timeouts during the run.
        #[arg(long)]
        server_log: Option<PathBuf>,
        /// Think times are multiplied by this: 0.25 is four times the pace.
        #[arg(long, default_value_t = 1.0)]
        pace: f64,
        #[arg(long, default_value_t = 0x4ADA_2027)]
        seed: u64,
        /// People don't open realtime sockets: run a scenario with and without, to see what
        /// realtime costs.
        #[arg(long)]
        no_realtime: bool,
        /// Writes the results here as JSON.
        #[arg(long)]
        out: Option<PathBuf>,
        #[command(subcommand)]
        scenario: Scenario,
    },
    /// Removes the sessions and passwords the tool added (runs do this themselves when they
    /// finish).
    CleanUp,
    /// Counts the statements each request ran, from the server's JSON log with `sqlx::query` at
    /// debug (`BEACON_LOG_FORMAT=json BEACON_LOG=info,sqlx::query=debug`).
    Queries {
        /// The server's log file.
        log: PathBuf,
    },
}

#[derive(Subcommand, Clone)]
enum Scenario {
    /// (a) The morning rush.
    Morning(morning::Options),
    /// (b) A steady day.
    Steady(steady::Options),
    /// (c) An announcement to everyone.
    Announce(announce::Options),
    /// (d) A big group.
    BigGroup(big_group::Options),
}

impl Scenario {
    fn name(&self) -> &'static str {
        match self {
            Self::Morning(_) => "morning",
            Self::Steady(_) => "steady",
            Self::Announce(_) => "announce",
            Self::BigGroup(_) => "big-group",
        }
    }
}

fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(run(cli))
}

async fn run(cli: Cli) -> anyhow::Result<()> {
    if let Command::Queries { log } = &cli.command {
        let text = std::fs::read_to_string(log)
            .with_context(|| format!("can't read {}", log.display()))?;
        println!("{}", queries::table(&text));
        return Ok(());
    }
    let url = cli
        .database_url
        .clone()
        .or_else(|| std::env::var("DATABASE_URL").ok())
        .context("set DATABASE_URL (or --database-url) to the server's scratch database")?;
    let db = Arc::new(Scratch::connect(&url, cli.allow_database.as_deref()).await?);
    match cli.command {
        Command::Setup {
            setup_token,
            people,
        } => {
            let target = Arc::new(Target::parse(&cli.base_url, cli.allow_remote).await?);
            let done = unless_interrupted(setup(target, &db, setup_token.as_deref(), people)).await;
            let (sessions, _) = db.clean_up().await?;
            eprintln!("removed the sessions the tool used ({sessions})");
            done.unwrap_or_else(|| bail!("setup was interrupted"))
        }
        Command::CleanUp => {
            let (sessions, passwords) = db.clean_up().await?;
            eprintln!("removed {sessions} sessions and {passwords} passwords");
            Ok(())
        }
        Command::Queries { .. } => unreachable!("handled above"),
        Command::Run {
            label,
            server_pid,
            server_log,
            pace,
            seed,
            no_realtime,
            out,
            scenario,
        } => {
            let target = Arc::new(Target::parse(&cli.base_url, cli.allow_remote).await?);
            let base = Base {
                target,
                metrics: Arc::new(Metrics::default()),
                db: db.clone(),
                pace,
                seed,
                realtime: !no_realtime,
            };
            let settings = json!({
                "baseUrl": cli.base_url,
                "database": db.name,
                "serverPid": server_pid,
                "pace": pace,
                "seed": seed,
                "realtime": !no_realtime,
            });
            let result = unless_interrupted(run_scenario(
                base,
                &scenario,
                server_pid,
                server_log.as_ref(),
            ))
            .await;
            let (sessions, passwords) = db.clean_up().await?;
            eprintln!(
                "cleaned up {sessions} sessions and {passwords} passwords; sample people are \
                 sample people again"
            );
            let Some(result) = result else {
                bail!("the run was interrupted, so there's nothing to report");
            };
            let (notes, peaks, counters, seconds, log, realtime, endpoints) = result?;
            let report = Report {
                label,
                scenario: scenario.name(),
                settings,
                notes,
                seconds,
                endpoints,
                realtime,
                peaks,
                database: counters,
                log,
            };
            println!("{}", report.table());
            if let Some(out) = out {
                let json = serde_json::to_string_pretty(&report.to_json())?;
                std::fs::write(&out, json)
                    .with_context(|| format!("can't write {}", out.display()))?;
                eprintln!("results written to {}", out.display());
            }
            Ok(())
        }
    }
}

type Outcome = (
    Value,
    monitor::Peaks,
    db::Counters,
    f64,
    Option<LogCounts>,
    realtime::RealtimeSummary,
    Vec<metrics::EndpointSummary>,
);

async fn run_scenario(
    base: Base,
    scenario: &Scenario,
    server_pid: Option<u32>,
    server_log: Option<&PathBuf>,
) -> anyhow::Result<Outcome> {
    // Whatever an interrupted run left behind.
    base.db.clean_up().await?;
    let real = base.db.make_sample_people_real().await?;
    eprintln!("{real} sample people are real people for the run");
    let mut org = base.db.org().await?;
    let someone = org.people.first().context("there are no sample people")?;
    let token = base.db.sessions(&[someone.id]).await?.remove(0);
    same_database(&base.target, &token, &base.db.name).await?;
    let mut dice = Dice::new(base.seed);
    if let Scenario::BigGroup(options) = scenario {
        big_group::prepare(
            base.target.clone(),
            &base.db,
            &org,
            options.members,
            &mut dice,
        )
        .await?;
        org = base.db.org().await?;
    }
    let chosen = match scenario {
        Scenario::Morning(o) => scenarios::at_random(&org, o.people, &mut dice),
        Scenario::Steady(o) => scenarios::by_conversation(&org, o.people, &mut dice),
        Scenario::Announce(o) => scenarios::at_random(&org, o.people, &mut dice),
        Scenario::BigGroup(o) => big_group::choose(&org, o.people, &mut dice),
    };
    let owner = match scenario {
        Scenario::Announce(_) => Some(org.owner.clone().context("there's no owner")?),
        _ => None,
    };
    let org = Arc::new(org);
    let run = Arc::new(Run::new(base.clone(), org, &chosen, owner.as_ref()));
    eprintln!(
        "{}: {} people, sessions in {}",
        scenario.name(),
        chosen.len(),
        base.db.name
    );
    let signing_in = match scenario {
        Scenario::Morning(o) => Some(morning::prepare(&run, &chosen, o.sign_in_share).await?),
        _ => None,
    };
    let people = scenarios::people(&run, &chosen).await?;
    let owner = match owner {
        Some(owner) => {
            let token = base.db.sessions(&[owner.id]).await?.remove(0);
            let index = u32::try_from(chosen.len())?;
            Some(run.person(index, owner, token))
        }
        None => None,
    };

    let log_start = server_log.and_then(|path| std::fs::metadata(path).ok().map(|m| m.len()));
    let before = base.db.counters().await?;
    let cpu_before = match server_pid {
        Some(pid) => monitor::process(pid).await.map(|(_, cpu)| cpu),
        None => None,
    };
    let (stop_sampling, sampling) = watch::channel(false);
    let sampler = tokio::spawn(monitor::sample(base.db.clone(), server_pid, sampling));
    let started = Instant::now();

    let notes = match scenario {
        Scenario::Morning(o) => {
            let signing_in = signing_in.expect("prepared for the morning rush");
            morning::run(run.clone(), people, o, signing_in).await
        }
        Scenario::Steady(o) => steady::run(run.clone(), people, o).await,
        Scenario::Announce(o) => {
            announce::run(run.clone(), people, owner.expect("an owner"), o).await
        }
        Scenario::BigGroup(o) => big_group::run(run.clone(), people, o).await,
    };
    let seconds = started.elapsed().as_secs_f64();
    // Let the last events arrive, then close every socket.
    tokio::time::sleep(Duration::from_secs(3)).await;
    let _ = run.stop.send(true);
    tokio::time::sleep(Duration::from_secs(2)).await;
    let _ = stop_sampling.send(true);
    let (samples, waits) = sampler.await.unwrap_or_default();
    let after = base.db.counters().await?;
    let log = match (server_log, log_start) {
        (Some(path), Some(start)) => {
            let text = std::fs::read(path).unwrap_or_default();
            let start = usize::try_from(start).unwrap_or(0).min(text.len());
            Some(LogCounts::of(&String::from_utf8_lossy(&text[start..])))
        }
        _ => None,
    };
    let mut waits: Vec<_> = waits.into_iter().collect();
    waits.sort_by_key(|wait| std::cmp::Reverse(wait.1));
    let waits: Vec<Value> = waits
        .into_iter()
        .take(12)
        .map(|((lock, waiting, blocker), samples)| {
            json!({"lock": lock, "waiting": waiting, "behind": blocker, "samples": samples})
        })
        .collect();
    let notes = json!({ "scenario": notes, "lockWaits": waits });
    Ok((
        notes,
        monitor::Peaks::of(&samples, cpu_before),
        before.delta(&after),
        seconds,
        log,
        run.deliveries.summary(),
        base.metrics.summary(),
    ))
}

/// Runs `work` unless Ctrl-C or SIGTERM comes first: then every virtual person stops sending
/// (and sockets stop reopening), requests on their way get a moment to land, and it returns
/// `None`. Either way the caller puts the database back with [`Scratch::clean_up`].
async fn unless_interrupted<T>(work: impl Future<Output = T>) -> Option<T> {
    tokio::select! {
        done = work => Some(done),
        signal = interrupted() => {
            eprintln!("{signal}: stopping everyone, then putting back what the run changed");
            http::stop_everyone();
            tokio::time::sleep(Duration::from_secs(2)).await;
            None
        }
    }
}

/// Waits for Ctrl-C or SIGTERM, and says which. Never, if neither can be listened for.
async fn interrupted() -> &'static str {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                Ok(()) = tokio::signal::ctrl_c() => return "interrupted",
                _ = terminate.recv() => return "terminated",
            }
        }
    }
    if tokio::signal::ctrl_c().await.is_err() {
        std::future::pending::<()>().await;
    }
    "interrupted"
}

/// Checks that the server at `target` uses the database the tool writes to: it must know the
/// session the tool just made there.
async fn same_database(target: &Arc<Target>, token: &str, database: &str) -> anyhow::Result<()> {
    let http = Http::new(
        target.clone(),
        Arc::new(Metrics::default()),
        "10.255.0.4",
        Some(token),
    );
    let reply = http
        .get("GET /auth/session", "/auth/session")
        .await
        .with_context(|| format!("the server at {} doesn't answer", target.authority))?;
    match reply.status {
        200 => Ok(()),
        401 => bail!(
            "the server at {} doesn't know the session the tool made in the database {database:?}, \
             so it uses another database: point --base-url at the server whose \
             BEACON_DATABASE_URL is the tool's DATABASE_URL",
            target.authority
        ),
        status => bail!(
            "the server at {} answered GET /api/v1/auth/session with {status}",
            target.authority
        ),
    }
}

/// First-run setup (if needed) and sample data (if there's none), through the API.
async fn setup(
    target: Arc<Target>,
    db: &Scratch,
    token: Option<&str>,
    people: u32,
) -> anyhow::Result<()> {
    let metrics = Arc::new(Metrics::default());
    let anonymous = Http::new(target.clone(), metrics.clone(), "10.255.0.2", None);
    let status = anonymous
        .get("GET /setup", "/setup")
        .await
        .and_then(|r| r.json())
        .context("the server didn't answer GET /setup")?;
    if status["needsSetup"] == true {
        let token = token.context(
            "the server isn't set up: pass --setup-token from its log (or `beacon-server \
             setup-token`)",
        )?;
        // Nobody signs in with it: the tool makes the owner's sessions itself.
        let (password, _) = db::new_token();
        let reply = anonymous
            .post(
                "POST /setup",
                "/setup",
                &json!({
                    "setupToken": token,
                    "orgName": "Hadar Load Test",
                    "owner": {
                        "email": "load-owner@example.test",
                        "displayName": "Load Owner",
                        "password": password,
                    },
                    "client": "mobile",
                }),
            )
            .await
            .context("POST /setup failed")?;
        if !reply.ok() {
            bail!(
                "setup answered {}: {}",
                reply.status,
                String::from_utf8_lossy(&reply.body)
            );
        }
        eprintln!("set up, with the owner load-owner@example.test");
    }
    let owner = db
        .org_owner()
        .await?
        .context("there's no owner to add sample data as")?;
    let session = db.sessions(&[owner]).await?.remove(0);
    same_database(&target, &session, &db.name).await?;
    let http = Http::new(target, metrics, "10.255.0.3", Some(&session));
    let state = http
        .get("GET /admin/sample-data", "/admin/sample-data")
        .await
        .and_then(|r| r.json())
        .context("GET /admin/sample-data failed: is BEACON_SAMPLE_DATA=on?")?;
    if state["state"] == "ready" {
        eprintln!("sample data is there already: {}", state["counts"]);
    } else {
        let reply = http
            .post(
                "POST /admin/sample-data",
                "/admin/sample-data",
                &json!({ "people": people }),
            )
            .await
            .context("POST /admin/sample-data failed")?;
        if !reply.ok() {
            bail!(
                "adding sample data answered {}: {}",
                reply.status,
                String::from_utf8_lossy(&reply.body)
            );
        }
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let state = http
                .get("GET /admin/sample-data", "/admin/sample-data")
                .await
                .and_then(|r| r.json())
                .unwrap_or_default();
            match state["state"].as_str() {
                Some("ready") => {
                    eprintln!("sample data added: {}", state["counts"]);
                    break;
                }
                Some("failed") => bail!("adding sample data failed: {}", state["message"]),
                _ => {}
            }
        }
    }
    eprintln!("ready");
    Ok(())
}
