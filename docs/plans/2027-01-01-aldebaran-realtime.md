# Aldebaran: the realtime event stream (server, dark)

> **For Claude:** one track (`feature/aldebaran-realtime`, from `develop`), test-first (superpowers:test-driven-development). Server and `packages/realtime` only: no web or mobile screen changes. Alioth (web) and Alkaid (mobile) build live updates on it; Alnilam's notifications and Arcturus's chat will send their events through it.

**Goal:** one WebSocket per device that tells signed-in clients, within a second, that something they can read has changed, and lets them catch up on what they missed while disconnected. Payloads are IDs and small counts: clients refetch details over REST.

**Architecture** (design doc §2 and §3 "Realtime"; this plan refines it):
- **Outbox, then sequencer.** Writers add a row to `realtime_outbox` in the same transaction as their change, so a rolled-back change never emits. One sequencer moves committed outbox rows into `realtime_events`, giving each a number from a counter it holds locked until its transaction commits. Event numbers therefore become visible strictly in order, whatever order the writers committed in, and no writer waits on a shared lock.
- **Events are stored once, by group or person**, not copied per recipient: a post in the company group is one row, not 3,000. Who receives an event is decided when it's delivered (and again when it's replayed), with the same policy function REST uses.
- **In-process fan-out.** A dispatcher task reads new events, works out each one's audience among the people connected to this server, and puts the message on each of their sockets' bounded queues. Writers wake it after they commit; it also looks every second. More replicas later: each runs its own dispatcher over the same table, and `LISTEN/NOTIFY` replaces the in-process wake-up. Only `Realtime::wake` changes.
- **Cursors are sealed.** An event's position in the stream is a global number, so showing it would tell a client how many events happened elsewhere, including in groups it can't read. Each `id` is that number and the time it was current, sealed with ChaCha20-Poly1305 under a key kept in the database (ring, which rustls already brings): opaque, unforgeable, and the same length for everyone.

**Not in this release:** UI (Alioth, Alkaid), chat, typing and presence (Arcturus, Betelgeuse), several replicas (`LISTEN/NOTIFY`), events for link previews arriving, group settings changing and notifications being read, and push.

---

## Contracts

| What | Contract |
|---|---|
| **Endpoint** | `GET /api/v1/realtime`, upgraded to a WebSocket (RFC 6455). In the OpenAPI document (tag `realtime`), with every message type under `components.schemas` (`RealtimeMessage`, `RealtimeEvent` and the `*Data` payloads). |
| **Query** | `cursor`: the `id` of the last message received, to resume. Optional; longer than 128 characters is `422 validation_failed` on `cursor`. Any other cursor that can't be used (unsealable, from another server, more than 10 minutes old, ahead of the stream) answers `resync`, never an error. |
| **Auth** | As every other endpoint: the `beacon_session` cookie (web) or `Authorization: Bearer` (mobile). Deactivated people, ended sessions and sample people are `401 unauthorized`. |
| **Cross-site** | With the cookie, the handshake must carry an `Origin` that is Beacon's own (the rule the CSRF middleware uses: `BEACON_PUBLIC_URL`, or the request's host). No `Origin`, or another site's, is `403 forbidden`. Bearer handshakes are exempt, as browsers can't add that header. |
| **Refused handshakes** | `401 unauthorized`; `403 forbidden`; `422 validation_failed`; `426` (a plain GET, not an upgrade); `429 rate_limited` with `Retry-After: 30` (5 sockets for this person, or 1,000 for this IP address, already open); `503 busy` with `Retry-After: 5` (starting up, shutting down, or 10,000 sockets open); `503` without a code (no database yet). All `application/problem+json`. Browsers can't read the status of a failed handshake, so the client just backs off. |
| **Envelope** | Every server message is one JSON text frame: `{id, type, data, at}`. `id`: the opaque cursor after this message (59 characters, base64url); `type`: below; `data`: the payload, an object; `at`: RFC 3339, when the change happened (for `ready`, `heartbeat` and `resync`, when it was sent). |
| **Order** | Per socket, events arrive in stream order, each once. Replayed events come before `ready`, live ones after it. Several changes to the same counts in one delivery batch may be merged into the last one (`reactions.changed`, `poll.changed`, `seen.changed`). |
| **Opening** | After the handshake the server sends, in order: `resync` if a `cursor` was sent but can't be used; the missed events if it can; then `ready`. Without a `cursor`, just `ready`. |
| **Client messages** | None are needed; the server ignores text and binary messages up to 1 KiB and closes with `1009` on larger ones. It answers pings, and browsers answer its pings. |
| **Migration** | `0012_realtime.sql` (numbered by the coordinator, after develop's `0011_search`): `realtime_outbox`, `realtime_events`, `realtime_state` (below). |

### Event types

`G` events are about a group's content and reach everyone who can read that group's posts when the event is delivered or replayed (`policy::receive_group_events`, the same rule as `policy::read_posts`). `P` events reach only that person's sockets. `S` messages belong to the socket.

| `type` | To | `data` | When |
|---|---|---|---|
| `post.created` | G | `{postId, groupId, authorId}` | A post was written. |
| `post.updated` | G | `{postId, groupId}` | A post was edited (body, attachments or link preview setting) or pinned or unpinned. |
| `post.deleted` | G | `{postId, groupId}` | A post was deleted. |
| `comment.created` | G | `{commentId, postId, groupId, parentId, authorId, commentCount}` | A comment or reply was written. `parentId` is the thread's top-level comment, or `null`. `commentCount` is the post's `commentCount` now. |
| `comment.updated` | G | `{commentId, postId, groupId}` | A comment's body changed. |
| `comment.deleted` | G | `{commentId, postId, groupId, commentCount}` | A comment was deleted (a top-level one hides its replies). |
| `reactions.changed` | G | `{postId, commentId, groupId, counts, total}` | Reactions to a post (`commentId` `null`) or a comment changed. `counts` has all seven types, as in `ReactionSummary`, without the viewer's own. |
| `poll.changed` | G | `{postId, groupId, options: [{id, voteCount}], voterCount, closedAt}` | Someone voted, changed or withdrew votes, or the poll closed: by hand, or by itself at `closesAt` (sent by Alnilam's `poll.notify_closed` job, so within a minute or so of it). |
| `seen.changed` | G | `{postId, groupId, seenCount}` | Someone saw a post for the first time. |
| `membership.changed` | P | `{groupId, role}` | The person joined, left, was added, removed or given another role, or asked to join, cancelled or was answered. `role` is their role now, `null` when they aren't a member. Refetch the group. |
| `announcement.published` | G | `{announcementId, postId, groupId}` | A post was published as a company announcement (Altair): refetch `GET /announcements/pending`. |
| `announcement.ended` | G | `{announcementId, postId, groupId, reason}` | An announcement stopped being pinned: `reason` is `ended`, `unpublished` or `post_deleted`. Drop it. |
| `announcement.acknowledged` | P | `{announcementId}` | The person acknowledged (or dismissed) an announcement on one device: drop it on the others. |
| `notification.created` | P | `{notificationId, kind}` | The person has a new notification (Alnilam): refetch the first page of `GET /me/notifications` and `GET /me/unread-counts`. Nothing of its content. Sent only while the notification shows to them, as the list decides (`policy::show_notification`), so one about a comment deleted, or in a group they left, before delivery is dropped. |
| `resync` | S | `{}` | What was missed can't be replayed: refetch whatever is on screen. |
| `ready` | S | `{heartbeatSeconds}` | Replay is done; live from here. `heartbeatSeconds` is 25. |
| `heartbeat` | S | `{}` | Every 25 seconds. Its `id` moves the cursor on, so a quiet socket can still resume. |

Counts are read when the event is delivered, not when it was written, so the last event for a post always carries its settled counts. Events whose post or comment has since been deleted are dropped, except `post.deleted` and `comment.deleted`.

**Clocks and timing.** Cursors are sealed with the time an event was numbered (the database's clock), but never later than the server's own now, and judged by the server's clock, so a database clock running ahead can't make fresh cursors look ahead of the stream. Live delivery goes in batches, and count changes are merged within a batch; how events fall into batches depends on when the dispatcher is woken, which any commit does. So how many `reactions.changed` a burst becomes, and how soon they arrive, varies with the server's load, as latency does with any shared server; it carries no content or counts from groups a person can't read. Accepted.

### Close codes

| Code | Meaning | Client |
|---|---|---|
| `1000` | Normal closure. | — |
| `1001` | The server is shutting down. | Reconnect with backoff and resume. |
| `1009` | A client message was over 1 KiB. | Reconnect (a client bug). |
| `1011` | The server failed (replay couldn't be read). | Reconnect with backoff and resume. |
| `4001` | The session ended: signed out, revoked, expired, or the person was deactivated. | Stop; sign in again. |
| `4008` | Too slow: 256 messages were waiting, or one took over 10 s to send. | Reconnect and resume. |
| `4010` | Idle: nothing heard from the client for 60 s (it didn't answer pings). | Reconnect and resume. |

### Limits (every number)

| Limit | Value | Why |
|---|---|---|
| Sockets per person | 5 | Tabs and a phone; a sixth handshake is `429`. |
| Sockets opened per person | 30 a minute (the rate limiter's `RealtimeConnect`; refused handshakes don't count) | A client reconnecting in a loop can't make the server replay for it over and over; then `429` with `Retry-After`. |
| Sockets per IP address | 1,000 | A single host can't take the whole server; offices behind one NAT still fit (about 1,500 sockets are expected for 3,000 people in all). Behind a reverse proxy, set `BEACON_TRUSTED_PROXIES`, as for the other per-IP limits. |
| Sockets in all | 10,000 | Bounds memory: about 20 KiB a socket with its buffers and queue. |
| Heartbeat | every 25 s | A WebSocket ping and a `heartbeat` message, under common 30–60 s proxy idle timeouts. |
| Idle timeout | 60 s without a frame from the client, timed from the last one heard (not checked only at heartbeats) | Two missed pings and some slack. |
| Client message | 1 KiB per message and frame | Clients send nothing. |
| Socket buffers | 4 KiB read; writes flushed per message | The design doc's ~6.5 KB target instead of tungstenite's ~137 KB defaults. |
| Queue per socket | 256 messages | About 5 s of a busy burst; then `4008`. |
| Send timeout | 10 s per message | Then `4008`. |
| Resume window | cursors up to 10 minutes old | Within retention with 5 minutes to spare. |
| Replay | at most 1,000 events; more is `resync` | Catching up by REST is cheaper by then. Counted in events the person can read, with count changes merged across the whole replay (not per page of 500, whose bounds depend on all activity), so neither the answer nor what's sent depends on activity elsewhere. |
| Retention | events kept 15 minutes, pruned every minute, but only those the dispatcher has already routed | Replay needs no more than the resume window; events it hasn't reached (while the database was failing) are kept until it has. |
| Delivery | woken by each commit, and every 1 s; batches of 500 | A missed wake-up costs at most a second. |
| Session check | every 5 s | Sign-out and revocation close sockets at once; this catches the rest (deactivation, expiry). |
| Shutdown | close `1001`, wait up to 5 s | Clients reconnect to the new server with jitter. |
| Client backoff (`packages/realtime`) | 1 s doubling to 30 s, full jitter; reset on `ready` | 1,500 clients don't return at once after a restart. |
| Client watchdog | no message for 2 × `heartbeatSeconds` + 10 s (60 s) | Then it closes and reconnects. |

### Migration `0012_realtime.sql`

```sql
-- Written by each change, in its transaction; emptied by the sequencer.
create table realtime_outbox (
    id bigint generated always as identity primary key,
    group_id uuid,   -- G events (no foreign key: events outlive what they're about)
    user_id uuid,    -- P events
    kind text not null,
    data jsonb not null,
    created_at timestamptz not null default now(),
    check ((group_id is null) <> (user_id is null))
);
-- The stream: numbered by the sequencer, kept 15 minutes.
create table realtime_events (
    id bigint primary key,
    group_id uuid, user_id uuid, kind text not null, data jsonb not null,
    occurred_at timestamptz not null,               -- the outbox row's created_at
    created_at timestamptz not null default now(),  -- when it was numbered
    check ((group_id is null) <> (user_id is null))
);
create index realtime_events_created_at_idx on realtime_events (created_at);
-- One row: the last number given out, and the key that seals cursors (random, made here).
create table realtime_state (
    singleton boolean primary key default true check (singleton),
    last_id bigint not null default 0,
    cursor_key bytea not null check (length(cursor_key) = 32)
);
```

- `data` holds references only (`{postId, authorId}`, `{postId, commentId}`, `{groupId, role}`…); counts are added on delivery.
- No foreign keys, so removing sample data (which deletes rows outright) never touches the stream; an event about a group that's gone reaches nobody.

### Where events are written

| Change | Event |
|---|---|
| `POST /groups/{id}/posts` | `post.created` |
| `PATCH /posts/{id}` (something changed), `POST` and `DELETE /posts/{id}/pin` (pin state changed) | `post.updated` |
| `DELETE /posts/{id}` | `post.deleted` |
| `POST /posts/{id}/comments`, `PATCH` (body changed) and `DELETE /comments/{id}` | `comment.created`, `.updated`, `.deleted` |
| `PUT` and `DELETE` on `/posts/{id}/reaction` and `/comments/{id}/reaction` (a row changed) | `reactions.changed` |
| `PUT` and `DELETE /posts/{id}/poll/votes`, `POST /posts/{id}/poll/close` (it was open) | `poll.changed` |
| `POST /post-views` | `seen.changed` for each post with a new view |
| `groups::add_member` (creating a group, joining, adding, approving), changing a role, leaving or removing, asking to join, cancelling, declining | `membership.changed` to the person |
| Altair's `announcements::emit`: publishing, ending, un-publishing, deleting an announced post, acknowledging | `announcement.published`, `.ended`, and `.acknowledged` to the person |
| Alnilam's `notifications::announce_created`, called by `notifications::write` for every notification it inserts (mentions in posts and comments, comments on a post, replies, polls closing) | `notification.created` to its recipient |
| Alnilam's `poll.notify_closed` job, when a poll closed by itself | `poll.changed` |

Sample data writes no events: it's bulk seeding, and clients load it over REST. Accepting an invite and first-run setup add memberships for someone with no socket yet.

### Closing sockets
- **Sign-out and revocation** (`POST /auth/logout`, `DELETE /me/sessions/{id}`, `POST /me/sessions/revoke-others`) close that session's sockets with `4001` as soon as they commit. A handshake that authenticated just before the revocation committed, and registers just after it closed the session's sockets, isn't caught then: the 5-second session check closes it, and it receives only what the person could read anyway. Accepted: closing that gap would mean a lock shared by every handshake and every sign-out.
- **Everything else** that ends a session (deactivation, which revokes sessions in a trigger; expiry) is caught by the 5-second check, which uses the session extractor's conditions.
- **On delivery** the dispatcher also reads whether each recipient is still active, so a deactivated person gets nothing even before their socket closes.

### `packages/realtime`

```ts
export type RealtimeEventMap = { 'post.created': PostCreatedData; …; 'membership.changed': MembershipChangedData };
export type RealtimeMessage = { [K in RealtimeMessageType]: {id: string; type: K; data: …; at: string} }[RealtimeMessageType];
export function createRealtimeClient(options: RealtimeClientOptions): RealtimeClient;
// options: {url, auth: {kind: 'cookie'} | {kind: 'bearer', token: () => string | Promise<string>}, cursor?, onCursor?,
//           WebSocket?, random?, backoff?: {initialMs, maxMs}}
// client: start(), stop(), reconnectNow(), on(type, handler) → unsubscribe, onResync(handler), onStatus(handler),
//         status: 'idle' | 'connecting' | 'open' | 'reconnecting' | 'stopped' | 'signed-out', cursor
```

- **Auth:** on the web the browser sends the cookie itself (same origin); on mobile the token goes in an `Authorization` header (React Native's `WebSocket` takes `{headers}` as its third argument). Tokens are never put in the URL.
- **Resume:** it remembers the `id` of every message and reconnects with `?cursor=`; `onCursor` lets an app keep it across restarts.
- **Backoff and watchdog** as in the limits table; `4001` stops it with status `signed-out`; apps also call `stop()` when they sign out or get a `401` over REST.
- **Types** are hand-written and checked at compile time against the OpenAPI schemas in `@beacon/api` (`src/events.contract.ts`), as `@beacon/core` does, so `npm run typecheck` fails when the server's events and the client's drift apart.

## Tests
- **Rust, over a real socket** (`tokio-tungstenite` client against the server on `127.0.0.1`, `#[sqlx::test]`):
  - **Auth:** no credentials, an ended session, a deactivated person and a sample person are `401`; a bearer token and a cookie with Beacon's `Origin` connect; a mobile token sent as a cookie is refused.
  - **Origin:** a cookie with another site's `Origin`, or none, is `403`; a bearer token with another `Origin` connects.
  - **Events:** each write above produces its event with the documented `data`, and nothing for writes that change nothing or roll back; `notification.created` reaches only its recipient, and isn't replayed once the notification no longer shows; a poll closing by itself sends `poll.changed` when its job runs.
  - **Visibility:** a non-member never receives a closed or secret group's events (while members do, in the same run); an open group's events reach everyone; joining starts and leaving stops them at once; a person's `membership.changed` reaches only their sockets; replay applies the same rule at replay time (someone removed from a group doesn't get its events replayed).
  - **Resume:** reconnecting with the last `id` replays exactly what was missed, in order, then `ready`; a heartbeat's `id` resumes a quiet socket; a cursor that's unsealable, tampered with, over 10 minutes old or ahead of the stream gets `resync`; more than 1,000 missed events get `resync`.
  - **Closing:** signing out, revoking the session and revoking other sessions close the right sockets with `4001` within a second; deactivation closes them within the session check; shutdown closes with `1001`.
  - **Limits:** a sixth socket for one person and one over the per-IP cap are `429`; a client message over 1 KiB closes with `1009`; an idle client is closed with `4010`; a slow consumer (small socket buffers, not reading) is closed and then resumes without losing an event.
- **Rust units:** cursor sealing (round trip, tampering, other keys), merging count events, the policy rule, limits accounting.
- **Vitest (`packages/realtime`):** against a fake `WebSocket`: connecting with cookie and bearer auth, typed subscriptions, cursor tracking and resume, backoff with jitter and its reset, the watchdog, close codes (`4001` stops, others reconnect), `stop()` and `reconnectNow()`.

## Follow-ups
- `LISTEN/NOTIFY` wake-ups, when Beacon runs more than one replica.
- `post.updated` when a link preview arrives, `group.updated` when a group's settings change, and `notifications.read` so a person's other devices update their badges.
- Make the per-IP cap a setting if an organisation needs more than 1,000 sockets behind one address.
