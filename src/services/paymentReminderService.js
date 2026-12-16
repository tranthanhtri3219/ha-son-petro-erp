/**
 * paymentReminderService.js — Dịch vụ Supabase & Pure Engine cho Lịch Chi Định Kỳ & Nhắc Hạn Thanh Toán
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Single Source of Truth trên Supabase (`public.recurring_payment_schedules`, `public.recurring_payment_logs`)
 * - Tự động tổng hợp 5 nguồn nghĩa vụ thanh toán:
 *     1) Lịch chi định kỳ (Thuê mặt bằng, Lương, BHXH, Thuế, Điện/Nước/Internet/Phần mềm...)
 *     2) Đề nghị thanh toán đã duyệt chưa chi (`requests`)
 *     3) Hóa đơn NCC 331 chưa thanh toán (`purchase_invoices`)
 *     4) Khế ước vay ngân hàng sắp đáo hạn (`bank_loans`)
 *     5) Hồ sơ pháp lý & kiểm định sắp hết hạn (`compliance_docs`)
 * - Khi đánh dấu đã chi kỳ này: ghi log + tự động cuộn `next_due_date` sang kỳ tiếp theo (Tháng / Quý / Năm).
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { getTodayVN } from '../utils/vnDate.js';

const SCHEDULE_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'partner_id',
  'partner_name',
  'title',
  'category',
  'expected_amount',
  'frequency',
  'due_day',
  'due_month',
  'one_time_due_date',
  'remind_before_days',
  'payment_method',
  'next_due_date',
  'last_paid_period',
  'last_paid_at',
  'note',
  'is_active',
  'created_by',
  'created_at',
  'updated_at',
].join(', ');

const LOG_COLUMNS = [
  'id',
  'company_id',
  'schedule_id',
  'period_key',
  'due_date',
  'paid_date',
  'paid_amount',
  'voucher_no',
  'request_id',
  'note',
  'confirmed_by',
  'confirmed_by_name',
  'created_at',
].join(', ');

export const PAYMENT_CATEGORIES = [
  { id: 'RENT', label: 'Thuê mặt bằng / Trạm' },
  { id: 'PAYROLL', label: 'Lương nhân viên' },
  { id: 'SOCIAL_INSURANCE', label: 'BHXH / BHYT / BHTN' },
  { id: 'TAX', label: 'Thuế GTGT / TNDN / TNCN' },
  { id: 'UTILITY', label: 'Điện 3 pha / Nước / Internet' },
  { id: 'SOFTWARE', label: 'Phần mềm HĐĐT / Chữ ký số' },
  { id: 'LOAN_INTEREST', label: 'Lãi vay ngân hàng' },
  { id: 'COMPLIANCE', label: 'Kiểm định / Bảo hiểm cháy nổ' },
  { id: 'SUPPLIER', label: 'Thanh toán NCC định kỳ' },
  { id: 'OPERATING', label: 'Chi phí vận hành khác' },
  { id: 'OTHER', label: 'Khoản chi khác' },
];

export const PAYMENT_CATEGORY_MAP = Object.fromEntries(
  PAYMENT_CATEGORIES.map((c) => [c.id, c.label])
);

export const FREQUENCY_OPTIONS = [
  { id: 'MONTHLY', label: 'Hàng tháng' },
  { id: 'QUARTERLY', label: 'Hàng quý' },
  { id: 'YEARLY', label: 'Hàng năm' },
  { id: 'ONE_TIME', label: 'Một lần (Hẹn ngày cụ thể)' },
];

export const FREQUENCY_LABEL_MAP = Object.fromEntries(
  FREQUENCY_OPTIONS.map((f) => [f.id, f.label])
);

const clampDay = (year, month1To12, day) => {
  const maxDay = new Date(year, month1To12, 0).getDate();
  const safeDay = Math.min(Math.max(1, Number(day || 1)), maxDay);
  return `${year}-${String(month1To12).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
};

export function diffDaysFromToday(targetDateStr, todayStr = getTodayVN()) {
  if (!targetDateStr) return 999;
  const cleanTarget = String(targetDateStr).slice(0, 10);
  const cleanToday = String(todayStr || getTodayVN()).slice(0, 10);
  const tMs = Date.parse(`${cleanTarget}T00:00:00+07:00`);
  const nMs = Date.parse(`${cleanToday}T00:00:00+07:00`);
  if (!Number.isFinite(tMs) || !Number.isFinite(nMs)) return 999;
  return Math.round((tMs - nMs) / 86400000);
}

/**
 * Sinh mã kỳ thanh toán từ `dueDate` và `frequency`:
 * - MONTHLY   -> '2026-12'
 * - QUARTERLY -> '2026-Q4'
 * - YEARLY    -> '2026'
 * - ONE_TIME  -> 'ONCE-2026-12-20'
 */
export function buildPeriodKeyFromDueDate(dueDateStr, frequency = 'MONTHLY') {
  const clean = String(dueDateStr || getTodayVN()).slice(0, 10);
  const [y, m] = clean.split('-').map(Number);
  if (frequency === 'ONE_TIME') return `ONCE-${clean}`;
  if (frequency === 'YEARLY') return String(y || 2026);
  if (frequency === 'QUARTERLY') {
    const q = Math.ceil((m || 1) / 3);
    return `${y || 2026}-Q${q}`;
  }
  return `${y || 2026}-${String(m || 1).padStart(2, '0')}`;
}

/**
 * Tính ngày đến hạn ban đầu khi mới tạo lịch chi định kỳ.
 */
export function computeInitialDueDate({
  frequency = 'MONTHLY',
  dueDay = 5,
  dueMonth = null,
  oneTimeDueDate = null,
  todayStr = getTodayVN(),
}) {
  if (frequency === 'ONE_TIME' && oneTimeDueDate) {
    return String(oneTimeDueDate).slice(0, 10);
  }
  const [y, m] = String(todayStr || getTodayVN()).slice(0, 10).split('-').map(Number);
  if (frequency === 'YEARLY') {
    const targetM = Number(dueMonth || m || 1);
    const candidate = clampDay(y, targetM, dueDay);
    return candidate >= todayStr ? candidate : clampDay(y + 1, targetM, dueDay);
  }
  if (frequency === 'QUARTERLY') {
    const candidate = clampDay(y, m, dueDay);
    return candidate;
  }
  return clampDay(y, m, dueDay);
}

/**
 * Cuộn `next_due_date` sang kỳ kế tiếp ngay sau khi đã xác nhận chi kỳ hiện tại.
 */
export function computeNextDueDateAfterPaid(currentDueDateStr, frequency = 'MONTHLY', dueDay = 5, dueMonth = null) {
  const clean = String(currentDueDateStr || getTodayVN()).slice(0, 10);
  const [y, m] = clean.split('-').map(Number);
  if (frequency === 'ONE_TIME') return clean;
  if (frequency === 'YEARLY') {
    return clampDay((y || 2026) + 1, Number(dueMonth || m || 1), dueDay);
  }
  if (frequency === 'QUARTERLY') {
    let nextM = (m || 1) + 3;
    let nextY = y || 2026;
    while (nextM > 12) {
      nextM -= 12;
      nextY += 1;
    }
    return clampDay(nextY, nextM, dueDay);
  }
  // MONTHLY
  let nextM = (m || 1) + 1;
  let nextY = y || 2026;
  if (nextM > 12) {
    nextM = 1;
    nextY += 1;
  }
  return clampDay(nextY, nextM, dueDay);
}

const classifyUrgency = (daysLeft, remindBeforeDays = 5) => {
  if (daysLeft < 0) return 'OVERDUE';
  if (daysLeft === 0) return 'DUE_TODAY';
  if (daysLeft <= Number(remindBeforeDays ?? 5)) return 'DUE_SOON';
  return 'UPCOMING';
};

/**
 * Pure Engine: Tổng hợp toàn bộ khoản cần chi sắp tới từ 5 nguồn thật trên Supabase.
 * - Tự động loại bỏ khoản đã chi / đã tất toán.
 * - Sắp xếp ưu tiên: Quá hạn -> Hôm nay -> Sắp đến hạn -> Trong 30 ngày tới.
 */
export function computeUpcomingPaymentObligations({
  schedules = [],
  logs = [],
  requests = [],
  purchaseInvoices = [],
  bankLoans = [],
  complianceDocs = [],
  stations = [],
  todayStr = getTodayVN(),
  horizonDays = 30,
} = {}) {
  const stationMap = new Map();
  (Array.isArray(stations) ? stations : []).forEach((s) => {
    if (s?.id) stationMap.set(String(s.id), s.station_code || s.code || s.station_name || '');
  });

  const paidLogKeySet = new Set(
    (Array.isArray(logs) ? logs : []).map((l) => `${l.schedule_id}:${l.period_key}`)
  );

  const items = [];

  // 1. Lịch chi định kỳ (recurring_payment_schedules)
  (Array.isArray(schedules) ? schedules : []).forEach((sc) => {
    if (!sc || sc.is_active === false || !sc.next_due_date) return;
    const dueDate = String(sc.next_due_date).slice(0, 10);
    const periodKey = buildPeriodKeyFromDueDate(dueDate, sc.frequency);
    if (paidLogKeySet.has(`${sc.id}:${periodKey}`)) return;

    const daysLeft = diffDaysFromToday(dueDate, todayStr);
    const remindDays = Number(sc.remind_before_days ?? 5);
    if (daysLeft > Math.max(horizonDays, remindDays)) return;

    items.push({
      uid: `sched:${sc.id}:${periodKey}`,
      source: 'RECURRING',
      sourceLabel: 'Chi định kỳ',
      title: sc.title,
      categoryLabel: PAYMENT_CATEGORY_MAP[sc.category] || 'Chi định kỳ',
      stationCode: sc.station_id ? stationMap.get(String(sc.station_id)) || 'Trạm' : 'VP / Toàn Cty',
      partnerName: sc.partner_name || '—',
      dueDate,
      daysLeft,
      urgency: classifyUrgency(daysLeft, remindDays),
      amount: Number(sc.expected_amount || 0),
      paymentMethod: sc.payment_method || 'BANK_TRANSFER',
      periodKey,
      targetTab: 'requests',
      raw: sc,
    });
  });

  // 2. Đề nghị thanh toán đã duyệt nhưng CHƯA chi tiền (requests)
  (Array.isArray(requests) ? requests : []).forEach((req) => {
    if (!req) return;
    const st = String(req.status || '').toUpperCase();
    if (st !== 'APPROVED') return;
    if (req.disbursed_voucher_id || req.disbursed_voucher_no) return;

    const dueDate = String(req.due_date || req.created_at || todayStr).slice(0, 10);
    const daysLeft = diffDaysFromToday(dueDate, todayStr);
    if (daysLeft > horizonDays) return;

    items.push({
      uid: `req:${req.id}`,
      source: 'APPROVED_REQUEST',
      sourceLabel: 'ĐNTT chờ chi',
      title: `${req.request_code ? `[${req.request_code}] ` : ''}${req.title || req.reason || 'Đề nghị thanh toán đã duyệt'}`,
      categoryLabel: 'Đề nghị đã duyệt',
      stationCode: req.station_id ? stationMap.get(String(req.station_id)) || 'VP' : 'VP',
      partnerName: req.beneficiary_info || req.requester_name || '—',
      dueDate,
      daysLeft,
      urgency: classifyUrgency(daysLeft, 3),
      amount: Number(req.amount || 0),
      paymentMethod: req.payment_method || 'BANK_TRANSFER',
      targetTab: 'requests',
      raw: req,
    });
  });

  // 3. Hóa đơn NCC 331 chưa thanh toán (purchase_invoices)
  (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((inv) => {
    if (!inv) return;
    const status = String(inv.status || '').toUpperCase();
    if (status === 'REVERSED' || status === 'VOIDED' || status === 'DRAFT') return;
    const payStatus = String(inv.payment_status || '').toUpperCase();
    if (payStatus === 'PAID' || payStatus === 'PAID_BANK' || payStatus === 'PAID_CASH') return;

    const total = Number(inv.total_amount || 0);
    const paid = Number(inv.paid_amount || 0);
    const remaining = Math.max(0, Math.round(total - paid));
    if (remaining <= 0) return;

    const dueDate = String(inv.due_date || inv.invoice_date || todayStr).slice(0, 10);
    const daysLeft = diffDaysFromToday(dueDate, todayStr);
    if (daysLeft > horizonDays) return;

    items.push({
      uid: `pi:${inv.id}`,
      source: 'SUPPLIER_INVOICE',
      sourceLabel: 'HĐ NCC (331)',
      title: `Thanh toán HĐ ${inv.invoice_serial ? `${inv.invoice_serial}/` : ''}${inv.invoice_no || ''}`,
      categoryLabel: 'Công nợ NCC 331',
      stationCode: inv.station_id ? stationMap.get(String(inv.station_id)) || inv.station_code || 'VP' : inv.station_code || 'VP',
      partnerName: inv.seller_name || 'Nhà cung cấp',
      dueDate,
      daysLeft,
      urgency: classifyUrgency(daysLeft, 5),
      amount: remaining,
      paymentMethod: remaining >= 5000000 ? 'BANK_TRANSFER' : 'CASH',
      targetTab: 'purchasing_hub',
      raw: inv,
    });
  });

  // 4. Khế ước vay ngân hàng sắp đáo hạn (bank_loans)
  (Array.isArray(bankLoans) ? bankLoans : []).forEach((loan) => {
    if (!loan || !loan.due_date) return;
    const st = String(loan.status || '').toUpperCase();
    if (st === 'SETTLED' || st === 'PAID' || st === 'CLOSED') return;

    const dueDate = String(loan.due_date).slice(0, 10);
    const daysLeft = diffDaysFromToday(dueDate, todayStr);
    if (daysLeft > horizonDays) return;

    items.push({
      uid: `loan:${loan.id}`,
      source: 'BANK_LOAN',
      sourceLabel: 'Đáo hạn vay NH',
      title: `Đáo hạn KUNN ${loan.contract_no || loan.loan_code || ''} (${loan.bank_name || 'Ngân hàng'})`,
      categoryLabel: 'Vay ngân hàng 341',
      stationCode: 'VP / Toàn Cty',
      partnerName: loan.bank_name || 'Ngân hàng',
      dueDate,
      daysLeft,
      urgency: classifyUrgency(daysLeft, 7),
      amount: Number(loan.principal_amount || 0),
      paymentMethod: 'BANK_TRANSFER',
      targetTab: 'treasury_loans',
      raw: loan,
    });
  });

  // 5. Hồ sơ pháp lý & kiểm định trụ bơm sắp hết hạn (compliance_docs)
  (Array.isArray(complianceDocs) ? complianceDocs : []).forEach((doc) => {
    if (!doc) return;
    const expDate = String(doc.expiry_date || doc.valid_until || '').slice(0, 10);
    if (!expDate) return;
    const daysLeft = diffDaysFromToday(expDate, todayStr);
    if (daysLeft > horizonDays) return;

    items.push({
      uid: `comp:${doc.id}`,
      source: 'COMPLIANCE',
      sourceLabel: 'Pháp lý / Kiểm định',
      title: `Gia hạn / Kiểm định: ${doc.doc_name || doc.title || 'Hồ sơ pháp lý'}`,
      categoryLabel: 'Pháp lý & Kiểm định',
      stationCode: doc.station_id ? stationMap.get(String(doc.station_id)) || doc.station_code || 'VP' : doc.station_code || 'VP',
      partnerName: doc.issuing_authority || 'Cơ quan cấp phép',
      dueDate: expDate,
      daysLeft,
      urgency: classifyUrgency(daysLeft, 14),
      amount: Number(doc.renewal_fee || 0),
      paymentMethod: 'BANK_TRANSFER',
      targetTab: 'compliance_maintenance',
      raw: doc,
    });
  });

  items.sort((a, b) => a.daysLeft - b.daysLeft || b.amount - a.amount);

  const overdueItems = items.filter((i) => i.urgency === 'OVERDUE');
  const dueSoonItems = items.filter((i) => i.urgency === 'DUE_TODAY' || i.urgency === 'DUE_SOON');
  const urgentCount = overdueItems.length + dueSoonItems.length;
  const totalUpcomingAmount = items.reduce((s, i) => s + Number(i.amount || 0), 0);
  const totalUrgentAmount = [...overdueItems, ...dueSoonItems].reduce((s, i) => s + Number(i.amount || 0), 0);

  return {
    items,
    overdueCount: overdueItems.length,
    dueSoonCount: dueSoonItems.length,
    urgentCount,
    totalUpcomingAmount,
    totalUrgentAmount,
  };
}

// =============================================================================
// SUPABASE CRUD
// =============================================================================

export async function fetchRecurringPaymentBundle({ companyId = null } = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { schedules: [], logs: [], error: null };
  }
  try {
    const [schedRes, logRes] = await Promise.all([
      supabase
        .from('recurring_payment_schedules')
        .select(SCHEDULE_COLUMNS)
        .eq('company_id', companyId)
        .order('next_due_date', { ascending: true })
        .limit(200),
      supabase
        .from('recurring_payment_logs')
        .select(LOG_COLUMNS)
        .eq('company_id', companyId)
        .order('paid_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200),
    ]);
    const err = schedRes.error?.message || logRes.error?.message || null;
    return {
      schedules: schedRes.data || [],
      logs: logRes.data || [],
      error: err,
    };
  } catch (err) {
    return { schedules: [], logs: [], error: err?.message || 'Lỗi tải lịch chi định kỳ.' };
  }
}

export async function upsertRecurringScheduleRemote({
  id = null,
  companyId,
  stationId = null,
  partnerId = null,
  partnerName = '',
  title,
  category = 'OPERATING',
  expectedAmount = 0,
  frequency = 'MONTHLY',
  dueDay = 5,
  dueMonth = null,
  oneTimeDueDate = null,
  remindBeforeDays = 5,
  paymentMethod = 'BANK_TRANSFER',
  nextDueDate = null,
  note = '',
  isActive = true,
  createdBy = null,
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { data: null, error: 'Chưa kết nối Supabase hoặc thiếu company_id.' };
  }
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return { data: null, error: 'Vui lòng nhập tên khoản chi.' };

  const computedDue =
    nextDueDate ||
    computeInitialDueDate({
      frequency,
      dueDay,
      dueMonth,
      oneTimeDueDate,
    });

  const payload = {
    company_id: companyId,
    station_id: stationId || null,
    partner_id: partnerId || null,
    partner_name: String(partnerName || '').trim() || null,
    title: cleanTitle,
    category,
    expected_amount: Math.max(0, Math.round(Number(expectedAmount || 0))),
    frequency,
    due_day: Math.min(31, Math.max(1, Number(dueDay || 5))),
    due_month: frequency === 'YEARLY' ? Math.min(12, Math.max(1, Number(dueMonth || 1))) : null,
    one_time_due_date: frequency === 'ONE_TIME' ? String(oneTimeDueDate || computedDue).slice(0, 10) : null,
    remind_before_days: Math.min(60, Math.max(0, Number(remindBeforeDays ?? 5))),
    payment_method: paymentMethod || 'BANK_TRANSFER',
    next_due_date: String(computedDue).slice(0, 10),
    note: String(note || '').trim() || null,
    is_active: isActive !== false,
    updated_at: new Date().toISOString(),
  };
  if (!id && createdBy) payload.created_by = createdBy;

  try {
    const q = id
      ? supabase
          .from('recurring_payment_schedules')
          .update(payload)
          .eq('id', id)
          .select(SCHEDULE_COLUMNS)
          .single()
      : supabase
          .from('recurring_payment_schedules')
          .insert(payload)
          .select(SCHEDULE_COLUMNS)
          .single();
    const { data, error } = await q;
    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err?.message || 'Không thể lưu lịch chi định kỳ.' };
  }
}

export async function deleteRecurringScheduleRemote(id) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !id) {
    return { ok: false, error: 'Thiếu ID lịch chi cần xóa.' };
  }
  try {
    const { error } = await supabase.from('recurring_payment_schedules').delete().eq('id', id);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Không thể xóa lịch chi.' };
  }
}

/**
 * Xác nhận đã chi kỳ này -> Ghi lịch sử `recurring_payment_logs` + tự động cuộn `next_due_date` sang kỳ sau.
 */
export async function markRecurringSchedulePaidRemote({
  companyId,
  schedule,
  paidDate = getTodayVN(),
  paidAmount = null,
  voucherNo = '',
  requestId = null,
  note = '',
  userProfile = null,
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId || !schedule?.id) {
    return { data: null, error: 'Thiếu thông tin khoản chi cần xác nhận.' };
  }

  const dueDate = String(schedule.next_due_date || getTodayVN()).slice(0, 10);
  const periodKey = buildPeriodKeyFromDueDate(dueDate, schedule.frequency);
  const finalAmount = Math.max(0, Math.round(Number(paidAmount ?? schedule.expected_amount ?? 0)));

  try {
    const { data: logRow, error: logErr } = await supabase
      .from('recurring_payment_logs')
      .upsert(
        {
          company_id: companyId,
          schedule_id: schedule.id,
          period_key: periodKey,
          due_date: dueDate,
          paid_date: String(paidDate || getTodayVN()).slice(0, 10),
          paid_amount: finalAmount,
          voucher_no: String(voucherNo || '').trim() || null,
          request_id: requestId || null,
          note: String(note || '').trim() || null,
          confirmed_by: userProfile?.id || null,
          confirmed_by_name: userProfile?.full_name || userProfile?.name || 'Kế toán',
        },
        { onConflict: 'schedule_id,period_key' }
      )
      .select(LOG_COLUMNS)
      .single();

    if (logErr) return { data: null, error: logErr.message };

    const isOneTime = schedule.frequency === 'ONE_TIME';
    const nextDue = isOneTime
      ? dueDate
      : computeNextDueDateAfterPaid(dueDate, schedule.frequency, schedule.due_day, schedule.due_month);

    const { error: updErr } = await supabase
      .from('recurring_payment_schedules')
      .update({
        next_due_date: nextDue,
        last_paid_period: periodKey,
        last_paid_at: new Date().toISOString(),
        is_active: isOneTime ? false : schedule.is_active !== false,
        updated_at: new Date().toISOString(),
      })
      .eq('id', schedule.id);

    if (updErr) return { data: null, error: updErr.message };

    return { data: { log: logRow, nextDueDate: nextDue, periodKey }, error: null };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi xác nhận đã chi.' };
  }
}

/**
 * Nạp bộ mẫu lịch chi định kỳ chuẩn cho Doanh nghiệp Xăng dầu (không ghi trùng nếu tiêu đề đã tồn tại).
 */
export async function seedDefaultPetroleumSchedulesRemote({
  companyId,
  userId = null,
  stations = [],
  existingSchedules = [],
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { count: 0, error: 'Chưa kết nối Supabase.' };
  }

  const existingTitles = new Set(
    (Array.isArray(existingSchedules) ? existingSchedules : []).map((s) =>
      String(s?.title || '').trim().toLowerCase()
    )
  );
  const today = getTodayVN();

  const templates = [
    ...(Array.isArray(stations) && stations.length > 0
      ? stations.map((st) => ({
          station_id: st.id,
          title: `Tiền điện 3 pha & nước sinh hoạt — ${st.station_code || st.station_name}`,
          category: 'UTILITY',
          frequency: 'MONTHLY',
          due_day: 15,
          remind_before_days: 5,
          payment_method: 'BANK_TRANSFER',
          note: 'Thanh toán hóa đơn điện lực & nước hàng tháng của trạm',
        }))
      : []),
    {
      station_id: null,
      title: 'Chi trả lương nhân viên & Cửa hàng trưởng',
      category: 'PAYROLL',
      frequency: 'MONTHLY',
      due_day: 5,
      remind_before_days: 4,
      payment_method: 'BANK_TRANSFER',
      note: 'Chốt bảng công cuối tháng trước và chuyển khoản lương',
    },
    {
      station_id: null,
      title: 'Nộp tiền BHXH, BHYT, BHTN hàng tháng',
      category: 'SOCIAL_INSURANCE',
      frequency: 'MONTHLY',
      due_day: 25,
      remind_before_days: 5,
      payment_method: 'BANK_TRANSFER',
      note: 'Nộp trước ngày cuối tháng để tránh tính lãi chậm đóng BHXH',
    },
    {
      station_id: null,
      title: 'Kê khai & nộp Thuế GTGT / TNCN định kỳ',
      category: 'TAX',
      frequency: 'MONTHLY',
      due_day: 20,
      remind_before_days: 5,
      payment_method: 'BANK_TRANSFER',
      note: 'Hạn nộp tờ khai & tiền thuế tháng là ngày 20 (hoặc ngày 30 tháng đầu quý sau nếu kê khai theo quý)',
    },
    {
      station_id: null,
      title: 'Tạm nộp Thuế TNDN hàng quý',
      category: 'TAX',
      frequency: 'QUARTERLY',
      due_day: 30,
      remind_before_days: 7,
      payment_method: 'BANK_TRANSFER',
      note: 'Tạm nộp thuế TNDN quý chậm nhất ngày 30 tháng đầu quý sau',
    },
    {
      station_id: null,
      title: 'Tiền thuê mặt bằng cửa hàng / văn phòng',
      category: 'RENT',
      frequency: 'MONTHLY',
      due_day: 5,
      remind_before_days: 5,
      payment_method: 'BANK_TRANSFER',
      note: 'Điều chỉnh ngày và số tiền theo hợp đồng thuê thực tế',
    },
    {
      station_id: null,
      title: 'Phí phần mềm HĐĐT M-Invoice, Internet & Chữ ký số',
      category: 'SOFTWARE',
      frequency: 'MONTHLY',
      due_day: 10,
      remind_before_days: 5,
      payment_method: 'BANK_TRANSFER',
      note: 'Đảm bảo xuất hóa đơn từng lần bán không gián đoạn',
    },
  ];

  const toInsert = templates
    .filter((t) => !existingTitles.has(t.title.toLowerCase()))
    .map((t) => ({
      company_id: companyId,
      station_id: t.station_id,
      title: t.title,
      category: t.category,
      expected_amount: 0,
      frequency: t.frequency,
      due_day: t.due_day,
      remind_before_days: t.remind_before_days,
      payment_method: t.payment_method,
      next_due_date: computeInitialDueDate({
        frequency: t.frequency,
        dueDay: t.due_day,
        todayStr: today,
      }),
      note: t.note,
      is_active: true,
      created_by: userId,
    }));

  if (toInsert.length === 0) {
    return { count: 0, error: null };
  }

  try {
    const { data, error } = await supabase
      .from('recurring_payment_schedules')
      .insert(toInsert)
      .select(SCHEDULE_COLUMNS);
    if (error) return { count: 0, error: error.message };
    return { count: (data || []).length, error: null };
  } catch (err) {
    return { count: 0, error: err?.message || 'Lỗi nạp bộ mẫu lịch chi.' };
  }
}
