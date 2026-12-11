import React, {useState} from 'react';
import {
  Alert,
  KeyboardAvoidingView,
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
import {SafeAreaView} from 'react-native-safe-area-context';
import {useTheme} from './ui';
import {manilaDateTime, validTime} from '../lib/automation';
import {
  attendanceWorkedMinutes,
  EVENT_COLORS,
  type CalendarEvent,
  type EventRecurrence,
  type EventType,
  REMINDER_OFFSETS,
  type WorkoutCalendarSchedule,
} from '../lib/calendarModel';

const PURPLE = '#A855F7';
export const EVENT_TYPES: EventType[] = ['Personal', 'Work', 'Workout', 'Reminder'];
export const ATTENDANCE_STATUSES = [
  {id: 'present', label: 'Present'},
  {id: 'absent', label: 'Absent'},
  {id: 'late', label: 'Late'},
  {id: 'leave', label: 'Leave'},
  {id: 'rest_day', label: 'Rest Day'},
] as const;
export type AttendanceStatus = typeof ATTENDANCE_STATUSES[number]['id'];

export type EventDraft = {
  id: string | null;
  title: string;
  description: string;
  eventType: EventType;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  allDay: boolean;
  recurrence: EventRecurrence;
  recurrenceUntil: string;
  color: string;
  reminderOffset: number | null;
};

export type AttendanceDraft = {
  status: AttendanceStatus;
  timeIn: string;
  timeOut: string;
  breakMinutes: string;
  notes: string;
};

export type ScheduleReminderDraft = {
  enabled: boolean;
  offset: number;
  browserNotifications: boolean;
};

export function newEventDraft(dateKey: string): EventDraft {
  return {
    id: null,
    title: '',
    description: '',
    eventType: 'Personal',
    startDate: dateKey,
    startTime: '09:00',
    endDate: dateKey,
    endTime: '10:00',
    allDay: false,
    recurrence: 'none',
    recurrenceUntil: '',
    color: EVENT_COLORS[0].color,
    reminderOffset: null,
  };
}

export function eventToDraft(event: CalendarEvent, reminderOffset: number | null): EventDraft {
  const start = manilaDateTime(Date.parse(event.start_at));
  const end = manilaDateTime(Date.parse(event.end_at) - (event.all_day ? 1 : 0));
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    eventType: event.event_type,
    startDate: start.slice(0, 10),
    startTime: start.slice(11, 16),
    endDate: end.slice(0, 10),
    endTime: end.slice(11, 16),
    allDay: event.all_day,
    recurrence: event.recurrence,
    recurrenceUntil: event.recurrence_until ?? '',
    color: event.color,
    reminderOffset,
  };
}

export function attendanceToDraft(record?: {
  status: AttendanceStatus;
  time_in: string | null;
  time_out: string | null;
  break_minutes: number;
  notes: string;
}): AttendanceDraft {
  return {
    status: record?.status ?? 'present',
    timeIn: record?.time_in ? manilaDateTime(Date.parse(record.time_in)).slice(11, 16) : '',
    timeOut: record?.time_out ? manilaDateTime(Date.parse(record.time_out)).slice(11, 16) : '',
    breakMinutes: String(record?.break_minutes ?? 0),
    notes: record?.notes ?? '',
  };
}

function Chip({label, active, onPress}: {label: string; active: boolean; onPress: () => void}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={[
      styles.chip,
      {borderColor: active ? PURPLE : t.line, backgroundColor: active ? `${PURPLE}22` : t.card},
    ]}>
      <Text style={{color: active ? PURPLE : t.muted, fontWeight: active ? '700' : '500'}}>{label}</Text>
    </Pressable>
  );
}

function ModalFrame({title, onClose, children, footer}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  const t = useTheme();
  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.modalScreen, {backgroundColor: t.bg}]}>
      <KeyboardAvoidingView style={styles.modalContent} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.header, {borderColor: t.line}]}>
          <Pressable accessibilityLabel="Close dialog" onPress={onClose}><Ionicons name="close" size={25} color={t.text} /></Pressable>
          <Text style={[styles.headerTitle, {color: t.text}]}>{title}</Text>
          <View style={{width: 28}} />
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        <View style={[styles.footer, {borderColor: t.line}]}>{footer}</View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function SaveButton({label, disabled, onPress}: {label: string; disabled?: boolean; onPress: () => void}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={[styles.saveButton, {opacity: disabled ? 0.55 : 1}]}>
      <Text style={styles.saveLabel}>{label}</Text>
    </Pressable>
  );
}

function Field({label, value, onChangeText, placeholder, multiline = false, keyboardType, maxLength}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  keyboardType?: 'default' | 'numeric' | 'numbers-and-punctuation';
  maxLength?: number;
}) {
  const t = useTheme();
  return (
    <View style={styles.fieldGroup}>
      <Text style={[styles.label, {color: t.muted}]}>{label}</Text>
      <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder}
        placeholderTextColor={t.muted} keyboardType={keyboardType} maxLength={maxLength}
        multiline={multiline} textAlignVertical={multiline ? 'top' : 'center'}
        style={[styles.field, {backgroundColor: t.soft, borderColor: t.line, color: t.text}, multiline && styles.multiline]} />
    </View>
  );
}

export function CalendarEventEditor({visible, initial, saving, onClose, onSave, onDelete}: {
  visible: boolean;
  initial: EventDraft;
  saving: boolean;
  onClose: () => void;
  onSave: (draft: EventDraft) => void;
  onDelete?: () => void;
}) {
  const t = useTheme();
  const [draft, setDraft] = useState(initial);
  const update = (value: Partial<EventDraft>) => setDraft(current => ({...current, ...value}));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ModalFrame title={draft.id ? 'Edit event' : 'New event'} onClose={onClose}
        footer={<View style={styles.footerButtons}>
          {draft.id && onDelete ? <Pressable onPress={onDelete} style={[styles.deleteButton, {borderColor: t.bad}]}>
            <Text style={{color: t.bad, fontWeight: '700'}}>Delete</Text>
          </Pressable> : null}
          <View style={{flex: 1}}>
            <SaveButton label={saving ? 'Saving…' : draft.id ? 'Save changes' : 'Create event'} disabled={saving} onPress={() => onSave(draft)} />
          </View>
        </View>}>
        <Field label="TITLE" value={draft.title} onChangeText={title => update({title})} placeholder="What is happening?" maxLength={120} />
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {color: t.muted}]}>EVENT TYPE</Text>
          <View style={styles.chipRow}>
            {EVENT_TYPES.map(type => <Chip key={type} label={type} active={draft.eventType === type}
              onPress={() => update({eventType: type, color: EVENT_COLORS.find(item => item.label === type)?.color ?? draft.color})} />)}
          </View>
        </View>
        <Field label="DESCRIPTION" value={draft.description} onChangeText={description => update({description})}
          placeholder="Add details (optional)" multiline maxLength={2000} />
        <View style={styles.switchRow}>
          <View style={{flex: 1, gap: 3}}>
            <Text style={[styles.bodyTitle, {color: t.text}]}>All-day event</Text>
            <Text style={[styles.hint, {color: t.muted}]}>Dates and times are shown in Asia/Manila.</Text>
          </View>
          <Switch value={draft.allDay} onValueChange={allDay => update({allDay})}
            trackColor={{false: t.line, true: `${PURPLE}88`}} thumbColor={draft.allDay ? PURPLE : t.muted} />
        </View>
        <View style={styles.dateFields}>
          <View style={{flex: 1}}><Field label="START DATE · YYYY-MM-DD" value={draft.startDate} onChangeText={startDate => update({startDate})} placeholder="2026-12-10" /></View>
          {!draft.allDay ? <View style={{flex: 1}}><Field label="START TIME · HH:MM" value={draft.startTime} onChangeText={startTime => update({startTime: startTime.slice(0, 5)})} placeholder="09:00" keyboardType="numbers-and-punctuation" /></View> : null}
        </View>
        <View style={styles.dateFields}>
          <View style={{flex: 1}}><Field label="END DATE · YYYY-MM-DD" value={draft.endDate} onChangeText={endDate => update({endDate})} placeholder="2026-12-10" /></View>
          {!draft.allDay ? <View style={{flex: 1}}><Field label="END TIME · HH:MM" value={draft.endTime} onChangeText={endTime => update({endTime: endTime.slice(0, 5)})} placeholder="10:00" keyboardType="numbers-and-punctuation" /></View> : null}
        </View>
        {draft.allDay ? <Text style={[styles.hint, {color: t.muted}]}>End date is inclusive.</Text> : null}
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {color: t.muted}]}>REPEAT</Text>
          <View style={styles.chipRow}>
            {([
              ['none', 'Does not repeat'],
              ['daily', 'Daily'],
              ['weekly', 'Weekly'],
            ] as [EventRecurrence, string][]).map(([id, label]) => (
              <Chip key={id} label={label} active={draft.recurrence === id} onPress={() => update({recurrence: id})} />
            ))}
          </View>
        </View>
        {draft.recurrence !== 'none' ? (
          <Field label="REPEAT UNTIL · OPTIONAL" value={draft.recurrenceUntil}
            onChangeText={recurrenceUntil => update({recurrenceUntil})} placeholder="YYYY-MM-DD" />
        ) : null}
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {color: t.muted}]}>COLOR</Text>
          <View style={styles.colorRow}>
            {EVENT_COLORS.map(item => (
              <Pressable key={item.color} accessibilityLabel={`${item.label} color`}
                onPress={() => update({color: item.color})}
                style={[styles.colorSwatch, {backgroundColor: item.color, borderColor: draft.color === item.color ? t.text : 'transparent'}]} />
            ))}
          </View>
        </View>
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {color: t.muted}]}>REMINDER · BROWSER NOTIFICATION WHEN ALLOWED</Text>
          <View style={styles.chipRow}>
            <Chip label="None" active={draft.reminderOffset === null} onPress={() => update({reminderOffset: null})} />
            {REMINDER_OFFSETS.map(offset => <Chip key={offset} label={`${offset} min`} active={draft.reminderOffset === offset} onPress={() => update({reminderOffset: offset})} />)}
          </View>
          <Text style={[styles.hint, {color: t.muted}]}>Reminders are shown in-app; browser notifications require permission and the app open.</Text>
        </View>
        {draft.recurrence !== 'none' ? (
          <Text style={[styles.hint, {color: PURPLE}]}>Changes and deletion apply to the entire repeating series.</Text>
        ) : null}
      </ModalFrame>
    </Modal>
  );
}

export function AttendanceEditor({visible, date, initial, saving, onClose, onSave, onDelete}: {
  visible: boolean;
  date: string;
  initial: AttendanceDraft;
  saving: boolean;
  onClose: () => void;
  onSave: (draft: AttendanceDraft) => void;
  onDelete?: () => void;
}) {
  const t = useTheme();
  const [draft, setDraft] = useState(initial);
  const update = (value: Partial<AttendanceDraft>) => setDraft(current => ({...current, ...value}));
  let workedPreview: number | null = null;
  let previewMessage = 'Enter both times to calculate';
  if (draft.timeIn && draft.timeOut && validTime(draft.timeIn) && validTime(draft.timeOut)) {
    try {
      workedPreview = attendanceWorkedMinutes(date, draft.timeIn, draft.timeOut, Number(draft.breakMinutes || 0));
      previewMessage = `${Math.floor(workedPreview / 60)}h ${workedPreview % 60}m`;
    } catch {
      previewMessage = 'Time out must be later than time in';
    }
  }
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ModalFrame title="Attendance" onClose={onClose}
        footer={<View style={styles.footerButtons}>
          {onDelete ? <Pressable onPress={onDelete} style={[styles.deleteButton, {borderColor: t.bad}]}>
            <Text style={{color: t.bad, fontWeight: '700'}}>Delete</Text>
          </Pressable> : null}
          <View style={{flex: 1}}><SaveButton label={saving ? 'Saving…' : 'Save attendance'} disabled={saving} onPress={() => onSave(draft)} /></View>
        </View>}>
        <Text style={[styles.dateHeading, {color: t.text}]}>{date}</Text>
        <Text style={[styles.hint, {color: t.muted}]}>Attendance is recorded against this Asia/Manila date.</Text>
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {color: t.muted}]}>STATUS</Text>
          <View style={styles.chipRow}>
            {ATTENDANCE_STATUSES.map(item => <Chip key={item.id} label={item.label} active={draft.status === item.id}
              onPress={() => update({status: item.id})} />)}
          </View>
        </View>
        <View style={styles.dateFields}>
          <View style={{flex: 1}}><Field label="TIME IN · HH:MM" value={draft.timeIn} onChangeText={timeIn => update({timeIn: timeIn.slice(0, 5)})} placeholder="09:00" keyboardType="numbers-and-punctuation" /></View>
          <View style={{flex: 1}}><Field label="TIME OUT · HH:MM" value={draft.timeOut} onChangeText={timeOut => update({timeOut: timeOut.slice(0, 5)})} placeholder="17:00" keyboardType="numbers-and-punctuation" /></View>
        </View>
        <Field label="BREAK · MINUTES" value={draft.breakMinutes}
          onChangeText={breakMinutes => update({breakMinutes: breakMinutes.replace(/\D/g, '').slice(0, 3)})}
          placeholder="0" keyboardType="numeric" />
        <Field label="NOTES · OPTIONAL" value={draft.notes} onChangeText={notes => update({notes})}
          placeholder="Add a note" multiline maxLength={1000} />
        <View style={[styles.summary, {backgroundColor: `${PURPLE}18`}]}>
          <Ionicons name="time-outline" size={20} color={PURPLE} />
          <Text style={[styles.bodyTitle, {color: t.text}]}>Worked time: {previewMessage}</Text>
        </View>
        <Text style={[styles.hint, {color: t.muted}]}>Hours are calculated from time in/out minus break minutes and saved as attendance data for future salary reporting.</Text>
      </ModalFrame>
    </Modal>
  );
}

export function WorkoutReminderEditor({visible, schedule, initial, saving, onClose, onSave, onPermission}: {
  visible: boolean;
  schedule: WorkoutCalendarSchedule | null;
  initial: ScheduleReminderDraft;
  saving: boolean;
  onClose: () => void;
  onSave: (draft: ScheduleReminderDraft) => void;
  onPermission: () => Promise<boolean>;
}) {
  const t = useTheme();
  const [draft, setDraft] = useState(initial);
  const offsets = [0, ...REMINDER_OFFSETS];
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ModalFrame title="Workout reminder" onClose={onClose}
        footer={<SaveButton label={saving ? 'Saving…' : 'Save reminder'} disabled={saving} onPress={() => onSave(draft)} />}>
        <Text style={[styles.dateHeading, {color: t.text}]}>{schedule?.routine_name ?? ''}</Text>
        <Text style={[styles.hint, {color: t.muted}]}>This updates the existing workout schedule; it does not create a duplicate calendar event.</Text>
        <View style={styles.switchRow}>
          <View style={{flex: 1, gap: 3}}>
            <Text style={[styles.bodyTitle, {color: t.text}]}>In-app reminder</Text>
            <Text style={[styles.hint, {color: t.muted}]}>Shown while SmartRoom is open.</Text>
          </View>
          <Switch value={draft.enabled} onValueChange={enabled => setDraft(current => ({...current, enabled}))}
            trackColor={{false: t.line, true: `${PURPLE}88`}} thumbColor={draft.enabled ? PURPLE : t.muted} />
        </View>
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {color: t.muted}]}>REMIND ME</Text>
          <View style={styles.chipRow}>
            {offsets.map(offset => (
              <Chip key={offset} label={offset === 0 ? 'At workout time' : `${offset} min before`}
                active={draft.offset === offset} onPress={() => setDraft(current => ({...current, offset}))} />
            ))}
          </View>
        </View>
        <View style={styles.switchRow}>
          <View style={{flex: 1, gap: 3}}>
            <Text style={[styles.bodyTitle, {color: t.text}]}>Browser notification</Text>
            <Text style={[styles.hint, {color: t.muted}]}>Requires browser permission; works only while the app is open.</Text>
          </View>
          <Switch value={draft.browserNotifications} onValueChange={async enabled => {
            if (!enabled) {
              setDraft(current => ({...current, browserNotifications: false}));
              return;
            }
            if (await onPermission()) setDraft(current => ({...current, browserNotifications: true}));
          }} trackColor={{false: t.line, true: `${PURPLE}88`}} thumbColor={draft.browserNotifications ? PURPLE : t.muted} />
        </View>
        <Text style={[styles.hint, {color: t.muted}]}>
          Browser timers do not send reminders after the application is closed. No background push service is configured.
        </Text>
      </ModalFrame>
    </Modal>
  );
}

export function confirmPastAttendance(onConfirm: () => void) {
  Alert.alert('Edit past attendance?', 'This changes an attendance record for an earlier date.', [
    {text: 'Cancel', style: 'cancel'},
    {text: 'Continue', onPress: onConfirm},
  ]);
}

const styles = StyleSheet.create({
  modalScreen: {flex: 1},
  modalContent: {flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center'},
  header: {minHeight: 54, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth},
  headerTitle: {fontSize: 17, fontWeight: '700'},
  body: {padding: 18, gap: 14, paddingBottom: 34},
  footer: {padding: 14, borderTopWidth: StyleSheet.hairlineWidth},
  footerButtons: {flexDirection: 'row', alignItems: 'center', gap: 10},
  fieldGroup: {gap: 8},
  label: {fontSize: 11, letterSpacing: 0.7, fontWeight: '700'},
  field: {minHeight: 46, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15},
  multiline: {minHeight: 82},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {borderWidth: 1, borderRadius: 18, paddingHorizontal: 11, paddingVertical: 8},
  switchRow: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 3},
  bodyTitle: {fontSize: 14, fontWeight: '700'},
  hint: {fontSize: 12, lineHeight: 18},
  dateFields: {flexDirection: 'row', gap: 10},
  colorRow: {flexDirection: 'row', gap: 12, alignItems: 'center'},
  colorSwatch: {width: 30, height: 30, borderRadius: 15, borderWidth: 3},
  saveButton: {minHeight: 46, backgroundColor: PURPLE, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 15},
  saveLabel: {color: '#FFFFFF', fontSize: 15, fontWeight: '700'},
  deleteButton: {minHeight: 44, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 11},
  dateHeading: {fontSize: 20, fontWeight: '800'},
  summary: {flexDirection: 'row', alignItems: 'center', gap: 9, padding: 12, borderRadius: 12},
});
