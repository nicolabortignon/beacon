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
/// Upload size limit, in MiB, when `BEACON_UPLOAD_MAX_MB` is unset.
pub const DEFAULT_UPLOAD_MAX_MB: u32 = 100;
/// The values `BEACON_UPLOAD_MAX_MB` may take, in MiB.
pub const UPLOAD_MAX_MB_RANGE: std::ops::RangeInclusive<u32> = 1..=2048;
/// The largest address space of a media worker, in MiB, when `BEACON_MEDIA_WORKER_MEMORY_MB` is
/// unset.
pub const DEFAULT_MEDIA_WORKER_MEMORY_MB: u32 = 1024;
/// The values `BEACON_HSTS_MAX_AGE` may take, in seconds: 0 (which tells browsers to forget an
/// earlier value) to two years.
pub const HSTS_MAX_AGE_RANGE: std::ops::RangeInclusive<u32> = 0..=63_072_000;
/// The values `BEACON_MEDIA_WORKER_MEMORY_MB` may take, in MiB.
pub const MEDIA_WORKER_MEMORY_MB_RANGE: std::ops::RangeInclusive<u32> = 256..=4096;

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
    /// Reverse proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` headers are believed
    /// (`BEACON_TRUSTED_PROXIES`): a comma-separated list of addresses or CIDR ranges, such as
    /// `172.18.0.2` or `10.0.0.0/8, ::1`. Empty by default: the headers are then ignored and the
    /// connecting address is the client's, because anyone can send them.
    ///
    /// - Published straight from Docker (as on the NAS), connections keep the client's real
    ///   address: leave it empty.
    /// - Behind a reverse proxy such as Caddy, set the proxy's address. Otherwise every client
    ///   appears to come from the proxy and shares its rate limits.
    pub trusted_proxies: TrustedProxies,
    /// Where uploads and link-preview images are stored (`BEACON_MEDIA_DIR`). Serving requires
    /// it, and refuses to start when it's unset or can't be written, so a stack set up before
    /// media existed never keeps uploads inside its container. The other commands don't need it.
    pub media_dir: Option<PathBuf>,
    /// The largest upload, in MiB (`BEACON_UPLOAD_MAX_MB`): 1 to 2048, 100 by default.
    pub upload_max_mb: u32,
    /// The media worker, which reads and decodes every image in a process of its own
    /// (`BEACON_MEDIA_WORKER`). Unset, it's `beacon-media-worker` next to the server's
    /// executable, as the image has it.
    pub media_worker: Option<PathBuf>,
    /// The largest address space a media worker gets, in MiB (`BEACON_MEDIA_WORKER_MEMORY_MB`):
    /// 256 to 4096, 1024 by default, which is above anything the processing budget lets through.
    pub media_worker_memory_mb: u32,
    /// Whether Beacon fetches link previews (`BEACON_LINK_PREVIEWS`: `on`, the default, or
    /// `off`). Off, nothing is fetched and no previews are shown.
    pub link_previews: bool,
    /// Addresses link previews never fetch from (`BEACON_LINK_PREVIEW_DENY`), on top of the
    /// built-in rules, which it can only narrow: a comma-separated list of addresses or CIDR
    /// ranges. List the organisation's own public address, so a preview can't come back into the
    /// LAN through the router. Empty by default.
    pub link_preview_deny: Vec<IpNet>,
    /// Whether owners may add and remove sample data (`BEACON_SAMPLE_DATA`: `on` or `off`, the
    /// default). Off, the sample-data endpoints answer 404. Meant for staging and demos only.
    pub sample_data: bool,
    /// How long browsers should reach Beacon over HTTPS only, in seconds
    /// (`BEACON_HSTS_MAX_AGE`): when it's set, `Strict-Transport-Security` is sent on requests
    /// Beacon takes to be HTTPS (an https `BEACON_PUBLIC_URL`, or a trusted proxy's word), and
    /// browsers ignore it on any that reach it over plain HTTP. Off by default, because HSTS
    /// binds every port of the host name: set it only when Beacon has a host name of its own,
    /// start small (300) and raise it later.
    pub hsts_max_age: Option<u32>,
}

/// Reverse proxies allowed to report the client's address and scheme. See
/// [`Config::trusted_proxies`].
#[derive(Clone, Default, PartialEq, Eq)]
pub struct TrustedProxies(Vec<IpNet>);

impl TrustedProxies {
    /// Whether `ip` is one of the trusted proxies.
    pub fn contains(&self, ip: IpAddr) -> bool {
        self.0.iter().any(|net| net.contains(ip))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl FromStr for TrustedProxies {
    type Err = ConfigError;

    /// `10.0.0.0/8, 192.168.1.10, ::1`: addresses and CIDR ranges, separated by commas.
    fn from_str(value: &str) -> Result<Self, Self::Err> {
        networks(value, ConfigError::InvalidTrustedProxy).map(Self)
    }
}

/// `10.0.0.0/8, 192.168.1.10, ::1`: addresses and CIDR ranges, separated by commas. The first
/// entry that isn't one is reported with `invalid`.
fn networks(value: &str, invalid: fn(String) -> ConfigError) -> Result<Vec<IpNet>, ConfigError> {
    value
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(|entry| entry.parse().map_err(|()| invalid(entry.to_owned())))
        .collect()
}

impl fmt::Debug for TrustedProxies {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(&self.0).finish()
    }
}

/// An IP network: an address and a prefix length, such as `10.0.0.0/8`. A bare address is a
/// network of one.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct IpNet {
    network: IpAddr,
    prefix: u8,
}

impl IpNet {
    /// The network's first address: the one given, with the bits after the prefix cleared.
    pub fn network(&self) -> IpAddr {
        self.network
    }

    /// The prefix length: 32 or 128 for a single address.
    pub fn prefix(&self) -> u8 {
        self.prefix
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        match (self.network, ip.to_canonical()) {
            (IpAddr::V4(network), IpAddr::V4(ip)) => {
                u32::from(ip) & v4_mask(self.prefix) == u32::from(network)
            }
            (IpAddr::V6(network), IpAddr::V6(ip)) => {
                u128::from(ip) & v6_mask(self.prefix) == u128::from(network)
            }
            _ => false,
        }
    }
}

/// The netmask of an IPv4 prefix length (at most 32).
fn v4_mask(prefix: u8) -> u32 {
    u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0)
}

/// The netmask of an IPv6 prefix length (at most 128).
fn v6_mask(prefix: u8) -> u128 {
    u128::MAX.checked_shl(128 - u32::from(prefix)).unwrap_or(0)
}

impl FromStr for IpNet {
    type Err = ();

    fn from_str(value: &str) -> Result<Self, ()> {
        let (address, prefix) = match value.split_once('/') {
            Some((address, prefix)) => (address, Some(prefix)),
            None => (value, None),
        };
        let address = address.parse::<IpAddr>().map_err(|_| ())?.to_canonical();
        let max = if address.is_ipv4() { 32 } else { 128 };
        let prefix = match prefix {
            Some(prefix) => prefix.parse::<u8>().map_err(|_| ())?,
            None => max,
        };
        if prefix > max {
            return Err(());
        }
        // Keep only the network bits, so `10.1.2.3/8` means `10.0.0.0/8`.
        let network = match address {
            IpAddr::V4(ip) => IpAddr::V4((u32::from(ip) & v4_mask(prefix)).into()),
            IpAddr::V6(ip) => IpAddr::V6((u128::from(ip) & v6_mask(prefix)).into()),
        };
        Ok(Self { network, prefix })
    }
}

impl fmt::Debug for IpNet {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.network, self.prefix)
    }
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
    #[error(
        "BEACON_TRUSTED_PROXIES must list IP addresses or CIDR ranges separated by commas, such \
         as 172.18.0.2 or 10.0.0.0/8 (got {0:?})"
    )]
    InvalidTrustedProxy(String),
    #[error("BEACON_UPLOAD_MAX_MB must be a whole number of MiB from 1 to 2048 (got {0:?})")]
    InvalidUploadMax(String),
    #[error(
        "BEACON_MEDIA_WORKER_MEMORY_MB must be a whole number of MiB from 256 to 4096 (got {0:?})"
    )]
    InvalidMediaWorkerMemory(String),
    #[error("BEACON_LINK_PREVIEWS must be \"on\" or \"off\" (got {0:?})")]
    InvalidLinkPreviews(String),
    #[error(
        "BEACON_LINK_PREVIEW_DENY must list IP addresses or CIDR ranges separated by commas, such \
         as 203.0.113.7 or 198.51.100.0/24 (got {0:?})"
    )]
    InvalidLinkPreviewDeny(String),
    #[error("BEACON_SAMPLE_DATA must be \"on\" or \"off\" (got {0:?})")]
    InvalidSampleData(String),
    #[error(
        "BEACON_HSTS_MAX_AGE must be a whole number of seconds from 0 to 63072000, such as 300 \
         (got {0:?})"
    )]
    InvalidHstsMaxAge(String),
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
        let trusted_proxies = var("BEACON_TRUSTED_PROXIES")
            .map(|value| value.parse())
            .transpose()?
            .unwrap_or_default();
        let upload_max_mb = match var("BEACON_UPLOAD_MAX_MB") {
            Some(value) => value
                .parse()
                .ok()
                .filter(|mb| UPLOAD_MAX_MB_RANGE.contains(mb))
                .ok_or(ConfigError::InvalidUploadMax(value))?,
            None => DEFAULT_UPLOAD_MAX_MB,
        };
        let media_worker_memory_mb = match var("BEACON_MEDIA_WORKER_MEMORY_MB") {
            Some(value) => value
                .parse()
                .ok()
                .filter(|mb| MEDIA_WORKER_MEMORY_MB_RANGE.contains(mb))
                .ok_or(ConfigError::InvalidMediaWorkerMemory(value))?,
            None => DEFAULT_MEDIA_WORKER_MEMORY_MB,
        };
        let link_previews = match var("BEACON_LINK_PREVIEWS") {
            Some(value) if value.eq_ignore_ascii_case("on") => true,
            Some(value) if value.eq_ignore_ascii_case("off") => false,
            Some(value) => return Err(ConfigError::InvalidLinkPreviews(value)),
            None => true,
        };
        let link_preview_deny = var("BEACON_LINK_PREVIEW_DENY")
            .map(|value| networks(&value, ConfigError::InvalidLinkPreviewDeny))
            .transpose()?
            .unwrap_or_default();
        let sample_data = match var("BEACON_SAMPLE_DATA") {
            Some(value) if value.eq_ignore_ascii_case("on") => true,
            Some(value) if value.eq_ignore_ascii_case("off") => false,
            Some(value) => return Err(ConfigError::InvalidSampleData(value)),
            None => false,
        };
        let hsts_max_age = var("BEACON_HSTS_MAX_AGE")
            .map(|value| {
                value
                    .parse()
                    .ok()
                    .filter(|seconds| HSTS_MAX_AGE_RANGE.contains(seconds))
                    .ok_or(ConfigError::InvalidHstsMaxAge(value))
            })
            .transpose()?;

        Ok(Self {
            bind,
            database_url: var("BEACON_DATABASE_URL"),
            web_dir: PathBuf::from(var("BEACON_WEB_DIR").as_deref().unwrap_or(DEFAULT_WEB_DIR)),
            log_filter: var("BEACON_LOG").unwrap_or_else(|| DEFAULT_LOG_FILTER.to_owned()),
            log_format,
            git_sha: var("BEACON_GIT_SHA").unwrap_or_else(|| DEFAULT_GIT_SHA.to_owned()),
            public_url,
            trusted_proxies,
            media_dir: var("BEACON_MEDIA_DIR").map(PathBuf::from),
            upload_max_mb,
            media_worker: var("BEACON_MEDIA_WORKER").map(PathBuf::from),
            media_worker_memory_mb,
            link_previews,
            link_preview_deny,
            sample_data,
            hsts_max_age,
        })
    }

    /// The upload size limit in bytes.
    pub fn upload_max_bytes(&self) -> u64 {
        u64::from(self.upload_max_mb) * 1024 * 1024
    }

    /// The largest address space of a media worker, in bytes.
    pub fn media_worker_memory_bytes(&self) -> u64 {
        u64::from(self.media_worker_memory_mb) * 1024 * 1024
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
            .field("trusted_proxies", &self.trusted_proxies)
            .field("media_dir", &self.media_dir)
            .field("upload_max_mb", &self.upload_max_mb)
            .field("media_worker", &self.media_worker)
            .field("media_worker_memory_mb", &self.media_worker_memory_mb)
            .field("link_previews", &self.link_previews)
            .field("link_preview_deny", &self.link_preview_deny)
            .field("sample_data", &self.sample_data)
            .field("hsts_max_age", &self.hsts_max_age)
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
        assert!(config.trusted_proxies.is_empty());
        assert_eq!(config.media_dir, None);
        assert_eq!(config.upload_max_mb, 100);
        assert_eq!(config.upload_max_bytes(), 100 * 1024 * 1024);
        assert_eq!(config.media_worker, None);
        assert_eq!(config.media_worker_memory_mb, 1024);
        assert_eq!(config.media_worker_memory_bytes(), 1024 * 1024 * 1024);
        assert!(config.link_previews);
        assert!(config.link_preview_deny.is_empty());
        assert!(!config.sample_data);
        assert_eq!(config.hsts_max_age, None);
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
            ("BEACON_TRUSTED_PROXIES", "172.18.0.2"),
            ("BEACON_MEDIA_DIR", "/var/lib/beacon/media"),
            ("BEACON_UPLOAD_MAX_MB", "250"),
            ("BEACON_MEDIA_WORKER", "/opt/beacon/beacon-media-worker"),
            ("BEACON_MEDIA_WORKER_MEMORY_MB", "512"),
            ("BEACON_LINK_PREVIEWS", "off"),
            ("BEACON_LINK_PREVIEW_DENY", "203.0.113.7"),
            ("BEACON_SAMPLE_DATA", "on"),
            ("BEACON_HSTS_MAX_AGE", "300"),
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
                trusted_proxies: "172.18.0.2".parse().unwrap(),
                media_dir: Some(PathBuf::from("/var/lib/beacon/media")),
                upload_max_mb: 250,
                media_worker: Some(PathBuf::from("/opt/beacon/beacon-media-worker")),
                media_worker_memory_mb: 512,
                link_previews: false,
                link_preview_deny: vec!["203.0.113.7".parse().unwrap()],
                sample_data: true,
                hsts_max_age: Some(300),
            }
        );
    }

    #[test]
    fn hsts_max_age_is_0_to_two_years_and_off_by_default() {
        let max_age = |value: &str| config_from(&[("BEACON_HSTS_MAX_AGE", value)]);

        assert_eq!(max_age("300").unwrap().hsts_max_age, Some(300));
        assert_eq!(
            max_age(" 63072000 ").unwrap().hsts_max_age,
            Some(63_072_000)
        );
        assert_eq!(max_age("0").unwrap().hsts_max_age, Some(0));
        assert_eq!(max_age("").unwrap().hsts_max_age, None, "blank is unset");
        for bad in ["63072001", "-1", "1y", "on", "3.5"] {
            assert_eq!(
                max_age(bad),
                Err(ConfigError::InvalidHstsMaxAge(bad.to_owned())),
                "{bad}"
            );
        }
    }

    #[test]
    fn sample_data_is_on_or_off_and_off_by_default() {
        let sample_data = |value: &str| config_from(&[("BEACON_SAMPLE_DATA", value)]);

        assert!(sample_data("on").unwrap().sample_data);
        assert!(sample_data(" ON ").unwrap().sample_data);
        assert!(!sample_data("off").unwrap().sample_data);
        assert!(!sample_data("Off").unwrap().sample_data);
        assert!(!sample_data("").unwrap().sample_data, "blank is unset");
        for bad in ["true", "1", "yes", "enabled"] {
            assert_eq!(
                sample_data(bad),
                Err(ConfigError::InvalidSampleData(bad.to_owned())),
                "{bad}"
            );
        }
    }

    #[test]
    fn upload_limits_are_1_to_2048_mib() {
        let limit = |value: &str| config_from(&[("BEACON_UPLOAD_MAX_MB", value)]);

        assert_eq!(limit("1").unwrap().upload_max_bytes(), 1024 * 1024);
        assert_eq!(limit(" 2048 ").unwrap().upload_max_mb, 2048);
        for bad in ["0", "2049", "-1", "1.5", "100MB", "lots"] {
            assert_eq!(
                limit(bad),
                Err(ConfigError::InvalidUploadMax(bad.to_owned())),
                "{bad}"
            );
        }
    }

    #[test]
    fn media_workers_get_256_to_4096_mib() {
        let memory = |value: &str| config_from(&[("BEACON_MEDIA_WORKER_MEMORY_MB", value)]);

        assert_eq!(
            memory("256").unwrap().media_worker_memory_bytes(),
            256 * 1024 * 1024
        );
        assert_eq!(memory(" 4096 ").unwrap().media_worker_memory_mb, 4096);
        for bad in ["255", "4097", "0", "-1", "1.5", "1GB", "lots"] {
            assert_eq!(
                memory(bad),
                Err(ConfigError::InvalidMediaWorkerMemory(bad.to_owned())),
                "{bad}"
            );
        }
    }

    #[test]
    fn link_previews_are_on_or_off() {
        let previews = |value: &str| config_from(&[("BEACON_LINK_PREVIEWS", value)]);

        assert!(previews("on").unwrap().link_previews);
        assert!(previews("ON").unwrap().link_previews);
        assert!(!previews("off").unwrap().link_previews);
        assert!(!previews("Off").unwrap().link_previews);
        assert_eq!(
            previews("false"),
            Err(ConfigError::InvalidLinkPreviews("false".to_owned()))
        );
    }

    #[test]
    fn the_link_preview_deny_list_holds_addresses_and_ranges() {
        let config = config_from(&[(
            "BEACON_LINK_PREVIEW_DENY",
            "203.0.113.7, 198.51.100.0/24,2001:db8::/32, ::ffff:192.0.2.1,",
        )])
        .unwrap();

        assert_eq!(
            format!("{:?}", config.link_preview_deny),
            "[203.0.113.7/32, 198.51.100.0/24, 2001:db8::/32, 192.0.2.1/32]"
        );
        let first = config.link_preview_deny[1];
        assert_eq!(
            (first.network(), first.prefix()),
            ("198.51.100.0".parse().unwrap(), 24)
        );
    }

    #[test]
    fn an_unusable_link_preview_deny_entry_is_refused_by_name() {
        for (value, entry) in [
            ("nope", "nope"),
            ("203.0.113.0/33", "203.0.113.0/33"),
            ("198.51.100.1, example.com", "example.com"),
            ("2001:db8::/129", "2001:db8::/129"),
            ("203.0.113.0/", "203.0.113.0/"),
        ] {
            let error = config_from(&[("BEACON_LINK_PREVIEW_DENY", value)]).unwrap_err();

            assert_eq!(
                error,
                ConfigError::InvalidLinkPreviewDeny(entry.to_owned()),
                "{value}"
            );
            assert!(
                error
                    .to_string()
                    .starts_with("BEACON_LINK_PREVIEW_DENY must list IP addresses or CIDR ranges"),
                "{error}"
            );
        }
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
    fn trusted_proxies_are_addresses_and_ranges() {
        let proxies: TrustedProxies = "10.0.0.0/8, 192.168.1.10,::1, fd00::/8,".parse().unwrap();

        for inside in [
            "10.200.3.4",
            "192.168.1.10",
            "::1",
            "fd12:3456::1",
            "::ffff:10.0.0.1",
        ] {
            assert!(proxies.contains(inside.parse().unwrap()), "{inside}");
        }
        for outside in ["11.0.0.1", "192.168.1.11", "::2", "fe80::1", "203.0.113.9"] {
            assert!(!proxies.contains(outside.parse().unwrap()), "{outside}");
        }
        assert_eq!(
            format!("{proxies:?}"),
            "[10.0.0.0/8, 192.168.1.10/32, ::1/128, fd00::/8]"
        );
    }

    #[test]
    fn host_bits_in_a_range_are_ignored() {
        let proxies: TrustedProxies = "10.1.2.3/8, 0.0.0.0/0".parse().unwrap();

        assert_eq!(format!("{proxies:?}"), "[10.0.0.0/8, 0.0.0.0/0]");
        assert!(
            proxies.contains("203.0.113.9".parse().unwrap()),
            "/0 is everything"
        );
    }

    #[test]
    fn unusable_trusted_proxies_are_rejected() {
        for value in [
            "nope",
            "10.0.0.0/33",
            "::1/129",
            "10.0.0.0/x",
            "10.0.0.0/8, 300.1.1.1",
        ] {
            let error = config_from(&[("BEACON_TRUSTED_PROXIES", value)]).unwrap_err();
            assert!(
                matches!(error, ConfigError::InvalidTrustedProxy(_)),
                "{value}: {error}"
            );
        }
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
