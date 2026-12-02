import React from 'react';
import BrandLogo from './BrandLogo';
import { useOptionalData } from '../contexts/DataContext';

/**
 * Màn hình chờ (SplashScreen) phong cách Soft Minimalism cho Petro ERP
 */
export default function SplashScreen({ message = 'Đang khởi tạo phiên làm việc...' }) {
  const data = useOptionalData();
  const legal = data?.safeSystemConfig?.companyLegal || data?.systemConfig?.companyLegal;
  const legalName = legal?.shortName || legal?.companyName;
  const companyTitle = legalName ? `${legalName.toUpperCase()} • E-OFFICE ERP` : 'PETRO ERP • E-OFFICE';

  return (
    <div className="fixed inset-0 z-50 bg-[var(--bg)] flex items-center justify-center p-4 selection:bg-[var(--teal-soft)]">
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-8 sm:p-10 max-w-sm w-full flex flex-col items-center text-center">
        {/* Logo thương hiệu */}
        <BrandLogo size="lg" blend className="mb-5" />

        {/* Thanh tiến trình phẳng */}
        <div className="w-52 h-1.5 bg-[var(--surface-muted)] rounded-sm overflow-hidden mb-3.5 border border-[var(--line)]">
          <div className="h-full bg-[var(--teal)] animate-loading-bar"></div>
        </div>

        {/* Dòng trạng thái */}
        <p className="text-xs text-[var(--ink-muted)] font-medium tracking-wide">
          {message}
        </p>

        {/* Định danh công ty & hệ thống */}
        <p className="text-[11px] text-[var(--ink-subtle)] font-semibold tracking-wider mt-2">
          {companyTitle}
        </p>
      </div>
    </div>
  );
}
