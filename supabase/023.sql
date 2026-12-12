-- Closed deals & 20% commission tracking for SmartRoom Salary.
begin;

create table if not exists public.salary_closed_deals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_name text not null check (length(trim(client_name)) between 1 and 160),
  deal_amount numeric(12, 2) not null check (deal_amount > 0),
  commission_rate numeric(5, 4) not null default 0.2000 check (commission_rate > 0 and commission_rate <= 1),
  commission_amount numeric(12, 2) generated always as (round(deal_amount * commission_rate, 2)) stored,
  proof_path text not null default '',
  closed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists salary_closed_deals_owner_closed_idx
  on public.salary_closed_deals (owner_id, closed_at desc);

alter table public.salary_closed_deals enable row level security;
revoke all on public.salary_closed_deals from anon, authenticated;
grant select, insert, update, delete on public.salary_closed_deals to authenticated;

create policy salary_closed_deals_select_own on public.salary_closed_deals
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy salary_closed_deals_insert_own on public.salary_closed_deals
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy salary_closed_deals_update_own on public.salary_closed_deals
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy salary_closed_deals_delete_own on public.salary_closed_deals
  for delete to authenticated
  using (owner_id = (select auth.uid()));

insert into storage.buckets (id, name, public)
values ('salary-proofs', 'salary-proofs', false)
on conflict (id) do nothing;

create policy salary_proofs_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'salary-proofs' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy salary_proofs_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'salary-proofs' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy salary_proofs_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'salary-proofs' and (storage.foldername(name))[1] = (select auth.uid())::text);

notify pgrst, 'reload schema';
commit;
