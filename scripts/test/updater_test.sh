#!/usr/bin/env bash
#
# Tests for the NAS auto-updater (deploy/nas/updater/updater.sh). Each test sources the updater
# and runs its cycle() against a local git repository standing in for GitHub, the fake Docker
# and curl in scripts/test/fake/, and a fake beaconctl. Nothing touches a real Docker daemon.
#
#   scripts/test/updater_test.sh
#
# Needs bash (3.2 is fine), git and the usual Unix tools.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FAKEBIN="$ROOT/scripts/test/fake"
UPDATER="$ROOT/deploy/nas/updater/updater.sh"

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
trap 'rm -rf "$TMP"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME="Updater Test" GIT_AUTHOR_EMAIL="updater-test@example.invalid"
export GIT_COMMITTER_NAME="Updater Test" GIT_COMMITTER_EMAIL="updater-test@example.invalid"

# ---------------------------------------------------------------- helpers

N=0
# new_nas: a fresh "GitHub" repository, stack directory and fake Docker.
new_nas() {
  N=$((N + 1))
  ORIGIN="$TMP/origin$N.git"
  WORK="$TMP/work$N"
  export STACK="$TMP/stack$N" FAKE="$TMP/fake$N" MEMINFO="$TMP/meminfo$N"
  mkdir -p "$STACK/updater" "$FAKE"
  git init --quiet --bare -b main "$ORIGIN"
  git init --quiet -b main "$WORK"
  mkdir -p "$WORK/deploy/nas/updater"
  echo 0.1.0 > "$WORK/VERSION"
  echo "FROM scratch" > "$WORK/deploy/Dockerfile"
  git -C "$WORK" add -A
  git -C "$WORK" commit --quiet -m "first"
  git -C "$WORK" remote add origin "$ORIGIN"
  git -C "$WORK" push --quiet origin main
  printf '%s\n' "BEACON_STACK_DIR=$STACK" BEACON_HOST_PORT=8100 > "$STACK/.env"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "$*" >> "$FAKE/beaconctl-calls"' \
    'echo "${BEACONCTL_FOREGROUND:-}" > "$FAKE/beaconctl-foreground"' \
    'exit "$(cat "$FAKE/beaconctl-rc" 2> /dev/null || echo 0)"' > "$STACK/beaconctl"
  chmod 755 "$STACK/beaconctl"
  memory 3000
  export REPO_SSH_URL="$ORIGIN"
}
memory() { printf 'MemTotal: 7864320 kB\nMemAvailable: %d kB\n' $(($1 * 1024)) > "$MEMINFO"; }  # <MiB>
commit() {  # a new commit on main; prints its SHA
  echo "$1" > "$WORK/change.txt"
  git -C "$WORK" add change.txt
  git -C "$WORK" commit --quiet -m "$1"
  git -C "$WORK" push --quiet origin main
  git -C "$WORK" rev-parse HEAD
}
head_sha() { git -C "$WORK" rev-parse HEAD; }
needs_stack() {  # <version>: a new commit on main whose deploy/nas/stack-version holds it; prints its SHA
  echo "$1" > "$WORK/deploy/nas/stack-version"
  git -C "$WORK" add deploy/nas/stack-version
  git -C "$WORK" commit --quiet -m "stack version $1"
  git -C "$WORK" push --quiet origin main
  git -C "$WORK" rev-parse HEAD
}
# built <sha>: an image of that commit is on the NAS already (say, pushed from the Mac).
built() {
  mkdir -p "$FAKE/tags" "$FAKE/ids"
  echo "$1 amd64" > "$FAKE/ids/sha256=$1"
  echo "sha256:$1" > "$FAKE/tags/beacon-staging=0.1.0-${1:0:7}"
}
# cycles <n> [VAR=value...]: source the updater with the given settings and run n polls.
OUT="$TMP/out"
cycles() {
  local n="$1"
  shift
  (
    # Not the caller's directory: git commands without -C mustn't pick up a repository there.
    cd "$TMP" || exit 1
    export PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker" INTERVAL=1 WATCHDOG_INTERVAL=0.1 "$@"
    # shellcheck source=../../deploy/nas/updater/updater.sh
    . "$UPDATER"
    while [ "$n" -gt 0 ]; do cycle; n=$((n - 1)); done
  ) > "$OUT" 2>&1
}
show_output() { sed 's/^/      | /' "$OUT"; }
deploys() { if [ -f "$FAKE/beaconctl-calls" ]; then grep -c '^deploy ' "$FAKE/beaconctl-calls"; else echo 0; fi; }
builds() { if [ -f "$FAKE/calls" ]; then grep -c '^buildx build' "$FAKE/calls"; else echo 0; fi; }
state() { cat "$STACK/updater/$1" 2> /dev/null; }

# ---------------------------------------------------------------- the basics

section "updater: a new commit on main is built and deployed"
new_nas
sha="$(head_sha)"
cycles 1
assert_eq 1 "$(builds)" "it builds the commit"
assert_ok "...as beacon-staging:<version>-<sha7>" grep -qx "deploy beacon-staging:0.1.0-${sha:0:7}" "$FAKE/beaconctl-calls"
assert_eq 1 "$(cat "$FAKE/beaconctl-foreground")" "...in the foreground (the updater waits for it and logs its output)"
assert_eq "$sha" "$(state last-main)" "...and remembers it handled the commit"
cycles 1
assert_eq 1 "$(deploys)" "the next poll does nothing"
assert_ok "...and says it's up to date" grep -q "Up to date" "$OUT"

section "updater: failures wait for a new commit"
sha="$(commit two)"
touch "$FAKE/fail-build"
cycles 2
assert_eq "$sha" "$(state failed)" "a failed build is recorded"
assert_eq 1 "$(deploys)" "...and not deployed"
assert_eq 2 "$(builds)" "...and not retried on the next poll"
rm -f "$FAKE/fail-build"
sha="$(commit three)"
echo 1 > "$FAKE/beaconctl-rc"
cycles 1
assert_eq 2 "$(deploys)" "the next commit is built and deployed"
assert_eq "$sha" "$(state failed)" "a failed deploy is recorded too"
rm -f "$FAKE/beaconctl-rc"
sha="$(commit four)"
cycles 1
assert_eq "$sha" "$(state last-main)" "a later good commit is handled"
assert_eq "" "$(state failed)" "...and clears the old failure"

section "updater: the memory gate"
sha="$(commit five)"
memory 1000
cycles 2 MIN_AVAILABLE_MB=1536
assert_eq 4 "$(builds)" "no build starts while memory is short"
assert_eq 1 "$(grep -c "Postponing the build of ${sha:0:7}" "$OUT")" "...and it says so once"
assert_fails "...without even checking the commit out" test "$(git -C "$STACK/src" rev-parse HEAD 2> /dev/null)" = "$sha"
memory 3000
cycles 1 MIN_AVAILABLE_MB=1536
assert_eq "$sha" "$(state last-main)" "once memory is back, it builds and deploys"

section "updater: reaching the repository over ssh"
new_nas
sha="$(head_sha)"
: > "$STACK/updater/deploy_key"
# An scp-style address goes through ssh (the fake one runs git-upload-pack locally), which can
# print warnings before git's output.
cycles 1 REPO_SSH_URL="tester@github.example:$ORIGIN" \
  FAKE_SSH_WARNING="** WARNING: connection is not using a post-quantum key exchange algorithm."
assert_eq "$sha" "$(state last-main)" "an ssh warning before the commit doesn't hide it"
rm -f "$STACK/updater/deploy_key"
cycles 1 REPO_SSH_URL="tester@github.example:$ORIGIN"
assert_ok "without a deploy key it says what's missing" grep -q "No deploy key" "$OUT"

section "updater: NEEDS_ATTENTION stops it"
new_nas
sha="$(head_sha)"
echo "2026-12-31T00:00:00Z Deploy of beacon-staging:x failed and the database couldn't be restored." > "$STACK/NEEDS_ATTENTION"
cycles 2
assert_eq 0 "$(builds)" "with NEEDS_ATTENTION it doesn't build"
assert_eq 0 "$(deploys)" "...or deploy"
assert_eq 1 "$(grep -c "NEEDS_ATTENTION" "$OUT")" "...and says why, once"
assert_ok "...quoting the file" grep -q "the database couldn't be restored" "$OUT"
assert_eq "" "$(state failed)" "...without marking the commit failed"
rm -f "$STACK/NEEDS_ATTENTION"
cycles 1
assert_eq "$sha" "$(state last-main)" "once a person resolves it, the commit is deployed"
failed_sha="$(commit two)"
echo 2 > "$FAKE/beaconctl-rc"
cycles 1
assert_eq "$failed_sha" "$(state failed)" "a deploy that needs a person (exit 2) marks the commit failed"
assert_ok "...and points at NEEDS_ATTENTION" grep -q "NEEDS_ATTENTION" "$OUT"
rm -f "$STACK/NEEDS_ATTENTION"  # a person resolved it (the updater wrote it: the fake beaconctl doesn't)
sha="$(commit three)"
echo 3 > "$FAKE/beaconctl-rc"
cycles 1
assert_eq "$failed_sha" "$(state failed)" "a deploy refused because of NEEDS_ATTENTION (exit 3) isn't a failure"
rm -f "$FAKE/beaconctl-rc"
cycles 1
assert_eq "$sha" "$(state last-main)" "...and is tried again on the next poll"

section "updater: an exit 2 that left no NEEDS_ATTENTION"
new_nas
echo 2 > "$FAKE/beaconctl-rc"  # say the disk was full when beaconctl tried to write the marker
cycles 2
assert_ok "it writes NEEDS_ATTENTION itself" test -f "$STACK/NEEDS_ATTENTION"
assert_ok "...saying what happened" grep -q "exited 2" "$STACK/NEEDS_ATTENTION"
assert_eq 1 "$(deploys)" "...and deploys nothing more"
rm -f "$STACK/NEEDS_ATTENTION"
commit two > /dev/null
chmod a-w "$STACK"  # and the updater can't write it either
cycles 2
chmod u+w "$STACK"
rm -f "$FAKE/beaconctl-rc"
assert_ok "if it can't write it, it holds every deploy" grep -q "Holding all deploys" "$OUT"
assert_eq 2 "$(deploys)" "...deploying nothing more"

section "updater: RESTORING stops it"
new_nas
echo "2026-12-31T00:00:00Z A restore of backups/x.sql.gz started and hasn't finished." > "$STACK/RESTORING"
cycles 2
assert_eq 0 "$(builds)" "while a restore hasn't finished it doesn't build"
assert_eq 0 "$(deploys)" "...or deploy"
assert_eq 1 "$(grep -c "RESTORING" "$OUT")" "...and says why, once"
rm -f "$STACK/RESTORING"

section "updater: a commit that needs newer stack files"
# Only scripts/deploy-nas.sh installs stack files (compose.yaml, beaconctl, the updater) and
# writes their version to stack-version; none there counts as version 1.
new_nas
sha="$(needs_stack 2)"
cycles 2
assert_eq 0 "$(builds)" "a commit that needs a newer stack than the one installed isn't built"
assert_eq 0 "$(deploys)" "...or deployed"
assert_ok "...and the log says why" grep -q "needs stack version 2, and the stack files installed are version 1" "$OUT"
assert_ok "...leaving NEEDS_ATTENTION" test -f "$STACK/NEEDS_ATTENTION"
assert_ok "...that names the stack version needed" grep -q "^[^ ]* Needs stack version 2: main at ${sha:0:7} " "$STACK/NEEDS_ATTENTION"
assert_ok "...and tells the owner to run scripts/deploy-nas.sh" grep -q "Run scripts/deploy-nas.sh" "$STACK/NEEDS_ATTENTION"
assert_eq "" "$(state failed)" "...without marking the commit failed"
assert_eq "" "$(state last-main)" "...or handled"
rm -f "$STACK/NEEDS_ATTENTION"
cycles 1
assert_ok "clearing the note alone doesn't help: it stops again" grep -q "Needs stack version 2" "$STACK/NEEDS_ATTENTION"
assert_eq 0 "$(deploys)" "...deploying nothing"
echo 2 > "$STACK/stack-version"  # what scripts/deploy-nas.sh does, and it clears the note
rm -f "$STACK/NEEDS_ATTENTION"
cycles 1
assert_eq "$sha" "$(state last-main)" "once the stack files are new enough, the commit is deployed"
assert_eq 1 "$(deploys)" "...once"
sha="$(needs_stack 3)"
built "$sha"
cycles 1
assert_ok "a commit whose image is already built isn't deployed either" grep -q "Needs stack version 3" "$STACK/NEEDS_ATTENTION"
assert_eq 1 "$(deploys)" "...(no new deploy)"
rm -f "$STACK/NEEDS_ATTENTION"
echo 3 > "$STACK/stack-version"
builds_before="$(builds)"
cycles 1
assert_eq "$sha" "$(state last-main)" "...until the stack files are new enough"
assert_eq "$builds_before" "$(builds)" "...and then without building it"
echo 4 > "$STACK/stack-version"
sha="$(commit older)"
cycles 1
assert_eq "$sha" "$(state last-main)" "a commit that needs older stack files than the installed ones is deployed"
sha="$(needs_stack two)"
cycles 1
assert_eq "$sha" "$(state failed)" "a commit whose stack-version isn't a number is marked failed"
assert_ok "...saying why" grep -q "invalid deploy/nas/stack-version" "$OUT"
assert_ok "...without NEEDS_ATTENTION" test ! -e "$STACK/NEEDS_ATTENTION"
new_nas
needs_stack 2 > /dev/null
mkdir "$STACK/NEEDS_ATTENTION.tmp"  # NEEDS_ATTENTION can't be written
cycles 2
rmdir "$STACK/NEEDS_ATTENTION.tmp"
assert_eq 0 "$(deploys)" "if NEEDS_ATTENTION can't be written, it still deploys nothing"
assert_ok "...and says so" grep -q "Couldn't write $STACK/NEEDS_ATTENTION" "$OUT"
new_nas
sha="$(needs_stack 2)"
built "$sha"
echo "running sha256:$sha" > "$FAKE/beacon"  # pushed from the Mac
cycles 1
assert_eq "$sha" "$(state last-main)" "a commit that already runs is only recorded, whatever stack it needs"
assert_eq 0 "$(deploys)" "...not deployed again"
assert_ok "...and nothing needs attention" test ! -e "$STACK/NEEDS_ATTENTION"

section "updater: builds wait for the build container's memory cap plus 512 MiB"
new_nas
memory 1800
cycles 1
assert_eq 0 "$(builds)" "with the default 1536m cap, 1800 MiB available isn't enough"
assert_ok "...it says builds wait for 2048 MiB" grep -q "builds wait for 2048 MiB" "$OUT"
memory 2100
cycles 1
assert_eq 1 "$(builds)" "2100 MiB is enough"
commit two > /dev/null
memory 1600
cycles 1 BUILD_MEMORY=1g
assert_eq 2 "$(builds)" "with a 1g cap, 1600 MiB is enough (it waits for 1536 MiB)"
commit three > /dev/null
cycles 1 MIN_AVAILABLE_MB=1700
assert_eq 2 "$(builds)" "an explicit MIN_AVAILABLE_MB wins"

section "updater: the watchdog stops a build when memory runs out"
new_nas
sha="$(head_sha)"
echo $((400 * 1024)) > "$FAKE/build-drains-memory"
cycles 2
assert_ok "below 512 MiB it stops the build container" grep -q '^buildx stop beacon-staging-builder' "$FAKE/calls"
assert_ok "...and says why" grep -q "down to 400 MiB" "$OUT"
assert_eq "" "$(state failed)" "...without marking the commit failed"
assert_eq 0 "$(deploys)" "...and deploys nothing"
assert_eq 1 "$(builds)" "the next poll doesn't build again straight away"
assert_ok "...but says when it will" grep -q "before building ${sha:0:7} again" "$OUT"
echo $((400 * 1024)) > "$FAKE/build-drains-memory"
cycles 2 CANCEL_COOLDOWN=0
assert_eq "$sha" "$(state last-main)" "after the pause, the build runs again and is deployed"
echo $((600 * 1024)) > "$FAKE/build-drains-memory"
commit two > /dev/null
cycles 1
assert_fails "at 600 MiB the build carries on" grep -q "down to 600 MiB" "$OUT"
rm -f "$FAKE/build-drains-memory"

section "updater: the build container"
new_nas
cycles 1
assert_eq "$((1536 * 1024 * 1024)) 256" "$(cat "$FAKE/builder" 2> /dev/null)" "it gets the memory cap and low CPU shares"
echo "$((1536 * 1024 * 1024)) 0" > "$FAKE/builder"  # one made before CPU shares were set
commit two > /dev/null
cycles 1
assert_eq "$((1536 * 1024 * 1024)) 256" "$(cat "$FAKE/builder" 2> /dev/null)" "an older one is recreated with them"
assert_ok "...keeping its cache" grep -q '^buildx rm --keep-state beacon-staging-builder' "$FAKE/calls"

section "updater: disk space"
new_nas
sha="$(head_sha)"
cycles 2 MIN_FREE_GB=999999
assert_eq 0 "$(builds)" "no build starts below the free disk floor"
assert_eq 1 "$(grep -c "GB free" "$OUT")" "...and it says so once"
assert_eq "" "$(state failed)" "...without marking the commit failed"
cycles 1
assert_eq "$sha" "$(state last-main)" "with 5 GB free (the default floor) it builds"
commit two > /dev/null
touch "$FAKE/fail-build"
: > "$FAKE/calls"
cycles 1
rm -f "$FAKE/fail-build"
assert_ok "a failed build trims the build cache too" grep -q '^buildx prune --builder beacon-staging-builder' "$FAKE/calls"

section "updater: its compose service"
updater_service="$(sed -n '/^  updater:/,/^[^ ]/p' "$ROOT/deploy/nas/compose.yaml")"
assert_ok "a stop waits up to 10 minutes for a deploy in progress" grep -q '^    stop_grace_period: 10m$' <<< "$updater_service"

section "updater: stopping it during a build"
new_nas
touch "$FAKE/build-waits"  # the build runs until the builder is stopped
(
  cd "$TMP" || exit 1
  export PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker" INTERVAL=1 WATCHDOG_INTERVAL=0.1
  sh -c 'echo "$PPID"' > "$TMP/updater.pid"  # this subshell, which runs cycle()
  . "$UPDATER"
  cycle
) > "$OUT" 2>&1 &
cycle_job=$!
tries=0
until grep -q '^buildx build' "$FAKE/calls" 2> /dev/null || [ "$tries" -ge 100 ]; do sleep 0.1; tries=$((tries + 1)); done
stop_sent="$(date +%s)"
kill -TERM "$(cat "$TMP/updater.pid")"
wait "$cycle_job"
assert_ok "a stop during a build ends it within seconds" test $(($(date +%s) - stop_sent)) -le 3
assert_ok "...by stopping the build container" grep -q '^buildx stop beacon-staging-builder' "$FAKE/calls"
assert_eq 0 "$(deploys)" "...deploying nothing"
assert_eq "" "$(state failed)" "...and without marking the commit failed"
rm -f "$FAKE/build-waits"

section "updater: what it says when it starts"
new_nas
(
  cd "$TMP" || exit 1
  export PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker"
  . "$UPDATER"
  announce
) > "$OUT" 2>&1
assert_ok "it names the memory it waits for" grep -q "2048 MiB" "$OUT"
assert_ok "it says swap accounting works, when it does" grep -q "Swap accounting works" "$OUT"
echo false > "$FAKE/swap-limit"
(
  cd "$TMP" || exit 1
  export PATH="$FAKEBIN:$PATH" DOCKER="$FAKEBIN/docker"
  . "$UPDATER"
  announce
) > "$OUT" 2>&1
assert_ok "...and warns when Docker has no swap limit support" grep -q "No swap limit support" "$OUT"

# ---------------------------------------------------------------- summary

echo
if [ "$FAIL" = 0 ]; then
  echo "updater_test: all $PASS checks passed"
else
  echo "updater_test: $FAIL of $((PASS + FAIL)) checks failed"
  exit 1
fi
