//! The sockets connected to this server, and the fan-out to them.
//!
//! - Every socket is registered before its handshake completes, with a bounded queue. The
//!   dispatcher routes each batch of events into the queues of their audience while holding the
//!   registry's lock, so a socket either gets a whole batch live or replays it itself: it's
//!   registered with the stream's `head` as its `start`, and only events after `start` are
//!   queued for it.
//! - A full queue closes its socket as too slow (it resumes from its cursor).
//! - Limits are counted here: sockets per person, per IP address and in all.

use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use axum::extract::ws::Utf8Bytes;
use time::OffsetDateTime;
use tokio::sync::{Notify, mpsc, watch};
use uuid::Uuid;

use super::cursor::{CursorKey, Position};
use super::events::MergeKey;

/// The numbers the realtime stream runs by. [`Limits::default`] is what servers use; tests
/// shrink them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /// Sockets one person may have open.
    pub per_person: usize,
    /// Sockets one IP address may have open.
    pub per_ip: usize,
    /// Sockets this server takes in all.
    pub total: usize,
    /// Messages waiting for one socket before it's closed as too slow.
    pub queue: usize,
    /// Longest one message may take to send before its socket is closed as too slow.
    pub send_timeout: Duration,
    /// How often each socket gets a ping and a `heartbeat`.
    pub heartbeat: Duration,
    /// How long a socket may stay silent (not even answering pings) before it's closed.
    pub idle_timeout: Duration,
    /// Largest message (and frame) a client may send.
    pub max_message: usize,
    /// How old a cursor may be and still resume.
    pub resume_window: Duration,
    /// Most events replayed to one socket; past this it gets `resync`.
    pub max_replay: usize,
    /// How long a post's or comment's next count changes (`seen.changed`, `reactions.changed`)
    /// wait after its counts were last numbered, to go as one with the counts as they are then.
    /// Zero numbers each at once.
    pub count_window: Duration,
    /// How often the sessions of connected sockets are checked.
    pub session_check: Duration,
    /// How long shutting down waits for sockets to close.
    pub shutdown_grace: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            per_person: 5,
            per_ip: 1_000,
            total: 10_000,
            queue: 256,
            send_timeout: Duration::from_secs(10),
            heartbeat: Duration::from_secs(25),
            idle_timeout: Duration::from_secs(60),
            max_message: 1024,
            resume_window: Duration::from_secs(10 * 60),
            max_replay: 1_000,
            count_window: Duration::from_secs(2),
            session_check: Duration::from_secs(5),
            shutdown_grace: Duration::from_secs(5),
        }
    }
}

/// Why the server closes a socket, with its close code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Close {
    /// `1001`: the server is shutting down.
    GoingAway,
    /// `1009`: the client sent a message over the limit.
    TooBig,
    /// `1011`: the server failed (replay couldn't be read).
    Failed,
    /// `4001`: the session ended: signed out, revoked, expired, or the person was deactivated.
    SessionEnded,
    /// `4008`: too many messages were waiting, or one took too long to send.
    TooSlow,
    /// `4010`: nothing was heard from the client for too long.
    Idle,
}

impl Close {
    pub(crate) fn code(self) -> u16 {
        match self {
            Self::GoingAway => 1001,
            Self::TooBig => 1009,
            Self::Failed => 1011,
            Self::SessionEnded => 4001,
            Self::TooSlow => 4008,
            Self::Idle => 4010,
        }
    }

    pub(crate) fn reason(self) -> &'static str {
        match self {
            Self::GoingAway => "The server is restarting.",
            Self::TooBig => "Messages to the server are limited to 1 KiB.",
            Self::Failed => "Something went wrong on the server.",
            Self::SessionEnded => "The session has ended. Sign in again.",
            Self::TooSlow => "Too slow: reconnect and resume.",
            Self::Idle => "Nothing was heard from the client.",
        }
    }
}

/// Why a socket wasn't registered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refused {
    /// The person already has [`Limits::per_person`] sockets open.
    PerPerson,
    /// The IP address already has [`Limits::per_ip`] sockets open.
    PerIp,
    /// The server already has [`Limits::total`] sockets open.
    Full,
    /// The stream isn't running: starting up or shutting down.
    NotRunning,
}

/// A message waiting for a socket: its text, and the position it moves the cursor to.
#[derive(Debug, Clone)]
pub(crate) struct Outgoing {
    pub position: Position,
    pub text: Utf8Bytes,
}

/// Who a prepared message goes to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Audience {
    /// One person's sockets.
    Person(Uuid),
    /// The sockets of these people.
    People(HashSet<Uuid>),
}

/// An event ready to go: its position, its message and who may receive it.
#[derive(Debug, Clone)]
pub(crate) struct Prepared {
    pub outgoing: Outgoing,
    pub audience: Audience,
    /// What it may be merged on with later events (the counts it carries), if anything.
    pub merge: Option<MergeKey>,
}

/// One registered socket, as the hub sees it.
#[derive(Debug)]
pub(crate) struct Conn {
    id: u64,
    pub user: Uuid,
    pub session: Uuid,
    ip: Option<IpAddr>,
    /// Events up to this one are replayed by the socket itself; later ones are queued for it.
    pub start: i64,
    queue: mpsc::Sender<Outgoing>,
    close: watch::Sender<Option<Close>>,
}

impl Conn {
    /// Asks the socket to close for `why`, unless it's already closing.
    pub(crate) fn close(&self, why: Close) {
        self.close.send_if_modified(|current| {
            if current.is_none() {
                *current = Some(why);
                true
            } else {
                false
            }
        });
    }
}

/// The realtime stream of this server: its sockets, and the signal that wakes its dispatcher.
/// Clones share everything.
#[derive(Clone)]
pub struct Realtime {
    hub: Arc<Hub>,
}

struct Hub {
    limits: Limits,
    registry: Mutex<Registry>,
    next_id: AtomicU64,
    key: OnceLock<CursorKey>,
    /// Wakes the dispatcher: something was committed to the outbox.
    wake: Notify,
    /// Tells the dispatcher to stop.
    stop: watch::Sender<bool>,
    /// Pinged whenever a socket unregisters, for shutting down.
    unregistered: Notify,
}

#[derive(Default)]
struct Registry {
    conns: HashMap<u64, Arc<Conn>>,
    by_user: HashMap<Uuid, Vec<u64>>,
    by_ip: HashMap<IpAddr, usize>,
    /// Whether the dispatcher is running (it has the key and the stream's head).
    running: bool,
    shutting_down: bool,
    /// The last event the dispatcher has taken on: queued, or being prepared.
    head: i64,
    /// The last event whose batch has been routed to every queue.
    routed: i64,
}

impl Default for Realtime {
    fn default() -> Self {
        Self::new(Limits::default())
    }
}

impl std::fmt::Debug for Realtime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Realtime")
            .field("limits", &self.hub.limits)
            .field("sockets", &self.connections())
            .finish_non_exhaustive()
    }
}

impl Realtime {
    pub fn new(limits: Limits) -> Self {
        Self {
            hub: Arc::new(Hub {
                limits,
                registry: Mutex::new(Registry::default()),
                next_id: AtomicU64::new(1),
                key: OnceLock::new(),
                wake: Notify::new(),
                stop: watch::Sender::new(false),
                unregistered: Notify::new(),
            }),
        }
    }

    pub fn limits(&self) -> &Limits {
        &self.hub.limits
    }

    /// Wakes this server's dispatcher, once a transaction that wrote to the outbox has
    /// committed. Without it, the dispatcher still finds the events within a second.
    pub fn wake(&self) {
        self.hub.wake.notify_one();
    }

    pub(crate) async fn woken(&self) {
        self.hub.wake.notified().await;
    }

    /// How many sockets are open.
    pub fn connections(&self) -> usize {
        self.registry().conns.len()
    }

    /// Closes every socket of these sessions with `4001`: they were signed out or revoked.
    pub fn close_sessions(&self, sessions: &[Uuid]) {
        self.close_where(Close::SessionEnded, |conn| sessions.contains(&conn.session));
    }

    /// Closes every socket of `user` with `4001`, for when someone is deactivated.
    pub fn close_user(&self, user: Uuid) {
        self.close_where(Close::SessionEnded, |conn| conn.user == user);
    }

    /// Stops taking sockets, asks every open one to close with `1001`, and stops the dispatcher.
    pub fn shut_down(&self) {
        let mut registry = self.registry();
        registry.shutting_down = true;
        for conn in registry.conns.values() {
            conn.close(Close::GoingAway);
        }
        drop(registry);
        self.hub.stop.send_replace(true);
    }

    /// Waits until every socket has closed, or `grace` has passed.
    pub async fn closed(&self, grace: Duration) {
        let all_closed = async {
            loop {
                let unregistered = self.hub.unregistered.notified();
                if self.connections() == 0 {
                    return;
                }
                unregistered.await;
            }
        };
        let _ = tokio::time::timeout(grace, all_closed).await;
    }

    /// Completes once [`Realtime::shut_down`] has been called.
    pub(crate) async fn stopped(&self) {
        let mut stop = self.hub.stop.subscribe();
        let _ = stop.wait_for(|stopped| *stopped).await;
    }

    /// Whether the dispatcher has started the stream and it isn't shutting down: sockets are
    /// taken.
    pub fn is_running(&self) -> bool {
        let registry = self.registry();
        registry.running && !registry.shutting_down
    }

    /// The key that seals cursors, once the dispatcher has started.
    pub(crate) fn key(&self) -> Option<&CursorKey> {
        self.hub.key.get()
    }

    /// The dispatcher has loaded the key and the stream's head: sockets may register.
    pub(crate) fn start(&self, key: CursorKey, head: i64) {
        let _ = self.hub.key.set(key);
        let mut registry = self.registry();
        registry.head = registry.head.max(head);
        registry.routed = registry.routed.max(head);
        registry.running = true;
    }

    /// Registers a socket for `user`'s `session` from `ip`, within the limits.
    pub(crate) fn register(
        &self,
        user: Uuid,
        session: Uuid,
        ip: Option<IpAddr>,
    ) -> Result<Registration, Refused> {
        let limits = &self.hub.limits;
        let mut registry = self.registry();
        if !registry.running || registry.shutting_down {
            return Err(Refused::NotRunning);
        }
        if registry.by_user.get(&user).map_or(0, Vec::len) >= limits.per_person {
            return Err(Refused::PerPerson);
        }
        if ip.is_some_and(|ip| registry.by_ip.get(&ip).copied().unwrap_or(0) >= limits.per_ip) {
            return Err(Refused::PerIp);
        }
        if registry.conns.len() >= limits.total {
            return Err(Refused::Full);
        }
        let (queue, rx) = mpsc::channel(limits.queue);
        let (close, close_rx) = watch::channel(None);
        let conn = Arc::new(Conn {
            id: self.hub.next_id.fetch_add(1, Ordering::Relaxed),
            user,
            session,
            ip,
            start: registry.head,
            queue,
            close,
        });
        registry.conns.insert(conn.id, conn.clone());
        registry.by_user.entry(user).or_default().push(conn.id);
        if let Some(ip) = ip {
            *registry.by_ip.entry(ip).or_default() += 1;
        }
        Ok(Registration {
            realtime: self.clone(),
            conn,
            queue: rx,
            close: close_rx,
            registered_at: OffsetDateTime::now_utc().unix_timestamp(),
        })
    }

    fn unregister(&self, id: u64) {
        let mut registry = self.registry();
        if let Some(conn) = registry.conns.remove(&id) {
            if let Some(ids) = registry.by_user.get_mut(&conn.user) {
                ids.retain(|other| *other != id);
                if ids.is_empty() {
                    registry.by_user.remove(&conn.user);
                }
            }
            if let Some(ip) = conn.ip
                && let Some(count) = registry.by_ip.get_mut(&ip)
            {
                *count -= 1;
                if *count == 0 {
                    registry.by_ip.remove(&ip);
                }
            }
        }
        drop(registry);
        self.hub.unregistered.notify_waiters();
    }

    /// The dispatcher takes on the events up to `last`: sockets registered from now on replay
    /// them themselves. Returns the people with sockets now, who may receive them live.
    pub(crate) fn begin_batch(&self, last: i64) -> Vec<Uuid> {
        let mut registry = self.registry();
        registry.head = registry.head.max(last);
        registry.by_user.keys().copied().collect()
    }

    /// Queues each prepared event for the sockets of its audience that didn't start after it,
    /// then records that everything up to `last` is routed. A socket whose queue is full is
    /// closed as too slow.
    pub(crate) fn route(&self, batch: &[Prepared], last: i64) {
        let mut registry = self.registry();
        for prepared in batch {
            let id = prepared.outgoing.position.id;
            let deliver = |user: &Uuid| {
                for conn_id in registry.by_user.get(user).into_iter().flatten() {
                    let conn = &registry.conns[conn_id];
                    if conn.start >= id {
                        continue;
                    }
                    if let Err(mpsc::error::TrySendError::Full(_)) =
                        conn.queue.try_send(prepared.outgoing.clone())
                    {
                        conn.close(Close::TooSlow);
                    }
                }
            };
            match &prepared.audience {
                Audience::Person(user) => deliver(user),
                Audience::People(people) => people.iter().for_each(deliver),
            }
        }
        registry.routed = registry.routed.max(last);
    }

    /// The last event of the stream delivered to every socket's queue (or found to be for
    /// nobody connected).
    pub fn routed(&self) -> i64 {
        self.registry().routed
    }

    /// The sessions of the open sockets.
    pub(crate) fn sessions(&self) -> Vec<Uuid> {
        let registry = self.registry();
        let sessions: HashSet<Uuid> = registry.conns.values().map(|conn| conn.session).collect();
        sessions.into_iter().collect()
    }

    /// Closes with `4001` the sockets of the `checked` sessions that aren't `valid` any more.
    pub(crate) fn close_ended(&self, checked: &[Uuid], valid: &HashSet<Uuid>) {
        let ended: HashSet<&Uuid> = checked
            .iter()
            .filter(|session| !valid.contains(session))
            .collect();
        if !ended.is_empty() {
            self.close_where(Close::SessionEnded, |conn| ended.contains(&conn.session));
        }
    }

    fn close_where(&self, why: Close, matches: impl Fn(&Conn) -> bool) {
        let registry = self.registry();
        for conn in registry.conns.values() {
            if matches(conn) {
                conn.close(why);
            }
        }
    }

    fn registry(&self) -> MutexGuard<'_, Registry> {
        self.hub
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// A registered socket: its queue and close signal. Dropping it unregisters the socket.
pub(crate) struct Registration {
    pub realtime: Realtime,
    pub conn: Arc<Conn>,
    pub queue: mpsc::Receiver<Outgoing>,
    pub close: watch::Receiver<Option<Close>>,
    /// When it was registered (Unix seconds): `conn.start` was the head then.
    pub registered_at: i64,
}

impl Registration {
    /// Where the socket starts: everything up to `start` is replayed or skipped.
    pub(crate) fn start(&self) -> Position {
        Position {
            id: self.conn.start,
            at: self.registered_at,
        }
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.realtime.unregister(self.conn.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running(limits: Limits) -> Realtime {
        let realtime = Realtime::new(limits);
        realtime.start(CursorKey::new(&[1; 32]).unwrap(), 10);
        realtime
    }

    fn person(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    fn ip(text: &str) -> Option<IpAddr> {
        Some(text.parse().unwrap())
    }

    fn event(id: i64, audience: Audience) -> Prepared {
        Prepared {
            outgoing: Outgoing {
                position: Position { id, at: 0 },
                text: Utf8Bytes::from(format!("event {id}")),
            },
            audience,
            merge: None,
        }
    }

    #[test]
    fn nothing_registers_before_the_stream_runs_or_while_it_stops() {
        let realtime = Realtime::new(Limits::default());

        assert_eq!(
            realtime.register(person(1), person(2), None).err(),
            Some(Refused::NotRunning)
        );
        realtime.start(CursorKey::new(&[1; 32]).unwrap(), 0);
        assert!(realtime.register(person(1), person(2), None).is_ok());
        realtime.shut_down();
        assert_eq!(
            realtime.register(person(1), person(2), None).err(),
            Some(Refused::NotRunning)
        );
    }

    #[test]
    fn limits_count_sockets_per_person_per_address_and_in_all() {
        let realtime = running(Limits {
            per_person: 2,
            per_ip: 3,
            total: 4,
            ..Limits::default()
        });

        let a1 = realtime
            .register(person(1), person(11), ip("192.0.2.1"))
            .unwrap();
        let _a2 = realtime
            .register(person(1), person(12), ip("192.0.2.1"))
            .unwrap();
        assert_eq!(
            realtime
                .register(person(1), person(13), ip("192.0.2.9"))
                .err(),
            Some(Refused::PerPerson)
        );
        let _b1 = realtime
            .register(person(2), person(21), ip("192.0.2.1"))
            .unwrap();
        assert_eq!(
            realtime
                .register(person(3), person(31), ip("192.0.2.1"))
                .err(),
            Some(Refused::PerIp)
        );
        let _c1 = realtime
            .register(person(3), person(31), ip("192.0.2.2"))
            .unwrap();
        assert_eq!(
            realtime
                .register(person(4), person(41), ip("192.0.2.3"))
                .err(),
            Some(Refused::Full)
        );
        assert_eq!(realtime.connections(), 4);

        drop(a1);
        assert_eq!(realtime.connections(), 3);
        assert!(
            realtime
                .register(person(1), person(13), ip("192.0.2.1"))
                .is_ok()
        );
    }

    #[test]
    fn events_go_to_their_audience_after_each_socket_started() {
        let realtime = running(Limits::default());
        let mut early = realtime.register(person(1), person(11), None).unwrap();
        let mut other = realtime.register(person(2), person(21), None).unwrap();
        let mut people = realtime.begin_batch(12);
        people.sort();
        assert_eq!(people, [person(1), person(2)]);
        // Registered while the batch up to 12 is being prepared: it replays it itself.
        let mut late = realtime.register(person(1), person(12), None).unwrap();
        assert_eq!(late.start().id, 12);

        realtime.route(
            &[
                event(11, Audience::People(HashSet::from([person(1)]))),
                event(12, Audience::Person(person(2))),
            ],
            12,
        );

        assert_eq!(early.queue.try_recv().unwrap().position.id, 11);
        assert!(early.queue.try_recv().is_err());
        assert_eq!(other.queue.try_recv().unwrap().position.id, 12);
        assert!(late.queue.try_recv().is_err());
        assert_eq!(realtime.routed(), 12);
    }

    #[test]
    fn a_full_queue_closes_its_socket_as_too_slow() {
        let realtime = running(Limits {
            queue: 2,
            ..Limits::default()
        });
        let reg = realtime.register(person(1), person(11), None).unwrap();
        let everyone = || Audience::People(HashSet::from([person(1)]));

        realtime.route(&[event(11, everyone()), event(12, everyone())], 12);
        assert_eq!(*reg.close.borrow(), None);
        realtime.route(&[event(13, everyone())], 13);

        assert_eq!(*reg.close.borrow(), Some(Close::TooSlow));
    }

    #[test]
    fn sessions_close_by_session_by_person_and_when_ended() {
        let realtime = running(Limits::default());
        let a = realtime.register(person(1), person(11), None).unwrap();
        let b = realtime.register(person(1), person(12), None).unwrap();
        let c = realtime.register(person(2), person(21), None).unwrap();
        let d = realtime.register(person(3), person(31), None).unwrap();

        realtime.close_sessions(&[person(11)]);
        assert_eq!(*a.close.borrow(), Some(Close::SessionEnded));
        assert_eq!(*b.close.borrow(), None);

        realtime.close_user(person(1));
        assert_eq!(*b.close.borrow(), Some(Close::SessionEnded));

        realtime.close_ended(&[person(21), person(31)], &HashSet::from([person(31)]));
        assert_eq!(*c.close.borrow(), Some(Close::SessionEnded));
        assert_eq!(*d.close.borrow(), None);
    }

    #[test]
    fn the_first_reason_to_close_wins() {
        let realtime = running(Limits::default());
        let reg = realtime.register(person(1), person(11), None).unwrap();

        realtime.close_sessions(&[person(11)]);
        realtime.shut_down();

        assert_eq!(*reg.close.borrow(), Some(Close::SessionEnded));
    }

    #[tokio::test]
    async fn shutting_down_closes_every_socket_and_waits_for_them() {
        let realtime = running(Limits::default());
        let reg = realtime.register(person(1), person(11), None).unwrap();

        realtime.shut_down();
        assert_eq!(*reg.close.borrow(), Some(Close::GoingAway));
        let waiting = tokio::spawn({
            let realtime = realtime.clone();
            async move { realtime.closed(Duration::from_secs(5)).await }
        });
        drop(reg);

        waiting.await.unwrap();
        assert_eq!(realtime.connections(), 0);
        realtime.stopped().await;
    }
}
