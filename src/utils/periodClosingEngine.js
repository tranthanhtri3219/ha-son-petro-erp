/**
 * periodClosingEngine.js - Engine Khấu trừ Thuế GTGT Đầu vào & Kết chuyển Cuối kỳ / Thuế TNDN (2.11, 2.17, K1, K3, K4, K5)
 */

import { isValidTaxCodeFormat } from './xmlInvoiceParser.js';
import {
  resolveEffectiveCitRate,
  normalizeTaxLossCarryforwards,
  applyTaxLossCarryforwardFIFO,
  recordAnnualTaxLoss,
} from './tt99ComplianceEngine.js';
import { getLastDayOfMonth } from './vnDate.js';
import { checkPeriodLockedStrict, validateRequiredMonthKey } from './ledgerGuards.js';

/**
 * 2.11: Kiểm tra chặt điều kiện ghi sổ hóa đơn mua vào (cấm mặc định vat_deductible = true & debit_account = '1561')
 */
export function validatePurchaseInvoiceForPosting({
  inv,
  nonCashPaymentThreshold = 5000000,
  lockDate = '',
} = {}) {
  if (!inv) {
    return { success: false, errorCode: 'NOT_FOUND', message: 'Không tìm thấy hóa đơn!' };
  }
  if (inv.doc_status === 'POSTED') {
    return { success: false, errorCode: 'ALREADY_POSTED', message: 'Hóa đơn này đã được ghi sổ TT99 trước đó!' };
  }
  if (checkPeriodLockedStrict(inv.invoice_date, lockDate)) {
    return {
      success: false,
      errorCode: 'PERIOD_LOCKED',
      message: `Kỳ kế toán ngày ${inv.invoice_date || '(trống)'} đã bị khóa sổ. Không thể ghi sổ hóa đơn này!`,
    };
  }
  if (typeof inv.vat_deductible !== 'boolean') {
    return {
      success: false,
      errorCode: 'MISSING_VAT_DEDUCTIBLE_FLAG',
      message: 'Bắt buộc khai báo rõ thuộc tính boolean vat_deductible (true/false) trước khi ghi sổ hóa đơn mua vào!',
    };
  }
  if (!inv.debit_account || String(inv.debit_account).trim() === '') {
    return {
      success: false,
      errorCode: 'MISSING_DEBIT_ACCOUNT',
      message: 'Bắt buộc khai báo rõ tài khoản Nợ (debit_account) hợp lệ — không tự mặc định 1561!',
    };
  }

  const totalAmt = Number(inv.total_amount ?? (Number(inv.pre_tax_amount || 0) + Number(inv.vat_amount || 0)));
  const vatAmt = Number(inv.vat_amount || 0);
  const paymentAcc = String(inv.payment_account || '').trim();
  const payStatus = String(inv.payment_status || '').trim().toUpperCase();
  const isCashPayment =
    payStatus.startsWith('PAID_CASH') || paymentAcc === '1111' || paymentAcc.startsWith('1111');

  if (inv.vat_deductible === true && vatAmt > 0) {
    if (!isValidTaxCodeFormat(inv.seller_tax_code)) {
      return {
        success: false,
        errorCode: 'INVALID_SELLER_TAX_CODE',
        message: 'Không đủ điều kiện khấu trừ 1331: Hóa đơn thiếu hoặc sai định dạng MST người bán (10 hoặc 13 số)!',
      };
    }
    if (totalAmt >= Number(nonCashPaymentThreshold || 5000000) && isCashPayment) {
      return {
        success: false,
        errorCode: 'CASH_OVER_THRESHOLD_NO_VAT_DEDUCTION',
        message: `Không đủ điều kiện khấu trừ 1331: Hóa đơn >= ${Number(nonCashPaymentThreshold || 5000000).toLocaleString('vi-VN')} ₫ thanh toán bằng tiền mặt!`,
      };
    }
  }

  return { success: true };
}

/**
 * 2.17: Lập kế hoạch Kết chuyển Cuối kỳ & Thuế TNDN theo K1, K3, K4, K5
 * - Không suy đoán B4 từ chữ "phạt"/"không hóa đơn" -> chỉ dùng e.tax_non_deductible === true.
 * - Thuế suất bậc thang K3 (<=3 tỷ: 15%, <=50 tỷ: 17%, >50 tỷ: 20%, liên kết -> 20%) + K5 BCC.
 * - Chuyển lỗ FIFO tối đa 5 năm liên tục (K4).
 * - Append-only chứng từ kết chuyển (nếu kỳ đã kết chuyển -> lập chứng từ điều chỉnh KC-YYYYMM-ADJ-n, không filter xóa cũ).
 */
export function computePeriodClosingPlan({
  periodKey,
  allEntries = [],
  systemConfig = {},
  citRateInput = null,
  stations = [],
  lockDate = '',
  stationScope = null,
} = {}) {
  const validPeriod = validateRequiredMonthKey(periodKey);
  if (!validPeriod) {
    return {
      success: false,
      errorCode: 'MISSING_PERIOD_MONTH',
      message: 'Bắt buộc truyền kỳ kết chuyển hợp lệ (YYYY-MM) — không dùng kỳ mặc định!',
    };
  }

  const lastDay = getLastDayOfMonth(validPeriod);
  if (checkPeriodLockedStrict(lastDay, lockDate)) {
    return {
      success: false,
      errorCode: 'PERIOD_LOCKED',
      message: `Kỳ kế toán ${validPeriod} (đến ngày ${lastDay}) đã bị khóa sổ. Không thể chạy kết chuyển!`,
    };
  }

  const basePrefix = `KC-${validPeriod.replace('-', '')}`;
  const safeAll = Array.isArray(allEntries) ? allEntries : [];
  const activeEntries = safeAll.filter((e) => {
    if (!e || e.is_cancelled) return false;
    const st = String(e.doc_status || 'POSTED').trim().toUpperCase();
    if (st !== 'POSTED') return false;
    if (stationScope && e.station_code !== stationScope) return false;
    return true;
  });

  const existingClosingsInPeriod = activeEntries.filter((e) =>
    String(e.voucher_no || '').startsWith(basePrefix)
  );
  const isRerun = existingClosingsInPeriod.length > 0;
  let adjSeq = 0;
  existingClosingsInPeriod.forEach((e) => {
    const m = String(e.voucher_no || '').match(new RegExp(`^${basePrefix}-ADJ-(\\d+)`));
    if (m) {
      adjSeq = Math.max(adjSeq, Number(m[1]));
    }
  });
  const effectivePrefix = isRerun ? `${basePrefix}-ADJ-${adjSeq + 1}` : basePrefix;

  const monthEntries = activeEntries.filter(
    (e) =>
      (e.entry_date || '').startsWith(validPeriod) &&
      e.debit_account !== '911' &&
      e.credit_account !== '911' &&
      !String(e.voucher_no || '').startsWith('KC-')
  );

  const rev511 = monthEntries
    .filter((e) => e.credit_account === '5111' || e.credit_account === '511')
    .reduce((s, e) => s + Number(e.amount || 0), 0);
  const discount5211 = monthEntries
    .filter((e) => e.debit_account === '5211' || String(e.debit_account || '').startsWith('521'))
    .reduce((s, e) => s + Number(e.amount || 0), 0);
  const netRev511 = Math.max(0, rev511 - discount5211);
  const rev515 = monthEntries.filter((e) => e.credit_account === '515').reduce((s, e) => s + Number(e.amount || 0), 0);
  const rev711 = monthEntries.filter((e) => e.credit_account === '711').reduce((s, e) => s + Number(e.amount || 0), 0);
  const totalRevenue = netRev511 + rev515 + rev711;

  const exp632 = monthEntries.filter((e) => e.debit_account === '632').reduce((s, e) => s + Number(e.amount || 0), 0);
  const exp641 = monthEntries.filter((e) => e.debit_account === '641').reduce((s, e) => s + Number(e.amount || 0), 0);
  const exp642 = monthEntries.filter((e) => e.debit_account === '642').reduce((s, e) => s + Number(e.amount || 0), 0);
  const exp635 = monthEntries.filter((e) => e.debit_account === '635' || String(e.debit_account || '').startsWith('635')).reduce((s, e) => s + Number(e.amount || 0), 0);
  const exp811 = monthEntries.filter((e) => e.debit_account === '811' || String(e.debit_account || '').startsWith('811')).reduce((s, e) => s + Number(e.amount || 0), 0);
  const totalExpense = exp632 + exp641 + exp642 + exp635 + exp811;

  const accountingProfit = totalRevenue - totalExpense;

  // [B4] CHỈ dựa trên cờ boolean tax_non_deductible === true (cấm dò chữ 'phạt' / 'không hóa đơn')
  const b4Entries = monthEntries.filter((e) => e.tax_non_deductible === true);
  const b4Amount = b4Entries.reduce((s, e) => s + Number(e.amount || 0), 0);

  // Lũy kế YTD
  const fiscalYear = validPeriod.split('-')[0];
  const fiscalYearNum = Number(fiscalYear);
  const yearEntries = activeEntries.filter(
    (e) =>
      (e.entry_date || '').startsWith(fiscalYear) &&
      (e.entry_date || '').slice(0, 7) <= validPeriod &&
      e.debit_account !== '911' &&
      e.credit_account !== '911' &&
      !String(e.voucher_no || '').startsWith('KC-')
  );

  const ytdRev511 = yearEntries.filter((e) => e.credit_account === '5111' || e.credit_account === '511').reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdDisc5211 = yearEntries.filter((e) => e.debit_account === '5211' || String(e.debit_account || '').startsWith('521')).reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdNetRev511 = Math.max(0, ytdRev511 - ytdDisc5211);
  const ytdRev515 = yearEntries.filter((e) => e.credit_account === '515').reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdRev711 = yearEntries.filter((e) => e.credit_account === '711').reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdTotalRev = ytdNetRev511 + ytdRev515 + ytdRev711;

  const ytdExp632 = yearEntries.filter((e) => e.debit_account === '632').reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdExp641 = yearEntries.filter((e) => e.debit_account === '641').reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdExp642 = yearEntries.filter((e) => e.debit_account === '642').reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdExp635 = yearEntries.filter((e) => e.debit_account === '635' || String(e.debit_account || '').startsWith('635')).reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdExp811 = yearEntries.filter((e) => e.debit_account === '811' || String(e.debit_account || '').startsWith('811')).reduce((s, e) => s + Number(e.amount || 0), 0);
  const ytdTotalExp = ytdExp632 + ytdExp641 + ytdExp642 + ytdExp635 + ytdExp811;

  const lnttYtd = ytdTotalRev - ytdTotalExp;
  const ytdB4Entries = yearEntries.filter((e) => e.tax_non_deductible === true);
  const b4Ytd = ytdB4Entries.reduce((s, e) => s + Number(e.amount || 0), 0);

  // K4: Chuyển lỗ 5 năm liên tục FIFO (tự loại lỗ quá hạn > year + 5)
  const rawLosses = normalizeTaxLossCarryforwards(systemConfig);
  const preLossProfit = lnttYtd + b4Ytd;
  let lossFifo = applyTaxLossCarryforwardFIFO({
    losses: rawLosses,
    currentYear: fiscalYearNum,
    taxableProfitBeforeLoss: preLossProfit,
  });

  let updatedLossCarryforwards = lossFifo.nextLosses;
  if (preLossProfit < 0) {
    updatedLossCarryforwards = recordAnnualTaxLoss({
      losses: updatedLossCarryforwards,
      lossYear: fiscalYearNum,
      lossAmount: Math.abs(preLossProfit),
    });
  }

  const priorYearLossCarry = lossFifo.utilizedTotal;
  const tnttYtd = lossFifo.taxableIncomeAfterLoss;

  // K3 & K5: Thuế suất theo bậc doanh thu năm trước + ngoại lệ công ty liên kết / BCC
  const stationObj = stationScope
    ? (Array.isArray(stations) ? stations : []).find((s) => s.station_code === stationScope || s.code === stationScope)
    : null;
  const bccCustomCitRate = stationObj?.bcc_cit_rate ?? null;

  const citResolved = resolveEffectiveCitRate({
    priorYearRevenue: systemConfig?.accountingTax?.priorYearRevenue ?? 0,
    isAffiliateOrExcluded: Boolean(systemConfig?.accountingTax?.isAffiliateOrExcluded),
    bccStationCitRate: bccCustomCitRate,
    customOverrideRate: citRateInput,
  });
  const citRateNum = citResolved.rate;
  const citTaxYtdRequired = tnttYtd > 0 ? Math.round(tnttYtd * (citRateNum / 100)) : 0;

  // Thuế TNDN 8211 đã trích trong năm (bao gồm các tháng trước VÀ các lần kết chuyển trước của chính kỳ này nếu rerun)
  const accruedEntries = activeEntries.filter(
    (e) =>
      (e.entry_date || '').startsWith(fiscalYear) &&
      (e.entry_date || '').slice(0, 7) <= validPeriod
  );
  const cit8211AlreadyAccrued = accruedEntries.reduce((s, e) => {
    if (e.debit_account === '8211' && e.credit_account === '3334') return s + Number(e.amount || 0);
    if (e.debit_account === '3334' && e.credit_account === '8211') return s - Number(e.amount || 0);
    return s;
  }, 0);

  const citDiffThisMonth = citTaxYtdRequired - cit8211AlreadyAccrued;
  const citAmount = citDiffThisMonth;
  const netProfit = accountingProfit - citDiffThisMonth;

  const closingBatch = [];
  const pushClosing = (idxSuffix, fields) => {
    closingBatch.push({
      id: `je-kc-${effectivePrefix}-${idxSuffix}-${Date.now() + idxSuffix}`,
      entry_date: lastDay,
      voucher_no: `${effectivePrefix}-${String(idxSuffix).padStart(2, '0')}`,
      source_module: 'Kết chuyển cuối kỳ TT99',
      station_code: stationScope || 'TOAN_CTY',
      is_auto: true,
      doc_status: 'POSTED',
      ...fields,
    });
  };

  // Khi rerun chỉ hạch toán phần chênh lệch (tránh ghi đè xóa bút toán đã kết chuyển)
  if (!isRerun) {
    if (discount5211 > 0) {
      pushClosing(0, {
        description: `Kết chuyển chiết khấu thương mại sản lượng B2B (TK 5211) giảm trừ Doanh thu (TK 5111) kỳ ${validPeriod}`,
        debit_account: '5111',
        credit_account: '5211',
        amount: discount5211,
      });
    }
    if (netRev511 > 0) {
      pushClosing(1, {
        description: `Kết chuyển doanh thu thuần bán hàng hóa (TK 5111) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '5111',
        credit_account: '911',
        amount: netRev511,
      });
    }
    if (rev515 > 0) {
      pushClosing(2, {
        description: `Kết chuyển doanh thu tài chính (TK 515) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '515',
        credit_account: '911',
        amount: rev515,
      });
    }
    if (rev711 > 0) {
      pushClosing(3, {
        description: `Kết chuyển thu nhập khác (TK 711) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '711',
        credit_account: '911',
        amount: rev711,
      });
    }
    if (exp632 > 0) {
      pushClosing(4, {
        description: `Kết chuyển giá vốn hàng bán (TK 632) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '911',
        credit_account: '632',
        amount: exp632,
      });
    }
    if (exp641 > 0) {
      pushClosing(5, {
        description: `Kết chuyển chi phí bán hàng (TK 641) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '911',
        credit_account: '641',
        amount: exp641,
      });
    }
    if (exp642 > 0) {
      pushClosing(6, {
        description: `Kết chuyển chi phí quản lý doanh nghiệp (TK 642) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '911',
        credit_account: '642',
        amount: exp642,
      });
    }
    if (exp635 > 0) {
      pushClosing(7, {
        description: `Kết chuyển chi phí tài chính (TK 635) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '911',
        credit_account: '635',
        amount: exp635,
      });
    }
    if (exp811 > 0) {
      pushClosing(8, {
        description: `Kết chuyển chi phí khác (TK 811) sang TK 911 kỳ ${validPeriod}`,
        debit_account: '911',
        credit_account: '811',
        amount: exp811,
      });
    }
  }

  if (citDiffThisMonth > 0) {
    pushClosing(9, {
      description: `Trích thêm chi phí thuế TNDN ${citRateNum}% (${citResolved.tierId}) YTD kỳ ${validPeriod}`,
      debit_account: '8211',
      credit_account: '3334',
      amount: citDiffThisMonth,
    });
    pushClosing(10, {
      description: `Kết chuyển chi phí thuế TNDN hiện hành (TK 8211) sang TK 911 kỳ ${validPeriod}`,
      debit_account: '911',
      credit_account: '8211',
      amount: citDiffThisMonth,
    });
  } else if (citDiffThisMonth < 0) {
    const citRefundAmount = Math.abs(citDiffThisMonth);
    pushClosing(9, {
      description: `Hoàn nhập chi phí thuế TNDN giảm YTD (Nợ 3334 / Có 8211) kỳ ${validPeriod}`,
      debit_account: '3334',
      credit_account: '8211',
      amount: citRefundAmount,
    });
    pushClosing(10, {
      description: `Kết chuyển hoàn nhập thuế TNDN (TK 8211) sang TK 911 kỳ ${validPeriod}`,
      debit_account: '8211',
      credit_account: '911',
      amount: citRefundAmount,
    });
  }

  if (!isRerun && netProfit !== 0) {
    pushClosing(11, {
      description:
        netProfit > 0
          ? `Kết chuyển LÃI ròng sau thuế kỳ ${validPeriod} sang TK 4212`
          : `Kết chuyển LỖ sau thuế kỳ ${validPeriod} sang TK 4212`,
      debit_account: netProfit > 0 ? '911' : '4212',
      credit_account: netProfit > 0 ? '4212' : '911',
      amount: Math.abs(netProfit),
    });
  } else if (isRerun && citDiffThisMonth !== 0) {
    // Khi kết chuyển bổ sung chênh lệch thuế TNDN, kết chuyển phần điều chỉnh vào 4212
    const adjNet = -citDiffThisMonth;
    pushClosing(11, {
      description: `Điều chỉnh kết chuyển lợi nhuận sau thuế kỳ ${validPeriod} (${effectivePrefix})`,
      debit_account: adjNet > 0 ? '911' : '4212',
      credit_account: adjNet > 0 ? '4212' : '911',
      amount: Math.abs(adjNet),
    });
  }

  return {
    success: true,
    isRerun,
    effectivePrefix,
    closingDate: lastDay,
    closingBatch,
    updatedLossCarryforwards,
    lossUtilizationBreakdown: lossFifo.utilizationBreakdown,
    expiredLosses: lossFifo.expiredLosses,
    summary: {
      periodKey: validPeriod,
      fiscalYear,
      totalRevenue,
      totalExpense,
      accountingProfit,
      b4Amount,
      lnttYtd,
      b4Ytd,
      priorYearLossCarry,
      taxableIncome: tnttYtd,
      tnttYtd,
      citRate: citRateNum,
      citTierId: citResolved.tierId,
      citRateReason: citResolved.reason,
      citTaxYtdRequired,
      cit8211AlreadyAccruedPrior: cit8211AlreadyAccrued,
      citDiffThisMonth,
      citAmount,
      netProfit,
      entriesCount: closingBatch.length,
    },
  };
}
