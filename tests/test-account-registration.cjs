const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../mobile/node_modules/typescript');

const approverId = '123e4567-e89b-42d3-a456-426614174000';
const requestId = '123e4567-e89b-42d3-a456-426614174001';
const memberId = '123e4567-e89b-42d3-a456-426614174002';
const filename = path.resolve(__dirname, '../supabase/functions/account-registration/index.ts');
const source = fs.readFileSync(filename, 'utf8');
const migration = fs.readFileSync(path.resolve(__dirname, '../supabase/032.sql'), 'utf8');
const supabaseConfig = fs.readFileSync(path.resolve(__dirname, '../supabase/config.toml'), 'utf8');
assert.match(migration, /account_registration_requests/);
assert.match(migration, /enable row level security/i);
assert.match(migration, /grant execute on function public\.submit_account_registration_request\(text\) to service_role/i);
assert.match(migration, /where status = 'pending'/i);
assert.match(supabaseConfig, /\[functions\.account-registration\]\s+verify_jwt = false/i);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    esModuleInterop: true,
  },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.length, 0, 'account registration function transpiles');

const env = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'test-public-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  ACCOUNT_APPROVER_EMAIL: 'owner@example.com',
  GMAIL_SMTP_USERNAME: 'owner@example.com',
  GMAIL_SMTP_APP_PASSWORD: 'test-app-password',
  GMAIL_SMTP_FROM_EMAIL: 'owner@example.com',
};
const smtpReplies = [];
const smtpWrites = [];
let currentIdentity = {id: approverId, email: 'owner@example.com'};
let closedConnection = false;
globalThis.Deno = {
  env: {get: name => env[name]},
  connectTls: async ({hostname, port}) => {
    assert.equal(hostname, 'smtp.gmail.com');
    assert.equal(port, 465);
    return {
      async read(buffer) {
        const reply = smtpReplies.shift();
        if (!reply) return null;
        const bytes = new TextEncoder().encode(`${reply} test\r\n`);
        buffer.set(bytes);
        return bytes.length;
      },
      async write(buffer) {
        smtpWrites.push(new TextDecoder().decode(buffer));
        return buffer.length;
      },
      close() {
        closedConnection = true;
      },
    };
  },
  serve() {},
};

const dependencies = {
  '../_shared/momentAuth.ts': {
    AuthError: class AuthError extends Error {
      constructor(message, status = 400) {
        super(message);
        this.status = status;
      }
    },
    isValidUuid: value => typeof value === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    jsonError: (error, fallbackStatus = 400) => Response.json(
      {error: error instanceof Error ? error.message : 'Request failed.'},
      {status: typeof error?.status === 'number' ? error.status : fallbackStatus},
    ),
    readJsonObject: request => request.json(),
    withCors: response => {
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(response.body, {status: response.status, headers});
    },
  },
};

const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
const originalRequire = loaded.require.bind(loaded);
loaded.require = name => Object.hasOwn(dependencies, name) ? dependencies[name] : originalRequire(name);
loaded._compile(compiled.outputText, filename);

function makeRequest(body, token = 'user-token') {
  return new Request('https://project.supabase.co/functions/v1/account-registration', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? {Authorization: `Bearer ${token}`} : {}),
    },
    body: JSON.stringify(body),
  });
}

function queueSmtpReplies() {
  smtpReplies.push('220', '250', '334', '334', '235', '250', '250', '354', '250', '221');
}

async function run() {
  const {handleRequest} = loaded.exports;
  const calls = [];
  let pendingRequest = {
    id: requestId,
    email: 'new.member@example.com',
    status: 'pending',
    created_at: '2026-12-12T10:00:00Z',
    account_id: null,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    calls.push({url: url.toString(), method, body: init.body});
    if (url.pathname === '/auth/v1/user') return Response.json(currentIdentity);
    if (url.pathname === '/rest/v1/rpc/submit_account_registration_request') {
      return new Response(null, {status: 204});
    }
    if (url.pathname === '/rest/v1/account_registration_requests' && method === 'GET') {
      return Response.json([pendingRequest]);
    }
    if (url.pathname === '/rest/v1/account_registration_requests' && method === 'PATCH') {
      const body = JSON.parse(init.body);
      if (url.searchParams.get('status') === 'eq.pending') {
        if (pendingRequest.status !== 'pending') return Response.json([]);
        pendingRequest = {...pendingRequest, status: 'processing'};
        return Response.json([pendingRequest]);
      }
      if (body.account_id) pendingRequest = {...pendingRequest, account_id: body.account_id};
      if (body.status) pendingRequest = {...pendingRequest, status: body.status};
      return Response.json([{id: requestId}]);
    }
    if (url.pathname === '/auth/v1/admin/users' && method === 'POST') {
      return Response.json({id: memberId, email: 'new.member@example.com'});
    }
    if (url.pathname === '/auth/v1/admin/users/' + memberId && method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    if (url.pathname === '/rest/v1/notification_share_members' && method === 'POST') {
      return new Response(null, {status: 201});
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  try {
    let response = await handleRequest(makeRequest({action: 'submit', email: '  NEW.Member@Example.com  '}, null));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {submitted: true});
    const submission = calls.find(call => call.url.includes('/rpc/submit_account_registration_request'));
    assert.deepEqual(JSON.parse(submission.body), {p_email: 'new.member@example.com'});

    calls.length = 0;
    response = await handleRequest(makeRequest({action: 'submit', email: 'invalid'} , null));
    assert.equal(response.status, 400);
    assert.equal(calls.some(call => call.url.includes('/rpc/submit_account_registration_request')), false);

    calls.length = 0;
    response = await handleRequest(makeRequest({action: 'list'}));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).isApprover, true);

    currentIdentity = {id: memberId, email: 'other@example.com'};
    response = await handleRequest(makeRequest({action: 'list'}));
    assert.deepEqual(await response.json(), {isApprover: false, requests: []});
    calls.length = 0;
    response = await handleRequest(makeRequest({action: 'approve', requestId}));
    assert.equal(response.status, 403);
    assert.equal(calls.some(call => call.url.includes('/auth/v1/admin/users')), false,
      'non-approvers cannot create accounts');
    currentIdentity = {id: approverId, email: 'owner@example.com'};

    calls.length = 0;
    pendingRequest = {...pendingRequest, status: 'pending', account_id: null};
    smtpWrites.length = 0;
    queueSmtpReplies();
    response = await handleRequest(makeRequest({action: 'approve', requestId}));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {approved: true, email: 'new.member@example.com'});
    const createdUserCall = calls.find(call => call.url.endsWith('/auth/v1/admin/users') && call.method === 'POST');
    const createdUser = JSON.parse(createdUserCall.body);
    assert.equal(createdUser.email_confirm, true);
    assert.match(createdUser.password, /^[A-Za-z0-9!@#$%&*+_-]{32}$/);
    assert.equal(JSON.stringify(smtpWrites).includes(createdUser.password), true,
      'the generated temporary password is sent only in the approval email');
    assert.equal(smtpWrites.some(write => write.includes('AUTH LOGIN')), true);
    assert.equal(closedConnection, true);
    const membership = calls.find(call => call.url.endsWith('/notification_share_members') && call.method === 'POST');
    assert.deepEqual(JSON.parse(membership.body), {
      owner_id: approverId,
      member_id: memberId,
      shared_notifications_enabled: false,
    });

    calls.length = 0;
    pendingRequest = {...pendingRequest, status: 'pending', account_id: null};
    smtpWrites.length = 0;
    smtpReplies.push('220');
    response = await handleRequest(makeRequest({action: 'approve', requestId}));
    assert.equal(response.status, 500);
    assert.equal(pendingRequest.status, 'pending', 'failed delivery restores the request for retry');
    assert.ok(calls.some(call => call.url.endsWith(`/auth/v1/admin/users/${memberId}`) && call.method === 'DELETE'),
      'failed delivery removes the account created for the failed approval');

    calls.length = 0;
    pendingRequest = {...pendingRequest, status: 'pending', account_id: null};
    smtpWrites.length = 0;
    queueSmtpReplies();
    response = await handleRequest(makeRequest({action: 'decline', requestId}));
    assert.equal(response.status, 200);
    assert.equal(JSON.stringify(smtpWrites).includes('Please be friend with the developer first.'), true);
    assert.equal(pendingRequest.status, 'declined');

    response = await handleRequest(makeRequest({action: 'list'}, null));
    assert.equal(response.status, 401);
    console.log('Account registration approval, access control, and SMTP email checks passed.');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
