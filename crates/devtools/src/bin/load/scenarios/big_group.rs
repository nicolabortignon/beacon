//! (d) A big group: a closed group of a couple of thousand members, many of them online. A member
//! posts every few seconds; each post draws reactions, comments and refreshes within half a
//! minute, so one post takes several writes a second.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use serde_json::{Value, json};
use tokio::time::Instant;
use uuid::Uuid;

use super::{Dice, Person, Run, publish_post, until_ready, uuid_of};
use crate::db::{Org, Scratch};
use crate::http::{Http, Target};
use crate::metrics::Metrics;
use crate::realtime::Timed;

/// The group the scenario makes, and finds again on later runs.
pub const GROUP_NAME: &str = "Load test: big group";

#[derive(Debug, Clone, clap::Args)]
pub struct Options {
    /// Members of the group (sample people), when the tool makes it.
    #[arg(long, default_value_t = 2200)]
    pub members: usize,
    /// Members online, each with a socket.
    #[arg(long, default_value_t = 600)]
    pub people: usize,
    /// Seconds of posting.
    #[arg(long, default_value_t = 300)]
    pub duration: u64,
    /// Seconds between new posts.
    #[arg(long, default_value_t = 10)]
    pub every: u64,
    /// The share of those online who react to each new post.
    #[arg(long, default_value_t = 0.10)]
    pub react_share: f64,
    /// The share who comment on each new post.
    #[arg(long, default_value_t = 0.03)]
    pub comment_share: f64,
    /// The share who refresh the group's page after each new post.
    #[arg(long, default_value_t = 0.2)]
    pub refresh_share: f64,
}

/// Makes the group through the API as the owner, if it isn't there yet: closed, with `members`
/// sample people added 50 at a time (paced under the `Membership` limit, 60 a minute).
pub async fn prepare(
    target: Arc<Target>,
    db: &Scratch,
    org: &Org,
    members: usize,
    dice: &mut Dice,
) -> anyhow::Result<()> {
    if org.group_named(GROUP_NAME).is_some() {
        return Ok(());
    }
    let owner = org.owner.as_ref().context("there's no owner")?;
    let token = db.sessions(&[owner.id]).await?.remove(0);
    // Its own metrics: setting up isn't part of the results.
    let http = Http::new(
        target,
        Arc::new(Metrics::default()),
        "10.255.0.1",
        Some(&token),
    );
    let created = http
        .post(
            "POST /groups",
            "/groups",
            &json!({
                "name": GROUP_NAME,
                "privacy": "closed",
                "description": "Made by the load test (docs/ops/load-test.md).",
            }),
        )
        .await
        .context("creating the group failed")?;
    let Some(group) = created.json().and_then(|g| uuid_of(&g["id"])) else {
        bail!("creating the group answered {}", created.status);
    };
    let mut people: Vec<Uuid> = org.people.iter().map(|p| p.id).collect();
    dice.shuffle(&mut people);
    people.truncate(members);
    eprintln!("adding {} members to {GROUP_NAME:?}…", people.len());
    for chunk in people.chunks(50) {
        let reply = http
            .post(
                "POST /groups/{id}/members",
                &format!("/groups/{group}/members"),
                &json!({ "userIds": chunk }),
            )
            .await
            .context("adding members failed")?;
        if !reply.ok() {
            bail!(
                "adding members answered {}: {}",
                reply.status,
                String::from_utf8_lossy(&reply.body)
            );
        }
        tokio::time::sleep(Duration::from_millis(1_100)).await;
    }
    Ok(())
}

/// Up to `n` of the group's sample members, at random.
pub fn choose(org: &Org, n: usize, dice: &mut Dice) -> Vec<crate::db::Person> {
    let Some(group) = org.group_named(GROUP_NAME) else {
        return Vec::new();
    };
    let members: std::collections::HashSet<Uuid> = org
        .members
        .get(&group.id)
        .into_iter()
        .flatten()
        .copied()
        .collect();
    let mut chosen: Vec<_> = org
        .people
        .iter()
        .filter(|p| members.contains(&p.id))
        .cloned()
        .collect();
    dice.shuffle(&mut chosen);
    chosen.truncate(n);
    chosen
}

pub async fn run(run: Arc<Run>, people: Vec<Person>, options: &Options) -> Value {
    let Some(group) = run.org.group_named(GROUP_NAME).map(|g| g.id) else {
        return json!({ "error": "no big group" });
    };
    let members = run.org.members.get(&group).map_or(0, Vec::len);
    let n = people.len();
    let posters: Vec<(u32, Http)> = people.iter().map(|p| (p.index, p.http.clone())).collect();
    let started = Instant::now();
    // Room after the last post for the reactions and comments it draws.
    let end = started + Duration::from_secs(60 + options.duration + 40);
    let mut tasks = Vec::new();
    for (i, person) in people.into_iter().enumerate() {
        let arrives = started + Duration::from_secs(60).mul_f64(i as f64 / n.max(1) as f64);
        let run = run.clone();
        let options = options.clone();
        tasks.push(tokio::spawn(async move {
            tokio::time::sleep_until(arrives).await;
            member(&run, person, group, &options, end).await;
        }));
    }
    let ready = until_ready(&run, n, Duration::from_secs(90)).await;
    // Posting, from a random member each time.
    let mut dice = Dice::new(run.seed ^ 0xB16_6409);
    let mut posts = 0;
    let posting_ends = Instant::now() + Duration::from_secs(options.duration);
    while Instant::now() < posting_ends {
        if let Some((author, http)) = dice.pick(&posters) {
            let body = format!(
                "Update {} from the load test: the new build is on staging. Shout if anything looks \
                 off, and thanks to everyone who tested it last week.",
                posts + 1
            );
            if publish_post(&run, http, *author, group, &body)
                .await
                .is_some()
            {
                posts += 1;
            }
        }
        tokio::time::sleep(Duration::from_secs_f64(options.every as f64 * run.pace)).await;
    }
    for task in tasks {
        let _ = task.await;
    }
    json!({
        "groupMembers": members,
        "online": n,
        "socketsReadyBeforePosting": ready,
        "posts": posts,
        "everySeconds": options.every as f64 * run.pace,
        "reactShare": options.react_share,
        "commentShare": options.comment_share,
        "refreshShare": options.refresh_share,
    })
}

async fn member(run: &Run, mut p: Person, group: Uuid, options: &Options, end: Instant) {
    let (_socket, events) = run.connect(&p, true);
    let mut events = events.expect("listening");
    p.group_page(group).await;
    loop {
        let received = tokio::select! {
            received = events.recv() => received,
            () = tokio::time::sleep_until(end) => None,
        };
        let Some(received) = received else { break };
        if received.kind != Timed::PostCreated || received.data["groupId"] != json!(group) {
            continue;
        }
        let post = received.id;
        let reacts = p.dice.chance(options.react_share);
        let comments = p.dice.chance(options.comment_share);
        let refreshes = p.dice.chance(options.refresh_share);
        let lists_members = p.dice.chance(0.01);
        if !(reacts || comments || refreshes || lists_members) {
            continue;
        }
        p.think(0.0, 30.0).await;
        if refreshes {
            p.group_page(group).await;
        }
        if reacts || comments {
            p.open_post(post).await;
        }
        if reacts {
            p.react(post).await;
        }
        if comments {
            p.think(5.0, 20.0).await;
            p.comment(run, post, group).await;
        }
        if lists_members {
            p.http
                .get(
                    "GET /groups/{id}/members",
                    &format!("/groups/{group}/members?limit=50"),
                )
                .await;
        }
    }
}
