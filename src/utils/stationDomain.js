/**
 * stationDomain.js - Hàm thuần quản lý Trạm/Cửa hàng (NOTE 6B)
 * - Sinh ID đơn điệu tăng theo highWaterMark (không bao giờ tái sử dụng ID đã xóa).
 * - Chặn trùng mã trạm (station_code chuẩn hóa trim + UPPERCASE).
 * - Sẵn sàng map sang PostgreSQL SEQUENCE/SERIAL khi chạy Supabase (NOTE 6A).
 */

export function normalizeStationCode(code) {
  return String(code || '').trim().toUpperCase();
}

export function computeStationHighWaterMark(existingStations = [], storedHwm = 0) {
  let maxId = Number(storedHwm || 0);
  if (!Number.isFinite(maxId) || maxId < 0) maxId = 0;
  for (const st of Array.isArray(existingStations) ? existingStations : []) {
    const idNum = Number(st?.id ?? st?.station_id ?? 0);
    if (Number.isFinite(idNum) && idNum > maxId) {
      maxId = idNum;
    }
  }
  return maxId;
}

export function createStationRecord({ payload = {}, existingStations = [], highWaterMark = 0 }) {
  const normalizedCode = normalizeStationCode(payload?.station_code || payload?.code);
  const cleanName = String(payload?.station_name || payload?.name || '').trim();

  if (!normalizedCode || !cleanName) {
    return {
      ok: false,
      errorCode: 'INVALID_STATION_PAYLOAD',
      message: 'Mã trạm và Tên trạm không được để trống.',
    };
  }

  const list = Array.isArray(existingStations) ? existingStations : [];
  const isDuplicate = list.some(
    (s) => normalizeStationCode(s?.station_code || s?.code) === normalizedCode
  );
  if (isDuplicate) {
    return {
      ok: false,
      errorCode: 'DUPLICATE_STATION_CODE',
      message: `Mã trạm "${normalizedCode}" đã tồn tại trong hệ thống.`,
    };
  }

  const nextId = computeStationHighWaterMark(list, highWaterMark) + 1;

  const regionZone =
    payload?.region_zone !== undefined && payload?.region_zone !== null
      ? (Number(payload.region_zone) === 2 ? 2 : 1)
      : (payload?.price_zone === 'ZONE_2' ? 2 : 1);
  const ownership =
    String(payload?.ownership_type || 'OWNED').trim().toUpperCase() === 'BCC' ? 'BCC' : 'OWNED';

  const station = {
    id: nextId,
    station_id: nextId,
    station_code: normalizedCode,
    code: normalizedCode,
    station_name: cleanName,
    name: cleanName,
    address: String(payload?.address || '').trim(),
    phone: String(payload?.phone || '').trim(),
    capacity_liters: Number(payload?.capacity_liters || 50000),
    region_zone: regionZone,
    price_zone: regionZone === 2 ? 'ZONE_2' : 'ZONE_1',
    default_qr_bank_account: payload?.default_qr_bank_account || '1121.VCB',
    safe_cash_limit: Number(payload?.safe_cash_limit ?? 60000000),
    manager_name: String(payload?.manager_name || '').trim(),
    overhead_alloc_ratio: Number(payload?.overhead_alloc_ratio || 0),
    is_active: payload?.is_active !== undefined ? Boolean(payload.is_active) : true,
    ownership_type: ownership,
  };

  return {
    ok: true,
    station,
    nextHighWaterMark: nextId,
  };
}

export function updateStationRecord({ stationId, payload = {}, existingStations = [] }) {
  const targetKey = String(stationId ?? '').trim();
  const normalizedCode = normalizeStationCode(payload?.station_code || payload?.code);
  const cleanName = String(payload?.station_name || payload?.name || '').trim();

  if (!targetKey || !normalizedCode || !cleanName) {
    return {
      ok: false,
      errorCode: 'INVALID_STATION_PAYLOAD',
      message: 'Thiếu ID, mã trạm hoặc tên trạm hợp lệ khi cập nhật.',
    };
  }

  const list = Array.isArray(existingStations) ? existingStations : [];
  const isDuplicate = list.some(
    (s) => String(s?.id ?? '') !== targetKey && normalizeStationCode(s?.station_code || s?.code) === normalizedCode
  );
  if (isDuplicate) {
    return {
      ok: false,
      errorCode: 'DUPLICATE_STATION_CODE',
      message: `Mã trạm "${normalizedCode}" đã tồn tại ở trạm khác.`,
    };
  }

  const existing = list.find((s) => String(s?.id ?? '') === targetKey);
  if (!existing) {
    return {
      ok: false,
      errorCode: 'STATION_NOT_FOUND',
      message: `Không tìm thấy trạm ID=${targetKey}.`,
    };
  }

  const nextZone =
    payload?.region_zone !== undefined && payload?.region_zone !== null
      ? (Number(payload.region_zone) === 2 ? 2 : 1)
      : payload?.price_zone
      ? (payload.price_zone === 'ZONE_2' ? 2 : 1)
      : (existing.region_zone || (existing.price_zone === 'ZONE_2' ? 2 : 1));
  const nextOwnership =
    payload?.ownership_type !== undefined
      ? (String(payload.ownership_type).trim().toUpperCase() === 'BCC' ? 'BCC' : 'OWNED')
      : (String(existing.ownership_type || 'OWNED').toUpperCase() === 'BCC' ? 'BCC' : 'OWNED');

  return {
    ok: true,
    station: {
      ...existing,
      ...payload,
      id: existing.id,
      station_id: existing.station_id ?? existing.id,
      station_code: normalizedCode,
      code: normalizedCode,
      station_name: cleanName,
      name: cleanName,
      region_zone: nextZone,
      price_zone: nextZone === 2 ? 'ZONE_2' : 'ZONE_1',
      ownership_type: nextOwnership,
    },
  };
}
