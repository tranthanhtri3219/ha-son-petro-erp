import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useData } from '../contexts/DataContext';
import { useAuth } from '../contexts/AuthContext';
import { getTodayVN } from '../utils/vnDate';
import { isSupabaseMode } from '../utils/dataMode';

// Helper format số tiền VNĐ chuẩn kế toán
const formatVND = (num) => {
  if (num === null || num === undefined || isNaN(num)) return '0 ₫';
  return Math.round(num).toLocaleString('vi-VN') + ' ₫';
};

// Helper format ngày giờ
const formatDateTime = (dateStr) => {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
};

// Map nhãn và màu sắc cho các Phân hệ
const MODULE_CONFIG = {
  CreditManagement: {
    label: 'Công nợ B2B',
    icon: 'ph-credit-card',
    bg: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  ShiftLogs: {
    label: 'Chốt ca & Két',
    icon: 'ph-vault',
    bg: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
  },
  GeneralAccounting: {
    label: 'Sổ Cái Kế Toán',
    icon: 'ph-books',
    bg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  PriceUpdates: {
    label: 'Điều hành Giá',
    icon: 'ph-trend-up',
    bg: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  LedgersAndTax: {
    label: 'Sổ Sách & Thuế',
    icon: 'ph-lock-simple',
    bg: 'bg-purple-50 text-purple-700 border-purple-200',
  },
  InventoryPnL: {
    label: 'P&L & Phân bổ',
    icon: 'ph-chart-pie-slice',
    bg: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
  },
  Requests: {
    label: 'Trình ký & Chi tiền',
    icon: 'ph-paper-plane-tilt',
    bg: 'bg-teal-50 text-teal-700 border-teal-200',
  },
};

// Map nhãn và màu cho Hành động
const ACTION_CONFIG = {
  UNLOCK_DOCUMENT: {
    label: 'Mở khóa sửa chứng từ',
    color: 'bg-amber-100 text-amber-800 border-amber-300',
  },
  OVERRIDE_CREDIT_LIMIT: {
    label: 'Mở khóa ngoại lệ hạn mức',
    color: 'bg-amber-100 text-amber-800 border-amber-300',
  },
  UPDATE_SHIFT: {
    label: 'Hiệu chỉnh chốt ca',
    color: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
  },
  CONFIRM_BANK_DEPOSIT: {
    label: 'Khớp tiền nộp NH (1111/1121)',
    color: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  },
  CANCEL_JOURNAL_ENTRY: {
    label: 'Hủy bút toán sổ cái',
    color: 'bg-red-100 text-red-800 border-red-300',
  },
  REVERSE_JOURNAL_ENTRY: {
    label: 'Đảo định khoản bút toán',
    color: 'bg-orange-100 text-orange-800 border-orange-300',
  },
  CHANGE_PRICE_ORDER: {
    label: 'Phát lệnh đổi giá bán lẻ',
    color: 'bg-rose-100 text-rose-800 border-rose-300',
  },
  LOCK_ACCOUNTING_PERIOD: {
    label: 'Khóa sổ kỳ kế toán',
    color: 'bg-purple-100 text-purple-800 border-purple-300',
  },
  RUN_OFFICE_ALLOCATION: {
    label: 'Phân bổ chi phí VP về trạm',
    color: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
  },
};

// Map vai trò sang màu badge
const ROLE_BADGES = {
  DIRECTOR: 'bg-purple-100 text-purple-800 border-purple-300',
  ACCOUNTANT: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
  STATION_MGR: 'bg-amber-100 text-amber-800 border-amber-300',
  SALES: 'bg-emerald-100 text-emerald-800 border-emerald-300',
};

export default function AuditLogs({ searchQuery: externalQuery = '' }) {
  const { userProfile } = useAuth();
  const { auditLogs: contextAuditLogs = [], systemConfig, fetchAuditLogs } = useData();
  const isSupa = isSupabaseMode();

  // Bộ lọc nội bộ
  const [localSearch, setLocalSearch] = useState('');
  const [filterModule, setFilterModule] = useState('ALL');
  const [filterAction, setFilterAction] = useState('ALL');
  const [filterUser, setFilterUser] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [serverPage, setServerPage] = useState(1);
  const [serverRows, setServerRows] = useState([]);
  const [serverTotal, setServerTotal] = useState(0);
  const [loadingServer, setLoadingServer] = useState(false);

  const loadServerAuditPage = useCallback(async () => {
    if (!isSupa || !userProfile?.company_id || typeof fetchAuditLogs !== 'function') return;
    setLoadingServer(true);
    try {
      const res = await fetchAuditLogs({
        companyId: userProfile.company_id,
        page: serverPage,
        pageSize: 50,
        filters: {
          module: filterModule,
          action: filterAction,
          dateFrom: startDate || undefined,
          dateTo: endDate || undefined,
        },
      });
      if (!res?.error) {
        setServerRows(res.data || []);
        setServerTotal(Number(res.totalCount || 0));
      }
    } finally {
      setLoadingServer(false);
    }
  }, [isSupa, userProfile?.company_id, fetchAuditLogs, serverPage, filterModule, filterAction, startDate, endDate]);

  useEffect(() => {
    if (isSupa) loadServerAuditPage();
  }, [isSupa, loadServerAuditPage]);

  const auditLogs = isSupa ? (serverRows.length > 0 || serverTotal > 0 ? serverRows : contextAuditLogs) : contextAuditLogs;

  // Modal xem chi tiết Diff
  const [selectedLog, setSelectedLog] = useState(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [copiedStatus, setCopiedStatus] = useState(false);

  // Danh sách duy nhất người dùng và phân hệ
  const userList = useMemo(() => {
    const set = new Set();
    auditLogs.forEach((l) => {
      if (l.performed_by_name) set.add(l.performed_by_name);
    });
    return Array.from(set);
  }, [auditLogs]);

  // Bộ lọc dữ liệu
  const filteredLogs = useMemo(() => {
    const q = (localSearch || externalQuery || '').trim().toLowerCase();

    return auditLogs.filter((log) => {
      // 1. Tìm kiếm văn bản
      if (q) {
        const textToSearch = [
          log.id,
          log.performed_by_name,
          log.performed_by_role,
          log.module,
          log.module_name,
          log.action,
          log.action_name,
          log.target_id,
          log.target_name,
          log.note,
          log.ip_address,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        if (!textToSearch.includes(q)) return false;
      }

      // 2. Lọc theo Phân hệ
      if (filterModule !== 'ALL' && log.module !== filterModule) return false;

      // 3. Lọc theo Hành động
      if (filterAction !== 'ALL' && log.action !== filterAction) return false;

      // 4. Lọc theo Người dùng
      if (filterUser !== 'ALL' && log.performed_by_name !== filterUser) return false;

      // 5. Lọc theo Ngày bắt đầu
      if (startDate) {
        const logDate = (log.timestamp || '').slice(0, 10);
        if (logDate < startDate) return false;
      }

      // 6. Lọc theo Ngày kết thúc
      if (endDate) {
        const logDate = (log.timestamp || '').slice(0, 10);
        if (logDate > endDate) return false;
      }

      return true;
    });
  }, [auditLogs, localSearch, externalQuery, filterModule, filterAction, filterUser, startDate, endDate]);

  // Tính toán KPI
  const stats = useMemo(() => {
    const total = auditLogs.length;
    const overrides = auditLogs.filter((l) => l.action === 'OVERRIDE_CREDIT_LIMIT').length;
    const shiftEdits = auditLogs.filter((l) => l.action === 'UPDATE_SHIFT').length;
    const glAdjustments = auditLogs.filter((l) =>
      ['CANCEL_JOURNAL_ENTRY', 'REVERSE_JOURNAL_ENTRY', 'RUN_OFFICE_ALLOCATION'].includes(l.action)
    ).length;

    return { total, overrides, shiftEdits, glAdjustments };
  }, [auditLogs]);

  // Xuất CSV chuẩn tiếng Việt (UTF-8 with BOM)
  const handleExportCSV = () => {
    const headers = [
      'Mã Log',
      'Thời Gian',
      'Người Thực Hiện',
      'Vai Trò',
      'Email',
      'Địa Chỉ IP',
      'Phân Hệ',
      'Hành Động',
      'Mã Đối Tượng',
      'Tên Đối Tượng',
      'Căn Cứ / Lý Do',
    ];

    const rows = filteredLogs.map((l) => [
      `"${l.id || ''}"`,
      `"${l.timestamp || ''}"`,
      `"${l.performed_by_name || ''}"`,
      `"${l.performed_by_role || ''}"`,
      `"${l.performed_by_email || ''}"`,
      `"${l.ip_address || ''}"`,
      `"${l.module_name || l.module || ''}"`,
      `"${l.action_name || l.action || ''}"`,
      `"${l.target_id || ''}"`,
      `"${l.target_name || ''}"`,
      `"${(l.note || '').replace(/"/g, '""')}"`,
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    const companySlug = (systemConfig?.companyLegal?.shortName || 'PetroERP').replace(/\s+/g, '_');
    link.setAttribute(
      'download',
      `Audit_Logs_${companySlug}_${getTodayVN()}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Helper render chi tiết so sánh Old Value vs New Value
  const renderValueDiff = (oldVal, newVal) => {
    if (!oldVal && !newVal) {
      return (
        <p className="text-gray-400 italic text-xs">
          Không có dữ liệu đối sánh chi tiết.
        </p>
      );
    }

    const isOldObj = typeof oldVal === 'object' && oldVal !== null;
    const isNewObj = typeof newVal === 'object' && newVal !== null;

    if (isOldObj || isNewObj) {
      const allKeys = Array.from(
        new Set([...Object.keys(oldVal || {}), ...Object.keys(newVal || {})])
      );

      return (
        <div className="space-y-2">
          <table className="w-full text-xs border border-gray-200 rounded-lg overflow-hidden">
            <thead className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
              <tr>
                <th className="py-2 px-3 text-left w-1/4 border-b border-gray-200">
                  Trường Dữ Liệu
                </th>
                <th className="py-2 px-3 text-left w-[37.5%] border-b border-gray-200 text-red-700 bg-red-50/50">
                  Giá Trị Cũ (Trước Khi Sửa)
                </th>
                <th className="py-2 px-3 text-left w-[37.5%] border-b border-gray-200 text-green-700 bg-green-50/50">
                  Giá Trị Mới (Sau Khi Sửa)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 font-mono">
              {allKeys.map((k) => {
                const ov = oldVal ? oldVal[k] : undefined;
                const nv = newVal ? newVal[k] : undefined;
                const isDifferent = JSON.stringify(ov) !== JSON.stringify(nv);

                const formatCell = (val) => {
                  if (val === undefined) return <span className="text-gray-300">--</span>;
                  if (typeof val === 'boolean') {
                    return val ? (
                      <span className="px-1.5 py-0.5 rounded text-[11px] bg-green-100 text-green-800 font-bold">
                        TRUE
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded text-[11px] bg-gray-100 text-gray-700 font-bold">
                        FALSE
                      </span>
                    );
                  }
                  if (typeof val === 'number') {
                    if (val > 10000) return formatVND(val);
                    return val.toLocaleString('vi-VN');
                  }
                  if (typeof val === 'object' && val !== null) {
                    return JSON.stringify(val);
                  }
                  return String(val);
                };

                return (
                  <tr
                    key={k}
                    className={isDifferent ? 'bg-amber-50/40 font-medium' : 'hover:bg-gray-50'}
                  >
                    <td className="py-2 px-3 font-sans font-semibold text-gray-800">
                      {k}
                      {isDifferent && (
                        <span className="ml-1 text-[11px] text-amber-600 font-bold">
                          *Thay đổi
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-red-700 bg-red-50/20 break-all">
                      {formatCell(ov)}
                    </td>
                    <td className="py-2 px-3 text-green-700 bg-green-50/20 break-all">
                      {formatCell(nv)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    // Giá trị nguyên thủy (string, number, boolean)
    return (
      <div className="grid grid-cols-2 gap-4">
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
          <p className="text-xs font-bold text-red-800  mb-1">Giá Trị Cũ</p>
          <pre className="text-xs text-red-900 font-mono whitespace-pre-wrap">
            {String(oldVal)}
          </pre>
        </div>
        <div className="p-3 bg-green-50 border border-green-200 rounded-lg">
          <p className="text-xs font-bold text-green-800  mb-1">Giá Trị Mới</p>
          <pre className="text-xs text-green-900 font-mono whitespace-pre-wrap">
            {String(newVal)}
          </pre>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* 1. Header & Giới thiệu */}
      <div className="bg-white border border-gray-200 rounded-[var(--radius-md)] p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-lg bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30">
                <i className="ph ph-shield-checkered text-xl"></i>
              </span>
              <div>
                <h1 className="text-xl font-bold text-gray-900">
                  Nhật Ký Hệ Thống
                </h1>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 self-start md:self-auto">
            <button
              onClick={handleExportCSV}
              className="px-3.5 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all"
            >
              <i className="ph ph-file-csv text-base text-emerald-600"></i>
              Xuất CSV
            </button>
            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-green-50 border border-green-200 text-green-700 text-xs font-medium">
              <span className="w-2 h-2 rounded-full bg-green-500"></span>
              Ghi vết Real-time
            </span>
          </div>
        </div>

        {/* 2. Top 4 Thẻ KPI */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-5 pt-4 border-t border-gray-100">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-500 font-medium">Tổng Sự Kiện</span>
              <i className="ph ph-list-numbers text-[var(--teal)]"></i>
            </div>
            <p className="text-2xl font-bold text-gray-900 mt-1">{stats.total}</p>
            <p className="text-[11px] text-gray-500 mt-0.5">Lưu trữ trên Local & Cloud</p>
          </div>

          <div className="p-3 bg-amber-50/60 border border-amber-200 rounded-lg">
            <div className="flex items-center justify-between">
              <span className="text-xs text-amber-800 font-medium">Ngoại Lệ Công Nợ</span>
              <i className="ph ph-lock-simple-open text-amber-600"></i>
            </div>
            <p className="text-2xl font-bold text-amber-900 mt-1">{stats.overrides}</p>
            <p className="text-[11px] text-amber-700 mt-0.5">Duyệt cấp xăng vượt mức</p>
          </div>

          <div className="p-3 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-lg">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--teal)] font-medium">Sửa Số Liệu Ca</span>
              <i className="ph ph-gas-pump text-[var(--teal)]"></i>
            </div>
            <p className="text-2xl font-bold text-[var(--teal)] mt-1">{stats.shiftEdits}</p>
            <p className="text-[11px] text-[var(--teal)] mt-0.5">Hiệu chỉnh trụ bơm & két</p>
          </div>

          <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-lg">
            <div className="flex items-center justify-between">
              <span className="text-xs text-emerald-800 font-medium">Điều Chỉnh Sổ Sách</span>
              <i className="ph ph-scales text-emerald-600"></i>
            </div>
            <p className="text-2xl font-bold text-emerald-900 mt-1">{stats.glAdjustments}</p>
            <p className="text-[11px] text-emerald-700 mt-0.5">Hủy/đảo bút toán & phân bổ</p>
          </div>
        </div>
      </div>

      {/* 3. Thanh Công Cụ Bộ Lọc */}
      <div className="bg-white border border-gray-200 rounded-[var(--radius-md)] p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
          {/* Ô tìm kiếm từ khóa */}
          <div className="md:col-span-4 relative">
            <label className="block text-gray-600 font-semibold mb-1">
              Tìm kiếm từ khóa:
            </label>
            <div className="relative">
              <input
                type="text"
                placeholder="Nhập tên nhân sự, mã đối tượng, hành động, lý do..."
                value={localSearch}
                onChange={(e) => setLocalSearch(e.target.value)}
                className="w-full pl-8 pr-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:border-[var(--teal)]"
              />
              <i className="ph ph-magnifying-glass absolute left-2.5 top-2.5 text-gray-400"></i>
              {localSearch && (
                <button
                  onClick={() => setLocalSearch('')}
                  className="absolute right-2.5 top-2.5 text-gray-400 hover:text-gray-600"
                >
                  <i className="ph ph-x"></i>
                </button>
              )}
            </div>
          </div>

          {/* Lọc theo Người dùng */}
          <div className="md:col-span-2">
            <label className="block text-gray-600 font-semibold mb-1">Nhân sự thực hiện:</label>
            <select
              value={filterUser}
              onChange={(e) => setFilterUser(e.target.value)}
              className="w-full px-2.5 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:border-[var(--teal)] font-medium"
            >
              <option value="ALL">Tất cả nhân sự ({userList.length})</option>
              {userList.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </div>

          {/* Lọc theo Phân hệ */}
          <div className="md:col-span-2">
            <label className="block text-gray-600 font-semibold mb-1">Phân hệ:</label>
            <select
              value={filterModule}
              onChange={(e) => setFilterModule(e.target.value)}
              className="w-full px-2.5 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:border-[var(--teal)] font-medium"
            >
              <option value="ALL">Tất cả phân hệ</option>
              <option value="CreditManagement">Quản lý Công nợ B2B</option>
              <option value="ShiftLogs">Chốt ca & Két sắt M16</option>
              <option value="GeneralAccounting">Sổ Cái Kế Toán</option>
              <option value="PriceUpdates">Điều hành Giá Bán lẻ</option>
              <option value="LedgersAndTax">Sổ Sách & Thuế</option>
              <option value="InventoryPnL">P&L & Phân bổ</option>
            </select>
          </div>

          {/* Lọc theo Hành động */}
          <div className="md:col-span-2">
            <label className="block text-gray-600 font-semibold mb-1">Loại hành động:</label>
            <select
              value={filterAction}
              onChange={(e) => setFilterAction(e.target.value)}
              className="w-full px-2.5 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:border-[var(--teal)] font-medium"
            >
              <option value="ALL">Tất cả hành động</option>
              <option value="OVERRIDE_CREDIT_LIMIT">Mở khóa ngoại lệ công nợ</option>
              <option value="UPDATE_SHIFT">Hiệu chỉnh chốt ca</option>
              <option value="CANCEL_JOURNAL_ENTRY">Hủy bút toán sổ cái</option>
              <option value="REVERSE_JOURNAL_ENTRY">Đảo bút toán định khoản</option>
              <option value="CHANGE_PRICE_ORDER">Phát lệnh đổi giá</option>
              <option value="LOCK_ACCOUNTING_PERIOD">Khóa sổ kỳ kế toán</option>
              <option value="RUN_OFFICE_ALLOCATION">Phân bổ chi phí VP</option>
            </select>
          </div>

          {/* Khoảng ngày */}
          <div className="md:col-span-2 grid grid-cols-2 gap-1">
            <div>
              <label className="block text-gray-600 font-semibold mb-1">Từ ngày:</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-2 py-1.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:border-[var(--teal)] text-[11px]"
              />
            </div>
            <div>
              <label className="block text-gray-600 font-semibold mb-1">Đến ngày:</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-2 py-1.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:border-[var(--teal)] text-[11px]"
              />
            </div>
          </div>
        </div>

        {/* Thanh trạng thái bộ lọc & phân trang server Supabase */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 pt-2 border-t border-gray-100">
          <span>
            Hiển thị <b>{filteredLogs.length}</b> / <b>{isSupa && serverTotal > 0 ? serverTotal : auditLogs.length}</b> sự kiện truy vết
            {isSupa && loadingServer && <span className="ml-2 text-[var(--teal)]">Đang tải từ Supabase...</span>}
          </span>
          <div className="flex items-center gap-2">
            {isSupa && (
              <>
                <button
                  type="button"
                  onClick={loadServerAuditPage}
                  className="px-2 py-1 border border-gray-200 rounded text-gray-700 hover:bg-gray-50 font-semibold"
                >
                  <i className="ph ph-arrows-clockwise"></i> Làm mới
                </button>
                <button
                  type="button"
                  disabled={serverPage <= 1 || loadingServer}
                  onClick={() => setServerPage((p) => Math.max(1, p - 1))}
                  className="px-2 py-1 border border-gray-200 rounded disabled:opacity-40"
                >
                  Trang trước
                </button>
                <span className="font-mono font-semibold text-gray-700">
                  Trang {serverPage} / {Math.max(1, Math.ceil((serverTotal || auditLogs.length) / 50))}
                </span>
                <button
                  type="button"
                  disabled={serverPage * 50 >= (serverTotal || 0) || loadingServer}
                  onClick={() => setServerPage((p) => p + 1)}
                  className="px-2 py-1 border border-gray-200 rounded disabled:opacity-40"
                >
                  Trang sau
                </button>
              </>
            )}
            {(localSearch || filterModule !== 'ALL' || filterAction !== 'ALL' || filterUser !== 'ALL' || startDate || endDate) && (
              <button
                onClick={() => {
                  setLocalSearch('');
                  setFilterModule('ALL');
                  setFilterAction('ALL');
                  setFilterUser('ALL');
                  setStartDate('');
                  setEndDate('');
                  setServerPage(1);
                }}
                className="text-[var(--teal)] hover:text-[var(--teal)] font-semibold flex items-center gap-1"
              >
                <i className="ph ph-arrow-counter-clockwise"></i>
                Đặt lại bộ lọc
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 4. Bảng Danh Sách Nhật Ký Truy Vết */}
      <div className="bg-white border border-gray-200 rounded-[var(--radius-md)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
              <tr>
                <th className="py-3 px-3.5">Thời Gian</th>
                <th className="py-3 px-3.5">Nhân Sự Thực Hiện</th>
                <th className="py-3 px-3.5">Phân Hệ</th>
                <th className="py-3 px-3.5">Hành Động</th>
                <th className="py-3 px-3.5">Đối Tượng Bị Tác Động</th>
                <th className="py-3 px-3.5">Căn Cứ / Lý Do Nghiệp Vụ</th>
                <th className="py-3 px-3.5 text-center">Thao Tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-gray-400">
                    <i className="ph ph-clipboard-text text-3xl mb-2 block text-gray-300"></i>
                    Không tìm thấy sự kiện kiểm toán nào phù hợp với điều kiện lọc.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => {
                  const modConf = MODULE_CONFIG[log.module] || {
                    label: log.module_name || log.module,
                    icon: 'ph-gear',
                    bg: 'bg-gray-100 text-gray-700 border-gray-200',
                  };
                  const actConf = ACTION_CONFIG[log.action] || {
                    label: log.action_name || log.action,
                    color: 'bg-gray-100 text-gray-800 border-gray-200',
                  };
                  const roleBadge = ROLE_BADGES[log.performed_by_role] || 'bg-gray-100 text-gray-700 border-gray-200';

                  return (
                    <tr key={log.id} className="hover:bg-gray-50/80 transition-colors">
                      {/* Thời gian */}
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        <div className="font-mono text-gray-800 font-medium">
                          {formatDateTime(log.timestamp)}
                        </div>
                        <div className="text-[11px] text-gray-400">
                          IP: {log.ip_address || '192.168.1.10'}
                        </div>
                      </td>

                      {/* Nhân sự thực hiện */}
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        <div className="font-semibold text-gray-900">
                          {log.performed_by_name || 'Hệ thống tự động'}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span
                            className={`px-1.5 py-0.2 rounded text-[11px] font-bold border ${roleBadge}`}
                          >
                            {log.performed_by_role || 'SYSTEM'}
                          </span>
                          {log.performed_by_email && (
                            <span className="text-[11px] text-gray-400 font-mono">
                              {log.performed_by_email}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Phân hệ */}
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border ${modConf.bg}`}
                        >
                          <i className={`ph ${modConf.icon}`}></i>
                          {modConf.label}
                        </span>
                      </td>

                      {/* Hành động */}
                      <td className="py-3 px-3.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold border ${actConf.color}`}
                        >
                          {actConf.label}
                        </span>
                      </td>

                      {/* Đối tượng */}
                      <td className="py-3 px-3.5">
                        <div className="font-mono font-bold text-gray-900 text-xs">
                          {log.target_id || '--'}
                        </div>
                        <div className="text-[11px] text-gray-600 line-clamp-1 max-w-[200px]">
                          {log.target_name || ''}
                        </div>
                      </td>

                      {/* Căn cứ nghiệp vụ */}
                      <td className="py-3 px-3.5">
                        <p className="text-gray-700 italic max-w-[280px] line-clamp-2">
                          "{log.note || 'Không có ghi chú thêm'}"
                        </p>
                      </td>

                      {/* Nút Xem Chi Tiết Diff */}
                      <td className="py-3 px-3.5 text-center whitespace-nowrap">
                        <button
                          onClick={() => {
                            setSelectedLog(log);
                            setShowRawJson(false);
                            setCopiedStatus(false);
                          }}
                          className="px-2.5 py-1.5 bg-[var(--teal-soft)] text-[var(--teal)] hover:bg-[var(--teal-soft)] rounded-lg font-semibold border border-[var(--teal)]/30 flex items-center gap-1 mx-auto transition-all"
                        >
                          <i className="ph ph-git-diff"></i>
                          Xem Diff
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 5. Modal So Sánh Chi Tiết Diff (Side-by-Side Diff Viewer) */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-4xl w-full max-h-[90vh] flex flex-col border border-gray-200 overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2.5">
                <span className="p-2 bg-[var(--teal-soft)] text-[var(--teal)] rounded-lg">
                  <i className="ph ph-git-diff text-lg"></i>
                </span>
                <div>
                  <h3 className="font-bold text-gray-900 text-base flex items-center gap-2">
                    Đối Soát Chi Tiết Thay Đổi (Audit Diff Viewer)
                    <span className="font-mono text-xs px-2 py-0.5 bg-gray-200 text-gray-700 rounded">
                      {selectedLog.id}
                    </span>
                  </h3>
                  <p className="text-xs text-gray-500">
                    Ghi nhận lúc: <b>{formatDateTime(selectedLog.timestamp)}</b> • Bởi:{' '}
                    <b>{selectedLog.performed_by_name}</b> ({selectedLog.performed_by_role})
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedLog(null)}
                className="w-8 h-8 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-200 flex items-center justify-center transition-colors"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-4 flex-1">
              {/* Thẻ Metadata Tổng Quan */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-gray-50 p-3.5 rounded-[var(--radius-md)] border border-gray-200 text-xs">
                <div>
                  <span className="text-gray-500 block">Phân hệ tác động:</span>
                  <span className="font-bold text-gray-800">
                    {selectedLog.module_name || selectedLog.module}
                  </span>
                </div>
                <div>
                  <span className="text-gray-500 block">Hành động:</span>
                  <span className="font-bold text-[var(--teal)]">
                    {selectedLog.action_name || selectedLog.action}
                  </span>
                </div>
                <div>
                  <span className="text-gray-500 block">Đối tượng:</span>
                  <span className="font-bold text-gray-800 font-mono">
                    {selectedLog.target_id}
                  </span>
                </div>
                <div>
                  <span className="text-gray-500 block">Địa chỉ IP:</span>
                  <span className="font-bold text-gray-700 font-mono">
                    {selectedLog.ip_address || '192.168.1.10'}
                  </span>
                </div>
              </div>

              {/* Khối Căn cứ & Lý do phê duyệt */}
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-[var(--radius-md)] text-xs">
                <span className="font-bold text-amber-900 block mb-1 flex items-center gap-1.5">
                  <i className="ph ph-info text-sm"></i>
                  Căn Cứ Nghiệp Vụ & Lý Do Phê Duyệt:
                </span>
                <p className="text-amber-800 italic">
                  "{selectedLog.note || 'Không có ghi chú bổ sung khi thực hiện thao tác này.'}"
                </p>
              </div>

              {/* Nút chuyển đổi View: Bảng đối sánh vs Raw JSON */}
              <div className="flex items-center justify-between pt-1">
                <h4 className="text-xs font-bold text-gray-800  tracking-wider flex items-center gap-1.5">
                  <i className="ph ph-arrows-left-right text-[var(--teal)]"></i>
                  Chi Tiết Biến Động Dữ Liệu (Old vs New)
                </h4>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(JSON.stringify(selectedLog, null, 2));
                      setCopiedStatus(true);
                      setTimeout(() => setCopiedStatus(false), 3000);
                    }}
                    className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded font-medium flex items-center gap-1"
                  >
                    <i className="ph ph-copy"></i>
                    {copiedStatus ? 'Đã sao chép!' : 'Copy JSON'}
                  </button>
                  <button
                    onClick={() => setShowRawJson(!showRawJson)}
                    className="px-2.5 py-1 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] rounded font-semibold flex items-center gap-1"
                  >
                    <i className="ph ph-code"></i>
                    {showRawJson ? 'Xem Dạng Bảng' : 'Xem Raw JSON'}
                  </button>
                </div>
              </div>

              {/* Khung nội dung so sánh */}
              {showRawJson ? (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs font-bold text-red-700 mb-1">Old Value (JSON):</p>
                    <pre className="p-3 bg-red-50/50 border border-red-200 rounded-lg text-[11px] font-mono text-red-900 overflow-x-auto max-h-80">
                      {JSON.stringify(selectedLog.old_value, null, 2) || 'null'}
                    </pre>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-green-700 mb-1">New Value (JSON):</p>
                    <pre className="p-3 bg-green-50/50 border border-green-200 rounded-lg text-[11px] font-mono text-green-900 overflow-x-auto max-h-80">
                      {JSON.stringify(selectedLog.new_value, null, 2) || 'null'}
                    </pre>
                  </div>
                </div>
              ) : (
                renderValueDiff(selectedLog.old_value, selectedLog.new_value)
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-gray-200 bg-gray-50 flex items-center justify-between">
              <span className="text-[11px] text-gray-500 italic">
                *Bản ghi nhật ký được mã hóa và lưu trữ bất biến phục vụ kiểm toán nội bộ & đối soát thanh tra.
              </span>
              <button
                onClick={() => setSelectedLog(null)}
                className="px-4 py-2 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-lg text-xs font-bold transition-colors"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
