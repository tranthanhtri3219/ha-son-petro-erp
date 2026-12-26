/**
 * stationCashRequestService.js — Tầng dịch vụ Supabase & Factory nghiệp vụ Đợt 3A (Migration 009)
 * Gồm:
 *   - Đề nghị chi / Phê duyệt (public.requests + create_request_rpc + approve_request_rpc)
 *   - Nộp tiền trạm (public.cash_deposits + submit_cash_deposit_rpc + confirm_cash_deposit_rpc)
 *   - Kiểm kê két tiền mặt (public.cash_count_logs + record_cash_count_rpc)
 *   - Tổng hợp số dư két toàn thời gian (get_station_safe_cash_summary_rpc — chống trừ trùng)
 *   - Realtime 3 bảng + Kênh gộp 6 bảng Đợt 3A (filter company_id, debounce 300ms)
 *   - Factory createStationOperationsActions(...) để nối siêu mỏng vào DataContext.jsx
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { computeShiftMetrics, computeNozzleReading, enrichTankMetrics } from '../utils/erpHelpers.js';
import { evaluateRequestAction } from '../utils/securityGuards.js';
import { validateStockAndTankNonNegative } from '../utils/tt99ComplianceEngine.js';
import { getTodayVN, toVNDateString } from '../utils/vnDate.js';
import { sameStationId, mapCanonicalFuelType } from './stationInfrastructureService.js';
import { fetchShiftLogs, submitShiftM16Remote, updateShiftM16Remote, deleteShiftM16Remote } from './shiftService.js';
import { fetchTankOperations, recordTankLossRemote, recordTankDeliveryRemote } from './tankOperationsService.js';
import {
  ATTACHMENT_FOLDERS,
  invalidateCachePrefix,
  uploadPrivateAttachment,
  deletePrivateAttachment,
  isForbiddenClientBlobOrDataUri,
} from './serviceUtils.js';

export const REQUEST_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'request_code',
  'request_type',
  'title',
  'beneficiary_info',
  'reason',
  'partner_id',
  'amount',
  'status',
  'is_tax_valid',
  'is_printed',
  'requester_name',
  'requester_email',
  'attachment_path',
  'attachment_name',
  'approvals',
  'checked_by',
  'approved_by',
  'approved_at',
  'rejection_reason',
  'disbursed_voucher_id',
  'disbursed_voucher_no',
  'ledger_posted_at',
  'purchase_order_id',
  'purchase_order_no',
  'linked_invoice_ids',
  'payment_line_items',
  'payment_method',
  'due_date',
  'beneficiary_bank_account',
  'beneficiary_bank_name',
  'approval_channel',
  'approval_proof_path',
  'created_by',
  'created_at',
  'updated_at',
  'version',
  'idempotency_key',
].join(',');

export const CASH_DEPOSIT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'shift_log_id',
  'deposit_date',
  'amount',
  'destination_type',
  'target_account_code',
  'depositor_name',
  'status',
  'confirmed_amount',
  'confirmed_by',
  'confirmed_by_name',
  'confirmed_at',
  'rejection_reason',
  'receipt_photo_path',
  'voucher_id',
  'voucher_no',
  'ledger_posted_at',
  'note',
  'created_by',
  'created_at',
  'updated_at',
  'version',
  'idempotency_key',
].join(',');

export const CASH_COUNT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'safe_account_code',
  'count_date',
  'book_amount',
  'actual_amount',
  'diff_amount',
  'denominations',
  'photo_path',
  'voucher_id',
  'voucher_no',
  'ledger_posted_at',
  'note',
  'created_by',
  'created_by_name',
  'created_at',
  'updated_at',
  'version',
  'idempotency_key',
].join(',');

export const STATION_OPS_REALTIME_TABLES = [
  'shift_logs',
  'tank_losses',
  'tank_deliveries',
  'requests',
  'cash_deposits',
  'cash_count_logs',
];

const sanitizePathOrNull = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || isForbiddenClientBlobOrDataUri(trimmed) || trimmed.includes('..')) {
    return null;
  }
  return trimmed;
};

const generateIdempotencyKey = (prefix = 'ops') => {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return `${prefix}:${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
};

const toLookupMap = (itemsOrMap) => {
  if (itemsOrMap instanceof Map) return itemsOrMap;
  const map = new Map();
  (Array.isArray(itemsOrMap) ? itemsOrMap : []).forEach((item) => {
    if (item?.id !== undefined && item?.id !== null) {
      map.set(String(item.id), item);
    }
  });
  return map;
};

export const normalizeRequestRow = (row, stationsOrMap = null) => {
  if (!row || typeof row !== 'object') return null;
  const stationsById = toLookupMap(stationsOrMap);
  const st = row.station_id ? stationsById.get(String(row.station_id)) : null;
  const attachPath = sanitizePathOrNull(row.attachment_path);

  return {
    ...row,
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id || null,
    station_code: row.station_code || st?.station_code || st?.code || '',
    station_name: row.station_name || st?.station_name || st?.name || 'Văn phòng Công ty',
    request_code: row.request_code || '',
    request_type: row.request_type || 'PAYMENT',
    title: row.title || '',
    beneficiary_info: row.beneficiary_info || '',
    reason: row.reason || '',
    amount: Number(row.amount ?? 0),
    status: row.status || 'PENDING',
    doc_status: row.doc_status || row.status || 'PENDING',
    is_tax_valid: row.is_tax_valid !== false,
    is_printed: Boolean(row.is_printed),
    requester_name: row.requester_name || '',
    requester_email: row.requester_email || '',
    attachment_path: attachPath,
    attachment_name: row.attachment_name || '',
    attachment_url: attachPath || '',
    approvals: Array.isArray(row.approvals) ? row.approvals : [],
    purchase_order_id: row.purchase_order_id || null,
    purchase_order_no: row.purchase_order_no || '',
    linked_invoice_ids: Array.isArray(row.linked_invoice_ids) ? row.linked_invoice_ids : [],
    payment_line_items: Array.isArray(row.payment_line_items) ? row.payment_line_items : [],
    payment_method: row.payment_method || 'BANK_TRANSFER',
    due_date: row.due_date || null,
    beneficiary_bank_account: row.beneficiary_bank_account || '',
    beneficiary_bank_name: row.beneficiary_bank_name || '',
    approval_channel: row.approval_channel || 'APP',
    approval_proof_path: sanitizePathOrNull(row.approval_proof_path),
    version: Number(row.version ?? 1),
  };
};

export const normalizeCashDepositRow = (row, stationsOrMap = null) => {
  if (!row || typeof row !== 'object') return null;
  const stationsById = toLookupMap(stationsOrMap);
  const st = row.station_id ? stationsById.get(String(row.station_id)) : null;
  const photoPath = sanitizePathOrNull(row.receipt_photo_path);

  return {
    ...row,
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id,
    station_code: row.station_code || st?.station_code || st?.code || '',
    station_name: row.station_name || st?.station_name || st?.name || '',
    shift_log_id: row.shift_log_id || null,
    shift_id: row.shift_log_id || null,
    deposit_date: row.deposit_date || '',
    deposited_at: row.deposit_date || '',
    amount: Number(row.amount ?? 0),
    confirmed_amount:
      row.confirmed_amount !== null && row.confirmed_amount !== undefined
        ? Number(row.confirmed_amount)
        : null,
    destination_type: row.destination_type || 'BANK',
    target_account_code: row.target_account_code || '1121.VCB',
    target_account: row.target_account_code || '1121.VCB',
    depositor_name: row.depositor_name || '',
    status: row.status || 'PENDING_CONFIRM',
    confirmed_by: row.confirmed_by || null,
    confirmed_by_name: row.confirmed_by_name || '',
    confirmed_at: row.confirmed_at || null,
    rejection_reason: row.rejection_reason || '',
    receipt_photo_path: photoPath,
    voucher_id: row.voucher_id || null,
    voucher_no: row.voucher_no || '',
    note: row.note || '',
    version: Number(row.version ?? 1),
  };
};

export const normalizeCashCountRow = (row, stationsOrMap = null) => {
  if (!row || typeof row !== 'object') return null;
  const stationsById = toLookupMap(stationsOrMap);
  const st = row.station_id ? stationsById.get(String(row.station_id)) : null;
  const photoPath = sanitizePathOrNull(row.photo_path);

  return {
    ...row,
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id || null,
    station_code: row.station_code || st?.station_code || st?.code || (row.station_id ? '' : 'VP'),
    station_name: row.station_name || st?.station_name || st?.name || 'Văn phòng Công ty',
    safe_account_code: row.safe_account_code || '',
    safe_account: row.safe_account_code || '',
    count_date: row.count_date || '',
    book_amount: Number(row.book_amount ?? 0),
    actual_amount: Number(row.actual_amount ?? 0),
    diff_amount: Number(row.diff_amount ?? 0),
    denominations: Array.isArray(row.denominations) ? row.denominations : [],
    photo_path: photoPath,
    voucher_id: row.voucher_id || null,
    voucher_no: row.voucher_no || '',
    note: row.note || '',
    created_by: row.created_by_name || row.created_by || '',
    created_by_id: row.created_by || null,
    created_by_name: row.created_by_name || '',
    version: Number(row.version ?? 1),
  };
};

/**
 * Tải song song requests, cash_deposits, cash_count_logs (cửa sổ 60 ngày)
 * và gọi get_station_safe_cash_summary_rpc() lấy số dư két tiền mặt toàn thời gian chính xác từ PostgreSQL.
 */
export const fetchStationCashAndRequests = async ({
  companyId = null,
  days = 60,
  stationId = 'ALL',
  stationsById = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return {
      requests: [],
      cashDeposits: [],
      cashCountLogs: [],
      safeCashSummary: [],
      error: null,
      mode: 'local',
    };
  }

  const fromDate =
    Number(days) > 0
      ? toVNDateString(new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000))
      : null;
  const fromIso = fromDate ? `${fromDate}T00:00:00+07:00` : null;

  try {
    let reqQuery = supabase
      .from('requests')
      .select(REQUEST_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(400);

    let depQuery = supabase
      .from('cash_deposits')
      .select(CASH_DEPOSIT_COLUMNS)
      .order('deposit_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(400);

    let countQuery = supabase
      .from('cash_count_logs')
      .select(CASH_COUNT_COLUMNS)
      .order('count_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(300);

    if (companyId) {
      reqQuery = reqQuery.eq('company_id', companyId);
      depQuery = depQuery.eq('company_id', companyId);
      countQuery = countQuery.eq('company_id', companyId);
    }
    if (fromIso) reqQuery = reqQuery.gte('created_at', fromIso);
    if (fromDate) {
      depQuery = depQuery.gte('deposit_date', fromDate);
      countQuery = countQuery.gte('count_date', fromDate);
    }
    if (stationId && stationId !== 'ALL') {
      reqQuery = reqQuery.eq('station_id', stationId);
      depQuery = depQuery.eq('station_id', stationId);
      countQuery = countQuery.eq('station_id', stationId);
    }

    const rpcParam = stationId && stationId !== 'ALL' ? { p_station_id: stationId } : { p_station_id: null };

    const [reqRes, depRes, countRes, safeRes] = await Promise.all([
      reqQuery,
      depQuery,
      countQuery,
      supabase.rpc('get_station_safe_cash_summary_rpc', rpcParam),
    ]);

    const errMsg =
      reqRes.error?.message ||
      depRes.error?.message ||
      countRes.error?.message ||
      safeRes.error?.message ||
      null;

    return {
      requests: (reqRes.data || []).map((r) => normalizeRequestRow(r, stationsById)).filter(Boolean),
      cashDeposits: (depRes.data || []).map((r) => normalizeCashDepositRow(r, stationsById)).filter(Boolean),
      cashCountLogs: (countRes.data || []).map((r) => normalizeCashCountRow(r, stationsById)).filter(Boolean),
      safeCashSummary: Array.isArray(safeRes.data)
        ? safeRes.data.map((row) => ({
            station_id: row.station_id,
            station_code: row.station_code || '',
            station_name: row.station_name || '',
            safe_cash_limit: Number(row.safe_cash_limit ?? 60000000),
            shift_net_cash: Number(row.shift_net_cash ?? 0),
            confirmed_deposit_amount: Number(row.confirmed_deposit_amount ?? 0),
            pending_deposit_amount: Number(row.pending_deposit_amount ?? 0),
            safe_cash_balance: Number(row.safe_cash_balance ?? 0),
            is_over_limit: Boolean(row.is_over_limit),
          }))
        : [],
      error: errMsg,
      mode: 'supabase',
    };
  } catch (err) {
    return {
      requests: [],
      cashDeposits: [],
      cashCountLogs: [],
      safeCashSummary: [],
      error: err?.message || 'Lỗi tải dữ liệu quỹ két và đề nghị chi',
      mode: 'supabase',
    };
  }
};

/**
 * Tải thêm lịch sử cũ hơn cho requests, cash_deposits, cash_count_logs.
 */
export const loadMoreStationCashAndRequests = async ({
  companyId = null,
  beforeDate = null,
  days = 60,
  stationId = 'ALL',
  stationsById = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !beforeDate) {
    return { requests: [], cashDeposits: [], cashCountLogs: [], error: null };
  }

  let lowerBound = null;
  if (Number(days) > 0) {
    const anchorMs = new Date(`${beforeDate}T00:00:00+07:00`).getTime();
    if (!Number.isNaN(anchorMs)) {
      lowerBound = toVNDateString(new Date(anchorMs - Number(days) * 24 * 60 * 60 * 1000));
    }
  }

  try {
    let reqQuery = supabase
      .from('requests')
      .select(REQUEST_COLUMNS)
      .lt('created_at', `${beforeDate}T00:00:00+07:00`)
      .order('created_at', { ascending: false })
      .limit(300);

    let depQuery = supabase
      .from('cash_deposits')
      .select(CASH_DEPOSIT_COLUMNS)
      .lt('deposit_date', beforeDate)
      .order('deposit_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(300);

    let countQuery = supabase
      .from('cash_count_logs')
      .select(CASH_COUNT_COLUMNS)
      .lt('count_date', beforeDate)
      .order('count_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(200);

    if (companyId) {
      reqQuery = reqQuery.eq('company_id', companyId);
      depQuery = depQuery.eq('company_id', companyId);
      countQuery = countQuery.eq('company_id', companyId);
    }
    if (lowerBound) {
      reqQuery = reqQuery.gte('created_at', `${lowerBound}T00:00:00+07:00`);
      depQuery = depQuery.gte('deposit_date', lowerBound);
      countQuery = countQuery.gte('count_date', lowerBound);
    }
    if (stationId && stationId !== 'ALL') {
      reqQuery = reqQuery.eq('station_id', stationId);
      depQuery = depQuery.eq('station_id', stationId);
      countQuery = countQuery.eq('station_id', stationId);
    }

    const [reqRes, depRes, countRes] = await Promise.all([reqQuery, depQuery, countQuery]);
    return {
      requests: (reqRes.data || []).map((r) => normalizeRequestRow(r, stationsById)).filter(Boolean),
      cashDeposits: (depRes.data || []).map((r) => normalizeCashDepositRow(r, stationsById)).filter(Boolean),
      cashCountLogs: (countRes.data || []).map((r) => normalizeCashCountRow(r, stationsById)).filter(Boolean),
      error: reqRes.error?.message || depRes.error?.message || countRes.error?.message || null,
    };
  } catch (err) {
    return {
      requests: [],
      cashDeposits: [],
      cashCountLogs: [],
      error: err?.message || 'Lỗi tải thêm lịch sử quỹ & đề nghị chi',
    };
  }
};

/**
 * Tạo đề nghị chi / tạm ứng (upload requests/, gọi create_request_rpc, rollback file nếu lỗi).
 */
export const createRequestRemote = async ({
  payload = {},
  attachmentFile = null,
  companyId,
  stationId = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }
  if (!companyId) throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi lập đề nghị.');

  let uploadedPath = null;
  try {
    let attachPath = sanitizePathOrNull(payload.attachment_path);
    let attachName = payload.attachment_name || null;

    if (attachmentFile) {
      const upRes = await uploadPrivateAttachment({
        file: attachmentFile,
        companyId,
        stationSegment: stationId || payload.station_id || 'VP',
        folder: ATTACHMENT_FOLDERS.REQUESTS,
        compressImage: true,
      });
      if (upRes.error || !upRes.path) {
        throw new Error(upRes.error || 'Không thể tải tệp đính kèm đề nghị lên Private Storage.');
      }
      uploadedPath = upRes.path;
      attachPath = upRes.path;
      attachName = attachName || attachmentFile.name || upRes.fileName;
    }

    const rpcPayload = {
      station_id: stationId ?? payload.station_id ?? null,
      request_type: payload.request_type || 'PAYMENT',
      prefix: payload.prefix || null,
      title: payload.title,
      amount: Math.round(Number(payload.amount || 0)),
      beneficiary_info: payload.beneficiary_info || null,
      reason: payload.reason || null,
      partner_id: payload.partner_id || null,
      is_tax_valid: payload.is_tax_valid !== undefined ? Boolean(payload.is_tax_valid) : true,
      attachment_path: attachPath,
      attachment_name: attachName,
      purchase_order_id: payload.purchase_order_id || null,
      purchase_order_no: payload.purchase_order_no || null,
      linked_invoice_ids: Array.isArray(payload.linked_invoice_ids) ? payload.linked_invoice_ids : [],
      payment_line_items: Array.isArray(payload.payment_line_items) ? payload.payment_line_items : [],
      payment_method: payload.payment_method || 'BANK_TRANSFER',
      due_date: payload.due_date || null,
      beneficiary_bank_account: payload.beneficiary_bank_account || null,
      beneficiary_bank_name: payload.beneficiary_bank_name || null,
      idempotency_key: payload.idempotency_key || generateIdempotencyKey('req'),
    };

    const { data, error } = await supabase.rpc('create_request_rpc', { p_payload: rpcPayload });
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      throw new Error(error.message || 'Lỗi lập phiếu đề nghị trên máy chủ.');
    }

    invalidateCachePrefix('requests:');
    return { data, error: null, uploadedPath, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    throw err instanceof Error ? err : new Error(String(err || 'Lỗi tạo phiếu đề nghị'));
  }
};

/**
 * Kiểm tra / Phê duyệt / Từ chối đề nghị chi qua approve_request_rpc (Maker-Checker + Optimistic Lock).
 */
export const approveRequestRemote = async ({
  requestId,
  expectedVersion = 1,
  decision,
  note = null,
  idempotencyKey = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('approve_request_rpc', {
    p_request_id: requestId,
    p_expected_version: Number(expectedVersion || 1),
    p_decision: decision,
    p_rejection_reason: note || null,
    p_idempotency_key: idempotencyKey || generateIdempotencyKey('reqact'),
  });
  if (error) {
    throw new Error(error.message || 'Lỗi xử lý phê duyệt đề nghị.');
  }
  invalidateCachePrefix('requests:');
  return { data, error: null, mode: 'supabase' };
};

/**
 * Báo nộp tiền từ két trạm (upload cash-deposits/, gọi submit_cash_deposit_rpc, rollback file nếu lỗi).
 */
export const submitCashDepositRemote = async ({
  payload = {},
  receiptFile = null,
  companyId,
  stationId,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }
  const targetStationId = stationId || payload.station_id;
  if (!companyId) throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi nộp tiền trạm.');
  if (!targetStationId) throw new Error('VALIDATION_ERROR: Thiếu station_id khi nộp tiền trạm.');

  let uploadedPath = null;
  try {
    let photoPath = sanitizePathOrNull(payload.receipt_photo_path);
    if (receiptFile) {
      const upRes = await uploadPrivateAttachment({
        file: receiptFile,
        companyId,
        stationSegment: targetStationId,
        folder: ATTACHMENT_FOLDERS.CASH_DEPOSITS,
        compressImage: true,
      });
      if (upRes.error || !upRes.path) {
        throw new Error(upRes.error || 'Không thể tải ảnh biên lai nộp tiền lên Private Storage.');
      }
      uploadedPath = upRes.path;
      photoPath = upRes.path;
    }

    const rpcPayload = {
      station_id: targetStationId,
      shift_log_id: payload.shift_log_id || payload.shift_id || null,
      deposit_date: payload.deposit_date || getTodayVN(),
      amount: Math.round(Number(payload.amount || 0)),
      destination_type: payload.destination_type || 'BANK',
      target_account_code: payload.target_account_code || payload.target_account || null,
      depositor_name: payload.depositor_name || null,
      receipt_photo_path: photoPath,
      note: payload.note || null,
      idempotency_key: payload.idempotency_key || generateIdempotencyKey('cashdep'),
    };

    const { data, error } = await supabase.rpc('submit_cash_deposit_rpc', { p_payload: rpcPayload });
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      throw new Error(error.message || 'Lỗi tạo phiếu nộp tiền trạm trên máy chủ.');
    }

    invalidateCachePrefix('cash:');
    invalidateCachePrefix('shifts:');
    return { data, error: null, uploadedPath, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    throw err instanceof Error ? err : new Error(String(err || 'Lỗi nộp tiền trạm'));
  }
};

/**
 * Kế toán / Giám đốc xác nhận hoặc từ chối phiếu nộp tiền qua confirm_cash_deposit_rpc.
 */
export const confirmCashDepositRemote = async ({
  depositId,
  expectedVersion = 1,
  decision = 'CONFIRMED',
  confirmedAmount = null,
  destinationType = null,
  targetAccountCode = null,
  note = null,
  idempotencyKey = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('confirm_cash_deposit_rpc', {
    p_deposit_id: depositId,
    p_expected_version: Number(expectedVersion || 1),
    p_decision: decision,
    p_confirmed_amount: confirmedAmount !== null && confirmedAmount !== undefined ? Number(confirmedAmount) : null,
    p_destination_type: destinationType || null,
    p_target_account_code: targetAccountCode || null,
    p_note: note || null,
    p_idempotency_key: idempotencyKey || generateIdempotencyKey('confdep'),
  });
  if (error) {
    throw new Error(error.message || 'Lỗi xác nhận phiếu nộp tiền.');
  }
  invalidateCachePrefix('cash:');
  invalidateCachePrefix('shifts:');
  return { data, error: null, mode: 'supabase' };
};

/**
 * Lưu biên bản kiểm kê két tiền mặt (upload cash-deposits/, gọi record_cash_count_rpc, rollback file nếu lỗi).
 */
export const recordCashCountRemote = async ({
  payload = {},
  photoFile = null,
  companyId,
  stationId = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }
  if (!companyId) throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi lưu biên bản kiểm kê két.');

  const resolvedStationId = stationId !== undefined ? stationId : payload.station_id ?? null;
  let uploadedPath = null;
  try {
    let photoPath = sanitizePathOrNull(payload.photo_path);
    if (photoFile) {
      const upRes = await uploadPrivateAttachment({
        file: photoFile,
        companyId,
        stationSegment: resolvedStationId || 'VP',
        folder: ATTACHMENT_FOLDERS.CASH_DEPOSITS,
        compressImage: true,
      });
      if (upRes.error || !upRes.path) {
        throw new Error(upRes.error || 'Không thể tải ảnh kiểm kê két sắt lên Private Storage.');
      }
      uploadedPath = upRes.path;
      photoPath = upRes.path;
    }

    const rpcPayload = {
      station_id: resolvedStationId,
      safe_account_code: payload.safe_account_code || payload.safe_account || '',
      count_date: payload.count_date || getTodayVN(),
      book_amount: Number(payload.book_amount ?? 0),
      actual_amount: Number(payload.actual_amount ?? 0),
      denominations: Array.isArray(payload.denominations) ? payload.denominations : [],
      photo_path: photoPath,
      note: payload.note || null,
      idempotency_key: payload.idempotency_key || generateIdempotencyKey('cashcnt'),
    };

    const { data, error } = await supabase.rpc('record_cash_count_rpc', { p_payload: rpcPayload });
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      throw new Error(error.message || 'Lỗi lưu biên bản kiểm kê két tiền mặt.');
    }

    invalidateCachePrefix('cash:');
    return { data, error: null, uploadedPath, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    throw err instanceof Error ? err : new Error(String(err || 'Lỗi kiểm kê két tiền mặt'));
  }
};

/**
 * Đăng ký Realtime cho 3 bảng requests, cash_deposits, cash_count_logs (lọc company_id, debounce 300ms).
 */
export const subscribeCashAndRequestsRealtime = (companyId, onChange, debounceMs = 300) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return () => {};
  }

  let timerId = null;
  const triggerDebounced = (payload) => {
    if (timerId) clearTimeout(timerId);
    timerId = setTimeout(() => {
      timerId = null;
      if (typeof onChange === 'function') {
        onChange(payload);
      }
    }, debounceMs);
  };

  const channel = supabase
    .channel(`realtime:cash_requests:${companyId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'requests', filter: `company_id=eq.${companyId}` },
      triggerDebounced
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'cash_deposits', filter: `company_id=eq.${companyId}` },
      triggerDebounced
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'cash_count_logs', filter: `company_id=eq.${companyId}` },
      triggerDebounced
    )
    .subscribe();

  return () => {
    if (timerId) clearTimeout(timerId);
    supabase.removeChannel(channel);
  };
};

/**
 * 1 kênh Realtime gộp cho toàn bộ 6 bảng Đợt 3A (giảm số kết nối WebSocket, lọc company_id, debounce 300ms).
 */
export const subscribeStationOperationsRealtime = (companyId, onChange, debounceMs = 300) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return () => {};
  }

  let timerId = null;
  const dirtyTables = new Set();

  const handleEvent = (tableName, payload) => {
    dirtyTables.add(tableName);
    if (timerId) clearTimeout(timerId);
    timerId = setTimeout(() => {
      const tables = Array.from(dirtyTables);
      dirtyTables.clear();
      timerId = null;
      if (typeof onChange === 'function') {
        onChange({ tables, lastPayload: payload });
      }
    }, debounceMs);
  };

  let channel = supabase.channel(`realtime:station_ops_3a:${companyId}`);
  STATION_OPS_REALTIME_TABLES.forEach((tbl) => {
    channel = channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: tbl, filter: `company_id=eq.${companyId}` },
      (payload) => handleEvent(tbl, payload)
    );
  });
  channel.subscribe();

  return () => {
    if (timerId) clearTimeout(timerId);
    supabase.removeChannel(channel);
  };
};

/**
 * Pure helper: Tính số dư két sắt trạm (Supabase mode đọc trực tiếp từ get_station_safe_cash_summary_rpc,
 * không rơi về INITIAL_STATIONS[0]; Local mode tính từ shiftLogs + openingBalances + manualJournalEntries).
 */
export const computeStationSafeCashBalance = ({
  stationCodeOrId,
  stations = [],
  initialStations = [],
  stationSafeCashSummary = [],
  openingBalances = null,
  shiftLogs = [],
  manualJournalEntries = [],
} = {}) => {
  if (isSupabaseMode()) {
    const stList = Array.isArray(stations) ? stations : [];
    const targetStation = stList.find(
      (s) =>
        s &&
        (s.code === stationCodeOrId ||
          s.station_code === stationCodeOrId ||
          sameStationId(s.id, stationCodeOrId) ||
          sameStationId(s.station_id, stationCodeOrId))
    );
    const summaryRow = (Array.isArray(stationSafeCashSummary) ? stationSafeCashSummary : []).find(
      (row) =>
        row &&
        (sameStationId(row.station_id, targetStation?.id || stationCodeOrId) ||
          (row.station_code &&
            (row.station_code === stationCodeOrId || row.station_code === targetStation?.station_code)))
    );
    const safeCash = Math.round(Number(summaryRow?.safe_cash_balance ?? 0));
    const safeLimit = Math.round(Number(summaryRow?.safe_cash_limit ?? targetStation?.safe_cash_limit ?? 60000000));
    return {
      safeCash,
      safeLimit,
      pendingDepositAmount: Math.round(Number(summaryRow?.pending_deposit_amount ?? 0)),
      confirmedDepositAmount: Math.round(Number(summaryRow?.confirmed_deposit_amount ?? 0)),
      shiftNetCash: Math.round(Number(summaryRow?.shift_net_cash ?? 0)),
      isOverLimit: Boolean(summaryRow?.is_over_limit ?? safeCash > safeLimit),
      stationCode: targetStation?.station_code || summaryRow?.station_code || '',
      stationName: targetStation?.station_name || summaryRow?.station_name || '',
      diffToLimit: safeLimit - safeCash,
      source: 'supabase_rpc',
    };
  }

  const stSource = Array.isArray(stations) && stations.length > 0 ? stations : initialStations;
  const targetStation =
    stSource.find(
      (s) =>
        s.code === stationCodeOrId ||
        s.station_code === stationCodeOrId ||
        String(s.id) === String(stationCodeOrId) ||
        s.station_id === stationCodeOrId
    ) || stSource[0];

  const stCode = targetStation?.station_code || targetStation?.code || 'HSP-CH01';
  const stId = targetStation?.id || 1;
  const safeLimit = Number(targetStation?.safe_cash_limit || 60000000);
  const opAccountCode = `1111-${stCode.replace('HSP-', '')}`;
  const accountsArr = Array.isArray(openingBalances)
    ? openingBalances
    : Array.isArray(openingBalances?.accounts)
    ? openingBalances.accounts
    : [];
  const opEntry = accountsArr.find(
    (o) => o?.account_code === opAccountCode || o?.accountCode === opAccountCode
  );
  const openingCash = opEntry
    ? Number(opEntry.opening_debit ?? opEntry.debitOpening ?? 0) -
      Number(opEntry.opening_credit ?? opEntry.creditOpening ?? 0)
    : 0;

  let netShiftCash = 0;
  (Array.isArray(shiftLogs) ? shiftLogs : [])
    .filter((sh) => sh && (sh.station_code === stCode || sameStationId(sh.station_id, stId)))
    .forEach((s) => {
      let egasRevenue = Number(s.egas_revenue || 0);
      if (egasRevenue === 0 && Array.isArray(s.nozzle_readings)) {
        egasRevenue = s.nozzle_readings.reduce(
          (sum, n) => sum + Math.max(0, (Number(n?.elec_close || 0) - Number(n?.elec_open || 0)) * Number(n?.unit_price || 0)),
          0
        );
      }
      const creditSales = Number(s.credit_sales_amount || 0);
      const posOrQr = Number(s.customer_bank_transfer || s.qr_transfer_collected || 0) + Number(s.pos_card_collected || 0);
      const cashSales = Math.max(0, Math.round(egasRevenue - creditSales - posOrQr));
      const expAmount = Number(s.shift_expense_amount || 0) + Number(s.pump_calibration_amount || 0);
      netShiftCash += cashSales - expAmount - Number(s.bank_deposited || 0);
    });

  const stManualCash = (Array.isArray(manualJournalEntries) ? manualJournalEntries : []).reduce((sum, j) => {
    if (!j) return sum;
    let diff = 0;
    if (j.debit_account === opAccountCode || (j.debit_account === '1111' && (j.station_code === stCode || j.station_id === stId))) diff += Number(j.amount || 0);
    if (j.credit_account === opAccountCode || (j.credit_account === '1111' && (j.station_code === stCode || j.station_id === stId))) diff -= Number(j.amount || 0);
    return sum + diff;
  }, 0);

  const safeCash = Math.max(0, Math.round(openingCash + netShiftCash + stManualCash));
  return {
    safeCash,
    safeLimit,
    pendingDepositAmount: 0,
    isOverLimit: safeCash > safeLimit,
    stationCode: stCode,
    stationName: targetStation?.station_name || targetStation?.name || stCode,
    diffToLimit: safeLimit - safeCash,
    source: 'local',
  };
};

/**
 * Tải trọn bộ 6 bảng Đợt 3A + số dư két toàn thời gian trong 1 lượt Promise.all.
 */
export const fetchAllStationOperationsBundle = async ({
  companyId,
  stationsById = null,
  tanksById = null,
  daysShift = 45,
  daysOther = 60,
} = {}) => {
  const [shiftsRes, tankOpsRes, cashReqRes] = await Promise.all([
    fetchShiftLogs({ companyId, days: daysShift, page: 1, pageSize: 100, stationsById, bypassCache: true }),
    fetchTankOperations({ companyId, days: daysOther, stationsById, tanksById }),
    fetchStationCashAndRequests({ companyId, days: daysOther, stationsById }),
  ]);
  return { shiftsRes, tankOpsRes, cashReqRes };
};

/**
 * Factory gom toàn bộ 9 handlers vận hành Đợt 3A để nối siêu mỏng vào DataContext.jsx.
 * - Supabase mode: gọi RPC nguyên tử + refresh state từ DB (0 Mock, 0 ghi localStorage).
 * - Local mode: giữ nguyên toàn bộ logic cục bộ cho 24/24 CI tests.
 */
export const createStationOperationsActions = ({
  getContextState,
  refreshStationOperations,
  refreshStationInfrastructure,
  logAuditEvent,
  generateVoucherNo,
  numberToVietnameseWords,
  uploadFieldEvidenceImage,
  setShiftLogs,
  setTankLogs,
  setTankDeliveries,
  setTankerReceipts,
  setRequests,
  setCashDeposits,
  setCashCountLogs,
  setManualJournalEntries,
  setVoucherVault,
}) => {
  const resolveStation = (rawStationId, rawStationCode, stations, fallbackStations = []) => {
    const list = Array.isArray(stations) ? stations : [];
    const matched = list.find(
      (st) =>
        sameStationId(st.id, rawStationId) ||
        (rawStationCode && (st.station_code === rawStationCode || st.code === rawStationCode))
    );
    if (matched) return matched;
    if (!isSupabaseMode()) return fallbackStations[0] || list[0] || null;
    return list[0] || null;
  };

  // 1. Chốt ca M16
  const createShiftLog = async (payload, fileObj = null) => {
    const ctx = getContextState();
    const { userProfile, stations, initialStations, currentRetailPrices, openingBalances, tankDeliveries, shiftLogs } = ctx;
    const rawTargetStationId = payload.station_id ?? userProfile?.station_id ?? null;
    const stationObj = resolveStation(rawTargetStationId, payload.station_code, stations, initialStations);
    if (!stationObj) {
      return { error: true, blocked: true, code: 'STATION_NOT_FOUND', message: 'Không tìm thấy trạm xăng hợp lệ để chốt ca.' };
    }

    if (isSupabaseMode()) {
      const companyId = userProfile?.company_id || stationObj.company_id;
      const computedLocal = computeShiftMetrics(
        {
          ...payload,
          station_id: stationObj.id,
          station_code: stationObj.station_code,
          station_name: stationObj.station_name,
          seller_name: payload.seller_name || userProfile?.full_name,
          shift_date: payload.shift_date || getTodayVN(),
          nozzle_readings: (payload.nozzle_readings || []).map((nz) => ({
            ...nz,
            locked_unit_price: nz.locked_unit_price || nz.unit_price || currentRetailPrices?.[nz.fuel_type] || 0,
            calibration_return_liters: Number(nz.calibration_return_liters || 0),
          })),
        },
        currentRetailPrices
      );

      const filesObj = {
        mechMeterFile: payload.mech_meter_file || null,
        depositReceiptFile: payload.deposit_receipt_file || null,
        extraFiles: [
          ...(Array.isArray(payload.extra_files) ? payload.extra_files : []),
          ...(fileObj ? [fileObj] : []),
        ],
        nozzlePhotoFilesByKey: payload.nozzle_photo_files || {},
        calibrationFilesByKey: payload.calibration_files || {},
        reportFileName: fileObj ? fileObj.name : payload.report_file_name || null,
      };

      try {
        const res = await submitShiftM16Remote({
          companyId,
          stationId: stationObj.id,
          files: filesObj,
          payload: {
            ...computedLocal,
            cash_collected: computedLocal.cash_sales_amount ?? computedLocal.cash_collected ?? 0,
            qr_collected: computedLocal.customer_bank_transfer ?? payload.qr_collected ?? 0,
            pos_collected: computedLocal.pos_card_collected ?? payload.pos_collected ?? 0,
            allow_negative_override: Boolean(payload.allow_negative_override ?? payload.allowNegativeOverride),
            override_reason: payload.override_reason ?? payload.overrideReason ?? '',
            post_to_ledger: Boolean(payload.post_to_ledger),
            idempotency_key: payload.idempotency_key,
          },
        });
        await Promise.all([
          typeof refreshStationOperations === 'function' ? refreshStationOperations({ silent: true }) : Promise.resolve(),
          typeof refreshStationInfrastructure === 'function' ? refreshStationInfrastructure({ silent: true }) : Promise.resolve(),
        ]);
        return {
          ...computedLocal,
          id: res?.data?.shift_id || computedLocal.id,
          shift_code: res?.data?.shift_code || '',
          cash_deposit_id: res?.data?.cash_deposit_id || null,
          idempotent_replay: Boolean(res?.data?.idempotent_replay),
          success: true,
        };
      } catch (err) {
        return {
          error: true,
          blocked: true,
          code: 'SHIFT_RPC_ERROR',
          message: err?.message || 'Không thể lưu chốt ca M16 lên máy chủ.',
        };
      }
    }

    // Local / Demo mode
    const targetStationId = stationObj.id;
    const stationCode = stationObj.station_code || stationObj.code;
    const shiftDate = payload.shift_date || getTodayVN();

    if (payload.enforceNonNegativeStock !== false) {
      const readings = Array.isArray(payload.nozzle_readings) ? payload.nozzle_readings : [];
      const soldByFuel = {};
      readings.forEach((nz) => {
        const fc = String(nz.fuel_type || nz.item_code || '').toUpperCase().replace(/-/g, '_');
        if (!fc) return;
        const computed = computeNozzleReading(nz, currentRetailPrices);
        const physicalOut = nz.is_internal
          ? Math.max(0, Number(computed.raw_elec_liters || 0) - Number(nz.venting_liters || 0) - Number(nz.calibration_return_liters || 0))
          : Math.max(0, Number(computed.sold_liters || 0));
        soldByFuel[fc] = (soldByFuel[fc] || 0) + physicalOut;
      });
      const invList = Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
      for (const [fc, outLit] of Object.entries(soldByFuel)) {
        if (outLit <= 0) continue;
        const openRow = invList.find(
          (i) => (i.station_id === stationCode || i.station_code === stationCode || sameStationId(i.station_id, targetStationId)) && String(i.item_code || i.fuel_code || '').toUpperCase().replace(/-/g, '_') === fc
        );
        if (!openRow && payload.available_liters_by_fuel?.[fc] === undefined) continue;
        const openQty = Number(openRow?.opening_qty || 0);
        const delivQty = (tankDeliveries || [])
          .filter((d) => (d.station_code === stationCode || sameStationId(d.station_id, targetStationId)) && String(d.item_code || '').toUpperCase().replace(/-/g, '_') === fc)
          .reduce((s, d) => s + Number(d.liters || 0), 0);
        const priorSoldQty = (shiftLogs || [])
          .filter((s) => s.station_code === stationCode || sameStationId(s.station_id, targetStationId))
          .flatMap((s) => s.nozzle_readings || [])
          .filter((nz) => String(nz.fuel_type || nz.item_code || '').toUpperCase().replace(/-/g, '_') === fc)
          .reduce((s, nz) => {
            const c = computeNozzleReading(nz);
            const lit = nz.is_internal
              ? Math.max(0, Number(c.raw_elec_liters || 0) - Number(nz.venting_liters || 0) - Number(nz.calibration_return_liters || 0))
              : Math.max(0, Number(c.sold_liters || 0));
            return s + lit;
          }, 0);
        const effAvail = payload.available_liters_by_fuel?.[fc] !== undefined
          ? Number(payload.available_liters_by_fuel[fc])
          : Math.max(0, openQty + delivQty - priorSoldQty);

        const stockCheck = validateStockAndTankNonNegative({
          itemLabel: `${fc} (${stationCode})`,
          openingQty: effAvail,
          inboundQty: 0,
          outboundQty: outLit,
          roleCode: userProfile?.role_code,
          allowNegativeOverride: Boolean(payload.allowNegativeOverride),
          overrideReason: payload.overrideReason || '',
        });
        if (!stockCheck.allowed) {
          return { error: true, blocked: true, code: stockCheck.code, message: stockCheck.message };
        }
        if (stockCheck.overridden) {
          logAuditEvent({
            action: 'NEGATIVE_STOCK_OVERRIDE',
            action_name: `Phê duyệt ghi đè âm tồn kho M16 (${fc} - ${stationCode})`,
            module: 'ShiftLogs',
            doc_id: `M16-${stationCode}-${shiftDate}`,
            doc_name: `${fc} (${stationCode})`,
            details: stockCheck.auditNote,
          });
        }
      }
    }

    const newShift = computeShiftMetrics(
      {
        id: Date.now(),
        station_id: stationObj.id,
        station_code: stationObj.station_code,
        station_name: stationObj.station_name,
        manager_name: userProfile?.full_name,
        seller_name: payload.seller_name || userProfile?.full_name,
        shift_date: shiftDate,
        shift_type: payload.shift_type || 'CA_SANG',
        shift_time_label: payload.shift_time_label || `Chốt ca ngày ${shiftDate}`,
        is_price_change_shift: Boolean(payload.is_price_change_shift),
        opening_cash_balance: Number(payload.opening_cash_balance || 0),
        customer_bank_transfer: Number(payload.customer_bank_transfer || 0),
        pump_calibration_amount: Number(payload.pump_calibration_amount || 0),
        shift_expense_amount: Number(payload.shift_expense_amount || 0),
        debt_collected_amount: Number(payload.debt_collected_amount || 0),
        bank_deposited: Number(payload.bank_deposited || 0),
        bank_deposit_status: Number(payload.bank_deposited || 0) > 0 ? 'PENDING_CONFIRM' : null,
        deposit_receipt_img: payload.deposit_receipt_img || null,
        mech_meter_img: payload.mech_meter_img || null,
        report_file_name: fileObj ? fileObj.name : 'Bang_giao_ca.xlsx',
        note: payload.note || '',
        nozzle_readings: (payload.nozzle_readings || []).map((nz) => ({
          ...nz,
          locked_unit_price: nz.locked_unit_price || nz.unit_price || currentRetailPrices?.[nz.fuel_type] || 0,
          price_adjustment_id: nz.price_adjustment_id || null,
          calibration_return_liters: Number(nz.calibration_return_liters || 0),
          calibration_reason: nz.calibration_reason || nz.calibration_note || '',
        })),
        lube_sales: payload.lube_sales || [],
        shift_credit_items: payload.shift_credit_items || [],
      },
      currentRetailPrices
    );
    setShiftLogs((prev) => [newShift, ...prev]);
    return newShift;
  };

  // 2. Xác nhận nộp tiền từ ca / phiếu nộp tiền
  const confirmCashDeposit = async ({
    depositId,
    expectedVersion = 1,
    decision = 'CONFIRMED',
    confirmedAmount = null,
    destinationType = 'BANK',
    targetAccountCode = '1121.VCB',
    note = '',
  }) => {
    const ctx = getContextState();
    const { cashDeposits } = ctx;
    const dep = (Array.isArray(cashDeposits) ? cashDeposits : []).find((d) => String(d.id) === String(depositId));
    if (isSupabaseMode()) {
      const res = await confirmCashDepositRemote({
        depositId,
        expectedVersion: dep?.version ?? expectedVersion,
        decision,
        confirmedAmount,
        destinationType,
        targetAccountCode: destinationType === 'OFFICE_CASH' ? '1111-VP' : targetAccountCode,
        note,
      });
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      return { success: true, data: res?.data };
    }
    if (dep?.shift_log_id || dep?.shift_id) {
      return confirmShiftBankDeposit(dep.shift_log_id || dep.shift_id, destinationType, targetAccountCode, confirmedAmount, note);
    }
    setCashDeposits((prev) =>
      (Array.isArray(prev) ? prev : []).map((d) =>
        String(d.id) === String(depositId)
          ? { ...d, status: decision, confirmed_amount: confirmedAmount ?? d.amount, note: note || d.note }
          : d
      )
    );
    return { success: true };
  };

  const confirmShiftBankDeposit = async (
    shiftId,
    targetDestination = 'BANK',
    targetAccount = '1121.VCB',
    actualAmount = null,
    noteText = ''
  ) => {
    const ctx = getContextState();
    const { userProfile, cashDeposits } = ctx;

    if (isSupabaseMode()) {
      const pendingDep = (Array.isArray(cashDeposits) ? cashDeposits : []).find(
        (cd) => String(cd.shift_log_id || cd.shift_id) === String(shiftId) && cd.status === 'PENDING_CONFIRM'
      );
      if (!pendingDep) {
        throw new Error('Không tìm thấy phiếu nộp tiền đang chờ xác nhận (PENDING_CONFIRM) của ca này!');
      }
      return confirmCashDeposit({
        depositId: pendingDep.id,
        expectedVersion: pendingDep.version || 1,
        decision: 'CONFIRMED',
        confirmedAmount: actualAmount !== null && actualAmount !== undefined ? Number(actualAmount) : pendingDep.amount,
        destinationType: targetDestination,
        targetAccountCode: targetDestination === 'OFFICE_CASH' ? '1111-VP' : targetAccount,
        note: noteText,
      });
    }

    // Local / Demo mode
    let targetShift = null;
    const confirmedAmt = actualAmount !== null && actualAmount !== undefined ? Number(actualAmount) : null;

    setShiftLogs((prev) =>
      prev.map((s) => {
        if (s.id === shiftId || String(s.id) === String(shiftId)) {
          const finalAmount = confirmedAmt !== null && confirmedAmt > 0 ? confirmedAmt : Number(s.bank_deposited || 0);
          targetShift = {
            ...s,
            bank_deposited: finalAmount,
            bank_deposit_status: 'CONFIRMED',
            bank_confirmed_at: new Date().toISOString(),
            bank_confirmed_by: userProfile?.full_name,
            target_destination: targetDestination,
            target_bank_account: targetDestination === 'OFFICE_CASH' ? '1111-VP' : targetAccount,
          };
          return targetShift;
        }
        return s;
      })
    );

    if (targetShift) {
      const amountToPost = confirmedAmt !== null && confirmedAmt > 0 ? confirmedAmt : Math.round(Number(targetShift.bank_deposited || 0));
      const isOfficeCash = targetDestination === 'OFFICE_CASH';
      const debitAcc = isOfficeCash ? '1111-VP' : (targetAccount || '1121.VCB');
      const stCode = targetShift.station_code || 'HSP-CH01';
      const stationCreditAccount = stCode.startsWith('1111') ? stCode : (stCode.startsWith('HSP-') ? `1111-${stCode.replace('HSP-', '')}` : `1111.${stCode}`);
      const voucherPrefix = isOfficeCash ? 'PT' : 'BC';
      const voucherNo = generateVoucherNo
        ? generateVoucherNo(voucherPrefix)
        : `${voucherPrefix}-${targetShift.station_code}-${Date.now().toString().slice(-4)}`;

      setManualJournalEntries((prev) => prev.filter((je) => !(je.shift_id === targetShift.id && je.debit_account === '113')));
      const confirmVoucher = {
        id: `je-shift-confirm-${Date.now()}`,
        entry_date: getTodayVN(),
        voucher_no: voucherNo,
        source_module: isOfficeCash ? 'Nhập Quỹ Tiền Mặt Văn Phòng' : 'Xác nhận Báo Có Ngân Hàng',
        station_code: targetShift.station_code,
        description: isOfficeCash
          ? `Nhập quỹ tiền mặt VP từ két sắt trạm ${targetShift.station_name} ca ${targetShift.shift_date} (Nợ 1111-VP / Có ${stationCreditAccount})`
          : `Báo Có Ngân hàng ${debitAcc} tiền nộp từ két sắt trạm ${targetShift.station_name} ca ${targetShift.shift_date} (Nợ ${debitAcc} / Có ${stationCreditAccount})`,
        debit_account: debitAcc,
        credit_account: stationCreditAccount,
        partner_id: targetShift.station_code,
        partner_name: isOfficeCash ? 'Quỹ Văn Phòng' : `Ngân hàng ${debitAcc}`,
        amount: amountToPost,
        is_tax_valid: true,
        rounding_diff: 0,
        is_auto: true,
        status: 'CONFIRMED',
        shift_id: targetShift.id,
      };
      setManualJournalEntries((prev) => [confirmVoucher, ...prev]);

      if (typeof setVoucherVault === 'function') {
        setVoucherVault((prev) => [
          {
            id: `vault-${Date.now()}`,
            voucher_no: voucherNo,
            entry_date: getTodayVN(),
            voucher_type: voucherPrefix,
            title: isOfficeCash
              ? `PHIẾU THU TIỀN MẶT NỘP VỀ QUỸ VĂN PHÒNG (${targetShift.station_code})`
              : `GIẤY BÁO CÓ NGÂN HÀNG TIỀN NỘP TỪ TRẠM (${targetShift.station_code})`,
            station_code: targetShift.station_code,
            station_name: targetShift.station_name,
            debit_account: debitAcc,
            credit_account: stationCreditAccount,
            amount: amountToPost,
            amount_in_words: numberToVietnameseWords(amountToPost),
            description: isOfficeCash
              ? `Thu nộp tiền mặt bán hàng từ két sắt trạm ${targetShift.station_name}`
              : `Ngân hàng báo có khoản tiền nộp ca từ két sắt trạm ${targetShift.station_name}`,
            origin_id: targetShift.id,
            created_by: userProfile?.full_name,
            created_at: new Date().toISOString(),
            status: 'POSTED',
          },
          ...(Array.isArray(prev) ? prev : []),
        ]);
      }

      setCashDeposits((prev) => {
        const list = Array.isArray(prev) ? prev : [];
        const exists = list.some((cd) => cd.shift_id === targetShift.id);
        if (exists) {
          return list.map((cd) =>
            cd.shift_id === targetShift.id
              ? {
                  ...cd,
                  amount: amountToPost,
                  status: 'CONFIRMED',
                  destination_type: targetDestination,
                  target_account: debitAcc,
                  confirmed_at: new Date().toISOString(),
                  confirmed_by: userProfile?.full_name,
                  voucher_no: voucherNo,
                  note: noteText || cd.note,
                }
              : cd
          );
        }
        return [
          {
            id: `cd-${Date.now()}`,
            shift_id: targetShift.id,
            station_id: targetShift.station_id,
            station_code: targetShift.station_code,
            amount: amountToPost,
            deposited_at: targetShift.shift_date,
            depositor_name: targetShift.seller_name || userProfile?.full_name,
            status: 'CONFIRMED',
            destination_type: targetDestination,
            target_account: debitAcc,
            confirmed_at: new Date().toISOString(),
            confirmed_by: userProfile?.full_name,
            voucher_no: voucherNo,
            note: noteText || 'Nộp tiền ca chốt',
          },
          ...list,
        ];
      });
    }
    return { success: true };
  };

  // 3. Báo nộp tiền độc lập (tạo cash_deposits PENDING_CONFIRM)
  const submitCashDeposit = async (payload, receiptFile = null) => {
    const ctx = getContextState();
    const { userProfile, stations, initialStations } = ctx;
    const stObj = resolveStation(payload.station_id ?? userProfile?.station_id, payload.station_code, stations, initialStations);
    if (!stObj) throw new Error('Không tìm thấy trạm hợp lệ để nộp tiền.');

    if (isSupabaseMode()) {
      const res = await submitCashDepositRemote({
        companyId: userProfile?.company_id || stObj.company_id,
        stationId: stObj.id,
        receiptFile: receiptFile || payload.receipt_file || null,
        payload: { ...payload, station_id: stObj.id },
      });
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      return { success: true, data: res?.data };
    }

    const row = {
      id: `cd-${Date.now()}`,
      station_id: stObj.id,
      station_code: stObj.station_code,
      shift_log_id: payload.shift_log_id || payload.shift_id || null,
      shift_id: payload.shift_log_id || payload.shift_id || null,
      deposit_date: payload.deposit_date || getTodayVN(),
      deposited_at: payload.deposit_date || getTodayVN(),
      amount: Math.round(Number(payload.amount || 0)),
      destination_type: payload.destination_type || 'BANK',
      target_account_code: payload.target_account_code || '1121.VCB',
      target_account: payload.target_account_code || '1121.VCB',
      depositor_name: payload.depositor_name || userProfile?.full_name || '',
      status: 'PENDING_CONFIRM',
      note: payload.note || '',
      created_at: new Date().toISOString(),
    };
    setCashDeposits((prev) => [row, ...(Array.isArray(prev) ? prev : [])]);
    return { success: true, data: row };
  };

  // 4. Đo bồn & Hao hụt
  const createTankLog = async (payload, photoFile = null) => {
    const ctx = getContextState();
    const { userProfile, stations, initialStations, tankBaremTables, openingBalances } = ctx;
    const stationObj = resolveStation(payload.station_id ?? userProfile?.station_id, payload.station_code, stations, initialStations);
    if (!stationObj) {
      return { error: true, blocked: true, code: 'STATION_NOT_FOUND', message: 'Không tìm thấy trạm xăng hợp lệ để đo bồn.' };
    }
    const matchedTankCfg = (Array.isArray(tankBaremTables) ? tankBaremTables : []).find(
      (t) =>
        sameStationId(t.id, payload.tank_id) ||
        ((sameStationId(t.station_id, stationObj.id) || t.station_code === stationObj.station_code) &&
          (t.item_code === payload.fuel_type || t.fuel_type === payload.fuel_type))
    );

    if (isSupabaseMode()) {
      try {
        const res = await recordTankLossRemote({
          companyId: userProfile?.company_id || stationObj.company_id,
          stationId: stationObj.id,
          photoFile: photoFile || payload.photo_file || null,
          payload: {
            ...payload,
            station_id: stationObj.id,
            tank_id: payload.tank_id || matchedTankCfg?.id,
            fuel_type: payload.fuel_type || matchedTankCfg?.fuel_type || 'RON95_III',
            recorded_by_name: userProfile?.full_name,
          },
        });
        if (typeof refreshStationOperations === 'function') {
          await refreshStationOperations({ silent: true });
        }
        return enrichTankMetrics({
          ...payload,
          id: res?.data?.tank_loss_id,
          station_id: stationObj.id,
          station_code: stationObj.station_code,
          station_name: stationObj.station_name,
          tank_id: payload.tank_id || matchedTankCfg?.id,
          tank_name: payload.tank_name || matchedTankCfg?.tank_name || `Bồn ${payload.fuel_type || ''}`,
          book_closing_liters: res?.data?.book_closing_liters,
          diff_liters: res?.data?.diff_liters,
          success: true,
        });
      } catch (err) {
        return {
          error: true,
          blocked: true,
          code: 'TANK_LOSS_RPC_ERROR',
          message: err?.message || 'Không thể lưu biên bản đo bồn lên máy chủ.',
        };
      }
    }

    // Local / Demo mode
    const tankCheck = validateStockAndTankNonNegative({
      itemLabel: payload.tank_name || `Bồn ${payload.fuel_type}`,
      openingQty: Number(payload.opening_liters || 0),
      inboundQty: Number(payload.imported_liters || 0),
      outboundQty: Number(payload.egas_sold_liters || 0),
      tankActualQty: Number(payload.actual_closing_liters ?? 0),
      tankCapacity: Number(payload.capacity_liters || matchedTankCfg?.capacity_liters || 0) || null,
      roleCode: userProfile?.role_code,
      allowNegativeOverride: Boolean(payload.allowNegativeOverride),
      overrideReason: payload.overrideReason || '',
    });
    if (!tankCheck.allowed) {
      return { error: true, blocked: true, code: tankCheck.code, message: tankCheck.message };
    }
    if (tankCheck.overridden) {
      logAuditEvent({
        action: 'NEGATIVE_STOCK_OVERRIDE',
        action_name: `Phê duyệt ghi đè âm bồn chứa (${payload.tank_name || payload.fuel_type})`,
        module: 'TankLoss',
        doc_id: payload.tank_id || stationObj.station_code,
        doc_name: payload.tank_name || payload.fuel_type,
        details: tankCheck.auditNote,
      });
    }

    const rawLog = {
      id: Date.now(),
      tank_id: payload.tank_id || matchedTankCfg?.id || '',
      station_id: stationObj.id,
      station_code: stationObj.station_code,
      station_name: stationObj.station_name,
      tank_name: payload.tank_name || matchedTankCfg?.tank_name || `Bồn ${payload.fuel_type}`,
      recorded_by_name: userProfile?.full_name,
      log_date: payload.log_date || getTodayVN(),
      fuel_type: payload.fuel_type || matchedTankCfg?.fuel_type || 'RON95_III',
      dip_value: Number(payload.dip_value ?? 0),
      dip_unit: payload.dip_unit || 'MM',
      opening_liters: Number(payload.opening_liters || 0),
      imported_liters: Number(payload.imported_liters || 0),
      egas_sold_liters: Number(payload.egas_sold_liters || 0),
      actual_closing_liters: Number(payload.actual_closing_liters || 0),
      allowed_loss_percent: Number(payload.allowed_loss_percent ?? 0.15),
      note: payload.note || '',
    };
    setTankLogs((prev) => [rawLog, ...prev]);

    const bookClosingVal = Number(payload.book_closing ?? (rawLog.opening_liters + rawLog.imported_liters - rawLog.egas_sold_liters));
    const surplusLiters = Number((rawLog.actual_closing_liters - bookClosingVal).toFixed(3));
    if (surplusLiters > 0.5) {
      const normF = (fc) => String(fc || '').toUpperCase().replace(/-/g, '_');
      const invItem = (Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : []).find(
        (i) => (i.station_id === stationObj.station_code || i.station_code === stationObj.station_code) && normF(i.fuel_code) === normF(rawLog.fuel_type)
      );
      const surplusAmount = Math.round(surplusLiters * Number(invItem?.unit_price || 16000));
      if (surplusAmount > 0) {
        const vNo = generateVoucherNo ? generateVoucherNo('NVK', rawLog.log_date) : `KK-${Date.now().toString().slice(-4)}`;
        setManualJournalEntries((prev) => [
          {
            id: `je-tank-surplus-${rawLog.id}`,
            entry_date: rawLog.log_date,
            voucher_no: vNo,
            source_module: 'TANK_SURPLUS_3381',
            source_ref_id: rawLog.id,
            station_code: stationObj.station_code,
            description: `Kiểm kê bồn ${rawLog.tank_name} phát hiện thừa +${surplusLiters} Lít (${rawLog.fuel_type}) - Ghi tăng 1561 / Chờ xử lý 3381`,
            debit_account: '1561',
            credit_account: '3381',
            amount: surplusAmount,
            is_auto: true,
            doc_status: 'POSTED',
            created_at: new Date().toISOString(),
          },
          ...(Array.isArray(prev) ? prev : []),
        ]);
      }
    }

    return enrichTankMetrics(rawLog);
  };

  // 5. Nhập bồn (XML / CPNB / đơn hoặc nhiều dòng)
  const addTankDelivery = async (deliveries, photoFile = null) => {
    const arr = Array.isArray(deliveries) ? deliveries : [deliveries];
    if (isSupabaseMode()) {
      const ctx = getContextState();
      const { userProfile, stations, initialStations } = ctx;
      const first = arr[0] || {};
      const stObj = resolveStation(first.station_id ?? userProfile?.station_id, first.station_code, stations, initialStations);
      if (!stObj) throw new Error('Không tìm thấy trạm xăng hợp lệ khi ghi nhận nhập bồn.');

      const res = await recordTankDeliveryRemote({
        companyId: userProfile?.company_id || stObj.company_id,
        stationId: stObj.id,
        photoFile: photoFile || first.photo_file || null,
        payload: {
          station_id: stObj.id,
          delivery_type: first.delivery_type || 'XML_INVOICE',
          delivery_date: first.delivery_date || first.invoice_date || getTodayVN(),
          invoice_no: first.invoice_no || null,
          supplier_id: first.supplier_id || null,
          supplier_name: first.supplier_name || null,
          vehicle_plate: first.vehicle_plate || null,
          driver_name: first.driver_name || null,
          transport_company: first.transport_company || null,
          note: first.note || null,
          items: arr.map((d) => ({
            tank_id: d.tank_id,
            delivery_type: d.delivery_type || first.delivery_type || 'XML_INVOICE',
            item_code: d.item_code || d.fuel_type || null,
            doc_liters: Number(d.doc_liters ?? d.actual_liters ?? d.liters ?? 0),
            actual_liters: Number(d.actual_liters ?? d.liters ?? 0),
            temperature_c: d.temperature_c ?? null,
            vcf: d.vcf ?? null,
            unit_price: Number(d.unit_price || 0),
            amount: Number(d.amount || Number(d.actual_liters ?? d.liters ?? 0) * Number(d.unit_price || 0)),
            note: d.note || null,
          })),
        },
      });
      await Promise.all([
        typeof refreshStationOperations === 'function' ? refreshStationOperations({ silent: true }) : Promise.resolve(),
        typeof refreshStationInfrastructure === 'function' ? refreshStationInfrastructure({ silent: true }) : Promise.resolve(),
      ]);
      return res?.data;
    }

    const newItems = arr.map((d, idx) => ({
      id: Date.now() + idx,
      invoice_no: d.invoice_no || '',
      invoice_date: d.invoice_date || d.delivery_date || getTodayVN(),
      delivery_date: d.delivery_date || d.invoice_date || getTodayVN(),
      supplier_name: d.supplier_name || 'Nhà cung cấp',
      item_code: d.item_code || 'RON95_III',
      fuel_name: d.fuel_name || 'Xăng RON 95-III',
      station_id: d.station_id ?? '',
      tank_id: d.tank_id || '',
      liters: Number(d.actual_liters ?? d.liters ?? 0),
      actual_liters: Number(d.actual_liters ?? d.liters ?? 0),
      unit_price: Number(d.unit_price || 0),
      amount: Number(d.amount || Number(d.actual_liters ?? d.liters ?? 0) * Number(d.unit_price || 0)),
      created_at: new Date().toISOString(),
    }));
    setTankDeliveries((prev) => [...(Array.isArray(prev) ? prev : []), ...newItems]);
    return newItems;
  };

  // 6. Phiếu nhập xe bồn đa ngăn
  const createTankerReceipt = async (payload, photoFile = null) => {
    const ctx = getContextState();
    const { userProfile, stations, initialStations, tankBaremTables } = ctx;
    const stObj = resolveStation(payload.station_id ?? userProfile?.station_id, payload.station_code, stations, initialStations);
    if (!stObj) throw new Error('Không tìm thấy trạm hợp lệ khi lập phiếu nhập xe bồn.');

    if (isSupabaseMode()) {
      const stationTanks = (Array.isArray(tankBaremTables) ? tankBaremTables : []).filter(
        (t) => t && t.is_active !== false && sameStationId(t.station_id, stObj.id)
      );
      let items = Array.isArray(payload.items) && payload.items.length > 0 ? payload.items : [];
      if (items.length === 0) {
        const fuelAmounts = [
          { fuel: 'RON95_III', liters: Number(payload.ron95_e10_liters || 0), type: 'TANKER_RECEIPT' },
          { fuel: 'E5_RON92', liters: Number(payload.e5_liters || 0), type: 'TANKER_RECEIPT' },
          { fuel: 'DO_005S', liters: Number(payload.do_005_liters || 0), type: 'TANKER_RECEIPT' },
          { fuel: 'DO_0001S', liters: Number(payload.do_0001_liters || 0), type: 'TANKER_RECEIPT' },
          { fuel: 'DO_005S', liters: Number(payload.internal_supply_liters || 0), type: 'INTERNAL_CPNB' },
        ].filter((x) => x.liters > 0);

        items = fuelAmounts.map((fa) => {
          const matchedTank = stationTanks.find(
            (t) => mapCanonicalFuelType(t.item_code || t.fuel_type) === fa.fuel
          );
          if (!matchedTank) {
            throw new Error(`Trạm ${stObj.station_code} chưa khai báo bồn chứa hoạt động cho mặt hàng ${fa.fuel}!`);
          }
          return {
            tank_id: matchedTank.id,
            delivery_type: fa.type,
            item_code: fa.fuel,
            doc_liters: fa.liters,
            actual_liters: fa.liters,
          };
        });
      }
      if (items.length === 0) {
        throw new Error('Vui lòng nhập sản lượng thực tế (> 0 L) cho ít nhất 1 ngăn bồn!');
      }

      const res = await recordTankDeliveryRemote({
        companyId: userProfile?.company_id || stObj.company_id,
        stationId: stObj.id,
        photoFile: photoFile || payload.photo_file || null,
        payload: {
          station_id: stObj.id,
          delivery_type: payload.delivery_type || 'TANKER_RECEIPT',
          delivery_date: payload.receipt_date || payload.delivery_date || getTodayVN(),
          invoice_no: payload.invoice_no || null,
          supplier_name: payload.supplier_name || null,
          vehicle_plate: (payload.vehicle_plate || '').toUpperCase(),
          driver_name: payload.driver_name || '',
          transport_company: payload.transport_company || '',
          note: payload.note || null,
          items,
        },
      });
      await Promise.all([
        typeof refreshStationOperations === 'function' ? refreshStationOperations({ silent: true }) : Promise.resolve(),
        typeof refreshStationInfrastructure === 'function' ? refreshStationInfrastructure({ silent: true }) : Promise.resolve(),
      ]);
      return { success: true, ...res?.data };
    }

    const newReceipt = {
      id: Date.now(),
      station_id: stObj.id,
      station_code: stObj.station_code,
      station_name: stObj.station_name,
      receipt_date: payload.receipt_date || getTodayVN(),
      ron95_e10_liters: Number(payload.ron95_e10_liters || 0),
      e5_liters: Number(payload.e5_liters || 0),
      do_005_liters: Number(payload.do_005_liters || 0),
      do_0001_liters: Number(payload.do_0001_liters || 0),
      internal_supply_liters: Number(payload.internal_supply_liters || 0),
      vehicle_plate: (payload.vehicle_plate || '50H-25315').toUpperCase(),
      driver_name: payload.driver_name || 'Nguyễn Kế Hưng',
      transport_company: payload.transport_company || 'Hà Sơn Petro',
    };
    setTankerReceipts((prev) => [newReceipt, ...prev]);
    return newReceipt;
  };

  // 7. Lập đề nghị chi / tạm ứng
  const createRequest = async (payload, fileObj = null) => {
    const ctx = getContextState();
    const { userProfile, stations, requests } = ctx;

    if (isSupabaseMode()) {
      const targetStationId = payload.station_id ?? userProfile?.station_id ?? null;
      const res = await createRequestRemote({
        companyId: userProfile?.company_id,
        stationId: targetStationId,
        attachmentFile: fileObj || payload.attachment_file || null,
        payload: { ...payload, station_id: targetStationId },
      });
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      return {
        id: res?.data?.request_id,
        request_code: res?.data?.request_code,
        status: res?.data?.status || 'PENDING',
        version: res?.data?.version || 1,
        success: true,
      };
    }

    let attachmentUrl = '';
    if (fileObj && typeof uploadFieldEvidenceImage === 'function') {
      try {
        const uploadRes = await uploadFieldEvidenceImage(fileObj, 'requests');
        attachmentUrl = uploadRes?.publicUrl || '';
      } catch (err) {
        console.warn('[StationOps] Lỗi upload đính kèm request:', err);
      }
    }
    const prefix =
      payload.request_type === 'ADVANCE'
        ? '#TU'
        : payload.request_type === 'PROPOSAL'
        ? '#TT'
        : payload.request_type === 'PAYMENT'
        ? payload.prefix || '#DNTT'
        : '#UNC';
    const newReq = {
      id: Date.now(),
      request_code: `${prefix}-2611-0${(requests || []).length + 1}`,
      station_id: payload.station_id ?? userProfile?.station_id ?? null,
      station_name: payload.station_id
        ? (stations || []).find((s) => sameStationId(s.id, payload.station_id))?.station_name || userProfile?.station_name
        : userProfile?.station_name,
      created_by: userProfile?.id || userProfile?.email || userProfile?.full_name,
      requester_name: userProfile?.full_name,
      requester_email: userProfile?.email,
      request_type: payload.request_type || 'PAYMENT',
      title: payload.title,
      amount: Math.round(Number(payload.amount || 0)),
      beneficiary_info: payload.beneficiary_info || userProfile?.full_name,
      reason: payload.reason,
      status: 'PENDING',
      doc_status: 'PENDING',
      is_tax_valid: payload.is_tax_valid !== undefined ? Boolean(payload.is_tax_valid) : true,
      is_printed: false,
      created_at: new Date().toISOString(),
      attachment_name: fileObj ? fileObj.name : 'Chung_tu.jpg',
      attachment_url: attachmentUrl,
      approvals: [],
    };
    setRequests((prev) => [newReq, ...prev]);
    return newReq;
  };

  // 8. Kiểm tra / Phê duyệt / Từ chối đề nghị
  const actOnRequest = async (requestId, actionStatus, noteText = '') => {
    const ctx = getContextState();
    const { requests, userProfile } = ctx;
    const targetReq = (Array.isArray(requests) ? requests : []).find((r) => String(r.id) === String(requestId));
    if (!targetReq) {
      throw new Error('Không tìm thấy phiếu đề nghị cần xử lý!');
    }

    if (isSupabaseMode()) {
      const res = await approveRequestRemote({
        requestId: targetReq.id,
        expectedVersion: targetReq.version || 1,
        decision: actionStatus,
        note: noteText,
      });
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      return { success: true, data: res?.data };
    }

    const guard = evaluateRequestAction({ req: targetReq, actor: userProfile, actionStatus });
    if (!guard.allowed) {
      logAuditEvent({
        action: 'REQUEST_APPROVAL_BLOCKED',
        action_name: 'Chặn phê duyệt vi phạm kiểm soát nội bộ',
        module: 'Requests',
        target_id: targetReq.request_code || String(requestId),
        target_name: targetReq.title,
        details: guard.error,
      });
      throw new Error(guard.error);
    }

    const nowStr = new Date().toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    setRequests((prev) =>
      prev.map((req) =>
        req.id === requestId
          ? {
              ...req,
              status: actionStatus,
              approvals: [
                ...(req.approvals || []),
                {
                  id: `${Date.now()}`,
                  approver_id: userProfile?.id || null,
                  approver_name: `${userProfile?.full_name} (${userProfile?.role_name})`,
                  action_status: actionStatus,
                  note: noteText || 'Đã xử lý chứng từ',
                  acted_at: nowStr,
                },
              ],
            }
          : req
      )
    );
    return { success: true };
  };

  // 9. Ghi nhận biên bản kiểm kê két tiền mặt
  const recordCashCount = async (payload, photoFile = null) => {
    const ctx = getContextState();
    const { userProfile, stations } = ctx;

    if (isSupabaseMode()) {
      const isOfficeSafe = String(payload.safe_account_code || payload.safe_account || '').toUpperCase() === '1111-VP';
      let stationId = isOfficeSafe ? null : payload.station_id ?? null;
      if (!isOfficeSafe && !stationId && payload.station_code) {
        const matchedSt = (stations || []).find(
          (s) => s.station_code === payload.station_code || s.code === payload.station_code
        );
        stationId = matchedSt?.id ?? null;
      }
      const res = await recordCashCountRemote({
        companyId: userProfile?.company_id,
        stationId,
        photoFile: photoFile || payload.photo_file || null,
        payload: {
          ...payload,
          station_id: stationId,
          safe_account_code: payload.safe_account_code || payload.safe_account,
        },
      });
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      return { success: true, data: res?.data };
    }

    const logRecord = {
      id: `kkq-${Date.now()}`,
      count_date: payload.count_date || getTodayVN(),
      safe_account: payload.safe_account || payload.safe_account_code || '',
      safe_account_code: payload.safe_account_code || payload.safe_account || '',
      station_id: payload.station_id ?? null,
      station_code: payload.station_code || 'VP',
      book_amount: Number(payload.book_amount ?? 0),
      actual_amount: Number(payload.actual_amount ?? 0),
      diff_amount: Number(payload.diff_amount ?? (Number(payload.actual_amount ?? 0) - Number(payload.book_amount ?? 0))),
      denominations: Array.isArray(payload.denominations) ? payload.denominations : [],
      note: payload.note || 'Kiểm kê định kỳ két sắt tiền mặt',
      created_by: userProfile?.full_name || 'Thủ quỹ',
      created_at: new Date().toISOString(),
    };
    setCashCountLogs((prev) => [logRecord, ...(Array.isArray(prev) ? prev : [])]);
    return { success: true, data: logRecord };
  };

  const updateShiftLog = async (shiftId, payload = {}) => {
    const ctx = getContextState();
    const { currentRetailPrices } = ctx;
    if (!shiftId) {
      return { error: true, blocked: true, message: 'Thiếu ID ca chốt M16 cần cập nhật.' };
    }
    if (isSupabaseMode()) {
      const computedLocal = computeShiftMetrics(
        {
          ...payload,
          nozzle_readings: (payload.nozzle_readings || []).map((nz) => ({
            ...nz,
            locked_unit_price: nz.locked_unit_price || nz.unit_price || currentRetailPrices?.[nz.fuel_type] || 0,
            calibration_return_liters: Number(nz.calibration_return_liters || 0),
          })),
        },
        currentRetailPrices
      );
      try {
        const res = await updateShiftM16Remote({
          shiftId,
          payload: {
            ...computedLocal,
            cash_collected: computedLocal.cash_sales_amount ?? computedLocal.cash_collected ?? payload.cash_collected ?? 0,
            qr_collected: computedLocal.customer_bank_transfer ?? payload.qr_collected ?? 0,
            pos_collected: computedLocal.pos_card_collected ?? payload.pos_collected ?? 0,
            edit_reason: payload.edit_reason || 'Sửa số liệu ca chốt M16',
          },
        });
        await Promise.all([
          typeof refreshStationOperations === 'function' ? refreshStationOperations({ silent: true }) : Promise.resolve(),
          typeof refreshStationInfrastructure === 'function' ? refreshStationInfrastructure({ silent: true }) : Promise.resolve(),
        ]);
        return { success: true, data: res?.data || { shift_id: shiftId } };
      } catch (err) {
        return { error: true, blocked: true, message: err?.message || 'Không thể sửa ca chốt M16.' };
      }
    }
    setShiftLogs((prev) =>
      (Array.isArray(prev) ? prev : []).map((s) =>
        String(s.id) === String(shiftId) ? { ...s, ...payload } : s
      )
    );
    return { success: true };
  };

  const deleteShiftLog = async (shiftId, reason = '') => {
    if (!shiftId) {
      return { error: true, blocked: true, message: 'Thiếu ID ca chốt M16 cần xóa.' };
    }
    if (isSupabaseMode()) {
      try {
        const res = await deleteShiftM16Remote({ shiftId, reason });
        await Promise.all([
          typeof refreshStationOperations === 'function' ? refreshStationOperations({ silent: true }) : Promise.resolve(),
          typeof refreshStationInfrastructure === 'function' ? refreshStationInfrastructure({ silent: true }) : Promise.resolve(),
        ]);
        return { success: true, data: res?.data || {} };
      } catch (err) {
        return { error: true, blocked: true, message: err?.message || 'Không thể xóa ca chốt M16.' };
      }
    }
    setShiftLogs((prev) => (Array.isArray(prev) ? prev : []).filter((s) => String(s.id) !== String(shiftId)));
    return { success: true };
  };

  return {
    createShiftLog,
    updateShiftLog,
    deleteShiftLog,
    confirmShiftBankDeposit,
    submitCashDeposit,
    confirmCashDeposit,
    createTankLog,
    addTankDelivery,
    createTankerReceipt,
    createRequest,
    actOnRequest,
    recordCashCount,
  };
};
