-- SmartRoom 5.2. Requires 001–005. Run as postgres in Supabase SQL Editor.
-- One compact, RLS-protected signal row per device. No secrets or command bodies.
begin;
create table if not exists public.smartroom_live (
 device_id uuid primary key references public.devices(id) on delete cascade,
 device_name text not null,
 last_seen timestamptz,
 revision bigint not null default 0,
 relays_rev bigint not null default 0,
 settings_rev bigint not null default 0,
 commands_rev bigint not null default 0,
 schedules_rev bigint not null default 0,
 logs_rev bigint not null default 0
);
alter table public.smartroom_live enable row level security;
revoke all on public.smartroom_live from public,anon,authenticated;
grant select on public.smartroom_live to authenticated;
drop policy if exists smartroom_live_owner on public.smartroom_live;
create policy smartroom_live_owner on public.smartroom_live for select to authenticated
 using (exists(select 1 from public.devices d join public.rooms r on r.id=d.room_id
               where d.id=smartroom_live.device_id and r.owner_id=auth.uid()));

-- Device heartbeat updates contain only safe fields. Existing device key hashes remain private.
create or replace function public.smartroom_live_device_trigger()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' then
   if old.last_seen is not distinct from new.last_seen and old.name is not distinct from new.name then return new; end if;
 end if;
 insert into public.smartroom_live as l(device_id,device_name,last_seen)
 values(new.id,new.name,new.last_seen)
 on conflict(device_id) do update set device_name=excluded.device_name,last_seen=excluded.last_seen,revision=l.revision+1;
 return new;
end $$;
revoke all on function public.smartroom_live_device_trigger() from public,anon,authenticated;
drop trigger if exists smartroom_live_device on public.devices;
create trigger smartroom_live_device after insert or update of last_seen,name on public.devices
 for each row execute function public.smartroom_live_device_trigger();

-- Signal inserts, updates and deletes, including schedule deletion, without subscribing to
-- unfiltered DELETE events (which cannot be filtered by Postgres Changes).
create or replace function public.smartroom_live_change_trigger()
returns trigger language plpgsql security definer set search_path='' as $$
declare dev uuid; rid uuid; bucket text:=tg_argv[0];
begin
 if tg_op='UPDATE' then
   if bucket='relays' then
     -- Firmware reports updated_at every poll; skip that noise.
     if (to_jsonb(new)-'updated_at') is not distinct from (to_jsonb(old)-'updated_at') then return new; end if;
   elsif to_jsonb(new) is not distinct from to_jsonb(old) then return new;
   end if;
 end if;
 if bucket in ('commands','schedules') then
   if tg_op='DELETE' then rid:=old.relay_id; else rid:=new.relay_id; end if;
   select r.device_id into dev from public.relays r where r.id=rid;
 else
   if tg_op='DELETE' then dev:=old.device_id; else dev:=new.device_id; end if;
 end if;
 -- A cascading device/relay delete may already have removed its parent. The parent
 -- relay signal covers dependent changes; no orphan signal should be created.
 update public.smartroom_live set revision=revision+1,
   relays_rev=relays_rev+case when bucket='relays' then 1 else 0 end,
   settings_rev=settings_rev+case when bucket='settings' then 1 else 0 end,
   commands_rev=commands_rev+case when bucket='commands' then 1 else 0 end,
   schedules_rev=schedules_rev+case when bucket='schedules' then 1 else 0 end,
   logs_rev=logs_rev+case when bucket='logs' then 1 else 0 end
 where device_id=dev;
 if tg_op='DELETE' then return old; else return new; end if;
end $$;
revoke all on function public.smartroom_live_change_trigger() from public,anon,authenticated;

do $$ declare item record; begin
 for item in select * from (values ('relays','relays'),('device_settings','settings'),('device_commands','commands'),('schedules','schedules'),('activity_logs','logs')) v(tab,bucket) loop
   execute format('drop trigger if exists smartroom_live_change on public.%I',item.tab);
   execute format('create trigger smartroom_live_change after insert or update or delete on public.%I for each row execute function public.smartroom_live_change_trigger(%L)',item.tab,item.bucket);
 end loop;
end $$;
-- Backfill existing devices; do not reset revisions if the migration is rerun.
insert into public.smartroom_live(device_id,device_name,last_seen)
 select id,name,last_seen from public.devices on conflict(device_id) do nothing;
-- Supabase hosted projects provide this publication. Fail atomically if unavailable.
do $$ begin
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='smartroom_live') then
   alter publication supabase_realtime add table public.smartroom_live;
 end if;
end $$;
commit;
