-- Add optional cancel_reason to workout_sessions when a workout is abandoned.
begin;

alter table public.workout_sessions
  add column if not exists cancel_reason text;

notify pgrst, 'reload schema';
commit;
