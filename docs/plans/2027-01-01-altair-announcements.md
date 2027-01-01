# Altair: company announcements, server side (dark)

> **For Claude:** one track (`feature/altair-announcements`, from `origin/develop`), test-first (superpowers:test-driven-development). Server only: no web or mobile UI in this release. Ankaa (web) and Antares (mobile) build on it with Aston's `AnnouncementBanner` and `AnnouncementStrip` (web) and native `AnnouncementBanner`.

**Goal:** the organisation's owners and admins turn one of their posts in the company group ("Everyone") into a company announcement. It stays pinned for everyone who can read it until they acknowledge it (or dismiss it, when it doesn't ask for acknowledgement), and its author and the organisation's owners and admins see who has and who hasn't acknowledged it. An announcement can be ended, which unpins it for everyone, or un-published, which takes it back; the post stays either way.

**Feature:** F18 in `docs/research/workplace-features.md`. The design doc (§1) promises "announcements pinned until acknowledged", and §5 an announcements strip above the home feed.

**Not in this release:**
- Any web or mobile UI (Ankaa, Antares).
- A comms admin role. The rule for who publishes is one policy function, `policy::can_publish_announcements`, so the role can join it later without touching the handlers.
- Editing an announcement's title or its acknowledgement setting: un-publish it and publish it again (acknowledgements start afresh).
- Scheduled announcements, announcements outside the company group, reminders and notifications (those come with Alnilam and push), and a `Post.announcement` field (clients link from a banner to `/posts/{postId}` and can carry the announcement's ID along; add the field if Ankaa's post page needs it).
- Realtime delivery: the events are defined and their hook is in place (see Realtime), but nothing is sent until Aldebaran's stream is there.

---

## Contracts

### Rules

**Who publishes, ends and un-publishes:** the organisation's owners and admins (`policy::can_publish_announcements(org_role)`).

**Publishing** (`POST /announcements`) promotes a post; there's no separate way to create one. The web composer will post to the company group, then publish.
- The post must be undeleted, in the company group, and written by the caller: owners and admins can't put someone else's words at the top of everyone's feed.
- Why promotion rather than a new kind of post: posting already does the Markdown checks, attachments, polls, mentions, hashtags, link previews and `Idempotency-Key`, and three features in flight (Aldebaran, Alnilam, Capella) hook into the post writers. Promotion reuses all of it and adds no field to `Post` or its requests.
- `title`: required, one line of 1 to 120 characters after trimming, with the rules of group names (no control characters, no invisible formatting characters, not blank). The banners need a title, and posts have none.
- `requiresAcknowledgement`: `true` by default. When `false`, people dismiss the announcement instead; both are the same request (see Acknowledging).
- A post can be one announcement at a time: publishing a post that's already a live or ended announcement answers `409 announcement_exists`. An un-published announcement frees its post to be published again, as a new announcement.
- At most **3 live announcements** at once, across the organisation (`409 announcement_limit`), like a group's 3 pinned posts: a strip of more than three banners stops being calm. End one to publish another.

**States.** An announcement is **live** from publication until it's **ended** or **un-published**, or its post is deleted.
- **Ending** (`POST /announcements/{id}/end`) unpins it for everyone. It stays an announcement, readable with its report, which stops changing: an ended announcement takes no more acknowledgements (`409 announcement_ended`), and its audience is fixed at the moment it ended (see Audience). Ending an ended announcement changes nothing, answers as if it had, and adds no audit entry (the 0.0.3 rule for no-ops).
- **Un-publishing** (`DELETE /announcements/{id}`) takes it back, live or ended: for a mistake, or to change its title. It disappears from the API (404 from then on) and its post is an ordinary post again. The rows stay in the database, acknowledgements included, for the audit trail; they're not in the API.
- **Deleting the post** removes the announcement with it: everything about it answers 404 and it no longer counts towards the limit. Who may delete a post is unchanged (its author; the company group's admins and moderators).
  - A live announcement is ended in the deletion's transaction (the post's row, then the announcement's, the order every writer locks them in), by whoever deletes the post, and audited as `announcement.ended` with the reason `post_deleted`. So an announcement never leaves everyone's feed off the record, even when its author has lost the right to end it.
- **Deactivated authors:** their live announcements stay live until an owner or admin ends them. Whether the web and mobile apps flag that is Ankaa's and Antares's call.
- **Edits after acknowledgement:** the post can still be edited, and acknowledgements aren't reset or flagged when it is. The post shows "Edited"; whether to say more is Ankaa's call.

**Reading.** Everything about an announcement follows its post: whoever can't read the post gets `404 not_found` (`policy::read_engagement`, as for comments and reactions). The company group is open, so today every active person can read every announcement.

**Pinned until acknowledged.** `GET /announcements/pending` gives the caller the live announcements they can read and haven't acknowledged, newest published first. It leaves out announcements the caller published themselves: their author needn't acknowledge their own words.

**Acknowledging** (`POST /announcements/{id}/acknowledge`).
- One request for both kinds: it acknowledges an announcement that requires acknowledgement and dismisses one that doesn't. Either way the announcement is no longer pending for the caller, on any device. Clients label the button "Acknowledge" or "Dismiss" from `requiresAcknowledgement`.
- Records who and when (`announcement_acknowledgements`). Idempotent: repeating it changes nothing and answers with the first time.
- Anyone who can read a live announcement, except its author (`403 forbidden`). An ended one answers `409 announcement_ended`.
- Acknowledging and ending queue for each other (the acknowledgement takes a share lock on the announcement, ending an update lock), so nothing is acknowledged after an announcement ended.

**Tracking.** The announcement's author and the organisation's owners and admins (`policy::see_announcement_report`) see:
- `report: {audience, acknowledged}` on the announcement (`null` for everyone else, and always `null` in the pending list, which the banners poll and never show it in: `viewer.canSeeReport` still says who may read it);
- `GET /announcements/{id}/acknowledgements?status=acknowledged|pending`: who has (newest acknowledgement first) and who hasn't (by name), paginated, each page with its `total`.
- An author who is no longer an owner or admin still sees their announcement's report, but can no longer end or un-publish it.
- For an announcement that doesn't require acknowledgement, the same numbers count dismissals.

**Audience** (decided: the current members, not a snapshot at publication).
- The audience is worked out when asked, never stored: the active members of the announcement's group (the company group, so everyone who can sign in) who joined it before the announcement ended (while it's live: before now), except its author and sample data's made-up people (who can't sign in, so they'd only fill the "hasn't" list).
- Why not a snapshot at publication: the announcement is pinned for everyone who can read it, newcomers included (a new policy applies to them too), so they belong in the audience; a snapshot would also write 3,000 rows per announcement. Ending fixes the audience through `joined_at`, so people who arrive after the end never count as "hasn't acknowledged".
- People deactivated since leave the audience, and their acknowledgements leave the counts and lists (as member lists leave them out). Their rows stay.

**Answer order,** everywhere: `404`, then `403`, then `409`, then `422`, then `429`. Handlers decide everything they can before taking locks, then decide again under them.

### Limits

| What | Limit |
|---|---|
| Live announcements | 3 at once, organisation-wide (`409 announcement_limit`) |
| Title | 1 to 120 characters, one line |
| Excerpt | the post's plain text (Markdown stripped, whitespace collapsed to single spaces), cut at a word boundary to at most 280 characters with "…"; empty for a post with only attachments |
| Publishing | 10 an hour per person (`429 rate_limited` with `Retry-After`), so a runaway script can't pin and unpin the whole company's feed |
| Acknowledging | shares the 120-a-minute limit of reactions and votes |
| Ending, un-publishing | no limit of their own (owners and admins, audited) |
| Lists | `limit` 1 to 50, default 20, with opaque cursors, as everywhere |

### API (`/api/v1`, JSON, camelCase; every endpoint in the OpenAPI contract, tag `announcements`)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `POST /announcements` | owners and admins, the post's author | `PublishAnnouncementRequest` | `201 Announcement` |
| `GET /announcements` | session | `?cursor=&limit=` | `AnnouncementPage`: live and ended announcements the caller can read, newest published first (for Ankaa's report page) |
| `GET /announcements/pending` | session | — | `PendingAnnouncements`: the caller's pending announcements, newest published first (at most 3: no pagination), with `report: null` |
| `GET /announcements/{id}` | can read it | — | `Announcement` |
| `POST /announcements/{id}/acknowledge` | can read it, not its author | — | `Announcement`, with `viewer.acknowledgedAt` |
| `POST /announcements/{id}/end` | owners and admins | — | `Announcement` |
| `DELETE /announcements/{id}` | owners and admins | — | `204` |
| `GET /announcements/{id}/acknowledgements` | its author, owners and admins | `?status=acknowledged\|pending&cursor=&limit=` (`status` required) | `AcknowledgementsPage` |

**New error codes:** `announcement_exists` (409), `announcement_limit` (409), `announcement_ended` (409).

### Types (`packages/core/src/announcements.ts`, checked against the contract by `announcements.contract.ts`)

```ts
export interface AnnouncementReport {
  audience: number;      // see Audience
  acknowledged: number;  // audience members who acknowledged (or dismissed) it
}
export interface AnnouncementViewer {
  acknowledgedAt: string | null; // when the caller acknowledged or dismissed it
  canAcknowledge: boolean;       // live, and not the caller's own (repeats are fine: show the button while acknowledgedAt is null)
  canEnd: boolean;               // live, and the caller is an owner or admin
  canUnpublish: boolean;         // owners and admins
  canSeeReport: boolean;         // its author, owners and admins
}
export interface Announcement {
  id: string;
  postId: string;                // the full announcement: /posts/{postId}
  group: GroupRef;               // the company group
  author: UserSummary;           // the post's author, who published it
  title: string;
  excerpt: string;               // see Limits
  requiresAcknowledgement: boolean;
  publishedAt: string;
  endedAt: string | null;
  report: AnnouncementReport | null; // canSeeReport only, and never in the pending list
  viewer: AnnouncementViewer;
}
export interface PublishAnnouncementRequest { postId: string; title: string; requiresAcknowledgement?: boolean }
export interface PendingAnnouncements { items: Announcement[]; viewerCanPublish: boolean }
export interface AnnouncementPage extends Page<Announcement> { viewerCanPublish: boolean }
export type AcknowledgementStatus = 'acknowledged' | 'pending';
export interface AcknowledgementEntry { user: UserSummary; acknowledgedAt: string | null } // null in the pending list
export interface AcknowledgementsPage extends Page<AcknowledgementEntry> { total: number }
export const ANNOUNCEMENT_LIMITS = { titleMaxLength: 120, excerptMaxLength: 280, maxLive: 3, publishesPerHour: 10 } as const;
```

`viewerCanPublish` tells clients whether to offer "Publish as announcement" on the caller's own posts in the company group, without copying the role rule into the apps.

**Mapping to Aston's banners** (Ankaa, Antares). Both banners take `requiresAcknowledgement` (the button says Dismiss when it's false) and `canAcknowledge` (the button is left out when it's false): web `a38e996` on `feature/ui-notifications-web`, native `f36fa96` on `feature/ui-native-0.0.5`.
- Web `Announcement` props: `{id, title, authorName: author.displayName, groupName: group.name, publishedAt, excerpt, href: '/posts/' + postId, requiresAcknowledgement, canAcknowledge: viewer.canAcknowledge}`. `AnnouncementStrip.announcements` is `PendingAnnouncements.items` in order, and `onAcknowledge(id)` calls `POST /announcements/{id}/acknowledge`, dropping the item once it succeeds (or answers `409 announcement_ended` or `404`: it's gone either way).
- Native `AnnouncementBanner`: the same fields, with `time` formatted from `publishedAt`, `onOpen` going to the post, and `announcementDoneMessage(requiresAcknowledgement)` announced once the acknowledgement succeeds.

### Migration `0008_announcements.sql`

| Table | Columns |
|---|---|
| `announcements` | `id` (UUIDv7), `post_id → posts`, `title text not null` (1–120), `requires_acknowledgement boolean not null default true`, `published_at`, `ended_at`, `ended_by → users`, `unpublished_at`, `unpublished_by → users`; each `*_at` set exactly when its `*_by` is; unique (`post_id`) where `unpublished_at is null`; index on (`published_at desc`, `id desc`) where `unpublished_at is null` |
| `announcement_acknowledgements` | `announcement_id → announcements on delete cascade`, `user_id → users`, `acknowledged_at`; PK (`announcement_id`, `user_id`); index on (`user_id`) |

The author is the post's author: no column of its own. Removing sample data never meets these rows (sample people can't sign in, so they never publish, end or acknowledge, and announcements are only on real people's posts in the company group, which removal keeps); `sample_data.rs`'s foreign-key list records that.

### Audit (target type `announcement`, written in the same transaction as the change)

- `announcement.published`: `{postId, title, requiresAcknowledgement}`.
- `announcement.ended`: `{postId, reason, audience, acknowledged}`, the report as it ended. `reason` is `ended` (an owner or admin ended it; the actor) or `post_deleted` (its post was deleted; the actor is whoever deleted it).
- `announcement.unpublished`: `{postId, title, audience, acknowledged, wasLive}`.

Acknowledging isn't audited: it's a person's own action, recorded in its own table.

### Realtime (hook only)

`announcements::emit(conn, event)` is called inside the writing transaction wherever an event happens, and does nothing yet. When Aldebaran's stream is on `develop`, it writes to its outbox instead:
- `announcement.published {announcementId}`: to the audience, so the strip refetches `GET /announcements/pending`.
- `announcement.ended {announcementId, reason: 'ended' | 'unpublished' | 'post_deleted'}`: to the audience, so clients drop it.
- `announcement.acknowledged {announcementId}`: to the acknowledging person's other devices, so the banner goes everywhere at once.

Clients refetch the pending list on focus and every 60 seconds until then, as feeds do.

---

## Test plan

**Policy unit tests** (`policy.rs`, exhaustive over organisation role × authorship × group kind where they apply):
- only owners and admins publish, end and un-publish;
- publishing needs the post's author, a readable post, and the company group;
- the author, owners and admins see the report;
- acknowledging: readers but not the author, live only;
- the live limit, like the pin limit.

**Integration tests** (`crates/server/tests/announcements.rs`, `#[sqlx::test]` over HTTP):
- **Publishing:** owners and admins publish their own company-group posts (201, with the announcement's fields); members get 403; someone else's post 403; a post outside the company group 403; a deleted or unknown post 404; a second announcement of the same post 409 `announcement_exists`; a fourth live one 409 `announcement_limit`; title and unknown-field validation 422; the rate limit 429; answer order.
- **Audit:** `announcement.published`, `.ended` and `.unpublished`, with actor, target and details; no entry for a no-op end.
- **Pending lists per person:** newest published first; not the author's own; gone once acknowledged, for that person only; gone for everyone once ended, un-published or its post deleted; a newcomer sees live announcements.
- **Acknowledging:** idempotent (the first time is kept), records who and when; dismissing one that doesn't require acknowledgement; the author 403; an ended announcement 409; unknown 404.
- **Tracking:** `report` and the acknowledgement lists only for the author (even after losing the admin role), owners and admins (others get `report: null` and 403); counts and lists exclude the author, deactivated people and sample people; the pending list carries no reports; both lists paginate with stable cursors and totals; an ended announcement's audience stays fixed when people join later.
- **Visibility:** reading follows the post (404 when the post can't be read or is deleted); an un-published announcement is 404 everywhere.
- **Deleting the post:** a live announcement ends with it, audited with the reason `post_deleted`, even when its demoted author deletes it; an ended or un-published one logs no second end.
- **Ending and un-publishing:** owners and admins only; ending unpins for everyone and keeps the post and the report; un-publishing frees the post to be published again, as a new announcement with no acknowledgements.
- **Concurrency:** an acknowledgement racing an end either lands before it or is refused.
- **Foreign keys:** the sample-data removal list knows the new keys.

**TypeScript:** `announcements.contract.ts` (compile-time equality with the generated schema). A Rust unit test reads `announcements.ts` and fails when `ANNOUNCEMENT_LIMITS` and the server's limits differ, and another checks excerpts.
