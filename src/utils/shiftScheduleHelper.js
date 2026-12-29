/**
 * shiftScheduleHelper.js — Pure helpers quản lý khung giờ chốt ca theo từng Cửa hàng,
 * nhịp cắt ca đổi giá Thứ 5 (15:00) và nối đuôi chỉ số đồng hồ Cơ/Điện tử chống sai sót.
 */

export const SHIFT_ORDER_RANK = {
  CA_SANG: 1,
  CA_1: 1,
  CA_NGAY: 2,
  NORMAL: 2,
  CA_CHIEU: 3,
  CA_2: 3,
  CUTOVER_PRE_15H: 4,
  CHOT_DOI_GIA_15H: 4,
  CUTOVER_POST_15H: 5,
  CA_DEM: 6,
  CA_3: 6,
};

export function getShiftOrderRank(shiftType) {
  const k = String(shiftType || 'CA_NGAY').trim().toUpperCase();
  return SHIFT_ORDER_RANK[k] ?? 2;
}

export function isThursdayDate(dateStr) {
  const clean = String(dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  const dt = new Date(`${clean}T12:00:00+07:00`);
  return !Number.isNaN(dt.getTime()) && dt.getDay() === 4;
}

export function addDaysVN(dateStr, days = 1) {
  const clean = String(dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const dt = new Date(`${clean}T12:00:00+07:00`);
  dt.setDate(dt.getDate() + Number(days || 0));
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getStationShiftSchedule(station, systemConfig) {
  const schedules = systemConfig?.workSchedule?.stationSchedules || {};
  const stId = station?.id ? String(station.id) : '';
  const stCode = String(station?.station_code || station?.code || '').trim().toUpperCase();

  const saved =
    (stId && schedules[stId]) ||
    (stCode && schedules[stCode]) ||
    Object.values(schedules).find(
      (item) =>
        item &&
        ((stId && String(item.station_id || '') === stId) ||
          (stCode && String(item.station_code || '').toUpperCase() === stCode))
    ) ||
    null;

  const isCh18Fallback = stCode === 'HSP-CH18';

  return {
    station_id: stId,
    station_code: stCode,
    daily_cutoff_time: saved?.daily_cutoff_time || (isCh18Fallback ? '14:00' : '15:00'),
    thursday_price_cutover_time: saved?.thursday_price_cutover_time || '15:00',
    default_manager_name:
      saved?.default_manager_name || station?.manager_name || (isCh18Fallback ? 'Phan Văn Hoàng Vũ' : ''),
    sells_lubricants:
      saved?.sells_lubricants !== undefined
        ? Boolean(saved.sells_lubricants)
        : !isCh18Fallback,
  };
}

/**
 * Mốc thời gian GMT+7 để lấy đúng giá bán lẻ lịch sử (getRetailPriceAt) theo ngày & loại ca.
 */
export function computeShiftPriceTimestamp(shiftDate, shiftType, dailyCutoffTime = '15:00') {
  const clean = String(shiftDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return Date.now();
  const type = String(shiftType || 'CA_NGAY').toUpperCase();
  if (type === 'CUTOVER_POST_15H') {
    return new Date(`${clean}T15:05:00+07:00`).getTime();
  }
  if (type === 'CUTOVER_PRE_15H' || type === 'CHOT_DOI_GIA_15H') {
    return new Date(`${clean}T14:30:00+07:00`).getTime();
  }
  const hhmm = /^\d{2}:\d{2}$/.test(String(dailyCutoffTime || '')) ? dailyCutoffTime : '14:00';
  const [hh, mm] = hhmm.split(':').map(Number);
  const safeHour = Math.max(0, Math.min(23, Number.isFinite(hh) ? hh - 1 : 12));
  return new Date(`${clean}T${String(safeHour).padStart(2, '0')}:${String(mm || 0).padStart(2, '0')}:00+07:00`).getTime();
}

/**
 * Tính tự động Ca tiếp theo trong chuỗi nối đuôi (Chống quên cắt ca 15h Thứ 5):
 * - Nếu chốt ca ngày < 15:00 (VD 14:00 ở CH18) vào đúng Thứ 5:
 *     CA_NGAY (14:00 T5) -> CUTOVER_PRE_15H (14:00->15:00 T5 Giá cũ) -> CUTOVER_POST_15H (15:00 T5->14:00 T6 Giá mới) -> ngày hôm sau CA_NGAY
 * - Nếu ngày thường (T2, T3, T4, T6, T7, CN):
 *     CA_NGAY -> +1 ngày CA_NGAY
 */
export function computeNextSequentialShift({
  shiftDate,
  shiftType = 'CA_NGAY',
  dailyCutoffTime = '15:00',
  thursdayCutoverTime = '15:00',
}) {
  const type = String(shiftType || 'CA_NGAY').toUpperCase();
  const isThu = isThursdayDate(shiftDate);
  const hasGapBeforeCutover = String(dailyCutoffTime || '15:00') < String(thursdayCutoverTime || '15:00');

  if (type === 'CA_NGAY' && isThu && hasGapBeforeCutover) {
    return {
      shiftDate,
      shiftType: 'CUTOVER_PRE_15H',
      isPriceChange: true,
      label: `Ca cắt trước ${thursdayCutoverTime} Thứ 5 (${dailyCutoffTime} → ${thursdayCutoverTime}, Giá cũ)`,
    };
  }

  if (type === 'CUTOVER_PRE_15H' || type === 'CHOT_DOI_GIA_15H') {
    return {
      shiftDate,
      shiftType: 'CUTOVER_POST_15H',
      isPriceChange: true,
      label: `Ca sau ${thursdayCutoverTime} Thứ 5 (Giá mới)`,
    };
  }

  const nextDate = addDaysVN(shiftDate, 1);
  return {
    shiftDate: nextDate,
    shiftType: 'CA_NGAY',
    isPriceChange: false,
    label: `Chốt Ca Ngày ${nextDate} (${dailyCutoffTime})`,
  };
}

/**
 * Tìm đúng ca chốt liền trước theo trình tự thời gian (shift_date + thứ tự ca trong ngày)
 * để kế thừa chỉ số Cơ cuối -> Cơ đầu, Điện tử cuối -> Điện tử đầu.
 */
export function findPreviousShiftForStation(shiftLogs = [], stationId, targetDate = null, targetShiftType = 'CA_NGAY') {
  const stStr = String(stationId ?? '').trim();
  if (!stStr || !Array.isArray(shiftLogs) || shiftLogs.length === 0) return null;

  const targetRank = getShiftOrderRank(targetShiftType);
  const cleanTargetDate = targetDate ? String(targetDate).slice(0, 10) : null;

  const stationShifts = shiftLogs
    .filter((s) => s && String(s.station_id ?? '').trim() === stStr && !s.is_cancelled)
    .filter((s) => {
      if (!cleanTargetDate) return true;
      const d = String(s.shift_date || s.date || '').slice(0, 10);
      if (!d) return false;
      if (d < cleanTargetDate) return true;
      if (d === cleanTargetDate) {
        return getShiftOrderRank(s.shift_type) < targetRank;
      }
      return false;
    })
    .sort((a, b) => {
      const da = String(a.shift_date || a.date || '').slice(0, 10);
      const db = String(b.shift_date || b.date || '').slice(0, 10);
      if (da !== db) return db.localeCompare(da);
      const ra = getShiftOrderRank(a.shift_type);
      const rb = getShiftOrderRank(b.shift_type);
      if (ra !== rb) return rb - ra;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });

  return stationShifts[0] || null;
}

export function buildShiftTimeLabel(shiftDate, shiftType, dailyCutoffTime = '15:00', thursdayCutoverTime = '15:00') {
  const type = String(shiftType || 'CA_NGAY').toUpperCase();
  if (type === 'CUTOVER_PRE_15H' || type === 'CHOT_DOI_GIA_15H') {
    return `Ca cắt đổi giá (${dailyCutoffTime} → ${thursdayCutoverTime} ngày ${shiftDate} — Giá cũ)`;
  }
  if (type === 'CUTOVER_POST_15H') {
    return `Ca sau đổi giá (${thursdayCutoverTime} ngày ${shiftDate} → ${dailyCutoffTime} hôm sau — Giá mới)`;
  }
  return `Chốt ca ngày ${shiftDate} lúc ${dailyCutoffTime}`;
}
