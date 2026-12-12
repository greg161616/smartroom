const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../mobile/node_modules/typescript');

const sourcePath = path.join(__dirname, '../mobile/src/lib/workoutCatalog.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const output = ts.transpileModule(source, {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText;
const context = {exports: {}};
vm.runInNewContext(output, context);
const catalog = context.exports;

const categories = [...catalog.WORKOUT_CATEGORIES];
const exerciseRows = [
  ['push-up', 'Chest'], ['incline-push-up', 'Chest'], ['close-grip-push-up', 'Arms'],
  ['pike-push-up', 'Shoulders'], ['wall-push-up', 'Chest'], ['shadow-boxing', 'Shoulders'],
  ['shoulder-tap', 'Shoulders'], ['bird-dog', 'Back'], ['superman-hold', 'Back'],
  ['prone-y-raise', 'Back'], ['squat', 'Legs'], ['reverse-lunge', 'Legs'],
  ['glute-bridge', 'Legs'], ['wall-sit', 'Legs'], ['calf-raise', 'Legs'],
  ['plank', 'Abs'], ['dead-bug', 'Abs'], ['sit-up', 'Abs'],
  ['bicycle-crunch', 'Abs'], ['cross-body-crunch', 'Abs'], ['jumping-jack', 'Cardio'], ['high-knees', 'Cardio'],
  ['mountain-climber', 'Cardio'], ['burpee', 'Full Body'], ['bear-crawl', 'Full Body'],
  ['inchworm', 'Full Body'], ['cat-cow', 'Stretching'], ['child-pose', 'Stretching'],
  ['hamstring-stretch', 'Stretching'], ['shoulder-stretch', 'Stretching'],
].map(([slug, category], index) => ({
  id: `exercise-${index}`,
  slug,
  name: slug,
  category,
  instructions: 'Move with control.',
  beginner_modification: 'Use a smaller range.',
  safety_instructions: 'Stop if this causes pain.',
  default_reps: slug === 'plank' ? 0 : 10,
  default_duration_seconds: 30,
}));

const routines = catalog.createTemplateRoutines(exerciseRows);
assert.equal(routines.length, 27);
assert.deepEqual([...new Set(routines.map(item => item.difficulty))], ['Beginner', 'Intermediate', 'Advanced']);
assert.deepEqual([...new Set(routines.map(item => item.category))].sort(), categories.slice().sort());
assert.ok(routines.every(item => item.exercises.length > 0));
assert.ok(catalog.createTemplateRoutines(catalog.BUNDLED_EXERCISES).every(item => item.exercises.length > 0));
assert.deepEqual(catalog.filterExercises(exerciseRows, 'shoulders', 'All').map(item => item.slug), [
  'pike-push-up', 'shadow-boxing', 'shoulder-tap',
]);
assert.equal(catalog.filterExercises(exerciseRows, 'push', 'Chest').length, 3);
assert.equal(catalog.exerciseMotion('jumping-jack'), 'jump');
assert.equal(catalog.exerciseMotion('bird-dog'), 'brace');

const sample = routines.find(item => item.id === 'template:beginner:full-body');
for (const minutes of [5, 10, 15, 20, 30]) {
  const steps = catalog.buildWorkoutSteps(sample, minutes);
  assert.ok(steps.length > 0);
  assert.ok(steps.every(step => step.workSeconds > 0 && step.restSeconds >= 0));
  const total = steps.reduce((sum, step) => sum + step.workSeconds + step.restSeconds, 0);
  assert.ok(Math.abs(total - minutes * 60) <= steps.length);
}
assert.equal(catalog.formatWorkoutTime(61), '01:01');
assert.equal(catalog.calculateWorkoutStreak(['2026-01-05T12:00:00', '2026-01-04T12:00:00'], new Date(2026, 0, 5, 15)), 2);

const monday = new Date(2026, 0, 5, 17, 0);
assert.equal(catalog.nextWorkoutReminder('daily', null, '18:00', monday).getTime(), new Date(2026, 0, 5, 18, 0).getTime());
assert.equal(catalog.nextWorkoutReminder('weekly', 1, '16:00', monday).getTime(), new Date(2026, 0, 12, 16, 0).getTime());

console.log('Workout catalog, filtering, templates, durations, streaks, and schedules passed.');
