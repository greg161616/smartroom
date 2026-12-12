import {createClient} from 'npm:@supabase/supabase-js@2';
import {createPresignedUrl} from '../_shared/momentR2.ts';
import {
  isValidUuid,
  jsonError,
  readJsonObject,
  requireAuthenticatedUser,
  withCors,
} from '../_shared/momentAuth.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error('APK download service is not configured.');
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {persistSession: false, autoRefreshToken: false},
});

Deno.serve(async request => {
  if (request.method === 'OPTIONS') {
    return withCors(new Response(null, {status: 204}));
  }
  if (request.method !== 'POST') {
    return withCors(Response.json({error: 'Method not allowed.'}, {status: 405}));
  }

  try {
    await requireAuthenticatedUser(request);
    const body = await readJsonObject(request);
    const releaseId = body.release_id;
    if (!isValidUuid(releaseId)) {
      return withCors(Response.json({error: 'A valid release ID is required.'}, {status: 400}));
    }

    const {data: release, error} = await supabase
      .from('app_releases')
      .select('storage_path')
      .eq('id', releaseId)
      .eq('platform', 'android')
      .eq('channel', 'production')
      .maybeSingle();
    if (error) throw new Error('Could not load the APK release.');
    if (!release) return withCors(Response.json({error: 'APK release was not found.'}, {status: 404}));

    const url = await createPresignedUrl({
      method: 'GET',
      objectKey: release.storage_path,
      expiresInSeconds: 600,
    });
    return withCors(Response.json({url, expires_in_seconds: 600}));
  } catch (error) {
    return withCors(jsonError(error));
  }
});
