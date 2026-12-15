import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {Image as ExpoImage} from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import {SafeAreaView} from 'react-native-safe-area-context';
import {router, useFocusEffect} from 'expo-router';
import * as FileSystem from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import {PinInput} from '../../components/PinInput';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import {cardSurfaceStyle, contrastOn, useTheme, withAlpha} from '../../components/ui';
import {supabase} from '../../lib/supabase';
import {todayInManila} from '../../lib/calendarModel';
import {
  amount,
  cutoffForDate,
  earningsByMonth,
  earningsByYear,
  isCurrencyCodeValid,
  money,
  salaryPeriodCsv,
  type CutoffFrequency,
  type SalaryPeriod,
  type SalaryType,
} from '../../lib/salaryModel';

type LeavePolicy = 'paid' | 'unpaid';
type AdjustmentType = 'allowance' | 'bonus' | 'deduction' | 'manual_adjustment' | 'overtime_approval';
type SalarySettings = {
  owner_id: string;
  salary_type: SalaryType;
  base_rate: number | string;
  cutoff_frequency: CutoffFrequency;
  cutoff_anchor: string | null;
  currency_code: string;
  standard_hours_per_day: number | string | null;
  monthly_workdays_per_month: number | string | null;
  paid_leave_policy: LeavePolicy;
  deduct_unpaid_absences: boolean;
  expected_start_time: string | null;
  late_deduction_per_minute: number | string;
  overtime_multiplier: number | string | null;
};
type SettingsDraft = {
  salaryType: SalaryType;
  baseRate: string;
  cutoffFrequency: CutoffFrequency;
  cutoffAnchor: string;
  currencyCode: string;
  standardHours: string;
  monthlyWorkdays: string;
  paidLeavePolicy: LeavePolicy | '';
  expectedStartTime: string;
  lateDeduction: string;
  overtimeMultiplier: string;
};
type AdjustmentDraft = {type: AdjustmentType; amount: string; overtimeHours: string; description: string};
type ClosedDeal = {
  id: string;
  owner_id: string;
  client_name: string;
  deal_amount: number | string;
  commission_rate: number | string;
  commission_amount: number | string;
  proof_path: string;
  closed_at: string;
};

const COMMISSION_RATE = 0.2;

function nextPayrollDate(today: string) {
  const [y, m, d] = today.split('-').map(Number);
  if (d <= 5) return `${y}-${String(m).padStart(2, '0')}-05`;
  if (d <= 20) return `${y}-${String(m).padStart(2, '0')}-20`;
  const next = new Date(Date.UTC(y, m, 5));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-05`;
}

const emptySettings: SettingsDraft = {
  salaryType: 'daily',
  baseRate: '500',
  cutoffFrequency: 'semi_monthly',
  cutoffAnchor: '',
  currencyCode: 'PHP',
  standardHours: '8',
  monthlyWorkdays: '',
  paidLeavePolicy: '',
  expectedStartTime: '09:00',
  lateDeduction: '0',
  overtimeMultiplier: '',
};
const emptyAdjustment: AdjustmentDraft = {
  type: 'allowance',
  amount: '',
  overtimeHours: '',
  description: '',
};
const frequencies: {id: CutoffFrequency; label: string}[] = [
  {id: 'weekly', label: 'Weekly'},
  {id: 'biweekly', label: 'Biweekly'},
  {id: 'semi_monthly', label: 'Semi-monthly'},
  {id: 'monthly', label: 'Monthly'},
];
const adjustmentOptions: {id: AdjustmentType; label: string}[] = [
  {id: 'allowance', label: 'Allowance'},
  {id: 'bonus', label: 'Bonus'},
  {id: 'deduction', label: 'Deduction'},
  {id: 'manual_adjustment', label: 'Manual adjustment'},
  {id: 'overtime_approval', label: 'Approve overtime'},
];

function settingsDraft(settings: SalarySettings): SettingsDraft {
  return {
    salaryType: settings.salary_type,
    baseRate: String(settings.base_rate),
    cutoffFrequency: settings.cutoff_frequency,
    cutoffAnchor: settings.cutoff_anchor ?? '',
    currencyCode: settings.currency_code,
    standardHours: settings.standard_hours_per_day === null ? '' : String(settings.standard_hours_per_day),
    monthlyWorkdays: settings.monthly_workdays_per_month === null ? '' : String(settings.monthly_workdays_per_month),
    paidLeavePolicy: settings.paid_leave_policy,
    expectedStartTime: settings.expected_start_time?.slice(0, 5) ?? '',
    lateDeduction: String(settings.late_deduction_per_minute),
    overtimeMultiplier: settings.overtime_multiplier === null ? '' : String(settings.overtime_multiplier),
  };
}

function dateLabel(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function dateRangeLabel(period: SalaryPeriod) {
  return `${dateLabel(period.start_date)} – ${dateLabel(period.end_date)}`;
}

function htmlEscape(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

function reportHtml(period: SalaryPeriod, currency: string) {
  const snapshot = period.calculation_snapshot;
  const rows = [
    ['Present', period.present_days],
    ['Absent', period.absent_days],
    ['Late', period.late_days],
    ['Leave', period.leave_days],
    ['Payable days', period.payable_days],
    ['Regular hours', period.regular_hours],
    ['Approved overtime hours', period.approved_overtime_hours],
    ['Regular earnings', money(period.regular_earnings, currency)],
    ['Overtime earnings', money(period.overtime_earnings, currency)],
    ['Allowances', money(period.allowances, currency)],
    ['Bonuses', money(period.bonuses, currency)],
    ['Gross pay', money(period.gross_pay, currency)],
    ['Deductions', money(period.deductions, currency)],
    [`Late deduction (${snapshot?.late_minutes ?? 0} min)`, money(snapshot?.late_deduction ?? 0, currency)],
    ['Unpaid absence deduction', money(snapshot?.absence_deduction ?? 0, currency)],
    ['Other deductions', money(snapshot?.other_deductions ?? 0, currency)],
    ['Net pay', money(period.net_pay, currency)],
  ];
  const attendance = snapshot?.attendance ?? [];
  const adjustments = snapshot?.adjustments ?? [];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font:14px Arial,sans-serif;color:#18121f;margin:32px}h1{color:#7e22ce;margin-bottom:4px}
    .sub{color:#666;margin-bottom:20px}.tag{color:#7e22ce;font-weight:bold}
    table{width:100%;border-collapse:collapse;margin:16px 0 24px}
    th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd}
    th{background:#f3e8ff;color:#4c1d95}
    .totals{max-width:520px}.money{font-variant-numeric:tabular-nums}
    @media print{body{margin:12mm}}
  </style></head><body>
    <h1>Salary report</h1>
    <div class="sub">${htmlEscape(dateRangeLabel(period))} · ${htmlEscape(period.status)}
      ${period.is_estimate ? ' · <span class="tag">ESTIMATE</span>' : ''}</div>
    <h2>Cutoff summary</h2><table class="totals"><tbody>${rows.map(([label, value]) =>
      `<tr><th>${htmlEscape(label)}</th><td>${htmlEscape(value)}</td></tr>`).join('')}</tbody></table>
    <h2>Attendance detail</h2><table><thead><tr><th>Date</th><th>Status</th><th>Time in</th>
      <th>Time out</th><th>Worked (min)</th><th>Break (min)</th></tr></thead><tbody>
      ${attendance.map(item => `<tr><td>${htmlEscape(item.work_date)}</td><td>${htmlEscape(item.status)}</td>
        <td>${htmlEscape(item.time_in ?? '')}</td><td>${htmlEscape(item.time_out ?? '')}</td>
        <td>${htmlEscape(item.worked_minutes)}</td><td>${htmlEscape(item.break_minutes)}</td></tr>`).join('')}
    </tbody></table><h2>Adjustments</h2><table><thead><tr><th>Type</th><th>Amount</th>
      <th>Approved overtime (hours)</th><th>Description</th></tr></thead><tbody>
      ${adjustments.map(item => `<tr><td>${htmlEscape(item.adjustment_type)}</td><td>${htmlEscape(item.amount)}</td>
        <td>${htmlEscape(item.overtime_hours ?? '')}</td><td>${htmlEscape(item.description)}</td></tr>`).join('')}
    </tbody></table></body></html>`;
}

function Metric({label, value, color}: {label: string; value: string; color?: string}) {
  const t = useTheme();
  return (
    <View style={[styles.metric, {backgroundColor: t.soft, borderColor: t.line}]}>
      <Text style={[styles.metricValue, {color: color ?? t.text}]}>{value}</Text>
      <Text style={[styles.muted, {color: t.muted}]}>{label}</Text>
    </View>
  );
}

function SectionTitle({title, detail}: {title: string; detail?: string}) {
  const t = useTheme();
  return <View style={styles.sectionTitle}>
    <Text style={[styles.heading, {color: t.text}]}>{title}</Text>
    {detail ? <Text style={[styles.muted, {color: t.muted}]}>{detail}</Text> : null}
  </View>;
}

function Chips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: {id: T; label: string}[];
  value: T | '';
  onChange: (value: T) => void;
}) {
  const t = useTheme();
  return (
    <View style={styles.chips}>
      {options.map(option => {
        const selected = value === option.id;
        return (
          <Pressable key={option.id} onPress={() => onChange(option.id)} accessibilityRole="button"
            accessibilityState={{selected}}
            style={[styles.chip, {backgroundColor: selected ? withAlpha(t.accent, 0.16) : t.soft, borderColor: selected ? t.accent : t.line}]}>
            <Text style={{color: selected ? t.accent : t.text, fontSize: 13, fontWeight: selected ? '700' : '500'}}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Input({
  label,
  value,
  onChange,
  placeholder,
  keyboardType = 'default',
  editable = true,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  keyboardType?: 'default' | 'numeric' | 'decimal-pad';
  editable?: boolean;
}) {
  const t = useTheme();
  return (
    <View style={styles.inputWrap}>
      <Text style={[styles.label, {color: t.muted}]}>{label}</Text>
      <TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={t.muted}
        editable={editable} keyboardType={keyboardType} autoCapitalize="none"
        style={[styles.input, {color: t.text, backgroundColor: t.soft, borderColor: t.line, opacity: editable ? 1 : 0.6}]} />
    </View>
  );
}

function ActionButton({
  label,
  onPress,
  disabled = false,
  secondary = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  const t = useTheme();
  const fg = secondary ? t.text : contrastOn(t.accent);
  return (
    <Pressable onPress={onPress} disabled={disabled}
      style={[styles.action, {backgroundColor: secondary ? t.soft : t.accent, borderColor: secondary ? t.line : t.accent, opacity: disabled ? 0.5 : 1}]}>
      <Text style={{color: fg, fontWeight: '700', textAlign: 'center'}}>{label}</Text>
    </Pressable>
  );
}

export default function SalaryPage({embedded = false}: {embedded?: boolean} = {}) {
  const t = useTheme();
  const {background, session} = useAuth();
  const {workspaceOwnerId, canAccess} = useWorkspace();
  const screenBg = background?.kind === 'image' ? 'transparent' : t.bg;
  const ownerId = workspaceOwnerId;
  const salaryAllowed = canAccess('salary');
  const authUserId = session?.user.id ?? '';
  const [settings, setSettings] = useState<SalarySettings | null>(null);
  const [draft, setDraft] = useState<SettingsDraft>(emptySettings);
  const [periods, setPeriods] = useState<SalaryPeriod[]>([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState('');
  const [cutoffDate, setCutoffDate] = useState(todayInManila());
  const [filterStart, setFilterStart] = useState('');
  const [filterEnd, setFilterEnd] = useState('');
  const [cutoffFilter, setCutoffFilter] = useState<'all' | CutoffFrequency>('all');
  const [adjustment, setAdjustment] = useState<AdjustmentDraft>(emptyAdjustment);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [deals, setDeals] = useState<ClosedDeal[]>([]);
  const [dealProofUrls, setDealProofUrls] = useState<Record<string, string>>({});
  const [dealClient, setDealClient] = useState('');
  const [dealAmount, setDealAmount] = useState('');
  const [dealProofUri, setDealProofUri] = useState('');
  const [dealSaving, setDealSaving] = useState(false);
  const [previewProofUrl, setPreviewProofUrl] = useState('');
  const [pinState, setPinState] = useState<'checking' | 'setup' | 'locked' | 'unlocked' | 'error'>('checking');
  const [pinUnlockedFor, setPinUnlockedFor] = useState('');
  const [pinValue, setPinValue] = useState('');
  const [pinConfirmation, setPinConfirmation] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState('');
  const [amountsVisible, setAmountsVisible] = useState(false);

  const hasUnlockedSalary = pinState === 'unlocked' && pinUnlockedFor === authUserId;
  const checkSalaryPin = useCallback(async () => {
    setPinState('checking');
    setPinUnlockedFor('');
    setPinError('');
    setAmountsVisible(false);
    if (!salaryAllowed) return;
    if (!authUserId) {
      setPinState('error');
      setPinError('Sign in to access Salary.');
      return;
    }
    try {
      const {data, error} = await supabase.rpc('salary_pin_status');
      if (error) throw error;
      setPinState(data ? 'locked' : 'setup');
    } catch (error) {
      setPinState('error');
      setPinError(error instanceof Error ? error.message : String(error));
    }
  }, [authUserId, salaryAllowed]);

  useEffect(() => {
    void Promise.resolve().then(checkSalaryPin);
  }, [checkSalaryPin]);

  async function saveSalaryPin() {
    if (!/^\d{6}$/.test(pinValue)) {
      setPinError('Enter a six-digit PIN.');
      return;
    }
    if (pinValue !== pinConfirmation) {
      setPinError('The PINs do not match.');
      return;
    }
    setPinBusy(true);
    setPinError('');
    try {
      const {error} = await supabase.rpc('set_salary_pin', {p_pin: pinValue});
      if (error) throw error;
      setPinState('unlocked');
      setPinUnlockedFor(authUserId);
      setPinValue('');
      setPinConfirmation('');
    } catch (error) {
      setPinError(error instanceof Error ? error.message : String(error));
    } finally {
      setPinBusy(false);
    }
  }

  async function unlockSalary() {
    if (!/^\d{6}$/.test(pinValue)) {
      setPinError('Enter your six-digit PIN.');
      return;
    }
    setPinBusy(true);
    setPinError('');
    try {
      const {data, error} = await supabase.rpc('verify_salary_pin', {p_pin: pinValue});
      if (error) throw error;
      if (!data) {
        setPinValue('');
        setPinError('Incorrect PIN, or too many attempts. Try again shortly.');
        return;
      }
      setPinState('unlocked');
      setPinUnlockedFor(authUserId);
      setPinValue('');
    } catch (error) {
      setPinError(error instanceof Error ? error.message : String(error));
    } finally {
      setPinBusy(false);
    }
  }

  async function startPinRecovery() {
    const email = session?.user.email;
    if (!email) {
      setPinError('Your account does not have an email address for PIN recovery.');
      return;
    }
    setPinBusy(true);
    setPinError('');
    try {
      const {error} = await supabase.auth.resetPasswordForEmail(email, {redirectTo: 'mobile://invite'});
      if (error) throw error;
      router.push({pathname: '/reset-password', params: {mode: 'salary-pin', email}});
    } catch (error) {
      setPinError(error instanceof Error ? error.message : String(error));
    } finally {
      setPinBusy(false);
    }
  }

  const loadData = useCallback(async (background = false) => {
    if (!ownerId || !salaryAllowed) {
      setSettings(null);
      setPeriods([]);
      setDeals([]);
      setLoading(false);
      return;
    }
    if (!hasUnlockedSalary) {
      setLoading(false);
      return;
    }
    if (!background) setLoading(true);
    setLoadError('');
    try {
      const settingsResult = await supabase.from('salary_settings').select('*')
        .eq('owner_id', ownerId).maybeSingle();
      if (settingsResult.error) throw settingsResult.error;
      const loadedSettings = settingsResult.data as SalarySettings | null;
      if (loadedSettings && !isCurrencyCodeValid(loadedSettings.currency_code)) {
        throw new Error('The saved currency code is invalid. Correct the salary setup before continuing.');
      }
      setSettings(loadedSettings);
      if (loadedSettings) {
        setDraft(settingsDraft(loadedSettings));
        const currentRange = cutoffForDate(
          loadedSettings.cutoff_frequency,
          todayInManila(),
          loadedSettings.cutoff_anchor,
        );
        const refreshed = await supabase.rpc('refresh_salary_period_for_workspace', {
          p_owner_id: ownerId,
          p_start_date: currentRange.start_date,
          p_end_date: currentRange.end_date,
        });
        if (refreshed.error) throw refreshed.error;
      }
      const periodResult = await supabase.from('salary_periods').select('*')
        .eq('owner_id', ownerId).order('start_date', {ascending: false}).limit(500);
      if (periodResult.error) throw periodResult.error;
      const loadedPeriods = (periodResult.data ?? []) as SalaryPeriod[];
      setPeriods(loadedPeriods);
      setSelectedPeriodId(current => {
        if (loadedPeriods.some(period => period.id === current)) return current;
        const currentDate = todayInManila();
        return loadedPeriods.find(period => period.start_date <= currentDate && period.end_date >= currentDate)?.id
          ?? loadedPeriods[0]?.id ?? '';
      });
      const dealsResult = await supabase.from('salary_closed_deals')
        .select('*')
        .eq('owner_id', ownerId)
        .order('closed_at', {ascending: false})
        .limit(100);
      if (!dealsResult.error) {
        const loadedDeals = (dealsResult.data ?? []) as ClosedDeal[];
        setDeals(loadedDeals);
        const paths = loadedDeals.map(item => item.proof_path).filter(Boolean);
        if (paths.length) {
          const signed: Record<string, string> = {};
          for (const path of paths) {
            if (path.startsWith('http') || path.startsWith('file:') || path.startsWith('content:')) {
              signed[path] = path;
            } else {
              const {data: urlData} = await supabase.storage.from('salary-proofs').createSignedUrl(path, 3600);
              if (urlData?.signedUrl) signed[path] = urlData.signedUrl;
            }
          }
          setDealProofUrls(signed);
        }
      }
      setActionError('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [hasUnlockedSalary, ownerId, salaryAllowed]);

  useFocusEffect(useCallback(() => {
    if (!hasUnlockedSalary) return undefined;
    void loadData();
    return undefined;
  }, [hasUnlockedSalary, loadData]));

  useEffect(() => {
    if (!ownerId || !hasUnlockedSalary) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase.channel(`salary-attendance-${ownerId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'attendance_records',
        filter: `owner_id=eq.${ownerId}`,
      }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void loadData(true), 350);
      })
      .subscribe(status => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setLoadError('Live attendance updates are unavailable. Pull down to refresh salary estimates.');
        }
      });
    return () => {
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [hasUnlockedSalary, loadData, ownerId]);

  const selectedPeriod = periods.find(period => period.id === selectedPeriodId) ?? null;
  const currentRange = useMemo(() => {
    if (!settings) return null;
    try {
      return cutoffForDate(settings.cutoff_frequency, cutoffDate, settings.cutoff_anchor);
    } catch {
      return null;
    }
  }, [cutoffDate, settings]);
  const visiblePeriods = useMemo(() => periods.filter(period => {
    if (filterStart && period.end_date < filterStart) return false;
    if (filterEnd && period.start_date > filterEnd) return false;
    if (cutoffFilter !== 'all'
      && period.calculation_snapshot?.rules?.cutoff_frequency !== cutoffFilter) return false;
    return true;
  }), [cutoffFilter, filterEnd, filterStart, periods]);
  const monthlyTotals = useMemo(() => earningsByMonth(visiblePeriods).slice(-6), [visiblePeriods]);
  const yearlyTotals = useMemo(() => earningsByYear(visiblePeriods), [visiblePeriods]);
  const estimatedTotal = periods.filter(period => period.is_estimate)
    .reduce((sum, period) => sum + amount(period.net_pay), 0);
  const chartMax = Math.max(1, ...monthlyTotals.map(item => item.total));
  const currency = settings?.currency_code ?? 'PHP';
  const displayMoney = (value: number | string | null | undefined) =>
    amountsVisible ? money(value ?? 0, currency) : '********';
  const reportableCurrent = selectedPeriod;
  const historyAdjustmentDetails = reportableCurrent?.calculation_snapshot?.adjustments ?? [];
  const canApproveOvertime = !!settings?.standard_hours_per_day && !!settings.overtime_multiplier;
  const deductionDetails = selectedPeriod?.calculation_snapshot;

  const updateDraft = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    setDraft(current => ({...current, [key]: value}));
  };

  async function pickDealProof() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Photo access needed', 'Allow photo access to attach proof of transaction.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 0.8,
        legacy: Platform.OS === 'android',
      });
      if (!result.canceled && result.assets[0]) {
        setDealProofUri(result.assets[0].uri);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveClosedDeal() {
    if (!ownerId) return;
    const client = dealClient.trim();
    const numericAmount = Number(dealAmount);
    if (!client) {
      setActionError('Enter the name of the client.');
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setActionError('Enter a valid closed deal amount.');
      return;
    }
    setDealSaving(true);
    setActionError('');
    try {
      let proofPath = '';
      if (dealProofUri) {
        const storagePath = `${ownerId}/${Date.now()}.jpg`;
        const fileRes = await fetch(dealProofUri);
        const blob = await fileRes.blob();
        const {error: uploadError} = await supabase.storage
          .from('salary-proofs')
          .upload(storagePath, blob, {contentType: 'image/jpeg', upsert: false});
        proofPath = uploadError ? dealProofUri : storagePath;
      }
      const {error: insertError} = await supabase.from('salary_closed_deals').insert({
        owner_id: ownerId,
        client_name: client,
        deal_amount: numericAmount,
        commission_rate: COMMISSION_RATE,
        proof_path: proofPath,
      });
      if (insertError) throw insertError;
      setDealClient('');
      setDealAmount('');
      setDealProofUri('');
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setDealSaving(false);
    }
  }

  async function removeClosedDeal(deal: ClosedDeal) {
    if (!ownerId) return;
    setDealSaving(true);
    try {
      if (deal.proof_path && !deal.proof_path.startsWith('file:') && !deal.proof_path.startsWith('http')) {
        await supabase.storage.from('salary-proofs').remove([deal.proof_path]);
      }
      const {error} = await supabase.from('salary_closed_deals')
        .delete().eq('id', deal.id).eq('owner_id', ownerId);
      if (error) throw error;
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setDealSaving(false);
    }
  }

  async function saveSettings() {
    if (!ownerId) return;
    const rate = Number(draft.baseRate);
    const standardHours = draft.standardHours ? Number(draft.standardHours) : null;
    const monthlyWorkdays = draft.monthlyWorkdays ? Number(draft.monthlyWorkdays) : null;
    const lateDeduction = Number(draft.lateDeduction);
    const overtimeMultiplier = draft.overtimeMultiplier ? Number(draft.overtimeMultiplier) : null;
    const currencyCode = draft.currencyCode.trim().toUpperCase();
    if (!Number.isFinite(rate) || rate <= 0) {
      setActionError('Enter a basic pay rate greater than zero.');
      return;
    }
    if (!draft.paidLeavePolicy) {
      setActionError('Choose a paid-leave rule.');
      return;
    }
    if (draft.salaryType === 'monthly' && (!monthlyWorkdays || monthlyWorkdays <= 0 || monthlyWorkdays > 31)) {
      setActionError('Enter the monthly workday allocation used to prorate monthly salary.');
      return;
    }
    if (draft.cutoffFrequency === 'biweekly' && !/^\d{4}-\d{2}-\d{2}$/.test(draft.cutoffAnchor)) {
      setActionError('Enter a cutoff anchor date for biweekly periods (YYYY-MM-DD).');
      return;
    }
    if (standardHours !== null && (!Number.isFinite(standardHours) || standardHours <= 0 || standardHours > 24)) {
      setActionError('Standard hours per day must be between 0 and 24.');
      return;
    }
    if (overtimeMultiplier !== null && (!standardHours || !Number.isFinite(overtimeMultiplier) || overtimeMultiplier <= 0)) {
      setActionError('Overtime needs standard hours per day and a configured multiplier.');
      return;
    }
    if (!Number.isFinite(lateDeduction) || lateDeduction < 0 || !isCurrencyCodeValid(currencyCode)) {
      setActionError('Check the late deduction rate and three-letter currency code.');
      return;
    }
    if (lateDeduction > 0 && !draft.expectedStartTime) {
      setActionError('Set an expected start time before enabling late deductions.');
      return;
    }
    if (draft.expectedStartTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.expectedStartTime)) {
      setActionError('Expected start time must use 24-hour HH:MM format.');
      return;
    }

    setSaving(true);
    setActionError('');
    try {
      const values = {
        owner_id: ownerId,
        salary_type: draft.salaryType,
        base_rate: rate,
        cutoff_frequency: draft.cutoffFrequency,
        cutoff_anchor: draft.cutoffFrequency === 'biweekly' ? draft.cutoffAnchor : null,
        currency_code: currencyCode,
        standard_hours_per_day: standardHours,
        monthly_workdays_per_month: draft.salaryType === 'monthly' ? monthlyWorkdays : null,
        paid_leave_policy: draft.paidLeavePolicy,
        deduct_unpaid_absences: draft.salaryType === 'monthly',
        expected_start_time: draft.expectedStartTime || null,
        late_deduction_per_minute: lateDeduction,
        overtime_multiplier: overtimeMultiplier,
      };
      const result = await supabase.from('salary_settings').upsert(values, {onConflict: 'owner_id'});
      if (result.error) throw result.error;
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function calculateCutoff() {
    if (!currentRange) {
      setActionError('Enter a valid reference date and configure salary settings.');
      return;
    }
    setSaving(true);
    setActionError('');
    try {
      const result = await supabase.rpc('refresh_salary_period_for_workspace', {
        p_owner_id: ownerId,
        p_start_date: currentRange.start_date,
        p_end_date: currentRange.end_date,
      });
      if (result.error) throw result.error;
      setSelectedPeriodId(result.data as string);
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function saveAdjustment() {
    if (!ownerId || !selectedPeriod || selectedPeriod.status !== 'draft') return;
    const description = adjustment.description.trim();
    const value = Number(adjustment.amount);
    const overtimeHours = Number(adjustment.overtimeHours);
    if (description.length < 1 || description.length > 160) {
      setActionError('Add a short description (up to 160 characters).');
      return;
    }
    if (adjustment.type === 'overtime_approval') {
      if (!canApproveOvertime || !Number.isFinite(overtimeHours) || overtimeHours <= 0) {
        setActionError('Configure overtime rules and enter approved overtime hours.');
        return;
      }
    } else if (!Number.isFinite(value) || (
      adjustment.type === 'manual_adjustment' ? value === 0 : value <= 0
    )) {
      setActionError('Enter a non-zero amount; deductions, allowances, and bonuses must be positive.');
      return;
    }
    setSaving(true);
    setActionError('');
    try {
      const result = await supabase.from('salary_adjustments').insert({
        owner_id: ownerId,
        period_id: selectedPeriod.id,
        adjustment_type: adjustment.type,
        amount: adjustment.type === 'overtime_approval' ? 0 : value,
        overtime_hours: adjustment.type === 'overtime_approval' ? overtimeHours : null,
        description,
      });
      if (result.error) throw result.error;
      setAdjustment(emptyAdjustment);
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteAdjustment(id: string) {
    if (!ownerId || !selectedPeriod || selectedPeriod.status !== 'draft') return;
    setSaving(true);
    setActionError('');
    try {
      const result = await supabase.from('salary_adjustments').delete()
        .eq('id', id).eq('owner_id', ownerId).eq('period_id', selectedPeriod.id);
      if (result.error) throw result.error;
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function finalizePeriod(lock: boolean) {
    if (!selectedPeriod) return;
    setSaving(true);
    setActionError('');
    try {
      const result = await supabase.rpc('finalize_salary_period', {
        p_period_id: selectedPeriod.id,
        p_lock: lock,
      });
      if (result.error) throw result.error;
      await loadData(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function exportCsv() {
    if (!selectedPeriod) return;
    const csv = salaryPeriodCsv(selectedPeriod);
    const filename = `salary-${selectedPeriod.start_date}-${selectedPeriod.end_date}.csv`;
    try {
      if (Platform.OS === 'web') {
        const blob = new Blob([`\uFEFF${csv}`], {type: 'text/csv;charset=utf-8'});
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
        return;
      }
      if (!FileSystem.cacheDirectory) throw new Error('Report storage is unavailable.');
      const uri = `${FileSystem.cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(uri, `\uFEFF${csv}`, {encoding: FileSystem.EncodingType.UTF8});
      if (!await Sharing.isAvailableAsync()) throw new Error('Report sharing is unavailable on this device.');
      await Sharing.shareAsync(uri, {mimeType: 'text/csv', dialogTitle: 'Export salary report'});
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function exportPdf() {
    if (!selectedPeriod) return;
    try {
      const html = reportHtml(selectedPeriod, currency);
      if (Platform.OS === 'web') {
        await Print.printAsync({html});
        return;
      }
      const file = await Print.printToFileAsync({html});
      if (!await Sharing.isAvailableAsync()) throw new Error('PDF sharing is unavailable on this device.');
      await Sharing.shareAsync(file.uri, {mimeType: 'application/pdf', dialogTitle: 'Export salary report'});
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function refresh() {
    await loadData(true);
  }

  if (!salaryAllowed) {
    return (
      <View style={{flex: 1, justifyContent: 'center', padding: 24, backgroundColor: screenBg}}>
        <Text style={{color: t.text, fontSize: 18, fontWeight: '700'}}>Salary access is disabled</Text>
        <Text style={{color: t.muted, marginTop: 8}}>
          Ask the workspace owner to enable this module for your account.
        </Text>
      </View>
    );
  }

  if (!hasUnlockedSalary) {
    const setupPin = pinState === 'setup';
    const pinGate = (
      <>
        {!embedded ? (
          <View style={[styles.header, {borderColor: t.line}]}>
            <View style={{flex: 1}}>
              <Text style={[styles.eyebrow, {color: t.accent}]}>SMARTROOM · PAYROLL</Text>
              <Text accessibilityRole="header" style={[styles.pageTitle, {color: t.text}]}>Salary</Text>
            </View>
            <Ionicons name="wallet-outline" size={24} color={t.accent} />
          </View>
        ) : null}
        <View style={{flex: 1, justifyContent: 'center', padding: 20, backgroundColor: screenBg}}>
          <View style={[styles.card, cardSurfaceStyle(t, 18), {width: '100%', maxWidth: 420, alignSelf: 'center'}]}>
            <Ionicons name={setupPin ? 'key-outline' : 'lock-closed-outline'} size={30} color={t.accent} />
            <Text style={[styles.heading, {color: t.text}]}>
              {pinState === 'checking' ? 'Checking Salary access…'
                : pinState === 'error' ? 'Salary PIN unavailable'
                  : setupPin ? 'Create a Salary PIN' : 'Enter your Salary PIN'}
            </Text>
            <Text style={[styles.muted, {color: t.muted}]}>
              {pinState === 'checking' ? 'Verifying your account protection.'
                : pinState === 'error' ? 'Could not verify the account PIN. Check your connection and try again.'
                  : setupPin ? 'Create a six-digit PIN to protect Salary on all your signed-in devices.'
                    : 'Your account-synced PIN is required to view salary and earnings.'}
            </Text>
            {pinState === 'checking' ? <ActivityIndicator color={t.accent} /> : null}
            {pinState === 'error' ? (
              <ActionButton label="Try again" onPress={() => void checkSalaryPin()} disabled={pinBusy} />
            ) : null}
            {pinState === 'setup' || pinState === 'locked' ? (
              <>
                <PinInput
                  label={setupPin ? 'Create Salary PIN' : 'Salary PIN'}
                  value={pinValue}
                  onChange={setPinValue}
                  editable={!pinBusy}
                />
                {setupPin ? (
                  <PinInput
                    label="Confirm Salary PIN"
                    value={pinConfirmation}
                    onChange={setPinConfirmation}
                    editable={!pinBusy}
                  />
                ) : null}
                {pinError ? <Text style={{color: t.bad}}>{pinError}</Text> : null}
                <ActionButton
                  label={pinBusy ? 'Please wait…' : setupPin ? 'Create PIN' : 'Unlock Salary'}
                  onPress={() => void (setupPin ? saveSalaryPin() : unlockSalary())}
                  disabled={pinBusy}
                />
                {!setupPin ? (
                  <ActionButton
                    label={pinBusy ? 'Please wait…' : 'Forgot PIN? Verify account by email'}
                    onPress={() => void startPinRecovery()}
                    disabled={pinBusy}
                    secondary
                  />
                ) : null}
              </>
            ) : pinState === 'checking' || pinState === 'error' ? (
              pinError ? <Text style={{color: t.bad}}>{pinError}</Text> : null
            ) : null}
          </View>
        </View>
      </>
    );
    if (embedded) return <View style={{flex: 1, backgroundColor: screenBg}}>{pinGate}</View>;
    return <SafeAreaView edges={['top', 'left', 'right']} style={{flex: 1, backgroundColor: screenBg}}>{pinGate}</SafeAreaView>;
  }

  const pageContent = (
    <>
      {!embedded ? (
        <View style={[styles.header, {borderColor: t.line}]}>
          <View style={{flex: 1}}>
            <Text style={[styles.eyebrow, {color: t.accent}]}>SMARTROOM · PAYROLL</Text>
            <Text accessibilityRole="header" style={[styles.pageTitle, {color: t.text}]}>Salary</Text>
          </View>
          <Ionicons name="wallet-outline" size={24} color={t.accent} />
        </View>
      ) : null}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={t.accent} colors={[t.accent]} />}>
        {loadError ? <View style={[styles.notice, {borderColor: t.bad}]}>
          <Text style={{color: t.bad}}>{loadError}</Text>
        </View> : null}
        {actionError ? <View style={[styles.notice, {borderColor: t.bad}]}>
          <Text style={{color: t.bad}}>{actionError}</Text>
        </View> : null}

        <View style={[styles.card, cardSurfaceStyle(t, 18)]}>
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
            <View style={{flex: 1}}>
              <SectionTitle title="Earnings dashboard" detail="Attendance-based earnings and payroll history." />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={amountsVisible ? 'Hide salary amounts' : 'Show salary amounts'}
              accessibilityState={{selected: amountsVisible}}
              onPress={() => setAmountsVisible(value => !value)}
              hitSlop={8}
              style={{width: 42, height: 42, alignItems: 'center', justifyContent: 'center'}}
            >
              <Ionicons name={amountsVisible ? 'eye-off-outline' : 'eye-outline'} size={22} color={t.accent} />
            </Pressable>
          </View>
          <View style={styles.metrics}>
            <Metric label="Estimated earnings" value={displayMoney(estimatedTotal + deals.reduce((sum, d) => sum + amount(d.commission_amount), 0))} color={t.accent} />
            <Metric label="20% Commissions" value={displayMoney(deals.reduce((sum, d) => sum + amount(d.commission_amount), 0))} color={t.good} />
            <Metric label="Next payroll" value={dateLabel(nextPayrollDate(todayInManila()))} />
            <Metric label="Current cutoff net" value={displayMoney(
              periods.find(period => period.start_date <= todayInManila() && period.end_date >= todayInManila())?.net_pay ?? 0,
            )} />
            <Metric label="Present" value={String(selectedPeriod?.present_days ?? 0)} color={t.good} />
            <Metric label="Absent" value={String(selectedPeriod?.absent_days ?? 0)} color={t.bad} />
            <Metric label="Late / leave" value={`${selectedPeriod?.late_days ?? 0} / ${selectedPeriod?.leave_days ?? 0}`} />
            <Metric label="Regular / OT hours" value={`${amount(selectedPeriod?.regular_hours).toFixed(2)} / ${amount(selectedPeriod?.approved_overtime_hours).toFixed(2)}`} />
          </View>
          {selectedPeriod ? <View style={styles.payBreakdown}>
            <View style={styles.breakdownRow}><Text style={[styles.breakdownLabel, {color: t.muted}]}>Gross pay</Text><Text style={[styles.breakdownValue, {color: t.text}]}>{displayMoney(selectedPeriod.gross_pay)}</Text></View>
            <View style={styles.breakdownRow}><Text style={[styles.breakdownLabel, {color: t.muted}]}>Deductions</Text><Text style={[styles.breakdownValue, {color: t.text}]}>{amountsVisible ? `−${displayMoney(selectedPeriod.deductions)}` : '********'}</Text></View>
            <View style={[styles.breakdownRow, styles.netRow, {borderColor: t.line}]}>
              <Text style={[styles.breakdownLabel, {color: t.text, fontWeight: '700'}]}>Estimated net</Text>
              <Text style={[styles.netValue, {color: t.accent}]}>{displayMoney(selectedPeriod.net_pay)}</Text>
            </View>
          </View> : <Text style={[styles.muted, {color: t.muted}]}>Set up pay rules to start your first cutoff.</Text>}
        </View>

        <View style={[styles.card, cardSurfaceStyle(t, 18)]}>
          <SectionTitle title="Closed deals · 20% commission" detail="Add client deals with transaction proof." />
          <Input
            label="Name of client"
            value={dealClient}
            onChange={setDealClient}
            placeholder="Client name"
          />
          <Input
            label="Deal amount"
            value={dealAmount}
            onChange={setDealAmount}
            placeholder="0.00"
            keyboardType="decimal-pad"
          />
          {Number(dealAmount) > 0 ? (
            <Text style={[styles.label, {color: t.good}]}>
              20% Commission: {displayMoney(Number(dealAmount) * COMMISSION_RATE)}
            </Text>
          ) : null}
          <View style={styles.buttonRow}>
            <ActionButton
              label={dealProofUri ? 'Change proof photo' : 'Attach proof of transaction'}
              secondary
              onPress={() => void pickDealProof()}
            />
            <ActionButton
              label={dealSaving ? 'Saving…' : 'Save closed deal'}
              disabled={dealSaving}
              onPress={() => void saveClosedDeal()}
            />
          </View>
          {dealProofUri ? (
            <Pressable onPress={() => setPreviewProofUrl(dealProofUri)} style={[styles.proofPreviewRow, {borderColor: t.line}]}>
              <ExpoImage source={{uri: dealProofUri}} style={styles.proofThumb} contentFit="cover" />
              <Text style={[styles.muted, {color: t.muted, flex: 1}]}>Proof attached · tap to preview</Text>
              <Pressable onPress={() => setDealProofUri('')} hitSlop={8}>
                <Ionicons name="close-circle" size={20} color={t.muted} />
              </Pressable>
            </Pressable>
          ) : null}
          {deals.length ? deals.map(deal => {
            const proofSrc = dealProofUrls[deal.proof_path] || (deal.proof_path.startsWith('http') || deal.proof_path.startsWith('file:') ? deal.proof_path : '');
            return (
              <View key={deal.id} style={[styles.adjustmentRow, {borderColor: t.line}]}>
                {proofSrc ? (
                  <Pressable onPress={() => setPreviewProofUrl(proofSrc)}>
                    <ExpoImage source={{uri: proofSrc}} style={styles.proofThumb} contentFit="cover" />
                  </Pressable>
                ) : (
                  <View style={[styles.proofThumb, {backgroundColor: t.soft, alignItems: 'center', justifyContent: 'center'}]}>
                    <Ionicons name="receipt-outline" size={18} color={t.muted} />
                  </View>
                )}
                <View style={{flex: 1, gap: 2}}>
                  <Text style={[styles.adjustmentTitle, {color: t.text}]}>{deal.client_name}</Text>
                  <Text style={[styles.muted, {color: t.muted}]}>
                    Deal {displayMoney(deal.deal_amount)} · {dateLabel(deal.closed_at.slice(0, 10))}
                  </Text>
                </View>
                <Text style={[styles.breakdownValue, {color: t.good}]}>
                  {amountsVisible ? `+${displayMoney(deal.commission_amount)}` : displayMoney(deal.commission_amount)}
                </Text>
                <Pressable accessibilityLabel="Delete closed deal" onPress={() => void removeClosedDeal(deal)} hitSlop={8}>
                  <Ionicons name="trash-outline" size={18} color={t.muted} />
                </Pressable>
              </View>
            );
          }) : <Text style={[styles.muted, {color: t.muted}]}>No closed deals recorded yet.</Text>}
        </View>

        <View style={[styles.card, cardSurfaceStyle(t, 18)]}>
          <SectionTitle title="Salary calculator" detail="Attendance is read from Calendar; saved rules calculate pay on the server." />
          <Text style={[styles.label, {color: t.muted}]}>Salary type</Text>
          <Chips options={[
            {id: 'hourly' as const, label: 'Hourly'},
            {id: 'daily' as const, label: 'Daily'},
            {id: 'monthly' as const, label: 'Monthly'},
          ]} value={draft.salaryType} onChange={salaryType => updateDraft('salaryType', salaryType)} />
          <Input label={`Base rate (${draft.currencyCode || 'currency'})`} value={draft.baseRate}
            onChange={baseRate => updateDraft('baseRate', baseRate)} placeholder="Enter pay rate" keyboardType="decimal-pad" />
          <Text style={[styles.label, {color: t.muted}]}>Cutoff period</Text>
          {periods.length === 0 ? <Chips options={frequencies} value={draft.cutoffFrequency}
            onChange={cutoffFrequency => updateDraft('cutoffFrequency', cutoffFrequency)} />
            : <Text style={[styles.muted, {color: t.muted}]}>
              {frequencies.find(option => option.id === draft.cutoffFrequency)?.label} cutoffs are fixed once a cutoff exists.
            </Text>}
          {draft.cutoffFrequency === 'biweekly' ? <Input label="Biweekly anchor date" value={draft.cutoffAnchor}
            onChange={cutoffAnchor => updateDraft('cutoffAnchor', cutoffAnchor)} placeholder="YYYY-MM-DD"
            editable={periods.length === 0} /> : null}
          <Input label="Reference date for cutoff" value={cutoffDate} onChange={setCutoffDate} placeholder="YYYY-MM-DD" />
          {draft.salaryType === 'monthly' ? <Input label="Configured monthly workday allocation" value={draft.monthlyWorkdays}
            onChange={monthlyWorkdays => updateDraft('monthlyWorkdays', monthlyWorkdays)} placeholder="Enter allocation; no default is assumed" keyboardType="decimal-pad" /> : null}
          <Input label="Standard hours per workday (optional)" value={draft.standardHours}
            onChange={standardHours => updateDraft('standardHours', standardHours)} placeholder="Needed to classify overtime" keyboardType="decimal-pad" />
          <Input label="Overtime multiplier (optional)" value={draft.overtimeMultiplier}
            onChange={overtimeMultiplier => updateDraft('overtimeMultiplier', overtimeMultiplier)} placeholder="Apply only when configured" keyboardType="decimal-pad" />
          <Input label="Expected start time (optional, 24-hour)" value={draft.expectedStartTime}
            onChange={expectedStartTime => updateDraft('expectedStartTime', expectedStartTime)} placeholder="HH:MM" />
          <Input label="Late deduction per minute" value={draft.lateDeduction}
            onChange={lateDeduction => updateDraft('lateDeduction', lateDeduction)} placeholder="0" keyboardType="decimal-pad" />
          <Input label="Currency code" value={draft.currencyCode}
            onChange={currencyCode => updateDraft('currencyCode', currencyCode.toUpperCase())}
            placeholder="PHP" editable={periods.length === 0} />
          {periods.length > 0 ? <Text style={[styles.muted, {color: t.muted}]}>
            Currency is fixed after the first cutoff so saved reports remain comparable.
          </Text> : null}
          <Text style={[styles.label, {color: t.muted}]}>Leave pay rule (required)</Text>
          <Chips options={[{id: 'paid' as const, label: 'Pay leave'}, {id: 'unpaid' as const, label: 'Unpaid leave'}]}
            value={draft.paidLeavePolicy} onChange={paidLeavePolicy => updateDraft('paidLeavePolicy', paidLeavePolicy)} />
          <Text style={[styles.muted, {color: t.muted}]}>
            Hourly and daily pay uses recorded worked time/days. Monthly pay is prorated from attendance:
            present and late days plus paid leave count as payable; recorded unpaid absences are deducted.
          </Text>
          {settings ? <Text style={[styles.muted, {color: t.muted}]}>
            Late deduction uses expected start time. Monthly pay uses the configured workday allocation.
          </Text> : null}
          <View style={styles.buttonRow}>
            <ActionButton label={saving ? 'Saving…' : settings ? 'Save pay rules' : 'Save salary setup'}
              onPress={() => void saveSettings()} disabled={saving} />
            <ActionButton label="Calculate cutoff" onPress={() => void calculateCutoff()} disabled={saving || !settings}
              secondary />
          </View>
          {settings && currentRange ? <Text style={[styles.muted, {color: t.muted}]}>
            Selected cutoff: {dateLabel(currentRange.start_date)} – {dateLabel(currentRange.end_date)}
          </Text> : null}
        </View>

        {selectedPeriod ? (
          <View style={[styles.card, cardSurfaceStyle(t, 18)]}>
            <SectionTitle title="Cutoff review" detail={`${dateRangeLabel(selectedPeriod)} · ${selectedPeriod.status.toUpperCase()}${selectedPeriod.is_estimate ? ' · ESTIMATE' : ''}`} />
            {selectedPeriod.is_estimate ? <View style={[styles.estimateBadge, {backgroundColor: withAlpha(t.accent, 0.14)}]}>
              <Ionicons name="information-circle-outline" color={t.accent} size={17} />
              <Text style={{color: t.accent, flex: 1, fontSize: 12}}>
                Estimate only. Review attendance, rules, and adjustments before finalizing.
              </Text>
            </View> : null}
            {selectedPeriod.calculation_snapshot?.warnings?.map(warning => (
              <View key={warning} style={[styles.notice, {borderColor: t.warn}]}>
                <Text style={{color: t.warn, fontSize: 12}}>{warning}</Text>
              </View>
            ))}
            <View style={styles.metrics}>
              <Metric label="Payable workdays" value={amount(selectedPeriod.payable_days).toFixed(2)} />
              <Metric label="Regular earnings" value={displayMoney(selectedPeriod.regular_earnings)} />
              <Metric label="Overtime earnings" value={displayMoney(selectedPeriod.overtime_earnings)} />
              <Metric label="Allowances / bonuses" value={`${displayMoney(selectedPeriod.allowances)} / ${displayMoney(selectedPeriod.bonuses)}`} />
              <Metric label="Deductions" value={displayMoney(selectedPeriod.deductions)} />
              <Metric label="Net pay" value={displayMoney(selectedPeriod.net_pay)} color={t.accent} />
            </View>
            <Text style={[styles.headingSmall, {color: t.text}]}>Deduction breakdown</Text>
            <View style={styles.payBreakdown}>
              <View style={styles.breakdownRow}>
                <Text style={[styles.breakdownLabel, {color: t.muted}]}>
                  Late ({deductionDetails?.late_minutes ?? 0} min)
                </Text>
                <Text style={[styles.breakdownValue, {color: t.text}]}>
                  {displayMoney(deductionDetails?.late_deduction ?? 0)}
                </Text>
              </View>
              <View style={styles.breakdownRow}>
                <Text style={[styles.breakdownLabel, {color: t.muted}]}>Unpaid absences</Text>
                <Text style={[styles.breakdownValue, {color: t.text}]}>
                  {displayMoney(deductionDetails?.absence_deduction ?? 0)}
                </Text>
              </View>
              <View style={styles.breakdownRow}>
                <Text style={[styles.breakdownLabel, {color: t.muted}]}>Other deductions</Text>
                <Text style={[styles.breakdownValue, {color: t.text}]}>
                  {displayMoney(deductionDetails?.other_deductions ?? 0)}
                </Text>
              </View>
            </View>
            <Text style={[styles.headingSmall, {color: t.text}]}>Adjustments</Text>
            {selectedPeriod.status === 'draft' ? <>
              <Chips options={adjustmentOptions} value={adjustment.type}
                onChange={type => setAdjustment(current => ({...current, type}))} />
              {adjustment.type === 'overtime_approval' ? (
                <Input label="Approved overtime hours" value={adjustment.overtimeHours}
                  onChange={overtimeHours => setAdjustment(current => ({...current, overtimeHours}))}
                  placeholder="Hours within recorded attendance overtime" keyboardType="decimal-pad" />
              ) : (
                <Input label="Amount (negative manual adjustments reduce net)" value={adjustment.amount}
                  onChange={value => setAdjustment(current => ({...current, amount: value}))}
                  placeholder="Enter amount" keyboardType="decimal-pad" />
              )}
              <Input label="Description" value={adjustment.description}
                onChange={description => setAdjustment(current => ({...current, description}))} placeholder="Reason or reference" />
              {adjustment.type === 'overtime_approval' && !canApproveOvertime ? <Text style={[styles.muted, {color: t.warn}]}>
                Configure standard hours and an overtime multiplier before approving overtime.
              </Text> : null}
              <ActionButton label="Add adjustment" onPress={() => void saveAdjustment()}
                disabled={saving || (adjustment.type === 'overtime_approval' && !canApproveOvertime)} />
            </> : <Text style={[styles.muted, {color: t.muted}]}>Finalized cutoffs cannot be changed.</Text>}
            {historyAdjustmentDetails.length ? historyAdjustmentDetails.map((item, index) => (
              <View key={`${item.id ?? item.description}-${index}`} style={[styles.adjustmentRow, {borderColor: t.line}]}>
                <View style={{flex: 1}}>
                  <Text style={[styles.adjustmentTitle, {color: t.text}]}>{item.adjustment_type.replace(/_/g, ' ')}</Text>
                  <Text style={[styles.muted, {color: t.muted}]}>{item.description}</Text>
                </View>
                <Text style={{color: t.text, fontSize: 12}}>
                  {item.adjustment_type === 'overtime_approval'
                    ? `${amount(item.overtime_hours).toFixed(2)} h`
                    : displayMoney(item.amount)}
                </Text>
                {selectedPeriod.status === 'draft' && item.id ? (
                  <Pressable onPress={() => void deleteAdjustment(item.id!)} accessibilityLabel="Remove adjustment">
                    <Ionicons name="trash-outline" size={18} color={t.bad} />
                  </Pressable>
                ) : null}
              </View>
            )) : <Text style={[styles.muted, {color: t.muted}]}>No cutoff adjustments recorded.</Text>}
            <View style={styles.buttonRow}>
              {selectedPeriod.status === 'draft' ? <ActionButton label="Finalize cutoff"
                onPress={() => void finalizePeriod(false)} disabled={saving} /> : null}
              {selectedPeriod.status === 'finalized' ? <ActionButton label="Lock finalized cutoff"
                onPress={() => void finalizePeriod(true)} disabled={saving} /> : null}
              <ActionButton label="Export CSV" onPress={() => void exportCsv()} secondary />
              <ActionButton label="Export PDF" onPress={() => void exportPdf()} secondary />
            </View>
          </View>
        ) : null}

        <View style={[styles.card, cardSurfaceStyle(t, 18)]}>
          <SectionTitle title="Income reports" detail="Monthly and yearly totals use saved cutoff snapshots." />
          <Text style={[styles.headingSmall, {color: t.text}]}>Monthly net earnings</Text>
          {monthlyTotals.length ? <View style={styles.chart}>
            {monthlyTotals.map(item => (
              <View key={item.month} style={styles.chartColumn}>
                <Text style={[styles.chartAmount, {color: t.muted}]}>{displayMoney(item.total)}</Text>
                <View style={[styles.chartTrack, {backgroundColor: t.soft}]}>
                  <View style={[styles.chartBar, {height: `${amountsVisible ? Math.max(4, item.total / chartMax * 100) : 4}%`, backgroundColor: t.accent}]} />
                </View>
                <Text style={[styles.chartLabel, {color: t.muted}]}>{item.month.slice(5)}</Text>
              </View>
            ))}
          </View> : <Text style={[styles.muted, {color: t.muted}]}>Finalize or estimate cutoffs to build income history.</Text>}
          <Text style={[styles.headingSmall, {color: t.text}]}>Yearly net earnings</Text>
          {yearlyTotals.map(item => <View key={item.year} style={[styles.breakdownRow, {borderColor: t.line}]}>
            <Text style={[styles.breakdownLabel, {color: t.muted}]}>{item.year}</Text>
            <Text style={[styles.breakdownValue, {color: t.text}]}>{displayMoney(item.total)}</Text>
          </View>)}
          <Text style={[styles.headingSmall, {color: t.text}]}>Salary history</Text>
          <View style={styles.filterDates}>
            <Input label="From" value={filterStart} onChange={setFilterStart} placeholder="YYYY-MM-DD" />
            <Input label="To" value={filterEnd} onChange={setFilterEnd} placeholder="YYYY-MM-DD" />
          </View>
          <Chips options={[{id: 'all' as const, label: 'All cutoffs'}, ...frequencies]}
            value={cutoffFilter} onChange={setCutoffFilter} />
          {visiblePeriods.length ? visiblePeriods.slice(0, 50).map(period => (
            <Pressable key={period.id} onPress={() => setSelectedPeriodId(period.id)}
              style={[styles.historyRow, {borderColor: selectedPeriodId === period.id ? t.accent : t.line, backgroundColor: selectedPeriodId === period.id ? withAlpha(t.accent, 0.1) : t.soft}]}>
              <View style={{flex: 1}}>
                <Text style={[styles.adjustmentTitle, {color: t.text}]}>{dateRangeLabel(period)}</Text>
                <Text style={[styles.muted, {color: t.muted}]}>
                  {period.status} · {period.calculation_snapshot?.rules?.cutoff_frequency?.replace('_', ' ') ?? 'cutoff'}
                  {period.is_estimate ? ' · estimate' : ''}
                </Text>
              </View>
              <Text style={[styles.breakdownValue, {color: t.text}]}>{displayMoney(period.net_pay)}</Text>
            </Pressable>
          )) : <Text style={[styles.muted, {color: t.muted}]}>No cutoff records match these filters.</Text>}
          {loading ? <ActivityIndicator color={t.accent} /> : null}
        </View>

        <Text style={[styles.footer, {color: t.muted}]}>
          Calculations use your configured rules and recorded attendance only. No statutory tax or premium rates are assumed.
        </Text>
      </ScrollView>

      <Modal visible={Boolean(previewProofUrl)} transparent animationType="fade" onRequestClose={() => setPreviewProofUrl('')}>
        <View style={styles.proofModalBackdrop}>
          <Pressable accessibilityLabel="Close proof preview" onPress={() => setPreviewProofUrl('')} style={styles.proofModalClose}>
            <Ionicons name="close" size={28} color="#FFFFFF" />
          </Pressable>
          {previewProofUrl ? (
            <ExpoImage source={{uri: previewProofUrl}} style={styles.proofModalImage} contentFit="contain" />
          ) : null}
        </View>
      </Modal>
    </>
  );
  if (embedded) return <View style={{flex: 1, backgroundColor: screenBg}}>{pageContent}</View>;
  return <SafeAreaView edges={['top', 'left', 'right']} style={{flex: 1, backgroundColor: screenBg}}>{pageContent}</SafeAreaView>;
}

const styles = StyleSheet.create({
  scroll: {flex: 1, width: '100%'},
  header: {paddingHorizontal: 20, paddingTop: 10, paddingBottom: 12, borderBottomWidth: 1, flexDirection: 'row', alignItems: 'center'},
  eyebrow: {fontSize: 10, fontWeight: '700', letterSpacing: 1},
  pageTitle: {fontSize: 27, fontWeight: '800', letterSpacing: -0.5},
  content: {flexGrow: 1, padding: 16, paddingBottom: 110, gap: 12, width: '100%', maxWidth: 640, alignSelf: 'center'},
  card: {borderWidth: 1, borderRadius: 18, padding: 14, gap: 12},
  sectionTitle: {gap: 3},
  heading: {fontSize: 17, fontWeight: '800'},
  headingSmall: {fontSize: 14, fontWeight: '700', marginTop: 2},
  muted: {fontSize: 12, lineHeight: 17},
  label: {fontSize: 12, fontWeight: '600'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 7},
  chip: {paddingVertical: 8, paddingHorizontal: 11, borderWidth: 1, borderRadius: 18},
  inputWrap: {flex: 1, minWidth: 125, gap: 5},
  input: {minHeight: 44, borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 9, fontSize: 14},
  metrics: {flexDirection: 'row', flexWrap: 'wrap', gap: 7},
  metric: {width: '48%', flexGrow: 1, minHeight: 63, borderWidth: 1, borderRadius: 13, padding: 10, justifyContent: 'center', gap: 4},
  metricValue: {fontSize: 15, fontWeight: '800'},
  payBreakdown: {gap: 8, paddingTop: 3},
  breakdownRow: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth},
  breakdownLabel: {fontSize: 13},
  breakdownValue: {fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums']},
  netRow: {borderTopWidth: 1, paddingTop: 10},
  netValue: {fontSize: 18, fontWeight: '800'},
  buttonRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  action: {flexGrow: 1, minWidth: 112, minHeight: 42, borderRadius: 11, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 11, justifyContent: 'center'},
  notice: {padding: 11, borderWidth: 1, borderRadius: 12},
  estimateBadge: {flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 11, padding: 9},
  adjustmentRow: {flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth},
  adjustmentTitle: {fontSize: 13, fontWeight: '700', textTransform: 'capitalize'},
  filterDates: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  historyRow: {flexDirection: 'row', alignItems: 'center', gap: 10, padding: 11, borderWidth: 1, borderRadius: 12},
  chart: {height: 142, flexDirection: 'row', alignItems: 'stretch', justifyContent: 'space-between', gap: 5, paddingTop: 2},
  chartColumn: {flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'flex-end', gap: 5},
  chartAmount: {fontSize: 8, textAlign: 'center'},
  chartTrack: {width: '72%', flex: 1, justifyContent: 'flex-end', borderRadius: 8, overflow: 'hidden'},
  chartBar: {width: '100%', minHeight: 4, borderRadius: 8},
  chartLabel: {fontSize: 10},
  footer: {fontSize: 11, lineHeight: 16, textAlign: 'center', paddingHorizontal: 8},
  proofPreviewRow: {flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, borderWidth: 1, borderRadius: 12},
  proofThumb: {width: 44, height: 44, borderRadius: 10},
  proofModalBackdrop: {flex: 1, backgroundColor: '#000000D9', justifyContent: 'center', alignItems: 'center', padding: 20},
  proofModalClose: {position: 'absolute', top: 44, right: 20, zIndex: 10, padding: 8},
  proofModalImage: {width: '100%', height: '78%'},
});
