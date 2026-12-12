-- Store public registration requests for one server-configured approver.
begin;

create table public.account_registration_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null check (
    email = lower(trim(email))
    and length(email) between 3 and 320
  ),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'approved', 'declined')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  account_id uuid references auth.users(id) on delete set null
);

create unique index account_registration_requests_pending_email_idx
  on public.account_registration_requests ((lower(email)))
  where status = 'pending';
create index account_registration_requests_status_created_idx
  on public.account_registration_requests(status, created_at);

alter table public.account_registration_requests enable row level security;
revoke all on public.account_registration_requests from public, anon, authenticated;
grant select, insert, update, delete on public.account_registration_requests to service_role;

create or replace function public.submit_account_registration_request(p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
begin
  if length(v_email) not between 3 and 320
    or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;

  if exists (
    select 1 from auth.users u
    where lower(u.email) = v_email
  ) then
    return;
  end if;

  insert into public.account_registration_requests(email)
  values (v_email)
  on conflict ((lower(email))) where status = 'pending' do nothing;
end;
$$;
revoke all on function public.submit_account_registration_request(text)
  from public, anon, authenticated;
grant execute on function public.submit_account_registration_request(text) to service_role;

notify pgrst, 'reload schema';
commit;
