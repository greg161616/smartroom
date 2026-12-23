-- SmartRoom latest-state sensor support. Apply after 042.sql.
-- Additive only: relay state, schedules, legacy event handling and notification data remain intact.
begin;

-- Channel 2 is the power-supply relay in the latest firmware.
insert into public.relays(device_id, channel, name)
select d.id, 2, 'Power supply'
from public.devices d
where not exists (
  select 1 from public.relays r where r.device_id = d.id and r.channel = 2
);

update public.relays set name = 'Power supply'
where channel = 2 and name is distinct from 'Power supply';

alter table public.devices
  add column if not exists temperature_c numeric(4,1) check (temperature_c between 0 and 50),
  add column if not exists humidity_pct numeric(5,2) check (humidity_pct between 0 and 100),
  add column if not exists sensor_valid boolean not null default false,
  add column if not exists sensor_updated_at timestamptz,
  add column if not exists sensor_protocol integer not null default 0 check (sensor_protocol >= 0),
  add column if not exists sensor_settings_revision integer not null default 0 check (sensor_settings_revision >= 0);

alter table public.device_settings
  add column if not exists clap_enabled boolean not null default true,
  add column if not exists loud_enabled boolean not null default true,
  add column if not exists temp_alerts_enabled boolean not null default true,
  add column if not exists sensor_distance_cm integer not null default 15
    check (sensor_distance_cm between 5 and 40),
  add column if not exists high_temp_c integer not null default 35
    check (high_temp_c between 20 and 50),
  add column if not exists settings_revision integer not null default 1
    check (settings_revision >= 1);

update public.device_settings
set sensor_distance_cm = least(40, greatest(5, distance_cm))
where sensor_distance_cm = 15 and distance_cm between 5 and 40;

grant update(clap_enabled, loud_enabled, gesture_enabled, temp_alerts_enabled,
             sensor_distance_cm, high_temp_c) on public.device_settings to authenticated;

create or replace function public.smartroom_sensor_settings_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.clap_enabled, new.loud_enabled, new.gesture_enabled, new.temp_alerts_enabled,
      new.sensor_distance_cm, new.high_temp_c)
     is distinct from
     (old.clap_enabled, old.loud_enabled, old.gesture_enabled, old.temp_alerts_enabled,
      old.sensor_distance_cm, old.high_temp_c) then
    new.settings_revision := old.settings_revision + 1;
  end if;
  return new;
end;
$$;
revoke all on function public.smartroom_sensor_settings_revision() from public, anon, authenticated;
drop trigger if exists smartroom_sensor_settings_revision on public.device_settings;
create trigger smartroom_sensor_settings_revision
  before update on public.device_settings
  for each row execute function public.smartroom_sensor_settings_revision();

alter table public.smartroom_live
  add column if not exists temperature_c numeric(4,1),
  add column if not exists humidity_pct numeric(5,2),
  add column if not exists sensor_valid boolean not null default false,
  add column if not exists sensor_updated_at timestamptz,
  add column if not exists sensor_settings_revision integer not null default 0;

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
    sensor_valid, sensor_updated_at, sensor_settings_revision
  )
  values (
    new.id, new.name, new.last_seen, new.temperature_c, new.humidity_pct,
    new.sensor_valid, new.sensor_updated_at, new.sensor_settings_revision
  )
  on conflict (device_id) do update
  set device_name = excluded.device_name,
      last_seen = excluded.last_seen,
      temperature_c = excluded.temperature_c,
      humidity_pct = excluded.humidity_pct,
      sensor_valid = excluded.sensor_valid,
      sensor_updated_at = excluded.sensor_updated_at,
      sensor_settings_revision = excluded.sensor_settings_revision,
      revision = live.revision + 1;
  return new;
end;
$$;
revoke all on function public.smartroom_live_device_trigger() from public, anon, authenticated;
drop trigger if exists smartroom_live_device on public.devices;
create trigger smartroom_live_device
  after insert or update of last_seen, name, temperature_c, humidity_pct, sensor_valid,
    sensor_updated_at, sensor_settings_revision, sensor_protocol
  on public.devices
  for each row execute function public.smartroom_live_device_trigger();

update public.smartroom_live as live
set temperature_c = device.temperature_c,
    humidity_pct = device.humidity_pct,
    sensor_valid = device.sensor_valid,
    sensor_updated_at = device.sensor_updated_at,
    sensor_settings_revision = device.sensor_settings_revision
from public.devices as device
where device.id = live.device_id
  and (live.temperature_c, live.humidity_pct, live.sensor_valid, live.sensor_updated_at,
       live.sensor_settings_revision)
      is distinct from
      (device.temperature_c, device.humidity_pct, device.sensor_valid, device.sensor_updated_at,
       device.sensor_settings_revision);

create table if not exists public.smartroom_sensor_alert_receipts (
  device_id uuid not null references public.devices(id) on delete cascade,
  event_id text not null check (event_id ~ '^[0-9a-f]{32}$'),
  kind text not null check (kind in ('loud_sound', 'high_temperature')),
  received_at timestamptz not null default now(),
  primary key (device_id, event_id)
);
alter table public.smartroom_sensor_alert_receipts enable row level security;
revoke all on public.smartroom_sensor_alert_receipts from public, anon, authenticated, service_role;

alter table public.notifications
  drop constraint if exists notifications_source_type_check;
alter table public.notifications
  add constraint notifications_source_type_check
  check (source_type in (
    'manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test',
    'shared_notification', 'moment_capture', 'note_activity', 'schedule_activity',
    'workout_activity', 'voice_note_activity', 'app_update', 'moment_shared',
    'moment_reaction', 'moment_comment', 'device_sensor'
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
    when 'moment_reaction' then 'moments'
    when 'moment_comment' then 'moments'
    when 'note_activity' then 'notes'
    when 'voice_note_activity' then 'notes'
    when 'device_sensor' then 'iot'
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
  sensor_settings jsonb;
  commands jsonb;
  alert_acks jsonb := '[]'::jsonb;
  alert jsonb;
  alert_id text;
  alert_kind text;
  alert_epoch bigint;
  alert_stamp timestamptz;
  event_time timestamptz;
  reading_age_ms integer;
  pref_enabled boolean;
  owner uuid;
  room_name text;
  inserted integer;
  loud_alerts_enabled boolean := true;
  temperature_alerts_enabled boolean := true;
begin
  if p_sensor_protocol is null or p_sensor_protocol not in (0, 1)
     or p_sensor_settings_revision is null or p_sensor_settings_revision < 0
     or p_sensor_settings_revision > 2147483647
     or p_sensor_alerts is null or jsonb_typeof(p_sensor_alerts) <> 'array'
     or jsonb_array_length(p_sensor_alerts) > 2 then
    raise exception 'Invalid sensor sync' using errcode = '22023';
  end if;

  if p_sensor is not null then
    if jsonb_typeof(p_sensor) <> 'object'
       or jsonb_typeof(p_sensor->'valid') is distinct from 'boolean' then
      raise exception 'Invalid sensor reading' using errcode = '22023';
    end if;
    if (p_sensor->>'valid')::boolean then
      if jsonb_typeof(p_sensor->'temperature_c') is distinct from 'number'
         or jsonb_typeof(p_sensor->'humidity_pct') is distinct from 'number'
         or jsonb_typeof(p_sensor->'age_ms') is distinct from 'number'
         or coalesce(p_sensor->>'age_ms', '') !~ '^[0-9]{1,8}$' then
        raise exception 'Invalid sensor reading' using errcode = '22023';
      end if;
      reading_age_ms := (p_sensor->>'age_ms')::integer;
      if (p_sensor->>'temperature_c')::numeric not between 0 and 50
         or (p_sensor->>'humidity_pct')::numeric not between 0 and 100
         or reading_age_ms > 86400000 then
        raise exception 'Invalid sensor reading' using errcode = '22023';
      end if;
    end if;
  end if;

  if (
    select count(distinct alert.value->>'id')
    from jsonb_array_elements(p_sensor_alerts) as alert(value)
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

  result := public.smartroom_device_sync_v5(
    p_device, p_token, p_state1, p_state2, p_ack, p_reset, p_events
  );
  alert_stamp := clock_timestamp();

  if p_sensor_protocol = 1 then
    update public.devices
    set sensor_protocol = p_sensor_protocol,
        sensor_settings_revision = p_sensor_settings_revision,
        sensor_valid = case
          when p_sensor is null then sensor_valid
          else (p_sensor->>'valid')::boolean
        end,
        temperature_c = case
          when p_sensor is not null and (p_sensor->>'valid')::boolean
            then (p_sensor->>'temperature_c')::numeric
          else temperature_c
        end,
        humidity_pct = case
          when p_sensor is not null and (p_sensor->>'valid')::boolean
            then (p_sensor->>'humidity_pct')::numeric
          else humidity_pct
        end,
        sensor_updated_at = case
          when p_sensor is null then sensor_updated_at
          when (p_sensor->>'valid')::boolean
            then alert_stamp - ((p_sensor->>'age_ms')::integer * interval '1 millisecond')
          else alert_stamp
        end
    where id = p_device;
  end if;

  select rooms.owner_id, rooms.name
  into owner, room_name
  from public.devices
  join public.rooms on rooms.id = devices.room_id
  where devices.id = p_device;
  if owner is null then
    raise exception 'Device not found' using errcode = '22023';
  end if;

  select coalesce(preferences.browser_notifications, false)
  into pref_enabled
  from public.notification_preferences as preferences
  where preferences.user_id = owner;
  pref_enabled := coalesce(pref_enabled, false);

  for alert in select value from jsonb_array_elements(p_sensor_alerts) loop
    alert_id := alert->>'id';
    alert_kind := alert->>'kind';
    alert_epoch := (alert->>'epoch')::bigint;
    insert into public.smartroom_sensor_alert_receipts(device_id, event_id, kind, received_at)
    values (p_device, alert_id, alert_kind, alert_stamp)
    on conflict (device_id, event_id) do nothing;
    get diagnostics inserted = row_count;

    if inserted = 1 and pref_enabled then
      event_time := case
        when alert_epoch between 1700000000 and extract(epoch from alert_stamp)::bigint + 60
          then least(to_timestamp(alert_epoch::double precision), alert_stamp)
        else alert_stamp
      end;
      insert into public.notifications(
        owner_id, message, title, body, status, source_type, source_id,
        dedupe_key, data, scheduled_at
      )
      values (
        owner,
        case alert_kind
          when 'loud_sound' then 'Loud sound detected in ' || room_name || '.'
          else 'High room temperature detected in ' || room_name || '.'
        end,
        case alert_kind
          when 'loud_sound' then 'Loud sound detected'
          else 'High room temperature detected'
        end,
        case alert_kind
          when 'loud_sound' then 'A loud sound was detected in ' || room_name || '.'
          else 'The room temperature is above its warning threshold.'
        end,
        'active', 'device_sensor', p_device,
        'smartroom:' || p_device::text || ':sensor:' || alert_id,
        jsonb_build_object(
          'type', 'device_sensor',
          'deviceId', p_device,
          'eventId', alert_id,
          'kind', alert_kind,
          'path', '/activity?section=notifications',
          'browser_notifications', true
        ),
        event_time
      )
      on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;
    end if;
    alert_acks := alert_acks || jsonb_build_array(alert_id);
  end loop;

  select jsonb_build_object(
    'revision', settings.settings_revision,
    'clap_enabled', settings.clap_enabled,
    'loud_enabled', settings.loud_enabled,
    'gesture_enabled', settings.gesture_enabled,
    'temp_alerts_enabled', settings.temp_alerts_enabled,
    'distance_cm', settings.sensor_distance_cm,
    'high_temp_c', settings.high_temp_c
  )
  into sensor_settings
  from public.device_settings as settings
  where settings.device_id = p_device;
  if sensor_settings is null then
    raise exception 'Device settings missing' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(command order by channel), '[]'::jsonb)
  into commands
  from (
    select distinct on (relay.channel)
      relay.channel,
      jsonb_build_object(
        'id', command.id,
        'channel', relay.channel,
        'state', command.desired_state,
        'ttl_ms', greatest(
          0,
          floor(extract(epoch from (command.expires_at - clock_timestamp())) * 1000)::integer
        )
      ) as command
    from public.device_commands as command
    join public.relays as relay on relay.id = command.relay_id
    where relay.device_id = p_device
      and command.status = 'pending'
      and command.expires_at > clock_timestamp()
    order by relay.channel, command.created_at desc, command.id desc
    limit 2
  ) as latest;

  return result || jsonb_build_object(
    'commands', commands,
    'event_acks', coalesce(result->'event_acks', '[]'::jsonb),
    'sensor_alert_acks', alert_acks,
    'sensor_settings', sensor_settings
  );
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
