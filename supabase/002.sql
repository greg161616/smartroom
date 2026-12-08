begin;
-- Run after 001.sql. No destructive changes to existing data.
create index if not exists smartroom_commands_relay_created on public.device_commands(relay_id,created_at desc);
create index if not exists smartroom_logs_device_created on public.activity_logs(device_id,created_at desc);
create index if not exists smartroom_schedules_relay_run on public.schedules(relay_id,run_at);
-- Commands are created only through this RPC. Actual states remain device-only.
create or replace function public.request_lights(p_device uuid,p_channel integer,p_state boolean)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer; seen timestamptz;
begin
 if auth.uid() is null or p_state is null or p_channel is null or p_channel not in (0,1,2) then raise exception 'Invalid request'; end if;
 select d.last_seen into seen from public.devices d join public.rooms r on r.id=d.room_id where d.id=p_device and r.owner_id=auth.uid();
 if not found then raise exception 'Device not found'; end if;
 if seen is null or seen < now()-interval '60 seconds' then raise exception 'Controller is offline'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_device::text,0));
 insert into public.device_commands(relay_id,desired_state)
 select id,p_state from public.relays where device_id=p_device and (p_channel=0 or channel=p_channel);
 get diagnostics n=row_count;
 if n <> (case when p_channel=0 then 2 else 1 end) then raise exception 'Relay configuration incomplete'; end if;
 return n;
end $$;
revoke all on function public.request_lights(uuid,integer,boolean) from public,anon,authenticated;
grant execute on function public.request_lights(uuid,integer,boolean) to authenticated;
-- Schedules are one-time requests. Firmware/scheduler execution is not part of Phase 2.
grant insert(relay_id,desired_state,run_at,enabled), update(enabled), delete on public.schedules to authenticated;
drop policy if exists smartroom_schedule_insert on public.schedules;
create policy smartroom_schedule_insert on public.schedules for insert to authenticated with check(run_at>now() and exists(select 1 from public.relays r where r.id=relay_id));
drop policy if exists smartroom_schedule_update on public.schedules;
create policy smartroom_schedule_update on public.schedules for update to authenticated using(exists(select 1 from public.relays r where r.id=relay_id)) with check((not enabled or run_at>now()) and exists(select 1 from public.relays r where r.id=relay_id));
drop policy if exists smartroom_schedule_delete on public.schedules;
create policy smartroom_schedule_delete on public.schedules for delete to authenticated using(exists(select 1 from public.relays r where r.id=relay_id));
commit;
