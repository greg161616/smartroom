// Run with Node 22+ and TypeScript available (the mobile project's dev dependency is sufficient).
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
const momentId = '123e4567-e89b-42d3-a456-426614174001';
const memberId = '123e4567-e89b-42d3-a456-426614174002';
const strangerId = '123e4567-e89b-42d3-a456-426614174003';
const objectKey = `moments/${userId}/${momentId}.jpg`;
const sharedFeedMigration = fs.readFileSync(path.join(__dirname, '../supabase/028.sql'), 'utf8');
const momentNotificationsMigration = fs.readFileSync(path.join(__dirname, '../supabase/029.sql'), 'utf8');
const momentEnhancementsMigration = fs.readFileSync(path.join(__dirname, '../supabase/034.sql'), 'utf8');
const momentFollowupMigration = fs.readFileSync(path.join(__dirname, '../supabase/035.sql'), 'utf8');
const momentsTab = fs.readFileSync(path.join(__dirname, '../mobile/src/components/MomentsTab.tsx'), 'utf8');
const momentSocial = fs.readFileSync(path.join(__dirname, '../mobile/src/components/MomentSocial.tsx'), 'utf8');
const notesPage = fs.readFileSync(path.join(__dirname, '../mobile/src/app/(tabs)/notes.tsx'), 'utf8');
const androidMomentsWidget = fs.readFileSync(path.join(__dirname, '../mobile/src/widgets/MomentsWidget.android.tsx'), 'utf8');

assert.match(androidMomentsWidget, /cornerRadius\(22\)/);
assert.doesNotMatch(androidMomentsWidget, /\bclip\(/);
assert.match(sharedFeedMigration, /add column posted_by uuid/i);
assert.match(sharedFeedMigration, /create table public\.moment_views/i);
assert.match(sharedFeedMigration, /create table public\.moment_reactions/i);
assert.match(sharedFeedMigration, /create table public\.moment_comments/i);
assert.match(sharedFeedMigration, /create or replace function public\.list_unseen_moments/i);
assert.match(sharedFeedMigration, /create or replace function public\.mark_moment_viewed/i);
assert.match(sharedFeedMigration, /posted_by is distinct from auth\.uid\(\)/i);
assert.match(momentNotificationsMigration, /'moment_shared',\s*new\.id/i);
assert.match(momentNotificationsMigration, /member_id is distinct from new\.posted_by/i);
assert.match(momentNotificationsMigration, /module_key = 'moments'\s+and module_access\.enabled/i);
assert.match(momentNotificationsMigration, /shared_notifications_enabled/i);
assert.match(momentNotificationsMigration, /moment-shared:/i);
assert.match(momentNotificationsMigration, /on conflict \(owner_id, dedupe_key\)[\s\S]*do nothing/i);
assert.match(momentNotificationsMigration, /created_at > now\(\) - interval '24 hours'/i);
assert.match(momentNotificationsMigration, /when 'moment_shared' then 'moments'/i);
assert.match(momentNotificationsMigration, /coalesce\(nullif\(trim\(p\.display_name\), ''\), 'Someone'\) \|\| ' shared a moment'/i);
assert.match(momentFollowupMigration, /create or replace function public\.list_moment_member_names/i);
assert.match(momentEnhancementsMigration, /check \(reaction in \('heart', 'haha', 'wow', 'cry', 'angry'\)\)/i);
assert.match(momentFollowupMigration, /select new\.user_id as member_id/i);
assert.doesNotMatch(momentFollowupMigration.match(/create or replace function public\.notify_moment_shared_members[\s\S]*?\n\$\$;/i)?.[0] ?? '', /shared_notifications_enabled/);
assert.match(momentSocial, /list_moment_member_names/);
assert.match(momentSocial, /author_name: names\.get/);
assert.match(momentSocial, /emoji: '❤️'/);
assert.match(momentSocial, /emoji: '😂'/);
assert.match(momentSocial, /emoji: '😮'/);
assert.match(momentSocial, /emoji: '😢'/);
assert.match(momentSocial, /emoji: '😡'/);
const galleryTile = momentsTab.match(/const GalleryTile = React\.memo\(function GalleryTile[\s\S]*?\n  \}\);/)?.[0];
assert.ok(galleryTile, 'Moment gallery tile component exists');
assert.match(galleryTile, /<MomentPhotoPressable/);
assert.match(galleryTile, /recyclingKey=\{uri\}/);
assert.doesNotMatch(galleryTile, /cacheKey:/);
assert.doesNotMatch(galleryTile, /MomentReactionActions|MomentReactionBadges/);
assert.match(galleryTile, /MomentPosterBadge/);
assert.match(momentsTab, /function MomentReactionActions/);
assert.match(momentsTab, /reactionActionButton:.*borderRadius: 21/);
assert.match(momentsTab, /reactionBurst && viewerItem[\s\S]*<ReactionBurst/);
assert.doesNotMatch(momentsTab, /useReactionHoldGesture|ReactionHoverPicker|Hold the photo to react/);
assert.match(momentsTab, /PEEK_DURATION_MS = 24 \* 60 \* 60 \* 1000/);
assert.match(momentsTab, /MAX_PEEK_MOMENTS = 5/);
assert.match(momentsTab, /p_limit: MAX_PEEK_MOMENTS/);
assert.match(momentsTab, /flashMode, setFlashMode.*'off'/);
assert.match(momentsTab, /flash=\{flashMode\}/);
assert.match(momentsTab, /accessibilityLabel=\{flashMode === 'on' \? 'Turn flash off' : 'Turn flash on'\}/);
assert.match(momentsTab, /function MomentGridIcon\(\)/);
assert.match(momentsTab, /styles\.momentGridSquare/);
assert.match(momentsTab, /captureFlightStyle/);
assert.match(momentsTab, /setCaptureFlightUri\(uri\)/);
assert.match(momentsTab, /animateShutter=\{false\}/);
assert.doesNotMatch(momentsTab, /showInstantCaptureFeedback|captureFlashProgress|shutterPulseProgress/);
assert.match(momentsTab, /captureUploadTimers\.current\.add\(uploadTimer\)/);
assert.match(momentsTab, /cameraTopAction[\s\S]*MomentGridIcon/);
assert.doesNotMatch(momentsTab, /FLASH_MODES|label: 'Auto'/);
assert.match(notesPage, /const handleMomentPosted = useCallback/);
assert.match(notesPage, /onMomentPosted=\{handleMomentPosted\}/);
assert.doesNotMatch(notesPage, /onMomentPosted=\{openMomentsGallery\}/);
assert.match(momentsTab, /timestamp \+ PEEK_DURATION_MS > now/);
assert.match(momentsTab, /if \(peekMoments\.length === 0\)\s*\{\s*void openCamera\(\)/);
assert.match(momentsTab, /setPeekMoments\(updateViewUrl\)/);
assert.match(momentsTab, /setPeekSessionMoments\(updateViewUrl\)/);
assert.match(momentsTab, /takePictureAsync\(\{quality: 1, shutterSound: false\}\)/);
assert.match(momentsTab, /accessibilityLabel="Open moments list"/);
assert.doesNotMatch(momentsTab, /ImagePicker|Choose a photo from gallery/);
const cameraCapture = momentsTab.match(/const takeCameraPhoto = async \(\) => \{[\s\S]*?\n  \};/)?.[0];
assert.ok(cameraCapture, 'instant capture handler exists');
assert.doesNotMatch(cameraCapture, /setCameraVisible\(false\)/, 'capturing a moment keeps the camera open');
assert.doesNotMatch(cameraCapture, /ActivityIndicator/, 'the shutter does not show a capture spinner');
assert.match(cameraCapture, /takePictureAsync[\s\S]*startCaptureFlight\(photo\.uri\)[\s\S]*savePhotoImmediately/);
assert.match(momentsTab, /depth === 0 \? '-12deg'/);

globalThis.Deno = {
  env: {
    get(name) {
      return ({
        R2_ACCOUNT_ID: 'test-account',
        R2_ACCESS_KEY_ID: 'test-access-key',
        R2_SECRET_ACCESS_KEY: 'test-secret-key',
        R2_BUCKET_NAME: 'smartroom-moments',
      })[name];
    },
  },
  serve() {},
};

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

function makeAuth(supabaseAsUser, authenticatedUserId = userId) {
  return {
    AuthError,
    MAX_MOMENT_BYTES: 2 * 1024 * 1024,
    extensionForMime: mimeType => mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg',
    isAllowedMimeType: value => value === 'image/jpeg' || value === 'image/png' || value === 'image/webp',
    isValidUuid: value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value),
    isOwnedObjectKey: (owner, key) => typeof key === 'string'
      && key === `moments/${owner}/${momentId}.jpg`,
    jsonError: (error, fallbackStatus = 400) => Response.json(
      {error: error instanceof Error ? error.message : 'Request failed.'},
      {status: error instanceof AuthError ? error.status : fallbackStatus},
    ),
    readJsonObject: request => request.json(),
    requireAuthenticatedUser: async () => ({userId: authenticatedUserId, token: 'user-token'}),
    supabaseAsUser,
    withCors: response => {
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(response.body, {status: response.status, headers});
    },
  };
}

function makeRequest(endpoint, body, method = 'POST') {
  return new Request(`https://test.supabase.co/functions/v1/moments-api/${endpoint}`, {
    method,
    headers: {'Content-Type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
}

async function run() {
  const signatureModule = loadTypeScript('../supabase/functions/_shared/momentR2.ts', {});
  assert.equal(signatureModule.bytesMatchImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0]), 'image/jpeg'), true);
  assert.equal(signatureModule.bytesMatchImageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), 'image/jpeg'), false);
  const signedUrl = await signatureModule.createPresignedUrl({method: 'GET', objectKey});
  assert.match(signedUrl, /^https:\/\/test-account\.r2\.cloudflarestorage\.com\/smartroom-moments\//);
  assert.match(new URL(signedUrl).searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);

  let inserted = 0;
  let deletedObjects = 0;
  let finalExists = false;
  let storedRows = [];
  let inspectResult = {
    exists: true,
    contentLength: 20,
    contentType: 'image/jpeg',
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0]),
  };
  const database = async (_token, pathValue, init = {}) => {
    if (pathValue === 'rpc/has_household_module_access') return Response.json(true);
    if (init.method === 'POST') {
      inserted += 1;
      const row = {...JSON.parse(init.body), created_at: new Date().toISOString(), updated_at: new Date().toISOString()};
      storedRows = [row];
      return Response.json([row]);
    }
    if (init.method === 'DELETE') {
      storedRows = [];
      return new Response(null, {status: 204});
    }
    if (pathValue.includes('select=object_key')) {
      return Response.json(storedRows.map(row => ({object_key: row.object_key})));
    }
    return Response.json(storedRows);
  };
  const authModule = makeAuth(database);
  const r2Module = {
    bytesMatchImageMimeType: signatureModule.bytesMatchImageMimeType,
    copyR2Object: async () => {},
    createPresignedUrl: async () => 'https://r2.example/signed',
    deleteR2Object: async () => { deletedObjects += 1; },
    headR2Object: async () => ({exists: finalExists, contentLength: 20, contentType: 'image/jpeg'}),
    readR2ObjectHeader: async () => inspectResult,
  };
  const api = loadTypeScript('../supabase/functions/moments-api/index.ts', {
    '../_shared/momentAuth.ts': authModule,
    '../_shared/momentR2.ts': r2Module,
  });

  const validPayload = {
    ownerId: userId,
    momentId,
    objectKey,
    uploadKey: `moment-uploads/${userId}/${momentId}.jpg`,
    mimeType: 'image/jpeg',
    fileSize: 20,
    caption: 'A private photo',
    capturedAt: '2025-02-01T10:00:00.000Z',
  };
  const success = await api.handleRequest(makeRequest('verify', validPayload));
  assert.equal(success.status, 200);
  assert.equal(success.headers.get('access-control-allow-origin'), '*');
  assert.equal((await success.json()).moment.object_key, objectKey);
  assert.equal(inserted, 1);
  assert.equal(storedRows[0].posted_by, userId, 'the authenticated posting account is recorded as author');
  assert.equal(deletedObjects, 1, 'staging uploads are removed after finalization');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../supabase/functions/moments-api/index.ts'), 'utf8'), /queueMomentCapturePush/);

  finalExists = true;
  const duplicate = await api.handleRequest(makeRequest('verify', {...validPayload, fromCamera: false}));
  assert.equal(duplicate.status, 200, 'a retried verification is idempotent');
  assert.equal(inserted, 1);
  storedRows = [];
  finalExists = false;

  const mismatchedSize = await api.handleRequest(makeRequest('verify', {...validPayload, fileSize: 21, fromCamera: true}));
  assert.equal(mismatchedSize.status, 400);
  assert.equal(inserted, 1);
  assert.equal(deletedObjects, 3, 'invalid uploaded objects are removed');

  inspectResult = {...inspectResult, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47])};
  const wrongSignature = await api.handleRequest(makeRequest('verify', validPayload));
  assert.equal(wrongSignature.status, 400);
  assert.equal(deletedObjects, 4, 'signature mismatches are removed');
  inspectResult = {...inspectResult, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0])};

  const wrongId = await api.handleRequest(makeRequest('verify', {
    ...validPayload,
    objectKey: `moments/${userId}/${momentId.slice(0, -1)}2.jpg`,
  }));
  assert.equal(wrongId.status, 403);
  assert.equal(deletedObjects, 4, 'invalid ownership/key pairs do not delete objects');

  const cameraPayload = {...validPayload, fromCamera: true};
  const cameraVerified = await api.handleRequest(makeRequest('verify', cameraPayload));
  assert.equal(cameraVerified.status, 200);
  assert.equal(storedRows.length, 1, 'camera uploads are saved without notifying the poster');
  assert.equal(inserted, 2);

  finalExists = true;
  const retryUrl = await api.handleRequest(makeRequest('upload-url', cameraPayload));
  assert.equal(retryUrl.status, 200);
  assert.equal((await retryUrl.json()).alreadyUploaded, true, 'retry skips uploading the saved photo');
  const recovered = await api.handleRequest(makeRequest('verify', cameraPayload));
  assert.equal(recovered.status, 200);
  assert.equal(inserted, 2, 'camera recovery reuses the saved moment');

  let deleteStorageCalls = 0;
  const peerMoment = {id: momentId, user_id: userId, posted_by: memberId, object_key: objectKey, mime_type: 'image/jpeg'};
  const deleteApiFor = actorId => loadTypeScript('../supabase/functions/moments-api/index.ts', {
    '../_shared/momentAuth.ts': makeAuth(async (_token, pathValue, init = {}) => {
      if (pathValue === 'rpc/has_household_module_access') return Response.json(true);
      if (init.method === 'DELETE') return new Response(null, {status: 204});
      return Response.json([peerMoment]);
    }, actorId),
    '../_shared/momentR2.ts': {
      ...r2Module,
      deleteR2Object: async () => { deleteStorageCalls += 1; },
    },
  });
  const unauthorizedDelete = await deleteApiFor(strangerId).handleRequest(
    makeRequest('delete', {ownerId: userId, momentId}, 'DELETE'),
  );
  assert.equal(unauthorizedDelete.status, 403, await unauthorizedDelete.clone().text());
  assert.equal(deleteStorageCalls, 0, 'unauthorized deletion must not remove the photo from R2');
  const authorDelete = await deleteApiFor(memberId).handleRequest(
    makeRequest('delete', {ownerId: userId, momentId}, 'DELETE'),
  );
  assert.equal(authorDelete.status, 200, 'the moment author can delete their own post');
  assert.equal(deleteStorageCalls, 2);

  let signedUrlCount = 0;
  const viewApi = loadTypeScript('../supabase/functions/moments-api/index.ts', {
    '../_shared/momentAuth.ts': makeAuth(async (_token, pathValue) =>
      pathValue === 'rpc/has_household_module_access' ? Response.json(true) : Response.json([])),
    '../_shared/momentR2.ts': {
      ...r2Module,
      createPresignedUrl: async () => {
        signedUrlCount += 1;
        return 'https://r2.example/signed';
      },
    },
  });
  const missingMoment = await viewApi.handleRequest(makeRequest('view-urls', {objectKeys: [objectKey]}));
  assert.equal(missingMoment.status, 404);
  assert.equal(signedUrlCount, 0, 'signed URLs are not issued for missing metadata');

  const deniedApi = loadTypeScript('../supabase/functions/moments-api/index.ts', {
    '../_shared/momentAuth.ts': makeAuth(async (_token, pathValue) =>
      pathValue === 'rpc/has_household_module_access' ? Response.json(false) : Response.json([])),
    '../_shared/momentR2.ts': r2Module,
  });
  const denied = await deniedApi.handleRequest(makeRequest('upload-url', {
    ...validPayload,
    ownerId: '123e4567-e89b-42d3-a456-426614174099',
  }));
  assert.equal(denied.status, 403, 'Moment uploads require explicit module access to the requested workspace');

  const wrongMethod = await api.handleRequest(makeRequest('upload-url', undefined, 'GET'));
  assert.equal(wrongMethod.status, 405);
  console.log('Instant Moments Supabase Edge Function checks passed (R2 signing, ownership, verification, cleanup, and retry safety).');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
