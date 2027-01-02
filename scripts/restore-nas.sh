#!/usr/bin/env bash
#
# Restore a full backup on the staging NAS, from the Mac. The owner runs this (see
# docs/ops/restore-drill.md); agents never do.
#
#   scripts/restore-nas.sh <backup>   restore that full backup (a name from backups/full on the NAS)
#   scripts/restore-nas.sh --list     list the NAS's full backups
#
# It checks the backup is there and complete, shows what it holds, and asks you to type its name.
# Then it runs `beaconctl restore-backup <backup>` on the NAS, which checks the backup's
# checksums, restores its database into a new database and its media into a staging folder while
# Beacon keeps running, compares every table's row count, and only then stops Beacon, swaps the
# database and the media in, and starts Beacon again. The data from before is kept on the NAS
# until you discard it (beaconctl discard-restore-leftovers --stamp <stamp> --yes) or go back to
# it (beaconctl undo-restore <stamp> --yes). The restore carries on on the NAS if this script or
# the connection is interrupted. Last, it checks /api/health from here.
#
# Without a backup's name it refuses: there's no default backup to restore.
#
# Settings: ~/.config/beacon/nas.env, as for scripts/deploy-nas.sh (NAS_HOST, NAS_USER, NAS_KEY,
# NAS_DOCKER; optional NAS_PORT=22, NAS_STACK_DIR=/volume1/docker/beacon-staging).
# BEACON_NAS_ENV points to another settings file.
set -euo pipefail

usage() { sed -n '3,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p;}' "$0"; }
say() { printf '==> %s\n' "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
err() { printf '✗ %s\n' "$*" >&2; }
die() { err "$*"; exit 1; }

NAME=""
LIST=0
for arg in "$@"; do
  case "$arg" in
    --list) LIST=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) err "Unknown option: $arg"; usage >&2; exit 64 ;;
    *) [ -z "$NAME" ] || { err "One backup at a time"; exit 64; }; NAME="$arg" ;;
  esac
done
if [ -z "$NAME" ] && [ "$LIST" = 0 ]; then
  err "Which backup? There's no default: name the full backup to restore (scripts/restore-nas.sh --list shows them)."
  usage >&2
  exit 64
fi
if [ -n "$NAME" ] && ! [[ "$NAME" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; then
  err "'$NAME' isn't a full backup's name: they look like 20270102T023000Z (scripts/restore-nas.sh --list)"
  exit 64
fi

NAS_ENV="${BEACON_NAS_ENV:-$HOME/.config/beacon/nas.env}"
[ -f "$NAS_ENV" ] || die "No NAS settings at $NAS_ENV (scripts/nas/bootstrap.sh writes them)"
# shellcheck disable=SC1090
. "$NAS_ENV"
for var in NAS_HOST NAS_USER NAS_KEY; do
  [ -n "${!var:-}" ] || die "$var is missing from $NAS_ENV (re-run scripts/nas/bootstrap.sh)"
done
NAS_DOCKER="${NAS_DOCKER:-docker}"
NAS_PORT="${NAS_PORT:-22}"
STACK="${NAS_STACK_DIR:-/volume1/docker/beacon-staging}"
[[ "$STACK" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "NAS_STACK_DIR must be an absolute path without spaces: $STACK"
[[ "$NAS_DOCKER" =~ ^(sudo\ -n\ )?[A-Za-z0-9/._-]*docker$ ]] || die "NAS_DOCKER should be 'docker' or 'sudo -n docker', not '$NAS_DOCKER'"
[[ "$NAS_PORT" =~ ^[0-9]+$ ]] || die "NAS_PORT must be a number: $NAS_PORT"
[ -f "$NAS_KEY" ] || die "SSH key $NAS_KEY not found (re-run scripts/nas/bootstrap.sh)"

SSH_OPTS=(-i "$NAS_KEY" -p "$NAS_PORT" -o IdentitiesOnly=yes -o BatchMode=yes -o LogLevel=ERROR -o ConnectTimeout=10
  -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o StrictHostKeyChecking=accept-new)
nas() { ssh "${SSH_OPTS[@]}" "$NAS_USER@$NAS_HOST" "$@"; }
FULL="$STACK/backups/full"

nas true < /dev/null || die "Can't log in to $NAS_USER@$NAS_HOST over SSH (re-run scripts/nas/bootstrap.sh)"
list_backups() {
  nas "cd '$FULL' 2> /dev/null || exit 0; for n in \$(ls -1 | grep -E '^[0-9]{8}T[0-9]{6}Z\$' | sort -r); do
    [ -f \"\$n/SHA256SUMS\" ] || continue
    printf '  %s  taken %s, migration %s, %s media files\n' \"\$n\" \"\$(sed -n 's/^started_at=//p' \"\$n/info\")\" \
      \"\$(sed -n 's/^migration=//p' \"\$n/info\")\" \"\$(sed -n 's/^media_files=//p' \"\$n/info\")\"
  done" < /dev/null
}
if [ "$LIST" = 1 ]; then
  say "Full backups on the NAS ($FULL), newest first"
  out="$(list_backups)"
  if [ -n "$out" ]; then printf '%s\n' "$out"; else echo "  none yet"; fi
  exit 0
fi

if ! nas "test -f '$FULL/$NAME/SHA256SUMS'" < /dev/null; then
  err "There's no complete full backup $NAME on the NAS. These are there:"
  list_backups >&2 || true
  exit 1
fi
info="$(nas "cat '$FULL/$NAME/info'" < /dev/null)" || die "Couldn't read backup $NAME's info"
field() { printf '%s\n' "$info" | sed -n "s/^$1=//p" | head -n 1; }
mib() { local v; v="$(field "$1")"; case "$v" in "" | *[!0-9]*) echo "?" ;; *) echo $((v / 1048576)) ;; esac; }

say "Backup $NAME on $NAS_HOST"
echo "    taken      $(field started_at)"
echo "    database   $(mib database_bytes) MiB, newest migration $(field migration), $(field rows) rows in $(field tables) tables"
echo "    media      $(field media_files) files, $(mib media_bytes) MiB"
echo
echo "Restoring it replaces Beacon's database and media on the NAS with the backup's. Everything"
echo "written since $(field started_at) is put aside (kept on the NAS until you discard it), and"
echo "Beacon stops for a minute or so while the restored data is switched in."
printf 'To go on, type the backup'\''s name: '
answer=""
IFS= read -r answer || true
if [ "$answer" != "$NAME" ]; then
  err "Not restoring: that isn't the backup's name. Nothing was changed."
  exit 1
fi

say "Restoring $NAME on the NAS (the log is also in $STACK/logs/restore-backup-*.log)"
set +e
# beaconctl runs it in the background under nohup, and shows its log until it ends: if this
# connection drops, the restore still finishes on the NAS.
nas "cd '$STACK' && DOCKER='$NAS_DOCKER' ./beaconctl restore-backup '$NAME' --confirm '$NAME'" < /dev/null
rc=$?
set -e
if [ "$rc" = 255 ]; then
  err "Lost the SSH connection. The restore carries on by itself on the NAS; check it with:"
  err "  ssh -i $NAS_KEY -p $NAS_PORT -o LogLevel=ERROR $NAS_USER@$NAS_HOST \"DOCKER='$NAS_DOCKER' $STACK/beaconctl status\""
  exit 1
fi
if [ "$rc" != 0 ]; then
  err "The restore of $NAME failed (exit $rc): see the output above."
  case "$rc" in
    2 | 3) err "The NAS stack needs a person now: see $STACK/NEEDS_ATTENTION (beaconctl status shows it)." ;;
    *) err "Unless the output says otherwise, nothing was changed and Beacon runs as before." ;;
  esac
  exit "$rc"
fi
port="$(nas "sed -n 's/^BEACON_HOST_PORT=//p' '$STACK/.env' | tail -n 1" < /dev/null || true)"
health="$(curl -fsS --max-time 5 "http://$NAS_HOST:$port/api/health" 2> /dev/null || true)"
if [ -n "$health" ]; then
  ok "Restored $NAME, and Beacon answers: $(printf '%s' "$health" | sed -n 's/.*"version":"\([^"]*\)".*/Beacon \1/p'), commit $(printf '%s' "$health" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' | cut -c1-12)"
else
  err "The restore finished, but http://$NAS_HOST:$port/api/health doesn't answer from here: check beaconctl status on the NAS"
  exit 1
fi
say "Now check it (docs/ops/restore-drill.md), then on the NAS: beaconctl discard-restore-leftovers --stamp <the stamp above> --yes"
