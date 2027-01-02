//! Authentication: passwords (and changing them), tokens, sessions (a cookie for web, a bearer
//! token for mobile), CSRF checks and rate limits.

use std::fmt;

use serde::Deserialize;

pub mod csrf;
pub(crate) mod handlers;
pub mod password;
pub(crate) mod password_change;
pub mod rate_limit;
pub mod session;
pub mod token;

/// A secret sent in a request, such as a password or the setup token. `Debug` never shows it,
/// so logging a request by mistake can't leak it.
#[derive(Clone, Deserialize)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn into_inner(self) -> String {
        self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<redacted>")
    }
}
