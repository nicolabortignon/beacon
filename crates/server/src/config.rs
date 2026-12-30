//! Runtime configuration, read from `BEACON_*` environment variables.

use std::fmt;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::str::FromStr;

use axum::http::Uri;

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
    /// Where people reach Beacon (`BEACON_PUBLIC_URL`), such as `https://beacon.example.com`:
    /// the base of invite links, the expected `Origin` of browser requests, and whether session
    /// cookies are `Secure`. Without it, each request's own origin is used.
    pub public_url: Option<PublicUrl>,
}

/// The origin people reach Beacon at, normalised: lowercase, without a default port or a
/// trailing slash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicUrl {
    origin: String,
    https: bool,
}

impl PublicUrl {
    /// `https://beacon.example.com`, or with a port: `http://nas.local:8091`.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn is_https(&self) -> bool {
        self.https
    }
}

impl FromStr for PublicUrl {
    type Err = ConfigError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let invalid = || ConfigError::InvalidPublicUrl(value.to_owned());
        let uri: Uri = value.parse().map_err(|_| invalid())?;
        let https = match uri.scheme_str().map(str::to_ascii_lowercase).as_deref() {
            Some("https") => true,
            Some("http") => false,
            _ => return Err(invalid()),
        };
        let authority = uri.authority().ok_or_else(invalid)?;
        let path_is_root = matches!(uri.path(), "" | "/");
        if !path_is_root || uri.query().is_some() || authority.as_str().contains('@') {
            return Err(invalid());
        }
        let host = authority.host().to_ascii_lowercase();
        if host.is_empty() {
            return Err(invalid());
        }
        let default_port = if https { 443 } else { 80 };
        let origin = match authority.port_u16() {
            Some(port) if port != default_port => {
                format!("{}://{host}:{port}", if https { "https" } else { "http" })
            }
            _ => format!("{}://{host}", if https { "https" } else { "http" }),
        };
        Ok(Self { origin, https })
    }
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
    #[error(
        "BEACON_PUBLIC_URL must be an http or https origin without a path, such as \
         https://beacon.example.com (got {0:?})"
    )]
    InvalidPublicUrl(String),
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
        let public_url = var("BEACON_PUBLIC_URL")
            .map(|value| value.parse())
            .transpose()?;

        Ok(Self {
            bind,
            database_url: var("BEACON_DATABASE_URL"),
            web_dir: PathBuf::from(var("BEACON_WEB_DIR").as_deref().unwrap_or(DEFAULT_WEB_DIR)),
            log_filter: var("BEACON_LOG").unwrap_or_else(|| DEFAULT_LOG_FILTER.to_owned()),
            log_format,
            git_sha: var("BEACON_GIT_SHA").unwrap_or_else(|| DEFAULT_GIT_SHA.to_owned()),
            public_url,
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
            .field(
                "public_url",
                &self.public_url.as_ref().map(PublicUrl::origin),
            )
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
        assert_eq!(config.public_url, None);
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
            ("BEACON_PUBLIC_URL", "https://beacon.example.com"),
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
                public_url: Some("https://beacon.example.com".parse().unwrap()),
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
        assert_eq!(
            config_from(&[("BEACON_PUBLIC_URL", "beacon.example.com")]),
            Err(ConfigError::InvalidPublicUrl(
                "beacon.example.com".to_owned()
            ))
        );
    }

    #[test]
    fn public_urls_are_normalised_origins() {
        let origin = |value: &str| {
            value
                .parse::<PublicUrl>()
                .map(|url| url.origin().to_owned())
        };

        assert_eq!(
            origin("https://Beacon.Example.com/").as_deref(),
            Ok("https://beacon.example.com")
        );
        assert_eq!(
            origin("https://beacon.example.com:443").as_deref(),
            Ok("https://beacon.example.com")
        );
        assert_eq!(
            origin("http://nas.local:8091").as_deref(),
            Ok("http://nas.local:8091")
        );
        assert_eq!(
            origin("http://[::1]:8080").as_deref(),
            Ok("http://[::1]:8080")
        );
        assert!(
            "https://beacon.example.com"
                .parse::<PublicUrl>()
                .unwrap()
                .is_https()
        );
        assert!(!"http://nas.local".parse::<PublicUrl>().unwrap().is_https());
    }

    #[test]
    fn public_urls_must_be_bare_web_origins() {
        for value in [
            "beacon.example.com",
            "ftp://beacon.example.com",
            "https://beacon.example.com/beacon",
            "https://beacon.example.com/?x=1",
            "https://user:pass@beacon.example.com",
            "/relative",
        ] {
            assert_eq!(
                value.parse::<PublicUrl>(),
                Err(ConfigError::InvalidPublicUrl(value.to_owned())),
                "{value}"
            );
        }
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
