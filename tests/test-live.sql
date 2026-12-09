-- Optional integration test for a DEVELOPMENT Supabase database only.
-- Requires migrations 001–010 and at least one registered test user.
-- All writes are rolled back. Do not run against live hardware's project.
begin;
do $$
declare owner uuid; room uuid; dev uuid; relay uuid; schedule uuid; cmd uuid; pending_cmd uuid; pending_schedule uuid;
 before_row public.smartroom_live%rowtype; after_row public.smartroom_live%rowtype;
begin
 select id into owner from auth.users order by id limit 1;
 if owner is null then raise exception 'Register a test user first'; end if;
 insert into public.rooms(owner_id,name) values(owner,'Realtime test') returning id into room;
 insert into public.devices(room_id,name) values(room,'Test ESP8266') returning id into dev;
 insert into public.relays(device_id,channel,name) values(dev,1,'Test light') returning id into relay;
 insert into public.device_settings(device_id) values(dev);
 select * into strict before_row from public.smartroom_live where device_id=dev;
 update public.devices set last_seen=clock_timestamp() where id=dev;
 update public.relays set updated_at=clock_timestamp() where id=relay;
 select * into strict after_row from public.smartroom_live where device_id=dev;
 if after_row.revision<>before_row.revision+1 or after_row.relays_rev<>before_row.relays_rev or after_row.last_seen is null then raise exception 'Heartbeat or relay timestamp filter failed'; end if;
 before_row:=after_row;
 update public.relays set actual_state=true where id=relay;
 update public.device_settings set distance_cm=20 where device_id=dev;
 insert into public.device_commands(relay_id,desired_state) values(relay,true) returning id into cmd;
 update public.device_commands set status='applied' where id=cmd;
 insert into public.schedules(relay_id,desired_state,run_at,kind,label,batch_id) values(relay,false,clock_timestamp()+interval '1 hour','once','Realtime test',gen_random_uuid()) returning id into schedule;
 delete from public.schedules where id=schedule;
 insert into public.activity_logs(device_id,message) values(dev,'Realtime test');
 select * into strict after_row from public.smartroom_live where device_id=dev;
 if after_row.relays_rev<>before_row.relays_rev+1 or after_row.settings_rev<>before_row.settings_rev+1 or after_row.commands_rev<>before_row.commands_rev+2 or after_row.schedules_rev<>before_row.schedules_rev+2 or after_row.logs_rev<>before_row.logs_rev+1 then raise exception 'Change revision test failed'; end if;
 insert into public.device_commands(relay_id,desired_state,status) values(relay,false,'pending') returning id into pending_cmd;
 insert into public.schedules(relay_id,desired_state,run_at,kind,label,batch_id,last_command_id)
 values(relay,false,clock_timestamp()+interval '1 hour','once','Pending command test',gen_random_uuid(),pending_cmd) returning id into pending_schedule;
 perform set_config('smartroom.test_device',dev::text,true);
 perform set_config('smartroom.test_owner',owner::text,true);
 perform set_config('smartroom.test_applied',cmd::text,true);
 perform set_config('smartroom.test_pending',pending_cmd::text,true);
 perform set_config('smartroom.test_pending_schedule',pending_schedule::text,true);
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='smartroom_live') then raise exception 'Publication missing'; end if;
 raise notice 'Change counters, timestamp filtering, deletion and publication passed';
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('smartroom.test_owner'),true);
select set_config('request.jwt.claims',json_build_object('sub',current_setting('smartroom.test_owner'),'role','authenticated')::text,true);
do $$ declare result jsonb; before_delete public.smartroom_live%rowtype; after_delete public.smartroom_live%rowtype;
begin
 if not exists(select 1 from public.smartroom_live where device_id=current_setting('smartroom.test_device')::uuid) then raise exception 'Owner cannot read signal'; end if;
 if has_table_privilege(current_user,'public.smartroom_live','UPDATE') or has_table_privilege(current_user,'public.smartroom_live','INSERT') or has_table_privilege(current_user,'public.smartroom_live','DELETE') then raise exception 'Unexpected write privileges'; end if;
 if has_table_privilege(current_user,'public.device_commands','DELETE') then raise exception 'Unexpected command delete privilege'; end if;
 select * into strict before_delete from public.smartroom_live where device_id=current_setting('smartroom.test_device')::uuid;
 select public.smartroom_clear_activity(current_setting('smartroom.test_device')::uuid) into result;
 if (result->>'logs_deleted')::integer<>1 or (result->>'commands_deleted')::integer<>1 then raise exception 'Activity clear returned incorrect deletion counts'; end if;
 if exists(select 1 from public.activity_logs where device_id=current_setting('smartroom.test_device')::uuid) then raise exception 'Activity clear retained device logs'; end if;
 if exists(select 1 from public.device_commands where id=current_setting('smartroom.test_applied')::uuid) then raise exception 'Activity clear retained completed command history'; end if;
 if not exists(select 1 from public.device_commands where id=current_setting('smartroom.test_pending')::uuid and status='pending') then raise exception 'Activity clear removed a pending command'; end if;
 if not exists(select 1 from public.schedules where id=current_setting('smartroom.test_pending_schedule')::uuid and last_command_id=current_setting('smartroom.test_pending')::uuid) then raise exception 'Activity clear changed a saved schedule'; end if;
 select * into strict after_delete from public.smartroom_live where device_id=current_setting('smartroom.test_device')::uuid;
 if after_delete.logs_rev<>before_delete.logs_rev+1 or after_delete.commands_rev<>before_delete.commands_rev+1 then raise exception 'Activity deletion did not increment live revisions'; end if;
end $$;
reset role;
do $$ declare event_id uuid; begin
 insert into public.activity_logs(device_id,message) values(current_setting('smartroom.test_device')::uuid,'RLS delete test') returning id into event_id;
 perform set_config('smartroom.test_log',event_id::text,true);
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000000',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000000","role":"authenticated"}',true);
do $$ declare denied boolean:=false;
begin
 if exists(select 1 from public.smartroom_live where device_id=current_setting('smartroom.test_device')::uuid) then raise exception 'Non-owner can read signal'; end if;
 begin
   perform public.smartroom_clear_activity(current_setting('smartroom.test_device')::uuid);
 exception when insufficient_privilege then
   denied:=true;
 end;
 if not denied or not exists(select 1 from public.activity_logs where id=current_setting('smartroom.test_log')::uuid) then raise exception 'Non-owner cleared activity history'; end if;
 raise notice 'Owner/non-owner activity deletion, pending preservation and write privilege checks passed';
end $$;
reset role;
rollback;
