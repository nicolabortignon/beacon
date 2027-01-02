# Restore drill

A backup nobody has restored is a hope, not a backup. This drill restores a full backup of the staging NAS end to end, checks that what came back is right, and records how long it took. **The owner runs it** (agents never restore on the NAS). Do it once before 0.1.0, then every three months, and after any change to the backups or the stack.

It takes about half an hour. Beacon is down for a minute or so during the switch. Anything written between the backup and the restore is put aside (kept, not lost), so pick a quiet moment and tell the people using staging.

How backups and restores work is in `docs/ops/nas.md` ([Backups](nas.md#backups), [Restoring a full backup](nas.md#restoring-a-full-backup)). Commands below are run on the NAS from `/volume1/docker/beacon-staging` as `./beaconctl …`, or from the Mac with the `beaconctl` helper in `docs/ops/nas.md`.

## Before you start

1. **Beacon is healthy and backups run:**
   ```sh
   beaconctl status
   ```
   `Running` shows a version, `Ready` says yes, `Full` shows at least one backup with `last attempt …: ok`, and there's no `WARNING`, `NEEDS ATTENTION` or `RESTORING` at the top.
2. **There's room for a second copy.** A restore keeps the data from before until you discard it, so the NAS needs free space for another copy of the database and the media: roughly the newest backup's size (`du -sh backups/full/<newest>` on the NAS) plus a gigabyte.
3. **Have these ready:** two browsers (or a normal and a private window), an account you can sign in with, and a photo on your computer to post.

## 1. Mark the "before"

1. In Beacon, post in a group you can see: **"Restore drill <date>: before the backup"**, with the photo attached. Open the photo full size once, so you know it loads.
2. Find an older post with a photo (from a week ago or more) and note which one: after the restore it must still load (its file comes from an older part of the media).
3. Write down the time (UTC).

## 2. Take a full backup

```sh
beaconctl full-backup
```

It prints the backup's name, e.g. `20270102T143012Z`, then `Full backup done in …s`. Write down the name and the time it took. Then check it:

```sh
beaconctl verify-backup 20270102T143012Z
```

It should say the backup matches its checksums.

## 3. Mark the "after"

Post **"Restore drill <date>: after the backup"** (no photo needed). After the restore this post must be gone: it was written after the backup.

## 4. Restore

From the Mac (recommended):

```sh
source scripts/dev/env.sh
scripts/restore-nas.sh 20270102T143012Z
```

Or on the NAS: `./beaconctl restore-backup 20270102T143012Z`.

It shows the backup and asks you to **type its name**; anything else stops it with nothing changed. Then it checks the backup's checksums, restores its database into a new database and its media into a staging folder while Beacon keeps running, compares every table's row count with the backup's, and only then stops Beacon, swaps the restored database and media in, starts Beacon and waits until it's healthy. The Mac script also checks `/api/health` from the Mac at the end.

Note from the output: how long it took in all, how long Beacon was stopped (from "Stopping Beacon" to "Healthy"), and the restore's **stamp** (14 digits, in `beaconctl undo-restore <stamp> --yes`).

If it fails, the output says what happened. Before the switch, nothing was changed and Beacon keeps running; during it, see [If it goes wrong](#if-it-goes-wrong).

## 5. Check what came back

- [ ] `beaconctl status`: the same version runs, `Ready` says yes, no `NEEDS ATTENTION` or `RESTORING`.
- [ ] The **"before"** post is there, and its photo opens full size (the photo came back from the backup's media).
- [ ] The **"after"** post is gone.
- [ ] The older post's photo still loads.
- [ ] **Signing in works:** in the second browser, sign in from scratch. (Sessions started after the backup are gone; the first browser may need to sign in again, which is expected.)
- [ ] Post something new with a photo, and open it: new uploads work on the restored media.
- [ ] Search finds the "before" post, and the people directory and a chat open normally.

## 6. Keep it, or go back

- **Keep the restored data** (the usual end of a drill, once everything above passed): free the space the data from before takes.
  ```sh
  beaconctl discard-restore-leftovers --stamp <stamp>          # lists what it would delete
  beaconctl discard-restore-leftovers --stamp <stamp> --yes    # deletes it
  ```
- **Go back to the data from before the restore** (say the drill ran on data people need):
  ```sh
  beaconctl undo-restore <stamp> --yes
  ```
  Then check the "after" post is back, and discard the leftovers as above once you're happy.

## 7. Record it

Add a line to the table below (commit it, or keep it where you keep operational notes):

| Date | Backup | Backup took | Restore took (Beacon stopped) | Database, media | Checks | Problems and follow-ups |
|---|---|---|---|---|---|---|
| | | | | | | |

Also note anything the steps above got wrong or left out, and fix this page.

## Also practise, now and then

- **Restoring from the copy off the NAS** (the one that matters if the NAS's disk dies): copy a backup back into `backups/full/` on the NAS (with `rsync -aH`, so it keeps its hard links), check it with `beaconctl verify-backup <name>`, and restore it as above. Stop the backup service first (`beaconctl compose stop backup`) unless you restore before the next nightly run: the run's pruning would remove a backup that old. A restore that succeeds starts the service again (otherwise: `beaconctl compose up -d --no-deps backup`).
- **The nightly backup itself:** the morning after the drill, `beaconctl status` should show a backup from that night, `ok`.

## If it goes wrong

- **It refused, or failed before "Stopping Beacon".** Nothing was changed, and Beacon keeps running. The output says why (a damaged backup, row counts that don't match, not enough room…). The restore removes what it had staged by itself; there's nothing to clean up.
- **The switch failed and nothing was switched.** Beacon starts again on the data as it was; the output says so.
- **Beacon couldn't be stopped** (status 2, `NEEDS_ATTENTION`). Nothing was switched and what was staged is removed. Check Docker and `beaconctl status`, start Beacon if it isn't running, then `beaconctl resolve`.
- **It stopped halfway through the switch** (status 2, `NEEDS_ATTENTION`), or the NAS went down during it (`RESTORING` is left). Beacon stays stopped, and nothing was deleted. Fix what `NEEDS_ATTENTION` describes, put back the data from before with `beaconctl undo-restore <stamp> --yes` (the stamp is in `NEEDS_ATTENTION` and `RESTORING`), then `beaconctl resolve`, and restore again if you like. Running the restore again straight away is refused, because it would hide the data from before. If the undo fails too, Beacon stays stopped even when the undo changed nothing (the data may still be half-way): fix the cause and run it again.
- **Restored, but Beacon isn't healthy** (status 2). Usually the backup comes from a newer version than the one running: deploy that version, or go back with `beaconctl undo-restore <stamp> --yes`. Then `beaconctl resolve`.
- **The connection dropped.** The restore carries on by itself on the NAS; `beaconctl status` and `logs/restore-backup-*.log` show how it went.
