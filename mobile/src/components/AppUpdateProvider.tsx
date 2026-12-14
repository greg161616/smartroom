import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {AppState, Platform, type AppStateStatus} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import {Directory, File, Paths} from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Network from 'expo-network';
import * as Notifications from 'expo-notifications';
import * as Updates from 'expo-updates';
import {useAuth} from '../contexts/AppContext';
import {supabase} from '../lib/supabase';
import {canInstallApks} from '../lib/apkInstaller';

type NativeRelease = {
  id: string;
  version_name: string;
  version_code: number;
  runtime_version: string;
  min_sdk_version: number;
  apk_size: number;
  release_notes: string;
  is_mandatory: boolean;
  created_at: string;
};

type OtaStatus = 'disabled' | 'checking' | 'downloading' | 'waiting' | 'current' | 'error';
type NativeDownloadStatus = 'idle' | 'downloading' | 'ready' | 'error';

type UpdateContextValue = {
  installedVersion: string;
  installedBuild: string;
  otaStatus: OtaStatus;
  otaError: string;
  nativeRelease: NativeRelease | null;
  nativeReleaseError: string;
  checkingNativeRelease: boolean;
  hasCheckedNativeRelease: boolean;
  checkForNativeRelease: () => Promise<void>;
  nativeDownloadStatus: NativeDownloadStatus;
  nativeDownloadProgress: number;
  nativeDownloadError: string;
  autoDownloadEnabled: boolean;
  setAutoDownloadEnabled: (enabled: boolean) => Promise<void>;
  downloadNativeRelease: () => Promise<void>;
  installNativeRelease: () => Promise<void>;
  setReloadBlocker: (key: string, blocked: boolean) => void;
};

const AppUpdateContext = createContext<UpdateContextValue | null>(null);
const MIN_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const OTA_RELOAD_ATTEMPT_KEY = 'smartroom.ota.reload-attempt';
const APK_AUTO_DOWNLOAD_KEY = 'smartroom.apk.auto-download';
const APK_DIRECTORY_NAME = 'smartroom-apk-updates';
const APK_FILE_PREFIX = 'smartroom-update-';
const MAX_APK_SIZE_BYTES = 100 * 1024 * 1024;
const RETRY_DELAYS_MS = [0, 2000, 8000];

function formatUnknownError(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    const message = ['message', 'error_description', 'error', 'details', 'hint']
      .map(key => record[key])
      .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
      .join(' — ');
    if (message) return message;
    if (typeof record.code === 'string' && record.code) return `Request failed (${record.code}).`;
  }
  return 'An unexpected error occurred.';
}

function formatNativeReleaseError(error: unknown) {
  const record = typeof error === 'object' && error !== null
    ? error as Record<string, unknown>
    : {};
  const message = formatUnknownError(error);
  const code = typeof record.code === 'string' ? record.code : '';
  if (
    code === '42703'
    || code === 'PGRST204'
    || /column\s+app_releases\.(version_name|version_code|runtime_version|min_sdk_version|apk_size|is_published|is_mandatory|created_at)\s+does not exist/i.test(message)
    || /could not find the ['"]?(version_name|version_code|runtime_version|min_sdk_version|apk_size|is_published|is_mandatory|created_at)['"]? column.*schema cache/i.test(message)
  ) {
    return 'Native update database setup is incomplete. In Supabase SQL Editor, run supabase/038.sql once, then tap Retry check.';
  }
  return message;
}

export function useAppUpdates() {
  const context = useContext(AppUpdateContext);
  if (!context) throw new Error('useAppUpdates must be used within AppUpdateProvider.');
  return context;
}

function apkDirectory() {
  return new Directory(Paths.document, APK_DIRECTORY_NAME);
}

function apkFileForRelease(release: NativeRelease) {
  return new File(apkDirectory(), `${APK_FILE_PREFIX}${release.version_code}.apk`);
}

function formatDownloadError(error: unknown) {
  const message = formatUnknownError(error);
  if (/ENOSPC|no space|insufficient storage/i.test(message)) {
    return 'There is not enough device storage to download this update.';
  }
  if (/401|403|expired|signature/i.test(message)) {
    return 'The download link expired or was denied. Retry to get a fresh link.';
  }
  if (/checksum|sha-256|size mismatch|integrity/i.test(message)) {
    return 'The downloaded APK failed its integrity check and was removed. Please retry.';
  }
  return `APK download failed: ${message}`;
}

export function AppUpdateProvider({children}: {children: React.ReactNode}) {
  const {session} = useAuth();
  const userId = session?.user.id;
  const updatesEnabled = Updates.isEnabled && !__DEV__;
  const nativeUpdatesEnabled = Platform.OS === 'android' && !__DEV__;
  const installedVersion = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? 'Unknown';
  const installedBuild = Application.nativeBuildVersion ?? 'Unknown';
  const [otaStatus, setOtaStatus] = useState<OtaStatus>(updatesEnabled ? 'checking' : 'disabled');
  const [otaError, setOtaError] = useState('');
  const [nativeRelease, setNativeRelease] = useState<NativeRelease | null>(null);
  const [nativeReleaseError, setNativeReleaseError] = useState('');
  const [checkingNativeRelease, setCheckingNativeRelease] = useState(false);
  const [hasCheckedNativeRelease, setHasCheckedNativeRelease] = useState(false);
  const [nativeDownloadStatus, setNativeDownloadStatus] = useState<NativeDownloadStatus>('idle');
  const [nativeDownloadProgress, setNativeDownloadProgress] = useState(0);
  const [nativeDownloadError, setNativeDownloadError] = useState('');
  const [autoDownloadEnabled, setAutoDownloadState] = useState(false);
  const [reloadBlocked, setReloadBlocked] = useState(false);
  const lastCheckedAt = useRef(0);
  const lastNativeCheckAt = useRef(0);
  const otaCheckInFlight = useRef(false);
  const nativeCheckInFlight = useRef(false);
  const nativeDownloadInFlight = useRef(false);
  const pendingReload = useRef(false);
  const pendingReloadUpdateId = useRef<string | null>(null);
  const reloadInFlight = useRef(false);
  const reloadBlockers = useRef(new Map<string, boolean>());
  const currentAppState = useRef(AppState.currentState);
  const nativeDownloadTask = useRef<ReturnType<typeof File.createDownloadTask> | null>(null);
  const nativeReleaseId = useRef<string | null>(null);
  const previousUserId = useRef(userId);
  const autoDownloadAttemptedFor = useRef<string | null>(null);

  const setReloadBlocker = useCallback((key: string, blocked: boolean) => {
    if (blocked) reloadBlockers.current.set(key, true);
    else reloadBlockers.current.delete(key);
    setReloadBlocked(reloadBlockers.current.size > 0);
  }, []);

  const tryApplyPendingUpdate = useCallback(async () => {
    if (
      !pendingReload.current
      || reloadInFlight.current
      || reloadBlockers.current.size > 0
      || AppState.currentState !== 'active'
    ) return;
    reloadInFlight.current = true;
    const updateId = pendingReloadUpdateId.current;
    try {
      if (!updateId) throw new Error('The downloaded OTA update ID is missing.');
      const attemptedUpdateId = await AsyncStorage.getItem(OTA_RELOAD_ATTEMPT_KEY);
      if (attemptedUpdateId === updateId && Updates.updateId !== updateId) {
        pendingReload.current = false;
        pendingReloadUpdateId.current = null;
        setOtaStatus('error');
        return;
      }
      if (Updates.updateId === updateId) {
        await AsyncStorage.removeItem(OTA_RELOAD_ATTEMPT_KEY);
        pendingReload.current = false;
        pendingReloadUpdateId.current = null;
        setOtaStatus('current');
        return;
      }
      await AsyncStorage.setItem(OTA_RELOAD_ATTEMPT_KEY, updateId);
      pendingReload.current = false;
      await Updates.reloadAsync();
    } catch (error) {
      pendingReload.current = true;
      setOtaError(formatUnknownError(error));
      setOtaStatus('error');
    } finally {
      reloadInFlight.current = false;
    }
  }, []);

  const checkForOtaUpdate = useCallback(async (force = false) => {
    if (!updatesEnabled || otaCheckInFlight.current) return;
    if (!force && Date.now() - lastCheckedAt.current < MIN_CHECK_INTERVAL_MS) return;
    otaCheckInFlight.current = true;
    lastCheckedAt.current = Date.now();
    setOtaError('');
    setOtaStatus('checking');
    try {
      const network = await Network.getNetworkStateAsync();
      if (network.isConnected === false || network.isInternetReachable === false) {
        setOtaStatus('error');
        return;
      }

      for (const delay of RETRY_DELAYS_MS) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        try {
          const result = await Updates.checkForUpdateAsync();
          if (!result.isAvailable) {
            setOtaStatus('current');
            return;
          }
          setOtaStatus('downloading');
          const fetched = await Updates.fetchUpdateAsync();
          if (!fetched.isNew || fetched.isRollBackToEmbedded) {
            setOtaStatus('current');
            return;
          }

          const updateId = fetched.manifest.id;
          pendingReloadUpdateId.current = updateId;
          pendingReload.current = true;
          setOtaStatus(reloadBlockers.current.size ? 'waiting' : 'downloading');
          await tryApplyPendingUpdate();
          return;
        } catch (error) {
          if (delay === RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]) {
            setOtaError(formatUnknownError(error));
            setOtaStatus('error');
          }
        }
      }
    } catch (error) {
      setOtaError(formatUnknownError(error));
      setOtaStatus('error');
    } finally {
      otaCheckInFlight.current = false;
    }
  }, [tryApplyPendingUpdate, updatesEnabled]);

  const checkForNativeRelease = useCallback(async () => {
    if (!nativeUpdatesEnabled || !userId || nativeCheckInFlight.current || nativeDownloadInFlight.current) return;
    nativeCheckInFlight.current = true;
    setCheckingNativeRelease(true);
    setNativeReleaseError('');
    try {
      const currentBuild = Number(installedBuild);
      if (!Number.isSafeInteger(currentBuild) || currentBuild < 1) {
        throw new Error('The installed Android build number is unavailable.');
      }
      const {data, error: queryError} = await supabase
        .from('app_releases')
        .select('id,version_name,version_code,runtime_version,min_sdk_version,apk_size,release_notes,is_mandatory,created_at')
        .eq('platform', 'android')
        .eq('channel', 'production')
        .eq('is_published', true)
        .order('version_code', {ascending: false})
        .limit(25);
      if (queryError) throw queryError;

      lastNativeCheckAt.current = Date.now();
      const deviceSdkVersion = Number(Platform.Version);
      const releaseData = (data ?? []).find(candidate => {
        const minSdk = Number(candidate.min_sdk_version);
        const size = Number(candidate.apk_size);
        return Number.isSafeInteger(Number(candidate.version_code))
          && Number(candidate.version_code) > currentBuild
          && Number.isSafeInteger(minSdk)
          && minSdk > 0
          && deviceSdkVersion >= minSdk
          && Number.isSafeInteger(size)
          && size > 0
          && size <= MAX_APK_SIZE_BYTES
          && typeof candidate.version_name === 'string'
          && typeof candidate.runtime_version === 'string';
      });
      if (!releaseData) {
        nativeReleaseId.current = null;
        setNativeRelease(null);
        setNativeDownloadStatus('idle');
        setNativeDownloadProgress(0);
        const directory = apkDirectory();
        if (directory.exists) {
          for (const entry of directory.list()) {
            if (entry instanceof File && entry.name.startsWith(APK_FILE_PREFIX)) entry.delete();
          }
        }
        setHasCheckedNativeRelease(true);
        return;
      }

      const release: NativeRelease = {
        id: releaseData.id,
        version_name: releaseData.version_name,
        version_code: Number(releaseData.version_code),
        runtime_version: releaseData.runtime_version,
        min_sdk_version: Number(releaseData.min_sdk_version),
        apk_size: Number(releaseData.apk_size),
        release_notes: releaseData.release_notes ?? '',
        is_mandatory: Boolean(releaseData.is_mandatory),
        created_at: releaseData.created_at,
      };
      if (nativeReleaseId.current !== release.id) {
        nativeReleaseId.current = release.id;
        autoDownloadAttemptedFor.current = null;
        setNativeDownloadStatus('idle');
        setNativeDownloadProgress(0);
        setNativeDownloadError('');
      }
      setNativeRelease(current => current?.id === release.id ? current : release);

      const cachedApk = apkFileForRelease(release);
      if (cachedApk.exists && cachedApk.size === release.apk_size) {
        try {
          const {data: downloadData, error: downloadError} = await supabase.functions.invoke<{
            sha256: string;
          }>('app-update-download', {body: {release_id: release.id}});
          if (downloadError) throw downloadError;
          if (!downloadData || await cachedApk.digest('SHA-256') !== downloadData.sha256) {
            cachedApk.delete();
            setNativeDownloadError('The saved APK failed its integrity check. Download it again.');
            setNativeDownloadStatus('error');
          } else {
            setNativeDownloadStatus('ready');
            setNativeDownloadProgress(1);
          }
        } catch (error) {
          cachedApk.delete();
          setNativeDownloadStatus('idle');
          setNativeDownloadError(`Could not verify the saved APK; download it again. ${formatUnknownError(error)}`);
        }
      } else {
        if (cachedApk.exists) {
          cachedApk.delete();
          setNativeDownloadError('The saved APK is incomplete. Download it again.');
          setNativeDownloadStatus('error');
        } else {
          setNativeDownloadStatus(current => current === 'error' ? current : 'idle');
        }
      }
      const directory = apkDirectory();
      if (directory.exists) {
        for (const entry of directory.list()) {
          if (entry instanceof File && entry.name.startsWith(APK_FILE_PREFIX) && entry.name !== cachedApk.name) {
            entry.delete();
          }
        }
      }
      setHasCheckedNativeRelease(true);
    } catch (error) {
      setNativeReleaseError(formatNativeReleaseError(error));
    } finally {
      nativeCheckInFlight.current = false;
      setCheckingNativeRelease(false);
    }
  }, [installedBuild, nativeUpdatesEnabled, userId]);

  const downloadNativeRelease = useCallback(async () => {
    if (!nativeUpdatesEnabled || !userId || !nativeRelease || nativeDownloadInFlight.current) return;
    nativeDownloadInFlight.current = true;
    setNativeDownloadStatus('downloading');
    setNativeDownloadProgress(0);
    setNativeDownloadError('');
    try {
      const {data, error: downloadError} = await supabase.functions.invoke<{
        url: string;
        apk_size: number;
        sha256: string;
        version_code: number;
        min_sdk_version: number;
      }>('app-update-download', {body: {release_id: nativeRelease.id}});
      if (downloadError) throw downloadError;
      if (
        !data
        || typeof data.url !== 'string'
        || new URL(data.url).protocol !== 'https:'
        || !/^[0-9a-f]{64}$/.test(data.sha256)
        || data.apk_size !== nativeRelease.apk_size
        || data.version_code !== nativeRelease.version_code
        || data.min_sdk_version !== nativeRelease.min_sdk_version
        || data.apk_size <= 0
        || data.apk_size > MAX_APK_SIZE_BYTES
      ) {
        throw new Error('The signed APK download metadata is invalid.');
      }

      const directory = apkDirectory();
      if (!directory.exists) directory.create();
      const availableBytes = Paths.availableDiskSpace;
      if (availableBytes >= 0 && availableBytes < data.apk_size * 1.1) {
        throw new Error('There is not enough device storage to download this update.');
      }
      const destination = apkFileForRelease(nativeRelease);
      if (destination.exists) destination.delete();
      const task = File.createDownloadTask(data.url, destination, {
        sessionType: 'foreground',
        onProgress: progress => {
          if (progress.totalBytes > 0) setNativeDownloadProgress(progress.bytesWritten / progress.totalBytes);
        },
      });
      nativeDownloadTask.current = task;
      const downloaded = await task.downloadAsync();
      nativeDownloadTask.current = null;
      if (!downloaded || !downloaded.exists) throw new Error('The APK download did not complete.');
      if (downloaded.size !== data.apk_size) {
        downloaded.delete();
        throw new Error('The APK size does not match the published release.');
      }
      const checksum = await downloaded.digest('SHA-256');
      if (checksum !== data.sha256) {
        downloaded.delete();
        throw new Error('The APK SHA-256 integrity check failed.');
      }
      setNativeDownloadProgress(1);
      setNativeDownloadStatus('ready');
    } catch (error) {
      nativeDownloadTask.current = null;
      const partial = apkFileForRelease(nativeRelease);
      if (partial.exists) partial.delete();
      setNativeDownloadError(formatDownloadError(error));
      setNativeDownloadStatus('error');
    } finally {
      nativeDownloadInFlight.current = false;
      if (userId) void checkForNativeRelease();
    }
  }, [checkForNativeRelease, nativeRelease, nativeUpdatesEnabled, userId]);

  const installNativeRelease = useCallback(async () => {
    if (!nativeRelease || nativeDownloadStatus !== 'ready') return;
    setNativeDownloadError('');
    const apk = apkFileForRelease(nativeRelease);
    if (!apk.exists || apk.size !== nativeRelease.apk_size) {
      setNativeDownloadStatus('idle');
      setNativeDownloadError('The downloaded APK is missing or incomplete. Download it again.');
      return;
    }
    try {
      const {data, error: downloadError} = await supabase.functions.invoke<{
        sha256: string;
      }>('app-update-download', {body: {release_id: nativeRelease.id}});
      if (downloadError) throw downloadError;
      if (!data || await apk.digest('SHA-256') !== data.sha256) {
        apk.delete();
        setNativeDownloadStatus('idle');
        throw new Error('The APK failed its SHA-256 integrity check and was removed.');
      }
      if (!canInstallApks()) {
        setNativeDownloadError('Allow SmartRoom to install unknown apps in Android settings, then return and tap Install update.');
        await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.MANAGE_UNKNOWN_APP_SOURCES, {
          data: 'package:com.smartroom.iot',
        });
        return;
      }
      await File.preview(apk, {mimeType: 'application/vnd.android.package-archive'});
    } catch (error) {
      setNativeDownloadError(formatUnknownError(error));
      if (!apk.exists) setNativeDownloadStatus('idle');
    }
  }, [nativeDownloadStatus, nativeRelease]);

  const setAutoDownloadEnabled = useCallback(async (enabled: boolean) => {
    setAutoDownloadState(enabled);
    try {
      await AsyncStorage.setItem(APK_AUTO_DOWNLOAD_KEY, enabled ? 'true' : 'false');
    } catch (error) {
      setNativeDownloadError(`Could not save the automatic download preference: ${formatUnknownError(error)}`);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(APK_AUTO_DOWNLOAD_KEY).then(value => {
      if (active) setAutoDownloadState(value === 'true');
    }).catch(error => {
      if (active) setNativeDownloadError(`Could not load the automatic download preference: ${formatUnknownError(error)}`);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!updatesEnabled) return;
    const initialCheck = setTimeout(() => void checkForOtaUpdate(true), 1200);
    const appStateSubscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const wasBackgrounded = currentAppState.current !== 'active';
      currentAppState.current = nextState;
      if (nextState === 'active') {
        if (wasBackgrounded) void checkForOtaUpdate();
        void tryApplyPendingUpdate();
      }
    });
    const networkSubscription = Network.addNetworkStateListener(state => {
      if (state.isConnected && state.isInternetReachable !== false) void checkForOtaUpdate(true);
    });
    return () => {
      clearTimeout(initialCheck);
      appStateSubscription.remove();
      networkSubscription.remove();
    };
  }, [checkForOtaUpdate, tryApplyPendingUpdate, updatesEnabled]);

  useEffect(() => {
    if (reloadBlocked) {
      if (pendingReload.current) setOtaStatus('waiting');
      return;
    }
    const timer = setTimeout(() => void tryApplyPendingUpdate(), 0);
    return () => clearTimeout(timer);
  }, [reloadBlocked, tryApplyPendingUpdate]);

  useEffect(() => {
    if (!userId && nativeUpdatesEnabled) {
      const directory = apkDirectory();
      if (directory.exists) {
        for (const entry of directory.list()) {
          if (entry instanceof File && entry.name.startsWith(APK_FILE_PREFIX)) entry.delete();
        }
      }
    }
    if (!nativeUpdatesEnabled || previousUserId.current !== userId) {
      nativeDownloadTask.current?.cancel();
      nativeDownloadTask.current = null;
      previousUserId.current = userId;
      nativeReleaseId.current = null;
      const resetTimer = setTimeout(() => {
        setNativeRelease(null);
        setNativeDownloadStatus('idle');
        setNativeDownloadProgress(0);
      }, 0);
      return () => clearTimeout(resetTimer);
    }
    if (!nativeUpdatesEnabled || !userId) {
      return;
    }
  }, [nativeUpdatesEnabled, userId]);

  useEffect(() => {
    if (!nativeUpdatesEnabled || !userId) {
      return;
    }
    const initialCheck = setTimeout(() => void checkForNativeRelease(), 1500);
    const appStateSubscription = AppState.addEventListener('change', nextState => {
      if (nextState === 'active' && Date.now() - lastNativeCheckAt.current >= MIN_CHECK_INTERVAL_MS) {
        void checkForNativeRelease();
      }
    });
    const notificationReceived = Notifications.addNotificationReceivedListener(notification => {
      if (notification.request.content.data?.type === 'native_app_update') void checkForNativeRelease();
    });
    const notificationResponse = Notifications.addNotificationResponseReceivedListener(response => {
      if (response.notification.request.content.data?.type === 'native_app_update') void checkForNativeRelease();
    });
    const networkSubscription = Network.addNetworkStateListener(state => {
      if (state.isConnected && state.isInternetReachable !== false) void checkForNativeRelease();
    });
    const channel = supabase.channel('app-release-updates')
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'app_releases',
        filter: 'platform=eq.android',
      }, payload => {
        const release = payload.new as {channel?: string; is_published?: boolean};
        if (release.channel === 'production' && release.is_published) void checkForNativeRelease();
      })
      .subscribe();
    return () => {
      clearTimeout(initialCheck);
      appStateSubscription.remove();
      notificationReceived.remove();
      notificationResponse.remove();
      networkSubscription.remove();
      void supabase.removeChannel(channel);
    };
  }, [checkForNativeRelease, nativeUpdatesEnabled, userId]);

  useEffect(() => {
    if (
      !nativeRelease
      || checkingNativeRelease
      || nativeDownloadStatus !== 'idle'
      || (!autoDownloadEnabled && !nativeRelease.is_mandatory)
      || autoDownloadAttemptedFor.current === nativeRelease.id
    ) return;
    autoDownloadAttemptedFor.current = nativeRelease.id;
    void downloadNativeRelease();
  }, [autoDownloadEnabled, checkingNativeRelease, downloadNativeRelease, nativeDownloadStatus, nativeRelease]);

  return (
    <AppUpdateContext.Provider value={{
      installedVersion,
      installedBuild,
      otaStatus,
      otaError,
      nativeRelease: userId && nativeUpdatesEnabled ? nativeRelease : null,
      nativeReleaseError: userId && nativeUpdatesEnabled ? nativeReleaseError : '',
      checkingNativeRelease,
      hasCheckedNativeRelease: Boolean(userId && nativeUpdatesEnabled && hasCheckedNativeRelease),
      checkForNativeRelease,
      nativeDownloadStatus,
      nativeDownloadProgress,
      nativeDownloadError,
      autoDownloadEnabled,
      setAutoDownloadEnabled,
      downloadNativeRelease,
      installNativeRelease,
      setReloadBlocker,
    }}>
      {children}
    </AppUpdateContext.Provider>
  );
}
