import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImageManipulator from 'expo-image-manipulator';
import {File, Paths} from 'expo-file-system';
import {supabase} from './supabase';

export type Moment = {
  id: string;
  user_id: string;
  posted_by: string | null;
  object_key: string;
  caption: string;
  file_size: number;
  mime_type: 'image/jpeg' | 'image/png' | 'image/webp';
  is_favorite: boolean;
  captured_at: string;
  created_at: string;
  updated_at: string;
};

export type QueuedMoment = {
  id: string;
  localUri: string;
  caption: string;
  capturedAt: string;
  fileSize: number;
  mimeType: 'image/jpeg';
  error?: string;
};

export type SignedViewEntry = {
  url: string;
  expiresAt: number;
};

const TARGET_MAX_BYTES = 300 * 1024; // 300 KB upper target
const QUEUE_KEY_PREFIX = 'smartroom-moments-queue:';
const viewUrlCache = new Map<string, SignedViewEntry>();

export function getApiBaseUrl(): string {
  const configured = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
  if (!configured) throw new Error('EXPO_PUBLIC_SUPABASE_URL is not configured.');
  return `${configured.replace(/\/+$/, '')}/functions/v1/moments-api`;
}

function getPublishableKey(): string {
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!key) throw new Error('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not configured.');
  return key;
}

async function getAccessToken(): Promise<string> {
  const {data, error} = await supabase.auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error('You must be signed in to manage moments.');
  }
  return data.session.access_token;
}

export function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function getFileSizeBytes(uri: string): Promise<number> {
  if (Platform.OS === 'web') {
    const response = await fetch(uri);
    const blob = await response.blob();
    return blob.size;
  }
  const file = new File(uri);
  return file.size ?? 0;
}

export async function compressMomentImage(sourceUri: string): Promise<{
  uri: string;
  fileSize: number;
  mimeType: 'image/jpeg';
}> {
  const qualities = [0.76, 0.62, 0.48, 0.36];
  const widths = [1440, 1200, 960];

  let bestUri = sourceUri;
  let bestSize = 0;

  for (const width of widths) {
    for (const compress of qualities) {
      const result = await ImageManipulator.manipulateAsync(
        sourceUri,
        [{resize: {width}}],
        {compress, format: ImageManipulator.SaveFormat.JPEG},
      );
      const size = await getFileSizeBytes(result.uri);
      bestUri = result.uri;
      bestSize = size;
      if (size > 0 && size <= TARGET_MAX_BYTES) {
        return {uri: bestUri, fileSize: bestSize, mimeType: 'image/jpeg'};
      }
    }
  }

  return {uri: bestUri, fileSize: bestSize, mimeType: 'image/jpeg'};
}

export async function persistLocalMomentCopy(uri: string, momentId: string): Promise<string> {
  if (Platform.OS === 'web') return uri;
  try {
    const source = new File(uri);
    const destination = new File(Paths.document, `moment-queue-${momentId}.jpg`);
    await source.copy(destination);
    return destination.uri;
  } catch {
    return uri;
  }
}

export async function loadUploadQueue(userId: string): Promise<QueuedMoment[]> {
  try {
    const raw = await AsyncStorage.getItem(`${QUEUE_KEY_PREFIX}${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedMoment[]) : [];
  } catch {
    return [];
  }
}

export async function saveUploadQueue(userId: string, queue: QueuedMoment[]): Promise<void> {
  await AsyncStorage.setItem(`${QUEUE_KEY_PREFIX}${userId}`, JSON.stringify(queue));
}

function putWithProgress(
  uploadUrl: string,
  localUri: string,
  mimeType: string,
  onProgress?: (progress: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    fetch(localUri)
      .then(res => res.blob())
      .then(blob => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', uploadUrl);
        xhr.setRequestHeader('Content-Type', mimeType);
        xhr.upload.onprogress = event => {
          if (event.lengthComputable && onProgress) {
            onProgress(Math.min(1, event.loaded / event.total));
          }
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(1);
            resolve();
          } else {
            reject(new Error(`Storage upload failed (${xhr.status}).`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error while uploading image.'));
        xhr.send(blob);
      })
      .catch(reject);
  });
}

export async function uploadMoment({
  momentId,
  localUri,
  fileSize,
  mimeType,
  caption,
  capturedAt,
  onProgress,
}: {
  momentId: string;
  localUri: string;
  fileSize: number;
  mimeType: 'image/jpeg';
  caption: string;
  capturedAt: string;
  onProgress?: (progress: number) => void;
}): Promise<{moment: Moment; viewUrl: string}> {
  const token = await getAccessToken();
  const baseUrl = getApiBaseUrl();

  const urlRes = await fetch(`${baseUrl}/upload-url`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: getPublishableKey(),
    },
    body: JSON.stringify({momentId, mimeType, fileSize}),
  });

  const urlData = (await urlRes.json().catch(() => ({}))) as {
    uploadUrl?: string;
    objectKey?: string;
    error?: string;
    duplicate?: boolean;
  };
  if (!urlRes.ok || !urlData.uploadUrl || !urlData.objectKey) {
    throw new Error(urlData.error || 'Could not request upload URL.');
  }

  await putWithProgress(urlData.uploadUrl, localUri, mimeType, onProgress);

  const verifyRes = await fetch(`${baseUrl}/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: getPublishableKey(),
    },
    body: JSON.stringify({
      momentId,
      objectKey: urlData.objectKey,
      mimeType,
      fileSize,
      caption,
      capturedAt,
    }),
  });

  const verifyData = (await verifyRes.json().catch(() => ({}))) as {
    moment?: Moment;
    viewUrl?: string;
    viewExpiresAt?: number;
    error?: string;
  };

  if (!verifyRes.ok || !verifyData.moment || !verifyData.viewUrl) {
    throw new Error(verifyData.error || 'Could not verify uploaded moment.');
  }

  viewUrlCache.set(verifyData.moment.object_key, {
    url: verifyData.viewUrl,
    expiresAt: verifyData.viewExpiresAt ?? Date.now() + 900_000,
  });

  return {moment: verifyData.moment, viewUrl: verifyData.viewUrl};
}

export async function fetchMoments(userId: string): Promise<Moment[]> {
  const {data, error} = await supabase
    .from('moments')
    .select('*')
    .eq('user_id', userId)
    .order('captured_at', {ascending: false})
    .order('created_at', {ascending: false})
    .limit(120);

  if (error) throw new Error(error.message);
  return (data ?? []) as Moment[];
}

export async function fetchSignedViewUrls(objectKeys: string[]): Promise<Record<string, string>> {
  const now = Date.now();
  const result: Record<string, string> = {};
  const missing: string[] = [];

  for (const key of objectKeys) {
    const cached = viewUrlCache.get(key);
    if (cached && cached.expiresAt - now > 60_000) {
      result[key] = cached.url;
    } else {
      missing.push(key);
    }
  }

  if (missing.length === 0) return result;

  const token = await getAccessToken();
  const baseUrl = getApiBaseUrl();

  for (let i = 0; i < missing.length; i += 60) {
    const batch = missing.slice(i, i + 60);
    const res = await fetch(`${baseUrl}/view-urls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        apikey: getPublishableKey(),
      },
      body: JSON.stringify({objectKeys: batch}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      urls?: Record<string, SignedViewEntry>;
      error?: string;
    };
    if (!res.ok || !data.urls) {
      throw new Error(data.error || 'Could not load moment images.');
    }
    for (const [key, entry] of Object.entries(data.urls)) {
      viewUrlCache.set(key, entry);
      result[key] = entry.url;
    }
  }

  return result;
}

export async function updateMomentCaption(momentId: string, caption: string): Promise<Moment> {
  const {data, error} = await supabase
    .from('moments')
    .update({caption: caption.trim().slice(0, 2000)})
    .eq('id', momentId)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data as Moment;
}

export async function toggleMomentFavorite(momentId: string, isFavorite: boolean): Promise<Moment> {
  const {data, error} = await supabase
    .from('moments')
    .update({is_favorite: isFavorite})
    .eq('id', momentId)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data as Moment;
}

export async function deleteMoment(momentId: string, objectKey: string): Promise<void> {
  const token = await getAccessToken();
  const baseUrl = getApiBaseUrl();

  const res = await fetch(`${baseUrl}/delete`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: getPublishableKey(),
    },
    body: JSON.stringify({momentId}),
  });
  const data = (await res.json().catch(() => ({}))) as {error?: string};
  if (!res.ok) {
    throw new Error(data.error || 'Could not delete moment.');
  }
  viewUrlCache.delete(objectKey);
}
