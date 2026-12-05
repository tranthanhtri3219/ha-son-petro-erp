import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { isSupabaseMode } from '../utils/dataMode';
import { getTodayVN, getCurrentMonthVN, getLastDayOfMonth } from '../utils/vnDate';
import {
  fetchGdtInvoices,
  gdtGetCaptcha,
  gdtAuthenticate,
  syncGdtInvoicesByDateChunks,
  importGdtXmlOrZipFiles,
  importTctExcelReconcile,
  matchRetailGdtToM16,
  unmatchRetailGdtFromM16,
  ignoreGdtInvoice,
  getTctStatusMeta,
  isTctStatusBlocked,
} from '../services/gdtInvoiceService';
import PrivateAttachmentPreview from './PrivateAttachmentPreview';
import GdtOneTouchPostDrawer from './GdtOneTouchPostDrawer';
import GdtBatchPrintModal from './GdtBatchPrintModal';
import ExcelImportExportBar from './ExcelImportExportBar';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

const ACCT_STATUS_BADGE = {
  UNPOSTED: { label: 'Chưa hạch toán', cls: 'bg-slate-100 text-slate-700' },
  POSTED: { label: 'Đã hạch toán', cls: 'bg-emerald-100 text-emerald-700' },
  MATCHED_M16: { label: 'Đã ghép M16', cls: 'bg-blue-100 text-blue-700' },
  IGNORED: { label: 'Đã bỏ qua', cls: 'bg-slate-200 text-slate-500' },
};

const TCT_TONE_CLASS = {
  emerald: 'bg-emerald-100 text-emerald-800',
  blue: 'bg-blue-100 text-blue-800',
  indigo: 'bg-indigo-100 text-indigo-800',
  amber: 'bg-amber-100 text-amber-800',
  rose: 'bg-rose-100 text-rose-800',
};

/**
 * GdtInvoiceHub — Kho Hóa đơn Điện tử 100% Web-native (Đồng bộ Cổng thuế + Nhập lô XML/ZIP + Hạch toán 1-chạm MISA + Ghép/Gỡ M16)
 * Bảo mật: mật khẩu Cổng thuế và gdtToken CHỈ tồn tại trên RAM state của Modal, tuyệt đối không ghi localStorage.
 */
export default function GdtInvoiceHub({ defaultDirection = 'INBOUND' }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    gdtInvoices: contextGdtInvoices = [],
    systemConfig = {},
    selectedAccountingMonth,
    refreshAccountingPeriod,
  } = useData();

  const activeMonth = selectedAccountingMonth || getCurrentMonthVN();
  const [direction, setDirection] = useState(defaultDirection);
  const [periodFrom, setPeriodFrom] = useState(`${activeMonth}-01`);
  const [periodTo, setPeriodTo] = useState(getLastDayOfMonth(activeMonth));
  const [tctStatusFilter, setTctStatusFilter] = useState('ALL');
  const [acctStatusFilter, setAcctStatusFilter] = useState('ALL');
  const [onlyAlerts, setOnlyAlerts] = useState(false);
  const [onlyMissingOriginal, setOnlyMissingOriginal] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 30;

  const [rows, setRows] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState({ type: '', text: '' });

  // Drawer hạch toán 1-chạm
  const [postingInvoice, setPostingInvoice] = useState(null);

  // Tick chọn nhiều hóa đơn OUTBOUND để ghép / gỡ ghép M16
  const [selectedIds, setSelectedIds] = useState([]);
  const [matchStationId, setMatchStationId] = useState(() => stations?.[0]?.id || '');
  const [matchReconDate, setMatchReconDate] = useState(() => getTodayVN());
  const [matchingBusy, setMatchingBusy] = useState(false);

  // Modal Đồng bộ Cổng thuế (RAM-only — tự xóa khi đóng)
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncDirection, setSyncDirection] = useState('INBOUND');
  const [includePosSco, setIncludePosSco] = useState(false);
  const [syncFromDate, setSyncFromDate] = useState(`${activeMonth}-01`);
  const [syncToDate, setSyncToDate] = useState(getTodayVN());
  const [chunkDays, setChunkDays] = useState(2);
  const [gdtUsername, setGdtUsername] = useState('');
  const [gdtPassword, setGdtPassword] = useState('');
  const [ckey, setCkey] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [cvalue, setCvalue] = useState('');
  const [gdtTokenRam, setGdtTokenRam] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [syncRunning, setSyncRunning] = useState(false);
  const [syncProgress, setSyncProgress] = useState(null);
  const [resumeCursor, setResumeCursor] = useState(null);
  const [syncError, setSyncError] = useState('');
  const abortCtrlRef = useRef(null);

  // Nhập lô XML / PDF / ZIP
  const xmlInputRef = useRef(null);
  const [uploadingXml, setUploadingXml] = useState(false);

  // Đối chiếu Bảng kê Excel xuất từ Cổng Thuế TCT / M-Invoice (chống sót 100%)
  const excelInputRef = useRef(null);
  const [reconcilingExcel, setReconcilingExcel] = useState(false);
  const [excelSummary, setExcelSummary] = useState(null);
  const [groupRetailByDay, setGroupRetailByDay] = useState(true);

  // In gộp hàng loạt A4 nhiều trang & Hướng dẫn Gmail tự động
  const [showBatchPrintModal, setShowBatchPrintModal] = useState(false);
  const [showGmailSetupModal, setShowGmailSetupModal] = useState(false);

  const loadRows = useCallback(async () => {
    if (!isSupabaseMode()) {
      const filtered = (contextGdtInvoices || []).filter((r) => {
        if (direction && r.direction !== direction) return false;
        if (onlyMissingOriginal && (r.xml_storage_path || r.pdf_storage_path)) return false;
        return true;
      });
      setRows(filtered);
      setTotalCount(filtered.length);
      setTotalPages(1);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchGdtInvoices({
        companyId: userProfile?.company_id,
        direction,
        periodFrom,
        periodTo,
        accountingStatus: acctStatusFilter,
        tctStatus: tctStatusFilter,
        onlyAlerts,
        onlyMissingOriginal,
        search,
        page,
        pageSize,
      });
      if (!res.error) {
        setRows(res.data || []);
        setTotalCount(res.totalCount || 0);
        setTotalPages(res.totalPages || 1);
      } else {
        setBanner({ type: 'error', text: res.error });
      }
    } finally {
      setLoading(false);
    }
  }, [
    userProfile?.company_id,
    direction,
    periodFrom,
    periodTo,
    acctStatusFilter,
    tctStatusFilter,
    onlyAlerts,
    onlyMissingOriginal,
    search,
    page,
    contextGdtInvoices,
  ]);

  useEffect(() => {
    loadRows();
  }, [loadRows]);

  useEffect(() => {
    setSelectedIds([]);
  }, [direction, page, acctStatusFilter, tctStatusFilter]);

  const alertCount = rows.filter((r) => r.tct_alert_flag).length;

  const loadCaptcha = useCallback(async () => {
    setCaptchaLoading(true);
    setSyncError('');
    setCvalue('');
    try {
      const res = await gdtGetCaptcha();
      if (!res?.ok) {
        setSyncError(res?.error || 'Không lấy được Captcha từ Cổng TCT.');
      } else {
        setCkey(res.ckey || '');
        setCaptchaSvg(res.captchaSvg || '');
      }
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  const handleOpenSyncModal = () => {
    setSyncDirection(direction);
    setIncludePosSco(direction === 'OUTBOUND');
    setSyncError('');
    setSyncProgress(null);
    setResumeCursor(null);
    setShowSyncModal(true);
    loadCaptcha();
  };

  const handleCloseSyncModal = () => {
    if (abortCtrlRef.current) {
      abortCtrlRef.current.abort();
      abortCtrlRef.current = null;
    }
    // Hủy sạch token & mật khẩu trên RAM khi đóng Modal
    setGdtPassword('');
    setGdtTokenRam('');
    setCkey('');
    setCvalue('');
    setCaptchaSvg('');
    setResumeCursor(null);
    setSyncRunning(false);
    setShowSyncModal(false);
  };

  const handleStartOrResumeSync = async () => {
    setSyncError('');
    let activeToken = gdtTokenRam;

    if (!activeToken) {
      if (!gdtUsername.trim() || !gdtPassword || !cvalue.trim()) {
        setSyncError('Vui lòng nhập đầy đủ MST, mật khẩu Cổng thuế và mã Captcha.');
        return;
      }
      setSyncRunning(true);
      const authRes = await gdtAuthenticate({
        username: gdtUsername.trim(),
        password: gdtPassword,
        ckey,
        cvalue: cvalue.trim(),
      });
      if (!authRes?.ok || !authRes?.gdtToken) {
        setSyncRunning(false);
        setSyncError(authRes?.error || 'Đăng nhập Cổng TCT thất bại.');
        if (authRes?.errorCode === 'CAPTCHA_INVALID') {
          loadCaptcha();
        }
        return;
      }
      activeToken = authRes.gdtToken;
      setGdtTokenRam(activeToken);
    } else {
      setSyncRunning(true);
    }

    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;

    try {
      const syncRes = await syncGdtInvoicesByDateChunks({
        gdtToken: activeToken,
        direction: syncDirection,
        fromDate: syncFromDate,
        toDate: syncToDate,
        chunkDays,
        includePosSco,
        resumeFrom: resumeCursor,
        abortSignal: ctrl.signal,
        onProgress: (p) => setSyncProgress(p),
      });

      if (syncRes.ok) {
        setResumeCursor(null);
        setBanner({
          type: 'success',
          text: `Đồng bộ Cổng thuế xong: +${syncRes.inserted} hóa đơn mới, cập nhật ${syncRes.updated} hóa đơn${
            syncRes.alertCount > 0 ? ` (${syncRes.alertCount} cảnh báo TCT!)` : ''
          }.`,
        });
        await loadRows();
        await refreshAccountingPeriod?.({ silent: true });
      } else if (syncRes.aborted) {
        setResumeCursor(syncRes.resumeCursor || null);
        setSyncError('Đã tạm dừng đồng bộ. Dữ liệu đã kéo đã được lưu an toàn — bấm "Tiếp tục" để kéo nốt.');
        await loadRows();
      } else if (syncRes.tokenExpired) {
        setGdtTokenRam('');
        setResumeCursor(syncRes.resumeCursor || null);
        setSyncError('Phiên TCT hết hạn giữa chừng. Hãy nhập lại mã Captcha và bấm "Tiếp tục" (không mất dữ liệu đã kéo).');
        loadCaptcha();
        await loadRows();
      } else {
        setSyncError(syncRes.error || 'Lỗi đồng bộ Cổng thuế.');
      }
    } finally {
      abortCtrlRef.current = null;
      setSyncRunning(false);
    }
  };

  const handlePauseSync = () => {
    if (abortCtrlRef.current) {
      abortCtrlRef.current.abort();
    }
  };

  const handleUploadXmlOrZip = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setUploadingXml(true);
    setBanner({ type: '', text: '' });
    try {
      const res = await importGdtXmlOrZipFiles({
        files,
        direction,
        companyId: userProfile?.company_id,
      });
      if (res.ok) {
        setBanner({
          type: res.errors?.length ? 'warn' : 'success',
          text: `Đã nhập ${res.inserted} HĐ mới, cập nhật ${res.updated} HĐ từ XML/ZIP${
            res.errors?.length ? ` (${res.errors.length} file lỗi bỏ qua)` : ''
          }.`,
        });
        await loadRows();
        await refreshAccountingPeriod?.({ silent: true });
      } else {
        setBanner({
          type: 'error',
          text: res.errors?.[0]?.reason || 'Không có hóa đơn XML hợp lệ nào được nhập.',
        });
      }
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi nhập lô XML/ZIP.' });
    } finally {
      setUploadingXml(false);
    }
  };

  const handleMatchSelectedToM16 = async () => {
    const eligibleIds = rows
      .filter((r) => selectedIds.includes(r.id) && r.accounting_status === 'UNPOSTED' && !isTctStatusBlocked(r.tct_status))
      .map((r) => r.id);
    if (eligibleIds.length === 0) {
      setBanner({ type: 'error', text: 'Hãy tick chọn ít nhất 1 hóa đơn bán lẻ hợp lệ (Chưa hạch toán) để ghép M16.' });
      return;
    }
    if (!matchStationId) {
      setBanner({ type: 'error', text: 'Vui lòng chọn Trạm đối chiếu M16.' });
      return;
    }
    setMatchingBusy(true);
    try {
      const res = await matchRetailGdtToM16({
        station_id: matchStationId,
        recon_date: matchReconDate,
        gdt_invoice_ids: eligibleIds,
      });
      setSelectedIds([]);
      setBanner({
        type: 'success',
        text: `Đã ghép ${res?.matched_count || eligibleIds.length} hóa đơn bán lẻ vào bảng đối chiếu M16 ngày ${matchReconDate} (không ghi trùng doanh thu 5111 hay trừ tồn bồn).`,
      });
      await loadRows();
      await refreshAccountingPeriod?.({ silent: true });
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi ghép hóa đơn bán lẻ M16.' });
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleUnmatchFromM16 = async (ids) => {
    setMatchingBusy(true);
    try {
      const res = await unmatchRetailGdtFromM16(ids, 'Hủy ghép để đối chiếu lại');
      setSelectedIds([]);
      setBanner({
        type: 'success',
        text: `Đã gỡ ghép M16 cho ${res?.unmatched_count || ids.length} hóa đơn — đã trả về trạng thái Chưa hạch toán.`,
      });
      await loadRows();
      await refreshAccountingPeriod?.({ silent: true });
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi hủy ghép M16.' });
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleIgnoreRow = async (row) => {
    try {
      await ignoreGdtInvoice(row.id, 'Đánh dấu bỏ qua trên Kho HĐĐT', {
        companyId: userProfile?.company_id,
        actorId: userProfile?.id,
        actorName: userProfile?.full_name,
        actorRole: userProfile?.role_code,
      });
      setBanner({ type: 'success', text: `Đã đánh dấu bỏ qua HĐ ${row.invoice_series}/${row.invoice_no}.` });
      await loadRows();
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Không thể bỏ qua hóa đơn.' });
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllOnPage = () => {
    if (rows.length === 0) return;
    const allIds = rows.map((r) => r.id);
    const allChecked = allIds.every((id) => selectedIds.includes(id));
    setSelectedIds(allChecked ? [] : allIds);
  };

  const selectedInvoices = rows.filter((r) => selectedIds.includes(r.id));
  const missingOriginalOnPage = rows.filter((r) => !r.xml_storage_path && !r.pdf_storage_path).length;

  const handleImportTctExcel = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setReconcilingExcel(true);
    setBanner({ type: '', text: '' });
    setExcelSummary(null);
    try {
      const legal = systemConfig?.companyLegal || {};
      const res = await importTctExcelReconcile({
        file,
        direction,
        companyId: userProfile?.company_id,
        companyTaxCode: legal.taxCode || legal.mst || '',
        companyName: legal.companyName || legal.name || '',
        existingLocalRows: rows,
        groupRetailByDay: direction === 'OUTBOUND' && groupRetailByDay,
      });
      if (!res.ok) {
        setBanner({ type: 'error', text: res.error || 'Không đọc được bảng kê Excel hóa đơn.' });
      } else {
        setExcelSummary(res);
        const groupedNote = res.retailGroupedStats
          ? ` (Gộp ${res.retailGroupedStats.rawRetailCount.toLocaleString('vi-VN')} HĐ bán lẻ → ${res.retailGroupedStats.dailySummaryCount} dòng/ngày + ${res.retailGroupedStats.b2bCount} HĐ B2B chi tiết)`
          : '';
        setBanner({
          type: res.missingOriginalCount > 0 || res.alertCount > 0 ? 'warn' : 'success',
          text: `Đối chiếu Bảng kê Excel (${res.totalInExcel.toLocaleString('vi-VN')} tờ${groupedNote}): ${res.matchedWithOriginalCount} tờ đã có đủ XML/PDF gốc • ${res.missingOriginalCount} dòng mới nạp • ${res.alertCount || 0} cảnh báo TCT.`,
        });
        await loadRows();
      }
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi đọc file Excel Bảng kê TCT.' });
    } finally {
      setReconcilingExcel(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Industrial Flat */}
      <div className="bg-white rounded-xl border border-[var(--line)] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <i className="ph ph-cloud-arrow-down text-teal-600 text-xl" />
            Kho Hóa đơn Điện tử (XML/PDF Gốc + Đối chiếu TCT)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tự động hút XML &amp; PDF gốc từ Gmail • Nạp Bảng kê Excel TCT chống sót 100% • Hạch toán 1-chạm MISA &amp; In gộp A4 nhiều trang
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <input
            ref={xmlInputRef}
            type="file"
            multiple
            accept=".xml,.pdf,.zip"
            className="hidden"
            onChange={handleUploadXmlOrZip}
          />
          <input
            ref={excelInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={handleImportTctExcel}
          />

          <button
            type="button"
            onClick={() => xmlInputRef.current?.click()}
            disabled={uploadingXml}
            className="px-3 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-slate-50 text-slate-800 flex items-center gap-1.5 cursor-pointer"
          >
            <i className={`ph ${uploadingXml ? 'ph-spinner animate-spin' : 'ph-file-zip'} text-sm text-amber-600`} />
            <span>{uploadingXml ? 'Đang nhập...' : 'Nhập XML / PDF / ZIP'}</span>
          </button>

          <button
            type="button"
            onClick={() => excelInputRef.current?.click()}
            disabled={reconcilingExcel}
            className="px-3 py-2 rounded-lg text-xs font-bold border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 flex items-center gap-1.5 cursor-pointer"
          >
            <i className={`ph ${reconcilingExcel ? 'ph-spinner animate-spin' : 'ph-microsoft-excel-logo'} text-sm`} />
            <span>{reconcilingExcel ? 'Đang đối chiếu...' : 'Đối chiếu Excel TCT'}</span>
          </button>

          <ExcelImportExportBar
            schemaKey="GDT_INVOICES"
            hideImport
            exportRows={(rows || []).map((r) => ({
              invoice_form: r.invoice_form || '1',
              invoice_series: r.invoice_series || '',
              invoice_no: r.invoice_no || '',
              invoice_date: r.invoice_date || '',
              seller_tax_code: r.seller_tax_code || '',
              seller_name: r.seller_name || '',
              buyer_tax_code: r.buyer_tax_code || '',
              buyer_name: r.buyer_name || '',
              total_before_tax: Number(r.total_before_tax || 0),
              env_tax_amount: Number(r.env_tax_amount || 0),
              total_tax: Number(r.total_tax || 0),
              total_amount: Number(r.total_amount || 0),
              tct_status: r.tct_status || 'ORIGINAL',
            }))}
            onNotify={({ type, text }) => setBanner({ type: type === 'error' ? 'error' : 'success', text })}
          />

          {direction === 'OUTBOUND' && (
            <label
              title="Dùng cho lịch sử T1–T11 chưa có Chốt ca M16: giữ từng tờ cho khách B2B có MST, tự gộp toàn bộ HĐ bán lẻ vãng lai thành 1 dòng tổng hợp/ngày để không nặng Database"
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-[11px] font-semibold border border-emerald-200 bg-white text-emerald-900 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={groupRetailByDay}
                onChange={(e) => setGroupRetailByDay(e.target.checked)}
              />
              <span>Gộp HĐ bán lẻ theo ngày (125k HĐ)</span>
            </label>
          )}

          <button
            type="button"
            onClick={() => {
              if (selectedInvoices.length === 0) {
                setBanner({ type: 'warn', text: 'Hãy tick chọn ít nhất 1 hóa đơn trong bảng để In gộp A4 nhiều trang.' });
                return;
              }
              setShowBatchPrintModal(true);
            }}
            className="px-3 py-2 rounded-lg text-xs font-bold border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-printer text-sm" />
            <span>In gộp A4 ({selectedInvoices.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setShowGmailSetupModal(true)}
            className="px-3 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-envelope-simple text-sm" />
            <span>Gmail tự động (3 cửa lọc)</span>
          </button>

          <button
            type="button"
            onClick={handleOpenSyncModal}
            title="Cổng Thuế TCT hiện bật F5 Bot Defense trên API trực tiếp — khuyến nghị dùng Gmail tự động + Đối chiếu Excel TCT"
            className="px-2.5 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-slate-50 hover:bg-slate-100 text-slate-600 flex items-center gap-1 cursor-pointer"
          >
            <i className="ph ph-arrows-clockwise text-sm" />
            <span>Cổng TCT</span>
          </button>
        </div>
      </div>

      {/* Thẻ tóm tắt kết quả đối chiếu Bảng kê Excel TCT */}
      {excelSummary && (
        <div className="p-3.5 rounded-xl bg-amber-50/90 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-amber-950 space-y-0.5">
            <strong className="block">
              Kết quả đối chiếu Bảng kê Excel ({excelSummary.totalInExcel} hóa đơn
              {excelSummary.periodRange ? ` • ${excelSummary.periodRange.minDate} → ${excelSummary.periodRange.maxDate}` : ''}):
            </strong>
            <div>
              Đã khớp đủ XML/PDF gốc: <strong>{excelSummary.matchedWithOriginalCount}</strong> •{' '}
              Mới phát hiện thiếu file gốc (NCC chưa gửi mail):{' '}
              <strong className="text-rose-700">{excelSummary.missingOriginalCount}</strong> •{' '}
              Cảnh báo hủy/thay thế: <strong className="text-rose-700">{excelSummary.alertCount || 0}</strong>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {excelSummary.missingOriginalCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setOnlyMissingOriginal(true);
                  setPage(1);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
              >
                Lọc ngay các tờ thiếu XML/PDF gốc
              </button>
            )}
            <button
              type="button"
              onClick={() => setExcelSummary(null)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-amber-300 bg-white text-amber-900 cursor-pointer"
            >
              Ẩn
            </button>
          </div>
        </div>
      )}

      {/* Banner cảnh báo đỏ khi TCT thay đổi trạng thái HĐ đã hạch toán */}
      {(alertCount > 0 || onlyAlerts) && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-rose-800">
            <i className="ph ph-warning-octagon text-xl shrink-0" />
            <div className="text-xs">
              <strong className="block">
                Cảnh báo Tổng cục Thuế: có {alertCount} hóa đơn đã hạch toán/ghép M16 nhưng bị chuyển sang Hủy / Thay thế / Điều chỉnh!
              </strong>
              <span>Hãy kiểm tra và lập bút toán đảo (`reverse_voucher_rpc`) kịp thời để tránh sai tờ khai 01/GTGT.</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setOnlyAlerts((v) => !v);
              setPage(1);
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
          >
            {onlyAlerts ? 'Hiển thị tất cả' : 'Lọc hóa đơn cảnh báo'}
          </button>
        </div>
      )}

      {banner.text && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between ${
            banner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : banner.type === 'warn'
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner({ type: '', text: '' })} className="ml-3 cursor-pointer">
            <i className="ph ph-x" />
          </button>
        </div>
      )}

      {/* Bộ lọc server */}
      <div className="bg-white rounded-xl border border-[var(--line)] p-3.5 flex flex-wrap items-end gap-2.5">
        <div className="flex rounded-lg border border-[var(--line)] overflow-hidden">
          {[
            { id: 'INBOUND', label: 'HĐ Mua vào' },
            { id: 'OUTBOUND', label: 'HĐ Bán ra' },
          ].map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => {
                setDirection(d.id);
                setPage(1);
              }}
              className={`px-3 py-1.5 text-xs font-bold cursor-pointer ${
                direction === d.id ? 'bg-teal-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>

        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Từ ngày</label>
          <input
            type="date"
            value={periodFrom}
            onChange={(e) => {
              setPeriodFrom(e.target.value);
              setPage(1);
            }}
            className="px-2 py-1.5 text-xs rounded-lg border border-[var(--line)]"
          />
        </div>

        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Đến ngày</label>
          <input
            type="date"
            value={periodTo}
            onChange={(e) => {
              setPeriodTo(e.target.value);
              setPage(1);
            }}
            className="px-2 py-1.5 text-xs rounded-lg border border-[var(--line)]"
          />
        </div>

        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Trạng thái TCT</label>
          <select
            value={tctStatusFilter}
            onChange={(e) => {
              setTctStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-2 py-1.5 text-xs rounded-lg border border-[var(--line)] bg-white"
          >
            <option value="ALL">Tất cả (1–6)</option>
            <option value="ORIGINAL">1 — Hóa đơn gốc</option>
            <option value="REPLACEMENT">2 — Thay thế (Hợp lệ)</option>
            <option value="ADJUSTMENT">3 — Điều chỉnh (Hợp lệ)</option>
            <option value="REPLACED">4 — Bị thay thế (Chặn)</option>
            <option value="ADJUSTED">5 — Bị điều chỉnh</option>
            <option value="CANCELLED">6 — Đã hủy (Chặn)</option>
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Kế toán</label>
          <select
            value={acctStatusFilter}
            onChange={(e) => {
              setAcctStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-2 py-1.5 text-xs rounded-lg border border-[var(--line)] bg-white"
          >
            <option value="ALL">Tất cả</option>
            <option value="UNPOSTED">Chưa hạch toán</option>
            <option value="POSTED">Đã hạch toán</option>
            <option value="MATCHED_M16">Đã ghép M16</option>
            <option value="IGNORED">Đã bỏ qua</option>
          </select>
        </div>

        <div className="flex-1 min-w-[180px]">
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Tìm số HĐ / MST / Tên</label>
          <input
            type="text"
            placeholder="Nhập số hóa đơn, ký hiệu, MST..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-[var(--line)]"
          />
        </div>

        <button
          type="button"
          onClick={() => {
            setOnlyMissingOriginal((v) => !v);
            setPage(1);
          }}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
            onlyMissingOriginal
              ? 'bg-amber-600 text-white border-amber-600'
              : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-50'
          }`}
        >
          {onlyMissingOriginal
            ? 'Đang lọc: Thiếu XML/PDF gốc'
            : `Thiếu file gốc (${missingOriginalOnPage})`}
        </button>
      </div>

      {/* Thanh tác vụ Ghép / Hủy ghép M16 riêng cho chiều OUTBOUND */}
      {direction === 'OUTBOUND' && (
        <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-xs text-blue-900">
            <strong>Đối chiếu HĐ bán lẻ với Ca M16:</strong> Chọn nhiều HĐ bán lẻ để ghép vào bảng kê ngày (ghi nhận 01/GTGT đầu ra, <strong>không</strong> trùng doanh thu 5111 hay trừ tồn bồn).
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={matchStationId}
              onChange={(e) => setMatchStationId(e.target.value)}
              className="px-2 py-1.5 text-xs rounded-lg border border-blue-200 bg-white"
            >
              {(stations || []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.station_code || s.code} — {s.station_name || s.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={matchReconDate}
              onChange={(e) => setMatchReconDate(e.target.value)}
              className="px-2 py-1.5 text-xs rounded-lg border border-blue-200 bg-white"
            />
            <button
              type="button"
              onClick={handleMatchSelectedToM16}
              disabled={matchingBusy || selectedIds.length === 0}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              Ghép bảng kê Ca M16 ({selectedIds.length})
            </button>
          </div>
        </div>
      )}

      {/* Bảng dữ liệu Kho HĐĐT */}
      <div className="bg-white rounded-xl border border-[var(--line)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-[var(--line)] text-slate-600">
              <tr>
                <th className="px-3 py-2.5 w-8 text-center">
                  <input
                    type="checkbox"
                    title="Chọn tất cả trang này để In gộp A4 hoặc Ghép M16"
                    checked={rows.length > 0 && rows.every((r) => selectedIds.includes(r.id))}
                    onChange={toggleSelectAllOnPage}
                  />
                </th>
                <th className="text-left px-3 py-2.5">Ký hiệu / Số HĐ</th>
                <th className="text-left px-3 py-2.5">Ngày HĐ</th>
                <th className="text-left px-3 py-2.5">{direction === 'INBOUND' ? 'Nhà cung cấp' : 'Người mua'}</th>
                <th className="text-right px-3 py-2.5">Tổng thanh toán</th>
                <th className="text-left px-3 py-2.5">Trạng thái TCT</th>
                <th className="text-left px-3 py-2.5">Kế toán / Nhóm thuế</th>
                <th className="text-right px-3 py-2.5">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-slate-500">
                    Đang tải kho Hóa đơn Điện tử...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-slate-500">
                    Chưa có hóa đơn điện tử nào trong khoảng ngày đã chọn. Hãy bấm <strong>Nhập XML / PDF / ZIP</strong>, <strong>Đối chiếu Excel TCT</strong> hoặc cấu hình <strong>Gmail tự động</strong>.
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const tct = getTctStatusMeta(row.tct_status);
                  const blocked = isTctStatusBlocked(row.tct_status);
                  const acct = ACCT_STATUS_BADGE[row.accounting_status] || ACCT_STATUS_BADGE.UNPOSTED;
                  const missingOriginal = !row.xml_storage_path && !row.pdf_storage_path;

                  return (
                    <tr
                      key={row.id}
                      className={`hover:bg-slate-50/70 ${row.tct_alert_flag ? 'bg-rose-50/50' : ''}`}
                    >
                      <td className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(row.id)}
                          onChange={() => toggleSelect(row.id)}
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-mono font-bold text-slate-900">
                          {row.invoice_series}/{row.invoice_no}
                        </div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1 flex-wrap mt-0.5">
                          <span>{row.source_type}</span>
                          {row.is_pos_sco && (
                            <span className="px-1 rounded bg-purple-100 text-purple-700 font-semibold">MTT</span>
                          )}
                          {missingOriginal ? (
                            <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-bold">
                              Thiếu XML/PDF gốc
                            </span>
                          ) : row.pdf_storage_path ? (
                            <span className="px-1.5 py-0.2 rounded bg-teal-100 text-teal-800 font-semibold">
                              Đủ XML+PDF
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-700 font-semibold">
                              Có XML gốc
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-slate-700">{row.invoice_date}</td>
                      <td className="px-3 py-2.5 max-w-[260px]">
                        <div className="font-semibold text-slate-800 truncate">
                          {direction === 'INBOUND' ? row.seller_name : row.buyer_name || 'Khách lẻ'}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          MST: {direction === 'INBOUND' ? row.seller_tax_code : row.buyer_tax_code || '—'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        <div className="font-bold text-slate-900">{fmtVnd(row.total_amount)}</div>
                        <div className="text-[10px] text-slate-500">
                          VAT: {fmtVnd(row.total_tax)}
                          {Number(row.env_tax_amount || 0) > 0 ? ` • BVMT: ${fmtVnd(row.env_tax_amount)}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold ${TCT_TONE_CLASS[tct.tone] || ''}`}>
                          {row.tct_alert_flag && <i className="ph ph-warning text-rose-700" />}
                          {tct.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${acct.cls}`}>
                          {acct.label}
                        </span>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          Nhóm {row.vat_group || 1}
                          {row.is_cit_deductible === false ? ' • Loại trừ B4' : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                          {row.pdf_storage_path && (
                            <PrivateAttachmentPreview
                              storagePath={row.pdf_storage_path}
                              compact
                              label="PDF gốc"
                            />
                          )}
                          {row.xml_storage_path && (
                            <PrivateAttachmentPreview
                              storagePath={row.xml_storage_path}
                              compact
                              label="XML"
                            />
                          )}
                          {row.accounting_status === 'UNPOSTED' && !blocked && (
                            <>
                              <button
                                type="button"
                                onClick={() => setPostingInvoice(row)}
                                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
                              >
                                Hạch toán ngay
                              </button>
                              <button
                                type="button"
                                onClick={() => handleIgnoreRow(row)}
                                className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-[var(--line)] bg-white hover:bg-slate-100 text-slate-600 cursor-pointer"
                              >
                                Bỏ qua
                              </button>
                            </>
                          )}
                          {row.accounting_status === 'MATCHED_M16' && (
                            <button
                              type="button"
                              onClick={() => handleUnmatchFromM16([row.id])}
                              disabled={matchingBusy}
                              className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                            >
                              Hủy ghép M16
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Phân trang server */}
        <div className="px-4 py-2.5 border-t border-[var(--line)] bg-slate-50 flex items-center justify-between text-xs text-slate-600">
          <span>
            Tổng <strong>{totalCount}</strong> hóa đơn • Trang {page}/{totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded border border-[var(--line)] bg-white disabled:opacity-40 cursor-pointer"
            >
              Trước
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded border border-[var(--line)] bg-white disabled:opacity-40 cursor-pointer"
            >
              Sau
            </button>
          </div>
        </div>
      </div>

      {/* Modal Đồng bộ Cổng thuế (RAM-only credentials & token) */}
      {showSyncModal && (
        <div
          className="fixed inset-0 z-[115] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={handleCloseSyncModal}
        >
          <div
            className="bg-white rounded-xl border border-[var(--line)] shadow-2xl w-full max-w-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between">
              <div className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <i className="ph ph-cloud-arrow-down text-teal-600 text-lg" />
                Đồng bộ Cổng Hóa đơn Điện tử TCT (Web-native)
              </div>
              <button
                type="button"
                onClick={handleCloseSyncModal}
                className="w-7 h-7 rounded-lg hover:bg-slate-200 flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-[11px]">
                <strong>Bảo mật phiên RAM:</strong> Mật khẩu & phiên đăng nhập TCT chỉ giữ tạm trên RAM của cửa sổ này và tự hủy ngay khi đóng.
              </div>

              {syncError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-medium">
                  {syncError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Chiều hóa đơn</label>
                  <select
                    value={syncDirection}
                    onChange={(e) => setSyncDirection(e.target.value)}
                    disabled={syncRunning}
                    className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)] bg-white"
                  >
                    <option value="INBOUND">Hóa đơn Mua vào</option>
                    <option value="OUTBOUND">Hóa đơn Bán ra</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Khung ngày mỗi lượt</label>
                  <select
                    value={chunkDays}
                    onChange={(e) => setChunkDays(Number(e.target.value))}
                    disabled={syncRunning}
                    className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)] bg-white"
                  >
                    <option value={1}>1 ngày / lượt (trạm lớn)</option>
                    <option value={2}>2 ngày / lượt (khuyến nghị)</option>
                    <option value={3}>3 ngày / lượt</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePosSco}
                  onChange={(e) => setIncludePosSco(e.target.checked)}
                  disabled={syncRunning}
                />
                <span>Kéo thêm hóa đơn khởi tạo từ máy tính tiền (POS / SCO)</span>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Từ ngày</label>
                  <input
                    type="date"
                    value={syncFromDate}
                    onChange={(e) => setSyncFromDate(e.target.value)}
                    disabled={syncRunning}
                    className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Đến ngày</label>
                  <input
                    type="date"
                    value={syncToDate}
                    onChange={(e) => setSyncToDate(e.target.value)}
                    disabled={syncRunning}
                    className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)]"
                  />
                </div>
              </div>

              {!gdtTokenRam && (
                <div className="space-y-3 pt-1 border-t border-[var(--line)]">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Tên đăng nhập (MST)</label>
                      <input
                        type="text"
                        autoComplete="off"
                        value={gdtUsername}
                        onChange={(e) => setGdtUsername(e.target.value)}
                        placeholder="VD: 0317729257"
                        className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Mật khẩu Cổng TCT</label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={gdtPassword}
                        onChange={(e) => setGdtPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)]"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-semibold text-slate-700">Mã xác thực Captcha</label>
                      <button
                        type="button"
                        onClick={loadCaptcha}
                        disabled={captchaLoading}
                        className="text-teal-700 font-bold hover:underline cursor-pointer"
                      >
                        {captchaLoading ? 'Đang tải...' : 'Đổi mã Captcha'}
                      </button>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <div
                        className="h-11 min-w-[150px] px-2 rounded-lg border border-[var(--line)] bg-slate-50 flex items-center justify-center overflow-hidden"
                        dangerouslySetInnerHTML={{
                          __html: captchaSvg || '<span style="font-size:11px;color:#64748b">Chưa có ảnh</span>',
                        }}
                      />
                      <input
                        type="text"
                        value={cvalue}
                        onChange={(e) => setCvalue(e.target.value)}
                        placeholder="Nhập ký tự Captcha..."
                        className="flex-1 px-3 py-2.5 rounded-lg border border-[var(--line)] font-mono uppercase"
                      />
                    </div>
                  </div>
                </div>
              )}

              {syncProgress && (
                <div className="p-3 rounded-lg bg-slate-50 border border-[var(--line)] space-y-1.5">
                  <div className="flex justify-between font-semibold text-slate-700">
                    <span>
                      Khung {syncProgress.chunkFrom || ''} → {syncProgress.chunkTo || ''} ({syncProgress.queryMode || 'REGULAR'})
                    </span>
                    <span>
                      {syncProgress.completedChunks || 0}/{syncProgress.totalChunks || 1} khung
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-teal-600 transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(((syncProgress.completedChunks || 0) / Math.max(1, syncProgress.totalChunks || 1)) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Đã kéo: <strong>{syncProgress.fetchedCount || 0}</strong> • Mới: <strong>{syncProgress.inserted || 0}</strong> • Cập nhật:{' '}
                    <strong>{syncProgress.updated || 0}</strong>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-end gap-2">
              {syncRunning ? (
                <button
                  type="button"
                  onClick={handlePauseSync}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
                >
                  Tạm dừng
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleCloseSyncModal}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-slate-100 cursor-pointer"
                  >
                    Đóng
                  </button>
                  <button
                    type="button"
                    onClick={handleStartOrResumeSync}
                    className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
                  >
                    {resumeCursor ? 'Tiếp tục kéo phần còn lại' : 'Bắt đầu đồng bộ'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Hướng dẫn cài đặt Gmail tự động 3 cửa lọc cứng */}
      {showGmailSetupModal && (
        <div
          className="fixed inset-0 z-[120] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setShowGmailSetupModal(false)}
        >
          <div
            className="bg-white rounded-xl border border-[var(--line)] shadow-2xl w-full max-w-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <i className="ph ph-envelope-simple text-teal-600 text-lg" />
                Hút Hóa đơn Gốc (XML + PDF) Tự động 24/7 từ Gmail — 0 đồng
              </h3>
              <button
                type="button"
                onClick={() => setShowGmailSetupModal(false)}
                className="text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <i className="ph ph-x text-lg" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-700 max-h-[75vh] overflow-y-auto">
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 space-y-1">
                <strong className="block">Bảo vệ tuyệt đối Gmail cá nhân (3 cửa lọc cứng ngay trên máy chủ Google):</strong>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li><strong>Cửa 1:</strong> Chỉ xét thư có đính kèm <code>.xml</code> hoặc <code>.zip</code> chứa <code>.xml</code>. Toàn bộ sao kê ngân hàng, sao kê cá nhân, phiếu xuất kho, file PDF lẻ bị bỏ qua 100%.</li>
                  <li><strong>Cửa 2:</strong> Bắt buộc XML có thẻ chuẩn NĐ 123 (<code>&lt;HDon&gt;</code> &amp; <code>&lt;DLHDon&gt;</code>).</li>
                  <li><strong>Cửa 3:</strong> Bắt buộc khớp đúng MST công ty (<code>{systemConfig?.companyLegal?.taxCode || '0317729257'}</code>) trong thẻ Người mua hoặc Người bán — loại sạch hóa đơn cá nhân.</li>
                </ul>
              </div>

              <div className="space-y-1.5">
                <div className="font-bold text-slate-900">3 bước cài đặt 1 lần duy nhất (chạy tự động mỗi 10 phút kể cả khi tắt máy):</div>
                <ol className="list-decimal pl-4 space-y-1.5">
                  <li>
                    Deploy Edge Function <code>invoice-email-ingest</code> (tắt JWT) và thêm 2 Secrets trên Supabase Dashboard:
                    <code className="block mt-1 p-2 rounded bg-slate-100 font-mono text-[11px]">
                      INVOICE_INGEST_SECRET = &lt;chuỗi bí mật ≥ 32 ký tự&gt;{'\n'}
                      INVOICE_INGEST_TAX_CODE = {systemConfig?.companyLegal?.taxCode || '0317729257'}
                    </code>
                  </li>
                  <li>
                    Mở <strong>script.google.com</strong> bằng Gmail nhận hóa đơn → tạo dự án mới → dán toàn bộ mã nguồn từ tệp{' '}
                    <code>tools/gmail-invoice-sync/Code.gs</code> trong dự án ERP và điền đúng <code>INGEST_SECRET</code>.
                  </li>
                  <li>
                    Chạy thử hàm <code>dongBoHoaDonTuGmail</code>, sau đó chạy 1 lần hàm <code>caiDatTuDongMoi10Phut</code> để kích hoạt tự động 24/7.
                  </li>
                </ol>
              </div>

              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                <strong>Chốt chặn chống sót 100%:</strong> Cuối tuần/cuối tháng chỉ cần vào <code>hoadondientu.gdt.gov.vn</code> bấm 1 nút <strong>Xuất Excel</strong> rồi kéo vào nút <strong>Đối chiếu Excel TCT</strong> ngay trên thanh công cụ — ERP sẽ tự chỉ đích danh từng tờ hóa đơn mà NCC quên gửi mail!
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--surface-2)] flex justify-end">
              <button
                type="button"
                onClick={() => setShowGmailSetupModal(false)}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal In gộp hàng loạt A4 nhiều trang chuẩn NĐ123 */}
      <GdtBatchPrintModal
        isOpen={showBatchPrintModal}
        onClose={() => setShowBatchPrintModal(false)}
        invoices={selectedInvoices}
        direction={direction}
      />

      {/* Drawer Hạch toán 1-chạm kiểu MISA */}
      {postingInvoice && (
        <GdtOneTouchPostDrawer
          invoice={postingInvoice}
          onClose={() => setPostingInvoice(null)}
          onSuccess={(res) => {
            setPostingInvoice(null);
            setBanner({
              type: 'success',
              text: `Đã hạch toán thành công! Số chứng từ Sổ cái TT99: ${res?.voucher_no || 'POSTED'}.`,
            });
            loadRows();
          }}
        />
      )}
    </div>
  );
}
