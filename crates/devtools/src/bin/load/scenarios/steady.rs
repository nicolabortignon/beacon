//! (b) A steady day: a few hundred people online at once, each with a socket, reading, reacting,
//! commenting, posting now and then, chatting (and reading what arrives), searching.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::Instant;

use super::{Person, Run};
use crate::realtime::Timed;

#[derive(Debug, Clone, clap::Args)]
pub struct Options {
    /// People online at once.
    #[arg(long, default_value_t = 300)]
    pub people: usize,
    /// Seconds the day lasts, from the first arrival.
    #[arg(long, default_value_t = 600)]
    pub duration: u64,
    /// Seconds over which people come online.
    #[arg(long, default_value_t = 60)]
    pub ramp: u64,
    /// Mean seconds between one person's actions (exponentially distributed).
    #[arg(long, default_value_t = 10.0)]
    pub think: f64,
}

/// What people do, with relative weights.
#[derive(Debug, Clone, Copy)]
enum Action {
    Feed,
    OpenPost,
    React,
    Comment,
    Post,
    SendMessage,
    ReadChat,
    Search,
    Typeahead,
    Notifications,
    Group,
    Directory,
}

const MIX: [(Action, u32); 12] = [
    (Action::Feed, 22),
    (Action::OpenPost, 15),
    (Action::React, 10),
    (Action::Comment, 4),
    (Action::Post, 1),
    (Action::SendMessage, 12),
    (Action::ReadChat, 8),
    (Action::Search, 6),
    (Action::Typeahead, 8),
    (Action::Notifications, 6),
    (Action::Group, 5),
    (Action::Directory, 3),
];

pub async fn run(run: Arc<Run>, people: Vec<Person>, options: &Options) -> Value {
    let started = Instant::now();
    let n = people.len().max(1);
    let ramp = Duration::from_secs(options.ramp);
    let end = started + Duration::from_secs(options.duration);
    let mut tasks = Vec::new();
    for (i, person) in people.into_iter().enumerate() {
        let arrives = started + ramp.mul_f64(i as f64 / n as f64);
        let run = run.clone();
        let think = options.think;
        tasks.push(tokio::spawn(async move {
            tokio::time::sleep_until(arrives).await;
            day(&run, person, think, end).await;
        }));
    }
    for task in tasks {
        let _ = task.await;
    }
    json!({
        "people": n,
        "durationSeconds": options.duration,
        "rampSeconds": options.ramp,
        "meanThinkSeconds": options.think * run.pace,
        "mix": MIX.iter().map(|(a, w)| json!({"action": format!("{a:?}"), "weight": w})).collect::<Vec<_>>(),
    })
}

async fn day(run: &Run, mut p: Person, think: f64, end: Instant) {
    let (_socket, events) = run.connect(&p, true);
    let mut events = events.expect("listening");
    p.open_home().await;
    let mine = run
        .org
        .conversations_of
        .get(&p.user.id)
        .cloned()
        .unwrap_or_default();
    let postable: Vec<_> = run
        .org
        .groups_of
        .get(&p.user.id)
        .into_iter()
        .flatten()
        .filter(|g| {
            run.org
                .groups
                .iter()
                .any(|group| group.id == **g && group.members_may_post && !group.is_company)
        })
        .copied()
        .collect();
    let groups = run
        .org
        .groups_of
        .get(&p.user.id)
        .cloned()
        .unwrap_or_default();
    let weights: Vec<u32> = MIX.iter().map(|(_, w)| *w).collect();
    let total: u32 = weights.iter().sum();
    let mut next = Instant::now() + pause(&mut p, think, run.pace);
    // Cleared if the socket gives up: they carry on without it.
    let mut listening = true;
    while Instant::now() < end {
        tokio::select! {
            received = events.recv(), if listening => {
                let Some(received) = received else {
                    listening = false;
                    continue;
                };
                // A message in one of their conversations: with chat open, it's read soon.
                if received.kind == Timed::MessageCreated
                    && p.dice.chance(0.5)
                    && let Some(conversation) = super::uuid_of(&received.data["conversationId"])
                {
                    p.think(1.0, 3.0).await;
                    p.mark_read(conversation).await;
                }
            }
            () = tokio::time::sleep_until(next.min(end)) => {
                if Instant::now() >= end {
                    break;
                }
                let mut roll = u32::try_from(p.dice.below(total as usize)).unwrap_or(0);
                let mut action = MIX[0].0;
                for (candidate, weight) in MIX {
                    if roll < weight {
                        action = candidate;
                        break;
                    }
                    roll -= weight;
                }
                act(run, &mut p, action, &mine, &postable, &groups).await;
                next = Instant::now() + pause(&mut p, think, run.pace);
            }
        }
    }
}

fn pause(p: &mut Person, think: f64, pace: f64) -> Duration {
    Duration::from_secs_f64(p.dice.exponential(think).min(think * 6.0) * pace)
}

async fn act(
    run: &Run,
    p: &mut Person,
    action: Action,
    conversations: &[uuid::Uuid],
    postable: &[uuid::Uuid],
    groups: &[uuid::Uuid],
) {
    match action {
        Action::Feed => {
            p.refresh_feed().await;
        }
        Action::OpenPost => {
            if let Some((post, _)) = p.a_post() {
                p.open_post(post).await;
            }
        }
        Action::React => {
            if let Some((post, _)) = p.a_post() {
                p.react(post).await;
            }
        }
        Action::Comment => {
            if let Some((post, group)) = p.a_post() {
                p.comment(run, post, group).await;
            }
        }
        Action::Post => {
            if let Some(&group) = p.dice.pick(postable) {
                p.post_in(run, group).await;
            }
        }
        Action::SendMessage => {
            if let Some(&conversation) = p.dice.pick(conversations) {
                p.send_message(run, conversation).await;
            }
        }
        Action::ReadChat => {
            let conversation = p.dice.pick(conversations).copied();
            p.read_chat(conversation).await;
        }
        Action::Search => p.search().await,
        Action::Typeahead => p.typeahead(&run.org.people).await,
        Action::Notifications => {
            let mark = p.dice.chance(0.3);
            p.notifications(mark).await;
        }
        Action::Group => {
            if let Some(&group) = p.dice.pick(groups) {
                p.group_page(group).await;
            }
        }
        Action::Directory => p.directory(&run.org.people).await,
    }
}
