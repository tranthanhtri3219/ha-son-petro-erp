import React, { useState, useMemo, useEffect, lazy, Suspense } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DataProvider, useData } from './contexts/DataContext';
import MainLayout from './layouts/MainLayout';
import { NAV_GROUPS } from './constants/navConfig';
import { canAccessNavItem } from './utils/permissionResolver';
import SplashScreen from './components/SplashScreen';
import ErrorBoundary from './components/ErrorBoundary';
import { LoadingSkeleton } from './components/ui/IndustrialUI';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';

// Lazy-loaded heavy business pages (tách chunk để tối ưu 4G ngoài trạm)
const Requests = lazy(() => import('./pages/Requests'));
const ShiftLogs = lazy(() => import('./pages/ShiftLogs'));
const CreditManagement = lazy(() => import('./pages/CreditManagement'));
const CustomerDirectory = lazy(() => import('./pages/CustomerDirectory'));
const TankLoss = lazy(() => import('./pages/TankLoss'));
const TasksReport = lazy(() => import('./pages/TasksReport'));
const PriceUpdates = lazy(() => import('./pages/PriceUpdates'));
const WorldMarketMacro = lazy(() => import('./pages/WorldMarketMacro'));
const PricingAnalytics = lazy(() => import('./pages/PricingAnalytics'));
const InventoryPnL = lazy(() => import('./pages/InventoryPnL'));
const GeneralAccounting = lazy(() => import('./pages/GeneralAccounting'));
const LedgersAndTax = lazy(() => import('./pages/LedgersAndTax'));
const AssetsAndBarem = lazy(() => import('./pages/AssetsAndBarem'));
const ItemsCatalog = lazy(() => import('./pages/ItemsCatalog'));
const HRPayroll = lazy(() => import('./pages/HRPayroll'));
const VoucherTemplates = lazy(() => import('./pages/VoucherTemplates'));
const ComplianceAndMaintenance = lazy(() => import('./pages/ComplianceAndMaintenance'));
const TreasuryAndLoans = lazy(() => import('./pages/TreasuryAndLoans'));
const CashFund = lazy(() => import('./pages/CashFund'));
const PurchasingHub = lazy(() => import('./pages/PurchasingHub'));
const SalesHub = lazy(() => import('./pages/SalesHub'));
const WarehouseHub = lazy(() => import('./pages/WarehouseHub'));
const ExecutiveReports = lazy(() => import('./pages/ExecutiveReports'));
const UsersManagement = lazy(() => import('./pages/UsersManagement'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const Settings = lazy(() => import('./pages/Settings'));
const AccountantVault = lazy(() => import('./pages/AccountantVault'));

function PageLoadingFallback() {
  return <LoadingSkeleton rows={5} />;
}

// Bảng ánh xạ định danh cũ / viết tắt sang Route ID chuẩn
const ROUTE_ALIASES = {
  world_macro: 'world_market',
  price_updates: 'prices',
  tasks_report: 'tasks',
  shift_logs: 'shifts',
  tank_loss: 'tanks',
  customers: 'customer_directory',
  credit: 'credits',
  pricing: 'pricing_analytics',
  general_accounting: 'accounting_gl',
  compliance: 'compliance_maintenance',
  treasury: 'treasury_loans',
  loans: 'treasury_loans',
  cashflow: 'treasury_loans',
  audit: 'audit_logs',
  logs: 'audit_logs',
  audit_trail: 'audit_logs',
  vault: 'accountant_vault',
  accountant_vault: 'accountant_vault',
  warehouse: 'warehouse_hub',
  kho: 'warehouse_hub',
};

function Workspace() {
  const { userProfile, isAuthenticated, consentRequired, acceptPersonalDataConsent, logout } = useAuth();
  const { requests, tasks, lossWarningStationsCount, overLimitCount, safeSystemConfig, systemConfig } = useData();
  const [isSavingConsent, setIsSavingConsent] = useState(false);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [searchQuery, setSearchQuery] = useState('');
  const [routeNotice, setRouteNotice] = useState(null);
  const [isInitializing, setIsInitializing] = useState(true);

  // Đồng bộ tiêu đề trang và favicon động theo cấu hình thương hiệu (White-label)
  useEffect(() => {
    const brand = safeSystemConfig?.companyLegal || systemConfig?.companyLegal;
    const companyDisplayName = brand?.shortName || brand?.companyName || 'Petro ERP';
    document.title = `${companyDisplayName} — Hệ thống ERP & Kế toán`;

    const faviconSrc = brand?.faviconUrl || brand?.faviconDataUrl;
    if (faviconSrc) {
      let iconLink = document.querySelector("link[rel~='icon']");
      if (!iconLink) {
        iconLink = document.createElement('link');
        iconLink.rel = 'icon';
        document.head.appendChild(iconLink);
      }
      iconLink.href = faviconSrc;
    }
  }, [safeSystemConfig?.companyLegal, systemConfig?.companyLegal]);

  // Màn hình chờ SplashScreen tải dữ liệu ban đầu tối thiểu 650ms để không bị chớp giật
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsInitializing(false);
    }, 650);
    return () => clearTimeout(timer);
  }, []);

  // ROUTE GUARD: Kiểm tra quyền truy cập theo role_code + phân quyền bổ trợ chi tiết từng tài khoản
  useEffect(() => {
    const canonicalId = ROUTE_ALIASES[activeTab] || activeTab;
    const allItems = NAV_GROUPS.flatMap((g) => g.items);
    const targetItem = allItems.find((i) => i.id === canonicalId);

    // Nếu màn hình không tồn tại hoặc không nằm trong quyền hiệu lực của tài khoản hiện hành
    if (!userProfile) return;
    if (!targetItem || !canAccessNavItem(targetItem, userProfile, safeSystemConfig || systemConfig)) {
      if (activeTab !== 'dashboard') {
        setActiveTab('dashboard');
        setRouteNotice({
          title: 'Phân Quyền Hạn Chế / Truy Cập Bị Từ Chối',
          message: `Phân hệ "${targetItem ? targetItem.label : activeTab}" không thuộc thẩm quyền truy cập hiện tại của tài khoản ${userProfile?.full_name || userProfile?.role_name}. Hệ thống đã tự động chuyển hướng bạn về Bảng điều khiển Tổng quan KPI.`,
          time: Date.now(),
        });
      }
    } else if (canonicalId !== activeTab) {
      // Chuẩn hóa alias về ID chính
      setActiveTab(canonicalId);
    }
  }, [userProfile, safeSystemConfig, systemConfig, activeTab]);

  // Tự động tắt thông báo sau 5 giây
  useEffect(() => {
    if (routeNotice) {
      const timer = setTimeout(() => {
        setRouteNotice(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [routeNotice]);

  const pendingCount = useMemo(() => {
    if (!userProfile) return 0;
    if (userProfile?.role_code === 'DIRECTOR') {
      return requests.filter((r) => r.status === 'CHECKED' || r.status === 'PENDING').length;
    }
    if (userProfile?.role_code === 'ACCOUNTANT') {
      return requests.filter((r) => r.status === 'PENDING').length;
    }
    return requests.filter((r) => r.status === 'PENDING' || r.status === 'CHECKED').length;
  }, [requests, userProfile]);

  const openTasksCount = useMemo(() => {
    return tasks.filter((t) => t.status !== 'COMPLETED').length;
  }, [tasks]);

  if (isInitializing) {
    return <SplashScreen />;
  }

  if (!isAuthenticated) {
    return <Login />;
  }

  if (consentRequired) {
    const companyDisplayName = safeSystemConfig?.companyLegal?.companyName || systemConfig?.companyLegal?.companyName || 'Doanh nghiệp';
    return (
      <div className="min-h-screen bg-[#f0fdfa] flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white rounded-2xl shadow-lg border border-teal-100 p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <i className="ph-duotone ph-shield-check text-2xl" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Xác nhận Quyền Riêng Tư & Xử Lý Dữ Liệu Cá Nhân
              </h2>
              <p className="text-xs text-slate-500">
                Tuân thủ Nghị định 13/2023/NĐ-CP • {companyDisplayName}
              </p>
            </div>
          </div>
          <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200/70 text-xs text-slate-700 space-y-2 leading-relaxed">
            <p>
              Hệ thống ERP kế toán & nhân sự lưu trữ có mã hóa thông tin công tác, tài khoản ngân hàng nhận lương, mã số thuế và nhật ký kiểm toán thao tác của bạn.
            </p>
            <p>
              Mọi thao tác mở khóa xem dữ liệu nhạy cảm (CCCD, MST, Tài khoản ngân hàng) và xuất báo cáo Excel đều được ghi nhận vào sổ Nhật ký kiểm toán (Audit Log).
            </p>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={logout}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Đăng xuất
            </button>
            <button
              type="button"
              disabled={isSavingConsent}
              onClick={async () => {
                setIsSavingConsent(true);
                try {
                  await acceptPersonalDataConsent();
                } finally {
                  setIsSavingConsent(false);
                }
              }}
              className="px-5 py-2 rounded-xl bg-[#0F294A] hover:bg-[#12355B] disabled:opacity-60 text-white text-xs font-bold shadow-sm"
            >
              {isSavingConsent ? 'Đang ghi nhận...' : 'Tôi đã đọc & Đồng ý tiếp tục'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <MainLayout
      activeTab={activeTab}
      setActiveTab={setActiveTab}
      pendingCount={pendingCount}
      openTasksCount={openTasksCount}
      lossWarningCount={lossWarningStationsCount}
      overLimitCount={overLimitCount}
      searchQuery={searchQuery}
      setSearchQuery={setSearchQuery}
    >
      {/* Toast thông báo Route Guard khi cố truy cập trái quyền */}
      {routeNotice && (
        <div className="mb-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 shadow-sm flex items-start justify-between gap-3 animate-fadeIn">
          <div className="flex items-start gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-amber-100 flex items-center justify-center text-amber-700 shrink-0 mt-0.5 font-bold">
              <i className="ph-bold ph-shield-warning text-base"></i>
            </div>
            <div>
              <h4 className="font-bold text-xs uppercase tracking-wide text-amber-900">
                {routeNotice.title}
              </h4>
              <p className="text-xs text-amber-800 mt-0.5 leading-relaxed font-medium">
                {routeNotice.message}
              </p>
            </div>
          </div>
          <button
            onClick={() => setRouteNotice(null)}
            className="text-amber-500 hover:text-amber-800 p-1 rounded-lg hover:bg-amber-100 transition-colors"
            title="Đóng thông báo"
          >
            <i className="ph-bold ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* Hiển thị phân hệ tương ứng theo activeTab được bọc ErrorBoundary & Suspense */}
      <ErrorBoundary key={activeTab} onNavigateDashboard={() => setActiveTab('dashboard')}>
        <Suspense fallback={<PageLoadingFallback />}>
          {activeTab === 'dashboard' && <Dashboard setActiveTab={setActiveTab} searchQuery={searchQuery} />}
          {activeTab === 'cash_fund' && <CashFund setActiveTab={setActiveTab} />}
          {activeTab === 'purchasing_hub' && <PurchasingHub setActiveTab={setActiveTab} />}
          {activeTab === 'sales_hub' && <SalesHub setActiveTab={setActiveTab} />}
          {activeTab === 'warehouse_hub' && <WarehouseHub setActiveTab={setActiveTab} />}
          {activeTab === 'requests' && <Requests searchQuery={searchQuery} />}
          {activeTab === 'shifts' && <ShiftLogs searchQuery={searchQuery} setActiveTab={setActiveTab} />}
          {activeTab === 'credits' && <CreditManagement searchQuery={searchQuery} />}
          {activeTab === 'customer_directory' && <CustomerDirectory searchQuery={searchQuery} />}
          {activeTab === 'tanks' && <TankLoss />}
          {activeTab === 'tasks' && <TasksReport searchQuery={searchQuery} />}
          {activeTab === 'prices' && <PriceUpdates />}
          {activeTab === 'world_market' && <WorldMarketMacro setActiveTab={setActiveTab} />}
          {activeTab === 'pricing_analytics' && <PricingAnalytics setActiveTab={setActiveTab} />}
          {activeTab === 'inventory_pnl' && <InventoryPnL setActiveTab={setActiveTab} />}
          {activeTab === 'accounting_gl' && <GeneralAccounting setActiveTab={setActiveTab} />}
          {activeTab === 'ledgers_tax' && <LedgersAndTax />}
          {activeTab === 'assets_barem' && <AssetsAndBarem />}
          {activeTab === 'items_catalog' && <ItemsCatalog />}
          {activeTab === 'hr_payroll' && <HRPayroll setActiveTab={setActiveTab} />}
          {activeTab === 'voucher_templates' && <VoucherTemplates />}
          {activeTab === 'compliance_maintenance' && <ComplianceAndMaintenance searchQuery={searchQuery} />}
          {activeTab === 'treasury_loans' && <TreasuryAndLoans searchQuery={searchQuery} setActiveTab={setActiveTab} />}
          {activeTab === 'executive_reports' && <ExecutiveReports setActiveTab={setActiveTab} />}
          {activeTab === 'users' && <UsersManagement setActiveTab={setActiveTab} />}
          {activeTab === 'audit_logs' && <AuditLogs searchQuery={searchQuery} />}
          {activeTab === 'settings' && <Settings />}
          {activeTab === 'accountant_vault' && (
            userProfile?.role_code === 'ACCOUNTANT' ? (
              <AccountantVault searchQuery={searchQuery} setActiveTab={setActiveTab} />
            ) : (
              <div className="bg-white rounded-2xl border border-rose-200 p-8 text-center max-w-lg mx-auto my-12 shadow-xs">
                <div className="w-14 h-14 bg-rose-50 text-rose-600 rounded-2xl flex items-center justify-center mx-auto mb-4 text-2xl shadow-2xs">
                  <i className="ph-bold ph-shield-warning"></i>
                </div>
                <h2 className="text-lg font-bold text-slate-900 mb-2">403 — Từ chối truy cập</h2>
                <p className="text-xs text-slate-600 mb-5 leading-relaxed">
                  Phân hệ <b>Két sắt Tài khoản Kế toán</b> là khu vực bảo mật 3 lớp, chỉ dành riêng cho vai trò Kế toán.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('dashboard')}
                  className="px-4 py-2 bg-teal-600 text-white rounded-xl text-xs font-bold hover:bg-teal-700 shadow-xs"
                >
                  Quay lại Bảng điều khiển
                </button>
              </div>
            )
          )}
        </Suspense>
      </ErrorBoundary>
    </MainLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <DataProvider>
        <Workspace />
      </DataProvider>
    </AuthProvider>
  );
}
