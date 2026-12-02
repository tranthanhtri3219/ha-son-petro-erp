import React from 'react';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';
import { getTodayVN } from '../utils/vnDate';
import { validatePrintDocumentReadiness } from '../utils/appSafetyGuards';
import { maskBankAccount } from '../utils/piiMasking';

export const UNIFIED_PRINT_META = {
  PT: { title: 'PHIẾU THU', code: 'Mẫu số 01 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'CASH_5_IN' },
  PC: { title: 'PHIẾU CHI', code: 'Mẫu số 02 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'CASH_5_OUT' },
  BC: { title: 'GIẤY BÁO CÓ NGÂN HÀNG', code: 'Mẫu số 01 - NH', legalRef: 'Chứng từ Giao dịch Ngân hàng', sigLayout: 'BANK_3' },
  BN: { title: 'ỦY NHIỆM CHI / GIẤY BÁO NỢ', code: 'Mẫu số 02 - NH (UNC)', legalRef: 'Chứng từ Thanh toán Không dùng Tiền mặt', sigLayout: 'BANK_3' },
  UNC: { title: 'ỦY NHIỆM CHI / GIẤY BÁO NỢ', code: 'Mẫu số 02 - NH (UNC)', legalRef: 'Chứng từ Thanh toán Không dùng Tiền mặt', sigLayout: 'BANK_3' },
  PNK: { title: 'PHIẾU NHẬP KHO', code: 'Mẫu số 01 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'WH_4_IN' },
  NK: { title: 'PHIẾU NHẬP KHO', code: 'Mẫu số 01 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'WH_4_IN' },
  PXK: { title: 'PHIẾU XUẤT KHO', code: 'Mẫu số 02 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'WH_4_OUT' },
  XK: { title: 'PHIẾU XUẤT KHO', code: 'Mẫu số 02 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'WH_4_OUT' },
  NVK: { title: 'PHIẾU KẾ TOÁN (CHỨNG TỪ NGHIỆP VỤ KHÁC)', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'GL_3' },
  PKT: { title: 'PHIẾU KẾ TOÁN (CHỨNG TỪ NGHIỆP VỤ KHÁC)', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'GL_3' },
  BBDCCN: { title: 'BIÊN BẢN ĐỐI CHIẾU CÔNG NỢ', code: 'Mẫu BBĐCCN', legalRef: 'Đối chiếu Công nợ 131 / 331', sigLayout: 'RECONCILE_2' },
  KKQ: { title: 'BIÊN BẢN KIỂM KÊ QUỸ TIỀN MẶT', code: 'Mẫu số 08a - TT', legalRef: 'Thông tư số 99/2025/TT-BTC', sigLayout: 'COUNT_3' },
};

const SIGNATURE_CONFIGS = {
  CASH_5_IN: [
    { role: 'Giám đốc', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Người lập biểu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Thủ quỹ', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Người nộp tiền', hint: '(Ký, họ tên)', key: 'partner' },
  ],
  CASH_5_OUT: [
    { role: 'Giám đốc', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
    { role: 'Kế toán trưởng', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Người lập biểu', hint: '(Ký, họ tên)', key: 'preparer' },
    { role: 'Thủ quỹ', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Người nhận tiền', hint: '(Ký, họ tên)', key: 'partner' },
  ],
  BANK_3: [
    { role: 'Kế toán lập lệnh', hint: '(Ký, họ tên)', key: 'preparer' },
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
    { role: 'Thủ quỹ (Chủ két)', hint: '(Ký, họ tên)', key: 'treasurer' },
    { role: 'Kế toán kiểm kê', hint: '(Ký, họ tên)', key: 'chiefAccountant' },
    { role: 'Giám đốc duyệt', hint: '(Ký, họ tên, đóng dấu)', key: 'director' },
  ],
  RECONCILE_2: [
    { role: 'ĐẠI DIỆN BÊN A (DOANH NGHIỆP)', hint: '(Ký, ghi rõ họ tên & đóng dấu)', key: 'director' },
    { role: 'ĐẠI DIỆN BÊN B (ĐỐI TÁC)', hint: '(Ký, ghi rõ họ tên & đóng dấu)', key: 'partner' },
  ],
};

/**
 * UnifiedPrintTemplate — Khung in A4 dùng chung chuẩn TT99/2025/TT-BTC (White-label 100%, không Watermark)
 * Hỗ trợ đủ 8+1 biểu mẫu: PT (01-TT), PC (02-TT), BC (01-NH), BN/UNC (02-NH), PNK (01-VT), PXK (02-VT), NVK/PKT (03-NVK), BBĐCCN (131/331), KKQ (08a-TT).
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
    legalRef: 'Thông tư số 99/2025/TT-BTC',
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
    partner: voucher.partner_representative || voucher.partner_name || '',
  };

  const rawDateStr = String(voucher.voucher_date || getTodayVN()).slice(0, 10);
  const [yStr, mStr, dStr] = rawDateStr.split('-');
  const yearStr = yStr || String(new Date().getFullYear());
  const monthStr = (mStr || '01').padStart(2, '0');
  const dayStr = (dStr || '01').padStart(2, '0');

  const amountNum = Math.round(Number(voucher.amount || 0));
  const amountWords = voucher.amount_in_words || numberToVietnameseWords(amountNum);

  const isCashCountSheet = vType === 'KKQ';
  const isBankCredit = vType === 'BC';
  const isBankDebitUnc = vType === 'BN' || vType === 'UNC';
  const isWarehouse = vType === 'PNK' || vType === 'NK' || vType === 'PXK' || vType === 'XK';
  const isJournalNvk = vType === 'NVK' || vType === 'PKT';
  const isReconcile = vType === 'BBDCCN';

  const sigCols = SIGNATURE_CONFIGS[meta.sigLayout] || SIGNATURE_CONFIGS.GL_3;
  const sigGridClass =
    sigCols.length === 5
      ? 'grid-cols-5 gap-1'
      : sigCols.length === 4
      ? 'grid-cols-4 gap-2'
      : sigCols.length === 2
      ? 'grid-cols-2 gap-8'
      : 'grid-cols-3 gap-4';

  const warehouseItems = Array.isArray(voucher.items) && voucher.items.length > 0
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

  const nvkLines = Array.isArray(voucher.lines) && voucher.lines.length > 0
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
      className="p-6 sm:p-8 bg-white text-slate-900 font-serif leading-relaxed text-[11pt] print:p-0"
      style={{ WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}
    >
      {/* Cảnh báo chặn in khi thiếu Pháp nhân / MST / Tài khoản Nợ-Có */}
      {!printReadiness.allowed && (
        <div className="mb-3 p-3 rounded-lg bg-rose-50 border border-rose-300 text-rose-800 text-xs font-sans font-semibold print:hidden">
          {printReadiness.message}
        </div>
      )}

      {/* Header Thông tin Doanh nghiệp & Ký hiệu Mẫu TT99/2025 */}
      <div className="flex justify-between items-start pb-2.5 border-b border-black gap-4">
        <div className="space-y-0.5 text-[9.5pt] font-sans">
          <p className="font-bold text-slate-900 uppercase">{companyName || 'Chưa cấu hình pháp nhân công ty'}</p>
          <p className="text-slate-700">
            Mã số thuế: <span className="font-mono font-bold">{companyTaxCode || 'Chưa cấu hình'}</span>
          </p>
          {companyAddress && <p className="text-slate-600 text-[9pt]">Địa chỉ: {companyAddress}</p>}
          {companyPhone && <p className="text-slate-600 text-[8.5pt]">Điện thoại: {companyPhone}</p>}
          <p className="text-slate-600 text-[9pt]">
            Đơn vị / Trạm: <span className="font-semibold text-slate-800">{stationName || voucher.station_id || 'Chưa xác định'}</span>
          </p>
        </div>

        <div className="text-right text-[9pt] font-sans shrink-0">
          <p className="font-bold">{meta.code}</p>
          <p className="text-slate-500 italic text-[8.5pt]">(Ban hành theo {meta.legalRef})</p>
          <div className="mt-1 text-left inline-block font-mono text-[9pt]">
            <p>
              Số: <b className="text-black">{voucher.voucher_no || '...'}</b>
            </p>
            {!isCashCountSheet && !isReconcile && !isJournalNvk && (
              <>
                <p>
                  Nợ: <b className="text-black">{voucher.debit_account || '...'}</b>
                </p>
                <p>
                  Có: <b className="text-black">{voucher.credit_account || '...'}</b>
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Tiêu đề chính */}
      <div className="text-center my-4">
        <h1 className="text-lg sm:text-xl font-bold uppercase tracking-wider text-black">{meta.title}</h1>
        <p className="text-[10pt] italic font-sans text-slate-600 mt-1">
          Ngày {dayStr} tháng {monthStr} năm {yearStr}
        </p>
      </div>

      {/* BODY THEO TỪNG NHÓM CHỨNG TỪ */}
      {isCashCountSheet ? (
        <div className="space-y-4 text-[10pt]">
          <div className="grid grid-cols-2 gap-2 font-sans text-[9.5pt]">
            <p>
              Két sắt kiểm kê: <b>{voucher.cash_account || 'Chưa chọn TK'}</b>
            </p>
            <p>
              Thời điểm chốt sổ: <b>{dayStr}/{monthStr}/{yearStr}</b>
            </p>
          </div>
          <table className="w-full border-collapse border border-black text-[9.5pt]">
            <thead>
              <tr className="bg-slate-100 font-bold text-center">
                <th className="border border-black px-2 py-1.5">STT</th>
                <th className="border border-black px-2 py-1.5">Mệnh giá (VNĐ)</th>
                <th className="border border-black px-2 py-1.5">Số tờ</th>
                <th className="border border-black px-2 py-1.5 text-right">Thành tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              {(voucher.denominations || []).map((row, idx) => {
                const denomVal = Number(row.value ?? row.denom ?? 0);
                const qtyVal = Number(row.qty ?? row.count ?? 0);
                const rowTotal = row.total !== undefined ? Number(row.total) : denomVal * qtyVal;
                return (
                  <tr key={denomVal || idx}>
                    <td className="border border-black px-2 py-1 text-center">{idx + 1}</td>
                    <td className="border border-black px-2 py-1 text-right font-mono">{denomVal.toLocaleString('vi-VN')}</td>
                    <td className="border border-black px-2 py-1 text-center font-mono">{qtyVal.toLocaleString('vi-VN')}</td>
                    <td className="border border-black px-2 py-1 text-right font-mono font-semibold">
                      {rowTotal.toLocaleString('vi-VN')}
                    </td>
                  </tr>
                );
              })}
              <tr className="font-bold bg-slate-50">
                <td colSpan={3} className="border border-black px-2 py-1.5 text-right">
                  Tổng tiền thực tế kiểm kê tại két:
                </td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">
                  {Number(voucher.actual_amount ?? voucher.actual_balance ?? amountNum).toLocaleString('vi-VN')} ₫
                </td>
              </tr>
              <tr>
                <td colSpan={3} className="border border-black px-2 py-1.5 text-right">
                  Số dư Sổ quỹ (S07-DN) tại thời điểm kiểm kê:
                </td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">
                  {Number(voucher.book_amount ?? voucher.book_balance ?? 0).toLocaleString('vi-VN')} ₫
                </td>
              </tr>
              <tr className="font-bold">
                <td colSpan={3} className="border border-black px-2 py-1.5 text-right">
                  Chênh lệch (Thực tế − Sổ sách):
                </td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">
                  {Number(voucher.diff_amount || 0).toLocaleString('vi-VN')} ₫
                </td>
              </tr>
            </tbody>
          </table>
          <p className="text-[10pt] italic">Viết bằng chữ: {amountWords}</p>
        </div>
      ) : isReconcile ? (
        <div className="space-y-4 text-[10pt]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-black p-3 font-sans text-[9.5pt]">
            <div>
              <p><b>Bên A (Đơn vị lập):</b> {companyName}</p>
              {companyTaxCode && <p><b>MST Bên A:</b> <span className="font-mono">{companyTaxCode}</span></p>}
              <p><b>Kỳ đối chiếu:</b> {voucher.period_label || `Tháng ${monthStr}/${yearStr}`}</p>
            </div>
            <div>
              <p><b>Bên B ({voucher.account_code === '331' ? 'Nhà cung cấp' : 'Khách hàng'}):</b> {voucher.partner_name || '...'}</p>
              {voucher.partner_tax_code && <p><b>MST Bên B:</b> <span className="font-mono">{voucher.partner_tax_code}</span></p>}
              <p><b>Tài khoản đối chiếu:</b> <span className="font-mono font-bold">{voucher.account_code ? `TK ${voucher.account_code}` : 'Chưa chọn TK'}</span></p>
            </div>
          </div>

          <p className="text-[10pt]">{voucher.reason || 'Hai bên cùng thống nhất đối chiếu số liệu công nợ phát sinh và số dư chốt kỳ như sau:'}</p>

          <table className="w-full border-collapse border border-black text-[9.5pt]">
            <thead>
              <tr className="bg-slate-100 font-bold text-center">
                <th className="border border-black px-2 py-1.5">Chỉ tiêu công nợ</th>
                <th className="border border-black px-2 py-1.5 text-right">Số tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-black px-2 py-1.5">1. Số dư đầu kỳ</td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">{Number(voucher.opening_balance || 0).toLocaleString('vi-VN')} ₫</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1.5">2. Phát sinh tăng trong kỳ ({voucher.account_code === '331' ? 'Mua hàng / Hóa đơn' : 'Bán hàng / Hóa đơn'})</td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">{Number(voucher.period_increase || 0).toLocaleString('vi-VN')} ₫</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1.5">3. Đã thanh toán / Giảm trừ trong kỳ</td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">{Number(voucher.period_decrease || 0).toLocaleString('vi-VN')} ₫</td>
              </tr>
              <tr className="font-bold bg-slate-50">
                <td className="border border-black px-2 py-1.5">4. Số dư công nợ cuối kỳ còn phải {voucher.account_code === '331' ? 'trả' : 'thu'}</td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">{amountNum.toLocaleString('vi-VN')} ₫</td>
              </tr>
            </tbody>
          </table>

          {Array.isArray(voucher.lines) && voucher.lines.length > 0 && (
            <table className="w-full border-collapse border border-black text-[9pt]">
              <thead>
                <tr className="bg-slate-100 font-bold text-center">
                  <th className="border border-black px-2 py-1">STT</th>
                  <th className="border border-black px-2 py-1">Ngày CT</th>
                  <th className="border border-black px-2 py-1">Số CT / HĐ</th>
                  <th className="border border-black px-2 py-1 text-left">Diễn giải</th>
                  <th className="border border-black px-2 py-1 text-right">Giá trị (VNĐ)</th>
                </tr>
              </thead>
              <tbody>
                {voucher.lines.map((ln, idx) => (
                  <tr key={idx}>
                    <td className="border border-black px-2 py-1 text-center">{idx + 1}</td>
                    <td className="border border-black px-2 py-1 text-center font-mono">{ln.date || ln.entry_date || ''}</td>
                    <td className="border border-black px-2 py-1 text-center font-mono">{ln.doc_no || ln.voucher_no || ''}</td>
                    <td className="border border-black px-2 py-1">{ln.description || ''}</td>
                    <td className="border border-black px-2 py-1 text-right font-mono">{Number(ln.amount || 0).toLocaleString('vi-VN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <p className="text-[10pt]">
            Số tiền còn lại viết bằng chữ: <i className="font-semibold">{amountWords}</i>
          </p>
        </div>
      ) : isWarehouse ? (
        <div className="space-y-4 text-[10pt]">
          <div className="space-y-1.5 text-[10pt]">
            <div className="flex items-baseline">
              <span className="w-48 shrink-0 font-medium">
                {vType === 'PNK' || vType === 'NK' ? 'Họ và tên người giao:' : 'Họ và tên người nhận:'}
              </span>
              <span className="font-bold border-b border-dotted border-slate-400 flex-1">{voucher.partner_name || '...'}</span>
            </div>
            <div className="flex items-baseline">
              <span className="w-48 shrink-0 font-medium">Theo hóa đơn / chứng từ số:</span>
              <span className="font-mono border-b border-dotted border-slate-400 flex-1">
                {voucher.source_ref_id || voucher.attached_docs_note || voucher.voucher_no}
              </span>
            </div>
            <div className="flex items-baseline">
              <span className="w-48 shrink-0 font-medium">Nhập / Xuất tại kho:</span>
              <span className="border-b border-dotted border-slate-400 flex-1">{stationName || voucher.station_id || 'Kho chính'}</span>
            </div>
          </div>

          <table className="w-full border-collapse border border-black text-[9.5pt]">
            <thead>
              <tr className="bg-slate-100 font-bold text-center">
                <th className="border border-black px-2 py-1.5">STT</th>
                <th className="border border-black px-2 py-1.5 text-left">Tên nhãn hiệu, quy cách, phẩm chất VTHH</th>
                <th className="border border-black px-2 py-1.5">ĐVT</th>
                <th className="border border-black px-2 py-1.5 text-right">Số lượng</th>
                <th className="border border-black px-2 py-1.5 text-right">Đơn giá (VNĐ)</th>
                <th className="border border-black px-2 py-1.5 text-right">Thành tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              {warehouseItems.map((it, idx) => (
                <tr key={idx}>
                  <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
                  <td className="border border-black px-2 py-1.5 font-medium">{it.item_name}</td>
                  <td className="border border-black px-2 py-1.5 text-center">{it.unit || 'Lít'}</td>
                  <td className="border border-black px-2 py-1.5 text-right font-mono">{Number(it.actual_qty ?? it.doc_qty ?? 0).toLocaleString('vi-VN')}</td>
                  <td className="border border-black px-2 py-1.5 text-right font-mono">{Number(it.unit_price || 0).toLocaleString('vi-VN')}</td>
                  <td className="border border-black px-2 py-1.5 text-right font-mono font-bold">{Number(it.amount || 0).toLocaleString('vi-VN')}</td>
                </tr>
              ))}
              <tr className="font-bold bg-slate-50">
                <td colSpan={5} className="border border-black px-2 py-1.5 text-right uppercase">Cộng giá trị hàng hóa:</td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">{amountNum.toLocaleString('vi-VN')} ₫</td>
              </tr>
            </tbody>
          </table>
          <p className="text-[10pt]">
            Tổng số tiền viết bằng chữ: <i className="font-semibold">{amountWords}</i>
          </p>
        </div>
      ) : isJournalNvk ? (
        <div className="space-y-4 text-[10pt]">
          <div className="space-y-1.5">
            <div className="flex items-baseline">
              <span className="w-44 shrink-0 font-medium">Nội dung nghiệp vụ:</span>
              <span className="font-semibold border-b border-dotted border-slate-400 flex-1">{voucher.reason || voucher.description || '...'}</span>
            </div>
            {voucher.partner_name && (
              <div className="flex items-baseline">
                <span className="w-44 shrink-0 font-medium">Đối tượng liên quan:</span>
                <span className="font-bold border-b border-dotted border-slate-400 flex-1">{voucher.partner_name}</span>
              </div>
            )}
          </div>

          <table className="w-full border-collapse border border-black text-[9.5pt]">
            <thead>
              <tr className="bg-slate-100 font-bold text-center">
                <th className="border border-black px-2 py-1.5 w-10">STT</th>
                <th className="border border-black px-2 py-1.5 text-left">Trích yếu nội dung hạch toán</th>
                <th className="border border-black px-2 py-1.5 w-20">TK Nợ</th>
                <th className="border border-black px-2 py-1.5 w-20">TK Có</th>
                <th className="border border-black px-2 py-1.5 w-24">Đơn vị / ĐT</th>
                <th className="border border-black px-2 py-1.5 text-right w-32">Số tiền (VNĐ)</th>
              </tr>
            </thead>
            <tbody>
              {nvkLines.map((ln, idx) => (
                <tr key={idx}>
                  <td className="border border-black px-2 py-1.5 text-center">{idx + 1}</td>
                  <td className="border border-black px-2 py-1.5">{ln.description || voucher.reason}</td>
                  <td className="border border-black px-2 py-1.5 text-center font-mono font-bold">{ln.debit_account}</td>
                  <td className="border border-black px-2 py-1.5 text-center font-mono font-bold">{ln.credit_account}</td>
                  <td className="border border-black px-2 py-1.5 text-center text-[8.5pt]">{ln.partner_name || ln.station_code || 'VP'}</td>
                  <td className="border border-black px-2 py-1.5 text-right font-mono font-semibold">{Number(ln.amount || 0).toLocaleString('vi-VN')}</td>
                </tr>
              ))}
              <tr className="font-bold bg-slate-50">
                <td colSpan={5} className="border border-black px-2 py-1.5 text-right uppercase">Tổng cộng phát sinh:</td>
                <td className="border border-black px-2 py-1.5 text-right font-mono">{amountNum.toLocaleString('vi-VN')} ₫</td>
              </tr>
            </tbody>
          </table>
          <p className="text-[10pt]">
            Viết bằng chữ: <i className="font-semibold">{amountWords}</i>
          </p>
        </div>
      ) : isBankCredit || isBankDebitUnc ? (
        <div className="space-y-4 text-[10.5pt]">
          <div className="border border-black p-3 space-y-2">
            <div className="flex items-baseline">
              <span className="w-52 shrink-0 font-semibold">
                {isBankCredit ? 'Đơn vị thụ hưởng (Nhận tiền):' : 'Đơn vị trả tiền (Trích tài khoản):'}
              </span>
              <span className="font-bold uppercase flex-1 border-b border-dotted border-slate-400">{companyName}</span>
            </div>
            <div className="flex items-baseline">
              <span className="w-52 shrink-0 font-semibold">Số tài khoản / Ký hiệu NH:</span>
              <span className="font-mono font-bold flex-1 border-b border-dotted border-slate-400">
                {matchedBankConfig?.account_no ? `${maskBankAccount(matchedBankConfig.account_no)} — ${matchedBankConfig.bank_name}` : bankAccCode || 'Chưa chọn TK'}
              </span>
            </div>
            <div className="flex items-baseline">
              <span className="w-52 shrink-0 font-semibold">
                {isBankCredit ? 'Đối tượng chuyển tiền:' : 'Đơn vị thụ hưởng (Nhận tiền):'}
              </span>
              <span className="font-bold flex-1 border-b border-dotted border-slate-400">{voucher.partner_name || 'Đối tác giao dịch'}</span>
            </div>
            {voucher.partner_tax_code && (
              <div className="flex items-baseline">
                <span className="w-52 shrink-0 font-semibold">Mã số thuế đối tác:</span>
                <span className="font-mono flex-1 border-b border-dotted border-slate-400">{voucher.partner_tax_code}</span>
              </div>
            )}
            <div className="flex items-baseline">
              <span className="w-52 shrink-0 font-semibold">Nội dung thanh toán:</span>
              <span className="flex-1 border-b border-dotted border-slate-400">{voucher.reason || '...'}</span>
            </div>
            <div className="flex items-baseline">
              <span className="w-52 shrink-0 font-semibold">Số tiền bằng số:</span>
              <span className="font-mono font-bold text-base flex-1 border-b border-dotted border-slate-400">
                {amountNum.toLocaleString('vi-VN')} VNĐ
              </span>
            </div>
            <div className="flex items-baseline">
              <span className="w-52 shrink-0 font-semibold">Số tiền bằng chữ:</span>
              <span className="italic font-semibold flex-1 border-b border-dotted border-slate-400">{amountWords}</span>
            </div>
          </div>
        </div>
      ) : (
        /* PHIẾU THU (01-TT) / PHIẾU CHI (02-TT) */
        <div className="space-y-2 text-[10.5pt] my-5">
          <div className="flex items-baseline">
            <span className="w-48 shrink-0 font-medium">
              {vType === 'PC' ? 'Họ và tên người nhận tiền:' : 'Họ và tên người nộp tiền:'}
            </span>
            <span className="font-bold text-black border-b border-dotted border-slate-400 flex-1 pb-0.5">{voucher.partner_name || '...'}</span>
          </div>
          <div className="flex items-baseline">
            <span className="w-48 shrink-0 font-medium">Địa chỉ / Bộ phận:</span>
            <span className="border-b border-dotted border-slate-400 flex-1 pb-0.5 text-slate-800">{voucher.partner_address || companyName}</span>
          </div>
          {voucher.partner_tax_code && (
            <div className="flex items-baseline">
              <span className="w-48 shrink-0 font-medium">Mã số thuế:</span>
              <span className="font-mono font-semibold border-b border-dotted border-slate-400 flex-1 pb-0.5">{voucher.partner_tax_code}</span>
            </div>
          )}
          <div className="flex items-baseline">
            <span className="w-48 shrink-0 font-medium">{vType === 'PC' ? 'Lý do chi:' : 'Lý do nộp:'}</span>
            <span className="border-b border-dotted border-slate-400 flex-1 pb-0.5 text-slate-800">{voucher.reason || '...'}</span>
          </div>
          <div className="flex items-baseline">
            <span className="w-48 shrink-0 font-medium">Số tiền:</span>
            <span className="font-mono font-bold text-base text-black border-b border-dotted border-slate-400 flex-1 pb-0.5">
              {amountNum.toLocaleString('vi-VN')} VNĐ
            </span>
          </div>
          <div className="flex items-baseline">
            <span className="w-48 shrink-0 font-medium">Viết bằng chữ:</span>
            <span className="italic font-medium text-black border-b border-dotted border-slate-400 flex-1 pb-0.5">{amountWords}</span>
          </div>
          <div className="flex items-baseline">
            <span className="w-48 shrink-0 font-medium">Kèm theo:</span>
            <span className="border-b border-dotted border-slate-400 flex-1 pb-0.5 text-slate-700 italic">
              {voucher.attached_docs_count || 1} chứng từ gốc ({voucher.attached_docs_note || 'Bảng kê / Hóa đơn đính kèm'})
            </span>
          </div>
          {vType === 'PC' && (
            <div className="pt-2 text-[10pt] italic text-slate-800">
              Đã nhận đủ số tiền (viết bằng chữ): .................................................................................................................................................
            </div>
          )}
        </div>
      )}

      {/* Ảnh đính kèm (nếu có, ẩn khi in giấy trắng hoặc để print:hidden theo chuẩn) */}
      {Array.isArray(voucher.attached_image_urls) && voucher.attached_image_urls.length > 0 && (
        <div className="my-4 p-3 bg-slate-50 rounded-xl border border-slate-200 print:hidden">
          <p className="text-xs font-bold text-slate-700 mb-2 flex items-center gap-1.5 font-sans">
            <i className="ph ph-paperclip" /> Ảnh chụp chứng từ gốc đính kèm ({voucher.attached_image_urls.length} tệp)
          </p>
          <div className="flex flex-wrap gap-2">
            {voucher.attached_image_urls.map((imgUrl, i) => (
              <a key={i} href={imgUrl} target="_blank" rel="noopener noreferrer" className="block w-20 h-20 rounded-lg overflow-hidden border border-slate-200 hover:opacity-80">
                <img src={imgUrl} alt="Chứng từ gốc" className="w-full h-full object-cover" />
              </a>
            ))}
          </div>
        </div>
      )}

      {/* Khối Chữ Ký Cấu Hình Động Theo Loại Chứng Từ */}
      <div className="mt-8 pt-4 break-inside-avoid print:break-inside-avoid">
        <div className="text-right text-[10pt] italic font-sans mb-3 text-slate-700">
          Ngày {dayStr} tháng {monthStr} năm {yearStr}
        </div>
        <div className={`grid ${sigGridClass} text-center font-sans text-[9pt]`}>
          {sigCols.map((col, idx) => (
            <div key={idx}>
              <p className="font-bold text-slate-900">{col.role}</p>
              <p className="italic text-[8pt] text-slate-500">{col.hint}</p>
              <div className="h-16" />
              <p className="font-bold text-slate-900">{signatories[col.key] || ''}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
