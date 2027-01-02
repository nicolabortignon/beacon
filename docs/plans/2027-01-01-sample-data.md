# Beacon sample data: implementation plan

> **For Claude:** one track (`feature/sample-data`, from `feature/integrate-0.0.4`), test-first (superpowers:test-driven-development). The server and the web page can run in parallel once the contract is pushed. Built for v0.0.4; ships on its own as v0.0.6, after v0.0.4 and its v0.0.5 hotfix.

**Goal:** the owner asked to "populate the current org with fake users, reporting lines, etc." The staging org on the NAS is real, and agents can't run database commands there, so this is a server feature that an org owner starts from the web admin area: it adds a realistic, clearly marked sample organisation (people, a reporting tree, groups, posts, comments, reactions, polls and views) and removes it again exactly.

**Not in scope:** media (no files are written or read), notifications, chat, and anything that changes real accounts or real content.

---

## Contracts

### The gate
- **`BEACON_SAMPLE_DATA`:** `on` or `off`, default `off`. Any other value refuses startup, like `BEACON_LINK_PREVIEWS`.
- **Off:** every sample-data endpoint answers `404 not_found`, whoever asks (as if it didn't exist), and the admin page says sample data is turned off.
- **On** only on the NAS staging stack (`deploy/nas/`). Documented in `README.md` and the deploy docs.

### Permissions and audit
- **Owners only**, for every endpoint, reading included: `policy::manage_sample_data(org_role)`, unit-tested with the other rules. Admins and members get `403 forbidden`.
- **Audit**, target type `instance`, written in the same transaction as the change, so an entry exists exactly when the change happened:
  - `sample_data.added`: actor = the owner who asked, with `{people, counts}`;
  - `sample_data.removed`: actor = the owner who asked, with the rows removed counted apart as `sample` (by sample people) and `real` (what real people added inside sample groups and on sample posts), and the real posts and comments named with their authors as `realPosts` and `realComments` (`{items: [{id, authorId}], more}`, the first 500 of each by ID, and how many more).

### API (`/api/v1`, in the OpenAPI contract)

| Method and path | Request | Response |
|---|---|---|
| `GET /admin/sample-data` | — | `200 SampleDataStatus` |
| `POST /admin/sample-data` | `AddSampleDataRequest {people: 50 \| 300 \| 3000}` | `202 SampleDataStatus` (state `adding`); the work runs in the background |
| `DELETE /admin/sample-data` | — | `202 SampleDataStatus` (state `removing`); the work runs in the background |

- **One run at a time.** `409 sample_data_busy` while sample data is being added or removed. `POST` answers `409 sample_data_exists` while sample data is there (remove it first). `DELETE` with nothing to remove still succeeds, and clears a failed status.
- **`people`** other than 50, 300 or 3,000 is `422 validation_failed` on `people`.
- **New error codes:** `sample_data_busy` (409), `sample_data_exists` (409).

```ts
// packages/core/src/sampleData.ts
export type SampleDataSize = 50 | 300 | 3000;
export const SAMPLE_DATA_SIZES: readonly SampleDataSize[]; // [50, 300, 3000]
export type SampleDataState = 'none' | 'adding' | 'ready' | 'removing' | 'failed';
export type SampleDataStep = 'people' | 'groups' | 'posts' | 'engagement' | 'views' | 'finishing';
export interface SampleDataCounts {
  people: number; groups: number; posts: number; polls: number;
  comments: number; reactions: number; votes: number; views: number;
}
export interface SampleDataStatus {
  state: SampleDataState;
  people: SampleDataSize | null;     // the size asked for: adding, ready, and a failed add
  progress: number | null;           // 0–100 while adding or removing
  step: SampleDataStep | null;       // while adding
  counts: SampleDataCounts | null;   // ready: what was added
  message: string | null;            // failed: what went wrong, for people
  startedAt: string | null;          // the current or last run
  finishedAt: string | null;         // ready and failed
  canAdd: boolean;                   // nothing running and no sample data there
  canRemove: boolean;                // nothing running, and sample data there or a failed run
}
export interface AddSampleDataRequest { people: SampleDataSize }
```

### Running in the background
- `POST` and `DELETE` check everything, record the new state and answer `202`; a spawned task does the work.
- **Liveness.** The task holds a Postgres advisory lock (`pg_advisory_lock(LOCK_CLASS, LOCK_KEY)`) on a connection taken out of the pool for the whole run. `GET` checks `pg_locks` (it never takes the lock), so a run whose server restarted or crashed (its connection, and lock, gone) shows as `failed`: "The server stopped before sample data was added, so nothing was kept. Try again." (or "…was removed, so nothing was deleted. Remove it again."). That works with several replicas too.
- **Atomic.** Adding is one transaction, and so is removing. Progress goes to the status table through other connections, so `GET` sees it. The final status and the audit entry commit with the data.
- **Never waits on the pool holding rows.** Requests waiting for the rows a run has locked can hold every connection of the pool. Progress is only for show, so a progress write that gets no connection within 100 ms is skipped. A failed or refused run records its status on its own connection, which rolls its transaction back first (freeing its rows), with the run lock still held; only if that connection is broken does it try the pool, once the lock has gone.
- **Status table** (`sample_data`, one row; no row means `none`): state, people, progress, step, counts, message, started_at, finished_at.

### Migration `0007_sample_data.sql`
- `users.is_sample boolean not null default false`, `groups.is_sample boolean not null default false`, each with a partial index where true.
- Indexes by person on `post_views`, `post_reactions`, `comment_reactions` and `comments (author_id)`. Deleting a person makes Postgres check every table that refers to people; without an index each check reads the whole table, including the rows the removal has just deleted. Removing 3,000 people took 12.8 s without them and 1.7 s with them (Mac).
- The `sample_data` status table.
- 0006 (media) came in from the integration while this was built; 0007 follows it.

### What's generated
Deterministic from a fixed seed (`rand`'s `Xoshiro256PlusPlus`, pure Rust), relative to the time of the run.

- **People** (`is_sample`, org role `member`, status `active`):
  - fictional, diverse names from lists in the code; emails `first.last@sample.invalid` (the reserved `.invalid` domain; a number is added for repeats);
  - job title, department, location and time zone (London, Manchester, Dublin, Lisbon, Berlin, New York, Singapore), pronouns for some, a short bio, a join date over the last two years;
  - **no identity, password or session**: nobody can sign in as them. As defence in depth, the login query and the session lookup also skip sample people.
- **Departments:** Engineering, Design, Product, Sales, Marketing, People, Finance, Operations, Support, Legal, sized by weight.
- **Reporting lines** (only `users.manager_id`, as the directory uses; real people are never placed in it):
  - one tree: a sample CEO; 8 executives under the CEO; Design's head reports to the Chief Product Officer and Legal's to the Chief Financial Officer;
  - below them directors, managers and individual contributors, each manager with 4–9 direct reports where the headcount allows (small departments at 50 people have fewer); about 5–6 levels at 3,000 people.
- **Groups** (`is_sample`, created by a sample person; each description ends "This is a sample group. It and everything in it are deleted when the sample data is removed.", and closed ones add that their made-up admins won't answer requests to join):
  - a closed group per department, with its people; the head is admin, directors are moderators;
  - open interest groups (3 at 50 people, 6 at 3,000: Running club, Book club, Photography, …) with a random membership, admins and moderators from the org chart;
  - secret groups: "Leadership team" (the CEO, executives and department heads), and "Project Lighthouse" from 300 people;
  - sample people join the company group ("Everyone") the way invited members do: as members.
- **Posts:** about one per two people, over the last 30 days, on weekdays and in working hours (by the author's city).
  - Beacon Markdown: headings, lists, bold, quotes, @mentions of sample people and #hashtags. Every body passes `posts::check_body`, and every comment `check_markdown` for comments, which the generator itself runs (a failure stops the run, so nothing invalid is stored).
  - Links only to `.invalid` hosts, and every sample post is written with `link_preview_off`, so nothing is ever fetched for them.
  - In sample groups and in Everyone (company-wide announcements from the sample leadership; Everyone's "admins only" posting applies to people posting through the API, not to data written directly).
  - Mentions and hashtags are saved as posting does, hashtag counts included.
  - IDs are UUIDv7 built from the backdated times, because feeds and comments are ordered by ID.
- **Engagement**, following the v0.0.4 rules, by members of the post's group only, and only on sample posts:
  - views by a share of the group's members (never the author); everyone who comments, reacts or votes has seen the post;
  - comments with one level of replies (a reply to someone starts with a mention of them), their mentions stored;
  - reactions of all 7 types, weighted, at most one per person on a post or comment;
  - a few polls (2–5 options, some multiple choice, some closed) with votes that follow the poll's rules; the company group's first poll stays open, so real people can vote in it too.
- **Nothing else changes:** no real account, group, post or row is written, except the count rows of hashtags used by sample posts in Everyone (as posting does).
- **Speed:** batched inserts (`unnest`, 5,000 rows a statement). 3,000 people must finish within a couple of minutes on an Intel N100. Measured on the Mac (release build, the `timings` test): 50 people add in 0.09 s and remove in 0.07 s; 300 in 0.14 s and 0.12 s; 3,000 (about 380,000 rows, most of them views) in 2.0 s and 1.7 s. Generating 3,000 in memory takes 57 ms.

### Removing
One transaction, locking in the order other writers do (sample groups, then the posts and comments going, then sample people), so concurrent writes either finish first or wait and then find the rows gone.

What goes:
1. every post written by a sample person, anywhere, and every post in a sample group;
2. everything attached to those posts, whoever wrote it: comments (with their replies, revisions, mentions and reactions), reactions, views, polls, options and votes, revisions, mentions and hashtags; hashtag counts in groups that stay are decremented by exactly the undeleted posts removed;
3. everything sample people did anywhere else: comments (with what's attached to them), reactions, views, votes and group memberships; mentions of sample people in real posts and comments (the rows only: the text is never changed);
4. the sample groups (with their memberships and join requests), then the sample people.

What stays: every real account, group and membership outside sample groups, and every real post and comment outside sample groups and not attached to a sample post, with its reactions, votes, views, revisions and mentions (but those of sample people).

- Real people's comments, reactions and votes on sample posts go with those posts, and whatever real people posted inside sample groups goes with those groups. The admin page says so before anyone confirms.
- Real posts removed with sample groups have their attachments detached (and the `post_attachments` rows deleted), as editing a post does: the hourly clean-up deletes the files after 30 days, so removal itself touches no file.
- **Refused while real people report to sample people.** Deleting their managers would change real rows (the key sets `manager_id` to null). Nothing writes reporting lines yet, but a directory sync might: the run fails, deleting nothing, with "Nothing was removed: 1 real person reports to a sample person. Give them another manager, then remove sample data again."
- **Real groups keep a real admin.** In a real group, sample admins don't count towards its last admin (as deactivated admins don't), so a real admin can't leave one with only sample admins, which removal would leave with none.
- **View reports** lock the posts they name (`for key share`, in ID order) and record only those still there, so a batch naming a post removal has just deleted records the rest. Saving a post's or comment's mentions does the same with the people mentioned, so mentioning a sample person as they're removed drops that mention instead of failing.
- **Hashtag counts** of groups that stay are worked out before deleting (reading only) and changed last, just before the audit entry and the commit, as adding does, so Everyone's count rows are locked only for the final statements.
- **Every foreign key** in the schema is listed in a test with its delete action and what removal does about it; a new key, or a changed delete action, fails the test until removal accounts for it.

### Web (`apps/web`, feature folders)
- **`routes/admin-sample-data.tsx`** at `/admin/sample-data`, for owners only (others are told only owners can use it), linked from the admin area (`AdminLayout` in `routes/admin-people.tsx`, owners only). The side navigation belongs to Aston's app shell and isn't changed.
- Explains what sample data is and what removing it deletes; a size choice (50, 300 or 3,000 people); "Add sample data" behind an S2 AlertDialog; progress while adding, polling `GET` every second; the counts when ready; "Remove sample data" behind a destructive AlertDialog; a failed run's message, with Remove.
- A 404 from `GET` means the feature is off: "Sample data is turned off on this server", with the variable to set.
- British English, sentence case, S2 components and the style macro, Geist Mono for numbers and metadata, keyboard and screen reader friendly (progress and results announced).

## Tests
- **Rust** (`#[sqlx::test]` over HTTP):
  - **Gate:** off answers 404 to every method and caller; on works. Config parsing (`on`, `off`, anything else refused).
  - **Permissions:** admins and members get 403 on every method; unauthenticated 401.
  - **Audit:** `sample_data.added` and `sample_data.removed` with the owner as actor.
  - **Shape:** one tree with no cycles, rooted at the sample CEO; spans and depth; no real person in the tree or in sample groups; emails `@sample.invalid`; no identities, passwords or sessions; signing in as a sample person fails; people are in Everyone as members.
  - **Bodies:** every post and comment generated at every size passes the server's checks; hashtag counts match the posts.
  - **Engagement rules:** one level of replies on the same post; reactions and votes only by members who can read the post; single-choice polls have one vote per person; views never by the author; engagers have seen the post.
  - **Exact removal:** a real organisation with real groups, posts, comments, replies, reactions, votes, views, revisions, mentions and a reporting line, plus real engagement on sample posts, a real post mentioning a sample person and a sample admin in a real group; every real table compared row by row before adding and after removing, except what the rules above say goes; every real group that had an admin still has one; the audit entry's sample and real counts and named real posts and comments are exact (and capped at 500 of each).
  - **Refusals:** removal deletes nothing while a real person reports to a sample person; the last real admin of a real group can't leave it to a sample admin; a sample person with a password or a session can't sign in or use it.
  - **Foreign keys:** every key into what removal deletes is accounted for.
  - **One run at a time:** 409 `sample_data_busy` while a run holds the lock; 409 `sample_data_exists` once added.
  - **Interrupted run:** a status left `adding` or `removing` with no lock holder shows `failed`; removing clears it; adding then works.
  - **Reproducible:** the same seed gives the same people, tree and bodies.
- **Vitest:** the page's states (off, not an owner, none, adding with progress, ready with counts, removing, failed), both confirmations, polling, and errors.

## Follow-ups
- Expose `isSample` so the web and mobile apps can badge sample people, groups and posts.
- Refuse requests to join sample groups (their admins can't answer them).
- **Slow removals right after adding** (investigated 2027-01-02 in `feature/server-followups`): the occasional removals of 3,000 people taking 90 s or more come from stale planner statistics, not from load. Until autovacuum analyses the tables adding filled (within about a minute on a quiet instance; minutes on the shared dev Postgres, with dozens of test databases), Postgres still believes `post_views`, `post_reactions` and the rest are empty, estimates each delete at one row, and plans `delete_by`'s count (`with gone as (delete … returning by) … from gone join users u on u.id = gone.by`) as a nested loop that reads all of `users_pkey` for every row deleted. Reproduced on a scratch database (statistics taken with the tables empty, autovacuum off, 3,000 people added): removal took **170 s** (with or without 0034). `auto_explain` put `post_views`' statement at 100 s (273,349 loops, 409 million rows removed by the join filter), `post_reactions`' at 22 s, `comment_reactions`' at 6 s, `comments`' at 5 s and `real_ones` (comments) at 4 s. The same data analysed first: about 2 s. **Fix, not made here** (it touches `sample_data/mod.rs` and `remove.rs`, which `feature/canopus-sample-photos` is changing): `ANALYZE` the tables adding filled once its transaction commits (0.3 to 0.4 s at 3,000 people; every query on the new data gains, feeds included), and count `by` with `= any($3)` (every sample person is in `$3`) rather than joining `users`, so the count can't turn quadratic whatever the statistics. On the dev Postgres, other agents' `CREATE` and `DROP DATABASE` also force checkpoints (`fast force wait`, 2 s of sync seen mid-removal), which adds variance to test timings.
- **`comments.post_id` has no usable index for its key check:** deleting 1,500 sample posts checks `comments` for each, and only partial indexes start with `post_id` (`comments_post_idx`: top-level, undeleted comments), so each check reads the table: 120 to 200 ms a removal. An index on every comment's `post_id` would fix it, but that's a whole-table index for a check only removal makes; left as is.
- **Done in 0034** (`feature/server-followups`): indexes for the keys removal checks that had none, `media.owner_id` among them, with `posts.deleted_by`, `posts.pinned_by`, `comments.deleted_by` and `comments.parent_id`. On analysed statistics, removing 3,000 people went from 5.3 to 5.4 s to 1.9 to 2.1 s (scratch database, back to back). The `sample_data` test `deleting_people_finds_what_points_at_them_through_indexes` names the keys to people and comments still without one.
