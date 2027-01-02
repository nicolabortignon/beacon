//! The ephemeral worker (Betelgeuse): typing signals from sockets, checked against the database
//! and fanned out, and the presence grace, checked every few seconds. Nothing here is stored,
//! logged or replayed.
//!
//! - **Typing.** Sockets hand `typing.start` and `typing.stop` to the hub
//!   ([`super::Realtime::typing`]), which passes them on over a bounded channel: a socket never
//!   waits on the database, and when the worker is behind, signals are dropped. For each one the
//!   worker reads the conversation's memberships afresh (one query, at most 250 rows by primary
//!   key), so someone removed stops sending and seeing typing at once, checks
//!   [`policy::send_typing`], and sends one text to the other members' sockets
//!   ([`policy::receive_typing`]), never the typist's own.
//! - **Throttle.** At most one `typing.started` per typist per conversation every
//!   [`Limits::typing_interval`]; and a `typing.stopped` only while the typist shows as typing (a
//!   `typing.started` went out within [`Limits::typing_timeout`]), so closing a conversation you
//!   never typed in tells nobody you had it open.

use std::collections::HashMap;
use std::time::Instant;

use sqlx::PgPool;
use uuid::Uuid;

use super::events::{RealtimeEvent, TypingData};
use super::hub::{Limits, Realtime};
use crate::chat::{ChatRole, ConversationKind};
use crate::policy;

/// `typing.start` (`started`) or `typing.stop` from `user`'s socket, about `conversation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TypingSignal {
    pub user: Uuid,
    pub conversation: Uuid,
    pub started: bool,
}

/// Forwards typing signals until the stream stops.
pub(crate) async fn run(realtime: Realtime, db: PgPool) {
    let Some(mut signals) = realtime.take_typing_signals() else {
        return;
    };
    let limits = realtime.limits().clone();
    let mut typists = Typists::default();
    let mut failing = false;
    loop {
        let signal = tokio::select! {
            () = realtime.stopped() => return,
            signal = signals.recv() => match signal {
                Some(signal) => signal,
                None => return,
            },
        };
        match forward(&realtime, &db, &limits, &mut typists, signal).await {
            Ok(()) => failing = false,
            Err(error) => {
                // Once per outage: signals keep coming while the database is away.
                if !failing {
                    tracing::warn!(%error, "can't check typing signals; dropping them");
                }
                failing = true;
            }
        }
    }
}

/// Shows people as inactive once their grace has passed, every [`Limits::presence_check`],
/// until the stream stops.
pub(crate) async fn sweep_presence(realtime: Realtime) {
    let period = realtime.limits().presence_check;
    let mut ticks = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = realtime.stopped() => return,
            _ = ticks.tick() => realtime.sweep_presence(),
        }
    }
}

#[derive(sqlx::FromRow)]
struct MemberRow {
    user_id: Uuid,
    #[sqlx(try_from = "String")]
    role: ChatRole,
    #[sqlx(try_from = "String")]
    kind: ConversationKind,
    last_seq: i64,
    active: bool,
    is_sample: bool,
}

/// Checks one signal and, if it may go, sends it to the conversation's other members.
async fn forward(
    realtime: &Realtime,
    db: &PgPool,
    limits: &Limits,
    typists: &mut Typists,
    signal: TypingSignal,
) -> Result<(), sqlx::Error> {
    let now = Instant::now();
    let key = (signal.user, signal.conversation);
    typists.forget_older_than(now, limits);
    let wanted = if signal.started {
        typists.may_start(key, now, limits)
    } else {
        typists.is_typing(key, now, limits)
    };
    if !wanted {
        return Ok(());
    }
    let members: Vec<MemberRow> = sqlx::query_as(
        "select m.user_id, m.role, c.kind, c.last_seq, u.status = 'active' as active, \
                u.is_sample \
         from conversations c \
         join conversation_members m on m.conversation_id = c.id \
         join users u on u.id = m.user_id \
         where c.id = $1",
    )
    .bind(signal.conversation)
    .fetch_all(db)
    .await?;
    let Some(typist) = members.iter().find(|member| member.user_id == signal.user) else {
        return Ok(());
    };
    let others = || {
        members
            .iter()
            .filter(|member| member.user_id != signal.user)
    };
    // As `chat::select_membership!` has it: a one-to-one's other person must be active.
    let others_active = match typist.kind {
        ConversationKind::Group => true,
        ConversationKind::Direct => others().next().is_some() && others().all(|m| m.active),
    };
    if !policy::send_typing(
        typist.kind,
        Some(typist.role),
        others_active,
        typist.last_seq > 0,
    ) {
        return Ok(());
    }
    let recipients: Vec<Uuid> = others()
        .filter(|member| {
            member.active && !member.is_sample && policy::receive_typing(Some(member.role))
        })
        .map(|member| member.user_id)
        .collect();
    let data = TypingData {
        conversation_id: signal.conversation,
        user_id: signal.user,
    };
    let event = if signal.started {
        typists.started(key, now);
        RealtimeEvent::TypingStarted(data)
    } else {
        typists.stopped(key);
        RealtimeEvent::TypingStopped(data)
    };
    realtime.send_ephemeral(&recipients, event);
    Ok(())
}

/// When each typist's last `typing.started` went out, per conversation: only for as long as
/// receivers show it.
#[derive(Debug, Default)]
struct Typists {
    started: HashMap<(Uuid, Uuid), Instant>,
    forgotten: Option<Instant>,
}

impl Typists {
    /// Whether a `typing.start` may go: none went out for them there within the interval.
    fn may_start(&self, key: (Uuid, Uuid), now: Instant, limits: &Limits) -> bool {
        self.started
            .get(&key)
            .is_none_or(|at| now.saturating_duration_since(*at) >= limits.typing_interval)
    }

    /// Whether they show as typing there: a `typing.started` went out within the timeout.
    fn is_typing(&self, key: (Uuid, Uuid), now: Instant, limits: &Limits) -> bool {
        self.started
            .get(&key)
            .is_some_and(|at| now.saturating_duration_since(*at) < limits.typing_timeout)
    }

    fn started(&mut self, key: (Uuid, Uuid), now: Instant) {
        self.started.insert(key, now);
    }

    fn stopped(&mut self, key: (Uuid, Uuid)) {
        self.started.remove(&key);
    }

    /// Forgets typists nobody shows as typing any more, at most once per timeout.
    fn forget_older_than(&mut self, now: Instant, limits: &Limits) {
        if self
            .forgotten
            .is_some_and(|at| now.saturating_duration_since(at) < limits.typing_timeout)
        {
            return;
        }
        self.forgotten = Some(now);
        self.started
            .retain(|_, at| now.saturating_duration_since(*at) < limits.typing_timeout);
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn key(n: u128) -> (Uuid, Uuid) {
        (Uuid::from_u128(n), Uuid::from_u128(100))
    }

    #[test]
    fn one_start_goes_out_per_interval_and_a_stop_only_while_typing_shows() {
        let limits = Limits::default();
        let now = Instant::now();
        let mut typists = Typists::default();

        assert!(typists.may_start(key(1), now, &limits));
        assert!(!typists.is_typing(key(1), now, &limits));
        typists.started(key(1), now);
        assert!(!typists.may_start(key(1), now + Duration::from_millis(1999), &limits));
        assert!(typists.may_start(key(1), now + Duration::from_secs(2), &limits));
        assert!(typists.may_start(key(2), now, &limits));
        assert!(typists.is_typing(key(1), now + Duration::from_millis(5999), &limits));
        assert!(!typists.is_typing(key(1), now + Duration::from_secs(6), &limits));

        // Stopping lets the next start go at once.
        typists.stopped(key(1));
        assert!(typists.may_start(key(1), now + Duration::from_millis(1), &limits));
        assert!(!typists.is_typing(key(1), now + Duration::from_millis(1), &limits));
    }

    #[test]
    fn typists_are_forgotten_once_nobody_shows_them() {
        let limits = Limits::default();
        let now = Instant::now();
        let mut typists = Typists::default();
        typists.started(key(1), now);
        typists.forget_older_than(now, &limits);
        typists.started(key(2), now + Duration::from_secs(5));

        // Within the timeout of the last clear-out nothing is looked at.
        typists.forget_older_than(now + Duration::from_secs(5), &limits);
        assert_eq!(typists.started.len(), 2);
        typists.forget_older_than(now + Duration::from_secs(7), &limits);
        assert_eq!(typists.started.len(), 1);
        assert!(typists.started.contains_key(&key(2)));
    }
}
