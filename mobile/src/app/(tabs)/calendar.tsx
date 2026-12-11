import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useLocalSearchParams} from 'expo-router';
import {useAuth} from '../../contexts/AppContext';
import {useDevice} from '../../contexts/DeviceContext';
import {useTheme, err} from '../../components/ui';
import {supabase} from '../../lib/supabase';
import {Schedules} from '../../components/Schedules';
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
type Section = 'dashboard' | 'calendar' | 'attendance' | 'automation';
type CalendarView = 'month' | 'week' | 'day';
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
  return <View style={[styles.card, {backgroundColor: t.card, borderColor: t.line}, style]}>{children}</View>;
}

function ActionButton({label, icon, onPress, secondary = false, compact = false}: {
  label: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  secondary?: boolean;
  compact?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={[styles.actionButton, compact && styles.compactButton, {backgroundColor: secondary ? t.soft : PURPLE, borderColor: t.line}]}>
      {icon ? <Ionicons name={icon} size={16} color={secondary ? t.text : '#FFFFFF'} /> : null}
      <Text style={{color: secondary ? t.text : '#FFFFFF', fontWeight: '700', fontSize: compact ? 12 : 14}}>{label}</Text>
    </Pressable>
  );
}

function FilterChip({label, active, onPress}: {label: string; active: boolean; onPress: () => void}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={[styles.filterChip, {
      backgroundColor: active ? `${PURPLE}24` : t.card,
      borderColor: active ? PURPLE : t.line,
    }]}>
      <Text style={{color: active ? PURPLE : t.muted, fontWeight: '700', fontSize: 12}}>{label}</Text>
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
  const {section: routeSection, preset, seed} = useLocalSearchParams<{
    section?: string;
    preset?: string;
    seed?: string;
  }>();
  const initialSection: Section = routeSection === 'automation' ? 'automation' : 'dashboard';
  return (
    <CalendarContent
      key={JSON.stringify([initialSection, preset, seed])}
      initialSection={initialSection}
      preset={preset}
      seed={seed}
    />
  );
}

function CalendarContent({initialSection, preset, seed}: {
  initialSection: Section;
  preset?: string;
  seed?: string;
}) {
  const t = useTheme();
  const {session} = useAuth();
  const deviceData = useDevice(state => state.data);
  const deviceBusy = useDevice(state => state.busy || !state.cloudReady);
  const deviceLoading = useDevice(state => state.loading);
  const deviceError = useDevice(state => state.error);
  const deviceNow = useDevice(state => state.now);
  const deviceMutate = useDevice(state => state.mutate);
  const deviceLoad = useDevice(state => state.load);
  const userId = session?.user.id;
  const [section, setSection] = useState<Section>(initialSection);
  const [calendarView, setCalendarView] = useState<CalendarView>('month');
  const [selectedDate, setSelectedDate] = useState(todayInManila());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [schedules, setSchedules] = useState<WorkoutCalendarSchedule[]>([]);
  const [sessions, setSessions] = useState<WorkoutSession[]>([]);
  const [reminders, setReminders] = useState<EventReminder[]>([]);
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
  const [scheduleReminderSaving, setScheduleReminderSaving] = useState(false);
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
      setLoading(false);
      return;
    }
    if (background) setRefreshing(true);
    else setLoading(true);
    setLoadError('');
    try {
      const [eventResult, attendanceResult, scheduleResult, sessionResult, reminderResult] = await Promise.all([
        supabase.from('calendar_events').select('*').eq('owner_id', userId).order('start_at'),
        supabase.from('attendance_records').select('*').eq('owner_id', userId).order('work_date', {ascending: false}).limit(1500),
        supabase.from('workout_schedules').select('*').eq('owner_id', userId).order('next_reminder_at'),
        supabase.from('workout_sessions').select('id,plan_id,routine_name,status,started_at,completed_at,duration_seconds')
          .eq('owner_id', userId).order('started_at', {ascending: false}).limit(1000),
        supabase.from('event_reminders').select('id,event_id,offset_minutes,enabled').eq('owner_id', userId),
      ]);
      if (eventResult.error) throw eventResult.error;
      if (attendanceResult.error) throw attendanceResult.error;
      if (scheduleResult.error) throw scheduleResult.error;
      if (sessionResult.error) throw sessionResult.error;
      if (reminderResult.error) throw reminderResult.error;
      setEvents((eventResult.data ?? []) as CalendarEvent[]);
      setAttendance((attendanceResult.data ?? []) as AttendanceRecord[]);
      setSchedules((scheduleResult.data ?? []) as WorkoutCalendarSchedule[]);
      setSessions((sessionResult.data ?? []) as WorkoutSession[]);
      setReminders((reminderResult.data ?? []) as EventReminder[]);
      setActionError('');
    } catch (error) {
      setLoadError(err(error));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);

  useEffect(() => {
    const timer = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(timer);
  }, [loadData]);

  const gridDays = useMemo(() => monthGridDays(selectedDate), [selectedDate]);
  const weekDays = useMemo(() => {
    const weekday = new Date(`${selectedDate}T12:00:00Z`).getUTCDay();
    const first = addDateDays(selectedDate, -weekday);
    return Array.from({length: 7}, (_, index) => addDateDays(first, index));
  }, [selectedDate]);
  const viewDays = useMemo(
    () => calendarView === 'month' ? gridDays : calendarView === 'week' ? weekDays : [selectedDate],
    [calendarView, gridDays, selectedDate, weekDays],
  );
  const occurrenceResult = useMemo(() => {
    try {
      return {occurrences: occurrencesForDates(viewDays, events, schedules), error: ''};
    } catch (error) {
      return {occurrences: [] as CalendarOccurrence[], error: err(error)};
    }
  }, [viewDays, events, schedules]);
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
    setEventDraft(eventToDraft(event, reminders.find(item => item.event_id === event.id)?.offset_minutes ?? null));
    setEventEditorVisible(true);
  };
  const openAttendance = (date: string) => {
    setSelectedDate(date);
    setAttendanceDraft(attendanceToDraft(attendanceByDate.get(date)));
    setAttendanceEditorVisible(true);
  };
  const openScheduleReminder = (schedule: WorkoutCalendarSchedule) => {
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

  const requestNotificationPermission = async () => {
    if (typeof Notification === 'undefined') {
      Alert.alert('Browser notifications unavailable', 'You can still use in-app reminders while SmartRoom is open.');
      return false;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') Alert.alert('Notifications not enabled', 'In-app reminders remain available while SmartRoom is open.');
      return permission === 'granted';
    } catch (error) {
      Alert.alert('Could not enable notifications', err(error));
      return false;
    }
  };

  const saveScheduleReminder = async (draft: ScheduleReminderDraft) => {
    if (!userId || !reminderSchedule) return;
    setScheduleReminderSaving(true);
    try {
      const {error} = await supabase.from('workout_schedules').update({
        reminder_enabled: draft.enabled,
        reminder_offset_minutes: draft.offset,
        browser_notifications: draft.browserNotifications,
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
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: t.bg}]}>
      <View style={[styles.header, {borderColor: t.line}]}>
        <View style={{flex: 1}}>
          <Text style={[styles.pageTitle, {color: t.text}]}>Calendar</Text>
          <Text style={[styles.mutedText, {color: t.muted}]}>Asia/Manila · events, attendance, and reminders</Text>
        </View>
        {section !== 'automation' ? (
          <Pressable accessibilityLabel="Add event" onPress={() => openNewEvent()} style={styles.addButton}>
            <Ionicons name="add" size={23} color="#FFFFFF" />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.sectionTabs}>
        {([
          ['dashboard', 'Overview', 'grid-outline'],
          ['calendar', 'Calendar', 'calendar-outline'],
          ['attendance', 'Attendance', 'time-outline'],
          ['automation', 'Automation', 'flash-outline'],
        ] as [Section, string, React.ComponentProps<typeof Ionicons>['name']][]).map(([id, label, icon]) => (
          <Pressable key={id} onPress={() => setSection(id)} style={[
            styles.sectionTab,
            section === id && {backgroundColor: `${PURPLE}22`},
          ]}>
            <Ionicons name={icon} size={16} color={section === id ? PURPLE : t.muted} />
            <Text style={{color: section === id ? PURPLE : t.muted, fontWeight: '700', fontSize: 12}}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {loadError ? (
        <View style={[styles.errorBox, {borderColor: t.bad}]}>
          <Text style={{color: t.bad, fontWeight: '700'}}>Calendar data could not be loaded.</Text>
          <Text style={{color: t.muted, marginTop: 4}}>{loadError}</Text>
          <ActionButton label="Try again" icon="refresh" secondary onPress={() => void loadData()} />
        </View>
      ) : null}
      {actionError ? (
        <Pressable onPress={() => setActionError('')} style={[styles.errorBox, {borderColor: t.bad}]}>
          <Text style={{color: t.bad, fontWeight: '700'}}>{actionError}</Text>
          <Text style={{color: t.muted, marginTop: 4}}>Tap to dismiss</Text>
        </Pressable>
      ) : null}
      {relevantError ? (
        <View style={[styles.errorBox, {borderColor: t.bad}]}>
          <Text style={{color: t.bad, fontWeight: '700'}}>Schedule display error</Text>
          <Text style={{color: t.muted, marginTop: 4}}>{relevantError}</Text>
        </View>
      ) : null}

      {loading && !events.length && !attendance.length ? (
        <View style={styles.loading}><ActivityIndicator color={PURPLE} /><Text style={{color: t.muted}}>Loading your calendar…</Text></View>
      ) : (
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
                <ActionButton label="Attendance" icon="time-outline" secondary compact onPress={() => openAttendance(today)} />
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
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Upcoming reminders</Text>
                  <Ionicons name="notifications-outline" size={19} color={PURPLE} />
                </View>
                {upcomingReminders.length ? upcomingReminders.map(item => (
                  <View key={item.id} style={[styles.reminderRow, {borderColor: t.line}]}>
                    <View style={{flex: 1, gap: 3}}>
                      <Text style={[styles.eventTitle, {color: t.text}]}>{item.title}</Text>
                      <Text style={[styles.eventMeta, {color: t.muted}]}>{item.description}</Text>
                    </View>
                    <Text style={[styles.eventTime, {color: PURPLE}]}>
                      {formatManilaDate(item.at.toISOString())} · {formatManilaClock(item.at.toISOString())}
                    </Text>
                  </View>
                )) : <Text style={[styles.mutedText, {color: t.muted}]}>No reminders enabled for upcoming events or workouts.</Text>}
                <Text style={[styles.hint, {color: t.muted}]}>In-app and browser timers run only while SmartRoom is open. No background push service is configured.</Text>
              </Card>

              <Card>
                <View style={styles.rowBetween}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Recent workout history</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>{sessions.filter(item => item.status === 'completed').length} total</Text>
                </View>
                {sessions.filter(item => item.status === 'completed').slice(0, 5).length ? sessions.filter(item => item.status === 'completed').slice(0, 5).map(item => (
                  <View key={item.id} style={[styles.historyRow, {borderColor: t.line}]}>
                    <View style={{flex: 1}}>
                      <Text style={[styles.eventTitle, {color: t.text}]}>{item.routine_name}</Text>
                      <Text style={[styles.eventMeta, {color: t.muted}]}>{formatManilaDate(item.started_at)}</Text>
                    </View>
                    <Text style={[styles.eventTime, {color: PURPLE}]}>{Math.round(item.duration_seconds / 60)} min</Text>
                  </View>
                )) : <Text style={[styles.mutedText, {color: t.muted}]}>No completed workout sessions yet.</Text>}
              </Card>
            </>
          ) : null}

          {section === 'calendar' ? (
            <>
              <View style={styles.calendarToolbar}>
                <View style={styles.dateNavigator}>
                  <Pressable accessibilityLabel="Previous calendar period" onPress={() => setSelectedDate(current => shiftCalendarDate(current, calendarView, -1))} style={styles.navButton}>
                    <Ionicons name="chevron-back" size={20} color={t.text} />
                  </Pressable>
                  <Text style={[styles.sectionTitle, {color: t.text, textAlign: 'center', flex: 1}]}>
                    {calendarView === 'day' ? `${weekdayLabel(selectedDate)}, ${monthLabel(selectedDate)} ${dayNumber(selectedDate)}` : monthLabel(selectedDate)}
                  </Text>
                  <Pressable accessibilityLabel="Next calendar period" onPress={() => setSelectedDate(current => shiftCalendarDate(current, calendarView, 1))} style={styles.navButton}>
                    <Ionicons name="chevron-forward" size={20} color={t.text} />
                  </Pressable>
                </View>
                <ActionButton label="Today" secondary compact onPress={() => setSelectedDate(today)} />
              </View>
              <View style={styles.viewTabs}>
                {(['month', 'week', 'day'] as CalendarView[]).map(view => (
                  <FilterChip key={view} label={view[0].toUpperCase() + view.slice(1)} active={calendarView === view} onPress={() => setCalendarView(view)} />
                ))}
              </View>
              <View style={styles.filterRow}>
                {EVENT_FILTERS.map(type => (
                  <FilterChip key={type} label={type} active={filter[type]}
                    onPress={() => setFilter(current => ({...current, [type]: !current[type]}))} />
                ))}
              </View>
              {calendarView === 'month' ? (
                <View style={[styles.monthGrid, {borderColor: t.line}]}>
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                    <Text key={day} style={[styles.weekdayHeader, {color: t.muted}]}>{day}</Text>
                  ))}
                  {gridDays.map(date => {
                    const isOutside = date.slice(0, 7) !== selectedDate.slice(0, 7);
                    const selected = date === selectedDate;
                    const dateOccurrences = occurrenceResult.occurrences.filter(item => item.id.endsWith(`:${date}`)
                      && filter[item.eventType]);
                    const record = attendanceByDate.get(date);
                    return (
                      <Pressable key={date} accessibilityRole="button" accessibilityLabel={`${date}${record ? `, ${record.status}` : ''}`}
                        onPress={() => setSelectedDate(date)}
                        style={[styles.monthDay, {borderColor: t.line, backgroundColor: selected ? `${PURPLE}24` : 'transparent'}]}>
                        <Text style={{color: isOutside ? t.muted : selected ? PURPLE : t.text, fontWeight: selected ? '800' : '500'}}>{dayNumber(date)}</Text>
                        <View style={styles.dotsRow}>
                          {dateOccurrences.slice(0, 3).map(item => <View key={item.id} style={[styles.eventDot, {backgroundColor: item.color}]} />)}
                          {dateOccurrences.length > 3 ? <Text style={{color: t.muted, fontSize: 9}}>+{dateOccurrences.length - 3}</Text> : null}
                        </View>
                        {record ? <View style={[styles.attendanceDot, {backgroundColor: STATUS_COLORS[record.status]}]} /> : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              {calendarView === 'week' ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.weekRail}>
                  {weekDays.map(date => (
                    <Pressable key={date} onPress={() => setSelectedDate(date)} style={[
                      styles.weekDayButton,
                      {backgroundColor: date === selectedDate ? `${PURPLE}24` : t.card, borderColor: date === selectedDate ? PURPLE : t.line},
                    ]}>
                      <Text style={{color: t.muted, fontSize: 11}}>{weekdayLabel(date, true)}</Text>
                      <Text style={{color: date === selectedDate ? PURPLE : t.text, fontSize: 17, fontWeight: '800'}}>{dayNumber(date)}</Text>
                      {attendanceByDate.has(date) ? <View style={[styles.eventDot, {backgroundColor: STATUS_COLORS[attendanceByDate.get(date)!.status]}]} /> : null}
                    </Pressable>
                  ))}
                </ScrollView>
              ) : null}
              {calendarView === 'day' ? (
                <Card>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>{weekdayLabel(selectedDate)}, {monthLabel(selectedDate)} {dayNumber(selectedDate)}</Text>
                  {attendanceByDate.get(selectedDate) ? (
                    <View style={styles.rowBetween}>
                      <AttendanceBadge status={attendanceByDate.get(selectedDate)!.status} />
                      <Text style={[styles.mutedText, {color: t.muted}]}>{minutesLabel(attendanceByDate.get(selectedDate)!.worked_minutes)}</Text>
                    </View>
                  ) : null}
                  <ActionButton label="Mark attendance" icon="time-outline" secondary onPress={() => openAttendance(selectedDate)} />
                </Card>
              ) : null}
              <View style={styles.rowBetween}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>
                  {calendarView === 'week' ? 'This week' : calendarView === 'day' ? 'Events and schedules' : `Selected · ${selectedDate}`}
                </Text>
                <ActionButton label="Add" icon="add" compact onPress={() => openNewEvent(selectedDate)} />
              </View>
              {attendanceByDate.get(selectedDate) && calendarView !== 'day' ? (
                <Pressable onPress={() => openAttendance(selectedDate)} style={[styles.attendanceRow, {backgroundColor: `${STATUS_COLORS[attendanceByDate.get(selectedDate)!.status]}18`, borderColor: `${STATUS_COLORS[attendanceByDate.get(selectedDate)!.status]}55`}]}>
                  <Ionicons name="time-outline" size={17} color={STATUS_COLORS[attendanceByDate.get(selectedDate)!.status]} />
                  <Text style={{color: t.text, fontWeight: '700', flex: 1}}>
                    Attendance · {ATTENDANCE_STATUSES.find(item => item.id === attendanceByDate.get(selectedDate)!.status)?.label}
                  </Text>
                  <Text style={{color: t.muted, fontSize: 12}}>{minutesLabel(attendanceByDate.get(selectedDate)!.worked_minutes)}</Text>
                </Pressable>
              ) : null}
              {calendarView === 'week' ? weekDays.map(date => {
                const dayEvents = occurrenceResult.occurrences.filter(item =>
                  item.id.endsWith(`:${date}`) && filter[item.eventType],
                );
                const record = attendanceByDate.get(date);
                return (
                  <View key={date} style={styles.weekGroup}>
                    <Pressable onPress={() => setSelectedDate(date)} style={styles.rowBetween}>
                      <Text style={[styles.sectionTitle, {color: date === selectedDate ? PURPLE : t.text}]}>
                        {weekdayLabel(date)}, {monthLabel(date)} {dayNumber(date)}
                      </Text>
                      {record ? <AttendanceBadge status={record.status} /> : null}
                    </Pressable>
                    {dayEvents.length ? dayEvents.map(item => (
                      <EventRow key={item.id} occurrence={item}
                        onEdit={() => item.event && openEditEvent(item.event)}
                        onReminder={() => item.schedule && openScheduleReminder(item.schedule)} />
                    )) : <Text style={[styles.mutedText, {color: t.muted}]}>No events or workout schedules</Text>}
                  </View>
                );
              }) : selectedOccurrences.length ? selectedOccurrences.map(item => (
                <EventRow key={item.id} occurrence={item}
                  onEdit={() => item.event && openEditEvent(item.event)}
                  onReminder={() => item.schedule && openScheduleReminder(item.schedule)} />
              )) : <EmptyState title="No events on this date" description="Add an event or workout schedule to see it here." />}
              <Text style={[styles.hint, {color: t.muted}]}>Workout schedules are displayed from Home Workout records and are not copied into calendar events.</Text>
              {calendarView === 'month' && monthOccurrencesResult.occurrences.some(item => item.event?.recurrence !== 'none') ? (
                <Text style={[styles.hint, {color: t.muted}]}>Editing or deleting a repeating event applies to its entire series.</Text>
              ) : null}
            </>
          ) : null}

          {section === 'attendance' ? (
            <>
              <View style={styles.calendarToolbar}>
                <View style={styles.dateNavigator}>
                  <Pressable accessibilityLabel="Previous month" onPress={() => setSelectedDate(current => shiftCalendarDate(current, 'month', -1))} style={styles.navButton}>
                    <Ionicons name="chevron-back" size={20} color={t.text} />
                  </Pressable>
                  <Text style={[styles.sectionTitle, {color: t.text, flex: 1, textAlign: 'center'}]}>{monthLabel(selectedDate)}</Text>
                  <Pressable accessibilityLabel="Next month" onPress={() => setSelectedDate(current => shiftCalendarDate(current, 'month', 1))} style={styles.navButton}>
                    <Ionicons name="chevron-forward" size={20} color={t.text} />
                  </Pressable>
                </View>
                <ActionButton label="Mark date" icon="add" compact onPress={() => openAttendance(selectedDate)} />
              </View>
              <View style={styles.statGrid}>
                <Card style={styles.statCard}><Text style={[styles.statNumber, {color: PURPLE}]}>{attendanceCounts.present}</Text><Text style={[styles.mutedText, {color: t.muted}]}>Present</Text></Card>
                <Card style={styles.statCard}><Text style={[styles.statNumber, {color: '#F59E0B'}]}>{attendanceCounts.late}</Text><Text style={[styles.mutedText, {color: t.muted}]}>Late</Text></Card>
                <Card style={styles.statCard}><Text style={[styles.statNumber, {color: '#3B82F6'}]}>{attendanceCounts.leave}</Text><Text style={[styles.mutedText, {color: t.muted}]}>Leave</Text></Card>
                <Card style={styles.statCard}><Text style={[styles.statNumber, {color: PURPLE}]}>{minutesLabel(workedMinutes)}</Text><Text style={[styles.mutedText, {color: t.muted}]}>Worked</Text></Card>
              </View>
              <View style={[styles.monthGrid, {borderColor: t.line}]}>
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => <Text key={day} style={[styles.weekdayHeader, {color: t.muted}]}>{day}</Text>)}
                {gridDays.map(date => {
                  const record = attendanceByDate.get(date);
                  const selected = date === selectedDate;
                  return (
                    <Pressable key={date} accessibilityRole="button" onPress={() => setSelectedDate(date)}
                      style={[styles.monthDay, {borderColor: t.line, backgroundColor: selected ? `${PURPLE}24` : 'transparent'}]}>
                      <Text style={{color: date.slice(0, 7) === selectedDate.slice(0, 7) ? selected ? PURPLE : t.text : t.muted, fontWeight: selected ? '800' : '500'}}>{dayNumber(date)}</Text>
                      {record ? <View style={[styles.attendanceDot, {backgroundColor: STATUS_COLORS[record.status]}]} /> : null}
                    </Pressable>
                  );
                })}
              </View>
              <View style={styles.rowBetween}>
                <View style={{gap: 3}}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>{selectedDate}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>{weekdayLabel(selectedDate)}</Text>
                </View>
                <ActionButton label={attendanceByDate.has(selectedDate) ? 'Edit' : 'Mark'} icon="create-outline" compact onPress={() => openAttendance(selectedDate)} />
              </View>
              {selectedAttendance ? (
                <Card>
                  <View style={styles.rowBetween}>
                    <AttendanceBadge status={selectedAttendance.status} />
                    <Text style={[styles.eventTime, {color: PURPLE}]}>{minutesLabel(selectedAttendance.worked_minutes)}</Text>
                  </View>
                  <Text style={[styles.mutedText, {color: t.muted}]}>
                    {selectedAttendance.time_in ? `In ${formatManilaClock(selectedAttendance.time_in)}` : 'No time in'}
                    {' · '}
                    {selectedAttendance.time_out ? `Out ${formatManilaClock(selectedAttendance.time_out)}` : 'No time out'}
                    {' · '}Break {selectedAttendance.break_minutes} min
                  </Text>
                  {selectedAttendance.notes ? <Text style={[styles.mutedText, {color: t.muted}]}>{selectedAttendance.notes}</Text> : null}
                </Card>
              ) : <EmptyState title="No attendance recorded" description="Choose Mark to record attendance for the selected date." icon="time-outline" />}
              <Text style={[styles.hint, {color: t.muted}]}>Worked hours are calculated and stored as attendance data for future salary reporting; salary calculations are not included.</Text>
            </>
          ) : null}

          {section === 'automation' ? (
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
      )}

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
  sectionTabs: {flexDirection: 'row', gap: 7, padding: 10, paddingHorizontal: 14},
  sectionTab: {flex: 1, minHeight: 39, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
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
  weekGroup: {gap: 8, paddingVertical: 9},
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
  viewTabs: {flexDirection: 'row', gap: 7},
  filterRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 7},
  monthGrid: {flexDirection: 'row', flexWrap: 'wrap', borderLeftWidth: StyleSheet.hairlineWidth, borderTopWidth: StyleSheet.hairlineWidth},
  weekdayHeader: {width: '14.2857%', textAlign: 'center', paddingVertical: 7, fontSize: 11, fontWeight: '700'},
  monthDay: {width: '14.2857%', minHeight: 69, padding: 5, borderRightWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, alignItems: 'center', gap: 3},
  dotsRow: {height: 8, flexDirection: 'row', alignItems: 'center', gap: 3},
  eventDot: {width: 6, height: 6, borderRadius: 3},
  attendanceDot: {width: 6, height: 6, borderRadius: 3, marginTop: 1},
  weekRail: {gap: 7, paddingVertical: 2},
  weekDayButton: {minWidth: 48, minHeight: 61, borderWidth: 1, borderRadius: 12, padding: 7, alignItems: 'center', justifyContent: 'center', gap: 4},
  emptyState: {alignItems: 'center', justifyContent: 'center', gap: 9, padding: 24, borderWidth: 1, borderRadius: 16, borderStyle: 'dashed'},
  statusBadge: {alignSelf: 'flex-start', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6},
  attendanceRow: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 11, borderWidth: 1, borderRadius: 12},
  hint: {fontSize: 11, lineHeight: 17},
});
