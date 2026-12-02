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
      className={`flex justify-between items-start pb-3 border-b border-black text-black text-[10pt] leading-tight break-inside-avoid print:break-inside-avoid select-none ${className}`.trim()}
      style={{
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      {/* Khối bên trái: Pháp nhân công ty chuẩn lề trái theo NĐ 30/2020 & TT 99/2025 */}
      <div className="flex-1 min-w-0 pr-3 sm:pr-4 text-left flex flex-col items-start">
        {showTopLogo && (
          <div className="mb-2">
            <BrandLogo
              size="sm"
              className="h-7 sm:h-8 print:h-8 w-auto object-contain"
            />
          </div>
        )}
        <div className="flex flex-col w-full">
          <p className="font-bold uppercase text-[10.5pt] sm:text-[11pt] tracking-tight sm:tracking-normal leading-snug text-black whitespace-nowrap">
            {companyName || 'Chưa cấu hình pháp nhân công ty'}
          </p>
          <p className="text-[9.5pt] text-black mt-0.5">
            Mã số thuế: <b>{taxCode || 'Chưa cấu hình'}</b>
          </p>
          <p className="text-[9pt] text-black leading-tight mt-0.5 break-words">
            Địa chỉ: {address || 'Chưa có dữ liệu'}
          </p>
          {(phone || hotline) && (
            <p className="text-[8.5pt] text-black leading-tight mt-0.5">
              {phone ? `Điện thoại: ${phone}` : ''}{phone && hotline ? ' • ' : ''}{hotline ? `Hotline: ${hotline}` : ''}
            </p>
          )}
          {voucherNo && !isNationalMotto && (
            <p className="text-[9.5pt] font-bold text-black mt-1">
              Số: {voucherNo}
            </p>
          )}
          {scope && (
            <p className="text-[9pt] text-black mt-0.5">
              Phạm vi: <b>{scope}</b>
            </p>
          )}
        </div>
      </div>

      {/* Khối bên phải: Mẫu số biểu mẫu hoặc Quốc hiệu - Tiêu ngữ */}
      {isNationalMotto ? (
        <div className="shrink-0 text-center flex flex-col items-center pl-2">
          <p className="font-bold text-[10pt] sm:text-[10.5pt] uppercase text-black leading-snug tracking-tight sm:tracking-normal whitespace-nowrap">
            CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
          </p>
          <p className="font-bold text-[10.5pt] sm:text-[11.5pt] text-black mt-0.5 leading-snug border-b border-black pb-0.5 inline-block whitespace-nowrap">
            Độc lập - Tự do - Hạnh phúc
          </p>
          {voucherCode && (
            <p className="font-bold text-[10pt] sm:text-[10.5pt] text-black mt-1.5 leading-snug whitespace-nowrap">
              {voucherCode}
            </p>
          )}
          {legalRef && (
            <p className="italic text-[8.5pt] text-black leading-snug mt-0.5 whitespace-nowrap">
              ({legalRef})
            </p>
          )}
          {dateStr && (
            <p className="italic text-[9.5pt] sm:text-[10pt] text-black mt-1 whitespace-nowrap">
              {dateStr}
            </p>
          )}
        </div>
      ) : (
        <div className="shrink-0 text-center pl-2 max-w-[46%]">
          {voucherCode && (
            <p className="font-bold text-[11pt] sm:text-[11.5pt] text-black leading-snug whitespace-nowrap">
              {voucherCode}
            </p>
          )}
          <p className="italic text-[8.5pt] sm:text-[9pt] text-black mt-0.5 leading-snug">
            {legalRef ||
              '(Ban hành kèm theo Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính)'}
          </p>
          {voucherNo && (
            <div className="text-[9.5pt] font-semibold text-black mt-1 whitespace-nowrap">
              Số: <b>{voucherNo}</b>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
