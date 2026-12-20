import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toPng } from 'html-to-image';
import PrintCompanyHeader from './PrintCompanyHeader';
import PrivateAttachmentPreview from './PrivateAttachmentPreview';
import { formatDateVN, getTodayVN } from '../utils/vnDate';
import { STANDARD_FUELS } from '../utils/fuelMatcher';
import { normalizeFuelKey } from '../utils/cogsEngine';
import { sameStationId } from '../services/stationInfrastructureService';
import { normalizeInvoiceLineItems } from '../utils/invoiceItemNormalizer';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;
const fmtLiters = (n) =>
  Number(n || 0).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/**
 * ShiftDailyExecutivePrintModal — Mẫu In A4 & Xuất ảnh PNG gửi nhóm Zalo
 * "Báo Cáo Chốt Ca Bán Hàng Hằng Ngày (15:00)" gửi Ban Giám Đốc.
 * Render qua React Portal trực tiếp vào document.body để @media print cô lập 100% tờ A4 trắng sạch
 * (không dính sidebar, không dính nền xám modal, không thừa trang trắng).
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
  const sheetRef = useRef(null);
  const [exportingPng, setExportingPng] = useState(false);
  const [copiedZalo, setCopiedZalo] = useState(false);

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
        : Math.max(
            0,
            openingCash + cashActualSales + debtCollectedCash - calibrationAmt - shiftExpenseAmt - depositedToCompany
          );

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

    // 4. Bảng NXT thực tế tại trạm tính đến cuối ca này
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
      depositedToCompany,
      cashActualSales,
      actualCollectedTotal,
      cashRetainedAtStation,
      dayImports,
      nxtRows,
    };
  }, [shift, cashDeposits, shiftLogs, purchaseInvoices, tankDeliveries, openingBalances, itemsCatalog]);

  if (!shift || !reportData) return null;

  const handleExportPngForZalo = async () => {
    if (!sheetRef.current || exportingPng) return;
    setExportingPng(true);
    try {
      const dataUrl = await toPng(sheetRef.current, {
        pixelRatio: 2.2,
        backgroundColor: '#ffffff',
        cacheBust: true,
      });
      const safeStation = String(shift.station_code || 'TRAM').replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeDate = String(reportData.shiftDate || 'ngay').replace(/[^0-9-]/g, '');
      const link = document.createElement('a');
      link.download = `BaoCao_ChotCa_${safeStation}_${safeDate}.png`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      window.alert(`Không thể xuất ảnh PNG: ${err?.message || 'Lỗi trình duyệt'}`);
    } finally {
      setExportingPng(false);
    }
  };

  const handleCopyZaloText = async () => {
    const lines = [
      `BÁO CÁO CHỐT CA — ${shift.station_code || ''} (${shift.station_name || ''})`,
      `Ngày: ${formatDateVN(reportData.shiftDate)} • ${shift.shift_time_label || 'Chốt ca 15:00'}`,
      `Người giao ca: ${shift.seller_name || shift.manager_name || '—'}`,
      `--------------------------------`,
      `• Tổng sản lượng bán: ${fmtLiters(reportData.commercialLiters)} Lít`,
      `• Tổng doanh thu ca: ${fmtVnd(reportData.totalGrossRevenue)}`,
      `• Khách CK QR / POS: ${fmtVnd(reportData.qrCollected + reportData.posCollected)}`,
      `• Công nợ B2B ký sổ: ${fmtVnd(reportData.creditSales)}`,
      `• Tiền mặt bán hàng thực thu: ${fmtVnd(reportData.cashActualSales)}`,
      `• Tiền mặt đã nộp về Cty: ${fmtVnd(reportData.depositedToCompany)}`,
      `• TIỀN MẶT CÒN GIỮ TẠI KÉT: ${fmtVnd(reportData.cashRetainedAtStation)}`,
    ];
    if (reportData.dayImports.length > 0) {
      lines.push(`• Nhập hàng trong ngày: ${reportData.dayImports.map((im) => `${im.fuel_name} +${fmtLiters(im.liters)}L`).join(', ')}`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedZalo(true);
      setTimeout(() => setCopiedZalo(false), 3000);
    } catch {
      window.prompt('Copy nội dung báo cáo gửi nhóm Zalo:', lines.join('\n'));
    }
  };

  const portalContent = (
    <div
      id="shift-executive-print-portal"
      className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-[1px] overflow-y-auto p-3 sm:p-5 flex flex-col items-center justify-start print:static print:inset-auto print:bg-white print:p-0 print:block"
      onClick={onClose}
    >
      {/* Cô lập 100% tờ A4 khi In / Lưu PDF — ẩn hoàn toàn phần còn lại của body */}
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 12mm 14mm 12mm 18mm; }
          html, body {
            background: #ffffff !important;
            margin: 0 !important;
            padding: 0 !important;
            height: auto !important;
            overflow: visible !important;
          }
          body > *:not(#shift-executive-print-portal) {
            display: none !important;
          }
          #shift-executive-print-portal {
            display: block !important;
            position: static !important;
            inset: auto !important;
            width: 100% !important;
            height: auto !important;
            overflow: visible !important;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
          }
          #shift-executive-a4-sheet {
            width: 100% !important;
            max-width: none !important;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
          }
        }
      `}</style>

      {/* Thanh công cụ phía trên tờ A4 (ẩn hoàn toàn khi in) */}
      <div
        className="shrink-0 sticky top-0 z-20 w-full max-w-[210mm] bg-white rounded-2xl shadow-lg border border-slate-200 px-4 py-3 mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <div className="text-xs font-bold text-slate-900">
            Báo Cáo Chốt Ca Cho Sếp — {shift.station_code} ({formatDateVN(reportData.shiftDate)})
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-1">
            {(shift.deposit_receipt_path || shift.deposit_receipt_img) && (
              <PrivateAttachmentPreview
                storagePath={shift.deposit_receipt_path || shift.deposit_receipt_img}
                label="Xem biên lai nộp tiền"
                compact
              />
            )}
            {(shift.mech_meter_photo_path || shift.mech_meter_img) && (
              <PrivateAttachmentPreview
                storagePath={shift.mech_meter_photo_path || shift.mech_meter_img}
                label="Xem ảnh đồng hồ cơ"
                compact
              />
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingPng}
            onClick={handleExportPngForZalo}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-image text-sm"></i>
            <span>{exportingPng ? 'Đang xuất ảnh...' : 'Tải ảnh PNG gửi Zalo'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopyZaloText}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-copy text-sm"></i>
            <span>{copiedZalo ? 'Đã copy tin Zalo!' : 'Copy tin Zalo'}</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-printer text-sm"></i>
            <span>In A4 / Lưu PDF</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>

      {/* Tờ Báo Cáo Khổ A4 Trắng Tinh (Dùng chung cho cả In A4 PDF & Xuất Ảnh PNG gửi Zalo) */}
      <div
        ref={sheetRef}
        id="shift-executive-a4-sheet"
        onClick={(e) => e.stopPropagation()}
        className="legal-a4-doc shrink-0 w-full max-w-[210mm] bg-white rounded-none shadow-2xl border border-slate-300 p-6 sm:p-8 space-y-4 text-black"
        style={{
          fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
          fontSize: '11pt',
          lineHeight: '1.38',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        <PrintCompanyHeader
          voucherCode={shift.shift_code || 'BC-CA-M16'}
          legalRef="Báo cáo Chốt ca Bán hàng & Tồn kho Trạm (15:00)"
          dateStr={`Ngày lập: ${formatDateVN(getTodayVN())}`}
        />

        <div className="text-center pt-1">
          <h2 className="text-[14.5pt] font-bold uppercase text-black leading-tight">
            BÁO CÁO CHỐT CA BÁN HÀNG &amp; DÒNG TIỀN HẰNG NGÀY
          </h2>
          <p className="text-[10.5pt] text-black mt-1">
            Cửa hàng: <b>{shift.station_code} — {shift.station_name}</b> | Ngày:{' '}
            <b>{formatDateVN(reportData.shiftDate)}</b> | {shift.shift_time_label || 'Giờ chốt ca: 15h00'} | Người giao ca:{' '}
            <b>{shift.seller_name || shift.manager_name || '—'}</b>
          </p>
        </div>

        {/* Bảng tóm tắt 4 chỉ tiêu chính (giấy trắng mực đen chuẩn văn bản hành chính) */}
        <table className="legal-table border border-black text-[10.5pt] break-inside-avoid">
          <thead>
            <tr>
              <th className="border border-black px-2 py-1.5 text-center w-1/4">Tổng sản lượng bán</th>
              <th className="border border-black px-2 py-1.5 text-center w-1/4">Tổng doanh thu ca</th>
              <th className="border border-black px-2 py-1.5 text-center w-1/4">Đã nộp Cty &amp; Khách CK</th>
              <th className="border border-black px-2 py-1.5 text-center w-1/4">Tiền còn giữ tại két</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="border border-black px-2 py-1.5 text-center">
                <div className="font-bold text-[11.5pt] tabular-nums">{fmtLiters(reportData.commercialLiters)} Lít</div>
                {reportData.internalLiters > 0 && (
                  <div className="text-[9.5pt] italic">Nội bộ: {fmtLiters(reportData.internalLiters)} L</div>
                )}
              </td>
              <td className="border border-black px-2 py-1.5 text-center">
                <div className="font-bold text-[11.5pt] tabular-nums">{fmtVnd(reportData.totalGrossRevenue)}</div>
                <div className="text-[9.5pt] italic">Thực thu TM+CK: {fmtVnd(reportData.actualCollectedTotal)}</div>
              </td>
              <td className="border border-black px-2 py-1.5 text-center">
                <div className="font-bold text-[11.5pt] tabular-nums">
                  {fmtVnd(reportData.depositedToCompany + reportData.qrCollected + reportData.posCollected)}
                </div>
                <div className="text-[9.5pt] italic">Nộp TM: {fmtVnd(reportData.depositedToCompany)}</div>
              </td>
              <td className="border border-black px-2 py-1.5 text-center">
                <div className="font-bold text-[11.5pt] tabular-nums">{fmtVnd(reportData.cashRetainedAtStation)}</div>
                <div className="text-[9.5pt] italic">Công nợ mới: {fmtVnd(reportData.creditSales)}</div>
              </td>
            </tr>
          </tbody>
        </table>

        {/* I. SẢN LƯỢNG & DOANH THU TỪNG VÒI BƠM */}
        <div className="space-y-1.5 break-inside-avoid">
          <h3 className="text-[11pt] font-bold uppercase text-black border-b border-black pb-0.5">
            I. Chi Tiết Sản Lượng Vòi Bơm &amp; Doanh Thu Bán Hàng
          </h3>
          <table className="legal-table border border-black text-[10.5pt]">
            <thead>
              <tr>
                <th className="border border-black py-1.5 px-2 text-center">Trụ / Vòi</th>
                <th className="border border-black py-1.5 px-2 text-left">Mặt hàng</th>
                <th className="border border-black py-1.5 px-2 text-right">Số ĐT đầu → cuối</th>
                <th className="border border-black py-1.5 px-2 text-right">Sản lượng (L)</th>
                <th className="border border-black py-1.5 px-2 text-right">Đơn giá</th>
                <th className="border border-black py-1.5 px-2 text-right">Thành tiền</th>
              </tr>
            </thead>
            <tbody>
              {reportData.nozzles.map((n, idx) => (
                <tr key={idx}>
                  <td className="border border-black py-1 px-2 text-center font-bold">T{n.pump_no}–V{n.nozzle_no}</td>
                  <td className="border border-black py-1 px-2">{n.fuel_label || n.fuel_type}{n.is_internal ? ' (Nội bộ)' : ''}</td>
                  <td className="border border-black py-1 px-2 legal-num">
                    {fmtLiters(n.elec_open)} → {fmtLiters(n.elec_close)}
                  </td>
                  <td className="border border-black py-1 px-2 legal-num font-bold">{fmtLiters(n.sold_liters)}</td>
                  <td className="border border-black py-1 px-2 legal-num">{fmtVnd(n.unit_price)}</td>
                  <td className="border border-black py-1 px-2 legal-num font-bold">{fmtVnd(n.revenue)}</td>
                </tr>
              ))}
              {reportData.lubes.map((l, idx) => (
                <tr key={`lube-${idx}`}>
                  <td className="border border-black py-1 px-2 text-center font-bold">NHỚT</td>
                  <td className="border border-black py-1 px-2">{l.lube_name}</td>
                  <td className="border border-black py-1 px-2 text-center">—</td>
                  <td className="border border-black py-1 px-2 legal-num font-bold">{l.quantity}</td>
                  <td className="border border-black py-1 px-2 legal-num">{fmtVnd(l.unit_price)}</td>
                  <td className="border border-black py-1 px-2 legal-num font-bold">
                    {fmtVnd(l.revenue || Number(l.quantity || 0) * Number(l.unit_price || 0))}
                  </td>
                </tr>
              ))}
              <tr className="font-bold">
                <td colSpan={3} className="border border-black py-1.5 px-2 uppercase">TỔNG CỘNG BÁN HÀNG TRONG CA</td>
                <td className="border border-black py-1.5 px-2 legal-num">{fmtLiters(reportData.commercialLiters)} L</td>
                <td className="border border-black py-1.5 px-2"></td>
                <td className="border border-black py-1.5 px-2 legal-num">{fmtVnd(reportData.totalGrossRevenue)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* II. QUYẾT TOÁN DÒNG TIỀN & III, IV: CÔNG NỢ + NHẬP HÀNG */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 print:grid-cols-2 break-inside-avoid">
          <div className="space-y-1.5">
            <h3 className="text-[11pt] font-bold uppercase text-black border-b border-black pb-0.5">
              II. Quyết Toán Dòng Tiền &amp; Két Trạm
            </h3>
            <table className="legal-table border border-black text-[10pt]">
              <tbody>
                {[
                  ['1. Tổng doanh thu hàng bán trong ca', reportData.totalGrossRevenue, true],
                  ['2. Trừ: Bán chịu công nợ B2B ký sổ', -reportData.creditSales, false],
                  ['3. Trừ: Khách chuyển khoản QR về Công ty', -reportData.qrCollected, false],
                  ['4. Trừ: Khách quẹt thẻ POS', -reportData.posCollected, false],
                  ['5. Tiền mặt bán hàng thực thu trong ca', reportData.cashActualSales, true],
                  ['6. Cộng: Tồn quỹ tiền mặt đầu ca', reportData.openingCash, false],
                  ['7. Cộng: Thu nợ khách cũ bằng tiền mặt', reportData.debtCollectedCash, false],
                  ['8. Trừ: Chi phí tại trạm / Xả kiểm định', -(reportData.shiftExpenseAmt + reportData.calibrationAmt), false],
                  ['9. Trừ: Tiền mặt đã nộp về Công ty / NH', -reportData.depositedToCompany, true],
                  ['10. TIỀN MẶT CÒN GIỮ LẠI TẠI KÉT TRẠM', reportData.cashRetainedAtStation, true],
                ].map(([label, val, isBold]) => (
                  <tr key={label} className={isBold ? 'font-bold' : ''}>
                    <td className="border border-black py-1 px-2">{label}</td>
                    <td className="border border-black py-1 px-2 legal-num">{fmtVnd(val)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-3">
            <div className="space-y-1">
              <h3 className="text-[11pt] font-bold uppercase text-black border-b border-black pb-0.5">
                III. Công Nợ B2B Phát Sinh Trong Ca ({reportData.creditItems.length})
              </h3>
              {reportData.creditItems.length === 0 ? (
                <p className="text-[10pt] text-black italic py-1">Không phát sinh bán chịu công nợ B2B trong ca.</p>
              ) : (
                <table className="legal-table border border-black text-[10pt]">
                  <tbody>
                    {reportData.creditItems.map((c, idx) => (
                      <tr key={idx}>
                        <td className="border border-black py-1 px-2">
                          {c.company_name || 'KH B2B'} {c.vehicle_plate ? `(${c.vehicle_plate})` : ''} — {fmtLiters(c.volume_liters)}L
                        </td>
                        <td className="border border-black py-1 px-2 legal-num font-bold">{fmtVnd(c.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="space-y-1">
              <h3 className="text-[11pt] font-bold uppercase text-black border-b border-black pb-0.5">
                IV. Nhập Hàng Xe Bồn Trong Ngày ({reportData.dayImports.length})
              </h3>
              {reportData.dayImports.length === 0 ? (
                <p className="text-[10pt] text-black italic py-1">Không phát sinh nhập xe bồn trong ngày.</p>
              ) : (
                <table className="legal-table border border-black text-[10pt]">
                  <tbody>
                    {reportData.dayImports.map((im, idx) => (
                      <tr key={idx}>
                        <td className="border border-black py-1 px-2">
                          {im.fuel_name} ({im.ref})
                        </td>
                        <td className="border border-black py-1 px-2 legal-num font-bold">
                          +{fmtLiters(im.liters)} L ({fmtVnd(im.amount)})
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {/* V. BẢNG NHẬP - XUẤT - TỒN THỰC TẾ TẠI TRẠM ĐẾN CUỐI CA */}
        <div className="space-y-1.5 break-inside-avoid">
          <h3 className="text-[11pt] font-bold uppercase text-black border-b border-black pb-0.5">
            V. Tổng Hợp Nhập – Xuất – Tồn Thực Tế Tại Trạm (Theo Đồng Hồ M16)
          </h3>
          <table className="legal-table border border-black text-[10.5pt]">
            <thead>
              <tr>
                <th className="border border-black py-1.5 px-2 text-left">Mặt hàng xăng dầu</th>
                <th className="border border-black py-1.5 px-2 text-right">Tồn đầu ngày (L)</th>
                <th className="border border-black py-1.5 px-2 text-right">Nhập trong ngày (L)</th>
                <th className="border border-black py-1.5 px-2 text-right">Xuất bán ca M16 (L)</th>
                <th className="border border-black py-1.5 px-2 text-right">Tồn cuối ca thực tế (L)</th>
              </tr>
            </thead>
            <tbody>
              {reportData.nxtRows.map((r) => (
                <tr key={r.code}>
                  <td className="border border-black py-1 px-2">{r.name}</td>
                  <td className="border border-black py-1 px-2 legal-num">{fmtLiters(r.startOfDayQty)}</td>
                  <td className="border border-black py-1 px-2 legal-num">+{fmtLiters(r.inTodayQty)}</td>
                  <td className="border border-black py-1 px-2 legal-num">-{fmtLiters(r.outShiftQty)}</td>
                  <td className="border border-black py-1 px-2 legal-num font-bold">{fmtLiters(r.endOfShiftQty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {shift.note && (
          <div className="text-[10.5pt] text-black border border-black px-3 py-1.5">
            <b>Ghi chú ca trực:</b> {shift.note}
          </div>
        )}

        {/* Khối chữ ký 3 bên */}
        <div className="grid grid-cols-3 gap-4 pt-5 text-center text-[11pt] text-black break-inside-avoid">
          <div>
            <p className="font-bold uppercase">Cửa hàng trưởng</p>
            <p className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</p>
            <p className="mt-14 font-bold">{shift.seller_name || shift.manager_name || ''}</p>
          </div>
          <div>
            <p className="font-bold uppercase">Kế toán kiểm tra</p>
            <p className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</p>
          </div>
          <div>
            <p className="font-bold uppercase">Ban Giám đốc duyệt</p>
            <p className="italic text-[9.5pt]">(Ký, ghi rõ họ tên, đóng dấu)</p>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return portalContent;
  return createPortal(portalContent, document.body);
}
