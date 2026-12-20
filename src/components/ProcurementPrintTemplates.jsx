import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toPng } from 'html-to-image';
import BrandLogo from './BrandLogo';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';
import { getDirectorSealSignedUrl, DEFAULT_FRANCHISE_SUPPLIER } from '../services/fuelProcurementService';
import { Button } from './ui/IndustrialUI';

const formatNum = (val) => Math.round(Number(val || 0)).toLocaleString('en-US');
const formatVndVi = (val) => Math.round(Number(val || 0)).toLocaleString('vi-VN');

function parseDateParts(isoDate) {
  const s = String(isoDate || '').slice(0, 10);
  const parts = s.split('-');
  if (parts.length === 3) {
    return { yyyy: parts[0], mm: parts[1], dd: parts[2] };
  }
  const now = new Date();
  return {
    yyyy: String(now.getFullYear()),
    mm: String(now.getMonth() + 1).padStart(2, '0'),
    dd: String(now.getDate()).padStart(2, '0'),
  };
}

function toWordsCap(amount) {
  const num = Math.round(Number(amount || 0));
  if (num <= 0) return 'Không đồng.';
  const txt = numberToVietnameseWords(num, 'đồng chẵn.');
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

const A4_SHEET_STYLE = {
  fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
  fontSize: '12pt',
  lineHeight: '1.42',
  color: '#000000',
  width: '210mm',
  minHeight: '296mm',
  padding: '15mm 15mm 15mm 20mm',
  boxSizing: 'border-box',
  backgroundColor: '#ffffff',
};

// =============================================================================
// 1. MẪU A4: ĐƠN ĐẶT HÀNG (CHUẨN NĐ 30/2020 & BẢN GỐC HÀ SƠN PETRO -> PETROLIMEX)
// =============================================================================
export function PurchaseOrderPrintSheet({ order, companyLegal, showDirectorSeal = false, directorSealUrl = '' }) {
  const orderDate = parseDateParts(order?.order_date);
  const deliveryDate = parseDateParts(order?.delivery_date || order?.order_date);
  const items = Array.isArray(order?.items) ? order.items : [];
  const totalAmount =
    Number(order?.total_amount || 0) ||
    items.reduce(
      (s, it) => s + Math.round(Number(it.line_total || Number(it.quantity_liters || 0) * Number(it.unit_price || 0))),
      0
    );

  const shortCompanyName =
    String(companyLegal?.shortName || '').trim() ||
    String(companyLegal?.companyName || 'CTY TNHH HÀ SƠN PETRO')
      .replace(/^CÔNG TY/i, 'CTY')
      .toUpperCase();
  const fullCompanyName = companyLegal?.companyName || 'Công ty TNHH Hà Sơn Petro';
  const directorName = companyLegal?.signatories?.director || '';
  const supplierName = String(order?.supplier_name || DEFAULT_FRANCHISE_SUPPLIER).toUpperCase();

  return (
    <div className="legal-a4-doc bg-white text-black mx-auto" style={A4_SHEET_STYLE}>
      {/* QUỐC HIỆU & TÊN ĐƠN VỊ CHUẨN NGHỊ ĐỊNH 30/2020/NĐ-CP — GIẤY TRẮNG MỰC ĐEN + LOGO */}
      <div className="flex justify-between items-start gap-4 break-inside-avoid">
        <div className="flex-1 min-w-0 text-center pr-2 flex flex-col items-center">
          <BrandLogo size="sm" hideIfEmpty className="mb-1 h-7 print:h-7 w-auto object-contain" />
          <div className="font-bold uppercase text-[11pt] leading-[1.3]">{shortCompanyName}</div>
          <div className="w-36 border-b border-black mx-auto mt-1 mb-2" />
          <div className="text-[11pt] text-center">
            Số:{' '}
            <span className="font-bold text-black">
              {order?.order_no || `01-${orderDate.dd}.${orderDate.mm}/${orderDate.yyyy}/ĐĐH`}
            </span>
          </div>
        </div>
        <div className="shrink-0 text-center" style={{ minWidth: '82mm' }}>
          <div className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</div>
          <div className="italic text-[11pt] mt-2 whitespace-nowrap">
            TP. Hồ Chí Minh, ngày{' '}
            <span className="font-bold not-italic text-black">{orderDate.dd}</span> tháng{' '}
            <span className="font-bold not-italic text-black">{orderDate.mm}</span> năm{' '}
            {orderDate.yyyy}
          </div>
        </div>
      </div>

      {/* TIÊU ĐỀ */}
      <div className="text-center mt-7 mb-5">
        <h1 className="text-[16pt] font-bold uppercase leading-tight">ĐƠN ĐẶT HÀNG</h1>
      </div>

      {/* KÍNH GỬI */}
      <div className="flex items-baseline gap-4 mb-4 pl-4">
        <span className="text-[12pt] whitespace-nowrap">Kính gửi:</span>
        <span className="text-[12pt] font-bold uppercase flex-1 text-center pr-4">{supplierName}</span>
      </div>

      {/* 6 MỤC THÔNG TIN CHUẨN */}
      <div className="text-[12pt]">
        <p className="mb-1.5 text-justify">
          <span className="font-bold">{fullCompanyName}</span> xin gửi đến Quý công ty đơn đặt hàng như sau:
        </p>
        <table className="w-full border-collapse">
          <tbody>
            <tr>
              <td className="w-7 py-0.5 align-top">1.</td>
              <td className="w-52 py-0.5 align-top whitespace-nowrap">Kho nhận:</td>
              <td className="py-0.5 align-top font-bold text-black">
                {order?.depot_name || 'Kho Petrolimex NB'}
              </td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">2.</td>
              <td className="py-0.5 align-top whitespace-nowrap">Phương tiện nhận hàng:</td>
              <td className="py-0.5 align-top">{order?.vehicle_info || 'Thông báo khi nhận hàng'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">3.</td>
              <td className="py-0.5 align-top whitespace-nowrap">Người nhận hàng:</td>
              <td className="py-0.5 align-top">{order?.receiver_info || 'Thông báo khi nhận hàng'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">4.</td>
              <td className="py-0.5 align-top whitespace-nowrap">Thời gian nhận hàng:</td>
              <td className="py-0.5 align-top font-bold text-black">
                Ngày {deliveryDate.dd}/{deliveryDate.mm}/{deliveryDate.yyyy}
              </td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">5.</td>
              <td className="py-0.5 align-top whitespace-nowrap">Thời gian thanh toán:</td>
              <td className="py-0.5 align-top">{order?.payment_terms || 'Theo thỏa thuận giữa hai bên'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">6.</td>
              <td colSpan={2} className="py-0.5 align-top">
                Theo số lượng cụ thể như sau:
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* BẢNG 6 CỘT CHI TIẾT SỐ LƯỢNG & CK */}
      <table className="legal-table border border-black mt-3 text-[11pt]">
        <thead>
          <tr>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center w-[31%]">
              Mặt hàng
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center w-[8%]">
              ĐVT
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center w-[15%]">
              Số lượng
              <br />
              đăng ký
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center w-[14%]">
              Đơn giá
              <br />
              (VNĐ)
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center w-[20%]">
              Thành tiền
              <br />
              (VNĐ)
            </th>
            <th className="border border-black px-2 py-1 text-center w-[12%]">Ghi chú</th>
          </tr>
          <tr>
            <th className="border border-black px-2 py-1 text-center">CK</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, idx) => {
            const qty = Math.round(Number(it.quantity_liters || 0));
            const price = Math.round(Number(it.unit_price || 0));
            const lineTotal = Math.round(Number(it.line_total || qty * price));
            const ck = Math.round(Number(it.discount_per_liter || 0));
            return (
              <tr key={`${it.item_code || idx}-${idx}`}>
                <td className="border border-black px-2.5 py-2 text-left">{it.item_name || it.item_code}</td>
                <td className="border border-black px-2 py-2 text-center">{it.unit || 'Lít'}</td>
                <td className="border border-black px-2.5 py-2 legal-num">{formatNum(qty)}</td>
                <td className="border border-black px-2.5 py-2 legal-num">{formatNum(price)}</td>
                <td className="border border-black px-2.5 py-2 legal-num">{formatNum(lineTotal)}</td>
                <td className="border border-black px-2.5 py-2 legal-num">{ck > 0 ? formatNum(ck) : ''}</td>
              </tr>
            );
          })}
          <tr>
            <td colSpan={4} className="border border-black px-2.5 py-2 text-center font-bold uppercase">
              Tổng cộng
            </td>
            <td className="border border-black px-2.5 py-2 legal-num font-bold">{formatNum(totalAmount)}</td>
            <td className="border border-black px-2 py-2" />
          </tr>
        </tbody>
      </table>

      {/* BẰNG CHỮ */}
      <p className="mt-3 text-[11.5pt]">
        <i>Bằng chữ:</i> <b className="italic">{toWordsCap(totalAmount)}</b>
      </p>

      {/* XÁC NHẬN 2 BÊN */}
      <div className="signature-block grid grid-cols-2 gap-8 mt-9 text-center">
        <div>
          <div className="text-[11.5pt]">Xác nhận của</div>
          <div className="font-bold uppercase text-[11pt] mt-0.5 leading-snug">{supplierName}</div>
          <div className="italic text-[10pt] mt-0.5">(Đại diện công ty ký tên và đóng dấu)</div>
          <div className="h-28" />
        </div>
        <div>
          <div className="text-[11.5pt]">Xác nhận của</div>
          <div className="font-bold uppercase text-[11pt] mt-0.5 leading-snug">{shortCompanyName}</div>
          <div className="italic text-[10pt] mt-0.5">(Đại diện công ty ký tên và đóng dấu)</div>
          <div className="h-28 flex items-center justify-center relative my-1">
            {showDirectorSeal && directorSealUrl ? (
              <img
                src={directorSealUrl}
                alt="Con dấu & Chữ ký Giám đốc"
                className="max-h-28 max-w-[230px] object-contain select-none"
                crossOrigin="anonymous"
              />
            ) : null}
          </div>
          {directorName && !showDirectorSeal && <div className="font-bold text-[11.5pt] mt-1">{directorName}</div>}
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 2. MẪU A4: GIẤY ĐỀ XUẤT MUA HÀNG (ĐXMH CHUẨN HÀNH CHÍNH NĐ 30/2020/NĐ-CP)
// =============================================================================
export function PurchaseRequisitionPrintSheet({ requisition, companyLegal, stationName = '' }) {
  const reqDate = parseDateParts(requisition?.requisition_date);
  const delivDate = parseDateParts(requisition?.expected_delivery_date || requisition?.requisition_date);
  const items = Array.isArray(requisition?.items) ? requisition.items : [];
  const totalLiters = items.reduce((s, it) => s + Number(it.quantity_liters || 0), 0);
  const totalAmount =
    Number(requisition?.total_amount || 0) || items.reduce((s, it) => s + Number(it.line_total || 0), 0);

  return (
    <div className="legal-a4-doc bg-white text-black mx-auto" style={A4_SHEET_STYLE}>
      {/* HEADER 2 CỘT CHUẨN NĐ 30/2020/NĐ-CP */}
      <div className="flex justify-between items-start gap-4 border-b border-black pb-3 break-inside-avoid">
        <div className="flex-1 min-w-0 text-left pr-2 flex flex-col items-start">
          <BrandLogo size="sm" hideIfEmpty className="mb-1 h-7 print:h-7 w-auto object-contain" />
          <div className="font-bold uppercase text-[11pt] leading-[1.3]">
            {companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
          </div>
          {companyLegal?.taxCode && (
            <div className="text-[9.5pt] leading-[1.35] mt-0.5">
              Mã số thuế: <b>{companyLegal.taxCode}</b>
            </div>
          )}
          <div className="text-[9.5pt] leading-[1.35] mt-0.5">
            Địa chỉ: {companyLegal?.address || 'TP. Hồ Chí Minh'}
          </div>
          <div className="text-[10pt] mt-1">
            Số: <b>{requisition?.requisition_no || 'ĐXMH'}</b>
          </div>
        </div>

        <div className="shrink-0 text-center" style={{ minWidth: '82mm' }}>
          <div className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</div>
          <div className="italic text-[10pt] mt-2 whitespace-nowrap">
            TP. Hồ Chí Minh, ngày {reqDate.dd} tháng {reqDate.mm} năm {reqDate.yyyy}
          </div>
        </div>
      </div>

      {/* TIÊU ĐỀ */}
      <div className="text-center mt-5 mb-4">
        <h1 className="text-[15.5pt] font-bold uppercase leading-tight">GIẤY ĐỀ XUẤT MUA HÀNG</h1>
        <div className="italic text-[11pt] mt-0.5">
          (V/v nhập bổ sung hàng hóa xăng dầu phục vụ kinh doanh)
        </div>
      </div>

      {/* KHỐI THÔNG TIN CĂN THẲNG HÀNG KHÔNG VỠ DÒNG */}
      <table className="w-full border-collapse text-[11.5pt] mb-4">
        <tbody>
          <tr>
            <td className="w-[30%] py-1 align-top font-bold whitespace-nowrap">Kính gửi:</td>
            <td className="py-1 align-top">
              Ban Giám Đốc {companyLegal?.companyName || 'Công ty TNHH Hà Sơn Petro'}
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Người đề xuất:</td>
            <td className="py-1 align-top">{requisition?.created_by_name || 'Phòng Kinh doanh'}</td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Đơn vị / Cửa hàng nhận:</td>
            <td className="py-1 align-top">{stationName || 'Toàn hệ thống / Kho trạm'}</td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Nhà cung cấp đầu mối:</td>
            <td className="py-1 align-top font-bold uppercase">
              {requisition?.supplier_name || DEFAULT_FRANCHISE_SUPPLIER}
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Kho xuất / Ngày dự kiến:</td>
            <td className="py-1 align-top">
              {requisition?.depot_name || 'Kho Petrolimex NB'} — Ngày nhận dự kiến:{' '}
              <b>
                {delivDate.dd}/{delivDate.mm}/{delivDate.yyyy}
              </b>
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Lý do / Căn cứ đề xuất:</td>
            <td className="py-1 align-top text-justify">
              {requisition?.reason || 'Nhập bổ sung tồn bồn phục vụ kinh doanh tại cửa hàng'}
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Trạng thái phê duyệt:</td>
            <td className="py-1 align-top">
              {requisition?.status === 'APPROVED' || requisition?.status === 'CONVERTED'
                ? `Đã phê duyệt (${requisition?.approved_by_name || 'Giám đốc'})`
                : requisition?.status === 'REJECTED'
                  ? 'Không phê duyệt'
                  : 'Trình Ban Giám Đốc phê duyệt'}
            </td>
          </tr>
        </tbody>
      </table>

      {/* BẢNG CHI TIẾT HÀNG HÓA */}
      <table className="legal-table border border-black text-[10.5pt]">
        <thead>
          <tr>
            <th className="border border-black px-1.5 py-2 text-center w-[6%]">STT</th>
            <th className="border border-black px-2 py-2 text-center w-[28%]">Mặt hàng xăng dầu</th>
            <th className="border border-black px-1.5 py-2 text-center w-[7%]">ĐVT</th>
            <th className="border border-black px-1.5 py-2 text-center w-[12%]">Số lượng</th>
            <th className="border border-black px-1.5 py-2 text-center w-[12%]">Giá bán lẻ</th>
            <th className="border border-black px-1.5 py-2 text-center w-[9%]">CK (đ/l)</th>
            <th className="border border-black px-1.5 py-2 text-center w-[11%]">Đơn giá</th>
            <th className="border border-black px-2 py-2 text-center w-[15%]">Thành tiền (VNĐ)</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, idx) => (
            <tr key={`${it.item_code || idx}-${idx}`}>
              <td className="border border-black px-1.5 py-1.5 text-center">{idx + 1}</td>
              <td className="border border-black px-2 py-1.5 text-left">{it.item_name || it.item_code}</td>
              <td className="border border-black px-1.5 py-1.5 text-center">{it.unit || 'Lít'}</td>
              <td className="border border-black px-1.5 py-1.5 legal-num">{formatVndVi(it.quantity_liters)}</td>
              <td className="border border-black px-1.5 py-1.5 legal-num">
                {Number(it.retail_price || 0) > 0 ? formatVndVi(it.retail_price) : '—'}
              </td>
              <td className="border border-black px-1.5 py-1.5 legal-num">
                {Number(it.discount_per_liter || 0) > 0 ? formatVndVi(it.discount_per_liter) : '0'}
              </td>
              <td className="border border-black px-1.5 py-1.5 legal-num">{formatVndVi(it.unit_price)}</td>
              <td className="border border-black px-2 py-1.5 legal-num font-bold">{formatVndVi(it.line_total)}</td>
            </tr>
          ))}
          <tr className="font-bold">
            <td colSpan={3} className="border border-black px-2 py-2 text-center uppercase">
              Tổng cộng
            </td>
            <td className="border border-black px-1.5 py-2 legal-num">{formatVndVi(totalLiters)}</td>
            <td colSpan={3} className="border border-black px-2 py-2" />
            <td className="border border-black px-2 py-2 legal-num">{formatVndVi(totalAmount)}</td>
          </tr>
        </tbody>
      </table>

      <p className="mt-3 text-[11.5pt]">
        <i>Tổng số tiền viết bằng chữ:</i> <b className="italic">{toWordsCap(totalAmount)}</b>
      </p>

      {/* 3 CHỮ KÝ CHUẨN */}
      <div className="signature-block grid grid-cols-3 gap-6 mt-10 text-center text-[11pt]">
        <div>
          <div className="font-bold uppercase">Người đề xuất</div>
          <div className="italic text-[10pt]">(Ký, ghi rõ họ tên)</div>
          <div className="h-24" />
          <div className="font-bold">{requisition?.created_by_name || ''}</div>
        </div>
        <div>
          <div className="font-bold uppercase">Kế toán trưởng</div>
          <div className="italic text-[10pt]">(Ký, ghi rõ họ tên)</div>
          <div className="h-24" />
          <div className="font-bold">{companyLegal?.signatories?.chiefAccountant || ''}</div>
        </div>
        <div>
          <div className="font-bold uppercase">Giám đốc phê duyệt</div>
          <div className="italic text-[10pt]">(Ký, họ tên, đóng dấu)</div>
          <div className="h-24" />
          <div className="font-bold">{requisition?.approved_by_name || companyLegal?.signatories?.director || ''}</div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 3. MẪU A4: GIẤY ĐỀ NGHỊ THANH TOÁN (MẪU SỐ 05-TT — THÔNG TƯ 99/2025/TT-BTC)
// =============================================================================
export function PaymentRequestPrintSheet({ request, companyLegal }) {
  const createdDate = parseDateParts(request?.created_at || request?.due_date);
  const dueDate = request?.due_date ? parseDateParts(request.due_date) : null;
  const lineItems = Array.isArray(request?.payment_line_items) ? request.payment_line_items : [];
  const linkedInvoices = Array.isArray(request?.linked_invoice_ids) ? request.linked_invoice_ids : [];
  const totalAmount = Math.round(Number(request?.amount || 0));

  const basisLabel = request?.purchase_order_no
    ? `Đơn đặt hàng số ${request.purchase_order_no}`
    : linkedInvoices.length > 0
      ? `Hóa đơn GTGT số: ${linkedInvoices.map((inv) => inv.invoice_no || inv).join(', ')}`
      : request?.title || 'Chứng từ đề nghị thanh toán đính kèm';

  const paymentMethodLabel =
    request?.payment_method === 'CASH' ? 'Tiền mặt (Phiếu chi)' : 'Chuyển khoản ngân hàng (Ủy nhiệm chi)';
  const dueDateLabel = dueDate ? `${dueDate.dd}/${dueDate.mm}/${dueDate.yyyy}` : 'Thanh toán trong ngày';

  return (
    <div className="legal-a4-doc bg-white text-black mx-auto" style={A4_SHEET_STYLE}>
      {/* HEADER 2 CỘT CHUẨN NGHỊ ĐỊNH 30/2020 & MẪU SỐ 05-TT (TT 99/2025/TT-BTC) */}
      <div className="flex justify-between items-start gap-4 border-b border-black pb-3 break-inside-avoid">
        <div className="flex-1 min-w-0 text-left pr-2 flex flex-col items-start">
          <BrandLogo size="sm" hideIfEmpty className="mb-1 h-7 print:h-7 w-auto object-contain" />
          <div className="font-bold uppercase text-[11pt] leading-[1.3]">
            {companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
          </div>
          {companyLegal?.taxCode && (
            <div className="text-[9.5pt] leading-[1.35] mt-0.5">
              Mã số thuế: <b>{companyLegal.taxCode}</b>
            </div>
          )}
          <div className="text-[9.5pt] leading-[1.35] mt-0.5">
            Địa chỉ: {companyLegal?.address || 'TP. Hồ Chí Minh'}
          </div>
          <div className="text-[10pt] mt-1">
            Số: <b>{request?.request_code || 'DNTT'}</b>
          </div>
        </div>

        <div className="shrink-0 text-center" style={{ minWidth: '82mm' }}>
          <div className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</div>
          <div className="font-bold text-[10pt] mt-1.5">Mẫu số 05 - TT</div>
          <div className="italic text-[8.5pt] leading-tight">
            (Ban hành kèm theo Thông tư số 99/2025/TT-BTC
            <br />
            ngày 27/10/2025 của Bộ trưởng Bộ Tài chính)
          </div>
        </div>
      </div>

      {/* TIÊU ĐỀ VĂN BẢN */}
      <div className="text-center mt-5 mb-4">
        <h1 className="text-[16pt] font-bold uppercase leading-tight">GIẤY ĐỀ NGHỊ THANH TOÁN</h1>
        <div className="italic text-[11pt] mt-1">
          Ngày {createdDate.dd} tháng {createdDate.mm} năm {createdDate.yyyy}
        </div>
      </div>

      {/* KHỐI THÔNG TIN ĐỀ NGHỊ (BẢNG CĂN THẲNG LỀ, KHÔNG GÃY TỪ LẺ) */}
      <table className="w-full border-collapse text-[11.5pt] mb-3.5">
        <tbody>
          <tr>
            <td className="w-[28%] py-1 align-top font-bold whitespace-nowrap">Kính gửi:</td>
            <td className="py-1 align-top">Ban Giám Đốc và Phòng Kế toán – Tài chính</td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Họ và tên người đề nghị:</td>
            <td className="py-1 align-top">
              <b>{request?.requester_name || 'Phòng Kinh doanh'}</b>
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Bộ phận / Cửa hàng:</td>
            <td className="py-1 align-top">{request?.station_name || 'Văn phòng Công ty'}</td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Hình thức thanh toán:</td>
            <td className="py-1 align-top">
              {paymentMethodLabel}
              <span className="ml-6">
                <b>Hạn thanh toán:</b> {dueDateLabel}
              </span>
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Nội dung thanh toán:</td>
            <td className="py-1 align-top text-justify">
              {request?.reason || request?.title || 'Thanh toán tiền hàng hóa, dịch vụ theo chứng từ đính kèm'}
            </td>
          </tr>
          <tr>
            <td className="py-1 align-top font-bold whitespace-nowrap">Căn cứ chứng từ kèm theo:</td>
            <td className="py-1 align-top">{basisLabel}</td>
          </tr>
        </tbody>
      </table>

      {/* KHỐI THÔNG TIN ĐƠN VỊ THỤ HƯỞNG */}
      <div className="border border-black px-3.5 py-2.5 mb-4 break-inside-avoid bg-white">
        <div className="font-bold uppercase text-[10.5pt] border-b border-black pb-1 mb-1.5">
          Thông tin đơn vị thụ hưởng
        </div>
        <table className="w-full border-collapse text-[11pt]">
          <tbody>
            <tr>
              <td className="w-[30%] py-0.5 align-top font-bold whitespace-nowrap">Đơn vị / Cá nhân nhận tiền:</td>
              <td className="py-0.5 align-top font-bold uppercase">{request?.beneficiary_info || 'Theo chứng từ đính kèm'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top font-bold whitespace-nowrap">Số tài khoản thụ hưởng:</td>
              <td className="py-0.5 align-top">
                <b>{request?.beneficiary_bank_account || 'Theo hợp đồng / Hóa đơn đính kèm'}</b>
                {request?.beneficiary_bank_name ? (
                  <span className="ml-4">
                    <b>Tại Ngân hàng:</b> {request.beneficiary_bank_name}
                  </span>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* BẢNG KÊ CHI TIẾT THANH TOÁN */}
      <table className="legal-table border border-black text-[11pt]">
        <thead>
          <tr>
            <th className="border border-black px-2 py-2 text-center w-[7%]">STT</th>
            <th className="border border-black px-2.5 py-2 text-center w-[45%]">
              Diễn giải chi tiết / Chứng từ / Mặt hàng
            </th>
            <th className="border border-black px-2 py-2 text-center w-[26%] whitespace-nowrap">
              Số lượng / Đơn giá
            </th>
            <th className="border border-black px-2.5 py-2 text-center w-[22%] whitespace-nowrap">
              Số tiền (VNĐ)
            </th>
          </tr>
        </thead>
        <tbody>
          {lineItems.length > 0 ? (
            lineItems.map((ln, idx) => (
              <tr key={idx}>
                <td className="border border-black px-2 py-2 text-center">{idx + 1}</td>
                <td className="border border-black px-2.5 py-2 text-left">
                  {ln.label || ln.item_name || ln.description}
                </td>
                <td className="border border-black px-2 py-2 text-right tabular-nums whitespace-nowrap">
                  {ln.meta ||
                    (ln.quantity_liters
                      ? `${formatVndVi(ln.quantity_liters)} lít × ${formatVndVi(ln.unit_price)}`
                      : '—')}
                </td>
                <td className="border border-black px-2.5 py-2 legal-num font-bold">
                  {formatVndVi(ln.amount ?? ln.line_total)}
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td className="border border-black px-2 py-2 text-center">1</td>
              <td className="border border-black px-2.5 py-2 text-left">{request?.title || request?.reason}</td>
              <td className="border border-black px-2 py-2 text-center whitespace-nowrap">01 bộ chứng từ</td>
              <td className="border border-black px-2.5 py-2 legal-num font-bold">{formatVndVi(totalAmount)}</td>
            </tr>
          )}
          <tr className="font-bold">
            <td colSpan={3} className="border border-black px-2.5 py-2 text-center uppercase">
              Tổng cộng số tiền đề nghị thanh toán
            </td>
            <td className="border border-black px-2.5 py-2 legal-num text-[11.5pt]">{formatVndVi(totalAmount)}</td>
          </tr>
        </tbody>
      </table>

      <p className="mt-3 text-[11.5pt]">
        <i>Số tiền viết bằng chữ:</i> <b className="italic">{toWordsCap(totalAmount)}</b>
      </p>

      {/* 4 CHỮ KÝ CHUẨN KIỂM SOÁT CHI TT99 */}
      <div className="signature-block mt-8 pt-2">
        <div className="text-right italic text-[10.5pt] mb-3">
          TP. Hồ Chí Minh, ngày {createdDate.dd} tháng {createdDate.mm} năm {createdDate.yyyy}
        </div>
        <div className="grid grid-cols-4 gap-3 text-center text-[10.5pt]">
          <div>
            <div className="font-bold uppercase">Người đề nghị</div>
            <div className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</div>
            <div className="h-24" />
            <div className="font-bold">{request?.requester_name || ''}</div>
          </div>
          <div>
            <div className="font-bold uppercase">Trưởng bộ phận</div>
            <div className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</div>
            <div className="h-24" />
          </div>
          <div>
            <div className="font-bold uppercase">Kế toán trưởng</div>
            <div className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</div>
            <div className="h-24" />
            <div className="font-bold">{companyLegal?.signatories?.chiefAccountant || ''}</div>
          </div>
          <div>
            <div className="font-bold uppercase">Giám đốc duyệt chi</div>
            <div className="italic text-[9.5pt]">(Ký, họ tên, đóng dấu)</div>
            <div className="h-24" />
            <div className="font-bold">{companyLegal?.signatories?.director || ''}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 4. MODAL XEM TRƯỚC, IN A4 (PORTAL CÔ LẬP 100%), XUẤT PNG ZALO & CON DẤU GĐ
// =============================================================================
export default function ProcurementPrintModal({
  docType, // 'ORDER' | 'REQUISITION' | 'PAYMENT_REQUEST'
  record,
  companyLegal,
  stationName = '',
  onClose,
}) {
  const sheetRef = useRef(null);
  const [showDirectorSeal, setShowDirectorSeal] = useState(false);
  const [directorSealUrl, setDirectorSealUrl] = useState('');
  const [loadingSeal, setLoadingSeal] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);

  const sealPath = companyLegal?.directorSealPath || companyLegal?.director_seal_path || '';

  useEffect(() => {
    let cancelled = false;
    if (!showDirectorSeal || !sealPath) {
      setDirectorSealUrl('');
      return undefined;
    }
    setLoadingSeal(true);
    getDirectorSealSignedUrl(sealPath, 300)
      .then((res) => {
        if (!cancelled) setDirectorSealUrl(res?.signedUrl || '');
      })
      .finally(() => {
        if (!cancelled) setLoadingSeal(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showDirectorSeal, sealPath]);

  if (!record || typeof document === 'undefined') return null;

  const titleLabel =
    docType === 'ORDER'
      ? `Đơn đặt hàng — ${record.order_no || ''}`
      : docType === 'REQUISITION'
        ? `Đề xuất mua hàng — ${record.requisition_no || ''}`
        : `Đề nghị thanh toán — ${record.request_code || ''}`;

  const handleExportPng = async () => {
    if (!sheetRef.current || exportingPng) return;
    setExportingPng(true);
    try {
      const dataUrl = await toPng(sheetRef.current, {
        pixelRatio: 2.4,
        backgroundColor: '#ffffff',
        cacheBust: true,
      });
      const safeCode = String(record.order_no || record.requisition_no || record.request_code || 'chung_tu').replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      const link = document.createElement('a');
      link.download = `${safeCode}.png`;
      link.href = dataUrl;
      link.click();
    } finally {
      setExportingPng(false);
    }
  };

  const modalContent = (
    <div
      id="procurement-a4-print-portal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      className="fixed inset-0 z-[200] bg-slate-900/60 flex flex-col items-center justify-start overflow-y-auto p-4 print:static print:inset-auto print:bg-white print:p-0 print:block"
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 0; }
          body > *:not(#procurement-a4-print-portal) { display: none !important; }
          #procurement-a4-print-portal {
            position: static !important;
            display: block !important;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: visible !important;
          }
          #procurement-a4-print-root {
            width: 210mm !important;
            margin: 0 !important;
            box-shadow: none !important;
            border: none !important;
          }
        }
      `}</style>

      {/* Thanh công cụ in (ẩn khi print — luôn shrink-0 + sticky) */}
      <div className="shrink-0 sticky top-0 z-20 w-full max-w-[210mm] bg-white rounded-[var(--radius-md)] border border-slate-200 shadow-md px-4 py-2.5 mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="text-xs font-bold text-slate-900 truncate">{titleLabel}</div>
        <div className="flex flex-wrap items-center gap-2">
          {docType === 'ORDER' && (
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 px-2.5 py-1 rounded border border-slate-200 bg-slate-50 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showDirectorSeal}
                disabled={!sealPath}
                onChange={(e) => setShowDirectorSeal(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-teal-700"
              />
              <span>
                {loadingSeal
                  ? 'Đang tải dấu...'
                  : sealPath
                    ? 'Chèn con dấu & chữ ký GĐ'
                    : 'Chưa tải ảnh dấu (Cài đặt)'}
              </span>
            </label>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={exportingPng ? 'ph-spinner' : 'ph-image'}
            disabled={exportingPng}
            onClick={handleExportPng}
          >
            {exportingPng ? 'Đang xuất...' : 'Tải ảnh PNG (Zalo)'}
          </Button>
          <Button type="button" variant="primary" size="sm" icon="ph-printer" onClick={() => window.print()}>
            In A4 / PDF
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Đóng
          </Button>
        </div>
      </div>

      {/* Tờ A4 chuẩn NĐ 30/2020 & TT99/2025 */}
      <div
        id="procurement-a4-print-root"
        ref={sheetRef}
        className="shrink-0 border border-slate-300 shadow-sm print:border-none print:shadow-none"
      >
        {docType === 'ORDER' && (
          <PurchaseOrderPrintSheet
            order={record}
            companyLegal={companyLegal}
            showDirectorSeal={showDirectorSeal}
            directorSealUrl={directorSealUrl}
          />
        )}
        {docType === 'REQUISITION' && (
          <PurchaseRequisitionPrintSheet
            requisition={record}
            companyLegal={companyLegal}
            stationName={stationName}
          />
        )}
        {docType === 'PAYMENT_REQUEST' && (
          <PaymentRequestPrintSheet request={record} companyLegal={companyLegal} />
        )}
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
