-- Structured details generated for existing and future voice notes.
begin;

alter table public.voice_notes
  add column if not exists important_details jsonb not null default '[]'::jsonb
    check (jsonb_typeof(important_details) = 'array');

notify pgrst, 'reload schema';
commit;
