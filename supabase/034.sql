-- Use display names for Moment authors, migrate reactions to the emoji set,
-- and notify every household member who can view Moments.
begin;

alter table public.moment_reactions
  drop constraint if exists moment_reactions_reaction_check;
update public.moment_reactions
set reaction = case reaction
  when 'like' then 'heart'
  when 'love' then 'heart'
  when 'laugh' then 'haha'
  when 'sad' then 'cry'
  else reaction
end;
alter table public.moment_reactions
  add constraint moment_reactions_reaction_check
  check (reaction in ('heart', 'haha', 'wow', 'cry', 'angry'));

create or replace function public.list_moment_author_names(
  p_owner_id uuid,
  p_member_ids uuid[]
)
returns table(member_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.has_household_module_access(p_owner_id, 'moments') then
    raise exception 'Moment access denied' using errcode = '42501';
  end if;
  if p_member_ids is null or cardinality(p_member_ids) > 100 then
    raise exception 'Invalid Moment author list' using errcode = '22023';
  end if;

  return query
    select requested.member_id,
      coalesce(nullif(trim(profile.display_name), ''), 'Household member')
    from (
      select distinct candidate.member_id
      from unnest(p_member_ids) as candidate(member_id)
    ) requested
    join public.moments moment
      on moment.user_id = p_owner_id and moment.posted_by = requested.member_id
    left join public.profiles profile on profile.id = requested.member_id
    where requested.member_id = p_owner_id
      or exists (
        select 1
        from public.notification_share_members membership
        where membership.owner_id = p_owner_id
          and membership.member_id = requested.member_id
      );
end;
$$;
revoke all on function public.list_moment_author_names(uuid, uuid[]) from public, anon;
grant execute on function public.list_moment_author_names(uuid, uuid[]) to authenticated;

create or replace function public.notify_moment_shared_members()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message text;
begin
  select coalesce(nullif(trim(profile.display_name), ''), 'Someone') || ' shared a moment'
  into v_message
  from public.profiles profile
  where profile.id = new.posted_by;
  v_message := coalesce(v_message, 'Someone shared a moment');

  insert into public.notifications (
    owner_id, message, title, body, status, source_type, source_id,
    dedupe_key, data, scheduled_at
  )
  select
    recipient.member_id,
    v_message,
    'New moment',
    v_message,
    'active',
    'moment_shared',
    new.id,
    'moment-shared:' || new.id::text || ':' || recipient.member_id::text,
    jsonb_build_object(
      'path', '/notes',
      'type', 'moment_shared',
      'momentId', new.id,
      'workspaceOwnerId', new.user_id
    ),
    now()
  from (
    select new.user_id as member_id
    union
    select membership.member_id
    from public.notification_share_members membership
    where membership.owner_id = new.user_id
  ) recipient
  where recipient.member_id is distinct from new.posted_by
    and (
      recipient.member_id = new.user_id
      or coalesce((
        select access.enabled
        from public.household_module_access access
        where access.owner_id = new.user_id
          and access.member_id = recipient.member_id
          and access.module_key = 'moments'
      ), true)
    )
  on conflict (owner_id, dedupe_key) where dedupe_key is not null do nothing;

  return new;
end;
$$;
revoke all on function public.notify_moment_shared_members() from public, anon, authenticated;

drop trigger if exists moments_notify_shared_members on public.moments;
create trigger moments_notify_shared_members
  after insert on public.moments
  for each row execute function public.notify_moment_shared_members();

notify pgrst, 'reload schema';
commit;
