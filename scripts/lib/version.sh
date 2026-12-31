# shellcheck shell=bash
#
# Version helpers for scripts/release.sh and scripts/test/release_test.sh.
# Source this file. Works with macOS's bash 3.2; JSON files are edited with node.
#
# VERSION holds the release version (X.Y.Z) and is the single source. A release syncs it into:
#   Cargo.toml            [workspace.package] version
#   package.json          root, apps/* and packages/*: "version", plus exact pins of other
#                         workspace packages (e.g. "@beacon/api": "0.0.0"), which would
#                         otherwise break the lockfile refresh
#   apps/mobile/app.json  expo.version, expo.ios.buildNumber (a string) and
#                         expo.android.versionCode, both major*1000000 + minor*1000 + patch
# and moves the CHANGELOG.md "Unreleased" entries under "## [X.Y.Z] - YYYY-MM-DD".

VERSION_RE='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

# version_is_valid <version>: X.Y.Z, no leading zeros, no prefix or suffix.
version_is_valid() { [[ "$1" =~ $VERSION_RE ]]; }

# version_read <VERSION file>
version_read() { tr -d '[:space:]' < "$1"; }

# version_gt <a> <b>: true when a > b.
version_gt() {
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<< "$1"
  IFS=. read -r b1 b2 b3 <<< "$2"
  if [ "$a1" -ne "$b1" ]; then [ "$a1" -gt "$b1" ]; return; fi
  if [ "$a2" -ne "$b2" ]; then [ "$a2" -gt "$b2" ]; return; fi
  [ "$a3" -gt "$b3" ]
}

# version_code <version>: the mobile build number, major*1000000 + minor*1000 + patch.
version_code() {
  local major minor patch
  IFS=. read -r major minor patch <<< "$1"
  if [ "$minor" -ge 1000 ] || [ "$patch" -ge 1000 ]; then
    echo "Can't make a build number from $1: minor and patch must stay below 1000" >&2
    return 1
  fi
  echo $((major * 1000000 + minor * 1000 + patch))
}

# sync_cargo_version <Cargo.toml> <version>: set the version in [workspace.package].
sync_cargo_version() {
  local file="$1" version="$2" tmp
  tmp="$(mktemp "$file.XXXXXX")"
  if ! awk -v v="$version" '
    /^[[:space:]]*\[/ {
      section = $0
      sub(/#.*/, "", section)
      gsub(/[[:space:]]/, "", section)
    }
    section == "[workspace.package]" && !done && /^[[:space:]]*version[[:space:]]*=/ {
      sub(/"[^"]*"/, "\"" v "\"")
      done = 1
    }
    { print }
    END { exit done ? 0 : 3 }
  ' "$file" > "$tmp"; then
    rm -f "$tmp"
    echo "No version line in the [workspace.package] section of $file" >&2
    return 1
  fi
  cat "$tmp" > "$file"
  rm -f "$tmp"
}

# workspace_names <root>: the "name" of every package.json in apps/* and packages/*.
workspace_names() {
  local root="$1" file
  for file in "$root"/apps/*/package.json "$root"/packages/*/package.json; do
    [ -f "$file" ] || continue
    node -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (p.name) console.log(p.name)' -- "$file"
  done
}

# sync_package_json <package.json> <version> [workspace names, comma separated]
sync_package_json() {
  node -e '
    const fs = require("fs");
    const [file, version, namesCsv = ""] = process.argv.slice(1);
    const names = new Set(namesCsv.split(",").filter(Boolean));
    const text = fs.readFileSync(file, "utf8");
    let pkg = JSON.parse(text);
    if ("version" in pkg) {
      pkg.version = version;
    } else {
      const out = {};
      if (!("name" in pkg)) out.version = version;
      for (const [key, value] of Object.entries(pkg)) {
        out[key] = value;
        if (key === "name") out.version = version;
      }
      pkg = out;
    }
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const deps = pkg[field];
      if (!deps || typeof deps !== "object") continue;
      for (const [dep, spec] of Object.entries(deps)) {
        const pinned = typeof spec === "string" && /^([~^]?)\d+\.\d+\.\d+$/.exec(spec);
        if (names.has(dep) && pinned) deps[dep] = pinned[1] + version;
      }
    }
    const indent = (text.match(/^([ \t]+)"/m) || [, "  "])[1];
    fs.writeFileSync(file, JSON.stringify(pkg, null, indent) + "\n");
  ' -- "$1" "$2" "${3:-}"
}

# sync_app_json <app.json> <version>: Expo version and store build numbers.
sync_app_json() {
  local code
  code="$(version_code "$2")" || return 1
  node -e '
    const fs = require("fs");
    const [file, version, code] = process.argv.slice(1);
    const text = fs.readFileSync(file, "utf8");
    const app = JSON.parse(text);
    const expo = app.expo || (app.expo = {});
    expo.version = version;
    expo.ios = expo.ios || {};
    expo.ios.buildNumber = String(code);
    expo.android = expo.android || {};
    expo.android.versionCode = Number(code);
    const indent = (text.match(/^([ \t]+)"/m) || [, "  "])[1];
    fs.writeFileSync(file, JSON.stringify(app, null, indent) + "\n");
  ' -- "$1" "$2" "$code"
}

# changelog_unreleased <CHANGELOG.md>: the entries under "## [Unreleased]".
changelog_unreleased() {
  awk '
    /^## \[/ { if (inside) exit; if ($0 ~ /^## \[Unreleased\]/) { inside = 1; next } }
    inside { print }
  ' "$1"
}

# changelog_has_entries <CHANGELOG.md>: true when Unreleased lists at least one item.
changelog_has_entries() { changelog_unreleased "$1" | grep -Eq '^[[:space:]]*[-*] '; }

# changelog_section <CHANGELOG.md> <version>: the entries of a released version.
changelog_section() {
  awk -v head="## [$2]" '
    /^## \[/ { if (inside) exit; if (index($0, head) == 1) { inside = 1; next } }
    inside { print }
  ' "$1"
}

# changelog_release <CHANGELOG.md> <version> <date>: the Unreleased entries become the
# version's section, and a fresh, empty Unreleased section stays on top.
changelog_release() {
  local file="$1" version="$2" date="$3" tmp
  if ! changelog_has_entries "$file"; then
    echo "$file has no entries under ## [Unreleased]: nothing to release" >&2
    return 1
  fi
  tmp="$(mktemp "$file.XXXXXX")"
  awk -v v="$version" -v d="$date" '
    !done && /^## \[Unreleased\]/ { print; print ""; print "## [" v "] - " d; done = 1; next }
    { print }
  ' "$file" > "$tmp"
  cat "$tmp" > "$file"
  rm -f "$tmp"
}

# sync_all <root> <version> <date>: apply the version everywhere and print each file it
# updated, relative to <root>. Everything is checked first, so a refusal changes nothing.
sync_all() {
  local root="$1" version="$2" date="$3" names file
  version_is_valid "$version" || { echo "Not a version: $version" >&2; return 1; }
  if [ -f "$root/apps/mobile/app.json" ]; then version_code "$version" > /dev/null || return 1; fi
  if ! changelog_has_entries "$root/CHANGELOG.md"; then
    echo "$root/CHANGELOG.md has no entries under ## [Unreleased]: nothing to release" >&2
    return 1
  fi
  printf '%s\n' "$version" > "$root/VERSION"
  echo VERSION
  if [ -f "$root/Cargo.toml" ]; then
    sync_cargo_version "$root/Cargo.toml" "$version" || return 1
    echo Cargo.toml
  fi
  names="$(workspace_names "$root" | paste -sd, -)" || return 1
  for file in "$root/package.json" "$root"/apps/*/package.json "$root"/packages/*/package.json; do
    [ -f "$file" ] || continue
    sync_package_json "$file" "$version" "$names" || return 1
    echo "${file#"$root"/}"
  done
  if [ -f "$root/apps/mobile/app.json" ]; then
    sync_app_json "$root/apps/mobile/app.json" "$version" || return 1
    echo apps/mobile/app.json
  fi
  changelog_release "$root/CHANGELOG.md" "$version" "$date" || return 1
  echo CHANGELOG.md
}
