const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../mobile/node_modules/typescript');

const storage = new Map();
const calls = [];
let failingTable = null;
const asyncStorage = {
  getItem: async key => storage.get(key) ?? null,
  setItem: async (key, value) => storage.set(key, value),
  removeItem: async key => storage.delete(key),
};
const supabase = {
  from(table) {
    const builder = {
      select() {
        return builder;
      },
      eq() {
        return builder;
      },
      single() {
        return Promise.resolve({data: {id: 'exercise-db-1'}, error: null});
      },
      upsert(payload, options) {
        calls.push({table, payload, options});
        return Promise.resolve({
          error: table === failingTable ? new Error('Temporary sync failure') : null,
        });
      },
    };
    return builder;
  },
};

const filename = path.resolve(__dirname, '../mobile/src/lib/offlineCreateQueue.ts');
const source = fs.readFileSync(filename, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    esModuleInterop: true,
  },
});
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
const originalRequire = loaded.require.bind(loaded);
loaded.require = name => {
  if (name === '@react-native-async-storage/async-storage') return asyncStorage;
  if (name === './supabase') return {supabase};
  return originalRequire(name);
};
loaded._compile(compiled.outputText, filename);

const queue = loaded.exports;
const userId = 'user-1';
const ownerId = 'workspace-1';
const key = `smartroom-offline-creates-v1:${userId}:${ownerId}`;

async function run() {
  const note = {id: 'note-1', owner_id: ownerId, title: 'First'};
  await queue.enqueueOfflineCreate(userId, ownerId, 'note', note);
  await queue.enqueueOfflineCreate(userId, ownerId, 'note', {...note, title: 'Updated offline'});
  const savedNoteQueue = JSON.parse(storage.get(key));
  assert.equal(savedNoteQueue.length, 1, 'repeated edits to a queued note are coalesced');
  assert.equal(savedNoteQueue[0].payload.title, 'Updated offline');

  await queue.enqueueOfflineCreates(userId, ownerId, [
    {kind: 'calendar_event', payload: {id: 'event-1', owner_id: ownerId}},
    {kind: 'event_reminder', payload: {
      id: 'reminder-1',
      event_id: 'event-1',
      owner_id: ownerId,
    }},
  ]);
  let synced = 0;
  const unsubscribe = queue.subscribeOfflineCreateSync(value => {
    assert.equal(value, ownerId);
    synced += 1;
  });
  const flushed = await queue.flushOfflineCreates(userId, ownerId);
  unsubscribe();
  assert.equal(flushed, 3);
  assert.equal(synced, 1);
  assert.deepEqual(calls.map(call => call.table), ['notes', 'calendar_events', 'event_reminders']);
  assert.equal(storage.has(key), false, 'successfully synced operations are removed');

  await queue.enqueueOfflineCreate(userId, ownerId, 'workout_session', {id: 'session-1', owner_id: ownerId});
  const workoutCallStart = calls.length;
  failingTable = 'workout_sessions';
  await assert.rejects(queue.flushOfflineCreates(userId, ownerId), /Temporary sync failure/);
  assert.equal(JSON.parse(storage.get(key)).length, 1, 'failed sync remains queued');
  assert.equal(await queue.hasPendingWorkoutSessionChanges(userId, ownerId, 'session-1'), true);
  failingTable = null;
  assert.equal(await queue.flushOfflineCreates(userId, ownerId), 1);
  assert.equal(storage.has(key), false);
  await queue.enqueueOfflineCreate(userId, ownerId, 'workout_set', {
    id: 'set-1',
    session_id: 'session-1',
    owner_id: ownerId,
    exercise_slug: 'push-up',
  });
  assert.equal(await queue.flushOfflineCreates(userId, ownerId), 1);
  assert.deepEqual(calls.slice(workoutCallStart).map(call => call.table), [
    'workout_sessions',
    'workout_sessions',
    'workout_sets',
  ]);
  assert.equal(calls.at(-1).options.ignoreDuplicates, true, 'workout set retries remain idempotent');
  assert.equal(calls.at(-1).payload.exercise_id, 'exercise-db-1', 'bundled exercise slugs resolve on reconnect');
  assert.equal('exercise_slug' in calls.at(-1).payload, false);

  console.log('Offline create queue coalescing, ordering, retries, and cleanup passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
