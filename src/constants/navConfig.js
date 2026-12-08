/**
 * Cấu hình danh mục điều hướng (Navigation Groups) - Industrial Minimalism
 * Sử dụng thống nhất 1 bộ icon duy nhất: Phosphor regular (ph ph-*)
 */
export const NAV_GROUPS = [
  {
    id: 'overview',
    title: 'Tổng quan',
    icon: 'ph-squares-four',
    isSingle: true,
    items: [
      {
        id: 'dashboard',
        label: 'Tổng quan',
        icon: 'ph-squares-four',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'],
      },
    ],
  },
  {
    id: 'reports',
    title: 'Báo cáo',
    icon: 'ph-chart-bar',
    isSingle: false,
    items: [
      {
        id: 'executive_reports',
        label: 'Báo cáo Quản trị',
        icon: 'ph-files',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'inventory_pnl',
        label: 'NXT & Lãi lỗ',
        icon: 'ph-chart-pie-slice',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
    ],
  },
  {
    id: 'bulletin',
    title: 'Bảng tin',
    icon: 'ph-trend-up',
    isSingle: true,
    items: [
      {
        id: 'world_market',
        label: 'Bảng tin',
        icon: 'ph-trend-up',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'],
      },
    ],
  },
  {
    id: 'announcements',
    title: 'Thông báo',
    icon: 'ph-megaphone',
    isSingle: false,
    items: [
      {
        id: 'prices',
        label: 'Điều hành giá',
        icon: 'ph-gas-pump',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'],
      },
      {
        id: 'tasks',
        label: 'Giao việc',
        icon: 'ph-check-square-offset',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'],
        badgeKey: 'openTasksCount',
      },
    ],
  },
  {
    id: 'business',
    title: 'Kinh doanh',
    icon: 'ph-gas-pump',
    isSingle: false,
    items: [
      {
        id: 'shifts',
        label: 'Chốt ca M16',
        icon: 'ph-vault',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
      },
      {
        id: 'tanks',
        label: 'Đo bồn & Hao hụt',
        icon: 'ph-drop-half-bottom',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
        badgeKey: 'lossWarningCount',
      },
      {
        id: 'customer_directory',
        label: 'Khách hàng & NCC',
        icon: 'ph-address-book',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES'],
      },
      {
        id: 'credits',
        label: 'Công nợ KH & NCC',
        icon: 'ph-credit-card',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'],
        badgeKey: 'overLimitCount',
      },
      {
        id: 'pricing_analytics',
        label: 'Canh giá',
        icon: 'ph-trend-up',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'purchasing_hub',
        label: 'Mua hàng',
        icon: 'ph-shopping-cart',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'sales_hub',
        label: 'Bán hàng',
        icon: 'ph-storefront',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES'],
      },
      {
        id: 'warehouse_hub',
        label: 'Kho hàng',
        icon: 'ph-warehouse',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
      },
    ],
  },
  {
    id: 'admin',
    title: 'Hành chính',
    icon: 'ph-briefcase',
    isSingle: false,
    items: [
      {
        id: 'hr_payroll',
        label: 'Lương & Chấm công',
        icon: 'ph-money',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'voucher_templates',
        label: 'Chứng từ & In ấn',
        icon: 'ph-printer',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES'],
      },
      {
        id: 'compliance_maintenance',
        label: 'Pháp lý & Kiểm định',
        icon: 'ph-shield-check',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
        badgeKey: 'complianceAlertCount',
      },
    ],
  },
  {
    id: 'accounting',
    title: 'Kế toán',
    icon: 'ph-calculator',
    isSingle: false,
    items: [
      {
        id: 'accounting_gl',
        label: 'Kế toán Tổng hợp',
        icon: 'ph-books',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'ledgers_tax',
        label: 'Sổ sách & HĐĐT',
        icon: 'ph-file-xls',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'assets_barem',
        label: 'TSCĐ & Barem bồn',
        icon: 'ph-wrench',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'items_catalog',
        label: 'Danh mục VTHH',
        icon: 'ph-package',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'accountant_vault',
        label: 'Két sắt Tài khoản',
        icon: 'ph-vault',
        roles: ['ACCOUNTANT'],
      },
    ],
  },
  {
    id: 'finance',
    title: 'Tài chính',
    icon: 'ph-bank',
    isSingle: false,
    items: [
      {
        id: 'cash_fund',
        label: 'Quỹ tiền mặt',
        icon: 'ph-wallet',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
      },
      {
        id: 'treasury_loans',
        label: 'Tiền gửi & Vay',
        icon: 'ph-coins',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
        badgeKey: 'loanAlertCount',
      },
      {
        id: 'requests',
        label: 'Đề nghị Chi & Tạm ứng',
        icon: 'ph-signature',
        roles: ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'],
        badgeKey: 'pendingCount',
      },
    ],
  },
  {
    id: 'system',
    title: 'Hệ thống',
    icon: 'ph-gear',
    isSingle: false,
    items: [
      {
        id: 'users',
        label: 'Nhân sự',
        icon: 'ph-users',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'audit_logs',
        label: 'Nhật ký',
        icon: 'ph-shield-checkered',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
      {
        id: 'settings',
        label: 'Cài đặt',
        icon: 'ph-sliders',
        roles: ['DIRECTOR', 'ACCOUNTANT'],
      },
    ],
  },
];

export const NAV_SECTIONS = NAV_GROUPS;
