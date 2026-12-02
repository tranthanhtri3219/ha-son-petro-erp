import * as XLSX from 'xlsx';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { writeAuditLog } from './serviceUtils.js';

/**
 * Danh mục nhóm báo cáo và phân quyền RBAC xuất Excel.
 * STATION_MGR / SALES bị CHẶN tuyệt đối khỏi Sổ quỹ tiền mặt, Sổ tiền gửi, Bảng lương & Sổ cái / BCTC tổng hợp.
 */
export const EXPORT_REPORT_POLICIES = {
  CASH_BOOK: ['DIRECTOR', 'ACCOUNTANT'],
  BANK_BOOK: ['DIRECTOR', 'ACCOUNTANT'],
  PAYROLL: ['DIRECTOR', 'ACCOUNTANT'],
  GENERAL_LEDGER: ['DIRECTOR', 'ACCOUNTANT'],
  FINANCIAL_REPORTS: ['DIRECTOR', 'ACCOUNTANT'],
  TAX_DECLARATION: ['DIRECTOR', 'ACCOUNTANT'],
  INVENTORY_SUMMARY: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
  SHIFT_LOG: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
  STATION_OPERATIONS: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR'],
  PRICE_BOARD: ['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES'],
};

const ROLE_LABELS = {
  DIRECTOR: 'Giám đốc',
  ACCOUNTANT: 'Kế toán trưởng',
  STATION_MGR: 'Cửa hàng trưởng',
  SALES: 'Kinh doanh',
};

/**
 * Kiểm tra quyền xuất Excel trước khi xử lý dữ liệu.
 */
export const canExportReport = (role, reportType = 'GENERAL_LEDGER') => {
  const cleanRole = String(role || '').trim().toUpperCase();
  const allowed = EXPORT_REPORT_POLICIES[reportType] || ['DIRECTOR', 'ACCOUNTANT'];
  return allowed.includes(cleanRole);
};

/**
 * Format thời gian Việt Nam (GMT+7) DD/MM/YYYY HH:mm cho dòng footer watermark Excel.
 */
export const formatExportTimestampVN = (dateInput = new Date()) => {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const vnDate = new Date(dt.toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
  const dd = String(vnDate.getDate()).padStart(2, '0');
  const mm = String(vnDate.getMonth() + 1).padStart(2, '0');
  const yyyy = vnDate.getFullYear();
  const hh = String(vnDate.getHours()).padStart(2, '0');
  const mi = String(vnDate.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
};

export const buildExportFooterText = ({ actorName = 'Người dùng', actorRole = 'STAFF', timestamp = new Date() }) => {
  const roleLabel = ROLE_LABELS[actorRole] || actorRole || 'Nhân sự';
  const timeStr = formatExportTimestampVN(timestamp);
  return `Xuất bởi: [${actorName} - ${roleLabel}] | Thời gian: [${timeStr}]`;
};

/**
 * Tạo Workbook Excel có chèn dòng Footer watermark kiểm soát bảo mật ở cuối mỗi sheet.
 * Hỗ trợ thuần Node.js để kiểm thử unit test trực tiếp.
 */
export const buildWorkbookWithFooter = ({
  rows = [],
  aoaRows = null,
  sheetName = 'BaoCao',
  actorName = 'Kế toán viên',
  actorRole = 'ACCOUNTANT',
  timestamp = new Date(),
  titleRows = [],
}) => {
  const wb = XLSX.utils.book_new();
  const footerText = buildExportFooterText({ actorName, actorRole, timestamp });

  let ws;
  if (Array.isArray(aoaRows) && aoaRows.length > 0) {
    const matrix = [
      ...titleRows,
      ...aoaRows,
      [],
      [footerText],
    ];
    ws = XLSX.utils.aoa_to_sheet(matrix);
  } else {
    const safeRows = Array.isArray(rows) ? rows : [];
    const dataSheet = XLSX.utils.json_to_sheet(safeRows);
    const range = XLSX.utils.decode_range(dataSheet['!ref'] || 'A1:A1');
    const footerRowIdx = (safeRows.length > 0 ? range.e.r + 2 : 1);
    XLSX.utils.sheet_add_aoa(dataSheet, [[footerText]], { origin: { r: footerRowIdx, c: 0 } });
    ws = dataSheet;
  }

  XLSX.utils.book_append_sheet(wb, ws, String(sheetName || 'BaoCao').slice(0, 31));
  return { workbook: wb, footerText };
};

/**
 * Hàm xuất Excel chuẩn hóa duy nhất cho toàn hệ thống:
 * 1) Kiểm tra RBAC trước khi xuất (chặn ngay nếu không đủ quyền)
 * 2) Ghi 1 bản ghi Audit Log (Ai xuất, báo cáo nào, kỳ nào, thời gian nào)
 * 3) Chèn Footer watermark "Xuất bởi: [Họ tên - Vai trò] | Thời gian: [DD/MM/YYYY HH:mm]"
 * 4) Tải file .xlsx về máy (nếu trên trình duyệt)
 */
export const exportExcelWithAudit = async ({
  reportType = 'GENERAL_LEDGER',
  reportName = 'Bao cao ke toan',
  periodLabel = '',
  fileName = 'export.xlsx',
  sheetName = 'BaoCao',
  rows = [],
  aoaRows = null,
  titleRows = [],
  actor = {},
  onAuditRecord = null,
  skipDownload = false,
  timestamp = new Date(),
}) => {
  const actorRole = String(actor?.role_code || actor?.role || '').toUpperCase();
  const actorName = actor?.name || actor?.full_name || 'Người dùng';

  if (!canExportReport(actorRole, reportType)) {
    const errMsg = `Phân quyền RBAC chặn xuất Excel: Vai trò [${ROLE_LABELS[actorRole] || actorRole || 'UNKNOWN'}] không được phép xuất "${reportName}".`;
    await writeAuditLog({
      companyId: actor?.company_id || null,
      stationId: actor?.station_id || null,
      actorId: actor?.id || null,
      actorName,
      actorRole,
      actionType: 'EXPORT_EXCEL_BLOCKED',
      targetTable: reportType,
      targetId: fileName,
      metadata: { report_name: reportName, period: periodLabel, reason: 'RBAC_DENIED' },
    });
    return { ok: false, blocked: true, error: errMsg, footerText: null, workbook: null };
  }

  const { workbook, footerText } = buildWorkbookWithFooter({
    rows,
    aoaRows,
    sheetName,
    actorName,
    actorRole,
    timestamp,
    titleRows,
  });

  const auditEntry = {
    companyId: actor?.company_id || null,
    stationId: actor?.station_id || null,
    actorId: actor?.id || null,
    actorName,
    actorRole,
    actionType: 'EXPORT_EXCEL',
    targetTable: reportType,
    targetId: fileName,
    metadata: {
      report_name: reportName,
      period: periodLabel || 'N/A',
      row_count: Array.isArray(aoaRows) ? aoaRows.length : (rows?.length || 0),
      footer: footerText,
    },
  };

  let auditRes = null;
  if (isSupabaseMode() && isSupabaseConfigured && supabase) {
    try {
      const { data, error } = await supabase.rpc('log_export_audit_rpc', {
        p_report_type: reportType,
        p_report_name: reportName,
        p_file_name: fileName,
        p_period_label: periodLabel || 'N/A',
        p_row_count: Array.isArray(aoaRows) ? aoaRows.length : (rows?.length || 0),
        p_footer_text: footerText,
      });
      auditRes = error ? { ok: false, error: error.message } : { ok: Boolean(data?.success), error: null };
    } catch (err) {
      auditRes = { ok: false, error: err?.message || 'Lỗi gọi log_export_audit_rpc' };
    }
  } else {
    auditRes = await writeAuditLog(auditEntry);
  }
  if (!auditRes?.ok) {
    return {
      ok: false,
      blocked: true,
      error: auditRes?.error || 'Ghi Audit Log thất bại — hệ thống chặn tải tệp Excel!',
      footerText: null,
      workbook: null,
    };
  }

  if (typeof onAuditRecord === 'function') {
    onAuditRecord(auditEntry);
  }

  if (!skipDownload && typeof window !== 'undefined' && typeof document !== 'undefined') {
    XLSX.writeFile(workbook, fileName);
  }

  return { ok: true, blocked: false, error: null, footerText, workbook, auditEntry };
};
