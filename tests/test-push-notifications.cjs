const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relativePath => fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
const migration = read('../supabase/024.sql');
const activityMigration = read('../supabase/025.sql');
const reminderService = read('../mobile/src/components/ReminderService.tsx');
const sharingPanel = read('../mobile/src/components/NotificationSharing.tsx');
const settings = read('../mobile/src/app/(tabs)/settings.tsx');
const automation = read('../mobile/src/app/(tabs)/automation.tsx');
const momentsApi = read('../supabase/functions/moments-api/index.ts');

assert.match(migration, /session_id uuid primary key references auth\.sessions\(id\)/);
assert.match(migration, /after insert or update of status, delivery_revision on public\.notifications/i);
assert.match(migration, /join auth\.sessions s on s\.id = q\.session_id/i);
assert.match(migration, /where s\.user_id = new\.owner_id/i);
assert.match(migration, /shared_notifications_enabled boolean not null default false/);
assert.match(migration, /where m\.owner_id = new\.owner_id and m\.shared_notifications_enabled/i);
assert.match(migration, /'moment_capture'/);
assert.match(migration, /to_regclass\('moment_push\.devices'\) is not null/i);
const pushRegistration = migration.match(/create function public\.register_app_push_device[\s\S]*?\n\$\$;/i)?.[0];
assert.ok(pushRegistration, 'push token registration function exists');
assert.doesNotMatch(pushRegistration, /moment_push\./, 'app push registration works without the optional legacy Moment push schema');
assert.match(migration, /create or replace function public\.queue_moment_capture_push/i);
assert.match(migration, /'shared_notification'/);
assert.match(migration, /cron\.schedule\('smartroom-app-push'/);

assert.match(activityMigration, /'note_activity'[\s\S]*'schedule_activity'[\s\S]*'workout_activity'[\s\S]*'voice_note_activity'/);
assert.match(activityMigration, /on conflict \(owner_id, dedupe_key\) where dedupe_key is not null do nothing/i);
assert.match(activityMigration, /after insert on public\.notes/i);
assert.match(activityMigration, /after insert on public\.calendar_events/i);
assert.match(activityMigration, /after insert on public\.automations/i);
assert.match(activityMigration, /after insert on public\.schedules/i);
assert.match(activityMigration, /after insert on public\.workout_schedules/i);
assert.match(activityMigration, /after update of status on public\.workout_sessions/i);
assert.match(activityMigration, /after update of status on public\.voice_notes/i);
assert.doesNotMatch(activityMigration, /after update on public\.notes/i, 'note edits and autosaves do not generate notification spam');
assert.doesNotMatch(activityMigration, /create trigger .*moment/i, 'camera captures keep their existing verified upload notification path');

assert.match(reminderService, /register_app_push_device/);
assert.match(reminderService, /isRunningInExpoGo\(\)/);
assert.ok(
  reminderService.indexOf('if (!active || !supportsPush) return;')
    < reminderService.indexOf('Notifications.setNotificationChannelAsync'),
  'Expo Go skips unsupported push registration and Android channel setup',
);
assert.match(settings, /Platform\.OS === 'android' && !isRunningInExpoGo\(\)/);
assert.match(automation, /Platform\.OS === 'android' && !isRunningInExpoGo\(\)/);
assert.match(sharingPanel, /accept_notification_share_invite/);
assert.match(sharingPanel, /p_receive_notifications: receiveWhenJoining/);
assert.match(momentsApi, /body\.fromCamera === true/);
assert.match(momentsApi, /queueMomentCapturePush\(userId, body\.momentId\)/);

console.log('Push delivery covers registered app sessions, opted-in household sharing, and camera captures.');
