import {
  AuthError,
  extensionForMime,
  isAllowedMimeType,
  isValidUuid,
  jsonError,
  readJsonObject,
  requireAuthenticatedUser,
  type AllowedMimeType,
  withCors,
} from '../_shared/momentAuth.ts';
import {deleteR2Object} from '../_shared/momentR2.ts';

const DEFAULT_MODULES = [
  'notes',
  'calendar',
  'workouts',
  'moments',
  'activity',
] as const;
const RESTRICTED_MODULES = ['iot', 'salary', 'other'] as const;
type RestrictedModule = (typeof RESTRICTED_MODULES)[number];

function isRestrictedModule(value: unknown): value is RestrictedModule {
  return typeof value === 'string' && RESTRICTED_MODULES.some(module => module === value);
}

type SupabaseConfig = {
  url: string;
  publicKey: string;
  serviceKey: string;
};

function getSupabaseConfig(): SupabaseConfig {
  const url = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/+$/, '');
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim()
    || Deno.env.get('SUPABASE_PUBLISHABLE_KEY')?.trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!url || !publicKey || !serviceKey) {
    throw new AuthError('Household account administration is not configured.', 503);
  }
  return {url, publicKey, serviceKey};
}

async function responseError(response: Response, fallback: string): Promise<string> {
  const text = (await response.text()).slice(0, 1000);
  if (!text) return fallback;
  try {
    const body = JSON.parse(text) as unknown;
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      if ('message' in body && typeof body.message === 'string') return body.message;
      if ('msg' in body && typeof body.msg === 'string') return body.msg;
      if ('error' in body && typeof body.error === 'string') return body.error;
    }
  } catch {
    return text;
  }
  return text;
}

async function requireHouseholdMember(ownerId: string, memberId: string, config: SupabaseConfig) {
  if (ownerId === memberId) throw new AuthError('You cannot manage your own account as a household member.', 400);
  const response = await fetch(
    `${config.url}/rest/v1/notification_share_members?select=member_id&owner_id=eq.${ownerId}&member_id=eq.${memberId}`,
    {
      headers: {
        apikey: config.serviceKey,
        Authorization: `Bearer ${config.serviceKey}`,
      },
    },
  );
  if (!response.ok) {
    throw new AuthError(`Could not verify household membership: ${await responseError(response, 'Membership check failed.')}`, 502);
  }
  const rows = await response.json() as {member_id?: string}[];
  if (!Array.isArray(rows) || !rows.some(row => row.member_id === memberId)) {
    throw new AuthError('This account is not a member of your household.', 403);
  }
}

async function adminRequest(
  config: SupabaseConfig,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${config.url}/auth/v1/admin/${path}`, {
    method,
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      ...(body ? {'Content-Type': 'application/json'} : {}),
    },
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
}

async function insertRows(config: SupabaseConfig, path: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  return fetch(`${config.url}/rest/v1/${path}`, {
    method: 'POST',
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(rows),
  });
}

async function restRequest(
  config: SupabaseConfig,
  path: string,
  method: 'GET' | 'DELETE',
): Promise<Response> {
  return fetch(`${config.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      ...(method === 'DELETE' ? {Prefer: 'return=minimal'} : {}),
    },
  });
}

type MomentAsset = {
  id: string;
  user_id: string;
  object_key: string;
  mime_type: AllowedMimeType;
};

async function loadMemberMoments(memberId: string, config: SupabaseConfig): Promise<MomentAsset[]> {
  const query = new URLSearchParams({
    select: 'id,user_id,object_key,mime_type',
    or: `(user_id.eq.${memberId},posted_by.eq.${memberId})`,
  });
  const response = await restRequest(config, `moments?${query}`, 'GET');
  if (!response.ok) {
    throw new AuthError(`Member's Moments could not be loaded: ${await responseError(response, 'Moment lookup failed.')}`, 502);
  }
  const rows = await response.json() as {
    id?: unknown;
    user_id?: unknown;
    object_key?: unknown;
    mime_type?: unknown;
  }[];
  if (!Array.isArray(rows)) throw new AuthError('Member Moments response was invalid.', 502);
  return rows.map(row => {
    if (!isValidUuid(row.id) || !isValidUuid(row.user_id) || !isAllowedMimeType(row.mime_type)
      || typeof row.object_key !== 'string') {
      throw new AuthError('A stored Moment has invalid ownership or file metadata.', 502);
    }
    const expectedKey = `moments/${row.user_id}/${row.id}.${extensionForMime(row.mime_type)}`;
    if (row.object_key !== expectedKey) {
      throw new AuthError('A stored Moment has an invalid object key.', 502);
    }
    return {
      id: row.id,
      user_id: row.user_id,
      object_key: row.object_key,
      mime_type: row.mime_type,
    };
  });
}

async function removeMemberMoments(memberId: string, moments: MomentAsset[], config: SupabaseConfig) {
  for (let index = 0; index < moments.length; index += 8) {
    await Promise.all(moments.slice(index, index + 8).map(async moment => {
      const extension = extensionForMime(moment.mime_type);
      await deleteR2Object(moment.object_key);
      await deleteR2Object(`moment-uploads/${moment.user_id}/${moment.id}.${extension}`);
    }));
  }
  if (!moments.length) return;

  const query = new URLSearchParams({
    or: `(user_id.eq.${memberId},posted_by.eq.${memberId})`,
  });
  const response = await restRequest(config, `moments?${query}`, 'DELETE');
  if (!response.ok) {
    throw new AuthError(`Moment files were removed, but their records could not be deleted: ${await responseError(response, 'Moment deletion failed.')}`, 502);
  }
}

async function removeMemberComments(memberId: string, config: SupabaseConfig) {
  const query = new URLSearchParams({author_id: `eq.${memberId}`});
  const response = await restRequest(config, `moment_comments?${query}`, 'DELETE');
  if (!response.ok) {
    throw new AuthError(`Member comments could not be deleted: ${await responseError(response, 'Comment deletion failed.')}`, 502);
  }
}

type StorageEntry = {
  name?: unknown;
  id?: unknown;
};

async function listStorageFiles(bucket: string, memberId: string, config: SupabaseConfig): Promise<string[]> {
  const folders = [memberId];
  const files = new Set<string>();
  const visited = new Set<string>();
  while (folders.length) {
    const folder = folders.pop();
    if (!folder || visited.has(folder)) continue;
    visited.add(folder);
    for (let offset = 0; ; offset += 1000) {
      const response = await fetch(`${config.url}/storage/v1/object/list/${bucket}`, {
        method: 'POST',
        headers: {
          apikey: config.serviceKey,
          Authorization: `Bearer ${config.serviceKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({prefix: folder, limit: 1000, offset}),
      });
      if (!response.ok) {
        throw new AuthError(`Could not list ${bucket} files: ${await responseError(response, 'Storage listing failed.')}`, 502);
      }
      const entries = await response.json() as StorageEntry[];
      if (!Array.isArray(entries)) throw new AuthError(`${bucket} file list was invalid.`, 502);
      for (const entry of entries) {
        if (typeof entry.name !== 'string' || !entry.name || entry.name.includes('/') || entry.name === '.' || entry.name === '..') {
          throw new AuthError(`${bucket} returned an invalid file path.`, 502);
        }
        const path = `${folder}/${entry.name}`;
        if (!path.startsWith(`${memberId}/`)) throw new AuthError(`${bucket} returned a file outside the member folder.`, 502);
        if (entry.id === null) folders.push(path);
        else if (typeof entry.id === 'string') files.add(path);
        else throw new AuthError(`${bucket} returned an invalid file entry.`, 502);
      }
      if (entries.length < 1000) break;
    }
  }
  return [...files];
}

async function removeMemberStorage(memberId: string, config: SupabaseConfig) {
  for (const bucket of ['voice-notes', 'salary-proofs']) {
    const paths = await listStorageFiles(bucket, memberId, config);
    for (let index = 0; index < paths.length; index += 100) {
      const response = await fetch(`${config.url}/storage/v1/object/${bucket}`, {
        method: 'DELETE',
        headers: {
          apikey: config.serviceKey,
          Authorization: `Bearer ${config.serviceKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({prefixes: paths.slice(index, index + 100)}),
      });
      if (!response.ok) {
        throw new AuthError(`Could not remove ${bucket} files: ${await responseError(response, 'Storage deletion failed.')}`, 502);
      }
    }
  }
}

async function updateMember(memberId: string, body: Record<string, unknown>, config: SupabaseConfig) {
  const emailValue = body.email;
  const nameValue = body.displayName;
  const updateEmail = emailValue !== undefined;
  const updateName = nameValue !== undefined;
  if (!updateEmail && !updateName) {
    throw new AuthError('Provide an email address or display name to update.', 400);
  }

  let email: string | undefined;
  if (updateEmail) {
    if (typeof emailValue !== 'string') throw new AuthError('Enter a valid email address.', 400);
    email = emailValue.trim().toLowerCase();
    if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AuthError('Enter a valid email address.', 400);
    }
  }

  let displayName: string | undefined;
  if (updateName) {
    if (typeof nameValue !== 'string' || nameValue.trim().length > 80) {
      throw new AuthError('Display name must be 80 characters or fewer.', 400);
    }
    displayName = nameValue.trim();
  }

  if (email) {
    const response = await adminRequest(config, `users/${memberId}`, 'PUT', {email});
    if (!response.ok) {
      throw new AuthError(`Email could not be updated: ${await responseError(response, 'Auth update failed.')}`, response.status);
    }
  }

  if (displayName !== undefined) {
    const response = await fetch(`${config.url}/rest/v1/profiles?on_conflict=id`, {
      method: 'POST',
      headers: {
        apikey: config.serviceKey,
        Authorization: `Bearer ${config.serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({id: memberId, display_name: displayName}),
    });
    if (!response.ok) {
      const detail = await responseError(response, 'Profile update failed.');
      throw new AuthError(email
        ? `Email updated, but display name could not be updated: ${detail}`
        : `Display name could not be updated: ${detail}`, 502);
    }
  }

  return {updated: true, email: Boolean(email), displayName: updateName};
}

async function sendPasswordReset(memberId: string, config: SupabaseConfig) {
  const userResponse = await adminRequest(config, `users/${memberId}`, 'GET');
  if (!userResponse.ok) {
    throw new AuthError(`Account details could not be loaded: ${await responseError(userResponse, 'Auth lookup failed.')}`, userResponse.status);
  }
  const user = await userResponse.json() as {email?: unknown};
  if (typeof user.email !== 'string' || !user.email) {
    throw new AuthError('This account does not have a resettable email address.', 422);
  }

  const redirect = new URL('mobile://invite');
  const response = await fetch(`${config.url}/auth/v1/recover?redirect_to=${encodeURIComponent(redirect.toString())}`, {
    method: 'POST',
    headers: {
      apikey: config.publicKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({email: user.email}),
  });
  if (!response.ok) {
    throw new AuthError(`Password reset email could not be sent: ${await responseError(response, 'Auth recovery request failed.')}`, response.status);
  }
  return {sent: true};
}

async function createMember(ownerId: string, body: Record<string, unknown>, config: SupabaseConfig) {
  if (typeof body.email !== 'string') throw new AuthError('Enter a valid email address.', 400);
  const email = body.email.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError('Enter a valid email address.', 400);
  }
  if (typeof body.password !== 'string' || body.password.length < 6 || body.password.length > 128) {
    throw new AuthError('Password must be between 6 and 128 characters.', 400);
  }
  if (!Array.isArray(body.modules) || body.modules.length > RESTRICTED_MODULES.length) {
    throw new AuthError('Choose valid initial module permissions.', 400);
  }
  const rawModules: unknown[] = body.modules;
  if (rawModules.some(module => !isRestrictedModule(module)) || new Set(rawModules).size !== rawModules.length) {
    throw new AuthError('Choose valid initial module permissions.', 400);
  }
  const modules = rawModules.filter(isRestrictedModule);
  const effectiveModules = [...DEFAULT_MODULES, ...modules];

  const createResponse = await adminRequest(config, 'users', 'POST', {
    email,
    password: body.password,
    email_confirm: true,
  });
  if (!createResponse.ok) {
    throw new AuthError(`Account could not be created: ${await responseError(createResponse, 'Auth account creation failed.')}`, createResponse.status);
  }
  const createdUser = await createResponse.json() as {id?: unknown};
  if (!isValidUuid(createdUser.id)) {
    throw new AuthError('Supabase created the account but returned an invalid account ID. Check Auth users before retrying.', 502);
  }

  try {
    const membershipResponse = await insertRows(config, 'notification_share_members', {
      owner_id: ownerId,
      member_id: createdUser.id,
      shared_notifications_enabled: false,
    });
    if (!membershipResponse.ok) {
      throw new Error(`Household membership could not be created: ${await responseError(membershipResponse, 'Membership insert failed.')}`);
    }

    if (modules.length) {
      const accessResponse = await insertRows(config, 'household_module_access', modules.map(module => ({
        owner_id: ownerId,
        member_id: createdUser.id,
        module_key: module,
        enabled: true,
      })));
      if (!accessResponse.ok) {
        throw new Error(`Initial module permissions could not be saved: ${await responseError(accessResponse, 'Permission insert failed.')}`);
      }
    }
  } catch (setupError) {
    const detail = setupError instanceof Error ? setupError.message : 'Household setup failed.';
    let rollbackDetail = '';
    try {
      const rollback = await adminRequest(config, `users/${createdUser.id}`, 'DELETE');
      if (!rollback.ok) rollbackDetail = await responseError(rollback, 'Auth account rollback failed.');
    } catch (rollbackError) {
      rollbackDetail = rollbackError instanceof Error ? rollbackError.message : 'Auth account rollback failed.';
    }
    if (rollbackDetail) {
      throw new AuthError(`Account was created, but household setup failed (${detail}) and the account could not be rolled back (${rollbackDetail}). Remove or finish configuring that account in Supabase Auth.`, 502);
    }
    throw new AuthError(`Account creation was rolled back because household setup failed: ${detail}`, 502);
  }

  return {created: true, memberId: createdUser.id, email, modules: effectiveModules};
}

async function deleteMember(memberId: string, config: SupabaseConfig) {
  try {
    const moments = await loadMemberMoments(memberId, config);
    await removeMemberMoments(memberId, moments, config);
    await removeMemberComments(memberId, config);
    await removeMemberStorage(memberId, config);
  } catch (cleanupError) {
    const detail = cleanupError instanceof Error ? cleanupError.message : 'Associated-data cleanup failed.';
    throw new AuthError(`Account remains active; associated-data cleanup may be partial. Retry after resolving this error: ${detail}`, 502);
  }
  const response = await adminRequest(config, `users/${memberId}`, 'DELETE');
  if (!response.ok) {
    throw new AuthError(`Associated data was removed, but the Auth account remains active. Retry deletion: ${await responseError(response, 'Auth deletion failed.')}`, response.status);
  }
  return {deleted: true};
}

export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return withCors(new Response(null, {status: 204}));
  if (request.method !== 'POST') {
    return withCors(Response.json({error: 'Method not allowed.'}, {status: 405}));
  }
  try {
    const {userId} = await requireAuthenticatedUser(request);
    const body = await readJsonObject(request);
    const action = body.action;
    if (action !== 'create' && action !== 'update' && action !== 'reset-password' && action !== 'delete') {
      throw new AuthError('Unsupported account action.', 400);
    }

    const config = getSupabaseConfig();
    let result: unknown;
    if (action === 'create') {
      result = await createMember(userId, body, config);
    } else {
      const memberId = body.memberId;
      if (!isValidUuid(memberId)) throw new AuthError('A valid member account ID is required.', 400);
      await requireHouseholdMember(userId, memberId, config);
      if (action === 'update') result = await updateMember(memberId, body, config);
      else if (action === 'reset-password') result = await sendPasswordReset(memberId, config);
      else result = await deleteMember(memberId, config);
    }
    return withCors(Response.json(result));
  } catch (error) {
    return withCors(jsonError(error, 500));
  }
}

Deno.serve(handleRequest);
