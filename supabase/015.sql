-- Configurable salary calculations and immutable finalized cutoff snapshots.
begin;

create table public.salary_settings (
  owner_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  salary_type text not null check (salary_type in ('hourly', 'daily', 'monthly')),
  base_rate numeric(14,2) not null check (base_rate >= 0),
  cutoff_frequency text not null check (cutoff_frequency in ('weekly', 'biweekly', 'semi_monthly', 'monthly')),
  cutoff_anchor date,
  currency_code text not null default 'PHP' check (currency_code ~ '^[A-Z]{3}$'),
  standard_hours_per_day numeric(5,2) check (standard_hours_per_day between 0.01 and 24),
  monthly_workdays_per_month numeric(5,2) check (monthly_workdays_per_month between 0.01 and 31),
  paid_leave_policy text not null check (paid_leave_policy in ('paid', 'unpaid')),
  deduct_unpaid_absences boolean not null,
  expected_start_time time,
  late_deduction_per_minute numeric(14,4) not null default 0 check (late_deduction_per_minute >= 0),
  overtime_multiplier numeric(6,3) check (overtime_multiplier > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (salary_type = 'monthly' or monthly_workdays_per_month is null),
  check (salary_type <> 'monthly' or monthly_workdays_per_month is not null),
  check (salary_type = 'monthly' or not deduct_unpaid_absences),
  check (overtime_multiplier is null or standard_hours_per_day is not null),
  check (cutoff_frequency <> 'biweekly' or cutoff_anchor is not null)
);

create table public.salary_periods (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  start_date date not null,
  end_date date not null,
  status text not null default 'draft' check (status in ('draft', 'finalized', 'locked')),
  is_estimate boolean not null default true,
  present_days integer not null default 0 check (present_days >= 0),
  absent_days integer not null default 0 check (absent_days >= 0),
  late_days integer not null default 0 check (late_days >= 0),
  leave_days integer not null default 0 check (leave_days >= 0),
  payable_days numeric(8,2) not null default 0 check (payable_days >= 0),
  regular_hours numeric(10,2) not null default 0 check (regular_hours >= 0),
  approved_overtime_hours numeric(10,2) not null default 0 check (approved_overtime_hours >= 0),
  regular_earnings numeric(14,2) not null default 0,
  overtime_earnings numeric(14,2) not null default 0,
  allowances numeric(14,2) not null default 0,
  bonuses numeric(14,2) not null default 0,
  manual_additions numeric(14,2) not null default 0,
  deductions numeric(14,2) not null default 0,
  gross_pay numeric(14,2) not null default 0,
  net_pay numeric(14,2) not null default 0,
  calculation_snapshot jsonb not null default '{}'::jsonb,
  calculated_at timestamptz,
  finalized_at timestamptz,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, start_date, end_date),
  check (end_date >= start_date),
  check ((status = 'draft' and is_estimate) or (status <> 'draft' and not is_estimate)),
  check ((status = 'draft' and finalized_at is null and locked_at is null)
    or (status = 'finalized' and finalized_at is not null and locked_at is null)
    or (status = 'locked' and finalized_at is not null and locked_at is not null))
);

create table public.salary_adjustments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  period_id uuid not null references public.salary_periods(id) on delete cascade,
  adjustment_type text not null check (
    adjustment_type in ('allowance', 'bonus', 'deduction', 'manual_adjustment', 'overtime_approval')
  ),
  amount numeric(14,2) not null default 0,
  overtime_hours numeric(8,2),
  description text not null check (length(trim(description)) between 1 and 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (adjustment_type in ('allowance', 'bonus', 'deduction') and amount >= 0 and overtime_hours is null)
    or (adjustment_type = 'manual_adjustment' and overtime_hours is null)
    or (adjustment_type = 'overtime_approval' and amount = 0
      and overtime_hours is not null and overtime_hours > 0)
  )
);

create index salary_periods_owner_start_idx on public.salary_periods (owner_id, start_date desc);
create index salary_adjustments_period_idx on public.salary_adjustments (period_id, created_at);

alter table public.salary_settings enable row level security;
alter table public.salary_periods enable row level security;
alter table public.salary_adjustments enable row level security;

revoke all on public.salary_settings, public.salary_periods, public.salary_adjustments
  from anon, authenticated;
grant select, insert, update on public.salary_settings to authenticated;
grant select on public.salary_periods to authenticated;
grant select, insert, update, delete on public.salary_adjustments to authenticated;

create policy salary_settings_select_own on public.salary_settings
  for select to authenticated using (owner_id = (select auth.uid()));
create policy salary_settings_insert_own on public.salary_settings
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy salary_settings_update_own on public.salary_settings
  for update to authenticated using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy salary_periods_select_own on public.salary_periods
  for select to authenticated using (owner_id = (select auth.uid()));

create policy salary_adjustments_select_own on public.salary_adjustments
  for select to authenticated using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.salary_periods p
      where p.id = period_id and p.owner_id = (select auth.uid())
    )
  );
create policy salary_adjustments_insert_draft on public.salary_adjustments
  for insert to authenticated with check (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.salary_periods p
      where p.id = period_id and p.owner_id = (select auth.uid()) and p.status = 'draft'
    )
  );
create policy salary_adjustments_update_draft on public.salary_adjustments
  for update to authenticated
  using (owner_id = (select auth.uid()) and exists (
    select 1 from public.salary_periods p
    where p.id = period_id and p.owner_id = (select auth.uid()) and p.status = 'draft'
  ))
  with check (owner_id = (select auth.uid()) and exists (
    select 1 from public.salary_periods p
    where p.id = period_id and p.owner_id = (select auth.uid()) and p.status = 'draft'
  ));
create policy salary_adjustments_delete_draft on public.salary_adjustments
  for delete to authenticated using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.salary_periods p
      where p.id = period_id and p.owner_id = (select auth.uid()) and p.status = 'draft'
    )
  );

create function public.recalculate_salary_period(p_period_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period public.salary_periods%rowtype;
  v_settings public.salary_settings%rowtype;
  v_present integer;
  v_absent integer;
  v_late integer;
  v_leave integer;
  v_payable numeric(8,2);
  v_monthly_paid_days numeric(8,2);
  v_regular_minutes integer;
  v_overtime_minutes integer;
  v_late_minutes integer;
  v_hourly_paid_leave_hours numeric(8,2);
  v_approved_overtime numeric(8,2);
  v_allowances numeric(14,2);
  v_bonuses numeric(14,2);
  v_other_deductions numeric(14,2);
  v_manual_adjustments numeric(14,2);
  v_regular_earnings numeric(14,2);
  v_overtime_earnings numeric(14,2);
  v_absence_deduction numeric(14,2);
  v_late_deduction numeric(14,2);
  v_gross numeric(14,2);
  v_deductions numeric(14,2);
  v_net numeric(14,2);
  v_daily_rate numeric(30,10);
  v_hourly_rate numeric(30,10);
  v_attendance jsonb;
  v_adjustments jsonb;
  v_warnings jsonb := '[]'::jsonb;
begin
  select * into v_period from public.salary_periods where id = p_period_id for update;
  if not found or v_period.status <> 'draft' then
    return;
  end if;

  select * into v_settings from public.salary_settings where owner_id = v_period.owner_id;
  if not found then
    raise exception 'Salary settings are required' using errcode = '22023';
  end if;
  select
    count(*) filter (where a.status = 'present')::integer,
    count(*) filter (where a.status = 'absent')::integer,
    count(*) filter (where a.status = 'late')::integer,
    count(*) filter (where a.status = 'leave')::integer,
    coalesce(sum(case
      when a.status not in ('present', 'late') then 0
      when v_settings.standard_hours_per_day is null then a.worked_minutes
      else least(a.worked_minutes, floor(v_settings.standard_hours_per_day * 60)::integer)
    end), 0)::integer,
    coalesce(sum(case
      when a.status not in ('present', 'late') or v_settings.standard_hours_per_day is null then 0
      else greatest(a.worked_minutes - floor(v_settings.standard_hours_per_day * 60)::integer, 0)
    end), 0)::integer,
    coalesce(sum(case
      when a.status = 'late' and a.time_in is not null and v_settings.expected_start_time is not null
      then greatest(floor(extract(epoch from (
        a.time_in - ((a.work_date + v_settings.expected_start_time) at time zone 'Asia/Manila')
      )) / 60)::integer, 0)
      else 0
    end), 0)::integer
  into v_present, v_absent, v_late, v_leave, v_regular_minutes, v_overtime_minutes, v_late_minutes
  from public.attendance_records a
  where a.owner_id = v_period.owner_id
    and a.work_date between v_period.start_date and v_period.end_date;

  select
    coalesce(sum(amount) filter (where adjustment_type = 'allowance'), 0),
    coalesce(sum(amount) filter (where adjustment_type = 'bonus'), 0),
    coalesce(sum(amount) filter (where adjustment_type = 'deduction'), 0),
    coalesce(sum(overtime_hours) filter (where adjustment_type = 'overtime_approval'), 0),
    coalesce(sum(amount) filter (where adjustment_type = 'manual_adjustment'), 0)
  into v_allowances, v_bonuses, v_other_deductions, v_approved_overtime, v_manual_adjustments
  from public.salary_adjustments
  where period_id = v_period.id and owner_id = v_period.owner_id;

  if v_approved_overtime > 0 and (
    v_settings.overtime_multiplier is null or v_settings.standard_hours_per_day is null
  ) then
    raise exception 'Configure standard hours and an overtime multiplier before approving overtime'
      using errcode = '22023';
  end if;
  if v_approved_overtime > v_overtime_minutes::numeric / 60 then
    raise exception 'Approved overtime exceeds attendance overtime for this cutoff'
      using errcode = '22023';
  end if;

  v_payable := v_present + v_late
    + case when v_settings.paid_leave_policy = 'paid' then v_leave else 0 end;
  v_monthly_paid_days := v_present + v_late + v_absent
    + case when v_settings.paid_leave_policy = 'paid' then v_leave else 0 end;
  v_hourly_paid_leave_hours := case
    when v_settings.salary_type = 'hourly' and v_settings.paid_leave_policy = 'paid'
      then v_leave * coalesce(v_settings.standard_hours_per_day, 0)
    else 0 end;
  if v_settings.salary_type = 'hourly' and v_settings.paid_leave_policy = 'paid'
    and v_leave > 0 and v_settings.standard_hours_per_day is null then
    v_warnings := v_warnings || pg_catalog.jsonb_build_array(
      'Configure standard hours per day to calculate paid hourly leave.'
    );
  end if;
  if v_late > 0 and v_settings.late_deduction_per_minute > 0
    and v_settings.expected_start_time is null then
    v_warnings := v_warnings || pg_catalog.jsonb_build_array(
      'Configure expected start time to calculate late deductions.'
    );
  end if;

  if v_settings.salary_type = 'hourly' then
    v_regular_earnings := round(
      (v_regular_minutes::numeric / 60 + v_hourly_paid_leave_hours) * v_settings.base_rate, 2
    );
    v_hourly_rate := v_settings.base_rate;
    v_daily_rate := case when v_settings.standard_hours_per_day is null then 0
      else v_settings.base_rate * v_settings.standard_hours_per_day end;
  elsif v_settings.salary_type = 'daily' then
    v_regular_earnings := round(v_payable * v_settings.base_rate, 2);
    v_daily_rate := v_settings.base_rate;
    v_hourly_rate := case when v_settings.standard_hours_per_day is null then 0
      else v_settings.base_rate / v_settings.standard_hours_per_day end;
  else
    v_daily_rate := v_settings.base_rate / v_settings.monthly_workdays_per_month;
    v_regular_earnings := round(v_monthly_paid_days * v_daily_rate, 2);
    v_hourly_rate := case when v_settings.standard_hours_per_day is null then 0
      else v_daily_rate / v_settings.standard_hours_per_day end;
  end if;

  v_overtime_earnings := round(
    case when v_settings.overtime_multiplier is null then 0
      else v_approved_overtime * v_hourly_rate * v_settings.overtime_multiplier end, 2
  );
  v_absence_deduction := round(
    case when v_settings.salary_type = 'monthly' and v_settings.deduct_unpaid_absences
      then v_absent * v_daily_rate else 0 end, 2
  );
  v_late_deduction := round(v_late_minutes * v_settings.late_deduction_per_minute, 2);
  v_gross := round(
    v_regular_earnings + v_overtime_earnings + v_allowances + v_bonuses
      + greatest(v_manual_adjustments, 0), 2
  );
  v_deductions := round(
    v_absence_deduction + v_late_deduction + v_other_deductions
      + greatest(-v_manual_adjustments, 0), 2
  );
  v_net := round(v_gross - v_deductions, 2);

  select coalesce(jsonb_agg(jsonb_build_object(
    'work_date', a.work_date,
    'status', a.status,
    'time_in', a.time_in,
    'time_out', a.time_out,
    'worked_minutes', a.worked_minutes,
    'break_minutes', a.break_minutes
  ) order by a.work_date), '[]'::jsonb)
  into v_attendance
  from public.attendance_records a
  where a.owner_id = v_period.owner_id
    and a.work_date between v_period.start_date and v_period.end_date;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'adjustment_type', adjustment_type,
    'amount', amount,
    'overtime_hours', overtime_hours,
    'description', description
  ) order by created_at), '[]'::jsonb)
  into v_adjustments
  from public.salary_adjustments
  where period_id = v_period.id and owner_id = v_period.owner_id;

  update public.salary_periods set
    present_days = v_present,
    absent_days = v_absent,
    late_days = v_late,
    leave_days = v_leave,
    payable_days = v_payable,
    regular_hours = round(v_regular_minutes::numeric / 60, 2),
    approved_overtime_hours = v_approved_overtime,
    regular_earnings = v_regular_earnings,
    overtime_earnings = v_overtime_earnings,
    allowances = v_allowances,
    bonuses = v_bonuses,
    manual_additions = greatest(v_manual_adjustments, 0),
    deductions = v_deductions,
    gross_pay = v_gross,
    net_pay = v_net,
    calculation_snapshot = jsonb_build_object(
      'rules', jsonb_build_object(
        'salary_type', v_settings.salary_type,
        'base_rate', v_settings.base_rate,
        'currency_code', v_settings.currency_code,
        'cutoff_frequency', v_settings.cutoff_frequency,
        'standard_hours_per_day', v_settings.standard_hours_per_day,
        'monthly_workdays_per_month', v_settings.monthly_workdays_per_month,
        'paid_leave_policy', v_settings.paid_leave_policy,
        'deduct_unpaid_absences', v_settings.deduct_unpaid_absences,
        'expected_start_time', v_settings.expected_start_time,
        'late_deduction_per_minute', v_settings.late_deduction_per_minute,
        'overtime_multiplier', v_settings.overtime_multiplier
      ),
      'late_minutes', v_late_minutes,
      'paid_leave_hours', v_hourly_paid_leave_hours,
      'warnings', v_warnings,
      'eligible_overtime_hours', round(v_overtime_minutes::numeric / 60, 2),
      'absence_deduction', v_absence_deduction,
      'late_deduction', v_late_deduction,
      'other_deductions', v_other_deductions,
      'attendance', v_attendance,
      'adjustments', v_adjustments
    ),
    calculated_at = now(),
    updated_at = now()
  where id = v_period.id and status = 'draft';
end;
$$;

create function public.refresh_salary_period(p_start_date date, p_end_date date)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_period_id uuid;
begin
  if v_owner is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'A valid salary cutoff date range is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.salary_settings where owner_id = v_owner) then
    raise exception 'Save salary settings before calculating a cutoff' using errcode = '22023';
  end if;

  insert into public.salary_periods(owner_id, start_date, end_date)
  values (v_owner, p_start_date, p_end_date)
  on conflict (owner_id, start_date, end_date) do nothing;
  select id into v_period_id from public.salary_periods
  where owner_id = v_owner and start_date = p_start_date and end_date = p_end_date;
  perform public.recalculate_salary_period(v_period_id);
  return v_period_id;
end;
$$;

create function public.finalize_salary_period(p_period_id uuid, p_lock boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_period public.salary_periods%rowtype;
  v_warnings jsonb;
begin
  if v_owner is null then
    raise exception 'Login required' using errcode = '42501';
  end if;
  select * into v_period from public.salary_periods
  where id = p_period_id and owner_id = v_owner for update;
  if not found then
    raise exception 'Salary cutoff not found or access denied' using errcode = '42501';
  end if;
  if p_lock then
    if v_period.status <> 'finalized' then
      raise exception 'Finalize the cutoff before locking it' using errcode = '22023';
    end if;
    update public.salary_periods set status = 'locked', locked_at = now(), updated_at = now()
      where id = v_period.id;
  else
    if v_period.status <> 'draft' then
      raise exception 'Only an estimate can be finalized' using errcode = '22023';
    end if;
    perform public.recalculate_salary_period(v_period.id);
    select calculation_snapshot->'warnings' into v_warnings
      from public.salary_periods where id = v_period.id;
    if pg_catalog.jsonb_array_length(coalesce(v_warnings, '[]'::jsonb)) > 0 then
      raise exception 'Resolve calculation warnings before finalizing this cutoff'
        using errcode = '22023';
    end if;
    update public.salary_periods set status = 'finalized', is_estimate = false,
      finalized_at = now(), updated_at = now()
      where id = v_period.id;
  end if;
  return v_period.id;
end;
$$;

create function public.refresh_salary_period_after_source_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_date date;
  v_period record;
begin
  if tg_table_name = 'attendance_records' then
    if tg_op <> 'INSERT' then
      v_owner := old.owner_id;
      v_date := old.work_date;
      for v_period in select id from public.salary_periods
        where owner_id = v_owner and status = 'draft' and v_date between start_date and end_date
      loop
        perform public.recalculate_salary_period(v_period.id);
      end loop;
    end if;
    if tg_op <> 'DELETE' then
      v_owner := new.owner_id;
      v_date := new.work_date;
      for v_period in select id from public.salary_periods
        where owner_id = v_owner and status = 'draft' and v_date between start_date and end_date
      loop
        perform public.recalculate_salary_period(v_period.id);
      end loop;
    end if;
  elsif tg_table_name = 'salary_adjustments' then
    if tg_op <> 'INSERT' then
      perform public.recalculate_salary_period(old.period_id);
    end if;
    if tg_op <> 'DELETE' then
      perform public.recalculate_salary_period(new.period_id);
    end if;
  elsif tg_table_name = 'salary_settings' then
    for v_period in select id from public.salary_periods
      where owner_id = coalesce(new.owner_id, old.owner_id) and status = 'draft'
    loop
      perform public.recalculate_salary_period(v_period.id);
    end loop;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger salary_settings_refresh_drafts
  after update on public.salary_settings
  for each row execute function public.refresh_salary_period_after_source_change();
create trigger salary_adjustments_refresh_period
  after insert or update or delete on public.salary_adjustments
  for each row execute function public.refresh_salary_period_after_source_change();
create trigger attendance_records_refresh_salary
  after insert or update or delete on public.attendance_records
  for each row execute function public.refresh_salary_period_after_source_change();

create function public.set_salary_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create function public.protect_salary_period_configuration()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (new.cutoff_frequency is distinct from old.cutoff_frequency
      or new.cutoff_anchor is distinct from old.cutoff_anchor
      or new.currency_code is distinct from old.currency_code)
    and exists (select 1 from public.salary_periods where owner_id = old.owner_id) then
    raise exception 'Currency and cutoff settings cannot change after a salary cutoff is created'
      using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger salary_settings_protect_period_configuration
  before update on public.salary_settings
  for each row execute function public.protect_salary_period_configuration();
create trigger salary_settings_set_updated_at
  before update on public.salary_settings
  for each row execute function public.set_salary_updated_at();

revoke all on function public.recalculate_salary_period(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.refresh_salary_period(date, date)
  from public, anon, authenticated, service_role;
revoke all on function public.finalize_salary_period(uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.refresh_salary_period_after_source_change()
  from public, anon, authenticated, service_role;
revoke all on function public.set_salary_updated_at()
  from public, anon, authenticated, service_role;
revoke all on function public.protect_salary_period_configuration()
  from public, anon, authenticated, service_role;
grant execute on function public.refresh_salary_period(date, date) to authenticated;
grant execute on function public.finalize_salary_period(uuid, boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attendance_records'
    ) then
    execute 'alter publication supabase_realtime add table public.attendance_records';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
