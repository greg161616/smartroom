-- Centralized, idempotent automation and notification processing.
begin;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

alter table public.notifications
  add column title text not null default 'Notification',
  add column body text,
  add column status text not null default 'active'
    check (status in ('active', 'snoozed', 'completed', 'dismissed', 'failed')),
  add column source_type text not null default 'manual'
    check (source_type in ('manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test')),
  add column source_id uuid,
  add column automation_id uuid,
  add column dedupe_key text,
  add column data jsonb not null default '{}'::jsonb,
  add column scheduled_at timestamptz not null default now(),
  add column read_at timestamptz,
  add column snoozed_until timestamptz,
  add column delivery_revision integer not null default 1 check (delivery_revision > 0),
  add column updated_at timestamptz not null default now();

update public.notifications set body = message where body is null;
alter table public.notifications alter column body set not null;

create table public.automations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 120),
  body text not null check (length(trim(body)) between 1 and 1000),
  source_type text not null default 'manual'
    check (source_type in ('manual', 'calendar_event', 'workout', 'attendance', 'salary')),
  schedule_at timestamptz not null,
  next_run_at timestamptz,
  recurrence text not null default 'one_time'
    check (recurrence in ('one_time', 'daily', 'weekly', 'monthly')),
  recurrence_interval smallint not null default 1 check (recurrence_interval between 1 and 365),
  timezone text not null default 'Asia/Manila',
  enabled boolean not null default true,
  status text not null default 'active'
    check (status in ('active', 'completed', 'failed', 'cancelled')),
  last_error text,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (source_type = 'manual' or not enabled or next_run_at is not null),
  check (status <> 'completed' or not enabled)
);
alter table public.notifications
  add constraint notifications_automation_fk
  foreign key (automation_id) references public.automations(id) on delete set null;

create table public.notification_preferences (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  browser_notifications boolean not null default false,
  sound_enabled boolean not null default false,
  attendance_weekdays smallint[] not null default '{}'
    check (attendance_weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  time_in_reminder_time time,
  time_out_reminder_time time,
  missing_attendance_reminder_time time,
  salary_cutoff_enabled boolean not null default false,
  salary_lead_days smallint not null default 1 check (salary_lead_days between 0 and 30),
  salary_reminder_time time not null default '09:00',
  timezone text not null default 'Asia/Manila' check (timezone = 'Asia/Manila'),
  updated_at timestamptz not null default now()
);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null check (length(endpoint) between 1 and 2048),
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(owner_id, endpoint)
);

create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  notification_id uuid not null references public.notifications(id) on delete cascade,
  channel text not null check (channel in ('in_app', 'browser', 'push')),
  delivery_revision integer not null check (delivery_revision > 0),
  status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(notification_id, channel, delivery_revision)
);

create index automations_due_idx on public.automations (next_run_at)
  where enabled and status = 'active';
create index automations_owner_idx on public.automations (owner_id, created_at desc);
create unique index notifications_owner_dedupe_idx
  on public.notifications (owner_id, dedupe_key) where dedupe_key is not null;
create index notifications_unread_idx
  on public.notifications (owner_id, created_at desc) where read_at is null;
create index notifications_status_idx on public.notifications (owner_id, status, created_at desc);
create index notification_deliveries_owner_idx
  on public.notification_deliveries (owner_id, created_at desc);

alter table public.automations enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_deliveries enable row level security;
alter table public.notifications enable row level security;

revoke all on public.automations, public.notification_preferences, public.push_subscriptions,
  public.notification_deliveries, public.notifications from anon, authenticated;
grant select, insert, update, delete on public.automations to authenticated;
grant select, insert, update on public.notification_preferences to authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select on public.notification_deliveries to authenticated;
grant select on public.notifications to authenticated;
grant update(read_at, status, snoozed_until) on public.notifications to authenticated;

drop policy if exists own_notifications on public.notifications;
create policy notifications_select_own on public.notifications
  for select to authenticated using (owner_id = (select auth.uid()));
create policy notifications_update_own on public.notifications
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy automations_select_own on public.automations
  for select to authenticated using (owner_id = (select auth.uid()));
create policy automations_insert_own on public.automations
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and source_type = 'manual');
create policy automations_update_own on public.automations
  for update to authenticated
  using (owner_id = (select auth.uid()) and source_type = 'manual')
  with check (owner_id = (select auth.uid()) and source_type = 'manual');
create policy automations_delete_own on public.automations
  for delete to authenticated using (owner_id = (select auth.uid()) and source_type = 'manual');

create policy notification_preferences_own on public.notification_preferences
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy push_subscriptions_own on public.push_subscriptions
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
create policy notification_deliveries_select_own on public.notification_deliveries
  for select to authenticated using (owner_id = (select auth.uid()));

create function public.set_automation_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create trigger automations_updated_at before update on public.automations
  for each row execute function public.set_automation_updated_at();
create trigger notification_preferences_updated_at before update on public.notification_preferences
  for each row execute function public.set_automation_updated_at();
create trigger push_subscriptions_updated_at before update on public.push_subscriptions
  for each row execute function public.set_automation_updated_at();
create trigger notification_deliveries_updated_at before update on public.notification_deliveries
  for each row execute function public.set_automation_updated_at();
create trigger notifications_updated_at before update on public.notifications
  for each row execute function public.set_automation_updated_at();

create function public.enqueue_system_notification(
  p_owner_id uuid,
  p_source_type text,
  p_source_id uuid,
  p_occurrence timestamptz,
  p_dedupe_key text,
  p_title text,
  p_body text,
  p_data jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notification_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_source_type not in ('manual', 'calendar_event', 'workout', 'attendance', 'salary')
     or p_dedupe_key is null or length(p_dedupe_key) > 400
     or length(trim(p_title)) not between 1 and 120
     or length(trim(p_body)) not between 1 and 1000 then
    raise exception 'Invalid notification payload';
  end if;

  if p_source_type = 'calendar_event' then
    update public.event_reminders r
      set last_notified_occurrence = p_occurrence
      from public.calendar_events e
      where r.id = p_source_id and r.event_id = e.id
        and r.owner_id = p_owner_id and e.owner_id = p_owner_id
        and r.enabled and r.last_notified_occurrence is distinct from p_occurrence;
    if not found then return null; end if;
  elsif p_source_type = 'workout' then
    update public.workout_schedules
      set last_notified_occurrence = p_occurrence
      where id = p_source_id and owner_id = p_owner_id
        and enabled and reminder_enabled
        and last_notified_occurrence is distinct from p_occurrence;
    if not found then return null; end if;
  end if;

  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id, automation_id,
    dedupe_key, data, scheduled_at
  ) values (
    p_owner_id, p_body, p_title, p_body, 'active', p_source_type, p_source_id,
    case when p_source_type = 'manual' then p_source_id else null end,
    p_dedupe_key, coalesce(p_data, '{}'::jsonb), now()
  )
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_notification_id;

  if v_notification_id is not null then
    insert into public.notification_deliveries (
      owner_id, notification_id, channel, delivery_revision, status
    ) values (p_owner_id, v_notification_id, 'in_app', 1, 'delivered')
    on conflict (notification_id, channel, delivery_revision) do nothing;
  end if;
  return v_notification_id;
end;
$$;

create function public.process_due_automations(p_now timestamptz default now(), p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_auto public.automations%rowtype;
  v_local timestamp;
  v_next timestamptz;
  v_count integer := 0;
  v_notification uuid;
  v_months integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_limit < 1 or p_limit > 1000 then raise exception 'Invalid processing limit'; end if;

  for v_auto in
    select * from public.automations
    where enabled and status = 'active' and source_type = 'manual'
      and next_run_at <= p_now
    order by next_run_at
    for update skip locked
    limit p_limit
  loop
    v_notification := public.enqueue_system_notification(
      v_auto.owner_id,
      'manual',
      v_auto.id,
      v_auto.next_run_at,
      'automation:' || v_auto.id::text || ':' || extract(epoch from v_auto.next_run_at)::bigint::text,
      v_auto.title,
      v_auto.body,
      v_auto.data
    );
    if v_auto.recurrence = 'one_time' then
      update public.automations set enabled = false, status = 'completed', next_run_at = null
        where id = v_auto.id;
    else
      v_local := v_auto.next_run_at at time zone v_auto.timezone;
      if v_auto.recurrence = 'daily' then
        v_local := v_local + make_interval(days => v_auto.recurrence_interval);
      elsif v_auto.recurrence = 'weekly' then
        v_local := v_local + make_interval(days => 7 * v_auto.recurrence_interval);
      else
        v_months := (
          (extract(year from v_auto.next_run_at at time zone v_auto.timezone)::integer
            - extract(year from v_auto.schedule_at at time zone v_auto.timezone)::integer) * 12
          + extract(month from v_auto.next_run_at at time zone v_auto.timezone)::integer
            - extract(month from v_auto.schedule_at at time zone v_auto.timezone)::integer
        );
        v_months := (v_months / v_auto.recurrence_interval + 1) * v_auto.recurrence_interval;
        v_local := (v_auto.schedule_at at time zone v_auto.timezone)
          + make_interval(months => v_months);
      end if;
      v_next := v_local at time zone v_auto.timezone;
      update public.automations set next_run_at = v_next where id = v_auto.id;
    end if;
    v_count := v_count + 1;
  end loop;

  with resumed as (
    update public.notifications
      set status = 'active', snoozed_until = null, read_at = null,
          delivery_revision = delivery_revision + 1
      where status = 'snoozed' and snoozed_until <= p_now
      returning id, owner_id, delivery_revision
  )
  insert into public.notification_deliveries (
    owner_id, notification_id, channel, delivery_revision, status
  )
  select owner_id, id, 'in_app', delivery_revision, 'delivered' from resumed
  on conflict (notification_id, channel, delivery_revision) do nothing;

  return v_count;
end;
$$;

create function public.claim_notification_delivery(p_notification_id uuid, p_channel text, p_revision integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_channel not in ('browser', 'push') then
    raise exception 'Authenticated user and a client delivery channel are required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.notifications n
    where n.id = p_notification_id and n.owner_id = auth.uid()
      and n.status = 'active' and n.delivery_revision = p_revision
  ) then return false; end if;
  insert into public.notification_deliveries (
    owner_id, notification_id, channel, delivery_revision, status
  ) values (auth.uid(), p_notification_id, p_channel, p_revision, 'pending')
  on conflict (notification_id, channel, delivery_revision) do nothing;
  return found;
end;
$$;

create function public.finish_notification_delivery(p_notification_id uuid, p_channel text, p_revision integer, p_status text, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_channel not in ('browser', 'push')
     or p_status not in ('delivered', 'failed') then
    raise exception 'Invalid notification delivery update' using errcode = '42501';
  end if;
  update public.notification_deliveries
    set status = p_status, error = left(p_error, 500)
    where owner_id = auth.uid()
      and notification_id = p_notification_id
      and channel = p_channel
      and delivery_revision = p_revision;
  if not found then raise exception 'Notification delivery claim not found'; end if;
end;
$$;

create function public.create_test_notification()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Login required' using errcode = '42501'; end if;
  insert into public.notifications (
    owner_id, message, title, body, source_type, dedupe_key, data, scheduled_at
  ) values (
    auth.uid(), 'This is a test notification.', 'Test notification',
    'This is a test notification.', 'test', 'test:' || gen_random_uuid()::text,
    '{}'::jsonb, now()
  ) returning id into v_id;
  insert into public.notification_deliveries (
    owner_id, notification_id, channel, delivery_revision, status
  ) values (auth.uid(), v_id, 'in_app', 1, 'delivered');
  return v_id;
end;
$$;

revoke all on function public.enqueue_system_notification(uuid, text, uuid, timestamptz, text, text, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.process_due_automations(timestamptz, integer)
  from public, anon, authenticated;
revoke all on function public.claim_notification_delivery(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.finish_notification_delivery(uuid, text, integer, text, text)
  from public, anon, authenticated;
revoke all on function public.create_test_notification()
  from public, anon;
grant execute on function public.enqueue_system_notification(uuid, text, uuid, timestamptz, text, text, text, jsonb)
  to service_role;
grant execute on function public.process_due_automations(timestamptz, integer) to service_role;
grant execute on function public.claim_notification_delivery(uuid, text, integer) to authenticated;
grant execute on function public.finish_notification_delivery(uuid, text, integer, text, text) to authenticated;
grant execute on function public.create_test_notification() to authenticated;

-- Store project_url and service_role_key in Supabase Vault before scheduling the job.
create function public.invoke_automation_processor()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_key text;
  v_request_id bigint;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
  if v_url is null or v_key is null then
    raise exception 'Configure project_url and service_role_key in Supabase Vault first';
  end if;
  select net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/automation-processor',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_key,
      'Authorization', 'Bearer ' || v_key
    ),
    body := jsonb_build_object('requested_at', now()),
    timeout_milliseconds := 10000
  ) into v_request_id;
  return v_request_id;
end;
$$;

create function public.schedule_automation_processor()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare v_job_id bigint;
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'project_url')
     or not exists (select 1 from vault.decrypted_secrets where name = 'service_role_key') then
    raise exception 'Configure project_url and service_role_key in Supabase Vault first';
  end if;
  perform cron.unschedule(jobid) from cron.job where jobname = 'smartroom-automation-processor';
  select cron.schedule(
    'smartroom-automation-processor',
    '* * * * *',
    'select public.invoke_automation_processor();'
  ) into v_job_id;
  return v_job_id;
end;
$$;

revoke all on function public.invoke_automation_processor() from public, anon, authenticated;
revoke all on function public.schedule_automation_processor() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
