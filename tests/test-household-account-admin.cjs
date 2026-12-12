const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../mobile/node_modules/typescript');

const ownerId = '123e4567-e89b-42d3-a456-426614174000';
const memberId = '123e4567-e89b-42d3-a456-426614174001';
const otherId = '123e4567-e89b-42d3-a456-426614174002';
const removedR2Objects = [];
const filename = path.resolve(__dirname, '../supabase/functions/household-account-admin/index.ts');
const source = fs.readFileSync(filename, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    esModuleInterop: true,
  },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.length, 0, 'Edge Function transpiles');

class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

globalThis.Deno = {
  env: {
    get(name) {
      return ({
        SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_ANON_KEY: 'test-public-key',
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      })[name];
    },
  },
  serve() {},
};

const dependencies = {
  '../_shared/momentAuth.ts': {
    AuthError,
    extensionForMime: mimeType => ({
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    })[mimeType],
    isAllowedMimeType: value => ['image/jpeg', 'image/png', 'image/webp'].includes(value),
    isValidUuid: value => typeof value === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    jsonError: (error, fallbackStatus = 400) => Response.json(
      {error: error instanceof Error ? error.message : 'Request failed.'},
      {status: error instanceof AuthError ? error.status : fallbackStatus},
    ),
    readJsonObject: request => request.json(),
    requireAuthenticatedUser: async () => ({userId: ownerId, token: 'user-token'}),
    withCors: response => {
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(response.body, {status: response.status, headers});
    },
  },
  '../_shared/momentR2.ts': {
    deleteR2Object: async objectKey => { removedR2Objects.push(objectKey); },
  },
};

const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
const originalRequire = loaded.require.bind(loaded);
loaded.require = name => Object.hasOwn(dependencies, name) ? dependencies[name] : originalRequire(name);
loaded._compile(compiled.outputText, filename);

function makeRequest(body) {
  return new Request('https://project.supabase.co/functions/v1/household-account-admin', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
}

async function run() {
  const {handleRequest} = loaded.exports;
  const calls = [];
  let momentRows = [];
  const removedStorageFiles = [];
  let allowedMemberId = memberId;
  let failStorageRemove = false;
  let failAccessInsert = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({url, method: init.method ?? 'GET', body: init.body});
    if (url.includes('/rest/v1/notification_share_members')) {
      const isMember = url.includes(`member_id=eq.${allowedMemberId}`);
      return Response.json(isMember ? [{member_id: allowedMemberId}] : []);
    }
    if (url.includes('/rest/v1/moments?')) {
      if (init.method === 'DELETE') {
        calls.push({url, method: 'DELETE'});
        return new Response(null, {status: 204});
      }
      return Response.json(momentRows);
    }
    if (url.includes('/rest/v1/moment_comments?') && init.method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    if (url.endsWith('/rest/v1/notification_share_members') && init.method === 'POST') {
      return new Response(null, {status: 201});
    }
    if (url.endsWith('/rest/v1/household_module_access') && init.method === 'POST') {
      return failAccessInsert
        ? Response.json({message: 'Permission insert failed.'}, {status: 500})
        : new Response(null, {status: 201});
    }
    if (url.includes('/storage/v1/object/list/')) {
      const bucket = url.split('/').pop();
      const {prefix} = JSON.parse(init.body);
      if (bucket === 'voice-notes' && prefix === memberId) {
        return Response.json([{name: 'note-a', id: null}]);
      }
      if (bucket === 'voice-notes' && prefix === `${memberId}/note-a`) {
        return Response.json([{name: 'recording.m4a', id: 'voice-file'}]);
      }
      if (bucket === 'salary-proofs' && prefix === memberId) {
        return Response.json([{name: 'receipt.jpg', id: 'salary-file'}]);
      }
      return Response.json([]);
    }
    if (url.includes('/storage/v1/object/voice-notes') || url.includes('/storage/v1/object/salary-proofs')) {
      const {prefixes} = JSON.parse(init.body);
      if (failStorageRemove) return Response.json({message: 'Storage removal failed.'}, {status: 500});
      removedStorageFiles.push(...prefixes);
      return Response.json(prefixes.map(name => ({name})));
    }
    if (url.includes('/auth/v1/admin/users/') && init.method === 'GET') {
      return Response.json({id: memberId, email: 'member@example.com'});
    }
    if (url.endsWith('/auth/v1/admin/users') && init.method === 'POST') {
      return Response.json({id: otherId, email: 'created@example.com'});
    }
    if (url.includes('/auth/v1/admin/users/') && init.method === 'PUT') {
      return Response.json({id: memberId, email: 'updated@example.com'});
    }
    if (url.includes('/auth/v1/admin/users/') && init.method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    if (url.includes('/rest/v1/profiles') && init.method === 'POST') {
      return new Response(null, {status: 201});
    }
    if (url.includes('/auth/v1/recover') && init.method === 'POST') {
      return new Response(null, {status: 200});
    }
    throw new Error(`Unexpected request: ${init.method} ${url}`);
  };

  try {
    calls.length = 0;
    const created = await handleRequest(makeRequest({
      action: 'create',
      email: 'CREATED@example.com',
      password: 'secure-password',
      modules: ['iot', 'other'],
    }));
    assert.equal(created.status, 200);
    const authCreate = calls.find(call => call.url.endsWith('/auth/v1/admin/users') && call.method === 'POST');
    assert.deepEqual(JSON.parse(authCreate.body), {
      email: 'created@example.com',
      password: 'secure-password',
      email_confirm: true,
    });
    const membershipCreate = calls.find(call => call.url.endsWith('/rest/v1/notification_share_members'));
    assert.deepEqual(JSON.parse(membershipCreate.body), {
      owner_id: ownerId,
      member_id: otherId,
      shared_notifications_enabled: false,
    });
    const accessCreate = calls.find(call => call.url.endsWith('/rest/v1/household_module_access'));
    assert.deepEqual(JSON.parse(accessCreate.body), [
      {owner_id: ownerId, member_id: otherId, module_key: 'iot', enabled: true},
      {owner_id: ownerId, member_id: otherId, module_key: 'other', enabled: true},
    ]);
    assert.deepEqual((await created.json()).modules, ['notes', 'calendar', 'workouts', 'moments', 'activity', 'iot', 'other']);
    assert.equal(calls.some(call => call.url.includes('/auth/v1/recover')), false,
      'manual account creation sends no email');

    calls.length = 0;
    const invalidModules = await handleRequest(makeRequest({
      action: 'create',
      email: 'created@example.com',
      password: 'secure-password',
      modules: ['admin'],
    }));
    assert.equal(invalidModules.status, 400);
    assert.equal(calls.some(call => call.url.endsWith('/auth/v1/admin/users') && call.method === 'POST'), false,
      'unrecognized permissions are rejected before creating the Auth user');

    calls.length = 0;
    failAccessInsert = true;
    const rolledBack = await handleRequest(makeRequest({
      action: 'create',
      email: 'rollback@example.com',
      password: 'secure-password',
      modules: ['iot'],
    }));
    assert.equal(rolledBack.status, 502);
    assert.match((await rolledBack.json()).error, /creation was rolled back/i);
    assert.ok(calls.some(call => call.url.includes('/auth/v1/admin/users/') && call.method === 'DELETE'),
      'a newly created Auth account is deleted if household permissions cannot be saved');
    failAccessInsert = false;

    calls.length = 0;
    const updated = await handleRequest(makeRequest({
      action: 'update',
      memberId,
      email: 'UPDATED@example.com',
      displayName: 'Updated name',
    }));
    assert.equal(updated.status, 200);
    assert.equal(updated.headers.get('access-control-allow-origin'), '*');
    const emailUpdate = calls.find(call => call.url.includes('/auth/v1/admin/users/') && call.method === 'PUT');
    assert.deepEqual(JSON.parse(emailUpdate.body), {email: 'updated@example.com'});
    const profileUpdate = calls.find(call => call.url.includes('/rest/v1/profiles') && call.method === 'POST');
    assert.deepEqual(JSON.parse(profileUpdate.body), {id: memberId, display_name: 'Updated name'});

    calls.length = 0;
    const reset = await handleRequest(makeRequest({action: 'reset-password', memberId}));
    assert.equal(reset.status, 200);
    assert.ok(calls.some(call => call.url.includes('/auth/v1/recover?redirect_to=mobile%3A%2F%2Finvite')));

    calls.length = 0;
    const deleted = await handleRequest(makeRequest({action: 'delete', memberId}));
    assert.equal(deleted.status, 200);
    const membershipCheck = calls.findIndex(call => call.url.includes('/rest/v1/notification_share_members'));
    const authDeletion = calls.findIndex(call => call.url.includes('/auth/v1/admin/users/') && call.method === 'DELETE');
    assert.ok(membershipCheck >= 0 && authDeletion > membershipCheck,
      'membership is verified before the Auth account is deleted');

    calls.length = 0;
    momentRows = [{
      id: otherId,
      user_id: ownerId,
      object_key: `moments/${ownerId}/${otherId}.jpg`,
      mime_type: 'image/jpeg',
    }];
    const deletedWithFiles = await handleRequest(makeRequest({action: 'delete', memberId}));
    assert.equal(deletedWithFiles.status, 200);
    assert.ok(removedR2Objects.includes(`moments/${ownerId}/${otherId}.jpg`));
    assert.ok(removedR2Objects.includes(`moment-uploads/${ownerId}/${otherId}.jpg`));
    assert.ok(removedStorageFiles.includes(`${memberId}/note-a/recording.m4a`));
    assert.ok(removedStorageFiles.includes(`${memberId}/receipt.jpg`));
    const metadataDelete = calls.findIndex(call => call.url.includes('/rest/v1/moments?') && call.method === 'DELETE');
    const commentDelete = calls.findIndex(call => call.url.includes('/rest/v1/moment_comments?') && call.method === 'DELETE');
    const storageDelete = calls.findIndex(call => call.url.includes('/storage/v1/object/voice-notes') && call.method === 'DELETE');
    const finalAuthDelete = calls.findIndex(call => call.url.includes('/auth/v1/admin/users/') && call.method === 'DELETE');
    assert.ok(metadataDelete >= 0 && commentDelete > metadataDelete && storageDelete > commentDelete
      && finalAuthDelete > storageDelete,
    'Moment metadata, comments, and stored files are removed before deleting the Auth account');

    calls.length = 0;
    failStorageRemove = true;
    const cleanupFailure = await handleRequest(makeRequest({action: 'delete', memberId}));
    assert.equal(cleanupFailure.status, 502);
    assert.equal(calls.some(call => call.url.includes('/auth/v1/admin/users/') && call.method === 'DELETE'), false,
      'Auth deletion is not attempted if file cleanup fails');
    failStorageRemove = false;

    calls.length = 0;
    allowedMemberId = memberId;
    const denied = await handleRequest(makeRequest({action: 'delete', memberId: otherId}));
    assert.equal(denied.status, 403);
    assert.equal(calls.some(call => call.url.includes('/auth/v1/admin/users/')), false,
      'non-members cannot reach the Auth Admin API');

    calls.length = 0;
    const invalidEmail = await handleRequest(makeRequest({
      action: 'update',
      memberId,
      email: 'not-an-email',
    }));
    assert.equal(invalidEmail.status, 400);
    assert.equal(calls.some(call => call.url.includes('/auth/v1/admin/users/')), false,
      'invalid account data is rejected before the Auth Admin API');

    calls.length = 0;
    const selfDelete = await handleRequest(makeRequest({action: 'delete', memberId: ownerId}));
    assert.equal(selfDelete.status, 400);
    assert.equal(calls.length, 0, 'self-management is rejected before privileged requests');
    console.log('Household account administration checks passed (membership boundary, updates, reset email, and deletion).');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
