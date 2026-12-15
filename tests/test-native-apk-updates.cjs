const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const read = relativePath => fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
const migration = read('../supabase/026.sql');
const webhook = read('../supabase/functions/eas-build-release/index.ts');
const downloadFunction = read('../supabase/functions/app-update-download/index.ts');
const releaseMigration = read('../supabase/038.sql');
const apkManifest = read('../supabase/functions/_shared/apkManifest.ts');
const momentR2 = read('../supabase/functions/_shared/momentR2.ts');
const config = read('../supabase/config.toml');
const provider = read('../mobile/src/components/AppUpdateProvider.tsx');
const settings = read('../mobile/src/app/(tabs)/settings.tsx');
const automation = read('../mobile/src/app/(tabs)/automation.tsx');
const widgetSync = read('../mobile/src/components/MomentsWidgetSync.tsx');
const widgetCache = read('../mobile/src/lib/momentsWidgetCache.ts');
const notes = read('../mobile/src/app/(tabs)/notes.tsx');
const voiceNotes = read('../mobile/src/components/VoiceNotesPanel.tsx');
const moments = read('../mobile/src/components/MomentsTab.tsx');
const deviceContext = read('../mobile/src/contexts/DeviceContext.tsx');
const appConfig = read('../mobile/app.config.js');
const easConfig = read('../mobile/eas.json');
const mobilePackage = JSON.parse(read('../mobile/package.json'));
const apkModuleConfig = read('../mobile/modules/smartroom-apk-updater/expo-module.config.json');
const apkModuleGradle = read('../mobile/modules/smartroom-apk-updater/android/build.gradle');
const reminderService = read('../mobile/src/components/ReminderService.tsx');
const docs = read('../README.md');

assert.match(migration, /add column platform text check/i);
assert.match(migration, /create table public\.app_releases/i);
assert.match(migration, /source_type[,\s\S]*'app_update'/i);
assert.match(migration, /devices\.platform = 'android'/i);
assert.match(migration, /new\.source_type not in \('shared_notification', 'app_update'\)/i);
assert.match(migration, /new\.source_type <> 'app_update' or devices\.platform = 'android'/i);

assert.match(releaseMigration, /add column version_name text/i);
assert.match(releaseMigration, /add column version_code integer/i);
assert.match(releaseMigration, /add column runtime_version text/i);
assert.match(releaseMigration, /add column apk_path text/i);
assert.match(releaseMigration, /add column apk_size bigint/i);
assert.match(releaseMigration, /add column sha256 text/i);
assert.match(releaseMigration, /add column is_mandatory boolean/i);
assert.match(releaseMigration, /add column is_published boolean/i);
assert.match(releaseMigration, /create unique index app_releases_version_code_unique/i);
assert.match(releaseMigration, /app_releases_read_published_production/i);
assert.match(releaseMigration, /alter publication supabase_realtime add table public\.app_releases/i);

assert.match(webhook, /expo-signature/i);
assert.match(webhook, /const WEBHOOK_BODY_LIMIT = 1024 \* 1024/);
assert.match(webhook, /const APK_LIMIT = 200 \* 1024 \* 1024/);
assert.match(webhook, /EAS webhook payload exceeds the configured request limit/);
assert.match(webhook, /EAS APK artifact exceeds the configured release size limit/);
assert.match(webhook, /EAS webhook signature verification failed/);
assert.match(webhook, /HMAC', hash: 'SHA-1'/);
assert.match(webhook, /secret\.length < 16/);
assert.match(webhook, /metadata\.buildProfile !== 'smartroom-apk'/);
assert.match(webhook, /metadata\.channel !== 'production'/);
assert.match(webhook, /artifacts\/eas/);
assert.match(webhook, /readAndroidApkMetadataFromRanges/);
assert.match(webhook, /actualApk\.packageName !== 'com\.smartroom\.iot'/);
assert.match(webhook, /hash\.update\(part\)/);
assert.match(webhook, /hash\.digest\(\)/);
assert.match(webhook, /uploadR2ObjectMultipart/);
assert.match(webhook, /onPart\(part\)/);
assert.match(webhook, /min_sdk_version: actualApk\.minSdkVersion/);
assert.match(webhook, /is_published: true/);
assert.match(momentR2, /method: 'PUT'/);
assert.match(webhook, /app-releases\/\$\{buildId\}\.apk/);
assert.match(momentR2, /const R2_MULTIPART_PART_SIZE = 8 \* 1024 \* 1024/);
assert.match(momentR2, /uploadId/);
assert.match(momentR2, /readR2ObjectRange/);
assert.match(momentR2, /Could not abort the incomplete R2 APK multipart upload/);

assert.match(downloadFunction, /requireAuthenticatedUser\(request\)/);
assert.match(downloadFunction, /\.eq\('is_published', true\)/);
assert.match(downloadFunction, /apk_size: release\.apk_size/);
assert.match(downloadFunction, /sha256: release\.sha256/);
assert.match(downloadFunction, /createPresignedUrl\(\{[\s\S]*method: 'GET'/);
assert.match(apkManifest, /minSdkVersion/);
assert.match(apkManifest, /APK Android manifest contains a malformed XML chunk/);
assert.match(config, /\[functions\.eas-build-release\]\s+verify_jwt = false/);
assert.match(config, /\[functions\.app-update-download\]\s+verify_jwt = true/);

assert.match(reminderService, /p_platform:\s*Platform\.OS === 'android' \? 'android' : 'ios'/);
assert.match(provider, /Application\.nativeBuildVersion/);
assert.match(provider, /from\('app_releases'\)/);
assert.match(provider, /const MAX_APK_SIZE_BYTES = 200 \* 1024 \* 1024/);
assert.match(provider, /\.functions\.invoke/);
assert.match(provider, /checkForNativeRelease: \(\) => Promise<void>/);
assert.match(provider, /hasCheckedNativeRelease/);
assert.match(provider, /function formatUnknownError\(error: unknown\)/);
assert.match(provider, /'message', 'error_description', 'error', 'details', 'hint'/);
assert.match(provider, /function formatNativeReleaseError\(error: unknown\)/);
assert.match(provider, /Native update database setup is incomplete\. In Supabase SQL Editor, run supabase\/038\.sql once, then tap Retry check\./);
assert.match(provider, /RETRY_DELAYS_MS = \[0, 2000, 8000\]/);
assert.match(provider, /addNetworkStateListener/);
assert.match(provider, /Updates\.fetchUpdateAsync\(\)/);
assert.match(provider, /Updates\.reloadAsync\(\)/);
assert.match(provider, /reloadBlockers\.current\.size/);
assert.match(provider, /AsyncStorage\.setItem\(OTA_RELOAD_ATTEMPT_KEY/);
assert.match(provider, /File\.createDownloadTask/);
assert.match(provider, /digest\('SHA-256'\)/);
assert.match(provider, /File\.preview\(apk/);
assert.match(provider, /MANAGE_UNKNOWN_APP_SOURCES/);
assert.match(provider, /canInstallApks\(\)/);
assert.match(provider, /onProgress:/);
assert.match(provider, /is_mandatory/);
assert.doesNotMatch(provider, /scheduleNotificationAsync/);
assert.doesNotMatch(provider, /Alert\./);
assert.match(provider, /addNotificationReceivedListener/);
assert.match(provider, /addNotificationResponseReceivedListener/);
const nativeReleaseListeners = provider.slice(
  provider.indexOf('const notificationReceived'),
  provider.indexOf('}, [checkForNativeRelease, nativeUpdatesEnabled, userId]);',
    provider.indexOf('const notificationReceived')),
);
assert.match(nativeReleaseListeners, /event: 'INSERT'[\s\S]*table: 'app_releases'/);
assert.doesNotMatch(provider, /setTimeout\(\(\) => void checkForNativeRelease\(\)/);
assert.doesNotMatch(provider, /APK_AUTO_DOWNLOAD_KEY|autoDownloadEnabled|autoDownloadAttemptedFor/);
assert.doesNotMatch(nativeReleaseListeners, /addNetworkStateListener|AppState\.addEventListener|setTimeout/);
assert.match(widgetSync, /requireOptionalNativeModule\('ExpoWidgets'\)/);
assert.match(widgetSync, /import\('\.\.\/widgets\/MomentsWidget'\)/);
assert.doesNotMatch(widgetSync, /^import MomentsWidget from/m);
assert.doesNotMatch(widgetCache, /from 'expo-widgets'/);
assert.match(settings, /Version: \{installedVersion\}\.\{installedBuild\}/);
assert.match(automation, /const screenFocused = useIsFocused\(\)/);
assert.match(automation, /if \(!embedded \|\| !screenFocused\)/);
assert.match(automation, /if \(loading \|\| offline !== false \|\| !accountUserId \|\| autoMarkedNotificationsRef\.current\) return/);
assert.match(automation, /autoMarkedNotificationsRef\.current = true;\s*void markAllNotificationsRead\(\)/);
assert.match(automation, /\.eq\('status', 'active'\)\s*\.is\('read_at', null\)/);
assert.doesNotMatch(settings, /Application updates|OTA updates|Download automatically/);
assert.match(settings, /Android update available/);
assert.match(settings, /Download update/);
assert.match(settings, /Retry download/);
assert.match(settings, /Install update/);
assert.match(settings, /label="Later"/);
assert.doesNotMatch(settings, /Check for updates/);
assert.match(docs, /Hybrid app updates/);
assert.match(notes, /setReloadBlocker\('notes-editor'/);
assert.match(voiceNotes, /setReloadBlocker\([\s\S]*'voice-notes'/);
assert.match(moments, /setReloadBlocker\('moments-upload'/);
assert.match(deviceContext, /setReloadBlocker\('device-mutation'/);
assert.match(appConfig, /SMARTROOM_ENABLE_APK_INSTALLER === '1'/);
assert.match(easConfig, /"autoIncrement": true/);
assert.match(easConfig, /SMARTROOM_ENABLE_APK_INSTALLER/);
assert.equal(mobilePackage.dependencies['smartroom-apk-updater'], 'file:modules/smartroom-apk-updater');
assert.match(apkModuleConfig, /SmartRoomApkUpdaterModule/);
assert.match(apkModuleGradle, /expo-module-gradle-plugin/);

function lengthPrefix(length) {
  if (length < 0x80) return Buffer.from([length]);
  return Buffer.from([((length >> 8) | 0x80) & 0xff, length & 0xff]);
}

function stringPool(strings) {
  const encoded = strings.map(value => {
    const text = Buffer.from(value, 'utf8');
    return Buffer.concat([lengthPrefix(value.length), lengthPrefix(text.length), text, Buffer.from([0])]);
  });
  const offsets = [];
  let cursor = 0;
  for (const value of encoded) {
    offsets.push(cursor);
    cursor += value.length;
  }
  const headerSize = 28;
  const stringsStart = headerSize + strings.length * 4;
  const chunkSize = stringsStart + cursor;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0x0001, 0);
  header.writeUInt16LE(headerSize, 2);
  header.writeUInt32LE(chunkSize, 4);
  header.writeUInt32LE(strings.length, 8);
  header.writeUInt32LE(0, 12);
  header.writeUInt32LE(0x100, 16);
  header.writeUInt32LE(stringsStart, 20);
  header.writeUInt32LE(0, 24);
  const offsetBuffer = Buffer.alloc(strings.length * 4);
  offsets.forEach((value, index) => offsetBuffer.writeUInt32LE(value, index * 4));
  return Buffer.concat([header, offsetBuffer, ...encoded]);
}

function startElement(nameIndex, attributes) {
  const chunkSize = 36 + attributes.length * 20;
  const buffer = Buffer.alloc(chunkSize);
  buffer.writeUInt16LE(0x0102, 0);
  buffer.writeUInt16LE(16, 2);
  buffer.writeUInt32LE(chunkSize, 4);
  buffer.writeUInt32LE(1, 8);
  buffer.writeUInt32LE(0xffffffff, 12);
  buffer.writeUInt32LE(0xffffffff, 16);
  buffer.writeUInt32LE(nameIndex, 20);
  buffer.writeUInt16LE(20, 24);
  buffer.writeUInt16LE(20, 26);
  buffer.writeUInt16LE(attributes.length, 28);
  attributes.forEach((attribute, index) => {
    const offset = 36 + index * 20;
    buffer.writeUInt32LE(0xffffffff, offset);
    buffer.writeUInt32LE(attribute.nameIndex, offset + 4);
    buffer.writeUInt32LE(attribute.rawIndex ?? 0xffffffff, offset + 8);
    buffer.writeUInt16LE(8, offset + 12);
    buffer.writeUInt16LE(0, offset + 14);
    buffer.writeUInt8(attribute.type, offset + 15);
    buffer.writeUInt32LE(attribute.value, offset + 16);
  });
  return buffer;
}

function endElement(nameIndex) {
  const buffer = Buffer.alloc(24);
  buffer.writeUInt16LE(0x0103, 0);
  buffer.writeUInt16LE(16, 2);
  buffer.writeUInt32LE(24, 4);
  buffer.writeUInt32LE(1, 8);
  buffer.writeUInt32LE(0xffffffff, 12);
  buffer.writeUInt32LE(0xffffffff, 16);
  buffer.writeUInt32LE(nameIndex, 20);
  return buffer;
}

function apkFixture() {
  const strings = [
    'manifest', 'package', 'versionName', 'versionCode', 'uses-sdk', 'minSdkVersion',
    'com.smartroom.iot', '1.2.3',
  ];
  const indices = Object.fromEntries(strings.map((value, index) => [value, index]));
  const pool = stringPool(strings);
  const manifestTag = startElement(indices.manifest, [
    {nameIndex: indices.package, rawIndex: indices['com.smartroom.iot'], type: 0x03, value: indices['com.smartroom.iot']},
    {nameIndex: indices.versionName, rawIndex: indices['1.2.3'], type: 0x03, value: indices['1.2.3']},
    {nameIndex: indices.versionCode, type: 0x10, value: 42},
  ]);
  const sdkTag = startElement(indices['uses-sdk'], [
    {nameIndex: indices.minSdkVersion, type: 0x10, value: 24},
  ]);
  const xml = Buffer.concat([
    Buffer.from([0x03, 0x00, 0x08, 0x00, 0, 0, 0, 0]),
    pool, manifestTag, sdkTag, endElement(indices['uses-sdk']), endElement(indices.manifest),
  ]);
  xml.writeUInt32LE(xml.length, 4);
  const name = Buffer.from('AndroidManifest.xml');
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt32LE(xml.length, 18);
  localHeader.writeUInt32LE(xml.length, 22);
  localHeader.writeUInt16LE(name.length, 26);
  const local = Buffer.concat([localHeader, name, xml]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(xml.length, 20);
  central.writeUInt32LE(xml.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const directory = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

async function testApkManifest() {
  const typescript = require('../mobile/node_modules/typescript');
  const source = read('../supabase/functions/_shared/apkManifest.ts');
  const output = typescript.transpileModule(source, {
    compilerOptions: {module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022},
  }).outputText;
  const compiled = new Module(path.join(__dirname, 'apkManifest.test.cjs'), module);
  compiled.filename = path.join(__dirname, 'apkManifest.test.cjs');
  compiled.paths = module.paths;
  compiled._compile(output, compiled.filename);
  const metadata = await compiled.exports.readAndroidApkMetadata(new Uint8Array(apkFixture()));
  assert.deepEqual(metadata, {
    packageName: 'com.smartroom.iot',
    versionName: '1.2.3',
    versionCode: 42,
    minSdkVersion: 24,
  });
  const fixture = new Uint8Array(apkFixture());
  const rangedMetadata = await compiled.exports.readAndroidApkMetadataFromRanges(
    fixture.byteLength,
    async (start, end) => fixture.slice(start, end + 1),
  );
  assert.deepEqual(rangedMetadata, metadata);
  await assert.rejects(compiled.exports.readAndroidApkMetadataFromRanges(30, async () => new Uint8Array(2)));
  await assert.rejects(compiled.exports.readAndroidApkMetadata(new Uint8Array([0x50, 0x4b, 0, 0])));
}

testApkManifest().then(() => {
  console.log('OTA deferral, verified APK installs, release publishing, reload blockers, and APK manifest checks passed.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
