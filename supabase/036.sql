-- Send a push to the Moment author when another household member reacts.
begin;

alter table public.notifications
  drop constraint if exists notifications_source_type_check;
alter table public.notifications
  add constraint notifications_source_type_check
  check (source_type in (
    'manual', 'calendar_event', 'workout', 'attendance', 'salary', 'test',
    'shared_notification', 'moment_capture', 'note_activity',
    'schedule_activity', 'workout_activity', 'voice_note_activity',
    'app_update', 'moment_shared', 'moment_reaction'
  ));

create or replace function public.household_notification_module_key(
  p_source_type text, p_dedupe_key text, p_module_key text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_source_type
    when 'salary' then 'salary'
    when 'workout' then 'workouts'
    when 'workout_activity' then 'workouts'
    when 'calendar_event' then 'calendar'
    when 'attendance' then 'calendar'
    when 'moment_capture' then 'moments'
    when 'moment_shared' then 'moments'
    when 'moment_reaction' then 'moments'
    when 'note_activity' then 'notes'
    when 'voice_note_activity' then 'notes'
    when 'schedule_activity' then coalesce(
      case when p_module_key in ('iot', 'salary', 'other', 'calendar', 'workouts', 'activity') then p_module_key end,
      case
        when p_dedupe_key like 'device-schedule-added:%' then 'iot'
        when p_dedupe_key like 'calendar-event-added:%' then 'calendar'
        when p_dedupe_key like 'workout-schedule-added:%' then 'workouts'
        when p_dedupe_key like 'automation-added:%' then 'activity'
      end,
      'unknown'
    )
    else null
  end;
$$;
revoke all on function public.household_notification_module_key(text, text, text)
  from public, anon, authenticated;

create or replace function app_push.queue_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_module_key text;
begin
  if new.status <> 'active' then
    return new;
  end if;

  v_module_key := public.household_notification_module_key(new.source_type, new.dedupe_key, null);

  if tg_op = 'INSERT'
    and new.source_type not in ('shared_notification', 'app_update', 'moment_shared', 'moment_reaction') then
    insert into public.notifications (
      owner_id, message, title, body, status, source_type, dedupe_key, data, scheduled_at
    )
    select m.member_id, new.body, new.title, new.body, 'active', 'shared_notification',
      'shared:' || new.id::text || ':' || m.member_id::text,
      jsonb_build_object(
        'path', '/activity?section=notifications',
        'shared', true,
        'source_type', new.source_type,
        'workspace_owner_id', new.owner_id,
        'module_key', v_module_key
      ),
      new.scheduled_at
    from public.notification_share_members m
    where m.owner_id = new.owner_id
      and m.shared_notifications_enabled
      and (
        v_module_key is null
        or (
          v_module_key in ('iot', 'salary', 'notes', 'calendar', 'workouts', 'moments', 'activity', 'other')
          and (
            v_module_key not in ('iot', 'salary', 'other')
            or exists (
              select 1 from public.household_module_access a
              where a.owner_id = m.owner_id and a.member_id = m.member_id
                and a.module_key = v_module_key and a.enabled
            )
          )
        )
      )
    on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;
  end if;

  insert into app_push.deliveries(notification_id, session_id, delivery_revision)
  select new.id, sessions.id, new.delivery_revision
  from auth.sessions sessions
  join app_push.devices devices on devices.session_id = sessions.id
  where sessions.user_id = new.owner_id
    and (sessions.not_after is null or sessions.not_after > now())
    and (new.source_type <> 'app_update' or devices.platform = 'android')
  on conflict do nothing;

  perform app_push.dispatch();
  return new;
end;
$$;

create or replace function public.notify_moment_reaction_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient_id uuid;
  v_workspace_owner_id uuid;
  v_actor_name text;
  v_emoji text;
  v_body text;
begin
  if tg_op = 'UPDATE' and old.reaction is not distinct from new.reaction then
    return new;
  end if;

  select coalesce(moment.posted_by, moment.user_id), moment.user_id
  into v_recipient_id, v_workspace_owner_id
  from public.moments moment
  where moment.id = new.moment_id;
  if v_recipient_id is null or v_recipient_id = new.user_id then
    return new;
  end if;

  select coalesce(nullif(trim(profile.display_name), ''), 'Someone')
  into v_actor_name
  from public.profiles profile
  where profile.id = new.user_id;
  v_actor_name := coalesce(v_actor_name, 'Someone');

  v_emoji := case new.reaction
    when 'heart' then '❤️'
    when 'haha' then '😂'
    when 'wow' then '😮'
    when 'cry' then '😢'
    when 'angry' then '😡'
    else 'reacted'
  end;
  v_body := v_actor_name || ' reacted ' || v_emoji || ' to your photo.';

  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id, data, scheduled_at
  ) values (
    v_recipient_id,
    v_body,
    'New reaction to your Moment',
    v_body,
    'active',
    'moment_reaction',
    new.moment_id,
    jsonb_build_object(
      'path', '/notes',
      'type', 'moment_reaction',
      'momentId', new.moment_id,
      'workspaceOwnerId', v_workspace_owner_id
    ),
    now()
  );

  return new;
end;
$$;
revoke all on function public.notify_moment_reaction_author() from public, anon, authenticated;

drop trigger if exists moment_reactions_notify_author on public.moment_reactions;
create trigger moment_reactions_notify_author
  after insert or update of reaction on public.moment_reactions
  for each row execute function public.notify_moment_reaction_author();

notify pgrst, 'reload schema';
commit;
