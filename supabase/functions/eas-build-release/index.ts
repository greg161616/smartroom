import {createClient} from 'npm:@supabase/supabase-js@2';
import {readAndroidApkMetadata} from '../_shared/apkManifest.ts';
import {createPresignedUrl} from '../_shared/momentR2.ts';

const WEBHOOK_BODY_LIMIT = 64 * 1024;
const APK_LIMIT = 100 * 1024 * 1024;
const APK_CONTENT_TYPE = 'application/vnd.android.package-archive';
const encoder = new TextEncoder();

type EASBuildWebhook = {
  id?: unknown;
  platform?: unknown;
  status?: unknown;
  artifacts?: {buildUrl?: unknown};
  metadata?: {
    appIdentifier?: unknown;
    appVersion?: unknown;
    appBuildVersion?: unknown;
    runtimeVersion?: unknown;
    buildProfile?: unknown;
    channel?: unknown;
    distribution?: unknown;
    message?: unknown;
  };
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
}

async function verifySignature(body: string, header: string, secret: string) {
  const match = /^sha1=([0-9a-f]{40})$/i.exec(header);
  if (!match) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    {name: 'HMAC', hash: 'SHA-1'},
    false,
    ['verify'],
  );
  const signature = new Uint8Array(match[1].match(/.{2}/g)!.map(byte => Number.parseInt(byte, 16)));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(body));
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function releaseBuildNumber(value: unknown) {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

Deno.serve(async request => {
  if (request.method !== 'POST') return jsonResponse({error: 'Method not allowed.'}, 405);

  const secret = Deno.env.get('EAS_WEBHOOK_SECRET')?.trim();
  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim();
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!secret || secret.length < 16 || !supabaseUrl || !serviceRoleKey) {
    return jsonResponse({error: 'APK release webhook is not configured.'}, 503);
  }

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > WEBHOOK_BODY_LIMIT) return jsonResponse({error: 'Webhook payload is too large.'}, 413);

  const rawBody = await request.text();
  if (encoder.encode(rawBody).byteLength > WEBHOOK_BODY_LIMIT) {
    return jsonResponse({error: 'Webhook payload is too large.'}, 413);
  }
  const signature = request.headers.get('expo-signature') ?? '';
  if (!await verifySignature(rawBody, signature, secret)) {
    return jsonResponse({error: 'Invalid EAS webhook signature.'}, 401);
  }

  let payload: EASBuildWebhook;
  try {
    payload = JSON.parse(rawBody) as EASBuildWebhook;
  } catch {
    return jsonResponse({error: 'Invalid webhook JSON.'}, 400);
  }

  const metadata = payload.metadata;
  if (
    payload.status !== 'finished'
    || payload.platform !== 'android'
    || metadata?.appIdentifier !== 'com.smartroom.iot'
    || metadata.buildProfile !== 'smartroom-apk'
    || metadata.distribution !== 'internal'
    || metadata.channel !== 'production'
  ) {
    return jsonResponse({ignored: true, reason: 'Build is not a production SmartRoom APK.'}, 202);
  }

  const buildId = isUuid(payload.id) ? payload.id.toLowerCase() : null;
  const buildNumber = releaseBuildNumber(metadata.appBuildVersion);
  const appVersion = typeof metadata.appVersion === 'string' ? metadata.appVersion.trim() : '';
  const artifactUrl = typeof payload.artifacts?.buildUrl === 'string' ? payload.artifacts.buildUrl : '';
  if (!buildId || !buildNumber || !appVersion || appVersion.length > 64) {
    return jsonResponse({error: 'Build version metadata is invalid.'}, 400);
  }

  let parsedArtifactUrl: URL;
  try {
    parsedArtifactUrl = new URL(artifactUrl);
  } catch {
    return jsonResponse({error: 'Build artifact URL is invalid.'}, 400);
  }
  if (
    parsedArtifactUrl.protocol !== 'https:'
    || parsedArtifactUrl.hostname !== 'expo.dev'
    || !parsedArtifactUrl.pathname.startsWith('/artifacts/eas/')
    || !parsedArtifactUrl.pathname.toLowerCase().endsWith('.apk')
  ) {
    return jsonResponse({error: 'Build artifact is not a trusted Expo APK.'}, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {persistSession: false, autoRefreshToken: false},
  });
  const {data: existing, error: existingError} = await supabase
    .from('app_releases')
    .select('id')
    .eq('eas_build_id', buildId)
    .maybeSingle();
  if (existingError) return jsonResponse({error: 'Could not check the published build.'}, 503);
  if (existing) return jsonResponse({published: true, duplicate: true});

  const {data: latest, error: latestError} = await supabase
    .from('app_releases')
    .select('build_number')
    .eq('platform', 'android')
    .eq('channel', 'production')
    .order('build_number', {ascending: false})
    .limit(1)
    .maybeSingle();
  if (latestError) return jsonResponse({error: 'Could not check the latest release.'}, 503);
  if (latest && buildNumber <= latest.build_number) {
    return jsonResponse({ignored: true, reason: 'Build number is not newer than the published APK.'}, 202);
  }

  const artifactResponse = await fetch(parsedArtifactUrl);
  if (!artifactResponse.ok) return jsonResponse({error: 'Could not download the EAS build artifact.'}, 502);
  const artifactLength = Number(artifactResponse.headers.get('content-length') ?? 0);
  if (artifactLength > APK_LIMIT) return jsonResponse({error: 'APK exceeds the release size limit.'}, 413);

  const apk = new Uint8Array(await artifactResponse.arrayBuffer());
  if (
    apk.byteLength < 4
    || apk.byteLength > APK_LIMIT
    || apk[0] !== 0x50
    || apk[1] !== 0x4b
    || apk[2] !== 0x03
    || apk[3] !== 0x04
  ) {
    return jsonResponse({error: 'Downloaded artifact is not a valid APK file.'}, 422);
  }

  let actualApk: Awaited<ReturnType<typeof readAndroidApkMetadata>>;
  try {
    actualApk = await readAndroidApkMetadata(apk);
  } catch (manifestError) {
    return jsonResponse({
      error: manifestError instanceof Error ? manifestError.message : 'APK manifest validation failed.',
    }, 422);
  }
  if (
    actualApk.packageName !== 'com.smartroom.iot'
    || actualApk.versionName !== appVersion
    || actualApk.versionCode !== buildNumber
  ) {
    return jsonResponse({error: 'APK manifest does not match the successful EAS build metadata.'}, 422);
  }
  const runtimeVersion = typeof metadata.runtimeVersion === 'string' && metadata.runtimeVersion.trim()
    ? metadata.runtimeVersion.trim()
    : appVersion;
  const checksum = await crypto.subtle.digest('SHA-256', apk);
  const sha256 = Array.from(new Uint8Array(checksum), value => value.toString(16).padStart(2, '0')).join('');
  const publishedAt = new Date().toISOString();

  const storagePath = `app-releases/${buildId}.apk`;
  const uploadUrl = await createPresignedUrl({
    method: 'PUT',
    objectKey: storagePath,
    expiresInSeconds: 900,
    contentType: APK_CONTENT_TYPE,
  });
  const uploadResponse = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {'Content-Type': APK_CONTENT_TYPE},
    body: apk,
  });
  if (!uploadResponse.ok) return jsonResponse({error: 'Could not store the APK release.'}, 502);

  const releaseNotes = typeof metadata.message === 'string' ? metadata.message.trim().slice(0, 500) : '';
  const {error: insertError} = await supabase.from('app_releases').insert({
    eas_build_id: buildId,
    platform: 'android',
    channel: 'production',
    app_version: actualApk.versionName,
    build_number: actualApk.versionCode,
    storage_path: storagePath,
    release_notes: releaseNotes,
    version_name: actualApk.versionName,
    version_code: actualApk.versionCode,
    runtime_version: runtimeVersion,
    apk_path: storagePath,
    apk_size: apk.byteLength,
    sha256,
    min_sdk_version: actualApk.minSdkVersion,
    is_mandatory: false,
    is_published: true,
    published_at: publishedAt,
  });
  if (insertError?.code === '23505') {
    return jsonResponse({ignored: true, reason: 'Build number was already published.'}, 202);
  }
  if (insertError) return jsonResponse({error: 'Could not publish the APK release.'}, 503);

  return jsonResponse({published: true}, 201);
});
