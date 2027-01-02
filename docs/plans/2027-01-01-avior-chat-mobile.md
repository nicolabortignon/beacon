# Avior: chat on mobile

> **For Claude:** one track (`feature/avior-chat-mobile`, from `develop` with `feature/avior-chat-blocks` and `feature/arcturus-chat-server` merged in), test-first with Vitest (`--maxWorkers=2`). Mobile only: no server, contract, `packages/api`, `packages/core` or `packages/realtime` changes. It builds on Arcturus (`docs/plans/2027-01-01-arcturus-chat-server.md`), Alkaid's connection (`docs/plans/2027-01-01-alkaid-live-mobile.md`) and Aston's native blocks (`ChatThread`, `ChatComposer`, `ConversationListItem`, `tabBarBadgeOptions`). **Atria** (web) is built from the same server plan in parallel: behaviour and copy match where they apply.

**Goal:** people read and write their one-to-one and group conversations in the mobile app. The Chat tab lists them with unread counts and carries a badge; a conversation opens at its first unread message, takes new messages live, loads older ones, and sends through an outbox that shows `Sending…` and `Not sent` with "Try again". A one-to-one starts from a profile's "Message" button or the "New chat" screen, which also makes groups.

**Feature:** F23 (messaging) and F24's per-conversation unread count in `docs/research/workplace-features.md`; queue row 20 in the design doc (§10).

**Not in this release (and why):**
- **Managing groups** (rename, add and remove people, change roles). Deferred to a follow-up slice: it's a set of screens with its own states and errors (`last_admin`, roles, the people picker again) that the core loop doesn't need, and the server's events already keep the list right when someone else changes a group. **What does ship:** a group's people (read-only, admins marked) and **Leave conversation**, so nobody is stuck in a group they don't want.
- An outbox that survives the app being closed (see "Outbox").
- Typing, "Seen", presence and unread counts kept in step across devices (Betelgeuse); attachments, reactions, replies, edit and delete (Bellatrix); push (Denebola); search in chats.

---

## Contracts

### Screens

| Route | What |
|---|---|
| `(tabs)/chat` | Replaces "Chat is on its way". The person's conversations, latest activity first, 20 at a time (more at the end of the list), pull to refresh. Each row is `ConversationListItem`: the title (`conversationTitle` from `@beacon/core`), the other person's initials colour in a one-to-one (grey for groups), the last message's excerpt, how long ago, and the unread count ("99+" at 100). The excerpt starts "You: " for your own message, and the author's name in a group ("Ada Lovelace: see you at 3"), as the web's list does. A "New chat" button in the title row. Empty: "No conversations yet", with a "New chat" button. |
| Tab badge | `tabBarBadgeOptions(theme, 'Chat', counts.chat, …)` from the shared unread counts (`notificationsStore`), as Notifications does: "Chat, 3 unread". |
| `chat/[id]` | A conversation: native header titled with its name, `ChatThread` over `ChatComposer`, clear of the keyboard and the home indicator. A "More actions" button in the header opens the action sheet, as the web's menu: "View profile" in a one-to-one; "People" and "Leave conversation" in a group. Opens at the "Unread messages" line: `lastReadMessageId` is captured once, when the conversation first loads, and only when `unreadCount > 0` then (otherwise `undefined`). An empty conversation says "No messages yet". A conversation that isn't there (`404`) says "This conversation isn’t available" with "Go to Chat"; any other failure, "This conversation couldn’t be loaded" with "Try again". |
| `chat/new` | "New chat", in the web dialog's words: "Find people" in the directory, choose them (selectable rows; yourself left out), those chosen shown as removable tags. One chosen: "Start chat" opens the one-to-one (`POST /conversations/direct`). Two or more: "Group name (optional)" appears (80 characters) and "Start group chat" makes the group (`POST /conversations`). Up to 249 others. The conversation replaces the screen, so Back goes to the list. |
| `chat/[id]/people` | "People": everyone in a group (`GET /conversations/{id}/members`, admins first), marked "Admin", "Deactivated" and "You", each opening their profile. "Leave conversation" (the header menu, when `viewer.canLeave`) asks first, in the web's words ("Leave this conversation?" / "You’ll stop getting its messages, and you can only come back if someone adds you again."), then says "You left {title}." and goes back to the list. |
| `people/[id]` | A "Message" button on an active colleague's profile (not your own): starts or opens the one-to-one and pushes `chat/[id]`. |

### Data layer (`apps/mobile/src/lib/chat/`)

- **`chatApi.ts`:** typed calls through `contractPath` for every endpoint used: list, get, start direct, create, members, leave (`DELETE …/members/{me}`), messages (`before`), send (with `Idempotency-Key`), mark read. Every answer parsed; a malformed conversation or message in a list is dropped, not fatal.
- **`model.ts` (pure):** a conversation's row; a `ConversationMessage` as the block's `ChatMessage` (`text` from `beaconMarkdownPlainText(parseBeaconMarkdown(body))`, `isOwn`, `status: 'sent'` for own messages); the thread's messages with the outbox's after them; merging a checked newest page into what's loaded.
- **`conversations.ts`:** one store for the list (the app's shared stores are `notificationsStore` and `announcementsStore`), read by the Chat tab through `useSyncExternalStore`, changed by the realtime routing whether the tab has been opened or not. Its reducer takes pages (the `pagedList` rules), a quietly checked first page (new and moved conversations on top; those further down kept when the page reaches them, as the notifications list does), a message (the conversation moves to the top with its new preview; `unreadCount + 1`, at most 100, for someone else's message in a conversation that isn't on screen), read, a conversation fetched (put in its place by `lastActivityAt`) and removed. An empty one-to-one is never added (the server lists it from its first message).
- **Outbox (`outbox.ts`):** one store for the app. Sending adds a message `sending` with a new `Idempotency-Key` (`newIdempotencyKey`), shown at once at the end of the thread. Each conversation sends one message at a time, in order. Success: the server's message takes its place (the block's `appendsOwnMessage` and `newMessageAnnouncement` already allow for the id changing). Failure: `failed`, "Not sent" and "Try again", which sends again **with the same key**, so a send that did reach the server comes back as that message (`200`), not a second one; a key the server turns down (`422` on `Idempotency-Key`) gets one more try with a new key, as comments do. Every failure is read out, "Your message wasn’t sent." and why, in the web toast's words; those the server gave a reason for (`403`, `404`, `422` on the body) are also shown in an alert, and "Try again" then offers "Try again" and "Delete message". A `403` also fetches the conversation again, so the composer shows why. **Kept across app restarts: no.** It isn't cheap and safe here: the keychain (the app's only encrypted storage) isn't meant for 4,000-character values, and a plain file would keep message text outside the session's protection and past signing out unless carefully cleaned. The outbox lives as long as the app does, across screens and the background; signing out clears it, and answers that arrive after are ignored.
- **Older pages:** `ChatThread.onLoadOlder` while `olderCursor` isn't `null`, one at a time; a failure shows "Older messages couldn’t be loaded" above the thread with "Try again", as on the web.
- **Fallback checks:** an open conversation checks its newest page every 15 seconds while the stream isn't live (every 5 minutes while it is, as `useLivePollInterval` stretches every check), when the app comes back to the foreground, and on `resync`. The Chat tab checks its first page when it comes into view, on return to the foreground, on `resync`, and every minute (5 while live) while in view.

### Realtime (`lib/chat/routing.ts`, started next to `routeLiveEvents` in `useLiveConnection`)

| Event | What the app does |
|---|---|
| `message.created` | An open conversation adds the message at the end (by `message.id`, so the reader's own, already shown from the outbox or arriving from another device, appears once). The list's store moves the conversation to the top with the new preview. **Unread, for a conversation not on screen:** someone else's message adds one to its `unreadCount`; the badge's `chat` count goes up by one locally when that conversation had nothing unread (stays when it had), and is fetched again (`GET /me/unread-counts`, after up to 5 s, gathered) when the list doesn't know the conversation. **On screen:** nothing is counted; the screen marks it read (below), and that answer carries the counts. The reader's own message from another device marks the conversation read in the list (sending marks read) and fetches the counts if it had unread messages. A conversation the list doesn't know is fetched (`GET /conversations/{id}`, after up to 200 ms) and added. |
| `conversation.updated` | Fetched again, after up to 5 s (it reaches every member), if the list has it or it's open: the list row and the open screen's title, composer and header take it. |
| `conversation.membership.changed` | `role: null`: it leaves the list, the counts are fetched again, and an open screen disables its composer with "You’re no longer in this conversation." (read out). Otherwise it's fetched (after up to 200 ms) and added or replaced. |
| `resync` | The list checks its first page; an open conversation fetches itself and its newest page and merges them. (`routeLiveEvents` already fetches the counts.) |

**On screen** means its screen is focused: `chat/[id]` holds its id in an `openConversations` registry (like `postHolders`) while focused.

### Marking read

- When a conversation opens with unread messages, and whenever a newer message is shown while it's on screen and the app is in the foreground: `POST /conversations/{id}/read {upTo}`, `upTo` the newest message shown from the server.
- **At most once a second per conversation:** the first goes at once; later ones wait for the second to end and send the newest `upTo` then. Nothing is sent for a message already marked.
- The answer's counts go to the badge (`notificationsStore.setCounts` with a mutation token, so an older answer can't undo a newer one); the list row shows 0 at once.
- Back in the foreground with the conversation open, what arrived meanwhile is marked then.

### Message bodies

Rendered through the app's `BeaconMarkdown` (`renderBody`), parsed once per message, with links opening the system browser, mentions opening profiles and hashtags their feeds, as in posts. Never HTML. The block's `text` (labels, announcements) is the plain text.

### Composer

`maxLength` = `CHAT_LIMITS.messageMaxLength` (4,000; the field counts UTF-16 units, the server code points, so the app is never more lenient). `isDisabled` = `!viewer.canSend`, or removed from it while open. `disabledReason` = `cannotSendReason(conversation)` from `@beacon/core` (the deactivated one-to-one: "Ada Lovelace's account is deactivated, so they can't receive messages."), or "You’re no longer in this conversation.". Its accessible name is "Message" and the conversation's title.

### Spectrum

Rule 11: Spectrum 2 first, through `packages/ui-native`.

| Need | What's used |
|---|---|
| The list's rows | `ConversationListItem` (Aston's block: S2 list view row with `Avatar`, `NotificationBadge`). |
| The thread and composer | `ChatThread` and `ChatComposer` (Aston's blocks), `ProgressCircle` for older pages. |
| Tab badge | `tabBarBadgeOptions` (S2 notification badge). |
| Buttons | `Button` (`accent` for "Message", the profile's one high-emphasis action), `ActionButton` (quiet icon buttons: "New chat", "More actions"), the app's `HeaderButton` for "Start chat". |
| Menus | The app's action sheet (ui-native `ActionSheet`, a `Tray`): S2's action menu becomes a tray on mobile. |
| Confirmation | The platform's alert (S2's alert dialog), as the app's other destructive confirmations. |
| Choosing people | `SearchField`; **`ListItem` with `selected`** (new: S2 list view with multiple selection, a checkbox at the row's start, `role="checkbox"`); **`Tag`** (new: S2's removable tag in a wrapping row, a tag group); `TextField` for the group name. |
| States | `InlineAlert` (errors, older pages), `ProgressCircle` (loading), the app's `EmptyState`, `ErrorNotice`. |
| People | `ListGroup`, `ListItem`, `Avatar` (every person's initials go through `Avatar`, so Canopus's photos can replace them in one place). |

**Added to ui-native** (small, tested): `ListItem`'s `selected` and `disabled` (with `CheckboxBox` shared with `Checkbox`, and `listItemAccessibility` in the model), and `Tag` (`tagModel.ts`).

**Custom pieces:** `components/chat/ChatBody.tsx` renders a message's Beacon Markdown with the app's `BeaconMarkdown` (as posts and comments do); S2 has no rich-text renderer, and this is the body slot the block asks for (`renderBody`). Nothing else on these screens is custom.

**Copy:** sentence case, the web's words wherever both apps say the same thing (listed in the report).

### Errors

Arcturus adds **no new error codes**: `KNOWN_CODES` already lists every code in `ApiErrorCode` (its `Record` type would fail `typecheck` otherwise), `last_admin` included. Failures use `apiErrorMessage`, with chat-specific words for sending (above), opening (`404`) and leaving.

### Accessibility

- **VoiceOver and TalkBack:** each conversation row is one button with its whole label ("Design team, 3 unread, 5 minutes ago. Ada Lovelace: see you at 3"); the tab says its count; the thread reads oldest first, each message one element ("Ada Lovelace, 14:05: …"), day separators and the unread line as headings; new messages from others are announced (queued); a failed send is announced ("Your message wasn’t sent." and why); "Try again" is its own button; the composer's hint says the disabled reason or characters left. The picker's rows are checkboxes with their state, and each chosen person's tag is a button, "Remove Ada Lovelace"; being removed from an open conversation is announced.
- **Touch targets:** every control is at least the platform's (44 pt, 48 dp): the blocks' rows, Send and "Try again", header buttons, picker rows and tags (whose touch area reaches past their 30 pt height).
- Dynamic type: text scales; the badge keeps its fixed size, as the platforms' own do.

## Tests (Vitest)

- `chatApi.test.ts`: paths, query, `Idempotency-Key`, bodies; parsing (malformed items dropped, malformed pages rejected).
- `model.test.ts`: rows (titles, avatar ids, "You: " and author prefixes), each message converted once, messages for the blocks (plain text from Markdown, own status), pending after server messages and deduplicated, merging a checked newest page (overlap, gap, nothing older, live messages kept).
- `conversations.test.ts`: the reducer's pages, checks, messages (move to top, unread rules, cap at 100, empty one-to-ones), read, fetched, removed; the store's snapshot and clearing.
- `outbox.test.ts`: order per conversation, success replacing the pending message, retry with the same key, a rejected key, retryable and explained failures, delete, clearing on sign-out and late answers ignored.
- `readMarker.test.ts`: at most once a second, the newest `upTo`, nothing twice, again after a failure.
- `newChat.test.ts`: choosing up to 249 people, the button's and helper's words, one-to-one or group, the server's words about the name.
- `routing.test.ts` (a real client over fake sockets, fake timers): each event's store changes, signals and fetches; unread for conversations on and off screen; the badge counted locally or fetched; membership; resync.
- `useConversations.test.ts`, `useConversation.test.ts` (against `fakeServer`): first load, older pages, live messages, the outbox merged in, marking read, removal, resync, fallback checks, `lastReadMessageId` captured once.
- ui-native: `listItemAccessibility` (selectable rows) and `tagModel` (colours, label, touch area).
- Root `npm run typecheck`; `npm test -w @beacon/mobile` and `-w @beacon/ui-native`.

## Changelog

> Chat in the mobile app: your conversations in the Chat tab, live, with unread counts.
>
> ### Added
> - Chat in the mobile app: the Chat tab lists your one-to-one and group conversations, latest first, with unread counts and a badge on the tab; a conversation opens at its first unread message, takes new messages as they're sent, loads older ones as you scroll up, and renders Beacon Markdown. Messages show "Sending…" until they're sent and "Not sent" with "Try again" if they couldn't be, and are never sent twice. Start a one-to-one with "Message" on a colleague's profile, or a one-to-one or group from "New chat"; see a group's people and leave it.

## Accepted limits

- **Links in messages and screen readers:** the block makes each message one element (its label is the plain text), so VoiceOver and TalkBack users can't reach a link or mention inside a bubble. A follow-up for the block: expose them as custom actions ("Open link").
- A conversation opened with unread messages but no read marker (`lastReadMessageId` null: someone added to a group) opens at the latest message with no line, as on the web.
- An own message's event can arrive before the send's answer; the thread matches by ID, so it shows once.
- Unsent messages are lost when the app is closed or the person signs out.
- The list's excerpt for a live message is worked out on the phone (the server's rules) until the next check brings the server's.
- Reading on another device doesn't clear this phone's badge until its next check (Betelgeuse's `conversation.read`).

## Follow-ups

- Group management (rename, add, remove, roles), on the same API, with Atria's.
- Links and mentions in messages reachable with screen readers (the block).
- Betelgeuse: typing, "Seen", presence and `conversation.read`, through the blocks' props already there.
