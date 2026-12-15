-- Add monthly and yearly recurrence options for calendar events.
begin;

alter table public.calendar_events
  drop constraint if exists calendar_events_recurrence_check;

alter table public.calendar_events
  add constraint calendar_events_recurrence_check
  check (recurrence in ('none', 'daily', 'weekly', 'monthly', 'yearly'));

notify pgrst, 'reload schema';
commit;
