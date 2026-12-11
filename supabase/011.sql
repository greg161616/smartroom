-- Install or repair the RPC used by Settings > Save names.
begin;

create or replace function public.save_room_names(p_room uuid, p_room_name text, p_light_names jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  light record;
begin
  -- Authorize even a lights-only save and hold ownership stable for the whole call.
  perform 1 from public.rooms
  where id = p_room and owner_id = auth.uid()
  for update;
  if not found then
    raise exception 'Room not found or access denied' using errcode = '42501';
  end if;

  if p_room_name is not null then
    update public.rooms set name = p_room_name where id = p_room;
  end if;

  for light in select key, value from pg_catalog.jsonb_each_text(p_light_names) loop
    update public.relays as relay
    set name = light.value
    from public.devices as device
    where relay.id = light.key::uuid
      and relay.device_id = device.id
      and device.room_id = p_room;
    if not found then
      raise exception 'Light not found in this room';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_room_names(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_room_names(uuid, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
