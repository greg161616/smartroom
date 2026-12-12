-- Push every app notification to registered sessions and support opted-in household sharing.
-- Requires 016.sql and 017.sql. If applying 018.sql, do so before this migration.
begin;

create extension if not exists pgcrypto with schema extensions;

create table public.notification_share_members (
  owner_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  shared_notifications_enabled boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (owner_id, member_id),
  check (owner_id <> member_id)
);

create table public.notification_share_invites (
  code_hash bytea primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index notification_share_invites_owner_idx
  on public.notification_share_invites (owner_id, expires_at);

alter table public.notification_share_members enable row level security;
alter table public.notification_share_invites enable row level security;
revoke all on public.notification_share_members, public.notification_share_invites from anon, authenticated;
grant select on public.notification_share_members to authenticated;

create policy notification_share_members_select_own on public.notification_share_members
  for select to authenticated
  using (owner_id = (select auth.uid()) or member_id = (select auth.uid()));

create function public.create_notification_share_invite()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_code text;
begin
  if v_owner is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  delete from public.notification_share_invites
    where owner_id = v_owner and expires_at <= now();
  v_code := lower(replace(gen_random_uuid()::text, '-', ''));
  insert into public.notification_share_invites(code_hash, owner_id, expires_at)
    values (extensions.digest(convert_to(v_code, 'UTF8'), 'sha256'), v_owner, now() + interval '24 hours');
  return v_code;
end;
$$;

create function public.accept_notification_share_invite(p_code text, p_receive_notifications boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid := auth.uid();
  v_invite public.notification_share_invites%rowtype;
begin
  if v_member is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_code is null or p_code !~ '^[0-9a-fA-F]{32}$' then
    raise exception 'Invalid or expired invite code' using errcode = '22023';
  end if;
  select * into v_invite
    from public.notification_share_invites
    where code_hash = extensions.digest(convert_to(lower(p_code), 'UTF8'), 'sha256')
      and expires_at > now()
    for update;
  if not found or v_invite.owner_id = v_member then
    raise exception 'Invalid or expired invite code' using errcode = '22023';
  end if;
  insert into public.notification_share_members(owner_id, member_id, shared_notifications_enabled)
    values (v_invite.owner_id, v_member, coalesce(p_receive_notifications, false))
    on conflict (owner_id, member_id)
    do update set shared_notifications_enabled = excluded.shared_notifications_enabled;
  delete from public.notification_share_invites where code_hash = v_invite.code_hash;
  return v_invite.owner_id;
end;
$$;

create function public.set_shared_notifications_enabled(p_owner_id uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  update public.notification_share_members
    set shared_notifications_enabled = coalesce(p_enabled, false)
    where owner_id = p_owner_id and member_id = auth.uid();
  if not found then
    raise exception 'Household membership not found' using errcode = '42501';
  end if;
end;
$$;

create function public.remove_notification_share(p_owner_id uuid, p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if auth.uid() = p_owner_id then
    delete from public.notification_share_members
      where owner_id = p_owner_id and member_id = p_member_id;
  elsif auth.uid() = p_member_id then
    delete from public.notification_share_members
      where owner_id = p_owner_id and member_id = p_member_id;
  else
    raise exception 'Household membership access denied' using errcode = '42501';
  end if;
  if not found then
    raise exception 'Household membership not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.create_notification_share_invite() from public, anon;
revoke all on function public.accept_notification_share_invite(text, boolean) from public, anon;
revoke all on function public.set_shared_notifications_enabled(uuid, boolean) from public, anon;
revoke all on function public.remove_notification_share(uuid, uuid) from public, anon;
grant execute on function public.create_notification_share_invite() to authenticated;
grant execute on function public.accept_notification_share_invite(text, boolean) to authenticated;
grant execute on function public.set_shared_notifications_enabled(uuid, boolean) to authenticated;
grant execute on function public.remove_notification_share(uuid, uuid) to authenticated;

create schema app_push;
revoke all on schema app_push from public, anon, authenticated;

create table app_push.devices (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  token text not null unique
);

create table app_push.deliveries (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  session_id uuid not null references app_push.devices(session_id) on delete cascade,
  delivery_revision integer not null check (delivery_revision > 0),
  created_at timestamptz not null default now(),
  next_attempt timestamptz default now(),
  attempts integer not null default 0,
  request_id bigint,
  requested_at timestamptz,
  sent_token text,
  ticket_id text,
  last_error text,
  primary key (notification_id, session_id, delivery_revision)
);
create index app_push_due_idx on app_push.deliveries(next_attempt) where next_attempt is not null;

do $$
begin
  if to_regclass('moment_push.devices') is not null then
    insert into app_push.devices(session_id, token)
      select session_id, token from moment_push.devices
      on conflict do nothing;
  end if;
end;
$$;

create function public.register_app_push_device(p_token text)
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
  if length(p_token) > 256 or p_token !~ '^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$' then
    raise exception 'Invalid Expo push token' using errcode = '22023';
  end if;
  delete from app_push.devices where token = p_token and session_id <> v_session;
  insert into app_push.devices(session_id, token) values (v_session, p_token)
    on conflict (session_id) do update set token = excluded.token;
end;
$$;

create or replace function public.register_moment_push_device(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.register_app_push_device(p_token);
end;
$$;

revoke all on function public.register_app_push_device(text) from public, anon;
revoke all on function public.register_moment_push_device(text) from public, anon;
grant execute on function public.register_app_push_device(text) to authenticated;
grant execute on function public.register_moment_push_device(text) to authenticated;

create function app_push.dispatch()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  d record;
  res record;
  result jsonb;
  problem text;
  headers jsonb := '{"Content-Type":"application/json"}';
  access_token text;
  v_request_id bigint;
begin
  delete from app_push.deliveries
    where next_attempt is null and created_at < now() - interval '30 days';
  if not exists (select 1 from app_push.deliveries where next_attempt <= now()) then
    return;
  end if;
  select decrypted_secret into access_token
    from vault.decrypted_secrets where name = 'expo_push_access_token' limit 1;
  if access_token is not null then
    headers := headers || jsonb_build_object('Authorization', 'Bearer ' || access_token);
  end if;

  for d in
    select q.*, dev.token
      from app_push.deliveries q
      join app_push.devices dev using (session_id)
      join auth.sessions s on s.id = q.session_id
      where q.next_attempt <= now() and (s.not_after is null or s.not_after > now())
      order by q.next_attempt
      limit 100
      for update of q skip locked
  loop
    if d.created_at < now() - interval '24 hours' then
      update app_push.deliveries
        set next_attempt = null, last_error = coalesce(last_error, 'Expired')
        where notification_id = d.notification_id
          and session_id = d.session_id and delivery_revision = d.delivery_revision;
      continue;
    end if;
    if d.request_id is null then
      if d.ticket_id is null then
        v_request_id := net.http_post(
          url := 'https://exp.host/--/api/v2/push/send',
          headers := headers,
          body := jsonb_build_array(jsonb_build_object(
            'to', d.token,
            'title', (select title from public.notifications where id = d.notification_id),
            'body', (select body from public.notifications where id = d.notification_id),
            'sound', 'default',
            'channelId', 'default',
            'priority', 'high',
            'data', coalesce((
              select data
                || jsonb_build_object(
                  'path',
                  coalesce(
                    data->>'path',
                    case when source_type = 'moment_capture'
                      then '/notes' else '/activity?section=notifications' end
                  ),
                  'notificationId', id
                )
                from public.notifications where id = d.notification_id
            ), '{}'::jsonb)
          )),
          timeout_milliseconds := 10000
        );
      else
        v_request_id := net.http_post(
          url := 'https://exp.host/--/api/v2/push/getReceipts',
          headers := headers,
          body := jsonb_build_object('ids', jsonb_build_array(d.ticket_id)),
          timeout_milliseconds := 10000
        );
      end if;
      update app_push.deliveries q
        set request_id = v_request_id,
            requested_at = now(),
            next_attempt = now() + interval '20 seconds',
            attempts = attempts + 1,
            sent_token = case when d.ticket_id is null then d.token else d.sent_token end
        where q.notification_id = d.notification_id
          and q.session_id = d.session_id and q.delivery_revision = d.delivery_revision;
      continue;
    end if;

    select status_code, content into res
      from net._http_response where id = d.request_id;
    if not found and d.requested_at > now() - interval '2 minutes' then
      continue;
    end if;
    result := null;
    if res.status_code = 200 then
      begin
        result := case when d.ticket_id is null
          then res.content::jsonb->'data'->0
          else res.content::jsonb->'data'->d.ticket_id
        end;
      exception when invalid_text_representation then
        result := null;
      end;
    end if;
    if result->>'status' = 'ok' and (d.ticket_id is not null or result->>'id' is not null) then
      update app_push.deliveries
        set request_id = null,
            last_error = null,
            attempts = 0,
            ticket_id = coalesce(d.ticket_id, result->>'id'),
            next_attempt = case when d.ticket_id is null then now() + interval '15 minutes' end
        where notification_id = d.notification_id
          and session_id = d.session_id and delivery_revision = d.delivery_revision;
      continue;
    end if;
    problem := coalesce(result->'details'->>'error', 'HTTP ' || res.status_code, 'No response');
    if problem = 'DeviceNotRegistered' then
      delete from app_push.devices where session_id = d.session_id and token = d.sent_token;
    end if;
    update app_push.deliveries
      set request_id = null,
          last_error = problem,
          ticket_id = case when problem in ('MessageRateExceeded', 'DeviceNotRegistered') then null else d.ticket_id end,
          next_attempt = case
            when problem in ('DeviceNotRegistered', 'MessageRateExceeded')
              or res.status_code is null or res.status_code >= 500 or res.status_code = 429
              or (res.status_code = 200 and result is null)
            then now() + make_interval(mins => least(30, 1 << least(d.attempts, 5)))
          end
      where notification_id = d.notification_id
        and session_id = d.session_id and delivery_revision = d.delivery_revision;
  end loop;
end;
$$;

create function app_push.queue_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status <> 'active' then
    return new;
  end if;

  if tg_op = 'INSERT' and new.source_type <> 'shared_notification' then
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
  select new.id, s.id, new.delivery_revision
    from auth.sessions s
    join app_push.devices d on d.session_id = s.id
    where s.user_id = new.owner_id
      and (s.not_after is null or s.not_after > now())
  on conflict do nothing;

  perform app_push.dispatch();
  return new;
end;
$$;

drop trigger if exists notifications_push_delivery on public.notifications;
create trigger notifications_push_delivery
  after insert or update of status, delivery_revision on public.notifications
  for each row
  when (new.status = 'active')
  execute function app_push.queue_notification();

alter table public.notifications drop constraint if exists notifications_source_type_check;
alter table public.notifications add constraint notifications_source_type_check
  check (source_type in ('manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test', 'shared_notification', 'moment_capture'));

create or replace function public.queue_moment_capture_push(p_user_id uuid, p_moment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.moments where id = p_moment_id and user_id = p_user_id
  ) then
    raise exception 'Moment not found' using errcode = '22023';
  end if;
  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id, dedupe_key, data, scheduled_at
  ) values (
    p_user_id,
    'A new photo was captured in your SmartRoom household.',
    'Instant Capture',
    'A new photo was captured in your SmartRoom household.',
    'active',
    'moment_capture',
    p_moment_id,
    'moment-capture:' || p_moment_id::text,
    jsonb_build_object('path', '/notes', 'type', 'moment_capture'),
    now()
  )
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;
end;
$$;

revoke all on function public.queue_moment_capture_push(uuid, uuid) from public, anon, authenticated;
grant execute on function public.queue_moment_capture_push(uuid, uuid) to service_role;
revoke all on function app_push.dispatch() from public, anon, authenticated;
revoke all on function app_push.queue_notification() from public, anon, authenticated;

select cron.schedule('smartroom-app-push', '* * * * *', 'select app_push.dispatch()');
notify pgrst, 'reload schema';
commit;
