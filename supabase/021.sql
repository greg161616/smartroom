-- Expand the home workout catalog with public-domain exercise data and local demos.
begin;

alter table public.exercises
  add column if not exists primary_muscles text[] not null default '{}',
  add column if not exists equipment text[] not null default '{}',
  add column if not exists source_id text;

alter table public.exercises drop constraint if exists exercises_category_check;
alter table public.workout_plans drop constraint if exists workout_plans_category_check;

update public.exercises set category = 'Abs'
where category = 'Abs/Core';
update public.workout_plans set category = 'Abs'
where category = 'Abs/Core';

alter table public.exercises add constraint exercises_category_check
  check (category in ('Full Body', 'Chest', 'Arms', 'Shoulders', 'Back', 'Abs', 'Legs', 'Cardio', 'Stretching'));
alter table public.workout_plans add constraint workout_plans_category_check
  check (category in ('Full Body', 'Chest', 'Arms', 'Shoulders', 'Back', 'Abs', 'Legs', 'Cardio', 'Stretching'));

update public.exercises set primary_muscles = case slug
  when 'push-up' then array['Chest', 'Triceps']
  when 'incline-push-up' then array['Chest', 'Triceps']
  when 'close-grip-push-up' then array['Triceps', 'Chest']
  when 'pike-push-up' then array['Shoulders', 'Triceps']
  when 'squat' then array['Quadriceps', 'Glutes']
  when 'reverse-lunge' then array['Quadriceps', 'Glutes']
  when 'glute-bridge' then array['Glutes']
  when 'wall-sit' then array['Quadriceps']
  when 'calf-raise' then array['Calves']
  when 'plank' then array['Abdominals']
  when 'dead-bug' then array['Abdominals']
  when 'sit-up' then array['Abdominals']
  when 'bicycle-crunch' then array['Abdominals', 'Obliques']
  when 'jumping-jack' then array['Quadriceps', 'Shoulders']
  when 'high-knees' then array['Quadriceps', 'Hip flexors']
  when 'mountain-climber' then array['Abdominals', 'Shoulders']
  when 'burpee' then array['Full body']
  when 'bear-crawl' then array['Shoulders', 'Core']
  when 'inchworm' then array['Full body']
  when 'cat-cow' then array['Back', 'Core']
  when 'child-pose' then array['Back', 'Hips']
  when 'hamstring-stretch' then array['Hamstrings']
  when 'shoulder-stretch' then array['Shoulders']
  else primary_muscles
end,
source_id = case slug
  when 'push-up' then 'Pushups'
  when 'close-grip-push-up' then 'Push-Ups_-_Close_Triceps_Position'
  when 'squat' then 'Bodyweight_Squat'
  when 'plank' then 'Plank'
  when 'jumping-jack' then 'Jumping_Jacks'
  when 'burpee' then 'Burpees'
  when 'glute-bridge' then 'Butt_Lift_Bridge'
  else source_id
end;
update public.exercises set equipment = array['Wall or stable counter']
where slug = 'incline-push-up';
update public.exercises set equipment = array['Wall']
where slug = 'wall-sit';

update public.exercises set category = 'Shoulders'
where slug = 'pike-push-up';

create or replace function public.save_workout_plan(
  p_plan_id uuid, p_name text, p_description text, p_difficulty text,
  p_category text, p_duration_minutes integer, p_exercises jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_plan uuid;
  v_item jsonb;
  v_position integer := 0;
  v_exercise uuid;
begin
  if v_owner is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_name is null or length(trim(p_name)) not between 1 and 80
    or p_difficulty not in ('Beginner', 'Intermediate', 'Advanced')
    or p_category not in ('Full Body', 'Chest', 'Arms', 'Shoulders', 'Back', 'Abs', 'Legs', 'Cardio', 'Stretching')
    or p_duration_minutes not in (5, 10, 15, 20, 30)
    or p_exercises is null or pg_catalog.jsonb_typeof(p_exercises) <> 'array'
    or pg_catalog.jsonb_array_length(p_exercises) not between 1 and 20 then
    raise exception 'Invalid workout routine' using errcode = '22023';
  end if;

  if p_plan_id is null then
    insert into public.workout_plans(owner_id, name, description, difficulty, category, duration_minutes)
    values (v_owner, trim(p_name), coalesce(p_description, ''), p_difficulty, p_category, p_duration_minutes)
    returning id into v_plan;
  else
    select id into v_plan from public.workout_plans
    where id = p_plan_id and owner_id = v_owner for update;
    if not found then
      raise exception 'Routine not found or access denied' using errcode = '42501';
    end if;
    update public.workout_plans
    set name = trim(p_name), description = coalesce(p_description, ''),
      difficulty = p_difficulty, category = p_category, duration_minutes = p_duration_minutes
    where id = v_plan;
    delete from public.workout_plan_exercises where plan_id = v_plan;
  end if;

  for v_item in select value from pg_catalog.jsonb_array_elements(p_exercises) loop
    v_exercise := (v_item->>'exercise_id')::uuid;
    if not exists (select 1 from public.exercises where id = v_exercise) then
      raise exception 'Exercise not found' using errcode = '22023';
    end if;
    insert into public.workout_plan_exercises(
      plan_id, exercise_id, position, sets, reps, duration_seconds, rest_seconds
    ) values (
      v_plan, v_exercise, v_position, (v_item->>'sets')::integer,
      (v_item->>'reps')::integer, (v_item->>'duration_seconds')::integer,
      (v_item->>'rest_seconds')::integer
    );
    v_position := v_position + 1;
  end loop;
  return v_plan;
end;
$$;

revoke all on function public.save_workout_plan(uuid, text, text, text, text, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_workout_plan(uuid, text, text, text, text, integer, jsonb)
  to authenticated;

insert into public.exercises
  (slug, name, category, instructions, beginner_modification, safety_instructions,
   default_reps, default_duration_seconds, primary_muscles, equipment, source_id)
values
  ('wall-push-up', 'Wall Push-Up', 'Chest',
   'Place hands on a clear wall at chest height. Bend elbows to bring your chest toward it, then press back.',
   'Stand closer to the wall to reduce effort.',
   'Use a clear wall and keep your body aligned.', 12, 30, array['Chest', 'Triceps'], array['Wall'], null),
  ('shadow-boxing', 'Shadow Boxing', 'Shoulders',
   'Stand in a relaxed stance and alternate controlled punches into open space, returning each hand to guard.',
   'Use a slower pace and smaller arm movements.',
   'Keep a clear area and do not lock your elbows.', 0, 40, array['Shoulders', 'Arms'], '{}', 'Shadow_Boxing'),
  ('shoulder-tap', 'Plank Shoulder Tap', 'Shoulders',
   'From a stable high plank, tap one shoulder with the opposite hand and alternate without rocking your hips.',
   'Widen your feet or place your hands on a stable wall.',
   'Keep the movement controlled and stop for wrist or shoulder pain.', 8, 35, array['Shoulders', 'Core'], '{}', null),
  ('bird-dog', 'Bird Dog', 'Back',
   'On hands and knees, extend the opposite arm and leg while keeping your trunk steady, then switch sides.',
   'Extend one limb at a time or use a shorter reach.',
   'Keep your back comfortable and avoid twisting.', 8, 35, array['Back', 'Core'], '{}', null),
  ('superman-hold', 'Superman Hold', 'Back',
   'Lie face down and gently lift your arms and legs a small distance, then lower with control.',
   'Lift one arm or leg at a time.',
   'Use a comfortable range and stop if your lower back hurts.', 0, 20, array['Back', 'Glutes'], '{}', null),
  ('prone-y-raise', 'Prone Y Raise', 'Back',
   'Lie face down with arms in a Y shape. Lift your hands gently, pause, and lower slowly.',
   'Keep your forehead down and lift only slightly.',
   'Keep the movement small and pain-free.', 10, 30, array['Upper back', 'Shoulders'], '{}', null),
  ('cross-body-crunch', 'Cross-Body Crunch', 'Abs',
   'Lie on your back with knees bent. Lift one shoulder toward the opposite knee, lower with control, and alternate.',
   'Keep one foot down and make a smaller curl.',
   'Do not pull on your neck; stop if you feel pain.', 8, 35, array['Abdominals', 'Obliques'], '{}', 'Cross-Body_Crunch');

notify pgrst, 'reload schema';
commit;
