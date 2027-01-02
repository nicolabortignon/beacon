# Enif: the admin console for people

> **For Claude:** two parts, each its own branch and release, built test-first (superpowers:test-driven-development): server and contract first, then the web. The admin console is web-only. **Part 1 of 2** is `feature/enif-admin-people` (from `develop`); **part 2 of 2** is `feature/enif-csv-import`, started once part 1 is merged.

**Goal:** owners and admins run the organisation's people from Admin › People (F29 in `docs/research/workplace-features.md`): find anyone, invite colleagues, change roles, deactivate people who leave and reactivate them, and import a whole organisation from a spreadsheet.

**Why two parts.** Everything together is too big for one sound release and one security review: it changes who can sign in, who holds which powers, and how accounts start. Part 1 is the console and the account lifecycle; part 2 adds CSV import on top of part 1's invited people. Each part is useful on its own.

| Part | Branch | What |
|---|---|---|
| **1 of 2** | `feature/enif-admin-people` | The people list (search, status and role filters, last active); role changes; deactivate and reactivate; invited people in the list, with a new link and revoke; invites get an optional name. Server and web |
| **2 of 2** | `feature/enif-csv-import` | CSV import: preview every row, then apply; the result as a CSV with each new person's invite link. Server and web |

**Not in scope:** email (Deneb: links are copied, never sent); password reset (Deneb: see "Reactivation"); editing other people's profiles beyond what the import sets (a follow-up); bulk actions on selected rows (see "Follow-ups"); deleting people (accounts are deactivated, never deleted); groups whose only admin was deactivated (left to Fomalhaut's groups oversight, decision 13); the granular roles of the research (people admin and the rest), which the policy module will grow into.

---

## Decisions

Made by the coordinator for Enif (2027-01-01), plus what building it needed; the security review's round (2027-01-02) settled the three left open (2, 8 and 13). Each can be revisited.

1. **Who.** Organisation **owners and admins** use the console (`policy::can_manage_people`); members get `403 forbidden`. **Only owners grant or remove the owner role**, and only owners deactivate or reactivate an owner. **Admins move people between member and admin**, both ways, themselves included. The organisation **never has zero active owners** (`409 last_owner`).
2. **Invites keep 0.0.2's rule: only owners invite an admin** (and revoke or renew an admin's invite). An invite link is a bearer credential: whoever holds it gets the role it carries, so a leaked admin link gives admin to a stranger. Promoting a colleague who has already joined has no such risk, which is why admins may do that but not send admin links. **Decided by the coordinator (2027-01-02):** admins promote and demote between member and admin; only owners send admin invites. (The research's permission matrix, where admins manage no admin roles at all, is not followed.)
   - **An invite carries its sender's authority.** A link works only while its sender is active *and* still holds a role that may send it (`policy::can_invite_as`, with the sender's role now). So demoting an owner ends the admin links they sent: the role change revokes them at once (counted as `invitesRevoked` in `user.role_changed`), and accepting, the preview, re-inviting and the console's `usable` all check the sender's current role too, which also covers a role changed some other way. Deactivation already ended a sender's links (0003's trigger).
3. **Invited people are people.** Until now an invite was only an email address and a role; the account appeared when the link was used. Now inviting someone creates their person, with the status **`invited`**, and the invite points at it (`invites.user_id`). So the list shows invited people with everyone else, filtered by status; part 2's import can give them a name, job title, department, location and manager before they join, and link managers among people who haven't joined yet; and accepting the invite turns that person into an active account, keeping what was set. Invited people are hidden everywhere else, as deactivated people are: every other list asks for `status = 'active'`, and profiles answer `404` for them. Mentions never record an invited person (writing `@[Name](user:id)` with an invited person's ID by hand mentions nobody), so removing them is never blocked.
4. **Links are shown once.** Beacon stores only the hash of an invite token, so it can't show a link again later (storing links would make a database leak an account takeover). "Copy link" is offered when a link is made: on inviting, on **Get a new link** (which ends the old link and makes a new one, valid for 7 days), and, in part 2, in the import's result file.
5. **Revoking an invite removes the invited person.** They never joined, so nothing of theirs exists beyond what an admin typed. The row is deleted; `invites.user_id` becomes `null` (`on delete set null`), so the invite stays as history for the audit log, labelled by its email address. This is the only way a person is ever deleted, apart from removing sample data.
6. **Deactivation** signs the person out everywhere and keeps everything they wrote:
   - their sessions end, web and mobile alike (mobile tokens are sessions), by 0002's trigger, and their open realtime sockets close at once (`Realtime::close_user`); invites they sent and nobody has used are revoked (0003's trigger). Push tokens don't exist yet (Denebola will delete them here);
   - they can't sign in (`invalid_credentials`, as for any unknown account, so the sign-in form doesn't reveal who was deactivated);
   - they leave the directory, search, typeahead and mention suggestions, the chat pickers and the org chart, all of which list active people only, and stop being notified;
   - their posts, comments, reactions, votes and messages stay, under their name;
   - **group chats** whose last active admin they were hand the admin role to the active member there longest (`chat::members::hand_on_admin`, as Arcturus asked), with the usual membership events;
   - **reporting lines:** people who report to them keep them as their manager (`manager_id` stays). Markab already shows such people at the top of the org chart, as people without an active manager, and their profiles say "No manager set". A follow-up could tell admins on those profiles that the manager is deactivated, with a way to pick another (part 2's import can already set one);
   - nobody deactivates **themselves** (so the console can't lock out the person using it) and, since only owners deactivate owners and no one deactivates themselves, **the last owner** can't be deactivated. The server checks that too (`last_owner`).
7. **Handing on ownership.** An owner who wants to step down first makes someone else an owner, then changes their own role or asks the new owner to deactivate them. The console says so where it matters: the role dialog of the only owner explains it instead of offering other roles, and the page tells an only owner that the organisation depends on them, with how to add another.
8. **Reactivation** restores sign-in with the person's **existing password**. Their old sessions and the invites they sent stay ended; group chat roles handed on stay with the heir; everything else (groups, profile, reporting line) is as they left it. **No admin-issued password link:** a link to set someone's password, held by an admin, is a way into their account and their private chats, which the governance rules keep admins out of. Someone who has forgotten their password waits for password reset by email (Deneb), which reaches only them. (Until then an owner can't help them; the plan records it as a known gap.) **Decided by the coordinator (2027-01-02):** admins never set passwords; a reactivated person who has forgotten theirs waits for Deneb.
9. **Sample people** (Acamar) are listed, marked "Sample", and can't be changed: they're removed with the sample data, and they can't sign in, so roles and deactivation mean nothing for them. They never count as owners.
10. **Role changes move the company group role** too (`policy::company_group_role`): owners and admins are its admins, members its members, with the usual membership event.
11. **Concurrency.** Every change to a person's role or status takes one transaction-level advisory lock (`people_admin`), then locks the person's row (`for no key update`, which doesn't block chat's `for key share` reads of people). So two owners demoting each other at the same moment can't leave nobody: the second sees the first's change and gets `last_owner`. Changes to invites lock the invite rows before the person, in the order accepting an invite does.
   - **The caller's role is read again once the locks are held** (`users::current_role`: active and not a sample person), never taken from the session loaded when the request arrived: an owner demoted, or an admin deactivated, while their request waited would otherwise act with the role they just lost. Every rule is checked against that role, `can_manage_people` included, and `403` if there's none. The console reads it after its advisory lock, which every role change and deactivation holds too. `POST /invites` reads it after the address's lock, and `DELETE /invites/{id}` first thing; both hold the caller's row `for share` until they commit (`users::current_role_held`), so demoting or deactivating them (`for no key update`) waits until the invite is sent or revoked. Both take it before any invite rows, in the order role changes lock the person and then the invites they sent, so the two can't deadlock.
   - **`POST /invites` for an invited person** looks at the person again once their invites and row are locked: still invited, it goes on; removed meanwhile (their invite revoked from the console), the address is free and it invites them afresh; accepted meanwhile, `409 email_taken`. When it takes over from links that no longer work, it revokes them (`via: "new_link"`) and lists them as `replaces`, as Get a new link does.
12. **Part 2's import** (summary; its contracts and decisions 14 to 19 are under "Contracts (part 2)"): CSV with `email` (required), `name`, `title`, `department`, `location`, `manager email`, `role` (`member` or `admin`, never `owner`); at most 1 MiB and 3,000 rows. **Preview** checks every row (errors with their line numbers; what would be created, updated or left unchanged; unknown managers and reporting loops flagged) and changes nothing; **apply** runs the same checks in one transaction, idempotent by email: new people are created as invited people with invites, existing people are updated, managers are linked once every row exists. The result is a CSV with each new person's invite link, guarded against formula injection (cells starting `=`, `+`, `-` or `@` are prefixed with `'`). Audited as one `people.imported` entry with the counts, plus each invite's `invite.created`. Admins importing `admin` rows for new people follow decision 2 (owners only).
13. **Groups whose only admin is deactivated** keep no admin until someone acts. **Decided by the coordinator (2027-01-02):** left to Fomalhaut's groups oversight (transfer, archive); Enif hands on group *chat* admin roles only (decision 6).

---

## Contracts (part 1)

### Permissions (`policy.rs`, unit-tested with the other rules)

| Rule | Owner | Admin | Member |
|---|---|---|---|
| `can_manage_people`: the list, invites, the actions below | ✓ | ✓ | |
| `change_org_role(actor, from, to)`: member ↔ admin | ✓ | ✓ | |
| … to or from owner | ✓ | | |
| `deactivate_person(actor, target, is_self)`: members and admins | ✓ | ✓ | |
| … owners | ✓ | | |
| … themselves | | | |
| `reactivate_person(actor, target)`: members and admins | ✓ | ✓ | |
| … owners | ✓ | | |
| `can_invite_as` / `can_revoke_invite` (unchanged, also for new links and revoking from the list): member | ✓ | ✓ | |
| … admin | ✓ | | |
| `keep_an_owner(from, to, other_owners)`: an active owner stops being one (another role, or deactivated) only while another active, non-sample owner remains | | | |

`Denied` gains `LastOwner` (→ `409 last_owner`).

### Data model: migration `0016_people_admin.sql`

- `users.status` check allows `active`, `invited`, `deactivated`; a new check keeps invited people from being owners (`status <> 'invited' or org_role <> 'owner'`).
- `invites.user_id uuid references users (id) on delete set null`, indexed where not null: the invited person.
- **Backfill:** each email address with an open invite (not accepted, revoked or expired) gets an invited person (`display_name` empty, the newest invite's role, created when that invite was), and every open invite for the address points at it, so each link still works and revoking any of them removes the person.
- `users_people_admin_idx on users (lower(coalesce(nullif(display_name, ''), email::text)), id)`: the list's order, for every status (the directory's index holds active people only).
- `sessions_user_idx` now holds every session, not only live ones: "last active" reads each person's latest session, and signing out revokes one (see Performance).
- An invited person's `display_name` is empty until a name is given (the invite's optional name, part 2's import) or they accept.
- **Rolling back** (by hand, before going back to a release without it): `delete from users where status = 'invited';` (their invites keep their history, with `user_id` set to null), then `alter table users drop constraint users_invited_not_owner_check, drop constraint users_status_check, add constraint users_status_check check (status in ('active', 'deactivated'));`, `alter table invites drop column user_id;` (which drops `invites_user_idx`), `drop index users_people_admin_idx;`, and `delete from _sqlx_migrations where version = 16;` (the older release refuses to start with a migration it doesn't know). `sessions_user_idx` can stay as it is. Open invites keep working on the older release, which creates the account when the link is used.

### API (`/api/v1`, JSON, camelCase; tag `admin` unless noted)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `GET /admin/people` | owners, admins | `?q=&status=&role=&cursor=&limit=` | `200 AdminPeoplePage` |
| `PUT /admin/people/{id}/role` | owners, admins (see Permissions) | `ChangeOrgRoleRequest {orgRole}` | `200 AdminPerson` |
| `POST /admin/people/{id}/deactivate` | owners, admins | — | `200 AdminPerson` |
| `POST /admin/people/{id}/reactivate` | owners, admins | — | `200 AdminPerson` |
| `POST /admin/people/{id}/invite` | owners, admins (owners for admins) | — | `201 CreateInviteResponse`: a new link for an invited person; their old link stops working |
| `DELETE /admin/people/{id}/invite` | owners, admins (owners for admins) | — | `204`: revokes an invited person's invite and removes them |
| `POST /invites` (tag `invites`, changed) | owners, admins | `CreateInviteRequest` gains optional `displayName` | `201 CreateInviteResponse`, as before; now also creates the invited person |
| `DELETE /invites/{id}` (changed) | as before | — | `204`; also removes the invited person |
| `GET /invites/{token}/preview` (changed) | public | — | `InvitePreview` gains `displayName: string \| null`, the name given when inviting, to fill in the form |
| `POST /invites/{token}/accept` (changed) | public | as before | as before; activates the invited person, keeping what was set, with the name they enter |

**The list.**
- `q`: up to 100 characters (control characters count as spaces); matches, case-insensitively, anywhere in the name, email address, job title or department (no typo-forgiving: admins look for exact people, and every status is searched).
- `status`: `active`, `invited` or `deactivated`; `role`: `owner`, `admin` or `member`. Absent or empty: all.
- Order: by name (lower case), people without a name by their email address, then ID. `limit` 1 to 100 (default 50). Cursors are this list's own (`page::Cursor::decode_named`): malformed, or carrying a name nothing could have, is `422 validation_failed` on `cursor`, never a 500; a bad `limit`, `status` or `role` is `422` on that field, all problems at once.
- `activeOwners` in each page: how many active, non-sample owners there are, so the console can explain the last-owner rule before anyone tries.

**Changes.**
- Each answers with the person as the list shows them. Repeating one that's already done (a role they have, deactivating someone deactivated) changes nothing, writes no audit entry and answers `200`.
- `404 not_found`: no such person, or an ID that isn't a UUID. `403 forbidden` with the reason: not allowed (Permissions), a sample person, yourself (deactivation), or the wrong kind of person for the action (role changes and deactivation are for people who have joined: active people for role changes and deactivation, deactivated people for reactivation; invite actions are for invited people). `409 last_owner`: it would leave no active owner.
- **Rate limit:** role changes, deactivations, reactivations and invite changes (creating, renewing, revoking) share one limit per person: 60 a minute (`Limit::ManagePeople`), `429 rate_limited`. Reading the list isn't limited.

**New error code:** `last_owner` (409): "The organisation needs at least one owner. Make someone else an owner first." In `ApiErrorCode` and mobile's `KNOWN_CODES`.

### Types (`packages/core/src/accounts.ts`, checked by `accounts.contract.ts`)

```ts
export type UserStatus = 'active' | 'invited' | 'deactivated';

/** A person as the admin console lists them (`GET /admin/people`). */
export interface AdminPerson {
  id: string;
  email: string;
  /** `null` for an invited person whose name isn't known yet. */
  displayName: string | null;
  jobTitle: string | null;
  department: string | null;
  orgRole: OrgRole;
  status: UserStatus;
  createdAt: string;
  deactivatedAt: string | null;
  /** When they last used Beacon, from their signed-in devices; `null` if not known. */
  lastActiveAt: string | null;
  /** Made-up people from sample data: listed, never changed. */
  isSample: boolean;
  /** An invited person's latest invite. */
  invite: PersonInvite | null;
}
export interface PersonInvite {
  id: string;
  invitedBy: UserSummary;
  createdAt: string;
  expiresAt: string;
  /** False once the link no longer works: expired, its sender was deactivated, or its sender no longer holds a role that may send it. */
  usable: boolean;
}
export interface AdminPeoplePage extends Page<AdminPerson> {
  activeOwners: number;
}
export interface ChangeOrgRoleRequest { orgRole: OrgRole }
export interface AdminPeopleFilters { q?: string; status?: UserStatus; role?: OrgRole }
```

`CreateInviteRequest` gains `displayName?: string`; `InvitePreview` gains `displayName: string | null`.

### Audit (Elnath)

| Action | Target | Details |
|---|---|---|
| `user.role_changed` (new) | the person | `{from, to, invitesRevoked}`: the links they sent that `to` may not send (decision 2) |
| `user.deactivated` (new) | the person | `{sessionsEnded, invitesRevoked, chatAdminsHandedOn}`: counts |
| `user.reactivated` (new) | the person | `{}` |
| `invite.created` | the invite | `{email, orgRole}`, plus `replaces` (the old invite IDs) for a new link |
| `invite.revoked` | the invite | `{email, orgRole}`, plus `via: "new_link"` when a new link replaced it, or `personRemoved: true` |

The web labels them ("Changed someone's role", "Deactivated someone", "Reactivated someone"), and the "Profiles and devices" kind of action becomes "People and devices". Secret groups: not involved (these entries are about people).

### Web: Admin › People (`routes/admin-people.tsx`, components in `people-admin/`, API in `lib/peopleAdmin.ts`)

- **Address:** `/admin/people?q=&status=&role=` (`peopleFiltersFrom` keeps only valid values), so a filtered list can be shared; filters replace the history entry, as the audit log's do. No change to Aston's shell.
- **Admin's navigation becomes S2 `Tabs`** (the coordinator's visual QA, 2027-01-02): the hand-built links (`AdminNav`) didn't wrap, so below about 400px "Sample data" ran off the edge and widened the page (layout rule 5, WCAG 1.4.10), and the bold current item shifted its neighbours. S2 tabs fold into a picker when they don't fit. Each tab opens its page's address (`keyboardActivation="manual"`, so arrow keys don't navigate on every press), and the page is the tab panel. Pages someone can't use (an admin at Sample data) show without tabs.
- **Heading** "People", with "Invite people" (the page's one accent button) opening the invite dialog: email address, an optional name ("They can change it when they accept"), and, for owners, the role. Once made, the dialog shows the link with **Copy link** (falling back to selecting it where the clipboard isn't available), as today.
- **Only owner:** an owner who is the only one sees an informative `InlineAlert`: "You're the only owner. To hand on ownership or step down, make someone else an owner first: choose Change role in their actions."
- **Filters** in a `search` landmark: `SearchField` "Search people" (name, email, job title or department; 300ms after typing stops), `Picker` "Status" (Any status, Active, Invited, Deactivated), `Picker` "Role" (Any role, Owner, Admin, Member), and "Clear filters" while any is set (focus moves to the search field).
- **Table** (`TableView`, no height, "Show more people" with `useShowMore`, sideways scrolling inside its own region on narrow screens): **Name** (the row header; a link to the profile for people who have joined; an invited person without a name is shown by their email address, quietly, so each row still has a name that tells it apart), **Email**, **Job title**, **Department**, **Role**, **Status** (`StatusLight`: Active positive, Invited informative, "Link expired" notice when an invited person's link no longer works, Deactivated neutral; a "Sample" `Badge` for sample people), **Last active** (Geist Mono 12px; "Not known"), and an **Actions** column (`ActionMenu`, labelled "Actions for Ada Lovelace"). Empty states for no people and for filters matching nobody.
- **Actions**, only those the reader may take:
  - active people: **Change role…** (a `Dialog` with a `RadioGroup`: Member, Admin, and Owner for owners, each with a one-line description; the only owner's dialog explains how to hand on ownership instead; changing your own role says what you'll lose), **Deactivate…** (not on your own row);
  - deactivated people: **Reactivate…**;
  - invited people: **Get a new link…** (confirm, then the link with Copy link), **Revoke invite…**.
- **Confirmations** (`AlertDialog`), titled as questions with the consequence in the body: "Deactivate Ada Lovelace?" (destructive: "They'll be signed out on every device and can't sign in. Their posts, comments and messages stay, under their name. They leave the directory, search and the org chart; people who report to them keep them as manager. You can reactivate them at any time."), "Reactivate Ada Lovelace?" ("They can sign in again with their existing password. Devices signed in before stay signed out."), "Revoke Grace's invite?" (destructive: "Their link stops working and they're removed from People. You can invite them again at any time.").
- **Outcomes** are toasts ("Ada Lovelace deactivated", "Ada Lovelace is now an admin"), failures show the server's reason (`last_owner`, `forbidden`) in the dialog or a toast; the list refetches. A failure toast (deactivate, reactivate, revoke) offers "Try again" when Beacon couldn't be reached or ran into a problem (`tryAgain`, 0.0.35), never for a refusal. When a row's action removes it from view (revoked, or filtered out by its new status), focus moves to the table.

### Spectrum

- **S2 components used:** `TableView` (with `Column`, `Row`, `Cell`, `TableBody`, `TableHeader`), `ActionMenu`/`MenuItem`, `Dialog`, `DialogTrigger`, `AlertDialog`, `Form`, `TextField`, `SearchField`, `Picker`, `RadioGroup`/`Radio`, `StatusLight`, `Badge`, `InlineAlert`, `IllustratedMessage` (no illustration, §2.5), `Button`, `ButtonGroup`, `Link`, `Toast` (through `lib/toast`).
- **Considered, not used:** `ActionBar` for bulk actions (see Follow-ups: it sits at the bottom of the `TableView`'s own scroll area, and Beacon's tables have no height, layout rule 1, so on a long list it would be out of view); `TagGroup` for active filters (three filters fit as pickers, and "Clear filters" resets them); `ContextualHelp` next to roles (each radio's own description says it); `SegmentedControl` for status (four options with "Any" read better as a picker, and it would widen the filter bar past 320px).
- **Custom pieces:** none. Admin's navigation, hand-built until now, becomes S2 `Tabs` (see Web).
- **Style macro trap** (visual QA): `font` sets a colour too, so `color` always comes after `font` in a style object, never before.
- **Copy** follows Spectrum's writing rules: sentence case, no full stops on short phrases, confirmations as questions that name the person, buttons that repeat the verb ("Deactivate", "Reactivate", "Revoke", "Get new link").

### Accessibility

- The table is a grid with a row header per row; the actions menu is labelled with the person's name; status is text as well as colour.
- Dialogs take focus and return it; when the row that opened one goes away, focus moves to the table.
- Toasts announce outcomes; errors inside a dialog are an `InlineAlert` that takes focus.
- Filters are labelled, in a `search` landmark; their results are announced through the shared announcer ("12 people").

---

### Performance

3,000 sample people (Acamar), 1,500 sessions for 500 of them, 300 deactivated, measured by `people_admin_query_plans` (ignored; `cargo test -p beacon-server --test people_admin -- --ignored --nocapture`), debug build on the Mac:

| Query | Plan | Execution |
|---|---|---|
| Everyone, 100 | `users_people_admin_idx` in order, stopping at 101; per row, the latest session through `sessions_user_idx` and the invite through `invites_user_idx` (only for invited people) | 0.5 ms |
| Deactivated, 100 | the same index, filtering | 1.0 ms |
| Search `%an%` | the same index, filtering on `search_text` | 0.5 ms |

Before `sessions_user_idx` held every session, "last active" scanned `sessions` once per row: 3.3 ms a page with 1,500 sessions, growing with them. Requests took 15–25 ms end to end in the debug build, most of it the session check. A search that matches nobody reads all 3,000 rows through the index (under 2 ms); a trigram index over every status could follow if organisations grow tenfold.

## Tests (part 1)

**Rust, over HTTP against Postgres (`crates/server/tests/people_admin.rs`):**
- **List:** owners and admins see everyone, members `403`, signed out `401`; each status and role filter, alone and together, with `q` (name, email, title, department; case; `%` and `_` literal); order by name with nameless invited people by email; pages without repeats or gaps (1, 2 and 100 at a time); malformed, foreign and out-of-range cursors `422` (never 500); bad `limit`, `status`, `role` and long `q` `422`, together; `lastActiveAt` from sessions; invited people with their invite and `usable` (expired, inviter deactivated); sample people marked; `activeOwners` leaves out deactivated and sample owners.
- **Roles:** admins move people between member and admin (themselves too); only owners make or unmake owners; the last owner can't step down (`409`); two owners demoting each other at once leave one (concurrency test); the company group role follows; audited `user.role_changed`; unchanged role is a no-op without audit; invited, deactivated and sample people `403`; unknown and malformed IDs `404`.
- **The caller's role once the locks are held** (each holds the lock, queues requests, changes the caller by SQL, then lets go): an owner demoted while waiting makes nobody an owner; an admin demoted to member while waiting changes nobody (role, deactivate, reactivate, new link, revoke); someone deactivated while waiting changes nobody; `POST /invites` from someone demoted while it waited for the address `403`; demoting someone while their `POST /invites` or `DELETE /invites/{id}` is under way waits until it's done. Members `403` on every change, over HTTP.
- **Invites carry their sender's authority:** demoting an owner ends their admin links (preview `invite_invalid`, `usable` false, `invitesRevoked: 1`) but not their member links; an admin link from someone demoted by other means makes nobody an admin, and inviting again revokes it and lists it in `replaces`. Inviting someone removed meanwhile invites them afresh. An invited person who was mentioned can still be removed.
- **Deactivation:** sessions end (web and mobile), the person can't sign in, open sockets close, invites they sent stop working; they vanish from the directory, search, typeahead and the org chart, their reports go to the top of the chart and keep `manager_id`; their posts stay with their name; group chats they were last active admin of get an heir, with events; not yourself (`403`); admins can't deactivate owners; audited `user.deactivated` with the counts; repeating is a no-op.
- **Reactivation:** they sign in with their old password; old sessions stay ended; admins can't reactivate owners; audited `user.reactivated`; repeating is a no-op.
- **Invited people:** `POST /invites` creates one (with the optional name), the list shows them, the preview carries the name, accepting activates the same person with what was set and the entered name; email checks (active, deactivated and invited addresses); a new link ends the old one (audited revoke and create); revoking removes the person (both endpoints); admins can't renew or revoke an admin's invite; the migration's backfill (pending invites get invited people; expired, revoked and accepted don't).
- **Elsewhere:** invited people never appear in the directory, search, typeahead, org chart or profiles (`404`); sample data removal's foreign-key list gains `invites (user_id)`; `Action::ALL` and the audit log's filters know the new actions; policy unit tests for every rule above; OpenAPI drift.

**TypeScript:** contract checks under `npm run typecheck` (new types, `UserStatus`, `ApiErrorCode`, `AUDIT_ACTIONS`); Vitest for `lib/peopleAdmin.ts` (filters from the address, query keys, API calls) and the page: the list, filters in the address, Show more, empty states, each action's menu item appearing only for those who may use it, each dialog (role radios by reader, the only-owner explanation, the own-role warning, confirmations), outcomes and failures (`last_owner`, `forbidden`), the invite dialog (name, role for owners, copy link), get a new link and revoke, focus after a row goes away.

---

## Contracts (part 2: CSV import)

Part 2 builds on part 1's invited people: an import is many invites and profile changes at once, checked as a whole before anything changes. Server first, then the web, on `feature/enif-csv-import`.

### Decisions (part 2)

14. **What an import may change** (`policy::import_scope`), by the person's status:
    - **New addresses** become invited people with an invite from the importer, as `POST /invites` makes them: the row's name (optional), title, department, location, manager and role (`member` when blank).
    - **Invited people** (not joined yet): all of the above. Changing the role, or an invite whose link no longer works (expired, revoked, its sender deactivated or demoted), gives them a new link, revoking the old one (`via: "new_link"`), as Get a new link does; an invite carries its role, so a new role needs a new link.
    - **Active people:** title, department, location and manager: the organisation's facts, which HR keeps. Their **name stays theirs** (they chose it when they joined) and their **role and status never change**: roles change one at a time from the list (`user.role_changed`, with its checks), and an import never deactivates or reactivates anyone. A different name or role in the file is reported as a note on the row, not an error. So an import can't touch an owner's role or status, nor demote anyone.
    - **Deactivated and sample people** are left as they are, with a note ("Reactivate them first", "A sample person").
    - **Blank cells and missing columns leave a field as it is**; an import never clears anything (so a partial export can't wipe data). Clearing is for the profile editor (follow-up).
15. **Admins and admin rows** follow decision 2: only owners import someone new as an admin, change an invited person's role to or from admin, or give an invited admin a new link. Admins may update an invited admin's title, department, location and manager, as those grant nothing.
16. **Managers** are given by email: someone else in the file, or someone already in Beacon who is active or invited. Unknown, deactivated and sample managers, yourself as your own manager, and **reporting loops** are problems on the row. Loops are found on the reporting lines as they'd be after the import (the file's managers, and everyone else's current ones), so a file can't close a loop through people it doesn't list: the org chart and profiles can keep assuming there are none. Managers are linked once every row's person exists, so rows can name managers on later rows or new in the same file.
17. **All or nothing.** Preview and apply run the same checks. Apply refuses a file with any problem (`422`), so it never half-imports; it runs in one transaction under the console's lock, with the caller's role read again under it (part 1, decision 11). It's idempotent by email: applying the same file again changes nothing and sends no new links, though it's still recorded as a `people.imported` entry with its counts at zero (decided in the review round, 2027-01-02: a bulk import is an admin action worth recording even when it changes nothing). Emails match as the database compares them: `citext`, so the plan folds the file's addresses with Postgres's own `lower()`, not Rust's, which differs for a few letters (the email rules allow non-ASCII addresses).
18. **Links are shown once**, in the result CSV that apply returns (Beacon stores only each token's hash). The web offers it for download and says it can't be shown again; anyone who missed it can use Get a new link per person. Anything in a cell that a spreadsheet could run as a formula gets a `'` right before it: `=`, `+`, `-`, `@`, tab or carriage return at the start of the cell, or after a `;`, `,` or tab inside it (spaces between allowed). Spreadsheets in many languages split a `.csv` at semicolons, so `Mal;=1+1`, a name someone chose, would become a formula cell: it's written `Mal;'=1+1`, and split at `;` its second cell starts `'=`, which is text (`=1+2` is written `'=1+2`; `a;=1;+2`, `a;'=1;'+2`). Every cell is also quoted, which keeps such a cell whole wherever quotes are honoured.
19. **Locks.** `POST /invites` and `DELETE /invites/{id}` now take the console's lock first, as the console's own actions do: an import holds many invited people's invites and rows, and an invite sent or revoked by someone whose row the import updates could otherwise deadlock with it. Accepting an invite needs no change: it locks the invite, then the person, in the order the import does.

### The file

- **UTF-8 CSV**, at most **1 MiB**, **3,000 people** (rows after the header; blank lines are skipped) and **64 columns** (`MAX_COLUMNS`, counted up to a row's last value, so a spreadsheet's trailing empty columns don't count). It's read in one pass with one reused record, holding at most 3,001 rows of the known columns, and stops at the first row too many or too wide ("Line 5 has more than 64 columns", "The file has more than 3,000 people"); the review round measured the first reader at up to 8.7 GB on one hostile 1 MiB file. A byte order mark is ignored; lines end in LF or CRLF; cells may be quoted (`""` for a quote inside). Comma, semicolon or tab separated: the first line decides (spreadsheets in some languages export semicolons). The web reads the file as strict UTF-8 and says so when it isn't ("Save it as CSV UTF-8").
- **The header row** names the columns, in any order, case and spacing ignored (`_` and `-` count as spaces): `email` (required; also `email address`), `name` (`display name`), `title` (`job title`), `department`, `location`, `manager email`, `role`. Unknown, repeated or unnamed columns are refused, naming them; messages quote a heading with each run of spaces as one and cut at 40 characters ("…"), so a long heading can't make them large (the second review sent one heading of 900,000 spaces 63 times over: 0.9 MB in, 57 MB of messages out, now 3.8 KB). A row with more cells than the header has columns is a problem; fewer cells are blank.
- **Row checks:** the email is required and valid (as invites check it), and on one row only ("This email address is also on line 7" on each, naming up to three other lines and then how many more, so the preview stays small however often an address repeats); names follow the name rules (no invisible formatting), other cells the profile's one-line rules (100 characters, no line breaks); `role` is `member` or `admin`, any case ("Owners can't be imported: make someone an owner from People once they've joined."); the manager's email is valid and not the row's own.

### API (`/api/v1`, tag `admin`)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `POST /admin/people/import/preview` | owners, admins | `ImportPeopleRequest {csv}` | `200 ImportPreview`: every row with what would happen; changes nothing |
| `POST /admin/people/import` | owners, admins | `ImportPeopleRequest {csv}` | `200 ImportResult`: what happened, and `resultCsv` with the new links |

- `422 validation_failed` on `csv` for a file that can't be read as a whole: over 1 MiB, empty, no header, unknown or missing columns, over 3,000 rows. Row problems are data in a preview (`200`), and refuse an apply (`422` on `csv`: "2 rows have problems. Preview the file to see them.").
- `409 email_taken`: someone was added with one of the file's new addresses while the import ran (say by sample data); nothing changed. Preview again.
- `403` for members; `429`: previews 30 a minute, imports 10 an hour per person (`Limit::ImportPreview`, `Limit::ImportPeople`), counted before the file is read, so files refused as a whole count too; the JSON body may be up to 4 MiB on these two routes (a 1 MiB file, escaped).

### Types (`packages/core/src/accounts.ts`)

```ts
export type ImportColumn = 'email' | 'name' | 'title' | 'department' | 'location' | 'managerEmail' | 'role';
export type ImportOutcome = 'create' | 'update' | 'unchanged' | 'problem';
export interface ImportProblem { column: ImportColumn | null; message: string }
export interface ImportRow {
  /** The file's line where the row starts (the header is line 1). */
  line: number;
  email: string;
  /** The name it gives, or the person's own. */
  name: string | null;
  outcome: ImportOutcome;
  /** What it sets on someone new, or changes on someone who exists. */
  changes: ImportColumn[];
  /** Whether they get a new invite link: everyone new, and invited people whose link changes. */
  newLink: boolean;
  problems: ImportProblem[];
  /** What the file says that's left as it is, and why. */
  notes: string[];
}
export interface ImportCounts { create: number; update: number; unchanged: number; problem: number }
export interface ImportPreview { rows: ImportRow[]; counts: ImportCounts }
export interface ImportResult extends ImportPreview {
  /** Links sent: one per new person and per invited person given a new link. */
  invitesSent: number;
  /** email, name, result, invite link, link expires: the links exist nowhere else. */
  resultCsv: string;
}
```

### Audit

| Action | Target | Details |
|---|---|---|
| `people.imported` (new, kind "People and devices") | the organisation (`instance`) | `{rows, created, updated, unchanged, invitesSent}` |
| `invite.created` | each invite | as part 1, plus `via: "import"` (and `replaces` for a new link) |
| `invite.revoked` | each link a new one replaces | as part 1: `via: "new_link"` |
| `user.updated` | each person changed | `{fields, via: "import"}` (field names, never values, as for profile edits). Its label becomes "Updated a profile", as an admin may now be the one |

Entries are written in batches (one statement each), in the import's transaction.

### Web: Admin › People › Import (`routes/admin-people-import.tsx`, `people-admin/Import*.tsx`, `lib/peopleImport.ts`)

- **"Import people"** (a secondary `LinkButton`) beside "Invite people" opens `/admin/people/import`, a page under the People tab (which stays selected), with "Back to People" beside its heading.
- **Choose a file:** an S2 `DropZone` holding an `IllustratedMessage` ("Drag and drop a CSV file", with the limits) and a `FileTrigger` button ("Choose file", `.csv`); under it, the columns and what each does, and "Download template" (a CSV with just the header row). The file is checked in the browser (size, strict UTF-8) before it's sent.
- **Preview:** a summary ("12 new, 3 to update, 40 unchanged, 2 with problems"); with problems, an `InlineAlert` ("Fix these rows in your file, then choose it again"), and nothing can be applied. A `Picker` shows all rows or one outcome. A `TableView` (no height, "Show more") with Line (Geist Mono), Email, Name, Result (`StatusLight`: New informative, Update notice, Unchanged neutral, Problem negative) and Details (problems, what changes, a new link, notes). "Import" (accent: "Import 15 people") asks first (`AlertDialog`), and "Choose another file".
- **Result:** an `InlineAlert` (positive) with the counts and "Download results" (the links are in it and nowhere else: "Download it now: the links can't be shown again"), "Import another file" and a link back to People. The result, with its links, leaves the page's memory when it moves on (the mutation is reset and not cached); a download's address lasts a second after the click, as Safari and older Firefox cancel one that goes at once. Failures (`email_taken`, rate limits, Beacon unreachable) are toasts, with `tryAgain` where asking again could help; a `422` on apply (the data changed since the preview) previews again.

### Spectrum

- **S2 components:** `DropZone`, `FileTrigger`, `IllustratedMessage` (no illustration, §2.5), `Button` (pending while the file is read and checked), `LinkButton`, `ButtonGroup`, `InlineAlert`, `Picker`/`PickerItem`, `TableView` (with `Column`, `Row`, `Cell`), `StatusLight`, `AlertDialog` in a `DialogContainer`, `Tabs` (Admin's), toasts through `lib/toast`.
- **Considered:** S2 `Breadcrumbs` (People › Import people): `PageLayout`, in Aston's shell, has no place above the heading, and the People tab already says where you are, so "Back to People" goes beside the heading. A `FullscreenDialog` for the whole flow (the playbook's home for takeover workflows): a page keeps the browser's Back button and the admin tabs, and its table can grow with the page (layout rule 1) where a dialog's would scroll inside it. `Badge` for the result (a `StatusLight` reads as a status, with text, in tables, as the People list does). `Meter`/`ProgressBar` for the apply: it's one request, a second or two.
- **Custom pieces:** none.

### Accessibility

- `DropZone` works from the keyboard (paste a file) and `FileTrigger` is a button; the chosen file's name and the preview's summary are announced once (`announce`). The table has a row header (Email) per row; problems are text, not colour only. The result's download is a button; the alert that holds it takes focus when the import is done.

### Performance

Preview and apply are a few statements each (people by email, their invites, the reporting lines above them; batch inserts, updates and audit entries through `unnest`), never one per row. `three_thousand_people_at_once` (3,000 new people, 2,999 managers, debug build on the Mac): preview 91 ms, import 332 ms, end to end over HTTP. The web shows the table 100 rows at a time. Reporting loops are found in one linear pass: each walk up a line stops at people already known to reach the top, to be on a loop or to lead into one, and records where everyone it passed leads, so each person is stepped from once; each loop is kept once, and a message names its first four and last two people from the row's person round. A 3,000-long line, a 3,000-person loop and 2,998 people leading into a loop of 2 are each checked in milliseconds (the second review measured the first memoised check at 155 MB for the loop, and 3.9 s in a debug build for the 2,998).

The reader on hostile 1 MiB files (`cargo build --release -p beacon-server --example import_reader`, under `/usr/bin/time -l`; peak resident memory, then time reading):

| File | First reader | Streaming reader |
|---|---|---|
| 524,000 one-cell rows | 94 MB, 55 ms | 7.9 MB, 0.4 ms (refused at row 3,001) |
| one row of 500 empty cells among them | 2.2 GB, 266 ms | 8.0 MB, 0.3 ms |
| one row of 2,000 empty cells among them | 8.7 GB (review) | 8.0 MB, 0.3 ms |
| one row of 500 cells, the last with a value | — | 7.2 MB, 0.1 ms (refused: more than 64 columns) |
| a header of 340,000 empty columns, then rows | killed (review) | 22 MB, 3.4 ms |
| 10,000 empty headings, then 3,000 rows | 403 MB, 43 ms | 7.4 MB, 0.2 ms |

And after the second review (the same harness, which also plans files that read, and gives the size of the answer): a heading of 900,000 spaces between "email" and "address" then 63 headings repeating it, 12 MB and 4 ms for 3.8 KB of messages (57 MB of them before); 3,000 people in one reporting loop, 13 MB and 6 ms (155 MB before); 2,998 people leading into a loop of 2, 11 MB and 4 ms.

## Tests (part 2)

**Rust:** unit tests for the CSV reader (BOM, CRLF, quotes with commas, quotes and line breaks, separators, header aliases and case, unknown, repeated and unnamed columns, blank lines, extra and missing cells, line numbers, 3,000 rows and 1 MiB; stopping at the first row too many, before a wide row after it; rows and headers over 64 columns; trailing empty columns and many empty headings; headings quoted short, a 900,000-space heading repeated 63 times) and writer (quoting every cell, the formula guard on each trigger character and right before one after a separator, as in `Mal;'=1+1` and `a;'=1;'+2`); the plan of changes as a pure function (each status and field, notes, admin rows, duplicates and their short messages for one address 3,000 times, addresses folded as the database folds them, managers in the file and out, unknown, deactivated and sample managers, self, loops through the file and through people it doesn't list, a 3,000-long line and a 3,000-long loop, 2,998 people leading into a loop of 2, one step from each person and each loop kept once); `policy::import_scope`. Over HTTP (`tests/people_import.rs`): owners and admins preview, members `403`; a preview changes nothing; apply creates invited people with invites and links that work (accepting one keeps the imported title and manager), updates active people without touching names or roles, gives invited people new links when their role changes or their link died; managers across the file; refuses files with problems (`422`) and changes nothing; idempotent (a second apply: all unchanged, no new invites); admins can't import admins; the caller's role is read under the lock (demoted while waiting: `403`); an address taken meanwhile `409` with nothing changed; rate limits, counting files refused as a whole; audit entries; the result CSV's links and guard, with names people chose (`Mal;=1+1` written `Mal;'=1+1`, `Com,=2+2`); hostile files (a wide row, a wide header, 524,000 rows) refused at once; a preview of one address 3,000 times under 1 MB; a 900,000-space heading repeated 63 times answered in under 64 KB.

**TypeScript:** contract checks for the new types; `lib/peopleImport.ts` (reading a file: size, strict UTF-8; the template; the summary; downloads); the page: choosing and dropping a file, the preview table and its filter, problems blocking Import, the confirmation, the result and its download (its address kept a moment), the links leaving memory on moving on, failures with Try again, and going back to People.

---

## Follow-ups

- **Bulk actions** (select rows, then deactivate or change role): S2 `ActionBar` is placed at the bottom of the `TableView`'s own scroll area, which only works for tables with a height; Beacon's grow with the page (layout rule 1). Needs either a sticky bar of our own (with scroll padding, layout rule 4) or an S2 change.
- **Password reset** by email, reaching only the person (Deneb); until then someone deactivated and reactivated who has forgotten their password can't get back in.
- **Groups whose only admin was deactivated:** Fomalhaut's groups oversight (transfer, archive).
- **"Manager deactivated"** on the profiles of people whose manager was deactivated, for admins, with a way to choose another.
- **Editing someone's profile** from the console (name, job title, department, location, manager) beyond part 2's import.
- **Filtering the audit log by deactivated people** (Elnath's follow-up) can use `GET /admin/people`, which lists them.
- **Canopus** adds `photo` to people; `AdminPerson` should gain it when both are on `develop`.
