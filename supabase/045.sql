-- Latest-state synchronization. Apply after 044.sql.
begin;

alter table public.smartroom_live add column if not exists sensor_protocol integer not null default 0;
create or replace function public.smartroom_live_device_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.last_seen is not distinct from new.last_seen
       and old.name is not distinct from new.name
       and old.temperature_c is not distinct from new.temperature_c
       and old.humidity_pct is not distinct from new.humidity_pct
       and old.sensor_valid is not distinct from new.sensor_valid
       and old.sensor_updated_at is not distinct from new.sensor_updated_at
       and old.sensor_settings_revision is not distinct from new.sensor_settings_revision
       and old.sensor_protocol is not distinct from new.sensor_protocol then
      return new;
    end if;
  end if;
  insert into public.smartroom_live as live(
    device_id, device_name, last_seen, temperature_c, humidity_pct,
    sensor_valid, sensor_updated_at, sensor_settings_revision, sensor_protocol
  )
  values (
    new.id, new.name, new.last_seen, new.temperature_c, new.humidity_pct,
    new.sensor_valid, new.sensor_updated_at, new.sensor_settings_revision, new.sensor_protocol
  )
  on conflict (device_id) do update
  set device_name = excluded.device_name,
      last_seen = excluded.last_seen,
      sensor_protocol = excluded.sensor_protocol,
      temperature_c = excluded.temperature_c,
      humidity_pct = excluded.humidity_pct,
      sensor_valid = excluded.sensor_valid,
      sensor_updated_at = excluded.sensor_updated_at,
      sensor_settings_revision = excluded.sensor_settings_revision,
      revision = live.revision + 1;
  return new;
end;
$$;
update public.smartroom_live l set sensor_protocol = d.sensor_protocol, revision = l.revision + 1
from public.devices d where l.device_id = d.id and l.sensor_protocol <> d.sensor_protocol;

-- New rooms use the same relay mapping as converted rooms. Preserve custom names.
update public.relays set name = case channel when 1 then 'Lights' else 'Power supply' end
where (channel = 1 and name = 'Light 1') or (channel = 2 and name = 'Light 2');

create or replace function public.setup_room() returns uuid language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r uuid; d uuid; begin
if u is null then raise exception 'Login required'; end if;
perform pg_advisory_xact_lock(hashtextextended(u::text,0));
insert into public.profiles(id) values(u) on conflict do nothing;
select id into r from public.rooms where owner_id=u order by id limit 1;
if r is null then
insert into public.rooms(owner_id,name) values(u,'My Room') returning id into r;
insert into public.devices(room_id,name) values(r,'ESP8266') returning id into d;
insert into public.relays(device_id,channel,name) values(d,1,'Lights'),(d,2,'Power supply');
insert into public.device_settings(device_id) values(d);
end if; return r; end $$;

-- Re-check the heartbeat after obtaining the same lock used by device sync.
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
  select r.owner_id into v_owner_id
  from public.devices d join public.rooms r on r.id = d.room_id
  where d.id = p_device;
  if not found or not public.has_household_module_access(v_owner_id, 'iot') then
    raise exception 'Device not found or access denied' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_device::text, 0));
  select last_seen into v_seen from public.devices where id = p_device;
  if v_seen is null or v_seen <= clock_timestamp() - interval '25 seconds' then
    raise exception 'Controller is offline';
  end if;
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

-- Bind a mobile tap to the confirmed report visible when it was made. A newer
-- heartbeat, reset, or GPIO report invalidates a delayed request in transit.
create or replace function public.request_lights_from_report(
  p_device uuid, p_channel integer, p_state boolean, p_last_seen timestamptz,
  p_expected1 boolean, p_expected2 boolean
) returns integer language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_device::text, 0));
  if not exists (select 1 from public.devices d where d.id=p_device and d.last_seen=p_last_seen)
     or exists (select 1 from public.relays r where r.device_id=p_device
       and (p_channel=0 or r.channel=p_channel)
       and r.actual_state is distinct from case r.channel when 1 then p_expected1 else p_expected2 end)
  then
    raise exception 'Room state changed. Check the latest report and try again.';
  end if;
  return public.request_lights(p_device,p_channel,p_state);
end $$;
revoke all on function public.request_lights_from_report(uuid,integer,boolean,timestamptz,boolean,boolean)
  from public,anon,authenticated;
grant execute on function public.request_lights_from_report(uuid,integer,boolean,timestamptz,boolean,boolean)
  to authenticated;

-- Shared schedule processor. Call with the device sync lock held.
create or replace function smartroom_private.scheduled_commands(p_device uuid, presence_active boolean)
returns jsonb language plpgsql set search_path='' as $$
declare stamp timestamptz := clock_timestamp(); q record; outcome text; command_id uuid; cmds jsonb;
begin
 for q in
   select s.*,r.channel,r.name as relay_name,
     case when s.kind='daily' then s.run_at+interval '24 hours'*floor(extract(epoch from (stamp-s.run_at))/86400)::double precision else s.run_at end as occurrence
   from public.schedules s join public.relays r on r.id=s.relay_id
   where r.device_id=p_device and s.enabled and s.run_at<=stamp
   order by occurrence desc,s.id desc
   for update of s
 loop
   command_id:=null;
   if q.occurrence < stamp-interval '60 seconds' then outcome:='missed';
   elsif presence_active then outcome:='presence';
   elsif exists(select 1 from public.device_commands c where c.relay_id=q.relay_id and c.status='pending' and c.expires_at>stamp) then outcome:='busy';
   else
     insert into public.device_commands(relay_id,desired_state,created_at,expires_at)
     values(q.relay_id,q.desired_state,stamp,stamp+interval '30 seconds') returning id into command_id;
     outcome:='queued';
   end if;
   update public.schedules set last_run_at=q.occurrence,last_outcome=outcome,last_command_id=command_id,
      enabled=(q.kind='daily'),run_at=case when q.kind='daily' then q.occurrence+interval '24 hours' else q.run_at end
   where id=q.id;
   insert into public.activity_logs(device_id,message,created_at) values(p_device,
      q.label||' · '||q.relay_name||' '||case when q.desired_state then 'ON' else 'OFF' end||' · '||
      case outcome when 'queued' then 'command queued' when 'missed' then 'missed (outside 60-second window)' when 'presence' then 'skipped (presence mode active)' else 'skipped (another command has priority)' end,stamp);
 end loop;
 -- Keep the exact v4 wire format. At most one pending command per relay remains.
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'channel',r.channel,'state',c.desired_state,'ttl_ms',greatest(0,floor(extract(epoch from (c.expires_at-clock_timestamp()))*1000)::int)) order by r.channel),'[]'::jsonb)
 into cmds from public.device_commands c join public.relays r on r.id=c.relay_id where r.device_id=p_device and c.status='pending' and c.expires_at>clock_timestamp();
 return cmds;
end $$;
revoke all on function smartroom_private.scheduled_commands(uuid,boolean) from public, anon, authenticated;

create or replace function public.smartroom_device_sync_v5(
 p_device uuid,p_token text,p_state1 boolean,p_state2 boolean,p_ack uuid[],p_reset boolean,p_events jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 result := public.smartroom_device_sync_v4(p_device,p_token,p_state1,p_state2,p_ack,p_reset,p_events);
 if p_reset then return result; end if;
 return result || jsonb_build_object('commands', smartroom_private.scheduled_commands(
   p_device, (result->'settings'->>'gesture_enabled')::boolean and result->'settings'->>'mode' = 'presence'));
end $$;

-- Sensor recipients are selected by their own preferences in device sync.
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

  if tg_op = 'INSERT'
    and new.source_type not in (
      'device_sensor', 'shared_notification', 'app_update', 'moment_shared', 'moment_reaction', 'moment_comment'
    ) then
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

create or replace function public.smartroom_device_sync_v6(
  p_device uuid,
  p_token text,
  p_state1 boolean,
  p_state2 boolean,
  p_ack uuid[],
  p_reset boolean,
  p_events jsonb,
  p_sensor_protocol integer,
  p_sensor_settings_revision integer,
  p_sensor jsonb,
  p_sensor_alerts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
  settings jsonb;
  stamp timestamptz;
  seen timestamptz;
  reconnect boolean;
  changed_relays uuid[];
  commands jsonb := '[]';
  alert_acks jsonb := '[]';
  alert jsonb;
  reading_age_ms integer;
begin
  if p_sensor_protocol is null or p_sensor_protocol not in (0, 1)
     or p_sensor_settings_revision is null or p_sensor_settings_revision < 0
     or p_sensor_settings_revision > 2147483647
     or p_sensor_alerts is null or jsonb_typeof(p_sensor_alerts) <> 'array'
     or jsonb_array_length(p_sensor_alerts) > 2 then
    raise exception 'Invalid sensor sync' using errcode = '22023';
  end if;

  if p_reset is null or (p_sensor_protocol = 0 and
       (p_sensor is not null or p_sensor_settings_revision <> 0 or jsonb_array_length(p_sensor_alerts) > 0))
     or (p_sensor_protocol = 1 and p_events is distinct from '[]'::jsonb) then
    raise exception 'Invalid fields for sync protocol' using errcode = '22023';
  end if;
  if p_sensor is not null then
    if jsonb_typeof(p_sensor) <> 'object'
       or jsonb_typeof(p_sensor->'valid') is distinct from 'boolean' then
      raise exception 'Invalid sensor reading' using errcode = '22023';
    end if;
    if (p_sensor->>'valid')::boolean and
       (p_sensor->>'temperature_c' is null or p_sensor->>'humidity_pct' is null or p_sensor->>'age_ms' is null) then
      raise exception 'Missing sensor values' using errcode = '22023';
    end if;
    if (p_sensor->>'temperature_c' is not null and
          (jsonb_typeof(p_sensor->'temperature_c') <> 'number' or (p_sensor->>'temperature_c')::numeric not between 0 and 50))
       or (p_sensor->>'humidity_pct' is not null and
          (jsonb_typeof(p_sensor->'humidity_pct') <> 'number' or (p_sensor->>'humidity_pct')::numeric not between 0 and 100))
       or (p_sensor->>'age_ms' is not null and
          (jsonb_typeof(p_sensor->'age_ms') <> 'number' or p_sensor->>'age_ms' !~ '^[0-9]{1,8}$'
           or (p_sensor->>'age_ms')::numeric > 86400000)) then
      raise exception 'Invalid sensor values' using errcode = '22023';
    end if;
    if (p_sensor->>'valid')::boolean then reading_age_ms := (p_sensor->>'age_ms')::integer; end if;
  end if;

  if (
    select count(distinct item.value->>'id')
    from jsonb_array_elements(p_sensor_alerts) as item(value)
  ) <> jsonb_array_length(p_sensor_alerts) then
    raise exception 'Duplicate sensor alert ID' using errcode = '22023';
  end if;

  for alert in select value from jsonb_array_elements(p_sensor_alerts) loop
    if jsonb_typeof(alert) is distinct from 'object'
       or jsonb_typeof(alert->'id') is distinct from 'string'
       or coalesce(alert->>'id', '') !~ '^[0-9a-f]{32}$'
       or jsonb_typeof(alert->'kind') is distinct from 'string'
       or coalesce(alert->>'kind', '') not in ('loud_sound', 'high_temperature')
       or jsonb_typeof(alert->'epoch') is distinct from 'number'
       or coalesce(alert->>'epoch', '') !~ '^[0-9]{1,10}$'
       or (alert->>'epoch')::bigint > 4102444800 then
      raise exception 'Invalid sensor alert' using errcode = '22023';
    end if;
  end loop;

  -- Serialize the before/after comparison with app commands and other polls.
  perform pg_advisory_xact_lock(hashtextextended(p_device::text, 0));
  stamp := clock_timestamp();
  select d.last_seen into seen from public.devices d where d.id = p_device;
  reconnect := p_reset or seen is null or seen <= stamp - interval '25 seconds';
  if p_sensor_protocol = 1 and not reconnect then
    select array_agg(r.id) into changed_relays
    from public.relays r where r.device_id = p_device and r.actual_state is not null
      and r.actual_state <> case r.channel when 1 then p_state1 else p_state2 end;
  end if;

  -- v4 authenticates, accepts scoped command acknowledgements, reconciles GPIO
  -- reports, expires stale commands and processes the legacy event batch.
  result := public.smartroom_device_sync_v4(p_device,p_token,p_state1,p_state2,p_ack,reconnect,p_events);
  settings := result->'settings';
  if changed_relays is not null then
    update public.device_commands set status = 'expired'
    where relay_id = any(changed_relays) and status = 'pending';
  end if;

  update public.devices d set
    sensor_protocol = p_sensor_protocol,
    sensor_settings_revision = p_sensor_settings_revision,
    sensor_valid = coalesce((p_sensor->>'valid')::boolean, d.sensor_valid),
    temperature_c = case when (p_sensor->>'valid')::boolean then (p_sensor->>'temperature_c')::numeric else d.temperature_c end,
    humidity_pct = case when (p_sensor->>'valid')::boolean then (p_sensor->>'humidity_pct')::numeric else d.humidity_pct end,
    sensor_updated_at = case when p_sensor is null then d.sensor_updated_at
      else stamp - coalesce(reading_age_ms, 0) * interval '1 millisecond' end
  where d.id = p_device and (p_sensor is not null or d.sensor_protocol <> p_sensor_protocol
    or d.sensor_settings_revision <> p_sensor_settings_revision);

  if jsonb_array_length(p_sensor_alerts) > 0 then
    with received as (
      insert into public.smartroom_sensor_alert_receipts(device_id, event_id, kind, received_at)
      select p_device, item->>'id', item->>'kind', stamp from jsonb_array_elements(p_sensor_alerts) item
      on conflict (device_id, event_id) do nothing
      returning event_id, kind
    ), fresh as (
      select r.event_id, r.kind, case r.kind when 'loud_sound' then 'Loud sound detected'
        else 'High room temperature detected' end as title
      from received r join jsonb_array_elements(p_sensor_alerts) item on item->>'id' = r.event_id
      where not reconnect and (settings->>case r.kind when 'loud_sound' then 'loud_enabled'
        else 'temp_alerts_enabled' end)::boolean
        and ((item->>'epoch')::bigint = 0 or to_timestamp((item->>'epoch')::bigint)
          between stamp - interval '25 seconds' and stamp + interval '60 seconds')
    ), room as (
      select r.owner_id, r.name from public.rooms r join public.devices d on d.room_id=r.id
      where d.id=p_device
    ), recipients as (
      select owner_id as user_id from room
      union all
      select m.member_id from room join public.notification_share_members m using(owner_id)
      join public.household_module_access a using(owner_id,member_id)
      where m.shared_notifications_enabled and a.module_key='iot' and a.enabled
    )
    insert into public.notifications(owner_id, message, title, body, status, source_type, source_id,
      dedupe_key, data, scheduled_at)
    select recipients.user_id, f.title || ' in ' || room.name || '.', f.title,
      f.title || ' in ' || room.name || '.', 'active',
      case when recipients.user_id=room.owner_id then 'device_sensor' else 'shared_notification' end,
      p_device, 'smartroom:' || p_device || ':sensor:' || f.event_id,
      jsonb_build_object('type','device_sensor','source_type','device_sensor','module_key','iot',
        'shared',recipients.user_id<>room.owner_id,'workspace_owner_id',room.owner_id,
        'deviceId',p_device,'eventId',f.event_id,'kind',f.kind,'path','/activity?section=notifications',
        'browser_notifications',true), stamp
    from fresh f cross join room cross join recipients
    join public.notification_preferences pref on pref.user_id=recipients.user_id
    where pref.browser_notifications
    on conflict (owner_id,dedupe_key) where dedupe_key is not null do nothing;

    select jsonb_agg(item->'id' order by ordinal) into alert_acks
    from jsonb_array_elements(p_sensor_alerts) with ordinality as alerts(item, ordinal);
  end if;

  if not reconnect then
    commands := smartroom_private.scheduled_commands(p_device, p_sensor_protocol=0
      and (settings->>'gesture_enabled')::boolean and settings->>'mode'='presence');
  end if;
  return result || jsonb_build_object('commands', commands, 'sensor_alert_acks', alert_acks,
    'sensor_settings', jsonb_build_object('revision',settings->'settings_revision',
      'clap_enabled',settings->'clap_enabled','loud_enabled',settings->'loud_enabled',
      'gesture_enabled',settings->'gesture_enabled','temp_alerts_enabled',settings->'temp_alerts_enabled',
      'distance_cm',settings->'sensor_distance_cm','high_temp_c',settings->'high_temp_c'));
end;
$$;
revoke all on function public.smartroom_device_sync_v6(
  uuid, text, boolean, boolean, uuid[], boolean, jsonb, integer, integer, jsonb, jsonb
) from public, anon, authenticated;
grant execute on function public.smartroom_device_sync_v6(
  uuid, text, boolean, boolean, uuid[], boolean, jsonb, integer, integer, jsonb, jsonb
) to service_role;

notify pgrst, 'reload schema';
commit;
