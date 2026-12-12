-- Publish successful EAS APK builds and notify Android app installations.
begin;

alter table public.notifications
  drop constraint if exists notifications_source_type_check;
alter table public.notifications
  add constraint notifications_source_type_check
  check (source_type in (
    'manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test',
    'shared_notification', 'moment_capture', 'note_activity',
    'schedule_activity', 'workout_activity', 'voice_note_activity', 'app_update'
  ));

alter table app_push.devices
  add column platform text check (platform is null or platform in ('android', 'ios'));

create function public.register_app_push_device(p_token text, p_platform text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session uuid := (auth.jwt()->>'session_id')::uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from auth.sessions where id = v_session and user_id = auth.uid()
  ) then
    raise exception 'An active session is required' using errcode = '42501';
  end if;
  if p_token is null then
    delete from app_push.devices where session_id = v_session;
    return;
  end if;
  if p_platform is null or p_platform not in ('android', 'ios') then
    raise exception 'Invalid app platform' using errcode = '22023';
  end if;
  if length(p_token) > 256 or p_token !~ '^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$' then
    raise exception 'Invalid Expo push token' using errcode = '22023';
  end if;

  delete from app_push.devices where token = p_token and session_id <> v_session;
  insert into app_push.devices(session_id, token, platform)
    values (v_session, p_token, p_platform)
    on conflict (session_id) do update
      set token = excluded.token, platform = excluded.platform;
end;
$$;

revoke all on function public.register_app_push_device(text, text) from public, anon;
grant execute on function public.register_app_push_device(text, text) to authenticated;

create table public.app_releases (
  id uuid primary key default gen_random_uuid(),
  eas_build_id uuid not null unique,
  platform text not null check (platform = 'android'),
  channel text not null check (channel = 'production'),
  app_version text not null check (length(trim(app_version)) between 1 and 64),
  build_number integer not null check (build_number > 0),
  storage_path text not null unique
    check (storage_path ~ '^app-releases/[0-9a-f-]{36}\.apk$'),
  release_notes text not null default '' check (length(release_notes) <= 500),
  published_at timestamptz not null default now(),
  unique (platform, channel, build_number)
);

create index app_releases_latest_idx
  on public.app_releases (platform, channel, build_number desc);

alter table public.app_releases enable row level security;
revoke all on public.app_releases from anon, authenticated;
grant select on public.app_releases to authenticated;
grant select, insert on public.app_releases to service_role;

create policy app_releases_read_production on public.app_releases
  for select to authenticated
  using (platform = 'android' and channel = 'production');

create function public.notify_android_app_release()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_body text;
begin
  v_body := 'SmartRoom version ' || new.app_version || ' is ready to download.';
  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id,
    dedupe_key, data, scheduled_at
  )
  select distinct
    sessions.user_id,
    v_body,
    'SmartRoom update available',
    v_body,
    'active',
    'app_update',
    new.id,
    'app-update:' || new.id::text,
    jsonb_build_object(
      'path', '/settings',
      'type', 'native_app_update',
      'release_id', new.id,
      'platform', new.platform
    ),
    now()
  from app_push.devices devices
  join auth.sessions sessions on sessions.id = devices.session_id
  where devices.platform = 'android'
    and (sessions.not_after is null or sessions.not_after > now())
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;

  return new;
end;
$$;

create trigger app_releases_notify_android
  after insert on public.app_releases
  for each row execute function public.notify_android_app_release();

revoke all on function public.notify_android_app_release() from public, anon, authenticated;

create or replace function app_push.queue_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status <> 'active' then
    return new;
  end if;

  if tg_op = 'INSERT' and new.source_type not in ('shared_notification', 'app_update') then
    insert into public.notifications (
      owner_id, message, title, body, status, source_type, dedupe_key, data, scheduled_at
    )
    select m.member_id, new.body, new.title, new.body, 'active', 'shared_notification',
      'shared:' || new.id::text || ':' || m.member_id::text,
      jsonb_build_object(
        'path', '/activity?section=notifications',
        'shared', true,
        'source_type', new.source_type
      ),
      new.scheduled_at
    from public.notification_share_members m
    where m.owner_id = new.owner_id and m.shared_notifications_enabled
    on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;
  end if;

  insert into app_push.deliveries (
    notification_id, session_id, delivery_revision
  )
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

notify pgrst, 'reload schema';
commit;
