# Fomalhaut: the admin console for groups and the organisation

> **For Claude:** three parts, each its own branch and release, built test-first (superpowers:test-driven-development): server and contract first, then the web. The admin console is web-only. **Part 1 of 3** is `feature/fomalhaut-admin-groups` (from `develop` at 0.0.39), released as 0.0.40. **Part 2 of 3** is `feature/fomalhaut-group-delete`: its own Decisions, Surfaces, Contracts and Tasks follow part 1's below.

**Goal:** owners and admins oversee every group from Admin › Groups (F29 in `docs/research/workplace-features.md`): find any group, spot the ones nobody runs any more and give them an admin, archive groups that are done, and make a group more private; later, delete groups, and set the organisation's name and logo.

**Why three parts.** Everything together is too big for one sound release and one security review. Part 1 is the console and the powers that already exist in the rules (archive) or fix a hole Enif left (groups whose only admin was deactivated). Part 2, deleting groups, changes what every feed, search, notification and event shows, so it gets its own review. Part 3, the organisation's name and logo, touches uploads and Aston's shell, not groups. Each part is useful on its own.

| Part | Branch | What |
|---|---|---|
| **1 of 3** | `feature/fomalhaut-admin-groups` | Admin › Groups: every group, with search and privacy, state and no-admin filters; member, admin and last-post counts; groups without an active admin flagged; appoint an admin, archive and unarchive, change privacy. Server and web |
| **2 of 3** | `feature/fomalhaut-group-delete` | Deleting a group (soft, restorable for 30 days) and restoring it. Server and web |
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
   - **The one action on it** is appointing an admin when it has none, without naming anyone (decision 4). Archiving it or changing its privacy answers `404`, as its page and members do: the reader can't see it. (Part 2 adds one more, on a *deleted* hidden row only: restoring it.)
   - **Deleted hidden rows** (part 2) show when the group was deleted, but not by whom (`deletedBy: null`), so hidden rows stay as bare as this list makes them. The audit log already shows owners and admins who deleted it.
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
- A deleted group is hidden from everyone everywhere: the group page, feeds, search, hashtags, notifications, saved posts and realtime. Part 2's plan settles how one predicate guarantees that, with a test per surface, in the way secret groups are tested today (see "Part 2 of 3" below).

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

---

# Part 2 of 3: deleting groups

> **For Claude:** `feature/fomalhaut-group-delete`, from `develop` at 0.0.40. Migration **0020**. Built test-first, server and contract first, then the web. Eltanin (0017: moderators remove posts, `410` for removed posts, `message.deleted`) and Enif part 2 are in flight; merge `develop` when they land.

**Goal:** owners and admins delete a group from Admin › Groups, after typing its name. Once it's deleted, nobody sees it anywhere in Beacon: its page, posts, comments, search results, hashtags, notifications, saved posts and events are gone for everyone. It can be restored from the same page, and comes back exactly as it was. Someone appointed as a group's admin from the console is now told ("Ana Lima made you an admin of Design"), which part 1 had to leave out.

## Decisions (part 2)

Made by the coordinator (2027-01-02), plus what building it needed.

1. **Soft delete, restorable.** Deleting sets `groups.deleted_at` and `deleted_by` and removes nothing: memberships, roles, posts, comments, saves, follows, pins, pending requests to join, announcements and notifications all stay, hidden. Governance safeguard 3 ("undo before delete", `docs/research/workplace-features.md` §4) keeps a deleted group restorable for 30 days, after which a retention job removes it. **That job comes with retention (post-MVP); until then deleted groups stay restorable for as long as nobody restores them.** The delete dialog says "You can restore it from Admin › Groups." and doesn't promise a deadline the server doesn't keep yet.
   - **Every deleted group can be restored by every owner and admin, hidden ones included** (the review, 2027-01-02). Otherwise a deleted secret group could be stranded: admin Bob, a member of "Board", deletes it and is then demoted or deactivated; nobody else sees Board, nobody can join it or be added to it (it answers `404`), so only SQL could bring it back, and the retention job would purge it. So an owner or admin restores a deleted hidden row without typing a name. It reveals nothing: the answer is the hidden row, the audit entry's name stays stripped for them, and a deleted group has no activity whose lock could be timed.

2. **Confirmation by typing the group's name, whatever the group holds,** in the dialog and on the server (`confirmName`). Matching is **trimmed, NFC and case-insensitive** (Unicode lower case on both sides). Trimming strips one explicit set, the same in `groups_admin.rs` and `packages/core`: Unicode White_Space plus U+FEFF (Rust's `trim` keeps U+FEFF and JavaScript's keeps U+0085, so neither is used as is; a test on each side lists the set): "design " confirms "Design". The point of typing is to make the reader look at which group they're deleting; case doesn't tell groups apart for a reader, and a name that only matches in the wrong case is still the right group. More than 200 characters never matches. The server checks the name **after** visibility and the company group (decision 3), so `confirmName` can never be used to guess a hidden group's name, and checks it again under the lock: a group renamed while the request waited answers `422`, since the reader confirmed a name it no longer has.

3. **What can't be deleted.**
   - A **hidden row** (a secret group the reader isn't in): `404`, as its page and the part 1 actions answer, and refused **before the lock** (part 1 decision 7). The reader couldn't type its name anyway. **Restoring** a *live* hidden row is refused the same way, before the lock, so restore can't probe a secret group's activity either. A *deleted* hidden row is restored (decision 1): the unlocked read shows it deleted, so it waits for the lock and is checked again under it (still deleted? the caller still an owner or admin?).
   - **The company group**, ever: `409 company_group` with its own reason ("The company group can't be deleted."). That code is already the company group's own (archiving it and changing its privacy answer it too) and every client already words it, so no new code is needed.

4. **Who: organisation owners and admins, through the console,** like the other console powers (`policy::can_oversee_groups`). The research's roles (`workplace-features.md` §4) give group admins "settings, membership, roles, pin, archive", not delete, and put "archive/delete" under the admin panel's groups oversight. So group admins can't delete their own group. **A later option** (Follow-ups), not built now.

5. **Hidden from everyone everywhere: one predicate.**
   - **In Rust,** `GroupFacts` gains `deleted`, and `policy::see_group` answers `NotFound` for a deleted group, to everyone, before privacy is looked at. Every rule that takes a group calls `see_group` first, directly or through `read_posts` and `read_engagement`. That includes posting, joining, members, requests, comments, reactions, polls, views, saving, announcements, `notify`, `show_notification` and `receive_group_events`. So every single-item path answers `404`, and no rule can forget deletion. A unit test asks every rule that takes a group.
   - **In SQL,** `sql_group_live!()` (`g.deleted_at is null`) is part of `sql_can_see_group!` and `sql_can_read_posts!`. Every list, count, search and feed already filters with those, so `sql_notify!` and `sql_notification_visible!` inherit it too. Four queries filtered on membership alone and now add `sql_group_live!`: the home feed, your groups, discover, and the console's no-admin count.
   - **The two readers that see deleted groups,** on purpose, use `sql_privacy_shows_group!` (privacy alone): the console, which lists them under "Deleted", and the audit log, which keeps their entries (decision 10). In Rust, the console's rules use `policy::hidden_by_privacy`.
   - **The group page answers `404`, not `410`.** (a) A deleted group answers as a group that doesn't exist (decision 8). (b) A `410` would tell anyone holding a secret group's ID that it existed. (c) `410` means gone for good, and a deleted group can come back. Eltanin's `410` fits removed posts: they're gone, and their readers saw them.
   - Every surface, and its test, is listed under Surfaces below.

6. **Realtime.** The dispatcher builds `GroupFacts` with `deleted`, so nobody receives a deleted group's events, and `notification.created` goes out only for notifications that show. **On delete, each member gets `membership.changed` with `role: null`; on restore, with their role again.** There is no new `group.deleted` event, because every client already handles `membership.changed`, including old phone builds that can't be made to update: the web drops the group's posts from the home feed and refetches groups and the home feed, and mobile reloads your groups. A new event would need every client taught to do the same. The event's description now says it also means deleted and restored. **Known limit:** for an open group, the web keeps posts already loaded in other lists (a hashtag, search, saved) until those lists refetch, as it does when someone leaves an open group. Opening one answers `404`.

7. **Restore brings everything back as it was:** memberships, roles, posts, saves, follows, pins, requests to join, announcements (one that ended meanwhile stays ended) and notifications, which show again. An archived group comes back archived. Both directions are audited in the same transaction: `group.deleted` and `group.restored`, with `{name}` in the details. Readers outside a hidden group keep none of the details (the name is what they can't see). Deleting a deleted group, or restoring a live one, changes nothing, answers `200` and writes no entry, as archiving does.

8. **Deleted groups and the other rules.**
   - They **don't count** for the no-admin alert (`withoutAdmin`).
   - Members **can't post, join, ask to join, be added** or change anything there: `404`, the same as a group that doesn't exist.
   - **Archived groups can be deleted**, and restoring keeps them archived.
   - **Announcements** only exist in the company group (Markab), which can't be deleted, so none is ever in a deleted group. Their rows carry `deleted` in their facts all the same, so the one predicate would hide them.
   - A poll there that closes by itself at its time **tells nobody**, because the notify rule refuses deleted groups.
   - A post's **link-preview** job still fetches (nobody sees it, and a restored post shows its preview).
   - Sample data's removal deletes sample groups outright, deleted or not, as before.
   - **Moderation (Eltanin)**, Martin's decision after Eltanin's review:
     - Organisation **owners and admins keep** a deleted group's post and comment cases, and decide them as before. The place reads `deleted_group` (a new `PlaceKind`, the smaller change than a flag on `secret_group`): named when they could see the group by its privacy, `group: null` for a secret group they aren't in, as `secret_group` is. Nobody can open the item (`live.postId` is `null`): it's a post that doesn't exist.
     - The group's **own admins and moderators lose** its cases while it's deleted, since they can't see it: `policy::moderate_case` takes `group_deleted`, `sql_moderates_group_case!` requires `mg.deleted_at is null`, and `moderation_scope` counts only live groups. The list and the overview's count leave the cases out, and the case and its decisions answer `404`. Someone who moderated only that group moderates nothing until it's restored (`403`, scope `none`). A restore gives the cases back, with whatever was decided meanwhile.
     - **A removal decided while the group is deleted stays** after a restore: the post answers `410 content_removed` again and stays out of the feed.
     - While the group is deleted, its posts answer `404` **before** the removed-post `410` (`read_posts` refuses first), so a removed post in a deleted group doesn't say it was removed. Reporting its posts and comments is `404` like every other endpoint there, and writes nothing.
     - The purge must keep moderation records (Follow-ups).

9. **Lock discipline, as part 1.**
   - Each change first reads the group without a lock (`peek`), ignoring deletion. Before waiting for anything it refuses: anyone who may not use the console (`403`); no such group, a non-UUID or a hidden row (`404`); the company group (`409`); a name that doesn't match (`422`).
   - Then it takes the group's row lock, reads the caller's role again with `users::current_role_held` (their row held `for share`), reloads the group and checks everything again, the name included.
   - Rate limited with part 1's `Limit::ManageGroups` (60 a minute, shared), checked only when something changes.

10. **The audit log keeps deleted groups' entries and names.** Only owners and admins read the log. For a deleted group they could see by its privacy, it **keeps the name** as the label and says the group is deleted (`targetDeleted: true`). The web shows "Design (deleted group)" without a link, since its page is gone. A deleted secret group the reader isn't in stays unlabelled, as before ("A group").

11. **Telling an appointed admin** (moved here from part 1).
    - **Storage.** A new notification kind, `group_admin_appointed`. `notifications.post_id` becomes nullable and `group_id` is added. Two checks: exactly one of the two is set, and `group_id` is set exactly for the group kind.
    - **Writing.** It's written in the appointment's transaction, unless the appointee appointed themselves. Its actor is the owner or admin who appointed: "**Ana Lima** made you an admin of **Design**", which opens the group.
    - **Showing.** It shows while the recipient can see the group (`policy::show_group_notification`, `see_group`). The appointee is a member, so a secret group shows to them, and to nobody else. It disappears if they leave a secret group, and while the group is deleted.
    - **Queries.** Every notification query now left-joins the post and finds the group through it or `group_id`, and the excerpt is `null` for the group kind.
    - **Clients.** The web renders it. Mobile renders it too: the words come from `packages/core` (`NOTIFICATION_ACTIONS`), and the row opens the group's screen. Old phone builds drop notifications without a `postId`, so until they update, their badge can count one more than their list shows.
    - **Not in scope:** being made admin by a fellow group admin (`PATCH /groups/{id}/members/{userId}`) doesn't notify yet (Follow-ups).

12. **The console.**
    - The `state` filter gains `deleted`. Leaving it out lists active and archived groups, never deleted ones; `deleted` lists only deleted ones (archived or not), in the same order as the rest (by name, hidden rows last).
    - Each row gains `deletedAt` and `deletedBy` (`null` on hidden rows). `viewer` gains `canDelete` and `canRestore` (every deleted row, hidden ones included).
    - A deleted row offers only Restore. Appointing, privacy and archiving answer `404` there, as everywhere for a deleted group.

## Surfaces

Every read path that joins `groups`, `posts` or `group_members` was checked. I grepped every query in `crates/server/src` for `from groups`, `join groups`, `from posts`, `join posts` and `group_members`. Each is listed here with what hides a deleted group and the test that proves it. Tests are in `crates/server/tests/group_delete.rs` unless named otherwise.

| Surface | Endpoint(s) | Hidden by | Test |
|---|---|---|---|
| The group, its settings, members, requests, join, leave, archive | `GET`/`PATCH /groups/{id}`, `/members…`, `/join-requests…`, `/join`, `/join-request`, `/archive`, `/unarchive` | `see_group` (`visible`, `lock_visible`) | `every_endpoint_answers_404_for_a_deleted_group` |
| Its feed, and posting there (with an idempotency replay) | `GET`/`POST /groups/{id}/posts` | `see_group`, `readable_by` | same, and `a_post_replayed_after_deletion_is_not_found` |
| A post, editing, deleting, pinning | `GET`/`PATCH`/`DELETE /posts/{id}`, `/pin` | `PostRow.facts()` | `every_endpoint_answers_404_for_a_deleted_group` |
| Comments, replies, reactions, polls, views, seen-by | `/posts/{id}/comments`, `/comments/{id}…`, `/reactions`, `/poll…`, `/views`, `/seen-by` | `engagement` targets' facts | same |
| Saving, following, muting a post; the feed's seen marker | `/posts/{id}/save`, `/follow`, `/mute`; `POST /feed/seen` | `track_post`, `readable_by` | same |
| Attachments | `GET /media/{id}` | `posts::load` + `readable_by` | `a_deleted_groups_attachments_are_not_served` |
| Announcements: one, acknowledging, the report, unpublishing, ending | `/announcements/{id}…` | `AnnouncementRow.facts()`; only in the company group, which can't be deleted | `policy.rs::every_group_rule_refuses_a_deleted_group` |
| Home feed | `GET /feed` | `sql_group_live!` | `lists_and_feeds_leave_a_deleted_group_out` |
| Your groups, discover | `GET /groups?scope=mine`, `discover` | `sql_group_live!` | same |
| Hashtag feed, hashtag counts | `GET /hashtags/{tag}/posts`, `GET /hashtags` | `sql_can_read_posts!` | same |
| Saved posts | `GET /me/saved` | `sql_can_read_posts!` | same |
| Announcements list and pending | `GET /announcements`, `/announcements/pending` | `sql_can_read_posts!` (company group only, as above) | `policy.rs::the_sql_for_reading_posts_agrees_with_the_rule` |
| Search: posts, comments, hashtags, groups; typeahead | `GET /search`, `/search/typeahead` | `sql_can_read_posts!`, `sql_can_see_group!` | `search_never_finds_a_deleted_group` |
| Notifications and unread counts (mentions included) | `GET /me/notifications`, `/me/unread-counts` | `sql_notification_visible!` | `notifications_about_a_deleted_group_stop_showing` |
| Notifications written while deleted (a poll closing by itself) | the `poll.notify_closed` job | `sql_notify!` | `a_poll_closing_in_a_deleted_group_tells_nobody` |
| Reporting its posts and comments | `POST /posts/{id}/report`, `/comments/{id}/report` | `InGroup.facts()` (`group_deleted`), checked again under the locks | `every_endpoint_answers_404_for_a_deleted_group` |
| The moderation queue: list, overview, a case, deciding | `GET /moderation/cases…`, `/moderation/overview`, `POST …/dismiss`, `…/remove` | `moderate_case(…, group_deleted)`, `sql_moderates_group_case!` (`mg.deleted_at`), `moderates_a_group`; place `deleted_group` | `owners_and_admins_keep_a_deleted_groups_cases_and_its_moderators_lose_them`, `a_deleted_secret_groups_cases_keep_its_name_from_outsiders`, `a_removal_decided_while_the_group_is_deleted_stays_after_a_restore`; `policy.rs::a_deleted_groups_cases_stay_with_org_admins_and_leave_its_moderators` and the SQL parity test |
| Realtime: its events, replayed or live; `notification.created` | the socket | `receive_group_events`, `notifications::showing` | `realtime_events.rs::a_deleted_groups_events_reach_nobody`, `::a_poll_closing_in_a_deleted_group_is_heard_by_nobody` |
| Realtime: members told of delete and restore | the socket | `membership.changed` | `realtime_events.rs::members_hear_a_group_deleted_and_restored` |
| Restore brings it all back | every surface above | — | `restoring_brings_everything_back` |
| The console: list, filters, no-admin count, actions on a deleted row | `/admin/groups…` | `sql_privacy_shows_group!`, `state` | `groups_admin.rs::org_admins_delete_a_group_once_they_type_its_name`, `::restoring_brings_a_group_back_archived_if_it_was`, `::hidden_rows_and_the_company_group_are_never_deleted`, `::a_deleted_group_is_only_restored_and_counts_for_no_alert`, `::a_group_renamed_while_its_deletion_waits_is_kept`, `::an_admin_demoted_while_waiting_changes_no_group` |
| The audit log's labels | `GET /admin/audit` | `sql_privacy_shows_group!` + `targetDeleted` | `audit_log.rs::a_deleted_groups_entries_keep_its_name_and_say_it_is_deleted` |
| The SQL predicates themselves, deleted groups included | every list above | `sql_can_see_group!`, `sql_can_read_posts!`, `sql_notify!`, `sql_notification_visible!`, `sql_privacy_shows_group!` | `policy.rs::the_sql_for_*_agrees_with_the_rule` (each stores every kind of group, deleted or not) |
| Link previews of its posts | shown only inside its posts | the post surfaces | (covered by the post tests) |
| Mentions | shown only in its posts and in notifications | the post and notification surfaces | (covered) |

**Nothing else reads groups or posts:** chat has no link to groups, people and the org chart don't list groups, and people admin only touches the company group's roles, which can't be deleted.

---

## Contracts (part 2)

### Permissions (`policy.rs`)

| Rule | Owner | Admin | Member |
|---|---|---|---|
| `see_group` (changed): a deleted group is `NotFound` to everyone, before privacy | | | |
| `hidden_by_privacy(group, actor)` (new): a secret group they aren't in, deleted or not; the console's and the audit log's notion of hidden | | | |
| `delete_group(group, actor)`: a group they'd see by its privacy (deleting a deleted group changes nothing) | ✓ | ✓ | `403` |
| … a hidden row | `404` | `404` | |
| … the company group | `409 company_group` | | |
| `restore_group(group, actor)`: any deleted group, hidden rows included (restoring a live group changes nothing) | ✓ | ✓ | `403` |
| … a live hidden row | `404`, before the lock | `404`, before the lock | |
| `show_group_notification(group, recipient)` (new): `see_group` | | | |
| `appoint_group_admin`, `oversee_privacy`, `archive`, `unarchive` on a deleted group | `404` | `404` | |

### Data model (migration `0020_group_delete.sql`)

```sql
alter table groups
    add column deleted_at timestamptz,
    add column deleted_by uuid references users (id) on delete set null,
    add constraint groups_deleted_by_check check (deleted_by is null or deleted_at is not null);

alter table notifications alter column post_id drop not null;
alter table notifications add column group_id uuid references groups (id) on delete cascade;
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed',
    'followed_post_comment', 'group_admin_appointed'));
alter table notifications add constraint notifications_subject_check
    check ((post_id is null) <> (group_id is null));
alter table notifications add constraint notifications_group_kind_check
    check ((group_id is not null) = (kind = 'group_admin_appointed'));
create index notifications_group_idx on notifications (group_id) where group_id is not null;
```

No index on `deleted_at`: there are thousands of groups, not millions, and every query that filters on it already reaches groups by primary key or reads them all (the console).

### API (`/api/v1`, tag `admin` unless noted)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `POST /admin/groups/{id}/delete` | owners, admins | `DeleteGroupRequest {confirmName}` | `200 AdminGroup` (the row, now deleted) |
| `POST /admin/groups/{id}/restore` | owners, admins | — | `200 AdminGroup` (the row, restored) |
| `GET /admin/groups` (changed) | owners, admins | `state` also takes `deleted`; without it, deleted groups are left out | `200 AdminGroupsPage` |
| `GET /admin/audit` (changed) | owners, admins | — | entries gain `targetDeleted` |
| `GET /me/notifications` (changed, tag `notifications`) | everyone | — | `postId` may be `null`; kind `group_admin_appointed` |
| `membership.changed` (realtime, changed) | members | — | also sent with `role: null` when the group is deleted, and with the role when it's restored |

**Answers** for delete and restore: `403 forbidden` for anyone who isn't an owner or admin, first; `404 not_found` for no such group, an ID that isn't a UUID, or a hidden row; `409 company_group`; `422 validation_failed` on `confirmName` ("Type the group’s name exactly as it’s shown."); `429 rate_limited`. A `POST` to `/delete` with an unknown field, or without `confirmName`, is `422`.

### Types (`packages/core`, checked by the contract tests)

```ts
// groups.ts
export type GroupState = 'active' | 'archived' | 'deleted';
export interface AdminGroup {
  // … as part 1, plus:
  /** When it was deleted; `null` unless it's deleted. */
  deletedAt: string | null;
  /** Who deleted it; `null` unless it's deleted (or their account is gone). */
  deletedBy: UserSummary | null;
}
export interface AdminGroupViewer {
  // … as part 1, plus:
  canDelete: boolean;
  canRestore: boolean;
}
export interface DeleteGroupRequest {
  /** The group's name: compared trimmed, in NFC, ignoring case. */
  confirmName: string;
}

// notifications.ts
export type NotificationKind = /* … */ | 'group_admin_appointed';
export interface Notification { /* … */ postId: string | null }
export type NotificationDestination =
  | {kind: 'post'; postId: string; commentId: string | null; replyId: string | null}
  | {kind: 'group'; groupId: string};

// auditLog.ts
AUDIT_ACTIONS gains 'group.deleted', 'group.restored'; AuditEntry gains targetDeleted: boolean.

// moderation.ts (Eltanin)
export type PlaceKind = 'group' | 'secret_group' | 'deleted_group' | 'conversation';
// ModerationPlace.group: also set for 'deleted_group' when the reader could see the group.
```

### Audit

| Action | Target | Details | Kept for readers outside a hidden group |
|---|---|---|---|
| `group.deleted` (new) | the group | `{name}` | nothing |
| `group.restored` (new) | the group | `{name}` | nothing |

The web labels them "Deleted a group" and "Restored a group".

### Web

- **Admin › Groups** (`routes/admin-groups.tsx`, `groups-admin/GroupActions.tsx`, `lib/groupsAdmin.ts`):
  - **State filter:** the `Picker` "State" gains **Deleted** (Any state, Active, Archived, Deleted). "Any state" keeps meaning active and archived; its description doesn't change.
  - **A deleted row:**
    - its name isn't a link (its page is gone);
    - the State cell is a negative `StatusLight` "Deleted", with when and by whom under it in Geist Mono 12px ("2 Jan 2027, 10:15", then "by Ana Lima");
    - with the Deleted state and no other filter, an empty list says "No deleted groups" / "Groups you delete appear here, and can be restored.";
    - its only action is **Restore…**, on hidden rows too ("Restore the secret group created 3 Jan 2027, 09:00?" / "It comes back as it was, for its members. You're not in it, so you still won't see its name or posts.", then "The secret group was restored").
  - **Delete…**, last in a live row's menu when `viewer.canDelete` (never on hidden rows or the company group), opens an `AlertDialog variant="destructive"`:
    - **Title and body:** "Delete Design?" / "Nobody will see it, its posts or its members any more, anywhere in Beacon. You can restore it from Admin › Groups."
    - **Confirmation:** a `TextField` "Type the group’s name to confirm" with the name in its description, focused when the dialog opens so keyboard users type straight away. The primary action "Delete" stays disabled (`isPrimaryActionDisabled`) until the typed name matches the way the server compares it (trimmed of the same set on both sides, Unicode White_Space and U+FEFF; NFC; ignoring case).
    - **Outcome:** a toast, "Design deleted". A failure toasts the reason, with "Try again" only when Beacon couldn't be reached (`tryAgain`).
  - **Restore…** opens an `AlertDialog variant="confirmation"`, "Restore Design?" / "Its members, posts and settings come back as they were." (plus "It stays archived." for an archived group), then "Restore". The outcome toast is "Design restored".
  - **After either:** the list and the group pages refresh, and focus moves to the table when the row leaves the view.
- **Audit log** (`routes/admin-audit.tsx`, `lib/auditLog.ts`): labels for the two actions. A deleted group's target reads "Design (deleted group)", without a link.
- **Notifications** (`notifications/notificationItem.ts`): the new kind reads "**Ana Lima** made you an admin of **Design**" and links to the group. No change to Aston's `NotificationList`.
- **Mobile** (`apps/mobile/src/lib/notifications*.ts`): a notification with `postId: null` is parsed, worded from core, hinted "Opens the group", and routes to `/groups/[id]`. No change to `packages/ui-native`.

### Spectrum

- **S2 components used:** `AlertDialog` (`destructive`, `confirmation`), `TextField`, `StatusLight` (`negative` for Deleted), `Picker`/`PickerItem`, `ActionMenu`/`MenuItem`, `Text`, toasts through `lib/toast`; everything else as part 1.
- **Considered, not used:**
  - A `Dialog` with a `Form` for the delete confirmation: the playbook (§ Dialogs) puts destructive confirmations in `AlertDialog`, which has `isPrimaryActionDisabled` for exactly this.
  - An undo toast instead of the restore dialog: restoring shows a whole group again to its members, and the playbook confirms hard-to-undo actions. Undoing a restore means deleting again, with the name typed.
  - A "Deleted" `Badge` in the Name cell: the State column already says it, as it says Archived.
- **Custom pieces:** none.
- **Copy:** sentence case; the titles are questions naming the group; the buttons repeat the verb.

### Accessibility

- The name field is labelled, and its description names the group to type. The disabled Delete button is announced as unavailable until the name matches.
- `AlertDialog` moves focus into the dialog and returns it afterwards. Toasts announce outcomes.
- The Deleted state is text, not only colour; when and by whom is text in the cell.

---

## Tasks (part 2, TDD)

1. **Plan** (this section), committed first.
2. **Policy** (unit tests first): `GroupFacts.deleted`; `see_group` refuses deleted groups; a test asks every rule that takes a group and expects `NotFound` or `false`; `hidden_by_privacy`, `delete_group`, `restore_group`, `show_group_notification`; the console's rules on deleted groups.
3. **Migration 0020** and the SQL predicates (`sql_group_live!`, `sql_privacy_shows_group!`, the changed `sql_can_see_group!` and `sql_can_read_posts!`), with `GroupRow`, `PostRow`, `AnnouncementRow`, `engagement`'s targets and realtime's facts reading `deleted_at`.
4. **Delete and restore** (`tests/groups_admin.rs`):
   - `confirmName`: exact, spaces, case, NFC, a wrong name, too long, missing, unknown fields.
   - Refusals: hidden `404` before the lock, company `409`, members `403`.
   - The result: archived kept; repeating writes nothing; both audited with `{name}`; rate limited.
   - The caller's role under the lock, and a rename while waiting.
   - The console: the `state=deleted` filter, the default leaving deleted groups out, `withoutAdmin` ignoring them, `viewer`, and actions on a deleted row `404`.
5. **Every surface** (`tests/group_delete.rs`, `realtime_events.rs`, `audit_log.rs`), as the Surfaces table lists, then `restoring_brings_everything_back`.
6. **The appointee's notification** (`tests/notifications.rs`, `groups_admin.rs`):
   - when it's written: on appointment, not for a self-appointment;
   - what it shows: the kind, group and actor, `postId` and excerpt `null`;
   - when it shows: counted as unread, hidden while the group is deleted or once the recipient can't see it, `notification.created` sent;
   - the existing kinds unchanged.
7. **Contract:** OpenAPI drift, `packages/api`, core types and contract checks, `AUDIT_ACTIONS`, `NOTIFICATION_KINDS` and `NOTIFICATION_ACTIONS`, `notificationDestination`.
8. **Web:** `lib/groupsAdmin.ts` (the state, `groupActions`, the name match); the page (the Deleted filter, deleted rows, the delete dialog with the typed name, restore, toasts, focus); audit labels and deleted targets; the notification's words and link.
9. **Mobile:** parsing, words, hint and route for a group notification.
10. **Changelog**, merge `develop`, the full gate, then the board.

---

## Follow-ups

- **A group moderator's decision racing a group delete** (the second security review of part 2, 2027-01-02, judged acceptable): a post removal and a dismissal don't hold the group row, so a delete committing between the decision's last check (`queue::load_case`) and its commit lets it through, as it would have a moment earlier. To close it: take `select 1 from groups where id = $1 for share` before locking the post in `moderation/actions.rs` `lock_item` (the comment branch already does), and before `open_case` for dismissals (group, then post, then case). Also untested but safe by the locks: deleted at a restore's pre-check, restored by someone else before its lock, answering `404` under it.

- **Bulk actions** (archive or appoint for several groups): as Enif, S2 `ActionBar` needs a table with a height.
- **Removing or demoting a group's admins** from the console: their fellow admins can today; oversight may need it for a group run badly (with a notification to them).
- ~~Telling the new admin~~: done in part 2 (decision 11).
- **Telling someone made admin by a fellow group admin** (`PATCH /groups/{id}/members/{userId}`), with part 2's `group_admin_appointed` kind.
- **Group admins deleting their own group**: the research's roles don't give them delete (part 2, decision 4); a later option, through the same rule and confirmation.
- **The retention job** that removes groups deleted more than 30 days ago, with retention (post-MVP). Until then deleted groups stay restorable. **It must keep moderation records** (the Eltanin review, 2027-01-02): `moderation_cases.group_id`, `post_id` and `comment_id` are `on delete cascade` (migration 0017), so hard-deleting a group would erase its reports and their snapshots with it. The retention migration changes those keys to `on delete set null` (cases then keep their snapshot and say the place is gone), or the job archives the cases first; 0017 stays as it is until then.
- **Telling a group's admins** when someone outside it changes its privacy (optional, the security review), with the same notification work.
- **Deactivating someone who is a group's last admin** could warn in Admin › People ("Design will have no admin") and link here. **It must leave out hidden groups** (secret groups the reader isn't in): naming them would reveal them, and counting them per person would say who's in them.
- **The member picker** asks for 50 members and leaves out admins in the browser; a `role` filter on `GET /groups/{id}/members` would let the server leave them out.
- **Insights**: posts and active members per group over time (F29's "analytics"), for owners and admins.

---

# Part 3 of 3: the organisation's name and logo

> **For Claude:** `feature/fomalhaut-org-settings`, from `origin/develop` at 0.0.43. TDD: server integration tests against the shared dev Postgres, `beacon-media` unit tests, Vitest on web. Migration **0022** (0021 is Gacrux). The header and the sign-in wordmark are Aston's shell: a request on the board, no edits there.

**Goal:** owners and admins name the organisation and give it a logo, from a new **Admin › Organisation** tab. The name is the one setup asked for; the logo is a square mark for the header, the sign-in screens and the tab title, served to anyone (the sign-in screen shows it before anyone signs in) but only while it's the logo.

## Decisions (part 3)

1. **Who: owners and admins,** as the research's permission matrix has it (`workplace-features.md`, "Org settings, features, branding": owner ✓, admin ✓; comms admins get branding later, with granular roles). `policy::can_manage_organisation`. Members get `403`. Every change takes the `instance` row's lock, then reads the caller's role again (`users::current_role_held`), as the console's other changes do, so someone demoted while their change waited changes nothing.

2. **The name** is `instance.name`, public in `GET /setup` as `orgName` (the sign-in screen's welcome, the composer's "Everyone at … can see this post", invite previews).
   - `PATCH /admin/organisation {name}`, validated exactly as setup validates `orgName` (`validate::required_line` with `MAX_LINE`: trimmed, required, one line, no control characters or invisible formatting, at most 100 characters).
   - The same name again changes nothing, writes no entry and isn't rate-limited.
   - Audited `instance.updated` with `{fields: ["name"], from, to}`.
   - People see it on their next load: no realtime event for it (Follow-ups).

3. **The logo, uploaded through the uploads API.**
   - Two steps: `POST /uploads` (unchanged), then `PUT /admin/organisation/logo {uploadId}`. The upload must be the caller's own, unattached, and an image. So the formats and limits are exactly those of every other image (JPEG, PNG, GIF, WebP; `BEACON_UPLOAD_MAX_MB`, 64 megapixels, 16,384 px a side, 15 seconds, the processing queue), with one tighter rule: **its longest side must be at least 96 px**, since a smaller logo would only be blurred up.
   - **SVG isn't accepted.** Uploads already treat SVG (like anything that isn't JPEG, PNG, GIF or WebP) as a file, served only as a download; the worker decodes no SVG, and SVG can carry script. So an SVG's upload is refused here with `422`.
   - **Never decoded in the server.** The logo is remade from the upload's `large` variant (at most 1,600 px, and always a still: an animated GIF's is its first frame) by the media worker, in a new job, `logo` (`beacon_media::process_logo`). It runs in a process of its own, under the limits, memory budget and slots of every image (Gienah). Its answer is read as hostile and checked: exactly two variants, each exactly square at its size.
   - **Two square variants:** `large`, 192 × 192, and `thumb`, 96 × 96 (the header's 32 px mark at up to 3×, and twice that for larger places such as the sign-in screen). The image is scaled so its longest side fills the square (down, or up at most 2×), centred, and the rest of the square is **transparent**. So a wide logo is padded, never squeezed or cropped. Transparent rather than the theme's background: a stored image can't follow each reader's theme, and transparency sits on whatever background the header has, light or dark (the admin page previews both). Both are **lossless WebP**: logos are flat colours and sharp edges, which lossy JPEG smears, and WebP carries the transparency. The RGB colour profile is kept; all other metadata goes, as for every image.
   - **Stored as media of its own,** owned by whoever set it and attached from the moment it becomes the logo: the clean-up never takes it, no post can attach it, and `GET /media/{id}/…` doesn't serve it to anyone (it's attached to no post). The upload it came from is deleted once the logo is set, unless a post took it meanwhile.
   - **Replacing** detaches the old logo, which stops being served at once; the clean-up removes its files 30 days later, as for an edited post's attachments. **Removing** (`DELETE /admin/organisation/logo`) does the same and leaves no logo: clients show the Beacon wordmark. Removing when there's none changes nothing and writes no entry.
   - Audited `instance.updated` with `{fields: ["logo"], from, to}`, the logo's media IDs (`null` for none).
   - Name and logo changes share one limit: `Limit::ManageOrganisation`, 20 a minute per person, checked only when something changes (for a logo, before the worker runs).

4. **Served without a session, only while it's the logo.**
   - `GET /organisation/logo/{id}/{size}`, `size` `96` or `192`, needs no session: the sign-in screen shows the logo. It answers only while `{id}` is the current logo. An old logo, any other media's ID, an unknown size or a malformed ID are `404`, so this never makes media public by ID.
   - Headers: `Cache-Control: no-cache` with an ETag, so browsers keep it but check each time (a cheap `304`), and a replaced or removed logo disappears at once rather than living on in a cache; `X-Content-Type-Options: nosniff`, the media endpoint's sandboxing CSP, `Cross-Origin-Resource-Policy: same-origin`.
   - `GET /setup` gains **`orgLogo`**: `{id, small, large}` (the paths of the 96 and 192 squares), or `null` before setup and when there's no logo.

5. **The header belongs to Aston's shell.** A request on the board asks Aston to show the logo and the name from `GET /setup` in the header, on the sign-in, setup and invite screens (`AuthLayout`'s wordmark) and in the page title, falling back to the Beacon wordmark. It gives the exact shape and two `packages/core` helpers, `orgBrand` and `documentTitle` (Contracts). The admin page itself is mine; `routes/sign-in.tsx` is mine but its wordmark is `AuthLayout`'s. Aston built the shell side on `feature/fomalhaut-org-brand-shell`, merged into this branch so both ship in one release (Contracts: the shell).

6. **Mobile** doesn't read `orgName` anywhere yet (no header name, no sign-in welcome), so the logo there is a follow-up rather than a cheap addition.

7. **No new error code.** `403 forbidden`, `422 validation_failed` (on `name` or `uploadId`), `429 rate_limited`, `503 busy` (the processing queue), `404 not_found` for the public logo. Nothing for mobile's `KNOWN_CODES`.

## Contracts (part 3)

### Permissions (`policy.rs`)

| Rule | Owner | Admin | Member |
|---|---|---|---|
| `can_manage_organisation`: rename, set and remove the logo | ✓ | ✓ | `403` |
| The logo's bytes (`GET /organisation/logo/…`) | everyone, signed in or not, while it's the logo | | |

### Data model (migration `0022_organisation_logo.sql`)

```sql
alter table instance add column logo_media_id uuid references media (id);
```

The logo's media row: `kind` `image`, `owner_id` whoever set it, `attached_at` set when it became the logo, `variant_types` `{"large": "image/webp", "thumb": "image/webp"}`, `width`/`height` 192, files at `{storage_key}/large` and `/thumb`. Replacing or removing it sets `detached_at`; the clean-up deletes the row and files 30 days later (nothing references it by then).

### Worker (`beacon_media::worker`)

| Contract | Shape |
|---|---|
| Command line | `beacon-media-worker logo --format <jpeg\|png\|webp> --deadline-ms <n> --input-bytes <n> --memory-bytes <n> --cpu-seconds <n>`, like `image`. GIFs are refused (the server sends a still) |
| Answer | Tag 2 (processed), with two variants: `large` then `thumb`, lossless WebP, exactly 192 × 192 and 96 × 96 (`LOGO_VARIANTS`). The server checks both are square at their size, both WebP (`format`), and the answer not animated; a protocol test for each refusal |
| Memory | `logo_memory_estimate`: the decode's estimate, an RGBA copy of the image and the two squares |
| Answer cap | `answer_limit(192, 192, 1, input, &LOGO_VARIANTS)` |

### API (`/api/v1`, JSON, camelCase)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `GET /setup` (tag `setup`, changed) | everyone | — | `200 SetupStatus`, plus `orgLogo` |
| `PATCH /admin/organisation` (tag `admin`) | owners, admins | `UpdateOrganisationRequest {name}` | `200 Organisation` |
| `PUT /admin/organisation/logo` (tag `admin`) | owners, admins | `SetOrganisationLogoRequest {uploadId}` | `200 Organisation` |
| `DELETE /admin/organisation/logo` (tag `admin`) | owners, admins | — | `200 Organisation` |
| `GET /organisation/logo/{id}/{size}` (tag `setup`) | everyone, no session | — | `200` the WebP, `304`, or `404` |

**Answers.** `401` signed out; `403 forbidden` for members, first; `422 validation_failed`: `name` (as setup), `uploadId` ("Choose a PNG, JPEG, GIF or WebP image." for files, SVGs among them; "Upload the logo again." for an upload that isn't the caller's unattached one, or is gone; "This image is too small for a logo. Use one at least 96 pixels wide or tall."; the worker's refusals, as for uploads); `429 rate_limited`; `503 busy` when the processing queue has no room for 2 minutes. Unknown fields are `422`.

### Types (`packages/core`, checked by the contract tests)

```ts
// accounts.ts
export interface SetupStatus {
  needsSetup: boolean;
  orgName: string | null;
  /** The organisation's logo, or null: show Beacon's wordmark instead. */
  orgLogo: OrgLogo | null;
}

// organisation.ts (new)
/** The organisation's logo: transparent squares, served without a session while it's the logo. */
export interface OrgLogo {
  id: string;
  /** 96 × 96: the header's 32 px mark, up to 3×. */
  small: string;
  /** 192 × 192: larger places, such as the sign-in screen. */
  large: string;
}
export interface Organisation { name: string; logo: OrgLogo | null }
export interface UpdateOrganisationRequest { name: string }
export interface SetOrganisationLogoRequest { uploadId: string }
/** What the header and the sign-in screens show: the name (or "Beacon") and the logo, if any. */
export function orgBrand(status: SetupStatus | undefined): {name: string; logo: OrgLogo | null};
/** A page's document title: "Home · Example Ltd", or "Home · Beacon" without a name. */
export function documentTitle(page: string, orgName: string | null | undefined): string;
/** Whether an image can be a logo by its size: its longest side at least 96 px. */
export function isLogoLargeEnough(width: number | null, height: number | null): boolean;

// auditLog.ts
AUDIT_ACTIONS gains 'instance.updated'.
```

### Audit

| Action | Target | Details |
|---|---|---|
| `instance.updated` (new) | the organisation (`instance`, no ID) | `{fields: ["name"], from, to}` or `{fields: ["logo"], from, to}` (media IDs or `null`) |

The web labels it "Updated the organisation", under the audit log's "The organisation" kind (which gains `instance.`).

### Web: Admin › Organisation (`routes/admin-organisation.tsx`, components in `organisation-admin/`, API in `lib/organisationAdmin.ts`)

- **Tab:** "Organisation" in `AdminLayout`'s tabs (`ADMIN_PAGES`), after Announcements, for owners and admins; address `/admin/organisation` (one route in `router.tsx`).
- **Heading** "Organisation", described as "How your organisation appears in Beacon: its name and logo, in the header and on the sign-in screen."
- **Name:** an S2 `Form` with a `TextField` "Organisation name" (required, `maxLength` 100 as the server checks, described "Shown on the sign-in screen, in the header and in each page’s title."), and **Save** (`accent`, `isPending`). Server errors land on the field through `validationErrors`, and focus moves to it; success is a toast, "Organisation name saved". The `GET /setup` data is updated in place, so the composer and everything else show the new name at once.
- **Logo:** a `DropZone` (`isFilled` with a logo, `replaceMessage` "Drop an image to replace the logo") holding an `IllustratedMessage` ("Drag and drop your logo" / "Or choose one: PNG, JPEG, GIF or WebP, at least 96 pixels on its longest side. A square or wide logo on a transparent background works best.") and a `FileTrigger` **Choose image** button (accepting only those types). A file is uploaded (`uploadFile`, with its progress in a `ProgressBar`), checked for size from the upload's answer, then set as the logo. Errors show in a negative `InlineAlert` above the drop zone, with the server's words.
- **Preview:** the current logo at both sizes (96 and 192 px squares, at their own sizes), once on a light background and once on a dark one (two S2 `Provider`s with `colorScheme`), labelled "Light theme" and "Dark theme", with the sizes in Geist Mono. Without a logo, the preview shows the Beacon wordmark with "No logo yet: Beacon’s wordmark shows instead."
- **Remove logo…** (`secondary`), only with a logo: an `AlertDialog` (`destructive`), "Remove the logo?" / "Beacon’s wordmark shows in its place, in the header and on the sign-in screen. You can add a logo again at any time." → **Remove logo**; toast "Logo removed". Setting one: toast "Logo updated".

### Web: the shell (Aston's, `feature/fomalhaut-org-brand-shell`)

- **`app/OrgBrand.tsx`** (custom): the logo beside the name, or Beacon's wordmark without a logo; 32 px in the header (`AppShell`), 64 px in `AuthLayout`. S2 has no brand component and its `Image` doesn't fit (no `srcSet` beside `src`, a grey backdrop behind transparent logos, no way to drop a failed image; see the file). A plain `<img alt="">` with `srcSet` small 1× / large 2×, the box reserved, a failed logo dropped and the name kept; a long name cut short in the header (full name in `title`), wrapped on the sign-in screens.
- **`app/DocumentTitle.tsx`:** every page title through `documentTitle(page, orgName)` ("Home · Example Ltd"), from `PageLayout`, `AuthLayout` and the routes that write their own titles. Both read `setupStatusQuery`, which the admin page updates, so a change shows at once.

### Spectrum

- **S2 components used:** `Form`, `TextField`, `Button`, `ButtonGroup`, `DropZone`, `FileTrigger`, `IllustratedMessage`, `Heading`, `Content`, `ProgressBar`, `InlineAlert`, `AlertDialog`, `DialogTrigger`, `Provider` (the light and dark previews), `Toast` (through `lib/toast`).
- **Considered, not used:** an avatar-style crop (the server pads rather than crops, so there's nothing to crop); a `Switch` between light and dark previews (both at once answer the question faster); `ActionButton` with a tooltip for "Remove logo" (it's a text action that needs its words).
- **Custom pieces:** the preview's image tiles, plain `img` elements sized by the style macro with the logo's real pixel sizes; no custom controls.
- Copy in sentence case; confirmations ask a question and the button repeats the verb.

### Accessibility

- The form is a native form with a labelled, described field; errors focus the field; Save announces through the toast.
- The drop zone has a label ("Drop an image to use as the logo") and the keyboard path is its **Choose image** button (`FileTrigger`); upload progress is a labelled `ProgressBar`; failures are an `InlineAlert` that takes focus.
- Preview images have alternative text ("Logo, 96 pixels" and "Logo, 192 pixels", with the theme in the group's label); the wordmark fallback is text.
- The `AlertDialog` takes focus and returns it to **Remove logo…**, or to **Choose image** once the button is gone.

## Tasks (part 3, TDD)

1. **Plan** (this section), committed first; the board's request to Aston once the contract is settled.
2. **`beacon-media`** (unit tests first): `process_logo`: square `large` 192 and `thumb` 96, lossless WebP; a wide and a tall image padded with transparent pixels, the image's long side filling the square; a small one scaled up; an image already square fills it; GIFs refused; the deadline honoured; `logo_memory_estimate`. The worker: the `logo` command line round-trips and is read strictly; `run` does the job; `LOGO_VARIANTS` decode, and anything else is refused.
3. **Server, worker and processing:** `Worker::logo`, `processing::clean_logo` under the budget and slots; a fake worker that crashes or answers a non-square variant is refused.
4. **Migration 0022**, `policy::can_manage_organisation` (unit test), `Action::InstanceUpdated`, `Limit::ManageOrganisation`.
5. **The name** (`tests/organisation.rs`): owners and admins rename; members `403`, signed out `401`; validation as setup; the same name writes nothing; the audit entry; `GET /setup`; the rate limit; a caller demoted while waiting for the lock changes nothing.
6. **The logo** (`tests/organisation.rs`): set from a PNG, JPEG and animated GIF upload; the variants square at 96 and 192; a wide image padded with transparency; through the worker (a recording worker shows the `logo` job; a crashing one refuses it, with nothing changed); SVG, a file, someone else's upload, an attachment and a too-small image refused; oversized uploads refused by uploads; served without a session only while it's the logo (replacing and removing stop the old one; other media IDs and `/media/{id}` never serve it); `304`; the audit entries; the upload deleted; the clean-up keeps the current logo and removes a replaced one after 30 days.
7. **Contract:** OpenAPI drift, `packages/api`, core types, helpers and contract checks, `AUDIT_ACTIONS`.
8. **Web:** `lib/organisationAdmin.ts` and the page (name form, drop zone and choose button, progress, previews in both themes, remove with confirmation, toasts, errors, focus); the Admin tab; the audit label and kind.
9. **Board request to Aston**, **changelog**, the full gate, then the board.
10. **Security review fixes** (review of `c9eba76d`: merge, with nits): the logo is streamed (`ReaderStream`) with `Content-Length` and `Content-Disposition: inline`, as `/media` is; a failed change takes its logo back row first, only while the instance doesn't point at it (a commit whose answer was lost), and files only once the row has gone (unit tests); the worker's logo answer pinned to still WebPs; tests for an upload on a post refused, a demotion during setting and during removal, and an upload posted while its logo is made (kept); one-line fields refuse U+2028 and U+2029 (`validate`, for every caller); the name field's `maxLength`. Then Aston's shell merged in.

## Follow-ups (part 3)

- **Mobile:** show the logo and name once the app has a place for them (it doesn't read `orgName` yet).
- **Realtime:** an `organisation.updated` event so open apps pick up a new name or logo without reloading.
- **Favicon and the web app manifest** from the logo (192 is the manifest's usual size).
- **Comms admins** managing branding (granular roles), and F74's accent colour, within Spectrum's rules.
- **A dark logo on the dark header:** a transparent logo drawn in dark colours can be hard to see in the dark theme. The admin page previews both themes; a second, dark-theme logo (or a backdrop chosen per logo) would solve it.
- **Loading titles:** `ui/PageSkeletons.tsx`'s two loading titles still say "· Beacon" (Aston switches them after Hadar's polish).
