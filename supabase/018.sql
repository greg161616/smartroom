-- Account-wide push for verified camera captures. Requires 016.sql and 017.sql.
begin;

create schema if not exists moment_push;
revoke all on schema moment_push from public, anon, authenticated;

create table moment_push.devices (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  token text not null unique
);
create table moment_push.captures (
  moment_id uuid primary key references public.moments(id) on delete cascade
);
create table moment_push.deliveries (
  moment_id uuid not null references moment_push.captures on delete cascade,
  session_id uuid not null references moment_push.devices on delete cascade,
  primary key (moment_id, session_id),
  next_attempt timestamptz default now(),
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  request_id bigint,
  requested_at timestamptz,
  sent_token text,
  ticket_id text,
  last_error text
);
create index moment_push_due on moment_push.deliveries(next_attempt) where next_attempt is not null;

create function public.register_moment_push_device(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  sid uuid := (auth.jwt()->>'session_id')::uuid;
begin
  if not exists (select 1 from auth.sessions where id = sid and user_id = auth.uid()) then
    raise exception 'An active session is required';
  end if;
  if p_token is null then
    delete from moment_push.devices where session_id = sid;
    return;
  end if;
  if length(p_token) > 256 or p_token !~ '^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$' then
    raise exception 'Invalid Expo push token';
  end if;
  -- Moving an installation to another account also removes its old pending deliveries.
  delete from moment_push.devices where token = p_token and session_id <> sid;
  insert into moment_push.devices(session_id, token) values (sid, p_token)
    on conflict (session_id) do update set token = excluded.token;
end;
$$;

-- pg_net sends after commit. A ticket acknowledges Expo accepted a message.
-- Check its receipt separately without sending the notification a second time.
create function moment_push.dispatch(p_capture uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  d record;
  res record;
  result jsonb;
  problem text;
  headers jsonb := '{"Content-Type":"application/json"}';
  access_token text;
  v_request_id bigint;
begin
  if not exists (select 1 from moment_push.deliveries where next_attempt <= now()) then return; end if;
  select decrypted_secret into access_token from vault.decrypted_secrets where name = 'expo_push_access_token' limit 1;
  if access_token is not null then
    headers := headers || jsonb_build_object('Authorization', 'Bearer ' || access_token);
  end if;

  for d in
    select q.*, dev.token from moment_push.deliveries q
    join moment_push.devices dev using (session_id)
    join auth.sessions s on s.id = q.session_id
    where q.next_attempt <= now() and (p_capture is null or q.moment_id = p_capture)
      and (s.not_after is null or s.not_after > now())
    order by q.next_attempt limit 100 for update of q skip locked
  loop
    if d.created_at < now() - interval '24 hours' then
      update moment_push.deliveries set next_attempt = null, last_error = coalesce(last_error, 'Expired')
        where moment_id = d.moment_id and session_id = d.session_id;
      continue;
    end if;
    if d.request_id is null then
      if d.ticket_id is null then
        v_request_id := net.http_post(
          url := 'https://exp.host/--/api/v2/push/send', headers := headers,
          body := jsonb_build_array(jsonb_build_object(
            'to', d.token, 'title', 'New Moment', 'body', 'A new photo was captured in your Moments.',
            'sound', 'default', 'channelId', 'default', 'priority', 'high',
            'data', jsonb_build_object('type', 'moment_capture', 'momentId', d.moment_id)
          )), timeout_milliseconds := 10000);
      else
        v_request_id := net.http_post(
          url := 'https://exp.host/--/api/v2/push/getReceipts', headers := headers,
          body := jsonb_build_object('ids', jsonb_build_array(d.ticket_id)), timeout_milliseconds := 10000);
      end if;
      update moment_push.deliveries q set request_id = v_request_id, requested_at = now(),
        next_attempt = now() + interval '20 seconds', attempts = attempts + 1,
        sent_token = case when d.ticket_id is null then d.token else d.sent_token end
        where q.moment_id = d.moment_id and q.session_id = d.session_id;
      continue;
    end if;

    select status_code, content into res from net._http_response where id = d.request_id;
    if not found and d.requested_at > now() - interval '2 minutes' then continue; end if;
    result := null;
    if res.status_code = 200 then
      begin
        result := case when d.ticket_id is null then res.content::jsonb->'data'->0
                       else res.content::jsonb->'data'->d.ticket_id end;
      exception when invalid_text_representation then result := null;
      end;
    end if;
    if result->>'status' = 'ok' and (d.ticket_id is not null or result->>'id' is not null) then
      update moment_push.deliveries set request_id = null, last_error = null, attempts = 0,
        ticket_id = coalesce(d.ticket_id, result->>'id'),
        next_attempt = case when d.ticket_id is null then now() + interval '15 minutes' end
        where moment_id = d.moment_id and session_id = d.session_id;
      continue;
    end if;
    problem := coalesce(result->'details'->>'error', 'HTTP ' || res.status_code, 'No response');
    if problem = 'DeviceNotRegistered' then
      delete from moment_push.devices where session_id = d.session_id and token = d.sent_token;
    end if;
    update moment_push.deliveries set request_id = null, last_error = problem,
      ticket_id = case when problem in ('MessageRateExceeded', 'DeviceNotRegistered') then null else d.ticket_id end,
      next_attempt = case
        when problem in ('DeviceNotRegistered', 'MessageRateExceeded') or res.status_code is null
          or res.status_code >= 500 or res.status_code = 429 or (res.status_code = 200 and result is null)
        then now() + make_interval(mins => least(30, 1 << least(d.attempts, 5))) end
      where moment_id = d.moment_id and session_id = d.session_id;
  end loop;
end;
$$;

create function public.queue_moment_capture_push(p_user_id uuid, p_moment_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into moment_push.captures(moment_id)
    select id from public.moments where id = p_moment_id and user_id = p_user_id
    on conflict do nothing;
  if not found then return; end if;
  insert into moment_push.deliveries(moment_id, session_id)
    select p_moment_id, dev.session_id from moment_push.devices dev
    join auth.sessions s on s.id = dev.session_id
    where s.user_id = p_user_id and (s.not_after is null or s.not_after > now());
  perform moment_push.dispatch(p_moment_id);
end;
$$;

revoke all on function public.register_moment_push_device(text) from public, anon, authenticated;
grant execute on function public.register_moment_push_device(text) to authenticated;
revoke all on function public.queue_moment_capture_push(uuid, uuid) from public, anon, authenticated;
grant execute on function public.queue_moment_capture_push(uuid, uuid) to service_role;
revoke all on function moment_push.dispatch(uuid) from public, anon, authenticated;
select cron.schedule('smartroom-moment-push', '* * * * *', 'select moment_push.dispatch()');
notify pgrst, 'reload schema';
commit;
