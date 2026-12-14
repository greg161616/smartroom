import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Animated, {FadeInDown, FadeOutDown, clamp, runOnJS, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring} from 'react-native-reanimated';
import {SafeAreaView} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {useLocalSearchParams, useRouter} from 'expo-router';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import {useDevice} from '../../contexts/DeviceContext';
import {cardSurfaceStyle, contrastOn, err, useTheme, withAlpha} from '../../components/ui';
import {supabase} from '../../lib/supabase';
import {useNetworkStatus} from '../../components/NetworkStatusBanner';
import {createOfflineId, enqueueOfflineCreates, subscribeOfflineCreateSync} from '../../lib/offlineCreateQueue';
import {Schedules} from '../../components/Schedules';
import WorkoutPage from './workout';
import SalaryPage from './salary';
import {
  addDateDays,
  attendanceWorkedMinutes,
  dateKeyForInstant,
  eventOccurrenceOnDate,
  formatManilaClock,
  formatManilaDate,
  monthDateRange,
  monthGridDays,
  nextWorkoutOccurrence,
  shiftCalendarDate,
  todayInManila,
  workoutOccurrenceOnManilaDate,
  type CalendarEvent,
  type CalendarOccurrence,
  type WorkoutCalendarSchedule,
} from '../../lib/calendarModel';
import {MANILA_ZONE, parseManila, validTime} from '../../lib/automation';
import {
  ATTENDANCE_STATUSES,
  AttendanceEditor,
  CalendarEventEditor,
  confirmPastAttendance,
  eventToDraft,
  newEventDraft,
  attendanceToDraft,
  WorkoutReminderEditor,
  type AttendanceDraft,
  type AttendanceStatus,
  type EventDraft,
  type ScheduleReminderDraft,
} from '../../components/CalendarEditors';

const PURPLE = '#A855F7';
const CALENDAR_ADD_FAB_BOTTOM = 132;
type Section = 'dashboard' | 'calendar' | 'automation' | 'workout' | 'salary';
type EventReminder = {id: string; event_id: string; offset_minutes: number; enabled: boolean};
type AttendanceRecord = {
  id: string;
  owner_id: string;
  work_date: string;
  status: AttendanceStatus;
  time_in: string | null;
  time_out: string | null;
  break_minutes: number;
  worked_minutes: number;
  notes: string;
};
type WorkoutSession = {
  id: string;
  plan_id: string | null;
  routine_name: string;
  status: 'in_progress' | 'completed' | 'abandoned';
  started_at: string;
  completed_at: string | null;
  duration_seconds: number;
};
type ReminderItem = {id: string; title: string; at: Date; description: string};

const EVENT_FILTERS = ['Personal', 'Work', 'Workout', 'Reminder'] as const;
const STATUS_COLORS: Record<AttendanceStatus, string> = {
  present: '#22C55E',
  absent: '#EF4444',
  late: '#F59E0B',
  leave: '#3B82F6',
  rest_day: '#A855F7',
};

function monthLabel(dateKey: string) {
  return new Date(`${dateKey.slice(0, 7)}-01T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function weekdayLabel(dateKey: string, short = false) {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: short ? 'short' : 'long',
    timeZone: 'UTC',
  });
}

function dayNumber(dateKey: string) {
  return Number(dateKey.slice(8, 10));
}

function dateList(first: string, last: string) {
  const result: string[] = [];
  for (let date = first; date <= last; date = addDateDays(date, 1)) result.push(date);
  return result;
}

function occurrencesForDates(
  dates: string[],
  events: CalendarEvent[],
  schedules: WorkoutCalendarSchedule[],
) {
  const result: CalendarOccurrence[] = [];
  for (const date of dates) {
    for (const event of events) {
      const occurrence = eventOccurrenceOnDate(event, date);
      if (occurrence) result.push(occurrence);
    }
    for (const schedule of schedules) {
      const occurrence = workoutOccurrenceOnManilaDate(schedule, date);
      if (occurrence) result.push(occurrence);
    }
  }
  return result.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
}

function nextEventOccurrence(event: CalendarEvent, after: Date) {
  const baseDate = dateKeyForInstant(event.start_at);
  const startDate = event.recurrence === 'none'
    ? baseDate
    : dateKeyForInstant(after) < baseDate ? baseDate : dateKeyForInstant(after);
  for (let offset = 0; offset <= 14; offset += 1) {
    const occurrence = eventOccurrenceOnDate(event, addDateDays(startDate, offset));
    if (occurrence && Date.parse(occurrence.endAt) > after.getTime()) return occurrence;
  }
  return null;
}

function minutesLabel(minutes: number) {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function Card({children, style}: {children: React.ReactNode; style?: object}) {
  const t = useTheme();
  return <View style={[styles.card, cardSurfaceStyle(t, 18), style]}>{children}</View>;
}

function ActionButton({label, icon, onPress, secondary = false, compact = false}: {
  label: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  secondary?: boolean;
  compact?: boolean;
}) {
  const t = useTheme();
  const fg = secondary ? t.text : contrastOn(t.accent);
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={[styles.actionButton, compact && styles.compactButton, {backgroundColor: secondary ? t.soft : t.accent, borderColor: t.line}]}>
      {icon ? <Ionicons name={icon} size={16} color={fg} /> : null}
      <Text style={{color: fg, fontWeight: '700', fontSize: compact ? 12 : 14}}>{label}</Text>
    </Pressable>
  );
}

function FilterChip({label, active, onPress}: {label: string; active: boolean; onPress: () => void}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={[styles.filterChip, {
      backgroundColor: active ? withAlpha(t.accent, 0.16) : withAlpha(t.card, 0.72),
      borderColor: active ? t.accent : t.line,
    }]}>
      <Text style={{color: active ? t.accent : t.muted, fontWeight: '700', fontSize: 12}}>{label}</Text>
    </Pressable>
  );
}

function EventRow({occurrence, onEdit, onReminder}: {
  occurrence: CalendarOccurrence;
  onEdit: () => void;
  onReminder: () => void;
}) {
  const t = useTheme();
  const isWorkout = occurrence.source === 'workout';
  return (
    <View style={[styles.eventRow, {borderColor: t.line}]}>
      <View style={[styles.eventStripe, {backgroundColor: occurrence.color}]} />
      <View style={{flex: 1, gap: 4}}>
        <View style={styles.eventHeading}>
          <Text style={[styles.eventTitle, {color: t.text}]} numberOfLines={1}>{occurrence.title}</Text>
          <Text style={[styles.eventTime, {color: t.muted}]}>
            {occurrence.allDay ? 'All day' : formatManilaClock(occurrence.startAt)}
          </Text>
        </View>
        <Text style={[styles.eventMeta, {color: occurrence.color}]}>
          {isWorkout ? 'Workout schedule' : occurrence.eventType}
          {occurrence.event?.recurrence !== 'none' ? ` · ${occurrence.event?.recurrence}` : ''}
        </Text>
        {occurrence.description ? <Text style={[styles.eventDescription, {color: t.muted}]} numberOfLines={2}>{occurrence.description}</Text> : null}
      </View>
      {isWorkout ? (
        <Pressable accessibilityLabel="Edit workout reminder" onPress={onReminder} hitSlop={8} style={styles.iconButton}>
          <Ionicons name="notifications-outline" size={19} color={t.muted} />
        </Pressable>
      ) : (
        <Pressable accessibilityLabel="Edit calendar event" onPress={onEdit} hitSlop={8} style={styles.iconButton}>
          <Ionicons name="create-outline" size={19} color={t.muted} />
        </Pressable>
      )}
    </View>
  );
}

function AttendanceBadge({status}: {status: AttendanceStatus}) {
  const label = ATTENDANCE_STATUSES.find(item => item.id === status)?.label ?? status;
  return (
    <View style={[styles.statusBadge, {backgroundColor: `${STATUS_COLORS[status]}20`}]}>
      <Text style={{color: STATUS_COLORS[status], fontWeight: '700', fontSize: 12}}>{label}</Text>
    </View>
  );
}

function AttendanceSummaryCard({month, counts, workedMinutes}: {
  month: string;
  counts: Record<AttendanceStatus, number>;
  workedMinutes: number;
}) {
  const t = useTheme();
  return (
    <Card>
      <View style={styles.rowBetween}>
        <View style={{gap: 3}}>
          <Text style={[styles.sectionTitle, {color: t.text}]}>Attendance summary · {month}</Text>
          <Text style={[styles.mutedText, {color: t.muted}]}>Attendance is shown on calendar dates.</Text>
        </View>
      </View>
      <View style={styles.attendanceSummary}>
        {ATTENDANCE_STATUSES.map(item => (
          <View key={item.id} style={styles.summaryItem}>
            <View style={[styles.statusDot, {backgroundColor: STATUS_COLORS[item.id]}]} />
            <Text style={[styles.mutedText, {color: t.muted}]}>{item.label}</Text>
            <Text style={[styles.summaryCount, {color: t.text}]}>{counts[item.id]}</Text>
          </View>
        ))}
        <View style={styles.summaryItem}>
          <Ionicons name="time-outline" size={13} color={t.accent} />
          <Text style={[styles.mutedText, {color: t.muted}]}>Worked</Text>
          <Text style={[styles.summaryCount, {color: t.text}]}>{minutesLabel(workedMinutes)}</Text>
        </View>
      </View>
    </Card>
  );
}

function EmptyState({title, description, icon = 'calendar-outline'}: {
  title: string;
  description: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  const t = useTheme();
  return (
    <View style={[styles.emptyState, {borderColor: t.line}]}>
      <Ionicons name={icon} size={30} color={PURPLE} />
      <Text style={[styles.cardTitle, {color: t.text}]}>{title}</Text>
      <Text style={[styles.mutedText, {color: t.muted, textAlign: 'center'}]}>{description}</Text>
    </View>
  );
}

export default function CalendarPage() {
  const {section: routeSection, preset, seed, routineId, routineName} = useLocalSearchParams<{
    section?: string;
    preset?: string;
    seed?: string;
    routineId?: string;
    routineName?: string;
  }>();
  const initialSection: Section = routeSection === 'attendance'
    ? 'calendar'
    : routeSection === 'dashboard' || routeSection === 'automation' || routeSection === 'workout' || routeSection === 'salary'
    ? routeSection
    : 'calendar';
  return (
    <CalendarContent
      key={JSON.stringify([initialSection, preset, seed, routineId, routineName])}
      initialSection={initialSection}
      preset={preset}
      seed={seed}
      routineId={routineId}
      routineName={routineName}
    />
  );
}

function CalendarContent({initialSection, preset, seed, routineId, routineName}: {
  initialSection: Section;
  preset?: string;
  seed?: string;
  routineId?: string;
  routineName?: string;
}) {
  const t = useTheme();
  const router = useRouter();
  const {background, session} = useAuth();
  const {workspaceOwnerId, canAccess} = useWorkspace();
  const screenBg = background?.kind === 'image' ? 'transparent' : t.bg;
  const deviceData = useDevice(state => state.data);
  const deviceBusy = useDevice(state => state.busy || !state.cloudReady);
  const deviceLoading = useDevice(state => state.loading);
  const deviceError = useDevice(state => state.error);
  const deviceNow = useDevice(state => state.now);
  const deviceMutate = useDevice(state => state.mutate);
  const deviceLoad = useDevice(state => state.load);
  const userId = workspaceOwnerId;
  const authUserId = session?.user.id ?? null;
  const offline = useNetworkStatus();
  const calendarCacheKey = authUserId && userId ? `smartroom-calendar-v1:${authUserId}:${userId}` : null;
  const calendarAllowed = canAccess('calendar');
  const workoutsAllowed = canAccess('workouts');
  const iotAllowed = canAccess('iot');
  const salaryAllowed = canAccess('salary');
  const [section, setSection] = useState<Section>(initialSection);
  const [selectedDate, setSelectedDate] = useState(todayInManila());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [schedules, setSchedules] = useState<WorkoutCalendarSchedule[]>([]);
  const [sessions, setSessions] = useState<WorkoutSession[]>([]);
  const [reminders, setReminders] = useState<EventReminder[]>([]);
  const [calendarCacheLoadedKey, setCalendarCacheLoadedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [filter, setFilter] = useState<Record<typeof EVENT_FILTERS[number], boolean>>({
    Personal: true,
    Work: true,
    Workout: true,
    Reminder: true,
  });
  const [eventEditorVisible, setEventEditorVisible] = useState(false);
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [eventSaving, setEventSaving] = useState(false);
  const [attendanceEditorVisible, setAttendanceEditorVisible] = useState(false);
  const [attendanceDraft, setAttendanceDraft] = useState<AttendanceDraft | null>(null);
  const [attendanceSaving, setAttendanceSaving] = useState(false);
  const [reminderSchedule, setReminderSchedule] = useState<WorkoutCalendarSchedule | null>(null);
  const [scheduleReminderDraft, setScheduleReminderDraft] = useState<ScheduleReminderDraft>({
    enabled: false,
    offset: 0,
    browserNotifications: false,
  });
  const {height: windowHeight} = useWindowDimensions();
  const [scheduleReminderSaving, setScheduleReminderSaving] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const DRAWER_WIDTH = 176;
  const minDrawerTop = 72;
  const maxDrawerTop = Math.max(140, windowHeight - 280);
  const drawerProgress = useSharedValue(0);
  const dragStart = useSharedValue(0);
  const drawerTop = useSharedValue(Math.round(windowHeight * 0.34));
  const dragTopStart = useSharedValue(Math.round(windowHeight * 0.34));
  const handleDragging = useSharedValue(0);
  const fabProgress = useDerivedValue(() => withSpring(fabOpen ? 1 : 0, {damping: 18, stiffness: 260}));
  const fabIconStyle = useAnimatedStyle(() => ({
    transform: [{rotate: `${fabProgress.get() * 45}deg`}],
  }));
  const setDrawer = useCallback((open: boolean) => {
    setDrawerOpen(open);
    drawerProgress.set(withSpring(open ? 1 : 0, {damping: 20, stiffness: 240, overshootClamping: true}));
  }, [drawerProgress]);
  const drawerPan = useMemo(() => Gesture.Pan()
    .activeOffsetX([-8, 8])
    .onStart(() => {
      dragStart.set(drawerProgress.get());
    })
    .onUpdate(event => {
      drawerProgress.set(clamp(dragStart.get() - event.translationX / DRAWER_WIDTH, 0, 1));
    })
    .onEnd(event => {
      const shouldOpen = event.velocityX < -200 || (event.velocityX <= 200 && drawerProgress.get() > 0.4);
      drawerProgress.set(withSpring(shouldOpen ? 1 : 0, {damping: 20, stiffness: 240, overshootClamping: true}));
      runOnJS(setDrawerOpen)(shouldOpen);
    }), [dragStart, drawerProgress]);
  const handleMovePan = useMemo(() => Gesture.Pan()
    .activateAfterLongPress(3000)
    .onStart(() => {
      dragTopStart.set(drawerTop.get());
      handleDragging.set(withSpring(1, {damping: 16, stiffness: 280}));
    })
    .onUpdate(event => {
      drawerTop.set(clamp(dragTopStart.get() + event.translationY, minDrawerTop, maxDrawerTop));
    })
    .onFinalize(() => {
      handleDragging.set(withSpring(0, {damping: 16, stiffness: 280}));
    }), [dragTopStart, drawerTop, handleDragging, maxDrawerTop, minDrawerTop]);
  const drawerGesture = useMemo(() => Gesture.Race(handleMovePan, drawerPan), [drawerPan, handleMovePan]);
  const drawerStyle = useAnimatedStyle(() => ({
    top: drawerTop.get(),
    transform: [{translateX: (1 - drawerProgress.get()) * DRAWER_WIDTH}],
  }));
  const handleScaleStyle = useAnimatedStyle(() => ({
    transform: [{scale: 1 + handleDragging.get() * 0.14}],
  }));
  const handleIconStyle = useAnimatedStyle(() => ({
    transform: [{rotate: `${drawerProgress.get() * 180}deg`}],
  }));
  const [scheduleReminderVisible, setScheduleReminderVisible] = useState(false);
  const [nowTimestamp, setNowTimestamp] = useState(0);
  const today = todayInManila();

  useEffect(() => {
    const updateTime = () => setNowTimestamp(Date.now());
    updateTime();
    const timer = setInterval(updateTime, 30000);
    return () => clearInterval(timer);
  }, []);

  const loadData = useCallback(async (background = false) => {
    if (!userId) {
      setEvents([]);
      setAttendance([]);
      setSchedules([]);
      setSessions([]);
      setReminders([]);
      setLoading(false);
      return;
    }
    if (background) setRefreshing(true);
    else setLoading(true);
    setLoadError('');
    if (offline !== false) {
      try {
        const cached = calendarCacheKey ? await AsyncStorage.getItem(calendarCacheKey) : null;
        const parsed: unknown = cached ? JSON.parse(cached) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const snapshot = parsed as Record<string, unknown>;
          setEvents(Array.isArray(snapshot.events) ? snapshot.events as CalendarEvent[] : []);
          setAttendance(Array.isArray(snapshot.attendance) ? snapshot.attendance as AttendanceRecord[] : []);
          setSchedules(Array.isArray(snapshot.schedules) ? snapshot.schedules as WorkoutCalendarSchedule[] : []);
          setSessions(Array.isArray(snapshot.sessions) ? snapshot.sessions as WorkoutSession[] : []);
          setReminders(Array.isArray(snapshot.reminders) ? snapshot.reminders as EventReminder[] : []);
        } else {
          setEvents([]);
          setAttendance([]);
          setSchedules([]);
          setSessions([]);
          setReminders([]);
        }
        setCalendarCacheLoadedKey(calendarCacheKey);
        setLoadError('');
      } catch (error) {
        setEvents([]);
        setAttendance([]);
        setSchedules([]);
        setSessions([]);
        setReminders([]);
        setLoadError(offline === true ? '' : err(error));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
      return;
    }
    try {
      const [eventResult, attendanceResult, scheduleResult, sessionResult, reminderResult] = await Promise.all([
        calendarAllowed
          ? supabase.from('calendar_events').select('*').eq('owner_id', userId).order('start_at')
          : Promise.resolve(null),
        calendarAllowed
          ? supabase.from('attendance_records').select('*').eq('owner_id', userId).order('work_date', {ascending: false}).limit(1500)
          : Promise.resolve(null),
        workoutsAllowed
          ? supabase.from('workout_schedules').select('*').eq('owner_id', userId).order('next_reminder_at')
          : Promise.resolve(null),
        workoutsAllowed
          ? supabase.from('workout_sessions').select('id,plan_id,routine_name,status,started_at,completed_at,duration_seconds')
            .eq('owner_id', userId).order('started_at', {ascending: false}).limit(1000)
          : Promise.resolve(null),
        calendarAllowed
          ? supabase.from('event_reminders').select('id,event_id,offset_minutes,enabled').eq('owner_id', userId)
          : Promise.resolve(null),
      ]);
      for (const result of [eventResult, attendanceResult, scheduleResult, sessionResult, reminderResult]) {
        if (result?.error) throw result.error;
      }
      setEvents((eventResult?.data ?? []) as CalendarEvent[]);
      setAttendance((attendanceResult?.data ?? []) as AttendanceRecord[]);
      setSchedules((scheduleResult?.data ?? []) as WorkoutCalendarSchedule[]);
      setSessions((sessionResult?.data ?? []) as WorkoutSession[]);
      setReminders((reminderResult?.data ?? []) as EventReminder[]);
      setCalendarCacheLoadedKey(calendarCacheKey);
      setActionError('');
    } catch (error) {
      setLoadError(err(error));
      try {
        const cached = calendarCacheKey ? await AsyncStorage.getItem(calendarCacheKey) : null;
        const parsed: unknown = cached ? JSON.parse(cached) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const snapshot = parsed as Record<string, unknown>;
          setEvents(Array.isArray(snapshot.events) ? snapshot.events as CalendarEvent[] : []);
          setAttendance(Array.isArray(snapshot.attendance) ? snapshot.attendance as AttendanceRecord[] : []);
          setSchedules(Array.isArray(snapshot.schedules) ? snapshot.schedules as WorkoutCalendarSchedule[] : []);
          setSessions(Array.isArray(snapshot.sessions) ? snapshot.sessions as WorkoutSession[] : []);
          setReminders(Array.isArray(snapshot.reminders) ? snapshot.reminders as EventReminder[] : []);
          setCalendarCacheLoadedKey(calendarCacheKey);
        }
      } catch (cacheError) {
        Alert.alert('Could not restore saved calendar data', err(cacheError));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [calendarAllowed, calendarCacheKey, offline, workoutsAllowed, userId]);

  useEffect(() => {
    if (!calendarCacheKey || calendarCacheLoadedKey !== calendarCacheKey) return;
    AsyncStorage.setItem(calendarCacheKey, JSON.stringify({events, attendance, schedules, sessions, reminders}))
      .catch(error => Alert.alert('Could not save calendar for offline use', err(error)));
  }, [attendance, calendarCacheKey, calendarCacheLoadedKey, events, reminders, schedules, sessions]);

  useEffect(() => {
    const timer = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(timer);
  }, [loadData]);

  useEffect(() => subscribeOfflineCreateSync(ownerId => {
    if (ownerId === userId) void loadData();
  }), [loadData, userId]);

  const gridDays = useMemo(() => monthGridDays(selectedDate), [selectedDate]);
  const occurrenceResult = useMemo(() => {
    try {
      return {occurrences: occurrencesForDates(gridDays, events, schedules), error: ''};
    } catch (error) {
      return {occurrences: [] as CalendarOccurrence[], error: err(error)};
    }
  }, [gridDays, events, schedules]);
  const {first: firstOfMonth, last: lastOfMonth} = monthDateRange(selectedDate);
  const monthOccurrencesResult = useMemo(() => {
    try {
      return {occurrences: occurrencesForDates(dateList(firstOfMonth, lastOfMonth), events, schedules), error: ''};
    } catch (error) {
      return {occurrences: [] as CalendarOccurrence[], error: err(error)};
    }
  }, [events, firstOfMonth, lastOfMonth, schedules]);
  const upcomingOccurrencesResult = useMemo(() => {
    try {
      return {occurrences: occurrencesForDates(dateList(today, addDateDays(today, 13)), events, schedules), error: ''};
    } catch (error) {
      return {occurrences: [] as CalendarOccurrence[], error: err(error)};
    }
  }, [events, schedules, today]);
  const reminderResult = useMemo(() => {
    try {
      const now = new Date(nowTimestamp);
      const results: ReminderItem[] = [];
      for (const reminder of reminders) {
        if (!reminder.enabled) continue;
        const event = events.find(item => item.id === reminder.event_id);
        if (!event) continue;
        const occurrence = nextEventOccurrence(event, now);
        if (!occurrence) continue;
        const at = new Date(Date.parse(occurrence.startAt) - reminder.offset_minutes * 60000);
        if (at.getTime() >= now.getTime()) results.push({
          id: reminder.id,
          title: event.title,
          at,
          description: reminder.offset_minutes ? `${reminder.offset_minutes} minutes before` : 'At event time',
        });
      }
      for (const schedule of schedules) {
        if (!schedule.enabled || !schedule.reminder_enabled) continue;
        const at = new Date(nextWorkoutOccurrence(schedule, now).getTime() - schedule.reminder_offset_minutes * 60000);
        results.push({
          id: schedule.id,
          title: schedule.routine_name,
          at,
          description: 'Workout schedule',
        });
      }
      return {items: results.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, 5), error: ''};
    } catch (error) {
      return {items: [] as ReminderItem[], error: err(error)};
    }
  }, [events, nowTimestamp, reminders, schedules]);
  const relevantError = occurrenceResult.error || monthOccurrencesResult.error
    || upcomingOccurrencesResult.error || reminderResult.error;
  const upcomingReminders = reminderResult.items;
  const selectedOccurrences = occurrenceResult.occurrences.filter(item => item.id.endsWith(`:${selectedDate}`))
    .filter(item => filter[item.eventType]);
  const todayOccurrences = upcomingOccurrencesResult.occurrences.filter(item => item.id.endsWith(`:${today}`));
  const attendanceByDate = useMemo(() => new Map(attendance.map(item => [item.work_date, item])), [attendance]);
  const monthAttendance = attendance.filter(item => item.work_date >= firstOfMonth && item.work_date <= lastOfMonth);
  const workedMinutes = monthAttendance.reduce((sum, item) => sum + item.worked_minutes, 0);
  const attendanceCounts = ATTENDANCE_STATUSES.reduce((counts, item) => {
    counts[item.id] = monthAttendance.filter(record => record.status === item.id).length;
    return counts;
  }, {} as Record<AttendanceStatus, number>);
  const monthWorkoutOccurrences = monthOccurrencesResult.occurrences.filter(item => item.source === 'workout');
  const workoutOutcomes = monthWorkoutOccurrences.reduce((result, occurrence) => {
    const session = sessions.find(item =>
      dateKeyForInstant(item.started_at) === dateKeyForInstant(occurrence.startAt)
      && (item.plan_id && occurrence.schedule?.plan_id
        ? item.plan_id === occurrence.schedule.plan_id
        : item.routine_name === occurrence.title),
    );
    if (session?.status === 'completed') result.completed += 1;
    else if (Date.parse(occurrence.startAt) < nowTimestamp) result.missed += 1;
    return result;
  }, {completed: 0, missed: 0});
  const openNewEvent = (date = selectedDate) => {
    setSelectedDate(date);
    setEventDraft(newEventDraft(date));
    setEventEditorVisible(true);
  };
  const openEditEvent = (event: CalendarEvent) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Existing calendar events are read-only while offline. You can still add a new event.');
      return;
    }
    setEventDraft(eventToDraft(event, reminders.find(item => item.event_id === event.id)?.offset_minutes ?? null));
    setEventEditorVisible(true);
  };
  const openAttendance = (date: string) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Attendance changes are only available while online.');
      return;
    }
    setSelectedDate(date);
    setAttendanceDraft(attendanceToDraft(attendanceByDate.get(date)));
    setAttendanceEditorVisible(true);
  };
  const openScheduleReminder = (schedule: WorkoutCalendarSchedule) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Workout reminder changes are only available while online.');
      return;
    }
    setReminderSchedule(schedule);
    setScheduleReminderDraft({
      enabled: schedule.reminder_enabled,
      offset: schedule.reminder_offset_minutes,
      browserNotifications: schedule.browser_notifications,
    });
    setScheduleReminderVisible(true);
  };

  const saveEvent = async (draft: EventDraft) => {
    if (!userId) return;
    const title = draft.title.trim();
    if (!title) {
      Alert.alert('Add a title', 'Calendar events need a title.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(draft.endDate)) {
      Alert.alert('Check the dates', 'Enter dates using YYYY-MM-DD.');
      return;
    }
    let startAt: string | null;
    let endAt: string | null;
    if (draft.allDay) {
      startAt = parseManila(`${draft.startDate} 00:00`);
      endAt = parseManila(`${addDateDays(draft.endDate, 1)} 00:00`);
    } else {
      if (!validTime(draft.startTime) || !validTime(draft.endTime)) {
        Alert.alert('Check the times', 'Enter times using 24-hour HH:MM format.');
        return;
      }
      startAt = parseManila(`${draft.startDate} ${draft.startTime}`);
      endAt = parseManila(`${draft.endDate} ${draft.endTime}`);
    }
    if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) {
      Alert.alert('Check the event duration', 'The end date and time must be after the start.');
      return;
    }
    if (draft.recurrenceUntil && (
      !/^\d{4}-\d{2}-\d{2}$/.test(draft.recurrenceUntil)
      || !parseManila(`${draft.recurrenceUntil} 00:00`)
      || draft.recurrenceUntil < dateKeyForInstant(startAt)
    )) {
      Alert.alert('Check the repeat date', 'Repeat-until must be a valid date on or after the event start.');
      return;
    }
    setEventSaving(true);
    try {
      const values = {
        owner_id: userId,
        title,
        description: draft.description.trim(),
        event_type: draft.eventType,
        start_at: startAt,
        end_at: endAt,
        all_day: draft.allDay,
        recurrence: draft.recurrence,
        recurrence_until: draft.recurrence === 'none' || !draft.recurrenceUntil ? null : draft.recurrenceUntil,
        color: draft.color,
        timezone: MANILA_ZONE,
      };
      if (offline !== false) {
        if (draft.id) throw new Error('Existing calendar events can only be changed while online.');
        if (!authUserId) throw new Error('A signed-in workspace is required to save this event offline.');
        const id = createOfflineId();
        const now = new Date().toISOString();
        const eventPayload = {
          id,
          ...values,
          created_at: now,
          updated_at: now,
        };
        const offlineChanges: Parameters<typeof enqueueOfflineCreates>[2] = [
          {kind: 'calendar_event', payload: eventPayload},
        ];
        const event: CalendarEvent = eventPayload;
        let reminder: EventReminder | null = null;
        if (draft.reminderOffset !== null) {
          reminder = {
            id: createOfflineId(),
            owner_id: userId,
            event_id: id,
            offset_minutes: draft.reminderOffset,
            enabled: true,
          };
          offlineChanges.push({kind: 'event_reminder', payload: reminder});
        }
        await enqueueOfflineCreates(authUserId, userId, offlineChanges);
        setEvents(current => [...current, event].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at)));
        if (reminder) {
          setReminders(current => [...current, reminder]);
        }
        setEventEditorVisible(false);
        setEventDraft(null);
        setActionError('');
        return;
      }
      let savedEventId = draft.id;
      if (draft.id) {
        const {error} = await supabase.from('calendar_events').update(values)
          .eq('id', draft.id).eq('owner_id', userId);
        if (error) throw error;
      } else {
        const {data, error} = await supabase.from('calendar_events').insert(values).select('id').single();
        if (error) throw error;
        savedEventId = data.id;
      }
      if (!savedEventId) throw new Error('The saved calendar event did not return an ID.');
      if (draft.reminderOffset === null) {
        const {error} = await supabase.from('event_reminders').delete()
          .eq('event_id', savedEventId).eq('owner_id', userId);
        if (error) throw error;
      } else {
        const {error} = await supabase.from('event_reminders').upsert({
          owner_id: userId,
          event_id: savedEventId,
          offset_minutes: draft.reminderOffset,
          enabled: true,
        }, {onConflict: 'event_id'});
        if (error) throw error;
      }
      setEventEditorVisible(false);
      setEventDraft(null);
      await loadData(true);
    } catch (error) {
      setActionError(`Could not save event: ${err(error)}`);
    } finally {
      setEventSaving(false);
    }
  };

  const deleteEvent = (event: CalendarEvent) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Deleting calendar events is only available while online.');
      return;
    }
    Alert.alert('Delete event?', event.recurrence === 'none'
      ? `Delete "${event.title}"?`
      : `Delete the entire repeating series for "${event.title}"?`, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Delete', style: 'destructive', onPress: () => {
        void (async () => {
          const {error} = await supabase.from('calendar_events').delete()
            .eq('id', event.id).eq('owner_id', userId);
          if (error) setActionError(`Could not delete event: ${err(error)}`);
          else {
            setEventEditorVisible(false);
            setEventDraft(null);
            await loadData(true);
          }
        })();
      }},
    ]);
  };

  const saveAttendance = async (draft: AttendanceDraft) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Attendance changes are only available while online.');
      return;
    }
    if (!userId) return;
    const breakMinutes = Number(draft.breakMinutes || 0);
    if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 720) {
      Alert.alert('Check the break duration', 'Break duration must be from 0 to 720 minutes.');
      return;
    }
    if (draft.timeIn && !validTime(draft.timeIn) || draft.timeOut && !validTime(draft.timeOut)) {
      Alert.alert('Check the times', 'Enter times using 24-hour HH:MM format.');
      return;
    }
    if (draft.timeOut && !draft.timeIn) {
      Alert.alert('Time in required', 'Enter a time in before adding a time out.');
      return;
    }
    let timeIn: string | null = null;
    let timeOut: string | null = null;
    try {
      if (draft.timeIn) {
        timeIn = parseManila(`${selectedDate} ${draft.timeIn}`);
        if (!timeIn) throw new Error('Time in is not a valid Manila time.');
      }
      if (draft.timeOut) {
        timeOut = parseManila(`${selectedDate} ${draft.timeOut}`);
        if (!timeOut) throw new Error('Time out is not a valid Manila time.');
      }
      if (timeIn && timeOut) attendanceWorkedMinutes(selectedDate, draft.timeIn, draft.timeOut, breakMinutes);
    } catch (error) {
      Alert.alert('Check the attendance times', err(error));
      return;
    }
    const persist = async () => {
      setAttendanceSaving(true);
      try {
        const {error} = await supabase.from('attendance_records').upsert({
          owner_id: userId,
          work_date: selectedDate,
          status: draft.status,
          time_in: timeIn,
          time_out: timeOut,
          break_minutes: breakMinutes,
          notes: draft.notes.trim(),
        }, {onConflict: 'owner_id,work_date'});
        if (error) throw error;
        setAttendanceEditorVisible(false);
        setAttendanceDraft(null);
        await loadData(true);
      } catch (error) {
        setActionError(`Could not save attendance: ${err(error)}`);
      } finally {
        setAttendanceSaving(false);
      }
    };
    if (selectedDate < today) confirmPastAttendance(() => void persist());
    else await persist();
  };

  const deleteAttendance = () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Attendance changes are only available while online.');
      return;
    }
    if (!userId || !attendanceByDate.has(selectedDate)) return;
    const persist = async () => {
      setAttendanceSaving(true);
      try {
        const {error} = await supabase.from('attendance_records').delete()
          .eq('owner_id', userId).eq('work_date', selectedDate);
        if (error) throw error;
        setAttendanceEditorVisible(false);
        await loadData(true);
      } catch (error) {
        setActionError(`Could not delete attendance: ${err(error)}`);
      } finally {
        setAttendanceSaving(false);
      }
    };
    if (selectedDate < today) {
      Alert.alert('Delete past attendance?', 'This removes an attendance record for an earlier date.', [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Delete', style: 'destructive', onPress: () => void persist()},
      ]);
    } else {
      Alert.alert('Delete attendance?', `Remove attendance for ${selectedDate}?`, [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Delete', style: 'destructive', onPress: () => void persist()},
      ]);
    }
  };

  const requestNotificationPermission = async () => false;

  const saveScheduleReminder = async (draft: ScheduleReminderDraft) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Workout reminder changes are only available while online.');
      return;
    }
    if (!userId || !reminderSchedule) return;
    setScheduleReminderSaving(true);
    try {
      const {error} = await supabase.from('workout_schedules').update({
        reminder_enabled: draft.enabled,
        reminder_offset_minutes: draft.offset,
        browser_notifications: false,
      }).eq('id', reminderSchedule.id).eq('owner_id', userId);
      if (error) throw error;
      setScheduleReminderVisible(false);
      setReminderSchedule(null);
      await loadData(true);
    } catch (error) {
      setActionError(`Could not update workout reminder: ${err(error)}`);
    } finally {
      setScheduleReminderSaving(false);
    }
  };

  const selectedAttendance = attendanceByDate.get(selectedDate);
  const embeddedSection = section === 'workout' || section === 'salary';
  const calendarSection = !embeddedSection;
  const noModuleAccess = !calendarAllowed && !workoutsAllowed && !iotAllowed && !salaryAllowed;
  if (noModuleAccess) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: screenBg, justifyContent: 'center', padding: 24}]}>
        <Text style={{color: t.text, fontSize: 18, fontWeight: '700'}}>Workspace modules are disabled</Text>
        <Text style={{color: t.muted, marginTop: 8}}>Ask the workspace owner to enable access to the modules you need.</Text>
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: screenBg}]}>

      {calendarSection && loadError && offline !== true ? (
        <View style={[styles.errorBox, {borderColor: t.bad}]}>
          <Text style={{color: t.bad, fontWeight: '700'}}>Calendar data could not be loaded.</Text>
          <Text style={{color: t.muted, marginTop: 4}}>{loadError}</Text>
          <ActionButton label="Try again" icon="refresh" secondary onPress={() => void loadData()} />
        </View>
      ) : null}
      {calendarSection && actionError && offline !== true ? (
        <Pressable onPress={() => setActionError('')} style={[styles.errorBox, {borderColor: t.bad}]}>
          <Text style={{color: t.bad, fontWeight: '700'}}>{actionError}</Text>
          <Text style={{color: t.muted, marginTop: 4}}>Tap to dismiss</Text>
        </Pressable>
      ) : null}
      {calendarSection && relevantError && offline !== true ? (
        <View style={[styles.errorBox, {borderColor: t.bad}]}>
          <Text style={{color: t.bad, fontWeight: '700'}}>Schedule display error</Text>
          <Text style={{color: t.muted, marginTop: 4}}>{relevantError}</Text>
        </View>
      ) : null}

      {section === 'workout' ? (
        <WorkoutPage embedded initialRoutineId={routineId} initialRoutineName={routineName} />
      ) : null}
      {section === 'salary' ? <SalaryPage embedded /> : null}
      {calendarSection && loading && !events.length && !attendance.length ? (
        <View style={styles.loading}><ActivityIndicator color={PURPLE} /><Text style={{color: t.muted}}>Loading your calendar…</Text></View>
      ) : calendarSection ? (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl
            refreshing={refreshing || section === 'automation' && deviceLoading}
            onRefresh={() => {
              void loadData(true);
              if (section === 'automation') void deviceLoad();
            }}
            tintColor={PURPLE}
          />}
        >
          {section === 'dashboard' ? (
            <>
              <View style={styles.dashboardHeading}>
                <View style={{flex: 1}}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Today</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>{weekdayLabel(today)} · {formatManilaDate(`${today}T00:00:00+08:00`)}</Text>
                </View>
              </View>
              {todayOccurrences.length ? todayOccurrences.map(item => (
                <EventRow key={item.id} occurrence={item}
                  onEdit={() => item.event && openEditEvent(item.event)}
                  onReminder={() => item.schedule && openScheduleReminder(item.schedule)} />
              )) : <EmptyState title="Nothing scheduled today" description="Your calendar events and workout schedules will appear here." />}

              <View style={styles.statGrid}>
                <Card style={styles.statCard}>
                  <Text style={[styles.statNumber, {color: PURPLE}]}>{attendanceCounts.present + attendanceCounts.late}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Days present / late</Text>
                </Card>
                <Card style={styles.statCard}>
                  <Text style={[styles.statNumber, {color: PURPLE}]}>{minutesLabel(workedMinutes)}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Worked this month</Text>
                </Card>
                <Card style={styles.statCard}>
                  <Text style={[styles.statNumber, {color: '#22C55E'}]}>{workoutOutcomes.completed}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Workouts completed</Text>
                </Card>
                <Card style={styles.statCard}>
                  <Text style={[styles.statNumber, {color: '#F59E0B'}]}>{workoutOutcomes.missed}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Workout schedules missed</Text>
                </Card>
              </View>

              <Card>
                <View style={styles.rowBetween}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Monthly attendance</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>{monthLabel(selectedDate)}</Text>
                </View>
                <View style={styles.attendanceSummary}>
                  {ATTENDANCE_STATUSES.map(item => (
                    <View key={item.id} style={styles.summaryItem}>
                      <View style={[styles.statusDot, {backgroundColor: STATUS_COLORS[item.id]}]} />
                      <Text style={[styles.mutedText, {color: t.muted}]}>{item.label}</Text>
                      <Text style={[styles.summaryCount, {color: t.text}]}>{attendanceCounts[item.id]}</Text>
                    </View>
                  ))}
                </View>
              </Card>

              <Card>
                <View style={styles.rowBetween}>
                  <View style={{flex: 1, gap: 3}}>
                    <Text style={[styles.sectionTitle, {color: t.text}]}>Reminders & workout logs</Text>
                    <Text style={[styles.mutedText, {color: t.muted}]}>
                      {upcomingReminders.length} upcoming reminder{upcomingReminders.length === 1 ? '' : 's'} · {sessions.filter(item => item.status === 'completed').length} completed workouts
                    </Text>
                  </View>
                  <ActionButton label="Notifications" icon="notifications-outline" secondary compact
                    onPress={() => router.push({pathname: '/activity', params: {section: 'notifications'}})} />
                </View>
              </Card>
            </>
          ) : null}

          {section === 'calendar' && !calendarAllowed ? (
            <Card>
              <Text style={[styles.cardTitle, {color: t.text}]}>Calendar access is disabled</Text>
              <Text style={[styles.mutedText, {color: t.muted}]}>Ask the workspace owner to enable this module for your account.</Text>
            </Card>
          ) : null}
          {section === 'calendar' && calendarAllowed ? (
            <>
              <View style={styles.filterRow}>
                {EVENT_FILTERS.map(type => (
                  <FilterChip key={type} label={type} active={filter[type]}
                    onPress={() => setFilter(current => ({...current, [type]: !current[type]}))} />
                ))}
              </View>
              <View style={styles.calendarToolbar}>
                <View style={styles.dateNavigator}>
                  <Pressable accessibilityLabel="Previous month" onPress={() => setSelectedDate(current => shiftCalendarDate(current, 'month', -1))} style={styles.navButton}>
                    <Ionicons name="chevron-back" size={20} color={t.text} />
                  </Pressable>
                  <Text style={[styles.sectionTitle, {color: t.text, textAlign: 'center', flex: 1}]}>
                    {monthLabel(selectedDate)}
                  </Text>
                  <Pressable accessibilityLabel="Next month" onPress={() => setSelectedDate(current => shiftCalendarDate(current, 'month', 1))} style={styles.navButton}>
                    <Ionicons name="chevron-forward" size={20} color={t.text} />
                  </Pressable>
                </View>
                <ActionButton label="Today" secondary compact onPress={() => setSelectedDate(today)} />
              </View>
              <Card style={styles.monthCard}>
                <View style={styles.monthGrid}>
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                    <Text key={day} style={[styles.weekdayHeader, {color: t.muted}]}>{day}</Text>
                  ))}
                  {gridDays.map(date => {
                    const isOutside = date.slice(0, 7) !== selectedDate.slice(0, 7);
                    const selected = date === selectedDate;
                    const isToday = date === today;
                    const dateOccurrences = occurrenceResult.occurrences.filter(item => item.id.endsWith(`:${date}`)
                      && filter[item.eventType]);
                    const record = attendanceByDate.get(date);
                    return (
                      <Pressable key={date} accessibilityRole="button" accessibilityLabel={`${date}${record ? `, ${record.status}` : ''}`}
                        onPress={() => setSelectedDate(date)}
                        style={[
                          styles.monthDay,
                          {
                            borderColor: selected ? t.accent : isToday ? t.line : 'transparent',
                            backgroundColor: selected ? withAlpha(t.accent, 0.18) : 'transparent',
                          },
                        ]}>
                        <Text style={{color: isOutside ? t.muted : selected ? t.accent : t.text, fontWeight: selected || isToday ? '800' : '500', fontSize: 13}}>{dayNumber(date)}</Text>
                        <View style={styles.dotsRow}>
                          {dateOccurrences.slice(0, 3).map(item => <View key={item.id} style={[styles.eventDot, {backgroundColor: item.color}]} />)}
                          {dateOccurrences.length > 3 ? <Text style={{color: t.muted, fontSize: 9}}>+{dateOccurrences.length - 3}</Text> : null}
                        </View>
                        {record ? <View style={[styles.attendanceDot, {backgroundColor: STATUS_COLORS[record.status]}]} /> : null}
                      </Pressable>
                    );
                  })}
                </View>
              </Card>
              <AttendanceSummaryCard
                month={monthLabel(selectedDate)}
                counts={attendanceCounts}
                workedMinutes={workedMinutes}
              />
              <Card>
                <View style={styles.rowBetween}>
                  <View style={{gap: 5}}>
                    <Text style={[styles.sectionTitle, {color: t.text}]}>Selected date · {selectedDate}</Text>
                    {selectedAttendance ? <AttendanceBadge status={selectedAttendance.status} /> : (
                      <Text style={[styles.mutedText, {color: t.muted}]}>No attendance recorded</Text>
                    )}
                  </View>
                  {selectedAttendance ? (
                    <ActionButton label="Edit" icon="create-outline" compact
                      onPress={() => openAttendance(selectedDate)} />
                  ) : null}
                </View>
                {selectedAttendance ? (
                  <>
                    <Text style={[styles.mutedText, {color: t.muted}]}>
                      {selectedAttendance.time_in ? `In ${formatManilaClock(selectedAttendance.time_in)}` : 'No time in'}
                      {' · '}
                      {selectedAttendance.time_out ? `Out ${formatManilaClock(selectedAttendance.time_out)}` : 'No time out'}
                    </Text>
                    <Text style={[styles.mutedText, {color: t.muted}]}>
                      Worked {minutesLabel(selectedAttendance.worked_minutes)} · Break {selectedAttendance.break_minutes} min
                    </Text>
                    {selectedAttendance.notes ? <Text style={[styles.mutedText, {color: t.muted}]}>{selectedAttendance.notes}</Text> : null}
                  </>
                ) : null}
              </Card>
              <View style={styles.rowBetween}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>{`Selected · ${selectedDate}`}</Text>
              </View>
              {selectedOccurrences.length ? selectedOccurrences.map(item => (
                <EventRow key={item.id} occurrence={item}
                  onEdit={() => item.event && openEditEvent(item.event)}
                  onReminder={() => item.schedule && openScheduleReminder(item.schedule)} />
              )) : <EmptyState title="No events on this date" description="Add an event or workout schedule to see it here." />}
              <Text style={[styles.hint, {color: t.muted}]}>Workout schedules are displayed from Home Workout records and are not copied into calendar events.</Text>
              {monthOccurrencesResult.occurrences.some(item => item.event?.recurrence !== 'none') ? (
                <Text style={[styles.hint, {color: t.muted}]}>Editing or deleting a repeating event applies to its entire series.</Text>
              ) : null}
            </>
          ) : null}

          {section === 'automation' && iotAllowed ? (
            deviceData ? (
              <>
                {deviceError ? (
                  <View style={[styles.errorBox, {borderColor: t.bad, marginHorizontal: 0}]}>
                    <Text style={{color: t.bad, fontWeight: '700'}}>Room automation status</Text>
                    <Text style={{color: t.muted, marginTop: 4}}>{deviceError}</Text>
                  </View>
                ) : null}
                <Schedules
                  key={JSON.stringify([preset, seed])}
                  data={deviceData}
                  busy={deviceBusy}
                  mutate={deviceMutate}
                  now={deviceNow}
                  preset={preset}
                />
              </>
            ) : (
              <Card>
                <View style={styles.rowBetween}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Room automations</Text>
                  {deviceLoading ? <ActivityIndicator color={PURPLE} /> : null}
                </View>
                <Text style={[styles.mutedText, {color: deviceError ? t.bad : t.muted}]}>
                  {deviceError || (deviceLoading ? 'Connecting to your room controller…' : 'Room controller data is unavailable.')}
                </Text>
                {!deviceLoading ? <ActionButton label="Reconnect" icon="refresh" secondary onPress={() => void deviceLoad()} /> : null}
              </Card>
            )
          ) : null}
        </ScrollView>
      ) : null}

      {!embeddedSection && calendarAllowed ? (
        <>
          {fabOpen ? (
            <Pressable
              accessibilityLabel="Close quick add menu"
              onPress={() => setFabOpen(false)}
              style={styles.fabBackdrop}
            />
          ) : null}
          <View pointerEvents="box-none" style={styles.fabContainer}>
            {fabOpen ? (
              <Animated.View entering={FadeInDown.duration(160)} exiting={FadeOutDown.duration(120)} style={styles.fabMenu}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setFabOpen(false);
                    openNewEvent(section === 'dashboard' ? today : selectedDate);
                  }}
                  style={[styles.fabChoice, {backgroundColor: t.soft, borderColor: t.line}]}
                >
                  <Ionicons name="calendar-outline" size={18} color={t.accent} />
                  <Text style={[styles.fabChoiceText, {color: t.text}]}>Add event</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setFabOpen(false);
                    openAttendance(section === 'dashboard' ? today : selectedDate);
                  }}
                  style={[styles.fabChoice, {backgroundColor: t.soft, borderColor: t.line}]}
                >
                  <Ionicons name="time-outline" size={18} color={t.accent} />
                  <Text style={[styles.fabChoiceText, {color: t.text}]}>
                    {selectedAttendance && section !== 'dashboard' ? 'Edit attendance' : 'Mark attendance'}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setFabOpen(false);
                    router.push({pathname: '/activity', params: {section: 'notifications'}});
                  }}
                  style={[styles.fabChoice, {backgroundColor: t.soft, borderColor: t.line}]}
                >
                  <Ionicons name="notifications-outline" size={18} color={t.accent} />
                  <Text style={[styles.fabChoiceText, {color: t.text}]}>Add reminder</Text>
                </Pressable>
              </Animated.View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={fabOpen ? 'Close add menu' : 'Open add menu'}
              onPress={() => setFabOpen(open => !open)}
              style={[styles.fabButton, {backgroundColor: t.accent}]}
            >
              <Animated.View style={fabIconStyle}>
                <Ionicons name="add" size={28} color={contrastOn(t.accent)} />
              </Animated.View>
            </Pressable>
          </View>
        </>
      ) : null}

      {drawerOpen ? (
        <Pressable
          accessibilityLabel="Close module menu"
          onPress={() => setDrawer(false)}
          style={styles.fabBackdrop}
        />
      ) : null}

      <GestureDetector gesture={drawerGesture}>
        <Animated.View pointerEvents="box-none" style={[styles.drawerWrap, drawerStyle]}>
          <Animated.View style={handleScaleStyle}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={drawerOpen ? 'Collapse modules' : 'Expand modules'}
              onPress={() => setDrawer(!drawerOpen)}
              style={[styles.drawerHandle, {backgroundColor: t.soft, borderColor: t.line}]}
            >
              <Animated.View style={handleIconStyle}>
                <Ionicons name="chevron-back" size={20} color={t.text} />
              </Animated.View>
            </Pressable>
          </Animated.View>
          <View style={[styles.drawerPanel, {width: DRAWER_WIDTH, backgroundColor: t.soft, borderColor: t.line}]}>
            {([
              ['calendar', 'Calendar', 'calendar-outline'],
              ['workout', 'Workout', 'barbell-outline'],
              ['automation', 'Automation', 'flash-outline'],
              ['salary', 'Salary', 'wallet-outline'],
              ['dashboard', 'Overview', 'grid-outline'],
            ] as [Section, string, React.ComponentProps<typeof Ionicons>['name']][])
              .filter(([id]) => id === 'dashboard'
                || id === 'calendar' && calendarAllowed
                || id === 'workout' && workoutsAllowed
                || id === 'automation' && iotAllowed
                || id === 'salary' && salaryAllowed)
              .map(([id, label, icon]) => {
              const active = section === id;
              return (
                <Pressable
                  key={id}
                  accessibilityRole="button"
                  onPress={() => {
                    setFabOpen(false);
                    setSection(id);
                    setDrawer(false);
                  }}
                  style={[
                    styles.drawerItem,
                    {
                      backgroundColor: active ? withAlpha(t.accent, 0.16) : 'transparent',
                      borderColor: active ? t.accent : 'transparent',
                    },
                  ]}
                >
                  <Ionicons name={icon} size={18} color={active ? t.accent : t.muted} />
                  <Text style={{color: active ? t.accent : t.text, fontWeight: active ? '700' : '600', fontSize: 13}}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Animated.View>
      </GestureDetector>

      {eventEditorVisible && eventDraft ? (
        <CalendarEventEditor visible initial={eventDraft} saving={eventSaving}
          onClose={() => setEventEditorVisible(false)} onSave={draft => void saveEvent(draft)}
          onDelete={() => {
            const event = events.find(item => item.id === eventDraft.id);
            if (event) deleteEvent(event);
          }} />
      ) : null}
      {attendanceEditorVisible && attendanceDraft ? (
        <AttendanceEditor visible date={selectedDate} initial={attendanceDraft} saving={attendanceSaving}
          onClose={() => setAttendanceEditorVisible(false)} onSave={draft => void saveAttendance(draft)}
          onDelete={selectedAttendance ? deleteAttendance : undefined} />
      ) : null}
      {scheduleReminderVisible && reminderSchedule ? (
        <WorkoutReminderEditor visible schedule={reminderSchedule} initial={scheduleReminderDraft}
          saving={scheduleReminderSaving} onClose={() => setScheduleReminderVisible(false)}
          onSave={draft => void saveScheduleReminder(draft)} onPermission={requestNotificationPermission} />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1},
  header: {paddingHorizontal: 18, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 12},
  pageTitle: {fontSize: 23, fontWeight: '800'},
  mutedText: {fontSize: 13, lineHeight: 18},
  addButton: {width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: PURPLE},
  sectionGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 10, paddingBottom: 8, paddingHorizontal: 16, width: '100%', maxWidth: 850, alignSelf: 'center'},
  sectionTab: {flexBasis: '31%', flexGrow: 1, paddingHorizontal: 10, minHeight: 38, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  content: {paddingHorizontal: 16, paddingTop: 6, paddingBottom: 110, gap: 13, width: '100%', maxWidth: 850, alignSelf: 'center'},
  loading: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12},
  errorBox: {marginHorizontal: 16, marginTop: 7, padding: 12, borderWidth: 1, borderRadius: 12},
  card: {borderWidth: 1, borderRadius: 17, padding: 14, gap: 11},
  cardTitle: {fontSize: 16, fontWeight: '800'},
  sectionTitle: {fontSize: 17, fontWeight: '800'},
  rowBetween: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10},
  dashboardHeading: {flexDirection: 'row', alignItems: 'center', gap: 10},
  actionButton: {minHeight: 42, paddingHorizontal: 13, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1},
  compactButton: {minHeight: 35, paddingHorizontal: 10},
  statGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  statCard: {flexGrow: 1, flexBasis: '46%', minWidth: 125, padding: 12, gap: 3},
  statNumber: {fontSize: 20, fontWeight: '800'},
  attendanceSummary: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  summaryItem: {flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: '46%'},
  statusDot: {width: 9, height: 9, borderRadius: 5},
  summaryCount: {marginLeft: 'auto', fontSize: 13, fontWeight: '800'},
  reminderRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth},
  historyRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth},
  eventRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, paddingHorizontal: 12, borderWidth: 1, borderRadius: 13, backgroundColor: 'transparent'},
  eventStripe: {width: 4, alignSelf: 'stretch', borderRadius: 3},
  eventHeading: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 7},
  eventTitle: {fontSize: 14, fontWeight: '700', flex: 1},
  eventTime: {fontSize: 12, fontWeight: '700'},
  eventMeta: {fontSize: 11, fontWeight: '700'},
  eventDescription: {fontSize: 12, lineHeight: 17},
  iconButton: {padding: 6},
  filterChip: {paddingHorizontal: 11, paddingVertical: 8, borderWidth: 1, borderRadius: 18},
  calendarToolbar: {flexDirection: 'row', alignItems: 'center', gap: 9},
  dateNavigator: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5},
  navButton: {width: 33, height: 36, alignItems: 'center', justifyContent: 'center'},
  filterRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 7},
  monthCard: {padding: 10},
  monthGrid: {flexDirection: 'row', flexWrap: 'wrap'},
  weekdayHeader: {width: '14.28%', textAlign: 'center', paddingVertical: 6, fontSize: 11, fontWeight: '700'},
  monthDay: {width: '14.28%', minHeight: 58, padding: 4, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'flex-start', gap: 3},
  dotsRow: {height: 8, flexDirection: 'row', alignItems: 'center', gap: 3},
  eventDot: {width: 6, height: 6, borderRadius: 3},
  attendanceDot: {width: 6, height: 6, borderRadius: 3, marginTop: 1},
  emptyState: {alignItems: 'center', justifyContent: 'center', gap: 9, padding: 24, borderWidth: 1, borderRadius: 16, borderStyle: 'dashed'},
  statusBadge: {alignSelf: 'flex-start', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6},
  hint: {fontSize: 11, lineHeight: 17},
  fabBackdrop: {...StyleSheet.absoluteFill, backgroundColor: '#00000044'},
  drawerWrap: {
    position: 'absolute',
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 20,
  },
  drawerHandle: {
    width: 30,
    height: 54,
    borderTopLeftRadius: 27,
    borderBottomLeftRadius: 27,
    borderWidth: 1,
    borderRightWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: {width: -2, height: 2},
    elevation: 5,
  },
  drawerPanel: {
    borderTopLeftRadius: 22,
    borderBottomLeftRadius: 22,
    borderWidth: 1,
    borderRightWidth: 0,
    padding: 10,
    gap: 6,
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 12,
    shadowOffset: {width: -4, height: 4},
    elevation: 6,
  },
  drawerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  fabContainer: {position: 'absolute', right: 18, bottom: CALENDAR_ADD_FAB_BOTTOM, alignItems: 'flex-end', gap: 10},
  fabMenu: {alignItems: 'flex-end', gap: 8},
  fabChoice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
    shadowColor: '#000000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: {width: 0, height: 4},
    elevation: 5,
  },
  fabChoiceText: {fontSize: 13, fontWeight: '700'},
  fabButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.28,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
});
