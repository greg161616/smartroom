-- Notify eligible household members when a Moment is shared, and expire peek eligibility after 24 hours.
-- Requires migrations 027.sql and 028.sql.
begin;

alter table public.notifications
  drop constraint if exists notifications_source_type_check;
alter table public.notifications
  add constraint notifications_source_type_check
  check (source_type in (
    'manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test',
    'shared_notification', 'moment_capture', 'note_activity',
    'schedule_activity', 'workout_activity', 'voice_note_activity',
    'app_update', 'moment_shared'
  ));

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
      case when p_module_key in ('iot', 'calendar', 'workouts', 'activity') then p_module_key end,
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
    join public.household_module_access a
      on a.owner_id = m.owner_id and a.member_id = m.member_id
      and a.module_key = 'activity' and a.enabled
    where m.owner_id = new.owner_id
      and m.shared_notifications_enabled
      and (
        v_module_key is null
        or exists (
          select 1 from public.household_module_access a
          where a.owner_id = m.owner_id and a.member_id = m.member_id
            and a.module_key = v_module_key and a.enabled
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

create function public.notify_moment_shared_members()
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
  join public.household_module_access module_access
    on module_access.owner_id = recipient.owner_id
    and module_access.member_id = recipient.member_id
    and module_access.module_key = 'moments'
    and module_access.enabled
  where recipient.owner_id = new.user_id
    and recipient.member_id is distinct from new.posted_by
    and recipient.shared_notifications_enabled
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;

  return new;
end;
$$;

create trigger moments_notify_shared_members
  after insert on public.moments
  for each row execute function public.notify_moment_shared_members();
revoke all on function public.notify_moment_shared_members() from public, anon, authenticated;

create or replace function public.list_unseen_moments(p_owner_id uuid, p_limit integer default 100)
returns table(
  id uuid,
  user_id uuid,
  posted_by uuid,
  object_key text,
  caption text,
  file_size integer,
  mime_type text,
  is_favorite boolean,
  captured_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.has_household_module_access(p_owner_id, 'moments') then
    raise exception 'Moment access denied' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid moment feed limit' using errcode = '22023';
  end if;

  return query
    select m.id, m.user_id, m.posted_by, m.object_key, m.caption, m.file_size,
      m.mime_type, m.is_favorite, m.captured_at, m.created_at, m.updated_at
    from public.moments m
    where m.user_id = p_owner_id
      and m.posted_by is distinct from auth.uid()
      and m.created_at > now() - interval '24 hours'
      and not exists (
        select 1 from public.moment_views v
        where v.moment_id = m.id and v.viewer_id = auth.uid()
      )
    order by m.captured_at desc, m.created_at desc
    limit p_limit;
end;
$$;

notify pgrst, 'reload schema';
commit;
