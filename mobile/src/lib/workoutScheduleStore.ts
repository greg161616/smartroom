import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from './supabase';
import {
  createDefaultWorkoutSchedules,
  createDefaultWorkoutSettings,
  getNextWorkoutStart,
  localTimezone,
  normalizeWorkoutSchedules,
  normalizeWorkoutSettings,
  type WorkoutSchedule,
  type WorkoutScheduleSnapshot,
  type WorkoutSettings,
} from './workoutScheduleModel';

const CACHE_VERSION = 1;
const CACHE_PREFIX = 'smartroom-workout-schedule-v1:';
const locks = new Map<string, Promise<void>>();
const cacheListeners = new Set<(userId: string, snapshot: WorkoutScheduleSnapshot) => void>();
const syncStatusListeners = new Set<(userId: string, message: string | null) => void>();
const syncStatuses = new Map<string, string>();

function emitSyncStatus(userId: string, message: string | null) {
  if (message) syncStatuses.set(userId, message);
  else syncStatuses.delete(userId);
  for (const listener of syncStatusListeners) listener(userId, message);
}

function cacheKey(userId: string) {
  return `${CACHE_PREFIX}${userId}`;
}

async function withUserLock<T>(userId: string, operation: () => Promise<T>): Promise<T> {
  const previous = locks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  locks.set(userId, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (locks.get(userId) === current) locks.delete(userId);
  }
}

function defaultSnapshot(userId: string): WorkoutScheduleSnapshot {
  const timezone = localTimezone();
  return {
    schedules: createDefaultWorkoutSchedules(userId),
    settings: createDefaultWorkoutSettings(userId, timezone),
    pendingSync: false,
    savedAt: new Date().toISOString(),
  };
}

function parseSnapshot(value: unknown, userId: string): WorkoutScheduleSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Saved workout schedule data is invalid.');
  }
  const row = value as Record<string, unknown>;
  if (row.version !== CACHE_VERSION || typeof row.pendingSync !== 'boolean') {
    throw new Error('Saved workout schedule data is invalid.');
  }
  return {
    schedules: normalizeWorkoutSchedules(row.schedules, userId),
    settings: normalizeWorkoutSettings(row.settings, userId),
    pendingSync: row.pendingSync,
    savedAt: typeof row.savedAt === 'string' ? row.savedAt : new Date().toISOString(),
  };
}

async function readUnlocked(userId: string): Promise<WorkoutScheduleSnapshot | null> {
  const raw = await AsyncStorage.getItem(cacheKey(userId));
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Saved workout schedule data could not be decoded.');
  }
  return parseSnapshot(parsed, userId);
}

async function writeUnlocked(userId: string, snapshot: WorkoutScheduleSnapshot) {
  await AsyncStorage.setItem(cacheKey(userId), JSON.stringify({
    version: CACHE_VERSION,
    schedules: snapshot.schedules,
    settings: snapshot.settings,
    pendingSync: snapshot.pendingSync,
    savedAt: snapshot.savedAt,
  }));
  for (const listener of cacheListeners) listener(userId, snapshot);
}

export function subscribeWorkoutScheduleCache(listener: (userId: string, snapshot: WorkoutScheduleSnapshot) => void) {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

export function subscribeWorkoutScheduleSyncStatus(
  listener: (userId: string, message: string | null) => void,
  userId?: string,
) {
  syncStatusListeners.add(listener);
  if (userId) {
    void Promise.resolve().then(() => listener(userId, syncStatuses.get(userId) ?? null));
  }
  return () => {
    syncStatusListeners.delete(listener);
  };
}

export async function readWorkoutScheduleCache(userId: string) {
  return withUserLock(userId, () => readUnlocked(userId));
}

export async function getOrCreateWorkoutScheduleCache(userId: string) {
  return withUserLock(userId, async () => {
    const saved = await readUnlocked(userId);
    if (saved) return saved;
    const initial = defaultSnapshot(userId);
    await writeUnlocked(userId, initial);
    return initial;
  });
}

export async function saveWorkoutScheduleCache(
  userId: string,
  schedules: WorkoutSchedule[],
  settings: WorkoutSettings,
  pendingSync = true,
) {
  return withUserLock(userId, async () => {
    const snapshot: WorkoutScheduleSnapshot = {
      schedules: normalizeWorkoutSchedules(schedules, userId),
      settings: normalizeWorkoutSettings(settings, userId),
      pendingSync,
      savedAt: new Date().toISOString(),
    };
    await writeUnlocked(userId, snapshot);
    return snapshot;
  });
}

function toDatabaseSchedule(schedule: WorkoutSchedule, settings: WorkoutSettings) {
  const next = getNextWorkoutStart([schedule], new Date());
  const legacyFocus = schedule.is_rest_day ? 'Rest Day' : schedule.focus.join(' & ') || 'Workout';
  return {
    ...schedule,
    owner_id: schedule.user_id,
    routine_name: legacyFocus,
    frequency: 'weekly',
    weekday: schedule.day_of_week === 7 ? 0 : schedule.day_of_week,
    scheduled_time: schedule.workout_time,
    timezone: settings.timezone,
    enabled: !schedule.is_rest_day && schedule.focus.length > 0 && schedule.repeat_weekly,
    browser_notifications: schedule.reminder_enabled && settings.reminders_enabled,
    reminder_offset_minutes: 0,
    next_reminder_at: next?.date.toISOString() ?? new Date().toISOString(),
  };
}

async function upsertSnapshot(userId: string, snapshot: WorkoutScheduleSnapshot) {
  const scheduleRows = snapshot.schedules.map(schedule => toDatabaseSchedule(schedule, snapshot.settings));
  const {error: scheduleError} = await supabase.from('workout_schedules')
    .upsert(scheduleRows, {onConflict: 'user_id,day_of_week'});
  if (scheduleError) throw scheduleError;

  const {error: settingsError} = await supabase.from('workout_settings')
    .upsert(snapshot.settings, {onConflict: 'user_id'});
  if (settingsError) throw settingsError;
}

async function fetchRemoteSnapshot(userId: string): Promise<WorkoutScheduleSnapshot> {
  const [scheduleResult, settingsResult] = await Promise.all([
    supabase.from('workout_schedules')
      .select('id,user_id,day_of_week,workout_time,focus,is_rest_day,reminder_enabled,repeat_weekly,created_at,updated_at')
      .eq('user_id', userId)
      .order('day_of_week', {ascending: true}),
    supabase.from('workout_settings')
      .select('user_id,reminders_enabled,vibration_enabled,sound_enabled,snooze_minutes,preferred_app,timezone,updated_at')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);
  if (scheduleResult.error) throw scheduleResult.error;
  if (settingsResult.error) throw settingsResult.error;
  const settings = normalizeWorkoutSettings(settingsResult.data, userId);
  return {
    schedules: scheduleResult.data?.length
      ? normalizeWorkoutSchedules(scheduleResult.data, userId)
      : createDefaultWorkoutSchedules(userId),
    settings,
    pendingSync: false,
    savedAt: new Date().toISOString(),
  };
}

export async function syncWorkoutScheduleCache(userId: string): Promise<WorkoutScheduleSnapshot> {
  try {
    const snapshot = await withUserLock(userId, async () => {
      const local = await readUnlocked(userId);
      if (local?.pendingSync) {
        await upsertSnapshot(userId, local);
        const synced = {...local, pendingSync: false, savedAt: new Date().toISOString()};
        await writeUnlocked(userId, synced);
        return synced;
      }
      const remote = await fetchRemoteSnapshot(userId);
      await writeUnlocked(userId, remote);
      return remote;
    });
    emitSyncStatus(userId, null);
    return snapshot;
  } catch (error) {
    emitSyncStatus(userId, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

export function updateWorkoutSettings(
  settings: WorkoutSettings,
  changes: Partial<Omit<WorkoutSettings, 'user_id'>>,
) {
  return {
    ...settings,
    ...changes,
    updated_at: new Date().toISOString(),
  };
}
