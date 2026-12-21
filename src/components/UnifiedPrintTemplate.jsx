import React from 'react';
import BrandLogo from './BrandLogo';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';
import { getTodayVN } from '../utils/vnDate';
import { validatePrintDocumentReadiness } from '../utils/appSafetyGuards';
import { maskBankAccount } from '../utils/piiMasking';
import { resolveInvoiceItemDisplayName } from '../utils/fuelMatcher';

export const UNIFIED_PRINT_META = {
  PT: { title: 'PHIẾU THU', code: 'Mẫu số 01 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'CASH_5_IN' },
  PC: { title: 'PHIẾU CHI', code: 'Mẫu số 02 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'CASH_5_OUT' },
  BC: { title: 'GIẤY BÁO CÓ NGÂN HÀNG', code: 'Mẫu số 01 - NH', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'BANK_3' },
  BN: { title: 'ỦY NHIỆM CHI / GIẤY BÁO NỢ', code: 'Mẫu số 02 - NH', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'BANK_3' },
  UNC: { title: 'ỦY NHIỆM CHI / GIẤY BÁO NỢ', code: 'Mẫu số 02 - NH', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'BANK_3' },
  PNK: { title: 'PHIẾU NHẬP KHO', code: 'Mẫu số 01 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'WH_4_IN' },
  NK: { title: 'PHIẾU NHẬP KHO', code: 'Mẫu số 01 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'WH_4_IN' },
  PXK: { title: 'PHIẾU XUẤT KHO', code: 'Mẫu số 02 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'WH_4_OUT' },
  XK: { title: 'PHIẾU XUẤT KHO', code: 'Mẫu số 02 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'WH_4_OUT' },
  HDM: { title: 'CHỨNG TỪ HẠCH TOÁN HÓA ĐƠN MUA VÀO', code: 'Mẫu số 01 - HĐM', legalRef: 'Thông tư số 99/2025/TT-BTC & NĐ 70/2025/NĐ-CP', sigLayout: 'GL_3' },
  HDB: { title: 'CHỨNG TỪ HẠCH TOÁN HÓA ĐƠN BÁN RA', code: 'Mẫu số 02 - HĐB', legalRef: 'Thông tư số 99/2025/TT-BTC & NĐ 70/2025/NĐ-CP', sigLayout: 'GL_3' },
  NVK: { title: 'CHỨNG TỪ KẾ TOÁN (NGHIỆP VỤ KHÁC)', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'GL_3' },
  PKT: { title: 'PHIẾU KẾ TOÁN', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'GL_3' },
  KHC: { title: 'CHỨNG TỪ KHẤU HAO / PHÂN BỔ CUỐI KỲ', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'GL_3' },
  BBDCCN: { title: 'BIÊN BẢN ĐỐI CHIẾU CÔNG NỢ', code: 'Mẫu BBĐCCN', legalRef: 'Thông tư số 99/2025/TT-BTC — Đối chiếu công nợ 131 / 331', sigLayout: 'RECONCILE_2' },
  KKQ: { title: 'BIÊN BẢN KIỂM KÊ QUỸ TIỀN MẶT', code: 'Mẫu số 08a - TT', legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính', sigLayout: 'COUNT_3' },
};

const SIGNATURE_CONFIGS = {
  CASH_5_IN: [
    { role: 'Giám đốc', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Người lập phiếu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Thủ quỹ', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Người nộp tiền', hint: '(Ký, họ tên)', key: 'partner' },
  ],
  CASH_5_OUT: [
    { role: 'Giám đốc', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Người lập phiếu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Thủ quỹ', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Người nhận tiền', hint: '(Ký, họ tên)', key: 'partner' },
  ],
  BANK_3: [
    { role: 'Người lập chứng từ', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Chủ tài khoản / Giám đốc', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
  ],
  WH_4_IN: [
    { role: 'Người lập phiếu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Người giao hàng', hint: '(Ký, họ tên)', key: 'partner' },
    { role: 'Thủ kho', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
  ],
  WH_4_OUT: [
    { role: 'Người lập phiếu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Người nhận hàng', hint: '(Ký, họ tên)', key: 'partner' },
    { role: 'Thủ kho', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
  ],
  GL_3: [
    { role: 'Người lập phiếu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Giám đốc duyệt', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
  ],
  COUNT_3: [
    { role: 'Thủ quỹ', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Kế toán kiểm kê', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Giám đốc duyệt', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
  ],
  RECONCILE_2: [
    { role: 'ĐẠI DIỆN BÊN A (DOANH NGHIỆP)', hint: '(Ký, ghi rõ họ tên, đóng dấu)', key: 'director' },
    { role: 'ĐẠI DIỆN BÊN B (ĐỐI TÁC)', hint: '(Ký, ghi rõ họ tên, đóng dấu)', key: 'partner' },
  ],
};

function capitalizeFirst(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * UnifiedPrintTemplate — Khung in A4 dùng chung chuẩn Thông tư 99/2025/TT-BTC & NĐ 30/2020/NĐ-CP
 * Đồng nhất 100% phông Times New Roman, màu mực đen tuyền (#000000), căn chỉnh thẳng hàng chuẩn hồ sơ kiểm tra thuế.
 */
export default function UnifiedPrintTemplate({
  voucher,
  companyLegal = {},
  stationName = '',
  matchedBankConfig = null,
  currentUser = null,
  sheetId = 'printable-voucher-sheet',
}) {
  if (!voucher) return null;

  const vType = String(voucher.voucher_type || 'NVK').toUpperCase();
  const meta = UNIFIED_PRINT_META[vType] || {
    title: 'CHỨNG TỪ KẾ TOÁN',
    code: 'Mẫu TT99/2025/TT-BTC',
    legalRef: 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính',
    sigLayout: 'GL_3',
  };

  const companyName = companyLegal.companyName || companyLegal.shortName || '';
  const companyTaxCode = companyLegal.taxCode || '';
  const companyAddress = companyLegal.address || '';
  const companyPhone = companyLegal.phone || '';
  const printReadiness = validatePrintDocumentReadiness({
    companyLegal,
    debitAccount: voucher.debit_account || voucher.lines?.[0]?.debit_account || voucher.cash_account || voucher.account_code || '',
    creditAccount: voucher.credit_account || voucher.lines?.[0]?.credit_account || voucher.account_code || voucher.cash_account || '',
    requireAccounts: !['QDDG', 'M16'].includes(vType),
  });

  const signatories = {
    director: companyLegal.signatories?.director || companyLegal.directorName || '',
    chiefAccountant: companyLegal.signatories?.chiefAccountant || companyLegal.chiefAccountantName || '',
    treasurer: companyLegal.signatories?.treasurer || '',
    preparer: voucher.created_by || companyLegal.signatories?.preparer || currentUser?.full_name || '',
    partner: voucher.partner_representative || '',
  };

  const rawDateStr = String(voucher.voucher_date || getTodayVN()).slice(0, 10);
  const [yStr, mStr, dStr] = rawDateStr.split('-');
  const yearStr = yStr || String(new Date().getFullYear());
  const monthStr = (mStr || '01').padStart(2, '0');
  const dayStr = (dStr || '01').padStart(2, '0');

  const amountNum = Math.round(Number(voucher.amount || 0));
  const amountWords = capitalizeFirst(voucher.amount_in_words || numberToVietnameseWords(amountNum));

  const isCashCountSheet = vType === 'KKQ';
  const isBankCredit = vType === 'BC';
  const isBankDebitUnc = vType === 'BN' || vType === 'UNC';
  const isWarehouse = vType === 'PNK' || vType === 'NK' || vType === 'PXK' || vType === 'XK';
  const isJournalNvk = vType === 'NVK' || vType === 'PKT' || vType === 'HDM' || vType === 'HDB' || vType === 'KHC';
  const isReconcile = vType === 'BBDCCN';

  const sigCols = SIGNATURE_CONFIGS[meta.sigLayout] || SIGNATURE_CONFIGS.GL_3;
  const sigGridClass =
    sigCols.length === 5
      ? 'grid-cols-5 gap-2'
      : sigCols.length === 4
      ? 'grid-cols-4 gap-3'
      : sigCols.length === 2
      ? 'grid-cols-2 gap-10'
      : 'grid-cols-3 gap-6';

  const warehouseItems =
    Array.isArray(voucher.items) && voucher.items.length > 0
      ? voucher.items
      : isWarehouse
        ? [
            {
              item_name: voucher.item_name || voucher.reason || 'Xăng dầu / Vật tư hàng hóa',
              unit: voucher.unit || 'Lít',
              doc_qty: Number(voucher.quantity || voucher.liters || 0),
              actual_qty: Number(voucher.quantity || voucher.liters || 0),
              unit_price: Number(voucher.unit_price || 0),
              amount: amountNum,
            },
          ]
        : [];

  const nvkLines =
    Array.isArray(voucher.lines) && voucher.lines.length > 0
      ? voucher.lines
      : isJournalNvk
        ? [
            {
              description: voucher.reason || voucher.description || 'Nghiệp vụ kế toán tổng hợp',
              debit_account: voucher.debit_account || '...',
              credit_account: voucher.credit_account || '...',
              partner_name: voucher.partner_name || '',
              station_code: voucher.station_id || '',
              amount: amountNum,
            },
          ]
        : [];

  const bankAccCode = isBankCredit ? voucher.debit_account : voucher.credit_account;

  return (
    <div
      id={sheetId}
      className="legal-a4-doc bg-white text-black mx-auto"
      style={{
        fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
        fontSize: '12pt',
        lineHeight: '1.42',
        padding: '15mm 15mm 15mm 20mm',
        width: '210mm',
        minHeight: '296mm',
        boxSizing: 'border-box',
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      {/* Cảnh báo chặn in khi thiếu Pháp nhân / MST / Tài khoản Nợ-Có */}
      {!printReadiness.allowed && (
        <div className="mb-3 p-3 rounded border border-rose-400 bg-rose-50 text-rose-900 text-xs font-semibold print:hidden">
          {printReadiness.message}
        </div>
      )}

      {/* HEADER CHUẨN THÔNG TƯ 99/2025/TT-BTC — GIẤY TRẮNG MỰC ĐEN + LOGO CÔNG TY */}
      <div className="flex justify-between items-start gap-4 pb-3 border-b border-black break-inside-avoid">
        <div className="flex-1 min-w-0 pr-2 text-left flex flex-col items-start">
          <BrandLogo size="sm" hideIfEmpty className="mb-1 h-7 print:h-7 w-auto object-contain" />
          <p className="font-bold uppercase text-[11pt] leading-[1.3]">
            {companyName || 'CHƯA CẤU HÌNH PHÁP NHÂN CÔNG TY'}
          </p>
          <p className="text-[10pt] leading-[1.35] mt-0.5">
            Mã số thuế: <b>{companyTaxCode || 'Chưa cấu hình'}</b>
          </p>
          {companyAddress && <p className="text-[9.5pt] leading-[1.35] mt-0.5">Địa chỉ: {companyAddress}</p>}
          {companyPhone && <p className="text-[9pt] leading-[1.35] mt-0.5">Điện thoại: {companyPhone}</p>}
          <p className="text-[9.5pt] leading-[1.35] mt-0.5">
            Bộ phận / Trạm: <b>{stationName || voucher.station_id || 'Văn phòng Công ty'}</b>
          </p>
        </div>

        <div className="shrink-0 text-center" style={{ width: '74mm' }}>
          <p className="font-bold text-[11pt] leading-snug whitespace-nowrap">{meta.code}</p>
          <p className="italic text-[9pt] leading-[1.3] mt-0.5">(Ban hành kèm theo {meta.legalRef})</p>
        </div>
      </div>

      {/* TIÊU ĐỀ CHỨNG TỪ & KHỐI SỐ / NỢ / CÓ CHUẨN TT99 */}
      <div className="relative my-4 break-inside-avoid">
        <div className="text-center">
          <h1 className="text-[16pt] font-bold uppercase leading-tight">{meta.title}</h1>
          <p className="italic text-[11pt] mt-1">
            Ngày {dayStr} tháng {monthStr} năm {yearStr}
          </p>
          <p className="text-[11pt] mt-0.5">
            Số chứng từ: <b>{voucher.voucher_no || '...'}</b>
            {!isCashCountSheet && !isReconcile && !isJournalNvk && (
              <>
                <span className="mx-3">|</span>
                Nợ: <b>{voucher.debit_account || '...'}</b>
                <span className="mx-3">|</span>
                Có: <b>{voucher.credit_account || '...'}</b>
              </>
            )}
          </p>
        </div>
      </div>

      {/* BODY THEO TỪNG NHÓM CHỨNG TỪ */}
      {isCashCountSheet ? (
        <div className="space-y-3.5 text-[11.5pt]">
          <table className="w-full border-collapse text-[11.5pt]">
            <tbody>
              <tr>
                <td className="w-[26%] py-0.5 font-bold whitespace-nowrap">Két sắt / Tài khoản quỹ:</td>
                <td className="w-[34%] py-0.5">
                  <b>{voucher.cash_account || '1111'}</b>
                </td>
                <td className="w-[22%] py-0.5 font-bold whitespace-nowrap">Thời điểm kiểm kê:</td>
                <td className="py-0.5">
                  <b>
                    {dayStr}/{monthStr}/{yearStr}
                  </b>
                </td>
              </tr>
            </tbody>
          </table>
          <table className="legal-table border border-black text-[11pt]">
            <thead>
              <tr>
                <th className="border border-black px-2 py-2 text-center w-[8%]">STT</th>
                <th className="border border-black px-2.5 py-2 text-center w-[32%]">Mệnh giá tiền (VNĐ)</th>
                <th className="border border-black px-2 py-2 text-center w-[20%]">Số tờ</th>
                <th className="border border-black px-2.5 py-2 text-center w-[40%]">Thành tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              {(voucher.denominations || []).map((row, idx) => {
                const denomVal = Number(row.value ?? row.denom ?? 0);
                const qtyVal = Number(row.qty ?? row.count ?? 0);
                const rowTotal = row.total !== undefined ? Number(row.total) : denomVal * qtyVal;
                return (
                  <tr key={denomVal || idx}>
                    <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
                    <td className="border border-black px-2.5 py-1.5 legal-num">{denomVal.toLocaleString('vi-VN')}</td>
                    <td className="border border-black px-2 py-1.5 text-center tabular-nums">
                      {qtyVal.toLocaleString('vi-VN')}
                    </td>
                    <td className="border border-black px-2.5 py-1.5 legal-num font-bold">
                      {rowTotal.toLocaleString('vi-VN')}
                    </td>
                  </tr>
                );
              })}
              <tr className="font-bold">
                <td colSpan={3} className="border border-black px-2.5 py-1.5 text-right">
                  Tổng tiền thực tế kiểm kê tại két:
                </td>
                <td className="border border-black px-2.5 py-1.5 legal-num">
                  {Number(voucher.actual_amount ?? voucher.actual_balance ?? amountNum).toLocaleString('vi-VN')}
                </td>
              </tr>
              <tr>
                <td colSpan={3} className="border border-black px-2.5 py-1.5 text-right">
                  Số dư Sổ quỹ (Mẫu S07-DN) tại thời điểm kiểm kê:
                </td>
                <td className="border border-black px-2.5 py-1.5 legal-num">
                  {Number(voucher.book_amount ?? voucher.book_balance ?? 0).toLocaleString('vi-VN')}
                </td>
              </tr>
              <tr className="font-bold">
                <td colSpan={3} className="border border-black px-2.5 py-1.5 text-right">
                  Chênh lệch (Thực tế − Sổ sách):
                </td>
                <td className="border border-black px-2.5 py-1.5 legal-num">
                  {Number(voucher.diff_amount || 0).toLocaleString('vi-VN')}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="text-[11.5pt]">
            <i>Số tiền thực tế viết bằng chữ:</i> <b className="italic">{amountWords}</b>
          </p>
        </div>
      ) : isReconcile ? (
        <div className="space-y-3.5 text-[11.5pt]">
          <div className="grid grid-cols-2 gap-4 border border-black p-3 text-[11pt] break-inside-avoid">
            <div className="space-y-0.5">
              <p className="font-bold uppercase border-b border-black pb-0.5 mb-1">Bên A (Đơn vị lập đối chiếu)</p>
              <p className="font-bold">{companyName}</p>
              {companyTaxCode && (
                <p>
                  Mã số thuế: <b>{companyTaxCode}</b>
                </p>
              )}
              <p>
                Kỳ đối chiếu: <b>{voucher.period_label || `Tháng ${monthStr}/${yearStr}`}</b>
              </p>
            </div>
            <div className="space-y-0.5">
              <p className="font-bold uppercase border-b border-black pb-0.5 mb-1">
                Bên B ({voucher.account_code === '331' ? 'Nhà cung cấp' : 'Khách hàng'})
              </p>
              <p className="font-bold">{voucher.partner_name || '...'}</p>
              {voucher.partner_tax_code && (
                <p>
                  Mã số thuế: <b>{voucher.partner_tax_code}</b>
                </p>
              )}
              <p>
                Tài khoản đối chiếu: <b>TK {voucher.account_code || '131'}</b>
              </p>
            </div>
          </div>

          <p className="text-justify">
            {voucher.reason || 'Hai bên cùng thống nhất đối chiếu số liệu công nợ phát sinh và số dư chốt kỳ như sau:'}
          </p>

          <table className="legal-table border border-black text-[11pt]">
            <thead>
              <tr>
                <th className="border border-black px-2.5 py-2 text-center w-[70%]">Chỉ tiêu công nợ</th>
                <th className="border border-black px-2.5 py-2 text-center w-[30%]">Số tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-black px-2.5 py-1.5">1. Số dư đầu kỳ</td>
                <td className="border border-black px-2.5 py-1.5 legal-num">
                  {Number(voucher.opening_balance || 0).toLocaleString('vi-VN')}
                </td>
              </tr>
              <tr>
                <td className="border border-black px-2.5 py-1.5">
                  2. Phát sinh tăng trong kỳ ({voucher.account_code === '331' ? 'Mua hàng / Hóa đơn' : 'Bán hàng / Hóa đơn'})
                </td>
                <td className="border border-black px-2.5 py-1.5 legal-num">
                  {Number(voucher.period_increase || 0).toLocaleString('vi-VN')}
                </td>
              </tr>
              <tr>
                <td className="border border-black px-2.5 py-1.5">3. Đã thanh toán / Giảm trừ trong kỳ</td>
                <td className="border border-black px-2.5 py-1.5 legal-num">
                  {Number(voucher.period_decrease || 0).toLocaleString('vi-VN')}
                </td>
              </tr>
              <tr className="font-bold">
                <td className="border border-black px-2.5 py-2">
                  4. Số dư công nợ cuối kỳ còn phải {voucher.account_code === '331' ? 'trả' : 'thu'}
                </td>
                <td className="border border-black px-2.5 py-2 legal-num">{amountNum.toLocaleString('vi-VN')}</td>
              </tr>
            </tbody>
          </table>

          {Array.isArray(voucher.lines) && voucher.lines.length > 0 && (
            <table className="legal-table border border-black text-[10.5pt]">
              <thead>
                <tr>
                  <th className="border border-black px-2 py-1.5 text-center w-[7%]">STT</th>
                  <th className="border border-black px-2 py-1.5 text-center w-[15%]">Ngày CT</th>
                  <th className="border border-black px-2 py-1.5 text-center w-[18%]">Số CT / HĐ</th>
                  <th className="border border-black px-2 py-1.5 text-center">Diễn giải</th>
                  <th className="border border-black px-2 py-1.5 text-center w-[20%]">Số tiền (VNĐ)</th>
                </tr>
              </thead>
              <tbody>
                {voucher.lines.map((ln, idx) => (
                  <tr key={idx}>
                    <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
                    <td className="border border-black px-2 py-1.5 text-center tabular-nums">
                      {ln.date || ln.entry_date || ''}
                    </td>
                    <td className="border border-black px-2 py-1.5 text-center">{ln.doc_no || ln.voucher_no || ''}</td>
                    <td className="border border-black px-2 py-1.5 text-left">{ln.description || ''}</td>
                    <td className="border border-black px-2 py-1.5 legal-num">
                      {Number(ln.amount || 0).toLocaleString('vi-VN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <p>
            <i>Số tiền còn lại viết bằng chữ:</i> <b className="italic">{amountWords}</b>
          </p>
        </div>
      ) : isWarehouse ? (
        <div className="space-y-3.5 text-[11.5pt]">
          <table className="w-full border-collapse text-[11.5pt]">
            <tbody>
              <tr>
                <td className="w-[30%] py-1 align-top font-bold whitespace-nowrap">
                  {vType === 'PNK' || vType === 'NK' ? 'Họ và tên người giao:' : 'Họ và tên người nhận:'}
                </td>
                <td className="py-1 align-top border-b border-dotted border-black font-bold">
                  {voucher.partner_name || '...'}
                </td>
              </tr>
              <tr>
                <td className="py-1 align-top font-bold whitespace-nowrap">Theo hóa đơn / chứng từ số:</td>
                <td className="py-1 align-top border-b border-dotted border-black">
                  {voucher.source_ref_id || voucher.attached_docs_note || voucher.voucher_no}
                </td>
              </tr>
              <tr>
                <td className="py-1 align-top font-bold whitespace-nowrap">Nhập / Xuất tại kho:</td>
                <td className="py-1 align-top border-b border-dotted border-black">
                  {stationName || voucher.station_id || 'Kho chính'}
                </td>
              </tr>
            </tbody>
          </table>

          <table className="legal-table border border-black text-[10.5pt]">
            <thead>
              <tr>
                <th className="border border-black px-2 py-2 text-center w-[7%]">STT</th>
                <th className="border border-black px-2.5 py-2 text-center">
                  Tên, nhãn hiệu, quy cách, phẩm chất vật tư, hàng hóa
                </th>
                <th className="border border-black px-2 py-2 text-center w-[9%]">ĐVT</th>
                <th className="border border-black px-2 py-2 text-center w-[14%]">Số lượng</th>
                <th className="border border-black px-2 py-2 text-center w-[15%]">Đơn giá (VNĐ)</th>
                <th className="border border-black px-2.5 py-2 text-center w-[19%]">Thành tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              {warehouseItems.map((it, idx) => (
                <tr key={idx}>
                  <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
                  <td className="border border-black px-2.5 py-1.5 text-left">{it.item_name}</td>
                  <td className="border border-black px-2 py-1.5 text-center">{it.unit || 'Lít'}</td>
                  <td className="border border-black px-2 py-1.5 legal-num">
                    {Number(it.actual_qty ?? it.doc_qty ?? 0).toLocaleString('vi-VN')}
                  </td>
                  <td className="border border-black px-2 py-1.5 legal-num">
                    {Number(it.unit_price || 0).toLocaleString('vi-VN')}
                  </td>
                  <td className="border border-black px-2.5 py-1.5 legal-num font-bold">
                    {Number(it.amount || 0).toLocaleString('vi-VN')}
                  </td>
                </tr>
              ))}
              <tr className="font-bold">
                <td colSpan={5} className="border border-black px-2.5 py-2 text-center uppercase">
                  Cộng giá trị hàng hóa
                </td>
                <td className="border border-black px-2.5 py-2 legal-num">{amountNum.toLocaleString('vi-VN')}</td>
              </tr>
            </tbody>
          </table>
          <p>
            <i>Tổng số tiền viết bằng chữ:</i> <b className="italic">{amountWords}</b>
          </p>
        </div>
      ) : isJournalNvk ? (
        <div className="space-y-3.5 text-[11.5pt]">
          <table className="w-full border-collapse text-[11.5pt]">
            <tbody>
              <tr>
                <td className="w-[24%] py-1 align-top font-bold whitespace-nowrap">Nội dung nghiệp vụ:</td>
                <td className="py-1 align-top border-b border-dotted border-black">
                  {voucher.reason || voucher.description || '...'}
                </td>
              </tr>
              {voucher.partner_name && (
                <tr>
                  <td className="py-1 align-top font-bold whitespace-nowrap">Đối tượng liên quan:</td>
                  <td className="py-1 align-top border-b border-dotted border-black font-bold">
                    {voucher.partner_name}
                    {voucher.partner_tax_code ? ` (MST: ${voucher.partner_tax_code})` : ''}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <table className="legal-table border border-black text-[10.5pt]">
            <thead>
              <tr>
                <th className="border border-black px-1.5 py-2 text-center w-[7%]">STT</th>
                <th className="border border-black px-2.5 py-2 text-center">Trích yếu nội dung hạch toán</th>
                <th className="border border-black px-1.5 py-2 text-center w-[11%] whitespace-nowrap">TK Nợ</th>
                <th className="border border-black px-1.5 py-2 text-center w-[11%] whitespace-nowrap">TK Có</th>
                <th className="border border-black px-2 py-2 text-center w-[16%]">Đơn vị / ĐT</th>
                <th className="border border-black px-2.5 py-2 text-center w-[19%] whitespace-nowrap">Số tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              {nvkLines.map((ln, idx) => (
                <tr key={idx}>
                  <td className="border border-black px-1.5 py-1.5 text-center">{idx + 1}</td>
                  <td className="border border-black px-2.5 py-1.5 text-left">{ln.description || voucher.reason}</td>
                  <td className="border border-black px-1.5 py-1.5 text-center font-bold whitespace-nowrap">
                    {ln.debit_account}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 text-center font-bold whitespace-nowrap">
                    {ln.credit_account}
                  </td>
                  <td className="border border-black px-2 py-1.5 text-center text-[9.5pt]">
                    {ln.partner_name || ln.station_code || 'VP'}
                  </td>
                  <td className="border border-black px-2.5 py-1.5 legal-num font-bold">
                    {Number(ln.amount || 0).toLocaleString('vi-VN')}
                  </td>
                </tr>
              ))}
              <tr className="font-bold">
                <td colSpan={5} className="border border-black px-2.5 py-2 text-center uppercase">
                  Tổng cộng phát sinh
                </td>
                <td className="border border-black px-2.5 py-2 legal-num">{amountNum.toLocaleString('vi-VN')}</td>
              </tr>
            </tbody>
          </table>

          {(vType === 'HDB' || vType === 'HDM') && Array.isArray(voucher.items) && voucher.items.length > 0 && (
            <div className="pt-1 break-inside-avoid">
              <p className="font-bold text-[10.5pt] uppercase mb-1">
                Bảng kê chi tiết mặt hàng / sản lượng kèm theo:
              </p>
              <table className="legal-table border border-black text-[10pt]">
                <thead>
                  <tr>
                    <th className="border border-black px-1.5 py-1.5 text-center w-[7%]">STT</th>
                    <th className="border border-black px-2 py-1.5 text-left">Tên hàng hóa / dịch vụ</th>
                    <th className="border border-black px-1.5 py-1.5 text-center w-[9%]">ĐVT</th>
                    <th className="border border-black px-2 py-1.5 text-right w-[15%]">Số lượng</th>
                    <th className="border border-black px-2 py-1.5 text-right w-[16%]">Đơn giá</th>
                    <th className="border border-black px-2 py-1.5 text-right w-[19%]">Thành tiền (VNĐ)</th>
                  </tr>
                </thead>
                <tbody>
                  {voucher.items.map((it, idx) => (
                    <tr key={idx}>
                      <td className="border border-black px-1.5 py-1 text-center">{idx + 1}</td>
                      <td className="border border-black px-2 py-1 text-left">
                        {resolveInvoiceItemDisplayName(it, 'Hàng hóa, dịch vụ')}
                      </td>
                      <td className="border border-black px-1.5 py-1 text-center">{it.unit || 'Lít'}</td>
                      <td className="border border-black px-2 py-1 legal-num">
                        {Number(it.quantity || 0).toLocaleString('vi-VN', { maximumFractionDigits: 2 })}
                      </td>
                      <td className="border border-black px-2 py-1 legal-num">
                        {Number(it.unit_price || 0) > 0
                          ? Math.round(Number(it.unit_price)).toLocaleString('vi-VN')
                          : '—'}
                      </td>
                      <td className="border border-black px-2 py-1 legal-num font-bold">
                        {Math.round(Number(it.amount || it.pre_tax_amount || 0)).toLocaleString('vi-VN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p>
            <i>Tổng số tiền viết bằng chữ:</i> <b className="italic">{amountWords}</b>
          </p>
        </div>
      ) : isBankCredit || isBankDebitUnc ? (
        <div className="border border-black p-4 my-4 text-[11.5pt] break-inside-avoid">
          <table className="w-full border-collapse">
            <tbody>
              <tr>
                <td className="w-[34%] py-1.5 align-top font-bold whitespace-nowrap">
                  {isBankCredit ? 'Đơn vị thụ hưởng (Nhận tiền):' : 'Đơn vị trả tiền (Trích TK):'}
                </td>
                <td className="py-1.5 align-top font-bold uppercase border-b border-dotted border-black">
                  {companyName}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 align-top font-bold whitespace-nowrap">Số tài khoản / Ngân hàng:</td>
                <td className="py-1.5 align-top font-bold border-b border-dotted border-black">
                  {matchedBankConfig?.account_no
                    ? `${maskBankAccount(matchedBankConfig.account_no)} — ${matchedBankConfig.bank_name}`
                    : bankAccCode || 'Chưa chọn tài khoản'}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 align-top font-bold whitespace-nowrap">
                  {isBankCredit ? 'Đơn vị / Cá nhân chuyển tiền:' : 'Đơn vị thụ hưởng (Nhận tiền):'}
                </td>
                <td className="py-1.5 align-top font-bold border-b border-dotted border-black">
                  {voucher.partner_name || 'Đối tác giao dịch'}
                </td>
              </tr>
              {voucher.partner_tax_code && (
                <tr>
                  <td className="py-1.5 align-top font-bold whitespace-nowrap">Mã số thuế đối tác:</td>
                  <td className="py-1.5 align-top border-b border-dotted border-black">{voucher.partner_tax_code}</td>
                </tr>
              )}
              <tr>
                <td className="py-1.5 align-top font-bold whitespace-nowrap">Nội dung thanh toán:</td>
                <td className="py-1.5 align-top border-b border-dotted border-black">{voucher.reason || '...'}</td>
              </tr>
              <tr>
                <td className="py-1.5 align-top font-bold whitespace-nowrap">Số tiền bằng số:</td>
                <td className="py-1.5 align-top font-bold text-[12.5pt] tabular-nums border-b border-dotted border-black">
                  {amountNum.toLocaleString('vi-VN')} VNĐ
                </td>
              </tr>
              <tr>
                <td className="py-1.5 align-top font-bold whitespace-nowrap">Số tiền bằng chữ:</td>
                <td className="py-1.5 align-top italic font-bold border-b border-dotted border-black">{amountWords}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        /* PHIẾU THU (01-TT) / PHIẾU CHI (02-TT) CHUẨN THÔNG TƯ 99/2025/TT-BTC */
        <div className="my-5 text-[12pt]">
          <table className="w-full border-collapse">
            <tbody>
              <tr>
                <td className="w-[30%] py-1.5 align-top whitespace-nowrap">
                  {vType === 'PC' ? 'Họ và tên người nhận tiền:' : 'Họ và tên người nộp tiền:'}
                </td>
                <td className="py-1.5 align-top font-bold border-b border-dotted border-black">
                  {voucher.partner_name || '...'}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 align-top whitespace-nowrap">Địa chỉ / Bộ phận:</td>
                <td className="py-1.5 align-top border-b border-dotted border-black">
                  {voucher.partner_address || companyName}
                </td>
              </tr>
              {voucher.partner_tax_code && (
                <tr>
                  <td className="py-1.5 align-top whitespace-nowrap">Mã số thuế:</td>
                  <td className="py-1.5 align-top font-bold border-b border-dotted border-black">
                    {voucher.partner_tax_code}
                  </td>
                </tr>
              )}
              <tr>
                <td className="py-1.5 align-top whitespace-nowrap">{vType === 'PC' ? 'Lý do chi:' : 'Lý do nộp:'}</td>
                <td className="py-1.5 align-top border-b border-dotted border-black">{voucher.reason || '...'}</td>
              </tr>
              <tr>
                <td className="py-1.5 align-top whitespace-nowrap">Số tiền:</td>
                <td className="py-1.5 align-top font-bold text-[12.5pt] tabular-nums border-b border-dotted border-black">
                  {amountNum.toLocaleString('vi-VN')} VNĐ
                </td>
              </tr>
              <tr>
                <td className="py-1.5 align-top whitespace-nowrap">Viết bằng chữ:</td>
                <td className="py-1.5 align-top italic font-bold border-b border-dotted border-black">{amountWords}</td>
              </tr>
              <tr>
                <td className="py-1.5 align-top whitespace-nowrap">Kèm theo:</td>
                <td className="py-1.5 align-top italic border-b border-dotted border-black">
                  {voucher.attached_docs_count || 1} chứng từ gốc (
                  {voucher.attached_docs_note || 'Bảng kê / Hóa đơn đính kèm'})
                </td>
              </tr>
            </tbody>
          </table>
          {vType === 'PC' && (
            <div className="pt-4 text-[11pt] italic">
              Đã nhận đủ số tiền (viết bằng chữ): ........................................................................................................................
            </div>
          )}
        </div>
      )}

      {/* Ảnh đính kèm (chỉ hiện trên màn hình xem trước, ẩn khi in A4) */}
      {Array.isArray(voucher.attached_image_urls) && voucher.attached_image_urls.length > 0 && (
        <div className="my-4 p-3 bg-slate-50 rounded border border-slate-200 print:hidden">
          <p className="text-xs font-bold text-slate-700 mb-2 flex items-center gap-1.5">
            <i className="ph ph-paperclip" /> Ảnh chụp chứng từ gốc đính kèm ({voucher.attached_image_urls.length} tệp)
          </p>
          <div className="flex flex-wrap gap-2">
            {voucher.attached_image_urls.map((imgUrl, i) => (
              <a
                key={i}
                href={imgUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-20 h-20 rounded overflow-hidden border border-slate-200 hover:opacity-80"
              >
                <img src={imgUrl} alt="Chứng từ gốc" className="w-full h-full object-cover" />
              </a>
            ))}
          </div>
        </div>
      )}

      {/* KHỐI CHỮ KÝ CHUẨN TT99/2025/TT-BTC (CHỐNG NGẮT TRANG + IN HỌ TÊN) */}
      <div className="signature-block mt-9 pt-2 break-inside-avoid print:break-inside-avoid">
        <div className="text-right text-[11pt] italic mb-3">
          Ngày {dayStr} tháng {monthStr} năm {yearStr}
        </div>
        <div className={`grid ${sigGridClass} text-center text-[10.5pt]`}>
          {sigCols.map((col, idx) => (
            <div key={idx}>
              <p className="font-bold">{col.role}</p>
              <p className="italic text-[9.5pt]">{col.hint}</p>
              <div className="h-24" />
              {signatories[col.key] ? <p className="font-bold">{signatories[col.key]}</p> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
