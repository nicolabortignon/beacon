# Staging on the NAS

Beacon's staging copy runs on the NAS (UGREEN DXP2800, Intel N100, linux/amd64) as the Docker Compose project `beacon-staging`, on port **8100**. It gets new versions in two ways, and both end in the same deploy command, `beaconctl deploy`:

| Path | Trigger | Where the image is built |
|---|---|---|
| **Push** | `scripts/deploy-nas.sh` on the Mac (you or an agent) | On the Mac: fast, cross-compiled for amd64 |
| **Pull** | A new commit on `main` (every release) | On the NAS, by the auto-updater: slow and frugal |

Only `/volume1/docker/beacon-staging` belongs to Beacon. Leave `/volume1/docker/beacon` and `/volume1/docker/beacon-stack` alone: they hold a retired app's files.

## The stack

`/volume1/docker/beacon-staging/`:

| Path | What it is |
|---|---|
| `compose.yaml` | The stack: `postgres`, `beacon`, `backup` (the nightly full backups), the optional `updater`, and `restore` (one-off restore containers only). A copy of `deploy/nas/compose.yaml`. |
| `.env` | Settings and secrets (mode 600), created by the first push deploy. See [Settings](#settings). |
| `beaconctl` | Deploys and day-to-day operations. A copy of `deploy/nas/beaconctl`. |
| `backup/` | `beacon-backup`, the script the backup and restore containers run (mounted read-only). A copy of `deploy/nas/backup/`. |
| `stack-version` | The version of the stack files installed here (`compose.yaml`, `beaconctl`, the backup script, the updater), copied from `deploy/nas/stack-version` by the push deploy. None counts as version 1. The updater doesn't deploy a release that needs a newer one (see [The auto-updater](#the-auto-updater)). |
| `backups/` | Database dumps taken before each deploy and by `beaconctl backup`: `beacon-<UTC time>-<tag that was running>.sql.gz`, newest 14 kept |
| `backups/full/` | Full backups, the database and the media: one folder per backup, named after its UTC time, 7 daily, 4 weekly and 3 monthly kept; `status` says how the last run went, and `.hold`, there whenever `RESTORING` is, stops backups until the restore has finished (the backup container can't see the stack folder). See [Backups](#backups). |
| `logs/` | Output of each deploy, rollback, restore and push deploy (`<command>-<UTC time>….log`, private), newest 20 of each kept |
| `deploy.log` | Deploy history, one line per deploy, rollback or restore |
| `deploy.lock` | Makes sure only one deploy runs at a time |
| `NEEDS_ATTENTION` | Only when something needs a person: what happened and what to do. Deploys wait until `beaconctl resolve` (see [When Beacon needs a person](#when-beacon-needs-a-person)). |
| `RESTORING` | Only while a restore runs, or after one was interrupted (the database is then empty). Deploys wait until a restore finishes. |
| `db-volume` | The database volume PostgreSQL had mounted at the last good deploy. Only a hint: when a deploy finds the database empty, `NEEDS_ATTENTION` names this volume if it's another one, since the data may still be there. |
| `fonts/` | The Switzer web fonts (local-only, not in git), copied by the push deploy for NAS builds |
| `src/` | The updater's checkout of `main` |
| `updater/` | The updater's build files, deploy key, `known_hosts`, state (`last-main`, `failed`) and build logs |

PostgreSQL's data lives in the Docker volume `beacon-staging_db`, not in this folder: UGOS's shared-folder permissions stop the database's own user (uid 999) from using a bind-mounted folder. The dumps in `backups/` are plain SQL you can copy anywhere. Uploaded photos and files (Beacon 0.0.4 and later) live in a second volume, `beacon-staging_media`, mounted at `/var/lib/beacon/media` in the `beacon` container (`BEACON_MEDIA_DIR`). The image has that directory, owned by Beacon's non-root user, so the new volume takes that owner. The server refuses to start without `BEACON_MEDIA_DIR`, so a stack without the volume can't keep uploads inside the container. Both volumes are declared `external` in `compose.yaml`, so `beaconctl compose down -v` can't delete them. `beaconctl` and `scripts/deploy-nas.sh` create them with `docker volume create` when they're missing, so they carry none of Compose's labels: even `docker compose -p beacon-staging down -v`, which finds a project's volumes by those labels without any compose file, leaves them alone. Deleting the data takes an explicit `docker volume rm beacon-staging_db` (or `beacon-staging_media`).

### Switching the database volume

Until the push deploy of 0.0.2, the data lived in `beacon-staging_pgdata`. Compose made that volume, so it carries Compose's labels and a project-wide `down -v` could delete it. That deploy switched PostgreSQL to `beacon-staging_db`, empty (staging held only the instance created at `/setup`, which was claimed again). `beacon-staging_pgdata` is left as it was; once you don't need it, remove it with `docker volume rm beacon-staging_pgdata`.

A switch starts PostgreSQL empty on the new volume: nothing is copied. So if `compose.yaml` ever names another database volume than the one PostgreSQL has mounted, a deploy doesn't switch by itself: it refuses, changing nothing, and writes `NEEDS_ATTENTION`. A folder mounted for PostgreSQL's data, or nothing mounted there, counts as another volume; with more than one postgres container, the deploy stops (status 1) rather than guess which one holds the data. `beaconctl backup` and `beaconctl restore` keep using the volume PostgreSQL has. To switch on purpose:

1. Stop Beacon and take a backup: `beaconctl compose stop beacon`, then `beaconctl backup`.
2. Add `BEACON_SWITCH_DB_VOLUME=<the volume compose.yaml names>` to `.env`, run `beaconctl resolve`, and deploy again. The deploy removes Beacon's container (so a reboot can't start it on the new volume's empty database), recreates PostgreSQL on the new volume, finds the database empty and stops there with `NEEDS_ATTENTION` (see [When Beacon needs a person](#when-beacon-needs-a-person)), leaving Beacon stopped.
3. Load the backup: `beaconctl restore backups/<it> --yes`. It starts Beacon on the new volume. Then `beaconctl resolve`.

If the switch fails while PostgreSQL still has the old volume (Beacon couldn't be stopped, say, or the recreate failed), nothing changed: Beacon starts again if it was running, and the deploy exits with status 1. If PostgreSQL lost the old volume, Beacon stays stopped, its container removed, and `NEEDS_ATTENTION` says what to do. `beaconctl` recreates PostgreSQL itself, whatever the Compose version: renaming an external volume doesn't change the service's configuration, so Compose before 2.32 would keep the old volume, and 2.32 and later would switch it on any `compose up`, even while Beacon still ran on it. (That's also why bringing the stack up by hand with Compose after such a change switches the volume without asking, as does starting Beacon that way without `--no-deps`: use `beaconctl deploy`, and `beaconctl start` to start Beacon again.) The old volume is left as it was.

Containers: `beacon-staging-postgres-1` (no host port), `beacon-staging-beacon-1` (port 8100 → 8080) and, when enabled, `beacon-staging-updater-1`. Images are called `beacon-staging:<version>-<sha7>` (for example `beacon-staging:0.0.1-abc1234`), plus the moving tags `beacon-staging:current` and `beacon-staging:previous`.

### How a deploy works

`beaconctl deploy beacon-staging:<tag>` runs these steps, under `deploy.lock`:

1. Check the image: it exists, it's built for the NAS's architecture, and it carries its commit in the `org.opencontainers.image.revision` label. Create the database and media volumes if they're missing, and start PostgreSQL if it isn't running. If it has another volume mounted than `compose.yaml` names, stop, changing nothing, unless `.env` asks for that switch (see [Switching the database volume](#switching-the-database-volume)). If `.env` names a version that was deployed but the database has no tables, its data was lost or isn't on this volume: stop (see [When Beacon needs a person](#when-beacon-needs-a-person)). If PostgreSQL can't be asked, or Docker can't say which volume it has mounted, stop too, with status 1.
2. Stop the running version. From here on, nothing writes to the database.
3. Dump the database into `backups/`. If the dump fails, start the old version again and stop.
4. Start the new version. It applies its database migrations on startup.
5. Wait up to 120 s until `/api/health` reports the image's commit **and** `/api/ready` answers 200 (database connected, migrations applied). A release whose migration fails never counts as deployed.

If step 5 fails, Beacon rolls back automatically:

- stop the new version;
- restore the dump into a fresh database (drop it, recreate it, load the dump), which also removes whatever the new version's migrations created;
- start the previous version and check it the same way;
- exit with status 1 and say so.

If the database can't be restored, or the previous version isn't healthy either, `beaconctl` exits with status 2 and writes `NEEDS_ATTENTION`: see [When Beacon needs a person](#when-beacon-needs-a-person).

The old version was stopped before the dump, so nothing was written between dump and restore, and **the rollback loses no data**. On success, the images are retagged `current` and `previous`, and old images are pruned (the newest 5 version tags are kept, plus the running and previous ones). Once the new version is healthy, a failure in that bookkeeping (a full disk, say) is only a warning.

If `beaconctl` itself stops partway through an error (an unexpected failure, a full disk, `.env` that can't be written) or a signal it doesn't ignore, it doesn't leave Beacon down: before exiting it starts the previous version again, restoring the dump first if the new version had already started, and records the outcome in `deploy.log`. That covers errors, not `kill -9` or a power cut, which end it on the spot: then `deploy.log` has no line for that deploy, `RESTORING` stops deploys if a restore was cut short, and the empty-database check stops a deploy onto a database whose data is gone (see [When Beacon needs a person](#when-beacon-needs-a-person)). Before stopping the running version it also makes sure that version's image is still tagged, so the rollback can start it.

Deploying the version that's already running and healthy does nothing. `beaconctl deploy`, `rollback` and `restore` run in the background under `nohup`, with their output in `logs/<command>-<UTC time>-<pid>.log`, and show that log until they finish. Ctrl-C or a dropped connection only stops the showing, not the command (`beaconctl status` and the log show how it went), and the exit status is the command's. A push deploy does the same with its own log, `logs/deploy-<UTC time>.log`. `BEACONCTL_FOREGROUND=1` runs them in the foreground instead, as the updater does.

## One-time setup

1. **SSH on the NAS.** In UGOS, Control Panel → Terminal: turn SSH on and keep it LAN-only. Turn off the auto-disable timer, or a long-lived push setup will break silently.
2. **Mac → NAS access.** Run `scripts/nas/bootstrap.sh` once in a terminal. It creates `~/.config/beacon/nas.env` (`NAS_HOST`, `NAS_USER`, `NAS_KEY`, `NAS_DOCKER`) and makes Docker usable over SSH without a password.
3. **First deploy.** Run `scripts/deploy-nas.sh` from a clean checkout. It creates the stack directory and `.env` (a random hex database password, and the first free port from 8100), then deploys.
   Then claim the instance: run `beaconctl setup-token` (it prints the one-time setup token; the server also logs it once at startup, see `beaconctl logs beacon`), open `http://<NAS address>:8100/setup` and create the organisation and its owner. The setup token arrives with 0.0.2: on 0.0.1 the command says so.
4. **Auto-updater** (optional, but needed for pull deploys):
   1. Create the updater's deploy key on the NAS. It stays there and is used only for reading this repository:
      ```sh
      cd /volume1/docker/beacon-staging
      ssh-keygen -t ed25519 -N "" -C beacon-staging-updater -f updater/deploy_key
      chmod 600 updater/deploy_key   # UGOS's shared-folder ACLs ignore umask: without this the key is world-readable
      cat updater/deploy_key.pub
      ```
      (If the NAS has no `ssh-keygen`, use the updater image: `./beaconctl compose --profile updater run --rm --no-deps --entrypoint ssh-keygen updater -t ed25519 -N "" -C beacon-staging-updater -f /stack/updater/deploy_key`.)
   2. On GitHub, go to the repository's Settings → Deploy keys → Add deploy key. Paste `deploy_key.pub`, title it `beacon-staging NAS updater`, and leave **Allow write access** off. With the GitHub CLI: `gh repo deploy-key add deploy_key.pub --title "beacon-staging NAS updater"`, which is read-only by default.
   3. Check that `REPO_SSH_URL` in `.env` is the repository's SSH address (`git@github.com:<owner>/<repo>.git`). The first deploy fills it in from the Mac checkout's `origin`.
   4. Start the updater: `./beaconctl compose --profile updater up -d --build updater`, then watch it with `./beaconctl logs updater`.

## Everyday use

**From the Mac:**

```sh
source scripts/dev/env.sh
scripts/deploy-nas.sh --dry-run            # show the plan; builds nothing and doesn't connect
scripts/deploy-nas.sh                      # build, upload and deploy the current commit
scripts/deploy-nas.sh --allow-dirty        # deploy uncommitted work (tag ends in -dirty-<time>)
scripts/deploy-nas.sh --allow-older-stack  # deploy an older commit, though the NAS has newer stack files
```

A push deploy also rebuilds the auto-updater, if it's running, from the stack files it installed. If that rebuild fails, the deploy still counts, and the script says so and prints the command to try again.

To run `beaconctl` from the Mac, add this helper to your shell:

```sh
beaconctl() { (. ~/.config/beacon/nas.env && ssh -i "$NAS_KEY" -p "${NAS_PORT:-22}" -o BatchMode=yes -o LogLevel=ERROR \
  "$NAS_USER@$NAS_HOST" "DOCKER='$NAS_DOCKER' ${NAS_STACK_DIR:-/volume1/docker/beacon-staging}/beaconctl $*"); }
```

(`BatchMode=yes` makes it fail at once instead of asking for a password when the key doesn't work. `LogLevel=ERROR` hides the warning that the NAS's SSH server lacks post-quantum key exchange.) On the NAS itself, run `cd /volume1/docker/beacon-staging` and then `./beaconctl …`.

| Command | What it does |
|---|---|
| `beaconctl status` | Running version, commit, readiness, last deploy, backups (and a warning when the newest full backup is over 36 hours old, no backup has been tried for 36 hours, the last one failed, the backup service isn't running, or a backup is dated in the future), what full-backup restores kept and how to discard it, updater state, containers |
| `beaconctl logs [service] [-f]` | Recent logs of `beacon`, `postgres`, `backup` or `updater` (default: all, last 200 lines) |
| `beaconctl rollback` | Deploy the previous version again, with the same checks. The database stays as it is (see below). |
| `beaconctl start` | Start the version `.env` names again, after a failure left Beacon stopped. PostgreSQL is started as it is, never recreated: starting Beacon through Compose without `--no-deps` brings PostgreSQL up too, and Compose 2.32 and later recreate it on the volume `compose.yaml` names, maybe an empty one. Refuses while `RESTORING` exists or when the database is empty. |
| `beaconctl setup-token` | Print the one-time token for the first-run `/setup` page (0.0.2 and later) |
| `beaconctl backup` | Dump the database into `backups/` now |
| `beaconctl restore <file> --yes` | Replace the database with a dump (see [Restoring a database dump](#restoring-a-database-dump)) |
| `beaconctl full-backup` | Take a full backup (the database and the media) into `backups/full/` now; it prints the backup's name |
| `beaconctl verify-backup <name>` | Check a full backup against its checksums (and that it holds only plain files and folders, no symbolic links) |
| `beaconctl restore-backup <name>` | Replace the database and the media with a full backup; asks you to type its name (see [Restoring a full backup](#restoring-a-full-backup)) |
| `beaconctl undo-restore <stamp> --yes` | Put back the database and media from before that restore |
| `beaconctl discard-restore-leftovers [--stamp <stamp>] [--yes]` | List (with `--yes`, delete) the data a restore kept. With more than one restore's data kept, `--stamp` says which; it refuses while `RESTORING` exists or `NEEDS_ATTENTION` is about a restore |
| `beaconctl deploy beacon-staging:<tag>` | Deploy an image that's already on the NAS |
| `beaconctl resolve` | Clear `NEEDS_ATTENTION` once you've fixed what it describes, so deploys run again |
| `beaconctl compose <args>` | Docker Compose for this stack, e.g. `compose ps` or `compose --profile updater restart updater` |

`rollback` doesn't touch the database. If the newer version changed it in a way the older one can't handle, the rollback fails safely and the newer version starts again. To return to the data as it was before an upgrade, restore that upgrade's dump: it's named after the version that was running when it was taken.

### The Current deployment page

Owners and admins see what's running and what it uses in Beacon itself: **Admin › Deployment** (`/admin/deployment`), which the footer also links to (Nunki, see `docs/plans/2027-01-02-nunki-deployment-stats.md`). It needs nothing from the stack: no compose change, no extra mount, no capability.

- **Memory and CPU** come from the container's cgroup v2 files in `/sys/fs/cgroup` (`memory.current`, `memory.stat`, `memory.max`, `cpu.stat`, `cpu.max`), which Docker mounts read-only in every container, private to it, and which the nonroot user can read. They cover the server and its media workers. On a Docker with cgroup v1, or a container sharing the host's cgroup namespace, the page shows the server process's own figures from `/proc/self` and says so. The stack sets no memory limit, so the memory meter measures against the machine's memory (`MemTotal`).
- **Disk:** the database's size (`pg_database_size`), the media stored (the media table's sizes, kept by triggers), and the free and total space of the volume under `BEACON_MEDIA_DIR` (`statvfs`; on the NAS that's the Docker volume's file system, `/volume1`).
- **Over time:** a sampler in the server writes one row a minute into `deployment_samples` (kept 48 hours) and rolls them into hourly rows (kept 90 days): a few thousand small rows at most, included in the database dumps. One process samples at a time (an advisory lock).
- It shows no host names, paths, environment or anything about the NAS's other containers.

### The auto-updater

- It polls `main` every 60 s, and acts only when `main` **moves** past the commit it last handled (`updater/last-main`). A push from the Mac or a manual rollback stays in place until the next release.
- If `main`'s commit is already running (because you pushed it from the Mac) or already built, it skips the build.
- **Frugal builds.** The NAS's memory is shared with many other services, so a build never starts while the NAS has less than 2 GiB available: the build container's 1.5 GiB cap plus 512 MiB for everything else. It waits for a later poll and logs once that it's waiting. (The NAS usually has 1.9–2.6 GiB available, so some polls wait.) While a build runs, a watchdog checks every 5 s: if the NAS drops below 512 MiB available (its other services grew), it stops the build container, logs why, and tries again 10 minutes later. That doesn't count as a failure, and the layers already built are kept. When it starts, the updater logs whether Docker's swap accounting works: without it (`docker info` says "No swap limit support"), the cap doesn't cover swap. Builds run in their own BuildKit container (`beacon-staging-builder`), capped at 1.5 GiB without swap and with a low CPU weight (`cpu-shares` 256 against Docker's default 1024, so other services win when they compete for the CPU), one build step at a time, with 2 cargo jobs and no LTO. If a build hits the cap, that build fails ("cannot allocate memory" in its log) and nothing else on the NAS is affected. No build starts with less than 5 GB free on the volume (it waits and logs that once). The builder's cache is trimmed to 10 GB after every build, failed ones included, and other apps' build caches are never touched.
- While `NEEDS_ATTENTION` or `RESTORING` exists, it neither builds nor deploys (see [When Beacon needs a person](#when-beacon-needs-a-person)). If a deploy ends with status 2 but `beaconctl` couldn't write `NEEDS_ATTENTION` (a full disk, say), the updater writes it; if it can't either, it holds every deploy until it's restarted (`beaconctl compose --profile updater restart updater`), and says so in its log.
- A commit whose build or deploy failed is written to `updater/failed` and isn't retried until `main` moves again. To retry it, delete that file: `rm updater/failed`.
- Deleting `updater/last-main` makes the updater handle `main`'s current commit again: after a manual rollback or a push from the Mac, that deploys `main` (building it first if its image is gone). If that commit is already running, it only records it: nothing is rebuilt or redeployed.
- Each build's log goes to `updater/build-<sha7>.log` (the newest 5 are kept).
- The updater only builds and deploys images. Changes to `compose.yaml`, `beaconctl` or the updater itself arrive with the next `scripts/deploy-nas.sh`; until then the updater logs a note that they differ.
- **Releases that need new stack files.** `deploy/nas/stack-version` numbers the stack files, and goes up when a release can't run with the old ones (version 2, with 0.0.4: the media volume; version 3, with the release after 0.0.34: the `beacon` service without `init: true`, which that release refuses to run behind). The push deploy copies it to `stack-version` with them. Before it builds or deploys a commit, the updater compares the commit's number with the installed one. If the commit needs newer stack files, it deploys nothing, logs why and writes `NEEDS_ATTENTION` ("Needs stack version 2: …"), so a release never starts with an old `compose.yaml`. Run `scripts/deploy-nas.sh`: it goes ahead despite that note, installs the stack files, clears the note and deploys. `beaconctl resolve` alone doesn't help: the updater stops again. The commit isn't marked failed, so the updater deploys `main` once the stack files are new enough, if the push didn't already. (The server's required `BEACON_MEDIA_DIR` is a second line of defence: without the media volume, 0.0.4 doesn't start and is rolled back.) Updaters installed before stack versions existed don't check them: to have the check for 0.0.4 itself, run `scripts/deploy-nas.sh` from a checkout that has `deploy/nas/stack-version` (`develop` once it has it) before releasing; otherwise run it straight after the release.
- **Older stack files.** The push deploy installs the stack files of the checkout it runs from. From a checkout with a lower `deploy/nas/stack-version` than the NAS's `stack-version` (an older commit, say), it stops before building, because it would put older stack files back. `--allow-older-stack` deploys that commit anyway. Checkouts from before this check don't stop at all. So after deploying an older commit from the Mac, either way, run `scripts/deploy-nas.sh` again from a current checkout as soon as you're done: until then, the NAS runs the older stack files, the updater included.
- To pause it: `beaconctl compose --profile updater stop updater` (it comes back after a NAS reboot). A stop waits up to 10 minutes for a deploy in progress to finish. A build in progress is stopped within seconds and starts again when the updater does (the layers already built are kept). To turn it off until you start it again: `beaconctl compose --profile updater rm --stop --force updater`.

### When Beacon needs a person

Some failures can't be fixed by an automatic rollback. `beaconctl` then exits with status 2 and writes `NEEDS_ATTENTION` in the stack directory, with what happened and what to do:

| What happened | State it leaves | What to do |
|---|---|---|
| A deploy failed and its dump couldn't be restored | Beacon's container is removed, not just stopped, so a reboot (`restart: always`) can't start it on an empty database. `.env` names the version that matches the dump. | Fix the cause (`beaconctl logs postgres`), then `beaconctl restore <the dump it names> --yes` |
| A deploy was cancelled before the new version started (the backup failed, `.env` couldn't be written, `beaconctl` stopped), and the previous version didn't start again | Nothing runs; the database wasn't changed | `beaconctl logs beacon`, then `beaconctl start` |
| A deploy failed, the dump was restored, but the previous version isn't healthy either | The previous version is left running, in case it recovers by itself | `beaconctl status`, `beaconctl logs beacon` |
| `beaconctl restore` couldn't load the dump | Beacon's container is removed | `beaconctl restore <the safety dump it names> --yes` |
| `beaconctl restore`, or a rollback's restore, failed before it touched the database (it couldn't be dropped, and PostgreSQL confirms it's still there) | Beacon's container is removed; the database is unchanged (after a rollback, it holds what the failed version left) | Fix the cause (`beaconctl logs postgres`), then restore again; after a plain restore, `beaconctl start` also brings Beacon back as it was |
| `beaconctl restore` loaded the dump, but the running version isn't healthy with it | The version is left running | Deploy the version the dump came from, or restore the safety dump |
| A deploy found the database empty, though `.env` names a version that was deployed: its data was lost (an interrupted restore, a removed volume) or isn't on this volume. There's no exception. | Nothing is stopped or deployed (status 3). After a switch of database volume, Beacon is stopped (its container removed) and the data is still on the old volume. | `beaconctl restore <the newest good dump> --yes`, then `beaconctl resolve`. To start over on the empty database on purpose, empty `BEACON_IMAGE_TAG` in `.env` instead. |
| A deploy found PostgreSQL on another volume than `compose.yaml` names, and `.env` doesn't ask for that switch | Nothing is stopped or changed (status 3) | Install a `compose.yaml` that names the volume with the data, or switch on purpose (see [Switching the database volume](#switching-the-database-volume)) |
| A switch of database volume failed after PostgreSQL lost the old volume (it isn't healthy on the new one, say), or PostgreSQL couldn't be asked about the data afterwards | Beacon is stopped, its container removed; the data is still on the old volume | `beaconctl logs postgres`; once PostgreSQL is healthy, load a dump taken before the switch (`beaconctl restore … --yes`) |
| A switch of database volume failed while PostgreSQL still had the old volume, and Beacon, stopped for it, didn't start again | Nothing runs; the database wasn't changed | `beaconctl logs beacon`, then `beaconctl start` |
| The updater found a commit on `main` that needs newer stack files than the ones installed (written by the updater, not `beaconctl`; its first line starts "Needs stack version") | Nothing was built or deployed; the running version carries on | `scripts/deploy-nas.sh` on the Mac: it installs the stack files, clears this note and deploys |
| A restore was interrupted (`beaconctl` killed, the NAS restarted) | `RESTORING` is left behind, the database may be empty or gone, and there may be no `NEEDS_ATTENTION` | `beaconctl restore <the dump RESTORING names> --yes` (it still tries a safety dump, and goes on without one if there's no database to save) |
| `beaconctl restore-backup` failed partway through its switch, or was interrupted during it | Beacon is stopped; `RESTORING` stays; nothing was deleted (the databases `beacon`, `beacon_restore`, `beacon_before_restore_<stamp>` and the media folders `objects`, `objects.restoring`, `objects.before-restore-<stamp>` hold what got that far) | Fix the cause (`beaconctl logs postgres`), then put back the data from before: `beaconctl undo-restore <stamp> --yes` (the stamp is in `NEEDS_ATTENTION` and `RESTORING`; an undo that's cut short carries on when run again), then `beaconctl resolve`. Restoring again on top is refused until then: it would file the half-restored data as "the data from before" and hide the real one. |
| `beaconctl restore-backup` restored the backup, but the running version isn't healthy with it | It's left running | Deploy the version the backup came from, or `beaconctl undo-restore <stamp> --yes`; then `beaconctl resolve` |
| `beaconctl restore-backup` or `undo-restore` couldn't stop Beacon | Nothing was switched, and what the restore staged is removed; Beacon may or may not be running | Check Docker and `beaconctl status` (if Beacon isn't running: `beaconctl start`); then `beaconctl resolve`, and restore or undo again |
| `beaconctl undo-restore` failed while carrying on from a restore (or undo) that didn't finish, even if the undo itself changed nothing | Beacon stays stopped (the data may be half-way); `RESTORING` stays | Fix the cause (`beaconctl logs postgres`), run `beaconctl undo-restore <stamp> --yes` again, then `beaconctl resolve` |

Every restore writes `RESTORING` before it drops the database, and removes it once the dump is loaded, or when the database couldn't be dropped and PostgreSQL confirms it's still there. (`psql` can report a failure after the server dropped it, say when the connection breaks: if the database is gone, or PostgreSQL can't be asked, `RESTORING` stays.) If it can't write `RESTORING` (a full disk), it doesn't touch the database at all. While `NEEDS_ATTENTION` or `RESTORING` exists, `beaconctl deploy` and `beaconctl rollback` refuse to run (status 3), so nothing deploys on top of a broken database: `scripts/deploy-nas.sh` stops before it builds anything (except for the updater's note asking for newer stack files, which it clears once it has installed them), and the updater waits (its log says why). `restore`, `status` and `logs` still work, and so does `backup`, except while `RESTORING` exists (it would dump an empty database and push good dumps out). `beaconctl status` shows their content at the top. A restore that finishes removes `RESTORING`. Once Beacon is fine again, clear `NEEDS_ATTENTION`:

```sh
beaconctl resolve
```

## Backups

The `backup` service takes a **full backup every night** at 02:30 UTC (`BEACON_BACKUP_TIME`): the database and the media, consistent with each other, into `backups/full/<UTC time>/`. Nothing needs starting by hand: a deploy that finishes starts it if it isn't running, and it comes back after a reboot. `beaconctl full-backup` takes one now (before an upgrade you're unsure of, or for the [restore drill](restore-drill.md)).

**What's in one:**

| File | What it is |
|---|---|
| `database.pgdump` | The database, `pg_dump --format=custom`, checked by reading it back to the end with `pg_restore` |
| `media/objects/…` | Every file of the media volume's `objects/` (not `tmp/`, uploads in progress). A file the previous backup has, unchanged, is a hard link to it, so each backup is complete on its own while unchanged media takes space once |
| `tables` | Every table's exact row count, counted in the dump's own snapshot; a restore compares the restored database with it |
| `schema`, `info` | PostgreSQL's version and the newest migration; when, how long, sizes and counts |
| `SHA256SUMS` | A checksum for every other file: `beaconctl verify-backup <name>` checks them, and a restore checks them first |

A backup is written as `backups/full/.partial-<name>/` and renamed only once it's complete and checked, so a run that fails or is killed never leaves something that looks like a backup. It doesn't contain `.env` or the updater's deploy key, on purpose: nothing in them is needed to bring the data back (the database password is the stack's own, and a restore works with a new one), and backups get copied to places secrets shouldn't go. Keep a note of the settings you changed from their defaults in your password manager instead.

**Consistency.** The backup takes the server's clean-up lock (a PostgreSQL advisory lock) before the database's snapshot and holds it until the media is copied, so the hourly clean-up can't delete the files of media that's still in the dump meanwhile (that hour's clean-up is skipped). The dump is taken from exactly the snapshot the row counts come from. Files uploaded while a backup runs may be in it without their rows: they're never served, and take a little space. The reasoning, with the code it rests on, is in `docs/plans/2027-01-02-hadar-backups.md` (decision 4).

**When.** A backup is due when there's none since the latest 02:30 UTC. So a NAS that was off then takes one 10 minutes after it starts, a failed run is tried again every hour until one works, and `beaconctl full-backup` after 02:30 counts as that day's. A backup and a deploy never overlap: a running backup holds `backups/full/.lock`, and deploys, rollbacks and restores wait for it (up to 15 minutes, as for the deploy lock; the updater then tries again), and the other way round (a backup waits up to an hour, then fails and is tried again).

**Retention:** the newest backup of each of the last 7 days that have one, of each of the last 4 weeks (Monday to Sunday), and of each of the last 3 months (`BEACON_BACKUP_KEEP_DAILY`, `_WEEKLY`, `_MONTHLY`): at most 14. Days, weeks and months are counted among those that have a backup, so after a long stop nothing is deleted just for being old. The newest good backup is never deleted.

**Free space.** `backups/` shares `/volume1` with PostgreSQL and the NAS's other apps, so before it writes anything a run works out what it needs: the media it would copy (what's hard-linked takes no room; the first run copies all of it), the dump (twice the last one, or the database's size on disk before the first), and 1 GiB to spare. With less free, it doesn't start, and says how much it needs.

**Is it working?** `beaconctl status` shows the full backups (`Full …`): how many, the newest, and how the last attempt went, with a warning when the newest is more than 36 hours old, no backup has been tried for 36 hours, the last attempt failed, or the backup service isn't running. A backup dated in the future (the NAS clock was wrong, or is) gets a warning too; it doesn't count when the service decides whether a backup is due, so the nightly runs carry on. `backups/full/status` has the same (`last_success`, `last_success_at`, `last_attempt_at`, `last_result`), and `beaconctl logs backup` each run's steps.

### Copies off the NAS

**A backup on the NAS's own disks doesn't survive losing the NAS**: a failed disk, a fire, a theft, ransomware on the LAN. The backups here cover mistakes, bad releases and a damaged database. For the rest, copy `backups/full/` somewhere else, and keep history there:

- **A UGOS backup job** of `/volume1/docker/beacon-staging/backups/full` to a USB disk, another NAS or a cloud target, keeping versions, scheduled after 04:00 UTC (after the night's backup).
- **Or from the Mac**, into a folder that Time Machine backs up (so a deletion or an encryption on the NAS doesn't wipe the only other copy):
  ```sh
  . ~/.config/beacon/nas.env
  rsync -aH --delete -e "ssh -i $NAS_KEY -p ${NAS_PORT:-22} -o LogLevel=ERROR" \
    "$NAS_USER@$NAS_HOST:/volume1/docker/beacon-staging/backups/full/" ~/BeaconBackups/full/
  ```
  `-H` keeps the hard links: without it, every backup's media is stored in full.
- **And now and then**, a copy on a disk that then stays unplugged.

To restore from a copy, put the backup's folder back into `backups/full/` (with `rsync -aH`), check it with `beaconctl verify-backup <name>`, and restore it as below. The [restore drill](restore-drill.md) includes this. Restore it before the next nightly run, or stop the backup service first (`beaconctl compose stop backup`): every run prunes by date, so a backup older than retention keeps, or a second one from a day that already has a newer one, is removed like any other. A restore that succeeds starts the service again; otherwise `beaconctl compose up -d --no-deps backup` does.

## Restoring a full backup

The owner does this (agents don't): from the Mac with `scripts/restore-nas.sh <name>`, or on the NAS with `beaconctl restore-backup <name>`. Both refuse without a backup's name (there's no default), list the backups there are, and ask you to type the name of the one you chose. [The restore drill](restore-drill.md) goes through it step by step, with what to check afterwards.

What it does:

1. While Beacon keeps running: checks the backup's checksums; restores its database into a new database, `beacon_restore`, in one transaction; compares every table's row count with the backup's; copies its media into `objects.restoring` in the media volume, after checking there's room. If anything fails, it removes what it staged and stops: nothing was changed, and Beacon never stopped.
2. Writes `RESTORING`, and stops Beacon (its container removed, so a reboot can't start it halfway).
3. Swaps the databases in one transaction (`beacon` becomes `beacon_before_restore_<stamp>`, `beacon_restore` becomes `beacon`), then the media folders (`objects` becomes `objects.before-restore-<stamp>`, `objects.restoring` becomes `objects`). If the media can't be moved, the database swap is undone and the old version starts again on the old data.
4. Removes `RESTORING`, starts the version `.env` names and waits until it's healthy.

The data from before is **kept**: `beaconctl undo-restore <stamp> --yes` puts it back (keeping the restored copy; it refuses a stamp that kept nothing, and, while `RESTORING` exists, any stamp but the one it names), and `beaconctl discard-restore-leftovers --stamp <stamp> --yes` deletes what that restore kept once you're happy (without `--yes` it lists it). Only one restore's data from before is kept at a time: another restore is refused until it's discarded or undone, so it can never end up renamed out of reach. So a restore needs room for a second copy of the database and of the media, each with a tenth to spare, plus 1 GiB; it checks before it stages anything (against the media volume's free space: both Docker volumes live on the same file system). It refuses to discard anything while `RESTORING` exists. Until it's discarded, `beaconctl status` says what each restore kept (a `Restores` line per database it left), so the space isn't forgotten. A backup from a newer version than the one running restores, but Beacon won't be healthy on it: `NEEDS_ATTENTION` then says to deploy that version or undo the restore.

## Restoring a database dump

Dumps are in `backups/`. The name says when the dump was taken (UTC) and which version was running, e.g. `beacon-20261230T221500Z-0.0.1-abc1234.sql.gz`. Every deploy, rollback and restore takes one first, and `beaconctl backup` takes one on demand. The newest 14 are kept: copy them off the NAS for anything longer, e.g. with a UGOS backup job on the `docker` shared folder, or `ssh … "tar -C /volume1/docker/beacon-staging -cf - backups" | tar -xf - -C ~/beacon-backups`.

1. Pick the dump and restore it:
   ```sh
   beaconctl restore backups/beacon-20261230T221500Z-0.0.1-abc1234.sql.gz --yes
   ```
   It takes a safety dump of the current database first (`…-pre-restore.sql.gz`), stops Beacon, restores into a fresh database, starts the current version again and checks it. A newer version can run on an older dump, because it migrates the database forward on startup.
2. If the dump comes from a **newer** version than the one running, the restore reports that Beacon isn't healthy. Deploy the version named in the file instead: `beaconctl deploy beacon-staging:<that tag>`. If that image is no longer on the NAS, check out that commit on the Mac and run `scripts/deploy-nas.sh` (with `--allow-older-stack` if it says the NAS has newer stack files). When you're done, run `scripts/deploy-nas.sh` again from a current checkout, to put the current stack files back (see [The auto-updater](#the-auto-updater)).
3. To undo the restore, restore the safety dump the same way.

**Media isn't in the dumps.** They hold the database only: the photos and files in `beacon-staging_media` stay as they are through a restore, and the restored database keeps using them. That's safe because media files never change once written and are named by their ID, so a file can't come to stand for another upload. Files uploaded after the dump was taken are left on the volume with nothing pointing at them. A dump older than the clean-up's grace periods (24 hours for uploads never attached, 30 days for detached attachments) can point at files the clean-up has removed since: those show as missing. To bring back the media too, restore a [full backup](#restoring-a-full-backup).

By hand, from `/volume1/docker/beacon-staging` (the same steps `beaconctl restore` runs):

```sh
./beaconctl compose rm -sf beacon     # removed, not stopped: a reboot can't bring it back mid-restore
./beaconctl compose exec -T postgres psql -U beacon -d postgres \
  -c 'DROP DATABASE IF EXISTS beacon WITH (FORCE)' -c 'CREATE DATABASE beacon OWNER beacon'
{ echo 'BEGIN;' && gunzip -c backups/<file>.sql.gz && echo 'COMMIT;'; } |
  ./beaconctl compose exec -T postgres psql -U beacon -d beacon -v ON_ERROR_STOP=1 -q
./beaconctl compose up -d --no-deps beacon   # --no-deps: leave PostgreSQL as it is
```

The load is one explicit transaction: if the stream is cut short, nothing of it is committed (`--single-transaction` would commit whatever arrived).

## Settings

`.env` in the stack directory:

| Key | Default | Meaning |
|---|---|---|
| `BEACON_STACK_DIR` | `/volume1/docker/beacon-staging` | The stack's absolute path. Bind mounts use it, so they also work when Compose runs inside the updater, which sees the stack at `/stack`. |
| `BEACON_HOST_PORT` | `8100` | Port of the web app and API |
| `POSTGRES_PASSWORD` | random, hex | Database password. Use hex only: it goes inside a URL, where `/ # ? @ :` break parsing and `%XX` silently changes it. |
| `BEACON_IMAGE_TAG`, `BEACON_PREVIOUS_TAG` | set by `beaconctl` | Running and previous image tags |
| `REPO_SSH_URL` | from the Mac's `origin` | Repository the updater watches |
| `UPDATER_BRANCH` | `main` | Branch the updater deploys |
| `UPDATER_INTERVAL` | `60` | Seconds between polls (plus up to 15 s of jitter) |
| `UPDATER_CARGO_JOBS` | `2` | Parallel rustc jobs in NAS builds |
| `UPDATER_CARGO_LTO` | `off` | Release LTO setting for NAS builds (`off`, `thin`, or empty to keep `Cargo.toml`'s) |
| `UPDATER_BUILD_MEMORY` | `1536m` | Memory cap of the build container (empty: Docker's default builder, uncapped) |
| `UPDATER_MIN_AVAILABLE_MB` | the cap + 512 (`2048`) | MemAvailable a build waits for before it starts |
| `UPDATER_WATCHDOG_MB` | `512` | A running build is stopped (and retried later) when MemAvailable drops below this |
| `UPDATER_MIN_FREE_GB` | `5` | Free disk (GB) on the stack's volume a build needs before it starts |
| `BEACON_BACKUP_TIME` | `02:30` | When the nightly full backup runs, `HH:MM` in UTC |
| `BEACON_BACKUP_KEEP_DAILY`, `BEACON_BACKUP_KEEP_WEEKLY`, `BEACON_BACKUP_KEEP_MONTHLY` | `7`, `4`, `3` | How many full backups to keep: the newest of each of the last so many days, weeks and months that have one. Daily must be at least 1. |
| `BEACON_SWITCH_DB_VOLUME` | empty | Lets a deploy switch PostgreSQL to this volume when `compose.yaml` names it and PostgreSQL has another one mounted. It starts empty there. See [Switching the database volume](#switching-the-database-volume). |
| `BEACON_LOG` | `info` | Server log filter |
| `BEACON_PUBLIC_URL` | empty | The address people use, if it isn't `http://<nas>:<port>` (e.g. behind a proxy). Requests from that origin pass the server's origin check. Read from 0.0.2 on. |
| `BEACON_TRUSTED_PROXIES` | empty | Reverse proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` headers the server believes: a comma-separated list of IPs or CIDRs. Empty ignores those headers. Leave it empty when people reach the NAS port directly (Docker's port publishing shows their real addresses); set it to the proxy's address or network when Beacon sits behind Caddy or another reverse proxy. Read from 0.0.2 on. |
| `BEACON_UPLOAD_MAX_MB` | `100` | The largest upload, in MiB: a whole number from 1 to 2048. Image files over 128 MiB are refused whatever it says. Read from 0.0.4 on. |
| `BEACON_MEDIA_WORKER_MEMORY_MB` | empty (1024) | The most address space the process that reads and decodes one image (`beacon-media-worker`) may have, in MiB: 256 to 4096. Each gets what its image needs, up to this. Read by the release after 0.0.34. |
| `BEACON_LINK_PREVIEWS` | `on` | `on` or `off`. Off, Beacon fetches no link previews and shows none. Read from 0.0.4 on. |
| `BEACON_LINK_PREVIEW_DENY` | empty | Addresses link previews never fetch from, on top of the built-in rules, which allow only public addresses on ports 80 and 443: a comma-separated list of IPs or CIDRs. List the public address the NAS's network reaches the internet from, so a preview can't come back into the LAN through the router. Read from 0.0.4 on. |
| `BEACON_HSTS_MAX_AGE` | empty (off) | HSTS: seconds browsers should reach Beacon over HTTPS only, sent on requests Beacon takes to be HTTPS (browsers ignore it on the plain-HTTP port). **Leave it empty while Beacon shares the NAS's host name:** HSTS covers every port of a name, so `https://<nas-name>` with HSTS would make browsers upgrade `http://<nas-name>:<any port>` too (the NAS's other apps and its admin page) for as long as it says. Set it only once Beacon has a host name of its own behind a TLS proxy; start with `300`, check every other app on that name still opens, then raise it (a year is `31536000`). `0` tells browsers to forget an earlier value. The stack file passes it on from the release after 0.0.48; run `scripts/deploy-nas.sh` once to install that file. |
| `BEACON_SAMPLE_DATA` | `on` | Lets the organisation's owners add a made-up organisation (people, reporting lines, groups, posts and activity) from Admin > Sample data, and remove it again. On by default on this staging stack only; the server's own default, and the self-hosting stack's, is `off`. `off` turns it off here. Read from 0.0.6 on. |

`BEACON_PUBLIC_URL` and `BEACON_TRUSTED_PROXIES` are read by Beacon 0.0.2 and later; 0.0.1 ignores them. `BEACON_UPLOAD_MAX_MB`, `BEACON_LINK_PREVIEWS` and `BEACON_LINK_PREVIEW_DENY` are read by 0.0.4 and later, and `BEACON_SAMPLE_DATA` by 0.0.6 and later. After changing any of them, run `beaconctl start` to recreate the container with the new values. Beacon refuses to start with a value it can't use, and `beaconctl logs beacon` says which. After changing updater settings, run `beaconctl compose --profile updater up -d updater`; after changing backup settings, `beaconctl compose up -d --no-deps backup`. A new `UPDATER_BUILD_MEMORY` recreates the build container and keeps its cache. If NAS builds keep hitting the memory cap, raise `UPDATER_BUILD_MEMORY` (the memory builds wait for follows it), or deploy from the Mac. `scripts/deploy-nas.sh` reads `NAS_PORT` (default 22), `NAS_STACK_DIR` and `NAS_PLATFORM` (default `linux/amd64`) from `nas.env` when they're set.

## Build times

| Build | Mac (Docker Desktop, cross-compiled to amd64) | NAS (N100, 2 jobs, capped) |
|---|---|---|
| Cold, with a stub server (toolchain set-up: Zig download 46 s, cargo-chef and cargo-zigbuild 18 s) | 83 s | not measured yet |
| Code-only change (dependency layers cached) | 1–3 s with the stub | not measured yet |

Record real numbers here after the first full build of the server. The research estimate for the N100 with 2 jobs is 25–45 min cold and 4–10 min for a code-only change.

## Troubleshooting

- **A deploy failed.** Its output says which step failed. The push deploy's full output is in `logs/deploy-<time>.log`, the history in `deploy.log`, and the failed version's last log lines are printed before the rollback. `beaconctl status` shows what's running now.
- **A deploy is refused with status 3.** `NEEDS_ATTENTION` exists: `beaconctl status` shows why. See [When Beacon needs a person](#when-beacon-needs-a-person).
- **"Another deploy is running".** `beaconctl` waits up to 15 minutes for the lock, then exits with status 75. The updater retries on its next poll.
- **Beacon isn't answering after a NAS reboot.** All containers use `restart: always`. Check with `beaconctl status`, then `beaconctl start`.
- **The updater does nothing.** `beaconctl logs updater` says why: no deploy key yet, `REPO_SSH_URL` unset, a failed commit waiting for a new one, a build waiting for memory, or a release that needs newer stack files (run `scripts/deploy-nas.sh`).
- **The nightly backup failed** (`beaconctl status` warns). `beaconctl logs backup` and `backups/full/status` say why: not enough free space, a deploy holding the lock for over an hour, PostgreSQL unreachable, a file in the media volume the server can't have made. It tries again every hour; `beaconctl full-backup` tries now.
- **Disk space.** The updater doesn't start a build with less than 5 GB free. Full backups: `du -sh backups/full` (hard links are counted once); restores keep the data from before until `beaconctl discard-restore-leftovers --yes`. Images: `docker image ls beacon-staging`. The updater's build cache: `beaconctl compose --profile updater exec updater docker buildx du --builder beacon-staging-builder`.
