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
  includeDraft = false,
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
    if (!includeDraft) query = query.eq('doc_status', 'POSTED');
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

    const normalizedVault = (data || []).map((row) => ({
      ...(row.payload && typeof row.payload === 'object' ? row.payload : {}),
      ...row,
      amount: Number(row.total_amount ?? row.payload?.amount ?? 0),
      issue_date: row.voucher_date,
    }));

    // Hợp nhất thêm các chứng từ đã ghi sổ qua post_voucher_rpc trong bảng public.vouchers
    const seenNos = new Set(normalizedVault.map((v) => String(v.voucher_no || '').trim()));
    const vouchersRes = await fetchVouchers({
      companyId,
      periodFrom,
      periodTo,
      stationId,
      voucherType,
      page: safePage,
      pageSize: safeSize,
      bypassCache: true,
    });
    const mergedFromVouchers = (vouchersRes?.data || [])
      .filter((v) => v?.voucher_no && !seenNos.has(String(v.voucher_no).trim()))
      .map((v) => {
        const vLines = Array.isArray(v.voucher_lines) ? v.voucher_lines : [];
        const debits = [...new Set(vLines.map((l) => l.debit_account).filter(Boolean))].join(', ');
        const credits = [...new Set(vLines.map((l) => l.credit_account).filter(Boolean))].join(', ');
        return {
          id: v.id,
          voucher_id: v.id,
          voucher_no: v.voucher_no,
          voucher_type: v.voucher_type || 'NVK',
          voucher_date: v.voucher_date,
          issue_date: v.voucher_date,
          station_id: v.station_id || 'VP',
          reason: v.description || 'Chứng từ kế toán TT99',
          debit_account: debits,
          credit_account: credits,
          amount: Number(v.total_amount || 0),
          total_amount: Number(v.total_amount || 0),
          lines: vLines.map((l) => ({
            ...l,
            amount: Number(l.debit_amount || l.credit_amount || 0),
          })),
          attachment_paths: Array.isArray(v.attachment_paths) ? v.attachment_paths : [],
          doc_status: v.status || 'POSTED',
          status: v.status || 'POSTED',
          source_module: v.source_module || '',
          source_ref_id: v.source_ref_id || '',
          created_at: v.created_at,
        };
      });

    const combined = [...normalizedVault, ...mergedFromVouchers].sort((a, b) =>
      String(b.voucher_date || '').localeCompare(String(a.voucher_date || ''))
    );

    return buildServiceResponse({
      data: combined,
      page: safePage,
      pageSize: safeSize,
      totalCount: Math.max(Number(count || 0), Number(vouchersRes?.totalCount || 0), combined.length),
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
 * Xem chi tiết chứng từ + toàn bộ dòng định khoản + liên kết HĐĐT / kỳ khóa sổ (Migration 033).
 */
export const getVoucherDetailRpc = async (voucherId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: 'Chế độ cục bộ chưa hỗ trợ RPC chi tiết chứng từ.', mode: 'local' };
  }
  const { data, error } = await supabase.rpc('get_voucher_detail_rpc', {
    p_voucher_id: voucherId,
  });
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Bỏ ghi chứng từ theo chuẩn MISA (POSTED -> DRAFT) khi kỳ kế toán ĐANG MỞ (Migration 033).
 * Kỳ đã khóa sổ sẽ bị DB chặn và yêu cầu dùng Ghi đảo TT99.
 */
export const unpostVoucherRpc = async (
  voucherId,
  reason = 'Bỏ ghi chứng từ để chỉnh sửa (MISA)'
) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { voucher_id: voucherId, status: 'DRAFT' }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('unpost_voucher_rpc', {
    p_voucher_id: voucherId,
    p_reason: reason,
  });
  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
    invalidateCachePrefix('gdt_invoices:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Sửa thông tin chứng từ & các dòng định khoản khi chứng từ đang ở trạng thái DRAFT (Migration 033).
 */
export const updateDraftVoucherRpc = async (voucherId, payload = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { voucher_id: voucherId, status: 'DRAFT' }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('update_draft_voucher_rpc', {
    p_voucher_id: voucherId,
    p_voucher_date: payload.voucher_date || null,
    p_description: payload.description ?? null,
    p_partner_id: payload.partner_id || null,
    p_clear_partner: Boolean(payload.clear_partner),
    p_station_id: payload.station_id || null,
    p_clear_station: Boolean(payload.clear_station),
    p_lines: Array.isArray(payload.lines) && payload.lines.length > 0 ? payload.lines : null,
  });
  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
    invalidateCachePrefix('gdt_invoices:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Ghi sổ lại chứng từ đang ở trạng thái DRAFT -> POSTED (Migration 033).
 */
export const repostDraftVoucherRpc = async (voucherId) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { voucher_id: voucherId, status: 'POSTED' }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('repost_draft_voucher_rpc', {
    p_voucher_id: voucherId,
  });
  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
    invalidateCachePrefix('gdt_invoices:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Xóa chứng từ đang ở trạng thái DRAFT (tự trả hóa đơn GDT & chứng từ nguồn về UNPOSTED) (Migration 033).
 */
export const deleteDraftVoucherRpc = async (
  voucherId,
  reason = 'Xóa chứng từ chưa ghi sổ (MISA)'
) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { deleted_voucher_id: voucherId }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('delete_draft_voucher_rpc', {
    p_voucher_id: voucherId,
    p_reason: reason,
  });
  if (!error) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
    invalidateCachePrefix('gdt_invoices:');
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

/**
 * Tiện ích 1 chạm cho HĐĐT / chứng từ kỳ mở: Bỏ ghi -> Xóa nháp (trả nguồn về UNPOSTED sạch sẽ, không sinh phiếu NVK đảo).
 */
export const unpostAndDeleteVoucherRpc = async (
  voucherId,
  reason = 'Bỏ ghi & trả chứng từ về trạng thái chưa hạch toán (MISA)'
) => {
  const unpostRes = await unpostVoucherRpc(voucherId, reason);
  if (unpostRes.error) return unpostRes;
  return deleteDraftVoucherRpc(voucherId, reason);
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

const VOUCHER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toUuidOrNull = (val) => {
  const s = String(val || '').trim();
  return VOUCHER_UUID_RE.test(s) ? s : null;
};

const resolveStationUuid = (stationRef, stations = []) => {
  if (!stationRef) return null;
  const direct = toUuidOrNull(stationRef);
  if (direct) return direct;
  const key = String(stationRef).trim().toUpperCase();
  if (!key || key === 'VP' || key === 'ALL' || key === 'HEAD_OFFICE') return null;
  const matched = (Array.isArray(stations) ? stations : []).find(
    (s) =>
      String(s.station_code || s.code || '').trim().toUpperCase() === key ||
      String(s.id || '').trim().toUpperCase() === key
  );
  return toUuidOrNull(matched?.id);
};

const resolvePartnerUuid = (partnerRef, partnerName, partners = [], b2bCustomers = []) => {
  const partnerList = Array.isArray(partners) ? partners : [];
  const custList = Array.isArray(b2bCustomers) ? b2bCustomers : [];
  const direct = toUuidOrNull(partnerRef);
  if (direct) {
    // Đảm bảo UUID thuộc bảng partners; nếu lỡ truyền b2b_customers.id thì ánh xạ sang partner_id tương ứng
    if (partnerList.length === 0 || partnerList.some((p) => String(p.id) === direct)) {
      return direct;
    }
    const viaCust = custList.find((c) => String(c.id) === direct);
    if (viaCust?.partner_id && VOUCHER_UUID_RE.test(String(viaCust.partner_id))) {
      return viaCust.partner_id;
    }
  }
  const key = String(partnerRef || '').trim().toUpperCase();
  const nameKey = String(partnerName || '').trim().toUpperCase();
  if (!key && !nameKey) return null;
  const matchedPartner = partnerList.find((p) => {
    const pCode = String(p.partner_code || p.code || '').trim().toUpperCase();
    const pTax = String(p.tax_code || '').trim().toUpperCase();
    const pName = String(p.partner_name || p.full_name || p.company_name || p.name || '').trim().toUpperCase();
    return (key && (pCode === key || pTax === key)) || (nameKey && pName === nameKey);
  });
  if (matchedPartner?.id && VOUCHER_UUID_RE.test(String(matchedPartner.id))) {
    return matchedPartner.id;
  }
  const matchedCust = custList.find((c) => {
    const cCode = String(c.customer_code || '').trim().toUpperCase();
    const cTax = String(c.tax_code || '').trim().toUpperCase();
    const cName = String(c.company_name || c.customer_name || '').trim().toUpperCase();
    return (key && (cCode === key || cTax === key)) || (nameKey && cName === nameKey);
  });
  return toUuidOrNull(matchedCust?.partner_id);
};

const buildManualVoucherRpcPayload = ({
  voucherType = 'NVK',
  voucherDate,
  description = 'Chứng từ kế toán TT99',
  stationId = null,
  partnerId = null,
  partnerName = '',
  isInternalTransfer = false,
  isAuto = false,
  sourceModule = 'GeneralAccounting',
  sourceRefId = null,
  idempotencyKey = null,
  lines = [],
  entries = [],
  stations = [],
  partners = [],
  b2bCustomers = [],
} = {}) => {
  const sourceLines = Array.isArray(lines) && lines.length > 0 ? lines : Array.isArray(entries) ? entries : [];
  const safeLines = sourceLines
    .map((ln) => {
      const drAcc = String(ln.debit_account || '').trim();
      const crAcc = String(ln.credit_account || '').trim();
      const amt = Math.round(Number(ln.amount ?? ln.debit_amount ?? ln.credit_amount ?? 0));
      let lineStationUuid = resolveStationUuid(ln.station_id || ln.station_code || stationId, stations);
      if (!lineStationUuid && (/^(511|632|641)/.test(drAcc) || /^(511|632|641)/.test(crAcc))) {
        lineStationUuid = toUuidOrNull(stations?.[0]?.id);
      }
      const linePartnerUuid = resolvePartnerUuid(
        ln.partner_id || partnerId,
        ln.partner_name || partnerName,
        partners,
        b2bCustomers
      );
      return {
        description: String(ln.description || description || 'Chứng từ kế toán TT99').trim(),
        debit_account: drAcc,
        credit_account: crAcc,
        debit_amount: amt,
        credit_amount: amt,
        amount: amt,
        station_id: lineStationUuid,
        partner_id: linePartnerUuid,
        is_tax_valid: ln.is_tax_valid !== false,
        tax_non_deductible_b4: Boolean(ln.tax_non_deductible || ln.tax_non_deductible_b4 || drAcc.startsWith('811')),
        is_cit_deductible:
          ln.is_cit_deductible !== undefined
            ? Boolean(ln.is_cit_deductible)
            : !Boolean(ln.tax_non_deductible || drAcc.startsWith('811')),
        vat_group: Number(ln.vat_group || 1),
      };
    })
    .filter((l) => l.debit_account && l.credit_account && l.amount > 0);

  if (safeLines.length === 0) return null;

  const headerStationUuid = resolveStationUuid(stationId, stations) || safeLines[0]?.station_id || null;
  const headerPartnerUuid =
    resolvePartnerUuid(partnerId, partnerName, partners, b2bCustomers) || safeLines[0]?.partner_id || null;

  return {
    voucher_type: String(voucherType || 'NVK').trim().toUpperCase(),
    voucher_date: String(voucherDate || '').trim().slice(0, 10) || undefined,
    description: String(description || 'Chứng từ kế toán TT99').trim(),
    station_id: headerStationUuid,
    partner_id: headerPartnerUuid,
    is_internal_transfer: Boolean(isInternalTransfer),
    is_auto: Boolean(isAuto),
    source_module: sourceModule,
    source_ref_id: sourceRefId || null,
    idempotency_key: idempotencyKey || null,
    lines: safeLines,
  };
};

/**
 * Ghi sổ chứng từ kế toán thủ công / NVK / Thu Chi / Ngân hàng nguyên tử qua `post_voucher_rpc`
 * (tự động ánh xạ station_code -> UUID, partner_code/MST -> UUID trước khi gửi vào PostgreSQL).
 */
export const postManualVoucherBundleRemote = async (params = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }
  const payload = buildManualVoucherRpcPayload(params);
  if (!payload) {
    return { data: null, error: 'Chứng từ không có dòng định khoản hợp lệ (> 0 đ).', mode: 'supabase' };
  }
  return postVoucherRpc(payload);
};

/**
 * Ghi sổ hàng loạt các dòng sao kê ngân hàng (BC / BN) tốc độ cao qua Batch RPC `post_vouchers_batch_rpc`
 * (gửi lô 50 dòng/1 HTTP round-trip, giữ nguyên idempotency_key & bắt lỗi riêng từng dòng).
 */
export const postBankStatementEntriesRemote = async ({
  entries = [],
  bankAccount = '1121',
  sourceModule = 'BANK_RECONCILE',
  stations = [],
  partners = [],
  b2bCustomers = [],
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { postedEntries: [], postedVoucherNos: [], errors: [], mode: 'local' };
  }

  const postedEntries = [];
  const postedVoucherNos = [];
  const errors = [];
  const prepared = [];

  for (const item of Array.isArray(entries) ? entries : []) {
    const debitAcc = String(item.debit_account || '').trim();
    const creditAcc = String(item.credit_account || '').trim();
    const amt = Math.round(Number(item.amount || 0));

    if (!debitAcc || !creditAcc || amt <= 0) {
      errors.push({
        id: item.id,
        description: item.description || item.voucher_no,
        error: 'Thiếu TK Nợ/Có hoặc số tiền không hợp lệ (> 0).',
      });
      continue;
    }

    if (debitAcc === creditAcc) {
      errors.push({
        id: item.id,
        description: item.description || item.voucher_no,
        error: `TK Nợ (${debitAcc}) và TK Có (${creditAcc}) không được trùng nhau.`,
      });
      continue;
    }

    const isInflow = debitAcc === bankAccount || (debitAcc.startsWith('112') && !creditAcc.startsWith('112'));
    const isInternal = Boolean(
      item.is_internal_transfer ||
        (debitAcc.startsWith('112') && creditAcc.startsWith('112')) ||
        (debitAcc.startsWith('112') && creditAcc.startsWith('111')) ||
        (debitAcc.startsWith('111') && creditAcc.startsWith('112'))
    );
    const refPart = String(item.source_ref_id || item.voucher_no || item.id || '').trim().slice(0, 60);
    const hasRealBankRef = Boolean(refPart && !/^SK-\d+$/i.test(refPart) && !/^rec-stmt-/i.test(refPart));
    const descHash = String(item.description || '').trim().slice(0, 40);
    const idempKey = hasRealBankRef
      ? `bank-stmt:${bankAccount}:${item.entry_date}:${amt}:${refPart}`
      : `bank-stmt:${bankAccount}:${item.entry_date}:${debitAcc}:${creditAcc}:${amt}:${descHash}`;
    const rawDesc = String(item.description || `Sao kê ngân hàng ${bankAccount}`).trim();
    const enrichedDesc =
      hasRealBankRef && !rawDesc.toUpperCase().includes(refPart.toUpperCase())
        ? `${rawDesc} [Ref: ${refPart}]`
        : rawDesc;

    const payload = buildManualVoucherRpcPayload({
      voucherType: isInflow ? 'BC' : 'BN',
      voucherDate: item.entry_date,
      description: enrichedDesc,
      stationId: item.station_id || item.station_code || null,
      partnerId: item.partner_id || null,
      partnerName: item.partner_name || '',
      isInternalTransfer: isInternal,
      isAuto: false,
      sourceModule: item.source_module || sourceModule,
      sourceRefId: item.source_ref_id || null,
      idempotencyKey: idempKey,
      lines: [
        {
          debit_account: debitAcc,
          credit_account: creditAcc,
          amount: amt,
          description: enrichedDesc,
          station_id: item.station_id || item.station_code || null,
          partner_id: item.partner_id || null,
          partner_name: item.partner_name || '',
        },
      ],
      stations,
      partners,
      b2bCustomers,
    });

    if (!payload) {
      errors.push({
        id: item.id,
        description: item.description || item.voucher_no,
        error: 'Không tạo được dòng định khoản hợp lệ.',
      });
      continue;
    }
    prepared.push({ item, payload });
  }

  // Gửi theo lô 100 chứng từ / 1 HTTP request qua post_vouchers_batch_rpc (tối ưu Supabase Pro + timeout 120s)
  const CHUNK_SIZE = 100;
  for (let offset = 0; offset < prepared.length; offset += CHUNK_SIZE) {
    const chunk = prepared.slice(offset, offset + CHUNK_SIZE);
    const batchPayloads = chunk.map((c) => c.payload);
    const { data, error } = await supabase.rpc('post_vouchers_batch_rpc', {
      p_items: batchPayloads,
    });

    if (!error && Array.isArray(data?.results)) {
      data.results.forEach((r, idx) => {
        const entryObj = chunk[r.index ?? idx];
        if (!entryObj) return;
        if (r.ok && r.data) {
          const serverVoucherNo = r.data?.voucher_no || entryObj.item.voucher_no;
          postedEntries.push({ ...entryObj.item, voucher_no: serverVoucherNo });
          postedVoucherNos.push(serverVoucherNo);
        } else {
          errors.push({
            id: entryObj.item.id,
            description: entryObj.item.description || entryObj.item.voucher_no,
            error: r.error || 'Lỗi ghi sổ Supabase.',
          });
        }
      });
    } else {
      // Fallback an toàn nếu batch RPC lỗi kết nối tạm thời
      for (const { item, payload } of chunk) {
        const res = await postVoucherRpc(payload);
        if (res?.error) {
          errors.push({
            id: item.id,
            description: item.description || item.voucher_no,
            error: typeof res.error === 'string' ? res.error : res.error?.message || 'Lỗi ghi sổ Supabase.',
          });
        } else {
          const serverVoucherNo = res?.data?.voucher_no || item.voucher_no;
          postedEntries.push({ ...item, voucher_no: serverVoucherNo });
          postedVoucherNos.push(serverVoucherNo);
        }
      }
    }
  }

  if (postedEntries.length > 0) {
    invalidateCachePrefix(VOUCHER_CACHE_PREFIX);
    invalidateCachePrefix('reports:');
  }

  return { postedEntries, postedVoucherNos, errors, mode: 'supabase' };
};
