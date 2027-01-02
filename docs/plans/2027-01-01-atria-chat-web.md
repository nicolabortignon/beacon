# Atria: chat on the web

> **For Claude:** one branch (`feature/atria-chat-web`: `develop` + `feature/atria-chat-blocks` + `feature/arcturus-chat-server`), test-first with Vitest, the mock API (`test/mockApi.ts`) and the fake WebSocket (`test/fakeWebSocket.ts`). Web only: no server, contract or `packages/*` changes. It builds on Arcturus (`docs/plans/2027-01-01-arcturus-chat-server.md`) and Aston's chat blocks in `apps/web/src/ui/chat/`, which stay API-agnostic: the mapping lives in `apps/web/src/chat/`. **Avior** builds the same on mobile from the same server plan; behaviour and copy match wherever both apply.

**Goal:** people chat on the web: a list of their conversations with unread counts, a conversation that updates live, starting a one-to-one from someone's profile or a "New chat" dialog, and making a group. The Chat tab's badge counts conversations with unread messages.

**Feature:** F23 (messaging) and F24's per-conversation unread count in `docs/research/workplace-features.md`; queue row 19 in the design doc (§10).

**Not in this release:**
- **Managing a group:** renaming, adding and removing people, changing roles. Each needs its own dialogs, confirmations and tests, they're for group admins only, and `conversation.updated` already keeps this client right when another client changes them. **Leaving** is in: without it nobody could get out of a group they were added to. A follow-up adds the rest, on the same API.
- **Side by side** (list beside conversation) on wide screens: it needs a selected row in `ConversationList` (not in the block yet) and screenshots to check at 1024 and 1280, and the dev browser is down. Follow-up.
- **Bellatrix** (attachments, reactions, replies, editing, deleting) and **Betelgeuse** (typing, "Seen", presence, `conversation.read` across devices). The blocks' `typingNames`, `onTyping` and the `seen` status stay unused.
- Keeping unsent messages across a reload (the outbox lives in the tab's memory), search in chats, push and email.

---

## Contracts

### Routes (`router.tsx`)

| Path | Page | Layout |
|---|---|---|
| `/chat` | `routes/chat.tsx`, `ChatPage` (replaces Coming soon) | A normal page (`PageLayout`, narrow column): heading "Chat", a **New chat** button beside it, the `ConversationList`, then **Show more conversations** (`useShowMore`). It grows with its rows and the window scrolls (layout rule 1). |
| `/chat/$id` | `routes/chat-conversation.tsx`, `ConversationPage` | **Fills the window below the header** (and above the tab bar on narrow screens): a header row, then `ChatThread`, which scrolls inside itself, then `ChatComposer` at the foot. |

- **Separate pages at every width.** On narrow and wide screens alike, the list and a conversation are two pages; a conversation's breadcrumbs lead back to the list. The side navigation and tab bar mark Chat on both.
- **The conversation page is the one exception to layout rule 1.** The route says so with `staticData: {fillsWindow: true}`; `AppShell` (Aston's shell) reads it from the matched routes and then sizes its grid to the window (`height: 100dvh`, main row `minmax(0, 1fr)`) instead of `minHeight: 100vh`. Nothing else in the shell changes: the footer stays after the content (under the composer), the header and tab bar stay where they are, and no new sticky bar is added. `docs/ui/layout-rules.md` gets a line naming the exception.
- `/chat/$id` with an ID that isn't a UUID is the not-found page (no request). Its loader prefetches the conversation, so the heading (the focus target after navigating) is there on arrival; errors are left to the page.
- Links: `chatHref(id)` → `/chat/{id}` (`lib/links.ts`, type `ChatHref`, added to `RouterConfig`'s `href` union in `AppShell.tsx`).

### Entry points

- **New chat** (button on `/chat`): a dialog composed of S2 parts. **Find people** (an S2 `SearchField`; Enter chooses the first match), the matches in an S2 `ListView` ("Matching people": name and job line; pressing one chooses them; the signed-in person and anyone chosen are left out), the people chosen as removable tags (S2 `TagGroup`, "People to chat with (N)"), and, once two or more are chosen, **Group name** (S2 `TextField`, optional, up to `CHAT_LIMITS.nameMaxLength`).
  - One person: **Start chat** → `POST /conversations/direct` → their conversation (new or existing).
  - Two or more: **Start group chat** → `POST /conversations {memberIds, name}` → the new group. At most `CHAT_LIMITS.maxMembers - 1` people besides you; the field says so once reached.
  - Refusals show in the dialog (an `InlineAlert`); it stays open.
- **Message** (button on someone's profile, `routes/person.tsx`): for active people other than yourself. `POST /conversations/direct`, then their conversation. While it's on its way the button shows progress; a failure is a toast. (One import and one button: Canopus is changing the same page.)
- **View profile** in a one-to-one's menu goes the other way.

### The conversation page

- **Header:** S2 `Breadcrumbs` (Chat › the conversation, in a "Breadcrumbs" landmark: the way back up, as the playbook's §4.5 has for pages below a section root), then a row: the conversation's initials through Beacon's `Initials` (a one-to-one's person in their colour, a group grey; Canopus's shared person avatar replaces it in one place), the title as the page's `h1` (`conversationTitle` from `@beacon/core`), and under it, in Geist Mono: a one-to-one's job line (`roleLine`) or "Account deactivated"; a group's "N people". A **More actions** menu (S2 `ActionMenu`): **View profile** (one-to-ones), **People** (groups: a dialog, "People (N)", listing everyone from `GET /conversations/{id}/members` in an S2 `ListView`, each linking to their profile, with "Admin", "Deactivated" and their job line) and **Leave conversation…** (groups, `viewer.canLeave`).
- **Leaving:** an S2 `AlertDialog` ("Leave {title}?" / "You'll stop getting its messages, and you can only come back if someone adds you again." / Leave, Cancel), as groups ask → `DELETE /conversations/{id}/members/{me}` → the list opens, the conversation leaves every cache, the badge is checked, and a toast says "You left {title}."
- **Thread:** `ChatThread`, keyed by conversation, `aria-label` "Messages in {title}", `headingLevel` 2; `lastReadMessageId` as below; `onLoadOlder` while the oldest page's `olderCursor` isn't null; `onRetry` for failed messages.
- **Composer:** `ChatComposer`, `aria-label` "Message {title}", `maxLength` `CHAT_LIMITS.messageMaxLength`, `isDisabled` `!viewer.canSend`, `disabledReason` `cannotSendReason(conversation)` from `@beacon/core` (today: a one-to-one whose other person is deactivated: "{Name}'s account is deactivated, so they can't receive messages.").
- **Not available** (404: never a member, left or removed, or a wrong link): "This conversation isn't available" / "You may have left it or been removed, or the link is wrong." / **Go to Chat**. Other failures: "This conversation couldn't be loaded", the reason, **Try again**. Messages that can't be loaded: an inline alert in the thread's place with **Try again**; older messages: an inline alert above the thread with **Try again**.

### Message bodies

- `ChatMessage` from `ConversationMessage`: `{id, authorId: author.id, authorName: author.displayName, text: beaconMarkdownPlainText(parseBeaconMarkdown(body)), sentAt: createdAt, isOwn: author.id === me, status: isOwn ? 'sent' : undefined}`. Each body is parsed once (a `WeakMap` on the message object), not on every render.
- `renderBody` renders the parsed blocks with the posts' `BeaconMarkdown` (AST to React elements). Never raw HTML: a body with `<b>` in it shows the characters.
- Messages on their way come from the outbox: `id` `outbox:{key}`, the reader's own body parsed the same way, `status` `sending` or `failed`.

### The data layer (`lib/chat.ts`, `chat/`)

`chatApi` wraps each Arcturus endpoint through the generated client (`contractData`); sending carries `Idempotency-Key`.

| Query key | What | Notes |
|---|---|---|
| `['chat', 'list']` | `GET /conversations`, infinite (`nextCursor`) | Polled every minute, every 5 minutes while live (`useLivePollInterval`), while `/chat` is open. |
| `['chat', 'conversation', id]` | `GET /conversations/{id}` | Prefetched by the route. |
| `['chat', 'messages', id]` | `GET /conversations/{id}/messages`, infinite: the newest page first, each next page older (`before` = `olderCursor`) | The thread shows the pages reversed, each oldest first. Polled as the list is, while open. |
| `['chat', 'members', id]` | `GET /conversations/{id}/members` | Loaded when People opens. |
| `['chat-outbox', id]` | Local only: the reader's messages on their way or failed | `gcTime` and `staleTime` Infinity (set in `createQueryClient`), outside `['chat']` so invalidating chat never touches it; cleared with everything else at sign-out. |

**The outbox** (`chat/outbox.ts`):
- Sending adds an entry `{key: newIdempotencyKey(), body, createdAt, status: 'sending'}` at once; the thread scrolls to it and shows "Sending…".
- Sends in a conversation go **one after another**, in the order written, so the server numbers them in that order.
- **Sent:** the server's message joins the newest page of `['chat', 'messages', id]` (unless an event put it there first: by ID), the entry goes in the same write, and the list's copy gets it as its last message with `unreadCount` 0 (sending marks read).
- **Failed:** the entry stays, as "Not sent" with **Try again**, and a toast says why: "Your message wasn't sent. {reason}" (offline; "You're sending messages quickly. Try again in N seconds."; the server's field error for a refused body; `forbidden`: "You can't send messages in this conversation."; `not_found`: "This conversation isn't available any more.").
- **Try again** sends the same body with **the same key**, so a message the server did get isn't sent twice. If the server says the key was used for another body (422 on `Idempotency-Key`), it goes once more with a new key, as comments do.
- Requests go through `sendAsMutation`, so a 401 signs the reader out as anywhere else.
- All cache writes go through `writeOverFetches`, so a poll landing just after can't take a message away.

### Realtime (`chat/liveChat.ts`, registered beside `routeLiveEvents` in `LiveUpdates`)

A conversation is **shown** when its messages query has an observer (its page is open) and the tab is visible.

| Event | What the tab does |
|---|---|
| `message.created {conversationId, message}` | **Messages:** if that conversation's messages are cached, the message joins the newest page (once: by ID). **List:** if it's in the cached list, its `lastMessage` (excerpt: `chatExcerpt` in `@beacon/core`, exactly as the server makes it: the body's headings, paragraphs, list items and lines joined with " · ", or with a space after sentence punctuation or a comma, whitespace collapsed, cut at 140 characters with "…" and never after a dangling "·"), `lastActivityAt` and place (first) change; its `unreadCount` goes up by one (to at most 100) for someone else's message while it isn't shown, and to 0 for the reader's own (from another device: sending marks read). Not in the cached list: the list is invalidated. **Badge:** `GET /me/unread-counts` is asked again (gathered over 200 ms) when the count can change: someone else's message in a conversation not shown and not already unread in the cached list, or the reader's own in one that was unread. |
| `conversation.updated {conversationId}` | Invalidates the conversation, its members and the list, spread over up to 5 s (it reaches every member's tabs). Only what's on screen refetches. |
| `conversation.membership.changed {conversationId, role}` | `role` set (added, made admin or member): invalidates the list and the conversation (200 ms). `null` (left or removed): it goes from the cached list, its cached conversation, messages and members are dropped (refetched, and shown as not available, if its page is open), and the badge is asked again. |
| `resync` | Invalidates `['chat']` (the unread counts are invalidated by Alioth's routing already). |

- **Bundle:** the routing lives in the app frame, but the Markdown parser it needs for excerpts (117 KB) doesn't: `chat/body.ts` is loaded when a message first arrives. The chat routing adds about 2 KB to the frame.

### Marking read (`chat/useMarkRead.ts`)

- While a conversation is shown, whenever its newest message from the server is from someone else and isn't known to be read (the conversation's `lastReadMessageId` when it loaded, or the last one marked here), it's marked read: `POST /conversations/{id}/read {upTo: newest}`.
- **At most once a second per conversation:** the first goes at once, later ones wait for the second to be up and then send the newest ID then. Leaving the page sends a waiting one at once, so the list it returns to is right.
- The answer (`UnreadCounts`) is written to the badge's query; the list's and the conversation's copies get `unreadCount` 0 and the new `lastReadMessageId`. Failures are silent: the next message or visit marks it again.
- A hidden tab marks nothing; coming back to it marks what arrived.

### The unread line

`lastReadMessageId` for `ChatThread` is captured once, when the conversation's messages first load: the conversation's `lastReadMessageId` if its `unreadCount` was above 0 then, otherwise `undefined` (so messages arriving while it's open don't draw a line). It doesn't move while the page stays open, even as messages are marked read.

### The badge

The Chat tab and side navigation item already show `UnreadCounts.chat` (Aston's shell, from `LiveUnreadCounts`), which Arcturus now counts. Atria keeps it current: marking read writes the server's counts, and `message.created` asks again as above.

### Accessibility (WCAG 2.2 AA)

- The list is an S2 `ListView`: one tab stop, arrow keys between rows, Enter opens; each row reads "Design team, 3 unread, 5 minutes ago. Ben Carter: …" (the block).
- The conversation's title is the page's `h1`, focused after navigating (as every page). The thread is a labelled, focusable region that keyboard users can scroll; day separators and "Unread messages" are headings; others' new messages are announced once through the shared announcer (the block). The composer is labelled "Message {title}", Enter sends and Shift+Enter adds a line; a disabled composer says why, tied to the field.
- The breadcrumbs (a "Breadcrumbs" landmark), the menu and every dialog control have names; dialogs trap and return focus (S2). A failed message's **Try again** is described by the message it retries.
- Sizes and fonts as everywhere: metadata in Geist Mono at 12px, targets at least 24 px.

### Copy (shared with Avior where it applies)

Every user-facing string is listed in the branch's report, so Aston can reconcile web and mobile. Sentence case, no "please", errors say what happened and what to do (Spectrum's writing guidelines, `docs/ui/spectrum-playbook.md` §2.8). The composer's disabled reason and conversation titles come from `@beacon/core`, so both apps say the same.

### Spectrum (S2 first)

**S2 components used:** `Button` (New chat, Message, Show more, Try again), `LinkButton` (Go to Chat), `Breadcrumbs`/`Breadcrumb` (the way back to Chat), `ActionMenu` and `MenuItem` (More actions), `Dialog`, `DialogContainer`, `AlertDialog` (leaving), `SearchField`, `ListView`/`ListViewItem` (matching people; a group's people), `TagGroup`/`Tag` (people chosen), `TextField` (group name), `InlineAlert`, `IllustratedMessage`, `ProgressCircle`, `Toast` (through `lib/toast.ts`), `Heading`, `Text`; S2 workflow icons (`New`, `Chat`, `User`, `UserGroup`, `Leave`). The list is Aston's `ConversationList`, on S2's `ListView`.

**Custom pieces, and the S2 they don't fit:**

| Piece | S2 considered | Why it doesn't fit |
|---|---|---|
| The conversation page's column (`routes/chat-conversation.tsx`) | `PageLayout`-style pages | S2 has no layout for a page that fills the window (its guidance has pages scroll as one unit; a chat is the exception). A flex column (style macro) shares the window's height between the header, the thread and the composer. |
| The conversation header (`chat/ConversationHeader.tsx`) | A page header to take whole | None in S2; composed of S2 `Breadcrumbs`, `Heading`, `ActionMenu`, `Dialog`, `AlertDialog`, `ListView`, with `Initials`, laid out with the macro. |
| The people picker (`chat/NewChatDialog.tsx`) | `ComboBox` (the playbook's A12 suggestion), `Picker` | `ComboBox` picks one value and always allows an empty collection (S2 1.9.0 sets `allowsEmptyCollection`), so clearing it after each choice reopens an empty "No results" list that hides the rest of the dialog from screen readers; `Picker` can't search. Composed of `SearchField` + `ListView` + `TagGroup`, all S2. |
| The unread line in `ChatThread` (Aston's block) | `Divider` | S2's `Divider` draws an `<hr>`, which can't go inside the heading screen readers jump to; the same rule in S2's Divider tokens (2px, `gray-200`), words in Geist Mono `neutral-subdued` (neutral, per the playbook's A19). |
| The thread and composer | (Aston's blocks) | Their S2 gaps are documented in `apps/web/src/ui/chat/`: no chat message list or growing message field in S2. |
| Message bodies | — | The posts' `BeaconMarkdown` renderer (S2 `Link` for links and mentions). |

Each custom piece starts with a comment naming its S2 gap, what it composes, its tokens, its behaviour and its exit (the playbook's §5.2).

Avatars: every initials circle goes through `Initials` (the header) or the blocks (`ConversationList`, `ChatThread`), so Canopus's shared person avatar can replace them at once.

---

## Tests (Vitest, `--maxWorkers=2`)

- **`lib/chat.test.ts`:** each call's method, path, query and body; the `Idempotency-Key` header; the keys.
- **`chat/conversationItem.test.ts`:** title, a one-to-one's colour, "You: " and group author prefixes, the href.
- **`chat/messages.test.ts`:** server messages and outbox entries into `ChatMessage`s, pages reversed, the outbox after them, bodies parsed once.
- **`chat/outbox.test.ts`:** optimistic entry, order within a conversation, sent (joins the messages once, even after the event), failed (kept, toast with the reason, 429's wait), retry with the same key, a reused key once with a new one, a 401 signing out.
- **`chat/liveChat.test.ts`:** each event's cache changes; unread counting only for conversations not shown (hidden tab counts as not shown); the badge asked only when it can change; membership loss drops caches; resync.
- **`chat/useMarkRead.test.tsx`:** once a second per conversation, the newest ID, flushed on leaving, nothing while hidden, nothing for the reader's own newest message, counts written.
- **`routes/chat.test.tsx`:** the list (rows, order, unread, "99+"), empty and error states, Show more, the Chat badge; New chat: one person opens their one-to-one, two or more make a group with a name, Enter chooses the first match, the signed-in person and those chosen aren't offered, refusals show in the dialog.
- **`routes/chat-conversation.test.tsx`:** messages with Markdown (and no raw HTML), the unread line, older pages, sending (Sending…, then Sent), failure and retry, a live message appears and is announced, marking read, the deactivated person's composer, the not-available state, People and Leave.
- **`routes/person.test.tsx`:** Message opens the one-to-one; not on your own or a deactivated person's profile.
- **`app/AppShell.test.tsx` / `router.test.tsx`:** the conversation page fills the window (`data-fills-window`), other pages don't.

## Accepted limits

- An own message's event can arrive a moment before the send's answer: both show for that moment, then one.
- Unsent messages are lost on reload or sign-out.
- A conversation opened with no read marker (`lastReadMessageId` null) and unread messages opens at the latest message with no line.
- The list's excerpt for a live message is computed in the browser with `chatExcerpt`, the server's rules exactly (both run `contracts/beacon-markdown/excerpts.json`). It can still differ, until the next refetch brings the server's, for a body the two Markdown parsers read differently (the known differences in `contracts/beacon-markdown/README.md`).
- No screenshots: the dev browser was down. The conversation page's height (the shell change) needs checking at 390, 768 and 1280, light and dark, before release.

## Changelog (`[Unreleased]`)

> Chat on the web: your conversations, live, with unread counts on the Chat tab.
> ### Added
> - Chat on the web: …

## Follow-ups

- Group management on web (rename, add, remove, roles), on the same API.
- Side by side from 1024 px, once `ConversationList` has a selected row.
- Keep unsent messages across reloads, as posts do (`lib/unsent.ts`).
- Betelgeuse: typing, "Seen", presence and `conversation.read`, through the blocks' props already there.
