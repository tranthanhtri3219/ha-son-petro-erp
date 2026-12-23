/**
 * periodBalanceEngine.js - Động cơ tính toán số dư đa kỳ liên tục (Multi-Period Balance Engine)
 * Hệ thống ERP Xăng Dầu Hà Sơn Petro (Chuẩn TT99/2025/TT-BTC)
 *
 * Nguyên tắc:
 * 1. Chỉ hạch toán và tính số dư từ các bút toán đã ghi sổ thật (doc_status === 'POSTED', loại bỏ DRAFT, PENDING, CANCELLED).
 * 2. Số dư Đầu kỳ(fromDate) = Số dư khởi tạo (openingBalances) + Tổng phát sinh lũy kế trước fromDate.
 * 3. Số dư Cuối kỳ(toDate) = Số dư Đầu kỳ(fromDate) + Tổng phát sinh trong kỳ [fromDate .. toDate].
 * 4. Công nợ 131 & 331 bắt buộc gắn partner_id; mọi bút toán thiếu partner_id đều bị chặn khi lưu hoặc đưa vào cảnh báo MISSING_PARTNER.
 */

export function normalizeDateStr(dateInput) {
  if (!dateInput) return '';
  if (typeof dateInput === 'string') {
    return dateInput.substring(0, 10);
  }
  if (dateInput instanceof Date && !isNaN(dateInput)) {
    return dateInput.toISOString().substring(0, 10);
  }
  return '';
}

export function getMonthDateRange(monthKey) {
  if (!monthKey || !monthKey.includes('-')) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    monthKey = `${y}-${m}`;
  }
  const [yearStr, monthStr] = monthKey.split('-');
  const y = parseInt(yearStr, 10);
  const m = parseInt(monthStr, 10);

  const fromDate = `${yearStr}-${monthStr}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const toDate = `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`;

  return { fromDate, toDate, monthKey };
}

export function isPostedJournalEntry(e) {
  if (!e || e.is_cancelled) return false;
  const st = String(e.doc_status || e.status || '').trim().toUpperCase();
  return st === 'POSTED';
}

export function isPartnerRequiredAccount(acc) {
  const code = String(acc || '').trim();
  return code === '131' || code.startsWith('131') || code === '331' || code.startsWith('331');
}

export function validateManualJournalEntry(payload = {}) {
  const debitAcc = String(payload.debit_account || '').trim();
  const creditAcc = String(payload.credit_account || '').trim();
  const partnerId = String(payload.partner_id || payload.from_partner || '').trim();
  const partnerCreditId = String(
    payload.partner_credit_id || payload.to_partner || payload.partner_id || ''
  ).trim();

  if (debitAcc && creditAcc && debitAcc === creditAcc) {
    const pid1 = partnerId.toLowerCase();
    const pid2 = partnerCreditId.toLowerCase();
    if (!pid1 || !pid2 || pid1 === pid2) {
      return {
        valid: false,
        errorCode: 'SAME_ACCOUNT',
        error:
          'Lỗi định khoản (Guardrail): Tài khoản Nợ và Có không được trùng nhau trên cùng một đối tượng (ngăn lỗi trùng tài khoản)!',
      };
    }
  }

  if (isPartnerRequiredAccount(debitAcc) && !partnerId) {
    return {
      valid: false,
      errorCode: 'MISSING_PARTNER_ID',
      error: `Bắt buộc chọn Đối tượng công nợ (partner_id) khi hạch toán Nợ TK ${debitAcc}!`,
    };
  }

  if (isPartnerRequiredAccount(creditAcc) && !partnerCreditId) {
    return {
      valid: false,
      errorCode: 'MISSING_PARTNER_ID',
      error: `Bắt buộc chọn Đối tượng công nợ (partner_id) khi hạch toán Có TK ${creditAcc}!`,
    };
  }

  return { valid: true, errorCode: null, error: null };
}

function getEntrySideAmount(e, side) {
  if (!e) return 0;
  if (side === 'debit' && e.debit_amount !== undefined) return Number(e.debit_amount || 0);
  if (side === 'credit' && e.credit_amount !== undefined) return Number(e.credit_amount || 0);
  return Number(e.amount || 0);
}

/**
 * Tính số dư của một tài khoản kế toán cụ thể tại mốc thời gian bất kỳ
 * Chỉ tính các bút toán có trạng thái POSTED.
 */
export function computeAccountBalance(
  accountCode,
  fromDate,
  toDate,
  openingBalances = {},
  journalEntries = []
) {
  const normFrom = normalizeDateStr(fromDate);
  const normTo = normalizeDateStr(toDate);

  const accountsList = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
  const matchedAccs = accountsList.filter(
    (a) =>
      a.account_code === accountCode ||
      (a.account_code &&
        (a.account_code.startsWith(accountCode + '.') ||
          a.account_code.startsWith(accountCode + '-') ||
          a.account_code.startsWith(accountCode)))
  );
  const baseDebit = matchedAccs.reduce((sum, a) => sum + Number(a.opening_debit ?? a.debitOpening ?? 0), 0);
  const baseCredit = matchedAccs.reduce((sum, a) => sum + Number(a.opening_credit ?? a.creditOpening ?? 0), 0);

  let preDebit = 0;
  let preCredit = 0;
  let periodDebit = 0;
  let periodCredit = 0;

  const entries = Array.isArray(journalEntries) ? journalEntries : [];

  entries.forEach((e) => {
    if (!isPostedJournalEntry(e)) return;
    const eDate = normalizeDateStr(e.entry_date || e.date);
    const isDebit = e.debit_account === accountCode || (e.debit_account && e.debit_account.startsWith(accountCode));
    const isCredit = e.credit_account === accountCode || (e.credit_account && e.credit_account.startsWith(accountCode));

    if (!isDebit && !isCredit) return;

    const drAmt = isDebit ? getEntrySideAmount(e, 'debit') : 0;
    const crAmt = isCredit ? getEntrySideAmount(e, 'credit') : 0;
    if (!drAmt && !crAmt) return;

    if (eDate < normFrom) {
      preDebit += drAmt;
      preCredit += crAmt;
    } else if (eDate >= normFrom && eDate <= normTo) {
      periodDebit += drAmt;
      periodCredit += crAmt;
    }
  });

  const totalOpenDebit = baseDebit + preDebit;
  const totalOpenCredit = baseCredit + preCredit;

  let netOpenDebit = 0;
  let netOpenCredit = 0;
  if (totalOpenDebit >= totalOpenCredit) {
    netOpenDebit = totalOpenDebit - totalOpenCredit;
  } else {
    netOpenCredit = totalOpenCredit - totalOpenDebit;
  }

  const totalCloseDebit = netOpenDebit + periodDebit;
  const totalCloseCredit = netOpenCredit + periodCredit;

  let netCloseDebit = 0;
  let netCloseCredit = 0;
  if (totalCloseDebit >= totalCloseCredit) {
    netCloseDebit = totalCloseDebit - totalCloseCredit;
  } else {
    netCloseCredit = totalCloseCredit - totalCloseDebit;
  }

  return {
    accountCode,
    openDebit: netOpenDebit,
    openCredit: netOpenCredit,
    periodDebit,
    periodCredit,
    closeDebit: netCloseDebit,
    closeCredit: netCloseCredit,
  };
}

function createEmptyPartnerRecord(id, meta = {}) {
  return {
    partner_id: id,
    partner_code: meta.partner_code || id,
    tax_code: meta.tax_code || '',
    name: meta.name || meta.partner_name || meta.company_name || id,
    role: meta.role || meta.partner_type || '',
    sub_account_131: meta.sub_account_131 || '',
    ar_open_debit: 0,
    ar_open_credit: 0,
    ar_period_debit: 0,
    ar_period_credit: 0,
    ar_close_debit: 0,
    ar_close_credit: 0,
    ap_open_debit: 0,
    ap_open_credit: 0,
    ap_period_debit: 0,
    ap_period_credit: 0,
    ap_close_debit: 0,
    ap_close_credit: 0,
  };
}

function normalizeTaxCode(raw) {
  return String(raw || '')
    .trim()
    .replace(/[\s.-]+/g, '')
    .toUpperCase();
}

function normalizePartnerText(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function findOrCreatePartnerInMap(partnerMap, keyCandidates = [], meta = {}) {
  const cleanKeys = keyCandidates.map((k) => String(k || '').trim()).filter(Boolean);
  for (const key of cleanKeys) {
    if (partnerMap[key]) return partnerMap[key];
  }

  const cleanTaxCandidates = [
    normalizeTaxCode(meta.tax_code),
    ...cleanKeys.map((k) => normalizeTaxCode(k)),
  ].filter((t) => t.length >= 9);
  const upperKeys = new Set(cleanKeys.map((k) => k.toUpperCase()));
  const normNameCandidates = new Set(
    [normalizePartnerText(meta.name), ...cleanKeys.map((k) => normalizePartnerText(k))].filter(Boolean)
  );

  // Ưu tiên 1: Khớp theo Mã số thuế (MST) chuẩn hóa — khóa định danh duy nhất liên thông 131/331
  if (cleanTaxCandidates.length > 0) {
    const byTax = Object.values(partnerMap).find((x) => {
      const xTax = normalizeTaxCode(x.tax_code);
      return xTax.length >= 9 && cleanTaxCandidates.includes(xTax);
    });
    if (byTax) return byTax;
  }

  // Ưu tiên 2: Khớp theo partner_id / partner_code (không phân biệt hoa thường)
  const byCodeOrId = Object.values(partnerMap).find((x) => {
    const xId = String(x.partner_id || '').trim().toUpperCase();
    const xCode = String(x.partner_code || '').trim().toUpperCase();
    return (xId && upperKeys.has(xId)) || (xCode && upperKeys.has(xCode));
  });
  if (byCodeOrId) return byCodeOrId;

  // Ưu tiên 3: Khớp theo tên đối tác chuẩn hóa (trường hợp cá nhân không có MST)
  const byName = Object.values(partnerMap).find((x) => {
    const xName = normalizePartnerText(x.name);
    return xName && normNameCandidates.has(xName);
  });
  if (byName) return byName;

  const primaryId = cleanKeys[0] || `unknown-${Object.keys(partnerMap).length + 1}`;
  const created = createEmptyPartnerRecord(primaryId, meta);
  partnerMap[primaryId] = created;
  return created;
}

/**
 * Tính số dư công nợ chi tiết theo từng đối tác (partner_id) trên TK 131 và 331
 * - Hỗ trợ cả 2 cách gọi: positional (fromDate, toDate, openingBalances, journalEntries, partners)
 *   và options object ({ fromDate, toDate, openingBalances, journalEntries, partners }).
 * - Chỉ tính bút toán POSTED.
 * - Nạp số dư đầu kỳ cả 131 (Khách hàng) và 331 (Nhà cung cấp) từ openingBalances.partners / customers / suppliers / vendors.
 * - Ưu tiên đối chiếu theo MST (tax_code) chuẩn hóa để cấn trừ 131/331 chính xác dù mã KH/NCC khác nhau.
 * - Bút toán 131/331 thiếu partner_id được ghi nhận rõ vào missingPartnerEntries (MISSING_PARTNER) thay vì bỏ qua im lặng.
 */
export function computePartnerBalances(
  fromDateOrOpts,
  toDateArg,
  openingBalancesArg = {},
  journalEntriesArg = [],
  partnersArg = []
) {
  let fromDate = fromDateOrOpts;
  let toDate = toDateArg;
  let openingBalances = openingBalancesArg;
  let journalEntries = journalEntriesArg;
  let partners = partnersArg;

  if (fromDateOrOpts && typeof fromDateOrOpts === 'object' && !Array.isArray(fromDateOrOpts)) {
    fromDate = fromDateOrOpts.fromDate;
    toDate = fromDateOrOpts.toDate;
    openingBalances = fromDateOrOpts.openingBalances || {};
    journalEntries = fromDateOrOpts.journalEntries || [];
    partners = fromDateOrOpts.partners || [];
  }

  const normFrom = normalizeDateStr(fromDate);
  const normTo = normalizeDateStr(toDate);
  const entries = Array.isArray(journalEntries) ? journalEntries : [];

  const partnerMap = {};
  const missingPartnerEntries = [];

  (Array.isArray(partners) ? partners : []).forEach((p) => {
    if (!p) return;
    const id = p.partner_id || p.id || p.partner_code || p.customer_code || p.tax_code;
    if (!id) return;
    findOrCreatePartnerInMap(
      partnerMap,
      [p.partner_id, p.id, p.partner_code, p.customer_code, p.tax_code, p.name || p.company_name || p.full_name || p.partner_name],
      {
        partner_code: p.partner_code || p.customer_code || id,
        tax_code: p.tax_code || '',
        name: p.name || p.company_name || p.full_name || p.partner_name || '',
        role: p.role || p.partner_type || '',
        sub_account_131: p.sub_account_131,
      }
    );
  });

  // Nạp số dư khởi tạo chuẩn đa nguồn (openingBalances.partners, customers, suppliers, vendors)
  if (Array.isArray(openingBalances?.customers)) {
    openingBalances.customers.forEach((c) => {
      const p = findOrCreatePartnerInMap(
        partnerMap,
        [c.partner_id, c.customer_code, c.id, c.tax_code, c.company_name || c.name],
        {
          partner_code: c.customer_code || c.id,
          tax_code: c.tax_code,
          name: c.company_name || c.name || c.customer_name,
          role: 'CUSTOMER',
        }
      );
      p.ar_open_debit += Number(c.opening_debit ?? c.opening_debt ?? 0);
      p.ar_open_credit += Number(c.opening_credit ?? 0);
    });
  }

  const supplierOpeningList = [
    ...(Array.isArray(openingBalances?.suppliers) ? openingBalances.suppliers : []),
    ...(Array.isArray(openingBalances?.vendors) ? openingBalances.vendors : []),
  ];
  supplierOpeningList.forEach((s) => {
    const p = findOrCreatePartnerInMap(
      partnerMap,
      [s.partner_id, s.supplier_code, s.vendor_code, s.id, s.tax_code, s.supplier_name || s.name],
      {
        partner_code: s.supplier_code || s.vendor_code || s.id,
        tax_code: s.tax_code,
        name: s.supplier_name || s.name || s.company_name,
        role: 'SUPPLIER',
      }
    );
    p.ap_open_debit += Number(s.opening_debit ?? 0);
    p.ap_open_credit += Number(s.opening_credit ?? s.opening_debt ?? 0);
  });

  if (Array.isArray(openingBalances?.partners)) {
    openingBalances.partners.forEach((row) => {
      if (!row) return;
      const pType = String(row.partner_type || row.role || '').trim().toUpperCase();
      const acc = String(row.account_code || '').trim();
      const p = findOrCreatePartnerInMap(
        partnerMap,
        [row.partner_id, row.partner_code, row.tax_code, row.id, row.partner_name || row.name],
        {
          partner_code: row.partner_code || row.partner_id || row.id,
          tax_code: row.tax_code,
          name: row.partner_name || row.name,
          role: pType,
        }
      );
      const obDr = Number(row.opening_debit ?? 0);
      const obCr = Number(row.opening_credit ?? 0);
      if (acc.startsWith('331') || pType === 'SUPPLIER') {
        p.ap_open_debit += obDr;
        p.ap_open_credit += obCr;
      } else if (acc.startsWith('131') || pType === 'CUSTOMER') {
        p.ar_open_debit += obDr;
        p.ar_open_credit += obCr;
      } else {
        // Đối tác kiêm nhiệm (BOTH: VD Cổ đông / BCC) không ghi rõ TK -> Dư Nợ vào 131, Dư Có vào 331
        p.ar_open_debit += obDr;
        p.ap_open_credit += obCr;
      }
    });
  }

  // Duyệt sổ cái phát sinh (chỉ POSTED)
  entries.forEach((e) => {
    if (!isPostedJournalEntry(e)) return;
    const eDate = normalizeDateStr(e.entry_date || e.date);
    const drAmt = getEntrySideAmount(e, 'debit');
    const crAmt = getEntrySideAmount(e, 'credit');
    if (!drAmt && !crAmt) return;

    const is131Debit =
      e.debit_account === '131' || String(e.debit_account || '').startsWith('131');
    const is131Credit =
      e.credit_account === '131' || String(e.credit_account || '').startsWith('131');
    const is331Debit =
      e.debit_account === '331' || String(e.debit_account || '').startsWith('331');
    const is331Credit =
      e.credit_account === '331' || String(e.credit_account || '').startsWith('331');

    if (!is131Debit && !is131Credit && !is331Debit && !is331Credit) return;

    const drPartnerId = String(
      e.partner_id || e.partner_code || e.customer_id || e.supplier_id || e.from_partner || ''
    ).trim();
    const crPartnerId = String(
      e.partner_credit_id || e.to_partner || e.partner_id || e.partner_code || e.customer_id || e.supplier_id || ''
    ).trim();

    if ((is131Debit || is331Debit) && !drPartnerId) {
      missingPartnerEntries.push({
        id: e.id,
        voucher_no: e.voucher_no || e.id,
        entry_date: eDate,
        side: 'DEBIT',
        account: e.debit_account,
        amount: drAmt,
        warningCode: 'MISSING_PARTNER',
        reason: `Bút toán ${e.voucher_no || e.id} hạch toán Nợ ${e.debit_account} thiếu partner_id`,
      });
    }

    if ((is131Credit || is331Credit) && !crPartnerId) {
      missingPartnerEntries.push({
        id: e.id,
        voucher_no: e.voucher_no || e.id,
        entry_date: eDate,
        side: 'CREDIT',
        account: e.credit_account,
        amount: crAmt,
        warningCode: 'MISSING_PARTNER',
        reason: `Bút toán ${e.voucher_no || e.id} hạch toán Có ${e.credit_account} thiếu partner_id`,
      });
    }

    const entryTax = String(e.partner_tax_code || e.tax_code || '').trim();
    const entryName = String(e.partner_name || '').trim();
    if (eDate < normFrom) {
      if (is131Debit && drPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [drPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || drPartnerId,
        });
        p.ar_open_debit += drAmt;
      }
      if (is131Credit && crPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [crPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || crPartnerId,
        });
        p.ar_open_credit += crAmt;
      }
      if (is331Debit && drPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [drPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || drPartnerId,
          role: 'SUPPLIER',
        });
        p.ap_open_debit += drAmt;
      }
      if (is331Credit && crPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [crPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || crPartnerId,
          role: 'SUPPLIER',
        });
        p.ap_open_credit += crAmt;
      }
    } else if (eDate >= normFrom && eDate <= normTo) {
      if (is131Debit && drPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [drPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || drPartnerId,
        });
        p.ar_period_debit += drAmt;
      }
      if (is131Credit && crPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [crPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || crPartnerId,
        });
        p.ar_period_credit += crAmt;
      }
      if (is331Debit && drPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [drPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || drPartnerId,
          role: 'SUPPLIER',
        });
        p.ap_period_debit += drAmt;
      }
      if (is331Credit && crPartnerId) {
        const p = findOrCreatePartnerInMap(partnerMap, [crPartnerId, entryTax, entryName], {
          tax_code: entryTax,
          name: entryName || crPartnerId,
          role: 'SUPPLIER',
        });
        p.ap_period_credit += crAmt;
      }
    }
  });

  // Tính số dư cuối kỳ theo từng partner
  Object.values(partnerMap).forEach((p) => {
    const totalArDr = p.ar_open_debit + p.ar_period_debit;
    const totalArCr = p.ar_open_credit + p.ar_period_credit;
    if (totalArDr >= totalArCr) {
      p.ar_close_debit = totalArDr - totalArCr;
      p.ar_close_credit = 0;
    } else {
      p.ar_close_debit = 0;
      p.ar_close_credit = totalArCr - totalArDr;
    }
    p.ar_closing_debit = p.ar_close_debit;
    p.ar_closing_credit = p.ar_close_credit;

    const totalApDr = p.ap_open_debit + p.ap_period_debit;
    const totalApCr = p.ap_open_credit + p.ap_period_credit;
    if (totalApCr >= totalApDr) {
      p.ap_close_credit = totalApCr - totalApDr;
      p.ap_close_debit = 0;
    } else {
      p.ap_close_credit = 0;
      p.ap_close_debit = totalApDr - totalApCr;
    }
    p.ap_closing_debit = p.ap_close_debit;
    p.ap_closing_credit = p.ap_close_credit;
  });

  // Gắn cảnh báo thiếu partner_id và alias rows (non-enumerable để Object.values(partnerMap) giữ nguyên mảng đối tác)
  Object.defineProperty(partnerMap, 'rows', {
    value: Object.values(partnerMap),
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(partnerMap, 'missingPartnerEntries', {
    value: missingPartnerEntries,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(partnerMap, 'missingPartnerWarnings', {
    value: missingPartnerEntries,
    enumerable: false,
    configurable: true,
  });

  return partnerMap;
}

/**
 * Tách chuẩn tài khoản lưỡng tính (131, 331, 3334) cho Báo cáo tình hình tài chính B01-DN (TT 99/2025/TT-BTC)
 * - 131: Tổng Dư Nợ -> Mã 131 (Tài sản); Tổng Dư Có -> Mã 312 (Nguồn vốn)
 * - 331: Tổng Dư Có -> Mã 311 (Nguồn vốn); Tổng Dư Nợ -> Mã 132 (Tài sản)
 * - 3334 / 333: Dư Nợ -> Mã 153 (Tài sản); Dư Có -> Mã 313 (Nguồn vốn)
 */
export function computeB01BifurcatedBalances(
  fromDate,
  toDate,
  openingBalances = {},
  journalEntries = [],
  partners = []
) {
  const partnerMap = computePartnerBalances(fromDate, toDate, openingBalances, journalEntries, partners);

  let assetCode131 = 0;
  let liabilityCode312 = 0;

  let liabilityCode311 = 0;
  let assetCode132 = 0;

  Object.values(partnerMap).forEach((p) => {
    assetCode131 += p.ar_close_debit;
    liabilityCode312 += p.ar_close_credit;

    liabilityCode311 += p.ap_close_credit;
    assetCode132 += p.ap_close_debit;
  });

  const posBalance = computeAccountBalance('131-POS', fromDate, toDate, openingBalances, journalEntries);
  const posPartner = Object.values(partnerMap).find((p) => p.partner_code === 'POS-BANK' || p.sub_account_131 === '131-POS');
  const posPartnerDebit = posPartner ? posPartner.ar_close_debit : 0;
  const posPartnerCredit = posPartner ? posPartner.ar_close_credit : 0;
  const unmappedPosDebit = Math.max(0, (posBalance?.closeDebit || 0) - posPartnerDebit);
  const unmappedPosCredit = Math.max(0, (posBalance?.closeCredit || 0) - posPartnerCredit);
  assetCode131 += unmappedPosDebit;
  liabilityCode312 += unmappedPosCredit;

  const klBalance = computeAccountBalance('131-KL', fromDate, toDate, openingBalances, journalEntries);
  const klPartner = Object.values(partnerMap).find((p) => p.partner_code === 'KH-LE' || p.sub_account_131 === '131-KL');
  const klPartnerDebit = klPartner ? klPartner.ar_close_debit : 0;
  const klPartnerCredit = klPartner ? klPartner.ar_close_credit : 0;
  const unmappedKlDebit = Math.max(0, (klBalance?.closeDebit || 0) - klPartnerDebit);
  const unmappedKlCredit = Math.max(0, (klBalance?.closeCredit || 0) - klPartnerCredit);
  assetCode131 += unmappedKlDebit;
  liabilityCode312 += unmappedKlCredit;

  const tax3334 = computeAccountBalance('3334', fromDate, toDate, openingBalances, journalEntries);
  const tax333 = computeAccountBalance('333', fromDate, toDate, openingBalances, journalEntries);

  let assetCode153 = 0;
  let liabilityCode313 = 0;

  if (tax333.closeDebit > 0) {
    assetCode153 += tax333.closeDebit;
  }
  if (tax333.closeCredit > 0) {
    liabilityCode313 += tax333.closeCredit;
  }

  return {
    assetCode131,
    assetCode132,
    liabilityCode311,
    liabilityCode312,
    assetCode153,
    liabilityCode313,
    tax3334,
    missingPartnerEntries: partnerMap.missingPartnerEntries || [],
  };
}
