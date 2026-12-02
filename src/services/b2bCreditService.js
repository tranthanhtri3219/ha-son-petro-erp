/**
 * b2bCreditService.js — Tầng dịch vụ Công nợ B2B, Hóa đơn Mua/Bán, Đối chiếu 3 chiều & Realtime gộp Đợt 3B
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Single Source of Truth trên Supabase PostgreSQL (cột tường minh, phân trang theo kỳ)
 * - 1 kênh Realtime gộp 6 bảng kế toán lõi (lọc company_id, debounce 300ms) cho nhẹ RAM
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import {
  buildServiceResponse,
  getPaginationRange,
  invalidateCachePrefix,
} from './serviceUtils.js';

const B2B_CACHE_PREFIX = 'b2b_acct:';

export const B2B_CUSTOMER_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'partner_id',
  'customer_code',
  'customer_name',
  'tax_code',
  'credit_limit',
  'payment_term_days',
  'opening_balance',
  'is_active',
  'is_locked',
  'manual_unlock',
  'vehicle_plates',
  'contact_phone',
  'contract_no',
  'version',
  'created_at',
  'updated_at',
].join(', ');

export const CREDIT_TX_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'b2b_customer_id',
  'partner_id',
  'tx_type',
  'tx_date',
  'amount',
  'liters',
  'fuel_category_id',
  'vehicle_plate',
  'driver_name',
  'shift_log_id',
  'sales_invoice_id',
  'voucher_id',
  'note',
  'created_by',
  'version',
  'created_at',
].join(', ');

export const DAILY_RECON_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'recon_date',
  'egas_revenue',
  'm16_revenue',
  'einvoice_revenue',
  'matched_gdt_count',
  'variance_egas_m16',
  'variance_m16_einvoice',
  'status',
  'note',
  'reconciled_by',
  'reconciled_at',
  'version',
  'created_at',
  'updated_at',
].join(', ');

export const PURCHASE_INVOICE_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'gdt_invoice_id',
  'invoice_no',
  'invoice_serial',
  'invoice_form',
  'invoice_date',
  'supplier_id',
  'seller_tax_code',
  'seller_name',
  'subtotal_amount',
  'env_tax_amount',
  'vat_amount',
  'total_amount',
  'vat_group',
  'is_cit_deductible',
  'tax_exclusion_reason',
  'posting_mode',
  'items',
  'voucher_id',
  'attachment_path',
  'status',
  'ledger_posted_at',
  'created_by',
  'version',
  'created_at',
].join(', ');

export const SALES_INVOICE_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'gdt_invoice_id',
  'invoice_no',
  'invoice_serial',
  'invoice_form',
  'invoice_date',
  'customer_id',
  'buyer_tax_code',
  'buyer_name',
  'subtotal_amount',
  'env_tax_amount',
  'vat_amount',
  'total_amount',
  'vat_group',
  'is_cit_deductible',
  'tax_exclusion_reason',
  'is_retail_m16_matched',
  'shift_log_id',
  'reconciliation_id',
  'voucher_id',
  'cogs_voucher_id',
  'items',
  'status',
  'ledger_posted_at',
  'created_by',
  'version',
  'created_at',
].join(', ');

export const fetchB2bCustomers = async ({ companyId, page = 1, pageSize = 200 } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const { data, count, error } = await supabase
    .from('b2b_customers')
    .select(B2B_CUSTOMER_SELECT_COLUMNS, { count: 'exact' })
    .eq('company_id', companyId)
    .order('customer_code', { ascending: true })
    .range(from, to);

  if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

  const normalized = (data || []).map((c) => ({
    ...c,
    company_name: c.customer_name,
    opening_debt: Number(c.opening_balance || 0),
    phone: c.contact_phone || '',
  }));
  return buildServiceResponse({
    data: normalized,
    page: safePage,
    pageSize: safeSize,
    totalCount: Number(count || 0),
  });
};

export const upsertB2bCustomerRemote = async (payload) => {
  const row = {
    company_id: payload.company_id,
    station_id: payload.station_id || null,
    partner_id: payload.partner_id || null,
    customer_code: String(payload.customer_code || '').trim(),
    customer_name: String(payload.customer_name || payload.company_name || '').trim(),
    tax_code: payload.tax_code || null,
    credit_limit: Number(payload.credit_limit || 0),
    payment_term_days: Number(payload.payment_term_days || 30),
    opening_balance: Number(payload.opening_balance ?? payload.opening_debt ?? 0),
    is_active: payload.is_active !== false,
    is_locked: Boolean(payload.is_locked),
    manual_unlock: Boolean(payload.manual_unlock),
    vehicle_plates: Array.isArray(payload.vehicle_plates) ? payload.vehicle_plates : [],
    contact_phone: payload.contact_phone || payload.phone || null,
    contract_no: payload.contract_no || null,
  };

  const { data, error } = await supabase
    .from('b2b_customers')
    .upsert([row], { onConflict: 'company_id,customer_code' })
    .select(B2B_CUSTOMER_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return { ...data, company_name: data.customer_name, opening_debt: Number(data.opening_balance || 0) };
};

export const toggleB2bCustomerLockRemote = async (customerId, isLocked, manualUnlock = !isLocked) => {
  const { data, error } = await supabase
    .from('b2b_customers')
    .update({ is_locked: Boolean(isLocked), manual_unlock: Boolean(manualUnlock) })
    .eq('id', customerId)
    .select(B2B_CUSTOMER_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return { ...data, company_name: data.customer_name, opening_debt: Number(data.opening_balance || 0) };
};

export const fetchCreditTransactionsByPeriod = async ({
  companyId,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  b2bCustomerId = null,
  page = 1,
  pageSize = 200,
  stationsById = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));

  let query = supabase
    .from('credit_transactions')
    .select(CREDIT_TX_SELECT_COLUMNS, { count: 'exact' })
    .eq('company_id', companyId)
    .order('tx_date', { ascending: false })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (periodFrom) query = query.gte('tx_date', periodFrom);
  if (periodTo) query = query.lte('tx_date', periodTo);
  if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);
  if (b2bCustomerId) query = query.eq('b2b_customer_id', b2bCustomerId);

  const { data, count, error } = await query;
  if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

  const normalized = (data || []).map((tx) => {
    const st = tx.station_id ? stationMap.get(String(tx.station_id)) : null;
    return {
      ...tx,
      customer_id: tx.b2b_customer_id || tx.partner_id,
      station_code: st?.station_code || st?.code || 'VP',
      volume_liters: Number(tx.liters || 0),
    };
  });

  return buildServiceResponse({
    data: normalized,
    page: safePage,
    pageSize: safeSize,
    totalCount: Number(count || 0),
  });
};

export const createCreditTransactionRemote = async (payload) => {
  const txTypeRaw = String(payload.tx_type || 'CREDIT_SALE').toUpperCase();
  const mappedType = txTypeRaw === 'FUEL_PICKUP' ? 'CREDIT_SALE' : txTypeRaw;

  const row = {
    company_id: payload.company_id,
    station_id: payload.station_id || null,
    b2b_customer_id: payload.b2b_customer_id || null,
    partner_id: payload.partner_id || null,
    tx_type: ['CREDIT_SALE', 'PAYMENT', 'ADJUSTMENT', 'OPENING'].includes(mappedType)
      ? mappedType
      : 'CREDIT_SALE',
    tx_date: payload.tx_date,
    amount: Number(payload.amount || 0),
    liters: Number(payload.liters ?? payload.volume_liters ?? 0),
    fuel_category_id: payload.fuel_category_id || null,
    vehicle_plate: payload.vehicle_plate || null,
    driver_name: payload.driver_name || payload.receiver_name || null,
    shift_log_id: payload.shift_log_id || null,
    sales_invoice_id: payload.sales_invoice_id || null,
    voucher_id: payload.voucher_id || null,
    note: payload.note || null,
    created_by: payload.created_by || null,
    idempotency_key: payload.idempotency_key || null,
  };

  const { data, error } = await supabase
    .from('credit_transactions')
    .insert([row])
    .select(CREDIT_TX_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return { ...data, customer_id: data.b2b_customer_id || data.partner_id, volume_liters: Number(data.liters || 0) };
};

export const fetchDailyReconciliationsByPeriod = async ({
  companyId,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  page = 1,
  pageSize = 100,
  stationsById = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));

  let query = supabase
    .from('daily_reconciliations')
    .select(DAILY_RECON_SELECT_COLUMNS, { count: 'exact' })
    .eq('company_id', companyId)
    .order('recon_date', { ascending: false })
    .range(from, to);

  if (periodFrom) query = query.gte('recon_date', periodFrom);
  if (periodTo) query = query.lte('recon_date', periodTo);
  if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

  const { data, count, error } = await query;
  if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

  const normalized = (data || []).map((r) => {
    const st = r.station_id ? stationMap.get(String(r.station_id)) : null;
    return {
      ...r,
      date: r.recon_date,
      station_code: st?.station_code || st?.code || '',
      doc_status: r.status === 'CLOSED' || r.status === 'MATCHED' ? 'POSTED' : 'DRAFT',
    };
  });

  return buildServiceResponse({
    data: normalized,
    page: safePage,
    pageSize: safeSize,
    totalCount: Number(count || 0),
  });
};

export const upsertDailyReconciliationRemote = async (payload, stationsById = []) => {
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));
  const egasRev = Number(payload.egas_revenue || 0);
  const m16Rev = Number(payload.m16_revenue || 0);
  const einvRev = Number(payload.einvoice_revenue || 0);

  const row = {
    company_id: payload.company_id,
    station_id: payload.station_id,
    recon_date: payload.recon_date || payload.date,
    egas_revenue: egasRev,
    m16_revenue: m16Rev,
    einvoice_revenue: einvRev,
    matched_gdt_count: Number(payload.matched_gdt_count || 0),
    variance_egas_m16: Math.round((egasRev - m16Rev) * 100) / 100,
    variance_m16_einvoice: Math.round((m16Rev - einvRev) * 100) / 100,
    status: ['OPEN', 'MATCHED', 'VARIANCE', 'CLOSED'].includes(payload.status) ? payload.status : 'OPEN',
    note: payload.note || null,
    reconciled_by: payload.reconciled_by || null,
    reconciled_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('daily_reconciliations')
    .upsert([row], { onConflict: 'company_id,station_id,recon_date' })
    .select(DAILY_RECON_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  const st = data.station_id ? stationMap.get(String(data.station_id)) : null;
  return {
    ...data,
    date: data.recon_date,
    station_code: st?.station_code || st?.code || '',
    doc_status: data.status === 'CLOSED' || data.status === 'MATCHED' ? 'POSTED' : 'DRAFT',
  };
};

export const fetchPurchaseInvoicesByPeriod = async ({
  companyId,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  page = 1,
  pageSize = 100,
  stationsById = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));

  let query = supabase
    .from('purchase_invoices')
    .select(PURCHASE_INVOICE_SELECT_COLUMNS, { count: 'exact' })
    .eq('company_id', companyId)
    .order('invoice_date', { ascending: false })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (periodFrom) query = query.gte('invoice_date', periodFrom);
  if (periodTo) query = query.lte('invoice_date', periodTo);
  if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

  const { data, count, error } = await query;
  if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

  const normalized = (data || []).map((p) => {
    const st = p.station_id ? stationMap.get(String(p.station_id)) : null;
    return {
      ...p,
      serial: p.invoice_serial || '',
      pre_tax_amount: Number(p.subtotal_amount || 0),
      station_code: st?.station_code || st?.code || 'VP',
      doc_status: p.status === 'POSTED' || p.status === 'PAID' ? 'POSTED' : p.status,
      vat_deductible: ![2, 5].includes(Number(p.vat_group || 1)),
      tax_non_deductible_b4: p.is_cit_deductible === false,
      unique_key: `${p.seller_tax_code || ''}_${p.invoice_serial || ''}_${p.invoice_no || ''}`,
    };
  });

  return buildServiceResponse({
    data: normalized,
    page: safePage,
    pageSize: safeSize,
    totalCount: Number(count || 0),
  });
};

export const fetchSalesInvoicesByPeriod = async ({
  companyId,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  page = 1,
  pageSize = 100,
  stationsById = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const stationMap = new Map((stationsById || []).map((s) => [String(s.id), s]));

  let query = supabase
    .from('sales_invoices')
    .select(SALES_INVOICE_SELECT_COLUMNS, { count: 'exact' })
    .eq('company_id', companyId)
    .order('invoice_date', { ascending: false })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (periodFrom) query = query.gte('invoice_date', periodFrom);
  if (periodTo) query = query.lte('invoice_date', periodTo);
  if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

  const { data, count, error } = await query;
  if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

  const normalized = (data || []).map((s) => {
    const st = s.station_id ? stationMap.get(String(s.station_id)) : null;
    return {
      ...s,
      serial: s.invoice_serial || '',
      total_pre_tax: Number(s.subtotal_amount || 0),
      total_vat: Number(s.vat_amount || 0),
      station_code: st?.station_code || st?.code || 'VP',
      posted_to_ledger: Boolean(s.voucher_id || s.status === 'POSTED' || s.status === 'PAID'),
      unique_key: `${s.invoice_serial || ''}_${s.invoice_no || ''}`,
    };
  });

  return buildServiceResponse({
    data: normalized,
    page: safePage,
    pageSize: safeSize,
    totalCount: Number(count || 0),
  });
};

/**
 * 1 kênh Supabase Realtime gộp 6 bảng kế toán lõi Đợt 3B (lọc company_id, debounce 300ms).
 * Bảng gồm: purchase_invoices, sales_invoices, daily_reconciliations, credit_transactions, vouchers, bcc_settlements.
 */
export const subscribeAccountingCoreRealtime = (companyId, onChange) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return () => {};
  }

  let timer = null;
  const trigger = (payload) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      invalidateCachePrefix(B2B_CACHE_PREFIX);
      invalidateCachePrefix('vouchers:');
      invalidateCachePrefix('reports:');
      if (typeof onChange === 'function') {
        onChange(payload);
      }
    }, 300);
  };

  const tables = [
    'purchase_invoices',
    'sales_invoices',
    'daily_reconciliations',
    'credit_transactions',
    'vouchers',
    'bcc_settlements',
  ];

  let channel = supabase.channel(`accounting_core:${companyId}`);
  tables.forEach((table) => {
    channel = channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table,
        filter: `company_id=eq.${companyId}`,
      },
      trigger
    );
  });
  channel.subscribe();

  return () => {
    if (timer) clearTimeout(timer);
    try {
      supabase.removeChannel(channel);
    } catch {
      // ignore cleanup error
    }
  };
};
