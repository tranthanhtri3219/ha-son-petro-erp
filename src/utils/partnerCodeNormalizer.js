/**
 * partnerCodeNormalizer.js — Chuẩn hóa Mã số thuế (MST) làm Mã định danh duy nhất cho KH & NCC
 *
 * Quy chuẩn Việt Nam:
 * - MST doanh nghiệp chuẩn: 10 chữ số (VD: 0301234567)
 * - MST chi nhánh / đơn vị phụ thuộc: 13 chữ số có dấu gạch ngang (VD: 0301234567-001)
 * - Ngoại lệ giữ nguyên: KH-LE (Khách bán lẻ vãng lai hệ thống) và cá nhân không có MST.
 */

export const RETAIL_POOL_CODE = 'KH-LE';

/**
 * Chuẩn hóa chuỗi MST để hiển thị / dùng làm mã đối tác:
 * - Giữ các chữ số và dấu gạch ngang chi nhánh (VD: "0301234567-001" hoặc "0301234567")
 * - Bỏ khoảng trắng, dấu chấm, ký tự thừa
 */
export function normalizeTaxCodeDisplay(raw) {
  let cleaned = String(raw || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\.0+$/, '')
    .replace(/[\s._]+/g, '')
    .replace(/–|—/g, '-')
    .toUpperCase();
  if (!cleaned || cleaned === '-' || cleaned === 'NULL' || cleaned === 'N/A' || cleaned === 'NA') {
    return '';
  }
  // Chuẩn hóa MST chi nhánh 13 số liền nhau -> 10 số + '-' + 3 số
  if (/^\d{13}$/.test(cleaned)) {
    return `${cleaned.slice(0, 10)}-${cleaned.slice(10)}`;
  }
  return cleaned;
}

/**
 * Khóa MST thuần chữ/số dùng để so khớp chống trùng (bỏ cả dấu gạch ngang)
 */
export function normalizeTaxCodeKey(raw) {
  return normalizeTaxCodeDisplay(raw).replace(/[^0-9A-Z]/g, '');
}

/**
 * Kiểm tra chuỗi có phải MST hợp lệ (>= 9 chữ số, VD MST 10 số, MST chi nhánh 13 số, hoặc số CCCD 12 số)
 */
export function isValidTaxCodeForPartnerCode(raw) {
  const display = normalizeTaxCodeDisplay(raw);
  if (!display) return false;
  const digitsOnly = display.replace(/\D/g, '');
  return digitsOnly.length >= 9 && digitsOnly.length <= 14 && /^[0-9-]+$/.test(display);
}

/**
 * Xác định Mã KH / Mã NCC chuẩn hóa:
 * - Giữ nguyên KH-LE nếu là khách lẻ hệ thống
 * - Nếu có MST hợp lệ -> trả về đúng MST chuẩn hóa
 * - Nếu chưa có MST -> giữ nguyên mã dự phòng hiện tại (uppercase)
 */
export function resolveCanonicalPartnerCode({
  tax_code = '',
  fallback_code = '',
  is_retail_pool = false,
} = {}) {
  const fallback = String(fallback_code || '').trim().toUpperCase();
  if (is_retail_pool || fallback === RETAIL_POOL_CODE) {
    return RETAIL_POOL_CODE;
  }
  if (isValidTaxCodeForPartnerCode(tax_code)) {
    return normalizeTaxCodeDisplay(tax_code);
  }
  return fallback;
}
