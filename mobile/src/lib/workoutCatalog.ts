export const WORKOUT_CATEGORIES = [
  'Full Body',
  'Chest',
  'Arms',
  'Abs/Core',
  'Legs',
  'Cardio',
  'Stretching',
] as const;

export const WORKOUT_DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'] as const;
export const WORKOUT_DURATIONS = [5, 10, 15, 20, 30] as const;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export type WorkoutCategory = typeof WORKOUT_CATEGORIES[number];
export type WorkoutDifficulty = typeof WORKOUT_DIFFICULTIES[number];

export type Exercise = {
  id: string;
  slug: string;
  name: string;
  category: WorkoutCategory;
  instructions: string;
  beginner_modification: string;
  safety_instructions: string;
  default_reps: number;
  default_duration_seconds: number;
};

export type RoutineExercise = {
  id?: string;
  exercise: Exercise;
  sets: number;
  reps: number;
  duration_seconds: number;
  rest_seconds: number;
};

export type WorkoutRoutine = {
  id: string;
  planId: string | null;
  name: string;
  description: string;
  difficulty: WorkoutDifficulty;
  category: WorkoutCategory;
  duration_minutes: number;
  isTemplate: boolean;
  exercises: RoutineExercise[];
};

export type WorkoutStep = {
  exercise: Exercise;
  setNumber: number;
  setCount: number;
  reps: number;
  workSeconds: number;
  restSeconds: number;
};

const MOVES: Record<WorkoutCategory, string[]> = {
  'Full Body': ['squat', 'push-up', 'glute-bridge', 'mountain-climber', 'inchworm'],
  Chest: ['push-up', 'incline-push-up', 'close-grip-push-up', 'pike-push-up'],
  Arms: ['close-grip-push-up', 'pike-push-up', 'bear-crawl', 'shoulder-stretch'],
  'Abs/Core': ['plank', 'dead-bug', 'sit-up', 'bicycle-crunch'],
  Legs: ['squat', 'reverse-lunge', 'glute-bridge', 'wall-sit', 'calf-raise'],
  Cardio: ['jumping-jack', 'high-knees', 'mountain-climber', 'burpee'],
  Stretching: ['cat-cow', 'child-pose', 'hamstring-stretch', 'shoulder-stretch'],
};

const LEVELS: Record<WorkoutDifficulty, {sets: number; reps: number; rest: number; seconds: number}> = {
  Beginner: {sets: 2, reps: 1, rest: 30, seconds: 0.9},
  Intermediate: {sets: 3, reps: 1.35, rest: 20, seconds: 1},
  Advanced: {sets: 4, reps: 1.7, rest: 15, seconds: 1.1},
};

function slugify(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function createTemplateRoutines(exercises: Exercise[]): WorkoutRoutine[] {
  const bySlug = new Map(exercises.map(exercise => [exercise.slug, exercise]));
  return WORKOUT_DIFFICULTIES.flatMap(difficulty => WORKOUT_CATEGORIES.map(category => {
    const level = LEVELS[difficulty];
    const planExercises = MOVES[category]
      .map(slug => bySlug.get(slug))
      .filter((exercise): exercise is Exercise => !!exercise)
      .map(exercise => {
        const reps = exercise.default_reps === 0
          ? 0
          : Math.max(1, Math.round(exercise.default_reps * level.reps));
        return {
          exercise,
          sets: level.sets,
          reps,
          duration_seconds: Math.max(10, Math.round(
            (exercise.default_reps === 0
              ? exercise.default_duration_seconds
              : Math.max(20, reps * 3)) * level.seconds,
          )),
          rest_seconds: level.rest,
        };
      });
    return {
      id: `template:${slugify(difficulty)}:${slugify(category)}`,
      planId: null,
      name: `${difficulty} ${category}`,
      description: 'A no-gym routine using bodyweight movements.',
      difficulty,
      category,
      duration_minutes: 10,
      isTemplate: true,
      exercises: planExercises,
    };
  }));
}

export function buildWorkoutSteps(routine: WorkoutRoutine, durationMinutes: number): WorkoutStep[] {
  const unscaled = routine.exercises.flatMap(item =>
    Array.from({length: item.sets}, (_, index) => ({
      exercise: item.exercise,
      setNumber: index + 1,
      setCount: item.sets,
      reps: item.reps,
      workSeconds: item.duration_seconds,
      restSeconds: item.rest_seconds,
    })),
  );
  if (!unscaled.length) return [];

  const baseDuration = unscaled.reduce((total, step, index) =>
    total + step.workSeconds + (index < unscaled.length - 1 ? step.restSeconds : 0), 0);
  const scale = (durationMinutes * 60) / Math.max(1, baseDuration);
  return unscaled.map((step, index) => ({
    ...step,
    workSeconds: Math.max(10, Math.round(step.workSeconds * scale)),
    restSeconds: index === unscaled.length - 1 ? 0 : Math.round(step.restSeconds * scale),
  }));
}

export function formatWorkoutTime(totalSeconds: number) {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

export function nextWorkoutReminder(
  frequency: 'daily' | 'weekly',
  weekday: number | null,
  localTime: string,
  after = new Date(),
) {
  const [hours, minutes] = localTime.split(':').map(Number);
  const next = new Date(after);
  next.setHours(hours, minutes, 0, 0);
  if (frequency === 'daily') {
    if (next <= after) next.setDate(next.getDate() + 1);
    return next;
  }
  if (weekday === null) throw new Error('Choose a weekday for a weekly reminder.');
  const daysUntil = (weekday - next.getDay() + 7) % 7;
  next.setDate(next.getDate() + (daysUntil === 0 && next <= after ? 7 : daysUntil));
  return next;
}

export function calculateWorkoutStreak(completedAt: string[], now = new Date()) {
  const completedDays = new Set(completedAt.map(value => {
    const date = new Date(value);
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }));
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const todayKey = `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;
  if (!completedDays.has(todayKey)) day.setDate(day.getDate() - 1);

  let streak = 0;
  while (completedDays.has(`${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`)) {
    streak += 1;
    day.setDate(day.getDate() - 1);
  }
  return streak;
}
