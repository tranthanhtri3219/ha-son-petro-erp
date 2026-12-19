import React from 'react';
import BrandLogo from './BrandLogo';
import { COMPANY_LEGAL_INFO, useData } from '../contexts/DataContext';
import { isSupabaseMode } from '../utils/dataMode';

/**
 * Component Header chuẩn mực in ấn khổ A4 cho các biểu mẫu TT99/2025/TT-BTC và BBĐCCN
 * - Thiết kế tối ưu nhận diện thương hiệu và thể thức văn bản hành chính Việt Nam (Nghị định 30/2020/NĐ-CP):
 *   + Logo đặt ở dòng trên góc trái thanh lịch, không chèn ép ngang hàng làm co hẹp tên công ty.
 *   + Tên doanh nghiệp, MST, Địa chỉ căn lề trái chuẩn xác (Flush Left) chiếm trọn độ rộng cột.
 *   + Hỗ trợ các chế độ logo: 'both' (trên đầu + chìm), 'top' (chỉ trên đầu), 'watermark' (chỉ in chìm), 'none' (thuần chữ).
 */
export default function PrintCompanyHeader({
  voucherCode,
  legalRef,
  voucherNo,
  scope,
  isNationalMotto = false,
  dateStr,
  logoStyle,
  className = '',
}) {
  const { systemConfig } = useData() || {};
  const isSupa = isSupabaseMode();
  const companyName = systemConfig?.companyLegal?.companyName || (!isSupa ? COMPANY_LEGAL_INFO?.name : '') || '';
  const taxCode = systemConfig?.companyLegal?.taxCode || (!isSupa ? COMPANY_LEGAL_INFO?.taxCode : '') || '';
  const address = systemConfig?.companyLegal?.address || (!isSupa ? COMPANY_LEGAL_INFO?.address : '') || '';
  const phone = systemConfig?.companyLegal?.phone || '';
  const hotline = systemConfig?.companyLegal?.hotline || '';

  // Lấy kiểu logo từ props hoặc từ localStorage (mặc định là 'logo_header')
  const activeLogoStyle =
    logoStyle ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('hsp_print_logo_style') || 'logo_header'
      : 'logo_header');

  const showTopLogo =
    activeLogoStyle === 'both' ||
    activeLogoStyle === 'top' ||
    activeLogoStyle === 'logo_header';

  return (
    <div
      className={`legal-a4-doc flex justify-between items-start gap-4 pb-3 border-b border-black text-black leading-snug break-inside-avoid print:break-inside-avoid ${className}`.trim()}
      style={{
        fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      {/* Khối bên trái: Pháp nhân công ty chuẩn lề trái theo NĐ 30/2020 & TT 99/2025 */}
      <div className="flex-1 min-w-0 pr-2 text-left flex flex-col items-start">
        {showTopLogo && (
          <BrandLogo
            size="sm"
            hideIfEmpty
            className="mb-1.5 h-7 print:h-7 w-auto object-contain"
          />
        )}
        <div className="flex flex-col w-full">
          <p className="font-bold uppercase text-[11pt] leading-[1.3] text-black">
            {companyName || 'Chưa cấu hình pháp nhân công ty'}
          </p>
          <p className="text-[10pt] text-black mt-0.5 leading-[1.35]">
            Mã số thuế: <b className="font-bold">{taxCode || 'Chưa cấu hình'}</b>
          </p>
          <p className="text-[9.5pt] text-black leading-[1.35] mt-0.5">
            Địa chỉ: {address || 'Chưa có dữ liệu'}
          </p>
          {(phone || hotline) && (
            <p className="text-[9pt] text-black leading-[1.35] mt-0.5">
              {phone ? `Điện thoại: ${phone}` : ''}
              {phone && hotline ? ' — ' : ''}
              {hotline ? `Hotline: ${hotline}` : ''}
            </p>
          )}
          {voucherNo && (
            <p className="text-[10pt] text-black mt-1 leading-[1.35]">
              Số: <b className="font-bold">{voucherNo}</b>
            </p>
          )}
          {scope && (
            <p className="text-[9.5pt] text-black mt-0.5 leading-[1.35]">
              Phạm vi: <b>{scope}</b>
            </p>
          )}
        </div>
      </div>

      {/* Khối bên phải: Quốc hiệu - Tiêu ngữ (NĐ 30/2020) hoặc Mẫu số biểu mẫu (TT 99/2025) */}
      {isNationalMotto ? (
        <div className="shrink-0 text-center flex flex-col items-center pl-2" style={{ minWidth: '78mm' }}>
          <p className="legal-motto-title text-[10.5pt] font-bold uppercase text-black whitespace-nowrap">
            CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
          </p>
          <p className="legal-motto-sub text-[11.5pt] font-bold text-black mt-0.5 whitespace-nowrap">
            Độc lập - Tự do - Hạnh phúc
          </p>
          {voucherCode && (
            <p className="font-bold text-[10pt] text-black mt-1.5 leading-snug whitespace-nowrap">
              {voucherCode}
            </p>
          )}
          {legalRef && (
            <p className="italic text-[9pt] text-black leading-snug mt-0.5 max-w-[78mm]">
              {legalRef.startsWith('(') ? legalRef : `(${legalRef})`}
            </p>
          )}
          {dateStr && (
            <p className="italic text-[10.5pt] text-black mt-1.5 whitespace-nowrap">
              {dateStr}
            </p>
          )}
        </div>
      ) : (
        <div className="shrink-0 text-center flex flex-col items-center pl-2" style={{ width: '68mm' }}>
          {voucherCode && (
            <p className="font-bold text-[11pt] text-black leading-snug whitespace-nowrap">
              {voucherCode}
            </p>
          )}
          <p className="italic text-[9.5pt] text-black mt-0.5 leading-[1.35]">
            {legalRef ||
              '(Ban hành kèm theo Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính)'}
          </p>
          {dateStr && (
            <p className="italic text-[9.5pt] text-black mt-1 whitespace-nowrap">
              {dateStr}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
