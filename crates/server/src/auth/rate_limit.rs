//! In-memory rate limits for the public endpoints that check secrets (sign-in, setup, invite
//! previews and acceptance), and for every kind of change people make: creating, editing and
//! deleting posts and comments, group settings and membership, reactions, votes and
//! acknowledgements, view reports, uploads and link previews, announcements, marking
//! notifications and the feed read, profiles and preferences, chat, reports and moderation, and
//! the admin consoles; and for searches, typeahead, the directory's filters and opening realtime
//! sockets. An attempt counts
//! against every (limit, key) it carries, each over its own sliding window. Limits are per server
//! process, which is fine for one replica.
//!
//! Sign-in and password changes count failures only (a successful attempt is forgiven). For
//! sign-in, each address gets 10
//! failures a minute. Each email gets 50 failures in 15 minutes, but that cap only holds back
//! addresses that have themselves failed on the email in that time, so guessing someone's
//! password can't lock them out of their own device. Password changes work the same way, with
//! sessions for addresses: 10 failures in 15 minutes per session, 50 per person for sessions that
//! have failed, and 10 a minute per address, so a stolen session guessing the current password
//! can't stop the owner changing it from their own device.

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
    /// Failed sign-ins from one address (IPv4, or IPv6 /64): 10 a minute.
    LoginPerIp,
    /// Failed sign-ins to one email: 50 in 15 minutes, holding back only the addresses that
    /// failed on it in that time.
    LoginPerAccount,
    /// Failed sign-ins to one email from one address in the last 15 minutes. Not a limit of its
    /// own: it marks the addresses that [`Limit::LoginPerAccount`] holds back.
    LoginFailedHere,
    /// `POST /setup`, per IP address and per email: 5 a minute.
    Setup,
    /// `POST /invites/{token}/accept`, per IP address and per invite: 10 a minute.
    InviteAccept,
    /// `GET /invites/{token}/preview`, per IP address: 30 a minute. Unauthenticated, and each
    /// one looks a token up.
    InvitePreview,
    /// Failed attempts to change a password from one session (`POST /me/password`): 10 in 15
    /// minutes. Every attempt verifies the current password, so each failure is a guess at it (a
    /// right current password with a refused new one isn't).
    PasswordChange,
    /// Failed password changes to one person's account, from all their sessions: 50 in 15
    /// minutes, holding back only the sessions that have failed in that time, so guessing from a
    /// stolen session can't stop the owner changing their password from their own device.
    PasswordChangePerPerson,
    /// Failed password changes from one address (IPv4, or IPv6 /64): 10 a minute, as sign-in.
    PasswordChangePerIp,
    /// `GET /password-resets/{token}/preview`, per IP address: 30 a minute.
    PasswordResetPreview,
    /// `POST /password-resets/{token}/complete`, per IP address and per link: 10 a minute.
    PasswordReset,
    /// Posts, comments and groups created by one person, together: 20 a minute.
    Create,
    /// Reactions (to posts, comments and chat messages), poll votes and announcement
    /// acknowledgements by one person: 120 a minute.
    React,
    /// Requests reporting which posts one person has seen: 60 a minute.
    ViewReport,
    /// Edits and deletions one person makes, together: 30 a minute. Editing posts and
    /// comments, deleting their own, pinning and unpinning, closing polls; group settings (editing,
    /// archiving, unarchiving); ending and unpublishing announcements; chat conversations
    /// (renaming them, adding and removing people, changing roles) and their own chat messages
    /// (editing and deleting them); and their own profile and preferences.
    Edit,
    /// Files one person uploads: 30 a minute.
    Upload,
    /// Link previews one person asks for: 30 a minute.
    LinkPreview,
    /// Requests marking one person's notifications read, one or all, and their home feed seen:
    /// 120 a minute.
    MarkRead,
    /// Announcements one person publishes: 10 an hour.
    Announce,
    /// Searches by one person: 60 a minute.
    Search,
    /// Typeahead suggestions and directory searches one person asks for, as they type, plus the
    /// directory's department and location filters and their choices (`GET /users/facets`),
    /// which may read every active person too: 300 a minute.
    Typeahead,
    /// Realtime sockets one person opens: 30 a minute, so a client reconnecting in a loop
    /// can't make the server replay for it over and over.
    RealtimeConnect,
    /// Chat messages one person sends: 60 a minute.
    ChatMessage,
    /// Requests marking one person's conversations read: 300 a minute, since clients mark read
    /// as messages arrive in an open conversation.
    ChatRead,
    /// New reports one person makes about posts, comments and chat messages: 20 an hour, far
    /// above what anyone reports by hand, and low enough that nobody floods the queue.
    Report,
    /// Decisions one moderator makes about reports (dismissing, removing), and posts and
    /// comments they delete that aren't their own: 60 a minute.
    Moderate,
    /// Changes one owner or admin makes to people (invites, new links and revoking them; role
    /// changes; deactivating and reactivating): 60 a minute, so a stolen admin session can't
    /// empty the organisation in seconds.
    ManagePeople,
    /// Import previews one owner or admin asks for: 30 a minute.
    ImportPreview,
    /// Imports one owner or admin applies: 10 an hour. Each may change up to 3,000 people.
    ImportPeople,
    /// Changes one owner or admin makes to groups from the admin console (appointing admins,
    /// changing privacy): 60 a minute, so a stolen admin session can't rearrange every group in
    /// seconds.
    ManageGroups,
    /// Changes one owner or admin makes to how the organisation appears (its name, setting and
    /// removing its logo): 20 a minute.
    ManageOrganisation,
    /// Changes one person makes to groups' members: joining, asking to join and cancelling,
    /// leaving, approving and declining requests, adding and removing people, changing their
    /// roles. 60 a minute, so nobody floods a group's admins with requests or its members with
    /// comings and goings.
    Membership,
    /// New profile photos one person sets: 10 an hour. Removing one isn't limited.
    ProfilePhoto,
    /// Reads of the Current deployment page by one owner or admin: 30 a minute (the page asks
    /// twice a minute).
    DeploymentStats,
}

impl Limit {
    pub(crate) fn allowed(self) -> usize {
        match self {
            Self::LoginPerIp
            | Self::InviteAccept
            | Self::PasswordChange
            | Self::PasswordChangePerIp
            | Self::PasswordReset => 10,
            Self::LoginPerAccount | Self::PasswordChangePerPerson => 50,
            Self::LoginFailedHere => usize::MAX,
            Self::Setup => 5,
            Self::Create | Self::Report | Self::ManageOrganisation => 20,
            Self::RealtimeConnect => 30,
            Self::React | Self::MarkRead => 120,
            Self::ViewReport
            | Self::Search
            | Self::ChatMessage
            | Self::Moderate
            | Self::ManagePeople
            | Self::ManageGroups
            | Self::Membership => 60,
            Self::Typeahead | Self::ChatRead => 300,
            Self::Edit
            | Self::Upload
            | Self::LinkPreview
            | Self::ImportPreview
            | Self::InvitePreview
            | Self::PasswordResetPreview
            | Self::DeploymentStats => 30,
            Self::Announce | Self::ImportPeople | Self::ProfilePhoto => 10,
        }
    }

    fn window(self) -> Duration {
        match self {
            Self::LoginPerAccount
            | Self::LoginFailedHere
            | Self::PasswordChange
            | Self::PasswordChangePerPerson => 15 * MINUTE,
            Self::Announce | Self::Report | Self::ImportPeople | Self::ProfilePhoto => 60 * MINUTE,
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

/// The key that limits what one person does.
pub fn user_key(user: uuid::Uuid) -> String {
    format!("user:{user}")
}

/// The key that limits what one session does.
pub fn session_key(session: uuid::Uuid) -> String {
    format!("session:{session}")
}

/// A sign-in or password change attempt that passed the limits and was recorded. Pass it to
/// [`RateLimiter::forgive`] if it succeeds.
pub type LoginAttempt = Vec<(Limit, String)>;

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

impl State {
    /// Drops, now and then, the keys whose attempts have all left their window, so memory
    /// follows recent traffic.
    fn prune_now_and_then(&mut self, now: Instant) {
        self.checks += 1;
        if self.checks.is_multiple_of(PRUNE_EVERY) {
            self.attempts.retain(|(limit, _), times| {
                times
                    .back()
                    .is_some_and(|last| now.duration_since(*last) < limit.window())
            });
        }
    }

    /// The attempts against (limit, key) still inside the window.
    fn count(&mut self, limit: Limit, key: &str, now: Instant) -> usize {
        let Some(times) = self.attempts.get_mut(&(limit, key.to_owned())) else {
            return 0;
        };
        while times
            .front()
            .is_some_and(|first| now.duration_since(*first) >= limit.window())
        {
            times.pop_front();
        }
        times.len()
    }

    /// How long until (limit, key) allows another attempt, if it's at its limit now. The count
    /// can be past the limit (addresses the account cap spares still add to it), so this waits
    /// until enough attempts have left the window, not just the oldest.
    fn wait(&mut self, limit: Limit, key: &str, now: Instant) -> Option<Duration> {
        let count = self.count(limit, key, now);
        if count < limit.allowed() {
            return None;
        }
        let freeing = self.attempts[&(limit, key.to_owned())][count - limit.allowed()];
        Some(limit.window() - now.duration_since(freeing))
    }

    fn record(&mut self, attempts: &[(Limit, String)], now: Instant) {
        for (limit, key) in attempts {
            self.attempts
                .entry((*limit, key.clone()))
                .or_default()
                .push_back(now);
        }
    }
}

impl RateLimiter {
    /// Records an attempt against every (limit, key), or answers `rate_limited` (with the
    /// seconds until a retry can succeed) if any is at its limit. Refused attempts aren't
    /// recorded, so a client that backs off isn't penalised further. Recording up front keeps
    /// concurrent attempts from slipping past the limit together.
    pub fn check(&self, attempts: &[(Limit, String)]) -> Result<(), ApiError> {
        self.check_at(attempts, Instant::now())
            .map_err(rate_limited)
    }

    /// Checks and records a sign-in attempt to `email` from `ip`, like [`check`](Self::check):
    /// 10 failures a minute per address, and 50 in 15 minutes per email for addresses that have
    /// failed on it in that time (or whose address is unknown). Forgive the attempt if it
    /// succeeds, so only failures count.
    pub fn check_login(&self, email: &str, ip: Option<IpAddr>) -> Result<LoginAttempt, ApiError> {
        let account = format!("email:{}", email.trim().to_lowercase());
        let ip = ip.map(ip_key);
        self.check_login_at(&account, ip.as_deref(), Instant::now())
            .map_err(rate_limited)
    }

    /// Checks and records an attempt to change `person`'s password from `session` at `ip`, like
    /// [`check_login`](Self::check_login): 10 failures in 15 minutes per session, 10 a minute per
    /// address, and 50 in 15 minutes per person for sessions that have failed in that time.
    /// Forgive it if it succeeds, or if only the new password was refused.
    pub fn check_password_change(
        &self,
        session: uuid::Uuid,
        person: uuid::Uuid,
        ip: Option<IpAddr>,
    ) -> Result<LoginAttempt, ApiError> {
        let ip = ip.map(ip_key);
        self.check_password_change_at(
            &session_key(session),
            &user_key(person),
            ip.as_deref(),
            Instant::now(),
        )
        .map_err(rate_limited)
    }

    /// Takes back attempts recorded by [`check`](Self::check) or
    /// [`check_login`](Self::check_login), for ones that shouldn't count (a successful sign-in).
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
        state.prune_now_and_then(now);
        let longest = attempts
            .iter()
            .filter_map(|(limit, key)| state.wait(*limit, key, now))
            .max();
        if let Some(wait) = longest {
            return Err(wait);
        }
        state.record(attempts, now);
        Ok(())
    }

    fn check_login_at(
        &self,
        account: &str,
        ip: Option<&str>,
        now: Instant,
    ) -> Result<LoginAttempt, Duration> {
        let mut state = self.lock();
        state.prune_now_and_then(now);
        let mut attempt = vec![(Limit::LoginPerAccount, account.to_owned())];
        let mut waits = Vec::new();
        let failed_here = match ip {
            Some(ip) => {
                let here = format!("{account}|{ip}");
                let failed = state.count(Limit::LoginFailedHere, &here, now) > 0;
                waits.extend(state.wait(Limit::LoginPerIp, ip, now));
                attempt.push((Limit::LoginPerIp, ip.to_owned()));
                attempt.push((Limit::LoginFailedHere, here));
                failed
            }
            // Without an address there's no telling the owner from a guesser.
            None => true,
        };
        if failed_here {
            waits.extend(state.wait(Limit::LoginPerAccount, account, now));
        }
        if let Some(wait) = waits.into_iter().max() {
            return Err(wait);
        }
        state.record(&attempt, now);
        Ok(attempt)
    }

    fn check_password_change_at(
        &self,
        session: &str,
        person: &str,
        ip: Option<&str>,
        now: Instant,
    ) -> Result<LoginAttempt, Duration> {
        let mut state = self.lock();
        state.prune_now_and_then(now);
        let mut attempt = vec![
            (Limit::PasswordChange, session.to_owned()),
            (Limit::PasswordChangePerPerson, person.to_owned()),
        ];
        let mut waits: Vec<Duration> = state
            .wait(Limit::PasswordChange, session, now)
            .into_iter()
            .collect();
        if let Some(ip) = ip {
            waits.extend(state.wait(Limit::PasswordChangePerIp, ip, now));
            attempt.push((Limit::PasswordChangePerIp, ip.to_owned()));
        }
        // The person's cap holds back only the sessions guessing.
        if state.count(Limit::PasswordChange, session, now) > 0 {
            waits.extend(state.wait(Limit::PasswordChangePerPerson, person, now));
        }
        if let Some(wait) = waits.into_iter().max() {
            return Err(wait);
        }
        state.record(&attempt, now);
        Ok(attempt)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// `rate_limited`, retrying after whole seconds (at least one).
fn rate_limited(retry_after: Duration) -> ApiError {
    ApiError::RateLimited {
        retry_after_secs: retry_after.as_secs_f64().ceil().max(1.0) as u64,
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

    const ADA: &str = "email:ada@example.com";

    /// A failed sign-in to Ada's account: allowed, recorded and never forgiven.
    fn fail(limiter: &RateLimiter, ip: &str, at: Instant) {
        limiter
            .check_login_at(ADA, Some(ip), at)
            .unwrap_or_else(|wait| panic!("{ip} was refused for {wait:?}"));
    }

    const SESSION: &str = "session:one";
    const PERSON: &str = "user:ada";

    #[test]
    fn password_changes_are_limited_per_session() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for n in 0..10 {
            let ip = format!("ip:198.51.100.{n}");
            limiter
                .check_password_change_at(SESSION, PERSON, Some(&ip), now)
                .unwrap();
        }

        let again = limiter.check_password_change_at(SESSION, PERSON, Some("ip:203.0.113.1"), now);
        let elsewhere =
            limiter.check_password_change_at("session:two", PERSON, Some("ip:203.0.113.2"), now);

        assert_eq!(again, Err(15 * MINUTE));
        assert!(elsewhere.is_ok(), "another session of theirs may still try");
    }

    #[test]
    fn the_persons_password_cap_holds_back_only_sessions_that_failed() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for n in 0..50 {
            let session = format!("session:{}", n / 10);
            let ip = format!("ip:198.51.{}.{}", n / 10, n % 10);
            limiter
                .check_password_change_at(&session, PERSON, Some(&ip), now)
                .unwrap();
        }

        // A session that hasn't failed may try; once it has, the cap holds it back.
        let clean = "session:clean";
        assert!(
            limiter
                .check_password_change_at(clean, PERSON, Some("ip:203.0.113.1"), now)
                .is_ok()
        );
        assert_eq!(
            limiter.check_password_change_at(clean, PERSON, Some("ip:203.0.113.2"), now),
            Err(15 * MINUTE)
        );
        let forgiven = limiter
            .check_password_change_at("session:owner", PERSON, Some("ip:203.0.113.3"), now)
            .unwrap();
        limiter.forgive(&forgiven);
        assert!(
            limiter
                .check_password_change_at("session:owner", PERSON, Some("ip:203.0.113.3"), now)
                .is_ok(),
            "a success is forgiven, so the session stays clean"
        );
    }

    #[test]
    fn forgiven_attempts_do_not_count() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        let ip = Some("ip:192.0.2.1");
        for _ in 0..25 {
            let attempt = limiter.check_login_at(ADA, ip, now).unwrap();
            limiter.forgive(&attempt);
        }

        for _ in 0..10 {
            limiter.check_login_at(ADA, ip, now).unwrap();
        }
        assert!(limiter.check_login_at(ADA, ip, now).is_err());
    }

    #[test]
    fn the_account_cap_spares_addresses_that_have_not_failed_on_it() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        for n in 0..50 {
            fail(&limiter, &format!("ip:198.51.100.{}", n / 10), start);
        }
        // Two minutes on, the per-address limits have reset; only the account cap remains.
        let later = start + 2 * MINUTE;

        let clean = limiter.check_login_at(ADA, Some("ip:203.0.113.6"), later);
        let guesser = limiter.check_login_at(ADA, Some("ip:198.51.100.0"), later);

        assert!(clean.is_ok(), "an address with no failures here may try");
        assert_eq!(
            guesser,
            Err(13 * MINUTE),
            "until the oldest failure is 15 minutes old"
        );
        // The clean attempt wasn't forgiven, so it failed: now that address is capped too.
        let after_failing = limiter.check_login_at(ADA, Some("ip:203.0.113.6"), later);
        assert_eq!(after_failing, Err(13 * MINUTE));
    }

    #[test]
    fn signing_in_successfully_keeps_an_address_clean() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let owner = Some("ip:203.0.113.6");
        for n in 0..50 {
            fail(&limiter, &format!("ip:198.51.100.{}", n / 10), start);
        }

        for second in 1..=3 {
            let at = start + Duration::from_secs(second);
            let attempt = limiter.check_login_at(ADA, owner, at).unwrap();
            limiter.forgive(&attempt);
        }

        assert!(limiter.check_login_at(ADA, owner, start + MINUTE).is_ok());
    }

    #[test]
    fn one_address_grinding_for_minutes_still_trips_the_account_cap() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let attacker = "ip:198.51.100.66";
        // Ten failures a minute, as fast as the per-address limit allows, for five minutes.
        for minute in 0..5 {
            for _ in 0..10 {
                fail(&limiter, attacker, start + MINUTE * minute);
            }
        }
        let sixth_minute = start + 5 * MINUTE;

        let attacker_again = limiter.check_login_at(ADA, Some(attacker), sixth_minute);
        let owner_elsewhere = limiter.check_login_at(ADA, Some("ip:203.0.113.6"), sixth_minute);

        assert_eq!(attacker_again, Err(10 * MINUTE));
        assert!(owner_elsewhere.is_ok());
    }

    #[test]
    fn one_address_failing_slowly_all_window_still_trips_the_account_cap() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        let attacker = "ip:198.51.100.66";
        // Four failures a minute never trips the per-address limit; fifty take 12.5 minutes.
        for n in 0..50 {
            fail(&limiter, attacker, start + Duration::from_secs(15 * n));
        }

        let next = limiter.check_login_at(ADA, Some(attacker), start + Duration::from_secs(750));

        assert_eq!(
            next,
            Err(Duration::from_secs(150)),
            "until the first failure is 15 minutes old"
        );
    }

    #[test]
    fn the_wait_counts_failures_past_the_cap() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        // Fifty failures, ten a minute from five addresses...
        for n in 0..50 {
            let at = start + MINUTE * (n / 10);
            fail(&limiter, &format!("ip:198.51.100.{}", n / 10), at);
        }
        // ...then ten addresses that hadn't failed here fail once each.
        for n in 0..10 {
            fail(&limiter, &format!("ip:203.0.113.{n}"), start + 5 * MINUTE);
        }

        // Sixty failures: under 50 again once the eleventh oldest (minute 1) is 15 minutes old.
        let refused = limiter.check_login_at(ADA, Some("ip:198.51.100.0"), start + 6 * MINUTE);
        assert_eq!(refused, Err(10 * MINUTE));
    }

    #[test]
    fn without_an_address_the_account_cap_always_applies() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for n in 0..50 {
            fail(&limiter, &format!("ip:198.51.100.{}", n / 10), now);
        }

        assert!(limiter.check_login_at(ADA, None, now).is_err());
    }

    #[test]
    fn account_caps_are_per_email() {
        let limiter = RateLimiter::default();
        let now = Instant::now();
        for n in 0..50 {
            fail(&limiter, &format!("ip:198.51.100.{}", n / 10), now);
        }

        let grace = limiter.check_login_at("email:grace@example.com", None, now);
        assert!(grace.is_ok());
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
