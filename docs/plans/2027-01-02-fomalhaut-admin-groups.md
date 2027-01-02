# Fomalhaut: the admin console for groups and the organisation

> **For Claude:** three parts, each its own branch and release, built test-first (superpowers:test-driven-development): server and contract first, then the web. The admin console is web-only. **Part 1 of 3** is `feature/fomalhaut-admin-groups` (from `develop` at 0.0.39); parts 2 and 3 start once part 1 is merged.

**Goal:** owners and admins oversee every group from Admin › Groups (F29 in `docs/research/workplace-features.md`): find any group, spot the ones nobody runs any more and give them an admin, archive groups that are done, and make a group more private; later, delete groups, and set the organisation's name and logo.

**Why three parts.** Everything together is too big for one sound release and one security review. Part 1 is the console and the powers that already exist in the rules (archive) or fix a hole Enif left (groups whose only admin was deactivated). Part 2, deleting groups, changes what every feed, search, notification and event shows, so it gets its own review. Part 3, the organisation's name and logo, touches uploads and Aston's shell, not groups. Each part is useful on its own.

| Part | Branch | What |
|---|---|---|
| **1 of 3** | `feature/fomalhaut-admin-groups` | Admin › Groups: every group, with search and privacy, state and no-admin filters; member, admin and last-post counts; groups without an active admin flagged; appoint an admin, archive and unarchive, change privacy. Server and web |
| **2 of 3** | `feature/fomalhaut-delete-groups` | Deleting a group (soft, restorable for 30 days) and restoring it. Server and web |
| **3 of 3** | `feature/fomalhaut-org-settings` | Admin › Organisation: the organisation's name and logo, with the web header showing them (a request to Aston). Server and web |

**Not in scope** (any part): SMTP and Entra settings (see "Coming later"); default and required groups (Gacrux); bulk actions (see Follow-ups); reading secret groups' content (the governance rules keep admins out; a compliance flow is post-MVP); removing or demoting a group's admins from the console (their fellow admins can; see Follow-ups); mobile.

---

## Decisions (part 1)

Made by the coordinator for Fomalhaut (2027-01-02), plus what building it needed. Each can be revisited.

1. **Who.** Organisation **owners and admins** use the console (`policy::can_oversee_groups`), as in the research permission matrix ("Groups oversight: archive, transfer, default groups"); members get `403 forbidden` before anything about a group is looked at. There is no owner-only action in part 1.

2. **Secret groups stay private, and the console says barely more about them than the audit log already does.** `policy::see_group` keeps a secret group to its members, organisation admins included, and that doesn't change. The audit log (Elnath, decided 2027-01-01) already shows owners and admins that a secret group they aren't in exists, when it was created, archived or unarchived, and the membership changes it audits (who was added, removed or changed role), without its name. But not every change is audited: **joining an open group and leaving aren't**, so the log doesn't add up to a member count. So the console shows:
   - A secret group the reader isn't in is listed as a **hidden row**: its ID, privacy, whether it's sample data, when it was created, whether it's archived, **how many active admins it has** (or that it has none) and whether anyone active is left to appoint. **Never** its name, description, last post or **member count** (`memberCount: null`; decided in the security review, 2027-01-02: an exact count would say more than the log does).
   - The admin count is the one thing the log doesn't quite give (an admin who leaves isn't audited): it's what the console is for, so it stays.
   - **What that still lets an owner or admin learn** (the second security review, 2027-01-02): deactivating someone and watching a hidden row's admin count, its "No admin" flag, or whether anyone is left to appoint, shows whether that person was its admin or its last member. As with appointments (decision 4), each try is destructive (someone loses access to Beacon) and audited under the actor's name. "Whether anyone is left to appoint" counts sample people in a real group while the automatic pick doesn't, so it can say yes and the appointment still answer `403`; a follow-up makes them agree.
   - **Search never matches it** (search is by name, and probing names would reveal them), and it **sorts after every named group**, by creation, so where it sits says nothing about its name; its cursor carries no name.
   - **The one action on it** is appointing an admin when it has none, without naming anyone (decision 4). Archiving it or changing its privacy answers `404`, as its page and members do: the reader can't see it.
   - Secret groups the reader *is* in are listed like any other group.

3. **Groups without an active admin.** A group has an active admin when one of its admins is active and, in a real group, not a sample person: the count `keep_an_admin` already uses, so the console and the last-admin rule agree. A group loses its last active admin when that admin is deactivated (Enif decided, in its decision 13, to leave these to Fomalhaut) or when sample data is removed; the last admin can't leave or be demoted (`409 last_admin`). The company group always has the owners. Such groups are **flagged** ("No admin" in the Admins column), **counted** in every page (`withoutAdmin`, whatever the filters, so the page can say "3 groups have no admin"), and **filtered** with `needsAdmin=true`.

4. **Appointing an admin** (the fix for groups nobody runs, and the "transfer" of the research's matrix):
   - **Named:** on any group the reader can see, except the company group (its admins follow organisation roles: `409 company_group`), the reader names an **active member** (in a real group, not a sample person, who wouldn't count), who becomes an admin. Groups that already have admins are allowed too, to add one or hand over; archived groups too, since settings and members still work there. Someone who isn't such a member is `422` on `userId`; naming someone already an admin changes nothing. Members are picked with `GET /groups/{id}/members`, which lists members wherever the group is visible.
   - **Automatic:** leaving out `userId` appoints **the active member there longest, a moderator first if there is one** (as chat hands on its admin role, Enif decision 6). Only for a group **with no active admin**, visible or hidden. For a hidden group it's the only way: naming someone there is `403` (the reader can't see who's in it), and a hidden group that has an admin is `403` too (its admins run it). If nobody who could be made an admin is left, `403` saying so. `"userId": null` is a `422`: leaving it out is how to ask Beacon.
   - **A disclosure made on purpose** (the security review, 2027-01-02): the audit entry names the new admin (`userId`), in hidden groups too, because owners must know who holds admin power in a secret group, as `group.role_changed` already shows them. So an automatic appointment in a hidden group **reveals one member to owners and admins**. Deactivating each appointee and appointing again would reveal more, one at a time; each round is destructive (someone loses access to Beacon) and audited under the actor's name, so it can't be done quietly.
   - Nobody is added to a group this way: only members are appointed. An admin who wants to run a group they aren't in joins it first (Kochab lets them join any group they can see), then appoints themselves.
   - Audited as `group.admin_appointed` (decision 8); the new admin gets the usual membership event.

5. **Archiving and unarchiving** are already oversight (0.0.3: a group's admins, and organisation owners and admins; never the company group). The console uses `POST /groups/{id}/archive` and `/unarchive`, as the group page does, with the group page's confirmations. What changes: those endpoints now read the caller's organisation role again once the group's lock is theirs (decision 7), instead of trusting the role their session loaded with. **Joining** had the same race (Kochab lets organisation owners and admins join closed groups without asking, and records it): `POST /groups/{id}/join` now reads the role the same way, so someone demoted while waiting asks to join like everyone else.

6. **Changing privacy: the same rule as for a group's own admins, no more.** A group can always become more private (open → closed → secret); it becomes less private only while it has **no posts** (`409 privacy_widening`), because its posts were written for the smaller audience; the company group stays open (`409 company_group`). Oversight is not a way around that rule: moving a secret group to open would show everyone its history, and nobody can do that, the group's own admins included. An admin who needs a wider group creates a new one. Going secret cancels pending requests to join, as it does for group admins. An admin who isn't a member and makes a group secret loses sight of it: the dialog says so first, and the answer is the hidden row. A separate endpoint, `PUT /admin/groups/{id}/privacy`, because `PATCH /groups/{id}` is the group admins' (name, description and posting are theirs, not oversight's).

7. **Refused before the lock, then decided under it.** Only people who can see a group, or who may act in it, wait for its lock (`groups::lock_visible`'s rule). So each change first reads the group without a lock and refuses what a caller who can't see it may never do: a privacy change (`404`), a named appointment (`403`), an automatic appointment while it has an active admin (`403`). Otherwise an outside admin could time refusals against the group's members posting, joining or leaving, a timeline of activity in a secret group. The same rules are checked again under the lock. **Concurrency: the caller's role is read again under the group's lock.** Every change here takes the group's row lock (`groups::lock_row`, as every change to a group does), then reads the caller's organisation role with `users::current_role_held`, which holds their row `for share` until the change commits: an admin demoted or deactivated while their request waited acts with the role they have now (`403` without one), and demoting or deactivating them waits until the change is done. Then the group is read again, with the caller's membership, and every rule is checked on that. Appointing also holds the new admin's row `for share`, so a deactivation under way finishes first and they're checked as they are after it. Lock order: group, caller, appointee; role changes and deactivation lock people without holding any group's row, so the two can't deadlock.

8. **Audit.** `group.admin_appointed` (new) with `{userId, from, automatic}`; for readers outside a hidden group it keeps all three (who and which roles, as `group.role_changed` does). A privacy change from the console is `group.updated` with `{fields: ["privacy"], from, to}`; outside readers keep `fields`, as before. Archiving is audited as before. Repeating something already done (appointing an admin, the same privacy) writes nothing.

9. **Rate limit.** Appointing and privacy changes share one limit per person, 60 a minute (`Limit::ManageGroups`, `429 rate_limited`), like people changes: a stolen admin session can't rearrange every group in seconds. Reading the list isn't limited; archiving keeps the group API's behaviour.

10. **The list.** By name (lower case), then ID; hidden rows after, by ID (UUIDv7, so by creation); a hidden row's cursor carrying a name is `422`. `q` matches names anywhere, ignoring case, with `%` and `_` literal (no typo-forgiving: admins look for a group they know); up to 100 characters, control characters as spaces. `privacy` (`open`, `closed`, `secret`), `state` (`active`, `archived`) and `needsAdmin` (`true`, `false`) filter; absent or empty means all. `limit` 1 to 100 (default 50). Cursors are the list's own: malformed, foreign, or carrying a name nothing could have, `422` on `cursor`, never a 500; all bad parameters are named together.

11. **Last activity is the last post.** "Last activity" in the brief is `groups.last_post_at`, kept as posts are written, and shown as "Last post": exact and free to read. Counting comments too would scan every comment of every listed group.

12. **Sample groups** are listed with a "Sample" badge and can be acted on like any other: unlike sample people (Enif decision 9), a group has no sign-in or organisation role that changing it could confuse, and it goes with the sample data.

13. **Each row says what the reader may do** (`viewer`), from `policy`, as `Group.viewer` does for the group page: whether they may appoint an admin, archive or unarchive, and to which privacies they may move the group. The web offers only those; the server still decides.

## Parts 2 and 3 (outlines; each gets its own Contracts when it starts)

**Part 2, deleting groups.** Governance safeguard 3 ("undo before delete") decides the shape: a **soft delete**, restorable from Admin › Groups (a "Deleted" state) for 30 days, after which a retention job removes it (the job comes with retention, post-MVP; until then deleted groups stay restorable).
- **Confirmation by typing the group's name, whatever it holds**, checked by the server too (`confirmName`), rather than "only if empty": an empty group is usually the one nobody needs confirmed, and a group with posts is exactly the one that needs it. So the rule is one rule.
- Secret groups the reader isn't in can't be deleted (they can't type a name they can't see).
- A deleted group is hidden from everyone everywhere: the group page, feeds, search, hashtags, notifications, saved posts and realtime. Part 2's plan settles how one predicate guarantees that, with a test per surface, in the way secret groups are tested today.

**Part 3, the organisation's name and logo** (Admin › Organisation, owners and admins).
- **Name:** `instance.name`, already public in `GET /setup` as `orgName` (the sign-in screens and the composer's "who can see this" line read it). Changing it is validated like setup's, and audited (`instance.updated`).
- **Logo:** uploaded through the existing uploads API, so Gienah's sandboxed worker decodes it (never in-process), stored as media. **A square variant**, 96×96 (and 192 for 2×), because the shell's header holds a 32px brand mark next to the name, and a square fits the header, the tab title and, later, the mobile app; a wide logo is padded into the square rather than squeezed. `GET /setup` gains `orgLogo` (its URLs, or `null`).
- **The header belongs to Aston's shell:** a request on the board to show the logo and name (and the name in the page title) from `GET /setup`, falling back to the Beacon wordmark.

**Coming later, not in Fomalhaut:** SMTP (with Deneb, essential email) and Entra ID (Diphda, Dubhe, Hamal) are post-MVP; their settings will join Admin › Organisation then. No UI for them now.

---

## Contracts (part 1)

### Permissions (`policy.rs`, unit-tested with the other rules)

| Rule | Owner | Admin | Member |
|---|---|---|---|
| `can_oversee_groups`: the list and the actions below | ✓ | ✓ | |
| `appoint_group_admin(group, actor, named, has_active_admin)`: a group they can see, naming a member, or without naming when it has no active admin | ✓ | ✓ | |
| … a secret group they aren't in: only without naming anyone, only when it has no active admin | ✓ | ✓ | |
| … the company group | `409 company_group` | | |
| `oversee_privacy(group, actor, to, has_posts)`: a group they can see; more private always, less private without posts | ✓ | ✓ | |
| … the company group | `409 company_group` | | |
| `archive` / `unarchive` (unchanged): also the group's own admins | ✓ | ✓ | |

`change_privacy` (the group admins' rule) and `oversee_privacy` share one function for the move itself (`privacy_move`), so the two can't drift apart.

### Data model

No schema change, so no migration (0020 stays free). The list counts members and admins per group with `group_members`' primary key, for the page's groups only; the measurements (Performance) didn't need more. A partial index `group_members (group_id) where role = 'admin'` could follow if organisations grow tenfold.

### API (`/api/v1`, JSON, camelCase; tag `admin`)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `GET /admin/groups` | owners, admins | `?q=&privacy=&state=&needsAdmin=&cursor=&limit=` | `200 AdminGroupsPage` |
| `POST /admin/groups/{id}/admins` | owners, admins (see Permissions) | `AppointGroupAdminRequest {userId?}` | `200 AdminGroup` |
| `PUT /admin/groups/{id}/privacy` | owners, admins | `ChangeGroupPrivacyRequest {privacy}` | `200 AdminGroup` |
| `POST /groups/{id}/archive`, `/unarchive` (tag `groups`, changed) | as before | — | as before; the caller's role is read again under the group's lock |

**Answers.**
- The changes answer with the group as the list shows it to the caller afterwards (a hidden row, if they've just made a group secret that they aren't in).
- `403 forbidden`: not an owner or admin (before anything else), or a rule in Permissions, with the reason. `404 not_found`: no such group, an ID that isn't a UUID, or (privacy) a secret group the caller isn't in. `409 company_group`, `409 privacy_widening`. `422 validation_failed`: a `userId` who isn't an active member, or left out where it's needed. `429 rate_limited`.
- Answer order, as for groups: `403` for non-admins first, then `404`, then `403`, then `409`, then `422`, then `429` (checked only when something changes).

### Types (`packages/core/src/groups.ts`, checked by `groups.contract.ts`)

```ts
export type GroupState = 'active' | 'archived';

/** A group as the admin console lists it (`GET /admin/groups`). */
export interface AdminGroup {
  id: string;
  /** `null` for a secret group the reader isn't in: they see that it exists, not what it's called. */
  name: string | null;
  privacy: GroupPrivacy;
  isCompany: boolean;
  /** Made-up groups from sample data. */
  isSample: boolean;
  /** A secret group the reader isn't in: no name and no last post, and only an admin to appoint. */
  isHidden: boolean;
  archivedAt: string | null;
  createdAt: string;
  /** Active members; `null` for hidden groups (joining an open group and leaving aren't audited). */
  memberCount: number | null;
  /** Active admins (in a real group, sample people don't count). 0: nobody runs the group. */
  adminCount: number;
  /** When the latest post was written; `null` without posts, and for hidden groups. */
  lastPostAt: string | null;
  /** The reader's role in the group, or `null` when they aren't a member. */
  viewerRole: GroupRole | null;
  viewer: AdminGroupViewer;
}

/** What the reader may do to the group from the console. The server decides. */
export interface AdminGroupViewer {
  canAppointAdmin: boolean;
  /** Archive it, or unarchive it when it's archived. */
  canArchive: boolean;
  /** The privacies it may move to, most open first; empty when none. */
  privacyOptions: GroupPrivacy[];
}

export interface AdminGroupsPage extends Page<AdminGroup> {
  /** Groups without an active admin, across the organisation, whatever the filters. */
  withoutAdmin: number;
}

export interface AdminGroupsFilters {
  q?: string;
  privacy?: GroupPrivacy;
  state?: GroupState;
  needsAdmin?: boolean;
}

export interface AppointGroupAdminRequest {
  /** An active member; leave out to appoint the member there longest (groups without an admin). */
  userId?: string;
}

export interface ChangeGroupPrivacyRequest { privacy: GroupPrivacy }
```

### Audit (Elnath)

| Action | Target | Details | Kept for readers outside a hidden group |
|---|---|---|---|
| `group.admin_appointed` (new) | the group | `{userId, from, automatic}` | all three |
| `group.updated` (from the console) | the group | `{fields: ["privacy"], from, to}` | `fields` |

The web labels the new action "Appointed a group admin".

### Web: Admin › Groups (`routes/admin-groups.tsx`, components in `groups-admin/`, API in `lib/groupsAdmin.ts`)

- **Address:** `/admin/groups?q=&privacy=&state=&needsAdmin=true` (`groupsFiltersFrom` keeps only valid values); filters replace the history entry, as People's do. A **Groups** tab after People in `AdminLayout`'s tabs (`ADMIN_PAGES`), for owners and admins. No change to Aston's shell.
- **Heading** "Groups", described as "Every group in your organisation: find groups nobody runs, appoint admins, archive groups that are done." No page-level button (groups are created from Groups).
- **No admin:** while any group has no active admin and the filter isn't on, a notice `InlineAlert`: "3 groups have no admin" / "Nobody can change their settings, manage their members or answer requests to join until someone is appointed." with a **Show them** button that turns the filter on.
- **Filters** in a `search` landmark: `SearchField` "Search groups" (names; 300ms after typing stops), `Picker` "Privacy" (Any privacy, Open, Closed, Secret), `Picker` "State" (Any state, Active, Archived), `Checkbox` "Without an admin", and "Clear filters" while any is set (focus moves to the search field).
- **Table** (`TableView`, no height, "Show more groups" with `useShowMore`, sideways scrolling inside its own region on narrow screens): **Name** (the row header: a link to the group, with "Company", "Sample" badges; a hidden row says "Secret group you’re not in", quietly, with its Sample badge, and screen readers hear when it was created, to the minute, so two such rows never sound alike), **Privacy** (icon and label, as on group pages), **State** (`StatusLight`: Active positive, Archived neutral), **Members** ("Hidden" for hidden rows), **Admins** (the count; "No admin" as a notice `StatusLight` at 0), **Last post** and **Created** (Geist Mono 12px; "None" and "Hidden" where there's nothing to show), and **Actions** (`ActionMenu`, "Actions for Design", or "Actions for the secret group created 3 Jan 2027, 09:00"). Empty states for no groups and for filters matching none.
- **Actions**, only those `viewer` allows:
  - **Appoint an admin…**: for a visible group, a `Dialog` with a `ComboBox` "Member" over the group's members who aren't admins (searched as you type), then "Appoint admin"; if nobody can be appointed, the dialog says why and what to do (join the group; or archive it). For a hidden group, an `AlertDialog`: "Appoint an admin for this secret group?" / "You’re not in it, so you can’t see who is. Beacon makes the member who has been in it longest an admin, a moderator if it has one. The audit log records who." → "Appoint admin".
  - **Change privacy…**: a `Dialog` with a `RadioGroup` (Open, Closed, Secret, with the group page's descriptions); options the group can't move to are disabled, and when that's because of its posts the group's description says so ("This group has posts, so it can only become more private: they were written for a smaller audience."). Choosing Secret for a group the reader isn't in shows a notice first: "You’re not in Design. Once it’s secret, you won’t see its name or posts any more, here or anywhere." Then "Change privacy".
  - **Archive…** / **Unarchive…**: the group page's confirmations (`AlertDialog`, confirmation).
- **Outcomes** are toasts ("Ada Lovelace is now an admin of Design", "An admin was appointed", "Design is now closed", "Design archived"); failures show the server's reason in the dialog or a toast, with "Try again" only when Beacon couldn't be reached or ran into a problem (`tryAgain`), never for a refusal. The list refetches; when a row leaves the view (filtered out by its new state), focus moves to the table.

### Spectrum

- **S2 components used:** `TableView` (with `Column`, `Row`, `Cell`, `TableBody`, `TableHeader`), `ActionMenu`/`MenuItem`, `Dialog`, `DialogContainer`, `AlertDialog`, `ComboBox`/`ComboBoxItem`, `RadioGroup`/`Radio`, `SearchField`, `Picker`, `Checkbox`, `StatusLight`, `Badge`, `InlineAlert`, `IllustratedMessage` (no illustration, §2.5), `Button`, `ButtonGroup`, `Link`, `Text`, `Toast` (through `lib/toast`), and the S2 privacy icons the group pages use.
- **Considered, not used:** `ActionBar` for bulk actions (as Enif: it sits at the bottom of the `TableView`'s own scroll area, and Beacon's tables have no height, layout rule 1); `Switch` for "Without an admin" (a switch is a setting that takes effect; this is a filter, one of several, and a checkbox reads as one); a `Picker` for it ("Any", "No admin": two options read better as one checkbox); `PeoplePicker` for choosing the new admin (it's for choosing several people from the directory; this is one member of one group, which is `ComboBox`'s job, §3.4); `UnavailableMenuItemTrigger` for actions a group doesn't allow (the company group, hidden rows: the row's badges and text already say why, and a menu of explanations for every row would be noise; revisit if reviewers find the missing items puzzling).
- **Custom pieces:** none.
- **Style macro trap:** `color` always comes after `font` in a style object.
- **Copy** follows Spectrum's writing rules: sentence case, no full stop on short phrases, confirmations as questions naming the group, buttons that repeat the verb ("Appoint admin", "Change privacy", "Archive").

### Accessibility

- The table is a grid with a row header per row; each actions menu is labelled with the group's name (or, for a hidden row, its creation date); state and "No admin" are text as well as colour.
- Dialogs take focus and return it; errors inside a dialog are an `InlineAlert` that takes focus; when the row that opened one leaves the view, focus moves to the table.
- Filters are labelled, in a `search` landmark; results are announced through the shared announcer ("12 groups"). Toasts announce outcomes.

### Performance

3,000 sample people (Acamar) plus 2,000 more sample groups of 30 members each (a tenth secret, a quarter with posts), 100 of them left without an active admin, measured by `groups_admin_query_plans` (ignored; `cargo test -p beacon-server --test groups_admin -- --ignored --nocapture`), debug build on the Mac:

| Query | Plan | Execution |
|---|---|---|
| The list, 100 | one pass over `groups` with the caller's memberships hashed (by `group_members_user_idx`), a top-N sort stopping at 101; per row, whether it has posts through `posts_group_idx` | 2.0 ms |
| The page's counts | `group_members_pkey` for the 100 groups, joined to `users`, grouped | 3.9 ms |
| Groups without an active admin | the admin memberships (filtered from `group_members`), anti-joined to `groups` | 2.9 ms |

Requests took 16–38 ms end to end in the debug build (16 for a search matching nothing, 25 with `needsAdmin=true`, 38 for a page of 100), most of it the session check and building the answer. The list is sorted per request, since its order depends on who's asking (hidden groups last); at 2,000 groups that's a top-N heapsort in 50 kB.

---

## Tasks (part 1, TDD)

1. **Policy** (unit tests first): `can_oversee_groups`, `appoint_group_admin`, `oversee_privacy`, `privacy_move` shared with `change_privacy`, across privacy × membership × org role × company × archived.
2. **`GET /admin/groups`** (`crates/server/tests/groups_admin.rs`, then `groups_admin.rs`): owners and admins see every group, members `403`, signed out `401`; counts (deactivated and, in real groups, sample admins don't count); `withoutAdmin`; hidden rows (no name, no last post, counts shown; never matched by `q`; sorted last; their cursors carry no name); each filter alone and together; `%` and `_` literal; pages without repeats or gaps across the named/hidden boundary; malformed, foreign and out-of-range cursors `422`; bad `limit`, `privacy`, `state`, `needsAdmin` and long `q` named together; `viewer` per row.
3. **Appointing:** named (members only, active, not sample in a real group; already admin is a no-op without audit); automatic (moderator first, then longest there; only without an active admin; nobody left `403`); hidden groups (automatic only, only without an admin); company group `409`; archived groups allowed; audited `group.admin_appointed`; membership event; rate limited.
4. **Privacy from the console:** more private always; less private only without posts (`409 privacy_widening`); company `409`; hidden `404`; going secret cancels pending requests and turns the row hidden for a non-member; audited with `from` and `to`; same privacy a no-op.
5. **The caller's role under the lock** (each test holds the group's row, queues requests, changes the caller by SQL, then lets go): an admin demoted while waiting appoints nobody, changes no privacy and archives nothing; someone deactivated while waiting likewise; a group admin deactivated while waiting doesn't archive. Demoting an admin waits while their change is under way.
6. **Audit log:** `Action::ALL`, the hidden-group allowlist for the new action, filters know it.
7. **Contract:** OpenAPI drift, `packages/api`, `groups.contract.ts`, `AUDIT_ACTIONS`.
8. **Web:** `lib/groupsAdmin.ts` (filters from the address, query keys, API calls, labels) and the page: the list, filters in the address, Show more, the no-admin alert and its button, empty states, hidden rows, each action appearing only as `viewer` allows, the appoint dialog (member search, nobody to appoint, the hidden confirmation), the privacy dialog (disabled options and why, the losing-sight notice), archive and unarchive, outcomes and failures, focus after a row goes.
9. **Changelog**, the full gate, then the board.

## Follow-ups

- **Bulk actions** (archive or appoint for several groups): as Enif, S2 `ActionBar` needs a table with a height.
- **Removing or demoting a group's admins** from the console: their fellow admins can today; oversight may need it for a group run badly (with a notification to them).
- **Telling the new admin** they've been appointed ("You're now an admin of Design"), with part 2. Not in part 1: every notification today is about a post (`notifications.post_id` is required), so a group notification needs a migration (a nullable post, a group), a new kind in the API, and rendering on web and mobile.
- **Telling a group's admins** when someone outside it changes its privacy (optional, the security review), with the same notification work.
- **Deactivating someone who is a group's last admin** could warn in Admin › People ("Design will have no admin") and link here. **It must leave out hidden groups** (secret groups the reader isn't in): naming them would reveal them, and counting them per person would say who's in them.
- **The member picker** asks for 50 members and leaves out admins in the browser; a `role` filter on `GET /groups/{id}/members` would let the server leave them out.
- **Insights**: posts and active members per group over time (F29's "analytics"), for owners and admins.
