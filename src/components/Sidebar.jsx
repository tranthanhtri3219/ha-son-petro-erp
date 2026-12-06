import React from 'react';
import BrandLogo from './BrandLogo';
import { NAV_GROUPS } from '../constants/navConfig';
import { useOptionalData } from '../contexts/DataContext';
import { canAccessNavItem } from '../utils/permissionResolver';

/**
 * Sidebar điều hướng công nghiệp tinh gọn (NOTE UI-1)
 * - Mở rộng: 240px | Thu gọn: 64px | 100vh sticky top
 * - 1 bộ icon duy nhất: Phosphor regular (ph ph-*) 16px
 * - Mục chọn: nền --side-active, viền trái 3px --teal
 * - Cảnh báo: chấm tròn 6px --flame, chi tiết số đếm nằm trong tooltip
 */
export default function Sidebar({
  activeTab,
  setActiveTab,
  userProfile,
  badgeMap = {},
  expandedGroups = {},
  toggleGroup,
  logout,
  isSidebarCollapsed = false,
  setIsSidebarCollapsed,
}) {
  const data = useOptionalData();
  const companyLegal = data?.safeSystemConfig?.companyLegal || data?.systemConfig?.companyLegal;
  const companyName = companyLegal?.shortName || companyLegal?.companyName || 'Petro ERP';

  return (
    <aside
      className={`print:hidden hidden md:flex flex-col h-screen sticky top-0 shrink-0 bg-[var(--side)] text-[var(--side-ink)] border-r border-[#1E3540] z-20 ${
        isSidebarCollapsed ? 'w-[64px]' : 'w-[240px]'
      }`}
    >
      {/* Khối trên cùng: Logo + tên công ty (cao cố định 56px) */}
      <div
        className={`h-[56px] shrink-0 flex items-center border-b border-[#1E3540] ${
          isSidebarCollapsed ? 'justify-center px-2' : 'gap-[8px] px-[12px]'
        }`}
      >
        <div className="bg-[var(--surface)] p-1 rounded-[var(--radius-sm)] shrink-0 flex items-center justify-center">
          <BrandLogo size="xs" />
        </div>
        {!isSidebarCollapsed && (
          <span
            className="text-[13px] font-semibold leading-5 text-[var(--side-ink-strong)] truncate"
            title={companyLegal?.companyName || companyName}
          >
            {companyName}
          </span>
        )}
      </div>

      {/* Khối giữa: Menu cuộn ẩn hoàn toàn scrollbar */}
      <nav className="flex-1 overflow-y-auto sidebar-scroll-hidden py-[8px]">
        {NAV_GROUPS.map((group) => {
          const allowedItems = group.items.filter((item) =>
            canAccessNavItem(item, userProfile, data?.safeSystemConfig || data?.systemConfig)
          );
          if (allowedItems.length === 0) return null;

          const isGroupActive = allowedItems.some((i) => i.id === activeTab);
          const isExpanded = Boolean(expandedGroups[group.id]);
          const groupBadgeTotal = allowedItems.reduce(
            (sum, item) => sum + (item.badgeKey ? Number(badgeMap[item.badgeKey] || 0) : 0),
            0
          );

          // Trường hợp 1: Nhóm đơn
          if (group.isSingle && allowedItems.length === 1) {
            const singleItem = allowedItems[0];
            const isActive = activeTab === singleItem.id;
            const badgeVal = singleItem.badgeKey ? Number(badgeMap[singleItem.badgeKey] || 0) : 0;
            const tooltip =
              badgeVal > 0 ? `${singleItem.label} (${badgeVal} cảnh báo)` : singleItem.label;

            return (
              <div key={group.id} className="mb-[4px]">
                <button
                  type="button"
                  onClick={() => setActiveTab(singleItem.id)}
                  title={tooltip}
                  className={`w-full h-[36px] flex items-center text-[13px] leading-5 cursor-pointer ${
                    isSidebarCollapsed
                      ? 'justify-center px-2'
                      : 'justify-between px-[12px]'
                  } ${
                    isActive
                      ? 'bg-[var(--side-active)] text-[var(--side-ink-strong)] font-semibold border-l-[3px] border-[var(--teal)]'
                      : 'text-[var(--side-ink)] hover:bg-[var(--side-hover)] hover:text-[var(--side-ink-strong)] border-l-[3px] border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-[8px] min-w-0">
                    <i
                      className={`ph ${group.icon} text-[16px] leading-none shrink-0`}
                      aria-hidden="true"
                    />
                    {!isSidebarCollapsed && <span className="truncate">{group.title}</span>}
                  </div>
                  {badgeVal > 0 && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-[var(--flame)] shrink-0"
                      aria-label={`${badgeVal} cảnh báo`}
                    />
                  )}
                </button>
              </div>
            );
          }

          // Trường hợp 2: Nhóm có mục con khi Sidebar đang thu gọn (64px)
          if (isSidebarCollapsed) {
            return (
              <div key={group.id} className="mb-[4px]">
                <button
                  type="button"
                  onClick={() => {
                    if (setIsSidebarCollapsed) setIsSidebarCollapsed(false);
                    if (toggleGroup && !isExpanded) toggleGroup(group.id);
                  }}
                  title={
                    groupBadgeTotal > 0
                      ? `${group.title} (${groupBadgeTotal} cảnh báo)`
                      : group.title
                  }
                  className={`w-full h-[36px] flex items-center justify-center px-2 cursor-pointer relative ${
                    isGroupActive
                      ? 'bg-[var(--side-active)] text-[var(--side-ink-strong)] border-l-[3px] border-[var(--teal)]'
                      : 'text-[var(--side-ink)] hover:bg-[var(--side-hover)] hover:text-[var(--side-ink-strong)] border-l-[3px] border-transparent'
                  }`}
                >
                  <i
                    className={`ph ${group.icon} text-[16px] leading-none shrink-0`}
                    aria-hidden="true"
                  />
                  {groupBadgeTotal > 0 && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--flame)] absolute right-2 top-2" />
                  )}
                </button>
              </div>
            );
          }

          // Trường hợp 3: Nhóm mở rộng (240px)
          return (
            <div key={group.id} className="mt-[8px]">
              <button
                type="button"
                onClick={() => toggleGroup && toggleGroup(group.id)}
                title={
                  !isExpanded && groupBadgeTotal > 0
                    ? `${group.title} (${groupBadgeTotal} cảnh báo)`
                    : group.title
                }
                className="w-full h-[28px] px-[12px] flex items-center justify-between text-left cursor-pointer hover:bg-[var(--side-hover)]"
              >
                <span className="text-[11px] uppercase tracking-[0.04em] font-semibold leading-4 text-[var(--side-group)] truncate">
                  {group.title}
                </span>
                <div className="flex items-center gap-[8px] shrink-0">
                  {!isExpanded && groupBadgeTotal > 0 && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--flame)] shrink-0" />
                  )}
                  <i
                    className={`ph ${
                      isExpanded ? 'ph-caret-down' : 'ph-caret-right'
                    } text-[12px] leading-none text-[var(--side-group)]`}
                    aria-hidden="true"
                  />
                </div>
              </button>

              {isExpanded && (
                <div>
                  {allowedItems.map((item) => {
                    const isActive = activeTab === item.id;
                    const badgeVal = item.badgeKey ? Number(badgeMap[item.badgeKey] || 0) : 0;
                    const itemTooltip =
                      badgeVal > 0 ? `${item.label} (${badgeVal} cần xử lý)` : item.label;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveTab(item.id)}
                        title={itemTooltip}
                        className={`w-full h-[36px] pl-[28px] pr-[12px] flex items-center justify-between text-[13px] leading-5 text-left cursor-pointer ${
                          isActive
                            ? 'bg-[var(--side-active)] text-[var(--side-ink-strong)] font-semibold border-l-[3px] border-[var(--teal)]'
                            : 'text-[var(--side-ink)] hover:bg-[var(--side-hover)] hover:text-[var(--side-ink-strong)] border-l-[3px] border-transparent'
                        }`}
                      >
                        <div className="flex items-center gap-[8px] min-w-0">
                          <i
                            className={`ph ${item.icon} text-[16px] leading-none shrink-0`}
                            aria-hidden="true"
                          />
                          <span className="truncate">{item.label}</span>
                        </div>
                        {badgeVal > 0 && (
                          <span
                            className="w-1.5 h-1.5 rounded-full bg-[var(--flame)] shrink-0 ml-[8px]"
                            aria-label={`${badgeVal} cần xử lý`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Khối đáy: Người dùng ghim đáy (cao cố định 56px) */}
      <div
        className={`h-[56px] shrink-0 border-t border-[#1E3540] bg-[var(--side)] flex items-center ${
          isSidebarCollapsed ? 'justify-center px-2' : 'justify-between px-[12px] gap-[8px]'
        }`}
      >
        {isSidebarCollapsed ? (
          <button
            type="button"
            onClick={logout}
            title={`Đăng xuất (${userProfile?.full_name || ''})`}
            aria-label="Đăng xuất"
            className="w-8 h-8 flex items-center justify-center rounded-[var(--radius-md)] text-[var(--side-ink)] hover:text-[var(--side-ink-strong)] hover:bg-[var(--side-hover)] cursor-pointer"
          >
            <i className="ph ph-sign-out text-[16px] leading-none" aria-hidden="true" />
          </button>
        ) : (
          <>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold leading-5 text-[var(--side-ink-strong)] truncate">
                {userProfile?.full_name}
              </p>
              <p className="text-[11px] leading-4 text-[var(--mute)] truncate">
                {userProfile?.role_name}
              </p>
            </div>
            <button
              type="button"
              onClick={logout}
              title="Đăng xuất khỏi hệ thống"
              aria-label="Đăng xuất"
              className="w-8 h-8 shrink-0 flex items-center justify-center rounded-[var(--radius-md)] text-[var(--side-ink)] hover:text-[var(--side-ink-strong)] hover:bg-[var(--side-hover)] cursor-pointer"
            >
              <i className="ph ph-sign-out text-[16px] leading-none" aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
