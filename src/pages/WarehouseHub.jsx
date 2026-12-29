import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { sameStationId } from '../services/stationInfrastructureService';
import { fetchPurchaseInvoiceAllocations } from '../services/stationAllocationService';
import { STANDARD_FUELS } from '../utils/fuelMatcher';
import { normalizeFuelKey } from '../utils/cogsEngine';
import {
  normalizeInvoiceLineItems,
  buildInvoiceItemSummary,
} from '../utils/invoiceItemNormalizer';
import { getTodayVN, formatDateVN } from '../utils/vnDate';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import VoucherDetailEditModal from '../components/VoucherDetailEditModal';

const formatVND = (val) => Math.round(Number(val || 0)).toLocaleString('vi-VN');
const formatLiters = (val) =>
  Number(val || 0).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/**
 * WarehouseHub — Phân hệ Kho hàng & Quản lý Phiếu Nhập/Xuất kho (TK 1561 • Chuẩn TT99/2025/TT-BTC)
 * 4 tab: Tồn kho NXT | Phiếu Nhập Kho (PNK) | Phiếu Xuất Kho (PXK) | Thẻ kho chi tiết (S10-DN)
 */
export default function WarehouseHub({ setActiveTab }) {
  const { userProfile } = useAuth();
  const roleCode = userProfile?.role_code || 'SALES';
  const {
    stations = [],
    purchaseInvoices = [],
    salesInvoices = [],
    tankDeliveries = [],
    shiftLogs = [],
    openingBalances = {},
    itemsCatalog = [],
    allJournalEntries = [],
    lubeInventory = [],
  } = useData();

  const isAuthorized = ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'].includes(roleCode);

  const [subTab, setSubTab] = useState('NXT'); // 'NXT' | 'PNK' | 'PXK' | 'STOCK_CARD'
  const [nxtMode, setNxtMode] = useState('INVOICE'); // 'INVOICE' | 'M16' | 'COMPARE'
  const [filterMode, setFilterMode] = useState('ALL'); // 'ALL' | 'MONTH' | 'DATE_RANGE'
  const [periodMonth, setPeriodMonth] = useState('ALL'); // Mặc định 'ALL' (Cả năm) để mở ra thấy ngay hóa đơn mọi tháng
  const [dateFrom, setDateFrom] = useState(() => getTodayVN());
  const [dateTo, setDateTo] = useState(() => getTodayVN());
  const [stationFilter, setStationFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFuelCode, setSelectedFuelCode] = useState('DO_005S');
  const [previewDoc, setPreviewDoc] = useState(null);
  const [editVoucherId, setEditVoucherId] = useState(null);
  const [purchaseAllocations, setPurchaseAllocations] = useState([]);

  useEffect(() => {
    let cancelled = false;
    if (!userProfile?.company_id) return undefined;
    fetchPurchaseInvoiceAllocations({ companyId: userProfile.company_id }).then((res) => {
      if (!cancelled && Array.isArray(res?.data)) {
        setPurchaseAllocations(res.data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userProfile?.company_id, purchaseInvoices.length]);

  const allocsByPurchaseId = useMemo(() => {
    const m = new Map();
    (purchaseAllocations || []).forEach((al) => {
      if (!al?.purchase_invoice_id || al.allocation_type !== 'FUEL_1561') return;
      const key = String(al.purchase_invoice_id);
      if (!m.has(key)) m.set(key, []);
      m.get(key).push(al);
    });
    return m;
  }, [purchaseAllocations]);

  const isFilteredPeriod =
    (filterMode === 'MONTH' && Boolean(periodMonth) && periodMonth !== 'ALL') ||
    (filterMode === 'DATE_RANGE' && Boolean(dateFrom || dateTo));

  const periodLabel = useMemo(() => {
    if (filterMode === 'DATE_RANGE') {
      if (dateFrom && dateTo && dateFrom === dateTo) return `Ngày ${formatDateVN(dateFrom)}`;
      return `${dateFrom ? formatDateVN(dateFrom) : '...'} → ${dateTo ? formatDateVN(dateTo) : '...'}`;
    }
    if (filterMode === 'MONTH' && periodMonth && periodMonth !== 'ALL') {
      return `Tháng ${periodMonth}`;
    }
    return 'Cả năm';
  }, [filterMode, periodMonth, dateFrom, dateTo]);

  const inPeriod = (rawDate) => {
    if (!isFilteredPeriod) return true;
    const d = String(rawDate || '').slice(0, 10);
    if (!d) return false;
    if (filterMode === 'DATE_RANGE') {
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    }
    return d.startsWith(periodMonth);
  };

  const beforePeriod = (rawDate) => {
    if (!isFilteredPeriod) return false;
    const d = String(rawDate || '').slice(0, 10);
    if (!d) return false;
    if (filterMode === 'DATE_RANGE') {
      return Boolean(dateFrom) && d < dateFrom;
    }
    return d < `${periodMonth}-01`;
  };

  const matchStation = (row) => {
    if (stationFilter === 'ALL') return true;
    if (!row?.station_id && !row?.station_code) return true;
    if (row?.station_id && sameStationId(row.station_id, stationFilter)) return true;
    const st = stations.find((s) => sameStationId(s.id, stationFilter));
    const stCode = String(st?.station_code || '').toUpperCase();
    if (stCode) {
      if (row?.station_code && String(row.station_code).toUpperCase() === stCode) return true;
      if (row?.station_id && String(row.station_id).toUpperCase() === stCode) return true;
    }
    return false;
  };

  // Bộ lọc CHẶT cho Tồn kho đầu kỳ: khi xem riêng 1 trạm (VD HSP-CH18), tuyệt đối KHÔNG cộng dồn
  // dòng tồn đầu kỳ của trạm khác (HSP-CH22) hoặc dòng gán chung toàn công ty (station_id trống / ALL).
  const matchOpeningStation = (row) => {
    if (stationFilter === 'ALL') return true;
    const rawId = String(row?.station_id || '').trim();
    const rawCode = String(row?.station_code || '').trim().toUpperCase();
    if ((!rawId || rawId.toUpperCase() === 'ALL') && (!rawCode || rawCode === 'ALL')) {
      return false;
    }
    if (rawId && sameStationId(rawId, stationFilter)) return true;
    const st = stations.find((s) => sameStationId(s.id, stationFilter));
    const stCode = String(st?.station_code || st?.code || '').toUpperCase();
    if (stCode && (rawCode === stCode || rawId.toUpperCase() === stCode)) return true;
    return false;
  };

  const stationCodeById = useMemo(() => {
    const m = new Map();
    (stations || []).forEach((s) => m.set(String(s.id), s.station_code || s.station_name || 'CH'));
    return m;
  }, [stations]);

  // Map TK Nợ từ Sổ cái để nhận diện chính xác hóa đơn nhập kho (1561/152/153)
  const voucherDebitMap = useMemo(() => {
    const m = new Map();
    (allJournalEntries || []).forEach((je) => {
      if (!je?.voucher_id) return;
      const dr = String(je.debit_account || '').trim();
      if (!dr || dr.startsWith('133')) return;
      if (!m.has(String(je.voucher_id))) m.set(String(je.voucher_id), dr);
    });
    return m;
  }, [allJournalEntries]);

  // 1. Danh sách Phiếu Nhập Kho (PNK) từ Hóa đơn mua vào INVENTORY_STOCK + Phiếu nhập bồn tank_deliveries
  const pnkRows = useMemo(() => {
    const list = [];
    const seenPiIds = new Set();
    const seenInvNos = new Set();

    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((inv) => {
      if (!inv) return;
      const status = String(inv.status || '').toUpperCase();
      if (status === 'REVERSED' || status === 'VOIDED' || status === 'DRAFT') return;
      const pm = String(inv.posting_mode || '').toUpperCase();
      const drAcc =
        inv.target_account ||
        inv.debit_account ||
        (inv.voucher_id ? voucherDebitMap.get(String(inv.voucher_id)) : '') ||
        (pm === 'INVENTORY_STOCK' ? '1561' : '');
      const isStock = pm ? pm === 'INVENTORY_STOCK' : /^(156|152|153)/.test(String(drAcc));
      if (!isStock) return;
      if (!inPeriod(inv.invoice_date || inv.created_at)) return;

      const subPlusEnv = Math.round(Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0) + Number(inv.env_tax_amount || 0));
      const lineItems = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.description || inv.seller_name || 'Hàng hóa nhập kho',
        fallbackAmount: subPlusEnv || Number(inv.total_amount || 0),
        itemsCatalog,
      });

      const piSplits = allocsByPurchaseId.get(String(inv.id)) || [];
      if (piSplits.length > 1) {
        seenPiIds.add(String(inv.id));
        if (inv.invoice_no) seenInvNos.add(String(inv.invoice_no).trim());
        piSplits.forEach((sp, spIdx) => {
          const spStation = { station_id: sp.station_id, station_code: stationCodeById.get(String(sp.station_id)) || 'CH' };
          if (!matchStation(spStation)) return;
          const ratio = Number(sp.ratio_pct || 0) > 0 ? Number(sp.ratio_pct) / 100 : 1 / piSplits.length;
          const scaledLines = lineItems.map((l) => ({
            ...l,
            raw_qty: Number((Number(l.raw_qty || 0) * ratio).toFixed(3)),
            amount: Math.round(Number(l.amount || 0) * ratio),
          }));
          const spQty = Number(sp.quantity_liters || 0) > 0
            ? Number(sp.quantity_liters)
            : scaledLines.reduce((s, l) => s + Number(l.raw_qty || 0), 0);
          list.push({
            id: `PI-${inv.id}-SP${spIdx}`,
            linked_voucher_id: inv.voucher_id || null,
            source: 'HĐ Mua vào 1561 (Xe ghép)',
            voucher_no: `PNK-${String(inv.invoice_no || inv.id).slice(-6)}-${spIdx + 1}`,
            date: (inv.invoice_date || inv.created_at || '').slice(0, 10),
            invoice_ref: `${inv.invoice_serial ? `${inv.invoice_serial}/` : ''}${inv.invoice_no || ''}`,
            partner_name: inv.seller_name || 'Nhà cung cấp',
            partner_tax_code: inv.seller_tax_code || '',
            station_id: sp.station_id,
            station_code: spStation.station_code,
            debit_account: drAcc || '1561',
            item_summary: `${buildInvoiceItemSummary(scaledLines, 'Xăng dầu nhập kho')} [${spStation.station_code}]`,
            line_items: scaledLines,
            total_qty: Number(spQty.toFixed(2)),
            amount: Math.round(Number(sp.amount || 0)),
          });
        });
        return;
      }

      if (!matchStation(inv)) return;
      const totalLiters = lineItems.reduce((s, l) => s + Number(l.raw_qty || 0), 0);
      const stCode = inv.station_code || stationCodeById.get(String(inv.station_id)) || 'VP';

      seenPiIds.add(String(inv.id));
      if (inv.invoice_no) seenInvNos.add(String(inv.invoice_no).trim());

      list.push({
        id: `PI-${inv.id}`,
        linked_voucher_id: inv.voucher_id || null,
        source: 'HĐ Mua vào 1561',
        voucher_no: `PNK-${String(inv.invoice_no || inv.id).slice(-6)}`,
        date: (inv.invoice_date || inv.created_at || '').slice(0, 10),
        invoice_ref: `${inv.invoice_serial ? `${inv.invoice_serial}/` : ''}${inv.invoice_no || ''}`,
        partner_name: inv.seller_name || 'Nhà cung cấp',
        partner_tax_code: inv.seller_tax_code || '',
        station_id: inv.station_id || null,
        station_code: stCode,
        debit_account: drAcc || '1561',
        item_summary: buildInvoiceItemSummary(lineItems, 'Hàng hóa nhập kho'),
        line_items: lineItems,
        total_qty: Number(totalLiters.toFixed(2)),
        amount: subPlusEnv || Math.round(Number(inv.total_amount || 0)),
      });
    });

    // Bổ sung các phiếu nhập bồn chưa có hóa đơn purchase_invoice tương ứng
    (Array.isArray(tankDeliveries) ? tankDeliveries : []).forEach((d) => {
      if (!d) return;
      if (d.purchase_invoice_id && seenPiIds.has(String(d.purchase_invoice_id))) return;
      if (d.invoice_no && seenInvNos.has(String(d.invoice_no).trim())) return;
      const dDate = (d.delivery_date || d.invoice_date || d.created_at || '').slice(0, 10);
      if (!inPeriod(dDate) || !matchStation(d)) return;

      const fuelKey = normalizeFuelKey(d.item_code || d.fuel_code || d.fuel_type);
      const fuelName = STANDARD_FUELS[fuelKey]?.fuel_name || d.fuel_name || d.item_code || 'Xăng dầu nhập bồn';
      const liters = Number(d.actual_liters ?? d.liters ?? 0);
      const amt = Math.round(Number(d.amount ?? d.pre_tax_amount ?? liters * Number(d.unit_price || 0)));
      const unitPrice = Number(d.unit_price || (liters > 0 ? amt / liters : 0));
      const stCode = d.station_code || stationCodeById.get(String(d.station_id)) || 'CH';

      list.push({
        id: `TD-${d.id}`,
        linked_voucher_id: d.voucher_id || null,
        source: 'Nhập xe bồn',
        voucher_no: `PNK-${String(d.invoice_no || d.id).slice(-6)}`,
        date: dDate,
        invoice_ref: d.invoice_no ? `HĐ ${d.invoice_no}` : 'Phiếu đo bồn',
        partner_name: d.supplier_name || 'Nhà cung cấp xăng dầu',
        partner_tax_code: '',
        station_id: d.station_id || null,
        station_code: stCode,
        debit_account: '1561',
        item_summary: `${fuelName} (${formatLiters(liters)} Lít)`,
        line_items: [
          {
            line_no: 1,
            item_code: fuelKey || d.item_code || '',
            item_name: fuelName,
            fuel_type: fuelKey,
            is_fuel: Boolean(STANDARD_FUELS[fuelKey]),
            unit: 'Lít',
            doc_qty: liters || 1,
            actual_qty: liters || 1,
            raw_qty: liters,
            unit_price: Math.round(unitPrice),
            exact_unit_price: unitPrice,
            amount: amt,
          },
        ],
        total_qty: Number(liters.toFixed(2)),
        amount: amt,
      });
    });

    return list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [purchaseInvoices, tankDeliveries, voucherDebitMap, itemsCatalog, stationCodeById, filterMode, periodMonth, dateFrom, dateTo, stationFilter, allocsByPurchaseId]);

  // 2. Danh sách Phiếu Xuất Kho (PXK) từ Hóa đơn bán ra (sales_invoices)
  const pxkRows = useMemo(() => {
    const list = [];
    (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((inv) => {
      if (!inv) return;
      const status = String(inv.status || '').toUpperCase();
      if (status === 'REVERSED' || status === 'VOIDED' || status === 'DRAFT') return;
      const sDate = (inv.invoice_date || inv.created_at || '').slice(0, 10);
      if (!inPeriod(sDate) || !matchStation(inv)) return;

      const subPlusEnv = Math.round(Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0) + Number(inv.env_tax_amount || 0));
      const lineItems = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.buyer_name || 'Xăng dầu xuất bán',
        fallbackAmount: subPlusEnv || Number(inv.total_amount || 0),
        itemsCatalog,
      });
      const totalLiters = lineItems.reduce((s, l) => s + Number(l.raw_qty || 0), 0);
      const stCode = inv.station_code || stationCodeById.get(String(inv.station_id)) || 'CH';

      list.push({
        id: `SI-${inv.id}`,
        linked_voucher_id: inv.voucher_id || null,
        source: inv.buyer_tax_code ? 'HĐ Bán ra B2B' : 'HĐ Bán lẻ ngày',
        voucher_no: `PXK-${String(inv.invoice_no || inv.id).slice(-6)}`,
        date: sDate,
        invoice_ref: `${inv.invoice_serial ? `${inv.invoice_serial}/` : ''}${inv.invoice_no || ''}`,
        partner_name: inv.buyer_name || 'Khách lẻ tại trạm',
        partner_tax_code: inv.buyer_tax_code || '',
        station_id: inv.station_id || null,
        station_code: stCode,
        item_summary: buildInvoiceItemSummary(lineItems, 'Xăng dầu xuất bán'),
        line_items: lineItems,
        total_qty: Number(totalLiters.toFixed(2)),
        revenue_amount: subPlusEnv || Math.round(Number(inv.total_amount || 0)),
        total_amount: Math.round(Number(inv.total_amount || 0)),
      });
    });

    return list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [salesInvoices, itemsCatalog, stationCodeById, filterMode, periodMonth, dateFrom, dateTo, stationFilter]);

  // 3. Tổng hợp Sổ Nhập – Xuất – Tồn theo từng mặt hàng xăng dầu (TK 1561 + Giá vốn BQGQ)
  const activeShiftsInPeriod = useMemo(
    () =>
      (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
        (s) => inPeriod(s.date || s.shift_date) && matchStation(s)
      ),
    [shiftLogs, filterMode, periodMonth, dateFrom, dateTo, stationFilter]
  );

  // 3a. Tồn đầu kỳ lũy kế (carry-forward) từ 01/01 đến trước kỳ đang chọn (khi có lọc Tháng hoặc Từ ngày)
  const carryForwardByFuel = useMemo(() => {
    const map = {};
    if (!isFilteredPeriod) return map;

    const addDelta = (fk, inQ = 0, inV = 0, outQ = 0) => {
      if (!fk || !STANDARD_FUELS[fk]) return;
      if (!map[fk]) map[fk] = { inQty: 0, inVal: 0, outQty: 0 };
      map[fk].inQty += Number(inQ || 0);
      map[fk].inVal += Number(inV || 0);
      map[fk].outQty += Number(outQ || 0);
    };

    const seenPriorPiIds = new Set();
    const seenPriorInvNos = new Set();
    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((inv) => {
      if (!inv) return;
      const status = String(inv.status || '').toUpperCase();
      if (status === 'REVERSED' || status === 'VOIDED' || status === 'DRAFT') return;
      const pm = String(inv.posting_mode || '').toUpperCase();
      const drAcc =
        inv.target_account ||
        inv.debit_account ||
        (inv.voucher_id ? voucherDebitMap.get(String(inv.voucher_id)) : '') ||
        (pm === 'INVENTORY_STOCK' ? '1561' : '');
      const isStock = pm ? pm === 'INVENTORY_STOCK' : /^(156|152|153)/.test(String(drAcc));
      if (!isStock || !beforePeriod(inv.invoice_date || inv.created_at)) return;

      const subPlusEnv = Math.round(Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0) + Number(inv.env_tax_amount || 0));
      const lineItems = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.description || inv.seller_name || 'Hàng hóa nhập kho',
        fallbackAmount: subPlusEnv || Number(inv.total_amount || 0),
        itemsCatalog,
      });

      const piSplits = allocsByPurchaseId.get(String(inv.id)) || [];
      if (piSplits.length > 1) {
        seenPriorPiIds.add(String(inv.id));
        if (inv.invoice_no) seenPriorInvNos.add(String(inv.invoice_no).trim());
        piSplits.forEach((sp) => {
          const spStation = { station_id: sp.station_id, station_code: stationCodeById.get(String(sp.station_id)) || 'CH' };
          if (!matchStation(spStation)) return;
          const ratio = Number(sp.ratio_pct || 0) > 0 ? Number(sp.ratio_pct) / 100 : 1 / piSplits.length;
          lineItems.forEach((it) => {
            const fk = normalizeFuelKey(it.fuel_type || it.item_code);
            if (Number(it.raw_qty || 0) > 0) addDelta(fk, Number(it.raw_qty) * ratio, Number(it.amount || 0) * ratio, 0);
          });
        });
        return;
      }

      if (!matchStation(inv)) return;
      seenPriorPiIds.add(String(inv.id));
      if (inv.invoice_no) seenPriorInvNos.add(String(inv.invoice_no).trim());
      lineItems.forEach((it) => {
        const fk = normalizeFuelKey(it.fuel_type || it.item_code);
        if (Number(it.raw_qty || 0) > 0) addDelta(fk, Number(it.raw_qty), Number(it.amount || 0), 0);
      });
    });

    (Array.isArray(tankDeliveries) ? tankDeliveries : []).forEach((d) => {
      if (!d) return;
      if (d.purchase_invoice_id && seenPriorPiIds.has(String(d.purchase_invoice_id))) return;
      if (d.invoice_no && seenPriorInvNos.has(String(d.invoice_no).trim())) return;
      const dDate = (d.delivery_date || d.invoice_date || d.created_at || '').slice(0, 10);
      if (!beforePeriod(dDate) || !matchStation(d)) return;
      const fk = normalizeFuelKey(d.item_code || d.fuel_code || d.fuel_type);
      const liters = Number(d.actual_liters ?? d.liters ?? 0);
      const amt = Number(d.amount ?? d.pre_tax_amount ?? liters * Number(d.unit_price || 0));
      if (liters > 0) addDelta(fk, liters, amt, 0);
    });

    if (nxtMode === 'M16') {
      (Array.isArray(shiftLogs) ? shiftLogs : []).forEach((sh) => {
        if (!sh || !beforePeriod(sh.date || sh.shift_date) || !matchStation(sh)) return;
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
          if (q > 0) addDelta(fk, 0, 0, q);
        });
      });
    } else {
      (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((si) => {
        if (!si) return;
        const status = String(si.status || '').toUpperCase();
        if (status === 'REVERSED' || status === 'VOIDED' || status === 'DRAFT') return;
        if (!beforePeriod(si.invoice_date || si.created_at) || !matchStation(si)) return;
        const lineItems = normalizeInvoiceLineItems(si, { itemsCatalog });
        lineItems.forEach((it) => {
          const fk = normalizeFuelKey(it.fuel_type || it.item_code);
          if (Number(it.raw_qty || 0) > 0) addDelta(fk, 0, 0, Number(it.raw_qty));
        });
      });
    }

    return map;
  }, [purchaseInvoices, tankDeliveries, salesInvoices, shiftLogs, voucherDebitMap, itemsCatalog, stationCodeById, filterMode, periodMonth, dateFrom, dateTo, stationFilter, allocsByPurchaseId, nxtMode]);

  const nxtSummary = useMemo(() => {
    const invOpen = (Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : []).filter((i) =>
      matchOpeningStation(i)
    );
    const inboundMoves = [];
    pnkRows.forEach((pnk) => {
      pnk.line_items.forEach((it) => {
        const fk = normalizeFuelKey(it.fuel_type || it.item_code);
        if (!fk || !STANDARD_FUELS[fk] || Number(it.raw_qty || 0) <= 0) return;
        inboundMoves.push({
          fuel_type: fk,
          qty: Number(it.raw_qty || 0),
          amount: Number(it.amount || 0),
        });
      });
    });

    const invoiceOutboundMoves = [];
    pxkRows.forEach((pxk) => {
      pxk.line_items.forEach((it) => {
        const fk = normalizeFuelKey(it.fuel_type || it.item_code);
        if (!fk || !STANDARD_FUELS[fk] || Number(it.raw_qty || 0) <= 0) return;
        invoiceOutboundMoves.push({ fuel_type: fk, qty: Number(it.raw_qty || 0), rev: Number(it.amount || 0) });
      });
    });

    const m16OutboundMoves = [];
    activeShiftsInPeriod.forEach((sh) => {
      const readings = Array.isArray(sh.pumpReadings || sh.nozzle_readings || sh.readings)
        ? sh.pumpReadings || sh.nozzle_readings || sh.readings
        : [];
      readings.forEach((pr) => {
        if (pr.is_internal) return;
        const fk = normalizeFuelKey(pr.item_code || pr.fuel_type || pr.fuel_code);
        if (!fk || !STANDARD_FUELS[fk]) return;
        const q = Math.max(
          0,
          Number(
            pr.sold_liters ??
              pr.total_liters ??
              pr.volume_liters ??
              Number(pr.closing_meter ?? pr.mech_close ?? 0) - Number(pr.opening_meter ?? pr.mech_open ?? 0)
          )
        );
        if (q > 0) m16OutboundMoves.push({ fuel_type: fk, qty: q, rev: Number(pr.revenue || pr.amount || 0) });
      });
    });

    const rows = Object.keys(STANDARD_FUELS)
      .map((code) => {
        const openRows = invOpen.filter((i) => normalizeFuelKey(i.item_code || i.fuel_code) === code);
        const yearOpenQty = openRows.reduce((s, i) => s + Number(i.opening_qty || 0), 0);
        const yearOpenVal = openRows.reduce((s, i) => s + Number(i.opening_value || 0), 0);
        const prior = carryForwardByFuel[code] || { inQty: 0, inVal: 0, outQty: 0 };
        const priorAvailQty = yearOpenQty + prior.inQty;
        const priorAvailVal = yearOpenVal + prior.inVal;
        const priorUnitCost = priorAvailQty > 0 && priorAvailVal > 0 ? priorAvailVal / priorAvailQty : 0;
        const openQty = isFilteredPeriod ? priorAvailQty - prior.outQty : yearOpenQty;
        const openVal =
          isFilteredPeriod
            ? priorUnitCost > 0
              ? Math.round(openQty * priorUnitCost)
              : yearOpenVal
            : yearOpenVal;

        const inList = inboundMoves.filter((m) => m.fuel_type === code);
        const inQty = inList.reduce((s, m) => s + m.qty, 0);
        const inVal = inList.reduce((s, m) => s + m.amount, 0);

        const invOutList = invoiceOutboundMoves.filter((m) => m.fuel_type === code);
        const invoiceOutQty = invOutList.reduce((s, m) => s + m.qty, 0);
        const invoiceSalesRev = invOutList.reduce((s, m) => s + m.rev, 0);

        const m16OutList = m16OutboundMoves.filter((m) => m.fuel_type === code);
        const m16OutQty = m16OutList.reduce((s, m) => s + m.qty, 0);
        const m16SalesRev = m16OutList.reduce((s, m) => s + m.rev, 0);

        const outQty = nxtMode === 'M16' ? m16OutQty : invoiceOutQty;
        const salesRev = nxtMode === 'M16' ? m16SalesRev : invoiceSalesRev;

        const availQty = openQty + inQty;
        const availVal = openVal + inVal;
        const bqgqCost = availQty > 0 && availVal > 0 ? availVal / availQty : 0;
        const outCogs = bqgqCost > 0 ? Math.round(outQty * bqgqCost) : 0;
        const closingQty = Number((availQty - outQty).toFixed(2));
        const closingVal = bqgqCost > 0 ? Math.round(closingQty * bqgqCost) : 0;
        const bookClosingQty = Number((availQty - invoiceOutQty).toFixed(2));
        const m16ClosingQty = Number((availQty - m16OutQty).toFixed(2));
        const uninvoicedBacklogQty = Number((m16OutQty - invoiceOutQty).toFixed(2));

        return {
          code,
          name: STANDARD_FUELS[code]?.fuel_name || code,
          openQty: Number(openQty.toFixed(2)),
          openVal: Math.round(openVal),
          inQty: Number(inQty.toFixed(2)),
          inVal: Math.round(inVal),
          outQty: Number(outQty.toFixed(2)),
          invoiceOutQty: Number(invoiceOutQty.toFixed(2)),
          m16OutQty: Number(m16OutQty.toFixed(2)),
          uninvoicedBacklogQty,
          salesRev: Math.round(salesRev),
          bqgqCost: Math.round(bqgqCost),
          outCogs,
          closingQty,
          closingVal,
          bookClosingQty,
          m16ClosingQty,
          missingCost: outQty > 0 && bqgqCost <= 0,
        };
      })
      .filter(
        (r) =>
          r.code !== 'E5_RON92' ||
          r.openQty !== 0 ||
          r.inQty !== 0 ||
          r.invoiceOutQty !== 0 ||
          r.m16OutQty !== 0
      );

    const totals = rows.reduce(
      (acc, r) => {
        acc.openQty += r.openQty;
        acc.openVal += r.openVal;
        acc.inQty += r.inQty;
        acc.inVal += r.inVal;
        acc.outQty += r.outQty;
        acc.invoiceOutQty += r.invoiceOutQty;
        acc.m16OutQty += r.m16OutQty;
        acc.uninvoicedBacklogQty += r.uninvoicedBacklogQty;
        acc.outCogs += r.outCogs;
        acc.closingQty += r.closingQty;
        acc.closingVal += r.closingVal;
        return acc;
      },
      {
        openQty: 0,
        openVal: 0,
        inQty: 0,
        inVal: 0,
        outQty: 0,
        invoiceOutQty: 0,
        m16OutQty: 0,
        uninvoicedBacklogQty: 0,
        outCogs: 0,
        closingQty: 0,
        closingVal: 0,
      }
    );

    const outboundSource =
      nxtMode === 'M16'
        ? 'Thực tế Trụ bơm (M16)'
        : nxtMode === 'COMPARE'
          ? 'Đối soát M16 ↔ HĐĐT'
          : 'Sổ sách Hóa đơn (HĐĐT)';

    return { rows, totals, outboundSource, hasM16Data: m16OutboundMoves.length > 0 };
  }, [openingBalances, pnkRows, pxkRows, activeShiftsInPeriod, nxtMode, carryForwardByFuel, filterMode, periodMonth, dateFrom, dateTo, stationFilter, stations]);

  // 4. Thẻ kho chi tiết (S10-DN) cho 1 mặt hàng đang chọn
  const stockCardRows = useMemo(() => {
    const invOpen = (Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : []).filter((i) =>
      matchOpeningStation(i)
    );
    const yearOpenQty = invOpen
      .filter((i) => normalizeFuelKey(i.item_code || i.fuel_code) === selectedFuelCode)
      .reduce((s, i) => s + Number(i.opening_qty || 0), 0);
    const prior = carryForwardByFuel[selectedFuelCode] || { inQty: 0, outQty: 0 };
    const openQty = isFilteredPeriod ? yearOpenQty + prior.inQty - prior.outQty : yearOpenQty;

    const events = [];
    pnkRows.forEach((pnk) => {
      pnk.line_items.forEach((it) => {
        if (normalizeFuelKey(it.fuel_type || it.item_code) !== selectedFuelCode) return;
        if (Number(it.raw_qty || 0) <= 0) return;
        events.push({
          id: `${pnk.id}-${it.line_no}`,
          date: pnk.date,
          type: 'IN',
          voucher_no: pnk.voucher_no,
          ref: pnk.invoice_ref,
          station_code: pnk.station_code,
          desc: `Nhập kho từ ${pnk.partner_name}`,
          in_qty: Number(it.raw_qty || 0),
          out_qty: 0,
          unit_price: it.unit_price || 0,
          amount: it.amount || 0,
        });
      });
    });

    pxkRows.forEach((pxk) => {
      pxk.line_items.forEach((it) => {
        if (normalizeFuelKey(it.fuel_type || it.item_code) !== selectedFuelCode) return;
        if (Number(it.raw_qty || 0) <= 0) return;
        events.push({
          id: `${pxk.id}-${it.line_no}`,
          date: pxk.date,
          type: 'OUT',
          voucher_no: pxk.voucher_no,
          ref: pxk.invoice_ref,
          station_code: pxk.station_code,
          desc: `Xuất bán cho ${pxk.partner_name}`,
          in_qty: 0,
          out_qty: Number(it.raw_qty || 0),
          unit_price: it.unit_price || 0,
          amount: it.amount || 0,
        });
      });
    });

    events.sort((a, b) => {
      const cmp = (a.date || '').localeCompare(b.date || '');
      if (cmp !== 0) return cmp;
      return a.type === 'IN' ? -1 : 1;
    });

    let running = openQty;
    const withBalance = events.map((ev) => {
      running = Number((running + ev.in_qty - ev.out_qty).toFixed(2));
      return { ...ev, balance_qty: running };
    });

    return { openQty: Number(openQty.toFixed(2)), events: withBalance, closingQty: Number(running.toFixed(2)) };
  }, [openingBalances, pnkRows, pxkRows, selectedFuelCode, carryForwardByFuel, filterMode, periodMonth, dateFrom, dateTo, stationFilter, stations]);

  const filteredPnkRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return pnkRows;
    return pnkRows.filter(
      (r) =>
        (r.voucher_no || '').toLowerCase().includes(q) ||
        (r.invoice_ref || '').toLowerCase().includes(q) ||
        (r.partner_name || '').toLowerCase().includes(q) ||
        (r.item_summary || '').toLowerCase().includes(q)
    );
  }, [pnkRows, searchTerm]);

  const filteredPxkRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return pxkRows;
    return pxkRows.filter(
      (r) =>
        (r.voucher_no || '').toLowerCase().includes(q) ||
        (r.invoice_ref || '').toLowerCase().includes(q) ||
        (r.partner_name || '').toLowerCase().includes(q) ||
        (r.item_summary || '').toLowerCase().includes(q)
    );
  }, [pxkRows, searchTerm]);

  const openPrintPNK = (row) => {
    setPreviewDoc({
      voucherData: {
        voucher_no: row.voucher_no,
        voucher_type: 'PNK',
        voucher_date: row.date || getTodayVN(),
        station_id: row.station_code || 'VP',
        partner_name: row.partner_name,
        partner_tax_code: row.partner_tax_code,
        reason: row.item_summary,
        debit_account: row.debit_account || '1561',
        credit_account: '331',
        amount: row.amount,
        source_ref_id: `HĐ ${row.invoice_ref}`,
        items: row.line_items.map((it) => ({
          item_code: it.item_code || '',
          item_name: it.item_name,
          unit: it.unit || 'Lít',
          doc_qty: it.doc_qty || 1,
          actual_qty: it.actual_qty || it.doc_qty || 1,
          unit_price: it.unit_price || 0,
          amount: it.amount || 0,
        })),
      },
    });
  };

  const openPrintPXK = (row) => {
    setPreviewDoc({
      voucherData: {
        voucher_no: row.voucher_no,
        voucher_type: 'PXK',
        voucher_date: row.date || getTodayVN(),
        station_id: row.station_code || 'CH',
        partner_name: row.partner_name,
        partner_tax_code: row.partner_tax_code,
        reason: row.item_summary,
        debit_account: '131',
        credit_account: '5111',
        amount: row.revenue_amount,
        source_ref_id: `HĐĐT ${row.invoice_ref}`,
        items: row.line_items.map((it) => ({
          item_code: it.item_code || '',
          item_name: it.item_name,
          unit: it.unit || 'Lít',
          doc_qty: it.doc_qty || 1,
          actual_qty: it.actual_qty || it.doc_qty || 1,
          unit_price: it.unit_price || 0,
          amount: it.amount || 0,
        })),
      },
    });
  };

  if (!isAuthorized) {
    return (
      <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-8 text-center max-w-lg mx-auto my-12">
        <div className="w-12 h-12 bg-amber-50 text-amber-600 rounded-xl flex items-center justify-center mx-auto mb-4 text-2xl">
          <i className="ph ph-shield-warning" />
        </div>
        <h2 className="text-lg font-semibold text-slate-800 mb-2">403 — Phân quyền hạn chế</h2>
        <p className="text-xs text-slate-500 mb-5">
          Phân hệ Kho hàng &amp; Phiếu Nhập/Xuất chỉ dành cho Ban Giám đốc, Kế toán và Cửa hàng trưởng.
        </p>
        <button
          type="button"
          onClick={() => setActiveTab?.('dashboard')}
          className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
        >
          Về Tổng quan
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header gọn 1 hàng theo chuẩn Soft Minimalism */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-xl font-bold text-slate-800">Kho hàng &amp; Phiếu Nhập / Xuất</h1>
          <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-semibold bg-[#E8F7F4] text-[#0D9488]">
            TK 1561 • TT99
          </span>
          <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-medium bg-slate-100 text-slate-600">
            Xuất kho: {nxtSummary.outboundSource}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setActiveTab?.('tanks')}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200/80 text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <i className="ph ph-drop-half-bottom mr-1.5" />
            Đo bồn &amp; Hao hụt
          </button>
          <button
            type="button"
            onClick={() => setActiveTab?.('accounting_gl')}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#0D9488] text-white hover:bg-teal-700 cursor-pointer"
          >
            <i className="ph ph-calculator mr-1.5" />
            Chạy Giá vốn BQGQ (632/1561)
          </button>
        </div>
      </div>

      {/* 4 Thẻ KPI Pastel */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center text-xl shrink-0">
            <i className="ph ph-arrow-down-left" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500">Tổng Nhập kho</div>
            <div className="text-xl font-bold text-slate-800 tabular-nums">
              {formatLiters(nxtSummary.totals.inQty)} L
            </div>
            <div className="text-xs text-emerald-600 font-medium tabular-nums">
              {formatVND(nxtSummary.totals.inVal)} ₫
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center text-xl shrink-0">
            <i className="ph ph-arrow-up-right" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500">Tổng Xuất bán</div>
            <div className="text-xl font-bold text-slate-800 tabular-nums">
              {formatLiters(nxtSummary.totals.outQty)} L
            </div>
            <div className="text-xs text-amber-600 font-medium tabular-nums">
              GV BQGQ: {formatVND(nxtSummary.totals.outCogs)} ₫
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center text-xl shrink-0">
            <i className="ph ph-package" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500">
              {nxtMode === 'M16' ? 'Tồn thực tế bồn (M16)' : 'Tồn kho cuối sổ sách (HĐĐT)'}
            </div>
            <div className={`text-xl font-bold tabular-nums ${nxtSummary.totals.closingQty < 0 ? 'text-rose-600' : 'text-slate-800'}`}>
              {formatLiters(nxtSummary.totals.closingQty)} L
            </div>
            <div className="text-xs text-blue-600 font-medium tabular-nums">
              {formatVND(nxtSummary.totals.closingVal)} ₫
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center text-xl shrink-0">
            <i className="ph ph-files" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500">Phiếu Kho trong kỳ</div>
            <div className="text-xl font-bold text-slate-800 tabular-nums">
              {pnkRows.length} PNK / {pxkRows.length} PXK
            </div>
            <div className="text-xs text-purple-600 font-medium">
              {filterMode === 'ALL' ? 'Toàn bộ năm hiện tại' : periodLabel}
            </div>
          </div>
        </div>
      </div>

      {/* Thanh lọc & Segmented Control */}
      <div className="bg-white rounded-2xl px-5 py-3 shadow-[0_2px_10px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 flex flex-wrap items-center justify-between gap-3">
        <div className="bg-slate-100/80 p-1 rounded-xl inline-flex flex-wrap gap-1">
          {[
            { id: 'NXT', label: 'Tồn kho NXT (1561)' },
            { id: 'PNK', label: `Phiếu Nhập Kho (${pnkRows.length})` },
            { id: 'PXK', label: `Phiếu Xuất Kho (${pxkRows.length})` },
            { id: 'STOCK_CARD', label: 'Thẻ kho S10-DN' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                subTab === t.id
                  ? 'bg-white text-slate-800 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setFilterMode('ALL');
              setPeriodMonth('ALL');
            }}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              filterMode === 'ALL'
                ? 'bg-[#E8F7F4] text-[#0D9488]'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            Cả năm
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('DATE_RANGE')}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer inline-flex items-center gap-1 ${
              filterMode === 'DATE_RANGE'
                ? 'bg-[#E8F7F4] text-[#0D9488]'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <i className="ph ph-calendar-blank" />
            Theo ngày
          </button>
          {filterMode === 'DATE_RANGE' ? (
            <div className="flex items-center gap-1.5 flex-wrap">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  const v = e.target.value;
                  setDateFrom(v);
                  if (dateTo && v && v > dateTo) setDateTo(v);
                }}
                title="Từ ngày"
                className="px-2.5 py-1.5 rounded-xl text-xs bg-slate-50 border border-teal-200 text-slate-700 font-medium"
              />
              <span className="text-xs text-slate-400">→</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  const v = e.target.value;
                  setDateTo(v);
                  if (dateFrom && v && v < dateFrom) setDateFrom(v);
                }}
                title="Đến ngày"
                className="px-2.5 py-1.5 rounded-xl text-xs bg-slate-50 border border-teal-200 text-slate-700 font-medium"
              />
            </div>
          ) : (
            <input
              type="month"
              value={filterMode === 'MONTH' && periodMonth !== 'ALL' ? periodMonth : ''}
              onChange={(e) => {
                const v = e.target.value;
                if (v) {
                  setPeriodMonth(v);
                  setFilterMode('MONTH');
                } else {
                  setPeriodMonth('ALL');
                  setFilterMode('ALL');
                }
              }}
              className="px-2.5 py-1.5 rounded-xl text-xs bg-slate-50 border border-slate-200/80 text-slate-700 font-medium"
            />
          )}
          <select
            value={stationFilter}
            onChange={(e) => setStationFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl text-xs bg-slate-50 border border-slate-200/80 text-slate-700 font-medium"
          >
            <option value="ALL">Tất cả trạm</option>
            {(stations || []).map((st) => (
              <option key={st.id} value={st.id}>
                {st.station_code} — {st.station_name}
              </option>
            ))}
          </select>
          {(subTab === 'PNK' || subTab === 'PXK') && (
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm số phiếu, HĐ, mặt hàng..."
              className="px-3 py-1.5 rounded-xl text-xs bg-slate-50 border border-slate-200/80 text-slate-700 w-48"
            />
          )}
        </div>
      </div>

      {/* TAB 1: TỒN KHO NXT (1561) */}
      {subTab === 'NXT' && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-800">
                  {nxtMode === 'M16'
                    ? 'Bảng Nhập – Xuất – Tồn Thực Tế Trụ Bơm (M16 • Đặt hàng xe bồn)'
                    : nxtMode === 'COMPARE'
                      ? 'Đối Soát Sản Lượng Xuất M16 (Thực tế) ↔ HĐĐT (Sổ sách) & Hóa Đơn Tồn Đọng'
                      : 'Bảng Tổng Hợp Nhập – Xuất – Tồn Sổ Sách (TK 1561 • Theo Hóa đơn Mua – Bán)'}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="bg-slate-100/80 p-1 rounded-xl inline-flex flex-wrap gap-1">
                  {[
                    { id: 'INVOICE', label: 'NXT Sổ sách (HĐĐT)' },
                    { id: 'M16', label: 'NXT Thực tế (M16)' },
                    { id: 'COMPARE', label: 'Đối soát HĐ tồn đọng' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setNxtMode(m.id)}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        nxtMode === m.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-slate-500">
                  Kỳ: <strong className="text-slate-700">{periodLabel}</strong>
                </span>
              </div>
            </div>

            {nxtSummary.hasM16Data && Math.abs(nxtSummary.totals.uninvoicedBacklogQty) > 1 && (
              <div className="rounded-xl bg-amber-50/80 border border-amber-200/80 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="text-amber-900">
                  <strong>Đối soát nhanh M16 ↔ HĐĐT:</strong>{' '}
                  Trụ bơm M16 đã xuất <b className="tabular-nums">{formatLiters(nxtSummary.totals.m16OutQty)} L</b> vs HĐĐT đã hạch toán{' '}
                  <b className="tabular-nums">{formatLiters(nxtSummary.totals.invoiceOutQty)} L</b> → Chênh lệch:{' '}
                  <b className="tabular-nums text-rose-700">
                    {nxtSummary.totals.uninvoicedBacklogQty > 0 ? '+' : ''}
                    {formatLiters(nxtSummary.totals.uninvoicedBacklogQty)} L
                  </b>
                  {nxtSummary.totals.uninvoicedBacklogQty > 0
                    ? ' (sản lượng thực bán chưa xuất đủ HĐĐT / hóa đơn tồn đọng).'
                    : ' (HĐĐT nhiều hơn M16 — kiểm tra các tháng chưa nhập ca M16).'}
                </div>
                {nxtMode !== 'COMPARE' && (
                  <button
                    type="button"
                    onClick={() => setNxtMode('COMPARE')}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 cursor-pointer"
                  >
                    Xem bảng đối soát
                  </button>
                )}
              </div>
            )}

            {nxtMode === 'COMPARE' ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-slate-400 text-xs font-medium border-b border-slate-100">
                      <th className="text-left pb-3">Mặt hàng</th>
                      <th className="text-right pb-3 tabular-nums">Xuất thực tế M16 (L)</th>
                      <th className="text-right pb-3 tabular-nums">Đã xuất HĐĐT (L)</th>
                      <th className="text-right pb-3 tabular-nums">HĐ tồn đọng (M16 − HĐĐT)</th>
                      <th className="text-right pb-3 tabular-nums">Tồn Sổ sách (HĐĐT)</th>
                      <th className="text-right pb-3 tabular-nums">Tồn Thực tế (M16)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {nxtSummary.rows.map((r) => (
                      <tr key={r.code} className="hover:bg-slate-50/70">
                        <td className="py-3.5 pr-3">
                          <div className="font-semibold text-slate-800">{r.name}</div>
                          <div className="text-[11px] font-mono text-slate-400">{r.code}</div>
                        </td>
                        <td className="py-3.5 px-2 text-right tabular-nums font-semibold text-slate-800">
                          {formatLiters(r.m16OutQty)} L
                        </td>
                        <td className="py-3.5 px-2 text-right tabular-nums text-slate-700">
                          {formatLiters(r.invoiceOutQty)} L
                        </td>
                        <td className="py-3.5 px-2 text-right tabular-nums font-bold">
                          <span
                            className={
                              r.uninvoicedBacklogQty > 1
                                ? 'text-rose-600'
                                : r.uninvoicedBacklogQty < -1
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }
                          >
                            {r.uninvoicedBacklogQty > 0 ? '+' : ''}
                            {formatLiters(r.uninvoicedBacklogQty)} L
                          </span>
                        </td>
                        <td className="py-3.5 px-2 text-right tabular-nums text-slate-700">
                          {formatLiters(r.bookClosingQty)} L
                        </td>
                        <td className="py-3.5 pl-2 text-right tabular-nums font-bold text-slate-900">
                          {formatLiters(r.m16ClosingQty)} L
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-slate-400 text-xs font-medium border-b border-slate-100">
                    <th className="text-left pb-3">Mặt hàng</th>
                    <th className="text-right pb-3 tabular-nums">Đơn giá BQGQ</th>
                    <th className="text-right pb-3 tabular-nums">Tồn đầu kỳ</th>
                    <th className="text-right pb-3 tabular-nums">Nhập trong kỳ</th>
                    <th className="text-right pb-3 tabular-nums">
                      {nxtMode === 'M16' ? 'Xuất trụ bơm (M16)' : 'Xuất bán (HĐĐT)'}
                    </th>
                    <th className="text-right pb-3 tabular-nums">
                      {nxtMode === 'M16' ? 'Tồn thực tế (M16)' : 'Tồn cuối sổ sách'}
                    </th>
                    <th className="text-right pb-3">Thẻ kho</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {nxtSummary.rows.map((r) => (
                    <tr key={r.code} className="hover:bg-slate-50/70">
                      <td className="py-3.5 pr-3">
                        <div className="font-semibold text-slate-800">{r.name}</div>
                        <div className="text-[11px] font-mono text-slate-400">{r.code}</div>
                      </td>
                      <td className="py-3.5 px-2 text-right tabular-nums">
                        {r.bqgqCost > 0 ? (
                          <span className="font-semibold text-[#0D9488]">{formatVND(r.bqgqCost)} đ/L</span>
                        ) : r.missingCost ? (
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-lg bg-amber-50 text-amber-700">
                            Thiếu tồn đầu / nhập
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-2 text-right tabular-nums">
                        <div className="font-medium text-slate-700">{formatLiters(r.openQty)} L</div>
                        <div className="text-xs text-slate-400">{formatVND(r.openVal)} ₫</div>
                      </td>
                      <td className="py-3.5 px-2 text-right tabular-nums">
                        <div className="font-semibold text-emerald-600">+{formatLiters(r.inQty)} L</div>
                        <div className="text-xs text-slate-400">{formatVND(r.inVal)} ₫</div>
                      </td>
                      <td className="py-3.5 px-2 text-right tabular-nums">
                        <div className="font-semibold text-slate-800">-{formatLiters(r.outQty)} L</div>
                        <div className="text-xs text-slate-400">
                          {r.outCogs > 0 ? `GV: ${formatVND(r.outCogs)} ₫` : `DT: ${formatVND(r.salesRev)} ₫`}
                        </div>
                      </td>
                      <td className="py-3.5 px-2 text-right tabular-nums">
                        <div className={`font-bold ${r.closingQty < 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                          {formatLiters(r.closingQty)} L
                        </div>
                        <div className="text-xs text-slate-500">{formatVND(r.closingVal)} ₫</div>
                      </td>
                      <td className="py-3.5 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFuelCode(r.code);
                            setSubTab('STOCK_CARD');
                          }}
                          className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#E8F7F4] text-[#0D9488] hover:bg-teal-100 cursor-pointer"
                        >
                          Xem thẻ kho
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </div>

          {Array.isArray(lubeInventory) && lubeInventory.length > 0 && (
            <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
              <h2 className="text-sm font-bold text-slate-800 mb-4">Tồn kho Dầu nhớt &amp; Hàng phụ trợ</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-slate-400 text-xs font-medium border-b border-slate-100">
                      <th className="text-left pb-3">Mặt hàng</th>
                      <th className="text-center pb-3">ĐVT</th>
                      <th className="text-right pb-3 tabular-nums">Tồn đầu</th>
                      <th className="text-right pb-3 tabular-nums">Nhập</th>
                      <th className="text-right pb-3 tabular-nums">Xuất</th>
                      <th className="text-right pb-3 tabular-nums">Tồn cuối</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lubeInventory.map((item) => (
                      <tr key={item.id}>
                        <td className="py-3 font-medium text-slate-800">{item.lube_name}</td>
                        <td className="py-3 text-center text-slate-500">{item.unit_name}</td>
                        <td className="py-3 text-right tabular-nums">{formatLiters(item.opening_qty)}</td>
                        <td className="py-3 text-right tabular-nums text-emerald-600">+{formatLiters(item.imported_qty)}</td>
                        <td className="py-3 text-right tabular-nums">-{formatLiters(item.sold_qty)}</td>
                        <td className="py-3 text-right tabular-nums font-bold text-slate-800">{formatLiters(item.closing_qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PHIẾU NHẬP KHO (PNK) */}
      {subTab === 'PNK' && (
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-slate-800">Danh sách Phiếu Nhập Kho (Mẫu 01-VT)</h2>
            <span className="text-xs text-slate-500">
              Chỉ hiển thị hóa đơn Nhập kho (1561/152/153) &amp; Nhập xe bồn — không lẫn chi phí dịch vụ
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-slate-400 text-xs font-medium border-b border-slate-100">
                  <th className="text-left pb-3">Ngày / Số PNK</th>
                  <th className="text-left pb-3">Nhà cung cấp &amp; HĐ gốc</th>
                  <th className="text-left pb-3">Mặt hàng chi tiết</th>
                  <th className="text-left pb-3">Kho / Trạm</th>
                  <th className="text-right pb-3 tabular-nums">Số lượng</th>
                  <th className="text-right pb-3 tabular-nums">Giá trị nhập</th>
                  <th className="text-right pb-3">In ấn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPnkRows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-mono font-bold text-slate-800">{row.voucher_no}</div>
                      <div className="text-xs text-slate-400">{formatDateVN(row.date)}</div>
                    </td>
                    <td className="py-3 px-2 max-w-[240px]">
                      <div className="font-medium text-slate-800 truncate">{row.partner_name}</div>
                      <div className="text-xs text-slate-400 font-mono">
                        HĐ: {row.invoice_ref} • {row.source}
                      </div>
                    </td>
                    <td className="py-3 px-2 max-w-[260px]">
                      <div className="font-medium text-teal-800">{row.item_summary}</div>
                    </td>
                    <td className="py-3 px-2 text-xs font-mono text-slate-600">{row.station_code}</td>
                    <td className="py-3 px-2 text-right tabular-nums font-semibold text-emerald-600">
                      +{formatLiters(row.total_qty)} L
                    </td>
                    <td className="py-3 px-2 text-right tabular-nums font-bold text-slate-800">
                      {formatVND(row.amount)} ₫
                    </td>
                    <td className="py-3 pl-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {row.linked_voucher_id && (
                          <button
                            type="button"
                            onClick={() => setEditVoucherId(row.linked_voucher_id)}
                            title="Xem định khoản, Bỏ ghi & Sửa chứng từ nhập kho kiểu MISA"
                            className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 cursor-pointer"
                          >
                            <i className="ph ph-pencil-simple mr-1" />
                            Sửa CT
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openPrintPNK(row)}
                          className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#E8F7F4] text-[#0D9488] hover:bg-teal-100 cursor-pointer"
                        >
                          <i className="ph ph-printer mr-1" />
                          In PNK
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {filteredPnkRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
                      Chưa có Phiếu Nhập Kho nào trong kỳ đã chọn. Hãy hạch toán hóa đơn xăng dầu (TK 1561) tại Sổ sách &amp; HĐĐT.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PHIẾU XUẤT KHO (PXK) */}
      {subTab === 'PXK' && (
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-slate-800">Danh sách Phiếu Xuất Kho (Mẫu 02-VT)</h2>
            <span className="text-xs text-slate-500">Tự động liên kết từ Hóa đơn bán ra đã hạch toán</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-slate-400 text-xs font-medium border-b border-slate-100">
                  <th className="text-left pb-3">Ngày / Số PXK</th>
                  <th className="text-left pb-3">Khách hàng &amp; HĐ gốc</th>
                  <th className="text-left pb-3">Mặt hàng xuất bán</th>
                  <th className="text-left pb-3">Kho / Trạm</th>
                  <th className="text-right pb-3 tabular-nums">Số lượng xuất</th>
                  <th className="text-right pb-3 tabular-nums">Doanh thu chưa VAT</th>
                  <th className="text-right pb-3">In ấn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPxkRows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-mono font-bold text-slate-800">{row.voucher_no}</div>
                      <div className="text-xs text-slate-400">{formatDateVN(row.date)}</div>
                    </td>
                    <td className="py-3 px-2 max-w-[240px]">
                      <div className="font-medium text-slate-800 truncate">{row.partner_name}</div>
                      <div className="text-xs text-slate-400 font-mono">
                        HĐ: {row.invoice_ref} • {row.source}
                      </div>
                    </td>
                    <td className="py-3 px-2 max-w-[260px]">
                      <div className="font-medium text-slate-700">{row.item_summary}</div>
                    </td>
                    <td className="py-3 px-2 text-xs font-mono text-slate-600">{row.station_code}</td>
                    <td className="py-3 px-2 text-right tabular-nums font-semibold text-amber-600">
                      -{formatLiters(row.total_qty)} L
                    </td>
                    <td className="py-3 px-2 text-right tabular-nums font-bold text-slate-800">
                      {formatVND(row.revenue_amount)} ₫
                    </td>
                    <td className="py-3 pl-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {row.linked_voucher_id && (
                          <button
                            type="button"
                            onClick={() => setEditVoucherId(row.linked_voucher_id)}
                            title="Xem định khoản, Bỏ ghi & Sửa chứng từ xuất bán kiểu MISA"
                            className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 cursor-pointer"
                          >
                            <i className="ph ph-pencil-simple mr-1" />
                            Sửa CT
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openPrintPXK(row)}
                          className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                        >
                          <i className="ph ph-printer mr-1" />
                          In PXK
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {filteredPxkRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
                      Chưa có Phiếu Xuất Kho nào trong kỳ đã chọn.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: THẺ KHO CHI TIẾT S10-DN */}
      {subTab === 'STOCK_CARD' && (
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-sm font-bold text-slate-800">Thẻ Kho Chi Tiết VTHH (Mẫu S10-DN)</h2>
              <select
                value={selectedFuelCode}
                onChange={(e) => setSelectedFuelCode(e.target.value)}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#E8F7F4] text-[#0D9488] border border-teal-200"
              >
                {Object.entries(STANDARD_FUELS).map(([code, meta]) => (
                  <option key={code} value={code}>
                    {meta.fuel_name} ({code})
                  </option>
                ))}
              </select>
            </div>
            <div className="text-xs text-slate-600 tabular-nums">
              Tồn đầu: <strong>{formatLiters(stockCardRows.openQty)} L</strong> • Tồn cuối:{' '}
              <strong className={stockCardRows.closingQty < 0 ? 'text-rose-600' : 'text-[#0D9488]'}>
                {formatLiters(stockCardRows.closingQty)} L
              </strong>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-slate-400 text-xs font-medium border-b border-slate-100">
                  <th className="text-left pb-3">Ngày</th>
                  <th className="text-left pb-3">Số phiếu</th>
                  <th className="text-left pb-3">Diễn giải</th>
                  <th className="text-right pb-3 tabular-nums">Nhập (L)</th>
                  <th className="text-right pb-3 tabular-nums">Xuất (L)</th>
                  <th className="text-right pb-3 tabular-nums">Tồn lũy kế (L)</th>
                  <th className="text-right pb-3 tabular-nums">Giá trị</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr className="bg-slate-50/70">
                  <td className="py-2.5 text-xs text-slate-400">—</td>
                  <td className="py-2.5 text-xs font-mono text-slate-400">DK</td>
                  <td className="py-2.5 font-medium text-slate-600">Số dư tồn kho đầu kỳ</td>
                  <td className="py-2.5 text-right tabular-nums text-slate-400">—</td>
                  <td className="py-2.5 text-right tabular-nums text-slate-400">—</td>
                  <td className="py-2.5 text-right tabular-nums font-bold text-slate-800">
                    {formatLiters(stockCardRows.openQty)}
                  </td>
                  <td className="py-2.5 text-right tabular-nums text-slate-400">—</td>
                </tr>
                {stockCardRows.events.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50/70">
                    <td className="py-3 text-xs text-slate-500 whitespace-nowrap">{formatDateVN(ev.date)}</td>
                    <td className="py-3 font-mono text-xs font-bold text-slate-700 whitespace-nowrap">
                      {ev.voucher_no}
                    </td>
                    <td className="py-3 text-slate-700">
                      <div>{ev.desc}</div>
                      <div className="text-[11px] text-slate-400 font-mono">
                        HĐ: {ev.ref} • {ev.station_code}
                      </div>
                    </td>
                    <td className="py-3 text-right tabular-nums font-semibold text-emerald-600">
                      {ev.in_qty > 0 ? `+${formatLiters(ev.in_qty)}` : '—'}
                    </td>
                    <td className="py-3 text-right tabular-nums font-semibold text-amber-600">
                      {ev.out_qty > 0 ? `-${formatLiters(ev.out_qty)}` : '—'}
                    </td>
                    <td className={`py-3 text-right tabular-nums font-bold ${ev.balance_qty < 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                      {formatLiters(ev.balance_qty)}
                    </td>
                    <td className="py-3 text-right tabular-nums text-slate-700">{formatVND(ev.amount)} ₫</td>
                  </tr>
                ))}
                {stockCardRows.events.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-slate-400">
                      Chưa có phát sinh Nhập / Xuất cho mặt hàng này trong kỳ đã chọn.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {previewDoc && (
        <VoucherPreviewModal
          isOpen={Boolean(previewDoc)}
          voucherData={previewDoc.voucherData}
          onClose={() => setPreviewDoc(null)}
        />
      )}

      {editVoucherId && (
        <VoucherDetailEditModal
          voucherId={editVoucherId}
          onClose={() => setEditVoucherId(null)}
        />
      )}
    </div>
  );
}
