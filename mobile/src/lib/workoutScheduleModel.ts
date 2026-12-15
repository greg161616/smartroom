export const WORKOUT_WEEKDAYS = [
  {day: 1, label: 'Monday', short: 'Mon'},
  {day: 2, label: 'Tuesday', short: 'Tue'},
  {day: 3, label: 'Wednesday', short: 'Wed'},
  {day: 4, label: 'Thursday', short: 'Thu'},
  {day: 5, label: 'Friday', short: 'Fri'},
  {day: 6, label: 'Saturday', short: 'Sat'},
  {day: 7, label: 'Sunday', short: 'Sun'},
] as const;

export const WORKOUT_FOCUSES = [
  'Chest',
  'Back',
  'Shoulders',
  'Biceps',
  'Triceps',
  'Legs',
  'Abs',
  'Glutes',
  'Full Body',
  'Cardio',
  'Stretching',
] as const;

export type WorkoutSchedule = {
  id: string;
  user_id: string;
  day_of_week: number;
  workout_time: string;
  focus: string[];
  is_rest_day: boolean;
  reminder_enabled: boolean;
  repeat_weekly: boolean;
  created_at: string;
  updated_at: string;
};

export type WorkoutSettings = {
  user_id: string;
  reminders_enabled: boolean;
  vibration_enabled: boolean;
  sound_enabled: boolean;
  snooze_minutes: number;
  preferred_app: string;
  timezone: string;
  updated_at: string;
};

export type WorkoutScheduleSnapshot = {
  schedules: WorkoutSchedule[];
  settings: WorkoutSettings;
  pendingSync: boolean;
  savedAt: string;
};

export function localTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function createWorkoutScheduleId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = Math.floor(Math.random() * 16);
    return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

export function createDefaultWorkoutSchedules(userId: string, time = '18:00'): WorkoutSchedule[] {
  const now = new Date().toISOString();
  return WORKOUT_WEEKDAYS.map(({day}) => ({
    id: createWorkoutScheduleId(),
    user_id: userId,
    day_of_week: day,
    workout_time: time,
    focus: [],
    is_rest_day: true,
    reminder_enabled: false,
    repeat_weekly: true,
    created_at: now,
    updated_at: now,
  }));
}

export function createDefaultWorkoutSettings(userId: string, timezone = localTimezone()): WorkoutSettings {
  return {
    user_id: userId,
    reminders_enabled: true,
    vibration_enabled: true,
    sound_enabled: true,
    snooze_minutes: 10,
    preferred_app: 'homeworkout.homeworkouts.noequipment',
    timezone,
    updated_at: new Date().toISOString(),
  };
}

export function normalizeWorkoutSchedules(value: unknown, userId: string): WorkoutSchedule[] {
  if (!Array.isArray(value)) throw new Error('Saved workout schedules are invalid.');
  const byDay = new Map<number, WorkoutSchedule>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (row.user_id !== userId || !Number.isInteger(row.day_of_week)
      || (row.day_of_week as number) < 1 || (row.day_of_week as number) > 7
      || typeof row.id !== 'string' || typeof row.workout_time !== 'string'
      || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(row.workout_time)
      || !Array.isArray(row.focus) || !row.focus.every(value => typeof value === 'string')
      || typeof row.is_rest_day !== 'boolean'
      || typeof row.reminder_enabled !== 'boolean'
      || typeof row.repeat_weekly !== 'boolean') {
      continue;
    }
    const restDay = row.is_rest_day;
    byDay.set(row.day_of_week as number, {
      id: row.id,
      user_id: userId,
      day_of_week: row.day_of_week as number,
      workout_time: row.workout_time.slice(0, 5),
      focus: restDay
        ? []
        : [...new Set((row.focus as string[]).map(value => value.trim()).filter(Boolean))],
      is_rest_day: restDay,
      reminder_enabled: !restDay && row.reminder_enabled,
      repeat_weekly: row.repeat_weekly,
      created_at: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
      updated_at: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
    });
  }
  const defaults = createDefaultWorkoutSchedules(userId);
  return defaults.map(schedule => byDay.get(schedule.day_of_week) ?? schedule);
}

export function normalizeWorkoutSettings(value: unknown, userId: string): WorkoutSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return createDefaultWorkoutSettings(userId);
  }
  const row = value as Record<string, unknown>;
  if (row.user_id !== userId) return createDefaultWorkoutSettings(userId);
  const snooze = Number(row.snooze_minutes);
  return {
    user_id: userId,
    reminders_enabled: row.reminders_enabled === true,
    vibration_enabled: row.vibration_enabled !== false,
    sound_enabled: row.sound_enabled !== false,
    snooze_minutes: [5, 10, 15, 30].includes(snooze) ? snooze : 10,
    preferred_app: typeof row.preferred_app === 'string' && row.preferred_app
      ? row.preferred_app
      : 'homeworkout.homeworkouts.noequipment',
    timezone: typeof row.timezone === 'string' && row.timezone ? row.timezone : localTimezone(),
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
  };
}

export function parseWorkoutTime(value: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error('Workout time must use HH:MM.');
  }
  const [hour, minute] = value.split(':').map(Number);
  return {hour, minute};
}

export function formatWorkoutTime(value: string, locale?: string) {
  const {hour, minute} = parseWorkoutTime(value);
  const date = new Date(2000, 0, 1, hour, minute);
  return new Intl.DateTimeFormat(locale, {hour: 'numeric', minute: '2-digit'}).format(date);
}

export function timeFrom12Hour(hour: number, minute: number, period: 'AM' | 'PM') {
  if (!Number.isInteger(hour) || hour < 1 || hour > 12
    || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error('Choose a valid hour and minute.');
  }
  const hour24 = period === 'AM'
    ? (hour === 12 ? 0 : hour)
    : (hour === 12 ? 12 : hour + 12);
  return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function timeTo12Hour(value: string) {
  const {hour, minute} = parseWorkoutTime(value);
  return {
    hour: hour % 12 || 12,
    minute,
    period: (hour >= 12 ? 'PM' : 'AM') as 'AM' | 'PM',
  };
}

export function isoWeekday(date: Date) {
  return date.getDay() === 0 ? 7 : date.getDay();
}

export function notificationWeekday(isoDay: number) {
  if (!Number.isInteger(isoDay) || isoDay < 1 || isoDay > 7) {
    throw new Error('Workout weekday must be between Monday and Sunday.');
  }
  return isoDay === 7 ? 1 : isoDay + 1;
}

export function getNextWorkoutStart(schedules: WorkoutSchedule[], now = new Date()) {
  for (let offset = 0; offset < 8; offset += 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const schedule = schedules.find(item => item.day_of_week === isoWeekday(date));
    if (!schedule || schedule.is_rest_day || !schedule.focus.length || !schedule.repeat_weekly) continue;
    const {hour, minute} = parseWorkoutTime(schedule.workout_time);
    date.setHours(hour, minute, 0, 0);
    if (date.getTime() > now.getTime()) return {schedule, date};
  }
  return null;
}

export function formatCountdown(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const padded = (value: number) => String(value).padStart(2, '0');
  return days > 0
    ? `${days}d ${padded(hours)}:${padded(minutes)}:${padded(seconds)}`
    : `${padded(hours)}:${padded(minutes)}:${padded(seconds)}`;
}

export function updateWorkoutScheduleDay(
  current: WorkoutSchedule[],
  day: number,
  changes: Partial<Omit<WorkoutSchedule, 'id' | 'user_id' | 'day_of_week' | 'created_at'>>,
) {
  return current.map(schedule => schedule.day_of_week === day
    ? {
      ...schedule,
      ...changes,
      focus: changes.is_rest_day
        ? []
        : [...new Set((changes.focus ?? schedule.focus).map(item => item.trim()).filter(Boolean))],
      reminder_enabled: changes.is_rest_day
        ? false
        : changes.reminder_enabled ?? schedule.reminder_enabled,
      updated_at: new Date().toISOString(),
    }
    : schedule);
}

export function applyTimeToWorkoutDays(schedules: WorkoutSchedule[], time: string) {
  parseWorkoutTime(time);
  return schedules.map(schedule => schedule.is_rest_day
    ? schedule
    : {...schedule, workout_time: time, updated_at: new Date().toISOString()});
}

export function workoutScheduleFingerprint(schedule: WorkoutSchedule, settings: WorkoutSettings) {
  return JSON.stringify({
    day: schedule.day_of_week,
    time: schedule.workout_time,
    focus: schedule.focus,
    sound: settings.sound_enabled,
    vibration: settings.vibration_enabled,
    snooze: settings.snooze_minutes,
    timezone: settings.timezone,
  });
}

export function isWorkoutReminderEnabled(schedule: WorkoutSchedule, settings: WorkoutSettings) {
  return settings.reminders_enabled
    && schedule.reminder_enabled
    && !schedule.is_rest_day
    && schedule.focus.length > 0
    && schedule.repeat_weekly;
}

export function workoutSnoozeDelayMilliseconds(settings: WorkoutSettings) {
  return settings.snooze_minutes * 60_000;
}

export type ExistingWorkoutNotification = {
  identifier: string;
  data?: Record<string, unknown>;
};

export type WorkoutNotificationPlan = {
  cancelIdentifiers: string[];
  keepReminderBySchedule: Record<string, string>;
  keepSnoozeBySchedule: Record<string, string>;
  schedulesToCreate: WorkoutSchedule[];
};

export function buildWorkoutNotificationPlan(
  userId: string,
  schedules: WorkoutSchedule[],
  settings: WorkoutSettings,
  permissionGranted: boolean,
  existing: ExistingWorkoutNotification[],
): WorkoutNotificationPlan {
  const owned = existing.filter(notification => {
    const data = notification.data;
    return data?.userId === userId
      && (data.kind === 'workout_reminder' || data.kind === 'workout_snooze');
  });
  const desired = schedules.filter(schedule => permissionGranted && isWorkoutReminderEnabled(schedule, settings));
  const desiredById = new Map(desired.map(schedule => [schedule.id, schedule]));
  const cancel = new Set<string>();
  const reminders = new Map<string, ExistingWorkoutNotification[]>();
  const snoozes = new Map<string, ExistingWorkoutNotification[]>();
  const keepReminderBySchedule: Record<string, string> = {};
  const keepSnoozeBySchedule: Record<string, string> = {};
  const schedulesToCreate: WorkoutSchedule[] = [];

  for (const notification of owned) {
    const data = notification.data;
    const scheduleId = typeof data?.scheduleId === 'string' ? data.scheduleId : '';
    const schedule = desiredById.get(scheduleId);
    if (!schedule) {
      cancel.add(notification.identifier);
      continue;
    }
    const map = data?.kind === 'workout_snooze' ? snoozes : reminders;
    const rows = map.get(scheduleId) ?? [];
    rows.push(notification);
    map.set(scheduleId, rows);
  }

  for (const schedule of desired) {
    const fingerprint = workoutScheduleFingerprint(schedule, settings);
    const scheduledReminders = reminders.get(schedule.id) ?? [];
    const matchingReminder = scheduledReminders.filter(item => item.data?.fingerprint === fingerprint);
    if (matchingReminder.length) {
      keepReminderBySchedule[schedule.id] = matchingReminder[0].identifier;
    } else {
      schedulesToCreate.push(schedule);
    }
    for (const notification of scheduledReminders) {
      if (notification.identifier !== keepReminderBySchedule[schedule.id]) {
        cancel.add(notification.identifier);
      }
    }

    const scheduledSnoozes = snoozes.get(schedule.id) ?? [];
    const matchingSnooze = scheduledSnoozes.filter(item => item.data?.fingerprint === fingerprint);
    if (matchingSnooze.length) {
      keepSnoozeBySchedule[schedule.id] = matchingSnooze[0].identifier;
    }
    for (const notification of scheduledSnoozes) {
      if (notification.identifier !== keepSnoozeBySchedule[schedule.id]) {
        cancel.add(notification.identifier);
      }
    }
  }

  return {
    cancelIdentifiers: [...cancel],
    keepReminderBySchedule,
    keepSnoozeBySchedule,
    schedulesToCreate,
  };
}
