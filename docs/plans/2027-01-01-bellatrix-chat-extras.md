# Bellatrix: chat extras (attachments, reactions, replies, edit and delete, sharing a group chat's history)

> **For Claude:** Aston leads it end to end; Martin's agents build its server parts (1, 4 and 7) from this plan, and Aston the clients (Martin, 2027-01-02 06:35 UTC). Tracks start once **Arcturus** (`docs/plans/2027-01-01-arcturus-chat-server.md`) is on `develop`; the client slices also need **Atria** (web) and **Avior** (mobile) released. Test-first (superpowers:test-driven-development): Rust integration tests against the shared dev Postgres (`#[sqlx::test]`), Vitest on web and mobile. Builds and tests stay modest (`CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, Vitest `--maxWorkers=4`). **Betelgeuse** (typing, receipts, presence, unread across devices) extends the same module in parallel: "Working with Betelgeuse" below says who wires what.

**Goal:** chat messages grow the four things people expect from a chat app, and group chats can let newcomers read what came before, without bending Arcturus's rules (members only, history from when you joined unless it's shared with you, the organisation role never reads chats):
- **attachments**: images and files on a message, through the uploads pipeline posts use;
- **reactions**: the seven reactions posts and comments use, one per person per message;
- **replies**: a message can quote the one it answers;
- **editing and deleting** your own messages: editing for 24 hours, deleting at any time, and a deleted message is gone for everyone, its attachments with it;
- **sharing a group chat's history** with people added to it, when the admin adding them chooses to (the owner, 2027-01-02; "Sharing a group chat's history" below).

**Feature:** F23 in `docs/research/workplace-features.md` (the remaining half: attachments, reactions, replies, edit/delete), and the owner's decision of 2027-01-02 to share a group chat's history. Queue row 21 in the design doc, §10.

**Not in this release (and why):**
- **Typing, "Seen", presence, unread counts across devices, the mention marker:** Betelgeuse.
- **Link previews in chat** (posts have them): a second fetch path through the preview budget for a feature nobody asked for yet. Later, if wanted.
- **Threads** (a reply opening a sub-conversation): replies here are quotes, as in WhatsApp and Teams' group chats. Threads are what posts and comments are for.
- **Changing a message's attachments after sending**, or removing one of several: delete the message and send again. Editing changes the text only.
- **Forwarding a message, sharing a post into a chat (F62), voice messages (F48), chat search, push (Denebola).**
- **Reporting a chat message** is **Eltanin**'s (moderation, Martin's lane; see "Reporting" below). Bellatrix only reserves the "Report" item in the message menu, on web and mobile, which appears once Eltanin lands. No server hook is needed from Bellatrix.
- **Retention policies, legal hold and the compliance flow (F51, F66):** deleting here is immediate and final; F51 and F66 will decide whether anything is kept longer (open question).
- **Renaming a group chat, removing people and changing roles in the apps:** parts 8 and 9 add only **Add people**, where the history choice is made. The rest stays Atria's and Avior's follow-up, on the same API.
- **Lines in the thread about people joining and leaving** ("Ada added Ben"): Beacon's threads have none, so the history choice shows in People ("Sharing a group chat's history", rule 6; owner question 6).

---

## Contracts

### Attachments

- **Uploading is unchanged:** `POST /uploads` (Upload limit 30 a minute, `BEACON_UPLOAD_MAX_MB`, default 100, the same sniffing, image cleaning and variants), then the upload's ID goes on the message. Unattached uploads are still deleted after 24 hours.
- **Sending:** `SendMessageRequest.attachments: [{id, altText?}]`, up to **10** per message, in display order, each an unattached upload of the sender's (`media::attach::check_list` and `check_uploads`, as posts). `altText` is for images only, 0 to 1,000 code points on one line. With attachments the body may be empty (`''`); without, it keeps Arcturus's 1 to 4,000 characters.
- **They can't be changed later.** Editing changes the body only. To take an attachment back, delete the message.
- **Who reads one** (`GET /media/{id}/{variant}`): a member of the conversation whose history includes the message, while the message isn't deleted. Everyone else gets `404`, the uploader included once they've left. The rule is `policy::read_chat_attachment`, with its SQL twin in `media::serve::readable`.
- **Caching:** chat attachments are served `Cache-Control: private, no-cache` with their `ETag`, not `immutable` as post attachments are. Every display revalidates (a `304` costs one indexed query), so an attachment stops loading the moment its message is deleted or its reader leaves, even from the browser's cache. The mobile app keeps chat images in memory only (`expo-image` `cachePolicy: 'memory'`). A file someone deliberately downloads is theirs.
- **Deleting a message** removes its attachment rows, marks each item detached and due for purging (`media.purge_at = now()`), and the hourly clean-up deletes the files and rows within the hour. Nobody can read them from the moment the deletion commits. The same happens, by a trigger, whenever attachment rows go for any other reason: a conversation deleted when its last member leaves, or sample data removed.

### Reactions

- **The set posts and comments use**, in their order: `like`, `love`, `celebrate`, `thanks`, `insightful`, `funny`, `sad` (`REACTION_TYPES`, `REACTION_EMOJI`, the platform's emoji font). One reaction per person per message; setting another replaces it.
- `ConversationMessage.reactions` is a `ReactionSummary` (`{counts, total, viewerReaction}`, all seven in `counts`), with the caller's own reaction in REST answers. Live, everyone gets the same counts, and your own reaction reaches only your devices (see "Realtime events").
- **Who reacts:** members who could send to the conversation (so not in a one-to-one with a deactivated person), on a message in their history that isn't deleted.
- **Who reacted:** `GET …/messages/{messageId}/reactions`, newest first, `?type=` filters, as for posts: for members whose history includes the message.
- Deleting a message deletes its reactions. Reactions by people who leave stay (so do their messages), under their names.
- Nobody is notified of a reaction (chat notifies nobody; see Arcturus).

### Replies

- `SendMessageRequest.replyToId`: a message of the same conversation that the sender can see and that isn't deleted; otherwise `422` on `replyToId`. Replies are quotes: a reply to a reply quotes only the message it answers.
- `ConversationMessage.replyTo` is the quote as **the reader** may see it, read when the message is loaded (so it follows edits and deletions):
  - `visible`: its ID, author, plain-text excerpt (at most 140 characters from the first 2,000, the notification excerpt rules; `null` when it has no text) and how many attachments it has;
  - `deleted`: its ID and author, nothing of what it said;
  - `unavailable`: the quoted message is from before the reader joined. Nothing about it is given: no ID (UUIDv7 IDs carry their time), no author, no excerpt. The reply's own body is its author's words and shows as it is. This holds live too: delivery gives such readers the `unavailable` version of the reply (see "Realtime events").
  - `replyTo: null`: not a reply, or the quoted message no longer exists at all (removed with sample data).
- Quotes never render Markdown or HTML: the excerpt is plain text.

### Editing

- **Its author only, for 24 hours** after it was sent (`created_at`, the server's clock), while they can see it and could send to the conversation. A deleted message can't be edited.
- **The body only**, under the rules of sending: 1 to 4,000 characters, or 0 to 4,000 when the message has attachments. The same body again changes nothing (`200`, no event, `editedAt` unchanged).
- `editedAt` is set; clients show "Edited". **The old text isn't kept** (no revisions, unlike comments): nobody could read it, since no role reads chats, and keeping it would be keeping what its author took back (open question, for F66).
- An edit doesn't move the conversation in the list, doesn't count as unread and doesn't change the "last read" markers. Mentions added by an edit notify nobody, as mentions in chat never do.

### Deleting

- **Its author only, at any time**, while they can see it (so not after leaving, nor messages from before a return, unless the chat's history was shared with them when they were added back: "Sharing a group chat's history", rule 8). Deleting again is `204`, changing nothing.
- **Nobody else:** neither a group conversation's admins nor any organisation role (decided; see the open questions). Admins already remove people; abuse goes through reporting, in Eltanin (see "Reporting").
- **What happens, in one transaction:** the body becomes `''`, `deleted_at` is set, reactions and attachments go (as above), and `message.deleted` is sent. The message stays as a **tombstone**: its ID, author, time and place in the conversation, so the thread shows "This message was deleted" where it was, quotes of it say `deleted`, and everyone's numbering stays without gaps. Nothing of the content can be recovered from the conversation, by anyone. (Once Eltanin lands, a message a member reported before it was deleted also lives on as Eltanin's snapshot, for moderators only; see "Reporting".)
- **Counts:** deleted messages stop counting as unread at once (the count is counted, not subtracted, as Arcturus planned). The conversation's `lastActivityAt` doesn't change. If it was the last message, the list's preview shows it as deleted.
- **Built on Eltanin part 1** (Martin, 2027-01-02 00:28 UTC): Eltanin's migration (`0017_moderation.sql`, on develop) already adds `chat_messages.deleted_at`, `deleted_by` and `removed_by_moderator`; reads never serve a deleted body; and an idempotent resend of a deleted message answers `200` with the tombstone. Bellatrix reuses all of it and adds no deletion columns of its own: an author's deletion sets `deleted_at`, `deleted_by` (the author) and leaves `removed_by_moderator` false. The thread says "This message was deleted" for an author's deletion and "Removed by a moderator" for Eltanin's, both with no bubble text and both read out.
- **`Idempotency-Key`:** repeating a send whose message has since been deleted answers `200` with the tombstone, whatever was sent, so an outbox retrying it stops. Repeating one whose message was edited since answers `200` with the message as it is now, if the attachments (IDs, in order) and `replyToId` match; the body can't be compared, as the original isn't kept. Otherwise the Arcturus rules hold.

### Reporting (reserved for Eltanin)

Decided with Martin (2027-01-01 23:01 UTC). Reporting a chat message goes through **Eltanin** (moderation, Martin's lane):
- A member may report a message they can see.
- Moderators then see **only that message**, as a snapshot taken at report time with its author and the conversation's kind. They see none of the conversation's other messages or members.
- Every moderator view of it is audited.
- It's the member's own choice to disclose that one message, separate from the compliance flow (F66).

**What Bellatrix does:** it reserves a **"Report"** item in the message menu, on web and mobile, which appears once Eltanin lands. The blocks take an optional `onReport(messageId)`, and the item shows only when it's given. Atria and Avior pass nothing until Eltanin wires it, together with its rule for who may report which message (`canReport` in `messageActions`). Bellatrix adds **no server hook**, no endpoint and no field.

### API (`/api/v1`, tag `chat`)

| Method and path | Request | Response | Who |
|---|---|---|---|
| `POST /conversations/{id}/messages` | `SendMessageRequest {body, attachments?, replyToId?}`, `Idempotency-Key` | `201` (or `200`, repeated) `ConversationMessage` | Members who can send |
| `GET /conversations/{id}/messages` | unchanged | `200 ConversationMessagesPage`, messages with the new fields | Members |
| `PATCH /conversations/{id}/messages/{messageId}` | `EditMessageRequest {body}` | `200 ConversationMessage` | Its author, within 24 hours |
| `DELETE /conversations/{id}/messages/{messageId}` | — | `204` | Its author |
| `PUT /conversations/{id}/messages/{messageId}/reaction` | `SetReactionRequest {type}` | `200 ReactionSummary` | Members who can send |
| `DELETE /conversations/{id}/messages/{messageId}/reaction` | — | `200 ReactionSummary` | Members who can send |
| `GET /conversations/{id}/messages/{messageId}/reactions` | `?type=&cursor=&limit=` (20, at most 50) | `200 ReactorsPage` | Members whose history includes it |
| `GET /media/{id}/{variant}` | unchanged | chat attachments as above | Members whose history includes the message |

**Answers.**
- **`404 not_found`:** not a member (as Arcturus, for every endpoint); a `messageId` that isn't a UUID, isn't in this conversation, or is from before the caller's history began: such a message doesn't exist for them.
- **`403 forbidden`, with the reason:** someone else's message ("Only its author can edit a message." / "…delete…"); a deleted one ("This message was deleted."); past the window ("Messages can be edited for 24 hours after they're sent."); a one-to-one with a deactivated person (Arcturus's words) for editing and reacting. Deleting your own is never refused for that.
- **`422 validation_failed`:** `body` (empty without attachments, or the Markdown rules); `attachments` (more than 10), `attachments[n].id` (not an unattached upload of the caller's), `attachments[n].altText` (on a file, not one line, over 1,000); `replyToId` (not a visible, undeleted message of this conversation); `type`; `Idempotency-Key` (as Arcturus).
- **`429 rate_limited`.** **No new error codes**, so mobile's `KNOWN_CODES` is unchanged.

**Types** (`packages/core/src/chat.ts`; `chat.contract.ts` checks them against the generated contract):

```ts
export type QuoteState = 'visible' | 'deleted' | 'unavailable';
export interface ConversationMessageQuote {
  state: QuoteState;
  id: string | null;                  // null when 'unavailable'
  author: UserSummary | null;         // null when 'unavailable'
  excerpt: string | null;             // plain text, at most 140; only when 'visible' and it has text
  attachmentCount: number;            // 0 unless 'visible'
}
export interface ConversationMessage {
  id: string;
  conversationId: string;
  author: UserSummary;
  body: string;                       // Beacon Markdown; '' when deleted, or when it has only attachments
  attachments: Attachment[];          // display order; [] when deleted
  replyTo: ConversationMessageQuote | null;
  reactions: ReactionSummary;         // zeros when deleted; viewerReaction is the caller's in REST answers, always null in events
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}
export interface ConversationMessagePreview {
  id: string; author: UserSummary; excerpt: string | null; createdAt: string;
  attachmentCount: number;            // new
  deleted: boolean;                   // new: the list says "Message deleted"
}
export interface SendMessageRequest { body: string; attachments?: AttachmentInput[]; replyToId?: string }
export interface EditMessageRequest { body: string }
// CHAT_LIMITS gains: attachmentsPerMessage: 10, editWindowHours: 24, quoteExcerptMaxLength: 140
export function messageActions(message: ConversationMessage, conversation: Conversation, me: string, now: number):
  {canReply: boolean; canReact: boolean; canEdit: boolean; canDelete: boolean};
```

- **No per-viewer flags on a message** (`viewer.canEdit` and so on): they'd make every live message differ per recipient. `messageActions` derives them from the message, `conversation.viewer.canSend`, the caller and the clock, the same way on web and mobile, and the server decides.
- In REST answers, `replyTo` and `reactions.viewerReaction` are the caller's own. Events don't carry per-reader fields: `viewerReaction` is always `null` in them, and the reactor's own reaction reaches their own devices in a person-scope event. The one exception is a reply's quote in `message.created`, which has at most two versions (see "Realtime events").

### Realtime events

**Store once, filter at delivery** (Martin, 2027-01-01 23:01 UTC). Each event is stored once, and delivery only decides who gets it:
- A conversation-scope (`C`) event carries nothing that depends on who reads it.
- The reader-specific part, your own reaction, goes in a person-scope (`P`) event to your own devices.
- One part can still differ by reader: a reply's quote. It has at most two versions, computed from data already loaded for the batch (below).

| `type` | To | `data` | When |
|---|---|---|---|
| `message.created` | C | `{conversationId, message}` (now with the new fields; `viewerReaction: null`) | Unchanged, but the message is read as it is at delivery, so one deleted before delivery isn't sent. A reply's quote has up to two versions (below). |
| `message.updated` | C | `{conversationId, messageId, body, excerpt, editedAt}` | Its body was edited. It carries only what an edit changes: the body as it is at delivery, its plain-text excerpt (the rules for quotes and the list's preview) and `editedAt`. Several edits in one batch send the last. Dropped if the message is deleted by then. Clients update the message if they have it loaded, any quotes of it, and the list's preview. |
| `message.deleted` | C | `{conversationId, messageId, deletedAt, removedByModerator}` | Its author deleted it, a moderator removed it (Eltanin), or it went with sample data. The same for every reader, so prepared once. Always sent (deletions always go). Clients turn the message into a tombstone, quotes of it into `deleted`, and the list's preview into `excerpt: null`. **Proposed to Martin (2027-01-02):** Eltanin part 1 currently sends a moderator's removal as `message.updated` `{conversationId, message}`; sending it as this event instead keeps `message.updated` the edit-only, reader-independent event above (a whole message stops being the same for every reader once reactions and quotes arrive). Pending his answer. |
| `message.reactions.changed` | C | `{conversationId, messageId, counts, total}` | A reaction was set, changed or removed. `counts` has all seven types and nobody's own reaction, exactly as posts' `reactions.changed`. Read at delivery and merged per message within a batch. Dropped if the message is deleted by then. Clients keep their own `viewerReaction`. |
| `message.own_reaction.changed` | P | `{conversationId, messageId, reaction}` | The person set, changed or removed (`reaction: null`) their reaction on one device. Their other devices show it, as `announcement.acknowledged` does for announcements. Read at delivery and merged per person and message. Dropped if the message is deleted by then. |

- **Who gets `C` events** (Arcturus): whoever is a member when the event is delivered or replayed, **whose history includes the message**, and who joined before the event happened.
- **The `P` event is about a conversation.** It uses Betelgeuse's rule for `conversation.read` and `receipt.changed` (`policy::receive_own_conversation_event`), plus `see_message`:
  - it reaches the reactor only while they're a member whose history includes the message;
  - it reaches them only if it happened since they joined, whether live or replayed.

  The dispatcher adds these events' conversations to the batch's one membership query, as it does for `C` events. Whichever of Bellatrix and Betelgeuse ships first builds this rule.
- **Why not send the whole message on a reaction:** a reaction storm in a 250-person group would send a message of up to ~20 KB to 249 people per reaction. The counts are about 300 bytes.
- **Why `message.updated` doesn't carry the whole message:** the message has a quote and reactions, which would make it differ by reader. Only the body, its excerpt and `editedAt` change, and they're the same for everyone.
- **Stored as references only:**
  - `{messageId}` for created, updated and reactions;
  - `{conversationId, messageId}` under the reactor's person scope for their own reaction;
  - `{messageId, seq}` for deleted, since a message removed with sample data has no row left to check history against.

  `seq` stays on the server: it's in the stream's table and never in what's sent.
- **One text per event, except a reply's quote (at most two).** `message.updated`, `message.deleted`, `message.reactions.changed` and `message.own_reaction.changed` carry nothing that differs by recipient, so each is prepared once per batch. So is `message.created`, with one exception: a reply whose quoted message is outside some recipients' history, because they were added between the two messages.
  - Those recipients get `replyTo: {state: 'unavailable', id: null, author: null, excerpt: null, attachmentCount: 0}`. Everyone else gets the quote, which is the same for all of them (`visible`, or `deleted`).
  - Delivery then prepares two texts: two `Prepared`s at the same stream position with disjoint audiences, which the hub routes as it does today. Every socket still gets exactly one frame, and a replay (one recipient) gets one text.
  - **From data already loaded, with no per-reader queries:** the quoted message's `seq`, `deleted_at`, author, excerpt and attachment count come with the message in the batch's one message query (a join on `reply_to_id`). Each recipient's `history_from` is already loaded, to filter the message itself with `see_message`. The choice is `policy::quote_state`. Two versions is well under Martin's cap of 16; the cost is in "Performance".
  - **Alternatives weighed:**
    - *A reply carrying only `replyTo: {id}`, resolved by clients.* The quoted message's ID is itself from outside a newcomer's history: a UUIDv7 carries its time to the millisecond, and the same ID links every reply to that message. Also, a client without the quoted message loaded would fetch it. In a 250-person group that's up to 249 requests per reply, the doubling that Arcturus's `message.created` avoids.
    - *Allowing quotes only of messages every member can see.* This gives one text always, but "Reply" would disappear from older messages whenever someone has joined since, which nobody would understand.
    - *The quote as an event of its own, filtered by the quoted message's history.* One text each, but clients would hold replies as "quote pending", with no way to tell pending from unavailable.
- **Merge keys:**
  - `message.updated` and `message.reactions.changed` merge per message;
  - `message.own_reaction.changed` merges per person and message;
  - in each case the last in a batch carries the state at delivery. `message.created` and `message.deleted` never merge.
- **Sample data removal** now also sends `message.deleted` for sample people's messages in conversations that stay, so real people's open threads drop them.

### Policy (`policy.rs`)

Pure functions; the organisation role is never an input. Each takes the caller's membership (`None`: not a member) and the facts about the message: `MessageFacts {sees, is_author, deleted, age}`, where `sees` is `see_message(history_from, seq)`. Exhaustive unit tests over kind × role × authorship × deleted × age (either side of 24 hours) × whether the other person is active.

- `read_message(member, sees) -> Decision`: `NotFound` unless both. Every rule below starts with it.
- `edit_message(kind, member, others_active, facts) -> Decision`: the author (`Forbidden` otherwise), not deleted, `age < EDIT_WINDOW` (24 hours), and `send_message` holds.
- `delete_message(member, facts) -> Decision`: the author. Already deleted is `Ok` (nothing changes).
- `react_to_message(kind, member, others_active, facts) -> Decision`: `send_message` holds and it isn't deleted.
- `reply_to(facts) -> Result<(), &str>`: it's visible and not deleted (the reason is for `replyToId`).
- `read_chat_attachment(member, sees, deleted) -> bool`, with `sql_can_read_chat_attachment!` for `media::serve`.
- `quote_state(reader_history_from, quoted_seq, deleted) -> QuoteState`: `unavailable` unless `see_message`; then `deleted` or `visible`. It's used both for pages and at delivery, where it picks each recipient's version of a reply.
- `message.own_reaction.changed` is delivered under Betelgeuse's `receive_own_conversation_event(member, joined_at, occurred_at) -> bool`, plus `see_message(history_from, seq)`. Whichever plan ships first adds that rule.

**Admins:** none. A group conversation's admins get nothing over messages (the research's group-chat admin renames and manages people); organisation owners and admins get nothing in chat at all.

**Auditing: none (decided, as Arcturus).** Editing, deleting and reacting are authors' own actions, and there is no admin action. An audit entry would tell owners and admins that a conversation exists and who is in it.

### Limits and rate limits (every number)

| Limit | Value | Why |
|---|---|---|
| Attachments per message | 10 | As posts. |
| Upload size, types, processing | As posts: `BEACON_UPLOAD_MAX_MB` (default 100), images cleaned, everything else a download | One pipeline. |
| Body with attachments | 0 to 4,000 characters | A photo needs no caption. |
| Image description | 0 to 1,000 code points, one line | As posts. |
| Edit window | 24 hours from sending | Long enough to fix a typo or a wrong time the same day; short enough that yesterday's agreed decision can't be quietly rewritten. Say it again in a new message after that. |
| Deleting your own message | Any time | It's your text. The tombstone marks where it was. |
| Quote excerpt | At most 140 characters, from the first 2,000 | The notification excerpt rules Arcturus's previews use. |
| Editing and deleting messages | `Edit`, shared with editing posts and managing conversations: 30 a minute | People fix messages one at a time. |
| Reactions | `React`, shared with post reactions and votes: 120 a minute | As posts. |
| Uploads | `Upload`: 30 a minute, 10 in progress | As posts. |
| Reactor pages | 20 by default, at most 50 | As every list. |
| Deleted attachments' files | Unreadable at once; purged within 1 hour | The hourly clean-up. |

### Privacy

- **Turning things off:** nothing to turn off here (receipts and presence are Betelgeuse's).
- **Someone who left** sees nothing of the conversation (`404` everywhere, as Arcturus), including their own uploads in it. Their messages, attachments and reactions stay for the others, under their name, and they can no longer edit or delete them: they can't see them. Someone added back sees only what's said from then on, and can't touch their old messages either, unless the chat's history is shared with them; then they can, as their author ("Sharing a group chat's history", rule 8). (Letting a leaver take their messages with them is an open question.)
- **Someone added later** never sees earlier messages, their reactions or attachments, unless the admin adding them shared the chat's history (part 7). Then they see them as far back as that admin can, and everything in this plan applies to those messages as for any member. Without it, a reply quoting an earlier message shows them `unavailable`, with nothing about it, not even its ID, in pages and in live events alike (delivery gives them the `unavailable` version).
- **Deleted messages and their attachments:** erased in the same transaction (body, reactions), attachments unreadable at once and their files purged within the hour. The tombstone keeps only the author, the time and the position. A deleted message's content is never delivered after the deletion commits: `message.created` and `message.updated` read the message at delivery and are dropped once it's deleted, live or replayed.
- **Edits** keep no earlier text, on the server or in the stream (which holds only `{messageId}`).
- **Nothing from a conversation reaches non-members, even on replay:**
  - every new `C` event follows Arcturus's rules plus the history check;
  - the own-reaction `P` event gets the same membership, history and joining checks;
  - attachments and reactor lists check membership and history on each request;
  - quotes check the reader's history.
- **Reporting** (once Eltanin lands): a member who reports a message deliberately shows that one message to moderators. Eltanin keeps it as a snapshot from report time, with its author and the conversation's kind and nothing else of the conversation, and audits every moderator view. Eltanin's plan covers how long the snapshot is kept. Until then, no chat content reaches anyone outside the conversation.
- **Retention:** messages, reactions and attachments are kept until deleted by their authors, until the conversation is deleted (its last member leaves), or by F51's policies when they come. Tombstones live as long as their conversation (about 100 bytes each).

### Performance (3,000 people)

- **Pages:** each page of up to 50 messages costs four queries instead of one: messages; their attachments (`chat_message_attachments` by `message_id = any`); reaction counts and the caller's own (one grouped query on the primary key); the quoted messages with the caller's history. All index lookups on at most 50 IDs.
- **The list:** the preview gains `deleted_at` and an attachment count (a primary-key probe) per row. Unread counts gain `deleted_at is null` on rows they already read.
- **Reactions in a 250-person group:** everyone reacting to one message within a minute is 498 outbox rows: 249 `message.reactions.changed` and 249 `message.own_reaction.changed`.
  - Unmerged, the counts would be 249 × 249 = 62,001 frames of about 300 bytes: about 19 MB over the minute, or 300 KB/s. Merging within each delivery batch cuts this as load rises, since busier minutes make bigger batches. Each socket gets at most one `message.reactions.changed` per message per batch, about 4 a second at worst, far from the 256-message queue limit.
  - The own-reaction events add one frame of about 200 bytes to each reactor's own sockets (at most 5): at most 1,245 frames, about 250 KB, over the minute.
  - The dispatcher reads the batch's own reactions in one query, by the `chat_reactions` primary key.
- **Delivery: one text per event, with one exception (the per-reader cost, for the security review).** Every Bellatrix event is prepared once per batch for all its recipients, except a reply whose quoted message is outside some recipients' history. That reply gets **at most two texts**: with the quote, and with `replyTo` as `unavailable`.
  - **Extra queries: none.** The quoted message comes with the message in the batch's one message query. Recipients' `history_from` is already loaded to filter the message itself. The split is `policy::quote_state` per recipient, in memory.
  - **Extra work:** one more JSON serialisation of a message of at most ~16 KB, and one more `Prepared` whose audience is disjoint from the first, per such reply per batch. Each socket still gets exactly one frame, so bandwidth doesn't grow. A replay has one recipient, so it gets one text.
  - **Worst case:** every message in a batch is a reply that splits its audience, which doubles that batch's serialisation. Usually nothing splits: only replies to messages older than the newest member's arrival do.
  - This replaces the plan's earlier up to 16 texts per event (quote × own reaction).
- **Locks:** reactions lock the reactor's membership and the message `for share`, and no conversation row, so they don't queue behind sends or each other; removing the reactor or deleting the message waits for them, then clears them. Sends, edits and deletes take Arcturus's lock (the conversation's row and the caller's membership `for update`), then the message (`for update`, edits and deletes), then uploads in ID order (`for update`, as posts lock them), then people through foreign keys.
- **Storage:** reactions are about 60 bytes a row with their index; if one message in ten gets two reactions, about 11 million rows a year (about 0.7 GB). Tombstones and attachment rows are small. **Files are the real cost:** if 2% of 55 million messages a year carry an image of about 1 MB across its three variants, that's about 1.1 million files and **1.1 TB a year** on the NAS. That's the strongest case yet for F51's retention policies, and the owner should decide a budget (open question).

### Data model: migration `00NN_chat_extras.sql` (provisional; Martin renumbers at merge)

**The number is provisional** (Martin, 2027-01-01 23:01 UTC and 2027-01-02 06:35 UTC). Develop has up to 0022, and 0023 to 0025 are taken by Eltanin part 3, Hadar's security baseline and Canopus's photos. Part 1's attachments (`chat_message_attachments`, `media.purge_at` and the trigger) shipped as `0027_chat_attachments.sql`. Part 4 (the `chat_messages` columns and `chat_reactions`) takes the next free number at merge, and part 7's migration (history sharing) the one after it, or the one before if part 7 merges first.

| Table | Columns |
|---|---|
| `chat_messages` (new columns) | `edited_at timestamptz`, `reply_to_id uuid` → `chat_messages (id)` `on delete set null` (only sample data removal hard-deletes a message; real replies then lose their quote); check: `reply_to_id <> id`. **Not here:** `deleted_at`, `deleted_by` and `removed_by_moderator`, with the rule that a deleted body is `''`, come from Eltanin part 1's migration (`0017_moderation.sql`, on develop) |
| `chat_message_attachments` | PK (`message_id` → `chat_messages` on delete cascade, `media_id` → `media`), `media_id` unique, `position smallint` (0 to 9), `alt_text text not null default ''` (at most 1,000) |
| `chat_reactions` | PK (`message_id` → `chat_messages` on delete cascade, `user_id` → `users`), `reaction text` (the seven), `created_at` |
| `media` (new column) | `purge_at timestamptz`: the clean-up deletes the item and its files once this has passed |

- **Indexes:** `chat_messages (reply_to_id) where reply_to_id is not null` (for `set null`); `chat_reactions (user_id)` (deleting a person: sample data); `media (purge_at) where purge_at is not null`. The primary keys cover loading reactions and attachments by message.
- **The trigger:** `after delete on chat_message_attachments`, per statement with a transition table, sets `detached_at = now(), purge_at = now()` on the media those rows held. It catches every way the rows go (deleting a message, a conversation's cascade, sample data removal), so no file can outlive its message unseen. `cleanup.rs` gains `delete from media where purge_at <= now() returning storage_key` and deletes the files, as it does for detached post attachments after 30 days.
- **The same conversation:** `reply_to_id` is checked in code (`conversation_id = $2 and seq > history_from`, tested); a composite foreign key would need a second unique index on every message (about 2 GB a year) for a check one query already makes.
- **`media::attach::check_uploads`** also refuses an upload on a chat message (`attached_at` already says so); one query loads a page's attachments for chat as `of_posts` does for posts.
- **Realtime:** no schema change. There are new `Change` kinds, one of them under a person's scope (the own reaction), and their merge keys.
- **No dependency on Betelgeuse's migration, nor on part 7's:** any of them can ship first.

### Sample data

- **Adding** also writes reactions from sample colleagues on about one sample message in five (and on some of the owner's messages in their chats), a reply in about one conversation in five, one edited message and one deleted message (a tombstone) in the owner's group conversation, so Atria and Avior have every state to show on staging. **No attachments:** sample data makes no files, as sample posts have none.
- **Removing** also deletes sample people's reactions anywhere, sends `message.deleted` for sample people's messages in conversations that stay, and lets the trigger purge real people's attachments in conversations that go (one-to-ones with a sample person). Real replies to removed messages keep their text and lose their quote. `SampleDataCounts` is unchanged (reactions and attachments go with their messages and people, uncounted, as post reactions do).

### How the building blocks use it (Aston's lane: web `apps/web/src/ui/chat/`, native `packages/ui-native/src/Chat*`)

The blocks stay API-free: plain props, as today.
- **`ChatMessage` gains** `editedAt?`, `isDeleted?`, `quote?: {targetId?, authorName?, text?, state}`, `reactions?: {type, emoji, label, count, isMine}[]` and `attachments?` (images: thumb URL, size, alt text, placeholder; files: name, size, download URL).
- **The thread gains** `actionsFor(message)` (from `messageActions`), `onReply`, `onReact(messageId, type | null)`, `onEdit`, `onDelete`, `onOpenQuote(targetId)`, `onShowReactions(messageId)` and `onReport?(messageId)` (reserved for Eltanin: the "Report" item shows only when it's given), and renders:
  - **reaction chips** under the bubble: toggle buttons ("👍 3"), the reader's own highlighted, a long press or "More" showing who reacted;
  - **a reply quote** at the top of the bubble (author and excerpt; "Message deleted"; "Earlier message" for `unavailable`), which scrolls to the original if it's loaded, or loads up to 5 older pages (250 messages) to find it;
  - **edited and deleted states:** "Edited" after the time; "This message was deleted" (yours: "You deleted this message") in place of the body, with no actions;
  - **attachments:** images in a grid (thumbs; `large` in a viewer with the description; `full` to download), files as rows with name and size that download.
- **The composer gains** a reply bar ("Replying to Ada Lovelace", the excerpt, Cancel), edit mode ("Editing message", the text prefilled, Save and Cancel; Escape cancels on web; Up arrow in an empty composer edits your newest editable message on web), and an attachment tray (pick or drop files, upload progress, remove, image descriptions), which lets Send go with an empty body once an upload is done.
- **Message actions:**
  - **Web:** an `ActionMenu` per message ("More actions", shown on hover and focus, always reachable) with Reply, React (the seven, as a submenu), Edit, Delete and Copy text. Delete asks first in an `AlertDialog` ("Delete message?").
  - **Native:** a long press opens an `ActionSheet` with the same items, and each message offers them as accessibility actions.
  - **Report:** once Eltanin lands, both add "Report" last, in a section of its own, for the messages Eltanin's `canReport` allows. It isn't there before then.

### Spectrum

Rule 11: an S2 component first, then S2 components composed, and only then something built on React Aria with the S2 style macro, each custom piece opening with a comment that names its S2 gap. Web is S2 1.9.0; native is `packages/ui-native`, which follows Spectrum 2's patterns with `packages/tokens`. Where posts already solved the same problem (reactions, uploads, images), chat reuses their components. If Martin's `docs/ui/spectrum-playbook.md` lands before the build, its component guidance wins where it differs.

| Piece | Web (S2 1.9.0) | Native (`ui-native`) |
|---|---|---|
| Message actions | `ActionMenu` (quiet), with a `SubmenuTrigger` for React; opened also by Shift+F10 and the context-menu key through its `isOpen`. "Report" (once Eltanin lands) goes in a `MenuSection` of its own at the end | `ActionSheet` on long press; the same items as accessibility actions, "Report" last once Eltanin lands |
| Reaction chips | A `ToggleButtonGroup` (`selectionMode="single"`, size S) of `ToggleButton`s ("👍 3"): one reaction per person is single selection, and choosing another replaces yours. Posts' `ReactionControls` already use `ToggleButton` | **New in the kit:** a `ToggleButton` following S2's (label, selected state, the 44 pt / 48 dp target); the kit has only an icon `ActionButton` today |
| Adding a reaction | An "Add reaction" quiet `ActionButton` in a `DialogTrigger` opening a `Popover` with posts' `ReactionPicker` (the seven as `ActionButton`s with `Tooltip`s) | A `Tray` with the seven as `ToggleButton`s |
| Who reacted | A `Popover` with a `ListView` of people (`Avatar` or Beacon's `Initials`, name, their reaction), filtered by a `SegmentedControl` of the types used | A `Tray` with a `ListGroup` of `ListItem`s, filtered by the kit's `SegmentedControl` |
| Deleting | `AlertDialog` (`variant="destructive"`): "Delete message?", "Everyone in this conversation will see that a message was deleted.", "Delete", "Cancel" | The platform's alert with a destructive "Delete" (the kit has no dialog; Avior already uses alerts) |
| Leaving an unsaved edit | `AlertDialog`: "Discard changes?", as posts' `LeaveGuard` | The platform's alert |
| Leaving with files attached (part 2) | Posts' `LeaveGuard` (an `AlertDialog`, `destructive`, "Leave" and "Stay", Stay focused): going to another page or conversation, or signing out, while the composer has files asks "Leave without sending?" ("Sign out without sending?"); leaving deletes the uploads, staying keeps everything. Only a change of path asks, so a `#` link such as "Skip to content" doesn't. A conversation that goes without asking (the session ended, say) still deletes its finished uploads, without waiting | Part 3 decides |
| Composer reply and edit bars | `Text` for "Replying to Ada Lovelace" and the excerpt, a `CloseButton` ("Cancel reply"); edit mode's `ButtonGroup` with "Save" (`accent`) and "Cancel" (`secondary`) | `Text`, an icon `ActionButton` ("Cancel reply"); `Button`s "Save" and "Cancel" |
| Attaching | Posts' `AttachButton`: a `FileTrigger` with a quiet `ActionButton`, with posts' words ("Attach images or files"; one vocabulary across posts and chat, as it's the same button); posts' drop handling (`useFileDrop`) around the thread and composer for dragging files in, which ignores files dropped on what opens from inside (the image viewer, a description dialog) | An icon `ActionButton` ("Attach") opening an `ActionSheet`: "Photo library", "Take photo", "Choose file" (the system pickers) |
| The attachment tray | Posts' `AttachmentTray`: a `ProgressCircle` per upload, remove buttons, a `TextArea` for each image's description, `InlineAlert` for failures | A row of thumbnails with a `ProgressCircle` each, remove buttons, descriptions in a `Tray` with a `TextField`, `InlineAlert` for failures |
| Images in a message | `Image` (its loading and error states, the ThumbHash placeholder behind it) in an `ImageCoordinator`, so a grid appears at once; posts' `ImageGrid` layout and `Lightbox` to view | `expo-image` with the ThumbHash placeholder, memory cache only, as posts show images |
| Files in a message | Posts' `FileList` (`LinkButton` to download, name and size in `Text`) | `ListItem`s that download |
| "Edited", "This message was deleted" | `Text` in the meta style (12 px Geist Mono); the deleted line in the subdued neutral colour | `Text` (`meta`; subdued tone) |
| Errors on send, edit, react | `Toast` (the app's toast queue) with the server's reason, as the thread's other failures | The platform's alert, as Avior's send failures |
| Adding people to a group chat (parts 8, 9) | An "Add people…" `MenuItem` (S2 `UserAdd` icon) in the header's `ActionMenu`, for admins, opening a `Dialog` (size M, through `DialogContainer`) with the shared `PeoplePicker`, then a `RadioGroup` ("Chat history", its help in `description`) of two `Radio`s with `description`s, an `InlineAlert` (negative, `autoFocus`) for failures and a `ButtonGroup` ("Cancel" `secondary`, "Add 3 people" `accent`, `isPending`); a positive `Toast` once added. As a group's Add people (`groups/AddMembersDialog.tsx`) | "Add people" in the header's `ActionSheet`, pushing a screen: `SearchField`, `ListItem`s and `Tag`s as New chat and a group's Add people, the kit's `RadioGroup` with option descriptions, `InlineAlert` for failures, the header's "Add" (`HeaderButton`); the app's toast once added |
| Who added each person, and the choice (parts 8, 9) | The People dialog's `ListViewItem` description (`Text slot="description"`), after the role and job | The People screen's `ListItem` description, after the job |
| The thread's first line for someone added with only new messages (parts 8, 9) | `Text` in the meta style (12 px Geist Mono), subdued, centred above the oldest message | `Text` (`meta`; subdued tone); with no messages, the `EmptyState`'s description |

**Custom pieces and why S2 doesn't cover them:**
- **The thread itself** stays the blocks' custom list on React Aria's `GridList` with the style macro. Considered: `ListView`, which is a grid list with row actions, but its rows are full-width and selection-styled, while a chat needs bubbles on both sides, day separators, grouped headers, rows of any height and scrolling anchored at the bottom. Bellatrix adds the one-tab-stop keyboard model there.
- **The reply quote in a bubble.** Considered: `Card` (elevated and heavy inside a bubble), `InlineAlert` (announces itself as an alert, wrong meaning), `Disclosure` (hides content, wrong purpose), `Link` (only text). Built on React Aria's `Button` with the style macro: a vertical rule, the author in bold and the excerpt, pressable to go to the original.
- **Reaction chips as `ToggleButtonGroup`, not faces.** Considered: `AvatarGroup` on each chip for who reacted. The message carries counts, not people, and sending reactors with every message costs more than it shows; `AvatarGroup` also takes only `Avatar`s with a `src` (no photos before Canopus). Who reacted is one press away.
- **Posts' drop handling, not `DropZone`** (as built in part 2): S2 1.9.0's `DropZone` always draws its dashed border and 24px padding, which its `styles` can't remove, so it would frame the whole conversation for good; React Aria's `DropZone` adds a tab stop for what the attach button and pasting already do. Chat uses posts' `useFileDrop` (a dashed focus-ring outline only while files are over it). Moving both onto `DropZone` waits for one that can be drawn without its frame.
- **Native:** the new `ToggleButton` is a kit component following S2's, not a chat-only piece. The quote is composed from `Pressable` and `Text` for the same reasons as on the web.
- **Adding people and its history choice: nothing custom** (S2 `Dialog`, Beacon's documented `PeoplePicker`, S2 `RadioGroup`). Considered for the choice: a `Switch` ("Share the chat's history"), but a switch is for a setting that takes effect at once; a single `Checkbox`, but it hides that "Only new messages" is an answer too. Two radios name both answers and show the default (the playbook's `RadioGroup` for 2 to 5 options).

**Words** follow Spectrum's writing guidelines (sentence case, short, plain, verbs on buttons, no "please"): "More actions", "Reply", "React", "Add reaction", "Edit", "Delete", "Copy text", "Report" (once Eltanin lands; Eltanin owns the words after it), "Replying to Ada Lovelace", "Cancel reply", "Skip to message box" (web, until the thread is one tab stop), "Editing message", "Save", "Cancel", "Edited", "This message was deleted", "You deleted this message", "Earlier message" (a quote from before you joined), "Message deleted" (a quote of a deleted message, and the list preview), "Attach images or files" (posts' words for the same button, so posts and chat share one vocabulary), "Delete message?", "Everyone in this conversation will see that a message was deleted.", "Discard changes?", "Leave without sending?", "Sign out without sending?", "Your message and its files haven’t been sent. If you leave now, they’ll be discarded." ("If you sign out now, …"), "Leave", "Stay", "Discard" (beside "Try again" on a message that wasn't sent; posts' word for an unsent post) and "Message discarded." (announced), "report.pdf couldn’t be attached." (before the server's reason when it refuses a file), and the server's reasons as written in Answers. For sharing history (parts 8, 9): "Add people…" (web menu; "Add people" on mobile, which pushes a screen), "Add people to Launch crew", "Find people", "People to add", "Chat history", "Only new messages", "They can read messages sent from now on.", "Share the chat's history", "They can also read earlier messages, as far back as you can.", "Everyone in this conversation can see which you chose.", "Add", "Add 3 people", "Added 3 people to Launch crew", "Added 3 people to Launch crew. They can read the chat's history.", "… 1 was already in it." and "Everyone you chose was already in Launch crew." (people someone else added meanwhile), "Everyone matching ‘Ada’ is already in Launch crew." and "Everyone is already in Launch crew." (mobile's matches, once every page has answered), "Added by Ada Lovelace", "Added by you", "Chat history shared", "New messages only", "You can read messages sent since you joined".

### Client changes

- **Atria (web):**
  - The `lib/` chat API gains edit, delete, reactions, reactors, and attachments on send (uploads through the posts' upload code).
  - The thread store applies:
    - `message.updated`: the body, `editedAt`, the excerpt in quotes of it and in the list's preview;
    - `message.deleted`: also updating quotes of it;
    - `message.reactions.changed`: the counts, keeping its own `viewerReaction`;
    - `message.own_reaction.changed`: its own `viewerReaction`.

    Events never carry anyone's own reaction, so the store keeps its own whenever it takes counts or a message from an event.
  - After a `message.deleted` for a conversation not on screen, it fetches the conversation and the unread counts again (gathered, after up to 5 s).
  - The outbox keeps attachments and `replyToId` with the pending message and sends them with its key. A message that wasn't sent can be discarded ("Discard", no question: nobody else has seen it), which deletes its uploads; one the server refused over a file would only be refused again, and the toast names that file.
- **Avior (mobile):** the same in `lib/chat/`; attachments picked with the system picker and uploaded with `expo-file-system` (bearer header); images shown from memory only.
- **Accessibility (WCAG 2.2 AA):**
  - Keyboard: every action works without a pointer. The thread's messages form one list with one tab stop and arrow keys between messages (the React Aria `GridList` pattern), and a message's menu opens from its button, Shift+F10 or the context-menu key. Focus returns to the message after a menu, and moves to the next message when the focused one is deleted.
    - **Gap in part 5 (web), a follow-up:** the web thread isn't one tab stop yet; each message's menu button and chips are tab stops of their own. Until the thread becomes a React Aria `GridList`, a "Skip to message box" link starts it (shown while it has focus, as the app's "Skip to content" is) and takes focus to the composer's field. Nothing is needed the other way: Shift+Tab from the field reaches the latest messages first.
  - Screen readers: a message's label says everything in order: "Ada Lovelace, 14:05, edited, replying to Ben Carter, 'see you at 3': sounds good. 2 attachments. Reactions: Like 3, including you". Chips are toggle buttons ("Like, 3 people, including you", pressed state). Images use their descriptions, or without one their place among the message's images ("Image 2 of 2"), as posts' grids and viewer name them on the web and in the app: one vocabulary across posts and chat (and a file name, "IMG_2041.jpg", rarely says more). Own actions are announced through the shared announcer ("Message deleted", "Reaction removed"); others' edits, deletions and reactions aren't (noise).
  - Native: each message exposes Reply, React, Edit, Delete and Copy (and Report, once Eltanin lands) as VoiceOver and TalkBack custom actions; touch targets at least 44 pt and 48 dp, chips included.
  - Deleted and edited states are words, not just styling.

### Working with Betelgeuse

Both extend `chat`; whichever ships second wires these:
- Betelgeuse's mention rows (`chat_mentions`) are replaced on an edit and deleted with a message.
- Betelgeuse's receipts use the newest own message that isn't deleted; its unread counts and mention marker ignore deleted messages.
- A reply to your message counts as mentioning you (Betelgeuse's marker), once both are in. It counts only if the quoted message is in your history: after you leave and are added back, a reply to your older message must not mark the conversation for you, or the "@" would tell you whose message it quotes.
- **Person-scope events about a conversation:** Betelgeuse's `conversation.read` and `receipt.changed` and Bellatrix's `message.own_reaction.changed` share one delivery rule, `policy::receive_own_conversation_event`, and one way of loading memberships for them. Whichever plan ships first builds it.
- **Receipts and shared history:** Betelgeuse's receipt audience counts the members who had joined when a message was sent (`joined_seq < seq`) rather than those whose history includes it (`history_from < seq`), in `in_receipt_audience` and `sql_in_receipt_audience!`. Someone given the chat's history then isn't counted as having seen what was sent before they came ("Sharing a group chat's history", rule 12). Whichever of part 7 and Betelgeuse ships second wires it.

### Sharing a group chat's history (parts 7, 8 and 9)

**The owner's decision** (relayed by Martin, 2027-01-02 08:12 UTC): sharing a group chat's history with people added to it, which Arcturus left for later, is wanted now, and comes with Bellatrix. Martin proposed the rules. This section refines them where the code showed more to decide, and says why. It stands alone: parts 7 to 9 need nothing from parts 1 to 6.

**What people see.**
- **An admin adding people** (only a group's admins add people, as Arcturus has it) chooses **Add people…** in the conversation's More actions (web) or header menu (mobile). They pick people as in New chat, then answer one question under them, **Chat history**:
  - **Only new messages**, chosen to start with: "They can read messages sent from now on."
  - **Share the chat's history**: "They can also read earlier messages, as far back as you can."

  The help under it says "Everyone in this conversation can see which you chose." Then **Add 3 people**.
- **The people added** find the conversation at the top of their list, as today. With the history shared, its thread opens at the newest message with the earlier ones above it to scroll back through, deleted ones still shown as deleted, and nothing unread. With only new messages it opens as today, and the top of the thread says "You can read messages sent since you joined".
- **Everyone in it** sees, in **People**, who added each person and what they chose: "Added by Ada Lovelace · Chat history shared" or "Added by Ada Lovelace · New messages only". People who were there from the start show neither. It updates live, as the list of people does today.
- **Nobody is notified**, as nobody is of anything in chat (Arcturus), and nothing goes in the audit log (rule 16).

**The rules, refined, and why.**
1. **Who chooses: whoever adds, which means a group's admins. Sharing needs no extra permission.** Admins already decide who joins, and so who reads everything said from then on. Deciding about what was said before is the same trust, in the same hands. A separate right to share, or asking every member first, would be a vote nobody can run in a chat of 250. The safeguard is that everyone can see the choice (rule 6).
2. **"Only new messages" is the default**, in the apps and in the API. A request without `shareHistory` shares nothing, so no client, older app or script shares by leaving it out. Arcturus's reason stands: people wrote to the people who were there, and sharing is something someone does on purpose.
3. **One choice per addition, not per person.** Everyone added in one go gets the same. The question is about the conversation's past, not about each newcomer, so the dialog asks it once, and the rare mixed case is two additions. A choice per person would put a control on every chosen person's tag, for something few would use.
4. **What's shared is the adder's own history, never more.** Sharing sets the newcomer's `history_from` to the adder's, not to 0.
   - For anyone who was there from the start, that's the whole conversation: "the start", 0.
   - For an admin who was added later with only new messages, it's from when they joined: nobody shares what they can't read themselves.

   This also settles the two odd cases:
   - **A group that "began mid-way":** Beacon never turns a one-to-one into a group (adding people to a one-to-one is refused; New chat makes a new group), so a group's history always begins with its first message. The only mid-way starts are members' own, which this rule covers.
   - **Messages nobody in it can see** (everyone there at the start has left, and the rest joined later): they stay unseen, since nobody left can share them, and go when the conversation does (its last member leaving).
5. **Removed messages stay tombstones.** A newcomer sees "This message was deleted" or "Removed by a moderator" where the message was, as everyone does, and nothing of what it said. Reactions, quotes, attachments and reactor lists of shared messages follow `history_from` (part 1's and part 4's rules), so a newcomer sees them as any member does. Nothing is added for sharing.
6. **The members can see which was chosen, in People.** Beacon's threads have no lines about people joining or leaving (system lines), so Martin's fallback applies: every `ConversationMember` carries its `history` (there from the start, added with the chat's history, or added with only new messages) and `addedBy`.
   - **Who chose is shown with what they chose** because the decision is one admin's, about words other people wrote: the people whose messages a newcomer can now read can see who decided that.
   - **Lines in the thread** are owner question 6, not this part: added for additions alone, a thread would say who joined and never who left.
7. **The choice can't be changed afterwards.** Taking shared history back can't unread what has been read, or clear it from their devices, so a switch would promise what it can't do. Sharing later with someone added with only new messages is a new decision about the past, made as every such decision is: an admin removes them and adds them again, choosing to share, and People shows it. One choice, made once, that everyone can see, is easier to trust than a setting that can flip back and forth.
8. **Someone added again after leaving or being removed gets the same choice.** Leaving deletes the membership (Arcturus), so adding them again is a new addition, with its own adder and choice.
   - **With the history shared,** they read what was said while they were away, and their own earlier messages again. They then have an author's rights over those messages (deleting them, and editing within 24 hours of sending): part 4's "while they can see it" (Deleting) includes them.
   - **With only new messages,** nothing changes from Arcturus.
9. **Shared history arrives read.** The newcomer's "last read" marker (`last_read_seq`) starts at the conversation's last message when they're added, whatever their `history_from`, as it does today. So their `unreadCount` starts at 0 and the Chat badge doesn't move. `lastReadMessageId` is the last message before they joined, so "New messages" appears after it once someone writes.
10. **Nothing from before is sent to them live.** They load earlier messages in pages, as anyone scrolling back does.
    - The stream already drops a conversation's events from before someone joined (`occurred_at >= joined_at`).
    - `message.created` now also needs the message to be newer than their joining (`seq > joined_seq`, below). So even a message committed in the instant between the addition starting and taking the conversation's lock can't reach them live.
    - What happens to shared messages after they've joined (a deletion, and with part 4 an edit or reactions) does reach them, since they may have those messages loaded.
11. **The list puts the conversation at the top for them.** `lastActivityAt` becomes the later of the last message they can see and when they joined (`greatest` instead of `coalesce`, in the select, the order and the cursor). Otherwise a conversation shared with someone would sort by its last message, perhaps days ago, and land out of sight in their list just as they're added. Nothing changes for anyone else: their last visible message is never older than their joining.
12. **Read receipts count the people a message was sent to** (Betelgeuse). A newcomer's marker starts past the shared messages, so counting them would say "Seen by everyone" under messages they never opened. Receipts therefore count members who had joined when the message was sent (`joined_seq < seq`, not `history_from < seq`). For people there from the start, and people added with only new messages, it's the same count as before. Whichever of part 7 and Betelgeuse ships second wires it ("Working with Betelgeuse").
13. **Notifications: none.** Chat notifies nobody (Arcturus). Push, when it comes (Denebola), follows `message.created` delivery, which never carries shared history, so nobody is pushed old messages.
14. **Search:** Beacon has no chat search yet. When it comes, its filter is Arcturus's `sql_sees_message!` ("Search, later"), so a newcomer's search covers the history shared with them and nothing before it. Nothing to build now.
15. **Moderation (Eltanin):** a newcomer may report a shared message, as any member who can read it (`policy::report_message` already follows `see_message`), and Eltanin's snapshot is taken at report time. A moderator's removal of a shared message reaches them as `message.deleted`. Eltanin needs no change.
16. **Audit: none**, as for everything members do in chat (Arcturus). A group chat's admins aren't organisation admins, and an audit entry would tell owners and admins that the conversation exists and who is in it, which these rules keep from them. The members see the choice in People instead.
17. **One-to-ones and new groups: nothing to choose.** Nobody is added to a one-to-one, and everyone in a new group is there from the start.

**API** (`/api/v1`, tag `chat`).

| Method and path | Request | Response | Who |
|---|---|---|---|
| `POST /conversations/{id}/members` | `AddConversationMembersRequest {userIds, shareHistory?}` | `200 ConversationMembers` (everyone, each with `history` and `addedBy`) | Group admins, as today |
| `GET /conversations/{id}/members` | unchanged | `ConversationMember` gains `history` and `addedBy` | Members |
| `GET /conversations`, `GET /conversations/{id}`, and every other answer with a `Conversation` | unchanged | `members` as above; `viewer.history`; `lastActivityAt` as in rule 11 | Members |

- **`shareHistory`:** `true` or `false`; left out, `false` (only new messages). It applies to everyone the request adds. People already in it are skipped, as today, and their history and `addedBy` don't change.
- **Answers:** as Arcturus's. `403` for members who aren't admins and for one-to-ones, whatever `shareHistory` says; `422 validation_failed` on `shareHistory` for anything but a boolean (`null` included), from the usual body checks. **No new error codes.**
- **Nothing changes the choice:** there's no endpoint for it, and `ChangeConversationRoleRequest` stays `{role}` (unknown fields are refused with `422`).

**Types** (`packages/core/src/chat.ts`; `chat.contract.ts` checks them against the generated contract):

```ts
/** What someone in a conversation can read. */
export type ChatHistory =
  | 'from_start'      // there since it began: a one-to-one's two people, a group's first members
  | 'shared'          // added later, with the chat's history (as far back as whoever added them could read)
  | 'since_joining';  // added later, with the messages sent from then on
export const CHAT_HISTORIES: readonly ChatHistory[] = ['from_start', 'shared', 'since_joining'];

export interface ConversationMember {
  user: UserSummary;
  role: ChatRole;
  joinedAt: string;
  active: boolean;
  history: ChatHistory;           // new
  addedBy: UserSummary | null;    // new: who added them; null for 'from_start', for people added before part 7,
                                  //   and once that person's account is deleted (sample data)
}
export interface ConversationViewer {
  canSend: boolean; canRename: boolean; canManageMembers: boolean; canLeave: boolean;
  history: ChatHistory;           // new: the caller's own, for the thread's first line
}
export interface AddConversationMembersRequest {
  userIds: string[];
  shareHistory?: boolean;         // new: left out is false, only new messages
}

// Part 8 (Aston), used by web and mobile alike:
export function memberHistoryLine(member: ConversationMember, me: string): string | null;
//   'from_start': null. Otherwise "Added by Ada Lovelace · Chat history shared" or "… · New messages only";
//   "Added by you · …" when `me` added them; without "Added by …" when `addedBy` is null.
export function threadStartNote(conversation: Pick<Conversation, 'viewer'>): string | null;
//   'since_joining': "You can read messages sent since you joined". Otherwise null.
```

- **Rust** (`chat/mod.rs`, `chat/members.rs`): `ChatHistory` (`snake_case`, as `ChatRole`); `ConversationMember.history` and `added_by: Option<UserSummary>` (`schema(required = true)`, nullable); `ConversationViewer.history`; `AddConversationMembersRequest.share_history: bool` with `#[serde(default)]`, under the existing `deny_unknown_fields`.
- **Released apps** ignore the new fields: mobile's parsers read only the fields they know. Part 9's parser reads `history` leniently (a word it doesn't know reads as `from_start`, so a later value never drops a person) and `addedBy` as a nullable `UserSummary`.

**Policy** (`policy.rs`: pure functions, unit-tested, the organisation role never an input):
- `newcomer_history(share: bool, adder_history_from: i64, last_seq: i64) -> (i64, ChatHistory)`: `(adder_history_from, Shared)` when sharing, otherwise `(last_seq, SinceJoining)`. `joined_seq` and the marker are `last_seq` either way.
- `deliver_new_message(history_from: i64, joined_seq: i64, seq: i64) -> bool`: `see_message(history_from, seq) && seq > joined_seq`, for `message.created` at delivery and on replay. Every other conversation event keeps `see_message` and `occurred_at >= joined_at`.
- With Betelgeuse: `in_receipt_audience` reads `joined_seq < seq` (rule 12), and so does its SQL twin.
- `manage_conversation_members` is unchanged: sharing needs nothing more than adding (rule 1).

**Realtime:** no new events and no new fields. Newcomers get `conversation.membership.changed` and the members `conversation.updated`, as today, and clients refetch the conversation and its people (web already refetches People on `conversation.updated`; mobile's People screen starts to in part 9). The batch's one membership query also reads `joined_seq`.

**Data model: migration `00NN_chat_history.sql`** (provisional; Martin renumbers at merge, as "Data model" above says):

| Table | Columns |
|---|---|
| `conversation_members` (new columns) | `history text not null default 'from_start'` (`from_start`, `shared`, `since_joining`); `joined_seq bigint not null default 0`: the conversation's `last_seq` when they joined, which never changes; `added_by uuid` → `users (id)` `on delete set null` |

- **Backfill,** in the migration:
  - `joined_seq = history_from` for every row: before sharing, the two were always the same.
  - `history = 'since_joining'` for group members who joined after the conversation was made (`joined_at > created_at`), and `from_start` for everyone else. A group's first members share its creation's transaction time, as do a one-to-one's two people and all sample data, so the test is exact.
  - `added_by` stays null for them: nobody knows who added them, so People shows the choice alone.
- **Checks:** `history_from <= joined_seq`; `joined_seq <= last_read_seq` (the marker starts there and never moves back); `history = 'shared' or history_from = joined_seq` (only sharing reaches back); `history <> 'from_start' or joined_seq = 0`.
- **Index:** `conversation_members (added_by) where added_by is not null`, for deleting a person (sample data), as `conversations_direct_high_idx` is.
- **Writes:**
  - `members::add` inserts `history_from` and `history` from `newcomer_history`, `joined_seq` and `last_read_seq` as `last_seq`, and `added_by` as the caller, under the conversation's row lock it already holds.
  - `create` and `start_direct` write the defaults (`from_start`, 0, null). Sample data writes only first members, so the defaults.
- **No dependency** on part 1's or part 4's migration, nor on Betelgeuse's: any of them can go first.

**Performance (3,000 people):**
- **Adding** is the same statement with three more columns, and the adder's `history_from` comes from the membership `lock` already reads. Adding 249 people with the history shared writes 249 rows and 250 events, exactly as today: **sharing copies nothing and sends nothing**, since newcomers page through the same rows everyone does.
- **Reading shared history** is the index range scan on `(conversation_id, seq)` that every page is, 20 to 50 messages at a time, as far back as the newcomer scrolls.
- **People** gains a primary-key join to `users` for `addedBy`, on at most 250 rows; the list's member previews the same, on at most 5 per conversation. `viewer.history` is on the membership row the list already reads.
- **Delivery** reads `joined_seq` in the batch's one membership query: no extra query.

**Privacy:**
- A newcomer reads what was said before they joined only when the admin adding them chooses it, never by default, and never further back than that admin can read. Everyone in the conversation can see who chose what.
- Nothing reaches anyone outside the conversation: membership is Arcturus's rule. Leaving or being removed takes everything away at once, shared history included (`404` everywhere; part 1's attachments revalidate on every display).
- Message numbers stay on the server: `history` is a word, and `joined_seq` is never sent.
- `addedBy` tells members who added whom, as group chats everywhere show.

**Web (part 8),** in `apps/web/src/chat/`:
- `chatApi.addMembers(id, {userIds, shareHistory})`.
- **Add people…** in `ConversationHeader`'s More actions, after People, for `viewer.canManageMembers`. It opens `AddPeopleDialog` (new, beside `NewChatDialog`):
  - the title "Add people to Launch crew" (`conversationTitle`);
  - the shared `PeoplePicker` ("Find people", "People to add"), leaving out everyone already in it (`conversationMembersQuery`), with room for `CHAT_LIMITS.maxMembers - memberCount` people (its help says so once it's full);
  - the **Chat history** `RadioGroup`, shown only when the admin has something to share (`lastMessage` isn't `null`); otherwise the request goes without `shareHistory`;
  - Cancel and Add ("Add" for one person, "Add 3 people" for more).
- **Once added:** the members and the conversation are refetched, the dialog closes, and a toast says "Added 3 people to Launch crew" (with the history shared, "… They can read the chat's history."). **On failure:** an `InlineAlert` above the picker with the reason, and the dialog stays open, as a group's Add people.
- **People:** each row's description ends with `memberHistoryLine`.
- **The thread's first line:** `ChatThread` gains `startNote?: string`, shown above the oldest message once there are no older ones (no `onLoadOlder`). The page passes `threadStartNote(conversation)`.

**Mobile (part 9),** in `apps/mobile/src/app/chat/` and `lib/chat/`:
- `addConversationMembers(api, id, userIds, shareHistory)` in `lib/chat/chatApi.ts`, and the lenient parsing above.
- **Add people** in the conversation's header sheet, after People, for `viewer.canManageMembers`. It pushes `chat/[id]/add-people` (new; titled "Add people" in `_layout.tsx`):
  - the directory search and chosen people's tags, as New chat and a group's Add people have them, leaving out people already in it;
  - the **Chat history** `RadioGroup` under the chosen people, above the results, so it's in view before **Add**, with the same rule for when it shows;
  - the header's **Add** ("Add 3 people" to screen readers).

  Once added, it goes back to the conversation and shows the same toast. Failures show an `InlineAlert` at the top.
- **People** (`chat/[id]/people.tsx`): `memberHistoryLine` under each person's job. The screen refetches on `conversation.updated` for its conversation (today it loads on opening and on pull to refresh).
- **The thread's first line:** native `ChatThread` gains the same `startNote`. With no messages, the empty state for `since_joining` reads "No messages yet" / "You can read messages sent since you joined. Write one below."

**Accessibility (WCAG 2.2 AA):**
- **The choice is a real radio group.** Its label ("Chat history") and each option's description are read, the default is announced as selected, arrow keys move between the options (web), and its help says everyone can see the choice.
- **Web:** focus starts in the picker's search field, as in a group's Add people, and returns to More actions when the dialog closes. The toast is announced.
- **Mobile:** the kit's `RadioGroup` reads the label before the options on iOS and names the group on Android, with 44 pt and 48 dp targets. The Add button's accessible name carries the count.
- **People's line** is part of each row's description, so it's read with the person's name. It's words, never an icon or colour alone.
- **The thread's first line** is text above the message list, not one of its rows, so the one-tab-stop list gets no row that isn't a message. Screen readers reach it before the first message.

**Who builds what.**
- **Part 7, server (Martin's agents):**
  - the migration;
  - `ChatHistory`, the new fields and `shareHistory`;
  - `members::add`, and the members and conversation queries (`history`, `addedBy`, `viewer.history`, `greatest` for `lastActivityAt`);
  - the dispatcher's `joined_seq` and `deliver_new_message`, and `policy.rs`;
  - OpenAPI, `contracts/`, `packages/api`, and `@beacon/core`'s types with their contract checks;
  - the Rust tests ("Tests"), and `CHANGELOG.md`;
  - Betelgeuse's receipt audience too, if Betelgeuse is in by then.
- **Parts 8 and 9, web and mobile (Aston):** `memberHistoryLine` and `threadStartNote` in `@beacon/core`; Add people with the choice; People's line; the thread's first line (`startNote` on both `ChatThread` blocks); the clients' tests and screenshots.

---

## Slices (each releasable alone under rule 8)

**Slices keep the codename** (Martin, 2027-01-01 23:01 UTC); no new star names:
- Each part is its own branch, review and release.
- Its claims row and changelog say "Bellatrix, part N of 9: …".
- Its branch is `feature/bellatrix-<slice>`.
- The queue's "Released as" lists every version (for example `0.0.30–0.0.34`).

| Part | Branch | What ships | Alone because |
|---|---|---|---|
| **Bellatrix, part 1 of 9: chat attachments (server)**, dark | `feature/bellatrix-attachments-server` | The attachments migration (`0027_chat_attachments.sql`: `chat_message_attachments`, `media.purge_at` and its trigger), `SendMessageRequest.attachments`, attachments on messages and previews, media serving and clean-up, sample data, `contracts/`, `packages/api`, `@beacon/core` and `@beacon/realtime` types, `CHANGELOG.md` | Released apps ignore the new fields. No released UI can attach, so nothing changes for anyone. Known gap until parts 2 and 3: a message sent with only attachments through the API alone shows as an empty bubble in Atria and Avior. |
| **Bellatrix, part 2 of 9: attachments (web)** | `feature/bellatrix-attachments-web` | The composer's tray, the image grid and viewer, file rows | Needs part 1 and Atria. First after part 1: the owner asked for images in chats (2027-01-02 08:27 UTC). |
| **Bellatrix, part 3 of 9: attachments (mobile)** | `feature/bellatrix-attachments-mobile` | The same on mobile, memory-only image cache | Needs part 1 and Avior; independent of part 2. |
| **Bellatrix, part 4 of 9: reactions, replies, edit and delete (server)**, dark | `feature/bellatrix-message-actions-server` | Its migration (`edited_at`, `reply_to_id`, `chat_reactions`; the next free number at merge), the endpoints, the events, policy, sample data, `contracts/`, `packages/api`, `@beacon/core` and `@beacon/realtime` types, `CHANGELOG.md` | Released apps ignore the new fields and event types (unknown types are skipped by `@beacon/realtime`). No released UI can edit, delete or react, so nothing changes for anyone. Known gap until parts 5 and 6: a message deleted through the API alone shows as an empty bubble in Atria and Avior. Needs part 1 (deleting a message takes its attachments). |
| **Bellatrix, part 5 of 9: reactions, replies, edit and delete (web)** | `feature/bellatrix-message-actions-web` | Web blocks (chips, quote, edited and deleted states, actions menu with the reserved Report slot, composer reply and edit modes) and Atria's wiring. Attachments already show (part 2) | Needs part 4 and Atria; independent of parts 2 and 3. |
| **Bellatrix, part 6 of 9: reactions, replies, edit and delete (mobile)** | `feature/bellatrix-message-actions-mobile` | Native blocks and Avior's wiring, the same scope | Needs part 4 and Avior; independent of part 5. |
| **Bellatrix, part 7 of 9: sharing a group chat's history (server)**, dark | `feature/bellatrix-history-server` | The `conversation_members` migration, `shareHistory`, `history`, `addedBy` and `viewer.history`, `lastActivityAt` as the later of the last message and joining, the delivery rule, policy, `contracts/`, `packages/api`, `@beacon/core` types, `CHANGELOG.md` | Released apps ignore the new fields, and none of them can add people to a group chat, so nobody can share until part 8. `lastActivityAt` reads as today for everyone who hasn't been given a history. Doesn't need part 1 or part 4. |
| **Bellatrix, part 8 of 9: adding people to a group chat (web)** | `feature/bellatrix-add-people-web` | Add people with the history choice, People's line, the thread's first line (`startNote` on the web `ChatThread`) | Needs part 7. |
| **Bellatrix, part 9 of 9: adding people to a group chat (mobile)** | `feature/bellatrix-add-people-mobile` | The same on mobile, and People refetching on `conversation.updated` | Needs part 7; independent of part 8. |

**The order** (Aston, 2027-01-02 08:45 UTC): parts are numbered in the order they're expected to ship. Part 1 (the server, being built by Martin's agent from this plan's earlier text) keeps its number. The owner asked for images in chats, so attachments come next (parts 2 and 3), then the message actions (4 to 6), then history sharing (7 to 9), which the owner also wants now and which is the smallest complete feature: its clients need only part 7. Part 7 and parts 1 and 4 don't depend on each other, so Martin's agents can build them side by side, and a part that's reviewed early ships early, under its own number. (An earlier draft on this branch numbered history sharing 2 to 4; this order replaces it.) **Nine parts, not eight** (Aston and Martin, 2027-01-02): the server was split in two. The attachments server shipped alone as part 1, since the owner asked for images in chats first, and the rest of the server (reactions, replies, edit and delete) became part 4, on its own branch ahead of its clients, so the old parts 4 to 8 are now 5 to 9.

## Tests

**Rust, over HTTP against Postgres (`tests/chat_extras.rs`):**
- **Attachments:** up to 10, in order, with descriptions (images only); an upload of someone else's, one already on a post or message, or a detached one refused; an empty body with attachments accepted, without refused. `GET /media` serves them to members whose history includes the message (`no-cache`, `ETag`, `304`), and `404` to non-members (owners and admins included), newcomers, leavers (the uploader too) and after deletion. The trigger marks attachments for purging on message deletion, conversation deletion and sample removal; the clean-up deletes files and rows.
- **Reactions:** set, replace, remove, the summary's counts and `viewerReaction`; reactor pages, `?type=`; refused in a one-to-one with someone deactivated, on deleted messages and on messages outside history (`404`); the rate limit.
- **Replies:** `replyToId` checks (another conversation, outside history, deleted, not a UUID); `replyTo` states per reader: `visible`, `deleted` after deletion, `unavailable` with no ID for someone who joined after the quoted message; an edit of the quoted message shows in the quote.
- **Editing:** author only; 24 hours (with the clock moved); not deleted; the body rules; the same body changes nothing; `editedAt`; no revision stored.
- **Deleting:** author only, any time; tombstone fields; reactions and attachments gone; repeat is `204`; unread counts drop; preview shows `deleted`; `lastActivityAt` unchanged; `Idempotency-Key` replays of deleted and edited messages.
- **Privacy:** every new endpoint `404`s for non-members whatever their organisation role, and for message IDs of other conversations or before the caller's history.

**Realtime (`tests/chat_extras_realtime.rs`, over a real socket):**
- **Who gets them:** `message.updated`, `message.deleted` and `message.reactions.changed` reach members whose history includes the message and nobody else (an owner's sockets included), live and replayed.
- **Deleted before delivery:** `message.created` and `message.updated` for such a message aren't sent.
- **The same text for everyone:** `message.updated` carries only the body, excerpt and `editedAt`. `message.reactions.changed` carries no one's own reaction, and `viewerReaction` is `null` in every `message.created`. A dispatcher-level test checks that each of these events prepares one `Prepared`.
- **The own reaction:** `message.own_reaction.changed` reaches the reactor's other sockets and no one else's. It merges per person and message, and isn't sent after the reactor leaves, nor replayed across a rejoin.
- **A reply's two versions:** a reply delivers `unavailable` (no ID, no author) to a newcomer and the quote to the others in the same batch, as exactly two `Prepared`s at one position. A reply whose quoted message everyone can see prepares one. A replay to the newcomer carries `unavailable`.
- **Merging and sample data:** reaction changes merge within a batch; sample removal sends `message.deleted`.

**Sample data:** the foreign-key test lists the new keys; removal deletes sample reactions, sends the events, purges attachments in conversations that go, and leaves real replies without their quote.

**Policy:** unit tests for every rule above over every input.

**Sharing history (part 7), over HTTP against Postgres (`tests/chat_history.rs`):**
- **The default:** adding without `shareHistory`, or with `false`, is Arcturus's addition: the newcomer sees nothing from before (pages, `before` and `upTo` naming earlier messages refused as today), with `history: since_joining` and `addedBy` the admin.
- **Sharing:** with `true`, the newcomer's pages reach the first message, and deleted and moderator-removed messages come as tombstones. `unreadCount` is 0 and `chat` is unchanged; `lastReadMessageId` is the last message before they joined; the next message from someone else makes it 1. The conversation is first in their list (`lastActivityAt` when they joined) while its `lastMessage` is the last shared one.
- **As far back as the adder:** an admin added with only new messages shares from their own joining, and earlier messages stay out of the newcomer's reach (pages, cursors, `upTo`).
- **Per addition:** everyone in one request gets the same; people already in it keep their `history` and `addedBy`.
- **Again after leaving:** added back with sharing, they read what was said while they were away and can delete their own earlier message; added back without it, neither (their earlier messages aren't in their pages, and deleting one is `404`).
- **Who:** members who aren't admins `403`, one-to-ones `403`, non-members `404` whatever their organisation role; `shareHistory` as `null`, a string or a number `422`; `history` on a role change `422`.
- **Shapes:** `history` and `addedBy` in the add answer, `GET …/members` and a conversation's `members`; `from_start` with `addedBy: null` for a group's first members and a one-to-one's two people; `viewer.history` the caller's own.
- **Storage:** the migration's backfill, run again over rows written the old way (`history` and `joined_seq` reset to their defaults), gives `since_joining` to later additions and `from_start` to the rest; each check refuses a row that breaks it; deleting a person sets `added_by` to null (the sample data foreign-key test lists the new key).
- **Moderation:** a newcomer given the history can report a shared message; one given only new messages gets `404`.
- **With parts 1 and 4** (whichever ships second adds these): a newcomer given the history sees quotes of shared messages as `visible`, opens their attachments and reactor lists, and may react to and reply to them; one given only new messages gets Arcturus's, part 1's and part 4's `404` and `unavailable`.

**Sharing history, realtime (`tests/chat_history_realtime.rs`, over a real socket):**
- A newcomer given the history, connected with a resume position from before they were added, gets no `message.created` for earlier messages, live or replayed. A dispatcher-level test covers the lock race: a message numbered at or below `joined_seq` but stored after `joined_at` is dropped by `deliver_new_message`.
- After they join, `message.deleted` for a shared message reaches them (with part 4, `message.updated` and `message.reactions.changed` too).
- `conversation.membership.changed` to newcomers and `conversation.updated` to members, as today.

**Sharing history, policy:** `newcomer_history` and `deliver_new_message` over every input; with Betelgeuse, `in_receipt_audience` leaves out a newcomer given the history for messages up to `joined_seq` and counts them after.

**Sharing history, clients (parts 8 and 9):** `chat.contract.ts` covers `ChatHistory` and the changed types. Vitest covers:
- `memberHistoryLine` (each history; the adder known, unknown, or the reader) and `threadStartNote`;
- web: the menu item only for admins; the dialog (members left out, the room left, "Only new messages" chosen to start with, the choice hidden with nothing to share, `shareHistory` sent as chosen, both toasts, failures in the alert, keyboard paths); People's line; the thread's first line;
- mobile: the same for the screen and the sheet item, People (its line, refetching on `conversation.updated`), the empty state, and the lenient parsing of `history` and `addedBy`.

Screenshots at 390, 768 and 1280 px, light and dark, against `docs/ui/layout-rules.md`: the dialog (both choices, and a failure), People with each line, and a thread opening with its first line.

**Spectrum (review checklist):** every piece in the Spectrum table uses the S2 component named there; each custom piece opens with a comment naming its S2 gap; the words match the list. Screenshots at 390, 768 and 1280 px (`scripts/dev/screenshot.mjs`), light and dark, against `docs/ui/layout-rules.md`, for a thread with chips, a quote, edited and deleted messages, an image grid and file rows, the actions menu, the delete `AlertDialog`, and the composer's reply, edit and attachment states.

**TypeScript:** `chat.contract.ts` and `events.contract.ts` under `npm run typecheck`; Vitest for `messageActions` (window edges, deleted, own, `canSend`) and `CHAT_LIMITS`; blocks (chips, quote states, edited and deleted, actions and their keyboard paths, the Report item shown only with `onReport`, composer modes, the tray) and the Atria and Avior stores (keeping the own reaction across counts and events, quotes updated by `message.updated` and `message.deleted`), outboxes and routing.

## Changelog

Each part's entry opens with its label, as Martin asked.

**Part 1:**
> Bellatrix, part 1 of 9: chat attachments (server). Chat messages on the server can carry images and files, which only the people in the conversation who can see the message can open.
>
> ### Added
> - Chat attachments on the server (not yet in the apps): up to 10 images and files on a message (with an empty body if you like). Only the people in a conversation can see them; attachments stop loading as soon as their message is deleted or you leave.

**Parts 2 and 3:**
> Bellatrix, part 2 of 9: attachments (web). Send photos and files in chat on the web. *(Part 3 of 9, mobile: "in the mobile app".)*

**Part 4:**
> Bellatrix, part 4 of 9: reactions, replies, edit and delete (server). Chat messages on the server can carry reactions, quote the message they answer, and be edited or deleted by their authors.
>
> ### Added
> - Chat extras on the server (not yet in the apps): the seven reactions posts use (one per person), replies that quote the message they answer (someone who joined later sees only that it quotes an earlier message), editing your own messages for 24 hours ("Edited"), and deleting them at any time, which erases their text, reactions and attachments for everyone and leaves "This message was deleted" in their place. Only the people in a conversation can see any of it.
> - Realtime events for chat: `message.updated`, `message.deleted` and `message.reactions.changed` for everyone in the conversation, and `message.own_reaction.changed`, which shows your reaction on your other devices.

**Parts 5 and 6 (web, then mobile):**
> Bellatrix, part 5 of 9: reactions, replies, edit and delete (web). React to chat messages, reply to them, and edit or delete your own, on the web. *(Part 6 of 9, mobile: "in the mobile app".)*

**Part 7:**
> Bellatrix, part 7 of 9: sharing a group chat's history (server). People added to a group chat can be given its history.
>
> ### Added
> - Sharing a group chat's history on the server (not yet in the apps): an admin adding people to a group chat can share the chat's history with them, as far back as the admin can read, or give them only new messages, as before and still the default. Shared messages arrive already read, deleted ones stay deleted, and nobody is notified. Everyone in the chat can see who added each person and which was chosen.

**Parts 8 and 9 (web, then mobile):**
> Bellatrix, part 8 of 9: adding people to a group chat (web). Group chat admins can add people on the web, and choose whether they can read the chat's history. *(Part 9 of 9, mobile: "in the mobile app".)*
>
> ### Added
> - Add people to a group chat, for its admins, choosing "Only new messages" or "Share the chat's history". People shows who added each person and which they chose, and someone given only new messages is told so at the top of the chat.

## Open questions

**For the owner:**
1. **Edit window: 24 hours?** Posts and comments can be edited at any time; WhatsApp allows 15 minutes, Teams and Slack any time. 24 hours is the plan's choice.
2. **Deleted means gone at once.** The research's safeguard 3 keeps removals restorable for 30 days, and F51/F66 (retention, legal hold) may want deleted and edited chat kept for a while where only the compliance role can reach it. The plan erases at once and keeps no edit history, since today nobody could ever read what's kept. Keep it that way until F66?
3. **Storage for chat files:** about 1.1 TB a year at 3,000 people if 2% of messages carry a photo. Set a budget, a lower size limit for chat uploads, or a retention period for chat files (F51)?
4. **Should a group conversation's admins delete other people's messages?** The plan says no: admins manage people, and abuse goes through reporting (Eltanin). Saying yes would need an audit entry, which itself reveals the conversation to owners and admins.
5. **Leaving and your messages:** should leaving a group offer to delete your messages in it? Not planned.
6. **Lines in the thread about people joining and leaving** ("Ada added Ben and shared the chat's history")? The plan shows the history choice in People instead, since Beacon's threads have no such lines, and adding them only for additions would say who joined and never who left. They'd be a queue item of their own, covering additions, removals, leaving, renaming and roles. Not planned unless you want them.
7. **Sharing reaches only as far back as the admin adding people can read.** The plan's choice, so nobody shares what they can't read. The alternative, the whole conversation, would let an admin who joined later open messages they've never seen to someone else.
8. **The choice is made once.** To share later with someone given only new messages, an admin removes them and adds them again with the history shared. A "share the chat's history" action for people already in it could come later if people ask for it. Not planned.

**For Martin:**
9. **Chat attachments served `no-cache`** (revalidated each time) instead of `immutable`, so deletion and leaving take effect even in the browser's cache. Fine as the only exception to the media caching rule?
10. **History sharing's storage** ("Sharing a group chat's history"): three columns on `conversation_members`. `joined_seq` is kept apart from `history_from` because two rules need the joining point once they differ: `message.created` delivery (rule 10) and Betelgeuse's receipts (rule 12). `history` is stored rather than derived from the numbers, since sharing a history that starts now (an empty chat, or an adder who joined with only new messages and has seen nothing since) looks the same as only new messages, yet People shows what was chosen. `lastActivityAt` becomes `greatest(last message, joined)` (rule 11). All right?

**Answered by Martin (2027-01-01 23:01 UTC), now in the plan:**
- Slices keep the codename ("Slices").
- Reporting goes through Eltanin, with a reserved menu item ("Reporting").
- Events have no per-reader versions, except a reply's quote, which has at most two ("Realtime events", with its cost under "Performance").
- Migration numbers are provisional ("Data model").
