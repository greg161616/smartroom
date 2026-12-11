-- Private, user-owned notes for the SmartRoom app.
begin;

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'Untitled note',
  content text not null default '',
  category text not null default 'General',
  pinned boolean not null default false,
  checklist jsonb not null default '[]'::jsonb
    check (jsonb_typeof(checklist) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index notes_owner_updated_idx
  on public.notes (owner_id, updated_at desc);

alter table public.notes enable row level security;
revoke all on public.notes from anon, authenticated;
grant select, insert, update, delete on public.notes to authenticated;

create policy notes_select_own on public.notes
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy notes_insert_own on public.notes
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy notes_update_own on public.notes
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy notes_delete_own on public.notes
  for delete to authenticated
  using (owner_id = (select auth.uid()));

create function public.set_note_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger notes_set_updated_at
  before update on public.notes
  for each row execute function public.set_note_updated_at();

notify pgrst, 'reload schema';
commit;
