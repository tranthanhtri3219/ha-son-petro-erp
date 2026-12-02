import React, { useState, useMemo } from 'react';
import { useData } from '../contexts/DataContext';
import { sameStationId } from '../services/stationInfrastructureService';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import PrintWatermark from '../components/PrintWatermark';

const FUEL_LABELS = {
  RON95_III: 'Xăng RON 95 / E10',
  E5_RON92: 'Xăng E5 RON 92-II',
  DO_005S: 'Dầu DO 0.05S-II',
};

export default function InventoryPnL({ setActiveTab }) {
  const {
    stations,
    tankLogs,
    inventoryBatches,
    lubeInventory,
    internalSupplyLogs,
    currentRetailPrices,
    allRequests,
    allJournalEntries = [],
    officeCostAllocationConfig,
    runOfficeCostAllocation,
    importLubeStock,
  } = useData();

  const [subTab, setSubTab] = useState('FUEL_PNL'); // FUEL_PNL, LUBE_XNT, CPNB_XNT
  const [stationFilter, setStationFilter] = useState('ALL');
  const [allocationMethod, setAllocationMethod] = useState(
    officeCostAllocationConfig?.method || 'LITERS'
  ); // 'LITERS' | 'REVENUE'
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
      RON95_III: Number(currentRetailPrices.RON95_III || 21150) - 640,
      E5_RON92: Number(currentRetailPrices.E5_RON92 || 20890) - 580,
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

  // 4. Tổng chi phí văn phòng cần phân bổ về các trạm
  const totalOfficeCost = useMemo(() => {
    let cost = 185000000;
    const vpEntries = allJournalEntries.filter(
      (je) =>
        (je.station_code === 'VP' || je.station_code === 'VAN_PHONG') &&
        (je.debit_account?.startsWith('642') || je.debit_account?.startsWith('635'))
    );
    if (vpEntries.length > 0) {
      const sum = vpEntries.reduce((s, e) => s + Number(e.amount || 0), 0);
      if (sum > cost) cost = sum;
    }
    return cost;
  }, [allJournalEntries]);

  // Tổng sản lượng lít và doanh thu toàn hệ thống để làm mẫu số tính tỷ lệ phân bổ
  const systemTotals = useMemo(() => {
    let allLiters = 0;
    let allRevenue = 0;
    stations.forEach((st) => {
      const stInv = inventoryRows.filter((r) => sameStationId(r.station_id, st.id));
      allLiters += stInv.reduce((s, r) => s + Number(r.egas_sold_liters || 0), 0);
      allRevenue += stInv.reduce((s, r) => s + Number(r.salesRevenue || 0), 0);
    });
    return {
      allLiters: Math.max(1, allLiters),
      allRevenue: Math.max(1, allRevenue),
    };
  }, [stations, inventoryRows]);

  // 5. Báo cáo Lãi / Lỗ (P&L) theo từng Trạm xăng có Phân bổ Chi phí Văn phòng
  const stationPnLRows = useMemo(() => {
    return stations
      .filter((st) => stationFilter === 'ALL' || sameStationId(st.id, stationFilter))
      .map((st) => {
        const stInv = inventoryRows.filter((r) => sameStationId(r.station_id, st.id));

        const soldLiters = stInv.reduce((s, r) => s + Number(r.egas_sold_liters || 0), 0);
        const revenue = stInv.reduce((s, r) => s + r.salesRevenue, 0);
        const cogs = stInv.reduce((s, r) => s + r.cogsValue, 0);
        const grossProfit = revenue - cogs;
        const tankLossCost = stInv.reduce((s, r) => s + r.lossValue, 0);

        const approvedOpexRequests = allRequests.filter(
          (req) =>
            req.status === 'APPROVED' &&
            sameStationId(req.station_id, st.id) &&
            !req.title.toLowerCase().includes('thanh toán nhập')
        );

        const approvedOpex = approvedOpexRequests.reduce(
          (s, req) => s + Number(req.amount || 0),
          0
        );

        const directStationOpex = tankLossCost + approvedOpex;

        // Phân bổ chi phí văn phòng (TK 642, 635)
        const allocRatio =
          allocationMethod === 'LITERS'
            ? soldLiters / systemTotals.allLiters
            : revenue / systemTotals.allRevenue;

        const allocatedOfficeCost = Math.round(totalOfficeCost * allocRatio);

        // Lợi nhuận ròng thực tế từng trạm (Net Profit)
        const netProfit = grossProfit - directStationOpex - allocatedOfficeCost;
        const profitPerLiter = soldLiters > 0 ? Math.round(netProfit / soldLiters) : 0;

        return {
          station_id: st.id,
          station_code: st.station_code,
          station_name: st.station_name,
          soldLiters,
          revenue,
          cogs,
          grossProfit,
          tankLossCost,
          approvedOpex,
          directStationOpex,
          allocRatio,
          allocatedOfficeCost,
          approvedOpexCount: approvedOpexRequests.length,
          netProfit,
          profitPerLiter,
        };
      });
  }, [stations, stationFilter, inventoryRows, allRequests, allocationMethod, totalOfficeCost, systemTotals]);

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
            onClick={() => setActiveTab && setActiveTab('pricing_analytics')}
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

            <div className="flex items-center gap-2">
              <span className="font-semibold text-gray-700">Tiêu chí phân bổ:</span>
              <div className="inline-flex rounded-lg border border-[var(--teal)]/30 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setAllocationMethod('LITERS')}
                  className={`px-3 py-1.5 rounded-md font-bold text-xs flex items-center gap-1.5 transition-all ${
                    allocationMethod === 'LITERS'
                      ? 'bg-[var(--teal)] text-white'
                      : 'text-gray-700 hover:text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  <i className="ph ph-gas-pump"></i> (A) Theo Tỷ Trọng Sản Lượng Lít
                </button>
                <button
                  type="button"
                  onClick={() => setAllocationMethod('REVENUE')}
                  className={`px-3 py-1.5 rounded-md font-bold text-xs flex items-center gap-1.5 transition-all ${
                    allocationMethod === 'REVENUE'
                      ? 'bg-[var(--teal)] text-white'
                      : 'text-gray-700 hover:text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  <i className="ph ph-currency-circle-dollar"></i> (B) Theo Tỷ Trọng Doanh Thu
                </button>
              </div>
            </div>
          </div>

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
                    <th className="px-3 py-3 font-semibold text-right tabular-nums text-amber-700 print:p-2 print:border print:border-gray-300 print:text-black">Chi Phí Trực Tiếp (641)</th>
                    <th className="px-3 py-3 font-semibold text-center tabular-nums text-[var(--teal)] print:p-2 print:border print:border-gray-300 print:text-black">Tỷ Trọng (%)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums text-[var(--teal)] print:p-2 print:border print:border-gray-300 print:text-black">CP Văn Phòng Phân Bổ</th>
                    <th className="px-4 py-3 font-semibold text-right tabular-nums text-emerald-700 print:p-2 print:border print:border-gray-300 print:text-black">Lãi Ròng (Net Profit)</th>
                    <th className="px-3 py-3 font-semibold text-right tabular-nums print:p-2 print:border print:border-gray-300">Lãi/Lít</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 print:divide-gray-300">
                  {stationPnLRows.map((row) => (
                    <tr key={row.station_id} className="hover:bg-gray-50/80 transition-colors break-inside-avoid print:break-inside-avoid">
                      <td className="px-4 py-3.5 print:p-2 print:border print:border-gray-300">
                        <div className="font-bold text-gray-900">{row.station_code}</div>
                        <div className="text-[11px] text-gray-500 print:text-gray-700">{row.station_name}</div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-semibold tabular-nums print:p-2 print:border print:border-gray-300">{formatLiters(row.soldLiters)} L</td>
                      <td className="px-3 py-3.5 text-right font-semibold tabular-nums print:p-2 print:border print:border-gray-300">{formatVND(row.revenue)} ₫</td>
                      <td className="px-3 py-3.5 text-right text-gray-600 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">{formatVND(row.cogs)} ₫</td>
                      <td className="px-3 py-3.5 text-right font-bold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        +{formatVND(row.grossProfit)} ₫
                      </td>
                      <td className="px-3 py-3.5 text-right text-amber-800 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        -{formatVND(row.directStationOpex)} ₫
                        <span className="block text-[10px] text-gray-400 print:text-gray-600">
                          (OPEX: {formatVND(row.approvedOpex)} + Hao hụt: {formatVND(row.tankLossCost)})
                        </span>
                      </td>
                      <td className="px-3 py-3.5 text-center font-bold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        <span className="px-2 py-0.5 rounded bg-[var(--teal-soft)] border border-[var(--teal)]/30 print:border-none print:bg-transparent print:p-0">
                          {(row.allocRatio * 100).toFixed(1)}%
                        </span>
                      </td>
                      <td className="px-3 py-3.5 text-right font-semibold text-[var(--teal)] tabular-nums print:p-2 print:border print:border-gray-300 print:text-black">
                        -{formatVND(row.allocatedOfficeCost)} ₫
                      </td>
                      <td className="px-4 py-3.5 text-right font-bold text-base text-emerald-700 tabular-nums print:p-2 print:border print:border-gray-300 print:text-black print:text-xs">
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
                    <td className="px-3 py-3 text-right tabular-nums text-[var(--teal)] print:text-black print:p-2 print:border print:border-gray-300">+{formatVND(totalSummary.grossProfit)} ₫</td>
                    <td className="px-3 py-3 text-right tabular-nums text-amber-800 print:text-black print:p-2 print:border print:border-gray-300">-{formatVND(totalSummary.directStationOpex)} ₫</td>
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
                <div className="h-16"></div>
                <p className="font-semibold">Nguyễn Thị Thu</p>
              </div>
              <div>
                <p className="font-bold uppercase">KẾ TOÁN TRƯỞNG</p>
                <p className="italic text-[11px] text-gray-500">(Ký, ghi rõ họ tên)</p>
                <div className="h-16"></div>
                <p className="font-semibold">Trần Mai Anh</p>
              </div>
              <div>
                <p className="font-bold uppercase">GIÁM ĐỐC PHÊ DUYỆT</p>
                <p className="italic text-[11px] text-gray-500">(Ký, đóng dấu)</p>
                <div className="h-16"></div>
                <p className="font-semibold">Vũ Đình Hà</p>
              </div>
            </div>
          </div>

          <div className="bg-white border border-gray-100 rounded-xl overflow-hidden print: print:border print:border-gray-300 print:break-before-page">
            <div className="px-6 py-4 border-b border-gray-100 print:border-gray-300">
              <h2 className="text-base font-bold text-gray-900">
                Bảng Tổng Hợp Xuất - Nhập - Tồn Xăng Dầu Thương Mại (Bình Quân Gia Quyền)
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