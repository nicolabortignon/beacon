# Beacon sample data: implementation plan

> **For Claude:** one track (`feature/sample-data`, from `feature/integrate-0.0.4`), test-first (superpowers:test-driven-development). The server and the web page can run in parallel once the contract is pushed. Built for v0.0.4; ships on its own as v0.0.6, after v0.0.4 and its v0.0.5 hotfix.

**Goal:** the owner asked to "populate the current org with fake users, reporting lines, etc." The staging org on the NAS is real, and agents can't run database commands there, so this is a server feature that an org owner starts from the web admin area: it adds a realistic, clearly marked sample organisation (people, a reporting tree, groups, posts, comments, reactions, polls and views) and removes it again exactly.

**Not in scope:** notifications, and anything that changes real accounts or real content. Chat and media were left out at first and came later: chats (see "What's generated") and sample people's profile photos (see "Photos", Canopus, 2027-01-02).

---

## Contracts

### The gate
- **`BEACON_SAMPLE_DATA`:** `on` or `off`, default `off`. Any other value refuses startup, like `BEACON_LINK_PREVIEWS`.
- **Off:** every sample-data endpoint answers `404 not_found`, whoever asks (as if it didn't exist), and the admin page says sample data is turned off.
- **On** only on the NAS staging stack (`deploy/nas/`). Documented in `README.md` and the deploy docs.

### Permissions and audit
- **Owners only**, for every endpoint, reading included: `policy::manage_sample_data(org_role)`, unit-tested with the other rules. Admins and members get `403 forbidden`.
- **Audit**, target type `instance`, written in the same transaction as the change, so an entry exists exactly when the change happened:
  - `sample_data.added`: actor = the owner who asked, with `{people, counts, photos}` (`photos`: how many sample people were given one);
  - `sample_data.removed`: actor = the owner who asked, with the rows removed counted apart as `sample` (by sample people) and `real` (what real people added inside sample groups and on sample posts), and the real posts and comments named with their authors as `realPosts` and `realComments` (`{items: [{id, authorId}], more}`, the first 500 of each by ID, and how many more), and `photos`, how many sample people's photos went.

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
  - **With photos** (2027-01-02, release build on the Mac, the shared dev Postgres busy with other agents' tests, so a range of runs): before photos, 50 people added in 0.10–0.17 s and removed in 0.13–0.23 s, 300 in 0.15–0.30 s and 0.19–0.56 s, 3,000 in 2.7–2.9 s and 3.4–3.8 s; with them, 50 in 0.8–1.5 s and 0.15–0.32 s, 300 in 1.1–2.1 s and 0.3–0.8 s, 3,000 in 6.4–8.6 s and 4.8–6.7 s. Making the 40 photos takes about 0.6 s whatever the size; the rest is files: each person's two links and their directory's sync, which macOS makes a full flush of the disk (`F_FULLFSYNC`), so 32 are written at a time. Linux syncs are far cheaper. Two baseline removals of 3,000 took 96 and 114 s under load before photos existed: removal's speed varies with the database's statistics and load (a follow-up below).

### Photos (Canopus, 2027-01-02)
The owner asked for "real placeholder avatars" from Lorem Picsum. Beacon makes no third-party calls at runtime, so 40 photos were downloaded once and ship inside the server.

- **The photos:** 40 JPEGs, 256 × 256 px, 410 KB in all, in `crates/server/src/sample_data/photos/` (embedded with `include_bytes!`), each credited in `photos/CREDITS.md` with its Picsum ID, photographer, Unsplash page and who it may go to. Picsum serves Unsplash photos under the Unsplash Licence (free to copy, change and distribute, commercially too, without asking or crediting; not for building a competing photo service). 8 show a woman, 6 a man, and 26 anyone (people who could be anyone, animals, plants, food, places); none has readable text or a logo.
- **Who gets one:** two thirds of the people (rounded down: 33, 200, 2,000), chosen with the organisation from a stream of the seed of its own (`seed ^ "photos"`), so everything else is generated exactly as before. A photo of a woman goes only to someone whose first name reads as a woman's or either way (the names already carry that, for pronouns), a man's likewise, and each person gets the least used of the photos that fit them (at random among those), so nobody shares one until every photo that fits them is taken: at 50 people nobody does.
- **Real profile photos:** each is the person's own media row (`photo.jpg`, `large` and `thumb` JPEGs, attached, owned by them), `users.photo_media_id` with `photo_source = 'upload'`, served and shown like anyone's photo, and removable by owners and admins like anyone's.
- **Made once a run:** each bundled photo used is made by the media worker as a person's own photo is (`processing::clean_photo`: the same worker job, limits, queue and budget as an upload, counted against the owner adding sample data, two at a time as one person's images are), never once a person.
- **Each person's own files, without 2,000 copies:** the first person with a photo gets the worker's bytes; everyone else gets links to them (`MediaStore::copy`: a hard link in the local media directory, a copy where the file system has none, and the bytes written again in any other store). Objects are never changed once written (new files are renamed into place), and deleting one link leaves the others whole, so the clean-up, a take-back or removal deleting one person's files (by prefix) can't touch anyone else's. 2,000 photos take the room of 40. Files are written 32 at a time.
  - **The copy fallback needs what the link does** (Aston's review, S2). Where `hard_link` fails, `LocalStore::copy` copies to a temporary file and moves it into place with `persist_noclobber`, which uses `renameat2(RENAME_NOREPLACE)` and, where the file system doesn't support that, itself falls back to a hard link. So on a file system with neither hard links nor `renameat2` the fallback fails too, and adding sample data fails (taking its photos back). Theoretical on the file systems Beacon runs on (ext4, btrfs, APFS: hard links work, so the fallback never runs); untested, since no test file system lacks both. Left as it is.
  - **Current deployment counts them at full size** (Aston's review, S3). `media_totals` sums the media table's `size`, which can't tell a link from its original, so 2,000 sample photos count about 36 MB for about 0.7 MB on disk. Counting each stored file once would mean walking the store, which the sampler never does, so the page says what the figure is instead: "Media stored" adds up the photos' and files' sizes, and isn't the disk they take (a file stored once for several people, as sample people's photos are, counts for each). The API's `mediaBytes` says the same.
- **On record before any file is written:** the rows are committed, unattached and owned by the owner adding sample data, before adding's transaction begins; the transaction writes the people with `photo_media_id` and then gives each row to its person and attaches it. A run that fails takes them back, rows then files (a row a commit did attach is never taken back). A run cut off by a restart leaves them as the owner's unattached uploads, which the hourly clean-up deletes, files and all, after 24 hours. No row ever points at files that aren't there.
- **Without a media store** (only in tests that build a state by hand) sample data has no photos.
- **Progress:** making the photos is 2–4% and storing them 4–7% of the "people" step.
- **A busy worker fails the whole add** (Aston's review, S4): if the media worker is busy (`503`) or 9 or more images are already waiting (`429`), adding fails, taking back what it made, and the owner tries again, rather than adding the organisation without photos. A choice: an organisation without faces isn't what was asked for, and trying again a moment later works.

### Removing
One transaction, locking in the order other writers do (sample groups, then the posts and comments going, then sample people), so concurrent writes either finish first or wait and then find the rows gone.

What goes:
1. every post written by a sample person, anywhere, and every post in a sample group;
2. everything attached to those posts, whoever wrote it: comments (with their replies, revisions, mentions and reactions), reactions, views, polls, options and votes, revisions, mentions and hashtags; hashtag counts in groups that stay are decremented by exactly the undeleted posts removed;
3. everything sample people did anywhere else: comments (with what's attached to them), reactions, views, votes and group memberships; mentions of sample people in real posts and comments (the rows only: the text is never changed);
4. the sample groups (with their memberships and join requests), then sample people's photos (every media row they own: current photos, and any an owner or admin removed; they upload nothing else), then the sample people. **The photos are only let go of in the transaction** (Aston's review, S1): `owner_id` cleared so the people can go, `detached_at` set so nothing serves them, and `purge_at` set (the column chat attachments added, for media nobody may read any more). That changes no size, so migration 0029's update trigger leaves `media_totals` alone: deleting the rows in the transaction locked its one row, which every media row added or deleted on the instance updates (uploads, photos, link previews, the clean-up), until the commit, seconds at 3,000 people. Once the transaction has committed, the rows are deleted by ID, 500 a statement (each a moment's lock on the totals), then their files, as the clean-up deletes rows and then files; a file whose deletion fails is only wasted space. If deleting the rows fails, or the server stops first, the hourly clean-up's purge (`purge_at <= now()`) deletes them, files and all, within the hour. Tested: removal held just before its commit doesn't stop a media row being added and deleted under a 1 s `lock_timeout`, or a file being uploaded; with deletes refused after the commit, the photos stay detached and unserved until the clean-up takes rows and files.

What stays: every real account, group and membership outside sample groups, and every real post and comment outside sample groups and not attached to a sample post, with its reactions, votes, views, revisions and mentions (but those of sample people).

- Real people's comments, reactions and votes on sample posts go with those posts, and whatever real people posted inside sample groups goes with those groups. The admin page says so before anyone confirms.
- Real posts removed with sample groups have their attachments detached (and the `post_attachments` rows deleted), as editing a post does: the hourly clean-up deletes the files after 30 days, so removal itself touches no file but sample people's photos.
- **Refused while real people report to sample people.** Deleting their managers would change real rows (the key sets `manager_id` to null). Nothing writes reporting lines yet, but a directory sync might: the run fails, deleting nothing, with "Nothing was removed: 1 real person reports to a sample person. Give them another manager, then remove sample data again."
- **Real groups keep a real admin.** In a real group, sample admins don't count towards its last admin (as deactivated admins don't), so a real admin can't leave one with only sample admins, which removal would leave with none.
- **View reports** lock the posts they name (`for key share`, in ID order) and record only those still there, so a batch naming a post removal has just deleted records the rest. Saving a post's or comment's mentions does the same with the people mentioned, so mentioning a sample person as they're removed drops that mention instead of failing.
- **Counting what went** (sample and real, for the audit entry) tells people apart by the sample people's IDs, never by joining `users`, so its plan can't depend on statistics; and adding analyses what it filled before it lets go of the run (see Follow-ups, "Slow removals right after adding").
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
  - **Photos:** two thirds of the people at every size, the same ones every time and different with another seed; choosing them changes nothing else; photos fit names and are shared out evenly (within one use of each other in each kind); nobody shares one at 50 people; every bundled photo is a 256 px JPEG and the credits name each with who it may go to. Over HTTP: 300 people give 200 photos, the generator's choice, each the person's own attached row with two JPEGs (128 and 256 px, served to anyone signed in), 400 files that are 80 on disk, and `photo` on profiles and the directory; removal leaves no media row and no file; a real person's photo and its upload stay exactly, with a sample person's photo an admin removed taken too; a failed run leaves no row or file. In the crate: the rows are the owner's unattached uploads before any file is written, a take-back deletes rows and files, and those of a run cut off go with the clean-up a day later.
- **Vitest:** the page's states (off, not an owner, none, adding with progress, ready with counts, removing, failed), both confirmations, polling, and errors.

## Follow-ups
- Expose `isSample` so the web and mobile apps can badge sample people, groups and posts.
- Refuse requests to join sample groups (their admins can't answer them).
- **Slow removals right after adding** (investigated 2027-01-02 in `feature/server-followups`, fixed in `feature/server-followups-2`): the occasional removals of 3,000 people taking 90 s or more came from stale planner statistics, not from load. An analyse that runs while adding's transaction is open (autovacuum's, set off by an earlier removal's deletes) counts none of its rows, so Postgres takes `post_views`, `post_reactions` and the rest for empty however many pages they have, until autovacuum analyses them again (within about a minute on a quiet instance; minutes on the shared dev Postgres). It then estimated each delete at one row and planned `delete_by`'s count (`with gone as (delete … returning by) … from gone join users u on u.id = gone.by`) as a nested loop reading all of `users_pkey` for every row deleted. Reproduced on a scratch database: removal took **170 s** (with or without 0034); `auto_explain` put `post_views`' statement at 100 s (273,349 loops, 409 million rows removed by the join filter), `post_reactions`' at 22 s, `comment_reactions`' at 6 s, `comments`' at 5 s and `real_ones` (comments) at 4 s; the same data analysed first, about 2 s. **Fixed both ways:** (1) once adding has committed, and before the run lets go of its lock, it analyses the 20 tables it fills (`write::ANALYSE`; 0.27 to 0.44 s at 3,000 people, 10 to 40 ms at 50 and 300; every query on the new rows gains, feeds included; a failure is only logged); (2) removal tells sample from real by the IDs it holds (`by = any($3)`; every sample person is in `$3`) rather than by joining `users`, in `delete_by`, `real_ones` and the two chat statements, so no count can turn quadratic whatever the statistics. Tests: `adding_analyses_every_table_it_filled` (every table adding grew has `last_analyze`, which only a manual `ANALYZE` sets), and in the crate `counting_what_went_reads_no_people_however_stale_the_statistics` (adding held before its commit by a lock on `audit_log` and analysed then, as autovacuum may: `post_views`' delete is estimated at one row, and its count's plan must read no `users`; before the fix it was exactly the nested loop above). On the dev Postgres, other agents' `CREATE` and `DROP DATABASE` also force checkpoints (`fast force wait`, 2 s of sync seen mid-removal), which adds variance to test timings.
- **`comments.post_id` has no usable index for its key check:** deleting 1,500 sample posts checks `comments` for each, and only partial indexes start with `post_id` (`comments_post_idx`: top-level, undeleted comments), so each check reads the table: 120 to 200 ms a removal. An index on every comment's `post_id` would fix it, but that's a whole-table index for a check only removal makes; left as is.
- **Done in 0034** (`feature/server-followups`): indexes for the keys removal checks that had none, `media.owner_id` among them, with `posts.deleted_by`, `posts.pinned_by`, `comments.deleted_by` and `comments.parent_id`. On analysed statistics, removing 3,000 people went from 5.3 to 5.4 s to 1.9 to 2.1 s (scratch database, back to back). The `sample_data` test `deleting_people_finds_what_points_at_them_through_indexes` names the keys to people and comments still without one.
