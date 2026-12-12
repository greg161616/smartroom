import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import {Platform} from 'react-native';

export type PendingMomentStatus = 'queued' | 'uploading' | 'failed';

export type PendingMoment = {
  id: string;
  storageRef: string;
  localUri: string;
  caption: string;
  mimeType: 'image/jpeg';
  fileSize: number;
  capturedAt: string;
  fromCamera?: boolean;
  status: PendingMomentStatus;
  progress: number;
  error?: string;
};

type StoredPendingMoment = Omit<PendingMoment, 'localUri' | 'progress' | 'status'> & {
  status: 'queued' | 'failed';
};

const QUEUE_PREFIX = 'smartroom-instant-moments-v1:';
const IMAGE_DB_NAME = 'smartroom-instant-moments';
const IMAGE_STORE_NAME = 'pending-images';

function queueKey(userId: string) {
  return `${QUEUE_PREFIX}${userId}`;
}

function imageKey(userId: string, id: string) {
  return `${userId}:${id}`;
}

function openImageDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Local browser storage is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IMAGE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(IMAGE_STORE_NAME)) {
        request.result.createObjectStore(IMAGE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open local image storage.'));
  });
}

async function storeBrowserImage(userId: string, id: string, uri: string) {
  const response = await fetch(uri);
  if (!response.ok) throw new Error('Could not read the selected image for local storage.');
  const blob = await response.blob();
  const db = await openImageDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(IMAGE_STORE_NAME, 'readwrite');
    transaction.objectStore(IMAGE_STORE_NAME).put(blob, imageKey(userId, id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not save the image for offline upload.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Local image save was interrupted.'));
  });
  db.close();
  return {storageRef: id, localUri: URL.createObjectURL(blob), fileSize: blob.size};
}

async function loadBrowserImage(userId: string, id: string) {
  const db = await openImageDb();
  const blob = await new Promise<Blob | undefined>((resolve, reject) => {
    const transaction = db.transaction(IMAGE_STORE_NAME, 'readonly');
    const request = transaction.objectStore(IMAGE_STORE_NAME).get(imageKey(userId, id));
    request.onsuccess = () => resolve(request.result as Blob | undefined);
    request.onerror = () => reject(request.error ?? new Error('Could not restore a queued image.'));
  });
  db.close();
  return blob ? URL.createObjectURL(blob) : null;
}

async function deleteBrowserImage(userId: string, id: string) {
  const db = await openImageDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(IMAGE_STORE_NAME, 'readwrite');
    transaction.objectStore(IMAGE_STORE_NAME).delete(imageKey(userId, id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not remove the local image.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Local image removal was interrupted.'));
  });
  db.close();
}

export async function persistMomentImage(userId: string, id: string, sourceUri: string) {
  if (Platform.OS === 'web') {
    return storeBrowserImage(userId, id, sourceUri);
  }

  const root = FileSystem.documentDirectory;
  if (!root) throw new Error('Persistent image storage is unavailable on this device.');
  const directory = `${root}instant-moments/`;
  const directoryInfo = await FileSystem.getInfoAsync(directory);
  if (!directoryInfo.exists) {
    await FileSystem.makeDirectoryAsync(directory, {intermediates: true});
  }
  const localUri = `${directory}${id}.jpg`;
  await FileSystem.copyAsync({from: sourceUri, to: localUri});
  const fileInfo = await FileSystem.getInfoAsync(localUri);
  if (!fileInfo.exists || !fileInfo.size) {
    throw new Error('Could not verify the saved local image.');
  }
  return {storageRef: localUri, localUri, fileSize: fileInfo.size};
}

export async function storePendingMoment(userId: string, item: PendingMoment) {
  const key = queueKey(userId);
  const stored = JSON.parse((await AsyncStorage.getItem(key)) ?? '[]') as StoredPendingMoment[];
  const next: StoredPendingMoment[] = [
    ...stored.filter(existing => existing.id !== item.id),
    {
      id: item.id,
      storageRef: item.storageRef,
      caption: item.caption,
      mimeType: item.mimeType,
      fileSize: item.fileSize,
      capturedAt: item.capturedAt,
      fromCamera: item.fromCamera,
      status: item.status === 'failed' ? 'failed' : 'queued',
      ...(item.error ? {error: item.error} : {}),
    },
  ];
  await AsyncStorage.setItem(key, JSON.stringify(next));
}

export async function loadPendingMoments(userId: string): Promise<PendingMoment[]> {
  const stored = JSON.parse((await AsyncStorage.getItem(queueKey(userId))) ?? '[]') as StoredPendingMoment[];
  const items: PendingMoment[] = [];
  for (const item of stored) {
    try {
      let localUri: string | null;
      if (Platform.OS === 'web') {
        localUri = await loadBrowserImage(userId, item.id);
      } else {
        const info = await FileSystem.getInfoAsync(item.storageRef);
        localUri = info.exists ? item.storageRef : null;
      }
      items.push({
        ...item,
        localUri: localUri ?? '',
        status: localUri ? item.status : 'failed',
        progress: 0,
        ...(!localUri ? {error: 'The locally queued image could not be found.'} : {}),
      });
    } catch (error) {
      items.push({
        ...item,
        localUri: '',
        status: 'failed',
        progress: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return items;
}

export async function removePendingMoment(userId: string, item: PendingMoment) {
  if (Platform.OS === 'web') {
    await deleteBrowserImage(userId, item.id);
  } else {
    await FileSystem.deleteAsync(item.storageRef, {idempotent: true});
  }

  const key = queueKey(userId);
  const stored = JSON.parse((await AsyncStorage.getItem(key)) ?? '[]') as StoredPendingMoment[];
  await AsyncStorage.setItem(key, JSON.stringify(stored.filter(existing => existing.id !== item.id)));
  if (Platform.OS === 'web') {
    if (item.localUri.startsWith('blob:')) URL.revokeObjectURL(item.localUri);
  }
}

export async function discardComposerImage(uri: string) {
  if (Platform.OS === 'web') {
    if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
    return;
  }
  if (uri.startsWith('file://')) await FileSystem.deleteAsync(uri, {idempotent: true});
}
