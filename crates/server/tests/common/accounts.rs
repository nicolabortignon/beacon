//! Driving the accounts API in tests: a server on a test database, requests from a given IP,
//! and shortcuts for setting up the organisation and signing people in.

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Method, Request, Response, StatusCode, header};
use beacon_server::media::Media;
use beacon_server::media::sandbox::Worker;
use beacon_server::media::store::LocalStore;
use beacon_server::{AppState, app, setup};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::{body_json, send};

/// A password that passes the rules.
pub const PASSWORD: &str = "correct horse battery staple";
/// Where test requests come from unless they say otherwise.
pub const CLIENT_IP: &str = "203.0.113.10";
/// The `Host` test requests are sent to.
pub const HOST: &str = "beacon.test";

/// The upload limit of test servers: 1 MiB, so tests can go past it cheaply.
pub const UPLOAD_MAX_BYTES: u64 = 1024 * 1024;

/// A Beacon server on a test database, with media in a temporary directory of its own.
#[derive(Clone)]
pub struct TestApp {
    pub state: AppState,
    pub db: PgPool,
    media_root: Arc<tempfile::TempDir>,
}

impl TestApp {
    pub fn new(db: PgPool) -> Self {
        Self::with_state(AppState::for_tests(), db)
    }

    /// A server with `state`, which gets media in a temporary directory unless it has some.
    pub fn with_state(state: AppState, db: PgPool) -> Self {
        let media_root = Arc::new(tempfile::tempdir().expect("a temporary media directory"));
        let state = match state.media() {
            Some(_) => state,
            None => state.with_media(test_media(media_root.path())),
        };
        state.set_db(db.clone()).expect("a fresh state has no pool");
        Self {
            state,
            db,
            media_root,
        }
    }

    /// The directory this server keeps media in.
    pub fn media_root(&self) -> &Path {
        self.media_root.path()
    }

    pub async fn send(&self, call: Call) -> Response<Body> {
        send(app(self.state.clone()), call.build()).await
    }

    /// Completes first-run setup as a mobile client, returning the owner's bearer token.
    pub async fn set_up(&self) -> SignedIn {
        let token = setup::issue_setup_token(&self.db)
            .await
            .unwrap()
            .expect("setup isn't complete yet");
        let response = self
            .send(Call::post("/api/v1/setup").json(json!({
                "setupToken": token.as_str(),
                "orgName": "Example Ltd",
                "owner": {"email": "owner@example.com", "displayName": "Olive Owner", "password": PASSWORD},
                "client": "mobile",
            })))
            .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        SignedIn::from_body(body_json(response).await)
    }

    /// Creates an active account directly in the database, with the test password.
    pub async fn create_user(&self, email: &str, name: &str, role: &str) -> Uuid {
        let id = Uuid::now_v7();
        let hash = beacon_server::auth::password::hash_blocking(PASSWORD).unwrap();
        sqlx::query(
            "insert into users (id, email, display_name, org_role) values ($1, $2, $3, $4)",
        )
        .bind(id)
        .bind(email)
        .bind(name)
        .bind(role)
        .execute(&self.db)
        .await
        .unwrap();
        sqlx::query("insert into identities (user_id, provider, subject) values ($1, 'local', $2)")
            .bind(id)
            .bind(id.to_string())
            .execute(&self.db)
            .await
            .unwrap();
        sqlx::query("insert into password_credentials (user_id, password_hash) values ($1, $2)")
            .bind(id)
            .bind(hash)
            .execute(&self.db)
            .await
            .unwrap();
        id
    }

    /// Signs in as a mobile client.
    pub async fn sign_in(&self, email: &str) -> SignedIn {
        let response = self
            .send(Call::post("/api/v1/auth/login").json(json!({
                "email": email, "password": PASSWORD, "client": "mobile",
            })))
            .await;
        assert_eq!(response.status(), StatusCode::OK, "signing in as {email}");
        SignedIn::from_body(body_json(response).await)
    }

    /// Signs in as a web client, returning the session cookie's value.
    pub async fn sign_in_web(&self, email: &str) -> String {
        let response = self
            .send(Call::post("/api/v1/auth/login").json(json!({
                "email": email, "password": PASSWORD, "client": "web",
            })))
            .await;
        assert_eq!(response.status(), StatusCode::OK, "signing in as {email}");
        session_cookie(&response).expect("a session cookie")
    }

    /// The audit entries with `action`, oldest first.
    pub async fn audit(&self, action: &str) -> Vec<AuditRow> {
        sqlx::query_as(
            "select actor_user_id, target_type, target_id, details, host(ip) as ip \
             from audit_log where action = $1 order by created_at, id",
        )
        .bind(action)
        .fetch_all(&self.db)
        .await
        .unwrap()
    }
}

/// Media stored in `root`, with test servers' upload limit and the real media worker.
pub fn test_media(root: &Path) -> Media {
    Media::new(
        LocalStore::open(root).expect("the media directory can be written"),
        UPLOAD_MAX_BYTES,
    )
    .with_worker(test_worker())
}

/// The media worker cargo built for these tests, with the default limits.
pub fn test_worker() -> Worker {
    Worker::new(env!("CARGO_BIN_EXE_beacon-media-worker")).expect("cargo gives an absolute path")
}

#[derive(Debug, sqlx::FromRow)]
pub struct AuditRow {
    pub actor_user_id: Option<Uuid>,
    pub target_type: String,
    pub target_id: Option<Uuid>,
    pub details: Value,
    pub ip: Option<String>,
}

/// A signed-in mobile client.
#[derive(Debug, Clone)]
pub struct SignedIn {
    pub token: String,
    pub user: Value,
}

impl SignedIn {
    fn from_body(body: Value) -> Self {
        Self {
            token: body["token"].as_str().expect("a token").to_owned(),
            user: body["user"].clone(),
        }
    }

    pub fn id(&self) -> Uuid {
        self.user["id"].as_str().unwrap().parse().unwrap()
    }
}

/// The value of the `beacon_session` cookie a response sets.
pub fn session_cookie(response: &Response<Body>) -> Option<String> {
    let set_cookie = response.headers().get(header::SET_COOKIE)?.to_str().ok()?;
    let value = set_cookie
        .strip_prefix("beacon_session=")?
        .split(';')
        .next()?;
    (!value.is_empty()).then(|| value.to_owned())
}

/// A request under construction. By default it comes from [`CLIENT_IP`] and is sent to
/// [`HOST`].
pub struct Call {
    method: Method,
    uri: String,
    headers: Vec<(header::HeaderName, String)>,
    body: CallBody,
    peer: SocketAddr,
}

enum CallBody {
    Empty,
    Json(Value),
    Raw(Body),
}

impl Call {
    pub fn new(method: Method, uri: &str) -> Self {
        Self {
            method,
            uri: uri.to_owned(),
            headers: vec![(header::HOST, HOST.to_owned())],
            body: CallBody::Empty,
            peer: SocketAddr::new(CLIENT_IP.parse().unwrap(), 40_000),
        }
    }

    pub fn get(uri: &str) -> Self {
        Self::new(Method::GET, uri)
    }

    pub fn post(uri: &str) -> Self {
        Self::new(Method::POST, uri)
    }

    pub fn patch(uri: &str) -> Self {
        Self::new(Method::PATCH, uri)
    }

    pub fn put(uri: &str) -> Self {
        Self::new(Method::PUT, uri)
    }

    pub fn delete(uri: &str) -> Self {
        Self::new(Method::DELETE, uri)
    }

    pub fn json(mut self, body: Value) -> Self {
        self.body = CallBody::Json(body);
        self
    }

    /// Sends `bytes` as the body, with its `Content-Type` and `Content-Length`, as clients do.
    pub fn bytes(self, content_type: &str, bytes: Vec<u8>) -> Self {
        let length = bytes.len().to_string();
        self.header(header::CONTENT_TYPE, content_type)
            .header(header::CONTENT_LENGTH, &length)
            .body(Body::from(bytes))
    }

    /// Sends `body` as it is: headers such as `Content-Type` are up to the caller.
    pub fn body(mut self, body: Body) -> Self {
        self.body = CallBody::Raw(body);
        self
    }

    pub fn header(mut self, name: header::HeaderName, value: &str) -> Self {
        self.headers.retain(|(existing, _)| *existing != name);
        self.headers.push((name, value.to_owned()));
        self
    }

    /// Authenticates with a mobile bearer token.
    pub fn bearer(self, token: &str) -> Self {
        self.header(header::AUTHORIZATION, &format!("Bearer {token}"))
    }

    /// Authenticates with the web session cookie, as the web app does (with its
    /// `X-Beacon-Client: web` header).
    pub fn cookie(self, token: &str) -> Self {
        self.raw_cookie(token)
            .header(header::HeaderName::from_static("x-beacon-client"), "web")
    }

    /// Sends the session cookie without the web app's header, as a cross-site form would.
    pub fn raw_cookie(self, token: &str) -> Self {
        self.header(header::COOKIE, &format!("beacon_session={token}"))
    }

    pub fn with_ip(mut self, ip: &str) -> Self {
        self.peer = SocketAddr::new(ip.parse().unwrap(), 40_000);
        self
    }

    fn build(self) -> Request<Body> {
        let mut request = Request::builder().method(self.method).uri(self.uri);
        for (name, value) in self.headers {
            request = request.header(name, value);
        }
        let body = match self.body {
            CallBody::Json(body) => {
                request = request.header(header::CONTENT_TYPE, "application/json");
                Body::from(body.to_string())
            }
            CallBody::Raw(body) => body,
            CallBody::Empty => Body::empty(),
        };
        request
            .extension(ConnectInfo(self.peer))
            .body(body)
            .unwrap()
    }
}
