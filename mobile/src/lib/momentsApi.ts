import * as FileSystem from 'expo-file-system/legacy';
import {Platform} from 'react-native';
import {supabase} from './supabase';

function apiBaseUrl() {
  const configured = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
  if (!configured) throw new Error('Set EXPO_PUBLIC_SUPABASE_URL to use Instant Moments.');
  return `${configured}/functions/v1/moments-api`;
}

function endpointUrl(path: string) {
  const endpoint = path.replace(/\/+$/, '').split('/').pop();
  if (!endpoint || !['upload-url', 'verify', 'view-urls', 'delete'].includes(endpoint)) {
    throw new Error('Invalid Instant Moments endpoint.');
  }
  return `${apiBaseUrl()}/${endpoint}`;
}

async function authHeaders(includeJson = true) {
  const {data, error} = await supabase.auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in again to manage Instant Moments.');
  const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!publishableKey) throw new Error('Set EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY to use Instant Moments.');
  return {
    Authorization: `Bearer ${token}`,
    apikey: publishableKey,
    ...(includeJson ? {'Content-Type': 'application/json'} : {}),
  };
}

export async function momentsApi<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const headers = await authHeaders();
  const response = await fetch(endpointUrl(path), {
    method,
    headers,
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  const text = await response.text();
  let result: unknown = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      result = null;
    }
  }
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'error' in result
      ? String(result.error)
      : `Instant Moments request failed (${response.status}).`;
    throw new Error(message);
  }
  return result as T;
}

export function uploadMomentImage(
  uploadUrl: string,
  localUri: string,
  mimeType: string,
  onProgress: (progress: number) => void,
): Promise<void> {
  if (Platform.OS === 'web') {
    return new Promise((resolve, reject) => {
      void (async () => {
        try {
          const fileResponse = await fetch(localUri);
          if (!fileResponse.ok) throw new Error('Could not read the queued image.');
          const blob = await fileResponse.blob();
          const request = new XMLHttpRequest();
          request.open('PUT', uploadUrl);
          request.setRequestHeader('Content-Type', mimeType);
          request.timeout = 120_000;
          request.upload.onprogress = event => {
            if (event.lengthComputable && event.total > 0) {
              onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
            }
          };
          request.onerror = () => reject(new Error('Could not upload the image to private storage.'));
          request.ontimeout = () => reject(new Error('Image upload timed out. Retry when you are online.'));
          request.onload = () => {
            if (request.status >= 200 && request.status < 300) {
              onProgress(100);
              resolve();
            } else {
              reject(new Error(`Image upload failed (${request.status}).`));
            }
          };
          request.send(blob);
        } catch (error) {
          reject(error);
        }
      })();
    });
  }

  const task = FileSystem.createUploadTask(
    uploadUrl,
    localUri,
    {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {'Content-Type': mimeType},
    },
    progress => {
      const expected = progress.totalBytesExpectedToSend;
      if (expected > 0) {
        onProgress(Math.min(100, Math.round((progress.totalBytesSent / expected) * 100)));
      }
    },
  );
  return task.uploadAsync().then(response => {
    if (!response || response.status < 200 || response.status >= 300) {
      throw new Error(`Image upload failed (${response?.status ?? 'no response'}).`);
    }
    onProgress(100);
  });
}
