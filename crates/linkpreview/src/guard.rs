//! Where the fetcher may connect: the address and port policy, and the resolver that applies it
//! to every host name before a connection opens.

use std::error::Error;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use url::{Host, Url};

use crate::address::{carried_ipv4, in_network, is_public};
use crate::fetch::PreviewError;

/// The addresses and ports the fetcher may connect to.
///
/// Production's policy is [`Policy::production`]. The other variants, and so any way to reach a
/// private address, exist only under `cfg(test)` or the `test-util` feature.
#[derive(Clone)]
pub(crate) struct Policy {
    ip: IpRule,
    port: PortRule,
    /// Networks refused whatever the rule says.
    deny: Vec<(IpAddr, u8)>,
}

#[derive(Clone)]
enum IpRule {
    /// [`is_public`].
    Public,
    #[cfg(any(test, feature = "test-util"))]
    Custom(Arc<dyn Fn(IpAddr) -> bool + Send + Sync>),
}

#[derive(Clone)]
enum PortRule {
    /// 80 and 443.
    Web,
    #[cfg(any(test, feature = "test-util"))]
    Custom(Arc<dyn Fn(u16) -> bool + Send + Sync>),
}

impl Policy {
    pub(crate) fn production() -> Policy {
        Policy {
            ip: IpRule::Public,
            port: PortRule::Web,
            deny: Vec::new(),
        }
    }

    #[cfg(any(test, feature = "test-util"))]
    pub(crate) fn custom(
        ip: Arc<dyn Fn(IpAddr) -> bool + Send + Sync>,
        port: Arc<dyn Fn(u16) -> bool + Send + Sync>,
    ) -> Policy {
        Policy {
            ip: IpRule::Custom(ip),
            port: PortRule::Custom(port),
            deny: Vec::new(),
        }
    }

    /// Narrows the policy: addresses in `networks` are refused too, and so are IPv6 addresses
    /// that deliver to an IPv4 address in them.
    pub(crate) fn denying(mut self, networks: Vec<(IpAddr, u8)>) -> Policy {
        self.deny = networks;
        self
    }

    pub(crate) fn allows_ip(&self, ip: IpAddr) -> bool {
        let allowed = match &self.ip {
            IpRule::Public => is_public(ip),
            #[cfg(any(test, feature = "test-util"))]
            IpRule::Custom(rule) => rule(ip),
        };
        allowed && !self.denies(ip)
    }

    fn denies(&self, ip: IpAddr) -> bool {
        let carried = match ip {
            IpAddr::V6(ip) => carried_ipv4(ip).map(IpAddr::V4),
            IpAddr::V4(_) => None,
        };
        self.deny.iter().any(|&(net, len)| {
            in_network(ip, net, len) || carried.is_some_and(|ipv4| in_network(ipv4, net, len))
        })
    }

    fn allows_port(&self, port: u16) -> bool {
        match &self.port {
            PortRule::Web => matches!(port, 80 | 443),
            #[cfg(any(test, feature = "test-util"))]
            PortRule::Custom(rule) => rule(port),
        }
    }

    /// Everything about `url` that can be checked before connecting: `http` or `https` without
    /// credentials, an allowed port, and an allowed address when the host is an IP address.
    /// reqwest connects to IP addresses without asking the resolver, so this is their only check;
    /// host names are checked as they resolve.
    pub(crate) fn check(&self, url: &Url) -> Result<(), PreviewError> {
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(PreviewError::InvalidUrl);
        }
        let port = url
            .port_or_known_default()
            .ok_or(PreviewError::InvalidUrl)?;
        if !self.allows_port(port) {
            return Err(PreviewError::PortNotAllowed(port));
        }
        let allowed = match url.host() {
            Some(Host::Domain(_)) => true,
            Some(Host::Ipv4(ip)) => self.allows_ip(IpAddr::V4(ip)),
            Some(Host::Ipv6(ip)) => self.allows_ip(IpAddr::V6(ip)),
            None => return Err(PreviewError::InvalidUrl),
        };
        if allowed {
            Ok(())
        } else {
            Err(PreviewError::AddressNotAllowed)
        }
    }
}

/// How host names become addresses.
#[derive(Clone)]
pub(crate) enum Names {
    /// The operating system's resolver.
    System,
    /// A fixed table; other names don't resolve.
    #[cfg(any(test, feature = "test-util"))]
    Fixed(Arc<std::collections::HashMap<String, Vec<IpAddr>>>),
}

impl Names {
    async fn lookup(&self, name: &str) -> io::Result<Vec<IpAddr>> {
        match self {
            Names::System => {
                let addresses = tokio::net::lookup_host((name, 0)).await?;
                Ok(addresses.map(|address| address.ip()).collect())
            }
            #[cfg(any(test, feature = "test-util"))]
            Names::Fixed(hosts) => hosts
                .get(name)
                .cloned()
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "not in the test hosts")),
        }
    }
}

/// Why a host name gave nothing to connect to.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ResolveError {
    #[error("the name resolves only to addresses link previews may not reach")]
    Blocked,
    #[error("the name doesn't resolve")]
    Unresolved(#[source] io::Error),
}

/// Addresses a name may give, at most: each may cost a connection attempt.
const MAX_ADDRESSES: usize = 8;

/// reqwest's resolver: it keeps only the first 8 addresses the policy allows, and fails when none
/// are left. reqwest connects only to the addresses it returns, so a name is resolved once per
/// connection and the addresses checked are the addresses used.
///
/// The fetcher's time limits cover resolving, which is part of connecting. The system resolver's
/// own thread can't be stopped, though, and gives up by its own timeouts.
pub(crate) struct GuardedResolver {
    pub(crate) policy: Arc<Policy>,
    pub(crate) names: Names,
}

impl Resolve for GuardedResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let policy = self.policy.clone();
        let names = self.names.clone();
        let name = name.as_str().to_owned();
        Box::pin(async move {
            let found = names
                .lookup(&name)
                .await
                .map_err(ResolveError::Unresolved)?;
            let allowed: Vec<SocketAddr> = found
                .iter()
                .filter(|&&ip| policy.allows_ip(ip))
                .take(MAX_ADDRESSES)
                // Port 0 makes reqwest use the URL's port.
                .map(|&ip| SocketAddr::new(ip, 0))
                .collect();
            if allowed.is_empty() {
                let error = if found.is_empty() {
                    ResolveError::Unresolved(io::Error::new(
                        io::ErrorKind::NotFound,
                        "no addresses",
                    ))
                } else {
                    ResolveError::Blocked
                };
                return Err(Box::new(error) as Box<dyn Error + Send + Sync>);
            }
            Ok(Box::new(allowed.into_iter()) as Addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    fn check(url: &str) -> Result<(), PreviewError> {
        Policy::production().check(&Url::parse(url).unwrap())
    }

    #[test]
    fn production_checks_urls_before_connecting() {
        assert!(check("https://example.com/").is_ok());
        assert!(check("http://example.com:443/").is_ok());
        assert!(check("http://93.184.215.14/").is_ok());
        assert!(check("http://[2606:4700:4700::1111]/").is_ok());
        assert!(matches!(
            check("http://example.com:8080/"),
            Err(PreviewError::PortNotAllowed(8080))
        ));
        assert!(matches!(
            check("https://example.com:0/"),
            Err(PreviewError::PortNotAllowed(0))
        ));
        assert!(matches!(
            check("http://127.0.0.1/"),
            Err(PreviewError::AddressNotAllowed)
        ));
        assert!(matches!(
            check("http://[::ffff:10.0.0.1]/"),
            Err(PreviewError::AddressNotAllowed)
        ));
        assert!(matches!(
            check("ftp://example.com/"),
            Err(PreviewError::InvalidUrl)
        ));
        assert!(matches!(
            check("http://user@example.com/"),
            Err(PreviewError::InvalidUrl)
        ));
    }

    fn resolver(hosts: &[(&str, &[&str])]) -> GuardedResolver {
        let hosts = hosts
            .iter()
            .map(|(name, addresses)| (name.to_string(), addresses.iter().map(|a| ip(a)).collect()))
            .collect();
        GuardedResolver {
            policy: Arc::new(Policy::production()),
            names: Names::Fixed(Arc::new(hosts)),
        }
    }

    fn denying(networks: &[(&str, u8)]) -> Policy {
        Policy::production().denying(networks.iter().map(|&(net, len)| (ip(net), len)).collect())
    }

    #[test]
    fn a_deny_list_narrows_the_policy_in_every_spelling() {
        let policy = denying(&[("93.184.215.14", 32), ("2606:4700::", 32)]);
        let check = |url: &str| policy.check(&Url::parse(url).unwrap());
        for url in [
            "http://93.184.215.14/",
            "http://1572394766/",
            "http://[::ffff:93.184.215.14]/",
            "http://[::93.184.215.14]/",
            "http://[64:ff9b::5db8:d70e]/",
            "http://[2002:5db8:d70e::1]/",
            "http://[2606:4700:4700::1111]/",
        ] {
            assert!(
                matches!(check(url), Err(PreviewError::AddressNotAllowed)),
                "{url}"
            );
        }
        for url in [
            "http://93.184.215.15/",
            "http://[2606:4701::1]/",
            "http://[::ffff:1.1.1.1]/",
        ] {
            assert!(check(url).is_ok(), "{url}");
        }
    }

    #[tokio::test]
    async fn the_resolver_drops_denied_addresses() {
        let hosts = [(
            "site.test".to_owned(),
            vec![ip("93.184.215.14"), ip("1.1.1.1")],
        )];
        let resolver = GuardedResolver {
            policy: Arc::new(denying(&[("93.184.215.0", 24)])),
            names: Names::Fixed(Arc::new(std::collections::HashMap::from(hosts))),
        };
        assert_eq!(
            resolve(&resolver, "site.test").await,
            Ok(vec!["1.1.1.1:0".parse().unwrap()])
        );
    }

    #[tokio::test]
    async fn gives_the_first_8_allowed_addresses_at_most() {
        let addresses: Vec<String> = std::iter::once("10.0.0.1".to_owned())
            .chain((1..=20).map(|n| format!("93.184.215.{n}")))
            .collect();
        let addresses: Vec<&str> = addresses.iter().map(String::as_str).collect();
        let resolver = resolver(&[("many.test", &addresses)]);
        let first_8: Vec<SocketAddr> = (1..=8)
            .map(|n| format!("93.184.215.{n}:0").parse().unwrap())
            .collect();
        assert_eq!(resolve(&resolver, "many.test").await, Ok(first_8));
    }

    async fn resolve(resolver: &GuardedResolver, name: &str) -> Result<Vec<SocketAddr>, String> {
        match resolver.resolve(name.parse().unwrap()).await {
            Ok(addresses) => Ok(addresses.collect()),
            Err(error) => Err(error.to_string()),
        }
    }

    #[tokio::test]
    async fn keeps_only_the_addresses_the_policy_allows() {
        let resolver = resolver(&[(
            "mixed.test",
            &[
                "10.0.0.1",
                "93.184.215.14",
                "::1",
                "2606:4700:4700::1111",
                "::ffff:192.168.1.1",
            ],
        )]);
        assert_eq!(
            resolve(&resolver, "mixed.test").await,
            Ok(vec![
                "93.184.215.14:0".parse().unwrap(),
                "[2606:4700:4700::1111]:0".parse().unwrap()
            ])
        );
    }

    #[tokio::test]
    async fn fails_when_no_address_is_left() {
        let resolver = resolver(&[
            ("private.test", &["10.0.0.1", "fd00::1"]),
            ("empty.test", &[]),
        ]);
        let blocked = resolver
            .resolve("private.test".parse().unwrap())
            .await
            .err()
            .unwrap();
        assert!(matches!(
            blocked.downcast_ref(),
            Some(ResolveError::Blocked)
        ));
        let empty = resolver
            .resolve("empty.test".parse().unwrap())
            .await
            .err()
            .unwrap();
        assert!(matches!(
            empty.downcast_ref(),
            Some(ResolveError::Unresolved(_))
        ));
        let missing = resolver
            .resolve("missing.test".parse().unwrap())
            .await
            .err()
            .unwrap();
        assert!(matches!(
            missing.downcast_ref(),
            Some(ResolveError::Unresolved(_))
        ));
    }

    #[tokio::test]
    async fn the_system_resolver_goes_through_the_policy_too() {
        let resolver = GuardedResolver {
            policy: Arc::new(Policy::production()),
            names: Names::System,
        };
        let error = resolver
            .resolve("localhost".parse().unwrap())
            .await
            .err()
            .unwrap();
        assert!(
            matches!(error.downcast_ref(), Some(ResolveError::Blocked)),
            "{error}"
        );
    }
}
