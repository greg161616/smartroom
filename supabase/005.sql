begin;
-- Run once after 001-004. Additive; existing future one-time schedules stay enabled.
alter table public.schedules
 add column if not exists kind text not null default 'once' check(kind in ('once','daily','countdown')),
 add column if not exists label text not null default 'Schedule' check(length(label) between 1 and 50),
 add column if not exists batch_id uuid not null default gen_random_uuid(),
 add column if not exists last_outcome text check(last_outcome in ('queued','missed','busy','presence')),
 add column if not exists last_run_at timestamptz,
 add column if not exists last_command_id uuid;
alter table public.schedules add constraint smartroom_schedule_last_command_fk foreign key(last_command_id) references public.device_commands(id) on delete set null;
-- Historical Phase 2 rows were not executable. Do not replay past requests at migration.
update public.schedules set enabled=false,last_outcome='missed',last_run_at=run_at
 where enabled and run_at<=clock_timestamp();
create index if not exists smartroom_due_schedule on public.schedules(relay_id,run_at) where enabled;
create index if not exists smartroom_schedule_batch on public.schedules(batch_id);

-- Server clock determines countdown and daily first occurrence. Manila has UTC+08 year-round.
create or replace function public.smartroom_create_automation(
 p_device uuid,p_channel integer,p_state boolean,p_kind text,p_run_at timestamptz,
 p_time text,p_minutes integer,p_label text)
returns uuid language plpgsql security definer set search_path='' as $$
declare stamp timestamptz; due timestamptz; batch uuid:=gen_random_uuid(); n integer;
begin
 if auth.uid() is null or p_channel is null or p_channel not in (0,1,2) or p_state is null or
 p_kind is null or p_kind not in ('once','daily','countdown') or p_label is null or length(trim(p_label)) not between 1 and 50 then
 raise exception 'Invalid automation'; end if;
 if not exists(select 1 from public.devices d join public.rooms r on r.id=d.room_id where d.id=p_device and r.owner_id=auth.uid()) then raise exception 'Device not found'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_device::text,0));
 stamp:=clock_timestamp();
 if p_kind='daily' then
   if p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Enter a daily time HH:mm'; end if;
   due:=(((stamp at time zone 'Asia/Manila')::date + p_time::time) at time zone 'Asia/Manila');
   if due<=stamp then due:=due+interval '24 hours'; end if;
 elsif p_kind='countdown' then
   if p_minutes is null or p_minutes not between 1 and 1440 then raise exception 'Countdown must be 1-1440 minutes'; end if;
   due:=stamp+make_interval(mins=>p_minutes);
 else
   due:=p_run_at;
   if due is null or not isfinite(due) or due<=stamp then raise exception 'Choose a future date and time'; end if;
 end if;
 -- Do not create unbounded active schedules (also limits work per normal poll).
 if (select count(*) from public.schedules s join public.relays r on r.id=s.relay_id where r.device_id=p_device and s.enabled) + (case when p_channel=0 then 2 else 1 end) > 100 then raise exception 'Maximum active schedules reached'; end if;
 insert into public.schedules(relay_id,desired_state,run_at,enabled,kind,label,batch_id)
 select id,p_state,due,true,p_kind,trim(p_label),batch from public.relays where device_id=p_device and (p_channel=0 or channel=p_channel);
 get diagnostics n=row_count;
 if n<>(case when p_channel=0 then 2 else 1 end) then raise exception 'Relay configuration incomplete'; end if;
 return batch;
end $$;
revoke all on function public.smartroom_create_automation(uuid,integer,boolean,text,timestamptz,text,integer,text) from public,anon,authenticated;
grant execute on function public.smartroom_create_automation(uuid,integer,boolean,text,timestamptz,text,integer,text) to authenticated;

-- Toggle a whole batch (both lights when selected). Resuming a daily schedule never replays old occurrences.
create or replace function public.smartroom_manage_automation(p_batch uuid,p_action text)
returns integer language plpgsql security definer set search_path='' as $$
declare dev uuid; n integer; stamp timestamptz;
begin
 if auth.uid() is null or p_action is null or p_action not in ('enable','disable','delete') then raise exception 'Invalid action'; end if;
 select r.device_id into dev from public.schedules s join public.relays r on r.id=s.relay_id join public.devices d on d.id=r.device_id join public.rooms rm on rm.id=d.room_id where s.batch_id=p_batch and rm.owner_id=auth.uid() limit 1;
 if not found then raise exception 'Schedule not found'; end if;
 perform pg_advisory_xact_lock(hashtextextended(dev::text,0));
 stamp:=clock_timestamp();
 if p_action='delete' then
   delete from public.schedules s using public.relays r where s.batch_id=p_batch and s.relay_id=r.id and r.device_id=dev;
 elsif p_action='disable' then
   update public.schedules s set enabled=false from public.relays r where s.batch_id=p_batch and s.relay_id=r.id and r.device_id=dev;
 else
   if exists(select 1 from public.schedules s join public.relays r on r.id=s.relay_id where s.batch_id=p_batch and r.device_id=dev and s.kind<>'daily' and (s.run_at<=stamp or s.last_run_at is not null)) then raise exception 'This one-time automation has ended; create a new one'; end if;
   update public.schedules s set enabled=true,run_at=case when s.kind='daily' and s.run_at<=stamp then s.run_at+interval '24 hours'*(floor(extract(epoch from (stamp-s.run_at))/86400)+1)::double precision else s.run_at end
   from public.relays r where s.batch_id=p_batch and s.relay_id=r.id and r.device_id=dev;
 end if;
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function public.smartroom_manage_automation(uuid,text) from public,anon,authenticated;
grant execute on function public.smartroom_manage_automation(uuid,text) to authenticated;

-- Run on an authenticated device poll, after v4 reports real output/acks and expires stale commands.
-- The v3 advisory lock is held through the whole v5 transaction. No cron or phone process is needed.
create or replace function public.smartroom_device_sync_v5(
 p_device uuid,p_token text,p_state1 boolean,p_state2 boolean,p_ack uuid[],p_reset boolean,p_events jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; stamp timestamptz; q record; outcome text; command_id uuid; cmds jsonb; presence_active boolean;
begin
 result:=public.smartroom_device_sync_v4(p_device,p_token,p_state1,p_state2,p_ack,p_reset,p_events);
 -- Phase 4 firmware intentionally ignores commands on the first sync after a disconnect/reset.
 -- Wait for its next normal poll before scheduling any new commands.
 if p_reset then return result; end if;
 stamp:=clock_timestamp();
 select gesture_enabled and mode='presence' into presence_active from public.device_settings where device_id=p_device;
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
 return result||jsonb_build_object('commands',cmds);
end $$;
revoke all on function public.smartroom_device_sync_v5(uuid,text,boolean,boolean,uuid[],boolean,jsonb) from public,anon,authenticated;
grant execute on function public.smartroom_device_sync_v5(uuid,text,boolean,boolean,uuid[],boolean,jsonb) to service_role;
commit;
