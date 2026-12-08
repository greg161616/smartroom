-- Only after restoring Phase 5.1 mobile source. Removes only 5.2 objects.
begin;
drop trigger if exists smartroom_live_device on public.devices;
do $$ declare t text; begin
 foreach t in array array['relays','device_settings','device_commands','schedules','activity_logs'] loop
  execute format('drop trigger if exists smartroom_live_change on public.%I',t);
 end loop;
 if exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='smartroom_live') then
  alter publication supabase_realtime drop table public.smartroom_live;
 end if;
end $$;
drop function if exists public.smartroom_live_device_trigger();
drop function if exists public.smartroom_live_change_trigger();
drop table if exists public.smartroom_live;
commit;
