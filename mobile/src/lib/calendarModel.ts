import {MANILA_ZONE, manilaDateTime, parseManila} from './automation';

export type EventType = 'Personal' | 'Work' | 'Workout' | 'Reminder';
export type EventRecurrence = 'none' | 'daily' | 'weekly';

export type CalendarEvent = {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  event_type: EventType;
  start_at: string;
  end_at: string;
  all_day: boolean;
  recurrence: EventRecurrence;
  recurrence_until: string | null;
  color: string;
  timezone: string;
  created_at: string;
  updated_at: string;
};

export type WorkoutCalendarSchedule = {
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
  created_at: string;
};

export type CalendarOccurrence = {
  id: string;
  source: 'event' | 'workout';
  title: string;
  eventType: EventType;
  startAt: string;
  endAt: string;
  allDay: boolean;
  color: string;
  description: string;
  event?: CalendarEvent;
  schedule?: WorkoutCalendarSchedule;
};

const colors = {
  Personal: '#A855F7',
  Work: '#3B82F6',
  Workout: '#22C55E',
  Reminder: '#F59E0B',
} satisfies Record<EventType, string>;

export const EVENT_COLORS = Object.entries(colors).map(([label, color]) => ({label, color}));
export const REMINDER_OFFSETS = [5, 10, 15, 30, 60] as const;

export function todayInManila(now = new Date()) {
  return manilaDateTime(now.getTime()).slice(0, 10);
}

export function dateKeyForInstant(value: string | number | Date) {
  const timestamp = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error('Invalid calendar timestamp.');
  return manilaDateTime(timestamp).slice(0, 10);
}

export function addDateDays(dateKey: string, days: number) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export function shiftCalendarDate(dateKey: string, mode: 'month' | 'week' | 'day', amount: number) {
  if (mode === 'day') return addDateDays(dateKey, amount);
  if (mode === 'week') return addDateDays(dateKey, amount * 7);
  const [year, month, day] = dateKey.split('-').map(Number);
  const targetMonth = new Date(Date.UTC(year, month - 1 + amount, 1));
  const lastDay = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0)).getUTCDate();
  return `${targetMonth.getUTCFullYear()}-${String(targetMonth.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

export function monthGridDays(dateKey: string) {
  const [year, month] = dateKey.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const start = addDateDays(`${year}-${String(month).padStart(2, '0')}-01`, -first.getUTCDay());
  return Array.from({length: 42}, (_, index) => addDateDays(start, index));
}

export function monthDateRange(dateKey: string) {
  const [year, month] = dateKey.split('-').map(Number);
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const next = new Date(Date.UTC(year, month, 1));
  const last = addDateDays(`${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`, -1);
  return {first, last};
}

export function eventOccurrenceOnDate(event: CalendarEvent, dateKey: string): CalendarOccurrence | null {
  const baseDate = dateKeyForInstant(event.start_at);
  if (dateKey < baseDate || (event.recurrence_until && dateKey > event.recurrence_until)) return null;
  const duration = Date.parse(event.end_at) - Date.parse(event.start_at);
  if (event.recurrence === 'none') {
    const lastDate = dateKeyForInstant(Date.parse(event.end_at) - 1);
    if (dateKey > lastDate) return null;
  }
  if (event.recurrence === 'weekly') {
    const [year, month, day] = baseDate.split('-').map(Number);
    const [targetYear, targetMonth, targetDay] = dateKey.split('-').map(Number);
    if (new Date(Date.UTC(year, month - 1, day)).getUTCDay()
      !== new Date(Date.UTC(targetYear, targetMonth - 1, targetDay)).getUTCDay()) return null;
  }
  const startAt = event.recurrence === 'none'
    ? event.start_at
    : parseManila(`${dateKey} ${manilaDateTime(Date.parse(event.start_at)).slice(11, 16)}`);
  if (!startAt) return null;
  return {
    id: `${event.id}:${dateKey}`,
    source: 'event',
    title: event.title,
    eventType: event.event_type,
    startAt,
    endAt: new Date(Date.parse(startAt) + duration).toISOString(),
    allDay: event.all_day,
    color: event.color,
    description: event.description,
    event,
  };
}

function zonedParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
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

export function zonedDateTimeToIso(dateKey: string, time: string, timeZone: string) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const [hour, minute] = time.slice(0, 5).split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let timestamp = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const local = zonedParts(new Date(timestamp), timeZone);
    const represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const correction = target - represented;
    timestamp += correction;
    if (correction === 0) break;
  }
  return new Date(timestamp).toISOString();
}

export function workoutOccurrenceOnManilaDate(schedule: WorkoutCalendarSchedule, dateKey: string) {
  if (!schedule.enabled) return null;
  const createdAt = Date.parse(schedule.created_at);
  for (const offset of [-1, 0, 1]) {
    const sourceDate = addDateDays(dateKey, offset);
    if (schedule.frequency === 'weekly') {
      const [year, month, day] = sourceDate.split('-').map(Number);
      if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() !== schedule.weekday) continue;
    }
    const startAt = zonedDateTimeToIso(sourceDate, schedule.scheduled_time, schedule.timezone || MANILA_ZONE);
    if (Date.parse(startAt) < createdAt || dateKeyForInstant(startAt) !== dateKey) continue;
    return {
      id: `${schedule.id}:${dateKey}`,
      source: 'workout' as const,
      title: schedule.routine_name,
      eventType: 'Workout' as const,
      startAt,
      endAt: startAt,
      allDay: false,
      color: colors.Workout,
      description: 'Scheduled home workout',
      schedule,
    };
  }
  return null;
}

export function nextWorkoutOccurrence(schedule: WorkoutCalendarSchedule, after = new Date()) {
  const current = new Date(schedule.next_reminder_at);
  if (!Number.isFinite(current.getTime())) throw new Error('Invalid workout schedule timestamp.');
  if (current > after) return current;

  return nextScheduledWorkoutStart(
    schedule.frequency,
    schedule.weekday,
    schedule.scheduled_time,
    schedule.timezone || MANILA_ZONE,
    after,
  );
}

export function nextScheduledWorkoutStart(
  frequency: 'daily' | 'weekly',
  weekday: number | null,
  scheduledTime: string,
  timeZone: string,
  after = new Date(),
) {
  const local = zonedParts(after, timeZone);
  let localDate = `${local.year}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`;
  if (frequency === 'weekly' && weekday === null) {
    throw new Error('Weekly workout schedule is missing its weekday.');
  }
  for (let offset = 0; offset < 8; offset += 1) {
    const [year, month, day] = localDate.split('-').map(Number);
    const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (frequency === 'daily' || dayOfWeek === weekday) {
      const occurrence = new Date(zonedDateTimeToIso(localDate, scheduledTime, timeZone));
      if (occurrence.getTime() >= after.getTime()) return occurrence;
    }
    localDate = addDateDays(localDate, 1);
  }
  throw new Error('Could not calculate the next workout schedule occurrence.');
}

export function attendanceWorkedMinutes(dateKey: string, timeIn: string, timeOut: string, breakMinutes: number) {
  if (!timeIn || !timeOut) return 0;
  const start = parseManila(`${dateKey} ${timeIn}`);
  const end = parseManila(`${dateKey} ${timeOut}`);
  if (!start || !end || Date.parse(end) < Date.parse(start)) {
    throw new Error('Time out must be later than time in on the selected Manila date.');
  }
  return Math.max(0, Math.floor((Date.parse(end) - Date.parse(start)) / 60000) - breakMinutes);
}

export function formatManilaClock(value: string) {
  const time = manilaDateTime(Date.parse(value)).slice(11, 16);
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${minutes.toString().padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

export function formatManilaDate(value: string) {
  const date = dateKeyForInstant(value);
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
