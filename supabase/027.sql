-- Owner-controlled access for separate SmartRoom accounts.
-- Requires 024.sql and the private-module migrations through 026.sql.
begin;

create table public.household_module_access (
  owner_id uuid not null,
  member_id uuid not null,
  module_key text not null check (module_key in (
    'iot', 'salary', 'notes', 'calendar', 'workouts', 'moments', 'activity', 'other'
  )),
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (owner_id, member_id, module_key),
  foreign key (owner_id, member_id)
    references public.notification_share_members(owner_id, member_id) on delete cascade
);

alter table public.household_module_access enable row level security;
revoke all on public.household_module_access from public, anon, authenticated;
grant select on public.household_module_access to authenticated;

create policy household_module_access_read_member_or_owner
  on public.household_module_access
  for select to authenticated
  using (owner_id = (select auth.uid()) or member_id = (select auth.uid()));

create table public.household_email_invites (
  token_hash bytea primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  invited_email text not null check (length(invited_email) between 3 and 320),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (invited_email = lower(trim(invited_email)))
);
create index household_email_invites_owner_email_idx
  on public.household_email_invites(owner_id, invited_email, created_at desc);
alter table public.household_email_invites enable row level security;
revoke all on public.household_email_invites from public, anon, authenticated;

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
        join public.household_module_access a
          on a.owner_id = m.owner_id and a.member_id = m.member_id
        where m.owner_id = p_owner_id
          and m.member_id = auth.uid()
          and a.module_key = p_module_key
          and a.enabled
      )
    );
$$;
revoke all on function public.has_household_module_access(uuid, text) from public, anon;
grant execute on function public.has_household_module_access(uuid, text) to authenticated;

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
revoke all on function public.household_notification_module_key(text, text, text)
  from public, anon, authenticated;

create or replace function public.has_household_notification_source_access(
  p_owner_id uuid, p_source_type text, p_dedupe_key text, p_module_key text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when public.household_notification_module_key(p_source_type, p_dedupe_key, p_module_key) is null then true
    else public.has_household_module_access(
      p_owner_id,
      public.household_notification_module_key(p_source_type, p_dedupe_key, p_module_key)
    )
  end;
$$;
revoke all on function public.has_household_notification_source_access(uuid, text, text, text)
  from public, anon;
grant execute on function public.has_household_notification_source_access(uuid, text, text, text)
  to authenticated;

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
    coalesce(array_agg(a.module_key order by a.module_key) filter (where a.enabled), '{}'::text[])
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
      coalesce(array_agg(a.module_key order by a.module_key) filter (where a.enabled), '{}'::text[])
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
  if p_member_id is null or p_module_key not in (
    'iot', 'salary', 'notes', 'calendar', 'workouts', 'moments', 'activity', 'other'
  ) or p_enabled is null then
    raise exception 'Invalid module access change' using errcode = '22023';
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

create or replace function public.create_household_email_invite(p_email text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := auth.uid();
  v_email text := lower(trim(coalesce(p_email, '')));
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  if v_owner_id is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if length(v_email) not between 3 and 320 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;
  if lower(coalesce(auth.jwt() ->> 'email', '')) = v_email then
    raise exception 'You cannot invite your own email address' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.notification_share_members m
    join auth.users u on u.id = m.member_id
    where m.owner_id = v_owner_id and lower(u.email) = v_email
  ) then
    raise exception 'This account is already a household member' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.household_email_invites i
    where i.owner_id = v_owner_id and i.invited_email = v_email
      and i.created_at > now() - interval '60 seconds'
  ) then
    raise exception 'Please wait before sending another invitation to this address' using errcode = '42900';
  end if;
  delete from public.household_email_invites
  where owner_id = v_owner_id and invited_email = v_email;
  insert into public.household_email_invites(token_hash, owner_id, invited_email, expires_at)
  values (extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), v_owner_id, v_email, now() + interval '24 hours');
  return v_token;
end;
$$;
revoke all on function public.create_household_email_invite(text) from public, anon;
grant execute on function public.create_household_email_invite(text) to authenticated;

create or replace function public.cancel_household_email_invite(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid invitation' using errcode = '22023';
  end if;
  delete from public.household_email_invites
  where token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256')
    and owner_id = auth.uid();
end;
$$;
revoke all on function public.cancel_household_email_invite(text) from public, anon;
grant execute on function public.cancel_household_email_invite(text) to authenticated;

create or replace function public.accept_household_email_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member_id uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_invite public.household_email_invites%rowtype;
begin
  if v_member_id is null then
    raise exception 'Sign in with the invited email first' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid or expired invitation' using errcode = '22023';
  end if;
  select * into v_invite
  from public.household_email_invites
  where token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256')
    and expires_at > now()
  for update;
  if not found or v_invite.invited_email <> v_email or v_invite.owner_id = v_member_id then
    raise exception 'Invitation is invalid, expired, or for a different email' using errcode = '42501';
  end if;
  insert into public.notification_share_members(owner_id, member_id, shared_notifications_enabled)
  values (v_invite.owner_id, v_member_id, false)
  on conflict (owner_id, member_id) do nothing;
  delete from public.household_email_invites where token_hash = v_invite.token_hash;
  return v_invite.owner_id;
end;
$$;
revoke all on function public.accept_household_email_invite(text) from public, anon;
grant execute on function public.accept_household_email_invite(text) to authenticated;

-- IoT read/control access. Physical state and device credentials remain server/device-only.
create policy rooms_member_select on public.rooms
  for select to authenticated
  using (public.has_household_module_access(owner_id, 'iot'));
create policy devices_member_select on public.devices
  for select to authenticated
  using (exists (
    select 1 from public.rooms r
    where r.id = room_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy relays_member_select on public.relays
  for select to authenticated
  using (exists (
    select 1 from public.devices d join public.rooms r on r.id = d.room_id
    where d.id = device_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy device_settings_member_select on public.device_settings
  for select to authenticated
  using (exists (
    select 1 from public.devices d join public.rooms r on r.id = d.room_id
    where d.id = device_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy device_settings_member_update on public.device_settings
  for update to authenticated
  using (exists (
    select 1 from public.devices d join public.rooms r on r.id = d.room_id
    where d.id = device_id and public.has_household_module_access(r.owner_id, 'iot')
  ))
  with check (exists (
    select 1 from public.devices d join public.rooms r on r.id = d.room_id
    where d.id = device_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy device_commands_member_select on public.device_commands
  for select to authenticated
  using (exists (
    select 1 from public.relays relay
    join public.devices d on d.id = relay.device_id
    join public.rooms r on r.id = d.room_id
    where relay.id = relay_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy schedules_member_select on public.schedules
  for select to authenticated
  using (exists (
    select 1 from public.relays relay
    join public.devices d on d.id = relay.device_id
    join public.rooms r on r.id = d.room_id
    where relay.id = relay_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy schedules_member_insert on public.schedules
  for insert to authenticated
  with check (run_at > now() and exists (
    select 1 from public.relays relay
    join public.devices d on d.id = relay.device_id
    join public.rooms r on r.id = d.room_id
    where relay.id = relay_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy schedules_member_update on public.schedules
  for update to authenticated
  using (exists (
    select 1 from public.relays relay
    join public.devices d on d.id = relay.device_id
    join public.rooms r on r.id = d.room_id
    where relay.id = relay_id and public.has_household_module_access(r.owner_id, 'iot')
  ))
  with check ((not enabled or run_at > now()) and exists (
    select 1 from public.relays relay
    join public.devices d on d.id = relay.device_id
    join public.rooms r on r.id = d.room_id
    where relay.id = relay_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy schedules_member_delete on public.schedules
  for delete to authenticated
  using (exists (
    select 1 from public.relays relay
    join public.devices d on d.id = relay.device_id
    join public.rooms r on r.id = d.room_id
    where relay.id = relay_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy activity_logs_member_select on public.activity_logs
  for select to authenticated
  using (exists (
    select 1 from public.devices d join public.rooms r on r.id = d.room_id
    where d.id = device_id and public.has_household_module_access(r.owner_id, 'iot')
  ));
create policy smartroom_live_member_select on public.smartroom_live
  for select to authenticated
  using (exists (
    select 1 from public.devices d join public.rooms r on r.id = d.room_id
    where d.id = device_id and public.has_household_module_access(r.owner_id, 'iot')
  ));

create or replace function public.request_lights(p_device uuid, p_channel integer, p_state boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_seen timestamptz;
  v_count integer;
begin
  if auth.uid() is null or p_state is null or p_channel is null or p_channel not in (0, 1, 2) then
    raise exception 'Invalid request' using errcode = '22023';
  end if;
  select r.owner_id, d.last_seen into v_owner_id, v_seen
  from public.devices d join public.rooms r on r.id = d.room_id
  where d.id = p_device;
  if not found or not public.has_household_module_access(v_owner_id, 'iot') then
    raise exception 'Device not found or access denied' using errcode = '42501';
  end if;
  if v_seen is null or v_seen < clock_timestamp() - interval '25 seconds' then
    raise exception 'Controller is offline';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_device::text, 0));
  update public.device_commands c
  set status = 'expired'
  from public.relays r
  where c.relay_id = r.id and r.device_id = p_device
    and (p_channel = 0 or r.channel = p_channel) and c.status = 'pending';
  insert into public.device_commands(relay_id, desired_state, created_at, expires_at)
  select id, p_state, clock_timestamp(), clock_timestamp() + interval '30 seconds'
  from public.relays
  where device_id = p_device and (p_channel = 0 or channel = p_channel);
  get diagnostics v_count = row_count;
  if v_count <> (case when p_channel = 0 then 2 else 1 end) then
    raise exception 'Relay configuration incomplete';
  end if;
  return v_count;
end;
$$;
revoke all on function public.request_lights(uuid, integer, boolean) from public, anon, authenticated, service_role;
grant execute on function public.request_lights(uuid, integer, boolean) to authenticated;

create or replace function public.smartroom_create_automation(
  p_device uuid, p_channel integer, p_state boolean, p_kind text, p_run_at timestamptz,
  p_time text, p_minutes integer, p_label text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_stamp timestamptz;
  v_due timestamptz;
  v_batch uuid := gen_random_uuid();
  v_count integer;
  v_active_schedule_count integer;
begin
  if auth.uid() is null or p_channel is null or p_channel not in (0, 1, 2) or p_state is null
    or p_kind is null or p_kind not in ('once', 'daily', 'countdown')
    or p_label is null or length(trim(p_label)) not between 1 and 50 then
    raise exception 'Invalid automation' using errcode = '22023';
  end if;
  select r.owner_id into v_owner_id
  from public.devices d join public.rooms r on r.id = d.room_id
  where d.id = p_device;
  if not found or not public.has_household_module_access(v_owner_id, 'iot') then
    raise exception 'Device not found or access denied' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_device::text, 0));
  v_stamp := clock_timestamp();
  if p_kind = 'daily' then
    if p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'Enter a daily time HH:mm';
    end if;
    v_due := (((v_stamp at time zone 'Asia/Manila')::date + p_time::time) at time zone 'Asia/Manila');
    if v_due <= v_stamp then v_due := v_due + interval '24 hours'; end if;
  elsif p_kind = 'countdown' then
    if p_minutes is null or p_minutes not between 1 and 1440 then
      raise exception 'Countdown must be 1-1440 minutes';
    end if;
    v_due := v_stamp + make_interval(mins => p_minutes);
  else
    v_due := p_run_at;
    if v_due is null or not isfinite(v_due) or v_due <= v_stamp then
      raise exception 'Choose a future date and time';
    end if;
  end if;
  select count(*) into v_active_schedule_count
  from public.schedules s
  join public.relays r on r.id = s.relay_id
  where r.device_id = p_device and s.enabled;
  if v_active_schedule_count + (case when p_channel = 0 then 2 else 1 end) > 100 then
    raise exception 'Maximum active schedules reached';
  end if;
  insert into public.schedules(relay_id, desired_state, run_at, enabled, kind, label, batch_id)
  select id, p_state, v_due, true, p_kind, trim(p_label), v_batch
  from public.relays where device_id = p_device and (p_channel = 0 or channel = p_channel);
  get diagnostics v_count = row_count;
  if v_count <> (case when p_channel = 0 then 2 else 1 end) then
    raise exception 'Relay configuration incomplete';
  end if;
  return v_batch;
end;
$$;
revoke all on function public.smartroom_create_automation(uuid, integer, boolean, text, timestamptz, text, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.smartroom_create_automation(uuid, integer, boolean, text, timestamptz, text, integer, text)
  to authenticated;

create or replace function public.smartroom_manage_automation(p_batch uuid, p_action text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device_id uuid;
  v_owner_id uuid;
  v_count integer;
  v_stamp timestamptz;
begin
  if auth.uid() is null or p_action is null or p_action not in ('enable', 'disable', 'delete') then
    raise exception 'Invalid action' using errcode = '22023';
  end if;
  select d.id, rm.owner_id into v_device_id, v_owner_id
  from public.schedules s
  join public.relays r on r.id = s.relay_id
  join public.devices d on d.id = r.device_id
  join public.rooms rm on rm.id = d.room_id
  where s.batch_id = p_batch
  limit 1;
  if not found or not public.has_household_module_access(v_owner_id, 'iot') then
    raise exception 'Schedule not found or access denied' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_device_id::text, 0));
  v_stamp := clock_timestamp();
  if p_action = 'delete' then
    delete from public.schedules s using public.relays r
    where s.batch_id = p_batch and s.relay_id = r.id and r.device_id = v_device_id;
  elsif p_action = 'disable' then
    update public.schedules s set enabled = false
    from public.relays r
    where s.batch_id = p_batch and s.relay_id = r.id and r.device_id = v_device_id;
  else
    if exists (
      select 1 from public.schedules s join public.relays r on r.id = s.relay_id
      where s.batch_id = p_batch and r.device_id = v_device_id
        and s.kind <> 'daily' and (s.run_at <= v_stamp or s.last_run_at is not null)
    ) then
      raise exception 'This one-time automation has ended; create a new one';
    end if;
    update public.schedules s
    set enabled = true,
      run_at = case when s.kind = 'daily' and s.run_at <= v_stamp
        then s.run_at + interval '24 hours' * (floor(extract(epoch from (v_stamp - s.run_at)) / 86400) + 1)::double precision
        else s.run_at end
    from public.relays r
    where s.batch_id = p_batch and s.relay_id = r.id and r.device_id = v_device_id;
  end if;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.smartroom_manage_automation(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.smartroom_manage_automation(uuid, text) to authenticated;

create or replace function public.smartroom_clear_activity(p_device uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_logs_deleted integer;
  v_commands_deleted integer;
begin
  select r.owner_id into v_owner_id
  from public.devices d join public.rooms r on r.id = d.room_id
  where d.id = p_device;
  if auth.uid() is null or not public.has_household_module_access(v_owner_id, 'iot') then
    raise exception 'Device not found or access denied' using errcode = '42501';
  end if;
  delete from public.activity_logs where device_id = p_device;
  get diagnostics v_logs_deleted = row_count;
  delete from public.device_commands c using public.relays r
  where c.relay_id = r.id and r.device_id = p_device and c.status <> 'pending';
  get diagnostics v_commands_deleted = row_count;
  return jsonb_build_object('logs_deleted', v_logs_deleted, 'commands_deleted', v_commands_deleted);
end;
$$;
revoke all on function public.smartroom_clear_activity(uuid) from public, anon, authenticated, service_role;
grant execute on function public.smartroom_clear_activity(uuid) to authenticated;

create or replace function public.save_room_names(p_room uuid, p_room_name text, p_light_names jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_light record;
begin
  select owner_id into v_owner_id from public.rooms where id = p_room for update;
  if not found or not public.has_household_module_access(v_owner_id, 'iot') then
    raise exception 'Room not found or access denied' using errcode = '42501';
  end if;
  if p_room_name is not null then
    update public.rooms set name = p_room_name where id = p_room;
  end if;
  for v_light in select key, value from pg_catalog.jsonb_each_text(p_light_names) loop
    update public.relays relay
    set name = v_light.value
    from public.devices device
    where relay.id = v_light.key::uuid and relay.device_id = device.id and device.room_id = p_room;
    if not found then raise exception 'Light not found in this room'; end if;
  end loop;
end;
$$;
revoke all on function public.save_room_names(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_room_names(uuid, text, jsonb) to authenticated;

create or replace function public.save_workout_plan_for_workspace(
  p_owner_id uuid, p_plan_id uuid, p_name text, p_description text, p_difficulty text,
  p_category text, p_duration_minutes integer, p_exercises jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan uuid;
  v_item jsonb;
  v_position integer := 0;
  v_exercise uuid;
begin
  if auth.uid() is null or not public.has_household_module_access(p_owner_id, 'workouts') then
    raise exception 'Workout access denied' using errcode = '42501';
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
    values (p_owner_id, trim(p_name), coalesce(p_description, ''), p_difficulty, p_category, p_duration_minutes)
    returning id into v_plan;
  else
    select id into v_plan from public.workout_plans
    where id = p_plan_id and owner_id = p_owner_id for update;
    if not found then raise exception 'Routine not found or access denied' using errcode = '42501'; end if;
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
revoke all on function public.save_workout_plan_for_workspace(uuid, uuid, text, text, text, text, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_workout_plan_for_workspace(uuid, uuid, text, text, text, text, integer, jsonb)
  to authenticated;

create or replace function public.refresh_salary_period_for_workspace(
  p_owner_id uuid, p_start_date date, p_end_date date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period_id uuid;
begin
  if auth.uid() is null or not public.has_household_module_access(p_owner_id, 'salary') then
    raise exception 'Salary access denied' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'A valid salary cutoff date range is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.salary_settings where owner_id = p_owner_id) then
    raise exception 'Save salary settings before calculating a cutoff' using errcode = '22023';
  end if;
  insert into public.salary_periods(owner_id, start_date, end_date)
  values (p_owner_id, p_start_date, p_end_date)
  on conflict (owner_id, start_date, end_date) do nothing;
  select id into v_period_id from public.salary_periods
  where owner_id = p_owner_id and start_date = p_start_date and end_date = p_end_date;
  perform public.recalculate_salary_period(v_period_id);
  return v_period_id;
end;
$$;
revoke all on function public.refresh_salary_period_for_workspace(uuid, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.refresh_salary_period_for_workspace(uuid, date, date)
  to authenticated;

create or replace function public.finalize_salary_period(p_period_id uuid, p_lock boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period public.salary_periods%rowtype;
  v_warnings jsonb;
begin
  if auth.uid() is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  select * into v_period from public.salary_periods
  where id = p_period_id for update;
  if not found or not public.has_household_module_access(v_period.owner_id, 'salary') then
    raise exception 'Salary cutoff not found or access denied' using errcode = '42501';
  end if;
  if p_lock then
    if v_period.status <> 'finalized' then
      raise exception 'Finalize the cutoff before locking it' using errcode = '22023';
    end if;
    update public.salary_periods
    set status = 'locked', locked_at = now(), updated_at = now()
    where id = v_period.id;
  else
    if v_period.status <> 'draft' then
      raise exception 'Only an estimate can be finalized' using errcode = '22023';
    end if;
    perform public.recalculate_salary_period(v_period.id);
    select calculation_snapshot->'warnings' into v_warnings
    from public.salary_periods where id = v_period.id;
    if pg_catalog.jsonb_array_length(coalesce(v_warnings, '[]'::jsonb)) > 0 then
      raise exception 'Resolve calculation warnings before finalizing this cutoff' using errcode = '22023';
    end if;
    update public.salary_periods
    set status = 'finalized', is_estimate = false, finalized_at = now(), updated_at = now()
    where id = v_period.id;
  end if;
  return v_period.id;
end;
$$;
revoke all on function public.finalize_salary_period(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.finalize_salary_period(uuid, boolean)
  to authenticated;

-- Owner-scoped application data.
create policy notes_member_access on public.notes
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'notes'))
  with check (public.has_household_module_access(owner_id, 'notes'));
create policy voice_notes_member_access on public.voice_notes
  for all to authenticated
  using (public.has_household_module_access(user_id, 'notes'))
  with check (public.has_household_module_access(user_id, 'notes'));
create policy moments_member_access on public.moments
  for all to authenticated
  using (public.has_household_module_access(user_id, 'moments'))
  with check (
    public.has_household_module_access(user_id, 'moments')
    and object_key like ('moments/' || user_id::text || '/%')
  );
create policy calendar_events_member_access on public.calendar_events
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'calendar'))
  with check (public.has_household_module_access(owner_id, 'calendar'));
create policy attendance_records_member_access on public.attendance_records
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'calendar'))
  with check (public.has_household_module_access(owner_id, 'calendar'));
create policy event_reminders_member_access on public.event_reminders
  for all to authenticated
  using (
    public.has_household_module_access(owner_id, 'calendar')
    and exists (
      select 1 from public.calendar_events e
      where e.id = event_reminders.event_id and e.owner_id = event_reminders.owner_id
    )
  )
  with check (
    public.has_household_module_access(owner_id, 'calendar')
    and exists (
      select 1 from public.calendar_events e
      where e.id = event_reminders.event_id and e.owner_id = event_reminders.owner_id
    )
  );
create policy workout_plans_member_access on public.workout_plans
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'workouts'))
  with check (public.has_household_module_access(owner_id, 'workouts'));
create policy workout_plan_exercises_member_access on public.workout_plan_exercises
  for all to authenticated
  using (exists (
    select 1 from public.workout_plans p
    where p.id = plan_id and public.has_household_module_access(p.owner_id, 'workouts')
  ))
  with check (exists (
    select 1 from public.workout_plans p
    where p.id = plan_id and public.has_household_module_access(p.owner_id, 'workouts')
  ));
create policy workout_sessions_member_access on public.workout_sessions
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'workouts'))
  with check (
    public.has_household_module_access(owner_id, 'workouts')
    and (plan_id is null or exists (
      select 1 from public.workout_plans p
      where p.id = workout_sessions.plan_id and p.owner_id = workout_sessions.owner_id
    ))
  );
create policy workout_sets_member_access on public.workout_sets
  for all to authenticated
  using (
    public.has_household_module_access(owner_id, 'workouts')
    and exists (
      select 1 from public.workout_sessions s
      where s.id = workout_sets.session_id and s.owner_id = workout_sets.owner_id
    )
  )
  with check (
    public.has_household_module_access(owner_id, 'workouts')
    and exists (
      select 1 from public.workout_sessions s
      where s.id = workout_sets.session_id and s.owner_id = workout_sets.owner_id
    )
  );
create policy workout_schedules_member_access on public.workout_schedules
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'workouts'))
  with check (
    public.has_household_module_access(owner_id, 'workouts')
    and (plan_id is null or exists (
      select 1 from public.workout_plans p
      where p.id = workout_schedules.plan_id and p.owner_id = workout_schedules.owner_id
    ))
  );
create policy salary_settings_member_access on public.salary_settings
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'salary'))
  with check (public.has_household_module_access(owner_id, 'salary'));
create policy salary_periods_member_select on public.salary_periods
  for select to authenticated
  using (public.has_household_module_access(owner_id, 'salary'));
create policy salary_adjustments_member_select on public.salary_adjustments
  for select to authenticated
  using (
    public.has_household_module_access(owner_id, 'salary')
    and exists (
      select 1 from public.salary_periods p
      where p.id = salary_adjustments.period_id and p.owner_id = salary_adjustments.owner_id
    )
  );
create policy salary_adjustments_member_insert on public.salary_adjustments
  for insert to authenticated
  with check (
    public.has_household_module_access(owner_id, 'salary')
    and exists (
      select 1 from public.salary_periods p
      where p.id = salary_adjustments.period_id
        and p.owner_id = salary_adjustments.owner_id and p.status = 'draft'
    )
  );
create policy salary_adjustments_member_update on public.salary_adjustments
  for update to authenticated
  using (
    public.has_household_module_access(owner_id, 'salary')
    and exists (
      select 1 from public.salary_periods p
      where p.id = salary_adjustments.period_id
        and p.owner_id = salary_adjustments.owner_id and p.status = 'draft'
    )
  )
  with check (
    public.has_household_module_access(owner_id, 'salary')
    and exists (
      select 1 from public.salary_periods p
      where p.id = salary_adjustments.period_id
        and p.owner_id = salary_adjustments.owner_id and p.status = 'draft'
    )
  );
create policy salary_adjustments_member_delete on public.salary_adjustments
  for delete to authenticated
  using (
    public.has_household_module_access(owner_id, 'salary')
    and exists (select 1 from public.salary_periods p where p.id = period_id and p.owner_id = owner_id and p.status = 'draft')
  );
create policy salary_closed_deals_member_access on public.salary_closed_deals
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'salary'))
  with check (public.has_household_module_access(owner_id, 'salary'));
create policy notifications_member_select on public.notifications
  for select to authenticated
  using (
    public.has_household_module_access(owner_id, 'activity')
    and public.has_household_notification_source_access(owner_id, source_type, dedupe_key, null)
  );
create policy notifications_member_update on public.notifications
  for update to authenticated
  using (
    public.has_household_module_access(owner_id, 'activity')
    and public.has_household_notification_source_access(owner_id, source_type, dedupe_key, null)
  )
  with check (
    public.has_household_module_access(owner_id, 'activity')
    and public.has_household_notification_source_access(owner_id, source_type, dedupe_key, null)
  );
create policy shared_notification_module_visibility_select on public.notifications
  as restrictive for select to authenticated
  using (
    owner_id <> (select auth.uid())
    or source_type <> 'shared_notification'
    or case
      when data ->> 'workspace_owner_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        then false
      else public.has_household_module_access((data ->> 'workspace_owner_id')::uuid, 'activity')
        and public.has_household_notification_source_access(
          (data ->> 'workspace_owner_id')::uuid, data ->> 'source_type', null, data ->> 'module_key'
        )
    end
  );
create policy shared_notification_module_visibility_update on public.notifications
  as restrictive for update to authenticated
  using (
    owner_id <> (select auth.uid())
    or source_type <> 'shared_notification'
    or case
      when data ->> 'workspace_owner_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        then false
      else public.has_household_module_access((data ->> 'workspace_owner_id')::uuid, 'activity')
        and public.has_household_notification_source_access(
          (data ->> 'workspace_owner_id')::uuid, data ->> 'source_type', null, data ->> 'module_key'
        )
    end
  )
  with check (
    owner_id <> (select auth.uid())
    or source_type <> 'shared_notification'
    or case
      when data ->> 'workspace_owner_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        then false
      else public.has_household_module_access((data ->> 'workspace_owner_id')::uuid, 'activity')
        and public.has_household_notification_source_access(
          (data ->> 'workspace_owner_id')::uuid, data ->> 'source_type', null, data ->> 'module_key'
        )
    end
  );
create policy automations_member_access on public.automations
  for all to authenticated
  using (public.has_household_module_access(owner_id, 'activity') and source_type = 'manual')
  with check (public.has_household_module_access(owner_id, 'activity') and source_type = 'manual');

create policy voice_notes_storage_member_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'voice-notes'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'notes')
  );
create policy voice_notes_storage_member_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'voice-notes'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'notes')
  );
create policy voice_notes_storage_member_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'voice-notes'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'notes')
  )
  with check (
    bucket_id = 'voice-notes'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'notes')
  );
create policy voice_notes_storage_member_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'voice-notes'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'notes')
  );
create policy salary_proofs_storage_member_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'salary-proofs'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'salary')
  );
create policy salary_proofs_storage_member_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'salary-proofs'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'salary')
  );
create policy salary_proofs_storage_member_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'salary-proofs'
    and public.has_household_module_access(((storage.foldername(name))[1])::uuid, 'salary')
  );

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

  if tg_op = 'INSERT' and new.source_type not in ('shared_notification', 'app_update') then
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

do $$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public'
        and tablename = 'household_module_access'
    ) then
      alter publication supabase_realtime add table public.household_module_access;
    end if;
    if not exists (
      select 1 from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public'
        and tablename = 'notification_share_members'
    ) then
      alter publication supabase_realtime add table public.notification_share_members;
    end if;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
