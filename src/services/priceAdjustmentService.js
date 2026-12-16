/**
 * priceAdjustmentService.js — Tầng dịch vụ Supabase & Pure Helpers cho phân hệ Điều hành giá
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Single Source of Truth trên Supabase PostgreSQL + Private Storage bucket 'price-notices'
 * - Tuyệt đối không lưu Base64 vào state kéo dài hay DB
 * - Tách toàn bộ logic fetch/RPC/Storage/Realtime/tính giá theo effective_at khỏi DataContext.jsx
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { normalizeVndPrice } from '../utils/erpHelpers.js';
import { getTodayVN } from '../utils/vnDate.js';

export const PRICE_NOTICES_BUCKET = 'price-notices';
const MAX_TIMEOUT_MS = 2147483000; // Giới hạn an toàn 32-bit signed int cho setTimeout (~24.8 ngày)

const ALLOWED_NOTICE_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function generateUuidV4() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Môi trường trình duyệt không hỗ trợ crypto CSPRNG để tạo UUID an toàn.');
}

function resolveSafeFileExt(file) {
  const mime = String(file?.type || '').toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  const rawName = String(file?.name || '').toLowerCase();
  const match = rawName.match(/\.([a-z0-9]{2,5})$/);
  if (match && ['pdf', 'jpg', 'jpeg', 'png', 'webp'].includes(match[1])) {
    return match[1] === 'jpeg' ? 'jpg' : match[1];
  }
  return 'jpg';
}

function resolveSafeMime(file, ext) {
  const mime = String(file?.type || '').toLowerCase();
  if (ALLOWED_NOTICE_MIMES.has(mime)) return mime;
  if (mime === 'image/jpg') return 'image/jpeg';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Quy đổi mốc effective_at của kỳ giá về epoch milliseconds (theo Asia/Ho_Chi_Minh +07:00 nếu thiếu timezone).
 */
export function parseEffectiveAtMs(adj) {
  if (!adj || typeof adj !== 'object') return 0;
  if (adj.effective_at) {
    const ms = Date.parse(adj.effective_at);
    if (Number.isFinite(ms)) return ms;
  }
  const dateStr = String(adj.effective_date || '').trim();
  if (!dateStr) return 0;
  const rawTime = String(adj.effective_time || '15:00').trim();
  const hhmm = rawTime.slice(0, 5);
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${dateStr}T${hhmm}:00+07:00` : dateStr;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Chuẩn hóa bản ghi từ Supabase (join items + station_acks) về shape tương thích 100% với UI hiện hữu.
 */
export function normalizePriceAdjustmentRow(row) {
  if (!row || typeof row !== 'object') return null;

  const rawItems = Array.isArray(row.price_adjustment_items)
    ? [...row.price_adjustment_items].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0))
    : Array.isArray(row.items)
    ? row.items
    : [];

  const items = rawItems.map((it) => ({
    id: it.id || null,
    fuel_category_id: it.fuel_category_id || null,
    item_code: it.item_code,
    item_name: it.item_name,
    zone1_old: Number(it.zone1_old || 0),
    zone1_new: Number(it.zone1_new || 0),
    zone1_diff: Number(it.zone1_diff || 0),
    zone2_old: Number(it.zone2_old || 0),
    zone2_new: Number(it.zone2_new || 0),
    zone2_diff: Number(it.zone2_diff || 0),
    sort_order: Number(it.sort_order || 0),
  }));

  const rawAcks = Array.isArray(row.price_adjustment_station_acks)
    ? [...row.price_adjustment_station_acks].sort((a, b) =>
        String(a.station_code || '').localeCompare(String(b.station_code || ''))
      )
    : Array.isArray(row.station_acknowledgements)
    ? row.station_acknowledgements
    : [];

  const stationAcknowledgements = rawAcks.map((ack) => {
    const regionZone = Number(ack.region_zone) === 2 || ack.price_zone === 'ZONE_2' ? 2 : 1;
    return {
      id: ack.id || null,
      station_id: String(ack.station_id),
      station_code: ack.station_code || '',
      station_name: ack.station_name || '',
      region_zone: regionZone,
      price_zone: regionZone === 2 ? 'ZONE_2' : 'ZONE_1',
      acknowledged: Boolean(ack.acknowledged),
      acknowledged_by: ack.acknowledged_by_name || ack.acknowledged_by || null,
      acknowledged_by_id: ack.acknowledged_by || null,
      acknowledged_at: ack.acknowledged_at || null,
      pump_photo_path: ack.pump_photo_path || null,
      pump_photo_url: ack.pump_photo_url || null,
    };
  });

  const cleanTime = String(row.effective_time || '15:00').trim().slice(0, 5);
  const effAt =
    row.effective_at ||
    (row.effective_date ? `${row.effective_date}T${cleanTime}:00+07:00` : null);

  return {
    id: row.id,
    company_id: row.company_id || null,
    decision_no: row.decision_no,
    voucher_id: row.decision_no,
    bct_dispatch_no: row.bct_dispatch_no || '',
    bct_dispatch_date: row.bct_dispatch_date || row.effective_date || '',
    effective_date: row.effective_date || '',
    effective_time: cleanTime,
    effective_at: effAt,
    recipient_text: row.recipient_text || 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
    source_method: row.source_method || 'MANUAL',
    status: row.status || 'PUBLISHED',
    notice_file_path: row.notice_file_path || null,
    notice_file_name: row.notice_file_name || null,
    notice_file_mime: row.notice_file_mime || null,
    notice_file_size: row.notice_file_size || null,
    published_by: row.published_by_name || row.published_by || '',
    published_by_id: row.published_by || null,
    published_at: row.published_at || row.created_at || null,
    voided_by: row.voided_by || null,
    voided_at: row.voided_at || null,
    void_reason: row.void_reason || null,
    version: Number(row.version || 1),
    items,
    station_acknowledgements: stationAcknowledgements,
  };
}

/**
 * Tách kỳ giá đang có hiệu lực (effective_at <= nowMs) và kỳ giá chờ hiệu lực gần nhất (effective_at > nowMs).
 */
export function resolveEffectiveAndPendingAdjustments(priceAdjustments = [], nowMs = Date.now()) {
  const published = (Array.isArray(priceAdjustments) ? priceAdjustments : [])
    .filter((p) => p && p.status === 'PUBLISHED' && Array.isArray(p.items) && p.items.length > 0)
    .map((p) => ({ adj: p, effMs: parseEffectiveAtMs(p) }));

  const activeCandidates = published
    .filter((x) => x.effMs <= nowMs)
    .sort((a, b) => b.effMs - a.effMs);

  const pendingCandidates = published
    .filter((x) => x.effMs > nowMs)
    .sort((a, b) => a.effMs - b.effMs);

  const pendingEntry = pendingCandidates[0] || null;
  const nextWakeDelayMs = pendingEntry
    ? Math.min(MAX_TIMEOUT_MS, Math.max(500, pendingEntry.effMs - nowMs + 250))
    : null;

  return {
    effective: activeCandidates[0]?.adj || null,
    pending: pendingEntry?.adj || null,
    nextWakeDelayMs,
  };
}

/**
 * Tính bản đồ giá bán lẻ Vùng 1 & Vùng 2 từ kỳ giá đang hiệu lực (fallback fuelCategories / legacy).
 */
export function buildRetailPriceMap({
  effectiveAdjustment = null,
  legacyPriceUpdates = [],
  fuelCategories = [],
  fallbackCategories = [],
} = {}) {
  if (effectiveAdjustment && Array.isArray(effectiveAdjustment.items) && effectiveAdjustment.items.length > 0) {
    const p = {
      RON95_III: 19100,
      RON95_V: 0,
      E5_RON92: 18570,
      DO_005S: 26340,
      DO_0001S: 28140,
      RON95_III_ZONE1: 19100,
      RON95_III_ZONE2: 19480,
      RON95_V_ZONE1: 0,
      RON95_V_ZONE2: 0,
      E5_RON92_ZONE1: 18570,
      E5_RON92_ZONE2: 18940,
      DO_005S_ZONE1: 26340,
      DO_005S_ZONE2: 26860,
      DO_0001S_ZONE1: 28140,
      DO_0001S_ZONE2: 28700,
    };
    effectiveAdjustment.items.forEach((it) => {
      const code = String(it.item_code || '').toUpperCase();
      const name = String(it.item_name || '').toUpperCase();
      const z1 = Number(it.zone1_new || 0);
      const z2 = Number(it.zone2_new || 0) || (z1 > 0 ? Math.round((z1 * 1.02) / 10) * 10 : 0);
      if (code && z1 > 0) {
        p[code] = z1;
        p[`${code}_ZONE1`] = z1;
        if (z2 > 0) p[`${code}_ZONE2`] = z2;
      }
      const isLevel5Gas =
        !code.includes('0001S') &&
        !code.includes('005S') &&
        !name.includes('DIEZEN') &&
        !name.includes('ĐIÊZEN') &&
        !name.includes('DIESEL') &&
        (code.includes('RON95-E10-V') ||
          code.includes('RON95-M5') ||
          code === 'RON95_V' ||
          code === 'RON95-V' ||
          /(?:RON\s*95|E10).*(?:MỨC\s*5|MUC\s*5|-V\b|\bV\b|M5\b)/.test(`${code} ${name}`));

      if (code.includes('0001S') || name.includes('0,001S') || name.includes('0.001S')) {
        if (z1 > 0) {
          p.DO_0001S = z1;
          p.DO_0001S_ZONE1 = z1;
        }
        if (z2 > 0) p.DO_0001S_ZONE2 = z2;
      } else if (code.includes('005S') || name.includes('0,05S') || name.includes('0.05S')) {
        if (z1 > 0) {
          p.DO_005S = z1;
          p.DO_005S_ZONE1 = z1;
        }
        if (z2 > 0) p.DO_005S_ZONE2 = z2;
      } else if (code.includes('RON92') || code.includes('E5') || name.includes('RON92') || name.includes('E5')) {
        if (z1 > 0) {
          p.E5_RON92 = z1;
          p.E5_RON92_ZONE1 = z1;
        }
        if (z2 > 0) p.E5_RON92_ZONE2 = z2;
      } else if (isLevel5Gas) {
        if (z1 > 0) {
          p.RON95_V = z1;
          p.RON95_V_ZONE1 = z1;
        }
        if (z2 > 0) p.RON95_V_ZONE2 = z2;
      } else if (code.includes('RON95') || name.includes('RON95') || name.includes('RON 95') || code.includes('E10') || name.includes('E10')) {
        if (z1 > 0 && (!p._hasPrimaryRon95 || code === 'RON95-E10-M3' || code === 'RON95_III')) {
          p.RON95_III = z1;
          p.RON95_III_ZONE1 = z1;
          if (z2 > 0) p.RON95_III_ZONE2 = z2;
          p._hasPrimaryRon95 = true;
        }
      }
    });
    delete p._hasPrimaryRon95;
    return p;
  }

  const raw = (!isSupabaseMode() && Array.isArray(legacyPriceUpdates) && legacyPriceUpdates[0]?.fuel_prices) || {};
  const catList =
    Array.isArray(fuelCategories) && fuelCategories.length > 0
      ? fuelCategories
      : Array.isArray(fallbackCategories)
      ? fallbackCategories
      : [];
  const catPrices = {};
  catList.forEach((cat) => {
    if (!cat || cat.is_active === false) return;
    const code = String(cat.item_code || '').toUpperCase();
    const name = String(cat.item_name || '').toUpperCase();
    const z1 = Number(cat.retail_price_zone1 ?? cat.zone1_price ?? cat.unit_price ?? 0);
    const z2 = Number(cat.retail_price_zone2 ?? cat.zone2_price ?? 0);
    if (z1 <= 0) return;
    if (
      code.includes('RON95-E10-V') ||
      code.includes('RON95-M5') ||
      code === 'RON95_V' ||
      code === 'RON95-V' ||
      /(?:RON\s*95|E10).*(?:MỨC\s*5|MUC\s*5|-V\b|\bV\b|M5\b)/.test(`${code} ${name}`)
    ) {
      catPrices.RON95_V = z1;
      if (z2 > 0) catPrices.RON95_V_ZONE2 = z2;
    } else if (code.includes('RON95') || name.includes('RON95') || name.includes('RON 95') || code.includes('E10') || name.includes('E10')) {
      catPrices.RON95_III = z1;
      if (z2 > 0) catPrices.RON95_III_ZONE2 = z2;
    } else if (code.includes('RON92') || code.includes('E5') || name.includes('RON92') || name.includes('E5')) {
      catPrices.E5_RON92 = z1;
      if (z2 > 0) catPrices.E5_RON92_ZONE2 = z2;
    } else if (code.includes('005S') || code.includes('0,05S') || name.includes('0,05S') || name.includes('0.05S')) {
      catPrices.DO_005S = z1;
      if (z2 > 0) catPrices.DO_005S_ZONE2 = z2;
    } else if (code.includes('0001S') || code.includes('0,001S') || name.includes('0,001S') || name.includes('0.001S')) {
      catPrices.DO_0001S = z1;
      if (z2 > 0) catPrices.DO_0001S_ZONE2 = z2;
    }
  });

  const r95 = normalizeVndPrice(raw.RON95_III || catPrices.RON95_III, 19100);
  const r95v = Number(raw.RON95_V || catPrices.RON95_V || 0);
  const e5 = normalizeVndPrice(raw.E5_RON92 || catPrices.E5_RON92, 18570);
  const do05 = normalizeVndPrice(raw.DO_005S || catPrices.DO_005S, 26340);
  const do01 = normalizeVndPrice(raw.DO_0001S || catPrices.DO_0001S, 28140);
  return {
    RON95_III: r95,
    RON95_V: r95v,
    E5_RON92: e5,
    DO_005S: do05,
    DO_0001S: do01,
    RON95_III_ZONE1: r95,
    RON95_III_ZONE2: catPrices.RON95_III_ZONE2 || 19480,
    RON95_V_ZONE1: r95v,
    RON95_V_ZONE2: catPrices.RON95_V_ZONE2 || (r95v > 0 ? Math.round((r95v * 1.02) / 10) * 10 : 0),
    E5_RON92_ZONE1: e5,
    E5_RON92_ZONE2: catPrices.E5_RON92_ZONE2 || 18940,
    DO_005S_ZONE1: do05,
    DO_005S_ZONE2: catPrices.DO_005S_ZONE2 || 26860,
    DO_0001S_ZONE1: do01,
    DO_0001S_ZONE2: catPrices.DO_0001S_ZONE2 || 28700,
  };
}

/**
 * Tra đơn giá bán lẻ theo trạm — hỗ trợ chuẩn UUID string & cột region_zone (1 | 2) từ Supabase.
 */
export function resolveStationRetailPrice({
  fuelType,
  stationIdOrCode,
  retailPrices = {},
  stations = [],
  configStations = [],
}) {
  const keyStr = stationIdOrCode !== null && stationIdOrCode !== undefined ? String(stationIdOrCode).trim() : '';
  const matchStation = (list) =>
    (Array.isArray(list) ? list : []).find(
      (s) =>
        s &&
        (String(s.id) === keyStr ||
          String(s.station_code || '') === keyStr ||
          String(s.code || '') === keyStr)
    );

  const st = keyStr ? matchStation(stations) || matchStation(configStations) : null;
  const hasExplicitZone = st?.region_zone !== undefined && st?.region_zone !== null;
  const isZone2 = hasExplicitZone
    ? Number(st.region_zone) === 2
    : st?.price_zone === 'ZONE_2' ||
      (!st?.price_zone &&
        (keyStr === '2' ||
          keyStr === 'HSP-CH02' ||
          String(st?.station_code || st?.code || '') === 'HSP-CH02' ||
          String(st?.name || st?.station_name || '').includes('CH02') ||
          String(st?.name || st?.station_name || '').includes('Thiên An')));

  if (fuelType === 'RON95_III' || fuelType === 'RON95-E10-M3') {
    return isZone2
      ? retailPrices.RON95_III_ZONE2 || 19480
      : retailPrices.RON95_III_ZONE1 || retailPrices.RON95_III || 19100;
  }
  if (fuelType === 'RON95_V' || fuelType === 'RON95-E10-V' || fuelType === 'RON95-M5') {
    const exactZ2 = retailPrices.RON95_V_ZONE2 || retailPrices['RON95-E10-V_ZONE2'] || retailPrices['RON95-M5_ZONE2'] || 0;
    const exactZ1 = retailPrices.RON95_V_ZONE1 || retailPrices.RON95_V || retailPrices['RON95-E10-V'] || retailPrices['RON95-M5'] || 0;
    return isZone2 ? exactZ2 : exactZ1;
  }
  if (fuelType === 'E5_RON92') {
    return isZone2
      ? retailPrices.E5_RON92_ZONE2 || 18940
      : retailPrices.E5_RON92_ZONE1 || retailPrices.E5_RON92 || 18570;
  }
  if (fuelType === 'DO_005S' || fuelType === 'DO-005S-M2') {
    return isZone2
      ? retailPrices.DO_005S_ZONE2 || 26860
      : retailPrices.DO_005S_ZONE1 || retailPrices.DO_005S || 26340;
  }
  if (fuelType === 'DO_0001S' || fuelType === 'DO-0001S-M5') {
    return isZone2
      ? retailPrices.DO_0001S_ZONE2 || 28700
      : retailPrices.DO_0001S_ZONE1 || retailPrices.DO_0001S || 28140;
  }
  const keyUp = String(fuelType || '').toUpperCase();
  if (keyUp) {
    const dyn = isZone2 ? retailPrices[`${keyUp}_ZONE2`] : retailPrices[`${keyUp}_ZONE1`] || retailPrices[keyUp];
    if (Number(dyn || 0) > 0) return Number(dyn);
  }
  return retailPrices[fuelType] || 0;
}

/**
 * Tra đơn giá bán lẻ đúng tại một mốc thời gian lịch sử (cho Chốt ca M16 / đối chiếu lịch sử).
 */
export function getRetailPriceAtFromList({
  priceAdjustments = [],
  legacyPriceUpdates = [],
  fuelCategories = [],
  fallbackCategories = [],
  stations = [],
  configStations = [],
  fuelType,
  stationIdOrCode,
  targetTimestamp = Date.now(),
}) {
  let targetMs = Date.now();
  if (typeof targetTimestamp === 'number' && Number.isFinite(targetTimestamp)) {
    targetMs = targetTimestamp;
  } else if (targetTimestamp instanceof Date) {
    targetMs = targetTimestamp.getTime();
  } else if (typeof targetTimestamp === 'string' && targetTimestamp.trim()) {
    const clean = targetTimestamp.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(clean)
      ? Date.parse(`${clean}T23:59:59+07:00`)
      : Date.parse(clean);
    if (Number.isFinite(parsed)) targetMs = parsed;
  }

  const { effective } = resolveEffectiveAndPendingAdjustments(priceAdjustments, targetMs);
  const priceMap = buildRetailPriceMap({
    effectiveAdjustment: effective,
    legacyPriceUpdates,
    fuelCategories,
    fallbackCategories,
  });

  return resolveStationRetailPrice({
    fuelType,
    stationIdOrCode,
    retailPrices: priceMap,
    stations,
    configStations,
  });
}

// =============================================================================
// LOCAL FALLBACK HELPERS (CHỈ DÙNG Ở CHẾ ĐỘ LOCAL/DEV — KHÔNG GỌI Ở SUPABASE MODE)
// =============================================================================

export function buildLocalPriceAdjustmentRecord({
  adjustmentData,
  currentUser,
  existingAdjustments = [],
  stations = [],
  fallbackStations = [],
}) {
  const now = new Date();
  const effDate = adjustmentData.effective_date || getTodayVN();
  const effTime = String(adjustmentData.effective_time || '15:00').trim().slice(0, 5);
  const yy = effDate.slice(2, 4) || String(now.getFullYear()).slice(-2);
  const mm = effDate.slice(5, 7) || String(now.getMonth() + 1).padStart(2, '0');
  const existingThisMonth = (existingAdjustments || []).filter((p) => p.decision_no?.includes(`QĐDG-${yy}${mm}`));
  const seq = existingThisMonth.length + 1;
  const decisionNo = adjustmentData.decision_no || `QĐDG-${yy}${mm}-${String(seq).padStart(2, '0')}`;

  const stationList = (Array.isArray(stations) && stations.length > 0 ? stations : fallbackStations).map((st) => {
    const regionZone = Number(st.region_zone) === 2 || st.price_zone === 'ZONE_2' ? 2 : 1;
    return {
      station_id: String(st.id),
      station_code: st.station_code || st.code,
      station_name: st.station_name || st.name,
      region_zone: regionZone,
      price_zone: regionZone === 2 ? 'ZONE_2' : 'ZONE_1',
      acknowledged: false,
      acknowledged_by: null,
      acknowledged_at: null,
      pump_photo_path: null,
      pump_photo_url: null,
    };
  });

  return {
    id: adjustmentData.id || `pa-${effDate.replace(/-/g, '')}-${Date.now().toString().slice(-4)}`,
    decision_no: decisionNo,
    voucher_id: decisionNo,
    bct_dispatch_no: adjustmentData.bct_dispatch_no || '',
    bct_dispatch_date: adjustmentData.bct_dispatch_date || effDate,
    effective_date: effDate,
    effective_time: effTime,
    effective_at: `${effDate}T${effTime}:00+07:00`,
    recipient_text: adjustmentData.recipient_text || 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
    source_method: adjustmentData.source_method || 'MANUAL',
    status: 'PUBLISHED',
    notice_file_path: adjustmentData.notice_file_path || null,
    notice_file_name: adjustmentData.notice_file_name || null,
    notice_file_mime: adjustmentData.notice_file_mime || null,
    notice_file_size: adjustmentData.notice_file_size || null,
    published_by: currentUser?.full_name
      ? `${currentUser.full_name} (${currentUser.role_name || currentUser.role_code})`
      : currentUser?.role_name || currentUser?.role_code || 'Nhân sự được phân quyền',
    published_at: now.toISOString(),
    voided_by: null,
    voided_at: null,
    void_reason: null,
    items: Array.isArray(adjustmentData.items) ? adjustmentData.items : [],
    station_acknowledgements: stationList,
  };
}

export function buildPriceDecisionVoucherSnapshot(publishedAdjustment, systemConfig) {
  return {
    id: `vv-qddg-${Date.now()}`,
    voucher_no: publishedAdjustment.decision_no,
    voucher_type: 'QDDG',
    voucher_date: publishedAdjustment.effective_date || getTodayVN(),
    station_id: 'ALL',
    partner_name: publishedAdjustment.recipient_text || 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
    partner_address: 'Hệ thống Cửa hàng Xăng dầu Hà Sơn Petro',
    partner_tax_code: '',
    reason: `Quyết định điều chỉnh giá bán lẻ xăng dầu theo Công văn ${publishedAdjustment.bct_dispatch_no}`,
    effective_time: `${publishedAdjustment.effective_time || '15:00'} ngày ${publishedAdjustment.effective_date}`,
    bct_dispatch_no: publishedAdjustment.bct_dispatch_no,
    bct_dispatch_date: publishedAdjustment.bct_dispatch_date,
    items: publishedAdjustment.items,
    amount: 0,
    amount_in_words: 'Điều chỉnh giá niêm yết bán lẻ toàn hệ thống',
    attached_docs_count: 1,
    attached_docs_note: `Công văn ${publishedAdjustment.bct_dispatch_no} của Bộ Công Thương`,
    doc_status: 'POSTED',
    signatories: {
      director: systemConfig?.companyLegal?.signatories?.director || '',
    },
  };
}

export function applyLocalPriceAcknowledge(priceAdjustments = [], { adjustmentId, stationId, currentUser, pumpPhotoUrl = null }) {
  let updatedDecisionNo = '';
  let updatedStationName = '';
  const targetStationKey = String(stationId ?? '');
  const nextList = (Array.isArray(priceAdjustments) ? priceAdjustments : []).map((adj) => {
    if (adj.id !== adjustmentId && adj.decision_no !== adjustmentId) return adj;
    updatedDecisionNo = adj.decision_no;
    return {
      ...adj,
      station_acknowledgements: (adj.station_acknowledgements || []).map((ack) => {
        if (String(ack.station_id ?? '') !== targetStationKey) return ack;
        updatedStationName = ack.station_name;
        return {
          ...ack,
          acknowledged: true,
          acknowledged_by: currentUser?.full_name || 'Cửa Hàng Trưởng',
          acknowledged_at: new Date().toISOString(),
          pump_photo_url: typeof pumpPhotoUrl === 'string' ? pumpPhotoUrl : ack.pump_photo_url || null,
        };
      }),
    };
  });
  return { nextList, updatedDecisionNo, updatedStationName };
}

export function applyLocalPriceVoid(priceAdjustments = [], { adjustmentId, reason, currentUser }) {
  let voidedDecisionNo = '';
  const nextList = (Array.isArray(priceAdjustments) ? priceAdjustments : []).map((adj) => {
    if (adj.id !== adjustmentId && adj.decision_no !== adjustmentId) return adj;
    voidedDecisionNo = adj.decision_no;
    return {
      ...adj,
      status: 'VOIDED',
      void_reason: reason,
      voided_by: currentUser?.full_name || currentUser?.role_code || 'Quản trị viên',
      voided_at: new Date().toISOString(),
    };
  });
  return { nextList, voidedDecisionNo };
}

// =============================================================================
// SUPABASE DATABASE, RPC, STORAGE & REALTIME API
// =============================================================================

/**
 * Đọc danh sách kỳ điều hành giá kèm items & station_acks từ Supabase PostgreSQL.
 */
export async function fetchPriceAdjustments({ companyId = null, limit = 30 } = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: [], error: null, mode: 'local' };
  }
  try {
    let query = supabase
      .from('price_adjustments')
      .select(`
        id,
        company_id,
        decision_no,
        bct_dispatch_no,
        bct_dispatch_date,
        effective_date,
        effective_time,
        effective_at,
        recipient_text,
        source_method,
        status,
        notice_file_path,
        notice_file_name,
        notice_file_mime,
        notice_file_size,
        published_by,
        published_by_name,
        published_at,
        voided_by,
        voided_at,
        void_reason,
        version,
        created_at,
        price_adjustment_items (
          id,
          fuel_category_id,
          item_code,
          item_name,
          zone1_old,
          zone1_new,
          zone1_diff,
          zone2_old,
          zone2_new,
          zone2_diff,
          sort_order
        ),
        price_adjustment_station_acks (
          id,
          station_id,
          station_code,
          station_name,
          region_zone,
          acknowledged,
          acknowledged_by,
          acknowledged_by_name,
          acknowledged_at,
          pump_photo_path
        )
      `)
      .order('effective_at', { ascending: false })
      .limit(limit);

    if (companyId) {
      query = query.eq('company_id', companyId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message, mode: 'supabase' };
    }

    const normalized = (Array.isArray(data) ? data : [])
      .map(normalizePriceAdjustmentRow)
      .filter(Boolean);

    return { data: normalized, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: [], error: err?.message || 'Lỗi tải danh sách kỳ điều hành giá', mode: 'supabase' };
  }
}

/**
 * Upload file công văn gốc (PDF/ảnh) lên Private Bucket 'price-notices'.
 * Đường dẫn bắt buộc dùng UUID ngẫu nhiên: <company_id>/dispatches/<YYYY-MM>/<uuid>.<ext>
 */
export async function uploadPriceNoticeFile({ file, companyId, effectiveDate = null }) {
  if (!file) return { path: null, error: 'Thiếu tệp công văn gốc.' };
  if (!companyId) return { path: null, error: 'Thiếu companyId để upload công văn vào Storage.' };
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { path: null, error: 'Chỉ hỗ trợ upload Storage ở chế độ Supabase.' };
  }

  const ext = resolveSafeFileExt(file);
  const mimeType = resolveSafeMime(file, ext);
  const dateRef = String(effectiveDate || getTodayVN()).trim();
  const yyyyMm = /^\d{4}-\d{2}/.test(dateRef) ? dateRef.slice(0, 7) : getTodayVN().slice(0, 7);
  const fileUuid = generateUuidV4();
  const storagePath = `${companyId}/dispatches/${yyyyMm}/${fileUuid}.${ext}`;

  const { data, error } = await supabase.storage
    .from(PRICE_NOTICES_BUCKET)
    .upload(storagePath, file, {
      contentType: mimeType,
      cacheControl: '3600',
      upsert: false,
    });

  if (error) {
    return { path: null, error: error.message || 'Lỗi tải tệp công văn lên Supabase Storage.' };
  }

  return {
    path: data?.path || storagePath,
    fileName: file.name || `${fileUuid}.${ext}`,
    mimeType,
    size: Number(file.size || 0) || null,
    error: null,
  };
}

/**
 * Upload ảnh cột bơm xác nhận đổi giá tại trạm lên Private Bucket 'price-notices'.
 * Đường dẫn bắt buộc: <company_id>/stations/<station_id>/<adjustment_id>_<timestamp>.<ext>
 */
export async function uploadPumpAckPhoto({ file, companyId, stationId, adjustmentId }) {
  if (!file) return { path: null, error: 'Thiếu ảnh chụp trụ bơm.' };
  if (!companyId || !stationId || !adjustmentId) {
    return { path: null, error: 'Thiếu thông tin companyId / stationId / adjustmentId để upload ảnh trụ bơm.' };
  }
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { path: null, error: 'Chỉ hỗ trợ upload Storage ở chế độ Supabase.' };
  }

  const ext = resolveSafeFileExt(file);
  const mimeType = resolveSafeMime(file, ext);
  const storagePath = `${companyId}/stations/${stationId}/${adjustmentId}_${Date.now()}.${ext}`;

  const { data, error } = await supabase.storage
    .from(PRICE_NOTICES_BUCKET)
    .upload(storagePath, file, {
      contentType: mimeType,
      cacheControl: '3600',
      upsert: false,
    });

  if (error) {
    return { path: null, error: error.message || 'Lỗi tải ảnh trụ bơm lên Supabase Storage.' };
  }

  return { path: data?.path || storagePath, error: null };
}

/**
 * Tạo Signed URL thời hạn ngắn (mặc định 300s) để xem/tải file từ Private Bucket 'price-notices'.
 */
export async function getPriceNoticeSignedUrl(path, expiresSec = 300) {
  const cleanPath = String(path || '').trim().replace(/^\/+/, '');
  if (!cleanPath || cleanPath.toLowerCase().startsWith('data:')) {
    return { signedUrl: null, error: 'Đường dẫn tệp không hợp lệ.' };
  }
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { signedUrl: null, error: 'Chưa kết nối Supabase Storage.' };
  }
  try {
    const { data, error } = await supabase.storage
      .from(PRICE_NOTICES_BUCKET)
      .createSignedUrl(cleanPath, expiresSec);
    if (error) return { signedUrl: null, error: error.message };
    return { signedUrl: data?.signedUrl || null, error: null };
  } catch (err) {
    return { signedUrl: null, error: err?.message || 'Lỗi tạo Signed URL' };
  }
}

/**
 * Xóa tệp trên Private Bucket 'price-notices' (chủ yếu dùng rollback khi RPC thất bại).
 */
export async function deletePriceNoticeFile(path) {
  const cleanPath = String(path || '').trim().replace(/^\/+/, '');
  if (!cleanPath || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: null };
  }
  try {
    const { error } = await supabase.storage.from(PRICE_NOTICES_BUCKET).remove([cleanPath]);
    return { ok: !error, error: error ? error.message : null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi xóa tệp Storage' };
  }
}

/**
 * Ban hành kỳ điều hành giá trên Supabase: Upload file (nếu có) -> RPC publish_price_adjustment_rpc -> Rollback file nếu RPC lỗi.
 */
export async function publishPriceAdjustmentRemote({ adjustmentData, noticeFile = null, companyId }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    throw new Error('Chế độ hiện tại chưa kết nối Supabase.');
  }

  let uploadedMeta = null;
  if (noticeFile) {
    const up = await uploadPriceNoticeFile({
      file: noticeFile,
      companyId,
      effectiveDate: adjustmentData?.effective_date,
    });
    if (up.error || !up.path) {
      throw new Error(up.error || 'Không thể tải tệp công văn gốc lên Storage.');
    }
    uploadedMeta = up;
  }

  const cleanItems = (Array.isArray(adjustmentData?.items) ? adjustmentData.items : []).map((it) => ({
    item_code: it.item_code,
    item_name: it.item_name,
    zone1_old: Number(it.zone1_old || 0),
    zone1_new: Number(it.zone1_new || 0),
    zone1_diff: Number(it.zone1_diff || 0),
    zone2_old: Number(it.zone2_old || 0),
    zone2_new: Number(it.zone2_new || 0),
    zone2_diff: Number(it.zone2_diff || 0),
  }));

  const rpcPayload = {
    decision_no: adjustmentData?.decision_no || null,
    bct_dispatch_no: adjustmentData?.bct_dispatch_no || '',
    bct_dispatch_date: adjustmentData?.bct_dispatch_date || adjustmentData?.effective_date || getTodayVN(),
    effective_date: adjustmentData?.effective_date || getTodayVN(),
    effective_time: String(adjustmentData?.effective_time || '15:00').trim().slice(0, 5),
    recipient_text: adjustmentData?.recipient_text || 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
    source_method: adjustmentData?.source_method || 'MANUAL',
    notice_file_path: uploadedMeta?.path || null,
    notice_file_name: uploadedMeta?.fileName || null,
    notice_file_mime: uploadedMeta?.mimeType || null,
    notice_file_size: uploadedMeta?.size || null,
    idempotency_key: adjustmentData?.idempotency_key || generateUuidV4(),
    items: cleanItems,
  };

  const { data, error } = await supabase.rpc('publish_price_adjustment_rpc', {
    p_payload: rpcPayload,
  });

  if (error || !data?.ok) {
    if (uploadedMeta?.path) {
      await deletePriceNoticeFile(uploadedMeta.path);
    }
    throw new Error(error?.message || data?.error || 'Không thể ban hành kỳ điều hành giá trên Supabase.');
  }

  return {
    ok: true,
    idempotent: Boolean(data.idempotent),
    adjustmentId: data.adjustment_id,
    decisionNo: data.decision_no,
    status: data.status,
    effectiveAt: data.effective_at,
    fuelCategoriesSynced: Boolean(data.fuel_categories_synced),
  };
}

/**
 * Xác nhận đổi giá trụ bơm tại trạm trên Supabase: Upload ảnh (nếu có) -> RPC acknowledge_price_adjustment_rpc -> Rollback ảnh nếu RPC lỗi.
 */
export async function acknowledgePriceAdjustmentRemote({
  adjustmentId,
  stationId,
  pumpPhotoFile = null,
  companyId,
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    throw new Error('Chế độ hiện tại chưa kết nối Supabase.');
  }

  let uploadedPath = null;
  if (pumpPhotoFile) {
    const up = await uploadPumpAckPhoto({
      file: pumpPhotoFile,
      companyId,
      stationId,
      adjustmentId,
    });
    if (up.error || !up.path) {
      throw new Error(up.error || 'Không thể tải ảnh chụp trụ bơm lên Storage.');
    }
    uploadedPath = up.path;
  }

  const { data, error } = await supabase.rpc('acknowledge_price_adjustment_rpc', {
    p_adjustment_id: adjustmentId,
    p_station_id: stationId,
    p_pump_photo_path: uploadedPath,
  });

  if (error || !data?.ok) {
    if (uploadedPath) {
      await deletePriceNoticeFile(uploadedPath);
    }
    throw new Error(error?.message || data?.error || 'Không thể xác nhận đổi giá trụ bơm trên Supabase.');
  }

  return {
    ok: true,
    ackId: data.ack_id,
    decisionNo: data.decision_no,
    stationId: data.station_id,
    stationName: data.station_name,
    acknowledgedAt: data.acknowledged_at,
    pumpPhotoPath: data.pump_photo_path || null,
  };
}

/**
 * Thu hồi (VOIDED) kỳ điều hành giá trên Supabase qua RPC void_price_adjustment_rpc.
 */
export async function voidPriceAdjustmentRemote({ adjustmentId, reason }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    throw new Error('Chế độ hiện tại chưa kết nối Supabase.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new Error('Bắt buộc nhập lý do thu hồi kỳ điều hành giá.');
  }

  const { data, error } = await supabase.rpc('void_price_adjustment_rpc', {
    p_adjustment_id: adjustmentId,
    p_reason: cleanReason,
  });

  if (error || !data?.ok) {
    throw new Error(error?.message || data?.error || 'Không thể thu hồi kỳ điều hành giá.');
  }

  return {
    ok: true,
    adjustmentId: data.adjustment_id,
    decisionNo: data.decision_no,
    status: data.status,
    voidReason: data.void_reason,
  };
}

/**
 * Lắng nghe Realtime trên price_adjustments & price_adjustment_station_acks theo company_id.
 */
export function subscribePriceAdjustmentsRealtime(companyId, onChange) {
  if (!companyId || !isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return () => {};
  }
  try {
    const channel = supabase
      .channel(`price_adjustments_${companyId}_${Date.now()}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'price_adjustments',
          filter: `company_id=eq.${companyId}`,
        },
        (payload) => {
          if (typeof onChange === 'function') onChange(payload);
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'price_adjustment_station_acks',
          filter: `company_id=eq.${companyId}`,
        },
        (payload) => {
          if (typeof onChange === 'function') onChange(payload);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  } catch (err) {
    console.warn('[priceAdjustmentService] Không thể mở kênh Realtime kỳ giá:', err);
    return () => {};
  }
}
