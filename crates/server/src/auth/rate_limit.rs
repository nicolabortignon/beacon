//! In-memory rate limits for the public endpoints that check secrets (sign-in, setup and invite
//! acceptance) and for creating posts and groups. An attempt counts against every (limit, key)
//! it carries, each over its own sliding window. Limits are per server process, which is fine
//! for one replica.
//!
//! Sign-in counts failures only (a successful attempt is forgiven), and limits each email per
//! IP address strictly but each email overall only loosely, so a colleague guessing someone's
//! password locks out only themselves.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::http::ApiError;

/// Every this many checks, keys without recent attempts are dropped.
const PRUNE_EVERY: u64 = 1024;
const MINUTE: Duration = Duration::from_secs(60);

/// What is being limited.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Limit {
    /// Failed sign-ins from one IP address: 10 a minute.
    LoginPerIp,
    /// Failed sign-ins to one email from one IP address: 10 a minute.
    LoginPerAccountIp,
    /// Failed sign-ins to one email from anywhere: 50 every 15 minutes.
    LoginPerAccount,
    /// `POST /setup`, per IP address and per email: 5 a minute.
    Setup,
    /// `POST /invites/{token}/accept`, per IP address and per invite: 10 a minute.
    InviteAccept,
    /// Posts and groups created by one person, together: 20 a minute.
    Create,
}

impl Limit {
    fn allowed(self) -> usize {
        match self {
            Self::LoginPerIp | Self::LoginPerAccountIp | Self::InviteAccept => 10,
            Self::LoginPerAccount => 50,
            Self::Setup => 5,
            Self::Create => 20,
        }
    }

    fn window(self) -> Duration {
        match self {
            Self::LoginPerAccount => 15 * MINUTE,
            _ => MINUTE,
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

/// The key that limits what one person creates.
pub fn user_key(user: uuid::Uuid) -> String {
    format!("user:{user}")
}

/// Counts recent attempts per limit and key.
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
    /// Records an attempt against every (limit, key), or answers `rate_limited` (with the
    /// seconds until a retry can succeed) if any is at its limit. Refused attempts aren't
    /// recorded, so a client that backs off isn't penalised further. Recording up front keeps
    /// concurrent attempts from slipping past the limit together.
    pub fn check(&self, attempts: &[(Limit, String)]) -> Result<(), ApiError> {
        self.check_at(attempts, Instant::now())
            .map_err(|retry_after| ApiError::RateLimited {
                retry_after_secs: retry_after.as_secs_f64().ceil().max(1.0) as u64,
            })
    }

    /// Takes back an attempt recorded by [`check`](Self::check), for one that shouldn't count
    /// (a successful sign-in).
    pub fn forgive(&self, attempts: &[(Limit, String)]) {
        let mut state = self.lock();
        for (limit, key) in attempts {
            let entry = (*limit, key.clone());
            if let Some(times) = state.attempts.get_mut(&entry) {
                times.pop_back();
                if times.is_empty() {
                    state.attempts.remove(&entry);
                }
            }
        }
    }

    fn check_at(&self, attempts: &[(Limit, String)], now: Instant) -> Result<(), Duration> {
        let mut state = self.lock();
        state.checks += 1;
        if state.checks.is_multiple_of(PRUNE_EVERY) {
            state.attempts.retain(|(limit, _), times| {
                times
                    .back()
                    .is_some_and(|last| now.duration_since(*last) < limit.window())
            });
        }

        let mut retry_after = None;
        for (limit, key) in attempts {
            let Some(times) = state.attempts.get_mut(&(*limit, key.clone())) else {
                continue;
            };
            let window = limit.window();
            while times
                .front()
                .is_some_and(|first| now.duration_since(*first) >= window)
            {
                times.pop_front();
            }
            if times.len() >= limit.allowed() {
                let wait = window - now.duration_since(times[0]);
                retry_after = Some(retry_after.map_or(wait, |longest: Duration| longest.max(wait)));
            }
        }
        if let Some(wait) = retry_after {
            return Err(wait);
        }
        for (limit, key) in attempts {
            state
                .attempts
                .entry((*limit, key.clone()))
                .or_default()
                .push_back(now);
        }
        Ok(())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(limit: Limit, keys: &[&str]) -> Vec<(Limit, String)> {
        keys.iter().map(|key| (limit, (*key).to_owned())).collect()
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
        let ip = on(Limit::Setup, &["ip:192.0.2.1"]);

        for second in 0..5 {
            let at = start + Duration::from_secs(second);
            assert_eq!(limiter.check_at(&ip, at), Ok(()), "attempt {second}");
        }

        let refused = limiter.check_at(&ip, start + Duration::from_secs(10));
        assert_eq!(refused, Err(Duration::from_secs(50)));
    }

    #[test]
    fn the_window_slides() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let ip = on(Limit::LoginPerIp, &["ip:192.0.2.1"]);
        for _ in 0..10 {
            limiter.check_at(&ip, start).unwrap();
        }

        assert!(
            limiter
                .check_at(&ip, start + Duration::from_secs(59))
                .is_err()
        );
        assert_eq!(limiter.check_at(&ip, start + MINUTE), Ok(()));
    }

    #[test]
    fn each_email_has_a_looser_fifteen_minute_cap() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let account = on(Limit::LoginPerAccount, &["email:ada@example.com"]);
        for n in 0..50 {
            let at = start + Duration::from_secs(n * 10);
            assert_eq!(limiter.check_at(&account, at), Ok(()), "attempt {n}");
        }

        let refused = limiter.check_at(&account, start + Duration::from_secs(500));
        assert_eq!(refused, Err(Duration::from_secs(400)));
        assert_eq!(limiter.check_at(&account, start + 15 * MINUTE), Ok(()));
    }

    #[test]
    fn any_exhausted_key_refuses_the_attempt() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for n in 0..5 {
            let attempt = on(
                Limit::Setup,
                &[&format!("ip:192.0.2.{n}"), "email:ada@example.com"],
            );
            limiter.check_at(&attempt, now).unwrap();
        }

        let fresh_ip = on(Limit::Setup, &["ip:198.51.100.7", "email:ada@example.com"]);
        assert!(limiter.check_at(&fresh_ip, now).is_err());
        let other_email = on(
            Limit::Setup,
            &["ip:198.51.100.7", "email:grace@example.com"],
        );
        assert_eq!(limiter.check_at(&other_email, now), Ok(()));
    }

    #[test]
    fn limits_are_counted_separately() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for _ in 0..5 {
            limiter
                .check_at(&on(Limit::Setup, &["ip:192.0.2.1"]), now)
                .unwrap();
        }

        assert!(
            limiter
                .check_at(&on(Limit::Setup, &["ip:192.0.2.1"]), now)
                .is_err()
        );
        assert_eq!(
            limiter.check_at(&on(Limit::LoginPerIp, &["ip:192.0.2.1"]), now),
            Ok(())
        );
    }

    #[test]
    fn refused_attempts_do_not_extend_the_wait() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let ip = on(Limit::Setup, &["ip:192.0.2.1"]);
        for _ in 0..5 {
            limiter.check_at(&ip, start).unwrap();
        }
        for second in 1..60 {
            let _ = limiter.check_at(&ip, start + Duration::from_secs(second));
        }

        assert_eq!(limiter.check_at(&ip, start + MINUTE), Ok(()));
    }

    #[test]
    fn forgiven_attempts_do_not_count() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        let attempt = on(
            Limit::LoginPerAccountIp,
            &["email:ada@example.com|ip:192.0.2.1"],
        );
        for _ in 0..25 {
            limiter.check_at(&attempt, now).unwrap();
            limiter.forgive(&attempt);
        }

        for _ in 0..10 {
            limiter.check_at(&attempt, now).unwrap();
        }
        assert!(limiter.check_at(&attempt, now).is_err());
    }

    #[test]
    fn retry_after_is_whole_seconds_and_at_least_one() {
        let limiter = RateLimiter::default();
        let ip = on(Limit::Setup, &["ip:192.0.2.1"]);
        for _ in 0..5 {
            limiter.check(&ip).unwrap();
        }

        match limiter.check(&ip) {
            Err(ApiError::RateLimited { retry_after_secs }) => {
                assert!((1..=60).contains(&retry_after_secs), "{retry_after_secs}");
            }
            other => panic!("expected rate_limited, got {other:?}"),
        }
    }
}
