const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relativePath => fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
const migration = read('../supabase/026.sql');
const webhook = read('../supabase/functions/eas-build-release/index.ts');
const downloadFunction = read('../supabase/functions/app-update-download/index.ts');
const config = read('../supabase/config.toml');
const provider = read('../mobile/src/components/AppUpdateProvider.tsx');
const settings = read('../mobile/src/app/(tabs)/settings.tsx');
const reminderService = read('../mobile/src/components/ReminderService.tsx');
const docs = read('../README.md');

assert.match(migration, /add column platform text check/i);
assert.match(migration, /create table public\.app_releases/i);
assert.match(migration, /source_type[,\s\S]*'app_update'/i);
assert.match(migration, /devices\.platform = 'android'/i);
assert.match(migration, /new\.source_type not in \('shared_notification', 'app_update'\)/i);
assert.match(migration, /new\.source_type <> 'app_update' or devices\.platform = 'android'/i);

assert.match(webhook, /expo-signature/i);
assert.match(webhook, /HMAC', hash: 'SHA-1'/);
assert.match(webhook, /secret\.length < 16/);
assert.match(webhook, /metadata\.buildProfile !== 'smartroom-apk'/);
assert.match(webhook, /metadata\.channel !== 'production'/);
assert.match(webhook, /artifacts\/eas/);
assert.match(webhook, /createPresignedUrl\(\{[\s\S]*method: 'PUT'/);
assert.match(webhook, /app-releases\/\$\{buildId\}\.apk/);

assert.match(downloadFunction, /requireAuthenticatedUser\(request\)/);
assert.match(downloadFunction, /createPresignedUrl\(\{[\s\S]*method: 'GET'/);
assert.match(config, /\[functions\.eas-build-release\]\s+verify_jwt = false/);
assert.match(config, /\[functions\.app-update-download\]\s+verify_jwt = true/);

assert.match(reminderService, /p_platform:\s*Platform\.OS === 'android' \? 'android' : 'ios'/);
assert.match(provider, /Constants\.expoConfig\?\.android\?\.versionCode/);
assert.match(provider, /from\('app_releases'\)/);
assert.match(provider, /functions\.invoke<\{url: string\}>\(\s*'app-update-download'/);
assert.match(provider, /Updates\.fetchUpdateAsync\(\)/);
assert.match(provider, /Updates\.reloadAsync\(\)/);
assert.match(provider, /setInterval\(/);
assert.doesNotMatch(provider, /scheduleNotificationAsync/);
assert.doesNotMatch(provider, /Alert\./);
assert.match(provider, /addNotificationReceivedListener/);
assert.match(provider, /addNotificationResponseReceivedListener/);
assert.match(settings, /Android update available/);
assert.match(settings, /label=\{downloadingNativeRelease \? 'Opening…' : 'Update'\}/);
assert.doesNotMatch(settings, /<Txt>Update available<\/Txt>/);
assert.match(docs, /Native APK update notifications/);

console.log('OTA updates install automatically; native APK releases remain privately distributed and user-installed.');
