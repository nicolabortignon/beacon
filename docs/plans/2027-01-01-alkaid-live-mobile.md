# Alkaid: live updates on mobile

> **For Claude:** one track (`feature/alkaid-live-mobile`, from `develop`), test-first with Vitest and a fake WebSocket (`apps/mobile/src/test/fakeRealtime.ts`). Mobile only: no server changes, and `@beacon/realtime` is used as it is. It builds on Aldebaran's stream (`docs/plans/2027-01-01-aldebaran-realtime.md`) and follows Alioth, the web version (`docs/plans/2027-01-01-alioth-live-web.md`).

**Goal:** what people look at in the mobile app changes as it happens, as on the web. Counts on posts and comments change in place, new comments join an open post, others' edits and deletions show, notifications and pinned announcements arrive at once, and new posts wait behind an "N new posts" notice at the top of the feed. The checks every minute stay, slowed down, as a fallback.

**Feature:** F27 in `docs/research/workplace-features.md`, queue row 10 in the design doc (§10).

**Not in this release:** a connection status indicator, push notifications (post-MVP), live chat, typing and presence (Arcturus, Avior, Betelgeuse), and refreshing every loaded page of a feed in place after `resync` (see Accepted limits).

---

## Contracts

### `@beacon/realtime` in React Native

No change was needed:
- **Token auth.** The client's default socket factory passes `{headers}` as the WebSocket's third argument, which React Native's `WebSocket` takes. The token goes in `Authorization: Bearer`, never in the URL. The server reads the bearer before any cookie, and exempts bearer handshakes from its `Origin` check.
- **URLs.** `realtimeUrl` sets `protocol`, `pathname` and `search` on a `URL`. React Native's own `URL` has no setters, but Expo's runtime (`expo/src/winter`, loaded by `expo-router/entry`) installs a WHATWG `URL` that has them.
- `reportError` is missing in React Native; the client falls back to `console.error`.

### The connection (`apps/mobile/src/lib/live/`)

| What | Contract |
|---|---|
| **Where it's mounted** | `LiveUpdates` in `app/_layout.tsx`, inside `SessionProvider` and around every screen. |
| **Starting and stopping** | One client per signed-in person and server, once the server has confirmed who (`session.user`). Signing out closes it. A different person, token or server gets a new client: a new socket, with no `?cursor=`. Never more than one socket of the five each person may have. |
| **Auth** | `{kind: 'bearer', token}`, the token read from the API client's `Authorization` header (`sessionToken`). |
| **Background** (`keepConnected.ts`) | `BACKGROUND_PAUSE_MS` (30 s) after the app goes to the background, the connection stops; back in the foreground it starts again from its cursor. If the system kept the app suspended past the pause (no timer ran), a new socket starts from the cursor, since the old one may be dead. A connection waiting out its backoff tries at once on return. `inactive` (the app switcher, a system alert) changes nothing. Within the server's 10-minute window the stream replays what was missed; after it, `resync`. |
| **Backoff** | `@beacon/realtime`'s: 1 s doubling to 30 s with full jitter, reset on `ready`; its watchdog reconnects after 60 s of silence. A refused handshake (`429` at the 5-socket cap, `503`) just backs off. |
| **4001** | The session is checked (`GET /auth/session`), once each time the app is in the foreground. A `401` signs the person out through the API client, which ends the connection. If it's fine, the stream starts again, once; confirmed while in the background, it waits for the foreground. |
| **For screens** | `useLiveStatus()`, `useIsLive()`, `useLivePollInterval(ms)` and `useLiveSignal(handler)`, from `lib/live/context.ts`. |

### Fallback polls

While the stream is `open`, `useLivePollInterval(ms)` stretches a check to at least `LIVE_FALLBACK_POLL_MS` (5 minutes). Otherwise it runs every minute, as before. Checks on focus and on return to the foreground are unchanged.

| Check | Every minute, or while live |
|---|---|
| New posts (`useFeed`: Home, groups, hashtags) | 60 s, or 5 min |
| An open post's comments (`useCommentThread`) | 60 s, or 5 min |
| Unread counts (`useUnreadCountsUpdates`) | 60 s, or 5 min |
| Pending announcements (`usePendingAnnouncementsUpdates`) | 60 s, or 5 min |

### Event routing (`lib/live/routing.ts`)

Mobile has no shared cache: each screen holds its own data. The routing sets counts through **live signals** (`lib/live/signals.ts`), which feeds, a post's screen and its comments apply to their own copies (`lib/live/screens.ts` maps each signal to a screen's action), and invalidates the stores. Spread waits are the web's (`LIVE_REFETCH_SPREAD_MS`: 10 s for new posts, 5 s for content, 200 ms for the reader's own events), and events arriving during a wait share it.

| Event | What the app does |
|---|---|
| `post.created` | Ignored for the reader's own posts. Otherwise, after the spread wait, the home feed (unless the reader's groups are known and lack the group), the group's feed and every hashtag feed look for new posts, if they're on screen; others look when they're next shown. The reader's groups are fetched once, the first time they're needed, then kept up to date from `membership.changed`. |
| `post.updated` | If a screen holds the post (feeds and post screens register in `postHolders`), it's fetched once after the spread wait and every copy is replaced where it is, with any counts that arrived while it was on its way. A newer fetch of the same post calls off an older one. A pin or unpin changes the label, not the place. |
| `post.deleted` | It goes from every feed, the posts waiting behind the notice included. A post's screen says "This post was deleted" (read out if it's the screen in view) instead of leaving under the reader. |
| `comment.created` | Sets the post's `commentCount` everywhere. After the spread wait, an open post looks at its newest comments (new ones join the end, threads' reply counts change), and an open thread of replies is fetched again from the first (to the end if it was all loaded). Nothing is fetched for a comment already listed, or the reader's own on its way. |
| `comment.updated` | An open post fetches the pages back to the comment (at most 5), or its thread of replies. |
| `comment.deleted` | Sets `commentCount`; an open post removes the comment (the same event twice counts once), unless the reader is deleting it here. |
| `reactions.changed` | Sets the counts and total of the post's or comment's reactions, keeping the reader's own. |
| `poll.changed` | Sets each option's votes, the voters and `closedAt`, keeping the reader's votes. |
| `seen.changed` | Sets `seenCount`. |
| `membership.changed` | With `role: null`, the group's posts leave Home and hashtag feeds, and a post of that group on screen loads again. Joined: Home looks for new posts. The groups tab and the group's screen load again. |
| `notification.created` | `notificationsStore.invalidate()`: the unread counts, and the list if it's open. |
| `announcement.published`, `.ended` | `announcementsStore.invalidate()`: Home's pinned announcements, the list of announcements, and a report on screen. |
| `announcement.acknowledged` | The same, after 200 ms. |
| `resync` | Feeds on screen look at their first page, open posts at their comments back to the oldest loaded (5 pages at most) and at open threads, post screens load their post again, the stores are invalidated, and the reader's groups are forgotten. A feed or thread that began fetching in the last `RESYNC_FRESH_MS` (5 s) doesn't ask again: coming back to the foreground checks at once, and the stream resyncs a moment later. |

**While an acknowledgement is on its way,** announcement invalidations are left out. Its banner stays, showing progress, and the acknowledgement checks the list again when it settles.

**Live changes over fetches in flight.** A feed, a thread and a post's screen each note the live changes made while one of their requests is out, and make them again once it answers, since its copy may be older. Events are absolute and come in order, so making one again is safe. A post deleted while its screen is loading stays deleted, and a newer load calls off an older one.

**Nothing live is dropped mid-request.** A check for new posts, or a look at an open post's comments, that a next page (or "View earlier comments") gets in the way of, or calls off, runs once that has come. Edited comments still to be found are kept until a look has found them. A next page doesn't count as a fresh look for resync. A membership change that arrives while the reader's groups are loading is applied to them once they have.

**The reader's own changes** (`lib/live/localChanges.ts`). Sending a comment, deleting one, and setting a reaction count as local changes until they settle; they change counts relatively ("one more"). While one is on its way, events for the same post's comment count, or the same reaction, aren't written. The last is kept and written once the change has settled: events come in the order the server made the changes, so it's the newest known, and if the reader's own change has an event still to come, that follows. (The web compares and refetches instead; mobile has no cache to compare against.) A comment the reader is deleting here is left to the deletion.

### The new-posts notice (`components/FeedList.tsx`, `lib/feed.ts`)

- **Label:** "N new posts" ("1 new post"): the posts held behind it that the feed doesn't show. When a whole page of them came with more beyond, "20+ new posts".
- **Placement:** floating at the top of the feed, as the "New posts" button was, never moving the posts under the reader. Home, groups and hashtags.
- **Pressing it:** the feed goes back to its first page, with the new posts, scrolls to the top, and screen readers move to the first post that wasn't shown before, past any pinned posts (`Feed.focusPostId`; `PostCard` focuses its author link).
- **Screen readers:** told once per burst, when it appears ("3 new posts are available. The button at the top of the feed shows them."), since the button comes after the list's rows. More arriving while it's showing only change its count, and the feed remembers, so drawing the button again (a group's Posts tab) doesn't repeat it. With no post to move to, they hear "Showing the newest posts." instead; the move is given up if the post's card hasn't taken focus within 3 s.

### Load

- **Counts** (`reactions.changed`, `seen.changed`, `poll.changed`, comment counts) cost no requests.
- **Group-wide fetches** go only from devices showing what changed, after a random part of the spread wait.
- **The reader's groups:** one request per sign-in, when a post first needs it.
- **Background:** a phone gives its socket up 30 s after leaving the screen, so it doesn't hold one of the person's five.

## Tests

- **`live/routing.test.ts`** (a real client over fake sockets, fake timers): each event's signals and store calls; a burst gives one look; the reader's own posts; the home feed's group filter; edited posts fetched only when held; counts held during the reader's own changes and set after; deletions left to the reader's own; announcements, and none while acknowledging; resync; stopping.
- **`live/screens.test.ts`:** each screen's step for each signal; what an open thread looks at.
- **`live/keepConnected.test.ts`:** the 30 s pause and resume from the cursor, a short look away, a long suspension, trying at once on return, no start after 4001, launched in the background.
- **`live/useLiveConnection.test.ts`:** one socket with the bearer token, none while signed out, closed on sign-out, afresh for another person, events routed, 4001 with a fine or an ended session.
- **`useFeed`, `useCommentThread`, `useReaction`, `useUnreadCounts`, `usePendingAnnouncements`:** live counts over a check in flight, edits and deletions, new posts and the notice's focus, resync, reply threads, edited comments on earlier pages, local changes, and the 5-minute polls while live.
- **`feed.test.ts`, `thread.test.ts`:** the new reducer actions, the notice's label and announcement, and the first new post.

## Accepted limits

- **Before the first `ready`:** events between a screen's first load and the stream's first `ready` can't be replayed; the fallback poll or the next focus catches them.
- **Resync on feeds:** a feed on screen looks at its first page (new posts, edits and deletions within it), not every loaded page as the web does. Posts further down catch up when they're next refreshed. After a long time away this is what returning to the foreground always did. An open post looks back over its loaded comments for edits and counts, but comments deleted meanwhile further down stay until it's refreshed.
- **Focus on live deletions:** a post or comment someone else deletes goes without the app moving screen-reader focus (the web moves it to the next one); VoiceOver and TalkBack move on by themselves.
- **Background:** iOS suspends the app soon after it leaves the screen, so the 30 s pause may run only on return; the connection then starts afresh from its cursor. No live updates arrive in the background (push is post-MVP).
- **Hashtag feeds:** those on screen look on every new post, as the event doesn't carry hashtags.
- **Own changes that fail:** the last event is written once the change settles, so the count is the server's either way.
- **Reply counts on closed threads:** a reply deleted by someone else changes the "View N replies" label only when the comment is on the newest page, or when the thread is next loaded.

## Follow-ups

- Refresh every loaded page of a feed in place after `resync`, if readers scroll far enough for it to matter.
- Push notifications for the background (post-MVP, with Entra and email).
