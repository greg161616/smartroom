-- Calendar events, attendance, and persistent reminder settings.
begin;

create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 120),
  description text not null default '',
  event_type text not null check (event_type in ('Personal', 'Work', 'Workout', 'Reminder')),
  start_at timestamptz not null,
  end_at timestamptz not null,
  all_day boolean not null default false,
  recurrence text not null default 'none' check (recurrence in ('none', 'daily', 'weekly')),
  recurrence_until date,
  color text not null default '#A855F7' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  timezone text not null default 'Asia/Manila' check (timezone = 'Asia/Manila'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_at > start_at)
);

create table public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  work_date date not null,
  status text not null check (status in ('present', 'absent', 'late', 'leave', 'rest_day')),
  time_in timestamptz,
  time_out timestamptz,
  break_minutes integer not null default 0 check (break_minutes between 0 and 720),
  worked_minutes integer generated always as (
    case
      when time_in is null or time_out is null then 0
      else greatest(0, floor(extract(epoch from (time_out - time_in)) / 60)::integer - break_minutes)
    end
  ) stored,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, work_date),
  check (time_out is null or time_in is not null),
  check (time_in is null or time_out is null or time_out >= time_in)
);

create table public.event_reminders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  event_id uuid not null unique references public.calendar_events(id) on delete cascade,
  offset_minutes integer not null check (offset_minutes in (5, 10, 15, 30, 60)),
  enabled boolean not null default true,
  last_notified_occurrence timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.workout_schedules
  add column reminder_enabled boolean not null default false,
  add column reminder_offset_minutes integer not null default 0
    check (reminder_offset_minutes in (0, 5, 10, 15, 30, 60)),
  add column last_notified_occurrence timestamptz;

update public.workout_schedules
set reminder_enabled = true
where browser_notifications;

create index calendar_events_owner_start_idx on public.calendar_events (owner_id, start_at);
create index attendance_owner_date_idx on public.attendance_records (owner_id, work_date desc);
create index event_reminders_owner_idx on public.event_reminders (owner_id, enabled);
create index workout_schedules_reminders_idx
  on public.workout_schedules (owner_id, reminder_enabled, enabled, next_reminder_at);

alter table public.calendar_events enable row level security;
alter table public.attendance_records enable row level security;
alter table public.event_reminders enable row level security;

revoke all on public.calendar_events, public.attendance_records, public.event_reminders
  from anon, authenticated;
grant select, insert, update, delete on public.calendar_events to authenticated;
grant select, insert, update, delete on public.attendance_records to authenticated;
grant select, insert, update, delete on public.event_reminders to authenticated;

create policy calendar_events_select_own on public.calendar_events
  for select to authenticated using (owner_id = (select auth.uid()));
create policy calendar_events_insert_own on public.calendar_events
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy calendar_events_update_own on public.calendar_events
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
create policy calendar_events_delete_own on public.calendar_events
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy attendance_select_own on public.attendance_records
  for select to authenticated using (owner_id = (select auth.uid()));
create policy attendance_insert_own on public.attendance_records
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy attendance_update_own on public.attendance_records
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
create policy attendance_delete_own on public.attendance_records
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy event_reminders_select_own on public.event_reminders
  for select to authenticated using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_events e
      where e.id = event_id and e.owner_id = (select auth.uid())
    )
  );
create policy event_reminders_insert_own on public.event_reminders
  for insert to authenticated with check (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_events e
      where e.id = event_id and e.owner_id = (select auth.uid())
    )
  );
create policy event_reminders_update_own on public.event_reminders
  for update to authenticated
  using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_events e
      where e.id = event_id and e.owner_id = (select auth.uid())
    )
  )
  with check (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_events e
      where e.id = event_id and e.owner_id = (select auth.uid())
    )
  );
create policy event_reminders_delete_own on public.event_reminders
  for delete to authenticated using (owner_id = (select auth.uid()));

create function public.set_calendar_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create trigger calendar_events_set_updated_at
  before update on public.calendar_events
  for each row execute function public.set_calendar_updated_at();
create trigger attendance_records_set_updated_at
  before update on public.attendance_records
  for each row execute function public.set_calendar_updated_at();
create trigger event_reminders_set_updated_at
  before update on public.event_reminders
  for each row execute function public.set_calendar_updated_at();

create function public.claim_calendar_reminder(p_reminder uuid, p_occurrence timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_occurrence is null then
    raise exception 'Login and occurrence are required' using errcode = '42501';
  end if;
  update public.event_reminders r
  set last_notified_occurrence = p_occurrence
  from public.calendar_events e
  where r.id = p_reminder
    and r.event_id = e.id
    and r.owner_id = auth.uid()
    and e.owner_id = auth.uid()
    and r.enabled
    and r.last_notified_occurrence is distinct from p_occurrence;
  return found;
end;
$$;

create function public.claim_workout_schedule_reminder(p_schedule uuid, p_occurrence timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_occurrence is null then
    raise exception 'Login and occurrence are required' using errcode = '42501';
  end if;
  update public.workout_schedules
  set last_notified_occurrence = p_occurrence
  where id = p_schedule
    and owner_id = auth.uid()
    and enabled
    and reminder_enabled
    and last_notified_occurrence is distinct from p_occurrence;
  return found;
end;
$$;

revoke all on function public.claim_calendar_reminder(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.claim_workout_schedule_reminder(uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_calendar_reminder(uuid, timestamptz) to authenticated;
grant execute on function public.claim_workout_schedule_reminder(uuid, timestamptz) to authenticated;

notify pgrst, 'reload schema';
commit;
