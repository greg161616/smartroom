import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {Redirect} from 'expo-router';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useAuth} from '../../contexts/AppContext';
import {useNetworkStatus} from '../../components/NetworkStatusBanner';
import {WorkoutTimePicker} from '../../components/WorkoutTimePicker';
import {cardSurfaceStyle, contrastOn, err, useTheme, withAlpha} from '../../components/ui';
import {
  applyTimeToWorkoutDays,
  formatCountdown,
  formatWorkoutTime,
  getNextWorkoutStart,
  isoWeekday,
  type WorkoutSchedule,
  type WorkoutSettings,
  type WorkoutScheduleSnapshot,
  updateWorkoutScheduleDay,
  WORKOUT_FOCUSES,
  WORKOUT_WEEKDAYS,
} from '../../lib/workoutScheduleModel';
import {
  getOrCreateWorkoutScheduleCache,
  saveWorkoutScheduleCache,
  subscribeWorkoutScheduleCache,
  subscribeWorkoutScheduleSyncStatus,
  syncWorkoutScheduleCache,
  updateWorkoutSettings,
} from '../../lib/workoutScheduleStore';
import {
  launchHomeWorkoutApp,
  inspectHomeWorkoutApp,
  openHomeWorkoutStore,
} from '../../lib/homeWorkoutApp';
import {
  reconcileWorkoutNotifications,
  requestWorkoutNotificationPermissions,
  workoutNotificationPermissionGranted,
} from '../../lib/workoutNotifications';

const CUSTOM_FOCUS = 'Custom Focus';
const SNOOZE_OPTIONS = [5, 10, 15, 30] as const;
const EMPTY_SCHEDULES: WorkoutSchedule[] = [];

function Card({children, style}: {children: React.ReactNode; style?: object}) {
  const t = useTheme();
  return <View style={[styles.card, cardSurfaceStyle(t, 18), style]}>{children}</View>;
}

function ActionButton({
  label,
  icon,
  onPress,
  secondary = false,
  disabled = false,
}: {
  label: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
}) {
  const t = useTheme();
  const color = secondary ? t.text : contrastOn(t.accent);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        {backgroundColor: secondary ? t.soft : t.accent, borderColor: t.line, opacity: disabled ? 0.55 : 1},
      ]}
    >
      {icon ? <Ionicons name={icon} size={17} color={color} /> : null}
      <Text style={{color, fontWeight: '700'}}>{label}</Text>
    </Pressable>
  );
}

function FocusChip({label, selected, onPress}: {label: string; selected: boolean; onPress: () => void}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{selected}}
      onPress={onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 20,
        borderWidth: 1,
        borderColor: selected ? t.accent : t.line,
        backgroundColor: selected ? withAlpha(t.accent, 0.14) : t.card,
      }}
    >
      <Text style={{color: selected ? t.accent : t.text, fontSize: 13, fontWeight: selected ? '700' : '500'}}>
        {label}
      </Text>
    </Pressable>
  );
}

function PreferenceRow({
  title,
  description,
  value,
  onValueChange,
  disabled = false,
}: {
  title: string;
  description?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  const t = useTheme();
  return (
    <View style={styles.preferenceRow}>
      <View style={{flex: 1, gap: 3}}>
        <Text style={{color: t.text, fontSize: 14, fontWeight: '700'}}>{title}</Text>
        {description ? <Text style={{color: t.muted, fontSize: 12, lineHeight: 17}}>{description}</Text> : null}
      </View>
      <Switch
        accessibilityLabel={title}
        disabled={disabled}
        value={value}
        onValueChange={onValueChange}
        trackColor={{false: t.line, true: withAlpha(t.accent, 0.55)}}
        thumbColor={value ? t.accent : t.muted}
      />
    </View>
  );
}

function localDateTime(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function messageFromError(error: unknown) {
  const message = err(error);
  if (message.includes('workout_settings') || message.includes('day_of_week')) {
    return `Workout schedule sync needs supabase/039.sql. ${message}`;
  }
  return message;
}

function syncFailureMessage(message: string, offline: boolean | null) {
  const detail = message.toLowerCase();
  if (offline === true || ['network', 'fetch', 'offline', 'timeout'].some(term => detail.includes(term))) {
    return 'Saved on this device. Sync will retry when internet returns.';
  }
  return `Saved on this device. Sync will retry: ${messageFromError(new Error(message))}`;
}

function DayScheduleRow({
  schedule,
  isToday,
  remindersEnabled,
  disabled,
  onEdit,
  onToggleReminder,
}: {
  schedule: WorkoutSchedule;
  isToday: boolean;
  remindersEnabled: boolean;
  disabled: boolean;
  onEdit: () => void;
  onToggleReminder: () => void;
}) {
  const t = useTheme();
  const weekday = WORKOUT_WEEKDAYS.find(item => item.day === schedule.day_of_week);
  const focusLabel = schedule.is_rest_day
    ? 'Rest day'
    : schedule.focus.length ? schedule.focus.join(' · ') : 'Add workout focus';
  return (
    <View style={[
      styles.dayRow,
      {borderColor: isToday ? withAlpha(t.accent, 0.65) : t.line, backgroundColor: isToday ? withAlpha(t.accent, 0.08) : t.card},
    ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${weekday?.label ?? 'Workout day'}, ${focusLabel}, ${formatWorkoutTime(schedule.workout_time)}. Edit schedule`}
        onPress={onEdit}
        style={styles.dayMain}
      >
        <View style={[
          styles.dayBadge,
          {backgroundColor: isToday ? t.accent : t.soft},
        ]}>
          <Text style={{color: isToday ? contrastOn(t.accent) : t.text, fontSize: 12, fontWeight: '800'}}>
            {weekday?.short ?? 'Day'}
          </Text>
        </View>
        <View style={{flex: 1, gap: 4}}>
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
            <Text style={{color: t.text, fontSize: 14, fontWeight: '700'}}>{weekday?.label}</Text>
            {isToday ? <Text style={{color: t.accent, fontSize: 10, fontWeight: '800'}}>TODAY</Text> : null}
          </View>
          <Text numberOfLines={1} style={{color: schedule.is_rest_day ? t.muted : t.text, fontSize: 12}}>
            {focusLabel}
          </Text>
          {!schedule.is_rest_day && schedule.focus.length ? (
            <Text style={{color: t.muted, fontSize: 11}}>{formatWorkoutTime(schedule.workout_time)}</Text>
          ) : null}
        </View>
        <Ionicons name="chevron-forward" size={17} color={t.muted} />
      </Pressable>
      <View style={styles.reminderControl}>
        <Text style={{color: t.muted, fontSize: 10}}>Reminder</Text>
        <Switch
          accessibilityLabel={`${weekday?.label ?? 'Day'} workout reminder`}
          disabled={disabled || schedule.is_rest_day || !schedule.focus.length || !remindersEnabled}
          value={schedule.reminder_enabled}
          onValueChange={onToggleReminder}
          trackColor={{false: t.line, true: withAlpha(t.accent, 0.55)}}
          thumbColor={schedule.reminder_enabled ? t.accent : t.muted}
        />
      </View>
    </View>
  );
}

export function WorkoutModule({embedded = false}: {embedded?: boolean}) {
  const t = useTheme();
  const {background, session} = useAuth();
  const offline = useNetworkStatus();
  const userId = session?.user.id ?? null;
  const screenBg = background?.kind === 'image' ? 'transparent' : t.bg;
  const [schedules, setSchedules] = useState<WorkoutSchedule[]>([]);
  const [settings, setSettings] = useState<WorkoutSettings | null>(null);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [syncMessage, setSyncMessage] = useState('');
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [permissionKnown, setPermissionKnown] = useState(false);
  const [workoutAppInstalled, setWorkoutAppInstalled] = useState<boolean | null>(null);
  const [workoutAppIcon, setWorkoutAppIcon] = useState<string | null>(null);
  const [editorDay, setEditorDay] = useState<number | null>(null);
  const [editorFocus, setEditorFocus] = useState<string[]>([]);
  const [editorRestDay, setEditorRestDay] = useState(false);
  const [editorReminder, setEditorReminder] = useState(false);
  const [editorTime, setEditorTime] = useState('18:00');
  const [editorApplyToAll, setEditorApplyToAll] = useState(false);
  const [customFocusVisible, setCustomFocusVisible] = useState(false);
  const [customFocusText, setCustomFocusText] = useState('');
  const [editorError, setEditorError] = useState('');
  const [now, setNow] = useState(() => new Date());

  const hasCurrentSchedule = Boolean(userId && loadedUserId === userId);
  const currentSchedules = hasCurrentSchedule ? schedules : EMPTY_SCHEDULES;
  const currentSettings = hasCurrentSchedule ? settings : null;
  const loading = Boolean(userId && loadedUserId !== userId);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!userId) return undefined;
    let active = true;

    const applySnapshot = (snapshot: WorkoutScheduleSnapshot) => {
      if (!active) return;
      setSchedules(snapshot.schedules);
      setSettings(snapshot.settings);
      setLoadedUserId(userId);
      setLoadError('');
    };

    const unsubscribe = subscribeWorkoutScheduleCache((changedUserId, snapshot) => {
      if (changedUserId === userId) applySnapshot(snapshot);
    });

    void getOrCreateWorkoutScheduleCache(userId)
      .then(applySnapshot)
      .catch(error => {
        if (active) {
          setLoadError(messageFromError(error));
          setLoadedUserId(userId);
        }
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [userId]);

  useEffect(() => {
    if (!userId) return undefined;
    const unsubscribe = subscribeWorkoutScheduleSyncStatus((changedUserId, message) => {
      if (changedUserId !== userId) return;
      setSyncMessage(message
        ? syncFailureMessage(message, offline)
        : 'Synced to your account.');
    }, userId);
    return unsubscribe;
  }, [offline, userId]);

  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    let active = true;
    const inspect = async () => {
      const app = await inspectHomeWorkoutApp();
      if (active) {
        setWorkoutAppInstalled(app.installed);
        setWorkoutAppIcon(app.iconUri);
      }
    };
    void inspect();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void inspect();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void workoutNotificationPermissionGranted().then(granted => {
      if (active) {
        setPermissionGranted(granted);
        setPermissionKnown(true);
      }
    }).catch(error => {
      if (active) {
        setLoadError(`Notification permission status could not be checked: ${err(error)}`);
        setPermissionKnown(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const currentDay = isoWeekday(now);
  const todaysSchedule = currentSchedules.find(schedule => schedule.day_of_week === currentDay);
  const todayIsWorkout = Boolean(todaysSchedule && !todaysSchedule.is_rest_day && todaysSchedule.focus.length);
  const nextWorkout = useMemo(() => getNextWorkoutStart(currentSchedules, now), [currentSchedules, now]);
  const todayWorkoutTime = useMemo(() => {
    if (!todayIsWorkout || !todaysSchedule) return null;
    const [hour, minute] = todaysSchedule.workout_time.split(':').map(Number);
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
  }, [now, todayIsWorkout, todaysSchedule]);
  const countdownTarget = todayWorkoutTime && todayWorkoutTime.getTime() > now.getTime()
    ? todayWorkoutTime
    : nextWorkout?.date ?? null;
  const countdownCaption = todayIsWorkout
    ? todayWorkoutTime && todayWorkoutTime.getTime() > now.getTime() ? 'Starts in' : 'Next workout in'
    : nextWorkout ? 'Next workout in' : '';

  const persistSnapshot = useCallback(async (
    nextSchedules: WorkoutSchedule[],
    nextSettings: WorkoutSettings,
  ) => {
    if (!userId) throw new Error('Sign in to save your workout schedule.');
    setSaving(true);
    setLoadError('');
    let snapshot: WorkoutScheduleSnapshot;
    try {
      snapshot = await saveWorkoutScheduleCache(userId, nextSchedules, nextSettings, true);
      setSchedules(snapshot.schedules);
      setSettings(snapshot.settings);
      setSyncMessage(offline === true
        ? 'Saved on this device. Changes will sync when internet returns.'
        : 'Saving schedule…');
      try {
        await reconcileWorkoutNotifications(userId, snapshot.schedules, snapshot.settings);
      } catch (notificationError) {
        setLoadError(`Schedule saved, but reminders could not be updated: ${err(notificationError)}`);
      }
      if (offline === false) {
        try {
          snapshot = await syncWorkoutScheduleCache(userId);
          setSchedules(snapshot.schedules);
          setSettings(snapshot.settings);
          setSyncMessage('Synced to your account.');
        } catch (syncError) {
          setSyncMessage(syncFailureMessage(err(syncError), offline));
        }
      }
    } catch (error) {
      setLoadError(messageFromError(error));
      throw error;
    } finally {
      setSaving(false);
    }
  }, [offline, userId]);

  const requestReminderPermission = useCallback(async (nextSettings: WorkoutSettings) => {
    try {
      const granted = await requestWorkoutNotificationPermissions(nextSettings);
      setPermissionGranted(granted);
      setPermissionKnown(true);
      if (!granted) {
        setLoadError('Notifications are off. Allow notifications in device settings to enable workout reminders.');
      }
      return granted;
    } catch (error) {
      setLoadError(`Notification permission could not be requested: ${err(error)}`);
      return false;
    }
  }, []);

  const updatePreferences = useCallback(async (changes: Partial<Omit<WorkoutSettings, 'user_id'>>) => {
    if (!currentSettings) return;
    let nextSettings = updateWorkoutSettings(currentSettings, changes);
    if (changes.reminders_enabled && !permissionGranted) {
      const granted = await requestReminderPermission(nextSettings);
      if (!granted) return;
    }
    try {
      await persistSnapshot(currentSchedules, nextSettings);
    } catch {
      return;
    }
  }, [currentSchedules, currentSettings, permissionGranted, persistSnapshot, requestReminderPermission]);

  const toggleDayReminder = useCallback(async (schedule: WorkoutSchedule) => {
    if (!currentSettings) return;
    const enable = !schedule.reminder_enabled;
    if (enable && currentSettings.reminders_enabled && !permissionGranted) {
      const granted = await requestReminderPermission(currentSettings);
      if (!granted) return;
    }
    const next = updateWorkoutScheduleDay(currentSchedules, schedule.day_of_week, {reminder_enabled: enable});
    try {
      await persistSnapshot(next, currentSettings);
    } catch {
      return;
    }
  }, [currentSchedules, currentSettings, permissionGranted, persistSnapshot, requestReminderPermission]);

  const openEditor = (schedule: WorkoutSchedule) => {
    setEditorDay(schedule.day_of_week);
    setEditorFocus(schedule.focus);
    setEditorRestDay(schedule.is_rest_day);
    setEditorReminder(schedule.reminder_enabled);
    setEditorTime(schedule.workout_time);
    setEditorApplyToAll(false);
    setCustomFocusVisible(false);
    setCustomFocusText('');
    setEditorError('');
  };

  const toggleFocus = (focus: string) => {
    if (editorRestDay) {
      setEditorRestDay(false);
      setEditorFocus([focus]);
      return;
    }
    setEditorFocus(current => current.includes(focus)
      ? current.filter(item => item !== focus)
      : [...current, focus]);
  };

  const addCustomFocus = () => {
    const value = customFocusText.trim();
    if (!value) {
      setEditorError('Enter a custom workout focus first.');
      return;
    }
    if (value.length > 40) {
      setEditorError('Custom focus must be 40 characters or fewer.');
      return;
    }
    if (editorRestDay) setEditorRestDay(false);
    setEditorFocus(current => current.includes(value) ? current : [...current, value]);
    setCustomFocusText('');
    setEditorError('');
  };

  const saveEditor = async () => {
    if (!currentSettings || editorDay === null) return;
    if (!editorRestDay && editorFocus.length === 0) {
      setEditorError('Choose at least one workout focus or select Rest Day.');
      return;
    }
    const remindersNeedPermission = !editorRestDay
      && editorReminder
      && currentSettings.reminders_enabled
      && !permissionGranted;
    if (remindersNeedPermission && !(await requestReminderPermission(currentSettings))) return;

    let next = updateWorkoutScheduleDay(currentSchedules, editorDay, {
      workout_time: editorTime,
      focus: editorRestDay ? [] : editorFocus,
      is_rest_day: editorRestDay,
      reminder_enabled: editorRestDay ? false : editorReminder,
    });
    if (editorApplyToAll && !editorRestDay) {
      next = applyTimeToWorkoutDays(next, editorTime);
    }
    try {
      await persistSnapshot(next, currentSettings);
      setEditorDay(null);
    } catch {
      setEditorError('Your changes remain saved locally. Check the message on the dashboard for sync details.');
    }
  };

  const updateSnooze = async (value: number) => {
    try {
      await updatePreferences({snooze_minutes: value});
    } catch {
      return;
    }
  };

  const launchWorkout = async () => {
    try {
      const result = await launchHomeWorkoutApp();
      if (result.storeOpened) setWorkoutAppInstalled(false);
    } catch (error) {
      Alert.alert('Could not open Home Workout', `${err(error)}\n\nYou can open the Play Store from the app card.`);
    }
  };

  const openNotificationSettings = async () => {
    try {
      await Linking.openSettings();
    } catch (error) {
      Alert.alert('Notification settings unavailable', err(error));
    }
  };

  const isOffline = offline === true;
  const sortedSchedules = [...currentSchedules].sort((a, b) => a.day_of_week - b.day_of_week);
  const connectedAppInstalled = Platform.OS === 'android' ? workoutAppInstalled : false;

  return (
    <SafeAreaView edges={embedded ? [] : ['top', 'left', 'right', 'bottom']} style={{flex: 1, backgroundColor: screenBg}}>
      <View style={styles.page}>
        <View style={styles.header}>
          <View style={{flex: 1}}>
            <Text style={[styles.eyebrow, {color: t.accent}]}>SMARTROOM · WEEKLY PLAN</Text>
            <Text style={[styles.title, {color: t.text}]}>Workout</Text>
          </View>
          {loading ? <ActivityIndicator color={t.accent} /> : (
            <View style={[styles.syncPill, {backgroundColor: isOffline ? withAlpha(t.warn, 0.14) : t.soft}]}>
              <Ionicons name={isOffline ? 'cloud-offline-outline' : 'cloud-done-outline'} size={15} color={isOffline ? t.warn : t.accent} />
              <Text style={{color: isOffline ? t.warn : t.muted, fontSize: 11, fontWeight: '600'}}>
                {isOffline ? 'Offline' : 'Personal'}
              </Text>
            </View>
          )}
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {loadError ? (
            <View accessibilityRole="alert" style={[styles.message, {borderColor: t.warn, backgroundColor: withAlpha(t.warn, 0.1)}]}>
              <Ionicons name="warning-outline" size={18} color={t.warn} />
              <Text style={{flex: 1, color: t.text, fontSize: 12, lineHeight: 18}}>{loadError}</Text>
            </View>
          ) : null}
          {syncMessage ? (
            <Text accessibilityLiveRegion="polite" style={{color: t.muted, fontSize: 11}}>{syncMessage}</Text>
          ) : null}

          <Card style={styles.dashboard}>
            <View style={styles.dashboardTop}>
              <View style={{flex: 1, gap: 6}}>
                <Text style={[styles.cardEyebrow, {color: t.accent}]}>
                  {todayIsWorkout ? 'TODAY’S WORKOUT' : nextWorkout ? 'NEXT SCHEDULED WORKOUT' : 'YOUR WEEK'}
                </Text>
                <Text style={[styles.dashboardTitle, {color: t.text}]}>
                  {todayIsWorkout
                    ? todaysSchedule?.focus.join(' & ')
                    : nextWorkout ? nextWorkout.schedule.focus.join(' & ') : 'Plan your first workout'}
                </Text>
                <Text style={{color: t.muted, fontSize: 13}}>
                  {todayIsWorkout && todaysSchedule
                    ? `${WORKOUT_WEEKDAYS[currentDay - 1].label} · ${formatWorkoutTime(todaysSchedule.workout_time)}`
                    : nextWorkout
                      ? `${localDateTime(nextWorkout.date)}`
                      : 'Choose a day and workout focus to get started.'}
                </Text>
              </View>
              <View style={[styles.dashboardIcon, {backgroundColor: withAlpha(t.accent, 0.16)}]}>
                <Ionicons name={todayIsWorkout || nextWorkout ? 'barbell' : 'calendar-outline'} size={25} color={t.accent} />
              </View>
            </View>

            {countdownTarget ? (
              <View style={[styles.countdownBox, {backgroundColor: t.soft, borderColor: t.line}]}>
                <Text style={{color: t.muted, fontSize: 11, fontWeight: '700'}}>{countdownCaption}</Text>
                <Text accessibilityLabel={`Countdown ${formatCountdown(countdownTarget.getTime() - now.getTime())}`}
                  style={[styles.countdown, {color: t.accent}]}>
                  {formatCountdown(countdownTarget.getTime() - now.getTime())}
                </Text>
              </View>
            ) : null}
            <ActionButton
              label="Start Workout"
              icon="play"
              disabled={loading}
              onPress={() => void launchWorkout()}
            />
          </Card>

          <View style={styles.sectionHeading}>
            <View style={{flex: 1, gap: 3}}>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Weekly schedule</Text>
              <Text style={{color: t.muted, fontSize: 12}}>Tap a day to set its focus and time.</Text>
            </View>
          </View>

          {loading ? (
            <Card style={styles.emptyState}>
              <ActivityIndicator color={t.accent} />
              <Text style={{color: t.muted, fontSize: 13}}>Loading your schedule…</Text>
            </Card>
          ) : currentSchedules.length === 0 ? (
            <Card style={styles.emptyState}>
              <Ionicons name="calendar-outline" size={28} color={t.accent} />
              <Text style={{color: t.text, fontSize: 15, fontWeight: '700'}}>No workout days saved</Text>
              <Text style={{color: t.muted, textAlign: 'center', fontSize: 12}}>
                Your schedule is stored on this device and syncs to your account when connected.
              </Text>
            </Card>
          ) : (
            <View style={{gap: 8}}>
              {sortedSchedules.map(schedule => (
                <DayScheduleRow
                  key={schedule.day_of_week}
                  schedule={schedule}
                  isToday={schedule.day_of_week === currentDay}
                  remindersEnabled={Boolean(currentSettings?.reminders_enabled)}
                  disabled={saving}
                  onEdit={() => openEditor(schedule)}
                  onToggleReminder={() => void toggleDayReminder(schedule)}
                />
              ))}
            </View>
          )}

          {currentSettings ? (
            <Card style={{gap: 4}}>
              <View style={{gap: 3, marginBottom: 5}}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>Reminder preferences</Text>
                <Text style={{color: t.muted, fontSize: 12}}>Local reminders work without internet.</Text>
              </View>
              <PreferenceRow
                title="Workout reminders"
                description="Master switch for all scheduled workout reminders."
                value={currentSettings.reminders_enabled}
                disabled={saving}
                onValueChange={value => void updatePreferences({reminders_enabled: value})}
              />
              <PreferenceRow
                title="Notification sound"
                description="Android sound follows the workout notification channel."
                value={currentSettings.sound_enabled}
                disabled={saving}
                onValueChange={value => void updatePreferences({sound_enabled: value})}
              />
              <PreferenceRow
                title="Vibration"
                description={Platform.OS === 'ios' ? 'iOS vibration follows system notification settings.' : 'Vibrate when a workout reminder arrives.'}
                value={currentSettings.vibration_enabled}
                disabled={saving}
                onValueChange={value => void updatePreferences({vibration_enabled: value})}
              />
              <View style={[styles.preferenceRow, {paddingVertical: 10}]}>
                <View style={{flex: 1, gap: 3}}>
                  <Text style={{color: t.text, fontSize: 14, fontWeight: '700'}}>Snooze length</Text>
                  <Text style={{color: t.muted, fontSize: 12}}>Notification action duration.</Text>
                </View>
                <View style={styles.snoozeChips}>
                  {SNOOZE_OPTIONS.map(value => (
                    <Pressable
                      key={value}
                      disabled={saving}
                      onPress={() => void updateSnooze(value)}
                      style={{
                        borderRadius: 14,
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        backgroundColor: currentSettings.snooze_minutes === value ? withAlpha(t.accent, 0.18) : t.soft,
                      }}
                    >
                      <Text style={{color: currentSettings.snooze_minutes === value ? t.accent : t.muted, fontSize: 11, fontWeight: '700'}}>
                        {value}m
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {Platform.OS === 'web' ? (
                <Text style={{color: t.muted, fontSize: 11}}>
                  Local workout reminders are available in the Android and iOS apps.
                </Text>
              ) : permissionKnown && !permissionGranted ? (
                <View style={[styles.permissionNotice, {backgroundColor: withAlpha(t.warn, 0.1), borderColor: t.warn}]}>
                  <Ionicons name="notifications-off-outline" size={18} color={t.warn} />
                  <View style={{flex: 1, gap: 3}}>
                    <Text style={{color: t.text, fontSize: 12, fontWeight: '700'}}>Notifications are not allowed</Text>
                    <Text style={{color: t.muted, fontSize: 11}}>Enable them in system settings to receive workout reminders.</Text>
                  </View>
                  <Pressable accessibilityRole="button" onPress={() => void openNotificationSettings()}>
                    <Text style={{color: t.accent, fontSize: 12, fontWeight: '700'}}>Settings</Text>
                  </Pressable>
                </View>
              ) : null}
            </Card>
          ) : null}

          <Card style={styles.connectedApp}>
            <View style={[styles.appIcon, {backgroundColor: t.soft, borderColor: t.line}]}>
              {workoutAppIcon ? (
                <Image source={{uri: workoutAppIcon}} style={{width: 46, height: 46, borderRadius: 11}} />
              ) : (
                <Ionicons name="barbell" size={26} color={t.accent} />
              )}
            </View>
            <View style={{flex: 1, gap: 4}}>
              <Text style={{color: t.text, fontSize: 14, fontWeight: '700'}}>Home Workout – No Equipment</Text>
              <Text style={{color: t.muted, fontSize: 12}}>
                {Platform.OS !== 'android'
                  ? 'Android application'
                  : connectedAppInstalled === null
                    ? 'Checking installation…'
                    : connectedAppInstalled ? 'Installed on this device' : 'Not installed on this device'}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={connectedAppInstalled === false ? 'Open Home Workout on Play Store' : 'Open Home Workout app'}
              onPress={() => {
                if (Platform.OS === 'android') void launchWorkout();
                else void openHomeWorkoutStore().catch(error => Alert.alert('Could not open Play Store', err(error)));
              }}
              style={[styles.appAction, {backgroundColor: withAlpha(t.accent, 0.14)}]}
            >
              <Ionicons name={connectedAppInstalled ? 'open-outline' : 'download-outline'} size={18} color={t.accent} />
            </Pressable>
          </Card>
          <Text style={{color: t.muted, textAlign: 'center', fontSize: 11, lineHeight: 16}}>
            Reminders use your device’s local time. Android may defer delivery due to battery settings and OS alarm limits.
          </Text>
        </ScrollView>
      </View>

      <Modal
        visible={editorDay !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setEditorDay(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable accessibilityLabel="Close schedule editor" style={styles.dismissLayer} onPress={() => setEditorDay(null)} />
          <SafeAreaView edges={['bottom']} style={[styles.sheet, {backgroundColor: t.bg, borderColor: t.line}]}>
            <View style={[styles.sheetHeader, {borderColor: t.line}]}>
              <View style={{flex: 1}}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>
                  Edit {WORKOUT_WEEKDAYS[(editorDay ?? 1) - 1]?.label ?? 'day'}
                </Text>
                <Text style={{color: t.muted, fontSize: 12}}>Choose one or more workout focuses.</Text>
              </View>
              <Pressable accessibilityLabel="Close" onPress={() => setEditorDay(null)} style={styles.closeButton}>
                <Ionicons name="close" size={21} color={t.muted} />
              </Pressable>
            </View>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.sheetBody}
            >
              <Text style={[styles.fieldLabel, {color: t.muted}]}>WORKOUT FOCUS</Text>
              <View style={styles.focusGrid}>
                {WORKOUT_FOCUSES.map(focus => (
                  <FocusChip
                    key={focus}
                    label={focus}
                    selected={editorFocus.includes(focus)}
                    onPress={() => toggleFocus(focus)}
                  />
                ))}
                <FocusChip
                  label={CUSTOM_FOCUS}
                  selected={customFocusVisible}
                  onPress={() => {
                    if (editorRestDay) {
                      setEditorRestDay(false);
                      setEditorFocus([]);
                    }
                    setCustomFocusVisible(value => !value);
                  }}
                />
                <FocusChip
                  label="Rest Day"
                  selected={editorRestDay}
                  onPress={() => {
                    setEditorRestDay(true);
                    setEditorFocus([]);
                    setEditorReminder(false);
                  }}
                />
              </View>

              {editorFocus.filter(focus => !WORKOUT_FOCUSES.includes(focus as (typeof WORKOUT_FOCUSES)[number])).length ? (
                <View style={{gap: 8}}>
                  <Text style={{color: t.muted, fontSize: 12}}>Custom focuses</Text>
                  <View style={styles.focusGrid}>
                    {editorFocus.filter(focus => !WORKOUT_FOCUSES.includes(focus as (typeof WORKOUT_FOCUSES)[number])).map(focus => (
                      <FocusChip
                        key={focus}
                        label={`× ${focus}`}
                        selected
                        onPress={() => setEditorFocus(current => current.filter(item => item !== focus))}
                      />
                    ))}
                  </View>
                </View>
              ) : null}

              {customFocusVisible ? (
                <View style={styles.customFocusRow}>
                  <TextInput
                    accessibilityLabel="Custom workout focus"
                    value={customFocusText}
                    onChangeText={setCustomFocusText}
                    placeholder="e.g. Legs & Abs"
                    placeholderTextColor={t.muted}
                    maxLength={40}
                    returnKeyType="done"
                    onSubmitEditing={addCustomFocus}
                    style={[styles.customInput, {backgroundColor: t.soft, borderColor: t.line, color: t.text}]}
                  />
                  <ActionButton label="Add" onPress={addCustomFocus} />
                </View>
              ) : null}

              {editorRestDay ? (
                <View style={[styles.restNote, {backgroundColor: t.soft}]}>
                  <Ionicons name="bed-outline" size={19} color={t.accent} />
                  <Text style={{flex: 1, color: t.muted, fontSize: 12, lineHeight: 17}}>
                    Rest day clears focuses and turns off reminders for this day.
                  </Text>
                </View>
              ) : (
                <>
                  <Text style={[styles.fieldLabel, {color: t.muted}]}>TIME · DEVICE LOCAL</Text>
                  <WorkoutTimePicker key={editorDay} value={editorTime} onChange={setEditorTime} />
                  <PreferenceRow
                    title="Reminder for this day"
                    description="Uses a recurring weekly local notification."
                    value={editorReminder}
                    disabled={saving || editorRestDay}
                    onValueChange={setEditorReminder}
                  />
                  <PreferenceRow
                    title="Apply time to all workout days"
                    description="Sets this time on every non-rest day."
                    value={editorApplyToAll}
                    disabled={saving}
                    onValueChange={setEditorApplyToAll}
                  />
                </>
              )}

              {editorError ? (
                <Text accessibilityRole="alert" style={{color: t.bad, fontSize: 12}}>{editorError}</Text>
              ) : null}
            </ScrollView>
            <View style={[styles.sheetFooter, {borderColor: t.line}]}>
              <ActionButton label="Cancel" secondary onPress={() => setEditorDay(null)} disabled={saving} />
              <ActionButton
                label={saving ? 'Saving…' : 'Save schedule'}
                icon={saving ? undefined : 'checkmark'}
                onPress={() => void saveEditor()}
                disabled={saving}
              />
            </View>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

export default function WorkoutRoute() {
  return <Redirect href="/calendar?section=workout" />;
}

const styles = StyleSheet.create({
  page: {flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' as const, paddingHorizontal: 17},
  header: {paddingTop: 10, paddingBottom: 8, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10},
  eyebrow: {fontSize: 10, letterSpacing: 1, fontWeight: '800' as const, marginBottom: 3},
  title: {fontSize: 29, fontWeight: '800' as const},
  syncPill: {flexDirection: 'row' as const, alignItems: 'center' as const, gap: 5, paddingVertical: 7, paddingHorizontal: 10, borderRadius: 15},
  content: {gap: 12, paddingTop: 7, paddingBottom: 110},
  card: {padding: 15, gap: 12},
  dashboard: {gap: 13},
  dashboardTop: {flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10},
  cardEyebrow: {fontSize: 10, letterSpacing: 0.8, fontWeight: '800' as const},
  dashboardTitle: {fontSize: 22, lineHeight: 27, fontWeight: '800' as const},
  dashboardIcon: {width: 48, height: 48, borderRadius: 16, alignItems: 'center' as const, justifyContent: 'center' as const},
  countdownBox: {borderWidth: 1, borderRadius: 14, paddingVertical: 10, alignItems: 'center' as const, gap: 2},
  countdown: {fontSize: 28, fontVariant: ['tabular-nums'] as const, fontWeight: '800' as const, letterSpacing: 0.5},
  button: {minHeight: 44, paddingHorizontal: 15, paddingVertical: 10, borderRadius: 12, borderWidth: 1, flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'center' as const, gap: 7},
  sectionHeading: {flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12, marginTop: 3},
  sectionTitle: {fontSize: 17, fontWeight: '800' as const},
  emptyState: {alignItems: 'center' as const, paddingVertical: 22},
  dayRow: {minHeight: 78, flexDirection: 'row' as const, alignItems: 'center' as const, borderWidth: 1, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 9, gap: 6},
  dayMain: {flex: 1, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10, minHeight: 56},
  dayBadge: {width: 43, height: 43, borderRadius: 14, alignItems: 'center' as const, justifyContent: 'center' as const},
  reminderControl: {alignItems: 'center' as const, justifyContent: 'center' as const, width: 72, gap: 1},
  preferenceRow: {minHeight: 58, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10, borderBottomWidth: 0.5, borderColor: '#80808030'},
  snoozeChips: {flexDirection: 'row' as const, gap: 5},
  permissionNotice: {borderWidth: 1, borderRadius: 13, padding: 11, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 9, marginTop: 7},
  connectedApp: {flexDirection: 'row' as const, alignItems: 'center' as const, gap: 11},
  appIcon: {width: 54, height: 54, borderWidth: 1, borderRadius: 15, alignItems: 'center' as const, justifyContent: 'center' as const},
  appAction: {width: 38, height: 38, borderRadius: 13, alignItems: 'center' as const, justifyContent: 'center' as const},
  message: {borderWidth: 1, borderRadius: 13, padding: 11, flexDirection: 'row' as const, alignItems: 'flex-start' as const, gap: 9},
  modalBackdrop: {flex: 1, backgroundColor: '#00000088', justifyContent: 'flex-end' as const},
  dismissLayer: {position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0},
  sheet: {width: '100%' as const, maxWidth: 620, maxHeight: '93%' as const, alignSelf: 'center' as const, borderWidth: 1, borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden'},
  sheetHeader: {minHeight: 68, paddingHorizontal: 18, flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, borderBottomWidth: 1},
  closeButton: {width: 38, height: 38, alignItems: 'center' as const, justifyContent: 'center' as const, borderRadius: 14},
  sheetBody: {paddingHorizontal: 18, paddingVertical: 15, gap: 13, paddingBottom: 24},
  fieldLabel: {fontSize: 10, letterSpacing: 0.9, fontWeight: '800' as const},
  focusGrid: {flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 7},
  customFocusRow: {flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8},
  customInput: {flex: 1, minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderRadius: 12, fontSize: 14},
  restNote: {flexDirection: 'row' as const, alignItems: 'center' as const, gap: 9, padding: 11, borderRadius: 12},
  sheetFooter: {flexDirection: 'row' as const, justifyContent: 'flex-end' as const, gap: 9, paddingHorizontal: 18, paddingVertical: 12, borderTopWidth: 1},
});
