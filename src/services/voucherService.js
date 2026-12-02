/**
 * voucherService.js — Tầng dịch vụ Chứng từ, Sổ Nhật ký chung, Kho chứng từ & Khóa kỳ (TT99/2025/TT-BTC)
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Liệt kê cột tường minh cho cả `vouchers` và `voucher_lines` (không dùng wildcard)
 * - Dùng `attachment_paths` (TEXT[]) kết nối Private Storage `erp-attachments` + rollback file mồ côi khi RPC lỗi
 * - Hỗ trợ đầy đủ 6 tham số của `reverse_voucher_rpc` (tự động gỡ liên kết GDT/PI/SI/BCC/Đợt 3A)
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import {
  buildServiceResponse,
  getPaginationRange,
  getCacheEntry,
  setCacheEntry,
  invalidateCachePrefix,
  createSignedAttachmentUrl,
  uploadPrivateAttachment,
  rollbackUploadedAttachments,
} from './serviceUtils.js';

const VOUCHER_CACHE_PREFIX = 'vouchers:';

export const VOUCHER_LINE_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'voucher_id',
  'line_no',
  'description',
  'debit_account',
  'credit_account',
  'debit_amount',
  'credit_amount',
  'partner_id',
  'fuel_category_id',
  'quantity',
  'unit_price',
  'is_tax_valid',
  'tax_non_deductible_b4',
  'vat_group',
  'is_cit_deductible',
  'created_at',
].join(', ');

export const VOUCHER_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'voucher_no',
  'voucher_type',
  'voucher_date',
  'status',
  'description',
  'partner_id',
  'total_amount',
  'adjusted_voucher_id',
  'reverses_entry_id',
  'is_reversed',
  'reversed_by',
  'requires_tax_amendment',
  'khbs_status',
  'is_internal_transfer',
  'is_auto',
  'source_module',
  'source_ref_id',
  'attachment_paths',
  'created_by',
  'posted_by',
  'posted_at',
  'version',
  'created_at',
  `voucher_lines(${VOUCHER_LINE_SELECT_COLUMNS})`,
].join(', ');

export const JOURNAL_ENTRY_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'voucher_id',
  'voucher_no',
  'entry_date',
  'debit_account',
  'credit_account',
  'amount',
  'debit_amount',
  'credit_amount',
  'partner_id',
  'description',
  'doc_status',
  'is_auto',
  'is_reversed',
  'reversed_by',
  'reverses_entry_id',
  'source_module',
  'vat_group',
  'is_cit_deductible',
  'tax_non_deductible_b4',
  'created_by',
  'version',
  'created_at',
].join(', ');

export const VOUCHER_VAULT_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'voucher_id',
  'voucher_no',
  'voucher_type',
  'voucher_date',
  'total_amount',
  'status',
  'payload',
  'attachment_paths',
  'is_printed',
  'created_by',
  'version',
  'created_at',
].join(', ');

/**
 * Truy vấn chứng từ kế toán PHÂN TRANG theo kỳ (periodFrom, periodTo) & trạm.
 * TUYỆT ĐỐI KHÔNG tải toàn bộ lịch sử nhiều năm vào RAM.
 */
export const fetchVouchers = async ({
  companyId = null,
  periodFrom,
  periodTo,
  stationId = 'ALL',
  voucherType = 'ALL',
  search = '',
  page = 1,
  pageSize = 50,
  localRecords = [],
  bypassCache = false,
} = {}) => {
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const cacheKey = `${VOUCHER_CACHE_PREFIX}${companyId || ''}:${periodFrom || ''}:${periodTo || ''}:${stationId}:${voucherType}:${search}:${safePage}:${safeSize}`;

  if (!bypassCache && isSupabaseMode()) {
    const cached = getCacheEntry(cacheKey, 20000);
    if (cached) return { ...cached, fromCache: true };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    const filtered = (localRecords || []).filter((v) => {
      const vDate = v.voucher_date || v.date || '';
      if (periodFrom && vDate && vDate < periodFrom) return false;
      if (periodTo && vDate && vDate > periodTo) return false;
      if (stationId && stationId !== 'ALL' && v.station_id && v.station_id !== stationId) return false;
      if (voucherType && voucherType !== 'ALL' && (v.type || v.voucher_type) !== voucherType) return false;
      if (search) {
        const q = search.toLowerCase();
        const hay = `${v.voucher_no || ''} ${v.description || ''} ${v.partner_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const paged = filtered.slice(from, to + 1);
    return buildServiceResponse({
      data: paged,
      page: safePage,
      pageSize: safeSize,
      totalCount: filtered.length,
    });
  }

  try {
    let query = supabase
      .from('vouchers')
      .select(VOUCHER_SELECT_COLUMNS, { count: 'exact' })
      .order('voucher_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (companyId) query = query.eq('company_id', companyId);
    if (periodFrom) query = query.gte('voucher_date', periodFrom);
    if (periodTo) query = query.lte('voucher_date', periodTo);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);
    if (voucherType && voucherType !== 'ALL') query = query.eq('voucher_type', voucherType);
    const cleanSearch = String(search || '').trim().replace(/[,%()]/g, '');
    if (cleanSearch) {
      query = query.or(`voucher_no.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%`);
    }

    const { data, count, error } = await query;
    if (error) {
      return buildServiceResponse({ page: safePage, pageSize: safeSize, error });
    }

    const response = buildServiceResponse({
      data: data || [],
      page: safePage,
      pageSize: safeSize,
      totalCount: count || 0,
    });
    setCacheEntry(cacheKey, response);
    return response;
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

/**
 * Truy vấn Sổ Nhật ký chung (`journal_entries`) phân trang theo kỳ kế toán.
 */
export const fetchJournalEntriesByPeriod = async ({
  companyId = null,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  accountCode = null,
  page = 1,
  pageSize = 200,
  stationsById = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }

  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const stationMap = new Map(
    (Array.isArray(stationsById) ? stationsById : []).map((s) => [String(s.id), s])
  );

  try {
    let query = supabase
      .from('journal_entries')
      .select(JOURNAL_ENTRY_SELECT_COLUMNS, { count: 'exact' })
      .order('entry_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (companyId) query = query.eq('company_id', companyId);
    if (periodFrom) query = query.gte('entry_date', periodFrom);
    if (periodTo) query = query.lte('entry_date', periodTo);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);
    if (accountCode) {
      query = query.or(`debit_account.eq.${accountCode},credit_account.eq.${accountCode}`);
    }

    const { data, count, error } = await query;
    if (error) {
      return buildServiceResponse({ page: safePage, pageSize: safeSize, error });
    }

    const normalized = (data || []).map((row) => {
      const st = row.station_id ? stationMap.get(String(row.station_id)) : null;
      return {
        ...row,
        station_code: st?.station_code || st?.code || 'VP',
        tax_non_deductible: Boolean(row.tax_non_deductible_b4 || row.is_cit_deductible === false),
        is_tax_valid: row.is_cit_deductible !== false,
      };
    });

    return buildServiceResponse({
      data: normalized,
      page: safePage,
      pageSize: safeSize,
      totalCount: Number(count || 0),
    });
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

/**
 * Truy vấn Kho lưu chứng từ (`voucher_vault`) phân trang theo kỳ kế toán.
 */
export const fetchVoucherVaultByPeriod = async ({
  companyId = null,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  voucherType = 'ALL',
  page = 1,
  pageSize = 100,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }

  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  try {
    let query = supabase
      .from('voucher_vault')
      .select(VOUCHER_VAULT_SELECT_COLUMNS, { count: 'exact' })
      .order('voucher_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (companyId) query = query.eq('company_id', companyId);
    if (periodFrom) query = query.gte('voucher_date', periodFrom);
    if (periodTo) query = query.lte('voucher_date', periodTo);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);
    if (voucherType && voucherType !== 'ALL') query = query.eq('voucher_type', voucherType);

    const { data, count, error } = await query;
    if (error) {
      return buildServiceResponse({ page: safePage, pageSize: safeSize, error });
    }

    const normalized = (data || []).map((row) => ({
      ...(row.payload && typeof row.payload === 'object' ? row.payload : {}),
      ...row,
      amount: Number(row.total_amount ?? row.payload?.amount ?? 0),
      issue_date: row.voucher_date,
    }));

    return buildServiceResponse({
      data: normalized,
      page: safePage,
      pageSize: safeSize,
      totalCount: Number(count || 0),
    });
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

/**
 * Upload hàng loạt tệp đính kèm chứng từ lên Private Bucket `erp-attachments`.
 * Tự rollback toàn bộ file đã upload nếu có 1 file thất bại.
 */
export const uploadVoucherAttachments = async ({
  files = [],
  companyId,
  stationSegment = 'VP',
  folder = 'vouchers',
  compressImage = true,
} = {}) => {
  const fileList = Array.from(files || []).filter(Boolean);
  if (fileList.length === 0) return { paths: [], error: null };

  const uploadedPaths = [];
  for (const file of fileList) {
    const res = await uploadPrivateAttachment({
      file,
      companyId,
      stationSegment,
      folder,
      compressImage,
    });
    if (res.error) {
      await rollbackUploadedAttachments(uploadedPaths);
      return { paths: [], error: res.error };
    }
    if (res.path) uploadedPaths.push(res.path);
  }
  return { paths: uploadedPaths, error: null };
};

/**
 * Ghi sổ chứng từ qua RPC `post_voucher_rpc` có kiểm tra khóa kỳ, cân Nợ/Có, Idempotency.
 * Nếu kèm `files`, tự động upload lên `erp-attachments` và rollback file mồ côi nếu RPC thất bại.
 */
export const postVoucherRpc = async (payload, uploadOptions = null) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }

  let uploadedPaths = [];
  let finalPayload = { ...payload };

  if (uploadOptions?.files && uploadOptions.files.length > 0) {
    const upRes = await uploadVoucherAttachments({
      files: uploadOptions.files,
      companyId: uploadOptions.companyId,
      stationSegment: uploadOptions.stationSegment || payload?.station_id || 'VP',
      folder: uploadOptions.folder || 'vouchers',
    });
    if (upRes.error) {
      return { data: null, error: upRes.error, mode: 'supabase' };
    }
    uploadedPaths = upRes.paths;
    const existing = Array.isArray(finalPayload.attachment_paths) ? finalPayload.attachment_paths : [];
    finalPayload = {
      ...finalPayload,
      attachment_paths: [...existing, ...uploadedPaths],
    };
  }

  const { data, error } = await supabase.rpc('post_voucher_rpc', { p_payload: finalPayload });
  if (error) {
    if (uploadedPaths.length > 0) {
      await rollbackUploadedAttachments(uploadedPaths);
    }
    return { data: null, error: error.message, mode: 'supabase' };
  }

  invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
  invalidateCachePrefix('reports:');
  return { data, error: null, mode: 'supabase', attachmentPaths: uploadedPaths };
};

/**
 * Ghi đảo / điều chỉnh chứng từ qua RPC `reverse_voucher_rpc` (đủ 6 tham số chuẩn Migration 004/010).
 * Tự động gỡ liên kết GDT / Purchase / Sales / BCC / Đợt 3A ở phía PostgreSQL.
 */
export const reverseVoucherRpc = async (
  voucherId,
  reason = 'Hủy / Ghi đảo chứng từ',
  adjustmentDate = null,
  idempotencyKey = null,
  options = {}
) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { voucherId, reason, adjustmentDate }, error: null, mode: 'local' };
  }

  const adjustmentKind = options?.adjustmentKind || options?.p_adjustment_kind || 'REVERSAL';
  const requiresTaxAmendment = Boolean(
    options?.requiresTaxAmendment ?? options?.p_requires_tax_amendment ?? false
  );

  const { data, error } = await supabase.rpc('reverse_voucher_rpc', {
    p_original_voucher_id: voucherId,
    p_adjustment_date: adjustmentDate,
    p_reason: reason,
    p_adjustment_kind: adjustmentKind,
    p_requires_tax_amendment: requiresTaxAmendment,
    p_idempotency_key: idempotencyKey,
  });

  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
    invalidateCachePrefix('gdt_invoices:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Ghi sổ chứng từ vận hành Đợt 3A (SHIFT_LOG, TANK_DELIVERY, TANK_LOSS, CASH_DEPOSIT, REQUEST)
 * qua RPC nguyên tử `post_operational_doc_to_ledger_rpc` (khóa FOR UPDATE, chống ghi trùng).
 */
export const postOperationalDocToLedgerRpc = async (docType, docId, options = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { docType, docId }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('post_operational_doc_to_ledger_rpc', {
    p_doc_type: String(docType || '').toUpperCase(),
    p_doc_id: docId,
    p_options: options || {},
  });
  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Khóa / cập nhật kỳ kế toán đồng bộ cả `period_locks` và `system_configs.accounting_lock_date`.
 */
export const lockAccountingPeriodRpc = async (lockDate, note = null) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { lock_date: lockDate, note }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('lock_accounting_period_rpc', {
    p_lock_date: lockDate || null,
    p_note: note || null,
  });
  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

export const approveRequestRpc = async ({
  requestId,
  expectedVersion,
  decision,
  rejectionReason = null,
  idempotencyKey = null,
}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { requestId, expectedVersion, decision }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('approve_request_rpc', {
    p_request_id: requestId,
    p_expected_version: expectedVersion,
    p_decision: decision,
    p_rejection_reason: rejectionReason,
    p_idempotency_key: idempotencyKey,
  });
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

export const getVoucherAttachmentSignedUrl = (attachmentPath) =>
  createSignedAttachmentUrl(attachmentPath, 300);
