const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
let ts;
try {
  ts = require('typescript');
} catch {
  ts = require('../mobile/node_modules/typescript');
}

const userId = '123e4567-e89b-42d3-a456-426614174000';
const noteId = '123e4567-e89b-42d3-a456-426614174001';
const transcript = 'Discuss the launch next Friday.';
const summary = {
  title: 'Launch discussion',
  summary: 'The team discussed the launch.',
  key_points: ['Launch discussion'],
  important_details: ['The launch was discussed.'],
  action_items: [{task: 'Discuss launch', deadline_text: null, due_at: null}],
  deadlines: [],
  tags: ['launch'],
  language: 'English',
};
let row;
let transcriptionCalls = 0;
let summaryCalls = 0;
let databaseCalls = 0;
let groqRateLimited = false;
let geminiReturnsInvalidJson = false;

globalThis.Deno = {
  env: {
    get(name) {
      return ({
        SUPABASE_URL: 'https://test.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
        GROQ_API_KEY: 'test-groq-key',
        GEMINI_API_KEY: 'test-gemini-key',
      })[name];
    },
  },
  serve() {},
};

function makeRow() {
  return {
    id: noteId,
    user_id: userId,
    title: 'Voice note',
    transcript: '',
    summary: '',
    key_points: [],
    important_details: [],
    action_items: [],
    deadlines: [],
    tags: [],
    audio_path: `${userId}/${noteId}/recording.m4a`,
    audio_mime_type: 'audio/mp4',
    duration: 12,
    language: 'unknown',
    status: 'queued',
    error_message: null,
    created_at: '2025-01-01T10:00:00.000Z',
    updated_at: '2025-01-01T10:00:00.000Z',
  };
}

function loadTypeScript(relativePath, dependencies) {
  const filename = path.resolve(__dirname, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
    reportDiagnostics: true,
  });
  assert.equal(compiled.diagnostics.length, 0, `${relativePath} transpiles`);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(dependencies, name) ? dependencies[name] : originalRequire(name);
  loaded._compile(compiled.outputText, filename);
  return loaded.exports;
}

class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function makeAuth(hasNotesAccess = true) {
  return {
    AuthError,
    jsonError: (error, fallbackStatus = 400) => Response.json(
      {error: error instanceof Error ? error.message : 'Request failed.'},
      {status: error instanceof AuthError ? error.status : fallbackStatus},
    ),
    readJsonObject: request => request.json(),
    requireAuthenticatedUser: async request => {
      const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
      if (!token) throw new AuthError('Authentication required.', 401);
      if (token !== 'user-token') throw new AuthError('Invalid session.', 401);
      return {userId, token};
    },
    supabaseAsUser: async (_token, pathValue, init = {}) => {
      if (pathValue === 'rpc/has_household_module_access') return Response.json(hasNotesAccess);
      databaseCalls += 1;
      const query = new URLSearchParams(pathValue.split('?')[1]);
      if (query.get('id') !== `eq.${noteId}` || query.get('user_id') !== `eq.${userId}`) {
        return Response.json([]);
      }
      if (init.method === 'PATCH') {
        const expectedStatus = query.get('status')?.replace(/^eq\./, '');
        if (row.status !== expectedStatus) return Response.json([]);
        Object.assign(row, JSON.parse(init.body), {updated_at: new Date().toISOString()});
        return Response.json([row]);
      }
      return Response.json([row]);
    },
    withCors: response => {
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(response.body, {status: response.status, headers});
    },
  };
}

function makeRequest(body, token = 'user-token', method = 'POST') {
  return new Request('https://test.supabase.co/functions/v1/voice-notes-process', {
    method,
    headers: {
      ...(token ? {Authorization: `Bearer ${token}`} : {}),
      ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
    },
    ...(body === undefined ? {} : {body: JSON.stringify({ownerId: userId, ...body})}),
  });
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.pathname.startsWith('/storage/v1/object/voice-notes/')) {
    return new Response(new Uint8Array([1, 2, 3]), {status: 200});
  }
  if (url.hostname === 'api.groq.com' && url.pathname === '/openai/v1/audio/transcriptions') {
    transcriptionCalls += 1;
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer test-groq-key');
    assert.equal(init.body.get('model'), 'whisper-large-v3');
    assert.equal(init.body.get('response_format'), 'verbose_json');
    if (groqRateLimited) return Response.json({error: 'rate limited'}, {status: 429});
    return Response.json({text: transcript, language: 'english'});
  }
  if (url.hostname === 'generativelanguage.googleapis.com'
    && url.pathname === '/v1beta/models/gemini-3.5-flash-lite:generateContent') {
    summaryCalls += 1;
    assert.equal(init.headers['x-goog-api-key'], 'test-gemini-key');
    const body = JSON.parse(init.body);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    assert.ok(body.generationConfig.responseSchema.properties.important_details);
    if (geminiReturnsInvalidJson) {
      return Response.json({candidates: [{content: {parts: [{text: 'not valid json'}]}}]});
    }
    return Response.json({candidates: [{content: {parts: [{text: JSON.stringify(summary)}]}}]});
  }
  throw new Error(`Unexpected request: ${url}`);
};

async function run() {
  row = makeRow();
  const api = loadTypeScript('../supabase/functions/voice-notes-process/index.ts', {
    '../_shared/momentAuth.ts': makeAuth(),
  });

  const unauthenticated = await api.handleRequest(makeRequest({noteId}, ''));
  assert.equal(unauthenticated.status, 401);
  assert.equal(databaseCalls, 0, 'unauthenticated requests make no database calls');

  const invalidId = await api.handleRequest(makeRequest({noteId: 'not-a-uuid'}));
  assert.equal(invalidId.status, 400);

  const deniedApi = loadTypeScript('../supabase/functions/voice-notes-process/index.ts', {
    '../_shared/momentAuth.ts': makeAuth(false),
  });
  const denied = await deniedApi.handleRequest(makeRequest({
    ownerId: '123e4567-e89b-42d3-a456-426614174099',
    noteId,
  }));
  assert.equal(denied.status, 403, 'processing requires an explicit Notes grant for the requested workspace');
  assert.equal(databaseCalls, 0, 'denied processing does not read voice-note records');

  const completed = await api.handleRequest(makeRequest({noteId}));
  assert.equal(completed.status, 200);
  const completedNote = await completed.json();
  assert.equal(completedNote.id, noteId);
  assert.equal(completedNote.status, 'completed');
  assert.equal(completedNote.transcript, transcript);
  assert.deepEqual(completedNote.action_items, summary.action_items);
  assert.deepEqual(completedNote.important_details, summary.important_details);
  assert.equal(transcriptionCalls, 1);
  assert.equal(summaryCalls, 1);

  const repeated = await api.handleRequest(makeRequest({noteId}));
  assert.equal(repeated.status, 200);
  assert.equal(transcriptionCalls, 1, 'completed notes are not transcribed again');
  assert.equal(summaryCalls, 1, 'completed notes are not summarized again');
  assert.equal(repeated.headers.get('Access-Control-Allow-Origin'), '*');

  const regenerated = await api.handleRequest(makeRequest({noteId, regenerateSummary: true}));
  assert.equal(regenerated.status, 200);
  assert.equal(transcriptionCalls, 1, 'summary regeneration reuses the saved transcript');
  assert.equal(summaryCalls, 2, 'summary regeneration calls Gemini exactly once');

  row.status = 'summarizing';
  row.updated_at = new Date().toISOString();
  const active = await api.handleRequest(makeRequest({noteId}));
  assert.equal(active.status, 202, 'recently claimed notes are not processed concurrently');
  assert.equal(summaryCalls, 2);

  row.status = 'summarizing';
  row.transcript = transcript;
  row.updated_at = '2000-01-01T00:00:00.000Z';
  const recovered = await api.handleRequest(makeRequest({noteId}));
  assert.equal(recovered.status, 200, 'stale processing claims can be retried');
  assert.equal(transcriptionCalls, 1, 'summary retries reuse the stored transcript');
  assert.equal(summaryCalls, 3);

  row = makeRow();
  groqRateLimited = true;
  const rateLimited = await api.handleRequest(makeRequest({noteId}));
  assert.equal(rateLimited.status, 429);
  assert.equal(row.status, 'failed');
  assert.equal(row.audio_path, `${userId}/${noteId}/recording.m4a`, 'provider failures preserve the audio reference');
  assert.equal(summaryCalls, 3, 'summarization is skipped when transcription is rate limited');
  groqRateLimited = false;
  const retried = await api.handleRequest(makeRequest({noteId}));
  assert.equal(retried.status, 200, 'a failed transcription can be retried');
  assert.equal(transcriptionCalls, 3);
  assert.equal(summaryCalls, 4);

  geminiReturnsInvalidJson = true;
  const invalidSummary = await api.handleRequest(makeRequest({noteId, regenerateSummary: true}));
  assert.equal(invalidSummary.status, 502);
  assert.equal(row.status, 'failed');
  assert.equal(row.transcript, transcript, 'invalid summaries do not erase the transcript');
  geminiReturnsInvalidJson = false;
  const summaryRetry = await api.handleRequest(makeRequest({noteId, regenerateSummary: true}));
  assert.equal(summaryRetry.status, 200);
  assert.equal(transcriptionCalls, 3, 'summary retries do not transcribe again');
  assert.equal(summaryCalls, 6);

  const wrongMethod = await api.handleRequest(makeRequest(undefined, 'user-token', 'GET'));
  assert.equal(wrongMethod.status, 405);
  const preflight = await api.handleRequest(makeRequest(undefined, '', 'OPTIONS'));
  assert.equal(preflight.status, 204);

  let edgeFunctionError = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    context: Response.json({error: 'GROQ_API_KEY is not configured.'}, {status: 503}),
  });
  const client = loadTypeScript('../mobile/src/lib/voiceNotesApi.ts', {
    'expo-file-system/legacy': {},
    'react-native': {Platform: {OS: 'web'}},
    './supabase': {
      supabase: {
        functions: {
          invoke: async () => ({data: null, error: edgeFunctionError}),
        },
      },
    },
  });
  await assert.rejects(client.processVoiceNote(userId, noteId), /GROQ_API_KEY is not configured/);
  edgeFunctionError = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    context: new Response('upstream error', {status: 502}),
  });
  await assert.rejects(client.processVoiceNote(userId, noteId), /HTTP 502.*non-JSON error response/);
  console.log('Voice Notes Supabase Edge Function checks passed (authentication, validation, processing, and idempotency).');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  globalThis.fetch = originalFetch;
});
