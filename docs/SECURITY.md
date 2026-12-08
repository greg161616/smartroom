# SmartRoom release security review

Scope: static review of the supplied Phase 5.2 mobile files, SQL migrations 001–006, Phase 5 device-sync API and Phase 4 reference firmware; new release config and public key validation. This is not a penetration test or live database audit. It cannot establish the state of your actual deployed project or Git history.

| Area | Source review / required release action |
|---|---|
| App credentials | Modern publishable key only; HTTPS hosted Supabase URL enforced. Public values can be extracted from APK. Never embed the secret key, service-role key, database password or device token. |
| Login sessions | Existing Supabase session persistence uses AsyncStorage, not encrypted hardware-backed storage. Preserved to avoid session migration/regression. `android.allowBackup:false` requests disabling app backup; OEM device transfer behavior can vary. Use a screen lock, trusted device, sign out before sharing. Consider vetted encrypted session storage for wider release. |
| Passwords | Registration now requires at least 8 characters in UI; sign-in still accepts existing shorter passwords. Configure password strength and email confirmation in Supabase Auth itself; client checks alone are not enforcement. |
| Data access | Original owner-scoped RLS policies and restricted RPCs retained. `smartroom_live` is read-only for authenticated owners. Run two-account access tests against a staging Supabase database. Never disable RLS. |
| Device API | JWT verification is disabled for this device-only function; a separate device token is checked by the SQL RPC. Private token hashes are stored in a restricted schema. Service-role credential remains on server. Request body validation and size limit exist. No full abuse/rate-limit assessment; monitor quotas and repeated invalid requests. |
| ESP8266 | Reference firmware uses BearSSL trust anchors, no insecure TLS bypass. Validate clock and certificate trust on hardware. Keep config.h private. Device tokens and Wi-Fi password are in flash, not a tamper-resistant storage device. Protect physical access. |
| Command safety | Device status and command confirmation separate; offline and expiration logic retained. Relay outputs initialize OFF after power restart; test actual wiring, active level and boot transient behavior with no mains loads. Presence mode can override manual control. |
| Automation | Cloud schedules require ESP8266 connectivity, skip stale schedules beyond allowed window. No guarantee of exact-second or offline scheduling. Do not use for safety-critical appliances. |
| Signing | Android Studio/EAS release signing required. Backup the private keystore outside the repository. Verify APK signer and non-debuggable release build. |
| Dependencies | Exact installed SDK and lockfile not available; run Expo Doctor, full tsc, npm audit (review findings; do not blindly force upgrades), and Android build. |

## Credential incident response

A device token appeared in an earlier compiler error; if it is still active, rotate it before release. If credentials were accidentally pushed to GitHub, removing files or adding `.gitignore` is not enough: rotate every exposed token/password/key immediately, then address history and copies as appropriate. Do not reuse the old value.

```sql
SELECT public.smartroom_issue_device_token('YOUR_DEVICE_UUID'::uuid) AS device_token;
```

Execute only in the authorized Supabase SQL Editor. This invalidates the previous token. Update your private `config.h`, reflash and test the controller. Do not paste the token into chat, documentation or GitHub. Change Wi-Fi credentials if exposed and rotate any exposed server-side secrets in the relevant service. Never log request bodies or authorization headers.

Check the project Git root before running commands. `git status` and `git ls-files` show tracked files. If already tracked, remove from index without deleting local copies (paths relative to root):

```bash
git rm --cached --ignore-unmatch mobile/.env firmware/SmartRoom/config.h
```

Review other credential files and tracked history separately. Store private keystore and local build properties outside Git.

## Before release

Use a separate test project and two accounts: confirm each can read/control only its own device and schedules, cannot write confirmed relay states directly, cannot read private token hashes, and cannot access another user's Realtime signal. Confirm malformed and invalid device requests fail without leaking details. Verify revoked tokens fail and valid replacement works. Confirm TLS certificate verification and no plaintext HTTP. Test airplane mode, reconnection, expired commands, repeated login/logout and app resume. Review Android app permissions and generated manifest. Review Supabase Auth settings, usage and backups in the actual dashboard. For a public release, additionally document data collection (account email, activity logs, settings), retention/deletion and support contact; do not represent this personal release as having a completed compliance audit.

For actual mains use, ensure rated relay/contacts, protective enclosure, low-voltage isolation, protected power supply and qualified electrician inspection. This software is intended for non-critical room lighting, not safety-critical loads.
