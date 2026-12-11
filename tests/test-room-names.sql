-- Requires migration 011 and a registered user. All fixture rows are rolled back.
begin;
do $$
declare
  owner uuid;
  room uuid;
  other_room uuid;
  device uuid;
  other_device uuid;
  light uuid;
  other_light uuid;
begin
  select id into strict owner from auth.users limit 1;
  insert into public.rooms(owner_id, name) values (owner, 'Test room') returning id into room;
  insert into public.rooms(owner_id, name) values (owner, 'Other test room') returning id into other_room;
  insert into public.devices(room_id, name) values (room, 'Test device') returning id into device;
  insert into public.devices(room_id, name) values (other_room, 'Other test device') returning id into other_device;
  insert into public.relays(device_id, channel, name) values (device, 1, 'Test light') returning id into light;
  insert into public.relays(device_id, channel, name) values (other_device, 1, 'Other light') returning id into other_light;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', owner::text, true);
  perform public.save_room_names(p_room => room, p_room_name => 'Studio', p_light_names => jsonb_build_object(light, 'Desk'));
  perform public.save_room_names(room, null, jsonb_build_object(light, 'Window'));
  if (select name from public.rooms where id = room) is distinct from 'Studio'
     or (select name from public.relays where id = light) is distinct from 'Window' then
    raise exception 'Owner rename failed';
  end if;

  begin
    perform public.save_room_names(room, 'Should roll back', jsonb_build_object(other_light, 'Wrong light'));
    raise exception 'Cross-room rename succeeded';
  exception when raise_exception then
    if sqlerrm <> 'Light not found in this room' then raise; end if;
  end;
  if (select name from public.rooms where id = room) is distinct from 'Studio'
     or (select name from public.relays where id = other_light) is distinct from 'Other light' then
    raise exception 'Cross-room rename was not atomic';
  end if;

  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  begin
    perform public.save_room_names(room, null, jsonb_build_object(light, 'Forbidden'));
    raise exception 'Non-owner rename succeeded';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;
rollback;
