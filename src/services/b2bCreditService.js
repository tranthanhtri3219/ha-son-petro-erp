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
import {
  RETAIL_POOL_CODE,
  normalizeTaxCodeDisplay,
  normalizeTaxCodeKey,
  isValidTaxCodeForPartnerCode,
  resolveCanonicalPartnerCode,
} from '../utils/partnerCodeNormalizer.js';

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
  'paid_amount',
  'payment_status',
  'paid_voucher_no',
  'payment_date',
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
  'paid_amount',
  'payment_status',
  'paid_voucher_no',
  'payment_date',
  'ledger_posted_at',
  'created_by',
  'version',
  'created_at',
].join(', ');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toValidUuidOrNull = (val) => {
  const s = String(val || '').trim();
  return UUID_RE.test(s) ? s : null;
};

const parseVehiclePlatesArray = (val) => {
  if (Array.isArray(val)) {
    return val.map((p) => String(p || '').trim().toUpperCase()).filter(Boolean);
  }
  return String(val || '')
    .split(/[,;\n]+/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
};

export const normalizeB2bCustomerRow = (c, fallbackPartner = null) => {
  if (!c) return null;
  const p = (c.partners && !Array.isArray(c.partners) ? c.partners : null) || fallbackPartner || null;
  const platesArr = parseVehiclePlatesArray(
    Array.isArray(c.vehicle_plates) && c.vehicle_plates.length > 0
      ? c.vehicle_plates
      : p?.allowed_plates || ''
  );
  const phoneVal = c.contact_phone || p?.phone || '';
  return {
    ...c,
    company_name: c.customer_name || p?.partner_name || '',
    customer_name: c.customer_name || p?.partner_name || '',
    opening_debt: Number(c.opening_balance ?? p?.opening_debit_131 ?? 0),
    opening_balance: Number(c.opening_balance ?? p?.opening_debit_131 ?? 0),
    phone: phoneVal,
    phone_number: phoneVal,
    contact_phone: phoneVal,
    address: c.address || p?.address || '',
    credit_limit_liters: Number(c.credit_limit_liters ?? p?.credit_limit_liters ?? 0),
    vehicle_plates: platesArr,
    allowed_plates: platesArr.join(', '),
    partner_type: p?.partner_type || c.partner_type || 'CUSTOMER',
    partner_id: c.partner_id || p?.id || null,
  };
};

export const B2B_CUSTOMER_WITH_PARTNER_SELECT = `${B2B_CUSTOMER_SELECT_COLUMNS}, partners(id, partner_code, partner_name, partner_type, address, phone, credit_limit_liters, allowed_plates, opening_debit_131, opening_credit_331)`;

export const fetchB2bCustomers = async ({ companyId, page = 1, pageSize = 500 } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  let { data, count, error } = await supabase
    .from('b2b_customers')
    .select(B2B_CUSTOMER_WITH_PARTNER_SELECT, { count: 'exact' })
    .eq('company_id', companyId)
    .order('customer_code', { ascending: true })
    .range(from, to);

  // Fallback nếu join partners bị chặn do schema cũ
  if (error && String(error.message || '').toLowerCase().includes('partners')) {
    const fallback = await supabase
      .from('b2b_customers')
      .select(B2B_CUSTOMER_SELECT_COLUMNS, { count: 'exact' })
      .eq('company_id', companyId)
      .order('customer_code', { ascending: true })
      .range(from, to);
    data = fallback.data;
    count = fallback.count;
    error = fallback.error;
  }

  if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

  const normalized = (data || []).map((c) => normalizeB2bCustomerRow(c)).filter(Boolean);
  return buildServiceResponse({
    data: normalized,
    page: safePage,
    pageSize: safeSize,
    totalCount: Number(count || 0),
  });
};

export const upsertPartnerRemote = async (payload = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    throw new Error('Chế độ hiện tại chưa kết nối Supabase.');
  }
  const companyId = toValidUuidOrNull(payload.company_id);
  if (!companyId) throw new Error('Thiếu company_id hợp lệ để lưu đối tác vào Supabase.');

  const partnerTypeRaw = String(payload.partner_type || 'CUSTOMER').trim().toUpperCase();
  const partnerType = ['CUSTOMER', 'SUPPLIER', 'BOTH'].includes(partnerTypeRaw)
    ? partnerTypeRaw
    : 'CUSTOMER';
  const cleanTax = normalizeTaxCodeDisplay(payload.tax_code || '');
  const rawFallbackCode = String(payload.partner_code || payload.customer_code || payload.code || '')
    .trim()
    .toUpperCase();
  const partnerCode = resolveCanonicalPartnerCode({
    tax_code: cleanTax,
    fallback_code: rawFallbackCode,
    is_retail_pool: Boolean(payload.is_retail_pool) || rawFallbackCode === RETAIL_POOL_CODE,
  });
  const partnerName = String(payload.partner_name || payload.company_name || payload.name || '').trim();
  if (!partnerCode || !partnerName) {
    throw new Error('Thiếu mã đối tác hoặc tên doanh nghiệp.');
  }

  const platesArr = parseVehiclePlatesArray(payload.allowed_plates ?? payload.vehicle_plates);
  const openingVal = Number(payload.opening_debit_131 ?? payload.opening_debt ?? payload.opening_balance ?? 0);
  const row = {
    company_id: companyId,
    station_id: toValidUuidOrNull(payload.station_id),
    partner_code: partnerCode,
    partner_name: partnerName,
    short_name: payload.short_name || null,
    tax_code: cleanTax || null,
    partner_type: partnerType,
    is_customer: partnerType === 'CUSTOMER' || partnerType === 'BOTH' || Boolean(payload.is_customer),
    is_supplier: partnerType === 'SUPPLIER' || partnerType === 'BOTH' || Boolean(payload.is_supplier),
    address: String(payload.address || '').trim() || null,
    phone: String(payload.phone || payload.phone_number || payload.contact_phone || '').trim() || null,
    credit_limit: Number(payload.credit_limit || 0),
    credit_limit_liters: Number(payload.credit_limit_liters || 0),
    payment_term_days: Math.max(0, Number(payload.payment_term_days || 15)),
    allowed_plates: platesArr.length > 0 ? platesArr.join(', ') : null,
    opening_debit_131: partnerType === 'SUPPLIER' ? 0 : openingVal,
    opening_credit_331: partnerType === 'SUPPLIER' ? Number(payload.opening_credit_331 ?? openingVal) : Number(payload.opening_credit_331 || 0),
    is_active: payload.is_active !== false,
  };

  let existingId = toValidUuidOrNull(payload.partner_id || payload.id);
  if (!existingId && cleanTax) {
    const { data: matchedByTax } = await supabase
      .from('partners')
      .select('id')
      .eq('company_id', companyId)
      .eq('tax_code', cleanTax)
      .limit(1)
      .maybeSingle();
    if (matchedByTax?.id) existingId = matchedByTax.id;
  }

  const query = existingId
    ? supabase
        .from('partners')
        .update(row)
        .eq('id', existingId)
        .eq('company_id', companyId)
        .select('*')
        .single()
    : supabase
        .from('partners')
        .upsert([row], { onConflict: 'company_id,partner_code' })
        .select('*')
        .single();

  const { data, error } = await query;
  if (error) throw new Error(`Không thể lưu đối tác "${partnerCode}" vào Supabase (partners): ${error.message}`);
  return {
    ...data,
    full_name: data.partner_name,
    company_name: data.partner_name,
    phone_number: data.phone || '',
  };
};

export const upsertB2bCustomerRemote = async (payload) => {
  const companyId = toValidUuidOrNull(payload.company_id);
  if (!companyId) throw new Error('Thiếu company_id hợp lệ để lưu khách hàng B2B.');
  const platesArr = parseVehiclePlatesArray(payload.vehicle_plates ?? payload.allowed_plates);
  const cleanTax = normalizeTaxCodeDisplay(payload.tax_code || '');
  const rawFallbackCode = String(payload.customer_code || '').trim().toUpperCase();
  const canonicalCode = resolveCanonicalPartnerCode({
    tax_code: cleanTax,
    fallback_code: rawFallbackCode,
    is_retail_pool: Boolean(payload.is_retail_pool) || rawFallbackCode === RETAIL_POOL_CODE,
  });
  const row = {
    company_id: companyId,
    station_id: toValidUuidOrNull(payload.station_id),
    partner_id: toValidUuidOrNull(payload.partner_id),
    customer_code: canonicalCode,
    customer_name: String(payload.customer_name || payload.company_name || '').trim(),
    tax_code: cleanTax || null,
    credit_limit: Number(payload.credit_limit || 0),
    payment_term_days: Math.max(0, Number(payload.payment_term_days || 15)),
    opening_balance: Number(payload.opening_balance ?? payload.opening_debt ?? 0),
    is_active: payload.is_active !== false,
    is_locked: Boolean(payload.is_locked),
    manual_unlock: Boolean(payload.manual_unlock),
    vehicle_plates: platesArr,
    contact_phone: String(payload.contact_phone || payload.phone_number || payload.phone || '').trim() || null,
    contract_no: payload.contract_no || null,
  };

  let existingId = toValidUuidOrNull(payload.id);
  if (!existingId && cleanTax) {
    const { data: matchedByTax } = await supabase
      .from('b2b_customers')
      .select('id')
      .eq('company_id', companyId)
      .eq('tax_code', cleanTax)
      .limit(1)
      .maybeSingle();
    if (matchedByTax?.id) existingId = matchedByTax.id;
  }

  const query = existingId
    ? supabase
        .from('b2b_customers')
        .update(row)
        .eq('id', existingId)
        .eq('company_id', companyId)
        .select(B2B_CUSTOMER_SELECT_COLUMNS)
        .single()
    : supabase
        .from('b2b_customers')
        .upsert([row], { onConflict: 'company_id,customer_code' })
        .select(B2B_CUSTOMER_SELECT_COLUMNS)
        .single();

  const { data, error } = await query;
  if (error) throw new Error(`Không thể lưu khách hàng "${row.customer_code}" vào Supabase (b2b_customers): ${error.message}`);
  return normalizeB2bCustomerRow(data);
};

/**
 * Chuẩn hóa hàng loạt Mã KH & Mã NCC hiện có trên Supabase -> Mã số thuế (MST).
 * - Giữ nguyên KH-LE và các đối tác không có MST hợp lệ.
 * - Khóa ngoại bảng khác dùng UUID `id` nên đổi mã `partner_code` / `customer_code` 100% an toàn, không gãy liên kết.
 * - Tự tránh đụng độ UNIQUE (company_id, partner_code/customer_code) nếu 2 dòng có cùng MST.
 */
export const migratePartnerCodesToTaxCodeRemote = async ({
  companyId,
  openingBalances = null,
} = {}) => {
  const safeCompanyId = toValidUuidOrNull(companyId);
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !safeCompanyId) {
    throw new Error('Cần kết nối Supabase với tài khoản doanh nghiệp hợp lệ để đồng bộ mã.');
  }

  const [{ data: partnerRows, error: pErr }, { data: customerRows, error: cErr }] = await Promise.all([
    supabase
      .from('partners')
      .select('id, partner_code, tax_code, partner_name')
      .eq('company_id', safeCompanyId)
      .order('created_at', { ascending: true })
      .limit(2000),
    supabase
      .from('b2b_customers')
      .select('id, partner_id, customer_code, tax_code, customer_name')
      .eq('company_id', safeCompanyId)
      .order('created_at', { ascending: true })
      .limit(2000),
  ]);

  if (pErr) throw new Error(`Không thể đọc danh sách partners: ${pErr.message}`);
  if (cErr) throw new Error(`Không thể đọc danh sách b2b_customers: ${cErr.message}`);

  // Bù chéo MST giữa partners <-> b2b_customers nếu 1 trong 2 bảng bị thiếu tax_code
  const partnerById = new Map((partnerRows || []).map((p) => [String(p.id), p]));
  const partnerByCode = new Map(
    (partnerRows || [])
      .filter((p) => p.partner_code)
      .map((p) => [String(p.partner_code).trim().toUpperCase(), p])
  );
  const customerByPartnerId = new Map(
    (customerRows || []).filter((c) => c.partner_id).map((c) => [String(c.partner_id), c])
  );
  const customerByCode = new Map(
    (customerRows || [])
      .filter((c) => c.customer_code)
      .map((c) => [String(c.customer_code).trim().toUpperCase(), c])
  );

  const enrichedPartners = (partnerRows || []).map((p) => {
    if (isValidTaxCodeForPartnerCode(p.tax_code)) return p;
    const linkedCust =
      customerByPartnerId.get(String(p.id)) ||
      customerByCode.get(String(p.partner_code || '').trim().toUpperCase());
    return linkedCust && isValidTaxCodeForPartnerCode(linkedCust.tax_code)
      ? { ...p, tax_code: linkedCust.tax_code }
      : p;
  });

  const enrichedCustomers = (customerRows || []).map((c) => {
    if (isValidTaxCodeForPartnerCode(c.tax_code)) return c;
    const linkedPartner =
      (c.partner_id ? partnerById.get(String(c.partner_id)) : null) ||
      partnerByCode.get(String(c.customer_code || '').trim().toUpperCase());
    return linkedPartner && isValidTaxCodeForPartnerCode(linkedPartner.tax_code)
      ? { ...c, tax_code: linkedPartner.tax_code }
      : c;
  });

  const buildMigrationPlan = (rows, codeField) => {
    const usedCodes = new Set();
    const updates = [];
    let skippedNoTax = 0;
    let skippedAlreadySynced = 0;

    // Ghi nhận trước các mã sẽ giữ nguyên (KH-LE, dòng không có MST hợp lệ, hoặc dòng đã dùng đúng MST)
    (rows || []).forEach((r) => {
      const currentCode = String(r[codeField] || '').trim().toUpperCase();
      const cleanTax = normalizeTaxCodeDisplay(r.tax_code || '');
      if (currentCode === RETAIL_POOL_CODE || !isValidTaxCodeForPartnerCode(cleanTax)) {
        if (currentCode) usedCodes.add(currentCode);
        return;
      }
      if (currentCode === cleanTax) {
        usedCodes.add(currentCode);
      }
    });

    (rows || []).forEach((r) => {
      const currentCode = String(r[codeField] || '').trim().toUpperCase();
      const cleanTax = normalizeTaxCodeDisplay(r.tax_code || '');
      if (currentCode === RETAIL_POOL_CODE || !isValidTaxCodeForPartnerCode(cleanTax)) {
        skippedNoTax += 1;
        return;
      }
      if (currentCode === cleanTax && String(r.tax_code || '').trim() === cleanTax) {
        skippedAlreadySynced += 1;
        return;
      }
      let targetCode = cleanTax;
      if (usedCodes.has(targetCode) && targetCode !== currentCode) {
        let suffix = 2;
        while (usedCodes.has(`${cleanTax}-${suffix}`)) {
          suffix += 1;
        }
        targetCode = `${cleanTax}-${suffix}`;
      }
      usedCodes.add(targetCode);
      updates.push({
        id: r.id,
        oldCode: currentCode,
        newCode: targetCode,
        cleanTax,
      });
    });

    return { updates, skippedNoTax, skippedAlreadySynced };
  };

  const partnerPlan = buildMigrationPlan(enrichedPartners, 'partner_code');
  const customerPlan = buildMigrationPlan(enrichedCustomers, 'customer_code');

  const errors = [];
  let updatedPartners = 0;
  let updatedCustomers = 0;

  for (const item of partnerPlan.updates) {
    const { error } = await supabase
      .from('partners')
      .update({ partner_code: item.newCode, tax_code: item.cleanTax })
      .eq('id', item.id)
      .eq('company_id', safeCompanyId);
    if (error) {
      errors.push(`partners(${item.oldCode} -> ${item.newCode}): ${error.message}`);
    } else {
      updatedPartners += 1;
    }
  }

  for (const item of customerPlan.updates) {
    const { error } = await supabase
      .from('b2b_customers')
      .update({ customer_code: item.newCode, tax_code: item.cleanTax })
      .eq('id', item.id)
      .eq('company_id', safeCompanyId);
    if (error) {
      errors.push(`b2b_customers(${item.oldCode} -> ${item.newCode}): ${error.message}`);
    } else {
      updatedCustomers += 1;
    }
  }

  // Chuẩn hóa luôn openingBalances.partners nếu có
  let updatedOpeningPartners = null;
  let updatedOpeningCount = 0;
  if (openingBalances && Array.isArray(openingBalances.partners)) {
    const nextOpeningPartners = openingBalances.partners.map((row) => {
      if (!row) return row;
      const cleanTax = normalizeTaxCodeDisplay(row.tax_code || '');
      if (!isValidTaxCodeForPartnerCode(cleanTax)) return row;
      const curCode = String(row.partner_code || row.partner_id || '').trim().toUpperCase();
      if (curCode === cleanTax && String(row.tax_code || '').trim() === cleanTax) {
        return row;
      }
      updatedOpeningCount += 1;
      return {
        ...row,
        tax_code: cleanTax,
        partner_code: cleanTax,
        partner_id: cleanTax,
      };
    });
    if (updatedOpeningCount > 0) {
      updatedOpeningPartners = nextOpeningPartners;
    }
  }

  invalidateCachePrefix(B2B_CACHE_PREFIX);
  return {
    ok: errors.length === 0,
    updatedPartners,
    updatedCustomers,
    updatedOpeningCount,
    updatedOpeningPartners,
    skippedNoTax: Math.max(partnerPlan.skippedNoTax, customerPlan.skippedNoTax),
    skippedAlreadySynced: Math.max(partnerPlan.skippedAlreadySynced, customerPlan.skippedAlreadySynced),
    taxKeyHelperCount: normalizeTaxCodeKey('0301234567').length,
    errors,
  };
};

export const saveB2bCustomerWithPartnerRemote = async (payload = {}) => {
  const companyId = toValidUuidOrNull(payload.company_id);
  if (!companyId) throw new Error('Thiếu company_id hợp lệ. Vui lòng đăng nhập lại.');

  const partnerTypeRaw = String(payload.partner_type || 'CUSTOMER').trim().toUpperCase();
  const partnerType = ['CUSTOMER', 'SUPPLIER', 'BOTH'].includes(partnerTypeRaw)
    ? partnerTypeRaw
    : 'CUSTOMER';

  const savedPartner = await upsertPartnerRemote({
    ...payload,
    id: toValidUuidOrNull(payload.partner_id),
    company_id: companyId,
    partner_type: partnerType,
    partner_code: payload.customer_code || payload.partner_code || payload.code,
    partner_name: payload.company_name || payload.customer_name || payload.name,
  });

  if (partnerType === 'SUPPLIER') {
    return { customer: null, partner: savedPartner };
  }

  const savedCustomer = await upsertB2bCustomerRemote({
    ...payload,
    company_id: companyId,
    partner_id: savedPartner?.id || toValidUuidOrNull(payload.partner_id),
    customer_code: savedPartner?.partner_code || payload.customer_code || payload.code,
    customer_name: savedPartner?.partner_name || payload.company_name || payload.customer_name,
  });

  invalidateCachePrefix(B2B_CACHE_PREFIX);
  return {
    customer: normalizeB2bCustomerRow(savedCustomer, savedPartner),
    partner: savedPartner,
  };
};

export const deleteOrArchiveB2bCustomerRemote = async ({
  companyId,
  customerId,
  archiveOnly = false,
  restoreOnly = false,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: true };
  }
  const safeCompanyId = toValidUuidOrNull(companyId);
  const safeId = toValidUuidOrNull(customerId);
  if (!safeCompanyId || !safeId) {
    throw new Error('ID khách hàng hoặc company_id không hợp lệ để cập nhật trên Supabase.');
  }

  if (restoreOnly) {
    const { data, error } = await supabase
      .from('b2b_customers')
      .update({ is_active: true, is_locked: false })
      .eq('id', safeId)
      .eq('company_id', safeCompanyId)
      .select(B2B_CUSTOMER_SELECT_COLUMNS)
      .single();
    if (error) throw new Error(error.message);
    invalidateCachePrefix(B2B_CACHE_PREFIX);
    return { ok: true, customer: normalizeB2bCustomerRow(data) };
  }

  if (archiveOnly) {
    const { data, error } = await supabase
      .from('b2b_customers')
      .update({ is_active: false, is_locked: true })
      .eq('id', safeId)
      .eq('company_id', safeCompanyId)
      .select(B2B_CUSTOMER_SELECT_COLUMNS)
      .single();
    if (error) throw new Error(error.message);
    invalidateCachePrefix(B2B_CACHE_PREFIX);
    return { ok: true, archived: true, customer: normalizeB2bCustomerRow(data) };
  }

  const { error } = await supabase
    .from('b2b_customers')
    .delete()
    .eq('id', safeId)
    .eq('company_id', safeCompanyId);
  if (error) throw new Error(error.message);
  invalidateCachePrefix(B2B_CACHE_PREFIX);
  return { ok: true };
};

export const deleteOrArchivePartnerRemote = async ({
  companyId,
  partnerId,
  archiveOnly = false,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: true };
  }
  const safeCompanyId = toValidUuidOrNull(companyId);
  const safeId = toValidUuidOrNull(partnerId);
  if (!safeCompanyId || !safeId) {
    throw new Error('ID đối tác hoặc company_id không hợp lệ để xóa trên Supabase.');
  }
  if (archiveOnly) {
    const { data, error } = await supabase
      .from('partners')
      .update({ is_active: false })
      .eq('id', safeId)
      .eq('company_id', safeCompanyId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return { ok: true, archived: true, partner: data };
  }
  const { error } = await supabase
    .from('partners')
    .delete()
    .eq('id', safeId)
    .eq('company_id', safeCompanyId);
  if (error) throw new Error(error.message);
  return { ok: true };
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

/**
 * Cập nhật nhanh trạng thái Hợp đồng công nợ (`contract_no`, `credit_limit`) cho 1 khách hàng B2B trên Supabase.
 * Dùng cho nút 1-chạm "Đánh dấu Khách HĐ" ↔ "Chuyển Vãng lai" tại màn hình Công nợ KH & NCC.
 */
export const updateB2bCustomerContractRemote = async ({
  companyId,
  customerId,
  contractNo = null,
  creditLimit = undefined,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: true };
  }
  const safeCompanyId = toValidUuidOrNull(companyId);
  const safeId = toValidUuidOrNull(customerId);
  if (!safeCompanyId || !safeId) {
    throw new Error('ID khách hàng hoặc company_id không hợp lệ để cập nhật hợp đồng B2B.');
  }
  const patch = {
    contract_no: contractNo ? String(contractNo).trim() : null,
    updated_at: new Date().toISOString(),
  };
  if (creditLimit !== undefined) {
    patch.credit_limit = Math.max(0, Math.round(Number(creditLimit || 0)));
  }
  const { data, error } = await supabase
    .from('b2b_customers')
    .update(patch)
    .eq('id', safeId)
    .eq('company_id', safeCompanyId)
    .select(B2B_CUSTOMER_SELECT_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  invalidateCachePrefix(B2B_CACHE_PREFIX);
  return { ok: true, customer: normalizeB2bCustomerRow(data) };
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

/**
 * Lấy danh sách phiếu lấy nhiên liệu B2B (CREDIT_SALE) của 1 trạm trong khung ngày ca trực
 * (mặc định từ ngày trước đến ngày chốt ca, chỉ lấy phiếu chưa gắn vào ca khác để kéo vào M16).
 */
export const fetchShiftB2bPickupsRemote = async ({
  companyId,
  stationId,
  dateFrom,
  dateTo,
  includeShiftLogId = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId || !stationId) {
    return { data: [], error: null };
  }
  let query = supabase
    .from('credit_transactions')
    .select(CREDIT_TX_SELECT_COLUMNS)
    .eq('company_id', companyId)
    .eq('station_id', stationId)
    .eq('tx_type', 'CREDIT_SALE')
    .order('tx_date', { ascending: true })
    .order('created_at', { ascending: true })
    .limit(300);

  if (dateFrom) query = query.gte('tx_date', dateFrom);
  if (dateTo) query = query.lte('tx_date', dateTo);

  const { data, error } = await query;
  if (error) return { data: [], error: error.message || 'Không thể tải phiếu lấy hàng B2B.' };

  const rows = (data || [])
    .filter((r) => !r.shift_log_id || (includeShiftLogId && String(r.shift_log_id) === String(includeShiftLogId)))
    .map((r) => ({
      ...r,
      customer_id: r.b2b_customer_id || r.partner_id || '',
      volume_liters: Number(r.liters || 0),
      amount: Number(r.amount || 0),
    }));
  return { data: rows, error: null };
};

/**
 * Đánh dấu các phiếu lấy hàng B2B đã được kéo vào 1 ca chốt M16 cụ thể (chống kéo trùng ở ca hôm sau).
 */
export const linkPickupsToShiftRemote = async (pickupIds = [], shiftLogId = null) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !shiftLogId) return { ok: true };
  const validIds = (Array.isArray(pickupIds) ? pickupIds : []).filter((id) => UUID_RE.test(String(id || '')));
  if (validIds.length === 0) return { ok: true };
  const { error } = await supabase
    .from('credit_transactions')
    .update({ shift_log_id: shiftLogId })
    .in('id', validIds);
  if (error) {
    console.warn('[b2bCreditService] linkPickupsToShiftRemote warning:', error.message);
    return { ok: false, error: error.message };
  }
  return { ok: true };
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
    const subtotal = Number(p.subtotal_amount || 0);
    const vatAmt = Number(p.vat_amount || 0);
    const itemsArr = Array.isArray(p.items) ? p.items : [];
    const firstItemName = itemsArr[0]?.name || itemsArr[0]?.item_name || itemsArr[0]?.ten || '';
    const autoDesc =
      p.description ||
      (firstItemName
        ? `${firstItemName}${itemsArr.length > 1 ? ` (+${itemsArr.length - 1} dòng)` : ''}`
        : p.seller_name || 'Hóa đơn mua vào');
    const inferredRate =
      p.vat_rate != null
        ? Number(p.vat_rate)
        : subtotal > 0 && vatAmt > 0
        ? [0, 5, 8, 10].reduce((best, r) =>
            Math.abs((vatAmt / subtotal) * 100 - r) < Math.abs((vatAmt / subtotal) * 100 - best) ? r : best
          , 10)
        : 0;
    const inferredDebit =
      p.debit_account ||
      (p.posting_mode === 'INVENTORY_STOCK'
        ? '1561'
        : p.posting_mode === 'ASSET_OR_TOOL'
        ? '211'
        : '641');
    return {
      ...p,
      serial: p.invoice_serial || '',
      description: autoDesc,
      debit_account: inferredDebit,
      vat_rate: inferredRate,
      payment_status: p.payment_status || 'UNPAID_331',
      payment_account: p.payment_account || '331',
      pre_tax_amount: subtotal,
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
