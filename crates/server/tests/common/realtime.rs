//! Driving the realtime stream in tests: a real server on `127.0.0.1` with its dispatcher, and a
//! WebSocket client (tokio-tungstenite) that reads messages, close frames and refusals.

use std::net::SocketAddr;
use std::time::Duration;

use axum::http::StatusCode;
use beacon_server::auth::token::Token;
use beacon_server::realtime::Limits;
use beacon_server::{AppState, realtime, serve};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::net::{TcpSocket, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use uuid::Uuid;

use super::accounts::TestApp;
use super::groups::Person;

/// How long tests wait for something that should happen.
pub const PATIENCE: Duration = Duration::from_secs(5);

/// Limits for tests: the defaults, with no heartbeat or session check during a test, and each
/// count change sent as it comes (tests that need them set them).
pub fn test_limits() -> Limits {
    Limits {
        heartbeat: Duration::from_secs(3600),
        idle_timeout: Duration::from_secs(3600),
        session_check: Duration::from_secs(3600),
        count_window: Duration::ZERO,
        ..Limits::default()
    }
}

/// A test app whose realtime stream runs by `limits`.
pub fn app_with(db: sqlx::PgPool, limits: Limits) -> TestApp {
    TestApp::with_state(AppState::for_tests().with_realtime_limits(limits), db)
}

/// A server for `app` on `127.0.0.1`, with its realtime dispatcher running.
pub struct TestServer {
    pub address: SocketAddr,
    pub app: TestApp,
    stop: Option<oneshot::Sender<()>>,
    serving: Option<JoinHandle<()>>,
    dispatcher: JoinHandle<()>,
}

impl TestServer {
    pub async fn start(app: &TestApp) -> Self {
        Self::start_with(app, None).await
    }

    /// A server whose accepted sockets get a send buffer of `send_buffer` bytes, so a client
    /// that stops reading backs up quickly.
    pub async fn start_with(app: &TestApp, send_buffer: Option<u32>) -> Self {
        let socket = TcpSocket::new_v4().unwrap();
        if let Some(size) = send_buffer {
            socket.set_send_buffer_size(size).unwrap();
        }
        socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let listener = socket.listen(128).unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, stopped) = oneshot::channel::<()>();
        let state = app.state.clone();
        let serving = tokio::spawn(async move {
            serve(listener, state, async {
                let _ = stopped.await;
            })
            .await
            .unwrap();
        });
        let dispatcher = tokio::spawn(realtime::run(app.state.clone(), app.db.clone()));
        let server = Self {
            address,
            app: app.clone(),
            stop: Some(stop),
            serving: Some(serving),
            dispatcher,
        };
        for _ in 0..500 {
            if app.state.realtime().is_running() {
                server.caught_up().await;
                return server;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the realtime stream never started");
    }

    /// Waits until the dispatcher has numbered and delivered everything written so far, so a
    /// socket opened next hears only what happens after.
    pub async fn caught_up(&self) {
        let realtime = self.app.state.realtime();
        for _ in 0..500 {
            let (waiting, last): (i64, i64) = sqlx::query_as(
                "select (select count(*) from realtime_outbox), \
                        (select last_id from realtime_state)",
            )
            .fetch_one(&self.app.db)
            .await
            .unwrap();
            if waiting == 0 && realtime.routed() >= last {
                return;
            }
            realtime.wake();
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the dispatcher never caught up");
    }

    /// Shuts the server down as SIGTERM does, and waits for it to finish.
    pub async fn shut_down(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(serving) = self.serving.take() {
            serving.await.unwrap();
        }
    }

    pub fn url(&self, cursor: Option<&str>) -> String {
        match cursor {
            Some(cursor) => format!("ws://{}/api/v1/realtime?cursor={cursor}", self.address),
            None => format!("ws://{}/api/v1/realtime", self.address),
        }
    }

    /// Beacon's own origin, as the web app's pages send it.
    pub fn origin(&self) -> String {
        format!("http://{}", self.address)
    }

    /// Opens a socket as `person` (a bearer token).
    pub async fn connect(&self, person: &Person) -> Socket {
        self.connect_after(person, None).await
    }

    /// Opens a socket as `person`, resuming after `cursor`.
    pub async fn connect_after(&self, person: &Person, cursor: Option<&str>) -> Socket {
        self.open(Handshake::bearer(&person.token).cursor(cursor))
            .await
            .unwrap_or_else(|refused| panic!("the handshake was refused: {refused:?}"))
    }

    /// Opens a socket as `person` and reads up to its `ready`, returning the socket.
    pub async fn ready(&self, person: &Person) -> Socket {
        let mut socket = self.connect(person).await;
        socket.expect("ready").await;
        socket
    }

    /// Opens a socket with `handshake`, or says how it was refused.
    pub async fn open(&self, handshake: Handshake) -> Result<Socket, Refusal> {
        let stream = match handshake.receive_buffer {
            Some(size) => {
                let socket = TcpSocket::new_v4().unwrap();
                socket.set_recv_buffer_size(size).unwrap();
                socket.connect(self.address).await.unwrap()
            }
            None => TcpStream::connect(self.address).await.unwrap(),
        };
        let url = match &handshake.cursor {
            Some(cursor) => self.url(Some(cursor)),
            None => self.url(None),
        };
        let mut request = url.into_client_request().unwrap();
        for (name, value) in &handshake.headers {
            request
                .headers_mut()
                .insert(*name, HeaderValue::from_str(value).unwrap());
        }
        match tokio_tungstenite::client_async(request, stream).await {
            Ok((stream, _)) => Ok(Socket { stream }),
            Err(WsError::Http(response)) => {
                let status = response.status();
                let retry_after = response
                    .headers()
                    .get("retry-after")
                    .map(|value| value.to_str().unwrap().to_owned());
                let body = response
                    .body()
                    .as_deref()
                    .map(|bytes| serde_json::from_slice(bytes).unwrap())
                    .unwrap_or(Value::Null);
                Err(Refusal {
                    status,
                    code: body.get("code").cloned().unwrap_or(Value::Null),
                    retry_after,
                })
            }
            Err(error) => panic!("the handshake failed: {error}"),
        }
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.dispatcher.abort();
        if let Some(serving) = &self.serving {
            serving.abort();
        }
    }
}

/// How a handshake was refused.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    pub status: StatusCode,
    pub code: Value,
    pub retry_after: Option<String>,
}

/// A handshake under construction.
#[derive(Debug, Clone, Default)]
pub struct Handshake {
    headers: Vec<(&'static str, String)>,
    cursor: Option<String>,
    receive_buffer: Option<u32>,
}

impl Handshake {
    pub fn anonymous() -> Self {
        Self::default()
    }

    pub fn bearer(token: &str) -> Self {
        Self::default().header("authorization", &format!("Bearer {token}"))
    }

    pub fn cookie(token: &str) -> Self {
        Self::default().header("cookie", &format!("beacon_session={token}"))
    }

    pub fn header(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.to_owned()));
        self
    }

    pub fn origin(self, origin: &str) -> Self {
        self.header("origin", origin)
    }

    pub fn cursor(mut self, cursor: Option<&str>) -> Self {
        self.cursor = cursor.map(str::to_owned);
        self
    }

    /// Connects with a receive buffer of `size` bytes, for a client that stops reading.
    pub fn receive_buffer(mut self, size: u32) -> Self {
        self.receive_buffer = Some(size);
        self
    }
}

/// What a socket read next.
#[derive(Debug, Clone, PartialEq)]
pub enum Read {
    Message(Value),
    /// A close frame, with its code.
    Closed(u16),
    /// The connection ended without a close frame.
    Ended,
}

/// A client socket.
pub struct Socket {
    stream: WebSocketStream<TcpStream>,
}

impl Socket {
    /// The next thing read: a message (pings and pongs are skipped), a close frame or the end.
    /// Panics after [`PATIENCE`].
    pub async fn read(&mut self) -> Read {
        self.read_within(PATIENCE)
            .await
            .expect("the server sent nothing")
    }

    /// The next thing read within `wait`, if anything.
    pub async fn read_within(&mut self, wait: Duration) -> Option<Read> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let next = tokio::time::timeout_at(deadline, self.stream.next())
                .await
                .ok()?;
            return Some(match next {
                Some(Ok(Message::Text(text))) => {
                    Read::Message(serde_json::from_str(&text).unwrap())
                }
                Some(Ok(Message::Close(frame))) => {
                    Read::Closed(frame.map_or(1005, |frame| u16::from(frame.code)))
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                Some(Ok(other)) => panic!("unexpected message {other:?}"),
                Some(Err(_)) | None => Read::Ended,
            });
        }
    }

    /// The next message, which must be of `kind`; returns it whole.
    pub async fn expect(&mut self, kind: &str) -> Value {
        match self.read().await {
            Read::Message(message) => {
                assert_eq!(message["type"], kind, "{message}");
                message
            }
            other => panic!("expected {kind}, got {other:?}"),
        }
    }

    /// The next message that isn't a heartbeat, which must be of `kind`; returns its `data`.
    pub async fn event(&mut self, kind: &str) -> Value {
        loop {
            match self.read().await {
                Read::Message(message) if message["type"] == "heartbeat" => continue,
                Read::Message(message) => {
                    assert_eq!(message["type"], kind, "{message}");
                    return message["data"].clone();
                }
                other => panic!("expected {kind}, got {other:?}"),
            }
        }
    }

    /// The close code the server ends with, skipping any messages before it.
    pub async fn close_code(&mut self) -> Option<u16> {
        loop {
            match self.read().await {
                Read::Message(_) => continue,
                Read::Closed(code) => return Some(code),
                Read::Ended => return None,
            }
        }
    }

    /// Asserts nothing but heartbeats arrives within `wait`.
    pub async fn assert_quiet(&mut self, wait: Duration) {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            match self.read_within(left).await {
                None => return,
                Some(Read::Message(message)) if message["type"] == "heartbeat" => continue,
                Some(other) => panic!("expected nothing, got {other:?}"),
            }
        }
    }

    pub async fn send_text(&mut self, text: String) {
        self.stream.send(Message::text(text)).await.unwrap();
    }

    /// Closes from the client side.
    pub async fn close(mut self) {
        let _ = self.stream.close(None).await;
    }
}

impl TestApp {
    /// A web session for `person`, straight in the database, returning its cookie value.
    pub async fn web_session(&self, person: &Person) -> String {
        let token = Token::generate();
        sqlx::query(
            "insert into sessions (user_id, token_hash, client, expires_at) \
             values ($1, $2, 'web', now() + interval '1 day')",
        )
        .bind(person.id)
        .bind(&token.hash()[..])
        .execute(&self.db)
        .await
        .unwrap();
        token.as_str().to_owned()
    }

    /// The ID of the session with `token`.
    pub async fn session_id(&self, token: &str) -> Uuid {
        let hash = beacon_server::auth::token::hash_token(token).expect("a session token");
        sqlx::query_scalar("select id from sessions where token_hash = $1")
            .bind(&hash[..])
            .fetch_one(&self.db)
            .await
            .unwrap()
    }
}
