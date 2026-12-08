begin;

create function public.save_room_names(p_room uuid, p_room_name text, p_light_names jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  light record;
begin
  if not exists (select 1 from public.rooms where id = p_room) then
    raise exception 'Room not found';
  end if;

  if p_room_name is not null then
    update public.rooms set name = p_room_name where id = p_room;
    if not found then
      raise exception 'Room not found';
    end if;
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

revoke execute on function public.save_room_names(uuid, text, jsonb) from public, anon;
grant execute on function public.save_room_names(uuid, text, jsonb) to authenticated;

commit;
