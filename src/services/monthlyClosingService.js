/**
 * monthlyClosingService.js — Dịch vụ Chốt sổ định kỳ hàng tháng (TT99/2025/TT-BTC)
 * Tách khỏi DataContext.jsx theo AGENTS.md (Rule 1 & Rule 3):
 *  - Tính khấu hao TSCĐ (211/213 → 2141/2143) & phân bổ CCDC/CP trả trước (242) từ dữ liệu thật (0 số giả fallback).
 *  - Ghi sổ nguyên tử lên Supabase PostgreSQL qua `postManualVoucherBundleRemote` (`post_voucher_rpc`) kèm `idempotency_key`.
 *  - Đồng bộ `accumulated_depreciation` (fixed_assets) & `allocated_amount` (prepaid_tools) trên DB sau khi ghi sổ.
 *  - Hủy bước chốt sổ trên Supabase bằng `reverseVoucherRpc` (bút toán đảo bất biến TT99, không xóa cứng).
 *  - Tự động đọc trạng thái Đã ghi sổ sau F5 từ `allJournalEntries` (Single Source of Truth).
 */

import { isSupabaseMode } from '../utils/dataMode.js';
import { getLastDayOfMonth, getTodayVN } from '../utils/vnDate.js';
import { postManualVoucherBundleRemote, reverseVoucherRpc } from './voucherService.js';
import { updateFixedAssetRemote, updatePrepaidToolRemote } from './reportService.js';

export const CLOSING_STEP_MODULES = {
  STEP_1_SALARY: 'PERIOD_CLOSE_SALARY',
  STEP_2_DEPRECIATION: 'PERIOD_CLOSE_DEPRECIATION',
  STEP_3_ALLOCATION: 'PERIOD_CLOSE_ALLOCATION',
  STEP_4_VAT_DEDUCTION: 'PERIOD_CLOSE_VAT',
};

export const buildClosingStepRefId = (stepKey, monthKey) => `${stepKey}:${monthKey}`;

const isEntryActive = (e) =>
  Boolean(e) &&
  !e.is_cancelled &&
  !e.is_reversed &&
  String(e.doc_status || 'POSTED').toUpperCase() !== 'CANCELLED' &&
  String(e.doc_status || 'POSTED').toUpperCase() !== 'DRAFT';

/**
 * Suy ra trạng thái đã ghi sổ của từng bước chốt tháng từ chính Sổ cái (allJournalEntries)
 * để đảm bảo sau F5 ở chế độ Supabase vẫn hiển thị chính xác 100% số chứng từ thật.
 */
export const findPostedClosingStepFromEntries = (allJournalEntries = [], stepKey, monthKey) => {
  const targetRef = buildClosingStepRefId(stepKey, monthKey);
  const targetModule = CLOSING_STEP_MODULES[stepKey] || '';
  const list = Array.isArray(allJournalEntries) ? allJournalEntries : [];

  const matched = list.find((e) => {
    if (!isEntryActive(e)) return false;
    if (String(e.source_ref_id || '') === targetRef) return true;
    if (
      targetModule &&
      String(e.source_module || '').toUpperCase() === targetModule &&
      String(e.entry_date || e.date || '').slice(0, 7) === monthKey
    ) {
      return true;
    }
    return false;
  });

  if (!matched) return null;
  return {
    isPosted: true,
    voucherNo: matched.voucher_no || '',
    voucherId: matched.voucher_id || null,
    postedAt: matched.created_at || matched.entry_date || null,
  };
};

/**
 * Tính kế hoạch trích khấu hao TSCĐ (211/213 -> 2141/2143) cho kỳ `monthKey` từ danh mục thật.
 * Tuyệt đối KHÔNG trả về số giả fallback khi danh mục rỗng.
 */
export const computeDepreciationPlanForMonth = (fixedAssets = [], monthKey) => {
  const lastDay = getLastDayOfMonth(monthKey);
  const byBucket = new Map();
  const assetUpdates = [];
  let salesDepr = 0;
  let adminDepr = 0;

  (Array.isArray(fixedAssets) ? fixedAssets : []).forEach((a) => {
    if (!a) return;
    const status = String(a.status || 'ACTIVE').toUpperCase();
    if (status === 'DISPOSED' || status === 'FULLY_DEPRECIATED' || status === 'INACTIVE') return;

    const startDate = String(a.start_date || a.put_in_use_date || '').slice(0, 10);
    if (startDate && lastDay && startDate > lastDay) return;

    const cost = Math.round(Number(a.original_cost ?? a.total_value ?? 0));
    if (cost <= 0) return;

    const useful = Math.max(1, Number(a.useful_life_months ?? a.useful_months ?? 60));
    const baseMonthly = Number(a.monthly_amount) > 0 ? Math.round(Number(a.monthly_amount)) : Math.round(cost / useful);

    // Ở Supabase mode, `accumulated_depreciation` là số lũy kế thật trên DB; ở local mode cộng thêm posted_months trước kỳ
    const prevPostedCount = isSupabaseMode()
      ? 0
      : (Array.isArray(a.posted_months) ? a.posted_months : []).filter((m) => m < monthKey).length;
    const currentAccum = Math.round(Number(a.accumulated_depreciation ?? a.opening_accumulated ?? 0)) + prevPostedCount * baseMonthly;
    const remaining = Math.max(0, cost - currentAccum);
    if (remaining <= 0) return;

    const amount = Math.min(remaining, baseMonthly);
    if (amount <= 0) return;

    const stCode = a.station_code || (a.station_id && a.station_id !== 'VP' ? String(a.station_id) : 'VP');
    const isAdmin =
      String(a.expense_account || '').startsWith('642') ||
      stCode === 'VP' ||
      !a.station_id;
    const expAcc = String(a.expense_account || (isAdmin ? '6424' : '6414')).trim();
    const accumAcc = String(
      a.accum_depr_account ||
        (String(a.account_code || '').startsWith('213') || /vô hình|vo hinh|213|phần mềm/i.test(String(a.asset_name || a.name || ''))
          ? '2143'
          : '2141')
    ).trim();

    if (expAcc.startsWith('642')) adminDepr += amount;
    else salesDepr += amount;

    const bucketKey = `${a.station_id || ''}__${stCode}__${expAcc}__${accumAcc}`;
    const prevBucket = byBucket.get(bucketKey) || {
      station_id: a.station_id || null,
      station_code: stCode,
      debit_account: expAcc,
      credit_account: accumAcc,
      amount: 0,
      assetCount: 0,
    };
    prevBucket.amount += amount;
    prevBucket.assetCount += 1;
    byBucket.set(bucketKey, prevBucket);

    const nextAccum = Math.min(cost, currentAccum + amount);
    const nextRemaining = Math.max(0, cost - nextAccum);
    assetUpdates.push({
      id: a.id,
      amount,
      prevAccum: Math.round(Number(a.accumulated_depreciation ?? a.opening_accumulated ?? 0)),
      nextAccum,
      nextRemaining,
      nextStatus: nextRemaining <= 0 ? 'FULLY_DEPRECIATED' : 'ACTIVE',
    });
  });

  const lines = Array.from(byBucket.values()).map((b) => ({
    station_id: b.station_id,
    station_code: b.station_code,
    debit_account: b.debit_account,
    credit_account: b.credit_account,
    amount: Math.round(b.amount),
    description: `Trích khấu hao TSCĐ tháng ${monthKey} tại ${b.station_code} (${b.assetCount} tài sản, TK ${b.debit_account}/${b.credit_account})`,
  }));

  return {
    salesDepr: Math.round(salesDepr),
    adminDepr: Math.round(adminDepr),
    totalAmount: Math.round(salesDepr + adminDepr),
    assetCount: assetUpdates.length,
    lines,
    assetUpdates,
  };
};

/**
 * Tính kế hoạch phân bổ CCDC & Chi phí trả trước (TK 242) cho kỳ `monthKey` từ danh mục thật.
 * Tuyệt đối KHÔNG trả về số giả fallback khi danh mục rỗng.
 */
export const computePrepaidAllocationPlanForMonth = (prepaidTools = [], monthKey) => {
  const lastDay = getLastDayOfMonth(monthKey);
  const byBucket = new Map();
  const toolUpdates = [];
  let salesAlloc = 0;
  let adminAlloc = 0;

  (Array.isArray(prepaidTools) ? prepaidTools : []).forEach((c) => {
    if (!c) return;
    const status = String(c.status || 'ACTIVE').toUpperCase();
    if (status === 'DISPOSED' || status === 'FULLY_ALLOCATED' || status === 'INACTIVE') return;

    const startDate = String(c.start_date || c.issue_date || '').slice(0, 10);
    if (startDate && lastDay && startDate > lastDay) return;

    const cost = Math.round(Number(c.original_cost ?? c.total_value ?? 0));
    if (cost <= 0) return;

    const useful = Math.max(1, Number(c.allocation_months ?? c.useful_months ?? c.total_months ?? 12));
    const baseMonthly = Number(c.monthly_amount) > 0 ? Math.round(Number(c.monthly_amount)) : Math.round(cost / useful);

    const prevPostedCount = isSupabaseMode()
      ? 0
      : (Array.isArray(c.posted_months) ? c.posted_months : []).filter((m) => m < monthKey).length;
    const baseAllocated = Number(
      c.allocated_amount ?? c.allocated_value ?? c.opening_accumulated ?? (Number(c.allocated_months || 0) * baseMonthly) ?? 0
    );
    const currentAllocated = Math.round(baseAllocated) + prevPostedCount * baseMonthly;
    const remaining = Math.max(0, cost - currentAllocated);
    if (remaining <= 0) return;

    const amount = Math.min(remaining, baseMonthly);
    if (amount <= 0) return;

    const stCode = c.station_code || (c.station_id && c.station_id !== 'VP' ? String(c.station_id) : 'VP');
    const isAdmin =
      String(c.expense_account || '').startsWith('642') ||
      stCode === 'VP' ||
      !c.station_id;
    const expAcc = String(c.expense_account || (isAdmin ? '6423' : '6413')).trim();

    if (expAcc.startsWith('642')) adminAlloc += amount;
    else salesAlloc += amount;

    const bucketKey = `${c.station_id || ''}__${stCode}__${expAcc}`;
    const prevBucket = byBucket.get(bucketKey) || {
      station_id: c.station_id || null,
      station_code: stCode,
      debit_account: expAcc,
      credit_account: '242',
      amount: 0,
      toolCount: 0,
    };
    prevBucket.amount += amount;
    prevBucket.toolCount += 1;
    byBucket.set(bucketKey, prevBucket);

    const nextAllocated = Math.min(cost, currentAllocated + amount);
    const nextRemaining = Math.max(0, cost - nextAllocated);
    toolUpdates.push({
      id: c.id,
      amount,
      prevAllocated: Math.round(baseAllocated),
      nextAllocated,
      nextRemaining,
      nextStatus: nextRemaining <= 0 ? 'FULLY_ALLOCATED' : 'ACTIVE',
    });
  });

  const lines = Array.from(byBucket.values()).map((b) => ({
    station_id: b.station_id,
    station_code: b.station_code,
    debit_account: b.debit_account,
    credit_account: '242',
    amount: Math.round(b.amount),
    description: `Phân bổ CCDC & Chi phí trả trước 242 tháng ${monthKey} tại ${b.station_code} (${b.toolCount} khoản mục, TK ${b.debit_account}/242)`,
  }));

  return {
    salesAlloc: Math.round(salesAlloc),
    adminAlloc: Math.round(adminAlloc),
    totalAmount: Math.round(salesAlloc + adminAlloc),
    toolCount: toolUpdates.length,
    lines,
    toolUpdates,
  };
};

/**
 * Ghi sổ 1 bước chốt tháng (Lương, Khấu hao 214, Phân bổ 242, Khấu trừ GTGT) lên Supabase qua `post_voucher_rpc`
 * và đồng bộ giá trị lũy kế TSCĐ/CCDC trên DB.
 */
export const postMonthlyClosingStepRemote = async ({
  stepKey,
  monthKey,
  lastDay,
  description,
  entries = [],
  stations = [],
  partners = [],
  b2bCustomers = [],
  companyId = '',
  assetUpdates = [],
  toolUpdates = [],
  attemptSuffix = '',
} = {}) => {
  const sourceModule = CLOSING_STEP_MODULES[stepKey] || 'PERIOD_CLOSE';
  const sourceRefId = buildClosingStepRefId(stepKey, monthKey);
  const idemBase = `close:${companyId || 'co'}:${stepKey}:${monthKey}`;
  const idempotencyKey = attemptSuffix ? `${idemBase}:${attemptSuffix}` : idemBase;

  const rpcRes = await postManualVoucherBundleRemote({
    voucherType: 'KHC',
    voucherDate: lastDay,
    description,
    isAuto: true,
    sourceModule,
    sourceRefId,
    idempotencyKey,
    lines: entries,
    stations,
    partners,
    b2bCustomers,
  });

  if (rpcRes?.error) {
    return { success: false, message: rpcRes.error };
  }

  // Không cộng dồn lặp lại nếu RPC trả về idempotent_replay (đã chạy trước đó)
  const isReplay = Boolean(rpcRes?.data?.idempotent_replay);
  if (!isReplay && stepKey === 'STEP_2_DEPRECIATION' && assetUpdates.length > 0) {
    for (const u of assetUpdates) {
      if (!u.id) continue;
      await updateFixedAssetRemote(
        u.id,
        {
          accumulated_depreciation: u.nextAccum,
          residual_value: u.nextRemaining,
          status: u.nextStatus,
        },
        stations
      ).catch(() => {});
    }
  }

  if (!isReplay && stepKey === 'STEP_3_ALLOCATION' && toolUpdates.length > 0) {
    for (const u of toolUpdates) {
      if (!u.id) continue;
      await updatePrepaidToolRemote(
        u.id,
        {
          allocated_amount: u.nextAllocated,
          remaining_amount: u.nextRemaining,
          status: u.nextStatus,
        },
        stations
      ).catch(() => {});
    }
  }

  return {
    success: true,
    voucherNo: rpcRes?.data?.voucher_no || '',
    voucherId: rpcRes?.data?.voucher_id || null,
    idempotentReplay: isReplay,
  };
};

/**
 * Hủy (Ghi đảo TT99) 1 bước chốt tháng trên Supabase thông qua `reverse_voucher_rpc`
 * và hoàn trả lũy kế khấu hao/phân bổ trên `fixed_assets` / `prepaid_tools` nếu là Bước 2/Bước 3.
 */
export const reverseMonthlyClosingStepRemote = async ({
  voucherId,
  stepKey,
  monthKey,
  reason = 'Ghi đảo bước chốt sổ định kỳ',
  fixedAssets = [],
  prepaidTools = [],
  stations = [],
} = {}) => {
  if (!voucherId) {
    return {
      success: false,
      message: 'Không tìm thấy mã chứng từ gốc (voucher_id) trên Sổ cái để ghi đảo.',
    };
  }

  const revRes = await reverseVoucherRpc(
    voucherId,
    reason,
    getTodayVN(),
    `rev-close:${stepKey}:${monthKey}:${voucherId}`
  );
  if (revRes?.error) {
    return { success: false, message: revRes.error };
  }

  // Hoàn trả lũy kế 1 kỳ cho các TSCĐ/CCDC còn hiệu lực
  if (stepKey === 'STEP_2_DEPRECIATION') {
    const lastDay = getLastDayOfMonth(monthKey);
    for (const a of Array.isArray(fixedAssets) ? fixedAssets : []) {
      const startDate = String(a.start_date || a.put_in_use_date || '').slice(0, 10);
      if (startDate && lastDay && startDate > lastDay) continue;
      if (String(a.status || '').toUpperCase() === 'DISPOSED') continue;
      const cost = Math.round(Number(a.original_cost ?? a.total_value ?? 0));
      const useful = Math.max(1, Number(a.useful_life_months ?? a.useful_months ?? 60));
      const monthly = Math.round(cost / useful);
      const curAccum = Math.round(Number(a.accumulated_depreciation ?? 0));
      if (curAccum <= 0 || monthly <= 0) continue;
      const rolledBack = Math.max(0, curAccum - monthly);
      await updateFixedAssetRemote(
        a.id,
        {
          accumulated_depreciation: rolledBack,
          residual_value: Math.max(0, cost - rolledBack),
          status: 'ACTIVE',
        },
        stations
      ).catch(() => {});
    }
  } else if (stepKey === 'STEP_3_ALLOCATION') {
    const lastDay = getLastDayOfMonth(monthKey);
    for (const c of Array.isArray(prepaidTools) ? prepaidTools : []) {
      const startDate = String(c.start_date || c.issue_date || '').slice(0, 10);
      if (startDate && lastDay && startDate > lastDay) continue;
      if (String(c.status || '').toUpperCase() === 'DISPOSED') continue;
      const cost = Math.round(Number(c.original_cost ?? c.total_value ?? 0));
      const useful = Math.max(1, Number(c.allocation_months ?? c.useful_months ?? 12));
      const monthly = Math.round(cost / useful);
      const curAlloc = Math.round(Number(c.allocated_amount ?? 0));
      if (curAlloc <= 0 || monthly <= 0) continue;
      const rolledBack = Math.max(0, curAlloc - monthly);
      await updatePrepaidToolRemote(
        c.id,
        {
          allocated_amount: rolledBack,
          remaining_amount: Math.max(0, cost - rolledBack),
          status: 'ACTIVE',
        },
        stations
      ).catch(() => {});
    }
  }

  return {
    success: true,
    reversalVoucherNo: revRes?.data?.voucher_no || '',
    data: revRes?.data || null,
  };
};

/**
 * Ghi sổ Giá vốn BQGQ 3 luồng (Thương mại 632, CPNB 641/642, Hao hụt vượt trần 1381/811) lên Supabase.
 */
export const postMonthlyCogsRemote = async ({
  validMonth,
  lastDay,
  plan,
  stations = [],
  partners = [],
  b2bCustomers = [],
  companyId = '',
} = {}) => {
  const entries = Array.isArray(plan?.entriesToAppend) ? plan.entriesToAppend : [];
  if (entries.length === 0) {
    return { success: true, voucherNos: [] };
  }

  // Nhóm theo từng voucher_no trong plan (GV thương mại, CPNB, hao hụt vượt trần)
  const grouped = new Map();
  entries.forEach((e) => {
    const key = e.voucher_no || plan.voucherNoCommercial || `GV-BQGQ-${validMonth.replace('-', '')}`;
    const arr = grouped.get(key) || [];
    arr.push(e);
    grouped.set(key, arr);
  });

  const postedNos = [];
  for (const [refNo, groupLines] of grouped.entries()) {
    const rpcRes = await postManualVoucherBundleRemote({
      voucherType: 'PXK',
      voucherDate: lastDay,
      description: groupLines[0]?.description || `Hạch toán giá vốn BQGQ kỳ ${validMonth} (${refNo})`,
      isAuto: true,
      sourceModule: 'COGS_BQGQ',
      sourceRefId: refNo,
      idempotencyKey: `cogs:${companyId || 'co'}:${refNo}`,
      lines: groupLines,
      stations,
      partners,
      b2bCustomers,
    });
    if (rpcRes?.error) {
      return { success: false, message: rpcRes.error };
    }
    postedNos.push(rpcRes?.data?.voucher_no || refNo);
  }

  return {
    success: true,
    voucherNos: postedNos,
    primaryVoucherNo: postedNos[0] || plan.voucherNoCommercial,
  };
};
