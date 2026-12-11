import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Platform, Pressable, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useAuth} from '../contexts/AppContext';
import {useTheme, err} from './ui';
import {supabase} from '../lib/supabase';
import {
  dateKeyForInstant,
  eventOccurrenceOnDate,
  nextWorkoutOccurrence,
  type CalendarEvent,
  type WorkoutCalendarSchedule,
} from '../lib/calendarModel';

type EventReminder = {
  id: string;
  event_id: string;
  offset_minutes: number;
};

function nextEventOccurrence(event: CalendarEvent, after: Date) {
  const baseDate = dateKeyForInstant(event.start_at);
  const startDate = event.recurrence === 'none'
    ? baseDate
    : dateKeyForInstant(after) < baseDate ? baseDate : dateKeyForInstant(after);
  for (let offset = 0; offset <= 8; offset += 1) {
    const occurrence = eventOccurrenceOnDate(
      event,
      new Date(Date.parse(`${startDate}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10),
    );
    if (occurrence && Date.parse(occurrence.endAt) > after.getTime()) return occurrence;
  }
  return null;
}

export function ReminderService() {
  const {session} = useAuth();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [messages, setMessages] = useState<string[]>([]);
  const [serviceError, setServiceError] = useState('');
  const checkingRef = useRef(false);
  const userId = session?.user.id;

  const displayReminder = useCallback((title: string, body: string, allowBrowserNotification = true) => {
    setMessages(current => [...current.slice(-1), `${title}: ${body}`]);
    if (allowBrowserNotification && Platform.OS === 'web' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const notification = new Notification(title, {body});
        notification.onclick = () => {
          if (typeof window !== 'undefined') window.focus();
          notification.close();
        };
      } catch (error) {
        setServiceError(`Browser notification failed: ${err(error)}`);
      }
    }
  }, []);

  const checkReminders = useCallback(async () => {
    if (!userId || checkingRef.current) return;
    checkingRef.current = true;
    const now = new Date();
    try {
      const {data: reminderRows, error: reminderError} = await supabase.from('event_reminders')
        .select('*').eq('owner_id', userId).eq('enabled', true);
      if (reminderError) throw reminderError;
      const reminders = (reminderRows ?? []) as EventReminder[];
      if (reminders.length) {
        const eventIds = [...new Set(reminders.map(reminder => reminder.event_id))];
        const {data: eventRows, error: eventError} = await supabase.from('calendar_events')
          .select('*').eq('owner_id', userId).in('id', eventIds);
        if (eventError) throw eventError;
        const events = new Map(((eventRows ?? []) as CalendarEvent[]).map(event => [event.id, event]));
        for (const reminder of reminders) {
          const event = events.get(reminder.event_id);
          if (!event) continue;
          const occurrence = nextEventOccurrence(event, now);
          if (!occurrence) continue;
          const startsAt = Date.parse(occurrence.startAt);
          const notifyAt = startsAt - reminder.offset_minutes * 60000;
          if (now.getTime() < notifyAt || now.getTime() >= startsAt) continue;
          const {data: claimed, error} = await supabase.rpc('claim_calendar_reminder', {
            p_reminder: reminder.id,
            p_occurrence: occurrence.startAt,
          });
          if (error) throw error;
          if (claimed) displayReminder(event.title, `Starts in ${reminder.offset_minutes} minutes.`);
        }
      }

      const {data: scheduleRows, error: scheduleError} = await supabase.from('workout_schedules')
        .select('*').eq('owner_id', userId).eq('enabled', true).eq('reminder_enabled', true);
      if (scheduleError) throw scheduleError;
      for (const schedule of (scheduleRows ?? []) as WorkoutCalendarSchedule[]) {
        const occurrence = new Date(schedule.next_reminder_at);
        const occurrenceMs = occurrence.getTime();
        if (!Number.isFinite(occurrenceMs)) continue;
        const notifyAt = occurrenceMs - schedule.reminder_offset_minutes * 60000;
        const dueBeforeStart = now.getTime() >= notifyAt && now.getTime() < occurrenceMs;
        const dueAtStart = schedule.reminder_offset_minutes === 0
          && now.getTime() >= occurrenceMs && now.getTime() < occurrenceMs + 60000;
        if (dueBeforeStart || dueAtStart) {
          const {data: claimed, error} = await supabase.rpc('claim_workout_schedule_reminder', {
            p_schedule: schedule.id,
            p_occurrence: occurrence.toISOString(),
          });
          if (error) throw error;
          if (claimed) displayReminder(
            schedule.routine_name,
            schedule.reminder_offset_minutes
              ? `Workout starts in ${schedule.reminder_offset_minutes} minutes.`
              : 'Your scheduled workout starts now.',
            schedule.browser_notifications,
          );
        }
        if (now.getTime() >= occurrenceMs + 60000) {
          const next = nextWorkoutOccurrence(schedule, new Date(occurrenceMs + 1000));
          const {error} = await supabase.from('workout_schedules').update({
            next_reminder_at: next.toISOString(),
          }).eq('id', schedule.id).eq('owner_id', userId).eq('next_reminder_at', schedule.next_reminder_at);
          if (error) throw error;
        }
      }
      setServiceError('');
    } catch (error) {
      setServiceError(`Reminder check failed: ${err(error)}`);
    } finally {
      checkingRef.current = false;
    }
  }, [displayReminder, userId]);

  useEffect(() => {
    if (!userId) return;
    const firstCheck = setTimeout(() => void checkReminders(), 0);
    const interval = setInterval(() => void checkReminders(), 30000);
    return () => {
      clearTimeout(firstCheck);
      clearInterval(interval);
    };
  }, [checkReminders, userId]);

  useEffect(() => {
    if (!messages.length) return;
    const timer = setTimeout(() => setMessages([]), 12000);
    return () => clearTimeout(timer);
  }, [messages]);

  if (!messages.length && !serviceError) return null;
  return (
    <View pointerEvents="box-none" style={{
      position: 'absolute',
      left: 12,
      right: 12,
      bottom: Math.max(insets.bottom, 14) + 72,
      alignItems: 'center',
    }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss reminders"
        onPress={() => {
          setMessages([]);
          setServiceError('');
        }}
        style={{
          width: '100%',
          maxWidth: 560,
          padding: 13,
          borderWidth: 1,
          borderColor: serviceError ? t.bad : `${t.accent}66`,
          borderRadius: 16,
          backgroundColor: t.card,
          gap: 7,
        }}
      >
        {messages.map((message, index) => (
          <View key={`${message}-${index}`} style={{flexDirection: 'row', alignItems: 'center', gap: 9}}>
            <Ionicons name="notifications" color={t.accent} size={18} />
            <Text style={{color: t.text, flex: 1, fontSize: 13}}>{message}</Text>
          </View>
        ))}
        {serviceError ? <Text style={{color: t.bad, fontSize: 12}}>{serviceError}</Text> : null}
      </Pressable>
    </View>
  );
}
