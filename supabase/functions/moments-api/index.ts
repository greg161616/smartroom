import {
  AuthError,
  MAX_MOMENT_BYTES,
  extensionForMime,
  isAllowedMimeType,
  isOwnedObjectKey,
  isValidUuid,
  jsonError,
  readJsonObject,
  requireAuthenticatedUser,
  supabaseAsUser,
  withCors,
} from '../_shared/momentAuth.ts';
import {
  bytesMatchImageMimeType,
  copyR2Object,
  createPresignedUrl,
  deleteR2Object,
  headR2Object,
  readR2ObjectHeader,
} from '../_shared/momentR2.ts';

type MomentRow = Record<string, unknown> & {
  id: string;
  user_id: string;
  posted_by: string | null;
  object_key: string;
  file_size: number;
  mime_type: string;
};

async function findMoment(token: string, filter: string) {
  const response = await supabaseAsUser(token, `moments?select=id,object_key&${filter}&limit=1`);
  if (!response.ok) throw new AuthError('Could not verify moment uniqueness.', 502);
  return await response.json() as {id: string; object_key: string}[];
}

async function requireWorkspaceOwnerId(
  body: Record<string, unknown>,
  userId: string,
  token: string,
): Promise<string> {
  const ownerId = body.ownerId === undefined ? userId : body.ownerId;
  if (!isValidUuid(ownerId)) throw new AuthError('Invalid workspace owner ID.', 400);
  const access = await supabaseAsUser(token, 'rpc/has_household_module_access', {
    method: 'POST',
    body: JSON.stringify({p_owner_id: ownerId, p_module_key: 'moments'}),
  });
  if (!access.ok) throw new AuthError('Could not verify Moment workspace access.', 502);
  if (await access.json() !== true) throw new AuthError('Moment workspace access is disabled.', 403);
  return ownerId;
}

async function uploadUrl(body: Record<string, unknown>, ownerId: string, token: string): Promise<Response> {
  const mimeType = body.mimeType;
  const fileSize = body.fileSize;
  const momentId = body.momentId === undefined ? crypto.randomUUID() : body.momentId;
  if (!isValidUuid(momentId)) throw new AuthError('Invalid moment ID.', 400);
  if (!isAllowedMimeType(mimeType)) throw new AuthError('Unsupported image type. Use JPEG, PNG, or WebP.', 400);
  if (typeof fileSize !== 'number' || !Number.isInteger(fileSize) || fileSize <= 0 || fileSize > MAX_MOMENT_BYTES) {
    throw new AuthError(`Image size must be between 1 byte and ${MAX_MOMENT_BYTES} bytes.`, 400);
  }

  const extension = extensionForMime(mimeType);
  const objectKey = `moments/${ownerId}/${momentId}.${extension}`;
  const uploadKey = `moment-uploads/${ownerId}/${momentId}.${extension}`;
  const existingId = await findMoment(token, `id=eq.${momentId}`);
  let recoverExisting = false;
  if (existingId.length > 0) {
    if (existingId[0].object_key !== objectKey) throw new AuthError('This moment ID is already in use.', 409);
    const [finalObject, stagedObject] = await Promise.all([headR2Object(objectKey), headR2Object(uploadKey)]);
    if (finalObject.exists || stagedObject.exists) {
      return Response.json({momentId, objectKey, uploadKey, alreadyUploaded: true});
    }
    recoverExisting = true;
  }
  if (!recoverExisting) {
    const existingKey = await findMoment(token, `object_key=eq.${encodeURIComponent(objectKey)}`);
    if (existingKey.length > 0) throw new AuthError('This moment image has already been uploaded.', 409);
  }

  const expiresIn = 300;
  const url = await createPresignedUrl({
    method: 'PUT',
    objectKey: uploadKey,
    expiresInSeconds: expiresIn,
    contentType: mimeType,
  });
  return Response.json({momentId, objectKey, uploadKey, uploadUrl: url, expiresIn});
}

async function removeUploadObject(objectKey: string) {
  try {
    await deleteR2Object(objectKey);
  } catch (error) {
    console.error('Failed to clean up a Moment upload object.', {objectKey, error});
    throw new AuthError('Upload cleanup failed. Retry the request or contact support.', 502);
  }
}

async function inspectUpload(uploadKey: string, mimeType: string, fileSize: number) {
  const inspected = await readR2ObjectHeader(uploadKey);
  const valid = inspected.exists
    && inspected.contentLength > 0
    && inspected.contentLength <= MAX_MOMENT_BYTES
    && inspected.contentLength === fileSize
    && inspected.contentType?.split(';', 1)[0].trim().toLowerCase() === mimeType
    && bytesMatchImageMimeType(inspected.bytes, mimeType);
  if (!valid) {
    await removeUploadObject(uploadKey);
    throw new AuthError('Uploaded file type or size did not match the request.', 400);
  }
  return inspected;
}

async function verifySuccess(moment: MomentRow, objectKey: string): Promise<Response> {
  const expiresIn = 900;
  return Response.json({
    moment,
    viewUrl: await createPresignedUrl({method: 'GET', objectKey, expiresInSeconds: expiresIn}),
    viewExpiresAt: Date.now() + expiresIn * 1000,
  });
}

async function findMomentById(token: string, momentId: string) {
  const response = await supabaseAsUser(token, `moments?select=*&id=eq.${momentId}&limit=1`);
  if (!response.ok) throw new AuthError('Could not check existing moment metadata.', 502);
  return await response.json() as MomentRow[];
}

async function completeExistingMoment(
  existing: MomentRow,
  objectKey: string,
  uploadKey: string,
  mimeType: string,
  fileSize: number,
): Promise<Response> {
  if (existing.object_key !== objectKey || existing.mime_type !== mimeType || existing.file_size !== fileSize) {
    throw new AuthError('Moment ID is already associated with different image metadata.', 409);
  }
  if (!(await headR2Object(objectKey)).exists) {
    await inspectUpload(uploadKey, mimeType, fileSize);
    await copyR2Object(uploadKey, objectKey, mimeType);
  }
  await removeUploadObject(uploadKey);
  return verifySuccess(existing, objectKey);
}

async function verifyUpload(
  body: Record<string, unknown>,
  ownerId: string,
  userId: string,
  token: string,
): Promise<Response> {
  const {momentId, objectKey, uploadKey, mimeType, fileSize} = body;
  const caption = body.caption === undefined ? '' : body.caption;
  const capturedAtRaw = body.capturedAt === undefined ? new Date().toISOString() : body.capturedAt;
  if (!isValidUuid(momentId)) throw new AuthError('Invalid moment ID.', 400);
  if (!isOwnedObjectKey(ownerId, objectKey)) throw new AuthError('Unauthorized object key.', 403);
  if (!isAllowedMimeType(mimeType)) throw new AuthError('Unsupported image type.', 400);
  if (typeof fileSize !== 'number' || !Number.isInteger(fileSize) || fileSize <= 0 || fileSize > MAX_MOMENT_BYTES) {
    throw new AuthError('Invalid image size.', 400);
  }
  const extension = extensionForMime(mimeType);
  const expectedObjectKey = `moments/${ownerId}/${momentId}.${extension}`;
  const expectedUploadKey = `moment-uploads/${ownerId}/${momentId}.${extension}`;
  if (objectKey !== expectedObjectKey || uploadKey !== expectedUploadKey) {
    throw new AuthError('Moment ID does not match the storage key.', 400);
  }
  if (typeof caption !== 'string' || caption.length > 2000) {
    throw new AuthError('Caption must be 2000 characters or fewer.', 400);
  }
  if (typeof capturedAtRaw !== 'string' || !Number.isFinite(Date.parse(capturedAtRaw))) {
    throw new AuthError('Invalid capture date.', 400);
  }
  const capturedAt = new Date(capturedAtRaw).toISOString();
  const existingRows = await findMomentById(token, momentId);
  if (existingRows.length > 0) {
    return completeExistingMoment(existingRows[0], objectKey, uploadKey, mimeType, fileSize);
  }

  const inspected = await inspectUpload(uploadKey, mimeType, fileSize);
  const insertResponse = await supabaseAsUser(token, 'moments', {
    method: 'POST',
    headers: {Prefer: 'return=representation'},
    body: JSON.stringify({
      id: momentId,
      user_id: ownerId,
      posted_by: userId,
      object_key: objectKey,
      caption: caption.trim(),
      file_size: inspected.contentLength,
      mime_type: mimeType,
      is_favorite: false,
      captured_at: capturedAt,
    }),
  });
  if (!insertResponse.ok) {
    const concurrentRows = await findMomentById(token, momentId);
    if (concurrentRows.length > 0) {
      return completeExistingMoment(concurrentRows[0], objectKey, uploadKey, mimeType, fileSize);
    }
    console.error('Could not save Moment metadata.', {status: insertResponse.status});
    await removeUploadObject(uploadKey);
    throw new AuthError('Could not save Moment metadata; the uploaded image was removed.', 502);
  }

  const inserted = await insertResponse.json() as MomentRow[];
  if (inserted.length !== 1 || inserted[0].object_key !== objectKey) {
    await removeUploadObject(uploadKey);
    throw new AuthError('Moment metadata was not saved correctly; the uploaded image was removed.', 502);
  }

  try {
    await copyR2Object(uploadKey, objectKey, mimeType);
  } catch (finalizeError) {
    try {
      const rollback = await supabaseAsUser(token, `moments?id=eq.${momentId}&user_id=eq.${ownerId}`, {method: 'DELETE'});
      if (!rollback.ok) throw new AuthError('Moment finalization failed; retry to complete or remove this upload.', 502);
    } catch (rollbackError) {
      if (rollbackError instanceof AuthError) throw rollbackError;
      console.error('Could not roll back incomplete Moment metadata.', {momentId, rollbackError});
      throw new AuthError('Moment finalization failed; retry to complete or remove this upload.', 502);
    }
    try {
      await deleteR2Object(objectKey);
    } catch (cleanupError) {
      console.error('Could not remove incomplete final Moment object.', {objectKey, cleanupError});
      throw new AuthError('Moment finalization failed and storage cleanup is incomplete. Retry the request.', 502);
    }
    await removeUploadObject(uploadKey);
    console.error('Could not finalize Moment storage.', finalizeError);
    throw new AuthError('Could not finalize Moment storage; retry the upload.', 502);
  }

  await removeUploadObject(uploadKey);
  return verifySuccess(inserted[0], objectKey);
}

async function viewUrls(body: Record<string, unknown>, ownerId: string, token: string): Promise<Response> {
  if (!Array.isArray(body.objectKeys)) throw new AuthError('objectKeys array is required.', 400);
  if (body.objectKeys.length > 60) throw new AuthError('At most 60 image keys may be requested at once.', 400);
  const uniqueKeys = new Set<string>();
  for (const key of body.objectKeys) {
    if (!isOwnedObjectKey(ownerId, key)) throw new AuthError('Unauthorized object key requested.', 403);
    uniqueKeys.add(key);
  }
  const keys = [...uniqueKeys];
  if (!keys.length) return Response.json({urls: {}});

  const params = new URLSearchParams({
    select: 'object_key',
    user_id: `eq.${ownerId}`,
    object_key: `in.(${keys.map(key => `"${key}"`).join(',')})`,
  });
  const lookup = await supabaseAsUser(token, `moments?${params.toString()}`);
  if (!lookup.ok) throw new AuthError('Could not verify Moment ownership.', 502);
  const rows = await lookup.json() as {object_key: string}[];
  const ownedKeys = new Set(rows.map(row => row.object_key));
  if (ownedKeys.size !== keys.length || keys.some(key => !ownedKeys.has(key))) {
    throw new AuthError('One or more moments were not found.', 404);
  }

  const expiresAt = Date.now() + 900_000;
  const urls: Record<string, {url: string; expiresAt: number}> = {};
  for (const key of keys) {
    urls[key] = {url: await createPresignedUrl({method: 'GET', objectKey: key, expiresInSeconds: 900}), expiresAt};
  }
  return Response.json({urls});
}

async function deleteMoment(
  body: Record<string, unknown>,
  ownerId: string,
  userId: string,
  token: string,
): Promise<Response> {
  const momentId = body.momentId;
  if (!isValidUuid(momentId)) throw new AuthError('Valid momentId is required.', 400);
  const lookup = await supabaseAsUser(
    token,
    `moments?select=id,user_id,posted_by,object_key,mime_type&id=eq.${momentId}&user_id=eq.${ownerId}&limit=1`,
  );
  if (!lookup.ok) throw new AuthError('Could not look up moment.', 502);
  const rows = await lookup.json() as {
    id: string;
    user_id: string;
    posted_by: string | null;
    object_key: string;
    mime_type: string;
  }[];
  if (!rows.length) throw new AuthError('Moment not found.', 404);
  const target = rows[0];
  if (target.posted_by !== userId && target.user_id !== userId) {
    throw new AuthError('Only the moment author or workspace owner can delete this moment.', 403);
  }
  if (!isOwnedObjectKey(ownerId, target.object_key)) throw new AuthError('Invalid moment object key.', 403);
  if (!isAllowedMimeType(target.mime_type)) throw new AuthError('Invalid moment image type.', 502);
  await deleteR2Object(target.object_key);
  await deleteR2Object(`moment-uploads/${ownerId}/${momentId}.${extensionForMime(target.mime_type)}`);
  const deletion = await supabaseAsUser(token, `moments?id=eq.${momentId}&user_id=eq.${ownerId}`, {method: 'DELETE'});
  if (!deletion.ok) throw new AuthError('Image was deleted, but moment metadata could not be removed. Retry deletion.', 502);
  return Response.json({deleted: true, id: momentId});
}

export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return withCors(new Response(null, {status: 204}));
  const endpoint = new URL(request.url).pathname.replace(/\/+$/, '').split('/').pop();
  const method = endpoint === 'delete' ? 'DELETE' : 'POST';
  if (!['upload-url', 'verify', 'view-urls', 'delete'].includes(endpoint ?? '')) {
    return withCors(Response.json({error: 'Endpoint or method not found.'}, {status: 404}));
  }
  if (request.method !== method) {
    return withCors(Response.json({error: 'Method not allowed.'}, {status: 405, headers: {Allow: method}}));
  }

  try {
    const {userId, token} = await requireAuthenticatedUser(request);
    const body = await readJsonObject(request);
    const ownerId = await requireWorkspaceOwnerId(body, userId, token);
    let response: Response;
    switch (endpoint) {
      case 'upload-url':
        response = await uploadUrl(body, ownerId, token);
        break;
      case 'verify': {
        response = await verifyUpload(body, ownerId, userId, token);
        break;
      }
      case 'view-urls':
        response = await viewUrls(body, ownerId, token);
        break;
      case 'delete':
        response = await deleteMoment(body, ownerId, userId, token);
        break;
      default:
        return withCors(Response.json({error: 'Endpoint not found.'}, {status: 404}));
    }
    return withCors(response);
  } catch (error) {
    return withCors(jsonError(error, 502));
  }
}

Deno.serve(handleRequest);
