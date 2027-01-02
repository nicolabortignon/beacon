# Peacock: owners and admins see every group, secret ones included

> **For Claude:** queue item 36 (Martin said yes, 2027-01-02 15:55 UTC; he may rename it). Aston leads it and writes this plan; Martin's agents build part 2 (the server) and Aston reviews it; Aston builds parts 1, 3 and 4. Test-first (superpowers:test-driven-development): Rust integration tests against the shared dev Postgres (`#[sqlx::test]`), Vitest on web and mobile. Builds and tests stay modest (`CARGO_BUILD_JOBS=4`, `RUST_TEST_THREADS=4`, Vitest `--maxWorkers=4`).

**Goal:** an organisation's owners and admins see every live group as its members do, secret groups included, without joining: its name, description, members, posts, comments, polls and attachments. They can join a secret group straight away; joining is audited and the group's members are told who joined. Until they join they read and don't take part.

**The owner's decision (2027-01-02), verbatim:** "an admin should always see all groups (even the one marked as secret". Asked how far: **"See everything"** (as a member sees it, without joining), and **"Yes, and it's recorded"** (a Join button for owners and admins on a secret group's page; joining is written to the audit log, and the group's members see who joined).

**This reverses a rule on purpose.** Until now secret groups were private to their members, organisation admins included (design doc §6 safeguards; `docs/research/workplace-features.md` §4, principle 4 "Private stays private"; Fomalhaut decision 2; Gacrux decision 3). Peacock makes them private to their members **and the organisation's owners and admins**.

**Not in this feature:**
- **Chats.** Private and group chats stay readable by their members only; no organisation role reads them (Arcturus). Group chats aren't groups.
- **A compliance flow** (F66). (Reading a *secret* group as an owner or admin **is** audited: the owner's answer to open question 5, "Reading a secret group is audited" below.)
- **The home feed**, "your groups", unread counts and member counts: unchanged (rule 6).
- **Dropping the contract fields that only hidden rows used** (`AdminGroup.isHidden` and friends, place `secret_group`): kept, never sent to owners and admins, removed after parts 3 and 4 (Follow-ups).

---

## The rule (`crates/server/src/policy.rs`)

1. **Who.** Organisation **owners and admins** (`OrgRole::Owner | OrgRole::Admin`), named in one new function, `policy::reads_every_group(org_role)`, so a later compliance or comms role joins it in one place. **Not moderators:** Beacon has no organisation moderator role (`OrgRole` is owner, admin, member); group admins and moderators are members of their own groups, and Eltanin's `moderation_scope` is unchanged. Sample people can't sign in; deactivated people have no session.
2. **What they see: everything a member sees, in every live group.** `hidden_by_privacy` becomes "a secret group they aren't in, **unless they read every group**", so `see_group` passes. `read_posts` becomes `open || member || reads_every_group`. **Closed groups too** (open question 1): otherwise a secret group would be more readable to admins than a closed one. Everything built on those two rules follows without its own change: `read_engagement`, `receive_group_events`, `track_post` (save, follow, mute), `view_counts`, `report_post`/`report_comment`, `cancel_request`, `notify`, `show_notification`, `show_group_notification`, `see_case_group`, media of post attachments.
3. **What needs joining: everything that takes part.** Posting, commenting, reacting, voting, closing polls, editing settings, managing members, roles, pinning, deleting others' posts, seeing who has seen a post: each rule already asks for membership or a group role after `see_group`, so an admin outside now gets **`403` with the rule's reason** ("Join the group to post in it.", "Only the group's members can comment.") where a hidden group answered `404`. Plain members outside a secret group still get `404` everywhere.
   - *Why reading yes, acting no:* the owner said "see everything" and asked for joining to be recorded. If admins could comment or vote from outside, the recorded join would be pointless and members would meet an outsider's words in a group they were told was theirs.
4. **Treated as everyone is in an open group they aren't in.** That one sentence decides the edges: they can save, follow and mute posts; they're notified of what they follow and of mentions (open question 2); their views count in "Seen by" (open question 4); they can report posts and comments.
5. **Joining.** `joins_as_org_admin` widens from closed groups to **closed and secret** groups (`privacy != Open`), so `join` lets owners and admins into a secret group straight away, not archived ones (`409 group_archived`), as Kochab lets them into closed ones. `request_to_join` is unchanged (closed groups only). Leaving works as for anyone, and isn't audited, as today; they keep reading afterwards.
6. **Home feed and lists stay "groups you're in".** `GET /feed`, `GET /groups?scope=mine`, unread counts and `memberCount` go by membership, unchanged. *Why:* a home feed carrying every secret group's posts would bury the groups an admin belongs to, blur the line between seeing and taking part, and put every confidential post in front of every admin by default; reading a secret group is a deliberate act (open the group, or find it in Discover or search). The web's live "new posts" notice already filters by `mine` (`apps/web/src/live/routing.ts:150`).
7. **Deleted groups: unchanged.** Nobody sees a deleted group outside the console and the audit log (`sql_group_live!`).
8. **The console and the audit log stop having hidden rows.** Every reader of either is an owner or admin, so `hidden_by_privacy` is always false for them: secret groups are listed by name with member counts and last posts, matched by search, sorted with the rest; every console action works on them as on any group (privacy, delete by typed name, require, appoint by name, restore; open question 7). The hidden-row branches in `appoint_group_admin` (`:499`), `delete_group` (`:546`), `restore_group` (`:564`) and `required_groups::stop` become unreachable and go. *(Built: `groups_admin::peek` stays, since its `hidden` still refuses a deleted group before the lock; for its readers it now means only that. The test `every_overseer_reads_every_group` pins the invariant the removed branches relied on.)*

## Privacy and safety

- **A deliberate reduction of secret groups' privacy**, by the owner's decision of 2027-01-02. Recorded in the design doc's §6 by part 2 (see "Docs the server part changes").
- **Existing members were promised "only members".** The web says "Only members can find the group, see who's in it and read its posts."; mobile and the composer's audience line say the same. They learn of the change from: the new words (part 1, before the rule changes, so no release overstates privacy); the changelog (in the app at `/changelog`), whose part 2 entry says it plainly; and, if the owner wants it, a one-time notice in each existing secret group (open question 6, default no).
- **No release overstates privacy.** Words that promise members privacy change in part 1, **before** the rule (for the short gap they over-disclose, which harms nobody). Words that warn admins they'll lose sight of a group (the console's "you won't see its name or posts any more", leave dialogs) change in parts 3 and 4, **after** it (for the gap they over-warn).
- **What stays private:** chats; deleted groups; secret groups from plain members. **What's recorded:** every join as an owner or admin (`group.joined_as_org_admin`), told to the group's members; and every time an owner or admin opens a secret group they aren't in (`group.read_as_org_admin`, open question 5); their views also count in "Seen by" (open question 4). Closed groups' reads aren't audited.
- **A mobile build that never updates** keeps the old words; nothing on the server can change them.

---

## Every place that changes (part 2, the server)

**Rule functions** (`policy.rs`): add `reads_every_group` (beside `can_oversee_groups`, `:489`); change `hidden_by_privacy` (`:403–408`), `read_posts` (`:420–427`, and its reason), `joins_as_org_admin` (`:694–700`); delete the unreachable hidden-row branches (rule 8); rewrite the doc comments that state the old rule: `:39–40`, `:262–265`, `:273`, `:385–394`, `:420`, `:475–482` (the console's block comment), `:486–498`, `:527–563`, `:579–585`, `:597–601`, `:694–697`, `:980–995`, `:1317–1318`, `:1441–1443`.

**SQL twins** (`policy.rs:1323–1449`). The predicates know the reader's membership (`vm`) but not their organisation role, so each gains one argument, `$reads_all`, an SQL boolean: a bound parameter (`"$7"`, bound to `policy::reads_every_group(auth.user.org_role)`) in queries for the caller, or the new `sql_reads_every_group!("u")` (`(u.org_role in ('owner', 'admin'))`) in queries over recipients.

| Macro | Becomes | Used by (file:line) |
|---|---|---|
| `sql_privacy_shows_group!($reads_all)` | `(g.privacy <> 'secret' or vm.user_id is not null or (g.privacy = 'secret' and $reads_all))` (built null-safe: a group that no longer exists stays hidden, so the audit log keeps stripping gone groups' entries) | console `groups_admin.rs:313, 332, 360, 366` (`LIST_SQL`, `sort_name!`); audit log `audit_log.rs:452, 459` |
| `sql_can_see_group!($reads_all)` | as today, with the above | `groups/mod.rs:435` (`visible_summaries`, search's loader); search `search/mod.rs:1073, 1115`; `sql_notification_visible!` |
| `sql_can_read_posts!($reads_all)` | `(live and (g.privacy = 'open' or vm.user_id is not null or (g.privacy <> 'open' and $reads_all)))` (null-safe, as above) | hashtag feed `feed.rs:309`; hashtag counts `hashtags.rs:71`; saved `post_settings.rs:515, 530`; search posts and comments `search/mod.rs:788, 811, 868, 941, 960`; announcements `announcements.rs:891, 934` (company group, open: no change in effect) |
| `sql_notify!($actor)` | built without a new argument: it always asks about the recipient `u`, so it passes `sql_reads_every_group!("u")` itself | writing notifications `notifications.rs:336` |
| `sql_notification_visible!($reads_all)`, `sql_content_readable!($reads_all)` | pass it on; built with `sql_reads_every_group!("nr")`, the recipient's row joined into `notification_sources!` (`join users nr on nr.id = n.recipient_id`), so a recipient demoted since sees their notifications hide at once | the list and unread counts `notifications.rs:282`; moderation outcome links `notifications.rs:891–894` |

**Read paths that follow the Rust rules with no change of their own** (each gets a test, below): the group page, settings and members (`groups::visible`, `lock_visible`, `groups/mod.rs:473–503`); the group feed (`feed.rs:222`); a post and its engagement (`posts.rs:237`, `engagement.rs:155`); media of post attachments (`media/serve.rs:246`, still `private, immutable`); realtime delivery (`realtime/dispatch.rs:538–560`: owners and admins receive every live group's events, as everyone already receives open groups'; an admin with a secret group open sees it live); moderation (`moderation/queue.rs:427–436`: cases name the group, place `group` not `secret_group`; `:723`: their items open).

**Lists with their own SQL:**
- **Discover** (`groups/mod.rs:723`): `g.privacy in ('open', 'closed')` → `(g.privacy in ('open', 'closed') or $7)`, bound to `reads_every_group`. Secret groups appear to owners and admins, marked by their `privacy` (the web already shows "Secret · 8 members"). Doc comments `:600–605`, `:646–652`.
- **Home feed** (`feed.rs:89–118`) and **your groups** (`groups/mod.rs:670–694`): unchanged (membership joins).
- **The console** (`groups_admin.rs`): no hidden rows for its readers (rule 8); `isHidden` is always `false`, `name`, `memberCount` and `lastPostAt` always given. Module doc `:1–33` and the field docs `:99, 107, 184, 198, 227, 288, 657, 729, 833, 848, 955, 1080, 1095, 1157–1184` rewritten. `LIST_SQL`'s `hidden` sort key stays (always false) until the contract cleanup.
- **The audit log** (`audit_log.rs`): secret groups' entries are labelled and keep all their details for owners and admins. `kept_for_hidden_group` now applies only to groups that no longer exist (removed sample groups), as `coalesce(…, true)` already does; module doc `:7–14` and `:310, 351–356`.
- **Required groups** (`required_groups.rs`): owners and admins may require a secret group they aren't in (open question 7); docs `:6, 522, 564, 611, 626, 699`.

**Other doc comments and OpenAPI descriptions that state the old rule:** `groups/mod.rs:4–5`, `groups/members.rs` (join's description: secret groups for owners and admins), `feed.rs:143, 210` (`403`: "a closed group the caller isn’t in" → "…and isn’t an owner or admin of the organisation"), `posts.rs:231, 1141, 1155`, `search/mod.rs:454`, `hashtags.rs:2`, `notifications.rs:162`, `moderation/queue.rs:427–436`.

### Joining a secret group

`POST /groups/{id}/join` (`groups/members.rs:150–245`), unchanged in shape. An owner or admin who isn't a member of a secret (or closed) group joins as a member straight away:
- **Concurrency as today:** `lock_visible`, then `users::current_role_held` under the group's lock. Someone demoted while waiting is checked with their new role: for a secret group that's `404` and nothing is written.
- **Audited** in the same transaction: `group.joined_as_org_admin`, details `{orgRole, role, requestId, privacy}`, **`privacy` new** (`"closed"` or `"secret"`; `requestId` is always `null` for secret groups, which take no requests). `kept_for_hidden_group` lists `privacy`.
- **Members are told (secret groups only; open question 3):** a new notification kind about the group itself, **`org_admin_joined`**, to every active, non-sample member but the joiner, in one `insert … select` (`notifications::org_admin_joined`, as Gacrux's `required_group_added`), then one `notification.created` each. Its actor is the joiner; it opens the group; it shows while the recipient can see the group (`show_group_notification`). The member list shows them as any member (`GET /groups/{id}/members`).
  - *Why a notification:* joining an open group today shows members nothing but the member list (sorted by role then name, so a newcomer is easy to miss), and Beacon's feeds have no system lines (Bellatrix decided the same for chats). The group-level notification already exists for `group_admin_appointed` and `required_group_added`; released apps render an unknown kind with core's fallback ("**Ana** was active in **Board**") and open the group (`notificationDestination` with no post), so part 2 breaks nothing before parts 3 and 4 word it.
- Repeating it as a member changes nothing (`200`, no entry, no notification). A leave then a rejoin is a new entry and a new notification; `limit_membership` bounds the churn.
- **Joining through a requirement is a join too** (Martin's security review of part 2, decided 2027-01-02). An admin could otherwise put themselves on a secret group's requirement (or require it for everyone) and become a member quietly, and stay one after stopping it. So whenever a requirement adds an owner or admin to a **secret** group (setting it, `PUT /admin/groups/{id}/requirement`; someone required becoming active, `join_required`; a required group restored, `restored`), that addition is audited as `group.joined_as_org_admin` with `via: "requirement"` (actor: who joined; the IP only when they set it themselves) and told to the group's members (`org_admin_joined`), exactly as joining by themselves is (`required_groups::record_org_admin_joins`). Requirements keep working as before; closed groups stay quiet, as their joins are. `via` is in the audit log's allowlist.

### Docs the server part changes

- **Design doc** `docs/plans/2026-12-30-beacon-design.md` §6 Safeguards (line 182): "admins can't read private chats or secret groups except through an audited compliance flow" → "admins can't read private chats except through an audited compliance flow; organisation owners and admins read every group, secret ones included, and joining a secret group is audited and told to its members (the owner, 2027-01-02; Peacock)". Martin adds queue row 36 and fixes the "next free name" line (still says Miaplacidus).
- **Research** (a dated note, not a rewrite): `docs/research/workplace-features.md` §4 permission matrix row "Read private chats / secret groups (audited)" (line 238) and principle 4 (line 248); `docs/research/backend-stack.md` lines 621, 628 and the property-test invariant at 732 ("no non-member ever sees a secret group's post" → "…but the organisation's owners and admins").
- Older plans (Fomalhaut, Gacrux, Capella, Elnath) stay as written: they record what was decided then.

---

## Contracts

| Method and path | Change |
|---|---|
| `GET /groups/{id}`, `/members`, `/posts`; `GET /posts/{id}…` (comments, reactions, poll, voters); `GET /media/{id}/{variant}` | owners and admins outside a closed or secret group read them (`200`, not `403`/`404`); acting answers `403` with the reason |
| `GET /groups?scope=discover` | secret groups included for owners and admins |
| `POST /groups/{id}/join` | owners and admins join secret groups; audited with `privacy`; members get `org_admin_joined` |
| `GET /groups/{id}` | `viewer.canJoin` is `true` for owners and admins outside a secret group (docs of `GroupViewer.canJoin`, `groups/mod.rs:204–208`) |
| `GET /search`, `/search/typeahead`, `GET /hashtags…`, `GET /me/saved` | include secret groups, and closed and secret groups' posts and comments, for owners and admins |
| `GET /admin/groups…` | no hidden rows for owners and admins: `isHidden: false`, names and counts given |
| `GET /admin/audit` | secret groups' entries labelled, details whole |
| `GET /moderation/cases…` | place `group` with the name where it was `secret_group` |
| `GET /me/notifications`; event `notification.created` | new kind `org_admin_joined` (group-level: `postId`, `commentId`, `excerpt` null) |

- **No new endpoint, no new error code** (mobile's `KNOWN_CODES` unchanged), no new event type.
- **Types:** `NotificationKind` gains `org_admin_joined` (Rust `notifications.rs:65–125`, `packages/core/src/notifications.ts` with `NOTIFICATION_KINDS` and `NOTIFICATION_ACTIONS`: "used their admin rights to join", `packages/realtime/src/events.ts`). Doc comments in `packages/core/src/groups.ts:243–249, 299` and `auditLog.ts:142` say hidden rows no longer reach owners and admins. Then `UPDATE_CONTRACTS=1 cargo test -p beacon-server --test openapi_drift` and regenerate `packages/api`.
- **Migration `0038_org_admin_joined.sql`** (built; the next free number at the time): `notifications_kind_check` and `notifications_group_kind_check` (last set in `0023`/`0021`) widened with `'org_admin_joined'`. **Rolling back** by hand: `delete from notifications where kind = 'org_admin_joined';`, the two checks as before, then the `_sqlx_migrations` row. Nothing else in the schema changes. An older binary refuses a database with 0038 applied (an unknown migration), so `beaconctl rollback` past this release fails safely until those statements are run or the pre-upgrade dump is restored (`docs/ops/nas.md`, "rollback").
- **Rate limits:** unchanged (`limit_membership` for joining).

---

## Words (old → new)

"P1" ships in part 1, before the rule; "P3"/"P4" in the web or mobile part, after it.

| Where | Old | New | Part |
|---|---|---|---|
| Web `groups/privacy.tsx:16` (create group, settings, About, console's privacy dialog) | Closed: "Anyone can find the group and see who’s in it. Only members read its posts." | "Anyone can find the group and see who’s in it. Only members and the organisation’s owners and admins read its posts." | P1 |
| Web `groups/privacy.tsx:17` | Secret: "Only members can find the group, see who’s in it and read its posts." | "Only members and the organisation’s owners and admins can find the group, see who’s in it and read its posts." | P1 |
| Web composer `audienceOf` (`privacy.tsx:50–51`) | "Only members of Board can see this post." / "Only members of Board, a secret group, can see this post." | "Only members of Board and your organisation’s owners and admins can see this post." / "Board is secret: only its members and your organisation’s owners and admins can see this post." | P1 |
| Web group feed 403 heading (`routes/group.tsx:177`) | "Only members can see posts in Board" | "You need to be a member to see posts in Board" | P1 |
| Mobile `lib/groups.ts:32` | Closed: "…Only members can read its posts, and people ask to join." | "…Only members and your organisation’s owners and admins can read its posts, and people ask to join." | P1 |
| Mobile `lib/groups.ts:34` | Secret: "Only members can find the group and read its posts. People join when a group admin or moderator adds them." | "Only members and your organisation’s owners and admins can find the group and read its posts. People join when a group admin or moderator adds them." | P1 |
| Mobile `audienceLine` (`lib/groups.ts:76–78`) | "Only members of ‘Board’ can see this post." / "…can see this post or find the group." | "Only members of ‘Board’ and your organisation’s owners and admins can see this post." / "Only members of ‘Board’ and your organisation’s owners and admins can see this post or find the group." | P1 |
| Mobile group page (`app/groups/[id]/index.tsx:574`), post page (`app/posts/[id].tsx:176`) | "Only members can read these posts" / "Only members can read this post", "It’s in a group whose posts are for members only." | "You need to be a member to read these posts" / "…to read this post", "Ask to join the group to read it." | P1 |
| Web console privacy dialog (`GroupActions.tsx:350–356`) | "You’re not in Board. Once it’s secret, you won’t see its name or posts any more, here or anywhere." | removed | P3 |
| Web console hidden rows (`lib/groupsAdmin.ts:54`, `admin-groups.tsx:339, 412`, `GroupActions.tsx:77, 272–300, 471–494`, `RequirementDialog.tsx:244–256`) | "Secret group you’re not in", "Hidden", "Appoint an admin for this secret group?", "Stop requiring this secret group?", … | removed (rows are named) | P3 |
| Web leave dialog (`GroupHeader.tsx:266–277`), owner or admin, closed or secret | "You’ll stop seeing its posts. You can join again at any time." (secret: "…To come back, ask to join or be added again.") | "Its posts will stop appearing in your feed. As an owner or admin you can still open it and join again at any time." | P3 |
| Web leave dialog, member of a secret group | "You’ll stop seeing its posts. To come back, ask to join or be added again." (nobody asks to join a secret group) | "You’ll stop seeing it. To come back, someone will need to add you." | P3 |
| Web join confirmation (new) | — | title "Join Board?"; "Board is a secret group. Its members will be told you joined, and it’s recorded in the audit log." → "Join" / "Cancel" | P3 |
| Web outsider notice (new, group page) | — | heading "You’re not in Board"; "As an organisation owner or admin you can read it. Join to post, comment, react or vote." (+ " Its members will be told." for secret groups) | P3 |
| Mobile `leaveGroupMessage` (`lib/groups.ts:164–176`), owner or admin | closed: "…You can join again at any time."; secret: "…and you won’t be able to find it. To come back, someone will need to add you." | "Its posts will leave your feed. You can still open it and join again at any time." | P4 |
| Mobile discover empty (`app/(tabs)/groups.tsx:166`), owner or admin | "You’re in every open and closed group. Secret groups only appear once someone adds you." | "You’re in every group." (members keep the old sentence) | P4 |
| Web discover empty (`routes/groups.tsx:207`), owner or admin | "You’re in every open and closed group. Create one for something new." | "You’re in every group. Create one for something new." | P3 |
| Notification (core `NOTIFICATION_ACTIONS`) | — | "**Ana Lima** used their admin rights to join **Board**" | P2 (core), rendered P3/P4 |
| Audit label (`lib/auditLog.ts:30`) | "Joined a group as an organisation admin" | unchanged; the entry shows its `privacy` ("Secret group") | P3 |

Unchanged and still true: the group page's 404 ("It may not exist, or it’s a secret group you’re not in.", shown only to people who can't see it), "Only members of Board can comment.", chat's wording.

---

## Web (part 3) and mobile (part 4)

- **Join confirmation** for an owner or admin joining a **secret** group: S2 `AlertDialog` (`variant="confirmation"`) before `groupsApi.join` (web `GroupHeader.tsx:231`; mobile the header's join through `membershipAction`, with the confirmation Leave group already uses). Closed groups join without it, as Kochab does (no one is told).
- **Outsider notice** on the group page, for owners and admins outside a closed or secret group (`viewerRole === null && privacy !== 'open' && isAdminRole(me.orgRole)`): S2 `InlineAlert variant="neutral"` above the feed (web), the kit's `InlineAlert` (mobile). Not a live region; read in page order.
- **Still readable after leaving:** `forgetGroupPosts(…, {stillReadable})` (web `GroupHeader.tsx:117`, `live/routing.ts:407`) and mobile `lib/feed.ts:118` keep the posts for owners and admins.
- **Console** (web only): hidden-row code and fixtures go (`test/groupsAdminFixtures.ts:51`, `test/auditFixtures.ts:84`); `isHidden` is no longer read.
- **Notifications:** `org_admin_joined` renders with core's words and opens the group (as `group_admin_appointed`), web `notifications/notificationItem.ts`, mobile `lib/notifications.ts`.
- **Spectrum:** only S2 components (`AlertDialog`, `InlineAlert`, `Button`); no custom pieces. Considered, not used: a `Badge` "Reading as admin" in the header (the notice explains what a badge can't); `ContextualHelp` on Join (the dialog says it at the moment it matters).
- **Accessibility:** the dialog takes focus and returns it to Join; the notice is text in reading order; toasts announce the outcome ("You joined Board."). Keyboard and screen reader paths checked on web and mobile; screenshots at 390, 768 and 1280 px (`node scripts/dev/screenshot.mjs`).

---

## Slices

Each part is its own branch, review and release, labelled "Peacock, part N of 4: …".

| Part | Branch | What ships | Alone because |
|---|---|---|---|
| **1: the words** (Aston) | `feature/peacock-words` | Every "P1" string above, web and mobile, with their tests | True enough before part 2 (they over-disclose), and must not come after it. Ships first, or at the latest in the same release as part 2. |
| **2: the server** (Martin's agent; Aston reviews) | `feature/peacock-server` | The rule, the SQL, discover, console, audit log, moderation, join, `org_admin_joined` and its migration, contract, `packages/api`, core and realtime types, design doc and research notes, changelog | **Not dark, and can't be:** released clients render whatever the server returns (the group page fetches its feed whatever the role; Join follows `viewer.canJoin`; the console shows a name when there is one), so owners and admins see secret groups the moment it ships. Everything already works in released apps: reading, joining (without the confirmation, as closed groups today), the new notification with the fallback wording. A dark switch would cost a setting and double tests for a window of hours. |
| **3: web** (Aston) | `feature/peacock-web` | Join confirmation, outsider notice, leave and discover copy, console without hidden rows, notification words, audit `privacy` | Needs part 2. |
| **4: mobile** (Aston) | `feature/peacock-mobile` | Join confirmation, outsider notice, leave and discover copy, notification words | Needs part 2; independent of part 3. |

---

## Tests

**Rust, policy (unit, `policy.rs` `group_tests`).** Every table run with `&EVERYONE` whose closed or secret rows differ for owners and admins splits into a `&[OrgRole::Member]` table (as today) and an `&ORG_ADMINS` table. The non-member column for owners and admins becomes: `Y` for `see_group`, `read_posts`, `receive_group_events`, `read_engagement`, `track_post`, `cancel_request`, `show_notification`, `show_group_notification`, `notify`, `view_counts`, `see_case_group` and `join` (secret, not archived; `A` archived); `F` for `post`, `comment`, `react`, `vote`, `close_poll`, `edit_group`, `manage_members`, `change_roles`, `remove_member`, `pin_post`, `delete_post` (others'), `see_seen_by`, `request_to_join`; `N` for `leave` (no membership). Renamed: `secret_groups_are_visible_to_members_only` → `…_to_members_and_org_admins`; `open_groups_are_read_by_everyone_others_by_members` → `…_by_members_and_org_admins`; `org_owners_and_admins_outside_closed_groups_join_them_as_org_admins` covers secret groups. Console: `appoint_group_admin` names anyone in a secret group; `delete_group`, `oversee_privacy`, `require_group` allow secret groups; `beacon_picks_the_new_admin_of_secret_groups_only_when_nobody_runs_them` and `hidden_by_privacy_is_a_secret_group_the_actor_isnt_in_deleted_or_not` rewritten for members only. New: `only_owners_and_admins_read_every_group` (`reads_every_group` per role) and `the_sql_for_reading_every_group_is_the_rule`. **SQL parity tests** (`the_sql_for_*_agrees_with_the_rule`, `:3971–4041`, `:4324–4500`) run for a member reader and an admin reader (`$reads_all` bound both ways, and `u.org_role` both ways for `sql_notify!`).

**Rust, over HTTP against Postgres.** `crates/server/tests/secret_groups.rs` is rewritten around two readers, a plain member outside (everything `404`, as today) and an owner and an admin outside:
- `every_endpoint_answers_404_to_members_outside` (today's test, owners and admins removed from its loop);
- `org_admins_read_a_secret_group_as_its_members_do`: group page, settings, members, feed with its pinned post, a post, comments, reactions and voters, poll results, an attachment served;
- `org_admins_outside_take_part_only_after_joining`: post, comment, react, vote, pin, settings, members, requests `403` with the reasons; after joining, `201`;
- `an_org_admin_joining_a_secret_group_is_audited_and_its_members_are_told`: the entry with `privacy: "secret"`; every active real member gets `org_admin_joined` and `notification.created`, not the joiner, not deactivated or sample members; the member list shows them; repeating changes nothing;
- `joining_a_closed_group_as_org_admin_tells_nobody` (audited with `privacy: "closed"`, no notification);
- `an_admin_demoted_while_joining_a_secret_group_gets_404` (queued behind the group's lock; nothing written);
- `lists_feeds_and_hashtags` split: members as today; owners and admins find the secret group in discover (and with `q`), its posts in hashtag feeds and counts and in saved, **not** in the home feed or `scope=mine`;
- `org_admins_keep_reading_after_leaving`.

Elsewhere: `search.rs::org_admins_find_secret_groups_posts_and_comments` (members don't); `realtime_events.rs::org_admins_hear_secret_groups_events` and `::members_outside_hear_nothing`; `notifications.rs::mentioning_an_org_admin_outside_a_secret_group_tells_them` and `::a_plain_member_outside_is_never_told`; `views.rs::an_org_admins_view_counts`; `moderation.rs::secret_groups_cases_name_the_group_to_org_admins` (place `group`, items open); `groups_admin.rs` (secret rows named, counted, matched by `q`, sorted with the rest; appoint by name; privacy; delete with the typed name; `isHidden` false); `audit_log.rs::secret_groups_entries_name_them_to_owners_and_admins` and `::gone_groups_entries_stay_stripped`; `required_groups.rs` (a secret group can be required by an admin outside; the old `404` test inverted); `group_delete.rs` (a deleted secret group's row is named); `engagement_visibility.rs`; `Action::ALL` and the allowlist with `privacy`; `openapi_drift`.

**TypeScript (Vitest).** Part 1: the strings (`groups/privacy.test`, composer audience, `routes/group.test`; mobile `lib/groups.test`, group and post screens). Part 3: the join dialog (secret only, owners and admins only), the notice (which readers see it), leave copy per role and privacy, `forgetGroupPosts` for admins, console without hidden rows, the notification row. Part 4: the same on mobile. Core: `NOTIFICATION_KINDS`/`NOTIFICATION_ACTIONS` and `notifications.contract.ts`.

## Performance

- The predicates gain `or $n` (false for members: their plans are unchanged in effect). Measure on the 3,000-person sample data with `cargo run -q -p beacon-devtools --bin sql` and `EXPLAIN ANALYZE`, for a member and an admin: discover, hashtag feed and counts, search posts and comments, the notification list. Owners and admins scan more groups, as open groups already make everyone do.
- Realtime: every owner's and admin's sockets now get closed and secret groups' events too; with a handful of admins that's small next to open groups, which reach everyone.
- Joining a secret group of 3,000 writes at most 2,999 notifications in one statement and one outbox insert (Gacrux measured 111–152 ms for the same shape). Requiring a secret group for everyone writes that once for each owner and admin it adds (a handful: a few seconds at most, in the console's request).
- Audited reads cost one small transaction per secret group on the page, for owners and admins outside it only, and nothing within the hour after the first.

## Sample data

Nothing to add. The sample secret groups ("the leadership team", and from 300 people a quiet project; `sample_data/generate.rs:737`) become readable to the real owner and admins, which is how staging shows the feature. Sample members are never notified.

## Changelog

**Part 1:**
> Peacock, part 1 of 4: clearer group privacy. Privacy descriptions now say that your organisation's owners and admins can see closed groups' posts and secret groups.

**Part 2:**
> Peacock, part 2 of 4: owners and admins see every group. Your organisation's owners and admins can now open every group, secret groups included, and read it as its members do, without joining.
>
> ### Changed
> - Secret groups are no longer hidden from the organisation's owners and admins: they can find them, see who's in them and read their posts, comments and polls. They can't post, comment, react or vote without joining. Closed groups' posts are readable by them too. Chats stay private to the people in them.
>
> ### Added
> - Owners and admins can join a secret group straight away. Joining is recorded in the audit log, and the group's members get a notification saying who joined. When an owner or admin opens a secret group they aren't in, that's recorded in the audit log too (at most once an hour for each group), and their views count in "Seen by" as anyone's do.

**Parts 3 and 4:**
> Peacock, part 3 of 4: reading groups as an owner or admin (web). A note on groups you're reading without being in them, and a confirmation before joining a secret group; Admin › Groups names every group. *(Part 4 of 4, mobile: "in the mobile app", without the console.)*

### Reading a secret group is audited (the owner, 2027-01-02)

The owner chose "Seen by and audit log": besides counting in "Seen by", an owner or admin opening a secret group they aren't in is recorded.
- **Action** `group.read_as_org_admin`, details `{orgRole, privacy: "secret"}`, target the group; the actor is the reader. Labelled "Read a secret group as an organisation admin" (`lib/auditLog.ts`, web part 3; mobile has no audit log).
- **When:** the reads that open the group or something in it, for an owner or admin who isn't a member of a **secret** group: `GET /groups/{id}` (the group page), `GET /groups/{id}/posts` (its feed) and `GET /posts/{id}` or a comment thread of a post in it (a direct link; built as `GET /posts/{id}/comments` and `GET /comments/{id}/replies`). The rule is `policy::audit_reading`. Not search results, not notifications, not the console or the audit log itself, not closed groups.
  - **Also** (Martin's security review, decided 2027-01-02 in the owner's name): **`GET /hashtags/{tag}/posts` and `GET /me/saved-posts`**, which answer whole posts, record each secret group on the page once (every page counts, within the hour's one entry: `groups::audit_page_reading`), and **`GET /groups/{id}/members`**, since who's in a secret group is part of reading it. Search stays unaudited: it answers snippets, and opening a result is an audited read.
  - **Not audited, on purpose:** the reactor and voter lists, `GET /media/…` (attachments), reactions and polls of a post, and saving or following one: each needs a post's or file's ID, which only an audited read (or search's snippet, whose opening is audited) gives.
- **At most one entry per person and group an hour** (Aston's reading of "each time an admin opens"): refetches, pagination, live updates and focus refetches within the hour add nothing, so the log says who looked and when without flooding. The check and the insert are one statement (`insert … where not exists (… created_at > statement_timestamp() - make_interval(secs => 3600))`, `audit::record_unless_recent`, the window `audit::READ_AUDIT_WINDOW_SECONDS`). *(Built: alone, that statement lets two tabs at once both insert under read committed, since neither sees the other's uncommitted row; so it runs after a transaction-scoped advisory lock on the person, action and group, and two tabs at once write one entry, tested.)*
- **Written outside the read's transaction** (a failed audit write mustn't fail the read, and the read stays read-only); logged as a warning if it fails. Joining afterwards is audited separately, as above.
- **Tests:** `reading_a_secret_group_as_org_admin_is_audited_once_an_hour` (group page, feed, a post link, its comments, a thread and the member list each count; a second read in the hour writes nothing; after the hour (clock moved in SQL) a new one; two at once write one), `members_and_closed_groups_reads_are_not_audited`, `search_results_arent_audited_but_hashtag_feeds_saved_and_member_lists_are` (one entry per secret group on a hashtag page, none for the closed one; saving alone writes nothing), and the contract test for the new action in `@beacon/core` `AUDIT_ACTIONS`.

### Decisions while building part 2 (Martin's agent, 2027-01-02)

Where the plan left something open or didn't foresee it:
- **Question 3 is a rule:** `policy::org_admin_join_is_told(group)` (secret groups only), so changing the default is one line with its test.
- **`read_posts`' reason** is now "Only the group's members, and the organisation's owners and admins, can read its posts."
- **Archiving and unarchiving a secret group without joining: yes**, confirmed by Martin after the security review. It's one of the console-style actions the owner said yes to (open question 7: actions on a secret group without joining), it follows from `see_group` passing as for closed groups, and each is audited (`group.archived`, `group.unarchived`). Before Peacock, owners and admins outside a secret group got `404`.
- **Appointing an admin in a secret group** (`appoint_group_admin(group, actor)`) lost its hidden-row parameters; the console checks it before and after the group's lock.
- **The audit log's query** binds the viewer's `reads_every_group` as `$2` beside their ID (`QueryBuilder::with_arguments`), so the filters keep their numbering.
- **Search's `explain` tool** (dev only) binds the role too, so its plans are the real ones.
- **After Martin's security review** (verdict: merge with follow-ups): requirement joins recorded and told (see "Joining a secret group"), the hashtag feed, Saved and the member list audited (see "Reading a secret group is audited"), archiving confirmed (above), and three more tests: `required_groups.rs::admins_a_requirement_adds_later_are_audited_and_told_of_in_secret_groups_only` (reactivation and restore), `realtime_events.rs::a_demoted_admin_stops_hearing_and_reading_a_secret_group_at_once` (live, replay and `404` over HTTP, with the socket still open), and `secret_groups.rs::org_admins_outside_take_part_only_after_joining` now also probes closing a poll, deleting someone else's post or comment and removing a member (`403` with each reason).
- **Tests** follow the plan's list; where the plan named a test in a file that already had one covering the same ground, the existing test was rewritten and renamed instead (for example `realtime_events.rs::closed_and_secret_groups_are_heard_by_their_members_and_org_owners_and_admins` with `replay_sends_a_secret_groups_events_to_org_admins_not_to_members_outside`, `notifications.rs::org_owners_and_admins_outside_a_secret_group_are_told_as_its_readers`, `views.rs`, `search.rs`, `moderation.rs`).

## Open questions

**For the owner: answered 2027-01-02** (questions 1, 4, 5, 6 and 7 asked; 2 and 3 kept at the defaults, which the owner saw):
- **1 Closed groups too: yes.** **4 and 5: "Seen by and audit log"**: views count in "Seen by" *and* opening a secret group is audited (see "Reading a secret group is audited"), not the default. **6: no one-time notice** (the words and the changelog). **7: console actions without joining: yes.**

The questions as asked, with the plan's defaults:
1. **Closed groups too?** Owners and admins read closed groups' posts without joining. **Default yes**: otherwise secret groups would be more readable to them than closed ones.
2. **Notifications for owners and admins outside a group:** as for anyone reading an open group they aren't in (mentions, and posts they choose to follow), or none at all? **Default as in open groups**: nothing reaches them unless a member mentions them or they follow a post; nothing floods in because they could read. "None at all" would also mean refusing Follow there.
3. **Tell a closed group's members when an owner or admin joins?** **Default no**: anyone can see a closed group's members already, and Kochab decided these joins are quiet (they're audited).
4. **Do an owner's or admin's views count in "Seen by"?** **Default yes**, the rule for every reader today: a post's author and the group's admins can see that an admin read it.
5. **Audit reading?** An entry each time an owner or admin opens a secret group they aren't in. **Default no**: you asked for joining to be recorded; auditing every read would flood the log.
6. **Tell existing secret groups' members once?** A one-time notification in every existing secret group ("Your organisation's owners and admins can now see Board"). **Default no**: the new wording and the changelog say it.
7. **Console actions on a secret group without joining** (require people in it, delete it, change its privacy, appoint an admin by name)? **Default yes**: they're audited console actions owners and admins already take on every other group.

**For Martin:**
8. **Release order:** part 1 (words) first, or in the same release as part 2; never after. **Default first.** And part 2 is server-first but not dark ("Slices"): all right?
9. **`$reads_all` as a bound parameter** in every query for the caller, rather than a subquery on the caller's row: the simpler plan and the same shape as the other predicates. All right?

## Follow-ups

- Remove what only hidden rows used, once parts 3 and 4 are out: `AdminGroup.isHidden` (and `name`, `memberCount`, `lastPostAt` becoming non-null), `LIST_SQL`'s `hidden` key, place `secret_group`, `groups_admin::peek`'s `hidden`.
