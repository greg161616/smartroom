-- Preserve legacy Light 2 schedules after channel 2 becomes the power-supply relay.
-- Apply immediately after 043.sql and before creating new power-supply schedules.
begin;

alter table public.devices
  add column if not exists smartroom_channel2_schedule_migration_done boolean not null default false;

alter table public.schedules
  add column if not exists smartroom_legacy_channel2_migrated boolean not null default false,
  add column if not exists smartroom_legacy_channel2_duplicate boolean not null default false;

-- Existing channel-2 schedules represented the second light. Keep every schedule
-- row, but move its target to the channel-1 lights relay.
update public.schedules as schedule
set relay_id = lights.id,
    smartroom_legacy_channel2_migrated = true
from public.relays as old_relay
join public.relays as lights
  on lights.device_id = old_relay.device_id
 and lights.channel = 1
join public.devices as device
  on device.id = old_relay.device_id
where schedule.relay_id = old_relay.id
  and old_relay.channel = 2
  and not device.smartroom_channel2_schedule_migration_done;

-- Older "both lights" batches now contain equivalent channel-1 rows. Keep the
-- duplicate records for history and batch management, but only execute one.
update public.schedules as duplicate
set smartroom_legacy_channel2_duplicate = true,
    enabled = false
where exists (
  select 1
  from public.schedules as primary_schedule
  where primary_schedule.id < duplicate.id
    and primary_schedule.batch_id = duplicate.batch_id
    and primary_schedule.relay_id = duplicate.relay_id
    and primary_schedule.desired_state = duplicate.desired_state
    and primary_schedule.run_at = duplicate.run_at
    and primary_schedule.kind = duplicate.kind
    and primary_schedule.label = duplicate.label
)
and exists (
  select 1
  from public.schedules as moved_schedule
  where moved_schedule.smartroom_legacy_channel2_migrated
    and moved_schedule.batch_id = duplicate.batch_id
    and moved_schedule.relay_id = duplicate.relay_id
    and moved_schedule.desired_state = duplicate.desired_state
    and moved_schedule.run_at = duplicate.run_at
    and moved_schedule.kind = duplicate.kind
    and moved_schedule.label = duplicate.label
);

create or replace function public.smartroom_keep_legacy_schedule_duplicate_disabled()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.smartroom_legacy_channel2_duplicate then
    new.enabled := false;
  end if;
  return new;
end;
$$;
revoke all on function public.smartroom_keep_legacy_schedule_duplicate_disabled()
  from public, anon, authenticated;
drop trigger if exists smartroom_keep_legacy_schedule_duplicate_disabled on public.schedules;
create trigger smartroom_keep_legacy_schedule_duplicate_disabled
  before insert or update of enabled, smartroom_legacy_channel2_duplicate
  on public.schedules
  for each row execute function public.smartroom_keep_legacy_schedule_duplicate_disabled();

-- A command created for old Light 2 must not switch the newly assigned power relay.
update public.device_commands as command
set status = 'expired'
from public.relays as relay
join public.devices as device on device.id = relay.device_id
where command.relay_id = relay.id
  and relay.channel = 2
  and command.status = 'pending'
  and not device.smartroom_channel2_schedule_migration_done;

update public.devices
set smartroom_channel2_schedule_migration_done = true
where not smartroom_channel2_schedule_migration_done;

alter table public.devices
  alter column smartroom_channel2_schedule_migration_done set default true;

notify pgrst, 'reload schema';
commit;
