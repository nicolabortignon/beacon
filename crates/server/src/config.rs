//! Runtime configuration, read from `BEACON_*` environment variables.

use std::fmt;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::str::FromStr;

/// Listen address used when `BEACON_BIND` is unset.
pub const DEFAULT_BIND: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 8080);
/// Web app directory used when `BEACON_WEB_DIR` is unset (its location in the container image).
pub const DEFAULT_WEB_DIR: &str = "/app/web";
/// `tracing` filter used when `BEACON_LOG` is unset.
pub const DEFAULT_LOG_FILTER: &str = "info";
/// Commit reported when `BEACON_GIT_SHA` is unset.
pub const DEFAULT_GIT_SHA: &str = "dev";

/// Server configuration.
#[derive(Clone, PartialEq, Eq)]
pub struct Config {
    /// Listen address (`BEACON_BIND`).
    pub bind: SocketAddr,
    /// Postgres connection URL (`BEACON_DATABASE_URL`). Without one the server still runs, but
    /// reports that it isn't ready.
    pub database_url: Option<String>,
    /// Directory of the built web app (`BEACON_WEB_DIR`).
    pub web_dir: PathBuf,
    /// `tracing` filter directives (`BEACON_LOG`), such as `info,sqlx=warn`.
    pub log_filter: String,
    /// Log output format (`BEACON_LOG_FORMAT`).
    pub log_format: LogFormat,
    /// Git commit the server was built from (`BEACON_GIT_SHA`).
    pub git_sha: String,
}

/// Log output format.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LogFormat {
    /// One JSON object per line, for containers and log collectors.
    #[default]
    Json,
    /// Human-readable lines, for development.
    Pretty,
}

/// A configuration value the server can't use.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    #[error("BEACON_BIND must be an IP address and port, such as 0.0.0.0:8080 (got {0:?})")]
    InvalidBind(String),
    #[error("BEACON_LOG_FORMAT must be \"json\" or \"pretty\" (got {0:?})")]
    InvalidLogFormat(String),
}

impl Config {
    /// Reads the configuration from the process environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Reads the configuration through `lookup`, which returns a variable's value by name.
    /// Blank values count as unset.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let var = |name: &str| {
            lookup(name)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };

        let bind = match var("BEACON_BIND") {
            Some(value) => value.parse().map_err(|_| ConfigError::InvalidBind(value))?,
            None => DEFAULT_BIND,
        };
        let log_format = match var("BEACON_LOG_FORMAT") {
            Some(value) => value.parse()?,
            None => LogFormat::default(),
        };

        Ok(Self {
            bind,
            database_url: var("BEACON_DATABASE_URL"),
            web_dir: PathBuf::from(var("BEACON_WEB_DIR").as_deref().unwrap_or(DEFAULT_WEB_DIR)),
            log_filter: var("BEACON_LOG").unwrap_or_else(|| DEFAULT_LOG_FILTER.to_owned()),
            log_format,
            git_sha: var("BEACON_GIT_SHA").unwrap_or_else(|| DEFAULT_GIT_SHA.to_owned()),
        })
    }
}

impl FromStr for LogFormat {
    type Err = ConfigError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.eq_ignore_ascii_case("json") {
            Ok(Self::Json)
        } else if value.eq_ignore_ascii_case("pretty") {
            Ok(Self::Pretty)
        } else {
            Err(ConfigError::InvalidLogFormat(value.to_owned()))
        }
    }
}

/// Hides the database URL, which usually contains a password.
impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("bind", &self.bind)
            .field(
                "database_url",
                &self.database_url.as_ref().map(|_| "<redacted>"),
            )
            .field("web_dir", &self.web_dir)
            .field("log_filter", &self.log_filter)
            .field("log_format", &self.log_format)
            .field("git_sha", &self.git_sha)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn config_from(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let vars: HashMap<&str, &str> = vars.iter().copied().collect();
        Config::from_lookup(|name| vars.get(name).map(|value| (*value).to_owned()))
    }

    #[test]
    fn defaults_apply_when_nothing_is_set() {
        let config = config_from(&[]).unwrap();

        assert_eq!(config.bind, "0.0.0.0:8080".parse().unwrap());
        assert_eq!(config.database_url, None);
        assert_eq!(config.web_dir, PathBuf::from("/app/web"));
        assert_eq!(config.log_filter, "info");
        assert_eq!(config.log_format, LogFormat::Json);
        assert_eq!(config.git_sha, "dev");
    }

    #[test]
    fn every_variable_is_read() {
        let config = config_from(&[
            ("BEACON_BIND", "127.0.0.1:9000"),
            (
                "BEACON_DATABASE_URL",
                "postgres://beacon:beacon@localhost:5432/beacon",
            ),
            ("BEACON_WEB_DIR", "apps/web/dist"),
            ("BEACON_LOG", "debug,sqlx=warn"),
            ("BEACON_LOG_FORMAT", "pretty"),
            ("BEACON_GIT_SHA", "548b888"),
        ])
        .unwrap();

        assert_eq!(
            config,
            Config {
                bind: "127.0.0.1:9000".parse().unwrap(),
                database_url: Some("postgres://beacon:beacon@localhost:5432/beacon".to_owned()),
                web_dir: PathBuf::from("apps/web/dist"),
                log_filter: "debug,sqlx=warn".to_owned(),
                log_format: LogFormat::Pretty,
                git_sha: "548b888".to_owned(),
            }
        );
    }

    #[test]
    fn blank_values_count_as_unset() {
        let config = config_from(&[
            ("BEACON_BIND", "  "),
            ("BEACON_DATABASE_URL", ""),
            ("BEACON_GIT_SHA", " "),
        ])
        .unwrap();

        assert_eq!(config.bind, DEFAULT_BIND);
        assert_eq!(config.database_url, None);
        assert_eq!(config.git_sha, DEFAULT_GIT_SHA);
    }

    #[test]
    fn log_format_ignores_case() {
        assert_eq!("JSON".parse::<LogFormat>(), Ok(LogFormat::Json));
        assert_eq!("Pretty".parse::<LogFormat>(), Ok(LogFormat::Pretty));
    }

    #[test]
    fn unusable_values_are_rejected() {
        assert_eq!(
            config_from(&[("BEACON_BIND", "localhost")]),
            Err(ConfigError::InvalidBind("localhost".to_owned()))
        );
        assert_eq!(
            config_from(&[("BEACON_LOG_FORMAT", "xml")]),
            Err(ConfigError::InvalidLogFormat("xml".to_owned()))
        );
    }

    #[test]
    fn debug_output_hides_the_database_url() {
        let config = config_from(&[(
            "BEACON_DATABASE_URL",
            "postgres://beacon:s3cret@db:5432/beacon",
        )])
        .unwrap();

        let debug = format!("{config:?}");

        assert!(!debug.contains("s3cret"), "{debug}");
        assert!(debug.contains("<redacted>"), "{debug}");
    }
}
