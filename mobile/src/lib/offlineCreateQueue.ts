import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from './supabase';

export type OfflineCreateKind =
  | 'note'
  | 'calendar_event'
  | 'event_reminder'
  | 'workout_session'
  | 'workout_set';

type OfflineCreate = {
  id: string;
  kind: OfflineCreateKind;
  ownerId: string;
  payload: Record<string, unknown>;
  revision: number;
};

const queueLocks = new Map<string, Promise<void>>();
const syncListeners = new Set<(ownerId: string) => void>();

export function createOfflineId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = Math.floor(Math.random() * 16);
    return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function storageKey(userId: string, ownerId: string) {
  return `smartroom-offline-creates-v1:${userId}:${ownerId}`;
}

async function withQueueLock<T>(key: string, callback: () => Promise<T>): Promise<T> {
  const previous = queueLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  queueLocks.set(key, current);
  await previous;
  try {
    return await callback();
  } finally {
    release();
    if (queueLocks.get(key) === current) queueLocks.delete(key);
  }
}

async function readQueue(key: string): Promise<OfflineCreate[]> {
  const serialized = await AsyncStorage.getItem(key);
  if (!serialized) return [];
  const parsed: unknown = JSON.parse(serialized);
  if (!Array.isArray(parsed)) throw new Error('Saved offline changes are invalid.');
  return parsed as OfflineCreate[];
}

async function writeQueue(key: string, queue: OfflineCreate[]) {
  if (queue.length) {
    await AsyncStorage.setItem(key, JSON.stringify(queue));
  } else {
    await AsyncStorage.removeItem(key);
  }
}

function operationKey(kind: OfflineCreateKind, payload: Record<string, unknown>) {
  const id = typeof payload.id === 'string' ? payload.id : null;
  const eventId = typeof payload.event_id === 'string' ? payload.event_id : null;
  const key = kind === 'event_reminder' ? eventId : id;
  if (!key) throw new Error(`Offline ${kind} change is missing its id.`);
  return `${kind}:${key}`;
}

export async function enqueueOfflineCreate(
  userId: string,
  ownerId: string,
  kind: OfflineCreateKind,
  payload: Record<string, unknown>,
) {
  await enqueueOfflineCreates(userId, ownerId, [{kind, payload}]);
}

export async function enqueueOfflineCreates(
  userId: string,
  ownerId: string,
  changes: {kind: OfflineCreateKind; payload: Record<string, unknown>}[],
) {
  if (!userId || !ownerId) throw new Error('A signed-in workspace is required to save offline changes.');
  const key = storageKey(userId, ownerId);
  if (!changes.length) return;
  const operations = changes.map(change => ({
    id: operationKey(change.kind, change.payload),
    kind: change.kind,
    payload: change.payload,
  }));
  await withQueueLock(key, async () => {
    const queue = await readQueue(key);
    let nextQueue = [...queue];
    for (const change of operations) {
      const existing = nextQueue.find(item => item.id === change.id);
      const revision = Math.max(Date.now(), (existing?.revision ?? 0) + 1);
      const operation: OfflineCreate = {...change, ownerId, revision};
      if (existing) {
        nextQueue = nextQueue.map(item => item.id === change.id ? operation : item);
      } else {
        nextQueue.push(operation);
      }
    }
    await writeQueue(key, nextQueue);
  });
}

export async function hasPendingOfflineCreate(
  userId: string,
  ownerId: string,
  kind: OfflineCreateKind,
  id: string,
) {
  const key = storageKey(userId, ownerId);
  return withQueueLock(key, async () => (await readQueue(key)).some(item => item.id === `${kind}:${id}`));
}

export async function hasPendingWorkoutSessionChanges(userId: string, ownerId: string, sessionId: string) {
  const key = storageKey(userId, ownerId);
  return withQueueLock(key, async () => (await readQueue(key)).some(item =>
    item.kind === 'workout_session' && item.payload.id === sessionId
    || item.kind === 'workout_set' && item.payload.session_id === sessionId,
  ));
}

async function applyOfflineCreate(operation: OfflineCreate) {
  let result: {error: {message: string} | null};
  switch (operation.kind) {
    case 'note':
      result = await supabase.from('notes').upsert(operation.payload, {onConflict: 'id'});
      break;
    case 'calendar_event':
      result = await supabase.from('calendar_events').upsert(operation.payload, {onConflict: 'id'});
      break;
    case 'event_reminder':
      result = await supabase.from('event_reminders').upsert(operation.payload, {onConflict: 'event_id'});
      break;
    case 'workout_session':
      result = await supabase.from('workout_sessions').upsert(operation.payload, {onConflict: 'id'});
      break;
    case 'workout_set': {
      const payload = {...operation.payload};
      if (typeof payload.exercise_id !== 'string' && typeof payload.exercise_slug === 'string') {
        const {data, error} = await supabase.from('exercises').select('id')
          .eq('slug', payload.exercise_slug).single();
        if (error) throw error;
        if (!data?.id) throw new Error(`Exercise "${payload.exercise_slug}" is not available on the server.`);
        payload.exercise_id = data.id;
        delete payload.exercise_slug;
      }
      if (typeof payload.exercise_id !== 'string') {
        throw new Error('Offline workout progress is missing its exercise id.');
      }
      result = await supabase.from('workout_sets').upsert(payload, {onConflict: 'id', ignoreDuplicates: true});
      break;
    }
  }
  if (result.error) throw result.error;
}

export async function flushOfflineCreates(userId: string, ownerId: string) {
  if (!userId || !ownerId) return 0;
  const key = storageKey(userId, ownerId);
  let synced = 0;

  while (true) {
    const operation = await withQueueLock(key, async () => (await readQueue(key))[0] ?? null);
    if (!operation) break;

    await applyOfflineCreate(operation);
    await withQueueLock(key, async () => {
      const queue = await readQueue(key);
      const current = queue.find(item => item.id === operation.id);
      if (current?.revision === operation.revision) {
        await writeQueue(key, queue.filter(item => item.id !== operation.id));
      }
    });
    synced += 1;
  }

  if (synced) {
    for (const listener of syncListeners) listener(ownerId);
  }
  return synced;
}

export function subscribeOfflineCreateSync(listener: (ownerId: string) => void) {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}
