-- Allow owners to clear ESP/device logs and completed command history.
-- Pending commands and saved schedules are preserved.
begin;

create or replace function public.smartroom_clear_activity(p_device uuid)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare logs_deleted integer; commands_deleted integer;
begin
 if auth.uid() is null or not exists(
   select 1 from public.devices d
   join public.rooms r on r.id=d.room_id
   where d.id=p_device and r.owner_id=auth.uid()
 ) then
   raise exception 'Device not found or access denied' using errcode='42501';
 end if;

 delete from public.activity_logs where device_id=p_device;
 get diagnostics logs_deleted=row_count;

 delete from public.device_commands c
 using public.relays r
 where c.relay_id=r.id and r.device_id=p_device and c.status<>'pending';
 get diagnostics commands_deleted=row_count;

 return jsonb_build_object('logs_deleted',logs_deleted,'commands_deleted',commands_deleted);
end;
$$;

revoke all on function public.smartroom_clear_activity(uuid) from public,anon,authenticated,service_role;
grant execute on function public.smartroom_clear_activity(uuid) to authenticated;

commit;
