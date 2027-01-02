#!/usr/bin/env bash
#
# Tests for scripts/lib/version.sh and scripts/release.sh. Everything runs in temporary
# directories; the end-to-end part uses a throwaway git repository with a local bare "origin".
#
#   scripts/test/release_test.sh
#
# Needs bash (3.2 is fine), git and node. Makes no network calls.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck disable=SC1091
if [ -f "$ROOT/scripts/dev/env.sh" ]; then . "$ROOT/scripts/dev/env.sh"; fi
# shellcheck source=../lib/version.sh
. "$ROOT/scripts/lib/version.sh"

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

# json <file> <dotted.path>: a value (strings raw, everything else as JSON).
json() {
  node -e '
    let v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const k of process.argv[2].split(".")) v = v == null ? undefined : v[k];
    console.log(typeof v === "string" ? v : JSON.stringify(v));
  ' -- "$1" "$2"
}
json_type() {
  node -e '
    let v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const k of process.argv[2].split(".")) v = v == null ? undefined : v[k];
    console.log(typeof v);
  ' -- "$1" "$2"
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# ---------------------------------------------------------------- versions

section "version_is_valid"
for v in 0.0.1 1.2.3 10.20.30 0.0.0; do assert_ok "$v is valid" version_is_valid "$v"; done
for v in 1.2 v1.2.3 1.2.3-rc.1 01.2.3 1.02.3 1.2.03 "" 1.2.3.4 a.b.c " 1.2.3"; do
  assert_fails "'$v' is rejected" version_is_valid "$v"
done

section "version_gt"
assert_ok "0.0.1 > 0.0.0" version_gt 0.0.1 0.0.0
assert_ok "0.10.0 > 0.9.9" version_gt 0.10.0 0.9.9
assert_ok "1.0.0 > 0.99.99" version_gt 1.0.0 0.99.99
assert_ok "0.1.10 > 0.1.9" version_gt 0.1.10 0.1.9
assert_fails "0.0.1 is not > 0.0.1" version_gt 0.0.1 0.0.1
assert_fails "0.0.0 is not > 0.0.1" version_gt 0.0.0 0.0.1
assert_fails "2.0.0 is not > 10.0.0" version_gt 2.0.0 10.0.0

section "version_code"
assert_eq 1 "$(version_code 0.0.1)" "code of 0.0.1"
assert_eq 1002 "$(version_code 0.1.2)" "code of 0.1.2"
assert_eq 2003004 "$(version_code 2.3.4)" "code of 2.3.4"
assert_fails "patch 1000 can't be encoded" version_code 1.0.1000
assert_fails "minor 1000 can't be encoded" version_code 1.1000.0

# ---------------------------------------------------------------- manifests

# A changelog shaped like the project's, but fixed: copying the real CHANGELOG.md made these
# tests depend on which releases it already lists. Like the real one, the next release has a
# one-line summary above its sections.
SAMPLE_SUMMARY="Something new, in one line."
sample_changelog() {
  cat <<EOF
# Changelog

All notable changes to Beacon are documented here.
The format follows Keep a Changelog, and the project uses Semantic Versioning.

## [Unreleased]

$SAMPLE_SUMMARY

### Added
- Something new, waiting for the next release.
EOF
}

section "sync_all on representative manifests"
W="$TMP/manifests"
mkdir -p "$W/apps/web" "$W/apps/mobile" "$W/packages/api" "$W/packages/core"
echo 0.0.0 > "$W/VERSION"
cp "$ROOT/package.json" "$W/package.json"
sample_changelog > "$W/CHANGELOG.md"
printf '\n## [0.0.0] - 2026-12-01\n\n### Added\n- An older entry that must stay where it is.\n' >> "$W/CHANGELOG.md"
cat > "$W/Cargo.toml" <<'EOF'
[workspace]
members = ["crates/*"]
resolver = "3"

[workspace.package]
version = "0.0.0"
edition = "2024"
rust-version = "1.101"

[workspace.dependencies]
serde = { version = "1.0.230", features = ["derive"] }
tokio = { version = "1.55.1", features = ["full"] }

[workspace.metadata.example]
version = "7.7.7"
EOF
cat > "$W/apps/web/package.json" <<'EOF'
{
  "name": "@beacon/web",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": { "build": "vite build" },
  "dependencies": {
    "@beacon/api": "0.0.0",
    "react": "~19.3.1"
  }
}
EOF
cat > "$W/packages/api/package.json" <<'EOF'
{
  "name": "@beacon/api",
  "version": "0.0.0",
  "private": true,
  "dependencies": { "openapi-fetch": "~0.17.0" }
}
EOF
cat > "$W/packages/core/package.json" <<'EOF'
{
    "name": "@beacon/core",
    "private": true,
    "devDependencies": {
        "@beacon/api": "*"
    }
}
EOF
cat > "$W/apps/mobile/package.json" <<'EOF'
{
  "name": "@beacon/mobile",
  "version": "0.0.0",
  "dependencies": { "@beacon/core": "^0.0.0", "expo": "~58.1.5" }
}
EOF
cat > "$W/apps/mobile/app.json" <<'EOF'
{
  "expo": {
    "name": "Beacon",
    "slug": "beacon",
    "version": "0.0.0",
    "ios": { "bundleIdentifier": "com.beacon.app" },
    "android": { "package": "com.beacon.app" }
  }
}
EOF
cp -R "$W" "$TMP/original"
unreleased_before="$(changelog_unreleased "$W/CHANGELOG.md")"

listed="$(sync_all "$W" 0.1.2 2026-12-31 | tr '\n' ' ')"
assert_eq "VERSION Cargo.toml package.json apps/mobile/package.json apps/web/package.json packages/api/package.json packages/core/package.json apps/mobile/app.json CHANGELOG.md " \
  "$listed" "sync_all lists every file it updated"
assert_eq 0.1.2 "$(cat "$W/VERSION")" "VERSION"

assert_eq 'version = "0.1.2"' "$(grep -A1 '^\[workspace.package\]' "$W/Cargo.toml" | tail -n 1)" "Cargo [workspace.package] version"
assert_eq 1 "$(diff "$TMP/original/Cargo.toml" "$W/Cargo.toml" | grep -c '^>')" "only one Cargo.toml line changes"
assert_eq 'version = "7.7.7"' "$(grep '7.7.7' "$W/Cargo.toml")" "other version lines in Cargo.toml stay"

assert_eq 0.1.2 "$(json "$W/package.json" version)" "root package.json version"
assert_eq "$(json "$TMP/original/package.json" workspaces)" "$(json "$W/package.json" workspaces)" "root package.json keeps its other fields"
assert_eq 0.1.2 "$(json "$W/apps/web/package.json" version)" "web version"
assert_eq 0.1.2 "$(json "$W/apps/web/package.json" dependencies.@beacon/api)" "exact workspace pin follows the version"
assert_eq "~19.3.1" "$(json "$W/apps/web/package.json" dependencies.react)" "external dependencies stay"
assert_eq 0.1.2 "$(json "$W/packages/core/package.json" version)" "a missing version is added"
assert_eq '["name","version","private","devDependencies"]' \
  "$(node -e 'console.log(JSON.stringify(Object.keys(require(process.argv[1]))))' -- "$W/packages/core/package.json")" \
  "an added version goes right after name"
assert_eq "*" "$(json "$W/packages/core/package.json" devDependencies.@beacon/api)" "'*' workspace ranges stay"
assert_eq '    "name": "@beacon/core",' "$(sed -n 2p "$W/packages/core/package.json")" "indentation is kept"
assert_eq "^0.1.2" "$(json "$W/apps/mobile/package.json" dependencies.@beacon/core)" "caret workspace pins keep their caret"
assert_eq "~58.1.5" "$(json "$W/apps/mobile/package.json" dependencies.expo)" "expo stays"

assert_eq 0.1.2 "$(json "$W/apps/mobile/app.json" expo.version)" "expo.version"
assert_eq 1002 "$(json "$W/apps/mobile/app.json" expo.ios.buildNumber)" "expo.ios.buildNumber"
assert_eq string "$(json_type "$W/apps/mobile/app.json" expo.ios.buildNumber)" "buildNumber is a string"
assert_eq 1002 "$(json "$W/apps/mobile/app.json" expo.android.versionCode)" "expo.android.versionCode"
assert_eq number "$(json_type "$W/apps/mobile/app.json" expo.android.versionCode)" "versionCode is a number"
assert_eq com.beacon.app "$(json "$W/apps/mobile/app.json" expo.ios.bundleIdentifier)" "other Expo settings stay"

section "CHANGELOG.md"
assert_eq "## [Unreleased]|## [0.1.2] - 2026-12-31|## [0.0.0] - 2026-12-01" \
  "$(grep '^## \[' "$W/CHANGELOG.md" | paste -sd'|' -)" "headings: fresh Unreleased, the release, older ones"
assert_eq "" "$(changelog_unreleased "$W/CHANGELOG.md" | tr -d '[:space:]')" "Unreleased is empty again"
assert_eq "$unreleased_before" "$(changelog_section "$W/CHANGELOG.md" 0.1.2)" "the release holds the former Unreleased entries"
assert_eq "|$SAMPLE_SUMMARY||### Added" "$(changelog_section "$W/CHANGELOG.md" 0.1.2 | head -n 4 | paste -sd'|' -)" \
  "the summary moved with the entries, right under the new heading"
assert_eq "$(head -n 5 "$TMP/original/CHANGELOG.md")" "$(head -n 5 "$W/CHANGELOG.md")" "the preamble is untouched"
assert_fails "nothing left to release" changelog_has_entries "$W/CHANGELOG.md"
cp -R "$W" "$TMP/after-release"
assert_fails "sync_all refuses an empty Unreleased section" sync_all "$W" 0.1.3 2026-12-31
assert_ok "...and changes no file" diff -r "$TMP/after-release" "$W"
printf '%s\n' '/^## \[Unreleased\]$/a' '' 'A summary written before any entry.' '.' 'w' 'q' | ed -s "$W/CHANGELOG.md"
assert_fails "a summary alone isn't something to release" changelog_has_entries "$W/CHANGELOG.md"
cp "$TMP/after-release/CHANGELOG.md" "$W/CHANGELOG.md"

section "idempotence and errors"
for f in package.json apps/web/package.json packages/core/package.json apps/mobile/package.json; do
  cp "$W/$f" "$TMP/before.json"
  sync_package_json "$W/$f" 0.1.2 "@beacon/web,@beacon/api,@beacon/core,@beacon/mobile"
  assert_ok "$f is unchanged by a second sync" cmp -s "$TMP/before.json" "$W/$f"
done
cp "$W/apps/mobile/app.json" "$TMP/before.json"
sync_app_json "$W/apps/mobile/app.json" 0.1.2
assert_ok "app.json is unchanged by a second sync" cmp -s "$TMP/before.json" "$W/apps/mobile/app.json"
printf '[workspace]\nmembers = ["crates/*"]\n\n[package]\nversion = "1.0.0"\n' > "$TMP/NoWorkspacePackage.toml"
cp "$TMP/NoWorkspacePackage.toml" "$TMP/expected.toml"
assert_fails "Cargo.toml without [workspace.package] version is an error" sync_cargo_version "$TMP/NoWorkspacePackage.toml" 0.1.2
assert_ok "...and the file is left alone" cmp -s "$TMP/expected.toml" "$TMP/NoWorkspacePackage.toml"
rm -f "$W/Cargo.toml"
printf '%s\n' '/^## \[Unreleased\]$/a' '' '### Fixed' '- Another change.' '.' 'w' 'q' | ed -s "$W/CHANGELOG.md"
assert_ok "sync_all works without a Cargo.toml" sync_all "$W" 0.1.3 2026-12-31

# ---------------------------------------------------------------- release.sh end to end

section "release.sh end to end (sandbox repository)"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME="Release Test" GIT_AUTHOR_EMAIL="release-test@example.invalid"
export GIT_COMMITTER_NAME="Release Test" GIT_COMMITTER_EMAIL="release-test@example.invalid"
export npm_config_offline=true npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
ORIGIN="$TMP/origin.git"
REPO="$TMP/repo"
git init --quiet --bare -b main "$ORIGIN"
git init --quiet -b main "$REPO"
mkdir -p "$REPO/scripts/lib" "$REPO/apps/web" "$REPO/apps/mobile" "$REPO/packages/api"
cp "$ROOT/scripts/release.sh" "$REPO/scripts/release.sh"
cp "$ROOT/scripts/lib/version.sh" "$REPO/scripts/lib/version.sh"
sample_changelog > "$REPO/CHANGELOG.md"
echo 0.0.0 > "$REPO/VERSION"
cat > "$REPO/package.json" <<'EOF'
{
  "name": "beacon",
  "version": "0.0.0",
  "private": true,
  "workspaces": ["packages/*", "apps/*"]
}
EOF
printf '{\n  "name": "@beacon/web",\n  "version": "0.0.0",\n  "private": true,\n  "dependencies": { "@beacon/api": "0.0.0" }\n}\n' > "$REPO/apps/web/package.json"
printf '{\n  "name": "@beacon/api",\n  "version": "0.0.0",\n  "private": true\n}\n' > "$REPO/packages/api/package.json"
printf '{\n  "name": "@beacon/mobile",\n  "version": "0.0.0",\n  "private": true,\n  "dependencies": { "@beacon/api": "^0.0.0" }\n}\n' > "$REPO/apps/mobile/package.json"
printf '{\n  "expo": { "name": "Beacon", "version": "0.0.0" }\n}\n' > "$REPO/apps/mobile/app.json"
printf 'node_modules/\n' > "$REPO/.gitignore"
(cd "$REPO" && npm install --package-lock-only --ignore-scripts > /dev/null 2>&1) || fail "npm couldn't create the sandbox lockfile"
git -C "$REPO" add -A
git -C "$REPO" commit --quiet -m "chore: sandbox"
git -C "$REPO" remote add origin "$ORIGIN"
git -C "$REPO" push --quiet -u origin main
git -C "$REPO" switch --quiet -c develop
git -C "$REPO" push --quiet -u origin develop

run_release() { (cd "$REPO" && scripts/release.sh "$@" > "$TMP/release.out" 2>&1); }
state() { printf '%s %s %s' "$(git -C "$REPO" rev-parse HEAD)" "$(git -C "$REPO" tag | tr '\n' ,)" "$(git -C "$REPO" status --porcelain | tr '\n' ,)"; }
# tag_notes <tag>: the release notes under the tag's subject line, one line per "|".
tag_notes() { printf '%s\n' "$(git -C "$REPO" tag -l --format='%(contents:body)' "$1")" | paste -sd'|' -; }

before="$(state)"
git -C "$REPO" switch --quiet main
assert_fails "refuses to run outside develop" run_release 0.0.1
git -C "$REPO" switch --quiet develop
echo "local edit" >> "$REPO/VERSION"
assert_fails "refuses a dirty tree" run_release 0.0.1
git -C "$REPO" checkout --quiet -- VERSION
assert_fails "refuses a version that isn't newer" run_release 0.0.0
assert_fails "refuses something that isn't X.Y.Z" run_release 1.2
assert_eq "$before" "$(state)" "refusals change nothing"

assert_ok "dry run succeeds" run_release 0.0.1 --dry-run
assert_ok "dry run shows the VERSION change" grep -q '^    +0.0.1$' "$TMP/release.out"
assert_ok "dry run shows the pinned dependency change" grep -q '"@beacon/api": "0.0.1"' "$TMP/release.out"
assert_eq "$before" "$(state)" "a dry run changes nothing"

if run_release 0.0.1; then pass; else fail "release 0.0.1 succeeds"; sed 's/^/      | /' "$TMP/release.out"; fi
git -C "$REPO" fetch --quiet origin
assert_eq develop "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" "back on develop afterwards"
assert_eq 0.0.1 "$(git -C "$REPO" show origin/main:VERSION)" "main on origin has VERSION 0.0.1"
assert_eq "Release v0.0.1" "$(git -C "$REPO" log -1 --format=%s origin/main)" "main's merge commit message"
assert_eq 2 "$(git -C "$REPO" log -1 --format=%p origin/main | wc -w | tr -d ' ')" "main gets a real merge commit (--no-ff)"
assert_eq "chore(release): v0.0.1" "$(git -C "$REPO" log -1 --format=%s origin/main^2)" "the release commit comes from develop"
assert_eq tag "$(git -C "$REPO" cat-file -t v0.0.1)" "v0.0.1 is an annotated tag"
assert_eq "$(git -C "$REPO" rev-parse origin/main)" "$(git -C "$REPO" rev-parse 'v0.0.1^{commit}')" "the tag points at main"
assert_ok "the tag is on origin" test -n "$(git -C "$REPO" ls-remote --tags origin refs/tags/v0.0.1)"
assert_eq "Beacon 0.0.1" "$(git -C "$REPO" tag -l --format='%(contents:subject)' v0.0.1)" "the tag message names the release"
assert_ok "the tag message carries the changelog" sh -c "git -C '$REPO' tag -l --format='%(contents)' v0.0.1 | grep -q '^- '"
assert_eq "$SAMPLE_SUMMARY||### Added|- Something new, waiting for the next release." \
  "$(tag_notes v0.0.1)" "the tag's release notes: the summary, then the sections with their headings"
assert_eq "$(git -C "$REPO" rev-parse origin/main)" "$(git -C "$REPO" rev-parse origin/develop)" "develop is fast-forwarded to main"
assert_ok "the changelog has the dated section" grep -q "^## \[0.0.1\] - $(date +%Y-%m-%d)$" "$REPO/CHANGELOG.md"
assert_eq 0.0.1 "$(git -C "$REPO" show origin/main:package-lock.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).packages["apps/web"].version))')" \
  "package-lock.json has the new workspace versions"
assert_eq 0.0.1 "$(git -C "$REPO" show origin/main:apps/web/package.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).dependencies["@beacon/api"]))')" \
  "the web app's pin on @beacon/api moved to 0.0.1"
assert_eq 1 "$(git -C "$REPO" show origin/main:apps/mobile/app.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).expo.android.versionCode))')" \
  "app.json gets versionCode 1 (0.0.1)"
assert_eq "" "$(git -C "$REPO" status --porcelain)" "the tree is clean after the release"

assert_fails "refuses a release with an empty Unreleased section" run_release 0.0.2
printf '%s\n' '/^## \[Unreleased\]$/a' '' '### Fixed' '- A fix for the second release.' '.' 'w' 'q' | ed -s "$REPO/CHANGELOG.md"
git -C "$REPO" commit --quiet -am "docs: changelog entry"
git -C "$REPO" push --quiet origin develop
if run_release 0.0.2; then pass; else fail "a second release succeeds (main is still part of develop)"; sed 's/^/      | /' "$TMP/release.out"; fi
assert_eq 0.0.2 "$(git -C "$REPO" show origin/main:VERSION)" "main on origin has VERSION 0.0.2"
assert_eq "### Fixed|- A fix for the second release." "$(tag_notes v0.0.2)" \
  "a release without a summary starts its notes with its first section"

git clone --quiet -b develop "$ORIGIN" "$TMP/other"
SUMMARY_UNDER_HEADING="A summary with no blank line above it."
# This release's summary is written straight under the heading, with no blank line between.
printf '%s\n' '/^## \[Unreleased\]$/a' "$SUMMARY_UNDER_HEADING" '' '### Added' '- Pushed from another clone.' '.' 'w' 'q' | ed -s "$TMP/other/CHANGELOG.md"
git -C "$TMP/other" commit --quiet -am "docs: from elsewhere"
git -C "$TMP/other" push --quiet origin develop
printf '%s\n' '/^## \[Unreleased\]$/a' '' '### Added' '- A local change.' '.' 'w' 'q' | ed -s "$REPO/CHANGELOG.md"
git -C "$REPO" commit --quiet -am "docs: local"
assert_fails "refuses when develop is behind origin/develop" run_release 0.0.3
assert_ok "...and says why" grep -q "has everything from origin/develop" "$TMP/release.out"

section "release.sh refusals before anything changes"
git -C "$REPO" fetch --quiet origin
git -C "$REPO" reset --quiet --hard origin/develop
origin_refs() { git -C "$ORIGIN" for-each-ref --format='%(refname) %(objectname)' | sort; }
before="$(state)"
before_origin="$(origin_refs)"

git -C "$TMP/other" tag v0.0.3
git -C "$TMP/other" push --quiet origin v0.0.3
assert_fails "refuses a version whose tag is already on origin" run_release 0.0.3
assert_ok "...and says why" grep -q "✗ the tag v0.0.3 is free" "$TMP/release.out"
git -C "$TMP/other" push --quiet origin :refs/tags/v0.0.3
git -C "$TMP/other" tag -d v0.0.3 > /dev/null
git -C "$REPO" tag -d v0.0.3 > /dev/null 2>&1  # its fetch copied the tag

git -C "$TMP/other" fetch --quiet origin
git -C "$TMP/other" switch --quiet -c main origin/main
echo "hotfix" > "$TMP/other/HOTFIX.txt"
git -C "$TMP/other" add HOTFIX.txt
git -C "$TMP/other" commit --quiet -m "fix: hotfix on main"
git -C "$TMP/other" push --quiet origin main
assert_fails "refuses when develop doesn't contain origin/main (a hotfix)" run_release 0.0.3
assert_ok "...and says why" grep -q "✗ develop contains origin/main" "$TMP/release.out"
git -C "$REPO" merge --quiet --no-edit origin/main
git -C "$REPO" push --quiet origin develop
before="$(state)"
before_origin="$(origin_refs)"

git -C "$REPO" switch --quiet main
git -C "$REPO" merge --quiet --ff-only origin/main
echo "local" > "$REPO/LOCAL.txt"
git -C "$REPO" add LOCAL.txt
git -C "$REPO" commit --quiet -m "chore: local only"
git -C "$REPO" switch --quiet develop
assert_fails "refuses when local main has unpushed commits" run_release 0.0.3
assert_ok "...and says why" grep -q "✗ local main has no unpushed commits" "$TMP/release.out"
git -C "$REPO" branch --quiet -f main origin/main

git -C "$REPO" worktree add --quiet "$TMP/main-worktree" main
assert_fails "refuses when main is checked out in another worktree" run_release 0.0.3
assert_ok "...and says where" grep -q "main is checked out in .*main-worktree" "$TMP/release.out"
git -C "$REPO" worktree remove "$TMP/main-worktree"
assert_eq "$before" "$(state)" "the refusals change nothing locally"
assert_eq "$before_origin" "$(origin_refs)" "...or on origin"

section "release.sh pushes develop, main and the tag together"
printf '%s\n' '#!/bin/sh' 'if [ "$1" = refs/tags/v0.0.3 ]; then echo "rejected by the test" >&2; exit 1; fi' > "$ORIGIN/hooks/update"
chmod +x "$ORIGIN/hooks/update"
assert_fails "a release whose push is rejected fails" run_release 0.0.3
assert_eq "$before_origin" "$(origin_refs)" "...and changes nothing on origin, develop included"
assert_ok "...and says how to retry" grep -qF "git push --atomic origin develop main v0.0.3" "$TMP/release.out"
assert_eq develop "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" "...from develop"
undo="$(grep -A1 "undo the local release" "$TMP/release.out" | tail -n 1)"
cp -R "$REPO" "$TMP/repo-undo"
assert_ok "the undo it prints works" sh -c "cd '$TMP/repo-undo' && $undo"
assert_eq "$(git -C "$REPO" rev-parse origin/develop)" "$(git -C "$TMP/repo-undo" rev-parse develop)" "...putting develop back"
assert_eq "$(git -C "$REPO" rev-parse origin/main)" "$(git -C "$TMP/repo-undo" rev-parse main)" "...and main"
assert_eq "" "$(git -C "$TMP/repo-undo" tag --list v0.0.3)" "...and removing the tag"
assert_eq "" "$(git -C "$TMP/repo-undo" status --porcelain)" "...with a clean tree"
rm -f "$ORIGIN/hooks/update"
assert_ok "the retry it prints works" git -C "$REPO" push --quiet --atomic origin develop main v0.0.3
git -C "$REPO" fetch --quiet origin
assert_eq 0.0.3 "$(git -C "$REPO" show origin/main:VERSION)" "...main on origin has VERSION 0.0.3"
assert_eq "$(git -C "$REPO" rev-parse origin/main)" "$(git -C "$REPO" rev-parse 'v0.0.3^{commit}')" "...the tag points at main"
assert_eq "$(git -C "$REPO" rev-parse origin/main)" "$(git -C "$REPO" rev-parse origin/develop)" "...and develop is main"
assert_eq "Beacon 0.0.3" "$(git -C "$REPO" tag -l --format='%(contents:subject)' v0.0.3)" \
  "a summary straight under the heading stays out of the tag's subject"
assert_eq "$SUMMARY_UNDER_HEADING||### Added|- Pushed from another clone." "$(tag_notes v0.0.3)" \
  "...and opens its notes"

# ---------------------------------------------------------------- before a release

section "the dependency audit (security baseline F7)"
AUDIT="$ROOT/scripts/security/audit-deps.sh"
assert_ok "scripts/security/audit-deps.sh exists and is executable" test -x "$AUDIT"
assert_ok "...is valid bash" bash -n "$AUDIT"
assert_ok "...and release.sh says to run it first" grep -q 'scripts/security/audit-deps.sh' "$ROOT/scripts/release.sh"

echo
if [ "$FAIL" = 0 ]; then
  echo "release_test: all $PASS checks passed"
else
  echo "release_test: $FAIL of $((PASS + FAIL)) checks failed"
  exit 1
fi
