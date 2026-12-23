import React, { useState, useMemo } from 'react';
import { useData } from '../contexts/DataContext';
import { sameStationId } from '../services/stationInfrastructureService';
import { getCurrentMonthVN } from '../utils/vnDate';
import { STANDARD_FUELS } from '../utils/fuelMatcher';
import { normalizeFuelKey } from '../utils/cogsEngine';
import { extractFuelMovementsFromInvoice } from '../utils/invoiceItemNormalizer';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import PrintWatermark from '../components/PrintWatermark';

const FUEL_LABELS = {
  E10_RON95_III: 'Xăng E10 RON 95-III',
  RON95_III: 'Xăng RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng E5 RON 92-II',
  DO_005S: 'Dầu DO 0,05S-II',
  DO_0001S: 'Dầu DO 0,001S-V',
};

export default function InventoryPnL({ setActiveTab }) {
  const {
    stations = [],
    tankLogs = [],
    tankDeliveries = [],
    inventoryBatches = [],
    purchaseInvoices = [],
    salesInvoices = [],
    shiftLogs = [],
    openingBalances = {},
    itemsCatalog = [],
    lubeInventory = [],
    internalSupplyLogs = [],
    currentRetailPrices = {},
    allRequests = [],
    allJournalEntries = [],
    officeCostAllocationConfig,
    runOfficeCostAllocation,
    importLubeStock,
  } = useData();

  const [subTab, setSubTab] = useState('FUEL_PNL'); // FUEL_PNL, LUBE_XNT, CPNB_XNT
  const [stationFilter, setStationFilter] = useState('ALL');
  const [periodMonth, setPeriodMonth] = useState('ALL'); // Mặc định 'ALL' (Cả năm) để luôn thấy ngay hóa đơn nhập/xuất của các tháng quá khứ (VD: 2026-01)
  const [allocationMethod, setAllocationMethod] = useState(
    officeCostAllocationConfig?.method || 'REVENUE'
  ); // 'LITERS' | 'REVENUE' | 'CUSTOM_PCT'
  const [customAllocPct, setCustomAllocPct] = useState({});
  const [showLubeImportModal, setShowLubeImportModal] = useState(false);
  const [lubeImportForm, setLubeImportForm] = useState({ lube_id: 1, add_qty: 10 });

  const formatVND = (num) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));
  const formatLiters = (num) =>
    Number(num || 0).toLocaleString('vi-VN', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });

  // 1. Tính Đơn giá vốn bình quân gia quyền (Weighted Average Cost) cho từng mặt hàng xăng dầu
  const weightedCostByFuel = useMemo(() => {
    const defaults = {
      E10_RON95_III: Number(currentRetailPrices.E10_RON95_III || currentRetailPrices.RON95_III || 21150) - 640,
      RON95_III: Number(currentRetailPrices.RON95_III || 21150) - 640,
      RON95_V: Number(currentRetailPrices.RON95_V || currentRetailPrices.E10_RON95_III || currentRetailPrices.RON95_III || 21550) - 640,
      DO_005S: Number(currentRetailPrices.DO_005S || 28690) - 740,
    };

    const grouped = {};
    inventoryBatches.forEach((b) => {
      if (!grouped[b.fuel_type]) {
        grouped[b.fuel_type] = { totalLiters: 0, totalCost: 0 };
      }
      grouped[b.fuel_type].totalLiters += Number(b.volume_liters || 0);
      grouped[b.fuel_type].totalCost += Number(b.total_cost_amount || 0);
    });

    const result = { ...defaults };
    Object.keys(grouped).forEach((fuel) => {
      if (grouped[fuel].totalLiters > 0) {
        result[fuel] = Math.round(grouped[fuel].totalCost / grouped[fuel].totalLiters);
      }
    });
    return result;
  }, [inventoryBatches, currentRetailPrices]);

  // 2. Xây dựng Bảng Xuất - Nhập - Tồn Xăng dầu thương mại
  const inventoryRows = useMemo(() => {
    return tankLogs
      .filter((log) => stationFilter === 'ALL' || sameStationId(log.station_id, stationFilter))
      .map((log) => {
        const unitCost = Number(weightedCostByFuel[log.fuel_type] || 20000);
        const retailPrice = Number(currentRetailPrices[log.fuel_type] || 21150);

        const openingLiters = Number(log.opening_liters || 0);
        const importedLiters = Number(log.imported_liters || 0);
        const soldLiters = Number(log.egas_sold_liters || 0);
        const actualClosingLiters = Number(log.actual_closing_liters || 0);
        const lossLiters = Number(log.loss_liters || 0);

        const openingValue = openingLiters * unitCost;
        const importedValue = importedLiters * unitCost;
        const cogsValue = soldLiters * unitCost;
        const salesRevenue = soldLiters * retailPrice;
        const grossProfit = salesRevenue - cogsValue;
        const lossValue = lossLiters * unitCost;
        const closingValue = actualClosingLiters * unitCost;

        return {
          ...log,
          unitCost,
          retailPrice,
          openingValue,
          importedValue,
          cogsValue,
          salesRevenue,
          grossProfit,
          lossValue,
          closingValue,
        };
      });
  }, [tankLogs, stationFilter, weightedCostByFuel, currentRetailPrices]);

  // 3. Lãi gộp từ mảng Bán Dầu Nhớt Phụ Trợ (Access, Pro 140, N50, N68)
  const lubeSummary = useMemo(() => {
    return lubeInventory.reduce(
      (acc, item) => {
        const rev = Number(item.sold_qty) * Number(item.unit_price);
        const cost = Number(item.sold_qty) * Number(item.unit_cost);
        const stockVal = Number(item.closing_qty) * Number(item.unit_cost);
        acc.revenue += rev;
        acc.cogs += cost;
        acc.grossProfit += rev - cost;
        acc.stockValue += stockVal;
        return acc;
      },
      { revenue: 0, cogs: 0, grossProfit: 0, stockValue: 0 }
    );
  }, [lubeInventory]);

  const inSelectedPeriod = (rawDate) => {
    if (!periodMonth || periodMonth === 'ALL') return true;
    return String(rawDate || '').startsWith(periodMonth);
  };

  const beforeSelectedPeriod = (rawDate) => {
    if (!periodMonth || periodMonth === 'ALL') return false;
    const d = String(rawDate || '').slice(0, 10);
    return Boolean(d) && d < `${periodMonth}-01`;
  };

  // 3b. Sổ Kho Nhập - Xuất - Tồn (1561) theo từng mặt hàng xăng dầu từ Chứng từ thực tế (Nhập bồn + HĐ 1561 + M16/HĐĐT bán ra)
  const fuelLedgerNxt = useMemo(() => {
    const selectedStationObj = (stations || []).find((s) => sameStationId(s.id, stationFilter));
    const selectedStationCode = String(selectedStationObj?.station_code || '').toUpperCase();
    const matchStation = (row) => {
      if (stationFilter === 'ALL') return true;
      if (!row?.station_id && !row?.station_code) return true;
      if (row?.station_id && sameStationId(row.station_id, stationFilter)) return true;
      if (selectedStationCode) {
        if (row?.station_code && String(row.station_code).toUpperCase() === selectedStationCode) return true;
        if (row?.station_id && String(row.station_id).toUpperCase() === selectedStationCode) return true;
      }
      return false;
    };

    const matchOpeningStation = (row) => {
      if (stationFilter === 'ALL') return true;
      const rawId = String(row?.station_id || '').trim();
      const rawCode = String(row?.station_code || '').trim().toUpperCase();
      if ((!rawId || rawId.toUpperCase() === 'ALL') && (!rawCode || rawCode === 'ALL')) return false;
      if (rawId && sameStationId(rawId, stationFilter)) return true;
      if (selectedStationCode && (rawCode === selectedStationCode || rawId.toUpperCase() === selectedStationCode)) {
        return true;
      }
      return false;
    };

    const invOpen = (Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : []).filter((i) =>
      matchOpeningStation(i)
    );

    // Tồn đầu kỳ lũy kế (carry-forward) từ đầu năm đến trước kỳ đang chọn
    const priorByFuel = {};
    if (periodMonth && periodMonth !== 'ALL') {
      const addPrior = (fk, inQ = 0, inV = 0, outQ = 0) => {
        if (!fk || !STANDARD_FUELS[fk]) return;
        if (!priorByFuel[fk]) priorByFuel[fk] = { inQty: 0, inVal: 0, outQty: 0 };
        priorByFuel[fk].inQty += Number(inQ || 0);
        priorByFuel[fk].inVal += Number(inV || 0);
        priorByFuel[fk].outQty += Number(outQ || 0);
      };
      const priorDeliveries = (Array.isArray(tankDeliveries) ? tankDeliveries : []).filter(
        (d) => beforeSelectedPeriod(d.delivery_date || d.invoice_date || d.created_at) && matchStation(d)
      );
      const priorDelivPiIds = new Set(priorDeliveries.map((d) => d.purchase_invoice_id).filter(Boolean).map(String));
      const priorDelivInvNos = new Set(priorDeliveries.map((d) => String(d.invoice_no || '').trim()).filter(Boolean));
      priorDeliveries.forEach((d) => {
        const fk = normalizeFuelKey(d.item_code || d.fuel_code || d.fuel_type);
        const q = Number(d.actual_liters ?? d.liters ?? 0);
        const amt = Number(d.amount ?? d.pre_tax_amount ?? q * Number(d.unit_price || 0));
        if (q > 0) addPrior(fk, q, amt, 0);
      });
      (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((pi) => {
        if (!pi) return;
        const st = String(pi.status || '').toUpperCase();
        if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
        if (!beforeSelectedPeriod(pi.invoice_date || pi.created_at) || !matchStation(pi)) return;
        const pm = String(pi.posting_mode || '').toUpperCase();
        if (pm && pm !== 'INVENTORY_STOCK') return;
        if (pi.id && priorDelivPiIds.has(String(pi.id))) return;
        if (pi.invoice_no && priorDelivInvNos.has(String(pi.invoice_no).trim())) return;
        extractFuelMovementsFromInvoice(pi, itemsCatalog).forEach((mv) =>
          addPrior(normalizeFuelKey(mv.fuel_type), mv.liters, mv.amount, 0)
        );
      });
      const priorShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
        (s) => beforeSelectedPeriod(s.date || s.shift_date) && matchStation(s)
      );
      if (priorShifts.length > 0) {
        priorShifts.forEach((sh) => {
          const readings = Array.isArray(sh.pumpReadings || sh.nozzle_readings || sh.readings)
            ? sh.pumpReadings || sh.nozzle_readings || sh.readings
            : [];
          readings.forEach((pr) => {
            if (pr.is_internal) return;
            const fk = normalizeFuelKey(pr.item_code || pr.fuel_type || pr.fuel_code);
            const q = Math.max(
              0,
              Number(
                pr.sold_liters ??
                  pr.total_liters ??
                  pr.volume_liters ??
                  Number(pr.closing_meter ?? pr.mech_close ?? 0) - Number(pr.opening_meter ?? pr.mech_open ?? 0)
              )
            );
            if (q > 0) addPrior(fk, 0, 0, q);
          });
        });
      } else {
        (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((si) => {
          if (!si) return;
          const st = String(si.status || '').toUpperCase();
          if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
          if (!beforeSelectedPeriod(si.invoice_date || si.created_at) || !matchStation(si)) return;
          extractFuelMovementsFromInvoice(si, itemsCatalog).forEach((mv) =>
            addPrior(normalizeFuelKey(mv.fuel_type), 0, 0, mv.liters)
          );
        });
      }
    }
    const activeDeliveries = (Array.isArray(tankDeliveries) ? tankDeliveries : []).filter(
      (d) => inSelectedPeriod(d.delivery_date || d.invoice_date || d.created_at) && matchStation(d)
    );
    const deliveryPiIds = new Set(activeDeliveries.map((d) => d.purchase_invoice_id).filter(Boolean).map(String));
    const deliveryInvNos = new Set(activeDeliveries.map((d) => String(d.invoice_no || '').trim()).filter(Boolean));

    const activePurchaseFuelMoves = [];
    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((pi) => {
      if (!pi) return;
      const st = String(pi.status || '').toUpperCase();
      if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
      if (!inSelectedPeriod(pi.invoice_date || pi.created_at) || !matchStation(pi)) return;
      const pm = String(pi.posting_mode || '').toUpperCase();
      if (pm && pm !== 'INVENTORY_STOCK') return;
      if (pi.id && deliveryPiIds.has(String(pi.id))) return;
      if (pi.invoice_no && deliveryInvNos.has(String(pi.invoice_no).trim())) return;
      extractFuelMovementsFromInvoice(pi, itemsCatalog).forEach((mv) => activePurchaseFuelMoves.push(mv));
    });

    const activeShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
      (s) => inSelectedPeriod(s.date || s.shift_date) && matchStation(s)
    );

    const activeSalesFuelMoves = [];
    if (activeShifts.length === 0) {
      (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((si) => {
        if (!si) return;
        const st = String(si.status || '').toUpperCase();
        if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
        if (!inSelectedPeriod(si.invoice_date || si.created_at) || !matchStation(si)) return;
        extractFuelMovementsFromInvoice(si, itemsCatalog).forEach((mv) => activeSalesFuelMoves.push(mv));
      });
    }

    const fuelCodes = Object.keys(STANDARD_FUELS);
    const rows = fuelCodes.map((code) => {
      const openRows = invOpen.filter((i) => normalizeFuelKey(i.item_code || i.fuel_code) === code);
      const yearOpenQty = openRows.reduce((s, i) => s + Number(i.opening_qty || 0), 0);
      const yearOpenVal = openRows.reduce((s, i) => s + Number(i.opening_value || 0), 0);
      const prior = priorByFuel[code] || { inQty: 0, inVal: 0, outQty: 0 };
      const priorAvailQty = yearOpenQty + prior.inQty;
      const priorAvailVal = yearOpenVal + prior.inVal;
      const priorUnitCost = priorAvailQty > 0 && priorAvailVal > 0 ? priorAvailVal / priorAvailQty : 0;
      const openQty = periodMonth && periodMonth !== 'ALL' ? priorAvailQty - prior.outQty : yearOpenQty;
      const openVal =
        periodMonth && periodMonth !== 'ALL'
          ? priorUnitCost > 0
            ? Math.round(openQty * priorUnitCost)
            : yearOpenVal
          : yearOpenVal;

      const delivMatch = activeDeliveries.filter(
        (d) => normalizeFuelKey(d.item_code || d.fuel_code || d.fuel_type) === code
      );
      const piMatch = activePurchaseFuelMoves.filter((mv) => normalizeFuelKey(mv.fuel_type) === code);

      const inQty =
        delivMatch.reduce((s, d) => s + Number(d.actual_liters ?? d.liters ?? 0), 0) +
        piMatch.reduce((s, mv) => s + Number(mv.liters || 0), 0);
      const inVal =
        delivMatch.reduce((s, d) => {
          const amt = Number(d.amount ?? d.pre_tax_amount ?? 0);
          return s + (amt > 0 ? amt : Number(d.actual_liters ?? d.liters ?? 0) * Number(d.unit_price || 0));
        }, 0) + piMatch.reduce((s, mv) => s + Number(mv.amount || 0), 0);

      let outQty = 0;
      let salesRev = 0;
      if (activeShifts.length > 0) {
        activeShifts.forEach((sh) => {
          const readings = Array.isArray(sh.pumpReadings || sh.nozzle_readings || sh.readings)
            ? sh.pumpReadings || sh.nozzle_readings || sh.readings
            : [];
          readings.forEach((pr) => {
            if (normalizeFuelKey(pr.item_code || pr.fuel_type || pr.fuel_code) !== code) return;
            if (pr.is_internal) return;
            const q = Math.max(
              0,
              Number(
                pr.sold_liters ??
                  pr.total_liters ??
                  pr.volume_liters ??
                  Number(pr.closing_meter ?? pr.mech_close ?? 0) - Number(pr.opening_meter ?? pr.mech_open ?? 0)
              )
            );
            outQty += q;
            salesRev += Number(pr.revenue || pr.amount || 0);
          });
        });
      } else {
        activeSalesFuelMoves.forEach((mv) => {
          if (normalizeFuelKey(mv.fuel_type) !== code) return;
          outQty += Number(mv.liters || 0);
          salesRev += Number(mv.amount || 0);
        });
      }

      const availQty = openQty + inQty;
      const availVal = openVal + inVal;
      const bqgqCost = availQty > 0 && availVal > 0 ? availVal / availQty : 0;
      const outCogs = bqgqCost > 0 ? Math.round(outQty * bqgqCost) : 0;
      const closingQty = Number((availQty - outQty).toFixed(2));
      const closingVal = bqgqCost > 0 ? Math.round(closingQty * bqgqCost) : 0;

      return {
        code,
        name: STANDARD_FUELS[code]?.fuel_name || FUEL_LABELS[code] || code,
        openQty,
        openVal,
        inQty,
        inVal,
        outQty: Number(outQty.toFixed(2)),
        salesRev: Math.round(salesRev),
        bqgqCost: Math.round(bqgqCost),
        outCogs,
        closingQty,
        closingVal,
        missingCostWarning: outQty > 0 && bqgqCost <= 0,
      };
    });

    const outboundSourceLabel =
      activeShifts.length > 0
        ? 'Chốt ca M16'
        : activeSalesFuelMoves.length > 0
          ? 'Hóa đơn bán ra (HĐĐT)'
          : 'Chưa phát sinh xuất';

    return { rows, outboundSourceLabel };
  }, [
    openingBalances,
    tankDeliveries,
    purchaseInvoices,
    salesInvoices,
    shiftLogs,
    itemsCatalog,
    stations,
    stationFilter,
    periodMonth,
  ]);

  // 4. Tổng chi phí văn phòng thực tế từ Sổ cái TT99 trong kỳ (0 số mặc định ảo)
  const totalOfficeCost = useMemo(() => {
    return (allJournalEntries || [])
      .filter((je) => {
        if (!inSelectedPeriod(je.entry_date || je.date)) return false;
        if ((je.status || 'POSTED') !== 'POSTED') return false;
        const isOffice =
          !je.station_id ||
          je.station_code === 'VP' ||
          je.station_code === 'VAN_PHONG';
        const debit = String(je.debit_account || '');
        const credit = String(je.credit_account || '');
        return (
          isOffice &&
          (debit.startsWith('642') || debit.startsWith('635')) &&
          credit !== '642.VP'
        );
      })
      .reduce((sum, je) => sum + Number(je.amount || 0), 0);
  }, [allJournalEntries, periodMonth]);

  // Tổng hợp số liệu Sổ cái TT99 theo từng cửa hàng trong kỳ (511, 521, 632, 641)
  const stationBaseMetrics = useMemo(() => {
    const map = new Map();
    (stations || []).forEach((st) => {
      const stInv = inventoryRows.filter((r) => sameStationId(r.station_id, st.id));
      const soldLiters = stInv.reduce((s, r) => s + Number(r.egas_sold_liters || 0), 0);
      const opsRevenue = stInv.reduce((s, r) => s + Number(r.salesRevenue || 0), 0);
      const opsCogs = stInv.reduce((s, r) => s + Number(r.cogsValue || 0), 0);
      const tankLossCost = stInv.reduce((s, r) => s + Number(r.lossValue || 0), 0);

      const stEntries = (allJournalEntries || []).filter(
        (je) =>
          inSelectedPeriod(je.entry_date || je.date) &&
          (je.status || 'POSTED') === 'POSTED' &&
          (sameStationId(je.station_id, st.id) ||
            (st.station_code && je.station_code === st.station_code))
      );

      const ledgerRevenue =
        stEntries
          .filter((je) => String(je.credit_account || '').startsWith('511'))
          .reduce((s, je) => s + Number(je.amount || 0), 0) -
        stEntries
          .filter((je) => String(je.debit_account || '').startsWith('521'))
          .reduce((s, je) => s + Number(je.amount || 0), 0);

      const ledgerCogs = stEntries
        .filter((je) => String(je.debit_account || '').startsWith('632'))
        .reduce((s, je) => s + Number(je.amount || 0), 0);

      const ledger641Opex = stEntries
        .filter((je) => String(je.debit_account || '').startsWith('641'))
        .reduce((s, je) => s + Number(je.amount || 0), 0);

      const approvedOpexRequests = (allRequests || []).filter(
        (req) =>
          req.status === 'APPROVED' &&
          sameStationId(req.station_id, st.id) &&
          inSelectedPeriod(req.created_at || req.date) &&
          !String(req.title || '').toLowerCase().includes('thanh toán nhập')
      );
      const approvedOpex = approvedOpexRequests.reduce((s, req) => s + Number(req.amount || 0), 0);

      const revenue = ledgerRevenue > 0 ? ledgerRevenue : opsRevenue;
      const cogs = ledgerCogs > 0 ? ledgerCogs : opsCogs;
      const directStationOpex = ledger641Opex > 0 ? ledger641Opex : tankLossCost + approvedOpex;

      map.set(String(st.id), {
        soldLiters,
        revenue,
        cogs,
        tankLossCost,
        ledger641Opex,
        approvedOpex,
        approvedOpexCount: approvedOpexRequests.length,
        directStationOpex,
        dataSource: ledgerRevenue > 0 || ledger641Opex > 0 ? 'Sổ cái TT99' : 'Vận hành / Chưa phát sinh',
      });
    });
    return map;
  }, [stations, inventoryRows, allJournalEntries, allRequests, periodMonth]);

  // Tổng sản lượng lít, doanh thu & % tùy chỉnh toàn hệ thống để làm mẫu số phân bổ VP
  const systemTotals = useMemo(() => {
    let allLiters = 0;
    let allRevenue = 0;
    let allCustomPct = 0;
    (stations || []).forEach((st) => {
      const m = stationBaseMetrics.get(String(st.id));
      allLiters += Number(m?.soldLiters || 0);
      allRevenue += Number(m?.revenue || 0);
      allCustomPct += Math.max(0, Number(customAllocPct[String(st.id)] ?? 0));
    });
    return {
      allLiters,
      allRevenue,
      allCustomPct,
    };
  }, [stations, stationBaseMetrics, customAllocPct]);

  // 5. Báo cáo Lãi / Lỗ (P&L) Quản trị theo từng Cửa hàng (2 tầng: Trước VP & Sau phân bổ VP)
  const stationPnLRows = useMemo(() => {
    const activeStationCount = Math.max(1, (stations || []).length);
    return (stations || [])
      .filter((st) => stationFilter === 'ALL' || sameStationId(st.id, stationFilter))
      .map((st) => {
        const m = stationBaseMetrics.get(String(st.id)) || {
          soldLiters: 0,
          revenue: 0,
          cogs: 0,
          tankLossCost: 0,
          ledger641Opex: 0,
          approvedOpex: 0,
          approvedOpexCount: 0,
          directStationOpex: 0,
          dataSource: 'Chưa phát sinh',
        };

        const grossProfit = m.revenue - m.cogs;
        const stationOperatingProfit = grossProfit - m.directStationOpex;

        // Phân bổ chi phí văn phòng (TK 642, 635) theo Lít / Doanh thu / % tùy chỉnh
        let allocRatio = 0;
        if (allocationMethod === 'CUSTOM_PCT') {
          const rawPct = Math.max(0, Number(customAllocPct[String(st.id)] ?? 0));
          allocRatio = systemTotals.allCustomPct > 0 ? rawPct / systemTotals.allCustomPct : 1 / activeStationCount;
        } else if (allocationMethod === 'LITERS') {
          allocRatio =
            systemTotals.allLiters > 0
              ? m.soldLiters / systemTotals.allLiters
              : systemTotals.allRevenue > 0
                ? m.revenue / systemTotals.allRevenue
                : 1 / activeStationCount;
        } else {
          allocRatio =
            systemTotals.allRevenue > 0
              ? m.revenue / systemTotals.allRevenue
              : systemTotals.allLiters > 0
                ? m.soldLiters / systemTotals.allLiters
                : 1 / activeStationCount;
        }

        const allocatedOfficeCost = Math.round(totalOfficeCost * allocRatio);
        const netProfit = stationOperatingProfit - allocatedOfficeCost;
        const profitPerLiter = m.soldLiters > 0 ? Math.round(netProfit / m.soldLiters) : 0;

        return {
          station_id: st.id,
          station_code: st.station_code,
          station_name: st.station_name,
          soldLiters: m.soldLiters,
          revenue: m.revenue,
          cogs: m.cogs,
          grossProfit,
          tankLossCost: m.tankLossCost,
          ledger641Opex: m.ledger641Opex,
          approvedOpex: m.approvedOpex,
          directStationOpex: m.directStationOpex,
          stationOperatingProfit,
          allocRatio,
          allocatedOfficeCost,
          approvedOpexCount: m.approvedOpexCount,
          dataSource: m.dataSource,
          netProfit,
          profitPerLiter,
        };
      });
  }, [stations, stationFilter, stationBaseMetrics, allocationMethod, customAllocPct, totalOfficeCost, systemTotals]);

  const totalSummary = useMemo(() => {
    return stationPnLRows.reduce(
      (acc, row) => {
        acc.soldLiters += row.soldLiters;
        acc.revenue += row.revenue;
        acc.cogs += row.cogs;
        acc.grossProfit += row.grossProfit;
        acc.tankLossCost += row.tankLossCost;
        acc.approvedOpex += row.approvedOpex;
        acc.directStationOpex += row.directStationOpex;
        acc.stationOperatingProfit += row.stationOperatingProfit;
        acc.allocatedOfficeCost += row.allocatedOfficeCost;
        acc.netProfit += row.netProfit;
        return acc;
      },
      {
        soldLiters: 0,
        revenue: 0,
        cogs: 0,
        grossProfit: 0,
        tankLossCost: 0,
        approvedOpex: 0,
        directStationOpex: 0,
        stationOperatingProfit: 0,
        allocatedOfficeCost: 0,
        netProfit: 0,
      }
    );
  }, [stationPnLRows]);

  const handleLubeImportSubmit = async (e) => {
    e.preventDefault();
    await importLubeStock(lubeImportForm);
    setShowLubeImportModal(false);
  };

  return (
    <div className="space-y-4">
      <style>{`
        @media print {
          @page {
            size: A4 landscape;
            margin: 12mm 15mm;
          }
          body {
            background: #ffffff !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          thead {
            display: table-header-group !important;
          }
          tr {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .signature-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 print:hidden">
        <h1 className="text-xl sm:text-2xl font-bold text-gray-900">
          NXT & Lãi Lỗ
        </h1>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-sm font-semibold hover:bg-slate-50 flex items-center gap-1.5 transition-all"
          >
            <i className="ph ph-printer text-base"></i> In P&L (A4)
          </button>
          <button
            onClick={() => setShowLubeImportModal(true)}
            className="px-4 py-2 bg-white border border-gray-200 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 flex items-center gap-2"
          >
            <i className="ph ph-flask text-amber-600"></i> + Nhập dầu nhớt
          </button>
          <button
            onClick={() => setActiveTab && setActiveTab('purchasing_hub')}
            className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-sm font-medium hover:bg-[var(--teal)] flex items-center gap-2"
          >
            <i className="ph ph-truck text-base"></i> + Nhập xe bồn
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 print:hidden">
        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-gray-500 ">
            1. Doanh Thu Xăng Dầu ({formatLiters(totalSummary.soldLiters)} L)
          </p>
          <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
            {formatVND(totalSummary.revenue)} <span className="text-sm font-normal text-gray-400">₫</span>
          </p>
          <p className="text-xs text-[var(--teal)] mt-1 font-medium tabular-nums">
            Lãi gộp xăng dầu: +{formatVND(totalSummary.grossProfit)} ₫
          </p>
        </div>

        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-amber-600 ">
            2. Doanh Thu & Lãi Gộp Dầu Nhớt
          </p>
          <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
            {formatVND(lubeSummary.revenue)} <span className="text-sm font-normal text-gray-400">₫</span>
          </p>
          <p className="text-xs text-green-600 mt-1 font-semibold tabular-nums">
            Lãi gộp nhớt: +{formatVND(lubeSummary.grossProfit)} ₫
          </p>
        </div>

        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-red-600 ">
            3. Chi Phí OPEX Đã Duyệt & Hao Hụt
          </p>
          <p className="text-2xl font-bold text-red-600 mt-1 tabular-nums">
            -{formatVND(totalSummary.approvedOpex + totalSummary.tankLossCost)}{' '}
            <span className="text-sm font-normal text-gray-400">₫</span>
          </p>
          <p className="text-xs text-gray-500 mt-1 tabular-nums">
            OPEX: {formatVND(totalSummary.approvedOpex)}đ • Hao hụt: {formatVND(totalSummary.tankLossCost)}đ
          </p>
        </div>

        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-green-600 ">
            4. Tổng Lợi Nhuận Ròng (Xăng + Nhớt)
          </p>
          <p className="text-2xl font-bold text-green-600 mt-1 tabular-nums">
            +{formatVND(totalSummary.netProfit + lubeSummary.grossProfit)}{' '}
            <span className="text-sm font-normal text-gray-400">₫</span>
          </p>
          <p className="text-xs text-gray-500 mt-1">
            Đã trừ toàn bộ giá vốn, hao hụt & OPEX
          </p>
        </div>
      </div>

      {/* Sub-Tabs Navigation */}
      <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 print:hidden">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setSubTab('FUEL_PNL')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              subTab === 'FUEL_PNL'
                ? 'bg-[var(--teal)] text-white'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
            }`}
          >
            <i className="ph ph-chart-pie-slice"></i> 1. Báo Cáo P&L & XNT Xăng Dầu Thương Mại
          </button>

          <button
            onClick={() => setSubTab('LUBE_XNT')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              subTab === 'LUBE_XNT'
                ? 'bg-[var(--teal)] text-white'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
            }`}
          >
            <i className="ph ph-flask"></i> 2. Sổ Xuất - Nhập - Tồn Dầu Nhớt (Access, Pro 140, N50, N68)
          </button>

          <button
            onClick={() => setSubTab('CPNB_XNT')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              subTab === 'CPNB_XNT'
                ? 'bg-[var(--teal)] text-white'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
            }`}
          >
            <i className="ph ph-shield-check"></i> 3. Quyết Toán Hàng Cấp Phát Nội Bộ (CPNB)
          </button>
        </div>
      </div>

      {/* SUB-TAB 1: BÁO CÁO P&L & XUẤT NHẬP TỒN XĂNG DẦU THƯƠNG MẠI */}
      {subTab === 'FUEL_PNL' && (
        <div className="space-y-6">
          {/* THANH CÔNG CỤ PHÂN BỔ CHI PHÍ VĂN PHÒNG (KẾ TOÁN QUẢN TRỊ TT99) */}
          <div className="bg-[var(--surface-muted)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs print:hidden">
            <div className="flex items-start gap-3">
              <span className="p-2 bg-[var(--teal)] text-white rounded-lg text-base">
                <i className="ph ph-scales"></i>
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-gray-900 text-sm">
                    Phân Bổ Chi Phí Quản Lý Doanh Nghiệp & Văn Phòng (TK 642 / 6351)
                  </h3>
                  <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)]">
                    Kế toán Quản trị Đa Cửa Hàng
                  </span>
                </div>
                <p className="text-gray-600 mt-0.5">
                  Tổng chi phí VP trong kỳ: <b className="text-gray-900">{formatVND(totalOfficeCost)} ₫</b> • Phân bổ về từng trạm để xác định lợi nhuận ròng thực tế sau khi gánh chi phí chung.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-700">Kỳ:</span>
                <input
                  type="month"
                  value={periodMonth === 'ALL' ? '' : periodMonth}
                  onChange={(e) => setPeriodMonth(e.target.value || 'ALL')}
                  className="px-2 py-1 border border-[var(--teal)]/30 bg-white rounded-lg text-xs font-semibold"
                />
                <button
                  type="button"
                  onClick={() => setPeriodMonth(periodMonth === 'ALL' ? getCurrentMonthVN() : 'ALL')}
                  className={`px-2.5 py-1.5 rounded-lg font-bold text-xs border cursor-pointer ${
                    periodMonth === 'ALL'
                      ? 'bg-slate-800 text-white border-slate-800'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  Cả năm
                </button>
              </div>

              <span className="font-semibold text-gray-700">Phân bổ VP:</span>
              <div className="inline-flex rounded-lg border border-[var(--teal)]/30 bg-white p-0.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setAllocationMethod('LITERS')}
                  className={`px-2.5 py-1.5 rounded-md font-bold text-xs flex items-center gap-1 transition-all cursor-pointer ${
                    allocationMethod === 'LITERS'
                      ? 'bg-[var(--teal)] text-white'
                      : 'text-gray-700 hover:text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  <i className="ph ph-gas-pump"></i> Theo Lít
                </button>
                <button
                  type="button"
                  onClick={() => setAllocationMethod('REVENUE')}
                  className={`px-2.5 py-1.5 rounded-md font-bold text-xs flex items-center gap-1 transition-all cursor-pointer ${
                    allocationMethod === 'REVENUE'
                      ? 'bg-[var(--teal)] text-white'
                      : 'text-gray-700 hover:text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  <i className="ph ph-currency-circle-dollar"></i> Theo Doanh Thu
                </button>
                <button
                  type="button"
                  onClick={() => setAllocationMethod('CUSTOM_PCT')}
                  className={`px-2.5 py-1.5 rounded-md font-bold text-xs flex items-center gap-1 transition-all cursor-pointer ${
                    allocationMethod === 'CUSTOM_PCT'
                      ? 'bg-[var(--teal)] text-white'
                      : 'text-gray-700 hover:text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  <i className="ph ph-sliders"></i> % Tùy Chỉnh
                </button>
              </div>
            </div>
          </div>

          {allocationMethod === 'CUSTOM_PCT' && stations.length > 0 && (
            <div className="bg-white border border-[var(--teal)]/30 rounded-xl p-3 flex flex-wrap items-center gap-3 text-xs print:hidden">
              <span className="font-bold text-slate-800">Tỷ lệ % chịu Chi phí Văn phòng từng cửa hàng:</span>
              {stations.map((st) => (
                <label key={st.id} className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1">
                  <span className="font-semibold text-slate-700">{st.station_code}:</span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                    value={customAllocPct[String(st.id)] ?? Math.round(100 / Math.max(1, stations.length))}
                    onChange={(e) =>
                      setCustomAllocPct((prev) => ({
                        ...prev,
                        [String(st.id)]: Number(e.target.value || 0),
                      }))
                    }
                    className="w-14 px-1.5 py-0.5 border border-slate-300 rounded text-right font-bold"
                  />
                  <span className="text-slate-500">%</span>
                </label>
              ))}
              <span className="text-[11px] text-slate-500 italic">
                (Hệ thống tự chuẩn hóa theo tổng 100% — tiện dùng khi CH02 mới khai trương)
              </span>
            </div>
          )}

          <div id="printable-pnl-report" className="bg-white border border-gray-100 rounded-xl overflow-hidden print: print:border-none print:p-0 print:m-0 print:rounded-none relative">
            {/* Watermark in chìm bảo mật */}
            <PrintWatermark />

            {/* Header khi in ấn A4 chuẩn */}
            <div className="hidden print:block mb-4">
              <PrintCompanyHeader
                voucherCode="MẪU SỐ B01-DN (QT)"
                legalRef={`Kỳ báo cáo: Tháng ${new Date().getMonth() + 1}/${new Date().getFullYear()}`}
                scope={stationFilter === 'ALL' ? 'Tổng hợp Toàn Bộ Các Cửa Hàng Xăng Dầu' : stations.find(s => sameStationId(s.id, stationFilter))?.station_name}
                isNationalMotto={false}
              />
              <h1 className="text-lg font-bold uppercase mt-3 text-center text-gray-900 tracking-wide">
                BÁO CÁO KẾT QUẢ KINH DOANH LÃI / LỖ (P&L) ĐA CỬA HÀNG
              </h1>
              <p className="text-xs italic text-center text-gray-600 mt-0.5 pb-2 border-b border-gray-800">
                Tiêu chí phân bổ chi phí VP: {allocationMethod === 'LITERS' ? 'Theo Tỷ trọng Sản lượng Lít' : 'Theo Tỷ trọng Doanh thu thuần'} • ĐVT: Đồng Việt Nam (VNĐ)
              </p>
            </div>

            <div className="px-6 py-4 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 print:hidden">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  Báo Cáo Kết QuẢ Kinh Doanh Lãi / Lỗ (P&L) Chi Tiết Từng Trạm Xăng
                </h2>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={stationFilter}
                  onChange={(e) => setStationFilter(e.target.value)}
                  className="px-3 py-1.5 border border-gray-200 rounded-lg text-xs font-semibold"
                >
                  <option value="ALL">Tất cả cửa hàng</option>
                  {stations.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.station_code} - {st.station_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-left border-collapse text-xs print:text-[11px] print:border print:border-gray-300">
                <thead className="print:table-header-group">
                  <tr className="bg-slate-50 text-[11px] text-slate-600 uppercase tracking-wider font-semibold sticky top-0 border-b border-slate-200 print:bg-gray-100 print:text-black print:border-b-2 print:border-gray-800">
                    <th className="px-4 py-3 font-semibold print:p-2 print:border print:border-gray-300">Trạm Xăng</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums print:p-2 print:border print:border-gray-300">Sản Lượng (L)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums print:p-2 print:border print:border-gray-300">Doanh Thu Thuần</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums print:p-2 print:border print:border-gray-300">Giá Vốn (632)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums text-[var(--teal)] print:p-2 print:border print:border-gray-300 print:text-black">Lãi Gộp</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums text-amber-700 print:p-2 print:border print:border-gray-300 print:text-black">CP Trực Tiếp (641)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums text-indigo-700 print:p-2 print:border print:border-gray-300 print:text-black">Lãi Cửa Hàng (Trước VP)</th>
                    <th className="px-3 py-3 font-semibold text-center tabular-nums text-[var(--teal)] print:p-2 print:border print:border-gray-300 print:text-black">Tỷ Trọng (%)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums text-[var(--teal)] print:p-2 print:border print:border-gray-300 print:text-black">CP Văn Phòng Phân Bổ</th>
                    <th className="px-4 py-3 font-semibold text-right tabular-nums text-emerald-700 print:p-2 print:border print:border-gray-300 print:text-black">Lãi Ròng (Sau VP)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums print:p-2 print:border print:border-gray-300">Lãi/Lít</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 print:divide-gray-300">
                  {stationPnLRows.map((row) => (
                    <tr key={row.station_id} className="hover:bg-gray-50/80 transition-colors break-inside-avoid print:break-inside-avoid">
                      <td className="px-4 py-3.5 print:p-2 print:border print:border-gray-300">
                        <div className="font-bold text-gray-900">{row.station_code}</div>
                        <div className="text-[11px] text-gray-500 print:text-gray-700">{row.station_name}</div>
                        <div className="text-[10px] text-slate-400 print:hidden">{row.dataSource}</div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-semibold tabular-nums print:p-2 print:border print:border-gray-300">{formatLiters(row.soldLiters)} L</td>
                      <td className="px-3 py-3.5 text-right font-semibold tabular-nums print:p-2 print:border print:border-gray-300">{formatVND(row.revenue)} ₫</td>
                      <td className="px-3 py-3.5 text-right text-gray-600 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">{formatVND(row.cogs)} ₫</td>
                      <td className="px-3 py-3.5 text-right font-bold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        {row.grossProfit >= 0 ? `+${formatVND(row.grossProfit)}` : `-${formatVND(Math.abs(row.grossProfit))}`} ₫
                      </td>
                      <td className="px-3 py-3.5 text-right text-amber-800 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        -{formatVND(row.directStationOpex)} ₫
                        <span className="block text-[10px] text-gray-400 print:text-gray-600">
                          {row.ledger641Opex > 0
                            ? `Sổ cái TK 641`
                            : `(OPEX: ${formatVND(row.approvedOpex)} + Hao hụt: ${formatVND(row.tankLossCost)})`}
                        </span>
                      </td>
                      <td className={`px-3 py-3.5 text-right font-bold tabular-nums print:p-2 print:border print:border-gray-300 print:text-black ${row.stationOperatingProfit >= 0 ? 'text-indigo-700' : 'text-rose-700'}`}>
                        {row.stationOperatingProfit >= 0 ? `+${formatVND(row.stationOperatingProfit)}` : `-${formatVND(Math.abs(row.stationOperatingProfit))}`} ₫
                      </td>
                      <td className="px-3 py-3.5 text-center font-bold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        <span className="px-2 py-0.5 rounded bg-[var(--teal-soft)] border border-[var(--teal)]/30 print:border-none print:bg-transparent print:p-0">
                          {(row.allocRatio * 100).toFixed(1)}%
                        </span>
                      </td>
                      <td className="px-3 py-3.5 text-right font-semibold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        -{formatVND(row.allocatedOfficeCost)} ₫
                      </td>
                      <td className={`px-4 py-3.5 text-right font-bold text-base tabular-nums print:p-2 print:border print:border-gray-300 print:text-black print:text-xs ${row.netProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {row.netProfit >= 0 ? `+${formatVND(row.netProfit)}` : `-${formatVND(Math.abs(row.netProfit))}`} ₫
                      </td>
                      <td className="px-3 py-3.5 text-right font-semibold text-gray-700 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        {formatVND(row.profitPerLiter)} đ/L
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900 text-xs break-inside-avoid print:break-inside-avoid tabular-nums print:bg-gray-100 print:border-black">
                  <tr>
                    <td className="px-4 py-3 text-left font-bold text-gray-900 print:p-2 print:border print:border-gray-300">TỔNG CỘNG TOÀN CÔNG TY</td>
                    <td className="px-3 py-3 text-right tabular-nums print:p-2 print:border print:border-gray-300">{formatLiters(totalSummary.soldLiters)} L</td>
                    <td className="px-3 py-3 text-right tabular-nums print:p-2 print:border print:border-gray-300">{formatVND(totalSummary.revenue)} ₫</td>
                    <td className="px-3 py-3 text-right tabular-nums print:p-2 print:border print:border-gray-300">{formatVND(totalSummary.cogs)} ₫</td>
                    <td className="px-3 py-3 text-right tabular-nums text-[var(--teal)] print:text-black print:p-2 print:border print:border-gray-300">
                      {totalSummary.grossProfit >= 0 ? `+${formatVND(totalSummary.grossProfit)}` : `-${formatVND(Math.abs(totalSummary.grossProfit))}`} ₫
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-amber-800 print:text-black print:p-2 print:border print:border-gray-300">-{formatVND(totalSummary.directStationOpex)} ₫</td>
                    <td className="px-3 py-3 text-right tabular-nums text-indigo-700 print:text-black print:p-2 print:border print:border-gray-300">
                      {totalSummary.stationOperatingProfit >= 0 ? `+${formatVND(totalSummary.stationOperatingProfit)}` : `-${formatVND(Math.abs(totalSummary.stationOperatingProfit))}`} ₫
                    </td>
                    <td className="px-3 py-3 text-center tabular-nums text-[var(--teal)] print:text-black print:p-2 print:border print:border-gray-300">100.0%</td>
                    <td className="px-3 py-3 text-right tabular-nums text-[var(--teal)] print:text-black print:p-2 print:border print:border-gray-300">-{formatVND(totalSummary.allocatedOfficeCost)} ₫</td>
                    <td className="px-4 py-3 text-right tabular-nums text-emerald-700 text-sm print:text-black print:text-xs print:p-2 print:border print:border-gray-300">
                      {totalSummary.netProfit >= 0 ? `+${formatVND(totalSummary.netProfit)}` : `-${formatVND(Math.abs(totalSummary.netProfit))}`} ₫
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums print:p-2 print:border print:border-gray-300">
                      {totalSummary.soldLiters > 0 ? formatVND(Math.round(totalSummary.netProfit / totalSummary.soldLiters)) : 0} đ/L
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Khối chữ ký 3 bên chuẩn in ấn A4 */}
            <div className="hidden print:grid grid-cols-3 gap-6 text-center text-xs text-gray-900 pt-8 pb-4 break-inside-avoid print:break-inside-avoid signature-block">
              <div>
                <p className="font-bold uppercase">NGƯỜI LẬP BIỂU</p>
                <p className="italic text-[11px] text-gray-500">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div>
                <p className="font-bold uppercase">KẾ TOÁN TRƯỞNG</p>
                <p className="italic text-[11px] text-gray-500">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div>
                <p className="font-bold uppercase">GIÁM ĐỐC</p>
                <p className="italic text-[11px] text-gray-500">(Ký, ghi rõ họ tên, đóng dấu)</p>
                <div className="h-24" />
              </div>
            </div>
          </div>

          {/* SỔ KHO 1561: TỔNG HỢP NHẬP - XUẤT - TỒN THEO MẶT HÀNG XĂNG DẦU (TỪ HÓA ĐƠN 1561 / NHẬP BỒN & M16 / HĐĐT BÁN RA) */}
          <div className="bg-white border border-gray-100 rounded-xl overflow-hidden print:border print:border-gray-300">
            <div className="px-6 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2 print:border-gray-300">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  Sổ Kho Nhập – Xuất – Tồn Theo Mặt Hàng Xăng Dầu (TK 1561 • Giá Vốn BQGQ)
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Nguồn nhập: Nhập bồn &amp; HĐ Mua vào 1561 • Nguồn xuất:{' '}
                  <strong className="text-[var(--teal)]">{fuelLedgerNxt.outboundSourceLabel}</strong> • Kỳ:{' '}
                  <strong>{periodMonth === 'ALL' ? 'Cả năm' : periodMonth}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab?.('accounting_gl')}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[var(--teal)] text-white hover:opacity-95 cursor-pointer print:hidden"
              >
                Chạy hạch toán Giá vốn BQGQ (632/1561) →
              </button>
            </div>

            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-left border-collapse text-sm print:text-xs">
                <thead>
                  <tr className="bg-gray-50 text-xs text-gray-500 uppercase border-b border-gray-100">
                    <th className="px-5 py-3 font-medium">Mặt hàng xăng dầu</th>
                    <th className="px-4 py-3 font-medium text-right tabular-nums">Đơn giá BQGQ</th>
                    <th className="px-4 py-3 font-medium text-right tabular-nums">Tồn đầu kỳ</th>
                    <th className="px-4 py-3 font-medium text-right tabular-nums">Nhập trong kỳ</th>
                    <th className="px-4 py-3 font-medium text-right tabular-nums">Xuất bán</th>
                    <th className="px-4 py-3 font-medium text-right tabular-nums">Tồn cuối sổ sách</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {fuelLedgerNxt.rows.map((r) => (
                    <tr key={r.code} className="hover:bg-gray-50">
                      <td className="px-5 py-3.5">
                        <div className="font-bold text-gray-900">{r.name}</div>
                        <div className="text-[11px] text-gray-500 font-mono">Mã: {r.code} • TK 1561</div>
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums">
                        {r.bqgqCost > 0 ? (
                          <span className="font-semibold text-[var(--teal)]">{formatVND(r.bqgqCost)} đ/L</span>
                        ) : r.missingCostWarning ? (
                          <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
                            Thiếu tồn đầu / nhập kho
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums">
                        <div className="font-semibold">{formatLiters(r.openQty)} L</div>
                        <div className="text-xs text-gray-400">{formatVND(r.openVal)} ₫</div>
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums">
                        <div className="font-semibold text-[var(--teal)]">+{formatLiters(r.inQty)} L</div>
                        <div className="text-xs text-gray-400">{formatVND(r.inVal)} ₫</div>
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums">
                        <div className="font-semibold text-slate-900">-{formatLiters(r.outQty)} L</div>
                        <div className="text-xs text-gray-500">
                          {r.outCogs > 0 ? `GV: ${formatVND(r.outCogs)} ₫` : `DT: ${formatVND(r.salesRev)} ₫`}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums">
                        <div className={`font-bold ${r.closingQty < 0 ? 'text-rose-600' : 'text-green-700'}`}>
                          {formatLiters(r.closingQty)} L
                        </div>
                        <div className="text-xs text-gray-600">{formatVND(r.closingVal)} ₫</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-gray-100 rounded-xl overflow-hidden print: print:border print:border-gray-300 print:break-before-page">
            <div className="px-6 py-4 border-b border-gray-100 print:border-gray-300">
              <h2 className="text-base font-bold text-gray-900">
                Bảng Đo Bồn Thực Tế &amp; Hao Hụt Theo Bồn Chứa (Đo Thước Barem)
              </h2>
            </div>

            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-left border-collapse text-sm print:text-xs">
                <thead className="print:table-header-group">
                  <tr className="bg-gray-50 text-xs text-gray-500 uppercase border-b border-gray-100 print:bg-gray-100 print:text-black print:border-b-2 print:border-gray-800">
                    <th className="px-5 py-3.5 font-medium print:p-2 print:border print:border-gray-300">Trạm / Bồn Chứa</th>
                    <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Giá vốn BQ</th>
                    <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Đầu Kỳ</th>
                    <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Nhập Trong Kỳ</th>
                    <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Xuất Bán</th>
                    <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Thực Tế Cuối Kỳ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 print:divide-gray-300">
                  {inventoryRows.map((row) => (
                    <tr key={row.id} className="hover:bg-gray-50 break-inside-avoid print:break-inside-avoid">
                      <td className="px-5 py-4 print:p-2 print:border print:border-gray-300">
                        <div className="font-bold text-gray-900">
                          {row.station_code} • {row.tank_name || FUEL_LABELS[row.fuel_type]}
                        </div>
                        <div className="text-xs text-gray-500 print:text-gray-700">
                          Số đo thước: {row.dip_value} {row.dip_unit}
                        </div>
                      </td>
                      <td className="px-5 py-4 text-right font-semibold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        {formatVND(row.unitCost)} đ/L
                      </td>
                      <td className="px-5 py-4 text-right tabular-nums print:p-2 print:border print:border-gray-300">
                        <div className="font-semibold">{formatLiters(row.opening_liters)} L</div>
                        <div className="text-xs text-gray-400 print:text-gray-600">{formatVND(row.openingValue)} ₫</div>
                      </td>
                      <td className="px-5 py-4 text-right tabular-nums print:p-2 print:border print:border-gray-300">
                        <div className="font-semibold text-[var(--teal)] print:text-black">
                          +{formatLiters(row.imported_liters)} L
                        </div>
                        <div className="text-xs text-gray-400 print:text-gray-600">{formatVND(row.importedValue)} ₫</div>
                      </td>
                      <td className="px-5 py-4 text-right tabular-nums print:p-2 print:border print:border-gray-300">
                        <div className="font-semibold">-{formatLiters(row.egas_sold_liters)} L</div>
                        <div className="text-xs text-gray-500 print:text-gray-600">COGS: {formatVND(row.cogsValue)} ₫</div>
                      </td>
                      <td className="px-5 py-4 text-right tabular-nums print:p-2 print:border print:border-gray-300">
                        <div className="font-bold text-green-700 text-base print:text-black print:text-xs">
                          {formatLiters(row.actual_closing_liters)} L
                        </div>
                        <div className="text-xs font-semibold text-gray-700">
                          {formatVND(row.closingValue)} ₫
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: SỔ XUẤT - NHẬP - TỒN DẦU NHỚT PHỤ TRỢ (SHEET 'XNT' - CX THIÊN AN 22) */}
      {subTab === 'LUBE_XNT' && (
        <div className="bg-white border border-gray-100 rounded-xl overflow-hidden print: print:border-none print:p-0 print:m-0 print:rounded-none">
          <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between print:border-gray-800">
            <div>
              <h2 className="text-base font-bold text-gray-900">
                Bảng Báo Cáo Xuất - Nhập - Tồn Dầu Nhớt Phụ Trợ (`Access`, `Pro 140`, `Nhớt N50`, `Nhớt N68`)
              </h2>
            </div>
          </div>

          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full text-left border-collapse text-sm print:text-xs print:border print:border-gray-300">
              <thead className="print:table-header-group">
                <tr className="bg-gray-50 text-xs text-gray-500 uppercase border-b border-gray-100 print:bg-gray-100 print:text-black print:border-b-2 print:border-gray-800">
                  <th className="px-5 py-3.5 font-medium print:p-2 print:border print:border-gray-300">Mã / Tên Mặt Hàng Dầu Nhớt</th>
                  <th className="px-5 py-3.5 font-medium text-center print:p-2 print:border print:border-gray-300">ĐVT</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Đầu</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Nhập Thêm</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Xuất Bán Trong Ca</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Cuối Kỳ</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Giá Vốn / Giá Bán</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Lãi Gộp Nhớt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 print:divide-gray-300">
                {lubeInventory.map((item) => {
                  const gross =
                    Number(item.sold_qty) * (Number(item.unit_price) - Number(item.unit_cost));
                  return (
                    <tr key={item.id} className="hover:bg-gray-50 break-inside-avoid print:break-inside-avoid">
                      <td className="px-5 py-4 print:p-2 print:border print:border-gray-300">
                        <div className="font-bold text-gray-900">{item.lube_name}</div>
                        <div className="text-xs text-gray-400 print:text-gray-600">
                          Mã: {item.lube_code} • {item.station_code}
                        </div>
                      </td>
                      <td className="px-5 py-4 text-center font-medium text-gray-600 print:p-2 print:border print:border-gray-300">
                        {item.unit_name}
                      </td>
                      <td className="px-5 py-4 text-right font-semibold text-gray-800 tabular-nums print:p-2 print:border print:border-gray-300">
                        {formatLiters(item.opening_qty)}
                      </td>
                      <td className="px-5 py-4 text-right font-semibold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        +{formatLiters(item.imported_qty)}
                      </td>
                      <td className="px-5 py-4 text-right font-bold text-amber-700 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        -{formatLiters(item.sold_qty)}
                      </td>
                      <td className="px-5 py-4 text-right font-bold text-green-700 text-base tabular-nums print:p-2 print:border print:border-gray-300 print:text-black print:text-xs">
                        {formatLiters(item.closing_qty)} {item.unit_name}
                      </td>
                      <td className="px-5 py-4 text-right text-xs text-gray-600 tabular-nums print:p-2 print:border print:border-gray-300">
                        <div>Vốn: {formatVND(item.unit_cost)} ₫</div>
                        <div className="font-bold text-gray-900">
                          Bán: {formatVND(item.unit_price)} ₫
                        </div>
                      </td>
                      <td className="px-5 py-4 text-right font-bold text-green-600 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        +{formatVND(gross)} ₫
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: QUYẾT TOÁN HÀNG CẤP PHÁT NỘI BỘ (CPNB) */}
      {subTab === 'CPNB_XNT' && (
        <div className="bg-white border border-gray-100 rounded-xl overflow-hidden print: print:border-none print:p-0 print:m-0 print:rounded-none">
          <div className="px-6 py-4 border-b border-gray-100 print:border-gray-800">
            <h2 className="text-base font-bold text-gray-900">
              Bảng Quyết Toán Xuất - Nhập - Tồn Hàng Cấp Phát Nội Bộ (Không Tính Doanh Thu Bán Lẻ)
            </h2>
          </div>

          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full text-left border-collapse text-sm print:text-xs print:border print:border-gray-300">
              <thead className="print:table-header-group">
                <tr className="bg-gray-50 text-xs text-gray-500 uppercase border-b border-gray-100 print:bg-gray-100 print:text-black print:border-b-2 print:border-gray-800">
                  <th className="px-5 py-3.5 font-medium print:p-2 print:border print:border-gray-300">Ngày Quyết Toán</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Đầu E5 / DO</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Nhập CPNB</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Xuất Vòi 10 (E5)</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Xuất Vòi 12 (DO)</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Cuối E5 CPNB</th>
                  <th className="px-5 py-3.5 font-medium text-right tabular-nums print:p-2 print:border print:border-gray-300">Tồn Cuối DO CPNB</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 print:divide-gray-300">
                {internalSupplyLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-gray-50 break-inside-avoid print:break-inside-avoid">
                    <td className="px-5 py-4 print:p-2 print:border print:border-gray-300">
                      <div className="font-bold text-gray-900">
                        {row.log_date} • {row.station_code}
                      </div>
                      <div className="text-xs text-gray-500 print:text-gray-700">{row.note}</div>
                    </td>
                    <td className="px-5 py-4 text-right text-xs text-gray-600 tabular-nums print:p-2 print:border print:border-gray-300">
                      {formatLiters(row.e5_open)}L / {formatLiters(row.do_open)}L
                    </td>
                    <td className="px-5 py-4 text-right font-semibold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                      {row.e5_import > 0
                        ? `+${formatLiters(row.e5_import)}L E5 / +${formatLiters(row.do_import)}L DO`
                        : '-'}
                    </td>
                    <td className="px-5 py-4 text-right font-semibold tabular-nums print:p-2 print:border print:border-gray-300">
                      -{formatLiters(row.e5_dispensed)} L
                    </td>
                    <td className="px-5 py-4 text-right font-semibold text-amber-700 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                      -{formatLiters(row.do_dispensed)} L
                    </td>
                    <td className="px-5 py-4 text-right font-bold text-green-700 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                      {formatLiters(row.e5_close)} L
                    </td>
                    <td className="px-5 py-4 text-right font-bold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                      {formatLiters(row.do_close)} L
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL NHẬP THÊM KHO DẦU NHỚT */}
      {showLubeImportModal && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full border border-gray-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <h3 className="text-base font-bold text-gray-900">Nhập Thêm Kho Dầu Nhớt Phụ Trợ</h3>
              <button onClick={() => setShowLubeImportModal(false)} className="text-gray-400">
                <i className="ph ph-x text-xl"></i>
              </button>
            </div>

            <form onSubmit={handleLubeImportSubmit} className="p-6 space-y-4 text-sm">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Chọn mặt hàng dầu nhớt *
                </label>
                <select
                  value={lubeImportForm.lube_id}
                  onChange={(e) =>
                    setLubeImportForm({ ...lubeImportForm, lube_id: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg font-medium"
                >
                  {lubeInventory.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.lube_name} (Tồn hiện tại: {item.closing_qty} {item.unit_name})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Số lượng nhập thêm (Chai / Bình / Lít) *
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  value={lubeImportForm.add_qty}
                  onChange={(e) =>
                    setLubeImportForm({ ...lubeImportForm, add_qty: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-[var(--teal)]/30 rounded-lg font-bold"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLubeImportModal(false)}
                  className="px-4 py-2 border border-gray-200 rounded-lg text-xs"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold"
                >
                  Cộng Tồn Kho Nhớt
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}