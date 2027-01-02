//! Beacon's server: the HTTP API, database access and web app hosting behind the
//! `beacon-server` binary.

pub mod announcements;
pub mod audit;
pub mod audit_log;
pub mod auth;
pub mod chat;
pub mod cleanup;
pub mod comments;
pub mod config;
pub mod content;
pub mod db;
pub mod deployment;
pub mod engagement;
pub mod feed;
pub mod groups;
pub mod groups_admin;
pub mod hashtags;
pub mod healthcheck;
pub mod http;
pub mod invites;
pub mod jobs;
pub mod link_previews;
pub mod media;
pub mod moderation;
pub mod notifications;
pub mod openapi;
pub mod org_chart;
pub mod organisation;
mod page;
pub mod password_resets;
pub mod people_admin;
pub mod people_import;
pub mod photos;
pub mod policy;
pub mod polls;
pub mod post_settings;
pub mod posts;
pub mod preferences;
pub mod reactions;
pub mod realtime;
pub mod required_groups;
pub mod sample_data;
pub mod search;
mod server;
pub mod setup;
mod state;
pub mod users;
mod validate;
pub mod views;

pub use http::app;
pub use server::{run, serve};
pub use state::AppState;

/// The server version, compiled in from the Cargo workspace version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
