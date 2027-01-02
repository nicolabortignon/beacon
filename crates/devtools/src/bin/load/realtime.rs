//! Realtime: each virtual person's socket, and the delivery lag of the events their writes cause,
//! matched by ID.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use uuid::Uuid;

use crate::http::{AGENT, Target, stopping};
use crate::metrics::{Percentiles, micros};

/// How often a dropped socket is reopened before its person gives up.
const MAX_RECONNECTS: usize = 5;

/// The events whose delivery is timed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Timed {
    PostCreated,
    CommentCreated,
    MessageCreated,
    AnnouncementPublished,
}

impl Timed {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PostCreated => "post.created",
            Self::CommentCreated => "comment.created",
            Self::MessageCreated => "message.created",
            Self::AnnouncementPublished => "announcement.published",
        }
    }

    /// The timed event in a realtime message, and the ID it's matched by.
    pub fn find(message: &Value) -> Option<(Self, Uuid)> {
        let data = &message["data"];
        let (kind, id) = match message["type"].as_str()? {
            "post.created" => (Self::PostCreated, &data["postId"]),
            "comment.created" => (Self::CommentCreated, &data["commentId"]),
            "message.created" => (Self::MessageCreated, &data["message"]["id"]),
            "announcement.published" => (Self::AnnouncementPublished, &data["announcementId"]),
            _ => return None,
        };
        Some((kind, id.as_str()?.parse().ok()?))
    }
}

/// An event a virtual person's socket received, handed to their script.
#[derive(Debug, Clone)]
pub struct Received {
    pub kind: Timed,
    pub id: Uuid,
    pub data: Value,
}

struct Expected {
    sent: Instant,
    /// Who should get it: people whose socket was ready when the write was sent, but not its
    /// author.
    audience: Vec<u32>,
}

#[derive(Default)]
struct Log {
    expected: HashMap<(Timed, Uuid), Expected>,
    /// What arrived: which event, for whom, when.
    arrived: Vec<(Timed, Uuid, u32, Instant)>,
    handshakes: Vec<u32>,
    refused: BTreeMap<String, u64>,
    closes: BTreeMap<String, u64>,
    reconnects: u64,
    /// Every message received, by type, with its bytes.
    messages: BTreeMap<String, (u64, u64)>,
}

/// Every socket of a run, and the deliveries.
pub struct Deliveries {
    ready: Vec<AtomicBool>,
    log: Mutex<Log>,
}

impl Deliveries {
    /// For `people` virtual people, numbered from 0.
    pub fn new(people: usize) -> Self {
        Self {
            ready: (0..people).map(|_| AtomicBool::new(false)).collect(),
            log: Mutex::default(),
        }
    }

    pub fn is_ready(&self, person: u32) -> bool {
        self.ready[person as usize].load(Ordering::Relaxed)
    }

    pub fn ready_count(&self) -> usize {
        self.ready
            .iter()
            .filter(|ready| ready.load(Ordering::Relaxed))
            .count()
    }

    /// Of `people`, those whose socket is ready now, except `author`: take this before sending
    /// the write, so everyone in it was connected before the event existed.
    pub fn audience(&self, people: impl IntoIterator<Item = u32>, author: u32) -> Vec<u32> {
        people
            .into_iter()
            .filter(|&person| person != author && self.is_ready(person))
            .collect()
    }

    /// The write sent at `sent` created `id`, which `audience` should now receive as `kind`.
    pub fn expect(&self, kind: Timed, id: Uuid, sent: Instant, audience: Vec<u32>) {
        let mut log = self.log.lock().expect("deliveries lock");
        log.expected.insert((kind, id), Expected { sent, audience });
    }

    fn arrived(&self, kind: Timed, id: Uuid, person: u32) {
        let now = Instant::now();
        let mut log = self.log.lock().expect("deliveries lock");
        log.arrived.push((kind, id, person, now));
    }

    fn handshake(&self, took: Duration) {
        self.log
            .lock()
            .expect("deliveries lock")
            .handshakes
            .push(micros(took));
    }

    fn count(&self, pick: impl FnOnce(&mut Log) -> &mut BTreeMap<String, u64>, key: String) {
        let mut log = self.log.lock().expect("deliveries lock");
        *pick(&mut log).entry(key).or_default() += 1;
    }

    fn tally(&self, counted: HashMap<String, (u64, u64)>) {
        let mut log = self.log.lock().expect("deliveries lock");
        for (kind, (n, bytes)) in counted {
            let entry = log.messages.entry(kind).or_default();
            entry.0 += n;
            entry.1 += bytes;
        }
    }

    fn reconnected(&self) {
        self.log.lock().expect("deliveries lock").reconnects += 1;
    }

    fn set_ready(&self, person: u32, ready: bool) {
        self.ready[person as usize].store(ready, Ordering::Relaxed);
    }

    /// The numbers: sockets, and per timed event what was expected, what arrived and how late.
    pub fn summary(&self) -> RealtimeSummary {
        let log = self.log.lock().expect("deliveries lock");
        let mut kinds: BTreeMap<Timed, KindSummary> = BTreeMap::new();
        let mut lags: BTreeMap<Timed, Vec<u32>> = BTreeMap::new();
        let mut all_lags = Vec::new();
        let mut got: HashMap<(Timed, Uuid), Vec<u32>> = HashMap::new();
        for &(kind, id, person, at) in &log.arrived {
            got.entry((kind, id)).or_default().push(person);
            if let Some(expected) = log.expected.get(&(kind, id))
                && expected.audience.contains(&person)
            {
                let lag = micros(at.saturating_duration_since(expected.sent));
                lags.entry(kind).or_default().push(lag);
                all_lags.push(lag);
            }
        }
        for (&(kind, id), expected) in &log.expected {
            let summary = kinds.entry(kind).or_default();
            summary.writes += 1;
            summary.expected += expected.audience.len() as u64;
            let arrived = got.get(&(kind, id));
            let delivered = expected
                .audience
                .iter()
                .filter(|person| arrived.is_some_and(|got| got.contains(person)))
                .count() as u64;
            summary.delivered += delivered;
        }
        for (kind, values) in &lags {
            kinds.entry(*kind).or_default().lag = Percentiles::of(values);
        }
        RealtimeSummary {
            handshake: Percentiles::of(&log.handshakes),
            sockets: log.handshakes.len(),
            refused: log.refused.clone(),
            closes: log.closes.clone(),
            reconnects: log.reconnects,
            received: log.arrived.len() as u64,
            messages: log.messages.clone(),
            kinds,
            lag: Percentiles::of(&all_lags),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct KindSummary {
    /// Writes that caused one.
    pub writes: u64,
    /// Deliveries expected: each write's audience.
    pub expected: u64,
    /// Of those, how many arrived.
    pub delivered: u64,
    pub lag: Percentiles,
}

#[derive(Debug, Clone, Default)]
pub struct RealtimeSummary {
    pub handshake: Percentiles,
    /// Sockets opened (handshakes that succeeded), reconnections included.
    pub sockets: usize,
    pub refused: BTreeMap<String, u64>,
    pub closes: BTreeMap<String, u64>,
    pub reconnects: u64,
    /// Timed events received in all, expected or not.
    pub received: u64,
    /// Every message received, by type: how many, and their bytes.
    pub messages: BTreeMap<String, (u64, u64)>,
    pub kinds: BTreeMap<Timed, KindSummary>,
    /// Every expected delivery's lag.
    pub lag: Percentiles,
}

impl RealtimeSummary {
    pub fn missing(&self) -> u64 {
        self.kinds.values().map(|k| k.expected - k.delivered).sum()
    }

    pub fn closed_too_slow(&self) -> u64 {
        self.closes.get("4008").copied().unwrap_or(0)
    }

    pub fn to_json(&self) -> Value {
        json!({
            "socketsOpened": self.sockets,
            "handshakeMs": self.handshake.to_json(),
            "refused": self.refused,
            "closes": self.closes,
            "reconnects": self.reconnects,
            "timedEventsReceived": self.received,
            "messagesByType": self.messages.iter().map(|(k, (n, b))| (k.clone(), json!({"count": n, "bytes": b}))).collect::<serde_json::Map<_, _>>(),
            "lagMs": self.lag.to_json(),
            "events": self.kinds.iter().map(|(kind, s)| json!({
                "event": kind.as_str(),
                "writes": s.writes,
                "expected": s.expected,
                "delivered": s.delivered,
                "lagMs": s.lag.to_json(),
            })).collect::<Vec<_>>(),
        })
    }
}

/// A virtual person's socket: opens it, marks them ready on `ready`, logs timed events (and
/// hands them to `events`, if given), reopens it from its cursor if it drops, and closes it when
/// `stop` turns true.
pub async fn hold(
    target: Arc<Target>,
    token: String,
    address: String,
    person: u32,
    deliveries: Arc<Deliveries>,
    events: Option<mpsc::Sender<Received>>,
    mut stop: watch::Receiver<bool>,
) {
    let mut cursor: Option<String> = None;
    let mut attempts = 0;
    while !*stop.borrow() && !stopping() && attempts <= MAX_RECONNECTS {
        if attempts > 0 {
            deliveries.reconnected();
            tokio::select! {
                () = tokio::time::sleep(Duration::from_secs(1)) => {}
                _ = stop.changed() => break,
            }
        }
        attempts += 1;
        let started = Instant::now();
        let mut socket = match open(&target, &token, &address, cursor.as_deref()).await {
            Ok(socket) => socket,
            Err(reason) => {
                deliveries.count(|log| &mut log.refused, reason);
                continue;
            }
        };
        deliveries.handshake(started.elapsed());
        // Counted here and added up when the socket closes, to keep the lock out of the way.
        let mut counted: HashMap<String, (u64, u64)> = HashMap::new();
        let closed = loop {
            tokio::select! {
                _ = stop.changed() => {
                    let _ = socket
                        .close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() }))
                        .await;
                    deliveries.set_ready(person, false);
                    deliveries.tally(counted);
                    return;
                }
                message = socket.next() => match message {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(message) = serde_json::from_str::<Value>(&text) else { continue };
                        let kind = message["type"].as_str().unwrap_or("?").to_owned();
                        let entry = counted.entry(kind).or_default();
                        entry.0 += 1;
                        entry.1 += text.len() as u64;
                        if let Some(id) = message["id"].as_str() {
                            cursor = Some(id.to_owned());
                        }
                        if message["type"] == "ready" {
                            deliveries.set_ready(person, true);
                        } else if let Some((kind, id)) = Timed::find(&message) {
                            deliveries.arrived(kind, id, person);
                            if let Some(events) = &events {
                                // Dropped if the script is busy: it's a nudge, not a duty.
                                let _ = events.try_send(Received {
                                    kind,
                                    id,
                                    data: message["data"].clone(),
                                });
                            }
                        }
                    }
                    Some(Ok(Message::Close(frame))) => {
                        break frame.map_or("no code".to_owned(), |f| u16::from(f.code).to_string());
                    }
                    Some(Ok(_)) => {}
                    Some(Err(error)) => break format!("error: {error}"),
                    None => break "ended".to_owned(),
                }
            }
        };
        deliveries.set_ready(person, false);
        deliveries.tally(counted);
        deliveries.count(|log| &mut log.closes, closed);
    }
}

type Socket = tokio_tungstenite::WebSocketStream<TcpStream>;

async fn open(
    target: &Target,
    token: &str,
    address: &str,
    cursor: Option<&str>,
) -> Result<Socket, String> {
    let query = cursor.map_or(String::new(), |c| format!("?cursor={c}"));
    let url = format!("ws://{}/api/v1/realtime{query}", target.authority);
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    let headers = request.headers_mut();
    let bearer = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|e| e.to_string())?;
    headers.insert("authorization", bearer);
    headers.insert("user-agent", HeaderValue::from_static(AGENT));
    headers.insert(
        "x-forwarded-for",
        HeaderValue::from_str(address).map_err(|e| e.to_string())?,
    );
    let stream = TcpStream::connect(target.addr)
        .await
        .map_err(|e| format!("connect: {e}"))?;
    stream.set_nodelay(true).map_err(|e| e.to_string())?;
    match tokio_tungstenite::client_async(request, stream).await {
        Ok((socket, _)) => Ok(socket),
        Err(WsError::Http(response)) => Err(response.status().as_u16().to_string()),
        Err(error) => Err(format!("handshake: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timed_events_are_found_by_their_ids() {
        let id = Uuid::now_v7();
        let message =
            json!({"id": "x", "type": "message.created", "data": {"message": {"id": id}}});
        assert_eq!(Timed::find(&message), Some((Timed::MessageCreated, id)));
        let post = json!({"type": "post.created", "data": {"postId": id}});
        assert_eq!(Timed::find(&post), Some((Timed::PostCreated, id)));
        let heartbeat = json!({"type": "heartbeat", "data": {}});
        assert_eq!(Timed::find(&heartbeat), None);
    }

    #[test]
    fn deliveries_count_only_the_audience_and_time_from_the_send() {
        let deliveries = Deliveries::new(3);
        for person in 0..3 {
            deliveries.set_ready(person, true);
        }
        let audience = deliveries.audience(0..3, 0);
        assert_eq!(audience, vec![1, 2]);
        let id = Uuid::now_v7();
        let sent = Instant::now();
        deliveries.expect(Timed::PostCreated, id, sent, audience);
        deliveries.arrived(Timed::PostCreated, id, 0); // the author's own: not timed
        deliveries.arrived(Timed::PostCreated, id, 1);
        let summary = deliveries.summary();
        let post = &summary.kinds[&Timed::PostCreated];
        assert_eq!((post.writes, post.expected, post.delivered), (1, 2, 1));
        assert_eq!(summary.missing(), 1);
        assert_eq!(post.lag.count, 1);
        assert_eq!(summary.received, 2);
    }
}
