#!/usr/bin/env bash
# Builds the iOS app on this Mac and uploads it to TestFlight. No Expo cloud: the code never leaves the Mac.
#
#   scripts/ios/testflight.sh                    prebuild, archive, sign and upload
#   scripts/ios/testflight.sh --build-number 14  the same, with another build number than app.json's
#   scripts/ios/testflight.sh --compile-only     prebuild and compile a Release build without signing
#
# Settings come from ~/.config/beacon/appstore.env (never committed; see scripts/ios/README.md):
#   ASC_KEY_ID, ASC_ISSUER_ID, APPLE_TEAM_ID and optionally ASC_KEY_PATH.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
MOBILE="$ROOT/apps/mobile"
OUT="${TMPDIR:-/tmp}/beacon-ios"
JOBS="${BEACON_IOS_JOBS:-6}"

die() { echo "testflight: $*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }

COMPILE_ONLY=0
BUILD_NUMBER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --compile-only) COMPILE_ONLY=1 ;;
    --build-number) BUILD_NUMBER="${2:?--build-number needs a value}"; shift ;;
    *) die "unknown option $1" ;;
  esac
  shift
done

[ -n "$BUILD_NUMBER" ] && { [[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || die "the build number must be a whole number"; }
command -v xcodebuild >/dev/null || die "Xcode isn't installed"
command -v pod >/dev/null || die "CocoaPods isn't installed"

read_app_json() { node -e "const e=require('$MOBILE/app.json').expo; console.log($1)"; }
BUNDLE_ID=$(read_app_json 'e.ios.bundleIdentifier')
APP_NAME=$(read_app_json 'e.name')
VERSION=$(read_app_json 'e.version')
[ -n "$BUILD_NUMBER" ] || BUILD_NUMBER=$(read_app_json 'e.ios.buildNumber')

AUTH=()
if [ "$COMPILE_ONLY" = 0 ]; then
  ENV_FILE="${BEACON_APPSTORE_ENV:-$HOME/.config/beacon/appstore.env}"
  [ -f "$ENV_FILE" ] || die "$ENV_FILE is missing (see scripts/ios/README.md)"
  # shellcheck disable=SC1090
  set -a; source "$ENV_FILE"; set +a
  : "${ASC_KEY_ID:?set ASC_KEY_ID in $ENV_FILE}" "${ASC_ISSUER_ID:?set ASC_ISSUER_ID in $ENV_FILE}"
  : "${APPLE_TEAM_ID:?set APPLE_TEAM_ID in $ENV_FILE}"
  export ASC_KEY_PATH="${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
  [ -r "$ASC_KEY_PATH" ] || die "can't read the API key at $ASC_KEY_PATH"
  AUTH=(-allowProvisioningUpdates
    -authenticationKeyPath "$ASC_KEY_PATH"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID")

  step "App Store Connect: $APP_NAME ($BUNDLE_ID)"
  node "$ROOT/scripts/ios/asc.mjs" bundle-id "$BUNDLE_ID" "$APP_NAME"
  node "$ROOT/scripts/ios/asc.mjs" app "$BUNDLE_ID" >/dev/null \
    || die "create the app in App Store Connect (Apps, +, New App) with bundle ID $BUNDLE_ID, then run this again"
fi

step "Prebuild $APP_NAME $VERSION ($BUILD_NUMBER)"
cd "$MOBILE"
node scripts/copy-fonts.mjs
npx expo prebuild --platform ios --clean --no-install
PROJECT=$(basename "$(ls -d ios/*.xcodeproj | head -1)" .xcodeproj)
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "ios/$PROJECT/Info.plist"
( cd ios && pod install )
WORKSPACE="ios/$PROJECT.xcworkspace"
SCHEME="$PROJECT"

rm -rf "$OUT"
mkdir -p "$OUT"

# Inside a shell that is already sandboxed (a coding agent's, for example), macOS refuses the
# sandbox Xcode puts around Swift package manifests ("sandbox_apply: Operation not permitted"),
# including in the nested xcodebuild that expo-modules-jsi runs with a cleared environment.
# BEACON_IOS_NESTED_SANDBOX=off turns that inner sandbox off through a shim first on PATH; the
# outer sandbox still confines the whole build. Leave it on in a normal terminal.
NESTED=()
if [ "${BEACON_IOS_NESTED_SANDBOX:-on}" = off ]; then
  # The Swift compiler sandboxes macro plugins too (Expo's modules use macros).
  NESTED=('OTHER_SWIFT_FLAGS=$(inherited) -disable-sandbox')
  REAL_XCODEBUILD=$(xcrun -f xcodebuild)
  mkdir -p "$OUT/bin"
  printf '#!/bin/sh\nexec "%s" -IDEPackageSupportDisableManifestSandbox=YES "$@"\n' "$REAL_XCODEBUILD" \
    > "$OUT/bin/xcodebuild"
  chmod +x "$OUT/bin/xcodebuild"
  export PATH="$OUT/bin:$PATH"
  # Xcode puts its own directories first on PATH in build phases, so the nested xcodebuild wouldn't
  # see the shim. Build expo-modules-jsi's device slice now instead; the phase then finds it cached.
  JSI_SCRIPT="$ROOT/node_modules/expo-modules-jsi/apple/scripts/build-xcframework.sh"
  if [ -f "$JSI_SCRIPT" ]; then
    step "Prebuild ExpoModulesJSI (device slice)"
    PODS_ROOT="$MOBILE/ios/Pods" PLATFORM_NAME=iphoneos REACT_NATIVE_PATH="$ROOT/node_modules/react-native" \
      TOOLCHAINS=com.apple.dt.toolchain.XcodeDefault bash "$JSI_SCRIPT"
  fi
fi

if [ "$COMPILE_ONLY" = 1 ]; then
  step "Compile a Release build (unsigned)"
  xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release \
    -destination 'generic/platform=iOS' -derivedDataPath "$OUT/derived" -jobs "$JOBS" \
    CODE_SIGNING_ALLOWED=NO ${NESTED[@]+"${NESTED[@]}"} build
  echo "✓ The Release build compiles."
  exit 0
fi

step "Archive"
xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$OUT/$SCHEME.xcarchive" -jobs "$JOBS" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic ${NESTED[@]+"${NESTED[@]}"} "${AUTH[@]}" archive

step "Sign and upload to App Store Connect"
cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><true/>
  <key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST
xcodebuild -exportArchive -archivePath "$OUT/$SCHEME.xcarchive" -exportPath "$OUT/export" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" "${AUTH[@]}"

echo
echo "✓ Uploaded $APP_NAME $VERSION ($BUILD_NUMBER). Apple takes a few minutes to process it; then it"
echo "  appears in TestFlight for internal testers. Check with: node scripts/ios/asc.mjs builds $BUNDLE_ID"
