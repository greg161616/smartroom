# SmartRoom IoT v1.0 — Android release package

![SmartRoom logo](mobile/assets/smartroom/icon.png)

**Your room. Your control. Anywhere.**

SmartRoom combines a React Native / Expo Router Android application, Supabase PostgreSQL and Edge Functions, and a WeMos ESP8266 with two relay outputs. The controller works without an ultrasonic sensor and is cloud-only: it accepts remote commands, reports relay states and activity logs, and checks schedules over Wi-Fi. If the cloud connection drops, it holds the current relay states and retries; outputs initialize OFF after a power restart. The cloud supports daily and one-time schedules, countdowns, and morning/bedtime presets.

**Status:** release candidate source package; physical hardware testing, live database verification and a signed Android build must be completed before calling it a production release. No APK or signing credentials are supplied. No monthly hosting service is added; hosted usage remains subject to Supabase and optional EAS free-plan limits.

## Latest-State ESP8266 firmware

The current ESP8266 implementation is the local-first latest-state controller. It keeps physical relay states authoritative, sends only current relay states and latest sensor readings, and does not replay offline relay or alert events. Apply additive migrations [supabase/043.sql](supabase/043.sql) and [supabase/044.sql](supabase/044.sql) on older installations, then apply [supabase/045.sql](supabase/045.sql), deploy `device-sync`, and flash the firmware as described in [docs/LATEST_STATE_DEPLOYMENT.md](docs/LATEST_STATE_DEPLOYMENT.md). Channel 1 represents lights and channel 2 represents the power supply.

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

For **Settings → Save names**, run [supabase/011.sql](supabase/011.sql) in the SQL Editor of the project configured in `mobile/.env`. It installs the owner-only room and light rename function and refreshes the API schema cache. Existing installations can apply 011 directly, including those that skipped 007. To enable **Notes**, also run [supabase/012.sql](supabase/012.sql); note rows are isolated to their owner by Row Level Security. Legacy Workout tables were installed by [supabase/013.sql](supabase/013.sql), [supabase/021.sql](supabase/021.sql), and [supabase/014.sql](supabase/014.sql). To install the current **Workout Schedule and Reminder** module, apply [supabase/039.sql](supabase/039.sql) after migrations through 038. It adds one private schedule per account weekday, account settings, RLS, realtime synchronization, and a conversion of existing recurring schedule rows. The Workout module lives inside the Calendar tab and does not require the exercise catalog or workout API; legacy exercise/history data is left intact. To enable **Calendar and attendance**, apply 014 after 013; it adds owner-protected calendar and attendance records and reminder settings. Apply [supabase/040.sql](supabase/040.sql) after 039 to enable monthly and yearly event recurrence in the Calendar. Apply [supabase/041.sql](supabase/041.sql) after 040 to make monthly salary automatically deduct recorded unpaid absences. Apply [supabase/042.sql](supabase/042.sql) after 041 to enable account-synced Salary PIN protection. Calendar, workout schedules, and device automations are available from the Calendar tab's module menu; the old `/schedules` route redirects to its Automation section. Workout reminders are local device notifications, not sent through the server automation processor. See [App push notifications and household sharing](#app-push-notifications-and-household-sharing) for remote notifications elsewhere in SmartRoom.

Salary access prompts each signed-in account to create a six-digit PIN, then requires it when opening the Salary module. Each account—including household members with Salary access—has its own PIN across its signed-in devices. The PIN hash is kept server-side; failed attempts are rate-limited with a temporary lockout. Use **Forgot PIN? Verify account by email** to receive a recovery code and set a new PIN. Salary amounts start hidden and can all be shown or masked with the eye control in the earnings dashboard; exports remain complete and unmasked. Apply 042 before using this feature. The PIN gate is an in-app privacy control and does not replace Supabase authorization or protect data from another signed-in client.

Calendar event markers use each event's chosen color, and tapping an event in the selected-date list opens its editor. New attendance records default to 9:00 AM–6:00 PM; time in/out use scroll wheels in Asia/Manila time and can be cleared when not applicable. In Notifications, **Mark all as read** marks all unread active notifications for the signed-in account; this action requires a connection.

### Workout schedules, reminders, and Home Workout

The Workout module inside the Calendar tab stores its weekly schedule and preferences in AsyncStorage first, then upserts them to Supabase when connectivity is available. Schedules are private to the signed-in account; scheduled notifications and their identifiers are local to each device. Apply `supabase/039.sql` once per Supabase project. This migration preserves the legacy schedule rows, converts their recurring weekdays into the new schedule format, and applies account-only RLS.

Required app packages for this feature are already in the mobile project except haptics, which is installed SDK-compatibly with:

```powershell
cd mobile
npx expo install expo-haptics
npx tsc --noEmit
npx eslint "src/app/(tabs)/workout.tsx" "src/components/WorkoutNotificationService.tsx" "src/components/WorkoutTimePicker.tsx" "src/lib/workoutScheduleModel.ts" "src/lib/workoutScheduleStore.ts" "src/lib/workoutNotifications.ts" "src/lib/homeWorkoutApp.ts"
```

`expo-notifications` declares Android notification and boot permissions. SmartRoom requests notification permission in-app and creates a dedicated sound/vibration channel. Weekly reminders use device-local time and best-effort OS delivery; Android battery policies and alarm restrictions can delay them. Expo's Android notification receiver restores scheduled notifications after reboot and app replacement. SmartRoom also reconciles on sign-in, foreground return, timezone changes detected while open, and remote schedule changes. The OS may not notify the JavaScript app of a timezone change while SmartRoom is closed.

The Home Workout card checks and launches the installed package `homeworkout.homeworkouts.noequipment` with Expo IntentLauncher. The Play Store listing documents the app but no public routine deep-link contract was found, so SmartRoom launches only its normal app activity and does not invent routine links or embed the app. Android package visibility is configured by `mobile/plugins/withWorkoutAppVisibility.js`.

Expo Go supports local notifications and haptics, but its Android manifest cannot include this project's Home Workout package-visibility query. Use an EAS build to validate installation detection and launch behavior. For the existing APK profile:

```powershell
npx eas-cli@latest build --platform android --profile smartroom-apk
```

No exact-alarm or full-screen-intent permissions are requested. Notification action availability and delivery timing remain subject to the OS and device manufacturer.

Workout verification checklist:

- Check Monday–Sunday ordering, current-day highlight, multiple focuses, Rest Day clearing, and Apply Time to All Workout Days.
- Check 12:00 AM, 12:00 PM, and regular AM/PM conversions in the wheel picker.
- Toggle reminders per day and globally; confirm rest days and disabled reminders have no scheduled notification.
- Edit a scheduled time/focus and confirm the old identifier is canceled, one new weekly reminder remains, and repeated reconciliation does not create duplicates.
- Disconnect internet, edit a day, restart connectivity, and confirm the account schedule synchronizes without creating duplicate weekdays.
- Use Snooze, Start Workout, and Dismiss from a notification; test foreground, background, and cold-start taps.
- Switch accounts/sign out and confirm that account's local reminders are canceled, then sign in and confirm its schedule is restored.
- Reboot and update the installed APK; verify local reminder restoration and check behavior after changing device timezone.
- Test Home Workout installed, missing (Play Store fallback), and launch-failure paths on an Android device.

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
node tests/test-moments.cjs
node tests/test-voice-notes.cjs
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

## Instant Moments

To enable the private Moments tab in Notes:

1. Bring the app’s Supabase project through [016.sql](supabase/016.sql), then apply [017.sql](supabase/017.sql) for Moments storage metadata and [024.sql](supabase/024.sql) for app-wide push delivery and household notification sharing. Apply each pending migration once, in order; run 024 after the migrations through 023. Migration [018.sql](supabase/018.sql) is optional legacy camera-push setup; if using it, apply it before 024. The push migrations use Supabase Vault and the `pg_cron` and `pg_net` extensions enabled by 016.
2. Create a **private** Cloudflare R2 bucket named `smartroom-moments` (or set another bucket name on the server). Do not enable public access. Configure bucket CORS for the deployed app origin and local development origin, allowing `GET`, `PUT`, and `HEAD` with the `Content-Type` and `Range` headers. Add an R2 lifecycle rule to expire objects under `moment-uploads/` after one day so abandoned, unverified uploads are cleaned up; never apply that rule to `moments/`.
3. Apply [028.sql](supabase/028.sql) after [027.sql](supabase/027.sql), then apply [029.sql](supabase/029.sql). These migrations enable workspace Moments posts, per-member peek tracking, reactions, comments, deduplicated notifications to other opted-in members with Moments access, and 24-hour peek expiry. Deploy the `moments-api` Supabase Edge Function to the same Supabase project used by the app. With the Supabase CLI linked to that project, run `supabase functions deploy moments-api`. The function verifies authenticated user sessions, checks the requested workspace's Moments grant, and uses RLS-scoped requests for metadata. Redeploy it after applying migrations 027–029.
4. In Supabase **Project Settings → Edge Functions → Secrets**, set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME`. Keep these values server-side; remove any R2 credentials from `mobile/.env` and never prefix them with `EXPO_PUBLIC_`. Supabase supplies the function's Supabase URL and public API key.
5. For Moments, `mobile/.env` only needs `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`; no separate Moments API URL is required. Restart the app, sign in, open **Notes → Moments**, then capture or choose a photo to save it immediately. Other members receive one “{name} shared a moment” notification if they opted into household notifications and have Moments access. Unviewed posts leave the peek stack after 24 hours but stay in the full Moments list; viewing clears them from the peek stack sooner. Viewers and the poster can react and comment. Test an offline retry, then confirm the user's metadata appears in `public.moments`, the image is in the private R2 bucket, and deleting an authorized post removes both.

The client compresses photos to at most 300 KB when possible; the server rejects uploads over 2 MiB and verifies the stored content type, size, and image signature. View URLs are short-lived and are never saved in Supabase. Native uploads queue in app storage; web uploads queue in IndexedDB. Run `cd mobile; npx tsc --noEmit` and `npm run lint` for validation. Web direct uploads and downloads require the R2 CORS rule above.

### App push notifications and household sharing

Server-side app notifications—including calendar event, attendance, salary, and automation notifications—are queued to every registered mobile session for the account. Workout reminders are recurring local notifications on each device and are not sent through the server processor. Moment-share notifications go only to other opted-in household members who have Moments access; the poster does not receive a self-notification.

1. Apply migrations through [023.sql](supabase/023.sql), then apply [024.sql](supabase/024.sql), [025.sql](supabase/025.sql), [026.sql](supabase/026.sql), [027.sql](supabase/027.sql), [028.sql](supabase/028.sql), [029.sql](supabase/029.sql), [030.sql](supabase/030.sql), [031.sql](supabase/031.sql), and [032.sql](supabase/032.sql), in order. Migration 025 records new notes, calendar and device schedules, workout schedules and completions, and processed voice notes in Notifications. Migration 027 adds separate account invitations, owner-controlled restricted-module grants, workspace-aware RLS, and source-module filtering for shared notifications. Migration 028 adds per-member Moments feed state and social interactions. Migration 029 adds unique peer notifications and 24-hour peek expiry. Migration 030 stores private birthday/gender profile details and enables profile completion during first sign-in. Migration 031 limits gender to Male/Female and grants Notes, Calendar, Workouts, Moments, and Activity to every household member automatically; only IoT, Salary, and Other remain owner-controlled. Migration 032 adds a private registration queue for approver-reviewed account creation.
2. In **Settings → App permissions**, allow notifications. Remote push requires an EAS development or production build; Expo Go cannot receive remote push tokens. For Android, configure the Firebase app for `com.smartroom.iot`, provide `GOOGLE_SERVICES_JSON`, and set up FCM v1 credentials in Expo. For iOS, configure APNs credentials. Rebuild and install the app after configuring native push. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/)
3. For account access, follow [Multiple accounts and workspace access](mobile/README.md#multiple-accounts-and-workspace-access). New users submit an email request; the configured approver can approve or decline it. Approval creates the Auth user and sends a temporary password using Gmail SMTP configured only in Supabase. Each person signs in separately; the owner can also invite or manually create accounts. Notes, Calendar, Workouts, Moments, and Activity are automatically available; the owner controls IoT, Salary, and Other. New or incomplete profiles must provide a display name, birthday, and gender before entering the app; birthday and gender remain private to the account.
4. Configure the `project_url` and `service_role_key` Supabase Vault secrets required by 016, and deploy the `automation-processor` Edge Function for calendar event, attendance, salary, and automation notifications. After applying [039.sql](supabase/039.sql), redeploy this function to remove its legacy workout-push path; the Workout module schedules local notifications instead. With the Supabase CLI linked, run `npx --yes supabase@latest functions deploy automation-processor --project-ref YOUR_PROJECT_REF`. Migrations 018/024 schedule push retries. If Expo push access-token security is enabled, store `expo_push_access_token` in Supabase Vault. Moment notifications are created transactionally when the verified Moment row is inserted.

### Hybrid app updates

Compatible EAS OTA updates are checked at launch and when the app returns to the foreground, downloaded automatically, and applied when there is no active recording, unsaved note, Moment capture/upload, or IoT mutation. OTA status is not shown in Account because these updates are automatic. If the device is offline or an update request fails, checks retry silently and resume when connectivity returns. The OS may defer background/foreground work.

Account details show the installed APK version and build number. Android APK release checks run when a new release is published or its push notification is received, not on launch, network changes, or a timer. A notification opens a simple download/install prompt; downloads never start automatically. The app verifies the published byte size and SHA-256 digest before opening Android's package installer. The user must enable “Install unknown apps” for SmartRoom and confirm installation; Android enforces package-signature continuity and may reject an APK signed with a different key. Native APK updates are Android-only; iOS updates use EAS OTA and App Store distribution.

The release webhook streams validated APKs up to 200 MiB into the existing private R2 bucket, calculates SHA-256 during transfer, and checks the APK manifest with byte-range reads before publishing the database row.

Release rows are not writable from authenticated app clients. A trusted backend/admin release operation can mark a validated row `is_mandatory = true`; the app labels it required in the notification prompt but still waits for the user to request download and confirm installation.

1. Apply [026.sql](supabase/026.sql) if it has not already been applied, then apply [038.sql](supabase/038.sql). Migration 038 adds verified APK metadata, published-release RLS, and Realtime publication. Existing legacy releases remain unpublished because they do not have verified checksums.
2. In **Supabase → Project Settings → Edge Functions → Secrets**, set `EAS_WEBHOOK_SECRET` to a new random secret of at least 16 characters. The existing `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME` secrets must also be set; APKs use the existing private R2 bucket. Keep the Supabase service-role key and EAS access credentials in backend/CI secrets only.
3. From the repository root, deploy `eas-build-release` and `app-update-download`:
   ```powershell
   npx --yes supabase@latest functions deploy eas-build-release --project-ref YOUR_PROJECT_REF
   npx --yes supabase@latest functions deploy app-update-download --project-ref YOUR_PROJECT_REF
   ```
4. From `mobile`, register the EAS build webhook once:
   ```powershell
   npx eas-cli@latest webhook:create --event BUILD --url https://YOUR_PROJECT_REF.supabase.co/functions/v1/eas-build-release
   ```
   When prompted, use the same secret as `EAS_WEBHOOK_SECRET`. The webhook accepts only successful Android builds made with the `smartroom-apk` profile on the `production` channel, and validates the package/version metadata from the APK before publishing it.
5. Publish the JavaScript updater to existing installs using `npx eas-cli@latest update --channel production --message "Enable hybrid app updates"`. Native Android installation requires a new `smartroom-apk` build so the APK install permission and local Expo module are compiled in. Keep `com.smartroom.iot` and the existing EAS Android signing credentials unchanged to preserve installed app data and upgrade compatibility.
6. Create the APK with `npx eas-cli@latest build --platform android --profile smartroom-apk`. This profile increments `android.versionCode`. Increment the app `version` only when native changes require a new runtime; `runtimeVersion` follows `version`. The webhook publishes a release only after artifact, manifest, and checksum validation. Existing users must already have the updater-enabled APK installed before in-app native updates can be used.
7. Validate OTA behavior with a production-channel EAS update and test Android downloads/installation on a physical device or emulator. `npx tsc --noEmit` and the repository updater checks validate JavaScript/configuration; they do not produce or install a native build.

## AI Voice Notes

1. Apply [supabase/019.sql](supabase/019.sql), then [supabase/020.sql](supabase/020.sql), to the app's Supabase project. If 019 is already installed, run only 020; it adds `important_details` while preserving existing notes. The migrations create the owner-scoped table and private audio bucket with RLS.
2. In **Supabase → Project Settings → Edge Functions → Secrets**, add `GROQ_API_KEY` and `GEMINI_API_KEY`. From the repository root, deploy `supabase/functions/voice-notes-process` with `npx --yes supabase@latest functions deploy voice-notes-process --project-ref YOUR_PROJECT_REF` (Node.js 20+). The function uses the authenticated user's token and RLS; no service-role key, Vercel, or other backend host is needed.
3. Keep only `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the mobile app. There is no separate Voice Notes API URL or AI key in the app.
4. Start the app with `cd mobile; npx expo start` and open it in Expo Go. Expo Audio handles foreground record/playback; no additional native library is required. Audio stays queued locally offline and uploads to private Supabase Storage when online. Processing starts after recording stops: Groq Whisper Large V3 transcribes, then Gemini 3.5 Flash-Lite generates the structured summary. Live transcription is not enabled.
5. Test recording, pause/resume, playback seeking, Summary/Transcript/Action Items, editing, copy/share, delete, regeneration, and an offline-to-online retry using an authenticated account. Verify `public.voice_notes` and the private audio object. Calendar events still require user confirmation.

For the full Supabase secret, Edge Function deployment, and Expo Go steps, see the [AI Voice Notes setup guide](mobile/README.md#ai-voice-notes-setup).

Audio is encoded for speech at a low bitrate to keep uploads manageable; Groq's free-tier upload limit is 25 MB (25,000,000 bytes), and transcription usage is priced by audio duration. Check your Groq account for current quotas and pricing. Gemini 3.5 Flash-Lite currently has a free token tier; Google may use free-tier content to improve its products, so avoid sensitive recordings if that does not meet your privacy requirements. Supabase Edge Function execution limits can affect very long recordings. Android's system `voice_communication` source may provide AGC/echo cancellation where supported; Expo Go does not expose portable sensitivity, noise suppression, or VAD controls, so none are simulated. Recordings are not automatically cut on silence.

If processing reports **Edge Function returned a non-2xx status code**, confirm migrations 019 and 020 are applied, both provider secrets are set, and the latest `voice-notes-process` function is deployed. The app now displays the function's response when available; otherwise check **Supabase → Edge Functions → voice-notes-process → Logs** for the underlying error. A retry reuses any saved transcript and audio rather than discarding the recording.
