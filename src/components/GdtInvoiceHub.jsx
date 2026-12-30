import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { isSupabaseMode } from '../utils/dataMode';
import { getTodayVN, getCurrentMonthVN, getLastDayOfMonth } from '../utils/vnDate';
import {
  fetchGdtInvoices,
  fetchGdtInvoicesSummary,
  gdtCheckConnection,
  gdtGetCaptcha,
  gdtAuthenticate,
  gdtViewHtml,
  syncGdtInvoicesByDateChunks,
  hydrateGdtInvoiceDetailsBatch,
  importGdtXmlOrZipFiles,
  reparseStoredGdtXmlItems,
  importTctExcelReconcile,
  matchRetailGdtToM16,
  unmatchRetailGdtFromM16,
  ignoreGdtInvoice,
  getTctStatusMeta,
  isTctStatusBlocked,
} from '../services/gdtInvoiceService';
import { reverseVoucherRpc, unpostAndDeleteVoucherRpc } from '../services/voucherService';
import { resolveInvoiceItemDisplayName } from '../utils/fuelMatcher';
import PrivateAttachmentPreview from './PrivateAttachmentPreview';
import GdtOneTouchPostDrawer from './GdtOneTouchPostDrawer';
import GdtBatchAutoPostModal from './GdtBatchAutoPostModal';
import GdtBatchPrintModal from './GdtBatchPrintModal';
import VoucherDetailEditModal from './VoucherDetailEditModal';
import PaymentPackagePrintModal from './PaymentPackagePrintModal';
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
    partners = [],
    gdtInvoices: contextGdtInvoices = [],
    allJournalEntries = [],
    systemConfig = {},
    selectedAccountingMonth,
    refreshAccountingPeriod,
    refreshStationInfrastructure,
    createRequest,
  } = useData();

  const voucherSummaryById = useMemo(() => {
    const map = new Map();
    (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((je) => {
      if (!je?.voucher_id) return;
      const key = String(je.voucher_id);
      const cur = map.get(key) || {
        voucher_no: je.voucher_no || '',
        station_code: je.station_code || '',
        pairs: [],
      };
      if (!cur.voucher_no && je.voucher_no) cur.voucher_no = je.voucher_no;
      if (!cur.station_code && je.station_code) cur.station_code = je.station_code;
      const pair = `${je.debit_account}/${je.credit_account}`;
      if (je.debit_account && je.credit_account && !cur.pairs.includes(pair)) {
        cur.pairs.push(pair);
      }
      map.set(key, cur);
    });
    return map;
  }, [allJournalEntries]);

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
  const [periodSummary, setPeriodSummary] = useState({
    totalRows: 0,
    validCount: 0,
    excludedCount: 0,
    postedCount: 0,
    unpostedValidCount: 0,
    missingOriginalCount: 0,
    preTaxTotal: 0,
    envTaxTotal: 0,
    vatTotal: 0,
    grandTotal: 0,
  });
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState({ type: '', text: '' });

  // Drawer hạch toán 1-chạm, Modal Xem/Sửa/Bỏ ghi MISA, Lập ĐNTT 1 chạm & Modal AI Định khoản hàng loạt
  const [postingInvoice, setPostingInvoice] = useState(null);
  const [editVoucherId, setEditVoucherId] = useState(null);
  const [quickDnttForm, setQuickDnttForm] = useState(null);
  const [quickDnttPackage, setQuickDnttPackage] = useState(null);
  const [quickDnttBusy, setQuickDnttBusy] = useState(false);
  const [showBatchAutoPostModal, setShowBatchAutoPostModal] = useState(false);

  const openQuickDnttForInvoices = (invList = []) => {
    const valid = invList.filter(Boolean);
    if (valid.length === 0) return;
    const first = valid[0];
    const totalAmt = valid.reduce((s, it) => s + Math.round(Number(it.total_amount || 0)), 0);
    const refs = valid.map((it) => `${it.invoice_series ? `${it.invoice_series}/` : ''}${it.invoice_no} (${it.invoice_date || ''})`).join(', ');
    const matchedPartner = (Array.isArray(partners) ? partners : []).find(
      (p) => first.seller_tax_code && String(p.tax_code || '').trim() === String(first.seller_tax_code).trim()
    );
    setQuickDnttForm({
      invoices: valid,
      partner_id: matchedPartner?.id || null,
      station_id: first.station_id || '',
      title:
        valid.length === 1
          ? `Thanh toán HĐ ${first.invoice_series ? `${first.invoice_series}/` : ''}${first.invoice_no} — ${first.seller_name}`
          : `Thanh toán ${valid.length} hóa đơn — ${first.seller_name}`,
      beneficiary_info: first.seller_name || '',
      amount: totalAmt,
      payment_method: 'BANK_TRANSFER',
      due_date: '',
      reason: `Đề nghị thanh toán tiền hàng/dịch vụ cho ${first.seller_name} theo hóa đơn: ${refs}.`,
    });
  };

  const handleSubmitQuickDntt = async (e) => {
    e.preventDefault();
    if (!quickDnttForm || typeof createRequest !== 'function') return;
    setQuickDnttBusy(true);
    try {
      const invs = quickDnttForm.invoices || [];
      const lineItems = invs.map((it) => ({
        invoice_id: it.id,
        invoice_ref: `${it.invoice_series ? `${it.invoice_series}/` : ''}${it.invoice_no}`,
        invoice_date: it.invoice_date || '',
        description: `HĐ ${it.invoice_series ? `${it.invoice_series}/` : ''}${it.invoice_no} ngày ${it.invoice_date || ''} — ${it.seller_name || ''}`,
        qty_label: Array.isArray(it.items) && it.items.length > 0 ? `${it.items.length} mặt hàng` : '1 HĐ',
        amount: Math.round(Number(it.total_amount || 0)),
        line_total: Math.round(Number(it.total_amount || 0)),
      }));
      const created = await createRequest({
        request_type: 'PAYMENT',
        prefix: '#DNTT',
        station_id: quickDnttForm.station_id || null,
        partner_id: quickDnttForm.partner_id || null,
        title: quickDnttForm.title,
        amount: Math.round(Number(quickDnttForm.amount || 0)),
        beneficiary_info: quickDnttForm.beneficiary_info,
        reason: quickDnttForm.reason,
        payment_method: quickDnttForm.payment_method || 'BANK_TRANSFER',
        due_date: quickDnttForm.due_date || null,
        is_tax_valid: true,
        linked_invoice_ids: invs.map((it) => it.id),
        payment_line_items: lineItems,
      });
      const printObj = {
        id: created?.id || created?.request_id || `dntt-${Date.now()}`,
        request_code: created?.request_code || '#DNTT',
        request_type: 'PAYMENT',
        title: quickDnttForm.title,
        amount: Math.round(Number(quickDnttForm.amount || 0)),
        beneficiary_info: quickDnttForm.beneficiary_info,
        reason: quickDnttForm.reason,
        payment_method: quickDnttForm.payment_method || 'BANK_TRANSFER',
        due_date: quickDnttForm.due_date || null,
        requester_name: userProfile?.full_name || 'Kế toán',
        linked_invoice_ids: invs.map((it) => it.id),
        payment_line_items: lineItems,
        created_at: new Date().toISOString(),
      };
      setQuickDnttForm(null);
      setBanner({
        type: 'success',
        text: `Đã tạo Đề nghị thanh toán ${printObj.request_code} cho ${invs.length} hóa đơn! Đang mở bản in trọn bộ hồ sơ A4 để Sếp ký.`,
      });
      setQuickDnttPackage(printObj);
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Không thể lập Đề nghị thanh toán.' });
    } finally {
      setQuickDnttBusy(false);
    }
  };

  // Tick chọn nhiều hóa đơn OUTBOUND để ghép / gỡ ghép M16
  const [selectedIds, setSelectedIds] = useState([]);
  const [matchStationId, setMatchStationId] = useState(() => stations?.[0]?.id || '');
  const [matchReconDate, setMatchReconDate] = useState(() => getTodayVN());
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [reversingId, setReversingId] = useState(null);
  const [reparsingId, setReparsingId] = useState(null);

  const handleReparseStoredXml = async (row) => {
    if (!row?.id || !row?.xml_storage_path) return;
    setReparsingId(row.id);
    setBanner({ type: '', text: '' });
    try {
      const res = await reparseStoredGdtXmlItems(row);
      if (!res?.ok) {
        setBanner({ type: 'error', text: res?.error || 'Không bóc được mặt hàng từ XML gốc.' });
      } else {
        setBanner({
          type: 'success',
          text: `Đã bóc thành công ${res.itemsCount} dòng hàng từ XML gốc cho HĐ ${row.invoice_series}/${row.invoice_no} và đồng bộ vào kho.`,
        });
        await loadInvoices(page);
        if (typeof refreshAccountingPeriod === 'function') {
          await refreshAccountingPeriod({ silent: true });
        }
      }
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi bóc XML gốc.' });
    } finally {
      setReparsingId(null);
    }
  };
  const [batchReversing, setBatchReversing] = useState(false);

  // Modal Đồng bộ Cổng thuế (RAM-only — tự xóa khi đóng, trừ khi người dùng bật giữ tạm trên RAM tab hiện tại)
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncMode, setSyncMode] = useState('FULL'); // 'FULL' | 'DETAILS_ONLY'
  const [autoDownloadDetails, setAutoDownloadDetails] = useState(true);
  const [keepSessionInTab, setKeepSessionInTab] = useState(false);
  const [syncDirection, setSyncDirection] = useState('INBOUND');
  const [includePosSco, setIncludePosSco] = useState(false);
  const [syncFromDate, setSyncFromDate] = useState(`${activeMonth}-01`);
  const [syncToDate, setSyncToDate] = useState(getTodayVN());
  const [chunkDays, setChunkDays] = useState(15);
  const [gdtUsername, setGdtUsername] = useState('');
  const [gdtPassword, setGdtPassword] = useState('');
  const [ckey, setCkey] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [captchaImage, setCaptchaImage] = useState('');
  const [cvalue, setCvalue] = useState('');
  const [gdtTokenRam, setGdtTokenRam] = useState('');
  const [gdtCookiesRam, setGdtCookiesRam] = useState({});
  const [scoCaptchaNeeded, setScoCaptchaNeeded] = useState(false);
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [connChecking, setConnChecking] = useState(false);
  const [connStatus, setConnStatus] = useState(null);
  const [syncRunning, setSyncRunning] = useState(false);
  const [syncProgress, setSyncProgress] = useState(null);
  const [syncWarnings, setSyncWarnings] = useState([]);
  const [syncSuccessText, setSyncSuccessText] = useState('');
  const [resumeCursor, setResumeCursor] = useState(null);
  const [syncError, setSyncError] = useState('');
  const abortCtrlRef = useRef(null);

  // Modal xem bản thể hiện HTML chính chủ CQT trong iframe sandbox an toàn
  const [htmlViewModal, setHtmlViewModal] = useState({ open: false, title: '', html: '', loading: false });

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
  const [previewSingleInvoice, setPreviewSingleInvoice] = useState(null);
  const [showGmailSetupModal, setShowGmailSetupModal] = useState(false);

  const contextGdtInvoicesRef = useRef(contextGdtInvoices);
  contextGdtInvoicesRef.current = contextGdtInvoices;

  const loadRows = useCallback(async ({ silent = false } = {}) => {
    if (!isSupabaseMode()) {
      const filtered = (contextGdtInvoicesRef.current || []).filter((r) => {
        if (direction && r.direction !== direction) return false;
        if (onlyMissingOriginal && (r.xml_storage_path || r.pdf_storage_path)) return false;
        return true;
      });
      setRows(filtered);
      setTotalCount(filtered.length);
      setTotalPages(1);
      const valid = filtered.filter(
        (r) => !isTctStatusBlocked(r.tct_status) && String(r.accounting_status || '').toUpperCase() !== 'IGNORED'
      );
      setPeriodSummary({
        totalRows: filtered.length,
        validCount: valid.length,
        excludedCount: filtered.length - valid.length,
        postedCount: valid.filter((r) => ['POSTED', 'MATCHED_M16'].includes(String(r.accounting_status || '').toUpperCase())).length,
        unpostedValidCount: valid.filter((r) => String(r.accounting_status || 'UNPOSTED').toUpperCase() === 'UNPOSTED').length,
        missingOriginalCount: filtered.filter((r) => !r.xml_storage_path && !r.pdf_storage_path).length,
        preTaxTotal: Math.round(valid.reduce((s, r) => s + Number(r.total_before_tax || 0), 0)),
        envTaxTotal: Math.round(valid.reduce((s, r) => s + Number(r.env_tax_amount || 0), 0)),
        vatTotal: Math.round(valid.reduce((s, r) => s + Number(r.total_tax || 0), 0)),
        grandTotal: Math.round(valid.reduce((s, r) => s + Number(r.total_amount || 0), 0)),
      });
      return;
    }
    if (!silent) setLoading(true);
    try {
      const commonParams = {
        companyId: userProfile?.company_id,
        direction,
        periodFrom,
        periodTo,
        accountingStatus: acctStatusFilter,
        tctStatus: tctStatusFilter,
        onlyAlerts,
        onlyMissingOriginal,
        search,
      };
      const [res, summaryRes] = await Promise.all([
        fetchGdtInvoices({ ...commonParams, page, pageSize }),
        fetchGdtInvoicesSummary(commonParams),
      ]);
      if (!res.error) {
        setRows(res.data || []);
        setTotalCount(res.totalCount || 0);
        setTotalPages(res.totalPages || 1);
      } else {
        setBanner({ type: 'error', text: res.error });
      }
      if (!summaryRes?.error) {
        setPeriodSummary(summaryRes);
      }
    } finally {
      if (!silent) setLoading(false);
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
  ]);

  useEffect(() => {
    loadRows();
  }, [loadRows]);

  useEffect(() => {
    setSelectedIds([]);
  }, [direction, page, acctStatusFilter, tctStatusFilter]);

  const alertCount = rows.filter((r) => r.tct_alert_flag).length;

  const handleCheckConnection = useCallback(async () => {
    setConnChecking(true);
    setConnStatus(null);
    try {
      const res = await gdtCheckConnection();
      setConnStatus(res);
    } finally {
      setConnChecking(false);
    }
  }, []);

  const loadCaptcha = useCallback(async (preserveSessionCookies = false, keepError = false) => {
    setCaptchaLoading(true);
    if (!keepError) setSyncError('');
    setCvalue('');
    try {
      const res = await gdtGetCaptcha();
      if (!res?.ok) {
        setSyncError(res?.error || 'Không lấy được Captcha từ Cổng TCT.');
      } else {
        setCkey(res.ckey || '');
        setCaptchaSvg(res.captchaSvg || '');
        setCaptchaImage(res.captchaImage || '');
        if (res.gdtCookies && typeof res.gdtCookies === 'object') {
          setGdtCookiesRam((prev) =>
            preserveSessionCookies ? { ...prev, ...res.gdtCookies } : { ...res.gdtCookies }
          );
        }
      }
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  const handleOpenSyncModal = (initialMode = 'FULL') => {
    const mode = initialMode === 'DETAILS_ONLY' ? 'DETAILS_ONLY' : 'FULL';
    setSyncMode(mode);
    setSyncDirection(direction);
    setSyncFromDate(periodFrom);
    setSyncToDate(periodTo);
    setIncludePosSco(direction === 'OUTBOUND');
    setAutoDownloadDetails(direction === 'INBOUND' || mode === 'DETAILS_ONLY');
    setSyncError('');
    setSyncSuccessText('');
    setSyncWarnings([]);
    setConnStatus(null);
    setScoCaptchaNeeded(false);
    setSyncProgress(null);
    setResumeCursor(null);
    setShowSyncModal(true);
    if (!gdtTokenRam) {
      loadCaptcha(false, false);
    }
  };

  const handleCloseSyncModal = () => {
    if (abortCtrlRef.current) {
      abortCtrlRef.current.abort();
      abortCtrlRef.current = null;
    }
    // Luôn xóa mật khẩu trên RAM; chỉ giữ token/cookie tạm trong tab khi người dùng bật tùy chọn giữ phiên xem mẫu CQT
    setGdtPassword('');
    if (!keepSessionInTab) {
      setGdtTokenRam('');
      setGdtCookiesRam({});
    }
    setCkey('');
    setCvalue('');
    setCaptchaSvg('');
    setCaptchaImage('');
    setScoCaptchaNeeded(false);
    setConnStatus(null);
    setSyncSuccessText('');
    setSyncWarnings([]);
    setResumeCursor(null);
    setSyncRunning(false);
    setShowSyncModal(false);
  };

  const handleViewCqtHtml = async (row) => {
    if (!gdtTokenRam) {
      setBanner({
        type: 'warn',
        text: 'Để xem bản thể hiện HTML trực tiếp từ Cổng CQT, hãy mở "Cổng TCT", tích "Giữ tạm phiên CQT trong tab" và đăng nhập trước.',
      });
      return;
    }
    setHtmlViewModal({ open: true, title: `Bản thể hiện CQT — ${row.invoice_series}/${row.invoice_no}`, html: '', loading: true });
    const res = await gdtViewHtml({
      gdtToken: gdtTokenRam,
      gdtCookies: gdtCookiesRam,
      nbmst: row.seller_tax_code,
      khmshdon: row.invoice_form || '1',
      khhdon: row.invoice_series,
      shdon: row.invoice_no,
      isPosSco: Boolean(row.is_pos_sco),
    });
    if (res?.gdtCookies && typeof res.gdtCookies === 'object') {
      setGdtCookiesRam((prev) => ({ ...prev, ...res.gdtCookies }));
    }
    if (!res?.ok || !res?.html) {
      setHtmlViewModal({ open: false, title: '', html: '', loading: false });
      if (res?.tokenExpired) setGdtTokenRam('');
      setBanner({ type: 'error', text: res?.error || 'Không tải được bản thể hiện HTML từ Cổng CQT.' });
      return;
    }
    setHtmlViewModal({
      open: true,
      title: `Bản thể hiện CQT — ${row.invoice_series}/${row.invoice_no}`,
      html: res.html,
      loading: false,
    });
  };

  const handleSkipPosScoAndFinish = async () => {
    setScoCaptchaNeeded(false);
    setResumeCursor(null);
    setSyncError('');
    const doneMsg = `Đã hoàn tất kéo Hóa đơn thường kỳ ${syncFromDate} → ${syncToDate} (bỏ qua nhánh Máy tính tiền POS/SCO). Đã kéo: ${syncProgress?.fetchedCount || 0} hóa đơn (+${syncProgress?.inserted || 0} mới, cập nhật ${syncProgress?.updated || 0}).`;
    setSyncSuccessText(doneMsg);
    setBanner({ type: 'success', text: doneMsg });
    setDirection(syncDirection);
    setPeriodFrom(syncFromDate);
    setPeriodTo(syncToDate);
    await loadRows();
    await refreshAccountingPeriod?.({ silent: true });
  };

  const handleStartOrResumeSync = async () => {
    setSyncError('');
    setSyncSuccessText('');
    let activeToken = gdtTokenRam;
    let activeCookies = { ...gdtCookiesRam };
    let scoCaptchaPayload = null;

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
        gdtCookies: activeCookies,
      });
      if (!authRes?.ok || !authRes?.gdtToken) {
        setSyncRunning(false);
        setSyncError(authRes?.error || 'Đăng nhập Cổng TCT thất bại.');
        if (authRes?.errorCode === 'CAPTCHA_INVALID') {
          loadCaptcha(false, true);
        }
        return;
      }
      activeToken = authRes.gdtToken;
      if (authRes.gdtCookies && typeof authRes.gdtCookies === 'object') {
        activeCookies = { ...activeCookies, ...authRes.gdtCookies };
        setGdtCookiesRam(activeCookies);
      }
      setGdtTokenRam(activeToken);
      setCvalue('');
    } else {
      if (scoCaptchaNeeded) {
        if (!ckey || !cvalue.trim()) {
          setSyncError('Vui lòng nhập mã Captcha mới để kéo tiếp nhánh Hóa đơn máy tính tiền (POS / SCO).');
          return;
        }
        scoCaptchaPayload = { ckey, cvalue: cvalue.trim() };
        setScoCaptchaNeeded(false);
        setCvalue('');
      }
      setSyncRunning(true);
    }

    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;

    const runHydrateForPeriod = async (tokenForHydrate, cookiesForHydrate) => {
      // Ưu tiên nạp các hóa đơn đang thiếu chi tiết dòng hàng (items = []) trước;
      // tôn trọng ô Tìm kiếm (vd gõ "C26THS") và loại trừ bảng gộp bán lẻ Excel / POS khi không tích POS.
      const periodRes = await fetchGdtInvoices({
        companyId: userProfile?.company_id,
        direction: syncDirection,
        periodFrom: syncFromDate,
        periodTo: syncToDate,
        onlyMissingOriginal: true,
        search: search || '',
        page: 1,
        pageSize: 200,
      });
      const rawCandidates = Array.isArray(periodRes?.data) ? periodRes.data : [];
      const candidates = rawCandidates
        .filter((inv) => {
          if (inv?.raw_payload?.ingest_channel === 'TCT_EXCEL_RETAIL_DAILY') return false;
          if (syncDirection === 'OUTBOUND' && !includePosSco) {
            const ser = String(inv?.invoice_series || '').toUpperCase();
            if (inv?.is_pos_sco || /^[0-9]?C\d{2}M/.test(ser)) return false;
          }
          return !inv.xml_storage_path || !Array.isArray(inv.items) || inv.items.length === 0;
        })
        .sort((a, b) => {
          const aNoItems = !Array.isArray(a.items) || a.items.length === 0 ? 0 : 1;
          const bNoItems = !Array.isArray(b.items) || b.items.length === 0 ? 0 : 1;
          return aNoItems - bNoItems;
        });
      const missingCount = candidates.length;
      if (missingCount === 0) {
        return {
          ok: true,
          total: 0,
          xmlSaved: 0,
          detailOnly: 0,
          failed: 0,
          remainingCount: 0,
          errors: [],
          gdtCookies: cookiesForHydrate,
        };
      }
      return await hydrateGdtInvoiceDetailsBatch({
        gdtToken: tokenForHydrate,
        gdtCookies: cookiesForHydrate,
        invoices: candidates,
        maxInvoices: 60,
        abortSignal: ctrl.signal,
        onCookiesChange: (nextCookies) => setGdtCookiesRam(nextCookies),
        onProgress: (p) =>
          setSyncProgress({
            phase: p.phase,
            queryMode: 'DETAILS',
            chunkFrom: p.currentLabel || '',
            chunkTo: '',
            completedChunks: p.completed,
            totalChunks: Math.max(1, p.total),
            fetchedCount: p.xmlSaved + p.detailOnly,
            inserted: p.xmlSaved,
            updated: p.detailOnly,
            statusMessage: p.statusMessage || '',
          }),
      });
    };

    try {
      // CHẾ ĐỘ 2: CHỈ TẢI CHI TIẾT MẶT HÀNG & XML GỐC CHO CÁC TỜ ĐANG THIẾU TRONG KỲ
      if (syncMode === 'DETAILS_ONLY') {
        const hydRes = await runHydrateForPeriod(activeToken, activeCookies);
        if (hydRes.gdtCookies && typeof hydRes.gdtCookies === 'object') {
          setGdtCookiesRam(hydRes.gdtCookies);
        }
        if (hydRes.errors?.length) {
          setSyncWarnings(hydRes.errors.slice(0, 10));
        }
        if (hydRes.aborted) {
          setSyncError('Đã tạm dừng tải chi tiết. Các hóa đơn đã tải trước đó đều đã lưu an toàn.');
          await loadRows();
          return;
        }
        if (hydRes.tokenExpired) {
          setGdtTokenRam('');
          setSyncError('Phiên Cổng TCT hết hạn khi tải chi tiết. Nhập lại Captcha để tải nốt các hóa đơn còn lại.');
          loadCaptcha(false, true);
          await loadRows();
          return;
        }
        const doneText =
          hydRes.total === 0
            ? `Toàn bộ hóa đơn trong kỳ ${syncFromDate} → ${syncToDate} đều đã có đủ XML gốc và chi tiết mặt hàng.`
            : `Đã tải xong chi tiết kỳ ${syncFromDate} → ${syncToDate}: ${hydRes.xmlSaved} tờ lưu đủ XML gốc + dòng hàng, ${hydRes.detailOnly} tờ lấy dòng hàng từ chi tiết CQT${
                hydRes.failed > 0 ? `, ${hydRes.failed} tờ lỗi` : ''
              }${hydRes.remainingCount > 0 ? ` (còn ${hydRes.remainingCount} tờ chưa tải — bấm chạy tiếp để tải nốt)` : ''}.`;
        setSyncSuccessText(doneText);
        setBanner({ type: 'success', text: doneText });
        setDirection(syncDirection);
        setPeriodFrom(syncFromDate);
        setPeriodTo(syncToDate);
        await loadRows();
        await refreshAccountingPeriod?.({ silent: true });
        return;
      }

      // CHẾ ĐỘ 1: ĐỒNG BỘ DANH SÁCH (+ TÙY CHỌN TỰ ĐỘNG TẢI CHI TIẾT & XML GỐC)
      const syncRes = await syncGdtInvoicesByDateChunks({
        gdtToken: activeToken,
        gdtCookies: activeCookies,
        direction: syncDirection,
        fromDate: syncFromDate,
        toDate: syncToDate,
        chunkDays,
        includePosSco,
        scoCaptcha: scoCaptchaPayload,
        resumeFrom: resumeCursor,
        abortSignal: ctrl.signal,
        onCookiesChange: (nextCookies) => setGdtCookiesRam(nextCookies),
        onProgress: (p) => setSyncProgress(p),
      });

      if (syncRes.gdtCookies && typeof syncRes.gdtCookies === 'object') {
        activeCookies = { ...activeCookies, ...syncRes.gdtCookies };
        setGdtCookiesRam(activeCookies);
      }
      const collectedWarnings = Array.isArray(syncRes.warnings) ? [...syncRes.warnings] : [];

      if (syncRes.ok) {
        setResumeCursor(null);
        setScoCaptchaNeeded(false);

        let detailSummary = '';
        if (autoDownloadDetails && !ctrl.signal.aborted) {
          const hydRes = await runHydrateForPeriod(activeToken, activeCookies);
          if (hydRes.gdtCookies && typeof hydRes.gdtCookies === 'object') {
            activeCookies = { ...activeCookies, ...hydRes.gdtCookies };
            setGdtCookiesRam(activeCookies);
          }
          if (hydRes.errors?.length) {
            collectedWarnings.push(...hydRes.errors.slice(0, 8));
          }
          if (hydRes.total > 0) {
            detailSummary = ` • Chi tiết & XML: ${hydRes.xmlSaved} XML gốc, ${hydRes.detailOnly} chi tiết dòng hàng${
              hydRes.remainingCount > 0 ? ` (còn ${hydRes.remainingCount} tờ chưa tải XML)` : ''
            }`;
          }
        }

        if (collectedWarnings.length > 0) {
          setSyncWarnings(collectedWarnings);
        }

        const doneText = `Đồng bộ hoàn tất kỳ ${syncFromDate} → ${syncToDate}: kéo được ${syncRes.fetchedCount} hóa đơn (+${syncRes.inserted} mới, cập nhật ${syncRes.updated})${detailSummary}${
          syncRes.alertCount > 0 ? ` • ${syncRes.alertCount} cảnh báo TCT!` : ''
        }.`;
        setSyncSuccessText(doneText);
        setBanner({ type: 'success', text: doneText });
        // Tự đồng bộ bộ lọc bảng phía sau sang đúng kỳ & chiều vừa kéo để người dùng thấy hóa đơn ngay
        setDirection(syncDirection);
        setPeriodFrom(syncFromDate);
        setPeriodTo(syncToDate);
        await loadRows();
        await refreshAccountingPeriod?.({ silent: true });
      } else if (syncRes.aborted) {
        if (collectedWarnings.length > 0) setSyncWarnings(collectedWarnings);
        setResumeCursor(syncRes.resumeCursor || null);
        setSyncError('Đã tạm dừng đồng bộ. Dữ liệu đã kéo đã được lưu an toàn — bấm "Tiếp tục" để kéo nốt.');
        await loadRows();
      } else if (syncRes.captchaRequired) {
        if (collectedWarnings.length > 0) setSyncWarnings(collectedWarnings);
        setResumeCursor(syncRes.resumeCursor || null);
        setScoCaptchaNeeded(true);
        setSyncError(
          `Đã kéo xong toàn bộ Hóa đơn thường! Chỉ còn nhánh Máy tính tiền (POS / SCO) yêu cầu nhập mã Captcha mới bên dưới (hoặc bấm "Bỏ qua Máy tính tiền" nếu tháng này không cần).`
        );
        loadCaptcha(true, true);
        await loadRows();
      } else if (syncRes.tokenExpired) {
        if (collectedWarnings.length > 0) setSyncWarnings(collectedWarnings);
        setGdtTokenRam('');
        setScoCaptchaNeeded(false);
        setResumeCursor(syncRes.resumeCursor || null);
        setSyncError('Phiên TCT hết hạn giữa chừng. Hãy nhập lại mã Captcha và bấm "Tiếp tục" (không mất dữ liệu đã kéo).');
        loadCaptcha(false, true);
        await loadRows();
      } else {
        if (collectedWarnings.length > 0) setSyncWarnings(collectedWarnings);
        setResumeCursor(syncRes.resumeCursor || null);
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
      await loadRows({ silent: true });
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Không thể bỏ qua hóa đơn.' });
    }
  };

  const reverseSingleInvoiceSafe = async (row, reasonPrefix = 'Bỏ ghi để hạch toán lại HĐ') => {
    const reason = `${reasonPrefix} ${row.invoice_series}/${row.invoice_no}`;
    // Ưu tiên Bỏ ghi & Xóa sạch kiểu MISA khi kỳ ĐANG MỞ (không sinh phiếu đảo NVK)
    const misaRes = await unpostAndDeleteVoucherRpc(row.linked_voucher_id, reason);
    if (!misaRes?.error) {
      return { ...misaRes, unpostMode: 'MISA_UNPOST' };
    }
    // Nếu kỳ ĐÃ KHÓA SỔ -> tự chuyển sang Ghi đảo chuẩn TT99
    if (String(misaRes.error).includes('PERIOD_LOCKED')) {
      const idem = `rev-gdt:${row.linked_voucher_id}`;
      const preferredDate = row.invoice_date || null;
      let res = await reverseVoucherRpc(row.linked_voucher_id, reason, preferredDate, idem);
      if (res?.error && String(res.error).includes('PERIOD_LOCKED') && preferredDate) {
        res = await reverseVoucherRpc(row.linked_voucher_id, reason, null, `${idem}:today`);
      }
      return { ...res, unpostMode: 'TT99_REVERSAL' };
    }
    return misaRes;
  };

  const handleReverseRow = async (row) => {
    if (!row?.linked_voucher_id) {
      setBanner({
        type: 'error',
        text: `Hóa đơn ${row?.invoice_series}/${row?.invoice_no} không có mã chứng từ liên kết để bỏ ghi.`,
      });
      return;
    }
    const ok = window.confirm(
      `Bỏ ghi & trả hóa đơn ${row.invoice_series}/${row.invoice_no} (ngày ${row.invoice_date || '—'}) về trạng thái "Chưa hạch toán"?\n\n` +
        `• Kỳ đang mở (chuẩn MISA): Xóa sạch chứng từ đã hạch toán (không sinh dòng đảo NVK) và mở lại hóa đơn về "Chưa hạch toán".\n` +
        `• Kỳ đã khóa sổ (chuẩn TT99): Lập bút toán đảo NVK.\n` +
        `(Mẹo: Nếu bạn chỉ muốn sửa TK Nợ/Có, Trạm hoặc Đối tượng mà không xóa, hãy bấm nút "Xem / Sửa CT" bên cạnh!)`
    );
    if (!ok) return;

    setReversingId(row.id);
    setBanner({ type: '', text: '' });
    try {
      const res = await reverseSingleInvoiceSafe(row);
      if (res?.error) {
        setBanner({ type: 'error', text: res.error });
        return;
      }
      if (res?.unpostMode === 'MISA_UNPOST') {
        setBanner({
          type: 'success',
          text: `Đã Bỏ ghi & xóa sạch chứng từ (${res?.data?.deleted_voucher_no || 'CT'}) của HĐ ${row.invoice_series}/${row.invoice_no} (không tạo dòng đảo). Hóa đơn đã trở về "Chưa hạch toán".`,
        });
      } else {
        const revNo = res?.data?.voucher_no || res?.data?.reversed_by || 'NVK';
        const litersBack = Number(res?.data?.rolled_back_tank_liters || 0);
        setBanner({
          type: 'success',
          text:
            `Kỳ đã khóa — đã ghi đảo chứng từ (${revNo}) cho HĐ ${row.invoice_series}/${row.invoice_no}` +
            (litersBack > 0 ? ` và hoàn trừ ${litersBack.toLocaleString('vi-VN')} L tồn bồn` : '') +
            `. Hóa đơn đã mở lại trạng thái "Chưa hạch toán".`,
        });
      }
      await loadRows();
      await refreshAccountingPeriod?.({ silent: true });
      await refreshStationInfrastructure?.();
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Không thể ghi đảo hóa đơn.' });
    } finally {
      setReversingId(null);
    }
  };

  const handleBatchReverseRows = async (targetRows, modeLabel = 'đã chọn') => {
    const eligible = (Array.isArray(targetRows) ? targetRows : []).filter(
      (r) => r?.accounting_status === 'POSTED' && r?.linked_voucher_id
    );
    if (eligible.length === 0) {
      setBanner({ type: 'warn', text: `Không có hóa đơn "Đã hạch toán" nào trong danh sách ${modeLabel}.` });
      return;
    }
    const ok = window.confirm(
      `Ghi đảo hàng loạt ${eligible.length} hóa đơn ${modeLabel}?\n\n` +
        `• Bút toán đảo NVK ưu tiên lập đúng ngày hóa đơn (nếu kỳ chưa khóa sổ) để số dư kỳ trước cân sạch về 0.\n` +
        `• Toàn bộ ${eligible.length} hóa đơn sẽ mở lại trạng thái "Chưa hạch toán" để bạn bấm "AI Hạch toán hàng loạt" lại sang đúng tài khoản (VD: 131 KHACH_LE).`
    );
    if (!ok) return;

    setBatchReversing(true);
    setBanner({ type: '', text: '' });
    let okCount = 0;
    let errCount = 0;
    let lastErr = '';
    try {
      for (const row of eligible) {
        const res = await reverseSingleInvoiceSafe(row, 'Ghi đảo hàng loạt để hạch toán lại HĐ');
        if (res?.error) {
          errCount += 1;
          lastErr = `${row.invoice_series}/${row.invoice_no}: ${res.error}`;
        } else {
          okCount += 1;
        }
      }
      setSelectedIds([]);
      setBanner({
        type: errCount > 0 ? 'warn' : 'success',
        text:
          `Ghi đảo hàng loạt hoàn tất: thành công ${okCount}/${eligible.length} hóa đơn` +
          (errCount > 0 ? `, lỗi ${errCount} (${lastErr})` : '') +
          `. Bạn có thể bấm "AI Hạch toán hàng loạt" ngay bây giờ để ghi sổ lại.`,
      });
      await loadRows();
      await refreshAccountingPeriod?.({ silent: true });
      await refreshStationInfrastructure?.();
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi khi ghi đảo hàng loạt.' });
    } finally {
      setBatchReversing(false);
    }
  };

  const handleBatchReverseRetailInPeriod = async () => {
    setBatchReversing(true);
    setBanner({ type: '', text: '' });
    try {
      const res = await fetchGdtInvoices({
        companyId: userProfile?.company_id,
        direction: 'OUTBOUND',
        periodFrom,
        periodTo,
        accountingStatus: 'POSTED',
        page: 1,
        pageSize: 100,
      });
      if (res?.error) {
        setBanner({ type: 'error', text: res.error });
        setBatchReversing(false);
        return;
      }
      const retailPosted = (res?.data || []).filter(
        (r) =>
          r.accounting_status === 'POSTED' &&
          r.linked_voucher_id &&
          (!String(r.buyer_tax_code || '').trim() ||
            r?.items?.[0]?.code === 'RETAIL_DAILY_SUMMARY')
      );
      setBatchReversing(false);
      await handleBatchReverseRows(
        retailPosted,
        `bán lẻ (không lấy HĐ) kỳ ${periodFrom} → ${periodTo}`
      );
    } catch (err) {
      setBatchReversing(false);
      setBanner({ type: 'error', text: err?.message || 'Không tải được danh sách hóa đơn bán lẻ đã hạch toán.' });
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
  const selectedPostedInvoices = selectedInvoices.filter(
    (r) => r.accounting_status === 'POSTED' && r.linked_voucher_id
  );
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
        const dupAuditNote =
          res.duplicateAudit?.pairCount > 0
            ? ` • CẢNH BÁO TRÙNG XUẤT TỰ ĐỘNG: ${res.duplicateAudit.pairCount} cặp B2B ↔ Lẻ (${res.duplicateAudit.totalDupLiters.toLocaleString('vi-VN')} Lít)`
            : '';
        setBanner({
          type:
            res.missingOriginalCount > 0 ||
            res.alertCount > 0 ||
            res.duplicateAudit?.pairCount > 0 ||
            res.skippedConflicts > 0
              ? 'warn'
              : 'success',
          text: `Đối chiếu Bảng kê Excel (${res.totalInExcel.toLocaleString('vi-VN')} tờ${groupedNote}): ${res.matchedWithOriginalCount} tờ đã có đủ XML/PDF gốc • ${res.missingOriginalCount} dòng mới nạp • ${res.alertCount || 0} cảnh báo TCT${dupAuditNote}.`,
        });
        await loadRows();
      }
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi đọc file Excel Bảng kê TCT.' });
    } finally {
      setReconcilingExcel(false);
    }
  };

  // Bộ chọn kỳ nhanh theo Tháng / Quý / Năm
  const activeYear = Number(String(periodFrom || getTodayVN()).slice(0, 4)) || new Date().getFullYear();
  const yearOptions = Array.from(new Set([activeYear - 1, activeYear, activeYear + 1, 2025, 2026])).sort();

  const activeQuickPreset = (() => {
    const y = String(activeYear);
    if (periodFrom === `${y}-01-01` && periodTo === `${y}-12-31`) return 'YEAR';
    if (periodFrom === `${y}-01-01` && periodTo === `${y}-03-31`) return 'Q1';
    if (periodFrom === `${y}-04-01` && periodTo === `${y}-06-30`) return 'Q2';
    if (periodFrom === `${y}-07-01` && periodTo === `${y}-09-30`) return 'Q3';
    if (periodFrom === `${y}-10-01` && periodTo === `${y}-12-31`) return 'Q4';
    const mMatch = String(periodFrom || '').match(/^(\d{4})-(\d{2})-01$/);
    if (mMatch && periodTo === getLastDayOfMonth(`${mMatch[1]}-${mMatch[2]}`)) {
      return `M${Number(mMatch[2])}`;
    }
    return 'CUSTOM';
  })();

  const applyQuickYear = (yr) => {
    const y = Number(yr) || activeYear;
    setPeriodFrom(`${y}-01-01`);
    setPeriodTo(`${y}-12-31`);
    setPage(1);
  };

  const applyQuickQuarter = (q, yr = activeYear) => {
    const ranges = {
      1: [`${yr}-01-01`, `${yr}-03-31`],
      2: [`${yr}-04-01`, `${yr}-06-30`],
      3: [`${yr}-07-01`, `${yr}-09-30`],
      4: [`${yr}-10-01`, `${yr}-12-31`],
    };
    const [from, to] = ranges[q] || ranges[1];
    setPeriodFrom(from);
    setPeriodTo(to);
    setPage(1);
  };

  const applyQuickMonth = (m, yr = activeYear) => {
    const mm = String(m).padStart(2, '0');
    setPeriodFrom(`${yr}-${mm}-01`);
    setPeriodTo(getLastDayOfMonth(`${yr}-${mm}`));
    setPage(1);
  };

  const toggleUnpostedQuickFilter = () => {
    if (acctStatusFilter === 'UNPOSTED') {
      setAcctStatusFilter('ALL');
    } else {
      setAcctStatusFilter('UNPOSTED');
      if (tctStatusFilter === 'CANCELLED' || tctStatusFilter === 'REPLACED') {
        setTctStatusFilter('ALL');
      }
    }
    setPage(1);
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
            onClick={() => setShowBatchAutoPostModal(true)}
            title="AI tự động phân loại định khoản chuẩn TT99 (Xăng dầu 1561, Phí NH 6428, Lãi vay 635, Doanh thu 5111) và hạch toán hàng loạt 1 bấm"
            className="px-3 py-2 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <i className="ph ph-sparkle text-sm" />
            <span>
              {selectedInvoices.length > 0
                ? `AI Định khoản hàng loạt (${selectedInvoices.length} đã chọn)`
                : 'AI Định khoản hàng loạt'}
            </span>
          </button>
          {missingOriginalOnPage > 0 && (
            <button
              type="button"
              onClick={() => handleOpenSyncModal('DETAILS_ONLY')}
              title="Tải chi tiết từng mặt hàng (xăng dầu, số lít, đơn giá, BVMT) và file XML gốc từ Cổng CQT cho các hóa đơn đang thiếu"
              className="px-3 py-2 rounded-lg text-xs font-bold border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-800 flex items-center gap-1.5 cursor-pointer"
            >
              <i className="ph ph-file-arrow-down text-sm" />
              <span>Tải chi tiết &amp; XML ({missingOriginalOnPage})</span>
            </button>
          )}
          {direction === 'INBOUND' && selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => openQuickDnttForInvoices(rows.filter((r) => selectedIds.includes(r.id)))}
              title="Gộp các hóa đơn mua vào đang tích chọn thành 1 Đề nghị thanh toán & In trọn bộ hồ sơ A4"
              className="px-3 py-2 rounded-lg text-xs font-bold border border-sky-400 bg-sky-600 hover:bg-sky-700 text-white flex items-center gap-1.5 cursor-pointer"
            >
              <i className="ph ph-file-plus text-sm" />
              <span>Lập ĐNTT gộp ({selectedIds.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleOpenSyncModal('FULL')}
            title="Đồng bộ danh sách hóa đơn, chi tiết mặt hàng và file XML gốc trực tiếp từ Cổng CQT qua Relay IP Việt Nam"
            className="px-2.5 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-slate-50 hover:bg-slate-100 text-slate-700 flex items-center gap-1 cursor-pointer"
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
              {excelSummary.skippedConflicts > 0 && (
                <>
                  {' '}• Chặn trùng bán lẻ (BL ↔ lẻ rời):{' '}
                  <strong className="text-rose-700">{excelSummary.skippedConflicts}</strong>
                </>
              )}
            </div>
            {excelSummary.duplicateAudit?.pairCount > 0 && (
              <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                <strong>
                  Cảnh báo nghi xuất trùng log EGAS ↔ HĐ B2B không log: {excelSummary.duplicateAudit.pairCount} cặp (
                  {excelSummary.duplicateAudit.totalDupLiters.toLocaleString('vi-VN')} Lít •{' '}
                  {Math.round(excelSummary.duplicateAudit.totalDupAmount || 0).toLocaleString('vi-VN')} ₫)
                </strong>
                {excelSummary.duplicateAudit.replacementConflicts > 0 && (
                  <span>
                    {' '}• {excelSummary.duplicateAudit.replacementConflicts} HĐ Thay thế còn bản Gốc chưa hủy.
                  </span>
                )}
              </div>
            )}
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

      {banner?.text && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between ${
            banner?.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : banner?.type === 'warn'
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{banner?.text}</span>
          <button type="button" onClick={() => setBanner({ type: '', text: '' })} className="ml-3 cursor-pointer">
            <i className="ph ph-x" />
          </button>
        </div>
      )}

      {/* Bộ lọc server + Chọn kỳ nhanh Tháng / Quý / Năm */}
      <div className="bg-white rounded-xl border border-[var(--line)] p-3.5 space-y-3">
        {/* Hàng 1: Chọn kỳ nhanh (Năm / Cả năm / Quý / Tháng) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 mr-1">Kỳ nhanh:</span>
            <select
              aria-label="Chọn năm đối chiếu"
              value={activeYear}
              onChange={(e) => applyQuickYear(Number(e.target.value))}
              className="px-2 py-1 text-xs font-semibold rounded-lg border border-[var(--line)] bg-slate-50 text-slate-800"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  Năm {y}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => applyQuickYear(activeYear)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                activeQuickPreset === 'YEAR'
                  ? 'bg-teal-600 text-white border-teal-600'
                  : 'bg-white text-slate-700 border-[var(--line)] hover:bg-slate-50'
              }`}
            >
              Cả năm
            </button>

            {[1, 2, 3, 4].map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => applyQuickQuarter(q)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                  activeQuickPreset === `Q${q}`
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-white text-slate-700 border-[var(--line)] hover:bg-slate-50'
                }`}
              >
                Quý {q}
              </button>
            ))}

            <select
              aria-label="Chọn nhanh theo tháng"
              value={activeQuickPreset.startsWith('M') ? activeQuickPreset.slice(1) : ''}
              onChange={(e) => {
                if (e.target.value) applyQuickMonth(Number(e.target.value));
              }}
              className={`px-2 py-1 text-xs font-semibold rounded-lg border cursor-pointer ${
                activeQuickPreset.startsWith('M')
                  ? 'bg-teal-600 text-white border-teal-600'
                  : 'bg-white text-slate-700 border-[var(--line)]'
              }`}
            >
              <option value="" className="text-slate-700 bg-white">
                Chọn tháng...
              </option>
              {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                <option key={m} value={String(m)} className="text-slate-800 bg-white">
                  Tháng {String(m).padStart(2, '0')}/{activeYear}
                </option>
              ))}
            </select>
          </div>

          <div className="text-[11px] text-slate-500">
            Đang xem:{' '}
            <span className="font-mono font-semibold text-slate-800">
              {periodFrom} → {periodTo}
            </span>
          </div>
        </div>

        {/* Hàng 2: Bộ lọc chi tiết */}
        <div className="flex flex-wrap items-end gap-2.5">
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
            : `Thiếu file gốc (${periodSummary.missingOriginalCount})`}
        </button>

        {selectedPostedInvoices.length > 0 && (
          <button
            type="button"
            disabled={batchReversing}
            onClick={() => handleBatchReverseRows(selectedPostedInvoices, 'đã tích chọn')}
            className="px-3 py-1.5 rounded-lg text-xs font-bold border border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-900 disabled:opacity-50 cursor-pointer"
          >
            {batchReversing ? 'Đang ghi đảo...' : `Ghi đảo đã chọn (${selectedPostedInvoices.length})`}
          </button>
        )}

        {direction === 'OUTBOUND' && (
          <button
            type="button"
            disabled={batchReversing}
            onClick={handleBatchReverseRetailInPeriod}
            title="Ghi đảo nhanh toàn bộ hóa đơn bán lẻ (không lấy HĐ) đã hạch toán trong kỳ để hạch toán lại sang TK 131 (KHACH_LE)"
            className="px-3 py-1.5 rounded-lg text-xs font-bold border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 disabled:opacity-50 cursor-pointer"
          >
            {batchReversing ? 'Đang ghi đảo bán lẻ...' : 'Đảo HĐ bán lẻ trong kỳ (chuyển 131)'}
          </button>
        )}
        </div>
      </div>

      {/* Dải Tổng hợp Đối chiếu toàn kỳ (Doanh thu / Tiền hàng, Thuế GTGT, Tổng thanh toán & Cảnh báo Chưa hạch toán) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="bg-white rounded-xl border border-[var(--line)] px-3.5 py-2.5">
          <div className="text-[11px] font-semibold text-slate-500">
            {direction === 'INBOUND' ? 'HĐ Mua vào hợp lệ' : 'HĐ Bán ra hợp lệ'}
          </div>
          <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
            {periodSummary.validCount.toLocaleString('vi-VN')} tờ
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 truncate">
            Đã HT: <strong className="text-emerald-700">{periodSummary.postedCount}</strong>
            {periodSummary.excludedCount > 0 && (
              <span> • Loại hủy/bỏ qua: {periodSummary.excludedCount}</span>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-[var(--line)] px-3.5 py-2.5">
          <div className="text-[11px] font-semibold text-slate-500">
            {direction === 'INBOUND' ? 'Tiền hàng chưa thuế' : 'Doanh thu chưa thuế'}
          </div>
          <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
            {fmtVnd(periodSummary.preTaxTotal)}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 truncate">
            {periodSummary.envTaxTotal > 0
              ? `Thuế BVMT: ${fmtVnd(periodSummary.envTaxTotal)}`
              : 'Khớp trước thuế GTGT'}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-[var(--line)] px-3.5 py-2.5">
          <div className="text-[11px] font-semibold text-slate-500">
            {direction === 'INBOUND' ? 'Thuế GTGT đầu vào' : 'Thuế GTGT đầu ra'}
          </div>
          <div className="text-base font-bold font-mono text-teal-700 mt-0.5">
            {fmtVnd(periodSummary.vatTotal)}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 truncate">
            Tổng thuế VAT toàn kỳ lọc
          </div>
        </div>

        <div className="bg-white rounded-xl border border-[var(--line)] px-3.5 py-2.5">
          <div className="text-[11px] font-semibold text-slate-500">Tổng tiền thanh toán</div>
          <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
            {fmtVnd(periodSummary.grandTotal)}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 truncate">
            {acctStatusFilter === 'ALL' && tctStatusFilter === 'ALL'
              ? 'Đã trừ HĐ hủy / thay thế / bỏ qua'
              : 'Theo bộ lọc đang chọn'}
          </div>
        </div>

        <button
          type="button"
          onClick={toggleUnpostedQuickFilter}
          title="Bấm để lọc nhanh toàn bộ hóa đơn hợp lệ chưa hạch toán trong kỳ"
          className={`col-span-2 lg:col-span-1 text-left rounded-xl border px-3.5 py-2.5 transition-colors cursor-pointer ${
            acctStatusFilter === 'UNPOSTED'
              ? 'bg-amber-600 text-white border-amber-700 shadow-sm'
              : periodSummary.unpostedValidCount > 0
                ? 'bg-amber-50/90 border-amber-300 text-amber-950 hover:bg-amber-100/80'
                : 'bg-emerald-50/70 border-emerald-200 text-emerald-900 hover:bg-emerald-100/60'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span
              className={`text-[11px] font-semibold ${
                acctStatusFilter === 'UNPOSTED'
                  ? 'text-amber-100'
                  : periodSummary.unpostedValidCount > 0
                    ? 'text-amber-800'
                    : 'text-emerald-700'
              }`}
            >
              Chưa hạch toán
            </span>
            <i
              className={`ph ${
                periodSummary.unpostedValidCount > 0 ? 'ph-warning-circle' : 'ph-check-circle'
              } text-sm`}
            />
          </div>
          <div className="text-base font-bold font-mono mt-0.5">
            {periodSummary.unpostedValidCount.toLocaleString('vi-VN')} tờ
          </div>
          <div
            className={`text-[10px] mt-0.5 truncate ${
              acctStatusFilter === 'UNPOSTED'
                ? 'text-amber-100'
                : periodSummary.unpostedValidCount > 0
                  ? 'text-amber-800 font-medium'
                  : 'text-emerald-700'
            }`}
          >
            {acctStatusFilter === 'UNPOSTED'
              ? 'Đang lọc chưa HT • Bấm để xem tất cả'
              : periodSummary.unpostedValidCount > 0
                ? 'Bấm để lọc ngay kẻo sót'
                : 'Đã hạch toán đủ kỳ này'}
          </div>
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
            <tbody className={`divide-y divide-slate-100 transition-opacity duration-150 ${loading && rows.length > 0 ? 'opacity-65' : 'opacity-100'}`}>
              {loading && rows.length === 0 ? (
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
                          {Array.isArray(row.items) && row.items.length > 0 && (
                            <span className="px-1.5 py-0.2 rounded bg-sky-100 text-sky-800 font-semibold">
                              {row.items.length} mặt hàng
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
                        {Array.isArray(row.items) && row.items.length > 0 && (
                          <div
                            className="text-[11px] text-teal-800 mt-0.5 space-y-0.5"
                            title={row.items
                              .map(
                                (it) =>
                                  `${resolveInvoiceItemDisplayName(it, 'Hàng hóa')}${it.quantity ? ` (${Number(it.quantity).toLocaleString('vi-VN')} ${it.unit || ''})` : ''}`
                              )
                              .join('\n')}
                          >
                            {row.items.slice(0, 4).map((it, itemIdx) => (
                              <div key={`${row.id}-it-${itemIdx}`} className="truncate">
                                • {resolveInvoiceItemDisplayName(it, 'Hàng hóa')}
                                {it.quantity
                                  ? ` (${Number(it.quantity).toLocaleString('vi-VN')}${it.unit ? ` ${it.unit}` : ''})`
                                  : ''}
                              </div>
                            ))}
                            {row.items.length > 4 && (
                              <div className="text-[10px] text-slate-500">
                                + {row.items.length - 4} mặt hàng khác...
                              </div>
                            )}
                          </div>
                        )}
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
                        {row.accounting_status === 'POSTED' && row.linked_voucher_id && (() => {
                          const vInfo = voucherSummaryById.get(String(row.linked_voucher_id));
                          return (
                            <div className="mt-1 space-y-0.5">
                              <button
                                type="button"
                                onClick={() => setEditVoucherId(row.linked_voucher_id)}
                                title="Bấm để xem định khoản chi tiết, Bỏ ghi hoặc Sửa chứng từ kiểu MISA"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/80 font-mono text-[10px] font-bold cursor-pointer"
                              >
                                <i className="ph ph-pencil-simple text-[11px]" />
                                {vInfo?.voucher_no || 'Xem chứng từ'}
                                {vInfo?.station_code ? ` • ${vInfo.station_code}` : ''}
                              </button>
                              {vInfo?.pairs?.length > 0 && (
                                <div className="text-[10px] font-mono text-slate-600 truncate max-w-[160px]" title={vInfo.pairs.join(', ')}>
                                  TK: {vInfo.pairs.slice(0, 2).join(', ')}{vInfo.pairs.length > 2 ? '…' : ''}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          Nhóm {row.vat_group || 1}
                          {row.is_cit_deductible === false ? ' • Loại trừ B4' : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                          <button
                            type="button"
                            onClick={() => setPreviewSingleInvoice(row)}
                            title="Xem đầy đủ toàn bộ mặt hàng, thuế GTGT & tổng tiền trên bản thể hiện Hóa đơn A4 (không cần tải XML)"
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 cursor-pointer inline-flex items-center gap-1"
                          >
                            <i className="ph ph-eye text-xs" />
                            Xem HĐ
                          </button>
                          {direction === 'INBOUND' && !blocked && (
                            <button
                              type="button"
                              onClick={() => openQuickDnttForInvoices([row])}
                              title="Tạo Đề nghị thanh toán từ hóa đơn này & In trọn bộ hồ sơ trình Sếp ký A4"
                              className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 cursor-pointer inline-flex items-center gap-1"
                            >
                              <i className="ph ph-file-plus text-xs" />
                              Lập ĐNTT
                            </button>
                          )}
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
                          {row.xml_storage_path && (!Array.isArray(row.items) || row.items.length === 0) && (
                            <button
                              type="button"
                              disabled={reparsingId === row.id}
                              onClick={() => handleReparseStoredXml(row)}
                              title="Bóc tự động tên mặt hàng & số lít từ tệp XML gốc đã lưu trên hệ thống (không cần tải về)"
                              className="px-2 py-1 rounded-lg text-[11px] font-bold border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 disabled:opacity-50 cursor-pointer"
                            >
                              {reparsingId === row.id ? 'Đang bóc...' : 'Bóc hàng XML'}
                            </button>
                          )}
                          {gdtTokenRam && (
                            <button
                              type="button"
                              onClick={() => handleViewCqtHtml(row)}
                              title="Xem bản thể hiện HTML chính chủ từ gói ZIP Cổng CQT"
                              className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-800 cursor-pointer"
                            >
                              Mẫu CQT
                            </button>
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
                          {row.accounting_status === 'POSTED' && row.linked_voucher_id && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditVoucherId(row.linked_voucher_id)}
                                title="Xem định khoản chi tiết, Bỏ ghi & Sửa TK Nợ/Có, Trạm, Đối tượng kiểu MISA"
                                className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-800 cursor-pointer inline-flex items-center gap-1"
                              >
                                <i className="ph ph-pencil-simple text-xs" />
                                Xem / Sửa CT
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReverseRow(row)}
                                disabled={reversingId === row.id}
                                title="Bỏ ghi & trả hóa đơn về Chưa hạch toán (không sinh dòng đảo khi kỳ đang mở)"
                                className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 disabled:opacity-50 cursor-pointer"
                              >
                                {reversingId === row.id ? 'Đang bỏ ghi...' : 'Bỏ ghi'}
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
              <div className="p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-[11px] flex items-center justify-between gap-2">
                <div>
                  <strong>Bảo mật phiên RAM:</strong> Mật khẩu, token &amp; cookie TCT chỉ giữ tạm trên RAM của cửa sổ này và tự hủy ngay khi đóng.
                </div>
                <button
                  type="button"
                  onClick={handleCheckConnection}
                  disabled={connChecking || syncRunning}
                  className="shrink-0 px-2.5 py-1 rounded-md border border-teal-300 bg-white text-teal-800 font-bold hover:bg-teal-100 disabled:opacity-50 cursor-pointer"
                >
                  {connChecking ? 'Đang kiểm...' : 'Kiểm tra kết nối'}
                </button>
              </div>

              {connStatus && (
                <div
                  className={`p-2.5 rounded-lg border text-[11px] font-medium ${
                    connStatus.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {connStatus.ok ? (
                    <span>
                      Kết nối Cổng CQT thông suốt ({connStatus.mode === 'RELAY' ? 'qua Relay IP Việt Nam' : 'trực tiếp'}
                      {connStatus.diagnostic?.elapsedMs ? ` • ${connStatus.diagnostic.elapsedMs}ms` : ''}
                      {connStatus.diagnostic?.cookieCount != null ? ` • ${connStatus.diagnostic.cookieCount} cookie phiên` : ''}).
                    </span>
                  ) : (
                    <span>{connStatus.error || 'Chưa kết nối được Cổng CQT.'}</span>
                  )}
                </div>
              )}

              {syncSuccessText && (
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-300 text-emerald-900 font-semibold flex items-start gap-2">
                  <i className="ph ph-check-circle text-emerald-600 text-base mt-0.5 shrink-0" />
                  <span>{syncSuccessText}</span>
                </div>
              )}

              {syncError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-medium">
                  {syncError}
                </div>
              )}

              {syncWarnings.length > 0 && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 space-y-1 text-[11px]">
                  <div className="font-bold">Lưu ý đối chiếu Cổng CQT ({syncWarnings.length}):</div>
                  <ul className="list-disc pl-4 space-y-0.5 max-h-24 overflow-y-auto">
                    {syncWarnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 border border-[var(--line)]">
                <button
                  type="button"
                  disabled={syncRunning}
                  onClick={() => setSyncMode('FULL')}
                  className={`px-2.5 py-1.5 rounded-md text-[11px] font-bold cursor-pointer transition ${
                    syncMode === 'FULL'
                      ? 'bg-white text-teal-800 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  1. Kéo danh sách + Chi tiết
                </button>
                <button
                  type="button"
                  disabled={syncRunning}
                  onClick={() => setSyncMode('DETAILS_ONLY')}
                  className={`px-2.5 py-1.5 rounded-md text-[11px] font-bold cursor-pointer transition ${
                    syncMode === 'DETAILS_ONLY'
                      ? 'bg-white text-teal-800 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  2. Chỉ tải Chi tiết &amp; XML gốc
                </button>
              </div>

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
                {syncMode === 'FULL' ? (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Khung ngày mỗi lượt</label>
                    <select
                      value={chunkDays}
                      onChange={(e) => setChunkDays(Number(e.target.value))}
                      disabled={syncRunning}
                      className="w-full px-2.5 py-2 rounded-lg border border-[var(--line)] bg-white"
                    >
                      <option value={1}>1 ngày / lượt (trạm rất lớn)</option>
                      <option value={3}>3 ngày / lượt</option>
                      <option value={5}>5 ngày / lượt (HĐ Bán ra nhiều)</option>
                      <option value={7}>7 ngày / lượt</option>
                      <option value={15}>15 ngày / lượt (khuyến nghị — HĐ Mua vào mượt)</option>
                      <option value={30}>30 ngày / lượt (1 tháng/lượt — ít dính 429)</option>
                    </select>
                  </div>
                ) : (
                  <div className="flex items-end">
                    <div className="w-full px-2.5 py-2 rounded-lg bg-sky-50 border border-sky-200 text-sky-900 text-[11px]">
                      Tải XML gốc + mặt hàng (tối đa 60 tờ/lượt, tự động nghỉ khi gặp 429) cho các hóa đơn đang thiếu.
                    </div>
                  </div>
                )}
              </div>

              {syncMode === 'FULL' && (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoDownloadDetails}
                      onChange={(e) => setAutoDownloadDetails(e.target.checked)}
                      disabled={syncRunning}
                    />
                    <span>Tự động tải luôn Chi tiết mặt hàng + XML gốc (tối đa 60 tờ/lượt, tự nghỉ khi gặp 429)</span>
                  </label>
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includePosSco}
                      onChange={(e) => setIncludePosSco(e.target.checked)}
                      disabled={syncRunning}
                    />
                    <span>Kéo thêm hóa đơn khởi tạo từ máy tính tiền (POS / SCO)</span>
                  </label>
                </div>
              )}

              <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={keepSessionInTab}
                  onChange={(e) => setKeepSessionInTab(e.target.checked)}
                  disabled={syncRunning}
                />
                <span>Giữ tạm phiên CQT trên RAM tab này để xem &ldquo;Mẫu CQT&rdquo; (tự hủy khi tải lại trang)</span>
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

              {(!gdtTokenRam || scoCaptchaNeeded) && (
                <div className="space-y-3 pt-1 border-t border-[var(--line)]">
                  {!gdtTokenRam && (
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
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-semibold text-slate-700">
                        {scoCaptchaNeeded
                          ? 'Mã Captcha mới cho nhánh Máy tính tiền (POS / SCO)'
                          : 'Mã xác thực Captcha'}
                      </label>
                      <button
                        type="button"
                        onClick={() => loadCaptcha(scoCaptchaNeeded)}
                        disabled={captchaLoading}
                        className="text-teal-700 font-bold hover:underline cursor-pointer"
                      >
                        {captchaLoading ? 'Đang tải...' : 'Đổi mã Captcha'}
                      </button>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <div className="h-11 min-w-[150px] px-2 rounded-lg border border-[var(--line)] bg-slate-50 flex items-center justify-center overflow-hidden">
                        {captchaImage ? (
                          <img
                            src={captchaImage}
                            alt="Mã xác thực Captcha Cổng CQT"
                            className="max-h-10 max-w-[160px] object-contain"
                          />
                        ) : captchaSvg ? (
                          <div dangerouslySetInnerHTML={{ __html: captchaSvg }} />
                        ) : (
                          <span className="text-[11px] text-slate-500">Chưa có ảnh</span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={cvalue}
                        onChange={(e) => setCvalue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !syncRunning) handleStartOrResumeSync();
                        }}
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
                      {syncProgress.queryMode === 'DETAILS'
                        ? `Đang tải chi tiết & XML: ${syncProgress.chunkFrom || '...'}`
                        : `Khung ${syncProgress.chunkFrom || ''} → ${syncProgress.chunkTo || ''} (${
                            syncProgress.queryMode === 'POS_SCO' ? 'MTT' : 'HĐ thường'
                          }${syncProgress.processStatus ? ` • ttxly=${syncProgress.processStatus}` : ''})`}
                    </span>
                    <span>
                      {syncProgress.completedChunks || 0}/{syncProgress.totalChunks || 1}{' '}
                      {syncProgress.queryMode === 'DETAILS' ? 'tờ' : 'bước'}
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
                  {syncProgress.statusMessage && (
                    <div className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                      {syncProgress.statusMessage}
                    </div>
                  )}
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
                    {syncSuccessText ? 'Đóng & xem danh sách' : 'Đóng'}
                  </button>
                  {scoCaptchaNeeded && (
                    <button
                      type="button"
                      onClick={handleSkipPosScoAndFinish}
                      className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 cursor-pointer"
                    >
                      Bỏ qua Máy tính tiền
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleStartOrResumeSync}
                    className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
                  >
                    {syncMode === 'DETAILS_ONLY'
                      ? 'Bắt đầu tải Chi tiết & XML'
                      : scoCaptchaNeeded
                        ? 'Tiếp tục kéo máy tính tiền'
                        : resumeCursor
                          ? 'Tiếp tục kéo phần còn lại'
                          : syncSuccessText
                            ? 'Kéo kỳ khác'
                            : 'Bắt đầu đồng bộ'}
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

      {/* Modal Xem nhanh 1 hóa đơn hoặc In gộp hàng loạt A4 nhiều trang chuẩn NĐ123 */}
      <GdtBatchPrintModal
        isOpen={showBatchPrintModal || Boolean(previewSingleInvoice)}
        onClose={() => {
          setShowBatchPrintModal(false);
          setPreviewSingleInvoice(null);
        }}
        invoices={previewSingleInvoice ? [previewSingleInvoice] : selectedInvoices}
        direction={direction}
      />

      {/* Modal Xem bản thể hiện HTML chính chủ CQT (iframe sandbox an toàn, KHÔNG allow-same-origin) */}
      {htmlViewModal.open && (
        <div
          className="fixed inset-0 z-[125] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setHtmlViewModal({ open: false, title: '', html: '', loading: false })}
        >
          <div
            className="bg-white rounded-xl border border-[var(--line)] shadow-2xl w-full max-w-4xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between">
              <div className="font-bold text-sm text-slate-900">{htmlViewModal.title}</div>
              <button
                type="button"
                onClick={() => setHtmlViewModal({ open: false, title: '', html: '', loading: false })}
                className="w-7 h-7 rounded-lg hover:bg-slate-200 flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x" />
              </button>
            </div>
            <div className="p-4 space-y-2">
              <div className="text-[11px] text-slate-500">
                Bản thể hiện HTML dựng từ gói ZIP do Cổng CQT cấp (hiển thị trong khung cô lập sandbox; không thay thế kiểm định chữ ký số mật mã).
              </div>
              {htmlViewModal.loading ? (
                <div className="h-[68vh] flex items-center justify-center text-xs text-slate-500">
                  Đang tải bản thể hiện từ Cổng CQT...
                </div>
              ) : (
                <iframe
                  title={htmlViewModal.title}
                  sandbox="allow-scripts"
                  srcDoc={htmlViewModal.html}
                  className="w-full h-[68vh] border border-[var(--line)] rounded-lg bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal AI Định khoản & Hạch toán hàng loạt (Mua vào & Bán ra quá khứ chưa có M16) */}
      <GdtBatchAutoPostModal
        isOpen={showBatchAutoPostModal}
        direction={direction}
        periodFrom={periodFrom}
        periodTo={periodTo}
        preselectedIds={selectedIds}
        preselectedInvoices={selectedInvoices}
        onClose={() => setShowBatchAutoPostModal(false)}
        onCompleted={() => {
          setSelectedIds([]);
          loadRows({ silent: true });
        }}
      />

      {/* Modal Tạo nhanh Đề nghị thanh toán từ Hóa đơn & mở In trọn bộ A4 */}
      {quickDnttForm && (
        <div className="fixed inset-0 z-[90] bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-teal-50/50">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Lập Đề nghị thanh toán từ Hóa đơn</h3>
                <p className="text-[11px] text-slate-500">
                  Đã chọn {quickDnttForm.invoices.length} hóa đơn — tạo xong tự mở bản In trọn bộ A4 (ĐNTT + Hóa đơn + PNK)
                </p>
              </div>
              <button type="button" onClick={() => setQuickDnttForm(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <i className="ph ph-x text-lg" />
              </button>
            </div>
            <form onSubmit={handleSubmitQuickDntt} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tiêu đề đề nghị *</label>
                <input
                  type="text"
                  required
                  value={quickDnttForm.title}
                  onChange={(e) => setQuickDnttForm((p) => ({ ...p, title: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg outline-none focus:border-teal-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Số tiền đề nghị (VNĐ) *</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={quickDnttForm.amount}
                    onChange={(e) => setQuickDnttForm((p) => ({ ...p, amount: Number(e.target.value || 0) }))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-bold outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Hình thức thanh toán</label>
                  <select
                    value={quickDnttForm.payment_method}
                    onChange={(e) => setQuickDnttForm((p) => ({ ...p, payment_method: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white outline-none focus:border-teal-500"
                  >
                    <option value="BANK_TRANSFER">Chuyển khoản NH (UNC)</option>
                    <option value="CASH">Tiền mặt (Phiếu chi)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Đơn vị thụ hưởng (NCC)</label>
                <input
                  type="text"
                  value={quickDnttForm.beneficiary_info}
                  onChange={(e) => setQuickDnttForm((p) => ({ ...p, beneficiary_info: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Nội dung / Lý do thanh toán *</label>
                <textarea
                  rows={3}
                  required
                  value={quickDnttForm.reason}
                  onChange={(e) => setQuickDnttForm((p) => ({ ...p, reason: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg outline-none focus:border-teal-500"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button type="button" onClick={() => setQuickDnttForm(null)} className="px-3.5 py-2 rounded-xl border border-slate-200 text-slate-600 font-semibold cursor-pointer">
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={quickDnttBusy}
                  className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="ph ph-printer text-sm" />
                  {quickDnttBusy ? 'Đang tạo...' : 'Lưu ĐNTT & In trọn bộ A4'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {quickDnttPackage && (
        <PaymentPackagePrintModal
          isOpen={Boolean(quickDnttPackage)}
          onClose={() => setQuickDnttPackage(null)}
          request={quickDnttPackage}
          companyLegal={systemConfig?.companyLegal}
          companyId={userProfile?.company_id || null}
        />
      )}

      {/* Modal Xem / Bỏ ghi / Sửa / Xóa chứng từ chuẩn MISA */}
      {editVoucherId && (
        <VoucherDetailEditModal
          voucherId={editVoucherId}
          onClose={() => setEditVoucherId(null)}
          onChanged={async () => {
            await loadRows({ silent: true });
          }}
        />
      )}

      {/* Drawer Hạch toán 1-chạm kiểu MISA */}
      {postingInvoice && (
        <GdtOneTouchPostDrawer
          invoice={postingInvoice}
          onClose={() => setPostingInvoice(null)}
          onSuccess={(res) => {
            const postedId = postingInvoice?.id;
            setPostingInvoice(null);
            if (postedId) {
              setRows((prev) =>
                prev.map((row) =>
                  row.id === postedId
                    ? {
                        ...row,
                        accounting_status: 'POSTED',
                        linked_voucher_id: res?.voucher_id || row.linked_voucher_id,
                      }
                    : row
                )
              );
            }
            setBanner({
              type: 'success',
              text: `Đã hạch toán thành công! Số chứng từ Sổ cái TT99: ${res?.voucher_no || 'POSTED'}.`,
            });
            loadRows({ silent: true });
          }}
        />
      )}
    </div>
  );
}
