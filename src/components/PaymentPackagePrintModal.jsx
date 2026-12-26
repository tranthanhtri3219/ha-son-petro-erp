import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import BrandLogo from './BrandLogo';
import { PaymentRequestPrintSheet, PurchaseOrderPrintSheet } from './ProcurementPrintTemplates';
import { fetchPaymentPackageDocs } from '../services/paymentRequestService';
import { resolveInvoiceItemDisplayName } from '../utils/fuelMatcher';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';

const fmtVnd = (n) => Math.round(Number(n || 0)).toLocaleString('vi-VN');
const fmtNum = (n, maxFrac = 2) => {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  return v.toLocaleString('vi-VN', { maximumFractionDigits: maxFrac });
};

function formatDateVNParts(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return 'Ngày ..... tháng ..... năm ........';
  return `Ngày ${m[3]} tháng ${m[2]} năm ${m[1]}`;
}

function toWordsCap(amount) {
  const num = Math.round(Number(amount || 0));
  if (num <= 0) return 'Không đồng chẵn.';
  const txt = numberToVietnameseWords(num, 'đồng chẵn.');
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

const A4_PAGE_STYLE = {
  fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
  fontSize: '11.5pt',
  lineHeight: '1.4',
  color: '#000000',
  width: '210mm',
  minHeight: '296mm',
  padding: '14mm 15mm 14mm 19mm',
  boxSizing: 'border-box',
  backgroundColor: '#ffffff',
};

function InvoiceA4Sheet({ inv, companyLegal }) {
  const items = Array.isArray(inv?.items) ? inv.items : [];
  const totalBeforeTax = Math.round(Number(inv?.total_before_tax || 0));
  const envTax = Math.round(Number(inv?.env_tax_amount || 0));
  const totalTax = Math.round(Number(inv?.total_tax || 0));
  const totalAmount = Math.round(Number(inv?.total_amount || 0));

  return (
    <div className="legal-a4-doc bg-white text-black mx-auto" style={A4_PAGE_STYLE}>
      <div className="flex justify-between items-start gap-4 border-b-2 border-black pb-2.5 break-inside-avoid">
        <div className="flex-1 min-w-0">
          <div className="font-bold uppercase text-[11pt] leading-snug">
            {inv?.seller_name || 'ĐƠN VỊ BÁN HÀNG'}
          </div>
          <div className="text-[10pt] mt-0.5">
            Mã số thuế: <b>{inv?.seller_tax_code || '—'}</b>
          </div>
        </div>
        <div className="shrink-0 text-right text-[10pt]">
          <div>
            Ký hiệu: <b>{inv?.invoice_series || '—'}</b>
          </div>
          <div>
            Số HĐ: <b className="text-[11.5pt]">{inv?.invoice_no || '—'}</b>
          </div>
        </div>
      </div>

      <div className="text-center my-4">
        <h2 className="text-[15pt] font-bold uppercase tracking-wide">
          BẢN THỂ HIỆN HÓA ĐƠN GIÁ TRỊ GIA TĂNG
        </h2>
        <div className="italic text-[10.5pt] mt-0.5">{formatDateVNParts(inv?.invoice_date)}</div>
        {inv?.lookup_code && (
          <div className="text-[9.5pt] mt-0.5">
            Mã tra cứu / CQT: <b className="font-mono">{inv.lookup_code}</b>
          </div>
        )}
      </div>

      <div className="border border-black p-2.5 mb-3 text-[10.5pt] space-y-1 break-inside-avoid">
        <div>
          Đơn vị mua hàng: <b className="uppercase">{inv?.buyer_name || companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}</b>
        </div>
        <div>
          Mã số thuế: <b>{inv?.buyer_tax_code || companyLegal?.taxCode || '0317729257'}</b>
        </div>
        <div>
          Địa chỉ: {companyLegal?.address || 'TP. Hồ Chí Minh'}
        </div>
      </div>

      <table className="w-full border-collapse border border-black text-[10.5pt]">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-black px-1.5 py-1.5 text-center w-[6%]">STT</th>
            <th className="border border-black px-2 py-1.5 text-left">Tên hàng hóa, dịch vụ</th>
            <th className="border border-black px-1.5 py-1.5 text-center w-[10%]">ĐVT</th>
            <th className="border border-black px-1.5 py-1.5 text-right w-[13%]">Số lượng</th>
            <th className="border border-black px-1.5 py-1.5 text-right w-[16%]">Đơn giá</th>
            <th className="border border-black px-2 py-1.5 text-right w-[19%]">Thành tiền</th>
          </tr>
        </thead>
        <tbody>
          {items.length > 0 ? (
            items.map((it, idx) => {
              const qty = Number(it.quantity || 0);
              const price = Number(it.unit_price || 0);
              const amt = Number(it.amount ?? it.line_total ?? qty * price);
              return (
                <tr key={idx} className="break-inside-avoid">
                  <td className="border border-black px-1.5 py-1.5 text-center">{idx + 1}</td>
                  <td className="border border-black px-2 py-1.5">{resolveInvoiceItemDisplayName(it, 'Hàng hóa, dịch vụ')}</td>
                  <td className="border border-black px-1.5 py-1.5 text-center">{it.unit || '—'}</td>
                  <td className="border border-black px-1.5 py-1.5 text-right tabular-nums">{qty ? fmtNum(qty, 2) : '—'}</td>
                  <td className="border border-black px-1.5 py-1.5 text-right tabular-nums">{price ? fmtNum(price, 2) : '—'}</td>
                  <td className="border border-black px-2 py-1.5 text-right tabular-nums font-medium">{fmtVnd(amt)}</td>
                </tr>
              );
            })
          ) : (
            <tr>
              <td className="border border-black px-1.5 py-2 text-center">1</td>
              <td className="border border-black px-2 py-2">
                Hàng hóa, dịch vụ theo hóa đơn số {inv?.invoice_series}/{inv?.invoice_no}
              </td>
              <td className="border border-black px-1.5 py-2 text-center">Lần</td>
              <td className="border border-black px-1.5 py-2 text-right">1</td>
              <td className="border border-black px-1.5 py-2 text-right">{fmtVnd(totalBeforeTax || totalAmount)}</td>
              <td className="border border-black px-2 py-2 text-right">{fmtVnd(totalBeforeTax || totalAmount)}</td>
            </tr>
          )}
          <tr className="break-inside-avoid">
            <td colSpan={5} className="border border-black px-2 py-1.5 text-right">Cộng tiền hàng (chưa thuế):</td>
            <td className="border border-black px-2 py-1.5 text-right font-bold tabular-nums">{fmtVnd(totalBeforeTax)}</td>
          </tr>
          {envTax > 0 && (
            <tr className="break-inside-avoid">
              <td colSpan={5} className="border border-black px-2 py-1.5 text-right">Thuế bảo vệ môi trường (BVMT):</td>
              <td className="border border-black px-2 py-1.5 text-right font-bold tabular-nums">{fmtVnd(envTax)}</td>
            </tr>
          )}
          <tr className="break-inside-avoid">
            <td colSpan={5} className="border border-black px-2 py-1.5 text-right">Tiền thuế GTGT (VAT):</td>
            <td className="border border-black px-2 py-1.5 text-right font-bold tabular-nums">{fmtVnd(totalTax)}</td>
          </tr>
          <tr className="break-inside-avoid bg-slate-50">
            <td colSpan={5} className="border border-black px-2 py-2 text-right font-bold uppercase">
              Tổng cộng tiền thanh toán:
            </td>
            <td className="border border-black px-2 py-2 text-right font-bold text-[11.5pt] tabular-nums">
              {fmtVnd(totalAmount)} ₫
            </td>
          </tr>
        </tbody>
      </table>

      <p className="mt-2.5 text-[10.5pt]">
        <i>Số tiền viết bằng chữ:</i> <b className="italic">{toWordsCap(totalAmount)}</b>
      </p>

      <div className="grid grid-cols-2 gap-8 mt-8 text-center text-[10.5pt] break-inside-avoid">
        <div>
          <div className="font-bold">Người mua hàng</div>
          <div className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</div>
          <div className="h-20" />
        </div>
        <div>
          <div className="font-bold">Người bán hàng</div>
          <div className="italic text-[9.5pt]">(Đã ký điện tử bởi {inv?.seller_name || 'Đơn vị bán'})</div>
          <div className="h-20 flex items-center justify-center">
            <span className="inline-block border border-black px-3 py-1 text-[9pt] font-bold">
              HÓA ĐƠN ĐIỆN TỬ HỢP LỆ — ĐỐI CHIẾU TỔNG CỤC THUẾ
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function WarehouseReceipt01VTSheet({ pi, gdtInv, companyLegal }) {
  const items = Array.isArray(gdtInv?.items) && gdtInv.items.length > 0
    ? gdtInv.items
    : Array.isArray(pi?.items) ? pi.items : [];
  const totalVal = Math.round(
    Number(gdtInv?.total_before_tax || pi?.subtotal_amount || 0) +
      Number(gdtInv?.env_tax_amount || pi?.env_tax_amount || 0)
  ) || Math.round(Number(pi?.total_amount || gdtInv?.total_amount || 0));

  return (
    <div className="legal-a4-doc bg-white text-black mx-auto" style={A4_PAGE_STYLE}>
      <div className="flex justify-between items-start gap-4 border-b border-black pb-2.5 break-inside-avoid">
        <div className="flex-1 min-w-0">
          <BrandLogo size="sm" hideIfEmpty className="mb-1 h-6 w-auto object-contain" />
          <div className="font-bold uppercase text-[10.5pt]">
            {companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
          </div>
          <div className="text-[9.5pt]">Địa chỉ: {companyLegal?.address || 'TP. Hồ Chí Minh'}</div>
        </div>
        <div className="shrink-0 text-center text-[9.5pt]">
          <div className="font-bold">Mẫu số 01 - VT</div>
          <div className="italic">(Ban hành theo Thông tư 99/2025/TT-BTC)</div>
        </div>
      </div>

      <div className="text-center my-4">
        <h2 className="text-[15pt] font-bold uppercase">PHIẾU NHẬP KHO</h2>
        <div className="italic text-[10.5pt]">{formatDateVNParts(pi?.invoice_date || gdtInv?.invoice_date)}</div>
        <div className="text-[10pt] mt-0.5">
          Số: <b>PNK-{String(pi?.invoice_no || gdtInv?.invoice_no || '').slice(-6)}</b>
        </div>
      </div>

      <div className="text-[10.5pt] space-y-1 mb-3 break-inside-avoid">
        <div>Đơn vị giao hàng (NCC): <b>{pi?.seller_name || gdtInv?.seller_name || 'Nhà cung cấp'}</b></div>
        <div>
          Theo hóa đơn số: <b>{gdtInv?.invoice_series ? `${gdtInv.invoice_series}/` : ''}{pi?.invoice_no || gdtInv?.invoice_no}</b>{' '}
          ngày {pi?.invoice_date || gdtInv?.invoice_date}
        </div>
      </div>

      <table className="w-full border-collapse border border-black text-[10.5pt]">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-black px-1.5 py-1.5 text-center w-[7%]">STT</th>
            <th className="border border-black px-2 py-1.5 text-left">Tên, nhãn hiệu, quy cách hàng hóa</th>
            <th className="border border-black px-1.5 py-1.5 text-center w-[10%]">ĐVT</th>
            <th className="border border-black px-1.5 py-1.5 text-right w-[14%]">Số lượng</th>
            <th className="border border-black px-1.5 py-1.5 text-right w-[16%]">Đơn giá</th>
            <th className="border border-black px-2 py-1.5 text-right w-[20%]">Thành tiền</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, idx) => {
            const qty = Number(it.quantity || 0);
            const amt = Math.round(Number(it.amount ?? it.line_total ?? 0));
            const price = qty > 0 ? amt / qty : Number(it.unit_price || 0);
            return (
              <tr key={idx} className="break-inside-avoid">
                <td className="border border-black px-1.5 py-1.5 text-center">{idx + 1}</td>
                <td className="border border-black px-2 py-1.5">{resolveInvoiceItemDisplayName(it, 'Hàng hóa')}</td>
                <td className="border border-black px-1.5 py-1.5 text-center">{it.unit || 'Lít'}</td>
                <td className="border border-black px-1.5 py-1.5 text-right tabular-nums">{fmtNum(qty, 2)}</td>
                <td className="border border-black px-1.5 py-1.5 text-right tabular-nums">{fmtNum(price, 0)}</td>
                <td className="border border-black px-2 py-1.5 text-right tabular-nums">{fmtVnd(amt)}</td>
              </tr>
            );
          })}
          <tr className="font-bold bg-slate-50">
            <td colSpan={5} className="border border-black px-2 py-2 text-right uppercase">Cộng giá trị nhập kho:</td>
            <td className="border border-black px-2 py-2 text-right tabular-nums">{fmtVnd(totalVal)} ₫</td>
          </tr>
        </tbody>
      </table>

      <p className="mt-2.5 text-[10.5pt]">
        <i>Tổng số tiền (viết bằng chữ):</i> <b className="italic">{toWordsCap(totalVal)}</b>
      </p>

      <div className="grid grid-cols-4 gap-3 mt-8 text-center text-[10pt] break-inside-avoid">
        <div>
          <div className="font-bold">Người lập phiếu</div>
          <div className="italic text-[9pt]">(Ký, họ tên)</div>
          <div className="h-20" />
        </div>
        <div>
          <div className="font-bold">Người giao hàng</div>
          <div className="italic text-[9pt]">(Ký, họ tên)</div>
          <div className="h-20" />
        </div>
        <div>
          <div className="font-bold">Thủ kho / CHT</div>
          <div className="italic text-[9pt]">(Ký, họ tên)</div>
          <div className="h-20" />
        </div>
        <div>
          <div className="font-bold">Kế toán trưởng</div>
          <div className="italic text-[9pt]">(Ký, họ tên)</div>
          <div className="h-20" />
        </div>
      </div>
    </div>
  );
}

/**
 * PaymentPackagePrintModal — In trọn bộ hồ sơ trình ký A4 liền mạch 1 chạm:
 *   Tờ 1: Giấy Đề nghị thanh toán (Mẫu 05-TT)
 *   Tờ 2..N: Hóa đơn GTGT đầu vào liên kết (A4 chuẩn NĐ 123/2020)
 *   Tờ tiếp theo: Đơn đặt hàng (PO) + Phiếu nhập kho (01-VT) + Chứng từ / ảnh duyệt đính kèm
 */
export default function PaymentPackagePrintModal({
  isOpen,
  onClose,
  request,
  companyLegal,
  companyId,
  onPrinted,
}) {
  const [loading, setLoading] = useState(true);
  const [docs, setDocs] = useState({
    gdtInvoices: [],
    purchaseInvoices: [],
    purchaseOrder: null,
    attachmentUrl: '',
    approvalProofUrl: '',
  });
  const [includeDntt, setIncludeDntt] = useState(true);
  const [includeInvoices, setIncludeInvoices] = useState(true);
  const [includePO, setIncludePO] = useState(true);
  const [includePnk, setIncludePnk] = useState(true);
  const [includeAttachments, setIncludeAttachments] = useState(true);

  useEffect(() => {
    if (!isOpen || !request) return;
    let cancelled = false;
    setLoading(true);
    fetchPaymentPackageDocs(request, { companyId }).then((res) => {
      if (cancelled) return;
      setDocs(res);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, request, companyId]);

  const inventoryPis = useMemo(() => {
    return (docs.purchaseInvoices || []).filter((pi) => {
      const cat = String(pi?.expense_category || pi?.category || '').toUpperCase();
      return cat.includes('INVENTORY') || cat.includes('FUEL') || cat === '1561' || !cat;
    });
  }, [docs.purchaseInvoices]);

  const isImageUrl = (url = '', path = '') => {
    const p = String(path || url).toLowerCase();
    return /\.(png|jpe?g|webp|gif)(\?|$)/i.test(p);
  };

  const hasImageAttach = Boolean(docs.attachmentUrl && isImageUrl(docs.attachmentUrl, request?.attachment_path));
  const hasProofAttach = Boolean(docs.approvalProofUrl && isImageUrl(docs.approvalProofUrl, request?.approval_proof_path));

  const pageCount =
    (includeDntt ? 1 : 0) +
    (includeInvoices ? docs.gdtInvoices.length : 0) +
    (includePO && docs.purchaseOrder ? 1 : 0) +
    (includePnk ? inventoryPis.length : 0) +
    (includeAttachments && (hasImageAttach || hasProofAttach) ? 1 : 0);

  if (!isOpen || !request || typeof document === 'undefined') return null;

  const handlePrint = () => {
    onPrinted?.(request.id);
    window.print();
  };

  const modalContent = (
    <div
      id="payment-package-print-portal"
      className="fixed inset-0 z-[210] bg-slate-900/75 flex flex-col items-center justify-start overflow-y-auto p-3 sm:p-5 print:static print:inset-auto print:bg-white print:p-0 print:block print:overflow-visible"
    >
      <style>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 0;
          }
          body > *:not(#payment-package-print-portal) {
            display: none !important;
          }
          #payment-package-print-portal {
            position: static !important;
            display: block !important;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: visible !important;
          }
          .pkg-page-break {
            page-break-after: always !important;
            break-after: page !important;
          }
          .pkg-page-break:last-child {
            page-break-after: auto !important;
            break-after: auto !important;
          }
          .legal-a4-doc {
            box-shadow: none !important;
            border: none !important;
            margin: 0 !important;
          }
          .legal-a4-doc, .legal-a4-doc * {
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Thanh điều khiển chọn các tờ trong bộ hồ sơ (ẩn khi in) */}
      <div className="no-print w-full max-w-5xl bg-white rounded-2xl shadow-xl border border-slate-200 px-4 py-3 mb-4 sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <i className="ph ph-printer text-teal-700 text-lg" />
            <span>In trọn bộ hồ sơ trình ký A4 — {request.request_code}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs text-slate-700">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={includeDntt} onChange={(e) => setIncludeDntt(e.target.checked)} className="accent-teal-700" />
              <span>Giấy ĐNTT (05-TT)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeInvoices}
                disabled={docs.gdtInvoices.length === 0}
                onChange={(e) => setIncludeInvoices(e.target.checked)}
                className="accent-teal-700"
              />
              <span>Hóa đơn GTGT ({docs.gdtInvoices.length})</span>
            </label>
            {docs.purchaseOrder && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={includePO} onChange={(e) => setIncludePO(e.target.checked)} className="accent-teal-700" />
                <span>Đơn đặt hàng ({docs.purchaseOrder.order_no})</span>
              </label>
            )}
            {inventoryPis.length > 0 && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={includePnk} onChange={(e) => setIncludePnk(e.target.checked)} className="accent-teal-700" />
                <span>Phiếu Nhập Kho 01-VT ({inventoryPis.length})</span>
              </label>
            )}
            {(hasImageAttach || hasProofAttach) && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={includeAttachments} onChange={(e) => setIncludeAttachments(e.target.checked)} className="accent-teal-700" />
                <span>Ảnh đính kèm / Duyệt ký</span>
              </label>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Đóng
          </button>
          <button
            type="button"
            disabled={loading || pageCount === 0}
            onClick={handlePrint}
            className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-printer text-sm" />
            <span>In trọn bộ ({pageCount} trang A4)</span>
          </button>
        </div>
      </div>

      {/* Nội dung các trang A4 nối tiếp nhau */}
      {loading ? (
        <div className="no-print bg-white rounded-2xl p-12 text-center text-slate-500 text-sm w-full max-w-2xl">
          <i className="ph ph-spinner-gap animate-spin text-2xl text-teal-600 mb-2 block" />
          Đang gom Đề nghị thanh toán, Hóa đơn GTGT, Đơn đặt hàng & Phiếu nhập kho...
        </div>
      ) : (
        <div className="space-y-6 print:space-y-0">
          {includeDntt && (
            <div className="pkg-page-break shadow-2xl print:shadow-none">
              <PaymentRequestPrintSheet request={request} companyLegal={companyLegal} />
            </div>
          )}

          {includeInvoices &&
            docs.gdtInvoices.map((inv) => (
              <div key={inv.id} className="pkg-page-break shadow-2xl print:shadow-none">
                <InvoiceA4Sheet inv={inv} companyLegal={companyLegal} />
              </div>
            ))}

          {includePO && docs.purchaseOrder && (
            <div className="pkg-page-break shadow-2xl print:shadow-none">
              <PurchaseOrderPrintSheet order={docs.purchaseOrder} companyLegal={companyLegal} />
            </div>
          )}

          {includePnk &&
            inventoryPis.map((pi) => {
              const matchedGdt = docs.gdtInvoices.find(
                (g) => String(g.linked_purchase_invoice_id) === String(pi.id) || String(g.invoice_no) === String(pi.invoice_no)
              );
              return (
                <div key={pi.id} className="pkg-page-break shadow-2xl print:shadow-none">
                  <WarehouseReceipt01VTSheet pi={pi} gdtInv={matchedGdt} companyLegal={companyLegal} />
                </div>
              );
            })}

          {includeAttachments && (hasImageAttach || hasProofAttach) && (
            <div className="pkg-page-break shadow-2xl print:shadow-none">
              <div className="legal-a4-doc bg-white text-black mx-auto space-y-5" style={A4_PAGE_STYLE}>
                <div className="border-b border-black pb-2">
                  <div className="font-bold uppercase text-[12pt]">
                    PHỤ LỤC CHỨNG TỪ & BẰNG CHỨNG PHÊ DUYỆT ĐÍNH KÈM — {request.request_code}
                  </div>
                </div>
                {hasImageAttach && (
                  <div className="break-inside-avoid">
                    <div className="font-bold text-[10.5pt] mb-2">1. Chứng từ đính kèm ({request.attachment_name || 'Tệp gốc'}):</div>
                    <img src={docs.attachmentUrl} alt="Chứng từ đính kèm" className="max-w-full max-h-[200mm] border border-slate-300 object-contain mx-auto" />
                  </div>
                )}
                {hasProofAttach && (
                  <div className="break-inside-avoid">
                    <div className="font-bold text-[10.5pt] mb-2">
                      2. Bằng chứng duyệt ({request.approval_channel === 'ZALO_APPROVED' ? 'Duyệt qua Zalo' : 'Bản ký giấy Giám đốc'}):
                    </div>
                    <img src={docs.approvalProofUrl} alt="Bằng chứng duyệt" className="max-w-full max-h-[200mm] border border-slate-300 object-contain mx-auto" />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return createPortal(modalContent, document.body);
}
