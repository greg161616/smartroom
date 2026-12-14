import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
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
  Vibration,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {SafeAreaView} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {setAudioModeAsync, useAudioPlayer} from 'expo-audio';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import {useNetworkStatus} from '../../components/NetworkStatusBanner';
import {cardSurfaceStyle, contrastOn, err, useTheme, withAlpha} from '../../components/ui';
import {supabase} from '../../lib/supabase';
import {
  createOfflineId,
  enqueueOfflineCreate,
  hasPendingWorkoutSessionChanges,
  subscribeOfflineCreateSync,
} from '../../lib/offlineCreateQueue';
import {manilaDateTime} from '../../lib/automation';
import {WorkoutDemo} from '../../components/WorkoutDemo';
import {
  BUNDLED_EXERCISES,
  buildWorkoutSteps,
  calculateWorkoutStreak,
  createTemplateRoutines,
  filterExercises,
  formatWorkoutTime,
  WEEKDAYS,
  WORKOUT_CATEGORIES,
  WORKOUT_DIFFICULTIES,
  WORKOUT_DURATIONS,
  type Exercise,
  type RoutineExercise,
  type WorkoutCategory,
  type WorkoutDifficulty,
  type WorkoutRoutine,
  type WorkoutStep,
} from '../../lib/workoutCatalog';
import {formatManilaClock, formatManilaDate, nextScheduledWorkoutStart} from '../../lib/calendarModel';

const PURPLE = '#A855F7';
const EXERCISE_CACHE_KEY = 'smartroom-workout-exercises-v1';
const EXERCISE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
type Section = 'discover' | 'routines' | 'progress' | 'schedule';
type SessionStatus = 'in_progress' | 'completed' | 'abandoned';
type WorkoutSession = {
  id: string;
  owner_id: string;
  plan_id: string | null;
  routine_name: string;
  difficulty: WorkoutDifficulty;
  planned_duration_minutes: number;
  status: SessionStatus;
  started_at: string;
  completed_at: string | null;
  duration_seconds: number;
};
type DbPlan = {
  id: string;
  name: string;
  description: string;
  difficulty: WorkoutDifficulty;
  category: WorkoutCategory;
  duration_minutes: number;
  created_at: string;
};
type DbPlanExercise = {
  id: string;
  plan_id: string;
  exercise_id: string;
  position: number;
  sets: number;
  reps: number;
  duration_seconds: number;
  rest_seconds: number;
};
type WorkoutSchedule = {
  id: string;
  owner_id: string;
  plan_id: string | null;
  routine_name: string;
  frequency: 'daily' | 'weekly';
  weekday: number | null;
  scheduled_time: string;
  timezone: string;
  enabled: boolean;
  browser_notifications: boolean;
  reminder_enabled: boolean;
  reminder_offset_minutes: number;
  next_reminder_at: string;
  created_at: string;
};
type PlayerState = {
  session: WorkoutSession;
  routine: WorkoutRoutine;
  steps: (WorkoutStep & {recordId: string})[];
  stepIndex: number;
  phase: 'exercise' | 'rest';
  endsAt: number | null;
  remainingSeconds: number;
  paused: boolean;
};
type DraftExercise = RoutineExercise & {key: string};
type RoutineDraft = {
  name: string;
  difficulty: WorkoutDifficulty;
  category: WorkoutCategory;
  duration_minutes: number;
  exercises: DraftExercise[];
};
type ScheduleDraft = {
  routineId: string;
  frequency: 'daily' | 'weekly';
  weekdays: number[];
  time: string;
  notifications: boolean;
};

function isExercise(value: unknown): value is Exercise {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Exercise>;
  return typeof item.id === 'string'
    && typeof item.slug === 'string'
    && typeof item.name === 'string'
    && typeof item.category === 'string'
    && WORKOUT_CATEGORIES.some(category => category === item.category)
    && typeof item.instructions === 'string'
    && typeof item.beginner_modification === 'string'
    && typeof item.safety_instructions === 'string'
    && typeof item.default_reps === 'number'
    && typeof item.default_duration_seconds === 'number'
    && (item.primary_muscles === undefined || Array.isArray(item.primary_muscles))
    && (item.equipment === undefined || Array.isArray(item.equipment));
}

function parseCachedExerciseCatalog(raw: string | null): {exercises: Exercise[]; fresh: boolean} | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const cache = parsed as {version?: unknown; cachedAt?: unknown; exercises?: unknown};
    if (cache.version !== 1 || typeof cache.cachedAt !== 'number' || !Array.isArray(cache.exercises)) return null;
    const exercises = cache.exercises.filter(isExercise);
    if (!exercises.length) return null;
    return {
      exercises,
      fresh: Date.now() - cache.cachedAt < EXERCISE_CACHE_TTL_MS,
    };
  } catch {
    return null;
  }
}

const HOURS_12 = Array.from({length: 12}, (_, i) => i + 1);
const MINUTES_60 = Array.from({length: 60}, (_, i) => i);

function ScrollTimePicker({value, onChange}: {value: string; onChange: (next: string) => void}) {
  const t = useTheme();
  const [rawH, rawM] = value.split(':').map(Number);
  const hh24 = Number.isFinite(rawH) ? Math.min(23, Math.max(0, rawH)) : 18;
  const mm = Number.isFinite(rawM) ? Math.min(59, Math.max(0, rawM)) : 0;
  const period: 'AM' | 'PM' = hh24 >= 12 ? 'PM' : 'AM';
  const hour12 = hh24 % 12 || 12;

  const emit = (nextHour12: number, nextMinute: number, nextPeriod: 'AM' | 'PM') => {
    const h24 = nextPeriod === 'AM'
      ? (nextHour12 === 12 ? 0 : nextHour12)
      : (nextHour12 === 12 ? 12 : nextHour12 + 12);
    onChange(`${String(h24).padStart(2, '0')}:${String(nextMinute).padStart(2, '0')}`);
  };

  return (
    <View style={[styles.timePickerCard, {backgroundColor: t.soft, borderColor: t.line}]}>
      <Text style={[styles.timePickerValue, {color: t.accent}]}>
        {hour12}:{String(mm).padStart(2, '0')} {period} · PHT
      </Text>
      <View style={styles.timePickerColumns}>
        <ScrollView style={styles.timeCol} nestedScrollEnabled showsVerticalScrollIndicator={false}>
          {HOURS_12.map(h => {
            const active = h === hour12;
            return (
              <Pressable key={h} onPress={() => emit(h, mm, period)}
                style={[styles.timeOption, active && {backgroundColor: withAlpha(t.accent, 0.18)}]}>
                <Text style={{color: active ? t.accent : t.text, fontWeight: active ? '800' : '500', fontSize: 15}}>
                  {String(h).padStart(2, '0')}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <ScrollView style={styles.timeCol} nestedScrollEnabled showsVerticalScrollIndicator={false}>
          {MINUTES_60.map(m => {
            const active = m === mm;
            return (
              <Pressable key={m} onPress={() => emit(hour12, m, period)}
                style={[styles.timeOption, active && {backgroundColor: withAlpha(t.accent, 0.18)}]}>
                <Text style={{color: active ? t.accent : t.text, fontWeight: active ? '800' : '500', fontSize: 15}}>
                  {String(m).padStart(2, '0')}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={styles.timePeriodCol}>
          {(['AM', 'PM'] as const).map(p => {
            const active = p === period;
            return (
              <Pressable key={p} onPress={() => emit(hour12, mm, p)}
                style={[styles.timeOption, active && {backgroundColor: withAlpha(t.accent, 0.18)}]}>
                <Text style={{color: active ? t.accent : t.text, fontWeight: active ? '800' : '600', fontSize: 14}}>
                  {p}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const SECTION_LABELS: {id: Section; label: string; icon: React.ComponentProps<typeof Ionicons>['name']}[] = [
  {id: 'discover', label: 'Discover', icon: 'compass-outline'},
  {id: 'routines', label: 'My routines', icon: 'list-outline'},
  {id: 'progress', label: 'Progress', icon: 'stats-chart-outline'},
  {id: 'schedule', label: 'Schedule', icon: 'calendar-outline'},
];

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function localTimeLabel(value: string) {
  return value.slice(0, 5);
}

function manilaWeekday() {
  const [year, month, day] = manilaDateTime(Date.now()).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function deadlineAfter(seconds: number) {
  return new Date().getTime() + seconds * 1000;
}

function Card({children, style}: {children: React.ReactNode; style?: object}) {
  const t = useTheme();
  return <View style={[styles.card, cardSurfaceStyle(t, 18), style]}>{children}</View>;
}

function Chip({label, active, onPress}: {label: string; active: boolean; onPress: () => void}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={[
      styles.chip,
      {borderColor: active ? t.accent : t.line, backgroundColor: active ? withAlpha(t.accent, 0.16) : t.card},
    ]}>
      <Text style={{color: active ? t.accent : t.muted, fontWeight: active ? '700' : '500'}}>{label}</Text>
    </Pressable>
  );
}

function ActionButton({
  label,
  onPress,
  secondary = false,
  disabled = false,
  icon,
}: {
  label: string;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  const t = useTheme();
  const fg = secondary ? t.text : contrastOn(t.accent);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.actionButton,
        {backgroundColor: secondary ? t.soft : t.accent, borderColor: t.line, opacity: disabled ? 0.5 : 1},
        secondary && styles.secondaryButton,
      ]}
    >
      {icon ? <Ionicons name={icon} size={17} color={fg} /> : null}
      <Text style={{color: fg, fontWeight: '700'}}>{label}</Text>
    </Pressable>
  );
}

function RoutineCard({
  routine,
  onStart,
  onEdit,
  onDelete,
}: {
  routine: WorkoutRoutine;
  onStart: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const t = useTheme();
  return (
    <Card>
      <View style={styles.routineHeader}>
        <View style={{flex: 1, gap: 5}}>
          <Text style={[styles.cardTitle, {color: t.text}]}>{routine.name}</Text>
          <Text style={[styles.mutedText, {color: t.muted}]}>
            {routine.category} · {routine.difficulty} · {routine.duration_minutes} min
          </Text>
        </View>
        <View style={[styles.levelBadge, {backgroundColor: `${PURPLE}20`}]}>
          <Text style={{color: PURPLE, fontSize: 11, fontWeight: '700'}}>{routine.isTemplate ? 'GUIDED' : 'CUSTOM'}</Text>
        </View>
      </View>
      <Text style={[styles.mutedText, {color: t.muted}]}>{routine.description}</Text>
      <View style={styles.exercisePreview}>
        {routine.exercises.slice(0, 5).map((item, index) => (
          <Text key={`${item.exercise.id}-${index}`} style={[styles.previewLine, {color: t.text}]}>
            <Text style={{color: PURPLE}}>• </Text>
            {item.exercise.name} · {item.sets} × {item.reps || `${item.duration_seconds}s`} · rest {item.rest_seconds}s
          </Text>
        ))}
        {routine.exercises.length > 5 ? (
          <Text style={[styles.mutedText, {color: t.muted}]}>+ {routine.exercises.length - 5} more exercises</Text>
        ) : null}
      </View>
      <View style={styles.buttonRow}>
        <ActionButton label="Start" icon="play" onPress={onStart} />
        {onEdit ? <ActionButton label="Edit" icon="create-outline" secondary onPress={onEdit} /> : null}
        {onDelete ? <ActionButton label="Delete" icon="trash-outline" secondary onPress={onDelete} /> : null}
      </View>
    </Card>
  );
}

function RoutineEditor({
  visible,
  initial,
  exercises,
  saving,
  onClose,
  onSave,
}: {
  visible: boolean;
  initial: RoutineDraft | null;
  exercises: Exercise[];
  saving: boolean;
  onClose: () => void;
  onSave: (draft: RoutineDraft) => void;
}) {
  const t = useTheme();
  const [draft, setDraft] = useState<RoutineDraft>({
    name: initial?.name ?? '',
    difficulty: initial?.difficulty ?? 'Beginner',
    category: initial?.category ?? 'Full Body',
    duration_minutes: initial?.duration_minutes ?? 10,
    exercises: initial?.exercises.map(item => ({...item})) ?? [],
  });
  const [search, setSearch] = useState('');

  const selectedIds = new Set(draft.exercises.map(item => item.exercise.id));
  const available = exercises.filter(exercise =>
    !selectedIds.has(exercise.id)
    && `${exercise.name} ${exercise.category}`.toLowerCase().includes(search.trim().toLowerCase()),
  );

  const addExercise = (exercise: Exercise) => {
    setDraft(current => ({
      ...current,
      exercises: [...current.exercises, {
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        exercise,
        sets: 2,
        reps: exercise.default_reps,
        duration_seconds: exercise.default_duration_seconds,
        rest_seconds: 30,
      }],
    }));
  };

  const adjustExercise = (key: string, field: 'sets' | 'reps' | 'rest_seconds', amount: number) => {
    setDraft(current => ({
      ...current,
      exercises: current.exercises.map(item => item.key === key ? {
        ...item,
        [field]: Math.max(field === 'rest_seconds' ? 0 : 1, Math.min(
          field === 'sets' ? 10 : field === 'reps' ? 200 : 300,
          item[field] + amount,
        )),
      } : item),
    }));
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.modalScreen, {backgroundColor: t.bg}]}>
        <KeyboardAvoidingView style={styles.modalContent} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalHeader, {borderColor: t.line}]}>
            <Pressable accessibilityLabel="Close routine editor" onPress={onClose}><Ionicons name="close" size={25} color={t.text} /></Pressable>
            <Text style={[styles.modalTitle, {color: t.text}]}>{initial ? 'Edit routine' : 'New routine'}</Text>
            <View style={{width: 28}} />
          </View>
          <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
            <Text style={[styles.fieldLabel, {color: t.muted}]}>ROUTINE NAME</Text>
            <TextInput
              value={draft.name}
              onChangeText={name => setDraft(current => ({...current, name}))}
              placeholder="e.g. Morning movement"
              placeholderTextColor={t.muted}
              maxLength={80}
              style={[styles.field, {backgroundColor: t.soft, borderColor: t.line, color: t.text}]}
            />
            <Text style={[styles.fieldLabel, {color: t.muted}]}>DIFFICULTY</Text>
            <View style={styles.chipRow}>
              {WORKOUT_DIFFICULTIES.map(value => (
                <Chip key={value} label={value} active={draft.difficulty === value}
                  onPress={() => setDraft(current => ({...current, difficulty: value}))} />
              ))}
            </View>
            <Text style={[styles.fieldLabel, {color: t.muted}]}>CATEGORY</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
              {WORKOUT_CATEGORIES.map(value => (
                <Chip key={value} label={value} active={draft.category === value}
                  onPress={() => setDraft(current => ({...current, category: value}))} />
              ))}
            </ScrollView>
            <Text style={[styles.fieldLabel, {color: t.muted}]}>DEFAULT DURATION</Text>
            <View style={styles.chipRow}>
              {WORKOUT_DURATIONS.map(value => (
                <Chip key={value} label={`${value} min`} active={draft.duration_minutes === value}
                  onPress={() => setDraft(current => ({...current, duration_minutes: value}))} />
              ))}
            </View>

            <View style={styles.sectionHeading}>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Routine exercises</Text>
              <Text style={[styles.mutedText, {color: t.muted}]}>{draft.exercises.length}/20</Text>
            </View>
            {draft.exercises.length === 0 ? (
              <Card><Text style={[styles.mutedText, {color: t.muted}]}>Add bodyweight exercises below.</Text></Card>
            ) : null}
            {draft.exercises.map((item, index) => (
              <Card key={item.key} style={styles.draftExercise}>
                <View style={styles.routineHeader}>
                  <Text style={[styles.cardTitle, {color: t.text, flex: 1}]}>{index + 1}. {item.exercise.name}</Text>
                  <Pressable accessibilityLabel={`Remove ${item.exercise.name}`} onPress={() => setDraft(current => ({
                    ...current,
                    exercises: current.exercises.filter(entry => entry.key !== item.key),
                  }))}>
                    <Ionicons name="trash-outline" size={19} color={t.muted} />
                  </Pressable>
                </View>
                <Text style={[styles.mutedText, {color: t.muted}]}>
                  {item.exercise.default_reps === 0 ? `${item.duration_seconds}s timed` : `${item.reps} reps`} · rest {item.rest_seconds}s
                </Text>
                <View style={styles.counterRow}>
                  {([
                    ['sets', item.sets],
                    ...(item.exercise.default_reps === 0 ? [] : [['reps', item.reps] as [string, number]]),
                    ['rest_seconds', item.rest_seconds],
                  ] as [string, number][]).map(([field, value]) => (
                    <View key={field} style={styles.counter}>
                      <Text style={[styles.counterLabel, {color: t.muted}]}>
                        {field === 'rest_seconds' ? 'Rest s' : field}
                      </Text>
                      <View style={styles.counterControls}>
                        <Pressable onPress={() => adjustExercise(item.key, field as 'sets' | 'reps' | 'rest_seconds', -1)} style={[styles.counterButton, {borderColor: t.line}]}>
                          <Ionicons name="remove" size={15} color={t.text} />
                        </Pressable>
                        <Text style={[styles.counterValue, {color: t.text}]}>{value}</Text>
                        <Pressable onPress={() => adjustExercise(item.key, field as 'sets' | 'reps' | 'rest_seconds', 1)} style={[styles.counterButton, {borderColor: t.line}]}>
                          <Ionicons name="add" size={15} color={t.text} />
                        </Pressable>
                      </View>
                    </View>
                  ))}
                </View>
              </Card>
            ))}

            <Text style={[styles.fieldLabel, {color: t.muted}]}>ADD EXERCISES</Text>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Find an exercise"
              placeholderTextColor={t.muted}
              style={[styles.field, {backgroundColor: t.soft, borderColor: t.line, color: t.text}]}
            />
            {available.map(exercise => (
              <View key={exercise.id} style={[styles.exerciseLibraryRow, {borderColor: t.line}]}>
                <View style={{flex: 1, gap: 3}}>
                  <Text style={[styles.exerciseName, {color: t.text}]}>{exercise.name}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>{exercise.category} · {exercise.default_reps || `${exercise.default_duration_seconds}s`}</Text>
                </View>
                <Pressable
                  accessibilityLabel={`Add ${exercise.name}`}
                  disabled={draft.exercises.length >= 20}
                  onPress={() => addExercise(exercise)}
                  style={[styles.addSmall, {backgroundColor: `${PURPLE}22`, opacity: draft.exercises.length >= 20 ? 0.5 : 1}]}
                >
                  <Ionicons name="add" size={20} color={PURPLE} />
                </Pressable>
              </View>
            ))}
            <Card style={styles.safetyCard}>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Safety first</Text>
              <Text style={[styles.mutedText, {color: t.muted}]}>Use a clear, non-slip space, move at your own pace, and stop if you feel pain, dizziness, or unusual shortness of breath.</Text>
            </Card>
          </ScrollView>
          <View style={[styles.modalFooter, {borderColor: t.line}]}>
            <ActionButton
              label={saving ? 'Saving…' : initial ? 'Save changes' : 'Create routine'}
              icon="checkmark"
              disabled={saving}
              onPress={() => onSave(draft)}
            />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

export default function WorkoutPage({
  embedded = false,
  initialRoutineId,
  initialRoutineName,
}: {
  embedded?: boolean;
  initialRoutineId?: string;
  initialRoutineName?: string;
} = {}) {
  const t = useTheme();
  const {background, session} = useAuth();
  const {workspaceOwnerId, canAccess} = useWorkspace();
  const screenBg = background?.kind === 'image' ? 'transparent' : t.bg;
  const userId = workspaceOwnerId;
  const authUserId = session?.user.id ?? null;
  const offline = useNetworkStatus();
  const workoutCacheKey = authUserId && userId ? `smartroom-workouts-v1:${authUserId}:${userId}` : null;
  const workoutsAllowed = canAccess('workouts');
  const [section, setSection] = useState<Section>(
    initialRoutineId?.startsWith('template:') || (!initialRoutineId && !initialRoutineName)
      ? 'discover'
      : 'routines',
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [offlineCatalog, setOfflineCatalog] = useState(false);
  const [actionError, setActionError] = useState('');
  const [library, setLibrary] = useState<Exercise[]>([]);
  const [customRoutines, setCustomRoutines] = useState<WorkoutRoutine[]>([]);
  const [sessions, setSessions] = useState<WorkoutSession[]>([]);
  const [schedules, setSchedules] = useState<WorkoutSchedule[]>([]);
  const [workoutCacheLoadedKey, setWorkoutCacheLoadedKey] = useState<string | null>(null);
  const [difficulty, setDifficulty] = useState<WorkoutDifficulty>('Beginner');
  const [category, setCategory] = useState<WorkoutCategory | 'All'>('All');
  const [duration, setDuration] = useState<number>(10);
  const [search, setSearch] = useState('');
  const [selectedExerciseSlug, setSelectedExerciseSlug] = useState('');
  const [routineEditorVisible, setRoutineEditorVisible] = useState(false);
  const [routineSaving, setRoutineSaving] = useState(false);
  const [editingRoutine, setEditingRoutine] = useState<WorkoutRoutine | null>(null);
  const [routineDraft, setRoutineDraft] = useState<RoutineDraft | null>(null);
  const [scheduleEditorVisible, setScheduleEditorVisible] = useState(false);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft>({
    routineId: '',
    frequency: 'weekly',
    weekdays: [manilaWeekday()],
    time: '18:00',
    notifications: false,
  });
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [playerError, setPlayerError] = useState('');
  const [toast, setToast] = useState('');
  const [cancelVisible, setCancelVisible] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelDetail, setCancelDetail] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const playerRef = useRef<PlayerState | null>(null);
  const transitionRef = useRef(false);
  const finishingRef = useRef(false);
  const restCuePlayer = useAudioPlayer(require('../../../assets/workout-rest-cue.wav'));

  const updatePlayer = useCallback((next: PlayerState | null) => {
    playerRef.current = next;
    setPlayer(next);
  }, []);

  const playRestCue = useCallback(async () => {
    try {
      if (Platform.OS !== 'web') Vibration.vibrate([0, 120, 80, 120]);
      await restCuePlayer.seekTo(0);
      restCuePlayer.play();
    } catch (error) {
      setActionError(`Rest cue unavailable: ${err(error)}`);
    }
  }, [restCuePlayer]);

  useEffect(() => {
    let active = true;
    void setAudioModeAsync({playsInSilentMode: true}).catch(error => {
      if (active) setActionError(`Workout sound setup failed: ${err(error)}`);
    });
    return () => {
      active = false;
    };
  }, []);

  const loadData = useCallback(async () => {
    if (!userId || !workoutsAllowed) {
      setCustomRoutines([]);
      setSessions([]);
      setSchedules([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    let cachedExercises = BUNDLED_EXERCISES;
    let useFreshCache = false;
    try {
      try {
        const cached = parseCachedExerciseCatalog(await AsyncStorage.getItem(EXERCISE_CACHE_KEY));
        if (cached) {
          cachedExercises = cached.exercises;
          useFreshCache = cached.fresh;
        }
      } catch (error) {
        setActionError(`Saved exercise cache could not be read: ${err(error)}`);
      }
      if (offline !== false) {
        const cached = workoutCacheKey ? await AsyncStorage.getItem(workoutCacheKey) : null;
        if (cached) {
          const parsed: unknown = JSON.parse(cached);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Saved workout data is invalid.');
          }
          const snapshot = parsed as Record<string, unknown>;
          setCustomRoutines(Array.isArray(snapshot.routines) ? snapshot.routines as WorkoutRoutine[] : []);
          setSessions(Array.isArray(snapshot.sessions) ? snapshot.sessions as WorkoutSession[] : []);
          setSchedules(Array.isArray(snapshot.schedules) ? snapshot.schedules as WorkoutSchedule[] : []);
          const savedPlayer = snapshot.player;
          if (savedPlayer && typeof savedPlayer === 'object' && 'session' in savedPlayer && 'steps' in savedPlayer
            && Array.isArray(savedPlayer.steps)) {
            const playerState = savedPlayer as PlayerState;
            const remainingSeconds = playerState.endsAt === null
              ? playerState.remainingSeconds
              : Math.max(0, Math.ceil((playerState.endsAt - Date.now()) / 1000));
            updatePlayer({...playerState, paused: true, endsAt: null, remainingSeconds});
          } else {
            updatePlayer(null);
          }
        } else {
          setCustomRoutines([]);
          setSessions([]);
          setSchedules([]);
          updatePlayer(null);
        }
        setLibrary(cachedExercises);
        setOfflineCatalog(true);
        setWorkoutCacheLoadedKey(workoutCacheKey);
        setLoadError('');
        setLoading(false);
        return;
      }
      let exerciseRows = cachedExercises;
      if (!useFreshCache) {
        const exerciseResult = await supabase.from('exercises').select('*').order('category').order('name');
        if (exerciseResult.error) throw exerciseResult.error;
        exerciseRows = (exerciseResult.data ?? []) as Exercise[];
        if (!exerciseRows.length) throw new Error('No exercises are installed. Apply supabase/013.sql and supabase/021.sql.');
        cachedExercises = exerciseRows;
        try {
          await AsyncStorage.setItem(EXERCISE_CACHE_KEY, JSON.stringify({
            version: 1,
            cachedAt: Date.now(),
            exercises: exerciseRows,
          }));
        } catch (error) {
          setActionError(`Exercise library loaded, but offline cache could not be saved: ${err(error)}`);
        }
      }
      setLibrary(exerciseRows);

      const [planResult, sessionResult, scheduleResult] = await Promise.all([
        supabase.from('workout_plans').select('*').eq('owner_id', userId).order('updated_at', {ascending: false}),
        supabase.from('workout_sessions').select('*').eq('owner_id', userId)
          .eq('status', 'completed').order('completed_at', {ascending: false}).range(0, 999),
        supabase.from('workout_schedules').select('*').eq('owner_id', userId)
          .order('next_reminder_at', {ascending: true}),
      ]);
      if (planResult.error) throw planResult.error;
      if (sessionResult.error) throw sessionResult.error;
      if (scheduleResult.error) throw scheduleResult.error;

      const completedSessions = [...(sessionResult.data ?? [])] as WorkoutSession[];
      for (let offset = 1000; completedSessions.length >= offset; offset += 1000) {
        const {data, error} = await supabase.from('workout_sessions').select('*')
          .eq('owner_id', userId).eq('status', 'completed')
          .order('completed_at', {ascending: false}).range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as WorkoutSession[];
        completedSessions.push(...page);
        if (page.length < 1000) break;
      }

      const plans = (planResult.data ?? []) as DbPlan[];
      const planIds = plans.map(plan => plan.id);
      let planExercises: DbPlanExercise[] = [];
      if (planIds.length) {
        const {data, error} = await supabase.from('workout_plan_exercises')
          .select('*').in('plan_id', planIds).order('position');
        if (error) throw error;
        planExercises = (data ?? []) as DbPlanExercise[];
      }

      const exerciseById = new Map(exerciseRows.map(exercise => [exercise.id, exercise]));
      const routines = plans.map(plan => ({
        id: plan.id,
        planId: plan.id,
        name: plan.name,
        description: plan.description,
        difficulty: plan.difficulty,
        category: plan.category,
        duration_minutes: plan.duration_minutes,
        isTemplate: false,
        exercises: planExercises
          .filter(item => item.plan_id === plan.id)
          .sort((a, b) => a.position - b.position)
          .flatMap(item => {
            const exercise = exerciseById.get(item.exercise_id);
            return exercise ? [{
              id: item.id,
              exercise,
              sets: item.sets,
              reps: item.reps,
              duration_seconds: item.duration_seconds,
              rest_seconds: item.rest_seconds,
            }] : [];
          }),
      })) satisfies WorkoutRoutine[];

      setLibrary(exerciseRows);
      setOfflineCatalog(false);
      setCustomRoutines(routines);
      setSessions(completedSessions);
      setSchedules((scheduleResult.data ?? []) as WorkoutSchedule[]);
      setWorkoutCacheLoadedKey(workoutCacheKey);
      setLoadError('');
    } catch (error) {
      setLibrary(cachedExercises);
      setOfflineCatalog(true);
      setLoadError(`Cloud workout data is unavailable. Exercise browsing is available offline; saving routines and tracking progress require a connection. ${err(error)}`);
      try {
        const cached = workoutCacheKey ? await AsyncStorage.getItem(workoutCacheKey) : null;
        if (cached) {
          const parsed: unknown = JSON.parse(cached);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Saved workout data is invalid.');
          }
          const snapshot = parsed as Record<string, unknown>;
          setCustomRoutines(Array.isArray(snapshot.routines) ? snapshot.routines as WorkoutRoutine[] : []);
          setSessions(Array.isArray(snapshot.sessions) ? snapshot.sessions as WorkoutSession[] : []);
          setSchedules(Array.isArray(snapshot.schedules) ? snapshot.schedules as WorkoutSchedule[] : []);
          setWorkoutCacheLoadedKey(workoutCacheKey);
        }
      } catch (cacheError) {
        Alert.alert('Could not restore saved workout data', err(cacheError));
      }
    } finally {
      setLoading(false);
    }
  }, [offline, userId, workoutCacheKey, workoutsAllowed]);

  useEffect(() => {
    if (!workoutCacheKey || workoutCacheLoadedKey !== workoutCacheKey) return;
    AsyncStorage.setItem(workoutCacheKey, JSON.stringify({
      routines: customRoutines,
      sessions,
      schedules,
      player,
    })).catch(error => setActionError(`Saved workout data could not be updated: ${err(error)}`));
  }, [customRoutines, player, schedules, sessions, workoutCacheKey, workoutCacheLoadedKey]);

  useEffect(() => {
    const timer = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(timer);
  }, [loadData]);

  useEffect(() => subscribeOfflineCreateSync(ownerId => {
    if (ownerId === userId) void loadData();
  }), [loadData, userId]);

  const templates = useMemo(() => createTemplateRoutines(library), [library]);
  const allRoutines = useMemo(() => [...templates, ...customRoutines], [customRoutines, templates]);
  const requestedRoutine = useMemo(() => allRoutines.find(routine =>
    (initialRoutineId && routine.id === initialRoutineId)
      || (initialRoutineName && routine.name === initialRoutineName),
  ), [allRoutines, initialRoutineId, initialRoutineName]);
  const visibleTemplates = useMemo(() => templates.filter(routine =>
    routine.difficulty === difficulty
    && (category === 'All' || routine.category === category)
    && (!search.trim() || `${routine.name} ${routine.description} ${routine.exercises.map(item => item.exercise.name).join(' ')}`
      .toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),
  ), [category, difficulty, search, templates]);
  const visibleExercises = useMemo(
    () => filterExercises(library, search, category),
    [category, library, search],
  );

  const finishWorkout = useCallback(async (current: PlayerState) => {
    if (finishingRef.current || !userId) return;
    finishingRef.current = true;
    const endedAt = new Date();
    try {
      const completedSession: WorkoutSession = {
        ...current.session,
        status: 'completed',
        completed_at: endedAt.toISOString(),
        duration_seconds: Math.max(0, Math.floor((endedAt.getTime() - Date.parse(current.session.started_at)) / 1000)),
      };
      const pending = authUserId
        ? await hasPendingWorkoutSessionChanges(authUserId, userId, current.session.id)
        : false;
      if (offline !== false || pending) {
        if (!authUserId) throw new Error('A signed-in workspace is required to save workout progress offline.');
        await enqueueOfflineCreate(authUserId, userId, 'workout_session', completedSession);
      } else {
        const {error} = await supabase.from('workout_sessions').update({
          status: completedSession.status,
          completed_at: completedSession.completed_at,
          duration_seconds: completedSession.duration_seconds,
        }).eq('id', current.session.id).eq('owner_id', userId).select('id').single();
        if (error) throw error;
      }
      setSessions(currentSessions => [completedSession, ...currentSessions.filter(item => item.id !== completedSession.id)]);
      updatePlayer(null);
      setPlayerError('');
      setToast(`${current.session.routine_name} completed`);
      setSection('progress');
      if (offline === false && !pending) await loadData();
    } catch (error) {
      const message = err(error);
      setPlayerError(message);
      updatePlayer({...current, paused: true, endsAt: null});
    } finally {
      finishingRef.current = false;
    }
  }, [authUserId, loadData, offline, updatePlayer, userId]);

  const cancelWorkout = useCallback(async () => {
    const current = playerRef.current;
    if (!current || cancelling || !userId) return;
    const reasonText = cancelReason === 'Other'
      ? (cancelDetail.trim() || 'Other')
      : [cancelReason, cancelDetail.trim()].filter(Boolean).join(': ');
    if (!reasonText) return;
    setCancelling(true);
    const endedAt = new Date();
    const durationSeconds = Math.max(0, Math.floor((endedAt.getTime() - Date.parse(current.session.started_at)) / 1000));
    try {
      const pending = authUserId
        ? await hasPendingWorkoutSessionChanges(authUserId, userId, current.session.id)
        : false;
      if (offline !== false || pending) {
        if (!authUserId) throw new Error('A signed-in workspace is required to save workout progress offline.');
        await enqueueOfflineCreate(authUserId, userId, 'workout_session', {
          ...current.session,
          status: 'abandoned',
          completed_at: null,
          duration_seconds: durationSeconds,
        });
      } else {
        const {error} = await supabase.from('workout_sessions').update({
          status: 'abandoned',
          duration_seconds: durationSeconds,
          cancel_reason: reasonText,
        }).eq('id', current.session.id).eq('owner_id', userId).select('id').single();

        if (error && error.message.includes('cancel_reason')) {
          const fallback = await supabase.from('workout_sessions').update({
            status: 'abandoned',
            duration_seconds: durationSeconds,
          }).eq('id', current.session.id).eq('owner_id', userId).select('id').single();
          if (fallback.error) throw fallback.error;
        } else if (error) {
          throw error;
        }
      }
      setCancelVisible(false);
      setCancelReason('');
      setCancelDetail('');
      updatePlayer(null);
      setPlayerError('');
      setToast(`${current.session.routine_name} cancelled (${reasonText})`);
      if (offline === false && !pending) await loadData();
    } catch (error) {
      setPlayerError(err(error));
    } finally {
      setCancelling(false);
    }
  }, [authUserId, cancelDetail, cancelReason, cancelling, loadData, offline, updatePlayer, userId]);

  const advanceWorkoutStep = useCallback(async (current: PlayerState) => {
    if (current.phase === 'exercise' && userId) {
      const step = current.steps[current.stepIndex];
      const workoutSet = {
        id: step.recordId,
        owner_id: userId,
        session_id: current.session.id,
        exercise_id: step.exercise.id,
        set_number: step.setNumber,
        reps_completed: step.reps,
        duration_seconds: step.workSeconds,
        completed_at: new Date().toISOString(),
      };
      if (offline !== false) {
        if (!authUserId) {
          setPlayerError('A signed-in workspace is required to save workout progress offline.');
          updatePlayer({...current, paused: true, endsAt: null});
          return;
        }
        await enqueueOfflineCreate(authUserId, userId, 'workout_set', workoutSet);
      } else {
        const {error} = await supabase.from('workout_sets')
          .upsert(workoutSet, {onConflict: 'id', ignoreDuplicates: true});
        if (error) {
          setPlayerError(error.message);
          updatePlayer({...current, paused: true, endsAt: null});
          return;
        }
      }
      setPlayerError('');
      if (step.restSeconds > 0) {
        void playRestCue();
        updatePlayer({
          ...current,
          phase: 'rest',
          paused: false,
          remainingSeconds: step.restSeconds,
          endsAt: Date.now() + step.restSeconds * 1000,
        });
        return;
      }
    } else if (current.phase === 'rest') {
      const step = current.steps[current.stepIndex];
      if (step.restSeconds <= 0) {
        const nextStep = current.steps[current.stepIndex + 1];
        if (!nextStep) {
          await finishWorkout(current);
          return;
        }
        const repBased = nextStep.reps > 0;
        updatePlayer({
          ...current,
          stepIndex: current.stepIndex + 1,
          phase: 'exercise',
          paused: false,
          remainingSeconds: repBased ? 0 : nextStep.workSeconds,
          endsAt: repBased ? null : Date.now() + nextStep.workSeconds * 1000,
        });
        return;
      }
    }

    const nextIndex = current.stepIndex + 1;
    if (nextIndex >= current.steps.length) {
      await finishWorkout(current);
      return;
    }
    const nextStep = current.steps[nextIndex];
    const repBased = nextStep.reps > 0;
    updatePlayer({
      ...current,
      stepIndex: nextIndex,
      phase: 'exercise',
      paused: false,
      remainingSeconds: repBased ? 0 : nextStep.workSeconds,
      endsAt: repBased ? null : Date.now() + nextStep.workSeconds * 1000,
    });
  }, [authUserId, finishWorkout, offline, playRestCue, updatePlayer, userId]);

  useEffect(() => {
    if (!player || player.paused || player.endsAt === null) return;
    const timer = setInterval(() => {
      const current = playerRef.current;
      if (!current || current.paused || current.endsAt === null) return;
      const remaining = Math.max(0, Math.ceil((current.endsAt - Date.now()) / 1000));
      if (remaining !== current.remainingSeconds) updatePlayer({...current, remainingSeconds: remaining});
      if (remaining === 0 && !transitionRef.current) {
        transitionRef.current = true;
        setTransitioning(true);
        void advanceWorkoutStep(current).catch(error => {
          setPlayerError(err(error));
          const latest = playerRef.current;
          if (latest) updatePlayer({...latest, paused: true, endsAt: null});
        }).finally(() => {
          transitionRef.current = false;
          setTransitioning(false);
        });
      }
    }, 250);
    return () => clearInterval(timer);
  }, [advanceWorkoutStep, player, updatePlayer]);

  const startWorkout = async (routine: WorkoutRoutine) => {
    if (!userId) return;
    if (routine.exercises.some(item => item.exercise.id.startsWith('offline:'))) {
      Alert.alert('Connect to start this workout', 'This routine uses exercises that are not synced yet. Connect to the internet before starting it.');
      return;
    }
    const steps = buildWorkoutSteps(routine, duration, library)
      .map(step => ({...step, recordId: createOfflineId()}));
    if (!steps.length) {
      Alert.alert('Routine has no exercises', 'Edit this routine and add at least one exercise before starting.');
      return;
    }
    try {
      let workoutSession: WorkoutSession;
      if (offline !== false) {
        if (!authUserId) throw new Error('A signed-in workspace is required to start a workout offline.');
        workoutSession = {
          id: createOfflineId(),
          owner_id: userId,
          plan_id: routine.planId,
          routine_name: routine.name,
          difficulty: routine.difficulty,
          planned_duration_minutes: duration,
          status: 'in_progress',
          started_at: new Date().toISOString(),
          completed_at: null,
          duration_seconds: 0,
        };
        await enqueueOfflineCreate(authUserId, userId, 'workout_session', workoutSession);
      } else {
        const {data, error} = await supabase.from('workout_sessions').insert({
          owner_id: userId,
          plan_id: routine.planId,
          routine_name: routine.name,
          difficulty: routine.difficulty,
          planned_duration_minutes: duration,
        }).select('*').single();
        if (error) throw error;
        workoutSession = data as WorkoutSession;
      }
      const firstStep = steps[0];
      const repBased = firstStep.reps > 0;
      setPlayerError('');
      updatePlayer({
        session: workoutSession,
        routine,
        steps,
        stepIndex: 0,
        phase: 'exercise',
        paused: false,
        remainingSeconds: repBased ? 0 : firstStep.workSeconds,
        endsAt: repBased ? null : deadlineAfter(firstStep.workSeconds),
      });
    } catch (error) {
      Alert.alert('Could not start workout', err(error));
    }
  };

  const skipWorkoutStep = async () => {
    const current = playerRef.current;
    if (!current || transitionRef.current) return;
    transitionRef.current = true;
    setTransitioning(true);
    try {
      const nextIndex = current.stepIndex + 1;
      if (nextIndex >= current.steps.length) {
        await finishWorkout(current);
        return;
      }
      const nextStep = current.steps[nextIndex];
      const repBased = nextStep.reps > 0;
      updatePlayer({
        ...current,
        stepIndex: nextIndex,
        phase: 'exercise',
        paused: false,
        remainingSeconds: repBased ? 0 : nextStep.workSeconds,
        endsAt: repBased ? null : Date.now() + nextStep.workSeconds * 1000,
      });
    } catch (error) {
      setPlayerError(err(error));
    } finally {
      transitionRef.current = false;
      setTransitioning(false);
    }
  };

  const pauseWorkout = () => {
    const current = playerRef.current;
    if (!current) return;
    const remaining = current.endsAt === null
      ? current.remainingSeconds
      : Math.max(0, Math.ceil((current.endsAt - Date.now()) / 1000));
    updatePlayer({...current, paused: true, endsAt: null, remainingSeconds: remaining});
  };

  const resumeWorkout = () => {
    const current = playerRef.current;
    if (!current) return;
    const step = current.steps[current.stepIndex];
    const repBased = current.phase === 'exercise' && Boolean(step && step.reps > 0);
    updatePlayer({
      ...current,
      paused: false,
      endsAt: repBased ? null : Date.now() + current.remainingSeconds * 1000,
    });
  };

  const openRoutineEditor = (routine?: WorkoutRoutine, exerciseToAdd?: Exercise) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Routine changes are only available while online. You can still add a workout session.');
      return;
    }
    setEditingRoutine(routine ?? null);
    setRoutineDraft(routine ? {
      name: routine.name,
      difficulty: routine.difficulty,
      category: routine.category,
      duration_minutes: routine.duration_minutes,
      exercises: routine.exercises.map((item, index) => ({
        ...item,
        key: item.id ?? `${routine.id}-${index}`,
      })),
    } : {
      name: '',
      difficulty: 'Beginner',
      category: exerciseToAdd?.category ?? 'Full Body',
      duration_minutes: 10,
      exercises: exerciseToAdd ? [{
        key: `${Date.now()}-${exerciseToAdd.slug}`,
        exercise: exerciseToAdd,
        sets: 2,
        reps: exerciseToAdd.default_reps,
        duration_seconds: exerciseToAdd.default_duration_seconds,
        rest_seconds: 30,
      }] : [],
    });
    setRoutineEditorVisible(true);
  };

  const saveRoutine = async (draft: RoutineDraft) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Routine changes are only available while online.');
      return;
    }
    if (!userId) return;
    if (!draft.name.trim()) {
      Alert.alert('Name your routine', 'Enter a name before saving.');
      return;
    }
    if (!draft.exercises.length) {
      Alert.alert('Add an exercise', 'A routine needs at least one exercise.');
      return;
    }
    setRoutineSaving(true);
    try {
      const {error} = await supabase.rpc('save_workout_plan_for_workspace', {
        p_owner_id: userId,
        p_plan_id: editingRoutine?.planId ?? null,
        p_name: draft.name.trim(),
        p_description: 'Custom bodyweight routine.',
        p_difficulty: draft.difficulty,
        p_category: draft.category,
        p_duration_minutes: draft.duration_minutes,
        p_exercises: draft.exercises.map(item => ({
          exercise_id: item.exercise.id,
          sets: item.sets,
          reps: item.reps,
          duration_seconds: item.duration_seconds,
          rest_seconds: item.rest_seconds,
        })),
      });
      if (error) throw error;
      setRoutineEditorVisible(false);
      setSection('routines');
      await loadData();
    } catch (error) {
      Alert.alert('Could not save routine', err(error));
    } finally {
      setRoutineSaving(false);
    }
  };

  const deleteRoutine = (routine: WorkoutRoutine) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Deleting routines is only available while online.');
      return;
    }
    Alert.alert('Delete routine?', `“${routine.name}” will be deleted. Workout history will remain.`, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Delete', style: 'destructive', onPress: () => {
        void (async () => {
          const {error} = await supabase.from('workout_plans').delete()
            .eq('id', routine.id).eq('owner_id', userId);
          if (error) {
            Alert.alert('Could not delete routine', error.message);
            return;
          }
          await loadData();
        })();
      }},
    ]);
  };

  const openScheduleEditor = () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Workout schedule changes are only available while online.');
      return;
    }
    setScheduleDraft({
      routineId: allRoutines[0]?.id ?? '',
      frequency: 'weekly',
      weekdays: [manilaWeekday()],
      time: '18:00',
      notifications: false,
    });
    setScheduleEditorVisible(true);
  };

  const saveSchedule = async () => {
    if (offline !== false) {
      Alert.alert('Offline', 'Workout schedule changes are only available while online.');
      return;
    }
    if (!userId) return;
    const routine = allRoutines.find(item => item.id === scheduleDraft.routineId);
    if (!routine) {
      Alert.alert('Choose a routine', 'Select a routine to schedule.');
      return;
    }
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(scheduleDraft.time)) {
      Alert.alert('Check the time', 'Enter time in 24-hour HH:MM format.');
      return;
    }
    const timezone = 'Asia/Manila';
    const selectedDays = scheduleDraft.frequency === 'daily'
      ? [null]
      : (scheduleDraft.weekdays.length ? scheduleDraft.weekdays : [manilaWeekday()]);
    setScheduleSaving(true);
    try {
      const rows = selectedDays.map(day => {
        const nextReminder = nextScheduledWorkoutStart(
          scheduleDraft.frequency,
          day,
          `${scheduleDraft.time}:00`,
          timezone,
        );
        return {
          owner_id: userId,
          plan_id: routine.planId,
          routine_name: routine.name,
          frequency: scheduleDraft.frequency,
          weekday: day,
          scheduled_time: `${scheduleDraft.time}:00`,
          timezone,
          reminder_enabled: true,
          reminder_offset_minutes: 0,
          browser_notifications: false,
          next_reminder_at: nextReminder.toISOString(),
        };
      });
      const {error} = await supabase.from('workout_schedules').insert(rows);
      if (error) throw error;
      setScheduleEditorVisible(false);
      await loadData();
    } catch (error) {
      Alert.alert('Could not save schedule', err(error));
    } finally {
      setScheduleSaving(false);
    }
  };

  const toggleSchedule = async (schedule: WorkoutSchedule) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Workout schedule changes are only available while online.');
      return;
    }
    const enabled = !schedule.enabled;
    const nextReminder = enabled
      ? nextScheduledWorkoutStart(
        schedule.frequency,
        schedule.weekday,
        schedule.scheduled_time,
        schedule.timezone || 'Asia/Manila',
      )
      : null;
    const {error} = await supabase.from('workout_schedules')
      .update({
        enabled,
        ...(nextReminder ? {next_reminder_at: nextReminder.toISOString()} : {}),
      })
      .eq('id', schedule.id).eq('owner_id', userId);
    if (error) {
      Alert.alert('Could not update schedule', error.message);
      return;
    }
    setSchedules(current => current.map(item => item.id === schedule.id ? {
      ...item,
      enabled,
      ...(nextReminder ? {next_reminder_at: nextReminder.toISOString()} : {}),
    } : item));
  };

  const deleteSchedule = (schedule: WorkoutSchedule) => {
    if (offline !== false) {
      Alert.alert('Offline', 'Deleting workout schedules is only available while online.');
      return;
    }
    Alert.alert('Delete schedule?', `Remove the ${schedule.routine_name} reminder?`, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Delete', style: 'destructive', onPress: () => {
        void (async () => {
          const {error} = await supabase.from('workout_schedules').delete()
            .eq('id', schedule.id).eq('owner_id', userId);
          if (error) Alert.alert('Could not delete schedule', error.message);
          else setSchedules(current => current.filter(item => item.id !== schedule.id));
        })();
      }},
    ]);
  };

  const weekData = useMemo(() => {
    const days = Array.from({length: 7}, (_, index) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (6 - index));
      const key = localDateKey(date);
      const minutes = sessions.reduce((total, item) => {
        if (!item.completed_at || localDateKey(new Date(item.completed_at)) !== key) return total;
        return total + item.duration_seconds / 60;
      }, 0);
      return {date, minutes};
    });
    return {days, max: Math.max(1, ...days.map(day => day.minutes))};
  }, [sessions]);
  const totalMinutes = Math.round(sessions.reduce((total, item) => total + item.duration_seconds, 0) / 60);
  const streak = calculateWorkoutStreak(sessions.map(item => item.completed_at).filter((value): value is string => !!value));

  const startSelected = (routine: WorkoutRoutine) => {
    void startWorkout(routine);
  };
  if (!workoutsAllowed) {
    return (
      <View style={[styles.screen, {backgroundColor: screenBg, flex: 1, justifyContent: 'center', padding: 24}]}>
        <Text style={{color: t.text, fontSize: 18, fontWeight: '700'}}>Workouts access is disabled</Text>
        <Text style={[styles.mutedText, {color: t.muted, marginTop: 8}]}>
          Ask the workspace owner to enable this module for your account.
        </Text>
      </View>
    );
  }
  const currentStep = player?.steps[player.stepIndex];
  const workoutProgress = player
    ? Math.min(100, Math.round(((player.stepIndex + (player.phase === 'rest' ? 1 : 0)) / player.steps.length) * 100))
    : 0;

  const pageContent = (
    <>
      <View style={styles.page}>
        {!embedded ? (
          <View style={styles.pageHeader}>
            <View style={{flex: 1}}>
              <Text style={[styles.eyebrow, {color: t.accent}]}>SMARTROOM · MOVE AT HOME</Text>
              <Text style={[styles.pageTitle, {color: t.text}]}>Workout</Text>
            </View>
            <Pressable accessibilityLabel="Refresh workout dashboard" onPress={() => void loadData()} style={[styles.iconButton, {borderColor: t.line}]}>
              <Ionicons name="refresh" size={20} color={t.text} />
            </Pressable>
          </View>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.sectionTabsScroll} contentContainerStyle={styles.sectionTabs}>
          {SECTION_LABELS.map(item => (
            <Chip key={item.id} label={item.label} active={section === item.id} onPress={() => setSection(item.id)} />
          ))}
        </ScrollView>

        {loadError && offline !== true ? (
          <Card style={styles.errorCard}>
            <Text style={{color: t.bad, fontWeight: '700'}}>
              {offlineCatalog ? 'Offline exercise library' : 'Workout data could not be loaded'}
            </Text>
            <Text style={[styles.mutedText, {color: t.muted}]}>{loadError}</Text>
            {!offlineCatalog ? <Text style={[styles.mutedText, {color: t.muted}]}>Apply supabase/013.sql and supabase/021.sql in your Supabase project, then retry.</Text> : null}
            <ActionButton label="Retry" icon="refresh" secondary onPress={() => void loadData()} />
          </Card>
        ) : null}
        {actionError && offline !== true ? (
          <Pressable onPress={() => setActionError('')} style={[styles.notice, {backgroundColor: `${PURPLE}18`, borderColor: `${PURPLE}55`}]}>
            <Text style={{color: t.text, flex: 1}}>{actionError}</Text>
            <Ionicons name="close" size={18} color={t.muted} />
          </Pressable>
        ) : null}
        {toast ? (
          <Pressable onPress={() => setToast('')} style={[styles.notice, {backgroundColor: `${PURPLE}18`, borderColor: `${PURPLE}55`}]}>
            <Text style={{color: t.text, flex: 1}}>{toast}</Text>
            <Ionicons name="close" size={18} color={t.muted} />
          </Pressable>
        ) : null}

        <ScrollView style={styles.pageScroll} contentContainerStyle={styles.pageContent} keyboardShouldPersistTaps="handled">
          {loading ? <ActivityIndicator color={PURPLE} style={{marginTop: 28}} /> : null}
          {!loading && (initialRoutineId || initialRoutineName) ? (
            <Card>
              <Text style={[styles.cardTitle, {color: t.text}]}>Scheduled workout</Text>
              {requestedRoutine ? (
                <RoutineCard
                  routine={{...requestedRoutine, duration_minutes: duration}}
                  onStart={() => startSelected(requestedRoutine)}
                />
              ) : (
                <Text style={[styles.mutedText, {color: t.muted}]}>
                  {initialRoutineName ?? 'This routine'} is not available in your current workout library.
                </Text>
              )}
            </Card>
          ) : null}
          {!loading && (!loadError || offlineCatalog) && section === 'discover' ? (
            <>
              <Card style={styles.introCard}>
                <View style={styles.introIcon}><Ionicons name="fitness" color="#FFFFFF" size={26} /></View>
                <View style={{flex: 1, gap: 4}}>
                  <Text style={[styles.cardTitle, {color: t.text}]}>Your space is your gym</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Bodyweight sessions with clear cues, rest timers, and beginner-friendly options.</Text>
                </View>
              </Card>
              <TextInput
                value={search}
                onChangeText={value => {
                  setSearch(value);
                  setSelectedExerciseSlug('');
                }}
                placeholder="Search exercises or muscles"
                placeholderTextColor={t.muted}
                accessibilityLabel="Search workouts and exercises"
                style={[styles.searchField, {backgroundColor: t.soft, borderColor: t.line, color: t.text}]}
              />
              <Text style={[styles.sectionTitle, {color: t.text}]}>Choose your level</Text>
              <View style={styles.chipRow}>
                {WORKOUT_DIFFICULTIES.map(value => <Chip key={value} label={value} active={difficulty === value} onPress={() => setDifficulty(value)} />)}
              </View>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Session length</Text>
              <View style={styles.chipRow}>
                {WORKOUT_DURATIONS.map(value => <Chip key={value} label={`${value} min`} active={duration === value} onPress={() => setDuration(value)} />)}
              </View>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Workout category</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                <Chip label="All" active={category === 'All'} onPress={() => setCategory('All')} />
                {WORKOUT_CATEGORIES.map(value => <Chip key={value} label={value} active={category === value} onPress={() => {
                  setCategory(value);
                  setSelectedExerciseSlug('');
                }} />)}
              </ScrollView>
              {visibleTemplates.length === 0 ? (
                <Card><Text style={[styles.mutedText, {color: t.muted}]}>No routines match these filters.</Text></Card>
              ) : visibleTemplates.map(routine => (
                <RoutineCard key={routine.id} routine={{...routine, duration_minutes: duration}} onStart={() => startSelected(routine)} />
              ))}
              <View style={styles.sectionHeading}>
                <View style={{flex: 1, gap: 3}}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Exercise library</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Tap an exercise for its animated movement guide.</Text>
                </View>
                <Text style={[styles.mutedText, {color: t.muted}]}>{visibleExercises.length}</Text>
              </View>
              {visibleExercises.length === 0 ? (
                <Card><Text style={[styles.mutedText, {color: t.muted}]}>No exercises match these filters.</Text></Card>
              ) : visibleExercises.map(exercise => {
                const expanded = selectedExerciseSlug === exercise.slug;
                return (
                  <Card key={exercise.slug} style={styles.libraryCard}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{expanded}}
                      onPress={() => setSelectedExerciseSlug(expanded ? '' : exercise.slug)}
                      style={styles.libraryHeading}
                    >
                      <View style={{flex: 1, gap: 3}}>
                        <Text style={[styles.exerciseName, {color: t.text}]}>{exercise.name}</Text>
                        <Text style={[styles.mutedText, {color: t.muted}]}>
                          {exercise.category} · {(exercise.primary_muscles ?? []).join(', ') || 'Bodyweight'}
                        </Text>
                      </View>
                      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={19} color={t.muted} />
                    </Pressable>
                    {expanded ? (
                      <>
                        <WorkoutDemo exercise={exercise} />
                        <Text style={[styles.mutedText, {color: t.text}]}>{exercise.instructions}</Text>
                        <Text style={[styles.mutedText, {color: t.muted}]}>
                          Equipment: {exercise.equipment?.length ? exercise.equipment.join(', ') : 'None'}
                        </Text>
                        <Text style={[styles.safetyText, {color: t.warn}]}>Safety: {exercise.safety_instructions}</Text>
                        {!offlineCatalog ? (
                          <ActionButton label="Add to custom routine" icon="add"
                            onPress={() => openRoutineEditor(undefined, exercise)} />
                        ) : (
                          <Text style={[styles.mutedText, {color: t.muted}]}>Connect to add this exercise to a saved routine.</Text>
                        )}
                      </>
                    ) : null}
                  </Card>
                );
              })}
              <Card style={styles.safetyCard}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>Move safely</Text>
                <Text style={[styles.mutedText, {color: t.muted}]}>Warm up gently, use a clear non-slip space, and choose the easier modification when needed. Stop for pain, dizziness, or unusual shortness of breath.</Text>
              </Card>
            </>
          ) : null}

          {!loading && !loadError && section === 'routines' ? (
            <>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Workout length</Text>
              <View style={styles.chipRow}>
                {WORKOUT_DURATIONS.map(value => <Chip key={value} label={`${value} min`} active={duration === value} onPress={() => setDuration(value)} />)}
              </View>
              <View style={styles.sectionHeading}>
                <View style={{flex: 1, gap: 3}}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Your custom routines</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>Build and save a bodyweight circuit.</Text>
                </View>
                <ActionButton label="Create" icon="add" onPress={() => openRoutineEditor()} />
              </View>
              {customRoutines.length === 0 ? (
                <Card style={styles.emptyState}>
                  <Ionicons name="list-outline" size={30} color={PURPLE} />
                  <Text style={[styles.cardTitle, {color: t.text}]}>No custom routines yet</Text>
                  <Text style={[styles.mutedText, {color: t.muted, textAlign: 'center'}]}>Add exercises from the local library and save your own plan.</Text>
                  <ActionButton label="Create a routine" icon="add" onPress={() => openRoutineEditor()} />
                </Card>
              ) : customRoutines.map(routine => (
                <RoutineCard
                  key={routine.id}
                  routine={{...routine, duration_minutes: duration}}
                  onStart={() => startSelected(routine)}
                  onEdit={() => openRoutineEditor(routine)}
                  onDelete={() => deleteRoutine(routine)}
                />
              ))}
            </>
          ) : null}

          {!loading && !loadError && section === 'progress' ? (
            <>
              <View style={styles.statsGrid}>
                <Card style={styles.statCard}>
                  <Text style={[styles.statValue, {color: PURPLE}]}>{sessions.length}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>completed workouts</Text>
                </Card>
                <Card style={styles.statCard}>
                  <Text style={[styles.statValue, {color: PURPLE}]}>{totalMinutes}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>total minutes</Text>
                </Card>
                <Card style={styles.statCard}>
                  <Text style={[styles.statValue, {color: PURPLE}]}>{streak}</Text>
                  <Text style={[styles.mutedText, {color: t.muted}]}>day streak</Text>
                </Card>
              </View>
              <Card>
                <Text style={[styles.sectionTitle, {color: t.text}]}>Minutes · last 7 days</Text>
                <View style={styles.chart}>
                  {weekData.days.map(day => (
                    <View key={localDateKey(day.date)} style={styles.chartColumn}>
                      <Text style={[styles.chartMinutes, {color: t.muted}]}>{day.minutes ? Math.round(day.minutes) : ''}</Text>
                      <View style={[styles.chartBarTrack, {backgroundColor: t.soft}]}>
                        <View style={[styles.chartBar, {
                          height: day.minutes ? Math.max(5, (day.minutes / weekData.max) * 112) : 3,
                          backgroundColor: day.minutes ? PURPLE : t.line,
                        }]} />
                      </View>
                      <Text style={[styles.chartDay, {color: t.muted}]}>{day.date.toLocaleDateString(undefined, {weekday: 'short'})}</Text>
                    </View>
                  ))}
                </View>
              </Card>
              <Text style={[styles.sectionTitle, {color: t.text}]}>Workout history</Text>
              {sessions.length === 0 ? (
                <Card style={styles.emptyState}>
                  <Ionicons name="time-outline" size={30} color={PURPLE} />
                  <Text style={[styles.cardTitle, {color: t.text}]}>No completed workouts yet</Text>
                  <Text style={[styles.mutedText, {color: t.muted, textAlign: 'center'}]}>Completed sessions will appear here. No sample history is included.</Text>
                </Card>
              ) : sessions.slice(0, 30).map(item => (
                <Card key={item.id} style={styles.historyRow}>
                  <View style={styles.introIcon}><Ionicons name="checkmark" color="#FFFFFF" size={20} /></View>
                  <View style={{flex: 1, gap: 3}}>
                    <Text style={[styles.exerciseName, {color: t.text}]}>{item.routine_name}</Text>
                    <Text style={[styles.mutedText, {color: t.muted}]}>
                      {new Date(item.completed_at ?? item.started_at).toLocaleString()} · {item.difficulty}
                    </Text>
                  </View>
                  <Text style={{color: PURPLE, fontWeight: '700'}}>{Math.max(1, Math.round(item.duration_seconds / 60))} min</Text>
                </Card>
              ))}
            </>
          ) : null}

          {!loading && !loadError && section === 'schedule' ? (
            <>
              <View style={styles.sectionHeading}>
                <View style={{flex: 1}}>
                  <Text style={[styles.sectionTitle, {color: t.text}]}>Your schedule</Text>
                </View>
                <ActionButton label="Add" icon="add" onPress={openScheduleEditor} disabled={!allRoutines.length} />
              </View>
              {schedules.length === 0 ? (
                <Card style={styles.emptyState}>
                  <Ionicons name="calendar-outline" size={30} color={t.accent} />
                  <Text style={[styles.cardTitle, {color: t.text}]}>No workout schedules</Text>
                  <Text style={[styles.mutedText, {color: t.muted, textAlign: 'center'}]}>Choose a routine and pick a day and time.</Text>
                </Card>
              ) : schedules.map(schedule => (
                <Card key={schedule.id}>
                  <View style={styles.routineHeader}>
                    <View style={{flex: 1, gap: 4}}>
                      <Text style={[styles.cardTitle, {color: t.text}]}>{schedule.routine_name}</Text>
                      <Text style={[styles.mutedText, {color: t.muted}]}>
                        {schedule.frequency === 'daily' ? 'Daily' : WEEKDAYS[schedule.weekday ?? 0]}
                        {' · '}{localTimeLabel(schedule.scheduled_time)}
                      </Text>
                      <Text style={[styles.mutedText, {color: t.muted}]}>
                        Next: {formatManilaDate(schedule.next_reminder_at)} · {formatManilaClock(schedule.next_reminder_at)}
                      </Text>
                    </View>
                    <Switch
                      value={schedule.enabled}
                      onValueChange={() => void toggleSchedule(schedule)}
                      trackColor={{false: t.line, true: withAlpha(t.accent, 0.5)}}
                      thumbColor={schedule.enabled ? t.accent : t.muted}
                    />
                    <Pressable accessibilityLabel="Delete workout schedule" onPress={() => deleteSchedule(schedule)}>
                      <Ionicons name="trash-outline" size={19} color={t.muted} />
                    </Pressable>
                  </View>
                </Card>
              ))}
            </>
          ) : null}
        </ScrollView>
      </View>

      {routineEditorVisible ? (
        <RoutineEditor
          visible
          initial={routineDraft}
          exercises={library}
          saving={routineSaving}
          onClose={() => setRoutineEditorVisible(false)}
          onSave={draft => void saveRoutine(draft)}
        />
      ) : null}

      <Modal visible={scheduleEditorVisible} animationType="slide" onRequestClose={() => setScheduleEditorVisible(false)}>
        <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.modalScreen, {backgroundColor: t.bg}]}>
          <View style={styles.modalContent}>
            <View style={[styles.modalHeader, {borderColor: t.line}]}>
              <Pressable accessibilityLabel="Close schedule editor" onPress={() => setScheduleEditorVisible(false)}>
                <Ionicons name="close" size={25} color={t.text} />
              </Pressable>
              <Text style={[styles.modalTitle, {color: t.text}]}>Schedule workout</Text>
              <View style={{width: 28}} />
            </View>
            <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
              <Text style={[styles.fieldLabel, {color: t.muted}]}>ROUTINE</Text>
              <View style={styles.scheduleRoutineList}>
                {allRoutines.map(routine => (
                  <Chip key={routine.id} label={routine.name} active={scheduleDraft.routineId === routine.id}
                    onPress={() => setScheduleDraft(current => ({...current, routineId: routine.id}))} />
                ))}
              </View>
              <Text style={[styles.fieldLabel, {color: t.muted}]}>DAYS OF WEEK (SELECT MULTIPLE)</Text>
              <View style={styles.chipRow}>
                {WEEKDAYS.map((day, index) => {
                  const selected = scheduleDraft.frequency === 'weekly' && scheduleDraft.weekdays.includes(index);
                  return (
                    <Chip
                      key={day}
                      label={day.slice(0, 3)}
                      active={selected}
                      onPress={() => setScheduleDraft(current => {
                        if (current.frequency === 'daily') {
                          return {...current, frequency: 'weekly', weekdays: [index]};
                        }
                        const exists = current.weekdays.includes(index);
                        const next = exists
                          ? current.weekdays.filter(d => d !== index)
                          : [...current.weekdays, index].sort((a, b) => a - b);
                        return {...current, weekdays: next.length ? next : [index]};
                      })}
                    />
                  );
                })}
                <Chip
                  label="Every day"
                  active={scheduleDraft.frequency === 'daily'}
                  onPress={() => setScheduleDraft(current => ({...current, frequency: 'daily'}))}
                />
              </View>
              <Text style={[styles.fieldLabel, {color: t.muted}]}>TIME (ASIA/MANILA)</Text>
              <ScrollTimePicker
                value={scheduleDraft.time}
                onChange={time => setScheduleDraft(current => ({...current, time}))}
              />
            </ScrollView>
            <View style={[styles.modalFooter, {borderColor: t.line}]}>
              <ActionButton label={scheduleSaving ? 'Saving…' : 'Save schedule'} icon="checkmark"
                disabled={scheduleSaving} onPress={() => void saveSchedule()} />
            </View>
          </View>
        </SafeAreaView>
      </Modal>

      <Modal visible={player !== null} animationType="slide" onRequestClose={pauseWorkout}>
        <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.playerScreen, {backgroundColor: t.bg}]}>
          {player && currentStep ? (
            <View style={styles.playerContent}>
              <View style={[styles.playerHeader, {borderColor: t.line}]}>
                <Pressable accessibilityLabel="Pause workout" onPress={pauseWorkout} hitSlop={10}>
                  <Ionicons name="chevron-down" size={25} color={t.text} />
                </Pressable>
                <Text style={[styles.mutedText, {color: t.muted, flex: 1, textAlign: 'center'}]}>
                  {player.session.routine_name} · {player.stepIndex + 1}/{player.steps.length}
                </Text>
                <Pressable
                  accessibilityLabel="Cancel workout"
                  onPress={() => {
                    pauseWorkout();
                    setCancelReason('');
                    setCancelDetail('');
                    setCancelVisible(true);
                  }}
                >
                  <Text style={{color: t.bad, fontWeight: '700'}}>Cancel</Text>
                </Pressable>
              </View>
              <View accessibilityLabel={`Workout progress ${workoutProgress}%`} style={[styles.progressTrack, {backgroundColor: t.soft}]}>
                <View style={[styles.progressBar, {width: `${workoutProgress}%`, backgroundColor: t.accent}]} />
              </View>
              <ScrollView contentContainerStyle={styles.playerScroll}>
                <View style={[styles.phasePill, {backgroundColor: withAlpha(t.accent, 0.16)}]}>
                  <Text style={{color: t.accent, fontWeight: '800', letterSpacing: 1}}>
                    {player.phase === 'rest' ? 'REST' : currentStep.isWarmup ? 'WARM-UP' : 'WORK'}
                  </Text>
                </View>
                <Text style={[styles.playerExerciseName, {color: t.text}]}>
                  {player.phase === 'rest' ? 'Take a breather' : currentStep.exercise.name}
                </Text>
                {player.phase === 'exercise' && currentStep.exercise.primary_muscles?.length ? (
                  <Text style={[styles.playerSet, {color: t.muted}]}>
                    Targets: {currentStep.exercise.primary_muscles.join(', ')}
                  </Text>
                ) : null}
                <Text style={[styles.playerSet, {color: t.muted}]}>
                  {player.phase === 'rest'
                    ? `Next: ${player.steps[player.stepIndex + 1]?.exercise.name ?? 'Finish'}`
                    : currentStep.isWarmup
                      ? 'Warm-up · 30 seconds'
                      : `Set ${currentStep.setNumber} of ${currentStep.setCount}${currentStep.reps ? ` · ${currentStep.reps} reps` : ''}`}
                </Text>
                {player.phase === 'exercise' ? <WorkoutDemo exercise={currentStep.exercise} large /> : null}
                {player.phase === 'exercise' && currentStep.reps > 0 ? (
                  <Text style={[styles.timerText, {color: t.accent}]}>{currentStep.reps} reps</Text>
                ) : (
                  <Text style={[styles.timerText, {color: t.accent}]}>{formatWorkoutTime(player.remainingSeconds)}</Text>
                )}
                {player.phase === 'exercise' ? (
                  <Card style={styles.instructionCard}>
                    <Text style={[styles.instructions, {color: t.text}]}>{currentStep.exercise.instructions}</Text>
                    <Text style={[styles.mutedText, {color: t.muted}]}>Beginner option: {currentStep.exercise.beginner_modification}</Text>
                    <Text style={[styles.safetyText, {color: t.warn}]}>Safety: {currentStep.exercise.safety_instructions}</Text>
                  </Card>
                ) : (
                  <Text style={[styles.mutedText, {color: t.muted, textAlign: 'center'}]}>Breathe slowly and get ready for your next set.</Text>
                )}
                {playerError && offline !== true ? (
                  <Card style={styles.errorCard}>
                    <Text style={{color: t.bad}}>Workout progress could not be saved: {playerError}</Text>
                    <Text style={[styles.mutedText, {color: t.muted}]}>Retry the step or finish after checking your connection.</Text>
                  </Card>
                ) : null}
              </ScrollView>
              <View style={styles.playerControls}>
                {player.phase === 'exercise' && currentStep.reps > 0 ? (
                  <ActionButton
                    label="Next"
                    icon="arrow-forward"
                    disabled={transitioning}
                    onPress={() => {
                      if (transitionRef.current) return;
                      transitionRef.current = true;
                      setTransitioning(true);
                      void advanceWorkoutStep(player)
                        .catch(error => setPlayerError(err(error)))
                        .finally(() => {
                          transitionRef.current = false;
                          setTransitioning(false);
                        });
                    }}
                  />
                ) : (
                  <>
                    {player.paused ? (
                      <ActionButton label="Resume" icon="play" onPress={resumeWorkout} />
                    ) : (
                      <ActionButton label="Pause" icon="pause" secondary onPress={pauseWorkout} />
                    )}
                    <ActionButton label="Skip" icon="play-skip-forward" onPress={() => void skipWorkoutStep()} disabled={transitioning} />
                  </>
                )}
              </View>
            </View>
          ) : null}
        </SafeAreaView>
      </Modal>

      <Modal visible={cancelVisible} transparent animationType="fade" onRequestClose={() => setCancelVisible(false)}>
        <View style={styles.cancelBackdrop}>
          <View style={[styles.cancelCard, cardSurfaceStyle(t, 18), {backgroundColor: t.soft}]}>
            <Text style={[styles.cardTitle, {color: t.text}]}>Cancel workout?</Text>
            <Text style={[styles.mutedText, {color: t.muted}]}>
              Are you sure you want to stop? Please select or enter your reason.
            </Text>
            <View style={styles.chipRow}>
              {(['Too tired', 'Out of time', 'Too difficult', 'Discomfort / pain', 'Other'] as const).map(reason => (
                <Chip
                  key={reason}
                  label={reason}
                  active={cancelReason === reason}
                  onPress={() => setCancelReason(reason)}
                />
              ))}
            </View>
            <TextInput
              value={cancelDetail}
              onChangeText={setCancelDetail}
              placeholder="Reason details (optional)"
              placeholderTextColor={t.muted}
              maxLength={200}
              style={[styles.field, {backgroundColor: t.bg, borderColor: t.line, color: t.text}]}
            />
            <View style={styles.cancelActions}>
              <ActionButton
                label="Keep going"
                secondary
                onPress={() => {
                  setCancelVisible(false);
                  resumeWorkout();
                }}
              />
              <ActionButton
                label={cancelling ? 'Cancelling…' : 'Confirm cancel'}
                disabled={cancelling || (!cancelReason && !cancelDetail.trim())}
                onPress={() => void cancelWorkout()}
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
  if (embedded) return <View style={[styles.screen, {backgroundColor: screenBg}]}>{pageContent}</View>;
  return <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: screenBg}]}>{pageContent}</SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: {flex: 1},
  page: {flex: 1, width: '100%', maxWidth: 800, alignSelf: 'center', paddingHorizontal: 18},
  pageHeader: {paddingTop: 12, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  eyebrow: {fontSize: 11, letterSpacing: 1.1, fontWeight: '700', marginBottom: 4},
  pageTitle: {fontSize: 30, fontWeight: '800'},
  iconButton: {width: 42, height: 42, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center'},
  sectionTabsScroll: {flexGrow: 0},
  sectionTabs: {gap: 8, paddingVertical: 10},
  pageScroll: {flex: 1, width: '100%'},
  pageContent: {flexGrow: 1, gap: 12, paddingTop: 4, paddingBottom: 108},
  card: {borderWidth: 1, borderRadius: 16, padding: 15, gap: 11},
  introCard: {flexDirection: 'row', alignItems: 'center', gap: 13},
  introIcon: {width: 42, height: 42, borderRadius: 14, backgroundColor: PURPLE, alignItems: 'center', justifyContent: 'center'},
  cardTitle: {fontSize: 16, fontWeight: '700'},
  sectionTitle: {fontSize: 17, fontWeight: '700'},
  mutedText: {fontSize: 13, lineHeight: 19},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 2},
  chip: {borderWidth: 1, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8},
  routineHeader: {flexDirection: 'row', alignItems: 'center', gap: 10},
  levelBadge: {borderRadius: 10, paddingHorizontal: 8, paddingVertical: 5},
  exercisePreview: {gap: 4},
  previewLine: {fontSize: 13, lineHeight: 19},
  buttonRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2},
  actionButton: {minHeight: 42, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, borderWidth: 1, borderColor: 'transparent'},
  secondaryButton: {borderWidth: 1},
  sectionHeading: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 4},
  emptyState: {alignItems: 'center', paddingVertical: 26, gap: 10},
  statsGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  statCard: {flexGrow: 1, flexBasis: '45%', minWidth: 125, alignItems: 'center', justifyContent: 'center', minHeight: 105, paddingHorizontal: 8},
  statValue: {fontSize: 27, fontWeight: '800'},
  chart: {height: 166, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-around', gap: 5, paddingTop: 10},
  chartColumn: {flex: 1, height: '100%', alignItems: 'center', justifyContent: 'flex-end', gap: 5},
  chartMinutes: {fontSize: 10, height: 13},
  chartBarTrack: {width: '70%', height: 112, borderRadius: 7, justifyContent: 'flex-end', overflow: 'hidden'},
  chartBar: {width: '100%', borderRadius: 7, minHeight: 3},
  chartDay: {fontSize: 10},
  searchField: {minHeight: 46, borderWidth: 1, borderRadius: 12, paddingHorizontal: 13, fontSize: 14},
  libraryCard: {gap: 10},
  libraryHeading: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42},
  historyRow: {flexDirection: 'row', alignItems: 'center'},
  safetyCard: {marginTop: 3},
  errorCard: {borderColor: '#EF4444'},
  notice: {marginVertical: 6, padding: 11, borderWidth: 1, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 10},
  modalScreen: {flex: 1},
  modalContent: {flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center'},
  modalHeader: {minHeight: 54, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth},
  modalTitle: {fontSize: 17, fontWeight: '700'},
  modalScroll: {padding: 18, gap: 12, paddingBottom: 32},
  modalFooter: {paddingHorizontal: 18, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth},
  fieldLabel: {fontSize: 11, letterSpacing: 0.8, fontWeight: '700', marginTop: 5},
  field: {minHeight: 46, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15},
  draftExercise: {gap: 7},
  counterRow: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10},
  counter: {alignItems: 'center', gap: 5},
  counterLabel: {fontSize: 11, textTransform: 'capitalize'},
  counterControls: {flexDirection: 'row', alignItems: 'center', gap: 8},
  counterButton: {width: 28, height: 28, borderRadius: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center'},
  counterValue: {fontSize: 14, fontWeight: '700', minWidth: 22, textAlign: 'center'},
  exerciseLibraryRow: {borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 10},
  exerciseName: {fontSize: 14, fontWeight: '700'},
  addSmall: {width: 34, height: 34, borderRadius: 11, alignItems: 'center', justifyContent: 'center'},
  safetyText: {fontSize: 12, lineHeight: 18},
  scheduleRoutineList: {gap: 8, alignItems: 'flex-start'},
  notificationSetting: {flexDirection: 'row', alignItems: 'center'},
  playerScreen: {flex: 1},
  playerContent: {flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center'},
  playerHeader: {minHeight: 54, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth},
  progressTrack: {height: 4, marginHorizontal: 18, marginTop: 10, borderRadius: 3, overflow: 'hidden'},
  progressBar: {height: '100%', borderRadius: 3},
  playerScroll: {flexGrow: 1, paddingHorizontal: 22, paddingVertical: 25, alignItems: 'center', justifyContent: 'center', gap: 15},
  phasePill: {borderRadius: 18, paddingHorizontal: 16, paddingVertical: 8},
  playerExerciseName: {fontSize: 28, fontWeight: '800', textAlign: 'center'},
  playerSet: {fontSize: 15, textAlign: 'center'},
  timerText: {fontSize: 66, fontWeight: '800', fontVariant: ['tabular-nums'], marginVertical: 4},
  instructionCard: {width: '100%', gap: 12, marginTop: 6},
  instructions: {fontSize: 16, lineHeight: 23, fontWeight: '600'},
  playerControls: {paddingHorizontal: 18, paddingVertical: 14, paddingBottom: 24, flexDirection: 'row', justifyContent: 'center', gap: 10},
  cancelBackdrop: {flex: 1, backgroundColor: '#00000099', justifyContent: 'center', alignItems: 'center', padding: 20},
  cancelCard: {width: '100%', maxWidth: 420, padding: 18, gap: 12},
  cancelActions: {flexDirection: 'row', gap: 10, marginTop: 4},
  timePickerCard: {borderWidth: 1, borderRadius: 16, padding: 12, gap: 10},
  timePickerValue: {fontSize: 16, fontWeight: '800', textAlign: 'center'},
  timePickerColumns: {flexDirection: 'row', gap: 8, height: 150},
  timeCol: {flex: 1},
  timePeriodCol: {width: 66, justifyContent: 'center', gap: 8},
  timeOption: {paddingVertical: 8, borderRadius: 10, alignItems: 'center', justifyContent: 'center'},
});
