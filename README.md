# SmartRoom IoT v1.0 — Android release package

![SmartRoom logo](mobile/assets/smartroom/icon.png)

**Your room. Your control. Anywhere.**

SmartRoom combines a React Native / Expo Router Android application, Supabase PostgreSQL and Edge Functions, and a WeMos ESP8266 with two relay outputs. The controller works without an ultrasonic sensor and is cloud-only: it accepts remote commands, reports relay states and activity logs, and checks schedules over Wi-Fi. If the cloud connection drops, it holds the current relay states and retries; outputs initialize OFF after a power restart. The cloud supports daily and one-time schedules, countdowns, and morning/bedtime presets.

**Status:** release candidate source package; physical hardware testing, live database verification and a signed Android build must be completed before calling it a production release. No APK or signing credentials are supplied. No monthly hosting service is added; hosted usage remains subject to Supabase and optional EAS free-plan limits.

## What is included

- Complete 30-file `mobile/src` based on Phase 5.2, including all native pickers, Realtime lifecycle, silent resynchronization, heartbeat handling, controls, authentication, schedules, activity and theme settings.
- Original 1024×1024 launcher icon, adaptive foreground/monochrome layers, light and dark splash assets, editable SVG logo.
- Release config merge script, reference app/EAS JSON, updated login branding, About version label, HTTPS/publishable-key validation.
- Full SQL migration history through 011, updated device-sync Edge Function and ESP8266 firmware diagnostics. Device event history is available in the app with paginated loading.
- Unit/mock tests, [Windows build instructions](docs/WINDOWS-APK.md), [security review](docs/SECURITY.md), [release checklist](docs/RELEASE-CHECKLIST.md).

**This is an upgrade overlay for your existing Expo project, not a replacement package.json or lockfile.** The exact installed Expo SDK and native dependencies on your PC were not supplied. Keeping them avoids upgrading SDKs during release. The package includes reference config rather than guessing your installed version. No `node_modules`, actual `.env`, signing key, device token, or private `config.h` is included.

## 1. Upgrade your existing project

1. Back up your whole project (outside its route directory), existing config and database as appropriate. Keep your current `mobile/package.json`, `package-lock.json`, `tsconfig.json`, `.env`, existing assets, and any EAS project linkage. Preserve your private firmware `config.h`.
2. Extract this ZIP. Replace the old `mobile/src` with the supplied `mobile/src` (merge any customizations first). Do not nest `mobile/mobile` or `src/src`. Copy `mobile/assets/smartroom` into your existing `mobile/assets` and copy `mobile/scripts/prepare-release.cjs` into the existing `mobile/scripts` directory.
3. Merge the root `.gitignore` rules into your existing repository root `.gitignore`. Check that private firmware and signing credentials are not already tracked. Do not blindly overwrite your root `.gitignore`.
4. Open PowerShell at your existing `mobile` directory. The preparation script reads and merges `app.json` and `eas.json`, backs up prior files once to `.phase6.bak`, and adds mobile ignore rules. It does not modify package.json or the lockfile. If a dynamic `app.config.*` exists it stops without writing; merge `config/app.release.example.json` manually in that case. Preserve custom config plugins and EAS project identity.

```powershell
node scripts/prepare-release.cjs
npx expo install expo-splash-screen expo-system-ui expo-constants
npx expo install expo-image-picker expo-file-system
npx expo-doctor@latest
npx tsc --noEmit
npx expo config --type public
```

Default app name: SmartRoom. Version: `1.0.0`. Android ID: `com.smartroom.iot` (chosen for this project, not checked for Play availability). Default versionCode: 1, or the existing higher value. A previous application ID is not silently overwritten: if the script reports a conflict, keep it using `$env:SMARTROOM_ANDROID_PACKAGE = 'YOUR_EXISTING_ID'` then run the script again. If deliberately changing it for a first release, set `$env:SMARTROOM_ALLOW_PACKAGE_CHANGE = '1'` as well. An app with a different package ID is a separate install. For a later release set `$env:SMARTROOM_VERSION = '1.0.1'` and `$env:SMARTROOM_VERSION_CODE = '2'` (higher than all previously distributed builds), then rerun. Existing EAS remote versioning settings are retained; if using remote versioning, check the next build number in EAS as well.

If Phase 5.1 packages are missing, install them using Expo's SDK-compatible installer:

```powershell
npx expo install @react-native-community/datetimepicker @react-native-community/slider
```

Do not use `npm install expo@latest` as a routine release step. Resolve Expo Doctor/typecheck errors before building.

## 2. Environment configuration

Keep your existing `mobile/.env`:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME
```

The app requires a standard hosted Supabase HTTPS URL and modern `sb_publishable_` key. It deliberately rejects legacy JWT keys, custom domains, HTTP URLs and secret/service-role keys. If your old app used a legacy anon key, get the modern publishable key from the SAME project's Settings → API Keys. `EXPO_PUBLIC_` values are embedded in the app bundle; only public project credentials belong here. Do not put device tokens or admin credentials in them.

```powershell
npx expo start --clear
```

Test login, existing settings and the LIVE indicator. Then stop Expo and run an Android bundle preflight:

```powershell
npx expo export --platform android --output-dir dist-release
```

The export is a JavaScript bundle, **not an APK**. Remove `dist-release` afterward or keep it out of Git. A successful export does not prove a native build or hardware operation.

## 3. Build and install

Follow [Windows signed APK guide](docs/WINDOWS-APK.md). The free local route uses Android Studio and a private release keystore; the optional EAS route can build a signed APK in the cloud from Windows subject to quotas. Do not run `eas build --local` in native Windows (not officially supported).

## 4. Existing backend and firmware

For **Settings → Save names**, run [supabase/011.sql](supabase/011.sql) in the SQL Editor of the project configured in `mobile/.env`. It installs the owner-only room and light rename function and refreshes the API schema cache. Existing installations can apply 011 directly, including those that skipped 007. To enable **Notes**, also run [supabase/012.sql](supabase/012.sql); note rows are isolated to their owner by Row Level Security. To enable **Workout**, run [supabase/013.sql](supabase/013.sql); it adds the exercise library, user-owned routines/history/schedules, and owner-only RLS. To enable **Calendar, attendance, and reminders**, apply [supabase/014.sql](supabase/014.sql) after 013; it adds owner-protected calendar and attendance records, reminder deduplication, and reminder settings on existing workout schedules. Calendar and device automations share the Calendar tab; the old `/schedules` route redirects to its Automation section. Workout schedules appear directly from their existing rows, not as duplicate calendar events. In-app and browser reminder timers work only while SmartRoom is open; no background push service is configured.

Apply `supabase/008.sql` and `supabase/010.sql` to an existing database to enable owner-only deletion of activity history from the mobile Activity screen. Migration 010 clears ESP/device logs and completed command history while preserving pending commands and saved schedules. No Edge Function deployment or ESP8266 upload is required. Keep the previous 10-second controller sync and the `smartroom_live` signal table. App synchronization is event-driven; the app catches up in the foreground and does not run a permanent background WebSocket.

For an existing installation, apply `supabase/008.sql` if owner-only log clearing is not already enabled, then apply `supabase/009.sql` and `supabase/010.sql`. Deploy the updated `device-sync` Edge Function before flashing the updated ESP8266 firmware; this starts collecting diagnostic events without rejecting older relay-event batches. The app stores the selected background on the phone and copies selected photos into app-owned storage. Selecting a color preset also updates the app accent and control colors to match; photo backgrounds use the current light/dark palette with a mode-matched overlay. Cards use consistent rounded, theme-tinted surfaces. For a completely new installation: create a Supabase project, run the SQL migrations in sequence, enable email authentication, register a test account and issue a new private controller token. Copy `firmware/SmartRoom/config.example.h` to `config.h`, enter your own credentials, verify GPIO mapping and voltage compatibility, compile using the ESP8266 board core and ArduinoJson 7.x, and test with mains loads disconnected. Follow earlier setup and consult the security notes before any permanent installation. Never rerun 001–005 on a populated database simply to install this release.

For a new Expo app only, create a default Expo Router TypeScript project on your PC with `npx create-expo-app@latest mobile`, remove its example route directory, then copy this overlay and follow section 1. Ensure `main` is `expo-router/entry`. Install the source dependencies using `npx expo install @supabase/supabase-js @react-native-async-storage/async-storage react-native-url-polyfill @expo/vector-icons react-native-safe-area-context react-native-screens expo-router expo-linking expo-constants expo-status-bar expo-splash-screen expo-system-ui @react-native-community/datetimepicker @react-native-community/slider`. The template may already include most of these. Verify your Expo SDK compatibility; this fresh-template path has not been built here.

## 5. Testing

Run the tests from this extracted release package root, not your mobile directory. Install TypeScript in a temporary copy of the package if needed (`npm install --no-save --package-lock=false typescript`). Use Node 22 or newer.

```powershell
node tests/test-release.cjs
node tests/test-live.cjs
node tests/test-mobile.cjs
node tests/test-pickers.cjs
node tests/test-api.cjs
```

The release config and public credential tests, prior Realtime lifecycle, date/time and countdown tests, and API mock tests passed in the authoring environment. All 30 mobile TS/TSX files and the Edge Function passed syntax transpilation. The optional SQL integration tests were not run and are for a separate test database, not production. There was no full SDK type check, actual Android build, live Supabase session, or physical hardware test. See the release checklist.

## Repository structure

```text
smart-room/
├── mobile/                 # Existing Expo project + release overlay
│   ├── src/app/             # Expo Router auth and tabs
│   ├── src/components/
│   ├── src/contexts/
│   ├── src/lib/             # Supabase, Realtime, scheduling
│   ├── assets/smartroom/
│   └── scripts/prepare-release.cjs
├── firmware/SmartRoom/      # Phase 4 reference + config.example.h
├── supabase/                # 001–006; existing Phase 5 device API
├── config/                  # Reference release config
├── docs/
├── tests/
└── README.md
```

Repository: https://github.com/greg161616/smartroom . Review `git status` and `git remote -v` before committing; make sure the Git root is SmartRoom, not its parent directory or another project. Never commit signing keys or firmware credentials.
