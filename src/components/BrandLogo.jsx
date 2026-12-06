import React from 'react';
import { useOptionalData } from '../contexts/DataContext';
import { getBrandingPublicUrl } from '../services/adminComplianceService';
import { isSupabaseMode } from '../utils/dataMode';

const SIZE_MAP = {
  xs: 'h-6 w-auto',
  sm: 'h-8 w-auto',
  md: 'h-10 w-auto',
  lg: 'h-14 w-auto',
  xl: 'h-20 w-auto',
  print: 'h-12 w-auto',
};

const BADGE_SIZE_MAP = {
  xs: 'h-6 w-6 text-[14px]',
  sm: 'h-8 w-8 text-[16px]',
  md: 'h-10 w-10 text-[20px]',
  lg: 'h-14 w-14 text-[28px]',
  xl: 'h-16 w-16 text-[32px]',
  print: 'h-10 w-10 text-[20px]',
};

/**
 * Component hiển thị Logo thương hiệu động của hệ thống (White-Label)
 * - Ở chế độ Supabase Production: chỉ hiển thị logo doanh nghiệp đã tải lên trong Cài đặt (Tab 5).
 *   + Trên biểu mẫu in (hideIfEmpty=true): ẩn sạch nếu doanh nghiệp chưa tải logo (không đóng dấu logo mặc định).
 *   + Trên giao diện phần mềm (Sidebar / Login): hiển thị biểu tượng trung tính thay vì logo công ty khác.
 * @param {'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'print'} size - Kích thước hiển thị của logo
 * @param {boolean} blend - Thêm class mix-blend-multiply khi đặt trên nền màu nhạt (#F4FAF9)
 * @param {boolean} hideIfEmpty - Ẩn hoàn toàn khi chưa tải logo tùy chỉnh (dùng cho biểu mẫu in A4 / Watermark)
 * @param {string} className - Các lớp CSS bổ sung
 */
export default function BrandLogo({
  size = 'md',
  blend = false,
  hideIfEmpty = false,
  className = '',
  src,
  alt,
  ...props
}) {
  const data = useOptionalData();
  const legal = data?.safeSystemConfig?.companyLegal || data?.systemConfig?.companyLegal;
  const contextLogo =
    legal?.logoUrl ||
    (legal?.logo_storage_path ? getBrandingPublicUrl(legal.logo_storage_path) : null) ||
    legal?.logoDataUrl ||
    null;
  const contextName = legal?.shortName || legal?.companyName || null;
  const isSupa = isSupabaseMode();

  const resolvedSrc = src || contextLogo || (!isSupa ? '/logo-hsp.png' : null);
  const finalAlt = alt || contextName || 'Petro ERP';
  const sizeClass = SIZE_MAP[size] || SIZE_MAP.md;
  const blendClass = blend ? 'mix-blend-multiply' : '';

  if (!resolvedSrc) {
    if (hideIfEmpty) return null;
    const badgeSize = BADGE_SIZE_MAP[size] || BADGE_SIZE_MAP.md;
    return (
      <span
        aria-label={finalAlt}
        className={`inline-flex items-center justify-center rounded-lg bg-[var(--teal)] text-white shrink-0 select-none ${badgeSize} ${className}`.trim()}
      >
        <i className="ph-duotone ph-gas-pump leading-none" aria-hidden="true" />
      </span>
    );
  }

  const isRemoteUrl = /^https?:\/\//i.test(String(resolvedSrc || ''));

  return (
    <img
      src={resolvedSrc}
      alt={finalAlt}
      draggable={false}
      crossOrigin={isRemoteUrl ? 'anonymous' : undefined}
      className={`object-contain select-none ${sizeClass} ${blendClass} ${className}`.trim()}
      {...props}
    />
  );
}
