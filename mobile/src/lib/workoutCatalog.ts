export const WORKOUT_CATEGORIES = [
  'Chest',
  'Arms',
  'Shoulders',
  'Back',
  'Abs',
  'Legs',
  'Cardio',
  'Full Body',
  'Stretching',
] as const;

export const WORKOUT_DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'] as const;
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
  primary_muscles?: string[];
  equipment?: string[];
  source_id?: string | null;
};

export type WorkoutStep = {
  exercise: Exercise;
  setNumber: number;
  setCount: number;
  reps: number;
  workSeconds: number;
  restSeconds: number;
  isWarmup?: boolean;
};

export const BUNDLED_EXERCISES: Exercise[] = [
  {
    id: 'offline:push-up', slug: 'push-up', name: 'Push-Up', category: 'Chest',
    instructions: 'Keep your body in a straight line. Lower your chest with control, then press the floor away.',
    beginner_modification: 'Do the movement from your knees or against a wall.',
    safety_instructions: 'Keep wrists under shoulders and stop for sharp shoulder or wrist pain.',
    default_reps: 10, default_duration_seconds: 30, primary_muscles: ['Chest', 'Triceps'],
    equipment: [], source_id: 'Pushups',
  },
  {
    id: 'offline:wall-push-up', slug: 'wall-push-up', name: 'Wall Push-Up', category: 'Chest',
    instructions: 'Place hands on a clear wall at chest height. Bend elbows to bring your chest toward it, then press back.',
    beginner_modification: 'Stand closer to the wall to reduce effort.',
    safety_instructions: 'Use a clear wall and keep your body aligned.',
    default_reps: 12, default_duration_seconds: 30, primary_muscles: ['Chest', 'Triceps'],
    equipment: ['Wall'],
  },
  {
    id: 'offline:close-grip-push-up', slug: 'close-grip-push-up', name: 'Close-Grip Push-Up', category: 'Arms',
    instructions: 'Place hands just inside shoulder width. Lower with elbows close to your sides, then press up.',
    beginner_modification: 'Use a knee or wall variation.',
    safety_instructions: 'Avoid locking elbows; stop for wrist or shoulder pain.',
    default_reps: 8, default_duration_seconds: 30, primary_muscles: ['Triceps', 'Chest'],
    equipment: [], source_id: 'Push-Ups_-_Close_Triceps_Position',
  },
  {
    id: 'offline:pike-push-up', slug: 'pike-push-up', name: 'Pike Push-Up', category: 'Shoulders',
    instructions: 'Lift hips into an inverted V and bend elbows to lower your head toward the floor, then press up.',
    beginner_modification: 'Keep knees bent and shorten the range.',
    safety_instructions: 'Move slowly and stop if your shoulder or neck hurts.',
    default_reps: 6, default_duration_seconds: 30, primary_muscles: ['Shoulders', 'Triceps'],
    equipment: [],
  },
  {
    id: 'offline:shadow-boxing', slug: 'shadow-boxing', name: 'Shadow Boxing', category: 'Shoulders',
    instructions: 'Stand with a relaxed stance and alternate controlled punches into open space, returning each hand to guard.',
    beginner_modification: 'Use a slower pace and smaller arm movements.',
    safety_instructions: 'Keep a clear area and do not lock your elbows.',
    default_reps: 0, default_duration_seconds: 40, primary_muscles: ['Shoulders', 'Arms'],
    equipment: [], source_id: 'Shadow_Boxing',
  },
  {
    id: 'offline:bird-dog', slug: 'bird-dog', name: 'Bird Dog', category: 'Back',
    instructions: 'On hands and knees, extend the opposite arm and leg while keeping your trunk steady, then switch sides.',
    beginner_modification: 'Extend one limb at a time or use a shorter reach.',
    safety_instructions: 'Keep your back comfortable and avoid twisting.',
    default_reps: 8, default_duration_seconds: 35, primary_muscles: ['Back', 'Core'],
    equipment: [],
  },
  {
    id: 'offline:superman-hold', slug: 'superman-hold', name: 'Superman Hold', category: 'Back',
    instructions: 'Lie face down and gently lift your arms and legs a small distance, then lower with control.',
    beginner_modification: 'Lift one arm or leg at a time.',
    safety_instructions: 'Use a comfortable range and stop if your lower back hurts.',
    default_reps: 0, default_duration_seconds: 20, primary_muscles: ['Back', 'Glutes'],
    equipment: [],
  },
  {
    id: 'offline:prone-y-raise', slug: 'prone-y-raise', name: 'Prone Y Raise', category: 'Back',
    instructions: 'Lie face down with arms in a Y shape. Lift your hands gently, pause, and lower slowly.',
    beginner_modification: 'Keep your forehead down and lift only slightly.',
    safety_instructions: 'Keep the movement small and pain-free.',
    default_reps: 10, default_duration_seconds: 30, primary_muscles: ['Upper back', 'Shoulders'],
    equipment: [],
  },
  {
    id: 'offline:plank', slug: 'plank', name: 'Forearm Plank', category: 'Abs',
    instructions: 'Rest on forearms and toes with a straight line from shoulders to heels. Brace gently and breathe.',
    beginner_modification: 'Set knees down or hold for a shorter interval.',
    safety_instructions: 'Do not let your lower back sag; stop if you feel back pain.',
    default_reps: 0, default_duration_seconds: 30, primary_muscles: ['Abdominals'],
    equipment: [], source_id: 'Plank',
  },
  {
    id: 'offline:dead-bug', slug: 'dead-bug', name: 'Dead Bug', category: 'Abs',
    instructions: 'Lie on your back with arms up and knees bent. Slowly extend opposite arm and leg, then switch.',
    beginner_modification: 'Move one limb at a time with a small range.',
    safety_instructions: 'Keep your lower back comfortable and stop if it hurts.',
    default_reps: 8, default_duration_seconds: 35, primary_muscles: ['Abdominals'],
    equipment: [],
  },
  {
    id: 'offline:squat', slug: 'squat', name: 'Bodyweight Squat', category: 'Legs',
    instructions: 'Stand about shoulder-width apart. Sit your hips back, bend knees comfortably, then stand tall.',
    beginner_modification: 'Use a shallow range and hold a wall for balance.',
    safety_instructions: 'Keep knees tracking in the same direction as your toes.',
    default_reps: 12, default_duration_seconds: 30, primary_muscles: ['Quadriceps', 'Glutes'],
    equipment: [], source_id: 'Bodyweight_Squat',
  },
  {
    id: 'offline:reverse-lunge', slug: 'reverse-lunge', name: 'Reverse Lunge', category: 'Legs',
    instructions: 'Step one foot back, bend both knees comfortably, then push through the front foot to return.',
    beginner_modification: 'Take a shorter step and hold a wall for balance.',
    safety_instructions: 'Use a clear, non-slip surface and keep the front knee stable.',
    default_reps: 8, default_duration_seconds: 35, primary_muscles: ['Quadriceps', 'Glutes'],
    equipment: [],
  },
  {
    id: 'offline:jumping-jack', slug: 'jumping-jack', name: 'Jumping Jack', category: 'Cardio',
    instructions: 'Step or jump feet apart while raising your arms, then return to the start position.',
    beginner_modification: 'Step one foot out at a time without jumping.',
    safety_instructions: 'Use a clear non-slip floor and choose the low-impact step as needed.',
    default_reps: 0, default_duration_seconds: 30, primary_muscles: ['Quadriceps', 'Shoulders'],
    equipment: [], source_id: 'Jumping_Jacks',
  },
  {
    id: 'offline:burpee', slug: 'burpee', name: 'Burpee', category: 'Full Body',
    instructions: 'Squat and place hands down, step or jump back to a plank, return feet, and stand.',
    beginner_modification: 'Step feet back one at a time and skip the jump.',
    safety_instructions: 'Use a clear area; stop for pain, dizziness, or loss of control.',
    default_reps: 5, default_duration_seconds: 40, primary_muscles: ['Full body'],
    equipment: [], source_id: 'Burpees',
  },
  {
    id: 'offline:inchworm', slug: 'inchworm', name: 'Inchworm', category: 'Full Body',
    instructions: 'Hinge forward, walk hands out to a comfortable plank, then walk hands back and stand.',
    beginner_modification: 'Bend knees and walk hands only partway out.',
    safety_instructions: 'Move slowly and do not force a hamstring stretch.',
    default_reps: 5, default_duration_seconds: 40, primary_muscles: ['Full body'],
    equipment: [],
  },
  {
    id: 'offline:shoulder-stretch', slug: 'shoulder-stretch', name: 'Shoulder Reach', category: 'Stretching',
    instructions: 'Bring one arm across your chest and use the other arm for a gentle, comfortable hold.',
    beginner_modification: 'Use a shorter, relaxed hold.',
    safety_instructions: 'Do not pull on the joint or continue if you feel pain.',
    default_reps: 0, default_duration_seconds: 25, primary_muscles: ['Shoulders'],
    equipment: [],
  },
];

export function filterExercises(
  exercises: Exercise[],
  query: string,
  category: WorkoutCategory | 'All',
) {
  const search = query.trim().toLocaleLowerCase();
  return exercises.filter(exercise =>
    (category === 'All' || exercise.category === category)
    && (!search || `${exercise.name} ${exercise.category} ${(exercise.primary_muscles ?? []).join(' ')}`
      .toLocaleLowerCase().includes(search)),
  );
}

export function exerciseMotion(slug: string): 'squat' | 'push' | 'jump' | 'brace' | 'reach' {
  if (/squat|lunge|bridge|calf|wall-sit/.test(slug)) return 'squat';
  if (/push|pike|plank|mountain|bear-crawl/.test(slug)) return 'push';
  if (/jack|high-knee|burpee|shadow-box/.test(slug)) return 'jump';
  if (/bird-dog|superman|dead-bug|crunch|sit-up/.test(slug)) return 'brace';
  return 'reach';
}

const LEVELS: Record<WorkoutDifficulty, {sets: number; reps: number; rest: number}> = {
  Beginner: {sets: 2, reps: 1, rest: 30},
  Intermediate: {sets: 3, reps: 1.35, rest: 20},
  Advanced: {sets: 4, reps: 1.7, rest: 15},
};

export function buildExerciseSteps(
  exercise: Exercise,
  difficulty: WorkoutDifficulty,
  library: Exercise[] = BUNDLED_EXERCISES,
): WorkoutStep[] {
  const level = LEVELS[difficulty];
  const reps = exercise.default_reps === 0
    ? 0
    : Math.max(1, Math.round(exercise.default_reps * level.reps));
  const steps: WorkoutStep[] = Array.from({length: level.sets}, (_, index) => ({
    exercise,
    setNumber: index + 1,
    setCount: level.sets,
    reps,
    workSeconds: exercise.default_reps === 0
      ? exercise.default_duration_seconds
      : Math.max(20, reps * 3),
    restSeconds: index === level.sets - 1 ? 0 : level.rest,
  }));

  const warmupExercise =
    library.find(item => item.slug === 'jumping-jack') ??
    BUNDLED_EXERCISES.find(item => item.slug === 'jumping-jack');
  if (warmupExercise && steps[0]?.exercise.slug !== 'jumping-jack') {
    steps.unshift({
      exercise: warmupExercise,
      setNumber: 1,
      setCount: 1,
      reps: 0,
      workSeconds: 30,
      restSeconds: 10,
      isWarmup: true,
    });
  }

  return steps;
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
