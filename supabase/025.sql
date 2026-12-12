-- Record meaningful user activity in Notifications and reuse the app push pipeline.
begin;

alter table public.notifications
  drop constraint if exists notifications_source_type_check;
alter table public.notifications
  add constraint notifications_source_type_check
  check (source_type in (
    'manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test',
    'shared_notification', 'moment_capture', 'note_activity',
    'schedule_activity', 'workout_activity', 'voice_note_activity'
  ));

create function public.create_activity_notification(
  p_owner_id uuid,
  p_source_type text,
  p_source_id uuid,
  p_dedupe_key text,
  p_title text,
  p_body text,
  p_path text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_owner_id is null
     or p_source_type is null
     or p_source_type not in ('note_activity', 'schedule_activity', 'workout_activity', 'voice_note_activity')
     or p_source_id is null
     or p_dedupe_key is null
     or length(p_dedupe_key) > 400
     or p_title is null
     or p_body is null
     or p_path is null
     or p_path not in ('/notes', '/activity') then
    raise exception 'Invalid activity notification' using errcode = '22023';
  end if;

  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id,
    dedupe_key, data, scheduled_at
  ) values (
    p_owner_id, p_body, p_title, p_body, 'active', p_source_type, p_source_id,
    p_dedupe_key, jsonb_build_object('path', p_path, 'type', p_source_type), now()
  )
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;
end;
$$;

revoke all on function public.create_activity_notification(uuid, text, uuid, text, text, text, text)
  from public, anon, authenticated;

create function public.notify_note_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.create_activity_notification(
    new.owner_id, 'note_activity', new.id, 'note-added:' || new.id::text,
    'Note added', 'A new note was added.', '/notes'
  );
  return new;
end;
$$;

create trigger notes_activity_notification
  after insert on public.notes
  for each row execute function public.notify_note_activity();

create function public.notify_calendar_event_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.create_activity_notification(
    new.owner_id, 'schedule_activity', new.id, 'calendar-event-added:' || new.id::text,
    'Calendar event added', 'A new event was added to your calendar.', '/activity'
  );
  return new;
end;
$$;

create trigger calendar_events_activity_notification
  after insert on public.calendar_events
  for each row execute function public.notify_calendar_event_activity();

create function public.notify_automation_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.create_activity_notification(
    new.owner_id, 'schedule_activity', new.id, 'automation-added:' || new.id::text,
    'Room schedule added', 'A new room schedule was created.', '/activity'
  );
  return new;
end;
$$;

create trigger automations_activity_notification
  after insert on public.automations
  for each row execute function public.notify_automation_activity();

create function public.notify_device_schedule_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
begin
  select r.owner_id into v_owner_id
  from public.relays relay
  join public.devices device on device.id = relay.device_id
  join public.rooms r on r.id = device.room_id
  where relay.id = new.relay_id;

  if v_owner_id is not null then
    perform public.create_activity_notification(
      v_owner_id, 'schedule_activity', new.batch_id,
      'device-schedule-added:' || new.batch_id::text,
      'Device schedule added', 'A new device schedule was created.', '/activity'
    );
  end if;
  return new;
end;
$$;

create trigger device_schedules_activity_notification
  after insert on public.schedules
  for each row execute function public.notify_device_schedule_activity();

create function public.notify_workout_schedule_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.create_activity_notification(
    new.owner_id, 'schedule_activity', new.id,
    'workout-schedule-added:' || new.owner_id::text || ':' || new.created_at::text || ':' ||
      coalesce(new.plan_id::text, new.routine_name),
    'Workout scheduled', 'A workout schedule was created.', '/activity'
  );
  return new;
end;
$$;

create trigger workout_schedules_activity_notification
  after insert on public.workout_schedules
  for each row execute function public.notify_workout_schedule_activity();

create function public.notify_workout_completion_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'completed' and old.status is distinct from new.status then
    perform public.create_activity_notification(
      new.owner_id, 'workout_activity', new.id, 'workout-completed:' || new.id::text,
      'Workout completed', 'A workout was completed.', '/activity'
    );
  end if;
  return new;
end;
$$;

create trigger workout_sessions_activity_notification
  after update of status on public.workout_sessions
  for each row execute function public.notify_workout_completion_activity();

create function public.notify_voice_note_completion_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'completed' and old.status is distinct from new.status then
    perform public.create_activity_notification(
      new.user_id, 'voice_note_activity', new.id, 'voice-note-completed:' || new.id::text,
      'Voice note ready', 'A voice note has finished processing.', '/notes'
    );
  end if;
  return new;
end;
$$;

create trigger voice_notes_activity_notification
  after update of status on public.voice_notes
  for each row execute function public.notify_voice_note_completion_activity();

revoke all on function public.notify_note_activity() from public, anon, authenticated;
revoke all on function public.notify_calendar_event_activity() from public, anon, authenticated;
revoke all on function public.notify_automation_activity() from public, anon, authenticated;
revoke all on function public.notify_device_schedule_activity() from public, anon, authenticated;
revoke all on function public.notify_workout_schedule_activity() from public, anon, authenticated;
revoke all on function public.notify_workout_completion_activity() from public, anon, authenticated;
revoke all on function public.notify_voice_note_completion_activity() from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
