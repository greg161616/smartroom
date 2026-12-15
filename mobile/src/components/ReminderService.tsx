import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Platform, Pressable, Text, View} from 'react-native';
import {isRunningInExpoGo} from 'expo';
import Constants from 'expo-constants';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useRouter} from 'expo-router';
import * as Notifications from 'expo-notifications';
import {useAuth} from '../contexts/AppContext';
import {useWorkspace} from '../contexts/WorkspaceContext';
import {useTheme, err} from './ui';
import {supabase} from '../lib/supabase';
import {playNotificationSound} from '../lib/notificationSound';

if (Platform.OS !== 'web') {
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
  } catch {}
}

type PendingNotification = {
  id: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  delivery_revision: number;
  updated_at: string;
};

export function ReminderService() {
  const {session} = useAuth();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {switchWorkspace} = useWorkspace();
  const [message, setMessage] = useState<PendingNotification | null>(null);
  const [serviceError, setServiceError] = useState('');
  const [pushError, setPushError] = useState<{userId: string; message: string} | null>(null);
  const userId = session?.user.id;
  const checkingRef = useRef(false);
  const cursorRef = useRef('');
  const seenRef = useRef(new Set<string>());
  const handledResponseRef = useRef('');

  const openNotification = useCallback(async (data: Record<string, unknown> | undefined) => {
    if (data?.type === 'moment_shared' || data?.type === 'moment_reaction' || data?.type === 'moment_comment') {
      const ownerId = typeof data.workspaceOwnerId === 'string' ? data.workspaceOwnerId : '';
      if (ownerId) {
        try {
          await switchWorkspace(ownerId);
        } catch (workspaceError) {
          setServiceError(`Could not open the Moment workspace: ${err(workspaceError)}`);
          return;
        }
      }
      router.push({pathname: '/notes', params: {showMoments: '1'}} as never);
      return;
    }
    if (data?.path === '/notes') {
      router.push('/notes' as never);
      return;
    }
    if (data?.path === '/workout') {
      router.push({pathname: '/calendar', params: {section: 'workout'}} as never);
      return;
    }
    if (data?.path === '/settings') {
      router.push('/settings' as never);
      return;
    }
    router.push({pathname: '/activity', params: {section: 'notifications'}} as never);
  }, [router, switchWorkspace]);

  const handleNotificationResponse = useCallback((response: Notifications.NotificationResponse) => {
    const data = response.notification.request.content.data as Record<string, unknown> | undefined;
    if (data?.type === 'workout_reminder') return;
    const responseKey = `${response.notification.request.identifier}:${response.actionIdentifier}`;
    if (handledResponseRef.current === responseKey) return;
    handledResponseRef.current = responseKey;
    void openNotification(response.notification.request.content.data);
    void Notifications.clearLastNotificationResponseAsync().catch(error => {
      setServiceError(`Notification response could not be cleared: ${err(error)}`);
    });
  }, [openNotification]);

  const checkNotifications = useCallback(async () => {
    if (!userId || checkingRef.current) return;
    checkingRef.current = true;
    const upperBound = new Date().toISOString();
    try {
      let deliveryFailure = '';
      const {data: preference, error: preferenceError} = await supabase.from('notification_preferences')
        .select('browser_notifications,sound_enabled')
        .eq('user_id', userId)
        .maybeSingle();
      if (preferenceError) throw preferenceError;

      const {data, error} = await supabase.from('notifications')
        .select('id,title,body,data,delivery_revision,updated_at')
        .eq('owner_id', userId)
        .eq('status', 'active')
        .gt('updated_at', cursorRef.current)
        .lte('updated_at', upperBound)
        .order('updated_at', {ascending: true})
        .limit(100);
      if (error) throw error;
      cursorRef.current = upperBound;
      const fresh = ((data ?? []) as PendingNotification[]).filter(item => {
        const key = `${item.id}:${item.delivery_revision}`;
        if (seenRef.current.has(key)) return false;
        seenRef.current.add(key);
        return true;
      });
      if (fresh.length) {
        setMessage(fresh[fresh.length - 1]);
        if (Platform.OS !== 'web' && isRunningInExpoGo()) {
          try {
            const perms = await Notifications.getPermissionsAsync();
            if (perms.status === 'granted') {
              for (const notification of fresh) {
                if (notification.data.browser_notifications === false) continue;
                await Notifications.scheduleNotificationAsync({
                  content: {
                    title: notification.title,
                    body: notification.body,
                    sound: true,
                    data: {
                      ...notification.data,
                      path: typeof notification.data.path === 'string'
                        ? notification.data.path
                        : '/activity?section=notifications',
                    },
                  },
                  trigger: null,
                });
              }
            }
          } catch {}
        }
        if (preference?.sound_enabled && Platform.OS === 'web') {
          try {
            if (!playNotificationSound()) {
              deliveryFailure = 'Notification sound is enabled but not activated. Re-enable it from Automation settings.';
            }
          } catch (soundError) {
            deliveryFailure = `Notification sound failed: ${err(soundError)}`;
          }
        }
      }
      setServiceError(deliveryFailure);
    } catch (error) {
      setServiceError(`Notification check failed: ${err(error)}`);
    } finally {
      checkingRef.current = false;
    }
  }, [userId]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = Notifications.addNotificationResponseReceivedListener(handleNotificationResponse);
    let active = true;
    void Notifications.getLastNotificationResponseAsync().then(response => {
      if (active && response) handleNotificationResponse(response);
    }).catch(error => {
      if (active) setServiceError(`Notification response could not be read: ${err(error)}`);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [handleNotificationResponse]);

  useEffect(() => {
    if (!userId || Platform.OS === 'web') return;
    let active = true;
    const supportsPush = !isRunningInExpoGo();
    let retry: ReturnType<typeof setTimeout>;
    let registrations = Promise.resolve();

    const register = (askPermission = false, devicePushToken?: Notifications.DevicePushToken) => {
      registrations = registrations.then(async () => {
        if (!active || !supportsPush) return;
        clearTimeout(retry);
        // Let Expo use its fallback channel on Android binaries with older channel enums.
        let permission = await Notifications.getPermissionsAsync();
        if (active && askPermission && !permission.granted && permission.canAskAgain) {
          permission = await Notifications.requestPermissionsAsync();
        }
        if (!active || !supportsPush) return;
        const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
        const token = permission.granted
          ? (await Notifications.getExpoPushTokenAsync({projectId, devicePushToken})).data
          : null;
        if (!active) return;
        const {error} = await supabase.rpc('register_app_push_device', {
          p_token: token,
          p_platform: Platform.OS === 'android' ? 'android' : 'ios',
        });
        if (error) throw error;
        setPushError(null);
      }).catch(error => {
        if (active) setPushError({userId, message: `Push registration failed: ${err(error)}`});
        if (active && AppState.currentState === 'active') {
          retry = setTimeout(() => register(), 60_000);
        }
      });
    };
    register(true);
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') register();
    });
    const tokenChanges = supportsPush ? Notifications.addPushTokenListener(token => register(false, token)) : null;
    return () => {
      active = false;
      clearTimeout(retry);
      foreground.remove();
      tokenChanges?.remove();
    };
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      seenRef.current.clear();
      return;
    }
    cursorRef.current = new Date(Date.now() - 10_000).toISOString();
    const firstCheck = setTimeout(() => void checkNotifications(), 0);
    const interval = setInterval(() => void checkNotifications(), 30_000);
    return () => {
      clearTimeout(firstCheck);
      clearInterval(interval);
    };
  }, [checkNotifications, userId]);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 12_000);
    return () => clearTimeout(timer);
  }, [message]);

  const pushErrorMessage = pushError && pushError.userId === userId ? pushError.message : '';
  if ((!message || !userId) && !serviceError && !pushErrorMessage) return null;
  return (
    <View pointerEvents="box-none" style={{
      position: 'absolute',
      left: 12,
      right: 12,
      bottom: Math.max(insets.bottom, 14) + 72,
      alignItems: 'center',
    }}>
      <View style={{
        width: '100%',
        maxWidth: 560,
        padding: 13,
        borderWidth: 1,
        borderColor: serviceError || pushErrorMessage ? t.bad : t.line,
        borderRadius: 16,
        backgroundColor: t.soft,
        shadowColor: '#000000',
        shadowOpacity: 0.22,
        shadowRadius: 12,
        shadowOffset: {width: 0, height: 6},
        elevation: 6,
        gap: 8,
      }}>
        {message && userId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open notification center"
            onPress={() => openNotification(message.data)}
            style={{flexDirection: 'row', alignItems: 'center', gap: 9}}
          >
            <Ionicons name="notifications" color={t.accent} size={19} />
            <View style={{flex: 1, gap: 2}}>
              <Text style={{color: t.text, fontWeight: '700'}}>{message.title}</Text>
              <Text style={{color: t.muted, fontSize: 13}} numberOfLines={2}>{message.body}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss toast" onPress={() => setMessage(null)}>
              <Ionicons name="close" color={t.muted} size={20} />
            </Pressable>
          </Pressable>
        ) : null}
        {serviceError ? <Text style={{color: t.bad, fontSize: 12}}>{serviceError}</Text> : null}
        {pushErrorMessage ? <Text style={{color: t.bad, fontSize: 12}}>{pushErrorMessage}</Text> : null}
      </View>
    </View>
  );
}
