import {
  AuthError,
  jsonError,
  readJsonObject,
  requireAuthenticatedUser,
  supabaseAsUser,
  withCors,
} from '../_shared/momentAuth.ts';

function getSupabaseUrl() {
  const url = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/+$/, '');
  if (!url) throw new AuthError('Supabase function environment is incomplete.', 503);
  return url;
}

async function sendInvite(request: Request): Promise<Response> {
  const {userId, token} = await requireAuthenticatedUser(request);
  const body = await readJsonObject(request);
  if (typeof body.email !== 'string') throw new AuthError('An email address is required.', 400);
  const email = body.email.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError('Enter a valid email address.', 400);
  }

  const created = await supabaseAsUser(token, 'rpc/create_household_email_invite', {
    method: 'POST',
    body: JSON.stringify({p_email: email}),
  });
  if (!created.ok) {
    const message = (await created.text()).slice(0, 1000);
    throw new AuthError(message || 'Could not create the household invitation.', created.status);
  }
  const inviteToken = await created.json() as unknown;
  if (typeof inviteToken !== 'string' || !/^[0-9a-f]{64}$/.test(inviteToken)) {
    throw new AuthError('The invitation service returned an invalid token.', 502);
  }

  const inviteUrl = new URL('mobile://invite');
  inviteUrl.searchParams.set('invite', inviteToken);
  const send = await fetch(`${getSupabaseUrl()}/auth/v1/otp?redirect_to=${encodeURIComponent(inviteUrl.toString())}`, {
    method: 'POST',
    headers: {
      apikey: Deno.env.get('SUPABASE_ANON_KEY')?.trim()
        || Deno.env.get('SUPABASE_PUBLISHABLE_KEY')?.trim()
        || '',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({email, create_user: true}),
  });
  if (!send.ok) {
    const message = (await send.text()).slice(0, 1000);
    const cancelled = await supabaseAsUser(token, 'rpc/cancel_household_email_invite', {
      method: 'POST',
      body: JSON.stringify({p_token: inviteToken}),
    });
    if (!cancelled.ok) {
      console.error('Could not cancel an undelivered household invitation.', {
        userId,
        status: cancelled.status,
      });
    }
    throw new AuthError(message || 'Could not send the invitation email.', send.status);
  }

  return Response.json({sent: true});
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return withCors(new Response(null, {status: 204}));
  if (request.method !== 'POST') {
    return withCors(Response.json({error: 'Method not allowed.'}, {status: 405}));
  }
  try {
    return withCors(await sendInvite(request));
  } catch (error) {
    return withCors(jsonError(error));
  }
});
