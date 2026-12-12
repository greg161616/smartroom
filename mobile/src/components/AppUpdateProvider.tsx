import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {Alert, AppState, Linking, Platform, type AppStateStatus} from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as Updates from 'expo-updates';
import {useAuth} from '../contexts/AppContext';
import {supabase} from '../lib/supabase';
import {err} from './ui';

type UpdateStatus = 'checking' | 'available' | 'ready' | 'up_to_date' | 'unavailable' | 'error';
type NativeRelease = {
  id: string;
  app_version: string;
  build_number: number;
  release_notes: string;
};
type UpdateContextValue = {
  enabled: boolean;
  status: UpdateStatus;
  installing: boolean;
  error: string;
  installUpdate: () => Promise<void>;
  nativeRelease: NativeRelease | null;
  nativeReleaseError: string;
  downloadingNativeRelease: boolean;
  downloadNativeRelease: () => Promise<void>;
};

const AppUpdateContext = createContext<UpdateContextValue | null>(null);
const MIN_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export function useAppUpdates() {
  const context = useContext(AppUpdateContext);
  if (!context) throw new Error('useAppUpdates must be used within AppUpdateProvider.');
  return context;
}

export function AppUpdateProvider({children}: {children: React.ReactNode}) {
  const {session} = useAuth();
  const userId = session?.user.id;
  const updatesEnabled = Updates.isEnabled && !__DEV__;
  const nativeUpdatesEnabled = Platform.OS === 'android' && !__DEV__;
  const [status, setStatus] = useState<UpdateStatus>(updatesEnabled ? 'checking' : 'unavailable');
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');
  const [nativeRelease, setNativeRelease] = useState<NativeRelease | null>(null);
  const [nativeReleaseError, setNativeReleaseError] = useState('');
  const [downloadingNativeRelease, setDownloadingNativeRelease] = useState(false);
  const lastCheckedAt = useRef(0);
  const inFlight = useRef(false);
  const announcedUpdateId = useRef('');
  const nativeCheckInFlight = useRef(false);
  const lastNativeCheckAt = useRef(0);
  const nativeDownloadInFlight = useRef(false);
  const enabled = updatesEnabled;

  const announceUpdate = useCallback(async (updateId: string) => {
    if (announcedUpdateId.current === updateId) return;
    announcedUpdateId.current = updateId;
    try {
      const permission = await Notifications.getPermissionsAsync();
      if (permission.granted) {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: 'SmartRoom update available',
            body: 'A new app update is ready. Open Settings to install it.',
            sound: true,
            data: {path: '/settings', type: 'app_update'},
          },
          trigger: null,
        });
      } else {
        Alert.alert(
          'SmartRoom update available',
          'A new app update is ready. Open Settings and tap Update now to install it.',
        );
      }
    } catch (notificationError) {
      setError(`Update is available, but its notification could not be shown: ${err(notificationError)}`);
      Alert.alert(
        'SmartRoom update available',
        'A new app update is ready. Open Settings and tap Update now to install it.',
      );
    }
  }, []);

  const checkForUpdate = useCallback(async () => {
    if (!enabled) {
      setStatus('unavailable');
      setError('');
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus('checking');
    setError('');
    try {
      const result = await Updates.checkForUpdateAsync();
      lastCheckedAt.current = Date.now();
      if (!result.isAvailable) {
        setStatus('up_to_date');
        return;
      }
      setStatus('available');
      await announceUpdate(result.manifest.id);
    } catch (checkError) {
      setStatus('error');
      setError(`Could not check for app updates: ${err(checkError)}`);
    } finally {
      inFlight.current = false;
    }
  }, [announceUpdate, enabled]);

  const installUpdate = useCallback(async () => {
    if (!enabled || inFlight.current) return;
    inFlight.current = true;
    setInstalling(true);
    setError('');
    try {
      const result = await Updates.checkForUpdateAsync();
      if (!result.isAvailable) {
        lastCheckedAt.current = Date.now();
        setStatus('up_to_date');
        return;
      }
      setStatus('available');
      const fetched = await Updates.fetchUpdateAsync();
      if (!fetched.isNew) {
        setStatus('up_to_date');
        return;
      }
      setStatus('ready');
      await Updates.reloadAsync();
    } catch (installError) {
      setStatus('available');
      setError(`Could not install the app update: ${err(installError)}`);
    } finally {
      inFlight.current = false;
      setInstalling(false);
    }
  }, [enabled]);

  const checkForNativeRelease = useCallback(async () => {
    if (!nativeUpdatesEnabled || !userId || nativeCheckInFlight.current) return;
    nativeCheckInFlight.current = true;
    setNativeReleaseError('');
    try {
      const currentBuild = Number(Constants.expoConfig?.android?.versionCode ?? 0);
      if (!Number.isSafeInteger(currentBuild) || currentBuild < 1) {
        throw new Error('The installed Android build number is unavailable.');
      }

      const {data, error: queryError} = await supabase
        .from('app_releases')
        .select('id,app_version,build_number,release_notes')
        .eq('platform', 'android')
        .eq('channel', 'production')
        .order('build_number', {ascending: false})
        .limit(1)
        .maybeSingle();
      if (queryError) throw queryError;

      lastNativeCheckAt.current = Date.now();
      if (data && Number(data.build_number) > currentBuild) {
        setNativeRelease({
          id: data.id,
          app_version: data.app_version,
          build_number: Number(data.build_number),
          release_notes: data.release_notes,
        });
      } else {
        setNativeRelease(null);
      }
    } catch (checkError) {
      setNativeReleaseError(`Could not check for APK updates: ${err(checkError)}`);
    } finally {
      nativeCheckInFlight.current = false;
    }
  }, [nativeUpdatesEnabled, userId]);

  const downloadNativeRelease = useCallback(async () => {
    if (!nativeUpdatesEnabled || !userId || !nativeRelease || nativeDownloadInFlight.current) return;
    nativeDownloadInFlight.current = true;
    setDownloadingNativeRelease(true);
    setNativeReleaseError('');
    try {
      const {data, error: downloadError} = await supabase.functions.invoke<{url: string}>(
        'app-update-download',
        {body: {release_id: nativeRelease.id}},
      );
      if (downloadError) throw downloadError;
      if (typeof data?.url !== 'string' || new URL(data.url).protocol !== 'https:') {
        throw new Error('The APK download link is invalid.');
      }
      await Linking.openURL(data.url);
    } catch (downloadError) {
      setNativeReleaseError(`Could not open the APK download: ${err(downloadError)}`);
    } finally {
      nativeDownloadInFlight.current = false;
      setDownloadingNativeRelease(false);
    }
  }, [nativeRelease, nativeUpdatesEnabled, userId]);

  useEffect(() => {
    if (!enabled) return;
    const initialCheck = setTimeout(() => void checkForUpdate(), 1500);
    const onAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active' && Date.now() - lastCheckedAt.current >= MIN_CHECK_INTERVAL_MS) {
        void checkForUpdate();
      }
    };
    const subscription = AppState.addEventListener('change', onAppStateChange);
    return () => {
      clearTimeout(initialCheck);
      subscription.remove();
    };
  }, [checkForUpdate, enabled]);

  useEffect(() => {
    if (!nativeUpdatesEnabled || !userId) return;
    const initialCheck = setTimeout(() => void checkForNativeRelease(), 1800);
    const onAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active' && Date.now() - lastNativeCheckAt.current >= MIN_CHECK_INTERVAL_MS) {
        void checkForNativeRelease();
      }
    };
    const subscription = AppState.addEventListener('change', onAppStateChange);
    const notificationReceived = Notifications.addNotificationReceivedListener(notification => {
      if (notification.request.content.data?.type === 'native_app_update') {
        void checkForNativeRelease();
      }
    });
    const notificationResponse = Notifications.addNotificationResponseReceivedListener(response => {
      if (response.notification.request.content.data?.type === 'native_app_update') {
        void checkForNativeRelease();
      }
    });
    return () => {
      clearTimeout(initialCheck);
      subscription.remove();
      notificationReceived.remove();
      notificationResponse.remove();
    };
  }, [checkForNativeRelease, nativeUpdatesEnabled, userId]);

  return (
    <AppUpdateContext.Provider value={{
      enabled,
      status,
      installing,
      error,
      installUpdate,
      nativeRelease: userId && nativeUpdatesEnabled ? nativeRelease : null,
      nativeReleaseError: userId && nativeUpdatesEnabled ? nativeReleaseError : '',
      downloadingNativeRelease,
      downloadNativeRelease,
    }}>
      {children}
    </AppUpdateContext.Provider>
  );
}
