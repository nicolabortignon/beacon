# Alioth: live updates on the web

> **For Claude:** one track (`feature/alioth-live-web`, from `develop`), test-first with Vitest and a fake WebSocket (`apps/web/src/test/fakeWebSocket.ts`, installed for every test). Web only: no server changes. It builds on Aldebaran's stream (`docs/plans/2027-01-01-aldebaran-realtime.md`) and its client, `@beacon/realtime`. Alkaid does the same for mobile.

**Goal:** what people look at on the web changes as it happens. Counts on posts and comments change in place, new comments join an open thread, and company announcements are pinned as they're published. New posts are announced at the top of the feed but never slipped in under the reader. The checks every minute stay, slowed down, as a fallback.

**Feature:** F27 in `docs/research/workplace-features.md`, queue row 9 in the design doc (§10).

**Not in this release:** a connection status indicator (the design doesn't ask for one; while the stream isn't live the app behaves as before), sharing one connection across tabs, live chat, typing and presence (Arcturus, Betelgeuse), and mobile (Alkaid).

---

## Contracts

### The connection (`apps/web/src/live/LiveUpdates.tsx`)

| What | Contract |
|---|---|
| **Where it's mounted** | `SignedInShell` in `router.tsx`, around Alphard's `LiveUnreadCounts`: one connection per signed-in tab. |
| **Server** | `createRealtimeClient({baseUrl: window.location.origin, auth: {kind: 'cookie'}})`: the page's own server, with the session cookie. Nothing goes to a third party. The Vite dev server proxies `/api` with `ws: true`. |
| **Starting and stopping** | It connects once someone is signed in, and stops when the app frame goes (signing out, or a 401 anywhere, which signs the reader out). A different person signed in gets a new client: a new socket, with no `?cursor=`. |
| **Resuming** | `@beacon/realtime` keeps the last message's `id` and reconnects with `?cursor=`, backing off from 1 s to 30 s with full jitter. The browser's `online` event has it try again at once. |
| **4001** (session ended) | The session is fetched again. If it's gone, `watchForSignOut` signs the reader out. If it's fine, the stream starts again, once per mount. |
| **Hidden tabs** | After `HIDDEN_PAUSE_MS` (5 minutes) hidden, a tab stops its connection and starts it again, from its cursor, when it's shown (`keepConnected.ts`). Each person may have 5 sockets, so tabs in the background shouldn't hold them. Within the server's 10-minute resume window the stream replays what was missed; after that the server sends `resync`. A tab opened in the background counts as hidden. |
| **For other features** | `useLiveEvent(type, handler)`, `useLiveResync(handler)`, `useLiveStatus()`, `useIsLive()` and `useLivePollInterval(ms)`, from `apps/web/src/live`. |

### Fallback polls

While the stream is `open`, `useLivePollInterval(ms)` stretches a check to at least `LIVE_FALLBACK_POLL_MS` (5 minutes). Otherwise the check runs every minute, as before. Checks on window focus are unchanged.

| Check | Every minute, or while live |
|---|---|
| New posts (`latestPostsQuery`, in `Feed.tsx`) | 60 s, or 5 min |
| Open comments and threads (`Comments.tsx`) | 60 s, or 5 min |
| Unread counts (`LiveUnreadCounts.tsx`) | 60 s, or 5 min |
| Pending announcements (`PinnedAnnouncements.tsx`) | 60 s, or 5 min |

### Event routing (`apps/web/src/live/routing.ts`)

Events carry IDs and counts. Counts are written where the post or comment is cached; anything else is loaded again. The copies of a post are its own query (`['posts', id]`), the feeds that list it (`['feed', …]`) and their new-post checks (`['feed-latest', …]`).

| Event | What the tab does |
|---|---|
| `post.created` | Ignored for the reader's own posts. Otherwise invalidates the new-post check of the home feed (unless the reader's cached list of groups, when complete, lacks the group), of that group's feed, and of every hashtag feed (the event doesn't carry hashtags). Only checks on screen refetch. |
| `post.updated` | If the post is on screen (a query holding it has an observer), fetches it and puts it back in the same place (a pin or unpin changes its label, not its position, until the feed is next refreshed). Otherwise invalidates its copies, to be fetched when next shown. |
| `post.deleted` | Takes it out of every feed and check. A post page that shows it refetches and says it isn't available. If focus was in it, focus moves to the next post, or the one before, or the feed. |
| `comment.created` | Sets the post's `commentCount`. Unless the comment is listed already (or is the reader's, on its way from this tab), invalidates the post's comments, and for a reply its thread too (the comments carry each thread's reply count). |
| `comment.updated` | Invalidates the list that holds the comment. |
| `comment.deleted` | Ignored while this tab is deleting that comment: the deletion removes it, counts it and moves focus itself. Otherwise removes it (the same event twice counts once), takes one off its list's total or its thread's reply count, and sets the post's `commentCount`. If focus was in it, focus moves to the next comment. |
| `reactions.changed` | Sets the counts and total of the post's or comment's reactions, keeping the reader's own `viewerReaction`. |
| `poll.changed` | Sets each option's `voteCount`, `voterCount` and `closedAt`, keeping the reader's votes. |
| `seen.changed` | Sets `seenCount`. |
| `membership.changed` | With `role: null`, forgets the group's posts as leaving does (`forgetGroupPosts`): only from the home feed when the cached group is open, everywhere otherwise, including when it isn't cached. Then invalidates `['groups']` and the home feed's new-post check. |
| `notification.created` | Invalidates `['notifications']` (the list and the unread counts). |
| `announcement.published` | Invalidates the pending announcements and the list of announcements. |
| `announcement.ended` | Invalidates `['announcements']`. |
| `announcement.acknowledged` | Invalidates the pending announcements. |
| `resync` | Feeds on screen are refreshed in place: each loaded page is fetched again from the same cursor and the posts already listed are replaced, none added, moved or removed. Feeds not on screen are invalidated. New-post checks, posts, comments, replies, notifications, groups and announcements are invalidated. |

**While an acknowledgement is on its way,** every announcement invalidation leaves the pending list alone. Its banner stays, showing progress, until the server answers, and Ankaa's `onSettled` checks the list again.

**Writes over fetches in flight.** Every cache write an event causes goes through `writeOverFetches(…, {redoRefetches: true})` (`posts/engagement/cacheWrites.ts`). Fetches of the same queries are cancelled first, so a further page or a refetch landing later can't bring older data back. A cancelled further page starts again from the data as written; a cancelled refetch is made again, since it may carry more than the event (a new comment).

**The reader's own changes.** Sending a comment, deleting one, and changing a reaction count as local changes until they settle (`posts/engagement/localChanges.ts`). They change counts relatively ("one more"), while events carry the server's absolute counts. So while one is on its way, events for the same post's comment count, or the same reaction, aren't written. The last of them is kept, and once the change has settled it's compared with what's shown. If they differ, the post is fetched again (if it's on screen; otherwise invalidated), or the comment's thread is.

### The new-posts notice (`apps/web/src/posts/Feed.tsx`)

- **Label:** "N new posts" ("1 new post"): the posts on the newest page that the feed's first page doesn't show, newer than its oldest, and not the reader's own. When a whole page of them came with more beyond, it's "20+ new posts".
- **Placement:** sticky at the top of the feed, where the old "New posts" button was, never moving the posts under the reader.
- **Pressing it:** the feed goes back to its first page, refreshed, and focus moves to the first post that wasn't shown before, past any pinned posts.
- **Screen readers:** told once, through the shared `announce()`, when the notice appears ("3 new posts are available.", or "20 or more new posts are available."). More posts arriving while it's showing only change its count. This replaces the old visually hidden status region.

### Load

About 1,500 tabs are connected in an organisation of 3,000, and a post in the company group reaches all of them.
- **Counts** (`reactions.changed`, `seen.changed`, `poll.changed`, comment counts) cost no requests.
- **Group-wide refetches** go only from tabs showing what changed. Each waits a random part of `LIVE_REFETCH_SPREAD_MS`: 10 s for new-post checks, and 5 s for posts, comments and announcements. Events that arrive during the wait share one refetch.
- **Events about the reader alone** (notifications, memberships, their acknowledgements) wait up to 200 ms, to gather bursts.
- **Resync** happens to one tab after a long disconnect. Reconnects after a restart are spread by the backoff's jitter, and resume rather than resync.
- The fallback polls drop from once a minute to once every five minutes per tab while the stream is live.

## Tests

- **`live/routing.test.tsx`:** each event's cache change.
  - Only on-screen posts are fetched.
  - A burst of posts gives one check.
  - The reader's own posts, comments, deletions and reactions are left to them, then checked when they settle.
  - A count that arrives during `fetchNextPage` survives it; a comment deleted during a thread's refetch stays gone, and the refetch is made again.
  - Replayed events (the same deletion twice, a comment already listed) change nothing more.
  - Leaving open, closed and unknown groups.
  - Announcement invalidations, and the pending list left alone while acknowledging.
  - Resync refreshes in place.
- **`live/LiveUpdates.test.tsx`:**
  - One socket to its own server, and none while signed out; it closes on sign-out.
  - One open socket under StrictMode.
  - A new socket, without a cursor, for someone else signing in.
  - 4001 signs out, or with a session that's fine starts once more.
  - Notifications arrive at once; the 60 s and 5 min polls.
  - `useLiveEvent`, `useLiveResync` and `useLiveStatus`.
  - The hidden-tab pause, resume from the cursor and resync, end to end.
- **`live/keepConnected.test.ts`:** the pause and resume, a short look away, a tab opened in the background, no start after 4001, and `online`.
- **Routes:** the notice's count, single announcement, "20+" and focus (`home.test.tsx`, `group.test.tsx`); live counts and deletions in the feed; live comments and a deleted post on its page (`post-engagement.test.tsx`); live announcements with Ankaa's acknowledgement intact (`home-announcements.test.tsx`).

## Accepted limits

- **Before the first `ready`:** events between a page's first load and the stream's first `ready` can't be replayed, since there's no cursor yet. Window focus or the 5-minute fallback catches them.
- **Own changes that fail:** if the reader's own comment or reaction fails while others change the same post, the count is put right by the check after it settles only when an event arrived meanwhile. Otherwise it's put right by the next event for that post.
- **Hashtag feeds:** those on screen check on every new post, because the event doesn't carry hashtags.
- **Pins:** a pin or unpin that arrives live changes the post's label, not its place, until the feed is next refreshed, so nothing moves under the reader.
- **Deleted content:** a post or comment that someone else deletes goes at once. A reply being written under a comment that's deleted goes with it, as it did with the minute's check.
- **Bundle:** routing lives in the app frame, so the frame loads about 5 KB of shared posts code that used to come with the first page.
- **To check on staging:** WebSockets must get through the CSP's `connect-src 'self'` (current browsers count same-origin `ws:` as `'self'`) and through any reverse proxy in front of the server, which must pass the upgrade on `/api/v1/realtime`.

## Follow-ups

- Share one connection across a person's tabs (a `BroadcastChannel` leader), if five sockets a person turns out to be tight.
- Move pinned and unpinned posts live, if readers expect it.
- Alkaid: the same routing for the mobile app, with `@beacon/realtime`'s bearer auth.
