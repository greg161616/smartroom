const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../mobile/node_modules/typescript');

function loadTypeScript(filePath, dependencies = {}) {
  const source = fs.readFileSync(filePath, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText;
  const context = {
    exports: {},
    require: name => {
      if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
    console,
  };
  vm.runInNewContext(output, context);
  return context.exports;
}

function hostValue(value) {
  return JSON.parse(JSON.stringify(value));
}

const modelPath = path.join(__dirname, '../mobile/src/lib/workoutScheduleModel.ts');
const model = loadTypeScript(modelPath);
const userId = 'account-a';
const defaults = model.createDefaultWorkoutSchedules(userId);
const settings = model.createDefaultWorkoutSettings(userId, 'Asia/Manila');

assert.deepEqual(hostValue(defaults.map(item => item.day_of_week)), [1, 2, 3, 4, 5, 6, 7]);
assert.ok(defaults.every(item => item.is_rest_day && item.focus.length === 0 && !item.reminder_enabled));
assert.equal(model.timeFrom12Hour(12, 0, 'AM'), '00:00');
assert.equal(model.timeFrom12Hour(12, 0, 'PM'), '12:00');
assert.equal(model.timeFrom12Hour(6, 5, 'PM'), '18:05');
assert.deepEqual(hostValue(model.timeTo12Hour('00:00')), {hour: 12, minute: 0, period: 'AM'});
assert.deepEqual(hostValue(model.timeTo12Hour('18:05')), {hour: 6, minute: 5, period: 'PM'});
assert.equal(model.notificationWeekday(1), 2);
assert.equal(model.notificationWeekday(7), 1);
assert.equal(model.workoutSnoozeDelayMilliseconds(settings), 10 * 60_000);
assert.equal(model.formatCountdown(3_661_000), '01:01:01');

const monday = model.updateWorkoutScheduleDay(defaults, 1, {
  focus: ['Chest', 'Triceps'],
  is_rest_day: false,
  reminder_enabled: true,
  workout_time: '18:00',
});
assert.deepEqual(hostValue(monday[0].focus), ['Chest', 'Triceps']);
assert.equal(monday[0].reminder_enabled, true);

const allRest = model.updateWorkoutScheduleDay(monday, 1, {
  is_rest_day: true,
  reminder_enabled: true,
  focus: ['Chest'],
});
assert.deepEqual(hostValue(allRest[0].focus), []);
assert.equal(allRest[0].reminder_enabled, false);

const weekly = model.applyTimeToWorkoutDays([
  {...monday[0], is_rest_day: false},
  {...defaults[1], is_rest_day: false, focus: ['Back']},
  defaults[2],
], '17:30');
assert.deepEqual(hostValue(weekly.map(item => item.workout_time)), ['17:30', '17:30', '18:00']);

const scheduledWeek = defaults.map((item, index) => ({
  ...item,
  focus: index === 0 ? ['Chest', 'Triceps'] : index === 1 ? ['Back'] : [],
  is_rest_day: index > 1,
  workout_time: index === 0 ? '18:00' : '07:00',
  reminder_enabled: index < 2,
}));
const beforeMondayWorkout = model.getNextWorkoutStart(scheduledWeek, new Date(2026, 0, 5, 17, 0));
assert.equal(beforeMondayWorkout.schedule.day_of_week, 1);
assert.equal(beforeMondayWorkout.date.getHours(), 18);
const afterMondayWorkout = model.getNextWorkoutStart(scheduledWeek, new Date(2026, 0, 5, 19, 0));
assert.equal(afterMondayWorkout.schedule.day_of_week, 2);
assert.equal(afterMondayWorkout.date.getHours(), 7);

const mondaySchedule = {...scheduledWeek[0], repeat_weekly: true};
const fingerprint = model.workoutScheduleFingerprint(mondaySchedule, settings);
const existingNotifications = [
  {identifier: 'weekly-1', data: {userId, scheduleId: mondaySchedule.id, kind: 'workout_reminder', fingerprint}},
  {identifier: 'weekly-duplicate', data: {userId, scheduleId: mondaySchedule.id, kind: 'workout_reminder', fingerprint}},
  {identifier: 'snooze-1', data: {userId, scheduleId: mondaySchedule.id, kind: 'workout_snooze', fingerprint}},
  {identifier: 'snooze-duplicate', data: {userId, scheduleId: mondaySchedule.id, kind: 'workout_snooze', fingerprint}},
  {identifier: 'other-account', data: {userId: 'account-b', scheduleId: mondaySchedule.id, kind: 'workout_reminder', fingerprint}},
];
const plan = model.buildWorkoutNotificationPlan(userId, [mondaySchedule], settings, true, existingNotifications);
assert.equal(plan.keepReminderBySchedule[mondaySchedule.id], 'weekly-1');
assert.equal(plan.keepSnoozeBySchedule[mondaySchedule.id], 'snooze-1');
assert.deepEqual(new Set(Array.from(plan.cancelIdentifiers)), new Set(['weekly-duplicate', 'snooze-duplicate']));
assert.equal(plan.schedulesToCreate.length, 0);

const modifiedSchedule = {...mondaySchedule, workout_time: '19:00'};
const modifiedPlan = model.buildWorkoutNotificationPlan(userId, [modifiedSchedule], settings, true, existingNotifications);
assert.ok(modifiedPlan.cancelIdentifiers.includes('weekly-1'));
assert.ok(modifiedPlan.cancelIdentifiers.includes('snooze-1'));
assert.equal(modifiedPlan.schedulesToCreate.length, 1);

const restPlan = model.buildWorkoutNotificationPlan(userId, [
  {...mondaySchedule, is_rest_day: true, focus: [], reminder_enabled: false},
], settings, true, existingNotifications);
assert.equal(restPlan.schedulesToCreate.length, 0);
assert.ok(restPlan.cancelIdentifiers.includes('weekly-1'));
assert.ok(restPlan.cancelIdentifiers.includes('snooze-1'));
assert.ok(!restPlan.cancelIdentifiers.includes('other-account'));

const memoryStorage = new Map();
const asyncStorage = {
  getItem: async key => memoryStorage.get(key) ?? null,
  setItem: async (key, value) => memoryStorage.set(key, value),
  removeItem: async key => memoryStorage.delete(key),
};
let upsertError = null;
const upserts = [];
const supabase = {
  from: table => ({
    upsert: async (value, options) => {
      upserts.push({table, value, options});
      return {error: upsertError};
    },
  }),
};
const storePath = path.join(__dirname, '../mobile/src/lib/workoutScheduleStore.ts');
const store = loadTypeScript(storePath, {
  '@react-native-async-storage/async-storage': {__esModule: true, default: asyncStorage},
  './supabase': {supabase},
  './workoutScheduleModel': model,
});
let installedAppIcon = 'content://home-workout-icon';
let appLaunchError = null;
let marketLaunchFails = false;
const appLaunches = [];
const storeLaunches = [];
const storeLinks = [];
const homeWorkoutApp = loadTypeScript(
  path.join(__dirname, '../mobile/src/lib/homeWorkoutApp.ts'),
  {
    'react-native': {
      Platform: {OS: 'android'},
      Linking: {openURL: async url => storeLinks.push(url)},
    },
    'expo-intent-launcher': {
      getApplicationIconAsync: async () => {
        if (!installedAppIcon) throw new Error('Package not installed');
        return installedAppIcon;
      },
      openApplication: packageName => {
        appLaunches.push(packageName);
        if (!installedAppIcon) throw new Error('Package not installed');
        if (appLaunchError) throw appLaunchError;
      },
      startActivityAsync: async (action, options) => {
        if (marketLaunchFails) throw new Error('Play Store app unavailable');
        storeLaunches.push({action, options});
      },
    },
  },
);

(async () => {
  assert.equal((await homeWorkoutApp.inspectHomeWorkoutApp()).installed, true);
  assert.deepEqual(hostValue(await homeWorkoutApp.launchHomeWorkoutApp()), {launched: true, storeOpened: false});
  assert.deepEqual(appLaunches, ['homeworkout.homeworkouts.noequipment']);

  installedAppIcon = null;
  appLaunchError = null;
  assert.deepEqual(hostValue(await homeWorkoutApp.launchHomeWorkoutApp()), {launched: false, storeOpened: true});
  assert.equal(storeLaunches.length, 1);
  assert.equal(storeLaunches[0].options.data, 'market://details?id=homeworkout.homeworkouts.noequipment');

  installedAppIcon = 'content://home-workout-icon';
  appLaunchError = new Error('Launch failed');
  marketLaunchFails = true;
  assert.deepEqual(hostValue(await homeWorkoutApp.launchHomeWorkoutApp()), {launched: false, storeOpened: true});
  assert.equal(storeLinks[0], 'https://play.google.com/store/apps/details?id=homeworkout.homeworkouts.noequipment');

  await store.saveWorkoutScheduleCache(userId, defaults, settings, true);
  upsertError = new Error('temporarily offline');
  await assert.rejects(store.syncWorkoutScheduleCache(userId), /temporarily offline/);
  const cachedAfterFailure = JSON.parse(memoryStorage.get(`smartroom-workout-schedule-v1:${userId}`));
  assert.equal(cachedAfterFailure.pendingSync, true);

  upsertError = null;
  const synced = await store.syncWorkoutScheduleCache(userId);
  assert.equal(synced.pendingSync, false);
  assert.equal(upserts[1].table, 'workout_schedules');
  assert.equal(upserts[1].value.length, 7);
  assert.equal(upserts[1].options.onConflict, 'user_id,day_of_week');
  assert.equal(upserts[2].table, 'workout_settings');

  console.log('Workout scheduling, notification reconciliation, offline sync, and app-launch fallbacks passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
