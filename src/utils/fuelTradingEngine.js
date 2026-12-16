// Lõi Phân tích Định lượng & Điều hành Nhập hàng Xăng dầu Real-time (Fuel Trading Engine)
// Tuân thủ Thông tư 99/2025/TT-BTC, Nghị định 80/2023/NĐ-CP & Luật Kế toán 88/2015/QH13
import { matchFuelItem } from './fuelMatcher.js';
import { toVNDateString, getNextThursday15hCountdown } from './vnDate.js';

/**
 * 1. Tái xuất từ vnDate.js để giữ 1 nguồn tính đếm ngược Thứ Năm 15h00 UTC+7
 */
export { getNextThursday15hCountdown };

/**
 * 2. Tính toán sức chứa an toàn, tồn thực tế và tốc độ hao hụt (burn-rate) từng bồn
 * Hỗ trợ cả 2 dạng gọi:
 * - Positional: computeTankBurnMetrics(tanks, shiftLogs, tankLossLogs, daysUntilThu)
 * - Object: computeTankBurnMetrics({ tank, tanks, shiftLogs, tankDeliveries, tankLossLogs, daysUntilThu })
 */
export function computeTankBurnMetrics(firstArg = [], secondArg = [], thirdArg = [], fourthArg = 3) {
  let tanks = [];
  let isSingle = false;
  let shiftLogs = [];
  let tankLossLogs = [];
  let daysUntilThu = 3;

  if (firstArg && typeof firstArg === 'object' && !Array.isArray(firstArg)) {
    if (firstArg.tank) {
      tanks = [firstArg.tank];
      isSingle = true;
    } else if (Array.isArray(firstArg.tanks)) {
      tanks = firstArg.tanks;
    }
    shiftLogs = Array.isArray(firstArg.shiftLogs) ? firstArg.shiftLogs : [];
    tankLossLogs = Array.isArray(firstArg.tankLossLogs)
      ? firstArg.tankLossLogs
      : Array.isArray(firstArg.tankDeliveries)
      ? firstArg.tankDeliveries
      : [];
    daysUntilThu = Number(firstArg.daysUntilThu || 3);
  } else {
    tanks = Array.isArray(firstArg) ? firstArg : [];
    shiftLogs = Array.isArray(secondArg) ? secondArg : [];
    tankLossLogs = Array.isArray(thirdArg) ? thirdArg : [];
    daysUntilThu = Number(fourthArg || 3);
  }

  const results = tanks.map((tank) => {
    const tankId = tank.id || tank.tank_id;
    const capacity = Number(tank.capacity_liters || 15000);

    // 1. Tìm tồn kho thực tế mới nhất
    const matchedLoss = tankLossLogs.find((l) => l.tank_id === tankId || l.id === tankId || l.tank_name?.includes(tank.tank_name));
    const currentStock = Math.round(Number(tank.current_stock ?? matchedLoss?.actual_closing_liters ?? matchedLoss?.opening_liters ?? capacity * 0.45));

    // 2. Sức chứa an toàn tối đa (không đổ quá 90% thể tích bồn)
    const maxSafeStock = Math.floor(capacity * 0.90);
    const safeCapacityRemaining = Math.max(0, maxSafeStock - currentStock);

    // 3. Ngưỡng tồn chết tối thiểu 10%
    const deadStock10Pct = Math.round(capacity * 0.10);

    // 4. Tính tốc độ bán bình quân ngày (avg_daily_sales) từ 7 ngày ca gần nhất
    const fuelMatch = matchFuelItem(tank.item_code || tank.fuel_name || tank.tank_name);
    const fuelCode = fuelMatch.fuel_type || 'RON95_III';

    let totalSoldLiters = 0;
    let daysCount = 0;
    const recentShifts = shiftLogs.slice(0, 14); // 14 ca gần nhất
    recentShifts.forEach((sh) => {
      const sameSt =
        (sh.station_id !== undefined && tank.station_id !== undefined && String(sh.station_id) === String(tank.station_id)) ||
        (tank.station_code && sh.station_code === tank.station_code);
      if (sameSt) {
        (sh.nozzle_readings || []).forEach((nz) => {
          const matchesTank = nz.tank_id && tank.id
            ? String(nz.tank_id) === String(tank.id)
            : (nz.fuel_type === fuelCode || (fuelCode === 'DO_0001S' && nz.fuel_type === 'DO-0001S'));
          if (matchesTank) {
            totalSoldLiters += Number(nz.sold_liters || 0);
          }
        });
        daysCount += 0.5; // mỗi ca ~ nửa ngày
      }
    });

    // Fallback tốc độ bán thực tế nếu chưa có ca bán
    const fallbackDaily = fuelCode === 'RON95_III' ? 2400 : fuelCode === 'E5_RON92' ? 1400 : fuelCode === 'DO_005S' ? 2800 : 850;
    const avgDailySales = daysCount >= 1 ? Math.round(totalSoldLiters / daysCount) : fallbackDaily;

    // 5. Dự phóng tồn lúc 15h00 Thứ Năm
    const daysOfSupply = avgDailySales > 0 ? Number((currentStock / avgDailySales).toFixed(1)) : 99;
    const projectedStockAtThu = Math.round(currentStock - avgDailySales * daysUntilThu);
    const isDryRisk = projectedStockAtThu < deadStock10Pct;

    // Lượng tối thiểu cần bù đắp để không bị cạn bồn trước 15h Thứ Năm
    const minSafetyLitersNeeded = isDryRisk
      ? Math.max(0, Math.ceil((deadStock10Pct - projectedStockAtThu + avgDailySales * 0.5) / 1000) * 1000)
      : 0;

    const fillPercentage = Number(((currentStock / capacity) * 100).toFixed(1));

    return {
      tank_id: tankId,
      tankId,
      station_id: tank.station_id || 1,
      station_code: tank.station_code || (tank.station_id === 2 ? 'HSP-CH02' : 'HSP-CH01'),
      tank_code: tank.tank_code || tankId,
      tank_name: tank.tank_name || `Bồn ${tank.tank_code}`,
      item_code: tank.item_code || fuelCode,
      fuel_type: fuelCode,
      fuel_name: fuelMatch.fuel_name || tank.fuel_name || 'Xăng Dầu',
      capacity_liters: capacity,
      safeCapacity: maxSafeStock,
      current_stock: currentStock,
      currentStock,
      stock_percent: fillPercentage,
      fillPercentage,
      max_safe_stock: maxSafeStock,
      safe_capacity_remaining: safeCapacityRemaining,
      emptySpaceSafe: safeCapacityRemaining,
      dead_stock_10pct: deadStock10Pct,
      deadStock10Pct,
      avg_daily_sales: avgDailySales,
      avgDailySales7d: avgDailySales,
      days_of_supply: daysOfSupply,
      daysOfSupply,
      projected_stock_at_thu_15h: projectedStockAtThu,
      projectedStockAtThu15h: projectedStockAtThu,
      is_dry_risk: isDryRisk,
      isDryRisk,
      min_safety_liters_needed: minSafetyLitersNeeded,
      minSafetyLitersNeeded,
    };
  });

  return isSingle ? (results[0] || null) : results;
}

/**
 * 3. Mô hình Dự đoán Chiết khấu Nhà cung cấp và Lựa chọn Báo giá Tối ưu (#1 Net Discount)
 * Hỗ trợ cả 2 dạng gọi:
 * - Positional: predictSupplierDiscount(itemKey, deltaP, daysUntilThu, supplierDiscountLogs, depotFreightMatrix, currentFreightMode)
 * - Object: predictSupplierDiscount({ fuelKey, itemKey, deltaP, daysUntilThu, supplierQuotes, supplierDiscountLogs, depotFreightMatrix, freightMode, currentFreightMode })
 */
export function predictSupplierDiscount(
  itemKeyOrObj = 'RON95_III',
  deltaPArg = 0,
  daysUntilThuArg = 3,
  supplierDiscountLogsArg = [],
  depotFreightMatrixArg = [],
  currentFreightModeArg = 'NORMAL'
) {
  let itemKey = 'RON95_III';
  let deltaP = 0;
  let daysUntilThu = 3;
  let supplierDiscountLogs = [];
  let depotFreightMatrix = [];
  let currentFreightMode = 'NORMAL';

  if (itemKeyOrObj && typeof itemKeyOrObj === 'object') {
    itemKey = itemKeyOrObj.fuelKey || itemKeyOrObj.itemKey || 'RON95_III';
    deltaP = Number(itemKeyOrObj.deltaP ?? 0);
    daysUntilThu = Number(itemKeyOrObj.daysUntilThu ?? 3);
    supplierDiscountLogs = Array.isArray(itemKeyOrObj.supplierQuotes)
      ? itemKeyOrObj.supplierQuotes
      : Array.isArray(itemKeyOrObj.supplierDiscountLogs)
      ? itemKeyOrObj.supplierDiscountLogs
      : [];
    depotFreightMatrix = Array.isArray(itemKeyOrObj.depotFreightMatrix) ? itemKeyOrObj.depotFreightMatrix : [];
    currentFreightMode = itemKeyOrObj.freightMode || itemKeyOrObj.currentFreightMode || 'NORMAL';
  } else {
    itemKey = String(itemKeyOrObj || 'RON95_III');
    deltaP = Number(deltaPArg ?? 0);
    daysUntilThu = Number(daysUntilThuArg ?? 3);
    supplierDiscountLogs = Array.isArray(supplierDiscountLogsArg) ? supplierDiscountLogsArg : [];
    depotFreightMatrix = Array.isArray(depotFreightMatrixArg) ? depotFreightMatrixArg : [];
    currentFreightMode = currentFreightModeArg || 'NORMAL';
  }

  const normKey = String(itemKey).replace('_', '-');
  const quotes = Array.isArray(supplierDiscountLogs) ? supplierDiscountLogs : [];

  // 1. Tính CK ròng cho toàn bộ báo giá hôm nay
  const validQuotes = quotes.map((q) => {
    let warehouseCk = 0;
    if (q.discounts && (q.discounts[itemKey] !== undefined || q.discounts[normKey] !== undefined)) {
      warehouseCk = Number(q.discounts[itemKey] ?? q.discounts[normKey] ?? 0);
    } else if (q.items && (q.items[normKey] || q.items[itemKey])) {
      const it = q.items[normKey] || q.items[itemKey];
      warehouseCk = Number(it.warehouse_ck || it.discount_per_liter || 0);
    } else if (q.discount_per_liter) {
      warehouseCk = Number(q.discount_per_liter);
    }

    const depot = (depotFreightMatrix || []).find((d) => d.id === q.depot_id || d.depot_code === q.depot_code) || {
      normal_freight: 120,
      peak_freight: 180,
    };

    const freightFee = q.freight_fee !== undefined
      ? Number(q.freight_fee)
      : currentFreightMode === 'PEAK'
      ? (depot.peak_freight || 180)
      : (depot.normal_freight || 120);

    const netCk = warehouseCk - freightFee;

    return {
      id: q.id,
      quote_date: q.quote_date,
      supplier_name: q.supplier_name,
      depot_id: q.depot_id,
      depot_name: q.depot_name,
      depot_code: q.depot_code,
      warehouse_ck: warehouseCk,
      freight_fee: freightFee,
      net_ck: netCk,
      net_discount: netCk,
    };
  }).filter((q) => q.warehouse_ck > 0);

  // Sắp xếp giảm dần theo CK ròng về bồn
  validQuotes.sort((a, b) => b.net_ck - a.net_ck);

  const bestQuote = validQuotes[0] || {
    supplier_name: 'Saigon Petro (SP)',
    depot_id: 'cat-lai',
    depot_name: 'Kho Cát Lái',
    depot_code: 'KHO_CAT_LAI',
    warehouse_ck: normKey.includes('0001') ? 1150 : normKey.includes('DO') ? 1080 : normKey.includes('E5') ? 1050 : 1120,
    freight_fee: currentFreightMode === 'PEAK' ? 180 : 120,
    net_ck: (normKey.includes('0001') ? 1150 : normKey.includes('DO') ? 1080 : normKey.includes('E5') ? 1050 : 1120) - (currentFreightMode === 'PEAK' ? 180 : 120),
    net_discount: (normKey.includes('0001') ? 1150 : normKey.includes('DO') ? 1080 : normKey.includes('E5') ? 1050 : 1120) - (currentFreightMode === 'PEAK' ? 180 : 120),
  };

  const bestCurrentNetCk = bestQuote.net_ck;

  // 2. Độ co giãn chiết khấu (Elasticity):
  // Nếu deltaP > 0 (giá tăng): đầu mối co hẹp chiết khấu (-40% deltaP)
  // Nếu deltaP < 0 (giá giảm): đầu mối bung chiết khấu (+45% |deltaP|)
  const elasticityDelta = deltaP < 0
    ? Math.round(Math.abs(deltaP) * 0.45)
    : -Math.round(deltaP * 0.40);

  const expectedPostThuWarehouseCk = Math.max(300, bestQuote.warehouse_ck + elasticityDelta);
  const expectedPostThuFreight = currentFreightMode === 'PEAK' ? Math.max(100, bestQuote.freight_fee - 60) : bestQuote.freight_fee;
  const expectedPostThuNetCk = Math.max(150, expectedPostThuWarehouseCk - expectedPostThuFreight);

  let predictedNext24hTrend = 'Đi ngang';
  let reasoning = '';
  if (deltaP > 0) {
    predictedNext24hTrend = 'Bị bóp thêm trước 15h T5';
    reasoning = `Dự báo tăng ${deltaP}đ/L: Đầu mối đang bóp chiết khấu kho, sau 15h Thứ Năm CK kho có thể co hẹp thêm ~${Math.abs(elasticityDelta)}đ.`;
  } else if (deltaP < 0) {
    predictedNext24hTrend = 'Bung mạnh xả kho';
    reasoning = `Dự báo giảm ${Math.abs(deltaP)}đ/L: Đầu mối đang bung CK xả hàng trước T5, sau 15h Thứ Năm CK sẽ nới rộng thêm ~${elasticityDelta}đ.`;
  } else {
    reasoning = `Thị trường thế giới đi ngang, chiết khấu dự kiến duy trì ổn định quanh ${bestCurrentNetCk}đ/L.`;
  }

  return {
    all_quotes_ranked: validQuotes,
    sortedQuotes: validQuotes,
    best_quote: bestQuote,
    bestQuote: bestQuote,
    best_current_net_ck: bestCurrentNetCk,
    predicted_next_24h_trend: predictedNext24hTrend,
    expected_post_thu_warehouse_ck: expectedPostThuWarehouseCk,
    expected_post_thu_freight: expectedPostThuFreight,
    expected_post_thu_net_ck: expectedPostThuNetCk,
    expectedPostThuNetCk: expectedPostThuNetCk,
    elasticity_delta: elasticityDelta,
    elasticityDelta: elasticityDelta,
    reasoning,
  };
}

/**
 * 4. Đánh giá Lợi thế Nhập Trước Thứ Năm & Đưa Ra Quyết Định Nhập Hàng Chuẩn Thực Chiến
 */
export function evaluateImportDecision(params = {}) {
  const {
    burnMetrics,
    bestQuote,
    expectedPostThuNetCk: expectedNetInput,
    deltaP = 0,
    daysUntilThu: daysUntilThuInput,
    annualInterestRate = 7.5,
    internalLossNormPct = 0.12,
  } = params;

  const bestCurrentNetCk = Number(
    params.bestCurrentNetCk ??
    bestQuote?.net_discount ??
    bestQuote?.net_ck ??
    1000
  );

  const expectedPostThuNetCk = Number(
    expectedNetInput ??
    params.expected_post_thu_net_ck ??
    (bestCurrentNetCk - 150)
  );

  const daysUntilThu = Number(daysUntilThuInput ?? params.daysUntilThu ?? 3);
  const safeCapacityRemaining = Number(
    burnMetrics?.emptySpaceSafe ??
    burnMetrics?.safe_capacity_remaining ??
    params.safeCapacityRemaining ??
    10000
  );

  const projectedStockAtThu = Number(
    burnMetrics?.projectedStockAtThu15h ??
    burnMetrics?.projected_stock_at_thu_15h ??
    params.projectedStockAtThu ??
    5000
  );

  const deadStock10Pct = Number(
    burnMetrics?.deadStock10Pct ??
    burnMetrics?.dead_stock_10pct ??
    params.deadStock10Pct ??
    1500
  );

  const minSafetyLitersNeeded = Number(
    burnMetrics?.minSafetyLitersNeeded ??
    burnMetrics?.min_safety_liters_needed ??
    params.minSafetyLitersNeeded ??
    0
  );

  const currentRetailPrice = Number(params.currentRetailPrice || 22000);

  // 1. Chi phí vốn (lãi vay TK 341 trên số ngày tồn qua Thứ Năm)
  const days = Math.max(0.5, Number(daysUntilThu || 1));
  const capitalCostPerLiter = Math.round((currentRetailPrice * (annualInterestRate / 100) / 365) * days);

  // 2. Chi phí hao hụt tồn chứa phụ thêm
  const lossCostPerLiter = Math.round(currentRetailPrice * (internalLossNormPct / 100) * 0.25);

  // 3. Lợi thế ròng nhập TRƯỚC 15h Thứ Năm (đ/Lít)
  // net_advantage = (CK hiện hành + Chênh lệch giá tăng) - CK dự đoán sau T5 - (Lãi vay + Hao hụt)
  const netAdvantagePreThu = Math.round(
    (bestCurrentNetCk + Number(deltaP || 0)) - expectedPostThuNetCk - (capitalCostPerLiter + lossCostPerLiter)
  );

  // 4. Quy đổi tiền thật
  const profitFor20kTruck = Math.round(netAdvantagePreThu * 20000);
  const profitForSafeCapacity = Math.round(netAdvantagePreThu * safeCapacityRemaining);

  // 5. Phân nhóm 4 quyết định thực chiến
  let actionCode = 'NEUTRAL_REPLENISH';
  let actionBadge = 'Nhập cuốn chiếu an toàn';
  let actionColor = 'bg-teal-50 text-teal-800 border-teal-300';
  let recommendedLiters = Math.min(20000, safeCapacityRemaining);
  let rationale = '';

  const isDryRisk = projectedStockAtThu < deadStock10Pct;

  if (isDryRisk && netAdvantagePreThu <= 0) {
    actionCode = 'FORCE_TOPUP_PREVENT_DRY';
    actionBadge = 'Nhập khẩn cấp chống đứt hàng';
    actionColor = 'bg-rose-100 text-rose-900 border-rose-300 font-extrabold';
    recommendedLiters = minSafetyLitersNeeded;
    rationale = `Bồn có nguy cơ hụt dưới ngưỡng an toàn 10% trước 15h T5. Cần châm tối thiểu ${recommendedLiters.toLocaleString('vi-VN')} Lít để duy trì bán hàng.`;
  } else if (netAdvantagePreThu >= 50 && safeCapacityRemaining >= 2000) {
    actionCode = 'BUY_FULL_BEFORE_THU';
    actionBadge = 'Ôm bồn tối đa trước Thứ Năm';
    actionColor = 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold';
    recommendedLiters = safeCapacityRemaining;
    rationale = `Lợi thế ròng đạt +${netAdvantagePreThu} đ/Lít (lời thêm ${profitFor20kTruck.toLocaleString('vi-VN')} ₫/xe 20K). Khuyến nghị gom đầy bồn trước 15h Thứ Năm!`;
  } else if (netAdvantagePreThu <= -50 && !isDryRisk) {
    actionCode = 'WAIT_AFTER_THU';
    actionBadge = 'Xả cạn - Chờ sau 15h Thứ Năm';
    actionColor = 'bg-amber-50 text-amber-900 border-amber-300 font-bold';
    recommendedLiters = 0;
    rationale = `Nhập trước Thứ Năm bị thiệt ${Math.abs(netAdvantagePreThu)} đ/Lít (lỗ ${Math.abs(profitFor20kTruck).toLocaleString('vi-VN')} ₫/xe 20K). Khuyến nghị xả cạn, chờ sau 15h Thứ Năm!`;
  } else {
    actionCode = 'NEUTRAL_REPLENISH';
    actionBadge = 'Nhập cuốn chiếu an toàn';
    actionColor = 'bg-teal-50 text-teal-800 border-teal-300 font-semibold';
    recommendedLiters = Math.min(10000, safeCapacityRemaining);
    rationale = `Lợi thế nằm trong vùng trung tính (${netAdvantagePreThu > 0 ? '+' : ''}${netAdvantagePreThu} đ/Lít). Nhập bù định mức bình thường.`;
  }

  return {
    capitalCostPerLiter,
    lossCostPerLiter,
    netAdvantagePreThu,
    netAdvantagePerLiter: netAdvantagePreThu,
    profitFor20kTruck,
    totalPayoff20kTruck: profitFor20kTruck,
    profitForSafeCapacity,
    totalPayoffSafeSpace: profitForSafeCapacity,
    actionCode,
    action: actionCode,
    actionBadge,
    actionLabel: actionBadge,
    actionColor,
    recommendedLiters,
    rationale,
  };
}

/**
 * 5. Bóc tách tin nhắn báo giá Zalo buổi sáng thông minh dùng Regex + fuelMatcher
 */
export function parseSupplierQuoteText(rawText = '', depotFreightMatrix = [], isPeakFreight = false) {
  if (!rawText || typeof rawText !== 'string') return null;

  const text = rawText.trim();
  const lower = text.toLowerCase();

  // 1. Nhận diện Nhà cung cấp
  let supplierName = 'Hoàng Gia Energy';
  if (lower.includes('hoàng gia') || lower.includes('hoang gia')) {
    supplierName = 'Năng Lượng Hoàng Gia';
  } else if (lower.includes('petrolimex') || lower.includes('kv2') || lower.includes('bình phong phú')) {
    supplierName = 'Petrolimex Sài Gòn (KV2)';
  } else if (lower.includes('saigon petro') || lower.includes('sp') || lower.includes('sài gòn petro')) {
    supplierName = 'Saigon Petro (SP)';
  } else if (lower.includes('pvoil') || lower.includes('dầu việt nam')) {
    supplierName = 'PVOIL Miền Nam';
  } else if (lower.includes('nam sông hậu') || lower.includes('nsh')) {
    supplierName = 'Nam Sông Hậu (NSH)';
  } else if (lower.includes('hải hà') || lower.includes('hai ha')) {
    supplierName = 'Hải Hà Petro';
  }

  // 2. Nhận diện Kho nhận hàng
  let depotId = 'depot-nhabe';
  let depotName = 'Tổng kho Nhà Bè';
  if (lower.includes('cát lái') || lower.includes('cat lai')) {
    depotId = 'depot-catlai';
    depotName = 'Kho Cát Lái';
  } else if (lower.includes('phước khánh') || lower.includes('phuoc khanh') || lower.includes('đồng nai')) {
    depotId = 'depot-phuoc-khanh';
    depotName = 'Kho Phước Khánh';
  } else if (lower.includes('vũng tàu') || lower.includes('vung tau')) {
    depotId = 'depot-vungtau';
    depotName = 'Kho Nội bộ / Khác';
  }

  // 3. Cước vận chuyển
  const depotConfig = (depotFreightMatrix || []).find((d) => d.id === depotId);
  let freightFee = isPeakFreight
    ? (depotConfig?.peak_freight || 230)
    : (depotConfig?.normal_freight || 150);

  // Thử tìm cước ghi rõ trong tin nhắn: "cước 180", "cước: 150", "cước vc 200đ"
  const freightMatch = text.match(/cước[^\d]*(\d{2,3})\s*(?:đ|d|vnd)?/i);
  if (freightMatch && freightMatch[1]) {
    const parsedFreight = parseInt(freightMatch[1], 10);
    if (parsedFreight >= 80 && parsedFreight <= 350) {
      freightFee = parsedFreight;
    }
  }

  // 4. Bóc tách chiết khấu 4 mặt hàng chuẩn công ty (Xăng E10 RON 95-III, E10 RON 95-V, DO 0.05S, DO 0.001S)
  const items = {
    'RON95-E10':   { warehouse_ck: 1150, freight_fee: freightFee, net_ck: 1150 - freightFee },
    'RON95-E10-V': { warehouse_ck: 1150, freight_fee: freightFee, net_ck: 1150 - freightFee },
    'DO-005S':     { warehouse_ck: 1250, freight_fee: freightFee, net_ck: 1250 - freightFee },
    'DO-0001S':    { warehouse_ck: 1300, freight_fee: freightFee, net_ck: 1300 - freightFee },
  };

  const lines = text.split(/[\n,;]+/);
  lines.forEach((line) => {
    const numMatch = line.match(/(?:[:=\s\-])\s*([0-9]{3,4})/);
    if (!numMatch) return;
    const val = parseInt(numMatch[1], 10);
    if (val < 200 || val > 3000) return;

    const matched = matchFuelItem(line);
    if (matched.is_fuel) {
      if (matched.fuel_type === 'DO_0001S') {
        items['DO-0001S'] = { warehouse_ck: val, freight_fee: freightFee, net_ck: val - freightFee };
      } else if (matched.fuel_type === 'DO_005S') {
        items['DO-005S'] = { warehouse_ck: val, freight_fee: freightFee, net_ck: val - freightFee };
      } else if (matched.fuel_type === 'RON95_V') {
        items['RON95-E10-V'] = { warehouse_ck: val, freight_fee: freightFee, net_ck: val - freightFee };
      } else if (matched.fuel_type === 'RON95_III') {
        items['RON95-E10'] = { warehouse_ck: val, freight_fee: freightFee, net_ck: val - freightFee };
      }
    }
  });

  const discounts = {
    RON95_III: items['RON95-E10']?.warehouse_ck || 1150,
    RON95_V: items['RON95-E10-V']?.warehouse_ck || 1150,
    DO_005S: items['DO-005S']?.warehouse_ck || 1250,
    DO_0001S: items['DO-0001S']?.warehouse_ck || 1300,
  };

  return {
    supplier_name: supplierName,
    depot_id: depotId,
    depot_name: depotName,
    freight_fee: freightFee,
    is_peak_freight: Boolean(isPeakFreight),
    items,
    discounts,
    raw_text: text,
    raw_message: text,
  };
}

/**
 * Phân tích Tín hiệu GCS Đối nghịch Đầu mối (Giá Cơ Sở ↔ Chiết khấu Kho)
 * @param {string} itemCode 'RON95-E10' | 'RON92-E5' | 'DO-005S' | 'DO-0001S'
 * @param {object} gcsRow { gcs_06, gnk_today, forecast_profit_loss }
 * @param {number} currentRetailPrice Giá bán lẻ hiện hành (VND/L)
 * @param {number} bestCurrentWarehouseCk Chiết khấu kho tốt nhất hôm nay (VND/L)
 * @param {number} baselineCk Mức chiết khấu cân bằng chuẩn (mặc định 1000đ/L)
 */
export function analyzeGcsInverseSignal(
  itemCode,
  gcsRow = {},
  currentRetailPrice = 0,
  bestCurrentWarehouseCk = 0,
  baselineCk = 1000
) {
  const fpl = Number(gcsRow?.forecast_profit_loss || 0);
  const retailPrice = Number(currentRetailPrice || 0);
  const warehouseCk = Number(bestCurrentWarehouseCk || 0);
  const baseCk = Number(baselineCk || 1000);

  // 1. Quy luật đảo dấu chuẩn ngành:
  // GCS LỜI (>0) -> Dự báo GBL GIẢM (delta_p < 0)
  // GCS LỖ (<0)  -> Dự báo GBL TĂNG (delta_p > 0)
  const predicted_delta_p = -fpl;

  // 2. Giá GCS ước tính
  const estimated_gcs_price = retailPrice - fpl;

  // 3. Áp lực đầu mối (Pressure label)
  let pressure_label = 'Đi ngang / Cân bằng';
  let supplier_trend = 'Đi ngang';
  if (fpl > 50) {
    pressure_label = `Đầu mối LỜI (+${fpl}đ) → GBL dễ GIẢM`;
    supplier_trend = 'Bung CK xả kho';
  } else if (fpl < -50) {
    pressure_label = `Đầu mối LỖ (${fpl}đ) → GBL dễ TĂNG`;
    supplier_trend = 'Siết/bóp mạnh CK';
  }

  // 4. Độ vênh thực tế giữa Áp lực GCS và CK Đầu mối hôm nay (ck_arbitrage_signal)
  let signal_badge = {
    label: 'Theo dõi biến động',
    color: 'slate',
    action: 'NEUTRAL',
    tag: 'THEO DÕI',
  };

  if (fpl < -100) {
    // Đầu mối đang LỖ (GBL sắp TĂNG)
    if (warehouseCk + predicted_delta_p > baseCk + 80) {
      signal_badge = {
        label: 'Đầu mối chưa bóp kịp — Gom trước T5',
        color: 'emerald',
        action: 'BUY_PRE_THU',
        tag: 'GOM HÀNG SỚM',
      };
    } else if (warehouseCk + predicted_delta_p < baseCk - 80) {
      signal_badge = {
        label: 'Đầu mối bóp quá tay — Đợi qua 15h T5',
        color: 'amber',
        action: 'WAIT_POST_THU',
        tag: 'CHỜ SAU T5',
      };
    } else {
      signal_badge = {
        label: 'Đầu mối đang bóp dần CK',
        color: 'blue',
        action: 'MONITOR',
        tag: 'BÓP DẦN CK',
      };
    }
  } else if (fpl > 100) {
    // Đầu mối đang LỜI (GBL sắp GIẢM)
    if (warehouseCk > Math.abs(predicted_delta_p) + baseCk) {
      signal_badge = {
        label: 'Đầu mối xả mạnh — Nhập bán kịp trước 15h',
        color: 'emerald',
        action: 'FLUSH_BUY',
        tag: 'XẢ MẠNH - BÁN NHANH',
      };
    } else {
      signal_badge = {
        label: 'Cẩn thận lỗ tồn kho — Giữ bồn thấp chờ T5',
        color: 'rose',
        action: 'KEEP_LOW_STOCK',
        tag: 'GIỮ BỒN THẤP',
      };
    }
  }

  return {
    itemCode,
    gcs_06: Number(gcsRow?.gcs_06 || 0),
    gnk_today: Number(gcsRow?.gnk_today || 0),
    forecast_profit_loss: fpl,
    predicted_delta_p,
    estimated_gcs_price,
    pressure_label,
    supplier_trend,
    signal_badge,
    is_fpl_positive: fpl > 0,
    is_fpl_negative: fpl < 0,
  };
}

export const DEFAULT_GCS_RETAIL_PRICES_ZONE1 = {
  'RON95-E10': 19100,
  'RON95-E10-V': 19500,
  'RON92-E5': 18570,
  'DO-005S': 26340,
  'DO-0001S': 28140,
};

const round2 = (num) => {
  const n = Number(num);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

const toFinite = (val, fallback = 0) => {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
};

/**
 * Khớp linh hoạt Giá bán lẻ Vùng 1 hiện hành từ Điều hành giá (currentRetailPrices)
 * và danh mục mặt hàng (fuelCategories), fallback an toàn về giá đã lưu / mặc định.
 */
export function resolveGcsRetailPrices({
  currentRetailPrices = {},
  fuelCategories = [],
  gcsRows = {},
} = {}) {
  const resolved = { ...DEFAULT_GCS_RETAIL_PRICES_ZONE1 };

  // 1. Lấy từ gcsRows nếu đã lưu sẵn giá hợp lệ (> 0)
  for (const code of Object.keys(DEFAULT_GCS_RETAIL_PRICES_ZONE1)) {
    const saved = toFinite(gcsRows?.[code]?.retail_price, 0);
    if (saved > 0) resolved[code] = saved;
  }

  // 2. Lấy từ danh mục mặt hàng (fuelCategories) nếu DB đã khởi tạo và có giá Vùng 1 > 0
  if (Array.isArray(fuelCategories)) {
    fuelCategories.forEach((cat) => {
      if (!cat || cat.is_active === false) return;
      const code = String(cat.item_code || '').toUpperCase();
      const name = String(cat.item_name || '').toUpperCase();
      const price = toFinite(
        cat.retail_price_zone1 ?? cat.zone1_price ?? cat.unit_price,
        0
      );
      if (price <= 0) return;

      if (
        code.includes('RON95-E10-V') ||
        code.includes('RON95-M5') ||
        code === 'RON95_V' ||
        code === 'RON95-V' ||
        /(?:RON\s*95|E10).*(?:MỨC\s*5|MUC\s*5|-V\b|\bV\b|M5\b)/.test(`${code} ${name}`)
      ) {
        resolved['RON95-E10-V'] = price;
      } else if (code.includes('RON95') || name.includes('RON 95') || name.includes('RON95') || code.includes('E10')) {
        resolved['RON95-E10'] = price;
      } else if (code.includes('RON92') || code.includes('E5') || name.includes('RON 92') || name.includes('E5')) {
        resolved['RON92-E5'] = price;
      } else if (code.includes('005S') || code.includes('0,05S') || name.includes('0,05S') || name.includes('0.05S')) {
        resolved['DO-005S'] = price;
      } else if (code.includes('0001S') || code.includes('0,001S') || name.includes('0,001S') || name.includes('0.001S')) {
        resolved['DO-0001S'] = price;
      }
    });
  }

  // 3. Ưu tiên cao nhất từ Điều hành giá (currentRetailPrices - Đã phát hành / Điều chỉnh giá)
  const mapFromCurrent = [
    { gcsCode: 'RON95-E10', keys: ['RON95-E10-M3_ZONE1', 'RON95-E10-M3', 'RON95_III_ZONE1', 'RON95_III'] },
    { gcsCode: 'RON95-E10-V', keys: ['RON95-E10-V_ZONE1', 'RON95-E10-V', 'RON95-M5_ZONE1', 'RON95-M5', 'RON95_V_ZONE1', 'RON95_V'] },
    { gcsCode: 'RON92-E5', keys: ['E5_RON92_ZONE1', 'E5_RON92'] },
    { gcsCode: 'DO-005S', keys: ['DO_005S_ZONE1', 'DO_005S'] },
    { gcsCode: 'DO-0001S', keys: ['DO_0001S_ZONE1', 'DO_0001S'] },
  ];
  mapFromCurrent.forEach(({ gcsCode, keys }) => {
    for (const k of keys) {
      const val = toFinite(currentRetailPrices?.[k], 0);
      if (val > 0) {
        resolved[gcsCode] = val;
        break;
      }
    }
  });

  return resolved;
}

/**
 * Chuẩn hóa state dùng chung cho khối GCS & Đối nghịch đầu mối (lưu trong market_snapshots key GCS_MARKET_STATE).
 */
export function normalizeGcsMarketState(raw = {}, fallbackBulletin = {}) {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  const fb = fallbackBulletin && typeof fallbackBulletin === 'object' ? fallbackBulletin : {};
  const fbMops = fb.mops || {};
  const rawMops = safeRaw.baseMops || fbMops || {};

  const normMopsItem = (item, fbItem) => ({
    price: round2(toFinite(item?.price, toFinite(fbItem?.price, 0))),
    change: round2(toFinite(item?.change, toFinite(fbItem?.change, 0))),
  });

  const baseMops = {
    mg95: normMopsItem(rawMops.mg95, fbMops.mg95),
    mg92: normMopsItem(rawMops.mg92, fbMops.mg92),
    do_500ppm: normMopsItem(rawMops.do_500ppm || rawMops.do500, fbMops.do_500ppm),
    do_10ppm: normMopsItem(rawMops.do_10ppm || rawMops.do10, fbMops.do_10ppm),
    vcb_sell: {
      price: Math.round(toFinite(rawMops.vcb_sell?.price, toFinite(fbMops.vcb_sell?.price, 25900))),
      change: Math.round(toFinite(rawMops.vcb_sell?.change, toFinite(fbMops.vcb_sell?.change, 0))),
    },
    vcb_transfer: {
      price: Math.round(toFinite(rawMops.vcb_transfer?.price, toFinite(fbMops.vcb_transfer?.price, 25490))),
      change: Math.round(toFinite(rawMops.vcb_transfer?.change, toFinite(fbMops.vcb_transfer?.change, 0))),
    },
    brent: normMopsItem(rawMops.brent, fbMops.brent),
    wti: normMopsItem(rawMops.wti, fbMops.wti),
    e100_price: toFinite(safeRaw.e100Price ?? rawMops.e100_price, toFinite(fbMops.e100_price, 17380.85)),
  };

  const fbRows = fb.gcs_rows || {};
  const rawRows = safeRaw.baseRows || safeRaw.gcs_rows || {};
  const baseRows = {};
  ['RON95-E10', 'RON95-E10-V', 'RON92-E5', 'DO-005S', 'DO-0001S'].forEach((code) => {
    const src = rawRows[code] || fbRows[code] || (code === 'RON95-E10-V' ? rawRows['RON95-E10'] || fbRows['RON95-E10'] : {}) || {};
    baseRows[code] = {
      gcs_06: Math.round(toFinite(src.gcs_06, 0)),
      gnk_today: Math.round(toFinite(src.gnk_today, 0)),
      forecast_profit_loss: Math.round(toFinite(src.forecast_profit_loss, 0)),
      retail_price: Math.round(toFinite(src.retail_price, 0)),
    };
  });

  const rawCk = safeRaw.ckKhoNay && typeof safeRaw.ckKhoNay === 'object' ? safeRaw.ckKhoNay : {};
  const ckKhoNay = {};
  ['RON95-E10', 'RON95-E10-V', 'RON92-E5', 'DO-005S', 'DO-0001S'].forEach((code) => {
    if (rawCk[code] !== undefined && rawCk[code] !== null && rawCk[code] !== '') {
      const n = Number(rawCk[code]);
      if (Number.isFinite(n)) ckKhoNay[code] = Math.round(n);
    }
  });

  return {
    baseMops,
    mopsDate: String(safeRaw.mopsDate || safeRaw.bulletin_date || fb.bulletin_date || '2026-11-17'),
    periodLabel: String(safeRaw.periodLabel || safeRaw.forecast_thu_date || fb.forecast_thu_date || '2026-11-19'),
    e100Price: baseMops.e100_price,
    isVcbManualOverride: Boolean(safeRaw.isVcbManualOverride ?? safeRaw.vcbManualOverride),
    manualVcb: {
      price: Math.round(toFinite(safeRaw.manualVcb?.price, baseMops.vcb_sell.price)),
      change: Math.round(toFinite(safeRaw.manualVcb?.change, baseMops.vcb_sell.change)),
    },
    ckKhoNay,
    baseRows,
    useLiveMopsEstimate: Boolean(safeRaw.useLiveMopsEstimate),
    updatedAt: safeRaw.updatedAt || fb.updated_at || null,
    ...(safeRaw.__isDefaultSeed === true ? { __isDefaultSeed: true } : {}),
  };
}

/**
 * Tính MOPS hiển thị, VCB hiệu lực và 4 dòng GCS (kèm ước tính Intraday theo RB=F / HO=F & VCB Live).
 * Không ghi đè MOPS gốc (baseMops). An toàn tuyệt đối nếu thiếu dữ liệu (không sinh NaN).
 */
export function computeEffectiveGcsState({
  gcsState = {},
  activeTickers = {},
} = {}) {
  const state = normalizeGcsMarketState(gcsState);
  const { baseMops, baseRows, useLiveMopsEstimate, isVcbManualOverride, manualVcb } = state;

  const tickerVcbPrice = toFinite(activeTickers?.usdVnd?.price, 0);
  const tickerVcbChange = toFinite(activeTickers?.usdVnd?.change24hVnd, 0);
  const useLiveVcb = !isVcbManualOverride && tickerVcbPrice > 0;

  const effectiveVcb = useLiveVcb
    ? {
        price: Math.round(tickerVcbPrice),
        change: Math.round(tickerVcbChange),
        source: 'LIVE',
      }
    : {
        price: Math.round(toFinite(isVcbManualOverride ? manualVcb?.price : baseMops.vcb_sell?.price, 25900)),
        change: Math.round(toFinite(isVcbManualOverride ? manualVcb?.change : baseMops.vcb_sell?.change, 0)),
        source: isVcbManualOverride ? 'MANUAL' : 'BASE',
      };

  const rbobPct = toFinite(activeTickers?.rbob?.change24hPct, 0);
  const gasoilPct = toFinite(activeTickers?.gasoil?.change24hPct, 0);

  const calcEstimatedMops = (baseItem, pct) => {
    const basePrice = toFinite(baseItem?.price, 0);
    if (!useLiveMopsEstimate || basePrice <= 0) {
      return {
        price: round2(basePrice),
        change: round2(toFinite(baseItem?.change, 0)),
      };
    }
    const estPrice = round2(basePrice * (1 + pct / 100));
    return {
      price: estPrice,
      change: round2(estPrice - basePrice),
    };
  };

  const displayMops = {
    ...baseMops,
    mg95: calcEstimatedMops(baseMops.mg95, rbobPct),
    mg92: calcEstimatedMops(baseMops.mg92, rbobPct),
    do_500ppm: calcEstimatedMops(baseMops.do_500ppm, gasoilPct),
    do_10ppm: calcEstimatedMops(baseMops.do_10ppm, gasoilPct),
    vcb_sell: {
      price: effectiveVcb.price,
      change: effectiveVcb.change,
    },
    e100_price: state.e100Price,
  };

  // Quy đổi chênh lệch chi phí giá vốn CIF giữa (effectiveMops, effectiveVcb) và (baseMops, baseVcb)
  // Công thức: deltaCost = ((effectiveMops * effectiveVcb) - (baseMops * baseVcb)) / 158.987 * taxMultiplier
  // Trong đó 158.987 lít/thùng; taxMultiplier = tỷ lệ phối trộn xăng nền (0.95 cho E5, 1.0 cho mặt hàng còn lại) * VAT 10% (1.10)
  const LITERS_PER_BBL = 158.987;
  const VAT_FACTOR = 1.1;
  const baseVcbPrice = toFinite(baseMops.vcb_sell?.price, effectiveVcb.price);

  const rowMapping = [
    { itemCode: 'RON95-E10', fuelKey: 'RON95_III', baseMopsVal: baseMops.mg95.price, dispMopsVal: displayMops.mg95.price, blend: 1.0 },
    { itemCode: 'RON95-E10-V', fuelKey: 'RON95_V', baseMopsVal: baseMops.mg95.price, dispMopsVal: displayMops.mg95.price, blend: 1.0 },
    { itemCode: 'RON92-E5', fuelKey: 'E5_RON92', baseMopsVal: baseMops.mg92.price, dispMopsVal: displayMops.mg92.price, blend: 0.95 },
    { itemCode: 'DO-005S', fuelKey: 'DO_005S', baseMopsVal: baseMops.do_500ppm.price, dispMopsVal: displayMops.do_500ppm.price, blend: 1.0 },
    { itemCode: 'DO-0001S', fuelKey: 'DO_0001S', baseMopsVal: baseMops.do_10ppm.price, dispMopsVal: displayMops.do_10ppm.price, blend: 1.0 },
  ];

  const effectiveRows = {};
  const effectiveDeltaPByFuel = {};
  rowMapping.forEach(({ itemCode, fuelKey, baseMopsVal, dispMopsVal, blend }) => {
    const baseRow = baseRows[itemCode] || { gcs_06: 0, gnk_today: 0, forecast_profit_loss: 0, retail_price: 0 };
    let deltaCostVnd = 0;
    if (baseMopsVal > 0 && dispMopsVal > 0 && baseVcbPrice > 0 && effectiveVcb.price > 0) {
      const taxMultiplier = blend * VAT_FACTOR;
      deltaCostVnd = Math.round(
        (((dispMopsVal * effectiveVcb.price) - (baseMopsVal * baseVcbPrice)) / LITERS_PER_BBL) * taxMultiplier
      );
    }

    const effectiveDbGcs = Math.round(toFinite(baseRow.forecast_profit_loss, 0) - deltaCostVnd);
    const effectiveDeltaP = -effectiveDbGcs;
    effectiveDeltaPByFuel[fuelKey] = effectiveDeltaP;

    effectiveRows[itemCode] = {
      ...baseRow,
      gcs_06: Math.round(toFinite(baseRow.gcs_06, 0) - deltaCostVnd),
      gnk_today: Math.round(toFinite(baseRow.gnk_today, 0) - deltaCostVnd),
      forecast_profit_loss: effectiveDbGcs,
      effective_delta_p: effectiveDeltaP,
      intraday_cost_delta_vnd: deltaCostVnd,
    };
  });

  return {
    bulletin_date: state.mopsDate,
    forecast_thu_date: state.periodLabel,
    mops: displayMops,
    baseMops,
    gcs_rows: effectiveRows,
    baseRows,
    effectiveDeltaPByFuel,
    effectiveVcb,
    baseVcbPrice,
    isVcbLive: useLiveVcb,
    isVcbManualOverride: state.isVcbManualOverride,
    useLiveMopsEstimate,
    ckKhoNay: state.ckKhoNay,
    updated_at: state.updatedAt,
  };
}
