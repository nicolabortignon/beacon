//! Presence (Betelgeuse): who is active in Beacon right now, and who is watching them. Kept in
//! memory only, on the server holding the sockets, inside the hub's registry (so under its lock):
//! never stored, logged or audited, and forgotten on restart. Nothing here keeps a time past the
//! grace below, so there is no "last seen" anywhere.
//!
//! - **Active or not.** A person is active while at least one of their sockets says it's in use
//!   (`presence.set`). Each socket starts as not in use, so released apps, which never say, leave
//!   their people inactive.
//! - **Timing.** Becoming active shows at once. Becoming inactive shows only once no socket has
//!   been in use for the grace ([`Presence::sweep`], run every few seconds), so a reload or a
//!   quick look at another app doesn't flicker.
//! - **Watching.** Each socket watches up to a few dozen people (`presence.watch`) and hears
//!   `presence.changed` as they change. What each watcher reads is decided by
//!   [`policy::see_presence`]: people who don't share their presence ([`Presence::set_shared`])
//!   read as inactive, and their watchers are told at once.
//! - **Repair.** A socket that missed a `presence.changed` or a `presence` answer (its queue was
//!   too full) is marked stale ([`Presence::mark_stale`]) and gets a fresh `presence` answer for
//!   its whole watch set at the next check with room ([`Presence::snapshot`]), so nobody keeps
//!   showing someone who has gone, hidden or been deactivated.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::policy;
use crate::users::OrgRole;

/// A change to tell watchers: `user` now reads as `active` to the sockets `to` (in ID order).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Told {
    pub user: Uuid,
    pub active: bool,
    pub to: Vec<u64>,
}

/// Presence on this server: each socket's state and watch set, each person's state, who watches
/// whom, and who doesn't share their presence.
#[derive(Debug, Default)]
pub(crate) struct Presence {
    sockets: HashMap<u64, Socket>,
    /// People with a socket here, or still shown as active during the grace.
    people: HashMap<Uuid, Person>,
    /// For each person watched, the sockets watching them.
    watchers: HashMap<Uuid, HashSet<u64>>,
    /// People who don't share their presence (part 1's `sharePresence: false`).
    hidden: HashSet<Uuid>,
    /// The version of the last change to each person's sharing applied here (see
    /// [`Presence::set_shared`]): one per person who changed it, at most one per account.
    shared_versions: HashMap<Uuid, i64>,
}

#[derive(Debug)]
struct Socket {
    user: Uuid,
    /// The organisation role of whoever it belongs to, for [`policy::see_presence`].
    viewer: OrgRole,
    in_use: bool,
    /// Its person was deactivated: it's closing, and counts for nothing more.
    ended: bool,
    watching: Vec<Uuid>,
    /// It missed a presence message, so what it shows may be wrong until a fresh answer.
    stale: bool,
}

#[derive(Debug, Default)]
struct Person {
    sockets: usize,
    in_use: usize,
    /// What watchers were last told (before [`policy::see_presence`]): active, or not.
    shown: bool,
    /// When the last socket in use stopped being so, while still shown.
    idle_since: Option<Instant>,
}

impl Presence {
    /// A socket of `user` (whose organisation role is `viewer`) opened: not in use, watching
    /// nobody.
    pub(crate) fn add(&mut self, id: u64, user: Uuid, viewer: OrgRole) {
        self.sockets.insert(
            id,
            Socket {
                user,
                viewer,
                in_use: false,
                ended: false,
                watching: Vec::new(),
                stale: false,
            },
        );
        self.people.entry(user).or_default().sockets += 1;
    }

    /// Socket `id` closed: it stops watching, and stops counting as in use (which shows only
    /// after the grace).
    pub(crate) fn remove(&mut self, id: u64, now: Instant) {
        let Some(socket) = self.sockets.remove(&id) else {
            return;
        };
        self.unwatch(id, &socket.watching);
        let Some(person) = self.people.get_mut(&socket.user) else {
            return;
        };
        person.sockets -= 1;
        if socket.in_use {
            person.in_use -= 1;
            if person.in_use == 0 {
                person.idle_since = Some(now);
            }
        }
        if person.sockets == 0 && !person.shown {
            self.people.remove(&socket.user);
        }
    }

    /// Socket `id` says it's in use, or not. Becoming active is told at once; becoming inactive
    /// waits for [`Presence::sweep`].
    pub(crate) fn set_in_use(&mut self, id: u64, in_use: bool, now: Instant) -> Vec<Told> {
        let Some(socket) = self.sockets.get_mut(&id) else {
            return Vec::new();
        };
        if socket.ended || socket.in_use == in_use {
            return Vec::new();
        }
        socket.in_use = in_use;
        let user = socket.user;
        let person = self.people.entry(user).or_default();
        if in_use {
            person.in_use += 1;
            person.idle_since = None;
            if person.shown {
                return Vec::new();
            }
            person.shown = true;
            let hidden = self.hidden.contains(&user);
            self.tell(user, (false, hidden), (true, hidden))
        } else {
            person.in_use -= 1;
            if person.in_use == 0 {
                person.idle_since = Some(now);
            }
            Vec::new()
        }
    }

    /// Socket `id` now watches `users` instead (duplicates left out, cut to the first `max`).
    /// Returns each one and whether it reads as active to this socket now, in that order.
    pub(crate) fn watch(&mut self, id: u64, users: &[Uuid], max: usize) -> Vec<(Uuid, bool)> {
        let Some(socket) = self.sockets.get_mut(&id) else {
            return Vec::new();
        };
        let mut seen = HashSet::new();
        let wanted: Vec<Uuid> = users
            .iter()
            .copied()
            .filter(|user| seen.insert(*user))
            .take(max)
            .collect();
        let earlier = std::mem::replace(&mut socket.watching, wanted.clone());
        let viewer = socket.viewer;
        self.unwatch(id, &earlier);
        for user in &wanted {
            self.watchers.entry(*user).or_default().insert(id);
        }
        wanted
            .into_iter()
            .map(|user| (user, self.reads_active(viewer, user)))
            .collect()
    }

    /// Socket `id` missed a presence message: it needs a fresh answer.
    pub(crate) fn mark_stale(&mut self, id: u64) {
        if let Some(socket) = self.sockets.get_mut(&id) {
            socket.stale = true;
        }
    }

    /// Socket `id` has a fresh answer queued: it shows what's true again.
    pub(crate) fn mark_fresh(&mut self, id: u64) {
        if let Some(socket) = self.sockets.get_mut(&id) {
            socket.stale = false;
        }
    }

    /// The sockets that missed a presence message, in ID order.
    pub(crate) fn stale(&self) -> Vec<u64> {
        let mut stale: Vec<u64> = self
            .sockets
            .iter()
            .filter(|(_, socket)| socket.stale)
            .map(|(id, _)| *id)
            .collect();
        stale.sort_unstable();
        stale
    }

    /// What socket `id` should show now: each person it watches and whether they read as active
    /// to it, in the order it asked.
    pub(crate) fn snapshot(&self, id: u64) -> Option<Vec<(Uuid, bool)>> {
        let socket = self.sockets.get(&id)?;
        Some(
            socket
                .watching
                .iter()
                .map(|user| (*user, self.reads_active(socket.viewer, *user)))
                .collect(),
        )
    }

    /// Whether `user` reads as active to a socket of someone with the role `viewer`.
    pub(crate) fn reads_active(&self, viewer: OrgRole, user: Uuid) -> bool {
        let shown = self.people.get(&user).is_some_and(|person| person.shown);
        visible(viewer, shown, self.hidden.contains(&user))
    }

    /// Shows as inactive everyone whose sockets have all been out of use (or closed) for
    /// `grace` by `now`.
    pub(crate) fn sweep(&mut self, now: Instant, grace: Duration) -> Vec<Told> {
        let gone: Vec<Uuid> = self
            .people
            .iter()
            .filter(|(_, person)| {
                person.shown
                    && person.in_use == 0
                    && person
                        .idle_since
                        .is_some_and(|since| now.saturating_duration_since(since) >= grace)
            })
            .map(|(user, _)| *user)
            .collect();
        let mut told = Vec::new();
        for user in gone {
            told.extend(self.hide(user));
        }
        told
    }

    /// Whether `user` shares their presence, as of their change number `version` (bumped by each
    /// write, in commit order). Turning it off reads them as inactive to everyone at once; turning
    /// it on shows them again if they're active. A change no newer than the last one applied
    /// here changes nothing, so two quick changes apply in the order they were committed,
    /// whatever order they arrive in.
    pub(crate) fn set_shared(&mut self, user: Uuid, shares: bool, version: i64) -> Vec<Told> {
        let last = self.shared_versions.entry(user).or_insert(i64::MIN);
        if version <= *last {
            return Vec::new();
        }
        *last = version;
        let changed = if shares {
            self.hidden.remove(&user)
        } else {
            self.hidden.insert(user)
        };
        let shown = self.people.get(&user).is_some_and(|person| person.shown);
        if !changed || !shown {
            return Vec::new();
        }
        self.tell(user, (true, shares), (true, !shares))
    }

    /// `user` was deactivated: their sockets (which are closing) count for nothing more, and they
    /// read as inactive at once, without the grace.
    pub(crate) fn end(&mut self, user: Uuid) -> Vec<Told> {
        for socket in self.sockets.values_mut() {
            if socket.user == user {
                socket.ended = true;
                socket.in_use = false;
            }
        }
        if let Some(person) = self.people.get_mut(&user) {
            person.in_use = 0;
        }
        self.hide(user)
    }

    /// Stops showing `user` as active, telling their watchers.
    fn hide(&mut self, user: Uuid) -> Vec<Told> {
        let Some(person) = self.people.get_mut(&user) else {
            return Vec::new();
        };
        person.idle_since = None;
        if !person.shown {
            return Vec::new();
        }
        person.shown = false;
        if person.sockets == 0 {
            self.people.remove(&user);
        }
        let hidden = self.hidden.contains(&user);
        self.tell(user, (true, hidden), (false, hidden))
    }

    /// What `user`'s watchers are told when what they're shown goes from `before` to `after`
    /// (each `(shown, hidden)`): one [`Told`] for those who now read them as active, one for
    /// those who now don't, and nothing for watchers who read the same as before.
    fn tell(&self, user: Uuid, before: (bool, bool), after: (bool, bool)) -> Vec<Told> {
        let Some(watchers) = self.watchers.get(&user) else {
            return Vec::new();
        };
        let (mut on, mut off) = (Vec::new(), Vec::new());
        for id in watchers {
            let Some(socket) = self.sockets.get(id) else {
                continue;
            };
            let was = visible(socket.viewer, before.0, before.1);
            let is = visible(socket.viewer, after.0, after.1);
            match (was, is) {
                (false, true) => on.push(*id),
                (true, false) => off.push(*id),
                _ => {}
            }
        }
        [(true, on), (false, off)]
            .into_iter()
            .filter(|(_, to)| !to.is_empty())
            .map(|(active, mut to)| {
                to.sort_unstable();
                Told { user, active, to }
            })
            .collect()
    }

    fn unwatch(&mut self, id: u64, users: &[Uuid]) {
        for user in users {
            if let Some(watchers) = self.watchers.get_mut(user) {
                watchers.remove(&id);
                if watchers.is_empty() {
                    self.watchers.remove(user);
                }
            }
        }
    }

    /// How many watch entries are kept, in all (for tests and the performance notes).
    #[cfg(test)]
    fn watch_entries(&self) -> usize {
        self.watchers.values().map(HashSet::len).sum()
    }
}

/// Whether someone shown as `shown`, `hidden` or not, reads as active to `viewer`. Someone with a
/// socket here has an active account: deactivating closes their sockets, and [`Presence::end`]
/// hides them at once.
fn visible(viewer: OrgRole, shown: bool, hidden: bool) -> bool {
    shown && policy::see_presence(viewer, !hidden, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GRACE: Duration = Duration::from_secs(30);

    fn person(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    fn told(user: u128, active: bool, to: &[u64]) -> Told {
        Told {
            user: person(user),
            active,
            to: to.to_vec(),
        }
    }

    /// Ada (1) has sockets 1 and 2; Bo (2) watches her from socket 3, Cy (3) from socket 4.
    fn watched_ada() -> (Presence, Instant) {
        let mut presence = Presence::default();
        presence.add(1, person(1), OrgRole::Member);
        presence.add(2, person(1), OrgRole::Member);
        presence.add(3, person(2), OrgRole::Member);
        presence.add(4, person(3), OrgRole::Owner);
        presence.watch(3, &[person(1)], 50);
        presence.watch(4, &[person(1)], 50);
        (presence, Instant::now())
    }

    #[test]
    fn sockets_start_not_in_use_and_becoming_active_is_told_at_once() {
        let (mut presence, now) = watched_ada();
        assert!(!presence.reads_active(OrgRole::Member, person(1)));

        assert_eq!(presence.set_in_use(1, true, now), [told(1, true, &[3, 4])]);
        assert!(presence.reads_active(OrgRole::Member, person(1)));
        // A second socket in use, or the same one again, changes nothing.
        assert_eq!(presence.set_in_use(2, true, now), []);
        assert_eq!(presence.set_in_use(1, true, now), []);
    }

    #[test]
    fn becoming_inactive_waits_for_the_grace_after_the_last_socket() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);
        presence.set_in_use(2, true, now);

        assert_eq!(presence.set_in_use(1, false, now), []);
        assert_eq!(presence.sweep(now + GRACE * 2, GRACE), []);
        assert_eq!(presence.set_in_use(2, false, now), []);
        assert_eq!(
            presence.sweep(now + GRACE - Duration::from_secs(1), GRACE),
            []
        );
        assert!(presence.reads_active(OrgRole::Member, person(1)));

        assert_eq!(
            presence.sweep(now + GRACE, GRACE),
            [told(1, false, &[3, 4])]
        );
        assert!(!presence.reads_active(OrgRole::Member, person(1)));
        assert_eq!(presence.sweep(now + GRACE * 2, GRACE), []);
    }

    #[test]
    fn coming_back_within_the_grace_tells_nobody_anything() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);
        presence.set_in_use(1, false, now);
        // A reload: the socket closes, a new one opens and says it's in use.
        presence.remove(1, now);
        presence.add(5, person(1), OrgRole::Member);

        assert_eq!(presence.set_in_use(5, true, now + GRACE / 2), []);
        assert_eq!(presence.sweep(now + GRACE * 2, GRACE), []);
        assert!(presence.reads_active(OrgRole::Member, person(1)));
    }

    #[test]
    fn a_closed_socket_counts_until_the_grace_then_is_forgotten() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);

        presence.remove(1, now);
        presence.remove(2, now);
        assert!(presence.reads_active(OrgRole::Member, person(1)));
        assert_eq!(
            presence.sweep(now + GRACE, GRACE),
            [told(1, false, &[3, 4])]
        );

        assert!(!presence.people.contains_key(&person(1)));
    }

    #[test]
    fn watching_answers_each_person_once_in_order_and_cut_to_the_maximum() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);
        let many: Vec<Uuid> = (100..200).map(person).collect();
        let mut asked = vec![person(1), person(99), person(1)];
        asked.extend(&many);

        let answer = presence.watch(3, &asked, 50);

        assert_eq!(answer.len(), 50);
        assert_eq!(answer[0], (person(1), true));
        assert_eq!(answer[1], (person(99), false));
        assert_eq!(answer[2], (person(100), false));
        assert_eq!(answer[49], (person(147), false));
        // Socket 3's 50 and socket 4's one.
        assert_eq!(presence.watch_entries(), 51);
    }

    #[test]
    fn a_new_watch_set_replaces_the_last_and_only_watchers_are_told() {
        let (mut presence, now) = watched_ada();
        presence.add(5, person(4), OrgRole::Member);
        presence.watch(3, &[person(4)], 50);

        assert_eq!(presence.set_in_use(1, true, now), [told(1, true, &[4])]);
        assert_eq!(presence.set_in_use(5, true, now), [told(4, true, &[3])]);
        presence.watch(4, &[], 50);
        presence.remove(3, now);
        assert_eq!(presence.watch_entries(), 0);
        assert!(presence.watchers.is_empty());
    }

    #[test]
    fn people_who_dont_share_read_as_inactive_and_watchers_are_told_at_once() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);

        assert_eq!(
            presence.set_shared(person(1), false, 1),
            [told(1, false, &[3, 4])]
        );
        assert!(!presence.reads_active(OrgRole::Owner, person(1)));
        assert_eq!(presence.watch(3, &[person(1)], 50), [(person(1), false)]);
        // Saying so again changes nothing; going idle and back tells nobody while hidden.
        assert_eq!(presence.set_shared(person(1), false, 2), []);
        presence.set_in_use(1, false, now);
        assert_eq!(presence.sweep(now + GRACE, GRACE), []);
        assert_eq!(presence.set_in_use(1, true, now + GRACE), []);

        assert_eq!(
            presence.set_shared(person(1), true, 3),
            [told(1, true, &[3, 4])]
        );
        assert!(presence.reads_active(OrgRole::Member, person(1)));
    }

    #[test]
    fn hiding_someone_inactive_or_unknown_tells_nobody() {
        let (mut presence, _) = watched_ada();

        assert_eq!(presence.set_shared(person(1), false, 1), []);
        assert_eq!(presence.set_shared(person(1), true, 2), []);
        assert_eq!(presence.set_shared(person(42), false, 1), []);
        assert!(!presence.reads_active(OrgRole::Member, person(42)));
    }

    #[test]
    fn deactivating_someone_hides_them_at_once_and_their_closing_sockets_count_for_nothing() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);
        presence.set_in_use(2, true, now);

        assert_eq!(presence.end(person(1)), [told(1, false, &[3, 4])]);
        assert!(!presence.reads_active(OrgRole::Member, person(1)));
        assert_eq!(presence.set_in_use(1, true, now), []);
        presence.remove(1, now);
        presence.remove(2, now);
        assert_eq!(presence.sweep(now + GRACE, GRACE), []);
        assert!(!presence.people.contains_key(&person(1)));
    }

    #[test]
    fn a_stale_socket_gets_a_snapshot_of_its_watch_set_as_it_reads_now() {
        let (mut presence, now) = watched_ada();
        presence.watch(3, &[person(9), person(1)], 50);
        presence.set_in_use(1, true, now);
        assert_eq!(presence.stale(), Vec::<u64>::new());

        presence.mark_stale(4);
        presence.mark_stale(3);
        presence.mark_stale(42);

        assert_eq!(presence.stale(), [3, 4]);
        assert_eq!(
            presence.snapshot(3),
            Some(vec![(person(9), false), (person(1), true)])
        );
        assert_eq!(presence.snapshot(42), None);
        presence.mark_fresh(3);
        assert_eq!(presence.stale(), [4]);
        presence.remove(4, now);
        assert_eq!(presence.stale(), Vec::<u64>::new());
    }

    #[test]
    fn the_organisation_role_gives_nobody_more_presence() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);
        presence.set_shared(person(1), false, 1);

        for viewer in [OrgRole::Owner, OrgRole::Admin, OrgRole::Member] {
            assert!(!presence.reads_active(viewer, person(1)), "{viewer:?}");
        }
    }

    /// Two quick changes may reach the hub in either order: each carries its version (bumped in
    /// commit order by the write), and one older than the last applied changes nothing.
    #[test]
    fn changes_to_sharing_apply_in_the_order_they_were_committed() {
        let (mut presence, now) = watched_ada();
        presence.set_in_use(1, true, now);

        // Off (version 5) and back on (version 6), arriving the other way round.
        assert_eq!(presence.set_shared(person(1), true, 6), []);
        assert_eq!(presence.set_shared(person(1), false, 5), []);
        assert!(presence.reads_active(OrgRole::Member, person(1)));
        // The same version again, or an older one, changes nothing either.
        assert_eq!(presence.set_shared(person(1), false, 6), []);
        assert_eq!(presence.set_shared(person(1), false, 1), []);
        assert!(presence.reads_active(OrgRole::Member, person(1)));

        // A newer one applies.
        assert_eq!(
            presence.set_shared(person(1), false, 7),
            [told(1, false, &[3, 4])]
        );
        assert!(!presence.reads_active(OrgRole::Member, person(1)));
        // Start-up's load (an old version) can't bring back what a later change undid.
        assert_eq!(presence.set_shared(person(2), true, 3), []);
        assert_eq!(presence.set_shared(person(2), false, 2), []);
        assert!(!presence.hidden.contains(&person(2)));
    }
}
