# Eltanin: report content, and the moderation queue

> **For Claude:** Martin leads it (queue row 27, F28 in `docs/research/workplace-features.md`). Test-first (superpowers:test-driven-development): Rust integration tests against the shared dev Postgres (`#[sqlx::test]`), Vitest for the TypeScript. Builds and tests stay modest (`CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, Vitest `--maxWorkers=4`). **Two releases** (see "The split"): part 1 on `feature/eltanin-moderation`, part 2 on a branch from it once part 1 is reviewed.

**Goal:** anyone can report a post, a comment or a chat message they can see, and the people who answer for that content review it in one queue and either dismiss the report or remove the content (F28):
- **Reporting:** a reason (spam; harassment or bullying; hate; violence or threats; misinformation; something else) and an optional note. What was reported is kept as it was at that moment (a snapshot), whatever its author does next.
- **Moderating:** organisation owners and admins see every report; a group's admins and moderators also see the reports about posts and comments in their group. Reports about chat messages go to owners and admins only, who see that one message and nothing else of the conversation, and every look at one is audited.
- **Acting:** dismiss (no action), or remove the content for everyone, leaving "Removed by a moderator" where it was. Every decision records who, when and an optional note, and is audited.
- **Privacy:** the content's author never learns who reported it; moderators do.

**Not in scope:** restoring removed content (F28 mentions it; removals are soft, so it can come later, see Follow-ups); keyword alerts (F43); post approval queues (F42); automated detection (F67); temporary posting restrictions; the compliance flow for reading private chats (F66), which reporting is not; an organisation-level "moderator" role (see Decisions).

---

## The split

F28 is server, web and mobile, with a new kind of notification and tombstones in threads. That's too much for one sound release, so it ships in two, each reviewed and released on its own (board rule 8):

| Part | What | Visible change |
|---|---|---|
| **Eltanin, part 1 of 2: reports and moderation (server, dark)** | Everything below under "Contracts (part 1)": the tables, reporting endpoints, the queue API, dismiss and remove, removal's effects (soft delete, a removed post's `410`, chat tombstones, realtime), audit entries, rate limits, `packages/core` types and helpers, the contract, mobile's `KNOWN_CODES` | None: no client calls the new endpoints yet. A removed post answers `410` instead of `404`; chat messages gain two fields no client reads yet |
| **Eltanin, part 2 (of 3; see "Part 2 of 3" below): report and moderate on web and mobile** | "Report" in post and comment menus (web and mobile) with the report dialog and sheet; the moderation queue page (web only); comment tombstones in threads; reporter and author notifications (Alnilam); the removed-post page. Plus what it asks Aston for (below) | The whole feature |

**Why this cut:** part 1 changes no existing contract in a way clients would notice, so it can ship dark and be reviewed on its own (security review: who sees what). Part 2 carries the two contract changes that clients must render in the same release: `Notification` loses its always-present actor, group and post (a report's outcome has no actor to name and a chat message has no post), and `Comment` gains a tombstone form. Shipping those with their renderers avoids a window where the apps show blank notifications or empty comments.

---

## Decisions

Made by the coordinator (2027-01-01) unless marked *(plan)*, which are this plan's, with the reasoning.

1. **What can be reported:** posts, comments and chat messages, only what the reporter can see right now (the same rules as reading it: `read_posts` for posts, `read_engagement` plus an undeleted thread for comments, membership and history for messages). Anything else is `404`, so reporting never reveals that something exists. **Not your own** *(plan)*: `403` ("You can't report your own post."); there's nothing for a moderator to decide.
2. **One open report per person per item.** Reporting again while your report is open answers `200` with the report you already made (its reason and note, unchanged), not an error. Once it's resolved you can report again, which opens a new case if the item has none open.
3. **Reasons:** `spam`, `harassment` (harassment or bullying), `hate`, `violence` (violence or threats), `misinformation`, `other` (something else). **Note:** optional, at most 500 characters after trimming, plain text (newlines allowed, no other control characters, and no bidirectional embeddings, overrides or isolates, U+202A–202E and U+2066–2069, which can make a note read differently from what it says); blank is no note. The same rules for moderators' notes.
4. **Rate limit** *(plan)*: **20 new reports an hour per person** (`Limit::Report`). A repeat that returns your existing report doesn't count. Twenty is far above what anyone reports by hand in an hour, and low enough that one person can't flood the queue. Moderators' decisions get **60 a minute** (`Limit::Moderate`).
5. **Snapshots:** when a report is made, what was reported is stored: the body (Beacon Markdown), its author, where it was (the group, or the conversation's kind), when it was written and last edited, attachment metadata (kind, name, type, size, dimensions, description; never the files), and a poll's options. *(plan)* Reports share a snapshot while the item hasn't been edited since: a report about an item edited since the case's latest snapshot takes a new one. At most 20 snapshots per case; after that, reports share the latest. Moderators work from the snapshots plus the live item's state.
6. **Cases** *(plan)*: reports about the same item gather in one **case**, which is what moderators list and decide. An item has at most one open case; resolving it resolves every report in it (so "closes all open reports on that item" holds by construction). A report made after a case was resolved opens a new case.
7. **Who moderates** (checked against `policy.rs`: organisation roles are owner, admin and member; groups have admin, moderator and member):
   - **Organisation owners and admins:** every case.
   - **A group's admins and moderators:** cases about posts and comments in that group, while they hold the role. *(plan)* Moderators are included because `policy::delete_post` and `delete_comment` already let them remove others' posts and comments: reports go to whoever can already act.
   - **Chat messages:** owners and admins only. They see **only that message's snapshot** (its author, the conversation's kind, when it was sent), never the conversation's other messages, its name, its ID or its members. Opening such a case is audited every time (`moderation.message_viewed`), and so is the answer to a decision about one, which shows the message too (the coordinator's review, N3), so that one action lists every look. This is the reporter choosing to show one message to moderators, not the compliance flow (F66).
   - **Moderators see who reported**, for chat messages and secret groups too: a reporter chose to show the item to moderators, and their own name with it. That's the only thing a chat case shows about the conversation's people besides the message's author.
   - **Nobody moderates their own content** *(plan)*: a case about something you wrote is hidden from you (`404`), even as an owner, so an author who moderates never sees who reported them. If nobody else can moderate it (a one-owner organisation reporting the owner's chat message), it waits.
   - **No organisation "moderator" role exists yet** (the research's Moderator). `policy::moderation_scope` is the one place to add it.
8. **Secret groups** *(plan)*, following Elnath's rule that secret groups stay private to their members: owners and admins outside a secret group see its cases (a member reported the content to them, as with chat), but the place reads `secret_group`, without the group's name or ID, and they can't open the live item. Its members who moderate see everything.
9. **The live item** *(plan)*: a case says what became of the item: `visible`, `edited` (since the latest snapshot), `deleted` (by its author, or with its post or thread), `removed` (by a moderator) or `gone` (erased: removed with sample data, or a group conversation whose last member left). Its IDs (to open it) come only when the moderator could read it anyway; moderation never widens who reads what. So an admin outside a closed group sees the snapshot and the state, and can join the group (audited, Kochab) to read it.
10. **Actions:** **dismiss** (no action) or **remove**. Both record who, when and an optional note (500 characters, as for reports), resolve the case, and write an audit entry. **Who reads a decision's note:** the case's moderators, and whoever reads its audit entry, which carries the note: owners and admins, so an author who is an owner or admin reads the note about their own content there (they can't open the case, but the log isn't moderation). Reporters never see it; other authors don't. Acting on a resolved case is `409 case_resolved`, so two moderators can't decide twice. Cases and reports are never deleted by moderators.
11. **Removal** is a soft delete, as when a group's admin deletes a post today, plus a mark that a moderator did it (`removed_by_moderator`):
    - **Posts and comments:** they leave every feed, list, count, search and notification, exactly as deleted ones do (the same code: a live announcement ends, hashtags stop counting). `GET /posts/{id}` answers `410 content_removed` ("A moderator removed this post.") to anyone who could read it (still `404` to everyone else), which part 2 shows as the tombstone. Comment tombstones in threads come in part 2 (a `Comment` contract change).
    - **Chat messages** (which have no deletion yet): the message stays where it was as a tombstone, with its author and time, `body: ""`, `deletedAt` set and `removedByModerator: true`, so the thread keeps its shape and everyone sees it was removed. *(plan)* The author stays on it, as on Bellatrix's deleted messages, because the members saw who wrote it and the bubbles group by author. The stored body stays (a soft delete, restorable later) but is never served.
    - **The conversation list** (the coordinator, 2027-01-02): a deleted message doesn't count as unread, in a conversation's `unreadCount` or in the Chat badge (`GET /me/unread-counts`), as Bellatrix planned for deleted messages. A removed last message stays the last message: its preview keeps its author and time, with `excerpt: null` and the same `deletedAt` and `removedByModerator` as the message, so the list can say "Removed by a moderator".
    - **Already deleted or gone:** removal changes nothing on the item, and the case still resolves as `removed` (it's gone for everyone either way).
12. **Realtime:** removal reuses `post.deleted` and `comment.deleted` (clients drop the item, as for any deletion). For chat, **`message.deleted`** `{conversationId, messageId, deletedAt, removedByModerator}` (the coordinator, with Aston, 2027-01-02): clients turn the message into its tombstone in place. It carries everything it says, so it's the same for every reader and prepared once (the dispatcher reads no message for it), and it reaches whoever `message.created` reaches (members whose history includes the message; the message's number travels in the outbox row, so the audience needs no read either). Bellatrix sends the same event when an author deletes their message (`removedByModerator: false`) and keeps `message.updated` for edits only. No event tells moderators about new cases yet (part 2 refetches on focus).
13. **Reporter feedback and the author** (part 2): the reporter is notified when their report is resolved ("reviewed, the content was removed" / "reviewed, no action"), never naming the moderator. *(plan)* The author is told too when their content is removed ("A moderator removed your post in Engines"), without reporters or moderator: F28 asks for it, and the research's safeguard 6 ("the author is notified"). Both need the `Notification` change, hence part 2.
14. **Audit** (Elnath): three actions about the new target type `moderation_case`:
    - `moderation.removed`: details `{contentKind, postId?, commentId?, messageId?, groupId?, authorId, reportCount, alreadyGone, note}`;
    - `moderation.dismissed`: the same without `alreadyGone`;
    - `moderation.message_viewed`: `{messageId, authorId}`, every time an owner or admin opens a chat message's case or decides one (the answer shows the message).
    IDs and the note only, never content or a group's name. A secret group's entries carry its ID (`groupId`) to every owner and admin, members or not, as Elnath's entries about secret groups already do (their targets and `post.removed`), though the queue shows outsiders only `secret_group`: the ID is no more than the audit log already shows them. An author who is an owner or admin sees `moderation.removed` and `moderation.dismissed` about their content, note included, and `moderation.message_viewed` about their messages, never who reported them.

---

## Contracts (part 1)

### API (`/api/v1`, JSON, camelCase)

Reporting (tags `posts`, `comments`, `chat`):

| Method and path | Request | Response |
|---|---|---|
| `POST /posts/{id}/report` | `CreateReportRequest` | `201 Report`; `200 Report` (already reported, open) |
| `POST /comments/{id}/report` | `CreateReportRequest` | the same |
| `POST /conversations/{id}/messages/{messageId}/report` | `CreateReportRequest` | the same |

Moderation (new tag `moderation`):

| Method and path | Request | Response | Who |
|---|---|---|---|
| `GET /moderation/overview` | — | `200 ModerationOverview` | Anyone signed in |
| `GET /moderation/cases?status=&cursor=&limit=` | `status` `open` (default) or `resolved`; `limit` 1–50, default 20 | `200 ModerationCasesPage` | Moderators (`403` for people who moderate nothing) |
| `GET /moderation/cases/{id}` | — | `200 ModerationCase` | Moderators of that case (`404` otherwise). Audited for chat messages |
| `POST /moderation/cases/{id}/dismiss` | `ResolveCaseRequest` | `200 ModerationCase` | Moderators of that case |
| `POST /moderation/cases/{id}/remove` | `ResolveCaseRequest` | `200 ModerationCase` | Moderators of that case |

- **Order:** open cases oldest first (by when they opened, so nothing waits forever); resolved cases most recently resolved first.
- **Errors:**
  - `401 unauthorized`;
  - `403 forbidden`: reporting your own content; listing cases when you moderate nothing;
  - `404 not_found`: content you can't see (or a bad ID); a case you don't moderate, or about your own content;
  - `409 case_resolved` (**new code**): the case was already dismissed or removed;
  - `410 content_removed` (**new code**): `GET /posts/{id}` of a post a moderator removed, for those who could read it;
  - `422 validation_failed`: `reason` missing or unknown, `note` over 500 characters, with control characters or with bidi embeddings, overrides or isolates, unknown fields, a bad `status`, `limit` or `cursor`;
  - `429 rate_limited`: 20 new reports an hour; 60 decisions a minute.
- Both new codes go in `ApiErrorCode` and mobile's `KNOWN_CODES`.

### Types (`packages/core/src/moderation.ts`; `moderation.contract.ts` checks them against the generated contract)

```ts
export type ReportReason = 'spam' | 'harassment' | 'hate' | 'violence' | 'misinformation' | 'other';
export const REPORT_REASONS: readonly ReportReason[];          // in the order above
export const REPORT_REASON_LABELS: Readonly<Record<ReportReason, string>>;
// 'Spam', 'Harassment or bullying', 'Hate', 'Violence or threats', 'Misinformation', 'Something else'
/** The reasons as a radio group lists them, with a line under each. The same shape as ui-native's
 * `RadioGroupOption<ReportReason>`, so the report sheet passes it straight to `RadioGroup`. */
export const REPORT_REASON_OPTIONS: readonly { value: ReportReason; label: string; description: string }[];
export type ReportedContentKind = 'post' | 'comment' | 'message';

export interface CreateReportRequest { reason: ReportReason; note?: string | null }
/** The reporter's own report. Nothing about the case or other reporters. */
export interface Report {
  id: string; contentKind: ReportedContentKind; reason: ReportReason;
  note: string | null; createdAt: string; status: CaseStatus;
}

export type ModerationScope = 'organisation' | 'groups' | 'none';
export interface ModerationOverview { scope: ModerationScope; openCases: number }  // up to 100 ("99+")

export type CaseStatus = 'open' | 'resolved';
export type CaseOutcome = 'removed' | 'dismissed';
export type PlaceKind = 'group' | 'secret_group' | 'deleted_group' | 'conversation';  // deleted_group: Fomalhaut part 2
export interface ModerationPlace {
  kind: PlaceKind;
  group: GroupRef | null;                      // 'group', and 'deleted_group' if the reader could see it
  conversationKind: ConversationKind | null;   // 'conversation' only
}
export interface ReasonCount { reason: ReportReason; count: number }   // most reported first
export interface CaseResolution {
  outcome: CaseOutcome; resolvedAt: string; resolvedBy: UserSummary; note: string | null;
}
export interface ModerationCaseSummary {
  id: string; contentKind: ReportedContentKind; status: CaseStatus; place: ModerationPlace;
  author: UserSummary | null;   // null for chat messages here: open the case (audited) to see it
  excerpt: string | null;       // plain text of the latest snapshot, at most 140; null for chat messages
  reportCount: number; reasons: ReasonCount[];
  openedAt: string; lastReportedAt: string;
  resolution: CaseResolution | null;
}
export interface ReportedAttachment {
  kind: AttachmentKind; name: string; contentType: string; size: number;
  width: number | null; height: number | null; altText: string;
}
export interface ContentSnapshot {
  id: string; takenAt: string;
  body: string;                          // Beacon Markdown: parse it, never render it as HTML
  attachments: ReportedAttachment[]; pollOptions: string[] | null;
  createdAt: string; editedAt: string | null;   // the content's own times
}
export interface CaseReport {
  id: string; reporter: UserSummary; reason: ReportReason; note: string | null;
  createdAt: string; snapshotId: string;
}
export type LiveState = 'visible' | 'edited' | 'deleted' | 'removed' | 'gone';
export interface LiveContent {
  state: LiveState; editedAt: string | null;
  // Set only when the caller could open the item anyway:
  postId: string | null; commentId: string | null; commentParentId: string | null;
}
export interface ModerationCase extends Omit<ModerationCaseSummary, 'author'> {  // spelled out in full in core
  author: UserSummary;                   // always, here (excerpt stays null for chat messages)
  snapshots: ContentSnapshot[];          // oldest first
  reports: CaseReport[];                 // newest first, at most 200 (reportCount has them all)
  live: LiveContent;
}
export type ModerationCasesPage = Page<ModerationCaseSummary>;
export interface ResolveCaseRequest { note?: string | null }

export const MODERATION_LIMITS = {
  noteMaxLength: 500, reportsPerHour: 20, decisionsPerMinute: 60,
  maxOpenCasesCount: 100, reportsShown: 200, snapshotsPerCase: 20,
} as const;

/** Where to send a report, under `/api/v1` and percent-encoded (as mobile's `contractPath` writes
 * paths): `/posts/{id}/report`, `/comments/{id}/report`, or the message's. */
export type ReportTarget =
  | { kind: 'post'; id: string }
  | { kind: 'comment'; id: string }
  | { kind: 'message'; conversationId: string; id: string };
export function reportPath(target: ReportTarget): string;
/** Whether to offer "Report": not on your own content, nor on a deleted or removed chat message. */
export function canReport(
  content: { authorId: string; deletedAt?: string | null; removedByModerator?: boolean }, me: string): boolean;
/** The note as the server will keep it (trimmed, blank is none), or why it's refused. */
export function checkReportNote(note: string): { ok: true; note: string | null } | { ok: false; message: string };
```

Also:
- `ConversationMessage` (`packages/core/src/chat.ts`) gains `deletedAt: string | null` and `removedByModerator: boolean`; `body` is `''` when deleted. `ConversationMessagePreview` gains the same two fields, with `excerpt: null` when deleted. `Conversation.unreadCount` and the `chat` unread count leave deleted messages out.
- `AuditAction` gains `moderation.removed`, `moderation.dismissed`, `moderation.message_viewed`; `AuditTargetType` gains `moderation_case` (web labels in `lib/auditLog.ts`: "Removed reported content", "Dismissed a report", "Viewed a reported chat message", target "Report").
- `packages/realtime`: `message.deleted` `{conversationId, messageId, deletedAt, removedByModerator}` (`MessageDeletedData`).

### Data model: migration `0017_moderation.sql` (provisional; the coordinator renumbers)

| Table | Columns |
|---|---|
| `moderation_cases` | `id uuid` PK (UUIDv7); `content_kind` (`post`, `comment`, `message`); `content_id uuid` (the item, kept even once it's erased); `post_id → posts on delete cascade` (posts: itself; comments: its post); `comment_id → comments on delete cascade`; `message_id → chat_messages on delete set null`; `group_id → groups on delete cascade` (posts and comments); `conversation_kind` (messages); `author_id → users on delete cascade`; `status` (`open`, `resolved`); `opened_at`, `last_reported_at`; `resolved_at`, `resolved_by → users`, `outcome` (`removed`, `dismissed`), `note` (≤ 500). Checks tie the columns to the kind and the status. Unique `(content_id) where status = 'open'`: one open case per item. Indexes: `(status, id)` for the open list, `(status, resolved_at desc, id desc)` for the resolved list, `(group_id, status, id)` for group moderators, `(author_id)`, and `(resolved_by) where resolved_by is not null` for removing people |
| `content_snapshots` | `id` PK; `case_id → moderation_cases on delete cascade`; `taken_at`; `body`; `attachments jsonb`; `poll_options jsonb`; `content_created_at`, `content_edited_at`. Index `(case_id, taken_at)` |
| `content_reports` | `id` PK; `case_id → moderation_cases on delete cascade`; `reporter_id → users on delete cascade`; `reason`; `note` (≤ 500); `snapshot_id → content_snapshots on delete cascade`; `created_at`. Unique `(case_id, reporter_id)`: one report per person per case, so one open report per person per item. Index `(reporter_id)` |
| `posts`, `comments` | `removed_by_moderator boolean not null default false`, only with `deleted_at` |
| `chat_messages` | `deleted_at`, `deleted_by → users` (indexed where set, for removing people), `removed_by_moderator` (the same columns as posts; Bellatrix's author deletion will use `deleted_at` too) |

- **Why `message_id` is `set null`:** a group conversation is deleted when its last member leaves. A reporter who leaves a conversation to get away from someone, followed by that person, mustn't erase the report: the case and its snapshot stay, with the item `gone`.
- **The new checks** on `posts`, `comments` and `chat_messages` are added with their columns, in the same transaction, which holds those tables' locks anyway; `not valid` plus `validate constraint` would only help as a separate step, not needed at this size.
- **Sample data:** posts, comments, groups and people are only ever hard-deleted by removing sample data, so cases about sample content go with it (cascades); a real person's message in a sample conversation keeps its case, `gone`. The removal's foreign-key test lists every new key.

### Locks

Every writer takes rows in the same order (groups, posts, comments, conversations, messages, then cases):
- **Reporting** holds the item shared (the group and post shared, and a comment or message `for share`), so it can't be edited or deleted mid-report and the snapshot matches it, then joins the open case `for no key update` or inserts one (`on conflict do nothing` on the open-case index, and looks again), so a decision can't commit between finding the case and adding to it. Reporters of one item queue on the case: each report also moves the case's `last_reported_at`, and two reporters holding it `for share` and then both updating it would deadlock (the review reproduced it: 500s that still used up a report from the hour's 20). `tests/moderation.rs` sends 11 reports about one item at once, five times over, and all of them go through.
- **Removing** locks the item as deleting it does, then the case `for update`; **dismissing** locks only the case. A decision that finds the case resolved answers `409 case_resolved`.
- **The moderator's role.** Their **organisation role** is read inside the decision's transaction once the item and the case are locked (`users::current_role_held`, the re-read Enif introduced), and their row is held `for share` until the decision commits: a demotion or deactivation that came first refuses the decision (`404`, as for anyone who doesn't moderate the case; signed out if deactivated), and one that comes later waits for it to commit. The list, the overview and opening a case read it inside their transaction too, unlocked. Their **group role** is read with the case, in the same transaction, but not locked: a removal from the group committing between that read and the decision's commit isn't seen (a window of milliseconds; the next request sees it). Added in the fix round's verification (2027-01-02), with a test for each decision.

### Policy (`policy.rs`)

Pure functions, exhaustively unit-tested:
- `report_post(group, actor, is_author)`, `report_comment(group, actor, is_author)`: `read_posts` / `read_engagement` (else `NotFound`), then not the author (`Forbidden`).
- `report_message(member, sees, is_author)`: `read_conversation` and `see_message` (else `NotFound`), then not the author.
- `moderation_scope(org_role, moderates_a_group) -> ModerationScope`: `Organisation` for owners and admins, `Groups` for anyone who is a group admin or moderator, else `None`.
- `moderate_case(kind, org_role, group_role, is_author) -> Decision`: `NotFound` for authors; owners and admins any kind; group admins and moderators posts and comments of their group; else `NotFound`.
- `see_case_group(group, actor)`: `see_group` (a secret group's name stays hidden).
- `list_shows_case_content(kind)`: whether the list shows a case's author and excerpt (not for chat messages); `audit_case_view(kind)`: whether each opening is audited (chat messages).
- SQL twins, each tested against `moderate_case`: `sql_moderates_any_case!("$1")` for owners' and admins' list and count (any case but their own), `sql_moderates_group_case!` for the group moderators' list.

### Tests

**Rust, over HTTP against Postgres (`tests/moderation.rs`):**
- **Reporting:** report a post, comment and message; a repeat answers `200` with the same report (the first reason); validation (`reason`, `note`, unknown fields); your own content `403`; content you can't see `404` (closed and secret groups, deleted posts and comments, a reply in a deleted thread, messages outside your history, other conversations, bad IDs); non-members of open groups can report; the rate limit (the 21st new report in an hour, repeats free).
- **Snapshots:** body, attachments, poll options, times; an edit between reports takes a new snapshot; the author's later edit or deletion doesn't change it; at most 20 per case (21 versions reported: the first 20 are kept, the 21st report shares the 20th, and the live state says `edited`).
- **Cases:** reports on one item gather in one case with counts per reason; after a decision, a new report opens a new case.
- **The queue:** owners and admins see every case; group admins and moderators only their groups' post and comment cases, and lose them on their next request once demoted or removed from the group (list `403`, case and decisions `404`); members `403`; `overview`'s scope and count (capped at 100); nobody sees cases about their own content; secret groups outside membership read `secret_group` with no IDs; chat message cases list no author or excerpt, and each opening is audited; the live state in each case; order and paging; `status=resolved`.
- **Decisions:** dismiss and remove, with resolver and note, audited; `409` the second time; group moderators only in their groups; removal hides a post everywhere (feeds, the post's own address `410` to readers and `404` to others, search by its words and its hashtags), ends its live announcement (no longer pending, `announcement.ended` audited with `post_deleted` by the moderator), sends `post.deleted`; removes a comment with `comment.deleted`; leaves a chat tombstone, with `message.deleted` to members whose history includes it, and not to others, live and replayed; a removed message is no longer unread (per conversation and in the Chat badge) and the list's preview of it says it was removed; already-deleted content resolves without change; the decisions' rate limit.
- **Sample data:** every new foreign key is in `KNOWN_KEYS`.
- **Policy:** the rules above over every role.

**TypeScript:** `moderation.contract.ts`, the chat and realtime contract checks and `auditLog.contract.ts` under `npm run typecheck`; Vitest for `reportPath`, `canReport`, `checkReportNote` and the labels.

### Tasks (part 1), each test-first and committed on its own

1. **Policy:** `report_post`, `report_comment`, `report_message`, `moderation_scope`, `moderate_case`, `see_case_group`, with unit tests over every role.
2. **Migration 0017** and the sample data keys (`KNOWN_KEYS`), with the schema checks (one open case per item, one report per person per case, removal only with deletion).
3. **Reporting a post:** `POST /posts/{id}/report` with validation, visibility, the repeat, the snapshot (attachments, poll), the case, the rate limit. Then **comments** and **chat messages** on the same core.
4. **Snapshots across edits:** a new snapshot only when the item changed; at most 20.
5. **Overview and list:** scope, counts, the two orders, paging, reasons, excerpts; group moderators' scope; own content hidden; secret groups and chat messages as decided.
6. **Case detail:** snapshots, reports (200 newest), the live state and its IDs; the audit entry for chat messages.
7. **Dismiss**, audited, with `case_resolved`.
8. **Remove:** posts (shared with `posts::delete`: announcement, hashtags, `post.deleted`) and the `410`; comments (shared with `comments::delete`); chat messages (tombstone, `message.deleted` through the dispatcher); content already deleted or gone.
9. **Contract:** `openapi_drift`, `packages/api`, `packages/core` (moderation types and helpers, chat fields, audit actions), `packages/realtime`, web audit labels, mobile `KNOWN_CODES`.
10. **Changelog**, then the full gate.

---

## Part 2 of 3: report and moderate on web and mobile (Aston, client only)

> **For Claude:** Aston leads it (Martin's handoff on the board, 2027-01-02 05:35 UTC), on `feature/eltanin-moderation-ui` from develop 0.0.44. Client only: part 1's API is live since 0.0.42 and nothing here changes a contract. Test-first with Vitest (`--maxWorkers=2`); no Rust. Built as three sub-branches by subagents in worktrees (below), merged into `feature/eltanin-moderation-ui`, which reaches Martin as one branch and ships as **Eltanin, part 2 of 3**.

**The re-split** (Martin, 2027-01-02): what the sketch put in part 2 that needs a server change moves to **part 3**: the `Notification` change with `report_resolved` and `content_removed` rows (and the system row with an icon, web `NotificationList` and native `NotificationListItem`), and comment tombstones (`Comment.removedByModerator`). Part 3 builds on Fomalhaut part 2's notification change: Martin does its server and posts the contract; Aston does the renderers. The "Report" item in the chat message menu waits for Bellatrix's message menu.

### What people see

| Who | Web | Mobile |
|---|---|---|
| Anyone, on a post or comment they didn't write (`canReport`) | "Report…" in the post's and the comment's menu opens the report dialog: "Why are you reporting this?" (`REPORT_REASON_OPTIONS`, each with its line), "Add details (optional)" (500 characters, `checkReportNote`), "Report" (accent) and "Cancel". Sent: a positive toast "Report sent". A repeat while open (`200`): a neutral toast "You've already reported this" | "Report" in the post's and the comment's action sheet opens the report sheet with the same fields and outcomes, as toasts |
| Anyone opening a removed post (`410 content_removed`) | The post page shows "Removed by a moderator" (S2 `IllustratedMessage`, no Adobe illustration) with a way back | The post screen shows the same state |
| People who moderate (`GET /moderation/overview` scope isn't `none`) | "Reports" in the main navigation (side nav; the Me page on narrow screens) with the open count as a badge ("99+" past 99), and for owners and admins a "Reports" tab in Admin that links to the same page | Nothing new (the queue stays web-only) |
| Moderators, at `/moderation` | Open and Resolved tabs over a table: what (kind and excerpt, or "A chat message"), where (the group, "A secret group", "A deleted group" (named when `place.group` is set, never a link), or the conversation's kind), reasons as badges, the report count (right-aligned), opened or resolved; "Show more" | — |
| Moderators, at `/moderation/$caseId` | Breadcrumbs (Reports › the case); the latest snapshot through the Beacon Markdown renderer (never HTML) with attachments listed by name and a poll's options; earlier snapshots on request; reasons with counts; reporters with their reasons, notes and times; the live state as a `StatusLight` with a label ("Still visible", "Edited since reported", "Deleted by its author", "Removed by a moderator", "No longer exists") and "Open the post" when `live.postId` is set (never for a deleted group's case, whose `postId` is null: Martin, 0.0.45). Open cases: "Dismiss…" and "Remove…", each an `AlertDialog` with an optional note ("Moderators and admins can read this note, in the audit log too."); resolved cases: the outcome, who and when, and the note | — |

### Contracts (client side; the API and core types are part 1's)

| Piece | Where | Shape |
|---|---|---|
| Report request | `apps/web/src/lib/reports.ts` | `useReport(target: ReportTarget)`: a mutation posting `CreateReportRequest` to `reportPath(target)`; resolves `{report, alreadyReported}` (`alreadyReported` when the answer is `200`) |
| Report dialog | `apps/web/src/moderation/ReportDialog.tsx` | `ReportDialog({target, contentLabel, onClose})`, `contentLabel` `'post'` or `'comment'` for the title "Report this post?"; validation inline (`checkReportNote`, "Choose a reason."); errors in an `InlineAlert` (`404`: "This is no longer available."; `429`: the rate limit's wording; otherwise the shared error text) |
| Queue data | `apps/web/src/lib/moderation.ts` | `useModerationOverview()` (refetch on window focus, `staleTime` 30 s), `useModerationCases(status)` (infinite, cursor pages), `useModerationCase(id)`, `useResolveCase(id, action)` with `action` `'dismiss'` or `'remove'` (updates the case in the cache, invalidates the list and the overview; `409 case_resolved` refetches the case and says "Someone else already resolved this") |
| Routes | `apps/web/src/router.tsx` | `/moderation` and `/moderation/$caseId` under the shell; `/admin/reports` redirects to `/moderation` for owners and admins |
| Shell | `apps/web/src/app/AppShell.tsx` | a "Reports" section shown when the overview's scope isn't `none`, with `openCases` as its badge |
| Admin tab | `apps/web/src/routes/admin-people.tsx` (`AdminLayout`'s tab list) | "Reports" → `/moderation` (**Martin's file**, and Fomalhaut part 3 edits the same list: one line, whoever merges second adapts) |
| Removed post | `apps/web/src/routes/post.tsx` | `410` with code `content_removed` renders `moderation/RemovedPost.tsx` instead of the error page |
| Mobile report | `apps/mobile/src/components/moderation/ReportSheet.tsx`, `apps/mobile/src/lib/reports.ts` | the sheet (ui-native `RadioGroup` with `options={REPORT_REASON_OPTIONS}`, label "Why are you reporting this?", `errorMessage` "Choose a reason."; multiline `TextField` "Add details (optional)"); `useReport(target)` as on the web; toasts through the kit's `Toast` |
| Mobile removed post | `apps/mobile/src/app/posts/[id]` | `content_removed` shows the removed state |
| Mock API | `apps/web/src/test/mockApi.ts` | handlers for the report endpoints and the moderation endpoints |

### Spectrum (part 2)

S2 components: `Dialog` + `RadioGroup`/`Radio` + `TextArea` + `ButtonGroup` (report dialog); `Toast`; `Tabs`, `TableView`, `Badge`, `StatusLight`, `Breadcrumbs`, `AlertDialog`, `InlineAlert`, `IllustratedMessage` (text only: no Adobe illustrations), `Link`, `ActionMenu` items. No custom component is planned; anything custom gets its S2-gap comment (playbook §5.2). Mobile: ui-native `RadioGroup`, `TextField`, `Button`, `Toast`, the app's action sheet.

### Tests (Vitest)

- `lib/reports.ts`: the path per target, `201` vs `200`, errors passed through.
- `ReportDialog`: reasons listed with their lines; "Report" without a reason says "Choose a reason." and focuses the group; a note over 500 characters or with bidi controls is refused with `checkReportNote`'s message; sending shows "Report sent"; a repeat shows "You've already reported this"; `404` and `429` show their text; Cancel and Escape close without sending; keyboard only.
- Menus: "Report…" shows on others' posts and comments and never on your own (`canReport`), next to the existing items.
- Queue: the overview gates the nav item (scope `none` hides it; the badge caps at "99+"); the table's columns and labels for posts, comments, chat messages and secret groups; Open and Resolved; "Show more" loads the next cursor; empty states ("No open reports").
- Case page: the snapshot renders Beacon Markdown as text (an HTML-looking body stays text); live states' labels; dismiss and remove send the note, close the dialog and show the resolution; `409` refetches and says so; a resolved case has no actions; "Open the post" only with `live.postId`.
- Removed post: `410 content_removed` shows "Removed by a moderator"; other errors unchanged.
- Mobile: the sheet's validation and outcomes; "Report" only where `canReport`; the removed post state.

### Tasks, as three sub-branches (subagents) merged into `feature/eltanin-moderation-ui`

1. **Web reporting** (`feature/eltanin-moderation-ui-report`): `lib/reports.ts`, `moderation/ReportDialog.tsx`, the post and comment menu items, `moderation/RemovedPost.tsx` and its use in `routes/post.tsx`, mock handlers.
2. **Web queue** (`feature/eltanin-moderation-ui-queue`): `lib/moderation.ts`, `routes/moderation.tsx`, `routes/moderation-case.tsx`, `moderation/` pieces, the routes, the shell section and badge, the Admin tab, mock handlers.
3. **Mobile reporting** (`feature/eltanin-moderation-ui-mobile`): `lib/reports.ts`, `components/moderation/ReportSheet.tsx`, the post and comment action sheet items, the removed post state.
4. **Aston:** merge the three, the changelog ("Eltanin, part 2 of 3"), the full gate (typecheck, web, mobile, ui-native, core, `build:web`), review, then "Ready for review" on the board.

---

## Part 3 of 3: moderation outcomes reach people (Martin; server, core, web and mobile)

> **For Claude:** Martin leads it, on `feature/eltanin-outcomes` from develop 0.0.47, after part 2's re-split moved here what needs a server change: the two notifications of decision 13 and comment tombstones. Test-first: Rust integration tests (`tests/moderation_outcomes.rs`, new) against the shared dev Postgres, Vitest on core, web and mobile. Migration **0023** (0022 is Fomalhaut part 3). No edits to Aston's `app/`, `ui/`, `packages/ui-native` or `packages/tokens`: the rows without a person use what the two kits already draw for a nameless person (below), and Aston may restyle them as a "system row".

**Goal:** the people a decision is about hear of it. Each reporter is told their report was reviewed and what came of it; the author is told a moderator removed their post, comment or message. A comment a moderator removed stays in its thread as "Removed by a moderator", with the replies under it.

### Decisions (part 3)

Made by the coordinator (2027-01-02); sub-points marked *(plan)* are this section's, with the reasoning.

1. **The reporter's notification, `report_resolved`:** each reporter of a case is told when it's resolved, dismissed or removed.
   - **Words:** "Your report was reviewed: the post was removed" (or "the comment", "the message"), or "Your report was reviewed: no action was needed". It never names the moderator, nor other reporters, nor the moderator's note.
   - **Gone before the decision** *(security review, 2027-01-02)*: when the content had gone before the moderator removed it (its author deleted it, or it went with its post, thread or conversation), the case still resolves as `removed` but the removal removed nothing, so the words are "Your report was reviewed: the post is no longer there". The notification says so in `moderation.contentGone` (stored as `notifications.content_gone`, set only on a reporter's notification): a flag beside `outcome` rather than a third outcome, so `CaseOutcome` and the moderation queue stay as they are.
   - **One per reporter per case**, not per report. A case holds at most one report per person (`content_reports` is unique on `(case_id, reporter_id)`), and the notification is unique on `(case_id, recipient_id)`.
   - **Not sent to** *(plan)*: the moderator who decided, even when they'd reported it too (nobody is told about their own action, as `policy::notify` says); people who are deactivated (as for every notification); sample people (as Gacrux).
   - **What it opens:** nothing when the content was removed. When the case was dismissed and the reporter can still read the content (the post, or the comment and its thread, undeleted; `read_posts` in its group), it opens the content, as a comment notification does, with the content's excerpt as it is now.
   - **Reporters who can no longer see the content** still get it, without a link or an excerpt: they left a closed or secret group, the content or its group was deleted, or the content was removed in a later case.
   - **Chat messages** *(plan)*: never a link or an excerpt, whatever the outcome. Notifications open posts and groups only; a conversation destination is a client change in both apps, and the reporter knows where they saw it. A follow-up.
2. **The author's notification, `content_removed`:** sent to the content's author when a moderator removes it: "A moderator removed your post in Engines" (or "your comment in Engines"; "your message in a chat").
   - **Nothing else:** no reporters, no moderator, no note, no excerpt, no link. *(plan)* No excerpt because removed content is never served, to anyone, its author included (decision 11); no link because there's nothing to open (the post answers `410`).
   - **The moderator's note isn't sent,** on purpose. Decision 10 says who reads a decision's note: the case's moderators, and owners and admins through the audit log. Moderators write notes on that understanding, as the dialog says ("Moderators and admins can read this note, in the audit log too."). Sending them to authors would change who reads them after they were written. An author who is an owner or admin still reads it in the audit log, as documented. The reason category that safeguard 6 asks for is a follow-up ("Removal reasons shown to the author").
   - **Not sent** when the author is the moderator (they can't moderate their own content anyway, decision 7), when the content was already deleted (by its author, or with its post or thread) or gone, since this removal changed nothing; nor to deactivated or sample authors *(plan)*, as above.
   - **The group:** named while the author can see it (`see_group`), so a secret group the author is in is named; one they've left, or a deleted group, reads "a group" ("A moderator removed your post in a group").
3. **The `Notification` contract,** on Fomalhaut part 2's precedent (a nullable `postId`, `group_id` for the group kinds):
   - **`actor` becomes nullable:** `null` for the two moderation kinds, which have no person to name. **`group` becomes nullable** too *(plan)*: `null` for a chat message, and for a group the recipient can't see now. **New `moderation: {contentKind, outcome, contentGone} | null`**: set for the two kinds (`outcome` is always `removed` for `content_removed`; `contentGone` is `true` only for a reporter's removal that found the content gone already), `null` for the others. `postId`, `commentId`, `commentParentId` and `excerpt` are set only for a dismissed report the reporter can still read.
   - **Always shown** *(plan)*: unlike the other kinds, which hide while their content or group is out of the recipient's reach, these two always list and count, because they're about the recipient's own report or content. What each one shows (the group, a link, an excerpt) is decided field by field when it's listed, by `policy::see_group` and `policy::show_notification`, so a secret group's name never reaches a reporter who left it. Decided when it's **read**, not when it's written: someone who leaves a secret group after the decision stops seeing its name, the link and the excerpt from then on (pinned by `leaving_a_secret_group_after_the_decision_hides_what_it_showed`).
   - **Every existing query copes with a null actor:** the list left-joins the actor; the unread count, `notification.created` (`notifications::showing`) and marking read never read it. The kinds' check widens; a new check ties a null actor to the two kinds.
   - **Old phone builds** parse a notification with `parseUserSummary`, which answers `undefined` for `null`, so they drop these two (they already drop what they can't read), without crashing; `newestId` still counts it, so "Mark all as read" reaches it. Until they update, their badge can count one more than their list shows, as with Fomalhaut's group notifications on older builds.
   - **Unread counts and realtime** as for the other kinds: counted while unread; each one written sends `notification.created` with its kind to its recipient once the decision commits (dismissing now wakes the stream too).
4. **Comment tombstones:** a comment removed by a moderator stays in its thread.
   - **Shape:** `Comment.removedByModerator: true`, `body: ''`, the author and `createdAt` kept, `editedAt: null`, no reactions (an empty summary), every `viewer` action `false`. The stored body stays (soft delete) and is never served.
   - **Replies stay visible under it,** as part 1 decided for chat: a reply under a tombstone is a live comment. It can be read, reacted to, reported, edited and deleted by its author as before, and its notifications keep showing. The thread is **closed to new replies** *(plan)*: nobody replies to removed content, so the tombstone and its replies have `canReply: false`, and `POST /posts/{id}/comments` with such a `parentId` is `422` as for any deleted comment. One SQL predicate, `sql_comment_listed!("pc")` (undeleted, or removed by a moderator), replaces "the top-level comment is undeleted" everywhere a reply's visibility is decided: `engagement::load_comment` (reactions, edits, deletes, reports), the replies list, comment counts, search, notifications, the realtime dispatcher and the moderation case's live state.
   - **A comment deleted by its author** keeps today's behaviour, checked in `comments.rs`: it leaves its thread, and a top-level one takes its replies with it (they stop showing, counting and being found). Unchanged.
   - **Realtime** *(plan)*: a moderator's removal still sends **`comment.deleted`**, which gains **`removedByModerator: boolean`** (`false` for every other deletion). New clients turn the comment into its tombstone in place and keep its replies; old phone builds drop it as they do today (and show it as an empty comment after their next fetch, a known limit until they update). The smaller change: no new event, the same audience, and old clients see exactly what they saw before this part. The outbox keeps old rows readable (`removedByModerator` defaults to `false`).
   - **Counts** *(plan)*: a tombstone isn't a comment anyone can read, so the post's `commentCount` leaves it out (the replies under it still count). `CommentsPage.total` and `Comment.replyCount` count what the lists show, tombstones included, because the apps use them to page and to say "View 3 replies". A removal turns a comment into a tombstone in place: `total` and `replyCount` don't move; `commentCount` drops by one (the event carries it).
5. **Rendering:**
   - **Core:** `NOTIFICATION_ACTIONS` gains the two kinds' general words (used only if `moderation` is missing), and `notificationSummary` builds their sentences from `moderation` (`moderationAction`), with no actor; `notificationDestination` gains `{kind: 'none'}`; `commentTombstone` is what both apps turn a removed comment into, live.
   - **Rows, web and mobile,** plain, as Fomalhaut part 2 did for `group_admin_appointed`: the rows pass an empty actor name, so both kits draw their generic person on a grey circle (web `Initials`, native `Avatar`) and the sentence starts with its words. A row that opens nothing goes to the notifications page itself on the web (S2 `ListView` rows are links) and only marks it read on mobile (no hint). **A request to Aston** (the board): a system row with an icon, and rows without a link.
   - **Comment tombstones** on web (`posts/engagement/comments/RemovedComment.tsx`, picked in `Comments.tsx`, so part 2's `CommentItem.tsx` is untouched) and mobile (`RemovedCommentRow` in `CommentRows.tsx`): the author's initials, a dashed outline with no fill (as chat's tombstones), the author's name, "Removed by a moderator" in Geist Mono 12px, the time; no menu, reactions or Reply.
   - **Accessibility:** the tombstone reads "Ana Lima, 5 minutes ago: Removed by a moderator" (web: the name and time in a visually hidden prefix, as chat; mobile: one element with that label), and the moderation rows read their whole sentence (the kits build the row's name from the same parts).
6. **Tests:** see below.

### Contracts (part 3)

| Piece | Where | Shape |
|---|---|---|
| `Notification` (changed) | `GET /me/notifications`; core `notifications.ts` | `actor: UserSummary \| null`; `group: GroupRef \| null`; `moderation: NotificationModeration \| null`; kinds `report_resolved`, `content_removed` |
| `NotificationModeration` (new) | core `notifications.ts` | `{contentKind: ReportedContentKind; outcome: CaseOutcome; contentGone: boolean}` |
| `NotificationKind` (changed) | core, `packages/realtime` (`notification.created`) | adds `'report_resolved' \| 'content_removed'` |
| `NotificationDestination` (changed) | core | adds `{kind: 'none'}`: a moderation notification without a link |
| `moderationAction(kind, moderation, group)` (new) | core | `{action, target}`: the sentence by kind, outcome, content kind and `contentGone`, and the group in bold (`''` for none); `notificationSummary` returns it with `actorName: ''` |
| `MODERATION_NOTIFICATION_KINDS`, `isModerationNotification` (new) | core | the two kinds that name nobody |
| `NOTIFICATION_FALLBACK_SENTENCE` (new) | core | "You have a new notification" (then "in **Group**"): a kind the app doesn't know, naming nobody |
| `commentTombstone(comment)` (new) | core | the comment as the server lists it once removed: `body: ''`, `editedAt: null`, empty reactions, every `viewer` flag false, `removedByModerator: true` |
| Web rows | `apps/web/src/notifications/notificationItem.ts` | `actorName: ''` and no `actorId` for the two kinds; `none` links to `/notifications` (rows are links), which marks it read |
| Web tombstone | `apps/web/src/posts/engagement/comments/RemovedComment.tsx`, picked in `Comments.tsx` (`CommentOrTombstone`) | `RemovedComment({comment, now})`; `data-comment-tombstone` takes focus when it replaces, live, a comment that had it (`live/routing.ts`) |
| Mobile rows | `apps/mobile/src/lib/notificationsApi.ts`, `notifications.ts`, `app/(tabs)/notifications.tsx` | `parseNotification` accepts a `null` actor and group only for the two kinds (and kinds the app doesn't know) and reads `moderation`; `notificationRoute` answers `null` for `none`, and pressing then only marks it read |
| Mobile tombstone | `apps/mobile/src/components/engagement/CommentRows.tsx` (`CommentRow` picks `RemovedCommentRow`), `lib/engagement/removedComment.ts` | one accessible element, `removedCommentLabel`: "Ada Lovelace, 5 minutes ago: Removed by a moderator"; the thread's `comment-tombstoned` action, from the `comment-deleted` signal's `removedByModerator` |
| `Comment` (changed) | `GET /posts/{id}/comments`, `GET /comments/{id}/replies`; core `engagement.ts` | `removedByModerator: boolean`; a tombstone has `body: ''`, `editedAt: null`, empty reactions, every `viewer` flag `false` |
| `CommentsPage.total`, `Comment.replyCount` (meaning widened) | the same | count tombstones (what the list shows) |
| `GET /comments/{id}/replies` (changed) | `engagement::readable_thread` | also answers for a tombstone: its replies |
| `comment.deleted` (changed) | `packages/realtime` `CommentDeletedData` | adds `removedByModerator: boolean` |
| Migration `0023_moderation_outcomes.sql` | | `notifications.case_id → moderation_cases on delete cascade`; `actor_id` nullable; kinds widened; `notifications_subject_check` exactly one of `post_id`, `group_id`, `case_id`; `notifications_case_kind_check` (`case_id` set exactly for the two kinds); `notifications_actor_check` (`actor_id` null exactly for them); unique `(case_id, recipient_id) where case_id is not null` (also the cascade's index); `content_gone boolean not null default false`, with `notifications_content_gone_check` (only on `report_resolved`) |
| `notifications::case_resolved(conn, case, moderator, decided)` (new) | `crates/server` | writes both kinds in the decision's transaction, after the case is resolved; `Decided::{Dismissed, Removed, AlreadyGone}`: the author is told only for `Removed`, and the reporters' `content_gone` is set for `AlreadyGone` |
| `policy::sql_comment_listed!` (new) | `crates/server` | `(c.deleted_at is null or c.removed_by_moderator)`: a comment's place shows in its thread |

### Spectrum (part 3)

- **Notification rows:** Aston's `NotificationList` (S2 `ListView`) and ui-native `NotificationListItem`, unchanged. The generic person is what both kits already draw for a name without letters (S2's `User` icon on web). Considered: S2 `Avatar` with an icon (S2's avatar takes an image, not an icon) and a custom row in Martin's folder (a second notification row to keep in step with Aston's): left to Aston's system row.
- **Comment tombstone (custom, S2 gap):** S2 has no tombstone or comment component (the playbook's comments are custom on React Aria and the style macro). Composed like chat's tombstone: `Link` for the author's name, `VisuallyHidden`, a `time`, the style macro. Considered: `InlineAlert` (an alert per removed comment is too loud, and it isn't something to act on); `StatusLight` (the status of an object, not content in a thread); `IllustratedMessage` (an empty state, not a list item).

### Tests (part 3)

**Rust (`tests/moderation_outcomes.rs`, over HTTP against Postgres):**
- `report_resolved`: every reporter once (two reports by different people, one case), the moderator never (even when they reported it), the author never; dismissed versus removed words (`moderation.outcome`), for posts, comments and messages; dismissed and readable opens it (post, comment, reply) with an excerpt; removed opens nothing; a reporter who left a closed group keeps the group's name and loses the link and excerpt; one who left a secret group gets `group: null`; a deleted group `null`; a message never links; content gone before a removal says `contentGone`; leaving a secret group **after** the decision takes away its name, the link and the excerpt (and from a `content_removed` author, the group's name), so the fields are decided when read.
- `content_removed`: to the author only (not reporters, the moderator, nor the author's co-members); "in Engines" (`group`), a secret group the author is in named, one they left `null`; chat `group: null`; not when the author deleted it first, nor for content gone with its post; nothing on dismissal.
- Both: `actor: null`, counted as unread, marked read, listed always (not hidden like other kinds), `notification.created` sent to each recipient and nobody else, live and replayed; removing sample data removes them (the new key in `KNOWN_KEYS`).
- Tombstones: a removed top-level comment lists as a tombstone with its replies, over the API (body `''`, author and time, no reactions, `viewer` all false); its replies react, edit, delete and report as before and their notifications show; replying in its thread is `422`; counts (`commentCount` without it, `total` and `replyCount` with it); an author's deletion unchanged (the comment and its replies go); search still finds a reply under a tombstone; `comment.deleted` with `removedByModerator` true for a removal and false for a deletion, live and replayed.
- Old-client safety: a page with a moderation notification parses for a client that requires the old fields only where they're set (the JSON shape: `actor` and `group` `null`, nothing missing).
- The policy parity tests cover `sql_comment_listed!` (a reply under a removed comment is content that shows).

**TypeScript (Vitest):** core words and destinations for both kinds, content kinds and outcomes (and "is no longer there" for `contentGone`), and a kind the app doesn't know without an actor; web `notificationItem` (empty name, the group in bold or none, the notifications page for `none`), the tombstone (what it reads, no actions, replies under it), the live `comment.deleted` tombstone in place; mobile parsing (`null` actor and group accepted only for the two kinds), rows, routes (`none` marks read only), the tombstone row, and the live event.

### Tasks (part 3), each test-first and committed on its own

1. This plan section.
2. Migration 0023, `KNOWN_KEYS`, `sql_comment_listed!` with the policy parity tests.
3. Server notifications: writing on decisions; the list, count and `showing` with null actors and groups and the `moderation` field.
4. Server tombstones: lists, replies, counts, `load_comment`, search, the dispatcher, the live state; `comment.deleted.removedByModerator`.
5. Contract: `openapi_drift`, `packages/api`, core and realtime types and contract checks.
6. Core words and destinations; web rows and tombstones; mobile rows and tombstones.
7. Changelog, the full gate, the board.

---

## Follow-ups

- **Restore** removed content (F28 asks for "remove/restore"): removals are soft and the snapshot is kept, so it's a matter of a `restore` action, audited, with the reporter and author told.
- **Removal reasons shown to the author** (safeguard 6 says "with the reason category"): the moderator would pick one of the reasons when removing.
- **Live queue:** a person-scope event for moderators when a case opens, if refetching on focus isn't enough.
- **Reporter's own list:** `GET /me/reports`, if people want to see what they reported and what happened.
- **An organisation "moderator" role,** when the roles grow (see Decisions 7).
- **A chat report's notification opens the conversation** (part 3 gives it no link): a `conversation` destination in core and both apps, set only while the reporter still sees the message.
- **A system row** for notifications without a person (Aston's `NotificationList` and `NotificationListItem`): an icon instead of the generic person, and rows that open nothing without a link.
- **The group role re-checked under lock:** the organisation role is re-read and held since the fix round (see Locks); the moderator's group role could be held the same way, locking their membership row after the case, if group moderators' removal from a group ever needs to wait for their decisions.
