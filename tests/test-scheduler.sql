-- OPTIONAL: Run only in a development Supabase project with migrations 001–009,
-- and at least one registered test account. No hardware is needed. All writes are rolled back.
begin;
do $$
declare u uuid; room uuid; dev uuid; light1 uuid; light2 uuid; token text; batch uuid; result jsonb; cmd uuid; old_due timestamptz; old_count integer;
begin
 select id into u from auth.users limit 1;
 if u is null then raise exception 'Register a test account first'; end if;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
 insert into public.rooms(owner_id,name) values(u,'Phase 5 temporary test') returning id into room;
 insert into public.devices(room_id,name) values(room,'Temporary virtual controller') returning id into dev;
 insert into public.relays(device_id,channel,name) values(dev,1,'Test 1') returning id into light1;
 insert into public.relays(device_id,channel,name) values(dev,2,'Test 2') returning id into light2;
 insert into public.device_settings(device_id) values(dev);
 token:=public.smartroom_issue_device_token(dev);
 -- Initial reset poll must not deliver commands and should persist ESP diagnostics.
 result:=public.smartroom_device_sync_v5(dev,token,false,false,'{}'::uuid[],true,
   '[{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"diagnostic","message":"Controller started; relay outputs initialized OFF","epoch":0}]'::jsonb);
 if jsonb_array_length(result->'commands')<>0 then raise exception 'Initial poll failed'; end if;
 if not exists(select 1 from public.activity_logs where device_id=dev and offline_event_id='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' and message='Controller started; relay outputs initialized OFF') then raise exception 'ESP diagnostic was not saved'; end if;
 -- Both-light countdown creates one group and two relay records; simulate reaching deadline.
 batch:=public.smartroom_create_automation(dev,0,true,'countdown',null,null,1,'Countdown test');
 if (select count(*) from public.schedules where batch_id=batch)<>2 then raise exception 'Batch incorrect'; end if;
 update public.schedules set run_at=clock_timestamp()-interval '1 second' where batch_id=batch;
 result:=public.smartroom_device_sync_v5(dev,token,false,false,'{}'::uuid[],false,'[]'::jsonb);
 if jsonb_array_length(result->'commands')<>2 or exists(select 1 from public.schedules where batch_id=batch and (enabled or last_outcome<>'queued')) then raise exception 'Countdown dispatch failed'; end if;
 select count(*) into old_count from public.device_commands where relay_id in(light1,light2);
 -- A repeated poll must not create duplicates.
 result:=public.smartroom_device_sync_v5(dev,token,false,false,'{}'::uuid[],false,'[]'::jsonb);
 if (select count(*) from public.device_commands where relay_id in(light1,light2))<>old_count then raise exception 'Duplicate dispatch'; end if;
 result:=public.smartroom_device_sync_v5(dev,token,true,true,array(select id from public.device_commands where relay_id in(light1,light2) and status='pending'),false,'[]'::jsonb);
 if exists(select 1 from public.device_commands where relay_id in(light1,light2) and status<>'applied') then raise exception 'Acknowledgements failed'; end if;
 -- Old one-time schedule must never replay.
 batch:=public.smartroom_create_automation(dev,1,false,'once',clock_timestamp()+interval '1 hour',null,null,'Old test');
 update public.schedules set run_at=clock_timestamp()-interval '2 minutes' where batch_id=batch;
 result:=public.smartroom_device_sync_v5(dev,token,true,true,'{}'::uuid[],false,'[]'::jsonb);
 if jsonb_array_length(result->'commands')<>0 or not exists(select 1 from public.schedules where batch_id=batch and last_outcome='missed' and not enabled) then raise exception 'Stale schedule replay'; end if;
 -- Daily advances by 24 hours and stays active. First reset poll skips scheduling.
 batch:=public.smartroom_create_automation(dev,1,false,'daily',null,'22:00',null,'Daily test');
 old_due:=clock_timestamp()-interval '1 second'; update public.schedules set run_at=old_due where batch_id=batch;
 result:=public.smartroom_device_sync_v5(dev,token,true,true,'{}'::uuid[],true,'[]'::jsonb);
 if jsonb_array_length(result->'commands')<>0 then raise exception 'Reset dispatch'; end if;
 result:=public.smartroom_device_sync_v5(dev,token,true,true,'{}'::uuid[],false,'[]'::jsonb);
 if jsonb_array_length(result->'commands')<>1 or not exists(select 1 from public.schedules where batch_id=batch and enabled and run_at=old_due+interval '24 hours') then raise exception 'Daily recurrence failed'; end if;
 cmd:=(result->'commands'->0->>'id')::uuid;
 result:=public.smartroom_device_sync_v5(dev,token,false,true,array[cmd],false,'[]'::jsonb);
 -- Manual pending command wins over a simultaneous schedule.
 perform public.request_lights(dev,1,true);
 batch:=public.smartroom_create_automation(dev,1,false,'countdown',null,null,1,'Conflict test');
 update public.schedules set run_at=clock_timestamp()-interval '1 second' where batch_id=batch;
 result:=public.smartroom_device_sync_v5(dev,token,false,true,'{}'::uuid[],false,'[]'::jsonb);
 if jsonb_array_length(result->'commands')<>1 or (result->'commands'->0->>'state')::boolean is distinct from true or not exists(select 1 from public.schedules where batch_id=batch and last_outcome='busy') then raise exception 'Manual priority failed'; end if;
 cmd:=(result->'commands'->0->>'id')::uuid;
 result:=public.smartroom_device_sync_v5(dev,token,true,true,array[cmd],false,'[]'::jsonb);
 -- Presence mode is deliberately incompatible with scheduled outputs.
 update public.device_settings set gesture_enabled=true,mode='presence' where device_id=dev;
 batch:=public.smartroom_create_automation(dev,2,false,'countdown',null,null,1,'Presence test');
 update public.schedules set run_at=clock_timestamp()-interval '1 second' where batch_id=batch;
 result:=public.smartroom_device_sync_v5(dev,token,true,true,'{}'::uuid[],false,'[]'::jsonb);
 if jsonb_array_length(result->'commands')<>0 or not exists(select 1 from public.schedules where batch_id=batch and last_outcome='presence') then raise exception 'Presence guard failed'; end if;
 raise notice 'Phase 5 SQL integration checks passed';
end $$;
rollback;
