# Alpheratz: save posts; follow, unfollow and mute a post

> **For Claude:** one track (`feature/alpheratz-save-follow`, from `develop`), test-first (superpowers:test-driven-development): server first, then web and mobile against the contract. Ships as its own release once reviewed.

**Goal:** people can keep posts to come back to, and decide how much a post tells them (F20 in `docs/research/workplace-features.md`):
- **Save** a post, and find it again in their **Saved** list (web: a Saved page; mobile: a Saved screen from the Me tab).
- **Follow** a post to hear about its new comments. Writing a post or commenting on it follows it automatically; **unfollow** stops that.
- **Mute** a post so that it tells them nothing at all.

All of it is private: nobody else learns who saved, follows or muted what.

**Architecture:** one new server module, `post_settings` ("your settings for a post"), two tables, and changes to the notification writers (Alnilam). The post's viewer fields gain `saved`, `following` and `muted`, so every feed and post page knows the state without another request. No new realtime event (see "Realtime").

**Not in scope:** saved collections or folders; notes on saved posts; following people or groups (F40); hiding or snoozing posts in feeds (muting changes notifications only); push and email (Denebola, Deneb), which will honour the same rules; a per-person event syncing these settings live across devices.

---

## Contracts

### What each setting does

| Setting | Who may set it | Effect |
|---|---|---|
| **Saved** | Anyone who can read the post (`policy::track_post`: `read_posts`), in any group, archived or not; non-members of open groups too | The post is listed in the person's Saved list, most recently saved first. Nothing else changes |
| **Following** | The same | The person hears about every new comment and reply on the post (`followed_post_comment`, or `post_comment` for its author) |
| **Muted** | The same | The post tells the person nothing at all, and the notifications it already gave them are hidden while it stays muted |

- The three are one person's and nobody else's: they're never shown to anyone else, counted, audited (they aren't admin actions) or sent over the realtime stream.
- A post the caller can't read (deleted, or in a closed or secret group they aren't in) answers `404 not_found` for all of it, as comments and reactions do (`policy::read_engagement`): nothing about an unreadable post shows, even whether it exists.

### Saved posts
- **Saving** adds the post to the top of the caller's Saved list; saving a saved post changes nothing (it keeps its place). **Removing** it takes it out; removing one that isn't saved changes nothing.
- **The list** (`GET /me/saved-posts`) holds posts as feeds do (`Post`, with its viewer fields), most recently saved first, a page at a time (cursor; default 20, at most 50).
- **What drops out:** a saved post that becomes unreadable is left out of the list, as notifications are:
  - deleted posts: their saves are deleted with them (see "Cleanup");
  - posts in a group the person left, was removed from, or that became closed or secret: the save stays, hidden, filtered in SQL (`sql_can_read_posts!`), so pages stay full. It comes back if they rejoin.
- **At most 5,000 saved posts per person** (`409 saved_limit`: "You've saved 5,000 posts, the most Beacon keeps. Remove some from Saved first."). It bounds the storage per person, and what a page of the list may have to skip over (hidden saves count towards it). Saves are counted while the person's own row is held (`for no key update`), so two saves at once can't pass it together. Far above what anyone saves by hand; a guard against scripts, not a quota.

### Following
**Following is now stored, not implied.** Until now, a post's author heard of every comment (`post_comment`) and nobody else did, unless answered or mentioned. Now each person's relation to a post is one row in `post_subscriptions` with a `state`:

| State | Means | Written when |
|---|---|---|
| `following` | Told about new comments | automatically, for the author when the post is written and for each commenter when they first comment, unless they already have a row; or by `PUT /posts/{id}/follow` |
| `unfollowed` | Not told about new comments; still told what's addressed to them (replies to their comments, mentions, polls they voted in closing) | `DELETE /posts/{id}/follow` |
| `muted` | Told nothing | `PUT /posts/{id}/mute` |
| no row | Not following | never commented, and not the author |

- **An explicit choice sticks.** Commenting again on a post you unfollowed or muted doesn't follow it again: you said you didn't want to hear, and a quick "thanks" shouldn't undo that. Replies to your comment still reach you unless muted, so you don't need to follow to hear the answer to your question.
- **Following a muted post unmutes it** (the state becomes `following`).
- **Unfollowing a muted post** leaves it muted (muting already means not following).
- **Unmuting** takes you back to what Beacon would do on its own: following if you wrote the post or have an undeleted comment on it, no row otherwise. What you chose before muting isn't remembered.
- **Who's told about a new comment**, each person once per comment, in the most specific way (the Alnilam priority, with one kind added at the end):
  1. `comment_reply`: the authors of the comments it answers (unless muted);
  2. `comment_mention`: the people it mentions (unless muted);
  3. `post_comment`: the post's author, while **following** their post. Authors follow automatically, so this changes nothing until an author unfollows or mutes their own post;
  4. **`followed_post_comment`** (new): everyone else following the post: "**Cy** commented on a post you follow in **Engines**".
  As before, never the comment's author, only active people who can read the post (`policy::notify`).
- **One unread per followed post.** Each new comment on a followed post replaces the follower's unread `followed_post_comment` about it with a fresh one (a new ID, about the newest comment, its author and excerpt, with one `notification.created`): it leads to the post, where the rest are above it. So a busy thread is one line in the list and one in the badge, not one per comment, however many people comment. Once read, the next comment tells them again. Replacing, rather than keeping the first, matters for "Mark all as read": it marks up to the newest notification shown, and a comment that came after the list was loaded must stay unread, so its notification has to be newer than anything shown. (Two comments committed at the same moment may still give two; harmless.) `post_comment` keeps Alnilam's rule of one per comment: it's the author's own post.
- **Backfill:** the migration writes `following` for the author of every undeleted post, and for everyone with an undeleted comment on one, so everyone follows what they've already written or commented on. Sample data writes the same rows for sample posts and comments, so staging's notification volume stays realistic.

### Muting: nothing, even mentions
A muted post tells you **nothing**: not new comments, not replies to your comments, not mentions of you in the post (when it's edited) or in its comments, not its poll closing. The notifications it already gave you are hidden from the list and the unread count while it's muted, and come back if you unmute (hidden, never deleted, like notifications in a group you left).

Why mentions too, when chat apps often let a mention through a mute:
- **It's what separates the two controls.** Unfollowing already keeps everything addressed to you (replies and mentions) and drops the rest. If muting let mentions through, it would be unfollowing under another name. Two controls that do the same thing are worse than one.
- **Muting is for when a post has to stop.** A pile-on, a thread where people keep tagging you, a post that's turned into an argument: mentions are exactly the notifications that would keep coming. A mute that lets them through fails at the moment it's needed; for someone being harassed in a thread, that's a safety problem, not an inconvenience.
- **The cost is small and chosen.** It's one post, the person picked it deliberately from a menu that says what it does ("No notifications about this post, even mentions"), the post stays in their feeds, the mention stays in the text, search still finds it, and unmuting brings back what was hidden.
- Company announcements aren't affected: the pinned banner on Home isn't a notification.

### Cleanup
- **Deleting a post** deletes its saves and its subscription rows in the same transaction (`post_settings::forget_post`, called by `posts::delete`, for authors and moderators alike). Posts are only ever soft-deleted and can't be restored, so nothing of value is lost, and the saved limit isn't eaten by posts that are gone. Its notifications stay hidden, as before.
- **Deleting a comment** changes nobody's following: its author keeps following the post until they unfollow.
- **Leaving a group** keeps everything, hidden or silent, because `policy::notify` and the list's SQL check `read_posts` at the time; it all applies again on rejoining.
- **Removing sample data** deletes sample posts and people, and both tables cascade from `posts` and `users` (`on delete cascade`), so real people's saves of sample posts go too. The removal's foreign-key test lists the four keys.

### API (`/api/v1`, JSON, camelCase; OpenAPI tag `posts`, the list under `feeds`)

| Method and path | Response |
|---|---|
| `PUT /posts/{id}/save` | `200 PostSettings` |
| `DELETE /posts/{id}/save` | `200 PostSettings` |
| `PUT /posts/{id}/follow` | `200 PostSettings` |
| `DELETE /posts/{id}/follow` | `200 PostSettings` |
| `PUT /posts/{id}/mute` | `200 PostSettings` |
| `DELETE /posts/{id}/mute` | `200 PostSettings` |
| `GET /me/saved-posts?cursor=&limit=` | `200 SavedPostsPage` |

- **Idempotent:** each `PUT` and `DELETE` sets a state, so repeating it (a retry, a double tap, a stale menu on another device) changes nothing. Each answers with all three settings as they are now, so clients correct an optimistic guess (following a muted post unmutes it, muting unfollows it).
- **Errors:** `401 unauthorized`; `404 not_found` (no such post the caller can read, or deleted); `409 saved_limit` (`PUT /save` only); `429 rate_limited`; `422 validation_failed` for a bad `limit` or `cursor` on the list.
- **Rate limit:** the six `PUT`/`DELETE`s share the limit of reactions, votes and acknowledgements: 120 a minute per person. Reading the list isn't limited, like other reads.
- **Locks:** a change holds the post's group and the post shared (`engagement::lock_post`), like a reaction, so it can't commit alongside the post's deletion and leave a save behind.
- **New error code:** `saved_limit` (409), in `ApiErrorCode` and mobile's `KNOWN_CODES`.

### Types (`packages/core/src/postSettings.ts`; `postSettings.contract.ts` checks them against the generated contract)

```ts
/** The caller's own settings for a post. Private to them. */
export interface PostSettings {
  saved: boolean;
  /** Told about new comments. Never true while muted. */
  following: boolean;
  /** Told nothing about the post, even mentions. */
  muted: boolean;
}
export type SavedPostsPage = Page<Post>;   // most recently saved first
export const POST_SETTINGS_LIMITS = { maxSaved: 5000, changesPerMinute: 120 } as const;
```

- `PostViewer` (`packages/core/src/groups.ts`) gains the same three fields: `saved`, `following`, `muted`. Loaded for a whole page in one query (`post_settings::for_posts`), in `posts::load_extras` with the rest.
- `NotificationKind` gains `followed_post_comment`, worded "commented on a post you follow in" (`NOTIFICATION_ACTIONS`). Older apps show it with their fallback ("was active in"), so they keep working.

### Data model: migration `0015_post_settings.sql` (the coordinator may renumber it)

| Table | Columns |
|---|---|
| `saved_posts` | `id uuid` PK (UUIDv7, when saved: the list's order and cursor), `user_id → users on delete cascade`, `post_id → posts on delete cascade`, `created_at`; unique (`user_id`, `post_id`); index (`user_id`, `id desc`) for the list, (`post_id`) for deleting a post's saves |
| `post_subscriptions` | `post_id → posts on delete cascade`, `user_id → users on delete cascade`, `state text` (check: `following`, `unfollowed`, `muted`), `updated_at`; PK (`post_id`, `user_id`) for a post's followers and a page's viewer fields; index (`user_id`) for removing people |

- `notifications.kind`'s check, and the check that comment kinds have a comment, take `followed_post_comment`.
- The backfill described under "Following".

### Notifications (changes to Alnilam)
- `notifications::write` takes the recipients' subscriptions into account, in SQL:
  - nobody with the post muted is told (`policy::notify` gains `muted`, and its SQL twin `sql_notify!` checks it);
  - `post_comment` and `followed_post_comment` go only to people `following` the post;
  - a `followed_post_comment` replaces its recipient's unread ones about the post (deleted in the same transaction), so there's one, about the newest comment.
- `policy::show_notification` gains `muted`, and `sql_notification_visible!` hides notifications about posts their recipient has muted: from the list, the unread count and the realtime stream's `notification.created`.
- `comments::create` reads the post's followers, locks them with everyone else it may tell (one run in ID order, as before), tells them, then follows the post for the commenter.

### Realtime
No new event. Settings are private, so they can't ride on `post.updated` (a group event, which everyone who can read the post receives). A person's other devices pick the new state up the next time they load the post or feed; since every change is an idempotent `PUT` or `DELETE`, a stale menu there is harmless (saving a saved post changes nothing). A per-person `post.settings.changed` can follow if it's missed.

### Web
- **Post menu** (`posts/PostCard.tsx`, items from `posts/usePostSettingsMenu.tsx`), first in the menu, for everyone who can read the post, so every post now has a menu:
  - "Save post" / "Remove from saved" (Bookmark);
  - "Follow post" / "Unfollow post" (Bell), with descriptions "Get notified about new comments" / "Stop notifications about new comments";
  - "Mute post" / "Unmute post" (VolumeOff / VolumeTwo), with "No notifications about this post, even mentions".
  Labels say what pressing does, from the current state. Then the existing items (edit, pin, announcement, poll, delete).
- **Optimistic:** the post's viewer fields change at once in every cached copy (`patchCachedPost`); the server's answer then writes all three. On failure the copy goes back and a toast explains ("The post wasn't saved. …", with `saved_limit`'s own words).
- **Announcements:** each change is announced politely through the shared announcer (`ui/announce`): "Post saved.", "Removed from saved.", "Following this post. You'll be notified about new comments.", "Unfollowed. You'll still be notified about replies and mentions.", "Post muted. You won't be notified about it.", "Post unmuted."
- **"Saved" and "Muted" markers:** a saved post shows "Saved" with a bookmark in its meta row, like "Pinned", so the change is visible too; a muted post shows "Muted" (VolumeOff), and screen readers hear "Muted: you won't be notified about this post. Unmute it from the post's actions.", so a mention that didn't reach the reader has an explanation and a way back.
- **Badges:** muting or unmuting invalidates the notifications (`notificationKeys.all`) once the server has it, since muting hides what the post already told.
- **Quick changes:** only the last change's answer is shown and announced; a failed change that a change to another setting followed still shows its toast and puts its own setting back.
- **Saved page** (`/saved`, `routes/saved.tsx`): the saved posts as post cards, a page at a time; the page grows with them and "Show more saved posts" loads the next page (`lib/useShowMore.ts`, layout rule 1); an empty state that says how to save. Its pages are cached as a feed (`['feed', 'saved']`, `FeedSource` `saved`), so edits, deletions, reactions and live updates reach them like any feed. A post removed from Saved while the page is open stays, with "Save post" in its menu, until the page is next opened: nothing moves under the reader, and a mistake is one press to undo.
- **Reaching it:** "Saved" on the Me page (the Me tab, narrow screens), and "Saved posts" on the reader's own profile. **For Aston:** a "Saved" item in the account menu (`app/AppShell.tsx`, between Profile and Settings) linking to `/saved`, so wide screens reach it directly.

### Mobile
- **Action sheet** (`components/PostCard.tsx`, `lib/groups.ts` `postMenuActions`): the same six actions and labels, first, with hints; every post now has "More".
- **Optimistic** through the app's event bus (`post-patched` with `settings`, which each screen sets in its own copy's `viewer`, leaving its other flags), put back on failure with the usual failure dialog; announced with `AccessibilityInfo`. Quick changes and failures as on the web.
- **Live updates:** a live refresh of an edited post (`post-refreshed`) keeps the settings shown here when the reader changed them while it was on its way, or still is (`ownSettings` in `lib/postSettings.ts`, applied by `lib/live/routing.ts`): the fetched copy may predate the change.
- **Badges:** muting or unmuting calls `notificationsStore.invalidate()` once the server has it.
- **"Muted" marker** in the post's header, beside "Pinned", with the spoken label "Muted: you won't be notified about this post. Unmute it from More actions."
- **Saved screen** (`app/saved.tsx`), from a "Saved" row on the Me tab: the list as a feed (`FeedList`, scope `saved`), pull to refresh, next pages near the end. Its background checks for new posts are off (the list is in saving order, not post order), so it refreshes when pulled or opened.

### Accessibility
- Menu item labels carry the state ("Save post" or "Remove from saved"), so screen reader users hear what the item will do.
- The reader's own changes are announced (web: the shared polite announcer; mobile: `announceForAccessibility`), and failures as toasts or dialogs, which are announced too.
- The Saved page has a heading, the posts are articles labelled by their bylines, and "Show more" moves focus to the first new post.

---

## Tests

**Rust, over HTTP against Postgres (`tests/post_settings.rs`):**
- **Saving:** save and remove, idempotently; the answers; `viewer.saved` in feeds and on the post; the list most recently saved first, in full pages, `limit` and `cursor` validated; saving again keeps the place; only the caller's own saves show; a post in a group the person left drops out and comes back on rejoining; a deleted post's saves are deleted; the 5,000 limit (`saved_limit`); non-members of open groups can save; 404 for closed and secret groups' posts outside them and for deleted posts; 401 without a session; the rate limit.
- **Following:** the author follows their new post; a commenter follows on commenting; an explicit unfollow or mute isn't undone by commenting again; follow, unfollow, mute and unmute with their answers and `viewer` fields; unmute returns to automatic following.
- **Notifications:** followers hear `followed_post_comment` (not its author, not deactivated people, not people who can't read the post); the author's `post_comment` stops when they unfollow; unfollowed people still hear replies and mentions; muted people hear nothing (comments, replies, mentions in comments and in post edits, polls closing), and their existing notifications are hidden until they unmute; one unread `followed_post_comment` per post, about its newest comment, again once read, and a comment after the list was loaded stays unread when marking all read up to what was shown; the Alnilam priority still holds.
- **Sample data:** removal's foreign-key test lists the new keys; generated posts and comments follow their authors.
- **Policy:** `track_post` in every group table; `notify` and `show_notification` with `muted`.

**TypeScript:** the contract checks under `npm run typecheck`; Vitest for the menu items and their labels, optimistic changes and rollback, announcements, the Saved page (list, empty state, Show more, errors) and mobile's pure helpers (menu actions, feed patches, `saved_limit` wording).

---

## Follow-ups

- **A partial index for unread followed-post notifications.** Replacing a follower's unread `followed_post_comment` deletes by `post_id`, recipients, kind and `read_at is null`, which `notifications_post_idx (post_id)` serves well while a post has few notifications. If very busy posts make it slow, add `(recipient_id, post_id) where kind = 'followed_post_comment' and read_at is null`. Skipped for now.
- **Settings across devices:** a per-person `post.settings.changed` event, if people miss changes made on another device (see "Realtime").
- **Saved on mobile's cards:** mobile shows "Muted" but not yet "Saved" in a post's header, as the web does.
