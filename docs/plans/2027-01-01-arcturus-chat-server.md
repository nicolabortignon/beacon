# Arcturus: chat, server side (dark)

> **For Claude:** one track (`feature/arcturus-chat-server`, from `origin/develop`), test-first (superpowers:test-driven-development). Server and the shared packages only: no web or mobile screens. **Atria** (web) and **Avior** (mobile) build chat on it with Aston's blocks (`ChatThread` and `ChatComposer` on `feature/atria-chat-blocks` and `feature/avior-chat-blocks`), so the API gives those blocks what they take.

**Goal:** people talk to each other in **one-to-one** and **group conversations**. Messages are Beacon Markdown, arrive live over the realtime stream (Aldebaran), and load in pages. Each person has a "last read" marker in each conversation, so each conversation has an unread count, and `GET /me/unread-counts` says how many conversations have unread messages.

**Feature:** F23 in `docs/research/workplace-features.md` (the messaging half), and the per-conversation unread count of F24. Queue row 18 in the design doc, §10.

**Not in this release:**
- Any UI (Atria, Avior).
- **Bellatrix:** attachments, reactions, replies, editing and deleting messages.
- **Betelgeuse:** typing, read receipts ("Seen"), presence, and unread counts kept in step across a person's devices (a `conversation.read` event). The marker they build on is stored here.
- Search in chats (after Capella; see "Search, later").
- Push and email for chat (Denebola, Deneb).
- Retention policies, export, legal hold and the audited compliance flow (F51, F66).
- Chats linked to groups, voice messages, sharing a post into a chat (F48, F62).

---

## Contracts

### Conversations

| | One-to-one (`direct`) | Group (`group`) |
|---|---|---|
| **People** | Exactly two, never the same person twice. | 2 to **250**, the creator included. |
| **Starting** | `POST /conversations/direct {userId}`: returns the pair's conversation if there is one (`200`), or makes it (`201`). There is only ever one per pair. | `POST /conversations {memberIds, name?}`: always a new conversation (`201`), even with the same people as another. |
| **Name** | None. Clients show the other person's name. | Optional, up to 80 characters (the rules of group names). Without one, clients name it after its members. |
| **Roles** | None (both are `member`). | `admin` and `member`. The creator is its first admin. |
| **Changing** | Nobody joins, leaves or is removed; it can't be renamed. | Admins rename it, add people, remove people and change roles. Anyone leaves. |
| **Listed** | From its first message on: opening a conversation and saying nothing tells the other person nothing. Until then, whoever opens it gets it as new (`201`), and its times (`createdAt`, `lastActivityAt`, both `joinedAt`) read as now whenever either person looks; nothing is saved when it's opened again. Its first message sets them all to that message's time. So neither person learns that the other opened it first, or when. | From the moment it's made. |

- **One per pair.** The two people are stored in ID order (`direct_low < direct_high`) under a unique index, and starting inserts with `on conflict do nothing`, then reads the winner. Two people starting the same conversation at once get the same one, both as new.
- **Group admins** (the research's "group-chat admin": rename, add and remove people). Admins may make members admins and admins members. The last admin can't make themselves a member (`409 last_admin`). When the last active admin **leaves**, the member who has been there longest becomes admin, active people first (someone deactivated only when nobody is active), so a group is never left without one while it has members; removing someone can't leave it without an admin either, since only admins remove. Only active admins count as "another admin" for the last-admin rule. When the **last member leaves**, the conversation is deleted with its messages: nobody could ever read them again.
- **Everyone else's view.** Organisation owners and admins get no exception anywhere in chat: they can't list, open or read conversations they aren't in, nor learn that they exist. The design doc (§6) and the research (§4, safeguard 4) say admins can't read private chats "except through an audited compliance flow"; that flow is F66's, not this release's, and when it comes it will be its own audited endpoint for the compliance role, not a widening of these rules.

### History: from when you joined

Someone added to a group sees the messages sent from then on, not the ones before. Each membership stores `history_from`, the conversation's message number when they joined; messages numbered at or below it don't exist for them, in lists, pages, previews, counts and realtime events alike, and neither does when they were sent: a conversation's `lastActivityAt` is the last message the caller can see, or when they joined. Leaving deletes the membership, so someone added again starts afresh: they don't see what was said while they were out, nor before. Why: people wrote to the people who were there; a later newcomer reading everything is a choice the conversation's members didn't make. (The owner wants a "share history" option, 2027-01-02: it comes with Bellatrix. Whoever adds people to a group chooses "Share the chat's history" or "Only new messages", the default; the members can see which was chosen; sharing sets the new membership's `history_from` to the adder's, so they read back as far as the adder can. Built in Bellatrix part 7: see "Sharing a group chat's history" in `docs/plans/2027-01-01-bellatrix-chat-extras.md`.) One-to-one conversations start with both people, so this never hides anything there.

### Messages

- **Body:** Beacon Markdown, 1 to **4,000** characters after trimming, at least one visible, at most 50 mentions and 30 hashtags: the checks posts and comments use (`posts::check_markdown`). Long text belongs in a post. Never raw HTML; clients render with `parseBeaconMarkdown`, and take the plain text for the blocks' `text` with `beaconMarkdownPlainText`.
- **Order:** each message gets the next **number in its conversation** (`seq`), under the conversation's row lock, so numbers follow commit order with no gaps: a client that has message 41 and then sees 43 arriving knows nothing about 42 was left out by a race. Numbers stay on the server (they'd tell a newcomer how much was said before them); clients see IDs (UUIDv7) and times, and order by the order the server gives.
- **`Idempotency-Key`** on sending, as for comments (the mobile outbox, F63): repeating the request with the same key, conversation and body returns the message already sent (`200`); the same key in the same conversation with another body is `422 validation_failed` on `Idempotency-Key`. Keys are per conversation: a key used elsewhere says nothing here, so it can't tell anyone whether a conversation they left still exists.
- **Sending marks the conversation read** up to the message sent: replying means you've read what came before.
- **Mentions** render as mentions and tell nobody anything (see Notifications). Mentioning someone outside the conversation doesn't add them or show them anything. Hashtags render as links to hashtag feeds; messages are in no hashtag feed.

### Unread counts and the "last read" marker

- Each membership stores `last_read_seq`, moved forward by `POST /conversations/{id}/read` (to the newest message, or to `upTo`) and by sending. It never moves back.
- **A conversation's `unreadCount`:** messages after the marker written by others, up to **100** (which stands for "99+", as for notifications). Counted, not subtracted, so messages removed later (sample data now, deleting in Bellatrix) stop counting.
- **`lastReadMessageId`:** the newest message the person has read (the one at the marker), or `null` when none: clients draw the "New messages" line after it.
- **`GET /me/unread-counts`:** `chat` is now the number of **conversations with unread messages**, up to 100. Conversations the list doesn't show (an empty one-to-one) can't have any.
- **Across devices:** marking read on the phone changes the counts the laptop gets on its next request; keeping the laptop's badge in step live is Betelgeuse's `conversation.read`.

### Deactivated people

- Their conversations, memberships and messages stay. They receive nothing (they can't sign in, and delivery checks that each recipient is active).
- **One-to-one:** the other person still reads the history, but can't send (`403 forbidden`; `viewer.canSend` is `false`). Nobody can start a new one-to-one with a deactivated person (`422` on `userId`), nor open an empty one (it answers as if it had never been opened); one with messages is returned as it is.
- **Groups:** they stay members (and in `memberCount`), marked `active: false`, until an admin removes them. Nobody can add a deactivated person.
- If they're reactivated, everything is as it was, with what was sent meanwhile unread.
- A group whose admins are all deactivated can't be renamed or have its people changed until one is reactivated or someone leaves (leaving hands the role to the active member there longest); its members can still talk. **Enif's deactivation flow should hand the role on** when it deactivates a group's last active admin.

### API (`/api/v1`, JSON, camelCase; in the OpenAPI contract, tag `chat`)

| Method and path | Request | Response | Who |
|---|---|---|---|
| `GET /conversations` | `?cursor=&limit=` (20, at most 50) | `200 ConversationsPage`, latest activity first | Anyone: their own |
| `POST /conversations` | `CreateConversationRequest {memberIds, name?}` | `201 Conversation` | Anyone |
| `POST /conversations/direct` | `StartDirectConversationRequest {userId}` | `200` (it has messages) or `201` (new, or empty until now) `Conversation` | Anyone |
| `GET /conversations/{id}` | — | `200 Conversation` | Members |
| `PATCH /conversations/{id}` | `UpdateConversationRequest {name}` (`null` or blank clears it) | `200 Conversation` | Group admins |
| `GET /conversations/{id}/members` | — | `200 ConversationMembers` (everyone, admins first, then by name) | Members |
| `POST /conversations/{id}/members` | `AddConversationMembersRequest {userIds}` | `200 ConversationMembers` | Group admins |
| `PATCH /conversations/{id}/members/{userId}` | `ChangeConversationRoleRequest {role}` | `200 ConversationMember` | Group admins |
| `DELETE /conversations/{id}/members/{userId}` | — | `204`: the caller's own ID leaves; another's removes | Members leave groups; group admins remove |
| `GET /conversations/{id}/messages` | `?before=&limit=` (20, at most 50) | `200 ConversationMessagesPage` | Members |
| `POST /conversations/{id}/messages` | `SendMessageRequest {body}`, `Idempotency-Key` | `201` (or `200`, repeated) `ConversationMessage` | Members (not to a deactivated person's one-to-one) |
| `POST /conversations/{id}/read` | `MarkConversationReadRequest {upTo?}` | `200 UnreadCounts` | Members |
| `GET /me/unread-counts` | — | `200 UnreadCounts`, `chat` now counted | Anyone |

**Answers.**
- **Not a member** (or no such conversation, or an ID that isn't a UUID): `404 not_found`, for every endpoint, so nobody learns a conversation exists. A removed or departed member gets `404` from then on.
- **Members who may not:** `403 forbidden` with the reason (renaming, changing people or roles as a member; leaving, renaming or changing a one-to-one; sending to a deactivated person).
- **`validation_failed` (422):** a bad body; `name` too long or with control or invisible formatting characters; `userId` that is the caller, nobody, or deactivated (for a new or empty one-to-one); `memberIds`/`userIds` empty, naming nobody, someone deactivated, or past 250 people in all; `role` not a role; `upTo` not a message of this conversation the caller can see; `limit`, `cursor` or `before` malformed; a reused `Idempotency-Key`.
- **`409 last_admin`:** the last admin making themselves a member.
- **Removing someone who isn't a member:** `404` (to admins; members get their `403` first, as groups do).
- **Adding people already in it** skips them: adding is idempotent. **Changing a role to the one someone has** changes nothing.
- **No new error codes.**

**Paging.**
- **Conversations:** latest activity first (the last message the caller can see, or when they joined), then ID; `nextCursor` carries both. A conversation that gets a message while someone pages moves to the top, so a later page can repeat or miss it; clients refresh the first page on `message.created` and `conversation.membership.changed`.
- **Messages:** the newest page first, oldest first within each page (what the thread shows), `olderCursor` for the page before, as for comments. Cursors name a message (its ID), never a number.

**Types** (`packages/core/src/chat.ts`; `chat.contract.ts` checks them against the generated contract):

```ts
export type ConversationKind = 'direct' | 'group';
export type ChatRole = 'admin' | 'member';
export interface ConversationMember {
  user: UserSummary;
  role: ChatRole;
  joinedAt: string;
  active: boolean;                       // false once deactivated
}
export interface ConversationMessage {
  id: string;
  conversationId: string;
  author: UserSummary;
  body: string;                          // Beacon Markdown
  createdAt: string;
}
export interface ConversationMessagePreview {
  id: string;
  author: UserSummary;
  excerpt: string | null;                // plain text, at most 140 characters (the notification rules)
  createdAt: string;
}
export interface ConversationViewer {
  canSend: boolean;
  canRename: boolean;
  canManageMembers: boolean;             // add, remove others, change roles
  canLeave: boolean;
}
export interface Conversation {
  id: string;
  kind: ConversationKind;
  name: string | null;                   // always null for direct
  members: ConversationMember[];         // up to 5 others (never the caller), longest there first; direct: the other person
  memberCount: number;                   // everyone, the caller included
  lastMessage: ConversationMessagePreview | null;
  unreadCount: number;                   // up to 100 ("99+")
  lastReadMessageId: string | null;
  createdAt: string;
  lastActivityAt: string;                // the last message the caller can see, or when they joined: the list's order
  viewer: ConversationViewer;
}
export type ConversationsPage = Page<Conversation>;
export interface ConversationMessagesPage { items: ConversationMessage[]; olderCursor: string | null }
export interface ConversationMembers { items: ConversationMember[] }
export interface CreateConversationRequest { memberIds: string[]; name?: string | null }
export interface StartDirectConversationRequest { userId: string }
export interface UpdateConversationRequest { name: string | null }
export interface AddConversationMembersRequest { userIds: string[] }
export interface ChangeConversationRoleRequest { role: ChatRole }
export interface SendMessageRequest { body: string }
export interface MarkConversationReadRequest { upTo?: string }
export const CHAT_LIMITS = {
  messageMaxLength: 4000, nameMaxLength: 80, maxMembers: 250, previewMembers: 5,
  messagesPerMinute: 60, markReadPerMinute: 300, maxUnreadCount: 100, excerptMaxLength: 140,
} as const;
```

**How Aston's blocks use it** (Atria, Avior):
- `ChatThread.messages`: each `ConversationMessage` becomes `{id, authorId: author.id, authorName: author.displayName, text: beaconMarkdownPlainText(parseBeaconMarkdown(body)), sentAt: createdAt, isOwn: author.id === me}`; `renderBody` renders `body` with the Markdown renderer posts use. `status` is the client's own (`sending`, `failed` from its outbox; `sent` once the server answers); `seen` waits for Betelgeuse.
- `onLoadOlder` while `olderCursor` isn't `null`; the "New messages" line after `lastReadMessageId`.
- `ChatComposer.maxLength` = `CHAT_LIMITS.messageMaxLength`; `isDisabled` = `!viewer.canSend`, with `disabledReason` from the one case today (a one-to-one whose other member is `active: false`).
- The chat list: `name` or the members' names, `lastMessage.excerpt`, `unreadCount` ("99+" at 100), `lastActivityAt`. The Chat tab's badge: `UnreadCounts.chat`.

### Realtime events

Chat adds a third kind of scope to Aldebaran's stream: **`C` events are about a conversation** and reach, when they're delivered or replayed, whoever is a member of it at that moment (`policy::receive_conversation_events`). For `message.created`, also only members whose history includes that message (`policy::see_message`), so someone added after a message was sent never receives it, even from a replay. `P` events reach only that person.

| `type` | To | `data` | When |
|---|---|---|---|
| `message.created` | C | `{conversationId, message: ConversationMessage}` | A message was sent. |
| `conversation.updated` | C | `{conversationId}` | A group was renamed, or its people or their roles changed: refetch it (and its members, if shown). |
| `conversation.membership.changed` | P | `{conversationId, role}` | The person started or was added to a group (`role` theirs), was made admin or member, or left or was removed (`null`): add, refetch or drop the conversation. |

- **Why `message.created` carries the message** (Aldebaran's events carry only IDs and counts): a chat message is the one event whose whole point is its content, and every member would fetch it at once, which for a busy group doubles the requests for nothing. It's read when it's delivered, as counts are, so the stored event holds only `{messageId}`, nothing of the content sits in the stream's tables, and a message removed before delivery isn't sent. The message has no per-viewer fields, so it's prepared once per batch for every recipient.
- **One-to-one conversations** need no membership event: their first `message.created` reaches both people, and a client that doesn't know the conversation fetches it.
- **Leaving and removal** delete the membership in the same transaction, so the person receives nothing of the conversation delivered after it commits; the `conversation.membership.changed` with `role: null` tells their devices to drop it.
- **Joining:** nothing about a conversation from before someone joined reaches them, live or replayed: conversation events that happened before their `joined_at` (a rename, say) are dropped for them, as messages before their history are.
- Events are stored once per conversation, not per member: a message to 250 people is one row.
- No counts ride on the events: the client adds one to `unreadCount` for a message from someone else in a conversation it isn't showing, and refetches `GET /me/unread-counts` for the badge.

**Migration:** `realtime_outbox` and `realtime_events` gain a `conversation_id` column, and their check becomes "exactly one of `group_id`, `user_id`, `conversation_id`". An older server reading a conversation row skips it (it has neither of the two it knows).

### Limits (every number)

| Limit | Value | Why |
|---|---|---|
| Message length | 4,000 characters | Chat is for short messages; posts take 20,000, comments 8,000. Keeps a realtime message under ~16 KB. |
| Group size | 250 people, the creator included | Microsoft Teams' group-chat limit. Bigger audiences are what groups and feeds are for. |
| Group name | 80 characters | As group names. |
| Members shown on a conversation | 5 others | Enough to name and draw it in the list; the rest from `GET /conversations/{id}/members`. |
| Unread counts | up to 100 ("99+") | Counting costs the same for a conversation nobody reads. |
| Sending messages | 60 a minute per person (`ChatMessage`) | A fast typist sends maybe 20; a script sending more is stopped. |
| Marking read | 300 a minute per person (`ChatRead`) | Clients mark read as messages arrive in an open conversation, so more than notifications' 120; debounce to once a second per conversation. |
| Starting conversations (a group, or a one-to-one that didn't exist) | `Create`, shared with posts, comments and groups: 20 a minute | Opening an existing one-to-one isn't counted. |
| Renaming, adding and removing people, changing roles | `Edit`, shared with editing posts: 30 a minute | Leaving isn't limited. |
| Pages | 20 by default, at most 50 | As every other list. |

### Policy (`policy.rs`)

Pure functions over the conversation's kind and the caller's role in it (`None`: not a member); the organisation role is never an input, so no org role reads anyone else's chats. Exhaustive unit tests.
- `read_conversation(member) -> Decision`: `NotFound` unless a member. Every other rule starts with it.
- `send_message(kind, member, others_active) -> Decision`: members; in a one-to-one, only while the other person is active.
- `rename_conversation(kind, member)`, `manage_conversation_members(kind, member)`: group admins (`Forbidden` for members, and for one-to-ones).
- `leave_conversation(kind, member)`: any member of a group.
- `keep_a_conversation_admin(from, to, other_admins)`: the last admin can't make themselves a member (`LastAdmin`).
- `start_direct(is_self, other_active) -> Result<(), &str>`: not yourself, not a deactivated person.
- `receive_conversation_events(member) -> bool` and `see_message(history_from, seq) -> bool` for delivery and replay, with SQL twins (`sql_sees_message!`) used by every read.

### Notifications: none (decided)

A mention in a chat message doesn't create a notification, and neither does a message.
- **The chat badge already tells them.** Every message to someone counts in their conversation's unread count and in `chat`; a notification for the same message would badge it twice.
- **Notifications are about posts.** Every notification opens a post in a group (`postId` and `group` are required); a chat kind would change that shape under the apps already released, whose fallback for unknown kinds names a group.
- **Privacy.** A notification row outlives membership (90 days) and would need hiding once someone leaves; chat's own counts follow membership by construction.
- **What comes later:** push for every one-to-one message and for mentions in groups (Denebola), and a mention marker on a conversation (Betelgeuse). Mentions are in the body, so both can read them; nothing is stored for them today.

### Auditing: none (decided)

Arcturus gives admins no power over chats, so there's no admin action to audit. Members' own actions (starting, renaming, adding, removing, leaving, sending) aren't audited either: the audit log is read by owners and admins, and an entry naming a conversation and its people would tell them what these rules keep from them. The compliance flow (F66) will audit every access it makes.

### Retention

- Messages are kept until they're deleted: by their authors (Bellatrix), or by the organisation's retention policy (F51). A group conversation whose last member leaves is deleted at once, with its messages.
- The realtime stream stores only references (`{messageId}`) and keeps them 15 minutes.
- Deactivation keeps everything (see above).

### Search, later

Capella's search leaves chats out. When chat search comes: a `plain_text` column filled on write and backfilled (as `0011_search` did for posts and comments), a weighted `tsvector`, and the membership and history filter (`sql_sees_message!`) in the same SQL, so search never shows a message outside someone's history. Nothing is stored for it now.

### Sample data

- **Adding** (`BEACON_SAMPLE_DATA=on`) also writes, for the made-up organisation: one-to-one conversations between colleagues (mostly within a team) and small group conversations per team, with a handful of messages each over the last two weeks, and read markers partway, so the tables have a realistic shape for the people asked for. Because nobody real is in those, it also starts three one-to-ones and one group between the **owner who added it** and sample colleagues, with unread messages, so Atria and Avior have something to show on staging.
- **Removing** deletes, exactly: one-to-ones with a sample person (both people's messages); sample people's memberships of and messages in other groups; then groups left with no members; and, where a sample admin went, the longest-standing remaining member becomes admin, active people first (the one real row removal changes, named here). The audit entry counts conversations and messages like everything else, sample and real apart.
- **Events on removal.** Sample data writes no realtime events, and removal sends none for posts and groups (clients refetch them). Chats are the exception, because a conversation that vanished without a word would stay on real people's screens: real people whose conversations go get `conversation.membership.changed` with `role: null`, a real member made admin gets it with `admin`, and the groups that stay get `conversation.updated`.
- `SampleDataCounts` gains `conversations` and `messages`. No new step: chats are written with the engagement step.
- Sample people can be messaged like anyone (they're active); they never answer.

### Performance (3,000 people)

- **Sending** is constant work whatever the group's size: lock the conversation's row, number and insert the message, move the sender's marker, one outbox row. Sends in one conversation queue on its row; different conversations don't meet.
- **Delivery:** per batch, one query for the memberships of the batch's conversations among the connected people (primary key `(conversation_id, user_id)`), one for the messages. Nothing per member is written.
- **The list:** a person's memberships (index on `user_id`), each with the last message they can see and the unread count from the `(conversation_id, seq)` index, sorted by that message's time: a few hundred index probes and a small sort for someone in a few hundred conversations. The badge: one probe per membership whose conversation moved past the marker (`last_seq > last_read_seq` filters first).
- **History pages** are index range scans on `(conversation_id, seq)`.
- **Volume:** 3,000 people sending 50 messages a day is ~55 million rows a year, about 15 GB with indexes; fine for the NAS's Postgres, and the reason retention policies (F51) matter.

### Data model: migration `0014_chat.sql` (the coordinator may renumber it)

| Table | Columns |
|---|---|
| `conversations` | `id uuid` PK (UUIDv7), `kind` (`direct`, `group`), `name` (groups only), `direct_low`, `direct_high` (→ users; one-to-ones only, lower ID first, unique together), `last_seq bigint` (the last message's number), `created_at`, `is_sample` (written by sample data, removed with it whole) |
| `conversation_members` | PK (`conversation_id` → conversations on delete cascade, `user_id` → users), `role` (`admin`, `member`), `joined_at`, `history_from bigint` (sees messages numbered above it), `last_read_seq bigint` (read up to; never below `history_from`) |
| `chat_messages` | `id uuid` PK (UUIDv7), `conversation_id` → conversations on delete cascade, `seq bigint` (unique per conversation), `author_id` → users, `body`, `idempotency_key` (unique per author and conversation; 1 to 64 visible ASCII characters, as for posts and comments), `created_at` |

- **Indexes:** `conversation_members (user_id)` for the list; `chat_messages (conversation_id, seq)` unique, for pages, previews and counts; `(conversation_id, author_id, idempotency_key)` unique; `chat_messages (author_id)` and `conversations (direct_high)` for deleting a person.
- **Locks:** every chat write takes its conversation's row and the caller's membership first (`for update`), so a membership removed or changed while it waited is read as it is now (a send queued behind a removal is `404`); then people (through foreign keys). Starting a one-to-one locks the existing conversation, if there is one, before the other person (`for key share`). Removing sample data locks conversations before people, as it locks groups and posts before people, and locks every conversation it deletes before deleting anything.
- **Realtime:** the `conversation_id` columns and checks above.

---

## Tests

**Rust, over HTTP against Postgres (`tests/chat.rs`):**
- **Starting:** a one-to-one is made once (`201`), then returned (`200`), by either person, and two started at once are one; not with yourself, nobody, or someone deactivated; an existing one with someone since deactivated is returned. A group with the creator as admin, members as members; name rules; 250 people in all and no more; unknown or deactivated people refused; the caller in `memberIds` is ignored.
- **Privacy:** a non-member gets `404` from every endpoint, whatever their organisation role (owners and admins included), and the list never shows the conversation; a removed or departed member gets `404` at once.
- **Messages:** body rules; newest page first, oldest first within, `olderCursor`; history from joining (a newcomer sees nothing before; someone added back sees nothing from before their return); `Idempotency-Key` returns the same message and refuses a different one; the rate limit; a one-to-one with a deactivated person refuses sending.
- **Managing groups:** renaming, adding (idempotent, the limit), removing, changing roles; members may not; one-to-ones can't be renamed, left or changed; the last admin can't demote themselves; the last admin leaving promotes the longest-standing member; the last member leaving deletes the conversation and its messages.
- **The list:** latest activity first, paging; an empty one-to-one is left out, for both people, until its first message; `members` preview, `memberCount`, `lastMessage` (excerpt rules, and within history), `viewer`.
- **Unread:** per conversation (others' messages after the marker, up to 100), sending marks read, `read` with and without `upTo` (which never moves back), `lastReadMessageId`; `GET /me/unread-counts` counts conversations with unread messages, up to 100, and `notifications` is unchanged.
- **Realtime (`tests/chat_realtime.rs`, over a real socket):** `message.created` reaches every member's sockets with the message, and nobody else's (an owner's included); joining starts and leaving or removal stops delivery at once; a message sent before someone joined never reaches them, live or replayed; `conversation.updated` on renaming and people changing; `conversation.membership.changed` to the person added, promoted or removed; replay applies the rules at replay time; a deactivated member gets nothing.
- **Sample data:** the foreign-key test lists the new keys; removal deletes exactly what the rules say (one-to-ones with sample people, their messages and memberships, emptied groups, the admin handed on) and counts it; adding writes chats, with the owner's.
- **Policy:** unit tests for every rule, over every kind, role and organisation role.

**TypeScript:** `chat.contract.ts` in `@beacon/core` and the new events in `@beacon/realtime`'s `events.contract.ts`, under `npm run typecheck`; Vitest that `REALTIME_EVENT_TYPES` lists the new types and `CHAT_LIMITS` matches the server's numbers.

## Follow-ups
- Betelgeuse: typing and presence (client messages on the socket, kept in memory), read receipts from the members' markers, `conversation.read` for a person's other devices.
- Bellatrix: `edited_at`, `deleted_at`, reply and attachment columns on `chat_messages`; `message.updated` and `message.deleted` events; unread counts leave deleted messages out.
- An `after` cursor for jumping to the first unread message. (Sharing a group's history with people added is Bellatrix part 7.)
- Enif: hand a group's admin role on when its last active admin is deactivated.
- Chat search, push (Denebola), retention policies (F51) and the compliance flow (F66).
