import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {SafeAreaView} from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {useIsFocused, useRouter} from 'expo-router';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import {useNetworkStatus} from '../../components/NetworkStatusBanner';
import {cardSurfaceStyle, err, useTheme, withAlpha} from '../../components/ui';
import {supabase} from '../../lib/supabase';
import {manilaDateTime, parseManila} from '../../lib/automation';
import {activateNotificationSound} from '../../lib/notificationSound';
import {
  addDateDays,
  dateKeyForInstant,
  eventOccurrenceOnDate,
  type CalendarEvent,
} from '../../lib/calendarModel';
import {cutoffForDate, type CutoffFrequency} from '../../lib/salaryModel';

type Recurrence = 'one_time' | 'daily' | 'weekly' | 'monthly';
type AutomationRow = {
  id: string;
  title: string;
  body: string;
  schedule_at: string;
  next_run_at: string | null;
  recurrence: Recurrence;
  recurrence_interval: number;
  enabled: boolean;
  status: 'active' | 'completed' | 'failed' | 'cancelled';
  created_at: string;
};
type NotificationRow = {
  id: string;
  title: string;
  body: string;
  status: 'active' | 'snoozed' | 'completed' | 'dismissed' | 'failed';
  source_type: string;
  data: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
  delivery_error?: string | null;
};
type NotificationPreferences = {
  browser_notifications: boolean;
  sound_enabled: boolean;
  attendance_weekdays: number[];
  time_in_reminder_time: string;
  time_out_reminder_time: string;
  missing_attendance_reminder_time: string;
  salary_cutoff_enabled: boolean;
  salary_lead_days: string;
  salary_reminder_time: string;
};
type UpcomingReminder = {id: string; title: string; time: number; source: string};
const NOTIFICATION_PREVIEW_COUNT = 10;

const PURPLE = '#A855F7';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DEFAULT_PREFERENCES: NotificationPreferences = {
  browser_notifications: false,
  sound_enabled: false,
  attendance_weekdays: [],
  time_in_reminder_time: '',
  time_out_reminder_time: '',
  missing_attendance_reminder_time: '',
  salary_cutoff_enabled: false,
  salary_lead_days: '1',
  salary_reminder_time: '09:00',
};

function localDateTime(timestamp: string) {
  const value = manilaDateTime(Date.parse(timestamp));
  return {date: value.slice(0, 10), time: value.slice(11)};
}

function formattedTime(timestamp: number) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp);
}

function getNextEvent(event: CalendarEvent, after: number) {
  const baseDate = dateKeyForInstant(event.start_at);
  const today = dateKeyForInstant(after);
  const first = event.recurrence === 'none' || today < baseDate ? baseDate : today;
  for (let offset = 0; offset <= 14; offset += 1) {
    const date = addDateDays(first, offset);
    const occurrence = eventOccurrenceOnDate(event, date);
    if (occurrence && Date.parse(occurrence.endAt) > after) return occurrence;
  }
  return null;
}

function getNextAttendanceReminder(now: number, days: number[], time: string) {
  if (!time || !days.length) return null;
  const today = dateKeyForInstant(now);
  for (let offset = 0; offset <= 7; offset += 1) {
    const date = addDateDays(today, offset);
    const [year, month, day] = date.split('-').map(Number);
    if (!days.includes(new Date(Date.UTC(year, month - 1, day)).getUTCDay())) continue;
    const iso = parseManila(`${date} ${time.slice(0, 5)}`);
    if (iso && Date.parse(iso) > now) return Date.parse(iso);
  }
  return null;
}

function ActionButton({
  label,
  onPress,
  secondary = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 42,
        paddingHorizontal: 13,
        paddingVertical: 10,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: secondary ? t.soft : withAlpha(t.accent, 0.16),
        borderColor: secondary ? t.line : withAlpha(t.accent, 0.45),
        borderWidth: 1,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{color: secondary ? t.text : t.accent, fontWeight: '700', fontSize: 13}}>{label}</Text>
    </Pressable>
  );
}

function Field({
  value,
  onChangeText,
  label,
  placeholder,
  multiline = false,
  keyboardType = 'default',
}: {
  value: string;
  onChangeText: (value: string) => void;
  label: string;
  placeholder?: string;
  multiline?: boolean;
  keyboardType?: 'default' | 'numeric';
}) {
  const t = useTheme();
  return (
    <View style={{gap: 6}}>
      <Text style={{color: t.muted, fontSize: 12, fontWeight: '600'}}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder ?? label}
        placeholderTextColor={t.muted}
        keyboardType={keyboardType}
        multiline={multiline}
        maxLength={multiline ? 1000 : 120}
        style={{
          color: t.text,
          backgroundColor: t.soft,
          borderColor: t.line,
          borderWidth: 1,
          borderRadius: 11,
          padding: 12,
          minHeight: multiline ? 82 : 44,
          textAlignVertical: multiline ? 'top' : 'center',
        }}
      />
    </View>
  );
}

export default function AutomationPage({embedded = false}: {embedded?: boolean} = {}) {
  const t = useTheme();
  const router = useRouter();
  const screenFocused = useIsFocused();
  const {session, background} = useAuth();
  const {workspaceOwnerId, canAccess, switchWorkspace} = useWorkspace();
  const userId = workspaceOwnerId;
  const accountUserId = session?.user.id;
  const offline = useNetworkStatus();
  const notificationCacheKey = accountUserId ? `smartroom-notifications-v1:${accountUserId}` : null;
  const activityAllowed = canAccess('activity');
  const calendarAllowed = canAccess('calendar');
  const salaryAllowed = canAccess('salary');
  const [automations, setAutomations] = useState<AutomationRow[]>([]);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [notificationCacheLoadedKey, setNotificationCacheLoadedKey] = useState<string | null>(null);
  const [failedDeliveryCount, setFailedDeliveryCount] = useState(0);
  const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
  const [upcoming, setUpcoming] = useState<UpcomingReminder[]>([]);
  const [sourceCounts, setSourceCounts] = useState({calendar: 0});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingNotifications, setDeletingNotifications] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [loadingAllNotifications, setLoadingAllNotifications] = useState(false);
  const [error, setError] = useState('');
  const [editorVisible, setEditorVisible] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'unread' | 'active' | 'completed' | 'failed'>('all');
  const [view, setView] = useState<'feed' | 'upcoming' | 'settings'>('feed');
  const [showAllNotifications, setShowAllNotifications] = useState(false);
  const [selectedNotificationIds, setSelectedNotificationIds] = useState<Set<string>>(() => new Set());
  const longPressHandledRef = useRef(false);
  const autoMarkedNotificationsRef = useRef(false);
  const [draft, setDraft] = useState({
    title: '',
    body: '',
    date: '',
    time: '09:00',
    recurrence: 'one_time' as Recurrence,
    interval: '1',
  });

  const loadData = useCallback(async () => {
    if (!userId || !accountUserId || !activityAllowed) {
      setAutomations([]);
      setNotifications([]);
      setUpcoming([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    if (offline !== false) {
      try {
        const cached = notificationCacheKey ? await AsyncStorage.getItem(notificationCacheKey) : null;
        const parsed: unknown = cached ? JSON.parse(cached) : [];
        if (!Array.isArray(parsed)) throw new Error('Saved notifications are invalid.');
        setNotifications(parsed as NotificationRow[]);
        setNotificationCacheLoadedKey(notificationCacheKey);
        setAutomations([]);
        setUpcoming([]);
        setError('');
      } catch (loadError) {
        setError(offline === true ? '' : err(loadError));
      } finally {
        setLoading(false);
      }
      return;
    }
    try {
      if (embedded) {
        const [notificationResult, deliveryResult] = await Promise.all([
          supabase.from('notifications').select('*').eq('owner_id', accountUserId).order('created_at', {ascending: false}).limit(150),
          supabase.from('notification_deliveries')
            .select('notification_id,error').eq('owner_id', accountUserId).eq('status', 'failed'),
        ]);
        if (notificationResult.error) throw notificationResult.error;
        if (deliveryResult.error) throw deliveryResult.error;
        const failedDeliveries = (deliveryResult.data ?? []) as {notification_id: string; error: string | null}[];
        const failedByNotification = new Map(failedDeliveries.map(item => [item.notification_id, item.error]));
        setNotifications(((notificationResult.data ?? []) as NotificationRow[]).map(item => ({
          ...item,
          delivery_error: failedByNotification.get(item.id) ?? null,
        })));
        setNotificationCacheLoadedKey(notificationCacheKey);
        setFailedDeliveryCount(new Set(failedDeliveries.map(item => item.notification_id)).size);
        return;
      }

      const [automationResult, notificationResult, preferenceResult, eventReminderResult, deliveryResult, salarySettingResult] =
        await Promise.all([
          supabase.from('automations').select('*').eq('owner_id', userId).order('next_run_at', {ascending: true}),
          supabase.from('notifications').select('*').eq('owner_id', accountUserId).order('created_at', {ascending: false}).limit(150),
          supabase.from('notification_preferences').select('*').eq('user_id', accountUserId).maybeSingle(),
          calendarAllowed
            ? supabase.from('event_reminders').select('id,event_id,offset_minutes,enabled').eq('owner_id', userId).eq('enabled', true)
            : Promise.resolve(null),
          supabase.from('notification_deliveries')
            .select('notification_id,error').eq('owner_id', accountUserId).eq('status', 'failed'),
          salaryAllowed ? supabase.from('salary_settings')
            .select('cutoff_frequency,cutoff_anchor')
            .eq('owner_id', userId).maybeSingle() : Promise.resolve(null),
        ]);
      for (const result of [automationResult, notificationResult, preferenceResult, eventReminderResult, deliveryResult, salarySettingResult]) {
        if (result?.error) throw result.error;
      }

      const automationRows = (automationResult.data ?? []) as AutomationRow[];
      const failedDeliveries = (deliveryResult.data ?? []) as {notification_id: string; error: string | null}[];
      const failedByNotification = new Map(failedDeliveries.map(item => [item.notification_id, item.error]));
      const notificationRows = ((notificationResult.data ?? []) as NotificationRow[]).map(item => ({
        ...item,
        delivery_error: failedByNotification.get(item.id) ?? null,
      }));
      setAutomations(automationRows);
      setNotifications(notificationRows);
      setNotificationCacheLoadedKey(notificationCacheKey);
      setFailedDeliveryCount(new Set(failedDeliveries.map(item => item.notification_id)).size);
      if (preferenceResult.data) {
        const row = preferenceResult.data as Record<string, unknown>;
        setPreferences({
          browser_notifications: row.browser_notifications === true,
          sound_enabled: row.sound_enabled === true,
          attendance_weekdays: Array.isArray(row.attendance_weekdays)
            ? row.attendance_weekdays.filter((value): value is number => typeof value === 'number')
            : [],
          time_in_reminder_time: typeof row.time_in_reminder_time === 'string' ? row.time_in_reminder_time.slice(0, 5) : '',
          time_out_reminder_time: typeof row.time_out_reminder_time === 'string' ? row.time_out_reminder_time.slice(0, 5) : '',
          missing_attendance_reminder_time: typeof row.missing_attendance_reminder_time === 'string'
            ? row.missing_attendance_reminder_time.slice(0, 5)
            : '',
          salary_cutoff_enabled: row.salary_cutoff_enabled === true,
          salary_lead_days: String(row.salary_lead_days ?? 1),
          salary_reminder_time: typeof row.salary_reminder_time === 'string' ? row.salary_reminder_time.slice(0, 5) : '09:00',
        });
      } else {
        setPreferences(DEFAULT_PREFERENCES);
      }

      const reminders = eventReminderResult?.data ?? [];
      const eventsById = new Map<string, CalendarEvent>();
      if (reminders.length) {
        const {data: eventData, error: eventError} = await supabase.from('calendar_events')
          .select('*').eq('owner_id', userId).in('id', reminders.map(item => item.event_id));
        if (eventError) throw eventError;
        for (const event of (eventData ?? []) as CalendarEvent[]) eventsById.set(event.id, event);
      }

      const now = Date.now();
      const sources: UpcomingReminder[] = [];
      for (const reminder of reminders) {
        const event = eventsById.get(reminder.event_id);
        if (!event) continue;
        const occurrence = getNextEvent(event, now);
        if (!occurrence) continue;
        const start = Date.parse(occurrence.startAt);
        sources.push({
          id: `event:${reminder.id}`,
          title: event.title,
          source: 'Calendar',
          time: Math.max(now, start - reminder.offset_minutes * 60_000),
        });
      }
      const preferenceRow = preferenceResult.data as Record<string, unknown> | null;
      if (preferenceRow) {
        const weekdays = Array.isArray(preferenceRow.attendance_weekdays)
          ? preferenceRow.attendance_weekdays.filter((value): value is number => typeof value === 'number')
          : [];
        const attendanceTimes: [string, string][] = [
          ['Time-in reminder', String(preferenceRow.time_in_reminder_time ?? '')],
          ['Time-out reminder', String(preferenceRow.time_out_reminder_time ?? '')],
          ['Missing attendance alert', String(preferenceRow.missing_attendance_reminder_time ?? '')],
        ];
        for (const [title, time] of attendanceTimes) {
          const next = getNextAttendanceReminder(now, weekdays, time);
          if (next !== null) sources.push({id: `attendance:${title}`, title, source: 'Attendance', time: next});
        }
        if (salaryAllowed && preferenceRow.salary_cutoff_enabled === true && salarySettingResult?.data) {
          const settings = salarySettingResult.data as {
            cutoff_frequency: CutoffFrequency;
            cutoff_anchor: string | null;
          };
          const leadDays = Number(preferenceRow.salary_lead_days ?? 1);
          const reminderTime = String(preferenceRow.salary_reminder_time ?? '09:00').slice(0, 5);
          let cutoff = cutoffForDate(settings.cutoff_frequency, dateKeyForInstant(now), settings.cutoff_anchor);
          let nextTime = parseManila(`${addDateDays(cutoff.end_date, -leadDays)} ${reminderTime}`);
          for (let attempt = 0; attempt < 12 && nextTime && Date.parse(nextTime) <= now; attempt += 1) {
            cutoff = cutoffForDate(settings.cutoff_frequency, addDateDays(cutoff.end_date, 1), settings.cutoff_anchor);
            nextTime = parseManila(`${addDateDays(cutoff.end_date, -leadDays)} ${reminderTime}`);
          }
          if (nextTime && Date.parse(nextTime) > now) {
            sources.push({
              id: 'salary:cutoff',
              title: `Salary cutoff · ${cutoff.end_date}`,
              source: 'Salary',
              time: Date.parse(nextTime),
            });
          }
        }
      }
      setUpcoming(sources.sort((a, b) => a.time - b.time).slice(0, 8));
      setSourceCounts({calendar: reminders.length});
    } catch (loadError) {
      setError(err(loadError));
    } finally {
      setLoading(false);
    }
  }, [accountUserId, activityAllowed, calendarAllowed, embedded, notificationCacheKey, offline, salaryAllowed, userId]);

  useEffect(() => {
    if (!notificationCacheKey || notificationCacheLoadedKey !== notificationCacheKey) return;
    AsyncStorage.setItem(notificationCacheKey, JSON.stringify(notifications))
      .catch(cacheError => setError(`Could not save notifications for offline use: ${err(cacheError)}`));
  }, [notificationCacheKey, notificationCacheLoadedKey, notifications]);

  useEffect(() => {
    const timer = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(timer);
  }, [loadData]);

  const counts = useMemo(() => ({
    upcoming: automations.filter(item => item.enabled && item.status === 'active' && item.next_run_at).length + upcoming.length,
    active: notifications.filter(item => item.status === 'active').length,
    completed: automations.filter(item => item.status === 'completed').length
      + notifications.filter(item => item.status === 'completed').length,
    failed: automations.filter(item => item.status === 'failed').length
      + notifications.filter(item => item.status === 'failed').length + failedDeliveryCount,
    unread: notifications.filter(item => !item.read_at && item.status === 'active').length,
  }), [automations, failedDeliveryCount, notifications, upcoming]);

  const persistPreferences = async (value: NotificationPreferences) => {
    if (offline !== false) throw new Error('Notification settings can only be changed while online.');
    if (!accountUserId) return;
    const timeFields = [
      value.time_in_reminder_time,
      value.time_out_reminder_time,
      value.missing_attendance_reminder_time,
      value.salary_reminder_time,
    ];
    if (timeFields.some(time => time !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      throw new Error('Enter reminder times in 24-hour HH:MM format.');
    }
    const salaryLeadDays = Number(value.salary_lead_days);
    if (!Number.isInteger(salaryLeadDays) || salaryLeadDays < 0 || salaryLeadDays > 30) {
      throw new Error('Days before cutoff must be a whole number from 0 to 30.');
    }
    const {error: saveError} = await supabase.from('notification_preferences').upsert({
      user_id: accountUserId,
      browser_notifications: value.browser_notifications,
      sound_enabled: value.sound_enabled,
      attendance_weekdays: value.attendance_weekdays,
      time_in_reminder_time: value.time_in_reminder_time || null,
      time_out_reminder_time: value.time_out_reminder_time || null,
      missing_attendance_reminder_time: value.missing_attendance_reminder_time || null,
      salary_cutoff_enabled: value.salary_cutoff_enabled,
      salary_lead_days: salaryLeadDays,
      salary_reminder_time: value.salary_reminder_time || '09:00',
      timezone: 'Asia/Manila',
    }, {onConflict: 'user_id'});
    if (saveError) throw saveError;
    setPreferences(value);
  };

  const updatePreference = async (next: NotificationPreferences) => {
    setPreferences(next);
    try {
      await persistPreferences(next);
    } catch (saveError) {
      setError(err(saveError));
      void loadData();
    }
  };

  const requestDeviceNotifications = async () => {
    try {
      if (Platform.OS === 'web') {
        Alert.alert('Device notifications', 'Push notifications are delivered on mobile devices.');
        return;
      }
      const permission = await Notifications.requestPermissionsAsync();
      if (permission.status !== 'granted') {
        Alert.alert('Permission not granted', 'Enable notifications in your device settings to receive push reminders.');
        return;
      }
      await updatePreference({...preferences, browser_notifications: true});
    } catch (permissionError) {
      setError(err(permissionError));
    }
  };

  const setSoundPreference = async (enabled: boolean) => {
    if (enabled && Platform.OS !== 'web') {
      Alert.alert('Sound unavailable', 'Notification sounds are currently supported in the web app while it is open.');
      return;
    }
    if (enabled) {
      try {
        await activateNotificationSound();
      } catch (soundError) {
        setError(err(soundError));
        return;
      }
    }
    await updatePreference({...preferences, sound_enabled: enabled});
  };

  const saveAutomation = async () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Reminder changes are only available while online.');
      return;
    }
    if (!userId || !activityAllowed || !draft.title.trim() || !draft.body.trim()) {
      setError('Enter a title and reminder message.');
      return;
    }
    const scheduleAt = parseManila(`${draft.date} ${draft.time}`);
    const interval = Number(draft.interval);
    if (!scheduleAt || Date.parse(scheduleAt) <= Date.now()) {
      setError('Choose a valid future date and time in Asia/Manila.');
      return;
    }
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) {
      setError('Repeat interval must be between 1 and 365.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const values = {
        owner_id: userId,
        title: draft.title.trim(),
        body: draft.body.trim(),
        schedule_at: scheduleAt,
        next_run_at: scheduleAt,
        recurrence: draft.recurrence,
        recurrence_interval: interval,
        timezone: 'Asia/Manila',
        enabled: true,
        status: 'active',
      };
      const result = editingId
        ? await supabase.from('automations').update(values).eq('id', editingId).eq('owner_id', userId)
        : await supabase.from('automations').insert(values);
      if (result.error) throw result.error;
      setEditorVisible(false);
      setEditingId(null);
      await loadData();
    } catch (saveError) {
      setError(err(saveError));
    } finally {
      setSaving(false);
    }
  };

  const beginEdit = (automation: AutomationRow) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Reminder changes are only available while online.');
      return;
    }
    const dateTime = localDateTime(automation.next_run_at ?? automation.schedule_at);
    setEditingId(automation.id);
    setDraft({
      title: automation.title,
      body: automation.body,
      date: dateTime.date,
      time: dateTime.time,
      recurrence: automation.recurrence,
      interval: String(automation.recurrence_interval),
    });
    setEditorVisible(true);
  };

  const toggleAutomation = async (automation: AutomationRow) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Reminder changes are only available while online.');
      return;
    }
    const nextEnabled = !automation.enabled;
    const {error: updateError} = await supabase.from('automations').update({
      enabled: nextEnabled,
      status: nextEnabled ? 'active' : 'cancelled',
      ...(nextEnabled && !automation.next_run_at ? {next_run_at: new Date().toISOString()} : {}),
    }).eq('id', automation.id).eq('owner_id', userId);
    if (updateError) setError(updateError.message);
    else void loadData();
  };

  const deleteAutomation = (automation: AutomationRow) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Deleting reminders is only available while online.');
      return;
    }
    const remove = async () => {
      const {error: deleteError} = await supabase.from('automations').delete()
        .eq('id', automation.id).eq('owner_id', userId);
      if (deleteError) setError(deleteError.message);
      else void loadData();
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (window.confirm(`Delete "${automation.title}"?`)) void remove();
    } else {
      Alert.alert('Delete reminder?', automation.title, [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Delete', style: 'destructive', onPress: () => void remove()},
      ]);
    }
  };

  const createTestNotification = async () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Creating test notifications is only available while online.');
      return;
    }
    const {error: testError} = await supabase.rpc('create_test_notification');
    if (testError) setError(testError.message);
    else void loadData();
  };

  const updateNotification = async (
    notification: NotificationRow,
    action: 'read' | 'dismiss' | 'complete' | 'snooze',
  ) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Notification actions are only available while online.');
      return;
    }
    if (!accountUserId) return;
    const update = action === 'snooze'
      ? {status: 'snoozed', snoozed_until: new Date(Date.now() + 15 * 60_000).toISOString(), read_at: null}
      : action === 'complete'
        ? {status: 'completed', read_at: new Date().toISOString()}
        : action === 'dismiss'
          ? {status: 'dismissed', read_at: new Date().toISOString()}
          : {read_at: new Date().toISOString()};
    const {error: updateError} = await supabase.from('notifications').update(update)
      .eq('id', notification.id).eq('owner_id', accountUserId);
    if (updateError) setError(updateError.message);
    else void loadData();
  };

  const markAllNotificationsRead = useCallback(async () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Marking notifications as read is only available while online.');
      return;
    }
    if (!accountUserId || markingAllRead) return;
    const readAt = new Date().toISOString();
    setMarkingAllRead(true);
    setError('');
    try {
      const {error: updateError} = await supabase.from('notifications')
        .update({read_at: readAt})
        .eq('owner_id', accountUserId)
        .eq('status', 'active')
        .is('read_at', null);
      if (updateError) throw updateError;
      setNotifications(current => current.map(notification => (
        notification.status === 'active' && !notification.read_at
          ? {...notification, read_at: readAt}
          : notification
      )));
      setSelectedNotificationIds(new Set());
    } catch (updateError) {
      setError(`Could not mark notifications as read: ${err(updateError)}`);
    } finally {
      setMarkingAllRead(false);
    }
  }, [accountUserId, markingAllRead, offline]);

  useEffect(() => {
    if (!embedded || !screenFocused) {
      autoMarkedNotificationsRef.current = false;
      return;
    }
    if (loading || offline !== false || !accountUserId || autoMarkedNotificationsRef.current) return;
    autoMarkedNotificationsRef.current = true;
    void markAllNotificationsRead();
  }, [accountUserId, embedded, loading, markAllNotificationsRead, offline, screenFocused]);

  const deleteNotifications = async (ids: string[]) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Deleting notifications is only available while online.');
      return;
    }
    if (!ids.length) return;
    if (!accountUserId) {
      setError('Sign in to delete notifications.');
      return;
    }
    if (deletingNotifications) return;
    setDeletingNotifications(true);
    setError('');
    try {
      const {error: deleteError} = await supabase.from('notifications').delete()
        .eq('owner_id', accountUserId).in('id', ids);
      if (deleteError) throw deleteError;
      const deletedIds = new Set(ids);
      setNotifications(current => current.filter(item => !deletedIds.has(item.id)));
      setSelectedNotificationIds(current => new Set([...current].filter(id => !deletedIds.has(id))));
    } catch (deleteError) {
      setError(`Could not delete notification${ids.length === 1 ? '' : 's'}: ${err(deleteError)}`);
    } finally {
      setDeletingNotifications(false);
    }
  };

  const confirmDeleteNotifications = (ids: string[]) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Notification actions are only available while online.');
      return;
    }
    if (!ids.length) return;
    const title = ids.length === 1 ? 'Delete notification?' : `Delete ${ids.length} notifications?`;
    const message = ids.length === 1
      ? 'This notification will be permanently deleted.'
      : 'These notifications will be permanently deleted.';
    const confirm = () => void deleteNotifications(ids);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (window.confirm(`${title}\n${message}`)) confirm();
      return;
    }
    Alert.alert(title, message, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Delete', style: 'destructive', onPress: confirm},
    ]);
  };

  const toggleNotificationSelection = (id: string) => {
    if (offline !== false) return;
    setSelectedNotificationIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const beginNotificationSelection = (id: string) => {
    if (offline !== false) return;
    longPressHandledRef.current = true;
    setSelectedNotificationIds(current => new Set(current).add(id));
  };

  const revealAllNotifications = async () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Loading older notifications is only available while online.');
      return;
    }
    if (!accountUserId || loadingAllNotifications) return;
    setLoadingAllNotifications(true);
    setError('');
    try {
      let allNotifications = notifications;
      let offset = notifications.length;
      while (true) {
        const {data, error: pageError} = await supabase.from('notifications')
          .select('*')
          .eq('owner_id', accountUserId)
          .order('created_at', {ascending: false})
          .range(offset, offset + 149);
        if (pageError) throw pageError;
        const page = (data ?? []) as NotificationRow[];
        if (!page.length) break;

        const {data: deliveryData, error: deliveryError} = await supabase.from('notification_deliveries')
          .select('notification_id,error')
          .eq('owner_id', accountUserId)
          .eq('status', 'failed')
          .in('notification_id', page.map(item => item.id));
        if (deliveryError) throw deliveryError;
        const failedByNotification = new Map(
          ((deliveryData ?? []) as {notification_id: string; error: string | null}[])
            .map(item => [item.notification_id, item.error]),
        );
        const pageWithDeliveryErrors = page.map(item => ({
          ...item,
          delivery_error: failedByNotification.get(item.id) ?? null,
        }));
        const merged = new Map([...allNotifications, ...pageWithDeliveryErrors].map(item => [item.id, item]));
        allNotifications = [...merged.values()];
        offset += page.length;
        if (page.length < 150) break;
      }
      setNotifications(allNotifications);
      setShowAllNotifications(true);
    } catch (loadError) {
      setError(`Could not load all notifications: ${err(loadError)}`);
    } finally {
      setLoadingAllNotifications(false);
    }
  };

  const openNotification = async (notification: NotificationRow) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Opening notification actions is only available while online.');
      return;
    }
    if (notification.data.type === 'moment_shared' || notification.data.type === 'moment_reaction'
      || notification.data.type === 'moment_comment') {
      const ownerId = typeof notification.data.workspaceOwnerId === 'string'
        ? notification.data.workspaceOwnerId
        : '';
      if (ownerId && ownerId !== workspaceOwnerId) {
        try {
          await switchWorkspace(ownerId);
        } catch (workspaceError) {
          setError(`Could not open the Moment workspace: ${err(workspaceError)}`);
          return;
        }
      }
      router.push({pathname: '/notes', params: {showMoments: '1'}} as never);
      return;
    }
    if (notification.data.path === '/workout' || notification.data.section === 'workout') {
      router.push({pathname: '/calendar', params: {section: 'workout'}} as never);
      return;
    }
    const section = notification.data.section;
    if (section === 'salary' || section === 'attendance') {
      router.push({pathname: '/calendar', params: {section}} as never);
    } else {
      router.push('/calendar');
    }
  };

  const savePreferences = async () => {
    setSaving(true);
    try {
      await persistPreferences(preferences);
      setError('');
    } catch (saveError) {
      setError(err(saveError));
    } finally {
      setSaving(false);
    }
  };

  const visibleNotifications = notifications.filter(notification => {
    if (filter === 'unread') return !notification.read_at && notification.status === 'active';
    if (filter === 'active') return notification.status === 'active' || notification.status === 'snoozed';
    if (filter === 'completed') return notification.status === 'completed' || notification.status === 'dismissed';
    if (filter === 'failed') return notification.status === 'failed' || !!notification.delivery_error;
    return true;
  });
  const notificationsToDisplay = embedded ? notifications : visibleNotifications;
  const displayedNotifications = embedded && !showAllNotifications
    ? notificationsToDisplay.slice(0, NOTIFICATION_PREVIEW_COUNT)
    : notificationsToDisplay;
  const selectionMode = offline === false && selectedNotificationIds.size > 0;
  const allDisplayedNotificationsSelected = displayedNotifications.length > 0
    && displayedNotifications.every(notification => selectedNotificationIds.has(notification.id));
  const toggleSelectAllDisplayedNotifications = () => {
    if (offline !== false) return;
    setSelectedNotificationIds(current => {
      const next = new Set(current);
      displayedNotifications.forEach(notification => {
        if (allDisplayedNotificationsSelected) next.delete(notification.id);
        else next.add(notification.id);
      });
      return next;
    });
  };

  const cardStyle = cardSurfaceStyle(t, 16);
  const setTime = (key: 'time_in_reminder_time' | 'time_out_reminder_time' | 'missing_attendance_reminder_time' | 'salary_reminder_time', value: string) => {
    setPreferences(current => ({...current, [key]: value}));
  };

  if (!activityAllowed) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={{flex: 1, justifyContent: 'center', padding: 24, backgroundColor: background?.kind === 'image' ? 'transparent' : t.bg}}>
        <Text style={{color: t.text, fontSize: 18, fontWeight: '700'}}>Activity access is disabled</Text>
        <Text style={{color: t.muted, marginTop: 8}}>Ask the workspace owner to enable this module for your account.</Text>
      </SafeAreaView>
    );
  }

  const dashboardContent = (
    <>
        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
          <View style={{gap: 4}}>
            <Text style={{fontSize: 25, fontWeight: '800', color: t.text}}>
              {embedded ? 'Notifications' : 'Automation'}
            </Text>
            {!embedded ? <Text style={{color: t.muted}}>Reminders and notifications · Asia/Manila</Text> : null}
          </View>
          <Ionicons name="notifications" color={t.accent} size={26} />
        </View>

        {error && offline !== true ? (
          <View style={{padding: 12, borderRadius: 12, borderWidth: 1, borderColor: t.bad, backgroundColor: t.card}}>
            <Text style={{color: t.bad}}>{error}</Text>
          </View>
        ) : null}
        {loading && !embedded && !automations.length && !notifications.length
          ? <ActivityIndicator color={t.accent} />
          : null}

        {!embedded ? <View style={{flexDirection: 'row', gap: 8}}>
          {([
            ['feed', `Feed${counts.unread ? ` (${counts.unread})` : ''}`],
            ['upcoming', `Upcoming (${counts.upcoming})`],
            ['settings', 'Settings'],
          ] as const).map(([id, label]) => {
            const active = view === id;
            return (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityState={{selected: active}}
                onPress={() => setView(id)}
                style={{
                  flex: 1,
                  minHeight: 38,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: active ? t.accent : t.line,
                  backgroundColor: active ? withAlpha(t.accent, 0.16) : withAlpha(t.card, 0.72),
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 8,
                }}
              >
                <Text numberOfLines={1} style={{color: active ? t.accent : t.muted, fontWeight: '700', fontSize: 13}}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View> : null}

        {!embedded && view === 'upcoming' ? (
        <View style={[cardStyle, {borderWidth: 1, borderRadius: 16, padding: 14, gap: 12}]}>
          <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
            <Text style={{color: t.text, fontSize: 17, fontWeight: '700'}}>Upcoming reminders</Text>
            <ActionButton label={editorVisible ? 'Close' : 'Add'} onPress={() => {
              if (editorVisible) {
                setEditorVisible(false);
                setEditingId(null);
              } else {
                setDraft({
                  title: '',
                  body: '',
                  date: manilaDateTime(Date.now()).slice(0, 10),
                  time: '09:00',
                  recurrence: 'one_time',
                  interval: '1',
                });
                setEditingId(null);
                setEditorVisible(true);
              }
            }} />
          </View>
          {upcoming.length || automations.length ? (
            <>
              {automations.map(item => (
                <View key={item.id} style={{padding: 11, backgroundColor: t.soft, borderRadius: 12, gap: 8}}>
                  <View style={{flexDirection: 'row', justifyContent: 'space-between', gap: 8}}>
                    <View style={{flex: 1, gap: 3}}>
                      <Text style={{color: t.text, fontWeight: '700'}}>{item.title}</Text>
                      <Text style={{color: t.muted, fontSize: 12}}>
                        {item.recurrence.replace('_', ' ')} · {item.next_run_at ? formattedTime(Date.parse(item.next_run_at)) : 'Not scheduled'} · {item.status}
                      </Text>
                    </View>
                    <Switch
                      value={item.enabled}
                      onValueChange={() => void toggleAutomation(item)}
                      disabled={item.status === 'completed' || item.status === 'failed'}
                      trackColor={{false: t.line, true: withAlpha(t.accent, 0.5)}}
                      thumbColor={item.enabled ? t.accent : t.muted}
                    />
                  </View>
                  <View style={{flexDirection: 'row', gap: 8}}>
                    <ActionButton label="Edit" secondary onPress={() => beginEdit(item)} />
                    <ActionButton label="Delete" secondary onPress={() => deleteAutomation(item)} />
                  </View>
                </View>
              ))}
              {upcoming.map(item => (
                <View key={item.id} style={{flexDirection: 'row', alignItems: 'center', gap: 10}}>
                  <Ionicons name="calendar-outline" color={t.accent} size={19} />
                  <View style={{flex: 1}}>
                    <Text style={{color: t.text, fontWeight: '600'}}>{item.title}</Text>
                    <Text style={{color: t.muted, fontSize: 12}}>{item.source} · {formattedTime(item.time)}</Text>
                  </View>
                </View>
              ))}
            </>
          ) : (
            <Text style={{color: t.muted}}>No upcoming reminders. Connected Calendar: {sourceCounts.calendar}.</Text>
          )}

          {editorVisible ? (
            <View style={{borderTopWidth: 1, borderColor: t.line, paddingTop: 12, gap: 11}}>
              <Text style={{color: t.text, fontWeight: '700'}}>{editingId ? 'Edit reminder' : 'Create reminder'}</Text>
              <Field label="Title" value={draft.title} onChangeText={title => setDraft(current => ({...current, title}))} />
              <Field label="Message" value={draft.body} onChangeText={body => setDraft(current => ({...current, body}))} multiline />
              <View style={{flexDirection: 'row', gap: 9}}>
                <View style={{flex: 1}}><Field label="Date (YYYY-MM-DD)" value={draft.date} onChangeText={date => setDraft(current => ({...current, date}))} /></View>
                <View style={{width: 105}}><Field label="Time (HH:MM)" value={draft.time} onChangeText={time => setDraft(current => ({...current, time}))} /></View>
              </View>
              <Text style={{color: t.muted, fontSize: 12}}>Repeat schedule</Text>
              <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 7}}>
                {(['one_time', 'daily', 'weekly', 'monthly'] as const).map(value => (
                  <Pressable key={value} onPress={() => setDraft(current => ({...current, recurrence: value}))}
                    style={{borderRadius: 10, paddingHorizontal: 11, paddingVertical: 8, backgroundColor: draft.recurrence === value ? `${PURPLE}25` : t.soft}}>
                    <Text style={{color: draft.recurrence === value ? PURPLE : t.muted}}>{value.replace('_', ' ')}</Text>
                  </Pressable>
                ))}
              </View>
              {draft.recurrence !== 'one_time' ? (
                <Field label="Repeat every N periods" value={draft.interval} onChangeText={interval => setDraft(current => ({...current, interval}))} keyboardType="numeric" />
              ) : null}
              <ActionButton label={saving ? 'Saving…' : editingId ? 'Save changes' : 'Create reminder'} onPress={() => void saveAutomation()} disabled={saving} />
            </View>
          ) : null}
        </View>
        ) : null}

        {!embedded && view === 'settings' ? (
        <View style={[cardStyle, {borderWidth: 1, borderRadius: 16, padding: 14, gap: 12}]}>
          <Text style={{color: t.text, fontSize: 17, fontWeight: '700'}}>Notification settings</Text>
          <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
            <View style={{flex: 1, gap: 3}}>
              <Text style={{color: t.text, fontWeight: '600'}}>Push notifications</Text>
              <Text style={{color: t.muted, fontSize: 12}}>
                Allow device notification alerts for reminders.
              </Text>
            </View>
            <Switch
              value={preferences.browser_notifications}
              onValueChange={value => {
                if (value) void requestDeviceNotifications();
                else void updatePreference({...preferences, browser_notifications: false});
              }}
              trackColor={{false: t.line, true: withAlpha(t.accent, 0.5)}}
              thumbColor={preferences.browser_notifications ? t.accent : t.muted}
            />
          </View>
          <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
            <View style={{flex: 1}}>
              <Text style={{color: t.text, fontWeight: '600'}}>Notification sound</Text>
              <Text style={{color: t.muted, fontSize: 12}}>Optional sound when SmartRoom is open on web.</Text>
            </View>
            <Switch
              value={preferences.sound_enabled}
              onValueChange={value => void setSoundPreference(value)}
              trackColor={{false: t.line, true: withAlpha(t.accent, 0.5)}}
              thumbColor={preferences.sound_enabled ? t.accent : t.muted}
            />
          </View>
                  <Text style={{color: t.muted, fontSize: 12, lineHeight: 18}}>
            In-app and push reminders keep you updated on upcoming schedules.
          </Text>
          <ActionButton label="Send test notification" secondary onPress={() => void createTestNotification()} />
        </View>
        ) : null}

        {!embedded && view === 'settings' ? (
        <>
        <View style={[cardStyle, {borderWidth: 1, borderRadius: 16, padding: 14, gap: 12}]}>
          <Text style={{color: t.text, fontSize: 17, fontWeight: '700'}}>Attendance reminders</Text>
          <Text style={{color: t.muted, fontSize: 12}}>Select workdays explicitly; reminders never create or modify attendance records.</Text>
          <View style={{flexDirection: 'row', justifyContent: 'space-between', gap: 5}}>
            {WEEKDAYS.map((day, weekday) => {
              const selected = preferences.attendance_weekdays.includes(weekday);
              return (
                <Pressable key={day} onPress={() => setPreferences(current => ({
                  ...current,
                  attendance_weekdays: selected
                    ? current.attendance_weekdays.filter(item => item !== weekday)
                    : [...current.attendance_weekdays, weekday].sort((a, b) => a - b),
                }))} style={{paddingHorizontal: 7, paddingVertical: 8, borderRadius: 9, backgroundColor: selected ? withAlpha(t.accent, 0.16) : t.soft}}>
                  <Text style={{color: selected ? t.accent : t.muted, fontSize: 12, fontWeight: '700'}}>{day}</Text>
                </Pressable>
              );
            })}
          </View>
          <View style={{flexDirection: 'row', gap: 9}}>
            <View style={{flex: 1}}><Field label="Time-in (HH:MM)" value={preferences.time_in_reminder_time} onChangeText={value => setTime('time_in_reminder_time', value)} /></View>
            <View style={{flex: 1}}><Field label="Time-out (HH:MM)" value={preferences.time_out_reminder_time} onChangeText={value => setTime('time_out_reminder_time', value)} /></View>
          </View>
          <Field label="Missing attendance alert (HH:MM)" value={preferences.missing_attendance_reminder_time} onChangeText={value => setTime('missing_attendance_reminder_time', value)} />
        </View>

        <View style={[cardStyle, {borderWidth: 1, borderRadius: 16, padding: 14, gap: 12}]}>
          <Text style={{color: t.text, fontSize: 17, fontWeight: '700'}}>Salary cutoff reminders</Text>
          <Text style={{color: t.muted, fontSize: 12}}>Reads Module 4 cutoff settings and never finalizes payroll.</Text>
          <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
            <Text style={{color: t.text, fontWeight: '600'}}>Enable cutoff reminders</Text>
            <Switch
              value={preferences.salary_cutoff_enabled}
              onValueChange={value => setPreferences(current => ({...current, salary_cutoff_enabled: value}))}
              trackColor={{false: t.line, true: withAlpha(t.accent, 0.5)}}
              thumbColor={preferences.salary_cutoff_enabled ? t.accent : t.muted}
            />
          </View>
          <View style={{flexDirection: 'row', gap: 9}}>
            <View style={{flex: 1}}><Field label="Days before cutoff" value={preferences.salary_lead_days} onChangeText={value => setPreferences(current => ({...current, salary_lead_days: value}))} keyboardType="numeric" /></View>
            <View style={{flex: 1}}><Field label="Reminder time (HH:MM)" value={preferences.salary_reminder_time} onChangeText={value => setTime('salary_reminder_time', value)} /></View>
          </View>
          <ActionButton label={saving ? 'Saving…' : 'Save reminder settings'} onPress={() => void savePreferences()} disabled={saving} />
        </View>
        </>
        ) : null}

        {view === 'feed' ? (
        <View style={[cardStyle, {borderWidth: 1, borderRadius: 16, padding: 14, gap: 12}]}>
          <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
          <Text style={{color: t.text, fontSize: 17, fontWeight: '700'}}>
            {selectionMode ? `${selectedNotificationIds.size} selected` : embedded ? 'Inbox' : 'Notification history'}
          </Text>
            {selectionMode ? (
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                <ActionButton
                  label={allDisplayedNotificationsSelected ? 'Deselect all' : 'Select all'}
                  secondary
                  onPress={toggleSelectAllDisplayedNotifications}
                />
                <ActionButton
                label={deletingNotifications ? 'Deleting…' : 'Delete'}
                  secondary
                  disabled={deletingNotifications}
                  onPress={() => confirmDeleteNotifications([...selectedNotificationIds])}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Cancel notification selection"
                  onPress={() => setSelectedNotificationIds(new Set())}
                  hitSlop={8}
                >
                  <Ionicons name="close-circle" size={23} color={t.muted} />
                </Pressable>
              </View>
            ) : (
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 10}}>
                <Text style={{color: t.accent, fontWeight: '700'}}>{counts.unread} unread</Text>
                {offline === false ? <ActionButton
                  label="Select all"
                  secondary
                  disabled={!displayedNotifications.length}
                  onPress={toggleSelectAllDisplayedNotifications}
                /> : null}
              </View>
            )}
          </View>
          {counts.unread > 0 && offline === false ? (
            <View style={{alignItems: 'flex-end'}}>
              <ActionButton
                label={markingAllRead ? 'Marking read…' : 'Mark all as read'}
                secondary
                disabled={markingAllRead}
                onPress={() => void markAllNotificationsRead()}
              />
            </View>
          ) : null}
          {!embedded ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap: 7}}>
            {(['all', 'unread', 'active', 'completed', 'failed'] as const).map(value => (
              <Pressable key={value} onPress={() => setFilter(value)} style={{paddingHorizontal: 11, paddingVertical: 8, borderRadius: 9, backgroundColor: filter === value ? withAlpha(t.accent, 0.16) : t.soft}}>
                <Text style={{color: filter === value ? t.accent : t.muted, fontWeight: '600'}}>{value}</Text>
              </Pressable>
            ))}
          </ScrollView> : null}
          {loading && !notifications.length ? <ActivityIndicator color={t.accent} /> : null}
          {!notificationsToDisplay.length && !loading ? <Text style={{color: t.muted}}>No notifications yet.</Text> : null}
          {displayedNotifications.map(notification => embedded ? (
            <View key={notification.id} style={{padding: 11, backgroundColor: t.soft, borderRadius: 12}}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 10}}>
                <Pressable
                  accessibilityRole={selectionMode ? 'checkbox' : 'button'}
                  accessibilityState={selectionMode ? {checked: selectedNotificationIds.has(notification.id)} : undefined}
                  accessibilityLabel={selectionMode
                    ? `${selectedNotificationIds.has(notification.id) ? 'Deselect' : 'Select'} notification: ${notification.title}`
                    : `Open notification: ${notification.title}`}
                  onPressIn={() => {longPressHandledRef.current = false;}}
                  onLongPress={() => beginNotificationSelection(notification.id)}
                  onPress={() => {
                    if (longPressHandledRef.current) {
                      longPressHandledRef.current = false;
                      return;
                    }
                    if (selectionMode) {
                      toggleNotificationSelection(notification.id);
                    } else if (notification.data.path) {
                      void openNotification(notification);
                    }
                  }}
                  style={{flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 9}}
                >
                  <Ionicons name={notification.read_at ? 'notifications-outline' : 'notifications'}
                    color={notification.read_at ? t.muted : t.accent} size={19} />
                  <View style={{flex: 1, gap: 3}}>
                    <Text style={{color: t.text, fontWeight: notification.read_at ? '500' : '700'}}>{notification.title}</Text>
                    <Text style={{color: t.muted, fontSize: 13}}>{notification.body}</Text>
                    <Text style={{color: t.muted, fontSize: 11}}>{formattedTime(Date.parse(notification.created_at))}</Text>
                  </View>
                </Pressable>
                {selectionMode ? (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{checked: selectedNotificationIds.has(notification.id)}}
                    accessibilityLabel={`${selectedNotificationIds.has(notification.id) ? 'Deselect' : 'Select'} notification`}
                    onPress={() => toggleNotificationSelection(notification.id)}
                    hitSlop={8}
                  >
                    <Ionicons name={selectedNotificationIds.has(notification.id) ? 'checkbox' : 'square-outline'} size={23} color={selectedNotificationIds.has(notification.id) ? t.accent : t.muted} />
                  </Pressable>
                ) : null}
                {offline === false ? <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Delete notification: ${notification.title}`}
                  disabled={deletingNotifications}
                  onPress={() => confirmDeleteNotifications([notification.id])}
                  hitSlop={8}
                >
                  <Ionicons name="trash-outline" size={20} color={deletingNotifications ? t.muted : t.bad} />
                </Pressable> : null}
              </View>
              {notification.delivery_error && offline !== true ? (
                <Text style={{color: t.bad, fontSize: 11, marginTop: 6}}>Delivery failed: {notification.delivery_error}</Text>
              ) : null}
            </View>
          ) : (
            <View key={notification.id} style={{padding: 11, backgroundColor: t.soft, borderRadius: 12, gap: 8}}>
              <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 8}}>
                <Ionicons name={notification.read_at ? 'notifications-outline' : 'notifications'} color={notification.read_at ? t.muted : t.accent} size={18} />
                <View style={{flex: 1, gap: 3}}>
                  <Text style={{color: t.text, fontWeight: notification.read_at ? '500' : '700'}}>{notification.title}</Text>
                  <Text style={{color: t.muted, fontSize: 13}}>{notification.body}</Text>
                  <Text style={{color: t.muted, fontSize: 11}}>
                    {notification.source_type.replace('_', ' ')} · {formattedTime(Date.parse(notification.created_at))} · {notification.status}
                  </Text>
                  {notification.delivery_error && offline !== true ? (
                    <Text style={{color: t.bad, fontSize: 11}}>Delivery failed: {notification.delivery_error}</Text>
                  ) : null}
                </View>
              </View>
              {offline === false ? <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 7}}>
                {notification.data.path ? <ActionButton label="Open" secondary onPress={() => void openNotification(notification)} /> : null}
                <ActionButton label="Delete" secondary onPress={() => confirmDeleteNotifications([notification.id])} disabled={deletingNotifications} />
                {!notification.read_at && notification.status === 'active'
                  ? <ActionButton label="Mark read" secondary onPress={() => void updateNotification(notification, 'read')} />
                  : null}
                {notification.status === 'active'
                  ? <>
                    <ActionButton label="Snooze 15m" secondary onPress={() => void updateNotification(notification, 'snooze')} />
                    <ActionButton label="Complete" secondary onPress={() => void updateNotification(notification, 'complete')} />
                    <ActionButton label="Dismiss" secondary onPress={() => void updateNotification(notification, 'dismiss')} />
                  </>
                  : null}
              </View> : null}
            </View>
          ))}
          {embedded && offline === false && notificationsToDisplay.length > NOTIFICATION_PREVIEW_COUNT && !showAllNotifications ? (
            <Pressable
              accessibilityRole="button"
              disabled={loadingAllNotifications}
              onPress={() => void revealAllNotifications()}
              style={{minHeight: 44, alignItems: 'center', justifyContent: 'center'}}
            >
              <Text style={{color: t.accent, fontWeight: '700'}}>
                {loadingAllNotifications ? 'Loading all notifications…' : 'See all notifications'}
              </Text>
            </Pressable>
          ) : null}
          {embedded && showAllNotifications && notificationsToDisplay.length > NOTIFICATION_PREVIEW_COUNT ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAllNotifications(false)}
              style={{minHeight: 44, alignItems: 'center', justifyContent: 'center'}}
            >
              <Text style={{color: t.accent, fontWeight: '700'}}>Show fewer</Text>
            </Pressable>
          ) : null}
        </View>
        ) : null}
    </>
  );
  if (embedded) return <View style={{gap: 14}}>{dashboardContent}</View>;
  return (
    <SafeAreaView style={{flex: 1, backgroundColor: background?.kind === 'image' ? 'transparent' : t.bg}} edges={['top']}>
      <ScrollView
        contentContainerStyle={{padding: 18, gap: 14, paddingBottom: 116}}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void loadData()} tintColor={t.accent} />}
      >
        {dashboardContent}
      </ScrollView>
    </SafeAreaView>
  );
}
