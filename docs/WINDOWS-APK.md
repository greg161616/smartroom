# Signed SmartRoom Android APK — Windows

Use the existing project after applying the release overlay and running the release script. The actual Android SDK, Expo SDK and build tools must match your installed project. Do not use debug APKs as a final signed release.

## Route A — Free local Android Studio build (recommended for a personal APK)

1. Install Android Studio, the SDK Platform, Android SDK Build-Tools and Platform-Tools needed by your installed Expo SDK. Use the JDK required by that SDK (commonly JDK 17 for recent React Native versions; check the SDK's setup guide). Set `ANDROID_HOME` to your Android SDK folder, usually `%LOCALAPPDATA%\Android\Sdk`, and add `platform-tools` to PATH. Android Studio's embedded JDK can be used when compatible. Check `java -version` and `adb version`.
2. In VS Code PowerShell at `mobile`, ensure `.env` contains only your hosted Supabase URL and publishable key. Run:

```powershell
npx expo-doctor@latest
npx tsc --noEmit
npx expo export --platform android --output-dir dist-release
npx expo prebuild --platform android
```

If an `android` directory already exists and you have custom native changes, back it up and inspect before prebuild. For a generated-only Android directory you may regenerate with `npx expo prebuild --platform android --clean` **after backup**; this deletes and regenerates native files. Do not run `--clean` after manually configuring native signing unless you plan to recreate those settings. Native icons/splash and `allowBackup:false` require a new native build, not an Expo Go refresh.

3. Open the generated `mobile/android` directory as a project in Android Studio. Allow Gradle sync and install the requested compatible SDK components. Make sure the generated app's application ID is correct and versionCode is higher than any prior installed release you want to update.
4. Use **Build → Generate Signed Bundle / APK** (wording can vary by Android Studio version). Choose **APK**, not Android App Bundle. Select the `app` module. For a first release choose **Create new** keystore, store the `.jks` outside the Git repository, set strong passwords and a key alias. For an update use your existing release key instead. Choose `release`, then create the APK. If you configured an existing EAS release key, use that same key to maintain update compatibility.
5. Locate the signed release APK using Android Studio's build notification / output destination. Often it is under `mobile/android/app/release/` or `mobile/android/app/build/outputs/apk/release/`; the exact path depends on your wizard selection. Check the signature with the Android SDK `apksigner` tool (`apksigner verify --verbose --print-certs <apk-path>`). Check the package ID and version using Android Studio APK Analyzer. The release should not be debuggable and should not require Metro or Expo Go. Back up the signing keystore and passwords securely. Do not share them or put them in the project.
6. Install by copying the APK to your own Android phone, allowing installation from the trusted source only as needed, or with USB debugging and `adb install -r "C:\path\to\app-release.apk"`. If the phone has a build signed with a different certificate under the same package ID, Android will reject it. Back up necessary data before uninstalling the conflicting app, or sign with the original key. Expo Go is separate and not required for the release.
7. Turn off the development computer and test remote control using mobile data while the ESP8266 remains online. Verify the full checklist. Do not distribute an untested release.

### Optional Gradle command

If you have **already configured a real release signing configuration** in Android Studio / Gradle, you can build again from PowerShell:

```powershell
cd android
.\gradlew.bat assembleRelease
```

The generated Expo template may use a debug signing configuration by default or produce an unsigned artifact. Do not assume `assembleRelease` alone provides your final signing identity. Verify the signer and build type each time. Keep credentials out of tracked Gradle files (use local/private properties or environment variables). The Android Studio signing wizard is simpler for your first build.

## Route B — Optional EAS cloud signed APK (works from Windows)

EAS can generate a signed APK remotely. The free plan has quotas and may involve queues; local Android Studio has no build-service fee. You do not need a Google Play developer account to install an internal APK. EAS may require an Expo account and supported SDK. Native Windows `eas build --local` is not officially supported.

From `mobile` after applying the release script:

```powershell
npx eas-cli@latest login
npx eas-cli@latest init
```

If the app is already linked to an Expo project, keep the existing project ID and skip reinitialization. Verify `eas.json` has the generated `smartroom-apk` profile (internal distribution, `android.buildType: apk`, `developmentClient: false`, `environment: production`). Use your own Expo project dashboard, Environment variables → production, to set the two public values from `mobile/.env`:

- `EXPO_PUBLIC_SUPABASE_URL`
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

Set them as plaintext public configuration; they are embedded in the bundle regardless of visibility. The `.env` file is ignored, so the remote builder will not automatically receive it. Do not add the device token or service-role key. If you have a custom `.easignore`, make sure it excludes private files but includes `mobile/src`, the assets and config required by the build (paths relative to your EAS project root). If your Git root is the parent SmartRoom repository, check what will be uploaded; the firmware private config must never be included. EAS uploads source to its build service. Review its file list before building.

```powershell
npx eas-cli@latest build --platform android --profile smartroom-apk
```

When prompted choose to generate a new Android keystore only for a first release; for updates reuse the existing release signing key. When the build succeeds, use the resulting Expo build page to get the signed APK and install it on the device. If you previously used a local key, configure EAS to use it instead of generating a different key. Back up your release signing key using EAS credentials management where appropriate.

For a future Google Play release, the separate `smartroom-play` profile outputs an AAB; Play distribution has separate account, signing, policy and privacy requirements and may incur a registration fee. An APK is appropriate for direct personal installation.

## Troubleshooting

- Missing Expo Router: check `package.json` main is `expo-router/entry`, and only the intended `src/app` routes exist.
- Missing native picker/slider/splash: `npx expo install` the required packages, then regenerate/build native Android as appropriate. Expo Go does not faithfully preview the standalone splash screen.
- `SmartRoom setup` error: check the hosted URL and publishable key in local `.env` or EAS production environment, then rebuild. Public environment variables are embedded at build time.
- Realtime stuck on SYNCING: verify migration 006, publication, device row and network; do not disable RLS.
- `INSTALL_FAILED_UPDATE_INCOMPATIBLE`: signing key mismatch; use original key or carefully uninstall after backup.
- Unsupported Gradle/JDK/SDK: use the versions specified by the installed Expo SDK rather than randomly upgrading.

## Official references

- https://docs.expo.dev/guides/local-app-production/
- https://developer.android.com/studio/publish/app-signing
- https://docs.expo.dev/build-reference/apk/
- https://docs.expo.dev/build-reference/local-builds/
- https://docs.expo.dev/eas/environment-variables/
- https://docs.expo.dev/develop/user-interface/splash-screen-and-app-icon/
