import React from 'react';
import { useAuth, LOCAL_DEV_PROFILES } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { getDataMode } from '../../utils/dataMode';
import BrandLogo from '../BrandLogo';

/**
 * MobileHeader (md:hidden) — cao 56px, phẳng, dùng 1 bộ icon Phosphor regular
 */
export default function MobileHeader({
  activeTab,
  currentTabLabel = 'Tổng quan',
  stationCashInfo = null,
}) {
  const { userProfile, switchRole, switchDemoRole, showRoleSwitcher } = useAuth();
  const { systemConfig } = useData();
  const handleRoleChange = switchRole || switchDemoRole;
  const roleCode = userProfile?.role_code || 'GUEST';

  const shortTitle = React.useMemo(() => {
    const map = {
      dashboard: 'Tổng quan',
      executive_reports: 'Báo cáo QTrị',
      inventory_pnl: 'NXT Lãi Lỗ',
      world_market: 'Bảng tin',
      prices: 'Điều hành giá',
      tasks: 'Giao việc',
      shifts: 'Chốt ca M16',
      tanks: 'Đo bồn hao hụt',
      customer_directory: 'Khách B2B',
      credits: 'Công nợ B2B',
      pricing_analytics: 'Canh giá xăng',
      hr_payroll: 'Lương & BHXH',
      voucher_templates: 'Chứng từ in',
      compliance_maintenance: 'Pháp lý kiểm định',
      accounting_gl: 'KT Tổng hợp',
      ledgers_tax: 'Sổ sách HĐĐT',
      assets_barem: 'TSCĐ & Barem',
      items_catalog: 'Danh mục hàng',
      accountant_vault: 'Két tài khoản',
      requests: 'Đề nghị chi',
      treasury_loans: 'Vay ngân hàng',
      users: 'Nhân sự',
      audit_logs: 'Nhật ký audit',
      settings: 'Cài đặt',
    };
    return map[activeTab] || currentTabLabel || systemConfig?.companyLegal?.shortName || 'E-Office';
  }, [activeTab, currentTabLabel, systemConfig?.companyLegal?.shortName]);

  return (
    <header className="md:hidden sticky top-0 z-30 h-[56px] bg-[var(--surface)] border-b border-[var(--line)] px-3 flex items-center justify-between gap-2 select-none">
      <div className="flex items-center gap-2 min-w-0">
        <div className="shrink-0 flex items-center">
          <BrandLogo size="xs" blend />
        </div>
        <div className="h-4 w-px bg-[var(--line)] shrink-0"></div>
        <h1 className="text-[13px] font-semibold text-[var(--ink)] truncate">
          {shortTitle}
        </h1>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {roleCode === 'STATION_MGR' && (
          <div
            className={`flex items-center gap-1 h-[24px] px-2 rounded-[var(--radius-sm)] text-[11px] font-semibold ${
              stationCashInfo?.isOverLimit
                ? 'bg-[var(--flame-soft)] text-[var(--flame)]'
                : 'bg-[var(--teal-soft)] text-[var(--teal)]'
            }`}
            title={`Trạm phụ trách: ${stationCashInfo?.stationCode || userProfile?.assigned_station_id || 'Chưa gán'}`}
          >
            <i
              className={`ph ${
                stationCashInfo?.isOverLimit ? 'ph-warning-circle' : 'ph-gas-pump'
              } text-[12px]`}
              aria-hidden="true"
            />
            <span className="erp-mono">
              {stationCashInfo?.stationCode || userProfile?.assigned_station_id || 'Chưa gán'}
            </span>
          </div>
        )}

        {!import.meta.env.PROD && getDataMode() === 'local' && showRoleSwitcher && (
          <div className="flex items-center h-[32px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] px-2">
            <i className="ph ph-user text-[14px] text-[var(--teal)] mr-1" aria-hidden="true" />
            <select
              value={userProfile?.key || 'DIRECTOR'}
              onChange={(e) => handleRoleChange && handleRoleChange(e.target.value)}
              className="bg-transparent text-[11px] font-semibold text-[var(--ink)] focus:outline-none cursor-pointer pr-1"
              aria-label="Chọn vai trò demo"
            >
              {Object.values(LOCAL_DEV_PROFILES).map((prof) => (
                <option key={prof.key} value={prof.key}>
                  {prof.label.replace('Ban Giám Đốc', 'G.Đốc').replace('Cửa Hàng Trưởng', 'CH Trưởng')}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    </header>
  );
}
