#!/usr/bin/env bash
#
# Build Beacon on this Mac and deploy it to the staging NAS.
#
#   scripts/deploy-nas.sh [--dry-run] [--allow-dirty] [--allow-older-stack]
#
# 1. Builds beacon-staging:<version>-<sha7> for linux/amd64 (cross-compiled, no emulation).
# 2. Streams the image to the NAS: docker save | gzip | ssh ... docker load.
# 3. Installs the stack files in /volume1/docker/beacon-staging: compose.yaml, beaconctl, the
#    backup script (backup/beacon-backup), the updater and, when present here, the local-only
#    Switzer fonts, then stack-version, their
#    version (deploy/nas/stack-version), which the updater checks releases against. Creates the
#    database and media volumes when they're missing. The first run also creates .env with a
#    random database password and the first free port from 8100.
#    It stops before building while the NAS has NEEDS_ATTENTION or RESTORING, except for the
#    updater's note that a release needs newer stack files: this run installs them and clears it.
#    It also stops when the NAS has newer stack files than this checkout, unless told otherwise.
# 4. Runs `beaconctl deploy` on the NAS: backup, swap, health check, automatic rollback, and the
#    nightly backup service started if it isn't running. The deploy keeps running on the NAS if
#    this script or the connection is interrupted.
#
# Options:
#   --dry-run            print the plan; build nothing and don't connect to the NAS
#   --allow-dirty        deploy uncommitted changes (tag and commit get a "-dirty" suffix)
#   --allow-older-stack  deploy even though the NAS has newer stack files than this checkout (an
#                        older commit's, say), putting older ones back; afterwards, run this
#                        script again from a current checkout
#
# Settings: ~/.config/beacon/nas.env, written by scripts/nas/bootstrap.sh (NAS_HOST, NAS_USER,
# NAS_KEY, NAS_DOCKER; optional NAS_PORT=22, NAS_STACK_DIR=/volume1/docker/beacon-staging,
# NAS_PLATFORM=linux/amd64).
# BEACON_NAS_ENV points to another settings file.
set -euo pipefail

usage() { sed -n '3,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p;}' "$0"; }
say() { printf '==> %s\n' "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
err() { printf '✗ %s\n' "$*" >&2; }
die() { err "$*"; exit 1; }

DRY_RUN=0
ALLOW_DIRTY=0
ALLOW_OLDER_STACK=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --allow-older-stack) ALLOW_OLDER_STACK=1 ;;
    -h | --help) usage; exit 0 ;;
    *) err "Unknown option: $arg"; usage >&2; exit 64 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# ---------------------------------------------------------------- what to deploy

VERSION="$(tr -d '[:space:]' < VERSION)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] || die "VERSION doesn't hold a version: '$VERSION'"
SHA="$(git rev-parse HEAD)"
SHA7="${SHA:0:7}"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
DIRTY=0
[ -z "$(git status --porcelain)" ] || DIRTY=1
if [ "$DIRTY" = 1 ] && [ "$ALLOW_DIRTY" = 1 ]; then
  GIT_SHA="$SHA-dirty"
  TAG="$VERSION-$SHA7-dirty-$(date -u +%Y%m%d%H%M%S)"
else
  GIT_SHA="$SHA"
  TAG="$VERSION-$SHA7"
fi
IMAGE="beacon-staging:$TAG"
# The stack files' version (see deploy/nas/updater/updater.sh, stack_ok), installed with them.
STACK_VERSION="$(tr -d '[:space:]' < deploy/nas/stack-version 2> /dev/null || true)"
case "$STACK_VERSION" in "" | *[!0-9]* | 0*) die "deploy/nas/stack-version must hold a whole number, not '$STACK_VERSION'" ;; esac

say "Beacon $VERSION from $BRANCH at $SHA7 -> $IMAGE"
if [ "$DIRTY" = 1 ] && [ "$ALLOW_DIRTY" = 0 ]; then
  git status --short | head -n 10 | sed 's/^/    /' >&2
  if [ "$DRY_RUN" = 0 ]; then die "The working tree has uncommitted changes. Commit them, or pass --allow-dirty."; fi
  err "The working tree has uncommitted changes: a real run needs --allow-dirty."
fi

# ---------------------------------------------------------------- NAS settings

NAS_ENV="${BEACON_NAS_ENV:-$HOME/.config/beacon/nas.env}"
if [ ! -f "$NAS_ENV" ]; then
  err "No NAS settings at $NAS_ENV."
  err "Run scripts/nas/bootstrap.sh once, in a terminal, to set up SSH and Docker access to the NAS."
  exit 1
fi
# shellcheck disable=SC1090
. "$NAS_ENV"
for var in NAS_HOST NAS_USER NAS_KEY; do
  [ -n "${!var:-}" ] || die "$var is missing from $NAS_ENV (re-run scripts/nas/bootstrap.sh)"
done
NAS_DOCKER="${NAS_DOCKER:-docker}"
NAS_PORT="${NAS_PORT:-22}"
PLATFORM="${NAS_PLATFORM:-linux/amd64}"
STACK="${NAS_STACK_DIR:-/volume1/docker/beacon-staging}"
[[ "$STACK" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "NAS_STACK_DIR must be an absolute path without spaces: $STACK"
[[ "$NAS_DOCKER" =~ ^(sudo\ -n\ )?[A-Za-z0-9/._-]*docker$ ]] || die "NAS_DOCKER should be 'docker' or 'sudo -n docker', not '$NAS_DOCKER'"
[[ "$NAS_PORT" =~ ^[0-9]+$ ]] || die "NAS_PORT must be a number: $NAS_PORT"

FONTS=()
for f in fonts/Switzer_Complete/Fonts/WEB/fonts/*.woff2; do
  if [ -f "$f" ]; then FONTS+=("$f"); fi
done

BUILD=(docker buildx build --platform "$PLATFORM" --provenance=false --sbom=false --load
  --build-arg "VERSION=$VERSION" --build-arg "GIT_SHA=$GIT_SHA" --build-arg BUILD_SOURCE=mac
  --tag "$IMAGE" --file deploy/Dockerfile .)

if [ "$DRY_RUN" = 1 ]; then
  older_plan="stop if the NAS has stack files newer than version $STACK_VERSION"
  if [ "$ALLOW_OLDER_STACK" = 1 ]; then
    older_plan="go on if the NAS has stack files newer than version $STACK_VERSION (--allow-older-stack)"
  fi
  cat <<EOF
==> Plan (dry run: nothing is built, nothing on the NAS changes)
    NAS      $NAS_USER@$NAS_HOST:$NAS_PORT, stack $STACK, Docker via '$NAS_DOCKER'
    0. Check    stop if $STACK/NEEDS_ATTENTION or RESTORING exists (a failure that needs a person),
                unless NEEDS_ATTENTION only asks for stack version $STACK_VERSION or older;
                $older_plan
    1. Build    ${BUILD[*]}
    2. Upload   docker save $IMAGE | gzip | ssh $NAS_USER@$NAS_HOST '$NAS_DOCKER load'
    3. Stack    create $STACK/{backups,backup,fonts,src,updater,logs}
                install compose.yaml, beaconctl, backup/beacon-backup, updater/{Dockerfile,updater.sh,.dockerignore},
                ${#FONTS[@]} Switzer font file(s) into fonts/ and, last, stack-version ($STACK_VERSION);
                then clear a NEEDS_ATTENTION that only asked for those stack files; create the
                volumes beacon-staging_db (database) and beacon-staging_media (media) if missing
    4. Config   only if $STACK/.env doesn't exist yet: create it with a random hex
                POSTGRES_PASSWORD and the first free port from 8100
    5. Deploy   beaconctl deploy $IMAGE (backup, start, health and readiness check,
                automatic rollback with database restore; starts the nightly backup service)
    6. Updater  rebuild and restart it, if it's running
    7. Open     http://$NAS_HOST:<port from .env>
EOF
  exit 0
fi

# ---------------------------------------------------------------- SSH (one shared connection)

command -v docker > /dev/null 2>&1 || die "docker isn't on PATH (run: source scripts/dev/env.sh)"
docker buildx version > /dev/null 2>&1 || die "docker buildx isn't available (is Docker Desktop running?)"
[ -f "$NAS_KEY" ] || die "SSH key $NAS_KEY not found (re-run scripts/nas/bootstrap.sh)"

CTL_DIR="$(mktemp -d /tmp/beacon-ssh.XXXXXX)"
STAGE=""
# LogLevel=ERROR: the NAS's OpenSSH lacks post-quantum key exchange, and newer ssh clients warn
# about that on every connection.
SSH_OPTS=(-i "$NAS_KEY" -p "$NAS_PORT" -o IdentitiesOnly=yes -o BatchMode=yes -o LogLevel=ERROR -o ConnectTimeout=10
  -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o StrictHostKeyChecking=accept-new
  -o ControlMaster=auto -o "ControlPath=$CTL_DIR/%C" -o ControlPersist=120)
nas() { ssh "${SSH_OPTS[@]}" "$NAS_USER@$NAS_HOST" "$@"; }
cleanup() {
  ssh "${SSH_OPTS[@]}" -O exit "$NAS_USER@$NAS_HOST" > /dev/null 2>&1 || true
  rm -rf "$CTL_DIR"
  if [ -n "$STAGE" ]; then rm -rf "$STAGE"; fi
}
trap cleanup EXIT

say "Checking the NAS ($NAS_USER@$NAS_HOST)"
nas true || die "Can't log in to $NAS_USER@$NAS_HOST over SSH (is SSH enabled? re-run scripts/nas/bootstrap.sh)"
CHECK="$(nas "for t in bash flock gzip tar tail; do command -v \$t > /dev/null 2>&1 || echo missing:\$t; done
  command -v curl > /dev/null 2>&1 || command -v wget > /dev/null 2>&1 || echo missing:curl
  $NAS_DOCKER version --format 'arch:{{.Server.Arch}}' 2> /dev/null || echo docker:unusable
  $NAS_DOCKER compose version --short > /dev/null 2>&1 || echo compose:missing")"
case "$CHECK" in *missing:*) die "Missing on the NAS: $(printf '%s\n' "$CHECK" | sed -n 's/^missing://p' | tr '\n' ' ')" ;; esac
case "$CHECK" in *docker:unusable*) die "Docker doesn't work on the NAS with '$NAS_DOCKER' (re-run scripts/nas/bootstrap.sh)" ;; esac
case "$CHECK" in *compose:missing*) die "Docker Compose isn't available on the NAS ('$NAS_DOCKER compose')" ;; esac
NAS_ARCH="$(printf '%s\n' "$CHECK" | sed -n 's/^arch://p')"
[ "linux/$NAS_ARCH" = "$PLATFORM" ] || die "The NAS runs $NAS_ARCH but the build targets $PLATFORM (set NAS_PLATFORM)"
ok "SSH, Docker ($NAS_ARCH) and the tools beaconctl needs are there"
# stack_note_version <first line of NEEDS_ATTENTION>: the stack version it asks for, if it's the
# updater's note that a commit needs newer stack files ("<time> Needs stack version <n>: ...").
stack_note_version() {
  local rest="${1#* }" n
  case "$rest" in "Needs stack version "*) ;; *) return 0 ;; esac
  n="${rest#Needs stack version }"
  n="${n%%:*}"
  case "$n" in "" | *[!0-9]* | 0*) return 0 ;; esac
  [ "${#n}" -gt 6 ] || printf '%s' "$n"
}
# beaconctl would refuse to deploy anyway: say so before spending minutes on a build. The one
# exception is the updater's note asking for the stack files this run installs: it's cleared then.
for marker in RESTORING NEEDS_ATTENTION; do
  nas "test -e '$STACK/$marker'" || continue
  if [ "$marker" = NEEDS_ATTENTION ]; then
    needed="$(stack_note_version "$(nas "head -n 1 '$STACK/NEEDS_ATTENTION'" 2> /dev/null || true)")"
    if [ -n "$needed" ] && [ "$needed" -gt "$STACK_VERSION" ]; then
      err "The NAS updater stopped because $STACK/NEEDS_ATTENTION asks for stack version $needed, but this checkout has version $STACK_VERSION: deploy from a checkout that has it (git pull)."
      exit 1
    fi
    if [ -n "$needed" ]; then
      ok "NEEDS_ATTENTION only asks for stack version $needed: this deploy installs version $STACK_VERSION, then clears it"
      continue
    fi
  fi
  err "The NAS stack needs a person first, so nothing is deployed. $STACK/$marker says:"
  nas "cat '$STACK/$marker'" 2> /dev/null | sed 's/^/    /' >&2 || true
  if [ "$marker" = RESTORING ]; then
    err "A restore didn't finish: load the dump again on the NAS as it says (docs/ops/nas.md: When Beacon needs a person)."
  else
    err "Fix that, then run beaconctl resolve on the NAS (docs/ops/nas.md: When Beacon needs a person)."
  fi
  exit 1
done
# Installing this checkout's stack files over newer ones would take the NAS back to stack files
# that, say, predate the media volume. None installed counts as version 1, as for the updater.
INSTALLED_STACK="$(nas "if [ -e '$STACK/stack-version' ]; then cat '$STACK/stack-version'; fi")" ||
  die "Couldn't read $STACK/stack-version on the NAS"
INSTALLED_STACK="$(printf '%s' "$INSTALLED_STACK" | tr -d '[:space:]')"
case "$INSTALLED_STACK" in "" | *[!0-9]* | 0* | ???????*) INSTALLED_STACK=1 ;; esac
OLDER_STACK=0
if [ "$INSTALLED_STACK" -gt "$STACK_VERSION" ]; then
  if [ "$ALLOW_OLDER_STACK" = 0 ]; then
    err "The NAS has stack files of version $INSTALLED_STACK, newer than this checkout's ($STACK_VERSION): deploying from here would put older ones back (compose.yaml, beaconctl, the updater)."
    err "Deploy from a current checkout (git pull). To deploy this commit anyway, pass --allow-older-stack, then run this script again from a current checkout."
    exit 1
  fi
  OLDER_STACK=1
  err "The NAS has stack files of version $INSTALLED_STACK, newer than this checkout's ($STACK_VERSION): installing the older ones, as --allow-older-stack asks. Afterwards, run this script again from a current checkout: until then, the updater deploys no release that needs version $INSTALLED_STACK."
fi

# ---------------------------------------------------------------- build and upload

say "Building $IMAGE for $PLATFORM"
start="$(date +%s)"
"${BUILD[@]}"
revision="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$IMAGE")"
arch="$(docker image inspect --format '{{.Architecture}}' "$IMAGE")"
[ "$revision" = "$GIT_SHA" ] || die "$IMAGE has revision '$revision', expected $GIT_SHA"
[ "linux/$arch" = "$PLATFORM" ] || die "$IMAGE is $arch, expected $PLATFORM"
ok "Built in $(($(date +%s) - start))s"

say "Uploading $IMAGE to the NAS"
start="$(date +%s)"
docker save "$IMAGE" | gzip -1 | nas "$NAS_DOCKER load" | sed 's/^/    /'
ok "Uploaded in $(($(date +%s) - start))s"

# ---------------------------------------------------------------- stack files

say "Installing the stack files in $STACK"
nas "mkdir -p '$STACK/backups' '$STACK/backup' '$STACK/fonts' '$STACK/src' '$STACK/updater' '$STACK/logs'" ||
  die "Couldn't create $STACK on the NAS (is $(dirname "$STACK") writable by $NAS_USER?)"
STAGE="$(mktemp -d /tmp/beacon-stack.XXXXXX)"
mkdir -p "$STAGE/updater" "$STAGE/backup" "$STAGE/fonts"
install -m 0644 deploy/nas/compose.yaml "$STAGE/compose.yaml"
install -m 0755 deploy/nas/beaconctl "$STAGE/beaconctl"
install -m 0755 deploy/nas/backup/beacon-backup "$STAGE/backup/beacon-backup"
install -m 0644 deploy/nas/updater/Dockerfile "$STAGE/updater/Dockerfile"
install -m 0644 deploy/nas/updater/.dockerignore "$STAGE/updater/.dockerignore"
install -m 0755 deploy/nas/updater/updater.sh "$STAGE/updater/updater.sh"
install -m 0644 deploy/nas/stack-version "$STAGE/stack-version"
MEMBERS=(compose.yaml beaconctl backup/beacon-backup updater/Dockerfile updater/.dockerignore updater/updater.sh)
for f in ${FONTS[@]+"${FONTS[@]}"}; do
  install -m 0644 "$f" "$STAGE/fonts/$(basename "$f")"
  MEMBERS+=("fonts/$(basename "$f")")
done
# Last: the updater reads it to tell which stack files are installed, so it changes after them.
MEMBERS+=(stack-version)
# Listing files (not directories) leaves the directories' owners and modes alone. The deploy
# lock keeps the files from changing under a deploy the updater may be running.
(cd "$STAGE" && COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf - "${MEMBERS[@]}") |
  nas "flock -w 900 '$STACK/deploy.lock' tar -xzf - -C '$STACK' --no-same-owner"
ok "compose.yaml, beaconctl, the backup script, updater files, stack version $STACK_VERSION and ${#FONTS[@]} Switzer font file(s)"

# The stack files are in place: clear the updater's note that a release needs them, under the
# deploy lock and as the note is now (the updater may have written it during the build, or
# replaced it with another). Any other note stays, and beaconctl refuses the deploy, saying why.
clear_stack_note() {  # runs on the NAS, in the stack directory: <stack version> <docker>
  declare -f stack_note_version
  cat <<'REMOTE'
[ -e NEEDS_ATTENTION ] || exit 0
needed="$(stack_note_version "$(head -n 1 NEEDS_ATTENTION)")"
if [ -z "$needed" ]; then
  echo "NEEDS_ATTENTION says something else, so it stays: see beaconctl status"
elif [ "$needed" -gt "$1" ]; then
  echo "NEEDS_ATTENTION now asks for stack version $needed, newer than these ($1), so it stays: deploy from a checkout that has it (git pull)"
else
  DOCKER="$2" ./beaconctl resolve
fi
REMOTE
}
if ! clear_stack_note |
  nas "cd '$STACK' && flock -w 900 deploy.lock bash -s -- '$STACK_VERSION' '$NAS_DOCKER'" 2>&1 | sed 's/^/    /'; then
  err "Couldn't check NEEDS_ATTENTION on the NAS: if it only asks for these stack files, clear it with beaconctl resolve (beaconctl refuses the deploy until then)"
fi

# compose.yaml declares the database and media volumes external (so `compose down -v` can't
# delete them), and Compose doesn't create external volumes. `docker volume create` gives them no
# Compose labels, so a project-wide `docker compose -p beacon-staging down -v` can't find them
# either. beaconctl creates them too, but the updater and manual compose commands need them as well.
nas_volume() {  # <what> <name>: create the volume on the NAS if it's missing
  if nas "$NAS_DOCKER volume inspect $2 > /dev/null 2>&1"; then
    ok "The $1 volume $2 is there"
  else
    nas "$NAS_DOCKER volume create $2 > /dev/null" || die "Couldn't create the $1 volume $2 on the NAS"
    ok "Created the $1 volume $2"
  fi
}
nas_volume database beacon-staging_db
nas_volume media beacon-staging_media

random_hex() {
  if command -v openssl > /dev/null 2>&1; then openssl rand -hex "$1"
  else od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; fi
}

repo_ssh_url() {
  local url
  url="$(git remote get-url origin 2>/dev/null || true)"
  case "$url" in
    https://github.com/*) url="${url#https://github.com/}"; printf 'git@github.com:%s.git' "${url%.git}" ;;
    git@* | ssh://*) printf '%s' "$url" ;;
  esac
}

# Runs on the NAS: the first free TCP port from 8100, i.e. not listening and not published by
# a container.
free_port_script() {
  cat <<'REMOTE'
used="$( { ss -Htln 2>/dev/null || netstat -tln 2>/dev/null; } | awk '{ print $4 }'; $1 ps --format '{{.Ports}}' 2>/dev/null)"
for port in $(seq 8100 8199); do
  printf '%s\n' "$used" | grep -Eq "[:.]$port(\$|->|[^0-9])" || { echo "$port"; exit 0; }
done
exit 1
REMOTE
}

if nas "test -f '$STACK/.env'"; then
  PORT="$(nas "sed -n 's/^BEACON_HOST_PORT=//p' '$STACK/.env' | tail -n 1")"
  ok "Keeping the existing .env (port $PORT)"
else
  PORT="$(free_port_script | nas "bash -s -- '$NAS_DOCKER'")" || die "No free port between 8100 and 8199 on the NAS"
  # Hex only: the password goes into the database URL, where / # ? @ : and % would break it.
  # The file is made private before the password goes in (UGOS's ACLs ignore umask).
  {
    echo "# Beacon staging stack, created by scripts/deploy-nas.sh on $(date -u +%Y-%m-%d). Keep it private."
    echo "# beaconctl updates BEACON_IMAGE_TAG and BEACON_PREVIOUS_TAG."
    echo "BEACON_STACK_DIR=$STACK"
    echo "BEACON_HOST_PORT=$PORT"
    echo "POSTGRES_PASSWORD=$(random_hex 24)"
    echo "BEACON_IMAGE_TAG="
    echo "BEACON_PREVIOUS_TAG="
    echo "# Repository the auto-updater watches (it also needs updater/deploy_key: see docs/ops/nas.md)."
    echo "REPO_SSH_URL=$(repo_ssh_url)"
  } | nas "umask 077 && set -o noclobber && : > '$STACK/.env' && chmod 600 '$STACK/.env' && cat >> '$STACK/.env'"
  ok "Created .env (port $PORT, random database password)"
fi

# ---------------------------------------------------------------- deploy

say "Deploying $IMAGE on the NAS"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)"
set +e
nas "bash -s -- '$STACK' '$NAS_DOCKER' '$IMAGE' '$RUN_ID'" <<'REMOTE'
stack="$1" docker="$2" image="$3" run="$4"
cd "$stack" || exit 1
# Private logs. UGOS's shared-folder ACLs ignore umask, hence the chmods.
umask 077
mkdir -p logs && chmod 700 logs
log="logs/deploy-$run.log"
: > "$log" && chmod 600 "$log"
# nohup and a log file: the deploy finishes even if the SSH session goes away. (beaconctl would
# do the same by itself; BEACONCTL_FOREGROUND=1 keeps it to this one log.)
( DOCKER="$docker" BEACONCTL_FOREGROUND=1 nohup ./beaconctl deploy "$image" > "$log" 2>&1 < /dev/null; echo "$?" > "$log.rc"; chmod 600 "$log.rc" ) > /dev/null 2>&1 &
pid=$!
if tail --pid="$$" -n 0 /dev/null > /dev/null 2>&1; then
  tail -n +1 -F --pid="$pid" "$log" 2> /dev/null
else
  wait "$pid"; cat "$log"
fi
wait "$pid" 2> /dev/null
rc="$(cat "$log.rc" 2> /dev/null || echo 1)"
ls -1t logs/deploy-*.log 2> /dev/null | tail -n +21 | while read -r old; do rm -f "$old" "$old.rc"; done
exit "$rc"
REMOTE
rc=$?
set -e

if [ "$rc" = 255 ]; then
  err "Lost the SSH connection. The deploy carries on by itself on the NAS; check it with:"
  err "  ssh -i $NAS_KEY -p $NAS_PORT -o LogLevel=ERROR $NAS_USER@$NAS_HOST \"DOCKER='$NAS_DOCKER' $STACK/beaconctl status\""
  exit 1
fi

if [ -n "$(nas "$NAS_DOCKER compose -f '$STACK/compose.yaml' --profile updater ps --status running --quiet updater" 2>/dev/null)" ]; then
  say "Updating the auto-updater"
  if updater_out="$(nas "$NAS_DOCKER compose -f '$STACK/compose.yaml' --profile updater up --detach --build updater" 2>&1)"; then
    [ -z "$updater_out" ] || printf '%s\n' "$updater_out" | tail -n 2 | sed 's/^/    /'
  else
    updater_rc=$?
    printf '%s\n' "$updater_out" | tail -n 10 | sed 's/^/    /' >&2
    err "Rebuilding the auto-updater failed (exit $updater_rc): it may still run the old updater, or not run at all. Try again on the NAS:"
    err "  ssh -i $NAS_KEY -p $NAS_PORT -o LogLevel=ERROR $NAS_USER@$NAS_HOST \"cd $STACK && DOCKER='$NAS_DOCKER' ./beaconctl compose --profile updater up -d --build updater\""
  fi
fi

if [ "$OLDER_STACK" = 1 ]; then
  err "This run put back stack files of version $STACK_VERSION over version $INSTALLED_STACK: run scripts/deploy-nas.sh again from a current checkout when you're done."
fi
if [ "$rc" != 0 ]; then
  err "The deploy of $IMAGE failed (exit $rc): see the output above."
  case "$rc" in
    2 | 3) err "The NAS stack needs a person now: see $STACK/NEEDS_ATTENTION (beaconctl status shows it)." ;;
  esac
  exit "$rc"
fi
health="$(curl -fsS --max-time 5 "http://$NAS_HOST:$PORT/api/health" 2>/dev/null || true)"
if [ -n "$health" ]; then
  ok "Live: $(printf '%s' "$health" | sed -n 's/.*"version":"\([^"]*\)".*/Beacon \1/p'), commit $(printf '%s' "$health" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' | cut -c1-12)"
fi
say "Open http://$NAS_HOST:$PORT"
