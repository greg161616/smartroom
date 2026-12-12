-- Limit required gender choices and make non-restricted household modules automatic.
begin;

update public.profiles
set gender = null
where gender is not null and gender not in ('female', 'male');

alter table public.profiles
  drop constraint profiles_gender_allowed;
alter table public.profiles
  add constraint profiles_gender_allowed
  check (gender is null or gender in ('female', 'male'));

create or replace function public.save_my_profile(
  p_display_name text,
  p_birthday date,
  p_gender text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_display_name is null or char_length(trim(p_display_name)) not between 1 and 80 then
    raise exception 'Name must be between 1 and 80 characters' using errcode = '22023';
  end if;
  if p_birthday is null or p_birthday > current_date then
    raise exception 'Enter a valid birthday that is not in the future' using errcode = '22023';
  end if;
  if p_gender is null or p_gender not in ('female', 'male') then
    raise exception 'Choose Male or Female' using errcode = '22023';
  end if;

  insert into public.profiles(id, display_name, birthday, gender)
  values (v_user_id, trim(p_display_name), p_birthday, p_gender)
  on conflict (id) do update
    set display_name = excluded.display_name,
        birthday = excluded.birthday,
        gender = excluded.gender;
end;
$$;
revoke all on function public.save_my_profile(text, date, text) from public, anon;
grant execute on function public.save_my_profile(text, date, text) to authenticated;

create or replace function public.has_household_module_access(p_owner_id uuid, p_module_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and p_module_key in ('iot', 'salary', 'notes', 'calendar', 'workouts', 'moments', 'activity', 'other')
    and (
      auth.uid() = p_owner_id
      or exists (
        select 1
        from public.notification_share_members m
        where m.owner_id = p_owner_id
          and m.member_id = auth.uid()
          and (
            p_module_key not in ('iot', 'salary', 'other')
            or exists (
              select 1
              from public.household_module_access a
              where a.owner_id = m.owner_id
                and a.member_id = m.member_id
                and a.module_key = p_module_key
                and a.enabled
            )
          )
      )
    );
$$;
revoke all on function public.has_household_module_access(uuid, text) from public, anon;
grant execute on function public.has_household_module_access(uuid, text) to authenticated;

create or replace function public.list_smartroom_workspaces()
returns table(owner_id uuid, display_name text, is_owner boolean, modules text[])
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid(), coalesce(nullif(trim(p.display_name), ''), 'My workspace'), true,
    array['iot', 'salary', 'notes', 'calendar', 'workouts', 'moments', 'activity', 'other']::text[]
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = auth.uid()
    and not exists (
      select 1 from public.notification_share_members m where m.member_id = auth.uid()
    )
  union all
  select m.owner_id, coalesce(nullif(trim(p.display_name), ''), 'Shared workspace'), false,
    array['activity', 'calendar', 'moments', 'notes', 'workouts']::text[]
      || coalesce(
        array_agg(a.module_key order by a.module_key)
          filter (where a.enabled and a.module_key in ('iot', 'salary', 'other')),
        '{}'::text[]
      )
  from public.notification_share_members m
  left join public.profiles p on p.id = m.owner_id
  left join public.household_module_access a
    on a.owner_id = m.owner_id and a.member_id = m.member_id
  where m.member_id = auth.uid()
  group by m.owner_id, p.display_name;
$$;
revoke all on function public.list_smartroom_workspaces() from public, anon;
grant execute on function public.list_smartroom_workspaces() to authenticated;

create or replace function public.list_household_access_members(p_owner_id uuid)
returns table(member_id uuid, member_email text, display_name text, modules text[])
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or auth.uid() <> p_owner_id then
    raise exception 'Only the workspace owner can manage access' using errcode = '42501';
  end if;
  return query
    select m.member_id, u.email::text,
      coalesce(nullif(trim(p.display_name), ''), 'SmartRoom member'),
      array['activity', 'calendar', 'moments', 'notes', 'workouts']::text[]
        || coalesce(
          array_agg(a.module_key order by a.module_key)
            filter (where a.enabled and a.module_key in ('iot', 'salary', 'other')),
          '{}'::text[]
        )
    from public.notification_share_members m
    join auth.users u on u.id = m.member_id
    left join public.profiles p on p.id = m.member_id
    left join public.household_module_access a
      on a.owner_id = m.owner_id and a.member_id = m.member_id
    where m.owner_id = p_owner_id
    group by m.member_id, u.email, p.display_name
    order by min(m.joined_at);
end;
$$;
revoke all on function public.list_household_access_members(uuid) from public, anon;
grant execute on function public.list_household_access_members(uuid) to authenticated;

create or replace function public.set_household_module_access(
  p_member_id uuid,
  p_module_key text,
  p_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := auth.uid();
begin
  if v_owner_id is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_member_id is null or p_module_key is null
    or p_module_key not in ('iot', 'salary', 'other') or p_enabled is null then
    raise exception 'Only IoT, Salary, and Other module permissions can be changed' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.notification_share_members
    where owner_id = v_owner_id and member_id = p_member_id
  ) then
    raise exception 'Household member not found' using errcode = '42501';
  end if;
  insert into public.household_module_access(owner_id, member_id, module_key, enabled)
  values (v_owner_id, p_member_id, p_module_key, p_enabled)
  on conflict (owner_id, member_id, module_key)
  do update set enabled = excluded.enabled, updated_at = now();
end;
$$;
revoke all on function public.set_household_module_access(uuid, text, boolean) from public, anon;
grant execute on function public.set_household_module_access(uuid, text, boolean) to authenticated;

create or replace function public.household_notification_module_key(
  p_source_type text, p_dedupe_key text, p_module_key text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_source_type
    when 'salary' then 'salary'
    when 'workout' then 'workouts'
    when 'workout_activity' then 'workouts'
    when 'calendar_event' then 'calendar'
    when 'attendance' then 'calendar'
    when 'moment_capture' then 'moments'
    when 'moment_shared' then 'moments'
    when 'note_activity' then 'notes'
    when 'voice_note_activity' then 'notes'
    when 'schedule_activity' then coalesce(
      case when p_module_key in ('iot', 'salary', 'other', 'calendar', 'workouts', 'activity') then p_module_key end,
      case
        when p_dedupe_key like 'device-schedule-added:%' then 'iot'
        when p_dedupe_key like 'calendar-event-added:%' then 'calendar'
        when p_dedupe_key like 'workout-schedule-added:%' then 'workouts'
        when p_dedupe_key like 'automation-added:%' then 'activity'
      end,
      'unknown'
    )
    else null
  end;
$$;
revoke all on function public.household_notification_module_key(text, text, text)
  from public, anon, authenticated;

create or replace function app_push.queue_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_module_key text;
begin
  if new.status <> 'active' then
    return new;
  end if;

  v_module_key := public.household_notification_module_key(new.source_type, new.dedupe_key, null);

  if tg_op = 'INSERT' and new.source_type not in ('shared_notification', 'app_update', 'moment_shared') then
    insert into public.notifications (
      owner_id, message, title, body, status, source_type, dedupe_key, data, scheduled_at
    )
    select m.member_id, new.body, new.title, new.body, 'active', 'shared_notification',
      'shared:' || new.id::text || ':' || m.member_id::text,
      jsonb_build_object(
        'path', '/activity?section=notifications',
        'shared', true,
        'source_type', new.source_type,
        'workspace_owner_id', new.owner_id,
        'module_key', v_module_key
      ),
      new.scheduled_at
    from public.notification_share_members m
    where m.owner_id = new.owner_id
      and m.shared_notifications_enabled
      and (
        v_module_key is null
        or (
          v_module_key in ('iot', 'salary', 'notes', 'calendar', 'workouts', 'moments', 'activity', 'other')
          and (
            v_module_key not in ('iot', 'salary', 'other')
            or exists (
              select 1 from public.household_module_access a
              where a.owner_id = m.owner_id and a.member_id = m.member_id
                and a.module_key = v_module_key and a.enabled
            )
          )
        )
      )
    on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;
  end if;

  insert into app_push.deliveries(notification_id, session_id, delivery_revision)
  select new.id, sessions.id, new.delivery_revision
  from auth.sessions sessions
  join app_push.devices devices on devices.session_id = sessions.id
  where sessions.user_id = new.owner_id
    and (sessions.not_after is null or sessions.not_after > now())
    and (new.source_type <> 'app_update' or devices.platform = 'android')
  on conflict do nothing;

  perform app_push.dispatch();
  return new;
end;
$$;

create or replace function public.notify_moment_shared_members()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message text;
begin
  select coalesce(nullif(trim(p.display_name), ''), 'Someone') || ' shared a moment'
  into v_message
  from public.profiles p
  where p.id = new.posted_by;
  v_message := coalesce(v_message, 'Someone shared a moment');

  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id,
    dedupe_key, data, scheduled_at
  )
  select
    recipient.member_id,
    v_message,
    'New moment',
    v_message,
    'active',
    'moment_shared',
    new.id,
    'moment-shared:' || new.id::text || ':' || recipient.member_id::text,
    jsonb_build_object(
      'path', '/notes',
      'type', 'moment_shared',
      'momentId', new.id,
      'workspaceOwnerId', new.user_id
    ),
    now()
  from public.notification_share_members recipient
  where recipient.owner_id = new.user_id
    and recipient.member_id is distinct from new.posted_by
    and recipient.shared_notifications_enabled
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;

  return new;
end;
$$;
revoke all on function public.notify_moment_shared_members() from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
