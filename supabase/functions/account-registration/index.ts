import {
  AuthError,
  isValidUuid,
  jsonError,
  readJsonObject,
  withCors,
} from '../_shared/momentAuth.ts';

const SMTP_HOST = 'smtp.gmail.com';
const SMTP_PORT = 465;
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*+-_';
const DECLINE_NOTE = 'Registration declined. Please be friend with the developer first.';

type FunctionConfig = {
  url: string;
  publicKey: string;
  serviceKey: string;
};

type SmtpConfig = {
  username: string;
  password: string;
  fromEmail: string;
};

type RegistrationRequest = {
  id: string;
  email: string;
  status: 'pending' | 'processing';
  created_at: string;
  account_id: string | null;
};

type SmtpConnection = {
  read(buffer: Uint8Array): Promise<number | null>;
  write(buffer: Uint8Array): Promise<number>;
  close(): void;
};

function getFunctionConfig(): FunctionConfig {
  const url = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/+$/, '');
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim()
    || Deno.env.get('SUPABASE_PUBLISHABLE_KEY')?.trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!url || !publicKey || !serviceKey) {
    throw new AuthError('Account registration is not configured.', 503);
  }
  return {url, publicKey, serviceKey};
}

function getApproverEmail(): string {
  const email = Deno.env.get('ACCOUNT_APPROVER_EMAIL')?.trim().toLowerCase();
  if (!email || !isValidEmail(email)) throw new AuthError('Account approver is not configured.', 503);
  return email;
}

function getSmtpConfig(): SmtpConfig {
  const username = Deno.env.get('GMAIL_SMTP_USERNAME')?.trim();
  const password = Deno.env.get('GMAIL_SMTP_APP_PASSWORD')?.replace(/\s/g, '');
  const fromEmail = Deno.env.get('GMAIL_SMTP_FROM_EMAIL')?.trim();
  if (!username || !password || !fromEmail || !isValidEmail(username) || !isValidEmail(fromEmail)) {
    throw new AuthError('Approval email delivery is not configured.', 503);
  }
  return {username, password, fromEmail};
}

function isValidEmail(value: string): boolean {
  return value.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function normalizedEmail(value: string): string {
  return value.trim().toLowerCase();
}

function restHeaders(config: FunctionConfig, prefer?: string): Headers {
  const headers = new Headers({
    apikey: config.serviceKey,
    Authorization: `Bearer ${config.serviceKey}`,
    'Content-Type': 'application/json',
  });
  if (prefer) headers.set('Prefer', prefer);
  return headers;
}

async function responseMessage(response: Response, fallback: string): Promise<string> {
  const text = (await response.text()).slice(0, 1000);
  if (!text) return fallback;
  try {
    const body = JSON.parse(text) as {message?: unknown; error?: unknown};
    if (typeof body.message === 'string') return body.message;
    if (typeof body.error === 'string') return body.error;
  } catch {
    return text;
  }
  return text;
}

async function submitRequest(email: string, config: FunctionConfig): Promise<Response> {
  if (typeof email !== 'string' || !isValidEmail(normalizedEmail(email))) {
    throw new AuthError('Enter a valid email address.', 400);
  }
  const response = await fetch(`${config.url}/rest/v1/rpc/submit_account_registration_request`, {
    method: 'POST',
    headers: restHeaders(config),
    body: JSON.stringify({p_email: normalizedEmail(email)}),
  });
  if (!response.ok) {
    throw new AuthError(`Registration request could not be saved: ${await responseMessage(response, 'Request insert failed.')}`, 502);
  }
  return Response.json({submitted: true});
}

async function authenticatedIdentity(request: Request, config: FunctionConfig) {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token) throw new AuthError('Sign in to manage registration requests.', 401);

  const response = await fetch(`${config.url}/auth/v1/user`, {
    headers: {apikey: config.publicKey, Authorization: `Bearer ${token}`},
  });
  if (!response.ok) throw new AuthError('Your session is invalid or expired.', 401);
  const user = await response.json() as {id?: unknown; email?: unknown};
  if (!isValidUuid(user.id) || typeof user.email !== 'string') {
    throw new AuthError('Account identity could not be verified.', 401);
  }
  return {userId: user.id, email: normalizedEmail(user.email)};
}

async function requireApprover(request: Request, config: FunctionConfig) {
  const identity = await authenticatedIdentity(request, config);
  if (identity.email !== getApproverEmail()) {
    throw new AuthError('Only the configured account approver can manage requests.', 403);
  }
  return identity;
}

async function listRequests(request: Request, config: FunctionConfig): Promise<Response> {
  const identity = await authenticatedIdentity(request, config);
  if (identity.email !== getApproverEmail()) {
    return Response.json({isApprover: false, requests: []});
  }
  const query = new URLSearchParams({
    select: 'id,email,status,created_at,account_id',
    status: 'in.(pending,processing)',
    order: 'created_at.asc',
  });
  const response = await fetch(`${config.url}/rest/v1/account_registration_requests?${query}`, {
    headers: restHeaders(config),
  });
  if (!response.ok) {
    throw new AuthError(`Registration requests could not be loaded: ${await responseMessage(response, 'Request lookup failed.')}`, 502);
  }
  const requests = await response.json() as RegistrationRequest[];
  if (!Array.isArray(requests)) throw new AuthError('Registration request list was invalid.', 502);
  return Response.json({isApprover: true, requests});
}

function temporaryPassword(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let password = '';
  for (const byte of bytes) password += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
  return password;
}

async function writeAll(connection: SmtpConnection, text: string): Promise<void> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  while (offset < bytes.length) {
    const written = await connection.write(bytes.subarray(offset));
    if (written <= 0) throw new Error('SMTP connection closed while writing.');
    offset += written;
  }
}

function smtpReader(connection: SmtpConnection) {
  const decoder = new TextDecoder();
  let buffer = '';
  return async function readReply(): Promise<string> {
    let replyCode = '';
    while (true) {
      const lineEnd = buffer.indexOf('\r\n');
      if (lineEnd < 0) {
        const chunk = new Uint8Array(2048);
        const count = await connection.read(chunk);
        if (count === null) throw new Error('SMTP connection closed before replying.');
        buffer += decoder.decode(chunk.subarray(0, count), {stream: true});
        continue;
      }

      const line = buffer.slice(0, lineEnd);
      buffer = buffer.slice(lineEnd + 2);
      if (line.length < 3) continue;
      const code = line.slice(0, 3);
      if (!replyCode) replyCode = code;
      if (line[3] !== '-') return replyCode;
    }
  };
}

async function expectSmtpReply(
  readReply: () => Promise<string>,
  expected: string[],
  step: string,
): Promise<void> {
  const code = await readReply();
  if (!expected.includes(code)) throw new AuthError(`Gmail SMTP rejected the ${step} step (${code}).`, 502);
}

async function sendSmtpEmail(to: string, subject: string, body: string): Promise<void> {
  const smtp = getSmtpConfig();
  const connection = await Deno.connectTls({hostname: SMTP_HOST, port: SMTP_PORT});
  const readReply = smtpReader(connection);
  try {
    await expectSmtpReply(readReply, ['220'], 'connection');
    await writeAll(connection, 'EHLO smartroom.app\r\n');
    await expectSmtpReply(readReply, ['250'], 'greeting');
    await writeAll(connection, 'AUTH LOGIN\r\n');
    await expectSmtpReply(readReply, ['334'], 'authentication');
    await writeAll(connection, `${btoa(smtp.username)}\r\n`);
    await expectSmtpReply(readReply, ['334'], 'authentication');
    await writeAll(connection, `${btoa(smtp.password)}\r\n`);
    await expectSmtpReply(readReply, ['235'], 'authentication');
    await writeAll(connection, `MAIL FROM:<${smtp.fromEmail}>\r\n`);
    await expectSmtpReply(readReply, ['250'], 'sender');
    await writeAll(connection, `RCPT TO:<${to}>\r\n`);
    await expectSmtpReply(readReply, ['250', '251'], 'recipient');
    await writeAll(connection, 'DATA\r\n');
    await expectSmtpReply(readReply, ['354'], 'message');

    const message = [
      `From: SmartRoom <${smtp.fromEmail}>`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      `Message-ID: <${crypto.randomUUID()}@smartroom.app>`,
      '',
      body.replace(/^\./gm, '..'),
      '',
      '.',
      '',
    ].join('\r\n');
    await writeAll(connection, message);
    await expectSmtpReply(readReply, ['250'], 'delivery');
    await writeAll(connection, 'QUIT\r\n');
    await expectSmtpReply(readReply, ['221'], 'close');
  } finally {
    connection.close();
  }
}

async function serviceRequest(
  config: FunctionConfig,
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  body?: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${config.url}/rest/v1/${path}`, {
    method,
    headers: restHeaders(config, method === 'GET' ? undefined : 'return=representation'),
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
}

async function claimRequest(id: string, reviewerId: string, config: FunctionConfig): Promise<RegistrationRequest> {
  const query = new URLSearchParams({id: `eq.${id}`, status: 'eq.pending', select: 'id,email,status,created_at,account_id'});
  const response = await serviceRequest(config, `account_registration_requests?${query}`, 'PATCH', {
    status: 'processing',
    reviewed_by: reviewerId,
  });
  if (!response.ok) {
    throw new AuthError(`Registration request could not be claimed: ${await responseMessage(response, 'Request update failed.')}`, 502);
  }
  const rows = await response.json() as RegistrationRequest[];
  if (!Array.isArray(rows) || !rows[0]) {
    throw new AuthError('This request has already been processed.', 409);
  }
  return rows[0];
}

async function setRequestStatus(
  id: string,
  config: FunctionConfig,
  status: 'pending' | 'approved' | 'declined',
  fields: Record<string, unknown> = {},
): Promise<void> {
  const query = new URLSearchParams({id: `eq.${id}`, status: 'eq.processing', select: 'id'});
  const response = await serviceRequest(config, `account_registration_requests?${query}`, 'PATCH', {
    status,
    ...(status === 'pending' ? {reviewed_by: null, reviewed_at: null, account_id: null} : {reviewed_at: new Date().toISOString()}),
    ...fields,
  });
  if (!response.ok) {
    throw new AuthError(`Registration request status could not be saved: ${await responseMessage(response, 'Request update failed.')}`, 502);
  }
  const rows = await response.json() as {id?: string}[];
  if (!Array.isArray(rows) || !rows.length) {
    throw new AuthError('Registration request status changed unexpectedly.', 409);
  }
}

async function setProcessingAccountId(id: string, accountId: string, config: FunctionConfig): Promise<void> {
  const query = new URLSearchParams({id: `eq.${id}`, status: 'eq.processing', select: 'id'});
  const response = await serviceRequest(config, `account_registration_requests?${query}`, 'PATCH', {
    account_id: accountId,
  });
  if (!response.ok) {
    throw new AuthError(`Created account could not be linked to its request: ${await responseMessage(response, 'Request update failed.')}`, 502);
  }
  const rows = await response.json() as {id?: string}[];
  if (!Array.isArray(rows) || !rows.length) {
    throw new AuthError('Registration request changed unexpectedly.', 409);
  }
}

async function createApprovedAccount(email: string, config: FunctionConfig): Promise<{id: string; password: string}> {
  const password = temporaryPassword();
  const response = await fetch(`${config.url}/auth/v1/admin/users`, {
    method: 'POST',
    headers: restHeaders(config),
    body: JSON.stringify({email, password, email_confirm: true}),
  });
  if (!response.ok) {
    throw new AuthError(`Account could not be created: ${await responseMessage(response, 'Auth account creation failed.')}`, response.status);
  }
  const user = await response.json() as {id?: unknown};
  if (!isValidUuid(user.id)) throw new AuthError('Supabase returned an invalid account ID.', 502);
  return {id: user.id, password};
}

async function createMembership(ownerId: string, memberId: string, config: FunctionConfig): Promise<void> {
  const response = await serviceRequest(config, 'notification_share_members', 'POST', {
    owner_id: ownerId,
    member_id: memberId,
    shared_notifications_enabled: false,
  });
  if (!response.ok) {
    throw new AuthError(`Household access could not be set up: ${await responseMessage(response, 'Membership insert failed.')}`, 502);
  }
}

async function deleteApprovedAccount(memberId: string, config: FunctionConfig): Promise<void> {
  const response = await fetch(`${config.url}/auth/v1/admin/users/${memberId}`, {
    method: 'DELETE',
    headers: restHeaders(config),
  });
  if (!response.ok) {
    throw new AuthError(`Temporary account cleanup failed: ${await responseMessage(response, 'Auth account rollback failed.')}`, 502);
  }
}

async function approveRequest(id: string, request: Request, config: FunctionConfig): Promise<Response> {
  const approver = await requireApprover(request, config);
  if (!isValidUuid(id)) throw new AuthError('A valid registration request ID is required.', 400);
  const registration = await claimRequest(id, approver.userId, config);
  let createdAccount: {id: string; password: string} | null = null;
  let emailAccepted = false;
  try {
    createdAccount = await createApprovedAccount(registration.email, config);
    await createMembership(approver.userId, createdAccount.id, config);
    await setProcessingAccountId(id, createdAccount.id, config);
    await sendSmtpEmail(
      registration.email,
      'Your SmartRoom registration was approved',
      `Your SmartRoom registration was approved.\r\n\r\nEmail: ${registration.email}\r\nTemporary password: ${createdAccount.password}\r\n\r\nSign in with these details and change the temporary password as soon as possible.`,
    );
    emailAccepted = true;
    await setRequestStatus(id, config, 'approved', {account_id: createdAccount.id});
    return Response.json({approved: true, email: registration.email});
  } catch (error) {
    if (emailAccepted) {
      throw new AuthError('The account and approval email were created, but the request status could not be saved. Check the account before retrying.', 502);
    }
    if (createdAccount) {
      try {
        await deleteApprovedAccount(createdAccount.id, config);
      } catch {
        throw new AuthError('Account setup failed and the temporary Auth account could not be removed. Check Supabase Auth before retrying.', 502);
      }
    }
    try {
      await setRequestStatus(id, config, 'pending');
    } catch {
      throw new AuthError('Account approval failed and the request could not be restored. Check the pending request before retrying.', 502);
    }
    throw error;
  }
}

async function declineRequest(id: string, request: Request, config: FunctionConfig): Promise<Response> {
  const approver = await requireApprover(request, config);
  if (!isValidUuid(id)) throw new AuthError('A valid registration request ID is required.', 400);
  const registration = await claimRequest(id, approver.userId, config);
  let emailAccepted = false;
  try {
    await sendSmtpEmail(
      registration.email,
      'Update on your SmartRoom registration',
      `${DECLINE_NOTE}\r\n`,
    );
    emailAccepted = true;
    await setRequestStatus(id, config, 'declined');
    return Response.json({declined: true, email: registration.email});
  } catch (error) {
    if (emailAccepted) {
      throw new AuthError('The decline email was accepted, but the request status could not be saved. Check its status before retrying.', 502);
    }
    try {
      await setRequestStatus(id, config, 'pending');
    } catch {
      throw new AuthError('Decline email failed and the request could not be restored. Check the request before retrying.', 502);
    }
    throw error;
  }
}

export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return withCors(new Response(null, {status: 204}));
  if (request.method !== 'POST') {
    return withCors(Response.json({error: 'Method not allowed.'}, {status: 405}));
  }

  try {
    const body = await readJsonObject(request);
    const action = body.action;
    const config = getFunctionConfig();
    let result: Response;
    if (action === 'submit') {
      if (typeof body.email !== 'string') throw new AuthError('Enter a valid email address.', 400);
      result = await submitRequest(body.email, config);
    } else if (action === 'list') {
      result = await listRequests(request, config);
    } else if (action === 'approve') {
      result = await approveRequest(typeof body.requestId === 'string' ? body.requestId : '', request, config);
    } else if (action === 'decline') {
      result = await declineRequest(typeof body.requestId === 'string' ? body.requestId : '', request, config);
    } else {
      throw new AuthError('Unsupported registration request action.', 400);
    }
    return withCors(result);
  } catch (error) {
    return withCors(jsonError(error, 500));
  }
}

Deno.serve(handleRequest);
