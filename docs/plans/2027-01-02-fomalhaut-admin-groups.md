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

5. **The header belongs to Aston's shell.** A request on the board asks Aston to show the logo and the name from `GET /setup` in the header, on the sign-in, setup and invite screens (`AuthLayout`'s wordmark) and in the page title, falling back to the Beacon wordmark. It gives the exact shape and two `packages/core` helpers, `orgBrand` and `documentTitle` (Contracts). The admin page itself is mine; `routes/sign-in.tsx` is mine but its wordmark is `AuthLayout`'s, so nothing changes on the sign-in screen in this part.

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
| Answer | Tag 2 (processed), with two variants: `large` then `thumb`, lossless WebP, exactly 192 × 192 and 96 × 96 (`LOGO_VARIANTS`). The server checks both are square at their size |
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
- **Name:** an S2 `Form` with a `TextField` "Organisation name" (required, described "Shown on the sign-in screen, in the header and in each page’s title."), and **Save** (`accent`, `isPending`). Server errors land on the field through `validationErrors`, and focus moves to it; success is a toast, "Organisation name saved". The `GET /setup` data is updated in place, so the composer and everything else show the new name at once.
- **Logo:** a `DropZone` (`isFilled` with a logo, `replaceMessage` "Drop an image to replace the logo") holding an `IllustratedMessage` ("Drag and drop your logo" / "Or choose one: PNG, JPEG, GIF or WebP, at least 96 pixels on its longest side. A square or wide logo on a transparent background works best.") and a `FileTrigger` **Choose image** button (accepting only those types). A file is uploaded (`uploadFile`, with its progress in a `ProgressBar`), checked for size from the upload's answer, then set as the logo. Errors show in a negative `InlineAlert` above the drop zone, with the server's words.
- **Preview:** the current logo at both sizes (96 and 192 px squares, at their own sizes), once on a light background and once on a dark one (two S2 `Provider`s with `colorScheme`), labelled "Light theme" and "Dark theme", with the sizes in Geist Mono. Without a logo, the preview shows the Beacon wordmark with "No logo yet: Beacon’s wordmark shows instead."
- **Remove logo…** (`secondary`), only with a logo: an `AlertDialog` (`destructive`), "Remove the logo?" / "Beacon’s wordmark shows in its place, in the header and on the sign-in screen. You can add a logo again at any time." → **Remove logo**; toast "Logo removed". Setting one: toast "Logo updated".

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

## Follow-ups (part 3)

- **Mobile:** show the logo and name once the app has a place for them (it doesn't read `orgName` yet).
- **Realtime:** an `organisation.updated` event so open apps pick up a new name or logo without reloading.
- **Favicon and the web app manifest** from the logo (192 is the manifest's usual size).
- **Comms admins** managing branding (granular roles), and F74's accent colour, within Spectrum's rules.
