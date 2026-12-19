/**
 * shiftService.js — Tầng dịch vụ Supabase & Realtime cho Chốt ca bán hàng M16 (Migration 009)
 * Tuân thủ ARCHITECTURE_RULES.md:
 *   - Cấm SELECT * (chỉ lấy danh sách cột cụ thể của Migration 009)
 *   - Upload ảnh vào Private Bucket erp-attachments/<company_id>/<station_id>/shifts/<uuid>.<ext>
 *   - Rollback xóa toàn bộ ảnh vừa upload nếu submit_shift_m16_rpc thất bại
 *   - Realtime có filter company_id + debounce 300ms
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { computeShiftMetrics } from '../utils/erpHelpers.js';
import { toVNDateString } from '../utils/vnDate.js';
import {
  ATTACHMENT_FOLDERS,
  buildServiceResponse,
  getPaginationRange,
  getCacheEntry,
  setCacheEntry,
  invalidateCachePrefix,
  uploadPrivateAttachment,
  deletePrivateAttachment,
  createSignedAttachmentUrl,
  isForbiddenClientBlobOrDataUri,
} from './serviceUtils.js';

const SHIFT_CACHE_PREFIX = 'shifts:';

export const SHIFT_LOG_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'shift_code',
  'shift_date',
  'shift_type',
  'shift_time_label',
  'is_price_change_shift',
  'seller_name',
  'nozzle_readings',
  'lube_sales',
  'shift_credit_items',
  'egas_revenue',
  'cash_collected',
  'qr_collected',
  'pos_collected',
  'credit_sales_amount',
  'opening_cash_balance',
  'pump_calibration_amount',
  'shift_expense_amount',
  'debt_collected_amount',
  'cash_handed_over',
  'bank_deposited',
  'bank_deposit_status',
  'qr_bank_account',
  'discrepancy_reason',
  'bank_confirmed_at',
  'bank_confirmed_by',
  'target_destination',
  'target_bank_account',
  'mech_meter_photo_path',
  'deposit_receipt_path',
  'attachment_paths',
  'report_file_name',
  'note',
  'voucher_id',
  'ledger_posted_at',
  'status',
  'created_by',
  'created_at',
  'updated_at',
  'version',
  'idempotency_key',
].join(',');

const sanitizePathOrNull = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || isForbiddenClientBlobOrDataUri(trimmed) || trimmed.includes('..')) {
    return null;
  }
  return trimmed;
};

const generateIdempotencyKey = (prefix = 'm16') => {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return `${prefix}:${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
};

const buildStationLookupMap = (stationsOrMap) => {
  if (stationsOrMap instanceof Map) return stationsOrMap;
  const map = new Map();
  (Array.isArray(stationsOrMap) ? stationsOrMap : []).forEach((st) => {
    if (st?.id !== undefined && st?.id !== null) {
      map.set(String(st.id), st);
    }
  });
  return map;
};

/**
 * Chuẩn hóa 1 dòng public.shift_logs về shape tương thích 100% UI hiện tại:
 *   - qr_collected <-> customer_bank_transfer / qr_transfer_collected
 *   - pos_collected <-> pos_card_collected
 *   - Giữ nguyên mech_meter_photo_path, deposit_receipt_path, attachment_paths (Signed URL on-demand)
 */
export const normalizeShiftLogRow = (row, stationsOrMap = null, retailPrices = null) => {
  if (!row || typeof row !== 'object') return null;
  const stationsById = buildStationLookupMap(stationsOrMap);
  const st = row.station_id !== undefined && row.station_id !== null
    ? stationsById.get(String(row.station_id)) || null
    : null;

  const qrAmount = Number(row.qr_collected ?? row.customer_bank_transfer ?? row.qr_transfer_collected ?? 0);
  const posAmount = Number(row.pos_collected ?? row.pos_card_collected ?? 0);
  const mechPath = sanitizePathOrNull(row.mech_meter_photo_path);
  const depPath = sanitizePathOrNull(row.deposit_receipt_path);
  const attachPaths = Array.isArray(row.attachment_paths)
    ? row.attachment_paths.map(sanitizePathOrNull).filter(Boolean)
    : [];

  const base = {
    ...row,
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id,
    station_code: row.station_code || st?.station_code || st?.code || '',
    station_name: row.station_name || st?.station_name || st?.name || '',
    shift_code: row.shift_code || '',
    shift_date: row.shift_date || '',
    shift_type: row.shift_type || 'CA_NGAY',
    shift_time_label: row.shift_time_label || `Chốt ca ngày ${row.shift_date || ''}`.trim(),
    is_price_change_shift: Boolean(row.is_price_change_shift),
    seller_name: row.seller_name || row.manager_name || '',
    manager_name: row.manager_name || row.seller_name || '',
    nozzle_readings: Array.isArray(row.nozzle_readings) ? row.nozzle_readings : [],
    lube_sales: Array.isArray(row.lube_sales) ? row.lube_sales : [],
    shift_credit_items: Array.isArray(row.shift_credit_items) ? row.shift_credit_items : [],
    egas_revenue: Number(row.egas_revenue ?? 0),
    cash_collected: Number(row.cash_collected ?? 0),
    qr_collected: qrAmount,
    customer_bank_transfer: qrAmount,
    qr_transfer_collected: qrAmount,
    pos_collected: posAmount,
    pos_card_collected: posAmount,
    credit_sales_amount: Number(row.credit_sales_amount ?? 0),
    opening_cash_balance: Number(row.opening_cash_balance ?? 0),
    pump_calibration_amount: Number(row.pump_calibration_amount ?? 0),
    shift_expense_amount: Number(row.shift_expense_amount ?? 0),
    debt_collected_amount: Number(row.debt_collected_amount ?? 0),
    cash_handed_over: Number(row.cash_handed_over ?? 0),
    bank_deposited: Number(row.bank_deposited ?? 0),
    bank_deposit_status: row.bank_deposit_status || null,
    qr_bank_account: row.qr_bank_account || '',
    discrepancy_reason: row.discrepancy_reason || '',
    bank_confirmed_at: row.bank_confirmed_at || null,
    bank_confirmed_by: row.bank_confirmed_by || null,
    target_destination: row.target_destination || null,
    target_bank_account: row.target_bank_account || null,
    mech_meter_photo_path: mechPath,
    deposit_receipt_path: depPath,
    attachment_paths: attachPaths,
    // Giữ key tương thích UI (chứa Storage path, UI dùng Signed URL để render)
    mech_meter_img: mechPath || null,
    deposit_receipt_img: depPath || null,
    report_file_name: row.report_file_name || '',
    note: row.note || '',
    voucher_id: row.voucher_id || null,
    ledger_posted_at: row.ledger_posted_at || null,
    status: row.status || 'CONFIRMED',
    doc_status: row.doc_status || row.status || 'CONFIRMED',
    version: Number(row.version ?? 1),
  };

  const computed = computeShiftMetrics(base, retailPrices || undefined);
  return {
    ...computed,
    // Bảo toàn tuyệt đối số tiền & trạng thái chốt từ PostgreSQL
    egas_revenue: row.egas_revenue !== undefined && row.egas_revenue !== null ? Number(row.egas_revenue) : computed.egas_revenue,
    cash_collected: row.cash_collected !== undefined && row.cash_collected !== null ? Number(row.cash_collected) : computed.cash_sales_amount,
    qr_collected: qrAmount,
    customer_bank_transfer: qrAmount,
    qr_transfer_collected: qrAmount,
    pos_collected: posAmount,
    pos_card_collected: posAmount,
    credit_sales_amount: Number(row.credit_sales_amount ?? computed.credit_sales_amount ?? 0),
    cash_handed_over: row.cash_handed_over !== undefined && row.cash_handed_over !== null ? Number(row.cash_handed_over) : computed.cash_handed_over,
    bank_deposited: Number(row.bank_deposited ?? 0),
    bank_deposit_status: row.bank_deposit_status || null,
    mech_meter_photo_path: mechPath,
    deposit_receipt_path: depPath,
    attachment_paths: attachPaths,
  };
};

/**
 * Truy vấn nhật ký chốt ca M16 theo cửa sổ ngày (mặc định 45 ngày gần nhất) + phân trang.
 */
export const fetchShiftLogs = async ({
  companyId = null,
  days = 45,
  periodFrom = null,
  periodTo = null,
  stationId = 'ALL',
  page = 1,
  pageSize = 100,
  stationsById = null,
  retailPrices = null,
  localRecords = [],
  bypassCache = false,
} = {}) => {
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  const effectiveFrom =
    periodFrom ||
    (Number(days) > 0
      ? toVNDateString(new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000))
      : null);
  const cacheKey = `${SHIFT_CACHE_PREFIX}${companyId || ''}:${effectiveFrom || ''}:${periodTo || ''}:${stationId}:${safePage}:${safeSize}`;

  if (!bypassCache && isSupabaseMode()) {
    const cached = getCacheEntry(cacheKey, 15000);
    if (cached) return { ...cached, fromCache: true };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    const filtered = (localRecords || []).filter((s) => {
      const sDate = s.shift_date || s.date || '';
      if (effectiveFrom && sDate && sDate < effectiveFrom) return false;
      if (periodTo && sDate && sDate > periodTo) return false;
      if (stationId && stationId !== 'ALL' && String(s.station_id) !== String(stationId)) return false;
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
      .from('shift_logs')
      .select(SHIFT_LOG_COLUMNS, { count: 'exact' })
      .order('shift_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (companyId) query = query.eq('company_id', companyId);
    if (effectiveFrom) query = query.gte('shift_date', effectiveFrom);
    if (periodTo) query = query.lte('shift_date', periodTo);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

    const { data, count, error } = await query;
    if (error) {
      return buildServiceResponse({ page: safePage, pageSize: safeSize, error });
    }

    const normalized = (data || [])
      .map((row) => normalizeShiftLogRow(row, stationsById, retailPrices))
      .filter(Boolean);

    const response = buildServiceResponse({
      data: normalized,
      page: safePage,
      pageSize: safeSize,
      totalCount: count ?? normalized.length,
    });
    setCacheEntry(cacheKey, response);
    return response;
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

/**
 * Tải thêm lịch sử chốt ca M16 cũ hơn mốc beforeDate (hỗ trợ nút "Tải thêm lịch sử cũ hơn").
 */
export const loadMoreShiftLogs = async ({
  companyId = null,
  beforeDate = null,
  days = 45,
  stationId = 'ALL',
  page = 1,
  pageSize = 100,
  stationsById = null,
  retailPrices = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }

  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);
  try {
    let query = supabase
      .from('shift_logs')
      .select(SHIFT_LOG_COLUMNS, { count: 'exact' })
      .order('shift_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (companyId) query = query.eq('company_id', companyId);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);
    if (beforeDate) {
      query = query.lt('shift_date', beforeDate);
      if (Number(days) > 0) {
        const anchorMs = new Date(`${beforeDate}T00:00:00+07:00`).getTime();
        if (!Number.isNaN(anchorMs)) {
          const lowerBound = toVNDateString(new Date(anchorMs - Number(days) * 24 * 60 * 60 * 1000));
          query = query.gte('shift_date', lowerBound);
        }
      }
    }

    const { data, count, error } = await query;
    if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });

    const normalized = (data || [])
      .map((row) => normalizeShiftLogRow(row, stationsById, retailPrices))
      .filter(Boolean);

    return buildServiceResponse({
      data: normalized,
      page: safePage,
      pageSize: safeSize,
      totalCount: count ?? normalized.length,
    });
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

/**
 * Chốt ca M16 lên Supabase nguyên tử:
 *   1. Upload mọi file đính kèm (ảnh số cơ, UNC nộp tiền, file đính kèm thêm) lên erp-attachments/<company_id>/<station_id>/shifts/
 *   2. Gọi submit_shift_m16_rpc kèm idempotency_key
 *   3. Nếu RPC thất bại -> gọi deletePrivateAttachment xóa sạch toàn bộ file vừa upload rồi ném lỗi rõ ràng
 */
export const submitShiftM16Remote = async ({
  payload = {},
  files = {},
  companyId,
  stationId,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }

  const targetStationId = stationId || payload.station_id;
  if (!companyId) {
    throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi chốt ca M16.');
  }
  if (!targetStationId) {
    throw new Error('VALIDATION_ERROR: Thiếu station_id khi chốt ca M16.');
  }

  const uploadedPaths = [];
  const rollbackAll = async () => {
    for (const p of uploadedPaths) {
      await deletePrivateAttachment(p);
    }
  };

  try {
    let mechPhotoPath = sanitizePathOrNull(payload.mech_meter_photo_path || payload.mech_meter_img);
    let depositReceiptPath = sanitizePathOrNull(payload.deposit_receipt_path || payload.deposit_receipt_img);
    const attachmentPaths = Array.isArray(payload.attachment_paths)
      ? payload.attachment_paths.map(sanitizePathOrNull).filter(Boolean)
      : [];

    const uploadOne = async (fileObj, folder = ATTACHMENT_FOLDERS.SHIFTS) => {
      if (!fileObj) return null;
      const res = await uploadPrivateAttachment({
        file: fileObj,
        companyId,
        stationSegment: targetStationId,
        folder,
        compressImage: true,
      });
      if (res.error || !res.path) {
        throw new Error(res.error || 'Không thể tải ảnh chứng từ chốt ca lên Private Storage.');
      }
      uploadedPaths.push(res.path);
      return res.path;
    };

    if (files?.mechMeterFile) {
      mechPhotoPath = await uploadOne(files.mechMeterFile, ATTACHMENT_FOLDERS.SHIFTS);
    }
    if (files?.depositReceiptFile) {
      depositReceiptPath = await uploadOne(files.depositReceiptFile, ATTACHMENT_FOLDERS.CASH_DEPOSITS);
    }
    if (Array.isArray(files?.extraFiles)) {
      for (const extraFile of files.extraFiles) {
        if (!extraFile) continue;
        const p = await uploadOne(extraFile, ATTACHMENT_FOLDERS.SHIFTS);
        if (p) attachmentPaths.push(p);
      }
    }

    // Chuẩn hóa nozzle_readings: upload ảnh vòi (nếu có File đi kèm) và làm sạch Base64/blob:
    const rawReadings = Array.isArray(payload.nozzle_readings) ? payload.nozzle_readings : [];
    const cleanedReadings = [];
    for (let idx = 0; idx < rawReadings.length; idx += 1) {
      const nz = rawReadings[idx] || {};
      const key = nz.nozzle_id || nz.id || String(idx);
      let meterPhotoPath = sanitizePathOrNull(nz.meter_photo_path);
      let calEvidencePath = sanitizePathOrNull(nz.calibration_evidence_path);

      if (files?.nozzlePhotoFilesByKey?.[key]) {
        meterPhotoPath = await uploadOne(files.nozzlePhotoFilesByKey[key], ATTACHMENT_FOLDERS.SHIFTS);
      }
      if (files?.calibrationFilesByKey?.[key]) {
        calEvidencePath = await uploadOne(files.calibrationFilesByKey[key], ATTACHMENT_FOLDERS.SHIFTS);
      }

      const {
        meter_photo_preview: _mp,
        calibration_preview: _cp,
        ...restNz
      } = nz;

      cleanedReadings.push({
        ...restNz,
        ...(meterPhotoPath ? { meter_photo_path: meterPhotoPath } : {}),
        ...(calEvidencePath ? { calibration_evidence_path: calEvidencePath } : {}),
      });
    }

    const rpcPayload = {
      station_id: targetStationId,
      shift_code: payload.shift_code || null,
      shift_date: payload.shift_date || toVNDateString(new Date()),
      shift_type: payload.shift_type || 'CA_NGAY',
      shift_time_label: payload.shift_time_label || null,
      is_price_change_shift: Boolean(payload.is_price_change_shift),
      seller_name: payload.seller_name || null,
      nozzle_readings: cleanedReadings,
      lube_sales: Array.isArray(payload.lube_sales) ? payload.lube_sales : [],
      shift_credit_items: Array.isArray(payload.shift_credit_items) ? payload.shift_credit_items : [],
      egas_revenue: Number(payload.egas_revenue ?? 0),
      cash_collected: Number(payload.cash_collected ?? payload.cash_sales_amount ?? 0),
      qr_collected: Number(payload.qr_collected ?? payload.customer_bank_transfer ?? payload.qr_transfer_collected ?? 0),
      pos_collected: Number(payload.pos_collected ?? payload.pos_card_collected ?? 0),
      credit_sales_amount: Number(payload.credit_sales_amount ?? 0),
      opening_cash_balance: Number(payload.opening_cash_balance ?? 0),
      pump_calibration_amount: Number(payload.pump_calibration_amount ?? 0),
      shift_expense_amount: Number(payload.shift_expense_amount ?? 0),
      debt_collected_amount: Number(payload.debt_collected_amount ?? 0),
      cash_handed_over: payload.cash_handed_over !== undefined ? Number(payload.cash_handed_over) : null,
      bank_deposited: Number(payload.bank_deposited ?? 0),
      target_destination: payload.target_destination || 'BANK',
      target_bank_account: payload.target_bank_account || null,
      qr_bank_account: payload.qr_bank_account || null,
      discrepancy_reason: payload.discrepancy_reason || null,
      mech_meter_photo_path: mechPhotoPath,
      deposit_receipt_path: depositReceiptPath,
      attachment_paths: attachmentPaths,
      report_file_name: payload.report_file_name || files?.reportFileName || null,
      note: payload.note || null,
      allow_negative_override: Boolean(payload.allow_negative_override ?? payload.allowNegativeOverride),
      override_reason: payload.override_reason ?? payload.overrideReason ?? '',
      post_to_ledger: Boolean(payload.post_to_ledger),
      idempotency_key: payload.idempotency_key || generateIdempotencyKey('m16'),
    };

    const { data, error } = await supabase.rpc('submit_shift_m16_rpc', {
      p_payload: rpcPayload,
    });

    if (error) {
      await rollbackAll();
      throw new Error(error.message || 'Lỗi ghi nhận chốt ca M16 trên máy chủ.');
    }

    invalidateCachePrefix(SHIFT_CACHE_PREFIX);
    invalidateCachePrefix('tanks:');
    invalidateCachePrefix('cash:');
    return { data, error: null, uploadedPaths, mode: 'supabase' };
  } catch (err) {
    await rollbackAll();
    throw err instanceof Error ? err : new Error(String(err || 'Lỗi chốt ca M16'));
  }
};

/**
 * Đăng ký Realtime cho bảng public.shift_logs (lọc chặt company_id, debounce 300ms).
 */
export const subscribeShiftLogsRealtime = (companyId, onChange, debounceMs = 300) => {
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
    .channel(`realtime:shift_logs:${companyId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'shift_logs',
        filter: `company_id=eq.${companyId}`,
      },
      triggerDebounced
    )
    .subscribe();

  return () => {
    if (timerId) clearTimeout(timerId);
    supabase.removeChannel(channel);
  };
};

// Exports tương thích ngược
export const submitShiftM16Rpc = async (payload) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('submit_shift_m16_rpc', { p_payload: payload });
  if (!error) {
    invalidateCachePrefix(SHIFT_CACHE_PREFIX);
  }
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

export const uploadShiftEvidencePrivate = ({ file, companyId, stationId }) =>
  uploadPrivateAttachment({
    file,
    companyId,
    stationSegment: stationId || 'VP',
    folder: ATTACHMENT_FOLDERS.SHIFTS,
  });

export const getShiftEvidenceSignedUrl = (objectPath) =>
  createSignedAttachmentUrl(objectPath, 300);

/**
 * Cập nhật ca chốt M16 đã ghi nhận (chỉ DIRECTOR/ACCOUNTANT, tự tính chênh lệch điều chỉnh tồn bồn trên Supabase).
 */
export const updateShiftM16Remote = async ({ shiftId, payload = {} } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { success: true, shift_id: shiftId }, error: null, mode: 'local' };
  }
  if (!shiftId) {
    throw new Error('Thiếu mã ca M16 (shiftId) cần cập nhật.');
  }
  const cleanedReadings = Array.isArray(payload.nozzle_readings)
    ? payload.nozzle_readings.map((nz) => {
        const next = { ...nz };
        delete next.meter_img;
        delete next.meter_photo_preview;
        delete next.calibration_img;
        return next;
      })
    : undefined;

  const rpcPayload = {
    shift_date: payload.shift_date || null,
    shift_type: payload.shift_type || null,
    shift_time_label: payload.shift_time_label || null,
    is_price_change_shift:
      payload.is_price_change_shift !== undefined ? Boolean(payload.is_price_change_shift) : undefined,
    seller_name: payload.seller_name || null,
    nozzle_readings: cleanedReadings,
    lube_sales: Array.isArray(payload.lube_sales) ? payload.lube_sales : undefined,
    shift_credit_items: Array.isArray(payload.shift_credit_items) ? payload.shift_credit_items : undefined,
    egas_revenue: payload.egas_revenue !== undefined ? Number(payload.egas_revenue) : undefined,
    cash_collected:
      payload.cash_collected !== undefined
        ? Number(payload.cash_collected)
        : payload.cash_sales_amount !== undefined
        ? Number(payload.cash_sales_amount)
        : undefined,
    qr_collected:
      payload.qr_collected !== undefined
        ? Number(payload.qr_collected)
        : payload.customer_bank_transfer !== undefined
        ? Number(payload.customer_bank_transfer)
        : undefined,
    pos_collected:
      payload.pos_collected !== undefined
        ? Number(payload.pos_collected)
        : payload.pos_card_collected !== undefined
        ? Number(payload.pos_card_collected)
        : undefined,
    credit_sales_amount:
      payload.credit_sales_amount !== undefined ? Number(payload.credit_sales_amount) : undefined,
    opening_cash_balance:
      payload.opening_cash_balance !== undefined ? Number(payload.opening_cash_balance) : undefined,
    pump_calibration_amount:
      payload.pump_calibration_amount !== undefined ? Number(payload.pump_calibration_amount) : undefined,
    shift_expense_amount:
      payload.shift_expense_amount !== undefined ? Number(payload.shift_expense_amount) : undefined,
    debt_collected_amount:
      payload.debt_collected_amount !== undefined ? Number(payload.debt_collected_amount) : undefined,
    cash_handed_over:
      payload.cash_handed_over !== undefined ? Number(payload.cash_handed_over) : undefined,
    discrepancy_reason: payload.discrepancy_reason ?? undefined,
    note: payload.note !== undefined ? payload.note : undefined,
    edit_reason: payload.edit_reason || 'Sửa lại số liệu ca chốt M16',
    allow_negative_override: Boolean(payload.allow_negative_override ?? payload.allowNegativeOverride),
    override_reason: payload.override_reason ?? payload.overrideReason ?? '',
  };

  const { data, error } = await supabase.rpc('update_shift_m16_rpc', {
    p_shift_id: shiftId,
    p_payload: rpcPayload,
  });
  if (error) {
    throw new Error(error.message || 'Không thể cập nhật ca chốt M16 trên máy chủ.');
  }
  invalidateCachePrefix(SHIFT_CACHE_PREFIX);
  invalidateCachePrefix('tanks:');
  invalidateCachePrefix('cash:');
  return { data, error: null, mode: 'supabase' };
};

/**
 * Xóa ca chốt M16 nhập sai (chỉ DIRECTOR/ACCOUNTANT, tự hoàn trả lít vào tồn bồn và ghi audit_logs).
 */
export const deleteShiftM16Remote = async ({ shiftId, reason = '' } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { success: true, deleted_shift_id: shiftId }, error: null, mode: 'local' };
  }
  if (!shiftId) {
    throw new Error('Thiếu mã ca M16 (shiftId) cần xóa.');
  }
  const { data, error } = await supabase.rpc('delete_shift_m16_rpc', {
    p_shift_id: shiftId,
    p_reason: String(reason || '').trim() || 'Xóa ca chốt M16 nhập sai',
  });
  if (error) {
    throw new Error(error.message || 'Không thể xóa ca chốt M16 trên máy chủ.');
  }
  invalidateCachePrefix(SHIFT_CACHE_PREFIX);
  invalidateCachePrefix('tanks:');
  invalidateCachePrefix('cash:');
  return { data, error: null, mode: 'supabase' };
};
