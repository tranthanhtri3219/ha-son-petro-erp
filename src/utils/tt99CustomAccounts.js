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
 * Hợp nhất Danh mục Tài khoản chuẩn TT99 + Tiểu khoản công ty tự mở trong `systemConfig`
 * + TK Ngân hàng & Két trạm thực tế (ẩn 1111-CH01..CH04 mẫu nếu công ty đã khai báo trạm thật).
 */
export function getEffectiveChartOfAccounts(systemConfig = {}, stations = [], openingBalances = null) {
  const customList = Array.isArray(systemConfig?.extra_config?.custom_accounts)
    ? systemConfig.extra_config.custom_accounts
    : Array.isArray(systemConfig?.customAccounts)
      ? systemConfig.customAccounts
      : [];

  const realStations = Array.isArray(stations) ? stations : [];
  const realStationSuffixes = new Set(
    realStations
      .map((s) => String(s?.station_code || s?.code || '').trim().toUpperCase().replace(/^HSP-/, ''))
      .filter(Boolean)
  );
  const demoStationCodes = new Set(['1111-CH01', '1111-CH02', '1111-CH03', '1111-CH04']);

  const merged = new Map();
  for (const acc of TT99_CHART_OF_ACCOUNTS) {
    const codeUpper = String(acc.code).toUpperCase();
    // Ẩn các két mẫu 1111-CH01..CH04 khi công ty đã có trạm thực tế không mang mã CH01..CH04
    if (realStationSuffixes.size > 0 && demoStationCodes.has(codeUpper)) {
      const suf = codeUpper.replace(/^1111-/, '');
      if (!realStationSuffixes.has(suf)) continue;
    }
    merged.set(codeUpper, acc);
  }

  // Sinh tự động tiểu khoản két tiền mặt theo danh sách trạm thực tế (VD: 1111-CH18, 1111-CH22)
  for (const st of realStations) {
    const rawCode = String(st?.station_code || st?.code || '').trim().toUpperCase();
    const suffix = rawCode.replace(/^HSP-/, '');
    if (!suffix) continue;
    const accCode = `1111-${suffix}`;
    if (!merged.has(accCode)) {
      merged.set(accCode, {
        code: accCode,
        name: `Tiền mặt Két sắt ${st?.station_name || suffix} (${rawCode || suffix})`,
        category: 'Tài sản ngắn hạn',
        normalSide: 'DEBIT',
        accountOrigin: 'COMPANY_SUB',
        parentStandardCode: '111',
        requires_partner: false,
        requires_station: true,
        is_tax_deductible: true,
      });
    }
  }

  // Bổ sung các tài khoản ngân hàng thực tế từ systemConfig & openingBalances (VD: 1121-MB, 1121-SHB, 1121-ACB...)
  const cfgBanks = [
    ...(Array.isArray(systemConfig?.bankingAndCredit?.bankAccounts) ? systemConfig.bankingAndCredit.bankAccounts : []),
    ...(Array.isArray(systemConfig?.companyLegal?.bankAccounts) ? systemConfig.companyLegal.bankAccounts : []),
  ];
  for (const b of cfgBanks) {
    const code = normalizeSubAccountCode(b?.sub_account || b?.account_code || '');
    if (!code || !code.startsWith('1121-')) continue;
    if (!merged.has(code)) {
      merged.set(code, {
        code,
        name: `${b.bank_name || b.short_name || 'Ngân hàng'}${b.account_no || b.account_number ? ` (${b.account_no || b.account_number})` : ''}`.trim(),
        category: 'Tài sản ngắn hạn',
        normalSide: 'DEBIT',
        accountOrigin: 'COMPANY_SUB',
        parentStandardCode: '112',
        requires_partner: false,
        requires_station: false,
        is_tax_deductible: true,
      });
    }
  }

  const obAccounts = Array.isArray(openingBalances?.accounts)
    ? openingBalances.accounts
    : Array.isArray(systemConfig?.extra_config?.opening_balances?.accounts)
      ? systemConfig.extra_config.opening_balances.accounts
      : [];
  for (const ob of obAccounts) {
    const code = normalizeSubAccountCode(ob?.account_code || ob?.accountCode || '');
    if (!code || merged.has(code)) continue;
    if (code.startsWith('1121-') || code.startsWith('1111-') || code.startsWith('141-') || code.startsWith('3388-')) {
      const parentCode = code.slice(0, 3);
      merged.set(code, {
        code,
        name: String(ob?.account_name || ob?.accountName || code).trim(),
        category: parentCode === '338' ? 'Nợ phải trả' : 'Tài sản ngắn hạn',
        normalSide: parentCode === '338' ? 'CREDIT' : 'DEBIT',
        accountOrigin: 'COMPANY_SUB',
        parentStandardCode: parentCode,
        requires_partner: parentCode === '141' || parentCode === '338',
        requires_station: false,
        is_tax_deductible: true,
      });
    }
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
 * Danh sách tài khoản thanh toán thực tế đồng nhất cho mọi màn hình hạch toán (Mua vào / Bán ra / Ngân hàng / Quỹ).
 */
export function getCompanyPaymentAccounts(systemConfig = {}, stations = [], openingBalances = null) {
  const effective = getEffectiveChartOfAccounts(systemConfig, stations, openingBalances);
  const bankAccounts = effective
    .filter((a) => String(a.code).startsWith('1121-') || String(a.code).startsWith('1121.'))
    .map((a) => ({ code: a.code, label: `${a.code} — ${a.name}` }));

  // Luôn có tối thiểu 3 ngân hàng cốt lõi nếu chưa khai báo số dư đầu kỳ
  if (bankAccounts.length === 0) {
    bankAccounts.push(
      { code: '1121-MB', label: '1121-MB — Ngân hàng Quân Đội (MB)' },
      { code: '1121-ACB', label: '1121-ACB — Ngân hàng Á Châu (ACB)' },
      { code: '1121-SHB', label: '1121-SHB — Ngân hàng Shinhan (SHB)' }
    );
  }

  const cashSafes = effective
    .filter((a) => String(a.code).startsWith('1111-'))
    .map((a) => ({ code: a.code, label: `${a.code} — ${a.name}` }));

  const customPayablesAndAdvances = effective
    .filter(
      (a) =>
        a.is_custom &&
        (String(a.code).startsWith('141-') || String(a.code).startsWith('3388-') || String(a.code).startsWith('331-'))
    )
    .map((a) => ({ code: a.code, label: `${a.code} — ${a.name}` }));

  return { bankAccounts, cashSafes, customPayablesAndAdvances };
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
  getCompanyPaymentAccounts,
  suggestBankSubAccountCode,
};
