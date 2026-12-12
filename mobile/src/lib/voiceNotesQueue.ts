import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import {Platform} from 'react-native';

export type PendingVoiceNoteStatus = 'queued' | 'uploading' | 'failed';
export type PendingVoiceNote = {
  id: string;
  title: string;
  localUri: string | null;
  localRef: string;
  audioPath: string;
  mimeType: string;
  fileSize: number;
  duration: number;
  createdAt: string;
  uploaded: boolean;
  status: PendingVoiceNoteStatus;
  error?: string;
};

type StoredVoiceNote = Omit<PendingVoiceNote, 'localUri'>;
const QUEUE_PREFIX = 'smartroom-voice-notes-v1:';
const AUDIO_DB_NAME = 'smartroom-voice-notes';
const AUDIO_STORE_NAME = 'recordings';

function queueKey(userId: string) {
  return `${QUEUE_PREFIX}${userId}`;
}

function audioKey(userId: string, noteId: string) {
  return `${userId}:${noteId}`;
}

function openAudioDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Browser audio storage is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(AUDIO_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AUDIO_STORE_NAME)) {
        request.result.createObjectStore(AUDIO_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open offline audio storage.'));
  });
}

async function saveBrowserAudio(userId: string, noteId: string, uri: string) {
  const response = await fetch(uri);
  if (!response.ok) throw new Error('Could not read the recorded audio for offline storage.');
  const blob = await response.blob();
  if (!blob.size) throw new Error('The audio recording is empty.');
  const db = await openAudioDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(AUDIO_STORE_NAME, 'readwrite');
      transaction.objectStore(AUDIO_STORE_NAME).put(blob, audioKey(userId, noteId));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not save audio for offline retry.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Offline audio storage was interrupted.'));
    });
  } finally {
    db.close();
  }
  return {localRef: noteId, localUri: URL.createObjectURL(blob), fileSize: blob.size};
}

async function loadBrowserAudio(userId: string, noteId: string) {
  const db = await openAudioDb();
  try {
    const blob = await new Promise<Blob | undefined>((resolve, reject) => {
      const transaction = db.transaction(AUDIO_STORE_NAME, 'readonly');
      const request = transaction.objectStore(AUDIO_STORE_NAME).get(audioKey(userId, noteId));
      request.onsuccess = () => resolve(request.result as Blob | undefined);
      request.onerror = () => reject(request.error ?? new Error('Could not restore a queued voice note.'));
    });
    return blob ? URL.createObjectURL(blob) : null;
  } finally {
    db.close();
  }
}

async function deleteBrowserAudio(userId: string, noteId: string) {
  const db = await openAudioDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(AUDIO_STORE_NAME, 'readwrite');
      transaction.objectStore(AUDIO_STORE_NAME).delete(audioKey(userId, noteId));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not remove local voice note audio.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Local audio removal was interrupted.'));
    });
  } finally {
    db.close();
  }
}

export async function persistVoiceRecording(userId: string, noteId: string, uri: string) {
  if (Platform.OS === 'web') return saveBrowserAudio(userId, noteId, uri);
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || !info.size) throw new Error('Could not verify the saved voice recording.');
  return {localRef: uri, localUri: uri, fileSize: info.size};
}

export async function storePendingVoiceNote(userId: string, item: PendingVoiceNote) {
  const stored = JSON.parse((await AsyncStorage.getItem(queueKey(userId))) ?? '[]') as StoredVoiceNote[];
  const next = [
    ...stored.filter(existing => existing.id !== item.id),
    {
      id: item.id,
      title: item.title,
      localRef: item.localRef,
      audioPath: item.audioPath,
      mimeType: item.mimeType,
      fileSize: item.fileSize,
      duration: item.duration,
      createdAt: item.createdAt,
      uploaded: item.uploaded,
      status: item.status,
      ...(item.error ? {error: item.error} : {}),
    },
  ];
  await AsyncStorage.setItem(queueKey(userId), JSON.stringify(next));
}

export async function loadPendingVoiceNotes(userId: string): Promise<PendingVoiceNote[]> {
  const stored = JSON.parse((await AsyncStorage.getItem(queueKey(userId))) ?? '[]') as StoredVoiceNote[];
  const pending: PendingVoiceNote[] = [];
  for (const item of stored) {
    try {
      const localUri = Platform.OS === 'web'
        ? await loadBrowserAudio(userId, item.id)
        : (await FileSystem.getInfoAsync(item.localRef)).exists ? item.localRef : null;
      const restoredStatus: PendingVoiceNoteStatus = localUri ? 'queued' : 'failed';
      pending.push({
        ...item,
        localUri,
        status: restoredStatus,
        error: localUri ? undefined : 'The locally saved recording is missing. Delete this item and record again.',
      });
    } catch (error) {
      pending.push({
        ...item,
        localUri: null,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return pending;
}

export async function removePendingVoiceNote(userId: string, item: PendingVoiceNote) {
  if (Platform.OS === 'web') {
    await deleteBrowserAudio(userId, item.id);
    if (item.localUri?.startsWith('blob:')) URL.revokeObjectURL(item.localUri);
  } else {
    await FileSystem.deleteAsync(item.localRef, {idempotent: true});
  }
  const stored = JSON.parse((await AsyncStorage.getItem(queueKey(userId))) ?? '[]') as StoredVoiceNote[];
  await AsyncStorage.setItem(queueKey(userId), JSON.stringify(stored.filter(existing => existing.id !== item.id)));
}

export async function removeLocalVoiceRecording(userId: string, noteId: string, localRef: string, localUri?: string | null) {
  if (Platform.OS === 'web') {
    await deleteBrowserAudio(userId, noteId);
    if (localUri?.startsWith('blob:')) URL.revokeObjectURL(localUri);
    return;
  }
  await FileSystem.deleteAsync(localRef, {idempotent: true});
}
