import {useEffect} from 'react';
import {Alert} from 'react-native';
import {useAuth} from '../contexts/AppContext';
import {useWorkspace} from '../contexts/WorkspaceContext';
import {flushOfflineCreates} from '../lib/offlineCreateQueue';
import {err} from './ui';
import {useNetworkStatus} from './NetworkStatusBanner';

export function OfflineCreateSync() {
  const offline = useNetworkStatus();
  const {session} = useAuth();
  const {workspaceOwnerId} = useWorkspace();
  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (offline !== false || !userId || !workspaceOwnerId) return undefined;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let hasShownError = false;
    let retryDelay = 5000;

    const sync = async () => {
      try {
        await flushOfflineCreates(userId, workspaceOwnerId);
      } catch (error) {
        if (!active) return;
        if (!hasShownError) {
          Alert.alert('Offline changes not synced', err(error));
          hasShownError = true;
        }
        retryTimer = setTimeout(() => {
          retryDelay = Math.min(retryDelay * 2, 60000);
          void sync();
        }, retryDelay);
      }
    };

    void sync();
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [offline, userId, workspaceOwnerId]);

  return null;
}
