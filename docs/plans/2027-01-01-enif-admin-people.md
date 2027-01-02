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
12. **Part 2's import** (summary; its own contracts come with its branch): CSV with `email` (required), `name`, `title`, `department`, `location`, `manager email`, `role` (`member` or `admin`, never `owner`); at most 1 MiB and 3,000 rows. **Preview** checks every row (errors with their line numbers; what would be created, updated or left unchanged; unknown managers and reporting loops flagged) and changes nothing; **apply** runs the same checks in one transaction, idempotent by email: new people are created as invited people with invites, existing people are updated, managers are linked once every row exists. The result is a CSV with each new person's invite link, guarded against formula injection (cells starting `=`, `+`, `-` or `@` are prefixed with `'`). Audited as one `people.imported` entry with the counts, plus each invite's `invite.created`. Admins importing `admin` rows for new people follow decision 2 (owners only).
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

## Follow-ups

- **Bulk actions** (select rows, then deactivate or change role): S2 `ActionBar` is placed at the bottom of the `TableView`'s own scroll area, which only works for tables with a height; Beacon's grow with the page (layout rule 1). Needs either a sticky bar of our own (with scroll padding, layout rule 4) or an S2 change.
- **Password reset** by email, reaching only the person (Deneb); until then someone deactivated and reactivated who has forgotten their password can't get back in.
- **Groups whose only admin was deactivated:** Fomalhaut's groups oversight (transfer, archive).
- **"Manager deactivated"** on the profiles of people whose manager was deactivated, for admins, with a way to choose another.
- **Editing someone's profile** from the console (name, job title, department, location, manager) beyond part 2's import.
- **Filtering the audit log by deactivated people** (Elnath's follow-up) can use `GET /admin/people`, which lists them.
- **Canopus** adds `photo` to people; `AdminPerson` should gain it when both are on `develop`.
