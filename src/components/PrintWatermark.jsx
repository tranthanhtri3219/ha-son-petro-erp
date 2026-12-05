import React from 'react';
import BrandLogo from './BrandLogo';
import { useOptionalData } from '../contexts/DataContext';

/**
 * Watermark Logo in chìm ở giữa trang tài liệu
 * Đảm bảo văn bản chuẩn cấu trúc thể thức văn bản hành chính & TT99,
 * đồng thời giữ được nhận diện thương hiệu cao cấp và bảo mật chống làm giả.
 * 
 * @param {'both' | 'top' | 'watermark' | 'none'} logoStyle - Kiểu hiển thị logo
 * @param {string} className - Các lớp CSS tùy biến thêm
 */
export default function PrintWatermark({
  logoStyle,
  className = '',
}) {
  const data = useOptionalData();
  const legal = data?.safeSystemConfig?.companyLegal || data?.systemConfig?.companyLegal;
  const legalName = legal?.shortName || legal?.companyName;
  const companyTitle = legalName ? legalName.toUpperCase() : 'PETRO ERP';

  const activeLogoStyle =
    logoStyle ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('hsp_print_logo_style') || 'both'
      : 'both');

  const showWatermark = activeLogoStyle === 'both' || activeLogoStyle === 'watermark';

  if (!showWatermark) return null;

  return (
    <div
      aria-hidden="true"
      className={`print-watermark absolute inset-0 pointer-events-none select-none z-0 overflow-hidden flex items-center justify-center ${className}`.trim()}
    >
      <div className="flex flex-col items-center justify-center transform -rotate-12 scale-105 opacity-[0.045] print:opacity-[0.055] transition-all">
        <BrandLogo
          size="xl"
          hideIfEmpty
          className="w-72 sm:w-84 max-w-[65vw] object-contain grayscale brightness-90 filter"
        />
        <div className="mt-3 flex items-center gap-2">
          <div className="h-[1px] w-8 bg-black"></div>
          <span className="font-extrabold uppercase tracking-[0.28em] text-[10pt] text-black">
            {companyTitle} • BẢN GỐC CHỨNG TỪ
          </span>
          <div className="h-[1px] w-8 bg-black"></div>
        </div>
      </div>
    </div>
  );
}
