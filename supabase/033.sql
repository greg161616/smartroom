-- Allow each signed-in account to delete only its own notifications.
begin;

grant delete on public.notifications to authenticated;

drop policy if exists notifications_delete_own on public.notifications;
create policy notifications_delete_own on public.notifications
  for delete to authenticated
  using (owner_id = (select auth.uid()));

notify pgrst, 'reload schema';
commit;
