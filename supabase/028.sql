-- Shared Moments feed, per-viewer peek state, reactions, and comments.
-- Requires migrations 017.sql and 027.sql.
begin;

alter table public.moments
  add column posted_by uuid references auth.users(id) on delete set null;

update public.moments
set posted_by = user_id
where posted_by is null;

alter table public.moments
  alter column posted_by set default auth.uid();

drop policy if exists moments_member_access on public.moments;
create policy moments_member_select on public.moments
  for select to authenticated
  using (public.has_household_module_access(user_id, 'moments'));
create policy moments_member_insert on public.moments
  for insert to authenticated
  with check (
    public.has_household_module_access(user_id, 'moments')
    and posted_by = (select auth.uid())
    and object_key like ('moments/' || user_id::text || '/%')
  );
create policy moments_member_update on public.moments
  for update to authenticated
  using (
    public.has_household_module_access(user_id, 'moments')
    and (posted_by = (select auth.uid()) or user_id = (select auth.uid()))
  )
  with check (
    public.has_household_module_access(user_id, 'moments')
    and (posted_by = (select auth.uid()) or user_id = (select auth.uid()))
  );
create policy moments_member_delete on public.moments
  for delete to authenticated
  using (
    public.has_household_module_access(user_id, 'moments')
    and (posted_by = (select auth.uid()) or user_id = (select auth.uid()))
  );

create function public.prevent_moment_identity_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id
    or new.posted_by is distinct from old.posted_by
    or new.object_key is distinct from old.object_key then
    raise exception 'Moment ownership and storage identity cannot be changed'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger moments_prevent_identity_change
  before update on public.moments
  for each row execute function public.prevent_moment_identity_change();
revoke all on function public.prevent_moment_identity_change() from public, anon, authenticated;

create table public.moment_views (
  moment_id uuid not null references public.moments(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (moment_id, viewer_id)
);
create index moment_views_viewer_idx on public.moment_views(viewer_id, viewed_at desc);
alter table public.moment_views enable row level security;
revoke all on public.moment_views from public, anon, authenticated;
grant select on public.moment_views to authenticated;

create policy moment_views_select_own on public.moment_views
  for select to authenticated
  using (
    viewer_id = (select auth.uid())
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  );

create table public.moment_reactions (
  moment_id uuid not null references public.moments(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  reaction text not null check (reaction in ('like', 'love', 'laugh', 'wow', 'sad')),
  created_at timestamptz not null default now(),
  primary key (moment_id, user_id)
);
create index moment_reactions_moment_idx on public.moment_reactions(moment_id, created_at);
alter table public.moment_reactions enable row level security;
revoke all on public.moment_reactions from public, anon, authenticated;
grant select, insert, update, delete on public.moment_reactions to authenticated;

create policy moment_reactions_select on public.moment_reactions
  for select to authenticated
  using (exists (
    select 1 from public.moments m
    where m.id = moment_id
      and public.has_household_module_access(m.user_id, 'moments')
  ));
create policy moment_reactions_insert on public.moment_reactions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  );
create policy moment_reactions_update on public.moment_reactions
  for update to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  )
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  );
create policy moment_reactions_delete on public.moment_reactions
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  );

create table public.moment_comments (
  id uuid primary key default gen_random_uuid(),
  moment_id uuid not null references public.moments(id) on delete cascade,
  author_id uuid default auth.uid() references auth.users(id) on delete set null,
  body text not null check (length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index moment_comments_moment_idx on public.moment_comments(moment_id, created_at);
alter table public.moment_comments enable row level security;
revoke all on public.moment_comments from public, anon, authenticated;
grant select, insert, delete on public.moment_comments to authenticated;

create policy moment_comments_select on public.moment_comments
  for select to authenticated
  using (exists (
    select 1 from public.moments m
    where m.id = moment_id
      and public.has_household_module_access(m.user_id, 'moments')
  ));
create policy moment_comments_insert on public.moment_comments
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and length(trim(body)) between 1 and 1000
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  );
create policy moment_comments_delete on public.moment_comments
  for delete to authenticated
  using (
    author_id = (select auth.uid())
    and exists (
      select 1 from public.moments m
      where m.id = moment_id
        and public.has_household_module_access(m.user_id, 'moments')
    )
  );

create or replace function public.list_unseen_moments(p_owner_id uuid, p_limit integer default 100)
returns table(
  id uuid,
  user_id uuid,
  posted_by uuid,
  object_key text,
  caption text,
  file_size integer,
  mime_type text,
  is_favorite boolean,
  captured_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.has_household_module_access(p_owner_id, 'moments') then
    raise exception 'Moment access denied' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid moment feed limit' using errcode = '22023';
  end if;

  return query
    select m.id, m.user_id, m.posted_by, m.object_key, m.caption, m.file_size,
      m.mime_type, m.is_favorite, m.captured_at, m.created_at, m.updated_at
    from public.moments m
    where m.user_id = p_owner_id
      and m.posted_by is distinct from auth.uid()
      and not exists (
        select 1 from public.moment_views v
        where v.moment_id = m.id and v.viewer_id = auth.uid()
      )
    order by m.captured_at desc, m.created_at desc
    limit p_limit;
end;
$$;
revoke all on function public.list_unseen_moments(uuid, integer) from public, anon;
grant execute on function public.list_unseen_moments(uuid, integer) to authenticated;

create or replace function public.mark_moment_viewed(p_moment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  select m.user_id into v_owner_id
  from public.moments m
  where m.id = p_moment_id;
  if not found or not public.has_household_module_access(v_owner_id, 'moments') then
    raise exception 'Moment not found or access denied' using errcode = '42501';
  end if;

  insert into public.moment_views(moment_id, viewer_id)
  values (p_moment_id, auth.uid())
  on conflict (moment_id, viewer_id) do nothing;
end;
$$;
revoke all on function public.mark_moment_viewed(uuid) from public, anon;
grant execute on function public.mark_moment_viewed(uuid) to authenticated;

do $$
declare
  v_table text;
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    foreach v_table in array array['moments', 'moment_views', 'moment_comments', 'moment_reactions'] loop
      if not exists (
        select 1 from pg_catalog.pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end loop;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
