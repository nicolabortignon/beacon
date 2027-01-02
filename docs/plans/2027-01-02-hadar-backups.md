# Hadar: backups and a restore drill

> **For Claude:** one branch, `feature/hadar-backups` (from `develop` at 0.0.62), built test-first. Stack files only: `deploy/nas/` (compose, `beaconctl`, a new backup script), `scripts/deploy-nas.sh`, a new `scripts/restore-nas.sh`, the NAS tests, docs. No Rust, no migration. **Agents never run a restore, a backup or the drill on the NAS: the owner does.**

**Goal:** a before-0.1.0 item (`docs/security/baseline.md`, Deployment: "Backups and a restore drill"). Today the NAS keeps database dumps taken before each deploy (`backups/*.sql.gz`, the newest 14, so a day or two when releases are frequent) and nothing else: no media, no schedule, nothing older than the last 14 deploys, nothing off the NAS, and no practised way back. After this branch the stack takes a **full backup every night** (the database and the media, consistent with each other), keeps them on a schedule, says when the last one worked, and has a restore the owner can run and has practised.

**Not in scope:** copying backups off the NAS (the owner sets that up; this plan says how), encrypting backups, the Current deployment page showing the last backup (a follow-up), the self-hosting stack (`deploy/compose.yaml`).

---

## Decisions

1. **What's backed up.**
   - **The database**, with `pg_dump --format=custom` (compressed, checked with `pg_restore`, restorable into any database name).
   - **The media**: every file under `objects/` in the media volume (`beacon-staging_media`). Not `tmp/` (uploads in progress) and not the server's `.write-check-*` probes.
   - **Not the config and secrets.** `.env` (the database password and the settings) and `updater/deploy_key` stay out of the backups, on purpose: nothing in them is needed to bring the data back, and a backup that holds them spreads them to every place it's copied. The server keeps no key in its environment that the data depends on (its settings are addresses, limits and switches; sessions and tokens live hashed in the database), and `pg_dump` of one database doesn't include roles, so a restore onto a new stack works with the new stack's own password. What the owner keeps instead: a note of the settings changed from their defaults, in a password manager. The deploy key is replaced, not restored (`docs/ops/nas.md`, Auto-updater). An encrypted copy of `.env` is a follow-up if that ever changes.

2. **How: a `backup` service in the NAS stack.** It runs the **database's own image** (one YAML anchor, `x-postgres-image`, for both services), so `pg_dump` is always the server's major version, upgraded in the same change as the server, with no second image to pull or keep. (The tag itself, `postgres:19-trixie`, is what's pinned; pinning it by digest also pins the server and is a stack-wide decision, a follow-up.) The service runs `backup/beacon-backup schedule` from the stack directory (a bash script, `set -euo pipefail`, mounted read-only; the image has bash, coreutils, findutils and util-linux's `flock`). A second service, `restore` (profile `restore`, never started by itself), runs the same script for restores: it's the only container that can write the media volume besides Beacon.
   - Root in the container, with every capability dropped except `CHOWN`, `DAC_OVERRIDE` and `FOWNER` (reading media files owned by Beacon's user 65532, mode 600; writing `backups/`, owned by the NAS user; hard-linking files it didn't create), a read-only root filesystem, a tmpfs `/tmp`, `no-new-privileges`, `init: true` (so `docker stop` reaches the script). The backup service mounts media **read-only**; the restore service mounts the backups read-only.
   - Mounts: the media volume at `/media`, `backups/` at `/backups`, `backup/` (the script) at `/opt/beacon-backup`. Not the stack directory: `.env` and the deploy key stay out of reach.
   - **Schedule:** every day at `BEACON_BACKUP_TIME` (02:30 UTC by default). A backup is *due* when there's no good backup since the latest scheduled time, so a NAS that was off at 02:30 takes one 10 minutes after it starts, a failed run is retried every hour until one works, and a backup taken by hand after 02:30 counts as that day's. The loop sleeps in 5-minute steps (clock changes, a suspended NAS) and starts itself afresh after each run, so a new script is picked up without a restart.
   - **On demand:** `beaconctl full-backup` (in a one-off container of the same service, in the background like a deploy).

3. **Where.** `backups/full/<UTC time>/` on the NAS, e.g. `backups/full/20270102T023000Z/`, next to the deploy dumps in `backups/` (unchanged):
   ```
   database.pgdump   the database (pg_dump -Fc)
   media/objects/…   the media, hard-linked to the previous backup's copy where unchanged
   tables            every table's exact row count, from the dump's own snapshot
   schema            PostgreSQL's version and the newest migration
   info              when, how long, sizes, counts (key=value)
   SHA256SUMS        a checksum for every file above (info included)
   ```
   A backup is written as `backups/full/.partial-<name>/` and renamed into place only once it's complete and checked, so a run that fails or is killed never leaves something that looks like a backup; the next run removes leftovers (under the lock). Hard links make each backup complete on its own while unchanged media takes space once.

   **A backup on the NAS's own disk is not a backup against losing that disk** (or the NAS, a fire, a theft, ransomware on the LAN). It covers mistakes, bad releases and a damaged database. The owner copies `backups/full/` off the NAS: see decision 8.

4. **Consistency between the database and the media.** The claim to check was: media files are write-once with rename-into-place, deletes go through the hourly clean-up, so a dump first and then a media copy is safe if a restore tolerates files without rows. What the code says:
   - **Write-once, rename into place: true.** `LocalStore::persist` (`crates/server/src/media/store.rs`) moves a fully written, synced temporary file to its key, and keys are made from the media ID; nothing rewrites an object (`MediaStore`: "written whole and never changed"). So a file present at copy time is complete, and a file with the same path and size and time in the previous backup is the same file.
   - **Deletes: mostly the clean-up, not only.** Files are deleted by the hourly clean-up (`cleanup.rs`: chat attachments whose message went, uploads never attached after 24 hours, attachments detached 30 days ago, unused link-preview images), by `DELETE /uploads/{id}` (unattached uploads only), and by `take_back` in `photos.rs`, `organisation.rs` and `media/upload.rs` (an upload that never became anyone's). Every one of them deletes only media nothing visible points at when it's deleted, rows first, then files.
   - **"Files without rows, which the clean-up deletes": false.** The clean-up deletes the files of the rows it deletes, and stale files in `tmp/`; it never looks for files without rows. They're never served either (`serve.rs` finds the row first), so they're harmless, but they stay as wasted space.
   - **The hole.** Media that was visible in the dump and stops being visible during the run can lose its files before the copy reaches them: a chat message deleted just after the dump's snapshot has its attachments marked for purging, and a clean-up run in those minutes deletes them. The restored database would show that message with a missing image. (Expired link previews' images are the same case.)
   - **So the backup pauses the clean-up.** Before the snapshot, the backup takes the clean-up's own advisory lock (`cleanup::LOCK`, `pg_advisory_lock(7090180268063862371)`) in a session it keeps open until the media copy ends; the clean-up uses `pg_try_advisory_lock`, so that hour's run skips and the next runs as usual. In the same session it opens a `REPEATABLE READ` transaction, counts every table and exports its snapshot, and `pg_dump --snapshot` dumps exactly that snapshot. After the copy, the session gives the lock back with `pg_advisory_unlock`, which must say it held it: if the server restarted or ended the session meanwhile (psql itself may still be waiting on its input), the unlock finds no lock or psql fails, and the run is thrown away and retried. With the clean-up paused, everything visible in the snapshot still has its files when they're copied; files written after the snapshot are copied without rows, harmless as above. `nas_test.sh` checks the lock's number against `cleanup.rs`.
   - **The media copy:** each file is hard-linked from the previous backup when it's there with the same size and modification time, otherwise copied (never written into a linked file), and its checksum is taken from the previous backup's list or computed. A file that vanishes between listing and copying (an upload taken back) is skipped; a file with a name the store can't make fails the run rather than be left out silently.

5. **Retention: 7 daily, 4 weekly, 3 monthly** (`BEACON_BACKUP_KEEP_DAILY`, `_WEEKLY`, `_MONTHLY`), counted as restic counts them: the newest backup of each of the last 7 days *that have a backup*, of each of the last 4 weeks (Monday to Sunday) that have one, of each of the last 3 months that have one; a backup can count for several. Counting periods that have backups, not calendar days, means a NAS that stopped backing up for a month doesn't wake up and delete everything older. Pruning runs only after a good backup, only looks at complete backups with a checksum list, never removes the newest good one or the one just made (daily must be at least 1), and never touches the deploy dumps. Up to 14 backups; the database dump is the part that repeats (tens to hundreds of MB), the media is stored once plus what changed. Before writing anything (after the snapshot and the media listing), a run checks there's room for the media it would copy (linked files take none), the dump (twice the last, or the database's size on disk before the first) and 1 GiB; a restore checks for a copy of the database (its size on disk) and of the media, each plus a tenth, and 1 GiB.

6. **Locking.** A backup and a deploy mustn't overlap: a dump holds a share lock on every table for its length, and a migration waiting behind it could make a healthy release look unhealthy and roll back. A backup run holds `backups/full/.lock` (waiting up to an hour, then the run fails and is retried); `beaconctl deploy`, `rollback`, `restore` and the new restore commands hold it too, after the deploy lock (waiting `LOCK_TIMEOUT`, as for the deploy lock). Nothing takes them in the other order. A deploy that finishes makes sure the backup service runs (`compose up --detach --no-deps backup`): that's how the first deploy with these stack files starts it, and how one stopped by hand comes back.

7. **Monitoring.** `backups/full/status` (key=value: the last good backup, when, the last attempt and its result), written atomically by every run; `beaconctl status` shows it with the backups' count, and says so loudly when the newest good backup is more than 36 hours old, no backup has been tried for 36 hours, or the last attempt failed. A backup or attempt dated in the future gets a clock warning, and such a backup doesn't count when the schedule decides whether one is due (otherwise a clock that was once ahead would stop backups until it caught up). Each run logs one line per step to the service's log (`beaconctl logs backup`). **Follow-up:** "Last backup" on the Current deployment page (Nunki): the backup job records each run in the database (a small table, a migration), so the page needs no extra mount.

8. **Copies off the NAS (the owner's part).** Any of: a UGOS backup job of `backups/full/` to a USB disk, another NAS or a cloud target, with versions kept, scheduled after 04:00 UTC; or from the Mac, `rsync -aH --delete` of `backups/full/` into a folder that Time Machine keeps history of (`-H` keeps the hard links, so media isn't stored once per backup; history matters because a mirror alone would copy a deletion or ransomware too). And now and then a copy to a disk that stays unplugged. `docs/ops/nas.md` has the commands.

9. **The restore: `beaconctl restore-backup <name>`,** or `scripts/restore-nas.sh <name>` from the Mac (it checks, asks, runs `beaconctl` on the NAS under `nohup`, shows its log, then checks `/api/health` from the Mac). Destructive, so: no name, no restore (both refuse, listing the backups there are); the person types the backup's name to confirm (`--confirm <name>` carries it to the background run); nothing is changed until the backup has passed every check. Order:
   1. *Beacon keeps running:* check the backup's checksums (every file, and no file the list doesn't name); restore its database into a new database, `beacon_restore`, in one transaction; compare every table's row count with the backup's `tables`; copy its media into `objects.restoring` in the media volume (after checking there's room), owned like the volume. Any failure: remove what was staged, change nothing, Beacon never stopped.
   2. Write `RESTORING`; stop Beacon (its container removed, so a reboot can't start it halfway).
   3. **Swap the databases in one transaction** (`beacon` → `beacon_before_restore_<stamp>`, `beacon_restore` → `beacon`), then swap the media folders (`objects` → `objects.before-restore-<stamp>`, `objects.restoring` → `objects`). If the media swap fails, the database swap is undone; if nothing could be switched, the old version starts again on the old data.
   4. Remove `RESTORING`, start the version `.env` names, wait for `/api/health` (its commit) and `/api/ready`.

   Restoring into a new database while Beacon still runs (rather than stopping first) keeps the downtime to the swap and the start, and a restore that fails at any point before the swap leaves Beacon running on its own data. The data as it was before is **kept**, not dropped: `beaconctl undo-restore <stamp>` swaps it back, and `beaconctl discard-restore-leftovers --yes` frees the space once the owner is happy. So a restore needs free space for a second copy of the database and of the media.

   If Beacon isn't healthy on the restored data (say the backup comes from a newer version than the one running), `NEEDS_ATTENTION` says to deploy that version or undo the restore.

10. **The drill** (`docs/ops/restore-drill.md`): the owner posts a marker with a photo, takes `beaconctl full-backup`, posts a second marker, restores, and checks the first post and its photo are back, the second is gone, an older photo loads and sign-in works; then records how long the backup and the restore took and what went wrong, and undoes or discards. Agents don't run it.

11. **Stack version 4.** The updater never installs stack files; a release whose `deploy/nas/stack-version` is newer than the NAS's waits, with `NEEDS_ATTENTION` saying to run `scripts/deploy-nas.sh`, which installs them (now including `backup/beacon-backup`), clears the note and deploys, and that deploy starts the backup service. Without the bump the backup service would silently never be installed, and an older checkout could push stack files without it.

## Contracts

| Piece | Where |
|---|---|
| The backup and restore script: `schedule`, `run`, `verify <name>`, `prune`, `list`, `restore-prepare <name>`, `restore-switch <stamp>`, `restore-unswitch <stamp>`, `restore-abort`, `discard-leftovers` | `deploy/nas/backup/beacon-backup` → `$STACK/backup/beacon-backup` |
| The `backup` and `restore` services, `x-postgres-image` | `deploy/nas/compose.yaml` |
| `beaconctl full-backup`, `verify-backup <name>`, `restore-backup <name> [--confirm <name>]`, `undo-restore <stamp>`, `discard-restore-leftovers [--stamp <stamp>] [--yes]`; status lines; the backup lock in deploy, rollback and restore; the backup service started after a deploy | `deploy/nas/beaconctl` |
| The Mac's restore wrapper | `scripts/restore-nas.sh <name>` |
| Settings: `BEACON_BACKUP_TIME`, `BEACON_BACKUP_KEEP_DAILY`, `_WEEKLY`, `_MONTHLY` | `.env` |
| Stack version 4; `deploy-nas.sh` installs `backup/beacon-backup` | `deploy/nas/stack-version`, `scripts/deploy-nas.sh` |

## Tests (`scripts/test/nas_test.sh`, no Docker, no NAS)

New fakes in `scripts/test/fake/pg/` (`psql`, `pg_dump`, `pg_restore`) model several databases on top of the fake Docker's one, and the fake Docker runs the real backup script for `compose run backup|restore`.

- **Backup:** a run makes a complete backup (dump, media, tables, schema, info, checksums, private); the second hard-links unchanged media and copies new and changed files; deleted files aren't carried over; the status file says what happened; the clean-up lock is held from before the snapshot until the media is copied, and the dump uses the snapshot; a lost lock session, a failed dump, a dump that doesn't read back, an unreadable media file, a missing migrations table and too little disk each leave no backup and no partial folder, and say so in the status; leftovers of a killed run are removed; a busy lock makes the run wait, then fail.
- **Retention:** four months of nightly backups keep exactly the 10 expected; a gap keeps the last 7 days that have backups; two a day keep the newest; the newest good backup is never removed, even when newer partial ones exist; folders that aren't complete backups are left alone.
- **Checks:** a changed byte, a missing file, an extra file and a symbolic link (in place of a file, or extra) each fail `verify`.
- **Schedule:** due with no backup, not due after one since the latest slot, due again after the next slot.
- **`restore-backup`:** refuses without a name, with a malformed or unknown name, with a wrong or missing typed name, and on a backup that fails its checks, each changing nothing and leaving Beacon running; the order is checks, new database, row counts, media staged, stop, swap, start, health; a failure at each step leaves the old data in use (and Beacon running again) or `NEEDS_ATTENTION` saying exactly what to do; `undo-restore` swaps back; `discard-restore-leftovers` needs `--yes`.
- **`scripts/restore-nas.sh`:** refuses without a name, refuses a wrong typed name, and runs the restore on the "NAS" (the fake ssh) when the name matches.
- **Configuration:** both services use the database's image, the backup service mounts media read-only and not the stack directory, the capabilities, the lock number, stack version 4, `deploy-nas.sh` installing the script.

## Follow-ups

- "Last backup" on the Current deployment page (decision 7).
- A weekly check of the newest backup's checksums, so a damaged backup is found before it's needed (the restore checks, and the drill exercises it, but nothing checks between drills).
- An orphan sweep in the clean-up for media files without rows (decision 4): they're harmless but never removed.
- Pinning the PostgreSQL image by digest, for the server and the backups together.
- An encrypted copy of `.env` in the backups, if the server ever keeps a key the data depends on.
