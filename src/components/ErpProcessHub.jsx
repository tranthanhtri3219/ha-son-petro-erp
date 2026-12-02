import React, { useState, useEffect, useRef } from 'react';

/**
 * ErpProcessHub — Bố cục Quy trình ERP chuẩn Soft Minimalism tái sử dụng đồng bộ cho 5 phân hệ
 * (Tiền mặt, Tiền gửi, Mua hàng, Bán hàng, Tổng hợp).
 *
 * Props:
 * - title: Tiêu đề phân hệ
 * - headerBadge: Pill/badge ngắn cùng hàng (tùy chọn)
 * - headerRight: Nút hành động nhanh góc phải header (tùy chọn)
 * - tabs: Array<{ id, label, icon, badge }>
 * - activeTab: string
 * - onTabChange: (tabId) => void
 * - flowNodes: Array<{
 *     id, label, sublabel, icon, accentClass,
 *     onClick?: () => void,
 *     menuItems?: Array<{ id, label, desc?, icon?, badge?, onClick: () => void }>
 *   }>
 * - flowLayout: 'CASH_4' | 'BANK_4' | 'LINEAR' (mặc định sơ đồ 4 nút ERP: [0] -> ([1] & [2]) -> [3])
 * - quickReports: Array<{ id, label, code?, icon?, onClick: () => void }>
 * - bottomShortcuts: Array<{ id, label, icon?, onClick: () => void }>
 * - children: Nội dung tab tác nghiệp khi activeTab !== 'process' (hoặc banner dưới flow nếu muốn)
 */
export default function ErpProcessHub({
  title,
  headerBadge,
  headerRight,
  tabs = [],
  activeTab,
  onTabChange,
  flowNodes = [],
  quickReports = [],
  bottomShortcuts = [],
  processNotice,
  children,
}) {
  const [openMenuNodeId, setOpenMenuNodeId] = useState(null);
  const hubRef = useRef(null);

  useEffect(() => {
    const handleOutside = (e) => {
      if (hubRef.current && !hubRef.current.contains(e.target)) {
        setOpenMenuNodeId(null);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setOpenMenuNodeId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const handleNodeClick = (node) => {
    if (Array.isArray(node.menuItems) && node.menuItems.length > 0) {
      setOpenMenuNodeId((prev) => (prev === node.id ? null : node.id));
    } else if (typeof node.onClick === 'function') {
      setOpenMenuNodeId(null);
      node.onClick();
    }
  };

  const renderFlowNodeCard = (node) => {
    if (!node) return null;
    const hasMenu = Array.isArray(node.menuItems) && node.menuItems.length > 0;
    const isMenuOpen = openMenuNodeId === node.id;

    return (
      <div key={node.id} className="relative">
        <button
          type="button"
          onClick={() => handleNodeClick(node)}
          className={`w-full text-left bg-white rounded-[var(--radius-lg)] p-4 border transition-all flex items-center justify-between gap-3 group cursor-pointer ${
            isMenuOpen
              ? 'border-teal-400-[0_8px_24px_-4px_rgba(13,148,136,0.16)] ring-2 ring-teal-500/15'
              : 'border-slate-100/90-[0_2px_12px_-3px_rgba(15,23,42,0.05)] hover:-[0_6px_20px_-4px_rgba(15,23,42,0.08)] hover:border-teal-200/80'
          }`}
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className={`w-11 h-11 rounded-[var(--radius-md)] flex items-center justify-center shrink-0 transition-transform group-hover:scale-105 ${
                node.accentClass || 'bg-teal-50 text-teal-600'
              }`}
            >
              <i className={`${node.icon || 'ph ph-circle'} text-xl`} />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 tracking-tight truncate">
                {node.label}
              </div>
              {node.sublabel && (
                <div className="text-[11px] text-slate-500 truncate mt-0.5">{node.sublabel}</div>
              )}
            </div>
          </div>

          <span className="w-7 h-7 rounded-lg bg-slate-50 group-hover:bg-[#E8F7F4] text-slate-400 group-hover:text-[#0D9488] flex items-center justify-center shrink-0 transition-colors">
            <i
              className={`ph ${
                hasMenu ? (isMenuOpen ? 'ph-caret-up' : 'ph-caret-down') : 'ph-arrow-right'
              } text-xs`}
            />
          </span>
        </button>

        {/* Dropdown Popover chọn nghiệp vụ */}
        {hasMenu && isMenuOpen && (
          <div className="absolute left-0 right-0 sm:right-auto sm:min-w-[300px] top-full mt-2 z-30 bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_14px_34px_-6px_rgba(15,23,42,0.16)] p-2 space-y-1">
            {node.menuItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setOpenMenuNodeId(null);
                  item.onClick?.();
                }}
                className="w-full text-left px-3 py-2.5 rounded-[var(--radius-md)] hover:bg-[#E8F7F4]/70 flex items-center justify-between gap-2.5 transition-colors group cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-7 h-7 rounded-lg bg-slate-50 group-hover:bg-white text-slate-600 group-hover:text-[#0D9488] flex items-center justify-center shrink-0">
                    <i className={`${item.icon || 'ph ph-file-plus'} text-sm`} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800 group-hover:text-slate-950 truncate">
                      {item.label}
                    </div>
                    {item.desc && (
                      <div className="text-[11px] text-slate-400 truncate">{item.desc}</div>
                    )}
                  </div>
                </div>
                {item.badge && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-slate-100 text-slate-600 shrink-0">
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const node0 = flowNodes[0];
  const node1 = flowNodes[1];
  const node2 = flowNodes[2];
  const node3 = flowNodes[3];
  const node4 = flowNodes[4];

  return (
    <div ref={hubRef} className="space-y-5">
      {/* Header gọn trên 1 hàng */}
      {(title || headerBadge || headerRight) && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {title && <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">{title}</h1>}
            {headerBadge}
          </div>
          {headerRight && <div className="flex flex-wrap items-center gap-2">{headerRight}</div>}
        </div>
      )}

      {/* Thanh Tab phụ trên cùng (Segmented Control Soft Minimalism) */}
      {tabs.length > 0 && (
        <div className="bg-white rounded-[var(--radius-lg)] px-3 py-2-[0_2px_10px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 overflow-x-auto">
        <div className="inline-flex items-center gap-1 min-w-max">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setOpenMenuNodeId(null);
                  onTabChange?.(tab.id);
                }}
                className={`px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#E8F7F4] text-[#0D9488]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {tab.icon && <i className={`${tab.icon} text-sm`} />}
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge !== null && tab.badge !== 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold tabular-nums ${
                      isActive ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      )}

      {/* Nội dung Tab Quy trình */}
      {activeTab === 'process' ? (
        <div className="space-y-5">
          {processNotice}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* CỘT TRÁI (70% Desktop -> 8/12 hoặc 7/10 ~ lg:col-span-8): Sơ đồ luồng nghiệp vụ */}
            <div className="lg:col-span-8 bg-white rounded-[var(--radius-lg)] p-5 sm:p-6-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 space-y-5">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <h2 className="text-xs font-bold  tracking-wider text-slate-400">
                  Sơ đồ quy trình nghiệp vụ chuẩn TT99/2025
                </h2>
                <span className="text-[11px] text-slate-400">Bấm từng bước để thao tác nhanh</span>
              </div>

              {/* Sơ đồ 4 nút: [0] -> ([1] & [2]) -> [3] */}
              <div className="space-y-3 py-1">
                {/* Bước 1 (Đầu luồng) */}
                <div className="max-w-md mx-auto">{renderFlowNodeCard(node0)}</div>

                {/* Đường nối nhánh phân đôi */}
                <div className="hidden sm:flex flex-col items-center pointer-events-none" aria-hidden="true">
                  <div className="w-px h-4 bg-slate-200" />
                  <div className="w-1/2 h-px bg-slate-200" />
                  <div className="w-1/2 flex justify-between">
                    <div className="w-px h-4 bg-slate-200" />
                    <div className="w-px h-4 bg-slate-200" />
                  </div>
                </div>
                <div className="sm:hidden flex justify-center py-0.5 text-slate-300" aria-hidden="true">
                  <i className="ph ph-arrow-down text-sm" />
                </div>

                {/* Bước 2 & 3 (Thu tiền & Chi tiền song song) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {renderFlowNodeCard(node1)}
                  {renderFlowNodeCard(node2)}
                </div>

                {/* Đường nối hợp lưu về bước cuối */}
                <div className="hidden sm:flex flex-col items-center pointer-events-none" aria-hidden="true">
                  <div className="w-1/2 flex justify-between">
                    <div className="w-px h-4 bg-slate-200" />
                    <div className="w-px h-4 bg-slate-200" />
                  </div>
                  <div className="w-1/2 h-px bg-slate-200" />
                  <div className="w-px h-4 bg-slate-200" />
                </div>
                <div className="sm:hidden flex justify-center py-0.5 text-slate-300" aria-hidden="true">
                  <i className="ph ph-arrow-down text-sm" />
                </div>

                {/* Bước 4 (Chốt kiểm kê / Đối chiếu) */}
                <div className="max-w-md mx-auto">{renderFlowNodeCard(node3)}</div>

                {/* Bước 5 (Tùy chọn cho quy trình Tổng hợp 5 bước) */}
                {node4 && (
                  <>
                    <div className="flex justify-center py-0.5 text-slate-300" aria-hidden="true">
                      <div className="w-px h-4 bg-slate-200 hidden sm:block" />
                      <i className="ph ph-arrow-down text-sm sm:hidden" />
                    </div>
                    <div className="max-w-md mx-auto">{renderFlowNodeCard(node4)}</div>
                  </>
                )}
              </div>

              {/* Thanh lối tắt đáy */}
              {bottomShortcuts.length > 0 && (
                <div className="pt-4 border-t border-slate-100">
                  <div className="text-[11px] font-semibold  tracking-wider text-slate-400 mb-2.5">
                    Danh mục & Tiện ích liên quan
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {bottomShortcuts.map((sc) => (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={sc.onClick}
                        className="px-3 py-1.5 rounded-[var(--radius-md)] bg-slate-50 hover:bg-[#E8F7F4] text-slate-700 hover:text-[#0D9488] border border-slate-100 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        {sc.icon && <i className={`${sc.icon} text-sm`} />}
                        <span>{sc.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* CỘT PHẢI (30% Desktop -> lg:col-span-4): Thẻ Báo cáo nhanh */}
            <div className="lg:col-span-4 bg-white rounded-[var(--radius-lg)] p-5-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 space-y-3">
              <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
                <div className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
                  <i className="ph ph-chart-line-up text-lg" />
                </div>
                <div>
                  <h2 className="text-xs font-bold  tracking-wider text-slate-800">
                    Báo cáo nhanh
                  </h2>
                  <p className="text-[11px] text-slate-400">Mở thẳng sổ chi tiết & biểu mẫu</p>
                </div>
              </div>

              <div className="divide-y divide-slate-100">
                {quickReports.map((rep) => (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={rep.onClick}
                    className="w-full py-2.5 px-2 -mx-2 rounded-[var(--radius-md)] hover:bg-[#F4FAF9] text-left flex items-center justify-between gap-2 transition-colors group cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <i
                        className={`${
                          rep.icon || 'ph ph-file-text'
                        } text-slate-400 group-hover:text-[#0D9488] text-base shrink-0`}
                      />
                      <span className="text-xs font-medium text-slate-700 group-hover:text-slate-950 truncate">
                        {rep.label}
                      </span>
                    </div>
                    {rep.code ? (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 group-hover:bg-[#E8F7F4] text-[11px] font-mono font-bold text-slate-500 group-hover:text-[#0D9488] shrink-0">
                        {rep.code}
                      </span>
                    ) : (
                      <i className="ph ph-caret-right text-slate-300 group-hover:text-[#0D9488] text-xs shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        children
      )}
    </div>
  );
}
