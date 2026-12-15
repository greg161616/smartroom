-- Make monthly salary deductions follow recorded attendance.
begin;

create or replace function public.enforce_monthly_attendance_salary_rule()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.deduct_unpaid_absences := new.salary_type = 'monthly';
  return new;
end;
$$;

drop trigger if exists salary_settings_enforce_attendance_rule on public.salary_settings;
create trigger salary_settings_enforce_attendance_rule
  before insert or update on public.salary_settings
  for each row execute function public.enforce_monthly_attendance_salary_rule();

revoke all on function public.enforce_monthly_attendance_salary_rule()
  from public, anon, authenticated, service_role;

update public.salary_settings
set deduct_unpaid_absences = salary_type = 'monthly'
where deduct_unpaid_absences is distinct from (salary_type = 'monthly');

notify pgrst, 'reload schema';
commit;
