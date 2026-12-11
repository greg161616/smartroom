const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../mobile/node_modules/typescript');

const root = path.join(__dirname, '../mobile/src');

function load(file, imports = {}) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const result = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  const context = {
    exports: {},
    require: name => {
      if (name in imports) return imports[name];
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(result.outputText, context, {filename: file});
  return context.exports;
}

const automation = load('lib/automation.ts');
const calendar = load('lib/calendarModel.ts', {'./automation': automation});

assert.equal(calendar.addDateDays('2026-02-28', 1), '2026-03-01');
assert.equal(calendar.addDateDays('2024-02-28', 1), '2024-02-29');
assert.equal(calendar.monthGridDays('2026-03-12').length, 42);
assert.deepEqual({...calendar.monthDateRange('2024-02-12')}, {first: '2024-02-01', last: '2024-02-29'});
assert.equal(calendar.shiftCalendarDate('2026-01-31', 'month', 1), '2026-02-28');

const event = {
  id: 'event-1',
  owner_id: 'user-1',
  title: 'Weekly review',
  description: '',
  event_type: 'Work',
  start_at: automation.parseManila('2026-03-02 09:00'),
  end_at: automation.parseManila('2026-03-02 10:00'),
  all_day: false,
  recurrence: 'weekly',
  recurrence_until: '2026-03-30',
  color: '#3B82F6',
  timezone: 'Asia/Manila',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};
assert.equal(calendar.eventOccurrenceOnDate(event, '2026-03-09').startAt, '2026-03-09T01:00:00.000Z');
assert.equal(calendar.eventOccurrenceOnDate(event, '2026-03-10'), null);
assert.equal(calendar.eventOccurrenceOnDate(event, '2026-04-06'), null);

const multiday = {
  ...event,
  recurrence: 'none',
  recurrence_until: null,
  start_at: automation.parseManila('2026-03-02 23:00'),
  end_at: automation.parseManila('2026-03-04 00:00'),
};
assert.ok(calendar.eventOccurrenceOnDate(multiday, '2026-03-03'));
assert.equal(calendar.eventOccurrenceOnDate(multiday, '2026-03-04'), null);

assert.equal(calendar.attendanceWorkedMinutes('2026-03-02', '09:00', '17:00', 60), 420);
assert.throws(
  () => calendar.attendanceWorkedMinutes('2026-03-02', '17:00', '09:00', 0),
  /Time out must be later/,
);
assert.equal(calendar.formatManilaClock('2026-03-02T01:00:00.000Z'), '9:00 AM');

const nextWorkout = calendar.nextScheduledWorkoutStart(
  'weekly',
  1,
  '18:00:00',
  'Asia/Manila',
  new Date('2026-03-02T09:00:00.000Z'),
);
assert.equal(nextWorkout.toISOString(), '2026-03-02T10:00:00.000Z');
assert.throws(
  () => calendar.nextScheduledWorkoutStart('weekly', null, '18:00', 'Asia/Manila'),
  /missing its weekday/,
);

const migration = fs.readFileSync(path.join(__dirname, '../supabase/014.sql'), 'utf8');
for (const table of ['calendar_events', 'attendance_records', 'event_reminders']) {
  assert.match(migration, new RegExp(`create table public\\.${table}`));
  assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
}
assert.match(migration, /claim_calendar_reminder/);
assert.match(migration, /claim_workout_schedule_reminder/);

console.log('Calendar recurrence, Manila dates, attendance math, and reminder migration passed.');
