/**
 * appSafetyGuards.js - Tập hợp các hàm bảo vệ dữ liệu thuần JS (không giả lập giá trị, Fail-closed trạm & kiểm tra in ấn)
 */

import { parseVnDateToYmd } from './ledgerGuards.js';

/**
 * 4.7: Fail-closed hoàn toàn cho STATION_MGR khi thiếu trạm phụ trách hoặc allowed_station_ids
 */
export function getAllowedStations(currentUser, stationsList = []) {
  if (!Array.isArray(stationsList) || stationsList.length === 0) return [];
  if (!currentUser) return [];

  const role = String(currentUser.role_code || currentUser.role || '').toUpperCase();
  if (role === 'STATION_MGR' || role === 'SALES') {
    const allowedArr = Array.isArray(currentUser.allowed_station_ids)
      ? currentUser.allowed_station_ids.filter((x) => x !== null && x !== undefined && String(x).trim() !== '' && String(x).toUpperCase() !== 'ALL')
      : [];
    const singleAssigned = currentUser.assigned_station_id || currentUser.station_code || currentUser.station_id;
    const hasValidSingle =
      singleAssigned !== null &&
      singleAssigned !== undefined &&
      String(singleAssigned).trim() !== '' &&
      String(singleAssigned).toUpperCase() !== 'ALL';

    if (allowedArr.length === 0 && !hasValidSingle) {
      return [];
    }

    const targets = allowedArr.length > 0 ? allowedArr : [singleAssigned];
    return stationsList.filter((s) =>
      targets.some(
        (t) =>
          s.code === t ||
          s.station_code === t ||
          String(s.id) === String(t) ||
          String(s.station_id) === String(t)
      )
    );
  }

  return stationsList;
}

/**
 * 4.7: Lọc dữ liệu theo phạm vi trạm Fail-closed
 */
export function filterByStationScope(records, currentUser, selectedStationFilter = 'ALL') {
  if (!Array.isArray(records)) return [];
  if (!currentUser) return [];

  const role = String(currentUser.role_code || currentUser.role || '').toUpperCase();
  let targetTargets = null;

  if (role === 'STATION_MGR' || role === 'SALES') {
    const allowedArr = Array.isArray(currentUser.allowed_station_ids)
      ? currentUser.allowed_station_ids.filter((x) => x !== null && x !== undefined && String(x).trim() !== '' && String(x).toUpperCase() !== 'ALL')
      : [];
    const singleAssigned = currentUser.assigned_station_id || currentUser.station_code || currentUser.station_id;
    const hasValidSingle =
      singleAssigned !== null &&
      singleAssigned !== undefined &&
      String(singleAssigned).trim() !== '' &&
      String(singleAssigned).toUpperCase() !== 'ALL';

    if (allowedArr.length === 0 && !hasValidSingle) {
      return [];
    }
    targetTargets = allowedArr.length > 0 ? allowedArr : [singleAssigned];
  } else if (selectedStationFilter && selectedStationFilter !== 'ALL') {
    targetTargets = [selectedStationFilter];
  }

  if (!targetTargets) return records;

  return records.filter((r) => {
    if (!r) return false;
    const rStationId = r.station_id;
    const rStationCode = r.station_code || r.code;
    return targetTargets.some((tf) => {
      const tfStr = String(tf).trim();
      return (
        String(rStationId) === tfStr ||
        rStationCode === tfStr ||
        (tfStr === 'HSP-CH01' && String(rStationId) === '1') ||
        (tfStr === 'HSP-CH02' && String(rStationId) === '2') ||
        (tfStr === 'HSP-CH03' && String(rStationId) === '3') ||
        (tfStr === 'HSP-CH04' && String(rStationId) === '4') ||
        (tfStr === '1' && rStationCode === 'HSP-CH01') ||
        (tfStr === '2' && rStationCode === 'HSP-CH02') ||
        (tfStr === '3' && rStationCode === 'HSP-CH03') ||
        (tfStr === '4' && rStationCode === 'HSP-CH04')
      );
    });
  });
}

/**
 * 6.4: Chuẩn hóa trạng thái ghi sổ (doc_status) — tách bạch hoàn toàn khỏi trạng thái nộp tiền (cash_deposit_status).
 * Khi thiếu doc_status & thiếu is_posted === true -> mặc định 'DRAFT' (cấm tự gán 'POSTED').
 */
export function getDocStatus(item, type = 'shift') {
  if (item?.doc_status) return item.doc_status;
  const t = String(type || '').toLowerCase();
  if (t === 'request' || t === 'requests') {
    if (item?.status === 'APPROVED') return 'POSTED';
    if (item?.status === 'PENDING' || item?.status === 'CHECKED') return 'PENDING';
    return 'DRAFT';
  }
  if (t === 'journal' || t === 'manual_journals') {
    return item?.is_posted === true ? 'POSTED' : 'DRAFT';
  }
  if (t === 'shift' || t === 'shifts') {
    return item?.is_posted === true ? 'POSTED' : 'DRAFT';
  }
  return 'DRAFT';
}

/**
 * 4.1: Không dùng số dư tiền giả (80434777 / 13240570000) khi thiếu dữ liệu sổ cái
 */
export function computeCashflowStartingCash(unifiedCashflow) {
  const has111 = Boolean(
    unifiedCashflow &&
      unifiedCashflow.balance111 !== undefined &&
      unifiedCashflow.balance111 !== null &&
      Number.isFinite(Number(unifiedCashflow.balance111))
  );
  const has112 = Boolean(
    unifiedCashflow &&
      unifiedCashflow.balance112 !== undefined &&
      unifiedCashflow.balance112 !== null &&
      Number.isFinite(Number(unifiedCashflow.balance112))
  );

  const balance111 = has111 ? Number(unifiedCashflow.balance111) : null;
  const balance112 = has112 ? Number(unifiedCashflow.balance112) : null;

  return {
    hasData: has111 && has112,
    balance111,
    balance112,
    startingCash: has111 || has112 ? Number(balance111 || 0) + Number(balance112 || 0) : null,
    label111: has111 ? `${balance111.toLocaleString('vi-VN')} ₫` : 'Chưa có dữ liệu',
    label112: has112 ? `${balance112.toLocaleString('vi-VN')} ₫` : 'Chưa có dữ liệu',
  };
}

/**
 * 4.3: Chặn lưu bảng giá nếu thiếu giá cũ hoặc giá mới (cấm mặc định 19100)
 */
export function validatePriceAdjustmentItems(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, errorCode: 'MISSING_PRICE_ITEMS', message: 'Bảng điều chỉnh giá chưa có mặt hàng nào!' };
  }
  for (const it of items) {
    const z1Old = Number(it?.zone1_old);
    const z1New = Number(it?.zone1_new);
    const z2Old = Number(it?.zone2_old);
    const z2New = Number(it?.zone2_new);
    if (!Number.isFinite(z1Old) || z1Old <= 0 || !Number.isFinite(z1New) || z1New <= 0 || !Number.isFinite(z2Old) || z2Old <= 0 || !Number.isFinite(z2New) || z2New <= 0) {
      return {
        valid: false,
        errorCode: 'MISSING_FUEL_PRICE',
        message: `Mặt hàng "${it?.item_name || it?.item_code || 'Xăng dầu'}" thiếu giá cũ hoặc giá mới hợp lệ (> 0). Không tự điền giá mặc định!`,
      };
    }
  }
  return { valid: true };
}

/**
 * 4.4: Phân tích thời điểm nhập hàng không tự gán 16000 lít khi thiếu sản lượng
 */
export function computeOrderTimingAnalysis({
  orderVolume,
  bestQuote = {},
  currentForecast = {},
  postThursdayDiscount = 0,
} = {}) {
  const vol = Number(orderVolume);
  if (!Number.isFinite(vol) || vol <= 0) {
    return {
      hasVolume: false,
      vol: null,
      statusLabel: 'Chưa có sản lượng',
      todayNetMarginPerLiter: Number(bestQuote?.net_discount || 0),
      expectedRetailDelta: Number(currentForecast?.predicted_delta || 0),
      postThuNetMarginPerLiter: 0,
      option1TotalProfit: null,
      option2TotalProfit: null,
      profitAdvantage: null,
      shouldBuyNow: null,
    };
  }

  const todayNetMarginPerLiter = Number(bestQuote?.net_discount || 0);
  const expectedRetailDelta = Number(currentForecast?.predicted_delta || 0);
  const postThuNetMarginPerLiter =
    Number(postThursdayDiscount || 0) - Number(bestQuote?.freight_per_liter || 0);

  const option1TotalProfit = vol * (todayNetMarginPerLiter + expectedRetailDelta);
  const option2TotalProfit = vol * postThuNetMarginPerLiter;
  const profitAdvantage = option1TotalProfit - option2TotalProfit;

  return {
    hasVolume: true,
    vol,
    statusLabel: null,
    todayNetMarginPerLiter,
    expectedRetailDelta,
    postThuNetMarginPerLiter,
    option1TotalProfit,
    option2TotalProfit,
    profitAdvantage,
    shouldBuyNow: profitAdvantage >= 0,
  };
}

/**
 * 4.6 (K6): Tra cứu giảm trừ gia cảnh TNCN có effective_from & người phê duyệt (không hardcode 15.5tr/6.2tr)
 */
export function resolveEffectivePitDeductions({ systemConfig = {}, targetDate } = {}) {
  const ymd = parseVnDateToYmd(targetDate);
  if (!ymd) {
    return { ok: false, errorCode: 'MISSING_EFFECTIVE_DATE', message: 'Thiếu ngày tính lương để tra cứu giảm trừ gia cảnh!' };
  }
  const versions = Array.isArray(systemConfig?.payrollConfig?.pitDeductionVersions)
    ? systemConfig.payrollConfig.pitDeductionVersions
    : [];
  const sorted = [...versions].sort((a, b) => String(a.effective_from || '').localeCompare(String(b.effective_from || '')));
  let matched = null;
  for (const v of sorted) {
    const from = parseVnDateToYmd(v.effective_from);
    const to = v.effective_to ? parseVnDateToYmd(v.effective_to) : '';
    if (from && from <= ymd && (!to || ymd <= to)) matched = v;
  }
  if (matched && Number(matched.personal) > 0 && Number(matched.dependent) >= 0) {
    return {
      ok: true,
      personal: Number(matched.personal),
      dependent: Number(matched.dependent),
      effective_from: matched.effective_from,
      approved_by: matched.approved_by || '',
    };
  }

  // Fallback sang pitDeductionsByYear đúng năm nếu có khai báo hợp lệ
  const yearKey = ymd.slice(0, 4);
  const byYear = systemConfig?.payrollConfig?.pitDeductionsByYear?.[yearKey];
  if (byYear && Number(byYear.personal) > 0 && Number(byYear.dependent) >= 0) {
    return {
      ok: true,
      personal: Number(byYear.personal),
      dependent: Number(byYear.dependent),
      effective_from: `${yearKey}-01-01`,
      approved_by: byYear.approved_by || '',
    };
  }

  return {
    ok: false,
    errorCode: 'MISSING_PIT_DEDUCTION_CONFIG',
    message: `Chưa cấu hình mức giảm trừ gia cảnh TNCN có hiệu lực cho ngày ${ymd}!`,
  };
}

/**
 * 4.6 (K6): Tra cứu thuế BVMT (đ/L) theo effective_from (không fallback cứng 1000)
 */
export function resolveEffectiveEnvTaxRates({ systemConfig = {}, fuelCode = '', targetDate } = {}) {
  const ymd = parseVnDateToYmd(targetDate);
  if (!ymd) {
    return { ok: false, errorCode: 'MISSING_EFFECTIVE_DATE', message: 'Thiếu ngày hiệu lực để tra cứu thuế BVMT!' };
  }
  const versions = Array.isArray(systemConfig?.accountingTax?.envTaxRateVersions)
    ? systemConfig.accountingTax.envTaxRateVersions
    : [];
  if (versions.length > 0) {
    const sorted = [...versions].sort((a, b) => String(a.effective_from || '').localeCompare(String(b.effective_from || '')));
    let matched = null;
    for (const v of sorted) {
      const from = parseVnDateToYmd(v.effective_from);
      const to = v.effective_to ? parseVnDateToYmd(v.effective_to) : '';
      if (from && from <= ymd && (!to || ymd <= to)) matched = v;
    }
    if (matched?.rates && matched.rates[fuelCode] !== undefined) {
      return {
        ok: true,
        rate: Number(matched.rates[fuelCode]),
        effective_from: matched.effective_from,
        approved_by: matched.approved_by || '',
      };
    }
  }
  const directRate = systemConfig?.accountingTax?.envTaxRates?.[fuelCode];
  if (directRate !== undefined && directRate !== null) {
    return {
      ok: true,
      rate: Number(directRate),
      effective_from: systemConfig?.accountingTax?.envTaxEffectiveFrom || '',
      approved_by: systemConfig?.accountingTax?.envTaxApprovedBy || '',
    };
  }
  return {
    ok: false,
    errorCode: 'MISSING_BVMT_CONFIG',
    message: `Chưa cấu hình thuế BVMT cho mặt hàng ${fuelCode} tại ngày ${ymd}!`,
  };
}

/**
 * 6.8 & 6.9: Kiểm tra đủ pháp nhân công ty (tên + MST) & định khoản Nợ/Có trước khi xem trước hoặc in chứng từ
 */
export function validatePrintDocumentReadiness({
  companyLegal = {},
  debitAccount = '',
  creditAccount = '',
  requireAccounts = true,
} = {}) {
  const errors = [];
  const companyName = String(companyLegal?.companyName || companyLegal?.name || '').trim();
  const taxCode = String(companyLegal?.taxCode || '').trim();

  if (!companyName) errors.push('Thiếu Tên pháp nhân công ty trong Cài đặt');
  if (!taxCode) errors.push('Thiếu Mã số thuế công ty trong Cài đặt');

  if (requireAccounts) {
    if (!String(debitAccount || '').trim()) errors.push('Thiếu Tài khoản Nợ');
    if (!String(creditAccount || '').trim()) errors.push('Thiếu Tài khoản Có');
  }

  return {
    allowed: errors.length === 0,
    errors,
    message: errors.length > 0 ? `Chặn xem trước / In chứng từ: ${errors.join('; ')}.` : null,
  };
}

/**
 * 1B (NOTE 5): Tính công nợ phải trả NCC (331) & OpEx 14 ngày từ sổ cái / hóa đơn thực tế, KHÔNG dùng hằng số giả 1.25 tỷ / 180M.
 * Nếu chưa có dữ liệu 331 / 64x trả null để hiển thị "Chưa có dữ liệu".
 */
export function computeForecastOutflowFromLedger({
  purchaseInvoices = [],
  allJournalEntries = [],
  openingBalances = {},
  bankLoans = [],
  calculateLoanInterest = null,
  totalAvailableResources = 0,
  startingCash = 0,
  avgDailyRetailRev = 0,
  expectedB2BCollections14Days = 0,
  baseDate = new Date(),
  toDateString = (d) => d.toISOString().slice(0, 10),
} = {}) {
  const safeInvoices = Array.isArray(purchaseInvoices) ? purchaseInvoices : [];
  const safeJournals = Array.isArray(allJournalEntries) ? allJournalEntries : [];
  const safeBankLoans = Array.isArray(bankLoans) ? bankLoans : [];

  // 1. Tính phải trả nhà cung cấp 331 thực tế
  let supplierPayables14Days = null;
  if (safeInvoices.length > 0) {
    const unpaidSum = safeInvoices.reduce((sum, inv) => {
      if (!inv || inv.payment_status === 'PAID') return sum;
      const rem =
        inv.remaining_debt !== undefined && inv.remaining_debt !== null
          ? Number(inv.remaining_debt)
          : Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0));
      return sum + (Number.isFinite(rem) ? Math.max(0, rem) : 0);
    }, 0);
    supplierPayables14Days = Math.round(unpaidSum);
  } else {
    const has331Opening =
      openingBalances &&
      (openingBalances['331'] !== undefined ||
        openingBalances['331_credit'] !== undefined ||
        openingBalances['331_debit'] !== undefined);
    const has331Journal = safeJournals.some(
      (j) =>
        String(j?.debit_account || '').startsWith('331') ||
        String(j?.credit_account || '').startsWith('331')
    );
    if (has331Opening || has331Journal) {
      const openCredit = Number(openingBalances?.['331_credit'] ?? openingBalances?.['331'] ?? 0);
      const openDebit = Number(openingBalances?.['331_debit'] ?? 0);
      let netCredit = openCredit - openDebit;
      safeJournals.forEach((j) => {
        if (String(j?.credit_account || '').startsWith('331')) netCredit += Number(j.amount || 0);
        if (String(j?.debit_account || '').startsWith('331')) netCredit -= Number(j.amount || 0);
      });
      supplierPayables14Days = Math.max(0, Math.round(netCredit));
    }
  }

  // 2. Chi phí vận hành 641/642 thực tế từ sổ cái (chia bình quân kỳ 30 ngày * 14 ngày)
  const opExEntries = safeJournals.filter(
    (j) =>
      String(j?.debit_account || '').startsWith('641') ||
      String(j?.debit_account || '').startsWith('642')
  );
  const fixedOpEx14Days =
    opExEntries.length > 0
      ? Math.round((opExEntries.reduce((s, j) => s + Number(j.amount || 0), 0) / 30) * 14)
      : null;

  // 3. Khoản vay đáo hạn trong 14 ngày tới
  const endHorizon = new Date(baseDate);
  endHorizon.setDate(baseDate.getDate() + 14);
  const startYmd = toDateString(baseDate);
  const endYmd = toDateString(endHorizon);

  const maturingLoans14Days = safeBankLoans.filter((l) => {
    if (!l || l.status !== 'ACTIVE' || !l.due_date) return false;
    const dueYmd = parseVnDateToYmd(l.due_date);
    return Boolean(dueYmd && dueYmd >= startYmd && dueYmd <= endYmd);
  });

  const maturingLoanPrincipal = maturingLoans14Days.reduce(
    (sum, l) => sum + Number(l?.principal_amount || 0),
    0
  );
  const maturingLoanInterest = maturingLoans14Days.reduce(
    (sum, l) =>
      sum +
      (typeof calculateLoanInterest === 'function'
        ? calculateLoanInterest(l.principal_amount, l.interest_rate_yearly, l.disbursement_date, l.due_date)
        : 0),
    0
  );
  const totalLoanRepayments = maturingLoanPrincipal + maturingLoanInterest;
  const totalOutflow14Days =
    totalLoanRepayments + Number(supplierPayables14Days || 0) + Number(fixedOpEx14Days || 0);
  const netCashPosition = Number(totalAvailableResources || 0) - totalOutflow14Days;
  const isLiquiditySafe = netCashPosition >= 2000000000;

  // Lịch trình chi tiết 14 ngày (chỉ dùng dữ liệu thật, không chèn 420M / 90M cứng)
  const dailySchedule = [];
  let runningBalance = Number(startingCash || 0);
  const perDaySupplierPayable = supplierPayables14Days !== null ? Math.round(supplierPayables14Days / 14) : 0;
  const perDayOpEx = fixedOpEx14Days !== null ? Math.round(fixedOpEx14Days / 14) : 0;

  for (let day = 1; day <= 14; day++) {
    const d = new Date(baseDate);
    d.setDate(baseDate.getDate() + day);
    const dateStr = toDateString(d);
    const dayName = `Ngày ${day} (${d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' })})`;

    const dayRetailIn = Math.round(Number(avgDailyRetailRev || 0));
    const dayB2BIn = day % 4 === 0 ? Math.round(Number(expectedB2BCollections14Days || 0) / 3.5) : 0;
    const totalDayIn = dayRetailIn + dayB2BIn;

    const dueOnThisDay = safeBankLoans.filter(
      (l) => l?.status === 'ACTIVE' && parseVnDateToYmd(l?.due_date) === parseVnDateToYmd(dateStr)
    );
    const dayLoanOut = dueOnThisDay.reduce(
      (sum, l) =>
        sum +
        Number(l?.principal_amount || 0) +
        (typeof calculateLoanInterest === 'function'
          ? calculateLoanInterest(l.principal_amount, l.interest_rate_yearly, l.disbursement_date, l.due_date)
          : 0),
      0
    );
    const daySupplierOut = perDaySupplierPayable;
    const dayOpExOut = perDayOpEx;

    const totalDayOut = dayLoanOut + daySupplierOut + dayOpExOut;
    const opening = runningBalance;
    runningBalance = opening + totalDayIn - totalDayOut;

    dailySchedule.push({
      day,
      dateStr,
      dayName,
      opening,
      inflow: totalDayIn,
      outflow: totalDayOut,
      closing: runningBalance,
      loanDueCount: dueOnThisDay.length,
      dueLoans: dueOnThisDay,
      hasTankerPayment: daySupplierOut > 0,
      isWarning: runningBalance < 1500000000,
    });
  }

  return {
    supplierPayables14Days,
    fixedOpEx14Days,
    maturingLoans14Days,
    maturingLoanPrincipal,
    maturingLoanInterest,
    totalLoanRepayments,
    totalOutflow14Days,
    netCashPosition,
    isLiquiditySafe,
    dailySchedule,
  };
}

/**
 * 1C (NOTE 5): Sinh số hiệu Quyết định TT99 động theo mã viết tắt doanh nghiệp trong systemConfig.companyLegal.
 * Nếu thiếu tên / mã viết tắt / MST -> valid: false (chặn in).
 */
export function buildTt99DecisionCode(companyLegal = {}, targetYear = new Date().getFullYear()) {
  const companyName = String(companyLegal?.companyName || companyLegal?.name || '').trim();
  const taxCode = String(companyLegal?.taxCode || '').trim();
  const rawShortCode = String(companyLegal?.shortCode || '').trim();

  let shortCode = rawShortCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!shortCode && companyLegal?.shortName) {
    const words = String(companyLegal.shortName)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    shortCode = words.map((w) => w[0].toUpperCase()).join('').replace(/[^A-Z0-9]/g, '');
  }

  const yr = String(targetYear || new Date().getFullYear()).slice(0, 4);
  if (!companyName || !taxCode || !shortCode) {
    return {
      valid: false,
      decisionNo: null,
      shortCode: shortCode || null,
      message: 'Thiếu Tên công ty, MST hoặc Mã viết tắt doanh nghiệp trong Cài đặt để phát hành số Quyết định TT99.',
    };
  }

  return {
    valid: true,
    decisionNo: `01/${yr}/QĐ-${shortCode}`,
    shortCode,
    year: yr,
    message: null,
  };
}
