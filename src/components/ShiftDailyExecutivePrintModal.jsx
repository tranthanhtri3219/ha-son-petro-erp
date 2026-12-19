import React, { useMemo } from 'react';
import PrintCompanyHeader from './PrintCompanyHeader';
import { formatDateVN, getTodayVN } from '../utils/vnDate';
import { STANDARD_FUELS } from '../utils/fuelMatcher';
import { normalizeFuelKey } from '../utils/cogsEngine';
import { sameStationId } from '../services/stationInfrastructureService';
import { normalizeInvoiceLineItems } from '../utils/invoiceItemNormalizer';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;
const fmtLiters = (n) =>
  Number(n || 0).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/**
 * ShiftDailyExecutivePrintModal — Mẫu In A4 "Báo Cáo Chốt Ca Bán Hàng Hằng Ngày (15:00)" gửi Sếp.
 * Tổng hợp đầy đủ trên 1–2 trang A4 gọn gàng:
 *  I.   Sản lượng & Doanh thu từng Vòi bơm + Dầu nhớt
 *  II.  Dòng tiền thực thu, Tiền đã nộp về Công ty & Tiền mặt còn giữ lại tại Két Trạm
 *  III. Công nợ B2B phát sinh trong ca
 *  IV.  Nhập hàng xe bồn tại trạm trong ngày
 *  V.   Bảng Nhập – Xuất – Tồn (NXT thực tế tại trạm tính đến cuối ca)
 */
export default function ShiftDailyExecutivePrintModal({
  shift,
  cashDeposits = [],
  shiftLogs = [],
  purchaseInvoices = [],
  tankDeliveries = [],
  openingBalances = {},
  itemsCatalog = [],
  onClose,
}) {
  const reportData = useMemo(() => {
    if (!shift) return null;
    const shiftDate = String(shift.shift_date || shift.date || '').slice(0, 10);
    const stId = shift.station_id;
    const stCode = String(shift.station_code || '').trim().toUpperCase();

    const matchSameStation = (row) => {
      if (!row) return false;
      if (row.station_id && stId && sameStationId(row.station_id, stId)) return true;
      if (row.station_code && stCode && String(row.station_code).trim().toUpperCase() === stCode) return true;
      return false;
    };

    // 1. Vòi bơm & Nhớt
    const nozzles = Array.isArray(shift.nozzle_readings) ? shift.nozzle_readings : [];
    const lubes = (Array.isArray(shift.lube_sales) ? shift.lube_sales : []).filter(
      (l) => Number(l?.quantity || 0) > 0
    );
    const creditItems = (Array.isArray(shift.shift_credit_items) ? shift.shift_credit_items : []).filter(
      (c) => Number(c?.amount || 0) > 0
    );

    const commercialLiters = nozzles
      .filter((n) => !n.is_internal)
      .reduce((s, n) => s + Number(n.sold_liters || 0), 0);
    const internalLiters = nozzles
      .filter((n) => n.is_internal)
      .reduce((s, n) => s + Number(n.sold_liters || 0), 0);

    const fuelRevenue = nozzles
      .filter((n) => !n.is_internal)
      .reduce((s, n) => s + Number(n.revenue || 0), 0);
    const lubeRevenue = lubes.reduce(
      (s, l) => s + Number(l.revenue || Number(l.quantity || 0) * Number(l.unit_price || 0)),
      0
    );
    const totalGrossRevenue = Number(shift.egas_revenue || 0) || fuelRevenue + lubeRevenue;

    // 2. Dòng tiền & Tiền nộp về Công ty
    const creditSales = Number(shift.credit_sales_amount || shift.b2b_credit_sales || 0);
    const qrCollected = Number(shift.qr_collected ?? shift.customer_bank_transfer ?? shift.qr_transfer_collected ?? 0);
    const posCollected = Number(shift.pos_collected ?? shift.pos_card_collected ?? 0);
    const calibrationAmt = Number(shift.pump_calibration_amount || 0);
    const shiftExpenseAmt = Number(shift.shift_expense_amount || 0);
    const debtCollectedCash = Number(shift.debt_collected_amount || 0);
    const openingCash = Number(shift.opening_cash_balance || 0);

    const shiftDeps = (Array.isArray(cashDeposits) ? cashDeposits : []).filter(
      (cd) => cd && String(cd.shift_log_id || cd.shift_id) === String(shift.id) && cd.status !== 'REJECTED'
    );
    const confirmedDeposit = shiftDeps
      .filter((cd) => cd.status === 'CONFIRMED')
      .reduce((s, cd) => s + Number(cd.confirmed_amount ?? cd.amount ?? 0), 0);
    const pendingDeposit = shiftDeps
      .filter((cd) => cd.status === 'PENDING_CONFIRM')
      .reduce((s, cd) => s + Number(cd.amount || 0), 0);
    const depositedToCompany =
      confirmedDeposit + pendingDeposit > 0
        ? confirmedDeposit + pendingDeposit
        : Number(shift.bank_deposited || 0);

    const cashActualSales =
      Number(shift.cash_collected ?? shift.cash_sales_amount ?? 0) ||
      Math.max(0, totalGrossRevenue - creditSales - qrCollected - posCollected);
    const actualCollectedTotal = cashActualSales + qrCollected + posCollected + debtCollectedCash;
    const cashRetainedAtStation =
      shift.cash_handed_over !== undefined && shift.cash_handed_over !== null
        ? Number(shift.cash_handed_over)
        : Math.max(0, openingCash + cashActualSales + debtCollectedCash - calibrationAmt - shiftExpenseAmt - depositedToCompany);

    // 3. Nhập hàng trong ngày tại trạm (từ purchaseInvoices + tankDeliveries)
    const dayImports = [];
    const seenInvNos = new Set();
    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((inv) => {
      if (!inv) return;
      const st = String(inv.status || '').toUpperCase();
      if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
      const d = String(inv.invoice_date || inv.created_at || '').slice(0, 10);
      if (d !== shiftDate || !matchSameStation(inv)) return;
      const pm = String(inv.posting_mode || '').toUpperCase();
      if (pm && pm !== 'INVENTORY_STOCK') return;
      const lines = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.seller_name || 'Xăng dầu nhập kho',
        fallbackAmount: Number(inv.subtotal_amount ?? inv.total_amount ?? 0),
        itemsCatalog,
      });
      lines.forEach((it) => {
        const fk = normalizeFuelKey(it.fuel_type || it.item_code);
        if (!fk || !STANDARD_FUELS[fk] || Number(it.raw_qty || 0) <= 0) return;
        dayImports.push({
          ref: `${inv.invoice_serial ? `${inv.invoice_serial}/` : ''}${inv.invoice_no || ''}`,
          supplier: inv.seller_name || 'Nhà cung cấp',
          fuel_type: fk,
          fuel_name: STANDARD_FUELS[fk]?.fuel_name || it.item_name || fk,
          liters: Number(it.raw_qty || 0),
          amount: Math.round(Number(it.amount || 0)),
        });
      });
      if (inv.invoice_no) seenInvNos.add(String(inv.invoice_no).trim());
    });

    (Array.isArray(tankDeliveries) ? tankDeliveries : []).forEach((td) => {
      if (!td) return;
      const d = String(td.delivery_date || td.invoice_date || td.created_at || '').slice(0, 10);
      if (d !== shiftDate || !matchSameStation(td)) return;
      if (td.invoice_no && seenInvNos.has(String(td.invoice_no).trim())) return;
      const fk = normalizeFuelKey(td.item_code || td.fuel_code || td.fuel_type);
      const liters = Number(td.actual_liters ?? td.liters ?? 0);
      if (!fk || liters <= 0) return;
      dayImports.push({
        ref: td.invoice_no ? `HĐ ${td.invoice_no}` : 'Phiếu nhập bồn',
        supplier: td.supplier_name || 'Nhà cung cấp xăng dầu',
        fuel_type: fk,
        fuel_name: STANDARD_FUELS[fk]?.fuel_name || td.fuel_name || fk,
        liters,
        amount: Math.round(Number(td.amount ?? td.pre_tax_amount ?? liters * Number(td.unit_price || 0))),
      });
    });

    // 4. Bảng NXT thực tế tại trạm tính đến cuối ca này (Tồn đầu ngày + Nhập ngày - Xuất ca này)
    const invOpen = Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
    const priorShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter((s) => {
      if (!s || String(s.id) === String(shift.id) || !matchSameStation(s)) return false;
      const d = String(s.shift_date || s.date || '').slice(0, 10);
      return d && d < shiftDate;
    });

    const priorImportsByFuel = {};
    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((inv) => {
      if (!inv) return;
      const st = String(inv.status || '').toUpperCase();
      if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
      const d = String(inv.invoice_date || inv.created_at || '').slice(0, 10);
      if (!d || d >= shiftDate || !matchSameStation(inv)) return;
      const pm = String(inv.posting_mode || '').toUpperCase();
      if (pm && pm !== 'INVENTORY_STOCK') return;
      const lines = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.seller_name || 'Xăng dầu',
        fallbackAmount: Number(inv.subtotal_amount ?? inv.total_amount ?? 0),
        itemsCatalog,
      });
      lines.forEach((it) => {
        const fk = normalizeFuelKey(it.fuel_type || it.item_code);
        if (fk && STANDARD_FUELS[fk]) {
          priorImportsByFuel[fk] = (priorImportsByFuel[fk] || 0) + Number(it.raw_qty || 0);
        }
      });
    });

    const priorSoldByFuel = {};
    priorShifts.forEach((s) => {
      const rds = Array.isArray(s.nozzle_readings) ? s.nozzle_readings : [];
      rds.forEach((pr) => {
        const fk = normalizeFuelKey(pr.item_code || pr.fuel_type || pr.fuel_code);
        if (fk) priorSoldByFuel[fk] = (priorSoldByFuel[fk] || 0) + Number(pr.sold_liters || 0);
      });
    });

    const shiftSoldByFuel = {};
    nozzles.forEach((pr) => {
      const fk = normalizeFuelKey(pr.item_code || pr.fuel_type || pr.fuel_code);
      if (fk) shiftSoldByFuel[fk] = (shiftSoldByFuel[fk] || 0) + Number(pr.sold_liters || 0);
    });

    const dayImportByFuel = {};
    dayImports.forEach((im) => {
      dayImportByFuel[im.fuel_type] = (dayImportByFuel[im.fuel_type] || 0) + Number(im.liters || 0);
    });

    const nxtRows = Object.keys(STANDARD_FUELS)
      .map((code) => {
        const openBase = invOpen
          .filter((i) => {
            if (normalizeFuelKey(i.item_code || i.fuel_code) !== code) return false;
            if (!i.station_id && !i.station_code) return true;
            return matchSameStation(i);
          })
          .reduce((s, i) => s + Number(i.opening_qty || 0), 0);
        const startOfDayQty = Number(
          (openBase + (priorImportsByFuel[code] || 0) - (priorSoldByFuel[code] || 0)).toFixed(2)
        );
        const inTodayQty = Number((dayImportByFuel[code] || 0).toFixed(2));
        const outShiftQty = Number((shiftSoldByFuel[code] || 0).toFixed(2));
        const endOfShiftQty = Number((startOfDayQty + inTodayQty - outShiftQty).toFixed(2));
        return {
          code,
          name: STANDARD_FUELS[code]?.fuel_name || code,
          startOfDayQty,
          inTodayQty,
          outShiftQty,
          endOfShiftQty,
        };
      })
      .filter(
        (r) =>
          r.code !== 'E5_RON92' ||
          r.startOfDayQty !== 0 ||
          r.inTodayQty !== 0 ||
          r.outShiftQty !== 0
      );

    return {
      shiftDate,
      nozzles,
      lubes,
      creditItems,
      commercialLiters,
      internalLiters,
      fuelRevenue,
      lubeRevenue,
      totalGrossRevenue,
      creditSales,
      qrCollected,
      posCollected,
      calibrationAmt,
      shiftExpenseAmt,
      debtCollectedCash,
      openingCash,
      confirmedDeposit,
      pendingDeposit,
      depositedToCompany,
      cashActualSales,
      actualCollectedTotal,
      cashRetainedAtStation,
      dayImports,
      nxtRows,
    };
  }, [shift, cashDeposits, shiftLogs, purchaseInvoices, tankDeliveries, openingBalances, itemsCatalog]);

  if (!shift || !reportData) return null;

  return (
    <div
      className="fixed inset-0 z-[130] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-3 print:static print:inset-auto print:bg-white print:p-0 print:block"
      onClick={onClose}
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 10mm 12mm; }
          body * { visibility: hidden; }
          #shift-executive-a4-sheet, #shift-executive-a4-sheet * { visibility: visible; }
          #shift-executive-a4-sheet {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            box-shadow: none !important;
            border: none !important;
            padding: 0 !important;
            margin: 0 !important;
          }
        }
      `}</style>

      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden print:max-w-none print:max-h-none print:rounded-none print:border-none print:shadow-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Thanh công cụ (ẩn khi in) */}
        <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2 print:hidden">
          <div className="text-sm font-bold text-slate-900">
            Báo Cáo Chốt Ca Bán Hàng Cho Sếp (Khổ A4)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-1.5 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <i className="ph ph-printer text-sm"></i>
              <span>In A4 / Xuất PDF gửi Sếp</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Đóng
            </button>
          </div>
        </div>

        {/* Nội dung tờ in A4 */}
        <div
          id="shift-executive-a4-sheet"
          className="overflow-y-auto p-6 space-y-4 text-slate-900 bg-white print:overflow-visible print:p-0 print:text-black"
        >
          <PrintCompanyHeader
            voucherCode={shift.shift_code || 'BC-CA-M16'}
            legalRef="Báo cáo Chốt ca Bán hàng & Tồn kho Trạm (15:00)"
            dateStr={`Ngày in: ${formatDateVN(getTodayVN())}`}
          />

          <div className="text-center">
            <h2 className="text-base font-bold uppercase tracking-tight">
              BÁO CÁO CHỐT CA BÁN HÀNG &amp; DÒNG TIỀN HẰNG NGÀY
            </h2>
            <p className="text-xs text-slate-600 print:text-black mt-0.5">
              Cửa hàng: <b>{shift.station_code} — {shift.station_name}</b> • Ngày:{' '}
              <b>{formatDateVN(reportData.shiftDate)}</b> • {shift.shift_time_label || 'Giờ chốt ca: 15h00'} • Người giao ca:{' '}
              <b>{shift.seller_name || shift.manager_name || '—'}</b>
            </p>
          </div>

          {/* 4 ô tóm tắt nhanh đầu trang */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 print:grid-cols-4 break-inside-avoid">
            <div className="rounded-xl border border-slate-200 p-2.5 print:rounded-none">
              <div className="text-[10px] uppercase text-slate-500 font-semibold">Tổng sản lượng bán</div>
              <div className="text-sm font-bold tabular-nums mt-0.5">{fmtLiters(reportData.commercialLiters)} Lít</div>
              {reportData.internalLiters > 0 && (
                <div className="text-[10px] text-slate-500">Nội bộ: {fmtLiters(reportData.internalLiters)} L</div>
              )}
            </div>
            <div className="rounded-xl border border-slate-200 p-2.5 print:rounded-none">
              <div className="text-[10px] uppercase text-slate-500 font-semibold">Tổng doanh thu ca</div>
              <div className="text-sm font-bold tabular-nums mt-0.5">{fmtVnd(reportData.totalGrossRevenue)}</div>
              <div className="text-[10px] text-slate-500">Thực thu TM+CK: {fmtVnd(reportData.actualCollectedTotal)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 p-2.5 print:rounded-none">
              <div className="text-[10px] uppercase text-slate-500 font-semibold">Đã nộp về Cty / CK</div>
              <div className="text-sm font-bold text-emerald-700 print:text-black tabular-nums mt-0.5">
                {fmtVnd(reportData.depositedToCompany + reportData.qrCollected + reportData.posCollected)}
              </div>
              <div className="text-[10px] text-slate-500">
                Nộp TM: {fmtVnd(reportData.depositedToCompany)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-300 bg-slate-50 p-2.5 print:rounded-none">
              <div className="text-[10px] uppercase text-slate-700 font-bold">Tiền còn giữ tại két</div>
              <div className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                {fmtVnd(reportData.cashRetainedAtStation)}
              </div>
              <div className="text-[10px] text-slate-500">Công nợ mới: {fmtVnd(reportData.creditSales)}</div>
            </div>
          </div>

          {/* I. SẢN LƯỢNG & DOANH THU TỪNG VÒI BƠM */}
          <div className="space-y-1.5 break-inside-avoid">
            <h3 className="text-xs font-bold uppercase border-b border-slate-200 pb-1">
              I. Chi Tiết Sản Lượng Vòi Bơm &amp; Doanh Thu Bán Hàng
            </h3>
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-slate-300 text-slate-500 print:text-black">
                  <th className="py-1.5 text-left">Trụ / Vòi</th>
                  <th className="py-1.5 text-left">Mặt hàng</th>
                  <th className="py-1.5 text-right">Số ĐT đầu → cuối</th>
                  <th className="py-1.5 text-right">Sản lượng (L)</th>
                  <th className="py-1.5 text-right">Đơn giá</th>
                  <th className="py-1.5 text-right">Thành tiền</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 print:divide-slate-300">
                {reportData.nozzles.map((n, idx) => (
                  <tr key={idx}>
                    <td className="py-1 font-mono">T{n.pump_no}–V{n.nozzle_no}</td>
                    <td className="py-1">{n.fuel_label || n.fuel_type}{n.is_internal ? ' (Nội bộ)' : ''}</td>
                    <td className="py-1 text-right tabular-nums text-slate-600">
                      {fmtLiters(n.elec_open)} → {fmtLiters(n.elec_close)}
                    </td>
                    <td className="py-1 text-right tabular-nums font-semibold">{fmtLiters(n.sold_liters)}</td>
                    <td className="py-1 text-right tabular-nums">{fmtVnd(n.unit_price)}</td>
                    <td className="py-1 text-right tabular-nums font-bold">{fmtVnd(n.revenue)}</td>
                  </tr>
                ))}
                {reportData.lubes.map((l, idx) => (
                  <tr key={`lube-${idx}`}>
                    <td className="py-1 font-mono">NHỚT</td>
                    <td className="py-1">{l.lube_name}</td>
                    <td className="py-1 text-right text-slate-500">—</td>
                    <td className="py-1 text-right tabular-nums font-semibold">{l.quantity}</td>
                    <td className="py-1 text-right tabular-nums">{fmtVnd(l.unit_price)}</td>
                    <td className="py-1 text-right tabular-nums font-bold">
                      {fmtVnd(l.revenue || Number(l.quantity || 0) * Number(l.unit_price || 0))}
                    </td>
                  </tr>
                ))}
                <tr className="border-t border-slate-400 font-bold">
                  <td colSpan={3} className="py-1.5">TỔNG CỘNG BÁN HÀNG TRONG CA</td>
                  <td className="py-1.5 text-right tabular-nums">{fmtLiters(reportData.commercialLiters)} L</td>
                  <td></td>
                  <td className="py-1.5 text-right tabular-nums">{fmtVnd(reportData.totalGrossRevenue)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* II. TỔNG HỢP DÒNG TIỀN, THỰC THU & NỘP TIỀN */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 print:grid-cols-2 break-inside-avoid">
            <div className="space-y-1.5">
              <h3 className="text-xs font-bold uppercase border-b border-slate-200 pb-1">
                II. Quyết Toán Dòng Tiền &amp; Két Trạm
              </h3>
              <div className="divide-y divide-slate-100 text-[11px]">
                {[
                  ['1. Tổng doanh thu hàng bán trong ca', reportData.totalGrossRevenue, 'font-bold'],
                  ['2. Trừ: Bán chịu công nợ B2B ký sổ', -reportData.creditSales, ''],
                  ['3. Trừ: Khách chuyển khoản QR về Công ty', -reportData.qrCollected, ''],
                  ['4. Trừ: Khách quẹt thẻ POS', -reportData.posCollected, ''],
                  ['5. Tiền mặt bán hàng thực thu trong ca', reportData.cashActualSales, 'font-bold text-emerald-700 print:text-black'],
                  ['6. Cộng: Tồn quỹ tiền mặt đầu ca', reportData.openingCash, ''],
                  ['7. Cộng: Thu nợ khách cũ bằng tiền mặt', reportData.debtCollectedCash, ''],
                  ['8. Trừ: Chi phí tại trạm / Xả kiểm định', -(reportData.shiftExpenseAmt + reportData.calibrationAmt), ''],
                  ['9. Trừ: Tiền mặt đã nộp về Công ty / NH', -reportData.depositedToCompany, 'font-semibold'],
                  ['10. TIỀN MẶT CÒN GIỮ LẠI TẠI KÉT TRẠM', reportData.cashRetainedAtStation, 'font-bold text-sm'],
                ].map(([label, val, cls]) => (
                  <div key={label} className={`py-1 flex items-center justify-between gap-2 ${cls}`}>
                    <span>{label}</span>
                    <span className="tabular-nums">{fmtVnd(val)}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* III & IV: CÔNG NỢ B2B & NHẬP HÀNG TRONG NGÀY */}
            <div className="space-y-3">
              <div className="space-y-1">
                <h3 className="text-xs font-bold uppercase border-b border-slate-200 pb-1">
                  III. Công Nợ B2B Phát Sinh Trong Ca ({reportData.creditItems.length})
                </h3>
                {reportData.creditItems.length === 0 ? (
                  <p className="text-[11px] text-slate-500 italic">Không phát sinh bán chịu công nợ B2B trong ca.</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-[11px]">
                    {reportData.creditItems.map((c, idx) => (
                      <div key={idx} className="py-1 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {c.company_name || 'KH B2B'} {c.vehicle_plate ? `(${c.vehicle_plate})` : ''} • {fmtLiters(c.volume_liters)}L
                        </span>
                        <span className="font-semibold tabular-nums shrink-0">{fmtVnd(c.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <h3 className="text-xs font-bold uppercase border-b border-slate-200 pb-1">
                  IV. Nhập Hàng Xe Bồn Trong Ngày ({reportData.dayImports.length})
                </h3>
                {reportData.dayImports.length === 0 ? (
                  <p className="text-[11px] text-slate-500 italic">Không phát sinh nhập xe bồn trong ngày.</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-[11px]">
                    {reportData.dayImports.map((im, idx) => (
                      <div key={idx} className="py-1 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {im.fuel_name} ({im.ref})
                        </span>
                        <span className="font-semibold tabular-nums shrink-0">
                          +{fmtLiters(im.liters)} L ({fmtVnd(im.amount)})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* V. BẢNG NHẬP - XUẤT - TỒN THỰC TẾ TẠI TRẠM ĐẾN CUỐI CA */}
          <div className="space-y-1.5 break-inside-avoid">
            <h3 className="text-xs font-bold uppercase border-b border-slate-200 pb-1">
              V. Tổng Hợp Nhập – Xuất – Tồn Thực Tế Tại Trạm (Theo Đồng Hồ M16)
            </h3>
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-slate-300 text-slate-500 print:text-black">
                  <th className="py-1.5 text-left">Mặt hàng xăng dầu</th>
                  <th className="py-1.5 text-right">Tồn đầu ngày (L)</th>
                  <th className="py-1.5 text-right">Nhập trong ngày (L)</th>
                  <th className="py-1.5 text-right">Xuất bán ca M16 (L)</th>
                  <th className="py-1.5 text-right">Tồn cuối ca thực tế (L)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 print:divide-slate-300">
                {reportData.nxtRows.map((r) => (
                  <tr key={r.code}>
                    <td className="py-1 font-medium">{r.name}</td>
                    <td className="py-1 text-right tabular-nums">{fmtLiters(r.startOfDayQty)}</td>
                    <td className="py-1 text-right tabular-nums text-emerald-700 print:text-black">
                      +{fmtLiters(r.inTodayQty)}
                    </td>
                    <td className="py-1 text-right tabular-nums text-rose-700 print:text-black">
                      -{fmtLiters(r.outShiftQty)}
                    </td>
                    <td className="py-1 text-right tabular-nums font-bold">{fmtLiters(r.endOfShiftQty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {shift.note && (
            <div className="text-[11px] text-slate-600 print:text-black">
              <b>Ghi chú ca trực:</b> {shift.note}
            </div>
          )}

          {/* Khối chữ ký 3 bên */}
          <div className="grid grid-cols-3 gap-4 pt-5 text-center text-xs break-inside-avoid">
            <div>
              <p className="font-bold uppercase">Cửa hàng trưởng</p>
              <p className="italic text-[10px]">(Ký, ghi rõ họ tên)</p>
              <p className="mt-10 font-semibold">{shift.seller_name || shift.manager_name || ''}</p>
            </div>
            <div>
              <p className="font-bold uppercase">Kế toán kiểm tra</p>
              <p className="italic text-[10px]">(Ký, ghi rõ họ tên)</p>
            </div>
            <div>
              <p className="font-bold uppercase">Ban Giám đốc duyệt</p>
              <p className="italic text-[10px]">(Ký, ghi rõ họ tên)</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
