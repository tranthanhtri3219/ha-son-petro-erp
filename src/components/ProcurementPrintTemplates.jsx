import React, { useEffect, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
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

// =============================================================================
// 1. MẪU A4: ĐƠN ĐẶT HÀNG (KHỚP 100% BẢN PDF HÀ SƠN PETRO -> PETROLIMEX SÀI GÒN)
// =============================================================================
export function PurchaseOrderPrintSheet({ order, companyLegal, showDirectorSeal = false, directorSealUrl = '' }) {
  const orderDate = parseDateParts(order?.order_date);
  const deliveryDate = parseDateParts(order?.delivery_date || order?.order_date);
  const items = Array.isArray(order?.items) ? order.items : [];
  const totalAmount =
    Number(order?.total_amount || 0) ||
    items.reduce((s, it) => s + Math.round(Number(it.line_total || Number(it.quantity_liters || 0) * Number(it.unit_price || 0))), 0);

  const shortCompanyName =
    String(companyLegal?.shortName || '')
      .trim() ||
    String(companyLegal?.companyName || 'CTY TNHH HÀ SƠN PETRO')
      .replace(/^CÔNG TY/i, 'CTY')
      .toUpperCase();
  const fullCompanyName = companyLegal?.companyName || 'Công Ty TNHH Hà Sơn Petro';
  const directorName = companyLegal?.signatories?.director || '';
  const supplierName = String(order?.supplier_name || DEFAULT_FRANCHISE_SUPPLIER).toUpperCase();

  return (
    <div
      className="bg-white text-black mx-auto w-[210mm] min-h-[275mm] px-[18mm] py-[14mm] leading-relaxed"
      style={{ fontFamily: "'Times New Roman', Times, Georgia, serif", fontSize: '12.5pt' }}
    >
      {/* HEADER 2 CỘT */}
      <div className="grid grid-cols-12 gap-2 items-start">
        <div className="col-span-5 text-center">
          <div className="font-bold uppercase text-[12pt] tracking-tight">{shortCompanyName}</div>
          <div className="w-40 border-b border-black mx-auto mt-1 mb-2" />
          <div className="text-[11.5pt] text-left pl-1">
            Số:{' '}
            <span className="font-semibold text-[#991B1B]">
              {order?.order_no || `01-${orderDate.dd}.${orderDate.mm}/${orderDate.yyyy}/ĐĐH`}
            </span>
          </div>
        </div>
        <div className="col-span-7 text-center">
          <div className="font-bold uppercase text-[11.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="font-bold text-[12pt] underline underline-offset-4">Độc lập - Tự do - Hạnh phúc</div>
          <div className="italic text-[11.5pt] mt-2">
            Tp Hồ Chí Minh, ngày <span className="text-[#991B1B] font-semibold not-italic">{orderDate.dd}</span> tháng{' '}
            <span className="text-[#991B1B] font-semibold not-italic">{orderDate.mm}</span> năm {orderDate.yyyy}
          </div>
        </div>
      </div>

      {/* TIÊU ĐỀ */}
      <div className="text-center mt-6 mb-5">
        <h1 className="text-[16pt] font-bold uppercase tracking-wide">ĐƠN ĐẶT HÀNG</h1>
      </div>

      {/* KÍNH GỬI */}
      <div className="flex items-baseline gap-6 mb-4 pl-6">
        <span className="text-[12pt] whitespace-nowrap">Kính gửi:</span>
        <span className="text-[12.5pt] font-bold uppercase flex-1 text-center pr-6">{supplierName}</span>
      </div>

      {/* 6 MỤC THÔNG TIN CHUẨN */}
      <div className="space-y-1 text-[12pt]">
        <p>
          <span className="font-bold">{fullCompanyName}</span> xin gửi đến Quý công ty đơn đặt hàng như sau:
        </p>
        <table className="w-full border-collapse mt-1">
          <tbody>
            <tr>
              <td className="w-8 py-0.5 align-top">1</td>
              <td className="w-56 py-0.5 align-top">Kho nhận</td>
              <td className="py-0.5 align-top font-semibold text-[#991B1B]">
                {order?.depot_name || 'Kho Petrolimex NB'}
              </td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">2</td>
              <td className="py-0.5 align-top">Phương tiện nhận hàng</td>
              <td className="py-0.5 align-top">{order?.vehicle_info || 'Thông báo khi nhận hàng'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">3</td>
              <td className="py-0.5 align-top">Người nhận hàng</td>
              <td className="py-0.5 align-top">{order?.receiver_info || 'Thông báo khi nhận hàng'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">4</td>
              <td className="py-0.5 align-top">Thời gian nhận hàng</td>
              <td className="py-0.5 align-top font-semibold text-[#991B1B]">
                Ngày {deliveryDate.dd}-{deliveryDate.mm}-{deliveryDate.yyyy}
              </td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">5</td>
              <td className="py-0.5 align-top">Thời gian thanh toán:</td>
              <td className="py-0.5 align-top">{order?.payment_terms || 'Theo thỏa thuận giữa hai bên'}</td>
            </tr>
            <tr>
              <td className="py-0.5 align-top">6</td>
              <td colSpan={2} className="py-0.5 align-top">
                Theo số lượng cụ thể như sau:
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* BẢNG 6 CỘT CHI TIẾT SỐ LƯỢNG & CK */}
      <table className="w-full border-collapse border border-black mt-3 text-[11.5pt]">
        <thead>
          <tr>
            <th rowSpan={2} className="border border-black px-2.5 py-2 text-center font-bold w-[30%]">
              Mặt hàng
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center font-bold w-[9%]">
              ĐVT
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center font-bold w-[15%]">
              Số lượng
              <br />
              đăng ký
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center font-bold w-[14%]">
              Đơn giá
              <br />
              (VNĐ)
            </th>
            <th rowSpan={2} className="border border-black px-2 py-2 text-center font-bold w-[19%]">
              Thành tiền (VNĐ)
            </th>
            <th className="border border-black px-2 py-1 text-center font-bold w-[13%]">Ghi chú</th>
          </tr>
          <tr>
            <th className="border border-black px-2 py-1 text-center font-bold">CK</th>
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
                <td className="border border-black px-2.5 py-2 text-right tabular-nums">{formatNum(qty)}</td>
                <td className="border border-black px-2.5 py-2 text-right tabular-nums">{formatNum(price)}</td>
                <td className="border border-black px-2.5 py-2 text-right tabular-nums">{formatNum(lineTotal)}</td>
                <td className="border border-black px-2.5 py-2 text-right tabular-nums">{ck > 0 ? formatNum(ck) : ''}</td>
              </tr>
            );
          })}
          <tr>
            <td colSpan={4} className="border border-black px-2.5 py-2.5 text-center font-bold">
              Tổng cộng
            </td>
            <td className="border border-black px-2.5 py-2.5 text-right font-bold tabular-nums">
              {formatNum(totalAmount)}
            </td>
            <td className="border border-black px-2 py-2.5" />
          </tr>
        </tbody>
      </table>

      {/* BẰNG CHỮ */}
      <p className="mt-2.5 italic text-[11.5pt]">
        Bằng chữ: <span className="font-normal">{toWordsCap(totalAmount)}</span>
      </p>

      {/* XÁC NHẬN 2 BÊN */}
      <div className="grid grid-cols-2 gap-8 mt-8 text-center">
        <div>
          <div className="text-[11.5pt]">Xác nhận của</div>
          <div className="font-bold uppercase text-[11.5pt] mt-1 leading-snug">{supplierName}</div>
          <div className="italic text-[10pt] mt-0.5">(Đại diện công ty ký tên và đóng dấu)</div>
          <div className="h-28" />
        </div>
        <div>
          <div className="text-[11.5pt]">Xác nhận của</div>
          <div className="font-bold uppercase text-[11.5pt] mt-1 leading-snug">{shortCompanyName}</div>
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
          {directorName && !showDirectorSeal && (
            <div className="font-bold text-[12pt] mt-1">{directorName}</div>
          )}
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 2. MẪU A4: GIẤY ĐỀ XUẤT MUA HÀNG (ĐXMH CHUẨN NỘI BỘ CÔNG TY)
// =============================================================================
export function PurchaseRequisitionPrintSheet({ requisition, companyLegal, stationName = '' }) {
  const reqDate = parseDateParts(requisition?.requisition_date);
  const delivDate = parseDateParts(requisition?.expected_delivery_date || requisition?.requisition_date);
  const items = Array.isArray(requisition?.items) ? requisition.items : [];
  const totalLiters = items.reduce((s, it) => s + Number(it.quantity_liters || 0), 0);
  const totalAmount =
    Number(requisition?.total_amount || 0) || items.reduce((s, it) => s + Number(it.line_total || 0), 0);

  return (
    <div
      className="bg-white text-black mx-auto w-[210mm] min-h-[275mm] px-[18mm] py-[14mm] leading-relaxed"
      style={{ fontFamily: "'Times New Roman', Times, Georgia, serif", fontSize: '12pt' }}
    >
      <div className="flex justify-between items-start border-b border-black pb-3">
        <div className="max-w-[60%]">
          <div className="font-bold uppercase text-[11.5pt]">
            {companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
          </div>
          <div className="text-[10.5pt]">
            Địa chỉ: {companyLegal?.address || 'TP. Hồ Chí Minh'}
          </div>
          {companyLegal?.taxCode && (
            <div className="text-[10.5pt]">MST: {companyLegal.taxCode}</div>
          )}
        </div>
        <div className="text-right text-[10.5pt]">
          <div className="font-bold uppercase">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="font-bold underline underline-offset-2">Độc lập - Tự do - Hạnh phúc</div>
          <div className="italic mt-1">
            Số: <span className="not-italic font-bold">{requisition?.requisition_no || 'ĐXMH'}</span>
          </div>
        </div>
      </div>

      <div className="text-center my-5">
        <h1 className="text-[15.5pt] font-bold uppercase tracking-wide">GIẤY ĐỀ XUẤT MUA HÀNG</h1>
        <div className="italic text-[11pt] mt-0.5">
          Ngày {reqDate.dd} tháng {reqDate.mm} năm {reqDate.yyyy}
        </div>
      </div>

      <div className="space-y-1.5 text-[11.5pt] mb-4">
        <div>
          <b>Kính gửi:</b> Ban Giám Đốc {companyLegal?.companyName || 'Công ty TNHH Hà Sơn Petro'}
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1">
          <div>
            <b>Người đề xuất:</b> {requisition?.created_by_name || 'Phòng Kinh doanh'}
          </div>
          <div>
            <b>Cửa hàng / Bộ phận nhận:</b> {stationName || 'Toàn hệ thống / Kho trạm'}
          </div>
          <div>
            <b>Nhà cung cấp đầu mối:</b> {requisition?.supplier_name || DEFAULT_FRANCHISE_SUPPLIER}
          </div>
          <div>
            <b>Kho xuất hàng:</b> {requisition?.depot_name || 'Kho Petrolimex NB'}
          </div>
          <div>
            <b>Ngày dự kiến nhận hàng:</b> {delivDate.dd}/{delivDate.mm}/{delivDate.yyyy}
          </div>
          <div>
            <b>Trạng thái duyệt:</b>{' '}
            {requisition?.status === 'APPROVED' || requisition?.status === 'CONVERTED'
              ? `Đã duyệt (${requisition?.approved_by_name || 'Giám đốc'})`
              : requisition?.status === 'REJECTED'
                ? 'Đã từ chối'
                : 'Chờ phê duyệt'}
          </div>
        </div>
        <div>
          <b>Lý do / Căn cứ đề xuất:</b>{' '}
          {requisition?.reason || 'Nhập bổ sung tồn bồn phục vụ kinh doanh tại cửa hàng'}
        </div>
      </div>

      <table className="w-full border-collapse border border-black text-[11pt]">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-black px-2 py-2 text-center w-10">STT</th>
            <th className="border border-black px-2 py-2 text-left">Mặt hàng xăng dầu</th>
            <th className="border border-black px-2 py-2 text-center w-12">ĐVT</th>
            <th className="border border-black px-2 py-2 text-right w-24">Số lượng</th>
            <th className="border border-black px-2 py-2 text-right w-24">Giá bán lẻ</th>
            <th className="border border-black px-2 py-2 text-right w-20">CK (đ/l)</th>
            <th className="border border-black px-2 py-2 text-right w-24">Đơn giá mua</th>
            <th className="border border-black px-2 py-2 text-right w-32">Thành tiền (VNĐ)</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, idx) => (
            <tr key={`${it.item_code || idx}-${idx}`}>
              <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
              <td className="border border-black px-2 py-1.5">{it.item_name || it.item_code}</td>
              <td className="border border-black px-2 py-1.5 text-center">{it.unit || 'Lít'}</td>
              <td className="border border-black px-2 py-1.5 text-right tabular-nums">{formatVndVi(it.quantity_liters)}</td>
              <td className="border border-black px-2 py-1.5 text-right tabular-nums">
                {Number(it.retail_price || 0) > 0 ? formatVndVi(it.retail_price) : '—'}
              </td>
              <td className="border border-black px-2 py-1.5 text-right tabular-nums">
                {Number(it.discount_per_liter || 0) > 0 ? formatVndVi(it.discount_per_liter) : '0'}
              </td>
              <td className="border border-black px-2 py-1.5 text-right tabular-nums">{formatVndVi(it.unit_price)}</td>
              <td className="border border-black px-2 py-1.5 text-right font-semibold tabular-nums">
                {formatVndVi(it.line_total)}
              </td>
            </tr>
          ))}
          <tr className="font-bold">
            <td colSpan={3} className="border border-black px-2 py-2 text-center">
              TỔNG CỘNG
            </td>
            <td className="border border-black px-2 py-2 text-right tabular-nums">{formatVndVi(totalLiters)}</td>
            <td colSpan={3} className="border border-black px-2 py-2" />
            <td className="border border-black px-2 py-2 text-right tabular-nums">{formatVndVi(totalAmount)}</td>
          </tr>
        </tbody>
      </table>

      <p className="mt-2.5 italic text-[11.5pt]">
        Bằng chữ: <b>{toWordsCap(totalAmount)}</b>
      </p>

      <div className="grid grid-cols-3 gap-6 mt-10 text-center text-[11pt]">
        <div>
          <div className="font-bold uppercase">Người đề xuất</div>
          <div className="italic text-[10pt]">(Ký, ghi rõ họ tên)</div>
          <div className="h-24" />
          <div className="font-bold">{requisition?.created_by_name || ''}</div>
        </div>
        <div>
          <div className="font-bold uppercase">Kế toán kiểm soát</div>
          <div className="italic text-[10pt]">(Ký, ghi rõ họ tên)</div>
          <div className="h-24" />
          <div className="font-bold">{companyLegal?.signatories?.chiefAccountant || ''}</div>
        </div>
        <div>
          <div className="font-bold uppercase">Giám đốc phê duyệt</div>
          <div className="italic text-[10pt]">(Ký, đóng dấu)</div>
          <div className="h-24" />
          <div className="font-bold">{requisition?.approved_by_name || companyLegal?.signatories?.director || ''}</div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 3. MẪU A4: GIẤY ĐỀ NGHỊ THANH TOÁN (ĐNTT RIÊNG CHUẨN DOANH NGHIỆP)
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

  return (
    <div
      className="bg-white text-black mx-auto w-[210mm] min-h-[275mm] px-[18mm] py-[14mm] leading-relaxed"
      style={{ fontFamily: "'Times New Roman', Times, Georgia, serif", fontSize: '12pt' }}
    >
      <div className="flex justify-between items-start border-b border-black pb-3">
        <div className="max-w-[60%]">
          <div className="font-bold uppercase text-[11.5pt]">
            {companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
          </div>
          <div className="text-[10.5pt]">Địa chỉ: {companyLegal?.address || 'TP. Hồ Chí Minh'}</div>
          {companyLegal?.taxCode && <div className="text-[10.5pt]">MST: {companyLegal.taxCode}</div>}
        </div>
        <div className="text-right text-[10.5pt]">
          <div className="font-bold uppercase">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="font-bold underline underline-offset-2">Độc lập - Tự do - Hạnh phúc</div>
          <div className="mt-1">
            Số: <span className="font-bold">{request?.request_code || 'DNTT'}</span>
          </div>
        </div>
      </div>

      <div className="text-center my-5">
        <h1 className="text-[16pt] font-bold uppercase tracking-wide">GIẤY ĐỀ NGHỊ THANH TOÁN</h1>
        <div className="italic text-[11pt] mt-0.5">
          Ngày {createdDate.dd} tháng {createdDate.mm} năm {createdDate.yyyy}
        </div>
      </div>

      {/* THÔNG TIN CHUNG & THỤ HƯỞNG */}
      <div className="space-y-1.5 text-[11.5pt] mb-4">
        <div>
          <b>Kính gửi:</b> Ban Giám Đốc &amp; Phòng Kế toán — Tài chính
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1">
          <div>
            <b>Họ tên người đề nghị:</b> {request?.requester_name || 'Phòng Kinh doanh'}
          </div>
          <div>
            <b>Bộ phận / Cửa hàng:</b> {request?.station_name || 'Văn phòng Công ty'}
          </div>
          <div>
            <b>Hình thức thanh toán:</b>{' '}
            {request?.payment_method === 'CASH' ? 'Tiền mặt (Phiếu chi)' : 'Chuyển khoản ngân hàng (UNC)'}
          </div>
          <div>
            <b>Hạn thanh toán:</b>{' '}
            {dueDate ? `${dueDate.dd}/${dueDate.mm}/${dueDate.yyyy}` : 'Thanh toán trong ngày'}
          </div>
        </div>
        <div>
          <b>Nội dung thanh toán:</b> {request?.reason || request?.title || 'Thanh toán tiền hàng hóa / dịch vụ'}
        </div>
        <div>
          <b>Căn cứ chứng từ:</b> {basisLabel}
        </div>

        {/* KHỐI THÔNG TIN THỤ HƯỞNG */}
        <div className="mt-3 p-3 border border-black bg-slate-50/50 space-y-1">
          <div className="font-bold uppercase text-[11pt] underline underline-offset-2">
            Thông tin đơn vị thụ hưởng
          </div>
          <div>
            <b>Tên đơn vị / Cá nhân nhận tiền:</b>{' '}
            <span className="font-bold uppercase">{request?.beneficiary_info || '—'}</span>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <b>Số tài khoản:</b>{' '}
              <span className="font-bold">{request?.beneficiary_bank_account || 'Theo hợp đồng / Hóa đơn đính kèm'}</span>
            </div>
            <div>
              <b>Tại Ngân hàng:</b> {request?.beneficiary_bank_name || '—'}
            </div>
          </div>
        </div>
      </div>

      {/* BẢNG KÊ CHI TIẾT */}
      <table className="w-full border-collapse border border-black text-[11pt]">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-black px-2 py-2 text-center w-10">STT</th>
            <th className="border border-black px-2.5 py-2 text-left">Diễn giải chi tiết / Chứng từ / Mặt hàng</th>
            <th className="border border-black px-2.5 py-2 text-right w-36">Số lượng / Ghi chú</th>
            <th className="border border-black px-2.5 py-2 text-right w-36">Số tiền (VNĐ)</th>
          </tr>
        </thead>
        <tbody>
          {lineItems.length > 0 ? (
            lineItems.map((ln, idx) => (
              <tr key={idx}>
                <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
                <td className="border border-black px-2.5 py-1.5">{ln.label || ln.item_name || ln.description}</td>
                <td className="border border-black px-2.5 py-1.5 text-right tabular-nums">
                  {ln.meta || (ln.quantity_liters ? `${formatVndVi(ln.quantity_liters)} lít × ${formatVndVi(ln.unit_price)}` : '—')}
                </td>
                <td className="border border-black px-2.5 py-1.5 text-right font-semibold tabular-nums">
                  {formatVndVi(ln.amount ?? ln.line_total)}
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td className="border border-black px-2 py-2 text-center">1</td>
              <td className="border border-black px-2.5 py-2">{request?.title || request?.reason}</td>
              <td className="border border-black px-2.5 py-2 text-right">1 bộ chứng từ</td>
              <td className="border border-black px-2.5 py-2 text-right font-semibold tabular-nums">
                {formatVndVi(totalAmount)}
              </td>
            </tr>
          )}
          <tr className="font-bold">
            <td colSpan={3} className="border border-black px-2.5 py-2 text-center">
              TỔNG SỐ TIỀN ĐỀ NGHỊ THANH TOÁN
            </td>
            <td className="border border-black px-2.5 py-2 text-right tabular-nums text-[12pt]">
              {formatVndVi(totalAmount)}
            </td>
          </tr>
        </tbody>
      </table>

      <p className="mt-2.5 italic text-[11.5pt]">
        Bằng chữ: <b>{toWordsCap(totalAmount)}</b>
      </p>

      {/* 4 CHỮ KÝ CHUẨN QUY TRÌNH KIỂM SOÁT CHI */}
      <div className="grid grid-cols-4 gap-3 mt-10 text-center text-[10.5pt]">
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
          <div className="italic text-[9.5pt]">(Ký, đóng dấu)</div>
          <div className="h-24" />
          <div className="font-bold">{companyLegal?.signatories?.director || ''}</div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 4. MODAL XEM TRƯỚC, IN A4, XUẤT PNG ZALO & BẬT/TẮT CON DẤU GIÁM ĐỐC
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

  if (!record) return null;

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
      const safeCode = String(record.order_no || record.requisition_no || record.request_code || 'chung_tu')
        .replace(/[^a-zA-Z0-9_-]/g, '_');
      const link = document.createElement('a');
      link.download = `${safeCode}.png`;
      link.href = dataUrl;
      link.click();
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 flex flex-col items-center justify-start overflow-y-auto p-4 print:static print:inset-auto print:bg-white print:p-0">
      {/* CSS in A4 cô lập chỉ in đúng tờ chứng từ */}
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #procurement-a4-print-root, #procurement-a4-print-root * { visibility: visible !important; }
          #procurement-a4-print-root {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 210mm !important;
            margin: 0 !important;
            box-shadow: none !important;
            border: none !important;
          }
          @page { size: A4 portrait; margin: 0; }
        }
      `}</style>

      {/* Thanh công cụ in (ẩn khi print) */}
      <div className="w-full max-w-[210mm] bg-white rounded-[var(--radius-md)] border border-slate-200 px-4 py-2.5 mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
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

      {/* Tờ A4 */}
      <div
        id="procurement-a4-print-root"
        ref={sheetRef}
        className="border border-slate-300 shadow-sm print:border-none print:shadow-none"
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
}
