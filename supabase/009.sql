begin;

-- Accept durable firmware diagnostics alongside the existing offline relay events.
create or replace function public.smartroom_device_sync_v4(
 p_device uuid,p_token text,p_state1 boolean,p_state2 boolean,p_ack uuid[],p_reset boolean,p_events jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; e jsonb; event_id text; event_kind text; ch integer; ts bigint;
 event_time timestamptz; stamp timestamptz; acks jsonb:='[]'::jsonb; msg text;
begin
 if p_events is null or jsonb_typeof(p_events)<>'array' then
   raise exception 'Invalid events' using errcode='22023';
 end if;
 if jsonb_array_length(p_events)>8 then raise exception 'Too many events' using errcode='22023'; end if;
 result:=public.smartroom_device_sync(p_device,p_token,p_state1,p_state2,p_ack,p_reset);
 stamp:=clock_timestamp();
 for e in select value from jsonb_array_elements(p_events) loop
   if jsonb_typeof(e) is distinct from 'object' or
      jsonb_typeof(e->'id') is distinct from 'string' or coalesce(e->>'id','') !~ '^[0-9a-f]{32}$' or
      jsonb_typeof(e->'epoch') is distinct from 'number' or coalesce(e->>'epoch','') !~ '^[0-9]{1,10}$' then
     raise exception 'Invalid device event' using errcode='22023';
   end if;
   event_id:=e->>'id';event_kind:=coalesce(e->>'kind','relay');ts:=(e->>'epoch')::bigint;
   if ts>4102444800 then raise exception 'Invalid event time' using errcode='22023'; end if;
   if event_kind='diagnostic' then
     if jsonb_typeof(e->'message') is distinct from 'string' or coalesce(e->>'message','') !~ '^[ -~]{1,80}$' then
       raise exception 'Invalid diagnostic message' using errcode='22023';
     end if;
     msg:=e->>'message';
   elsif event_kind='relay' and not (e ? 'kind') and
      jsonb_typeof(e->'channel')='number' and coalesce(e->>'channel','') in ('1','2') and
      jsonb_typeof(e->'state')='boolean' then
     ch:=(e->>'channel')::int;
     msg:='Offline relay '||ch::text||' output '||case when (e->>'state')::boolean then 'ON' else 'OFF' end;
   else
     raise exception 'Invalid device event' using errcode='22023';
   end if;
   if ts>=1700000000 and ts<=extract(epoch from stamp)+60 then
     event_time:=least(to_timestamp(ts::double precision),stamp);
     if event_kind='relay' then msg:=msg||' (synced later)'; end if;
   else
     event_time:=stamp;
     if event_kind='relay' then msg:=msg||' (event time unknown; upload time shown)'; end if;
   end if;
   insert into public.activity_logs(device_id,message,created_at,offline_event_id)
     values(p_device,msg,event_time,event_id)
     on conflict(device_id,offline_event_id) do nothing;
   acks:=acks||jsonb_build_array(event_id);
 end loop;
 return result||jsonb_build_object('event_acks',acks);
end $$;
revoke all on function public.smartroom_device_sync_v4(uuid,text,boolean,boolean,uuid[],boolean,jsonb) from public,anon,authenticated;
grant execute on function public.smartroom_device_sync_v4(uuid,text,boolean,boolean,uuid[],boolean,jsonb) to service_role;
commit;
