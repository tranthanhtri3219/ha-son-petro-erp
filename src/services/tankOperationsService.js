/**
 * tankOperationsService.js — Tầng dịch vụ Supabase & Pure Helpers cho Vận hành Bồn chứa (Migration 009)
 * Gồm:
 *   - Đo bồn & Hao hụt (public.tank_losses + record_tank_loss_rpc)
 *   - Nhập bồn XML / Xe bồn đa ngăn / Nhập CPNB (public.tank_deliveries + record_tank_delivery_rpc)
 *   - Pure derivations: deriveTankerReceiptsFromDeliveries, deriveInternalSupplySummary
 *   - Realtime 2 bảng tank_losses & tank_deliveries (filter company_id, debounce 300ms)
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { enrichTankMetrics, computeNozzleReading } from '../utils/erpHelpers.js';
import { mapCanonicalFuelType } from './stationInfrastructureService.js';
import { toVNDateString } from '../utils/vnDate.js';
import {
  ATTACHMENT_FOLDERS,
  invalidateCachePrefix,
  uploadPrivateAttachment,
  deletePrivateAttachment,
  isForbiddenClientBlobOrDataUri,
} from './serviceUtils.js';

export const TANK_LOSS_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'tank_id',
  'log_date',
  'fuel_type',
  'opening_liters',
  'imported_liters',
  'egas_sold_liters',
  'book_closing_liters',
  'actual_closing_liters',
  'diff_liters',
  'allowed_loss_percent',
  'actual_loss_liters',
  'excess_loss_liters',
  'dip_value',
  'dip_unit',
  'photo_path',
  'recorded_by_name',
  'note',
  'voucher_id',
  'ledger_posted_at',
  'created_by',
  'created_at',
  'updated_at',
  'version',
  'idempotency_key',
].join(',');

export const TANK_DELIVERY_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'tank_id',
  'delivery_type',
  'receipt_group_id',
  'delivery_date',
  'invoice_no',
  'supplier_id',
  'supplier_name',
  'fuel_category_id',
  'item_code',
  'doc_liters',
  'actual_liters',
  'temperature_c',
  'vcf',
  'transport_loss_liters',
  'unit_price',
  'amount',
  'vehicle_plate',
  'driver_name',
  'transport_company',
  'photo_path',
  'purchase_invoice_id',
  'voucher_id',
  'ledger_posted_at',
  'note',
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

const generateIdempotencyKey = (prefix = 'tank') => {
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

/**
 * Chuẩn hóa 1 dòng public.tank_losses về shape tương thích 100% UI hiện tại.
 * Bảo toàn tuyệt đối giá trị 0 của dip_value và allowed_loss_percent + book_closing_liters âm.
 */
export const normalizeTankLossRow = (row, stationsOrMap = null, tanksOrMap = null) => {
  if (!row || typeof row !== 'object') return null;
  const stationsById = toLookupMap(stationsOrMap);
  const tanksById = toLookupMap(tanksOrMap);
  const st = row.station_id ? stationsById.get(String(row.station_id)) : null;
  const tank = row.tank_id ? tanksById.get(String(row.tank_id)) : null;

  const allowedPct =
    row.allowed_loss_percent !== undefined && row.allowed_loss_percent !== null
      ? Number(row.allowed_loss_percent)
      : 0;
  const dipVal =
    row.dip_value !== undefined && row.dip_value !== null ? Number(row.dip_value) : null;
  const photoPath = sanitizePathOrNull(row.photo_path);

  const enriched = enrichTankMetrics({
    ...row,
    station_code: row.station_code || st?.station_code || st?.code || '',
    station_name: row.station_name || st?.station_name || st?.name || '',
    tank_code: row.tank_code || tank?.tank_code || '',
    tank_name: row.tank_name || tank?.tank_name || `Bồn ${row.fuel_type || ''}`.trim(),
    fuel_type: mapCanonicalFuelType(row.fuel_type || tank?.item_code || tank?.fuel_type || 'RON95_III'),
    dip_value: dipVal,
    dip_unit: String(row.dip_unit || tank?.dip_unit || 'MM').toUpperCase(),
    opening_liters: Number(row.opening_liters ?? 0),
    imported_liters: Number(row.imported_liters ?? 0),
    egas_sold_liters: Number(row.egas_sold_liters ?? 0),
    actual_closing_liters: Number(row.actual_closing_liters ?? 0),
    allowed_loss_percent: allowedPct,
    photo_path: photoPath,
    recorded_by_name: row.recorded_by_name || '',
    note: row.note || '',
  });

  // Giữ đúng snapshot book_closing_liters & diff_liters từ PostgreSQL (cho phép âm)
  const dbBookClosing =
    row.book_closing_liters !== undefined && row.book_closing_liters !== null
      ? Number(row.book_closing_liters)
      : enriched.book_closing;
  const dbDiff =
    row.diff_liters !== undefined && row.diff_liters !== null
      ? Number(row.diff_liters)
      : Number((Number(row.actual_closing_liters ?? 0) - dbBookClosing).toFixed(3));
  const dbLoss =
    row.actual_loss_liters !== undefined && row.actual_loss_liters !== null
      ? Number(row.actual_loss_liters)
      : Math.max(0, Number((dbBookClosing - Number(row.actual_closing_liters ?? 0)).toFixed(3)));
  const dbExcess =
    row.excess_loss_liters !== undefined && row.excess_loss_liters !== null
      ? Number(row.excess_loss_liters)
      : 0;

  return {
    ...enriched,
    book_closing: dbBookClosing,
    book_closing_liters: dbBookClosing,
    diff_actual_vs_book: dbDiff,
    diff_liters: dbDiff,
    loss_liters: dbLoss,
    actual_loss_liters: dbLoss,
    excess_loss_liters: dbExcess,
    is_exceeded: dbExcess > 0 || enriched.is_exceeded,
    allowed_loss_percent: allowedPct,
    dip_value: dipVal,
    photo_path: photoPath,
  };
};

/**
 * Chuẩn hóa 1 dòng public.tank_deliveries về shape tương thích UI (XML_INVOICE / TANKER_RECEIPT / INTERNAL_CPNB).
 */
export const normalizeTankDeliveryRow = (row, stationsOrMap = null, tanksOrMap = null) => {
  if (!row || typeof row !== 'object') return null;
  const stationsById = toLookupMap(stationsOrMap);
  const tanksById = toLookupMap(tanksOrMap);
  const st = row.station_id ? stationsById.get(String(row.station_id)) : null;
  const tank = row.tank_id ? tanksById.get(String(row.tank_id)) : null;
  const canonicalFuel = mapCanonicalFuelType(row.item_code || tank?.item_code || tank?.fuel_type || 'RON95_III');
  const actualLiters = Number(row.actual_liters ?? row.liters ?? 0);
  const docLiters = Number(row.doc_liters ?? actualLiters);
  const unitPrice = Number(row.unit_price ?? 0);
  const amount = Number(row.amount ?? Math.round(actualLiters * unitPrice));

  return {
    ...row,
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id,
    station_code: row.station_code || st?.station_code || st?.code || '',
    station_name: row.station_name || st?.station_name || st?.name || '',
    tank_id: row.tank_id,
    tank_code: row.tank_code || tank?.tank_code || '',
    tank_name: row.tank_name || tank?.tank_name || '',
    delivery_type: row.delivery_type || 'TANKER_RECEIPT',
    receipt_group_id: row.receipt_group_id || null,
    delivery_date: row.delivery_date || row.invoice_date || '',
    invoice_date: row.delivery_date || row.invoice_date || '',
    invoice_no: row.invoice_no || '',
    supplier_id: row.supplier_id || null,
    supplier_name: row.supplier_name || 'Nhà cung cấp',
    fuel_category_id: row.fuel_category_id || tank?.fuel_category_id || null,
    item_code: canonicalFuel,
    fuel_type: canonicalFuel,
    fuel_name: row.fuel_name || tank?.fuel_name || canonicalFuel,
    doc_liters: docLiters,
    actual_liters: actualLiters,
    liters: actualLiters,
    temperature_c: row.temperature_c !== null && row.temperature_c !== undefined ? Number(row.temperature_c) : null,
    vcf: row.vcf !== null && row.vcf !== undefined ? Number(row.vcf) : null,
    transport_loss_liters: Number(row.transport_loss_liters ?? Number((docLiters - actualLiters).toFixed(3))),
    unit_price: unitPrice,
    amount,
    vehicle_plate: row.vehicle_plate || '',
    driver_name: row.driver_name || '',
    transport_company: row.transport_company || '',
    photo_path: sanitizePathOrNull(row.photo_path),
    purchase_invoice_id: row.purchase_invoice_id || null,
    voucher_id: row.voucher_id || null,
    ledger_posted_at: row.ledger_posted_at || null,
    note: row.note || '',
  };
};

/**
 * Tải song song tank_losses & tank_deliveries theo cửa sổ ngày (mặc định 60 ngày gần nhất).
 */
export const fetchTankOperations = async ({
  companyId = null,
  days = 60,
  stationId = 'ALL',
  stationsById = null,
  tanksById = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { tankLogs: [], tankDeliveries: [], error: null, mode: 'local' };
  }

  const fromDate =
    Number(days) > 0
      ? toVNDateString(new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000))
      : null;

  try {
    let lossQuery = supabase
      .from('tank_losses')
      .select(TANK_LOSS_COLUMNS)
      .order('log_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(400);

    let delivQuery = supabase
      .from('tank_deliveries')
      .select(TANK_DELIVERY_COLUMNS)
      .order('delivery_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500);

    if (companyId) {
      lossQuery = lossQuery.eq('company_id', companyId);
      delivQuery = delivQuery.eq('company_id', companyId);
    }
    if (fromDate) {
      lossQuery = lossQuery.gte('log_date', fromDate);
      delivQuery = delivQuery.gte('delivery_date', fromDate);
    }
    if (stationId && stationId !== 'ALL') {
      lossQuery = lossQuery.eq('station_id', stationId);
      delivQuery = delivQuery.eq('station_id', stationId);
    }

    const [lossRes, delivRes] = await Promise.all([lossQuery, delivQuery]);
    const errMsg = lossRes.error?.message || delivRes.error?.message || null;

    const tankLogs = (lossRes.data || [])
      .map((row) => normalizeTankLossRow(row, stationsById, tanksById))
      .filter(Boolean);
    const tankDeliveries = (delivRes.data || [])
      .map((row) => normalizeTankDeliveryRow(row, stationsById, tanksById))
      .filter(Boolean);

    return { tankLogs, tankDeliveries, error: errMsg, mode: 'supabase' };
  } catch (err) {
    return {
      tankLogs: [],
      tankDeliveries: [],
      error: err?.message || 'Lỗi tải dữ liệu vận hành bồn chứa',
      mode: 'supabase',
    };
  }
};

/**
 * Tải thêm lịch sử tank_losses & tank_deliveries cũ hơn beforeDate.
 */
export const loadMoreTankOperations = async ({
  companyId = null,
  beforeDate = null,
  days = 60,
  stationId = 'ALL',
  stationsById = null,
  tanksById = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !beforeDate) {
    return { tankLogs: [], tankDeliveries: [], error: null };
  }

  let lowerBound = null;
  if (Number(days) > 0) {
    const anchorMs = new Date(`${beforeDate}T00:00:00+07:00`).getTime();
    if (!Number.isNaN(anchorMs)) {
      lowerBound = toVNDateString(new Date(anchorMs - Number(days) * 24 * 60 * 60 * 1000));
    }
  }

  try {
    let lossQuery = supabase
      .from('tank_losses')
      .select(TANK_LOSS_COLUMNS)
      .lt('log_date', beforeDate)
      .order('log_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(300);

    let delivQuery = supabase
      .from('tank_deliveries')
      .select(TANK_DELIVERY_COLUMNS)
      .lt('delivery_date', beforeDate)
      .order('delivery_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(400);

    if (companyId) {
      lossQuery = lossQuery.eq('company_id', companyId);
      delivQuery = delivQuery.eq('company_id', companyId);
    }
    if (lowerBound) {
      lossQuery = lossQuery.gte('log_date', lowerBound);
      delivQuery = delivQuery.gte('delivery_date', lowerBound);
    }
    if (stationId && stationId !== 'ALL') {
      lossQuery = lossQuery.eq('station_id', stationId);
      delivQuery = delivQuery.eq('station_id', stationId);
    }

    const [lossRes, delivRes] = await Promise.all([lossQuery, delivQuery]);
    return {
      tankLogs: (lossRes.data || []).map((r) => normalizeTankLossRow(r, stationsById, tanksById)).filter(Boolean),
      tankDeliveries: (delivRes.data || []).map((r) => normalizeTankDeliveryRow(r, stationsById, tanksById)).filter(Boolean),
      error: lossRes.error?.message || delivRes.error?.message || null,
    };
  } catch (err) {
    return { tankLogs: [], tankDeliveries: [], error: err?.message || 'Lỗi tải thêm lịch sử bồn' };
  }
};

/**
 * Ghi nhận biên bản đo bồn (upload ảnh thước đo lên tank-dips/, gọi record_tank_loss_rpc, rollback file nếu lỗi).
 */
export const recordTankLossRemote = async ({
  payload = {},
  photoFile = null,
  companyId,
  stationId,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }

  const targetStationId = stationId || payload.station_id;
  if (!companyId) throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi lưu biên bản đo bồn.');
  if (!targetStationId) throw new Error('VALIDATION_ERROR: Thiếu station_id khi lưu biên bản đo bồn.');
  if (!payload.tank_id) throw new Error('VALIDATION_ERROR: Bắt buộc chọn bồn chứa (tank_id) khi đo bồn.');

  let uploadedPath = null;
  try {
    let photoPath = sanitizePathOrNull(payload.photo_path);
    if (photoFile) {
      const upRes = await uploadPrivateAttachment({
        file: photoFile,
        companyId,
        stationSegment: targetStationId,
        folder: ATTACHMENT_FOLDERS.TANK_DIPS,
        compressImage: true,
      });
      if (upRes.error || !upRes.path) {
        throw new Error(upRes.error || 'Không thể tải ảnh thước đo bồn lên Private Storage.');
      }
      uploadedPath = upRes.path;
      photoPath = upRes.path;
    }

    const rpcPayload = {
      station_id: targetStationId,
      tank_id: payload.tank_id,
      log_date: payload.log_date || toVNDateString(new Date()),
      fuel_type: payload.fuel_type || null,
      dip_value: payload.dip_value !== undefined && payload.dip_value !== '' && payload.dip_value !== null ? Number(payload.dip_value) : null,
      dip_unit: payload.dip_unit || 'MM',
      opening_liters: Number(payload.opening_liters ?? 0),
      imported_liters: Number(payload.imported_liters ?? 0),
      egas_sold_liters: Number(payload.egas_sold_liters ?? 0),
      actual_closing_liters: Number(payload.actual_closing_liters ?? 0),
      allowed_loss_percent:
        payload.allowed_loss_percent !== undefined && payload.allowed_loss_percent !== '' && payload.allowed_loss_percent !== null
          ? Number(payload.allowed_loss_percent)
          : undefined,
      photo_path: photoPath,
      recorded_by_name: payload.recorded_by_name || null,
      note: payload.note || null,
      idempotency_key: payload.idempotency_key || generateIdempotencyKey('tankloss'),
    };

    const { data, error } = await supabase.rpc('record_tank_loss_rpc', { p_payload: rpcPayload });
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      throw new Error(error.message || 'Lỗi ghi nhận đo bồn trên máy chủ.');
    }

    invalidateCachePrefix('tanks:');
    return { data, error: null, uploadedPath, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    throw err instanceof Error ? err : new Error(String(err || 'Lỗi ghi nhận đo bồn'));
  }
};

/**
 * Ghi nhận nhập bồn (1 dòng XML/CPNB hoặc mảng items xe bồn đa ngăn chung receipt_group_id).
 * Upload ảnh lên deliveries/, gọi record_tank_delivery_rpc, rollback file nếu lỗi.
 */
export const recordTankDeliveryRemote = async ({
  payload = {},
  photoFile = null,
  companyId,
  stationId,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }

  const targetStationId = stationId || payload.station_id;
  if (!companyId) throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi nhập bồn.');
  if (!targetStationId) throw new Error('VALIDATION_ERROR: Thiếu station_id khi nhập bồn.');

  let uploadedPath = null;
  try {
    let photoPath = sanitizePathOrNull(payload.photo_path);
    if (photoFile) {
      const upRes = await uploadPrivateAttachment({
        file: photoFile,
        companyId,
        stationSegment: targetStationId,
        folder: ATTACHMENT_FOLDERS.DELIVERIES,
        compressImage: true,
      });
      if (upRes.error || !upRes.path) {
        throw new Error(upRes.error || 'Không thể tải ảnh biên bản nhập xe bồn lên Private Storage.');
      }
      uploadedPath = upRes.path;
      photoPath = upRes.path;
    }

    const cleanItems = Array.isArray(payload.items)
      ? payload.items.map((it) => ({
          tank_id: it.tank_id,
          delivery_type: it.delivery_type || payload.delivery_type || 'TANKER_RECEIPT',
          invoice_no: it.invoice_no || payload.invoice_no || null,
          supplier_id: it.supplier_id || payload.supplier_id || null,
          supplier_name: it.supplier_name || payload.supplier_name || null,
          fuel_category_id: it.fuel_category_id || null,
          item_code: it.item_code || null,
          doc_liters: Number(it.doc_liters ?? it.actual_liters ?? it.liters ?? 0),
          actual_liters: Number(it.actual_liters ?? it.liters ?? 0),
          temperature_c: it.temperature_c !== undefined && it.temperature_c !== '' && it.temperature_c !== null ? Number(it.temperature_c) : null,
          vcf: it.vcf !== undefined && it.vcf !== '' && it.vcf !== null ? Number(it.vcf) : null,
          transport_loss_liters:
            it.transport_loss_liters !== undefined && it.transport_loss_liters !== null
              ? Number(it.transport_loss_liters)
              : null,
          unit_price: Number(it.unit_price ?? 0),
          amount: it.amount !== undefined && it.amount !== null ? Number(it.amount) : null,
          vehicle_plate: it.vehicle_plate || payload.vehicle_plate || null,
          driver_name: it.driver_name || payload.driver_name || null,
          transport_company: it.transport_company || payload.transport_company || null,
          photo_path: sanitizePathOrNull(it.photo_path) || photoPath,
          purchase_invoice_id: it.purchase_invoice_id || payload.purchase_invoice_id || null,
          note: it.note || payload.note || null,
        }))
      : null;

    const rpcPayload = {
      station_id: targetStationId,
      delivery_type: payload.delivery_type || 'TANKER_RECEIPT',
      receipt_group_id: payload.receipt_group_id || null,
      delivery_date: payload.delivery_date || payload.invoice_date || toVNDateString(new Date()),
      invoice_no: payload.invoice_no || null,
      supplier_id: payload.supplier_id || null,
      supplier_name: payload.supplier_name || null,
      vehicle_plate: payload.vehicle_plate || null,
      driver_name: payload.driver_name || null,
      transport_company: payload.transport_company || null,
      photo_path: photoPath,
      purchase_invoice_id: payload.purchase_invoice_id || null,
      note: payload.note || null,
      idempotency_key: payload.idempotency_key || generateIdempotencyKey('delivery'),
      ...(cleanItems && cleanItems.length > 0
        ? { items: cleanItems }
        : {
            tank_id: payload.tank_id,
            fuel_category_id: payload.fuel_category_id || null,
            item_code: payload.item_code || null,
            doc_liters: Number(payload.doc_liters ?? payload.actual_liters ?? payload.liters ?? 0),
            actual_liters: Number(payload.actual_liters ?? payload.liters ?? 0),
            temperature_c: payload.temperature_c !== undefined && payload.temperature_c !== '' && payload.temperature_c !== null ? Number(payload.temperature_c) : null,
            vcf: payload.vcf !== undefined && payload.vcf !== '' && payload.vcf !== null ? Number(payload.vcf) : null,
            unit_price: Number(payload.unit_price ?? 0),
            amount: payload.amount !== undefined && payload.amount !== null ? Number(payload.amount) : null,
          }),
    };

    const { data, error } = await supabase.rpc('record_tank_delivery_rpc', { p_payload: rpcPayload });
    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      throw new Error(error.message || 'Lỗi ghi nhận nhập xe bồn trên máy chủ.');
    }

    invalidateCachePrefix('tanks:');
    return { data, error: null, uploadedPath, mode: 'supabase' };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    throw err instanceof Error ? err : new Error(String(err || 'Lỗi ghi nhận nhập bồn'));
  }
};

/**
 * Pure helper: Nhóm các dòng tank_deliveries thành phiếu nhập xe bồn đa ngăn (tankerReceipts) theo receipt_group_id.
 */
export const deriveTankerReceiptsFromDeliveries = (deliveries = [], stationsOrMap = null) => {
  const list = Array.isArray(deliveries) ? deliveries : [];
  const stationsById = toLookupMap(stationsOrMap);
  const groups = new Map();

  list.forEach((d) => {
    if (!d) return;
    if (d.delivery_type && d.delivery_type !== 'TANKER_RECEIPT' && d.delivery_type !== 'INTERNAL_CPNB') {
      return;
    }
    const groupKey = d.receipt_group_id
      ? String(d.receipt_group_id)
      : `${d.delivery_date || d.invoice_date || ''}:${d.station_id || ''}:${d.vehicle_plate || d.id}`;

    const st = d.station_id ? stationsById.get(String(d.station_id)) : null;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        id: d.receipt_group_id || d.id,
        receipt_group_id: d.receipt_group_id || null,
        station_id: d.station_id,
        station_code: d.station_code || st?.station_code || st?.code || '',
        station_name: d.station_name || st?.station_name || st?.name || '',
        receipt_date: d.delivery_date || d.invoice_date || '',
        ron95_e10_liters: 0,
        e5_liters: 0,
        do_005_liters: 0,
        do_0001_liters: 0,
        internal_supply_liters: 0,
        total_liters: 0,
        vehicle_plate: d.vehicle_plate || '',
        driver_name: d.driver_name || '',
        transport_company: d.transport_company || '',
        photo_path: d.photo_path || null,
        note: d.note || '',
        created_at: d.created_at || '',
        items: [],
      });
    }

    const grp = groups.get(groupKey);
    const liters = Number(d.actual_liters ?? d.liters ?? 0);
    const fuel = mapCanonicalFuelType(d.item_code || d.fuel_type);
    grp.total_liters = Number((grp.total_liters + liters).toFixed(3));
    if (d.delivery_type === 'INTERNAL_CPNB') {
      grp.internal_supply_liters = Number((grp.internal_supply_liters + liters).toFixed(3));
    } else if (fuel === 'RON95_III') {
      grp.ron95_e10_liters = Number((grp.ron95_e10_liters + liters).toFixed(3));
    } else if (fuel === 'E5_RON92') {
      grp.e5_liters = Number((grp.e5_liters + liters).toFixed(3));
    } else if (fuel === 'DO_0001S') {
      grp.do_0001_liters = Number((grp.do_0001_liters + liters).toFixed(3));
    } else {
      grp.do_005_liters = Number((grp.do_005_liters + liters).toFixed(3));
    }
    if (!grp.photo_path && d.photo_path) grp.photo_path = d.photo_path;
    grp.items.push(d);
  });

  return Array.from(groups.values()).sort((a, b) =>
    String(b.receipt_date || '').localeCompare(String(a.receipt_date || '')) ||
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );
};

/**
 * Pure helper: Tính động bảng tổng hợp Cấp phát nội bộ (CPNB) từ tank_deliveries (INTERNAL_CPNB) & shiftLogs (vòi is_internal).
 */
export const deriveInternalSupplySummary = (deliveries = [], shiftLogs = [], stationsOrMap = null) => {
  const stationsById = toLookupMap(stationsOrMap);
  const byDate = new Map();

  const ensureDay = (dateStr, stationLabel = '') => {
    if (!byDate.has(dateStr)) {
      byDate.set(dateStr, {
        id: `cpnb-${dateStr}`,
        log_date: dateStr,
        station_labels: new Set(),
        e5_import: 0,
        do_import: 0,
        e5_dispensed: 0,
        do_dispensed: 0,
      });
    }
    const rec = byDate.get(dateStr);
    if (stationLabel) rec.station_labels.add(stationLabel);
    return rec;
  };

  (Array.isArray(deliveries) ? deliveries : []).forEach((d) => {
    if (!d || d.delivery_type !== 'INTERNAL_CPNB') return;
    const dateStr = d.delivery_date || d.invoice_date;
    if (!dateStr) return;
    const st = d.station_id ? stationsById.get(String(d.station_id)) : null;
    const rec = ensureDay(dateStr, d.station_code || st?.station_code || '');
    const fuel = mapCanonicalFuelType(d.item_code || d.fuel_type);
    const liters = Number(d.actual_liters ?? d.liters ?? 0);
    if (fuel === 'E5_RON92' || fuel === 'RON95_III') {
      rec.e5_import = Number((rec.e5_import + liters).toFixed(3));
    } else {
      rec.do_import = Number((rec.do_import + liters).toFixed(3));
    }
  });

  (Array.isArray(shiftLogs) ? shiftLogs : []).forEach((sh) => {
    if (!sh || !Array.isArray(sh.nozzle_readings)) return;
    const dateStr = sh.shift_date;
    if (!dateStr) return;
    const st = sh.station_id ? stationsById.get(String(sh.station_id)) : null;
    sh.nozzle_readings.forEach((nz) => {
      if (!nz?.is_internal) return;
      const computed = computeNozzleReading(nz);
      const out = Math.max(
        0,
        Number(computed.raw_elec_liters || 0) -
          Number(nz.venting_liters || 0) -
          Number(nz.calibration_return_liters || 0)
      );
      if (out <= 0) return;
      const rec = ensureDay(dateStr, sh.station_code || st?.station_code || '');
      const fuel = mapCanonicalFuelType(nz.fuel_type || nz.item_code);
      if (fuel === 'E5_RON92' || fuel === 'RON95_III') {
        rec.e5_dispensed = Number((rec.e5_dispensed + out).toFixed(3));
      } else {
        rec.do_dispensed = Number((rec.do_dispensed + out).toFixed(3));
      }
    });
  });

  const chronological = Array.from(byDate.values()).sort((a, b) =>
    String(a.log_date).localeCompare(String(b.log_date))
  );

  let runningE5 = 0;
  let runningDo = 0;
  return chronological.map((row) => {
    const e5_open = Number(runningE5.toFixed(3));
    const do_open = Number(runningDo.toFixed(3));
    const e5_close = Number((e5_open + row.e5_import - row.e5_dispensed).toFixed(3));
    const do_close = Number((do_open + row.do_import - row.do_dispensed).toFixed(3));
    runningE5 = e5_close;
    runningDo = do_close;
    const stLabels = Array.from(row.station_labels).filter(Boolean).join(', ');
    return {
      id: row.id,
      log_date: row.log_date,
      note: stLabels ? `Tổng hợp CPNB (${stLabels})` : 'Tổng hợp CPNB từ chốt ca & nhập bồn',
      e5_open,
      do_open,
      e5_import: row.e5_import,
      do_import: row.do_import,
      e5_dispensed: row.e5_dispensed,
      do_dispensed: row.do_dispensed,
      e5_close,
      do_close,
    };
  });
};

/**
 * Đăng ký Realtime cho 2 bảng tank_losses & tank_deliveries (lọc company_id, debounce 300ms).
 */
export const subscribeTankOperationsRealtime = (companyId, onChange, debounceMs = 300) => {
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
    .channel(`realtime:tank_ops:${companyId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'tank_losses', filter: `company_id=eq.${companyId}` },
      triggerDebounced
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'tank_deliveries', filter: `company_id=eq.${companyId}` },
      triggerDebounced
    )
    .subscribe();

  return () => {
    if (timerId) clearTimeout(timerId);
    supabase.removeChannel(channel);
  };
};
