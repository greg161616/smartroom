export const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];

export const MAX_MOMENT_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 16 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getSupabaseEnv() {
  const url = Deno.env.get('SUPABASE_URL')?.trim();
  const key = Deno.env.get('SUPABASE_ANON_KEY')?.trim()
    || Deno.env.get('SUPABASE_PUBLISHABLE_KEY')?.trim();
  if (!url || !key) throw new Error('Supabase function environment is incomplete.');
  return {url: url.replace(/\/+$/, ''), key};
}

export async function requireAuthenticatedUser(request: Request): Promise<{userId: string; token: string}> {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token) throw new AuthError('Missing authorization token.', 401);

  const {url, key} = getSupabaseEnv();
  const response = await fetch(`${url}/auth/v1/user`, {
    headers: {apikey: key, Authorization: `Bearer ${token}`},
  });
  if (!response.ok) throw new AuthError('Invalid or expired session.', 401);

  const user = await response.json() as {id?: string};
  if (!user.id || !UUID_RE.test(user.id)) throw new AuthError('Authenticated user ID missing.', 401);
  return {userId: user.id, token};
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > MAX_JSON_BYTES) throw new AuthError('Request body is too large.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AuthError('A JSON request body is required.', 400);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_JSON_BYTES) {
      await reader.cancel();
      throw new AuthError('Request body is too large.', 413);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new AuthError('Invalid JSON request body.', 400);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthError('A JSON object is required.', 400);
  }
  return value as Record<string, unknown>;
}

export async function supabaseAsUser(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const {url, key} = getSupabaseEnv();
  const headers = new Headers(init.headers);
  headers.set('apikey', key);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return fetch(`${url}/rest/v1/${path.replace(/^\/+/, '')}`, {...init, headers});
}

export class AuthError extends Error {
  constructor(message: string, public readonly status = 401) {
    super(message);
  }
}

export async function queueMomentCapturePush(userId: string, momentId: string) {
  const {url} = getSupabaseEnv();
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!key) throw new AuthError('Moment notification service is not configured.', 503);
  const response = await fetch(`${url}/rest/v1/rpc/queue_moment_capture_push`, {
    method: 'POST',
    headers: {apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({p_user_id: userId, p_moment_id: momentId}),
  });
  if (!response.ok) throw new AuthError('Moment saved. Retry to queue its capture notification.', 503);
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isAllowedMimeType(value: unknown): value is AllowedMimeType {
  return typeof value === 'string' && (ALLOWED_MIME_TYPES as readonly string[]).includes(value);
}

export function extensionForMime(mimeType: AllowedMimeType): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

export function isOwnedObjectKey(userId: string, objectKey: unknown): objectKey is string {
  return typeof objectKey === 'string'
    && objectKey.startsWith(`moments/${userId}/`)
    && !objectKey.includes('..')
    && !objectKey.includes('//')
    && /^moments\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp)$/i.test(objectKey);
}

export function jsonError(error: unknown, fallbackStatus = 400): Response {
  const status = error instanceof AuthError ? error.status : fallbackStatus;
  const message = error instanceof Error ? error.message : 'Request failed.';
  return Response.json({error: message}, {status});
}

export function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'POST, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
  headers.set('Access-Control-Max-Age', '86400');
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}
