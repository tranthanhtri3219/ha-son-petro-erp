import React, { useState, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { NAV_GROUPS } from '../../constants/navConfig';
import MobileCashDeposit from './MobileCashDeposit';

/**
 * MobileBottomNav (md:hidden)
 * Thanh điều hướng đáy chuẩn App Mobile cho Hà Sơn Petro - E-Office
 * - Cố định dưới đáy (pb-safe-area)
 * - Đúng 5 nút lớn tầm ngón cái (min-h-[56px]) tùy biến theo role:
 *   + STATION_MGR: Tổng quan | Chốt ca | Đo bồn | Nộp tiền | Thêm
 *   + DIRECTOR:    Tổng quan | Duyệt chi | Bảng tin | Báo cáo | Thêm
 *   + SALES:       Tổng quan | Khách B2B | Công nợ | Giá bán | Thêm
 *   + ACCOUNTANT:  Tổng quan | Chốt ca | Sổ & HĐĐT | Duyệt chi | Thêm
 * - Nút "Thêm" mở Bottom Sheet Drawer trượt từ dưới lên danh sách các trang còn lại theo quyền.
 */
export default function MobileBottomNav({
  activeTab,
  setActiveTab,
  badgeMap = {},
}) {
  const { userProfile } = useAuth();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isCashDepositOpen, setIsCashDepositOpen] = useState(false);
  const roleCode = userProfile?.role_code || 'GUEST';

  // Cấu hình 4 nút chính cho từng vai trò (nút thứ 5 là "Thêm")
  const primaryButtons = useMemo(() => {
    switch (roleCode) {
      case 'STATION_MGR':
        return [
          { id: 'dashboard', label: 'Tổng quan', icon: 'ph-squares-four' },
          { id: 'shifts', label: 'Chốt ca', icon: 'ph-vault' },
          { id: 'tanks', label: 'Đo bồn', icon: 'ph-drop-half-bottom', badgeKey: 'lossWarningCount' },
          { id: 'requests', label: 'Nộp tiền', icon: 'ph-paper-plane-tilt', badgeKey: 'pendingCount' },
        ];
      case 'DIRECTOR':
        return [
          { id: 'dashboard', label: 'Tổng quan', icon: 'ph-squares-four' },
          { id: 'requests', label: 'Duyệt chi', icon: 'ph-signature', badgeKey: 'pendingCount' },
          { id: 'world_market', label: 'Bảng tin', icon: 'ph-trend-up' },
          { id: 'executive_reports', label: 'Báo cáo', icon: 'ph-chart-bar' },
        ];
      case 'SALES':
        return [
          { id: 'dashboard', label: 'Tổng quan', icon: 'ph-squares-four' },
          { id: 'customer_directory', label: 'Khách B2B', icon: 'ph-address-book' },
          { id: 'credits', label: 'Công nợ', icon: 'ph-credit-card', badgeKey: 'overLimitCount' },
          { id: 'prices', label: 'Giá bán', icon: 'ph-gas-pump' },
        ];
      case 'ACCOUNTANT':
      default:
        return [
          { id: 'dashboard', label: 'Tổng quan', icon: 'ph-squares-four' },
          { id: 'shifts', label: 'Chốt ca', icon: 'ph-vault' },
          { id: 'ledgers_tax', label: 'Sổ & HĐĐT', icon: 'ph-file-xls' },
          { id: 'requests', label: 'Duyệt chi', icon: 'ph-signature', badgeKey: 'pendingCount' },
        ];
    }
  }, [roleCode]);

  // Các trang phụ còn lại của vai trò này sẽ nằm trong Drawer "Thêm"
  const drawerItems = useMemo(() => {
    const primaryIds = new Set(primaryButtons.map((b) => b.id));
    const allAllowed = NAV_GROUPS.flatMap((g) => g.items).filter((item) =>
      item.roles.includes(roleCode)
    );
    return allAllowed.filter((item) => !primaryIds.has(item.id));
  }, [primaryButtons, roleCode]);

  const isCurrentTabInDrawer = useMemo(() => {
    return drawerItems.some((i) => i.id === activeTab);
  }, [drawerItems, activeTab]);

  return (
    <>
      {/* =========================================================================
          THANH ĐIỀU HƯỚNG DƯỚI ĐÁY (BOTTOM NAV - 5 NÚT TẦM NGÓN CÁI)
          ========================================================================= */}
      <nav
        aria-label="Thanh điều hướng di động"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[var(--panel)] border-t border-[var(--line)] pb-[env(safe-area-inset-bottom)] select-none"
      >
        <div className="grid grid-cols-5 h-15">
          {primaryButtons.map((btn) => {
            const isActive = activeTab === btn.id;
            const badgeValue = btn.badgeKey ? badgeMap[btn.badgeKey] : 0;

            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => {
                  if (roleCode === 'STATION_MGR' && btn.id === 'requests') {
                    setIsCashDepositOpen(true);
                  } else {
                    setActiveTab(btn.id);
                  }
                  setIsDrawerOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center min-h-[56px] py-1 transition-colors ${
                  isActive
                    ? 'text-[var(--teal)] font-bold'
                    : 'text-[var(--mute)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                {/* Active indicator bar */}
                {isActive && (
                  <span className="absolute top-0 inset-x-3 h-[3px] bg-[var(--teal)]"></span>
                )}

                <div className="relative flex items-center justify-center">
                  <i
                    className={`${isActive ? 'ph' : 'ph'} ${btn.icon} text-xl`}
                  ></i>
                  {badgeValue > 0 && (
                    <span className="absolute -top-1.5 -right-2 px-1 py-0.2 min-w-[16px] text-[11px] font-bold rounded bg-[var(--flame)] text-white text-center tabular-nums">
                      {badgeValue > 99 ? '99+' : badgeValue}
                    </span>
                  )}
                </div>
                <span className="text-[11px] tracking-tight mt-0.5 truncate max-w-[62px]">
                  {btn.label}
                </span>
              </button>
            );
          })}

          {/* Nút thứ 5: Thêm (Drawer) */}
          <button
            type="button"
            onClick={() => setIsDrawerOpen(true)}
            className={`relative flex flex-col items-center justify-center min-h-[56px] py-1 transition-colors ${
              isCurrentTabInDrawer || isDrawerOpen
                ? 'text-[var(--teal)] font-bold'
                : 'text-[var(--mute)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            {(isCurrentTabInDrawer || isDrawerOpen) && (
              <span className="absolute top-0 inset-x-3 h-[3px] bg-[var(--teal)]"></span>
            )}

            <div className="relative flex items-center justify-center">
              <i
                className={`${
                  isCurrentTabInDrawer || isDrawerOpen ? 'ph' : 'ph'
                } ph-dots-three-outline text-xl`}
              ></i>
            </div>
            <span className="text-[11px] tracking-tight mt-0.5">Thêm</span>
          </button>
        </div>
      </nav>

      {/* =========================================================================
          BOTTOM SHEET DRAWER (TRƯỢT TỪ DƯỚI LÊN KHI BẤM "THÊM")
          ========================================================================= */}
      {isDrawerOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex flex-col justify-end">
          {/* Backdrop mờ */}
          <div
            className="fixed inset-0 bg-slate-900/50 transition-opacity animate-in fade-in duration-200"
            onClick={() => setIsDrawerOpen(false)}
            aria-hidden="true"
          ></div>

          {/* Khung nội dung Bottom Sheet */}
          <div className="relative bg-white rounded-t-3xl border-t border-slate-200 max-h-[75vh] flex flex-col overflow-hidden animate-in slide-in-from-bottom duration-300 pb-[env(safe-area-inset-bottom)]">
            {/* Thanh gạt (Drag Handle) */}
            <div className="pt-3 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-slate-300 rounded-full"></div>
            </div>

            {/* Header Sheet */}
            <div className="px-5 py-2.5 flex items-center justify-between border-b border-slate-100 shrink-0">
              <div className="flex items-center gap-2">
                <i className="ph ph-squares-four text-teal-700 text-base"></i>
                <h3 className="text-xs font-bold  tracking-wider text-slate-800">
                  Phân Hệ Mở Rộng
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className="w-7 h-7 flex items-center justify-center rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 text-sm transition-colors"
                title="Đóng menu"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            {/* Danh sách các tính năng còn lại (Dạng thẻ to dễ bấm) */}
            <div className="overflow-y-auto p-4 space-y-1.5 overscroll-contain">
              {drawerItems.length === 0 ? (
                <p className="text-center text-xs text-slate-400 py-6 italic">
                  Không có phân hệ bổ sung cho vai trò này.
                </p>
              ) : (
                drawerItems.map((item) => {
                  const isActive = activeTab === item.id;
                  const badgeValue = item.badgeKey ? badgeMap[item.badgeKey] : 0;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setIsDrawerOpen(false);
                      }}
                      className={`w-full flex items-center justify-between p-3 rounded-[var(--radius-lg)] text-xs transition-all ${
                        isActive
                          ? 'bg-teal-50 text-teal-900 font-bold border border-teal-200/80'
                          : 'bg-slate-50/70 hover:bg-slate-100/80 text-slate-700 font-medium border border-slate-200/50'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-9 h-9 rounded-[var(--radius-md)] flex items-center justify-center text-lg ${
                            isActive
                              ? 'bg-teal-600 text-white'
                              : 'bg-white text-slate-600 border border-slate-200/80'
                          }`}
                        >
                          <i className={`ph ${item.icon}`}></i>
                        </div>
                        <div className="text-left">
                          <div className="text-xs font-bold leading-tight">{item.label}</div>
                          <span className="text-[11px] text-slate-400 font-normal">
                            Truy cập phân hệ {item.label.toLowerCase()}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {badgeValue > 0 && (
                          <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-black bg-rose-600 text-white">
                            {badgeValue}
                          </span>
                        )}
                        <i className="ph ph-caret-right text-slate-400 text-xs"></i>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Nộp tiền ca 2 chạm cho Cửa hàng trưởng (NOTE 2) */}
      <MobileCashDeposit
        isOpen={isCashDepositOpen}
        onClose={() => setIsCashDepositOpen(false)}
        onDepositSuccess={() => {
          setIsCashDepositOpen(false);
          setActiveTab('shifts');
        }}
      />
    </>
  );
}
