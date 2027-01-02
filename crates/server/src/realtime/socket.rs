//! The WebSocket endpoint: the handshake's checks, then one task per socket that replays what
//! was missed, says `ready`, and forwards live events, pings and heartbeats until it closes. It
//! also reads what the client sends (typing and presence, Betelgeuse), within its limits, and
//! hands it to the hub without ever waiting on the database.

use std::collections::HashMap;
use std::convert::Infallible;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use sqlx::PgPool;
use time::OffsetDateTime;
use tokio::sync::watch;
use tokio::time::{Instant, MissedTickBehavior, timeout};
use utoipa::IntoParams;

use super::cursor::{CursorKey, Position};
use super::dispatch;
use super::ephemeral::TypingSignal;
use super::events::{
    EmptyData, MergeKey, ReadyData, RealtimeClientMessage, RealtimeEvent, RealtimeMessage,
    with_cursor,
};
use super::hub::{Close, Conn, Limits, Queued, Realtime, Refused, Registration};
use crate::AppState;
use crate::auth::csrf;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::{AuthSession, Credential};
use crate::http::{ApiError, ApiQuery, Problem};

/// Longest `cursor` accepted; cursors are 59 characters.
pub const MAX_CURSOR_LEN: usize = 128;
/// Socket read buffer: clients send almost nothing.
const READ_BUFFER: usize = 4 * 1024;
/// Most that may wait in a socket's write buffer; messages are far smaller.
const MAX_WRITE_BUFFER: usize = 64 * 1024;
/// How long closing waits to send the close frame, and then for the client's.
const CLOSE_WAIT: Duration = Duration::from_secs(2);
/// How far ahead of this server's clock a cursor may be.
const CLOCK_SKEW_SECS: i64 = 60;

/// Realtime stream query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RealtimeQuery {
    /// The `id` of the last message received, to resume after it. One that can't be used (too
    /// old, from another server, altered) answers `resync`.
    #[param(max_length = 128)]
    pub cursor: Option<String>,
}

/// Open the realtime stream
///
/// Upgrades to a WebSocket that carries `RealtimeMessage`s, JSON text frames of
/// `{id, type, data, at}`: first `resync` if `cursor` can't be used, or the events missed since
/// it; then `ready`; then live events, with a `heartbeat` (and a ping) every 25 seconds. Events
/// about a group's content reach whoever can read its posts when each is delivered;
/// `membership.changed` only the person it's about. Resume by reconnecting with the `id` of the
/// last message, within 10 minutes. With the session cookie, the handshake must come from
/// Beacon's own pages (its `Origin`). Each person may have 5 sockets open, and open 30 a minute;
/// each IP address may have 1,000 open. Clients may send `RealtimeClientMessage`s (typing and
/// presence), JSON text frames of `{type, data}` up to 4 KiB each, 60 a minute in bursts of 20
/// (more are dropped); unknown types and malformed frames are ignored. Typing and presence
/// messages are never stored or replayed, and their `id` repeats the current cursor. Close codes:
/// `1001` shutting down, `1008` more than 120 client messages in a minute, `1009` a message over
/// 4 KiB, `1011` server error, `4001` the session ended (sign in again), `4008` too slow and
/// `4010` idle (reconnect and resume).
#[utoipa::path(
    get,
    path = "/v1/realtime",
    tag = "realtime",
    operation_id = "connectRealtime",
    security(("session" = []), ("bearer" = [])),
    params(RealtimeQuery),
    responses(
        (status = 101, description = "Switched to a WebSocket carrying `RealtimeMessage`s."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: signed in with the cookie, but not from Beacon's own pages (another site's `Origin`, or none).", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a `cursor` over 128 characters.", body = Problem, content_type = "application/problem+json"),
        (status = 426, description = "Not a WebSocket handshake.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`: this person, or this address, has as many sockets open as allowed, or this person opened 30 in the last minute.", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "`busy`: the stream is starting, shutting down or full; or the database isn't available yet.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn connect(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let (mut parts, _body) = request.into_parts();
    let auth = AuthSession::from_request_parts(&mut parts, &state).await?;
    // Another site's page could send the cookie too: only Beacon's own pages may use it here.
    if auth.credential == Credential::Cookie {
        csrf::require_own_origin(&parts, state.public_url())?;
    }
    let ApiQuery(query) = ApiQuery::<RealtimeQuery>::from_request_parts(&mut parts, &state).await?;
    if query
        .cursor
        .as_ref()
        .is_some_and(|cursor| cursor.len() > MAX_CURSOR_LEN)
    {
        return Err(ApiError::invalid(
            "cursor",
            "Send the `id` of the last message received, or no cursor.",
        ));
    }
    let Ok(upgrade) = WebSocketUpgrade::from_request_parts(&mut parts, &state).await else {
        return Ok(upgrade_required());
    };
    let attempt = [(Limit::RealtimeConnect, rate_limit::user_key(auth.user.id))];
    state.rate_limiter().check(&attempt)?;
    let realtime = state.realtime().clone();
    let registration = realtime
        .register(
            auth.user.id,
            auth.session.id,
            auth.meta.ip,
            auth.user.org_role,
        )
        .map_err(|refused| {
            // Only sockets that open count.
            state.rate_limiter().forgive(&attempt);
            refusal(refused)
        })?;
    let opening = opening(&realtime, query.cursor.as_deref(), &registration);
    let limits = realtime.limits();
    Ok(upgrade
        .read_buffer_size(READ_BUFFER)
        .write_buffer_size(0)
        .max_write_buffer_size(MAX_WRITE_BUFFER)
        .max_message_size(limits.max_message)
        .max_frame_size(limits.max_message)
        .on_upgrade(move |socket| serve(socket, registration, opening, auth.db)))
}

/// `426 Upgrade Required`, for a plain request to the endpoint.
fn upgrade_required() -> Response {
    let problem = Problem::from_status(StatusCode::UPGRADE_REQUIRED)
        .with_detail("Open the realtime stream with a WebSocket handshake.");
    let mut response = problem.into_response();
    response
        .headers_mut()
        .insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    response
}

/// How a refused registration answers.
fn refusal(refused: Refused) -> ApiError {
    match refused {
        Refused::PerPerson => ApiError::Throttled {
            detail: "You have as many live connections open as allowed. Close a tab or an app, \
                     then try again.",
            retry_after_secs: 30,
        },
        Refused::PerIp => ApiError::Throttled {
            detail: "This address has as many live connections open as allowed. Try again later.",
            retry_after_secs: 30,
        },
        Refused::Full => ApiError::Busy {
            detail: "The server has as many live connections as it takes. Try again shortly.",
            retry_after_secs: 5,
        },
        Refused::NotRunning => ApiError::Busy {
            detail: "Live updates are starting or stopping. Try again shortly.",
            retry_after_secs: 5,
        },
    }
}

/// How a socket opens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Opening {
    /// No cursor: just `ready`.
    Fresh,
    /// A cursor that can't be used: `resync`, then `ready`.
    Resync,
    /// Replay the events after this one, then `ready`.
    Resume(i64),
}

/// Whether `cursor` can be resumed from: sealed by this stream's key, no older than the resume
/// window, and not ahead of where this socket starts.
fn opening(realtime: &Realtime, cursor: Option<&str>, registration: &Registration) -> Opening {
    let Some(cursor) = cursor else {
        return Opening::Fresh;
    };
    let Some(position) = realtime.key().and_then(|key| key.open(cursor)) else {
        return Opening::Resync;
    };
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let window = i64::try_from(realtime.limits().resume_window.as_secs()).unwrap_or(i64::MAX);
    let usable = (0..=registration.conn.start).contains(&position.id)
        && position.at >= now.saturating_sub(window)
        && position.at <= now + CLOCK_SKEW_SECS;
    if usable {
        Opening::Resume(position.id)
    } else {
        Opening::Resync
    }
}

/// Why a socket's session ended.
enum Ended {
    /// The server closes it, saying why.
    Close(Close),
    /// The client closed it: answer its close frame.
    PeerClosed,
    /// The connection is gone.
    Gone,
}

/// Runs one socket until it closes, then unregisters it.
async fn serve(
    mut socket: WebSocket,
    mut registration: Registration,
    opening: Opening,
    db: PgPool,
) {
    let ended = match run(&mut socket, &mut registration, opening, &db).await {
        Err(ended) => ended,
        Ok(never) => match never {},
    };
    match ended {
        Ended::Close(why) => close(&mut socket, why).await,
        // Reading on sends the reply tungstenite queued for the client's close frame.
        Ended::PeerClosed => drop(timeout(CLOSE_WAIT, socket.recv()).await),
        Ended::Gone => {}
    }
}

/// Sends a close frame saying why, then waits a moment for the client's.
async fn close(socket: &mut WebSocket, why: Close) {
    let frame = CloseFrame {
        code: why.code(),
        reason: Utf8Bytes::from_static(why.reason()),
    };
    let sent = timeout(CLOSE_WAIT, socket.send(Message::Close(Some(frame)))).await;
    if matches!(sent, Ok(Ok(()))) {
        let _ = timeout(CLOSE_WAIT, async {
            while let Some(Ok(_)) = socket.recv().await {}
        })
        .await;
    }
}

async fn run(
    socket: &mut WebSocket,
    registration: &mut Registration,
    opening: Opening,
    db: &PgPool,
) -> Result<Infallible, Ended> {
    let realtime = registration.realtime.clone();
    let limits = realtime.limits().clone();
    let key = realtime.key().ok_or(Ended::Close(Close::Failed))?;
    let start = registration.start();
    match opening {
        Opening::Fresh => {}
        Opening::Resync => {
            let resync = socket_message(key, start, RealtimeEvent::Resync(EmptyData {}));
            send(socket, &mut registration.close, resync, &limits).await?;
        }
        Opening::Resume(from) => replay(socket, registration, db, key, from, &limits).await?,
    }
    let mut position = start;
    let ready = RealtimeEvent::Ready(ReadyData {
        heartbeat_seconds: limits.heartbeat.as_secs(),
    });
    send(
        socket,
        &mut registration.close,
        socket_message(key, position, ready),
        &limits,
    )
    .await?;

    let mut ticks = tokio::time::interval_at(Instant::now() + limits.heartbeat, limits.heartbeat);
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut heard = Instant::now();
    let mut rate = ClientRate::new(&limits, heard);
    let mut cursor = Cursor::default();
    // A receiver of its own for the loop, as the futures `select!` races live through its arms.
    let mut closing = registration.close.clone();
    loop {
        tokio::select! {
            biased;
            why = closed(&mut closing) => return Err(Ended::Close(why)),
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) => return Err(Ended::PeerClosed),
                Some(Ok(message)) => {
                    heard = Instant::now();
                    // Pings are answered by tungstenite; pongs only say the client is there.
                    let text = match &message {
                        Message::Text(text) => Some(text.as_str()),
                        Message::Binary(_) => None,
                        _ => continue,
                    };
                    match rate.take(heard) {
                        Take::Handle => listen(&realtime, &registration.conn, text),
                        Take::Drop => {}
                        Take::Close => return Err(Ended::Close(Close::TooMany)),
                    }
                }
                Some(Err(error)) if is_too_big(&error) => return Err(Ended::Close(Close::TooBig)),
                Some(Err(_)) | None => return Err(Ended::Gone),
            },
            queued = registration.queue.recv() => {
                // The hub keeps the sender while the socket is registered.
                match queued.ok_or(Ended::Close(Close::Failed))? {
                    Queued::Event(outgoing) => {
                        let text = Message::Text(outgoing.text);
                        send(socket, &mut registration.close, text, &limits).await?;
                        position = outgoing.position;
                    }
                    Queued::Ephemeral(text) => {
                        let text = Message::Text(with_cursor(cursor.id(key, position), &text));
                        send(socket, &mut registration.close, text, &limits).await?;
                    }
                }
            }
            // Nothing from the client (not even a pong) for the idle timeout: it's gone quiet.
            () = tokio::time::sleep_until(heard + limits.idle_timeout) => {
                return Err(Ended::Close(Close::Idle));
            }
            _ = ticks.tick() => {
                send(socket, &mut registration.close, Message::Ping(Bytes::new()), &limits).await?;
                // Read before looking at the queue: once it's empty, every event up to `routed`
                // has been sent or wasn't for this socket, so the cursor can move on.
                let routed = realtime.routed();
                if registration.queue.is_empty() && routed >= position.id {
                    position = Position {
                        id: routed,
                        at: OffsetDateTime::now_utc().unix_timestamp(),
                    };
                }
                let heartbeat = RealtimeEvent::Heartbeat(EmptyData {});
                send(socket, &mut registration.close, socket_message(key, position, heartbeat), &limits)
                    .await?;
            }
        }
    }
}

/// Acts on a client message that's within the rate (`None` for a binary one, which is ignored,
/// as are types this server doesn't know and frames it can't read).
fn listen(realtime: &Realtime, conn: &Conn, text: Option<&str>) {
    let Some(message) = text.and_then(|text| serde_json::from_str(text).ok()) else {
        return;
    };
    match message {
        RealtimeClientMessage::TypingStart(data) => realtime.typing(TypingSignal {
            user: conn.user,
            conversation: data.conversation_id,
            started: true,
        }),
        RealtimeClientMessage::TypingStop(data) => realtime.typing(TypingSignal {
            user: conn.user,
            conversation: data.conversation_id,
            started: false,
        }),
        RealtimeClientMessage::PresenceSet(data) => realtime.set_in_use(conn, data.active),
        RealtimeClientMessage::PresenceWatch(data) => realtime.watch(conn, &data.user_ids),
    }
}

/// What to do with a client message, by the socket's rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Take {
    Handle,
    /// Over the rate: dropped.
    Drop,
    /// A flood: more than [`Limits::client_flood`] within the window.
    Close,
}

/// A socket's client messages: a bucket of [`Limits::client_burst`] that earns one back every
/// [`Limits::client_message_interval`], and a count of every message (dropped ones too) in
/// windows of [`Limits::client_flood_window`], each opened by the first message after the last
/// one ended.
#[derive(Debug)]
struct ClientRate {
    burst: f64,
    interval: Duration,
    flood: u32,
    window: Duration,
    tokens: f64,
    refilled: Instant,
    window_start: Instant,
    in_window: u32,
}

impl ClientRate {
    fn new(limits: &Limits, now: Instant) -> Self {
        let burst = f64::from(limits.client_burst);
        Self {
            burst,
            interval: limits.client_message_interval,
            flood: limits.client_flood,
            window: limits.client_flood_window,
            tokens: burst,
            refilled: now,
            window_start: now,
            in_window: 0,
        }
    }

    fn take(&mut self, now: Instant) -> Take {
        if now.saturating_duration_since(self.window_start) >= self.window {
            self.window_start = now;
            self.in_window = 0;
        }
        self.in_window = self.in_window.saturating_add(1);
        if self.in_window > self.flood {
            return Take::Close;
        }
        let earned = now.saturating_duration_since(self.refilled).as_secs_f64()
            / self.interval.as_secs_f64().max(f64::EPSILON);
        self.tokens = (self.tokens + earned).min(self.burst);
        self.refilled = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            Take::Handle
        } else {
            Take::Drop
        }
    }
}

/// The socket's current cursor, sealed once per position, which ephemeral messages repeat.
#[derive(Debug, Default)]
struct Cursor {
    sealed: Option<(Position, String)>,
}

impl Cursor {
    fn id(&mut self, key: &CursorKey, position: Position) -> &str {
        if self.sealed.as_ref().is_none_or(|(at, _)| *at != position) {
            self.sealed = Some((position, key.seal(position)));
        }
        self.sealed.as_ref().map_or("", |(_, id)| id.as_str())
    }
}

/// Sends the events after `from`, up to where this socket starts, that its person may receive
/// now; or only `resync` when there are more than [`Limits::max_replay`] of them, since
/// refetching is cheaper by then. What's counted is what this person may receive, with count
/// changes merged across every page read (not just within one, whose bounds depend on all
/// activity), so neither the answer nor what's sent depends on activity they can't see.
async fn replay(
    socket: &mut WebSocket,
    registration: &mut Registration,
    db: &PgPool,
    key: &CursorKey,
    from: i64,
    limits: &Limits,
) -> Result<(), Ended> {
    let start = registration.start();
    let user = registration.conn.user;
    let failed = |error: &dyn std::fmt::Display| {
        tracing::warn!(error = %error, "can't replay realtime events");
        Ended::Close(Close::Failed)
    };
    let mut missed = Missed::default();
    let mut after = from;
    while after < start.id {
        let (events, last) = dispatch::read(db, after, Some(start.id))
            .await
            .map_err(|error| failed(&error))?;
        let Some(last) = last else {
            break;
        };
        after = last;
        let prepared = dispatch::prepare(db, key, events, &[user])
            .await
            .map_err(|error| failed(&format!("{error:#}")))?;
        for event in prepared {
            missed.push(event.merge, event.outgoing.text);
        }
        if missed.len() > limits.max_replay {
            let resync = socket_message(key, start, RealtimeEvent::Resync(EmptyData {}));
            return send(socket, &mut registration.close, resync, limits).await;
        }
    }
    for text in missed.into_texts() {
        send(socket, &mut registration.close, Message::Text(text), limits).await?;
    }
    Ok(())
}

/// The messages a replay will send, in order, keeping only the last of those merged on the same
/// key (each carries the counts as they are now, so the last says everything).
#[derive(Default)]
struct Missed {
    texts: Vec<Option<Utf8Bytes>>,
    latest: HashMap<MergeKey, usize>,
    len: usize,
}

impl Missed {
    fn push(&mut self, merge: Option<MergeKey>, text: Utf8Bytes) {
        let index = self.texts.len();
        let replaced = merge.and_then(|key| self.latest.insert(key, index));
        match replaced {
            Some(earlier) => self.texts[earlier] = None,
            None => self.len += 1,
        }
        self.texts.push(Some(text));
        if self.texts.len() > 2 * self.len + 64 {
            self.compact();
        }
    }

    /// Drops the gaps left by merged messages, so memory follows what will be sent, however
    /// many changes were merged.
    fn compact(&mut self) {
        let mut kept = Vec::with_capacity(self.len);
        let mut moved = HashMap::with_capacity(self.latest.len());
        for (index, text) in std::mem::take(&mut self.texts).into_iter().enumerate() {
            if let Some(text) = text {
                moved.insert(index, kept.len());
                kept.push(Some(text));
            }
        }
        for index in self.latest.values_mut() {
            *index = moved[index];
        }
        self.texts = kept;
    }

    /// How many will be sent. It never goes down as more are pushed.
    fn len(&self) -> usize {
        self.len
    }

    fn into_texts(self) -> impl Iterator<Item = Utf8Bytes> {
        self.texts.into_iter().flatten()
    }
}

/// A message of the socket's own (`resync`, `ready`, `heartbeat`) at `position`, sent now.
fn socket_message(key: &CursorKey, position: Position, event: RealtimeEvent) -> Message {
    let message = RealtimeMessage {
        id: key.seal(position),
        event,
        at: OffsetDateTime::now_utc(),
    };
    Message::Text(Utf8Bytes::from(
        serde_json::to_string(&message).expect("messages serialize"),
    ))
}

/// Sends `message` within the send timeout, unless the socket is asked to close first.
async fn send(
    socket: &mut WebSocket,
    close: &mut watch::Receiver<Option<Close>>,
    message: Message,
    limits: &Limits,
) -> Result<(), Ended> {
    if let Some(why) = *close.borrow() {
        return Err(Ended::Close(why));
    }
    tokio::select! {
        biased;
        why = closed(close) => Err(Ended::Close(why)),
        sent = timeout(limits.send_timeout, socket.send(message)) => match sent {
            Ok(Ok(())) => Ok(()),
            Ok(Err(_)) => Err(Ended::Gone),
            Err(_) => Err(Ended::Close(Close::TooSlow)),
        },
    }
}

/// Completes when the socket is asked to close, with why.
async fn closed(close: &mut watch::Receiver<Option<Close>>) -> Close {
    match close.wait_for(Option::is_some).await {
        Ok(why) => why.unwrap_or(Close::Failed),
        // The hub dropped its sender: the socket was unregistered.
        Err(_) => Close::Failed,
    }
}

/// Whether a read failed because the client sent a message or frame over the limit.
fn is_too_big(error: &axum::Error) -> bool {
    std::error::Error::source(error)
        .and_then(|source| source.downcast_ref::<tungstenite::Error>())
        .is_some_and(|error| matches!(error, tungstenite::Error::Capacity(_)))
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    #[test]
    fn clients_send_bursts_of_twenty_then_one_a_second() {
        let limits = Limits::default();
        let start = Instant::now();
        let mut rate = ClientRate::new(&limits, start);

        let burst: Vec<Take> = (0..21).map(|_| rate.take(start)).collect();
        assert!(burst[..20].iter().all(|take| *take == Take::Handle));
        assert_eq!(burst[20], Take::Drop);
        assert_eq!(rate.take(start + Duration::from_millis(900)), Take::Drop);
        assert_eq!(rate.take(start + Duration::from_secs(2)), Take::Handle);
        // Sixty a minute, steadily, always goes through.
        let later = start + Duration::from_secs(120);
        let mut steady = ClientRate::new(&limits, later);
        for n in 0..180 {
            assert_eq!(
                steady.take(later + Duration::from_secs(n)),
                Take::Handle,
                "{n}"
            );
        }
    }

    #[test]
    fn more_than_a_hundred_and_twenty_in_a_minute_close_the_socket() {
        let limits = Limits::default();
        let start = Instant::now();
        let mut rate = ClientRate::new(&limits, start);

        for n in 0..120 {
            assert_ne!(
                rate.take(start + Duration::from_millis(n * 400)),
                Take::Close,
                "{n}"
            );
        }
        assert_eq!(
            rate.take(start + Duration::from_millis(59_000)),
            Take::Close
        );

        // The count starts again with the first message after a minute.
        let mut rate = ClientRate::new(&limits, start);
        for _ in 0..120 {
            rate.take(start);
        }
        assert_ne!(rate.take(start + Duration::from_secs(60)), Take::Close);
    }

    #[test]
    fn replays_keep_the_last_of_merged_messages_in_order() {
        let (post, other) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let mut missed = Missed::default();
        missed.push(None, "created".into());
        // Enough merged changes to compact several times on the way.
        for n in 0..500 {
            missed.push(Some(MergeKey::Poll(post)), format!("poll {n}").into());
            if n == 100 {
                missed.push(Some(MergeKey::Seen(other)), "seen".into());
            }
        }
        missed.push(None, "deleted".into());
        missed.push(Some(MergeKey::Seen(other)), "seen again".into());

        assert_eq!(missed.len(), 4);
        let texts: Vec<String> = missed.into_texts().map(|text| text.to_string()).collect();
        assert_eq!(texts, ["created", "poll 499", "deleted", "seen again"]);
    }
}
