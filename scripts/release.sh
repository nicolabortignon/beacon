#!/usr/bin/env bash
#
# Cut a Beacon release.
#
#   scripts/release.sh X.Y.Z [--dry-run]
#
# First run scripts/security/audit-deps.sh (dependency advisories, security baseline F7; it
# starts a container, so the owner or Martin runs it) and act on what it finds.
#
# Run it on develop. It checks that develop is clean, has everything from origin, contains
# origin/main, that local main has nothing unpushed, that neither branch is checked out in
# another worktree, and that X.Y.Z is newer than VERSION and its tag is free. Then it:
#   1. writes VERSION and syncs it into Cargo.toml, every package.json and apps/mobile/app.json
#      (see scripts/lib/version.sh), and moves the CHANGELOG.md "Unreleased" entries under
#      "## [X.Y.Z] - <today>";
#   2. refreshes Cargo.lock (cargo update -w) and package-lock.json (npm install
#      --package-lock-only);
#   3. commits "chore(release): vX.Y.Z" on develop (the one direct commit to develop that the
#      Git rules allow);
#   4. merges develop into main (--no-ff, "Release vX.Y.Z") and adds the annotated tag vX.Y.Z;
#   5. fast-forwards develop to main, so the tag is part of develop too;
#   6. pushes develop, main and the tag in one atomic push: all of them or none. The NAS
#      updater then deploys main.
# Nothing reaches origin before step 6, so a release that stops early leaves origin as it was.
#
# --dry-run runs the checks and shows the version changes as a diff, changing nothing.
# RELEASE_SKIP_LOCKFILES=1 skips step 2. Only for trying the script out: a release without
# refreshed lockfiles fails the image build (cargo build --locked).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# shellcheck source=lib/version.sh
. "$ROOT/scripts/lib/version.sh"
# Node and cargo from the pinned toolchains, when they live in the home folder.
# shellcheck disable=SC1091
if [ -f "$ROOT/scripts/dev/env.sh" ]; then . "$ROOT/scripts/dev/env.sh"; fi

usage() { sed -n '3,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p;}' "$0"; }
say() { printf '==> %s\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

NEW=""
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) printf '✗ Unknown option: %s\n' "$arg" >&2; usage >&2; exit 64 ;;
    *) [ -z "$NEW" ] || { usage >&2; exit 64; }; NEW="$arg" ;;
  esac
done
[ -n "$NEW" ] || { usage >&2; exit 64; }
version_is_valid "$NEW" || die "'$NEW' isn't a version: use X.Y.Z, e.g. 0.0.1"
TAG="v$NEW"
DATE="$(date +%Y-%m-%d)"
CURRENT="$(version_read VERSION)"

# ---------------------------------------------------------------- checks

FAILED=0
check() {  # <status> <description>
  if [ "$1" = 0 ]; then printf '  ✓ %s\n' "$2"; else printf '  ✗ %s\n' "$2"; FAILED=1; fi
}
status() { if "$@" > /dev/null 2>&1; then echo 0; else echo 1; fi; }

say "Checking that $TAG can be released"
check "$(status version_gt "$NEW" "$CURRENT")" "$NEW is newer than the current version $CURRENT"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
check "$([ "$BRANCH" = develop ] && echo 0 || echo 1)" "on develop (now on $BRANCH)"
check "$([ -z "$(git status --porcelain)" ] && echo 0 || echo 1)" "the working tree is clean"
check "$(status git fetch --quiet origin)" "fetched origin"
if git rev-parse --verify --quiet origin/develop > /dev/null; then
  check "$([ "$(git rev-list --count develop..origin/develop 2> /dev/null)" = 0 ] && echo 0 || echo 1)" \
    "develop has everything from origin/develop (otherwise pull first)"
else
  check 1 "origin/develop exists"
fi
if git rev-parse --verify --quiet origin/main > /dev/null; then
  check "$(status git merge-base --is-ancestor origin/main develop)" \
    "develop contains origin/main (after a hotfix, merge main into develop first)"
  if git rev-parse --verify --quiet main > /dev/null; then
    check "$([ "$(git rev-list --count origin/main..main 2> /dev/null)" = 0 ] && echo 0 || echo 1)" \
      "local main has no unpushed commits"
  fi
fi
check "$([ -z "$(git tag --list "$TAG")" ] && [ -z "$(git ls-remote --tags origin "refs/tags/$TAG" 2> /dev/null)" ] && echo 0 || echo 1)" \
  "the tag $TAG is free"
# git won't switch to a branch that another worktree has checked out, and moving it under that
# worktree would leave its files out of step.
worktree_conflicts() {
  local here line path=""
  here="$(cd "$(git rev-parse --show-toplevel)" && pwd -P)"
  git worktree list --porcelain | while IFS= read -r line; do
    case "$line" in
      "worktree "*) path="${line#worktree }" ;;
      "branch refs/heads/main" | "branch refs/heads/develop")
        if [ "$(cd "$path" 2> /dev/null && pwd -P)" != "$here" ]; then
          printf '%s is checked out in %s\n' "${line#branch refs/heads/}" "$path"
        fi
        ;;
    esac
  done
}
conflicts="$(worktree_conflicts)"
check "$([ -z "$conflicts" ] && echo 0 || echo 1)" "main and develop aren't checked out in another worktree"
if [ -n "$conflicts" ]; then
  printf '%s\n' "$conflicts" | sed 's/^/      /'
  echo "      (switch that worktree to another branch, or remove it: git worktree remove <path>)"
fi
check "$(status changelog_has_entries CHANGELOG.md)" "CHANGELOG.md has entries under Unreleased"
check "$(status command -v node)" "node is available (it edits the JSON manifests)"

# ---------------------------------------------------------------- dry run

if [ "$DRY_RUN" = 1 ]; then
  say "Changes $TAG would make"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  for file in VERSION Cargo.toml package.json apps/*/package.json packages/*/package.json apps/mobile/app.json CHANGELOG.md; do
    [ -f "$file" ] || continue
    mkdir -p "$work/a/$(dirname "$file")" "$work/b/$(dirname "$file")"
    cp "$file" "$work/a/$file"
    cp "$file" "$work/b/$file"
  done
  if (sync_all "$work/b" "$NEW" "$DATE" > /dev/null); then
    (cd "$work" && diff -ru a b || true) | sed 's/^/    /'
  else
    check 1 "the manifests can be updated"
  fi
  cat <<EOF
==> Then (not in a dry run)
    refresh Cargo.lock and package-lock.json
    git commit -m "chore(release): $TAG"            (on develop)
    git switch main && git merge --ff-only origin/main && git merge --no-ff develop -m "Release $TAG"
    git tag -a $TAG
    git switch develop && git merge --ff-only main
    git push --atomic origin develop main $TAG      (all three, or none)
EOF
  if [ "$FAILED" = 1 ]; then die "Some checks failed: a real run would stop before changing anything."; fi
  exit 0
fi

[ "$FAILED" = 0 ] || die "Fix the problems above, then run the release again."

# ---------------------------------------------------------------- release

STEP=""
FILES=()
synced=""
START_DEVELOP="$(git rev-parse develop)"
START_MAIN="$(git rev-parse --verify --quiet main || true)"
# Puts local develop, main and the tag back where they were before the release.
undo_local() {
  printf 'git switch develop && git reset --keep %s' "$START_DEVELOP"
  if [ -n "$START_MAIN" ]; then printf ' && git branch -f main %s' "$START_MAIN"; else printf ' && git branch -D main'; fi
  if git rev-parse --verify --quiet "refs/tags/$TAG" > /dev/null; then printf ' && git tag -d %s' "$TAG"; fi
}
on_exit() {
  local rc=$?
  [ "$rc" != 0 ] || return 0
  printf '\n✗ The release stopped while: %s\n' "$STEP" >&2
  case "$STEP" in
    "updating the manifests" | "refreshing the lockfiles" | "committing")
      # The tree was clean when the release started, so every change here is ours to undo.
      git checkout --quiet HEAD -- . 2> /dev/null || true
      echo "  The files were put back as they were; nothing was committed. Fix the cause and run it again." >&2 ;;
    "merging into main" | "tagging" | "updating develop")
      git merge --abort 2> /dev/null || true
      git switch --quiet develop 2> /dev/null || true
      echo "  Nothing was pushed: origin is as it was. To undo the local steps, then run the release again:" >&2
      echo "    $(undo_local)" >&2 ;;
    "pushing")
      echo "  Nothing reached origin (the push is all or nothing). If the network failed, retry:" >&2
      echo "    git push --atomic origin develop main $TAG" >&2
      echo "  If origin refused it (say develop moved meanwhile), undo the local release, pull, and run it again:" >&2
      echo "    $(undo_local)" >&2 ;;
  esac
}
trap on_exit EXIT

STEP="updating the manifests"
say "Setting the version to $NEW"
synced="$(sync_all "$ROOT" "$NEW" "$DATE")"
while IFS= read -r file; do FILES+=("$file"); printf '    %s\n' "$file"; done <<< "$synced"

STEP="refreshing the lockfiles"
if [ "${RELEASE_SKIP_LOCKFILES:-0}" != 1 ]; then
  if [ -f Cargo.toml ]; then
    say "Refreshing Cargo.lock"
    cargo update --workspace
  fi
  if [ -f package-lock.json ]; then
    say "Refreshing package-lock.json"
    npm install --package-lock-only --ignore-scripts --no-audit --no-fund
  fi
fi

STEP="committing"
for file in Cargo.lock package-lock.json; do
  if [ -f "$file" ]; then FILES+=("$file"); fi
done
git add -- "${FILES[@]}"
git commit --quiet -m "chore(release): $TAG"
say "Committed chore(release): $TAG on develop"

STEP="merging into main"
if git rev-parse --verify --quiet main > /dev/null; then
  git switch --quiet main
  if git rev-parse --verify --quiet origin/main > /dev/null; then git merge --quiet --ff-only origin/main; fi
elif git rev-parse --verify --quiet origin/main > /dev/null; then
  git switch --quiet --create main --track origin/main
else
  git switch --quiet --create main
fi
git merge --quiet --no-ff develop -m "Release $TAG"

STEP="tagging"
notes="$(mktemp)"
# The blank line keeps "Beacon X.Y.Z" the subject even when a summary follows the heading directly.
{ printf 'Beacon %s\n\n' "$NEW"; changelog_section CHANGELOG.md "$NEW"; } > "$notes"
# Only whitespace is tidied (which also folds doubled blank lines): git's default clean-up takes
# lines starting with # for comments, and would drop the changelog's "### Added" headings.
git tag --annotate "$TAG" --cleanup=whitespace --file "$notes"
rm -f "$notes"
say "Merged develop into main and tagged $TAG"

STEP="updating develop"
git switch --quiet develop
git merge --quiet --ff-only main

STEP="pushing"
say "Pushing develop, main and $TAG"
git push --quiet --atomic origin develop main "$TAG"

STEP=""
say "Released $TAG: develop, main and the tag are on origin"
