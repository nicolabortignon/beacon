//! What virtual people do: the pieces every scenario shares (opening Home, reading a post,
//! chatting, searching), and the scenarios themselves.

pub mod announce;
pub mod big_group;
pub mod morning;
pub mod steady;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rand::rngs::Xoshiro256PlusPlus;
use rand::{RngExt, SeedableRng};
use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::db::{self, Org, Scratch};
use crate::http::{Http, Target};
use crate::metrics::Metrics;
use crate::realtime::{self, Deliveries, Received, Timed};

/// What every run starts from.
#[derive(Clone)]
pub struct Base {
    pub target: Arc<Target>,
    pub metrics: Arc<Metrics>,
    pub db: Arc<Scratch>,
    pub pace: f64,
    pub seed: u64,
    /// Whether people open sockets (off to measure what realtime costs).
    pub realtime: bool,
}

/// Everything a run's virtual people share.
pub struct Run {
    pub target: Arc<Target>,
    pub metrics: Arc<Metrics>,
    pub deliveries: Arc<Deliveries>,
    pub org: Arc<Org>,
    pub db: Arc<Scratch>,
    /// Turned true at the end, closing every socket.
    pub stop: watch::Sender<bool>,
    /// Think times are multiplied by this: 0.5 is twice the pace.
    pub pace: f64,
    pub seed: u64,
    /// Each virtual person by user ID.
    pub index_of: HashMap<Uuid, u32>,
    /// Whether people open sockets.
    pub realtime: bool,
}

impl Run {
    /// A run for `chosen` (virtual people numbered from 0 in that order) and, when the scenario
    /// needs them, the owner (numbered last).
    pub fn new(
        base: Base,
        org: Arc<Org>,
        chosen: &[db::Person],
        owner: Option<&db::Person>,
    ) -> Self {
        let mut index_of: HashMap<Uuid, u32> = chosen
            .iter()
            .enumerate()
            .map(|(i, p)| (p.id, u32::try_from(i).expect("fewer people")))
            .collect();
        if let Some(owner) = owner {
            index_of.insert(owner.id, u32::try_from(chosen.len()).expect("fewer people"));
        }
        let (stop, _) = watch::channel(false);
        Self {
            deliveries: Arc::new(Deliveries::new(index_of.len())),
            target: base.target,
            metrics: base.metrics,
            db: base.db,
            org,
            stop,
            pace: base.pace,
            seed: base.seed,
            index_of,
            realtime: base.realtime,
        }
    }

    /// The virtual people among `users`.
    pub fn people_among<'a>(&'a self, users: &'a [Uuid]) -> impl Iterator<Item = u32> + 'a {
        users
            .iter()
            .filter_map(|user| self.index_of.get(user).copied())
    }

    /// The virtual people who can read `group`'s posts: everyone for an open group, else its
    /// members.
    pub fn readers_of(&self, group: Uuid) -> Vec<u32> {
        if self.org.groups.iter().any(|g| g.id == group && g.open) {
            return self.index_of.values().copied().collect();
        }
        self.org
            .members
            .get(&group)
            .map(|members| self.people_among(members).collect())
            .unwrap_or_default()
    }

    /// The virtual people in `conversation`.
    pub fn talkers_in(&self, conversation: Uuid) -> Vec<u32> {
        self.org
            .conversation_members
            .get(&conversation)
            .map(|members| self.people_among(members).collect())
            .unwrap_or_default()
    }

    /// Opens `person`'s socket in the background; its events go to the returned receiver if
    /// `listen`.
    pub fn connect(
        &self,
        person: &Person,
        listen: bool,
    ) -> (JoinHandle<()>, Option<mpsc::Receiver<Received>>) {
        let (events, receiver) = if listen {
            let (tx, rx) = mpsc::channel(64);
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };
        if !self.realtime {
            // No socket: the receiver's sender is dropped, so it ends at once.
            return (tokio::spawn(async {}), receiver);
        }
        let handle = tokio::spawn(realtime::hold(
            self.target.clone(),
            person.token.clone(),
            person.address.clone(),
            person.index,
            self.deliveries.clone(),
            events,
            self.stop.subscribe(),
        ));
        (handle, receiver)
    }

    pub fn person(&self, index: u32, user: db::Person, token: String) -> Person {
        let address = address(index);
        Person {
            index,
            http: Http::new(
                self.target.clone(),
                self.metrics.clone(),
                &address,
                Some(&token),
            ),
            address,
            token,
            user,
            dice: Dice::new(self.seed ^ (u64::from(index) + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15)),
            posts: Vec::new(),
            pace: self.pace,
        }
    }
}

/// `10.x.y.z` for virtual person `index`: everyone comes from their own address, as they would
/// through a reverse proxy.
pub fn address(index: u32) -> String {
    let n = index + 1;
    format!("10.{}.{}.{}", (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff)
}

/// Seeded randomness.
pub struct Dice(Xoshiro256PlusPlus);

impl Dice {
    pub fn new(seed: u64) -> Self {
        Self(Xoshiro256PlusPlus::seed_from_u64(seed))
    }

    pub fn below(&mut self, n: usize) -> usize {
        self.0.random_range(0..n.max(1))
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.0.random_bool(p.clamp(0.0, 1.0))
    }

    pub fn between(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.0.random::<f64>()
    }

    /// Exponentially distributed, `mean` on average.
    pub fn exponential(&mut self, mean: f64) -> f64 {
        -(1.0 - self.0.random::<f64>()).ln() * mean
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> Option<&'a T> {
        (!items.is_empty()).then(|| &items[self.below(items.len())])
    }

    /// `items` in a random order.
    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            items.swap(i, self.below(i + 1));
        }
    }
}

/// A virtual person.
pub struct Person {
    pub index: u32,
    pub user: db::Person,
    pub address: String,
    pub token: String,
    pub http: Http,
    pub dice: Dice,
    /// Posts they've seen in a feed, and their groups, newest last.
    pub posts: Vec<(Uuid, Uuid)>,
    pace: f64,
}

const REACTIONS: [&str; 7] = [
    "like",
    "love",
    "celebrate",
    "thanks",
    "insightful",
    "funny",
    "sad",
];

const SENTENCES: [&str; 12] = [
    "Thanks for sharing, this is really useful.",
    "Great work, everyone involved.",
    "Could we go over this at Thursday's stand-up?",
    "I've added a few notes to the doc.",
    "Congratulations to the whole team!",
    "Does anyone know who owns this now?",
    "Looks good to me. Let's ship it.",
    "Agreed, and the numbers back it up.",
    "I'll be in the office on Wednesday if anyone wants to pair on it.",
    "Lunch at 12:30 in the usual place?",
    "Just pushed the fix, it should be live after the next release.",
    "Can you send me the slides afterwards?",
];

/// Words people search for, from what sample posts talk about.
const SEARCHES: [&str; 14] = [
    "welcome", "results", "benefits", "security", "planning", "hiring", "running", "offsite",
    "release", "customer", "kudos", "roadmap", "lunch", "office",
];

impl Person {
    /// Waits `low` to `high` seconds, times the run's pace.
    pub async fn think(&mut self, low: f64, high: f64) {
        let seconds = self.dice.between(low, high) * self.pace;
        tokio::time::sleep(Duration::from_secs_f64(seconds)).await;
    }

    pub fn sentence(&mut self) -> String {
        let a = self.dice.below(SENTENCES.len());
        let b = self.dice.below(SENTENCES.len());
        format!("{} {}", SENTENCES[a], SENTENCES[b])
    }

    fn remember(&mut self, page: &Value) -> Option<String> {
        for item in page["items"].as_array().into_iter().flatten() {
            if let (Some(post), Some(group)) = (uuid_of(&item["id"]), uuid_of(&item["group"]["id"]))
            {
                self.posts.push((post, group));
            }
        }
        if self.posts.len() > 200 {
            self.posts.drain(..100);
        }
        page["nextCursor"].as_str().map(str::to_owned)
    }

    /// Opens Home as the web app does: its queries at once (the socket is the scenario's), then
    /// reports the posts shown as seen and moves the feed marker. Returns the next page's cursor.
    pub async fn open_home(&mut self) -> Option<String> {
        let h = self.http.clone();
        let (_, _, _, _, feed, _) = tokio::join!(
            h.get("GET /auth/session", "/auth/session"),
            h.get("GET /me/preferences", "/me/preferences"),
            h.get("GET /groups?scope=mine", "/groups?scope=mine"),
            h.get("GET /announcements/pending", "/announcements/pending"),
            h.get("GET /feed", "/feed?limit=20"),
            h.get("GET /me/unread-counts", "/me/unread-counts"),
        );
        let page = feed.and_then(|reply| reply.json())?;
        let first: Vec<String> = page["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["id"].as_str().map(str::to_owned))
            .collect();
        let cursor = self.remember(&page);
        if let Some(newest) = first.first() {
            let shown: Vec<&String> = first.iter().take(10).collect();
            h.post(
                "POST /post-views",
                "/post-views",
                &json!({ "postIds": shown }),
            )
            .await;
            h.post(
                "POST /feed/seen",
                "/feed/seen",
                &json!({ "postId": newest }),
            )
            .await;
        }
        cursor
    }

    /// Scrolls to the feed's next page, reporting what it shows as seen. Returns the one after.
    pub async fn feed_page(&mut self, cursor: &str) -> Option<String> {
        let reply = self
            .http
            .get("GET /feed", &format!("/feed?limit=20&cursor={cursor}"))
            .await?;
        let page = reply.json()?;
        let shown: Vec<String> = page["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["id"].as_str().map(str::to_owned))
            .take(10)
            .collect();
        if !shown.is_empty() {
            self.http
                .post(
                    "POST /post-views",
                    "/post-views",
                    &json!({ "postIds": shown }),
                )
                .await;
        }
        self.remember(&page)
    }

    /// Refreshes Home's feed and badges.
    pub async fn refresh_feed(&mut self) {
        let h = self.http.clone();
        let (feed, _) = tokio::join!(
            h.get("GET /feed", "/feed?limit=20"),
            h.get("GET /me/unread-counts", "/me/unread-counts"),
        );
        if let Some(page) = feed.and_then(|reply| reply.json()) {
            self.remember(&page);
        }
    }

    /// A post they've seen and its group, the newer more likely.
    pub fn a_post(&mut self) -> Option<(Uuid, Uuid)> {
        let n = self.posts.len();
        if n == 0 {
            return None;
        }
        let back = self.dice.below(n.min(20));
        Some(self.posts[n - 1 - back])
    }

    /// Opens a post: the post and its comments at once, then reports it seen.
    pub async fn open_post(&mut self, post: Uuid) {
        let h = self.http.clone();
        let (path, comments) = (
            format!("/posts/{post}"),
            format!("/posts/{post}/comments?limit=20"),
        );
        tokio::join!(
            h.get("GET /posts/{id}", &path),
            h.get("GET /posts/{id}/comments", &comments),
        );
        h.post(
            "POST /post-views",
            "/post-views",
            &json!({ "postIds": [post] }),
        )
        .await;
    }

    pub async fn react(&mut self, post: Uuid) {
        let reaction = REACTIONS[self.dice.below(REACTIONS.len())];
        self.http
            .put(
                "PUT /posts/{id}/reaction",
                &format!("/posts/{post}/reaction"),
                &json!({ "type": reaction }),
            )
            .await;
    }

    /// Comments on `post` in `group`, timing the `comment.created` event to the group's readers
    /// who are connected.
    pub async fn comment(&mut self, run: &Run, post: Uuid, group: Uuid) {
        let audience = run.deliveries.audience(run.readers_of(group), self.index);
        let body = self.sentence();
        let sent = Instant::now();
        let reply = self
            .http
            .post(
                "POST /posts/{id}/comments",
                &format!("/posts/{post}/comments"),
                &json!({ "body": body }),
            )
            .await;
        if let Some(id) = reply.and_then(|r| r.json()).and_then(|c| uuid_of(&c["id"])) {
            run.deliveries
                .expect(Timed::CommentCreated, id, sent, audience);
        }
    }

    /// Posts in `group`, timing the `post.created` event to its readers who are connected.
    pub async fn post_in(&mut self, run: &Run, group: Uuid) -> Option<Uuid> {
        let body = format!("{}\n\n{}", self.sentence(), self.sentence());
        publish_post(run, &self.http, self.index, group, &body).await
    }

    /// Sends a message in `conversation`, timing `message.created` to the others connected.
    pub async fn send_message(&mut self, run: &Run, conversation: Uuid) {
        let audience = run
            .deliveries
            .audience(run.talkers_in(conversation), self.index);
        let body = SENTENCES[self.dice.below(SENTENCES.len())];
        let sent = Instant::now();
        let reply = self
            .http
            .post(
                "POST /conversations/{id}/messages",
                &format!("/conversations/{conversation}/messages"),
                &json!({ "body": body }),
            )
            .await;
        if let Some(id) = reply.and_then(|r| r.json()).and_then(|m| uuid_of(&m["id"])) {
            run.deliveries
                .expect(Timed::MessageCreated, id, sent, audience);
        }
    }

    /// Opens chat: the list, then a conversation's messages, and marks it read.
    pub async fn read_chat(&mut self, conversation: Option<Uuid>) {
        let list = self
            .http
            .get("GET /conversations", "/conversations?limit=20")
            .await;
        let listed: Vec<Uuid> = list
            .and_then(|r| r.json())
            .map(|page| {
                page["items"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|c| uuid_of(&c["id"]))
                    .collect()
            })
            .unwrap_or_default();
        let Some(conversation) = conversation.or_else(|| self.dice.pick(&listed).copied()) else {
            return;
        };
        self.http
            .get(
                "GET /conversations/{id}/messages",
                &format!("/conversations/{conversation}/messages?limit=30"),
            )
            .await;
        self.mark_read(conversation).await;
    }

    pub async fn mark_read(&mut self, conversation: Uuid) {
        self.http
            .post(
                "POST /conversations/{id}/read",
                &format!("/conversations/{conversation}/read"),
                &json!({}),
            )
            .await;
    }

    pub async fn search(&mut self) {
        let q = SEARCHES[self.dice.below(SEARCHES.len())];
        self.http
            .get("GET /search", &format!("/search?q={q}"))
            .await;
    }

    /// Types a colleague's name in the search box: a request per letter, as the box asks after
    /// each keystroke settles.
    pub async fn typeahead(&mut self, names: &[db::Person]) {
        let Some(someone) = self.dice.pick(names) else {
            return;
        };
        let first: String = someone
            .name
            .chars()
            .filter(char::is_ascii_alphabetic)
            .take(4)
            .collect();
        for n in 1..=first.len().min(4) {
            let q = &first[..n];
            self.http
                .get(
                    "GET /search/typeahead",
                    &format!("/search/typeahead?q={q}&limit=8"),
                )
                .await;
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }

    pub async fn notifications(&mut self, mark_read: bool) {
        self.http
            .get("GET /me/notifications", "/me/notifications?limit=20")
            .await;
        if mark_read {
            self.http
                .post(
                    "POST /me/notifications/read",
                    "/me/notifications/read",
                    &json!({}),
                )
                .await;
        }
    }

    /// A group's page: the group and its posts at once.
    pub async fn group_page(&mut self, group: Uuid) {
        let h = self.http.clone();
        let (path, posts) = (
            format!("/groups/{group}"),
            format!("/groups/{group}/posts?limit=20"),
        );
        let (_, posts) = tokio::join!(
            h.get("GET /groups/{id}", &path),
            h.get("GET /groups/{id}/posts", &posts),
        );
        if let Some(page) = posts.and_then(|r| r.json()) {
            self.remember(&page);
        }
    }

    pub async fn directory(&mut self, names: &[db::Person]) {
        let Some(someone) = self.dice.pick(names) else {
            return;
        };
        let q: String = someone.name.chars().take(3).collect();
        self.http
            .get("GET /users?q=", &format!("/users?q={q}&limit=30"))
            .await;
    }
}

/// `author` posts `body` in `group` through `http`, timing the `post.created` event to the
/// group's readers who are connected.
pub async fn publish_post(
    run: &Run,
    http: &Http,
    author: u32,
    group: Uuid,
    body: &str,
) -> Option<Uuid> {
    let audience = run.deliveries.audience(run.readers_of(group), author);
    let sent = Instant::now();
    let reply = http
        .post(
            "POST /groups/{id}/posts",
            &format!("/groups/{group}/posts"),
            &json!({ "body": body }),
        )
        .await?;
    let id = reply.json().and_then(|p| uuid_of(&p["id"]))?;
    run.deliveries
        .expect(Timed::PostCreated, id, sent, audience);
    Some(id)
}

pub fn uuid_of(value: &Value) -> Option<Uuid> {
    value.as_str()?.parse().ok()
}

/// Up to `n` of `org`'s people, chosen a conversation at a time so that most of their
/// conversations have someone else online.
pub fn by_conversation(org: &Org, n: usize, dice: &mut Dice) -> Vec<db::Person> {
    let sample: HashMap<Uuid, &db::Person> = org.people.iter().map(|p| (p.id, p)).collect();
    let mut conversations: Vec<&Uuid> = org.conversation_members.keys().collect();
    conversations.sort();
    dice.shuffle(&mut conversations);
    let mut chosen = Vec::new();
    let mut seen = HashSet::new();
    for conversation in conversations {
        if chosen.len() >= n {
            break;
        }
        for user in &org.conversation_members[conversation] {
            if let Some(person) = sample.get(user)
                && seen.insert(*user)
            {
                chosen.push((*person).clone());
            }
        }
    }
    chosen.truncate(n);
    chosen
}

/// `n` of `org`'s people, at random.
pub fn at_random(org: &Org, n: usize, dice: &mut Dice) -> Vec<db::Person> {
    let mut people = org.people.clone();
    dice.shuffle(&mut people);
    people.truncate(n);
    people
}

/// Virtual people for `chosen` (numbered from 0), with sessions made in the scratch database.
pub async fn people(run: &Run, chosen: &[db::Person]) -> anyhow::Result<Vec<Person>> {
    let ids: Vec<Uuid> = chosen.iter().map(|p| p.id).collect();
    let tokens = run.db.sessions(&ids).await?;
    Ok(chosen
        .iter()
        .zip(tokens)
        .enumerate()
        .map(|(i, (user, token))| {
            run.person(u32::try_from(i).expect("fewer people"), user.clone(), token)
        })
        .collect())
}

/// Waits until `count` sockets are ready, or `limit` passes. Returns how many are.
pub async fn until_ready(run: &Run, count: usize, limit: Duration) -> usize {
    if !run.realtime {
        return 0;
    }
    let deadline = Instant::now() + limit;
    loop {
        let ready = run.deliveries.ready_count();
        if ready >= count || Instant::now() >= deadline {
            return ready;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_distinct_and_private() {
        assert_eq!(address(0), "10.0.0.1");
        assert_eq!(address(255), "10.0.1.0");
        assert_eq!(address(70_000), "10.1.17.113");
        let all: HashSet<String> = (0..5_000).map(address).collect();
        assert_eq!(all.len(), 5_000);
    }

    #[test]
    fn people_chosen_by_conversation_keep_conversations_together() {
        let mut org = Org::default();
        let people: Vec<db::Person> = (0..10)
            .map(|i| db::Person {
                id: Uuid::from_u128(i + 1),
                email: format!("p{i}@sample.invalid"),
                name: format!("Person {i}"),
            })
            .collect();
        org.people = people.clone();
        let a = Uuid::from_u128(100);
        let b = Uuid::from_u128(101);
        org.conversation_members
            .insert(a, vec![people[0].id, people[1].id, people[2].id]);
        org.conversation_members
            .insert(b, vec![people[3].id, people[4].id]);
        let chosen = by_conversation(&org, 5, &mut Dice::new(1));
        let ids: HashSet<Uuid> = chosen.iter().map(|p| p.id).collect();
        assert_eq!(ids.len(), 5);
        assert!(ids.contains(&people[0].id) && ids.contains(&people[4].id));
    }
}
