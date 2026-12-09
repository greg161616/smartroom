-- Apply after the existing SmartRoom migrations to allow owners to clear device event logs.
begin;

grant delete on table public.activity_logs to authenticated;

drop policy if exists delete_own_logs on public.activity_logs;
create policy delete_own_logs on public.activity_logs for delete to authenticated
 using (exists(
   select 1 from public.devices d join public.rooms r on r.id=d.room_id
   where d.id=activity_logs.device_id and r.owner_id=auth.uid()
 ));

commit;
