import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { getTctStatusMeta } from '../services/gdtInvoiceService';
import { resolveInvoiceItemDisplayName } from '../utils/fuelMatcher';
import PrivateAttachmentPreview from './PrivateAttachmentPreview';

const fmtNum = (n, maxFrac = 2) => {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  return v.toLocaleString('vi-VN', { maximumFractionDigits: maxFrac });
};

const fmtVnd = (n) => Math.round(Number(n || 0)).toLocaleString('vi-VN');

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const SCALES = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'];

function readThreeDigits(num, showLeadingZeroHundred) {
  const h = Math.floor(num / 100);
  const t = Math.floor((num % 100) / 10);
  const u = num % 10;
  const parts = [];

  if (h > 0 || showLeadingZeroHundred) {
    parts.push(`${DIGITS[h]} trăm`);
  }
  if (t > 1) {
    parts.push(`${DIGITS[t]} mươi`);
    if (u === 1) parts.push('mốt');
    else if (u === 4) parts.push('tư');
    else if (u === 5) parts.push('lăm');
    else if (u > 0) parts.push(DIGITS[u]);
  } else if (t === 1) {
    parts.push('mười');
    if (u === 5) parts.push('lăm');
    else if (u > 0) parts.push(DIGITS[u]);
  } else if (u > 0) {
    if (h > 0 || showLeadingZeroHundred) parts.push('lẻ');
    parts.push(DIGITS[u]);
  }
  return parts.join(' ').trim();
}

function readVndInWords(amount) {
  const rounded = Math.round(Math.abs(Number(amount || 0)));
  if (!Number.isFinite(rounded) || rounded === 0) return 'Không đồng chẵn.';
  const negative = Number(amount || 0) < 0;

  const groups = [];
  let n = rounded;
  while (n > 0) {
    groups.push(n % 1000);
    n = Math.floor(n / 1000);
  }

  const parts = [];
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const g = groups[i];
    if (g === 0) continue;
    const str = readThreeDigits(g, i < groups.length - 1);
    if (str) {
      parts.push(`${str}${SCALES[i] ? ` ${SCALES[i]}` : ''}`);
    }
  }

  const raw = `${negative ? 'Âm ' : ''}${parts.join(' ').trim()} đồng chẵn.`;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function formatDatePartsVN(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return 'Ngày ..... tháng ..... năm ........';
  return `Ngày ${m[3]} tháng ${m[2]} năm ${m[1]}`;
}

/**
 * GdtBatchPrintModal — In gộp hàng loạt nhiều hóa đơn thành 1 tài liệu A4 nhiều trang chuẩn NĐ 123/2020
 * (giống tính năng gộp in nhiều trang của Huvisoft) + Chế độ Bảng kê tổng hợp A4.
 */
export default function GdtBatchPrintModal({
  isOpen,
  onClose,
  invoices = [],
  direction = 'INBOUND',
}) {
  const [printMode, setPrintMode] = useState('DETAIL_PAGES'); // DETAIL_PAGES | SUMMARY_TABLE

  const safeInvoices = useMemo(() => (Array.isArray(invoices) ? invoices : []), [invoices]);

  const totals = useMemo(() => {
    return safeInvoices.reduce(
      (acc, inv) => ({
        beforeTax: acc.beforeTax + Number(inv.total_before_tax || 0),
        envTax: acc.envTax + Number(inv.env_tax_amount || 0),
        vat: acc.vat + Number(inv.total_tax || 0),
        total: acc.total + Number(inv.total_amount || 0),
      }),
      { beforeTax: 0, envTax: 0, vat: 0, total: 0 }
    );
  }, [safeInvoices]);

  const withOriginalPdfCount = useMemo(
    () => safeInvoices.filter((inv) => Boolean(inv.pdf_storage_path)).length,
    [safeInvoices]
  );

  if (!isOpen || safeInvoices.length === 0 || typeof document === 'undefined') return null;

  const handlePrint = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const modalNode = (
    <div
      id="gdt-batch-print-portal"
      className="fixed inset-0 z-[200] bg-slate-900/70 flex items-center justify-center p-2 sm:p-4 print:static print:inset-auto print:bg-white print:p-0 print:block"
    >
      <style>{`
        @media print {
          @page {
            size: A4 ${printMode === 'SUMMARY_TABLE' ? 'landscape' : 'portrait'};
            margin: ${printMode === 'SUMMARY_TABLE' ? '12mm 14mm' : '15mm 15mm 15mm 20mm'};
          }
          body > *:not(#gdt-batch-print-portal) {
            display: none !important;
          }
          #gdt-batch-print-portal {
            position: static !important;
            display: block !important;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: visible !important;
          }
          #gdt-batch-print-root,
          #gdt-batch-print-root * {
            font-family: 'Times New Roman', Times, 'Liberation Serif', serif !important;
            color: #000000 !important;
            border-color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .gdt-batch-print-table thead {
            display: table-header-group !important;
          }
          .gdt-batch-print-table tr,
          .signature-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .gdt-invoice-page-break {
            break-after: page !important;
            page-break-after: always !important;
          }
          .gdt-invoice-page-break:last-child {
            break-after: auto !important;
            page-break-after: auto !important;
          }
        }
      `}</style>

      <div className="bg-white rounded-xl border border-slate-200 w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden print:max-w-none print:max-h-none print:border-0 print:rounded-none print:block">
        {/* Thanh công cụ không in */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 bg-slate-50 print:hidden">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <i className="ph ph-printer text-teal-600 text-lg" />
              <span>In gộp hàng loạt ({safeInvoices.length} hóa đơn)</span>
            </h3>
            <p className="text-[11px] text-slate-500">
              Xuất thành 1 tài liệu dài nhiều trang A4 để bấm In hoặc Lưu PDF 1 lần duy nhất (
              {withOriginalPdfCount}/{safeInvoices.length} tờ có kèm PDF gốc NCC).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex rounded-lg border border-slate-300 overflow-hidden bg-white text-xs">
              <button
                type="button"
                onClick={() => setPrintMode('DETAIL_PAGES')}
                className={`px-3 py-1.5 font-semibold cursor-pointer ${
                  printMode === 'DETAIL_PAGES' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                Từng tờ A4 ({safeInvoices.length} trang)
              </button>
              <button
                type="button"
                onClick={() => setPrintMode('SUMMARY_TABLE')}
                className={`px-3 py-1.5 font-semibold cursor-pointer ${
                  printMode === 'SUMMARY_TABLE' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                Bảng kê tổng hợp (A4 ngang)
              </button>
            </div>

            <button
              type="button"
              onClick={handlePrint}
              className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 flex items-center gap-1.5 cursor-pointer"
            >
              <i className="ph ph-printer text-sm" />
              <span>In / Lưu PDF ngay</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
            >
              Đóng
            </button>
          </div>
        </div>

        {/* Vùng nội dung in */}
        <div
          id="gdt-batch-print-root"
          className="legal-a4-doc overflow-y-auto p-4 sm:p-6 space-y-6 bg-slate-100/70 print:bg-white print:p-0 print:space-y-0 print:overflow-visible"
        >
          {printMode === 'DETAIL_PAGES' ? (
            safeInvoices.map((inv, idx) => {
              const items = Array.isArray(inv.items) ? inv.items : [];
              const tct = getTctStatusMeta(inv.tct_status);
              const hasEnvTax = Number(inv.env_tax_amount || 0) > 0;

              return (
                <article
                  key={inv.id || `${inv.invoice_series}-${inv.invoice_no}-${idx}`}
                  className="gdt-invoice-page-break legal-a4-doc bg-white text-black border border-black p-6 sm:p-8 print:shadow-none print:border-0 print:rounded-none print:p-0"
                >
                  {/* Dải thông tin nhanh không in (nếu tờ này có file PDF gốc có logo của NCC) */}
                  {inv.pdf_storage_path && (
                    <div className="mb-3 pb-2 border-b border-dashed border-slate-200 flex items-center justify-between text-[11px] text-slate-600 print:hidden">
                      <span className="font-medium text-teal-700">
                        Tờ #{idx + 1}: Có lưu trữ tệp PDF bản thể hiện gốc có logo từ NCC/Gmail
                      </span>
                      <PrivateAttachmentPreview
                        storagePath={inv.pdf_storage_path}
                        compact
                        label="Mở PDF gốc NCC"
                      />
                    </div>
                  )}

                  {/* Tiêu đề chuẩn Hóa đơn GTGT NĐ 123/2020 */}
                  <div className="border-b-2 border-black pb-3 mb-4 flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <div className="text-xs font-bold uppercase tracking-wide text-slate-700">
                        Bản thể hiện Hóa đơn Điện tử (NĐ 123/2020/NĐ-CP)
                      </div>
                      <h1 className="text-xl font-extrabold uppercase tracking-tight mt-1 text-black">
                        HÓA ĐƠN GIÁ TRỊ GIA TĂNG
                      </h1>
                      <p className="text-xs italic mt-0.5 text-slate-800">
                        {formatDatePartsVN(inv.invoice_date)}
                      </p>
                      {inv.lookup_code && (
                        <p className="text-[11px] font-mono mt-1 text-slate-700">
                          Mã CQT / Tra cứu: <strong>{inv.lookup_code}</strong>
                        </p>
                      )}
                    </div>

                    <div className="text-xs text-right shrink-0 border border-slate-400 rounded px-3 py-2 bg-slate-50">
                      <div>
                        Mẫu số: <strong className="font-mono">{inv.invoice_form || '1'}</strong>
                      </div>
                      <div>
                        Ký hiệu: <strong className="font-mono">{inv.invoice_series}</strong>
                      </div>
                      <div>
                        Số HĐ:{' '}
                        <strong className="font-mono text-sm text-rose-700">
                          {String(inv.invoice_no || '').padStart(7, '0')}
                        </strong>
                      </div>
                      <div className="text-[10px] text-slate-600 mt-1">
                        Trang hóa đơn {idx + 1}/{safeInvoices.length}
                      </div>
                    </div>
                  </div>

                  {/* Khối Người bán & Người mua */}
                  <div className="grid grid-cols-1 gap-2.5 text-xs mb-4">
                    <div className="border border-slate-300 rounded p-2.5">
                      <div className="font-bold uppercase text-[11px] text-slate-700 mb-1">
                        Đơn vị bán hàng (Người bán)
                      </div>
                      <div className="font-bold text-sm text-black">{inv.seller_name || '—'}</div>
                      <div className="mt-0.5">
                        Mã số thuế: <strong className="font-mono">{inv.seller_tax_code || '—'}</strong>
                      </div>
                    </div>

                    <div className="border border-slate-300 rounded p-2.5">
                      <div className="font-bold uppercase text-[11px] text-slate-700 mb-1">
                        Đơn vị mua hàng (Người mua)
                      </div>
                      <div className="font-bold text-sm text-black">{inv.buyer_name || 'Khách lẻ'}</div>
                      <div className="mt-0.5">
                        Mã số thuế: <strong className="font-mono">{inv.buyer_tax_code || '—'}</strong>
                      </div>
                    </div>
                  </div>

                  {/* Bảng hàng hóa dịch vụ */}
                  <table className="gdt-batch-print-table w-full text-xs border-collapse border border-slate-400 mb-4">
                    <thead>
                      <tr className="bg-slate-100 text-black">
                        <th className="border border-slate-400 px-2 py-1.5 w-10 text-center">STT</th>
                        <th className="border border-slate-400 px-2 py-1.5 text-left">Tên hàng hóa, dịch vụ</th>
                        <th className="border border-slate-400 px-2 py-1.5 w-16 text-center">ĐVT</th>
                        <th className="border border-slate-400 px-2 py-1.5 w-20 text-right">Số lượng</th>
                        <th className="border border-slate-400 px-2 py-1.5 w-24 text-right">Đơn giá</th>
                        <th className="border border-slate-400 px-2 py-1.5 w-28 text-right">Thành tiền</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.length > 0 ? (
                        items.map((it, i) => (
                          <tr key={i}>
                            <td className="border border-slate-400 px-2 py-1.5 text-center tabular-nums">
                              {it.line_no || i + 1}
                            </td>
                            <td className="border border-slate-400 px-2 py-1.5">
                              {resolveInvoiceItemDisplayName(it, 'Hàng hóa / Dịch vụ')}
                              {it.vat_rate ? (
                                <span className="ml-1.5 text-[10px] text-slate-600">(VAT {it.vat_rate})</span>
                              ) : null}
                            </td>
                            <td className="border border-slate-400 px-2 py-1.5 text-center">
                              {it.unit || '—'}
                            </td>
                            <td className="border border-slate-400 px-2 py-1.5 text-right tabular-nums">
                              {fmtNum(it.quantity, 3)}
                            </td>
                            <td className="border border-slate-400 px-2 py-1.5 text-right tabular-nums">
                              {fmtNum(it.unit_price, 2)}
                            </td>
                            <td className="border border-slate-400 px-2 py-1.5 text-right tabular-nums font-medium">
                              {fmtVnd(it.pre_tax_amount ?? it.amount ?? 0)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td className="border border-slate-400 px-2 py-2 text-center">1</td>
                          <td className="border border-slate-400 px-2 py-2 italic text-slate-700" colSpan={4}>
                            Dữ liệu tổng hợp từ Bảng kê Cổng Thuế TCT (chưa kèm tệp XML chi tiết dòng hàng)
                          </td>
                          <td className="border border-slate-400 px-2 py-2 text-right tabular-nums font-medium">
                            {fmtVnd(inv.total_before_tax)}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>

                  {/* Khối tổng cộng & số tiền bằng chữ (chống ngắt trang) */}
                  <div className="break-inside-avoid border border-slate-400 rounded p-3 mb-5 text-xs space-y-1.5">
                    <div className="flex justify-between">
                      <span>Cộng tiền hàng (chưa thuế GTGT):</span>
                      <strong className="tabular-nums">{fmtVnd(inv.total_before_tax)} đ</strong>
                    </div>
                    {hasEnvTax && (
                      <div className="flex justify-between">
                        <span>Thuế Bảo vệ môi trường (BVMT):</span>
                        <strong className="tabular-nums">{fmtVnd(inv.env_tax_amount)} đ</strong>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Tiền thuế GTGT:</span>
                      <strong className="tabular-nums">{fmtVnd(inv.total_tax)} đ</strong>
                    </div>
                    <div className="flex justify-between border-t border-slate-300 pt-1.5 text-sm">
                      <span className="font-bold">Tổng cộng tiền thanh toán:</span>
                      <strong className="tabular-nums text-base">{fmtVnd(inv.total_amount)} đ</strong>
                    </div>
                    <div className="pt-1 italic text-slate-800">
                      Số tiền viết bằng chữ: <strong>{readVndInWords(inv.total_amount)}</strong>
                    </div>
                  </div>

                  {/* Khối chữ ký điện tử */}
                  <div className="break-inside-avoid grid grid-cols-2 gap-6 text-xs pt-2">
                    <div className="text-center">
                      <div className="font-bold uppercase">Người mua hàng</div>
                      <div className="text-[11px] italic text-slate-600">(Ký, ghi rõ họ tên nếu có)</div>
                    </div>
                    <div className="border border-emerald-700/60 bg-emerald-50/40 rounded p-2.5 text-left">
                      <div className="font-bold text-emerald-900 uppercase text-[11px]">
                        Signature Valid — Trạng thái: {tct.label}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-800">
                        Ký bởi: <strong>{inv.seller_name || inv.seller_tax_code}</strong>
                      </div>
                      <div className="text-[11px] text-slate-700">
                        Ngày lập: {inv.invoice_date} • Nguồn: {inv.xml_storage_path ? 'XML gốc' : 'Bảng kê TCT'}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })
          ) : (
            /* CHẾ ĐỘ BẢNG KÊ TỔNG HỢP A4 NGANG */
            <article className="legal-a4-doc bg-white text-black border border-black p-6 print:shadow-none print:border-0 print:rounded-none print:p-0">
              <div className="text-center mb-4">
                <h1 className="text-lg font-extrabold uppercase">
                  BẢNG KÊ HÓA ĐƠN ĐIỆN TỬ {direction === 'INBOUND' ? 'MUA VÀO' : 'BÁN RA'}
                </h1>
                <p className="text-xs text-slate-700 mt-0.5">
                  Tổng số chứng từ: <strong>{safeInvoices.length}</strong> hóa đơn • ĐVT: Việt Nam Đồng (VNĐ)
                </p>
              </div>

              <table className="gdt-batch-print-table w-full text-[11px] border-collapse border border-slate-400 mb-4">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-slate-400 px-1.5 py-1.5 text-center w-9">STT</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-left">Ký hiệu / Số HĐ</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-center w-22">Ngày HĐ</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-left">
                      {direction === 'INBOUND' ? 'Nhà cung cấp (MST)' : 'Người mua (MST)'}
                    </th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-right">Tiền hàng</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-right">Thuế BVMT</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-right">Thuế GTGT</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-right">Tổng cộng</th>
                    <th className="border border-slate-400 px-1.5 py-1.5 text-center">Hồ sơ gốc</th>
                  </tr>
                </thead>
                <tbody>
                  {safeInvoices.map((inv, idx) => (
                    <tr key={inv.id || idx}>
                      <td className="border border-slate-400 px-1.5 py-1 text-center tabular-nums">{idx + 1}</td>
                      <td className="border border-slate-400 px-1.5 py-1 font-mono">
                        {inv.invoice_series}/{inv.invoice_no}
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1 text-center tabular-nums">
                        {inv.invoice_date}
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1">
                        <div className="font-semibold">
                          {direction === 'INBOUND' ? inv.seller_name : inv.buyer_name || 'Khách lẻ'}
                        </div>
                        <div className="text-[10px] font-mono text-slate-600">
                          {direction === 'INBOUND' ? inv.seller_tax_code : inv.buyer_tax_code || '—'}
                        </div>
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1 text-right tabular-nums">
                        {fmtVnd(inv.total_before_tax)}
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1 text-right tabular-nums">
                        {fmtVnd(inv.env_tax_amount)}
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1 text-right tabular-nums">
                        {fmtVnd(inv.total_tax)}
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1 text-right tabular-nums font-bold">
                        {fmtVnd(inv.total_amount)}
                      </td>
                      <td className="border border-slate-400 px-1.5 py-1 text-center">
                        {inv.xml_storage_path && inv.pdf_storage_path
                          ? 'XML + PDF'
                          : inv.xml_storage_path
                            ? 'XML'
                            : 'Thiếu file gốc'}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-100 font-bold">
                    <td className="border border-slate-400 px-2 py-1.5 text-center" colSpan={4}>
                      TỔNG CỘNG ({safeInvoices.length} HÓA ĐƠN)
                    </td>
                    <td className="border border-slate-400 px-1.5 py-1.5 text-right tabular-nums">
                      {fmtVnd(totals.beforeTax)}
                    </td>
                    <td className="border border-slate-400 px-1.5 py-1.5 text-right tabular-nums">
                      {fmtVnd(totals.envTax)}
                    </td>
                    <td className="border border-slate-400 px-1.5 py-1.5 text-right tabular-nums">
                      {fmtVnd(totals.vat)}
                    </td>
                    <td className="border border-slate-400 px-1.5 py-1.5 text-right tabular-nums">
                      {fmtVnd(totals.total)}
                    </td>
                    <td className="border border-slate-400 px-1.5 py-1.5 text-center">—</td>
                  </tr>
                </tbody>
              </table>

              <div className="signature-block break-inside-avoid grid grid-cols-3 gap-6 text-center text-[11pt] pt-5">
                <div>
                  <div className="font-bold uppercase">Người lập biểu</div>
                  <div className="italic text-[10pt]">(Ký, ghi rõ họ tên)</div>
                  <div className="h-20" />
                </div>
                <div>
                  <div className="font-bold uppercase">Kế toán trưởng</div>
                  <div className="italic text-[10pt]">(Ký, ghi rõ họ tên)</div>
                  <div className="h-20" />
                </div>
                <div>
                  <div className="font-bold uppercase">Giám đốc</div>
                  <div className="italic text-[10pt]">(Ký, họ tên, đóng dấu)</div>
                  <div className="h-20" />
                </div>
              </div>
            </article>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
