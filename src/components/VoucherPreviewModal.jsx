import React, { useMemo, useState } from 'react';
import UnifiedPrintTemplate from './UnifiedPrintTemplate';
import { useData } from '../contexts/DataContext';
import { useAuth } from '../contexts/AuthContext';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';
import { getTodayVN } from '../utils/vnDate';
import { validatePrintDocumentReadiness } from '../utils/appSafetyGuards';
import { Button } from './ui/IndustrialUI';

const VOUCHER_TYPE_NAMES = {
  PT: { title: 'PHIẾU THU', code: 'Mẫu số 01 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  PC: { title: 'PHIẾU CHI', code: 'Mẫu số 02 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  BC: { title: 'GIẤY BÁO CÓ NGÂN HÀNG', code: 'Mẫu số 01 - NH', legalRef: 'Chứng từ Giao dịch Ngân hàng' },
  BN: { title: 'ỦY NHIỆM CHI / GIẤY BÁO NỢ', code: 'Mẫu số 02 - NH (UNC)', legalRef: 'Chứng từ Thanh toán Không dùng Tiền mặt' },
  UNC: { title: 'ỦY NHIỆM CHI / GIẤY BÁO NỢ', code: 'Mẫu số 02 - NH (UNC)', legalRef: 'Chứng từ Thanh toán Không dùng Tiền mặt' },
  HDM: { title: 'CHỨNG TỪ HẠCH TOÁN HÓA ĐƠN MUA VÀO', code: 'Mẫu số 01 - HĐM', legalRef: 'Thông tư số 99/2025/TT-BTC & NĐ 70/2025/NĐ-CP' },
  HDB: { title: 'CHỨNG TỪ HẠCH TOÁN HÓA ĐƠN BÁN RA', code: 'Mẫu số 02 - HĐB', legalRef: 'Thông tư số 99/2025/TT-BTC & NĐ 70/2025/NĐ-CP' },
  KKQ: { title: 'BIÊN BẢN KIỂM KÊ QUỸ TIỀN MẶT', code: 'Mẫu số 08a - TT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  NK: { title: 'PHIẾU NHẬP KHO', code: 'Mẫu số 01 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  PNK: { title: 'PHIẾU NHẬP KHO', code: 'Mẫu số 01 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  XK: { title: 'PHIẾU XUẤT KHO', code: 'Mẫu số 02 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  PXK: { title: 'PHIẾU XUẤT KHO', code: 'Mẫu số 02 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  BBKK: { title: 'BIÊN BẢN KIỂM KÊ HÀNG HÓA', code: 'Mẫu số 05 - VT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  TU: { title: 'GIẤY ĐỀ NGHỊ TẠM ỨNG', code: 'Mẫu số 03 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  QTTU: { title: 'GIẤY THANH TOÁN TIỀN TẠM ỨNG', code: 'Mẫu số 04 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  DNTT: { title: 'GIẤY ĐỀ NGHỊ THANH TOÁN', code: 'Mẫu số 05 - TT', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  NVK: { title: 'CHỨNG TỪ NGHIỆP VỤ KHÁC', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  PKT: { title: 'PHIẾU KẾ TOÁN', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  KHC: { title: 'CHỨNG TỪ KHẤU HAO / PHÂN BỔ CUỐI KỲ', code: 'Mẫu số 03 - NVK', legalRef: 'Thông tư số 99/2025/TT-BTC' },
  M16: { title: 'BẢNG CHỐT CA VẬN HÀNH TRỤ BƠM & KÉT SẮT M16', code: 'Mẫu BM - CHXD', legalRef: 'Quy chế Quản lý Nội bộ' },
  BBGC: { title: 'BIÊN BẢN GIAO NHẬN CA & ĐO BỒN', code: 'Mẫu BM - CHXD', legalRef: 'Quy chế Quản lý Nội bộ' },
  BBDCCN: { title: 'BIÊN BẢN ĐỐI CHIẾU CÔNG NỢ', code: 'Mẫu BBĐCCN', legalRef: 'Hợp đồng B2B' },
  BBBG: { title: 'BIÊN BẢN BÀN GIAO TRÁCH NHIỆM VẬT CHẤT', code: 'Mẫu BBBG-VC', legalRef: 'Nội quy & Quy chế Công ty' },
  CKBM: { title: 'BẢN CAM KẾT BẢO MẬT THÔNG TIN', code: 'Mẫu CKBM', legalRef: 'Nội quy & Quy chế Công ty' },
  QDDG: { title: 'QUYẾT ĐỊNH ĐIỀU CHỈNH GIÁ BÁN LẺ', code: 'QĐDG', legalRef: 'Nghị định 80/2023/NĐ-CP & Công văn Liên Bộ Công Thương - Tài chính' },
};

export default function VoucherPreviewModal({
  isOpen,
  onClose,
  voucherNo,
  voucherData,
}) {
  const { voucherVault = [], allJournalEntries = [], systemConfig, stations = [] } = useData() || {};
  const { userProfile } = useAuth() || {};
  const [printBlockedMsg, setPrintBlockedMsg] = useState('');

  // Tìm kiếm thông tin voucher trong kho voucherVault hoặc dựng nhanh từ allJournalEntries
  const activeVoucher = useMemo(() => {
    if (voucherData) return voucherData;
    if (!voucherNo) return null;

    // 1. Tìm trong voucherVault
    const fromVault = voucherVault.find(
      (v) => (v.voucher_no || '').trim().toUpperCase() === voucherNo.trim().toUpperCase() ||
             v.id === voucherNo
    );
    if (fromVault) return fromVault;

    // 2. Dựng nhanh từ allJournalEntries nếu là bút toán cũ
    const matchedEntries = allJournalEntries.filter(
      (e) => (e.voucher_no || '').trim().toUpperCase() === voucherNo.trim().toUpperCase()
    );

    if (matchedEntries.length > 0) {
      const first = matchedEntries[0];
      const totalAmount = matchedEntries.reduce((sum, e) => sum + Number(e.amount || 0), 0);
      const debits = [...new Set(matchedEntries.map((e) => e.debit_account).filter(Boolean))].join(', ');
      const credits = [...new Set(matchedEntries.map((e) => e.credit_account).filter(Boolean))].join(', ');

      let detectedType = 'NVK';
      const noUpper = (first.voucher_no || '').toUpperCase();
      if (noUpper.startsWith('PT')) detectedType = 'PT';
      else if (noUpper.startsWith('PC')) detectedType = 'PC';
      else if (noUpper.startsWith('BC')) detectedType = 'BC';
      else if (noUpper.startsWith('BN')) detectedType = 'BN';
      else if (noUpper.startsWith('UNC')) detectedType = 'UNC';
      else if (noUpper.startsWith('HDM')) detectedType = 'HDM';
      else if (noUpper.startsWith('HDB')) detectedType = 'HDB';
      else if (noUpper.startsWith('KHC')) detectedType = 'KHC';
      else if (noUpper.startsWith('PNK') || noUpper.startsWith('NK')) detectedType = 'PNK';
      else if (noUpper.startsWith('PXK') || noUpper.startsWith('XK')) detectedType = 'PXK';
      else if (noUpper.startsWith('PKT') || noUpper.startsWith('NVK')) detectedType = 'NVK';
      else if (noUpper.startsWith('M16')) detectedType = 'M16';
      else if (noUpper.startsWith('BBDCCN')) detectedType = 'BBDCCN';
      else if (noUpper.startsWith('QDDG') || noUpper.startsWith('QĐDG')) detectedType = 'QDDG';

      return {
        id: first.id,
        voucher_no: first.voucher_no || voucherNo,
        voucher_type: detectedType,
        voucher_date: first.entry_date || getTodayVN(),
        station_id: first.station_code || 'VP',
        partner_name: first.partner_name || first.description || 'Đối tác / Khách hàng giao dịch',
        partner_address: first.partner_address || '',
        partner_tax_code: first.partner_tax_code || '',
        reason: first.description || 'Giao dịch phát sinh theo chứng từ sổ cái kế toán',
        debit_account: debits || '',
        credit_account: credits || '',
        amount: totalAmount,
        amount_in_words: numberToVietnameseWords(totalAmount),
        lines: matchedEntries.map((m) => ({
          description: m.description,
          debit_account: m.debit_account,
          credit_account: m.credit_account,
          partner_name: m.partner_name || '',
          station_code: m.station_code || 'VP',
          amount: Number(m.amount || 0),
        })),
        attached_docs_count: matchedEntries.length,
        attached_docs_note: 'Kèm theo hóa đơn / bảng kê điện tử',
        doc_status: 'POSTED',
        source_ref_id: first.id,
        created_by: first.created_by || 'Kế toán tổng hợp',
      };
    }

    return null;
  }, [voucherData, voucherNo, voucherVault, allJournalEntries]);

  const legalInfo = systemConfig?.companyLegal || {};
  const companyLegalName = legalInfo.companyName || legalInfo.shortName || '';
  const companyTaxCode = legalInfo.taxCode || '';
  const companyAddress = legalInfo.address || '';

  const stationName = useMemo(() => {
    const st = (stations || []).find(
      (s) => s.id === activeVoucher?.station_id || s.code === activeVoucher?.station_id || s.station_code === activeVoucher?.station_id
    );
    return st?.station_name || st?.name || activeVoucher?.station_id || companyLegalName;
  }, [stations, activeVoucher, companyLegalName]);

  if (!isOpen) return null;

  const signatories = {
    director: legalInfo.signatories?.director || legalInfo.directorName || '',
    chiefAccountant: legalInfo.signatories?.chiefAccountant || legalInfo.chiefAccountantName || '',
    treasurer: legalInfo.signatories?.treasurer || '',
    preparer: legalInfo.signatories?.preparer || userProfile?.full_name || '',
  };

  const typeConfig = VOUCHER_TYPE_NAMES[activeVoucher?.voucher_type] || {
    title: 'CHỨNG TỪ KẾ TOÁN',
    code: 'Mẫu TT99/2025/TT-BTC',
    legalRef: 'Thông tư số 99/2025/TT-BTC',
  };

  const vTypeUpper = String(activeVoucher?.voucher_type || '').toUpperCase();
  const printReadiness = validatePrintDocumentReadiness({
    companyLegal: legalInfo,
    debitAccount:
      activeVoucher?.debit_account ||
      activeVoucher?.lines?.[0]?.debit_account ||
      activeVoucher?.cash_account ||
      activeVoucher?.account_code ||
      '',
    creditAccount:
      activeVoucher?.credit_account ||
      activeVoucher?.lines?.[0]?.credit_account ||
      activeVoucher?.account_code ||
      activeVoucher?.cash_account ||
      '',
    requireAccounts: !['QDDG', 'M16'].includes(vTypeUpper),
  });

  const handlePrint = () => {
    if (!printReadiness.allowed) {
      setPrintBlockedMsg(printReadiness.message || 'Thiếu dữ liệu bắt buộc trước khi in chứng từ.');
      return;
    }
    setPrintBlockedMsg('');
    window.print();
  };

  const rawDateStr = String(activeVoucher?.voucher_date || getTodayVN()).slice(0, 10);
  const dateParts = rawDateStr.split('-');
  const yearStr = dateParts[0] || String(new Date().getFullYear());
  const monthStr = (dateParts[1] || '01').padStart(2, '0');
  const dayStr = (dateParts[2] || '01').padStart(2, '0');

  const isBankCredit = activeVoucher?.voucher_type === 'BC';
  const isBankDebitUnc = activeVoucher?.voucher_type === 'BN' || activeVoucher?.voucher_type === 'UNC';
  const isCashCountSheet = activeVoucher?.voucher_type === 'KKQ';
  const bankAccCode = isBankCredit ? activeVoucher?.debit_account : isBankDebitUnc ? activeVoucher?.credit_account : '';
  const matchedBankConfig = (legalInfo.bankAccounts || systemConfig?.bankingAndCredit?.bankAccounts || []).find(
    (b) => b.sub_account === bankAccCode || b.account_no === bankAccCode
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#12232B]/40 overflow-y-auto print:p-0 print:bg-white print:static">
      <div className="relative w-full max-w-3xl bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] my-auto overflow-hidden print:border-none print:max-w-none print:w-full">
        {/* Modal Toolbar (Ẩn khi In) */}
        <div className="flex items-center justify-between px-4 py-3 bg-[var(--surface-muted)] border-b border-[var(--line)] print:hidden">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
              <i className="ph ph-file-text text-[16px] leading-none" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="erp-card-title truncate">
                Chi tiết & In chứng từ:{' '}
                <span className="erp-mono text-[var(--teal)]">{activeVoucher?.voucher_no || voucherNo}</span>
              </h3>
              <p className="text-[11px] leading-4 text-[var(--mute)]">
                Chuẩn Điều 16 Luật Kế toán & Thông tư 99/2025/TT-BTC
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="primary"
              size="lg"
              icon="ph-printer"
              disabled={!printReadiness.allowed}
              onClick={handlePrint}
            >
              In phiếu này (A4)
            </Button>
            <Button
              variant="secondary"
              size="lg"
              icon="ph-x"
              onClick={onClose}
              aria-label="Đóng xem trước chứng từ"
            >
              Đóng
            </Button>
          </div>
        </div>

        {(!printReadiness.allowed || printBlockedMsg) && (
          <div className="mx-4 mt-3 p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[13px] font-medium print:hidden">
            {printBlockedMsg || printReadiness.message}
          </div>
        )}

        {/* Bản in Khổ A4: Quyết Định Giá hoặc Chứng từ Kế toán TT99 */}
        {activeVoucher?.voucher_type === 'QDDG' ? (
          <div className="p-6 sm:p-10 bg-white text-slate-900 font-sans leading-relaxed text-xs print:p-0">
            <style>{`
              @page {
                size: A4 portrait;
                margin: 15mm 20mm;
              }
            `}</style>
            {/* Đầu trang 2 cột chuẩn hành chính Nghị định 30/2020/NĐ-CP */}
            <div className="flex justify-between items-start pb-4 border-b border-black">
              <div className="text-center space-y-1">
                <p className="font-bold text-xs uppercase text-slate-900">
                  {companyLegalName}
                </p>
                <p className="text-xs font-semibold text-slate-700">
                  Số: <span className="font-mono">{activeVoucher?.voucher_no || 'QĐDG-2611-01'}</span>
                </p>
              </div>

              <div className="text-center space-y-0.5">
                <p className="font-bold text-xs uppercase text-slate-900">
                  CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
                </p>
                <p className="text-xs font-bold text-slate-900 underline underline-offset-4">
                  Độc lập - Tự do - Hạnh phúc
                </p>
                <p className="text-[11px] italic text-slate-600 pt-1">
                  TP. Hồ Chí Minh, ngày {dayStr} tháng {monthStr} năm {yearStr}
                </p>
              </div>
            </div>

            {/* Tiêu đề Quyết định */}
            <div className="text-center my-6 space-y-1">
              <h1 className="text-base font-extrabold uppercase tracking-wide text-slate-900">
                QUYẾT ĐỊNH
              </h1>
              <p className="text-xs font-bold italic text-slate-800">
                Về việc điều chỉnh giá bán lẻ xăng dầu tại hệ thống Cửa hàng Xăng dầu trực thuộc
              </p>
              <p className="text-xs font-extrabold uppercase tracking-wider text-slate-900 pt-1">
                GIÁM ĐỐC {companyLegalName}
              </p>
            </div>

            {/* Phần căn cứ pháp lý */}
            <div className="space-y-1 text-xs text-justify leading-relaxed italic text-slate-700">
              <p>
                - Căn cứ Nghị định số 83/2014/NĐ-CP ngày 03/9/2014, Nghị định số 95/2021/NĐ-CP ngày 01/11/2021 và Nghị định số 80/2023/NĐ-CP ngày 17/11/2023 của Chính phủ về kinh doanh xăng dầu;
              </p>
              <p>
                - Căn cứ Công văn số <b className="font-mono text-slate-900 not-italic">{activeVoucher?.bct_dispatch_no || '9846/BCT-TTTN'}</b> ngày{' '}
                <b className="text-slate-900 not-italic">
                  {activeVoucher?.bct_dispatch_date
                    ? activeVoucher.bct_dispatch_date.split('-').reverse().join('/')
                    : `${dayStr}/${monthStr}/${yearStr}`}
                </b>{' '}
                của Liên Bộ Công Thương – Tài chính về việc điều hành kinh doanh xăng dầu;
              </p>
              <p>
                - Căn cứ Điều lệ tổ chức và hoạt động của {companyLegalName} và tình hình kinh doanh xăng dầu thực tế,
              </p>
            </div>

            <div className="text-center font-extrabold text-xs uppercase tracking-wide my-3 text-slate-900">
              QUYẾT ĐỊNH:
            </div>

            {/* Nội dung các Điều */}
            <div className="space-y-4 text-xs leading-relaxed text-slate-900 text-justify">
              <p>
                <b>Điều 1.</b> Ban hành giá bán lẻ các mặt hàng xăng dầu áp dụng thống nhất tại hệ thống Cửa hàng Xăng dầu trực thuộc {companyLegalName} kể từ <b>{activeVoucher?.effective_time || '15h00'}</b> chi tiết như sau (Đã bao gồm Thuế BVMT và Thuế GTGT):
              </p>

              {/* Bảng giá trong Quyết định */}
              <div className="overflow-x-auto my-2">
                <table className="w-full text-left border-collapse border border-black text-xs">
                  <thead>
                    <tr className="bg-slate-100 font-bold text-center">
                      <th rowSpan={2} className="border border-black p-2 text-left w-56">Tên Mặt Hàng</th>
                      <th colSpan={3} className="border border-black p-1.5 uppercase">Vùng 1 (đồng/lít)</th>
                      <th colSpan={3} className="border border-black p-1.5 uppercase">Vùng 2 (đồng/lít)</th>
                    </tr>
                    <tr className="bg-slate-50 font-bold text-center text-[11px]">
                      <th className="border border-black p-1 w-20">Giá cũ</th>
                      <th className="border border-black p-1 w-20">Giá mới</th>
                      <th className="border border-black p-1 w-20">Tăng/Giảm</th>
                      <th className="border border-black p-1 w-20">Giá cũ</th>
                      <th className="border border-black p-1 w-20">Giá mới</th>
                      <th className="border border-black p-1 w-20">Tăng/Giảm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(Array.isArray(activeVoucher?.items) ? activeVoucher.items : []).map((it, idx) => (
                      <tr key={idx} className="hover:bg-slate-50 text-slate-800">
                        <td className="border border-black p-1.5 font-semibold">{it.fuel_name}</td>
                        <td className="border border-black p-1.5 text-right font-mono">{Number(it.zone1_old || 0).toLocaleString('vi-VN')}</td>
                        <td className="border border-black p-1.5 text-right font-mono font-bold">{Number(it.zone1_new || 0).toLocaleString('vi-VN')}</td>
                        <td className="border border-black p-1.5 text-right font-mono font-semibold">
                          {Number(it.zone1_diff) > 0 ? `+${Number(it.zone1_diff).toLocaleString('vi-VN')}` : Number(it.zone1_diff).toLocaleString('vi-VN')}
                        </td>
                        <td className="border border-black p-1.5 text-right font-mono">{Number(it.zone2_old || 0).toLocaleString('vi-VN')}</td>
                        <td className="border border-black p-1.5 text-right font-mono font-bold">{Number(it.zone2_new || 0).toLocaleString('vi-VN')}</td>
                        <td className="border border-black p-1.5 text-right font-mono font-semibold">
                          {Number(it.zone2_diff) > 0 ? `+${Number(it.zone2_diff).toLocaleString('vi-VN')}` : Number(it.zone2_diff).toLocaleString('vi-VN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p>
                <b>Điều 2.</b> Phòng Kinh doanh, Kế toán, Cửa hàng trưởng các Cửa hàng Xăng dầu trực thuộc chịu trách nhiệm tổ chức niêm yết công khai tại quầy thu ngân, trụ bơm và điều chỉnh đồng hồ tính tiền trên trụ bơm chính xác tại thời điểm quy định tại Điều 1.
              </p>

              <p>
                <b>Điều 3.</b> Quyết định này có hiệu lực thi hành kể từ thời điểm nêu tại Điều 1 và thay thế cho các văn bản điều chỉnh giá xăng dầu trước đây. Các Ông/Bà Trưởng các bộ phận liên quan và Cửa hàng trưởng các CHXD căn cứ quyết định thi hành.
              </p>
            </div>

            {/* Khối chữ ký Giám Đốc */}
            <div className="mt-8 pt-4 flex justify-between items-start break-inside-avoid print:break-inside-avoid">
              <div className="text-[11px] space-y-0.5 text-slate-600">
                <p className="font-bold uppercase text-slate-800">Nơi nhận:</p>
                <p>- Như Điều 2 (để thực hiện);</p>
                <p>- Hội đồng Thành viên (để báo cáo);</p>
                <p>- Lưu: VT, KD, KT.</p>
              </div>

              <div className="text-center font-sans space-y-1 w-64">
                <p className="font-bold text-xs uppercase text-slate-900">
                  {companyLegalName}
                </p>
                <p className="font-extrabold text-xs uppercase tracking-wide text-slate-900">
                  GIÁM ĐỐC
                </p>
                <p className="italic text-slate-500 text-xs">
                  (Ký, ghi rõ họ tên và đóng dấu)
                </p>
                <div className="h-24" />
              </div>
            </div>
          </div>
        ) : (
          <UnifiedPrintTemplate
            voucher={activeVoucher}
            companyLegal={legalInfo}
            stationName={stationName}
            matchedBankConfig={matchedBankConfig}
            currentUser={userProfile}
          />
        )}
      </div>
    </div>
  );
}
