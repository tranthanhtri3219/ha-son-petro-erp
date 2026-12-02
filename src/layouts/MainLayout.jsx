import React, { useState, useEffect, useMemo } from 'react';
import { useAuth, LOCAL_DEV_PROFILES } from '../contexts/AuthContext';
import { getDataMode } from '../utils/dataMode';
import { useData } from '../contexts/DataContext';
import Sidebar from '../components/Sidebar';
import MobileHeader from '../components/mobile/MobileHeader';
import MobileBottomNav from '../components/mobile/MobileBottomNav';
import { NAV_GROUPS } from '../constants/navConfig';

const SIDEBAR_GROUPS_SESSION_KEY = 'hsp_sidebar_expanded_groups';
const DEFAULT_EXPANDED_GROUPS = {
  overview: true,
  reports: true,
  bulletin: true,
  announcements: true,
  business: true,
  admin: true,
  accounting: true,
  finance: true,
  system: true,
};

/**
 * Khung Layout chính chuẩn Industrial Minimalism (NOTE UI-1)
 * - Sidebar 240px / 64px
 * - Topbar 56px phẳng: nút thu gọn + Breadcrumb tối đa 3 cấp + Tìm kiếm 280px + Quỹ khả dụng chữ thuần + Menu người dùng
 * - Vùng nội dung nền --bg (#EEF2F1), lề ngang 24px, max-width 1440px
 */
export default function MainLayout({
  children,
  activeTab,
  setActiveTab,
  pendingCount = 0,
  openTasksCount = 0,
  lossWarningCount = 0,
  overLimitCount = 0,
  searchQuery = '',
  setSearchQuery,
}) {
  const { userProfile, switchRole, switchDemoRole, showRoleSwitcher, logout } = useAuth();
  const {
    unifiedCashflow = {},
    openingBalances,
    shiftLogs = [],
    allJournalEntries = [],
    getStationSafeCash,
    complianceDocs = [],
    bankLoans = [],
    computeComplianceAndDebtAlerts,
  } = useData();
  const handleRoleChange = switchRole || switchDemoRole;
  const [showMobileTableHint, setShowMobileTableHint] = useState(true);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  // Thông tin két sắt an toàn cho Cửa hàng trưởng (STATION_MGR)
  const stationCashInfo = useMemo(() => {
    if (userProfile?.role_code === 'STATION_MGR' && getStationSafeCash) {
      const assigned =
        userProfile.assigned_station_id ||
        userProfile.station_code ||
        userProfile.station_id ||
        'HSP-CH01';
      return getStationSafeCash(assigned);
    }
    return null;
  }, [userProfile, getStationSafeCash]);

  // Kiểm tra dữ liệu quỹ khả dụng thực từ sổ cái (fail-closed: thiếu dữ liệu -> "Chưa có dữ liệu")
  const availableCashDisplay = useMemo(() => {
    const hasAccounts = Array.isArray(openingBalances?.accounts)
      ? openingBalances.accounts.length > 0
      : Array.isArray(openingBalances) && openingBalances.length > 0;
    const hasLedgerActivity =
      hasAccounts ||
      (shiftLogs?.length || 0) > 0 ||
      (allJournalEntries?.length || 0) > 0 ||
      (unifiedCashflow?.transactions?.length || 0) > 0;
    const rawVal = unifiedCashflow?.totalAvailableCash;
    if (!hasLedgerActivity || typeof rawVal !== 'number' || Number.isNaN(rawVal)) {
      return null;
    }
    return `${Math.round(rawVal).toLocaleString('vi-VN')} ₫`;
  }, [unifiedCashflow, openingBalances, shiftLogs, allJournalEntries]);

  // Trạng thái thu gọn Sidebar
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('hsp_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const toggleSidebar = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('hsp_sidebar_collapsed', String(next));
      } catch {
        // ignore storage failure
      }
      return next;
    });
  };

  // Phím tắt Ctrl+B / Cmd+B
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Trạng thái mở/đóng nhóm Accordion lưu vào sessionStorage
  const [expandedGroups, setExpandedGroups] = useState(() => {
    try {
      const raw = sessionStorage.getItem(SIDEBAR_GROUPS_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return { ...DEFAULT_EXPANDED_GROUPS, ...parsed };
        }
      }
    } catch {
      // ignore sessionStorage failure
    }
    return DEFAULT_EXPANDED_GROUPS;
  });

  useEffect(() => {
    try {
      sessionStorage.setItem(SIDEBAR_GROUPS_SESSION_KEY, JSON.stringify(expandedGroups));
    } catch {
      // ignore sessionStorage failure
    }
  }, [expandedGroups]);

  const alertsSummary = useMemo(() => {
    if (typeof computeComplianceAndDebtAlerts === 'function') {
      return computeComplianceAndDebtAlerts(complianceDocs, bankLoans, userProfile);
    }
    return { alerts: [], criticalCount: 0, urgentCount: 0, warningCount: 0 };
  }, [complianceDocs, bankLoans, userProfile, computeComplianceAndDebtAlerts]);

  const complianceAlertCount = useMemo(
    () => (alertsSummary?.alerts || []).filter((a) => a.type === 'COMPLIANCE').length,
    [alertsSummary]
  );

  const loanAlertCount = useMemo(
    () => (alertsSummary?.alerts || []).filter((a) => a.type === 'LOAN').length,
    [alertsSummary]
  );

  const badgeMap = useMemo(
    () => ({
      pendingCount,
      openTasksCount,
      lossWarningCount,
      overLimitCount,
      complianceAlertCount,
      loanAlertCount,
    }),
    [pendingCount, openTasksCount, lossWarningCount, overLimitCount, complianceAlertCount, loanAlertCount]
  );

  // Tự động mở nhóm đang chứa activeTab
  useEffect(() => {
    const parentGroup = NAV_GROUPS.find((g) => g.items.some((i) => i.id === activeTab));
    if (parentGroup && !expandedGroups[parentGroup.id]) {
      setExpandedGroups((prev) => ({ ...prev, [parentGroup.id]: true }));
    }
  }, [activeTab]);

  const toggleGroup = (groupId) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  // Breadcrumb tối đa 3 cấp (Trang chủ / Nhóm / Trang)
  const currentGroup = useMemo(
    () => NAV_GROUPS.find((g) => g.items.some((i) => i.id === activeTab)),
    [activeTab]
  );
  const currentItem = useMemo(
    () => NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === activeTab),
    [activeTab]
  );
  const currentTabLabel = currentItem ? currentItem.label : 'Tổng quan';
  const currentGroupTitle = currentGroup ? currentGroup.title : 'Tổng quan';

  const breadcrumbTrail = useMemo(() => {
    if (!currentGroup || currentGroup.isSingle || activeTab === 'dashboard') {
      return ['Hệ thống ERP', currentTabLabel];
    }
    return ['Hệ thống ERP', currentGroupTitle, currentTabLabel].slice(0, 3);
  }, [currentGroup, currentGroupTitle, currentTabLabel, activeTab]);

  return (
    <div className="bg-[var(--bg)] text-[var(--ink)] antialiased flex h-screen overflow-hidden print:h-auto print:overflow-visible print:bg-white">
      <Sidebar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        userProfile={userProfile}
        badgeMap={badgeMap}
        expandedGroups={expandedGroups}
        toggleGroup={toggleGroup}
        logout={logout}
        isSidebarCollapsed={isSidebarCollapsed}
        setIsSidebarCollapsed={setIsSidebarCollapsed}
      />

      <div className="flex-1 min-w-0 flex flex-col h-screen overflow-hidden print:h-auto print:overflow-visible print:w-full">
        {/* Header di động (< 768px) */}
        <MobileHeader
          activeTab={activeTab}
          currentTabLabel={currentTabLabel}
          stationCashInfo={stationCashInfo}
        />

        {/* Topbar Desktop (cao cố định 56px, phẳng, viền đáy 1px --line, không đổ bóng) */}
        <header className="hidden md:flex h-[56px] bg-[var(--surface)] border-b border-[var(--line)] items-center justify-between px-[24px] gap-[16px] shrink-0 print:hidden">
          {/* Bên trái: Nút thu gọn/mở Sidebar + Breadcrumb tối đa 3 cấp */}
          <div className="flex items-center gap-[12px] min-w-0 flex-1">
            <button
              type="button"
              onClick={toggleSidebar}
              title={isSidebarCollapsed ? 'Mở rộng thanh điều hướng (Ctrl+B)' : 'Thu gọn thanh điều hướng (Ctrl+B)'}
              aria-label={isSidebarCollapsed ? 'Mở rộng Sidebar' : 'Thu gọn Sidebar'}
              className="w-8 h-8 flex items-center justify-center rounded-[var(--radius-md)] border border-[var(--line)] text-[var(--ink-2)] hover:border-[var(--line-strong)] hover:text-[var(--ink)] cursor-pointer shrink-0"
            >
              <i className="ph ph-sidebar-simple text-[16px] leading-none" aria-hidden="true" />
            </button>

            <nav aria-label="Đường dẫn trang" className="flex items-center gap-[8px] text-[13px] leading-5 min-w-0 flex-1">
              {breadcrumbTrail.map((crumb, idx) => {
                const isLast = idx === breadcrumbTrail.length - 1;
                return (
                  <React.Fragment key={`${crumb}-${idx}`}>
                    {idx > 0 && (
                      <i
                        className="ph ph-caret-right text-[12px] leading-none text-[var(--mute)] shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    {idx === 0 ? (
                      <button
                        type="button"
                        onClick={() => setActiveTab('dashboard')}
                        className="text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {crumb}
                      </button>
                    ) : (
                      <span
                        className={
                          isLast
                            ? 'font-semibold text-[var(--ink)] shrink-0 whitespace-nowrap'
                            : 'text-[var(--mute)] truncate max-w-[140px] 2xl:max-w-none'
                        }
                      >
                        {crumb}
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </nav>
          </div>

          {/* Bên phải: Tìm kiếm + Quỹ khả dụng chữ thuần + Menu người dùng */}
          <div className="flex items-center gap-[10px] xl:gap-[14px] shrink-0">
            <div className="relative">
              <i
                className="ph ph-magnifying-glass text-[16px] leading-none text-[var(--mute)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery && setSearchQuery(e.target.value)}
                placeholder="Tìm chứng từ, mã khách, biển số..."
                aria-label="Tìm kiếm nhanh"
                className="w-[200px] 2xl:w-[260px] h-[32px] !pl-9 pr-[12px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] text-[13px] leading-5 text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none focus:border-[var(--teal)]"
              />
            </div>

            {['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code) && (
              <button
                type="button"
                onClick={() => setActiveTab('treasury_loans')}
                title="Mở chi tiết dòng tiền (TK 111, 112)"
                className="hidden 2xl:inline-flex items-center gap-[6px] text-[13px] leading-5 text-[var(--mute)] hover:text-[var(--teal)] cursor-pointer tabular-nums whitespace-nowrap"
              >
                <span>Tổng quỹ khả dụng:</span>
                <span className="font-semibold text-[var(--ink)]">
                  {availableCashDisplay ?? 'Chưa có dữ liệu'}
                </span>
              </button>
            )}

            {userProfile?.role_code === 'STATION_MGR' && (
              <div className="hidden 2xl:inline-flex items-center gap-[6px] text-[13px] leading-5 text-[var(--mute)] tabular-nums whitespace-nowrap">
                <span>
                  Trạm {stationCashInfo?.stationCode || userProfile?.assigned_station_id || 'Chưa gán'}:
                </span>
                <span
                  className={`font-semibold ${
                    stationCashInfo?.isOverLimit ? 'text-[var(--flame)]' : 'text-[var(--ink)]'
                  }`}
                >
                  {stationCashInfo
                    ? `${Math.round(Number(stationCashInfo.safeCash || 0)).toLocaleString('vi-VN')} ₫`
                    : 'Chưa có dữ liệu'}
                </span>
              </div>
            )}

            {!import.meta.env.PROD && getDataMode() === 'local' && showRoleSwitcher && (
              <div className="flex items-center gap-[6px] h-[32px] px-2 max-w-[165px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)]">
                <i className="ph ph-user-switch text-[16px] leading-none text-[var(--teal)] shrink-0" aria-hidden="true" />
                <select
                  value={userProfile.key || 'DIRECTOR'}
                  onChange={(e) => handleRoleChange && handleRoleChange(e.target.value)}
                  aria-label="Chuyển vai trò thử nghiệm"
                  className="w-full min-w-0 truncate bg-transparent text-[13px] font-semibold text-[var(--ink)] focus:outline-none cursor-pointer"
                >
                  {Object.values(LOCAL_DEV_PROFILES).map((prof) => (
                    <option key={prof.key} value={prof.key}>
                      {prof.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Menu người dùng gọn */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                className="h-[32px] px-2.5 flex items-center gap-[8px] border border-[var(--line)] rounded-[var(--radius-md)] bg-[var(--surface)] hover:border-[var(--line-strong)] text-[13px] text-[var(--ink)] cursor-pointer"
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
              >
                <i className="ph ph-user-circle text-[16px] leading-none text-[var(--mute)]" aria-hidden="true" />
                <span className="font-semibold max-w-[140px] truncate">{userProfile?.full_name}</span>
                <i className="ph ph-caret-down text-[12px] leading-none text-[var(--mute)]" aria-hidden="true" />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-[36px] w-56 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2 z-40 space-y-1"
                >
                  <div className="px-2 py-1.5 border-b border-[var(--line)]">
                    <p className="text-[13px] font-semibold text-[var(--ink)] truncate">
                      {userProfile?.full_name}
                    </p>
                    <p className="text-[11px] text-[var(--mute)] truncate">
                      {userProfile?.role_name}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      logout();
                    }}
                    className="w-full h-[32px] px-2 flex items-center gap-[8px] rounded-[var(--radius-sm)] text-[13px] text-[var(--flame)] hover:bg-[var(--flame-soft)] cursor-pointer"
                  >
                    <i className="ph ph-sign-out text-[16px] leading-none" aria-hidden="true" />
                    <span>Đăng xuất</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Vùng nội dung chính: nền --bg, lề ngang 24px, max-width 1440px căn giữa */}
        <main className="flex-1 min-w-0 overflow-y-auto bg-[var(--bg)] p-[16px] pb-24 md:px-[24px] md:py-[20px] md:pb-8 print:p-0 print:m-0 print:overflow-visible print:bg-white">
          <div className="max-w-[1440px] mx-auto print:max-w-none print:w-full print:m-0 print:p-0">
            {showMobileTableHint && ['ledgers_tax', 'accounting_gl', 'executive_reports'].includes(activeTab) && (
              <div className="md:hidden mb-3 p-2.5 bg-[var(--fuel-soft)] border border-[var(--line)] rounded-[var(--radius-md)] text-[var(--ink)] text-[13px] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <i className="ph ph-laptop text-[16px] leading-none text-[var(--ink-2)] shrink-0" aria-hidden="true" />
                  <span className="leading-tight">Nên thao tác sổ sách chuyên sâu trên máy tính để xem đầy đủ cột.</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMobileTableHint(false)}
                  className="w-6 h-6 flex items-center justify-center rounded-[var(--radius-sm)] hover:bg-[var(--surface)] text-[var(--ink-2)] shrink-0"
                  title="Đóng thông báo"
                >
                  <i className="ph ph-x text-[12px] leading-none" aria-hidden="true" />
                </button>
              </div>
            )}

            {children}
          </div>
        </main>

        <MobileBottomNav
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          badgeMap={badgeMap}
        />
      </div>
    </div>
  );
}
