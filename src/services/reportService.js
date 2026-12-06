/**
 * reportService.js — Tầng dịch vụ Báo cáo Tài chính, CĐPS, Tờ khai 01/GTGT, TSCĐ, CCDC, Vay NH & B09-DN
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Khớp 100% tên cột schema (`period_month` trong `account_period_balances`, liệt kê cột tường minh)
 * - Bảng CĐPS & 01/GTGT tính trực tiếp trên PostgreSQL qua `get_trial_balance_and_tax_summary_rpc`
 * - Toàn bộ TSCĐ (`fixed_assets`), CCDC (`prepaid_tools`), Vay NH (`bank_loans`), Thuyết minh (`b09_notes`) lưu DB thật
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import {
  buildServiceResponse,
  getCacheEntry,
  setCacheEntry,
  invalidateCachePrefix,
} from './serviceUtils.js';

const REPORT_CACHE_PREFIX = 'reports:';

export const FIXED_ASSET_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'asset_code',
  'asset_name',
  'asset_group',
  'account_code',
  'accum_depr_account',
  'expense_account',
  'original_cost',
  'accumulated_depreciation',
  'residual_value',
  'useful_life_months',
  'start_date',
  'purchase_invoice_id',
  'status',
  'note',
  'created_by',
  'version',
  'created_at',
  'updated_at',
].join(', ');

export const PREPAID_TOOL_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'tool_code',
  'tool_name',
  'account_code',
  'expense_account',
  'original_cost',
  'allocated_amount',
  'remaining_amount',
  'allocation_months',
  'start_date',
  'purchase_invoice_id',
  'status',
  'note',
  'created_by',
  'version',
  'created_at',
  'updated_at',
].join(', ');

export const BANK_LOAN_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'bank_name',
  'sub_account',
  'contract_no',
  'credit_limit_total',
  'principal_amount',
  'interest_rate_yearly',
  'disbursement_date',
  'due_date',
  'status',
  'collateral_note',
  'purpose_note',
  'settled_date',
  'settled_amount',
  'disbursement_voucher_id',
  'settlement_voucher_id',
  'accrued_interest_total',
  'created_by',
  'version',
  'created_at',
  'updated_at',
].join(', ');

export const B09_NOTE_SELECT_COLUMNS = [
  'id',
  'company_id',
  'fiscal_period',
  'notes_payload',
  'updated_by',
  'version',
  'created_at',
  'updated_at',
].join(', ');

/**
 * Đọc bảng tổng hợp số dư tài khoản theo kỳ (`account_period_balances`, cột chuẩn `period_month`).
 */
export const fetchPeriodAccountBalances = async ({
  periodMonth,
  periodYm,
  stationId = 'ALL',
  localSummary = null,
  bypassCache = false,
} = {}) => {
  const effectivePeriod = periodMonth || periodYm || null;
  const cacheKey = `${REPORT_CACHE_PREFIX}balances:${effectivePeriod || 'ALL'}:${stationId}`;
  if (!bypassCache && isSupabaseMode()) {
    const cached = getCacheEntry(cacheKey, 25000);
    if (cached) return { ...cached, fromCache: true };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    const rows = Array.isArray(localSummary) ? localSummary : localSummary ? [localSummary] : [];
    return buildServiceResponse({
      data: rows,
      page: 1,
      pageSize: rows.length || 50,
      totalCount: rows.length,
    });
  }

  try {
    let query = supabase
      .from('account_period_balances')
      .select(
        'id, company_id, station_id, period_month, account_code, parent_standard_code, opening_debit, opening_credit, period_debit, period_credit, closing_debit, closing_credit, updated_at'
      )
      .order('account_code', { ascending: true });

    if (effectivePeriod) query = query.eq('period_month', effectivePeriod);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

    const { data, error } = await query;
    if (error) return buildServiceResponse({ error });

    const response = buildServiceResponse({
      data: data || [],
      page: 1,
      pageSize: data?.length || 100,
      totalCount: data?.length || 0,
    });
    setCacheEntry(cacheKey, response);
    return response;
  } catch (err) {
    return buildServiceResponse({ error: err });
  }
};

/**
 * Gọi RPC `get_trial_balance_and_tax_summary_rpc`:
 * - CĐPS toàn lịch sử trên Postgres
 * - 01/GTGT đầu vào (chia Nhóm 1–4, loại Nhóm 5 & HĐ hủy/đảo)
 * - 01/GTGT đầu ra chống đếm kép (`sales_invoices` + `gdt_invoices MATCHED_M16`)
 * - Chi phí không được trừ TNDN B4
 */
export const fetchTrialBalanceAndTaxSummary = async ({
  periodFrom,
  periodTo,
  stationId = null,
  bypassCache = false,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }

  const normalizedStation = stationId && stationId !== 'ALL' ? stationId : null;
  const cacheKey = `${REPORT_CACHE_PREFIX}tb_tax:${periodFrom || ''}:${periodTo || ''}:${normalizedStation || 'ALL'}`;
  if (!bypassCache) {
    const cached = getCacheEntry(cacheKey, 20000);
    if (cached) return { data: cached, error: null, mode: 'supabase', fromCache: true };
  }

  try {
    const { data, error } = await supabase.rpc('get_trial_balance_and_tax_summary_rpc', {
      p_period_from: periodFrom,
      p_period_to: periodTo,
      p_station_id: normalizedStation,
    });
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    setCacheEntry(cacheKey, data);
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi tải CĐPS & Tổng hợp thuế.', mode: 'supabase' };
  }
};

/**
 * Đọc ngày khóa sổ kế toán hiệu lực từ `period_locks` và `system_configs`.
 */
export const fetchEffectiveAccountingLockDate = async (companyId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { lockDate: null, error: null };
  }
  try {
    const [plRes, cfgRes] = await Promise.all([
      supabase
        .from('period_locks')
        .select('lock_date')
        .eq('company_id', companyId)
        .eq('is_active', true)
        .order('lock_date', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('system_configs')
        .select('accounting_lock_date')
        .eq('company_id', companyId)
        .limit(1)
        .maybeSingle(),
    ]);

    const d1 = plRes.data?.lock_date || null;
    const d2 = cfgRes.data?.accounting_lock_date || null;
    const lockDate = d1 && d2 ? (d1 >= d2 ? d1 : d2) : d1 || d2 || null;
    return { lockDate, error: null };
  } catch (err) {
    return { lockDate: null, error: err?.message || 'Lỗi đọc ngày khóa sổ.' };
  }
};

// =============================================================================
// CRUD DB THẬT: fixed_assets (TSCĐ 211)
// =============================================================================

const normalizeFixedAssetRow = (row, stationMap = new Map()) => {
  const st = row.station_id ? stationMap.get(String(row.station_id)) : null;
  const cost = Number(row.original_cost || 0);
  const months = Math.max(1, Number(row.useful_life_months || 60));
  const accum = Number(row.accumulated_depreciation || 0);
  return {
    ...row,
    code: row.asset_code,
    name: row.asset_name,
    category: 'FIXED_ASSET_211',
    station_code: st?.station_code || st?.code || (row.station_id ? String(row.station_id) : 'VP'),
    station_name: st?.station_name || (row.station_id ? 'Trạm Xăng Dầu' : 'Khối Văn Phòng'),
    put_in_use_date: row.start_date,
    useful_months: months,
    monthly_amount: Math.round(cost / months),
    opening_accumulated: accum,
    residual_value: Number(row.residual_value ?? Math.max(0, cost - accum)),
  };
};

export const fetchFixedAssets = async ({ companyId, stationsById = [] } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page: 1, pageSize: 100, totalCount: 0 });
  }
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const { data, error } = await supabase
    .from('fixed_assets')
    .select(FIXED_ASSET_SELECT_COLUMNS)
    .eq('company_id', companyId)
    .order('start_date', { ascending: false });
  if (error) return buildServiceResponse({ error });
  const rows = (data || []).map((r) => normalizeFixedAssetRow(r, stationMap));
  return buildServiceResponse({ data: rows, page: 1, pageSize: rows.length || 50, totalCount: rows.length });
};

export const createFixedAssetRemote = async (payload, stationsById = []) => {
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const cost = Math.round(Number(payload.original_cost ?? payload.total_value ?? 0));
  const rawAccum = Math.round(Number(payload.accumulated_depreciation ?? payload.opening_accumulated ?? 0));
  const accum = Math.min(cost, Math.max(0, rawAccum));
  const residual = Math.max(0, cost - accum);
  const months = Math.max(1, Number(payload.useful_life_months ?? payload.useful_months ?? 60));
  const assetName = String(payload.asset_name || payload.name || 'Tài sản cố định').trim();
  const isIntangible =
    String(payload.account_code || '').startsWith('213') ||
    /vô hình|vo hinh|213|phần mềm|phan mem/i.test(assetName);

  const insertRow = {
    company_id: payload.company_id,
    station_id: payload.station_id || null,
    asset_code: String(payload.asset_code || payload.code || `TSCD-${Date.now().toString().slice(-5)}`).trim(),
    asset_name: assetName,
    asset_group: payload.asset_group || (isIntangible ? 'INTANGIBLE' : 'MACHINERY'),
    account_code: payload.account_code || (isIntangible ? '213' : '211'),
    accum_depr_account: payload.accum_depr_account || (isIntangible ? '2143' : '2141'),
    expense_account: payload.expense_account || (payload.station_id ? '6414' : '6424'),
    original_cost: cost,
    accumulated_depreciation: accum,
    residual_value: residual,
    useful_life_months: months,
    start_date: payload.start_date || payload.put_in_use_date,
    purchase_invoice_id: payload.purchase_invoice_id || null,
    status: payload.status || (residual <= 0 && cost > 0 ? 'FULLY_DEPRECIATED' : 'ACTIVE'),
    note: payload.note || null,
    created_by: payload.created_by || null,
  };

  const { data, error } = await supabase
    .from('fixed_assets')
    .insert([insertRow])
    .select(FIXED_ASSET_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return normalizeFixedAssetRow(data, stationMap);
};

export const updateFixedAssetRemote = async (id, updates, stationsById = []) => {
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const patch = {};
  if (updates.asset_code !== undefined || updates.code !== undefined) patch.asset_code = updates.asset_code ?? updates.code;
  if (updates.asset_name !== undefined || updates.name !== undefined) patch.asset_name = updates.asset_name ?? updates.name;
  if (updates.station_id !== undefined) patch.station_id = updates.station_id || null;
  if (updates.account_code !== undefined) patch.account_code = updates.account_code;
  if (updates.accum_depr_account !== undefined) patch.accum_depr_account = updates.accum_depr_account;
  if (updates.expense_account !== undefined) patch.expense_account = updates.expense_account;
  if (updates.original_cost !== undefined) patch.original_cost = Math.round(Number(updates.original_cost));
  if (updates.accumulated_depreciation !== undefined || updates.opening_accumulated !== undefined) {
    patch.accumulated_depreciation = Math.max(
      0,
      Math.round(Number(updates.accumulated_depreciation ?? updates.opening_accumulated))
    );
  }
  if (updates.residual_value !== undefined) {
    patch.residual_value = Math.max(0, Math.round(Number(updates.residual_value)));
  } else if (patch.original_cost !== undefined && patch.accumulated_depreciation !== undefined) {
    patch.residual_value = Math.max(0, patch.original_cost - patch.accumulated_depreciation);
  }
  if (updates.useful_life_months !== undefined || updates.useful_months !== undefined) {
    patch.useful_life_months = Math.max(1, Number(updates.useful_life_months ?? updates.useful_months));
  }
  if (updates.status !== undefined) patch.status = updates.status;
  if (updates.note !== undefined) patch.note = updates.note;

  const { data, error } = await supabase
    .from('fixed_assets')
    .update(patch)
    .eq('id', id)
    .select(FIXED_ASSET_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return normalizeFixedAssetRow(data, stationMap);
};

// =============================================================================
// CRUD DB THẬT: prepaid_tools (CCDC / Chi phí trả trước 242)
// =============================================================================

const normalizePrepaidToolRow = (row, stationMap = new Map()) => {
  const st = row.station_id ? stationMap.get(String(row.station_id)) : null;
  const cost = Number(row.original_cost || 0);
  const months = Math.max(1, Number(row.allocation_months || 12));
  const allocated = Math.min(cost, Math.max(0, Number(row.allocated_amount || 0)));
  const remaining = Math.max(0, cost - allocated);
  const isFullyAllocated = cost > 0 && remaining <= 0;
  const baseMonthly = Math.round(cost / months);
  const effectiveMonthly = isFullyAllocated ? 0 : Math.min(remaining, baseMonthly);
  const allocatedMonths = isFullyAllocated
    ? months
    : Math.min(months, Math.round(allocated / Math.max(1, baseMonthly)));

  return {
    ...row,
    code: row.tool_code,
    name: row.tool_name,
    category: 'PREPAID_242',
    station_code: st?.station_code || st?.code || (row.station_id ? String(row.station_id) : 'VP'),
    issue_date: row.start_date,
    total_value: cost,
    useful_months: months,
    total_months: months,
    monthly_amount: effectiveMonthly,
    allocated_amount: allocated,
    allocated_value: allocated,
    opening_accumulated: allocated,
    allocated_months: allocatedMonths,
    remaining_amount: remaining,
    is_fully_allocated: isFullyAllocated,
  };
};

export const fetchPrepaidTools = async ({ companyId, stationsById = [] } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page: 1, pageSize: 100, totalCount: 0 });
  }
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const { data, error } = await supabase
    .from('prepaid_tools')
    .select(PREPAID_TOOL_SELECT_COLUMNS)
    .eq('company_id', companyId)
    .order('start_date', { ascending: false });
  if (error) return buildServiceResponse({ error });
  const rows = (data || []).map((r) => normalizePrepaidToolRow(r, stationMap));
  return buildServiceResponse({ data: rows, page: 1, pageSize: rows.length || 50, totalCount: rows.length });
};

export const createPrepaidToolRemote = async (payload, stationsById = []) => {
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const cost = Math.round(Number(payload.original_cost ?? payload.total_value ?? 0));
  const rawAllocated = Math.round(
    Number(payload.allocated_amount ?? payload.allocated_value ?? payload.opening_accumulated ?? 0)
  );
  const allocated = Math.min(cost, Math.max(0, rawAllocated));
  const remaining = Math.max(0, cost - allocated);
  const months = Math.max(1, Number(payload.allocation_months ?? payload.useful_months ?? payload.total_months ?? 12));

  const insertRow = {
    company_id: payload.company_id,
    station_id: payload.station_id || null,
    tool_code: String(payload.tool_code || payload.code || `CCDC-${Date.now().toString().slice(-5)}`).trim(),
    tool_name: String(payload.tool_name || payload.name || 'CCDC / Chi phí trả trước').trim(),
    account_code: payload.account_code || '242',
    expense_account: payload.expense_account || (payload.station_id ? '6413' : '6423'),
    original_cost: cost,
    allocated_amount: allocated,
    remaining_amount: remaining,
    allocation_months: months,
    start_date: payload.start_date || payload.issue_date,
    purchase_invoice_id: payload.purchase_invoice_id || null,
    status: payload.status || (remaining <= 0 && cost > 0 ? 'FULLY_ALLOCATED' : 'ACTIVE'),
    note: payload.note || null,
    created_by: payload.created_by || null,
  };

  const { data, error } = await supabase
    .from('prepaid_tools')
    .insert([insertRow])
    .select(PREPAID_TOOL_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return normalizePrepaidToolRow(data, stationMap);
};

export const updatePrepaidToolRemote = async (id, updates, stationsById = []) => {
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const patch = {};
  if (updates.tool_code !== undefined || updates.code !== undefined) patch.tool_code = updates.tool_code ?? updates.code;
  if (updates.tool_name !== undefined || updates.name !== undefined) patch.tool_name = updates.tool_name ?? updates.name;
  if (updates.station_id !== undefined) patch.station_id = updates.station_id || null;
  if (updates.expense_account !== undefined) patch.expense_account = updates.expense_account;
  if (updates.original_cost !== undefined || updates.total_value !== undefined) {
    patch.original_cost = Math.max(0, Math.round(Number(updates.original_cost ?? updates.total_value)));
  }
  if (
    updates.allocated_amount !== undefined ||
    updates.allocated_value !== undefined ||
    updates.opening_accumulated !== undefined
  ) {
    patch.allocated_amount = Math.max(
      0,
      Math.round(Number(updates.allocated_amount ?? updates.allocated_value ?? updates.opening_accumulated))
    );
  }
  if (updates.remaining_amount !== undefined) {
    patch.remaining_amount = Math.max(0, Math.round(Number(updates.remaining_amount)));
  } else if (patch.original_cost !== undefined && patch.allocated_amount !== undefined) {
    patch.remaining_amount = Math.max(0, patch.original_cost - patch.allocated_amount);
  }
  if (updates.allocation_months !== undefined || updates.useful_months !== undefined || updates.total_months !== undefined) {
    patch.allocation_months = Math.max(
      1,
      Number(updates.allocation_months ?? updates.useful_months ?? updates.total_months)
    );
  }
  if (updates.status !== undefined) patch.status = updates.status;
  if (updates.note !== undefined) patch.note = updates.note;

  const { data, error } = await supabase
    .from('prepaid_tools')
    .update(patch)
    .eq('id', id)
    .select(PREPAID_TOOL_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return normalizePrepaidToolRow(data, stationMap);
};

// =============================================================================
// CRUD DB THẬT: bank_loans (Khế ước vay NH 341)
// =============================================================================

export const fetchBankLoans = async ({ companyId } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page: 1, pageSize: 100, totalCount: 0 });
  }
  const { data, error } = await supabase
    .from('bank_loans')
    .select(BANK_LOAN_SELECT_COLUMNS)
    .eq('company_id', companyId)
    .order('disbursement_date', { ascending: false });
  if (error) return buildServiceResponse({ error });
  return buildServiceResponse({
    data: data || [],
    page: 1,
    pageSize: data?.length || 50,
    totalCount: data?.length || 0,
  });
};

export const createBankLoanRemote = async (payload) => {
  const insertRow = {
    company_id: payload.company_id,
    station_id: payload.station_id || null,
    bank_name: String(payload.bank_name || '').trim(),
    sub_account: payload.sub_account || '3411',
    contract_no: String(payload.contract_no || '').trim(),
    credit_limit_total: Number(payload.credit_limit_total || 0),
    principal_amount: Number(payload.principal_amount || 0),
    interest_rate_yearly: Number(payload.interest_rate_yearly || 0),
    disbursement_date: payload.disbursement_date,
    due_date: payload.due_date,
    status: payload.status === 'PAID' ? 'SETTLED' : payload.status || 'ACTIVE',
    collateral_note: payload.collateral_note || null,
    purpose_note: payload.purpose_note || null,
    disbursement_voucher_id: payload.disbursement_voucher_id || null,
    created_by: payload.created_by || null,
  };
  const { data, error } = await supabase
    .from('bank_loans')
    .insert([insertRow])
    .select(BANK_LOAN_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return data;
};

export const updateBankLoanRemote = async (loanId, updates) => {
  const patch = {};
  const allowed = [
    'bank_name',
    'sub_account',
    'contract_no',
    'credit_limit_total',
    'principal_amount',
    'interest_rate_yearly',
    'disbursement_date',
    'due_date',
    'collateral_note',
    'purpose_note',
    'settled_date',
    'settled_amount',
    'disbursement_voucher_id',
    'settlement_voucher_id',
    'accrued_interest_total',
  ];
  allowed.forEach((k) => {
    if (updates[k] !== undefined) patch[k] = updates[k];
  });
  if (updates.status !== undefined) {
    patch.status = updates.status === 'PAID' ? 'SETTLED' : updates.status;
  }
  const { data, error } = await supabase
    .from('bank_loans')
    .update(patch)
    .eq('id', loanId)
    .select(BANK_LOAN_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return data;
};

// =============================================================================
// CRUD DB THẬT: b09_notes (Thuyết minh BCTC B09-DN theo fiscal_period)
// =============================================================================

export const fetchB09Notes = async ({ companyId, fiscalPeriod = null } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page: 1, pageSize: 20, totalCount: 0 });
  }
  let query = supabase
    .from('b09_notes')
    .select(B09_NOTE_SELECT_COLUMNS)
    .eq('company_id', companyId)
    .order('fiscal_period', { ascending: false });
  if (fiscalPeriod) query = query.eq('fiscal_period', fiscalPeriod);

  const { data, error } = await query;
  if (error) return buildServiceResponse({ error });
  return buildServiceResponse({
    data: data || [],
    page: 1,
    pageSize: data?.length || 20,
    totalCount: data?.length || 0,
  });
};

export const upsertB09NotesRemote = async ({ companyId, fiscalPeriod, notesPayload, updatedBy = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { company_id: companyId, fiscal_period: fiscalPeriod, notes_payload: notesPayload };
  }
  const { data, error } = await supabase
    .from('b09_notes')
    .upsert(
      [
        {
          company_id: companyId,
          fiscal_period: String(fiscalPeriod || new Date().getFullYear()),
          notes_payload: notesPayload || {},
          updated_by: updatedBy,
        },
      ],
      { onConflict: 'company_id,fiscal_period' }
    )
    .select(B09_NOTE_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return data;
};

export const invalidateReportCache = () => invalidateCachePrefix(REPORT_CACHE_PREFIX);
