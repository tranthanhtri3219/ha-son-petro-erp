/**
 * cogsEngine.js - Engine Giá vốn Xuất kho BQGQ Duy Nhất & Hao hụt Định mức (2.12–2.16, 6.6, 6.7, K2, K7)
 *
 * Nguyên tắc:
 * 1. Một nguồn công thức duy nhất dùng chung cho Preview, Chốt chính (calculateAndPostMonthlyCOGS) và Điều chỉnh (runWeightedAverageCogsAdjustment).
 * 2. Cấm tuyệt đối giá dự phòng hardcode (19205/18750/25900/20500/26000/17500/19500) và tồn đầu cứng 15.000L. Thiếu đơn giá -> trả lỗi MISSING_UNIT_COST.
 * 3. Định danh bồn & mặt hàng bằng tank_id/tank_code + fuel_code chuẩn (bao gồm DO_0001S), bỏ khớp tên bồn ('Bồn 4').
 * 4. Dùng nullish ?? cho allowed_loss_percent (giữ nguyên 0%). Hao hụt vượt định mức mặc định tax_non_deductible = true ([B4]).
 * 5. Thừa kiểm kê 3381 tạo trạng thái PENDING_APPROVAL nếu chưa có phê duyệt; chạy lại kỳ đã chốt đảm bảo idempotent hoặc lập chứng từ điều chỉnh GV-BQGQ-ADJ-YYYYMM-n.
 */

import { STANDARD_FUELS } from './fuelMatcher.js';
import { extractFuelMovementsFromInvoice } from './invoiceItemNormalizer.js';
import { resolveLossNormVersion, computeFreight1562Allocation } from './tt99ComplianceEngine.js';
import { getLastDayOfMonth } from './vnDate.js';
import { validateRequiredMonthKey } from './ledgerGuards.js';

export function normalizeFuelKey(raw = '') {
  const s = String(raw || '').trim().toUpperCase().replace(/-/g, '_');
  if (
    s === 'DO_0001S' ||
    s === 'DO_0001S_M5' ||
    s === 'DO0001' ||
    s === 'DO0001S' ||
    s === 'DO0001SV' ||
    s === 'DAU0001S' ||
    s === 'DAU0001SV' ||
    s === 'DAU_0001S'
  ) return 'DO_0001S';
  if (
    s === 'DO_005S' ||
    s === 'DO_005S_M2' ||
    s === 'DO005S' ||
    s === 'DO005' ||
    s === 'DO5S' ||
    s === 'HH00002' ||
    s === 'DO005SII' ||
    s === 'DAU_DO' ||
    s === 'DAUDO'
  ) return 'DO_005S';
  if (
    s === 'RON95_V' ||
    s === 'RON95V' ||
    s === 'RON95_E10_V' ||
    s === 'RON95_E10_M5' ||
    s === 'RON95_M5' ||
    s === 'E10_V' ||
    s === 'E10V' ||
    s === 'E10_95V' ||
    s === 'E1095V' ||
    s === 'A95_V' ||
    s === 'A95V' ||
    s === 'X95_V' ||
    s === 'X95V' ||
    s === 'XANG_A95_V' ||
    s === 'XANG_E10_V'
  ) return 'RON95_V';
  if (
    s === 'E10' ||
    s === 'E10_RON95_III' ||
    s === 'E10_RON95_M3' ||
    s === 'E10RON95III' ||
    s === 'RON95_E10_M3' ||
    s === 'RON95_E10_III' ||
    s === 'XANG_E10' ||
    s === 'XANGE10'
  ) return 'E10_RON95_III';
  if (
    s === 'X95' ||
    s === 'A95' ||
    s === 'A95_III' ||
    s === 'RON95_III' ||
    s === 'RON95_M3' ||
    s === 'RON95' ||
    s === 'RON95III' ||
    s === 'XANG_A95' ||
    s === 'XANG_RON95' ||
    s === 'XANG95'
  ) return 'RON95_III';
  if (
    s === 'E5_RON92' ||
    s === 'RON92_E5_M2' ||
    s === 'E5RON92' ||
    s === 'E5RON92II' ||
    s === 'XANG_E5' ||
    s === 'XANGE5' ||
    s === 'E5'
  ) return 'E5_RON92';
  return s;
}

export function buildFuelUniverse(systemConfig = {}, openingInventory = [], tankDeliveries = [], inventoryBatches = [], tankLogs = []) {
  const baseMap = new Map();
  Object.entries(STANDARD_FUELS).forEach(([k, v]) => {
    baseMap.set(normalizeFuelKey(k), {
      code: normalizeFuelKey(k),
      name: v.fuel_name || k,
    });
  });

  (Array.isArray(systemConfig?.fuelCategories) ? systemConfig.fuelCategories : []).forEach((fc) => {
    if (!fc || fc.is_active === false) return;
    const key = normalizeFuelKey(fc.fuel_type || fc.code || fc.item_code);
    if (key) {
      baseMap.set(key, {
        code: key,
        name: fc.fuel_name || fc.name || fc.short_name || key,
      });
    }
  });

  // Đảm bảo bất kỳ mặt hàng xăng dầu nào phát sinh trong dữ liệu cũng có mặt trong danh mục động
  [...(openingInventory || []), ...(tankDeliveries || []), ...(inventoryBatches || []), ...(tankLogs || [])].forEach((row) => {
    const key = normalizeFuelKey(row?.item_code || row?.fuel_code || row?.fuel_type);
    if (key && baseMap.has(key)) return;
    if (key && (key.startsWith('DO_') || key.startsWith('RON') || key.startsWith('E5') || key.startsWith('E10'))) {
      baseMap.set(key, {
        code: key,
        name: row?.fuel_name || row?.item_name || key,
      });
    }
  });

  return Array.from(baseMap.values());
}

/**
 * Chuẩn hóa số đo bồn theo log_date & tank_id/tank_code/fuel_code (không dùng tank_name.includes('Bồn 4'))
 */
export function computeTankLossMetricsNormalized(log = {}, systemConfig = {}) {
  const opening = Number(log.opening_liters || 0);
  const imported = Number(log.imported_liters || 0);
  const sold = Number(log.egas_sold_liters || 0);
  const actual = Number(log.actual_closing_liters || 0);

  let fallbackRulePct = null;
  if (log.log_date && Array.isArray(systemConfig?.fuelLossNormVersions) && systemConfig.fuelLossNormVersions.length > 0) {
    try {
      const { norms } = resolveLossNormVersion(systemConfig, log.log_date);
      const fk = normalizeFuelKey(log.fuel_type || log.item_code || log.fuel_code);
      const rule = norms.find((n) => normalizeFuelKey(n.fuel_code) === fk);
      if (rule) fallbackRulePct = Number(rule.internal_total_pct ?? rule.tt43_total_pct ?? 0.12);
    } catch {
      fallbackRulePct = null;
    }
  }

  // Giữ nguyên 0 nếu log.allowed_loss_percent === 0 (dùng ??, cấm dùng ||)
  const allowedPct = Number(log.allowed_loss_percent ?? fallbackRulePct ?? 0.12);

  const book_closing = Number((opening + imported - sold).toFixed(3));
  const diff_actual_vs_book = Number((actual - book_closing).toFixed(3));
  const loss_liters = Math.max(0, Number((book_closing - actual).toFixed(3)));
  const totalPool = opening + imported > 0 ? opening + imported : 1;
  const loss_percent = Number(((loss_liters / totalPool) * 100).toFixed(3));
  const is_exceeded = loss_percent > allowedPct;

  return {
    ...log,
    allowed_loss_percent: allowedPct,
    book_closing,
    diff_actual_vs_book,
    loss_liters,
    loss_percent,
    is_exceeded,
  };
}

/**
 * Hàm tính lõi Giá vốn BQGQ 3 luồng duy nhất
 */
export function computeMonthlyCOGSUnified({
  monthKey,
  openingBalances = {},
  tankDeliveries = [],
  inventoryBatches = [],
  shiftLogs = [],
  internalSupplyLogs = [],
  tankLogs = [],
  purchaseInvoices = [],
  salesInvoices = [],
  itemsCatalog = [],
  xmlInputInvoices = [],
  systemConfig = {},
  allowFallbackFromCatalogWhenZeroOutbound = true,
} = {}) {
  const validMonthKey = validateRequiredMonthKey(monthKey);
  if (!validMonthKey) {
    return {
      success: false,
      errorCode: 'MISSING_PERIOD_MONTH',
      message: 'Bắt buộc truyền kỳ kế toán hợp lệ (YYYY-MM) khi tính giá vốn BQGQ!',
    };
  }

  const periodEndDay = getLastDayOfMonth(validMonthKey);
  let lossVersionMeta;
  let activeLossNorms;
  try {
    const resolved = resolveLossNormVersion(systemConfig, periodEndDay);
    lossVersionMeta = resolved.versionMeta;
    activeLossNorms = resolved.norms;
  } catch (err) {
    return {
      success: false,
      errorCode: err.code || 'MISSING_LOSS_NORM_FOR_PERIOD',
      message: err.message,
    };
  }

  const invOpen = Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
  const deliveries = Array.isArray(tankDeliveries) ? tankDeliveries : [];
  const monthDeliveries = deliveries.filter((d) =>
    (d.delivery_date || d.invoice_date || d.created_at || '').startsWith(validMonthKey)
  );
  const batchesAll = Array.isArray(inventoryBatches) ? inventoryBatches : [];
  const monthBatches = batchesAll.filter((b) => (b.import_date || b.created_at || '').startsWith(validMonthKey));

  // Gộp nguồn nhập (tránh đếm trùng nếu inventoryBatch đã liên kết tankDelivery)
  const deliveryFingerprints = new Set(
    monthDeliveries.map(
      (d) =>
        `${d.station_code || d.station_id || ''}_${normalizeFuelKey(d.item_code || d.fuel_code)}_${Number(d.actual_liters ?? d.liters ?? 0)}_${(d.delivery_date || d.invoice_date || '').slice(0, 10)}`
    )
  );
  const uniqueMonthBatches = monthBatches.filter((b) => {
    const fp = `${b.station_code || b.station_id || ''}_${normalizeFuelKey(b.fuel_type || b.item_code)}_${Number(b.volume_liters || 0)}_${(b.import_date || '').slice(0, 10)}`;
    return !b.delivery_id && !deliveryFingerprints.has(fp);
  });

  // Bổ sung nguồn nhập xăng dầu từ purchase_invoices (1561 / INVENTORY_STOCK) chưa có bản ghi tank_deliveries tương ứng (chống tính trùng 2 lần)
  const deliveryPiIds = new Set(
    monthDeliveries.map((d) => d.purchase_invoice_id).filter(Boolean).map(String)
  );
  const deliveryInvNos = new Set(
    monthDeliveries.map((d) => String(d.invoice_no || '').trim()).filter(Boolean)
  );
  const invoiceInboundMovements = [];
  (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((pi) => {
    if (!pi) return;
    const st = String(pi.status || '').toUpperCase();
    if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
    if (!(pi.invoice_date || pi.created_at || '').startsWith(validMonthKey)) return;
    const pm = String(pi.posting_mode || '').toUpperCase();
    if (pm && pm !== 'INVENTORY_STOCK') return;
    if (pi.id && deliveryPiIds.has(String(pi.id))) return;
    if (pi.invoice_no && deliveryInvNos.has(String(pi.invoice_no).trim())) return;
    extractFuelMovementsFromInvoice(pi, itemsCatalog).forEach((mv) => {
      invoiceInboundMovements.push(mv);
    });
  });

  const shifts = Array.isArray(shiftLogs) ? shiftLogs : [];
  const monthShifts = shifts.filter((s) => (s.date || s.shift_date || '').startsWith(validMonthKey));

  // Tổng hợp sản lượng xuất bán từ Hóa đơn bán ra (HĐĐT / sales_invoices) để khớp 100% Doanh thu 5111
  const invoiceOutboundMovements = [];
  (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((si) => {
    if (!si) return;
    const st = String(si.status || '').toUpperCase();
    if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
    if (!(si.invoice_date || si.created_at || '').startsWith(validMonthKey)) return;
    extractFuelMovementsFromInvoice(si, itemsCatalog).forEach((mv) => {
      invoiceOutboundMovements.push(mv);
    });
  });
  const outboundSource =
    invoiceOutboundMovements.length > 0 ? 'SALES_INVOICES' : monthShifts.length > 0 ? 'SHIFT_M16' : 'NONE';
  const mSupply = Array.isArray(internalSupplyLogs)
    ? internalSupplyLogs.filter((s) => (s.log_date || '').startsWith(validMonthKey))
    : [];
  const mTanks = Array.isArray(tankLogs)
    ? tankLogs.filter((t) => (t.log_date || '').startsWith(validMonthKey))
    : [];

  // Map bồn cấu hình chuẩn theo id & tank_code
  const configuredTanks = Array.isArray(systemConfig?.tanks) ? systemConfig.tanks : [];
  const resolveTankFuelCode = (tl) => {
    const direct = normalizeFuelKey(tl.fuel_type || tl.item_code || tl.fuel_code);
    if (direct) return direct;
    const tankDef = configuredTanks.find(
      (tk) =>
        (tl.tank_id && tk.id === tl.tank_id) ||
        (tl.tank_code && tk.tank_code === tl.tank_code)
    );
    return tankDef ? normalizeFuelKey(tankDef.item_code || tankDef.fuel_type) : '';
  };

  const fuelUniverse = buildFuelUniverse(systemConfig, invOpen, monthDeliveries, uniqueMonthBatches, mTanks);
  const missingCostItems = [];

  const details = fuelUniverse.map(({ code, name }) => {
    const openItems = invOpen.filter(
      (i) => normalizeFuelKey(i.item_code || i.fuel_code) === code
    );
    const openQty = openItems.reduce((sum, i) => sum + Number(i.opening_qty || 0), 0);
    const openVal = openItems.reduce((sum, i) => sum + Number(i.opening_value || 0), 0);

    const inDeliveryItems = monthDeliveries.filter(
      (d) => normalizeFuelKey(d.item_code || d.fuel_code || d.fuel_type) === code
    );
    const inBatchItems = uniqueMonthBatches.filter(
      (b) => normalizeFuelKey(b.fuel_type || b.item_code || b.fuel_code) === code
    );

    const inInvoiceItems = invoiceInboundMovements.filter(
      (mv) => normalizeFuelKey(mv.fuel_type || mv.item_code) === code
    );

    const inQty =
      inDeliveryItems.reduce((sum, d) => sum + Number(d.actual_liters ?? d.liters ?? 0), 0) +
      inBatchItems.reduce((sum, b) => sum + Number(b.volume_liters || 0), 0) +
      inInvoiceItems.reduce((sum, mv) => sum + Number(mv.liters || 0), 0);

    const inVal =
      inDeliveryItems.reduce((sum, d) => {
        const pre = d.amount ?? d.pre_tax_amount;
        const dLiters = Number(d.actual_liters ?? d.liters ?? 0);
        if (pre !== undefined && pre !== null && Number(pre) > 0) return sum + Number(pre);
        if (d.unit_price !== undefined && d.unit_price !== null) {
          return sum + dLiters * Number(d.unit_price || 0);
        }
        return sum;
      }, 0) +
      inBatchItems.reduce((sum, b) => {
        const pre = b.total_cost_amount ?? b.pre_tax_amount;
        if (pre !== undefined && pre !== null) return sum + Number(pre);
        if (b.net_cost_per_liter !== undefined && b.net_cost_per_liter !== null) {
          return sum + Number(b.volume_liters || 0) * Number(b.net_cost_per_liter || 0);
        }
        return sum;
      }, 0) +
      inInvoiceItems.reduce((sum, mv) => sum + Number(mv.amount || 0), 0);

    const totalQty = openQty + inQty;
    const totalVal = openVal + inVal;

    // Nguyên tắc phù hợp TT99/2025 & NĐ 70/2025:
    // - Ưu tiên số 1: Sản lượng xuất bán từ Hóa đơn bán ra (HĐĐT / sales_invoices) để khớp 100% Doanh thu 5111.
    // - Fallback sang sản lượng vòi bơm Chốt ca M16 khi tháng chưa hạch toán hóa đơn bán ra (hoặc được yêu cầu rõ).
    // - Sản lượng cấp phát nội bộ (is_internal) luôn lấy từ M16 + nhật ký CPNB.
    let m16SoldQty = 0;
    let internalReadingQty = 0;
    monthShifts.forEach((sh) => {
      const readings = Array.isArray(sh.pumpReadings || sh.nozzle_readings || sh.readings)
        ? sh.pumpReadings || sh.nozzle_readings || sh.readings
        : [];
      readings.forEach((pr) => {
        const prCode = normalizeFuelKey(pr.item_code || pr.fuel_type || pr.fuel_code);
        if (prCode !== code) return;
        const rawQty = Math.max(
          0,
          Number(
            pr.sold_liters ??
              pr.total_liters ??
              pr.volume_liters ??
              Number(pr.closing_meter ?? pr.mech_close ?? pr.end_totalizer ?? 0) -
                Number(pr.opening_meter ?? pr.mech_open ?? pr.start_totalizer ?? 0)
          )
        );
        if (pr.is_internal) {
          internalReadingQty += rawQty;
        } else {
          m16SoldQty += rawQty;
        }
      });
    });

    let invoiceSoldQty = 0;
    if (invoiceOutboundMovements.length > 0) {
      invoiceOutboundMovements.forEach((mv) => {
        if (normalizeFuelKey(mv.fuel_type || mv.item_code) === code) {
          invoiceSoldQty += Number(mv.liters || 0);
        }
      });
      invoiceSoldQty = Number(invoiceSoldQty.toFixed(3));
    }

    const soldQty = invoiceOutboundMovements.length > 0 ? invoiceSoldQty : m16SoldQty;

    // Luồng Xuất bán + Hao hụt định mức TT43
    const matchedLossRule = (activeLossNorms || []).find((n) => normalizeFuelKey(n.fuel_code) === code);
    const normPctVal = Number(matchedLossRule?.tt43_total_pct ?? 0.2);
    const lossNormLiters = Math.round(soldQty * (normPctVal / 100));
    const commercialQty = soldQty + lossNormLiters;

    // Luồng Cấp phát nội bộ (CPNB)
    let cpnbQty = internalReadingQty;
    if (code === 'E5_RON92') {
      cpnbQty += mSupply.reduce((s, log) => s + Number(log.e5_dispensed || 0), 0);
    } else if (code === 'DO_005S') {
      cpnbQty += mSupply.reduce((s, log) => s + Number(log.do_dispensed || 0), 0);
    } else {
      cpnbQty += mSupply
        .filter((log) => normalizeFuelKey(log.item_code || log.fuel_type) === code)
        .reduce((s, log) => s + Number(log.liters || log.qty || 0), 0);
    }

    // Luồng Hao hụt VƯỢT định mức & Thừa kiểm kê bồn ngầm (dùng ?? giữ nguyên 0%)
    let excessLossQty = 0;
    let surplusQty = 0;
    let minAppliedLossPct = null;

    mTanks
      .filter((tl) => resolveTankFuelCode(tl) === code)
      .forEach((tl) => {
        const openL = Number(tl.opening_liters || 0);
        const impL = Number(tl.imported_liters || 0);
        const soldL = Number(tl.egas_sold_liters || 0);
        const actL = Number(tl.actual_closing_liters || 0);
        const allowedPctVal = Number(tl.allowed_loss_percent ?? matchedLossRule?.tt43_total_pct ?? 0.12);
        if (minAppliedLossPct === null) minAppliedLossPct = allowedPctVal;

        const bookClosing = openL + impL - soldL;
        const diff = bookClosing - actL;
        const allowedL = soldL * (allowedPctVal / 100);
        if (diff > allowedL) {
          excessLossQty += Math.round(diff - allowedL);
        } else if (actL > bookClosing) {
          surplusQty += Math.round(actL - bookClosing);
        }
      });

    const totalOutboundQty = commercialQty + cpnbQty + excessLossQty;
    const hasPositiveUnitCost = totalQty > 0 && totalVal > 0;
    const needsUnitCost = totalOutboundQty > 0 || surplusQty > 0;

    if (needsUnitCost && !hasPositiveUnitCost) {
      missingCostItems.push({
        item_code: code,
        item_name: name,
        outbound_qty: totalOutboundQty,
        surplus_qty: surplusQty,
        reason: `Mặt hàng ${code} (${name}) phát sinh xuất/kiểm kê (${totalOutboundQty + surplusQty} L) nhưng thiếu tồn đầu kỳ và đơn giá nhập kho hợp lệ.`,
      });
    }

    const unitCost = hasPositiveUnitCost ? totalVal / totalQty : 0;
    const commercialAmount = Math.round(commercialQty * unitCost);
    const cpnbAmount = Math.round(cpnbQty * unitCost);
    const excessLossAmount = Math.round(excessLossQty * unitCost);
    const surplusAmount = Math.round(surplusQty * unitCost);
    const totalOutboundAmount = commercialAmount + cpnbAmount + excessLossAmount;

    return {
      item_code: code,
      item_name: name,
      opening_qty: openQty,
      opening_value: openVal,
      inbound_qty: inQty,
      inbound_value: inVal,
      total_available_qty: totalQty,
      total_available_value: totalVal,
      unit_cost_bqgq: unitCost,
      sold_qty: soldQty,
      loss_norm_qty: lossNormLiters,
      allowed_loss_percent_applied: minAppliedLossPct,
      commercial_qty: commercialQty,
      commercial_amount: commercialAmount,
      cpnb_qty: cpnbQty,
      cpnb_amount: cpnbAmount,
      excess_loss_qty: excessLossQty,
      excess_loss_amount: excessLossAmount,
      surplus_qty: surplusQty,
      surplus_amount: surplusAmount,
      total_outbound_qty: totalOutboundQty,
      total_outbound_amount: totalOutboundAmount,
    };
  });

  // 1b. Tính BQGQ cho Dầu nhớt phụ trợ trong itemsCatalog
  const lubeCatalog = (Array.isArray(itemsCatalog) ? itemsCatalog : []).filter(
    (it) => it && it.item_type === 'HANG_HOA' && !it.is_fuel && it.item_group !== 'Xăng dầu thương mại'
  );
  const safePurchases = (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).filter(
    (p) => p && (p.invoice_date || p.created_at || '').startsWith(validMonthKey)
  );
  const safeXmls = (Array.isArray(xmlInputInvoices) ? xmlInputInvoices : []).filter(
    (x) => x && (x.invoice_date || '').startsWith(validMonthKey)
  );

  const lubeDetails = lubeCatalog.map((lube) => {
    const openItems = invOpen.filter((i) => i.item_code === lube.item_code);
    const openQty = openItems.reduce((sum, i) => sum + Number(i.opening_qty || 0), 0);
    const openVal = openItems.reduce((sum, i) => sum + Number(i.opening_value || 0), 0);

    let inQty = 0;
    let inVal = 0;

    monthDeliveries.forEach((d) => {
      if (d.item_code === lube.item_code) {
        inQty += Number(d.quantity || d.liters || 0);
        inVal += Number(d.amount ?? d.pre_tax_amount ?? Number(d.liters || 0) * Number(d.unit_price || 0));
      }
    });

    safePurchases.forEach((p) => {
      if (Array.isArray(p.items)) {
        p.items.forEach((it) => {
          if (it.item_code === lube.item_code) {
            inQty += Number(it.quantity || 0);
            inVal += Number(it.pre_tax_amount ?? it.amount ?? Number(it.quantity || 0) * Number(it.unit_price || 0));
          }
        });
      } else if (p.item_code === lube.item_code) {
        inQty += Number(p.quantity || 0);
        inVal += Number(p.pre_tax_amount ?? p.amount ?? 0);
      }
    });

    safeXmls.forEach((x) => {
      if (x.item_code === lube.item_code) {
        inQty += Number(x.quantity || 0);
        inVal += Number(x.pre_tax_amount || 0);
      }
    });

    const totalQty = openQty + inQty;
    const totalVal = openVal + inVal;

    let soldQty = 0;
    monthShifts.forEach((sh) => {
      const lSales = Array.isArray(sh.lubeSales) ? sh.lubeSales : [];
      lSales.forEach((ls) => {
        if (ls.item_code === lube.item_code) {
          soldQty += Number(ls.quantity || ls.sold_qty || 0);
        }
      });
    });

    if (monthShifts.length === 0 && invoiceOutboundMovements.length > 0) {
      invoiceOutboundMovements.forEach((mv) => {
        if (normalizeFuelKey(mv.fuel_type || mv.item_code) === code) {
          soldQty += Number(mv.liters || 0);
        }
      });
      soldQty = Number(soldQty.toFixed(3));
    }

    const hasPositiveUnitCost = totalQty > 0 && totalVal > 0;
    if (soldQty > 0 && !hasPositiveUnitCost) {
      missingCostItems.push({
        item_code: lube.item_code,
        item_name: lube.item_name,
        outbound_qty: soldQty,
        surplus_qty: 0,
        reason: `Mặt hàng phụ trợ ${lube.item_code} (${lube.item_name}) có xuất bán nhưng thiếu giá trị tồn đầu & nhập kho.`,
      });
    }

    const unitCost = hasPositiveUnitCost ? totalVal / totalQty : 0;
    const commercialAmount = Math.round(soldQty * unitCost);

    return {
      item_code: lube.item_code,
      item_name: lube.item_name,
      unit: lube.unit || 'Chai',
      is_lube: true,
      opening_qty: openQty,
      opening_value: openVal,
      inbound_qty: inQty,
      inbound_value: inVal,
      total_available_qty: totalQty,
      total_available_value: totalVal,
      unit_cost_bqgq: unitCost,
      sold_qty: soldQty,
      loss_norm_qty: 0,
      commercial_qty: soldQty,
      commercial_amount: commercialAmount,
      cpnb_qty: 0,
      cpnb_amount: 0,
      excess_loss_qty: 0,
      excess_loss_amount: 0,
      surplus_qty: 0,
      surplus_amount: 0,
      total_outbound_qty: soldQty,
      total_outbound_amount: commercialAmount,
    };
  });

  if (missingCostItems.length > 0 && !allowFallbackFromCatalogWhenZeroOutbound) {
    // Luôn dừng khi thiếu đơn giá cho mặt hàng có xuất
  }
  if (missingCostItems.length > 0) {
    return {
      success: false,
      errorCode: 'MISSING_UNIT_COST',
      missingCostItems,
      message: `MISSING_UNIT_COST: Thiếu đơn giá tồn đầu/nhập kho cho ${missingCostItems.map((m) => m.item_code).join(', ')} — Dừng tính giá vốn để tránh ghi giá đoán!`,
      monthKey: validMonthKey,
      lossVersionMeta,
      details: [...details, ...lubeDetails],
    };
  }

  const allDetails = [...details, ...lubeDetails];
  const totalCommercialAmount = allDetails.reduce((sum, d) => sum + d.commercial_amount, 0);
  const totalCpnbAmount = allDetails.reduce((sum, d) => sum + d.cpnb_amount, 0);
  const totalExcessLossAmount = allDetails.reduce((sum, d) => sum + d.excess_loss_amount, 0);
  const totalAllCOGS = totalCommercialAmount + totalCpnbAmount + totalExcessLossAmount;

  // Phân bổ 1562 (cấm mặc định cứng 12.500.000)
  const safeAccs = Array.isArray(openingBalances) ? openingBalances : openingBalances?.accounts || [];
  const op1562 = safeAccs.find((a) => a.account_code === '1562' || a.accountCode === '1562');
  const openingFreight1562 = Number(op1562?.opening_debit ?? op1562?.debitOpening ?? 0);

  let freightStation1 = 0;
  let freightStation2BCC = 0;
  let freightShared = 0;

  const stationList = Array.isArray(systemConfig?.stations) ? systemConfig.stations : [];
  const incurredFreight1562 = safePurchases
    .filter((p) => {
      const isFreight = p.expense_type === 'FREIGHT_1562' || p.debit_account === '1562';
      if (!isFreight) return false;
      const amt = Number(p.pre_tax_amount || p.amount || 0);
      const matchedSt = stationList.find(
        (st) =>
          (p.station_id && String(st.id) === String(p.station_id)) ||
          (p.station_code && (st.station_code === p.station_code || st.code === p.station_code))
      );
      const isBcc = matchedSt
        ? String(matchedSt.ownership_type || '').toUpperCase() === 'BCC'
        : (p.station_code === 'HSP-CH02' || String(p.station_id ?? '') === '2');
      const isOwned = matchedSt
        ? String(matchedSt.ownership_type || '').toUpperCase() !== 'BCC'
        : (p.station_code === 'HSP-CH01' || String(p.station_id ?? '') === '1');
      if (isBcc) {
        freightStation2BCC += amt;
      } else if (isOwned) {
        freightStation1 += amt;
      } else {
        freightShared += amt;
      }
      return true;
    })
    .reduce((sum, p) => sum + Number(p.pre_tax_amount || p.amount || 0), 0);

  const totalExportedLiters = details.reduce(
    (sum, d) => sum + Number(d.commercial_qty || 0) + Number(d.cpnb_qty || 0),
    0
  );
  const totalPoolLiters = details.reduce((sum, d) => sum + Number(d.total_available_qty || 0), 0);
  const totalEndingQty = details.reduce(
    (sum, d) => sum + Math.max(0, Number(d.total_available_qty || 0) - Number(d.total_outbound_qty || 0)),
    0
  );
  const freightAlloc = computeFreight1562Allocation({
    openingFreight1562,
    incurredFreight1562,
    totalExportedLiters,
    totalPoolLiters,
    totalEndingQty,
  });

  const totalSurplusAmount = allDetails.reduce((sum, d) => sum + (d.surplus_amount || 0), 0);
  const totalSurplusQty = allDetails.reduce((sum, d) => sum + (d.surplus_qty || 0), 0);

  return {
    success: true,
    monthKey: validMonthKey,
    outboundSource,
    inboundInvoiceLinesCount: invoiceInboundMovements.length,
    outboundInvoiceLinesCount: invoiceOutboundMovements.length,
    lossVersionMeta,
    details: allDetails,
    fuelDetails: details,
    lubeDetails,
    totalCommercialAmount,
    totalCpnbAmount,
    totalExcessLossAmount,
    totalSurplusAmount,
    totalSurplusQty,
    totalAllCOGS,
    openingFreight1562,
    incurredFreight1562,
    totalFreight1562: openingFreight1562 + incurredFreight1562,
    freightStation1,
    freightStation2BCC,
    freightShared,
    totalExportedLiters,
    totalPoolLiters,
    totalEndingQty,
    freightAllocationRatio: freightAlloc.freightAllocationRatio,
    freightAllocatedToCOGS: freightAlloc.freightAllocatedToCOGS,
    freightEndingBalance: freightAlloc.freightEndingBalance,
    forcedFullWriteoffZeroStock: freightAlloc.forcedFullWriteoffZeroStock,
    grandTotalCOGSWithFreight: totalAllCOGS + freightAlloc.freightAllocatedToCOGS,
  };
}

export function nextCogsAdjustmentVoucherNo(monthKey, existingEntries = []) {
  const ym = String(monthKey || '').replace('-', '');
  const prefix = `GV-BQGQ-ADJ-${ym}-`;
  let maxSeq = 0;
  (Array.isArray(existingEntries) ? existingEntries : []).forEach((e) => {
    const vNo = String(e?.voucher_no || '');
    if (vNo.startsWith(prefix)) {
      const seq = parseInt(vNo.slice(prefix.length), 10);
      if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  });
  return `${prefix}${maxSeq + 1}`;
}

/**
 * Tạo kế hoạch ghi sổ giá vốn BQGQ (idempotent nếu chạy lại không đổi, append-only adjustment nếu có chênh lệch)
 */
export function buildMonthlyCOGSJournalPlan({
  monthKey,
  preview,
  existingEntries = [],
  options = {},
  user = {},
} = {}) {
  const ym = monthKey.replace('-', '');
  const entryDate = getLastDayOfMonth(monthKey);
  const voucherNoCommercial = `GV-BQGQ-${ym}`;
  const voucherNoCpnb = `CPNB-${ym}`;
  const voucherNoExcess = `HHVT-${ym}`;
  const voucherNoFreight = `PB-1562-${ym}`;
  const voucherNoSurplus = `THUA-3381-${ym}`;

  const safeExisting = Array.isArray(existingEntries) ? existingEntries : [];
  const existingCommercial = safeExisting.filter(
    (e) =>
      !e.is_cancelled &&
      String(e.doc_status || 'POSTED').toUpperCase() === 'POSTED' &&
      (e.voucher_no === voucherNoCommercial || String(e.voucher_no || '').startsWith(`GV-BQGQ-ADJ-${ym}-`))
  );

  // Tổng giá vốn thương mại đã hạch toán trước đó (chính + điều chỉnh)
  const postedCommercialNet = existingCommercial.reduce((sum, e) => {
    if (e.debit_account === '632' && e.credit_account === '1561') return sum + Number(e.amount || 0);
    if (e.debit_account === '1561' && e.credit_account === '632') return sum - Number(e.amount || 0);
    return sum;
  }, 0);

  const hasMainPosted = existingCommercial.some((e) => e.voucher_no === voucherNoCommercial);
  const {
    details = [],
    totalCommercialAmount = 0,
    totalCpnbAmount = 0,
    totalExcessLossAmount = 0,
    totalSurplusAmount = 0,
    freightAllocatedToCOGS = 0,
  } = preview || {};

  // Kiểm tra idempotency khi chạy lại kỳ đã chốt
  if (hasMainPosted && Math.round(postedCommercialNet) === Math.round(totalCommercialAmount)) {
    return {
      alreadyPosted: true,
      idempotent: true,
      entriesToAppend: [],
      vaultPayloads: [],
      voucherNoCommercial,
    };
  }

  const entriesToAppend = [];
  const vaultPayloads = [];
  const createdBy = user?.name || user?.full_name || 'Kế toán tổng hợp';
  const nowIso = new Date().toISOString();

  // 1. Thương mại 632/1561 (chưa có thì lập chính, đã có chính thì chỉ lập phần chênh lệch GV-BQGQ-ADJ-YYYYMM-n)
  if (!hasMainPosted && totalCommercialAmount > 0) {
    entriesToAppend.push({
      id: `je-cogs-comm-${monthKey}-${Date.now()}`,
      entry_date: entryDate,
      voucher_no: voucherNoCommercial,
      source_module: 'PERIOD_CLOSE',
      source_ref_id: voucherNoCommercial,
      station_code: 'TOAN_CTY',
      description: `Hạch toán giá vốn xuất kho BQGQ tháng ${monthKey} (xuất bán thương mại + hao hụt định mức TT43)`,
      debit_account: '632',
      credit_account: '1561',
      amount: totalCommercialAmount,
      is_auto: true,
      doc_status: 'POSTED',
      created_by: createdBy,
      created_at: nowIso,
    });
    vaultPayloads.push({
      voucher_no: voucherNoCommercial,
      voucher_type: 'NVK',
      voucher_date: entryDate,
      station_id: 'ALL',
      partner_name: 'Kho Xăng Dầu Toàn Công Ty',
      reason: `Xuất kho ghi nhận giá vốn hàng bán BQGQ kỳ tháng ${monthKey}`,
      debit_account: '632',
      credit_account: '1561',
      amount: totalCommercialAmount,
      doc_status: 'POSTED',
    });
  } else if (hasMainPosted && Math.round(totalCommercialAmount - postedCommercialNet) !== 0) {
    const adjDiff = Math.round(totalCommercialAmount - postedCommercialNet);
    const adjVoucherNo = nextCogsAdjustmentVoucherNo(monthKey, [...safeExisting, ...entriesToAppend]);
    const drAcc = adjDiff > 0 ? '632' : '1561';
    const crAcc = adjDiff > 0 ? '1561' : '632';
    entriesToAppend.push({
      id: `je-cogs-adj-${monthKey}-${Date.now()}`,
      entry_date: entryDate,
      voucher_no: adjVoucherNo,
      source_module: 'PERIOD_CLOSE_ADJ',
      source_ref_id: adjVoucherNo,
      station_code: 'TOAN_CTY',
      description: `Điều chỉnh chênh lệch giá vốn BQGQ kỳ ${monthKey} (${adjDiff > 0 ? 'Tăng GV' : 'Giảm GV'}) — giữ nguyên chứng từ gốc ${voucherNoCommercial}`,
      debit_account: drAcc,
      credit_account: crAcc,
      amount: Math.abs(adjDiff),
      is_auto: true,
      doc_status: 'POSTED',
      created_by: createdBy,
      created_at: nowIso,
    });
    vaultPayloads.push({
      voucher_no: adjVoucherNo,
      voucher_type: 'NVK',
      voucher_date: entryDate,
      station_id: 'ALL',
      partner_name: 'Kho Xăng Dầu Toàn Công Ty',
      reason: `Điều chỉnh giá vốn BQGQ kỳ tháng ${monthKey} (${adjVoucherNo})`,
      debit_account: drAcc,
      credit_account: crAcc,
      amount: Math.abs(adjDiff),
      doc_status: 'POSTED',
    });
  }

  // 2. CPNB (append-only nếu chưa có)
  const hasCpnbPosted = safeExisting.some((e) => e.voucher_no === voucherNoCpnb && !e.is_cancelled);
  if (!hasCpnbPosted && totalCpnbAmount > 0) {
    const cpnbAcc = options.cpnbAccount || '641';
    entriesToAppend.push({
      id: `je-cogs-cpnb-${monthKey}-${Date.now() + 1}`,
      entry_date: entryDate,
      voucher_no: voucherNoCpnb,
      source_module: 'PERIOD_CLOSE',
      source_ref_id: voucherNoCpnb,
      station_code: 'TOAN_CTY',
      description: `Xuất xăng dầu dùng nội bộ (CPNB) theo định mức tháng ${monthKey}`,
      debit_account: cpnbAcc,
      credit_account: '1561',
      amount: totalCpnbAmount,
      is_auto: true,
      doc_status: 'POSTED',
      created_by: createdBy,
      created_at: nowIso,
    });
    vaultPayloads.push({
      voucher_no: voucherNoCpnb,
      voucher_type: 'NVK',
      voucher_date: entryDate,
      station_id: 'ALL',
      partner_name: 'Nội bộ Công ty',
      reason: `Xuất xăng dầu dùng nội bộ (CPNB) tháng ${monthKey}`,
      debit_account: cpnbAcc,
      credit_account: '1561',
      amount: totalCpnbAmount,
      doc_status: 'POSTED',
    });
  }

  // 3. Hao hụt VƯỢT định mức (K2: mặc định tax_non_deductible = true, yêu cầu KTT xác nhận)
  const hasExcessPosted = safeExisting.some((e) => e.voucher_no === voucherNoExcess && !e.is_cancelled);
  if (!hasExcessPosted && totalExcessLossAmount > 0) {
    const excessAcc = options.excessLossAccount || (options.isEmployeeCompensation ? '1388' : '632');
    const defaultNonDeductible =
      options.isEmployeeCompensation ? false : options.tax_non_deductible !== undefined ? Boolean(options.tax_non_deductible) : true;
    const isChiefConfirmed = Boolean(options.chiefAccountantConfirmed);
    entriesToAppend.push({
      id: `je-cogs-excess-${monthKey}-${Date.now() + 2}`,
      entry_date: entryDate,
      voucher_no: voucherNoExcess,
      source_module: 'PERIOD_CLOSE',
      source_ref_id: voucherNoExcess,
      station_code: 'TOAN_CTY',
      description: `Hao hụt xăng dầu vượt định mức tháng ${monthKey} ([B4]${isChiefConfirmed ? ' - KTT đã xác nhận' : ' - Chờ KTT xác nhận'})`,
      debit_account: excessAcc,
      credit_account: '1561',
      amount: totalExcessLossAmount,
      is_non_deductible_b4: defaultNonDeductible,
      tax_non_deductible: defaultNonDeductible,
      requires_chief_accountant_confirmation: !isChiefConfirmed,
      chief_accountant_confirmed: isChiefConfirmed,
      is_auto: true,
      doc_status: 'POSTED',
      created_by: createdBy,
      created_at: nowIso,
    });
    vaultPayloads.push({
      voucher_no: voucherNoExcess,
      voucher_type: 'NVK',
      voucher_date: entryDate,
      station_id: 'ALL',
      partner_name: 'Biên bản xử lý hao hụt bồn bể',
      reason: `Xử lý hao hụt xăng dầu vượt định mức tháng ${monthKey}`,
      debit_account: excessAcc,
      credit_account: '1561',
      amount: totalExcessLossAmount,
      doc_status: 'POSTED',
    });
  }

  // 4. Phân bổ 1562
  const hasFreightPosted = safeExisting.some((e) => e.voucher_no === voucherNoFreight && !e.is_cancelled);
  if (!hasFreightPosted && freightAllocatedToCOGS > 0) {
    entriesToAppend.push({
      id: `je-cogs-frt-${monthKey}-${Date.now() + 3}`,
      entry_date: entryDate,
      voucher_no: voucherNoFreight,
      source_module: 'PERIOD_CLOSE',
      source_ref_id: voucherNoFreight,
      station_code: 'TOAN_CTY',
      description: `Phân bổ chi phí thu mua hàng hóa (cước vận chuyển) TK 1562 vào giá vốn TK 632 kỳ ${monthKey}`,
      debit_account: '632',
      credit_account: '1562',
      amount: freightAllocatedToCOGS,
      is_auto: true,
      doc_status: 'POSTED',
      created_by: createdBy,
      created_at: nowIso,
    });
    vaultPayloads.push({
      voucher_no: voucherNoFreight,
      voucher_type: 'NVK',
      voucher_date: entryDate,
      station_id: 'ALL',
      partner_name: 'Phân Bổ Chi Phí Thu Mua Hàng Hóa',
      reason: `Phân bổ cước vận chuyển TK 1562 vào TK 632 kỳ ${monthKey}`,
      debit_account: '632',
      credit_account: '1562',
      amount: freightAllocatedToCOGS,
      doc_status: 'POSTED',
    });
  }

  // 5. Mục 2.16: Thừa kiểm kê 3381 PHẢI QUA PHÊ DUYỆT — không tự động ghi POSTED nếu chưa approveSurplus3381 + approvedBy
  const hasSurplusAlready = safeExisting.some((e) => e.voucher_no === voucherNoSurplus && !e.is_cancelled);
  const surplusApproved = Boolean(options.approveSurplus3381 && options.approvedBy);
  const surplusDocStatus = surplusApproved ? 'POSTED' : 'PENDING_APPROVAL';
  if (!hasSurplusAlready && totalSurplusAmount > 0) {
    entriesToAppend.push({
      id: `je-cogs-surplus-${monthKey}-${Date.now() + 5}`,
      entry_date: entryDate,
      voucher_no: voucherNoSurplus,
      source_module: 'PERIOD_CLOSE',
      source_ref_id: voucherNoSurplus,
      station_code: 'TOAN_CTY',
      description: `Thừa kiểm kê xăng dầu bồn ngầm kỳ ${monthKey} (Thực tế đo > Sổ sách) sang TK 3381${surplusApproved ? '' : ' [Chờ phê duyệt]'}`,
      debit_account: '1561',
      credit_account: '3381',
      amount: totalSurplusAmount,
      is_auto: true,
      doc_status: surplusDocStatus,
      approved_by: surplusApproved ? options.approvedBy : null,
      created_by: createdBy,
      created_at: nowIso,
    });
    vaultPayloads.push({
      voucher_no: voucherNoSurplus,
      voucher_type: 'NVK',
      voucher_date: entryDate,
      station_id: 'ALL',
      partner_name: 'Biên bản kiểm kê bồn bể toàn công ty',
      reason: `Đề nghị ghi nhận thừa kiểm kê xăng dầu bồn bể kỳ ${monthKey}`,
      debit_account: '1561',
      credit_account: '3381',
      amount: totalSurplusAmount,
      doc_status: surplusDocStatus,
    });
  }

  return {
    alreadyPosted: false,
    idempotent: false,
    entriesToAppend,
    vaultPayloads,
    voucherNoCommercial: entriesToAppend[0]?.voucher_no || voucherNoCommercial,
    requiresChiefAccountantConfirmation: totalExcessLossAmount > 0 && !options.chiefAccountantConfirmed,
    pendingSurplus3381Approval: totalSurplusAmount > 0 && !surplusApproved,
    details,
  };
}

/**
 * Tính Giá vốn Xuất kho BQGQ TÁCH RIÊNG THEO TỪNG CỬA HÀNG (CH22 vs CH18) kèm cước 1562 theo từng trạm
 * và tổng hợp hợp nhất lên BCTC toàn Công ty (VAS 02 & TT 99/2025/TT-BTC).
 */
export function computeMonthlyCOGSByStation(params = {}) {
  const {
    stations = [],
    openingBalances = {},
    tankDeliveries = [],
    inventoryBatches = [],
    purchaseInvoices = [],
    purchaseAllocations = [],
    salesInvoices = [],
    shiftLogs = [],
    tankLogs = [],
    allJournalEntries = [],
    ...rest
  } = params;

  const activeStations = (Array.isArray(stations) ? stations : []).filter((s) => s && s.id);
  if (activeStations.length === 0) {
    const unified = computeMonthlyCOGSUnified(params);
    return {
      ...unified,
      byStation: [],
      consolidated: unified,
    };
  }

  const allocsByPiId = new Map();
  (Array.isArray(purchaseAllocations) ? purchaseAllocations : []).forEach((al) => {
    if (!al?.purchase_invoice_id) return;
    const k = String(al.purchase_invoice_id);
    if (!allocsByPiId.has(k)) allocsByPiId.set(k, []);
    allocsByPiId.get(k).push(al);
  });

  const matchesSt = (row, st) => {
    const stId = String(st.id);
    const stCode = String(st.station_code || st.code || '').toUpperCase();
    if (row?.station_id && String(row.station_id) === stId) return true;
    if (row?.station_code && stCode && String(row.station_code).toUpperCase() === stCode) return true;
    if (row?.station_id && stCode && String(row.station_id).toUpperCase() === stCode) return true;
    return false;
  };

  const byStation = activeStations.map((st) => {
    const stId = String(st.id);
    const stCode = st.station_code || st.code || stId;

    // Lọc hóa đơn mua vào (1561 + 1562): nếu có phân bổ xe ghép nhiều trạm -> cắt đúng phần của trạm này
    const stPurchaseInvoices = [];
    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((pi) => {
      if (!pi) return;
      const splits = allocsByPiId.get(String(pi.id));
      if (splits && splits.length > 0) {
        const mySplits = splits.filter((sp) => String(sp.station_id) === stId);
        if (mySplits.length === 0) return;
        const myAmt = mySplits.reduce((s, sp) => s + Number(sp.amount || 0), 0);
        const myRatio = mySplits.reduce((s, sp) => s + Number(sp.ratio_pct || 0), 0) / 100;
        const scaledItems = Array.isArray(pi.items)
          ? pi.items.map((it) => ({
              ...it,
              quantity: Number((Number(it.quantity || 0) * (myRatio > 0 ? myRatio : 1)).toFixed(3)),
              pre_tax_amount: Math.round(Number(it.pre_tax_amount || it.amount || 0) * (myRatio > 0 ? myRatio : 1)),
            }))
          : pi.items;
        stPurchaseInvoices.push({
          ...pi,
          station_id: st.id,
          station_code: stCode,
          subtotal_amount: myAmt,
          pre_tax_amount: myAmt,
          env_tax_amount: 0,
          items: scaledItems,
        });
      } else if (matchesSt(pi, st)) {
        stPurchaseInvoices.push(pi);
      }
    });

    const stOpeningBalances = {
      ...openingBalances,
      inventory: (Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : []).filter((r) =>
        matchesSt(r, st)
      ),
    };

    const cogsResult = computeMonthlyCOGSUnified({
      ...rest,
      stations: [st],
      openingBalances: stOpeningBalances,
      tankDeliveries: (Array.isArray(tankDeliveries) ? tankDeliveries : []).filter((r) => matchesSt(r, st)),
      inventoryBatches: (Array.isArray(inventoryBatches) ? inventoryBatches : []).filter((r) => matchesSt(r, st)),
      purchaseInvoices: stPurchaseInvoices,
      salesInvoices: (Array.isArray(salesInvoices) ? salesInvoices : []).filter((r) => matchesSt(r, st)),
      shiftLogs: (Array.isArray(shiftLogs) ? shiftLogs : []).filter((r) => matchesSt(r, st)),
      tankLogs: (Array.isArray(tankLogs) ? tankLogs : []).filter((r) => matchesSt(r, st)),
      allJournalEntries: (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((r) => matchesSt(r, st)),
    });

    return {
      station_id: st.id,
      station_code: stCode,
      station_name: st.station_name || st.name || stCode,
      cogsResult,
    };
  });

  const validStations = byStation.filter((x) => x.cogsResult?.success);
  const consolidated = {
    success: true,
    monthKey: params.monthKey,
    totalCommercialAmount: validStations.reduce((s, x) => s + Number(x.cogsResult.totalCommercialAmount || 0), 0),
    totalCpnbAmount: validStations.reduce((s, x) => s + Number(x.cogsResult.totalCpnbAmount || 0), 0),
    totalExcessLossAmount: validStations.reduce((s, x) => s + Number(x.cogsResult.totalExcessLossAmount || 0), 0),
    totalAllCOGS: validStations.reduce((s, x) => s + Number(x.cogsResult.totalAllCOGS || 0), 0),
    incurredFreight1562: validStations.reduce((s, x) => s + Number(x.cogsResult.incurredFreight1562 || 0), 0),
    freightAllocatedToCOGS: validStations.reduce((s, x) => s + Number(x.cogsResult.freightAllocatedToCOGS || 0), 0),
    freightEndingBalance: validStations.reduce((s, x) => s + Number(x.cogsResult.freightEndingBalance || 0), 0),
    grandTotalCOGSWithFreight: validStations.reduce(
      (s, x) => s + Number(x.cogsResult.grandTotalCOGSWithFreight || 0),
      0
    ),
  };

  return {
    success: true,
    monthKey: params.monthKey,
    byStation,
    consolidated,
  };
}
