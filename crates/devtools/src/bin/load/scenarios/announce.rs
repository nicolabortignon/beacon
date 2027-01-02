//! (c) An announcement to everyone: many people online, the owner posts in the company group and
//! publishes it as an announcement; within a minute most open it and acknowledge, some react.

use std::sync::Arc;
use std::time::{Duration, Instant};

use hyper::Method;
use serde_json::{Value, json};

use super::{Person, Run, publish_post, until_ready, uuid_of};
use crate::realtime::Timed;

#[derive(Debug, Clone, clap::Args)]
pub struct Options {
    /// People online, each with a socket.
    #[arg(long, default_value_t = 1500)]
    pub people: usize,
    /// Seconds over which their sockets open.
    #[arg(long, default_value_t = 60)]
    pub connect_ramp: u64,
    /// Announcements, one after another.
    #[arg(long, default_value_t = 3)]
    pub rounds: usize,
    /// Seconds people take to respond to each.
    #[arg(long, default_value_t = 60)]
    pub window: u64,
    /// The share who open and acknowledge it.
    #[arg(long, default_value_t = 0.6)]
    pub acknowledge_share: f64,
    /// The share who react to it.
    #[arg(long, default_value_t = 0.2)]
    pub react_share: f64,
}

pub async fn run(run: Arc<Run>, people: Vec<Person>, owner: Person, options: &Options) -> Value {
    let company = run.org.company().map(|g| g.id);
    let Some(company) = company else {
        return json!({ "error": "no company group" });
    };
    // Everyone online first, the owner too (watching the acknowledgements come in).
    let n = people.len().max(1);
    let ramp = Duration::from_secs(options.connect_ramp);
    let started = Instant::now();
    for (i, person) in people.iter().enumerate() {
        let at = started + ramp.mul_f64(i as f64 / n as f64);
        tokio::time::sleep_until(at.into()).await;
        let _ = run.connect(person, false);
    }
    let _ = run.connect(&owner, false);
    let ready = until_ready(&run, people.len() + 1, Duration::from_secs(60)).await;
    tokio::time::sleep(Duration::from_secs(5)).await;

    let mut people = people;
    let mut rounds = Vec::new();
    for round in 1..=options.rounds {
        let body = format!(
            "**Announcement {round} from the load test.** The office is closed on Friday for the \
             move; everything else carries on as usual. Questions to your manager, please."
        );
        let Some(post) = publish_post(&run, &owner.http, owner.index, company, &body).await else {
            rounds.push(json!({ "round": round, "error": "the post failed" }));
            continue;
        };
        let audience = run
            .deliveries
            .audience(run.readers_of(company), owner.index);
        let sent = Instant::now();
        let published = owner
            .http
            .post(
                "POST /announcements",
                "/announcements",
                &json!({ "postId": post, "title": format!("Load test announcement {round}"), "requiresAcknowledgement": true }),
            )
            .await;
        let Some(announcement) = published
            .and_then(|r| r.json())
            .and_then(|a| uuid_of(&a["id"]))
        else {
            rounds.push(json!({ "round": round, "error": "publishing failed" }));
            continue;
        };
        let reached = audience.len();
        run.deliveries
            .expect(Timed::AnnouncementPublished, announcement, sent, audience);

        let window = Duration::from_secs_f64(options.window as f64 * run.pace);
        let mut tasks = Vec::new();
        for mut p in people {
            let acknowledges = p.dice.chance(options.acknowledge_share);
            let reacts = p.dice.chance(options.react_share);
            let wait = window.mul_f64(p.dice.between(0.0, 1.0));
            tasks.push(tokio::spawn(async move {
                if acknowledges || reacts {
                    tokio::time::sleep(wait).await;
                }
                if acknowledges {
                    let h = p.http.clone();
                    h.get("GET /announcements/pending", "/announcements/pending")
                        .await;
                    p.open_post(post).await;
                    h.send(
                        "POST /announcements/{id}/acknowledge",
                        Method::POST,
                        &format!("/announcements/{announcement}/acknowledge"),
                        None,
                    )
                    .await;
                }
                if reacts {
                    p.react(post).await;
                }
                p
            }));
        }
        people = Vec::with_capacity(tasks.len());
        for task in tasks {
            if let Ok(p) = task.await {
                people.push(p);
            }
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
        owner
            .http
            .send(
                "POST /announcements/{id}/end",
                Method::POST,
                &format!("/announcements/{announcement}/end"),
                None,
            )
            .await;
        rounds.push(json!({ "round": round, "socketsExpected": reached }));
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
    json!({
        "people": n,
        "socketsReadyBeforeTheFirst": ready,
        "rounds": rounds,
        "windowSeconds": options.window as f64 * run.pace,
        "acknowledgeShare": options.acknowledge_share,
        "reactShare": options.react_share,
    })
}
