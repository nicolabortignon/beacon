# Alnilam: notifications, server side (dark)

> **For Claude:** one track (`feature/alnilam-notifications`, from `develop`), test-first (superpowers:test-driven-development). Dark: API and storage only, no UI. The web and mobile notification UIs come next as **Alphard** and **Alphecca**, on Aston's blocks (`NotificationList`, `UnreadCountsProvider` and `NotificationsLink` on web; `NotificationListItem` and `tabBarBadgeOptions` on mobile), so the API gives those blocks what they take.

**Goal:** people are told, in the app, when someone:
- mentions them in a post;
- mentions them in a comment;
- comments on their post;
- replies to their comment;
- closes a poll they voted in (or it closes by itself).

They can list their notifications, newest first, see how many are unread, and mark one, all, or everything up to a given one as read. Notifications older than 90 days are deleted.

**Not in this release:** the web and mobile screens (Alphard, Alphecca); push (Denebola) and email (Deneb); notifications for reactions; following, saving and muting posts (Alpheratz), so nobody hears about comments on posts they only commented on; notification settings; chat unread counts, which are 0 until chat exists (Arcturus).

---

## Contracts

### Kinds

| `kind` | When | Who is told | `actor` | About |
|---|---|---|---|---|
| `post_mention` | A post is written, or edited, mentioning someone | Each person mentioned | The post's author | The post |
| `comment_mention` | A comment or reply is written, or edited, mentioning someone | Each person mentioned | The comment's author | The comment |
| `post_comment` | A comment or reply is written on a post | The post's author | The comment's author | The comment |
| `comment_reply` | A reply is written | The author of the top-level comment it joins, and the author of the reply it answers (the `parentId` the request named, when that's a reply) | The reply's author | The reply |
| `poll_closed` | A poll closes: by hand, or by itself at `closesAt` | Everyone who had voted in it | Whoever closed it by hand; the post's author when it closed by itself (they set the time) | The poll's post |

**Rules**
- **Never about your own actions.** The actor is never told. Someone who mentions themselves, comments on their own post or replies to their own comment hears nothing.
- **Only people who can read it, and only active people.** At the time of writing, each recipient must be active and allowed to read the post (`policy::read_posts`: anyone in an open group, members in closed and secret groups). A mention of someone outside a closed group tells them nothing, now or if they join later.
- **Reactions don't notify** in this release. Neither do votes (only closing does).
- **Written with the action**, in the same transaction, by the writers themselves: `posts::save_extracted` (posts, created and edited), `comments::create` and `comments::update`, `polls::close`, and the `poll.notify_closed` job for polls that close by themselves. A request that fails writes none.
- **Edits tell only the people they add.** An edit notifies only people its earlier version didn't mention (the old `post_mentions` or `comment_mentions` rows, diffed with the new), and then once (see dedupe). So fixing a typo tells nobody anything, even someone mentioned earlier who couldn't be told then (outside a closed group, or deactivated) and can be now. Taking a mention out doesn't take back a notification already sent; it shows the text as it is now.
- **People are locked in ID order.** Writers lock everyone they may tell (`for key share`) in one ascending run, as removing sample data locks the people it deletes: a comment locks the people it mentions, the authors of the comments it answers and the post's author together, before saving its mentions, and every notification insert locks its recipients too. The two never wait for each other, and someone deleted meanwhile is left out instead of failing the request.

**Dedupe: at most one notification**
- **per recipient per comment**, whatever the kinds: someone who is replied to, mentioned and the post's author hears about a comment once. The kind is the most specific one that applies: `comment_reply`, then `comment_mention`, then `post_comment`. Replies come first because clients prefill a mention of the person answered, so the mention says nothing the reply doesn't;
- **per recipient per post** for `post_mention`: an edit that mentions someone again, even after taking them out, tells them nothing new;
- **per recipient per poll** for `poll_closed`.

The database enforces both (unique indexes), and writers insert with `on conflict do nothing`, in priority order.

### Visibility: hidden, never shown as removed

Filtered when read, in SQL, so pages stay full and counts match the list. A notification is **hidden** (left out of the list and of the unread count) while:
- its post is deleted;
- its comment is deleted, or is a reply whose top-level comment is deleted (which hides the reply);
- its recipient can no longer read the post: they left, or were removed from, a closed or secret group, or the group became more private (`sql_can_read_posts!`, the same SQL the feeds use).

It comes back if that changes (someone rejoins the group). Hidden rather than "shown as removed" because a removed row would still say who did what, where, which is what a person who can't read the group mustn't learn, and a row with nothing in it is no use to anyone. Every notification the list returns can be opened.

**Nothing is stored that could go stale and leak:** the excerpt, the actor's name and the group's name are read at request time, so an edited post shows its new text and a renamed group its new name. People deactivated since still show as the actor: notifications are a record of what happened.

### Excerpt

`excerpt` is plain text, never HTML or Markdown: the Beacon Markdown plain text of the comment (comment kinds) or the post (post kinds, where a poll's post is its question), as `beacon_content::extract` gives it: mentions as `@Name`, links as their text, no markup. Then:
- it's built from at most the first 2,000 characters of the body (cut at a line break when there is one), so a page costs the same whatever the bodies;
- control characters and bidi embeddings, overrides and isolates (U+202A–U+202E, U+2066–U+2069) are removed, and each run of whitespace becomes one space;
- it's at most 140 characters (code points), the last being "…" when cut;
- `null` when nothing is left (a post with only attachments).

### API (`/api/v1`, JSON, camelCase; in the OpenAPI contract, tag `notifications`)

| Method and path | Request | Response |
|---|---|---|
| `GET /me/notifications` | `?cursor=&limit=` (default 20, at most 50) | `200 NotificationsPage`, newest first |
| `GET /me/unread-counts` | — | `200 UnreadCounts` (notifications counted up to 100) |
| `POST /me/notifications/{id}/read` | — | `200 UnreadCounts` (the counts after marking) |
| `POST /me/notifications/read` | `MarkNotificationsReadRequest` | `200 UnreadCounts` |

- **Everyone's own.** Only the caller's notifications are ever read or changed. Someone else's notification ID, or one that doesn't exist, is `404 not_found`. A hidden one can still be marked read (this reveals nothing: the answer is the caller's counts), so a post deleted as its reader opens the notification doesn't fail the request.
- **Marking one** keeps the time it was first read; marking it again changes nothing.
- **Marking all:** `{}` marks every unread notification read. `{"upTo": id}` marks only those up to and including that ID (IDs are time-ordered UUIDv7), so notifications that arrived after the list was loaded stay unread: clients pass the newest notification they've shown. `upTo` is any UUID; it's only a bound on the caller's own notifications. Not a UUID is `422 validation_failed` on `upTo`.
- **Order and paging:** newest first by ID, `nextCursor` as elsewhere. IDs are given when a notification is inserted, not when its transaction commits, so one committed a few milliseconds after a page was read can sort just below that page's cursor; clients that refresh the first page (on focus, or on the realtime event) still see it.
- **`upTo` and commit order:** for the same reason, a notification committed just after the list loaded can have an ID below `upTo`, and "mark all up to X" then marks it read without it having been shown. It's a window of milliseconds, and the notification still shows in the list, read; accepted.
- **Unread counts stop at 100**, which stands for "99+" (or more): counting costs the same for someone who never reads their notifications. The list isn't capped.
- **Rate limit:** marking read, one or all, shares one limit of **120 a minute per person** (`rate_limited`, 429 with `Retry-After`). Reading the list and the counts isn't limited, like other reads.
- **No new error codes.**

**Types** (`packages/core/src/notifications.ts`; `notifications.contract.ts` checks them against the generated contract, like the other features):

```ts
export type NotificationKind = 'post_mention' | 'comment_mention' | 'post_comment' | 'comment_reply' | 'poll_closed';
export const NOTIFICATION_KINDS: readonly NotificationKind[];
export interface Notification {
  id: string;
  kind: NotificationKind;
  actor: UserSummary;
  group: GroupRef;
  postId: string;
  commentId: string | null;        // comment kinds
  commentParentId: string | null;  // a reply's top-level comment, to open its thread
  excerpt: string | null;          // plain text, at most 140 characters
  createdAt: string;
  readAt: string | null;           // null while unread
}
export type NotificationsPage = Page<Notification>;
export interface UnreadCounts { notifications: number; chat: number } // notifications up to 100 ("99+"); chat is 0 until chat ships
export interface MarkNotificationsReadRequest { upTo?: string }
export const NOTIFICATION_LIMITS = { excerptMaxLength: 140, retentionDays: 90, markReadPerMinute: 120, maxUnreadCount: 100 } as const;
```

**How the blocks use it** (Alphard, Alphecca):
- `NotificationItem` (web) and `NotificationListItem` (native): `actorName` = `actor.displayName`, `target` = `group.name`, `excerpt`, `createdAt`, `isUnread` = `readAt === null`; `action` is the client's copy for `kind`, shared in `@beacon/core` as `notificationSummary` ("mentioned you in", "replied to your comment in", "closed a poll you voted in, in"…, and "was active in" for a kind the app doesn't know); `href` = `/posts/{postId}`, with the comment (and `commentParentId`'s thread) to scroll to.
- `UnreadCounts` is exactly the shape of the web's `UnreadCounts` and feeds `UnreadCountsProvider` as it comes; the native `tabBarBadgeOptions` takes its numbers. Both badges show "99+" above 99, and so do their accessible labels ("Notifications, 99+ unread"): 100 means more than 99, not exactly 100. The mark-read endpoints answer with fresh counts, so badges update without another request.

### Data model: migration `0009_notifications.sql` (the coordinator may renumber it)

| Table | Columns |
|---|---|
| `notifications` | `id uuid` PK (UUIDv7), `recipient_id → users on delete cascade`, `kind text` (check: the five kinds), `actor_id → users on delete cascade`, `post_id → posts on delete cascade`, `comment_id → comments on delete cascade` (null for post kinds; check: set exactly for comment kinds), `created_at`, `read_at` |

- **Indexes:** (`recipient_id`, `id desc`) for the list; (`recipient_id`, `id`) where `read_at is null` for counts and marking; (`created_at`) for retention; unique (`recipient_id`, `comment_id`) where `comment_id is not null`; unique (`recipient_id`, `kind`, `post_id`) where `comment_id is null`.
- **Cascades:** posts and comments are only marked deleted in normal use, so the rows stay (hidden). Only removing sample data deletes people, posts and comments; their notifications go with them, and its foreign-key test lists the four keys.
- **Backfill:** a `poll.notify_closed` job for every poll still open with a `closesAt` ahead, so polls written before this release notify too.

### Jobs and retention
- **`poll.notify_closed {post}`**, one per poll (de-duplicated on the post), due at `closesAt`; written with the poll. It takes the poll's row (so a hand close in progress finishes first) and:
  - does nothing if the poll was closed by hand (that close told the voters), or the post or poll is gone;
  - is put off until `closesAt` if it's early;
  - otherwise tells the voters, as the post's author.
- **Retention:** the hourly clean-up deletes notifications created more than **90 days** ago, read or not, 10,000 rows a statement. Its report counts them (`old_notifications`).

### Events (the realtime hook)
- Every notification is written by one function, `notifications::write`, which calls **`notifications::announce_created(conn, &created)`** with the rows it inserted (ID, recipient, kind), in the same transaction. That's the one hook for the realtime stream (Aldebaran): each row becomes a **`notification.created`** event for its recipient, a person (`P`) event in Aldebaran's terms, with `data` `{notificationId, kind}`: one `realtime_outbox` row each, `user_id` the recipient. The event carries no content: clients refetch the first page and `GET /me/unread-counts`, which apply the visibility rules at that moment.
- Until Aldebaran is on `develop`, the hook only logs at debug level. Later, marking read may emit `notifications.read`, so a person's other devices update their badges.

### Policy
- `policy::notify(group, recipient, is_actor, is_active)`: whether someone is told. Not the actor, active, and `read_posts` allows them.
- `policy::show_notification(group, recipient, content_visible)`: whether it's listed and counted. The content is there and `read_posts` allows them.
- Both have SQL twins beside `sql_can_read_posts!` (`sql_notify!`, `sql_notification_visible!`), which the writers and readers use, and a database test that each agrees with its rule for every privacy, group role, organisation role and status.

---

## Tests

**Rust, over HTTP against Postgres (`tests/notifications.rs`):**
- **Each kind:** a post mention, a comment mention, a comment on a post, a reply (to the top-level author and to the author of the reply answered), a poll closed by hand and one closed by time (the job run directly): each gives the right `kind`, `actor`, `group`, `postId`, `commentId`, `commentParentId` and excerpt.
- **Never about your own actions:** self-mentions, commenting on your own post, replying to yourself, closing a poll you voted in; the author isn't told when their own poll closes by itself.
- **Who can be told:** nobody outside a closed or secret group, and no deactivated person, is told about a mention there; members and anyone in an open group are.
- **Dedupe:** one notification per recipient per comment, with the priority above; editing a post or comment to mention someone again, or after removing them, tells them nothing new; an edit adding a new mention tells only the person added; someone mentioned while outside a closed group (or deactivated) who joins (or is reactivated) isn't told by a later edit that leaves the mention alone; a poll closed by hand and then reaching `closesAt` notifies once; reactions and votes notify nobody.
- **Visibility:** after the post is deleted, the comment is deleted, the top-level comment of a reply is deleted, the recipient leaves (or is removed from) a closed or secret group, or the group becomes closed: hidden from the list and the count; back after rejoining. An edit changes the excerpt; an excerpt never shows text the recipient couldn't read.
- **Excerpt:** plain text (Markdown markup and HTML come out as text, mentions as `@Name`), each visible line joined with " · " (a space after sentence punctuation; changed in Hadar, 2027-01-02, with the rule shared by announcements and chat previews), bidi overrides removed, cut at 140 with "…", `null` for a post with only attachments (unit tests too).
- **Pagination:** newest first, full pages despite hidden notifications, `limit` and `cursor` validated.
- **Marking read:** one (404 for someone else's or an unknown ID; the first read time kept); all; up to a given ID (later ones stay unread); each answers the counts; the rate limit.
- **Unread counts:** `{notifications, chat: 0}`, hidden ones left out, stopping at 100; 401 without a session.
- **Races with removing sample data:** a poll closing while one of its voters is being deleted answers 200 and leaves them out.
- **Retention:** the clean-up deletes notifications older than 90 days, read or not, and keeps newer ones.
- **Sample data:** removal's foreign-key test lists the new keys; its exact-removal test still passes with notifications in play.
- **Policy:** unit tests for `notify` and `show_notification`; the SQL twins agree with them.

**TypeScript:** the contract check (`notifications.contract.ts`) under `npm run typecheck`; a Vitest that `NOTIFICATION_KINDS` lists every kind of the contract once.
