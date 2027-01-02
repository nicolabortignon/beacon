# Nunki: the Current deployment page

> **For Claude:** one branch, `feature/nunki-deployment-stats` (from `develop` at 0.0.50), built test-first (superpowers:test-driven-development): server and contract first, then core and web. Server, web; no mobile. Migration **0029**. The footer link is Aston's (his shell): see "The footer link".

**Goal:** the owner, 2027-01-02: "add a page, accessible from the footer, called Current deployment, that links to a page showing some stats about the current deployment (ie.: size on disk, memory used, cpu used, etc), ideally update regularly and tracked over time". Owners and admins open **Current deployment** from the footer (or Admin › Deployment) and see what's running (version, commit, when it was deployed, how long it's been up), what the server uses (memory, CPU, threads, connections), what's stored (database, media, free space) and how much is in Beacon (people, groups, posts, messages), now and over the last hour to the last 90 days.

**Not in scope:** the NAS's other containers or the machine as a whole beyond its memory and the media volume's space; Postgres's own container (its memory and CPU aren't visible from Beacon's; its database size is); alerts or thresholds that notify anyone; a Prometheus `/metrics` endpoint (design doc §3 keeps it for later, off by default); the mobile app (decision 6).

---

## Decisions

Martin's for Nunki (2027-01-02), plus what building it needed. Each can be revisited.

1. **Who.** Organisation **owners and admins**: `policy::can_view_deployment`. Members get `403 forbidden` from the API, and the web never shows them the link or the page (Admin's layout already tells them Admin isn't theirs). Reading isn't audited: it changes nothing, like the audit log.

2. **What's measured.** Every figure is nullable: `null` when this server can't read it (on a Mac, with no `/proc` and no cgroup, memory and threads are `null`, and the page says "Not available here").
   - **The release:** version, commit, when this server process started (and its uptime), and **when the current release was deployed**: when a server of this version and commit first started on this database, from a small `deployments` history the sampler keeps (decision 3). `null` until the sampler's first run records it.
   - **The server container**, from **cgroup v2** (`/sys/fs/cgroup`, which Docker mounts read-only in every container; Beacon's is private to it) when it's there, else the server **process**:
     - **Memory used:** `memory.current` less `inactive_file` from `memory.stat` (what `docker stats` shows: page cache the kernel can drop isn't counted), else the process's `VmRSS` from `/proc/self/status`. **Limit:** `memory.max` (`null` for `max`: no limit, as the compose files set none). **The machine's memory:** `MemTotal` from `/proc/meminfo`, so a meter has something to measure against when there's no limit. **The server process:** its `VmRSS`, as well (the container also holds the media workers).
     - **CPU:** `usage_usec` from `cpu.stat` (the container: the server and its media workers), else the server process's CPU time (`CLOCK_PROCESS_CPUTIME_ID`, which works on macOS too). As a **percentage of the cores available**: `cpu.max`'s quota over its period when there's a quota, else the cores the process may use (`available_parallelism`). Computed from the difference between two readings: the sampler's over each minute; the page's over the time since the last reading, at least 5 seconds (decision 4).
     - **Threads:** `Threads` from `/proc/self/status`. **Realtime sockets:** the hub's count. **Database connections:** the pool's open connections. Both are this process's; Beacon runs one replica today.
     - cgroup v1, or a container that shares the host's cgroup namespace, has no `memory.current` of its own: the process figures are used, and the response says so (`scope: "process"`).
   - **Disk:**
     - **Database:** `pg_database_size(current_database())`.
     - **Media stored:** the sum of the media table's `size` and its row count, kept in a one-row `media_totals` table by statement-level triggers on `media` (decision 3's "no table scans"). `size` is each photo's or file's stored size, without an image's smaller copies; the page says so.
     - **The media volume's free and total space:** `statvfs` on `BEACON_MEDIA_DIR` (the store's own directory, through `MediaStore`), read off the async threads with a 2-second limit, one at a time, so a volume that stopped answering can't hold up the page or use up blocking threads.
   - **Activity**, cheap queries only: people active (status `active`) and in total (active and deactivated, not the invited), and groups (not deleted): exact counts of small tables (thousands of rows at most). **Posts and chat messages:** Postgres's live-row estimate (`pg_stat_user_tables.n_live_tup`), which follows inserts and deletes within seconds without reading the tables; the page says "about". Deleted posts waiting for the purge are counted.
   - **Never exposed:** secrets, environment variables, paths (the volume is "Media volume"), host names, process IDs, or anything about the NAS's other apps (no load average, no host-wide memory use or `MemAvailable`, no other containers). A test reads the response for the database URL, the media directory and its own host name.

3. **Tracked over time.**
   - **A sampler** in every server process wakes every minute (at start, then each minute). In one transaction it takes `pg_try_advisory_xact_lock` (the bytes of "beacon.n"); a process that doesn't get it skips that minute, so **only one samples at a time**, whatever the number of processes. Timestamps come from Postgres (`date_trunc('minute', now(), 'UTC')`), and `(resolution, at)` is the primary key, inserted `on conflict do nothing`: two processes taking turns in the same minute still write one row.
   - **One-minute samples are kept 48 hours; hourly ones 90 days.** After inserting, the same transaction rolls every complete hour that has minute samples and no hourly row into one (the index finds them: at most 48 hours of rows, normally one hour's 60), then deletes minute rows older than 48 hours and hourly rows older than 90 days. A server that was down rolls up what it missed on its first run, before the deletes.
   - **Hourly rows are averages** for what swings (memory, CPU, threads, sockets, database connections) and **the hour's last value** for what accumulates (sizes, free space, counts), since the last value is the real state at the hour's end.
   - **Bounded:** at most 2,880 + 1 minute rows and 2,160 + 1 hourly rows, whatever happened before (tested with 3 days of minutes and 100 days of hours); `deployments` keeps its newest 50 rows.
   - **Cheap:** a handful of index lookups, `pg_database_size`, the statistics views, two small counts and one insert. No table scans of posts, messages or media.
   - **Failures are logged once** (a warning with the error), not every minute, and once more when sampling works again ("sampling deployment stats again").
   - **The release history:** on its first successful run, each process adds `(version, commit, started_at)` to `deployments` unless the newest row already has that version and commit. A rollback to an older version counts as a new deployment.

4. **API:** `GET /api/v1/admin/deployment?range=24h` (`1h`, `24h` the default, `7d`, `30d`, `90d`): the current numbers plus one series for the range. Each range has its resolution, chosen so no series has more than 168 points:

   | Range | Rows read | Step | Points |
   |---|---|---|---|
   | `1h` | minute | 1 minute | ≤ 60 |
   | `24h` | minute | 10 minutes | ≤ 144 |
   | `7d` | hourly | 1 hour | ≤ 168 |
   | `30d` | hourly | 6 hours | ≤ 120 |
   | `90d` | hourly | 1 day | ≤ 90 |

   Buckets (`date_bin`, aligned to UTC) are aggregated as the hourly rows are (averages, last values). Hourly ranges end at the last complete hour; the numbers at the top are always live.
   - **The current numbers are cached for 5 seconds** and shared between callers, computed by one request at a time (like `/api/ready`), so several admins polling don't multiply the work; the series are one index range read.
   - **Rate limit:** `Limit::DeploymentStats`, 30 a minute per person. The page polls twice a minute.

5. **Web page:** `/admin/deployment`, a tab of Admin named **Deployment**, titled **Current deployment**; the footer link goes there too.
   - **Top:** S2 `Meter`s where used-versus-limit reads best (memory against the limit or, without one, the machine's memory; CPU against the cores available; the media volume's space), and S2 `LabeledValue`s for every other figure, with units (KiB, MiB, GiB, TiB in binary steps; %, cores). Values that can't be read say "Not available here".
   - **Below:** "Over time": an S2 `SegmentedControl` for the range (1 hour, 24 hours, 7 days, 30 days, 90 days; its address keeps it, `?range=7d`), an S2 `Picker` instead below 640px where the five don't fit side by side, and a `SegmentedControl` for the view (Charts, Table). Charts: memory used, CPU, database size, media stored, realtime connections and free space on the media volume, each a small line chart (decision 5a). Table: every point of the range in an S2 `TableView`, one column per figure.
   - **Refresh:** every 30 seconds while the page is visible (TanStack Query stops its interval while the tab is hidden, and catches up on return), with "Last updated 14:05:32". A refresh keeps the charts as they were until the new data arrives: no skeleton, no jump.
   - **Accessibility:** every number is real text; each chart is a `figure` with a caption, a visible summary (latest, lowest and highest) and the table view as its full alternative; the chart itself takes focus, and arrow keys (Home, End) move through its points, each read out ("14:05, 152 MiB"); hover shows the same. Light and dark themes through S2 tokens.
   - **5a. The charts** are small SVG line charts built here (S2 1.9.0 has no chart): one series each (no legend), a 2px line in the accent's blue with a 10% wash under it, hairline grid and three or four clean ticks, a crosshair with a tooltip. Built from the `dataviz` method; no charting library.

6. **Mobile:** nothing now. The page is for the people who run Beacon, at a desk; the API works for a mobile client later.

7. **Deploy:** nothing to change. Docker mounts `/sys/fs/cgroup` read-only in every container, and the nonroot user can read `memory.current`, `memory.max`, `memory.stat`, `cpu.stat` and `cpu.max` there; the server reads its own `/proc/self/status` (being non-dumpable doesn't stop a process reading its own). No compose change, so no `stack-version` bump. `docs/ops/nas.md` says what the page reads, and what it shows on a Docker that uses cgroup v1.

---

## The footer link

The footer (`apps/web/src/app/VersionFooter.tsx`) is Aston's shell. A request on the board asks him to add **"Current deployment"** next to the version, linking to **`/admin/deployment`**, shown only when `isAdminRole(useCurrentUser()?.orgRole)` (owners and admins; `apps/web/src/lib/session.ts`). Until then, Admin › Deployment reaches it.

---

## Contracts

### Permissions (`policy.rs`)

| Rule | Owner | Admin | Member |
|---|---|---|---|
| `can_view_deployment(actor)`: read `GET /admin/deployment` | ✓ | ✓ | `403` |

### Data model: migration `0029_deployment_samples.sql`

```sql
create table deployment_samples (
    resolution text not null check (resolution in ('minute', 'hour')),
    at timestamptz not null,
    memory_used_bytes bigint, process_memory_bytes bigint, cpu_percent double precision,
    threads integer, realtime_connections integer, database_connections integer,
    database_bytes bigint, media_bytes bigint, media_files bigint,
    volume_free_bytes bigint, volume_total_bytes bigint,
    people_active integer, people_total integer, groups_total integer,
    posts_total bigint, messages_total bigint,
    primary key (resolution, at)
);
create table deployments (
    id uuid primary key default uuidv7(),
    version text not null, commit text not null,
    started_at timestamptz not null
);
create index deployments_started_idx on deployments (started_at desc);
create table media_totals (
    only_row boolean primary key default true check (only_row),
    files bigint not null, bytes bigint not null
);
-- Filled from media once; then statement-level triggers (transition tables) on insert, delete
-- and update (touching the row only when sizes changed), and truncate.
```

### API

| Method and path | Body | Answers |
|---|---|---|
| `GET /api/v1/admin/deployment?range=` | — | `200 DeploymentStats`; `401`; `403 forbidden` (members); `422 validation_failed` (an unknown range); `429 rate_limited` |

`DeploymentStats` (camelCase; every `*Bytes`, count and percentage is `null` when unreadable):

| Field | Type |
|---|---|
| `measuredAt` | date-time: when the current numbers were read (up to 5 s before the answer) |
| `release` | `DeploymentRelease {version, commit, startedAt, uptimeSeconds, deployedAt \| null}` |
| `server` | `DeploymentServer {scope: "container" \| "process", memoryUsedBytes, memoryLimitBytes, machineMemoryBytes, processMemoryBytes, cpuPercent, cpuCores, threads, realtimeConnections, databaseConnections}` (the last two always numbers) |
| `disk` | `DeploymentDisk {databaseBytes, mediaBytes, mediaFiles, volumeFreeBytes, volumeTotalBytes}` |
| `activity` | `DeploymentActivity {peopleActive, peopleTotal, groups, posts, messages}` (posts and messages approximate) |
| `series` | `DeploymentSeries {range: DeploymentRange, stepSeconds, from, to, points: DeploymentPoint[]}` |

`DeploymentPoint`: `at` (the bucket's start) and `memoryUsedBytes`, `processMemoryBytes`, `cpuPercent`, `threads`, `realtimeConnections`, `databaseConnections`, `databaseBytes`, `mediaBytes`, `mediaFiles`, `volumeFreeBytes`, `volumeTotalBytes`, `peopleActive`, `peopleTotal`, `groups`, `posts`, `messages`, each nullable. `DeploymentRange`: `"1h" | "24h" | "7d" | "30d" | "90d"`.

No new error codes. `@beacon/core` gains `deployment.ts` (the types, `DEPLOYMENT_RANGES`) with `deployment.contract.ts`.

### Server pieces

| Piece | Where |
|---|---|
| Readers: cgroup v2, `/proc`, process CPU time, injectable (`Probe::at(dir)` in tests) | `crates/server/src/deployment/probe.rs` |
| CPU percentages from readings (`CpuGauge`, pure) | `deployment/cpu.rs` |
| The sampler: lock, insert, roll up, retention, release history, failures logged once | `deployment/sampler.rs`, started in `server.rs` |
| The handler, the 5-second cache, ranges | `deployment/mod.rs`, `deployment/stats.rs` |
| `MediaStore::total_space` (default: unsupported; `LocalStore`: `statvfs`) | `media/store.rs` |
| `AppState::deployment()`, `with_deployment_probe` | `state.rs` |

### Web pieces

| Piece | Where |
|---|---|
| The page | `apps/web/src/routes/admin-deployment.tsx`, route in `router.tsx`, tab in `routes/admin-people.tsx`'s `ADMIN_PAGES` |
| Query, polling, formatting (bytes, percentages, ranges) | `apps/web/src/lib/deployment.ts` |
| `DeploymentChart`: the line chart (custom; S2 gap below) | `apps/web/src/deployment/DeploymentChart.tsx` |

## Spectrum

- **S2 used:** `Meter` (memory, CPU, media volume), `LabeledValue` (every other figure, its value in Beacon's value type, Geist Mono 12px), `SegmentedControl` (range: the same content over another time span, as the playbook's "day/week"; view: Charts or Table), `Picker` (the range on narrow screens), `TableView` (the table view, numeric columns right-aligned), `InlineAlert` (load errors, no access), `ProgressCircle` (the first load: one short request), `Tabs` (Admin, existing), `PageLayout`/`PageSection` (Beacon's).
- **Custom: `DeploymentChart`.** S2 1.9.0 has no chart or sparkline. Considered: `Meter` and `ProgressBar` (one value, no time axis), `TableView` (kept as the alternative, not a trend). It's SVG drawn with style-macro tokens (the series in `blue-900`, the wash in `blue-900` at 10%, grid in `gray-200`, text in Beacon's meta font), its tooltip on `elevated`, following the `dataviz` method (2px line, hairline solid grid, clean ticks, crosshair, one series so no legend). Its keyboard model: one tab stop; arrows, Home and End move through points; the reading is announced through a polite live region; Escape hides the tooltip. It lives in the feature folder; if another feature needs charts, Aston promotes it to `apps/web/src/ui/` (rule 4 request). Its exit: an S2 chart component.

## Tests

- **Server:** the policy (members `403`); the response's exact shape with fake readers (a temporary cgroup and `/proc`), their numbers turned into the fields; `null`s when nothing can be read; no secrets (the database URL, the media directory, the host name) anywhere in the body; ranges picking steps and buckets (averages and last values); `422` for an unknown range; the rate limit; the 5-second cache; the sampler inserting one row per minute, rolling up hours, deleting by age, staying bounded; the advisory lock (a held lock skips; two at once write one row); the release history (recorded once, again after a change, capped at 50); `media_totals` following inserts, deletes, size updates and truncation; the parsers; the CPU gauge; failures logged once.
- **Web:** the page renders the numbers with units and "Not available here" for nulls; charts with captions and summaries, and the table view with every point; the range control asks for the new range and keeps it in the address (and the picker on narrow screens); polling every 30 seconds that stops while the tab is hidden; members and `403` answers see no data; keyboard navigation of a chart; ticks and gaps; formatting helpers. Checked by eye in the dev browser at 1280 and 390px, light and dark, with a keyboard-focused and a hovered chart.

## Follow-ups

- Aston: the footer link (requested), and promoting `DeploymentChart` to `ui/` if another page wants charts.
- Per-replica figures, if Beacon ever runs several processes: each would sample its own memory and CPU under its own key.
- Postgres's container's own memory and CPU would need the Docker socket or a sidecar: not worth the risk.
