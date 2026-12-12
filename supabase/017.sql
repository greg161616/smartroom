-- Private, user-owned Instant Moments metadata for SmartRoom Notes.
-- Images are stored privately in Cloudflare R2; only metadata lives in Supabase.
begin;

create table if not exists public.moments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  object_key text not null unique
    check (length(trim(object_key)) between 8 and 300),
  caption text not null default ''
    check (length(caption) <= 2000),
  file_size integer not null
    check (file_size > 0 and file_size <= 2097152),
  mime_type text not null
    check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  is_favorite boolean not null default false,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint moments_object_key_matches_record check (
    object_key = 'moments/' || user_id::text || '/' || id::text || '.' ||
      case mime_type
        when 'image/jpeg' then 'jpg'
        when 'image/png' then 'png'
        when 'image/webp' then 'webp'
      end
  )
);

create index if not exists moments_user_captured_idx
  on public.moments (user_id, captured_at desc, created_at desc);

create index if not exists moments_user_favorite_idx
  on public.moments (user_id, is_favorite, captured_at desc);

alter table public.moments enable row level security;
revoke all on public.moments from anon, authenticated;
grant select, insert, update, delete on public.moments to authenticated;

create policy moments_select_own on public.moments
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy moments_insert_own on public.moments
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and object_key like ('moments/' || (select auth.uid())::text || '/%')
  );

create policy moments_update_own on public.moments
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and object_key like ('moments/' || (select auth.uid())::text || '/%')
  );

create policy moments_delete_own on public.moments
  for delete to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.set_moment_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists moments_set_updated_at on public.moments;
create trigger moments_set_updated_at
  before update on public.moments
  for each row execute function public.set_moment_updated_at();

notify pgrst, 'reload schema';
commit;
