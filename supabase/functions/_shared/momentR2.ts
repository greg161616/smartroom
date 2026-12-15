const REGION = 'auto';
const SERVICE = 's3';
const encoder = new TextEncoder();

function getR2Config() {
  const accountId = Deno.env.get('R2_ACCOUNT_ID')?.trim();
  const accessKeyId = Deno.env.get('R2_ACCESS_KEY_ID')?.trim();
  const secretAccessKey = Deno.env.get('R2_SECRET_ACCESS_KEY')?.trim();
  const bucketName = Deno.env.get('R2_BUCKET_NAME')?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    throw new Error('Missing server-side R2 environment variables.');
  }
  return {accountId, accessKeyId, secretAccessKey, bucketName, host: `${accountId}.r2.cloudflarestorage.com`};
}

function toBufferSource(value: string | Uint8Array): ArrayBuffer {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string | Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', toBufferSource(value))));
}

async function hmac(key: string | Uint8Array, value: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toBufferSource(key),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(value)));
}

async function signingKey(secretAccessKey: string, dateStamp: string): Promise<Uint8Array> {
  const dateKey = await hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = await hmac(dateKey, REGION);
  const serviceKey = await hmac(regionKey, SERVICE);
  return hmac(serviceKey, 'aws4_request');
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(objectKey: string): string {
  return objectKey.split('/').map(encodeRfc3986).join('/');
}

function amzDates(now = new Date()) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {amzDate: iso, dateStamp: iso.slice(0, 8)};
}

export async function createPresignedUrl({
  method,
  objectKey,
  expiresInSeconds = 900,
  contentType,
  additionalQueryParams = {},
}: {
  method: 'DELETE' | 'GET' | 'POST' | 'PUT';
  objectKey: string;
  expiresInSeconds?: number;
  contentType?: string;
  additionalQueryParams?: Record<string, string>;
}): Promise<string> {
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 3600) {
    throw new Error('R2 signed URL expiry must be between 1 and 3600 seconds.');
  }
  const {accessKeyId, secretAccessKey, bucketName, host} = getR2Config();
  const {amzDate, dateStamp} = amzDates();
  const scope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const canonicalUri = `/${encodeRfc3986(bucketName)}/${encodePath(objectKey)}`;
  const headersToSign: Record<string, string> = {host};
  if (method !== 'GET' && contentType) headersToSign['content-type'] = contentType;
  const sortedHeaderKeys = Object.keys(headersToSign).sort();
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalHeaders = sortedHeaderKeys.map(key => `${key}:${headersToSign[key]}\n`).join('');
  const queryParams: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresInSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
    ...additionalQueryParams,
  };
  const canonicalQuery = Object.keys(queryParams).sort()
    .map(key => `${encodeRfc3986(key)}=${encodeRfc3986(queryParams[key])}`)
    .join('&');
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
  const signature = toHex(await hmac(await signingKey(secretAccessKey, dateStamp), stringToSign));
  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

const R2_MULTIPART_PART_SIZE = 8 * 1024 * 1024;

function escapeXml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

async function abortR2MultipartUpload(objectKey: string, uploadId: string) {
  const response = await fetch(await createPresignedUrl({
    method: 'DELETE',
    objectKey,
    expiresInSeconds: 3600,
    additionalQueryParams: {uploadId},
  }), {method: 'DELETE'});
  if (!response.ok) throw new Error(`R2 multipart upload abort failed with status ${response.status}.`);
}

export async function uploadR2ObjectMultipart({
  objectKey,
  body,
  contentType,
  expectedSize,
  onPart,
}: {
  objectKey: string;
  body: ReadableStream<Uint8Array>;
  contentType: string;
  expectedSize: number;
  onPart: (part: Uint8Array) => void;
}): Promise<void> {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1) {
    throw new Error('R2 multipart upload size is invalid.');
  }
  const initiateResponse = await fetch(await createPresignedUrl({
    method: 'POST',
    objectKey,
    expiresInSeconds: 3600,
    contentType,
    additionalQueryParams: {uploads: ''},
  }), {method: 'POST', headers: {'Content-Type': contentType}});
  if (!initiateResponse.ok) {
    throw new Error(`R2 multipart upload initialization failed with status ${initiateResponse.status}.`);
  }
  const initiateXml = await initiateResponse.text();
  const uploadIdMatch = /<UploadId>([^<]+)<\/UploadId>/.exec(initiateXml);
  const uploadId = uploadIdMatch?.[1]
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim() ?? '';
  if (!uploadId) {
    throw new Error('R2 did not return a valid multipart upload ID.');
  }

  const reader = body.getReader();
  const parts: Array<{partNumber: number; etag: string}> = [];
  let totalBytes = 0;
  let partNumber = 0;
  let partBuffer = new Uint8Array(R2_MULTIPART_PART_SIZE);
  let partLength = 0;
  try {
    const uploadPart = async (part: Uint8Array) => {
      partNumber += 1;
      onPart(part);
      const uploadBody = new Uint8Array(new ArrayBuffer(part.byteLength));
      uploadBody.set(part);
      const response = await fetch(await createPresignedUrl({
        method: 'PUT',
        objectKey,
        expiresInSeconds: 3600,
        additionalQueryParams: {partNumber: String(partNumber), uploadId},
      }), {
        method: 'PUT',
        body: uploadBody,
      });
      if (!response.ok) {
        throw new Error(`R2 multipart part ${partNumber} failed with status ${response.status}.`);
      }
      const etag = response.headers.get('etag');
      if (!etag) throw new Error(`R2 multipart part ${partNumber} did not return an ETag.`);
      parts.push({partNumber, etag});
    };

    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > expectedSize) throw new Error('EAS artifact exceeded its declared size.');
      let valueOffset = 0;
      while (valueOffset < value.byteLength) {
        const copyLength = Math.min(partBuffer.byteLength - partLength, value.byteLength - valueOffset);
        partBuffer.set(value.subarray(valueOffset, valueOffset + copyLength), partLength);
        partLength += copyLength;
        valueOffset += copyLength;
        if (partLength === partBuffer.byteLength) {
          await uploadPart(partBuffer);
          partBuffer = new Uint8Array(R2_MULTIPART_PART_SIZE);
          partLength = 0;
        }
      }
    }
    if (totalBytes !== expectedSize) throw new Error('EAS artifact size did not match its Content-Length.');
    if (partLength > 0) await uploadPart(partBuffer.subarray(0, partLength));
    if (parts.length === 0) throw new Error('EAS artifact was empty.');

    const completionXml = [
      '<CompleteMultipartUpload>',
      ...parts.map(part =>
        `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${escapeXml(part.etag)}</ETag></Part>`),
      '</CompleteMultipartUpload>',
    ].join('');
    const completionResponse = await fetch(await createPresignedUrl({
      method: 'POST',
      objectKey,
      expiresInSeconds: 3600,
      contentType: 'application/xml',
      additionalQueryParams: {uploadId},
    }), {
      method: 'POST',
      headers: {'Content-Type': 'application/xml'},
      body: completionXml,
    });
    const completionBody = await completionResponse.text();
    if (!completionResponse.ok || /<Error(?:\s|>)/i.test(completionBody)) {
      throw new Error(`R2 multipart upload completion failed with status ${completionResponse.status}.`);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    try {
      await abortR2MultipartUpload(objectKey, uploadId);
    } catch (abortError) {
      console.error('Could not abort the incomplete R2 APK multipart upload.', abortError);
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function signedR2Request(method: 'HEAD' | 'DELETE', objectKey: string): Promise<Response> {
  const {accessKeyId, secretAccessKey, bucketName, host} = getR2Config();
  const {amzDate, dateStamp} = amzDates();
  const scope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const canonicalUri = `/${encodeRfc3986(bucketName)}/${encodePath(objectKey)}`;
  const payloadHash = await sha256Hex('');
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
  const signature = toHex(await hmac(await signingKey(secretAccessKey, dateStamp), stringToSign));
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return fetch(`https://${host}${canonicalUri}`, {
    method,
    headers: {
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: authorization,
    },
  });
}

export async function headR2Object(objectKey: string): Promise<{
  exists: boolean;
  contentLength: number;
  contentType: string | null;
}> {
  const response = await signedR2Request('HEAD', objectKey);
  if (response.status === 404) return {exists: false, contentLength: 0, contentType: null};
  if (!response.ok) throw new Error(`R2 HEAD failed with status ${response.status}.`);
  return {
    exists: true,
    contentLength: Number(response.headers.get('content-length') ?? 0),
    contentType: response.headers.get('content-type'),
  };
}

export async function readR2ObjectHeader(objectKey: string): Promise<{
  exists: boolean;
  contentLength: number;
  contentType: string | null;
  bytes: Uint8Array;
}> {
  const metadata = await headR2Object(objectKey);
  if (!metadata.exists) return {exists: false, contentLength: 0, contentType: null, bytes: new Uint8Array()};
  const response = await fetch(await createPresignedUrl({method: 'GET', objectKey, expiresInSeconds: 60}), {
    headers: {Range: 'bytes=0-15'},
  });
  if (response.status === 404) return {exists: false, contentLength: 0, contentType: null, bytes: new Uint8Array()};
  if (!response.ok) throw new Error(`R2 image inspection failed with status ${response.status}.`);

  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    try {
      while (total < 16) {
        const {done, value} = await reader.read();
        if (done || !value) break;
        const chunk = value.subarray(0, Math.max(0, 16 - total));
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {exists: true, contentLength: metadata.contentLength, contentType: metadata.contentType, bytes};
}

export async function readR2ObjectRange(objectKey: string, start: number, end: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new Error('R2 byte range is invalid.');
  }
  const response = await fetch(await createPresignedUrl({method: 'GET', objectKey, expiresInSeconds: 60}), {
    headers: {Range: `bytes=${start}-${end}`},
  });
  if (response.status !== 206) {
    throw new Error(`R2 range request failed with status ${response.status}.`);
  }
  const expectedLength = end - start + 1;
  const contentRange = response.headers.get('content-range');
  const contentRangeMatch = contentRange?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (
    !contentRangeMatch
    || Number(contentRangeMatch[1]) !== start
    || Number(contentRangeMatch[2]) !== end
    || Number(contentRangeMatch[3]) <= end
  ) {
    throw new Error('R2 returned an invalid byte range.');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== expectedLength) throw new Error('R2 returned a truncated byte range.');
  return bytes;
}

export function bytesMatchImageMimeType(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e
      && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mimeType === 'image/webp') {
    return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF'
      && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP';
  }
  return false;
}

export async function copyR2Object(sourceKey: string, destinationKey: string, contentType: string): Promise<void> {
  const {accessKeyId, secretAccessKey, bucketName, host} = getR2Config();
  const {amzDate, dateStamp} = amzDates();
  const scope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const canonicalUri = `/${encodeRfc3986(bucketName)}/${encodePath(destinationKey)}`;
  const payloadHash = await sha256Hex('');
  const copySource = `/${encodeRfc3986(bucketName)}/${encodePath(sourceKey)}`;
  const headersToSign: Record<string, string> = {
    host,
    'content-type': contentType,
    'x-amz-content-sha256': payloadHash,
    'x-amz-copy-source': copySource,
    'x-amz-date': amzDate,
    'x-amz-metadata-directive': 'REPLACE',
  };
  const sortedHeaderKeys = Object.keys(headersToSign).sort();
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalHeaders = sortedHeaderKeys.map(key => `${key}:${headersToSign[key]}\n`).join('');
  const canonicalRequest = ['PUT', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
  const signature = toHex(await hmac(await signingKey(secretAccessKey, dateStamp), stringToSign));
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`https://${host}${canonicalUri}`, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-copy-source': copySource,
      'x-amz-date': amzDate,
      'x-amz-metadata-directive': 'REPLACE',
      Authorization: authorization,
    },
  });
  const result = await response.text();
  if (!response.ok || /<Error(?:\s|>)/i.test(result)) throw new Error(`R2 object copy failed with status ${response.status}.`);
}

export async function deleteR2Object(objectKey: string): Promise<void> {
  const response = await signedR2Request('DELETE', objectKey);
  if (!response.ok && response.status !== 404) throw new Error(`R2 DELETE failed with status ${response.status}.`);
}
