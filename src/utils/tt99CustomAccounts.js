/**
 * tt99CustomAccounts.js — Engine quản lý Tiểu khoản Doanh nghiệp tự thiết kế theo Thông tư 99/2025/TT-BTC
 *
 * Nguyên tắc TT99/2025/TT-BTC:
 * - Bỏ quy định cứng tài khoản cấp 2 bắt buộc, chỉ giữ chuẩn Tài khoản Cấp 1 (TT99_STANDARD).
 * - Doanh nghiệp tự mở tiểu khoản (COMPANY_SUB) như 4 TK Ngân hàng (1121-VCB, 1121-ACB...),
 *   chi tiết 1388 / 3388 / 156 / 641 / 642... và tự động cộng gộp về `parentStandardCode` khi lập BCTC.
 * - Pure utility — lưu bền vững trong `system_configs.extra_config.custom_accounts` trên Supabase.
 */

import { TT99_CHART_OF_ACCOUNTS } from '../data/tt99ChartOfAccounts.js';

export const ALLOWED_TT99_PARENT_CODES = [
  '111',
  '112',
  '131',
  '133',
  '138',
  '141',
  '152',
  '153',
  '156',
  '211',
  '214',
  '242',
  '331',
  '333',
  '334',
  '338',
  '341',
  '411',
  '421',
  '511',
  '521',
  '632',
  '635',
  '641',
  '642',
  '711',
  '811',
];

const STANDARD_BY_CODE = new Map(
  TT99_CHART_OF_ACCOUNTS.map((acc) => [String(acc.code).toUpperCase(), acc])
);

export function normalizeSubAccountCode(raw = '') {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-');
}

export function validateCustomSubAccount({ code, name, parentStandardCode }) {
  const cleanCode = normalizeSubAccountCode(code);
  const cleanName = String(name || '').trim();
  const cleanParent = String(parentStandardCode || cleanCode.slice(0, 3)).trim();

  if (!ALLOWED_TT99_PARENT_CODES.includes(cleanParent)) {
    return {
      valid: false,
      error: `Tài khoản cấp 1 cha (${cleanParent || 'trống'}) không nằm trong danh mục chuẩn TT99.`,
    };
  }
  if (!cleanCode || cleanCode.length < 4 || cleanCode.length > 24) {
    return {
      valid: false,
      error: 'Mã tiểu khoản phải dài 4–24 ký tự (VD: 1121-VCB, 1121-ACB-8899, 3388-THUE).',
    };
  }
  if (!/^[A-Z0-9._-]+$/.test(cleanCode)) {
    return {
      valid: false,
      error: 'Mã tiểu khoản chỉ được chứa chữ in hoa không dấu, số và dấu (-, ., _).',
    };
  }
  if (!cleanCode.startsWith(cleanParent)) {
    return {
      valid: false,
      error: `Mã tiểu khoản "${cleanCode}" bắt buộc phải bắt đầu bằng tài khoản cấp 1 cha "${cleanParent}".`,
    };
  }
  if (!cleanName || cleanName.length < 3) {
    return {
      valid: false,
      error: 'Tên tiểu khoản phải có ít nhất 3 ký tự.',
    };
  }

  return {
    valid: true,
    cleanCode,
    cleanName,
    cleanParent,
  };
}

/**
 * Chuẩn hóa 1 bản ghi tiểu khoản COMPANY_SUB kế thừa thuộc tính chuẩn từ TK cấp 1 TT99.
 */
export function buildCustomSubAccountRecord({
  code,
  name,
  parentStandardCode,
  requires_partner = null,
  requires_station = null,
  note = '',
}) {
  const check = validateCustomSubAccount({ code, name, parentStandardCode });
  if (!check.valid) {
    throw new Error(check.error);
  }
  const parent = STANDARD_BY_CODE.get(check.cleanParent) || {
    category: 'Tài sản ngắn hạn',
    normalSide: 'DEBIT',
    requires_partner: false,
    requires_station: false,
    is_tax_deductible: true,
  };

  return {
    code: check.cleanCode,
    name: check.cleanName,
    category: parent.category,
    normalSide: parent.normalSide,
    accountOrigin: 'COMPANY_SUB',
    parentStandardCode: check.cleanParent,
    requires_partner:
      requires_partner !== null ? Boolean(requires_partner) : Boolean(parent.requires_partner),
    requires_station:
      requires_station !== null ? Boolean(requires_station) : Boolean(parent.requires_station),
    is_tax_deductible: parent.is_tax_deductible !== false,
    note: String(note || '').trim(),
    is_custom: true,
  };
}

/**
 * Hợp nhất Danh mục Tài khoản chuẩn TT99 + Tiểu khoản công ty tự mở trong `systemConfig`.
 */
export function getEffectiveChartOfAccounts(systemConfig = {}) {
  const customList = Array.isArray(systemConfig?.extra_config?.custom_accounts)
    ? systemConfig.extra_config.custom_accounts
    : Array.isArray(systemConfig?.customAccounts)
      ? systemConfig.customAccounts
      : [];

  const merged = new Map();
  for (const acc of TT99_CHART_OF_ACCOUNTS) {
    merged.set(String(acc.code).toUpperCase(), acc);
  }

  for (const raw of customList) {
    try {
      const normalized = buildCustomSubAccountRecord(raw);
      merged.set(normalized.code, normalized);
    } catch {
      // Bỏ qua bản ghi lỗi nếu có
    }
  }

  return Array.from(merged.values()).sort((a, b) => String(a.code).localeCompare(String(b.code)));
}

/**
 * Gợi ý tự động mã tiểu khoản 1121-... từ danh sách tài khoản ngân hàng công ty đã khai báo.
 */
export function suggestBankSubAccountCode(bankShortName = '', accountNumber = '') {
  const bankSlug = String(bankShortName || 'NH')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6) || 'NH';
  const last4 = String(accountNumber || '').replace(/\D/g, '').slice(-4);
  return last4 ? `1121-${bankSlug}-${last4}` : `1121-${bankSlug}`;
}

export default {
  ALLOWED_TT99_PARENT_CODES,
  normalizeSubAccountCode,
  validateCustomSubAccount,
  buildCustomSubAccountRecord,
  getEffectiveChartOfAccounts,
  suggestBankSubAccountCode,
};
