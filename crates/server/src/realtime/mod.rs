//! Aldebaran, the realtime event stream: one WebSocket per device (`GET /api/v1/realtime`) that
//! tells signed-in clients, within a second, that something they can read has changed, and lets
//! them catch up on what they missed. See `docs/plans/2027-01-01-aldebaran-realtime.md`.
//!
//! - **Writing.** A change adds its events to the outbox with [`emit`], in its own transaction
//!   (so a change that rolls back never emits), then calls [`Realtime::wake`] once committed.
//! - **Numbering and delivering** happen in the dispatcher ([`run`], one per server): see
//!   [`dispatch`]. Who receives an event is decided when it's delivered, with
//!   [`crate::policy::receive_group_events`] (and, for chat,
//!   [`crate::policy::receive_conversation_events`] with [`crate::policy::see_message`] for
//!   events about a message, [`crate::policy::deliver_new_message`] for `message.created`, and
//!   [`crate::policy::receive_own_conversation_event`] for a person's own reactions).
//! - **Sockets** ([`socket`]) replay what a client missed from its cursor, then forward live
//!   events; [`hub`] keeps them, their limits and their queues.
//! - **Cursors** are sealed ([`cursor`]), so positions in the stream never show how much
//!   happened elsewhere.
//! - **Typing and presence** (Betelgeuse) are ephemeral: clients send `typing.*` and
//!   `presence.*` messages ([`socket`]), typing is checked and fanned out by [`ephemeral`], and
//!   presence is kept in memory in the hub ([`presence`]). Never stored or replayed; see
//!   `docs/plans/2027-01-01-betelgeuse-chat-presence.md`.

mod cursor;
mod dispatch;
mod ephemeral;
mod events;
mod hub;
mod presence;
pub(crate) mod socket;

use sqlx::PgPool;

use crate::AppState;

pub(crate) use dispatch::emit;
pub use dispatch::{POLL_INTERVAL, RETENTION, prune};
pub use events::{
    AnnouncementAcknowledgedData, AnnouncementEndReason, AnnouncementEndedData,
    AnnouncementPublishedData, CommentChangedData, CommentCreatedData, CommentDeletedData,
    ConversationMembershipChangedData, ConversationUpdatedData, EmptyData, MembershipChangedData,
    MessageCreatedData, MessageDeletedData, NotificationCreatedData, PersonPresence,
    PollChangedData, PollOptionCount, PostChangedData, PostCreatedData, PresenceData,
    PresenceSetData, PresenceWatchData, ReactionsChangedData, ReadyData, RealtimeClientMessage,
    RealtimeEvent, RealtimeMessage, SeenChangedData, TypingData, TypingSignalData,
};
pub(crate) use events::{Change, Scope};
pub use hub::{Limits, Realtime};
pub use socket::MAX_CURSOR_LEN;

/// The server's realtime stream, until it's shut down: the dispatcher ([`dispatch::run`]), the
/// ephemeral worker for typing ([`ephemeral::run`]) and the presence grace
/// ([`ephemeral::sweep_presence`]). Every replica runs one.
pub async fn run(state: AppState, db: PgPool) {
    let realtime = state.realtime().clone();
    tokio::join!(
        dispatch::run(state, db.clone()),
        ephemeral::run(realtime.clone(), db),
        ephemeral::sweep_presence(realtime),
    );
}
