# iOS builds for TestFlight

`scripts/ios/testflight.sh` builds the iOS app on this Mac and uploads it to TestFlight. It doesn't use the Expo cloud, so the code never leaves the Mac. Android isn't covered yet.

## One-time setup

1. **App Store Connect API key.**
   - Create a key with the App Manager role: App Store Connect → Users and Access → Integrations → App Store Connect API.
   - Save the `.p8` file as `~/.appstoreconnect/private_keys/AuthKey_<KEY ID>.p8`.
2. **Settings file.** Create `~/.config/beacon/appstore.env`. It's never committed.
   ```sh
   ASC_KEY_ID=XXXXXXXXXX                              # the key's ID
   ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx # shown above the list of keys
   APPLE_TEAM_ID=XXXXXXXXXX                           # Membership details in the developer account
   # ASC_KEY_PATH=/somewhere/else/AuthKey_XXXXXXXXXX.p8
   ```
3. **The app record.** App Store Connect's API can't create apps.
   - Run the script once: it registers the bundle ID from `apps/mobile/app.json`.
   - Then create the app in App Store Connect (Apps → + → New App) with that bundle ID.
4. **Testers.** In TestFlight, add an internal group, add yourself and your testers, and turn on automatic distribution.

## Each build

```sh
source scripts/dev/env.sh
scripts/ios/testflight.sh                      # version and build number from app.json
scripts/ios/testflight.sh --build-number 14    # upload the same version again with a new build number
scripts/ios/testflight.sh --compile-only       # just check that the Release build compiles, unsigned
node scripts/ios/asc.mjs builds com.beacon.app # the latest uploads and whether Apple has processed them
```

**Version and build numbers**
- The version comes from `app.json`, which `scripts/release.sh` keeps in step with `VERSION`.
- The build number also comes from `app.json` and is bumped on every release.
- App Store Connect refuses a build number it has already seen for a version. To upload a release again, pass `--build-number`.

**Signing** is automatic. Xcode uses the API key to create or renew the certificate and provisioning profile it needs.

**Builds are internal-only** (`testFlightInternalTestingOnly`), so they never go to Apple's beta review.

**Fonts:** Switzer is included when `fonts/Switzer_Complete` is present, as in staging builds. From a worktree, set `BEACON_FONTS_DIR` to the main checkout's `fonts/`.

**From inside a sandboxed shell**, such as a coding agent's, macOS refuses the sandboxes Xcode and the Swift compiler put around package manifests and macro plugins. Run the script with `BEACON_IOS_NESTED_SANDBOX=off` there. The outer sandbox still confines the build. In a normal terminal, leave it unset.
