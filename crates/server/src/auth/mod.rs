//! Authentication: passwords, tokens, sessions (a cookie for web, a bearer token for mobile),
//! CSRF checks and rate limits.

pub mod csrf;
pub(crate) mod handlers;
pub mod password;
pub mod rate_limit;
pub mod session;
pub mod token;
