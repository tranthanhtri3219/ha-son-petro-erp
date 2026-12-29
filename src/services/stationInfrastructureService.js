/**
 * stationInfrastructureService.js — Tầng dịch vụ Supabase & Pure Engines cho Hạ tầng Trạm
 * Quản lý đồng bộ 100% lên Supabase (Migration 008):
 *   - Trạm xăng (stations) + create_station_rpc / update_station_rpc
 *   - Hợp đồng BCC bậc lít & tiểu khoản TT99 (bcc_contracts, bcc_volume_tiers)
 *   - Bồn chứa & Bảng Barem (tanks, tank_calibration_charts)
 *   - Trụ bơm / Vòi bơm (pump_nozzles) — kế thừa mặt hàng từ bồn, chống gắn chéo trạm
 *   - 3 danh mục nền (fuel_categories, partners, chart_of_accounts)
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { normalizeFuelKey } from '../utils/cogsEngine.js';
import { createStationRecord, updateStationRecord } from '../utils/stationDomain.js';
import { findPreviousShiftForStation } from '../utils/shiftScheduleHelper.js';

export const INFRASTRUCTURE_REALTIME_TABLES = [
  'stations',
  'bcc_contracts',
  'bcc_volume_tiers',
  'tanks',
  'tank_calibration_charts',
  'pump_nozzles',
];

// =============================================================================
// 1. PURE HELPERS (UUID-SAFE, OWNERSHIP, ZONE, BCC TIERS, NOZZLES, BOOK BALANCE)
// =============================================================================

export function sameStationId(a, b) {
  const sa = String(a ?? '').trim();
  const sb = String(b ?? '').trim();
  return Boolean(sa && sb && sa === sb);
}

export function normalizeOwnershipType(val) {
  const clean = String(val ?? '').trim().toUpperCase();
  if (clean === 'BCC') return 'BCC';
  return 'OWNED';
}

export function normalizeStationRegionZone(st) {
  if (!st || typeof st !== 'object') return 1;
  if (st.region_zone !== undefined && st.region_zone !== null && st.region_zone !== '') {
    return Number(st.region_zone) === 2 ? 2 : 1;
  }
  if (String(st.price_zone || '').trim().toUpperCase() === 'ZONE_2') return 2;
  if (Number(st.zone) === 2) return 2;
  return 1;
}

export function mapCanonicalFuelType(rawCodeOrName) {
  const txt = String(rawCodeOrName || '').toUpperCase();
  if (txt.includes('0001S') || txt.includes('0,001') || txt.includes('0.001')) return 'DO_0001S';
  if (txt.includes('005S') || txt.includes('0,05') || txt.includes('0.05') || txt === 'DO') return 'DO_005S';
  if (txt.includes('RON92') || txt.includes('RON 92') || txt.includes('E5')) return 'E5_RON92';
  if (
    txt.includes('RON95-E10-V') ||
    txt.includes('RON95-M5') ||
    txt === 'RON95_V' ||
    txt === 'RON95-V' ||
    /(?:RON\s*95|E10).*(?:MỨC\s*5|MUC\s*5|-V\b|\bV\b|M5\b)/.test(txt)
  ) {
    return 'RON95_V';
  }
  if (txt.includes('RON95') || txt.includes('RON 95') || txt.includes('E10')) return 'RON95_III';
  return normalizeFuelKey(rawCodeOrName) || 'RON95_III';
}

export function normalizeStationRow(row) {
  if (!row || typeof row !== 'object') return null;
  const ownership = normalizeOwnershipType(row.ownership_type);
  const regionZone = normalizeStationRegionZone(row);
  const code = String(row.station_code || row.code || '').trim();
  const name = String(row.station_name || row.name || code).trim();
  return {
    ...row,
    id: row.id,
    company_id: row.company_id || null,
    station_code: code,
    code,
    station_name: name,
    name,
    ownership_type: ownership,
    region_zone: regionZone,
    price_zone: regionZone === 2 ? 'ZONE_2' : 'ZONE_1',
    safe_cash_limit: Number(row.safe_cash_limit ?? 60000000),
    default_qr_bank_account: row.default_qr_bank_account || '',
    cash_account_code: row.cash_account_code || (code ? `1111-${code.replace(/^HSP-/, '')}` : '1111'),
    address: row.address || '',
    phone: row.phone || '',
    manager_name: row.manager_name || '',
    station_seq: row.station_seq ?? null,
    is_active: row.is_active !== false,
    version: Number(row.version ?? 1),
  };
}

export function normalizeTankRow(row, stationsById = new Map()) {
  if (!row || typeof row !== 'object') return null;
  const st = stationsById.get(String(row.station_id ?? '')) || null;
  const fc = row.fuel_categories && !Array.isArray(row.fuel_categories) ? row.fuel_categories : null;
  const itemCode = String(fc?.item_code || row.item_code || '').trim();
  const fuelType = mapCanonicalFuelType(itemCode || row.fuel_type);
  const dipUnit = String(row.dip_unit || 'MM').toUpperCase() === 'CM' ? 'CM' : 'MM';
  const rawCharts = Array.isArray(row.tank_calibration_charts)
    ? row.tank_calibration_charts
    : Array.isArray(row.points)
    ? row.points
    : [];

  const points = rawCharts
    .filter((pt) => pt && pt.is_active !== false)
    .map((pt) => {
      const dipMm =
        pt.dip_mm !== undefined && pt.dip_mm !== null
          ? Number(pt.dip_mm)
          : dipUnit === 'CM'
          ? Number((Number(pt.dip ?? 0) * 10).toFixed(2))
          : Number(pt.dip ?? 0);
      const displayDip =
        dipUnit === 'CM' ? Number((dipMm / 10).toFixed(2)) : Number(dipMm.toFixed(2));
      return {
        id: pt.id || null,
        dip_mm: dipMm,
        dip: displayDip,
        liters: Number(pt.liters ?? 0),
        effective_from: pt.effective_from || '2026-01-01',
      };
    })
    .sort((a, b) => a.dip_mm - b.dip_mm);

  const capacity = Number(row.capacity_liters ?? row.max_capacity ?? 0);
  return {
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id,
    station_code: st?.station_code || row.station_code || '',
    station_name: st?.station_name || row.station_name || '',
    tank_code: String(row.tank_code || '').trim(),
    tank_name: String(row.tank_name || row.tank_code || '').trim(),
    fuel_category_id: row.fuel_category_id || fc?.id || null,
    item_code: itemCode,
    fuel_type: fuelType,
    fuel_name: fc?.item_name || row.fuel_name || itemCode,
    capacity_liters: capacity,
    max_capacity: capacity,
    dip_unit: dipUnit,
    current_book_liters: Number(row.current_book_liters ?? 0),
    allowed_loss_percent: Number(row.allowed_loss_percent ?? 0.12),
    is_active: row.is_active !== false,
    version: Number(row.version ?? 1),
    points,
  };
}

export function normalizePumpNozzleRow(row, tanksById = new Map(), stationsById = new Map()) {
  if (!row || typeof row !== 'object') return null;
  const tankFromMap = tanksById.get(String(row.tank_id ?? '')) || null;
  const joinedTank = row.tanks && !Array.isArray(row.tanks) ? row.tanks : null;
  const tank = tankFromMap || joinedTank;
  const st = stationsById.get(String(row.station_id ?? '')) || null;
  const itemCode = String(tank?.item_code || row.item_code || '').trim();
  const fuelType = mapCanonicalFuelType(itemCode || tank?.fuel_type || row.fuel_type);
  const pumpCode = String(row.pump_code || row.pump_id || '').trim();
  const nozzleCode = String(row.nozzle_code || row.nozzle_id || '').trim();
  const nozzleName = String(row.nozzle_name || row.name || `${pumpCode} - ${nozzleCode}`).trim();

  return {
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id,
    station_code: st?.station_code || row.station_code || '',
    station_name: st?.station_name || row.station_name || '',
    tank_id: row.tank_id,
    tank_code: tank?.tank_code || '',
    tank_name: tank?.tank_name || '',
    fuel_category_id: tank?.fuel_category_id || row.fuel_category_id || null,
    item_code: itemCode,
    fuel_type: fuelType,
    pump_code: pumpCode,
    pump_id: pumpCode,
    nozzle_code: nozzleCode,
    nozzle_id: nozzleCode,
    nozzle_name: nozzleName,
    name: nozzleName,
    is_internal: Boolean(row.is_internal),
    initial_elec_meter: Number(row.initial_elec_meter ?? 0),
    initial_mech_meter: Number(row.initial_mech_meter ?? 0),
    meter_max_value: Number(row.meter_max_value ?? 999999.999),
    sort_order: Number(row.sort_order ?? 0),
    is_active: row.is_active !== false,
    version: Number(row.version ?? 1),
  };
}

export function normalizeBccContractRow(row, stationsById = new Map(), partnersById = new Map()) {
  if (!row || typeof row !== 'object') return null;
  const st = stationsById.get(String(row.station_id ?? '')) || null;
  const partner = partnersById.get(String(row.partner_id ?? '')) || null;
  const rawTiers = Array.isArray(row.bcc_volume_tiers)
    ? row.bcc_volume_tiers
    : Array.isArray(row.tiers)
    ? row.tiers
    : [];

  const tiers = rawTiers
    .map((t, idx) => ({
      id: t.id || null,
      company_id: t.company_id || row.company_id || null,
      contract_id: t.contract_id || row.id || null,
      purpose_type: String(t.purpose_type || 'ALL').toUpperCase(),
      purpose_label: t.purpose_label || '',
      fuel_category_id: t.fuel_category_id || null,
      tier_order: Number(t.tier_order ?? idx + 1),
      min_liters: Number(t.min_liters ?? 0),
      max_liters:
        t.max_liters === null || t.max_liters === undefined || t.max_liters === ''
          ? null
          : Number(t.max_liters),
      rate_vnd_per_liter: Number(t.rate_vnd_per_liter ?? 0),
      note: t.note || '',
      is_active: t.is_active !== false,
    }))
    .sort((a, b) => a.tier_order - b.tier_order || a.min_liters - b.min_liters);

  return {
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id,
    station_code: st?.station_code || '',
    station_name: st?.station_name || '',
    partner_id: row.partner_id,
    partner_code: partner?.partner_code || '',
    partner_name: partner?.partner_name || '',
    partner_tax_code: partner?.tax_code || '',
    contract_no: row.contract_no || '',
    contract_name: row.contract_name || '',
    effective_from: row.effective_from || '',
    effective_to: row.effective_to || null,
    tier_calc_mode: row.tier_calc_mode === 'FLAT_SLAB' ? 'FLAT_SLAB' : 'PROGRESSIVE',
    settlement_cycle: row.settlement_cycle || 'MONTHLY',
    expense_allocation_mode: row.expense_allocation_mode || 'ACTUAL_REIMBURSEMENT',
    expense_policy_note: row.expense_policy_note || '',
    revenue_account_code: row.revenue_account_code || '5113-BCC',
    received_expense_account_code: row.received_expense_account_code || '632-BCC',
    partner_clearing_account_code: row.partner_clearing_account_code || '1388-BCC',
    tax_account_code: row.tax_account_code || '33311-BCC',
    is_active: row.is_active !== false,
    version: Number(row.version ?? 1),
    tiers,
  };
}

/**
 * Kiểm tra chồng lấn khoảng nửa mở [min_liters, max_liters) theo cùng (purpose_type, fuel_category_id).
 * Khớp 100% logic trigger trg_bcc_volume_tiers_no_overlap trong Migration 008.
 */
export function validateBccVolumeTiersNoOverlap(tiers = []) {
  const activeTiers = (Array.isArray(tiers) ? tiers : []).filter((t) => t && t.is_active !== false);
  const groups = new Map();

  for (let i = 0; i < activeTiers.length; i += 1) {
    const t = activeTiers[i];
    const min = Number(t.min_liters ?? 0);
    const max =
      t.max_liters === null || t.max_liters === undefined || t.max_liters === ''
        ? null
        : Number(t.max_liters);
    const rate = Number(t.rate_vnd_per_liter ?? -1);

    if (!Number.isFinite(min) || min < 0) {
      return { valid: false, message: `Bậc #${i + 1}: Mốc tối thiểu (min_liters) phải >= 0.` };
    }
    if (max !== null && (!Number.isFinite(max) || max <= min)) {
      return { valid: false, message: `Bậc #${i + 1}: Mốc tối đa (${max}) phải lớn hơn mốc tối thiểu (${min}).` };
    }
    if (!Number.isFinite(rate) || rate < 0) {
      return { valid: false, message: `Bậc #${i + 1}: Đơn giá (đồng/lít) phải >= 0.` };
    }

    const groupKey = `${String(t.purpose_type || 'ALL').toUpperCase()}::${String(t.fuel_category_id || 'ALL')}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push({ ...t, min, max });
  }

  for (const [, list] of groups.entries()) {
    const sorted = [...list].sort((a, b) => a.min - b.min);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const a = sorted[i];
      const b = sorted[i + 1];
      // Nửa mở [a.min, a.max) và [b.min, b.max) chồng lấn iff a.max === null || b.min < a.max
      if (a.max === null || b.min < a.max) {
        return {
          valid: false,
          message: `Khoảng sản lượng [${a.min.toLocaleString('vi-VN')}, ${
            a.max === null ? '∞' : a.max.toLocaleString('vi-VN')
          }) chồng lấn với [${b.min.toLocaleString('vi-VN')}, ${
            b.max === null ? '∞' : b.max.toLocaleString('vi-VN')
          }).`,
        };
      }
    }
  }

  return { valid: true, message: '' };
}

/**
 * Tính doanh thu chia theo sản lượng lít bậc thang [min_liters, max_liters) cho cả PROGRESSIVE và FLAT_SLAB.
 * litersByGroup: Array<{ purpose_type?: string, fuel_category_id?: string|null, liters: number }>
 */
export function evaluateBccVolumeTierRevenue({
  litersByGroup = [],
  contract = {},
  tiers = [],
} = {}) {
  const mode = contract?.tier_calc_mode === 'FLAT_SLAB' ? 'FLAT_SLAB' : 'PROGRESSIVE';
  const activeTiers = (Array.isArray(tiers) && tiers.length > 0 ? tiers : contract?.tiers || [])
    .filter((t) => t && t.is_active !== false);

  const breakdown = [];
  let totalLiters = 0;
  let totalRevenue = 0;

  for (const grp of Array.isArray(litersByGroup) ? litersByGroup : []) {
    const liters = Math.max(0, Number(grp?.liters ?? 0));
    if (liters <= 0) continue;
    totalLiters += liters;

    const purpose = String(grp?.purpose_type || 'ALL').toUpperCase();
    const fuelId = grp?.fuel_category_id ? String(grp.fuel_category_id) : null;

    // Ưu tiên khớp chính xác (purpose + fuel), sau đó (purpose + ALL fuel), (ALL purpose + fuel), cuối cùng (ALL + ALL)
    const selectTiers = () => {
      const candidates = [
        activeTiers.filter((t) => t.purpose_type === purpose && String(t.fuel_category_id || '') === String(fuelId || '')),
        activeTiers.filter((t) => t.purpose_type === purpose && !t.fuel_category_id),
        activeTiers.filter((t) => t.purpose_type === 'ALL' && fuelId && String(t.fuel_category_id || '') === fuelId),
        activeTiers.filter((t) => t.purpose_type === 'ALL' && !t.fuel_category_id),
      ];
      return (candidates.find((c) => c.length > 0) || []).sort(
        (a, b) => Number(a.min_liters ?? 0) - Number(b.min_liters ?? 0)
      );
    };

    const matchedTiers = selectTiers();
    if (matchedTiers.length === 0) {
      breakdown.push({
        purpose_type: purpose,
        fuel_category_id: fuelId,
        liters,
        amount: 0,
        steps: [],
      });
      continue;
    }

    if (mode === 'FLAT_SLAB') {
      const slab =
        matchedTiers.find((t) => {
          const min = Number(t.min_liters ?? 0);
          const max = t.max_liters === null || t.max_liters === undefined ? Infinity : Number(t.max_liters);
          return liters >= min && liters < max;
        }) || matchedTiers[matchedTiers.length - 1];
      const rate = Number(slab?.rate_vnd_per_liter ?? 0);
      const amount = Math.round(liters * rate);
      totalRevenue += amount;
      breakdown.push({
        purpose_type: purpose,
        fuel_category_id: fuelId,
        liters,
        amount,
        steps: [
          {
            tier_order: slab.tier_order,
            min_liters: Number(slab.min_liters ?? 0),
            max_liters: slab.max_liters ?? null,
            applied_liters: liters,
            rate_vnd_per_liter: rate,
            amount,
          },
        ],
      });
    } else {
      // PROGRESSIVE: lũy tiến từng phần theo khoảng nửa mở [min_liters, max_liters)
      const steps = [];
      let groupAmt = 0;
      for (const t of matchedTiers) {
        const min = Number(t.min_liters ?? 0);
        const max = t.max_liters === null || t.max_liters === undefined ? Infinity : Number(t.max_liters);
        if (liters <= min) continue;
        const sliceLiters = Number((Math.min(liters, max) - min).toFixed(3));
        if (sliceLiters <= 0) continue;
        const rate = Number(t.rate_vnd_per_liter ?? 0);
        const stepAmt = Math.round(sliceLiters * rate);
        groupAmt += stepAmt;
        steps.push({
          tier_order: t.tier_order,
          min_liters: min,
          max_liters: t.max_liters ?? null,
          applied_liters: sliceLiters,
          rate_vnd_per_liter: rate,
          amount: stepAmt,
        });
      }
      totalRevenue += groupAmt;
      breakdown.push({
        purpose_type: purpose,
        fuel_category_id: fuelId,
        liters,
        amount: groupAmt,
        steps,
      });
    }
  }

  return {
    mode,
    totalLiters: Number(totalLiters.toFixed(3)),
    totalRevenue,
    breakdown,
  };
}

/**
 * Dựng danh sách vòi bơm thực tế cho màn hình Chốt ca M16 (Desktop & Mobile) từ bảng pump_nozzles.
 * Ở chế độ Supabase: tuyệt đối KHÔNG fallback sang DEFAULT_NOZZLE_TEMPLATE.
 */
export function buildShiftNozzlesForStation({
  stationId,
  pumpNozzles = [],
  tanks = [],
  shiftLogs = [],
  shiftDate = null,
  shiftType = 'CA_NGAY',
  shiftTimestamp = Date.now(),
  getRetailPriceAt = null,
  currentRetailPrices = {},
  isSupabase = isSupabaseMode(),
  localFallbackTemplate = null,
} = {}) {
  const tanksById = new Map((Array.isArray(tanks) ? tanks : []).map((t) => [String(t.id), t]));
  const stationNozzles = (Array.isArray(pumpNozzles) ? pumpNozzles : [])
    .filter((n) => n && n.is_active !== false && sameStationId(n.station_id, stationId))
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));

  if (stationNozzles.length === 0) {
    if (isSupabase) {
      return [];
    }
    if (typeof localFallbackTemplate === 'function') {
      return localFallbackTemplate(currentRetailPrices);
    }
    return [];
  }

  const lastShift =
    findPreviousShiftForStation(shiftLogs, stationId, shiftDate, shiftType) ||
    (Array.isArray(shiftLogs) ? shiftLogs : []).find((s) => sameStationId(s.station_id, stationId));
  const lastReadings = Array.isArray(lastShift?.nozzle_readings) ? lastShift.nozzle_readings : [];

  return stationNozzles.map((nz, idx) => {
    const tank = tanksById.get(String(nz.tank_id ?? '')) || null;
    const itemCode = tank?.item_code || nz.item_code || '';
    const fuelType = mapCanonicalFuelType(itemCode || nz.fuel_type);
    const prevReading = lastReadings.find(
      (r) =>
        (r.nozzle_id && String(r.nozzle_id) === String(nz.id)) ||
        (r.nozzle_code && String(r.nozzle_code) === String(nz.nozzle_code)) ||
        (nz.nozzle_code && String(r.nozzle_no ?? '') === String(nz.nozzle_code).replace(/^V/i, ''))
    );

    const elecOpen = Number(prevReading?.elec_close ?? nz.initial_elec_meter ?? 0);
    const mechOpen = Number(prevReading?.mech_close ?? nz.initial_mech_meter ?? 0);
    const resolvedPrice = nz.is_internal
      ? 0
      : Number(
          typeof getRetailPriceAt === 'function'
            ? getRetailPriceAt(fuelType, stationId, shiftTimestamp)
            : currentRetailPrices?.[fuelType] || 0
        );

    const numericPump = Number(String(nz.pump_code || '').replace(/\D+/g, '')) || idx + 1;
    const numericNozzle = Number(String(nz.nozzle_code || '').replace(/\D+/g, '')) || idx + 1;

    return {
      nozzle_id: nz.id,
      tank_id: nz.tank_id,
      fuel_category_id: tank?.fuel_category_id || nz.fuel_category_id || null,
      pump_code: nz.pump_code,
      nozzle_code: nz.nozzle_code,
      pump_no: numericPump,
      nozzle_no: numericNozzle,
      fuel_type: fuelType,
      item_code: itemCode,
      fuel_label: nz.nozzle_name || `${nz.pump_code} - ${nz.nozzle_code}`,
      is_internal: Boolean(nz.is_internal),
      meter_max_value: Number(nz.meter_max_value ?? 999999.999),
      mech_open: mechOpen,
      mech_close: mechOpen,
      elec_open: elecOpen,
      elec_close: elecOpen,
      venting_liters: 0,
      calibration_return_liters: 0,
      calibration_note: '',
      unit_price: resolvedPrice,
      locked_unit_price: resolvedPrice,
    };
  });
}

/**
 * Tính tồn sổ sách chính xác theo từng tank_id:
 * - Khớp tuyệt đối theo tank_id (hỗ trợ trạm có >= 2 bồn cùng mặt hàng).
 * - Bắt buộc trừ cả lượng xuất vòi CPNB (is_internal = true) khỏi tồn vật lý bồn.
 * - Bỏ Math.max(0, bookBalance) để hiển thị rõ tồn sổ sách âm nếu có.
 */
export function computeTankBookBalanceFromData({
  tankId,
  asOfDate = null,
  tanks = [],
  tankDeliveries = [],
  shiftLogs = [],
  openingBalances = null,
  tankLogs = [],
} = {}) {
  if (!tankId) {
    return {
      tankId: '',
      tankName: '',
      fuelType: '',
      opening: 0,
      imported: 0,
      sold: 0,
      commercialSoldLiters: 0,
      internalConsumedLiters: 0,
      calibrationLiters: 0,
      bookBalance: 0,
      isNegativeBook: false,
      openingLiters: 0,
      importedLiters: 0,
      soldLiters: 0,
    };
  }

  const tankList = Array.isArray(tanks) ? tanks : [];
  const tankKeyStr = String(tankId).trim();
  const tank = tankList.find(
    (b) =>
      b &&
      (String(b.id) === tankKeyStr ||
        (b.tank_code && String(b.tank_code) === tankKeyStr))
  );

  const actualTankId = tank?.id || tankId;
  const actualTankIdStr = String(actualTankId);
  const targetFuel = tank ? mapCanonicalFuelType(tank.item_code || tank.fuel_type) : mapCanonicalFuelType(tankId);
  const targetStationId = tank?.station_id ?? null;
  const targetStationCode = tank?.station_code || '';

  // Đếm xem trạm này có bao nhiêu bồn cùng mặt hàng (nếu >= 2 bồn cùng mặt hàng -> CHỈ khớp theo tank_id)
  const sameFuelTanksInStation = tankList.filter(
    (tb) =>
      tb &&
      tb.is_active !== false &&
      (sameStationId(tb.station_id, targetStationId) || (targetStationCode && tb.station_code === targetStationCode)) &&
      mapCanonicalFuelType(tb.item_code || tb.fuel_type) === targetFuel
  );
  const isUniqueFuelTankInStation = sameFuelTanksInStation.length <= 1;

  // 1. Tồn đầu kỳ
  const invArr = Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
  const invByTank = invArr.find((inv) => inv.tank_id && String(inv.tank_id) === actualTankIdStr);
  const invByFuel =
    !invByTank && isUniqueFuelTankInStation
      ? invArr.find(
          (inv) =>
            (sameStationId(inv.station_id, targetStationId) ||
              (targetStationCode && (inv.station_id === targetStationCode || inv.station_code === targetStationCode))) &&
            mapCanonicalFuelType(inv.fuel_code || inv.item_code) === targetFuel
        )
      : null;

  const baseLog = (Array.isArray(tankLogs) ? tankLogs : []).find(
    (tl) =>
      (tl.tank_id && String(tl.tank_id) === actualTankIdStr) ||
      (tank?.tank_code && tl.tank_code === tank.tank_code) ||
      (isUniqueFuelTankInStation &&
        (sameStationId(tl.station_id, targetStationId) || (targetStationCode && tl.station_code === targetStationCode)) &&
        mapCanonicalFuelType(tl.fuel_type || tl.item_code) === targetFuel)
  );

  const openingLiters =
    invByTank !== undefined
      ? Number(invByTank.opening_qty ?? 0)
      : invByFuel !== undefined && invByFuel !== null
      ? Number(invByFuel.opening_qty ?? 0)
      : baseLog !== undefined
      ? Number(baseLog.opening_liters ?? 0)
      : Number(tank?.current_book_liters ?? 0);

  // 2. Tổng lít nhập từ tankDeliveries (ưu tiên tuyệt đối tank_id)
  const importedLiters = (Array.isArray(tankDeliveries) ? tankDeliveries : [])
    .filter((td) => {
      if (!td) return false;
      const matchDate = !asOfDate || !td.invoice_date || td.invoice_date <= asOfDate;
      if (!matchDate) return false;
      if (td.tank_id !== undefined && td.tank_id !== null && String(td.tank_id).trim() !== '') {
        return String(td.tank_id) === actualTankIdStr;
      }
      if (!isUniqueFuelTankInStation) return false;
      const matchSt =
        sameStationId(td.station_id, targetStationId) ||
        (targetStationCode && td.station_code === targetStationCode);
      return matchSt && mapCanonicalFuelType(td.item_code || td.fuel_type) === targetFuel;
    })
    .reduce((sum, td) => sum + Number(td.liters ?? 0), 0);

  // 3. Tổng lít xuất từ shiftLogs: trừ CẢ thương mại LẪN vòi CPNB (is_internal = true), loại trừ xả e & kiểm định hoàn bồn
  let commercialSoldLiters = 0;
  let internalConsumedLiters = 0;
  let totalCalibrationLiters = 0;

  (Array.isArray(shiftLogs) ? shiftLogs : [])
    .filter((sh) => {
      if (!sh) return false;
      const matchStation =
        sameStationId(sh.station_id, targetStationId) ||
        (targetStationCode && sh.station_code === targetStationCode);
      const matchDate = !asOfDate || !sh.shift_date || sh.shift_date <= asOfDate;
      return matchStation && matchDate;
    })
    .forEach((sh) => {
      (Array.isArray(sh.nozzle_readings) ? sh.nozzle_readings : []).forEach((n) => {
        if (!n) return;
        let matchesTank = false;
        if (n.tank_id !== undefined && n.tank_id !== null && String(n.tank_id).trim() !== '') {
          matchesTank = String(n.tank_id) === actualTankIdStr;
        } else if (isUniqueFuelTankInStation) {
          matchesTank = mapCanonicalFuelType(n.fuel_type || n.item_code || n.fuel_label) === targetFuel;
        }
        if (!matchesTank) return;

        const calReturn = Number(n.calibration_return_liters ?? 0);
        const venting = Number(n.venting_liters ?? 0);
        totalCalibrationLiters += calReturn;

        const rawOut =
          n.sold_liters !== undefined && n.sold_liters !== null && !n.is_internal
            ? Number(n.sold_liters)
            : Math.max(0, Number(n.elec_close ?? 0) - Number(n.elec_open ?? 0) - venting - calReturn);

        if (n.is_internal) {
          internalConsumedLiters += rawOut;
        } else {
          commercialSoldLiters += rawOut;
        }
      });
    });

  commercialSoldLiters = Number(commercialSoldLiters.toFixed(3));
  internalConsumedLiters = Number(internalConsumedLiters.toFixed(3));
  const soldLiters = Number((commercialSoldLiters + internalConsumedLiters).toFixed(3));
  const bookBalance = Math.round((openingLiters + importedLiters - soldLiters) * 1000) / 1000;

  return {
    tankId: actualTankId,
    tankName: tank?.tank_name || baseLog?.tank_name || '',
    fuelType: targetFuel,
    opening: openingLiters,
    imported: importedLiters,
    sold: soldLiters,
    commercialSoldLiters,
    internalConsumedLiters,
    calibrationLiters: Number(totalCalibrationLiters.toFixed(3)),
    bookBalance, // Giữ nguyên dấu âm nếu tồn sổ sách < 0 (KHÔNG bọc Math.max(0, ...))
    isNegativeBook: bookBalance < 0,
    openingLiters,
    importedLiters,
    soldLiters,
  };
}

// =============================================================================
// 2. SUPABASE FETCH, RPC, CRUD & REALTIME API
// =============================================================================

/**
 * Tải song song toàn bộ hạ tầng trạm + 3 danh mục nền (fuel_categories, partners, chart_of_accounts).
 */
export async function fetchStationInfrastructure(companyId) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return {
      stations: [],
      bccContracts: [],
      tanks: [],
      pumpNozzles: [],
      fuelCategories: [],
      partners: [],
      chartOfAccounts: [],
      error: null,
      mode: 'local',
    };
  }
  if (!companyId) {
    return {
      stations: [],
      bccContracts: [],
      tanks: [],
      pumpNozzles: [],
      fuelCategories: [],
      partners: [],
      chartOfAccounts: [],
      error: 'MISSING_COMPANY_ID',
      mode: 'supabase',
    };
  }

  try {
    const [
      stationsRes,
      bccRes,
      tanksRes,
      nozzlesRes,
      fuelsRes,
      partnersRes,
      coaRes,
    ] = await Promise.all([
      supabase
        .from('stations')
        .select('*')
        .eq('company_id', companyId)
        .order('station_seq', { ascending: true, nullsFirst: false })
        .order('station_code', { ascending: true }),
      supabase
        .from('bcc_contracts')
        .select('*, bcc_volume_tiers(*)')
        .eq('company_id', companyId)
        .order('effective_from', { ascending: false }),
      supabase
        .from('tanks')
        .select(
          '*, fuel_categories(id, item_code, item_name, retail_price_zone1, retail_price_zone2), tank_calibration_charts(id, company_id, station_id, tank_id, dip_mm, liters, effective_from, is_active)'
        )
        .eq('company_id', companyId)
        .order('tank_code', { ascending: true }),
      supabase
        .from('pump_nozzles')
        .select('*, tanks(id, station_id, tank_code, tank_name, fuel_category_id, item_code)')
        .eq('company_id', companyId)
        .order('sort_order', { ascending: true })
        .order('nozzle_code', { ascending: true }),
      supabase
        .from('fuel_categories')
        .select('*')
        .eq('company_id', companyId)
        .order('item_code', { ascending: true }),
      supabase
        .from('partners')
        .select('*')
        .eq('company_id', companyId)
        .order('partner_code', { ascending: true }),
      supabase
        .from('chart_of_accounts')
        .select('*')
        .eq('company_id', companyId)
        .order('account_code', { ascending: true }),
    ]);

    const firstErr =
      stationsRes.error ||
      bccRes.error ||
      tanksRes.error ||
      nozzlesRes.error ||
      fuelsRes.error ||
      partnersRes.error ||
      coaRes.error;

    const stations = (stationsRes.data || []).map(normalizeStationRow).filter(Boolean);
    const stationsById = new Map(stations.map((s) => [String(s.id), s]));
    const partners = (Array.isArray(partnersRes.data) ? partnersRes.data : []).map((p) => ({
      ...p,
      full_name: p.partner_name || p.full_name || p.company_name || '',
      company_name: p.partner_name || p.company_name || p.full_name || '',
      phone_number: p.phone || p.phone_number || '',
    }));
    const partnersById = new Map(partners.map((p) => [String(p.id), p]));

    const tanks = (tanksRes.data || []).map((t) => normalizeTankRow(t, stationsById)).filter(Boolean);
    const tanksById = new Map(tanks.map((t) => [String(t.id), t]));

    const pumpNozzles = (nozzlesRes.data || [])
      .map((n) => normalizePumpNozzleRow(n, tanksById, stationsById))
      .filter(Boolean);

    const bccContracts = (bccRes.data || [])
      .map((c) => normalizeBccContractRow(c, stationsById, partnersById))
      .filter(Boolean);

    return {
      stations,
      bccContracts,
      tanks,
      pumpNozzles,
      fuelCategories: Array.isArray(fuelsRes.data) ? fuelsRes.data : [],
      partners,
      chartOfAccounts: Array.isArray(coaRes.data) ? coaRes.data : [],
      error: firstErr ? firstErr.message : null,
      mode: 'supabase',
    };
  } catch (err) {
    console.warn('[stationInfrastructureService] Lỗi tải hạ tầng trạm:', err?.message);
    return {
      stations: [],
      bccContracts: [],
      tanks: [],
      pumpNozzles: [],
      fuelCategories: [],
      partners: [],
      chartOfAccounts: [],
      error: err?.message || 'Lỗi tải hạ tầng trạm từ Supabase',
      mode: 'supabase',
    };
  }
}

export async function createStationRemote(payload) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const rpcPayload = {
    station_code: String(payload?.station_code || payload?.code || '').trim().toUpperCase(),
    station_name: String(payload?.station_name || payload?.name || '').trim(),
    ownership_type: normalizeOwnershipType(payload?.ownership_type),
    region_zone: normalizeStationRegionZone(payload),
    address: payload?.address || '',
    phone: payload?.phone || '',
    manager_name: payload?.manager_name || '',
    safe_cash_limit: Number(payload?.safe_cash_limit ?? 60000000),
    default_qr_bank_account: payload?.default_qr_bank_account || '',
    cash_account_code: payload?.cash_account_code || '',
  };
  const { data, error } = await supabase.rpc('create_station_rpc', { p_payload: rpcPayload });
  if (error || !data?.success) {
    return { ok: false, error: error?.message || data?.error || 'Không thể tạo trạm mới trên Supabase.' };
  }
  return { ok: true, data };
}

export async function updateStationRemote(stationId, payload) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const rpcPayload = { ...payload };
  if ('ownership_type' in rpcPayload) {
    rpcPayload.ownership_type = normalizeOwnershipType(rpcPayload.ownership_type);
  }
  if ('region_zone' in rpcPayload || 'price_zone' in rpcPayload) {
    rpcPayload.region_zone = normalizeStationRegionZone(rpcPayload);
  }
  const { data, error } = await supabase.rpc('update_station_rpc', {
    p_station_id: stationId,
    p_payload: rpcPayload,
  });
  if (error || !data?.success) {
    return { ok: false, error: error?.message || data?.error || 'Không thể cập nhật trạm trên Supabase.' };
  }
  return { ok: true, data };
}

export async function toggleStationActiveRemote(stationId, isActive, version = null) {
  return updateStationRemote(stationId, {
    is_active: Boolean(isActive),
    ...(version !== null && version !== undefined ? { version } : {}),
  });
}

export async function quickCreatePartnerRemote(payload = {}) {
  const {
    companyId,
    partnerCode,
    partner_code,
    partnerName,
    partner_name,
    taxCode = '',
    tax_code = '',
    phone = '',
    address = '',
    partnerType,
    partner_type,
    is_customer,
    is_supplier,
  } = payload || {};

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const cleanName = String(partnerName || partner_name || '').trim();
  const cleanTax = String(taxCode || tax_code || '').trim();
  const cleanCode =
    String(partnerCode || partner_code || '').trim().toUpperCase() ||
    (cleanTax ? cleanTax.toUpperCase() : `DT-${Date.now().toString().slice(-6)}`);
  const resolvedType = String(partnerType || partner_type || 'BOTH').trim().toUpperCase();
  const validType = ['CUSTOMER', 'SUPPLIER', 'BOTH'].includes(resolvedType) ? resolvedType : 'BOTH';

  if (!companyId || !cleanName) {
    return { ok: false, error: 'Thiếu company_id hoặc tên đối tác.' };
  }

  // Tìm trước đối tác trùng partner_code hoặc tax_code để tránh lỗi trùng khóa khi tạo nhanh hàng loạt
  if (cleanCode) {
    const { data: byCode } = await supabase
      .from('partners')
      .select('*')
      .eq('company_id', companyId)
      .eq('partner_code', cleanCode)
      .maybeSingle();
    if (byCode?.id) {
      return { ok: true, data: byCode, partner: byCode, id: byCode.id };
    }
  }
  if (cleanTax) {
    const { data: byTax } = await supabase
      .from('partners')
      .select('*')
      .eq('company_id', companyId)
      .eq('tax_code', cleanTax)
      .limit(1)
      .maybeSingle();
    if (byTax?.id) {
      return { ok: true, data: byTax, partner: byTax, id: byTax.id };
    }
  }

  const { data, error } = await supabase
    .from('partners')
    .insert({
      company_id: companyId,
      partner_code: cleanCode,
      partner_name: cleanName,
      tax_code: cleanTax || null,
      phone: String(phone || '').trim() || null,
      address: String(address || '').trim() || null,
      partner_type: validType,
      is_customer: typeof is_customer === 'boolean' ? is_customer : validType !== 'SUPPLIER',
      is_supplier: typeof is_supplier === 'boolean' ? is_supplier : validType !== 'CUSTOMER',
      is_active: true,
    })
    .select('*')
    .single();

  if (error) return { ok: false, error: error.message };
  return { ok: true, data, partner: data, id: data?.id };
}

export function normalizeFuelCategoryToCatalogItem(row) {
  if (!row) return null;
  const code = String(row.item_code || row.code || '').trim().toUpperCase();
  const itemType = String(row.item_type || 'HANG_HOA').trim().toUpperCase();
  const isFuel =
    /^(RON|E5|E10|DO[_-]|DIEZEL|DIESEL|XANG|DAU)/i.test(code) ||
    Number(row.env_tax_per_unit || 0) > 0;
  const rawWarehouseAcc =
    row.warehouse_account !== undefined && row.warehouse_account !== null
      ? String(row.warehouse_account).trim()
      : itemType === 'DICH_VU'
        ? ''
        : itemType === 'CCDC'
          ? '153'
          : itemType === 'VAT_TU'
            ? '152'
            : '1561';
  return {
    ...row,
    id: row.id,
    item_code: code,
    item_name: String(row.item_name || row.name || code).trim(),
    item_type: itemType,
    item_group: row.item_group || (isFuel ? 'Xăng dầu thương mại' : itemType === 'DICH_VU' ? 'Dịch vụ' : 'Hàng hóa / Vật tư'),
    unit: row.unit || 'Lít',
    conversion_unit: row.conversion_unit || '',
    conversion_rate: Number(row.conversion_rate || 1),
    vat_rate: String(row.vat_rate ?? '10'),
    env_tax_per_unit: Number(row.env_tax_per_unit || 0),
    warehouse_account: rawWarehouseAcc,
    revenue_account: row.revenue_account || (itemType === 'DICH_VU' ? '5113' : '5111'),
    expense_cogs_account: row.expense_cogs_account || (itemType === 'DICH_VU' ? '641' : '632'),
    costing_method: row.costing_method || 'BQGQ',
    min_stock: Number(row.min_stock || 0),
    is_active: row.is_active !== false,
  };
}

const FUEL_CAT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function upsertFuelCategoryRemote({ companyId, item = {} }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const cleanCode = String(item.item_code || '').trim().toUpperCase();
  const cleanName = String(item.item_name || '').trim();
  if (!companyId || !cleanCode || !cleanName) {
    return { ok: false, error: 'Thiếu company_id, mã hàng hoặc tên mặt hàng.' };
  }
  const itemType = String(item.item_type || 'HANG_HOA').trim().toUpperCase();
  const warehouseAcc =
    item.warehouse_account !== undefined && item.warehouse_account !== null
      ? String(item.warehouse_account).trim()
      : itemType === 'DICH_VU'
        ? ''
        : itemType === 'CCDC'
          ? '153'
          : itemType === 'VAT_TU'
            ? '152'
            : '1561';
  const dbRow = {
    company_id: companyId,
    station_id: item.station_id && FUEL_CAT_UUID_RE.test(String(item.station_id)) ? item.station_id : null,
    item_code: cleanCode,
    item_name: cleanName,
    item_type: itemType,
    unit: String(item.unit || 'Lít').trim(),
    vat_rate: String(item.vat_rate ?? '10').trim().toUpperCase(),
    env_tax_per_unit: Number(item.env_tax_per_unit || 0),
    warehouse_account: warehouseAcc,
    retail_price_zone1: Number(item.retail_price_zone1 || 0),
    retail_price_zone2: Number(item.retail_price_zone2 || 0),
    is_active: item.is_active !== false,
  };

  const hasUuid = item.id && FUEL_CAT_UUID_RE.test(String(item.id));
  const query = hasUuid
    ? supabase
        .from('fuel_categories')
        .update(dbRow)
        .eq('id', item.id)
        .eq('company_id', companyId)
        .select('*')
        .single()
    : supabase
        .from('fuel_categories')
        .upsert([dbRow], { onConflict: 'company_id,item_code' })
        .select('*')
        .single();

  const { data, error } = await query;
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: normalizeFuelCategoryToCatalogItem({ ...item, ...data }) };
}

export async function toggleFuelCategoryStatusRemote({ companyId, id, isActive }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  if (!companyId || !id || !FUEL_CAT_UUID_RE.test(String(id))) {
    return { ok: false, error: 'ID mặt hàng không hợp lệ.' };
  }
  const { data, error } = await supabase
    .from('fuel_categories')
    .update({ is_active: Boolean(isActive) })
    .eq('id', id)
    .eq('company_id', companyId)
    .select('*')
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: normalizeFuelCategoryToCatalogItem(data) };
}

export async function upsertBccContractWithTiersRemote({ contract, tiers = [], companyId }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const tierCheck = validateBccVolumeTiersNoOverlap(tiers);
  if (!tierCheck.valid) {
    return { ok: false, error: tierCheck.message };
  }

  const row = {
    ...(contract?.id ? { id: contract.id } : {}),
    company_id: companyId,
    station_id: contract.station_id,
    partner_id: contract.partner_id,
    contract_no: String(contract.contract_no || '').trim(),
    contract_name: String(contract.contract_name || '').trim() || null,
    effective_from: contract.effective_from,
    effective_to: contract.effective_to || null,
    tier_calc_mode: contract.tier_calc_mode === 'FLAT_SLAB' ? 'FLAT_SLAB' : 'PROGRESSIVE',
    settlement_cycle: contract.settlement_cycle || 'MONTHLY',
    expense_allocation_mode: contract.expense_allocation_mode || 'ACTUAL_REIMBURSEMENT',
    expense_policy_note: contract.expense_policy_note || null,
    revenue_account_code: contract.revenue_account_code || '5113-BCC',
    received_expense_account_code: contract.received_expense_account_code || '632-BCC',
    partner_clearing_account_code: contract.partner_clearing_account_code || '1388-BCC',
    tax_account_code: contract.tax_account_code || '33311-BCC',
    is_active: contract.is_active !== false,
  };

  const contractQuery = contract?.id
    ? supabase.from('bcc_contracts').update(row).eq('id', contract.id).eq('company_id', companyId).select('*').single()
    : supabase.from('bcc_contracts').insert(row).select('*').single();

  const { data: savedContract, error: cErr } = await contractQuery;
  if (cErr || !savedContract) {
    return { ok: false, error: cErr?.message || 'Không thể lưu Hợp đồng BCC.' };
  }

  // Đồng bộ bảng bậc lít: xóa bậc cũ của hợp đồng này rồi chèn lại bộ bậc đã kiểm tra không chồng lấn
  const { error: delErr } = await supabase
    .from('bcc_volume_tiers')
    .delete()
    .eq('company_id', companyId)
    .eq('contract_id', savedContract.id);
  if (delErr) {
    return { ok: false, error: delErr.message };
  }

  const cleanTiers = (Array.isArray(tiers) ? tiers : []).map((t, idx) => ({
    company_id: companyId,
    contract_id: savedContract.id,
    purpose_type: String(t.purpose_type || 'ALL').toUpperCase(),
    purpose_label: t.purpose_label || null,
    fuel_category_id: t.fuel_category_id || null,
    tier_order: Number(t.tier_order ?? idx + 1),
    min_liters: Number(t.min_liters ?? 0),
    max_liters:
      t.max_liters === null || t.max_liters === undefined || t.max_liters === ''
        ? null
        : Number(t.max_liters),
    rate_vnd_per_liter: Number(t.rate_vnd_per_liter ?? 0),
    note: t.note || null,
    is_active: t.is_active !== false,
  }));

  if (cleanTiers.length > 0) {
    const { error: insErr } = await supabase.from('bcc_volume_tiers').insert(cleanTiers);
    if (insErr) {
      return { ok: false, error: insErr.message };
    }
  }

  return { ok: true, data: savedContract };
}

export async function toggleBccContractActiveRemote(contractId, isActive) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const { data, error } = await supabase
    .from('bcc_contracts')
    .update({ is_active: Boolean(isActive) })
    .eq('id', contractId)
    .select('*')
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

export async function upsertTankRemote({ tank, companyId }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const row = {
    company_id: companyId,
    station_id: tank.station_id,
    tank_code: String(tank.tank_code || '').trim().toUpperCase(),
    tank_name: String(tank.tank_name || '').trim(),
    fuel_category_id: tank.fuel_category_id || null,
    item_code: String(tank.item_code || '').trim(),
    capacity_liters: Number(tank.capacity_liters ?? tank.max_capacity ?? 0),
    dip_unit: String(tank.dip_unit || 'MM').toUpperCase() === 'CM' ? 'CM' : 'MM',
    current_book_liters: Number(tank.current_book_liters ?? 0),
    allowed_loss_percent: Number(tank.allowed_loss_percent ?? 0.12),
    is_active: tank.is_active !== false,
  };
  const q = tank?.id
    ? supabase.from('tanks').update(row).eq('id', tank.id).eq('company_id', companyId).select('*').single()
    : supabase.from('tanks').insert(row).select('*').single();

  const { data, error } = await q;
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

export async function toggleTankActiveRemote(tankId, isActive) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const { data, error } = await supabase
    .from('tanks')
    .update({ is_active: Boolean(isActive) })
    .eq('id', tankId)
    .select('*')
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

export async function upsertBaremPointRemote({
  tankId,
  stationId,
  companyId,
  dipValue,
  dipUnit = 'MM',
  liters,
  effectiveFrom = '2026-01-01',
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const rawDip = Number(dipValue ?? 0);
  const dipMm =
    String(dipUnit || 'MM').toUpperCase() === 'CM'
      ? Number((rawDip * 10).toFixed(2))
      : Number(rawDip.toFixed(2));
  const row = {
    company_id: companyId,
    station_id: stationId,
    tank_id: tankId,
    dip_mm: dipMm,
    liters: Number(liters ?? 0),
    effective_from: effectiveFrom || '2026-01-01',
    is_active: true,
  };
  const { data, error } = await supabase
    .from('tank_calibration_charts')
    .upsert(row, { onConflict: 'tank_id,dip_mm,effective_from' })
    .select('*')
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

export async function deleteBaremPointRemote(pointId) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const { error } = await supabase.from('tank_calibration_charts').delete().eq('id', pointId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function upsertPumpNozzleRemote({ nozzle, companyId }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const row = {
    company_id: companyId,
    station_id: nozzle.station_id,
    tank_id: nozzle.tank_id,
    pump_code: String(nozzle.pump_code || nozzle.pump_id || '').trim().toUpperCase(),
    nozzle_code: String(nozzle.nozzle_code || nozzle.nozzle_id || '').trim().toUpperCase(),
    nozzle_name: String(nozzle.nozzle_name || nozzle.name || '').trim(),
    is_internal: Boolean(nozzle.is_internal),
    initial_elec_meter: Number(nozzle.initial_elec_meter ?? 0),
    initial_mech_meter: Number(nozzle.initial_mech_meter ?? 0),
    meter_max_value: Number(nozzle.meter_max_value ?? 999999.999),
    sort_order: Number(nozzle.sort_order ?? 0),
    is_active: nozzle.is_active !== false,
  };
  const q = nozzle?.id
    ? supabase.from('pump_nozzles').update(row).eq('id', nozzle.id).eq('company_id', companyId).select('*').single()
    : supabase.from('pump_nozzles').insert(row).select('*').single();

  const { data, error } = await q;
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

export async function togglePumpNozzleActiveRemote(nozzleId, isActive) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chế độ hiện tại chưa kết nối Supabase.' };
  }
  const { data, error } = await supabase
    .from('pump_nozzles')
    .update({ is_active: Boolean(isActive) })
    .eq('id', nozzleId)
    .select('*')
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

/**
 * Lắng nghe Realtime 6 bảng hạ tầng trạm lọc theo company_id, gộp sự kiện bằng debounce 300ms.
 */
export function subscribeStationInfrastructureRealtime(companyId, onChange) {
  if (!companyId || !isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return () => {};
  }
  let timer = null;
  const triggerDebounced = (payload) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (typeof onChange === 'function') onChange(payload);
    }, 300);
  };

  try {
    let channel = supabase.channel(`station_infra_${companyId}_${Date.now()}`);
    for (const table of INFRASTRUCTURE_REALTIME_TABLES) {
      channel = channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          filter: `company_id=eq.${companyId}`,
        },
        triggerDebounced
      );
    }
    channel.subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  } catch (err) {
    console.warn('[stationInfrastructureService] Không thể mở kênh Realtime hạ tầng trạm:', err);
    return () => {};
  }
}

/**
 * Factory tạo bộ action CRUD mỏng cho DataContext.jsx (chống phình file DataContext).
 */
export function createStationInfrastructureActions({
  companyId,
  stations,
  stationHighWaterMark,
  setStations,
  setStationHighWaterMark,
  setBccContracts,
  setTankBaremTables,
  setPumpNozzles,
  setPartners,
  refreshStationInfrastructure,
  logAuditEvent,
}) {
  const addStation = async (payload) => {
    if (isSupabaseMode()) {
      const res = await createStationRemote(payload);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const res = createStationRecord({
      payload,
      existingStations: stations,
      highWaterMark: stationHighWaterMark,
    });
    if (!res.ok) return res;
    setStations((prev) => [...(Array.isArray(prev) ? prev : []), res.station]);
    setStationHighWaterMark(res.nextHighWaterMark);
    if (typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'CREATE_STATION',
        action_name: `Thêm trạm xăng mới (${res.station.station_code})`,
        module: 'USERS_STATIONS',
        module_name: 'Nhân sự & Trạm',
        target_id: res.station.id,
        target_name: `${res.station.station_code} - ${res.station.station_name}`,
      });
    }
    return res;
  };

  const updateStation = async (stationId, payload) => {
    if (isSupabaseMode()) {
      const res = await updateStationRemote(stationId, payload);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const res = updateStationRecord({ existingStations: stations, stationId, payload });
    if (!res.ok) return res;
    setStations(res.stations);
    return res;
  };

  const toggleStationActive = async (stationId, isActive, version = null) => {
    if (isSupabaseMode()) {
      const res = await toggleStationActiveRemote(stationId, isActive, version);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    setStations((prev) =>
      (Array.isArray(prev) ? prev : []).map((s) =>
        sameStationId(s.id, stationId) ? { ...s, is_active: Boolean(isActive) } : s
      )
    );
    return { ok: true };
  };

  const quickCreatePartner = async (payload) => {
    if (isSupabaseMode()) {
      const res = await quickCreatePartnerRemote({ ...payload, companyId });
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const localPartner = { id: `partner-${Date.now()}`, ...payload, is_active: true };
    setPartners((prev) => [...(Array.isArray(prev) ? prev : []), localPartner]);
    return { ok: true, data: localPartner };
  };

  const saveBccContractWithTiers = async ({ contract, tiers = [] }) => {
    if (isSupabaseMode()) {
      const res = await upsertBccContractWithTiersRemote({ contract, tiers, companyId });
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const id = contract?.id || `bcc-${Date.now()}`;
    const record = { ...contract, id, tiers, bcc_volume_tiers: tiers, is_active: contract?.is_active !== false };
    setBccContracts((prev) => [record, ...(Array.isArray(prev) ? prev.filter((c) => !sameStationId(c.id, id)) : [])]);
    return { ok: true, data: record };
  };

  const toggleBccContractActive = async (contractId, isActive) => {
    if (isSupabaseMode()) {
      const res = await toggleBccContractActiveRemote(contractId, isActive);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    setBccContracts((prev) =>
      (Array.isArray(prev) ? prev : []).map((c) =>
        sameStationId(c.id, contractId) ? { ...c, is_active: Boolean(isActive) } : c
      )
    );
    return { ok: true };
  };

  const saveTank = async (tank) => {
    if (isSupabaseMode()) {
      const res = await upsertTankRemote({ tank, companyId });
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const id = tank?.id || `tank-${Date.now()}`;
    const record = { ...tank, id, is_active: tank?.is_active !== false };
    setTankBaremTables((prev) => [record, ...(Array.isArray(prev) ? prev.filter((t) => !sameStationId(t.id, id)) : [])]);
    return { ok: true, data: record };
  };

  const toggleTankActive = async (tankId, isActive) => {
    if (isSupabaseMode()) {
      const res = await toggleTankActiveRemote(tankId, isActive);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    setTankBaremTables((prev) =>
      (Array.isArray(prev) ? prev : []).map((t) =>
        sameStationId(t.id, tankId) ? { ...t, is_active: Boolean(isActive) } : t
      )
    );
    return { ok: true };
  };

  const saveBaremPoint = async (payload) => {
    const dipValue = payload.dipValue ?? payload.dip_mm ?? payload.dip ?? 0;
    const dipUnit = String(payload.dipUnit || 'MM').toUpperCase() === 'CM' ? 'CM' : 'MM';
    const liters = Number(payload.liters ?? payload.volume_liters ?? 0);
    if (isSupabaseMode()) {
      const res = await upsertBaremPointRemote({
        tankId: payload.tankId,
        stationId: payload.stationId,
        companyId,
        dipValue,
        dipUnit,
        liters,
        effectiveFrom: payload.effectiveFrom || '2026-01-01',
      });
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const { tankId } = payload;
    const dipMm = dipUnit === 'CM' ? Number((Number(dipValue) * 10).toFixed(2)) : Number(Number(dipValue).toFixed(2));
    setTankBaremTables((prev) =>
      (Array.isArray(prev) ? prev : []).map((t) => {
        if (!sameStationId(t.id, tankId)) return t;
        const pts = (Array.isArray(t.points) ? t.points : []).filter(
          (p) => Number(p.dip_mm ?? p.dip) !== dipMm
        );
        pts.push({
          id: payload.id || `pt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          dip_mm: dipMm,
          dip: dipMm,
          volume_liters: liters,
          liters,
        });
        pts.sort((a, b) => Number(a.dip_mm ?? a.dip) - Number(b.dip_mm ?? b.dip));
        return { ...t, points: pts, barem_points: pts };
      })
    );
    return { ok: true };
  };

  const deleteBaremPoint = async (pointId, tankId = null) => {
    if (isSupabaseMode()) {
      const res = await deleteBaremPointRemote(pointId);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    setTankBaremTables((prev) =>
      (Array.isArray(prev) ? prev : []).map((t) => {
        if (tankId && !sameStationId(t.id, tankId)) return t;
        const pts = (Array.isArray(t.points) ? t.points : []).filter((p) => !sameStationId(p.id, pointId));
        return { ...t, points: pts, barem_points: pts };
      })
    );
    return { ok: true };
  };

  const savePumpNozzle = async (nozzle) => {
    if (isSupabaseMode()) {
      const res = await upsertPumpNozzleRemote({ nozzle, companyId });
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    const id = nozzle?.id || `nz-${Date.now()}`;
    const record = { ...nozzle, id, is_active: nozzle?.is_active !== false };
    setPumpNozzles((prev) => [record, ...(Array.isArray(prev) ? prev.filter((n) => !sameStationId(n.id, id)) : [])]);
    return { ok: true, data: record };
  };

  const togglePumpNozzleActive = async (nozzleId, isActive) => {
    if (isSupabaseMode()) {
      const res = await togglePumpNozzleActiveRemote(nozzleId, isActive);
      if (res.ok) await refreshStationInfrastructure();
      return res;
    }
    setPumpNozzles((prev) =>
      (Array.isArray(prev) ? prev : []).map((n) =>
        sameStationId(n.id, nozzleId) ? { ...n, is_active: Boolean(isActive) } : n
      )
    );
    return { ok: true };
  };

  return {
    addStation,
    updateStation,
    toggleStationActive,
    quickCreatePartner,
    saveBccContractWithTiers,
    toggleBccContractActive,
    saveTank,
    toggleTankActive,
    saveBaremPoint,
    deleteBaremPoint,
    savePumpNozzle,
    togglePumpNozzleActive,
  };
}
