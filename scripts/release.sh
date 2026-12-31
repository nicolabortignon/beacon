#!/usr/bin/env bash
#
# Cut a Beacon release.
#
#   scripts/release.sh X.Y.Z [--dry-run]
#
# Run it on develop. It checks that develop is clean, has everything from origin, contains
# origin/main, and that X.Y.Z is newer than VERSION and its tag is free. Then it:
#   1. writes VERSION and syncs it into Cargo.toml, every package.json and apps/mobile/app.json
#      (see scripts/lib/version.sh), and moves the CHANGELOG.md "Unreleased" entries under
#      "## [X.Y.Z] - <today>";
#   2. refreshes Cargo.lock (cargo update -w) and package-lock.json (npm install
#      --package-lock-only);
#   3. commits "chore(release): vX.Y.Z" on develop and pushes it;
#   4. merges develop into main (--no-ff, "Release vX.Y.Z"), adds the annotated tag vX.Y.Z and
#      pushes main and the tag together; the NAS updater then deploys main;
#   5. fast-forwards develop to main, so the tag is part of develop too, and pushes develop.
#
# --dry-run runs the checks and shows the version changes as a diff, changing nothing.
# RELEASE_SKIP_LOCKFILES=1 skips step 2 (used by scripts/test/release_test.sh).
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
    git commit -m "chore(release): $TAG" && git push origin develop
    git switch main && git merge --ff-only origin/main && git merge --no-ff develop -m "Release $TAG"
    git tag -a $TAG && git push --atomic origin main $TAG
    git switch develop && git merge --ff-only main && git push origin develop
EOF
  if [ "$FAILED" = 1 ]; then die "Some checks failed: a real run would stop before changing anything."; fi
  exit 0
fi

[ "$FAILED" = 0 ] || die "Fix the problems above, then run the release again."

# ---------------------------------------------------------------- release

STEP=""
FILES=()
synced=""
on_exit() {
  local rc=$?
  [ "$rc" != 0 ] || return 0
  printf '\n✗ The release stopped while: %s\n' "$STEP" >&2
  case "$STEP" in
    "updating the manifests" | "refreshing the lockfiles" | "committing")
      # The tree was clean when the release started, so every change here is ours to undo.
      git checkout --quiet HEAD -- . 2> /dev/null || true
      echo "  The files were put back as they were; nothing was committed. Fix the cause and run it again." >&2 ;;
    "pushing develop")
      echo "  The release commit is on your local develop. Push it (git push origin develop), then finish by hand:" >&2
      echo "  git switch main && git merge --no-ff develop -m \"Release $TAG\" && git tag -a $TAG -m \"Beacon $NEW\" && git push --atomic origin main $TAG" >&2 ;;
    "merging into main" | "tagging")
      git merge --abort 2> /dev/null || true
      git switch --quiet develop 2> /dev/null || true
      echo "  develop is pushed with the release commit, but main isn't merged or tagged. Finish by hand:" >&2
      echo "  git switch main && git merge --no-ff develop -m \"Release $TAG\" && git tag -a $TAG -m \"Beacon $NEW\" && git push --atomic origin main $TAG" >&2 ;;
    "pushing main and the tag")
      echo "  main and $TAG exist locally but aren't on origin. Retry: git push --atomic origin main $TAG" >&2
      echo "  Then: git switch develop && git merge --ff-only main && git push origin develop" >&2 ;;
    "updating develop")
      echo "  $TAG is released. Finish with: git switch develop && git merge --ff-only main && git push origin develop" >&2 ;;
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

STEP="pushing develop"
git push --quiet origin develop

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
{ printf 'Beacon %s\n' "$NEW"; changelog_section CHANGELOG.md "$NEW"; } > "$notes"
git tag --annotate "$TAG" --file "$notes"
rm -f "$notes"
say "Merged develop into main and tagged $TAG"

STEP="pushing main and the tag"
git push --quiet --atomic origin main "$TAG"

STEP="updating develop"
git switch --quiet develop
git merge --quiet --ff-only main
git push --quiet origin develop

STEP=""
say "Released $TAG: main and the tag are on origin, and develop includes them"
