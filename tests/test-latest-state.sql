-- Run on a disposable development database with 045 applied and three test users.
-- Notification deliveries and all fixture changes roll back together.
begin;
do $$
declare
  users uuid[]; room uuid; dev uuid; lights uuid; power uuid; token text;
  result jsonb; cmd uuid; seen timestamptz; reading_at timestamptz;
  sample jsonb := '{"valid":true,"temperature_c":29,"humidity_pct":65,"age_ms":800}';
  alerts jsonb := '[{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"loud_sound","epoch":0},
                    {"id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","kind":"high_temperature","epoch":0}]';
begin
  select array_agg(id) into users from (select id from auth.users order by id limit 3) u;
  if coalesce(cardinality(users),0)<3 then raise exception 'Three test users required'; end if;
  perform set_config('request.jwt.claim.sub',users[1]::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',users[1],'role','authenticated')::text,true);
  insert into public.rooms(owner_id,name) values(users[1],'Test room') returning id into room;
  insert into public.devices(room_id,name) values(room,'Test ESP') returning id into dev;
  insert into public.relays(device_id,channel,name) values(dev,1,'Lights') returning id into lights;
  insert into public.relays(device_id,channel,name) values(dev,2,'Power supply') returning id into power;
  insert into public.device_settings(device_id,mode) values(dev,'presence');
  token := public.smartroom_issue_device_token(dev);

  result := public.smartroom_device_sync_v6(dev,token,true,false,'{}',true,'[]',1,0,sample,'[]');
  assert result->'commands'='[]' and result->'sensor_settings' =
    '{"revision":1,"clap_enabled":true,"loud_enabled":true,"gesture_enabled":true,
      "temp_alerts_enabled":true,"distance_cm":15,"high_temp_c":35}'::jsonb;
  select sensor_updated_at,last_seen into reading_at,seen from public.smartroom_live
    where device_id=dev and sensor_valid and temperature_c=29 and humidity_pct=65;
  assert reading_at between seen-interval '2 seconds' and seen-interval '0.8 seconds';

  perform public.request_lights_from_report(dev,0,true,seen,true,false);
  -- An unacknowledged local light change wins. The independent power command survives.
  result := public.smartroom_device_sync_v6(dev,token,false,false,'{}',false,'[]',1,1,null,'[]');
  assert jsonb_array_length(result->'commands')=1 and (result->'commands'->0->>'channel')::int=2;
  assert (select status='expired' from public.device_commands where relay_id=lights);
  assert (select sensor_updated_at=reading_at and sensor_valid from public.devices where id=dev);
  cmd := (result->'commands'->0->>'id')::uuid;
  result := public.smartroom_device_sync_v6(dev,token,false,true,array[cmd],false,'[]',1,1,
    '{"valid":false,"temperature_c":0,"humidity_pct":0,"age_ms":null}','[]');
  assert result->'commands'='[]' and (select status='applied' from public.device_commands where id=cmd);
  assert (select not sensor_valid and temperature_c=29 and humidity_pct=65 from public.devices where id=dev);
  begin
    perform public.request_lights_from_report(dev,1,true,seen,true,false);
    raise exception 'Delayed tap accepted' using errcode='XX000';
  exception when raise_exception then null;
  end;
  perform public.request_lights(dev,2,false);
  update public.device_commands set expires_at=clock_timestamp()-interval '1 second'
    where relay_id=power and status='pending';
  result := public.smartroom_device_sync_v6(dev,token,false,true,'{}',false,'[]',1,1,null,'[]');
  assert result->'commands'='[]';

  -- Offline settings edits increment once per material row change.
  update public.devices set last_seen=clock_timestamp()-interval '1 minute' where id=dev;
  begin
    perform public.request_lights(dev,1,true);
    raise exception 'Offline command accepted' using errcode='XX000';
  exception when raise_exception then null;
  end;
  update public.device_settings set sensor_distance_cm=40,high_temp_c=50 where device_id=dev;
  update public.device_settings set high_temp_c=50 where device_id=dev;
  insert into public.device_commands(relay_id,desired_state) values(power,true);
  insert into public.device_commands(relay_id,desired_state) values(lights,true) returning id into cmd;
  insert into public.schedules(relay_id,desired_state,run_at)
    values(lights,true,clock_timestamp()-interval '1 second');
  result := public.smartroom_device_sync_v6(dev,token,true,false,array[cmd],true,'[]',1,1,sample,'[]');
  assert result->'commands'='[]' and (result->'sensor_settings'->>'revision')::int=2;
  assert (select status='applied' from public.device_commands where id=cmd);
  assert not exists(select 1 from public.device_commands where relay_id=power and status='pending');
  assert (select actual_state=false from public.relays where id=power);
  assert (select sensor_settings_revision=1 from public.smartroom_live where device_id=dev);
  result := public.smartroom_device_sync_v6(dev,token,true,false,'{}',false,'[]',1,2,null,'[]');
  assert jsonb_array_length(result->'commands')=1; -- latest firmware has no presence mode
  assert (select sensor_settings_revision=2 from public.smartroom_live where device_id=dev);

  insert into public.notification_share_members(owner_id,member_id,shared_notifications_enabled)
    values(users[1],users[2],true),(users[1],users[3],true)
    on conflict(owner_id,member_id) do update set shared_notifications_enabled=true;
  insert into public.household_module_access(owner_id,member_id,module_key,enabled)
    values(users[1],users[2],'iot',true),(users[1],users[3],'iot',false)
    on conflict(owner_id,member_id,module_key) do update set enabled=excluded.enabled;
  insert into public.notification_preferences(user_id,browser_notifications)
    values(users[1],false),(users[2],true),(users[3],true)
    on conflict(user_id) do update set browser_notifications=excluded.browser_notifications;
  result := public.smartroom_device_sync_v6(dev,token,true,false,'{}',false,'[]',1,2,null,alerts);
  assert jsonb_array_length(result->'sensor_alert_acks')=2;
  perform public.smartroom_device_sync_v6(dev,token,true,false,'{}',false,'[]',1,2,null,alerts);
  assert (select count(*)=2 from public.smartroom_sensor_alert_receipts where device_id=dev);
  assert (select count(*)=2 and bool_and(owner_id=users[2]) from public.notifications where source_id=dev);
  update public.notification_preferences set browser_notifications=(user_id=users[1])
    where user_id in (users[1],users[2]);
  update public.device_settings set loud_enabled=false where device_id=dev;
  alerts := replace(replace(alerts::text,repeat('a',32),repeat('c',32)),repeat('b',32),repeat('d',32))::jsonb;
  perform public.smartroom_device_sync_v6(dev,token,true,false,'{}',false,'[]',1,2,null,alerts);
  assert (select count(*)=1 and bool_and(data->>'kind'='high_temperature') from public.notifications
    where source_id=dev and owner_id=users[1]);
  -- Old clocked alerts and reset-time alerts (even before NTP) never produce a notification.
  alerts := jsonb_build_array(jsonb_build_object('kind','high_temperature','epoch',1700000000,'id',repeat('e',32)));
  perform public.smartroom_device_sync_v6(dev,token,true,false,'{}',false,'[]',1,3,null,alerts);
  alerts := jsonb_build_array(jsonb_build_object('kind','high_temperature','epoch',0,'id',repeat('f',32)));
  perform public.smartroom_device_sync_v6(dev,token,true,false,'{}',true,'[]',1,3,null,alerts);
  perform public.smartroom_device_sync_v6(dev,token,true,false,'{}',false,'[]',1,3,null,alerts);
  assert (select count(*)=3 from public.notifications where source_id=dev);
  -- One delivery per active, registered session, including shared recipients.
  assert (select count(*) from app_push.deliveries d join public.notifications n
    on n.id=d.notification_id where n.source_id=dev) =
    (select count(*) from public.notifications n join auth.sessions s on s.user_id=n.owner_id
     join app_push.devices d on d.session_id=s.id
     where n.source_id=dev and (s.not_after is null or s.not_after>now()));

  result := public.smartroom_device_sync_v6(dev,token,false,true,'{}',false,
    '[{"id":"11111111111111111111111111111111","epoch":0,"channel":1,"state":false}]',0,0,null,'[]');
  assert result->'event_acks'='["11111111111111111111111111111111"]'
    and result->'settings'->>'mode'='presence';
  assert (select sensor_protocol=0 and sensor_settings_revision=0 and temperature_c=29
    from public.smartroom_live where device_id=dev);
  begin
    perform public.smartroom_device_sync_v6(dev,repeat('0',64),true,true,'{}',true,'[]',1,0,null,'[]');
    raise exception 'Invalid token accepted';
  exception when invalid_authorization_specification then null;
  end;
  assert (select actual_state=false from public.relays where id=lights);
  assert not has_function_privilege('authenticated',
    'public.smartroom_device_sync_v6(uuid,text,boolean,boolean,uuid[],boolean,jsonb,integer,integer,jsonb,jsonb)','execute');
  perform set_config('smartroom.test_device',dev::text,true);
  perform set_config('smartroom.test_member',users[2]::text,true);
  perform set_config('smartroom.test_other',users[3]::text,true);
end $$;

set local role authenticated;
do $$
declare dev uuid := current_setting('smartroom.test_device')::uuid;
begin
  perform set_config('request.jwt.claim.sub',current_setting('smartroom.test_member'),true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',auth.uid(),'role','authenticated')::text,true);
  assert exists(select 1 from public.smartroom_live where device_id=dev);
  update public.device_settings set high_temp_c=35 where device_id=dev;
  assert found;
  assert public.request_lights_from_report(dev,2,false,
    (select last_seen from public.smartroom_live where device_id=dev),false,true)=1;
  perform set_config('request.jwt.claim.sub',current_setting('smartroom.test_other'),true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('smartroom.test_other'),'role','authenticated')::text,true);
  assert not exists(select 1 from public.smartroom_live where device_id=dev);
  update public.device_settings set high_temp_c=20 where device_id=dev;
  assert not found;
  assert not has_column_privilege('authenticated','public.relays','actual_state','UPDATE');
  assert not has_column_privilege('authenticated','public.device_settings','settings_revision','UPDATE');
end $$;
rollback;
