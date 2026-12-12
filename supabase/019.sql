-- Private, authenticated voice notes and audio storage.
begin;

create table public.voice_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'Voice note' check (length(trim(title)) between 1 and 200),
  transcript text not null default '',
  summary text not null default '',
  key_points jsonb not null default '[]'::jsonb
    check (jsonb_typeof(key_points) = 'array'),
  action_items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(action_items) = 'array'),
  deadlines jsonb not null default '[]'::jsonb
    check (jsonb_typeof(deadlines) = 'array'),
  tags text[] not null default '{}',
  audio_path text,
  audio_mime_type text not null default 'audio/mp4',
  duration integer not null default 0 check (duration between 0 and 86400),
  language text not null default 'unknown'
    check (language in ('English', 'Tagalog', 'Taglish', 'Other', 'unknown')),
  status text not null default 'queued'
    check (status in ('queued', 'uploading', 'transcribing', 'summarizing', 'completed', 'failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (audio_path is null or split_part(audio_path, '/', 1) = user_id::text)
);

create index voice_notes_user_created_idx
  on public.voice_notes (user_id, created_at desc);
create index voice_notes_user_status_idx
  on public.voice_notes (user_id, status)
  where status <> 'completed';

alter table public.voice_notes enable row level security;
revoke all on public.voice_notes from anon, authenticated;
grant select, insert, update, delete on public.voice_notes to authenticated;

create policy voice_notes_select_own on public.voice_notes
  for select to authenticated
  using (user_id = (select auth.uid()));
create policy voice_notes_insert_own on public.voice_notes
  for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy voice_notes_update_own on public.voice_notes
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy voice_notes_delete_own on public.voice_notes
  for delete to authenticated
  using (user_id = (select auth.uid()));

create function public.set_voice_note_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger voice_notes_set_updated_at
  before update on public.voice_notes
  for each row execute function public.set_voice_note_updated_at();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'voice-notes',
  'voice-notes',
  false,
  25000000,
  array['audio/mp4', 'audio/m4a', 'audio/webm', 'audio/3gpp', 'audio/wav', 'audio/mpeg']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create policy voice_notes_storage_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy voice_notes_storage_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy voice_notes_storage_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy voice_notes_storage_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

notify pgrst, 'reload schema';
commit;
