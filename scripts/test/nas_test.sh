#!/usr/bin/env bash
#
# Tests for the NAS tooling (deploy/nas/beaconctl), run against the fake Docker, curl and
# flock in scripts/test/fake/. Nothing touches a real Docker daemon or the NAS.
#
#   scripts/test/nas_test.sh
#
# Needs bash (3.2 is fine), gzip and the usual Unix tools.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FAKEBIN="$ROOT/scripts/test/fake"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); }
fail() { FAIL=$((FAIL + 1)); printf '  ✗ %s\n' "$*"; }
assert_eq() {  # <expected> <actual> <what>
  if [ "$1" = "$2" ]; then pass; else fail "$3"; printf '      expected: %s\n      actual:   %s\n' "$1" "$2"; fi
}
assert_ok() { local what="$1"; shift; if "$@" > /dev/null 2>&1; then pass; else fail "$what"; fi; }
assert_fails() { local what="$1"; shift; if "$@" > /dev/null 2>&1; then fail "$what"; else pass; fi; }
section() { printf '%s\n' "-- $*"; }

TMP="$(mktemp -d)"
trap 'chmod -R u+w "$TMP" 2> /dev/null; rm -rf "$TMP"' EXIT
exec 3>&1  # for diagnostics from inside assertions

# ---------------------------------------------------------------- helpers

N=0
# new_stack: a fresh stack directory (beaconctl, compose.yaml, .env) and fake Docker state.
new_stack() {
  N=$((N + 1))
  STACK="$TMP/stack$N"
  FAKE="$TMP/fake$N"
  export FAKE
  mkdir -p "$STACK" "$FAKE"
  cp "$ROOT/deploy/nas/beaconctl" "$ROOT/deploy/nas/compose.yaml" "$STACK/"
  mkdir -p "$STACK/backup" "$STACK/backups"
  cp "$ROOT/deploy/nas/backup/beacon-backup" "$STACK/backup/"
  printf '%s\n' "BEACON_STACK_DIR=$STACK" BEACON_HOST_PORT=8100 POSTGRES_PASSWORD=0123abcd \
    BEACON_IMAGE_TAG= BEACON_PREVIOUS_TAG= > "$STACK/.env"
  echo data > "$FAKE/db"
}
rev() { printf '%s%033d' "$1" 0; }  # a 40-character commit from a 7-character prefix
# image <tag> <revision> [behaviour]: an image on the fake NAS (behaviour: never-ready, down).
image() {
  mkdir -p "$FAKE/tags" "$FAKE/ids"
  echo "$2 amd64" > "$FAKE/ids/sha256=$2"
  echo "sha256:$2" > "$FAKE/tags/beacon-staging=$1"
  if [ -n "${3:-}" ]; then echo "$3" > "$FAKE/behaviour-$2"; fi
}
# ctl <args>: run the stack's beaconctl; its output goes to $OUT.
OUT="$TMP/out"
ctl() {
  (cd "$STACK" && PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker" HEALTH_TIMEOUT=0 LOCK_TIMEOUT=0 \
    ./beaconctl "$@") > "$OUT" 2>&1
}
rc() { ctl "$@"; echo $?; }
env_of() { sed -n "s/^$1=//p" "$STACK/.env" | tail -n 1; }
# set_env <key> <value>: change a setting in .env, as a person would by hand.
set_env() {
  awk -v k="$1" -v v="$2" 'index($0, k "=") == 1 { print k "=" v; next } { print }' \
    "$STACK/.env" > "$TMP/env.new" && cat "$TMP/env.new" > "$STACK/.env"
}
running() { if [ -f "$FAKE/beacon" ]; then awk '$1 == "running" { print $2 }' "$FAKE/beacon"; fi; }
# reboot: the NAS restarts, and Docker starts every container with restart: always again, the
# ones stopped by hand too (a removed container stays gone).
reboot() {
  if [ -f "$FAKE/beacon" ]; then sed 's/^exited /running /' "$FAKE/beacon" > "$FAKE/beacon.tmp" && mv "$FAKE/beacon.tmp" "$FAKE/beacon"; fi
}
tag_id() { cat "$FAKE/tags/beacon-staging=$1" 2> /dev/null; }
db() { cat "$FAKE/db"; }
dumps() { ls -1 "$STACK/backups" 2> /dev/null | grep -c '\.sql\.gz$'; }
show_output() { sed 's/^/      | /' "$OUT"; }
# logged <text>: deploy.log has it. When it doesn't, show deploy.log's tail and the last output
# (on fd 3, the test's own output, which assert_ok doesn't silence).
logged() {
  grep -qF -- "$1" "$STACK/deploy.log" && return 0
  { echo "      deploy.log ends with:"; tail -n 3 "$STACK/deploy.log" 2> /dev/null | sed 's/^/      | /'
    echo "      last output:"; tail -n 8 "$OUT" | sed 's/^/      | /'; } >&3
  return 1
}

R1="$(rev 1111111)"
R2="$(rev 2222222)"
R3="$(rev 3333333)"

# ---------------------------------------------------------------- deploy

section "beaconctl deploy: first deploy, upgrade, no-op"
new_stack
image 0.0.1-1111111 "$R1"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a first deploy succeeds"; show_output; fi
assert_eq 0.0.1-1111111 "$(env_of BEACON_IMAGE_TAG)" ".env names the running tag"
assert_eq "sha256:$R1" "$(running)" "the new version runs"
assert_eq "sha256:$R1" "$(tag_id current)" ":current points at it"
assert_eq "data+$R1" "$(db)" "it migrated the database"
assert_ok "deploy.log records the deploy" logged "deploy none -> 0.0.1-1111111: ok"
assert_eq 1 "$(dumps)" "the database was dumped first"
assert_eq "-rw-------" "$(ls -l "$STACK/backups/"*.sql.gz | cut -c1-10)" "dumps are private"

image 0.0.2-2222222 "$R2"
if ctl deploy 0.0.2-2222222; then pass; else fail "an upgrade succeeds (a bare tag works too)"; show_output; fi
assert_eq "sha256:$R2" "$(running)" "the upgrade runs"
assert_eq 0.0.1-1111111 "$(env_of BEACON_PREVIOUS_TAG)" ".env remembers the previous tag"
assert_eq "sha256:$R1" "$(tag_id previous)" ":previous points at the old version"
assert_eq "data+$R1+$R2" "$(db)" "the upgrade migrated the database"
assert_eq 2 "$(dumps)" "the upgrade dumped the database first"

assert_fails "deploys never prune images outside beacon-staging (no docker image prune)" grep -q '^image prune' "$FAKE/calls"

assert_eq 0 "$(rc deploy beacon-staging:0.0.2-2222222)" "deploying the running version succeeds"
assert_ok "...and only records that it's already running" logged "0.0.2-2222222: ok (already running)"
assert_eq 2 "$(dumps)" "...without a dump"

section "beaconctl deploy: a failed deploy rolls back without losing data"
image 0.0.3-3333333 "$R3" never-ready
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "a version that never gets ready fails with exit 1"
assert_eq "sha256:$R2" "$(running)" "the previous version runs again"
assert_eq 0.0.2-2222222 "$(env_of BEACON_IMAGE_TAG)" ".env names the previous version again"
assert_eq "data+$R1+$R2" "$(db)" "the database is as it was: the failed version's migration is undone"
assert_ok "deploy.log says it rolled back" logged "0.0.3-3333333: failed (not healthy; rolled back to 0.0.2-2222222)"
assert_ok "the output shows the failed version's logs" grep -q "fake log line" "$OUT"

section "beaconctl: usage errors and refusals"
assert_eq 64 "$(rc deploy)" "deploy without an image is a usage error"
assert_eq 64 "$(rc frobnicate)" "an unknown command is a usage error"
assert_eq 1 "$(rc deploy beacon-staging:current)" "moving tags can't be deployed"
assert_eq 1 "$(rc deploy other:1.0.0-1111111)" "other repositories can't be deployed"
assert_eq 1 "$(rc deploy beacon-staging:9.9.9-9999999)" "an image that isn't on the NAS is refused"
assert_eq "sha256:$R2" "$(running)" "refusals leave the running version alone"
touch "$FAKE/lock-busy"
assert_eq 75 "$(rc deploy beacon-staging:0.0.1-1111111)" "a deploy that can't get the lock exits 75"
rm -f "$FAKE/lock-busy"

section "beaconctl rollback, backup and restore"
assert_eq 0 "$(rc rollback)" "rollback deploys the previous version"
assert_eq "sha256:$R1" "$(running)" "...which runs"
assert_eq 0.0.1-1111111 "$(env_of BEACON_IMAGE_TAG)" "...and is in .env"
assert_eq 0.0.2-2222222 "$(env_of BEACON_PREVIOUS_TAG)" "...with the newer one as previous"

before="$(dumps)"
assert_eq 0 "$(rc backup)" "backup succeeds"
assert_eq $((before + 1)) "$(dumps)" "...and adds a dump"

echo "data+other" > "$FAKE/db"
dump="$(ls -1 "$STACK/backups" | grep -- '-0.0.2-2222222\.sql\.gz$' | head -n 1)"
assert_eq 1 "$(rc restore "backups/$dump")" "restore without --yes refuses"
assert_eq "data+other" "$(db)" "...and changes nothing"
if ctl restore "backups/$dump" --yes; then pass; else fail "restore --yes succeeds"; show_output; fi
assert_eq "data+$R1+$R2" "$(db)" "the database holds the dump (0.0.1 was already migrated in it)"
assert_eq "sha256:$R1" "$(running)" "the running version is started again"
assert_eq 1 "$(ls -1 "$STACK/backups" | grep -c -- '-pre-restore\.sql\.gz$')" "a safety dump was taken first"
assert_eq 1 "$(rc restore backups/nothing-here.sql.gz --yes)" "restoring a missing file fails"

section "beaconctl restore: a damaged dump changes nothing"
echo "data+current" > "$FAKE/db"
: > "$FAKE/events"
before="$(dumps)"
echo "not a gzip file" > "$STACK/backups/beacon-20261231T000000Z-garbage.sql.gz"
assert_eq 1 "$(rc restore backups/beacon-20261231T000000Z-garbage.sql.gz --yes)" "restoring a file that isn't gzip fails"
assert_ok "...and says the dump is damaged" grep -q "isn't a complete database dump" "$OUT"
printf '%s\n' '-- PostgreSQL database dump' 'DB:half' | gzip > "$STACK/backups/beacon-20261231T000001Z-cut.sql.gz"
assert_eq 1 "$(rc restore backups/beacon-20261231T000001Z-cut.sql.gz --yes)" "restoring a dump without its end marker fails"
assert_eq "data+current" "$(db)" "the database is untouched"
assert_eq "" "$(cat "$FAKE/events")" "nothing was dropped or loaded"
assert_eq "sha256:$R1" "$(running)" "Beacon keeps running"
assert_eq $((before + 2)) "$(dumps)" "no safety dump was needed (only the two test files are new)"
rm -f "$STACK/backups/beacon-20261231T00000"*
dump="$(ls -1 "$STACK/backups" | grep -v pre-restore | grep '\.sql\.gz$' | tail -n 1)"
: > "$FAKE/events"
touch "$FAKE/fail-rm-beacon"
assert_eq 1 "$(rc restore "backups/$dump" --yes)" "when Beacon can't be stopped, the restore fails"
rm -f "$FAKE/fail-rm-beacon"
assert_ok "...saying so" grep -q "Beacon couldn't be stopped, so nothing was restored" "$OUT"
assert_eq "data+current" "$(db)" "...with the database untouched"
assert_eq "" "$(cat "$FAKE/events")" "...nothing dropped or loaded"
assert_ok "...and no RESTORING left" test ! -e "$STACK/RESTORING"

section "beaconctl restore: a stream cut short"
echo "data+current" > "$FAKE/db"
dump="$(ls -1 "$STACK/backups" | grep -v pre-restore | grep '\.sql\.gz$' | tail -n 1)"
touch "$FAKE/cut-restore"
assert_eq 2 "$(rc restore "backups/$dump" --yes)" "a restore whose stream is cut short fails"
rm -f "$FAKE/cut-restore"
assert_eq "" "$(db)" "...and commits nothing of it (the database is left empty, not partial)"
rm -f "$STACK/NEEDS_ATTENTION" "$STACK/RESTORING"
if ctl restore "backups/$dump" --yes; then pass; else fail "the same restore then works"; show_output; fi
rm -f "$STACK/NEEDS_ATTENTION"

section "beaconctl backup: dumps are never overwritten"
# Dumps are named after the second they're taken in and the running tag. Fill this second and
# the next two with older dumps under the name the next backup would use.
ts_in() {  # <seconds from now>: a UTC timestamp as in dump names (BSD or GNU date)
  local at=$(($(date +%s) + $1))
  date -u -r "$at" +%Y%m%dT%H%M%SZ 2> /dev/null || date -u -d "@$at" +%Y%m%dT%H%M%SZ
}
label="$(env_of BEACON_IMAGE_TAG)"
for ahead in 0 1 2; do
  printf '%s\n' 'DB:older' '-- PostgreSQL database dump complete' | gzip > "$STACK/backups/beacon-$(ts_in $ahead)-$label.sql.gz"
done
before="$(dumps)"
assert_eq 0 "$(rc backup)" "a backup in a second that already has a dump succeeds"
assert_eq $((before + 1)) "$(dumps)" "...as a new file"
assert_ok "...leaving the older dumps alone" test "$(for f in "$STACK"/backups/*-"$label".sql.gz; do gzip -dc "$f" | head -n 1; done | grep -c '^DB:older$')" -ge 3

section "beaconctl backup: leftovers of an interrupted dump"
echo "half a dump" > "$STACK/backups/beacon-20261230T000000Z-none.sql.gz.partial"
assert_eq 0 "$(rc backup)" "a backup succeeds"
assert_eq "" "$(ls "$STACK/backups" | grep '\.partial$')" "...and removes .partial files an interrupted dump left behind"

section "beaconctl backup: the end marker check"
# pg_dump ends with "-- PostgreSQL database dump complete" and, since 17.6, a few lines more
# (\unrestrict). The check must not depend on exactly how many.
echo 3 > "$FAKE/dump-trailer"
before="$(dumps)"
if ctl backup; then pass; else fail "a dump with a few lines after the end marker is complete"; show_output; fi
assert_eq $((before + 1)) "$(dumps)" "...and is kept"
rm -f "$FAKE/dump-trailer"
# BSD tail writes one line at a time; a reader that stops at the first match (grep -q) can leave
# it writing into a closed pipe, and with pipefail a complete dump then looks damaged. This tail
# writes slowly, so that always happens.
mkdir -p "$TMP/slow-tail"
cat > "$TMP/slow-tail/tail" << 'EOF'
#!/bin/bash
/usr/bin/tail "$@" | while IFS= read -r line; do printf '%s\n' "$line"; sleep 0.2; done
EOF
chmod +x "$TMP/slow-tail/tail"
if PATH="$TMP/slow-tail:$PATH" ctl backup; then pass; else fail "the check reads to the end, however tail writes"; show_output; fi
saved="$(sed -n 's/.*Backup saved: \(.*\) ([^)]*)$/\1/p' "$OUT")"
assert_ok "...and the dump is kept" test -f "$saved"

section "beaconctl deploy: the previous version's image is kept deployable"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3" never-ready
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
rm -f "$FAKE/tags/beacon-staging=0.0.2-2222222"
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "a failed deploy whose previous tag was removed exits 1"
assert_eq "sha256:$R2" "$(running)" "...and starts the previous version from the running container's image"
assert_eq "sha256:$R2" "$(tag_id 0.0.2-2222222)" "...whose tag is back"
rm -f "$FAKE/tags/beacon-staging=0.0.2-2222222" "$FAKE/beacon"
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "without a container either, a failed deploy still exits 1"
assert_eq "sha256:$R2" "$(running)" "...and starts the previous version from :current"
assert_eq "sha256:$R2" "$(tag_id 0.0.2-2222222)" "...whose tag is back"

section "the database volume"
# `compose down -v` deletes a project's volumes, but never an external one.
compose_volume() { sed -n '/^volumes:/,$p' "$ROOT/deploy/nas/compose.yaml" | sed -n "/^  $1:/,/^  [^ ]/p"; }
assert_ok "compose.yaml declares pgdata external" grep -q '^    external: true$' <<< "$(compose_volume pgdata)"
assert_ok "...under its fixed name beacon-staging_db" grep -q '^    name: beacon-staging_db$' <<< "$(compose_volume pgdata)"
new_stack
image 0.0.1-1111111 "$R1"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "the first deploy on a fresh NAS succeeds"; show_output; fi
assert_ok "...after creating the volume" grep -qx "volume create beacon-staging_db" "$FAKE/calls"
new_stack
image 0.0.1-1111111 "$R1"
mkdir -p "$FAKE/volumes" && : > "$FAKE/volumes/beacon-staging_db"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a deploy uses the volume that's already there"; show_output; fi
assert_fails "...without creating it again" grep -qx "volume create beacon-staging_db" "$FAKE/calls"
assert_eq 0 "$(rc backup)" "backup works with the volume"

section "the media volume"
# Uploaded photos and files, in a volume of their own, made like the database's.
assert_ok "compose.yaml declares the media volume external" grep -q '^    external: true$' <<< "$(compose_volume media)"
assert_ok "...under its fixed name beacon-staging_media" grep -q '^    name: beacon-staging_media$' <<< "$(compose_volume media)"
nas_beacon="$(sed -n '/^  beacon:/,/^  [a-z]/p' "$ROOT/deploy/nas/compose.yaml")"
assert_ok "...mounted at /var/lib/beacon/media in the beacon service" grep -qx '      - media:/var/lib/beacon/media' <<< "$nas_beacon"
assert_ok "...which BEACON_MEDIA_DIR names" grep -qx '      BEACON_MEDIA_DIR: /var/lib/beacon/media' <<< "$nas_beacon"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "the first deploy on a fresh NAS succeeds"; show_output; fi
assert_ok "...after creating the media volume" grep -qx "volume create beacon-staging_media" "$FAKE/calls"
assert_ok "...and says so" grep -q "Creating the media volume beacon-staging_media" "$OUT"
: > "$FAKE/calls"
if ctl deploy beacon-staging:0.0.2-2222222; then pass; else fail "the next deploy uses it"; show_output; fi
assert_fails "...without creating it again" grep -qx "volume create beacon-staging_media" "$FAKE/calls"
rm -f "$FAKE/volumes/beacon-staging_media"
assert_fails "Beacon doesn't start without it" ctl compose up -d beacon
assert_ok "...as Compose says" grep -q 'external volume "beacon-staging_media" not found' "$OUT"
if ctl rollback; then pass; else fail "a deploy creates it again when it's missing"; show_output; fi
assert_ok "...warning that what it held is gone" grep -q "the media volume beacon-staging_media was missing" "$OUT"
# ...if anything stored media there: beaconctl can also get there first on a stack that never had
# the volume (the updater deploying before scripts/deploy-nas.sh has created it, say).
assert_ok "...if a version that stores media ran: nothing is lost otherwise" \
  grep -q "Nothing is lost if no version that stores media has run here yet" "$OUT"
assert_eq "sha256:$R1" "$(running)" "...and the version runs"

section "NEEDS_ATTENTION: a failed restore stops deploys until a person resolves it"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3" never-ready
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
touch "$FAKE/fail-restore"
assert_eq 2 "$(rc deploy beacon-staging:0.0.3-3333333)" "a deploy whose rollback can't restore the database exits 2"
rm -f "$FAKE/fail-restore"
ATTENTION="$STACK/NEEDS_ATTENTION"
assert_ok "it writes NEEDS_ATTENTION" test -f "$ATTENTION"
assert_ok "...saying why" grep -q "couldn't be restored" "$ATTENTION"
dump="$(ls -1 "$STACK/backups" | grep -- '-0.0.2-2222222\.sql\.gz$' | tail -n 1)"
assert_ok "...and how to restore the dump" grep -qF "beaconctl restore backups/$dump --yes" "$ATTENTION"
assert_ok "beacon's container is removed, so restart: always can't revive it on the empty database" test ! -e "$FAKE/beacon"
assert_eq 0.0.2-2222222 "$(env_of BEACON_IMAGE_TAG)" ".env names the version that matches the dump"
assert_ok "deploy.log records it" logged "DATABASE RESTORE FAILED"
calls_before="$(wc -l < "$FAKE/calls")"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "deploy refuses with exit 3 while NEEDS_ATTENTION exists"
assert_ok "...and says how to clear it" grep -q "beaconctl resolve" "$OUT"
assert_eq 3 "$(rc rollback)" "rollback refuses too"
assert_fails "...touching nothing" grep -q "compose.*up" <<< "$(tail -n +"$((calls_before + 1))" "$FAKE/calls")"
assert_ok "status shows it" sh -c "cd '$STACK' && PATH='$FAKEBIN:$PATH' DOCKER='$FAKEBIN/docker' ./beaconctl status 2>&1 | grep -q 'NEEDS ATTENTION'"
before="$(dumps)"
assert_eq 3 "$(rc backup)" "backup refuses while RESTORING is there: the database is empty"
assert_ok "...saying why" grep -q "RESTORING" "$OUT"
assert_eq "$before" "$(dumps)" "...so it neither dumps it nor prunes a good dump"
if ctl restore "backups/$dump" --yes; then pass; else fail "restore still works, to repair the database"; show_output; fi
assert_eq "data+$R1+$R2" "$(db)" "...and brings the data back"
assert_eq "sha256:$R2" "$(running)" "...and starts the matching version"
assert_ok "...but leaves NEEDS_ATTENTION for a person to clear" test -f "$ATTENTION"
assert_eq 0 "$(rc backup)" "backup works with NEEDS_ATTENTION alone"
assert_eq 0 "$(rc resolve)" "resolve clears it"
assert_ok "...removing the file" test ! -e "$ATTENTION"
assert_ok "...and recording that" logged "NEEDS_ATTENTION cleared"
assert_eq 0 "$(rc resolve)" "resolve with nothing to clear is fine"
image 0.0.4-4444444 "$(rev 4444444)"
assert_eq 0 "$(rc deploy beacon-staging:0.0.4-4444444)" "deploys work again"

section "NEEDS_ATTENTION: the other paths that need a person"
echo down > "$FAKE/behaviour-$(rev 4444444)"
image 0.0.5-5555555 "$(rev 5555555)" never-ready
assert_eq 2 "$(rc deploy beacon-staging:0.0.5-5555555)" "a deploy whose previous version fails too exits 2"
assert_ok "...with NEEDS_ATTENTION" grep -q "isn't healthy either" "$ATTENTION"
assert_eq "data+$R1+$R2+$(rev 4444444)" "$(db)" "...after restoring the database"
assert_eq "sha256:$(rev 4444444)" "$(running)" "...and the previous version is left running, to recover by itself"
rm -f "$ATTENTION"
echo "$STACK/.env" > "$FAKE/unreadable-after-start"  # .env can't be rewritten from here on
assert_eq 2 "$(rc deploy beacon-staging:0.0.5-5555555)" "...also when .env can't be rewritten"
chmod 600 "$STACK/.env"
assert_ok "...and then NEEDS_ATTENTION says to fix .env" grep -q "set BEACON_IMAGE_TAG=0.0.4-4444444" "$ATTENTION"
rm -f "$ATTENTION" "$FAKE/behaviour-$(rev 4444444)"
dump="$(ls -1 "$STACK/backups" | grep -v pre-restore | grep '\.sql\.gz$' | tail -n 1)"
touch "$FAKE/fail-restore"
assert_eq 2 "$(rc restore "backups/$dump" --yes)" "a restore that fails exits 2"
rm -f "$FAKE/fail-restore"
assert_ok "...with NEEDS_ATTENTION naming the safety dump" grep -q "pre-restore" "$ATTENTION"
assert_ok "...and beacon's container removed" test ! -e "$FAKE/beacon"
rm -f "$ATTENTION"
# When the DROP itself fails, the database is unchanged, and the notes must say so.
new_stack
ATTENTION="$STACK/NEEDS_ATTENTION"
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3" never-ready
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | grep -v pre-restore | tail -n 1)"
touch "$FAKE/fail-drop"
assert_eq 2 "$(rc restore "backups/$dump" --yes)" "a restore whose DROP fails exits 2"
assert_ok "...with NEEDS_ATTENTION saying the database is unchanged" grep -q "unchanged" "$ATTENTION"
assert_fails "...not that it may be empty" grep -q "empty" "$ATTENTION"
assert_ok "...and no RESTORING" test ! -e "$STACK/RESTORING"
assert_eq "data+$R1+$R2" "$(db)" "...and the data is still there"
rm -f "$ATTENTION"
ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploy"; show_output; }
assert_eq 2 "$(rc deploy beacon-staging:0.0.3-3333333)" "a rollback whose DROP fails exits 2"
assert_ok "...with NEEDS_ATTENTION saying the database still holds what the failed version left" grep -q "still holds what beacon-staging:0.0.3-3333333 left" "$ATTENTION"
assert_fails "...not that it may be empty" grep -q "empty" "$ATTENTION"
assert_ok "...and no RESTORING" test ! -e "$STACK/RESTORING"
rm -f "$FAKE/fail-drop" "$ATTENTION"
new_stack
image 0.0.3-3333333 "$R3" never-ready
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "a failed first deploy exits 1 (nothing to roll back to)"
assert_ok "...removing the broken version's container" test ! -e "$FAKE/beacon"
assert_ok "...without NEEDS_ATTENTION" test ! -e "$STACK/NEEDS_ATTENTION"

section "beaconctl restore: a DROP that went through, though psql failed"
# psql can fail after the server dropped the database (the reply was lost): only a database
# that's still there proves that nothing was dropped.
new_stack
ATTENTION="$STACK/NEEDS_ATTENTION"
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3" never-ready
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | grep -v pre-restore | tail -n 1)"
touch "$FAKE/lose-drop-reply"
assert_eq 2 "$(rc restore "backups/$dump" --yes)" "a restore whose DROP went through though psql failed exits 2"
rm -f "$FAKE/lose-drop-reply"
assert_eq "<missing>" "$(db)" "(the database is gone)"
assert_ok "...keeping RESTORING, since the database is gone" test -f "$STACK/RESTORING"
assert_fails "...and NEEDS_ATTENTION doesn't say it's unchanged" grep -q "unchanged" "$ATTENTION"
assert_ok "...but how to put it back from the safety dump" grep -q "pre-restore" "$ATTENTION"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "deploys refuse meanwhile"
if ctl restore "backups/$dump" --yes; then pass; else fail "loading the dump again repairs it"; show_output; fi
assert_ok "...removing RESTORING" test ! -e "$STACK/RESTORING"
assert_eq "data+$R1+$R2" "$(db)" "...with the data back"
rm -f "$ATTENTION"
touch "$FAKE/lose-drop-reply"
assert_eq 2 "$(rc deploy beacon-staging:0.0.3-3333333)" "a rollback whose DROP went through though psql failed exits 2"
rm -f "$FAKE/lose-drop-reply"
assert_ok "...keeping RESTORING" test -f "$STACK/RESTORING"
assert_fails "...and NEEDS_ATTENTION doesn't say the database still holds what the failed version left" grep -q "still holds" "$ATTENTION"
assert_ok "...but to load the dump taken before the deploy" grep -q "load the dump taken before the deploy" "$ATTENTION"
dump="$(sed -n 's/^ *beaconctl restore \(backups\/[^ ]*\) --yes$/\1/p' "$ATTENTION")"
if ctl restore "$dump" --yes; then pass; else fail "...which works"; show_output; fi
assert_eq "sha256:$R2" "$(running)" "...and starts the previous version"
rm -f "$ATTENTION"
# If PostgreSQL then can't be asked whether the database is still there, that's unknown too.
touch "$FAKE/fail-drop" "$FAKE/fail-query"
assert_eq 2 "$(rc restore "backups/$dump" --yes)" "a failed DROP, when PostgreSQL can't say whether the database is still there, exits 2"
rm -f "$FAKE/fail-drop" "$FAKE/fail-query"
assert_ok "...keeping RESTORING" test -f "$STACK/RESTORING"
assert_fails "...and NEEDS_ATTENTION doesn't say the database is unchanged" grep -q "unchanged" "$ATTENTION"
if ctl restore "backups/$dump" --yes; then pass; else fail "...and loading the dump again works"; show_output; fi
rm -f "$ATTENTION"

section "a DROP interrupted halfway"
# PostgreSQL marks a database whose DROP was interrupted invalid (datconnlimit = -2): its row stays
# in pg_database, but nothing can connect to it. That isn't a database that's still there.
new_stack
ATTENTION="$STACK/NEEDS_ATTENTION"
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | tail -n 1)"
touch "$FAKE/interrupt-drop"
assert_eq 2 "$(rc restore "backups/$dump" --yes)" "a restore whose DROP was interrupted halfway exits 2"
rm -f "$FAKE/interrupt-drop"
assert_eq "<invalid>" "$(db)" "(the database is left invalid)"
assert_ok "...keeping RESTORING" test -f "$STACK/RESTORING"
assert_fails "...and NEEDS_ATTENTION doesn't say the database is unchanged" grep -q "unchanged" "$ATTENTION"
if ctl restore "backups/$dump" --yes; then pass; else fail "loading the dump again repairs it"; show_output; fi
assert_eq "data+$R1" "$(db)" "...with the data back"
assert_eq "sha256:$R1" "$(running)" "...and Beacon running"
rm -f "$ATTENTION"
echo "<invalid>" > "$FAKE/db"  # a DROP run by hand was interrupted
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "a deploy onto a half-dropped database is refused, as onto a missing one"
assert_ok "...with NEEDS_ATTENTION" grep -q "database is empty" "$ATTENTION"
rm -f "$ATTENTION"
assert_eq 3 "$(rc start)" "...and so is starting Beacon on it"

section "beaconctl deploy: recovery when beaconctl stops halfway"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3"
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
touch "$FAKE/fail-stop"  # the container stops, but the command fails (set -e ends beaconctl)
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "a deploy that dies after stopping the old version exits 1"
rm -f "$FAKE/fail-stop"
assert_eq "sha256:$R2" "$(running)" "...and the old version runs again"
assert_ok "...and deploy.log says so" logged "0.0.3-3333333: failed (beaconctl stopped unexpectedly; 0.0.2-2222222 runs again)"

echo "$STACK" > "$FAKE/readonly-after-dump"  # the disk fills up right after the dump
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "a deploy that can't write .env exits 1"
chmod u+w "$STACK"
assert_eq "sha256:$R2" "$(running)" "...and the old version runs again"
assert_eq 0.0.2-2222222 "$(env_of BEACON_IMAGE_TAG)" "...and .env still names it"
assert_ok "...and deploy.log says why" logged "0.0.3-3333333: failed (couldn't write .env; 0.0.2-2222222 runs again)"
assert_eq "data+$R1+$R2" "$(db)" "the database wasn't touched"

touch "$FAKE/fail-tag"  # bookkeeping after a healthy deploy fails
assert_eq 0 "$(rc deploy beacon-staging:0.0.3-3333333)" "a healthy deploy whose bookkeeping fails still succeeds"
rm -f "$FAKE/fail-tag"
assert_eq "sha256:$R3" "$(running)" "...and the new version keeps running"
assert_ok "...with a warning" grep -q "Warning: couldn't tag" "$OUT"
assert_ok "...and deploy.log records it" logged "0.0.2-2222222 -> 0.0.3-3333333: ok"

image 0.0.4-4444444 "$(rev 4444444)" never-ready
echo "$STACK" > "$FAKE/readonly-after-restore"  # the disk fills up once the dump is back in
assert_eq 1 "$(rc deploy beacon-staging:0.0.4-4444444)" "a failed deploy rolls back even when .env can't be written"
chmod u+w "$STACK"
assert_eq "sha256:$R3" "$(running)" "...and the old version runs again"
assert_eq "data+$R1+$R2+$R3" "$(db)" "...on the restored database"
assert_eq 0.0.3-3333333 "$(env_of BEACON_IMAGE_TAG)" "...which .env names (it was set before the restore)"
assert_ok "...and says RESTORING couldn't be removed" grep -q "RESTORING couldn't be removed" "$OUT"
rm -f "$STACK/RESTORING"

image 0.0.5-5555555 "$(rev 5555555)" never-ready
echo "$STACK/.env" > "$FAKE/unreadable-after-start"  # .env can't be rewritten (or read) from here on
assert_eq 1 "$(rc deploy beacon-staging:0.0.5-5555555)" "a rollback that can't rewrite .env still starts the old version"
chmod 600 "$STACK/.env"
assert_eq "sha256:$R3" "$(running)" "...which runs"
assert_ok "...and deploy.log says .env needs fixing" logged "rolled back to 0.0.3-3333333, but .env still names 0.0.5-5555555"
assert_ok "...and so does the output" grep -q "set BEACON_IMAGE_TAG=0.0.3-3333333" "$OUT"

section "beaconctl deploy: recovery when beaconctl stops after the new version started"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3" never-ready
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
# A signal beaconctl doesn't ignore (here SIGUSR1) ends it while it waits for the new version,
# which may have migrated the database already: the EXIT trap restores the dump.
(cd "$STACK" && export PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker" HEALTH_TIMEOUT=60 LOCK_TIMEOUT=0 \
  BEACONCTL_FOREGROUND=1 && exec ./beaconctl deploy beacon-staging:0.0.3-3333333) > "$OUT" 2>&1 &
deploy_pid=$!
tries=0
until [ "$(running)" = "sha256:$R3" ] || [ "$tries" -ge 100 ]; do sleep 0.1; tries=$((tries + 1)); done
kill -USR1 "$deploy_pid"
wait "$deploy_pid" 2> /dev/null  # (it dies of the signal once the trap has run)
assert_eq "sha256:$R2" "$(running)" "beaconctl stopped while the new version starts: the old version runs again"
assert_eq "data+$R1+$R2" "$(db)" "...on the database as it was before"
assert_eq 0.0.2-2222222 "$(env_of BEACON_IMAGE_TAG)" "...which .env names"
assert_ok "...and deploy.log says so" logged "0.0.3-3333333: failed (beaconctl stopped unexpectedly; rolled back to 0.0.2-2222222)"
assert_ok "...leaving no RESTORING behind" test ! -e "$STACK/RESTORING"

section "beaconctl: deploy, rollback and restore carry on when the connection drops"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a deploy works"; show_output; fi
assert_ok "...in the background" grep -q "Running in the background (pid [0-9][0-9]*)" "$OUT"
log="$(ls -1 "$STACK/logs" 2> /dev/null | grep '^deploy-.*\.log$' | tail -n 1)"
assert_ok "...with its output in logs/deploy-<time>.log" grep -q "== Deployed beacon-staging:0.0.1-1111111" "$STACK/logs/${log:-none}"
assert_ok "...shown here too" grep -q "== Deployed beacon-staging:0.0.1-1111111" "$OUT"
assert_eq "drwx------" "$(ls -ld "$STACK/logs" | cut -c1-10)" "...in a private folder"
assert_eq "-rw-------" "$(ls -l "$STACK/logs/${log:-none}" 2> /dev/null | cut -c1-10)" "...and private itself"
touch "$STACK/NEEDS_ATTENTION"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "beaconctl exits with the background run's exit code"
rm -f "$STACK/NEEDS_ATTENTION"
# The connection drops: here, what reads the output goes away after the first line. beaconctl,
# and docker compose under it, used to die of SIGPIPE at their next line of output.
(cd "$STACK" && PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker" HEALTH_TIMEOUT=0 LOCK_TIMEOUT=0 \
  ./beaconctl deploy beacon-staging:0.0.2-2222222 2>&1 | head -n 1 > /dev/null)
assert_eq "sha256:$R2" "$(running)" "a deploy whose connection drops still finishes"
assert_ok "...and records it" logged "0.0.1-1111111 -> 0.0.2-2222222: ok"
# On the NAS, GNU tail shows the log as it grows, until the background run ends.
gnu_tail="$(command -v gtail 2> /dev/null || true)"
if [ -z "$gnu_tail" ] && tail --pid=$$ -n 0 /dev/null > /dev/null 2>&1; then gnu_tail="$(command -v tail)"; fi
if [ -n "$gnu_tail" ]; then
  mkdir -p "$TMP/gnu-tail" && ln -sf "$gnu_tail" "$TMP/gnu-tail/tail"
  if PATH="$TMP/gnu-tail:$PATH" ctl rollback; then pass; else fail "with GNU tail, a rollback works"; show_output; fi
  assert_ok "...and its output is shown to the end" grep -q "== Deployed beacon-staging:0.0.1-1111111" "$OUT"
else
  echo "  (no GNU tail here: following the log with tail --pid isn't tested)"
fi
i=1
while [ "$i" -le 25 ]; do : > "$STACK/logs/restore-202001$(printf '%02d' "$i")T000000Z-1.log"; i=$((i + 1)); done
deploy_logs="$(ls -1 "$STACK/logs" | grep -c '^deploy-.*\.log$')"
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | grep -v pre-restore | tail -n 1)"
if ctl restore "backups/$dump" --yes; then pass; else fail "a restore works"; show_output; fi
assert_eq 20 "$(ls -1 "$STACK/logs" | grep -c '^restore-.*\.log$')" "...and the newest 20 restore logs are kept"
newest="$(ls -1 "$STACK/logs" | grep '^restore-.*\.log$' | sort | tail -n 1)"
assert_ok "...its own among them" grep -q "Database restored" "$STACK/logs/$newest"
assert_eq "$deploy_logs" "$(ls -1 "$STACK/logs" | grep -c '^deploy-.*\.log$')" "...and the deploy logs stay"
export BEACONCTL_FOREGROUND=1
if ctl rollback; then pass; else fail "BEACONCTL_FOREGROUND=1 runs it here"; show_output; fi
assert_fails "...not in the background" grep -q "Running in the background" "$OUT"
unset BEACONCTL_FOREGROUND
# Run as root (sudo, or the updater's container), beaconctl hands what it creates to the stack
# directory's owner, so the NAS user can still read and replace it: the logs too.
mkdir -p "$TMP/as-root"
printf '%s\n' '#!/bin/sh' 'if [ "$1" = -u ]; then echo 0; else exec /usr/bin/id "$@"; fi' > "$TMP/as-root/id"
printf '%s\n' '#!/bin/sh' 'if [ "$1" = -c ]; then echo 4242:4242; else exec /usr/bin/stat "$@"; fi' > "$TMP/as-root/stat"
printf '%s\n' '#!/bin/sh' "echo \"\$*\" >> '$TMP/chowns'" > "$TMP/as-root/chown"
chmod +x "$TMP/as-root/id" "$TMP/as-root/stat" "$TMP/as-root/chown"
: > "$TMP/chowns"
if PATH="$TMP/as-root:$PATH" ctl rollback; then pass; else fail "a rollback run as root works"; show_output; fi
log="$(ls -1t "$STACK/logs" | grep '^rollback-' | head -n 1)"
assert_ok "...and hands its log to the stack directory's owner" grep -qF "4242:4242 $STACK/logs $STACK/logs/$log" "$TMP/chowns"

section "beaconctl: .env with a key written twice"
new_stack
image 0.0.1-1111111 "$R1"
echo "BEACON_IMAGE_TAG=" >> "$STACK/.env"  # someone added the key again by hand
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a deploy still works"; show_output; fi
assert_eq "0.0.1-1111111 0.0.1-1111111" "$(sed -n 's/^BEACON_IMAGE_TAG=//p' "$STACK/.env" | tr '\n' ' ' | sed 's/ $//')" "...setting every copy of the key"

section "configuration"
assert_ok "deploy/.env.example leaves the password empty, so Compose's guard stops an unedited copy" \
  grep -qx 'POSTGRES_PASSWORD=' "$ROOT/deploy/.env.example"
for f in deploy/compose.yaml deploy/nas/compose.yaml; do
  for setting in BEACON_PUBLIC_URL BEACON_TRUSTED_PROXIES BEACON_UPLOAD_MAX_MB BEACON_LINK_PREVIEWS \
    BEACON_LINK_PREVIEW_DENY BEACON_MEDIA_WORKER_MEMORY_MB BEACON_HSTS_MAX_AGE; do
    assert_ok "$f passes $setting on, empty by default" grep -qF "$setting: \${$setting:-}" "$ROOT/$f"
  done
done
assert_ok "deploy/.env.example documents BEACON_TRUSTED_PROXIES" grep -qx 'BEACON_TRUSTED_PROXIES=' "$ROOT/deploy/.env.example"
assert_ok "the staging stack turns sample data on, unless .env says off" \
  grep -qF 'BEACON_SAMPLE_DATA: ${BEACON_SAMPLE_DATA:-on}' "$ROOT/deploy/nas/compose.yaml"
assert_fails "...and the self-hosting stack leaves it off" grep -q 'BEACON_SAMPLE_DATA' "$ROOT/deploy/compose.yaml"
selfhost_beacon="$(sed -n '/^  beacon:/,/^[a-z]/p' "$ROOT/deploy/compose.yaml")"
assert_ok "deploy/compose.yaml sets BEACON_MEDIA_DIR" grep -qx '      BEACON_MEDIA_DIR: /var/lib/beacon/media' <<< "$selfhost_beacon"
assert_ok "...and mounts the media volume there" grep -qx '      - media:/var/lib/beacon/media' <<< "$selfhost_beacon"
assert_ok "...a named volume" grep -qx '  media:' <<< "$(sed -n '/^volumes:/,$p' "$ROOT/deploy/compose.yaml")"
runtime_stage="$(sed -n '/^FROM gcr.io\/distroless/,$p' "$ROOT/deploy/Dockerfile")"
assert_ok "the image has /var/lib/beacon/media, owned by the nonroot user, so a new volume takes that owner" \
  grep -Eqx 'COPY --from=[a-z-]+ --chown=65532:65532 [^ ]+ /var/lib/beacon/media' <<< "$runtime_stage"
media_stage="$(sed -n '/ AS media-dir$/,/^FROM /p' "$ROOT/deploy/Dockerfile")"
assert_ok "...made in a stage of its own" test -n "$media_stage"
assert_fails "...which gives it no mode: COPY makes the directory 0755 whatever the source's mode" \
  grep -Eq 'mkdir .*-m|chmod' <<< "$media_stage"
assert_fails "...but doesn't set BEACON_MEDIA_DIR: without the volume, the server must refuse to start" \
  grep -q 'BEACON_MEDIA_DIR=' "$ROOT/deploy/Dockerfile"
assert_fails "...or declare a VOLUME, which would keep uploads in an anonymous volume" grep -q '^VOLUME' "$ROOT/deploy/Dockerfile"
# cargo-chef's recipe holds only the workspace's own manifests, so the builder must copy every
# [patch] path (the vendored crates) before `cargo chef cook`: without it cargo can't resolve the
# patch and the image doesn't build (v0.0.4).
builder_stage="$(sed -n '/^FROM chef AS builder$/,/^FROM /p' "$ROOT/deploy/Dockerfile")"
before_cook="$(sed -n '1,/^[^#]*cargo chef cook/p' <<< "$builder_stage")"
patch_paths="$(sed -n '/^\[patch\./,/^\[/s/.*path *= *"\([^"]*\)".*/\1/p' "$ROOT/Cargo.toml")"
if grep -q '^\[patch\.' "$ROOT/Cargo.toml"; then
  assert_ok "Cargo.toml's [patch] paths can be read" test -n "$patch_paths"
fi
for p in $patch_paths; do
  assert_ok "the Docker builder copies $p before cargo chef cook" \
    grep -Eq "^COPY (--[^ ]+ )*(${p%%/*}|$p)/? " <<< "$before_cook"
done
# Every binary of beacon-server ships in the image, next to the server: it runs the media worker
# (Gienah) from its own directory, so a worker left out of the image would stop it starting.
server_bins="$(awk '/^\[\[bin\]\]/ { in_bin = 1; next } in_bin && /^name *=/ { sub(/^name *= *"/, ""); sub(/".*/, ""); print; in_bin = 0 }' "$ROOT/crates/server/Cargo.toml")"
assert_ok "crates/server/Cargo.toml's binaries can be read" test -n "$server_bins"
assert_ok "...the media worker among them" grep -qx beacon-media-worker <<< "$server_bins"
for bin in $server_bins; do
  assert_ok "the Docker builder installs $bin with mode 0755" \
    grep -qF "install -D -m 0755 \"target/\$target/release/$bin\" /out/$bin" <<< "$builder_stage"
  assert_ok "...and the image has it in /app, next to beacon-server" \
    grep -qx "COPY --from=builder /out/$bin /app/$bin" <<< "$runtime_stage"
done
assert_fails "the image doesn't set BEACON_MEDIA_WORKER: the server finds the worker next to itself" \
  grep -Eq 'BEACON_MEDIA_WORKER[:=]' "$ROOT/deploy/Dockerfile"
for f in deploy/compose.yaml deploy/nas/compose.yaml; do
  beacon_service="$(sed -n '/^  beacon:/,/^  [a-z]/p' "$ROOT/$f")"
  assert_fails "$f doesn't point BEACON_MEDIA_WORKER elsewhere either" grep -Eq 'BEACON_MEDIA_WORKER[:=]' <<< "$beacon_service"
  # The server must be its container's PID 1: an init process in its place (docker-init) would
  # hold the server's environment, database URL and all, where a media worker could read it, and
  # the server refuses to start beside one.
  assert_fails "$f runs beacon without an init process" grep -Eq '^ +init: *true' <<< "$beacon_service"
  # Said outright, so a Docker daemon with "init": true as its default can't add one.
  assert_ok "$f turns the init process off for beacon" grep -Eq '^ +init: *false' <<< "$beacon_service"
done
# Recovery hints start Beacon without its dependencies: `compose up -d beacon` also brings up
# postgres, and Compose 2.32 and later would recreate it on the volume compose.yaml names, empty if
# a switch is pending, where Beacon would then start afresh.
assert_eq "" "$(grep -n 'beaconctl compose up' "$ROOT/deploy/nas/beaconctl" | grep -v -- '--no-deps')" \
  "beaconctl's recovery hints never bring up PostgreSQL with Beacon"
assert_eq "" "$(grep -n 'compose up' "$ROOT/docs/ops/nas.md" | grep -v -- '--no-deps' | grep -v 'updater')" \
  "...and neither do docs/ops/nas.md's"
# Image processing takes up to 768 MiB on top of what the server uses otherwise: a memory limit on
# beacon, if one is ever set, must leave that room (1 GiB in all, at least).
memory_limit_mib() {  # <compose file>: beacon's memory limit in MiB, or nothing
  sed -n '/^  beacon:/,/^  [a-z]/p' "$1" | awk '
    /^ *(mem_limit|memory):/ {
      v = $2; gsub(/"/, "", v); v = tolower(v); sub(/b$/, "", v)
      n = v + 0; u = substr(v, length(v))
      if (u == "g") n *= 1024; else if (u == "k") n /= 1024; else if (u != "m") n /= 1048576
      printf "%d\n", n; exit
    }'
}
for f in deploy/compose.yaml deploy/nas/compose.yaml; do
  limit="$(memory_limit_mib "$ROOT/$f")"
  assert_ok "$f gives beacon no memory limit, or one that leaves room for image processing" test "${limit:-1024}" -ge 1024
done

# ---------------------------------------------------------------- deploy-nas.sh

# The "NAS" is a directory here: the fake ssh runs the remote commands locally, and the fake
# Docker plays both the Mac's and the NAS's.
# scripts/deploy-nas.sh runs on the Mac (it relies on macOS's bsdtar), so it's tested there only.
if [ "$(uname -s)" = Darwin ]; then
  section "scripts/deploy-nas.sh end to end"
  FAKE="$TMP/fake-push"
  export FAKE
  mkdir -p "$FAKE"
  echo data > "$FAKE/db"
  NAS_STACK="$TMP/nas/docker/beacon-staging"
  mkdir -p "$TMP/nas/docker"
  : > "$TMP/nas-key"
  printf '%s\n' NAS_HOST=127.0.0.1 NAS_USER=tester "NAS_KEY=$TMP/nas-key" "NAS_DOCKER=$FAKEBIN/docker" \
    "NAS_STACK_DIR=$NAS_STACK" > "$TMP/nas.env"
  push() {
    PATH="$FAKEBIN:$PATH" BEACON_NAS_ENV="$TMP/nas.env" HEALTH_TIMEOUT=0 \
      "$ROOT/scripts/deploy-nas.sh" --allow-dirty "$@" > "$OUT" 2>&1
  }
  if push; then pass; else fail "the first push deploy succeeds"; show_output; fi
  STACK="$NAS_STACK"
  for f in compose.yaml beaconctl backup/beacon-backup updater/Dockerfile updater/updater.sh updater/.dockerignore stack-version; do
    assert_ok "it installs $f" cmp -s "$ROOT/deploy/nas/$f" "$STACK/$f"
  done
  assert_eq "-rw-------" "$(ls -l "$STACK/.env" | cut -c1-10)" ".env is private"
  assert_ok ".env has a random hex password" grep -Eq '^POSTGRES_PASSWORD=[0-9a-f]{48}$' "$STACK/.env"
  assert_ok ".env has a port from 8100" grep -Eq '^BEACON_HOST_PORT=81[0-9][0-9]$' "$STACK/.env"
  assert_eq "$STACK" "$(env_of BEACON_STACK_DIR)" ".env knows the stack directory"
  pushed="$(env_of BEACON_IMAGE_TAG)"
  assert_ok "the pushed image is deployed" test -n "$pushed"
  assert_eq "$(cat "$FAKE/tags/beacon-staging=$pushed")" "$(running)" "...and runs"
  assert_ok "the output says it's live" grep -q "Live: Beacon" "$OUT"
  assert_ok "it created the database volume itself" grep -q "Created the database volume beacon-staging_db" "$OUT"
  assert_ok "...and the media volume" grep -q "Created the media volume beacon-staging_media" "$OUT"
  password="$(env_of POSTGRES_PASSWORD)"
  if push; then pass; else fail "a second push deploy succeeds"; show_output; fi
  assert_eq "$password" "$(env_of POSTGRES_PASSWORD)" "...and keeps the existing .env"
  assert_ok "...and the volumes" grep -q "The database volume beacon-staging_db is there" "$OUT"
  assert_ok "...both of them" grep -q "The media volume beacon-staging_media is there" "$OUT"
  assert_eq 2 "$(ls -1 "$STACK/logs" | grep -c '^deploy-.*\.log$')" "each push deploy leaves its log on the NAS"
  assert_eq "drwx------" "$(ls -ld "$STACK/logs" | cut -c1-10)" "the logs folder is private"
  assert_eq "" "$(ls -l "$STACK/logs" | sed 1d | cut -c1-10 | grep -v -- '-rw-------')" "...and so are the logs in it"

  printf '%s\n' "2026-12-31T00:00:00Z Deploy of beacon-staging:x failed and the database couldn't be restored." \
    "  beaconctl restore backups/some.sql.gz --yes" > "$STACK/NEEDS_ATTENTION"
  builds="$(grep -c 'buildx build' "$FAKE/calls")"
  assert_eq 1 "$(push; echo $?)" "a push deploy stops when the NAS has NEEDS_ATTENTION"
  assert_ok "...showing what it says" grep -q "beaconctl restore backups/some.sql.gz --yes" "$OUT"
  assert_ok "...and how to clear it" grep -q "beaconctl resolve" "$OUT"
  assert_eq "$builds" "$(grep -c 'buildx build' "$FAKE/calls")" "...before building anything"
  : > "$STACK/NEEDS_ATTENTION"
  assert_eq 1 "$(push; echo $?)" "...even when the file is empty"
  rm -f "$STACK/NEEDS_ATTENTION"
  echo "A restore of backups/x.sql.gz started and hasn't finished." > "$STACK/RESTORING"
  assert_eq 1 "$(push; echo $?)" "a push deploy stops when a restore didn't finish (RESTORING)"
  assert_eq "$builds" "$(grep -c 'buildx build' "$FAKE/calls")" "...before building anything"
  rm -f "$STACK/RESTORING"

  # The updater's note that main needs newer stack files: a push that installs them goes on, and
  # clears it.
  version="$(tr -d '[:space:]' < "$ROOT/deploy/nas/stack-version")"
  stack_note() {  # <version needed>: the note, as the updater writes it
    printf '%s\n' "2026-12-31T00:00:00Z Needs stack version $1: main at abc1234 needs newer stack files than the ones installed (version 1), so the updater didn't deploy it." \
      "  Run scripts/deploy-nas.sh on the Mac: it installs the stack files (compose.yaml, beaconctl, the updater), clears this note and deploys."
  }
  stack_note "$version" > "$STACK/NEEDS_ATTENTION"
  echo 1 > "$STACK/stack-version"
  if push; then pass; else fail "a push deploy goes on when NEEDS_ATTENTION only asks for the stack files it installs"; show_output; fi
  assert_ok "...installing them" cmp -s "$ROOT/deploy/nas/stack-version" "$STACK/stack-version"
  assert_ok "...and clearing the note" test ! -e "$STACK/NEEDS_ATTENTION"
  assert_ok "...which deploy.log records" logged "NEEDS_ATTENTION cleared (it said: Needs stack version $version:"
  assert_eq "$(cat "$FAKE/tags/beacon-staging=$(env_of BEACON_IMAGE_TAG)")" "$(running)" "...and the pushed image runs"
  stack_note "$((version + 1))" > "$STACK/NEEDS_ATTENTION"
  builds="$(grep -c 'buildx build' "$FAKE/calls")"
  assert_eq 1 "$(push; echo $?)" "a push deploy stops when the note asks for newer stack files than this checkout has"
  assert_ok "...saying so" grep -q "asks for stack version $((version + 1)), but this checkout has version $version" "$OUT"
  assert_eq "$builds" "$(grep -c 'buildx build' "$FAKE/calls")" "...before building anything"
  stack_note "$version" > "$STACK/NEEDS_ATTENTION"
  echo "2026-12-31T00:00:00Z Deploy of beacon-staging:x failed and the database couldn't be restored." > "$TMP/other-note"
  printf '%s\n' "$TMP/other-note" "$STACK/NEEDS_ATTENTION" > "$FAKE/after-load"  # another note replaces it meanwhile
  assert_eq 3 "$(push; echo $?)" "a note that changed meanwhile isn't cleared, so beaconctl refuses the deploy"
  assert_ok "...leaving the new note" grep -q "couldn't be restored" "$STACK/NEEDS_ATTENTION"
  assert_ok "...as the output says" grep -q "NEEDS_ATTENTION says something else, so it stays" "$OUT"
  rm -f "$STACK/NEEDS_ATTENTION"
  # The updater can write its note while the push builds: it's cleared too, if this push
  # satisfies it.
  stack_note "$version" > "$TMP/stack-note"
  printf '%s\n' "$TMP/stack-note" "$STACK/NEEDS_ATTENTION" > "$FAKE/after-load"
  if push; then pass; else fail "a stack note written during the build is cleared, and the push deploys"; show_output; fi
  assert_ok "...removing it" test ! -e "$STACK/NEEDS_ATTENTION"
  stack_note "$((version + 1))" > "$TMP/stack-note"
  printf '%s\n' "$TMP/stack-note" "$STACK/NEEDS_ATTENTION" > "$FAKE/after-load"
  assert_eq 3 "$(push; echo $?)" "...but not one that asks for more than this checkout has"
  assert_ok "...which stays" grep -q "Needs stack version $((version + 1))" "$STACK/NEEDS_ATTENTION"
  rm -f "$STACK/NEEDS_ATTENTION"

  # Stack files newer than this checkout's stay, unless asked: an older checkout would put older
  # ones back (say, one that predates the media volume).
  echo $((version + 1)) > "$STACK/stack-version"
  builds="$(grep -c 'buildx build' "$FAKE/calls")"
  assert_eq 1 "$(push; echo $?)" "a push from a checkout with older stack files than the NAS has stops"
  assert_ok "...saying so" grep -q "stack files of version $((version + 1)), newer than this checkout's ($version)" "$OUT"
  assert_ok "...and how to go on anyway" grep -q -- "--allow-older-stack" "$OUT"
  assert_eq "$builds" "$(grep -c 'buildx build' "$FAKE/calls")" "...before building anything"
  assert_eq "$((version + 1))" "$(cat "$STACK/stack-version")" "...leaving the stack files alone"
  if push --allow-older-stack; then pass; else fail "with --allow-older-stack, it installs them anyway"; show_output; fi
  assert_ok "...with their version" cmp -s "$ROOT/deploy/nas/stack-version" "$STACK/stack-version"
  assert_ok "...saying to deploy from a current checkout afterwards" grep -q "current checkout" "$OUT"

  # A running auto-updater is rebuilt from the new files; a failed rebuild is reported, though the
  # deploy itself went through.
  : > "$FAKE/updater-running"
  if push; then pass; else fail "a push deploy with the updater running succeeds"; show_output; fi
  assert_ok "...and rebuilds the updater" grep -q "up --detach --build updater" "$FAKE/calls"
  touch "$FAKE/fail-up-updater"
  assert_eq 0 "$(push; echo $?)" "a failed rebuild of the updater doesn't fail the push deploy"
  assert_ok "...but says so" grep -q "Rebuilding the auto-updater failed" "$OUT"
  assert_ok "...and how to try again" grep -q "up -d --build updater" "$OUT"
  rm -f "$FAKE/fail-up-updater" "$FAKE/updater-running"
else
  section "scripts/deploy-nas.sh: skipped (it runs on macOS only)"
fi

section "beaconctl restore: with a full set of dumps"
new_stack
image 0.0.1-1111111 "$R1"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
i=1
while [ "$i" -le 13 ]; do  # with the deploy's dump: 14, as many as KEEP_BACKUPS keeps
  printf '%s\n' "DB:old$i" '-- PostgreSQL database dump complete' | gzip > "$STACK/backups/beacon-202001$(printf '%02d' "$i")T000000Z-none.sql.gz"
  i=$((i + 1))
done
oldest="$(ls -1 "$STACK/backups" | sort | head -n 1)"
assert_eq beacon-20200101T000000Z-none.sql.gz "$oldest" "the oldest dump is the one to restore"
if ctl restore "backups/$oldest" --yes; then pass; else fail "restoring the oldest of a full set works"; show_output; fi
assert_eq "old1+$R1" "$(db)" "...the database holds it"
assert_ok "...and the dump is still there" test -f "$STACK/backups/$oldest"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs"
echo "$STACK/backups/$oldest" > "$FAKE/truncate-after-dump"  # the dump changes after the first check
assert_eq 1 "$(rc restore "backups/$oldest" --yes)" "a dump that breaks after the first check is caught before Beacon is removed"
assert_eq "sha256:$R1" "$(running)" "...so Beacon keeps running"
assert_eq "old1+$R1" "$(db)" "...on its database"

section "RESTORING: an interrupted restore stops deploys"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | tail -n 1)"
touch "$FAKE/kill-during-load"
ctl restore "backups/$dump" --yes  # beaconctl is killed halfway through the load
assert_ok "a restore killed halfway leaves RESTORING behind" test -f "$STACK/RESTORING"
assert_ok "...saying how to finish it" grep -qF "beaconctl restore backups/$dump --yes" "$STACK/RESTORING"
assert_eq "" "$(db)" "...over an empty database"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "deploy refuses while RESTORING exists"
assert_ok "...and says why" grep -q "RESTORING" "$OUT"
assert_eq 3 "$(rc rollback)" "rollback refuses too"
assert_ok "status shows it" sh -c "cd '$STACK' && PATH='$FAKEBIN:$PATH' DOCKER='$FAKEBIN/docker' ./beaconctl status 2>&1 | grep -q RESTORING"
if ctl restore "backups/$dump" --yes; then pass; else fail "loading the dump again works"; show_output; fi
assert_ok "...and removes RESTORING" test ! -e "$STACK/RESTORING"
assert_eq "data+$R1" "$(db)" "...with the data back"
assert_eq "sha256:$R1" "$(running)" "...and Beacon running"
# A stale RESTORING over a live database (a restore finished, but couldn't remove it): the next
# restore still takes a safety dump.
safety_dumps() { ls -1 "$STACK/backups" | grep -c -- '-pre-restore\.sql\.gz$'; }
echo "2026-12-31T00:00:00Z A restore of backups/x.sql.gz started and hasn't finished." > "$STACK/RESTORING"
before="$(safety_dumps)"
if ctl restore "backups/$dump" --yes; then pass; else fail "a restore over a stale RESTORING works"; show_output; fi
assert_eq $((before + 1)) "$(safety_dumps)" "...and still takes a safety dump of the live database"
safety="$(ls -1 "$STACK/backups" | grep -- '-pre-restore\.sql\.gz$' | sort | tail -n 1)"
assert_ok "...with its data" sh -c "gzip -dc '$STACK/backups/$safety' | grep -qx 'DB:data+$R1'"
# RESTORING and no database at all: nothing to save, so the restore goes on without.
echo "2026-12-31T00:00:00Z A restore of backups/x.sql.gz started and hasn't finished." > "$STACK/RESTORING"
echo "<missing>" > "$FAKE/db"
if ctl restore "backups/$dump" --yes; then pass; else fail "a restore after one that left no database works"; show_output; fi
assert_ok "...without a safety dump, saying why" grep -q "No safety backup" "$OUT"
assert_eq "data+$R1" "$(db)" "...with the data back"

section "RESTORING: a rollback killed halfway"
image 0.0.3-3333333 "$R3" never-ready
ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploy"; show_output; }
touch "$FAKE/kill-during-load"
ctl deploy beacon-staging:0.0.3-3333333  # killed while the rollback loads the dump
assert_ok "a rollback killed halfway leaves RESTORING behind" test -f "$STACK/RESTORING"
assert_eq 0.0.2-2222222 "$(env_of BEACON_IMAGE_TAG)" "...with .env naming the version the dump goes with"
assert_ok "...which RESTORING says will start" grep -q "beacon-staging:0.0.2-2222222" "$STACK/RESTORING"
dump="$(sed -n 's/^ *beaconctl restore \(backups\/[^ ]*\) --yes$/\1/p' "$STACK/RESTORING")"
if ctl restore "$dump" --yes; then pass; else fail "loading that dump again works"; show_output; fi
assert_eq "sha256:$R2" "$(running)" "...and starts that version"
touch "$FAKE/fail-restore"
echo "$STACK/.env" > "$FAKE/unreadable-after-start"
assert_eq 2 "$(rc deploy beacon-staging:0.0.3-3333333)" "a rollback whose restore fails while .env can't be rewritten exits 2"
rm -f "$FAKE/fail-restore"
chmod 600 "$STACK/.env"
assert_ok "...and NEEDS_ATTENTION says to fix .env first" grep -q "set BEACON_IMAGE_TAG=0.0.2-2222222" "$STACK/NEEDS_ATTENTION"
set_env BEACON_IMAGE_TAG 0.0.2-2222222  # what it says to do; then the restore RESTORING names
dump="$(sed -n 's/^ *beaconctl restore \(backups\/[^ ]*\) --yes$/\1/p' "$STACK/RESTORING")"
if ctl restore "$dump" --yes; then pass; else fail "...after which that restore brings the database back"; show_output; fi
assert_eq "sha256:$R2" "$(running)" "...with 0.0.2-2222222 running"
assert_eq 0 "$(rc resolve)" "...and resolve lets deploys go on"

section "RESTORING: no restore starts if the marker can't be written"
image 0.0.3-3333333 "$R3" never-ready
: > "$FAKE/events"
echo "$STACK" > "$FAKE/readonly-after-start"  # the disk fills up while the new version starts
rc_full="$(rc deploy beacon-staging:0.0.3-3333333)"
chmod u+w "$STACK"
assert_fails "a rollback that can't write RESTORING doesn't drop the database" grep -q dropped "$FAKE/events"
assert_ok "...and says so" grep -q "not touching the database" "$OUT"
assert_ok "...and exits 1 or 2" test "$rc_full" = 1 -o "$rc_full" = 2
rm -f "$STACK/NEEDS_ATTENTION"

section "the empty-database guard"
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3"
ctl deploy beacon-staging:0.0.1-1111111 && ctl deploy beacon-staging:0.0.2-2222222 || { fail "set-up deploys"; show_output; }
assert_eq beacon-staging_db "$(cat "$STACK/db-volume" 2> /dev/null)" "a deploy records which volume the data lives in"
touch "$FAKE/fail-query"  # PostgreSQL runs, but can't be asked anything
assert_eq 1 "$(rc deploy beacon-staging:0.0.3-3333333)" "a deploy that can't ask PostgreSQL whether the database is empty exits 1"
rm -f "$FAKE/fail-query"
assert_ok "...without NEEDS_ATTENTION: that says nothing about the data" test ! -e "$STACK/NEEDS_ATTENTION"
assert_eq "sha256:$R2" "$(running)" "...stopping nothing"
assert_ok "...and records it" logged "0.0.3-3333333: failed (couldn't query PostgreSQL)"
echo "" > "$FAKE/db"  # the data is gone
before="$(dumps)"
assert_eq 3 "$(rc deploy beacon-staging:0.0.3-3333333)" "a deploy onto an emptied database is refused"
assert_ok "...writing NEEDS_ATTENTION" grep -q "database is empty" "$STACK/NEEDS_ATTENTION"
assert_eq "sha256:$R2" "$(running)" "...stopping nothing"
assert_eq "$before" "$(dumps)" "...and dumping nothing"
rm -f "$STACK/NEEDS_ATTENTION"
assert_eq 3 "$(rc rollback)" "a rollback onto it is refused too"
rm -f "$STACK/NEEDS_ATTENTION"
echo "<missing>" > "$FAKE/db"  # the database itself is gone
assert_eq 3 "$(rc deploy beacon-staging:0.0.3-3333333)" "...and so is a deploy onto a database that doesn't exist"
rm -f "$STACK/NEEDS_ATTENTION"
rm -f "$FAKE/volumes/beacon-staging_db"
echo "" > "$FAKE/db"  # someone removed the volume
assert_eq 3 "$(rc deploy beacon-staging:0.0.3-3333333)" "...and onto a removed volume, recreated empty"
assert_ok "...saying the volume was missing" grep -q "was missing" "$OUT"
rm -f "$STACK/NEEDS_ATTENTION"
# Nothing lets an empty database through: db-volume naming another volume is only a hint.
echo beacon-staging_other > "$STACK/db-volume"
assert_eq 3 "$(rc deploy beacon-staging:0.0.3-3333333)" "...and when db-volume names another volume"
assert_ok "...which NEEDS_ATTENTION mentions, in case the data is there" grep -q "had beacon-staging_other mounted" "$STACK/NEEDS_ATTENTION"
assert_eq "sha256:$R2" "$(running)" "...stopping nothing"
rm -f "$STACK/NEEDS_ATTENTION"
echo beacon-staging_db > "$STACK/db-volume"
echo "" > "$FAKE/db"
touch "$FAKE/fail-inspect-after-query"  # Docker briefly can't say which volume PostgreSQL has
assert_eq 3 "$(rc deploy beacon-staging:0.0.3-3333333)" "...and when Docker briefly can't say which volume PostgreSQL has"
rm -f "$FAKE/fail-inspect-after-query" "$FAKE/fail-inspect-postgres"
assert_eq "sha256:$R2" "$(running)" "...stopping nothing"
rm -f "$STACK/NEEDS_ATTENTION"
echo "" > "$FAKE/db"
rm -f "$STACK/db-volume"  # nothing says where the data lived any more
assert_eq 3 "$(rc deploy beacon-staging:0.0.3-3333333)" "...and when db-volume is missing"
assert_ok "...saying how to start over on purpose" grep -q "empty BEACON_IMAGE_TAG" "$STACK/NEEDS_ATTENTION"
set_env BEACON_IMAGE_TAG ""
assert_eq 0 "$(rc resolve)" "...which works: resolve"
if ctl deploy beacon-staging:0.0.3-3333333; then pass; else fail "...then deploy on the empty database"; show_output; fi
assert_eq beacon-staging_db "$(cat "$STACK/db-volume" 2> /dev/null)" "...which records the volume again"
new_stack
echo "" > "$FAKE/db"
image 0.0.1-1111111 "$R1"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a first deploy onto an empty database is fine"; show_output; fi

section "switching the database volume is opt-in"
# PostgreSQL has a volume with the data mounted, and compose.yaml names another: switching would
# start it empty there (nothing is copied), so it needs BEACON_SWITCH_DB_VOLUME in .env.
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
on_old_volume() {  # PostgreSQL runs on beacon-staging_pgdata, which holds the data
  echo "com.docker.compose.project=beacon-staging com.docker.compose.volume=pgdata" > "$FAKE/volumes/beacon-staging_pgdata"
  echo beacon-staging_pgdata > "$FAKE/postgres"
  echo beacon-staging_pgdata > "$STACK/db-volume"
  rm -rf "$FAKE/volume-data"
  rm -f "$STACK/NEEDS_ATTENTION"
  : > "$FAKE/events"
}
on_old_volume
before="$(dumps)"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "a deploy doesn't switch PostgreSQL to the volume compose.yaml names by itself"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...leaving it on the volume with the data"
assert_eq "" "$(cat "$FAKE/events")" "...recreating nothing"
assert_eq "sha256:$R1" "$(running)" "...stopping nothing"
assert_eq "$before" "$(dumps)" "...and dumping nothing"
assert_ok "...and NEEDS_ATTENTION says how to switch on purpose" grep -q "BEACON_SWITCH_DB_VOLUME=beacon-staging_db" "$STACK/NEEDS_ATTENTION"
on_old_volume
touch "$FAKE/compose-checks-volumes"  # Compose 2.32 and later would switch it on any `up`
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "...with Compose 2.32 or later too"
assert_eq "" "$(cat "$FAKE/events")" "...recreating nothing"
on_old_volume
echo "BEACON_SWITCH_DB_VOLUME=beacon-staging_other" >> "$STACK/.env"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "...or when BEACON_SWITCH_DB_VOLUME names another volume"
assert_eq "" "$(cat "$FAKE/events")" "...recreating nothing"
on_old_volume
touch "$FAKE/fail-inspect-postgres"  # Docker briefly can't say which volume PostgreSQL has
assert_eq 1 "$(rc deploy beacon-staging:0.0.2-2222222)" "a deploy that can't tell which volume PostgreSQL has fails"
rm -f "$FAKE/fail-inspect-postgres"
assert_eq "" "$(cat "$FAKE/events")" "...recreating nothing"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...leaving PostgreSQL where it is"
assert_eq "sha256:$R1" "$(running)" "...and stopping nothing"
rm -f "$FAKE/compose-checks-volumes"
# Backups and restores use PostgreSQL as it is.
on_old_volume
assert_eq 0 "$(rc backup)" "a backup works"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...without switching PostgreSQL"
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | sort | tail -n 1)"
if ctl restore "backups/$dump" --yes; then pass; else fail "a restore works"; show_output; fi
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...without switching PostgreSQL either"
assert_eq "" "$(cat "$FAKE/events" | grep recreated)" "...recreating nothing"
assert_eq "data+$R1" "$(db)" "...loading the dump where the data is"
assert_eq "sha256:$R1" "$(running)" "...and starting Beacon again"
# On purpose: PostgreSQL starts empty on the new volume, and the empty-database guard stops the
# deploy there, with Beacon stopped, until a dump is loaded (or BEACON_IMAGE_TAG is emptied).
on_old_volume
set_env BEACON_SWITCH_DB_VOLUME beacon-staging_db
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "with BEACON_SWITCH_DB_VOLUME it switches, and the empty database stops the deploy"
assert_eq beacon-staging_db "$(cat "$FAKE/postgres")" "...PostgreSQL has the new volume"
assert_ok "...recreated once Beacon was stopped" grep -qx "postgres recreated on beacon-staging_db, beacon removed" "$FAKE/events"
assert_eq "data+$R1" "$(cat "$FAKE/volume-data/beacon-staging_pgdata" 2> /dev/null)" "...the data stays on the old volume"
assert_eq "" "$(running)" "...Beacon stays stopped, not started on the empty database"
reboot
assert_eq "" "$(running)" "...even after a reboot: its container is removed"
assert_ok "...and NEEDS_ATTENTION says where the data is" grep -q "still on beacon-staging_pgdata" "$STACK/NEEDS_ATTENTION"
assert_ok "...and how to load a dump" grep -q "beaconctl restore backups/" "$STACK/NEEDS_ATTENTION"
if ctl restore "backups/$dump" --yes; then pass; else fail "...after which loading a dump works"; show_output; fi
assert_eq beacon-staging_db "$(cat "$FAKE/postgres")" "...on the new volume"
assert_eq "data+$R1" "$(db)" "...with the data"
assert_eq "sha256:$R1" "$(running)" "...and Beacon running again"
assert_eq 0 "$(rc resolve)" "...then resolve"
if ctl deploy beacon-staging:0.0.2-2222222; then pass; else fail "...and deploys work on the new volume"; show_output; fi
assert_eq beacon-staging_db "$(cat "$STACK/db-volume")" "...which is recorded"

section "PostgreSQL's data mount, when it isn't just a volume"
# A folder, or nothing, mounted for PostgreSQL's data is another place than the volume compose.yaml
# names, not "no container"; and with two postgres containers, which one holds the data is unknown.
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
touch "$FAKE/compose-checks-volumes"  # Compose 2.32 or later: any `up` would switch it
echo "folder:/volume1/docker/beacon-staging/pgdata" > "$FAKE/postgres"
: > "$FAKE/events"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "a folder mounted for PostgreSQL's data gets the deploy refused, as another volume would"
assert_eq "" "$(cat "$FAKE/events")" "...recreating nothing"
assert_ok "...and NEEDS_ATTENTION names the folder" grep -q "(folder /volume1/docker/beacon-staging/pgdata)" "$STACK/NEEDS_ATTENTION"
assert_eq "sha256:$R1" "$(running)" "...stopping nothing"
rm -f "$STACK/NEEDS_ATTENTION"
echo "-" > "$FAKE/postgres"
assert_eq 3 "$(rc deploy beacon-staging:0.0.2-2222222)" "so does a container with nothing mounted there"
assert_eq "" "$(cat "$FAKE/events")" "...recreating nothing"
assert_ok "...as NEEDS_ATTENTION says" grep -q "(nothing mounted)" "$STACK/NEEDS_ATTENTION"
rm -f "$STACK/NEEDS_ATTENTION"
echo beacon-staging_db > "$FAKE/postgres"
echo 2 > "$FAKE/postgres-containers"
assert_eq 1 "$(rc deploy beacon-staging:0.0.2-2222222)" "with two postgres containers, the deploy fails rather than guess"
assert_ok "...saying why" grep -q "more than one postgres container" "$OUT"
assert_eq "sha256:$R1" "$(running)" "...stopping nothing"
rm -f "$FAKE/postgres-containers" "$FAKE/compose-checks-volumes"
if ctl deploy beacon-staging:0.0.2-2222222; then pass; else fail "...and works again with one"; show_output; fi

section "switching the database volume on purpose, with Compose before and after 2.32"
# Renaming an external volume in compose.yaml doesn't change postgres's configuration hash, so
# Compose before 2.32 (the fake, by default) keeps the container on the old volume, and 2.32 and
# later (compose-checks-volumes) recreate it while Beacon still runs on it. Here the new volume
# already holds the data, so the deploy goes on.
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
image 0.0.3-3333333 "$R3"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
echo "BEACON_SWITCH_DB_VOLUME=beacon-staging_db" >> "$STACK/.env"
before_switch() {  # PostgreSQL runs on beacon-staging_pgdata; beacon-staging_db holds a copy of the data
  echo "com.docker.compose.project=beacon-staging com.docker.compose.volume=pgdata" > "$FAKE/volumes/beacon-staging_pgdata"
  echo beacon-staging_pgdata > "$FAKE/postgres"
  echo beacon-staging_pgdata > "$STACK/db-volume"
  rm -rf "$FAKE/volume-data"
  mkdir -p "$FAKE/volume-data" && cat "$FAKE/db" > "$FAKE/volume-data/beacon-staging_db"
  : > "$FAKE/events"
}
before_switch
if ctl deploy beacon-staging:0.0.2-2222222; then pass; else fail "with Compose before 2.32, a deploy moves PostgreSQL to that volume"; show_output; fi
assert_eq beacon-staging_db "$(cat "$FAKE/postgres")" "...which it then has mounted"
assert_ok "...recreated once Beacon was stopped" grep -qx "postgres recreated on beacon-staging_db, beacon removed" "$FAKE/events"
assert_eq "data+$R1" "$(cat "$FAKE/volume-data/beacon-staging_pgdata" 2> /dev/null)" "...leaving the old volume as it was"
assert_eq "sha256:$R2" "$(running)" "...and the new version runs"
assert_eq beacon-staging_db "$(cat "$STACK/db-volume")" "...on the volume it records"
before_switch
touch "$FAKE/compose-checks-volumes"
if ctl deploy beacon-staging:0.0.3-3333333; then pass; else fail "with Compose 2.32 or later, a deploy moves it too"; show_output; fi
assert_ok "...and Beacon is stopped before PostgreSQL is recreated" grep -qx "postgres recreated on beacon-staging_db, beacon removed" "$FAKE/events"
assert_fails "...never while it runs" grep -q "beacon running" "$FAKE/events"
before_switch
assert_eq 0 "$(rc backup)" "a backup before the switch works"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...without moving PostgreSQL"
assert_eq "sha256:$R3" "$(running)" "...or stopping Beacon"
rm -f "$FAKE/compose-checks-volumes"

section "a switch of database volume that fails"
# Beacon is stopped for the switch. If the switch fails while PostgreSQL still has the volume
# with the data, Beacon starts again; if PostgreSQL lost that volume, a person is needed.
new_stack
image 0.0.1-1111111 "$R1"
image 0.0.2-2222222 "$R2"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
echo "BEACON_SWITCH_DB_VOLUME=beacon-staging_db" >> "$STACK/.env"
before_switch() {  # 0.0.1 runs on beacon-staging_pgdata; beacon-staging_db holds a copy of the data
  set_env BEACON_IMAGE_TAG 0.0.1-1111111
  echo "running sha256:$R1" > "$FAKE/beacon"
  echo "com.docker.compose.project=beacon-staging com.docker.compose.volume=pgdata" > "$FAKE/volumes/beacon-staging_pgdata"
  echo beacon-staging_pgdata > "$FAKE/postgres"
  echo "data+$R1" > "$FAKE/db"
  rm -rf "$FAKE/volume-data" && mkdir -p "$FAKE/volume-data" && echo "data+$R1" > "$FAKE/volume-data/beacon-staging_db"
  rm -f "$STACK/NEEDS_ATTENTION"
  : > "$FAKE/events"
}
before_switch
touch "$FAKE/fail-rm"  # Beacon's container goes, but the command reports an error
assert_eq 1 "$(rc deploy beacon-staging:0.0.2-2222222)" "a switch whose stop of Beacon fails exits 1"
rm -f "$FAKE/fail-rm"
assert_eq "" "$(grep recreated "$FAKE/events")" "...without recreating PostgreSQL"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...which keeps the volume with the data"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs again"
assert_ok "...without NEEDS_ATTENTION" test ! -e "$STACK/NEEDS_ATTENTION"
assert_ok "...and deploy.log says why" logged "0.0.2-2222222: failed (couldn't switch PostgreSQL to beacon-staging_db; 0.0.1-1111111 runs again)"
before_switch
touch "$FAKE/fail-postgres"  # the recreate fails before it changes anything
assert_eq 1 "$(rc deploy beacon-staging:0.0.2-2222222)" "a switch whose recreate of PostgreSQL fails exits 1"
rm -f "$FAKE/fail-postgres"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...PostgreSQL keeps the volume with the data"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs again on it"
assert_eq "data+$R1" "$(db)" "...with the data as it was"
assert_ok "...without NEEDS_ATTENTION" test ! -e "$STACK/NEEDS_ATTENTION"
before_switch
touch "$FAKE/fail-postgres"
echo down > "$FAKE/behaviour-$R1"  # and Beacon doesn't come back
assert_eq 2 "$(rc deploy beacon-staging:0.0.2-2222222)" "...but if Beacon doesn't start again then, it exits 2"
rm -f "$FAKE/fail-postgres" "$FAKE/behaviour-$R1"
assert_ok "...with NEEDS_ATTENTION saying so" grep -q "didn't start again" "$STACK/NEEDS_ATTENTION"
assert_ok "...and that the data is where it was" grep -q "still runs on beacon-staging_pgdata, with the data" "$STACK/NEEDS_ATTENTION"
# Following its advice must keep PostgreSQL where the data is, even with Compose 2.32 or later,
# which recreates a service whose volume differs from compose.yaml's on any `up` that includes it.
hint="$(sed -n 's/.*then start it: beaconctl \(.*\)$/\1/p' "$STACK/NEEDS_ATTENTION")"
assert_ok "...saying how to start Beacon" test -n "$hint"
touch "$FAKE/compose-checks-volumes"
: > "$FAKE/events"
# shellcheck disable=SC2086
ctl $hint
rm -f "$FAKE/compose-checks-volumes"
assert_eq "" "$(grep recreated "$FAKE/events")" "...which, followed, doesn't recreate PostgreSQL"
assert_eq beacon-staging_pgdata "$(cat "$FAKE/postgres")" "...leaving it on the volume with the data"
assert_eq "sha256:$R1" "$(running)" "...and starts Beacon again"
assert_eq "data+$R1" "$(db)" "...on its data"
before_switch
touch "$FAKE/fail-postgres-after-recreate"  # recreated on the new volume, but not healthy there
assert_eq 2 "$(rc deploy beacon-staging:0.0.2-2222222)" "a switch that moved PostgreSQL, which then isn't healthy, exits 2"
rm -f "$FAKE/fail-postgres-after-recreate"
assert_ok "...with NEEDS_ATTENTION" test -f "$STACK/NEEDS_ATTENTION"
assert_ok "...saying where the data is" grep -q "the data is still on beacon-staging_pgdata" "$STACK/NEEDS_ATTENTION"
assert_eq "" "$(running)" "...and Beacon stays stopped, not started on the new volume"
reboot
assert_eq "" "$(running)" "...even after a reboot"
assert_ok "...and deploy.log records it" logged "0.0.2-2222222: failed (couldn't switch PostgreSQL to beacon-staging_db)"
before_switch
touch "$FAKE/fail-query"  # switched, but then PostgreSQL can't be asked whether the database has data
assert_eq 2 "$(rc deploy beacon-staging:0.0.2-2222222)" "a switch after which PostgreSQL can't be asked about the data exits 2"
rm -f "$FAKE/fail-query"
assert_ok "...with NEEDS_ATTENTION" grep -q "couldn't be asked" "$STACK/NEEDS_ATTENTION"
assert_eq "" "$(running)" "...and Beacon stays stopped"
reboot
assert_eq "" "$(running)" "...even after a reboot"
before_switch
touch "$FAKE/fail-pg_dump"  # switched, then the backup fails
assert_eq 1 "$(rc deploy beacon-staging:0.0.2-2222222)" "a deploy whose backup fails after a switch exits 1"
rm -f "$FAKE/fail-pg_dump"
assert_eq "sha256:$R1" "$(running)" "...and starts the version the switch stopped again"
assert_ok "...saying so" logged "0.0.2-2222222: failed (backup failed; 0.0.1-1111111 runs again)"

section "beaconctl start"
# Starts the version .env names, as after a failure that left Beacon stopped, with PostgreSQL as
# it is.
new_stack
image 0.0.1-1111111 "$R1"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
ctl compose stop beacon
assert_eq "" "$(running)" "(Beacon is stopped)"
if ctl start; then pass; else fail "beaconctl start starts the version .env names"; show_output; fi
assert_eq "sha256:$R1" "$(running)" "...which runs"
assert_ok "...and deploy.log records it" logged "start 0.0.1-1111111 -> 0.0.1-1111111: ok"
assert_eq 0 "$(rc start)" "starting it when it runs already is fine"
# A switch is pending: PostgreSQL has the volume with the data, compose.yaml names another.
echo "com.docker.compose.project=beacon-staging com.docker.compose.volume=pgdata" > "$FAKE/volumes/beacon-staging_pgdata"
echo beacon-staging_pgdata > "$FAKE/postgres"
ctl compose stop beacon
touch "$FAKE/compose-checks-volumes"
: > "$FAKE/events"
if ctl start; then pass; else fail "with a switch pending and Compose 2.32 or later, it starts Beacon"; show_output; fi
rm -f "$FAKE/compose-checks-volumes"
assert_eq "" "$(cat "$FAKE/events")" "...without recreating PostgreSQL"
assert_eq "sha256:$R1" "$(running)" "...on the volume with the data"
echo beacon-staging_db > "$FAKE/postgres"
ctl compose stop beacon
echo "" > "$FAKE/db"  # the data is gone
assert_eq 3 "$(rc start)" "it refuses to start on an empty database, though a version was deployed"
assert_eq "" "$(running)" "...starting nothing"
assert_ok "...saying how to load a dump" grep -q "beaconctl restore" "$OUT"
assert_ok "...without writing NEEDS_ATTENTION" test ! -e "$STACK/NEEDS_ATTENTION"
echo "data+$R1" > "$FAKE/db"
echo "2026-12-31T00:00:00Z A restore of backups/x.sql.gz started and hasn't finished." > "$STACK/RESTORING"
assert_eq 3 "$(rc start)" "it refuses while a restore hasn't finished"
assert_ok "...saying why" grep -q "RESTORING" "$OUT"
assert_eq "" "$(running)" "...starting nothing"
rm -f "$STACK/RESTORING"
set_env BEACON_IMAGE_TAG ""
assert_eq 1 "$(rc start)" "with no version deployed, there's nothing to start"
set_env BEACON_IMAGE_TAG 0.0.1-1111111
echo never-ready > "$FAKE/behaviour-$R1"
assert_eq 1 "$(rc start)" "a version that doesn't become healthy fails"
rm -f "$FAKE/behaviour-$R1"
assert_ok "...and deploy.log says so" logged "start 0.0.1-1111111 -> 0.0.1-1111111: failed (not healthy)"

section "the database volume and compose down -v"
new_stack
image 0.0.1-1111111 "$R1"
ctl deploy beacon-staging:0.0.1-1111111 || { fail "set-up deploy"; show_output; }
assert_eq 0 "$(rc compose down -v)" "beaconctl compose down -v works"
assert_ok "...and leaves the database volume" test -e "$FAKE/volumes/beacon-staging_db"
assert_ok "...and the media volume" test -e "$FAKE/volumes/beacon-staging_media"
# Compose finds a project's volumes by their labels, so a project-wide `down -v` deletes the ones
# it made even without the compose file. The old beacon-staging_pgdata is one of those.
echo "com.docker.compose.project=beacon-staging com.docker.compose.volume=pgdata" > "$FAKE/volumes/beacon-staging_pgdata"
(cd "$TMP" && "$FAKEBIN/docker" compose -p beacon-staging down -v) > /dev/null 2>&1
assert_ok "beacon-staging_db, made without labels, survives a project-wide down -v" test -e "$FAKE/volumes/beacon-staging_db"
assert_ok "...and so does beacon-staging_media" test -e "$FAKE/volumes/beacon-staging_media"
assert_fails "...which deletes a volume Compose made, like the old beacon-staging_pgdata" test -e "$FAKE/volumes/beacon-staging_pgdata"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a deploy afterwards starts the stack again"; show_output; fi
assert_eq "data+$R1" "$(db)" "...on the data that was there"

# ---------------------------------------------------------------- full backups

# The stack's backup script runs in the backup and restore containers; here it runs on this machine
# with the fake PostgreSQL tools (scripts/test/fake/pg/), the stack's backups/ and the media volume
# in $FAKE/media, as the fake Docker's `compose run` does for beaconctl.
PGFAKE="$FAKEBIN/pg"
tool() {
  (BEACON_BACKUP_DIR="$STACK/backups" BEACON_MEDIA_DIR="$FAKE/media" PATH="$PGFAKE:$FAKEBIN:$PATH" \
    bash "$STACK/backup/beacon-backup" "$@") > "$OUT" 2>&1
}
FULL_RE='^[0-9]{8}T[0-9]{6}Z$'
fulls() { ls -1 "$STACK/backups/full" 2> /dev/null | grep -E "$FULL_RE" | sort; }
newest_full() { fulls | tail -n 1; }
partials() { ls -1A "$STACK/backups/full" 2> /dev/null | grep -E '^\.(partial|deleting)-' || true; }
media_file() {  # <path under objects/> <content>
  mkdir -p "$FAKE/media/objects/$(dirname "$1")" && printf '%s\n' "$2" > "$FAKE/media/objects/$1"
}
inode() { ls -i "$1" | awk '{ print $1 }'; }
full_status() { sed -n "s/^$1=//p" "$STACK/backups/full/status" 2> /dev/null; }
info_of() { sed -n "s/^$2=//p" "$STACK/backups/full/$1/info"; }
dbs() { ls -1 "$FAKE/dbs" 2> /dev/null | tr '\n' ' ' | sed 's/ $//'; }
# in_order <step>...: $FAKE/steps has lines starting with these, in this order (others between).
in_order() {
  PATS="$(printf '%s\n' "$@")" awk 'BEGIN { n = split(ENVIRON["PATS"], p, "\n"); i = 1 }
    i <= n && index($0, p[i]) == 1 { i++ } END { exit !(i > n) }' "$FAKE/steps" 2> /dev/null && return 0
  { echo "      steps were:"; sed 's/^/      | /' "$FAKE/steps" 2> /dev/null; } >&3
  return 1
}
no_step() { ! grep -q "^$1" "$FAKE/steps" 2> /dev/null; }
# rename_full <name> <new name>: make a backup look older (retention keeps one a day).
rename_full() { mv "$STACK/backups/full/$1" "$STACK/backups/full/$2"; }
CLEANUP_LOCK_HEX="$(sed -n 's/^const LOCK: i64 = 0x\([0-9a-f_]*\);.*/\1/p' "$ROOT/crates/server/src/cleanup.rs" | tr -d _)"

section "full backups: configuration"
assert_ok "crates/server/src/cleanup.rs's lock can be read" test -n "$CLEANUP_LOCK_HEX"
assert_eq "$((16#$CLEANUP_LOCK_HEX))" "$(sed -n 's/^CLEANUP_LOCK=//p' "$ROOT/deploy/nas/backup/beacon-backup")" \
  "the backup holds the clean-up's own advisory lock (cleanup::LOCK)"
nas_compose="$ROOT/deploy/nas/compose.yaml"
service_of() { sed -n "/^  $1:/,/^  [a-z]/p" "$nas_compose"; }
assert_ok "compose.yaml names the database's image once, as x-postgres-image" \
  grep -Eqx 'x-postgres-image: &postgres-image postgres:[0-9]+[^ ]*' "$nas_compose"
assert_ok "...which the postgres service runs" grep -qx '    image: \*postgres-image' <<< "$(service_of postgres)"
x_backup="$(sed -n '/^x-backup: &backup$/,/^[a-z]/p' "$nas_compose")"
assert_ok "...and the backup and restore services, so pg_dump is always the server's version" grep -qx '  image: \*postgres-image' <<< "$x_backup"
for s in backup restore; do
  assert_ok "the $s service shares x-backup" grep -qx '    <<: \*backup' <<< "$(service_of "$s")"
done
assert_ok "x-backup drops every capability" grep -qx '    - ALL' <<< "$(sed -n '/^  cap_drop:/,/^  [a-z]/p' <<< "$x_backup")"
assert_eq "CHOWN DAC_OVERRIDE FOWNER" "$(sed -n '/^  cap_add:/,/^  [a-z]/p' <<< "$x_backup" | sed -n 's/^    - //p' | tr '\n' ' ' | sed 's/ $//')" \
  "...but the three it needs"
assert_ok "...with a read-only root filesystem" grep -qx '  read_only: true' <<< "$x_backup"
assert_ok "...and no-new-privileges" grep -qx '    - no-new-privileges:true' <<< "$x_backup"
assert_ok "the backup service mounts the media read-only" grep -qx '      - media:/media:ro' <<< "$(service_of backup)"
assert_ok "...and the restore service read-write (it's the one that restores it)" grep -qx '      - media:/media' <<< "$(service_of restore)"
assert_ok "the restore service mounts the backups read-only" grep -q 'backups:/backups:ro$' <<< "$(service_of restore)"
assert_ok "the restore service only runs when asked (a profile)" grep -qx '    profiles: \["restore"\]' <<< "$(service_of restore)"
for s in backup restore; do
  assert_eq "" "$(service_of "$s" | grep -E 'BEACON_STACK_DIR[^}]*}:')" "the $s service doesn't mount the stack directory (.env, the deploy key)"
done
assert_ok "stack version 4 or later, so the updater waits for deploy-nas.sh to install the backup service" \
  test "$(tr -d '[:space:]' < "$ROOT/deploy/nas/stack-version")" -ge 4

section "full backups: a backup"
new_stack
echo "data+$R1" > "$FAKE/db"
media_file 5b/item-1/full "photo one"
media_file 5b/item-1/thumb "thumb one"
media_file 0a/item-2/full "file two"
: > "$FAKE/media/objects/.write-check-Ab12"
mkdir -p "$FAKE/media/tmp" && echo "half" > "$FAKE/media/tmp/upload-1.part"
if tool run; then pass; else fail "a backup run succeeds"; show_output; fi
b1="$(newest_full)"
B="$STACK/backups/full/$b1"
assert_ok "...making a backup named after its UTC time" test -n "$b1"
assert_eq "$b1" "$(tail -n 1 "$OUT")" "...whose name it prints last"
for f in database.pgdump tables schema info SHA256SUMS; do assert_ok "...with $f" test -s "$B/$f"; done
assert_eq "DB:data+$R1" "$(sed -n 2p "$B/database.pgdump")" "the dump holds the database"
assert_eq "$(printf 'public._sqlx_migrations\t1\npublic.content\t%s' $((5 + ${#R1})))" "$(cat "$B/tables")" \
  "tables has every table's row count"
assert_eq "1" "$(info_of "$b1" migration)" "info has the newest migration"
assert_eq "photo one" "$(cat "$B/media/objects/5b/item-1/full")" "the media is in it"
assert_eq 3 "$(info_of "$b1" media_files)" "...every file of it"
assert_fails "...but not the server's write probe" test -e "$B/media/objects/.write-check-Ab12"
assert_fails "...or uploads in progress" test -e "$B/media/tmp"
assert_eq "drwx------" "$(ls -ld "$B" | cut -c1-10)" "the backup is private"
assert_eq "" "$(find "$B" -type f ! -perm 600)" "...every file in it"
assert_eq "" "$(find "$B" -type d ! -perm 700)" "...and every folder"
assert_eq "7" "$(wc -l < "$B/SHA256SUMS" | tr -d ' ')" "SHA256SUMS lists every file but itself"
assert_ok "the clean-up's lock was taken first, and given back after the copy" in_order "pin lock $((16#$CLEANUP_LOCK_HEX))" "pg_dump beacon" "pin unlock $((16#$CLEANUP_LOCK_HEX))" "pin end"
assert_ok "...and the session ended (the lock with it)" test ! -e "$FAKE/pin-held"
assert_eq ok "$(full_status last_result)" "backups/full/status says it went well"
assert_eq "$b1" "$(full_status last_success)" "...and names it"
assert_eq "" "$(partials)" "nothing partial is left"
if tool verify "$b1"; then pass; else fail "the backup matches its checksums"; show_output; fi

section "full backups: the next one links what hasn't changed"
rename_full "$b1" 20270101T023000Z
b1=20270101T023000Z
echo "data+$R1+$R2" > "$FAKE/db"
media_file 0a/item-3/full "new file"
rm -f "$FAKE/media/objects/0a/item-2/full"
sleep 1
media_file 5b/item-1/thumb "thumb changed, longer"
if tool run; then pass; else fail "a second backup succeeds"; show_output; fi
b2="$(newest_full)"
assert_ok "...as a new backup" test "$b2" != "$b1"
assert_eq "$(inode "$STACK/backups/full/$b1/media/objects/5b/item-1/full")" "$(inode "$STACK/backups/full/$b2/media/objects/5b/item-1/full")" \
  "an unchanged file is hard-linked to the previous backup's copy"
assert_eq "new file" "$(cat "$STACK/backups/full/$b2/media/objects/0a/item-3/full")" "a new file is copied"
assert_eq "thumb changed, longer" "$(cat "$STACK/backups/full/$b2/media/objects/5b/item-1/thumb")" "a changed file is copied"
assert_eq "thumb one" "$(cat "$STACK/backups/full/$b1/media/objects/5b/item-1/thumb")" "...never written through the previous backup's link"
assert_fails "a file deleted since isn't carried over" test -e "$STACK/backups/full/$b2/media/objects/0a/item-2/full"
assert_eq "1 2" "$(info_of "$b2" media_linked) $(info_of "$b2" media_copied)" "info counts the linked and copied files"
assert_eq "$b1" "$(info_of "$b2" previous)" "...and names the previous backup"
if tool verify "$b2"; then pass; else fail "the checksums a linked file carries over still match"; show_output; fi
if tool verify "$b1"; then pass; else fail "...and the previous backup is untouched"; show_output; fi

section "full backups: a run that fails leaves no backup"
# failed_run <what> <text the status must have>: the run fails, with no new backup and nothing
# partial left, and backups/full/status says why, still naming the last good backup.
failed_run() {
  local before last
  before="$(fulls | tr '\n' ' ')"
  last="$(full_status last_success)"
  assert_eq 1 "$(tool run; echo $?)" "$1: the run fails"
  assert_eq "$before" "$(fulls | tr '\n' ' ')" "...with no new backup"
  assert_eq "" "$(partials)" "...and nothing partial left"
  assert_ok "...backups/full/status says so" grep -q "^last_result=failed: .*$2" "$STACK/backups/full/status"
  assert_eq "$last" "$(full_status last_success)" "...and still names the last good backup"
  assert_ok "...the clean-up's lock is released" test ! -e "$FAKE/pin-held"
}
touch "$FAKE/fail-pg_dump"
failed_run "pg_dump fails" "pg_dump failed"
rm -f "$FAKE/fail-pg_dump"
touch "$FAKE/truncate-pgdump"
failed_run "a dump that doesn't read back to the end" "doesn't read back"
touch "$FAKE/pin-drop"
failed_run "the session holding the clean-up's lock is lost before the media is copied" "lock ended before the media was copied"
touch "$FAKE/pin-lost"
failed_run "the server ended the session meanwhile, so its lock was already gone (psql still running)" "lock ended before the media was copied"
rm -f "$FAKE/pin-lost"
touch "$FAKE/pin-disconnect"
failed_run "the connection broke meanwhile (psql only finds out at the unlock)" "lock ended before the media was copied"
rm -f "$FAKE/pin-disconnect"
echo "" > "$FAKE/db"
failed_run "an empty database (no migrations table)" "no migrations table"
echo "data+$R1+$R2" > "$FAKE/db"
media_file 0a/item-4/full "can't read me"
chmod 000 "$FAKE/media/objects/0a/item-4/full"
failed_run "a media file that can't be read" "Can't copy media file objects/0a/item-4/full"
chmod 600 "$FAKE/media/objects/0a/item-4/full"
media_file "0a/item-5/odd name" "?"
failed_run "a media file the server can't have made" "can't have made"
rm -rf "$FAKE/media/objects/0a/item-5"
# A df that reports $FAKE/df-free-kb kilobytes free (10000 when that's missing).
mkdir -p "$TMP/small-disk"
printf '%s\n' '#!/bin/sh' 'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"' \
  'echo "/dev/fake 9000000000 1 $(cat "$FAKE/df-free-kb" 2> /dev/null || echo 10000) 99% /"' > "$TMP/small-disk/df"
chmod +x "$TMP/small-disk/df"
PATH="$TMP/small-disk:$PATH" failed_run "too little free disk" "MiB free for backups"
touch "$FAKE/lock-busy-9"
failed_run "a deploy that holds the backup lock too long" "held the backup lock"
rm -f "$FAKE/lock-busy-9"
mkdir -p "$STACK/backups/full/.partial-20261231T000000Z/media" "$STACK/backups/full/.deleting-20261230T000000Z"
echo "half" > "$STACK/backups/full/.partial-20261231T000000Z/database.pgdump"
sleep 1
if tool run; then pass; else fail "after all that, a run succeeds"; show_output; fi
assert_eq "" "$(partials)" "...and removes what a killed run or prune left"
assert_eq ok "$(full_status last_result)" "...and the status is ok again"

section "full backups: checks"
b="$(newest_full)"
B="$STACK/backups/full/$b"
cp -p "$B/database.pgdump" "$TMP/dump.saved"
printf 'X' >> "$B/database.pgdump"
assert_eq 1 "$(tool verify "$b"; echo $?)" "a changed byte fails the check"
assert_ok "...naming the file" grep -q "database.pgdump: FAILED" "$OUT"
cp -p "$TMP/dump.saved" "$B/database.pgdump"
mv "$B/tables" "$TMP/tables.saved"
assert_eq 1 "$(tool verify "$b"; echo $?)" "a missing file fails the check"
mv "$TMP/tables.saved" "$B/tables"
echo "extra" > "$B/media/objects/0a/extra"
assert_eq 1 "$(tool verify "$b"; echo $?)" "a file the list doesn't name fails the check"
assert_ok "...naming it" grep -q "media/objects/0a/extra" "$OUT"
rm -f "$B/media/objects/0a/extra"
# A link in place of a file would pass the checksums (they follow it), and a restore would copy
# the link: to whatever it points at.
f="$(cd "$B" && find media -type f | head -n 1)"
cp -p "$B/$f" "$TMP/linked-file"
rm -f "$B/$f"
ln -s "$TMP/linked-file" "$B/$f"
assert_eq 1 "$(tool verify "$b"; echo $?)" "a symbolic link in place of a file fails the check, though its target matches"
assert_ok "...naming it" grep -q "$f" "$OUT"
rm -f "$B/$f"
cp -p "$TMP/linked-file" "$B/$f"
ln -s /etc "$B/media/objects/elsewhere"
assert_eq 1 "$(tool verify "$b"; echo $?)" "...and so does a link the list doesn't name"
assert_ok "...naming it" grep -q "media/objects/elsewhere" "$OUT"
rm -f "$B/media/objects/elsewhere"
if tool verify "$b"; then pass; else fail "put back, it passes"; show_output; fi
assert_eq 1 "$(tool verify 20200101T000000Z; echo $?)" "checking a backup that isn't there fails"
assert_eq 1 "$(tool verify ../../etc; echo $?)" "...and so does a name that isn't a backup's"

section "full backups: the free space a run needs"
new_stack
echo "data+$R1" > "$FAKE/db"
mkdir -p "$FAKE/media/objects/7c/item-big"
dd if=/dev/zero of="$FAKE/media/objects/7c/item-big/full" bs=1024 count=3072 2> /dev/null
echo $((1048576 + 1024)) > "$FAKE/df-free-kb"   # 1 GiB and 1 MiB
PATH="$TMP/small-disk:$PATH" failed_run "the first run, with 3 MiB of media to copy and 1 GiB and 1 MiB free" "MiB free for backups"
assert_ok "...counting the media it would copy" grep -q "3 MiB of media to copy" "$OUT"
assert_ok "...before dumping or copying anything" no_step "pg_dump"
echo $((1048576 + 4096)) > "$FAKE/df-free-kb"
if PATH="$TMP/small-disk:$PATH" tool run; then pass; else fail "with 1 GiB and 4 MiB free, it goes ahead"; show_output; fi
rename_full "$(newest_full)" 20270101T023000Z
echo $((1048576 + 1024)) > "$FAKE/df-free-kb"
if PATH="$TMP/small-disk:$PATH" tool run; then pass; else fail "the next run needs no room for media that's linked, not copied"; show_output; fi
echo $((5 * 1048576 * 1024)) > "$FAKE/dbsize"   # a 5 GiB database, and no earlier dump to go by
rm -rf "$STACK/backups/full/"2*
echo $((2 * 1048576)) > "$FAKE/df-free-kb"
PATH="$TMP/small-disk:$PATH" failed_run "a first run whose database (5 GiB) may not fit in 2 GiB" "MiB free for backups"
assert_ok "...counting the database" grep -q "of database dump" "$OUT"
rm -f "$FAKE/dbsize" "$FAKE/df-free-kb"

section "full backups: retention"
# fake_full <name>: a complete backup, as far as pruning looks.
fake_full() { mkdir -p "$STACK/backups/full/$1" && echo "-" > "$STACK/backups/full/$1/SHA256SUMS"; }
new_stack
mkdir -p "$STACK/backups/full"
for month in "2026 09 30" "2026 10 31" "2026 11 30" "2026 12 31" "2027 01 02"; do
  set -- $month
  for day in $(seq 1 "$3"); do fake_full "$1$2$(printf '%02d' "$day")T023000Z"; done
done
set --
assert_eq 124 "$(fulls | wc -l | tr -d ' ')" "four months of nightly backups"
if tool prune; then pass; else fail "pruning them succeeds"; show_output; fi
assert_eq "20261130T023000Z 20261213T023000Z 20261220T023000Z 20261227T023000Z 20261228T023000Z 20261229T023000Z 20261230T023000Z 20261231T023000Z 20270101T023000Z 20270102T023000Z" \
  "$(fulls | tr '\n' ' ' | sed 's/ $//')" "...keeps 7 daily, 4 weekly (Monday to Sunday) and 3 monthly, 10 in all"
new_stack
for n in 20261201 20261202 20261203 20261204 20261205 20261220 20261221 20261222 20270102; do fake_full "${n}T023000Z"; done
tool prune
assert_eq "20261203T023000Z 20261204T023000Z 20261205T023000Z 20261220T023000Z 20261221T023000Z 20261222T023000Z 20270102T023000Z" \
  "$(fulls | tr '\n' ' ' | sed 's/ $//')" "after a gap, the last 7 days that have a backup are kept, not the last 7 calendar days"
new_stack
for n in 20270101T023000Z 20270102T023000Z 20270102T140000Z; do fake_full "$n"; done
tool prune
assert_eq "20270101T023000Z 20270102T140000Z" "$(fulls | tr '\n' ' ' | sed 's/ $//')" "with two in a day, the day's newest counts"
new_stack
for n in 20261220T023000Z 20261225T023000Z 20270102T023000Z; do fake_full "$n"; done
mkdir -p "$STACK/backups/full/20270103T023000Z" "$STACK/backups/full/.partial-20270104T023000Z" "$STACK/backups/full/notes"
echo "keep me" > "$STACK/backups/full/README"
BEACON_BACKUP_KEEP_DAILY=1 BEACON_BACKUP_KEEP_WEEKLY=0 BEACON_BACKUP_KEEP_MONTHLY=0 tool prune
assert_eq "20270102T023000Z 20270103T023000Z" "$(fulls | tr '\n' ' ' | sed 's/ $//')" \
  "keeping one, the newest good backup stays, though a newer folder without a checksum list exists"
assert_ok "...which is left alone, not counted" test -d "$STACK/backups/full/20270103T023000Z"
assert_ok "...as are folders and files that aren't backups" test -f "$STACK/backups/full/README"
assert_ok "...and partial ones (a run removes those, holding the lock)" test -d "$STACK/backups/full/.partial-20270104T023000Z"
assert_eq 1 "$(BEACON_BACKUP_KEEP_DAILY=0 tool prune; echo $?)" "keeping no daily backup is refused (the newest must stay)"
assert_eq "20270102T023000Z 20270103T023000Z" "$(fulls | tr '\n' ' ' | sed 's/ $//')" "...removing nothing"
assert_eq 1 "$(BEACON_BACKUP_TIME=25:00 tool prune; echo $?)" "a backup time that isn't one is refused"

section "full backups: the schedule"
# sched <function> [arguments]: one of the script's functions, with the script sourced.
sched() {
  (BEACON_BACKUP_DIR="$STACK/backups" BEACON_BACKUP_TIME=02:30 PATH="$PGFAKE:$FAKEBIN:$PATH"
    . "$STACK/backup/beacon-backup" && set +e && "$@")
}
epoch_of() { sched name_epoch "$1"; }
utc_of() { date -u -r "$1" +%Y%m%dT%H%M%SZ 2> /dev/null || date -u -d "@$1" +%Y%m%dT%H%M%SZ; }
assert_eq 20270102T023000Z "$(utc_of "$(epoch_of 20270102T023000Z)")" "a backup's name gives its time"
assert_eq 20240229T235959Z "$(utc_of "$(epoch_of 20240229T235959Z)")" "...leap days too"
new_stack
assert_ok "with no backup, one is due" sched backup_due "$(epoch_of 20270102T100000Z)"
fake_full 20270102T023500Z
assert_fails "after the day's backup, none is due" sched backup_due "$(epoch_of 20270102T100000Z)"
assert_fails "...until the next day's time" sched backup_due "$(epoch_of 20270103T022959Z)"
assert_ok "...when one is due again" sched backup_due "$(epoch_of 20270103T023000Z)"
new_stack
fake_full 20270102T010000Z
assert_ok "a backup from before the day's time doesn't count for that day" sched backup_due "$(epoch_of 20270102T030000Z)"
new_stack
fake_full 20280101T023500Z
assert_ok "a backup dated after now doesn't count (a clock that was, or is, wrong): one is due" sched backup_due "$(epoch_of 20270102T100000Z)"
fake_full 20270102T023500Z
assert_fails "...while one from today, next to it, still does" sched backup_due "$(epoch_of 20270102T100000Z)"

# ---------------------------------------------------------------- beaconctl and full backups

section "beaconctl full-backup, and status"
new_stack
image 0.0.1-1111111 "$R1"
ctl status
assert_ok "status says there's no full backup yet" grep -q "WARNING: no full backup yet" "$OUT"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a deploy succeeds"; show_output; fi
assert_ok "...and starts the backup service" test -e "$FAKE/backup-running"
media_file 5b/item-1/full "photo one"
if ctl full-backup; then pass; else fail "beaconctl full-backup succeeds"; show_output; fi
b="$(newest_full)"
assert_ok "...taking a full backup" test -n "$b"
assert_ok "...whose name it shows" grep -qx "$b" "$OUT"
assert_eq "data+$R1" "$(sed -n 's/^DB://p' "$STACK/backups/full/$b/database.pgdump")" "...of the running database"
ctl status
assert_ok "status shows it" grep -q "^Full       1 in backups/full, newest $b; last attempt .*: ok" "$OUT"
assert_ok "...and that the backup service runs" grep -q "The backup service runs" "$OUT"
assert_fails "...with no warning" grep -q "WARNING" "$OUT"
fake_full 20990101T023000Z
ctl status
assert_ok "status warns when the newest full backup is dated in the future" grep -q "WARNING: the newest full backup, 20990101T023000Z, is dated in the future: check the NAS clock" "$OUT"
rm -rf "$STACK/backups/full/20990101T023000Z"
cp -p "$STACK/backups/full/status" "$TMP/status.saved"
echo "last_attempt_at=2020-01-01T02:30:00Z" >> "$STACK/backups/full/status"
ctl status
assert_ok "status warns when no backup has been tried for more than 36 hours" grep -q "WARNING: no full backup has been tried for [0-9]* hours" "$OUT"
echo "last_attempt_at=2099-01-01T02:30:00Z" >> "$STACK/backups/full/status"
ctl status
assert_ok "...and when the last attempt is dated in the future" grep -q "WARNING: the last full backup attempt, 2099-01-01T02:30:00Z, is dated in the future: check the NAS clock" "$OUT"
cp -p "$TMP/status.saved" "$STACK/backups/full/status"
ctl status
assert_fails "...and not otherwise" grep -q "WARNING" "$OUT"
rm -f "$FAKE/backup-running"
ctl status
assert_ok "status warns when the backup service isn't running" grep -q "WARNING: the backup service isn't running" "$OUT"
touch "$FAKE/fail-up-backup"
assert_eq 0 "$(rc deploy beacon-staging:0.0.1-1111111)" "a deploy still succeeds when the backup service won't start"
assert_ok "...but says so" grep -q "the backup service didn't start" "$OUT"
rm -f "$FAKE/fail-up-backup"
assert_eq 0 "$(rc verify-backup "$b")" "beaconctl verify-backup checks a backup"
assert_eq 64 "$(rc verify-backup nonsense)" "...refusing a name that isn't a backup's"
touch "$FAKE/lock-busy-8"
image 0.0.2-2222222 "$R2"
assert_eq 75 "$(rc deploy beacon-staging:0.0.2-2222222)" "a deploy waits for a full backup that's running, then gives up (75)"
assert_ok "...saying why" grep -q "backup lock" "$OUT"
assert_eq "sha256:$R1" "$(running)" "...leaving the running version alone"
rm -f "$FAKE/lock-busy-8"
echo "2026-12-31T00:00:00Z A restore of backups/x.sql.gz started and hasn't finished." > "$STACK/RESTORING"
assert_eq 3 "$(rc full-backup)" "full-backup refuses while a restore hasn't finished"
rm -f "$STACK/RESTORING"

section "full backups wait while a restore hasn't finished"
# An interrupted restore of an SQL dump leaves RESTORING: the database is empty or gone. The
# backup container can't see the stack folder, so RESTORING comes with backups/full/.hold.
dump="$(ls -1 "$STACK/backups" | grep '\.sql\.gz$' | grep -v pre-restore | tail -n 1)"
touch "$FAKE/kill-during-load"
ctl restore "backups/$dump" --yes
assert_ok "an interrupted restore leaves RESTORING" test -e "$STACK/RESTORING"
assert_ok "...and backups/full/.hold" test -e "$STACK/backups/full/.hold"
assert_eq 1 "$(tool run; echo $?)" "a backup doesn't run meanwhile"
assert_ok "...saying why" grep -q "restore is in progress or didn't finish" "$OUT"
if ctl restore "backups/$dump" --yes; then pass; else fail "the restore, run again, finishes"; show_output; fi
assert_ok "...removing RESTORING" test ! -e "$STACK/RESTORING"
assert_ok "...and the hold" test ! -e "$STACK/backups/full/.hold"
echo "stale" > "$STACK/backups/full/.hold"
ctl backup
assert_ok "a hold without RESTORING is cleared by the next command that holds the deploy lock" test ! -e "$STACK/backups/full/.hold"
rm -f "$STACK/backups/"*pre-restore*

section "beaconctl restore-backup: refusals change nothing"
: > "$FAKE/steps"
unchanged() {  # <what>
  assert_eq "data+$R1" "$(db)" "$1: the database is untouched"
  assert_eq "sha256:$R1" "$(running)" "...Beacon keeps running"
  assert_ok "...never stopped" no_step "stop beacon"
  assert_eq "" "$(dbs)" "...and no other database was made"
  assert_ok "...nor anything staged in the media volume" test ! -e "$FAKE/media/objects.restoring"
}
assert_eq 64 "$(rc restore-backup)" "restore-backup without a backup's name refuses"
assert_ok "...listing the backups there are" grep -q "^  $b\$" "$OUT"
unchanged "without a name"
assert_eq 64 "$(rc restore-backup ../etc --confirm ../etc)" "a name that isn't a backup's is refused"
assert_eq 1 "$(rc restore-backup 20200101T000000Z --confirm 20200101T000000Z)" "a backup that isn't there is refused"
assert_eq 1 "$(echo "$b-typo" | rc restore-backup "$b")" "a typed name that doesn't match is refused"
assert_ok "...saying so" grep -q "that isn't the backup's name" "$OUT"
assert_eq 1 "$(rc restore-backup "$b" < /dev/null)" "nothing typed is refused"
assert_eq 1 "$(rc restore-backup "$b" --confirm 20200101T000000Z)" "a --confirm for another backup is refused"
unchanged "after the refusals"
cp -p "$STACK/backups/full/$b/database.pgdump" "$TMP/dump.saved"
printf 'X' >> "$STACK/backups/full/$b/database.pgdump"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "a backup that fails its checks isn't restored"
assert_ok "...saying so" grep -q "failed its checks" "$OUT"
unchanged "a damaged backup"
cp -p "$TMP/dump.saved" "$STACK/backups/full/$b/database.pgdump"

section "beaconctl restore-backup: staging that fails changes nothing"
touch "$FAKE/fail-pg_restore"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "a database that can't be restored"
rm -f "$FAKE/fail-pg_restore"
unchanged "a failed pg_restore"
touch "$FAKE/restore-loses-rows"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "a restored database whose row counts differ from the backup's"
assert_ok "...saying so" grep -q "row counts don't match" "$OUT"
rm -f "$FAKE/restore-loses-rows"
unchanged "row counts that differ"
PATH="$TMP/small-disk:$PATH" ctl restore-backup "$b" --confirm "$b"
assert_ok "too little room for the media" grep -q "MiB free, and the restore needs" "$OUT"
unchanged "too little room"
echo $((5 * 1048576 * 1024)) > "$FAKE/dbsize"
echo $((2 * 1048576)) > "$FAKE/df-free-kb"
assert_eq 1 "$(PATH="$TMP/small-disk:$PATH" rc restore-backup "$b" --confirm "$b")" "too little room to restore a copy of the 5 GiB database"
assert_ok "...saying so" grep -q "copy of the database" "$OUT"
rm -f "$FAKE/dbsize" "$FAKE/df-free-kb"
unchanged "too little room for the database"

section "beaconctl restore-backup: the restore"
echo "data+$R1+later" > "$FAKE/db"
media_file 0a/item-9/full "uploaded after the backup"
rm -f "$FAKE/media/objects/5b/item-1/full"  # deleted since (the clean-up, say)
: > "$FAKE/steps"
if echo "$b" | ctl restore-backup "$b"; then pass; else fail "restore-backup with the typed name succeeds"; show_output; fi
assert_eq "data+$R1" "$(db)" "the database is the backup's"
assert_eq "photo one" "$(cat "$FAKE/media/objects/5b/item-1/full" 2> /dev/null)" "...and so is the media, files deleted since included"
assert_fails "...without files uploaded since" test -e "$FAKE/media/objects/0a/item-9/full"
assert_eq "sha256:$R1" "$(running)" "the version .env names runs again"
stamp="$(ls -1 "$FAKE/dbs" | sed -n 's/^beacon_before_restore_//p')"
assert_ok "the database from before is kept" test -n "$stamp"
assert_eq "data+$R1+later" "$(cat "$FAKE/dbs/beacon_before_restore_$stamp" 2> /dev/null)" "...as it was"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects.before-restore-$stamp/0a/item-9/full" 2> /dev/null)" "...and the media from before"
assert_ok "in order: checked, restored into a new database, counted and staged while Beacon ran; then stopped, swapped, started, healthy" \
  in_order "run restore verify" "run restore restore-prepare" "create beacon_restore" "pg_restore beacon_restore" \
  "stop beacon" "run restore restore-switch" "rename beacon -> beacon_before_restore_$stamp" "rename beacon_restore -> beacon" \
  "start beacon" "health"
assert_ok "RESTORING is gone" test ! -e "$STACK/RESTORING"
assert_ok "...and there's no NEEDS_ATTENTION" test ! -e "$STACK/NEEDS_ATTENTION"
assert_ok "deploy.log records it" logged "restore-backup 0.0.1-1111111 -> $b: ok"
assert_ok "the output says how to undo it" grep -q "undo-restore $stamp --yes" "$OUT"

# The server the backup is restored into may sort text differently from the one it was taken on
# (its default collation): the tables are listed in byte order, so their counts still compare.
ctl undo-restore "$stamp" --yes > /dev/null 2>&1
ctl discard-restore-leftovers --yes > /dev/null 2>&1
touch "$FAKE/collation-beacon_restore"
if ctl restore-backup "$b" --confirm "$b"; then pass; else fail "a restore into a database that sorts text another way succeeds"; show_output; fi
rm -f "$FAKE/collation-beacon_restore"
assert_eq "data+$R1" "$(db)" "...with the backup's database in use"
stamp="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$OUT" | head -n 1)"

section "beaconctl undo-restore and discard-restore-leftovers"
ctl status
assert_ok "status says the data from before the restore is kept, and how to discard it" \
  grep -q "^Restores   the data from before restore $stamp is kept.*discard-restore-leftovers --stamp $stamp --yes" "$OUT"
assert_eq 1 "$(rc undo-restore "$stamp")" "undo-restore without --yes refuses"
assert_eq "data+$R1" "$(db)" "...changing nothing"
assert_eq 64 "$(rc undo-restore 123 --yes)" "...and so does a stamp that isn't one"
: > "$FAKE/steps"
if ctl undo-restore "$stamp" --yes; then pass; else fail "undo-restore --yes succeeds"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "the database from before is back"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...and the media"
assert_eq "data+$R1" "$(cat "$FAKE/dbs/beacon_restored_$stamp" 2> /dev/null)" "the restored database is kept"
assert_ok "...Beacon stopped and started around it" in_order "stop beacon" "run restore restore-unswitch" "start beacon" "health"
assert_eq "sha256:$R1" "$(running)" "...and runs"
ctl status
assert_ok "status says the restored copy is kept" grep -q "^Restores   restore $stamp was undone, and the restored copy is kept" "$OUT"
if ctl discard-restore-leftovers; then pass; else fail "discard-restore-leftovers lists what restores kept"; show_output; fi
assert_ok "...the database" grep -q "database beacon_restored_$stamp" "$OUT"
assert_ok "...and the media" grep -q "media objects.restored-$stamp" "$OUT"
assert_ok "...deleting nothing without --yes" test -f "$FAKE/dbs/beacon_restored_$stamp"
echo "2026-12-31T00:00:00Z A restore of the full backup x started and hasn't finished." > "$STACK/RESTORING"
assert_eq 3 "$(rc discard-restore-leftovers --yes)" "it refuses while a restore hasn't finished"
assert_ok "...deleting nothing" test -f "$FAKE/dbs/beacon_restored_$stamp"
rm -f "$STACK/RESTORING"
if ctl discard-restore-leftovers --yes; then pass; else fail "discard-restore-leftovers --yes succeeds"; show_output; fi
assert_eq "" "$(dbs)" "...removing the databases restores kept"
assert_eq "objects" "$(ls -1 "$FAKE/media" | tr '\n' ' ' | sed 's/ $//')" "...and their media folders"
ctl status
assert_fails "status has nothing about restores any more" grep -q "^Restores" "$OUT"

section "beaconctl restore-backup: a switch that fails"
echo "data+$R1+later" > "$FAKE/db"
touch "$FAKE/fail-rename"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "swapping the databases fails: the restore fails"
rm -f "$FAKE/fail-rename"
assert_eq "data+$R1+later" "$(db)" "...the database is as it was"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs again on it"
assert_ok "...RESTORING is gone" test ! -e "$STACK/RESTORING"
assert_ok "...with no NEEDS_ATTENTION (nothing changed)" test ! -e "$STACK/NEEDS_ATTENTION"
assert_eq "" "$(dbs)" "...and what was staged is removed"
: > "$FAKE/steps"
echo "$FAKE/media" > "$FAKE/readonly-before-restore-restore-switch"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "moving the media fails: the restore fails"
chmod u+w "$FAKE/media"
assert_eq "data+$R1+later" "$(db)" "...and the database swap is undone"
assert_ok "...in that order" in_order "rename beacon -> beacon_before_restore_" "rename beacon_restore -> beacon" \
  "rename beacon -> beacon_restore" "rename beacon_before_restore_"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...the media is as it was"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs again"
ctl discard-restore-leftovers --yes > /dev/null 2>&1
echo "$FAKE/media" > "$FAKE/readonly-before-restore-restore-switch"
touch "$FAKE/fail-second-rename"
assert_eq 2 "$(rc restore-backup "$b" --confirm "$b")" "moving the media fails and so does undoing the swap: a person is needed (2)"
chmod u+w "$FAKE/media"
rm -f "$FAKE/fail-rename"
stamp1="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$STACK/NEEDS_ATTENTION" | head -n 1)"
assert_ok "...NEEDS_ATTENTION says to go back with undo-restore" test -n "$stamp1"
assert_ok "...RESTORING stays, and says so too" grep -q "undo-restore $stamp1 --yes" "$STACK/RESTORING"
assert_eq "" "$(running)" "...and Beacon stays stopped"
assert_eq 3 "$(rc deploy beacon-staging:0.0.1-1111111)" "...so deploys wait"
rm -f "$STACK/NEEDS_ATTENTION"
: > "$FAKE/steps"
assert_eq 3 "$(rc restore-backup "$b" --confirm "$b")" "running the restore again is refused while that switch is unfinished"
assert_ok "...pointing to undo-restore" grep -q "undo-restore $stamp1 --yes" "$OUT"
assert_ok "...touching nothing" no_step "run restore restore-prepare"
assert_eq "data+$R1+later" "$(cat "$FAKE/dbs/beacon_before_restore_$stamp1" 2> /dev/null)" "...so the data from before stays where the stamp says"
if ctl undo-restore "$stamp1" --yes; then pass; else fail "undo-restore with the stamp it printed goes back"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...to the database from before the restore"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...and its media"
assert_ok "...removing what that restore staged" test ! -e "$FAKE/media/objects.restoring"
assert_ok "...RESTORING is gone" test ! -e "$STACK/RESTORING"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs"
ctl discard-restore-leftovers --yes > /dev/null 2>&1

section "beaconctl restore-backup: the data from before an earlier restore is never hidden"
if ctl restore-backup "$b" --confirm "$b"; then pass; else fail "a restore succeeds"; show_output; fi
stamp2="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$OUT" | head -n 1)"
assert_ok "...printing its stamp" test -n "$stamp2"
sleep 1
: > "$FAKE/steps"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "another restore is refused while the first one's data from before is kept"
assert_ok "...saying how to discard it" grep -q "discard-restore-leftovers --stamp $stamp2 --yes" "$OUT"
assert_ok "...or to go back to it" grep -q "undo-restore $stamp2 --yes" "$OUT"
assert_ok "...touching nothing" no_step "run restore restore-prepare"
if ctl undo-restore "$stamp2" --yes; then pass; else fail "undo-restore with that stamp"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...brings back the data from before the first restore"
ctl discard-restore-leftovers --yes > /dev/null 2>&1
# The NAS dies between the database swap and the media swap: the restored database is in use, the
# media from before is moved aside, the restored media is still staged, and RESTORING says so.
S=20270102120000
cp -p "$FAKE/db" "$FAKE/dbs/beacon_before_restore_$S"
echo "data+$R1" > "$FAKE/db"
mv "$FAKE/media/objects" "$FAKE/media/objects.before-restore-$S"
cp -pR "$STACK/backups/full/$b/media/objects" "$FAKE/media/objects.restoring"
echo "$b" > "$FAKE/media/.restoring-from"
printf '%s\n' "2027-01-02T12:00:00Z A restore of the full backup $b started and hasn't finished (stamp $S); Beacon is stopped for it." \
  "  If beaconctl isn't running any more, it was interrupted. Put back the data from before it: beaconctl undo-restore $S --yes" > "$STACK/RESTORING"
ctl compose stop beacon
assert_eq 3 "$(rc restore-backup "$b" --confirm "$b")" "after a switch cut short, running the restore again is refused"
if ctl undo-restore "$S" --yes; then pass; else fail "...and undo-restore puts back the data from before"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...its database"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...and its media"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs on it"
ctl discard-restore-leftovers --yes > /dev/null 2>&1
# An undo cut short between its database swap and its media swap carries on when run again.
S=20270102130000
echo "data+$R1" > "$FAKE/dbs/beacon_restored_$S"
cp -pR "$STACK/backups/full/$b/media/objects" "$FAKE/media/objects.restored-$S"
mv "$FAKE/media/objects" "$FAKE/media/objects.before-restore-$S"
printf '%s\n' "2027-01-02T13:00:00Z Undoing restore $S started and hasn't finished; Beacon is stopped for it." \
  "  If beaconctl isn't running any more, it was interrupted. Run it again: beaconctl undo-restore $S --yes" > "$STACK/RESTORING"
ctl compose stop beacon
if ctl undo-restore "$S" --yes; then pass; else fail "an undo cut short finishes when run again"; show_output; fi
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...putting the media from before back"
assert_eq "data+$R1+later" "$(db)" "...with its database"
assert_ok "...RESTORING is gone" test ! -e "$STACK/RESTORING"
ctl discard-restore-leftovers --yes > /dev/null 2>&1

section "beaconctl discard-restore-leftovers: one restore's data at a time"
# What two restores kept: the restored copy an undo kept (stamp 1), and the data from before a
# second restore (stamp 2).
S1=20270102140000
S2=20270102150000
echo "data+$R1" > "$FAKE/dbs/beacon_restored_$S1"
cp -pR "$STACK/backups/full/$b/media/objects" "$FAKE/media/objects.restored-$S1"
echo "data+$R1+older" > "$FAKE/dbs/beacon_before_restore_$S2"
cp -pR "$FAKE/media/objects" "$FAKE/media/objects.before-restore-$S2"
assert_eq 1 "$(rc discard-restore-leftovers --yes)" "with two restores' data kept, discarding needs --stamp"
assert_ok "...naming both" grep -q "$S1" "$OUT"
assert_ok "...both of them" grep -q "$S2" "$OUT"
assert_ok "...deleting nothing" test -f "$FAKE/dbs/beacon_before_restore_$S2" -a -f "$FAKE/dbs/beacon_restored_$S1"
if ctl discard-restore-leftovers --stamp "$S1" --yes; then pass; else fail "--stamp discards one restore's data"; show_output; fi
assert_fails "...its database" test -e "$FAKE/dbs/beacon_restored_$S1"
assert_fails "...and its media" test -e "$FAKE/media/objects.restored-$S1"
assert_ok "...and only that: the other restore's data from before stays" test -f "$FAKE/dbs/beacon_before_restore_$S2"
assert_ok "...with its media" test -d "$FAKE/media/objects.before-restore-$S2"
assert_eq 64 "$(rc discard-restore-leftovers --stamp nonsense --yes)" "a stamp that isn't one is refused"
printf '%s\n' "2027-01-02T15:00:00Z Restoring backup $b failed partway through the switch (the log above says where), and Beacon is stopped." \
  "  Fix the cause, then put back the data from before the restore: beaconctl undo-restore $S2 --yes" > "$STACK/NEEDS_ATTENTION"
assert_eq 3 "$(rc discard-restore-leftovers --stamp "$S2" --yes)" "while NEEDS_ATTENTION is about a restore, nothing is discarded"
assert_ok "...saying why" grep -q "NEEDS_ATTENTION" "$OUT"
assert_ok "...keeping the data from before" test -f "$FAKE/dbs/beacon_before_restore_$S2"
rm -f "$STACK/NEEDS_ATTENTION"
if ctl discard-restore-leftovers --yes; then pass; else fail "with one restore's data left, --yes alone discards it"; show_output; fi
assert_eq "" "$(dbs)" "...removing it"

section "beaconctl restore-backup: a rename that went through, though psql failed"
echo "data+$R1+later" > "$FAKE/db"
touch "$FAKE/lose-rename-reply"
if ctl restore-backup "$b" --confirm "$b"; then pass; else fail "the swap's COMMIT went through but its reply was lost: the restore carries on"; show_output; fi
rm -f "$FAKE/lose-rename-reply"
assert_ok "...saying the renames went through" grep -q "went through, though psql" "$OUT"
assert_eq "data+$R1" "$(db)" "...with the backup's database in use"
assert_eq "photo one" "$(cat "$FAKE/media/objects/5b/item-1/full" 2> /dev/null)" "...and its media"
assert_eq "sha256:$R1" "$(running)" "...and Beacon running on them"
assert_ok "...RESTORING is gone" test ! -e "$STACK/RESTORING"
stamp="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$OUT" | head -n 1)"
touch "$FAKE/lose-rename-reply"
if ctl undo-restore "$stamp" --yes; then pass; else fail "...and so does an undo whose reply was lost"; show_output; fi
rm -f "$FAKE/lose-rename-reply"
assert_eq "data+$R1+later" "$(db)" "...which brings back the database from before"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...and its media"
ctl discard-restore-leftovers --yes > /dev/null 2>&1

section "beaconctl restore-backup: a folder in the way of a media move"
# A folder turns up where a move is about to put media (someone else's, or a leftover): the move
# must fail, never put the media inside it.
echo "data+$R1+later" > "$FAKE/db"
echo 'objects.before-restore-*' > "$FAKE/appear-before-mv"
assert_eq 1 "$(rc restore-backup "$b" --confirm "$b")" "a folder where the media from before goes: the restore fails"
assert_eq "data+$R1+later" "$(db)" "...the database swap is undone"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...the media stays where it was"
assert_eq "left-here" "$(ls "$FAKE/media"/objects.before-restore-* 2> /dev/null)" "...nothing is moved into that folder"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs again"
rm -rf "$FAKE/media"/objects.before-restore-*
echo objects > "$FAKE/appear-before-mv"
assert_eq 2 "$(rc restore-backup "$b" --confirm "$b")" "a folder where the restored media goes, so the media from before can't go back either: a person is needed (2)"
stamp="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$STACK/NEEDS_ATTENTION" | head -n 1)"
assert_eq "left-here" "$(ls "$FAKE/media/objects" 2> /dev/null)" "...nothing is moved into it"
assert_ok "...the restored media is still staged" test -d "$FAKE/media/objects.restoring"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects.before-restore-$stamp/0a/item-9/full" 2> /dev/null)" \
  "...and the media from before is aside, under the stamp NEEDS_ATTENTION gives"
rm -f "$STACK/NEEDS_ATTENTION"
if ctl undo-restore "$stamp" --yes; then pass; else fail "...undo-restore puts back the data from before"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...its database"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...and its media"
assert_eq "left-here" "$(ls "$FAKE/media/objects.restored-$stamp" 2> /dev/null)" "...keeping the folder that was in the way aside"
ctl discard-restore-leftovers --yes > /dev/null 2>&1
if ctl restore-backup "$b" --confirm "$b"; then pass; else fail "a restore succeeds"; show_output; fi
stamp="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$OUT" | head -n 1)"
echo 'objects.restored-*' > "$FAKE/appear-before-mv"
assert_eq 1 "$(rc undo-restore "$stamp" --yes)" "a folder where an undo puts the restored media aside: the undo fails"
assert_eq "data+$R1" "$(db)" "...and puts the restored database back in use"
assert_eq "photo one" "$(cat "$FAKE/media/objects/5b/item-1/full" 2> /dev/null)" "...with the restored media"
assert_eq "left-here" "$(ls "$FAKE/media/objects.restored-$stamp" 2> /dev/null)" "...nothing is moved into that folder"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs"
rm -rf "$FAKE/media/objects.restored-$stamp"
if ctl undo-restore "$stamp" --yes; then pass; else fail "...once it's gone, the undo goes through"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...bringing back the data from before"
ctl discard-restore-leftovers --yes > /dev/null 2>&1

section "beaconctl restore-backup and undo-restore: when Beacon won't stop"
echo "data+$R1+later" > "$FAKE/db"
touch "$FAKE/fail-rm-beacon"
assert_eq 2 "$(rc restore-backup "$b" --confirm "$b")" "Beacon won't stop for a restore: a person is needed (2)"
rm -f "$FAKE/fail-rm-beacon"
assert_eq "data+$R1+later" "$(db)" "...nothing is switched"
assert_ok "...RESTORING is gone, as nothing was switched" test ! -e "$STACK/RESTORING"
assert_ok "...NEEDS_ATTENTION says Beacon couldn't be stopped" grep -q "couldn't be stopped" "$STACK/NEEDS_ATTENTION"
assert_eq "" "$(dbs)" "...what was staged is removed"
assert_ok "...its media too" test ! -e "$FAKE/media/objects.restoring"
ctl resolve > /dev/null 2>&1
if ctl restore-backup "$b" --confirm "$b"; then pass; else fail "a restore succeeds"; show_output; fi
stamp="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$OUT" | head -n 1)"
touch "$FAKE/fail-rm-beacon"
assert_eq 2 "$(rc undo-restore "$stamp" --yes)" "Beacon won't stop for an undo: a person is needed (2)"
rm -f "$FAKE/fail-rm-beacon"
assert_eq "data+$R1" "$(db)" "...nothing is switched back"
assert_ok "...RESTORING is gone" test ! -e "$STACK/RESTORING"
assert_ok "...NEEDS_ATTENTION says Beacon couldn't be stopped" grep -q "couldn't be stopped" "$STACK/NEEDS_ATTENTION"
assert_eq "data+$R1+later" "$(cat "$FAKE/dbs/beacon_before_restore_$stamp" 2> /dev/null)" "...and the data from before is still kept"
ctl resolve > /dev/null 2>&1
if ctl undo-restore "$stamp" --yes; then pass; else fail "...once Beacon stops, the undo goes through"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...bringing back the data from before"
ctl discard-restore-leftovers --yes > /dev/null 2>&1
: > "$FAKE/steps"
assert_eq 1 "$(rc undo-restore 20270101000000 --yes)" "undoing a restore that kept nothing fails"
assert_ok "...saying there's nothing to undo" grep -q "nothing to undo" "$OUT"
assert_ok "...without stopping Beacon" no_step "stop beacon"

section "beaconctl undo-restore: after a restore that didn't finish"
# The NAS died between the restore's database swap and its media swap (as above).
S=20270102160000
cp -p "$FAKE/db" "$FAKE/dbs/beacon_before_restore_$S"
echo "data+$R1" > "$FAKE/db"
mv "$FAKE/media/objects" "$FAKE/media/objects.before-restore-$S"
cp -pR "$STACK/backups/full/$b/media/objects" "$FAKE/media/objects.restoring"
printf '%s\n' "2027-01-02T16:00:00Z A restore of the full backup $b started and hasn't finished (stamp $S); Beacon is stopped for it." \
  "  If beaconctl isn't running any more, it was interrupted. Put back the data from before it: beaconctl undo-restore $S --yes" > "$STACK/RESTORING"
ctl compose stop beacon
: > "$FAKE/steps"
assert_eq 3 "$(rc undo-restore 20270102150000 --yes)" "undo-restore with another stamp than the one RESTORING names is refused"
assert_ok "...naming the right one" grep -q "undo-restore $S --yes" "$OUT"
assert_ok "...changing nothing" no_step "run restore restore-unswitch"
touch "$FAKE/fail-rename"
assert_eq 2 "$(rc undo-restore "$S" --yes)" "an undo that fails before changing anything, from half-way: a person is needed (2)"
rm -f "$FAKE/fail-rename"
assert_eq "" "$(running)" "...Beacon stays stopped, as the data is still half-way"
assert_ok "...RESTORING stays" test -e "$STACK/RESTORING"
assert_ok "...NEEDS_ATTENTION says to run it again" grep -q "undo-restore $S --yes" "$STACK/NEEDS_ATTENTION"
assert_ok "...and the restored media is kept" test -d "$FAKE/media/objects.restoring"
ctl resolve > /dev/null 2>&1
if ctl undo-restore "$S" --yes; then pass; else fail "...run again, the undo goes through"; show_output; fi
assert_eq "data+$R1+later" "$(db)" "...bringing back the database from before"
assert_eq "uploaded after the backup" "$(cat "$FAKE/media/objects/0a/item-9/full" 2> /dev/null)" "...and its media"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs"
ctl discard-restore-leftovers --yes > /dev/null 2>&1
# Interrupted after RESTORING was written, before anything was switched: there's nothing to undo,
# and the data in use is the data from before.
S=20270102170000
echo "data+$R1" > "$FAKE/dbs/beacon_restore"
cp -pR "$STACK/backups/full/$b/media/objects" "$FAKE/media/objects.restoring"
printf '%s\n' "2027-01-02T17:00:00Z A restore of the full backup $b started and hasn't finished (stamp $S); Beacon is stopped for it." \
  "  If beaconctl isn't running any more, it was interrupted. Put back the data from before it: beaconctl undo-restore $S --yes" > "$STACK/RESTORING"
ctl compose stop beacon
if ctl undo-restore "$S" --yes; then pass; else fail "undoing a restore interrupted before it switched succeeds"; show_output; fi
assert_ok "...saying it never switched" grep -q "never switched" "$OUT"
assert_eq "data+$R1+later" "$(db)" "...the data in use stays"
assert_ok "...RESTORING is gone" test ! -e "$STACK/RESTORING"
assert_eq "" "$(dbs)" "...and so is what it staged"
assert_eq "sha256:$R1" "$(running)" "...and Beacon runs"

section "beaconctl restore-backup: restored, but not healthy"
echo never-ready > "$FAKE/behaviour-$R1"
assert_eq 2 "$(rc restore-backup "$b" --confirm "$b")" "a version that isn't healthy on the restored data needs a person (2)"
assert_ok "...NEEDS_ATTENTION says how to go back" grep -q "beaconctl undo-restore [0-9]\{14\} --yes" "$STACK/NEEDS_ATTENTION"
rm -f "$FAKE/behaviour-$R1"
stamp="$(sed -n 's/.*undo-restore \([0-9]\{14\}\) --yes.*/\1/p' "$STACK/NEEDS_ATTENTION" | head -n 1)"
if ctl undo-restore "$stamp" --yes; then pass; else fail "...and undo-restore goes back"; show_output; fi
ctl resolve > /dev/null 2>&1
ctl discard-restore-leftovers --yes > /dev/null 2>&1

section "scripts/restore-nas.sh"
# The "NAS" is this stack: the fake ssh runs the remote commands here.
: > "$TMP/nas-key"
printf '%s\n' NAS_HOST=127.0.0.1 NAS_USER=tester "NAS_KEY=$TMP/nas-key" "NAS_DOCKER=$FAKEBIN/docker" \
  "NAS_STACK_DIR=$STACK" > "$TMP/nas-restore.env"
restore_nas() {
  PATH="$FAKEBIN:$PATH" BEACON_NAS_ENV="$TMP/nas-restore.env" HEALTH_TIMEOUT=0 \
    "$ROOT/scripts/restore-nas.sh" "$@" > "$OUT" 2>&1
}
echo "data+$R1+later" > "$FAKE/db"
: > "$FAKE/steps"
assert_eq 64 "$(restore_nas < /dev/null; echo $?)" "without a backup's name it refuses"
assert_ok "...saying there's no default" grep -q "There's no default" "$OUT"
assert_eq 64 "$(restore_nas ../x < /dev/null; echo $?)" "a name that isn't a backup's is refused"
assert_eq 0 "$(restore_nas --list < /dev/null; echo $?)" "--list lists the NAS's backups"
assert_ok "...by name" grep -q "^  $b  taken" "$OUT"
assert_eq 1 "$(restore_nas 20200101T000000Z < /dev/null; echo $?)" "a backup that isn't there is refused"
assert_eq 1 "$(echo "nope" | restore_nas "$b"; echo $?)" "a typed name that doesn't match is refused"
assert_eq 1 "$(restore_nas "$b" < /dev/null; echo $?)" "...as is nothing typed"
assert_eq "data+$R1+later" "$(db)" "...changing nothing"
assert_ok "...never stopping Beacon" no_step "stop beacon"
if echo "$b" | restore_nas "$b"; then pass; else fail "with the typed name, it restores the backup on the NAS"; show_output; fi
assert_eq "data+$R1" "$(db)" "...whose database is in use"
assert_ok "...Beacon answering afterwards, as it checks from the Mac" grep -q "Restored $b, and Beacon answers" "$OUT"
assert_ok "...after the restore's own steps" in_order "run restore restore-prepare" "stop beacon" "run restore restore-switch" "start beacon" "health" "health"
ctl discard-restore-leftovers --yes > /dev/null 2>&1

section "full backups, deploys and other backups take turns (the fake flock really locks)"
# bg_run [environment...]: a backup run in the background, its output in $TMP/bg-run.out.
bg_run() {
  (env BEACON_BACKUP_DIR="$STACK/backups" BEACON_MEDIA_DIR="$FAKE/media" PATH="$PGFAKE:$FAKEBIN:$PATH" "$@" \
    bash "$STACK/backup/beacon-backup" run > "$TMP/bg-run.out" 2>&1) &
  BG=$!
}
new_stack
image 0.0.1-1111111 "$R1"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "a deploy succeeds"; show_output; fi
media_file 5b/item-1/full "photo one"
touch "$FAKE/pg_dump-hold"
bg_run
for _ in $(seq 1 100); do [ -e "$FAKE/pg_dump-waiting" ] && break; sleep 0.1; done
assert_ok "a backup is dumping, in the background" test -e "$FAKE/pg_dump-waiting"
assert_eq 75 "$(rc deploy beacon-staging:0.0.1-1111111)" "a deploy meanwhile gives up waiting for the backup lock (75)"
assert_ok "...saying why" grep -q "Gave up waiting for the backup lock" "$OUT"
assert_eq "sha256:$R1" "$(running)" "...with Beacon still running"
assert_eq 1 "$(BEACON_BACKUP_LOCK_WAIT=0 tool run; echo $?)" "another backup meanwhile doesn't start"
assert_ok "...saying why" grep -q "held the backup lock" "$OUT"
rm -f "$FAKE/pg_dump-hold"
if wait "$BG"; then pass; else fail "the backup in the background finishes"; sed 's/^/      | /' "$TMP/bg-run.out"; fi
assert_eq 1 "$(fulls | wc -l | tr -d ' ')" "...as a backup"
if ctl deploy beacon-staging:0.0.1-1111111; then pass; else fail "then the deploy goes through"; show_output; fi
# A deploy (here: this shell) holds the backup lock: a backup waits for it.
exec 8< "$STACK/backups/full/.lock"
"$FAKEBIN/flock" -n 8
assert_eq 1 "$(BEACON_BACKUP_LOCK_WAIT=1 tool run; echo $?)" "a backup waits while a deploy holds the backup lock, then gives up"
assert_ok "...saying why" grep -q "held the backup lock for 1s" "$OUT"
sleep 1
bg_run BEACON_BACKUP_LOCK_WAIT=30
sleep 1
"$FAKEBIN/flock" -u 8
exec 8<&-
if wait "$BG"; then pass; else fail "once the lock is free, a waiting backup goes ahead"; sed 's/^/      | /' "$TMP/bg-run.out"; fi
assert_ok "...having said it waited" grep -q "waiting up to 30s" "$TMP/bg-run.out"


# ---------------------------------------------------------------- summary
echo
if [ "$FAIL" = 0 ]; then
  echo "nas_test: all $PASS checks passed"
else
  echo "nas_test: $FAIL of $((PASS + FAIL)) checks failed"
  exit 1
fi
