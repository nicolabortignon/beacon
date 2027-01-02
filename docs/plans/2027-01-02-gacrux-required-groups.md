# Gacrux: required groups

> **For Claude:** one branch, `feature/gacrux-required-groups` (from `develop` at 0.0.41; develop merged in at 0.0.43 and 0.0.45, Fomalhaut part 2), built test-first (superpowers:test-driven-development): server and contract first, then core, web and mobile. The console is web-only; mobile only learns the new error and hides what the server says it can't do. It extends Fomalhaut's Admin › Groups (`docs/plans/2027-01-02-fomalhaut-admin-groups.md`) and hooks into Enif's account lifecycle (`docs/plans/2027-01-01-enif-admin-people.md`).

**Goal:** owners and admins make a group **required**, for **everyone** in the organisation (now and whoever joins later) or for **chosen people**, so the people in it are members and stay members: "everyone reads Company news", "the design team is in Design". Feature F09 in `docs/research/workplace-features.md` ("Default/mandatory groups: all-company auto-join; admin-assigned required groups"); queue row 30 in the design doc, §10.

**Not in scope:** departments and locations as scopes (see Follow-ups: they need Canopus's directory facets, and "everyone in Sales, as the directory changes" is its own feature); the research's comms admin role (granular roles don't exist yet; when they do, `policy::require_group` and `policy::stop_requiring` are the places to widen); "default groups" that new people join but may leave (a different promise; a follow-up if wanted); a mobile console (the console is web-only).

---

## Decisions

Made by the coordinator for Gacrux (2027-01-02), plus what building it needed. Each can be revisited.

1. **Who.** Organisation **owners and admins**, from Admin › Groups (the row menu, a "Required" badge and a filter), as Fomalhaut's oversight: `policy::can_oversee_groups`. Not a group's own admins: a requirement is the organisation's decision, and it limits what the group's admins may do (they can't remove required people).

2. **Scope.** A requirement is one of:
   - **Everyone:** every active person, and everyone who becomes active later (decision 4). **A requirement never crosses the sample line** (security review, 2027-01-02): a **real** group's covers only real people, as the sample rules say (real groups never gain sample members), and a **sample** group's covers only sample people. Sample groups may still have real members (whoever created them, or joined), but a requirement neither adds nor holds them. This keeps making someone active away from sample groups: accepting an invite or being reactivated only ever makes real people active, so it never writes a membership in a group that removing sample data may be deleting at that moment (the accept's foreign-key check would wait on the removal's lock on the group, and the removal's cascade would meet the uncommitted row: a deadlock or a foreign-key error, and a `500`).
   - **Chosen people:** a list of 1 to **500** people, picked with the shared people picker (`ui/PeoplePicker.tsx`). Repeats count once: the cap is 500 different people. Each must be active, or already on the list (someone deactivated stays on it, so reactivating them brings the requirement back), and of the group's kind: no sample person in a real group, no real person in a sample group (`422` on `userIds[i]`). For more than 500, require it for everyone; departments and locations as scopes are a later option (Follow-ups).
   - Setting a requirement **replaces** the one there was (everyone ↔ chosen people, or a new list).

3. **What can't be required.**
   - **The company group:** `409 company_group` ("Everyone is in the company group already.").
   - **An archived group:** `409 group_archived`. **Archiving a required group is refused** (`409 required_group`) until the requirement is cleared, rather than clearing it automatically: archiving is also the group's own admins' power, and it would let them undo, as a side effect, a decision that is the organisation's. The message says where to go ("Stop requiring it in Admin › Groups first."), and the console offers Archive only on groups that aren't required.
   - **A secret group the reader isn't in** (a hidden row): making it required or editing its requirement is `404` before waiting for the group's lock, as part 1 refuses hidden rows (their privacy and their members are the group's, and adding people would reveal it to them on an outsider's say-so).
   - **Stopping a requirement on a hidden row is allowed.** It reveals nothing (the row already says it's required, and nothing about whom), it only relaxes a rule, and it's the way out when no owner or admin is left in the group. It waits for the group's lock only when the row is required, which the caller already sees (as part 1's automatic appointment waits only when the row has no admin). Readers outside the group see its audit entries as for other hidden groups (decision 8).
   - **A group deleted by Fomalhaut part 2** can't be made required, and its requirement can't be read, previewed or stopped: `404`, as every console action but Restore answers on a deleted group (`require_group` goes by `see_group`, which refuses deleted groups; `stop_requiring` by `unless_deleted`; both are in part 2's `every_group_rule_refuses_a_deleted_group` table). Deleting a required group is allowed, and **its requirement stays, inert**: nobody joins a deleted group (`join_required` and the insert for everyone skip deleted groups, with `sql_group_live!`), and leaving or removing there answers `404` anyway. Skipping them keeps activation away from groups that a later hard delete (retention, post-MVP) may be removing, as the sample line does for sample groups. The console lists the deleted row with its "Required" badge and offers only Restore. **Restoring it applies the requirement again**: whoever it covers who became active meanwhile is added, told and audited (`required_groups::restored`, called by part 2's restore under the group's lock, taking the required-groups lock exclusively, as setting does).

4. **Membership.** Making a group required adds everyone in scope who isn't a member, **as a member**, in one transaction: one insert for all of them (3,000 at most, see Performance), their pending requests to join closed as approved, one `membership.changed` event each. People already in the group keep their roles. **Secret groups can be required**: being added reveals the group to the people added, which is the point. Deactivated people aren't added; invited people are added when they accept.
   - **People who become active later are added automatically**, in the transaction that makes them active (see "Every path that makes someone active"): accepting an invite (which is also how people imported from a CSV file join: an import creates *invited* people), and reactivation. They join every real group required for everyone and every real group whose list they're on (only real people become active this way: sample people can't be changed).

5. **Staying in.** A person in scope **can't leave** and a group's admins and moderators **can't remove** them: `409 required_group` ("Your organisation requires you to be in this group, so you can't leave it. An owner or admin can stop requiring it."; for removal, "The organisation requires this person to be in this group, so they can't be removed."). **Demoting and promoting within the group are fine.** Whether someone is in scope doesn't depend on their status, so a deactivated person in scope can't be removed either (they'd be added again when reactivated).
   - **Clearing the requirement, or taking someone off the list, leaves every membership as it is**; people can then leave if they want. The console's dialogs say so.
   - **The last-admin rule** still applies to everyone: a required admin can be demoted while another active admin remains. When someone is both required and the group's last admin, leaving answers `required_group`, the reason that holds whatever else they do (appointing another admin wouldn't let them leave). The company group's own rule (`company_group`) comes first, as today.

6. **Concurrency and locks.**
   - **Setting a requirement** (`PUT`): the group is read without a lock and a hidden row refused (`404`); then the group's row lock (`groups::lock_row`, as every change to a group takes), then the caller's role read again and held (`users::current_role_held`: someone demoted or deactivated while waiting acts with the role they have now, and demoting them waits until this commits), then the group again, with every rule checked on that; then the **required-groups lock**, exclusive; then the people and the insert.
   - **The required-groups lock** (`pg_advisory_xact_lock(REQUIRED_CLASS, 1)`, a class of its own): taken **exclusive** by setting a requirement and **shared** by every path that makes someone active, right after it has made them active. It closes the one race a row lock can't: someone accepting an invite while "everyone" is being set. Without it, setting reads the active people before the acceptance commits (missing the new person), and the acceptance reads the requirements before the setting commits (missing the new requirement), and the new person ends up outside a group required for everyone. With it, whichever goes second sees the other: the acceptance, waiting for the lock after making the person active, reads the requirement once it's committed; setting, waiting for the lock, reads the people once the acceptance is committed. Activations share it, so they never wait for each other.
   - **Lock order:** a requirement takes group → caller → required-groups lock. Activation takes its own locks (accepting: the invite, then the person; reactivating: the console's lock, then the person), then the required-groups lock, shared, and **never a group's row lock**: it writes memberships, whose foreign key takes only `for key share` on the group's row, which a group's lock (`for no key update`) doesn't block. So a setting never waits for an activation that waits for it. **People's rows aren't locked** by a requirement: a person deactivated meanwhile is either added before or left out after, as if one of the two had come first; both leave the rules true (deactivated members are kept and don't count; reactivating adds them again if needed). The brief's "group, then people in ID order" therefore holds trivially: no requirement change locks a person after a group, and no activation locks a group.
   - **Leaving and removing** read the requirement under the group's lock, which every requirement change holds, so they see it as it is: a leave queued behind a requirement gets `409`, a leave ahead of it is undone by it (the person is added back).
   - **Stopping** (`DELETE`) and archiving take the group's lock (and the caller's role); stopping doesn't need the required-groups lock (an activation that read the old requirement adds someone to a group that then stops being required: as if the activation came first).
   - **Two admins setting different scopes at once** queue on the group's lock; the second replaces the first (audited as a change), and the memberships the first added stay.

7. **What people see.**
   - `Group.viewer.isRequired` on the group page: the caller is in scope. `viewer.canLeave` is then `false`, so clients hide Leave (the web shows it unavailable, with the reason).
   - `GroupMember.isRequired` in a group's member list: whether each member is in scope, for callers who may manage the group's members (its admins and moderators, who'd otherwise try to remove them); `null` for everyone else, who can't remove anyone, so the list doesn't tell members which colleagues the organisation obliged to be there.
   - Admin › Groups rows: `isRequired` (every row, hidden ones too: "whether it's required, and nothing about who") and `requirement` (`{scope, peopleCount}`; `null` when not required, and for hidden rows, whose count would be a lower bound of a member count part 1 keeps hidden).
   - **People added are told**, with a notification about the group itself on Fomalhaut part 2's group notifications (`notifications.group_id`, a nullable `post_id`, as `group_admin_appointed`): kind `required_group_added`, "**Ana Lima** added you to the required group **Design**", which opens the group, on the web and in the mobile app (the wording is core's `NOTIFICATION_ACTIONS`, between the actor's name and the group's, as every kind). **Everyone added gets one**, whether by setting the requirement, by joining later (accepting their invite, being reactivated) or by a restore. The actor is **whoever last set the requirement** (`group_requirements.set_by`), so someone who joins later is told who required it, not that they added themselves. Not told: people who were members already (only rows the insert wrote), **sample people**, and whoever set it, about adding themselves. One `insert … select` over `unnest` for all of them, whatever their number (`notifications::required_group_added`), then one `notification.created` event each. Shown while they can see the group (`show_group_notification`): a secret group shows to them, being a member now; a deleted one doesn't.

8. **Audit.**
   - `group.required_set`: a group became required. `{scope: "everyone", inScope, added}` or `{scope: "people", userIds, added}`: `inScope` how many people the requirement covered then, `userIds` the list, `added` how many memberships it added (one entry with a count, never one per person).
   - `group.required_changed`: a requirement was replaced. `{from, scope, added}` plus, to everyone, `inScope`; to a list from everyone, `userIds`; from one list to another, `listAdded` and `listRemoved` (the IDs put on and **taken off** the list).
   - `group.required_cleared`: `{from}`.
   - **Automatic additions** when someone becomes active later: **one small entry each**, `group.member_added` with `{userId, role: "member", via: "requirement"}`, one per group, written together in one statement, in the transaction that made them active; the actor is whoever made them active (the person accepting their invite; the admin reactivating them). Cheap at 3,000 people: an activation adds one person to the few groups required of them; setting "everyone" writes one entry. As `group.member_added` they're found by filtering the log by group, labelled and redacted as other additions.
   - Repeating a requirement that changes nothing (the same scope, the same list, nobody to add) writes nothing, as part 1's repeats don't.
   - **Hidden groups:** readers outside keep `scope`, `from`, `userIds`, `listAdded` and `listRemoved` (who: membership changes are already shown for hidden groups, `group.member_added` with its `userId`), never the counts (`inScope`, `added`), which would say roughly how many members the group has.
   - The web labels them "Made a group required", "Changed who a group is required for", "Stopped requiring a group"; a `group.member_added` with `via: "requirement"` reads "Added to a required group".

9. **Rate limit.** Setting and stopping share Fomalhaut's `Limit::ManageGroups` (60 a minute per person), counted only when something changes. Reading the requirement and the preview aren't limited, as the list isn't.

10. **The preview.** The dialog says how many people a requirement would add before it's saved: `POST /admin/groups/{id}/requirement/preview` runs the same checks as `PUT` and counts, changing nothing. It's a count over people and memberships (Performance).

---

## Every path that makes someone active

`users.status` moves to `active` in exactly these places (found by searching for `insert into users` and `status = 'active'`):

| Path | Code | What Gacrux does | Test |
|---|---|---|---|
| **Accepting an invite** (an invited person becomes active) | `invites::accept` → `activate_invited_person` | adds them to required groups (`required_groups::join_required`), after activating them | `accepting_an_invite_joins_groups_required_for_everyone` |
| **Accepting an invite from before invited people existed** (no person: the account is created) | `invites::accept` → `users::create_local_user` | the same call, after either branch | `an_invite_without_a_person_joins_required_groups_too` |
| **CSV import** | `people_import` creates **invited** people, never active ones | nothing at import; they're added when they accept (row 1) | `people_imported_join_required_groups_when_they_accept` |
| **Reactivation** | `people_admin::reactivate` | adds them to groups required for everyone and groups whose list they're on | `reactivating_someone_adds_them_to_their_required_groups` |
| **First-run setup** (the first owner) | `setup::complete` → `create_local_user` | nothing: no requirement can exist before the first person (the only group then is the company group, which can't be required) | — (documented in `required_groups.rs`) |
| **Sample data** (sample people are created active) | `sample_data::write` | nothing: real groups never gain sample members, and sample groups are created with the sample people (adding sample data while any exists is `409 sample_data_exists`), so no sample group can be required before its sample people exist | `sample_people_never_join_a_real_group_required_for_everyone` |
| **Any of the above, for a sample group** | `required_for` | nothing: a sample group's requirement covers only sample people, and only real people become active after the sample data is written, so joining never touches a sample group (which removing sample data may be deleting) | `a_sample_group_is_required_only_of_sample_people` |
| **Restoring a deleted group** (not an activation, but the one other way a requirement gains people: those who became active while it was deleted) | `groups_admin::restore` → `required_groups::restored` | adds whoever the requirement covers who isn't a member, tells and audits them | `a_deleted_group_cant_be_required_and_its_requirement_waits_for_a_restore` |
| *Later:* Dubhe's directory sync (post-MVP) | — | must call `join_required` when it creates or reactivates people (Follow-ups) | — |

---

## Contracts

### Permissions (`policy.rs`, unit-tested with the other rules)

| Rule | Owner | Admin | Member |
|---|---|---|---|
| `require_group(group, actor)`: make a group required, change its requirement, or preview one: a group they can see, not archived | ✓ | ✓ | |
| … a secret group they aren't in | `404` | `404` | |
| … the company group | `409 company_group` | | |
| … an archived group | `409 group_archived` | | |
| `stop_requiring(group, actor)`: any group, hidden rows included | ✓ | ✓ | |
| `required_for(scope, on_list, group_is_sample, person_is_sample)`: whether a requirement covers someone, never across the sample line (SQL twin `sql_required_for!`, used by the member list, the group, leaving, removing and every insert) | | | |
| `stay_in_required_group(required, leaving)`: leaving or being removed while in scope | `409 required_group` | | |
| `archive_required_group(required)`: archiving while required | `409 required_group` | | |

`Denied` gains `RequiredGroup(&'static str)` (→ `409 required_group`, with the reason). `archive` and `leave`/`remove_member` keep their tables; the new rules are checked after them, so the answer order stays: `404`, `403`, `409 company_group`, `409 required_group`, `409 last_admin`.

### Data model: migration `0021_required_groups.sql`

```sql
create table group_requirements (
    group_id uuid primary key references groups (id) on delete cascade,
    scope text not null check (scope in ('everyone', 'people')),
    set_by uuid references users (id) on delete set null, -- who last set or changed it
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create table group_required_people (
    group_id uuid not null references group_requirements (group_id) on delete cascade,
    user_id uuid not null references users (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (group_id, user_id)
);
create index group_required_people_user_idx on group_required_people (user_id);
-- The notification: notifications_kind_check and notifications_group_kind_check (0020) widened
-- with 'required_group_added', a kind about the group itself.
```

- A list's people are rows of `group_required_people`; a requirement for everyone has none (the code deletes them when the scope moves to everyone; a test checks).
- Removing sample data deletes sample groups (their requirements follow) and sample people (their rows on sample groups' lists follow; real groups' lists never hold them). `tests/sample_data.rs`'s foreign-key list gains the three keys.
- The history is in the audit log; the tables keep only what the rules and the notifications need (`set_by`: whom the people added later are told required it; `on delete set null`, as only sample people are ever deleted, and they can't sign in to set one).
- **Rolling back** (by hand, before going back to a release without it): `delete from notifications where kind = 'required_group_added';`, the two notification checks put back as 0020 wrote them, `drop table group_required_people, group_requirements; delete from _sqlx_migrations where version = 21;`. Memberships stay.

### API (`/api/v1`, JSON, camelCase)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `GET /admin/groups` (changed, tag `admin`) | owners, admins | gains `?required=true\|false` | rows gain `isRequired`, `requirement`, `viewer.canRequire`, `viewer.canStopRequiring`; `viewer.canArchive` is `false` while required |
| `GET /admin/groups/{id}/requirement` | owners, admins | — | `200 GroupRequirement`: the scope (`null`: not required) and the list's people, by name |
| `POST /admin/groups/{id}/requirement/preview` | owners, admins | `SetGroupRequirementRequest` | `200 GroupRequirementPreview {inScope, toAdd}`; changes nothing |
| `PUT /admin/groups/{id}/requirement` | owners, admins | `SetGroupRequirementRequest {scope, userIds?}` | `200 SetGroupRequirementResponse {group, added}` |
| `DELETE /admin/groups/{id}/requirement` | owners, admins | — | `200 AdminGroup`; not required: nothing changes |
| `GET /groups/{id}` (changed, tag `groups`) | as before | — | `viewer.isRequired`; `viewer.canLeave` is `false` while required |
| `GET /groups/{id}/members`, `PATCH …/members/{userId}` (changed) | as before | — | each member gains `isRequired` (`null` unless the caller manages members) |
| `DELETE /groups/{id}/members/{userId}` (changed) | as before | — | `409 required_group` for someone in scope |
| `POST /groups/{id}/archive` (changed) | as before | — | `409 required_group` while required |
| `POST /invites/{token}/accept`, `POST /admin/people/{id}/reactivate` (changed) | as before | — | as before; the person joins their required groups |

- `SetGroupRequirementRequest`: `scope` `"everyone"` (then `userIds` is left out: `422` if given) or `"people"` with `userIds`, 1 to 500 (repeats count once). Unknown fields are refused.
- **Answers**, in order: `403 forbidden` (not an owner or admin, before anything about the group); `404 not_found` (no such group, not a UUID, a hidden row for set, edit, preview and reading the list); `403` (their role was lost while they waited); `409 company_group`, `409 group_archived`; `422 validation_failed` (`userIds` missing, given for everyone, empty, over 500 different people, or naming someone who isn't active and on the list, or someone across the sample line, a sample person in a real group or a real person in a sample group: each named `userIds[i]`); `429 rate_limited` (only when something changes).
- **New error code:** `required_group` (409), in `ApiErrorCode` and mobile's `KNOWN_CODES`.
- **Events:** `membership.changed` (as today) to each person added, and `notification.created` for their notification. No new event kind.
- **Notifications** (`GET /me/notifications`, changed): a new kind, `required_group_added`, about the group itself (`postId`, `commentId` and `excerpt` `null`), its actor whoever last set the requirement.
- **Deleted groups:** every requirement endpoint answers `404` on a deleted group; `POST /admin/groups/{id}/restore` (part 2) adds whoever a restored group's requirement covers who isn't a member.

### Types (`packages/core/src/groups.ts`, checked by `groups.contract.ts`)

```ts
export type RequiredScope = 'everyone' | 'people';

export interface GroupViewer {
  // …as before, plus:
  /** The organisation requires the caller to be in this group: they can't leave it (`canLeave` is false). */
  isRequired: boolean;
}

export interface GroupMember {
  // …as before, plus:
  /** The organisation requires them to be in the group, so they can't be removed; `null` unless the caller manages its members. */
  isRequired: boolean | null;
}

export interface AdminGroupRequirement {
  scope: RequiredScope;
  /** How many people are on the list; `null` for everyone. */
  peopleCount: number | null;
}

export interface AdminGroup {
  // …as before, plus:
  isRequired: boolean;
  /** `null` when it isn't required, and for hidden groups (who it's required for is the group's). */
  requirement: AdminGroupRequirement | null;
}

export interface AdminGroupViewer {
  // …as before, plus:
  /** Make it required, or change who it's required for. */
  canRequire: boolean;
  canStopRequiring: boolean;
}

export interface AdminGroupsFilters { /* …as before, plus */ required?: boolean }

export interface SetGroupRequirementRequest { scope: RequiredScope; userIds?: string[] }
export interface SetGroupRequirementResponse { group: AdminGroup; added: number }
export interface GroupRequirementPreview {
  /** People the requirement would cover now (active, of the group's kind: sample people for a sample group, real people otherwise). */
  inScope: number;
  /** Of them, people who aren't members yet: the ones it would add. */
  toAdd: number;
}
export interface GroupRequirement {
  /** `null` when the group isn't required. */
  scope: RequiredScope | null;
  /** The list, by name (deactivated people on it included); empty for everyone. */
  people: UserSummary[];
}
```

`ApiErrorCode` gains `required_group`; `AUDIT_ACTIONS` gains the three actions.

### Audit (Elnath)

| Action | Target | Details | Kept for readers outside a hidden group |
|---|---|---|---|
| `group.required_set` (new) | the group | `{scope, inScope?, userIds?, added}` | `scope`, `userIds` |
| `group.required_changed` (new) | the group | `{from, scope, inScope?, userIds?, listAdded?, listRemoved?, added}` | `from`, `scope`, `userIds`, `listAdded`, `listRemoved` |
| `group.required_cleared` (new) | the group | `{from}` | `from` |
| `group.member_added` (changed) | the group | gains `via: "requirement"` for automatic additions | `userId`, `role` (as before) |

### Web

**Admin › Groups** (`routes/admin-groups.tsx`, `groups-admin/`, `lib/groupsAdmin.ts`):
- **Filter:** a `Checkbox` "Required" after "Without an admin" (`required=true` in the address), cleared by "Clear filters".
- **Badge** in the Name cell, after Company and Sample: "Required" (everyone, and hidden rows) or "Required for 12 people" (`Badge`, neutral, as the others).
- **Row menu**, from `viewer`: **Make required…** (`canRequire`, not required), **Edit requirement…** (`canRequire`, required), **Stop requiring…** (`canStopRequiring`, required). Archive is offered only when `viewer.canArchive`, which the server turns off while required.
- **The requirement dialog** (`groups-admin/RequirementDialog.tsx`, S2 `Dialog`): title "Make Design required" or "Change who Design is required for"; a `RadioGroup` "Required for" with **Everyone** ("Everyone in your organisation, and everyone who joins later") and **Chosen people** ("Only the people you choose"); with Chosen people, the shared `PeoplePicker` ("Find people", "Required people", at most 500), prefilled from `GET …/requirement` when editing. Under them, the preview: "42 people will be added to Design." / "Everyone it covers is in Design already." / "Choose the people it's required for." (a paragraph with `role="status"`, a polite live region, refreshed 300ms after the choice settles). The consequences, as help text: "People it's required for can't leave Design. If you stop requiring it, they stay in it and can leave." and, when editing a list, "People you take off the list stay in Design and can leave if they want." (from everyone to a list: "People you don't choose stay in it and can leave if they want."). Then "Make required" / "Save" (accent) and "Cancel"; with Chosen people and nobody chosen, the picker says "Choose at least one person." Failures show in an `InlineAlert` that takes focus.
- **Stop requiring…:** an `AlertDialog` (confirmation): "Stop requiring Design?" / "Its members stay in it, and anyone can leave if they want." → "Stop requiring". For a hidden row: "Stop requiring this secret group?" / "You're not in it. Its members stay in it, and anyone can leave if they want."
- **Outcomes** are toasts: "Design is now required for everyone. 42 people were added.", "Design is now required for 12 people" (setting and changing alike: the toast says where it stands now), "Design is no longer required" ("The secret group is no longer required" for a hidden row); refusals show in the dialog with the server's reason, and a failed stop is a toast with "Try again" only when Beacon couldn't be reached (`tryAgain`).

**Group page** (`groups/GroupHeader.tsx`): when `viewer.isRequired`, the group menu keeps "Leave group…" but **unavailable** (S2 `UnavailableMenuItemTrigger` with a `ContextualHelpPopover`: "Required group" / "Your organisation requires you to be in Design. You can leave once an owner or admin stops requiring it."). Archiving a required group from the group page isn't offered (`viewer.canArchive` is false), and a refusal says why.

**Members** (`groups/MembersPanel.tsx`, `lib/groups.ts`): for readers who manage members, required members get "Required" in their row (`Badge`, neutral, beside the role), and "Remove from group…" is unavailable with the reason ("Required member" / "The organisation requires Ada Lovelace to be in Design. An owner or admin can stop requiring it."). `lib/groups.ts`'s `memberRemoval` answers `available`, `required` (offered as unavailable) or `none`; `canRemoveMember` is `false` for required members.

**Audit log** (`lib/auditLog.ts`): labels for the three actions and `via: "requirement"`.

**Notifications:** `required_group_added` joins core's `NotificationKind`, `NOTIFICATION_KINDS` and `NOTIFICATION_ACTIONS` ("added you to the required group"), and the realtime package's kind; the web list renders it with the others (`notificationItem.ts`: it opens the group, as `group_admin_appointed` does).

### Mobile

- `required_group` joins `KNOWN_CODES` (`apps/mobile/src/lib/api.ts`), so a refused leave or removal shows the server's message.
- The group page's Leave already follows `viewer.canLeave`, which the server turns off. `canRemoveMember` (`apps/mobile/src/lib/groups.ts`) is `false` for members with `isRequired`.
- The `required_group_added` notification reads and opens as every group notification does (core's `NOTIFICATION_ACTIONS` and `notificationDestination`); `lib/notifications.test.ts` checks its row and route.

### Spectrum

- **S2 components used:** `Dialog`, `DialogContainer`, `AlertDialog`, `RadioGroup`/`Radio`, `Checkbox`, `Badge`, `InlineAlert`, `ActionMenu`/`MenuItem`, `UnavailableMenuItemTrigger` with `ContextualHelpPopover` (their first use in Beacon), `Heading`, `Content`, `Button`, `ButtonGroup`, `Toast` (through `lib/toast`), and Aston's `PeoplePicker` (composed of S2 `SearchField`, `ListView`, `TagGroup`).
- **Considered, not used:** a `Picker` for the scope (two options with descriptions read better as radios, and the choice changes what follows, §3.4); `SegmentedControl` (no descriptions); a `Switch` "Required" in the row (a requirement needs its scope chosen; a switch would act at once); `StatusLight` for "Required" (it isn't a status that changes by itself; a badge labels, as Company and Sample do); a `TableView` column "Required" (the table is already wide on narrow screens; a badge in the Name cell reads with the name); hiding Leave and Remove (the playbook's rule: explain an unavailable action with `UnavailableMenuItemTrigger` rather than hide it, §4.11); `ComboBox` for the people (it picks one, §3.4; the people picker is the shared pick-several block).
- **Custom pieces:** none.
- **Style macro trap:** `color` after `font` in every style object.
- **Copy** follows Spectrum's rules: sentence case, no full stop on short phrases, confirmations as questions naming the group, buttons repeating the verb ("Make required", "Stop requiring").

### Accessibility

- The dialog's radio group is labelled; choosing "Chosen people" reveals the picker after it (focus stays on the radio); the preview line is a polite live region, so screen readers hear "42 people will be added to Design." once it settles, not on every keystroke.
- Unavailable menu items are reachable by keyboard and open their help on Enter, as S2 builds them; the "Required" badges are text.
- Dialogs take focus and return it; errors in a dialog are an `InlineAlert` that takes focus; toasts announce outcomes.

### Performance

Setting "everyone" is one `insert … select` over the active people (the `users` table, 3,000 rows), one `update` of their pending requests, one outbox insert of their events (`unnest`), one `insert … select` of their notifications (`unnest`) with one outbox insert of those events, and one audit entry: a few statements whatever the size. Measured by `requiring_everyone_of_3000_people` (ignored; `cargo test -p beacon-server --test required_groups -- --ignored --nocapture`), 3,000 active people, on the Mac, end to end over HTTP: the preview **19–22 ms** (debug), **10–11 ms** (release); requiring everyone (2,999 people added, 2,999 `membership.changed` events, 2,998 notifications and their events, one audit entry) **138–152 ms** (debug, two runs; 75–86 ms before the notifications) and **111–114 ms** (release, three runs). Leaving and the group page add two `exists` lookups on primary keys; the member list one per row, on `group_required_people`'s primary key; the console one grouped count per page (only for the lists of groups the caller can see).

---

## Tests

**Rust, policy (unit):** `require_group` across privacy × membership × org role × company × archived; `stop_requiring`; `required_for` (every scope × on the list × sample group × sample person; never across the sample line); `stay_in_required_group` and `archive_required_group`; `Denied::RequiredGroup` answers `409 required_group`.

**Rust, over HTTP against Postgres (`crates/server/tests/required_groups.rs`):**
- **Setting:** everyone adds every active real person, not deactivated, invited or sample people, as members, keeping existing roles; a list adds only its people; `added` and the preview agree (and the preview changes nothing); replacing everyone with a list keeps memberships; replacing a list drops nobody; repeating changes nothing and writes nothing; pending requests of people added are approved; each person added gets `membership.changed`; secret groups can be required and the people added see them.
- **Refusals:** members `403` (before anything), signed out `401`; unknown and malformed group `404`; hidden rows `404` for set, edit, preview and reading, **answered while the test holds the group's row** (before the lock); company `409 company_group`; archived `409 group_archived`; `userIds` missing, empty, over 500, given with everyone, naming someone invited, deactivated and not on the list, or someone across the sample line: `422`, each named; 500 different people with repeats are accepted, 501 are refused; a sample group's list takes sample people and refuses real ones; a deactivated person already on the list stays on it; rate limited.
- **Staying in:** a required member's leave `409 required_group`, a group admin's removal `409`, a moderator's `409`; demoting them works; the last admin who is required gets `required_group`; after stopping, or taking them off the list, they leave; `viewer.isRequired` and `canLeave`; members' `isRequired` for managers and `null` for others; archiving a required group `409 required_group` (group page and console), unarchived groups only.
- **Stopping:** clears the requirement, keeps memberships, audited; not required: no change, no entry; a hidden row can be stopped, and a hidden row that isn't required is answered before the lock.
- **Activation** (the table above): accepting an invite joins real groups required for everyone, never a sample group; an invite without a person likewise; an imported person joins when they accept; reactivation joins groups required for everyone and lists they're on, with `via: "requirement"` entries naming the reactivating admin; deactivated and invited people aren't added by setting; sample data never joins a real group required for everyone.
- **Races** (each queues requests behind a lock the test holds, then lets go): a requirement set while someone leaves (both orders: the leave first is undone, the leave second is `409`); set while someone is deactivated (both orders: added then deactivated, or not added); **an invite accepted while "everyone" is being set** (the test holds the required-groups lock and queues the setting and the acceptance behind it, in both orders, then lets go: the new person is a member either way); two admins setting different scopes at once (one wins, memberships from both stay, `required_set` then `required_changed`); the caller demoted while their setting or stopping waited (`403`, nothing changed). The acceptance race is tested through the lock itself: without it, nothing queues, and the one interleaving it prevents (each transaction reading before the other commits) can't be forced from outside, so the module's comment and decision 6 carry the argument.
- **Audit log:** `Action::ALL`, the hidden-group allowlist for the new actions (counts dropped, who kept), filters know them.
- **Contract:** OpenAPI drift; `packages/api`; `groups.contract.ts`; `ApiErrorCode`; `AUDIT_ACTIONS`.
- **Telling them:** everyone a requirement adds is told, naming whoever set it, and nobody else (not members already, not whoever set it, not sample people); the notification lists, counts as unread and sends `notification.created`; a change that adds nobody tells nobody; people who join later (invite, reactivation) are told who required it.
- **Deleted groups:** setting, previewing, reading and stopping a deleted group's requirement, and leaving it, are `404`; its requirement stays, and its row says so with no actions but Restore; nobody joins it meanwhile; restoring it adds, tells and audits whoever became active meanwhile; restoring a group that isn't required adds nobody.
- **Performance:** `requiring_everyone_of_3000_people` (ignored): 3,000 active people, require everyone, time the request and check one audit entry, 2,999 membership events and 2,998 notifications with their events.

**TypeScript (Vitest):** `lib/groupsAdmin.ts` (the `required` filter in the address, menu actions from `viewer`, API calls, labels); the page (badge text, the filter, each menu item only as `viewer` allows); the requirement dialog (radios, the picker prefilled when editing, the preview text and its live region, the consequences copy, saving each scope, refusals in the alert); Stop requiring (both confirmations); `GroupHeader` (Leave unavailable with its help when required); `MembersPanel` (badge and unavailable Remove for managers, nothing for others); `lib/auditLog.ts` labels; mobile `canRemoveMember` and `KNOWN_CODES`.

---

## Tasks (TDD)

1. Plan (this file) and the board.
2. Migration 0021; policy rules and their tests; `Denied::RequiredGroup` and `required_group`.
3. `required_groups.rs`: reading, preview, set, stop; audit actions; routes; OpenAPI.
4. Staying in: leave, remove, archive; `viewer.isRequired`; members' `isRequired`.
5. Activation hooks: accept, reactivate; the required-groups lock; race tests.
6. Admin › Groups rows and the `required` filter.
7. Contract: `openapi_drift`, `packages/api`, `packages/core` types and contract checks.
8. Web: console (filter, badge, menu, dialogs), group page, members, audit labels.
9. Mobile: `KNOWN_CODES`, `canRemoveMember`.
10. Changelog; the full gate; the board ("Ready for review").
11. Security review fixes: a requirement never crosses the sample line; the 500 cap counts different people. **Done.**
12. Fomalhaut part 2 merged (0.0.45): the new rules refuse deleted groups (the table test), a deleted group's requirement stays inert, restoring catches up (`restored`). **Done.**
13. The `required_group_added` notification: kind and constraints widened in 0021 (unreleased), `set_by`, one statement for everyone a requirement, an activation or a restore adds, rendered by core's wording on web and mobile. **Done.**

## Follow-ups

- **Departments and locations as scopes** ("everyone in Sales", following the directory as people move), on Canopus's facets: a third scope whose people are computed, with a hook where profiles change department or location.
- **Default groups** (joined automatically, free to leave), if the owner wants them.
- **The comms admin role** (research §4) gets `require_group` and `stop_requiring` when granular roles arrive.
- **Telling existing members live** that a group became required (their Leave disappears on their next load today): a `membership.changed` to each person in scope who was a member already, if it's worth 3,000 events.
- **Dubhe** (directory sync, post-MVP) calls `required_groups::join_required` wherever it creates or reactivates people.
- **Warn before deactivating** the last person on a list? Not needed: lists keep deactivated people.
