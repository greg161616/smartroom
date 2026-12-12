import * as FileSystem from 'expo-file-system/legacy';
import {Platform} from 'react-native';
import {supabase} from './supabase';
import type {PendingVoiceNote} from './voiceNotesQueue';

export const VOICE_NOTES_BUCKET = 'voice-notes';
const MAX_TRANSCRIPTION_BYTES = 25_000_000;

export type VoiceLanguage = 'English' | 'Tagalog' | 'Taglish' | 'Other' | 'unknown';
export type VoiceActionItem = {task: string; deadline_text: string | null; due_at: string | null};
export type VoiceDeadline = {text: string; due_at: string | null};
export type VoiceNoteRecord = {
  id: string;
  user_id: string;
  title: string;
  transcript: string;
  summary: string;
  key_points: string[];
  important_details: string[];
  action_items: VoiceActionItem[];
  deadlines: VoiceDeadline[];
  tags: string[];
  audio_path: string | null;
  audio_mime_type: string;
  duration: number;
  language: VoiceLanguage;
  status: 'queued' | 'uploading' | 'transcribing' | 'summarizing' | 'completed' | 'failed';
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

type ErrorResponseLike = {
  clone?: () => ErrorResponseLike;
  json?: () => Promise<unknown>;
  status?: unknown;
  text?: () => Promise<string>;
};

function isErrorResponseLike(value: unknown): value is ErrorResponseLike {
  return typeof value === 'object' && value !== null;
}

function responseErrorMessage(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if ('error' in body && typeof body.error === 'string') return body.error;
  if ('message' in body && typeof body.message === 'string') return body.message;
  return null;
}

async function functionErrorMessage(error: unknown) {
  const originalMessage = error instanceof Error ? error.message : String(error);
  const context = typeof error === 'object' && error !== null && 'context' in error
    ? error.context
    : null;
  if (!isErrorResponseLike(context)) {
    return `${originalMessage}. Check Supabase Edge Function logs for voice-notes-process.`;
  }

  const response = typeof context.clone === 'function' ? context.clone() : context;
  const status = typeof context.status === 'number' ? ` (HTTP ${context.status})` : '';
  const fallback = `${originalMessage}${status}. Check Supabase Edge Function logs for voice-notes-process.`;
  let body: unknown;
  if (typeof response.text === 'function') {
    let text: string;
    try {
      text = await response.text();
    } catch (readError) {
      return `${fallback} Could not read the response body: ${readError instanceof Error ? readError.message : String(readError)}`;
    }
    try {
      body = JSON.parse(text);
    } catch {
      return `${fallback} The function returned a non-JSON error response.`;
    }
  } else if (typeof response.json === 'function') {
    try {
      body = await response.json();
    } catch (readError) {
      return `${fallback} Could not read the response body: ${readError instanceof Error ? readError.message : String(readError)}`;
    }
  }

  const detail = responseErrorMessage(body);
  if (detail) return detail;
  return fallback;
}

function getSupabaseConfig() {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) throw new Error('Set the public Supabase URL and publishable key to sync voice notes.');
  return {url, key};
}

async function authToken() {
  const {data, error} = await supabase.auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in to sync voice notes.');
  return token;
}

function encodedStoragePath(path: string) {
  if (path.split('/').length !== 3 || path.includes('..') || path.includes('\\')) {
    throw new Error('Voice note storage path is invalid.');
  }
  return path.split('/').map(encodeURIComponent).join('/');
}

export async function uploadVoiceNoteAudio(
  userId: string,
  item: PendingVoiceNote,
  onProgress: (progress: number) => void,
) {
  if (!item.localUri) throw new Error('The local voice recording is unavailable.');
  if (item.fileSize > MAX_TRANSCRIPTION_BYTES) {
    throw new Error('This recording exceeds the 25 MB transcription limit. Record a shorter segment and retry.');
  }
  if (!item.audioPath.startsWith(`${userId}/${item.id}/`)) {
    throw new Error('Voice note audio can only be uploaded to your own storage folder.');
  }

  if (Platform.OS === 'web') {
    const response = await fetch(item.localUri);
    if (!response.ok) throw new Error('Could not read the local voice recording.');
    const audio = await response.blob();
    const {error} = await supabase.storage.from(VOICE_NOTES_BUCKET).upload(item.audioPath, audio, {
      contentType: item.mimeType,
      upsert: true,
    });
    if (error) throw error;
    onProgress(100);
    return;
  }

  const {url, key} = getSupabaseConfig();
  const token = await authToken();
  const task = FileSystem.createUploadTask(
    `${url}/storage/v1/object/${VOICE_NOTES_BUCKET}/${encodedStoragePath(item.audioPath)}`,
    item.localUri,
    {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
        'Content-Type': item.mimeType,
        'x-upsert': 'true',
      },
    },
    progress => {
      const total = progress.totalBytesExpectedToSend;
      if (total > 0) onProgress(Math.min(100, Math.round(progress.totalBytesSent / total * 100)));
    },
  );
  const uploaded = await task.uploadAsync();
  if (!uploaded || uploaded.status < 200 || uploaded.status >= 300) {
    throw new Error(`Voice audio upload failed (${uploaded?.status ?? 'no response'}).`);
  }
  onProgress(100);
}

function isVoiceNoteStatus(value: unknown): value is VoiceNoteRecord['status'] {
  return typeof value === 'string'
    && ['queued', 'uploading', 'transcribing', 'summarizing', 'completed', 'failed'].includes(value);
}

export async function processVoiceNote(
  ownerId: string,
  noteId: string,
  regenerateSummary = false,
): Promise<{inProgress: boolean; note: {id: string; status: VoiceNoteRecord['status']}}> {
  const {data, error} = await supabase.functions.invoke<{id?: unknown; status?: unknown}>(
    'voice-notes-process',
    {body: {ownerId, noteId, ...(regenerateSummary ? {regenerateSummary: true} : {})}},
  );
  if (error) {
    throw new Error(await functionErrorMessage(error));
  }
  if (!data || typeof data.id !== 'string' || !isVoiceNoteStatus(data.status)) {
    throw new Error('Voice note processing returned an incomplete result.');
  }
  const inProgress = ['uploading', 'transcribing', 'summarizing'].includes(data.status);
  return {inProgress, note: {id: data.id, status: data.status}};
}

export async function getSignedVoiceAudio(audioPath: string) {
  const {data, error} = await supabase.storage.from(VOICE_NOTES_BUCKET).createSignedUrl(audioPath, 60 * 60);
  if (error) throw error;
  return data.signedUrl;
}
