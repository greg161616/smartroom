import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {Alert, AppState, type AppStateStatus} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Updates from 'expo-updates';
import {err} from './ui';

type UpdateStatus = 'checking' | 'available' | 'ready' | 'up_to_date' | 'unavailable' | 'error';
type UpdateContextValue = {
  enabled: boolean;
  status: UpdateStatus;
  installing: boolean;
  error: string;
  installUpdate: () => Promise<void>;
};

const AppUpdateContext = createContext<UpdateContextValue | null>(null);
const MIN_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export function useAppUpdates() {
  const context = useContext(AppUpdateContext);
  if (!context) throw new Error('useAppUpdates must be used within AppUpdateProvider.');
  return context;
}

export function AppUpdateProvider({children}: {children: React.ReactNode}) {
  const updatesEnabled = Updates.isEnabled && !__DEV__;
  const [status, setStatus] = useState<UpdateStatus>(updatesEnabled ? 'checking' : 'unavailable');
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');
  const lastCheckedAt = useRef(0);
  const inFlight = useRef(false);
  const announcedUpdateId = useRef('');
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

  return (
    <AppUpdateContext.Provider value={{enabled, status, installing, error, installUpdate}}>
      {children}
    </AppUpdateContext.Provider>
  );
}
