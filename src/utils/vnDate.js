/**
 * vnDate.js - Module chuẩn hóa ngày giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7)
 * Khóa cứng múi giờ GMT+7 độc lập với múi giờ máy tính cá nhân hoặc toISOString()
 * Đảm bảo ca đêm (00h00 - 06h59) không bị nhảy lùi về ngày hôm qua
 */

const TIME_ZONE_VN = 'Asia/Ho_Chi_Minh';

// Formatter YYYY-MM-DD theo giờ VN
const dtfDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE_VN,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Formatter chi tiết đầy đủ
const dtfFull = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE_VN,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/**
 * Lấy ngày hôm nay theo giờ Việt Nam dạng 'YYYY-MM-DD'
 */
export function getTodayVN(dateInput = new Date()) {
  try {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) {
      return dtfDate.format(new Date());
    }
    return dtfDate.format(d);
  } catch (e) {
    return dtfDate.format(new Date());
  }
}

/**
 * Chuyển đổi Date object hoặc date string thành 'YYYY-MM-DD' chuẩn GMT+7
 */
export function toVNDateString(dateInput = new Date()) {
  return getTodayVN(dateInput);
}

/**
 * Lấy tháng hiện tại theo giờ Việt Nam dạng 'YYYY-MM'
 */
export function getCurrentMonthVN(dateInput = new Date()) {
  const today = getTodayVN(dateInput);
  return today.slice(0, 7);
}

/**
 * Lấy timestamp ISO đầy đủ với múi giờ +07:00
 * Ví dụ: '2026-11-22T16:55:00+07:00'
 */
export function getNowTimestampVN(dateInput = new Date()) {
  try {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const validDate = isNaN(d.getTime()) ? new Date() : d;
    
    // Sử dụng Intl parts để trích xuất chuẩn
    const parts = dtfFull.formatToParts(validDate);
    const p = {};
    parts.forEach(({ type, value }) => {
      p[type] = value;
    });

    const year = p.year || '2026';
    const month = p.month || '11';
    const day = p.day || '22';
    const hour = p.hour || '00';
    const minute = p.minute || '00';
    const second = p.second || '00';

    return `${year}-${month}-${day}T${hour}:${minute}:${second}+07:00`;
  } catch (e) {
    return `${getTodayVN()}T00:00:00+07:00`;
  }
}

/**
 * Định dạng ngày Việt Nam hiển thị 'DD/MM/YYYY'
 */
export function formatDateVN(dateStr) {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  // Nếu đã dạng DD/MM/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) return str;
  // Nếu dạng YYYY-MM-DD...
  if (str.length >= 10 && str.charAt(4) === '-' && str.charAt(7) === '-') {
    const y = str.slice(0, 4);
    const m = str.slice(5, 7);
    const d = str.slice(8, 10);
    return `${d}/${m}/${y}`;
  }
  try {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const parts = dtfDate.formatToParts(d);
      const p = {};
      parts.forEach(({ type, value }) => { p[type] = value; });
      return `${p.day}/${p.month}/${p.year}`;
    }
  } catch (e) {}
  return str;
}

/**
 * Định dạng ngày giờ Việt Nam hiển thị 'DD/MM/YYYY HH:mm'
 */
export function formatDateTimeVN(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      const parts = dtfFull.formatToParts(d);
      const p = {};
      parts.forEach(({ type, value }) => { p[type] = value; });
      return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
    }
  } catch (e) {}
  return formatDateVN(dateStr);
}

/**
 * Kiểm tra chính xác Thứ trong tuần & Giờ theo múi giờ Việt Nam
 * Phục vụ luồng đổi giá xăng dầu Thứ Năm lúc 15h00
 * @returns {{ dayOfWeek: number, hour: number, minute: number, isThursday: boolean, isAfter15h: boolean, nextThursday15h: Date }}
 */
export function getVNWeekdayAndHour(dateInput = new Date()) {
  try {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const validDate = isNaN(d.getTime()) ? new Date() : d;

    const parts = dtfFull.formatToParts(validDate);
    const p = {};
    parts.forEach(({ type, value }) => { p[type] = value; });

    // Tạo đối tượng Date với giờ VN
    const vnTimeStr = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
    const vnDateObj = new Date(vnTimeStr);

    const dayOfWeek = vnDateObj.getDay(); // 0: CN, 1: T2, 4: T5
    const hour = parseInt(p.hour, 10);
    const minute = parseInt(p.minute, 10);

    const isThursday = dayOfWeek === 4;
    const isAfter15h = hour > 15 || (hour === 15 && minute >= 0);

    return {
      dayOfWeek,
      hour,
      minute,
      isThursday,
      isAfter15h,
      todayVN: `${p.year}-${p.month}-${p.day}`,
      nowVN: vnTimeStr,
    };
  } catch (e) {
    return {
      dayOfWeek: 4,
      hour: 15,
      minute: 0,
      isThursday: true,
      isAfter15h: true,
      todayVN: getTodayVN(),
      nowVN: getNowTimestampVN(),
    };
  }
}

/**
 * Tính toán thời gian đếm ngược chính xác tới 15h00 Thứ Năm kế tiếp theo giờ Việt Nam (UTC+7)
 */
export function getNextThursday15hCountdown(nowInput = new Date()) {
  const now = new Date(nowInput);
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const vnNow = new Date(utc + 7 * 3600000);

  const currentDay = vnNow.getDay();
  const currentHours = vnNow.getHours();
  const currentMinutes = vnNow.getMinutes();

  let daysToAdd = (4 - currentDay + 7) % 7;
  if (daysToAdd === 0 && currentHours >= 15) {
    daysToAdd = 7;
  }

  const targetThu = new Date(vnNow);
  targetThu.setDate(vnNow.getDate() + daysToAdd);
  targetThu.setHours(15, 0, 0, 0);

  const diffMs = targetThu.getTime() - vnNow.getTime();
  const totalSeconds = Math.max(0, Math.floor(diffMs / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const daysUntilThu = Number((diffMs / (86400 * 1000)).toFixed(2));
  const isPeakWindow = daysUntilThu <= 1.5;
  const pad = (n) => String(n).padStart(2, '0');

  return {
    days,
    hours,
    minutes,
    seconds,
    totalSeconds,
    daysUntilThu,
    isPeakWindow,
    targetThuDate: toVNDateString(targetThu),
    formattedCountdown: `${days} ngày ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`,
    isDueNow: currentDay === 4 && currentHours === 15 && currentMinutes < 30,
  };
}

/**
 * Tính số giờ/phút còn lại đến 15h00 Thứ Năm tiếp theo theo giờ VN
 */
export function getCountdownToNextThursday15h(nowInput = new Date()) {
  const c = getNextThursday15hCountdown(nowInput);
  return {
    hoursLeft: c.days * 24 + c.hours,
    minutesLeft: c.minutes,
    totalMinutes: Math.floor(c.totalSeconds / 60),
    isDueNow: c.isDueNow,
  };
}

/**
 * Lấy ngày cuối cùng của tháng theo dạng 'YYYY-MM-DD'
 * Nhận 'YYYY-MM' hoặc 'YYYY-MM-DD', tính chính xác 28, 29, 30 hoặc 31 ngày (chuẩn UTC/GMT+7)
 * @param {string} periodKey - 'YYYY-MM' hoặc 'YYYY-MM-DD'
 * @returns {string} 'YYYY-MM-DD'
 */
export function getLastDayOfMonth(periodKey) {
  if (!periodKey) return getTodayVN();
  const str = String(periodKey).trim().slice(0, 7);
  const parts = str.split('-');
  const year = parseInt(parts[0], 10) || 2026;
  const month = parseInt(parts[1], 10) || 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

const formatUtcDateISO = (utcMs) => {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const formatShortDDMM = (isoStr) => {
  if (!isoStr || String(isoStr).length < 10) return '';
  return `${isoStr.slice(8, 10)}/${isoStr.slice(5, 7)}`;
};

/**
 * Tính chính xác ngày Kỳ điều hành sắp tới (15:00 Thứ Năm) và Kỳ điều hành gần nhất đã qua
 * hoàn toàn độc lập với múi giờ máy trạm (luôn dùng Asia/Ho_Chi_Minh).
 */
export function getPetroleumAdjustmentPeriodsVN(nowInput = new Date()) {
  const d = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const validDate = isNaN(d.getTime()) ? new Date() : d;
  const parts = dtfFull.formatToParts(validDate);
  const p = {};
  parts.forEach(({ type, value }) => { p[type] = value; });

  const year = parseInt(p.year, 10) || 2026;
  const month = parseInt(p.month, 10) || 1;
  const day = parseInt(p.day, 10) || 1;
  const hour = parseInt(p.hour, 10) || 0;

  const todayUtcMs = Date.UTC(year, month - 1, day);
  const dayOfWeek = new Date(todayUtcMs).getUTCDay();
  let daysToNextThu = (4 - dayOfWeek + 7) % 7;
  if (daysToNextThu === 0 && hour >= 15) {
    daysToNextThu = 7;
  }

  const nextThuMs = todayUtcMs + daysToNextThu * 86400000;
  const prevThuMs = nextThuMs - 7 * 86400000;

  const todayVN = formatUtcDateISO(todayUtcMs);
  const nextThuDate = formatUtcDateISO(nextThuMs);
  const prevThuDate = formatUtcDateISO(prevThuMs);

  return {
    todayVN,
    nextThuDate,
    prevThuDate,
    nextLabelShort: formatShortDDMM(nextThuDate),
    prevLabelShort: formatShortDDMM(prevThuDate),
  };
}

/**
 * Chuẩn hóa ngày Kỳ điều hành hiệu lực: nếu ngày đang lưu đã nằm trong quá khứ (< todayVN),
 * tự động trả về kỳ 15:00 Thứ Năm kế tiếp để không hiển thị kỳ cũ từ seed.
 */
export function resolveEffectiveGcsPeriodDate(storedDate, nowInput = new Date()) {
  const { todayVN, nextThuDate } = getPetroleumAdjustmentPeriodsVN(nowInput);
  const clean = String(storedDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || clean < todayVN) {
    return nextThuDate;
  }
  return clean;
}

/**
 * Kiểm tra Gốc MOPS có cũ hơn kỳ điều hành gần nhất đã qua (Thứ Năm trước lúc 15:00) hay không.
 */
export function isMopsBaseOutdated(mopsDate, nowInput = new Date()) {
  const { prevThuDate, prevLabelShort } = getPetroleumAdjustmentPeriodsVN(nowInput);
  const clean = String(mopsDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return { isOutdated: true, prevThuDate, prevLabelShort, mopsShort: '' };
  }
  return {
    isOutdated: clean < prevThuDate,
    prevThuDate,
    prevLabelShort,
    mopsShort: formatShortDDMM(clean),
  };
}

export default {
  getTodayVN,
  getCurrentMonthVN,
  getNowTimestampVN,
  formatDateVN,
  formatDateTimeVN,
  getVNWeekdayAndHour,
  getNextThursday15hCountdown,
  getCountdownToNextThursday15h,
  getLastDayOfMonth,
  getPetroleumAdjustmentPeriodsVN,
  resolveEffectiveGcsPeriodDate,
  isMopsBaseOutdated,
};
