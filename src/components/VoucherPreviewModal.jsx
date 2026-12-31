import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toPng } from 'html-to-image';
import UnifiedPrintTemplate from './UnifiedPrintTemplate';
import { useData } from '../contexts/DataContext';
import { useAuth } from '../contexts/AuthContext';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';
import { getTodayVN } from '../utils/vnDate';
import { validatePrintDocumentReadiness } from '../utils/appSafetyGuards';
import { normalizeInvoiceLineItems } from '../utils/invoiceItemNormalizer';
import { getDirectorSealSignedUrl } from '../services/fuelProcurementService';
import BrandLogo from './BrandLogo';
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

export default function VoucherPreviewModal({ isOpen, onClose, voucherNo, voucherData }) {
  const {
    voucherVault = [],
    allJournalEntries = [],
    salesInvoices = [],
    purchaseInvoices = [],
    itemsCatalog = [],
    systemConfig,
    stations = [],
  } = useData() || {};
  const { userProfile } = useAuth() || {};
  const [printBlockedMsg, setPrintBlockedMsg] = useState('');
  const [exportingPng, setExportingPng] = useState(false);
  const sheetRef = useRef(null);
  const hasZone2Stations = useMemo(
    () => (stations || []).some((st) => Number(st?.region_zone) === 2 || st?.price_zone === 'ZONE_2'),
    [stations]
  );
  const [directorSealUrl, setDirectorSealUrl] = useState('');
  const sealPath =
    systemConfig?.companyLegal?.directorSealPath ||
    systemConfig?.companyLegal?.director_seal_path ||
    '';

  useEffect(() => {
    let cancelled = false;
    if (!isOpen || !sealPath) {
      setDirectorSealUrl('');
      return () => {
        cancelled = true;
      };
    }
    getDirectorSealSignedUrl(sealPath, 300).then((res) => {
      if (!cancelled) setDirectorSealUrl(res?.signedUrl || '');
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, sealPath]);

  const activeVoucher = useMemo(() => {
    const attachInvoiceItems = (v) => {
      if (!v) return null;
      if (Array.isArray(v.items) && v.items.length > 0) return v;
      const vType = String(v.voucher_type || '').toUpperCase();
      if (vType !== 'HDB' && vType !== 'HDM') return v;
      const vId = String(v.id || '');
      const vNo = String(v.voucher_no || voucherNo || '').trim().toUpperCase();
      const list = vType === 'HDB' ? salesInvoices : purchaseInvoices;
      const linkedInv = (Array.isArray(list) ? list : []).find(
        (inv) =>
          (vId && String(inv.voucher_id || '') === vId) ||
          (vNo && String(inv.voucher_no || '').trim().toUpperCase() === vNo)
      );
      if (!linkedInv) return v;
      const normItems = normalizeInvoiceLineItems(linkedInv, { itemsCatalog });
      if (normItems.length === 0) return v;
      return {
        ...v,
        items: normItems.map((it) => ({
          item_code: it.item_code || '',
          item_name: it.item_name,
          unit: it.unit || 'Lít',
          quantity: it.raw_qty,
          unit_price: it.exact_unit_price,
          amount: it.amount,
        })),
      };
    };

    if (voucherData) return attachInvoiceItems(voucherData);
    if (!voucherNo) return null;

    const fromVault = voucherVault.find(
      (v) =>
        (v.voucher_no || '').trim().toUpperCase() === voucherNo.trim().toUpperCase() || v.id === voucherNo
    );
    if (fromVault) return attachInvoiceItems(fromVault);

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

      return attachInvoiceItems({
        id: first.voucher_id || first.id,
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
      });
    }

    return null;
  }, [voucherData, voucherNo, voucherVault, allJournalEntries, salesInvoices, purchaseInvoices, itemsCatalog]);

  const legalInfo = systemConfig?.companyLegal || {};
  const companyLegalName = legalInfo.companyName || legalInfo.shortName || '';
  const directorName = legalInfo.signatories?.director || legalInfo.directorName || '';

  const stationName = useMemo(() => {
    const st = (stations || []).find(
      (s) =>
        s.id === activeVoucher?.station_id ||
        s.code === activeVoucher?.station_id ||
        s.station_code === activeVoucher?.station_id
    );
    return st?.station_name || st?.name || activeVoucher?.station_id || companyLegalName;
  }, [stations, activeVoucher, companyLegalName]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const vTypeUpper = String(activeVoucher?.voucher_type || '').toUpperCase();
  const typeConfig = VOUCHER_TYPE_NAMES[vTypeUpper] || {
    title: 'CHỨNG TỪ KẾ TOÁN',
    code: 'Mẫu TT99/2025/TT-BTC',
    legalRef: 'Thông tư số 99/2025/TT-BTC',
  };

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

  const handleExportPng = async () => {
    if (!sheetRef.current || exportingPng) return;
    setExportingPng(true);
    try {
      const dataUrl = await toPng(sheetRef.current, {
        pixelRatio: 2.4,
        backgroundColor: '#ffffff',
        cacheBust: true,
      });
      const safeCode = String(activeVoucher?.voucher_no || voucherNo || 'chung_tu').replace(/[^a-zA-Z0-9_-]/g, '_');
      const link = document.createElement('a');
      link.download = `${safeCode}.png`;
      link.href = dataUrl;
      link.click();
    } finally {
      setExportingPng(false);
    }
  };

  const rawDateStr = String(activeVoucher?.voucher_date || getTodayVN()).slice(0, 10);
  const dateParts = rawDateStr.split('-');
  const yearStr = dateParts[0] || String(new Date().getFullYear());
  const monthStr = (dateParts[1] || '01').padStart(2, '0');
  const dayStr = (dateParts[2] || '01').padStart(2, '0');

  const isBankCredit = vTypeUpper === 'BC';
  const isBankDebitUnc = vTypeUpper === 'BN' || vTypeUpper === 'UNC';
  const bankAccCode = isBankCredit ? activeVoucher?.debit_account : isBankDebitUnc ? activeVoucher?.credit_account : '';
  const matchedBankConfig = (legalInfo.bankAccounts || systemConfig?.bankingAndCredit?.bankAccounts || []).find(
    (b) => b.sub_account === bankAccCode || b.account_no === bankAccCode
  );

  const modalNode = (
    <div
      id="voucher-preview-print-portal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      className="fixed inset-0 z-[200] flex flex-col items-center justify-start p-3 sm:p-5 bg-[#12232B]/55 overflow-y-auto print:static print:inset-auto print:p-0 print:bg-white print:block"
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 0; }
          body > *:not(#voucher-preview-print-portal) { display: none !important; }
          #voucher-preview-print-portal {
            position: static !important;
            display: block !important;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: visible !important;
          }
          #voucher-preview-print-root {
            width: 210mm !important;
            margin: 0 !important;
            box-shadow: none !important;
            border: none !important;
          }
        }
      `}</style>

      {/* Thanh công cụ in (Ẩn khi In — luôn cố định shrink-0 + sticky để không bị ẩn nút Đóng) */}
      <div className="shrink-0 sticky top-0 z-20 w-full max-w-[210mm] bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] shadow-md mb-3 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[var(--surface-muted)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
              <i className="ph ph-file-text text-[16px] leading-none" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="erp-card-title truncate">
                {typeConfig.title}:{' '}
                <span className="erp-mono text-[var(--teal)]">{activeVoucher?.voucher_no || voucherNo}</span>
              </h3>
              <p className="text-[11px] leading-4 text-[var(--mute)]">
                Chuẩn Nghị định 30/2020/NĐ-CP &amp; Thông tư 99/2025/TT-BTC
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={exportingPng ? 'ph-spinner' : 'ph-image'}
              disabled={exportingPng || !printReadiness.allowed}
              onClick={handleExportPng}
            >
              {exportingPng ? 'Đang xuất...' : 'Tải ảnh PNG (Zalo)'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon="ph-printer"
              disabled={!printReadiness.allowed}
              onClick={handlePrint}
            >
              In A4 / PDF
            </Button>
            <Button variant="secondary" size="sm" icon="ph-x" onClick={onClose} aria-label="Đóng xem trước chứng từ">
              Đóng
            </Button>
          </div>
        </div>
        {(!printReadiness.allowed || printBlockedMsg) && (
          <div className="mx-4 my-2.5 p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[12px] font-medium">
            {printBlockedMsg || printReadiness.message}
          </div>
        )}
      </div>

      {/* Bản in Khổ A4: Quyết Định Giá (NĐ 30/2020) hoặc Chứng từ Kế toán (TT99/2025) */}
      <div
        id="voucher-preview-print-root"
        ref={sheetRef}
        className="shrink-0 border border-slate-300 shadow-sm print:border-none print:shadow-none bg-white"
      >
        {vTypeUpper === 'QDDG' ? (
          <div
            className="legal-a4-doc bg-white text-black mx-auto"
            style={{
              fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
              fontSize: '12.5pt',
              lineHeight: '1.45',
              width: '210mm',
              minHeight: '296mm',
              padding: '15mm 15mm 15mm 20mm',
              boxSizing: 'border-box',
            }}
          >
            {/* Dải nhận diện thương hiệu Công văn (Logo + Pháp nhân) */}
            <div className="flex items-center justify-between gap-4 pb-2.5 border-b-[3px] border-[#0F294A] break-inside-avoid">
              <div className="flex items-center gap-3 min-w-0">
                <BrandLogo size="print" hideIfEmpty className="!h-11 max-w-[105px] shrink-0" />
                <div className="min-w-0">
                  <p className="font-bold text-[11pt] uppercase text-[#0F294A] leading-tight">{companyLegalName}</p>
                  {legalInfo?.address && (
                    <p className="text-[9pt] text-slate-700 leading-snug">Đ/c: {legalInfo.address}</p>
                  )}
                  <p className="text-[9pt] text-slate-700 leading-snug">
                    {legalInfo?.taxCode ? `MST: ${legalInfo.taxCode}` : ''}
                    {legalInfo?.taxCode && legalInfo?.phone ? '  •  ' : ''}
                    {legalInfo?.phone ? `ĐT: ${legalInfo.phone}` : ''}
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded bg-[#0F294A] text-white text-[8.5pt] font-bold uppercase tracking-wider shrink-0">
                Văn bản điều hành giá
              </span>
            </div>
            <div className="h-[2px] bg-[#D97706] mb-3.5" />

            {/* Đầu trang 2 cột chuẩn hành chính Nghị định 30/2020/NĐ-CP */}
            <div className="flex justify-between items-start gap-4 pb-3 break-inside-avoid">
              <div className="flex-1 min-w-0 text-center pr-2">
                <p className="font-bold text-[10.5pt] uppercase leading-[1.3] text-[#0F294A]">{companyLegalName}</p>
                <div className="w-36 border-b border-[#0F294A] mx-auto mt-1 mb-1.5" />
                <p className="text-[11pt]">
                  Số: <b className="text-[#0F294A]">{activeVoucher?.voucher_no || 'QĐDG'}</b>
                </p>
              </div>

              <div className="shrink-0 text-center" style={{ minWidth: '82mm' }}>
                <p className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p>
                <p className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</p>
                <p className="text-[11pt] italic mt-2 whitespace-nowrap">
                  TP. Hồ Chí Minh, ngày {dayStr} tháng {monthStr} năm {yearStr}
                </p>
              </div>
            </div>

            {/* Tiêu đề Quyết định */}
            <div className="text-center mt-4 mb-4 space-y-1">
              <h1 className="text-[15.5pt] font-bold uppercase leading-tight text-[#0F294A] tracking-wider">QUYẾT ĐỊNH</h1>
              <p className="text-[12pt] font-bold">
                Về việc điều chỉnh giá bán lẻ xăng dầu tại hệ thống Cửa hàng Xăng dầu trực thuộc
              </p>
              <div className="w-40 border-b-[1.5px] border-[#D97706] mx-auto pt-1" />
              <p className="text-[12pt] font-bold uppercase pt-3 text-[#0F294A]">GIÁM ĐỐC {companyLegalName}</p>
            </div>

            {/* Phần căn cứ pháp lý */}
            <div className="space-y-1.5 text-[12pt] text-justify italic">
              <p>
                - Căn cứ Nghị định số 83/2014/NĐ-CP ngày 03/9/2014, Nghị định số 95/2021/NĐ-CP ngày 01/11/2021 và Nghị
                định số 80/2023/NĐ-CP ngày 17/11/2023 của Chính phủ về kinh doanh xăng dầu;
              </p>
              <p>
                - Căn cứ Công văn số{' '}
                <b className="not-italic">{activeVoucher?.bct_dispatch_no || '.../BCT-TTTN'}</b> ngày{' '}
                <b className="not-italic">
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

            <div className="text-center font-bold text-[12.5pt] uppercase my-4">QUYẾT ĐỊNH:</div>

            {/* Nội dung các Điều */}
            <div className="space-y-3 text-[12pt] text-justify">
              <p>
                <b>Điều 1.</b> Ban hành giá bán lẻ các mặt hàng xăng dầu áp dụng thống nhất tại hệ thống Cửa hàng Xăng
                dầu trực thuộc {companyLegalName} kể từ <b>{activeVoucher?.effective_time || '15h00'}</b> ngày{' '}
                <b>
                  {dayStr}/{monthStr}/{yearStr}
                </b>{' '}
                chi tiết như sau (Đã bao gồm Thuế BVMT và Thuế GTGT):
              </p>

              {/* Bảng giá trong Quyết định */}
              <table className="legal-table border border-[#0F294A] text-[10.5pt] my-2">
                <thead>
                  <tr className="bg-[#0F294A] text-white">
                    <th rowSpan={2} className={`border border-[#0F294A] px-2 py-2 text-center ${hasZone2Stations ? 'w-[30%]' : 'w-[40%]'}`}>
                      Tên mặt hàng
                    </th>
                    <th colSpan={3} className="border border-[#0F294A] px-1.5 py-1.5 text-center uppercase">
                      Đơn giá Vùng 1 (đồng/lít)
                    </th>
                    {hasZone2Stations && (
                      <th colSpan={3} className="border border-[#0F294A] px-1.5 py-1.5 text-center uppercase">
                        Đơn giá Vùng 2 (đồng/lít)
                      </th>
                    )}
                  </tr>
                  <tr className="bg-[#EBF3FA] text-[#0F294A]">
                    <th className={`border border-[#0F294A] px-1.5 py-1 text-center ${hasZone2Stations ? 'w-[11.5%]' : 'w-[20%]'}`}>Giá cũ</th>
                    <th className={`border border-[#0F294A] px-1.5 py-1 text-center ${hasZone2Stations ? 'w-[11.5%]' : 'w-[20%]'}`}>Giá mới</th>
                    <th className={`border border-[#0F294A] px-1.5 py-1 text-center ${hasZone2Stations ? 'w-[12%]' : 'w-[20%]'}`}>Tăng/Giảm</th>
                    {hasZone2Stations && (
                      <>
                        <th className="border border-[#0F294A] px-1.5 py-1 text-center w-[11.5%]">Giá cũ</th>
                        <th className="border border-[#0F294A] px-1.5 py-1 text-center w-[11.5%]">Giá mới</th>
                        <th className="border border-[#0F294A] px-1.5 py-1 text-center w-[12%]">Tăng/Giảm</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {(Array.isArray(activeVoucher?.items) ? activeVoucher.items : []).map((it, idx) => (
                    <tr key={idx} className={idx % 2 === 1 ? 'bg-[#F8FAFC]' : 'bg-white'}>
                      <td className="border border-[#0F294A]/70 px-2 py-1.5 font-bold text-left">{it.fuel_name}</td>
                      <td className="border border-[#0F294A]/70 px-1.5 py-1.5 legal-num">
                        {Number(it.zone1_old || 0).toLocaleString('vi-VN')}
                      </td>
                      <td className="border border-[#0F294A]/70 px-1.5 py-1.5 legal-num font-bold text-[#0F294A]">
                        {Number(it.zone1_new || 0).toLocaleString('vi-VN')}
                      </td>
                      <td
                        className={`border border-[#0F294A]/70 px-1.5 py-1.5 legal-num font-bold ${
                          Number(it.zone1_diff) > 0
                            ? 'text-[#C00000]'
                            : Number(it.zone1_diff) < 0
                            ? 'text-[#15803D]'
                            : ''
                        }`}
                      >
                        {Number(it.zone1_diff) > 0
                          ? `+${Number(it.zone1_diff).toLocaleString('vi-VN')}`
                          : Number(it.zone1_diff).toLocaleString('vi-VN')}
                      </td>
                      {hasZone2Stations && (
                        <>
                          <td className="border border-[#0F294A]/70 px-1.5 py-1.5 legal-num">
                            {Number(it.zone2_old || 0).toLocaleString('vi-VN')}
                          </td>
                          <td className="border border-[#0F294A]/70 px-1.5 py-1.5 legal-num font-bold text-[#0F294A]">
                            {Number(it.zone2_new || 0).toLocaleString('vi-VN')}
                          </td>
                          <td
                            className={`border border-[#0F294A]/70 px-1.5 py-1.5 legal-num font-bold ${
                              Number(it.zone2_diff) > 0
                                ? 'text-[#C00000]'
                                : Number(it.zone2_diff) < 0
                                ? 'text-[#15803D]'
                                : ''
                            }`}
                          >
                            {Number(it.zone2_diff) > 0
                              ? `+${Number(it.zone2_diff).toLocaleString('vi-VN')}`
                              : Number(it.zone2_diff).toLocaleString('vi-VN')}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>

              <p>
                <b>Điều 2.</b> Phòng Kinh doanh, Phòng Kế toán và Cửa hàng trưởng các Cửa hàng Xăng dầu trực thuộc chịu
                trách nhiệm tổ chức niêm yết công khai giá bán lẻ tại quầy thu ngân, trụ bơm và điều chỉnh đồng hồ tính
                tiền trên trụ bơm chính xác tại thời điểm quy định tại Điều 1.
              </p>

              <p>
                <b>Điều 3.</b> Quyết định này có hiệu lực thi hành kể từ thời điểm nêu tại Điều 1 và thay thế cho các
                văn bản điều chỉnh giá xăng dầu trước đây. Các Ông/Bà Trưởng các bộ phận liên quan và Cửa hàng trưởng
                các CHXD căn cứ Quyết định thi hành./.
              </p>
            </div>

            {/* Khối Nơi nhận & Chữ ký Giám Đốc chuẩn NĐ 30/2020 */}
            <div className="signature-block mt-8 pt-2 flex justify-between items-start gap-6 break-inside-avoid">
              <div className="text-[10.5pt] space-y-0.5">
                <p className="font-bold italic">Nơi nhận:</p>
                <p>- Như Điều 2 (để thực hiện);</p>
                <p>- Hội đồng Thành viên (để báo cáo);</p>
                <p>- Lưu: VT, KD, KT.</p>
              </div>

              <div className="text-center w-64">
                <p className="font-bold text-[11.5pt] uppercase text-[#0F294A]">GIÁM ĐỐC</p>
                <p className="italic text-[10pt] text-slate-600">(Ký, ghi rõ họ tên và đóng dấu)</p>
                <div className="h-24 flex items-center justify-center my-1">
                  {directorSealUrl ? (
                    <img
                      src={directorSealUrl}
                      alt="Con dấu và chữ ký Giám đốc"
                      crossOrigin="anonymous"
                      className="max-h-24 max-w-[180px] object-contain mix-blend-multiply select-none"
                    />
                  ) : null}
                </div>
                {directorName ? <p className="font-bold text-[12pt] uppercase">{directorName}</p> : null}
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
            sheetId="printable-voucher-sheet-modal"
          />
        )}
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
