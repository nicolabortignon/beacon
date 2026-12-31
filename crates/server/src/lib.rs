//! Beacon's server: the HTTP API, database access and web app hosting behind the
//! `beacon-server` binary.

pub mod config;
pub mod db;
pub mod healthcheck;
pub mod http;
pub mod openapi;
mod server;
mod state;

pub use http::app;
pub use server::{run, serve};
pub use state::AppState;

/// The server version, compiled in from the Cargo workspace version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
