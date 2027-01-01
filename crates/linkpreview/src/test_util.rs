//! The test seam, so tests can fetch from a server on 127.0.0.1, which production never can.
//!
//! This module and `Fetcher::with_test_seam` exist only under `cfg(test)` or the `test-util`
//! feature. Enable the feature from `[dev-dependencies]` only:
//!
//! ```toml
//! [dev-dependencies]
//! beacon-linkpreview = { path = "../linkpreview", features = ["test-util"] }
//! ```
//!
//! Cargo's feature resolver (version 2 and later; the workspace uses 3) doesn't carry
//! dev-dependency features into normal builds, so the release build
//! (`cargo build --release -p beacon-server`) never compiles this module. Never list the feature
//! under `[dependencies]`, where it would reach production.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use rustls::pki_types::CertificateDer;

use crate::address::is_public;
pub use crate::fetch::Limits;
use crate::fetch::{ConfigError, FetchConfig, Fetcher};
use crate::guard::{Names, Policy};

/// What a test fetcher does differently from production: which addresses and ports it may reach,
/// how names resolve, its limits, and which certificates it trusts.
pub struct TestSeam {
    allow_ip: Arc<dyn Fn(IpAddr) -> bool + Send + Sync>,
    allow_port: Arc<dyn Fn(u16) -> bool + Send + Sync>,
    hosts: HashMap<String, Vec<IpAddr>>,
    limits: Limits,
    roots: Vec<CertificateDer<'static>>,
}

impl TestSeam {
    /// Production's rules with one exception: `server`'s IP address and port are allowed too.
    ///
    /// Host names resolve only as [`TestSeam::host`] says; the system resolver is never asked.
    pub fn allowing(server: SocketAddr) -> TestSeam {
        TestSeam {
            allow_ip: Arc::new(move |ip| is_public(ip) || ip == server.ip()),
            allow_port: Arc::new(move |port| matches!(port, 80 | 443) || port == server.port()),
            hosts: HashMap::new(),
            limits: Limits::DEFAULT,
            roots: Vec::new(),
        }
    }

    /// Makes `name` resolve to `addresses`, which the rules still filter.
    pub fn host(mut self, name: &str, addresses: &[IpAddr]) -> TestSeam {
        self.hosts
            .insert(name.to_ascii_lowercase(), addresses.to_vec());
        self
    }

    /// Replaces the limits, for example to time out sooner.
    pub fn limits(mut self, limits: Limits) -> TestSeam {
        self.limits = limits;
        self
    }

    /// Trusts `certificate` (DER) as a root, besides Mozilla's, for a local TLS server.
    pub fn trusting(mut self, certificate: &[u8]) -> TestSeam {
        self.roots.push(CertificateDer::from(certificate.to_vec()));
        self
    }
}

impl Fetcher {
    /// A fetcher that follows `seam` instead of production's rules. For tests only.
    pub fn with_test_seam(config: FetchConfig, seam: TestSeam) -> Result<Fetcher, ConfigError> {
        let policy = Policy::custom(seam.allow_ip, seam.allow_port);
        Fetcher::build(
            &config,
            policy,
            Names::Fixed(Arc::new(seam.hosts)),
            seam.limits,
            seam.roots,
        )
    }
}
