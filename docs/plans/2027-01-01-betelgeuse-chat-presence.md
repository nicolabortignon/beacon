# Betelgeuse: chat presence (typing, read receipts, presence, unread across devices)

> **For Claude:** Aston leads it end to end, server included. It builds on **Arcturus** (`docs/plans/2027-01-01-arcturus-chat-server.md`, on `develop` since 0.0.27) and **Aldebaran**'s stream (`docs/plans/2027-01-01-aldebaran-realtime.md`); the client slices also need **Atria** (web) and **Avior** (mobile) released. Test-first (superpowers:test-driven-development): Rust integration tests against the shared dev Postgres (`#[sqlx::test]`, real sockets for the realtime parts), Vitest on web and mobile. Builds and tests stay modest (`CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, Vitest `--maxWorkers=4`). **Bellatrix** (attachments, reactions, replies, edit and delete) extends the same module in parallel: "Working with Bellatrix" says who wires what.

**Goal:** chat feels alive and stays in step across a person's devices:
- **unread across devices:** reading a conversation on the phone clears it on the laptop at once (Arcturus left this to a `conversation.read` event);
- **read receipts:** "Seen" under your newest message in a one-to-one, "Seen by 3" or "Seen by everyone" in a group, and who has seen it;
- **the mention marker:** a conversation with an unread message mentioning you says so in the list (Arcturus assigned it here);
- **typing:** "Ada Lovelace is typing…" while someone writes;
- **presence:** a dot for colleagues who are active in Beacon right now;
- **privacy switches:** read receipts and presence can each be turned off.

**Feature:** F24 in `docs/research/workplace-features.md` (typing, read receipts, presence, unread counts across devices). Queue row 22 in the design doc, §10.

**Not in this release (and why):**
- **"Away", "Busy" and "last seen":** presence is active or not, nothing more, and no time is ever shown or stored. A "last seen" log is a record of someone's working day; Beacon shouldn't keep one.
- **Presence outside chat** (profiles, the directory, search, mentions): the same socket data can drive it later; the owner decides where (open question).
- **Organisation-wide settings** forcing receipts or presence off for everyone (Fomalhaut's org settings, open question).
- **Typing and presence across several server replicas:** Beacon runs one (the NAS). With more, they go over Postgres `LISTEN/NOTIFY`, alongside Aldebaran's planned wake-up (follow-up).
- **Push that skips people active on another device** (Denebola will use presence).
- **Backfilling mentions** for messages sent before this release: they don't mark conversations.

---

## Contracts

### Unread across devices

- When a person's "last read" marker moves (`POST /conversations/{id}/read`), their own sockets get **`conversation.read`** `{conversationId, lastReadMessageId, unreadCount, mentioned}`, read when it's delivered (as Arcturus's counts are), so every device shows the same row. The badge: clients fetch `GET /me/unread-counts` again (gathered, after up to 1 s).
- **Sending** moves the marker too but sends no `conversation.read`: the sender's other devices already get `message.created` with their own message, which marks the conversation read there (Atria and Avior do this today).
- Merged within a batch per person and conversation (the last carries the state at delivery). Sent only while the person is a member, and only if it happened since they joined, live or replayed.

### Read receipts ("Seen")

**Only the author learns who has read their messages, and only about their newest one live.** That's what the blocks show (the receipt sits under the reader's newest own message), and it keeps the cost flat in a 250-person group (see Performance).

- **`Conversation.receipt`**: `{messageId, seenCount, audienceCount}` for the caller's newest own message they can see (and, with Bellatrix, that isn't deleted); `null` when they have none, or when they don't share read receipts themselves.
  - `audienceCount`: the other members, active, whose history includes it (`history_from < seq`).
  - `seenCount`: of those, the ones who share read receipts and whose marker has reached it.
  - Clients say "Seen" (a one-to-one) or "Seen by everyone" (a group) when `seenCount == audienceCount > 0`, "Seen by N" when `seenCount > 0`, and "Sent" otherwise (`receiptWords` in `@beacon/core`, so web and mobile agree).
- **`receipt.changed`** `{conversationId, receipt}` goes to an author when someone's marker moves past the author's newest own message: written by marking read and by sending (which marks read), for each other member whose newest message lies between the reader's old and new marker, if the reader shares receipts. Read at delivery; merged within a batch per author and conversation; dropped when the author doesn't share receipts or is no longer a member.
- **Who has seen a message:** `GET /conversations/{id}/messages/{messageId}/seen-by` answers `{items: UserSummary[], audienceCount}`, by name: for the message's author only, while they share receipts, for any of their messages they can see.
- **Newcomers never count for what came before them:** a member only counts for messages in their history, so someone added after a message never shows as having seen it, even though their marker starts past it.
- **Reciprocal:** someone who turns receipts off isn't counted in anyone's receipts, and gets none for their own messages (`receipt: null`, no `receipt.changed`, `403` on seen-by). Nothing tells others whether someone has them off: they simply never count, as if they hadn't read yet.
- **The numbering stays on the server:** receipts name message IDs the caller can see, never numbers or messages outside their history.

### The mention marker

- **`Conversation.mentioned`** (and in `conversation.read`): `true` when an unread message (after the caller's marker, from someone else, in their history) mentions them. The list shows "@".
- Stored on send in `chat_mentions`: the people the body mentions (`posts::check_markdown` already extracts them) who are members at that moment, the sender left out. Mentioning someone outside the conversation stores nothing and tells them nothing, as today.
- Still no notification: a mention in chat badges the conversation, as Arcturus decided.

### Typing

- **Clients send** `typing.start {conversationId}` at most every 3 seconds while the composer's text changes (the blocks' `TYPING_SIGNAL_MS`), and `typing.stop {conversationId}` when the composer is emptied, the message is sent, or the conversation is closed.
- **The server checks each one** (`policy::send_typing`): the typist is a member who could send to the conversation (so not a one-to-one with someone deactivated), and **the conversation has at least one message**, since typing in an empty one-to-one would tell the other person it was opened (Arcturus's rule). Groups follow the same rule, so it has one meaning (part 2, decided). The typist must be a live person too (`policy::live_person`: an active account, not a sample person). It forwards at most one `typing.started` per typist per conversation every 2 seconds, **whatever stops come between**, and at most one per typist a second **across all their conversations** (part 2, decided after review), and drops the rest. So one person causes at most one start and one stop a second, however they alternate start and stop or spread starts over many big groups.
- **A `typing.stop` goes out only while the typist shows as typing** (a `typing.started` went out for them there within the last 6 seconds; part 2, decided): the apps send it when a conversation is closed, and closing one you never typed in must not tell the others you had it open. A stop that goes out ends the typing, once, but doesn't reset the 2-second interval: a start right after it waits until 2 seconds after the last start (the client's next signal, at most 3 seconds later, shows it).
- **Who sees it:** the conversation's other members, live (`policy::receive_typing` with `live_person`) and connected, on all their sockets; never the typist's own devices. Membership is read afresh for every signal, so someone removed stops seeing (and sending) typing at once.
- **Receivers** show someone as typing for 6 seconds after their last `typing.started`, until `typing.stopped`, or until a `message.created` from them, whichever comes first.
- Typing is never stored, never replayed and never moves a cursor.

### Presence

- **Active or not.** A person is active while at least one of their sockets says it's in use. Each socket starts as not in use. The apps send `presence.set {active: true}` when their page or app is in front and being used, and `{active: false}` when it's hidden, in the background, or after 5 minutes without input. Released apps never send it, so their people show as not active, which is the safe way round.
- **Timing:** becoming active shows at once. Becoming inactive shows after 30 seconds (checked every 5 seconds), so a reload, a reconnect or a quick look at another app doesn't flicker. A socket that dies without closing counts until the 60-second idle timeout: a phone that loses its network shows as inactive within about 95 seconds.
- **Watching:** `presence.watch {userIds}` replaces the socket's set, up to 50 people: those on screen. The server answers `presence {people: [{userId, active}]}` with each one's state now, then sends `presence.changed {userId, active}` as they change. The apps send the set again after each reconnect (`@beacon/realtime` remembers it, leaving out ids that aren't UUIDs, since the server ignores a list with any).
  - **Repair** (part 2, decided after review): a socket too far behind to take a `presence.changed` or an answer is marked stale, and the next presence check (every 5 s) with room in its queue sends it a fresh `presence` answer for its whole watch set, so `presence` can come unasked and always replaces what the app shows. The answer to `presence.watch` takes any free place in the queue (one per request, and requests are rate-limited); broadcasts keep to the ephemeral half.
- **Who sees whom:** anyone signed in may watch anyone, as the directory shows everyone (`policy::see_presence`; guests, when they come, can be narrowed there). **Decided** (Martin, 2027-01-02, open question 2): the whole organisation, as built; people who don't want to be seen turn `sharePresence` off (part 1). No database check in `watch`. If the owner decides otherwise, narrowing it is a follow-up. Unknown IDs, deactivated people, sample people and people who don't share presence all read `active: false`, so presence never says whether an ID is a person.
- **Turning it off** (`sharePresence: false`): they read as not active to everyone, and their watchers are told at once. Not reciprocal: they still see others (open question).
  - **Who builds what** (part 2, decided): part 2 builds the effect in the hub, `Realtime::set_presence_shared(user, shares)`, with its tests (hidden people read as inactive, their watchers are told at once, turning it back on shows them again if active). Part 1, which owns `/me/preferences` and the migration, adds the column and the field, calls it once `PATCH /me/preferences` commits, and at start-up calls it with `false` for everyone who has it off (before sockets are taken; a change racing that read can only leave someone hidden, the safe way round). Until part 1 ships, everyone shares; part 2 is dark, so nobody shows as active anyway.
  - **For part 1, ordering** (from review): two quick changes must reach the hub in commit order, or a slower `false` could land after a later `true`. Either give each change a per-user version (say `users.presence_version`, bumped by the `UPDATE … RETURNING`) and have the hub ignore an older one (add a `version` argument to `set_presence_shared` then), or call it while still holding the person's row lock and only after the write can no longer fail. **Start-up:** load the hidden set in `dispatch::run` after `load_state` and before `realtime.start()`, so no socket is taken before it's known; `set_presence_shared` works before the stream starts. (No hook is added in part 2: there's no column to read yet.)
- **Deactivating someone** reads them as inactive at once, without the grace (part 2, decided): the hub's `close_user` hides them as it closes their sockets, and the session check (every 5 s) also hides anyone connected who is no longer active or is a sample person, which catches a socket that registered just as its person was deactivated.
- **Kept in memory only,** on the server holding the sockets: never stored, logged or audited, and forgotten on restart.

### Settings (`/me/preferences`)

- `Preferences` gains **`sharePresence`** and **`shareReadReceipts`**, both `true` by default (open question), changed with `PATCH /me/preferences` like `theme`. Only the person reads or changes them, as today.
- Turning presence sharing off or on takes effect on every socket as the request commits. Turning receipts off or on takes effect in the next count (counts are read when asked for or delivered). Others aren't told.

### The socket: client messages and ephemeral messages

Aldebaran's socket ignored everything clients sent. Betelgeuse gives it four client messages and four messages that are never stored.

- **Client messages:** JSON text frames `{type, data}`: `typing.start`, `typing.stop`, `presence.set`, `presence.watch`. Unknown types and malformed frames are ignored. **At most 4 KiB each** (was 1 KiB, still closed with `1009` above it): 50 IDs take about 2 KB.
- **Their rate:** 60 a minute per socket, in bursts of up to 20; more are dropped. A socket sending more than 120 in a minute is closed with **`1008`** ("Too many messages."): a client bug, so it reconnects with backoff.
- **The socket task never waits on the database:** it hands typing signals to the hub's ephemeral worker over a bounded channel (1,024 waiting; when full, signals are dropped), which checks membership in one query and fans out. Presence is handled in memory under the hub's lock.
- **Ephemeral messages** (`typing.started`, `typing.stopped`, `presence`, `presence.changed`) use the usual envelope `{id, type, data, at}`; their `id` repeats the socket's current cursor, so it doesn't move and resuming from it works exactly as before (released clients, which remember every `id`, are unaffected). `at` is when it was sent. They go through each socket's queue but **never close a socket**: when the queue is full they're dropped.
  - **As built** (part 2, decided): the hub renders `{type, data, at}` once per change and queues that one text for every socket that gets it; each socket puts its current cursor in front as it sends. The cursor is the socket's position sealed once per position: it opens to the same position as the last message's `id` (sealing uses a random nonce, so the characters differ), and resuming from either replays the same. Ephemeral messages take **at most half of a socket's queue** (dropped once half its places are taken), so they can never fill it and get the socket closed as too slow by the next stored event.
  - **Rates as built:** a bucket of 20 that earns one message back every second; the flood count runs in 60-second windows, each opened by the first message after the last one ended, and counts dropped messages too. Text and binary frames count; pings and pongs don't. A watch list with anything that isn't a UUID is malformed (ignored whole); duplicates are left out before the cut to 50, and `presence` answers in the order asked.
  - **Where it runs:** the ephemeral worker and the presence check (every 5 s) are spawned beside the dispatcher by `realtime::run`, each in a task of its own so a failure in one can't stop the others, and aborted with it; one each per server. The limits are in `realtime::Limits`, so tests shorten them.
  - **A flooding client** (`@beacon/realtime`, decided after review): after a `1008`, `ready` no longer resets the backoff; it keeps growing until a connection ends some other way.

### API (`/api/v1`)

| Method and path | Request | Response | Who |
|---|---|---|---|
| `GET /conversations`, `GET /conversations/{id}` | unchanged | `Conversation` gains `receipt` and `mentioned` | Members |
| `POST /conversations/{id}/read` | unchanged | unchanged; now writes `conversation.read` and `receipt.changed` | Members |
| `GET /conversations/{id}/messages/{messageId}/seen-by` | — | `200 ConversationSeenBy` | The message's author, sharing receipts |
| `GET`, `PATCH /me/preferences` | `PreferencesUpdate` gains the two switches | `Preferences` gains them | The person |
| `GET /realtime` | the client messages above | the new events below; close code `1008` | Anyone signed in |

**Answers.** Seen-by: `404` for non-members and for message IDs not in the caller's history (as Bellatrix); `403 forbidden` "Only its author can see who has seen a message." and "Turn on read receipts to see who has seen your messages."; with Bellatrix, "This message was deleted.". **No new error codes.**

**Types** (`@beacon/core`; contract checks in `chat.contract.ts` and `accounts.contract.ts`):

```ts
export interface MessageReceipt { messageId: string; seenCount: number; audienceCount: number }
// Conversation gains:
//   receipt: MessageReceipt | null;   // the caller's newest own message; null if none or they don't share receipts
//   mentioned: boolean;               // an unread message mentions the caller
export interface ConversationSeenBy { items: UserSummary[]; audienceCount: number }
export interface Preferences { theme: Theme; sharePresence: boolean; shareReadReceipts: boolean }
export function receiptWords(receipt: MessageReceipt, kind: ConversationKind): 'Sent' | 'Seen' | 'Seen by everyone' | `Seen by ${number}`;
// CHAT_LIMITS gains: typingSignalMs: 3000, typingTimeoutMs: 6000, presenceIdleMs: 300000, presenceWatchMax: 50
```

`@beacon/realtime` gains the event types, `RealtimeClientMessage`, and on the client `send(message)` (sent while open, dropped otherwise), `setPresence(active)` and `watchPresence(userIds)`, both remembered and sent again after every `ready`.

### Realtime events

**Store once, filter at delivery** (Martin, 2027-01-01 23:01 UTC). No event here has a version per reader:
- **The reader-specific parts are person-scope (`P`) events**, each for one person's own devices. `conversation.read` goes to the reader's devices, and `receipt.changed` to the author's. Each is prepared once, for that one person.
- **Nothing reader-specific goes in a conversation-scope (`C`) event.** Betelgeuse adds no `C` events and no fields to Arcturus's. `Conversation.receipt` and `mentioned` are per caller, but only in REST answers: no event carries a `Conversation`.
- **Ephemeral (`E`) messages are the same text for everyone who gets them.** Typing says who is typing, never anything about the reader. `presence.changed` says one person's state, the same for every watcher. Who gets them is only a filter: the conversation's other members, or the person's watchers.

  If `see_presence` ever narrows who may see whom (guests, say), people outside it get no `presence.changed` at all, rather than a different text. The `presence` answer to `presence.watch` is a reply to one socket, so it's per socket anyway.

| `type` | To | `data` | When |
|---|---|---|---|
| `conversation.read` | P (stored) | `{conversationId, lastReadMessageId, unreadCount, mentioned}` | The person's marker moved. Merged per person and conversation. |
| `receipt.changed` | P (stored) | `{conversationId, receipt: MessageReceipt}` | Someone read past the person's newest message. Merged per person and conversation. |
| `typing.started` | E | `{conversationId, userId}` | Someone started or kept typing (at most every 2 s each). |
| `typing.stopped` | E | `{conversationId, userId}` | They emptied the composer, sent, or closed the conversation. |
| `presence` | E | `{people: [{userId, active}]}` | The answer to `presence.watch`; or, unasked, a fresh one for a socket that missed a presence message. |
| `presence.changed` | E | `{userId, active}` | A watched person became active, or inactive (after 30 s). |

- **P events about a conversation** (the two stored ones) follow one rule, `policy::receive_own_conversation_event`: they reach the person only while they're a member, and only if they happened since they joined, when delivered and when replayed. Nothing from a conversation reaches someone outside it.
  - Bellatrix's `message.own_reaction.changed` (your reaction, to your other devices) uses the same rule, with its history check. Whichever of the two plans ships first builds it.
  - The dispatcher adds these events' conversations to the batch's one membership query, as it does for `C` events, so the check needs no query of its own.
- **Stored as references:** `{conversationId}` only. The counts and IDs are read at delivery, as Aldebaran's counts are. Each event names only messages in its recipient's history (Arcturus's `sees_message` check, which `lastReadMessageId` already uses).
- **`E` (ephemeral)** messages are never stored or replayed (above).

### Policy (`policy.rs`)

Pure functions; the organisation role is never an input to a chat rule, and gives nobody more presence than anyone else. Exhaustive unit tests.
- `live_person(active, is_sample) -> bool` (part 2): an active account of a real person; asked of the typist and of everyone who might be told.
- `send_typing(kind, member, live, others_active, has_messages) -> bool`: a live typist, `send_message` holds and the conversation has a message.
- `receive_typing(member, live) -> bool`: a live member, and `receive_conversation_events`.
- `receive_own_conversation_event(member, joined_at, occurred_at) -> bool`: for `conversation.read` and `receipt.changed`, and for Bellatrix's `message.own_reaction.changed` (which adds `see_message`).
- `in_receipt_audience(reader) -> bool` and `has_seen(reader, seq) -> bool` over `ReaderFacts {is_author, active, shares, history_from, last_read_seq}`: not the author, active, `see_message(history_from, seq)`; and for `has_seen`, sharing and `last_read_seq >= seq`. SQL twins `sql_in_receipt_audience!` and `sql_has_seen!`, used by every count.
- `see_receipts(member, is_author, shares) -> Decision`: for `receipt`, `receipt.changed` and seen-by.
- `see_presence(viewer: OrgRole, target_shares: bool, target_active: bool) -> bool`: everyone signed in sees presence of people who share it and are active accounts.
- `record_mention(is_member, is_sender) -> bool`. With Bellatrix's replies, the quoted message's author is recorded only if that message is in their history as well (`see_message`); see "Working with Bellatrix".

**Auditing: none (decided, as Arcturus).** No admin action exists, and nothing here is one. Preferences are the person's own.

### Limits and rate limits (every number)

| Limit | Value | Why |
|---|---|---|
| Typing signal from clients | every 3 s while typing | The blocks' `TYPING_SIGNAL_MS`. |
| Typing forwarded by the server | at most 1 per typist per conversation every 2 s, stops between or not; at most 1 per typist a second across conversations | Caps a misbehaving client at half again the normal rate, however it alternates or spreads its signals. |
| Typing shown | 6 s after the last signal | Two missed signals and the person has stopped. |
| Presence idle | hidden, backgrounded, or 5 minutes without input | Long enough for reading; short enough to mean something. |
| Presence grace | 30 s before showing inactive, checked every 5 s | Reloads and reconnects don't flicker. |
| Dead sockets | inactive within about 95 s (60 s idle timeout + 30 s + 5 s) | Aldebaran's idle timeout. |
| People watched | 50 per socket | What's on screen: a conversation list or a member sheet. |
| Client message size | 4 KiB (was 1 KiB) | 50 IDs take about 2 KB. |
| Client messages | 60 a minute per socket, bursts of 20; dropped beyond; closed with `1008` past 120 | A typing person sends 20 a minute. |
| Ephemeral worker queue | 1,024 signals; dropped when full | Typing is never worth back-pressure. |
| Seen-by list | up to 249 people, one response | Members are at most 250. |
| Marking read | unchanged: `ChatRead`, 300 a minute; clients at most once a second per conversation | Arcturus. |
| Preferences | unchanged | — |

### Privacy

- **Turning things off:** read receipts (`shareReadReceipts`, reciprocal) and presence (`sharePresence`, not reciprocal), both in settings, both on by default. Typing can't be turned off: it shows only to the people in the conversation, only while you're typing to them.
- **Someone who left** gets no typing (membership is checked for every signal), no `conversation.read` or `receipt.changed` for that conversation (checked at delivery and replay), and stops counting in receipts at once (their marker goes with the membership). Presence isn't about a conversation, so leaving one doesn't change it.
- **History:** nobody counts for messages from before they joined; receipts and `conversation.read` only name messages the recipient can see; typing carries no content.
- **Deleted messages** (with Bellatrix): don't count as unread or as mentions, and the receipt moves to the newest message left.
- **Presence and typing are never stored** (memory only, gone on restart). No "last seen" exists anywhere. The stream keeps `conversation.read` and `receipt.changed` as `{conversationId}` references for 15 minutes.
- **Retention:** the only new stored data are the two switches and `chat_mentions` rows, which go with their messages and people.

### Performance (3,000 people)

- **Typing:** if one person in ten types at the busiest moment, 300 typists send about 100 signals a second (at most 150 at the server's cap). Each costs one query reading a conversation's memberships by primary key (at most 250 rows, well under a millisecond) and a handful of small frames: about 750 frames a second, around 110 KB/s in all. In a 250-person group with 10 people typing, each connected member gets at most 5 typing frames a second.
- **Presence:** about 20 changes per person per working day once the grace absorbs flicker: 60,000 a day, about 10 a second at peak, each to the sockets watching that person (tens at most). Watch sets take about 75,000 entries at the expected 1,500 sockets (about 5 MB), 500,000 at the 10,000-socket cap (about 35 MB).
- **Receipts in a 250-person group:** broadcasting every reader's marker to every member would be 249 readers × 249 recipients = **62,001 frames per message**, about 250 a second into each socket while everyone catches up, past the 256-message queue on a slow phone. Here each reader's mark-read writes one `receipt.changed` for the author only: at most 249 rows per message, delivered to the author's at most 5 sockets, merged per batch, so at most 1,245 frames and usually a handful. Delivery reads each (author, conversation) pair once per batch: the author's newest message from their membership row (`last_sent_seq`) and two counts over at most 250 membership rows.
- **Finding authors to tell** on mark-read: the conversation's memberships whose `last_sent_seq` lies between the old and new marker (at most 250 rows by primary key); no messages are read.
- **`conversation.read`:** one outbox row per marker move (clients mark at most once a second per conversation), to at most 5 sockets.
- **Delivery: one text per event, nothing rendered per reader.** Each stored event here is for one person, and each ephemeral message is one text for everyone who gets it, so there's no per-reader cost to record.
  - The state that `P` events read at delivery is read per (person, conversation) pair in the batch, in one grouped query per kind:
    - for `receipt.changed`, the author's `last_sent_seq` and the two counts;
    - for `conversation.read`, the marker, the unread count (up to 100) and the mention probe.
  - Their membership check uses the batch's one membership query.
- **The stream:** at a peak of about 200 of these rows a second, up to 180,000 rows within the 15-minute retention, pruned every minute.
- **The list:** each row adds the receipt (two counts over at most 250 memberships) and a mention probe (one index lookup on `chat_mentions (user_id, conversation_id, seq)`): a 20-row page reads at most about 5,000 membership rows, a few milliseconds.

### Data model: migration `0018_chat_presence.sql` (provisional; Martin renumbers at merge)

**0018 is a provisional number** (Martin, 2027-01-01 23:01 UTC). Develop's highest migration is 0014, Alpheratz takes the next one, and Martin renumbers at merge.

| Table | Columns |
|---|---|
| `users` (new columns) | `share_presence boolean not null default true`, `share_read_receipts boolean not null default true` |
| `conversation_members` (new column) | `last_sent_seq bigint not null default 0`: the member's newest message; backfilled from `chat_messages` in the migration |
| `chat_mentions` | PK (`message_id` → `chat_messages` on delete cascade, `user_id` → `users`), `conversation_id uuid not null`, `seq bigint not null` (copied from the message, never changed, so the list's check is one index probe) |

- **Indexes:** `chat_mentions (user_id, conversation_id, seq)` for the marker, and for deleting a person (sample data).
- **Writes and locks:**
  - Sending already updates the sender's membership under Arcturus's lock; it also sets `last_sent_seq = seq` and inserts the mention rows.
  - Marking read becomes one transaction: `update conversation_members set last_read_seq = greatest(last_read_seq, $3) … returning old.last_read_seq, new.last_read_seq` (Postgres 18's `RETURNING OLD`), which locks only the reader's membership row; then the authors to tell, then the outbox rows. No conversation lock, as today.
  - Preferences update the person's row, as `theme` does.
- **Realtime:** no schema change; new `Change` kinds (`ConversationRead`, `ReceiptChanged`) and merge keys (person and conversation). Ephemeral messages never touch the database.
- **No dependency on Bellatrix's `0017`:** either can ship first.

### Sample data

- Sample people never type or show as active (they can't connect).
- **Adding** writes mention rows for sample messages that mention someone, one unread message mentioning the **owner who adds it** in their group conversation (so the "@" shows on staging), and moves two sample colleagues' markers past the owner's newest message in one of the owner's one-to-ones and in the owner's group (so "Seen" and "Seen by 2" show). `last_sent_seq` is written with each message.
- **Removing** deletes sample people's mention rows (theirs go with their messages too). Nothing else changes.

### How the building blocks use it (Aston's lane: web `apps/web/src/ui/chat/`, native `packages/ui-native/src/Chat*`, `Initials`, `Avatar`)

- **Receipts:** `ChatMessage.status: 'seen'` keeps "Seen"; new `receiptText?: string` overrides it for groups ("Seen by 3", "Seen by everyone", from `receiptWords`), and `onShowSeenBy?(messageId)` makes the receipt a button that opens the seen-by list.
- **Typing:** `typingNames` exists. `ConversationListItem` gains `typingText?`, shown in place of the excerpt.
- **Presence:** web `Initials` and native `Avatar` gain `isActive?`: a small dot with a ring at the bottom right, in the Spectrum 2 positive colour, hidden from assistive technology (callers put "active now" in the label). `ConversationListItem` gains `isActive?` for one-to-one rows. Where there's room for words (the thread header, member lists), a positive `StatusLight` says "Active now" instead.
- **The mention marker:** `ConversationListItem` gains `isMentioned?`: an "@" `Badge` beside the unread count.
- **Seen-by list:** a `Popover` on web, a `Tray` on native, listing people with their avatar and name.

### Spectrum

Rule 11: an S2 component first, then S2 components composed, and only then something built on React Aria with the S2 style macro, each custom piece opening with a comment that names its S2 gap. Web is S2 1.9.0; native is `packages/ui-native`, which follows Spectrum 2's patterns with `packages/tokens`. If Martin's `docs/ui/spectrum-playbook.md` lands before the build, its component guidance wins where it differs.

| Piece | Web (S2 1.9.0) | Native (`ui-native`) |
|---|---|---|
| "Seen" (one-to-one) | The block's receipt line (S2 `Text` styles, 12 px Geist Mono) | The block's receipt line (`Text`, `meta`) |
| "Seen by 3" and the list | A quiet `ActionButton` (size S) in a `DialogTrigger` opening a `Popover` with a `ListView` of people (`Avatar`, or Beacon's `Initials` without a photo, and their name); `ProgressCircle` while loading; `InlineAlert` if it fails | The same words on a pressable receipt opening a `Tray` with a `ListGroup` of `ListItem`s (`Avatar` and name) |
| "Active now" in the thread header and member lists | `StatusLight` (`positive`, size S), `role="status"` in the header (one at a time changes there) | `StatusLight` (`positive`) |
| Presence on an avatar | **Composed:** `Avatar` or `Initials` with a small dot from the style macro (the positive colour, with a background-coloured ring), hidden from assistive technology | **Composed:** `Avatar` with the same dot |
| The mention marker | `Badge` (`accent`, size S) showing "@", hidden from assistive technology | `Badge` showing "@" |
| Typing | The block's typing line (exists) | The block's typing line (exists) |
| Typing in a list row | The row's description text in `ConversationListItem` | The same |
| Privacy settings | Two `Switch`es, each followed by its description as `Text`, linked with `aria-describedby` | Two `ListItem` rows with a `Switch` |

**Custom pieces and why S2 doesn't cover them:**
- **The presence dot on an avatar.** Considered: `StatusLight` (needs a visible label and sits beside content, not on an avatar; used where the label fits), `Badge` (a text pill), `NotificationBadge` (numbers only), `Avatar` and `AvatarGroup` (no status slot). So it's composed: `Avatar` or `Initials` plus a dot drawn with the style macro, never the only place the state is given.
- **The seen-by summary stays words.** Considered: `AvatarGroup` for the first few readers. `receipt.changed` carries counts, not people, so faces would mean sending names with every receipt, and `AvatarGroup` takes only `Avatar`s with a `src` (Beacon has no photos until Canopus, and `Initials` doesn't read `AvatarContext`). The list behind the button shows everyone, faces included. Revisit when Canopus's photos land.
- **The typing line** is already the blocks' (an S2 gap: no typing indicator in S2); nothing new.

**Words** follow Spectrum's writing guidelines (sentence case, short, plain, addressing the reader as "you", no "please"): "Seen", "Seen by 3", "Seen by everyone", "Sent", "Active now", "Ada Lovelace is typing…", "Show when I'm active", "Send read receipts", "When this is off, people can't see when you've read their messages, and you can't see when they've read yours.", and for seen-by errors "Only its author can see who has seen a message." and "Turn on read receipts to see who has seen your messages."

### Client changes

- **Atria (web):**
  - The composer sends `typing.start` (every 3 s while the text changes) and `typing.stop` (emptied, sent, closed).
  - `presence.set` follows `document.visibilityState` and input (5 minutes idle).
  - `presence.watch` covers the visible one-to-one rows, the open one-to-one's other person and the visible rows of an open member list, capped at 50 and sent at most every 500 ms.
  - A typing store keeps who is typing per conversation, each expiring after 6 s.
  - Receipts come from `Conversation.receipt` and `receipt.changed`; sending resets the receipt to the new message.
  - `conversation.read` updates the list row and fetches the counts (gathered, after up to 1 s).
  - The list shows "@", typing and presence; the thread header says "Active now" in a one-to-one.
  - Settings' Options tab gains a Privacy section: "Show when I'm active" and "Send read receipts", each with a line saying what it does ("When this is off, people can't see when you've read their messages, and you can't see when they've read yours.").
- **Avior (mobile):** the same through Alkaid's connection; presence follows `AppState` and input; the same Privacy switches in settings.
- **Accessibility (WCAG 2.2 AA):**
  - Presence is never colour alone: every row and header that shows the dot also says "active now" (a one-to-one row: "Ada Lovelace, active now, 2 unread, 5 minutes ago. Ada: see you at 3"; the header's visible "Active now").
  - Typing is shown, not announced (the blocks' rule: it would interrupt constantly); list rows say "typing" in their label while it shows.
  - "Seen by 3" is a button named "Seen by 3 people. Show who"; receipt changes aren't announced.
  - Rows say "mentioned you" in their label; the "@" glyph is hidden from assistive technology.
  - The switches are labelled, with their descriptions as help text. Touch targets are at least 44 pt and 48 dp.
  - No animated typing dots: the typing line is text.

### Working with Bellatrix

Both extend `chat`; whichever ships second wires these:
- Bellatrix's edits replace a message's mention rows; its deletions delete them, and move the author's `last_sent_seq` back to their newest undeleted message among the conversation's last 1,000 (or to none).
- Receipts, unread counts and the mention marker leave deleted messages out.
- A reply to your message counts as a mention of you: a mention row for the quoted message's author, if they're a member and the quoted message is in their history. Someone who left and was added back doesn't see their older messages, so a reply quoting one must not mark the conversation for them, or the "@" would tell them whose message it quotes.
- **Person-scope events about a conversation:** `conversation.read`, `receipt.changed` and Bellatrix's `message.own_reaction.changed` share `policy::receive_own_conversation_event` and the batch's membership query. Whichever plan ships first builds them.
- **No per-reader versions in either plan.** Bellatrix's `C` events carry nothing reader-specific, except a reply's quote, which has at most two versions and is costed in Bellatrix's plan. Betelgeuse adds nothing to `C` events.

---

## Slices (each releasable alone under rule 8)

**Slices keep the codename** (Martin, 2027-01-01 23:01 UTC); no new star names:
- Each part is its own branch, review and release.
- Its claims row and changelog say "Betelgeuse, part N of 6: …".
- Its branch is `feature/betelgeuse-<slice>`.
- The queue's "Released as" lists every version.

| Part | Branch | What ships | Alone because |
|---|---|---|---|
| **Betelgeuse, part 1 of 6: unread in step, receipts and mentions (server)**, dark | `feature/betelgeuse-receipts-server` | Migration 0018, `conversation.read`, `receipt.changed`, `Conversation.receipt` and `mentioned`, seen-by, the two preferences, policy, sample data, `contracts/`, `packages/api`, `@beacon/core` and `@beacon/realtime` types | Released apps skip unknown event types and ignore new fields. |
| **Betelgeuse, part 2 of 6: typing and presence (server)**, dark | `feature/betelgeuse-typing-presence-server` | The socket's client messages, the ephemeral worker, presence in the hub, `1008`, the 4 KiB limit, `@beacon/realtime`'s `send`, `setPresence`, `watchPresence` | Released apps send nothing, so nobody shows as active and nobody types. |
| **Betelgeuse, part 3 of 6: unread in step, receipts and mentions (web)** | `feature/betelgeuse-receipts-web` | Atria and the web blocks' receipts, seen-by dialog, "@", the receipts switch | Needs part 1 and Atria. |
| **Betelgeuse, part 4 of 6: unread in step, receipts and mentions (mobile)** | `feature/betelgeuse-receipts-mobile` | The same in Avior and the native blocks | Needs part 1 and Avior. |
| **Betelgeuse, part 5 of 6: typing and presence (web)** | `feature/betelgeuse-typing-presence-web` | Typing signals and line, presence dots and watching, the presence switch | Needs part 2, and part 1 for the switch (`sharePresence`): presence shouldn't show in an app before people can turn it off. |
| **Betelgeuse, part 6 of 6: typing and presence (mobile)** | `feature/betelgeuse-typing-presence-mobile` | The same in Avior | Needs part 2, and part 1 for the switch. |

If parts 1 and 2 are both out before the clients start, parts 3 and 5 (and 4 and 6) may ship as one release each. The parts are then renumbered out of 4, so the labels stay true.

**Part 2 as built** (Martin's agent, 2027-01-02; no migration, no REST change). Decided where the plan was silent, each also written in its section above:
- `sharePresence` stays in part 1 (this table's part 1 ships "the two preferences"); part 2 builds its effect behind `Realtime::set_presence_shared`, which part 1 calls. So parts 5 and 6 need part 1 for their switch (corrected above).
- Typing needs a message in groups too, not just one-to-ones.
- `typing.stop` goes out only while the typist shows as typing. After review: it no longer resets the 2-second throttle, and a per-person cap of one start a second across conversations stops floods by spreading.
- The typist and recipients must be live people (`policy::live_person`).
- Deactivation hides someone at once, through `close_user` and, after review, the session check.
- Ephemeral messages are one text each, spliced behind each socket's cursor, and take at most half a queue (the `presence` answer takes any free place). After review: a socket that misses a presence message gets a fresh `presence` snapshot at the next check with room.
- The rates' exact shape (bucket, windows, what counts), malformed watch lists, and where the worker runs (its own tasks, after review).
- Presence scope: the whole organisation (open question 2, decided).
- `@beacon/realtime`: `send` takes only typing (`TypingClientMessage`) and returns whether it was sent; `setPresence` and `watchPresence` send only changes, and after `ready` only what differs from a fresh socket (not in use, watching nobody), so `false` and `[]` aren't sent again; `watchPresence` leaves out non-UUIDs; after a `1008` the backoff keeps growing. Mobile's fake socket records what the app sends (`clientMessages`); web's fake (`apps/web/src/test/fakeWebSocket.ts`) has no client `send` yet: part 5 adds one when it wires typing.

## Tests

**Rust, over HTTP against Postgres (`tests/chat_presence.rs`):**
- **Receipts:** `receipt` counts per the rules (others only, active, history, sharing); a newcomer never counts for earlier messages; `null` without own messages or when the caller doesn't share; seen-by for the author only, sharing, in history; reciprocity both ways; deactivated members leave the counts.
- **The mention marker:** set by an unread mention of a member, cleared by reading past it, not set by mentions of non-members, the sender's own, or messages before the caller's history. With Bellatrix: set by a reply to your message, but not when the quoted message is from before your history (you left and were added back).
- **Preferences:** the two switches default to `true`, change with `PATCH`, and nobody else reads them.
- **Privacy:** seen-by `404`s for non-members whatever their organisation role.

**Realtime (`tests/chat_presence_realtime.rs`, over real sockets):**
- `conversation.read` reaches the reader's other sockets with the state at delivery, merges, and stops after leaving (and isn't replayed across a rejoin).
- One text per event: each `conversation.read` and `receipt.changed` prepares one `Prepared` for one person, and each typing or presence change sends the same text to every socket that gets it (a dispatcher-level test counts them).
- `receipt.changed` reaches the author only, when the reader shares, merged; not after the author turns receipts off or leaves.
- Typing reaches the other members' sockets and nobody else (an owner's included); never the typist's own devices; dropped in an empty one-to-one, a one-to-one with someone deactivated, and after leaving or removal; throttled to one per 2 s; never replayed.
- Presence: active after `presence.set`, inactive 30 to 35 s after the last socket goes idle or closes; `presence` answers a watch; `presence.changed` only to watchers; `sharePresence: false` reads as inactive and tells watchers at once; unknown, deactivated and sample IDs read inactive; more than 50 IDs are cut to 50.
- The socket: ephemeral messages repeat the cursor, and resuming from one replays exactly as before; a full queue drops them without closing; a 4 KiB message is accepted and a larger one closes with `1009`; 121 messages in a minute close with `1008`; unknown and malformed messages are ignored.

**Sample data:** the foreign-key test lists `chat_mentions`; adding shows the owner a mention and receipts; removal deletes sample mention rows.

**Policy:** unit tests for every rule above over every input.

**Spectrum (review checklist):** every piece in the Spectrum table uses the S2 component named there; each custom piece opens with a comment naming its S2 gap; the words match the list above. Screenshots at 390, 768 and 1280 px (`scripts/dev/screenshot.mjs`), light and dark, against `docs/ui/layout-rules.md`, for the list with presence, "@" and typing, the thread with "Seen by 3" and its popover, and the Privacy switches.

**TypeScript:** contract checks for the new types and events under `npm run typecheck`; Vitest for `receiptWords`, `CHAT_LIMITS`, `@beacon/realtime`'s `send`, remembered presence and watch sent again after `ready` (fake sockets); the blocks (receipt button, presence dot labels, "@", typing in rows); Atria and Avior's typing store and expiry, typing signals, presence from visibility and input, watch sets capped and debounced, receipts, `conversation.read` routing, and the switches.

## Changelog

Each part's entry opens with its label, as Martin asked.

**Part 1:**
> Betelgeuse, part 1 of 6: unread in step, receipts and mentions (server). Chat on the server keeps unread counts in step across your devices, tells you who has seen your messages, and marks conversations that mention you.
>
> ### Added
> - Unread chats in step across devices (not yet in the apps): reading a conversation on one device sends `conversation.read` to your others.
> - Read receipts on the server: each conversation says how many of the people who can see your newest message have read it, and you can list who; only you see this about your messages. Turn receipts off in your preferences and nobody sees when you've read theirs, and you don't see when they've read yours.
> - Conversations say when an unread message mentions you.
> - Two preferences, both on to begin with: sharing when you're active, and sending read receipts.

**Part 2:**
> Betelgeuse, part 2 of 6: typing and presence (server). Chat on the server can show who is typing and who is active right now.
>
> ### Added
> - Typing and presence over the realtime stream (not yet in the apps): the apps can say when someone is typing in a conversation, seen only by its other members, and watch whether colleagues are active in Beacon right now. Neither is ever stored, and Beacon keeps no "last seen".

**Parts 3 and 4 (web, then mobile):**
> Betelgeuse, part 3 of 6: unread in step, receipts and mentions (web). Chat on the web shows "Seen", marks conversations that mention you, and clears unread conversations on all your devices at once. *(Part 4 of 6, mobile: "in the mobile app".)*

**Parts 5 and 6:**
> Betelgeuse, part 5 of 6: typing and presence (web). See who is typing and who is active in chat on the web. *(Part 6 of 6, mobile: "in the mobile app".)*

## Open questions

**For the owner:**
1. **Defaults and reciprocity:** both switches on by default? Read receipts reciprocal (off means you don't see others' either, as in WhatsApp) and presence not (you still see others, as Teams' "Appear offline")? Some organisations expect receipts off by default.
2. **Presence for everyone in the organisation** (as Teams and the directory), or only for people who share a conversation with you? *Decided by Martin (2027-01-02): the whole organisation, as built; `sharePresence` is the way out. Narrowing it would be a follow-up if the owner asks.*
3. **Organisation-wide switches:** should owners be able to turn receipts or presence off for everyone (Fomalhaut's org settings)?
4. **Active or not, and never "last seen":** confirm there will be no "Away" state or "last seen" time.
5. **Presence outside chat** (profiles, the directory, search, mentions): wanted, and when?
6. **Receipts in every group, up to 250 people**, as planned (the author-only design keeps it cheap), or only in small ones, as Teams does (20 people)?

**For Martin:**
7. **The socket protocol:** client messages raised to 4 KiB, a `1008` close for floods, and ephemeral messages that repeat the cursor. Fine as changes to Aldebaran's contract?
8. **More than one replica:** typing and presence are per server. Should `LISTEN/NOTIFY` for them be scheduled with Aldebaran's wake-up follow-up, and is there a date for a second replica?
9. **The mention marker here** (as the Arcturus plan assigned it), without a backfill of older messages?

**Answered by Martin (2027-01-01 23:01 UTC), now in the plan:**
- Slices keep the codename ("Slices").
- No event has per-reader versions ("Realtime events", and "Performance").
- 0018 is a provisional migration number ("Data model").
