const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../mobile/node_modules/typescript');

const source = fs.readFileSync(path.join(__dirname, '../mobile/src/lib/salaryModel.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  fileName: 'salaryModel.ts',
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
});
const context = {exports: {}};
vm.runInNewContext(compiled.outputText, context, {filename: 'salaryModel.ts'});
const salary = context.exports;

assert.deepEqual({...salary.cutoffForDate('weekly', '2026-03-08')}, {
  start_date: '2026-03-02',
  end_date: '2026-03-08',
});
assert.deepEqual({...salary.cutoffForDate('biweekly', '2026-03-20', '2026-03-02')}, {
  start_date: '2026-03-16',
  end_date: '2026-03-29',
});
assert.deepEqual({...salary.cutoffForDate('biweekly', '2026-02-25', '2026-03-02')}, {
  start_date: '2026-02-16',
  end_date: '2026-03-01',
});
assert.deepEqual({...salary.cutoffForDate('semi_monthly', '2024-02-28')}, {
  start_date: '2024-02-16',
  end_date: '2024-02-29',
});
assert.deepEqual({...salary.cutoffForDate('monthly', '2026-02-03')}, {
  start_date: '2026-02-01',
  end_date: '2026-02-28',
});
assert.throws(() => salary.cutoffForDate('monthly', '2026-02-30'), /valid cutoff date/);
assert.throws(() => salary.cutoffForDate('biweekly', '2026-03-20'), /anchor date/);

const period = {
  id: 'period-1',
  owner_id: 'user-1',
  start_date: '2026-03-02',
  end_date: '2026-03-08',
  status: 'draft',
  is_estimate: true,
  present_days: 4,
  absent_days: 1,
  late_days: 1,
  leave_days: 1,
  payable_days: '5',
  regular_hours: '36',
  approved_overtime_hours: '2',
  regular_earnings: '500.00',
  overtime_earnings: '50.00',
  allowances: '25.00',
  bonuses: '0',
  manual_additions: '0',
  deductions: '10.00',
  gross_pay: '575.00',
  net_pay: '565.00',
  calculation_snapshot: {
    rules: {currency_code: 'PHP', cutoff_frequency: 'weekly'},
    attendance: [{
      work_date: '2026-03-03',
      status: 'present',
      time_in: '2026-03-03T01:00:00Z',
      time_out: '2026-03-03T10:00:00Z',
      worked_minutes: 480,
      break_minutes: 60,
    }],
    adjustments: [{
      id: 'adjustment-1',
      adjustment_type: 'allowance',
      amount: '25.00',
      overtime_hours: null,
      description: '=unsafe spreadsheet formula',
    }],
  },
};

assert.match(salary.salaryPeriodCsv(period), /'=\s*unsafe spreadsheet formula|"'=unsafe spreadsheet formula"/);
assert.match(salary.salaryPeriodCsv(period), /Attendance detail/);
assert.deepEqual(JSON.parse(JSON.stringify(salary.earningsByMonth([period]))), [{month: '2026-03', total: 565}]);
assert.deepEqual(JSON.parse(JSON.stringify(salary.earningsByYear([period]))), [{year: '2026', total: 565}]);
assert.deepEqual(JSON.parse(JSON.stringify(salary.earningsByMonth([{
  ...period,
  start_date: '2025-12-29',
  end_date: '2026-01-11',
  net_pay: '100.00',
}]))), [{month: '2026-01', total: 100}]);
assert.deepEqual(JSON.parse(JSON.stringify(salary.earningsByYear([{
  ...period,
  start_date: '2025-12-29',
  end_date: '2026-01-11',
  net_pay: '100.00',
}]))), [{year: '2026', total: 100}]);
assert.equal(salary.money('123.45', 'PHP').includes('123.45'), true);
assert.equal(salary.isCurrencyCodeValid('PHP'), true);
assert.equal(salary.isCurrencyCodeValid('US'), false);

const migration = fs.readFileSync(path.join(__dirname, '../supabase/015.sql'), 'utf8');
for (const table of ['salary_settings', 'salary_periods', 'salary_adjustments']) {
  assert.match(migration, new RegExp(`create table public\\.${table}`));
  assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
}
assert.match(migration, /numeric\(/i);
assert.match(migration, /unique \(owner_id, start_date, end_date\)/);
assert.match(migration, /public\.attendance_records/);
assert.match(migration, /public\.refresh_salary_period/);
assert.match(migration, /public\.finalize_salary_period/);
assert.match(migration, /status = 'draft'/);
assert.match(migration, /eligible_overtime_hours/);
assert.match(migration, /Resolve calculation warnings before finalizing/);
assert.match(migration, /Currency and cutoff settings cannot change after a salary cutoff is created/);
assert.doesNotMatch(migration, /withholding_tax|statutory_rate|sss_rate|philhealth_rate/i);
const attendanceSalaryMigration = fs.readFileSync(path.join(__dirname, '../supabase/041.sql'), 'utf8');
assert.match(attendanceSalaryMigration, /new\.deduct_unpaid_absences := new\.salary_type = 'monthly'/);
assert.match(attendanceSalaryMigration, /set deduct_unpaid_absences = salary_type = 'monthly'/);

const salaryPage = fs.readFileSync(path.join(__dirname, '../mobile/src/app/(tabs)/salary.tsx'), 'utf8');
const salaryUi = salaryPage.slice(salaryPage.indexOf('const pageContent'));
const pinInput = fs.readFileSync(path.join(__dirname, '../mobile/src/components/PinInput.tsx'), 'utf8');
assert.match(pinInput, /Array\.from\(\{length: PIN_LENGTH\}/);
assert.match(pinInput, /accessibilityLabel=\{`\$\{label\}, digit \$\{index \+ 1\} of \$\{PIN_LENGTH\}`\}/);
assert.match(pinInput, /keyboardType="number-pad"/);
assert.match(salaryPage, /<PinInput/);
assert.match(salaryPage, /salary_pin_status/);
assert.match(salaryPage, /verify_salary_pin/);
assert.match(salaryPage, /set_salary_pin/);
assert.match(salaryPage, /mode: 'salary-pin'/);
assert.match(salaryPage, /['"]\*{8}['"]/);
assert.match(salaryPage, /if \(!hasUnlockedSalary\) \{\s*setLoading\(false\);\s*return;/);
assert.match(salaryUi, /accessibilityLabel=\{amountsVisible \? 'Hide salary amounts' : 'Show salary amounts'\}/);
assert.doesNotMatch(salaryUi, /\bmoney\(/);
assert.match(salaryUi, /amountsVisible \? Math\.max\(4, item\.total \/ chartMax \* 100\) : 4/);
const recoveryPage = fs.readFileSync(path.join(__dirname, '../mobile/src/app/reset-password.tsx'), 'utf8');
assert.match(recoveryPage, /pinResetMode = params\.mode === 'salary-pin'/);
assert.match(recoveryPage, /verifyOtp\(\{[\s\S]*type: 'recovery'/);
assert.match(recoveryPage, /reset_salary_pin/);

const salaryPinMigration = fs.readFileSync(path.join(__dirname, '../supabase/042.sql'), 'utf8');
for (const functionName of ['salary_pin_status', 'set_salary_pin', 'verify_salary_pin', 'reset_salary_pin']) {
  assert.match(salaryPinMigration, new RegExp(`function public\\.${functionName}\\(`));
}
assert.match(salaryPinMigration, /alter table public\.salary_pin_protections enable row level security/i);
assert.match(salaryPinMigration, /revoke all on public\.salary_pin_protections from public, anon, authenticated/i);
assert.match(salaryPinMigration, /extensions\.crypt\(p_pin, extensions\.gen_salt\('bf', 12\)\)/i);
assert.match(salaryPinMigration, /interval '10 minutes'/i);
assert.match(salaryPinMigration, /auth\.jwt\(\) ->> 'auth_time'/i);
assert.doesNotMatch(salaryPinMigration, /grant select on public\.salary_pin_protections/i);

console.log('Salary cutoff ranges, report exports, earnings summaries, and migration safeguards passed.');
