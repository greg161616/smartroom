import {createClient} from 'npm:@supabase/supabase-js@2';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const timezone = 'Asia/Manila';

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {persistSession: false, autoRefreshToken: false},
});

type EventRow = {
  id: string;
  owner_id: string;
  title: string;
  start_at: string;
  end_at: string;
  recurrence: 'none' | 'daily' | 'weekly';
  recurrence_until: string | null;
};

type ReminderRow = {
  id: string;
  owner_id: string;
  event_id: string;
  offset_minutes: number;
  enabled: boolean;
  last_notified_occurrence: string | null;
};

type WorkoutRow = {
  id: string;
  owner_id: string;
  plan_id: string | null;
  routine_name: string;
  frequency: 'daily' | 'weekly';
  weekday: number | null;
  scheduled_time: string;
  timezone: string;
  enabled: boolean;
  reminder_enabled: boolean;
  reminder_offset_minutes: number;
  browser_notifications: boolean;
  next_reminder_at: string;
};

type PreferenceRow = {
  user_id: string;
  attendance_weekdays: number[];
  time_in_reminder_time: string | null;
  time_out_reminder_time: string | null;
  missing_attendance_reminder_time: string | null;
  salary_cutoff_enabled: boolean;
  salary_lead_days: number;
  salary_reminder_time: string;
  timezone: string;
};

function assertError(error: {message: string} | null) {
  if (error) throw new Error(error.message);
}

function localParts(instant: Date, zone = timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function dateKey(instant: Date, zone = timezone) {
  const p = localParts(instant, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function addDays(date: string, days: number) {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
}

function zonedIso(date: string, time: string, zone = timezone) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.slice(0, 5).split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let timestamp = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const local = localParts(new Date(timestamp), zone);
    const represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const correction = target - represented;
    timestamp += correction;
    if (correction === 0) break;
  }
  return new Date(timestamp);
}

function eventStart(event: EventRow, date: string) {
  const baseDate = dateKey(new Date(event.start_at));
  if (date < baseDate || (event.recurrence_until && date > event.recurrence_until)) return null;
  if (event.recurrence === 'none') return date === baseDate ? new Date(event.start_at) : null;
  if (event.recurrence === 'weekly') {
    const [year, month, day] = baseDate.split('-').map(Number);
    const [targetYear, targetMonth, targetDay] = date.split('-').map(Number);
    if (new Date(Date.UTC(year, month - 1, day)).getUTCDay()
      !== new Date(Date.UTC(targetYear, targetMonth - 1, targetDay)).getUTCDay()) return null;
  }
  return zonedIso(date, new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(event.start_at)));
}

async function enqueue(input: {
  ownerId: string;
  sourceType: string;
  sourceId?: string | null;
  occurrence?: string | null;
  dedupeKey: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}) {
  const {error} = await supabase.rpc('enqueue_system_notification', {
    p_owner_id: input.ownerId,
    p_source_type: input.sourceType,
    p_source_id: input.sourceId ?? null,
    p_occurrence: input.occurrence ?? null,
    p_dedupe_key: input.dedupeKey,
    p_title: input.title,
    p_body: input.body,
    p_data: input.data ?? {},
  });
  assertError(error);
}

async function processEvents(now: Date) {
  const {data: reminders, error: reminderError} = await supabase
    .from('event_reminders')
    .select('id,owner_id,event_id,offset_minutes,enabled,last_notified_occurrence')
    .eq('enabled', true)
    .limit(2000);
  assertError(reminderError);
  const rows = (reminders ?? []) as ReminderRow[];
  if (!rows.length) return;

  const eventIds = [...new Set(rows.map(row => row.event_id))];
  const {data: eventsData, error: eventError} = await supabase
    .from('calendar_events')
    .select('id,owner_id,title,start_at,end_at,recurrence,recurrence_until')
    .in('id', eventIds)
    .limit(2000);
  assertError(eventError);
  const events = new Map(((eventsData ?? []) as EventRow[]).map(event => [event.id, event]));
  const today = dateKey(now);

  for (const reminder of rows) {
    const event = events.get(reminder.event_id);
    if (!event || event.owner_id !== reminder.owner_id) continue;
    const duration = Date.parse(event.end_at) - Date.parse(event.start_at);
    for (let offset = 0; offset <= 8; offset += 1) {
      const start = eventStart(event, addDays(today, offset));
      if (!start) continue;
      const startMs = start.getTime();
      const notifyMs = startMs - reminder.offset_minutes * 60_000;
      if (now.getTime() < notifyMs || now.getTime() >= startMs) continue;
      const occurrence = start.toISOString();
      if (reminder.last_notified_occurrence === occurrence) break;
      await enqueue({
        ownerId: reminder.owner_id,
        sourceType: 'calendar_event',
        sourceId: reminder.id,
        occurrence,
        dedupeKey: `event:${reminder.id}:${occurrence}`,
        title: event.title,
        body: `Starts in ${reminder.offset_minutes} minute${reminder.offset_minutes === 1 ? '' : 's'}.`,
        data: {path: '/calendar', browser_notifications: true, end_at: new Date(startMs + duration).toISOString()},
      });
      break;
    }
  }
}

function nextWorkoutStart(schedule: WorkoutRow, after: Date) {
  const zone = schedule.timezone || timezone;
  const current = localParts(after, zone);
  let date = `${current.year}-${String(current.month).padStart(2, '0')}-${String(current.day).padStart(2, '0')}`;
  if (schedule.frequency === 'weekly' && schedule.weekday === null) {
    throw new Error(`Workout schedule ${schedule.id} is missing its weekday.`);
  }
  for (let offset = 0; offset < 8; offset += 1) {
    const [year, month, day] = date.split('-').map(Number);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (schedule.frequency === 'daily' || weekday === schedule.weekday) {
      const occurrence = zonedIso(date, schedule.scheduled_time, zone);
      if (occurrence.getTime() >= after.getTime()) return occurrence;
    }
    date = addDays(date, 1);
  }
  throw new Error(`Could not calculate next workout time for ${schedule.id}.`);
}

async function processWorkouts(now: Date) {
  const {data, error} = await supabase.from('workout_schedules')
    .select('id,owner_id,plan_id,routine_name,frequency,weekday,scheduled_time,timezone,enabled,reminder_enabled,reminder_offset_minutes,browser_notifications,next_reminder_at')
    .eq('enabled', true).eq('reminder_enabled', true).limit(2000);
  assertError(error);

  for (const schedule of (data ?? []) as WorkoutRow[]) {
    const start = new Date(schedule.next_reminder_at);
    if (!Number.isFinite(start.getTime())) continue;
    const startMs = start.getTime();
    const notifyMs = startMs - schedule.reminder_offset_minutes * 60_000;
    const due = now.getTime() >= notifyMs
      && (schedule.reminder_offset_minutes === 0
        ? now.getTime() < startMs + 5 * 60_000
        : now.getTime() < startMs);
    if (due) {
      await enqueue({
        ownerId: schedule.owner_id,
        sourceType: 'workout',
        sourceId: schedule.id,
        occurrence: start.toISOString(),
        dedupeKey: `workout:${schedule.id}:${start.toISOString()}`,
        title: schedule.routine_name,
        body: schedule.reminder_offset_minutes
          ? `Workout starts in ${schedule.reminder_offset_minutes} minutes.`
          : 'Your scheduled workout starts now.',
        data: {
          path: '/calendar',
          section: 'workout',
          routine_id: schedule.plan_id,
          routine_name: schedule.routine_name,
          browser_notifications: schedule.browser_notifications,
        },
      });
    }
    if (now.getTime() >= startMs + 60_000) {
      const next = nextWorkoutStart(schedule, new Date(startMs + 1000));
      const {error: updateError} = await supabase.from('workout_schedules')
        .update({next_reminder_at: next.toISOString()})
        .eq('id', schedule.id)
        .eq('owner_id', schedule.owner_id)
        .eq('next_reminder_at', schedule.next_reminder_at);
      assertError(updateError);
    }
  }
}

function cutoffForDate(frequency: string, date: string, anchor?: string | null) {
  const [year, month, day] = date.split('-').map(Number);
  if (frequency === 'weekly') {
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const start = addDays(date, -((weekday + 6) % 7));
    return {start, end: addDays(start, 6)};
  }
  if (frequency === 'biweekly') {
    if (!anchor) throw new Error('Biweekly salary setting is missing its cutoff anchor.');
    const [anchorYear, anchorMonth, anchorDay] = anchor.split('-').map(Number);
    const cycle = Math.floor((Date.UTC(year, month - 1, day) - Date.UTC(anchorYear, anchorMonth - 1, anchorDay)) / 86_400_000 / 14);
    const start = addDays(anchor, cycle * 14);
    return {start, end: addDays(start, 13)};
  }
  if (frequency === 'semi_monthly') {
    if (day <= 15) return {start: `${date.slice(0, 7)}-01`, end: `${date.slice(0, 7)}-15`};
    const nextMonth = new Date(Date.UTC(year, month, 1));
    const last = new Date(Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0));
    return {start: `${date.slice(0, 7)}-16`, end: last.toISOString().slice(0, 10)};
  }
  const first = `${date.slice(0, 7)}-01`;
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return {start: first, end: last};
}

function nextCutoff(cutoff: {start: string; end: string}, frequency: string) {
  if (frequency === 'weekly') return cutoffForDate(frequency, addDays(cutoff.end, 1));
  if (frequency === 'biweekly') return {start: addDays(cutoff.end, 1), end: addDays(cutoff.end, 14)};
  if (frequency === 'semi_monthly') {
    if (cutoff.end.slice(8) === '15') {
      const [year, month] = cutoff.end.slice(0, 7).split('-').map(Number);
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return {start: addDays(cutoff.end, 1), end: `${cutoff.end.slice(0, 7)}-${String(lastDay).padStart(2, '0')}`};
    }
    const nextDate = addDays(cutoff.end, 1);
    return cutoffForDate(frequency, nextDate);
  }
  return cutoffForDate(frequency, addDays(cutoff.end, 1));
}

function formatAmount(value: string | number, currency: string) {
  const amount = Number(value);
  return Number.isFinite(amount) ? `${currency} ${amount.toFixed(2)}` : `${currency} ${value}`;
}

async function processSalary(preferences: PreferenceRow[], now: Date) {
  const enabled = preferences.filter(item => item.salary_cutoff_enabled);
  if (!enabled.length) return;
  const {data: settingsData, error: settingsError} = await supabase.from('salary_settings')
    .select('owner_id,cutoff_frequency,cutoff_anchor,currency_code')
    .in('owner_id', enabled.map(item => item.user_id));
  assertError(settingsError);
  const settings = new Map((settingsData ?? []).map((item: {
    owner_id: string; cutoff_frequency: string; cutoff_anchor: string | null; currency_code: string;
  }) => [item.owner_id, item]));
  const today = dateKey(now);

  for (const pref of enabled) {
    const setting = settings.get(pref.user_id);
    if (!setting) continue;
    let cutoff = cutoffForDate(setting.cutoff_frequency, today, setting.cutoff_anchor);
    let notifyAt = zonedIso(addDays(cutoff.end, -pref.salary_lead_days), pref.salary_reminder_time, pref.timezone);
    for (let attempt = 0; attempt < 12 && notifyAt.getTime() < now.getTime() - 60_000; attempt += 1) {
      cutoff = nextCutoff(cutoff, setting.cutoff_frequency);
      notifyAt = zonedIso(addDays(cutoff.end, -pref.salary_lead_days), pref.salary_reminder_time, pref.timezone);
    }
    if (notifyAt.getTime() > now.getTime() + 60_000 || notifyAt.getTime() < now.getTime() - 60_000) continue;
    const periodResult = await supabase.from('salary_periods')
      .select('net_pay,is_estimate')
      .eq('owner_id', pref.user_id)
      .eq('start_date', cutoff.start)
      .eq('end_date', cutoff.end)
      .limit(1)
      .maybeSingle();
    assertError(periodResult.error);
    const period = periodResult.data as {net_pay: string | number; is_estimate: boolean} | null;
    const amountText = period
      ? ` Estimated net pay: ${formatAmount(period.net_pay, setting.currency_code)}${period.is_estimate ? ' (estimate).' : '.'}`
      : '';
    await enqueue({
      ownerId: pref.user_id,
      sourceType: 'salary',
      dedupeKey: `salary:${pref.user_id}:${cutoff.start}:${cutoff.end}`,
      title: 'Salary cutoff reminder',
      body: `Your salary cutoff ends ${cutoff.end}.${amountText}`,
      data: {path: '/calendar', section: 'salary', start_date: cutoff.start, end_date: cutoff.end},
    });
  }
}

async function processAttendance(preferences: PreferenceRow[], now: Date) {
  const local = localParts(now);
  const today = dateKey(now);
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const currentMinutes = local.hour * 60 + local.minute;
  const due = (time: string | null) => {
    if (!time) return false;
    const [hour, minute] = time.split(':').map(Number);
    const target = hour * 60 + minute;
    return currentMinutes >= target && currentMinutes <= target + 5;
  };
  for (const pref of preferences) {
    if (!pref.attendance_weekdays.includes(weekday)) continue;
    const {data: record, error} = await supabase.from('attendance_records')
      .select('status,time_in,time_out')
      .eq('owner_id', pref.user_id)
      .eq('work_date', today)
      .maybeSingle();
    assertError(error);
    const recordData = record as {status: string; time_in: string | null; time_out: string | null} | null;
    if (due(pref.time_in_reminder_time)
      && (!recordData || (!['absent', 'leave', 'rest_day'].includes(recordData.status) && !recordData.time_in))) {
      await enqueue({
        ownerId: pref.user_id,
        sourceType: 'attendance',
        dedupeKey: `attendance:${pref.user_id}:${today}:time-in`,
        title: 'Time-in reminder',
        body: 'Remember to record your attendance. SmartRoom will not change attendance automatically.',
        data: {path: '/calendar', section: 'attendance'},
      });
    }
    if (due(pref.time_out_reminder_time) && recordData?.time_in
      && !recordData.time_out && !['absent', 'leave', 'rest_day'].includes(recordData.status)) {
      await enqueue({
        ownerId: pref.user_id,
        sourceType: 'attendance',
        dedupeKey: `attendance:${pref.user_id}:${today}:time-out`,
        title: 'Time-out reminder',
        body: 'Remember to record your time out. SmartRoom will not change attendance automatically.',
        data: {path: '/calendar', section: 'attendance'},
      });
    }
    if (due(pref.missing_attendance_reminder_time) && !recordData) {
      await enqueue({
        ownerId: pref.user_id,
        sourceType: 'attendance',
        dedupeKey: `attendance:${pref.user_id}:${today}:missing`,
        title: 'Attendance record missing',
        body: 'No attendance record was found for today. Please review it in Calendar.',
        data: {path: '/calendar', section: 'attendance'},
      });
    }
  }
}

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response('Method not allowed', {status: 405});
  if (request.headers.get('authorization') !== `Bearer ${serviceRoleKey}`) {
    return new Response('Unauthorized', {status: 401});
  }

  try {
    const now = new Date();
    const {error: autoError} = await supabase.rpc('process_due_automations', {
      p_now: now.toISOString(),
      p_limit: 200,
    });
    assertError(autoError);
    const {data: preferencesData, error: preferenceError} = await supabase
      .from('notification_preferences')
      .select('user_id,attendance_weekdays,time_in_reminder_time,time_out_reminder_time,missing_attendance_reminder_time,salary_cutoff_enabled,salary_lead_days,salary_reminder_time,timezone')
      .limit(2000);
    assertError(preferenceError);
    const preferences = (preferencesData ?? []) as PreferenceRow[];
    await processEvents(now);
    await processWorkouts(now);
    await processAttendance(preferences, now);
    await processSalary(preferences, now);
    return Response.json({processed_at: now.toISOString()});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Automation processing failed:', message);
    return Response.json({error: message}, {status: 500});
  }
});
