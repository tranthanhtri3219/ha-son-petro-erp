/**
 * bccSettlementService.js — Engine Quyết toán BCC bậc lít & Factory nối mỏng Kế toán/B2B/BCC cho DataContext.jsx
 *
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Pure preview engine `previewBccTierSettlement` khớp 100% logic SQL của `create_and_post_bcc_settlement_rpc`
 *   (gom lít theo `(purpose_type, fuel_category_id)` ưu tiên nhóm cụ thể nhất, nửa mở `[min_liters, max_liters)`,
 *   hỗ trợ cả `PROGRESSIVE` & `FLAT_SLAB`, phản ánh `DEDUCT_IN_RECONCILIATION` vs `ACTUAL_REIMBURSEMENT`).
 * - Upload ảnh biên bản BCC lên Private Bucket `erp-attachments/<company_id>/<station_id>/bcc/<uuid>.<ext>`,
 *   tự rollback nếu RPC lỗi.
 * - Factory `createAccountingBccActions(...)` tách toàn bộ nghiệp vụ dài ra khỏi `DataContext.jsx`.
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { getTodayVN, getLastDayOfMonth } from '../utils/vnDate.js';
import { validateRequiredMonthKey } from '../utils/ledgerGuards.js';
import { normalizeVndPrice, computeNozzleReading } from '../utils/erpHelpers.js';
import { sameStationId } from './stationInfrastructureService.js';
import { resolveEffectiveCitRate } from '../utils/tt99ComplianceEngine.js';
import { computePeriodClosingPlan, validatePurchaseInvoiceForPosting } from '../utils/periodClosingEngine.js';
import {
  buildServiceResponse,
  fetchAllPages,
  uploadPrivateAttachment,
  rollbackUploadedAttachments,
  invalidateCachePrefix,
} from './serviceUtils.js';
import {
  postVoucherRpc,
  postOperationalDocToLedgerRpc,
  lockAccountingPeriodRpc,
  fetchJournalEntriesByPeriod,
  fetchVoucherVaultByPeriod,
} from './voucherService.js';
import {
  updatePurchaseInvoiceDbRemote,
  upsertSalesInvoicesDbRemote,
} from './accountingPersistenceService.js';
import {
  fetchFixedAssets,
  createFixedAssetRemote,
  updateFixedAssetRemote,
  fetchPrepaidTools,
  createPrepaidToolRemote,
  updatePrepaidToolRemote,
  fetchBankLoans,
  createBankLoanRemote,
  updateBankLoanRemote,
  fetchB09Notes,
  upsertB09NotesRemote,
  fetchEffectiveAccountingLockDate,
} from './reportService.js';
import {
  fetchB2bCustomers,
  toggleB2bCustomerLockRemote,
  fetchCreditTransactionsByPeriod,
  createCreditTransactionRemote,
  fetchDailyReconciliationsByPeriod,
  upsertDailyReconciliationRemote,
  fetchPurchaseInvoicesByPeriod,
  fetchSalesInvoicesByPeriod,
} from './b2bCreditService.js';
import {
  fetchGdtInvoices,
  postPurchaseFromGdt,
  postSalesFromGdt,
} from './gdtInvoiceService.js';

export const BCC_SETTLEMENT_SELECT_COLUMNS = [
  'id',
  'company_id',
  'contract_id',
  'station_id',
  'partner_id',
  'settlement_code',
  'period_from',
  'period_to',
  'tier_calc_mode',
  'expense_allocation_mode',
  'total_liters',
  'tier_breakdown',
  'shared_revenue_amount',
  'received_expense_items',
  'received_expense_total',
  'vat_rate',
  'vat_amount',
  'net_settlement_amount',
  'minutes_photo_path',
  'status',
  'voucher_id',
  'payout_voucher_id',
  'note',
  'created_by',
  'version',
  'created_at',
  'updated_at',
].join(', ');

const NULL_FUEL_KEY = '__ALL_FUEL__';

/**
 * Pure engine tính thử Quyết toán BCC bậc sản lượng lít — khớp 100% logic SQL `create_and_post_bcc_settlement_rpc`.
 *
 * @param {object} params
 * @param {object} params.contract Bản ghi `bcc_contracts` (có `tier_calc_mode`, `expense_allocation_mode`, 4 tiểu khoản TT99)
 * @param {Array}  params.tiers Mảng `bcc_volume_tiers` của hợp đồng (hoặc `contract.bcc_volume_tiers`)
 * @param {Array}  params.litersByGroup Mảng `{ purpose_type, fuel_category_id, fuel_item_code, liters }`
 * @param {Array}  params.receivedExpenseItems Mảng `{ label, amount, tax_valid }`
 * @param {number} params.vatRate Thuế suất GTGT chia sẻ (mặc định 10)
 */
export function previewBccTierSettlement({
  contract = null,
  tiers = null,
  litersByGroup = [],
  receivedExpenseItems = [],
  vatRate = 10,
} = {}) {
  const tierList = (Array.isArray(tiers) ? tiers : Array.isArray(contract?.bcc_volume_tiers) ? contract.bcc_volume_tiers : [])
    .filter((t) => t && t.is_active !== false);

  const tierCalcMode = String(contract?.tier_calc_mode || 'PROGRESSIVE').toUpperCase();
  const expenseAllocationMode = String(contract?.expense_allocation_mode || 'ACTUAL_REIMBURSEMENT').toUpperCase();
  const safeVatRate = Number.isFinite(Number(vatRate)) ? Math.max(0, Number(vatRate)) : 10;

  // 1. Tập nhóm bậc (purpose_type, fuel_category_id) duy nhất
  const groupKeyMap = new Map();
  tierList.forEach((t) => {
    const pType = String(t.purpose_type || 'ALL').toUpperCase();
    const fId = t.fuel_category_id ? String(t.fuel_category_id) : null;
    const key = `${pType}::${fId || NULL_FUEL_KEY}`;
    if (!groupKeyMap.has(key)) {
      groupKeyMap.set(key, {
        key,
        purpose_type: pType,
        fuel_category_id: fId,
        fuel_item_code: t.fuel_item_code || (fId ? fId : 'ALL'),
        tiers: [],
        liters: 0,
      });
    }
    groupKeyMap.get(key).tiers.push({
      ...t,
      tier_order: Number(t.tier_order || 1),
      min_liters: Number(t.min_liters || 0),
      max_liters: t.max_liters === null || t.max_liters === undefined || t.max_liters === '' ? null : Number(t.max_liters),
      rate_vnd_per_liter: Number(t.rate_vnd_per_liter || 0),
    });
  });

  const activeGroups = Array.from(groupKeyMap.values()).map((g) => ({
    ...g,
    tiers: g.tiers.sort((a, b) => a.tier_order - b.tier_order || a.min_liters - b.min_liters),
  }));

  // 2. Ghép mỗi bucket sản lượng vào ĐÚNG 1 nhóm bậc cụ thể nhất (tránh đếm trùng giữa ALL và nhóm riêng)
  const findBestGroup = (purposeRaw, fuelIdRaw) => {
    const purpose = String(purposeRaw || 'RETAIL').toUpperCase();
    const fuelId = fuelIdRaw ? String(fuelIdRaw) : null;
    const candidates = activeGroups.filter(
      (g) =>
        (g.purpose_type === purpose || g.purpose_type === 'ALL') &&
        (g.fuel_category_id === null || g.fuel_category_id === fuelId)
    );
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const aP = a.purpose_type === purpose ? 0 : 1;
      const bP = b.purpose_type === purpose ? 0 : 1;
      if (aP !== bP) return aP - bP;
      const aF = a.fuel_category_id !== null ? 0 : 1;
      const bF = b.fuel_category_id !== null ? 0 : 1;
      return aF - bF;
    });
    return candidates[0];
  };

  (Array.isArray(litersByGroup) ? litersByGroup : []).forEach((bucket) => {
    const liters = Math.max(0, Number(bucket?.liters ?? bucket?.sold_liters ?? 0));
    if (liters <= 0) return;
    const matched = findBestGroup(bucket.purpose_type, bucket.fuel_category_id);
    if (matched) {
      matched.liters = Number((matched.liters + liters).toFixed(3));
      if (bucket.fuel_item_code && matched.fuel_category_id) {
        matched.fuel_item_code = bucket.fuel_item_code;
      }
    }
  });

  // 3. Tính tiền chia sẻ theo từng nhóm bậc (PROGRESSIVE hoặc FLAT_SLAB khoảng nửa mở [min, max))
  let totalLiters = 0;
  let sharedRevenueAmount = 0;
  const tierBreakdown = [];

  activeGroups.forEach((g) => {
    const groupLiters = Number(g.liters.toFixed(3));
    let groupAmount = 0;
    const groupTiers = [];

    if (groupLiters > 0 && g.tiers.length > 0) {
      if (tierCalcMode === 'PROGRESSIVE') {
        g.tiers.forEach((t) => {
          const upper = t.max_liters === null ? groupLiters : Math.min(groupLiters, t.max_liters);
          const slice = Math.max(0, Number((upper - t.min_liters).toFixed(3)));
          if (slice > 0) {
            const amt = Math.round(slice * t.rate_vnd_per_liter);
            groupAmount += amt;
            groupTiers.push({
              tier_order: t.tier_order,
              min_liters: t.min_liters,
              max_liters: t.max_liters,
              liters_in_tier: slice,
              rate_vnd_per_liter: t.rate_vnd_per_liter,
              amount: amt,
            });
          }
        });
      } else {
        // FLAT_SLAB: nửa mở [min_liters, max_liters)
        let matchedTier = [...g.tiers]
          .reverse()
          .find((t) => groupLiters >= t.min_liters && (t.max_liters === null || groupLiters < t.max_liters));
        if (!matchedTier) {
          matchedTier = g.tiers[g.tiers.length - 1];
        }
        if (matchedTier) {
          const amt = Math.round(groupLiters * matchedTier.rate_vnd_per_liter);
          groupAmount = amt;
          groupTiers.push({
            tier_order: matchedTier.tier_order,
            min_liters: matchedTier.min_liters,
            max_liters: matchedTier.max_liters,
            liters_in_tier: groupLiters,
            rate_vnd_per_liter: matchedTier.rate_vnd_per_liter,
            amount: amt,
          });
        }
      }
    }

    totalLiters = Number((totalLiters + groupLiters).toFixed(3));
    sharedRevenueAmount += groupAmount;
    tierBreakdown.push({
      purpose_type: g.purpose_type,
      fuel_category_id: g.fuel_category_id,
      fuel_item_code: g.fuel_item_code,
      group_liters: groupLiters,
      group_amount: groupAmount,
      tiers: groupTiers,
    });
  });

  const cleanExpenses = (Array.isArray(receivedExpenseItems) ? receivedExpenseItems : []).map((it) => ({
    label: String(it?.label || '').trim(),
    amount: Math.round(Math.max(0, Number(it?.amount || 0))),
    tax_valid: it?.tax_valid !== false,
  }));
  const receivedExpenseTotal = cleanExpenses.reduce((s, it) => s + it.amount, 0);
  const vatAmount = Math.round((sharedRevenueAmount * safeVatRate) / 100);
  const netSettlementAmount =
    expenseAllocationMode === 'DEDUCT_IN_RECONCILIATION'
      ? sharedRevenueAmount + vatAmount - receivedExpenseTotal
      : sharedRevenueAmount + vatAmount;

  return {
    contract_id: contract?.id || null,
    contract_no: contract?.contract_no || '',
    tier_calc_mode: tierCalcMode,
    expense_allocation_mode: expenseAllocationMode,
    total_liters: totalLiters,
    tier_breakdown: tierBreakdown,
    shared_revenue_amount: sharedRevenueAmount,
    received_expense_items: cleanExpenses,
    received_expense_total: receivedExpenseTotal,
    vat_rate: safeVatRate,
    vat_amount: vatAmount,
    net_settlement_amount: netSettlementAmount,
    accounts: {
      revenue_account_code: contract?.revenue_account_code || '5113-BCC',
      received_expense_account_code: contract?.received_expense_account_code || '632-BCC',
      partner_clearing_account_code: contract?.partner_clearing_account_code || '1388-BCC',
      tax_account_code: contract?.tax_account_code || '33311-BCC',
    },
  };
}

/**
 * Gom sản lượng lít theo `(purpose_type, fuel_category_id)` từ `shiftLogs` trên client để phục vụ Preview BCC.
 */
export function aggregateShiftLitersForBccPreview({
  shiftLogs = [],
  stationId,
  periodFrom,
  periodTo,
  pumpNozzles = [],
  tanks = [],
} = {}) {
  const nozzleMap = new Map((pumpNozzles || []).map((n) => [String(n.id), n]));
  const tankMap = new Map((tanks || []).map((t) => [String(t.id), t]));
  const buckets = [];

  (Array.isArray(shiftLogs) ? shiftLogs : []).forEach((sh) => {
    if (!sameStationId(sh.station_id, stationId)) return;
    const d = String(sh.shift_date || sh.date || '').slice(0, 10);
    if (periodFrom && d < periodFrom) return;
    if (periodTo && d > periodTo) return;
    if (String(sh.status || '').toUpperCase() === 'DRAFT') return;

    const readings = Array.isArray(sh.nozzle_readings)
      ? sh.nozzle_readings
      : Array.isArray(sh.readings)
        ? sh.readings
        : [];

    readings.forEach((nr) => {
      const nozzle = nr?.nozzle_id ? nozzleMap.get(String(nr.nozzle_id)) : null;
      const tank = nr?.tank_id
        ? tankMap.get(String(nr.tank_id))
        : nozzle?.tank_id
          ? tankMap.get(String(nozzle.tank_id))
          : null;
      const purposeType = String(
        nr?.purpose_type || (nr?.is_internal || nozzle?.is_internal ? 'INTERNAL' : 'RETAIL')
      ).toUpperCase();
      const fuelCategoryId = nr?.fuel_category_id || tank?.fuel_category_id || null;
      const computed = computeNozzleReading(nr || {});
      const liters = Math.max(
        0,
        Number(nr?.sold_liters ?? nr?.liters ?? computed.sold_liters ?? nr?.volume_liters ?? 0)
      );
      if (liters > 0) {
        buckets.push({
          purpose_type: purposeType,
          fuel_category_id: fuelCategoryId,
          fuel_item_code: tank?.item_code || nr?.fuel_type || 'ALL',
          liters,
        });
      }
    });
  });

  return buckets;
}

export const fetchBccSettlements = async ({ companyId, stationId = 'ALL', periodMonth = null } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page: 1, pageSize: 50, totalCount: 0 });
  }
  let query = supabase
    .from('bcc_settlements')
    .select(BCC_SETTLEMENT_SELECT_COLUMNS)
    .eq('company_id', companyId)
    .order('period_to', { ascending: false })
    .order('created_at', { ascending: false });

  if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);
  if (periodMonth && /^\d{4}-\d{2}$/.test(periodMonth)) {
    query = query.gte('period_to', `${periodMonth}-01`).lte('period_from', getLastDayOfMonth(periodMonth));
  }

  const { data, error } = await query;
  if (error) return buildServiceResponse({ error });
  return buildServiceResponse({
    data: data || [],
    page: 1,
    pageSize: data?.length || 50,
    totalCount: data?.length || 0,
  });
};

/**
 * Tạo & hạch toán Quyết toán BCC qua RPC `create_and_post_bcc_settlement_rpc`.
 * Nếu có ảnh/PDF biên bản (`minutesPhotoFile`), tự upload lên `erp-attachments/<company_id>/<station_id>/bcc/<uuid>.<ext>`,
 * và rollback xóa file mồ côi nếu RPC thất bại.
 */
export const createAndPostBccSettlementRemote = async ({
  payload,
  minutesPhotoFile = null,
  companyId,
  stationId,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }

  let uploadedPath = null;
  let finalPayload = { ...payload };

  if (minutesPhotoFile) {
    const up = await uploadPrivateAttachment({
      file: minutesPhotoFile,
      companyId,
      stationSegment: stationId || 'VP',
      folder: 'bcc',
      compressImage: true,
    });
    if (up.error) {
      return { data: null, error: up.error, mode: 'supabase' };
    }
    uploadedPath = up.path;
    finalPayload.minutes_photo_path = uploadedPath;
  }

  const { data, error } = await supabase.rpc('create_and_post_bcc_settlement_rpc', {
    p_payload: finalPayload,
  });

  if (error) {
    if (uploadedPath) {
      await rollbackUploadedAttachments([uploadedPath]);
    }
    return { data: null, error: error.message, mode: 'supabase' };
  }

  invalidateCachePrefix('vouchers:');
  invalidateCachePrefix('reports:');
  return { data, error: null, mode: 'supabase', minutesPhotoPath: uploadedPath };
};

/**
 * Tải gói dữ liệu kế toán theo cửa sổ kỳ `selectedAccountingMonth` (YYYY-MM) trong 1 lần song song.
 */
export const fetchAccountingPeriodBundle = async ({
  companyId,
  periodMonth,
  stationsById = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return null;
  }
  const validMonth = validateRequiredMonthKey(periodMonth) || getTodayVN().slice(0, 7);
  const periodFrom = `${validMonth}-01`;
  const periodTo = getLastDayOfMonth(validMonth);
  const fiscalYearNum = Number(validMonth.slice(0, 4)) || Number(getTodayVN().slice(0, 4)) || 2026;
  const currentYearNum = Number(getTodayVN().slice(0, 4)) || fiscalYearNum;
  // Nạp liên thông từ đầu năm liền trước (VD: 2026-01-01) tới hết năm hiện tại (2027-12-31)
  // để khi sang giao thừa 01/01 năm mới KHÔNG bị mất số dư lũy kế 131/331/1111/1121/1561 & sổ sách quyết toán năm cũ
  const ytdFrom = `${Math.min(fiscalYearNum, currentYearNum) - 1}-01-01`;
  const ytdTo = `${Math.max(fiscalYearNum, currentYearNum)}-12-31`;

  const [
    piRes,
    siRes,
    reconRes,
    vaultRes,
    jeRes,
    loansRes,
    creditTxRes,
    b2bCustRes,
    faRes,
    toolRes,
    b09Res,
    bccSetRes,
    gdtRes,
    lockRes,
  ] = await Promise.all([
    fetchAllPages((page, pageSize) =>
      fetchPurchaseInvoicesByPeriod({ companyId, periodFrom: ytdFrom, periodTo: ytdTo, page, pageSize, stationsById })
    ),
    fetchAllPages((page, pageSize) =>
      fetchSalesInvoicesByPeriod({ companyId, periodFrom: ytdFrom, periodTo: ytdTo, page, pageSize, stationsById })
    ),
    fetchDailyReconciliationsByPeriod({ companyId, periodFrom, periodTo, stationsById }),
    fetchAllPages(
      (page, pageSize) =>
        fetchVoucherVaultByPeriod({ companyId, periodFrom: ytdFrom, periodTo: ytdTo, page, pageSize }),
      { dedupeKey: 'voucher_no' }
    ),
    fetchAllPages((page, pageSize) =>
      fetchJournalEntriesByPeriod({ companyId, periodFrom: ytdFrom, periodTo: ytdTo, page, pageSize, stationsById })
    ),
    fetchBankLoans({ companyId }),
    fetchAllPages((page, pageSize) =>
      fetchCreditTransactionsByPeriod({ companyId, periodFrom: ytdFrom, periodTo: ytdTo, page, pageSize, stationsById })
    ),
    fetchB2bCustomers({ companyId }),
    fetchFixedAssets({ companyId, stationsById }),
    fetchPrepaidTools({ companyId, stationsById }),
    fetchB09Notes({ companyId }),
    fetchBccSettlements({ companyId, periodMonth: validMonth }),
    fetchGdtInvoices({ companyId, periodFrom: ytdFrom, periodTo: ytdTo, page: 1, pageSize: 200 }),
    fetchEffectiveAccountingLockDate(companyId),
  ]);

  return {
    periodMonth: validMonth,
    periodFrom,
    periodTo,
    purchaseInvoices: piRes?.error ? null : piRes.data || [],
    salesInvoices: siRes?.error ? null : siRes.data || [],
    dailyReconciliations: reconRes?.error ? null : reconRes.data || [],
    voucherVault: vaultRes?.error ? null : vaultRes.data || [],
    manualJournalEntries: jeRes?.error ? null : jeRes.data || [],
    bankLoans: loansRes?.error ? null : loansRes.data || [],
    creditTransactions: creditTxRes?.error ? null : creditTxRes.data || [],
    b2bCustomers: b2bCustRes?.error ? null : b2bCustRes.data || [],
    fixedAssets: faRes?.error ? null : faRes.data || [],
    prepaidTools: toolRes?.error ? null : toolRes.data || [],
    b09Notes: b09Res?.error ? null : b09Res.data || [],
    bccSettlements: bccSetRes?.error ? null : bccSetRes.data || [],
    gdtInvoices: gdtRes?.error ? null : gdtRes.data || [],
    accountingLockDate: lockRes?.lockDate ?? null,
  };
};

// =============================================================================
// FACTORY NỐI MỎNG VÀO DATACONTEXT.JSX (RÚT GỌN > 1.100 DÒNG KHỎI DATACONTEXT)
// =============================================================================

export function createAccountingBccActions(getCtx) {
  const resolveCompanyId = () => getCtx().userProfile?.company_id || null;
  const resolveUserId = () => getCtx().userProfile?.id || null;

  const refreshAfterMutation = async () => {
    const { refreshAccountingPeriod } = getCtx();
    if (isSupabaseMode() && typeof refreshAccountingPeriod === 'function') {
      await refreshAccountingPeriod({ silent: true });
    }
  };

  // --- 1. KHÓA KỲ KẾ TOÁN ---
  const updateAccountingLockDate = async (newDate, reason = 'Khóa sổ kỳ kế toán') => {
    const { accountingLockDate, setAccountingLockDate, setSystemConfig, logAuditEvent } = getCtx();
    const oldDate = accountingLockDate;

    if (isSupabaseMode()) {
      const res = await lockAccountingPeriodRpc(newDate, reason);
      if (res.error) throw new Error(res.error);
      setAccountingLockDate(newDate);
      if (typeof setSystemConfig === 'function') {
        setSystemConfig((prev) => ({
          ...(prev || {}),
          accountingTax: { ...((prev && prev.accountingTax) || {}), lockDate: newDate },
        }));
      }
      return res.data;
    }

    setAccountingLockDate(newDate);
    if (typeof setSystemConfig === 'function') {
      setSystemConfig((prev) => ({
        ...(prev || {}),
        accountingTax: { ...((prev && prev.accountingTax) || {}), lockDate: newDate },
      }));
    }
    logAuditEvent?.({
      action: 'LOCK_ACCOUNTING_PERIOD',
      action_name: 'Khóa sổ kỳ kế toán TT99',
      module: 'LedgersAndTax',
      module_name: 'Sổ Sách & Thuế',
      target_id: `LOCK-DATE-${newDate}`,
      target_name: `Ngày chốt sổ: ${newDate}`,
      old_value: { accounting_lock_date: oldDate },
      new_value: { accounting_lock_date: newDate },
      note: reason,
    });
    return { success: true, lock_date: newDate };
  };

  // --- 2. VAY NGÂN HÀNG (bank_loans) ---
  const addBankLoan = async (loanData) => {
    const { setBankLoans } = getCtx();
    if (isSupabaseMode()) {
      const created = await createBankLoanRemote({
        ...loanData,
        company_id: resolveCompanyId(),
        created_by: resolveUserId(),
      });
      setBankLoans((prev) => [created, ...(Array.isArray(prev) ? prev : [])]);
      return created;
    }
    const newLoan = {
      ...loanData,
      id: Date.now(),
      status: loanData.status || 'ACTIVE',
      created_at: new Date().toISOString(),
    };
    setBankLoans((prev) => [newLoan, ...(Array.isArray(prev) ? prev : [])]);
    return newLoan;
  };

  const updateBankLoan = async (loanId, updatedData) => {
    const { setBankLoans } = getCtx();
    if (isSupabaseMode()) {
      const updated = await updateBankLoanRemote(loanId, updatedData);
      setBankLoans((prev) => (Array.isArray(prev) ? prev : []).map((l) => (l.id === loanId ? updated : l)));
      return updated;
    }
    setBankLoans((prev) =>
      (Array.isArray(prev) ? prev : []).map((l) =>
        l.id === loanId ? { ...l, ...updatedData, updated_at: new Date().toISOString() } : l
      )
    );
    return null;
  };

  const deleteBankLoan = (loanId) => {
    const { setBankLoans } = getCtx();
    if (isSupabaseMode()) {
      throw new Error('Không cho phép xóa cứng khế ước vay ngân hàng trên Supabase. Hãy tất toán hoặc cập nhật trạng thái!');
    }
    setBankLoans((prev) => (Array.isArray(prev) ? prev : []).filter((l) => l.id !== loanId));
  };

  const settleBankLoan = async (loanId, targetBankAcc = '1121.VCB') => {
    const { bankLoans, setBankLoans, addManualJournalEntry } = getCtx();
    const loan = (Array.isArray(bankLoans) ? bankLoans : []).find((l) => l.id === loanId);
    if (!loan) return null;
    const today = getTodayVN();

    if (isSupabaseMode()) {
      const vRes = await postVoucherRpc({
        voucher_type: 'BN',
        voucher_date: today,
        description: `Tất toán khế ước nhận nợ ${loan.contract_no} - Gốc vay NH ${loan.bank_name}`,
        is_auto: true,
        source_module: 'BANK_LOAN_SETTLE',
        source_ref_id: String(loan.id),
        lines: [
          {
            description: `Tất toán gốc vay KUNN ${loan.contract_no}`,
            debit_account: loan.sub_account || '3411',
            credit_account: targetBankAcc,
            amount: Number(loan.principal_amount || 0),
          },
        ],
      });
      if (vRes.error) throw new Error(vRes.error);
      const updated = await updateBankLoanRemote(loanId, {
        status: 'SETTLED',
        settled_date: today,
        settled_amount: Number(loan.principal_amount || 0),
        settlement_voucher_id: vRes.data?.voucher_id || null,
      });
      setBankLoans((prev) => (Array.isArray(prev) ? prev : []).map((l) => (l.id === loanId ? updated : l)));
      await refreshAfterMutation();
      return vRes.data;
    }

    setBankLoans((prev) =>
      (Array.isArray(prev) ? prev : []).map((l) =>
        l.id === loanId ? { ...l, status: 'PAID', settled_date: today } : l
      )
    );
    return addManualJournalEntry({
      entry_date: today,
      voucher_no: `PKT-VAY-${Date.now().toString().slice(-4)}`,
      source_module: 'Hạn Mức Vay & Dòng Tiền (KUNN)',
      station_code: 'VP',
      description: `Tất toán khế ước nhận nợ ${loan.contract_no} - Gốc vay NH ${loan.bank_name}`,
      debit_account: '3411',
      credit_account: targetBankAcc,
      partner_id: loan.bank_name,
      partner_name: `Ngân hàng ${loan.bank_name}`,
      amount: loan.principal_amount,
    });
  };

  // --- 3. TSCĐ (fixed_assets) & CCDC (prepaid_tools) ---
  const addFixedAsset = async (payload) => {
    const { stations, fixedAssets, setFixedAssets } = getCtx();
    if (isSupabaseMode()) {
      const matchedSt = (stations || []).find(
        (s) => sameStationId(s.id, payload.station_id) || s.station_code === payload.station_code
      );
      const created = await createFixedAssetRemote(
        {
          ...payload,
          company_id: resolveCompanyId(),
          station_id: matchedSt?.id || null,
          start_date: payload.start_date || payload.put_in_use_date || getTodayVN(),
          created_by: resolveUserId(),
        },
        stations
      );
      setFixedAssets((prev) => [created, ...(Array.isArray(prev) ? prev : [])]);
      return created;
    }
    const original_cost = Math.round(Number(payload.original_cost || payload.total_value || 0));
    const useful_months = Math.max(1, Number(payload.useful_months || payload.total_months || 60));
    const monthly_amount = payload.monthly_amount ? Number(payload.monthly_amount) : Math.round(original_cost / useful_months);
    const stationCode = payload.station_id || payload.station_code || 'HSP-CH01';
    const newAsset = {
      id: payload.id || `fa-${Date.now()}`,
      code: payload.code || payload.asset_code || `TSCD-0${(fixedAssets || []).length + 1}`,
      asset_code: payload.code || payload.asset_code || `TSCD-0${(fixedAssets || []).length + 1}`,
      name: payload.name || payload.asset_name || 'Tài sản cố định mới',
      asset_name: payload.name || payload.asset_name || 'Tài sản cố định mới',
      category: 'FIXED_ASSET_211',
      station_id: stationCode,
      station_code: stationCode,
      station_name: (stations || []).find((s) => (s.code || s.station_code) === stationCode)?.station_name || (stationCode === 'VP' ? 'Khối Văn Phòng' : 'Trạm Xăng Dầu'),
      expense_account: payload.expense_account || (stationCode === 'VP' ? '642' : '641'),
      start_date: payload.start_date || payload.put_in_use_date || getTodayVN(),
      put_in_use_date: payload.start_date || payload.put_in_use_date || getTodayVN(),
      original_cost,
      useful_months,
      monthly_amount,
      opening_accumulated: Math.round(Number(payload.opening_accumulated || payload.accumulated_depreciation || 0)),
      accumulated_depreciation: Math.round(Number(payload.opening_accumulated || payload.accumulated_depreciation || 0)),
      posted_months: Array.isArray(payload.posted_months) ? payload.posted_months : [],
      source_invoice_id: payload.source_invoice_id || '',
      status: payload.status || 'ACTIVE',
    };
    setFixedAssets((prev) => [newAsset, ...(Array.isArray(prev) ? prev : [])]);
    return newAsset;
  };

  const updateFixedAsset = async (id, updates) => {
    const { stations, setFixedAssets } = getCtx();
    if (isSupabaseMode()) {
      const updated = await updateFixedAssetRemote(id, updates, stations);
      setFixedAssets((prev) => (Array.isArray(prev) ? prev : []).map((a) => (a.id === id ? updated : a)));
      return updated;
    }
    setFixedAssets((prev) =>
      (Array.isArray(prev) ? prev : []).map((a) => {
        if (a.id === id || a.code === id || a.asset_code === id) {
          const merged = { ...a, ...updates };
          if (updates.name && !updates.asset_name) merged.asset_name = updates.name;
          if (updates.code && !updates.asset_code) merged.asset_code = updates.code;
          if (updates.station_id && !updates.station_code) merged.station_code = updates.station_id;
          if (updates.original_cost || updates.useful_months) {
            merged.monthly_amount = Math.round(Number(merged.original_cost || 0) / Math.max(1, Number(merged.useful_months || 1)));
          }
          return merged;
        }
        return a;
      })
    );
    return null;
  };

  const disposeFixedAsset = async (id) => updateFixedAsset(id, { status: 'DISPOSED' });

  const transferAssetStation = async (assetId, newStationCode) => {
    const { stations, setFixedAssets } = getCtx();
    const stObj = (stations || []).find((s) => s.station_code === newStationCode || sameStationId(s.id, newStationCode));
    if (isSupabaseMode()) {
      return updateFixedAsset(assetId, {
        station_id: stObj?.id || null,
        expense_account: stObj ? '6414' : '6424',
      });
    }
    setFixedAssets((prev) =>
      (Array.isArray(prev) ? prev : []).map((a) =>
        a.id === assetId
          ? {
              ...a,
              station_code: newStationCode,
              station_id: newStationCode,
              station_name: stObj ? stObj.station_name : 'Khối Văn Phòng',
              expense_account: newStationCode === 'VP' ? '642' : '641',
            }
          : a
      )
    );
    return null;
  };

  const addPrepaidTool = async (payload) => {
    const { stations, prepaidTools, setPrepaidTools } = getCtx();
    const resolvedAllocated = Math.round(
      Number(payload.allocated_amount ?? payload.allocated_value ?? payload.opening_accumulated ?? 0)
    );
    if (isSupabaseMode()) {
      const matchedSt = (stations || []).find(
        (s) => sameStationId(s.id, payload.station_id) || s.station_code === payload.station_code
      );
      const created = await createPrepaidToolRemote(
        {
          ...payload,
          allocated_amount: resolvedAllocated,
          opening_accumulated: resolvedAllocated,
          company_id: resolveCompanyId(),
          station_id: matchedSt?.id || null,
          start_date: payload.start_date || payload.issue_date || getTodayVN(),
          created_by: resolveUserId(),
        },
        stations
      );
      setPrepaidTools((prev) => [created, ...(Array.isArray(prev) ? prev : [])]);
      return created;
    }
    const original_cost = Math.round(Number(payload.original_cost || payload.total_value || 0));
    const useful_months = Math.max(1, Number(payload.useful_months || payload.total_months || 12));
    const clampedAllocated = Math.min(original_cost, Math.max(0, resolvedAllocated));
    const remaining_amount = Math.max(0, original_cost - clampedAllocated);
    const baseMonthly = payload.monthly_amount ? Number(payload.monthly_amount) : Math.round(original_cost / useful_months);
    const monthly_amount = remaining_amount <= 0 && original_cost > 0 ? 0 : Math.min(remaining_amount, baseMonthly);
    const stationCode = payload.station_id || payload.station_code || 'HSP-CH01';
    const newTool = {
      id: payload.id || `cc-${Date.now()}`,
      code: payload.code || payload.tool_code || `CCDC-0${(prepaidTools || []).length + 1}`,
      tool_code: payload.code || payload.tool_code || `CCDC-0${(prepaidTools || []).length + 1}`,
      name: payload.name || payload.tool_name || 'CCDC / Chi phí trả trước mới',
      tool_name: payload.name || payload.tool_name || 'CCDC / Chi phí trả trước mới',
      category: 'PREPAID_242',
      station_id: stationCode,
      station_code: stationCode,
      expense_account: payload.expense_account || (stationCode === 'VP' ? '642' : '641'),
      start_date: payload.start_date || payload.issue_date || getTodayVN(),
      issue_date: payload.start_date || payload.issue_date || getTodayVN(),
      original_cost,
      total_value: original_cost,
      useful_months,
      total_months: useful_months,
      monthly_amount,
      allocated_amount: clampedAllocated,
      allocated_value: clampedAllocated,
      opening_accumulated: clampedAllocated,
      remaining_amount,
      allocated_months:
        remaining_amount <= 0 && original_cost > 0
          ? useful_months
          : Math.min(useful_months, Math.round(clampedAllocated / Math.max(1, baseMonthly))),
      posted_months: Array.isArray(payload.posted_months) ? payload.posted_months : [],
      source_invoice_id: payload.source_invoice_id || '',
      status: payload.status || (remaining_amount <= 0 && original_cost > 0 ? 'FULLY_ALLOCATED' : 'ACTIVE'),
    };
    setPrepaidTools((prev) => [newTool, ...(Array.isArray(prev) ? prev : [])]);
    return newTool;
  };

  const updatePrepaidTool = async (id, updates) => {
    const { stations, setPrepaidTools } = getCtx();
    if (isSupabaseMode()) {
      const updated = await updatePrepaidToolRemote(id, updates, stations);
      setPrepaidTools((prev) => (Array.isArray(prev) ? prev : []).map((c) => (c.id === id ? updated : c)));
      return updated;
    }
    setPrepaidTools((prev) =>
      (Array.isArray(prev) ? prev : []).map((c) => {
        if (c.id === id || c.code === id || c.tool_code === id) {
          const merged = { ...c, ...updates };
          if (updates.name && !updates.tool_name) merged.tool_name = updates.name;
          if (updates.code && !updates.tool_code) merged.tool_code = updates.code;
          if (updates.station_id && !updates.station_code) merged.station_code = updates.station_id;
          if (updates.original_cost || updates.useful_months) {
            const cost = Number(merged.original_cost || merged.total_value || 0);
            const months = Math.max(1, Number(merged.useful_months || merged.total_months || 1));
            merged.monthly_amount = Math.round(cost / months);
          }
          return merged;
        }
        return c;
      })
    );
    return null;
  };

  const disposePrepaidTool = async (id) => updatePrepaidTool(id, { status: 'DISPOSED' });

  const runMonthlyDepreciationAndAllocation = async (periodMonth = '2026-11') => {
    const { fixedAssets, prepaidTools, stations, setManualJournalEntries } = getCtx();
    const voucherPrefix = `KH-PB-${periodMonth.replace('-', '')}`;
    const entryDate = getLastDayOfMonth(periodMonth);
    const depByKey = {};
    const allocByKey = {};

    (fixedAssets || []).forEach((a) => {
      if (a.status && a.status !== 'ACTIVE') return;
      const remaining = Math.max(0, Number(a.original_cost || 0) - Number(a.accumulated_depreciation || 0));
      if (remaining <= 0) return;
      const monthly = Math.min(remaining, Math.round(Number(a.original_cost || 0) / Math.max(1, Number(a.useful_months || a.useful_life_months || 60))));
      if (monthly <= 0) return;
      const accumAcc =
        a.accum_depr_account ||
        (String(a.account_code || '').startsWith('213') || /vô hình|vo hinh|213/i.test(a.asset_name || '')
          ? '2143'
          : '2141');
      const key = `${a.station_id || ''}__${a.station_code || 'VP'}__${a.expense_account || '6424'}__${accumAcc}`;
      depByKey[key] = (depByKey[key] || 0) + monthly;
    });

    (prepaidTools || []).forEach((c) => {
      if (c.status && c.status !== 'ACTIVE') return;
      const cost = Number(c.original_cost || c.total_value || 0);
      const months = Math.max(1, Number(c.allocation_months || c.useful_months || c.total_months || 12));
      const allocated = Number(c.allocated_amount ?? c.allocated_value ?? c.opening_accumulated ?? 0);
      const remaining = Math.max(0, cost - allocated);
      if (remaining <= 0) return;
      const monthly = Math.min(remaining, Math.round(cost / months));
      if (monthly <= 0) return;
      const key = `${c.station_id || ''}__${c.station_code || 'VP'}__${c.expense_account || '6423'}`;
      allocByKey[key] = (allocByKey[key] || 0) + monthly;
    });

    const totalDep = Object.values(depByKey).reduce((s, v) => s + v, 0);
    const totalAlloc = Object.values(allocByKey).reduce((s, v) => s + v, 0);

    if (isSupabaseMode()) {
      const lines = [];
      const stSet = new Set((stations || []).map((s) => String(s.id)));
      Object.entries(depByKey).forEach(([key, amt]) => {
        if (amt <= 0) return;
        const [stId, stCode, expAcc, accumAcc = '2141'] = key.split('__');
        lines.push({
          description: `Trích khấu hao TSCĐ tháng ${periodMonth} (${stCode})`,
          debit_account: expAcc,
          credit_account: accumAcc,
          amount: amt,
          station_id: stId && stSet.has(stId) ? stId : null,
        });
      });
      Object.entries(allocByKey).forEach(([key, amt]) => {
        if (amt <= 0) return;
        const [stId, stCode, expAcc] = key.split('__');
        lines.push({
          description: `Phân bổ CCDC & Chi phí trả trước tháng ${periodMonth} (${stCode})`,
          debit_account: expAcc,
          credit_account: '242',
          amount: amt,
          station_id: stId && stSet.has(stId) ? stId : null,
        });
      });
      if (lines.length === 0) return { totalDep: 0, totalAlloc: 0, count: 0 };
      const vRes = await postVoucherRpc({
        voucher_type: 'KHC',
        voucher_date: entryDate,
        description: `Trích khấu hao TSCĐ & phân bổ CCDC kỳ ${periodMonth}`,
        is_auto: true,
        source_module: 'DEPRECIATION_ALLOCATION',
        idempotency_key: `kh-pb:${resolveCompanyId()}:${periodMonth}`,
        lines,
      });
      if (vRes.error) throw new Error(vRes.error);
      await refreshAfterMutation();
      return { totalDep, totalAlloc, count: lines.length, voucher: vRes.data };
    }

    const generated = [];
    Object.entries(depByKey).forEach(([key, amt], idx) => {
      if (amt <= 0) return;
      const [, stCode, expAcc] = key.split('__');
      generated.push({
        id: `kh-${periodMonth}-${stCode}-${idx}`,
        entry_date: entryDate,
        voucher_no: `${voucherPrefix}-TS${idx + 1}`,
        source_module: 'Khấu hao TSCĐ (S09-DN)',
        station_code: stCode,
        description: `Trích khấu hao TSCĐ tháng ${periodMonth} tại đơn vị ${stCode}`,
        debit_account: expAcc,
        credit_account: '2141',
        amount: amt,
        is_auto: false,
      });
    });
    Object.entries(allocByKey).forEach(([key, amt], idx) => {
      if (amt <= 0) return;
      const [, stCode, expAcc] = key.split('__');
      generated.push({
        id: `pb-${periodMonth}-${stCode}-${idx}`,
        entry_date: entryDate,
        voucher_no: `${voucherPrefix}-CC${idx + 1}`,
        source_module: 'Phân bổ CCDC (TK 242)',
        station_code: stCode,
        description: `Phân bổ CCDC & Chi phí trả trước tháng ${periodMonth} tại ${stCode}`,
        debit_account: expAcc,
        credit_account: '242',
        amount: amt,
        is_auto: false,
      });
    });
    setManualJournalEntries((prev) => [...generated, ...(Array.isArray(prev) ? prev : []).filter((e) => !(e.voucher_no || '').startsWith(voucherPrefix))]);
    return { totalDep, totalAlloc, count: generated.length };
  };

  // --- 4. ĐỐI CHIẾU 3 CHIỀU EGAS - M16 - HĐĐT ---
  const saveDailyReconciliation = async (reconcileData, user) => {
    const { isPeriodLocked, setDailyReconciliations, stations, logAuditEvent } = getCtx();
    const reconDate = reconcileData?.recon_date || reconcileData?.date;
    if (!reconcileData || !reconDate) throw new Error('Dữ liệu đối chiếu không hợp lệ');
    if (isPeriodLocked(reconDate)) throw new Error(`Kỳ ngày ${reconDate} đã bị khóa sổ kế toán.`);

    if (isSupabaseMode()) {
      const saved = await upsertDailyReconciliationRemote(
        {
          ...reconcileData,
          company_id: resolveCompanyId(),
          recon_date: reconDate,
          reconciled_by: user?.id || resolveUserId(),
        },
        stations
      );
      setDailyReconciliations((prev) => {
        const list = (Array.isArray(prev) ? prev : []).filter((r) => r.id !== saved.id);
        return [saved, ...list];
      });
      return saved;
    }

    setDailyReconciliations((prev) => {
      const list = Array.isArray(prev) ? [...prev] : [];
      const existingIdx = list.findIndex(
        (r) => r.id === reconcileData.id || (r.date === reconDate && sameStationId(r.station_id, reconcileData.station_id))
      );
      if (existingIdx >= 0) {
        if (list[existingIdx].doc_status === 'POSTED' && reconcileData.doc_status !== 'DRAFT') {
          throw new Error('Bảng đối chiếu ngày này đã chốt ghi sổ (POSTED). Không thể sửa trực tiếp!');
        }
        list[existingIdx] = { ...list[existingIdx], ...reconcileData, updated_at: new Date().toISOString() };
      } else {
        list.unshift({
          id: reconcileData.id || `REC-CH0${reconcileData.station_id || 1}-${reconDate.replace(/-/g, '')}`,
          doc_status: 'DRAFT',
          status: 'DRAFT',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...reconcileData,
        });
      }
      return list;
    });
    logAuditEvent?.({
      action_type: 'UPDATE',
      entity_name: 'dailyReconciliations',
      record_id: reconcileData.id || reconDate,
      user_name: user?.name || user?.email || 'Người dùng',
      user_role: user?.role_code || 'STAFF',
      details: `Lưu bảng đối chiếu EGAS/HĐĐT ngày ${reconDate} Trạm ${reconcileData.station_code || reconcileData.station_id}`,
    });
    return reconcileData;
  };

  const postDailyReconciliation = async (reconcileId, journalPayload = {}, user) => {
    const {
      dailyReconciliations,
      salesInvoices,
      safeSystemConfig,
      isPeriodLocked,
      setManualJournalEntries,
      setDailyReconciliations,
      stations,
      logAuditEvent,
    } = getCtx();
    const rec = (Array.isArray(dailyReconciliations) ? dailyReconciliations : []).find((r) => r.id === reconcileId);
    if (!rec) throw new Error('Không tìm thấy bản ghi đối chiếu cần chốt');
    const role = user?.role_code || getCtx().userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
      throw new Error('Chỉ Giám đốc hoặc Kế toán mới có quyền Chốt đối chiếu & Sinh bút toán TT99!');
    }
    const reconDate = rec.recon_date || rec.date;
    if (isPeriodLocked(reconDate)) {
      throw new Error(`Ngày ${reconDate} đã bị khóa sổ kế toán (lockDate). Không thể ghi sổ!`);
    }

    if (isSupabaseMode()) {
      const closed = await upsertDailyReconciliationRemote(
        { ...rec, company_id: resolveCompanyId(), recon_date: reconDate, status: 'CLOSED', reconciled_by: user?.id || resolveUserId() },
        stations
      );
      setDailyReconciliations((prev) => (Array.isArray(prev) ? prev : []).map((r) => (r.id === reconcileId ? closed : r)));
      return { success: true, reconciliation: closed };
    }

    const voucherNo = `PKT-DC-${rec.station_code || `CH0${rec.station_id}`}-${reconDate.replace(/-/g, '')}`;
    const stationCode = rec.station_code || `HSP-CH0${rec.station_id}`;
    const cfg = safeSystemConfig?.accountingTax?.egasReconcileConfig || {};
    const maxCashDiff = Number(cfg.maxCashDiffPerDay ?? 20000);
    const autoTagB4 = Boolean(cfg.autoTagB4NonDeductible ?? true);
    const egasInvs = Array.isArray(rec.egas_invoices) ? rec.egas_invoices : [];
    const m16Sum = rec.m16_summary || {};
    const totalPreTax = egasInvs.reduce((s, i) => s + Number(i.pre_tax_amount || 0), 0);
    const totalVat = egasInvs.reduce((s, i) => s + Number(i.vat_amount || 0), 0);
    const totalRetailInv = egasInvs.reduce((s, i) => s + Number(i.retail_part || 0), 0);
    const totalB2bInv = egasInvs.reduce((s, i) => s + Number(i.b2b_part || 0), 0);
    const m16Cash = Number(m16Sum.cash_collected || 0);
    const m16Qr = Number(m16Sum.bank_transfer_amount || 0);
    const m16Pos = Number(m16Sum.pos_amount || m16Sum.pos_card_collected || 0);
    const cashDiff = m16Cash + m16Qr + m16Pos - totalRetailInv;
    const entries = [];
    const hasPostedMInvoice = (Array.isArray(salesInvoices) ? salesInvoices : []).some(
      (inv) => inv.invoice_date === reconDate && sameStationId(inv.station_id, rec.station_id) && inv.posted_to_ledger === true
    );
    const pushJe = (suffix, dr, cr, amt, desc, extra = {}) => {
      if (amt <= 0) return;
      entries.push({
        id: `je-dc-${suffix}-${rec.id}`,
        entry_date: reconDate,
        voucher_no: voucherNo,
        source_module: 'Đối chiếu EGAS & HĐĐT',
        station_code: stationCode,
        description: desc,
        debit_account: dr,
        credit_account: cr,
        amount: amt,
        is_tax_valid: true,
        rounding_diff: 0,
        doc_status: 'POSTED',
        is_auto: true,
        ...extra,
      });
    };
    if (!hasPostedMInvoice) {
      pushJe('rev-ret', '131-KL', '5111', totalPreTax > 0 && totalVat === 0 ? totalRetailInv : Math.max(0, totalRetailInv - Math.round(totalVat * (totalRetailInv / (totalRetailInv + totalB2bInv || 1)))), `Doanh thu bán lẻ xăng dầu theo HĐĐT EGAS ngày ${reconDate} (${stationCode})`, { partner_id: 'KH-LE', partner_name: 'Khách lẻ đối chiếu EGAS' });
      pushJe('rev-b2b', '131', '5111', Math.max(0, totalB2bInv - Math.round(totalVat * (totalB2bInv / (totalRetailInv + totalB2bInv || 1)))), `Doanh thu bán buôn khách hàng hợp đồng B2B HĐĐT ngày ${reconDate} (${stationCode})`, { partner_id: 'KH-B2B', partner_name: 'Khách hàng Hợp đồng B2B' });
      pushJe('vat', '131-KL', '33311', totalVat, `Thuế GTGT đầu ra theo HĐĐT EGAS ngày ${reconDate} (${stationCode})`, { partner_id: 'THUE-GTGT', partner_name: 'Cơ quan thuế' });
    }
    pushJe('cash', '1111', '131-KL', m16Cash, `Tiền mặt bán lẻ thực thu theo sổ quỹ M16 ngày ${reconDate} (${stationCode})`, { partner_id: 'KHO-TIEN-MAT', partner_name: `Két trạm ${stationCode}` });
    pushJe('qr', '1121', '131-KL', m16Qr, `Tiền khách quét QR chuyển khoản trực tiếp theo M16 ngày ${reconDate} (${stationCode})`, { partner_id: 'NGAN-HANG', partner_name: 'Tiền gửi ngân hàng' });
    pushJe('pos', '131-POS', '131-KL', m16Pos, `Tiền quẹt thẻ POS tại trạm (chờ quyết toán T+1) theo M16 ngày ${reconDate} (${stationCode})`, { partner_id: 'NGAN-HANG-POS', partner_name: 'Quẹt thẻ POS trạm' });
    if (cashDiff > 0) {
      pushJe('diff-711', '131-KL', '711', cashDiff, `Thu nhập khác do thừa tiền lẻ làm tròn đối chiếu EGAS/HĐĐT ngày ${reconDate} (${stationCode})`, { rounding_diff: cashDiff });
    } else if (cashDiff < 0) {
      const absDiff = Math.abs(cashDiff);
      if (absDiff <= maxCashDiff) {
        pushJe('diff-811', '811', '131-KL', absDiff, `Chi phí khác do sai số làm tròn tiền lẻ trong định mức ngày ${reconDate} (${stationCode}) [Chỉ tiêu B4]`, { is_tax_valid: !autoTagB4, tax_non_deductible: autoTagB4, rounding_diff: -absDiff });
      } else {
        pushJe('diff-1381', '1381', '131-KL', absDiff, `Tài sản thiếu chờ xử lý do hụt tiền bán ca vượt định mức ngày ${reconDate} (${stationCode})`, { partner_name: `Chờ CHT ${stationCode} bồi thường`, rounding_diff: -absDiff });
      }
    }
    setManualJournalEntries((prev) => [...entries, ...(Array.isArray(prev) ? prev.filter((e) => e.voucher_no !== voucherNo) : [])]);
    setDailyReconciliations((prev) =>
      (Array.isArray(prev) ? prev : []).map((r) =>
        r.id === reconcileId ? { ...r, doc_status: 'POSTED', status: 'POSTED', lockedBy: user?.name || user?.email || 'Kế toán trưởng', lockedAt: new Date().toISOString(), journal_entry_id: voucherNo, updated_at: new Date().toISOString() } : r
      )
    );
    logAuditEvent?.({ action_type: 'POST', entity_name: 'dailyReconciliations', record_id: reconcileId, user_name: user?.name || user?.email || 'Kế toán', user_role: role, details: `Chốt đối chiếu & Sinh bút toán TT99 (${voucherNo}) cho ngày ${reconDate} ${stationCode}` });
    return { success: true, voucherNo, entriesCount: entries.length };
  };

  const unlockDailyReconciliation = async (reconcileId, reason, user) => {
    const { dailyReconciliations, isPeriodLocked, setManualJournalEntries, setDailyReconciliations, stations, logAuditEvent } = getCtx();
    const role = user?.role_code || getCtx().userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Mở khóa đối chiếu!' };
    if (!reason || reason.trim().length < 5) return { success: false, message: 'Vui lòng nhập lý do mở khóa chi tiết (tối thiểu 5 ký tự)!' };
    const rec = (Array.isArray(dailyReconciliations) ? dailyReconciliations : []).find((r) => r.id === reconcileId);
    if (!rec) return { success: false, message: 'Không tìm thấy chứng từ đối chiếu' };
    const reconDate = rec.recon_date || rec.date;
    if (isPeriodLocked(reconDate)) return { success: false, message: `Kỳ ngày ${reconDate} đã bị khóa sổ (lockDate). Không thể mở khóa!` };

    if (isSupabaseMode()) {
      const opened = await upsertDailyReconciliationRemote(
        { ...rec, company_id: resolveCompanyId(), recon_date: reconDate, status: 'OPEN', note: `${rec.note || ''} [Mở khóa: ${reason.trim()}]`.trim(), reconciled_by: user?.id || resolveUserId() },
        stations
      );
      setDailyReconciliations((prev) => (Array.isArray(prev) ? prev : []).map((r) => (r.id === reconcileId ? opened : r)));
      return { success: true };
    }

    const voucherNo = rec.journal_entry_id || `PKT-DC-${rec.station_code || `CH0${rec.station_id}`}-${reconDate.replace(/-/g, '')}`;
    setManualJournalEntries((prev) => (Array.isArray(prev) ? prev : []).filter((e) => e.voucher_no !== voucherNo && !e.id?.includes(rec.id)));
    setDailyReconciliations((prev) =>
      (Array.isArray(prev) ? prev : []).map((r) =>
        r.id === reconcileId ? { ...r, doc_status: 'DRAFT', status: 'DRAFT', lockedBy: '', lockedAt: '', journal_entry_id: null, unlock_reason: reason.trim(), unlocked_by: user?.name || user?.email, unlocked_at: new Date().toISOString(), updated_at: new Date().toISOString() } : r
      )
    );
    logAuditEvent?.({ action_type: 'UNLOCK', entity_name: 'dailyReconciliations', record_id: reconcileId, user_name: user?.name || user?.email || 'Kế toán', user_role: role, details: `Mở khóa bảng đối chiếu ngày ${reconDate} ${rec.station_code}. Lý do: ${reason.trim()}` });
    return { success: true };
  };

  // --- 5. HÓA ĐƠN MUA VÀO & BÁN RA ---
  const addPurchaseInvoice = async (invData, user) => {
    const { purchaseInvoices, setPurchaseInvoices, generateVoucherNo, setManualJournalEntries, upsertPartnerByTaxCode, logAuditEvent } = getCtx();
    if (isSupabaseMode()) {
      const rpcRes = await postPurchaseFromGdt({
        gdt_invoice_id: invData.gdt_invoice_id || null,
        station_id: invData.station_id && invData.station_id !== 'ALL' ? invData.station_id : null,
        supplier_id: invData.supplier_id || null,
        invoice_no: invData.invoice_no,
        invoice_serial: invData.serial || invData.invoice_serial,
        invoice_form: invData.invoice_form || '1',
        invoice_date: invData.invoice_date || getTodayVN(),
        seller_tax_code: invData.seller_tax_code || null,
        seller_name: invData.seller_name || null,
        subtotal_amount: Number(invData.subtotal_amount ?? invData.pre_tax_amount ?? 0),
        env_tax_amount: Number(invData.env_tax_amount ?? 0),
        vat_amount: Number(invData.vat_amount ?? 0),
        total_amount: Number(invData.total_amount ?? 0),
        vat_group: Number(invData.vat_group || (invData.vat_deductible === false ? 2 : 1)),
        is_cit_deductible: invData.is_cit_deductible !== undefined ? Boolean(invData.is_cit_deductible) : !invData.tax_non_deductible_b4,
        tax_exclusion_reason: invData.tax_exclusion_reason || null,
        posting_mode: invData.posting_mode || (String(invData.debit_account || '').startsWith('156') ? 'INVENTORY_STOCK' : 'SERVICE_EXPENSE'),
        debit_account: invData.debit_account || '641',
        credit_account: invData.payment_account || invData.credit_account || '331',
        description: invData.description || '',
        tank_allocations: invData.tank_allocations || [],
        attachment_path: invData.attachment_path || null,
        idempotency_key: invData.idempotency_key || null,
      });
      await refreshAfterMutation();
      return { success: true, invoice: rpcRes };
    }

    const uniqueKey = `${invData.seller_tax_code || ''}_${invData.serial || ''}_${invData.invoice_no || ''}`.trim();
    if ((purchaseInvoices || []).find((p) => p.unique_key === uniqueKey)) {
      return { success: false, message: `Hóa đơn này đã tồn tại trong hệ thống (MST: ${invData.seller_tax_code}, Ký hiệu: ${invData.serial}, Số: ${invData.invoice_no})!` };
    }
    const preTax = Number(invData.pre_tax_amount || 0);
    const vatRate = Number(invData.vat_rate !== undefined ? invData.vat_rate : 10);
    const vatAmount = Number(invData.vat_amount !== undefined ? invData.vat_amount : Math.round(preTax * (vatRate / 100)));
    const totalAmount = Number(invData.total_amount || preTax + vatAmount);
    const newInv = {
      id: `pinv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      unique_key: uniqueKey,
      serial: invData.serial || '',
      invoice_no: invData.invoice_no || '',
      invoice_date: invData.invoice_date || getTodayVN(),
      station_id: invData.station_id || 'ALL',
      station_code: invData.station_code || 'VP',
      seller_name: invData.seller_name || '',
      seller_tax_code: invData.seller_tax_code || '',
      seller_address: invData.seller_address || '',
      supplier_id: invData.supplier_id || null,
      expense_type: invData.expense_type || 'OPERATING_641',
      debit_account: invData.debit_account || '641',
      description: invData.description || '',
      pre_tax_amount: preTax,
      vat_rate: vatRate,
      vat_amount: vatAmount,
      total_amount: totalAmount,
      payment_status: invData.payment_status || 'UNPAID_331',
      payment_account: invData.payment_account || (invData.payment_status === 'PAID_BANK' ? '1121.VCB' : invData.payment_status?.startsWith('PAID_CASH') ? '1111-VP' : '331'),
      vat_deductible: invData.vat_deductible !== undefined ? Boolean(invData.vat_deductible) : true,
      tax_non_deductible_b4: Boolean(invData.tax_non_deductible_b4),
      attached_xml_name: invData.attached_xml_name || '',
      attached_image_url: invData.attached_image_url || '',
      voucher_no: null,
      journal_entry_id: null,
      doc_status: invData.autoPost ? 'POSTED' : 'DRAFT',
      created_by: user?.name || 'Kế toán',
      created_at: new Date().toISOString(),
    };
    if (invData.autoPost && typeof generateVoucherNo === 'function') {
      const isAdj = Boolean(invData.is_adjustment_decrease || invData.isAdjustmentDecrease);
      const vType = isAdj ? 'NVK' : newInv.payment_status === 'PAID_BANK' ? 'BN' : newInv.payment_status?.startsWith('PAID_CASH') ? 'PC' : 'NVK';
      const vNo = generateVoucherNo(vType, newInv.invoice_date);
      const payAcc = newInv.payment_account || '331';
      const baseJeId = `je-pinv-${newInv.id}`;
      const autoEntries = newInv.vat_deductible
        ? [
            { id: `${baseJeId}-pre`, entry_date: newInv.invoice_date, voucher_no: vNo, source_module: 'PURCHASE_INVOICE', source_ref_id: newInv.id, station_code: newInv.station_code || 'VP', description: `${newInv.description || 'Chi phí đầu vào'} (HĐ ${newInv.serial}/${newInv.invoice_no} - ${newInv.seller_name})`, debit_account: isAdj ? payAcc : newInv.debit_account || '641', credit_account: isAdj ? newInv.debit_account || '1561' : payAcc, amount: preTax, partner_id: newInv.seller_tax_code, partner_name: newInv.seller_name, tax_non_deductible: Boolean(newInv.tax_non_deductible_b4), is_auto: true, doc_status: 'POSTED', created_by: user?.name || 'Kế toán', created_at: new Date().toISOString() },
            ...(vatAmount > 0 ? [{ id: `${baseJeId}-vat`, entry_date: newInv.invoice_date, voucher_no: vNo, source_module: 'PURCHASE_INVOICE', source_ref_id: newInv.id, station_code: newInv.station_code || 'VP', description: `Thuế GTGT khấu trừ HĐ ${newInv.serial}/${newInv.invoice_no} - ${newInv.seller_name}`, debit_account: isAdj ? payAcc : '1331', credit_account: isAdj ? '1331' : payAcc, amount: vatAmount, partner_id: newInv.seller_tax_code, partner_name: newInv.seller_name, tax_non_deductible: false, is_auto: true, doc_status: 'POSTED', created_by: user?.name || 'Kế toán', created_at: new Date().toISOString() }] : []),
          ]
        : [{ id: `${baseJeId}-total`, entry_date: newInv.invoice_date, voucher_no: vNo, source_module: 'PURCHASE_INVOICE', source_ref_id: newInv.id, station_code: newInv.station_code || 'VP', description: `${newInv.description || 'Chi phí không KT VAT'} (HĐ ${newInv.serial}/${newInv.invoice_no})`, debit_account: newInv.debit_account || '641', credit_account: payAcc, amount: totalAmount, partner_id: newInv.seller_tax_code, partner_name: newInv.seller_name, tax_non_deductible: Boolean(newInv.tax_non_deductible_b4), is_auto: true, doc_status: 'POSTED', created_by: user?.name || 'Kế toán', created_at: new Date().toISOString() }];
      newInv.voucher_no = vNo;
      newInv.journal_entry_id = `${baseJeId}-pre`;
      setManualJournalEntries((prev) => [...autoEntries, ...(Array.isArray(prev) ? prev : [])]);
    }
    if (newInv.seller_tax_code && typeof upsertPartnerByTaxCode === 'function') {
      upsertPartnerByTaxCode({ tax_code: newInv.seller_tax_code, name: newInv.seller_name || 'Nhà cung cấp XML', address: newInv.seller_address || '', is_supplier: true }, 'SUPPLIER');
    }
    setPurchaseInvoices((prev) => [newInv, ...(Array.isArray(prev) ? prev : [])]);
    logAuditEvent?.({ action: 'ADD_PURCHASE_INVOICE', action_name: 'Thêm hóa đơn đầu vào / chi phí ngoài', module: 'LedgersAndTax', module_name: 'Hóa đơn Đầu vào', target_id: newInv.unique_key, target_name: `${newInv.invoice_no} - ${newInv.seller_name}`, new_value: newInv, note: `Nhập hóa đơn đầu vào ${newInv.serial}/${newInv.invoice_no}` });
    return { success: true, invoice: newInv };
  };

  const updatePurchaseInvoice = async (id, payload) => {
    const { purchaseInvoices, isPeriodLocked, setPurchaseInvoices, logAuditEvent } = getCtx();
    const inv = (purchaseInvoices || []).find((p) => p.id === id);
    if (!inv) return { success: false, message: 'Không tìm thấy hóa đơn!' };
    if (inv.doc_status === 'POSTED') return { success: false, message: 'Hóa đơn đã ghi sổ TT99. Vui lòng mở khóa trước khi chỉnh sửa!' };
    if (isPeriodLocked(payload.invoice_date || inv.invoice_date)) return { success: false, message: 'Kỳ kế toán của hóa đơn đã bị khóa sổ!' };
    if (isSupabaseMode()) {
      const dbRes = await updatePurchaseInvoiceDbRemote({ invoiceId: id, payload });
      if (dbRes?.error) return { success: false, message: `Lỗi cập nhật Supabase: ${dbRes.error}` };
    }
    setPurchaseInvoices((prev) => (prev || []).map((p) => (p.id === id ? { ...p, ...payload, updated_at: new Date().toISOString() } : p)));
    logAuditEvent?.({ action: 'UPDATE_PURCHASE_INVOICE', action_name: 'Sửa thông tin hóa đơn đầu vào', module: 'LedgersAndTax', module_name: 'Hóa đơn Đầu vào', target_id: inv.invoice_no, target_name: inv.seller_name, old_value: inv, new_value: payload });
    return { success: true };
  };

  const deletePurchaseInvoice = (id, reason = 'Xóa hóa đơn mua vào') => {
    const { purchaseInvoices, isPeriodLocked, setPurchaseInvoices, logAuditEvent } = getCtx();
    if (isSupabaseMode()) {
      return { success: false, message: 'Chế độ Supabase cấm xóa cứng hóa đơn. Hãy lập bút toán đảo qua reverse_voucher_rpc!' };
    }
    const inv = (purchaseInvoices || []).find((p) => p.id === id);
    if (!inv) return { success: false, message: 'Không tìm thấy hóa đơn!' };
    if (inv.doc_status === 'POSTED') return { success: false, message: 'Hóa đơn đã ghi sổ TT99. Vui lòng mở khóa trước khi xóa!' };
    if (isPeriodLocked(inv.invoice_date)) return { success: false, message: 'Kỳ kế toán của hóa đơn đã bị khóa sổ!' };
    setPurchaseInvoices((prev) => (prev || []).filter((p) => p.id !== id));
    logAuditEvent?.({ action: 'DELETE_PURCHASE_INVOICE', action_name: 'Xóa hóa đơn đầu vào', module: 'LedgersAndTax', module_name: 'Hóa đơn Đầu vào', target_id: inv.invoice_no, target_name: inv.seller_name, note: reason });
    return { success: true };
  };

  const postPurchaseInvoiceToLedger = async (invoiceId, user) => {
    const { purchaseInvoices, safeSystemConfig, generateVoucherNo, setManualJournalEntries, saveVoucherToVault, setPurchaseInvoices, logAuditEvent, numberToVietnameseWords } = getCtx();
    const role = user?.role_code || getCtx().userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán trưởng mới có quyền ghi sổ TT99!' };

    if (isSupabaseMode()) {
      const inv = (purchaseInvoices || []).find((p) => p.id === invoiceId);
      if (!inv) return { success: false, message: 'Không tìm thấy hóa đơn cần ghi sổ!' };
      if (inv.voucher_id) return { success: false, message: 'Hóa đơn này đã có chứng từ sổ cái!' };
      const res = await postPurchaseFromGdt({
        gdt_invoice_id: inv.gdt_invoice_id || null,
        station_id: inv.station_id || null,
        supplier_id: inv.supplier_id || null,
        invoice_no: inv.invoice_no,
        invoice_serial: inv.invoice_serial || inv.serial,
        invoice_date: inv.invoice_date,
        subtotal_amount: Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0),
        env_tax_amount: Number(inv.env_tax_amount ?? 0),
        vat_amount: Number(inv.vat_amount ?? 0),
        total_amount: Number(inv.total_amount ?? 0),
        vat_group: Number(inv.vat_group || 1),
        is_cit_deductible: inv.is_cit_deductible !== false,
        posting_mode: inv.posting_mode || 'SERVICE_EXPENSE',
      });
      await refreshAfterMutation();
      return { success: true, voucherNo: res?.voucher_no, data: res };
    }

    const inv = (purchaseInvoices || []).find((p) => p.id === invoiceId);
    const nonCashThreshold = Number(safeSystemConfig?.accountingTax?.nonCashPaymentThreshold ?? 5000000);
    const postCheck = validatePurchaseInvoiceForPosting({ inv, nonCashPaymentThreshold: nonCashThreshold, lockDate: safeSystemConfig?.accountingTax?.lockDate });
    if (!postCheck.success) return postCheck;
    const isAdjustment = Boolean(inv.is_adjustment_decrease || inv.isAdjustmentDecrease);
    const vType = isAdjustment ? 'NVK' : inv.payment_status === 'PAID_BANK' ? 'BN' : inv.payment_status?.startsWith('PAID_CASH') ? 'PC' : 'NVK';
    const voucherNo = generateVoucherNo(vType, inv.invoice_date);
    const debitAcc = inv.debit_account;
    const paymentAccount = inv.payment_account || (vType === 'BN' ? '1121' : vType === 'PC' ? '1111' : '331');
    const baseJeId = `je-pinv-${inv.id}`;
    const newEntries = [];
    const baseLine = { entry_date: inv.invoice_date, voucher_no: voucherNo, source_module: 'PURCHASE_INVOICE', source_ref_id: inv.id, station_code: inv.station_code || 'VP', partner_id: inv.seller_tax_code, partner_name: inv.seller_name, is_auto: true, doc_status: 'POSTED', created_by: user?.name || 'Kế toán', created_at: new Date().toISOString() };
    if (isAdjustment) {
      newEntries.push({ ...baseLine, id: `${baseJeId}-adj-pre`, description: `Giảm công nợ NCC theo HĐ điều chỉnh giảm/chiết khấu ${inv.serial}/${inv.invoice_no} - ${inv.seller_name}`, debit_account: paymentAccount, credit_account: debitAcc, amount: Number(inv.pre_tax_amount || 0), tax_non_deductible: false });
      if (Number(inv.vat_amount || 0) > 0) newEntries.push({ ...baseLine, id: `${baseJeId}-adj-vat`, description: `Giảm thuế GTGT khấu trừ HĐ điều chỉnh giảm ${inv.serial}/${inv.invoice_no} - ${inv.seller_name}`, debit_account: paymentAccount, credit_account: '1331', amount: Number(inv.vat_amount || 0), tax_non_deductible: false });
    } else if (inv.vat_deductible) {
      newEntries.push({ ...baseLine, id: `${baseJeId}-pre`, description: `${inv.description || 'Chi phí đầu vào'} (HĐ ${inv.serial}/${inv.invoice_no} - ${inv.seller_name})`, debit_account: debitAcc, credit_account: paymentAccount, amount: Number(inv.pre_tax_amount || 0), tax_non_deductible: Boolean(inv.tax_non_deductible_b4) });
      if (Number(inv.vat_amount || 0) > 0) newEntries.push({ ...baseLine, id: `${baseJeId}-vat`, description: `Thuế GTGT khấu trừ HĐ ${inv.serial}/${inv.invoice_no} - ${inv.seller_name}`, debit_account: '1331', credit_account: paymentAccount, amount: Number(inv.vat_amount || 0), tax_non_deductible: false });
    } else {
      newEntries.push({ ...baseLine, id: `${baseJeId}-total`, description: `${inv.description || 'Chi phí đầu vào'} (HĐ ${inv.serial}/${inv.invoice_no} - ${inv.seller_name}) [Không khấu trừ GTGT]`, debit_account: debitAcc, credit_account: paymentAccount, amount: Number(inv.total_amount || 0), tax_non_deductible: Boolean(inv.tax_non_deductible_b4) });
    }
    setManualJournalEntries((prev) => [...newEntries, ...(Array.isArray(prev) ? prev : [])]);
    await saveVoucherToVault({ voucher_no: voucherNo, voucher_type: vType, voucher_date: inv.invoice_date, station_id: inv.station_id || 'ALL', partner_name: inv.seller_name, partner_tax_code: inv.seller_tax_code, partner_address: inv.seller_address, reason: isAdjustment ? `Hóa đơn điều chỉnh giảm / chiết khấu đầu vào theo HĐ ${inv.serial}/${inv.invoice_no}` : inv.description || `Thanh toán chi phí mua ngoài theo HĐĐT ${inv.serial}/${inv.invoice_no}`, debit_account: isAdjustment ? paymentAccount : debitAcc, credit_account: isAdjustment ? debitAcc : paymentAccount, amount: Number(inv.total_amount || 0), amount_in_words: numberToVietnameseWords(Number(inv.total_amount || 0)), attached_docs_count: 1, attached_docs_note: `Hóa đơn điện tử số ${inv.invoice_no}, ký hiệu ${inv.serial}`, doc_status: 'POSTED' }, user);
    setPurchaseInvoices((prev) => (prev || []).map((p) => (p.id === invoiceId ? { ...p, doc_status: 'POSTED', voucher_no: voucherNo, journal_entry_id: newEntries[0].id } : p)));
    logAuditEvent?.({ action: 'POST_PURCHASE_INVOICE', action_name: 'Ghi sổ TT99 hóa đơn mua vào', module: 'LedgersAndTax', module_name: 'Hóa đơn Đầu vào', target_id: voucherNo, target_name: `${inv.invoice_no} - ${inv.seller_name}`, new_value: { voucher_no: voucherNo, total_amount: inv.total_amount }, note: `Ghi sổ TT99 chứng từ ${voucherNo}` });
    return { success: true, voucherNo };
  };

  const unlockPurchaseInvoice = async (invoiceId, reason = 'Mở khóa điều chỉnh hóa đơn đầu vào', user) => {
    const { purchaseInvoices, isPeriodLocked, setManualJournalEntries, setVoucherVault, setPurchaseInvoices, logAuditEvent } = getCtx();
    const role = user?.role_code || getCtx().userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán trưởng mới có quyền mở khóa hóa đơn!' };
    if (isSupabaseMode()) return { success: false, message: 'Trên Supabase không xóa trực tiếp bút toán đã ghi sổ. Vui lòng dùng tính năng Ghi đảo chứng từ (reverse_voucher_rpc)!' };
    const inv = (purchaseInvoices || []).find((p) => p.id === invoiceId);
    if (!inv) return { success: false, message: 'Không tìm thấy hóa đơn!' };
    if (isPeriodLocked(inv.invoice_date)) return { success: false, message: `Kỳ kế toán ngày ${inv.invoice_date} đã bị khóa sổ. Không thể mở khóa!` };
    const vNo = inv.voucher_no;
    setManualJournalEntries((prev) => (prev || []).filter((e) => e.source_ref_id !== invoiceId && e.voucher_no !== vNo));
    setVoucherVault((prev) => (prev || []).filter((v) => v.voucher_no !== vNo));
    setPurchaseInvoices((prev) => (prev || []).map((p) => (p.id === invoiceId ? { ...p, doc_status: 'DRAFT', voucher_no: null, journal_entry_id: null } : p)));
    logAuditEvent?.({ action: 'UNLOCK_PURCHASE_INVOICE', action_name: 'Mở khóa hóa đơn mua vào', module: 'LedgersAndTax', module_name: 'Hóa đơn Đầu vào', target_id: vNo || inv.invoice_no, target_name: `${inv.invoice_no} - ${inv.seller_name}`, note: reason });
    return { success: true };
  };

  const saveSalesInvoices = async (invoicesToSave, source = 'MINVOICE_API') => {
    const { setSalesInvoices, stations, userProfile } = getCtx();
    if (!Array.isArray(invoicesToSave) || invoicesToSave.length === 0) return { success: false, count: 0 };
    if (isSupabaseMode()) {
      const dbRes = await upsertSalesInvoicesDbRemote({
        companyId: resolveCompanyId(),
        invoices: invoicesToSave,
        stations: stations || [],
        createdBy: userProfile?.id || null,
      });
      if (dbRes?.error) {
        return { success: false, count: 0, message: `Lỗi lưu hóa đơn bán ra lên Supabase: ${dbRes.error}` };
      }
    }
    let newCount = 0;
    let updatedCount = 0;
    setSalesInvoices((prev) => {
      const existing = Array.isArray(prev) ? [...prev] : [];
      const existingMap = new Map(existing.map((item) => [item.unique_key || `${item.serial}_${item.invoice_no}`, item]));
      invoicesToSave.forEach((inv) => {
        const key = inv.unique_key || `${inv.serial}_${inv.invoice_no}`;
        const current = existingMap.get(key);
        if (current) {
          if (current.posted_to_ledger) return;
          existingMap.set(key, { ...current, ...inv, source: inv.source || current.source || source, updated_at: new Date().toISOString() });
          updatedCount += 1;
        } else {
          existingMap.set(key, { ...inv, id: inv.id || `sinv-${Date.now()}-${Math.floor(Math.random() * 1000)}`, unique_key: key, source: inv.source || source, pulled_at: inv.pulled_at || new Date().toISOString(), posted_to_ledger: false, synced_to_reconcile: false });
          newCount += 1;
        }
      });
      return Array.from(existingMap.values());
    });
    return { success: true, newCount, updatedCount };
  };

  const postSalesInvoicesToLedger = async (invoiceIds, options = {}, user = null) => {
    const { salesInvoices, creditCustomers, isPeriodLocked, safeSystemConfig, upsertPartnerByTaxCode, computeTransactionRecord, setManualJournalEntries, setCreditTransactions, setSalesInvoices, logAuditEvent, userProfile } = getCtx();
    const userRole = user?.role_code || userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(userRole)) {
      return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Hạch toán HĐĐT vào Sổ cái!' };
    }
    const allInvs = Array.isArray(salesInvoices) ? salesInvoices : [];
    const targetInvs = allInvs.filter((inv) => invoiceIds.includes(inv.id) && !inv.posted_to_ledger);
    if (targetInvs.length === 0) return { success: false, message: 'Không có hóa đơn hợp lệ chưa ghi sổ để hạch toán!' };

    if (isSupabaseMode()) {
      const results = [];
      for (const inv of targetInvs) {
        const res = await postSalesFromGdt({
          gdt_invoice_id: inv.gdt_invoice_id || null,
          station_id: inv.station_id,
          customer_id: inv.customer_id || null,
          invoice_no: inv.invoice_no,
          invoice_serial: inv.invoice_serial || inv.serial,
          invoice_date: inv.invoice_date,
          subtotal_amount: Number(inv.subtotal_amount ?? inv.total_pre_tax ?? 0),
          env_tax_amount: Number(inv.env_tax_amount ?? 0),
          vat_amount: Number(inv.vat_amount ?? inv.total_vat ?? 0),
          total_amount: Number(inv.total_amount ?? 0),
          debit_account: options?.debit_account || '131',
          post_cogs: Boolean(options?.post_cogs),
          cogs_amount: Number(options?.cogs_amount || 0),
        });
        results.push(res);
      }
      await refreshAfterMutation();
      return { success: true, postedCount: results.length, results };
    }

    for (const inv of targetInvs) {
      if (isPeriodLocked(inv.invoice_date)) {
        return { success: false, message: `Hóa đơn số ${inv.invoice_no} ngày ${inv.invoice_date} nằm trong kỳ đã khóa sổ kế toán (${safeSystemConfig?.accountingTax?.lockDate}).` };
      }
    }
    const newJournalEntries = [];
    const newCreditTxs = [];
    const updatedInvIds = new Set();
    const updatedInvVoucherMap = {};

    targetInvs.forEach((inv) => {
      const voucherNo = `HD-${inv.invoice_no}`;
      const stationCode = inv.station_code || (inv.station_id === 2 ? 'HSP-CH02' : 'HSP-CH01');
      const preTax = Number(inv.total_pre_tax || 0);
      const vat = Number(inv.total_vat || 0);
      const total = Number(inv.total_amount || 0);
      const isDec = inv.invoice_status === 'ADJUSTMENT_DEC' || preTax < 0;
      const isB2B = inv.classification === 'B2B_CREDIT';
      const drAcc = isB2B ? '131' : '131-KL';
      const cust = (creditCustomers || []).find(
        (c) => (inv.matched_customer_id && String(c.id) === String(inv.matched_customer_id)) || (inv.buyer_tax_code && c.tax_code === inv.buyer_tax_code)
      );
      if (inv.buyer_tax_code && typeof upsertPartnerByTaxCode === 'function') {
        upsertPartnerByTaxCode({ tax_code: inv.buyer_tax_code, name: inv.buyer_name, address: inv.buyer_address || '', is_customer: true }, 'CUSTOMER');
      }
      if (preTax !== 0) {
        newJournalEntries.push({ id: `je-sinv-rev-${inv.id}`, entry_date: inv.invoice_date, voucher_no: voucherNo, source_module: 'HĐĐT M-Invoice', station_code: stationCode, description: `${isDec ? 'Điều chỉnh giảm doanh thu' : 'Doanh thu'} HĐĐT ${inv.serial}/${inv.invoice_no} - ${inv.buyer_name}`, debit_account: isDec ? '5111' : drAcc, credit_account: isDec ? drAcc : '5111', amount: Math.abs(preTax), partner_id: cust ? cust.customer_code : inv.buyer_tax_code || inv.buyer_name, partner_name: inv.buyer_name, customer_id: cust?.id || null, is_tax_valid: true, doc_status: 'POSTED', is_auto: true });
      }
      if (vat !== 0) {
        newJournalEntries.push({ id: `je-sinv-vat-${inv.id}`, entry_date: inv.invoice_date, voucher_no: voucherNo, source_module: 'HĐĐT M-Invoice', station_code: stationCode, description: `Thuế GTGT đầu ra HĐĐT ${inv.serial}/${inv.invoice_no} - ${inv.buyer_name}`, debit_account: isDec ? '33311' : drAcc, credit_account: isDec ? drAcc : '33311', amount: Math.abs(vat), partner_id: cust ? cust.customer_code : inv.buyer_tax_code || inv.buyer_name, partner_name: inv.buyer_name, customer_id: cust?.id || null, is_tax_valid: true, doc_status: 'POSTED', is_auto: true });
      }
      if (isB2B && cust && typeof computeTransactionRecord === 'function') {
        const fuelLine = (inv.lines || []).find((l) => l.is_fuel) || inv.lines?.[0];
        newCreditTxs.push(computeTransactionRecord({ id: Date.now() + Math.floor(Math.random() * 10000), customer_id: cust.id, customer_code: cust.customer_code, company_name: cust.company_name, station_id: inv.station_id || 1, station_code: stationCode, seller_name: user?.full_name || userProfile?.full_name || 'Kế toán', receiver_name: inv.buyer_name, tx_type: isDec ? 'PAYMENT' : 'FUEL_PICKUP', fuel_type: fuelLine?.item_code || 'DO_005S', volume_liters: Number(fuelLine?.quantity || 0), unit_price: Number(fuelLine?.unit_price || 0), exact_invoice_amount: total, amount: isDec ? -Math.abs(total) : total, vehicle_plate: '-', voucher_code: inv.invoice_no, invoice_code: `${inv.serial}/${inv.invoice_no}`, recorded_by_name: user?.full_name || userProfile?.full_name || 'Kế toán', tx_date: inv.invoice_date, note: `HĐĐT ${inv.serial}/${inv.invoice_no}` }));
      }
      updatedInvIds.add(inv.id);
      updatedInvVoucherMap[inv.id] = voucherNo;
    });

    if (newJournalEntries.length > 0) setManualJournalEntries((prev) => [...newJournalEntries, ...(Array.isArray(prev) ? prev : [])]);
    if (newCreditTxs.length > 0) setCreditTransactions((prev) => [...newCreditTxs, ...(Array.isArray(prev) ? prev : [])]);
    setSalesInvoices((prev) => (Array.isArray(prev) ? prev : []).map((inv) => (updatedInvIds.has(inv.id) ? { ...inv, posted_to_ledger: true, journal_voucher_no: updatedInvVoucherMap[inv.id], posted_at: new Date().toISOString() } : inv)));
    logAuditEvent?.({ action: 'POST_SALES_INVOICES', action_name: 'Hạch toán HĐĐT bán ra vào Sổ cái', module: 'SalesHub', target_id: String(updatedInvIds.size), note: `Đã ghi sổ ${updatedInvIds.size} hóa đơn bán ra` });
    return { success: true, postedCount: updatedInvIds.size, entriesCount: newJournalEntries.length };
  };

  // --- 6. KẾT CHUYỂN CUỐI KỲ TT99 ---
  const runPeriodClosing = async (periodKey, citRateInput, user, closingOptions = {}) => {
    const { allJournalEntries, safeSystemConfig, setManualJournalEntries, setSystemConfig, saveVoucherToVault, logAuditEvent, numberToVietnameseWords, INITIAL_SYSTEM_CONFIG } = getCtx();
    const role = user?.role_code || getCtx().userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
      return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán trưởng mới có quyền kết chuyển cuối kỳ!' };
    }
    const plan = computePeriodClosingPlan({
      periodKey,
      allEntries: allJournalEntries,
      systemConfig: safeSystemConfig,
      citRateInput,
      stations: safeSystemConfig?.stations || [],
      lockDate: safeSystemConfig?.accountingTax?.lockDate,
      stationScope: closingOptions?.stationCode || null,
    });
    if (!plan.success) return plan;

    if (isSupabaseMode()) {
      if (plan.closingBatch.length > 0) {
        const lines = plan.closingBatch.map((e) => ({
          description: e.description,
          debit_account: e.debit_account,
          credit_account: e.credit_account,
          amount: Number(e.amount || 0),
        }));
        const vRes = await postVoucherRpc({
          voucher_type: 'KHC',
          voucher_date: plan.closingDate,
          description: `Kết chuyển doanh thu, chi phí, thuế TNDN & lãi lỗ kỳ ${plan.summary.periodKey}`,
          is_auto: true,
          source_module: 'PERIOD_CLOSING',
          idempotency_key: `kc:${resolveCompanyId()}:${plan.summary.periodKey}`,
          lines,
        });
        if (vRes.error) return { success: false, message: vRes.error };
        await refreshAfterMutation();
      }
      if (Array.isArray(plan.updatedLossCarryforwards)) {
        const { updateSystemConfig } = getCtx();
        if (typeof updateSystemConfig === 'function') {
          await updateSystemConfig({
            ...(safeSystemConfig || {}),
            accountingTax: {
              ...(safeSystemConfig?.accountingTax || {}),
              taxLossCarryforwards: plan.updatedLossCarryforwards,
            },
          });
        }
      }
      return { success: true, summary: plan.summary, entries: plan.closingBatch, updatedLossCarryforwards: plan.updatedLossCarryforwards, lossUtilizationBreakdown: plan.lossUtilizationBreakdown, expiredLosses: plan.expiredLosses };
    }

    if (plan.closingBatch.length > 0) {
      setManualJournalEntries((prev) => [...plan.closingBatch, ...(Array.isArray(prev) ? prev : [])]);
    }
    if (Array.isArray(plan.updatedLossCarryforwards) && typeof setSystemConfig === 'function') {
      setSystemConfig((prev) => {
        const base = prev || INITIAL_SYSTEM_CONFIG;
        return { ...base, accountingTax: { ...(base.accountingTax || {}), taxLossCarryforwards: plan.updatedLossCarryforwards } };
      });
    }
    await saveVoucherToVault({ voucher_no: `${plan.effectivePrefix}-ALL`, voucher_type: 'NVK', voucher_date: plan.closingDate, station_id: closingOptions?.stationCode || 'ALL', partner_name: safeSystemConfig?.companyLegal?.companyName || '', partner_address: safeSystemConfig?.companyLegal?.address || 'Trụ sở chính', reason: `Bút toán tổng hợp kết chuyển kỳ ${plan.summary.periodKey}`, debit_account: '911', credit_account: '4212', amount: Math.max(1, Math.abs(plan.summary.netProfit || plan.summary.totalRevenue || 1)), amount_in_words: numberToVietnameseWords(Math.abs(plan.summary.netProfit)), attached_docs_count: plan.closingBatch.length, doc_status: 'POSTED' }, user);
    logAuditEvent?.({ action: 'RUN_PERIOD_CLOSING', action_name: `Chạy kết chuyển cuối kỳ TT99 ${plan.summary.periodKey}`, module: 'GeneralAccounting', doc_id: plan.effectivePrefix, new_values: plan.summary });
    return { success: true, summary: plan.summary, entries: plan.closingBatch, updatedLossCarryforwards: plan.updatedLossCarryforwards, lossUtilizationBreakdown: plan.lossUtilizationBreakdown, expiredLosses: plan.expiredLosses };
  };

  // --- 7. QUYẾT TOÁN BCC BẬC LÍT (0 MOCK Ở SUPABASE MODE) ---
  const calculateBCCStationSettlement = (stationId, periodMonth = getTodayVN().slice(0, 7), extraOptions = {}) => {
    const { stations, safeSystemConfig, bccContracts, pumpNozzles, tankBaremTables, partners, shiftLogs, allJournalEntries } = getCtx();
    const stList = Array.isArray(stations) && stations.length > 0 ? stations : safeSystemConfig?.stations || [];
    const station = stList.find((s) => sameStationId(s.id, stationId) || s.code === stationId || s.station_code === stationId);
    if (!station) return null;
    const stationCode = station.station_code || station.code || '';

    // Tìm Hợp đồng BCC active chuẩn Migration 008
    const activeContract = (Array.isArray(bccContracts) ? bccContracts : []).find(
      (c) => sameStationId(c.station_id, station.id) && c.is_active !== false
    );

    if (isSupabaseMode() || activeContract) {
      if (!activeContract) {
        return {
          station,
          periodMonth,
          stationCode,
          hasActiveContract: false,
          totalLiters: 0,
          sharedRevenueAmount: 0,
          partnerShareAmount: 0,
          netSettlementAmount: 0,
          tierBreakdown: [],
          contractNo: '',
          partnerName: '',
          partnerTaxCode: '',
          message: 'Trạm chưa có Hợp đồng BCC đang hiệu lực. Hãy cấu hình Hợp đồng BCC & bậc sản lượng lít trong Cài đặt.',
        };
      }
      const periodFrom = extraOptions?.periodFrom || `${periodMonth}-01`;
      const periodTo = extraOptions?.periodTo || getLastDayOfMonth(periodMonth);
      const litersByGroup =
        Array.isArray(extraOptions?.litersByGroup)
          ? extraOptions.litersByGroup
          : aggregateShiftLitersForBccPreview({
              shiftLogs,
              stationId: station.id,
              periodFrom,
              periodTo,
              pumpNozzles,
              tanks: tankBaremTables,
            });

      const preview = previewBccTierSettlement({
        contract: activeContract,
        tiers: activeContract.bcc_volume_tiers || activeContract.tiers || [],
        litersByGroup,
        receivedExpenseItems: extraOptions?.receivedExpenseItems || [],
        vatRate: extraOptions?.vatRate ?? 10,
      });

      const partner = (Array.isArray(partners) ? partners : []).find((p) => String(p.id) === String(activeContract.partner_id));
      return {
        station,
        contract: activeContract,
        hasActiveContract: true,
        periodMonth,
        periodFrom,
        periodTo,
        stationCode,
        totalLiters: preview.total_liters,
        tierBreakdown: preview.tier_breakdown,
        tierCalcMode: preview.tier_calc_mode,
        expenseAllocationMode: preview.expense_allocation_mode,
        sharedRevenueAmount: preview.shared_revenue_amount,
        receivedExpenseTotal: preview.received_expense_total,
        vatRate: preview.vat_rate,
        vatAmount: preview.vat_amount,
        netSettlementAmount: preview.net_settlement_amount,
        partnerShareAmount: preview.net_settlement_amount,
        accounts: preview.accounts,
        contractNo: activeContract.contract_no || '',
        partnerId: activeContract.partner_id || null,
        partnerName: partner?.partner_name || partner?.name || activeContract.partner_name || '',
        partnerTaxCode: partner?.tax_code || activeContract.partner_tax_code || '',
      };
    }

    // Local/Demo fallback giữ tương thích UI cũ khi chưa tạo bcc_contracts
    const monthEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
      (e) => (e.entry_date || '').startsWith(periodMonth) && (e.station_code === stationCode || sameStationId(e.station_id, station.id)) && !e.voucher_no?.startsWith('KC-')
    );
    const rev5111 = monthEntries.filter((e) => e.credit_account === '5111' || e.credit_account === '511').reduce((s, e) => s + Number(e.amount || 0), 0);
    const discount5211 = monthEntries.filter((e) => e.debit_account === '5211').reduce((s, e) => s + Number(e.amount || 0), 0);
    const netRevenue = Math.max(0, rev5111 - discount5211);
    const cogs632 = monthEntries.filter((e) => e.debit_account === '632').reduce((s, e) => s + Number(e.amount || 0), 0);
    const freight1562 = monthEntries.filter((e) => e.debit_account === '1562' || e.credit_account === '1562').reduce((s, e) => s + Number(e.amount || 0), 0);
    const directExp641 = monthEntries.filter((e) => e.debit_account === '641').reduce((s, e) => s + Number(e.amount || 0), 0);
    const buckets = aggregateShiftLitersForBccPreview({ shiftLogs, stationId: station.id, periodFrom: `${periodMonth}-01`, periodTo: getLastDayOfMonth(periodMonth), pumpNozzles, tanks: tankBaremTables });
    const totalLiters = buckets.reduce((s, b) => s + Number(b.liters || 0), 0);
    const grossProfit = netRevenue - (cogs632 + freight1562);
    const lnttBcc = grossProfit - directExp641;
    const b4Bcc = monthEntries.filter((e) => (e.is_non_deductible_b4 || e.tax_non_deductible) && ['811', '632', '641'].includes(e.debit_account)).reduce((s, e) => s + Number(e.amount || 0), 0);
    const citRate = Number(resolveEffectiveCitRate({ priorYearRevenue: safeSystemConfig?.accountingTax?.priorYearRevenue ?? 65000000000, isAffiliateOrExcluded: Boolean(safeSystemConfig?.accountingTax?.isAffiliateOrExcluded), bccStationCitRate: station.bcc_cit_rate ? Number(station.bcc_cit_rate) : null }).rate || 20) / 100;
    const citTaxBcc = Math.max(0, Math.round(Math.max(0, lnttBcc + b4Bcc) * citRate));
    const lnstBcc = lnttBcc - citTaxBcc;
    const splitMethod = station.bcc_split_method || 'PROFIT_SHARE';
    const accountingMode = station.bcc_accounting_mode || 'POST_TAX_4212';
    const baseProfit = accountingMode === 'PRE_TAX_641' ? lnttBcc : lnstBcc;
    const partnerPct = Number(station.bcc_partner_share_pct ?? 0);
    const partnerShareAmount = splitMethod === 'PROFIT_SHARE' ? (baseProfit > 0 ? Math.round(baseProfit * (partnerPct / 100)) : 0) : Math.round(totalLiters * Number(station.bcc_partner_vnd_per_liter || 0));
    return {
      station, periodMonth, stationCode, totalLiters, revenue: netRevenue, cogs: cogs632 + freight1562, grossProfit, directExpenses: directExp641,
      lnttBcc, b4Bcc, citTaxBcc, lnstBcc, stationProfit: baseProfit, splitMethod,
      companySharePct: station.bcc_company_share_pct ?? 100 - partnerPct, partnerSharePct: partnerPct,
      partnerVndPerLiter: station.bcc_partner_vnd_per_liter ?? 0, partnerShareAmount, companyShareAmount: baseProfit - partnerShareAmount,
      accountingMode, contractNo: station.bcc_contract_no || '', partnerName: station.bcc_partner_name || '', partnerTaxCode: station.bcc_partner_tax_code || '',
    };
  };

  const postBCCStationSettlement = async (
    { stationId, contractId = null, periodMonth = getTodayVN().slice(0, 7), periodFrom = null, periodTo = null, receivedExpenseItems = [], vatRate = 10, minutesPhotoFile = null, note = '', bccData = null },
    currentUser = null
  ) => {
    const { userProfile, bccContracts, setManualJournalEntries, setVoucherVault } = getCtx();
    const role = currentUser?.role_code || userProfile?.role_code;
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(role)) {
      return { success: false, message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền Ghi sổ Quyết toán BCC!' };
    }

    if (isSupabaseMode()) {
      const targetContract =
        (bccContracts || []).find((c) => contractId && String(c.id) === String(contractId)) ||
        (bccContracts || []).find((c) => sameStationId(c.station_id, stationId) && c.is_active !== false);
      if (!targetContract) {
        return { success: false, message: 'Không tìm thấy Hợp đồng BCC đang hiệu lực cho trạm này!' };
      }
      const pFrom = periodFrom || `${periodMonth}-01`;
      const pTo = periodTo || getLastDayOfMonth(periodMonth);
      const res = await createAndPostBccSettlementRemote({
        companyId: resolveCompanyId(),
        stationId: targetContract.station_id,
        minutesPhotoFile,
        payload: {
          contract_id: targetContract.id,
          period_from: pFrom,
          period_to: pTo,
          tier_calc_mode: targetContract.tier_calc_mode,
          expense_allocation_mode: targetContract.expense_allocation_mode,
          vat_rate: vatRate,
          received_expense_items: receivedExpenseItems,
          note,
          idempotency_key: `bcc:${targetContract.id}:${pFrom}:${pTo}`,
        },
      });
      if (res.error) return { success: false, message: res.error };
      await refreshAfterMutation();
      return {
        success: true,
        message: `Đã ghi sổ quyết toán BCC ${res.data?.settlement_code}! Chứng từ: ${res.data?.voucher_no}`,
        voucherNo: res.data?.voucher_no,
        settlement: res.data,
      };
    }

    const data = bccData || calculateBCCStationSettlement(stationId, periodMonth);
    if (!data || Number(data.partnerShareAmount || 0) <= 0) {
      return { success: false, message: 'Số tiền quyết toán BCC phải lớn hơn 0!' };
    }
    const voucherNo = `PKT-BCC-${periodMonth.replace('-', '')}-${data.stationCode}`;
    const debitAccount = data.accounts?.partner_clearing_account_code || (data.accountingMode === 'POST_TAX_4212' ? '4212' : '641');
    const creditAccount = data.accounts?.revenue_account_code || '3388';
    const entry = {
      id: `je-bcc-${periodMonth}-${data.stationCode}-${Date.now()}`,
      entry_date: getLastDayOfMonth(periodMonth),
      voucher_no: voucherNo,
      source_module: 'Quyết toán Trạm BCC',
      station_code: data.stationCode,
      description: `Quyết toán Trạm BCC ${data.stationCode} theo HĐ ${data.contractNo} - ${data.partnerName}`,
      debit_account: debitAccount,
      credit_account: creditAccount,
      amount: data.partnerShareAmount,
      partner_id: data.partnerTaxCode || data.partnerName,
      partner_name: data.partnerName,
      is_auto: true,
      doc_status: 'POSTED',
    };
    setManualJournalEntries((prev) => [entry, ...(Array.isArray(prev) ? prev : [])]);
    setVoucherVault((prev) => [{ id: `vv-bcc-${Date.now()}`, voucher_no: voucherNo, voucher_type: 'BCC', voucher_name: `Biên bản Quyết toán Trạm BCC (${data.station?.station_name || data.stationCode})`, issue_date: getLastDayOfMonth(periodMonth), amount: data.partnerShareAmount, description: entry.description, partner_name: data.partnerName, partner_tax_code: data.partnerTaxCode, created_by: currentUser?.full_name || userProfile?.full_name || 'Kế toán Tổng hợp', created_at: new Date().toISOString(), status: 'POSTED', metadata: data }, ...(Array.isArray(prev) ? prev : [])]);
    return { success: true, message: `Đã ghi sổ quyết toán Trạm BCC ${data.stationCode}! Chứng từ: ${voucherNo}`, voucherNo, entry };
  };

  const payoutBCCPartner = async ({ settlementId = null, voucherNo = '', amount, bankAccount = '1121.VCB', partnerId = null, partnerName = '', stationId = null, stationCode = '', clearingAccountCode = null }) => {
    const { setManualJournalEntries, bccContracts } = getCtx();
    const numericAmt = Math.round(Number(amount || 0));
    if (numericAmt <= 0) return { success: false, message: 'Số tiền thanh toán BCC phải lớn hơn 0!' };

    if (isSupabaseMode()) {
      const contract = (bccContracts || []).find((c) => sameStationId(c.station_id, stationId) && c.is_active !== false);
      const clrAcc = clearingAccountCode || contract?.partner_clearing_account_code || '1388-BCC';
      const isReceivable = clrAcc.startsWith('138');
      const vRes = await postVoucherRpc({
        voucher_type: isReceivable ? 'BC' : 'UNC',
        voucher_date: getTodayVN(),
        station_id: stationId || contract?.station_id || null,
        partner_id: partnerId || contract?.partner_id || null,
        description: `Thanh toán quyết toán BCC ${voucherNo} - ${partnerName}`,
        is_auto: true,
        source_module: 'BCC_PAYOUT',
        source_ref_id: settlementId || voucherNo,
        lines: [
          {
            description: `Thanh toán quyết toán BCC ${voucherNo}`,
            debit_account: isReceivable ? bankAccount : clrAcc,
            credit_account: isReceivable ? clrAcc : bankAccount,
            amount: numericAmt,
            partner_id: partnerId || contract?.partner_id || null,
            station_id: stationId || contract?.station_id || null,
          },
        ],
      });
      if (vRes.error) return { success: false, message: vRes.error };
      if (settlementId && vRes.data?.voucher_id) {
        await supabase.from('bcc_settlements').update({ payout_voucher_id: vRes.data.voucher_id }).eq('id', settlementId);
      }
      await refreshAfterMutation();
      return { success: true, message: `Đã ghi nhận thanh toán BCC! Chứng từ: ${vRes.data?.voucher_no}`, uncNo: vRes.data?.voucher_no, voucher: vRes.data };
    }

    const uncNo = `UNC-BCC-${Date.now().toString().slice(-6)}`;
    const entry = { id: `je-bcc-payout-${Date.now()}`, entry_date: getTodayVN(), voucher_no: uncNo, source_module: 'Thanh toán Chia lãi BCC', station_code: stationCode || 'HSP-CH02', description: `Ủy nhiệm chi thanh toán tiền chia lãi Trạm BCC theo ${voucherNo} cho ${partnerName}`, debit_account: clearingAccountCode || '3388', credit_account: bankAccount, amount: numericAmt, partner_name: partnerName, is_auto: true, doc_status: 'POSTED' };
    setManualJournalEntries((prev) => [entry, ...(Array.isArray(prev) ? prev : [])]);
    return { success: true, message: `Đã thanh toán cho đối tác BCC! Lập UNC: ${uncNo}`, uncNo };
  };

  // --- 8. CÔNG NỢ B2B ---
  const recordCreditTransaction = async (payload) => {
    const { creditCustomers, stations, INITIAL_STATIONS, currentRetailPrices, userProfile, computeTransactionRecord, setCreditTransactions } = getCtx();
    const cust = (creditCustomers || []).find(
      (c) => String(c.id) === String(payload.customer_id) || (payload.customer_code && c.customer_code === payload.customer_code)
    );
    if (!cust) return null;

    if (isSupabaseMode()) {
      const created = await createCreditTransactionRemote({
        ...payload,
        company_id: resolveCompanyId(),
        b2b_customer_id: cust.id,
        partner_id: cust.partner_id || payload.partner_id || null,
        tx_date: payload.tx_date || getTodayVN(),
        created_by: resolveUserId(),
      });
      setCreditTransactions((prev) => [created, ...(Array.isArray(prev) ? prev : [])]);
      return created;
    }

    const isPickup = payload.tx_type === 'FUEL_PICKUP';
    const rawStId = payload.station_id ?? userProfile?.station_id ?? null;
    const stObj = (stations || []).find((s) => sameStationId(s.id, rawStId)) || INITIAL_STATIONS?.[0] || { id: rawStId, station_code: '' };
    const newTx = computeTransactionRecord({
      id: Date.now(),
      customer_id: cust.id,
      customer_code: cust.customer_code,
      company_name: cust.company_name,
      station_id: stObj.id,
      station_code: isPickup ? stObj.station_code : payload.paid_at_station ? stObj.station_code : 'Văn Phòng',
      seller_name: payload.seller_name || userProfile?.full_name,
      receiver_name: payload.receiver_name || payload.vehicle_plate || 'Tài xế',
      tx_type: payload.tx_type,
      fuel_type: isPickup ? payload.fuel_type || 'DO_005S' : 'NONE',
      volume_liters: isPickup ? Number(payload.volume_liters || 0) : 0,
      unit_price: isPickup ? normalizeVndPrice(payload.unit_price || currentRetailPrices[payload.fuel_type || 'DO_005S'], 26822) : 0,
      exact_invoice_amount: Number(payload.exact_invoice_amount || 0),
      amount: Number(payload.amount || 0),
      vehicle_plate: isPickup ? payload.vehicle_plate || '-' : '-',
      voucher_code: payload.voucher_code || `PX-${Date.now().toString().slice(-4)}`,
      invoice_code: payload.invoice_code || '',
      recorded_by_name: userProfile?.full_name,
      tx_date: payload.tx_date || getTodayVN(),
      note: payload.note || '',
    });
    setCreditTransactions((prev) => [newTx, ...(Array.isArray(prev) ? prev : [])]);
    return newTx;
  };

  const toggleCustomerLock = async (customerId, note = '') => {
    const { creditCustomers, setRawCustomers, logAuditEvent } = getCtx();
    const currentCust = (creditCustomers || []).find((c) => String(c.id) === String(customerId));
    if (!currentCust) return;
    const nextLockState = !currentCust.is_locked;
    if (isSupabaseMode()) {
      const updated = await toggleB2bCustomerLockRemote(customerId, nextLockState, !nextLockState);
      setRawCustomers((prev) => (Array.isArray(prev) ? prev : []).map((c) => (String(c.id) === String(customerId) ? updated : c)));
      return;
    }
    setRawCustomers((prev) =>
      (Array.isArray(prev) ? prev : []).map((c) =>
        String(c.id) === String(customerId) ? { ...c, manual_lock: nextLockState, manual_unlock: !nextLockState } : c
      )
    );
    logAuditEvent?.({ action: 'OVERRIDE_CREDIT_LIMIT', action_name: nextLockState ? 'Khóa bơm khách hàng công nợ' : 'Mở khóa ngoại lệ công nợ (Bơm tiếp)', module: 'CreditManagement', target_id: currentCust.customer_code, target_name: currentCust.company_name, note: note || '' });
  };

  // --- 9. THUYẾT MINH B09-DN & GHI SỔ CHỨNG TỪ VẬN HÀNH ĐỢT 3A ---
  const saveB09Notes = async (fiscalPeriod, notesPayload) => {
    const { setB09Notes } = getCtx();
    const saved = await upsertB09NotesRemote({
      companyId: resolveCompanyId(),
      fiscalPeriod,
      notesPayload,
      updatedBy: resolveUserId(),
    });
    setB09Notes((prev) => {
      const list = (Array.isArray(prev) ? prev : []).filter((n) => n.fiscal_period !== saved.fiscal_period);
      return [saved, ...list];
    });
    return saved;
  };

  const postOperationalDocToLedger = async (docType, docId, options = {}) => {
    const res = await postOperationalDocToLedgerRpc(docType, docId, options);
    if (res.error) throw new Error(res.error);
    await refreshAfterMutation();
    return res.data;
  };

  return {
    updateAccountingLockDate,
    addBankLoan,
    updateBankLoan,
    deleteBankLoan,
    settleBankLoan,
    addFixedAsset,
    updateFixedAsset,
    disposeFixedAsset,
    transferAssetStation,
    addPrepaidTool,
    updatePrepaidTool,
    disposePrepaidTool,
    runMonthlyDepreciationAndAllocation,
    saveDailyReconciliation,
    postDailyReconciliation,
    unlockDailyReconciliation,
    addPurchaseInvoice,
    updatePurchaseInvoice,
    deletePurchaseInvoice,
    postPurchaseInvoiceToLedger,
    unlockPurchaseInvoice,
    saveSalesInvoices,
    postSalesInvoicesToLedger,
    runPeriodClosing,
    calculateBCCStationSettlement,
    postBCCStationSettlement,
    payoutBCCPartner,
    recordCreditTransaction,
    toggleCustomerLock,
    saveB09Notes,
    postOperationalDocToLedger,
  };
}
