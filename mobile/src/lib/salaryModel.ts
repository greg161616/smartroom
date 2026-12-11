export type CutoffFrequency = 'weekly' | 'biweekly' | 'semi_monthly' | 'monthly';
export type SalaryType = 'hourly' | 'daily' | 'monthly';

export type AttendanceSnapshot = {
  work_date: string;
  status: string;
  time_in: string | null;
  time_out: string | null;
  worked_minutes: number;
  break_minutes: number;
};

export type AdjustmentSnapshot = {
  id?: string;
  adjustment_type: string;
  amount: number | string;
  overtime_hours: number | string | null;
  description: string;
};

export type SalarySnapshot = {
  attendance?: AttendanceSnapshot[];
  adjustments?: AdjustmentSnapshot[];
  rules?: {currency_code?: string; cutoff_frequency?: CutoffFrequency};
  warnings?: string[];
  late_minutes?: number;
  eligible_overtime_hours?: number | string;
  absence_deduction?: number | string;
  late_deduction?: number | string;
  other_deductions?: number | string;
};

export type SalaryPeriod = {
  id: string;
  owner_id: string;
  start_date: string;
  end_date: string;
  status: 'draft' | 'finalized' | 'locked';
  is_estimate: boolean;
  present_days: number;
  absent_days: number;
  late_days: number;
  leave_days: number;
  payable_days: number | string;
  regular_hours: number | string;
  approved_overtime_hours: number | string;
  regular_earnings: number | string;
  overtime_earnings: number | string;
  allowances: number | string;
  bonuses: number | string;
  manual_additions: number | string;
  deductions: number | string;
  gross_pay: number | string;
  net_pay: number | string;
  calculation_snapshot: SalarySnapshot;
  calculated_at: string | null;
  finalized_at: string | null;
  locked_at: string | null;
};

function addDays(date: string, amount: number) {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + amount));
  return `${result.getUTCFullYear()}-${String(result.getUTCMonth() + 1).padStart(2, '0')}-${String(result.getUTCDate()).padStart(2, '0')}`;
}

function daysBetween(first: string, second: string) {
  const [firstYear, firstMonth, firstDay] = first.split('-').map(Number);
  const [secondYear, secondMonth, secondDay] = second.split('-').map(Number);
  return Math.round((
    Date.UTC(secondYear, secondMonth - 1, secondDay) - Date.UTC(firstYear, firstMonth - 1, firstDay)
  ) / 86400000);
}

export function cutoffForDate(frequency: CutoffFrequency, date: string, anchor?: string | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Enter a valid cutoff date.');
  const [year, month, day] = date.split('-').map(Number);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (parsedDate.toISOString().slice(0, 10) !== date) throw new Error('Enter a valid cutoff date.');
  if (frequency === 'weekly') {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const start = addDays(date, -((weekday + 6) % 7));
    return {start_date: start, end_date: addDays(start, 6)};
  }
  if (frequency === 'biweekly') {
    if (!anchor || !/^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
      throw new Error('Set an anchor date for biweekly cutoffs.');
    }
    const [anchorYear, anchorMonth, anchorDay] = anchor.split('-').map(Number);
    if (new Date(Date.UTC(anchorYear, anchorMonth - 1, anchorDay)).toISOString().slice(0, 10) !== anchor) {
      throw new Error('Set a valid biweekly anchor date.');
    }
    const cycle = Math.floor(daysBetween(anchor, date) / 14);
    const start = addDays(anchor, cycle * 14);
    return {start_date: start, end_date: addDays(start, 13)};
  }
  if (frequency === 'semi_monthly') {
    const yearMonth = date.slice(0, 7);
    if (Number(date.slice(8, 10)) <= 15) {
      return {start_date: `${yearMonth}-01`, end_date: `${yearMonth}-15`};
    }
    const nextMonth = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 1));
    const end = addDays(
      `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}-01`,
      -1,
    );
    return {start_date: `${yearMonth}-16`, end_date: end};
  }
  const first = `${date.slice(0, 7)}-01`;
  const nextMonth = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 1));
  const end = addDays(
    `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}-01`,
    -1,
  );
  return {start_date: first, end_date: end};
}

export function amount(value: number | string | null | undefined) {
  const result = Number(value ?? 0);
  return Number.isFinite(result) ? result : 0;
}

export function money(value: number | string, currency = 'PHP') {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount(value));
}

export function isCurrencyCodeValid(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) return false;
  try {
    new Intl.NumberFormat(undefined, {style: 'currency', currency}).format(0);
    return true;
  } catch {
    return false;
  }
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? '' : String(value);
  const safeText = typeof value === 'string' && /^[=+\-@]/.test(text.trimStart()) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

export function salaryPeriodCsv(period: SalaryPeriod) {
  const rows: unknown[][] = [
    ['Salary cutoff summary'],
    ['Start date', period.start_date],
    ['End date', period.end_date],
    ['Status', period.status],
    ['Estimated', period.is_estimate ? 'Yes' : 'No'],
    ['Present days', period.present_days],
    ['Absent days', period.absent_days],
    ['Late days', period.late_days],
    ['Leave days', period.leave_days],
    ['Payable days', period.payable_days],
    ['Regular hours', period.regular_hours],
    ['Approved overtime hours', period.approved_overtime_hours],
    ['Regular earnings', period.regular_earnings],
    ['Overtime earnings', period.overtime_earnings],
    ['Allowances', period.allowances],
    ['Bonuses', period.bonuses],
    ['Manual additions', period.manual_additions],
    ['Deductions', period.deductions],
    ['Gross pay', period.gross_pay],
    ['Net pay', period.net_pay],
    [],
    ['Attendance detail'],
    ['Date', 'Status', 'Time in', 'Time out', 'Worked minutes', 'Break minutes'],
  ];
  for (const attendance of period.calculation_snapshot?.attendance ?? []) {
    rows.push([
      attendance.work_date,
      attendance.status,
      attendance.time_in ?? '',
      attendance.time_out ?? '',
      attendance.worked_minutes,
      attendance.break_minutes,
    ]);
  }
  rows.push([], ['Adjustment detail'], ['Type', 'Amount', 'Approved overtime hours', 'Description']);
  for (const adjustment of period.calculation_snapshot?.adjustments ?? []) {
    rows.push([
      adjustment.adjustment_type,
      adjustment.amount,
      adjustment.overtime_hours ?? '',
      adjustment.description,
    ]);
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}

export function earningsByMonth(periods: SalaryPeriod[]) {
  const totals = new Map<string, number>();
  for (const period of periods) {
    const month = period.end_date.slice(0, 7);
    totals.set(month, (totals.get(month) ?? 0) + amount(period.net_pay));
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([month, total]) => ({month, total: Math.round(total * 100) / 100}));
}

export function earningsByYear(periods: SalaryPeriod[]) {
  const totals = new Map<string, number>();
  for (const period of periods) {
    const year = period.end_date.slice(0, 4);
    totals.set(year, (totals.get(year) ?? 0) + amount(period.net_pay));
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([year, total]) => ({year, total: Math.round(total * 100) / 100}));
}
