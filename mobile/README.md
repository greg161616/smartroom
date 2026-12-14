# Welcome to your Expo app 👋

This is an [Expo](https://expo.dev) project created with [`create-expo-app`](https://www.npmjs.com/package/create-expo-app).

## Get started

1. Install dependencies

   ```bash
   npm install
   ```

2. Start the app

   ```bash
   npx expo start
   ```

## Push notifications

1. Apply pending Supabase migrations through `../supabase/037.sql` in order. Migration 029 enables Moment notifications for eligible recipients and expires unviewed Moments from the peek feed after 24 hours. Migration 031 limits profile gender choices to Male/Female and makes Notes, Calendar, Workouts, Moments, and Activity available to every household member by default. Migration 032 adds the private account registration approval queue. Migration 033 allows accounts to delete only their own notifications. Migration 034 updates Moment author names and reactions. Migration 035 adds commenter names and sends Moment notifications to every household member except the poster, without requiring general notification opt-in. Migration 036 notifies the photo's author when another member reacts. Migration 037 notifies the photo's author when another member comments.
2. In **Settings → App permissions**, allow notifications. Remote push requires an EAS development or production build; Expo Go does not provide remote push tokens. Configure FCM v1 credentials for Android (`com.smartroom.iot`) and APNs for iOS, then rebuild and reinstall the app.
3. Household notification routing follows the account and module permissions described in [Multiple accounts and workspace access](#multiple-accounts-and-workspace-access). Salary and IoT notifications require their respective owner-controlled access; Moment notifications go to the workspace owner and other members with Moments access, excluding the poster, even if they have not opted into general household notifications.
4. Migration 024 schedules push retries with `pg_cron`/`pg_net`. If Expo push access-token security is enabled, store `expo_push_access_token` in Supabase Vault. Moment notifications are created when verified uploads insert their metadata. Each recipient must allow notifications and register an Expo push token in an installed native build; remote push delivery is not supported in Expo Go.

## Multiple accounts and workspace access

Each person signs in with a separate Supabase Auth account. To enable owner-controlled private modules:

1. Apply `../supabase/027.sql` after `../supabase/026.sql`, then apply `../supabase/028.sql`, `../supabase/029.sql`, `../supabase/030.sql`, `../supabase/031.sql`, `../supabase/032.sql`, `../supabase/033.sql`, `../supabase/034.sql`, `../supabase/035.sql`, `../supabase/036.sql`, and `../supabase/037.sql` in the same Supabase project. Migration 027 adds email invitations, owner-controlled restricted-module grants, workspace-aware RLS, and member notification filtering. Migration 028 adds shared Moments, per-viewer peeking, reactions, and comments. Migration 029 adds unique peer notifications and 24-hour peek expiry. Migration 030 adds private birthday/gender profile fields and the owner-independent profile-save RPC. Migration 031 limits gender to Male/Female and makes Notes, Calendar, Workouts, Moments, and Activity available automatically; only IoT, Salary, and Other remain owner-controlled. Migration 032 stores public registration requests privately until the configured approver approves or declines them. Migration 033 grants notification deletion only for the signed-in account's own rows. Migration 034 adds poster display names and emoji reactions. Migration 035 adds commenter display names and sends Moment push notifications to all household members except the poster. Migration 036 notifies the photo's author when another member reacts. Migration 037 sends the photo's author a notification when another member comments. Do not apply these before migrations 024–026.
2. In **Supabase → Authentication → URL Configuration → Redirect URLs**, allow the exact native redirect `mobile://invite`. Email authentication must be enabled. Configure SMTP/custom email delivery if the project's default Auth email limits are insufficient.
3. Deploy the authenticated household account functions from the repository root:

   ```powershell
   npx --yes supabase@latest functions deploy household-invite --project-ref YOUR_PROJECT_REF
   npx --yes supabase@latest functions deploy household-account-admin --project-ref YOUR_PROJECT_REF
   npx --yes supabase@latest functions deploy account-registration --project-ref YOUR_PROJECT_REF
   ```

4. In **Supabase → Project Settings → Edge Functions → Secrets**, set `ACCOUNT_APPROVER_EMAIL` to the exact email of the owner account that may approve requests. Also set `GMAIL_SMTP_USERNAME`, `GMAIL_SMTP_APP_PASSWORD`, and `GMAIL_SMTP_FROM_EMAIL` for approval/decline messages. These are server-side secrets; the Gmail App Password is also entered in Auth SMTP Settings below, but never in Expo or the APK.
5. Build or update the app. A new user selects **Request an account** and submits their email; no Auth account is created yet. The configured approver sees requests in **Settings → Account → Accounts and module access** and can approve or decline them. Approval creates a confirmed Auth account, adds it to the approver's household, and emails a randomly generated temporary password. Decline emails the note “Please be friend with the developer first.” Existing owners can still manually create accounts. Notes, Calendar, Workouts, Moments, and Activity are available automatically; IoT, Salary, and Other remain owner-controlled. The owner can later edit member details, send password-reset codes, remove access, or permanently delete a Supabase account.
6. Members can sign in with the emailed temporary password or choose **Forgot password?** to request a 6-digit code and set a new password. After joining, the app opens the owner's workspace; members do not see their personal workspace data while using that shared workspace. Leaving the last shared workspace returns the account to its own workspace.
5. Members can sign in with their existing password or use **Email me a sign-in link** on the login screen. After joining, the app opens the owner's workspace; members do not see their personal workspace data while using that shared workspace. Leaving the last shared workspace returns the account to its own workspace.

The invitation function uses Supabase Auth email delivery and the app's `mobile` deep-link scheme; it does not require Firebase or an additional third-party invite service. The existing private R2 configuration is still required for Moments. Apply the migration and deploy the functions only to the project configured by the app's `EXPO_PUBLIC_SUPABASE_URL`.

Settings is divided into **IoT** (room/light names, gesture control, and clock), **Theme and color** (card theme and background), and **Account** (module access, account details, app permissions, and updates), navigated with the menu button. On first sign-in, or when required profile details are missing, users must provide a display name, birthday, and gender before entering the app. Birthday and gender stay private to that account; only the display name is shared within the household. On the sign-in screen, choose **Forgot password?**, enter the account email, verify the 6-digit email code, and set a new password twice. If an owner sent the code, choose **I have a reset code** instead. The `mobile://invite` redirect must be allow-listed in Supabase Auth URL Configuration. Supabase provides `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions; never add it to the app or `mobile/.env`.

## Supabase Auth Gmail SMTP and email OTP

Configure delivery in the Supabase Dashboard; Gmail credentials never belong in the Expo project, environment variables, or app build.

1. In Google Account security, enable 2-Step Verification and create an **App Password** for Supabase. Use the generated App Password, not your normal Gmail password.
2. In **Supabase → Authentication → SMTP Settings**, enable custom SMTP and enter:
   - Host: `smtp.gmail.com`
   - Port: `465` (SSL/TLS)
   - Username: your full Gmail address
   - Password: the Google App Password
   - Sender email: the same Gmail address; sender name: `SmartRoom`
3. In **Authentication → Providers → Email**, keep Email enabled. In **Authentication → Email Templates**, set the password recovery template to display the numeric code using `{{ .Token }}`. Set the confirmation template to `{{ .Token }}` if you later enable direct email-confirmed signups. Keep the existing Magic Link template unchanged if using **Email me a sign-in link**.
4. Save the settings. Keep `mobile://invite` in the allowed redirect URLs for existing email links; signup and password recovery code entry work in-app and do not require a redirect.
5. Test the approval path: request an account with a new email, sign in as the configured approver, refresh the request list, and approve or decline. Confirm the selected Gmail inbox receives the expected message. For an approved account, sign in with the temporary password; then choose **Forgot password?**, request a six-digit code, verify it, and set a new password twice. Resend is available after the in-app cooldown.

## In-app app updates

The app silently checks the EAS Update `production` channel when launched and at most every 30 minutes while open, including after returning to the foreground. Compatible JavaScript/assets updates download and restart automatically; they do not show a notification or a Settings action. Settings notifications and the **Update** button are reserved for native Android APK releases, which require the user to download and install a new binary.

Build and install an EAS APK/AAB after enabling `expo-updates`; the existing installed binary must include the native update client and the `production` channel. Then publish compatible JavaScript/assets changes from `mobile`:

```powershell
npx eas-cli@latest update --channel production --message "Describe the update"
```

Building a new native APK/AAB does not itself publish an OTA update. Native dependency, permission, or runtime changes still require a new build and user installation; OTA cannot replace the native binary. EAS Update checks run only while the app is open or resumed, so they cannot install an update while the app is fully closed. Expo Go and development mode do not support this update flow.

## Moments home-screen widget

The native Moments widget is a compact 2x2 tile (iOS `systemSmall`) with the two latest Moments from the selected workspace displayed as a tilted, overlapping photo pile. It uses the same workspace owner and Moments permission as Notes; cached thumbnails are stored in the platform widget-shared app storage and do not contain auth tokens or signed URLs. The app refreshes the widget on launch, when returning to the foreground, and after posting a Moment. iOS WidgetKit and Android launchers may defer rendering updates. If access is revoked while SmartRoom is closed, cached content is cleared the next time the app resumes and refreshes permissions.

The widget requires native builds; it is not available in Expo Go. From `mobile`, build with the configured EAS profiles:

```powershell
npx eas-cli@latest build --platform android --profile smartroom-apk
npx eas-cli@latest build --platform ios --profile smartroom-ios
```

Install the resulting builds, then add **Moments** from the device's home-screen widget picker. Tapping the widget opens Notes and the Moments viewer. Changes to the native widget module require installing a new build; they cannot be delivered by an OTA update alone.

On Android, **Settings → Account → App updates → Check for updates** checks whether a newer production APK is published. The **Update** download/install action appears only when a release with a higher `versionCode` is registered in `app_releases`. Publish APKs through the `smartroom-apk` production EAS profile and configure the `eas-build-release` EAS webhook as described in the repository's [native APK release setup](../README.md#native-apk-update-notifications). The Android app must already contain the native updater; older installs need a compatible OTA update or a newer APK first. iOS native app updates are distributed through TestFlight/App Store, not this APK updater.

## Voice note permissions

AI Voice Notes requests microphone access when recording starts. The app uses Expo's `expo-audio`, which is available in Expo Go for foreground recording and playback. Background recording settings in the config plugin apply only to a custom native build, not Expo Go. Web browsers request microphone access through the browser.

## Home Workout catalog

On the Supabase project used by the app, apply `../supabase/013.sql` first and then `../supabase/021.sql`. Migration 021 adds target-muscle/equipment metadata and no-gym exercises for Back and Shoulders while preserving existing routines and history.

The bundled bodyweight catalog is a small, offline-ready selection based on [yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db), which describes its exercise dataset as public domain and provides it under the [Unlicense](https://github.com/yuhonas/free-exercise-db/blob/main/LICENSE.md). SmartRoom does not bundle that repository's images. Its movement demonstrations are original local React Native animations, so no remote GIF provider, API key, paid plan, or media license is required. ExerciseDB's [repository](https://github.com/ExerciseDB/exercisedb-api) is AGPL-3.0, while its README directs production API access to paid plans and does not separately identify the data/GIF licenses; SmartRoom therefore does not redistribute its API content or animations.

The app caches the authenticated Supabase exercise rows in AsyncStorage and includes a small bundled fallback catalog. Exercise browsing and original animations remain available offline; saving routines, schedules, and workout history still require a Supabase connection. Animations are mounted only for the selected exercise or active workout to limit memory and battery use. A short original rest cue plays with vibration on native devices.

## AI Voice Notes setup

1. **Create the Supabase schema.** In the Supabase dashboard for the same project the app uses, open **SQL Editor** and run `../supabase/019.sql`, then `../supabase/020.sql`. If 019 was already applied, only run 020; it adds the `important_details` field without replacing existing voice notes. Both migrations keep owner-scoped RLS and the audio bucket private.
2. **Create and store provider keys.** Create a key in the [Groq Console](https://console.groq.com/keys) and a key in [Google AI Studio](https://aistudio.google.com/apikey). In Supabase **Project Settings → Edge Functions → Secrets**, add them as `GROQ_API_KEY` and `GEMINI_API_KEY`. Never add either key to `mobile/.env`, an `EXPO_PUBLIC_` variable, source control, or a request URL. The function uses the authenticated user's token with RLS and does not need a service-role key.
3. **Deploy the Edge Function.** From the repository root, use `npx` (Node.js 20+) so a globally installed CLI is not required. Sign in, then deploy to the same project used by the app:

   ```bash
   npx --yes supabase@latest login
   npx --yes supabase@latest functions deploy voice-notes-process --project-ref YOUR_SUPABASE_PROJECT_REF
   ```

   Find the project ref in **Supabase → Project Settings → General**. If `supabase` is already installed and on your PATH, you can omit `npx --yes`. The function is in `supabase/functions/voice-notes-process`; Supabase manages its endpoint, so no additional backend host or mobile API URL is needed.
4. **Check mobile configuration.** Keep the existing `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `mobile/.env`. For EAS builds, make sure those two public values are available in the Expo project's build environment. Restart Metro with `npx expo start --clear` after changing local environment values.
5. **Run in Expo Go.** From PowerShell, start the app and scan the QR code with Expo Go:

   ```powershell
   Set-Location C:\xampp\htdocs\smart-room\mobile
   npx expo start
   ```

6. **Verify the workflow.** In Notes → **AI Voice Notes**, grant microphone access, record a short sample in English, Tagalog, or Taglish, stop, and wait for Uploading → Transcribing → Summarizing → Completed. Check playback seeking, the Summary/Transcript/Action Items tabs, editing, copy/share, delete, and summary regeneration. Test an offline recording and retry after reconnecting. Check **Supabase → Edge Functions → voice-notes-process → Logs** if processing fails.

Recordings use Expo Audio, are stored in the app's document area on native devices and IndexedDB on web, and remain queued locally while offline. When connectivity returns, SmartRoom uploads audio to the private Supabase bucket, then invokes the authenticated Supabase Edge Function. Groq Whisper Large V3 transcribes the audio; Gemini 3.5 Flash-Lite generates the structured summary. The app preserves a local retry copy until processing completes. Groq's free-tier upload limit is 25 MB (25,000,000 bytes); its transcription is usage-priced, so check the current quota and price in your Groq account. See [Groq speech-to-text models and limits](https://console.groq.com/docs/speech-to-text) and [Groq model pricing](https://console.groq.com/docs/models). Supabase Edge Function execution limits can also affect very long recordings; test the expected duration and split recordings if processing times out.

Gemini 3.5 Flash-Lite currently offers a free token tier; see the [model details and pricing](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite). Google's terms state free-tier content may be used to improve its products; use a paid tier or avoid sensitive recordings if that does not meet your privacy requirements. The app sends audio to Groq and transcript text to Gemini only after you stop recording.

The recording screen provides manual stop, pause/resume, duration, and a live waveform from Expo Audio's microphone metering. It does not cut audio on silence. Android selects the system `voice_communication` input, which can use device AGC/echo cancellation when available; Expo Audio does not provide portable sensitivity, noise suppression, or VAD controls. No unsupported microphone processing is represented as available.

Completed voice notes have editable title, summary, and transcript fields; summary/transcript copy and share; private audio playback; and delete. Extracted action items can be scheduled into Calendar after the user confirms a date/time. A 15-minute event reminder is optional and separately confirmed.

Configuration values:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
```

These are the only Voice Notes client values. Keep `GROQ_API_KEY` and `GEMINI_API_KEY` in Supabase Edge Function secrets.

In the output, you'll find options to open the app in a

- [development build](https://docs.expo.dev/develop/development-builds/introduction/)
- [Android emulator](https://docs.expo.dev/workflow/android-studio-emulator/)
- [iOS simulator](https://docs.expo.dev/workflow/ios-simulator/)
- [Expo Go](https://expo.dev/go), a limited sandbox for trying out app development with Expo

You can start developing by editing the files inside the **src/app** directory. This project uses [file-based routing](https://docs.expo.dev/router/introduction).

## Get a fresh project

When you're ready, run:

```bash
npm run reset-project
```

This command will move the starter code to the **example** directory and create a blank **src/app** directory where you can start developing.

### Other setup steps

- To set up ESLint for linting, run `npx expo lint`, or follow our guide on ["Using ESLint and Prettier"](https://docs.expo.dev/guides/using-eslint/)
- If you'd like to set up unit testing, follow our guide on ["Unit Testing with Jest"](https://docs.expo.dev/develop/unit-testing/)
- Learn more about the TypeScript setup in this template in our guide on ["Using TypeScript"](https://docs.expo.dev/guides/typescript/)

## Learn more

To learn more about developing your project with Expo, look at the following resources:

- [Expo documentation](https://docs.expo.dev/): Learn fundamentals, or go into advanced topics with our [guides](https://docs.expo.dev/guides).
- [Learn Expo tutorial](https://docs.expo.dev/tutorial/introduction/): Follow a step-by-step tutorial where you'll create a project that runs on Android, iOS, and the web.

## Join the community

Join our community of developers creating universal apps.

- [Expo on GitHub](https://github.com/expo/expo): View our open source platform and contribute.
- [Discord community](https://chat.expo.dev): Chat with Expo users and ask questions.
