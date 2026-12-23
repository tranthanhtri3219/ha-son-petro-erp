/**
 * tt99ComplianceEngine.js
 * Bộ động cơ chuẩn hóa Thông tư 99/2025/TT-BTC và xử lý các ca biên rủi ro kế toán xăng dầu (K1–K7).
 * Thuần hàm JS (không phụ thuộc React/DOM) để dùng chung cho DataContext, Pages và Node Unit Tests.
 */

import { parseVnDateToYmd } from './ledgerGuards.js';

export const DEFAULT_LEGAL_REFERENCES = {
  eInvoiceLawLabel: 'Nghị định 123/2020/NĐ-CP & Nghị định 70/2025/NĐ-CP',
  vatPolicyLabel: 'Nghị quyết 43/2026/NQ-CP (GTGT KKKNT)',
  personalDataLawLabel: 'Nghị định 13/2023/NĐ-CP & Luật Bảo vệ Dữ liệu cá nhân hiện hành',
  lossRegulationLabel: 'Thông tư 43/2015/TT-BCT',
};

export const CIT_REVENUE_TIERS = [
  { id: 'TIER_15', maxRevenue: 3_000_000_000, rate: 15, label: 'Doanh thu năm trước ≤ 3 tỷ đ (Thuế suất ưu đãi 15%)' },
  { id: 'TIER_17', maxRevenue: 50_000_000_000, rate: 17, label: 'Doanh thu năm trước > 3 tỷ đến 50 tỷ đ (Thuế suất 17%)' },
  { id: 'TIER_20', maxRevenue: Infinity, rate: 20, label: 'Doanh thu năm trước > 50 tỷ đ (Thuế suất phổ thông 20%)' },
];

/**
 * K1. Tổng hợp số dư từ các tài khoản chi tiết nội bộ ('COMPANY_SUB') lên TK cấp 1 chuẩn TT99 ('parentStandardCode')
 * Bao gồm đầy đủ: 1561/1562 -> 156, 1381/1388 -> 138, 131-KL/131-POS -> 131, 641* -> 641, 642* -> 642, 811* -> 811.
 */
export function rollupBalancesByParentStandard(accountBalances = [], chartOfAccounts = []) {
  const coaMap = new Map();
  (chartOfAccounts || []).forEach((acc) => {
    if (acc?.code) coaMap.set(acc.code, acc);
  });

  const rolled = {};
  (accountBalances || []).forEach((row) => {
    const code = String(row.account_code || row.code || '').trim();
    if (!code) return;
    const meta = coaMap.get(code);
    const parentCode =
      row.parentStandardCode ||
      meta?.parentStandardCode ||
      (code.startsWith('111') ? '111'
        : code.startsWith('112') ? '112'
        : code.startsWith('131') ? '131'
        : code.startsWith('133') ? '133'
        : code.startsWith('138') ? '138'
        : code.startsWith('156') ? '156'
        : code.startsWith('214') ? '214'
        : code.startsWith('333') ? '333'
        : code.startsWith('338') ? '338'
        : code.startsWith('341') ? '341'
        : code.startsWith('411') ? '411'
        : code.startsWith('421') ? '421'
        : code.startsWith('511') ? '511'
        : code.startsWith('521') ? '521'
        : code.startsWith('632') ? '632'
        : code.startsWith('635') ? '635'
        : code.startsWith('641') ? '641'
        : code.startsWith('642') ? '642'
        : code.startsWith('811') ? '811'
        : code.startsWith('821') ? '821'
        : code.slice(0, 3));

    if (!rolled[parentCode]) {
      rolled[parentCode] = {
        parentStandardCode: parentCode,
        debit: 0,
        credit: 0,
        subAccounts: [],
      };
    }
    const dr = Number(row.debit ?? row.closeDebit ?? row.opening_debit ?? 0);
    const cr = Number(row.credit ?? row.closeCredit ?? row.opening_credit ?? 0);
    rolled[parentCode].debit += dr;
    rolled[parentCode].credit += cr;
    rolled[parentCode].subAccounts.push({
      code,
      accountOrigin: meta?.accountOrigin || (code.length > 3 || code.includes('-') ? 'COMPANY_SUB' : 'TT99_STANDARD'),
      parentStandardCode: parentCode,
      debit: dr,
      credit: cr,
    });
  });

  return rolled;
}

/**
 * K7 / Mục 2.15: Chọn đúng phiên bản Bảng Định mức Hao hụt khớp ngày hiệu lực [effective_from, effective_to]
 * BẮT BUỘC truyền targetDate hợp lệ; không mặc định '2026-11-30', không âm thầm lấy bản cũ nhất khi thiếu kỳ mới.
 * Hỗ trợ cả (systemConfig, targetDateStr) lẫn gọi trực tiếp (targetDateStr).
 */
export function resolveLossNormVersion(configOrDate, maybeDateStr) {
  let systemConfig = configOrDate;
  let targetDateStr = maybeDateStr;
  if (typeof configOrDate === 'string' || configOrDate instanceof Date) {
    targetDateStr = configOrDate;
    systemConfig = {};
  }

  const targetDate = parseVnDateToYmd(targetDateStr);
  if (!targetDate) {
    const err = new Error(
      'MISSING_TARGET_DATE: Bắt buộc truyền ngày hiệu lực (YYYY-MM-DD) để tra cứu định mức hao hụt!'
    );
    err.code = 'MISSING_TARGET_DATE';
    throw err;
  }

  const versions = Array.isArray(systemConfig?.fuelLossNormVersions) ? systemConfig.fuelLossNormVersions : [];
  const defaultLegalLabel =
    systemConfig?.legalReferences?.lossRegulationLabel || DEFAULT_LEGAL_REFERENCES.lossRegulationLabel;

  if (versions.length === 0) {
    const err = new Error(
      `MISSING_LOSS_NORM_FOR_PERIOD: Chưa cấu hình phiên bản định mức hao hụt hiệu lực cho ngày ${targetDate}!`
    );
    err.code = 'MISSING_LOSS_NORM_FOR_PERIOD';
    throw err;
  }

  const sorted = [...versions].sort((a, b) =>
    String(a.effective_from || '').localeCompare(String(b.effective_from || ''))
  );

  let matched = null;
  for (const v of sorted) {
    const from = parseVnDateToYmd(v.effective_from);
    if (!from) continue;
    const to = v.effective_to ? parseVnDateToYmd(v.effective_to) : '';
    if (v.effective_to && !to) continue;
    if (from <= targetDate && (!to || targetDate <= to)) {
      matched = v;
    }
  }

  if (!matched) {
    const err = new Error(
      `MISSING_LOSS_NORM_FOR_PERIOD: Không tìm thấy bảng định mức hao hụt có hiệu lực cho ngày ${targetDate} (kiểm tra effective_from / effective_to)!`
    );
    err.code = 'MISSING_LOSS_NORM_FOR_PERIOD';
    throw err;
  }

  const normsList = Array.isArray(matched.norms) ? matched.norms : [];
  if (normsList.length === 0) {
    const err = new Error(
      `MISSING_LOSS_NORM_FOR_PERIOD: Phiên bản định mức ${matched.id || targetDate} chưa có dòng chi tiết mặt hàng!`
    );
    err.code = 'MISSING_LOSS_NORM_FOR_PERIOD';
    throw err;
  }

  return {
    versionMeta: {
      id: matched.id,
      effective_from: matched.effective_from,
      effective_to: matched.effective_to || '',
      legalRefName: matched.legalRefName || defaultLegalLabel,
      internalDecisionNo: matched.internalDecisionNo || 'QĐ-HH-NB',
      internalDecisionDate: matched.internalDecisionDate || matched.effective_from || '',
    },
    norms: normsList,
  };
}

/**
 * K3. Tính thuế suất TNDN theo Bậc Doanh thu năm trước + Ngoại lệ Liên kết / BCC độc lập
 */
export function resolveEffectiveCitRate({
  priorYearRevenue = 0,
  isAffiliateOrExcluded = false,
  bccStationCitRate = null,
  customOverrideRate = null,
} = {}) {
  if (bccStationCitRate !== null && bccStationCitRate !== undefined && Number(bccStationCitRate) > 0) {
    return {
      rate: Number(bccStationCitRate),
      reason: `Thuế suất riêng theo thỏa thuận trạm BCC (${Number(bccStationCitRate)}%)`,
      tierId: 'BCC_CUSTOM',
    };
  }

  if (isAffiliateOrExcluded) {
    return {
      rate: 20,
      reason: 'Thuộc diện liên kết / loại trừ ưu đãi bậc thấp — áp dụng 20%',
      tierId: 'AFFILIATE_EXCLUDED',
    };
  }

  if (customOverrideRate !== null && customOverrideRate !== undefined && Number(customOverrideRate) > 0) {
    return {
      rate: Number(customOverrideRate),
      reason: `Thuế suất tùy chỉnh thủ công (${Number(customOverrideRate)}%)`,
      tierId: 'MANUAL_OVERRIDE',
    };
  }

  const rev = Math.max(0, Number(priorYearRevenue || 0));
  if (rev <= 3_000_000_000) {
    return { rate: 15, reason: 'Doanh thu kỳ trước ≤ 3 tỷ đ → Thuế suất 15%', tierId: 'TIER_15' };
  }
  if (rev <= 50_000_000_000) {
    return { rate: 17, reason: 'Doanh thu kỳ trước > 3 tỷ đến 50 tỷ đ → Thuế suất 17%', tierId: 'TIER_17' };
  }
  return { rate: 20, reason: 'Doanh thu kỳ trước > 50 tỷ đ → Thuế suất 20%', tierId: 'TIER_20' };
}

/**
 * K4. Sổ theo dõi chuyển lỗ TNDN tối đa 5 năm liên tục (FIFO theo năm phát sinh)
 */
export function normalizeTaxLossCarryforwards(systemConfig = {}) {
  const list = Array.isArray(systemConfig?.accountingTax?.taxLossCarryforwards)
    ? systemConfig.accountingTax.taxLossCarryforwards
    : [];
  const normalized = list
    .filter((item) => item && Number.isFinite(Number(item.year)))
    .map((item) => {
      const y = Number(item.year);
      const orig = Math.max(0, Math.round(Number(item.originalLoss ?? item.remainingLoss ?? 0)));
      const rem = Math.max(0, Math.round(Number(item.remainingLoss ?? orig)));
      return {
        year: y,
        originalLoss: orig,
        remainingLoss: rem,
        expireYear: Number(item.expireYear ?? y + 5),
      };
    });

  // Hỗ trợ đọc bổ sung map cũ priorYearLossCarryforwardByYear nếu chưa chuyển sang danh sách mới
  if (normalized.length === 0 && systemConfig?.accountingTax?.priorYearLossCarryforwardByYear) {
    Object.entries(systemConfig.accountingTax.priorYearLossCarryforwardByYear).forEach(([yr, amt]) => {
      const y = Number(yr);
      const val = Math.max(0, Math.round(Number(amt || 0)));
      if (Number.isFinite(y) && val > 0) {
        normalized.push({
          year: y - 1,
          originalLoss: val,
          remainingLoss: val,
          expireYear: y - 1 + 5,
        });
      }
    });
  }

  return normalized.sort((a, b) => a.year - b.year);
}

export function applyTaxLossCarryforwardFIFO({
  losses = [],
  currentYear,
  taxableProfitBeforeLoss = 0,
} = {}) {
  const curY = Number(currentYear);
  const profit = Math.max(0, Math.round(Number(taxableProfitBeforeLoss || 0)));
  let remainingProfitToOffset = profit;
  let utilizedTotal = 0;
  const utilizationBreakdown = [];
  const expiredLosses = [];

  const nextLosses = (Array.isArray(losses) ? losses : [])
    .map((item) => ({
      year: Number(item.year),
      originalLoss: Math.max(0, Math.round(Number(item.originalLoss ?? item.remainingLoss ?? 0))),
      remainingLoss: Math.max(0, Math.round(Number(item.remainingLoss ?? 0))),
      expireYear: Number(item.expireYear ?? Number(item.year) + 5),
    }))
    .sort((a, b) => a.year - b.year)
    .map((item) => {
      if (curY > item.expireYear) {
        if (item.remainingLoss > 0) {
          expiredLosses.push({ ...item, expiredInYear: curY });
        }
        return { ...item };
      }
      if (curY <= item.year || item.remainingLoss <= 0 || remainingProfitToOffset <= 0) {
        return { ...item };
      }
      const take = Math.min(item.remainingLoss, remainingProfitToOffset);
      remainingProfitToOffset -= take;
      utilizedTotal += take;
      utilizationBreakdown.push({
        lossYear: item.year,
        expireYear: item.expireYear,
        utilizedAmount: take,
        remainingAfter: item.remainingLoss - take,
      });
      return {
        ...item,
        remainingLoss: item.remainingLoss - take,
      };
    });

  return {
    utilizedTotal,
    utilizationBreakdown,
    expiredLosses,
    nextLosses,
    taxableIncomeAfterLoss: Math.max(0, profit - utilizedTotal),
  };
}

export function recordAnnualTaxLoss({ losses = [], lossYear, lossAmount = 0 } = {}) {
  const yr = Number(lossYear);
  const amt = Math.max(0, Math.round(Number(lossAmount || 0)));
  const cleanList = (Array.isArray(losses) ? losses : []).map((x) => ({ ...x }));
  if (!Number.isFinite(yr) || amt <= 0) return cleanList;

  const idx = cleanList.findIndex((x) => Number(x.year) === yr);
  const record = {
    year: yr,
    originalLoss: amt,
    remainingLoss: amt,
    expireYear: yr + 5,
  };
  if (idx !== -1) {
    cleanList[idx] = record;
  } else {
    cleanList.push(record);
  }
  return cleanList.sort((a, b) => a.year - b.year);
}

/**
 * Phân bổ Cước vận chuyển 1562 cuối kỳ
 */
export function computeFreight1562Allocation({
  openingFreight1562 = 0,
  incurredFreight1562 = 0,
  totalExportedLiters = 0,
  totalPoolLiters = 0,
  totalEndingQty = null,
} = {}) {
  const totalFreight1562 = Math.max(0, Math.round(Number(openingFreight1562 || 0) + Number(incurredFreight1562 || 0)));
  if (totalFreight1562 === 0) {
    return {
      totalFreight1562: 0,
      freightAllocationRatio: 1,
      freightAllocatedToCOGS: 0,
      freightEndingBalance: 0,
      forcedFullWriteoffZeroStock: false,
    };
  }

  const derivedEndingQty =
    totalEndingQty !== null && totalEndingQty !== undefined
      ? Number(totalEndingQty)
      : Number(totalPoolLiters || 0) - Number(totalExportedLiters || 0);

  const isZeroOrNegativeEnding = derivedEndingQty <= 0 || Number(totalPoolLiters || 0) <= 0;

  if (isZeroOrNegativeEnding) {
    return {
      totalFreight1562,
      freightAllocationRatio: 1,
      freightAllocatedToCOGS: totalFreight1562,
      freightEndingBalance: 0,
      forcedFullWriteoffZeroStock: true,
    };
  }

  const ratio = Math.min(1, Math.max(0, Number(totalExportedLiters || 0) / Number(totalPoolLiters)));
  const allocated = Math.round(totalFreight1562 * ratio);
  const ending = Math.max(0, totalFreight1562 - allocated);

  return {
    totalFreight1562,
    freightAllocationRatio: ratio,
    freightAllocatedToCOGS: allocated,
    freightEndingBalance: ending,
    forcedFullWriteoffZeroStock: false,
  };
}

/**
 * Kiểm tra Chặn Bồn âm / Tồn kho âm trước khi Chốt ca M16 / Xuất kho / Đo bồn
 */
export function validateStockAndTankNonNegative({
  itemLabel = 'Mặt hàng',
  openingQty = 0,
  inboundQty = 0,
  outboundQty = 0,
  tankActualQty = null,
  tankCapacity = null,
  roleCode = 'STATION_MGR',
  allowNegativeOverride = false,
  overrideReason = '',
} = {}) {
  const projectedClosing = Number((Number(openingQty || 0) + Number(inboundQty || 0) - Number(outboundQty || 0)).toFixed(3));
  const actualVal = tankActualQty !== null && tankActualQty !== undefined ? Number(tankActualQty) : projectedClosing;
  const isNegative = projectedClosing < -0.001 || actualVal < -0.001;
  const isOverCapacity = tankCapacity && Number(tankCapacity) > 0 && actualVal > Number(tankCapacity) * 1.02;

  if (isOverCapacity) {
    return {
      allowed: false,
      code: 'OVER_TANK_CAPACITY',
      projectedClosing,
      actualVal,
      message: `Cảnh báo dung tích bồn: ${itemLabel} thực đo ${actualVal.toLocaleString('vi-VN')} L vượt dung tích bồn (${Number(tankCapacity).toLocaleString('vi-VN')} L).`,
    };
  }

  if (!isNegative) {
    return { allowed: true, overridden: false, projectedClosing, actualVal };
  }

  const trimmedReason = String(overrideReason || '').trim();
  const canOverride = roleCode === 'DIRECTOR' && Boolean(allowNegativeOverride);
  if (canOverride && trimmedReason.length >= 20) {
    return {
      allowed: true,
      overridden: true,
      projectedClosing,
      actualVal,
      auditNote: `Ghi đè âm kho/bồn bởi DIRECTOR: ${trimmedReason}`,
      auditPayload: {
        action: 'OVERRIDE_NEGATIVE_STOCK',
        actor_role: roleCode,
        item_label: itemLabel,
        projected_closing: projectedClosing,
        actual_val: actualVal,
        reason: trimmedReason,
      },
    };
  }

  return {
    allowed: false,
    code: 'NEGATIVE_STOCK_BLOCKED',
    projectedClosing,
    actualVal,
    message:
      roleCode === 'DIRECTOR' && allowNegativeOverride
        ? 'CHẶN GHI ĐÈ ÂM KHO: Giám đốc (DIRECTOR) bắt buộc nhập lý do tối thiểu 20 ký tự để ghi Audit Log!'
        : `CHẶN ÂM KHO / ÂM BỒN: ${itemLabel} sau xuất/đo chỉ còn ${Math.min(projectedClosing, actualVal).toLocaleString('vi-VN')} L (< 0). Chỉ duy nhất Giám đốc (DIRECTOR) được quyền phê duyệt ghi đè kèm lý do tối thiểu 20 ký tự!`,
  };
}

/**
 * Phân tích Tần suất Lệch 131-KL theo từng trạm
 */
export function analyze131KLRoundingRisk({
  monthEntries = [],
  stations = [],
  maxMonthlyRepeatCountPerStation = 3,
  maxRevenueRatioPct = 0.05,
} = {}) {
  const stationMap = {};
  (stations || []).forEach((s) => {
    const code = s.station_code || `HSP-CH0${s.id}`;
    stationMap[code] = {
      station_code: code,
      station_name: s.station_name || s.name || code,
      repeatCount: 0,
      totalDiffAbs: 0,
      net131KL: 0,
      stationRevenue: 0,
    };
  });

  (monthEntries || []).forEach((e) => {
    if (!e || e.is_cancelled || e.doc_status === 'CANCELLED') return;
    const stCode = e.station_code || 'VP';
    if (!stationMap[stCode]) {
      stationMap[stCode] = {
        station_code: stCode,
        station_name: stCode,
        repeatCount: 0,
        totalDiffAbs: 0,
        net131KL: 0,
        stationRevenue: 0,
      };
    }
    const amt = Number(e.amount || 0);
    if (e.credit_account === '5111' || e.credit_account === '511') {
      stationMap[stCode].stationRevenue += amt;
    }
    if (e.debit_account === '131-KL') {
      stationMap[stCode].repeatCount += 1;
      stationMap[stCode].totalDiffAbs += amt;
      stationMap[stCode].net131KL += amt;
    } else if (e.credit_account === '131-KL') {
      if (e.source_module !== 'ROUNDING_SETTLEMENT') {
        stationMap[stCode].repeatCount += 1;
        stationMap[stCode].totalDiffAbs += amt;
      }
      stationMap[stCode].net131KL -= amt;
    }
  });

  const alerts = Object.values(stationMap).map((st) => {
    const diffRatioPct = st.stationRevenue > 0 ? Number(((st.totalDiffAbs / st.stationRevenue) * 100).toFixed(4)) : 0;
    const exceededCount = st.repeatCount > Number(maxMonthlyRepeatCountPerStation);
    const exceededRatio = diffRatioPct > Number(maxRevenueRatioPct);
    const isHighRisk = exceededCount || exceededRatio;
    return {
      ...st,
      diffRatioPct,
      exceededCount,
      exceededRatio,
      isHighRisk,
      warningText: isHighRisk
        ? `Cảnh báo rủi ro HĐ từng lần bán tại ${st.station_code}: ${st.repeatCount} lần lệch 131-KL (${diffRatioPct}% doanh thu).`
        : '',
    };
  });

  return {
    alerts,
    flaggedStations: alerts.filter((a) => a.isHighRisk),
    hasAnyWarning: alerts.some((a) => a.isHighRisk),
  };
}

/**
 * Chuẩn hóa thuế suất GTGT (ưu tiên thuế suất ghi rõ trên dòng/hóa đơn; nếu suy luận từ số tiền
 * thì chia cho tiền hàng chưa thuế GTGT KHÔNG cộng BVMT để tránh lệch 10% -> 8% khi có thuế BVMT).
 */
export function inferVatRateLabelFromAmounts({
  vatAmount = 0,
  preTaxAmount = 0,
  envTaxAmount = 0,
  explicitRate = '',
} = {}) {
  const raw = String(explicitRate ?? '').trim().toUpperCase();
  if (raw) {
    if (raw === 'KKKNT' || raw === 'KKTNT' || raw.includes('KKKNT') || raw.includes('KKTNT')) return 'KKKNT';
    if (raw === 'KCT' || raw.includes('KHÔNG CHỊU') || raw.includes('KHONG CHIU')) return 'KCT';
    if (raw === '0' || raw === '0%') return '0%';
    if (raw === '5' || raw === '5%') return '5%';
    if (raw === '8' || raw === '8%') return '8%';
    if (raw === '10' || raw === '10%') return '10%';
  }

  const vat = Number(vatAmount || 0);
  if (vat <= 0) return 'KKKNT';

  const baseExclBvmt = Number(preTaxAmount || 0);
  const baseInclBvmt = baseExclBvmt + Number(envTaxAmount || 0);
  const denom = baseExclBvmt > 0 ? baseExclBvmt : baseInclBvmt;
  if (denom <= 0) return '10%';

  const pct = (vat / denom) * 100;
  if (Math.abs(pct - 5) <= 0.6) return '5%';
  if (Math.abs(pct - 8) <= 0.6) return '8%';
  if (Math.abs(pct - 10) <= 0.6) return '10%';

  // Trường hợp tổng hợp có cả dòng chịu thuế lẫn không chịu thuế / BVMT gộp: chọn bậc gần nhất
  const candidates = [
    { label: '5%', diff: Math.abs(pct - 5) },
    { label: '8%', diff: Math.abs(pct - 8) },
    { label: '10%', diff: Math.abs(pct - 10) },
  ].sort((a, b) => a.diff - b.diff);
  return candidates[0]?.label || '10%';
}

function parseConfiguredVatRate(rawValue, fallback = 10) {
  if (rawValue === '' || rawValue === null || rawValue === undefined) return fallback;
  const upper = String(rawValue).trim().toUpperCase();
  if (upper === 'KKKNT' || upper === 'KKTNT' || upper === 'KCT') return 0;
  const num = Number(upper.replace('%', ''));
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

/**
 * Xác định chế độ Thuế GTGT áp dụng cho bán lẻ xăng dầu / chốt ca M16 theo ngày chứng từ & Cài đặt:
 * - Nếu ngày < kkkntEffectiveDate (mặc định '2026-04-01'): áp dụng preKkkntVatRate (tách 5111 + 33311).
 * - Nếu kkkntEndDate ĐƯỢC THIẾT LẬP (VD '2026-12-31') và ngày > kkkntEndDate: áp dụng postKkkntVatRate (8%/10%/KKKNT).
 * - Nếu kkkntEndDate ĐỂ TRỐNG (mặc định '') hoặc ngày nằm trong [kkkntEffectiveDate, kkkntEndDate]: áp dụng KKKNT (vatRate = 0).
 */
export function resolveRetailFuelVatPolicy(docDate = '', accountingTax = {}) {
  const effectiveDate = String(accountingTax?.kkkntEffectiveDate ?? '2026-04-01').trim();
  const endDate = String(accountingTax?.kkkntEndDate ?? '').trim();
  const preRate = parseConfiguredVatRate(accountingTax?.preKkkntVatRate, 10);
  const postRate = parseConfiguredVatRate(accountingTax?.postKkkntVatRate, 10);
  const cleanDocDate = String(docDate || '').trim().slice(0, 10);
  const isValidDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanDocDate);

  // Nếu cấu hình bỏ trống ngày hiệu lực KKKNT -> dùng theo defaultVatRate hiện hành
  if (!effectiveDate) {
    const defRate = parseConfiguredVatRate(accountingTax?.defaultVatRate, 10);
    return {
      isKkknt: defRate === 0,
      vatRate: defRate,
      effectiveDate: '',
      endDate: '',
      label: defRate > 0 ? `${defRate}%` : 'KKKNT',
    };
  }

  // 1) Ngày chứng từ < mốc bắt đầu KKKNT -> áp dụng preKkkntVatRate
  if (isValidDate && cleanDocDate < effectiveDate) {
    return {
      isKkknt: preRate === 0,
      vatRate: preRate,
      effectiveDate,
      endDate,
      label: preRate > 0 ? `${preRate}%` : 'KKKNT',
    };
  }

  // 2) Nếu Kế toán đã cấu hình ngày kết thúc KKKNT và ngày chứng từ > kkkntEndDate -> áp dụng postKkkntVatRate
  if (isValidDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && cleanDocDate > endDate) {
    return {
      isKkknt: postRate === 0,
      vatRate: postRate,
      effectiveDate,
      endDate,
      label: postRate > 0 ? `${postRate}%` : 'KKKNT',
    };
  }

  // 3) Trong khoảng KKKNT (hoặc chưa đặt ngày kết thúc -> tiếp tục KKKNT)
  return {
    isKkknt: true,
    vatRate: 0,
    effectiveDate,
    endDate,
    label: 'KKKNT',
  };
}

/**
 * Tách số tiền bán lẻ (đã bao gồm VAT nếu trước mốc KKKNT) thành Doanh thu chưa thuế (5111) + Thuế GTGT đầu ra (33311).
 * Đảm bảo preTax + vatAmount === gross (không sai lệch làm tròn 1 đ).
 */
export function splitGrossAmountForVat(grossAmount = 0, vatPolicy = { isKkknt: true, vatRate: 0 }) {
  const gross = Math.round(Number(grossAmount || 0));
  if (gross <= 0 || vatPolicy?.isKkknt || !vatPolicy?.vatRate || Number(vatPolicy.vatRate) <= 0) {
    return { gross, preTax: gross, vatAmount: 0, vatRate: 0, isKkknt: true };
  }
  const rate = Number(vatPolicy.vatRate);
  const preTax = Math.round(gross / (1 + rate / 100));
  const vatAmount = gross - preTax;
  return { gross, preTax, vatAmount, vatRate: rate, isKkknt: false };
}
