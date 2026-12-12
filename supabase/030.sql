-- Require signed-in users to complete a private profile on first use.
begin;

alter table public.profiles
  add column birthday date,
  add column gender text;

alter table public.profiles
  add constraint profiles_gender_allowed
  check (gender is null or gender in ('female', 'male', 'non_binary', 'other', 'prefer_not_to_say'));

create or replace function public.save_my_profile(
  p_display_name text,
  p_birthday date,
  p_gender text
)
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
  if p_display_name is null or char_length(trim(p_display_name)) not between 1 and 80 then
    raise exception 'Name must be between 1 and 80 characters' using errcode = '22023';
  end if;
  if p_birthday is null or p_birthday > current_date then
    raise exception 'Enter a valid birthday that is not in the future' using errcode = '22023';
  end if;
  if p_gender is null or p_gender not in ('female', 'male', 'non_binary', 'other', 'prefer_not_to_say') then
    raise exception 'Choose a valid gender option' using errcode = '22023';
  end if;

  insert into public.profiles(id, display_name, birthday, gender)
  values (v_user_id, trim(p_display_name), p_birthday, p_gender)
  on conflict (id) do update
    set display_name = excluded.display_name,
        birthday = excluded.birthday,
        gender = excluded.gender;
end;
$$;

revoke all on function public.save_my_profile(text, date, text) from public, anon;
grant execute on function public.save_my_profile(text, date, text) to authenticated;

commit;
