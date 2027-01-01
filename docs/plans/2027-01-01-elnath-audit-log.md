# Elnath: the audit log viewer

> One track (`feature/elnath-audit-log`, from `origin/develop`), test-first. Server and web; the admin console is web-only. Ships as its own release once reviewed.

**Goal:** owners and admins read the audit log (F30). Every admin and moderator action has been written to `audit_log` since accounts arrived (`crates/server/src/audit.rs`), in the same transaction as the change, but nobody could read it in the app.

**Not in scope:** export (F30 asks for it; see Follow-ups), retention, and any change to what is audited.

---

## Contracts

### Who

Organisation **owners and admins** (`policy::can_read_audit_log`), as in the research permission matrix (`docs/research/workplace-features.md` §4). Members get `403 forbidden`; signed-out callers `401`. Reading the log changes nothing, so it writes no entry.

### API: `GET /api/v1/admin/audit` (tag `admin`, operation `listAuditLog`)

| Parameter | Meaning | Checked |
|---|---|---|
| `action` | Comma-separated action names (`post.removed`) and prefixes (`group.`, every group action); up to 50, 2,000 characters | Each must be an action in `Action::ALL`, or a prefix of one ending in `.` |
| `actor` | A person's ID, or `system` for what Beacon did by itself (entries with no actor) | A UUID or exactly `system` |
| `targetType`, `targetId` | What the entries are about; `targetId` needs `targetType` | `targetType` in `AuditTargetType`; `targetId` a UUID |
| `from`, `to` | A time range, `from` inclusive and `to` exclusive | RFC 3339 with a UTC equivalent (`page::parse_moment`); `to` after `from` |
| `cursor`, `limit` | Paging; `limit` 1 to 100, default 50 | The list's own cursor; a number in range |

Every problem with the parameters comes back at once, as one `422 validation_failed` naming each.

Answer: `AuditPage {items, nextCursor}`, newest first by `(created_at, id)`. Each `AuditEntry`:

| Field | |
|---|---|
| `id`, `createdAt` | |
| `actor` | `UserSummary`, or `null` for the system |
| `action` | `AuditAction`: every action the server audits |
| `targetType`, `targetId` | `AuditTargetType`: `instance` (the organisation: setup, sample data), `invite`, `session`, `user`, `group`, `post`, `comment`, `announcement`. `targetId` is `null` for the instance |
| `targetLabel` | Where it's one join away: a group's name, a person's name, an invite's email address, an announcement's title. Otherwise `null`, and `null` once the target is gone |
| `ip` | Where the request came from, when recorded |
| `details` | `AuditDetails`, the facts recorded with the entry, which differ by action. Clients show them as text, never as markup |

Types: `packages/core/src/auditLog.ts`, checked by `auditLog.contract.ts`, which also fails when `AUDIT_ACTIONS` misses an action. The web's labels are a `Record<AuditAction, string>`, so a new action doesn't compile without one.

Keeping the lists whole: `Action::target_type()` matches every action with no catch-all, and `audit::record` writes the target type from it, so a new action must say what it's about; `record` also checks, in debug builds, that the action is in `Action::ALL`, which the contract's enum is made from.

### Secret groups

**Decision** (the coordinator, 2027-01-01): owners and admins see in the audit log that a secret group exists and how its membership changed, but not its name.

- Secret groups stay private to their members (`policy::see_group`), and organisation admins get no exception there. The audit log is governance, so it keeps every entry, but for a reader outside a secret group those entries have no `targetLabel`.
- Their `details` keep only an allowlist of facts per action (`audit_log::kept_for_hidden_group`): who and which roles, what kind of group, which settings changed. An allowlist, not a denylist: a fact added to a group action later (say an old name) stays hidden until someone lists it. A test records every group action on a group that becomes secret and checks what an outside admin sees.
- A group target whose row is gone (removed sample data) counts as hidden, since nobody can tell any more whether it was secret.
- The group's members see everything, name included.

### Migration `0013_audit_log_filters.sql`

Indexes that keep the log's order, so a page is read off an index without sorting what matches:

- `audit_log_action_idx (action, created_at desc, id desc)`
- `audit_log_actor_idx (actor_user_id, created_at desc, id desc)`, which also serves Postgres's checks when people are deleted
- `audit_log_target_idx (target_type, target_id, created_at desc, id desc)`, replacing `(target_type, target_id)`
- Time alone uses `audit_log_created_idx` (0002).

### Planning: `persistent(false)`

The query holds only the filters asked for, and runs as an unnamed statement, so Postgres plans each request with its actual values. On 600,000 seeded entries every filter shape used an index and answered in under 0.5 ms (`actor=system`, about 4 ms). A cached generic plan can't know that `group.archived` is rare: forced generic, it read the whole log by time, 155 ms against 0.03 ms.

### Times out of range

`9999-12-31T23:59:59-23:59` is valid RFC 3339 but the year 10000 in UTC, and sqlx panics encoding it. `page::parse_moment` (and `page::moment` for cursors) accept a time only with a UTC equivalent, so such times are a `422`. Every cursor with a time uses it: the audit log, who reacted, who has seen a post, who voted, announcements and who acknowledged them.

## Web: Admin › Audit log (`routes/admin-audit.tsx`)

- In `AdminLayout`'s navigation, for owners and admins; admins now get the navigation too (People, Audit log), Sample data staying for owners.
- An S2 `TableView`: the time in Geist Mono 12px (in full on hover or focus), who (linked), what in words, and what about (linked where it has a page). No height: the table grows, the window scrolls, "Show more" loads the next page. Sideways, it scrolls inside its own region.
- Each row opens the entry in a dialog, with its details as pretty-printed JSON text.
- Filters in the page's address: action or kind of action, person (an S2 `ComboBox` over the directory, plus Beacon itself) and dates (an S2 `DateRangePicker`, whole days in the reader's time zone).

## Follow-ups

- **Export** (F30): a CSV or JSON download of what the filters select, itself audited.
- **Filtering by deactivated people**: the Person filter searches the directory, which lists active people only, so a deactivated person's entries are reachable only through an address with their ID. It needs a directory search that can include deactivated people.
- **More labels**: posts and comments have none (their text is content, not a name); a "post in Design" label would need another join.
