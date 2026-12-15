import {useEffect, useRef} from 'react';
import {AppState, Platform} from 'react-native';
import * as Notifications from 'expo-notifications';
import {useRouter} from 'expo-router';
import {useAuth} from '../contexts/AppContext';
import {useNetworkStatus} from './NetworkStatusBanner';
import {supabase} from '../lib/supabase';
import {
  launchHomeWorkoutApp,
} from '../lib/homeWorkoutApp';
import {
  localTimezone,
} from '../lib/workoutScheduleModel';
import {
  getOrCreateWorkoutScheduleCache,
  readWorkoutScheduleCache,
  saveWorkoutScheduleCache,
  syncWorkoutScheduleCache,
  updateWorkoutSettings,
} from '../lib/workoutScheduleStore';
import {
  cancelAccountWorkoutNotifications,
  reconcileWorkoutNotifications,
  scheduleWorkoutSnooze,
} from '../lib/workoutNotifications';

function reportNotificationError(error: unknown) {
  console.error('Workout notifications could not be reconciled:', error);
}

export function WorkoutNotificationService() {
  const {session} = useAuth();
  const offline = useNetworkStatus();
  const router = useRouter();
  const userId = session?.user.id ?? null;
  const previousUserId = useRef<string | null>(null);
  const handledResponseIds = useRef(new Set<string>());

  useEffect(() => {
    const previous = previousUserId.current;
    if (previous && previous !== userId) {
      void cancelAccountWorkoutNotifications(previous).catch(reportNotificationError);
    }
    previousUserId.current = userId;
    return () => {
      if (userId) {
        void cancelAccountWorkoutNotifications(userId).catch(reportNotificationError);
      }
    };
  }, [userId]);

  useEffect(() => {
    if (!userId || Platform.OS === 'web') return undefined;
    let active = true;

    const reconcile = async () => {
      try {
        let snapshot = await getOrCreateWorkoutScheduleCache(userId);
        if (offline === false) {
          try {
            snapshot = await syncWorkoutScheduleCache(userId);
          } catch (syncError) {
            console.error('Workout schedules remain available from the device cache:', syncError);
            snapshot = (await readWorkoutScheduleCache(userId)) ?? snapshot;
          }
        }

        const timezone = localTimezone();
        if (snapshot.settings.timezone !== timezone) {
          const settings = updateWorkoutSettings(snapshot.settings, {timezone});
          snapshot = await saveWorkoutScheduleCache(userId, snapshot.schedules, settings, true);
          if (offline === false) {
            try {
              snapshot = await syncWorkoutScheduleCache(userId);
            } catch (syncError) {
              console.error('Workout timezone preference remains queued for sync:', syncError);
            }
          }
        }

        if (active) {
          await reconcileWorkoutNotifications(userId, snapshot.schedules, snapshot.settings);
        }
      } catch (error) {
        if (active) reportNotificationError(error);
      }
    };

    void reconcile();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void reconcile();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [offline, userId]);

  useEffect(() => {
    if (!userId || offline !== false || Platform.OS === 'web') return undefined;
    const channel = supabase.channel(`workout-schedule-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'workout_schedules',
        filter: `user_id=eq.${userId}`,
      }, () => {
        void syncWorkoutScheduleCache(userId)
          .then(snapshot => reconcileWorkoutNotifications(userId, snapshot.schedules, snapshot.settings))
          .catch(reportNotificationError);
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'workout_settings',
        filter: `user_id=eq.${userId}`,
      }, () => {
        void syncWorkoutScheduleCache(userId)
          .then(snapshot => reconcileWorkoutNotifications(userId, snapshot.schedules, snapshot.settings))
          .catch(reportNotificationError);
      })
      .subscribe(status => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error(`Workout schedule sync channel ${status.toLowerCase()}.`);
        }
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [offline, userId]);

  useEffect(() => {
    if (!userId || Platform.OS === 'web') return undefined;
    let active = true;

    const handleResponse = async (response: Notifications.NotificationResponse) => {
      const request = response.notification.request;
      const data = request.content.data as Record<string, unknown> | undefined;
      if (data?.type !== 'workout_reminder' || data.userId !== userId) return;
      const responseKey = `${request.identifier}:${response.actionIdentifier}`;
      if (handledResponseIds.current.has(responseKey)) return;
      handledResponseIds.current.add(responseKey);

      try {
        if (response.actionIdentifier === 'DISMISS_WORKOUT') {
          await Notifications.dismissNotificationAsync(request.identifier);
          return;
        }
        if (response.actionIdentifier === 'SNOOZE_WORKOUT') {
          const snapshot = await getOrCreateWorkoutScheduleCache(userId);
          const schedule = snapshot.schedules.find(item => item.id === data.scheduleId);
          if (!schedule || schedule.is_rest_day || !schedule.reminder_enabled
            || !snapshot.settings.reminders_enabled) {
            throw new Error('This workout reminder is no longer active.');
          }
          await scheduleWorkoutSnooze(userId, schedule, snapshot.settings);
          router.navigate({pathname: '/calendar', params: {section: 'workout'}} as never);
          return;
        }
        await launchHomeWorkoutApp();
      } catch (error) {
        reportNotificationError(error);
        router.navigate({pathname: '/calendar', params: {section: 'workout'}} as never);
      } finally {
        await Notifications.clearLastNotificationResponseAsync();
      }
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(response => {
      void handleResponse(response);
    });
    void Notifications.getLastNotificationResponseAsync().then(response => {
      if (active && response) void handleResponse(response);
    }).catch(reportNotificationError);

    return () => {
      active = false;
      subscription.remove();
    };
  }, [router, userId]);

  return null;
}
