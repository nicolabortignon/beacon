#!/usr/bin/env bash
#
# Beacon NAS updater, running in the `updater` container of the staging stack
# (deploy/nas/compose.yaml). The stack directory is mounted at /stack.
#
# Every INTERVAL seconds (plus up to 15 s of jitter) it asks the repository for the latest
# commit on BRANCH with `git ls-remote`. When the branch has moved since the commit it last
# handled, it checks that commit out in /stack/src, builds beacon-staging:<version>-<sha7> on
# the NAS, and deploys it with /stack/beaconctl (backup, health check, rollback).
#
# - It acts only when the branch moves (state: /stack/updater/last-main). It doesn't compare
#   the branch with the running commit, so a push from the Mac or a manual rollback isn't
#   undone a minute later.
# - A commit whose build or deploy failed goes into /stack/updater/failed and isn't retried
#   until the branch moves again, or until someone deletes that file.
# - While /stack/NEEDS_ATTENTION exists (beaconctl writes it when a failure needs a person), it
#   neither builds nor deploys, until a person runs `beaconctl resolve`. The same goes for
#   /stack/RESTORING (a restore that didn't finish), until a restore finishes. If a deploy exits 2
#   without leaving NEEDS_ATTENTION (beaconctl couldn't write it), the updater writes it, or, if
#   it can't either, holds every deploy until it's restarted.
# - It never installs stack files (compose.yaml, beaconctl, itself): scripts/deploy-nas.sh does,
#   and writes their version to /stack/stack-version (none there counts as version 1). A commit
#   whose deploy/nas/stack-version is newer isn't built or deployed: it leaves NEEDS_ATTENTION
#   saying to run scripts/deploy-nas.sh, which installs the new stack files and clears it.
# - If the commit is already running (pushed from the Mac), or its image already exists, the
#   build is skipped.
# - Builds must not starve the NAS's other services. No build starts while MemAvailable is
#   below MIN_AVAILABLE_MB, by default the build container's cap plus 512 MiB (it waits for the
#   next poll instead). Builds run in a dedicated BuildKit container capped at BUILD_MEMORY, one
#   step at a time, with CARGO_BUILD_JOBS rustc jobs and LTO set to CARGO_LTO. If the cap is
#   hit, the build fails; nothing else is affected. While a build runs, a watchdog stops it
#   if MemAvailable drops below WATCHDOG_MB (the build is tried again CANCEL_COOLDOWN seconds
#   later; the commit isn't marked failed).
# - When the updater is stopped (docker stop sends SIGTERM), a build in progress is stopped too
#   and starts again when the updater does; a deploy in progress finishes first.
#
# Environment (set in compose.yaml): REPO_SSH_URL, BRANCH (main), INTERVAL (60 seconds),
# CARGO_BUILD_JOBS (2), CARGO_LTO (off), BUILD_MEMORY (1536m; empty uses Docker's default
# builder without a cap), MIN_AVAILABLE_MB (empty: BUILD_MEMORY + 512), WATCHDOG_MB (512),
# BUILD_CACHE_LIMIT (10gb, for the dedicated builder only), MIN_FREE_GB (5: no build starts with
# less free disk on the stack's volume), DOCKER (docker). Also CANCEL_COOLDOWN (600 seconds)
# and WATCHDOG_INTERVAL (5 seconds).
set -uo pipefail

STACK="${STACK:-/stack}"
STATE="$STACK/updater"
SRC="$STACK/src"
KEY="$STATE/deploy_key"
LAST_MAIN="$STATE/last-main"
FAILED="$STATE/failed"
ATTENTION="$STACK/NEEDS_ATTENTION"
RESTORING="$STACK/RESTORING"
REPO="${REPO_SSH_URL:-}"
BRANCH="${BRANCH:-main}"
INTERVAL="${INTERVAL:-60}"
JOBS="${CARGO_BUILD_JOBS:-2}"
LTO="${CARGO_LTO-off}"
BUILD_MEMORY="${BUILD_MEMORY-1536m}"
MIN_AVAILABLE_MB="${MIN_AVAILABLE_MB:-}"
HEADROOM_MB=512
WATCHDOG_MB="${WATCHDOG_MB:-512}"
WATCHDOG_INTERVAL="${WATCHDOG_INTERVAL:-5}"
CANCEL_COOLDOWN="${CANCEL_COOLDOWN:-600}"
BUILD_CPU_SHARES="${BUILD_CPU_SHARES:-256}"  # Docker's default is 1024
BUILD_CACHE_LIMIT="${BUILD_CACHE_LIMIT-10gb}"
MIN_FREE_GB="${MIN_FREE_GB:-5}"
IMAGE_REPO="beacon-staging"
BUILDER="beacon-staging-builder"
# buildx keeps its builder list here, so the dedicated builder survives updater restarts.
export BUILDX_CONFIG="${BUILDX_CONFIG:-$STATE/buildx}"
export DOCKER="${DOCKER:-docker}"
read -r -a DOCKER_CMD <<< "$DOCKER"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# Repeated states (up to date, waiting for a key...) are logged once, not on every poll.
LAST_NOTE=""
ANNOUNCED=""
POSTPONED=""
RETRY_AFTER=0  # after the watchdog stopped a build: no new build before this time (epoch seconds)
HOLD=""        # why every deploy is held (see the exit 2 case in cycle); only a restart clears it
note() {
  if [ "$*" != "$LAST_NOTE" ]; then log "$*"; fi
  LAST_NOTE="$*"
}

STOP=0
trap 'STOP=1; log "Stop requested: a build in progress is stopped, a deploy in progress finishes first"' TERM INT

pause() {
  sleep "$((INTERVAL + RANDOM % 15))" &
  wait "$!" 2>/dev/null || kill "$!" 2>/dev/null
}

duration() { printf '%dm%02ds' "$(($1 / 60))" "$(($1 % 60))"; }

stack_owner() { stat -c '%u:%g' "$STACK" 2>/dev/null; }

# Write a state file atomically, owned like the stack directory, so the NAS user can
# delete it (e.g. updater/failed, to retry a commit).
write_state() {
  printf '%s\n' "$2" > "$1.tmp" && mv -f "$1.tmp" "$1"
  chown "$(stack_owner)" "$1" 2>/dev/null || true
}

# The branch's commit is live: remember it, and forget an older failure.
handled() {
  write_state "$LAST_MAIN" "$1"
  rm -f "$FAILED"
}

# write_attention <what happened> [what to do, one line each...]: write NEEDS_ATTENTION as
# beaconctl does, atomically and owned like the stack directory. Fails if it can't.
write_attention() {
  local first="$1" line
  shift
  if {
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$first"
    for line in "$@"; do printf '  %s\n' "$line"; done
  } > "$ATTENTION.tmp" 2> /dev/null && mv -f "$ATTENTION.tmp" "$ATTENTION" 2> /dev/null; then
    chown "$(stack_owner)" "$ATTENTION" 2> /dev/null || true
    return 0
  fi
  rm -f "$ATTENTION.tmp" 2> /dev/null
  return 1
}

# stack_version_of <file>: the stack version it holds, a whole number; 1 if there's no such file
# (stacks and commits from before stack versions). Prints nothing if it holds anything else.
stack_version_of() {
  local v
  if [ ! -e "$1" ]; then echo 1; return 0; fi
  v="$(tr -d '[:space:]' < "$1" 2> /dev/null)"
  case "$v" in "" | *[!0-9]* | 0*) return 0 ;; esac
  [ "${#v}" -le 6 ] && echo "$v"
}

# stack_ok <sha>: the commit checked out in $SRC needs the stack files (compose.yaml, beaconctl,
# the updater) of the version in its deploy/nas/stack-version. The updater never installs stack
# files: scripts/deploy-nas.sh does, and writes their version to $STACK/stack-version. If the
# commit needs newer ones, it isn't deployed (a release that needs the media volume mustn't start
# with an old compose.yaml): NEEDS_ATTENTION says to run scripts/deploy-nas.sh, which clears it
# once they're installed. Its first line starts "Needs stack version <n>:" for that.
stack_ok() {
  local sha="$1" needed installed
  needed="$(stack_version_of "$SRC/deploy/nas/stack-version")"
  if [ -z "$needed" ]; then
    log "${sha:0:7} has an invalid deploy/nas/stack-version (it should hold a whole number)"
    write_state "$FAILED" "$sha"
    return 1
  fi
  installed="$(stack_version_of "$STACK/stack-version")"
  if [ -z "$installed" ]; then
    log "Note: $STACK/stack-version doesn't hold a whole number; counting it as stack version 1"
    installed=1
  fi
  [ "$needed" -gt "$installed" ] || return 0
  if write_attention "Needs stack version $needed: $BRANCH at ${sha:0:7} needs newer stack files than the ones installed (version $installed), so the updater didn't deploy it." \
    "Run scripts/deploy-nas.sh on the Mac: it installs the stack files (compose.yaml, beaconctl, the updater), clears this note and deploys." \
    "Clearing it by hand (beaconctl resolve) doesn't help: the updater stops here again until the stack files are new enough."; then
    note "Not deploying ${sha:0:7}: it needs stack version $needed, and the stack files installed are version $installed. Run scripts/deploy-nas.sh on the Mac to install them (NEEDS_ATTENTION says so too)"
  else
    note "Not deploying ${sha:0:7}: it needs stack version $needed, and the stack files installed are version $installed. Run scripts/deploy-nas.sh on the Mac to install them (Couldn't write $ATTENTION to say so)"
  fi
  return 1
}

ssh_command() {
  local cmd="ssh -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new"
  cmd="$cmd -o UserKnownHostsFile=$STATE/known_hosts"
  if [ -f "$KEY" ]; then cmd="$cmd -i $KEY -o IdentitiesOnly=yes"; fi
  printf '%s' "$cmd"
}

setup_ok() {
  if [ -z "$REPO" ]; then
    note "REPO_SSH_URL isn't set in $STACK/.env: nothing to watch"
    return 1
  fi
  case "$REPO" in
    *@*:* | ssh://*)
      if [ ! -r "$KEY" ]; then
        note "No deploy key at $KEY yet: see docs/ops/nas.md (Auto-updater)"
        return 1
      fi
      ;;
  esac
  if [ ! -x "$STACK/beaconctl" ] || [ ! -f "$STACK/.env" ]; then
    note "The stack isn't set up yet (no beaconctl or .env): run scripts/deploy-nas.sh once"
    return 1
  fi
  if ! "${DOCKER_CMD[@]}" version > /dev/null 2>&1; then
    note "Docker isn't reachable (is /var/run/docker.sock mounted?)"
    return 1
  fi
  return 0
}

running_commit() {
  local port
  port="$(sed -n 's/^BEACON_HOST_PORT=//p' "$STACK/.env" 2>/dev/null | tail -n 1 | tr -d '"')"
  [ -n "$port" ] || return 0
  curl -fsS --max-time 5 "http://127.0.0.1:$port/api/health" 2>/dev/null | jq -r '.commit // empty' 2>/dev/null || true
}

# built_image <sha>: an existing beacon-staging:<version>-<sha7> image of that commit, if any.
built_image() {
  "${DOCKER_CMD[@]}" image ls "$IMAGE_REPO" --filter "label=org.opencontainers.image.revision=$1" \
    --format '{{.Tag}}' 2>/dev/null | grep -E -- "-${1:0:7}\$" | head -n 1 | sed "s|^|$IMAGE_REPO:|"
}

checkout() {  # <sha>
  local sha="$1" fetched
  if [ ! -d "$SRC/.git" ]; then
    mkdir -p "$SRC" && git init --quiet "$SRC" || return 1
  fi
  git -C "$SRC" remote remove origin > /dev/null 2>&1
  git -C "$SRC" remote add origin "$REPO" || return 1
  git -C "$SRC" fetch --quiet --depth 1 --no-tags origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" || return 1
  fetched="$(git -C "$SRC" rev-parse "refs/remotes/origin/$BRANCH")" || return 1
  if [ "$fetched" != "$sha" ]; then
    log "$BRANCH moved again while fetching (now ${fetched:0:7}); taking it on the next poll"
    return 1
  fi
  git -C "$SRC" checkout --quiet --force --detach "$sha" || return 1
  git -C "$SRC" clean --quiet -ffdx || return 1
}

# The Switzer fonts aren't in git; scripts/deploy-nas.sh keeps a copy in /stack/fonts.
copy_fonts() {
  local dest="$SRC/fonts/Switzer_Complete/Fonts/WEB/fonts" count
  count="$(find "$STACK/fonts" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')"
  if [ "${count:-0}" -gt 0 ]; then
    mkdir -p "$dest" && cp -f "$STACK"/fonts/* "$dest/" && log "Added $count Switzer font file(s)"
  else
    log "No Switzer fonts in $STACK/fonts: the web app will use the system font"
  fi
}

# Stack files are installed by scripts/deploy-nas.sh, not by the updater. Say so when the
# repository has newer ones.
warn_stack_drift() {
  local f
  for f in compose.yaml beaconctl; do
    if [ -f "$SRC/deploy/nas/$f" ] && ! cmp -s "$SRC/deploy/nas/$f" "$STACK/$f"; then
      log "Note: deploy/nas/$f on $BRANCH differs from $STACK/$f; run scripts/deploy-nas.sh to update the stack files"
    fi
  done
  if [ -f "$SRC/deploy/nas/updater/updater.sh" ] && ! cmp -s "$SRC/deploy/nas/updater/updater.sh" "$0"; then
    log "Note: the updater on $BRANCH is newer than this one; scripts/deploy-nas.sh rebuilds it"
  fi
}

free_gb() { df -Pk "$STACK" 2>/dev/null | awk 'NR == 2 { printf "%d", $4 / 1024 / 1024 }'; }

# postpone <sha> <reason> <message>: log why a build waits, once per commit and reason.
postpone() {
  if [ "$POSTPONED" != "$1 $2" ]; then log "$3"; fi
  POSTPONED="$1 $2"
}

mem_available_mb() { awk '/^MemAvailable:/ { printf "%d", $2 / 1024 }' "${MEMINFO:-/proc/meminfo}" 2>/dev/null; }

to_bytes() {  # 1536m -> 1610612736
  local number="${1%[kKmMgG]}" unit="${1##*[0-9]}"
  [[ "$number" =~ ^[0-9]+$ ]] || return 1
  case "$unit" in
    "") echo "$number" ;;
    k | K) echo $((number * 1024)) ;;
    m | M) echo $((number * 1024 * 1024)) ;;
    g | G) echo $((number * 1024 * 1024 * 1024)) ;;
    *) return 1 ;;
  esac
}

# min_available_mb: the MemAvailable a build waits for. By default the build container's cap plus
# HEADROOM_MB, so the NAS's other services keep that much while a build runs at its cap.
min_available_mb() {
  local cap
  if [ -n "$MIN_AVAILABLE_MB" ]; then
    echo "$MIN_AVAILABLE_MB"
  elif [ -n "$BUILD_MEMORY" ] && cap="$(to_bytes "$BUILD_MEMORY")"; then
    echo $((cap / 1024 / 1024 + HEADROOM_MB))
  else
    echo $((1536 + HEADROOM_MB))  # an uncapped build: as if capped at the default
  fi
}

# The dedicated BuildKit container: memory capped (no swap), low CPU shares (the NAS's other
# services win when they compete for the CPU), one build step at a time. Its cache lives in a
# Docker volume, kept when the container is recreated for new settings.
ensure_builder() {
  local want have bytes
  bytes="$(to_bytes "$BUILD_MEMORY")" || { log "BUILD_MEMORY must look like 1536m or 2g, not '$BUILD_MEMORY'"; return 1; }
  want="$bytes $BUILD_CPU_SHARES"
  have="$("${DOCKER_CMD[@]}" inspect --format '{{.HostConfig.Memory}} {{.HostConfig.CpuShares}}' "buildx_buildkit_${BUILDER}0" 2>/dev/null || true)"
  if [ "$have" = "$want" ] && "${DOCKER_CMD[@]}" buildx inspect "$BUILDER" > /dev/null 2>&1; then return 0; fi
  if [ -n "$have" ] || "${DOCKER_CMD[@]}" buildx inspect "$BUILDER" > /dev/null 2>&1; then
    "${DOCKER_CMD[@]}" buildx rm --keep-state "$BUILDER" > /dev/null 2>&1 ||
      "${DOCKER_CMD[@]}" rm --force "buildx_buildkit_${BUILDER}0" > /dev/null 2>&1
  fi
  printf '[worker.oci]\n  max-parallelism = 1\n' > "$STATE/buildkitd.toml"
  if ! "${DOCKER_CMD[@]}" buildx create --name "$BUILDER" --driver docker-container \
    --driver-opt "memory=$BUILD_MEMORY" --driver-opt "memory-swap=$BUILD_MEMORY" \
    --driver-opt "cpu-shares=$BUILD_CPU_SHARES" \
    --buildkitd-config "$STATE/buildkitd.toml" --bootstrap > /dev/null 2>&1; then
    log "Couldn't start the build container $BUILDER"
    return 1
  fi
  log "Build container $BUILDER is ready (memory limit $BUILD_MEMORY, CPU shares $BUILD_CPU_SHARES, one step at a time)"
}

# stop_build <client pid>: stop the build container (its cache stays) and the buildx client.
stop_build() {
  if [ -n "$BUILD_MEMORY" ]; then
    "${DOCKER_CMD[@]}" buildx stop "$BUILDER" > /dev/null 2>&1 ||
      "${DOCKER_CMD[@]}" stop "buildx_buildkit_${BUILDER}0" > /dev/null 2>&1
  fi
  kill "$1" 2> /dev/null
}

# build <sha> <version> <image>: 0 built, 1 failed, 75 stopped (by the watchdog or because the
# updater is stopping: try again later).
build() {
  local sha="$1" version="$2" image="$3" logfile="$STATE/build-${1:0:7}.log" start old
  local builder_args=() pid rc avail stopped=""
  if [ -n "$BUILD_MEMORY" ]; then
    ensure_builder || return 1
    builder_args=(--builder "$BUILDER")
  fi
  log "Building $image: $JOBS cargo jobs, LTO ${LTO:-as in Cargo.toml}, memory limit ${BUILD_MEMORY:-none} (log: updater/$(basename "$logfile"))"
  start="$(date +%s)"
  "${DOCKER_CMD[@]}" buildx build ${builder_args[@]+"${builder_args[@]}"} --load \
    --provenance=false --sbom=false --progress=plain \
    --build-arg GIT_SHA="$sha" --build-arg VERSION="$version" --build-arg BUILD_SOURCE=nas \
    --build-arg CARGO_BUILD_JOBS="$JOBS" --build-arg CARGO_PROFILE_RELEASE_LTO="$LTO" \
    --tag "$image" --file "$SRC/deploy/Dockerfile" "$SRC" > "$logfile" 2>&1 &
  pid=$!
  # The watchdog: the cap keeps the build itself in bounds, but the NAS's other services can
  # grow meanwhile. Stop the build before the NAS runs out of memory, or when the updater is
  # asked to stop (a build can take half an hour; docker stop would kill it anyway).
  while kill -0 "$pid" 2> /dev/null; do
    avail="$(mem_available_mb)"
    if [ -z "$stopped" ] && [ "$STOP" != 0 ]; then
      stopped="stop"
      log "Stopping the build of $image: the updater is stopping"
      stop_build "$pid"
    elif [ -z "$stopped" ] && [ -n "$avail" ] && [ "$avail" -lt "$WATCHDOG_MB" ]; then
      stopped="$avail"
      log "Stopping the build of $image: the NAS is down to $avail MiB of memory available (builds stop below $WATCHDOG_MB MiB)"
      stop_build "$pid"
    fi
    sleep "$WATCHDOG_INTERVAL"
  done
  wait "$pid"
  rc=$?
  chown "$(stack_owner)" "$logfile" 2>/dev/null || true
  if [ "$stopped" = stop ]; then
    log "Build stopped after $(duration $(($(date +%s) - start))); it starts again when the updater does (layers already built are kept)"
    return 75
  elif [ -n "$stopped" ]; then
    log "Build stopped after $(duration $(($(date +%s) - start))) to leave the NAS's other services their memory; it starts again in $((CANCEL_COOLDOWN / 60)) min if memory allows (layers already built are kept)"
    return 75
  fi
  if [ "$rc" != 0 ]; then
    log "Build failed after $(duration $(($(date +%s) - start))). Last lines of the log:"
    tail -n 30 "$logfile" | sed 's/^/  | /'
    return 1
  fi
  log "Built $image in $(duration $(($(date +%s) - start)))"
  # Keep the five newest build logs.
  for old in $(ls -1t "$STATE"/build-*.log 2>/dev/null | tail -n +6); do rm -f "$old"; done
}

# Trims the dedicated builder's cache only; other apps' build caches on the NAS stay untouched.
prune_build_cache() {
  [ -n "$BUILD_MEMORY" ] && [ -n "$BUILD_CACHE_LIMIT" ] || return 0
  "${DOCKER_CMD[@]}" buildx prune --builder "$BUILDER" --force --max-used-space "$BUILD_CACHE_LIMIT" > /dev/null 2>&1 ||
    log "Note: couldn't trim the build cache"
}

cycle() {
  local remote sha last failed version tag image rc avail gate free
  setup_ok || return 0
  if [ -n "$HOLD" ]; then
    note "Holding all deploys: $HOLD. Once that's fixed, restart the updater: beaconctl compose --profile updater restart updater"
    return 0
  fi
  if [ -e "$RESTORING" ]; then
    note "Deploys are stopped: a database restore didn't finish ($RESTORING), so the database may be empty. It says: $(head -n 1 "$RESTORING" | cut -d' ' -f2-)"
    return 0
  fi
  if [ -e "$ATTENTION" ]; then
    note "Deploys are stopped until a person deals with $ATTENTION and runs beaconctl resolve. It says: $(head -n 1 "$ATTENTION" | cut -d' ' -f2-)"
    return 0
  fi
  if ! remote="$(GIT_SSH_COMMAND="$(ssh_command)" git ls-remote "$REPO" "refs/heads/$BRANCH" 2>&1)"; then
    # git ends with a generic "...and the repository exists."; the first line has the cause,
    # such as "Permission denied (publickey)".
    note "Can't reach the repository: $(printf '%s\n' "$remote" | grep -v '^[[:space:]]*$' | head -n 1) (is updater/deploy_key.pub added under the repository's Settings → Deploy keys?)"
    return 1
  fi
  # The line for the branch. ssh may print warnings first (2>&1 keeps them for the message above).
  sha="$(printf '%s\n' "$remote" | awk -v ref="refs/heads/$BRANCH" '$2 == ref { print $1; exit }')"
  if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    note "Branch $BRANCH not found in $REPO"
    return 1
  fi
  last="$(cat "$LAST_MAIN" 2>/dev/null || true)"
  failed="$(cat "$FAILED" 2>/dev/null || true)"
  if [ "$sha" = "$last" ]; then
    note "Up to date: $BRANCH is at ${sha:0:7}"
    return 0
  fi
  if [ "$sha" = "$failed" ]; then
    note "$BRANCH is at ${sha:0:7}, which failed: waiting for a new commit (delete updater/failed to retry)"
    return 0
  fi
  if [ "$sha" != "$ANNOUNCED" ]; then
    if [ -n "$last" ]; then
      log "$BRANCH moved to ${sha:0:7} (last handled: ${last:0:7})"
    else
      log "$BRANCH is at ${sha:0:7} (nothing handled yet)"
    fi
    ANNOUNCED="$sha"
  fi

  if [ "$(running_commit)" = "$sha" ]; then
    log "${sha:0:7} is already running (pushed from the Mac): nothing to build"
    handled "$sha"
    return 0
  fi

  image="$(built_image "$sha")"
  if [ -n "$image" ]; then
    log "$image is already built: skipping the build"
    # Its stack version is in the commit, checked out for that alone.
    export GIT_SSH_COMMAND
    GIT_SSH_COMMAND="$(ssh_command)"
    if ! checkout "$sha"; then
      log "Couldn't check out ${sha:0:7} to read the stack version it needs; trying again on the next poll"
      return 1
    fi
    stack_ok "$sha" || return 1
  else
    # Checked before anything else, so a postponed build costs nothing but this check.
    if [ "$(date +%s)" -lt "$RETRY_AFTER" ]; then
      postpone "$sha" cooldown "Waiting $(( (RETRY_AFTER - $(date +%s) + 59) / 60 )) min before building ${sha:0:7} again (the watchdog stopped its last build)"
      return 0
    fi
    avail="$(mem_available_mb)"
    gate="$(min_available_mb)"
    if [ -n "$avail" ] && [ "$avail" -lt "$gate" ]; then
      postpone "$sha" memory "Postponing the build of ${sha:0:7}: the NAS has $avail MiB of memory available and builds wait for $gate MiB"
      return 0
    fi
    free="$(free_gb)"
    if [ -n "$free" ] && [ "$free" -lt "$MIN_FREE_GB" ]; then
      postpone "$sha" disk "Postponing the build of ${sha:0:7}: only $free GB free on the stack's volume, and builds need $MIN_FREE_GB GB (old images: docker image ls beacon-staging; dumps: backups/)"
      return 0
    fi
    if [ -n "$POSTPONED" ]; then log "Starting the postponed build of ${sha:0:7} ($avail MiB of memory and $free GB of disk available)"; fi
    POSTPONED=""
    export GIT_SSH_COMMAND
    GIT_SSH_COMMAND="$(ssh_command)"
    if ! checkout "$sha"; then
      log "Couldn't check out ${sha:0:7}; trying again on the next poll"
      return 1
    fi
    stack_ok "$sha" || return 1
    version="$(tr -d '[:space:]' < "$SRC/VERSION" 2>/dev/null || true)"
    if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
      log "${sha:0:7} has no valid VERSION file"
      write_state "$FAILED" "$sha"
      return 1
    fi
    tag="$version-${sha:0:7}"
    image="$IMAGE_REPO:$tag"
    warn_stack_drift
    copy_fonts
    build "$sha" "$version" "$image"
    rc=$?
    if [ "$rc" = 75 ]; then
      RETRY_AFTER=$(($(date +%s) + CANCEL_COOLDOWN))
      return 0
    fi
    if [ "$rc" != 0 ]; then
      write_state "$FAILED" "$sha"
      prune_build_cache
      return 1
    fi
  fi
  [ "$STOP" = 0 ] || return 0

  if [ "$(running_commit)" = "$sha" ]; then
    log "${sha:0:7} started running while it was building (pushed from the Mac): nothing to deploy"
    handled "$sha"
    return 0
  fi

  # In the foreground: the updater waits for the deploy and logs its output itself.
  BEACONCTL_FOREGROUND=1 "$STACK/beaconctl" deploy "$image"
  rc=$?
  case "$rc" in
    0)
      handled "$sha"
      log "Deployed $image"
      prune_build_cache
      ;;
    2)
      write_state "$FAILED" "$sha"
      log "Deploying $image failed and needs a person (exit 2, details above); ${sha:0:7} won't be retried"
      # beaconctl writes NEEDS_ATTENTION when it exits 2. If it couldn't (a full disk, say), write
      # it here, or else hold every deploy, so the next commit isn't deployed on top of the damage.
      if [ ! -e "$ATTENTION" ]; then
        if write_attention "beaconctl deploy $image exited 2 (it needs a person) and left no NEEDS_ATTENTION." \
          "See the updater's log (beaconctl logs updater) and beaconctl status. Once Beacon is fine: beaconctl resolve"; then
          log "Wrote $ATTENTION, which beaconctl couldn't"
        else
          HOLD="deploying $image needed a person (exit 2) and $ATTENTION couldn't be written"
          log "Couldn't write $ATTENTION either: holding all deploys until the updater is restarted"
        fi
      fi
      return 1
      ;;
    3)
      log "beaconctl didn't deploy $image: $ATTENTION appeared in the meantime. Trying again once it's resolved"
      return 1
      ;;
    75)
      log "Another deploy held the lock for too long; trying again on the next poll"
      return 1
      ;;
    *)
      write_state "$FAILED" "$sha"
      log "Deploying $image failed (exit $rc, details above); ${sha:0:7} won't be retried"
      return 1
      ;;
  esac
}

# What the updater will do, logged once when it starts.
announce() {
  log "Beacon updater: watching ${REPO:-<REPO_SSH_URL not set>} ($BRANCH) every ${INTERVAL}s"
  log "Builds start when the NAS has $(min_available_mb) MiB of memory available and stop if it drops below $WATCHDOG_MB MiB; build container memory limit ${BUILD_MEMORY:-none}, $JOBS cargo jobs"
  case "$("${DOCKER_CMD[@]}" info --format '{{.SwapLimit}}' 2> /dev/null)" in
    true) log "Swap accounting works: the build container can't use swap beyond its memory limit" ;;
    false) log "Note: Docker reports \"No swap limit support\": the build container's memory limit doesn't cover swap, so a build can also push the NAS into swap" ;;
    *) log "Couldn't ask Docker whether swap accounting works" ;;
  esac
}

main() {
  mkdir -p "$STATE"
  announce
  while [ "$STOP" = 0 ]; do
    cycle || true
    [ "$STOP" = 0 ] || break
    pause
  done
  log "Updater stopped"
}

# Run, unless sourced (scripts/test/updater_test.sh sources it to test cycle()).
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
