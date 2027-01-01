//! Which addresses link previews may connect to: public unicast only.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// Whether link previews may connect to `ip`: true only for public unicast addresses.
///
/// Refused, IPv4: IANA's special-purpose ranges and multicast, namely 0.0.0.0/8, 10.0.0.0/8,
/// 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24,
/// 192.31.196.0/24, 192.52.193.0/24, 192.88.99.0/24, 192.168.0.0/16, 192.175.48.0/24,
/// 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4 and
/// 255.255.255.255.
///
/// Refused, IPv6: everything outside global unicast (2000::/3), which covers ::/128, ::1, 100::/64,
/// local-use NAT64 (64:ff9b:1::/48, laid out as each network likes, so nothing inside can be
/// trusted), fc00::/7, fe80::/10, fec0::/10 and ff00::/8; and inside it 2001::/23 (Teredo
/// included), 2001:db8::/32, 2620:4f:8000::/48 and 3fff::/20.
///
/// IPv6 addresses that deliver to an IPv4 address are judged by that IPv4 address:
/// IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), NAT64's well-known prefix
/// (64:ff9b::/96) and 6to4 (2002::/16).
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_v4(ip),
        IpAddr::V6(ip) => is_public_v6(ip),
    }
}

/// IANA's IPv4 special-purpose registry, and multicast. The AS112 and AMT ranges are reachable
/// from anywhere, but they hold anycast services, never websites.
const BLOCKED_V4: &[(Ipv4Addr, u8)] = &[
    (Ipv4Addr::new(0, 0, 0, 0), 8), // "this network"; Linux sends 0.0.0.0 to itself
    (Ipv4Addr::new(10, 0, 0, 0), 8), // private use
    (Ipv4Addr::new(100, 64, 0, 0), 10), // shared address space (carrier-grade NAT)
    (Ipv4Addr::new(127, 0, 0, 0), 8), // loopback
    (Ipv4Addr::new(169, 254, 0, 0), 16), // link local, where clouds serve instance metadata
    (Ipv4Addr::new(172, 16, 0, 0), 12), // private use
    (Ipv4Addr::new(192, 0, 0, 0), 24), // IETF protocol assignments
    (Ipv4Addr::new(192, 0, 2, 0), 24), // documentation (TEST-NET-1)
    (Ipv4Addr::new(192, 31, 196, 0), 24), // AS112 DNS sinks
    (Ipv4Addr::new(192, 52, 193, 0), 24), // AMT relays
    (Ipv4Addr::new(192, 88, 99, 0), 24), // 6to4 relays, deprecated
    (Ipv4Addr::new(192, 168, 0, 0), 16), // private use
    (Ipv4Addr::new(192, 175, 48, 0), 24), // AS112 direct delegation
    (Ipv4Addr::new(198, 18, 0, 0), 15), // benchmarking
    (Ipv4Addr::new(198, 51, 100, 0), 24), // documentation (TEST-NET-2)
    (Ipv4Addr::new(203, 0, 113, 0), 24), // documentation (TEST-NET-3)
    (Ipv4Addr::new(224, 0, 0, 0), 4), // multicast
    (Ipv4Addr::new(240, 0, 0, 0), 4), // reserved
    (Ipv4Addr::new(255, 255, 255, 255), 32), // limited broadcast
];

/// Special IPv6 ranges. Those outside 2000::/3 would be refused anyway; they're listed so the
/// plan's list can be read here.
const BLOCKED_V6: &[(Ipv6Addr, u8)] = &[
    (Ipv6Addr::UNSPECIFIED, 128),
    (Ipv6Addr::LOCALHOST, 128),
    (Ipv6Addr::new(0x64, 0xff9b, 1, 0, 0, 0, 0, 0), 48), // local-use NAT64
    (Ipv6Addr::new(0x100, 0, 0, 0, 0, 0, 0, 0), 64),     // discard only
    (Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 0), 23), // IETF protocol assignments, Teredo included
    (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0), 32), // documentation
    (Ipv6Addr::new(0x2620, 0x4f, 0x8000, 0, 0, 0, 0, 0), 48), // AS112 direct delegation
    (Ipv6Addr::new(0x3fff, 0, 0, 0, 0, 0, 0, 0), 20), // documentation
    (Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7),  // unique local
    (Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10), // link local
    (Ipv6Addr::new(0xfec0, 0, 0, 0, 0, 0, 0, 0), 10), // site local, deprecated
    (Ipv6Addr::new(0xff00, 0, 0, 0, 0, 0, 0, 0), 8),  // multicast
];

const GLOBAL_UNICAST: (Ipv6Addr, u8) = (Ipv6Addr::new(0x2000, 0, 0, 0, 0, 0, 0, 0), 3);
const IPV4_MAPPED: (Ipv6Addr, u8) = (Ipv6Addr::new(0, 0, 0, 0, 0, 0xffff, 0, 0), 96);
const IPV4_COMPATIBLE: (Ipv6Addr, u8) = (Ipv6Addr::UNSPECIFIED, 96);
const NAT64: (Ipv6Addr, u8) = (Ipv6Addr::new(0x64, 0xff9b, 0, 0, 0, 0, 0, 0), 96);
const SIX_TO_FOUR: (Ipv6Addr, u8) = (Ipv6Addr::new(0x2002, 0, 0, 0, 0, 0, 0, 0), 16);

fn is_public_v4(ip: Ipv4Addr) -> bool {
    !BLOCKED_V4.iter().any(|&net| in_v4(ip, net))
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if BLOCKED_V6.iter().any(|&net| in_v6(ip, net)) {
        return false;
    }
    match carried_ipv4(ip) {
        Some(ipv4) => is_public_v4(ipv4),
        None => in_v6(ip, GLOBAL_UNICAST),
    }
}

/// The IPv4 address an IPv6 address delivers to, for the forms that carry one: IPv4-mapped,
/// IPv4-compatible, NAT64's well-known prefix and 6to4.
pub(crate) fn carried_ipv4(ip: Ipv6Addr) -> Option<Ipv4Addr> {
    let bits = ip.to_bits();
    if in_v6(ip, IPV4_MAPPED) || in_v6(ip, IPV4_COMPATIBLE) || in_v6(ip, NAT64) {
        Some(Ipv4Addr::from_bits(bits as u32))
    } else if in_v6(ip, SIX_TO_FOUR) {
        // 2002:AABB:CCDD::/48 belongs to AA.BB.CC.DD.
        Some(Ipv4Addr::from_bits((bits >> 80) as u32))
    } else {
        None
    }
}

/// Whether `ip` is in the network `net`/`len`. Addresses of the other family never are, and
/// `len` must fit the family (`Fetcher::new` checks).
pub(crate) fn in_network(ip: IpAddr, net: IpAddr, len: u8) -> bool {
    match (ip, net) {
        (IpAddr::V4(ip), IpAddr::V4(net)) => len <= 32 && in_v4(ip, (net, len)),
        (IpAddr::V6(ip), IpAddr::V6(net)) => len <= 128 && in_v6(ip, (net, len)),
        _ => false,
    }
}

fn in_v4(ip: Ipv4Addr, (net, len): (Ipv4Addr, u8)) -> bool {
    let mask = u32::MAX.checked_shl(32 - u32::from(len)).unwrap_or(0);
    (ip.to_bits() ^ net.to_bits()) & mask == 0
}

fn in_v6(ip: Ipv6Addr, (net, len): (Ipv6Addr, u8)) -> bool {
    let mask = u128::MAX.checked_shl(128 - u32::from(len)).unwrap_or(0);
    (ip.to_bits() ^ net.to_bits()) & mask == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every IPv4 range `is_public` refuses, with its prefix length.
    const BLOCKED_V4: &[(&str, u8)] = &[
        ("0.0.0.0", 8),
        ("10.0.0.0", 8),
        ("100.64.0.0", 10),
        ("127.0.0.0", 8),
        ("169.254.0.0", 16),
        ("172.16.0.0", 12),
        ("192.0.0.0", 24),
        ("192.0.2.0", 24),
        ("192.31.196.0", 24),
        ("192.52.193.0", 24),
        ("192.88.99.0", 24),
        ("192.168.0.0", 16),
        ("192.175.48.0", 24),
        ("198.18.0.0", 15),
        ("198.51.100.0", 24),
        ("203.0.113.0", 24),
        ("224.0.0.0", 4),
        ("240.0.0.0", 4),
        ("255.255.255.255", 32),
    ];

    /// Every IPv6 range `is_public` refuses outright, with its prefix length.
    const BLOCKED_V6: &[(&str, u8)] = &[
        ("::", 128),
        ("::1", 128),
        ("100::", 64),
        ("2001::", 23),
        ("2001::", 32),
        ("2001:db8::", 32),
        ("64:ff9b:1::", 48),
        ("2620:4f:8000::", 48),
        ("3fff::", 20),
        ("fc00::", 7),
        ("fe80::", 10),
        ("fec0::", 10),
        ("ff00::", 8),
    ];

    /// Public IPv4 addresses, including the neighbours of every refused range.
    const PUBLIC_V4: &[&str] = &[
        "1.1.1.1",
        "8.8.8.8",
        "93.184.215.14",
        "1.0.0.0",
        "9.255.255.255",
        "11.0.0.0",
        "100.63.255.255",
        "100.128.0.0",
        "126.255.255.255",
        "128.0.0.0",
        "169.253.255.255",
        "169.255.0.0",
        "172.15.255.255",
        "172.32.0.0",
        "191.255.255.255",
        "192.0.1.0",
        "192.0.3.0",
        "192.31.195.255",
        "192.31.197.0",
        "192.52.192.255",
        "192.52.194.0",
        "192.88.98.255",
        "192.88.100.0",
        "192.167.255.255",
        "192.169.0.0",
        "192.175.47.255",
        "192.175.49.0",
        "198.17.255.255",
        "198.20.0.0",
        "198.51.99.255",
        "198.51.101.0",
        "203.0.112.255",
        "203.0.114.0",
        "223.255.255.255",
    ];

    /// Public IPv6 addresses, including neighbours of refused ranges inside 2000::/3.
    const PUBLIC_V6: &[&str] = &[
        "2606:4700:4700::1111",
        "2001:4860:4860::8888",
        "2a00:1450:4001:80b::200e",
        "2000::",
        "2001:200::1",
        "2001:db7:ffff:ffff:ffff:ffff:ffff:ffff",
        "2001:db9::",
        "2620:4f:7fff:ffff:ffff:ffff:ffff:ffff",
        "2620:4f:8001::",
        "3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        "3fff:1000::",
        "3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    ];

    /// Reserved or special IPv6 space outside 2000::/3 that the plan's list doesn't name.
    const OUTSIDE_GLOBAL_UNICAST: &[&str] = &[
        "::2",
        "::1:0:0:0",
        "1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        "100:0:0:1::",
        "4000::",
        "5f00::1",
        "fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        "::ffff:0:0:0",
        "64:ff9b:0:0:0:1::",
    ];

    fn v4(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    fn v6(s: &str) -> Ipv6Addr {
        s.parse().unwrap()
    }

    /// The first, a middle and the last address of a range.
    fn samples_v4(net: &str, len: u8) -> [Ipv4Addr; 3] {
        let base = v4(net).to_bits();
        let size = if len == 0 {
            u32::MAX
        } else {
            (1u64 << (32 - len)) as u32 - 1
        };
        [base, base + size / 2, base + size].map(Ipv4Addr::from_bits)
    }

    fn samples_v6(net: &str, len: u8) -> [Ipv6Addr; 3] {
        let base = v6(net).to_bits();
        let size = if len == 128 { 0 } else { u128::MAX >> len };
        [base, base + size / 2, base + size].map(Ipv6Addr::from_bits)
    }

    /// The IPv6 spellings of an IPv4 address that deliver traffic to it, and are judged by it.
    fn ipv6_forms(ip: Ipv4Addr) -> [(&'static str, Ipv6Addr); 4] {
        let bits = u128::from(ip.to_bits());
        [
            ("IPv4-mapped", ip.to_ipv6_mapped()),
            ("IPv4-compatible", Ipv6Addr::from_bits(bits)),
            (
                "NAT64 64:ff9b::/96",
                Ipv6Addr::from_bits(v6("64:ff9b::").to_bits() | bits),
            ),
            (
                "6to4",
                Ipv6Addr::from_bits(v6("2002::").to_bits() | (bits << 80)),
            ),
        ]
    }

    #[test]
    fn refuses_every_special_purpose_ipv4_range() {
        for &(net, len) in BLOCKED_V4 {
            for ip in samples_v4(net, len) {
                assert!(!is_public(IpAddr::V4(ip)), "{ip} in {net}/{len}");
            }
        }
    }

    #[test]
    fn refuses_every_special_purpose_ipv4_range_in_each_ipv6_form() {
        for &(net, len) in BLOCKED_V4 {
            for ip in samples_v4(net, len) {
                for (form, mapped) in ipv6_forms(ip) {
                    assert!(
                        !is_public(IpAddr::V6(mapped)),
                        "{mapped} ({form} of {ip}, in {net}/{len})"
                    );
                }
            }
        }
    }

    #[test]
    fn refuses_every_special_purpose_ipv6_range() {
        for &(net, len) in BLOCKED_V6 {
            for ip in samples_v6(net, len) {
                assert!(!is_public(IpAddr::V6(ip)), "{ip} in {net}/{len}");
            }
        }
    }

    #[test]
    fn refuses_ipv6_outside_global_unicast() {
        for ip in OUTSIDE_GLOBAL_UNICAST {
            assert!(!is_public(IpAddr::V6(v6(ip))), "{ip}");
        }
    }

    #[test]
    fn allows_public_ipv4_in_every_form() {
        for ip in PUBLIC_V4 {
            let ip = v4(ip);
            assert!(is_public(IpAddr::V4(ip)), "{ip}");
            for (form, mapped) in ipv6_forms(ip) {
                assert!(is_public(IpAddr::V6(mapped)), "{mapped} ({form} of {ip})");
            }
        }
    }

    #[test]
    fn allows_public_ipv6() {
        for ip in PUBLIC_V6 {
            assert!(is_public(IpAddr::V6(v6(ip))), "{ip}");
        }
    }

    #[test]
    fn local_use_nat64_is_refused_whatever_it_holds() {
        // Each network lays out 64:ff9b:1::/48 as it likes, so no address inside can be trusted.
        for ip in [
            "64:ff9b:1::808:808",
            "64:ff9b:1::1.1.1.1",
            "64:ff9b:1:1::808:808",
            "64:ff9b:1:0:8:808::",
        ] {
            assert!(!is_public(IpAddr::V6(v6(ip))), "{ip}");
        }
    }

    #[test]
    fn ipv6_spellings_are_the_same_address() {
        for ip in [
            "0:0:0:0:0:0:0:1",
            "::0001",
            "0::1",
            "::ffff:127.0.0.1",
            "::FFFF:7F00:1",
            "64:FF9B::10.0.0.1",
        ] {
            assert!(!is_public(IpAddr::V6(v6(ip))), "{ip}");
        }
    }
}
