-- Home workout library, private routines, history, and schedules.
begin;

create table public.exercises (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  category text not null check (category in ('Full Body', 'Chest', 'Arms', 'Abs/Core', 'Legs', 'Cardio', 'Stretching')),
  instructions text not null,
  beginner_modification text not null,
  safety_instructions text not null,
  default_reps integer not null default 0 check (default_reps between 0 and 100),
  default_duration_seconds integer not null default 30 check (default_duration_seconds between 10 and 600)
);

create table public.workout_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  description text not null default '',
  difficulty text not null check (difficulty in ('Beginner', 'Intermediate', 'Advanced')),
  category text not null check (category in ('Full Body', 'Chest', 'Arms', 'Abs/Core', 'Legs', 'Cardio', 'Stretching')),
  duration_minutes integer not null check (duration_minutes in (5, 10, 15, 20, 30)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.workout_plan_exercises (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.workout_plans(id) on delete cascade,
  exercise_id uuid not null references public.exercises(id) on delete restrict,
  position integer not null check (position >= 0),
  sets integer not null check (sets between 1 and 10),
  reps integer not null default 0 check (reps between 0 and 200),
  duration_seconds integer not null check (duration_seconds between 10 and 600),
  rest_seconds integer not null default 30 check (rest_seconds between 0 and 300),
  unique (plan_id, position)
);

create table public.workout_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  plan_id uuid references public.workout_plans(id) on delete set null,
  routine_name text not null,
  difficulty text not null check (difficulty in ('Beginner', 'Intermediate', 'Advanced')),
  planned_duration_minutes integer not null check (planned_duration_minutes in (5, 10, 15, 20, 30)),
  status text not null default 'in_progress' check (status in ('in_progress', 'completed', 'abandoned')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  check (status <> 'completed' or completed_at is not null)
);

create table public.workout_sets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id uuid not null references public.workout_sessions(id) on delete cascade,
  exercise_id uuid not null references public.exercises(id) on delete restrict,
  set_number integer not null check (set_number between 1 and 10),
  reps_completed integer not null default 0 check (reps_completed between 0 and 200),
  duration_seconds integer not null check (duration_seconds between 0 and 600),
  completed_at timestamptz not null default now()
);

create table public.workout_schedules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  plan_id uuid references public.workout_plans(id) on delete cascade,
  routine_name text not null,
  frequency text not null check (frequency in ('daily', 'weekly')),
  weekday integer check (weekday between 0 and 6),
  scheduled_time time not null,
  timezone text not null default 'UTC',
  enabled boolean not null default true,
  browser_notifications boolean not null default false,
  next_reminder_at timestamptz not null,
  created_at timestamptz not null default now(),
  check ((frequency = 'daily' and weekday is null) or (frequency = 'weekly' and weekday is not null))
);

create index workout_plans_owner_idx on public.workout_plans (owner_id, updated_at desc);
create index workout_plan_exercises_plan_idx on public.workout_plan_exercises (plan_id, position);
create index workout_sessions_owner_completed_idx on public.workout_sessions (owner_id, completed_at desc);
create index workout_sets_session_idx on public.workout_sets (session_id, completed_at);
create index workout_schedules_due_idx on public.workout_schedules (owner_id, enabled, next_reminder_at);

alter table public.exercises enable row level security;
alter table public.workout_plans enable row level security;
alter table public.workout_plan_exercises enable row level security;
alter table public.workout_sessions enable row level security;
alter table public.workout_sets enable row level security;
alter table public.workout_schedules enable row level security;

revoke all on public.exercises, public.workout_plans, public.workout_plan_exercises,
  public.workout_sessions, public.workout_sets, public.workout_schedules from anon, authenticated;
grant select on public.exercises to authenticated;
grant select, insert, update, delete on public.workout_plans to authenticated;
grant select, insert, update, delete on public.workout_plan_exercises to authenticated;
grant select, insert, update on public.workout_sessions to authenticated;
grant select, insert on public.workout_sets to authenticated;
grant select, insert, update, delete on public.workout_schedules to authenticated;

create policy exercises_read_authenticated on public.exercises
  for select to authenticated using (true);
create policy workout_plans_own on public.workout_plans
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy workout_plan_exercises_select_own on public.workout_plan_exercises
  for select to authenticated using (exists (
    select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
  ));
create policy workout_plan_exercises_insert_own on public.workout_plan_exercises
  for insert to authenticated with check (exists (
    select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
  ));
create policy workout_plan_exercises_update_own on public.workout_plan_exercises
  for update to authenticated
  using (exists (
    select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
  ));
create policy workout_plan_exercises_delete_own on public.workout_plan_exercises
  for delete to authenticated using (exists (
    select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
  ));

create policy workout_sessions_select_own on public.workout_sessions
  for select to authenticated using (owner_id = (select auth.uid()));
create policy workout_sessions_insert_own on public.workout_sessions
  for insert to authenticated with check (
    owner_id = (select auth.uid())
    and (plan_id is null or exists (
      select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
    ))
  );
create policy workout_sessions_update_own on public.workout_sessions
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and (plan_id is null or exists (
      select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
    ))
  );

create policy workout_sets_select_own on public.workout_sets
  for select to authenticated using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.workout_sessions s where s.id = session_id and s.owner_id = (select auth.uid())
    )
  );
create policy workout_sets_insert_own on public.workout_sets
  for insert to authenticated with check (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.workout_sessions s where s.id = session_id and s.owner_id = (select auth.uid())
    )
  );

create policy workout_schedules_select_own on public.workout_schedules
  for select to authenticated using (owner_id = (select auth.uid()));
create policy workout_schedules_insert_own on public.workout_schedules
  for insert to authenticated with check (
    owner_id = (select auth.uid())
    and (plan_id is null or exists (
      select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
    ))
  );
create policy workout_schedules_update_own on public.workout_schedules
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and (plan_id is null or exists (
      select 1 from public.workout_plans p where p.id = plan_id and p.owner_id = (select auth.uid())
    ))
  );
create policy workout_schedules_delete_own on public.workout_schedules
  for delete to authenticated using (owner_id = (select auth.uid()));

create function public.set_workout_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create trigger workout_plans_set_updated_at
  before update on public.workout_plans
  for each row execute function public.set_workout_updated_at();

create function public.save_workout_plan(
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
    or p_category not in ('Full Body', 'Chest', 'Arms', 'Abs/Core', 'Legs', 'Cardio', 'Stretching')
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
  (slug, name, category, instructions, beginner_modification, safety_instructions, default_reps, default_duration_seconds)
values
  ('push-up', 'Push-up', 'Chest', 'Keep your body in a straight line. Lower your chest under control, then press the floor away.', 'Do the movement from your knees or against a wall.', 'Keep wrists under shoulders and stop for sharp shoulder or wrist pain.', 10, 30),
  ('incline-push-up', 'Incline push-up', 'Chest', 'Place hands on a stable wall or counter, step back, and lower your chest toward your hands.', 'Stand closer to the wall to reduce effort.', 'Use only a stable surface that cannot slide or tip.', 12, 30),
  ('close-grip-push-up', 'Close-grip push-up', 'Arms', 'Place hands just inside shoulder width and lower with elbows close to your sides.', 'Use a knee or wall variation.', 'Avoid locking elbows; stop for wrist or shoulder pain.', 8, 30),
  ('pike-push-up', 'Pike push-up', 'Arms', 'Lift hips into an inverted V and bend elbows to lower your head toward the floor.', 'Keep knees bent and shorten the range.', 'Move slowly; avoid with shoulder or neck pain.', 6, 30),
  ('squat', 'Bodyweight squat', 'Legs', 'Stand about shoulder-width apart. Sit hips back, bend knees comfortably, then stand tall.', 'Use a shallow range and hold a wall for balance.', 'Keep knees tracking in the same direction as your toes.', 12, 30),
  ('reverse-lunge', 'Reverse lunge', 'Legs', 'Step one foot back, bend both knees comfortably, then push through the front foot to return.', 'Take a shorter step and hold a wall for balance.', 'Use a clear, non-slip surface and keep the front knee stable.', 8, 35),
  ('glute-bridge', 'Glute bridge', 'Legs', 'Lie on your back with knees bent. Tighten glutes and lift hips without arching your lower back.', 'Lift only a few inches.', 'Keep the movement controlled; stop if your back hurts.', 12, 30),
  ('wall-sit', 'Wall sit', 'Legs', 'Slide your back down a wall to a comfortable squat position and hold while breathing steadily.', 'Keep knees less bent and hold for less time.', 'Do not hold your breath; stop for knee pain, numbness, or dizziness.', 0, 30),
  ('calf-raise', 'Calf raise', 'Legs', 'Stand tall and rise onto the balls of your feet, then lower slowly.', 'Hold a wall for balance.', 'Use a stable surface and avoid bouncing.', 15, 25),
  ('plank', 'Forearm plank', 'Abs/Core', 'Rest on forearms and toes with a straight line from shoulders to heels; brace gently and breathe.', 'Set knees down or hold for a shorter interval.', 'Do not let your lower back sag; stop if you feel back pain.', 0, 30),
  ('dead-bug', 'Dead bug', 'Abs/Core', 'Lie on your back with arms up and knees bent. Slowly extend opposite arm and leg, then switch.', 'Move one limb at a time with a small range.', 'Keep your lower back comfortable and stop if it hurts.', 8, 35),
  ('sit-up', 'Sit-up', 'Abs/Core', 'Lie on your back with knees bent. Brace your middle and curl up only as far as comfortable.', 'Use a small crunch with hands reaching forward.', 'Do not pull your head or neck; stop for neck or back pain.', 8, 35),
  ('bicycle-crunch', 'Bicycle crunch', 'Abs/Core', 'Lie back and alternate bringing one knee inward while rotating the opposite shoulder gently.', 'Keep one foot down and make a smaller rotation.', 'Keep movements controlled and do not pull on your neck.', 8, 35),
  ('jumping-jack', 'Jumping jack', 'Cardio', 'Step or jump feet apart while raising arms, then return to the start position.', 'Step one foot out at a time without jumping.', 'Use a clear non-slip floor and choose the low-impact step as needed.', 0, 30),
  ('high-knees', 'High knees', 'Cardio', 'Jog in place, lifting alternating knees to a comfortable height and moving arms naturally.', 'March in place at a steady pace.', 'Keep a clear area; slow down if dizzy or unusually short of breath.', 0, 30),
  ('mountain-climber', 'Mountain climber', 'Cardio', 'Start in a strong high plank and alternate bringing knees toward your chest.', 'Step knees in slowly or elevate hands against a stable wall.', 'Keep shoulders comfortable and avoid bouncing your lower back.', 8, 30),
  ('burpee', 'Burpee', 'Full Body', 'Squat and place hands down, step or jump back to a plank, return feet, and stand.', 'Step feet back one at a time and skip the jump.', 'Use a clear area; stop for pain, dizziness, or loss of control.', 5, 40),
  ('bear-crawl', 'Bear crawl hold', 'Full Body', 'On hands and knees, tuck toes and hover knees just off the floor while keeping your back steady.', 'Keep knees down and practice a short hold.', 'Keep wrists comfortable and stop if you feel joint pain.', 0, 25),
  ('inchworm', 'Inchworm', 'Full Body', 'Hinge forward, walk hands out to a comfortable plank, then walk hands back and stand.', 'Bend knees and walk hands only partway out.', 'Move slowly and do not force a hamstring stretch.', 5, 40),
  ('cat-cow', 'Cat-cow', 'Stretching', 'On hands and knees, gently round your back, then lengthen it within a comfortable range.', 'Use a smaller range or sit upright and gently round the spine.', 'Move without forcing end ranges; stop if this causes pain.', 0, 30),
  ('child-pose', 'Child’s pose', 'Stretching', 'Kneel and sit hips toward heels while reaching arms forward; breathe gently.', 'Keep hips higher or rest arms alongside your body.', 'Skip or modify if kneeling or this position is uncomfortable.', 0, 30),
  ('hamstring-stretch', 'Standing hamstring stretch', 'Stretching', 'Place one heel forward with a soft knee and hinge at the hips until you feel a gentle stretch.', 'Keep the stance short and hold a wall for balance.', 'Do not bounce or force the stretch; stop for sharp pain.', 0, 30),
  ('shoulder-stretch', 'Shoulder reach', 'Stretching', 'Bring one arm across your chest and use the other arm for a gentle, comfortable hold.', 'Use a shorter, relaxed hold.', 'Do not pull on the joint or continue if you feel pain.', 0, 25);

notify pgrst, 'reload schema';
commit;
