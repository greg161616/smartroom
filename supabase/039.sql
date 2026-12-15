-- Add account-owned weekly workout schedules while preserving legacy schedule rows.
begin;

alter table public.workout_schedules
  add column if not exists user_id uuid references auth.users(id) on delete cascade,
  add column if not exists day_of_week smallint,
  add column if not exists workout_time time,
  add column if not exists focus text[] not null default '{}',
  add column if not exists is_rest_day boolean not null default false,
  add column if not exists repeat_weekly boolean not null default true,
  add column if not exists updated_at timestamptz not null default now();

alter table public.workout_schedules
  add constraint workout_schedules_day_of_week_check
    check (day_of_week is null or day_of_week between 1 and 7),
  add constraint workout_schedules_focus_count_check
    check (cardinality(focus) <= 16),
  add constraint workout_schedules_account_day_check
    check (
      (user_id is null and day_of_week is null and workout_time is null)
      or (user_id = owner_id and day_of_week is not null and workout_time is not null)
    ),
  add constraint workout_schedules_rest_day_check
    check (not is_rest_day or (cardinality(focus) = 0 and not reminder_enabled));

create unique index workout_schedules_user_weekday_unique
  on public.workout_schedules (user_id, day_of_week);

create table public.workout_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reminders_enabled boolean not null default true,
  vibration_enabled boolean not null default true,
  sound_enabled boolean not null default true,
  snooze_minutes integer not null default 10 check (snooze_minutes in (5, 10, 15, 30)),
  preferred_app text not null default 'homeworkout.homeworkouts.noequipment',
  timezone text not null default 'UTC',
  updated_at timestamptz not null default now(),
  check (length(trim(timezone)) between 1 and 100)
);

alter table public.workout_settings enable row level security;
revoke all on public.workout_settings from anon, authenticated;
grant select, insert, update, delete on public.workout_settings to authenticated;

create policy workout_settings_account_owner on public.workout_settings
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists workout_schedules_member_access on public.workout_schedules;
drop policy if exists workout_schedules_select_own on public.workout_schedules;
drop policy if exists workout_schedules_insert_own on public.workout_schedules;
drop policy if exists workout_schedules_update_own on public.workout_schedules;
drop policy if exists workout_schedules_delete_own on public.workout_schedules;

create policy workout_schedules_account_owner on public.workout_schedules
  for all to authenticated
  using (user_id = (select auth.uid()) and owner_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and owner_id = (select auth.uid()));

create policy workout_schedules_legacy_owner_read on public.workout_schedules
  for select to authenticated
  using (user_id is null and owner_id = (select auth.uid()));

drop trigger if exists workout_schedules_activity_notification on public.workout_schedules;

create function public.set_workout_schedule_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger workout_schedules_set_updated_at
  before update on public.workout_schedules
  for each row execute function public.set_workout_schedule_updated_at();

create trigger workout_settings_set_updated_at
  before update on public.workout_settings
  for each row execute function public.set_workout_schedule_updated_at();

with expanded as (
  select
    old.owner_id as user_id,
    day.day_of_week,
    old.scheduled_time,
    nullif(trim(old.routine_name), '') as focus_name,
    old.enabled and old.reminder_enabled as reminder_enabled,
    old.timezone
  from public.workout_schedules old
  cross join lateral generate_series(1, 7) as day(day_of_week)
  where old.user_id is null
    and old.owner_id is not null
    and (
      old.frequency = 'daily'
      or (
        old.frequency = 'weekly'
        and day.day_of_week = case when old.weekday = 0 then 7 else old.weekday end
      )
    )
),
weekly as (
  select
    user_id,
    day_of_week,
    min(scheduled_time) as workout_time,
    case
      when bool_and(lower(focus_name) = 'rest day') then '{}'::text[]
      else coalesce(
        array_agg(distinct focus_name order by focus_name)
          filter (where focus_name is not null and lower(focus_name) <> 'rest day'),
        '{}'::text[]
      )
    end as focus,
    coalesce(bool_and(lower(focus_name) = 'rest day') filter (where focus_name is not null), false) as is_rest_day,
    bool_or(reminder_enabled) as reminder_enabled,
    min(timezone) as timezone
  from expanded
  group by user_id, day_of_week
)
insert into public.workout_schedules (
  owner_id, user_id, day_of_week, workout_time, focus, is_rest_day,
  reminder_enabled, repeat_weekly, routine_name, frequency, weekday,
  scheduled_time, timezone, enabled, browser_notifications,
  reminder_offset_minutes, next_reminder_at
)
select
  weekly.user_id,
  weekly.user_id,
  weekly.day_of_week,
  weekly.workout_time,
  weekly.focus,
  weekly.is_rest_day,
  weekly.reminder_enabled and not weekly.is_rest_day,
  true,
  case when weekly.is_rest_day then 'Rest Day' else array_to_string(weekly.focus, ' & ') end,
  'weekly',
  case when weekly.day_of_week = 7 then 0 else weekly.day_of_week end,
  weekly.workout_time,
  coalesce(weekly.timezone, 'UTC'),
  not weekly.is_rest_day,
  weekly.reminder_enabled and not weekly.is_rest_day,
  0,
  now()
from weekly
on conflict (user_id, day_of_week) do nothing;

insert into public.workout_settings (user_id, timezone)
select owner_id, coalesce(min(timezone), 'UTC')
from public.workout_schedules
where owner_id is not null
group by owner_id
on conflict (user_id) do nothing;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'workout_schedules'
    ) then
      alter publication supabase_realtime add table public.workout_schedules;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'workout_settings'
    ) then
      alter publication supabase_realtime add table public.workout_settings;
    end if;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
