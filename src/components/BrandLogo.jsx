import React from 'react';
import { useOptionalData } from '../contexts/DataContext';
import { getBrandingPublicUrl } from '../services/adminComplianceService';

const SIZE_MAP = {
  xs: 'h-6 w-auto',
  sm: 'h-8 w-auto',
  md: 'h-10 w-auto',
  lg: 'h-14 w-auto',
  xl: 'h-20 w-auto',
  print: 'h-12 w-auto',
};

/**
 * Component hiển thị Logo thương hiệu động của hệ thống (White-Label)
 * @param {'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'print'} size - Kích thước hiển thị của logo
 * @param {boolean} blend - Thêm class mix-blend-multiply khi đặt trên nền màu nhạt (#F4FAF9)
 * @param {string} className - Các lớp CSS bổ sung
 */
export default function BrandLogo({
  size = 'md',
  blend = false,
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

  const finalSrc = src || contextLogo || '/logo-hsp.png';
  const finalAlt = alt || contextName || 'Petro ERP';
  const sizeClass = SIZE_MAP[size] || SIZE_MAP.md;
  const blendClass = blend ? 'mix-blend-multiply' : '';

  return (
    <img
      src={finalSrc}
      alt={finalAlt}
      draggable={false}
      className={`object-contain select-none ${sizeClass} ${blendClass} ${className}`.trim()}
      {...props}
    />
  );
}
