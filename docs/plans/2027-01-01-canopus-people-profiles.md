# Canopus: people and profiles (manager chain, directory filters, profile photos)

> **For Claude:** four branches (and a fifth if the owner wants it), each from `origin/develop` and each its own release, built test-first (superpowers:test-driven-development), in this order: `feature/canopus-manager-chain` (web and mobile), `feature/canopus-directory-filters` (server, web, mobile), `feature/canopus-photos-server` (dark), then `feature/canopus-photos` (web and mobile, stacked on the server branch until that is on `develop`). Aston leads Canopus; the web `Initials` and native `Avatar` it extends are Aston's building blocks.

**Goal** (queue item 23, F05 and F06 in `docs/research/workplace-features.md`):
1. A profile shows the person's **whole reporting line**, from the top of the organisation down to their manager, not just their manager.
2. The People directory **filters by department and by location**, alone or together, with or without a search.
3. People **upload, change and remove their own profile photo**, and it shows everywhere their initials show today, on web and mobile. Owners and admins can remove someone's photo (never set one), and that's audited.

**Not in scope:** a crop or position editor on the web (the server crops to a square from the centre; the mobile pickers' own square crop editor comes free), photos for groups, photos from Entra (Dubhe will decide whose photo wins), realtime updates of someone's new photo (clients see it on their next fetch), filters on more fields (job title, manager) or several values of one field, and admin editing of other people's profiles (Enif).

**Why four releases and not three.** Photos decode untrusted images and touch privacy, so they follow the rule for risky work: a dark server release (storage, API, the `photo` field on every person) that Martin can review on its own, security first, then the web and mobile release that shows them. The first two slices are small and stand alone.

---

## Slice 1: the full manager chain (`feature/canopus-manager-chain`, web and mobile)

Client only: Markab's `GET /org-chart/{id}/chain` already answers "from the top down to the person" (active managers only, stopping at someone without an active manager, before meeting anyone twice, or after 64 people). No API change, no migration, no new error codes.

**Behaviour**
- The profile's **Reporting line** section opens with the whole line, from the top of the organisation down to the person, each manager linking to their profile. The "Manager" card (with the manager's job) and the direct reports stay as they are.
- **At once, then the rest.** The profile already carries the direct manager, so the line starts as "manager › person" straight away; the rest of the chain fills in when it arrives. The chain is fetched only when the profile has a manager.
- **Long chains.** On the web, S2's breadcrumbs show at most four items and fold the ones in between into their menu, sooner if there's no room. On mobile, up to 4 managers show in full; longer chains show the top, a "Show 3 more managers" row (the number is the hidden ones), then the two nearest.
- **Errors.** If the chain can't be loaded, the direct manager still shows, with "The rest of the reporting line couldn't be loaded" and "Try again". A 404 (the person was deactivated meanwhile) shows the direct manager only, silently.
- Deactivated people's profiles keep today's behaviour: their manager if active, no chain (the chain answers 404 for them).
- No manager: "No manager set.", as today.

**Web** (`routes/person.tsx`, a new `people/ReportingLine.tsx`)
- S2 `Breadcrumbs`, labelled "Reporting line, from the top": a `Breadcrumb` per manager linking to their profile, and the person last as the current item. They're drawn afresh when the chain arrives, since S2 would otherwise put managers added in front after the ones shown.
- Reuses `orgChartChainQuery(id)` from `people/orgChartApi.ts`, so opening "Show in org chart" afterwards finds the chain already cached.

**Mobile** (`app/people/[id].tsx`, `lib/orgChart.ts`)
- The "Manager" list group becomes "Reports to", with a `PersonRow` per manager, top first. Rows keep their label and hint ("Opens their profile"). Long chains collapse with a "Show 3 more managers" row; pressing it announces "Showing all 6 managers." Pull to refresh reloads the chain too.
- Reuses `lib/orgChartApi.ts` (`getChain`).

**Accessibility.** The breadcrumbs are a labelled list of links, the person marked as the current item; S2's menu for folded items is a keyboard-reachable button. On mobile each row reads as today ("Ada Lovelace, Analyst, Engines"), and "Show 3 more managers" says how many and announces the result.

**Performance.** One extra request per profile with a manager: the chain is a recursive walk up `users_pkey` of at most 64 steps, 0.07 ms for the deepest of 3,000 sample people (Markab's measurement).

**Tests.** Core: `managersFromChain`, `reportingLineRows` and `moreManagersLabel`. Web (Vitest and Testing Library, mocked API): the trail from the top down to the person, managers as links and the person as plain text; the direct manager before the chain arrives; no chain request without a manager; an error keeps the manager and offers "Try again"; a 404 is silent; `reportingTrail`. Mobile (Vitest): `lib/reportingLine.ts` (when to ask for the chain, which managers show, which failures to mention, the announcement).

**Changelog** (Added): "Profiles show the whole reporting line, from the top of the organisation down to the person's manager, on the web and in the mobile app."

---

## Slice 2: directory filters (`feature/canopus-directory-filters`, server, web, mobile)

**Server as built** (`feature/canopus-filters-server`, Martin's agent, 2027-01-02; where it differs from the sections below, this wins; the web and mobile clients are Aston's):
- **Cursors:** a filtered list's cursor carries `f`, the FNV-1a of the lower-cased department, a NUL, then the lower-cased location. The plain directory's cursors carry no `f` and are unchanged (still version 1), so cursors clients hold keep working. Another case or spaces around a filter are the same list.
- **Facets:** a tie between spellings goes to the first in code-point order (`mode() within group (order by … collate "C")`, the same in every database), so "London" beats "london". Ties for the 500th place go in name order. Empty values (`''`) are left out as well as missing ones.
- **Rate limit:** filtered pages and `GET /users/facets` count against `Limit::Typeahead` (300 a minute, as directory searches since Hadar's baseline): each may read every active person. The plain directory stays unlimited.
- **Validation:** `validate::optional_line` with `MAX_LINE`, as the profile fields: line and paragraph separators are refused with control characters; both parameters are reported when both are wrong. A repeated parameter is `422` on it, as `q` is.
- **Policy:** `can_see_directory` guards `GET /users` and `GET /users/facets` (not yet the profile, `GET /users/{id}`, which has no check of its own today).
- **Measured** (below): no index, no migration.

### API (`/api/v1`, tag `people`, any signed-in person)

| Method and path | Request | Response |
|---|---|---|
| `GET /users` (changed) | adds `?department=&location=` to `q`, `cursor`, `limit` | `200 UserPage`, as today |
| `GET /users/facets` (new) | `?department=&location=` | `200 DirectoryFacets` |

- **Matching.** Each filter is one value, trimmed, matched case-insensitively against the person's trimmed field (`lower(u.department) = lower($1)`). Both filters and `q` combine with AND. Empty or absent means no filter.
- **Validation.** At most 100 characters (the profile fields' own limit, `validate::MAX_LINE`) and no control characters, else `422 validation_failed` on that parameter.
- **Cursors** carry a fingerprint of the filters (a 64-bit FNV-1a of the lower-cased values) as well as whether it's a search, so a cursor from one list is refused by another with `422 validation_failed` on `cursor`, as Markab's are.
- **Facets.** `departments` lists the departments of active people *who match the location filter*, and `locations` those of active people *who match the department filter*, so choosing one never offers a dead end in the other. Each entry is `{value, count}`: spellings that differ only in case count as one value, shown in its most common spelling (`mode() within group`). People without a value aren't counted. Each list holds the 500 largest values, in name order (lower-cased value). No paging: an organisation of 3,000 people has tens.
- **Permission.** `policy::can_see_directory(org_role)`: true for every role, like `can_see_org_chart` (guests may be narrowed here later). No audit: reading isn't audited.
- No new error codes. No migration (see Performance).

```ts
// packages/core/src/accounts.ts, checked by accounts.contract.ts
export interface DirectoryFacet { value: string; count: number }
export interface DirectoryFacets { departments: DirectoryFacet[]; locations: DirectoryFacet[] }
export interface DirectoryFilters { department?: string; location?: string }
```

### Web (`routes/people.tsx`, `lib/people.ts`, `router.tsx`)
- Under the search field, two S2 `Picker`s, **Department** and **Location**, each starting with "All departments" / "All locations", then the facet values with their counts as descriptions ("42 people"). The filters in use show as an S2 `TagGroup` ("Department: Engines", "Location: London"), each tag removable, with the group's action "Clear filters".
- The address holds the filters: `/people?department=Engines&location=London` (`validateSearch` grows two trimmed strings of up to 100 characters), so filtered lists can be shared, and Back and Forward work. Changing a filter replaces the history entry, as the search does.
- The list's name says what it shows ("People in Engines, London, matching “ada”"). Empty state: "No one matches these filters", with **Clear filters**.
- On a profile, the **department** (in the role line) and **location** link to the directory filtered by them.
- The facets load once per filter combination (`['users', 'facets', department, location]`), cached for 5 minutes.

### Mobile (`app/people/index.tsx`, `lib/directory.ts`, `lib/accountsApi.ts`)
- Two kit `Picker`s under the search field, **Department** and **Location** (showing "All" or the chosen value), each opening a tray with a radio list: "All departments" first, then the values with counts. A "Clear filters" button shows when either is set.
- The directory reducer's query becomes `{q, department, location}`; a changed filter starts again from the first page, like a new search, and the screen reader announcement names the filters ("12 people in Engines, London.").
- Tapping the department or location on a profile opens the directory filtered by it.

### Accessibility
Pickers and trays are labelled ("Department", "Location"); the chosen value is read as part of the control. Result changes are announced as searches are today (web: the shared announcer, Acrux; mobile: `announceForAccessibility`). Clear filters moves focus back to the search field.

### Performance (3,000 sample people, Acamar)
- The filtered directory walks `users_directory_idx` (`lower(display_name), id`, active only) and checks the filters on each row. Worst case, a rare value scans all 3,000 active rows through the index: about a millisecond. No new index: one on `(lower(department), lower(display_name), id)` would save under a millisecond at this size, and cost a write on every profile edit.
- Facets: one scan of active people with a hash aggregate per list, about 1 ms each.
- Measured with `EXPLAIN (ANALYZE, BUFFERS)` by an ignored test in `crates/server/tests/users.rs` (`directory_filter_query_plans`, run with `--ignored --nocapture`), like Markab's; the numbers go in this plan when measured. If either exceeds 5 ms, an index migration takes the next free number.
- **Measured** (2027-01-02, the Mac, Postgres 19, 3,001 active people from sample data: 11 departments, 7 locations; the whole `users` table is 123 pages). With a filter the planner prefers one sequential scan of those pages and a top-N sort to walking the index: **0.8 to 2.1 ms** (Engineering, 896 people: 2.1 ms; Legal in Dublin, 10 people: 1.2 ms, 0.8 ms as a generic plan with `$2 IS NULL OR …`). Unfiltered, the directory still walks `users_directory_idx`: 0.14 ms. **Facets:** a sequential scan, a sort and a group aggregate per list: **1.3 to 1.6 ms** each (the generic plan included), so about 3 ms for the two. All under 5 ms: no index, no migration. Over HTTP in the test harness (debug build) every directory request took 18 to 20 ms, filtered or not, and facets 22 ms.

### Tests
**Server** (`crates/server/tests/users.rs`, `#[sqlx::test]` over HTTP): each filter alone, both, with `q`; case-insensitive matching; deactivated people never listed or counted; pages without repeats or gaps under filters; a cursor from another filter refused; 101 characters and control characters refused; facets cross-filtered, case variants merged under the most common spelling, empty values left out, name order, the 500 cap; 401 without a session; `policy::can_see_directory` unit test; OpenAPI drift.
**Web:** the pickers from facets, the address round trip, Clear filters, the empty state, the list's name, profile links. **Mobile:** the reducer with filters (new first page, stale answers ignored), the announcement, the API's query string and parsing (malformed facets dropped).

**Changelog** (Added): "Filter the People directory by department and by location, alone or together and with a search, on the web and in the mobile app; a profile's department and location open the directory filtered by them."

---

## Slices 3 and 4: profile photos

**Slice 3 as built** (`feature/canopus-photos-server-2`, Martin's agent, 2027-01-02; where it differs from the sections below, this wins):
- **Migration `0025_profile_photos.sql`** (0016–0024 were taken or reserved), with the columns below.
- **Two steps, as the organisation's logo** (Fomalhaut part 3), not a multipart `PUT`: `POST /uploads` (unchanged, with its own limits, `BEACON_UPLOAD_MAX_MB` among them: no photo-only 20 MiB cap and no `413` of its own), then `PUT /users/me/photo {uploadId}` → `200 User`. The upload must be the caller's, on no post, an image, and at least 128 px on each side, both as uploaded and in its `large` variant (scaled to at most 1,600 px long, which the photo is made from: `short × min(1, 1600 / long) ≥ 128`, so a long side at most 12.5 times the short one); refusals are `422` on `uploadId` ("Choose a JPEG, PNG, GIF or WebP image.", "This upload isn't available. Upload the photo again.", "Choose a photo at least 128 pixels wide and tall.", "This photo is too long and thin. Choose one whose long side is at most 12 times its short side.", and the worker's).
- **`403 forbidden`** on `PUT` and `DELETE /users/me/photo` when the caller is deactivated while the request waits for their row.
- **`DELETE /users/{id}/photo` with the caller's own ID** is removing their own photo, for anyone active, exactly as `DELETE /users/me/photo`: audited `user.updated`, no `photo_removed_by_admin_at` (no block on Entra's photo), and `204` even without a photo. Only another person's ID needs an owner or admin.
- **Never decoded in the server** (Gienah): the media worker's new `photo` job (`beacon_media::process_photo`) remakes the upload's `large` variant (at most 1,600 px, always a still: an animation's first frame), probed first. Its answer is read as hostile and must be two still JPEG squares, `large` from 128 to 512 px and `thumb` exactly 128 (`PHOTO_VARIANTS`; `ExpectedVariant` gained `min_side`). JPEG rather than the logo's lossless WebP: photos are what JPEG is for, and the byte bounds below need it. The job counts against the person's images in progress, as uploads do.
- **Replaced and removed photos** are detached in the change's transaction, so they answer `404` at once, and the hourly clean-up deletes them, files and all, 30 days later, as it does replaced logos and edited posts' attachments. **The upload a photo (or the logo) was made from** is detached in the same transaction, not deleted, so the clean-up takes its row and files together and no file outlives its row. A change that fails after its photo was stored takes the photo back, row first and only while nobody's photo is it (a lost commit), then its files.
- **Audit:** own changes `user.updated` `{"fields": ["photo"]}`; an owner's or admin's removal `user.photo_removed` `{"source": "upload" | "entra"}`, the removed photo's source, for Dubhe.
- **Serving** is the existing `GET /media/{id}/{variant}` with its `private, max-age=31536000, immutable` caching: a new photo is a new ID. `users_photo_idx` must stay partial (the migration says why: a full unique index would make every photo change lock the row `for update` and hold up chat's `for key share` reads).
- **For slice 4:** a removed photo's path answers `404` at once, but a client that has its bytes cached `immutable` keeps drawing them for as long as it holds the old person. So after an owner's or admin's removal, and after a moderation action that removes a photo, the web and mobile refetch the people they show (the profile, the directory, the session when it's the caller's), which now carry `photo: null`. The web's audit label for `user.photo_removed` is "Removed someone’s photo" (slice 3 added it).
- **Follow-up (N2):** an owner's or admin's removal could carry the photo ID they saw (say `DELETE /users/{id}/photo?photo={mediaId}`, `409` if it's no longer the current one), so it never removes a newer photo they didn't see. Today it removes whatever is current when its turn comes.

### Storage (slice 3, migration `0025_profile_photos.sql`)

Built as `0025_profile_photos.sql`: 0016 to 0024 were taken or reserved by the time it merged.

```sql
alter table users add column photo_media_id uuid references media (id) on delete set null;
create unique index users_photo_idx on users (photo_media_id) where photo_media_id is not null;
-- For Dubhe (Entra sync), decided by the owner 2027-01-01: where the current photo came from,
-- and whether an owner or admin removed the last one.
alter table users add column photo_source text
  check (photo_source in ('upload', 'entra'));
alter table users add column photo_removed_by_admin_at timestamptz;
```

No check ties `photo_source` to `photo_media_id`: `on delete set null` clears the photo when its media row goes, and such a check would then refuse the delete. `photo_source` means something only while `photo_media_id` is set, and readers treat it so.

**Photo source (for Dubhe).** Canopus only ever writes `'upload'`: an upload sets `photo_source = 'upload'` and clears `photo_removed_by_admin_at`; the person removing their own photo clears both `photo_media_id` and `photo_source`; an owner or admin removing it clears them and sets `photo_removed_by_admin_at = now()`. None of it is in the API: `photo` stays as planned. The two columns cost nothing now and spare Dubhe a migration on `users`, the largest table every query reads.

A photo is a `media` row (kind `image`, owned by the person, `attached_at` set) with two square variants, `large` and `thumb`, stored and served like attachments. `users.photo_media_id` points at the current one.

### API (`/api/v1`, tag `people`)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `PUT /users/me/photo` | any active person, for themselves | JSON `{uploadId}`: one of their uploads from `POST /uploads` | `200 User` (with `photo`); `403 forbidden` if deactivated meanwhile |
| `DELETE /users/me/photo` | the same | — | `200 User` (with `photo: null`); also when there was no photo; `403 forbidden` if deactivated meanwhile |
| `DELETE /users/{id}/photo` | owners and admins; anyone active with their own ID | — | `204`; `404 not_found` for an unknown person or one without a photo; `403 forbidden` for members (and for owners and admins demoted while it waited). With the caller's own ID: as `DELETE /users/me/photo`, `204` even without a photo |
| `GET /media/{id}/{variant}` (changed) | anyone signed in, for someone's current photo | `large` or `thumb` | the bytes, as for attachments |

**Every person in the API gains `photo`.** `UserSummary` (directory, profiles, post and comment authors, reactors, voters, seen-by, members, notifications, invites, announcements, the audit log, search and typeahead), `User` (profiles, the session, `PATCH /users/me`) and `OrgChartPerson` get:

```ts
/** A person's profile photo, square, cropped from the centre: paths under the server's origin. */
export interface PersonPhoto {
  /** 128 × 128 px, for lists and small avatars. */
  thumb: string;
  /** Up to 512 × 512 px, for the profile. */
  large: string;
}
// UserSummary, User, OrgChartPerson: photo: PersonPhoto | null
```

The paths are `/api/v1/media/{mediaId}/thumb` and `.../large`. `photo_media_id` is a column of `users`, which every one of those queries already reads, so no query gains a join. Chat (Arcturus) uses `UserSummary` for members and message authors, so its answers carry `photo` too.

**Errors** (no new codes; as built, with the two steps):
- `422 validation_failed` on `uploadId`: not one of the caller's uploads that no post has ("This upload isn't available. Upload the photo again."); not a JPEG, PNG, GIF or WebP ("Choose a JPEG, PNG, GIF or WebP image."); smaller than 128 × 128 px ("Choose a photo at least 128 pixels wide and tall."); a long side more than 12.5 times the short one, so its `large` variant is under 128 px ("This photo is too long and thin. Choose one whose long side is at most 12 times its short side."); and the worker's own refusals.
- `POST /uploads` keeps its own refusals: over `BEACON_UPLOAD_MAX_MB` is its `413 upload_too_large`, and its pixel limits (64 megapixels, 16,384 px a side) apply. There's no photo-only size cap.
- `403 forbidden`: deactivated while the request waited. `429 rate_limited` and `503 busy`: as for the logo.

### Policy (`policy.rs`, unit-tested)
- `can_change_own_photo(org_role)`: every active person sets, replaces and removes their own photo. Nobody sets anyone else's.
- `can_remove_photo_of(actor_role)`: owners and admins remove anyone's photo, for moderation (an offensive photo shouldn't wait for its owner). It's the only way one person changes another's photo.
- **Audit.** Changing or removing one's own photo records `user.updated` with `{"fields": ["photo"]}`, as profile edits do (names of fields, never values). An owner or admin removing someone's photo records a new action, **`user.photo_removed`** (target the person, details `{"source": "upload" | "entra"}`, where the removed photo came from, for Dubhe), which the audit log's filters and the web's labels learn. Removing one's own photo is `user.updated`, whichever route it takes (`DELETE /users/me/photo`, or `DELETE /users/{id}/photo` with one's own ID).
- Deactivated people keep their photo, as they keep their posts; owners and admins can still remove it.

### Limits and rate limits
- **File:** as any upload's (`BEACON_UPLOAD_MAX_MB`; phone photos are 2 to 12 MB), not a photo-only 20 MiB; JPEG, PNG, GIF and WebP, by their bytes, never the client's type. HEIC isn't decoded: the mobile pickers hand over JPEGs, and browsers convert HEIC when the file input accepts only those four types.
- **Pixels:** at least 128 × 128, and 128 px on the short side of the upload's `large` variant (a long side at most 12.5 times the short one); at most 64 megapixels and 16,384 px a side (the pipeline's limits). The rest of the pipeline's limits apply unchanged: 768 MiB processing budget, 2 images at once, 2 per person, 10 per person waiting, 15-second deadline, 2-minute wait before `503 busy`.
- **Rate:** `Limit::ProfilePhoto`, 10 new photos an hour per person (a 60-minute window, as announcements have). Removing isn't limited. Each upload also counts against the person's 10 uploads in progress.

### Privacy: decoding and re-encoding
A new `beacon_media::process_photo(bytes, format, &limits)` reuses everything `process_image` does: the same header checks before decoding, the same decoders with their allocation limits, the same deadline. Then:
1. The EXIF orientation is applied.
2. The image is cropped to its centre square, in place (no second copy of the pixels).
3. Transparency is flattened onto white, so every photo is an opaque JPEG and no initials show through it.
4. It's scaled down (never up) to `large`, at most 512 × 512, JPEG quality 85, and `thumb`, 128 × 128, quality 80, both 4:2:0 with optimised Huffman tables. An animated GIF gives its first frame.
5. Nothing of the file survives but the pixels and the ICC profile rebuilt with only its colour tags: no EXIF (so no GPS, camera or dates), XMP, IPTC, comments or trailing data. The uploaded bytes are never stored, not even the `full` size: a photo has only `large` and `thumb`. (As built, the upload the photo was made from keeps its own variants, cleaned by `POST /uploads` as every upload is, detached and never served again, until the clean-up takes them 30 days later.)

It runs on the server's existing processing path (`media::processing::run_budgeted`), so **Gienah** (Martin's item: image decoding in a separate process with memory and time limits) covers photos with no change here. Until Gienah, photos carry the same decoder risk as post images, and no more.

**When a photo is replaced or removed,** the old row is marked detached in the same transaction, so it answers 404 at once, and the hourly clean-up's existing rule (detached media, after 30 days) deletes its row and files together. The upload it was made from is detached the same way when the photo is set. Nothing is deleted straight after the commit.

**Serving.** `GET /media/{id}/{variant}` gains one rule: the current photo of any person is readable by anyone signed in (as link-preview images are); a replaced or removed one is `404`. Everything else about serving is unchanged: `Content-Type: image/jpeg`, `nosniff`, the sandbox CSP, `Cross-Origin-Resource-Policy: same-origin`.

### Caching
- Media answers `Cache-Control: private, max-age=31536000, immutable` with an ETag. A new photo is a new media ID and so a new path: nothing is ever stale, and a photo is fetched once per device.
- API responses stay `no-store`. After a change, the web updates its session and profile queries from the `User` answer; other people see it on their next fetch.
- Mobile loads photos through `expo-image` with the bearer token as a header (like attachments, `lib/media/urls.ts`) and `cachePolicy="memory-disk"`; its caches are already emptied at sign-out (`useMediaCaches`).

### Performance (3,000 people)
- **Bytes:** a `thumb` is about 5 KB and a `large` about 40 KB (the tests bound them: under 16 KB and 96 KB for a noisy 12-megapixel photo). A directory page of 25 fetches about 125 KB of photos the first time, then nothing. 3,000 photos take about 135 MB of disk.
- **Serving:** one request per photo per device, each a lookup by `media_pkey` plus `users_photo_idx`, about 0.1 ms of database time.
- **API:** `photo` comes from `users.photo_media_id`, a column already read: no extra joins, no extra queries.
- **Processing:** a 12-megapixel JPEG decodes, crops and encodes in well under a second on the NAS's N100, within the 15-second deadline; at most 2 images are processed at once across the server, so a burst of new photos queues rather than exhausting memory.

### Web (slice 4)
The owner's rules (via Martin, 2027-01-01): photos use S2's own `Avatar`, stacks of people use S2's `AvatarGroup`, the existing `Initials` is the fallback, and all of it sits behind one component used wherever a person is shown.
- **`PersonAvatar`** (`ui/PersonAvatar.tsx`, Aston's lane): `PersonAvatar({name, id, photo, size})`, with `photo: PersonPhoto | null` and `size` `'M' | 'L'`, the `Initials` sizes (32 and 80 px).
  - **With a photo:** S2 `Avatar` (`@react-spectrum/s2` 1.9: `src`, `alt`, `size`, `isOverBackground`; it draws only the image), `src` = `thumb` at M and `large` at L, `alt=""`. The `Initials` stay underneath until the image has loaded, and S2's `Avatar` shows over them once it has (it's transparent until then). S2's `Avatar` has no error fallback, so `PersonAvatar` listens for the image's `error` (React passes an image's `load` and `error` to its parents' handlers) and then shows the `Initials` alone, for that photo path.
  - **Without a photo,** or once it has failed: `Initials`, exactly as today.
  - **In an `AvatarGroup`:** it reads the group's size from S2's `AvatarContext`, so a fallback `Initials` takes the same size and overlap as the photos beside it.
  - **Decorative:** `alt=""` and `aria-hidden`, because the name is always next to it. Where a stack stands alone, the `AvatarGroup`'s `label` names it.
- **Used everywhere a person is shown,** replacing every direct `Initials` use: the account button (`app/AppShell.tsx`), posts (`posts/PostCard.tsx`, `UnsentPostCard.tsx`), comments (`posts/engagement/comments/CommentItem.tsx`), people lists (`posts/engagement/PeopleList.tsx`: reactors, voters, seen by), members and requests (`groups/MembersPanel.tsx`), notifications (`ui/NotificationList.tsx`), mention typeahead (`composer/TypeaheadPlugin.tsx`), the org chart (`people/OrgChart.tsx`), the directory and profiles (`routes/people.tsx`, `routes/person.tsx`, `people/ReportingLine.tsx`), the Me page (`routes/me.tsx`), and chat (`ui/chat/ChatThread.tsx` and `ui/chat/ConversationList.tsx`, from Atria's blocks, once they're on `develop`). `Initials` stays, used only by `PersonAvatar`.
- **Stacks (`AvatarGroup`):** no screen stacks people today. Group conversations in chat (`ConversationList`) get one for their first three members. Faces on "Seen by" and on reactions need the server to send the first few people with each post's counts, which it doesn't yet: that's slice 5, below, if the owner wants it.
- **Edit profile** (`routes/settings-profile.tsx`): a **Profile photo** section above the fields, with the photo (or initials) at size L, **Upload photo** or **Change photo** (a React Aria `FileTrigger` on an S2 `Button`, accepting `image/jpeg,image/png,image/gif,image/webp`), and **Remove photo** behind a confirmation ("Remove your photo? Your initials show instead."). Its description says "JPEG, PNG, GIF or WebP, at least 128 pixels square, up to the upload limit. Photos are cropped to a square from the centre." The button shows progress while uploading; success is announced ("Photo updated", "Photo removed") and errors show in an inline alert in the server's words. Big files are refused before upload, with the same message.
- **Removing someone's photo** (owners and admins): on a profile with a photo that isn't theirs, **Remove photo** behind a confirmation ("Remove Ada Lovelace's photo? They can add a new one. This is recorded in the audit log.").
- The audit log (`routes/admin-audit.tsx`) labels `user.photo_removed` "Removed someone’s photo" (added in slice 3).
- **After a removal** (an owner's or admin's, or a moderation action that removes a photo), refetch the people shown: their photo's bytes are cached `immutable`, so only a fresh `photo: null` stops them being drawn.

### Mobile (slice 4)
- **`Avatar`** (`packages/ui-native`, Aston's block) takes `photo?: {uri, headers} | null` and draws it with `expo-image` (a new peer dependency of the kit; the app already has it) over the initials, clipped to the circle, with `cachePolicy="memory-disk"` and no fade. The initials, in the person's own colours, show while it loads and whenever there's no photo or it fails (`onError`). Same sizes, still hidden from accessibility.
- **One component:** the app's new `PersonAvatar({person, size})` (`components/PersonAvatar.tsx`) turns the person's `photo` into that source (`thumb` up to 128 device pixels, otherwise `large`; server paths only, with the session's bearer header, through `lib/media/urls.ts`) and replaces every `Avatar` of a person: `PersonRow`, `Profile`, `PostCard`, comments (`CommentRows`, `CommentBar`), `PeopleList`, group members, requests and add-members, the org chart (`OrgChartLevel`, `people/org-chart/[id]`), search results, compose and the Me tab. The kit's own composites take the same source: `NotificationListItem` (`actorPhoto`) and, from Avior's blocks, `ChatThread` and `ConversationListItem`.
- **Edit profile** (`app/settings/profile.tsx`): the photo at 88 pt, **Choose photo** (`expo-image-picker`, images only, `allowsEditing` with a square aspect, so iOS and Android offer their own crop editor), **Remove photo** behind a confirmation alert. Progress while uploading, announced results, errors in an inline alert. The picked copy is staged and deleted like attachments' (`lib/attachments/native.ts`, `caches.ts`).
- No admin removal on mobile: moderation is on the web.

### Accessibility
Photos are decorative everywhere (`alt=""` and `aria-hidden` on the web; hidden from accessibility on mobile), because the name is always next to them. The photo controls are labelled buttons; the file dialog opens from a keyboard-reachable button; confirmations are S2 `AlertDialog`s and native alerts; results are announced. The 32 and 80 px (44 and 88 pt) sizes don't change, so layouts and touch targets stay as they are.

### Tests
**`crates/media`** (unit): `process_photo` crops a landscape and a portrait image to their centre squares (checked by colour bands), applies EXIF orientation before cropping, flattens transparency onto white, keeps no EXIF, GPS, XMP or comments, gives the first frame of an animated GIF, never scales up, and keeps `large` and `thumb` within their byte bounds.
**Server** (`crates/server/tests/photos.rs`, `#[sqlx::test]` over HTTP): set, replace, remove; the old photo 404s at once and the clean-up takes it, and the upload it came from, 30 days later; every person-shaped answer carries `photo` (directory, profile, post author, comment author, reactors, notifications, members, org chart, search); uploads that aren't images, tiny images and too long and thin ones refused with the plan's words, before the worker; the rate limit; only the person sets their own; owners and admins remove others' (audited `user.photo_removed`), members get 403, and an owner or admin demoted while the removal waits removes nothing; one's own ID removes one's own photo; self changes audited as `user.updated` with `photo`; a deactivated person's photo still served; 401 without a session; `policy` unit tests; OpenAPI drift.
**Web:** `PersonAvatar` with and without a photo, while loading, after an error (the `Initials` come back) and in an `AvatarGroup`, at both sizes; no direct `Initials` use left outside it; the Edit profile photo section (upload, progress, errors, remove with confirmation, announcements); admin removal; the audit label.
**Mobile:** `PersonAvatar`'s source (size to variant, server paths only, the token header); `Avatar`'s model (photo or initials); the photo section's model (picking, upload answers, errors); `KNOWN_CODES` unchanged.

### Changelog
- Slice 3 (Added): "Profile photos on the server: people set, replace and remove their own photo, cleaned of metadata and cropped to a square, and owners and admins can remove one, which is recorded in the audit log. Nothing shows them yet."
- Slice 4 (Added): "Profile photos: add, change or remove yours from Edit profile on the web or in the mobile app, and it shows wherever your initials did. Owners and admins can remove someone's photo on the web."

---

## Slice 5 (if the owner wants it): faces on "Seen by" and reactions

Posts carry only counts for seen-by and reactions. Faces need the server to send, with each post, the first three people of each (a lateral join limited to 3 per post, through the existing `post_views (post_id, seen_at desc)` and `post_reactions (post_id, …)` indexes; a feed page of 20 posts adds two small index lookups per post). The web then shows an `AvatarGroup` of `PersonAvatar`s before "Seen by 12" and the reaction counts, and mobile the same with overlapping `Avatar`s. Its own branch (`feature/canopus-faces`) after slice 4, and only on the owner's word.

---

## Spectrum (rule 11: Spectrum first)

UI copy follows Spectrum's writing guidelines: sentence case, short, and errors that say what happened and what to do.

**Web: the S2 1.9 components each slice uses** (`@react-spectrum/s2`)

| Slice | Need | S2 |
|---|---|---|
| 1 | The reporting line | `Breadcrumbs` and `Breadcrumb`: managers link to their profiles, the person is the current item, and past four items (or when there's no room) the ones in between fold into the breadcrumbs' own menu. `InlineAlert` and `Button` when the rest can't be loaded |
| 2 | Department and location filters | `Picker` with `PickerItem`s (the count as each item's description); `TagGroup` showing the filters in use, each removable, with `groupActionLabel` "Clear filters"; `IllustratedMessage` when nobody matches; the existing `SearchField` and `ListView` |
| 4 | Photos | `Avatar` for a photo and `AvatarGroup` for stacks (the owner's choice), behind `PersonAvatar`; `FileTrigger` (React Aria, as S2's docs pair it) on an S2 `Button` to choose a photo, inside a `DropZone` so a photo can be dropped on it; `DialogTrigger` and `AlertDialog` to confirm removing one; `ToastQueue` (the app's `lib/toast.ts`) for "Photo updated" and "Photo removed"; `InlineAlert` for refusals; the `Button`'s `isPending` while uploading |

**Custom pieces, and why S2 doesn't cover them.** Each starts with a comment naming its S2 gap.
- `PersonAvatar` (slice 4): S2's `Avatar` draws only an image, with no fallback when there's none or it fails, so it's composed with Beacon's `Initials`. Considered: `Avatar` alone (no fallback), `Image` with `renderError` (no circle, no sizes matching `Avatar`).
- `Initials` (exists, Menkar): S2 has no initials avatar. It stays as `PersonAvatar`'s fallback only.
- `PersonLink` (slice 1, moved out of the profile page): S2 has no person row, so it composes S2's `Link` with the person's avatar and their job in Geist Mono. Considered: `ListView` (a whole list for one or two people, and the profile's direct reports aren't a selectable collection), `Card` (too heavy inside a profile section).

**Mobile** (`packages/ui-native`, Spectrum 2 foundations and patterns)
- Slice 1: the kit's `ListGroup` and `ListItem`, as the org chart's own "Reports to" uses. Breadcrumbs don't suit a narrow screen with long names, and Spectrum's mobile pattern for a hierarchy is a list.
- Slice 2: a new kit `Picker` (the ui-native audit's item 2, `docs/ui/ui-native-spectrum-audit.md`): S2's Picker anatomy on the kit's `Tray`: label, value, chevron, options with descriptions, an "All" first option, an error. The app's `ChoiceList` is promoted into the kit as its list rather than written again. Model and tests in `pickerModel.ts`.
- Slice 4, from the audit: **item 3**, the kit's `Avatar` gains a photo through `expo-image`, the coloured initials while it loads and when it fails, an `isOverBackground` outline for stacks and the disabled opacity; **item 4**, a kit `AvatarGroup` (overlap of a quarter of the size, each avatar outlined in the container colour, an optional label, one accessible name, and at 28 pt and below the initials become one letter in Geist Mono 11/12, as the 14 pt floor doesn't fit); **item 5**, S2's `ProgressCircle` (blue-900 arc on a gray-300 track, S/M/L, determinate), which shows the photo upload's progress. Confirmations are native alerts.

---

## Contracts summary

| What | Slice | Notes |
|---|---|---|
| `GET /org-chart/{id}/chain` | 1 | Exists (Markab); now also used by profiles |
| `GET /users?department=&location=` | 2 | New query parameters |
| `GET /users/facets` → `DirectoryFacets` | 2 | New |
| `PUT /users/me/photo {uploadId}`, `DELETE /users/me/photo` → `User` | 3 | New; `403` if deactivated meanwhile |
| `DELETE /users/{id}/photo` → `204` | 3 | New, owners and admins, audited `user.photo_removed`; with one's own ID, anyone active, as `DELETE /users/me/photo` |
| `photo: PersonPhoto \| null` on `UserSummary`, `User`, `OrgChartPerson` | 3 | New field everywhere a person appears |
| `GET /media/{id}/{variant}` | 3 | Reads current profile photos for anyone signed in |
| Migration | 3 | `0025_profile_photos.sql` |
| Error codes | — | None new |
| Audit actions | 3 | `user.photo_removed` |
| Rate limits | 3 | `ProfilePhoto`: 10 an hour per person |

## Questions
- **Owner:** is admin removal of photos wanted now (this plan says yes, audited), or should it wait for the moderation queue (Eltanin)?
- **Dubhe (Entra photo sync), decided by the owner (2027-01-01, relayed by Martin):** (1) the person's own upload wins: Dubhe never replaces a photo whose `photo_source` is `'upload'`; (2) the photo's source is stored (`photo_source`, above), so Dubhe fills only empty photos and replaces only its own (`'entra'`); (3) an owner's or admin's removal (audited as `user.photo_removed`) blocks Entra's photo: while `photo_removed_by_admin_at` is set, Dubhe doesn't bring one back, until the person uploads their own (which clears it). Dubhe is after the MVP; Canopus only stores the two columns and keeps them right.
- **Owner:** faces on "Seen by" and reactions (slice 5) need a small server change; build it after slice 4?
- **Aston:** Atria's and Avior's chat blocks switch to the shared avatar in slice 4: web `ui/chat/ChatThread.tsx` and `ui/chat/ConversationList.tsx`; native `ChatThread.tsx`, `ConversationListItem.tsx` and `NotificationListItem.tsx` in `packages/ui-native`.
