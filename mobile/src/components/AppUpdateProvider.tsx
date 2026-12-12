import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {AppState, Linking, Platform, type AppStateStatus} from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as Updates from 'expo-updates';
import {useAuth} from '../contexts/AppContext';
import {supabase} from '../lib/supabase';
import {err} from './ui';

type NativeRelease = {
  id: string;
  app_version: string;
  build_number: number;
  release_notes: string;
};
type UpdateContextValue = {
  error: string;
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
  const [error, setError] = useState('');
  const [nativeRelease, setNativeRelease] = useState<NativeRelease | null>(null);
  const [nativeReleaseError, setNativeReleaseError] = useState('');
  const [downloadingNativeRelease, setDownloadingNativeRelease] = useState(false);
  const lastCheckedAt = useRef(0);
  const inFlight = useRef(false);
  const nativeCheckInFlight = useRef(false);
  const lastNativeCheckAt = useRef(0);
  const nativeDownloadInFlight = useRef(false);
  const checkForUpdate = useCallback(async () => {
    if (!updatesEnabled) {
      setError('');
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setError('');
    try {
      const result = await Updates.checkForUpdateAsync();
      lastCheckedAt.current = Date.now();
      if (!result.isAvailable) {
        return;
      }
      const fetched = await Updates.fetchUpdateAsync();
      if (!fetched.isNew) {
        return;
      }
      await Updates.reloadAsync();
    } catch (checkError) {
      setError(`Could not automatically install the app update: ${err(checkError)}`);
    } finally {
      inFlight.current = false;
    }
  }, [updatesEnabled]);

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
    if (!updatesEnabled) return;
    const initialCheck = setTimeout(() => void checkForUpdate(), 1500);
    const onAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active' && Date.now() - lastCheckedAt.current >= MIN_CHECK_INTERVAL_MS) {
        void checkForUpdate();
      }
    };
    const interval = setInterval(() => {
      if (AppState.currentState === 'active' && Date.now() - lastCheckedAt.current >= MIN_CHECK_INTERVAL_MS) {
        void checkForUpdate();
      }
    }, MIN_CHECK_INTERVAL_MS);
    const subscription = AppState.addEventListener('change', onAppStateChange);
    return () => {
      clearTimeout(initialCheck);
      clearInterval(interval);
      subscription.remove();
    };
  }, [checkForUpdate, updatesEnabled]);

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
      error,
      nativeRelease: userId && nativeUpdatesEnabled ? nativeRelease : null,
      nativeReleaseError: userId && nativeUpdatesEnabled ? nativeReleaseError : '',
      downloadingNativeRelease,
      downloadNativeRelease,
    }}>
      {children}
    </AppUpdateContext.Provider>
  );
}
