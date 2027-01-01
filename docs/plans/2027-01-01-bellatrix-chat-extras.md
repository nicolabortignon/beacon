# Bellatrix: chat extras (attachments, reactions, replies, edit and delete)

> **For Claude:** Aston leads it end to end, server included. Tracks start once **Arcturus** (`docs/plans/2027-01-01-arcturus-chat-server.md`) is on `develop`; the client slices also need **Atria** (web) and **Avior** (mobile) released. Test-first (superpowers:test-driven-development): Rust integration tests against the shared dev Postgres (`#[sqlx::test]`), Vitest on web and mobile. Builds and tests stay modest (`CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, Vitest `--maxWorkers=4`). **Betelgeuse** (typing, receipts, presence, unread across devices) extends the same module in parallel: "Working with Betelgeuse" below says who wires what.

**Goal:** chat messages grow the four things people expect from a chat app, without bending Arcturus's rules (members only, history from when you joined, the organisation role never reads chats):
- **attachments**: images and files on a message, through the uploads pipeline posts use;
- **reactions**: the seven reactions posts and comments use, one per person per message;
- **replies**: a message can quote the one it answers;
- **editing and deleting** your own messages: editing for 24 hours, deleting at any time, and a deleted message is gone for everyone, its attachments with it.

**Feature:** F23 in `docs/research/workplace-features.md` (the remaining half: attachments, reactions, replies, edit/delete). Queue row 21 in the design doc, §10.

**Not in this release (and why):**
- **Typing, "Seen", presence, unread counts across devices, the mention marker:** Betelgeuse.
- **Link previews in chat** (posts have them): a second fetch path through the preview budget for a feature nobody asked for yet. Later, if wanted.
- **Threads** (a reply opening a sub-conversation): replies here are quotes, as in WhatsApp and Teams' group chats. Threads are what posts and comments are for.
- **Changing a message's attachments after sending**, or removing one of several: delete the message and send again. Editing changes the text only.
- **Forwarding a message, sharing a post into a chat (F62), voice messages (F48), chat search, push (Denebola).**
- **Reporting a chat message (Eltanin):** reporting would show a message to moderators who aren't in the conversation. It needs its own rule, a member deliberately disclosing one message, decided with Eltanin (see the open questions).
- **Retention policies, legal hold and the compliance flow (F51, F66):** deleting here is immediate and final; F51 and F66 will decide whether anything is kept longer (open question).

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
- `ConversationMessage.reactions` is a `ReactionSummary` (`{counts, total, viewerReaction}`, all seven in `counts`), with the caller's own reaction.
- **Who reacts:** members who could send to the conversation (so not in a one-to-one with a deactivated person), on a message in their history that isn't deleted.
- **Who reacted:** `GET …/messages/{messageId}/reactions`, newest first, `?type=` filters, as for posts: for members whose history includes the message.
- Deleting a message deletes its reactions. Reactions by people who leave stay (so do their messages), under their names.
- Nobody is notified of a reaction (chat notifies nobody; see Arcturus).

### Replies

- `SendMessageRequest.replyToId`: a message of the same conversation that the sender can see and that isn't deleted; otherwise `422` on `replyToId`. Replies are quotes: a reply to a reply quotes only the message it answers.
- `ConversationMessage.replyTo` is the quote as **the reader** may see it, read when the message is loaded (so it follows edits and deletions):
  - `visible`: its ID, author, plain-text excerpt (at most 140 characters from the first 2,000, the notification excerpt rules; `null` when it has no text) and how many attachments it has;
  - `deleted`: its ID and author, nothing of what it said;
  - `unavailable`: the quoted message is from before the reader joined. Nothing about it is given: no ID (UUIDv7 IDs carry their time), no author, no excerpt. The reply's own body is its author's words and shows as it is.
  - `replyTo: null`: not a reply, or the quoted message no longer exists at all (removed with sample data).
- Quotes never render Markdown or HTML: the excerpt is plain text.

### Editing

- **Its author only, for 24 hours** after it was sent (`created_at`, the server's clock), while they can see it and could send to the conversation. A deleted message can't be edited.
- **The body only**, under the rules of sending: 1 to 4,000 characters, or 0 to 4,000 when the message has attachments. The same body again changes nothing (`200`, no event, `editedAt` unchanged).
- `editedAt` is set; clients show "Edited". **The old text isn't kept** (no revisions, unlike comments): nobody could read it, since no role reads chats, and keeping it would be keeping what its author took back (open question, for F66).
- An edit doesn't move the conversation in the list, doesn't count as unread and doesn't change the "last read" markers. Mentions added by an edit notify nobody, as mentions in chat never do.

### Deleting

- **Its author only, at any time**, while they can see it (so not after leaving, nor messages from before a return). Deleting again is `204`, changing nothing.
- **Nobody else:** neither a group conversation's admins nor any organisation role (decided; see the open questions). Admins already remove people; abuse will go through Eltanin.
- **What happens, in one transaction:** the body becomes `''`, `deleted_at` is set, reactions and attachments go (as above), and `message.deleted` is sent. The message stays as a **tombstone**: its ID, author, time and place in the conversation, so the thread shows "This message was deleted" where it was, quotes of it say `deleted`, and everyone's numbering stays without gaps. Nothing of the content can be recovered, by anyone.
- **Counts:** deleted messages stop counting as unread at once (the count is counted, not subtracted, as Arcturus planned). The conversation's `lastActivityAt` doesn't change. If it was the last message, the list's preview shows it as deleted.
- **`Idempotency-Key`:** repeating a send whose message has since been deleted answers `200` with the tombstone, whatever was sent, so an outbox retrying it stops. Repeating one whose message was edited since answers `200` with the message as it is now, if the attachments (IDs, in order) and `replyToId` match; the body can't be compared, as the original isn't kept. Otherwise the Arcturus rules hold.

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
  reactions: ReactionSummary;         // zeros when deleted; viewerReaction is the caller's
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
- `replyTo` and `reactions.viewerReaction` do depend on the reader; delivery handles that (below).

### Realtime events

All are `C` events (Arcturus): delivered, and replayed, to whoever is a member when it's delivered, **whose history includes the message**, and who joined before the event happened.

| `type` | `data` | When |
|---|---|---|
| `message.created` | `{conversationId, message}` (now with the new fields) | Unchanged, but the message is read as it is at delivery: one deleted before delivery isn't sent. |
| `message.updated` | `{conversationId, message}` | Its body was edited. The message as it is at delivery; several edits in one batch send the last. Dropped if it's deleted by then. |
| `message.deleted` | `{conversationId, messageId}` | Its author deleted it, or it went with sample data. Always sent (deletions always go). |
| `message.reactions.changed` | `{conversationId, messageId, reactions: ReactionSummary}` | A reaction was set, changed or removed. Read at delivery and merged within a batch, as `reactions.changed` is for posts. Dropped if the message is deleted by then. |

- **Why not send the whole message on a reaction:** a reaction storm in a 250-person group would send a message of up to ~20 KB to 249 people per reaction. The summary is about 300 bytes.
- **Stored as references only:** `{messageId}` for created, updated and reactions; `{messageId, seq}` for deleted, since a message removed with sample data has no row left to check history against. `seq` stays on the server: it's in the stream's table and never in what's sent.
- **One event, a few texts.** `replyTo` (the quoted message inside or outside the recipient's history) and `viewerReaction` (their own) differ per recipient, so delivery groups each event's recipients by what they'd see and prepares one text per group: at most 2 × 8 = 16, usually 1 or 2. Each group is one `Prepared` with the same stream position and its own audience; the hub routes them as it does today. A replay has one recipient, so one text.
- **Merge keys:** `message.updated` and `message.reactions.changed` merge per message (the last of each in a batch, carrying the state at delivery). `message.created` and `message.deleted` never merge.
- **Sample data removal** now also sends `message.deleted` for sample people's messages in conversations that stay, so real people's open threads drop them.

### Policy (`policy.rs`)

Pure functions; the organisation role is never an input. Each takes the caller's membership (`None`: not a member) and the facts about the message: `MessageFacts {sees, is_author, deleted, age}`, where `sees` is `see_message(history_from, seq)`. Exhaustive unit tests over kind × role × authorship × deleted × age (either side of 24 hours) × whether the other person is active.

- `read_message(member, sees) -> Decision`: `NotFound` unless both. Every rule below starts with it.
- `edit_message(kind, member, others_active, facts) -> Decision`: the author (`Forbidden` otherwise), not deleted, `age < EDIT_WINDOW` (24 hours), and `send_message` holds.
- `delete_message(member, facts) -> Decision`: the author. Already deleted is `Ok` (nothing changes).
- `react_to_message(kind, member, others_active, facts) -> Decision`: `send_message` holds and it isn't deleted.
- `reply_to(facts) -> Result<(), &str>`: it's visible and not deleted (the reason is for `replyToId`).
- `read_chat_attachment(member, sees, deleted) -> bool`, with `sql_can_read_chat_attachment!` for `media::serve`.
- `quote_state(reader_history_from, quoted_seq, deleted) -> QuoteState`: `unavailable` unless `see_message`; then `deleted` or `visible`.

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
- **Someone who left** sees nothing of the conversation (`404` everywhere, as Arcturus), including their own uploads in it. Their messages, attachments and reactions stay for the others, under their name, and they can no longer edit or delete them: they can't see them. Someone added back sees only what's said from then on, and can't touch their old messages either. (Letting a leaver take their messages with them is an open question.)
- **Someone added later** never sees earlier messages, their reactions or attachments. A reply quoting an earlier message shows them `unavailable`, with nothing about it, not even its ID.
- **Deleted messages and their attachments:** erased in the same transaction (body, reactions), attachments unreadable at once and their files purged within the hour. The tombstone keeps only the author, the time and the position. A deleted message's content is never delivered after the deletion commits: `message.created` and `message.updated` read the message at delivery and are dropped once it's deleted, live or replayed.
- **Edits** keep no earlier text, on the server or in the stream (which holds only `{messageId}`).
- **Nothing from a conversation reaches non-members, even on replay:** every new event is a `C` event under Arcturus's rules plus the history check; attachments and reactor lists check membership and history on each request; quotes check the reader's history.
- **Retention:** messages, reactions and attachments are kept until deleted by their authors, until the conversation is deleted (its last member leaves), or by F51's policies when they come. Tombstones live as long as their conversation (about 100 bytes each).

### Performance (3,000 people)

- **Pages:** each page of up to 50 messages costs four queries instead of one: messages; their attachments (`chat_message_attachments` by `message_id = any`); reaction counts and the caller's own (one grouped query on the primary key); the quoted messages with the caller's history. All index lookups on at most 50 IDs.
- **The list:** the preview gains `deleted_at` and an attachment count (a primary-key probe) per row. Unread counts gain `deleted_at is null` on rows they already read.
- **Reactions in a 250-person group:** everyone reacting to one message within a minute is 249 outbox rows. Unmerged, that would be 249 × 249 = 62,001 frames of about 300 bytes (about 19 MB over the minute, 300 KB/s); merging within each delivery batch cuts it as load rises, since busier minutes make bigger batches. Each socket gets at most one `message.reactions.changed` per message per batch, about 4 a second at worst: far from the 256-message queue limit.
- **Locks:** reactions lock the reactor's membership and the message `for share`, and no conversation row, so they don't queue behind sends or each other; removing the reactor or deleting the message waits for them, then clears them. Sends, edits and deletes take Arcturus's lock (the conversation's row and the caller's membership `for update`), then the message (`for update`, edits and deletes), then uploads in ID order (`for update`, as posts lock them), then people through foreign keys.
- **Storage:** reactions are about 60 bytes a row with their index; if one message in ten gets two reactions, about 11 million rows a year (about 0.7 GB). Tombstones and attachment rows are small. **Files are the real cost:** if 2% of 55 million messages a year carry an image of about 1 MB across its three variants, that's about 1.1 million files and **1.1 TB a year** on the NAS. That's the strongest case yet for F51's retention policies, and the owner should decide a budget (open question).

### Data model: migration `0017_chat_extras.sql` (provisional; Martin renumbers at merge)

| Table | Columns |
|---|---|
| `chat_messages` (new columns) | `edited_at timestamptz`, `deleted_at timestamptz`, `reply_to_id uuid` → `chat_messages (id)` `on delete set null` (only sample data removal hard-deletes a message; real replies then lose their quote); checks: `deleted_at is null or body = ''`, `reply_to_id <> id` |
| `chat_message_attachments` | PK (`message_id` → `chat_messages` on delete cascade, `media_id` → `media`), `media_id` unique, `position smallint` (0 to 9), `alt_text text not null default ''` (at most 1,000) |
| `chat_reactions` | PK (`message_id` → `chat_messages` on delete cascade, `user_id` → `users`), `reaction text` (the seven), `created_at` |
| `media` (new column) | `purge_at timestamptz`: the clean-up deletes the item and its files once this has passed |

- **Indexes:** `chat_messages (reply_to_id) where reply_to_id is not null` (for `set null`); `chat_reactions (user_id)` (deleting a person: sample data); `media (purge_at) where purge_at is not null`. The primary keys cover loading reactions and attachments by message.
- **The trigger:** `after delete on chat_message_attachments`, per statement with a transition table, sets `detached_at = now(), purge_at = now()` on the media those rows held. It catches every way the rows go (deleting a message, a conversation's cascade, sample data removal), so no file can outlive its message unseen. `cleanup.rs` gains `delete from media where purge_at <= now() returning storage_key` and deletes the files, as it does for detached post attachments after 30 days.
- **The same conversation:** `reply_to_id` is checked in code (`conversation_id = $2 and seq > history_from`, tested); a composite foreign key would need a second unique index on every message (about 2 GB a year) for a check one query already makes.
- **`media::attach::check_uploads`** also refuses an upload on a chat message (`attached_at` already says so); one query loads a page's attachments for chat as `of_posts` does for posts.
- **Realtime:** no schema change; new `Change` kinds only.
- **No dependency on Betelgeuse's `0018`:** either can ship first.

### Sample data

- **Adding** also writes reactions from sample colleagues on about one sample message in five (and on some of the owner's messages in their chats), a reply in about one conversation in five, one edited message and one deleted message (a tombstone) in the owner's group conversation, so Atria and Avior have every state to show on staging. **No attachments:** sample data makes no files, as sample posts have none.
- **Removing** also deletes sample people's reactions anywhere, sends `message.deleted` for sample people's messages in conversations that stay, and lets the trigger purge real people's attachments in conversations that go (one-to-ones with a sample person). Real replies to removed messages keep their text and lose their quote. `SampleDataCounts` is unchanged (reactions and attachments go with their messages and people, uncounted, as post reactions do).

### How the building blocks use it (Aston's lane: web `apps/web/src/ui/chat/`, native `packages/ui-native/src/Chat*`)

The blocks stay API-free: plain props, as today.
- **`ChatMessage` gains** `editedAt?`, `isDeleted?`, `quote?: {targetId?, authorName?, text?, state}`, `reactions?: {type, emoji, label, count, isMine}[]` and `attachments?` (images: thumb URL, size, alt text, placeholder; files: name, size, download URL).
- **The thread gains** `actionsFor(message)` (from `messageActions`), `onReply`, `onReact(messageId, type | null)`, `onEdit`, `onDelete`, `onOpenQuote(targetId)`, `onShowReactions(messageId)`, and renders:
  - **reaction chips** under the bubble: toggle buttons ("👍 3"), the reader's own highlighted, a long press or "More" showing who reacted;
  - **a reply quote** at the top of the bubble (author and excerpt; "Message deleted"; "Earlier message" for `unavailable`), which scrolls to the original if it's loaded, or loads up to 5 older pages (250 messages) to find it;
  - **edited and deleted states:** "Edited" after the time; "This message was deleted" (yours: "You deleted this message") in place of the body, with no actions;
  - **attachments:** images in a grid (thumbs; `large` in a viewer with the description; `full` to download), files as rows with name and size that download.
- **The composer gains** a reply bar ("Replying to Ada Lovelace", the excerpt, Cancel), edit mode ("Editing message", the text prefilled, Save and Cancel; Escape cancels on web; Up arrow in an empty composer edits your newest editable message on web), and an attachment tray (pick or drop files, upload progress, remove, image descriptions), which lets Send go with an empty body once an upload is done.
- **Message actions:** web, an `ActionMenu` per message ("More actions", shown on hover and focus, always reachable): Reply, React (the seven, as a submenu), Edit, Delete, Copy text; Delete asks first in an `AlertDialog` ("Delete message?"). Native: long press opens an `ActionSheet` with the same items, and each message offers them as accessibility actions.

### Spectrum

Rule 11: an S2 component first, then S2 components composed, and only then something built on React Aria with the S2 style macro, each custom piece opening with a comment that names its S2 gap. Web is S2 1.9.0; native is `packages/ui-native`, which follows Spectrum 2's patterns with `packages/tokens`. Where posts already solved the same problem (reactions, uploads, images), chat reuses their components. If Martin's `docs/ui/spectrum-playbook.md` lands before the build, its component guidance wins where it differs.

| Piece | Web (S2 1.9.0) | Native (`ui-native`) |
|---|---|---|
| Message actions | `ActionMenu` (quiet), with a `SubmenuTrigger` for React; opened also by Shift+F10 and the context-menu key through its `isOpen` | `ActionSheet` on long press; the same items as accessibility actions |
| Reaction chips | A `ToggleButtonGroup` (`selectionMode="single"`, size S) of `ToggleButton`s ("👍 3"): one reaction per person is single selection, and choosing another replaces yours. Posts' `ReactionControls` already use `ToggleButton` | **New in the kit:** a `ToggleButton` following S2's (label, selected state, the 44 pt / 48 dp target); the kit has only an icon `ActionButton` today |
| Adding a reaction | An "Add reaction" quiet `ActionButton` in a `DialogTrigger` opening a `Popover` with posts' `ReactionPicker` (the seven as `ActionButton`s with `Tooltip`s) | A `Tray` with the seven as `ToggleButton`s |
| Who reacted | A `Popover` with a `ListView` of people (`Avatar` or Beacon's `Initials`, name, their reaction), filtered by a `SegmentedControl` of the types used | A `Tray` with a `ListGroup` of `ListItem`s, filtered by the kit's `SegmentedControl` |
| Deleting | `AlertDialog` (`variant="destructive"`): "Delete message?", "Everyone in this conversation will see that a message was deleted.", "Delete", "Cancel" | The platform's alert with a destructive "Delete" (the kit has no dialog; Avior already uses alerts) |
| Leaving an unsaved edit | `AlertDialog`: "Discard changes?", as posts' `LeaveGuard` | The platform's alert |
| Composer reply and edit bars | `Text` for "Replying to Ada Lovelace" and the excerpt, a `CloseButton` ("Cancel reply"); edit mode's `ButtonGroup` with "Save" (`accent`) and "Cancel" (`secondary`) | `Text`, an icon `ActionButton` ("Cancel reply"); `Button`s "Save" and "Cancel" |
| Attaching | `FileTrigger` with a quiet `ActionButton` ("Attach files"), as posts' `AttachButton`; a `DropZone` around the thread and composer for dragging files in | An icon `ActionButton` ("Attach") opening an `ActionSheet`: "Photo library", "Take photo", "Choose file" (the system pickers) |
| The attachment tray | Posts' `AttachmentTray`: a `ProgressCircle` per upload, remove buttons, a `TextArea` for each image's description, `InlineAlert` for failures | A row of thumbnails with a `ProgressCircle` each, remove buttons, descriptions in a `Tray` with a `TextField`, `InlineAlert` for failures |
| Images in a message | `Image` (its loading and error states, the ThumbHash placeholder behind it) in an `ImageCoordinator`, so a grid appears at once; posts' `ImageGrid` layout and `Lightbox` to view | `expo-image` with the ThumbHash placeholder, memory cache only, as posts show images |
| Files in a message | Posts' `FileList` (`LinkButton` to download, name and size in `Text`) | `ListItem`s that download |
| "Edited", "This message was deleted" | `Text` in the meta style (12 px Geist Mono); the deleted line in the subdued neutral colour | `Text` (`meta`; subdued tone) |
| Errors on send, edit, react | `Toast` (the app's toast queue) with the server's reason, as the thread's other failures | The platform's alert, as Avior's send failures |

**Custom pieces and why S2 doesn't cover them:**
- **The thread itself** stays the blocks' custom list on React Aria's `GridList` with the style macro. Considered: `ListView`, which is a grid list with row actions, but its rows are full-width and selection-styled, while a chat needs bubbles on both sides, day separators, grouped headers, rows of any height and scrolling anchored at the bottom. Bellatrix adds the one-tab-stop keyboard model there.
- **The reply quote in a bubble.** Considered: `Card` (elevated and heavy inside a bubble), `InlineAlert` (announces itself as an alert, wrong meaning), `Disclosure` (hides content, wrong purpose), `Link` (only text). Built on React Aria's `Button` with the style macro: a vertical rule, the author in bold and the excerpt, pressable to go to the original.
- **Reaction chips as `ToggleButtonGroup`, not faces.** Considered: `AvatarGroup` on each chip for who reacted. The message carries counts, not people, and sending reactors with every message costs more than it shows; `AvatarGroup` also takes only `Avatar`s with a `src` (no photos before Canopus). Who reacted is one press away.
- **`DropZone` instead of posts' own drop handling:** chat uses S2's component (its drop target states and announcements come with it). Moving posts' `useFileDrop` onto `DropZone` is a separate clean-up, noted for the playbook.
- **Native:** the new `ToggleButton` is a kit component following S2's, not a chat-only piece. The quote is composed from `Pressable` and `Text` for the same reasons as on the web.

**Words** follow Spectrum's writing guidelines (sentence case, short, plain, verbs on buttons, no "please"): "More actions", "Reply", "React", "Add reaction", "Edit", "Delete", "Copy text", "Replying to Ada Lovelace", "Cancel reply", "Editing message", "Save", "Cancel", "Edited", "This message was deleted", "You deleted this message", "Earlier message" (a quote from before you joined), "Message deleted" (a quote of a deleted message, and the list preview), "Attach files", "Delete message?", "Everyone in this conversation will see that a message was deleted.", "Discard changes?", and the server's reasons as written in Answers.

### Client changes

- **Atria (web):** `lib/` chat API gains edit, delete, reactions, reactors, and attachments on send (uploads through the posts' upload code); the thread store applies `message.updated`, `message.deleted` (also updating quotes of it) and `message.reactions.changed`; after a `message.deleted` for a conversation not on screen, it fetches the conversation and the unread counts again (gathered, after up to 5 s). The outbox keeps attachments and `replyToId` with the pending message and sends them with its key.
- **Avior (mobile):** the same in `lib/chat/`; attachments picked with the system picker and uploaded with `expo-file-system` (bearer header); images shown from memory only.
- **Accessibility (WCAG 2.2 AA):**
  - Keyboard: every action works without a pointer. The thread's messages form one list with one tab stop and arrow keys between messages (the React Aria `GridList` pattern), and a message's menu opens from its button, Shift+F10 or the context-menu key. Focus returns to the message after a menu, and moves to the next message when the focused one is deleted.
  - Screen readers: a message's label says everything in order: "Ada Lovelace, 14:05, edited, replying to Ben Carter, 'see you at 3': sounds good. 2 attachments. Reactions: Like 3, including you". Chips are toggle buttons ("Like, 3 people, including you", pressed state). Images use their descriptions, or "Image" and the file name without one. Own actions are announced through the shared announcer ("Message deleted", "Reaction removed"); others' edits, deletions and reactions aren't (noise).
  - Native: each message exposes Reply, React, Edit, Delete and Copy as VoiceOver and TalkBack custom actions; touch targets at least 44 pt and 48 dp, chips included.
  - Deleted and edited states are words, not just styling.

### Working with Betelgeuse

Both extend `chat`; whichever ships second wires these:
- Betelgeuse's mention rows (`chat_mentions`) are replaced on an edit and deleted with a message.
- Betelgeuse's receipts use the newest own message that isn't deleted; its unread counts and mention marker ignore deleted messages.
- A reply to your message counts as mentioning you (Betelgeuse's marker), once both are in.

---

## Slices (each releasable alone under rule 8)

| # | Slice | What ships | Alone because |
|---|---|---|---|
| 1 | **Server (dark)** | Migration 0017, the endpoints, the events, policy, media serving and clean-up, sample data, `contracts/`, `packages/api`, `@beacon/core` and `@beacon/realtime` types, `CHANGELOG.md` | Released apps ignore the new fields and event types (unknown types are skipped by `@beacon/realtime`). No released UI can edit, delete or attach, so nothing changes for anyone. Known gap until slices 2 and 3: a message deleted, or sent with only attachments, through the API alone shows as an empty bubble in Atria and Avior. |
| 2 | **Web: reactions, replies, edit and delete** | Web blocks (chips, quote, edited and deleted states, actions menu, composer reply and edit modes) and Atria's wiring. Messages with attachments show them as plain file links | Needs slice 1 and Atria. |
| 3 | **Mobile: reactions, replies, edit and delete** | Native blocks and Avior's wiring, the same scope | Needs slice 1 and Avior; independent of 2. |
| 4 | **Web: attachments** | The composer's tray, the image grid and viewer, file rows | Slice 2's file links already show attachments sent from elsewhere. |
| 5 | **Mobile: attachments** | The same on mobile, memory-only image cache | Independent of 4. |

## Tests

**Rust, over HTTP against Postgres (`tests/chat_extras.rs`):**
- **Attachments:** up to 10, in order, with descriptions (images only); an upload of someone else's, one already on a post or message, or a detached one refused; an empty body with attachments accepted, without refused. `GET /media` serves them to members whose history includes the message (`no-cache`, `ETag`, `304`), and `404` to non-members (owners and admins included), newcomers, leavers (the uploader too) and after deletion. The trigger marks attachments for purging on message deletion, conversation deletion and sample removal; the clean-up deletes files and rows.
- **Reactions:** set, replace, remove, the summary's counts and `viewerReaction`; reactor pages, `?type=`; refused in a one-to-one with someone deactivated, on deleted messages and on messages outside history (`404`); the rate limit.
- **Replies:** `replyToId` checks (another conversation, outside history, deleted, not a UUID); `replyTo` states per reader: `visible`, `deleted` after deletion, `unavailable` with no ID for someone who joined after the quoted message; an edit of the quoted message shows in the quote.
- **Editing:** author only; 24 hours (with the clock moved); not deleted; the body rules; the same body changes nothing; `editedAt`; no revision stored.
- **Deleting:** author only, any time; tombstone fields; reactions and attachments gone; repeat is `204`; unread counts drop; preview shows `deleted`; `lastActivityAt` unchanged; `Idempotency-Key` replays of deleted and edited messages.
- **Privacy:** every new endpoint `404`s for non-members whatever their organisation role, and for message IDs of other conversations or before the caller's history.

**Realtime (`tests/chat_extras_realtime.rs`, over a real socket):** `message.updated`, `message.deleted` and `message.reactions.changed` reach members whose history includes the message and nobody else (an owner's sockets included), live and replayed; `message.created` and `message.updated` for a message deleted before delivery aren't sent; a reply delivers `unavailable` to a newcomer and `visible` to others in the same batch; `viewerReaction` is each recipient's own; reaction changes merge within a batch; sample removal sends `message.deleted`.

**Sample data:** the foreign-key test lists the new keys; removal deletes sample reactions, sends the events, purges attachments in conversations that go, and leaves real replies without their quote.

**Policy:** unit tests for every rule above over every input.

**Spectrum (review checklist):** every piece in the Spectrum table uses the S2 component named there; each custom piece opens with a comment naming its S2 gap; the words match the list. Screenshots at 390, 768 and 1280 px (`scripts/dev/screenshot.mjs`), light and dark, against `docs/ui/layout-rules.md`, for a thread with chips, a quote, edited and deleted messages, an image grid and file rows, the actions menu, the delete `AlertDialog`, and the composer's reply, edit and attachment states.

**TypeScript:** `chat.contract.ts` and `events.contract.ts` under `npm run typecheck`; Vitest for `messageActions` (window edges, deleted, own, `canSend`) and `CHAT_LIMITS`; blocks (chips, quote states, edited and deleted, actions and their keyboard paths, composer modes, the tray) and the Atria and Avior stores, outboxes and routing.

## Changelog

**Slice 1:**
> Chat messages on the server can carry attachments and reactions, quote the message they answer, and be edited or deleted by their authors.
>
> ### Added
> - Chat extras on the server (not yet in the apps): up to 10 images and files on a message (with an empty body if you like), the seven reactions posts use (one per person), replies that quote the message they answer (someone who joined later sees only that it quotes an earlier message), editing your own messages for 24 hours ("Edited"), and deleting them at any time, which erases their text, reactions and attachments for everyone and leaves "This message was deleted" in their place. Only the people in a conversation can see any of it; attachments stop loading as soon as their message is deleted or you leave.
> - Realtime events for chat: `message.updated`, `message.deleted` and `message.reactions.changed`.

**Slices 2 and 3 (web, then mobile):**
> React to chat messages, reply to them, and edit or delete your own, on the web. *(Mobile: "in the mobile app".)*

**Slices 4 and 5:**
> Send photos and files in chat on the web. *(Mobile: "in the mobile app".)*

## Open questions

**For the owner:**
1. **Edit window: 24 hours?** Posts and comments can be edited at any time; WhatsApp allows 15 minutes, Teams and Slack any time. 24 hours is the plan's choice.
2. **Deleted means gone at once.** The research's safeguard 3 keeps removals restorable for 30 days, and F51/F66 (retention, legal hold) may want deleted and edited chat kept for a while where only the compliance role can reach it. The plan erases at once and keeps no edit history, since today nobody could ever read what's kept. Keep it that way until F66?
3. **Storage for chat files:** about 1.1 TB a year at 3,000 people if 2% of messages carry a photo. Set a budget, a lower size limit for chat uploads, or a retention period for chat files (F51)?
4. **Should a group conversation's admins delete other people's messages?** The plan says no: admins manage people, and abuse goes through reporting (Eltanin). Saying yes would need an audit entry, which itself reveals the conversation to owners and admins.
5. **Leaving and your messages:** should leaving a group offer to delete your messages in it? Not planned.

**For Martin:**
6. **Codenames for the slices.** The queue rule says "when an item splits, the new parts take new names". Should the five slices take new names (Miaplacidus onwards), or ship as "Bellatrix" releases like this plan assumes?
7. **Reporting a chat message (Eltanin):** a member reporting a message discloses it to moderators outside the conversation. Is that the rule you want in Eltanin, and should it be audited there?
8. **Delivery variants:** preparing up to 16 texts per conversation event (quote visibility × own reaction), each a `Prepared` with its own audience at one stream position. Any objection to that shape in `dispatch.rs` and the hub before the build starts?
9. **Chat attachments served `no-cache`** (revalidated each time) instead of `immutable`, so deletion and leaving take effect even in the browser's cache. Fine as the only exception to the media caching rule?
