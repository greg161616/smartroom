import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import {
  AndroidImportance,
  AndroidNotificationVisibility,
} from 'expo-notifications';
import {Platform} from 'react-native';
import {
  buildWorkoutNotificationPlan,
  isWorkoutReminderEnabled,
  notificationWeekday,
  parseWorkoutTime,
  workoutScheduleFingerprint,
  workoutSnoozeDelayMilliseconds,
  type WorkoutSchedule,
  type WorkoutSettings,
} from './workoutScheduleModel';

const NOTIFICATION_IDS_PREFIX = 'smartroom-workout-notification-ids-v1:';
const LEGACY_IOS_NOTIFICATION_IDS_KEY = 'smartroom-workout-alarm-ids-v1';
const REMINDER_KIND = 'workout_reminder';
const SNOOZE_KIND = 'workout_snooze';

function notificationIdsKey(userId: string) {
  return `${NOTIFICATION_IDS_PREFIX}${userId}`;
}

function channelId(settings: WorkoutSettings) {
  return `workout-${settings.sound_enabled ? 'sound' : 'silent'}-${settings.vibration_enabled ? 'vibrate' : 'quiet'}`;
}

function categoryId(settings: WorkoutSettings) {
  return `workout-reminder-snooze-${settings.snooze_minutes}`;
}

function dataFor(notification: Notifications.NotificationRequest) {
  return notification.content.data as Record<string, unknown> | undefined;
}

function isWorkoutNotification(notification: Notifications.NotificationRequest, userId: string) {
  const data = dataFor(notification);
  return data?.userId === userId && (data.kind === REMINDER_KIND || data.kind === SNOOZE_KIND);
}

async function saveNotificationIds(userId: string, ids: Record<string, string>) {
  if (Object.keys(ids).length) {
    await AsyncStorage.setItem(notificationIdsKey(userId), JSON.stringify(ids));
  } else {
    await AsyncStorage.removeItem(notificationIdsKey(userId));
  }
}

async function cancelLegacyWorkoutNotifications() {
  const raw = await AsyncStorage.getItem(LEGACY_IOS_NOTIFICATION_IDS_KEY);
  if (!raw) return;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Legacy workout notification IDs are invalid.');
  }
  const ids = Object.values(parsed as Record<string, unknown>);
  if (ids.some(id => typeof id !== 'string')) {
    throw new Error('Legacy workout notification IDs are invalid.');
  }
  for (const identifier of ids as string[]) {
    await Notifications.cancelScheduledNotificationAsync(identifier);
  }
  await AsyncStorage.removeItem(LEGACY_IOS_NOTIFICATION_IDS_KEY);
}

export async function registerWorkoutNotificationCategory(settings: WorkoutSettings) {
  if (Platform.OS === 'web') return;
  await Notifications.setNotificationCategoryAsync(categoryId(settings), [
    {
      identifier: 'START_WORKOUT',
      buttonTitle: 'Start Workout',
      options: {opensAppToForeground: true},
    },
    {
      identifier: 'SNOOZE_WORKOUT',
      buttonTitle: `Snooze ${settings.snooze_minutes} Minutes`,
      options: {opensAppToForeground: true},
    },
    {
      identifier: 'DISMISS_WORKOUT',
      buttonTitle: 'Dismiss',
      options: {opensAppToForeground: true},
    },
  ]);
}

export async function workoutNotificationPermissionGranted() {
  if (Platform.OS === 'web') return false;
  const permission = await Notifications.getPermissionsAsync();
  return permission.granted;
}

export async function requestWorkoutNotificationPermissions(settings: WorkoutSettings) {
  if (Platform.OS === 'web') return false;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(channelId(settings), {
      name: 'Workout reminders',
      description: 'Personal weekly workout schedule reminders.',
      importance: AndroidImportance.HIGH,
      sound: settings.sound_enabled ? 'default' : null,
      vibrationPattern: settings.vibration_enabled ? [0, 250, 150, 250] : [],
      enableVibrate: settings.vibration_enabled,
      enableLights: false,
      lightColor: '#A855F7',
      lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
      showBadge: false,
    });
  }
  await registerWorkoutNotificationCategory(settings);
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted;
}

function focusText(schedule: WorkoutSchedule) {
  return schedule.focus.join(' & ');
}

function reminderContent(
  userId: string,
  schedule: WorkoutSchedule,
  settings: WorkoutSettings,
  kind: typeof REMINDER_KIND | typeof SNOOZE_KIND,
) {
  const focus = focusText(schedule);
  const fingerprint = workoutScheduleFingerprint(schedule, settings);
  return {
    title: "💪 It's Workout Time!",
    body: `Today's focus is ${focus}. Let's get stronger!`,
    sound: settings.sound_enabled ? 'default' as const : false,
    categoryIdentifier: categoryId(settings),
    data: {
      type: REMINDER_KIND,
      kind,
      userId,
      scheduleId: schedule.id,
      dayOfWeek: schedule.day_of_week,
      focus: schedule.focus,
      fingerprint,
      snoozeMinutes: settings.snooze_minutes,
    },
  };
}

async function cancelNotifications(notifications: Notifications.NotificationRequest[]) {
  for (const notification of notifications) {
    await Notifications.cancelScheduledNotificationAsync(notification.identifier);
  }
}

export async function reconcileWorkoutNotifications(
  userId: string,
  schedules: WorkoutSchedule[],
  settings: WorkoutSettings,
) {
  if (Platform.OS === 'web') return;
  await cancelLegacyWorkoutNotifications();
  await registerWorkoutNotificationCategory(settings);

  const permissionGranted = await workoutNotificationPermissionGranted();
  const allScheduled = await Notifications.getAllScheduledNotificationsAsync();
  const owned = allScheduled.filter(notification => isWorkoutNotification(notification, userId));
  const plan = buildWorkoutNotificationPlan(
    userId,
    schedules,
    settings,
    permissionGranted,
    owned.map(notification => ({
      identifier: notification.identifier,
      data: dataFor(notification),
    })),
  );
  const ids: Record<string, string> = {...plan.keepReminderBySchedule};
  for (const identifier of plan.cancelIdentifiers) {
    await Notifications.cancelScheduledNotificationAsync(identifier);
  }
  for (const schedule of plan.schedulesToCreate) {
    const {hour, minute} = parseWorkoutTime(schedule.workout_time);
    const identifier = await Notifications.scheduleNotificationAsync({
      content: reminderContent(userId, schedule, settings, REMINDER_KIND),
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
        weekday: notificationWeekday(schedule.day_of_week),
        hour,
        minute,
        channelId: channelId(settings),
        delivery: 'bestEffort',
      },
    });
    ids[schedule.id] = identifier;
  }

  for (const [scheduleId, identifier] of Object.entries(plan.keepSnoozeBySchedule)) {
    ids[`snooze:${scheduleId}`] = identifier;
  }
  await saveNotificationIds(userId, ids);
}

export async function scheduleWorkoutSnooze(
  userId: string,
  schedule: WorkoutSchedule,
  settings: WorkoutSettings,
) {
  if (Platform.OS === 'web') throw new Error('Workout reminders are available in the mobile app.');
  if (!(await workoutNotificationPermissionGranted())) {
    throw new Error('Workout notification permission is not enabled.');
  }
  if (!isWorkoutReminderEnabled(schedule, settings)) {
    throw new Error('This workout schedule does not have an active reminder.');
  }
  const current = await Notifications.getAllScheduledNotificationsAsync();
  const previous = current.filter(notification => {
    const data = dataFor(notification);
    return isWorkoutNotification(notification, userId)
      && data?.kind === SNOOZE_KIND
      && data.scheduleId === schedule.id;
  });
  await cancelNotifications(previous);
  const identifier = await Notifications.scheduleNotificationAsync({
    content: reminderContent(userId, schedule, settings, SNOOZE_KIND),
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(Date.now() + workoutSnoozeDelayMilliseconds(settings)),
      channelId: channelId(settings),
      delivery: 'bestEffort',
    },
  });
  const idsRaw = await AsyncStorage.getItem(notificationIdsKey(userId));
  const ids: Record<string, string> = idsRaw ? JSON.parse(idsRaw) as Record<string, string> : {};
  ids[`snooze:${schedule.id}`] = identifier;
  await saveNotificationIds(userId, ids);
}

export async function cancelAccountWorkoutNotifications(userId: string) {
  if (Platform.OS === 'web') return;
  await cancelLegacyWorkoutNotifications();
  const [scheduled, presented] = await Promise.all([
    Notifications.getAllScheduledNotificationsAsync(),
    Notifications.getPresentedNotificationsAsync(),
  ]);
  await cancelNotifications(scheduled.filter(notification => isWorkoutNotification(notification, userId)));
  for (const notification of presented) {
    const data = notification.request.content.data as Record<string, unknown> | undefined;
    if (data?.userId === userId && (data.kind === REMINDER_KIND || data.kind === SNOOZE_KIND)) {
      await Notifications.dismissNotificationAsync(notification.request.identifier);
    }
  }
  await AsyncStorage.removeItem(notificationIdsKey(userId));
}
