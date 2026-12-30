//! In-memory rate limits for the public endpoints that check secrets: sign-in, setup and invite
//! acceptance. Each attempt counts against every key it carries (per IP and per email), over a
//! sliding one-minute window. Limits are per server process, which is fine for one replica.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::http::ApiError;

/// The window each limit counts attempts over.
const WINDOW: Duration = Duration::from_secs(60);
/// Every this many checks, keys without recent attempts are dropped.
const PRUNE_EVERY: u64 = 1024;

/// What is being limited.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Limit {
    /// `POST /auth/login`: 10 a minute.
    Login,
    /// `POST /setup`: 5 a minute.
    Setup,
    /// `POST /invites/{token}/accept`: 10 a minute.
    InviteAccept,
}

impl Limit {
    fn per_window(self) -> usize {
        match self {
            Self::Login | Self::InviteAccept => 10,
            Self::Setup => 5,
        }
    }
}

/// The key that limits a client address. IPv6 clients are grouped by /64, the block a single
/// network is usually given, so hopping between one's own addresses doesn't reset the count.
pub fn ip_key(ip: IpAddr) -> String {
    match ip.to_canonical() {
        IpAddr::V4(ip) => format!("ip:{ip}"),
        IpAddr::V6(ip) => {
            let network = Ipv6Addr::from(u128::from(ip) & !(u128::MAX >> 64));
            format!("ip:{network}/64")
        }
    }
}

/// Counts recent attempts per key.
#[derive(Debug, Default)]
pub struct RateLimiter {
    state: Mutex<State>,
}

#[derive(Debug, Default)]
struct State {
    attempts: HashMap<(Limit, String), VecDeque<Instant>>,
    checks: u64,
}

impl RateLimiter {
    /// Records an attempt against every key, or answers `rate_limited` (with the seconds until a
    /// retry can succeed) if any key is at its limit. Refused attempts aren't recorded, so a
    /// client that backs off isn't penalised further.
    pub fn check(&self, limit: Limit, keys: &[String]) -> Result<(), ApiError> {
        self.check_at(limit, keys, Instant::now())
            .map_err(|retry_after| ApiError::RateLimited {
                retry_after_secs: retry_after.as_secs_f64().ceil().max(1.0) as u64,
            })
    }

    fn check_at(&self, limit: Limit, keys: &[String], now: Instant) -> Result<(), Duration> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.checks += 1;
        if state.checks.is_multiple_of(PRUNE_EVERY) {
            state.attempts.retain(|_, times| {
                times
                    .back()
                    .is_some_and(|last| now.duration_since(*last) < WINDOW)
            });
        }

        let mut retry_after = None;
        for key in keys {
            let Some(times) = state.attempts.get_mut(&(limit, key.clone())) else {
                continue;
            };
            while times
                .front()
                .is_some_and(|first| now.duration_since(*first) >= WINDOW)
            {
                times.pop_front();
            }
            if times.len() >= limit.per_window() {
                let wait = WINDOW - now.duration_since(times[0]);
                retry_after = Some(retry_after.map_or(wait, |longest: Duration| longest.max(wait)));
            }
        }
        if let Some(wait) = retry_after {
            return Err(wait);
        }
        for key in keys {
            state
                .attempts
                .entry((limit, key.clone()))
                .or_default()
                .push_back(now);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|key| (*key).to_owned()).collect()
    }

    #[test]
    fn ipv6_clients_are_limited_per_64() {
        let key = |ip: &str| ip_key(ip.parse().unwrap());

        assert_eq!(key("192.0.2.1"), "ip:192.0.2.1");
        assert_eq!(key("::ffff:192.0.2.1"), "ip:192.0.2.1");
        assert_eq!(key("2001:db8:1:2:aaaa::1"), "ip:2001:db8:1:2::/64");
        assert_eq!(
            key("2001:db8:1:2:bbbb:cccc:dddd:eeee"),
            key("2001:db8:1:2::9")
        );
        assert_ne!(key("2001:db8:1:2::1"), key("2001:db8:1:3::1"));
    }

    #[test]
    fn allows_up_to_the_limit_then_says_when_to_retry() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let ip = keys(&["ip:192.0.2.1"]);

        for second in 0..5 {
            let at = start + Duration::from_secs(second);
            assert_eq!(
                limiter.check_at(Limit::Setup, &ip, at),
                Ok(()),
                "attempt {second}"
            );
        }

        let refused = limiter.check_at(Limit::Setup, &ip, start + Duration::from_secs(10));
        assert_eq!(refused, Err(Duration::from_secs(50)));
    }

    #[test]
    fn the_window_slides() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let ip = keys(&["ip:192.0.2.1"]);
        for _ in 0..10 {
            limiter.check_at(Limit::Login, &ip, start).unwrap();
        }

        assert!(
            limiter
                .check_at(Limit::Login, &ip, start + Duration::from_secs(59))
                .is_err()
        );
        assert_eq!(limiter.check_at(Limit::Login, &ip, start + WINDOW), Ok(()));
    }

    #[test]
    fn any_exhausted_key_refuses_the_attempt() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for n in 0..10 {
            let from_many_ips = keys(&[&format!("ip:192.0.2.{n}"), "email:ada@example.com"]);
            limiter.check_at(Limit::Login, &from_many_ips, now).unwrap();
        }

        let fresh_ip = keys(&["ip:198.51.100.7", "email:ada@example.com"]);
        assert!(limiter.check_at(Limit::Login, &fresh_ip, now).is_err());
        let other_email = keys(&["ip:198.51.100.7", "email:grace@example.com"]);
        assert_eq!(limiter.check_at(Limit::Login, &other_email, now), Ok(()));
    }

    #[test]
    fn limits_are_counted_separately() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        let ip = keys(&["ip:192.0.2.1"]);
        for _ in 0..5 {
            limiter.check_at(Limit::Setup, &ip, now).unwrap();
        }

        assert!(limiter.check_at(Limit::Setup, &ip, now).is_err());
        assert_eq!(limiter.check_at(Limit::Login, &ip, now), Ok(()));
    }

    #[test]
    fn refused_attempts_do_not_extend_the_wait() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let ip = keys(&["ip:192.0.2.1"]);
        for _ in 0..5 {
            limiter.check_at(Limit::Setup, &ip, start).unwrap();
        }
        for second in 1..60 {
            let _ = limiter.check_at(Limit::Setup, &ip, start + Duration::from_secs(second));
        }

        assert_eq!(limiter.check_at(Limit::Setup, &ip, start + WINDOW), Ok(()));
    }

    #[test]
    fn retry_after_is_whole_seconds_and_at_least_one() {
        let limiter = RateLimiter::default();
        let ip = keys(&["ip:192.0.2.1"]);
        for _ in 0..5 {
            limiter.check(Limit::Setup, &ip).unwrap();
        }

        match limiter.check(Limit::Setup, &ip) {
            Err(ApiError::RateLimited { retry_after_secs }) => {
                assert!((1..=60).contains(&retry_after_secs), "{retry_after_secs}");
            }
            other => panic!("expected rate_limited, got {other:?}"),
        }
    }
}
