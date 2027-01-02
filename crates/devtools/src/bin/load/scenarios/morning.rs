//! (a) The morning rush: people arrive evenly over a few minutes, some signing in with a
//! password, open Home, scroll, read notifications and a few posts, react and comment a little,
//! glance at chat, and keep Beacon open.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::Instant;

use super::{Person, Run};
use crate::db;

#[derive(Debug, Clone, clap::Args)]
pub struct Options {
    /// People arriving.
    #[arg(long, default_value_t = 600)]
    pub people: usize,
    /// Seconds over which they arrive.
    #[arg(long, default_value_t = 300)]
    pub ramp: u64,
    /// Seconds everyone stays online after the last arrival.
    #[arg(long, default_value_t = 60)]
    pub tail: u64,
    /// The share who sign in with a password; the rest have yesterday's session.
    #[arg(long, default_value_t = 0.25)]
    pub sign_in_share: f64,
}

/// The password the tool gives people who sign in (only in the scratch database).
const PASSWORD: &str = "hadar load test: correct horse battery staple";

/// Gives the first `share` of `chosen` a password. Returns how many.
pub async fn prepare(run: &Run, chosen: &[db::Person], share: f64) -> anyhow::Result<usize> {
    let count = ((chosen.len() as f64) * share.clamp(0.0, 1.0)).round() as usize;
    if count > 0 {
        let hash = tokio::task::spawn_blocking(|| db::password_hash(PASSWORD)).await??;
        let ids: Vec<_> = chosen[..count].iter().map(|p| p.id).collect();
        run.db.passwords(&ids, &hash).await?;
    }
    Ok(count)
}

pub async fn run(
    run: Arc<Run>,
    people: Vec<Person>,
    options: &Options,
    signing_in: usize,
) -> Value {
    let started = Instant::now();
    let n = people.len().max(1);
    let ramp = Duration::from_secs(options.ramp);
    let end = started + ramp + Duration::from_secs(options.tail);
    let mut tasks = Vec::new();
    for (i, person) in people.into_iter().enumerate() {
        let arrives = started + ramp.mul_f64(i as f64 / n as f64);
        let signs_in = i < signing_in;
        let run = run.clone();
        tasks.push(tokio::spawn(async move {
            tokio::time::sleep_until(arrives).await;
            arrive(&run, person, signs_in).await;
            tokio::time::sleep_until(end).await;
        }));
    }
    for task in tasks {
        let _ = task.await;
    }
    json!({
        "people": n,
        "rampSeconds": options.ramp,
        "tailSeconds": options.tail,
        "signingIn": signing_in,
    })
}

async fn arrive(run: &Run, mut p: Person, signs_in: bool) {
    if signs_in {
        let reply = p
            .http
            .post(
                "POST /auth/login",
                "/auth/login",
                &json!({ "email": p.user.email, "password": PASSWORD, "client": "mobile" }),
            )
            .await;
        let Some(token) = reply
            .and_then(|r| r.json())
            .and_then(|auth| auth["token"].as_str().map(str::to_owned))
        else {
            return;
        };
        p.http.set_token(&token);
        p.token = token;
    }
    // The socket stays open until the run stops it.
    let _ = run.connect(&p, false);
    let cursor = p.open_home().await;
    p.think(3.0, 8.0).await;
    if let Some(cursor) = cursor {
        let next = p.feed_page(&cursor).await;
        p.think(3.0, 8.0).await;
        if p.dice.chance(0.5)
            && let Some(next) = next
        {
            p.feed_page(&next).await;
            p.think(3.0, 8.0).await;
        }
    }
    let mark = p.dice.chance(0.3);
    p.notifications(mark).await;
    p.think(2.0, 5.0).await;
    let opens = 2 + p.dice.below(2);
    for _ in 0..opens {
        let Some((post, group)) = p.a_post() else {
            break;
        };
        p.open_post(post).await;
        p.think(5.0, 15.0).await;
        if p.dice.chance(0.3) {
            p.react(post).await;
        }
        if p.dice.chance(0.1) {
            p.comment(run, post, group).await;
        }
        p.think(2.0, 6.0).await;
    }
    if p.dice.chance(0.2) {
        p.read_chat(None).await;
    }
}
