-- Account-synced Salary PIN protection with server-side hashing and attempt throttling.
begin;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.salary_pin_protections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  pin_hash text not null,
  failed_attempts smallint not null default 0 check (failed_attempts between 0 and 4),
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.salary_pin_protections enable row level security;
revoke all on public.salary_pin_protections from public, anon, authenticated;

create or replace function public.salary_pin_status()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.salary_pin_protections
      where user_id = auth.uid()
    );
$$;

create or replace function public.consume_salary_pin_attempt(p_pin text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_protection public.salary_pin_protections%rowtype;
  v_attempts smallint;
begin
  if v_user_id is null then
    raise exception 'Login required' using errcode = '42501';
  end if;

  select * into v_protection
  from public.salary_pin_protections
  where user_id = v_user_id
  for update;
  if not found then
    return false;
  end if;
  if v_protection.locked_until is not null and v_protection.locked_until > now() then
    return false;
  end if;

  if p_pin ~ '^[0-9]{6}$'
    and extensions.crypt(p_pin, v_protection.pin_hash) = v_protection.pin_hash then
    update public.salary_pin_protections
    set failed_attempts = 0, locked_until = null, updated_at = now()
    where user_id = v_user_id;
    return true;
  end if;

  v_attempts := v_protection.failed_attempts + 1;
  if v_attempts >= 5 then
    update public.salary_pin_protections
    set failed_attempts = 0, locked_until = now() + interval '10 minutes', updated_at = now()
    where user_id = v_user_id;
  else
    update public.salary_pin_protections
    set failed_attempts = v_attempts, locked_until = null, updated_at = now()
    where user_id = v_user_id;
  end if;
  return false;
end;
$$;

create or replace function public.set_salary_pin(p_pin text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{6}$' then
    raise exception 'Salary PIN must contain exactly six digits' using errcode = '22023';
  end if;

  insert into public.salary_pin_protections(user_id, pin_hash)
  values (v_user_id, extensions.crypt(p_pin, extensions.gen_salt('bf', 12)));
exception when unique_violation then
  raise exception 'Salary PIN is already configured. Verify it or use email recovery'
    using errcode = '23505';
end;
$$;

create or replace function public.verify_salary_pin(p_pin text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select public.consume_salary_pin_attempt(p_pin);
$$;

create or replace function public.reset_salary_pin(p_pin text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_auth_time bigint;
begin
  if v_user_id is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{6}$' then
    raise exception 'Salary PIN must contain exactly six digits' using errcode = '22023';
  end if;

  begin
    v_auth_time := nullif(auth.jwt() ->> 'auth_time', '')::bigint;
  exception when invalid_text_representation then
    v_auth_time := null;
  end;
  if v_auth_time is null or to_timestamp(v_auth_time) < now() - interval '10 minutes' then
    raise exception 'Verify your account by email before resetting the Salary PIN'
      using errcode = '42501';
  end if;

  insert into public.salary_pin_protections(user_id, pin_hash, failed_attempts, locked_until, updated_at)
  values (v_user_id, extensions.crypt(p_pin, extensions.gen_salt('bf', 12)), 0, null, now())
  on conflict (user_id) do update
  set pin_hash = excluded.pin_hash,
      failed_attempts = 0,
      locked_until = null,
      updated_at = now();
end;
$$;

revoke all on function public.salary_pin_status() from public, anon, authenticated;
revoke all on function public.consume_salary_pin_attempt(text) from public, anon, authenticated;
revoke all on function public.set_salary_pin(text) from public, anon, authenticated;
revoke all on function public.verify_salary_pin(text) from public, anon, authenticated;
revoke all on function public.reset_salary_pin(text) from public, anon, authenticated;

grant execute on function public.salary_pin_status() to authenticated;
grant execute on function public.set_salary_pin(text) to authenticated;
grant execute on function public.verify_salary_pin(text) to authenticated;
grant execute on function public.reset_salary_pin(text) to authenticated;

notify pgrst, 'reload schema';
commit;
